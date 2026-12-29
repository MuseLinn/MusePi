/**
 * Managed remote targets — the ownership contract.
 *
 * Every test here runs the real supervisor against a fake command, so what is
 * asserted is the behaviour the packaged shell has: which process it spawns,
 * what it does with that process's own output, and — the hard rule — that it
 * never touches a process it did not create.
 *
 * Fakes go through the supervisor's one spawn seam rather than being executable
 * files: Windows refuses to spawn a script directly (EFTYPE), and the seam is
 * also what lets a test read the exact argv that would have reached ssh(1),
 * docker or wsl.exe without a real ssh host or Docker daemon.
 */
const { afterEach, describe, expect, it } = require("bun:test");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const targets = require("../electron/remote-targets.cjs");

const tmpDirs = [];
const servers = [];

function tmpDir() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-remote-"));
	tmpDirs.push(dir);
	return dir;
}

/**
 * Install fake commands for one test.
 *
 * Each entry maps a command name (`ssh`, `docker`, `wsl.exe`) to a Node script
 * that receives the real argv in `process.argv.slice(2)`.
 */
function useFakes(scripts, options = {}) {
	const dir = tmpDir();
	const files = new Map();
	for (const [name, source] of Object.entries(scripts)) {
		const file = path.join(dir, `${name}.js`);
		fs.writeFileSync(file, source);
		files.set(name, file);
	}
	targets.resetForTests({
		spawn: (file, args, options) => {
			const script = files.get(path.basename(file, ".sh")) ?? files.get(path.basename(file));
			// An unknown command falls through to a real spawn, so a test can
			// still exercise the "binary is not installed" path (ENOENT) while
			// the named fakes answer.
			if (!script) return spawn(file, args, options);
			return spawn(process.execPath, [script, ...args], options);
		},
		sshTimeoutMs: 8000,
		daemonTimeoutMs: 8000,
		terminateGraceMs: 400,
		...(options.restartBackoffMs ? { restartBackoffMs: options.restartBackoffMs } : {}),
	});
	return {
		dir,
		/** The path to hand the supervisor for a fake command. */
		command: name => path.join(dir, `${name}.sh`),
	};
}

/** Reserve a port, then free it, so the number is very likely unbound. */
async function freePort() {
	return new Promise(resolve => {
		const server = net.createServer();
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			server.close(() => resolve(port));
		});
	});
}

/** Keep a port busy for the duration of one test. */
async function occupyPort() {
	const server = net.createServer();
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	servers.push(server);
	return server.address().port;
}

/** A fake that binds the forwarded port, the way a real tunnel does. */
const BIND = port => `
const net = require("node:net");
const server = net.createServer();
server.listen(${port}, "127.0.0.1");
process.on("SIGTERM", () => { server.close(); process.exit(0); });
`;

/** A fake that appends its argv to `<dir>/argv.log`. */
const LOG_ARGV = dir => `
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(path.join(dir, "argv.log"))}, process.argv.slice(2).join(" ") + "\\n");
`;

function readArgvLog(dir) {
	return fs.readFileSync(path.join(dir, "argv.log"), "utf8").trim().split("\n");
}

afterEach(async () => {
	await targets.stopAll().catch(() => {});
	targets.resetForTests();
	for (const server of servers.splice(0)) await new Promise(resolve => server.close(resolve));
	for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("ssh tunnel argv", () => {
	it("forwards the local port to the remote daemon and never auto-accepts a key", () => {
		const args = targets.buildSshTunnelArgs({
			localPort: 9400,
			remotePort: 8300,
			destination: "me@build.example.com",
		});
		expect(args).toEqual([
			"-N",
			"-o",
			"BatchMode=yes",
			"-o",
			"ExitOnForwardFailure=yes",
			"-L",
			"9400:127.0.0.1:8300",
			"me@build.example.com",
		]);
		// A background child has no terminal: a host-key prompt would hang the
		// connect instead of failing with a reason the row can show.
		expect(args.join(" ")).not.toContain("StrictHostKeyChecking=no");
	});

	it("keeps a ProxyJump chain, a non-default ssh port and an identity file", () => {
		const args = targets.buildSshTunnelArgs({
			localPort: 9400,
			remotePort: 8300,
			destination: "me@internal",
			sshPort: 2222,
			proxyJump: "bastion",
			keyPath: "~/.ssh/id_ed25519",
		});
		expect(args[args.indexOf("-J") + 1]).toBe("bastion");
		expect(args[args.indexOf("-p") + 1]).toBe("2222");
		expect(args[args.indexOf("-i") + 1]).toBe("~/.ssh/id_ed25519");
	});

	it("omits -p for the default ssh port", () => {
		const args = targets.buildSshTunnelArgs({ localPort: 1, remotePort: 2, destination: "h", sshPort: 22 });
		expect(args).not.toContain("-p");
	});
});

describe("ssh tunnel lifecycle", () => {
	it("reports running once the forwarded port answers, and stops it again", async () => {
		const port = await freePort();
		const fakes = useFakes({ ssh: BIND(port) });
		const started = await targets.startSshTunnel({
			id: "t1",
			localPort: port,
			remotePort: 8300,
			destination: "me@host",
			sshCommand: fakes.command("ssh"),
		});
		expect(started.ok).toBe(true);
		expect(started.status.status).toBe("running");
		expect(started.status.pid).toBeGreaterThan(0);

		const stopped = await targets.stopTarget("t1");
		expect(stopped.ok).toBe(true);
		expect(stopped.stopped).toBe(true);
		expect(targets.listTargets()).toEqual([]);
	});

	it("refuses a second tunnel to the same target", async () => {
		const port = await freePort();
		const fakes = useFakes({ ssh: BIND(port) });
		const input = {
			id: "dup",
			localPort: port,
			remotePort: 8300,
			destination: "me@host",
			sshCommand: fakes.command("ssh"),
		};
		expect((await targets.startSshTunnel(input)).ok).toBe(true);
		const second = await targets.startSshTunnel(input);
		expect(second.ok).toBe(false);
		expect(second.reason).toBe("already-running");
	});

	it("refuses a second tunnel while the first is still connecting, before its port answers", async () => {
		// The ownership record is the only guard here: the port is not bound yet,
		// so a port check would let two `-L` binds race for it.
		const port = await freePort();
		const fakes = useFakes({ ssh: "setTimeout(() => {}, 60000);" });
		const input = {
			id: "slow",
			localPort: port,
			remotePort: 8300,
			destination: "me@host",
			sshCommand: fakes.command("ssh"),
		};
		const first = targets.startSshTunnel(input);
		// Let the first spawn record itself, then ask again.
		await new Promise(resolve => setTimeout(resolve, 150));
		const second = await targets.startSshTunnel(input);
		expect(second.ok).toBe(false);
		expect(second.reason).toBe("already-running");
		await targets.stopTarget("slow");
		await first;
	});

	it("surfaces ssh's own stderr instead of a generic failure", async () => {
		const port = await freePort();
		const fakes = useFakes({
			ssh: 'process.stderr.write("Permission denied (publickey).\\n"); process.exit(255);',
		});
		const result = await targets.startSshTunnel({
			id: "bad",
			localPort: port,
			remotePort: 8300,
			destination: "me@host",
			sshCommand: fakes.command("ssh"),
		});
		expect(result.ok).toBe(false);
		expect(result.status.status).toBe("failed");
		expect(result.status.stderr).toContain("Permission denied (publickey).");
	});

	it("does not adopt a listener that was already there", async () => {
		const port = await occupyPort();
		const fakes = useFakes({ ssh: BIND(port) });
		// The fake would bind the port, but it must never be spawned: something
		// else already answers there and this shell did not start it.
		const result = await targets.startSshTunnel({
			id: "foreign",
			localPort: port,
			remotePort: 8300,
			destination: "me@host",
			sshCommand: fakes.command("ssh"),
		});
		expect(result.ok).toBe(false);
		expect(result.reason).toBe("port-in-use");
		expect(targets.listTargets()).toEqual([]);
		// No record exists for it, so a stop cannot reach the user's process.
		expect(await targets.stopTarget("foreign")).toEqual({ ok: true, stopped: false, reason: "not-owned" });
	});

	it("refuses to stop a target it never started", async () => {
		useFakes({});
		expect(await targets.stopTarget("someone-elses")).toEqual({ ok: true, stopped: false, reason: "not-owned" });
	});

	it("a timeout stays failed with its reason, not a deliberate stop", async () => {
		// The defect this pins: the timeout path marks `failed`, then terminates
		// the child to release the port, and the exit handler used to see
		// `stopping` and rewrite the status to `stopped`. A firewall drop, a slow
		// host or WSL2 forwarding off would then read as "the user pressed stop"
		// and the reason would be lost.
		const port = await freePort();
		// Never binds, never exits: only the timeout can end this.
		const fakes = useFakes({ ssh: "setTimeout(() => {}, 60000);" });
		targets.resetForTests({
			spawn: (file, args, options) =>
				spawn(process.execPath, [path.join(fakes.dir, `${path.basename(file, ".sh")}.js`), ...args], options),
			sshTimeoutMs: 400,
			daemonTimeoutMs: 400,
			terminateGraceMs: 200,
		});
		const result = await targets.startSshTunnel({
			id: "timeout",
			localPort: port,
			remotePort: 8300,
			destination: "me@host",
			sshCommand: fakes.command("ssh"),
		});
		expect(result.ok).toBe(false);
		expect(result.reason).toBe("timeout");
		// The terminal status is the verdict, and it survives the teardown.
		expect(result.status.status).toBe("failed");
		expect(result.status.error).toContain("did not open");
		// Let the exit handler run; it must not overwrite the verdict.
		await new Promise(resolve => setTimeout(resolve, 600));
		const after = targets.listTargets().find(row => row.targetId === "timeout");
		expect(after?.status).toBe("failed");
		expect(after?.error).toContain("did not open");
	});

	it("marks a tunnel that dies after starting as failed with its reason", async () => {
		const port = await freePort();
		// Zero restart budget: this case pins the crash-surfacing contract
		// (failed + ssh's own words); auto-restart has its own describe below.
		const fakes = useFakes(
			{
				ssh: `
const net = require("node:net");
const server = net.createServer();
server.listen(${port}, "127.0.0.1", () => {
	setTimeout(() => {
		process.stderr.write("Connection reset by peer\\n");
		server.close();
		process.exit(1);
	}, 700);
});
`,
			},
			{ restartBackoffMs: [] },
		);
		const started = await targets.startSshTunnel({
			id: "crash",
			localPort: port,
			remotePort: 8300,
			destination: "me@host",
			sshCommand: fakes.command("ssh"),
		});
		expect(started.ok).toBe(true);
		const seen = [];
		const off = targets.onStatus(status => seen.push(status));
		await new Promise(resolve => setTimeout(resolve, 2000));
		off();
		const last = seen.at(-1);
		expect(last).toBeDefined();
		expect(last.status).toBe("failed");
		expect(last.stderr).toContain("Connection reset by peer");
	});
});

describe("docker", () => {
	it("parses docker ps rows and finds containers publishing the daemon port", () => {
		const fixture = [
			"musepi-dev\tmusepi:latest\tUp 2 hours\t127.0.0.1:8300->8300/tcp",
			"other\tnginx:latest\tUp 3 days\t0.0.0.0:8080->80/tcp",
			"both\timg:tag\tCreated\t0.0.0.0:8300->8300/tcp, 0.0.0.0:9000->9000/tcp",
		].join("\n");
		const rows = targets.parseDockerPs(fixture);
		expect(rows).toHaveLength(3);
		expect(rows[0]).toEqual({
			name: "musepi-dev",
			image: "musepi:latest",
			status: "Up 2 hours",
			ports: [{ hostPort: 8300, containerPort: 8300, protocol: "tcp" }],
		});
		expect(rows[2]?.status).toBe("Created");
		// The pre-status 3-column shape still parses, with an empty status.
		expect(targets.parseDockerPs("legacy\timg:1\t127.0.0.1:8300->8300/tcp")[0]).toEqual({
			name: "legacy",
			image: "img:1",
			status: "",
			ports: [{ hostPort: 8300, containerPort: 8300, protocol: "tcp" }],
		});
		expect(targets.containersPublishing(rows, 8300).map(row => row.name)).toEqual(["musepi-dev", "both"]);
	});

	it("reports an empty docker ps as no containers, not a failure", async () => {
		const fakes = useFakes({ docker: "process.exit(0);" });
		const list = await targets.listContainers({ dockerCommand: fakes.command("docker") });
		expect(list.ok).toBe(true);
		expect(list.containers).toEqual([]);
		expect(targets.containersPublishing(list.containers, 8300)).toEqual([]);
	});

	it("a docker ps that failed is a failure, not an empty list", async () => {
		// The distinction a row depends on: "no container publishes this port"
		// and "the daemon would not answer" lead a user to different actions.
		const fakes = useFakes({
			docker: 'process.stderr.write("permission denied while trying to connect to the Docker daemon socket\\n"); process.exit(1);',
		});
		const list = await targets.listContainers({ dockerCommand: fakes.command("docker") });
		expect(list.ok).toBe(false);
		expect(list.reason).toBe("docker-permission-denied");
		expect(list.error).toContain("permission denied");
	});

	it("distinguishes a missing docker CLI from a daemon that will not answer", async () => {
		const missing = await targets.detectDocker({ dockerCommand: "musepi-no-such-docker-binary" });
		expect(missing.available).toBe(false);
		expect(missing.reason).toBe("docker-not-found");

		const fakes = useFakes({
			docker: 'process.stderr.write("Cannot connect to the Docker daemon\\n"); process.exit(1);',
		});
		const down = await targets.detectDocker({ dockerCommand: fakes.command("docker") });
		expect(down.available).toBe(false);
		expect(down.reason).toBe("daemon-unreachable");
		expect(down.error).toContain("Cannot connect to the Docker daemon");
	});

	it("runs a container with the documented publish command and removes only that one", async () => {
		const scratch = tmpDir();
		const fakes = useFakes({ docker: LOG_ARGV(scratch) + "process.exit(0);" });
		const ran = await targets.runContainer({
			name: "musepi-dev",
			port: 8300,
			dockerCommand: fakes.command("docker"),
		});
		expect(ran.ok).toBe(true);
		await targets.stopTarget("docker-run:musepi-dev", { dockerCommand: fakes.command("docker") });
		expect(readArgvLog(scratch)).toEqual([
			"run -d --name musepi-dev -p 127.0.0.1:8300:8300 musepi",
			"rm -f musepi-dev",
		]);
	});

	it("execs the daemon on the container-side port, polling the published host port", async () => {
		// The daemon binds inside the container; the shell can only observe the
		// host port the container publishes. Using the host port for both starts a
		// daemon nothing can reach.
		const containerPort = await freePort();
		const hostPort = await freePort();
		const scratch = tmpDir();
		const fakes = useFakes({ docker: LOG_ARGV(scratch) + BIND(hostPort) });
		const exec = await targets.execContainer({
			targetId: "d2",
			container: "theirs",
			hostPort,
			containerPort,
			dockerCommand: fakes.command("docker"),
		});
		expect(exec.ok).toBe(true);
		expect(readArgvLog(scratch)[0]).toBe(`exec theirs musepi serve --port ${containerPort}`);
		expect(readArgvLog(scratch)[0]).not.toContain(`--port ${hostPort}`);
	});

	it("never removes a container it merely exec'd into", async () => {
		const port = await freePort();
		const scratch = tmpDir();
		const fakes = useFakes({ docker: LOG_ARGV(scratch) + BIND(port) });
		const exec = await targets.execContainer({
			targetId: "d1",
			container: "theirs",
			port,
			dockerCommand: fakes.command("docker"),
		});
		expect(exec.ok).toBe(true);
		await targets.stopTarget("d1", { dockerCommand: fakes.command("docker") });
		// Only the exec client ran; no `docker rm` was ever issued for a
		// container this shell did not create.
		expect(readArgvLog(scratch)).toEqual([`exec theirs musepi serve --port ${port}`]);
	});
});

describe("wsl", () => {
	it("builds `wsl.exe -d <distro> -- musepi serve --port N`", () => {
		expect(targets.wslServeArgs("Ubuntu-22.04", 8300)).toEqual([
			"-d",
			"Ubuntu-22.04",
			"--",
			"musepi",
			"serve",
			"--port",
			"8300",
		]);
	});

	it("decodes UTF-16LE output that was read as bytes", () => {
		const utf16 = Buffer.from("Ubuntu\r\n", "utf16le").toString("latin1");
		expect(targets.decodeWslOutput(utf16)).toBe("Ubuntu\r\n");
		expect(targets.decodeWslOutput("Ubuntu\r\n")).toBe("Ubuntu\r\n");
	});

	it("starts the daemon inside a distribution and reports running", async () => {
		const port = await freePort();
		const fakes = useFakes({ "wsl.exe": BIND(port) });
		const started = await targets.startWslDaemon({
			targetId: "w1",
			distro: "Ubuntu",
			port,
			wslCommand: fakes.command("wsl.exe"),
		});
		expect(started.ok).toBe(true);
		expect(started.status.status).toBe("running");
	});

	it("reports a failing wsl command with its stderr, not as a closed tunnel", async () => {
		const port = await freePort();
		const fakes = useFakes({
			"wsl.exe": 'process.stderr.write("There is no distribution with the supplied name.\\n"); process.exit(1);',
		});
		const started = await targets.startWslDaemon({
			targetId: "w2",
			distro: "Nope",
			port,
			wslCommand: fakes.command("wsl.exe"),
		});
		expect(started.ok).toBe(false);
		expect(started.status.status).toBe("failed");
		expect(started.status.stderr).toContain("no distribution");
	});

	it("lists distributions, and reports a missing wsl.exe as not found", async () => {
		const fakes = useFakes({ "wsl.exe": 'process.stdout.write("Ubuntu\\r\\nDebian\\r\\n");' });
		const listed = await targets.listWslDistros({ wslCommand: fakes.command("wsl.exe") });
		expect(listed.ok).toBe(true);
		expect(listed.output).toContain("Ubuntu");

		const missing = await targets.listWslDistros({ wslCommand: "musepi-no-such-wsl-binary" });
		expect(missing.ok).toBe(false);
		expect(missing.reason).toBe("wsl-not-found");
	});
});

describe("ssh tunnel auto-restart", () => {
	// A fake ssh that binds the forwarded port like a real tunnel, counts its
	// own spawns in a counter file, and fails transiently that many times
	// before staying up — the shape of a network drop mid-session.
	const FLAKY = (dir, port, failTimes, stderrText, exitDelayMs = 600) => `
const fs = require("node:fs");
const net = require("node:net");
const counterFile = ${JSON.stringify(path.join(dir, "count.txt"))};
let n = 0;
try { n = Number(fs.readFileSync(counterFile, "utf8")) || 0; } catch {}
n += 1;
fs.writeFileSync(counterFile, String(n));
const server = net.createServer();
server.listen(${port}, "127.0.0.1");
process.on("SIGTERM", () => { server.close(); process.exit(0); });
if (n <= ${failTimes}) {
	setTimeout(() => { process.stderr.write(${JSON.stringify(stderrText)}); server.close(() => process.exit(3)); }, ${exitDelayMs});
}
`;

	// Deterministic variant: spawns 1-3 never bind their port; each waits for
	// the test to create its release file, then exits transiently. Exiting
	// before the port opens is the path the restart budget counts, and the
	// test drives it by condition (spawn count + release files) — no
	// wall-clock timer in the fake, so parallel-bucket load can neither
	// stretch the sequence nor let a spawn slip past "open" (which resets
	// the budget). Spawn 4+ binds and stays up (the revive).
	const BLOCKING = (dir, port) => `
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const counterFile = ${JSON.stringify(path.join(dir, "count.txt"))};
const releaseFile = n => path.join(${JSON.stringify(dir)}, "release-" + n);
let n = 0;
try { n = Number(fs.readFileSync(counterFile, "utf8")) || 0; } catch {}
n += 1;
fs.writeFileSync(counterFile, String(n));
if (n <= 3) {
	process.on("SIGTERM", () => process.exit(0));
	const poll = setInterval(() => {
		if (fs.existsSync(releaseFile(n))) {
			clearInterval(poll);
			process.stderr.write("Connection reset by peer\\r\\n", () => process.exit(3));
		}
	}, 10);
} else {
	const server = net.createServer();
	server.listen(${port}, "127.0.0.1");
	process.on("SIGTERM", () => { server.close(); process.exit(0); });
}
`;

	function spawnCount(dir) {
		try {
			return Number(fs.readFileSync(path.join(dir, "count.txt"), "utf8")) || 0;
		} catch {
			return 0;
		}
	}

	async function waitFor(predicate, timeoutMs = 9000) {
		const deadline = Date.now() + timeoutMs;
		for (;;) {
			if (await predicate()) return;
			if (Date.now() > deadline) throw new Error("waitFor timed out");
			await new Promise(resolve => setTimeout(resolve, 50));
		}
	}

	const statusOf = id => targets.listTargets().find(t => t.targetId === id);

	it("restarts after a transient exit and reaches running again", async () => {
		const port = await freePort();
		const dir = tmpDir();
		const fakes = useFakes({ ssh: FLAKY(dir, port, 1, "Connection reset by peer\r\n") }, { restartBackoffMs: [30, 60, 120] });
		const started = await targets.startSshTunnel({
			id: "flaky1",
			localPort: port,
			remotePort: 8300,
			destination: "me@host",
			sshCommand: fakes.command("ssh"),
		});
		expect(started.ok).toBe(true);
		await waitFor(() => spawnCount(dir) >= 2 && statusOf("flaky1")?.status === "running");
		expect(statusOf("flaky1").status).toBe("running");
	});

	it("never restarts after a permanent auth failure", async () => {
		const port = await freePort();
		const dir = tmpDir();
		const fakes = useFakes({ ssh: FLAKY(dir, port, 99, "Permission denied (publickey).\r\n", 60) }, { restartBackoffMs: [30, 60, 120] });
		await targets.startSshTunnel({
			id: "perm1",
			localPort: port,
			remotePort: 8300,
			destination: "me@host",
			sshCommand: fakes.command("ssh"),
		});
		await waitFor(() => statusOf("perm1")?.status === "failed");
		await new Promise(resolve => setTimeout(resolve, 400));
		expect(spawnCount(dir)).toBe(1);
		expect(statusOf("perm1").error).toContain("Permission denied");
	});

	it("an explicit stop suppresses the restart", async () => {
		const port = await freePort();
		const dir = tmpDir();
		const fakes = useFakes({ ssh: FLAKY(dir, port, 99, "Connection reset by peer\r\n") }, { restartBackoffMs: [30, 60, 120] });
		const started = await targets.startSshTunnel({
			id: "stop1",
			localPort: port,
			remotePort: 8300,
			destination: "me@host",
			sshCommand: fakes.command("ssh"),
		});
		expect(started.ok).toBe(true);
		await targets.stopTarget("stop1");
		await new Promise(resolve => setTimeout(resolve, 400));
		expect(spawnCount(dir)).toBe(1);
	});

	it("resumeDesiredTargets revives an exhausted tunnel with a fresh budget", async () => {
		const port = await freePort();
		const dir = tmpDir();
		const fakes = useFakes({ ssh: BLOCKING(dir, port) }, { restartBackoffMs: [30, 60] });
		// Not awaited yet: the first fake waits for its release file, so the
		// initial start only settles once the test lets it exit below.
		const started = targets
			.startSshTunnel({
				id: "resume1",
				localPort: port,
				remotePort: 8300,
				destination: "me@host",
				sshCommand: fakes.command("ssh"),
			})
			.catch(() => {});
		// 1 initial + 2 restarts, each released by the test only after its
		// spawn is counted: budget spent by condition, not by timer (see
		// BLOCKING — the timed fake stretched this to 14.8s under 1-core
		// affinity contention locally, 15.2s to timeout in CI run 49104247571).
		for (const n of [1, 2, 3]) {
			await waitFor(() => spawnCount(dir) >= n);
			fs.writeFileSync(path.join(dir, `release-${n}`), "");
		}
		await started;
		await waitFor(() => spawnCount(dir) >= 3 && statusOf("resume1")?.status === "failed");
		expect(spawnCount(dir)).toBe(3);
		await targets.resumeDesiredTargets();
		await waitFor(() => spawnCount(dir) >= 4 && statusOf("resume1")?.status === "running");
		expect(statusOf("resume1").status).toBe("running");
	});
});

describe("loopback reverse forwards, failure classification and remote bootstrap", () => {
	it("emits loopback-only -R forwards and rejects invalid ports", () => {
		const args = targets.buildSshTunnelArgs({
			localPort: 9400,
			remotePort: 8300,
			destination: "rog-wsl",
			reverseForwards: [
				{ remotePort: 17897, localPort: 7897 },
				{ remotePort: 14000, localPort: 4000 },
			],
		});
		expect(args).toContain("-R");
		const rPairs = [];
		for (let i = 0; i < args.length; i++) {
			if (args[i] === "-R") rPairs.push(args[i + 1]);
		}
		expect(rPairs).toEqual(["127.0.0.1:17897:127.0.0.1:7897", "127.0.0.1:14000:127.0.0.1:4000"]);
		expect(() =>
			targets.buildSshTunnelArgs({
				localPort: 9400,
				remotePort: 8300,
				destination: "rog-wsl",
				reverseForwards: [{ remotePort: 0, localPort: 7897 }],
			}),
		).toThrow(/remotePort/);
		expect(() =>
			targets.buildSshTunnelArgs({
				localPort: 9400,
				remotePort: 8300,
				destination: "rog-wsl",
				reverseForwards: [{ remotePort: 17897, localPort: 70000 }],
			}),
		).toThrow(/localPort/);
	});

	it("classifies blocked vs transient SSH failures consistently", () => {
		expect(targets.classifySshFailure("Permission denied (publickey).")).toBe("blocked");
		expect(targets.classifySshFailure("Host key verification failed.")).toBe("blocked");
		expect(targets.classifySshFailure("Warning: remote port forwarding failed for listen port 17897")).toBe("blocked");
		expect(targets.classifySshFailure("Connection reset by peer")).toBe("transient");
		expect(targets.classifySshFailure("")).toBe("transient");
	});

	it("starts an already-installed remote musepi daemon with transport flags and rejects invalid inputs", async () => {
		const dir = tmpDir();
		const fakes = useFakes({ ssh: `${LOG_ARGV(dir)} process.stdout.write("4321\\n");` });
		const res = await targets.startRemoteMusepiDaemon({
			destination: "rog-wsl",
			remotePort: 8300,
			musepiPath: "/home/rog/.musepi/bin/musepi",
			sshPort: 2222,
			proxyJump: "rog",
			keyPath: "~/.ssh/id_ed25519",
			sshCommand: fakes.command("ssh"),
		});
		expect(res).toEqual({ ok: true, pid: 4321, logPath: "/tmp/musepi-daemon-8300.log" });
		const argv = readArgvLog(dir)[0];
		expect(argv).toContain("-p 2222");
		expect(argv).toContain("-J rog");
		expect(argv).toContain("-i ~/.ssh/id_ed25519");
		expect(argv).toContain("serve --port 8300");

		expect(await targets.startRemoteMusepiDaemon({ destination: "-oBad=1", remotePort: 8300 })).toEqual({
			ok: false,
			reason: "invalid-destination",
		});
		expect(await targets.startRemoteMusepiDaemon({ destination: "rog-wsl", remotePort: 0 })).toEqual({
			ok: false,
			reason: "invalid-port",
		});
	});

	it("builds an explicit install command targeting the isolated prefix", () => {
		expect(targets.buildRemoteInstallCommand({ version: "0.8.6" })).toBe(
			`mkdir -p "$HOME/.musepi/bin" && npm install --prefix "$HOME/.musepi/bin" --no-save '@musepi/coding-agent@0.8.6'`,
		);
		expect(targets.buildRemoteInstallCommand()).toBe(
			`mkdir -p "$HOME/.musepi/bin" && npm install --prefix "$HOME/.musepi/bin" --no-save '@musepi/coding-agent'`,
		);
	});

	it("attaches loopback -R reverseForwards on remote docker exec and classifies docker-permission-denied", async () => {
		const dir = tmpDir();
		const port = await freePort();
		const fakes = useFakes({ ssh: `${LOG_ARGV(dir)}\n${BIND(port)}` });
		const res = await targets.execContainer({
			targetId: "doc-1",
			container: "dev",
			hostPort: port,
			containerPort: 8300,
			transport: { destination: "rog-wsl" },
			reverseForwards: [{ remotePort: 14000, localPort: 4000 }],
			sshCommand: fakes.command("ssh"),
		});
		expect(res.ok).toBe(true);
		const argv = readArgvLog(dir)[0];
		expect(argv).toContain("-R 127.0.0.1:14000:127.0.0.1:4000");
		expect(argv).toContain(`-L ${port}:127.0.0.1:${port}`);
		await targets.stopTarget("doc-1");

		expect(targets.classifyDockerError("Got permission denied while trying to connect to the Docker daemon socket")).toBe(
			"docker-permission-denied",
		);
		expect(targets.classifyDockerError("Cannot connect to the Docker daemon")).toBe("daemon-unreachable");
		expect(targets.classifyDockerError("docker is not installed or not on PATH")).toBe("docker-not-found");
	});

	it("probes musepi presence inside a local WSL distribution", async () => {
		const present = useFakes({
			"wsl.exe": 'process.stdout.write("musepi=1:/home/rog/.musepi/bin/musepi:0.8.6\\n");',
		});
		expect(await targets.probeWslMusepi({ distro: "Ubuntu-24.04", wslCommand: present.command("wsl.exe") })).toEqual({
			ok: true,
			installed: true,
			path: "/home/rog/.musepi/bin/musepi",
			version: "0.8.6",
		});

		const absent = useFakes({ "wsl.exe": 'process.stdout.write("musepi=0\\n");' });
		expect(await targets.probeWslMusepi({ distro: "Ubuntu-24.04", wslCommand: absent.command("wsl.exe") })).toEqual({
			ok: true,
			installed: false,
			installCommand: targets.buildRemoteInstallCommand(),
		});

		const picked = await targets.findFreeLoopbackPort([8300]);
		expect(typeof picked).toBe("number");
		expect(picked).toBeGreaterThan(0);
		expect(picked).not.toBe(8300);

		expect(await targets.probeWslMusepi({ distro: "-bad" })).toEqual({ ok: false, reason: "invalid-distro" });
	});

	it("appends the isolated install command when startWslDaemon fails with musepi not found", async () => {
		const port = await freePort();
		const fakes = useFakes({
			"wsl.exe": 'process.stderr.write("sh: 1: musepi: command not found\\n"); process.exit(127);',
		});
		const res = await targets.startWslDaemon({
			targetId: "wsl-missing",
			distro: "Ubuntu-24.04",
			port,
			wslCommand: fakes.command("wsl.exe"),
		});
		expect(res.ok).toBe(false);
		expect(res.status.status).toBe("failed");
		expect(res.status.error).toContain("Ubuntu-24.04");
		expect(res.status.error).toContain("$HOME/.musepi/bin");
	});
});

describe("wsl distro GUID pinning, stdio bridge and explicit install (Orca parity)", () => {
	it("parses Lxss registry output into lowercased GUIDs and WSL versions", () => {
		const raw = [
			"HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{11111111-2222-3333-4444-555555555555}",
			"    State    REG_DWORD    0x1",
			"    DistributionName    REG_SZ    Ubuntu-24.04",
			"    Flags    REG_DWORD    0xf",
			"",
			"HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE}",
			"    DistributionName    REG_SZ    Debian",
			"    Flags    REG_DWORD    0x7",
			"",
			"End of search: 2 match(es) found.",
		].join("\r\n");
		expect(targets.parseWslDistroRegistrations(raw)).toEqual([
			{ id: "11111111-2222-3333-4444-555555555555", distro: "Ubuntu-24.04", version: 2 },
			{ id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", distro: "Debian", version: 1 },
		]);
	});

	it("reads distro registry GUID via reg.exe seam and handles missing/invalid distros", async () => {
		const regOut = [
			"HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE}",
			"    DistributionName    REG_SZ    Ubuntu-24.04",
			"    Flags    REG_DWORD    0xf",
		].join("\r\n");
		const fakes = useFakes({ "reg.exe": `process.stdout.write(${JSON.stringify(regOut)});` });
		expect(
			await targets.readWslDistroRegistryId({
				distro: "ubuntu-24.04",
				regCommand: fakes.command("reg.exe"),
			}),
		).toEqual({
			ok: true,
			guid: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
			version: 2,
			distro: "Ubuntu-24.04",
		});
		expect(
			await targets.readWslDistroRegistryId({
				distro: "Nope",
				regCommand: fakes.command("reg.exe"),
			}),
		).toEqual({ ok: false, reason: "not-found" });
		expect(await targets.readWslDistroRegistryId({ distro: "-bad" })).toEqual({
			ok: false,
			reason: "invalid-distro",
		});
	});

	it("relays loopback TCP bytes bidirectionally over wsl stdio bridge and closes cleanly", async () => {
		const echoServer = net.createServer(socket => socket.pipe(socket));
		await new Promise(resolve => echoServer.listen(0, "127.0.0.1", resolve));
		servers.push(echoServer);
		const remotePort = echoServer.address().port;

		const relayScript = path.join(tmpDir(), "fake-wsl-relay.js");
		fs.writeFileSync(
			relayScript,
			[
				'const net = require("node:net");',
				'const port = Number(process.argv[process.argv.length - 1]);',
				'const s = net.connect({ host: "127.0.0.1", port });',
				's.on("connect", () => { process.stdin.pipe(s); s.pipe(process.stdout); });',
				's.on("end", () => process.exit(0));',
				's.on("error", () => process.exit(1));',
				'process.stdin.on("end", () => s.end());',
			].join("\n"),
		);

		const bridge = await targets.createWslStdioBridge({
			distro: "Ubuntu-24.04",
			localPort: 0,
			remotePort,
			wslCommand: "fake-wsl",
			spawnImpl: (_cmd, args, opts) => spawn(process.execPath, [relayScript, ...args], opts),
		});
		expect(bridge.port).toBeGreaterThan(0);
		expect(bridge.port).not.toBe(remotePort);

		const echoed = await new Promise((resolve, reject) => {
			const client = net.connect({ host: "127.0.0.1", port: bridge.port });
			let buf = "";
			client.on("connect", () => client.write("ping-stdio"));
			client.on("data", chunk => {
				buf += chunk.toString("utf8");
				if (buf.includes("ping-stdio")) {
					client.end();
					resolve(buf);
				}
			});
			client.on("error", reject);
		});
		expect(echoed).toBe("ping-stdio");
		await bridge.close();
		expect(await targets.portOpen(bridge.port)).toBe(false);
	});

	it("starts a WSL daemon through stdioBridge with distinct remotePort and explicit musepiPath", async () => {
		const localPort = await freePort();
		const remotePort = await freePort();
		const dir = tmpDir();
		const fakes = useFakes({
			"wsl.exe": [
				LOG_ARGV(dir),
				'const net = require("node:net");',
				'const args = process.argv.slice(2);',
				'if (args[3] === "/home/rog/.musepi/bin/musepi") {',
				'  const port = Number(args[6]);',
				'  const server = net.createServer(s => s.pipe(s));',
				'  server.listen(port, "127.0.0.1");',
				'  process.on("SIGTERM", () => { server.close(); process.exit(0); });',
				'} else if (args[3] === "sh" && args[5].includes("timeout_ms")) {',
				'  const port = Number(args[7]);',
				'  const deadline = Date.now() + (Number(args[8]) || 5000);',
				'  const probe = () => {',
				'    const s = net.connect({ host: "127.0.0.1", port });',
				'    s.on("connect", () => { s.destroy(); process.exit(0); });',
				'    s.on("error", () => {',
				'      if (Date.now() >= deadline) process.exit(1);',
				'      setTimeout(probe, 25);',
				'    });',
				'  };',
				'  probe();',
				'} else {',
				'  const port = Number(args[args.length - 1]);',
				'  const s = net.connect({ host: "127.0.0.1", port });',
				'  s.on("connect", () => { process.stdin.pipe(s); s.pipe(process.stdout); });',
				'  s.on("end", () => process.exit(0));',
				'  s.on("error", () => process.exit(1));',
				'  process.stdin.on("end", () => s.end());',
				'}',
			].join("\n"),
		});
		const started = await targets.startWslDaemon({
			targetId: "wsl-bridge-1",
			distro: "Ubuntu-24.04",
			port: localPort,
			remotePort,
			musepiPath: "/home/rog/.musepi/bin/musepi",
			stdioBridge: true,
			wslCommand: fakes.command("wsl.exe"),
		});
		expect(started.ok).toBe(true);
		expect(started.status.status).toBe("running");

		const echoed = await new Promise((resolve, reject) => {
			const client = net.connect({ host: "127.0.0.1", port: localPort });
			client.on("connect", () => client.write("hello-bridge"));
			client.on("data", chunk => {
				client.end();
				resolve(chunk.toString("utf8"));
			});
			client.on("error", reject);
		});
		expect(echoed).toBe("hello-bridge");
		const argv = readArgvLog(dir);
		expect(argv).toContain(`-d Ubuntu-24.04 -- /home/rog/.musepi/bin/musepi serve --port ${remotePort}`);

		await targets.stopTarget("wsl-bridge-1");
		expect(await targets.portOpen(localPort)).toBe(false);
	});

	it("runs explicit installWslMusepi against the isolated prefix and rejects invalid distros", async () => {
		const dir = tmpDir();
		const okFakes = useFakes({ "wsl.exe": `${LOG_ARGV(dir)} process.stdout.write("added 1 package\\n");` });
		const ok = await targets.installWslMusepi({
			distro: "Ubuntu-24.04",
			version: "0.8.6",
			wslCommand: okFakes.command("wsl.exe"),
		});
		expect(ok.ok).toBe(true);
		expect(ok.command).toBe(targets.buildRemoteInstallCommand({ version: "0.8.6" }));
		expect(readArgvLog(dir)[0]).toContain("-d Ubuntu-24.04 --exec sh -c");
		expect(readArgvLog(dir).join("\n")).toContain("$HOME/.musepi/bin");

		const failFakes = useFakes({ "wsl.exe": 'process.stderr.write("network error\\n"); process.exit(1);' });
		const fail = await targets.installWslMusepi({
			distro: "Ubuntu-24.04",
			wslCommand: failFakes.command("wsl.exe"),
		});
		expect(fail.ok).toBe(false);
		expect(fail.reason).toBe("install-failed");
		expect(fail.error).toContain("network error");

		expect(await targets.installWslMusepi({ distro: "-bad" })).toEqual({
			ok: false,
			reason: "invalid-distro",
		});
	});

	it("uses --exec for WSL sh -c helpers so login shells cannot swallow $1 or quotes", async () => {
		const { buildWslRelayArgs, buildWslWaitPortArgs } = require("../electron/wsl-stdio-bridge.cjs");
		expect(buildWslRelayArgs("Ubuntu-26.04", 45523).slice(0, 5)).toEqual([
			"-d",
			"Ubuntu-26.04",
			"--exec",
			"sh",
			"-c",
		]);
		expect(buildWslWaitPortArgs("Ubuntu-26.04", 45523, 5000).slice(0, 5)).toEqual([
			"-d",
			"Ubuntu-26.04",
			"--exec",
			"sh",
			"-c",
		]);

		const dir = tmpDir();
		const fakes = useFakes({ "wsl.exe": `${LOG_ARGV(dir)} process.stdout.write("musepi=0\\n");` });
		await targets.probeWslMusepi({ distro: "Ubuntu-26.04", wslCommand: fakes.command("wsl.exe") });
		expect(readArgvLog(dir)[0]).toContain("-d Ubuntu-26.04 --exec sh -c");
		expect(readArgvLog(dir)[0]).toContain("/mnt/*");
	});

	it("follows a renamed WSL distro when expectedGuid matches Lxss registration", async () => {
		const regOut = [
			"HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE}",
			"    DistributionName    REG_SZ    Ubuntu-Renamed",
			"    Flags    REG_DWORD    0xf",
		].join("\r\n");
		const fakes = useFakes({ "reg.exe": `process.stdout.write(${JSON.stringify(regOut)});` });
		expect(
			await targets.readWslDistroRegistryId({
				distro: "Ubuntu-24.04",
				expectedGuid: "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE",
				regCommand: fakes.command("reg.exe"),
			}),
		).toEqual({
			ok: true,
			guid: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
			version: 2,
			distro: "Ubuntu-Renamed",
			renamedFrom: "Ubuntu-24.04",
		});
		expect(
			await targets.readWslDistroRegistryId({
				distro: "Ubuntu-24.04",
				expectedGuid: "11111111-2222-3333-4444-555555555555",
				regCommand: fakes.command("reg.exe"),
			}),
		).toEqual({ ok: false, reason: "not-found" });
	});

	it("refuses Windows /mnt/* interop node/npm in installWslMusepi", async () => {
		const dir = tmpDir();
		const fakes = useFakes({
			"wsl.exe": `${LOG_ARGV(dir)} process.stderr.write("linux_npm_missing:/mnt/c/node/npm:none\\n"); process.exit(69);`,
		});
		const res = await targets.installWslMusepi({
			distro: "Ubuntu-26.04",
			wslCommand: fakes.command("wsl.exe"),
		});
		expect(res.ok).toBe(false);
		expect(res.reason).toBe("linux-npm-missing");
		expect(res.error).toContain("/mnt/c/node/npm");
		expect(res.error).toContain("Ubuntu-26.04");
		expect(readArgvLog(dir).join("\n")).toContain("linux_npm_missing");
	});

	it("restarts a running WSL daemon after a transient exit and honors stopTarget", async () => {
		const port = await freePort();
		const dir = tmpDir();
		const counterFile = path.join(dir, "wsl-count.txt");
		const fakes = useFakes(
			{
				"wsl.exe": [
					'const fs = require("node:fs");',
					'const net = require("node:net");',
					`const counterFile = ${JSON.stringify(counterFile)};`,
					"let n = 0; try { n = Number(fs.readFileSync(counterFile, 'utf8')) || 0; } catch {}",
					"n += 1; fs.writeFileSync(counterFile, String(n));",
					`const server = net.createServer(); server.listen(${port}, "127.0.0.1");`,
					'process.on("SIGTERM", () => { server.close(); process.exit(0); });',
					"if (n === 1) {",
					'  setTimeout(() => { process.stderr.write("WSL daemon dropped\\n"); server.close(() => process.exit(1)); }, 300);',
					"}",
				].join("\n"),
			},
			{ restartBackoffMs: [40, 80] },
		);
		const started = await targets.startWslDaemon({
			targetId: "wsl-restart-1",
			distro: "Ubuntu-26.04",
			port,
			wslCommand: fakes.command("wsl.exe"),
		});
		expect(started.ok).toBe(true);
		const deadline = Date.now() + 8000;
		for (;;) {
			const count = fs.existsSync(counterFile) ? Number(fs.readFileSync(counterFile, "utf8")) : 0;
			const status = targets.listTargets().find(t => t.targetId === "wsl-restart-1")?.status;
			if (count >= 2 && status === "running") break;
			if (Date.now() > deadline) throw new Error("WSL auto-restart timed out");
			await new Promise(resolve => setTimeout(resolve, 40));
		}
		expect(targets.classifyWslFailure("sh: 1: musepi: command not found")).toBe("blocked");
		expect(targets.classifyWslFailure("stdio bridge bind failed")).toBe("blocked");
		expect(targets.classifyWslFailure("WSL daemon dropped")).toBe("transient");

		await targets.stopTarget("wsl-restart-1");
		await new Promise(resolve => setTimeout(resolve, 250));
		expect(Number(fs.readFileSync(counterFile, "utf8"))).toBe(2);
	});

	it("validates staged offline WSL archives and streams them via readStagedWslArtifact/deployWslArtifact", async () => {
		const crypto = require("node:crypto");
		const vendorDir = tmpDir();
		expect(targets.readStagedWslArtifact({ vendorDir, arch: "x64" })).toEqual({
			available: false,
			reason: "artifact-not-bundled",
		});

		const payload = Buffer.from("fake-tar-gz-bytes");
		const sha256 = crypto.createHash("sha256").update(payload).digest("hex");
		fs.writeFileSync(path.join(vendorDir, "musepi-linux-x64.tar.gz"), payload);
		fs.writeFileSync(
			path.join(vendorDir, "manifest.json"),
			JSON.stringify({
				artifacts: {
					x64: { version: "0.8.6", arch: "x64", filename: "musepi-linux-x64.tar.gz", sha256, size: payload.length },
				},
			}),
		);
		const staged = targets.readStagedWslArtifact({ vendorDir, arch: "x86_64" });
		expect(staged.available).toBe(true);
		expect(staged.slot).toBe(`0.8.6-${sha256.slice(0, 8)}`);
		expect(targets.readStagedWslArtifact({ vendorDir, arch: "arm64" })).toEqual({
			available: false,
			reason: "arch-not-bundled",
			arch: "arm64",
		});

		// Corrupt archive -> sha256 mismatch refused locally before spawning wsl.exe.
		const badDir = tmpDir();
		fs.writeFileSync(path.join(badDir, "musepi-linux-x64.tar.gz"), Buffer.from("tampered"));
		fs.writeFileSync(
			path.join(badDir, "manifest.json"),
			JSON.stringify({
				artifacts: {
					x64: { version: "0.8.6", arch: "x64", filename: "musepi-linux-x64.tar.gz", sha256, size: payload.length },
				},
			}),
		);
		expect(targets.readStagedWslArtifact({ vendorDir: badDir, arch: "x64" }).reason).toBe("sha256-mismatch");

		// Stream via fake wsl.exe receiving stdin bytes and printing deploy marker.
		const receivedPath = path.join(tmpDir(), "received.bin");
		const deployed = await targets.deployWslArtifact({
			distro: "Ubuntu-26.04",
			arch: "x64",
			vendorDir,
			wslCommand: "fake-wsl",
			spawnImpl: (_cmd, args, opts) =>
				spawn(
					process.execPath,
					[
						"-e",
						[
							'const fs = require("node:fs");',
							`const out = fs.createWriteStream(${JSON.stringify(receivedPath)});`,
							"process.stdin.pipe(out);",
							'out.on("finish", () => { process.stdout.write("deployed=/home/u/.musepi/wsl-runtime/" + process.argv[2] + "/musepi:installed\\n"); });',
						].join("\n"),
						...args.slice(args.indexOf("--") + 1),
					],
					opts,
				),
		});
		expect(deployed).toEqual({
			ok: true,
			path: `/home/u/.musepi/wsl-runtime/${staged.slot}/musepi`,
			version: "0.8.6",
			arch: "x64",
			slot: staged.slot,
			cached: false,
			sha256,
		});
		expect(fs.readFileSync(receivedPath).equals(payload)).toBe(true);
	});

	it("installs remotely over SSH via tarball stream when bundled for Linux, else falls back to npm", async () => {
		const crypto = require("node:crypto");
		const vendorDir = tmpDir();
		const payload = Buffer.from("ssh-tar-bytes");
		const sha256 = crypto.createHash("sha256").update(payload).digest("hex");
		fs.writeFileSync(path.join(vendorDir, "musepi-linux-x64.tar.gz"), payload);
		fs.writeFileSync(
			path.join(vendorDir, "manifest.json"),
			JSON.stringify({
				artifacts: {
					x64: { version: "0.8.6", arch: "x64", filename: "musepi-linux-x64.tar.gz", sha256, size: payload.length },
				},
			}),
		);
		const receivedPath = path.join(tmpDir(), "ssh-received.bin");
		const slot = `0.8.6-${sha256.slice(0, 8)}`;
		const tarRes = await targets.installRemoteMusepi({
			destination: "me@linux-box",
			platform: "linux",
			arch: "x86_64",
			sshPort: 2222,
			vendorDir,
			sshCommand: "fake-ssh",
			spawnImpl: (_cmd, args, opts) => {
				expect(args).toContain("-p");
				expect(args).toContain("2222");
				expect(args.at(-1)).toContain("$HOME/.musepi/runtime");
				return spawn(
					process.execPath,
					[
						"-e",
						[
							'const fs = require("node:fs");',
							`const out = fs.createWriteStream(${JSON.stringify(receivedPath)});`,
							"process.stdin.pipe(out);",
							`out.on("finish", () => { process.stdout.write("deployed=/home/me/.musepi/runtime/${slot}/musepi:installed\\n"); });`,
						].join("\n"),
					],
					opts,
				);
			},
		});
		expect(tarRes).toEqual({
			ok: true,
			mode: "tarball",
			path: `/home/me/.musepi/runtime/${slot}/musepi`,
			version: "0.8.6",
			arch: "x64",
			slot,
			cached: false,
			sha256,
		});
		expect(fs.readFileSync(receivedPath).equals(payload)).toBe(true);

		const dir = tmpDir();
		const npmFakes = useFakes({ ssh: `${LOG_ARGV(dir)} process.stdout.write("added 1 package\\n");` });
		const npmRes = await targets.installRemoteMusepi({
			destination: "me@mac-box",
			platform: "darwin",
			arch: "arm64",
			vendorDir,
			sshCommand: npmFakes.command("ssh"),
		});
		expect(npmRes.ok).toBe(true);
		expect(npmRes.mode).toBe("npm");
		expect(readArgvLog(dir)[0]).toContain("npm install --prefix");

		expect(await targets.installRemoteMusepi({ destination: "-bad" })).toEqual({
			ok: false,
			reason: "invalid-destination",
		});
	});

	it("reads the WSL daemon ws.token via --exec and reports missing/invalid cleanly", async () => {
		const dir = tmpDir();
		const okFakes = useFakes({ "wsl.exe": `${LOG_ARGV(dir)} process.stdout.write("tok-abc-123\\n");` });
		expect(
			await targets.readWslDaemonToken({
				distro: "Ubuntu-26.04",
				wslCommand: okFakes.command("wsl.exe"),
			}),
		).toEqual({ ok: true, token: "tok-abc-123" });
		expect(readArgvLog(dir)[0]).toContain("-d Ubuntu-26.04 --exec sh -c");

		const missFakes = useFakes({ "wsl.exe": "process.exit(44);" });
		expect(
			await targets.readWslDaemonToken({
				distro: "Ubuntu-26.04",
				wslCommand: missFakes.command("wsl.exe"),
			}),
		).toMatchObject({ ok: false, reason: "token-not-found" });

		expect(await targets.readWslDaemonToken({ distro: "-bad" })).toEqual({
			ok: false,
			reason: "invalid-distro",
		});
	});

	it("forwards desktop plugin env vars to startWslDaemon via --exec env", async () => {
		const port = await freePort();
		const dir = tmpDir();
		const fakes = useFakes({ "wsl.exe": `${LOG_ARGV(dir)}\n${BIND(port)}` });
		const started = await targets.startWslDaemon({
			targetId: "wsl-env-1",
			distro: "Ubuntu-26.04",
			port,
			musepiPath: "/home/linn/.musepi/wsl-runtime/0.8.6/musepi",
			env: {
				MUSEPI_VERSION: "0.8.6",
				MUSEPI_PLUGIN_ARTIFACTS: "/mnt/d/MusePi/apps/desktop/dist/plugins",
				MUSEPI_BUNDLED_PLUGIN_ROOTS: "/mnt/d/MusePi/apps/desktop/vendor/daemon/desktop-plugins",
			},
			wslCommand: fakes.command("wsl.exe"),
		});
		expect(started.ok).toBe(true);
		expect(readArgvLog(dir)[0]).toBe(
			`-d Ubuntu-26.04 --exec env MUSEPI_VERSION=0.8.6 MUSEPI_PLUGIN_ARTIFACTS=/mnt/d/MusePi/apps/desktop/dist/plugins MUSEPI_BUNDLED_PLUGIN_ROOTS=/mnt/d/MusePi/apps/desktop/vendor/daemon/desktop-plugins /home/linn/.musepi/wsl-runtime/0.8.6/musepi serve --port ${port}`,
		);
		await targets.stopTarget("wsl-env-1");
	});

	it("remaps plugin manifest Windows drive keys to WSL mount paths and caches unchanged builds", () => {
		const src = tmpDir();
		const dst = tmpDir();
		const key = "D:/Projects/MusePi/apps/desktop/src/plugins/chat-view/index.ts";
		const entryKey = "D:/Projects/MusePi/apps/desktop/src/plugins/chat-view/page.tsx";
		const wslKey = "/mnt/d/Projects/MusePi/apps/desktop/src/plugins/chat-view/index.ts";
		const wslEntryKey = "/mnt/d/Projects/MusePi/apps/desktop/src/plugins/chat-view/page.tsx";
		fs.writeFileSync(path.join(src, "chat-view-page.js"), "export default 1;");
		fs.writeFileSync(path.join(dst, "stale.js"), "stale");
		fs.writeFileSync(
			path.join(src, "manifest.json"),
			JSON.stringify({
				stamp: 123,
				entries: { [entryKey]: { file: "chat-view-page.js", mtimeMs: 1, size: 17 } },
				declarations: { [key]: [{ slot: "main", file: "chat-view-page.js" }] },
				destinations: { [key]: [{ id: "bot", label: "Bots", icon: "robot" }] },
				surfaces: { [key]: { uiThemes: false, destinations: true } },
			}),
		);
		const out1 = targets.prepareWslPluginArtifacts(src, dst);
		if (process.platform === "win32") {
			expect(out1).toBe(targets.windowsPathToWslPosix(dst));
			const remapped = JSON.parse(fs.readFileSync(path.join(dst, "manifest.json"), "utf8"));
			expect(remapped.entries[wslEntryKey]).toEqual({ file: "chat-view-page.js", mtimeMs: 1, size: 17 });
			expect(remapped.declarations[wslKey]).toEqual([{ slot: "main", file: "chat-view-page.js" }]);
			expect(remapped.destinations[wslKey]).toEqual([{ id: "bot", label: "Bots", icon: "robot" }]);
			expect(remapped.surfaces[wslKey]).toEqual({ uiThemes: false, destinations: true });
			expect(fs.existsSync(path.join(dst, "chat-view-page.js"))).toBe(true);
			expect(fs.existsSync(path.join(dst, "stale.js"))).toBe(false);
			// Second run hits the stamp cache without rewriting manifest.json.
			fs.writeFileSync(path.join(dst, "manifest.json"), '{"cached":true}');
			expect(targets.prepareWslPluginArtifacts(src, dst)).toBe(out1);
			expect(fs.readFileSync(path.join(dst, "manifest.json"), "utf8")).toBe('{"cached":true}');
		} else {
			expect(out1).toBeNull();
		}
	});

	it("coalesces concurrent startWslDaemon calls into a single wsl.exe spawn", async () => {
		const port = await freePort();
		const dir = tmpDir();
		const fakes = useFakes({ "wsl.exe": `${LOG_ARGV(dir)}\n${BIND(port)}` });
		const input = {
			targetId: "wsl-single-flight-1",
			distro: "Ubuntu-26.04",
			port,
			wslCommand: fakes.command("wsl.exe"),
		};
		const [a, b, c] = await Promise.all([
			targets.startWslDaemon(input),
			targets.startWslDaemon(input),
			targets.startWslDaemon(input),
		]);
		expect(a.ok).toBe(true);
		expect(b).toBe(a);
		expect(c).toBe(a);
		expect(readArgvLog(dir)).toHaveLength(1);
		await targets.stopTarget("wsl-single-flight-1");
	});
});
