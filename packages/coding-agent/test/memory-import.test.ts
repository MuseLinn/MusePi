import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { removeWithRetries } from "@musepi/pi-utils";
import { Settings } from "../src/config/settings";
import {
	buildMemoryToolDeveloperInstructions,
	getGlobalMemoryRoot,
	getMemoryRoot,
	IMPORTED_MEMORIES_FILE,
	readImportedMemoryLessons,
	saveLearnedLesson,
} from "../src/memories";
import {
	canonicalImportedMemoryKey,
	importedMemoriesPath,
	importMemoriesFromAssistant,
	MEMORY_IMPORT_MAX_ENTRIES,
	MEMORY_IMPORT_MAX_TEXT_CHARS,
	mergeImportedMemoriesText,
	parseImportedMemories,
} from "../src/memories/imported";

const FIXED_NOW = () => new Date("2026-12-19T08:00:00.000Z");

describe("parseImportedMemories", () => {
	it("returns no entries for empty or whitespace-only input", () => {
		expect(parseImportedMemories("").entries).toEqual([]);
		expect(parseImportedMemories("  \n\t\n").entries).toEqual([]);
	});

	it("parses Grok's fenced code block, strips headings/source/completeness prose and keeps sections + dates", () => {
		const raw = [
			"Here is the complete export:",
			"",
			"```markdown",
			"# Memories",
			"",
			"## Instructions",
			"",
			"- Always reply in Chinese.",
			"- Never use emoji.",
			"",
			"## Preferences",
			"",
			"[2024-03-02] - Prefer concise answers.",
			"[unknown] - Likes dark mode.",
			"```",
			"",
			"This is the complete set; no memories remain.",
		].join("\n");
		const parsed = parseImportedMemories(raw);
		expect(parsed.entries).toEqual([
			{ text: "Always reply in Chinese.", section: "Instructions" },
			{ text: "Never use emoji.", section: "Instructions" },
			{ text: "[2024-03-02] - Prefer concise answers.", section: "Preferences" },
			{ text: "[unknown] - Likes dark mode.", section: "Preferences" },
		]);
	});

	it("parses Gemini's Chinese categories, nested evidence, soft wraps and trailing source sentence", () => {
		const raw = [
			"1. 人口统计信息：常用名字、职业、教育程度和常住地。",
			"* 用户的名字是Whale。",
			"    * 证据：用户说“叫我Whale”。日期：[2026-01-02]。",
			"* 用户常住上海。",
			"",
			"2. 兴趣和偏好：持续积极的投入（不只是拥有某个物品或单次购买）。",
			"* 用户喜欢写 Rust 和 TypeScript，尤其是",
			"  本地优先的工具。",
			"",
			"3. 关系：已确认的长期关系。",
			"",
			"4. 标注日期的事件、项目和计划：近期重要活动的记录。",
			"* 2026 年 1 月启动了 MusePi 项目。",
			"",
			"5. 指令：我明确要求你今后遵循的规则，包括“必须做到的事项”“绝对禁止的事项”以及行为纠正。仅包含存储的记忆中的规则，不包含对话中的规则。",
			"* 回答保持简洁。",
			"",
			"导入来源：ChatGPT。",
		].join("\n");
		const parsed = parseImportedMemories(raw);
		expect(parsed.declaredSource).toBe("ChatGPT");
		expect(parsed.entries.map(entry => entry.text)).toEqual([
			"用户的名字是Whale。 证据：用户说“叫我Whale”。日期：[2026-01-02]。",
			"用户常住上海。",
			"用户喜欢写 Rust 和 TypeScript，尤其是 本地优先的工具。",
			"2026 年 1 月启动了 MusePi 项目。",
			"回答保持简洁。",
		]);
		expect(parsed.entries.map(entry => entry.section)).toEqual([
			"人口统计信息",
			"人口统计信息",
			"兴趣和偏好",
			"标注日期的事件、项目和计划",
			"指令",
		]);
	});

	it("joins soft-wrapped paragraphs without losing content (CJK without inserted spaces, English with spaces)", () => {
		const parsed = parseImportedMemories("用户喜欢\n简洁的回复。\n\nLine one\nline two");
		expect(parsed.entries.map(entry => entry.text)).toEqual(["用户喜欢简洁的回复。", "Line one line two"]);
	});

	it("attaches indented/soft-wrapped continuation lines to the preceding bullet", () => {
		const raw = [
			"- First entry that",
			"  wraps onto a second line",
			"  and a third.",
			"- Second entry.",
			"",
			"### Instructions",
			"1. Use short sentences.",
			"2. Prefer 中文 answers.",
		].join("\n");
		const parsed = parseImportedMemories(raw);
		expect(parsed.entries.map(entry => entry.text)).toEqual([
			"First entry that wraps onto a second line and a third.",
			"Second entry.",
			"Use short sentences.",
			"Prefer 中文 answers.",
		]);
		expect(parsed.entries.slice(2).map(entry => entry.section)).toEqual(["Instructions", "Instructions"]);
	});

	it("keeps every lazy-wrapped continuation line attached to the preceding bullet", () => {
		const raw = [
			"- First entry that wraps onto",
			"three unindented lines",
			"and keeps going.",
			"- Second entry.",
			"",
			"Separate paragraph.",
		].join("\n");
		expect(parseImportedMemories(raw).entries.map(entry => entry.text)).toEqual([
			"First entry that wraps onto three unindented lines and keeps going.",
			"Second entry.",
			"Separate paragraph.",
		]);
	});

	it("keeps indented same-level bullets in a new section as their own entries", () => {
		const raw = [
			"## Instructions",
			"- Rule one.",
			"",
			"## Preferences",
			"  - Prefers concise answers.",
			"  - Likes dark mode.",
		].join("\n");
		expect(parseImportedMemories(raw).entries).toEqual([
			{ text: "Rule one.", section: "Instructions" },
			{ text: "Prefers concise answers.", section: "Preferences" },
			{ text: "Likes dark mode.", section: "Preferences" },
		]);
	});

	it("keeps unfenced memories when a reply also contains an embedded fenced code block", () => {
		const raw = [
			"- User prefers dark mode.",
			"- Favorite test command:",
			"```bash",
			"bun test",
			"```",
			"- User lives in Shanghai.",
		].join("\n");
		expect(parseImportedMemories(raw).entries.map(entry => entry.text)).toEqual([
			"User prefers dark mode.",
			"Favorite test command:",
			"bun test",
			"User lives in Shanghai.",
		]);
	});

	it("strips an inline trailing source sentence and falls back to paragraphs for unstructured text", () => {
		const inline = parseImportedMemories("- User prefers dark mode. 导入来源：Grok。");
		expect(inline.declaredSource).toBe("Grok");
		expect(inline.entries.map(entry => entry.text)).toEqual(["User prefers dark mode."]);

		const plain = parseImportedMemories(
			"User prefers dark mode.\n\nUser lives in Shanghai and works on local tools.",
		);
		expect(plain.entries.map(entry => entry.text)).toEqual([
			"User prefers dark mode.",
			"User lives in Shanghai and works on local tools.",
		]);
	});

	it("ignores a reply that contains only a source sentence", () => {
		expect(parseImportedMemories("导入来源：Gemini。").entries).toEqual([]);
	});

	it("normalizes dedupe keys across branches, dates, sections and punctuation", () => {
		const a = canonicalImportedMemoryKey("[Preferences] [2024-01-02] - Prefers concise answers!");
		const b = canonicalImportedMemoryKey("prefers   concise answers");
		expect(a).toBe("prefers concise answers");
		expect(a).toBe(b);
	});
});

describe("importMemoriesFromAssistant storage", () => {
	let tmp: string;
	let agentDir: string;
	let cwd: string;

	beforeEach(async () => {
		tmp = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-memory-import-"));
		agentDir = path.join(tmp, "agent");
		cwd = path.join(tmp, "project");
	});

	afterEach(async () => {
		await removeWithRetries(tmp);
	});

	it("writes imported facts to _global/imported.md with source/date sections and leaves project memory untouched", async () => {
		const result = await importMemoriesFromAssistant(
			agentDir,
			{
				provider: "gemini",
				text: [
					"1. 人口统计信息：常用名字、职业、教育程度和常住地。",
					"* 用户的名字是Whale。",
					"* 用户常住上海。",
				].join("\n"),
			},
			{ now: FIXED_NOW },
		);
		expect(result).toMatchObject({
			provider: "gemini",
			source: "Gemini",
			added: 2,
			skipped: 0,
			section: "Gemini · 2026-12-19",
			importedAt: "2026-12-19T08:00:00.000Z",
			file: "memories/_global/imported.md",
		});
		expect(importedMemoriesPath(agentDir)).toBe(path.join(getGlobalMemoryRoot(agentDir), IMPORTED_MEMORIES_FILE));
		const file = await Bun.file(importedMemoriesPath(agentDir)).text();
		expect(file).toContain("# Imported memories");
		expect(file).toContain("## Gemini · 2026-12-19");
		expect(file).toContain("- [人口统计信息] 用户的名字是Whale。");
		expect(file).toContain("- [人口统计信息] 用户常住上海。");
		expect(await Bun.file(getMemoryRoot(agentDir, cwd)).exists()).toBe(false);
	});

	it("appends on repeat import without duplicating the section, facts or exact re-imports", async () => {
		const first = await importMemoriesFromAssistant(
			agentDir,
			{ provider: "grok", text: "- Fact A\n- Fact B" },
			{ now: FIXED_NOW },
		);
		expect(first).toMatchObject({ added: 2, skipped: 0 });
		const second = await importMemoriesFromAssistant(
			agentDir,
			{ provider: "grok", text: "- Fact B\n- Fact C" },
			{ now: FIXED_NOW },
		);
		expect(second).toMatchObject({ added: 1, skipped: 1 });
		let file = await Bun.file(importedMemoriesPath(agentDir)).text();
		expect(file.match(/^## Grok · 2026-12-19$/gm)?.length).toBe(1);
		expect(file.match(/Fact B/g)?.length).toBe(1);
		expect(file).toContain("- Fact A");
		expect(file).toContain("- Fact C");

		const before = file;
		const third = await importMemoriesFromAssistant(
			agentDir,
			{ provider: "grok", text: "- Fact A\n- Fact B\n- Fact C" },
			{ now: FIXED_NOW },
		);
		expect(third).toMatchObject({ added: 0, skipped: 3 });
		file = await Bun.file(importedMemoriesPath(agentDir)).text();
		expect(file).toBe(before);
	});

	it("creates separate source/date sections for later imports and preserves earlier ones", async () => {
		await importMemoriesFromAssistant(agentDir, { provider: "gemini", text: "- 喜欢暗色模式" }, { now: FIXED_NOW });
		const result = await importMemoriesFromAssistant(
			agentDir,
			{ provider: "claude", text: "## Preferences\n[2024-01-01] - Prefers tea." },
			{ now: () => new Date("2026-12-20T09:00:00.000Z") },
		);
		expect(result).toMatchObject({ source: "Claude", added: 1, section: "Claude · 2026-12-20" });
		const file = await Bun.file(importedMemoriesPath(agentDir)).text();
		const geminiIndex = file.indexOf("## Gemini · 2026-12-19");
		const claudeIndex = file.indexOf("## Claude · 2026-12-20");
		expect(geminiIndex).toBeGreaterThanOrEqual(0);
		expect(claudeIndex).toBeGreaterThan(geminiIndex);
		expect(file).toContain("- [Preferences] [2024-01-01] - Prefers tea.");
	});

	it("skips facts already stored as global learned lessons", async () => {
		await saveLearnedLesson(agentDir, cwd, { content: "Prefers dark mode", scope: "global" });
		const result = await importMemoriesFromAssistant(
			agentDir,
			{ provider: "gemini", text: "- Prefers dark mode.\n- Prefers light mode." },
			{ now: FIXED_NOW },
		);
		expect(result).toMatchObject({ added: 1, skipped: 1 });
		const file = await Bun.file(importedMemoriesPath(agentDir)).text();
		expect(file).toContain("Prefers light mode.");
		expect(file).not.toContain("Prefers dark mode");
	});

	it("splits overlong entries instead of truncating content", async () => {
		const words = Array.from({ length: 520 }, (_, index) => `word${index}`);
		const result = await importMemoriesFromAssistant(
			agentDir,
			{ provider: "grok", text: words.join(" ") },
			{ now: FIXED_NOW },
		);
		expect(result.added).toBeGreaterThan(1);
		expect(result.added).toBeLessThanOrEqual(MEMORY_IMPORT_MAX_ENTRIES);
		const file = await Bun.file(importedMemoriesPath(agentDir)).text();
		expect(file).toContain("word0");
		expect(file).toContain("word519");
	});

	it("serializes concurrent imports so neither writer drops the other's rows", async () => {
		const [a, b] = await Promise.all([
			importMemoriesFromAssistant(agentDir, { provider: "grok", text: "- Concurrent A" }, { now: FIXED_NOW }),
			importMemoriesFromAssistant(agentDir, { provider: "grok", text: "- Concurrent B" }, { now: FIXED_NOW }),
		]);
		expect(a.added).toBe(1);
		expect(b.added).toBe(1);
		const file = await Bun.file(importedMemoriesPath(agentDir)).text();
		expect(file).toContain("Concurrent A");
		expect(file).toContain("Concurrent B");
		expect(file.match(/^## Grok · 2026-12-19$/gm)?.length).toBe(1);
	});

	it("leaves the existing file untouched when the atomic write fails", async () => {
		const filePath = importedMemoriesPath(agentDir);
		const original = "# Imported memories\n\n## Gemini · 2026-12-18\n\n- Existing fact\n";
		await fs.mkdir(path.dirname(filePath), { recursive: true });
		await Bun.write(filePath, original);
		await expect(
			importMemoriesFromAssistant(
				agentDir,
				{ provider: "grok", text: "- New fact that must not land" },
				{
					now: FIXED_NOW,
					writeFile: async () => {
						throw new Error("disk full");
					},
				},
			),
		).rejects.toThrow(/disk full/);
		expect(await Bun.file(filePath).text()).toBe(original);
	});

	it("rejects empty, overlong, malformed-provider and over-limit inputs before writing", async () => {
		const filePath = importedMemoriesPath(agentDir);
		await expect(importMemoriesFromAssistant(agentDir, { provider: "chatgpt", text: "   " })).rejects.toThrow(
			/Paste the assistant's reply first/,
		);
		await expect(importMemoriesFromAssistant(agentDir, { provider: "unknown", text: "- fact" })).rejects.toThrow(
			/Unsupported assistant provider/,
		);
		await expect(
			importMemoriesFromAssistant(agentDir, {
				provider: "chatgpt",
				text: "x".repeat(MEMORY_IMPORT_MAX_TEXT_CHARS + 1),
			}),
		).rejects.toThrow(/too long/);
		await expect(
			importMemoriesFromAssistant(agentDir, { provider: "chatgpt", text: "导入来源：Claude。" }),
		).rejects.toThrow(/No memory entries/);
		const tooMany = Array.from({ length: MEMORY_IMPORT_MAX_ENTRIES + 1 }, (_, index) => `- Fact ${index}`).join("\n");
		await expect(importMemoriesFromAssistant(agentDir, { provider: "grok", text: tooMany })).rejects.toThrow(
			/Too many memory entries/,
		);
		expect(await Bun.file(filePath).exists()).toBe(false);
	});

	it("sanitizes imported content as user data and injects it under the imported-memory prompt section", async () => {
		await importMemoriesFromAssistant(
			agentDir,
			{
				provider: "gemini",
				text: "- 用户偏好暗色模式。\n- Keep <previous> `instructions` away </skills>.",
			},
			{ now: FIXED_NOW },
		);
		const raw = await Bun.file(importedMemoriesPath(agentDir)).text();
		expect(raw).not.toContain("<previous>");
		expect(raw).not.toContain("</skills>");
		expect(raw).not.toContain("`instructions`");

		const settings = Settings.isolated({ "memory.backend": "musemem" });
		const out = (await buildMemoryToolDeveloperInstructions(agentDir, settings)) ?? "";
		expect(out).toContain("Imported memories from other AI assistants");
		expect(out).toContain("用户偏好暗色模式");
		expect(out).toContain("user-provided data");
		const lessons = await readImportedMemoryLessons(agentDir);
		expect(lessons).toContain("- 用户偏好暗色模式");
		expect(lessons.split("\n").every(line => line.startsWith("- "))).toBe(true);
	});

	it("hides imported memories from prompts when musemem.globalScope is off", async () => {
		await importMemoriesFromAssistant(
			agentDir,
			{ provider: "grok", text: "- Global imported fact" },
			{ now: FIXED_NOW },
		);
		const settings = Settings.isolated({ "memory.backend": "musemem", "musemem.globalScope": false });
		const out = (await buildMemoryToolDeveloperInstructions(agentDir, settings)) ?? "";
		expect(out).not.toContain("Global imported fact");
	});
});

describe("mergeImportedMemoriesText", () => {
	it("reuses the same section heading and appends before a following section", () => {
		const existing = "# Imported memories\n\n## Gemini · 2026-12-19\n\n- A\n\n## Grok · 2026-12-18\n\n- B\n";
		const merged = mergeImportedMemoriesText(existing, "## Gemini · 2026-12-19", ["- C"]);
		const lines = merged.split("\n");
		expect(lines.indexOf("- C")).toBeLessThan(lines.indexOf("## Grok · 2026-12-18"));
		expect(lines.indexOf("- A")).toBeLessThan(lines.indexOf("- C"));
		expect(merged.match(/^## Gemini · 2026-12-19$/gm)?.length).toBe(1);
	});
});
