import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	readLocalDiscoveryPackage,
	scanLocalDiscovery,
	scanLocalDiscoverySource,
} from "../../src/local-agents/local-discovery";

let home: string;
let cwd: string;

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "musepi-localdisc-home-"));
	cwd = mkdtempSync(join(tmpdir(), "musepi-localdisc-cwd-"));
});

afterEach(() => {
	for (const dir of [home, cwd]) rmSync(dir, { recursive: true, force: true });
});

function seedClaudeSkill(name: string, description: string, body: string): void {
	const dir = join(home, ".claude", "skills", name);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`);
}

describe("local discovery scan (names+counts only)", () => {
	it("unavailable source fails explicitly, never a silent empty summary", async () => {
		const summary = await scanLocalDiscoverySource("claude", { home, cwd });
		expect(summary.available).toBe(false);
		expect(summary.unavailableReason).toContain(".claude");
		expect(summary.contextFiles).toEqual([]);
		expect(summary.skills).toEqual([]);
	});

	it("enumerates claude context + skill names without returning content", async () => {
		mkdirSync(join(home, ".claude"), { recursive: true });
		writeFileSync(join(home, ".claude", "CLAUDE.md"), "# personal instructions\nsecret-body-text");
		seedClaudeSkill("reviewer", "Reviews diffs", "Read the diff carefully.");
		const summary = await scanLocalDiscoverySource("claude", { home, cwd });
		expect(summary.available).toBe(true);
		expect(summary.contextFiles).toContain("CLAUDE.md");
		expect(summary.skills).toContain("reviewer");
		const serialized = JSON.stringify(summary);
		expect(serialized).not.toContain("secret-body-text");
		expect(serialized).not.toContain("Read the diff carefully");
	});

	it("codex AGENTS.md enumerates the same way", async () => {
		mkdirSync(join(home, ".codex"), { recursive: true });
		writeFileSync(join(home, ".codex", "AGENTS.md"), "# codex instructions");
		const summary = await scanLocalDiscoverySource("codex", { home, cwd });
		expect(summary.available).toBe(true);
		expect(summary.contextFiles).toEqual(["AGENTS.md"]);
	});

	it("both MVP sources scan in order", async () => {
		mkdirSync(join(home, ".claude"), { recursive: true });
		mkdirSync(join(home, ".codex"), { recursive: true });
		const all = await scanLocalDiscovery({ home, cwd });
		expect(all.map(s => s.id)).toEqual(["claude", "codex"]);
		expect(all.every(s => s.available)).toBe(true);
	});
});

describe("readLocalDiscoveryPackage (import-step content only)", () => {
	it("maps claude instructions and user skills into the Grok-shaped fields", async () => {
		mkdirSync(join(home, ".claude"), { recursive: true });
		writeFileSync(join(home, ".claude", "CLAUDE.md"), "Be precise.");
		seedClaudeSkill("reviewer", "Reviews diffs", "Read the diff carefully.");
		const pkg = await readLocalDiscoveryPackage("claude", { home, cwd });
		expect(pkg.name).toBe("Claude Code");
		expect(pkg.instructions).toContain("Be precise.");
		expect(pkg.skills).toEqual([
			{
				name: "reviewer",
				description: "Reviews diffs",
				instructions: expect.stringContaining("Read the diff carefully"),
			},
		]);
	});

	it("refuses an unavailable source explicitly", async () => {
		await expect(readLocalDiscoveryPackage("codex", { home, cwd })).rejects.toThrow(/unavailable/);
	});
});
