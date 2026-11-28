#!/usr/bin/env bun

/**
 * Write the layout-token stylesheet from its single source.
 *
 * Why: a media query's length cannot come from a CSS custom property — the
 * browser accepts only a literal `599px` there — so the width facts the shell
 * needs cannot all live in CSS. Instead they live in TypeScript
 * (`packages/client-core/src/lib/layout-metrics.ts`) and this generator emits
 * the custom-property block the stylesheets consume. The hook's media queries
 * read the same constants, and `check-layout-tokens.ts` fails when the two
 * sides disagree.
 *
 * Output is committed and freshness-gated.
 *
 * usage: bun run gen:layout-tokens
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { layoutTokensCss } from "../packages/client-core/src/lib/layout-metrics";

export const OUTPUT = "packages/client-core/src/styles/generated/layout-tokens.css";

export function buildLayoutTokens(): string {
	return layoutTokensCss();
}

const ROOT = join(import.meta.dir, "..");
const target = join(ROOT, OUTPUT);
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, buildLayoutTokens());
console.log(`layout-tokens: wrote ${OUTPUT}`);
