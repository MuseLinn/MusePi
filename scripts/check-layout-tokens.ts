#!/usr/bin/env bun

/**
 * Gate: the layout-token stylesheet matches its TypeScript source.
 *
 * The widths in `packages/client-core/src/lib/layout-metrics.ts` are read by
 * two consumers that cannot share a value directly — stylesheets (custom
 * properties) and media queries (literals only). One of them is generated, so a
 * change to the source that skips `gen:layout-tokens` leaves a stylesheet that
 * disagrees with every threshold computed in TypeScript. This catches it.
 *
 * It also checks the second half of the same fact: the media-query literals in
 * `responsive-shell.ts` must be the breakpoints the source declares, so a
 * hand-edited `839` there cannot silently disagree with `SHELL_MEDIUM_MAX_PX`.
 *
 * usage: bun scripts/check-layout-tokens.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { layoutTokensCss } from "../packages/client-core/src/lib/layout-metrics";

const ROOT = join(import.meta.dir, "..");
export const GENERATED = "packages/client-core/src/styles/generated/layout-tokens.css";
const HOOK = "packages/client-core/src/lib/responsive-shell.ts";

const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");

const failures: string[] = [];

const expected = layoutTokensCss();
const actual = read(GENERATED);
if (actual !== expected) {
	const expectedLines = expected.split("\n");
	const actualLines = actual.split("\n");
	const at = expectedLines.findIndex((line, i) => line !== actualLines[i]);
	failures.push(
		`${GENERATED} is stale: first difference at line ${at + 1}\n` +
			`  expected: ${expectedLines[at] ?? "(end)"}\n` +
			`  actual:   ${actualLines[at] ?? "(end)"}\n` +
			`  run: bun run gen:layout-tokens`,
	);
}

// The queries are media-query literals by necessity, so they are assembled from
// the shared constants rather than typed. Assert that assembly is still in
// place and still names the values the source declares: a hand-typed `839px`
// would pass a "contains" test for the constant but silently drift.
const hook = read(HOOK);
for (const name of [
	"SHELL_COMPACT_MAX_PX",
	"SHELL_MEDIUM_MAX_PX",
	"SHELL_SHORT_HEIGHT_MAX_PX",
	"SHELL_SHORT_WIDTH_MAX_PX",
]) {
	if (!hook.includes(name)) {
		failures.push(`${HOOK} no longer reads ${name}; keep the queries assembled from layout-metrics.ts`);
	}
}
const literals = [...hook.matchAll(/(?:max|min)-(?:width|height):\s*(\d+)px/g)].map(m => m[1]);
if (literals.length > 0) {
	failures.push(
		`${HOOK} carries hand-typed breakpoint literals: ${literals.map(v => `${v}px`).join(", ")}; ` +
			"build the queries from layout-metrics.ts instead",
	);
}

if (failures.length > 0) {
	for (const failure of failures) console.error(`layout-tokens: ${failure}`);
	process.exit(1);
}
console.log("layout-tokens: generated stylesheet and media queries agree with their source");
