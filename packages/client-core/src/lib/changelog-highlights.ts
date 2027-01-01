/**
 * Changelog highlights — client-side structured parsing of the startup
 * changelog markdown (what's-new panel).
 *
 * The daemon keeps serving a plain markdown string (zero wire changes); this
 * parser slices it into per-version `## [x.y.z] - date` sections and extracts
 * up to three bold "highlights" per version plus per-kind entry counts.
 * Pure line-level state machine: no regex segmentation, no side effects, no
 * React; the only dependency is the release-note i18n projection.
 */
import { localizeReleaseHeading, releaseHeadingAliases } from "@musepi/client-locale/release-notes";

/** Highlight kinds. The four categorized sections map to their heading; a
 *  bullet that sits directly under the version heading (this changelog's
 *  usual shape) is a `note` — it is a user-visible change but not one the
 *  author filed under a category. */
export type ChangelogHighlightKind = "added" | "fixed" | "changed" | "removed" | "note";

export interface ChangelogHighlight {
	kind: ChangelogHighlightKind;
	/** The bullet's bold span (`- **title**：…` → the span text). */
	title: string;
	/** First sentence of the bullet's Chinese main line after the bold span.
	 *  The indented `- EN:` child line NEVER leaks in here; display-side
	 *  truncation (≤2 lines) is the caller's job (CSS line clamp). */
	description: string;
}

export interface ChangelogVersionCounts {
	added: number;
	fixed: number;
	changed: number;
	removed: number;
}

export type ChangelogSurface = "desktop" | "web" | "mobile" | "harmony" | "tui" | "all";
export type ChangelogEntrySurface = Exclude<ChangelogSurface, "all"> | "shared";

/** Detect the active client surface so release notes prioritize relevant items. */
export function detectChangelogSurface(): Exclude<ChangelogSurface, "all"> {
	if (typeof window === "undefined") return "desktop";
	const win = window as {
		harmonyNative?: unknown;
		Capacitor?: { isNativePlatform?: () => boolean };
		electronAPI?: unknown;
		musepiElectron?: unknown;
		omp?: unknown;
	};
	if (win.harmonyNative) return "harmony";
	if (win.Capacitor?.isNativePlatform?.() === true) return "mobile";
	if (win.electronAPI || win.musepiElectron || win.omp) return "desktop";
	const platform = document.documentElement?.dataset?.platform;
	if (platform === "win32" || platform === "darwin" || platform === "linux") return "desktop";
	return "web";
}

export interface ChangelogVersion {
	version: string;
	/** Date from the `## [x.y.z] - date` heading ("" when it carries none). */
	date: string;
	highlights: ChangelogHighlight[];
	/** Per-category subtotals; all zero for a flat section. */
	counts: ChangelogVersionCounts;
	/** Every top-level bullet in the section, categorized or flat — the
	 *  number the panel's count badges show. */
	count: number;
	/** Bullets in this version that belong exclusively to other surfaces. */
	otherSurfaceCount?: number;
	/** Raw markdown of this section (heading included) — the full-log
	 *  fallback and the per-version expandable rows render this verbatim. */
	markdown: string;
}

export interface ParseChangelogOptions {
	surface?: ChangelogSurface;
}

const SURFACE_TAGS: ReadonlyArray<readonly [RegExp, Exclude<ChangelogSurface, "all"> | "shared"]> = [
	[/^\[(?:桌面端|desktop)\]/i, "desktop"],
	[/^\[(?:鸿蒙|harmonyos|harmony)\]/i, "harmony"],
	[/^\[(?:移动端|mobile|android|ios)\]/i, "mobile"],
	[/^\[(?:终端|tui|cli)\]/i, "tui"],
	[/^\[(?:网页端|web)\]/i, "web"],
	[/^\[(?:引擎|engine)\]/i, "shared"],
];

/** Classify a changelog bullet's leading `[平台]` tag (`shared` when untagged or `[引擎]`). */
export function classifyChangelogEntrySurface(lineOrTitle: string): ChangelogEntrySurface {
	const cleaned = lineOrTitle
		.trim()
		.replace(/^-\s+/, "")
		.replace(/^\*\*\s*/, "")
		.trim();
	for (const [pattern, surface] of SURFACE_TAGS) {
		if (pattern.test(cleaned)) return surface;
	}
	return "shared";
}

function entryMatchesSurface(line: string, surface: ChangelogSurface): boolean {
	if (surface === "all") return true;
	const entrySurface = classifyChangelogEntrySurface(line);
	return entrySurface === "shared" || entrySurface === surface;
}

/**
 * Filter changelog markdown down to entries relevant to `surface` (`shared`
 * plus exact surface matches), pruning category subheadings that become empty
 * while preserving version headings.
 */
export function filterChangelogMarkdownForSurface(
	markdown: string,
	surface: ChangelogSurface,
): { markdown: string; matchedCount: number; otherCount: number } {
	if (markdown.trim() === "") return { markdown, matchedCount: 0, otherCount: 0 };
	const lines = markdown.split(/\r?\n/);
	let matchedCount = 0;
	let otherCount = 0;
	if (surface === "all") {
		for (const line of lines) {
			if (line.startsWith("- ")) matchedCount += 1;
		}
		return { markdown, matchedCount, otherCount: 0 };
	}

	const out: string[] = [];
	let pendingHeading: string | null = null;
	let inVersion = false;
	let keepingEntry = true;

	const flushPendingHeading = (): void => {
		if (pendingHeading !== null) {
			out.push(pendingHeading);
			pendingHeading = null;
		}
	};

	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i] ?? "";
		if (/^##\s+\[/.test(line)) {
			pendingHeading = null;
			inVersion = true;
			keepingEntry = true;
			out.push(line);
			continue;
		}
		if (!inVersion) {
			out.push(line);
			continue;
		}
		if (/^###\s+/.test(line)) {
			pendingHeading = line;
			keepingEntry = true;
			continue;
		}
		if (line.startsWith("- ")) {
			if (entryMatchesSurface(line, surface)) {
				flushPendingHeading();
				keepingEntry = true;
				matchedCount += 1;
				out.push(line);
			} else {
				keepingEntry = false;
				otherCount += 1;
			}
			continue;
		}
		if (line.trim() === "") {
			if (pendingHeading === null && keepingEntry) out.push(line);
			continue;
		}
		if (keepingEntry) {
			flushPendingHeading();
			out.push(line);
		}
	}

	return {
		markdown: out
			.join("\n")
			.replace(/\n{3,}/g, "\n\n")
			.replace(/^\n+|\n+$/g, ""),
		matchedCount,
		otherCount,
	};
}

const HIGHLIGHT_KIND_PRIORITY: Record<ChangelogHighlightKind, number> = {
	added: 0,
	changed: 1,
	fixed: 2,
	note: 3,
	removed: 4,
};

/** Highlights kept per version (the what's-new card shows ≤3). */
export const HIGHLIGHTS_PER_VERSION = 3;

/** A category heading never yields the neutral `note` kind. */
type ChangelogCategory = Exclude<ChangelogHighlightKind, "note">;

/** Chinese headings are the canonical release-note structure; the English
 *  names keep released sections and older checkouts readable. The canonical
 *  and en-US headings come from the release domain so parsing and display
 *  cannot drift; the bare English aliases are historical section names. */
const KIND_BY_HEADING = new Map<string, ChangelogCategory>([
	["added", "added"],
	["fixed", "fixed"],
	["changed", "changed"],
	["removed", "removed"],
]);
for (const [heading, kind] of releaseHeadingAliases()) KIND_BY_HEADING.set(heading, kind);

/** First sentence: up to and including the first CJK sentence terminator.
 *  Text without any terminator is kept whole (single-sentence bullets). */
function firstSentence(text: string): string {
	const match = text.match(/^[^。！？]*[。！？]/);
	return match ? match[0] : text;
}

/** Split a bullet's main line into bold title + description, or null when
 *  the line carries no leading bold span (never a highlight candidate). */
function extractHighlight(line: string): { title: string; description: string } | null {
	if (!line.startsWith("**")) return null;
	const end = line.indexOf("**", 2);
	if (end < 0) {
		// Unterminated bold span: everything after the opener is the title.
		return { title: line.slice(2).trim(), description: "" };
	}
	const title = line.slice(2, end).trim();
	if (title === "") return null;
	const rest = line
		.slice(end + 2)
		.replace(/^[:：]\s*/, "")
		.trim();
	return { title, description: firstSentence(rest) };
}

/**
 * Reduce the changelog to the active locale's half.
 *
 * Entries are a Chinese bullet followed by an indented `  - EN:` line. A
 * Chinese UI must not see the EN child, and an English UI should read the EN
 * body rather than the Chinese one. For English the EN line is promoted to
 * the bullet and keeps the bold title (feature names are often proper nouns);
 * an entry without an EN child keeps its Chinese line so an older release
 * never loses rows. English also projects the canonical Chinese category
 * headings (`### 新功能/改进/修复`) to their English names. Runs BEFORE
 * `parseChangelogHighlights`, so highlight cards and the full-log markdown
 * share one projection.
 */
export function localizeChangelogMarkdown(markdown: string, locale: string): string {
	const english = !locale.toLowerCase().startsWith("zh");
	const lines = markdown.split(/\r?\n/);
	const out: string[] = [];
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index] ?? "";
		if (/^[ \t]+- EN:/.test(line)) continue;
		const heading = line.match(/^###\s+(.+?)\s*$/);
		if (heading) {
			const translated = localizeReleaseHeading(heading[1], locale);
			if (translated) {
				out.push(`### ${translated}`);
				continue;
			}
		}
		if (english && line.startsWith("- ")) {
			// Multi-line entries put the `- EN:` child after their
			// continuation block — scan forward until the next bullet or heading.
			let j = index + 1;
			let enBody: string | undefined;
			while (j < lines.length && !(lines[j] ?? "").startsWith("- ") && !/^#{1,6}\s/.test(lines[j] ?? "")) {
				const match = (lines[j] ?? "").match(/^[ \t]+- EN:\s?(.*)$/);
				if (match) {
					enBody = match[1]?.trim() ?? "";
					break;
				}
				j += 1;
			}
			if (enBody !== undefined) {
				const title = line.match(/^-\s+(\*\*[^*]+\*\*)/)?.[1];
				out.push(title ? `- ${title}：${enBody}` : `- ${enBody}`);
				index = j;
				continue;
			}
		}
		out.push(line);
	}
	return out
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.replace(/^\n+|\n+$/g, "");
}

/** Parse startup changelog markdown into per-version highlight sections.
 *  `[Unreleased]` sections are skipped; empty input or input without any
 *  version section yields [] (the caller falls back to the raw rendering).
 *  Document order is preserved — the array head is the current version.
 *
 *  Both shapes count: entries filed under the canonical `### 新功能/改进/修复`
 *  headings (or the older `### Added/Fixed/Changed/Removed` names) and the
 *  flat bold-bullet list this repository writes directly under the version
 *  heading. Flat entries get the neutral `note` kind so they still become
 *  highlight cards instead of disappearing. */
export function parseChangelogHighlights(markdown: string, options?: ParseChangelogOptions): ChangelogVersion[] {
	if (markdown.trim() === "") return [];
	const surface = options?.surface ?? "all";
	const filterBySurface = surface !== "all";
	const versions: ChangelogVersion[] = [];
	let current: {
		version: string;
		date: string;
		lines: string[];
		highlights: ChangelogHighlight[];
		candidates: Array<ChangelogHighlight & { index: number }>;
		counts: ChangelogVersionCounts;
		count: number;
		otherSurfaceCount: number;
	} | null = null;
	let kind: ChangelogCategory | null = null;

	const push = (): void => {
		if (!current) return;
		const highlights = filterBySurface
			? [...current.candidates]
					.sort((a, b) => HIGHLIGHT_KIND_PRIORITY[a.kind] - HIGHLIGHT_KIND_PRIORITY[b.kind] || a.index - b.index)
					.slice(0, HIGHLIGHTS_PER_VERSION)
					.map(({ index: _idx, ...item }) => item)
			: current.highlights;
		const versionMarkdown = filterBySurface
			? filterChangelogMarkdownForSurface(current.lines.join("\n").trim(), surface).markdown
			: current.lines.join("\n").trim();
		versions.push({
			version: current.version,
			date: current.date,
			highlights,
			counts: current.counts,
			count: current.count,
			...(filterBySurface ? { otherSurfaceCount: current.otherSurfaceCount } : {}),
			markdown: versionMarkdown,
		});
		current = null;
	};

	// `\r?\n`: a checkout on Windows (or an editor that rewrites the file)
	// leaves a trailing `\r`, and every anchored pattern below would then miss
	// — the whole changelog parses as zero versions and the what's-new panel
	// renders empty.
	for (const line of markdown.split(/\r?\n/)) {
		const heading = line.match(/^##\s+\[([^\]]+)\]\s*(?:-\s*(.*))?$/);
		if (heading) {
			push();
			kind = null;
			const version = heading[1].trim();
			if (version === "" || version.toLowerCase() === "unreleased") continue;
			current = {
				version,
				date: (heading[2] ?? "").trim(),
				lines: [line],
				highlights: [],
				candidates: [],
				counts: { added: 0, fixed: 0, changed: 0, removed: 0 },
				count: 0,
				otherSurfaceCount: 0,
			};
			continue;
		}
		if (!current) continue;
		current.lines.push(line);

		const kindHeading = line.match(/^###\s+(.+?)\s*$/);
		if (kindHeading) {
			kind = KIND_BY_HEADING.get(kindHeading[1].toLowerCase()) ?? null;
			continue;
		}
		// Top-level bullets only — the indented `  - EN:` child lines never
		// match, so they can be neither counted nor highlighted.
		if (!line.startsWith("- ")) continue;
		if (filterBySurface && !entryMatchesSurface(line, surface)) {
			current.otherSurfaceCount += 1;
			continue;
		}
		current.count += 1;
		if (kind) current.counts[kind] += 1;
		const parsed = extractHighlight(line.slice(2));
		if (filterBySurface) {
			if (parsed) {
				current.candidates.push({ kind: kind ?? "note", ...parsed, index: current.candidates.length });
			}
			continue;
		}
		if (current.highlights.length >= HIGHLIGHTS_PER_VERSION) continue;
		if (parsed) current.highlights.push({ kind: kind ?? "note", ...parsed });
	}
	push();
	return versions;
}
