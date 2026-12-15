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

	it("all sources scan in table order, unavailable ones fail explicitly", async () => {
		mkdirSync(join(home, ".claude"), { recursive: true });
		mkdirSync(join(home, ".codex"), { recursive: true });
		const all = await scanLocalDiscovery({ home, cwd });
		expect(all.map(s => s.id)).toEqual(["claude", "codex", "gemini", "opencode", "kimi-code", "cursor", "windsurf"]);
		expect(all[0]?.available).toBe(true);
		expect(all[1]?.available).toBe(true);
		for (const summary of all.slice(2)) {
			expect(summary.available).toBe(false);
			expect(summary.tools).toEqual([]);
			expect(summary.skills).toEqual([]);
			expect(summary.contextFiles).toEqual([]);
		}
		// Rules-bearing sources report an explicit rulesCount even when down.
		expect(all.find(s => s.id === "cursor")?.rulesCount).toBe(0);
		expect(all.find(s => s.id === "windsurf")?.rulesCount).toBe(0);
		expect(all.find(s => s.id === "gemini")?.rulesCount).toBeUndefined();
	});
});

describe("expanded sources (gemini/opencode/kimi-code/cursor/windsurf)", () => {
	function seedSkill(rootRel: string, name: string, description: string, body: string): void {
		const dir = join(home, rootRel, "skills", name);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`);
	}

	it("gemini enumerates context + tool names, skills stay empty, no content leaks", async () => {
		mkdirSync(join(home, ".gemini"), { recursive: true });
		writeFileSync(join(home, ".gemini", "GEMINI.md"), "# gemini instructions\nsecret-body-text");
		writeFileSync(
			join(home, ".gemini", "settings.json"),
			JSON.stringify({ mcpServers: { alpha: { command: "secret-command" } } }),
		);
		const summary = await scanLocalDiscoverySource("gemini", { home, cwd });
		expect(summary.available).toBe(true);
		expect(summary.contextFiles).toContain("GEMINI.md");
		expect(summary.tools).toEqual(["alpha"]);
		expect(summary.skills).toEqual([]);
		const serialized = JSON.stringify(summary);
		expect(serialized).not.toContain("secret-body-text");
		expect(serialized).not.toContain("secret-command");
	});

	it("opencode resolves its two-segment root (.config/opencode) for context, skills and tools", async () => {
		const root = join(home, ".config", "opencode");
		mkdirSync(root, { recursive: true });
		writeFileSync(join(root, "AGENTS.md"), "# opencode instructions\nsecret-body-text");
		writeFileSync(
			join(root, "opencode.json"),
			JSON.stringify({ mcp: { srv1: { type: "local", command: ["run-secret"] } } }),
		);
		seedSkill(join(".config", "opencode"), "ocskill", "Does things", "skill-body-secret");
		const summary = await scanLocalDiscoverySource("opencode", { home, cwd });
		expect(summary.available).toBe(true);
		expect(summary.root).toBe(root);
		expect(summary.contextFiles).toContain("AGENTS.md");
		expect(summary.skills).toContain("ocskill");
		expect(summary.tools).toContain("srv1");
		const serialized = JSON.stringify(summary);
		expect(serialized).not.toContain("secret-body-text");
		expect(serialized).not.toContain("run-secret");
		expect(serialized).not.toContain("skill-body-secret");
	});

	it("kimi-code enumerates user skills and direct mcp servers via its home", async () => {
		seedSkill(".kimi-code", "kskill", "Kimi skill", "kimi-skill-body");
		writeFileSync(
			join(home, ".kimi-code", "mcp.json"),
			JSON.stringify({ mcpServers: { ksrv: { command: "secret-command" } } }),
		);
		const summary = await scanLocalDiscoverySource("kimi-code", { home, cwd });
		expect(summary.available).toBe(true);
		expect(summary.contextFiles).toEqual([]);
		expect(summary.skills).toContain("kskill");
		expect(summary.tools).toContain("ksrv");
		expect(JSON.stringify(summary)).not.toContain("secret-command");
		expect(JSON.stringify(summary)).not.toContain("kimi-skill-body");
	});

	it("cursor reports tool names and a rules count only — rule bodies never surface", async () => {
		mkdirSync(join(home, ".cursor", "rules"), { recursive: true });
		writeFileSync(join(home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { csrv: { command: "x" } } }));
		writeFileSync(join(home, ".cursor", "rules", "one.mdc"), "---\ndescription: rule one\n---\nsecret-rule-body");
		const summary = await scanLocalDiscoverySource("cursor", { home, cwd });
		expect(summary.available).toBe(true);
		expect(summary.tools).toEqual(["csrv"]);
		expect(summary.rulesCount).toBe(1);
		expect(summary.contextFiles).toEqual([]);
		expect(summary.skills).toEqual([]);
		expect(JSON.stringify(summary)).not.toContain("secret-rule-body");
	});

	it("windsurf resolves its two-segment root (.codeium/windsurf) for tools and the global rules count", async () => {
		const root = join(home, ".codeium", "windsurf");
		mkdirSync(join(root, "memories"), { recursive: true });
		writeFileSync(
			join(root, "mcp_config.json"),
			JSON.stringify({ mcpServers: { wsrv: { command: "secret-command" } } }),
		);
		writeFileSync(join(root, "memories", "global_rules.md"), "# global rules\nsecret-rule-body");
		const summary = await scanLocalDiscoverySource("windsurf", { home, cwd });
		expect(summary.available).toBe(true);
		expect(summary.root).toBe(root);
		expect(summary.tools).toEqual(["wsrv"]);
		expect(summary.rulesCount).toBe(1);
		const serialized = JSON.stringify(summary);
		expect(serialized).not.toContain("secret-rule-body");
		expect(serialized).not.toContain("secret-command");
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

	it("maps gemini user instructions into IDENTITY on the import step", async () => {
		mkdirSync(join(home, ".gemini"), { recursive: true });
		writeFileSync(join(home, ".gemini", "GEMINI.md"), "Be terse.");
		const pkg = await readLocalDiscoveryPackage("gemini", { home, cwd });
		expect(pkg.name).toBe("Gemini CLI");
		expect(pkg.instructions).toContain("Be terse.");
		expect(pkg.skills).toEqual([]);
	});

	it("refuses an unavailable source explicitly", async () => {
		await expect(readLocalDiscoveryPackage("codex", { home, cwd })).rejects.toThrow(/unavailable/);
	});
});
