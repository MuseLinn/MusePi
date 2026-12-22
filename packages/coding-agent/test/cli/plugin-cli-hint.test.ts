import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findSuggestedPluginName } from "../../src/cli/plugin-cli";

const tempDirs: string[] = [];
afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("findSuggestedPluginName", () => {
	it("suggests the package.json name when queried by a foreign plugin.json name", () => {
		const dir = mkdtempSync(join(tmpdir(), "musepi-plugin-hint-"));
		tempDirs.push(dir);
		mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
		writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "re-craft-studio" }));

		expect(findSuggestedPluginName([{ name: "musepi-re-craft-studio", path: dir }], "re-craft-studio")).toBe(
			"musepi-re-craft-studio",
		);
		expect(
			findSuggestedPluginName([{ name: "musepi-re-craft-studio", path: dir }], "unknown-plugin"),
		).toBeUndefined();
	});
});
