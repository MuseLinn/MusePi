import { readdir } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

/**
 * Language-sanity ratchet for bilingual pairs.
 *
 * `verify-translation-pairing` proves a pair was *recorded* consistent, not that each side
 * is in its own language: hashes match just as well when the same Chinese body is copied
 * into both `X.md` and `X.zh-CN.md`. That is exactly what happened to three documents, and
 * every gate stayed green — a reader opening the English file got Chinese.
 *
 * So this counts CJK characters on the English side of each pair. It does NOT police the
 * Chinese side: a `X.zh-CN.md` that is mostly code or identifiers legitimately has a low
 * CJK ratio, and flagging that would teach people to ignore this gate. The measured gap is
 * wide — clean pairs sit at or below 0.010, the three offenders at 0.132 and above — so the
 * threshold has room on both sides.
 *
 * Existing offenders are frozen in `docs/translation-language-baseline.json`: a file listed
 * there may keep its count, and any file not listed must stay under the threshold. Like the
 * dated-marker ratchet, the number may fall as documents are translated, never rise.
 */

const THRESHOLD = 0.05;

/** Records of closed work are not living docs and are out of scope. */
const PROCESS_RECORD_PREFIXES = ["docs/adr/", "docs/gui-verification/", "docs/review/", "docs/superpowers/"];

const CJK = /[\u4e00-\u9fff]/g;

/** Share of characters that are CJK ideographs. */
export function cjkRatio(source: string): number {
	const matches = source.match(CJK)?.length ?? 0;
	return source.length === 0 ? 0 : matches / source.length;
}

async function markdownFiles(directory: string): Promise<string[]> {
	const files: string[] = [];
	for (const entry of await readdir(directory, { withFileTypes: true })) {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) files.push(...(await markdownFiles(path)));
		else if (entry.isFile() && entry.name.endsWith(".md")) files.push(path);
	}
	return files;
}

interface Baseline {
	rule: string;
	files: Record<string, number>;
}

async function main(): Promise<void> {
	const rootFlag = process.argv.indexOf("--root");
	const root = resolve(rootFlag >= 0 ? process.argv[rootFlag + 1] : resolve(import.meta.dir, ".."));
	const report = process.argv.includes("--report");
	const baseline = (await Bun.file(join(root, "docs/translation-language-baseline.json")).json()) as Baseline;
	const failures: string[] = [];
	const rows: Array<{ path: string; ratio: number; allowed: number }> = [];

	for (const file of await markdownFiles(join(root, "docs"))) {
		const path = relative(root, file).replaceAll("\\", "/");
		if (path.includes(".zh-CN.")) continue;
		if (PROCESS_RECORD_PREFIXES.some(prefix => path.startsWith(prefix))) continue;
		// Only a paired document has an "English side" to check.
		const pair = file.replace(/\.md$/, ".zh-CN.md");
		if (!(await Bun.file(pair).exists())) continue;

		const ratio = cjkRatio(await Bun.file(file).text());
		const allowed = baseline.files[path] ?? THRESHOLD;
		rows.push({ path, ratio, allowed });
		if (ratio > allowed) {
			failures.push(
				`${path}: ${(ratio * 100).toFixed(1)}% CJK on the English side, ceiling ${(allowed * 100).toFixed(1)}%. ` +
					"Translate this file; a copy of the Chinese body is not an English pair.",
			);
		}
	}

	if (report) {
		for (const row of rows.sort((a, b) => b.ratio - a.ratio).slice(0, 20)) {
			console.log(`${(row.ratio * 100).toFixed(2)}%\t${(row.allowed * 100).toFixed(2)}%\t${row.path}`);
		}
		console.log(`${rows.length} paired docs checked`);
	}

	if (failures.length > 0) {
		for (const failure of failures) console.error(failure);
		process.exit(1);
	}
	const overThreshold = rows.filter(row => row.ratio > THRESHOLD).length;
	console.log(`docs language sanity: ${rows.length} paired docs, ${overThreshold} above the threshold (baselined)`);
}

if (import.meta.main) await main();
