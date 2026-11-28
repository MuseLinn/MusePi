const { describe, expect, it } = require("bun:test");
const {
	createDevServerScanner,
	looksLikeDevProcess,
	parseLsofCwds,
	parseLsofListeners,
	parseNetstatListeners,
	parseProcNetTcpListeners,
	parseTasklistNames,
	selectDevServerCandidates,
	splitHostPort,
} = require("../electron/dev-servers.cjs");

/** Fixtures are verbatim command output, so a parser change that only fits a
 *  tidied version of the format fails here. */
describe("dev-server listener discovery", () => {
	describe("netstat (Windows)", () => {
		const output = `
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1648
  TCP    0.0.0.0:445            0.0.0.0:0              LISTENING       4
  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       42112
  TCP    0.0.0.0:8766           0.0.0.0:0              LISTENING       5456
  TCP    192.168.1.5:9000       0.0.0.0:0              LISTENING       777
  TCP    127.0.0.1:5173         127.0.0.1:52433        ESTABLISHED     42112
  TCP    [::1]:8080             [::]:0                 LISTENING       42113
`;

		it("keeps loopback and wildcard listeners, drops a LAN-only bind and established sockets", () => {
			expect(parseNetstatListeners(output)).toEqual([
				{ port: 135, pid: 1648, command: "" },
				{ port: 445, pid: 4, command: "" },
				{ port: 5173, pid: 42112, command: "" },
				{ port: 8080, pid: 42113, command: "" },
				{ port: 8766, pid: 5456, command: "" },
			]);
		});
	});

	describe("lsof (macOS/Linux)", () => {
		const output = `p41200
cnode
n127.0.0.1:5173
n*:8080
n[::1]:3000
n192.168.1.5:9000
n127.0.0.1:5173->127.0.0.1:52433
p43000
cpython
n127.0.0.1:8000
`;

		it("reads one command per pid, skips connected sockets and LAN binds", () => {
			expect(parseLsofListeners(output)).toEqual([
				{ port: 3000, pid: 41200, command: "node" },
				{ port: 5173, pid: 41200, command: "node" },
				{ port: 8000, pid: 43000, command: "python" },
				{ port: 8080, pid: 41200, command: "node" },
			]);
		});

		it("maps pids to their working directory", () => {
			const cwds = parseLsofCwds(`p41200
fcwd
n/Documents/app
p43000
fcwd
n/home/me/site
`);
			expect([...cwds]).toEqual([
				[41200, "/Documents/app"],
				[43000, "/home/me/site"],
			]);
		});
	});

	describe("tasklist (Windows process names)", () => {
		it("maps pids to image names and drops the .exe suffix", () => {
			const output = `"System Idle Process","0","Services","0","8 K"
"node.exe","42112","Console","1","120,000 K"
"Visual Studio Code.exe","777","Console","1","400,000 K"
`;
			const names = parseTasklistNames(output);
			expect(names.get(42112)).toBe("node");
			// An image name with a space must survive intact.
			expect(names.get(777)).toBe("Visual Studio Code");
		});
	});

	describe("dev-runtime detection", () => {
		it("recognises the runtimes a project server runs under, with or without .exe", () => {
			for (const name of ["node", "node.exe", "bun", "Python", "python3.12", "deno.exe", "java", "dotnet"]) {
				expect(looksLikeDevProcess(name)).toBe(true);
			}
		});

		it("does not mistake the machine's other software for a dev server", () => {
			for (const name of ["Kimi Code", "clash-verge", "explorer", "svchost", "steam", ""]) {
				expect(looksLikeDevProcess(name)).toBe(false);
			}
		});
	});

	describe("/proc/net/tcp (Linux fallback)", () => {		it("decodes the port as hex and keeps only wildcard / loopback binds", () => {
			const table = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 1 1 0000000000000000 100 0 0 10 0
   1: 0100007F:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 2 1 0000000000000000 100 0 0 10 0
   2: 0501A8C0:2328 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 3 1 0000000000000000 100 0 0 10 0
   3: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 4 1 0000000000000000 100 0 0 10 0
`;
			expect(parseProcNetTcpListeners(table)).toEqual([
				{ port: 22, pid: null, command: "" },
				{ port: 5173, pid: null, command: "" },
				{ port: 8080, pid: null, command: "" },
			]);
		});
	});

	describe("candidate selection", () => {
		const listeners = [
			{ port: 22, pid: 1, command: "" },
			{ port: 445, pid: 4, command: "" },
			{ port: 5432, pid: 90, command: "postgres" },
			{ port: 5173, pid: 42112, command: "node" },
			{ port: 9229, pid: 5000, command: "electron" },
			{ port: 8080, pid: 6000, command: "bun" },
			{ port: 3000, pid: 6100, command: "vite" },
		];

		it("drops infrastructure ports and this app's own listeners", () => {
			const kept = selectDevServerCandidates(listeners, { ownPorts: [8080], ownPids: [42112] });
			expect(kept.map(entry => entry.port)).toEqual([3000]);
		});

		it("keeps a user server on a port this app is not using", () => {
			const kept = selectDevServerCandidates(listeners, { ownPids: [] });
			expect(kept.map(entry => entry.port)).toEqual([5173, 8080, 3000]);
		});
	});

	describe("host:port split", () => {
		it("handles bracketed IPv6 and wildcard forms", () => {
			expect(splitHostPort("[::1]:8080")).toEqual({ host: "[::1]", port: "8080" });
			expect(splitHostPort("*:3000")).toEqual({ host: "*", port: "3000" });
			expect(splitHostPort("0.0.0.0:135")).toEqual({ host: "0.0.0.0", port: "135" });
			expect(splitHostPort("no-port")).toBeNull();
		});
	});

	describe("scanner", () => {
		const fakeSpawn = command => {
			const { EventEmitter } = require("node:events");
			const child = new EventEmitter();
			child.stdout = new EventEmitter();
			child.kill = () => {};
			const stdout =
				command === "netstat"
					? "  TCP    127.0.0.1:5173    0.0.0.0:0    LISTENING    99\n"
					: null;
			setImmediate(() => {
				if (stdout) child.stdout.emit("data", stdout);
				child.emit("close", 0);
			});
			return child;
		};

		it("turns listeners into URLs, names the process and marks a dev runtime", async () => {
			const spawnWithTasklist = (command, args) => {
				if (command === "tasklist") {
					const { EventEmitter } = require("node:events");
					const child = new EventEmitter();
					child.stdout = new EventEmitter();
					child.kill = () => {};
					setImmediate(() => {
						child.stdout.emit("data", '"node.exe","99","Console","1","100,000 K"\n');
						child.emit("close", 0);
					});
					return child;
				}
				return fakeSpawn(command, args);
			};
			const scanner = createDevServerScanner({ spawn: spawnWithTasklist, platform: "win32" });
			const result = await scanner.discover({ fresh: true });
			expect(result).toEqual({
				ok: true,
				servers: [{ port: 5173, pid: 99, command: "node", url: "http://localhost:5173/", likelyDev: true }],
			});
		});

		it("reports an unavailable scan instead of an empty list", async () => {
			const scanner = createDevServerScanner({
				spawn: () => {
					throw new Error("netstat missing");
				},
				platform: "win32",
			});
			expect(await scanner.discover({ fresh: true })).toEqual({ ok: false, reason: "netstat-unavailable" });
		});

		it("reuses a recent scan so a polling surface does not spawn per tick", async () => {
			let scans = 0;
			const countingSpawn = (command, ...rest) => {
				if (command === "netstat") scans += 1;
				return fakeSpawn(command, ...rest);
			};
			const scanner = createDevServerScanner({ spawn: countingSpawn, platform: "win32" });
			await scanner.discover();
			await scanner.discover();
			expect(scans).toBe(1);
			await scanner.discover({ fresh: true });
			expect(scans).toBe(2);
		});
	});
});