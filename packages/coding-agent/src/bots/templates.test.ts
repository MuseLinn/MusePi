import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyBotTemplate, botTemplatesDir, listBotTemplates, parseBotTemplate, readBotTemplate } from "./templates";

function tempAgentDir(): string {
	return mkdtempSync(join(tmpdir(), "bottpl-"));
}

function writeTemplate(agentDir: string, id: string, doc: unknown): void {
	const dir = botTemplatesDir(agentDir);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, `${id}.json`), typeof doc === "string" ? doc : JSON.stringify(doc), "utf8");
}

describe("bot templates", () => {
	it("ships built-ins that all parse and carry distinct ids", () => {
		const templates = listBotTemplates(tempAgentDir());
		expect(templates.length).toBeGreaterThanOrEqual(3);
		expect(new Set(templates.map(t => t.id)).size).toBe(templates.length);
		for (const template of templates) {
			expect(template.name.trim()).not.toBe("");
			expect(template.builtin).toBe(true);
		}
		expect(readBotTemplate("researcher", tempAgentDir())?.name).toBe("Researcher");
	});

	it("a user file joins the list and replaces a built-in of the same id", () => {
		const agentDir = tempAgentDir();
		writeTemplate(agentDir, "researcher", { name: "我的研究员", title: "研究员" });
		writeTemplate(agentDir, "archivist", { name: "Archivist", persona: { soul: "Keep everything." } });
		const templates = listBotTemplates(agentDir);
		const researcher = templates.find(t => t.id === "researcher");
		expect(researcher?.name).toBe("我的研究员");
		expect(researcher?.builtin).toBeUndefined();
		expect(readBotTemplate("archivist", agentDir)?.persona?.soul).toBe("Keep everything.");
		// One entry per id, still.
		expect(templates.filter(t => t.id === "researcher").length).toBe(1);
	});

	it("skips files that do not parse, have no name, or carry a photo face", () => {
		const agentDir = tempAgentDir();
		writeTemplate(agentDir, "broken", "{not json");
		writeTemplate(agentDir, "nameless", { title: "No name" });
		writeTemplate(agentDir, "photoface", { name: "Photo", avatar: "photo" });
		writeTemplate(agentDir, "badlook", { name: "Bad", avatar: "nope/nope:seed:with:colons" });
		writeTemplate(agentDir, "badid", { name: "Bad id" });
		// Rename the last one to an illegal stem.
		renameSync(join(botTemplatesDir(agentDir), "badid.json"), join(botTemplatesDir(agentDir), ".hidden.json"));
		const ids = listBotTemplates(agentDir).map(t => t.id);
		expect(ids).not.toContain("broken");
		expect(ids).not.toContain("nameless");
		expect(ids).not.toContain("photoface");
		expect(ids).not.toContain("badlook");
		expect(ids).not.toContain(".hidden");
	});

	it("parseBotTemplate refuses an illegal id and a non-object document", () => {
		expect(parseBotTemplate({ name: "X" }, "../escape")).toBeNull();
		expect(parseBotTemplate("x", "ok-id")).toBeNull();
		expect(parseBotTemplate({ name: "X", color: "not-a-tint" }, "ok-id")).toBeNull();
		expect(parseBotTemplate({ name: "X", color: "#0ea5e9" }, "ok-id")?.color).toBe("#0ea5e9");
	});

	it("applyBotTemplate lays the template under explicit fields, per persona part", () => {
		const template = readBotTemplate("coder", tempAgentDir())!;
		const merged = applyBotTemplate({ name: "Ada", soul: "Explicit soul." }, template);
		expect(merged.name).toBe("Ada");
		expect(merged.soul).toBe("Explicit soul.");
		// Untouched parts take the template's.
		expect(merged.identity).toBe(template.persona?.identity);
		expect(merged.title).toBe(template.title);
		expect(merged.color).toBe(template.color);
		// A template never supplies a workspace.
		expect(merged.workspace).toBeUndefined();
	});
});
