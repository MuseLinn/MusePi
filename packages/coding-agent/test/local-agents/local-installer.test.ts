import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { detectLocalAgent, findExecutable } from "../../src/local-agents/detect";
import { ensureManagedPrefix, LocalAgentInstallManager } from "../../src/local-agents/installer";
import { builtinLocalAgent } from "../../src/local-agents/registry";

describe("system-first detection & managed origin", () => {
	test("system executable beats managed prefix; managed wins when system is absent", async () => {
		const claude = builtinLocalAgent("claude")!;
		const sysBin = "/usr/local/bin/claude";
		const managedPrefix = "/home/u/.musepi/local-agents/packages";
		const managedBinDir = "/home/u/.musepi/local-agents/packages/node_modules/.bin";
		const managedBin = `${managedBinDir}/claude`;

		const bothExist = (p: string) => {
			const norm = p.replaceAll("\\", "/");
			return norm === sysBin || norm === managedBin;
		};
		expect(
			findExecutable("claude", {
				platform: "linux",
				pathEnv: "/usr/local/bin",
				homeDir: "/home/u",
				fileExists: bothExist,
				managedBinDirs: [managedBinDir],
			})?.replaceAll("\\", "/"),
		).toBe(sysBin);

		const sysDetected = await detectLocalAgent(claude, {
			platform: "linux",
			pathEnv: "/usr/local/bin",
			homeDir: "/home/u",
			fileExists: bothExist,
			managedBinDirs: [managedBinDir],
			managedPrefix,
			runVersion: async () => ({ ok: true, stdout: "2.1.340 (Claude Code)", stderr: "" }),
			runLoginProbe: async () => ({ ok: false, stdout: "", stderr: "" }),
		});
		expect(sysDetected.installOrigin).toBe("system");

		const managedOnly = (p: string) => p.replaceAll("\\", "/") === managedBin;
		expect(
			findExecutable("claude", {
				platform: "linux",
				pathEnv: "/usr/local/bin",
				homeDir: "/home/u",
				fileExists: managedOnly,
				managedBinDirs: [managedBinDir],
			})?.replaceAll("\\", "/"),
		).toBe(managedBin);

		const managedDetected = await detectLocalAgent(claude, {
			platform: "linux",
			pathEnv: "/usr/local/bin",
			homeDir: "/home/u",
			fileExists: managedOnly,
			managedBinDirs: [managedBinDir],
			managedPrefix,
			runVersion: async () => ({ ok: true, stdout: "2.1.340 (Claude Code)", stderr: "" }),
			runLoginProbe: async () => ({ ok: false, stdout: "", stderr: "" }),
		});
		expect(managedDetected.installOrigin).toBe("managed");
	});

	test("populates installSpec on undetected built-in agents", async () => {
		const gemini = builtinLocalAgent("gemini")!;
		const missing = await detectLocalAgent(gemini, {
			platform: "linux",
			pathEnv: "/usr/bin",
			homeDir: "/home/u",
			fileExists: () => false,
			managedBinDirs: ["/managed/.bin"],
		});
		expect(missing.detected).toBe(false);
		expect(missing.installSpec?.canManagedInstall).toBe(true);
		expect(missing.installSpec?.command).toContain("@google/gemini-cli");

		const goose = builtinLocalAgent("goose")!;
		const gooseMissing = await detectLocalAgent(goose, {
			platform: "linux",
			pathEnv: "/usr/bin",
			homeDir: "/home/u",
			fileExists: () => false,
			managedBinDirs: ["/managed/.bin"],
		});
		expect(gooseMissing.installSpec?.canManagedInstall).toBe(false);
		expect(gooseMissing.installSpec?.command).toContain("download_cli.sh");
	});
});

describe("LocalAgentInstallManager", () => {
	test("creates isolated package.json, falls back to npm when bun fails, verifies version, and invalidates cache", async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-install-test-"));
		try {
			const calls: string[] = [];
			let changed = 0;
			const manager = new LocalAgentInstallManager({
				agentDir: tmpDir,
				platform: "linux",
				run: async (_program, args) => {
					calls.push(args.join(" "));
					if (args[0] === "add") return { ok: false, output: "bun failed" };
					return { ok: true, output: "added 1 package" };
				},
				findManagedBin: () => path.join(tmpDir, "local-agents", "packages", "node_modules", ".bin", "gemini"),
				reprobeVersion: async () => "0.22.1",
				onChanged: () => {
					changed += 1;
				},
			});

			const initial = manager.startInstall("gemini");
			expect(initial.state).toBe("installing");
			// Single-flight dedup: second call returns the active installing status.
			const second = manager.startInstall("gemini");
			expect(second.state).toBe("installing");

			const finalStatus = await manager.waitFor("gemini");
			expect(finalStatus.state).toBe("installed");
			expect(finalStatus.version).toBe("0.22.1");
			expect(changed).toBe(1);
			expect(calls.length).toBe(2);
			expect(calls[0]).toContain("add --cwd");
			expect(calls[1]).toContain("install --prefix");

			const pkgJson = JSON.parse(
				fs.readFileSync(path.join(tmpDir, "local-agents", "packages", "package.json"), "utf8"),
			) as { private?: boolean };
			expect(pkgJson.private).toBe(true);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test("rejects non-managed engines cleanly", () => {
		const manager = new LocalAgentInstallManager();
		const res = manager.startInstall("goose");
		expect(res.state).toBe("failed");
		expect(res.error).toContain("does not support managed");
	});

	test("uninstallManaged acquires update gate, retires shared pool, removes package, and releases gate", async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-uninstall-test-"));
		try {
			ensureManagedPrefix(path.join(tmpDir, "local-agents", "packages"));
			const events: string[] = [];
			let released = 0;
			let changed = 0;
			const manager = new LocalAgentInstallManager({
				agentDir: tmpDir,
				platform: "linux",
				acquireGate: async engineId => {
					events.push(`gate:${engineId}`);
					return () => {
						released += 1;
						events.push(`release:${engineId}`);
					};
				},
				retireShared: engineId => {
					events.push(`retire:${engineId}`);
				},
				run: async (_program, args) => {
					events.push(`run:${args[0]}`);
					return { ok: true, output: "removed" };
				},
				onChanged: () => {
					changed += 1;
				},
			});

			const res = await manager.uninstallManaged("gemini");
			expect(res.ok).toBe(true);
			expect(events).toEqual(["gate:gemini", "retire:gemini", "run:remove", "release:gemini"]);
			expect(released).toBe(1);
			expect(changed).toBe(1);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
