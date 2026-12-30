import { describe, expect, test } from "bun:test";
import { withNoOrphansForWorker, workerEnvFromParent } from "./worker-client";

describe("withNoOrphansForWorker", () => {
	test("injects --no-orphans for non-detached Bun worker spawns", () => {
		expect(withNoOrphansForWorker(["bun", "--no-banner", "src/cli.ts", "--worker"], undefined)).toEqual([
			"bun",
			"--no-orphans",
			"--no-banner",
			"src/cli.ts",
			"--worker",
		]);
		expect(withNoOrphansForWorker(["C:\\Users\\u\\.bun\\bin\\bun.exe", "src/cli.ts"], false)).toEqual([
			"C:\\Users\\u\\.bun\\bin\\bun.exe",
			"--no-orphans",
			"src/cli.ts",
		]);
	});

	test("leaves detached spawns untouched so persistent brokers survive parent exit", () => {
		const cmd = ["bun", "--no-banner", "src/cli.ts", "--broker"];
		expect(withNoOrphansForWorker(cmd, true)).toEqual(cmd);
	});

	test("does not duplicate --no-orphans", () => {
		const cmd = ["bun", "--no-orphans", "--no-banner", "src/cli.ts"];
		expect(withNoOrphansForWorker(cmd, false)).toEqual(cmd);
	});

	test("leaves non-Bun executables untouched", () => {
		const cmd = ["/usr/local/bin/musepi", "--worker"];
		expect(withNoOrphansForWorker(cmd, false)).toEqual(cmd);
	});
});

describe("workerEnvFromParent", () => {
	test("strips inherited BUN_FEATURE_FLAG_NO_ORPHANS unless explicitly overridden", () => {
		const prev = process.env.BUN_FEATURE_FLAG_NO_ORPHANS;
		process.env.BUN_FEATURE_FLAG_NO_ORPHANS = "1";
		try {
			expect(workerEnvFromParent().BUN_FEATURE_FLAG_NO_ORPHANS).toBeUndefined();
			expect(workerEnvFromParent({ BUN_FEATURE_FLAG_NO_ORPHANS: "1" }).BUN_FEATURE_FLAG_NO_ORPHANS).toBe("1");
		} finally {
			if (prev === undefined) delete process.env.BUN_FEATURE_FLAG_NO_ORPHANS;
			else process.env.BUN_FEATURE_FLAG_NO_ORPHANS = prev;
		}
	});
});
