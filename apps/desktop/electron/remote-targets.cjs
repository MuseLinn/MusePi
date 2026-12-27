/**
 * Managed remote targets — the processes the shell spawns so a forwarded
 * endpoint can answer.
 *
 * Before this module the connection manager only *described* what a user had
 * to run (`ssh -N -L …`, `wsl.exe -d …`, `docker exec …`) and said the
 * lifecycle was a follow-up. It now runs those commands, which makes ownership
 * the central problem:
 *
 *  - **Identity is the child handle, never the number.** Every record keeps the
 *    `ChildProcess` object it spawned plus a per-spawn token, and only that
 *    handle is ever signalled. A recycled pid would name somebody else's
 *    process, and `process.kill(pid)` on it is precisely the bug this refuses.
 *  - **Nothing is adopted.** A listener that already answers before we spawn
 *    (the user's own tunnel, a launch-at-login daemon) is reported as
 *    `port-in-use` and left alone; a container this shell did not create is
 *    never removed. `stop` on an unknown target is a no-op that says so.
 *  - **A crash is a failure, not a silence.** ssh writes its reason to stderr;
 *    that text becomes the target's status instead of "tunnel closed".
 *  - **One tunnel per target.** A second start while the first is live is
 *    refused, so two `-L` binds cannot race for the same local port.
 *
 * Pure Node — no electron import — so the whole lifecycle is unit-testable
 * against a fake `ssh` binary (see `apps/desktop/test/remote-targets.test.cjs`).
 */
"use strict";

const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { buildWslWaitPortArgs, createWslStdioBridge } = require("./wsl-stdio-bridge.cjs");
const {
	buildPosixArtifactDeployScript,
	deployWslArtifact,
	normalizeWslArch,
	parseDeployMarker,
	probeWslArch,
	readStagedWslArtifact,
	runWslExec,
} = require("./wsl-artifact-deploy.cjs");

const SSH_CONNECT_TIMEOUT_MS = 20_000;
const DAEMON_START_TIMEOUT_MS = 60_000;
const TERMINATE_GRACE_MS = 3_000;
const STDERR_TAIL_LINES = 24;
/** Auto-restart backoff for ssh tunnels killed by a transient cause (network
 *  drop, sleep/wake, remote reset). Auth/bind failures are permanent and
 *  never restart — see `isTransientExit`. */
const RESTART_BACKOFF_MS = [1_000, 3_000, 8_000];
const PERMANENT_EXIT_PATTERN =
	/Permission denied|Host key verification failed|Address already in use|Could not resolve hostname|not installed or not on PATH|No such file or directory|remote port forwarding failed|windows-shell/i;
const WINDOWS_SHELL_PATTERN =
	/CommandNotFoundException|is not recognized as an internal or external command|ParserError|TerminatorExpectedAtEndOfString/i;

/**
 * Validate loopback-only SSH reverse-forward specs.
 * Both ends always bind `127.0.0.1` so a user's local proxy or auth-gateway
 * is never exposed to the remote host's LAN/Tailscale/public interfaces.
 */
function normalizeReverseForwards(raw) {
	if (!Array.isArray(raw) || raw.length === 0) return [];
	const out = [];
	for (const entry of raw) {
		if (!entry || typeof entry !== "object") {
			throw new Error("invalid reverseForward entry");
		}
		const remotePort = Number(entry.remotePort);
		const localPort = Number(entry.localPort);
		if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
			throw new Error(`invalid reverseForward remotePort: ${entry.remotePort}`);
		}
		if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) {
			throw new Error(`invalid reverseForward localPort: ${entry.localPort}`);
		}
		out.push({ remotePort, localPort });
	}
	return out;
}

/**
 * Classify an SSH exit/stderr string so auto-restart and the UI agree:
 * - `"blocked"`: user action required (auth, host key, port conflict, DNS,
 *   reverse-forward bind failure, or remote Windows shell without POSIX `sh`).
 * - `"transient"`: worth bounded backoff retry (reset, drop, timeout).
 */
function classifySshFailure(errorText) {
	if (!errorText) return "transient";
	return PERMANENT_EXIT_PATTERN.test(errorText) ? "blocked" : "transient";
}

function isWindowsShellError(text) {
	return Boolean(text) && WINDOWS_SHELL_PATTERN.test(text);
}

/** POSIX single-quote escaping for arguments passed inside one ssh command line. */
function posixSingleQuote(value) {
	return `'${String(value).replace(/'/g, "'\\''")}'`;
}

/** Test seam: a fake spawn lets a test drive the lifecycle without a real ssh. */
let spawnImpl = spawn;
/** Test seam: shorten the port poll so a suite does not wait real seconds. */
let timeouts = {
	ssh: SSH_CONNECT_TIMEOUT_MS,
	daemon: DAEMON_START_TIMEOUT_MS,
	terminateGrace: TERMINATE_GRACE_MS,
	restartBackoff: RESTART_BACKOFF_MS,
};

/**
 * Records of the processes this shell owns, keyed by target id.
 *
 * The map *is* the ownership claim: a record only exists because we called
 * `spawn` for it, and it is deleted when that child is gone, so "is this
 * process ours" is answered by presence here — never by a port being busy.
 */
const owned = new Map();
/** In-flight startWslDaemon promises per targetId so concurrent callers never spawn duplicate daemons. */
const startingWsl = new Map();
let spawnSeq = 0;
const statusListeners = new Set();

function resetForTests(options = {}) {
	spawnImpl = options.spawn ?? spawn;
	timeouts = {
		ssh: options.sshTimeoutMs ?? SSH_CONNECT_TIMEOUT_MS,
		daemon: options.daemonTimeoutMs ?? DAEMON_START_TIMEOUT_MS,
		terminateGrace: options.terminateGraceMs ?? TERMINATE_GRACE_MS,
		restartBackoff: options.restartBackoffMs ?? RESTART_BACKOFF_MS,
	};
	for (const record of owned.values()) {
		clearTimeout(record.restartTimer);
		try {
			record.child?.kill?.("SIGKILL");
		} catch {
			// already gone
		}
	}
	owned.clear();
	statusListeners.clear();
}

/** Whether an ssh exit looks transient (worth one of the bounded restarts). */
function isTransientExit(errorText) {
	return classifySshFailure(errorText) === "transient";
}

/**
 * Classify a WSL daemon failure as permanent (`blocked`) or retryable (`transient`).
 *
 * Missing `musepi`, unknown distro names, permission errors, and bridge bind
 * failures will not heal on retry; unexpected exits (e.g. `wsl --shutdown`,
 * sleep/wake, relay drop) are transient and eligible for bounded restarts.
 */
function classifyWslFailure(errorText) {
	const text = String(errorText ?? "");
	if (
		/musepi.*(not found|No such file|ENOENT|cannot find)|command not found|no distribution with the supplied name|not-found|invalid-distro|no stdio relay runtime|stdio bridge bind failed|Permission denied|EACCES/i.test(
			text,
		)
	) {
		return "blocked";
	}
	return "transient";
}

/**
 * Schedule a bounded auto-restart after an unexpected ssh or running WSL exit.
 *
 * Only records that reached active service (`desired === true`) restart; an
 * explicit `stopTarget` or an initial startup failure leaves `desired === false`.
 */
function scheduleRestart(record) {
	if ((record.kind !== "ssh" && record.kind !== "wsl") || !record.desired) return;
	const backoff = timeouts.restartBackoff;
	if (record.restarts >= backoff.length) return;
	const transient =
		record.kind === "wsl" ? classifyWslFailure(record.error) === "transient" : isTransientExit(record.error);
	if (!transient) return;
	const delay = backoff[record.restarts];
	record.restarts += 1;
	record.error = `${record.error} — restarting in ${Math.round(delay / 1000)}s (attempt ${record.restarts}/${backoff.length})`;
	emit(record);
	record.restartTimer = setTimeout(() => {
		record.restartTimer = null;
		if (!record.desired) return;
		// Carry the attempt count into the replacement record: without it
		// every restart would start from zero and loop forever.
		const restart =
			record.kind === "wsl"
				? startWslDaemon(record.startInput, { restarts: record.restarts })
				: startSshTunnel(record.startInput, { restarts: record.restarts });
		void restart.catch(() => {});
	}, delay);
	record.restartTimer.unref?.();
}

function onStatus(listener) {
	statusListeners.add(listener);
	return () => statusListeners.delete(listener);
}

function emit(record) {
	const snapshot = statusOf(record);
	for (const listener of statusListeners) {
		try {
			listener(snapshot);
		} catch {
			// a renderer that went away must not break the supervisor
		}
	}
	return snapshot;
}

/** True while the handle we spawned is the process that is still running. */
function stillOwned(record) {
	if (!record?.child) return false;
	// The pid check catches a handle whose process object was replaced; the
	// exit/signal fields catch one that ended without an `exit` we handled.
	return record.child.pid === record.pid && record.child.exitCode === null && record.child.signalCode === null;
}

function stderrTail(record) {
	const text = record.stderr.join("").trim();
	if (!text) return "";
	const lines = text.split(/\r?\n/).filter(line => line.trim().length > 0);
	return lines.slice(-8).join("\n");
}

function statusOf(record) {
	return {
		targetId: record.targetId,
		kind: record.kind,
		status: record.status,
		pid: record.pid ?? null,
		startedAt: record.startedAt ?? null,
		listeningPort: record.listeningPort ?? null,
		/** ssh/docker/wsl's own words, not a generic "failed". */
		error: record.error ?? null,
		stderr: stderrTail(record),
		command: record.displayCommand ?? null,
	};
}

/** True if `127.0.0.1:port` accepts TCP connections right now. */
function portOpen(port) {
	return new Promise(resolve => {
		const socket = net.connect({ host: "127.0.0.1", port });
		const done = ok => {
			socket.removeAllListeners();
			socket.destroy();
			resolve(ok);
		};
		socket.once("connect", () => done(true));
		socket.once("error", () => done(false));
		socket.setTimeout(700, () => done(false));
	});
}

/**
 * Poll until the forwarded port answers, the child dies, or time runs out.
 *
 * Returns `"open"`, `"exited"` (the child is gone) or `"timeout"`. The caller
 * decides what each one means for the target's status, so this never guesses.
 */
async function waitForPort(port, timeoutMs, stillRunning) {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		if (!stillRunning()) return "exited";
		if (await portOpen(port)) return "open";
		if (Date.now() >= deadline) return "timeout";
		await new Promise(resolve => setTimeout(resolve, 200));
	}
}

/** Quote a word for display only; argv is never built from this. */
function shellWord(value) {
	return /^[A-Za-z0-9_@%+=:,./\\-]+$/.test(value) ? value : `"${value.replace(/"/g, '\\"')}"`;
}

function displayCommand(file, args) {
	return [file, ...args].map(shellWord).join(" ");
}

/**
 * `ssh -N -L` arguments for one target.
 *
 * `BatchMode=yes` is deliberate: a tunnel has no terminal, so a password or
 * host-key prompt would hang the connect instead of failing. In batch mode ssh
 * exits and prints its reason, which is the text the row shows. The host key
 * is never auto-accepted — `ExitOnForwardFailure=yes` makes a bind conflict
 * fail immediately rather than leave a silent tunnel behind.
 */
function buildSshTunnelArgs(input) {
	const args = ["-N", "-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes"];
	if (Number.isInteger(input.sshPort) && input.sshPort > 0 && input.sshPort !== 22) {
		args.push("-p", String(input.sshPort));
	}
	if (input.keyPath) args.push("-i", input.keyPath);
	// A ProxyJump chain survives verbatim: ssh resolves the comma list itself,
	// so a bastion the user configured in ~/.ssh/config keeps working here.
	if (input.proxyJump) args.push("-J", input.proxyJump);
	for (const fwd of normalizeReverseForwards(input.reverseForwards)) {
		args.push("-R", `127.0.0.1:${fwd.remotePort}:127.0.0.1:${fwd.localPort}`);
	}
	args.push("-L", `${input.localPort}:127.0.0.1:${input.remotePort}`, input.destination);
	return args;
}

/**
 * Ask a remote host what it can run — on that host, through ssh.
 *
 * The local probes (`detectDocker`, `listWslDistros`) run against this machine,
 * so "remote + container" could only be refused. Refusing was correct while the
 * question could not be asked; asking it is one ssh exec, using the same
 * destination, key and jump chain the tunnel already uses.
 *
 * `BatchMode=yes` for the same reason the tunnel uses it: there is no terminal,
 * so a password or host-key prompt must fail fast instead of hanging the form.
 *
 * The wire between the two ends is one line per fact, so nothing here depends
 * on quoting a nested command substitution:
 *
 *   docker=1:<version>   a docker CLI answered with its server version
 *   docker=0:<reason>    missing, or its daemon is not running
 *   wsl=1                `wsl.exe -l -q` answered; its names follow, one line each
 *   wsl=0                not Windows, or no WSL
 *
 * A fact the host does not print stays absent rather than defaulting, so an
 * unreachable host and a host without docker remain distinguishable.
 */
async function probeRemoteCapabilities(input = {}) {
	const destination = input.destination;
	if (!destination) return { ok: false, reason: "missing-destination" };
	const daemonPort = Number.isInteger(input.daemonPort) && input.daemonPort >= 1 && input.daemonPort <= 65535
		? input.daemonPort
		: null;
	const script = [
		'echo "os=$(uname -s 2>/dev/null || echo unknown)"',
		'echo "arch=$(uname -m 2>/dev/null || echo unknown)"',
		'deployed=$(ls -1t "$HOME/.musepi/runtime"/*/musepi "$HOME/.musepi/wsl-runtime"/*/musepi 2>/dev/null | head -n1 || true); if [ -n "$deployed" ] && [ -x "$deployed" ]; then mv=$("$deployed" --version 2>/dev/null | head -n1); echo "musepi=1:$deployed:$mv"; elif command -v musepi >/dev/null 2>&1; then mp=$(command -v musepi); mv=$(musepi --version 2>/dev/null | head -n1); echo "musepi=1:$mp:$mv"; elif [ -x "$HOME/.musepi/bin/musepi" ]; then mv=$("$HOME/.musepi/bin/musepi" --version 2>/dev/null | head -n1); echo "musepi=1:$HOME/.musepi/bin/musepi:$mv"; elif [ -x "$HOME/.musepi/bin/node_modules/.bin/musepi" ]; then mv=$("$HOME/.musepi/bin/node_modules/.bin/musepi" --version 2>/dev/null | head -n1); echo "musepi=1:$HOME/.musepi/bin/node_modules/.bin/musepi:$mv"; else echo musepi=0; fi',
		...(daemonPort !== null
			? [
					`if (echo >/dev/tcp/127.0.0.1/${daemonPort}) >/dev/null 2>&1; then echo daemon=1; elif command -v ss >/dev/null 2>&1 && ss -tln 2>/dev/null | grep -q ":${daemonPort} "; then echo daemon=1; else echo daemon=0; fi`,
				]
			: []),
		'if command -v docker >/dev/null 2>&1; then derr=$(docker info --format "{{.ServerVersion}}" 2>&1); if [ $? -eq 0 ] && [ -n "$derr" ]; then echo "docker=1:$derr"; elif echo "$derr" | grep -iq "permission denied"; then echo "docker=0:docker-permission-denied"; else echo "docker=0:daemon-unreachable"; fi; else echo docker=0:docker-not-found; fi',
		"if command -v wsl.exe >/dev/null 2>&1; then echo wsl=1; wsl.exe -l -q 2>/dev/null; else echo wsl=0; fi",
	].join("; ");
	const args = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8"];
	if (Number.isInteger(input.sshPort) && input.sshPort > 0 && input.sshPort !== 22) {
		args.push("-p", String(input.sshPort));
	}
	if (input.keyPath) args.push("-i", input.keyPath);
	if (input.proxyJump) args.push("-J", input.proxyJump);
	args.push(destination, script);
	const result = await runOnce(input.sshCommand ?? "ssh", args, 20_000);
	if (!result.ok) {
		const rawError = (result.stderr || result.stdout).trim();
		if (isWindowsShellError(rawError)) {
			return {
				ok: false,
				reason: "windows-shell",
				error:
					"Remote default shell is Windows PowerShell/CMD (no POSIX sh). Point this SSH target at a WSL distribution alias (e.g. host-wsl) or run the daemon natively on Windows and forward its port.",
				rawError,
			};
		}
		return { ok: false, reason: "unreachable", error: rawError };
	}
	const lines = result.stdout
		.split(/\r?\n/)
		.map(line => line.trim())
		.filter(Boolean);
	const parsed = { ok: true, docker: null, wsl: null, platform: null, arch: null, musepi: null, daemonListening: null };
	for (const line of lines) {
		if (line.startsWith("os=")) {
			const osName = line.slice(3).toLowerCase();
			parsed.platform = osName.includes("linux")
				? "linux"
				: osName.includes("darwin")
					? "darwin"
					: osName.includes("mingw") || osName.includes("msys") || osName.includes("cygwin")
						? "windows"
						: osName || null;
		} else if (line.startsWith("arch=")) {
			parsed.arch = line.slice(5) || null;
		} else if (line.startsWith("musepi=1:")) {
			const rest = line.slice(9);
			const sepIdx = rest.indexOf(":");
			if (sepIdx >= 0) {
				parsed.musepi = {
					installed: true,
					path: rest.slice(0, sepIdx),
					version: rest.slice(sepIdx + 1).trim() || undefined,
				};
			} else {
				parsed.musepi = { installed: true, path: rest };
			}
		} else if (line === "musepi=0") parsed.musepi = { installed: false };
		else if (line === "daemon=1") parsed.daemonListening = true;
		else if (line === "daemon=0") parsed.daemonListening = false;
		else if (line.startsWith("docker=1:")) parsed.docker = { available: true, version: line.slice(9) };
		else if (line.startsWith("docker=0:")) parsed.docker = { available: false, reason: line.slice(9) };
		else if (line === "wsl=1") parsed.wsl = { available: true, distros: [] };
		else if (line === "wsl=0") parsed.wsl = { available: false };
		// After `wsl=1` every remaining line is a distribution name exactly as
		// `wsl.exe -l -q` printed it.
		else if (parsed.wsl?.available) parsed.wsl.distros.push(line);
	}
	return parsed;
}

/**
 * Layer 2 of the three-tier SSH bootstrap: start an already-installed remote
 * `musepi` daemon detached over SSH so the tunnel can attach to `127.0.0.1:<port>`.
 */
async function startRemoteMusepiDaemon(input = {}) {
	const destination = typeof input.destination === "string" ? input.destination.trim() : "";
	if (!destination || destination.startsWith("-")) {
		return { ok: false, reason: "invalid-destination" };
	}
	const remotePort = Number(input.remotePort);
	if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
		return { ok: false, reason: "invalid-port" };
	}
	const musepiBin =
		typeof input.musepiPath === "string" && input.musepiPath.trim() ? input.musepiPath.trim() : "musepi";
	const logPath = `/tmp/musepi-daemon-${remotePort}.log`;
	const cmd = `nohup ${posixSingleQuote(musepiBin)} serve --port ${remotePort} >${posixSingleQuote(logPath)} 2>&1 < /dev/null & echo $!`;
	const args = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"];
	if (Number.isInteger(input.sshPort) && input.sshPort > 0 && input.sshPort !== 22) {
		args.push("-p", String(input.sshPort));
	}
	if (input.keyPath) args.push("-i", input.keyPath);
	if (input.proxyJump) args.push("-J", input.proxyJump);
	args.push(destination, cmd);
	const result = await runOnce(input.sshCommand ?? "ssh", args, 20_000);
	if (!result.ok) {
		const rawError = (result.stderr || result.stdout).trim();
		if (isWindowsShellError(rawError)) {
			return { ok: false, reason: "windows-shell", error: rawError };
		}
		return { ok: false, reason: "start-failed", error: rawError };
	}
	const pidLine = result.stdout
		.split(/\r?\n/)
		.map(line => line.trim())
		.filter(Boolean)
		.at(-1);
	const pid = pidLine && /^\d+$/.test(pidLine) ? Number(pidLine) : null;
	return { ok: true, pid, logPath };
}

function buildRemoteSshBaseArgs(input, connectTimeoutSec = 10) {
	const args = ["-o", "BatchMode=yes", "-o", `ConnectTimeout=${connectTimeoutSec}`];
	if (Number.isInteger(input.sshPort) && input.sshPort > 0 && input.sshPort !== 22) {
		args.push("-p", String(input.sshPort));
	}
	if (input.keyPath) args.push("-i", input.keyPath);
	if (input.proxyJump) args.push("-J", input.proxyJump);
	return args;
}

/**
 * Layer 3 of the three-tier SSH bootstrap: explicit, copyable install command
 * shown only after the user chooses to install MusePi on a remote POSIX host.
 */
function buildRemoteInstallCommand(options = {}) {
	const installDir =
		typeof options.installDir === "string" && options.installDir.trim()
			? options.installDir.trim()
			: "$HOME/.musepi/bin";
	const version = typeof options.version === "string" && options.version.trim() ? options.version.trim() : null;
	const pkg = version ? `@musepi/coding-agent@${version}` : "@musepi/coding-agent";
	return `mkdir -p "${installDir}" && npm install --prefix "${installDir}" --no-save ${posixSingleQuote(pkg)}`;
}

/**
 * Explicit user-triggered remote install over SSH (Orca parity: no manual paste).
 *
 * When the remote host is Linux and a matching staged tarball exists locally,
 * streams the archive over SSH stdin with SHA-256 verification and atomic move.
 * Otherwise falls back to running `buildRemoteInstallCommand()` over SSH.
 */
async function installRemoteMusepi(input = {}) {
	const destination = typeof input.destination === "string" ? input.destination.trim() : "";
	if (!destination || destination.startsWith("-")) {
		return { ok: false, reason: "invalid-destination" };
	}
	const sshCommand = input.sshCommand ?? "ssh";
	const spawnOverride = input.spawnImpl ?? spawnImpl;
	const baseArgs = buildRemoteSshBaseArgs(input, 10);

	const isLinux = typeof input.platform === "string" && input.platform.toLowerCase().includes("linux");
	const arch = normalizeWslArch(input.arch);
	if (input.preferBundled !== false && isLinux && arch) {
		const staged = readStagedWslArtifact({ vendorDir: input.vendorDir, arch });
		if (staged.available) {
			const script = buildPosixArtifactDeployScript("", '"$HOME/.musepi/runtime"');
			const remoteCmd = [
				"sh",
				"-c",
				posixSingleQuote(script),
				"--",
				"''",
				posixSingleQuote(staged.slot),
				posixSingleQuote(staged.sha256),
				posixSingleQuote(staged.binaryName),
			].join(" ");
			const res = await runWslExec(sshCommand, [...baseArgs, destination, remoteCmd], {
				stdinFilePath: staged.archivePath,
				timeoutMs: input.timeoutMs ?? 180_000,
				spawnImpl: spawnOverride,
			});
			if (!res.ok) {
				const rawError = (res.stderr || res.stdout).trim();
				if (isWindowsShellError(rawError)) {
					return { ok: false, reason: "windows-shell", error: rawError };
				}
				return {
					ok: false,
					reason: res.code === 70 ? "sha256-mismatch" : res.code === 71 ? "binary-missing" : "deploy-failed",
					error: rawError || "Remote tarball deploy failed",
				};
			}
			const parsed = parseDeployMarker(res.stdout, staged);
			if (!parsed.ok) return parsed;
			return { ...parsed, mode: "tarball" };
		}
	}

	const cmd = buildRemoteInstallCommand({ version: input.version });
	const result = await runOnce(sshCommand, [...baseArgs, destination, cmd], input.timeoutMs ?? 180_000);
	if (!result.ok) {
		const rawError = (result.stderr || result.stdout).trim();
		if (isWindowsShellError(rawError)) {
			return { ok: false, reason: "windows-shell", error: rawError };
		}
		return { ok: false, reason: "install-failed", error: rawError || "Remote install failed" };
	}
	return { ok: true, mode: "npm", command: cmd, output: result.stdout.trim() };
}

function spawnOwned(record, file, args) {
	const child = spawnImpl(file, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
	record.child = child;
	record.pid = child.pid ?? null;
	record.token = `spawn-${++spawnSeq}`;
	record.displayCommand = displayCommand(file, args);

	const pushStderr = chunk => {
		for (const line of String(chunk).split(/\r?\n/)) {
			if (!line.trim()) continue;
			record.stderr.push(line);
			if (record.stderr.length > STDERR_TAIL_LINES) record.stderr.shift();
		}
	};
	child.stderr?.on?.("data", pushStderr);
	child.stdout?.on?.("data", () => {
		// ssh -N prints nothing on success; draining stdout keeps the pipe from
		// filling and stalling the child.
	});
	child.on?.("error", err => {
		record.status = "failed";
		record.error =
			err && err.code === "ENOENT"
				? `${file} is not installed or not on PATH`
				: err instanceof Error
					? err.message
					: String(err);
		emit(record);
	});
	child.on?.("exit", (code, signal) => {
		void record.stdioBridge?.close?.().catch?.(() => {});
		record.stdioBridge = null;
		if (record.stopping) {
			// A teardown never rewrites a verdict that was already reached. The
			// timeout path marks `failed` and then terminates the child to release
			// the port; without this guard that exit reports `stopped`, so a
			// firewall drop, a slow host or WSL2 forwarding being off would read as
			// "the user pressed stop" and the reason would be lost.
			if (record.status !== "failed") record.status = "stopped";
			emit(record);
			return;
		}
		record.status = "failed";
		// ssh's own stderr is the reason a user can act on ("Permission denied
		// (publickey)", "Host key verification failed", "bind: Address already
		// in use"). Only when it said nothing does a generic line stand in.
		const tail = stderrTail(record);
		record.error =
			tail ||
			(signal ? `${file} was killed by ${signal}` : `${file} exited with code ${code === null ? "unknown" : code}`);
		emit(record);
		scheduleRestart(record);
	});
	return child;
}

/** Signal the handle we own, escalating to SIGKILL after the grace period. */
function terminate(record) {
	if (!stillOwned(record)) return;
	record.stopping = true;
	try {
		record.child.kill("SIGTERM");
	} catch {
		return;
	}
	const child = record.child;
	const pid = record.pid;
	setTimeout(() => {
		// Re-check identity: the handle must still be the same live process.
		if (child.pid !== pid || child.exitCode !== null || child.signalCode !== null) return;
		try {
			child.kill("SIGKILL");
		} catch {
			// gone between the check and the signal
		}
	}, timeouts.terminateGrace).unref?.();
}

/**
 * Start an ssh tunnel for one target.
 *
 * Refuses when the same target already owns a live tunnel, and refuses when
 * the local port already answers — that listener is somebody else's, and a
 * `-L` bind on it would fail anyway.
 */
async function startSshTunnel(target, internal = {}) {
	const existing = owned.get(target.id);
	if (existing && stillOwned(existing)) {
		return { ok: false, reason: "already-running", status: statusOf(existing) };
	}
	if (existing) owned.delete(target.id);

	const destination = target.destination;
	if (!destination) return { ok: false, reason: "missing-destination" };

	if (await portOpen(target.localPort)) {
		return {
			ok: false,
			reason: "port-in-use",
			error: `127.0.0.1:${target.localPort} is already listening — this shell did not start it, so it is left alone. Stop your own tunnel to manage this target here.`,
		};
	}

	let reverseForwards;
	try {
		reverseForwards = normalizeReverseForwards(target.reverseForwards);
	} catch (err) {
		return { ok: false, reason: "invalid-reverse-forward", error: err instanceof Error ? err.message : String(err) };
	}

	const args = buildSshTunnelArgs({
		localPort: target.localPort,
		remotePort: target.remotePort,
		destination,
		sshPort: target.sshPort,
		proxyJump: target.proxyJump,
		keyPath: target.keyPath,
		reverseForwards,
	});
	const record = {
		targetId: target.id,
		kind: "ssh",
		status: "connecting",
		startedAt: Date.now(),
		stderr: [],
		listeningPort: target.localPort,
		// The user asked for this tunnel: an unexpected exit may restart it
		// (bounded, transient causes only — see scheduleRestart). An explicit
		// stop clears `desired` and nothing restarts.
		desired: true,
		restarts: internal.restarts ?? 0,
		restartTimer: null,
		startInput: {
			id: target.id,
			localPort: target.localPort,
			remotePort: target.remotePort,
			destination,
			sshPort: target.sshPort,
			proxyJump: target.proxyJump,
			keyPath: target.keyPath,
			reverseForwards,
			sshCommand: target.sshCommand,
		},
	};
	owned.set(target.id, record);
	spawnOwned(record, target.sshCommand ?? "ssh", args);
	emit(record);

	const outcome = await waitForPort(target.localPort, timeouts.ssh, () => record.status !== "failed" && stillOwned(record));
	if (record.status === "failed") return { ok: false, reason: "failed", status: statusOf(record) };
	if (outcome === "open") {
		record.status = "running";
		record.restarts = 0;
		return { ok: true, status: emit(record) };
	}
	record.status = "failed";
	record.error = stderrTail(record) || `ssh did not open 127.0.0.1:${target.localPort} in time`;
	record.stopping = true;
	terminate(record);
	return { ok: false, reason: "timeout", status: emit(record) };
}

/**
 * Which command runs `docker`, and the argv that gets there.
 *
 * A docker CLI on another machine is reached the way every other remote action
 * here is: one ssh exec, with the same destination, key and jump chain the
 * tunnel uses. That is expressed as a *prefix*, not as a second set of
 * `runContainer`-shaped functions — the argv after `docker` is identical either
 * way, so there is one definition of "run a container" and one of "list them".
 *
 * `extraSshArgs` exists for the one thing a remote container additionally
 * needs: its published port lives on the far host's loopback, which this shell
 * cannot dial. The caller passes `-L` so the same ssh connection that execs the
 * daemon also forwards that port here.
 */
function dockerCommandFor(options, extraSshArgs = []) {
	const transport = options?.transport;
	if (!transport?.destination) {
		return { file: options?.dockerCommand ?? "docker", prefix: [] };
	}
	const args = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", ...extraSshArgs];
	if (Number.isInteger(transport.sshPort) && transport.sshPort > 0 && transport.sshPort !== 22) {
		args.push("-p", String(transport.sshPort));
	}
	if (transport.keyPath) args.push("-i", transport.keyPath);
	if (transport.proxyJump) args.push("-J", transport.proxyJump);
	args.push(transport.destination, "docker");
	return { file: transport.sshCommand ?? "ssh", prefix: args };
}

/** `docker ps --format` fields this module asks for. */
const DOCKER_PS_FORMAT = "{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}";

/**
 * Parse `docker ps` rows.
 *
 * Fixture shape (`--format "{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}"`):
 *   musepi-dev\tmusepi:latest\tUp 2 hours\t127.0.0.1:8300->8300/tcp
 * The pre-status 3-column shape still parses (status reads empty) so a fake or
 * an older docker shim does not silently drop a container.
 */
function parseDockerPs(output) {
	const rows = [];
	for (const line of String(output).split(/\r?\n/)) {
		if (!line.trim()) continue;
		const [name, image, ...rest] = line.split("\t");
		if (!name || !name.trim()) continue;
		const withStatus = rest.length >= 2;
		const status = withStatus ? (rest[0] ?? "").trim() : "";
		const ports = withStatus ? rest.slice(1).join("\t") : (rest[0] ?? "");
		rows.push({ name: name.trim(), image: (image ?? "").trim(), status, ports: parsePublishedPorts(ports) });
	}
	return rows;
}

/** `0.0.0.0:8300->8300/tcp, :::8300->8300/tcp` → host/container port pairs. */
function parsePublishedPorts(text) {
	const ports = [];
	for (const part of String(text).split(",")) {
		const match = /(?:^|:)(\d+)->(\d+)\/(tcp|udp)$/.exec(part.trim());
		if (!match) continue;
		const hostPort = Number(match[1]);
		const containerPort = Number(match[2]);
		if (!Number.isInteger(hostPort) || !Number.isInteger(containerPort)) continue;
		ports.push({ hostPort, containerPort, protocol: match[3] });
	}
	return ports;
}

/** Containers publishing the daemon's port, with the port it is mapped to. */
function containersPublishing(rows, daemonPort) {
	const matches = [];
	for (const row of rows) {
		for (const port of row.ports) {
			if (port.containerPort !== daemonPort) continue;
			matches.push({ name: row.name, image: row.image, hostPort: port.hostPort, containerPort: port.containerPort });
			break;
		}
	}
	return matches;
}

/** Run one short-lived docker/wsl query and resolve its stdout. */
function runOnce(file, args, timeoutMs = 15_000) {
	return new Promise(resolve => {
		let stdout = "";
		let stderr = "";
		let settled = false;
		const child = spawnImpl(file, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
		const finish = result => {
			if (settled) return;
			settled = true;
			resolve(result);
		};
		const timer = setTimeout(() => {
			try {
				child.kill("SIGKILL");
			} catch {
				// gone
			}
			finish({ ok: false, code: null, stdout, stderr: stderr || `${file} timed out` });
		}, timeoutMs);
		timer.unref?.();
		child.stdout?.on?.("data", chunk => {
			stdout += String(chunk);
		});
		child.stderr?.on?.("data", chunk => {
			stderr += String(chunk);
		});
		child.on?.("error", err => {
			clearTimeout(timer);
			finish({
				ok: false,
				code: null,
				stdout,
				stderr:
					err && err.code === "ENOENT"
						? `${file} is not installed or not on PATH`
						: err instanceof Error
							? err.message
							: String(err),
			});
		});
		child.on?.("exit", code => {
			clearTimeout(timer);
			finish({ ok: code === 0, code, stdout, stderr });
		});
	});
}

/** Classify Docker CLI stderr so permission issues and stopped daemons map to different fixes. */
function classifyDockerError(stderr) {
	const text = String(stderr ?? "");
	if (/not installed|not on PATH|ENOENT/i.test(text)) return "docker-not-found";
	if (/permission denied.*(docker\.sock|docker daemon socket)|got permission denied while trying to connect/i.test(text)) {
		return "docker-permission-denied";
	}
	return "daemon-unreachable";
}

/** Is a docker CLI reachable, and does its daemon answer? */
async function detectDocker(options = {}) {
	const command = dockerCommandFor(options);
	const timeoutMs = options.transport?.destination ? 15_000 : 6_000;
	const result = await runOnce(command.file, [...command.prefix, "info", "--format", "{{.ServerVersion}}"], timeoutMs);
	if (!result.ok) {
		return {
			available: false,
			reason: classifyDockerError(result.stderr),
			error: result.stderr.trim() || "docker did not answer",
		};
	}
	return { available: true, version: result.stdout.trim() };
}

/** Running containers, or the reason the list could not be read. */
async function listContainers(options = {}) {
	const command = dockerCommandFor(options);
	const timeoutMs = options.transport?.destination ? 15_000 : 6_000;
	const result = await runOnce(command.file, [...command.prefix, "ps", "--format", DOCKER_PS_FORMAT], timeoutMs);
	if (!result.ok) {
		return {
			ok: false,
			reason: classifyDockerError(result.stderr),
			error: result.stderr.trim() || "docker ps failed",
		};
	}
	return { ok: true, containers: parseDockerPs(result.stdout) };
}

/**
 * Start a container from an image with the documented publish command.
 *
 * Ownership is recorded only after `docker run` succeeds, so a stop can never
 * remove a container this shell failed to create.
 */
async function runContainer(input) {
	const name = input.name;
	const image = input.image ?? "musepi";
	if (!name) return { ok: false, reason: "missing-name" };
	if (owned.has(`docker-run:${name}`)) return { ok: false, reason: "already-running" };
	const command = dockerCommandFor(input);
	const args = ["run", "-d", "--name", name, "-p", `127.0.0.1:${input.port}:${input.port}`, image];
	const result = await runOnce(command.file, [...command.prefix, ...args], 120_000);
	if (!result.ok) return { ok: false, reason: "failed", error: result.stderr.trim() || "docker run failed" };
	const record = {
		targetId: `docker-run:${name}`,
		kind: "docker",
		status: "running",
		startedAt: Date.now(),
		stderr: [],
		listeningPort: input.port,
		containerName: name,
		remote: Boolean(input.transport?.destination),
		transport: input.transport?.destination ? input.transport : undefined,
		displayCommand: displayCommand(command.file, [...command.prefix, ...args]),
	};
	owned.set(record.targetId, record);
	return { ok: true, status: emit(record) };
}

/**
 * Start `musepi serve` inside an existing container as an owned child.
 *
 * Two ports, and they are different: the daemon must bind the port that is
 * published *inside* the container (`containerPort`), while this shell can only
 * observe the port the container maps to on the host (`hostPort`). Using the
 * host port for both — which this did — starts a daemon on a port nothing
 * publishes, so the poll never succeeds and the failure is misreported as "the
 * daemon did not start".
 *
 * `docker exec` is a client process: stopping it ends the client, and the
 * daemon inside the container is expected to exit with its stdio closed. The
 * container itself is never removed — this shell did not create it.
 *
 * A remote container needs one thing more than a local one, and it is not the
 * `docker` call: the container publishes its port on the *far* host's loopback,
 * which this machine cannot dial. So the ssh connection that execs the daemon
 * also carries `-L`, mapping the same port from here to there. One child, two
 * jobs; stopping it drops both, which is exactly the lifetime a user expects.
 */
async function execContainer(input) {
	const key = input.targetId;
	const existing = owned.get(key);
	if (existing && stillOwned(existing)) return { ok: false, reason: "already-running", status: statusOf(existing) };
	if (existing) owned.delete(key);
	const containerPort = input.containerPort ?? input.port;
	const hostPort = input.hostPort ?? containerPort;
	if (await portOpen(hostPort)) {
		return {
			ok: false,
			reason: "port-in-use",
			error: `127.0.0.1:${hostPort} is already listening — this shell did not start it, so it is left alone.`,
		};
	}
	let reverseForwards = [];
	if (input.transport?.destination && input.reverseForwards !== undefined) {
		try {
			reverseForwards = normalizeReverseForwards(input.reverseForwards);
		} catch (err) {
			return {
				ok: false,
				reason: "invalid-reverse-forward",
				error: err instanceof Error ? err.message : String(err),
			};
		}
	}
	const forward = input.transport?.destination
		? [
				"-o",
				"ExitOnForwardFailure=yes",
				...reverseForwards.flatMap(fwd => ["-R", `127.0.0.1:${fwd.remotePort}:127.0.0.1:${fwd.localPort}`]),
				"-L",
				`${hostPort}:127.0.0.1:${hostPort}`,
			]
		: [];
	const command = dockerCommandFor(input, forward);
	const args = ["exec", input.container, "musepi", "serve", "--port", String(containerPort)];
	const record = {
		targetId: key,
		kind: "docker",
		status: "connecting",
		startedAt: Date.now(),
		stderr: [],
		listeningPort: hostPort,
		containerName: input.container,
		remote: Boolean(input.transport?.destination),
	};
	owned.set(key, record);
	spawnOwned(record, command.file, [...command.prefix, ...args]);
	emit(record);
	const outcome = await waitForPort(hostPort, timeouts.daemon, () => record.status !== "failed" && stillOwned(record));
	if (record.status === "failed") return { ok: false, reason: "failed", status: statusOf(record) };
	if (outcome === "open") {
		record.desired = true;
		record.restarts = 0;
		record.status = "running";
		return { ok: true, status: emit(record) };
	}
	record.status = "failed";
	record.error =
		stderrTail(record) ||
		`docker exec did not open 127.0.0.1:${hostPort} in time — is container port ${containerPort} published?`;
	record.stopping = true;
	terminate(record);
	return { ok: false, reason: "timeout", status: emit(record) };
}

/** `wsl.exe -l -q` argv (the distribution list the form renders). */
function wslListArgs() {
	return ["-l", "-q"];
}

/**
 * Decode `wsl.exe` output.
 *
 * Real output is UTF-16LE, but the same command prints UTF-8 under some
 * configurations; a NUL-interleaved string is the UTF-16 form read as bytes,
 * so the presence of NULs decides the decoding rather than the platform.
 */
function decodeWslOutput(raw) {
	const text = String(raw);
	if (!text.includes("\u0000")) return text;
	// Re-encode the Latin-1 view back to bytes, then read it as UTF-16LE.
	return Buffer.from(text, "latin1").toString("utf16le");
}

/** Distributions installed for WSL, or why the list is unknown. */
async function listWslDistros(options = {}) {
	const result = await runOnce(options.wslCommand ?? "wsl.exe", wslListArgs(), options.timeoutMs ?? 5_000);
	if (!result.ok) {
		return {
			ok: false,
			reason: /not installed|not on PATH|ENOENT/.test(result.stderr) ? "wsl-not-found" : "failed",
			error: result.stderr.trim() || "wsl.exe -l -q failed",
		};
	}
	const text = decodeWslOutput(result.stdout);
	return { ok: true, output: text };
}

/** Read the WSL daemon's per-boot loopback `ws.token` (never persisted by caller). */
async function readWslDaemonToken(options = {}) {
	const distro = typeof options.distro === "string" ? options.distro.trim() : "";
	if (!distro || distro.startsWith("-")) return { ok: false, reason: "invalid-distro" };
	const result = await runOnce(
		options.wslCommand ?? "wsl.exe",
		[
			"-d",
			distro,
			"--exec",
			"sh",
			"-c",
			'for f in /tmp/musepi-daemon/ws.token "${XDG_RUNTIME_DIR:-}/musepi-daemon/ws.token" "$HOME/.musepi/daemon/ws.token"; do if [ -n "$f" ] && [ -f "$f" ]; then cat "$f"; exit 0; fi; done; exit 44',
		],
		options.timeoutMs ?? 15_000,
	);
	if (!result.ok) {
		return {
			ok: false,
			reason: result.code === 44 ? "token-not-found" : "read-failed",
			error: (result.stderr || result.stdout).trim(),
		};
	}
	const token = result.stdout.trim();
	if (!token) return { ok: false, reason: "token-not-found" };
	return { ok: true, token };
}

/** Lightweight check whether `musepi` exists inside a local WSL distribution. */
async function probeWslMusepi(options = {}) {
	const distro = typeof options.distro === "string" ? options.distro.trim() : "";
	if (!distro || distro.startsWith("-")) return { ok: false, reason: "invalid-distro" };
	const result = await runOnce(
		options.wslCommand ?? "wsl.exe",
		[
			"-d",
			distro,
			"--exec",
			"sh",
			"-c",
			// Use a Linux-only PATH so cold WSL2 boots never stall scanning /mnt/* 9P directories.
			'PATH="$HOME/.bun/bin:$HOME/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"; mp=""; deployed=$(ls -1t "$HOME/.musepi/wsl-runtime"/*/musepi 2>/dev/null | head -n1 || true); if [ -n "$deployed" ] && [ -x "$deployed" ]; then mp="$deployed"; elif command -v musepi >/dev/null 2>&1; then cand=$(command -v musepi); case "$cand" in /mnt/*) ;; *) mp="$cand" ;; esac; fi; if [ -n "$mp" ]; then echo "musepi=1:$mp:$("$mp" --version 2>/dev/null | head -n1)"; elif [ -x "$HOME/.musepi/bin/musepi" ]; then echo "musepi=1:$HOME/.musepi/bin/musepi:$("$HOME/.musepi/bin/musepi" --version 2>/dev/null | head -n1)"; elif [ -x "$HOME/.musepi/bin/node_modules/.bin/musepi" ]; then echo "musepi=1:$HOME/.musepi/bin/node_modules/.bin/musepi:$("$HOME/.musepi/bin/node_modules/.bin/musepi" --version 2>/dev/null | head -n1)"; else echo musepi=0; fi',
		],
		options.timeoutMs ?? 20_000,
	);
	if (!result.ok) {
		return {
			ok: false,
			reason: /not installed|not on PATH|ENOENT/.test(result.stderr) ? "wsl-not-found" : "probe-failed",
			error: (result.stderr || result.stdout).trim(),
		};
	}
	const line = result.stdout
		.split(/\r?\n/)
		.map(entry => entry.trim())
		.find(entry => entry.startsWith("musepi="));
	if (!line || line === "musepi=0") {
		return { ok: true, installed: false, installCommand: buildRemoteInstallCommand() };
	}
	const rest = line.slice(9);
	const sepIdx = rest.indexOf(":");
	if (sepIdx >= 0) {
		return {
			ok: true,
			installed: true,
			path: rest.slice(0, sepIdx),
			version: rest.slice(sepIdx + 1).trim() || undefined,
		};
	}
	return { ok: true, installed: true, path: rest };
}

/** Bind 127.0.0.1:0 to claim a currently free loopback port, avoiding `avoidPorts`. */
async function findFreeLoopbackPort(avoidPorts = [], attempts = 16) {
	const avoid = new Set(
		(Array.isArray(avoidPorts) ? avoidPorts : [])
			.map(value => Number(value))
			.filter(port => Number.isInteger(port) && port > 0 && port <= 65535),
	);
	for (let i = 0; i < attempts; i++) {
		const port = await new Promise((resolve, reject) => {
			const server = net.createServer();
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => {
				const addr = server.address();
				const picked = addr && typeof addr === "object" ? addr.port : 0;
				server.close(err => (err ? reject(err) : resolve(picked)));
			});
		});
		if (port > 0 && !avoid.has(port)) return port;
	}
	throw new Error("Could not find a free loopback port");
}

const LXSS_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss";
const GUID_SUBKEY_RE = /\\\{([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}\s*$/i;
const REG_VALUE_LINE_RE = /^\s+(\S+)\s+REG_\w+\s+(.*?)\s*$/;
const WSL_VM_MODE_FLAG = 0x8;

/** Parse `reg query HKCU\...\Lxss /s` into registered distros (Orca parity). */
function parseWslDistroRegistrations(output) {
	const registrations = [];
	let current = null;
	const flush = () => {
		if (current?.distro) registrations.push(current);
	};
	for (const line of String(output).split(/\r?\n/)) {
		if (/^HKEY_/i.test(line)) {
			flush();
			const match = GUID_SUBKEY_RE.exec(line);
			current = match ? { id: match[1].toLowerCase(), distro: null, version: null } : null;
			continue;
		}
		if (!current) continue;
		const value = REG_VALUE_LINE_RE.exec(line);
		if (!value) continue;
		if (value[1] === "DistributionName") {
			current.distro = value[2];
		} else if (value[1] === "Flags" && /^0x[0-9a-f]+$/i.test(value[2])) {
			current.version = Number.parseInt(value[2], 16) & WSL_VM_MODE_FLAG ? 2 : 1;
		}
	}
	flush();
	return registrations;
}

/**
 * Read a WSL distro's Windows Lxss registration GUID (survives rename, changes on reinstall).
 *
 * When `options.expectedGuid` is supplied and the stored name is gone, falls
 * back to matching by GUID so renamed distros report `{ distro, renamedFrom }`
 * instead of appearing lost.
 */
async function readWslDistroRegistryId(options = {}) {
	const distro = typeof options.distro === "string" ? options.distro.trim() : "";
	if (!distro || distro.startsWith("-")) return { ok: false, reason: "invalid-distro" };
	if (process.platform !== "win32" && !options.regCommand) {
		return { ok: false, reason: "unsupported-platform" };
	}
	const result = await runOnce(
		options.regCommand ?? "reg.exe",
		["query", LXSS_KEY, "/s"],
		options.timeoutMs ?? 5_000,
	);
	if (!result.ok) {
		return {
			ok: false,
			reason: "reg-failed",
			error: (result.stderr || result.stdout).trim() || "reg.exe failed",
		};
	}
	const regs = parseWslDistroRegistrations(decodeWslOutput(result.stdout));
	const hit = regs.find(entry => entry.distro.toLowerCase() === distro.toLowerCase());
	if (hit) return { ok: true, guid: hit.id, version: hit.version, distro: hit.distro };
	const expectedGuid = typeof options.expectedGuid === "string" ? options.expectedGuid.trim().toLowerCase() : "";
	if (expectedGuid) {
		const renamed = regs.find(entry => entry.id === expectedGuid);
		if (renamed) {
			return {
				ok: true,
				guid: renamed.id,
				version: renamed.version,
				distro: renamed.distro,
				renamedFrom: distro,
			};
		}
	}
	return { ok: false, reason: "not-found" };
}

/**
 * Explicit user-triggered install into the isolated `$HOME/.musepi/bin` prefix inside WSL.
 *
 * Refuses Windows interop `/mnt/*` `node` or `npm` so a distro without Linux
 * Node.js never runs the host's Windows npm silently.
 */
async function installWslMusepi(options = {}) {
	const distro = typeof options.distro === "string" ? options.distro.trim() : "";
	if (!distro || distro.startsWith("-")) return { ok: false, reason: "invalid-distro" };
	const cmd = buildRemoteInstallCommand({ version: options.version });
	const guardedScript = [
		'npm_bin="$(command -v npm 2>/dev/null || true)"',
		'node_bin="$(command -v node 2>/dev/null || true)"',
		'case "$npm_bin" in ""|/mnt/*) echo "linux_npm_missing:${npm_bin:-none}:${node_bin:-none}" >&2; exit 69 ;; esac',
		'case "$node_bin" in ""|/mnt/*) echo "linux_npm_missing:${npm_bin:-none}:${node_bin:-none}" >&2; exit 69 ;; esac',
		cmd,
	].join("\n");
	const result = await runOnce(
		options.wslCommand ?? "wsl.exe",
		["-d", distro, "--exec", "sh", "-c", guardedScript],
		options.timeoutMs ?? 180_000,
	);
	if (!result.ok) {
		const combined = `${result.stderr}\n${result.stdout}`;
		const missingMatch = /linux_npm_missing:([^\s:]*):([^\s]*)/.exec(combined);
		if (missingMatch || result.code === 69) {
			const resolvedNpm = missingMatch?.[1] && missingMatch[1] !== "none" ? missingMatch[1] : "not found";
			const resolvedNode = missingMatch?.[2] && missingMatch[2] !== "none" ? missingMatch[2] : "not found";
			return {
				ok: false,
				reason: "linux-npm-missing",
				error: `No Linux node/npm found inside WSL "${distro}" (node: ${resolvedNode}, npm: ${resolvedNpm}). Install Linux Node.js inside WSL first (Windows /mnt/* interop is ignored).`,
			};
		}
		return {
			ok: false,
			reason: /not installed|not on PATH|ENOENT/.test(result.stderr) ? "wsl-not-found" : "install-failed",
			error: (result.stderr || result.stdout).trim() || "WSL install failed",
		};
	}
	return { ok: true, command: cmd, output: result.stdout.trim() };
}

/** `wsl.exe -d <distro> -- <command…>` argv for the daemon. */
function wslServeArgs(distro, port) {
	return ["-d", distro, "--", "musepi", "serve", "--port", String(port)];
}

/**
 * Start the daemon inside a distribution as an owned child.
 *
 * When `input.stdioBridge === true` (default on Windows from `main.cjs`),
 * listens on `127.0.0.1:<port>` via `wsl-stdio-bridge.cjs` forwarding directly
 * through `wsl.exe` stdio to `127.0.0.1:<remotePort>` inside WSL — avoiding
 * WSL2 `localhostForwarding` altogether (Orca parity).
 */
async function startWslDaemon(input, internal = {}) {
	const key = input.targetId;
	const inFlight = startingWsl.get(key);
	if (inFlight && !(internal.restarts > 0)) return inFlight;
	const pending = startWslDaemonInner(input, internal).finally(() => {
		if (startingWsl.get(key) === pending) startingWsl.delete(key);
	});
	startingWsl.set(key, pending);
	return pending;
}

async function startWslDaemonInner(input, internal = {}) {
	const key = input.targetId;
	const existing = owned.get(key);
	if (existing && stillOwned(existing)) return { ok: false, reason: "already-running", status: statusOf(existing) };
	if (existing) owned.delete(key);
	if (await portOpen(input.port)) {
		return {
			ok: false,
			reason: "port-in-use",
			error: `127.0.0.1:${input.port} is already listening — this shell did not start it, so it is left alone.`,
		};
	}
	const useStdioBridge = input.stdioBridge === true;
	const remotePort = useStdioBridge
		? Number.isInteger(input.remotePort) && input.remotePort > 0 && input.remotePort <= 65535
			? input.remotePort
			: await findFreeLoopbackPort([input.port])
		: input.port;
	const musepiBin =
		typeof input.musepiPath === "string" && input.musepiPath.startsWith("/") && !/[\r\n\0]/.test(input.musepiPath)
			? input.musepiPath
			: null;
	const envPairs =
		input.env && typeof input.env === "object"
			? Object.entries(input.env).filter(
					([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === "string" && !/[\r\n\0]/.test(v),
				)
			: [];
	const targetBin = musepiBin ?? "musepi";
	const args =
		envPairs.length > 0
			? [
					"-d",
					input.distro,
					"--exec",
					"env",
					...envPairs.map(([k, v]) => `${k}=${v}`),
					targetBin,
					"serve",
					"--port",
					String(remotePort),
				]
			: musepiBin
				? ["-d", input.distro, "--", musepiBin, "serve", "--port", String(remotePort)]
				: wslServeArgs(input.distro, remotePort);
	const record = {
		targetId: key,
		kind: "wsl",
		status: "connecting",
		startedAt: Date.now(),
		stderr: [],
		listeningPort: input.port,
		remotePort,
		distro: input.distro,
		stdioBridge: null,
		// Armed only once the daemon reaches `running`, so initial setup errors
		// fail fast while unexpected exits after start get bounded restarts.
		desired: internal.restarts > 0,
		restarts: internal.restarts ?? 0,
		restartTimer: null,
		startInput: {
			...input,
			...(useStdioBridge ? { remotePort } : {}),
		},
	};
	owned.set(key, record);
	spawnOwned(record, input.wslCommand ?? "wsl.exe", args);
	emit(record);
	let ready = false;
	if (useStdioBridge) {
		const waited = await runOnce(
			input.wslCommand ?? "wsl.exe",
			buildWslWaitPortArgs(input.distro, remotePort, timeouts.daemon),
			timeouts.daemon + 3_000,
		);
		ready = waited.ok && record.status !== "failed" && stillOwned(record);
	} else {
		const outcome = await waitForPort(input.port, timeouts.daemon, () => record.status !== "failed" && stillOwned(record));
		ready = outcome === "open" && record.status !== "failed";
	}
	if (record.status === "failed") {
		if (/musepi.*(not found|No such file|ENOENT|cannot find)|command not found/i.test(`${record.error ?? ""}\n${stderrTail(record)}`)) {
			record.error = `${stderrTail(record) || record.error} — install inside ${input.distro}: ${buildRemoteInstallCommand()}`;
			emit(record);
		}
		return { ok: false, reason: "failed", status: statusOf(record) };
	}
	if (ready) {
		if (useStdioBridge) {
			try {
				record.stdioBridge = await createWslStdioBridge({
					distro: input.distro,
					localPort: input.port,
					remotePort,
					wslCommand: input.wslCommand ?? "wsl.exe",
					spawnImpl,
				});
			} catch (err) {
				record.status = "failed";
				record.error = `stdio bridge bind failed on 127.0.0.1:${input.port}: ${err instanceof Error ? err.message : String(err)}`;
				record.stopping = true;
				terminate(record);
				return { ok: false, reason: "bridge-failed", status: emit(record) };
			}
		}
		record.desired = true;
		record.restarts = 0;
		record.status = "running";
		return { ok: true, status: emit(record) };
	}
	record.status = "failed";
	record.error =
		stderrTail(record) ||
		(useStdioBridge
			? `WSL daemon did not open 127.0.0.1:${remotePort} inside ${input.distro} in time`
			: `wsl.exe did not open 127.0.0.1:${input.port} in time — WSL2 localhost forwarding may be off (.wslconfig)`);
	record.stopping = true;
	terminate(record);
	return { ok: false, reason: "timeout", status: emit(record) };
}

/**
 * Stop one managed target.
 *
 * Only a record this shell created can be stopped. A target the user started
 * themselves has no record, so this reports `not-owned` and touches nothing.
 * A container this shell ran from an image is removed; a container it merely
 * exec'd into is not.
 */
async function stopTarget(targetId, options = {}) {
	const record = owned.get(targetId);
	if (!record) return { ok: true, stopped: false, reason: "not-owned" };
	// An explicit stop is the user saying no: cancel any pending restart.
	record.desired = false;
	clearTimeout(record.restartTimer);
	record.restartTimer = null;
	if (record.kind === "docker" && record.containerName && targetId.startsWith("docker-run:")) {
		owned.delete(targetId);
		// The container may live on another host, so the removal goes the same
		// way the creation did. A record keeps its own transport rather than
		// trusting the caller to pass it again — a stop after an app restart has
		// nothing else to go on.
		const command = dockerCommandFor({ ...options, transport: record.transport ?? options.transport });
		const result = await runOnce(command.file, [...command.prefix, "rm", "-f", record.containerName], 60_000);
		record.status = result.ok ? "stopped" : "failed";
		if (!result.ok) record.error = result.stderr.trim() || "docker rm failed";
		return { ok: result.ok, stopped: result.ok, status: emit(record) };
	}
	if (!stillOwned(record)) {
		await record.stdioBridge?.close?.().catch?.(() => {});
		record.stdioBridge = null;
		owned.delete(targetId);
		return { ok: true, stopped: false, reason: "already-exited", status: statusOf(record) };
	}
	await record.stdioBridge?.close?.().catch?.(() => {});
	record.stdioBridge = null;
	terminate(record);
	owned.delete(targetId);
	record.status = "stopped";
	return { ok: true, stopped: true, status: emit(record) };
}

/** Every managed target's status (the renderer's initial read). */
function listTargets() {
	return [...owned.values()].map(statusOf);
}

/**
 * Re-assert desired ssh tunnels after sleep/wake.
 *
 * Sleep kills half-open connections without an `exit` worth trusting: the
 * child may still look owned while its forward is dead. So a still-owned
 * tunnel whose port no longer answers is terminated and restarted, and a
 * tunnel that already exited (its restart budget spent or timer pending)
 * gets a fresh budget and an immediate start. Wired to Electron's
 * `powerMonitor.resume` in main.cjs; pure-Node callers may invoke it too.
 */
async function resumeDesiredTargets() {
	const jobs = [];
	for (const record of [...owned.values()]) {
		if ((record.kind !== "ssh" && record.kind !== "wsl") || !record.desired) continue;
		const restartFn = record.kind === "wsl" ? startWslDaemon : startSshTunnel;
		jobs.push(
			(async () => {
				if (stillOwned(record)) {
					if (await portOpen(record.listeningPort)) return;
					// Half-open: kill our own child (desired=false stops the
					// exit handler from treating this as a crash to restart),
					// wait for it to actually go, then start fresh.
					record.desired = false;
					clearTimeout(record.restartTimer);
					record.restartTimer = null;
					await record.stdioBridge?.close?.().catch?.(() => {});
					record.stdioBridge = null;
					owned.delete(record.targetId);
					const child = record.child;
					await new Promise(resolve => {
						const timer = setTimeout(resolve, 2_000);
						child.once?.("exit", () => {
							clearTimeout(timer);
							resolve();
						});
						try {
							child.kill("SIGTERM");
						} catch {
							clearTimeout(timer);
							resolve();
						}
					});
					await restartFn(record.startInput).catch(() => {});
					return;
				}
				clearTimeout(record.restartTimer);
				record.restartTimer = null;
				await restartFn(record.startInput).catch(() => {});
			})(),
		);
	}
	await Promise.all(jobs);
}

/** Kill everything this shell owns. Called on app exit. */
async function stopAll() {
	const ids = [...owned.keys()];
	await Promise.all(ids.map(id => stopTarget(id).catch(() => {})));
	return ids;
}

function windowsPathToWslPosix(filePath) {
	const match = /^([A-Za-z]):[\\/](.*)$/.exec(String(filePath ?? ""));
	return match ? `/mnt/${match[1].toLowerCase()}/${match[2].replace(/[\\/]+/g, "/")}` : null;
}

function remapManifestKeysToWsl(table) {
	if (!table || typeof table !== "object" || Array.isArray(table)) return table;
	const out = {};
	for (const [k, v] of Object.entries(table)) {
		out[windowsPathToWslPosix(k) ?? k] = v;
	}
	return out;
}

/**
 * Mirror a desktop `dist/plugins` directory for a WSL daemon, rewriting the
 * manifest's Windows drive keys (`D:/...`) to WSL mount paths (`/mnt/d/...`).
 * Unchanged builds hit `.wsl-source-stamp.json` and return immediately.
 */
function prepareWslPluginArtifacts(srcDir, dstDir) {
	const srcManifestPath = path.join(srcDir, "manifest.json");
	if (!fs.existsSync(srcManifestPath)) return null;
	const dstWsl = windowsPathToWslPosix(dstDir);
	if (!dstWsl) return null;
	const srcStat = fs.statSync(srcManifestPath);
	const stampPath = path.join(dstDir, ".wsl-source-stamp.json");
	const dstManifestPath = path.join(dstDir, "manifest.json");
	const expectedStamp = JSON.stringify({
		srcDir: path.resolve(srcDir),
		mtimeMs: srcStat.mtimeMs,
		size: srcStat.size,
	});
	try {
		if (fs.existsSync(dstManifestPath) && fs.readFileSync(stampPath, "utf8") === expectedStamp) {
			return dstWsl;
		}
	} catch {}
	fs.mkdirSync(dstDir, { recursive: true });
	const keep = new Set(["manifest.json", ".wsl-source-stamp.json"]);
	for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
		if (!entry.isFile() || entry.name === "manifest.json") continue;
		keep.add(entry.name);
		const from = path.join(srcDir, entry.name);
		const to = path.join(dstDir, entry.name);
		const fromStat = fs.statSync(from);
		let needsCopy = true;
		try {
			const toStat = fs.statSync(to);
			needsCopy =
				toStat.size !== fromStat.size || Math.trunc(toStat.mtimeMs) !== Math.trunc(fromStat.mtimeMs);
		} catch {}
		if (needsCopy) {
			fs.copyFileSync(from, to);
			try {
				fs.utimesSync(to, fromStat.atime, fromStat.mtime);
			} catch {}
		}
	}
	for (const entry of fs.readdirSync(dstDir, { withFileTypes: true })) {
		if (entry.isFile() && !keep.has(entry.name)) {
			try {
				fs.unlinkSync(path.join(dstDir, entry.name));
			} catch {}
		}
	}
	const rawManifest = JSON.parse(fs.readFileSync(srcManifestPath, "utf8"));
	const remapped = {
		...rawManifest,
		entries: remapManifestKeysToWsl(rawManifest.entries),
		declarations: remapManifestKeysToWsl(rawManifest.declarations),
		destinations: remapManifestKeysToWsl(rawManifest.destinations),
		surfaces: remapManifestKeysToWsl(rawManifest.surfaces),
	};
	fs.writeFileSync(dstManifestPath, JSON.stringify(remapped));
	fs.writeFileSync(stampPath, expectedStamp);
	return dstWsl;
}

module.exports = {
	buildRemoteInstallCommand,
	buildSshTunnelArgs,
	classifyDockerError,
	classifySshFailure,
	classifyWslFailure,
	containersPublishing,
	createWslStdioBridge,
	decodeWslOutput,
	deployWslArtifact,
	detectDocker,
	execContainer,
	findFreeLoopbackPort,
	installRemoteMusepi,
	installWslMusepi,
	isWindowsShellError,
	listContainers,
	listTargets,
	listWslDistros,
	normalizeReverseForwards,
	onStatus,
	parseDockerPs,
	parsePublishedPorts,
	parseWslDistroRegistrations,
	portOpen,
	prepareWslPluginArtifacts,
	probeRemoteCapabilities,
	probeWslArch,
	probeWslMusepi,
	readStagedWslArtifact,
	readWslDaemonToken,
	readWslDistroRegistryId,
	resetForTests,
	resumeDesiredTargets,
	runContainer,
	startRemoteMusepiDaemon,
	startSshTunnel,
	startWslDaemon,
	statusOf,
	stopAll,
	stopTarget,
	stillOwned,
	windowsPathToWslPosix,
	wslListArgs,
	wslServeArgs,
	SSH_CONNECT_TIMEOUT_MS,
	DAEMON_START_TIMEOUT_MS,
	DOCKER_PS_FORMAT,
};
