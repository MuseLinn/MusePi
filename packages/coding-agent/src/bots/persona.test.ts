/**
 * A bot's persona is what makes it a bot rather than a project session with a
 * name, so these cases pin the rendered text and the two ways it must stay
 * silent: no files, and unreadable files.
 */
import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botPersonaLabel, renderBotPersona } from "./persona";
import { botsDir, writeBot } from "./store";

function agentDirWithBot(id: string, files: { identity?: string; soul?: string; user?: string }): string {
	const agentDir = mkdtempSync(join(tmpdir(), "bot-persona-"));
	writeBot({ id, name: "Marvin" }, agentDir);
	const dir = join(botsDir(agentDir), id);
	mkdirSync(dir, { recursive: true });
	if (files.identity !== undefined) writeFileSync(join(dir, "IDENTITY.md"), files.identity);
	if (files.soul !== undefined) writeFileSync(join(dir, "SOUL.md"), files.soul);
	if (files.user !== undefined) writeFileSync(join(dir, "USER.md"), files.user);
	return agentDir;
}

describe("renderBotPersona", () => {
	it("joins the three files in the order behaviour, person, name", () => {
		const agentDir = agentDirWithBot("marvin", {
			identity: "You are Marvin.",
			soul: "Dry and precise.",
			user: "Answers a maintainer.",
		});
		const text = renderBotPersona("marvin", agentDir);
		expect(text).not.toBeNull();
		const soul = text!.indexOf("Dry and precise.");
		const user = text!.indexOf("Answers a maintainer.");
		const identity = text!.indexOf("You are Marvin.");
		expect(soul).toBeGreaterThanOrEqual(0);
		expect(soul).toBeLessThan(user);
		expect(user).toBeLessThan(identity);
	});

	it("omits a part whose file is empty rather than heading an empty body", () => {
		const agentDir = agentDirWithBot("marvin", { soul: "   ", identity: "You are Marvin." });
		const text = renderBotPersona("marvin", agentDir);
		expect(text).not.toContain("## Soul");
		expect(text).toContain("You are Marvin.");
	});

	it("returns null when the bot has no persona at all", () => {
		const agentDir = agentDirWithBot("marvin", {});
		expect(renderBotPersona("marvin", agentDir)).toBeNull();
	});

	it("returns null for a bot whose files cannot be read, without throwing", () => {
		const agentDir = mkdtempSync(join(tmpdir(), "bot-persona-"));
		// `SOUL.md` is a directory: reading it raises EISDIR.
		mkdirSync(join(botsDir(agentDir), "marvin", "SOUL.md"), { recursive: true });
		expect(renderBotPersona("marvin", agentDir)).toBeNull();
	});

	it("labels the section with the bot's own name", () => {
		const agentDir = agentDirWithBot("marvin", { soul: "x" });
		expect(botPersonaLabel("marvin", agentDir)).toBe("Marvin");
		expect(botPersonaLabel("nobody", agentDir)).toBe("nobody");
	});
});
