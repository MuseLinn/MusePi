/**
 * Importing saved profile/preferences from other AI assistants.
 *
 * The pasted reply is user data: it is parsed locally, sanitized by the same
 * learn-path normalizer (prompt-injection delimiters and secrets stripped),
 * and appended to `_global/imported.md` inside the MuseMem cross-project store.
 * Each import lands in a `## <Source> · <YYYY-MM-DD>` section so later imports
 * stay explainable; duplicate facts are skipped by a normalized content key.
 * Nothing is uploaded and no renderer code touches the filesystem.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isEnoent, writeFileAtomic } from "@musepi/pi-utils";
import { getGlobalMemoryRoot, IMPORTED_MEMORIES_FILE, normalizeLearnedText } from "./index";

export const MEMORY_IMPORT_MAX_TEXT_CHARS = 100_000;
export const MEMORY_IMPORT_MAX_ENTRIES = 200;
export const MEMORY_IMPORT_MAX_ENTRY_CHARS = 2000;

export const MEMORY_IMPORT_PROVIDERS = ["gemini", "grok", "chatgpt", "claude"] as const;
export type MemoryImportProvider = (typeof MEMORY_IMPORT_PROVIDERS)[number];
export const MEMORY_IMPORT_PROVIDER_LABELS: Record<MemoryImportProvider, string> = {
	gemini: "Gemini",
	grok: "Grok",
	chatgpt: "ChatGPT",
	claude: "Claude",
};

export interface ImportedMemoryEntry {
	text: string;
	section?: string;
}

export interface ParsedImportedMemories {
	entries: ImportedMemoryEntry[];
	declaredSource?: string;
}

export interface ImportMemoriesInput {
	provider: unknown;
	text: unknown;
}

export interface ImportMemoriesResult {
	provider: MemoryImportProvider;
	source: string;
	added: number;
	skipped: number;
	section: string;
	importedAt: string;
	file: string;
}

export interface ImportMemoriesDeps {
	now?: () => Date;
	/** Test seam for rollback assertions; defaults to atomic write. */
	writeFile?: (filePath: string, content: string) => Promise<void>;
}

export function importedMemoriesPath(agentDir: string): string {
	return path.join(getGlobalMemoryRoot(agentDir), IMPORTED_MEMORIES_FILE);
}

/** Resolve a provider id (case-insensitive) to its canonical id. */
export function normalizeMemoryImportProvider(value: unknown): MemoryImportProvider | null {
	if (typeof value !== "string") return null;
	const normalized = value.trim().toLowerCase();
	return (MEMORY_IMPORT_PROVIDERS as readonly string[]).includes(normalized)
		? (normalized as MemoryImportProvider)
		: null;
}

const SOURCE_LINE_RE = /^(?:[-*]\s*)?(?:导入来源|导入自|import(?:ed)?\s+source|source)\s*[:：]\s*(.+?)\s*$/i;
const INLINE_SOURCE_RE = /^(.*?[。.!?]?)\s*(?:导入来源|import(?:ed)?\s+source)\s*[:：]\s*([^。.\n]+?)[。.]?\s*$/i;
const DATE_ENTRY_RE = /^\[\s*(?:\d{4}-\d{2}-\d{2}|unknown)\s*\]\s*[-–—:]?\s+\S/;
const COMPLETION_LINE_RE =
	/^(?:this is (?:the )?(?:complete|full) (?:set|export|list)\b.*|that(?:'s| is) (?:everything|all)\b.*|more (?:remain|to come)\b.*|(?:以上|这就是|这是)(?:全部|完整).*)$/i;

const KNOWN_SECTIONS: ReadonlyMap<string, string> = new Map([
	["人口统计信息", "人口统计信息"],
	["兴趣和偏好", "兴趣和偏好"],
	["关系", "关系"],
	["标注日期的事件、项目和计划", "标注日期的事件、项目和计划"],
	["指令", "指令"],
	["instructions", "Instructions"],
	["identity", "Identity"],
	["career", "Career"],
	["projects", "Projects"],
	["preferences", "Preferences"],
]);

const GENERIC_HEADINGS_RE =
	/^(?:memories|memory|imported memories|memory export|categories?|format|output|overview|summary|记忆|记忆导出|类别|分类|格式|输出|概览)\b/i;

const PROMPT_CATEGORY_DESCRIPTIONS: Readonly<Record<string, readonly RegExp[]>> = {
	人口统计信息: [/^常用名字/, /^常用名/],
	兴趣和偏好: [/^持续积极的投入/],
	关系: [/^已确认的长期关系/],
	"标注日期的事件、项目和计划": [/^近期重要活动的记录/],
	指令: [/^我明确要求你今后遵循的规则/],
	Instructions: [/^Rules I've explicitly asked/i],
	Identity: [/^Name, age, location/i],
	Career: [/^Current and past roles/i],
	Projects: [/^Projects I meaningfully built/i],
	Preferences: [/^Opinions, tastes/i],
};

function cleanLabel(raw: string): string {
	return raw
		.replace(/^\s*#+\s*/, "")
		.replace(/\*\*|__/g, "")
		.replace(/[：:]\s*$/, "")
		.replace(/\s+/g, " ")
		.trim();
}

function resolveKnownSection(raw: string): string | undefined {
	const cleaned = cleanLabel(raw);
	if (!cleaned) return undefined;
	return KNOWN_SECTIONS.get(cleaned) ?? KNOWN_SECTIONS.get(cleaned.toLowerCase());
}

function isPromptCategoryDescription(section: string, remainder: string): boolean {
	const patterns = PROMPT_CATEGORY_DESCRIPTIONS[section];
	if (!patterns) return false;
	const trimmed = remainder.trim();
	return patterns.some(pattern => pattern.test(trimmed));
}

function stripFenceDelimiters(raw: string): string {
	return raw.replace(/^[ \t]*```[^\n\r]*$/gm, "");
}

function hasUnfencedMemoryStructure(text: string): boolean {
	return text.split(/\r?\n/).some(rawLine => {
		const line = rawLine.replace(/\s+$/, "");
		const trimmed = line.trim();
		if (!trimmed) return false;
		return (
			/^#{1,6}\s+/.test(trimmed) ||
			DATE_ENTRY_RE.test(trimmed) ||
			parseCategoryHeader(trimmed) !== null ||
			BULLET_RE.test(line)
		);
	});
}

/** Pull the inner text out of fenced code blocks (Grok wraps its whole export
 *  in one fence; intro/outro prose lives outside it). When a fence is embedded
 *  among unfenced bullets/headings, keep the whole reply minus fence markers
 *  so memories outside the block are not dropped. */
function extractFencedContent(raw: string): string {
	const blocks: string[] = [];
	const outside: string[] = [];
	const fence = /```[^\n\r]*\r?\n([\s\S]*?)```/g;
	let lastIndex = 0;
	let match = fence.exec(raw);
	while (match !== null) {
		outside.push(raw.slice(lastIndex, match.index));
		if (match[1]?.trim()) blocks.push(match[1]);
		lastIndex = match.index + match[0].length;
		match = fence.exec(raw);
	}
	outside.push(raw.slice(lastIndex));
	if (blocks.length === 0) {
		return raw.includes("```") ? stripFenceDelimiters(raw) : raw;
	}
	if (!hasUnfencedMemoryStructure(outside.join("\n"))) return blocks.join("\n\n");
	return stripFenceDelimiters(raw);
}

/** Strip a trailing "导入来源：X" / "Import source: X" line or final sentence. */
function stripSourceContinuation(lines: string[]): { lines: string[]; declaredSource?: string } {
	let declaredSource: string | undefined;
	const out = [...lines];
	for (let i = 0; i < out.length; i++) {
		if (COMPLETION_LINE_RE.test(out[i]!.trim())) out[i] = "";
	}
	// Only a trailing source line/sentence is metadata; a `Source:`-looking
	// line earlier in the body stays a memory fact.
	for (let i = out.length - 1; i >= 0; i--) {
		if (!out[i]!.trim()) continue;
		const sourceMatch = SOURCE_LINE_RE.exec(out[i]!.trim());
		if (sourceMatch) {
			declaredSource ??= sourceMatch[1]!.replace(/[。.]+$/, "").trim();
			out[i] = "";
		} else {
			const inline = INLINE_SOURCE_RE.exec(out[i]!.trim());
			if (inline) {
				declaredSource ??= inline[2]!.replace(/[。.]+$/, "").trim();
				out[i] = inline[1]!.trim();
			}
		}
		break;
	}
	return { lines: out, ...(declaredSource ? { declaredSource } : {}) };
}

function indentWidth(raw: string): number {
	let width = 0;
	for (const ch of raw) width += ch === "\t" ? 4 : 1;
	return width;
}

const BULLET_RE = /^([ \t]*)(?:[-*+•]|\d+[.)、])\s+(.*)$/;

const CJK_RE = /[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/;

/** Join wrapped paragraph lines; CJK boundaries do not gain a space. */
function joinSoftLines(lines: readonly string[]): string {
	let out = "";
	for (const raw of lines) {
		const part = raw.trim();
		if (!part) continue;
		if (!out) {
			out = part;
			continue;
		}
		const last = out.at(-1) ?? "";
		const first = part[0] ?? "";
		out += CJK_RE.test(last) || CJK_RE.test(first) ? part : ` ${part}`;
	}
	return out.replace(/\s+/g, " ").trim();
}

function parseCategoryHeader(line: string): { section: string; remainder: string } | null {
	const trimmed = line.trim();
	if (!trimmed || trimmed.startsWith("-") || (trimmed.startsWith("*") && !trimmed.startsWith("**"))) return null;
	// Numbered / bold category headers: `1. **Instructions**: ...`, `1. 人口统计信息：...`
	const header = /^(?:\d+[.)、]\s*)?(?:\*\*|__)?([^:：*\n]{1,40}?)(?:\*\*|__)?\s*[:：]\s*(.*)$/.exec(trimmed);
	if (header) {
		const section = resolveKnownSection(header[1]!);
		if (section) return { section, remainder: (header[2] ?? "").trim() };
	}
	// A plain known category label without a colon.
	const plain = /^(?:\d+[.)、]\s*)?(?:\*\*|__)?([^:：*\n]{1,40}?)(?:\*\*|__)?\s*[:：]?\s*$/.exec(trimmed);
	if (plain) {
		const section = resolveKnownSection(plain[1]!);
		if (section) return { section, remainder: "" };
	}
	return null;
}

/**
 * Parse an assistant's pasted memory reply into entries.
 *
 * Tolerant by design: code fences, markdown headings, category headers, dash /
 * star / bullet / numbered lists, nested evidence lines, soft-wrapped
 * paragraphs, date prefixes and trailing source/completeness lines all work;
 * an unstructured reply falls back to paragraph entries so content is never
 * dropped for imperfect formatting.
 */
export function parseImportedMemories(rawText: string): ParsedImportedMemories {
	const normalizedNewlines = rawText
		.replace(/^\uFEFF/, "")
		.replace(/\r\n?/g, "\n")
		.trim();
	if (!normalizedNewlines) return { entries: [] };
	const body = extractFencedContent(normalizedNewlines);
	const sourceStripped = stripSourceContinuation(body.split("\n"));
	const lines = sourceStripped.lines;

	let currentSection: string | undefined;
	let paragraph: string[] = [];
	let lastWasBullet = false;
	const entries: ImportedMemoryEntry[] = [];
	const pushEntry = (text: string): void => {
		const cleaned = text.replace(/[ \t]+/g, " ").trim();
		if (!cleaned) return;
		entries.push({ text: cleaned, ...(currentSection ? { section: currentSection } : {}) });
	};
	const flushParagraph = (): void => {
		if (paragraph.length === 0) return;
		const joined = joinSoftLines(paragraph);
		paragraph = [];
		pushEntry(joined);
	};
	const appendToLastEntry = (text: string): void => {
		const cleaned = text.replace(/\s+/g, " ").trim();
		if (!cleaned) return;
		const last = entries.at(-1);
		if (!last) {
			if (currentSection) pushEntry(cleaned);
			return;
		}
		last.text = `${last.text} ${cleaned}`.replace(/\s+/g, " ").trim();
	};

	// Base bullet indentation: bullets at this indent start entries; deeper
	// bullets are evidence/continuations of the previous entry.
	let baseIndent: number | null = null;
	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		if (trimmed.startsWith("#") || /^\*\*[^*]+\*\*/.test(trimmed)) continue;
		if (COMPLETION_LINE_RE.test(trimmed) || SOURCE_LINE_RE.test(trimmed)) continue;
		if (parseCategoryHeader(line)) continue;
		const bullet = BULLET_RE.exec(line);
		if (!bullet) continue;
		const width = indentWidth(bullet[1]!);
		if (baseIndent === null || width < baseIndent) baseIndent = width;
	}
	const topIndent = baseIndent ?? 0;

	for (const rawLine of lines) {
		const line = rawLine.replace(/\s+$/, "");
		const trimmed = line.trim();
		if (!trimmed) {
			flushParagraph();
			lastWasBullet = false;
			continue;
		}
		if (COMPLETION_LINE_RE.test(trimmed)) {
			flushParagraph();
			lastWasBullet = false;
			continue;
		}
		if (trimmed === "---" || trimmed === "***" || trimmed === "___") {
			flushParagraph();
			lastWasBullet = false;
			continue;
		}
		// Markdown heading.
		const hashHeading = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(trimmed);
		if (hashHeading) {
			flushParagraph();
			lastWasBullet = false;
			const label = cleanLabel(hashHeading[1]!);
			if (!label || GENERIC_HEADINGS_RE.test(label)) continue;
			currentSection = resolveKnownSection(label) ?? label.slice(0, 80);
			continue;
		}
		// Bold-only line (`**Instructions**`) acting as a section header.
		const boldHeading = /^(?:\*\*|__)([^*_]{1,80}?)(?:\*\*|__)\s*[:：]?\s*(.*)$/.exec(trimmed);
		if (boldHeading) {
			flushParagraph();
			lastWasBullet = false;
			const label = cleanLabel(boldHeading[1]!);
			const remainder = (boldHeading[2] ?? "").trim();
			if (label && !GENERIC_HEADINGS_RE.test(label)) {
				currentSection = resolveKnownSection(label) ?? label;
				if (remainder && !isPromptCategoryDescription(currentSection, remainder)) {
					paragraph.push(remainder);
					flushParagraph();
				}
			}
			continue;
		}
		const categoryHeader = parseCategoryHeader(trimmed);
		if (categoryHeader) {
			flushParagraph();
			lastWasBullet = false;
			currentSection = categoryHeader.section;
			if (
				categoryHeader.remainder &&
				!isPromptCategoryDescription(categoryHeader.section, categoryHeader.remainder)
			) {
				paragraph.push(categoryHeader.remainder);
				flushParagraph();
			}
			continue;
		}
		// Grok-style dated entry lines (`[YYYY-MM-DD] - ...`) are entries on
		// their own even without a bullet marker.
		if (DATE_ENTRY_RE.test(trimmed)) {
			flushParagraph();
			pushEntry(trimmed);
			lastWasBullet = false;
			continue;
		}
		const bullet = BULLET_RE.exec(line);
		if (bullet) {
			flushParagraph();
			const indent = indentWidth(bullet[1]!);
			const content = bullet[2]!.trim();
			if (!content) continue;
			if (indent > topIndent && entries.length > 0) appendToLastEntry(content);
			else pushEntry(content);
			lastWasBullet = true;
			continue;
		}
		// Un-bulleted evidence line directly following an entry.
		if (/^(?:证据|evidence|来源|source|日期|date)\s*[:：]/i.test(trimmed) && entries.length > 0) {
			flushParagraph();
			appendToLastEntry(trimmed);
			lastWasBullet = true;
			continue;
		}
		// Lazy/soft-wrapped continuation of a bullet (indented or following the
		// preceding line without a blank line) belongs to that entry rather than
		// becoming a new one; wrapped lines stay attached across the whole
		// continuation until the next block boundary.
		if (paragraph.length === 0 && entries.length > 0 && (lastWasBullet || /^[ \t]+/.test(rawLine))) {
			appendToLastEntry(trimmed);
			lastWasBullet = true;
			continue;
		}
		paragraph.push(trimmed);
		lastWasBullet = false;
	}
	flushParagraph();
	return {
		entries,
		...(sourceStripped.declaredSource ? { declaredSource: sourceStripped.declaredSource } : {}),
	};
}

/** Canonical dedupe key: case/whitespace/punctuation-insensitive and blind to
 *  a leading `[YYYY-MM-DD] -` entry date or an optional `[Section]` prefix. */
export function canonicalImportedMemoryKey(text: string): string {
	let value = text.trim();
	value = value.replace(/^\[(?!\s*(?:\d{4}-\d{2}-\d{2}|unknown)\s*\])([^\]]{1,80})\]\s+/, "");
	value = value.replace(/^\[\s*(?:\d{4}-\d{2}-\d{2}|unknown)\s*\]\s*[-–—:]?\s*/i, "");
	value = value.replace(/^\s*-\s+/, "");
	return value
		.toLowerCase()
		.replace(/\s+/g, " ")
		.replace(/[.!?。…]+$/u, "")
		.trim();
}

function stripStoredSectionPrefix(text: string): string {
	// Only strip a section marker when it is not itself a date prefix.
	const match = /^\[(?!\s*(?:\d{4}-\d{2}-\d{2}|unknown)\s*\])([^\]]{1,80})\]\s+(.*)$/i.exec(text);
	return match ? match[2]! : text;
}

function storedImportedBulletKey(line: string): string | null {
	const trimmed = line.trim();
	if (!trimmed.startsWith("- ")) return null;
	const content = stripStoredSectionPrefix(trimmed.slice(2).trim());
	const key = canonicalImportedMemoryKey(content);
	return key || null;
}

function globalLearnedBulletKey(line: string): string | null {
	const trimmed = line.trim();
	if (!trimmed.startsWith("- ")) return null;
	let content = trimmed.slice(2).trim();
	for (;;) {
		const stripped = content.replace(/\s*_\([^)]*\)_\s*$/, "");
		if (stripped === content) break;
		content = stripped;
	}
	const key = canonicalImportedMemoryKey(content);
	return key || null;
}

/** Split an overlong entry at sentence/whitespace boundaries so normalization
 *  never silently drops the tail. */
function splitLongEntry(text: string, maxChars: number): string[] {
	const chunks: string[] = [];
	let rest = text.trim();
	while (rest.length > maxChars) {
		const window = rest.slice(0, maxChars);
		let cut = -1;
		for (const sep of ["\n", "。", "！", "？", "；", ". ", "! ", "? ", "; ", "，", ", "]) {
			const idx = window.lastIndexOf(sep);
			if (idx > maxChars * 0.4) {
				const candidate = idx + sep.trimEnd().length;
				if (candidate > cut) cut = candidate;
			}
		}
		if (cut <= 0) {
			const space = window.lastIndexOf(" ");
			cut = space > maxChars * 0.4 ? space : maxChars;
		}
		const chunk = rest.slice(0, cut).trim();
		if (chunk) chunks.push(chunk);
		rest = rest.slice(cut).trim();
	}
	if (rest) chunks.push(rest);
	return chunks;
}

export function formatImportedSectionHeading(source: string, date: string): string {
	return `## ${source} · ${date}`;
}

export function formatStoredImportedEntry(entry: ImportedMemoryEntry): string {
	const section = entry.section?.trim();
	return `- ${section ? `[${section}] ` : ""}${entry.text.trim()}`;
}

/** Append new bullets under their `## <Source> · <date>` section, reusing an
 *  existing same-day section and preserving every other byte of the file. */
export function mergeImportedMemoriesText(
	existing: string,
	sectionHeading: string,
	bullets: readonly string[],
): string {
	const existingTrim = existing.replace(/\r\n?/g, "\n").trimEnd();
	if (!existingTrim) {
		return `# Imported memories\n\n${sectionHeading}\n\n${bullets.join("\n")}\n`;
	}
	const lines = existingTrim.split("\n");
	const heading = sectionHeading.trim();
	const headingIndex = lines.findIndex(line => line.trim() === heading);
	if (headingIndex >= 0) {
		let nextHeading = lines.findIndex((line, idx) => idx > headingIndex && /^##\s+/.test(line.trim()));
		if (nextHeading < 0) nextHeading = lines.length;
		const before = lines.slice(0, nextHeading);
		while (before.length > headingIndex + 1 && before.at(-1)!.trim() === "") before.pop();
		const after = lines.slice(nextHeading);
		const merged = [...before, ...bullets, ...(after.length > 0 ? [""] : []), ...after];
		return `${merged.join("\n")}\n`;
	}
	return `${existingTrim}\n\n${heading}\n\n${bullets.join("\n")}\n`;
}

const importedWriteChains = new Map<string, Promise<unknown>>();

async function appendUnderLock<T>(filePath: string, task: () => Promise<T>): Promise<T> {
	const run = (importedWriteChains.get(filePath) ?? Promise.resolve()).then(task);
	const guarded = run.catch(() => {});
	importedWriteChains.set(filePath, guarded);
	try {
		return await run;
	} finally {
		if (importedWriteChains.get(filePath) === guarded) importedWriteChains.delete(filePath);
	}
}

async function readTextIfPresent(filePath: string): Promise<string> {
	try {
		return await fs.readFile(filePath, "utf8");
	} catch (error) {
		if (isEnoent(error)) return "";
		throw error;
	}
}

export async function importMemoriesFromAssistant(
	agentDir: string,
	input: ImportMemoriesInput,
	deps: ImportMemoriesDeps = {},
): Promise<ImportMemoriesResult> {
	const provider = normalizeMemoryImportProvider(input.provider);
	if (!provider) {
		throw new Error(`Unsupported assistant provider. Choose one of: ${MEMORY_IMPORT_PROVIDERS.join(", ")}.`);
	}
	if (typeof input.text !== "string") throw new Error("Paste the assistant's reply first.");
	const rawText = input.text;
	if (rawText.length > MEMORY_IMPORT_MAX_TEXT_CHARS) {
		throw new Error(
			`The pasted reply is too long (${rawText.length} characters; the limit is ${MEMORY_IMPORT_MAX_TEXT_CHARS}).`,
		);
	}
	if (!rawText.trim()) throw new Error("Paste the assistant's reply first.");

	const parsed = parseImportedMemories(rawText);
	if (parsed.entries.length === 0) throw new Error("No memory entries were found in the pasted text.");

	const normalizedEntries: ImportedMemoryEntry[] = [];
	for (const entry of parsed.entries) {
		for (const chunk of splitLongEntry(entry.text, MEMORY_IMPORT_MAX_ENTRY_CHARS)) {
			const normalizedText = normalizeLearnedText(chunk, MEMORY_IMPORT_MAX_ENTRY_CHARS);
			if (!normalizedText) continue;
			normalizedEntries.push({
				text: normalizedText,
				...(entry.section ? { section: entry.section } : {}),
			});
		}
	}
	if (normalizedEntries.length === 0) throw new Error("No memory entries were found in the pasted text.");
	if (normalizedEntries.length > MEMORY_IMPORT_MAX_ENTRIES) {
		throw new Error(
			`Too many memory entries (${normalizedEntries.length}); the limit is ${MEMORY_IMPORT_MAX_ENTRIES} per import.`,
		);
	}

	const source = MEMORY_IMPORT_PROVIDER_LABELS[provider];
	const now = deps.now?.() ?? new Date();
	const date = now.toISOString().slice(0, 10);
	const sectionHeading = formatImportedSectionHeading(source, date);
	const filePath = importedMemoriesPath(agentDir);
	const write = deps.writeFile ?? ((target: string, content: string) => writeAtomic(target, content));

	return appendUnderLock(filePath, async () => {
		const existing = await readTextIfPresent(filePath);
		const existingKeys = new Set<string>();
		for (const line of existing.split(/\r?\n/)) {
			const key = storedImportedBulletKey(line);
			if (key) existingKeys.add(key);
		}
		// Also avoid duplicating a fact already learned globally via `learn`.
		const globalLearned = await readTextIfPresent(path.join(getGlobalMemoryRoot(agentDir), "learned.md"));
		for (const line of globalLearned.split(/\r?\n/)) {
			const key = globalLearnedBulletKey(line);
			if (key) existingKeys.add(key);
		}

		const bullets: string[] = [];
		let skipped = 0;
		for (const entry of normalizedEntries) {
			const key = canonicalImportedMemoryKey(entry.text);
			if (!key || existingKeys.has(key)) {
				skipped++;
				continue;
			}
			existingKeys.add(key);
			bullets.push(formatStoredImportedEntry(entry));
		}
		const added = bullets.length;
		if (added > 0) {
			const nextText = mergeImportedMemoriesText(existing, sectionHeading, bullets);
			await write(filePath, nextText);
		}
		return {
			provider,
			source,
			added,
			skipped,
			section: `${source} · ${date}`,
			importedAt: now.toISOString(),
			file: `memories/_global/${IMPORTED_MEMORIES_FILE}`,
		};
	});
}

async function writeAtomic(filePath: string, content: string): Promise<void> {
	await fs.mkdir(path.dirname(filePath), { recursive: true });
	await writeFileAtomic(filePath, content, { private: true });
}
