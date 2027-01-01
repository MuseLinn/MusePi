/**
 * Release notes from update-manifest.json are the newest CHANGELOG.musepi
 * section as one bilingual string: a Chinese bullet followed by an indented
 * `  - EN:` child, filed under the canonical `### 新功能/改进/修复` headings
 * and prefixed by the `本次发布：…` counts line. The daemon localizes the
 * what's-new payload; the OTA manifest has no locale field, so the renderer
 * picks one language here.
 * Mirrors coding-agent/src/utils/changelog.ts `localizeChangelogContent`.
 */
import { tFor } from "@musepi/client-locale";
import {
	localizeReleaseHeading,
	localizeReleaseSummary,
	releaseCategoryOfHeading,
	releaseSummaryPrefix,
} from "@musepi/client-locale/release-notes";
import { type ChangelogSurface, filterChangelogMarkdownForSurface } from "./changelog-highlights";

export interface LocalizeUpdateNotesOptions {
	/** Drop the leading `## [x.y.z] - date` heading when the host UI already
	 *  renders the version label above the notes (e.g. toast/dialog headers).
	 *  Ignored when multiple version sections are present so each version keeps
	 *  its own divider heading. */
	stripVersionHeading?: boolean;
	/** Filter entries down to items relevant to this surface (`shared` + exact
	 *  matches), recomputing each section's summary counts and falling back to
	 *  the unfiltered sections if filtering removes everything. */
	surface?: ChangelogSurface;
}

/** Drop a single leading `## [version]` heading line (and blank lines after it). */
export function stripLeadingVersionHeading(markdown: string): string {
	return markdown.replace(/^\s*##\s+\[[^\]]+\][^\r\n]*(?:\r?\n)+/, "").trim();
}

/** Collapse runs of 3+ newlines left behind after stripping child `- EN:` lines. */
function normalizeBlankLines(markdown: string): string {
	return markdown
		.replace(/\r?\n/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.replace(/^\n+|\n+$/g, "");
}

function splitVersionSections(markdown: string): string[] {
	const lines = markdown.split("\n");
	const sections: string[] = [];
	let current: string[] = [];
	for (const line of lines) {
		if (/^##\s+\[/.test(line) && current.length > 0 && current.some(l => l.trim() !== "")) {
			sections.push(normalizeBlankLines(current.join("\n")));
			current = [line];
		} else {
			current.push(line);
		}
	}
	if (current.length > 0 && current.some(l => l.trim() !== "")) {
		sections.push(normalizeBlankLines(current.join("\n")));
	}
	return sections;
}

function formatCanonicalSummary(markdown: string): string {
	let added = 0;
	let changed = 0;
	let fixed = 0;
	let other = 0;
	let category: "added" | "changed" | "fixed" | "other" = "other";
	for (const line of markdown.split("\n")) {
		const heading = line.match(/^###\s+(.+?)\s*$/);
		if (heading) {
			category = releaseCategoryOfHeading(heading[1]) ?? "other";
			continue;
		}
		if (!/^-\s+\S/.test(line)) continue;
		if (category === "added") added += 1;
		else if (category === "changed") changed += 1;
		else if (category === "fixed") fixed += 1;
		else other += 1;
	}
	const prefix = releaseSummaryPrefix("zh-CN");
	const parts: string[] = [];
	if (added > 0) parts.push(`${added} ${tFor("zh-CN", "release summary new feature many")}`);
	if (changed > 0) parts.push(`${changed} ${tFor("zh-CN", "release summary improvement many")}`);
	if (fixed > 0) parts.push(`${fixed} ${tFor("zh-CN", "release summary fix many")}`);
	if (other > 0) parts.push(`${other} ${tFor("zh-CN", "release summary other change many")}`);
	if (parts.length === 0) return `${prefix}${tFor("zh-CN", "release summary empty")}`;
	return `${prefix}${parts.join(" · ")}`;
}

function rewriteSectionSummary(markdown: string): string {
	const summaryPrefix = releaseSummaryPrefix("zh-CN");
	const nextSummary = formatCanonicalSummary(markdown);
	return markdown
		.split("\n")
		.map(line => (line.startsWith(summaryPrefix) ? nextSummary : line))
		.join("\n");
}

function localizeSection(markdown: string, locale: string): string {
	const english = locale.toLowerCase().startsWith("en");
	const summaryPrefix = releaseSummaryPrefix("zh-CN");
	const lines = markdown.split("\n");
	const out: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? "";
		if (/^\s*- EN: /.test(line)) continue;
		const heading = line.match(/^###\s+(.+?)\s*$/);
		if (heading) {
			const translated = localizeReleaseHeading(heading[1], locale);
			if (translated) {
				out.push(`### ${translated}`);
				continue;
			}
		}
		if (english && line.startsWith(summaryPrefix)) {
			out.push(localizeReleaseSummary(line.slice(summaryPrefix.length), locale));
			continue;
		}
		if (english && /^-\s+\S/.test(line)) {
			// Multi-line entries put the `- EN:` child after their
			// continuation block — scan forward until the next bullet or heading.
			let j = i + 1;
			let enLine: string | undefined;
			while (j < lines.length && !/^-\s/.test(lines[j] ?? "") && !/^#{1,6}\s/.test(lines[j] ?? "")) {
				const match = (lines[j] ?? "").match(/^\s*- EN: (.*)$/);
				if (match) {
					enLine = match[1] ?? "";
					break;
				}
				j++;
			}
			if (enLine !== undefined) {
				out.push(`- ${enLine}`);
				i = j;
				continue;
			}
		}
		out.push(line);
	}
	return normalizeBlankLines(out.join("\n"));
}

export function localizeUpdateNotes(markdown: string, locale: string, options?: LocalizeUpdateNotesOptions): string {
	if (markdown === "") return "";
	const cleaned = normalizeBlankLines(markdown.replace(/<!--[\s\S]*?-->/g, ""));
	if (cleaned === "") return "";
	const rawSections = splitVersionSections(cleaned);
	const surface = options?.surface;
	let sections = rawSections;
	if (surface && surface !== "all") {
		const filtered: string[] = [];
		for (const section of rawSections) {
			const res = filterChangelogMarkdownForSurface(section, surface);
			if (res.matchedCount === 0 && res.otherCount > 0) continue;
			if (res.otherCount > 0 && res.matchedCount > 0) {
				filtered.push(rewriteSectionSummary(res.markdown));
			} else {
				filtered.push(section);
			}
		}
		if (filtered.length > 0) sections = filtered;
	}
	const result = sections.map(section => localizeSection(section, locale)).join("\n\n");
	const headingCount = (result.match(/^##\s+\[/gm) ?? []).length;
	return options?.stripVersionHeading && headingCount <= 1 ? stripLeadingVersionHeading(result) : result;
}
