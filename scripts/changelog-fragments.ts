#!/usr/bin/env bun

/**
 * Fragment-per-PR changelog workflow and automatic archive budget enforcement.
 *
 * Parallel PRs add independent files under `changelog.d/*.md` instead of
 * racing on `## [Unreleased]` in `packages/coding-agent/CHANGELOG.musepi.md`.
 * Release finalization consumes and deletes those fragments, moves oldest
 * released sections verbatim into `CHANGELOG.archive.md` when the main file
 * exceeds the 1 MB budget, and regenerates the slim `CHANGELOG.recent.md`
 * bundle shipped in app/npm artifacts.
 *
 * Usage:
 *   bun scripts/changelog-fragments.ts --check     # Validate changelog.d/*.md
 *   bun scripts/changelog-fragments.ts --archive   # Archive excess sections
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { checkChangelogCategories } from "./check-changelog-categories.ts";
import { checkChangelogVoice } from "./check-changelog-voice.ts";
import { isEntryBlock, sectionBlockRanges } from "./render-release-notes.ts";

export const DEFAULT_FRAGMENTS_DIR = "changelog.d";
export const DEFAULT_CHANGELOG_PATH = "packages/coding-agent/CHANGELOG.musepi.md";
export const DEFAULT_ARCHIVE_PATH = "packages/coding-agent/CHANGELOG.archive.md";
export const MAIN_CHANGELOG_BUDGET_BYTES = 1024 * 1024;
export const MIN_RETAINED_RELEASES = 5;

export const CANONICAL_CATEGORIES = ["新功能", "改进", "修复"] as const;
export type ChangelogCategory = (typeof CANONICAL_CATEGORIES)[number];

const CATEGORY_ALIASES: Record<string, ChangelogCategory> = {
	新功能: "新功能",
	added: "新功能",
	feat: "新功能",
	feature: "新功能",
	改进: "改进",
	improved: "改进",
	changed: "改进",
	perf: "改进",
	修复: "修复",
	fixed: "修复",
	fix: "修复",
};

const TOP_BULLET = /^- /;
const BOLD_TITLE = /^\*\*([^*]+)\*\*/;
const EN_CHILD = /^\s+- EN:\s+\S/;
const INDENTED = /^\s+\S/;
const UNRELEASED_HEADING = /^## \[Unreleased\]/;
const ANY_RELEASE_HEADING = /^## \[/;
const RELEASED_HEADING = /^## \[(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\](?:\s*-\s*.*)?$/;
const SECTION_HEADING = /^###\s+(.+?)\s*$/;

export interface FragmentProblem {
	line: number;
	message: string;
}

export interface ParsedFragment {
	category: ChangelogCategory | null;
	entries: string[];
	problems: FragmentProblem[];
}

export interface FragmentFile {
	filename: string;
	path: string;
	content: string;
}

export interface FragmentValidationResult {
	checkedFragments: number;
	checkedEntries: number;
	problems: { file: string; line: number; message: string }[];
}

export interface MergeFragmentsResult {
	content: string;
	addedCount: number;
	skippedDuplicates: number;
}

export interface ArchiveResult {
	mainContent: string;
	archiveContent: string;
	movedVersions: string[];
}

function toLf(text: string): string {
	return text.replace(/\r\n/g, "\n");
}

function normalizeTitleKey(line: string): string {
	const text = line.replace(TOP_BULLET, "").trim();
	const title = (BOLD_TITLE.exec(text)?.[1] ?? text).trim();
	return title
		.replace(/[\s\u3000]+/g, " ")
		.replace(/[：:]$/, "")
		.trim()
		.toLowerCase();
}

export function normalizeCategory(raw: string): ChangelogCategory | null {
	const cleaned = raw
		.replace(/#.*$/, "")
		.trim()
		.replace(/^['"]|['"]$/g, "")
		.toLowerCase();
	return CATEGORY_ALIASES[cleaned] ?? CATEGORY_ALIASES[raw.replace(/#.*$/, "").trim()] ?? null;
}

export function parseFragment(_filename: string, rawContent: string): ParsedFragment {
	const content = toLf(rawContent);
	const lines = content.split("\n");
	const problems: FragmentProblem[] = [];

	if (lines[0]?.trim() !== "---") {
		problems.push({ line: 1, message: "missing YAML frontmatter opening `---`" });
		return { category: null, entries: [], problems };
	}

	const endIdx = lines.slice(1).findIndex(line => line.trim() === "---");
	if (endIdx < 0) {
		problems.push({ line: 1, message: "unclosed YAML frontmatter (missing closing `---`)" });
		return { category: null, entries: [], problems };
	}

	const fmEndLine = endIdx + 1; // 0-based index of closing `---`
	let category: ChangelogCategory | null = null;
	let sawCategory = false;

	for (let i = 1; i < fmEndLine; i++) {
		const line = lines[i] ?? "";
		const trimmed = line.trim();
		if (trimmed === "" || trimmed.startsWith("#")) continue;
		const match = /^category\s*:\s*(.*)$/i.exec(trimmed);
		if (!match) continue;
		sawCategory = true;
		const value = (match[1] ?? "").trim();
		const normalized = normalizeCategory(value);
		if (!normalized) {
			problems.push({
				line: i + 1,
				message: `invalid category "${value}" — expected 新功能 | 改进 | 修复`,
			});
		} else {
			category = normalized;
		}
	}

	if (!sawCategory) {
		problems.push({ line: 2, message: "frontmatter missing required `category` field (新功能 | 改进 | 修复)" });
	}

	const bodyStartLine = fmEndLine + 2; // 1-based line number of first line after `---`
	const bodyLines = lines.slice(fmEndLine + 1);
	const bodyText = bodyLines.join("\n");
	const entries: string[] = [];

	for (const block of sectionBlockRanges(bodyText)) {
		const blockLine = bodyStartLine + block.line - 1;
		const head = block.lines[0] ?? "";
		if (!isEntryBlock(head)) {
			problems.push({
				line: blockLine,
				message: "fragment entries must start with `- ` (orphan text or heading found)",
			});
			continue;
		}

		// Split adjacent top-level bullets inside one block without blank lines.
		const subEntries: { offset: number; lines: string[] }[] = [];
		for (const [offset, line] of block.lines.entries()) {
			if (TOP_BULLET.test(line)) {
				subEntries.push({ offset, lines: [line] });
			} else {
				subEntries.at(-1)?.lines.push(line);
			}
		}

		for (const sub of subEntries) {
			const entryLine = blockLine + sub.offset;
			const first = sub.lines[0] ?? "";
			const afterBullet = first.slice(2).trim();
			if (!BOLD_TITLE.test(afterBullet)) {
				problems.push({
					line: entryLine,
					message: "entry must start with a bold title (`- **标题**：说明`)",
				});
			}

			let enCount = 0;
			for (let j = 1; j < sub.lines.length; j++) {
				const child = sub.lines[j] ?? "";
				if (!INDENTED.test(child)) {
					problems.push({
						line: entryLine + j,
						message: "orphan line inside entry — continuation lines and `- EN:` must be indented",
					});
					continue;
				}
				if (EN_CHILD.test(child)) {
					enCount++;
					if (enCount > 1) {
						problems.push({
							line: entryLine + j,
							message: "entry has more than one `- EN:` translation child",
						});
					}
				}
			}

			if (enCount === 0) {
				problems.push({
					line: entryLine,
					message: "entry is missing its indented `  - EN: ...` translation line",
				});
			}

			entries.push(sub.lines.join("\n"));
		}
	}

	if (entries.length === 0 && problems.length === 0) {
		problems.push({ line: bodyStartLine, message: "fragment contains no changelog entries" });
	}

	return { category, entries, problems };
}

function splitUnreleasedBuckets(changelog: string): {
	before: string;
	after: string;
	buckets: Record<ChangelogCategory, string[]>;
} {
	const lines = changelog.split("\n");
	const startIdx = lines.findIndex(line => UNRELEASED_HEADING.test(line));
	const buckets: Record<ChangelogCategory, string[]> = { 新功能: [], 改进: [], 修复: [] };

	if (startIdx < 0) {
		const firstRelease = lines.findIndex(line => ANY_RELEASE_HEADING.test(line));
		if (firstRelease < 0) {
			return { before: `${changelog.trimEnd()}\n\n`, after: "", buckets };
		}
		return {
			before: `${lines.slice(0, firstRelease).join("\n").trimEnd()}\n\n`,
			after: lines.slice(firstRelease).join("\n"),
			buckets,
		};
	}

	const rest = lines.slice(startIdx + 1);
	const relEnd = rest.findIndex(line => ANY_RELEASE_HEADING.test(line));
	const unreleasedBodyLines = relEnd < 0 ? rest : rest.slice(0, relEnd);
	const after = relEnd < 0 ? "" : rest.slice(relEnd).join("\n");
	const before = `${lines.slice(0, startIdx).join("\n").trimEnd()}\n\n`;

	let currentCat: ChangelogCategory | null = null;
	for (const block of sectionBlockRanges(unreleasedBodyLines.join("\n"))) {
		const head = block.lines[0] ?? "";
		const headingMatch = SECTION_HEADING.exec(head);
		if (headingMatch) {
			currentCat = normalizeCategory(headingMatch[1] ?? "");
			continue;
		}
		if (!currentCat || !isEntryBlock(head)) continue;
		const subEntries = block.lines.join("\n").split(/\n(?=- )/);
		for (const entry of subEntries) {
			if (entry.trim()) buckets[currentCat].push(entry.trimEnd());
		}
	}

	return { before, after, buckets };
}

function renderUnreleasedSection(buckets: Record<ChangelogCategory, string[]>): string {
	const parts: string[] = ["## [Unreleased]"];
	for (const category of CANONICAL_CATEGORIES) {
		const list = buckets[category];
		if (list.length === 0) continue;
		parts.push(`### ${category}\n\n${list.join("\n\n")}`);
	}
	return parts.join("\n\n");
}

export function mergeFragmentsIntoChangelog(
	rawChangelog: string,
	fragments: readonly { filename: string; category: ChangelogCategory; entries: readonly string[] }[],
): MergeFragmentsResult {
	const changelog = toLf(rawChangelog);
	const { before, after, buckets } = splitUnreleasedBuckets(changelog);
	const seen = new Set<string>();
	for (const category of CANONICAL_CATEGORIES) {
		for (const entry of buckets[category]) {
			const firstLine = entry.split("\n")[0] ?? "";
			const key = normalizeTitleKey(firstLine);
			if (key) seen.add(key);
		}
	}

	let addedCount = 0;
	let skippedDuplicates = 0;

	const sorted = [...fragments].sort((a, b) => a.filename.localeCompare(b.filename));
	for (const fragment of sorted) {
		for (const entry of fragment.entries) {
			const firstLine = entry.split("\n")[0] ?? "";
			const key = normalizeTitleKey(firstLine);
			if (key && seen.has(key)) {
				skippedDuplicates++;
				continue;
			}
			if (key) seen.add(key);
			buckets[fragment.category].push(entry.trimEnd());
			addedCount++;
		}
	}

	const unreleased = renderUnreleasedSection(buckets);
	const content = after ? `${before}${unreleased}\n\n${after}` : `${before}${unreleased}\n`;
	return { content, addedCount, skippedDuplicates };
}

export function validateFragmentsAndChangelog(
	rawChangelog: string,
	fragments: readonly { filename: string; content: string }[],
): FragmentValidationResult {
	const changelog = toLf(rawChangelog);
	const problems: { file: string; line: number; message: string }[] = [];
	const parsedValid: { filename: string; category: ChangelogCategory; entries: string[] }[] = [];
	let checkedEntries = 0;

	const { buckets } = splitUnreleasedBuckets(changelog);
	const seenTitles = new Map<string, string>();
	for (const category of CANONICAL_CATEGORIES) {
		for (const entry of buckets[category]) {
			const key = normalizeTitleKey(entry.split("\n")[0] ?? "");
			if (key && !seenTitles.has(key)) seenTitles.set(key, `${DEFAULT_CHANGELOG_PATH} [Unreleased]`);
		}
	}

	const sorted = [...fragments].sort((a, b) => a.filename.localeCompare(b.filename));
	for (const fragment of sorted) {
		const parsed = parseFragment(fragment.filename, fragment.content);
		for (const p of parsed.problems) {
			problems.push({ file: fragment.filename, line: p.line, message: p.message });
		}
		if (parsed.category && parsed.entries.length > 0 && parsed.problems.length === 0) {
			for (const entry of parsed.entries) {
				checkedEntries++;
				const key = normalizeTitleKey(entry.split("\n")[0] ?? "");
				if (key) {
					const existingOwner = seenTitles.get(key);
					if (existingOwner) {
						problems.push({
							file: fragment.filename,
							line: 1,
							message: `duplicate entry title already declared in ${existingOwner}`,
						});
					} else {
						seenTitles.set(key, fragment.filename);
					}
				}
			}
			parsedValid.push({ filename: fragment.filename, category: parsed.category, entries: parsed.entries });
		}
	}

	if (parsedValid.length > 0) {
		const merged = mergeFragmentsIntoChangelog(changelog, parsedValid);
		const catResult = checkChangelogCategories(merged.content);
		for (const p of catResult.problems) {
			// Skip duplicates already attributed to specific fragment files above.
			if (p.message.startsWith("duplicate entry title") && problems.some(x => x.message.startsWith("duplicate"))) {
				continue;
			}
			problems.push({ file: DEFAULT_CHANGELOG_PATH, line: p.line, message: p.message });
		}

		const voiceResult = checkChangelogVoice(merged.content);
		for (const p of voiceResult.problems) {
			const owner =
				sorted.find(f => f.content.includes(p.title.slice(0, Math.min(20, p.title.length))))?.filename ??
				DEFAULT_CHANGELOG_PATH;
			problems.push({ file: owner, line: p.line, message: `[${p.label}] ${p.title}` });
		}
	}

	return {
		checkedFragments: fragments.length,
		checkedEntries,
		problems,
	};
}

interface RawReleaseBlock {
	version: string;
	raw: string;
}

function splitMainChangelogSections(rawMain: string): { prefix: string; sections: RawReleaseBlock[] } {
	const main = toLf(rawMain);
	const lines = main.split("\n");
	const releaseStarts: { index: number; version: string }[] = [];

	for (let i = 0; i < lines.length; i++) {
		const match = RELEASED_HEADING.exec(lines[i] ?? "");
		if (match) releaseStarts.push({ index: i, version: match[1]! });
	}

	if (releaseStarts.length === 0) {
		return { prefix: main, sections: [] };
	}

	const prefix = `${lines.slice(0, releaseStarts[0]!.index).join("\n").trimEnd()}\n\n`;
	const sections: RawReleaseBlock[] = [];
	for (let i = 0; i < releaseStarts.length; i++) {
		const start = releaseStarts[i]!.index;
		const end = i + 1 < releaseStarts.length ? releaseStarts[i + 1]!.index : lines.length;
		const raw = lines.slice(start, end).join("\n").trimEnd();
		sections.push({ version: releaseStarts[i]!.version, raw });
	}
	return { prefix, sections };
}

function assembleMain(prefix: string, sections: readonly RawReleaseBlock[]): string {
	if (sections.length === 0) return `${prefix.trimEnd()}\n`;
	return `${prefix}${sections.map(s => s.raw).join("\n\n")}\n`;
}

function updateArchiveHeaderVersion(archiveHeader: string, newestArchivedVersion: string): string {
	let updated = archiveHeader;
	updated = updated.replace(/（[^）]*及更早）/u, `（${newestArchivedVersion} 及更早）`);
	updated = updated.replace(/\([^)]*\band older\)/i, `(${newestArchivedVersion} and older)`);
	return updated;
}

export function archiveExcessChangelogSections(
	rawMain: string,
	rawArchive: string,
	options?: { maxBytes?: number; minRetainedReleases?: number },
): ArchiveResult {
	const maxBytes = options?.maxBytes ?? MAIN_CHANGELOG_BUDGET_BYTES;
	const minRetained = options?.minRetainedReleases ?? MIN_RETAINED_RELEASES;
	const { prefix, sections } = splitMainChangelogSections(rawMain);
	const remaining = [...sections];
	const moved: RawReleaseBlock[] = [];

	while (remaining.length > minRetained && Buffer.byteLength(assembleMain(prefix, remaining), "utf8") > maxBytes) {
		const oldest = remaining.pop()!;
		moved.unshift(oldest);
	}

	if (moved.length === 0) {
		return {
			mainContent: toLf(rawMain),
			archiveContent: toLf(rawArchive),
			movedVersions: [],
		};
	}

	const archive = toLf(rawArchive);
	const firstHeadingIdx = archive.search(/^## \[/m);
	const rawMovedText = moved.map(s => s.raw).join("\n\n");
	const newestMoved = moved[0]!.version;

	let archiveContent: string;
	if (firstHeadingIdx < 0) {
		const header = updateArchiveHeaderVersion(archive.trimEnd(), newestMoved);
		archiveContent = `${header}\n\n${rawMovedText}\n`;
	} else {
		const header = updateArchiveHeaderVersion(archive.slice(0, firstHeadingIdx).trimEnd(), newestMoved);
		const body = archive.slice(firstHeadingIdx).trimEnd();
		archiveContent = `${header}\n\n${rawMovedText}\n\n${body}\n`;
	}

	return {
		mainContent: assembleMain(prefix, remaining),
		archiveContent,
		movedVersions: moved.map(s => s.version),
	};
}

export function loadFragmentFiles(dir: string = DEFAULT_FRAGMENTS_DIR): FragmentFile[] {
	if (!fs.existsSync(dir)) return [];
	const entries = fs.readdirSync(dir, { withFileTypes: true });
	return entries
		.filter(e => e.isFile() && e.name.endsWith(".md") && e.name.toLowerCase() !== "readme.md")
		.sort((a, b) => a.name.localeCompare(b.name))
		.map(e => {
			const filePath = path.join(dir, e.name);
			return {
				filename: e.name,
				path: filePath,
				content: fs.readFileSync(filePath, "utf8"),
			};
		});
}

export async function consumeFragmentsForRelease(options?: {
	fragmentsDir?: string;
	changelogPath?: string;
}): Promise<{ consumedFiles: string[]; addedCount: number; skippedDuplicates: number }> {
	const fragmentsDir = options?.fragmentsDir ?? DEFAULT_FRAGMENTS_DIR;
	const changelogPath = options?.changelogPath ?? DEFAULT_CHANGELOG_PATH;
	const files = loadFragmentFiles(fragmentsDir);
	if (files.length === 0) {
		return { consumedFiles: [], addedCount: 0, skippedDuplicates: 0 };
	}

	const changelog = await Bun.file(changelogPath).text();
	const validation = validateFragmentsAndChangelog(
		changelog,
		files.map(f => ({ filename: f.filename, content: f.content })),
	);
	if (validation.problems.length > 0) {
		const details = validation.problems.map(p => `  ${p.file}:${p.line}  ${p.message}`).join("\n");
		throw new Error(`Invalid changelog fragments:\n${details}`);
	}

	const parsed = files.map(f => {
		const p = parseFragment(f.filename, f.content);
		return { filename: f.filename, category: p.category!, entries: p.entries };
	});
	const merged = mergeFragmentsIntoChangelog(changelog, parsed);
	await Bun.write(changelogPath, merged.content);

	for (const file of files) {
		fs.unlinkSync(file.path);
	}

	return {
		consumedFiles: files.map(f => f.filename),
		addedCount: merged.addedCount,
		skippedDuplicates: merged.skippedDuplicates,
	};
}

export async function enforceChangelogArchiveBudget(options?: {
	changelogPath?: string;
	archivePath?: string;
	maxBytes?: number;
	minRetainedReleases?: number;
}): Promise<{ movedVersions: string[]; mainBytes: number; archiveBytes: number }> {
	const changelogPath = options?.changelogPath ?? DEFAULT_CHANGELOG_PATH;
	const archivePath = options?.archivePath ?? DEFAULT_ARCHIVE_PATH;
	const mainRaw = await Bun.file(changelogPath).text();
	const archiveRaw = await Bun.file(archivePath)
		.text()
		.catch(() => "# MusePi 更新日志归档\n");
	const result = archiveExcessChangelogSections(mainRaw, archiveRaw, {
		maxBytes: options?.maxBytes,
		minRetainedReleases: options?.minRetainedReleases,
	});
	if (result.movedVersions.length > 0) {
		await Bun.write(changelogPath, result.mainContent);
		await Bun.write(archivePath, result.archiveContent);
	}
	return {
		movedVersions: result.movedVersions,
		mainBytes: Buffer.byteLength(result.mainContent, "utf8"),
		archiveBytes: Buffer.byteLength(result.archiveContent, "utf8"),
	};
}

async function main(): Promise<number> {
	const args = process.argv.slice(2);
	const doCheck = args.includes("--check");
	const doArchive = args.includes("--archive");

	if (!doCheck && !doArchive) {
		console.log(
			[
				"Usage: bun scripts/changelog-fragments.ts [--check] [--archive]",
				"  --check    Validate changelog.d/*.md fragments against CHANGELOG.musepi.md",
				"  --archive  Move oldest released sections to CHANGELOG.archive.md when main exceeds 1 MB",
			].join("\n"),
		);
		return 1;
	}

	if (doCheck) {
		const files = loadFragmentFiles(DEFAULT_FRAGMENTS_DIR);
		if (files.length === 0) {
			console.log("check-changelog-fragments: OK — no pending fragments in changelog.d/.");
		} else {
			const changelog = await Bun.file(DEFAULT_CHANGELOG_PATH).text();
			const result = validateFragmentsAndChangelog(
				changelog,
				files.map(f => ({ filename: f.filename, content: f.content })),
			);
			if (result.problems.length > 0) {
				console.error(`check-changelog-fragments: ${result.problems.length} problem(s)`);
				for (const p of result.problems) {
					console.error(`  ${p.file}:${p.line}  ${p.message}`);
				}
				return 1;
			}
			console.log(
				`check-changelog-fragments: OK — ${result.checkedFragments} fragment(s), ${result.checkedEntries} entr${result.checkedEntries === 1 ? "y" : "ies"} valid.`,
			);
		}
	}

	if (doArchive) {
		const result = await enforceChangelogArchiveBudget();
		const mainKb = Math.round(result.mainBytes / 1024);
		const archiveKb = Math.round(result.archiveBytes / 1024);
		if (result.movedVersions.length === 0) {
			console.log(`changelog-archive: OK — main is ${mainKb} KB (within budget); nothing moved.`);
		} else {
			console.log(
				`changelog-archive: moved ${result.movedVersions.join(", ")} -> CHANGELOG.archive.md ` +
					`(main: ${mainKb} KB, archive: ${archiveKb} KB)`,
			);
		}
	}

	return 0;
}

if (import.meta.main) {
	process.exit(await main());
}
