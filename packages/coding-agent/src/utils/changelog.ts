import * as fs from "node:fs";
import * as path from "node:path";
import { getLastChangelogVersionPath, isEnoent, logger } from "@musepi/pi-utils";
import bundledMusepiChangelogPath from "../../CHANGELOG.recent.md" with { type: "file" };
import type { SettingValue } from "../config/settings";

export interface ChangelogEntry {
	major: number;
	minor: number;
	patch: number;
	/** SemVer pre-release label without the leading `-` (e.g. `beta.1`). */
	prerelease?: string;
	content: string;
}

/** Number of changelog releases shown by automatic and default recent views. */
export const RECENT_CHANGELOG_ENTRY_LIMIT = 3;
/** Maximum Markdown source bytes allowed in automatic startup release notes. */
export const STARTUP_CHANGELOG_MAX_BYTES = 64 * 1024;
/** Hint appended when automatic startup release notes are truncated. */
export const STARTUP_CHANGELOG_FULL_HINT = "Use `/changelog full` to view the complete changelog.";

/** Markdown generated from selected changelog entries and whether it hit a size cap. */
export interface RenderedChangelog {
	markdown: string;
	truncated: boolean;
}

/** Automatic startup changelog decision, including whether the marker should advance. */
export interface StartupChangelogSelection {
	markdown: string | undefined;
	persistCurrentVersion: boolean;
	truncated: boolean;
	selectedEntries: number;
	totalUnseenEntries: number;
	latestVersion: string | undefined;
	changeCount: number;
	categoryCounts: Record<string, number>;
}

/**
 * Startup summary order: the canonical Chinese categories first, then the
 * English headings still present in released sections. Anything else is an
 * unknown category and falls into the alphabetical tail.
 */
const CHANGELOG_CATEGORY_ORDER = [
	"新功能",
	"改进",
	"修复",
	"Breaking Changes",
	"Added",
	"Changed",
	"Deprecated",
	"Removed",
	"Fixed",
	"Security",
] as const;

/** English labels for the canonical Chinese category headings. */
const CHANGELOG_CATEGORY_LABELS: Record<string, readonly [one: string, many: string]> = {
	新功能: ["new feature", "new features"],
	改进: ["improvement", "improvements"],
	修复: ["fix", "fixes"],
};

function emptyStartupSelection(persistCurrentVersion: boolean): StartupChangelogSelection {
	return {
		markdown: undefined,
		persistCurrentVersion,
		truncated: false,
		selectedEntries: 0,
		totalUnseenEntries: 0,
		latestVersion: undefined,
		changeCount: 0,
		categoryCounts: {},
	};
}

function summarizeChangelogEntries(entries: readonly ChangelogEntry[]): {
	changeCount: number;
	categoryCounts: Record<string, number>;
} {
	const categoryCounts: Record<string, number> = {};
	let changeCount = 0;

	for (const entry of entries) {
		let category: string | undefined;
		for (const line of entry.content.split("\n")) {
			const heading = line.match(/^###\s+(.+?)\s*$/);
			if (heading) {
				category = heading[1];
				continue;
			}
			if (!category || !/^-\s+\S/.test(line)) continue;
			categoryCounts[category] = (categoryCounts[category] ?? 0) + 1;
			changeCount++;
		}
	}

	return { changeCount, categoryCounts };
}

function categoryLabel(category: string, count: number): string {
	const labels = CHANGELOG_CATEGORY_LABELS[category];
	if (labels) return count === 1 ? labels[0] : labels[1];
	if (category === "Breaking Changes") {
		return count === 1 ? "breaking change" : "breaking changes";
	}
	return category.toLowerCase();
}

/** Format the compact, deterministic startup update notice. */
export function formatStartupChangelogSummary(selection: StartupChangelogSelection): string {
	const latestVersion = selection.latestVersion;
	if (!latestVersion || selection.selectedEntries === 0) {
		return "Updated omp. Use /changelog for recent changes.";
	}

	const releaseCount = selection.selectedEntries;
	const changeCount = selection.changeCount;
	const releaseWord = releaseCount === 1 ? "release" : "releases";
	const changeWord = changeCount === 1 ? "change" : "changes";
	const firstLine =
		releaseCount === 1
			? `Updated to v${latestVersion} · ${changeCount} ${changeWord} in 1 release`
			: `Updated to v${latestVersion} · ${changeCount} ${changeWord} across ${releaseCount} ${releaseWord}`;

	const orderedCategories = [
		...CHANGELOG_CATEGORY_ORDER.filter(category => selection.categoryCounts[category]),
		...Object.keys(selection.categoryCounts)
			.filter(category => !(CHANGELOG_CATEGORY_ORDER as readonly string[]).includes(category))
			.sort(),
	];
	const breakdown = orderedCategories
		.map(
			category =>
				`${selection.categoryCounts[category]} ${categoryLabel(category, selection.categoryCounts[category])}`,
		)
		.join(" · ");
	const omittedReleases = selection.totalUnseenEntries - selection.selectedEntries;
	const detailHint =
		omittedReleases > 0
			? `+${omittedReleases} earlier ${omittedReleases === 1 ? "release" : "releases"} · Use /changelog full for history.`
			: "Use /changelog for details.";

	return breakdown ? `${firstLine}\n${breakdown} · ${detailHint}` : `${firstLine}\n${detailHint}`;
}

/**
 * Parse changelog entries from MusePi's package asset when available, falling
 * back to the copy embedded in compiled binaries.
 *
 * The embedded fallback keeps standalone binaries self-contained without
 * resolving relative to the host project's cwd, which caused issue #1423.
 */
export function resolveBundledChangelogPath(assetPath: string, moduleUrl: string | URL): string | URL {
	if (path.isAbsolute(assetPath) || path.win32.isAbsolute(assetPath)) return assetPath;
	return new URL(assetPath, moduleUrl);
}

export async function parseChangelog(changelogPath: string | undefined): Promise<ChangelogEntry[]> {
	let content: string | undefined;
	if (changelogPath) {
		try {
			content = await Bun.file(changelogPath).text();
		} catch (error) {
			if (!isEnoent(error)) {
				logger.error(`Warning: Could not parse changelog: ${error}`);
			}
		}
	}
	// Compiled binaries can't resolve package assets (import.meta.dir points
	// into bunfs), so the release notes ride an embedded copy.
	content ??= await Bun.file(resolveBundledChangelogPath(bundledMusepiChangelogPath, import.meta.url)).text();

	return parseChangelogContent(content);
}

function parseChangelogContent(content: string): ChangelogEntry[] {
	const lines = content.split("\n");
	const entries: ChangelogEntry[] = [];

	let currentLines: string[] = [];
	let currentVersion: { major: number; minor: number; patch: number; prerelease?: string } | null = null;

	for (const line of lines) {
		if (line.startsWith("## ")) {
			if (currentVersion && currentLines.length > 0) {
				entries.push({
					...currentVersion,
					content: currentLines.join("\n").trim(),
				});
			}

			const versionMatch = line.match(/^##\s+\[?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?\]?/);
			if (versionMatch) {
				currentVersion = {
					major: Number.parseInt(versionMatch[1], 10),
					minor: Number.parseInt(versionMatch[2], 10),
					patch: Number.parseInt(versionMatch[3], 10),
					...(versionMatch[4] ? { prerelease: versionMatch[4] } : {}),
				};
				currentLines = [line];
			} else {
				currentVersion = null;
				currentLines = [];
			}
		} else if (currentVersion) {
			currentLines.push(line);
		}
	}

	if (currentVersion && currentLines.length > 0) {
		entries.push({
			...currentVersion,
			content: currentLines.join("\n").trim(),
		});
	}

	return entries;
}

/** SemVer prerelease ordering: numeric identifiers compare numerically and
 *  sort below alphanumeric ones; a release sorts above its prereleases. */
function comparePrerelease(a: string | undefined, b: string | undefined): number {
	if (a === undefined && b === undefined) return 0;
	if (a === undefined) return 1;
	if (b === undefined) return -1;
	const left = a.split(".");
	const right = b.split(".");
	const length = Math.max(left.length, right.length);
	for (let index = 0; index < length; index += 1) {
		const x = left[index];
		const y = right[index];
		if (x === undefined) return -1;
		if (y === undefined) return 1;
		if (x === y) continue;
		const xNumeric = /^\d+$/.test(x);
		const yNumeric = /^\d+$/.test(y);
		if (xNumeric && yNumeric) return Number(x) - Number(y);
		if (xNumeric) return -1;
		if (yNumeric) return 1;
		return x < y ? -1 : 1;
	}
	return 0;
}

/** Canonical version string for an entry (including a prerelease label). */
export function formatChangelogVersion(
	entry: Pick<ChangelogEntry, "major" | "minor" | "patch" | "prerelease">,
): string {
	return `${entry.major}.${entry.minor}.${entry.patch}${entry.prerelease ? `-${entry.prerelease}` : ""}`;
}

/**
 * Compare changelog entries by their parsed version parts (SemVer order,
 * including prerelease identifiers). Returns -1/0/1.
 */
function compareChangelogEntries(v1: ChangelogEntry, v2: ChangelogEntry): number {
	if (v1.major !== v2.major) return v1.major - v2.major;
	if (v1.minor !== v2.minor) return v1.minor - v2.minor;
	if (v1.patch !== v2.patch) return v1.patch - v2.patch;
	return comparePrerelease(v1.prerelease, v2.prerelease);
}

/**
 * Parse a MusePi changelog marker/package version (including prerelease and
 * build metadata) into comparable parts.
 */
export function parseChangelogVersion(version: string | undefined): ChangelogEntry | undefined {
	const match = version?.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
	if (!match) {
		return undefined;
	}

	return {
		major: Number.parseInt(match[1], 10),
		minor: Number.parseInt(match[2], 10),
		patch: Number.parseInt(match[3], 10),
		...(match[4] ? { prerelease: match[4] } : {}),
		content: "",
	};
}

/**
 * Get entries newer than lastVersion.
 */
export function getNewEntries(entries: ChangelogEntry[], lastVersion: string): ChangelogEntry[] {
	const parsedLastVersion = parseChangelogVersion(lastVersion);
	if (!parsedLastVersion) {
		return [];
	}

	return entries.filter(entry => compareChangelogEntries(entry, parsedLastVersion) > 0);
}

/**
 * Locale for bilingual changelog content. Bilingual entries are written as a
 * Chinese line followed by an indented `  - EN: English` sub-line (see
 * CHANGELOG.musepi.md). Rendering picks one language per entry:
 *
 * - `"zh-CN"` (default): keep the Chinese line, drop the `- EN:` sub-line.
 * - `"en-US"`: swap the Chinese line for the `- EN:` content and translate
 *   the canonical `### 新功能/改进/修复` headings.
 *
 * Entries without a bilingual sub-line pass through unchanged (older
 * single-language notes stay as authored).
 */
export type ChangelogLocale = "zh-CN" | "en-US";

/** Default locale for changelog rendering (MusePi is Chinese-first). */
export const CHANGELOG_DEFAULT_LOCALE: ChangelogLocale = "zh-CN";

/** English projection of the canonical Chinese category headings. */
const CHANGELOG_CATEGORY_HEADING_EN: Record<string, string> = {
	新功能: "New features",
	改进: "Improvements",
	修复: "Fixes",
};

function localizeChangelogContent(content: string, locale: ChangelogLocale): string {
	const lines = content.split("\n");
	const out: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (locale === "en-US") {
			const heading = line.match(/^###\s+(.+?)\s*$/);
			const translated = heading ? CHANGELOG_CATEGORY_HEADING_EN[heading[1]] : undefined;
			if (translated) {
				out.push(`### ${translated}`);
				continue;
			}
		}
		const enSub = line.match(/^\s*- EN: (.*)$/);
		if (enSub) {
			// `- EN:` sub-line: dropped in zh, consumed by the parent in en.
			continue;
		}
		if (locale === "en-US" && /^-\s+\S/.test(line)) {
			// Multi-line entries put the `- EN:` sub-line after their
			// continuation block — scan forward until the next bullet.
			let j = i + 1;
			let enLine: string | undefined;
			while (j < lines.length && !/^-\s/.test(lines[j])) {
				const m = lines[j].match(/^\s*- EN: (.*)$/);
				if (m) {
					enLine = m[1];
					break;
				}
				j++;
			}
			if (enLine) {
				// Keep the bold title when promoting: it is the highlight
				// card's heading and the only part of the bullet the GUI can
				// turn into a title after the Chinese body is dropped.
				const title = line.match(/^-\s+(\*\*[^*]+\*\*)/)?.[1];
				out.push(title ? `- ${title}：${enLine}` : `- ${enLine}`);
				i = j;
				continue;
			}
		}
		out.push(line);
	}
	return out.join("\n");
}

/**
 * Render changelog entries oldest-first by default and optionally cap the Markdown source size.
 */
export function renderChangelogEntries(
	entries: ChangelogEntry[],
	options: { maxBytes?: number; truncationHint?: string; oldestFirst?: boolean; locale?: ChangelogLocale } = {},
): RenderedChangelog {
	const locale = options.locale ?? CHANGELOG_DEFAULT_LOCALE;
	const orderedEntries = options.oldestFirst === false ? entries : [...entries].reverse();
	const markdown = orderedEntries.map(entry => localizeChangelogContent(entry.content, locale)).join("\n\n");
	if (options.maxBytes === undefined || Buffer.byteLength(markdown) <= options.maxBytes) {
		return { markdown, truncated: false };
	}

	const suffix = `\n\n…\n\n${options.truncationHint ?? STARTUP_CHANGELOG_FULL_HINT}`;
	let low = 0;
	let high = markdown.length;
	while (low < high) {
		const middle = Math.floor((low + high + 1) / 2);
		if (Buffer.byteLength(markdown.slice(0, middle) + suffix) <= options.maxBytes) {
			low = middle;
		} else {
			high = middle - 1;
		}
	}

	return { markdown: markdown.slice(0, low) + suffix, truncated: true };
}

function mergeChangelogSectionContents(entries: readonly ChangelogEntry[]): string {
	const headLine = entries[0]?.content.split("\n", 1)[0] ?? "";
	const buckets = new Map<string, string[]>();
	const uncategorized: string[] = [];
	const seen = new Set<string>();

	for (const entry of entries) {
		const lines = entry.content.split("\n");
		let category: string | undefined;
		let bulletLines: string[] = [];
		const flushBullet = (): void => {
			if (bulletLines.length === 0) return;
			const block = bulletLines.join("\n").trimEnd();
			bulletLines = [];
			const bold = /^-\s+\*\*(.+?)\*\*/.exec(block)?.[1]?.trim();
			const key = bold ? `b:${bold}` : `l:${(block.split("\n", 1)[0] ?? "").trim()}`;
			if (seen.has(key)) return;
			seen.add(key);
			if (category) {
				let list = buckets.get(category);
				if (!list) {
					list = [];
					buckets.set(category, list);
				}
				list.push(block);
			} else {
				uncategorized.push(block);
			}
		};

		for (let i = 1; i < lines.length; i++) {
			const line = lines[i]!;
			const heading = /^###\s+(.+?)\s*$/.exec(line);
			if (heading) {
				flushBullet();
				category = heading[1];
				continue;
			}
			if (/^-\s+\S/.test(line)) {
				flushBullet();
				bulletLines = [line];
				continue;
			}
			if (bulletLines.length > 0 && line.trim() !== "") {
				bulletLines.push(line);
			}
		}
		flushBullet();
	}

	const orderedCategories = [
		...CHANGELOG_CATEGORY_ORDER.filter(c => buckets.has(c)),
		...Array.from(buckets.keys())
			.filter(c => !(CHANGELOG_CATEGORY_ORDER as readonly string[]).includes(c))
			.sort(),
	];
	const parts: string[] = [headLine];
	for (const category of orderedCategories) {
		const items = buckets.get(category);
		if (items && items.length > 0) {
			parts.push(`### ${category}\n\n${items.join("\n\n")}`);
		}
	}
	if (uncategorized.length > 0) {
		parts.push(uncategorized.join("\n\n"));
	}
	return parts.join("\n\n");
}

/**
 * Roll contiguous trailing prerelease entries into each stable release entry
 * (newest first) so upgrading between stable versions shows the full window
 * instead of losing earlier betas to `RECENT_CHANGELOG_ENTRY_LIMIT`.
 */
export function rollupStableChangelogEntries(entries: readonly ChangelogEntry[]): ChangelogEntry[] {
	const result: ChangelogEntry[] = [];
	for (let i = 0; i < entries.length; i++) {
		const head = entries[i]!;
		if (head.prerelease) {
			result.push(head);
			continue;
		}
		const group: ChangelogEntry[] = [head];
		while (i + 1 < entries.length && entries[i + 1]!.prerelease) {
			i++;
			group.push(entries[i]!);
		}
		if (group.length === 1) {
			result.push(head);
		} else {
			result.push({ ...head, content: mergeChangelogSectionContents(group) });
		}
	}
	return result;
}

/**
 * Select bounded release notes for interactive startup.
 */
export function selectStartupChangelog(
	entries: ChangelogEntry[],
	lastVersion: string | undefined,
	currentVersion: string,
	locale: ChangelogLocale = CHANGELOG_DEFAULT_LOCALE,
): StartupChangelogSelection {
	const parsedLastVersion = parseChangelogVersion(lastVersion);
	if (!parsedLastVersion) {
		return emptyStartupSelection(true);
	}
	const markerVersion = lastVersion ?? "";
	if (markerVersion === currentVersion) {
		return emptyStartupSelection(false);
	}
	// Version-system switch or downgrade: a marker NEWER than the current
	// version would filter out every entry below it (MusePi 0.4.x notes vs a
	// 17.x marker left by a pre-MusePi install) and the what's-new panel would
	// go silent forever. Treat the marker as first-seen on the current series
	// so the MusePi notes surface; the marker re-persists to the current
	// version via persistCurrentVersion below.
	const parsedCurrentVersion = parseChangelogVersion(currentVersion);
	if (parsedCurrentVersion && compareChangelogEntries(parsedCurrentVersion, parsedLastVersion) < 0) {
		return selectStartupChangelog(entries, "0.0.0", currentVersion, locale);
	}

	const rawNewEntries = getNewEntries(entries, markerVersion);
	const allNewEntries = parsedCurrentVersion?.prerelease ? rawNewEntries : rollupStableChangelogEntries(rawNewEntries);
	const newEntries = allNewEntries.slice(0, RECENT_CHANGELOG_ENTRY_LIMIT);
	if (newEntries.length === 0) {
		return emptyStartupSelection(false);
	}

	const rendered = renderChangelogEntries(newEntries, {
		maxBytes: STARTUP_CHANGELOG_MAX_BYTES,
		truncationHint: STARTUP_CHANGELOG_FULL_HINT,
		oldestFirst: false,
		locale,
	});
	const summary = summarizeChangelogEntries(newEntries);
	// parseChangelog returns newest-first, so the head is the newest shown
	// release — the version the marker advances to.
	const latestEntry = newEntries[0] ?? newEntries[newEntries.length - 1];
	return {
		markdown: rendered.markdown,
		persistCurrentVersion: true,
		truncated: rendered.truncated,
		selectedEntries: newEntries.length,
		totalUnseenEntries: allNewEntries.length,
		latestVersion: latestEntry ? formatChangelogVersion(latestEntry) : undefined,
		...summary,
	};
}

/**
 * Resolve and persist the automatic startup changelog decision.
 *
 * Hidden mode advances the marker only for an upgrade, so downgrades do not
 * erase knowledge of a newer version the user has already seen.
 */
export async function resolveStartupChangelogForDisplay(options: {
	mode: SettingValue<"startup.changelogMode">;
	currentVersion: string;
	changelogPath?: string;
	agentDir?: string;
	locale?: ChangelogLocale;
}): Promise<StartupChangelogSelection | undefined> {
	const lastVersion = await readLastChangelogVersion(options.agentDir);
	const parsedLastVersion = parseChangelogVersion(lastVersion);
	if (!parsedLastVersion) {
		await writeLastChangelogVersion(options.currentVersion, options.agentDir);
		return undefined;
	}
	if (lastVersion === options.currentVersion) {
		// Steady state: skip the changelog file read and parse.
		return undefined;
	}
	if (options.mode === "hidden") {
		const currentVersion = parseChangelogVersion(options.currentVersion);
		if (currentVersion && compareChangelogEntries(currentVersion, parsedLastVersion) > 0) {
			await writeLastChangelogVersion(options.currentVersion, options.agentDir);
		}
		return undefined;
	}

	const entries = await parseChangelog(options.changelogPath);
	const startupChangelog = selectStartupChangelog(
		entries,
		lastVersion,
		options.currentVersion,
		options.locale ?? CHANGELOG_DEFAULT_LOCALE,
	);
	if (startupChangelog.persistCurrentVersion) {
		await writeLastChangelogVersion(options.currentVersion, options.agentDir);
	}
	return startupChangelog.markdown ? startupChangelog : undefined;
}

// Re-export getChangelogPath from config for convenience
export { getChangelogPath } from "../config";

/**
 * Last musepi version whose changelog the user has seen. Stored as a plain-text
 * marker file (`~/.musepi/agent/last-changelog-version`) rather than in
 * `config.yml`, so version bumps never dirty user-tracked config files.
 */
export async function readLastChangelogVersion(agentDir?: string): Promise<string | undefined> {
	try {
		const value = (await Bun.file(getLastChangelogVersionPath(agentDir)).text()).trim();
		return value || undefined;
	} catch (error) {
		if (!isEnoent(error)) {
			logger.warn("Failed to read last-changelog-version marker", { error: String(error) });
		}
		return undefined;
	}
}

/**
 * Synchronously persist the current version when no usable marker exists yet
 * (first install or unparseable marker) — the same branch
 * {@link resolveStartupChangelogForDisplay} takes, minus the display
 * decision. Startup calls this before the heavyweight init phases so the
 * first-run marker lands even when later phases saturate the event loop
 * with synchronous module loading; the async resolver then sees a valid
 * marker and stays a no-op for this install. Best-effort: failures are
 * logged, never thrown.
 */
export function persistFirstRunChangelogMarkerSync(currentVersion: string): void {
	try {
		const markerPath = getLastChangelogVersionPath();
		let existing: string | undefined;
		try {
			existing = fs.readFileSync(markerPath, "utf8").trim() || undefined;
		} catch {
			existing = undefined;
		}
		if (parseChangelogVersion(existing)) return;
		fs.mkdirSync(path.dirname(markerPath), { recursive: true });
		fs.writeFileSync(markerPath, currentVersion);
	} catch (error) {
		logger.warn("Failed to persist first-run changelog marker", { error: String(error) });
	}
}

/** Persist the last-seen changelog version marker. Best-effort: failures are logged, never thrown. */
export async function writeLastChangelogVersion(version: string, agentDir?: string): Promise<void> {
	try {
		await Bun.write(getLastChangelogVersionPath(agentDir), version);
	} catch (error) {
		logger.warn("Failed to persist last-changelog-version marker", { error: String(error) });
	}
}
