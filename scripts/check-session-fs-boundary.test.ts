/**
 * `check-session-fs-boundary` contract tests.
 *
 * Ensures raw filesystem probes on logical session paths are flagged outside the
 * compression/storage allowlist, while storage wrappers, physical-path helpers,
 * comments, strings, and allowlisted modules remain allowed.
 */
import { describe, expect, test } from "bun:test";
import { ALLOWLISTED_FILES, findRawSessionFsCalls } from "./check-session-fs-boundary";

describe("findRawSessionFsCalls", () => {
	test("flags direct fs and Bun.file calls on logical session paths with 1-based line numbers", () => {
		const source = [
			"const ok = true;",
			"if (!fs.existsSync(row.sessionFile)) prune();",
			"const s = fs.statSync(sessionFile, { throwIfNoEntry: false });",
			'const h = await fs.promises.open(transcriptPath, "r");',
			"if (!existsSync(record.sessionFile)) return null;",
			"const text = await Bun.file(sessionFile).text();",
			"",
		].join("\n");

		expect(findRawSessionFsCalls("packages/coding-agent/src/demo.ts", source)).toEqual([
			{ file: "packages/coding-agent/src/demo.ts", line: 2, call: "fs.existsSync" },
			{ file: "packages/coding-agent/src/demo.ts", line: 3, call: "fs.statSync" },
			{ file: "packages/coding-agent/src/demo.ts", line: 4, call: "fs.promises.open" },
			{ file: "packages/coding-agent/src/demo.ts", line: 5, call: "existsSync" },
			{ file: "packages/coding-agent/src/demo.ts", line: 6, call: "Bun.file" },
		]);
	});

	test("allows storage wrappers, resolved physical paths, comments, and string literals", () => {
		const source = [
			"// Never call fs.existsSync(row.sessionFile) directly.",
			'const doc = "fs.statSync(sessionFile) bypasses .jsonl.zst";',
			"if (!this.#storage.existsSync(this.#sessionFile)) return;",
			"const st = storage.statSync(sessionPath);",
			"const physical = resolveExistingPhysicalPathSync(row.sessionFile);",
			"const physStat = physical ? fs.statSync(physical.path) : undefined;",
			"const stream = Bun.file(physical?.path ?? sessionPath).stream();",
			"",
		].join("\n");

		expect(findRawSessionFsCalls("packages/coding-agent/src/demo.ts", source)).toEqual([]);
	});

	test("skips allowlisted storage and compression owners regardless of slash style", () => {
		const [allowlisted] = ALLOWLISTED_FILES;
		expect(allowlisted).toBeDefined();
		const windowsPath = allowlisted!.replace(/\//g, "\\");
		const source = "fs.readFileSync(sessionFile);\n";

		expect(findRawSessionFsCalls(allowlisted!, source)).toEqual([]);
		expect(findRawSessionFsCalls(windowsPath, source)).toEqual([]);
	});
});
