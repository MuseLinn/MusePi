/**
 * Release notes from update-manifest.json are the newest CHANGELOG.musepi
 * section as one bilingual string: a Chinese bullet followed by an indented
 * `  - EN:` child, filed under the canonical `### 新功能/改进/修复` headings
 * and prefixed by the `本次发布：…` counts line. The daemon localizes the
 * what's-new payload; the OTA manifest has no locale field, so the renderer
 * picks one language here.
 * Mirrors coding-agent/src/utils/changelog.ts `localizeChangelogContent`.
 */
import {
	localizeReleaseHeading,
	localizeReleaseSummary,
	releaseSummaryPrefix,
} from "@musepi/client-core/src/i18n/release-notes";

export interface LocalizeUpdateNotesOptions {
	/** Drop the leading `## [x.y.z] - date` heading when the host UI already
	 *  renders the version label above the notes (e.g. toast/dialog headers). */
	stripVersionHeading?: boolean;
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

export function localizeUpdateNotes(markdown: string, locale: string, options?: LocalizeUpdateNotesOptions): string {
	if (markdown === "") return "";
	const english = locale.toLowerCase().startsWith("en");
	const summaryPrefix = releaseSummaryPrefix("zh-CN");
	const lines = markdown.replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/);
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
	const result = normalizeBlankLines(out.join("\n"));
	return options?.stripVersionHeading ? stripLeadingVersionHeading(result) : result;
}
