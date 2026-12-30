import { describe, expect, it } from "bun:test";
import { spawnBunWithHostFallback } from "../src/runtime-install";

describe("spawnBunWithHostFallback", () => {
	it("returns primary result when process.execPath succeeds with BUN_BE_BUN=1", async () => {
		const calls: Array<{ command: string[]; beBun: string | undefined }> = [];
		const result = await spawnBunWithHostFallback(["install", "--help"], {
			execPath: "/opt/musepi/musepi",
			env: { PATH: "/usr/bin" },
			findHostBun: () => "/usr/local/bin/bun",
			run: async (command, options) => {
				calls.push({ command, beBun: options.env.BUN_BE_BUN });
				return { stdout: "ok", stderr: "", exitCode: 0 };
			},
		});

		expect(result).toEqual({
			executable: "/opt/musepi/musepi",
			usedFallback: false,
			stdout: "ok",
			stderr: "",
			exitCode: 0,
		});
		expect(calls).toEqual([{ command: ["/opt/musepi/musepi", "install", "--help"], beBun: "1" }]);
	});

	it("falls back to host bun without BUN_BE_BUN when compiled binary omits CLI", async () => {
		const calls: Array<{ command: string[]; beBun: string | undefined }> = [];
		const result = await spawnBunWithHostFallback(["--no-orphans", "script.js"], {
			execPath: "/opt/musepi/musepi",
			env: { PATH: "/usr/bin", BUN_BE_BUN: "1" },
			findHostBun: () => "/usr/local/bin/bun",
			run: async (command, options) => {
				calls.push({ command, beBun: options.env.BUN_BE_BUN });
				if (calls.length === 1) {
					return {
						stdout: "",
						stderr: "error: BUN_BE_BUN is set, but this executable doesn't include the Bun command line.",
						exitCode: 70,
					};
				}
				return { stdout: "worker-ok", stderr: "", exitCode: 0 };
			},
		});

		expect(result).toEqual({
			executable: "/usr/local/bin/bun",
			usedFallback: true,
			stdout: "worker-ok",
			stderr: "",
			exitCode: 0,
		});
		expect(calls).toEqual([
			{ command: ["/opt/musepi/musepi", "--no-orphans", "script.js"], beBun: "1" },
			{ command: ["/usr/local/bin/bun", "--no-orphans", "script.js"], beBun: undefined },
		]);
	});

	it("adds actionable hint when stripped binary fails and no host bun exists on PATH", async () => {
		const result = await spawnBunWithHostFallback(["install"], {
			execPath: "/opt/musepi/musepi",
			findHostBun: () => null,
			run: async () => ({
				stdout: "",
				stderr: "error: BUN_BE_BUN is set, but this executable doesn't include the Bun command line.",
				exitCode: 70,
			}),
		});

		expect(result.usedFallback).toBe(false);
		expect(result.exitCode).toBe(70);
		expect(result.stderr).toContain("no `bun` binary was found on PATH");
	});

	it("does not fall back for ordinary non-zero failures", async () => {
		let calls = 0;
		const result = await spawnBunWithHostFallback(["install"], {
			execPath: "/opt/musepi/musepi",
			findHostBun: () => "/usr/local/bin/bun",
			run: async () => {
				calls += 1;
				return { stdout: "", stderr: "network error", exitCode: 1 };
			},
		});

		expect(calls).toBe(1);
		expect(result.usedFallback).toBe(false);
		expect(result.exitCode).toBe(1);
	});
});
