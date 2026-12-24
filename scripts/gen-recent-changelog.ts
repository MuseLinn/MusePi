#!/usr/bin/env bun

/**
 * Generate the slim in-app/npm changelog bundle (`CHANGELOG.recent.md`).
 *
 * `packages/coding-agent/CHANGELOG.musepi.md` holds the recent history for
 * release rendering and the GitHub Pages site (up to ~1 MB), while the
 * desktop/CLI/npm bundle only needs the latest releases for offline `/changelog`
 * and the startup what's-new panel. Full history lives at
 * https://muselinn.github.io/MusePi/changelog.html.
 */

import * as fs from "node:fs";
import * as path from "node:path";

export const SOURCE_CHANGELOG_PATH = "packages/coding-agent/CHANGELOG.musepi.md";
export const RECENT_CHANGELOG_PATH = "packages/coding-agent/CHANGELOG.recent.md";
export const RECENT_BUNDLE_RELEASE_LIMIT = 10;

const RELEASED_HEADING = /^## \[(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\](?:\s*-\s*.*)?$/;

function toLf(text: string): string {
	return text.replace(/\r\n/g, "\n");
}

function extractRecentReleaseBlocks(rawChangelog: string, limit: number): string[] {
	const lines = toLf(rawChangelog).split("\n");
	const starts: number[] = [];
	for (let i = 0; i < lines.length; i++) {
		if (RELEASED_HEADING.test(lines[i] ?? "")) starts.push(i);
	}
	const blocks: string[] = [];
	for (let i = 0; i < starts.length && blocks.length < limit; i++) {
		const start = starts[i]!;
		const end = i + 1 < starts.length ? starts[i + 1]! : lines.length;
		blocks.push(lines.slice(start, end).join("\n").trimEnd());
	}
	return blocks;
}

export async function buildRecentChangelog(
	mainChangelog?: string,
	limit: number = RECENT_BUNDLE_RELEASE_LIMIT,
): Promise<string> {
	const source = mainChangelog ?? (await Bun.file(SOURCE_CHANGELOG_PATH).text());
	const blocks = extractRecentReleaseBlocks(source, limit);
	const header = [
		"# MusePi Changelog (Recent Releases)",
		"",
		`Generated from \`${SOURCE_CHANGELOG_PATH}\` (latest ${limit} releases) by \`bun run gen:recent-changelog\`.`,
		"Full history: https://muselinn.github.io/MusePi/changelog.html",
	].join("\n");
	return blocks.length > 0 ? `${header}\n\n${blocks.join("\n\n")}\n` : `${header}\n`;
}

export async function writeRecentChangelog(options?: {
	sourcePath?: string;
	outputPath?: string;
	limit?: number;
}): Promise<{ path: string; bytes: number }> {
	const sourcePath = options?.sourcePath ?? SOURCE_CHANGELOG_PATH;
	const outputPath = options?.outputPath ?? RECENT_CHANGELOG_PATH;
	const source = await Bun.file(sourcePath).text();
	const content = await buildRecentChangelog(source, options?.limit ?? RECENT_BUNDLE_RELEASE_LIMIT);
	fs.mkdirSync(path.dirname(outputPath), { recursive: true });
	fs.writeFileSync(outputPath, content, "utf8");
	return { path: outputPath, bytes: Buffer.byteLength(content, "utf8") };
}

if (import.meta.main) {
	const result = await writeRecentChangelog();
	console.log(`gen:recent-changelog: ${result.path} (${Math.round(result.bytes / 1024)} KB)`);
}
