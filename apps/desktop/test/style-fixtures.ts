/**
 * Stylesheet loader for the tests that read computed styles.
 *
 * A test that mounts `gui-chat.css` alone sees a sheet whose variables were
 * declared by another file. That used to be harmless because every width token
 * was declared in the same hand-written sheet it was consumed in — until the
 * width facts moved to `layout-metrics.ts` and their custom properties to a
 * GENERATED block. `calc(100% - var(--gui-card-gutter) * 2)` then resolved to
 * `calc(100% - * 2)` in a test that had not loaded the block: a failure that
 * looks like a stylesheet bug but is a missing import.
 *
 * `mountAppStyles()` is the one loader: it always prepends the generated tokens,
 * so a test names only the sheets it is actually about. `readAppStyle()` returns
 * one sheet's text for tests that assemble their own cascade.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const APP_STYLES = resolve(import.meta.dir, "../src/styles");
const CORE_STYLES = resolve(import.meta.dir, "../../../packages/client-core/src/styles");

/** Custom properties every app stylesheet may read. Always loaded first. */
const TOKEN_SHEETS = [resolve(CORE_STYLES, "tokens.css"), resolve(CORE_STYLES, "generated/layout-tokens.css")];

/** Resolve a sheet name against the app's own styles directory. */
export function readAppStyle(file: string): string {
	return readFileSync(resolve(APP_STYLES, file), "utf8");
}

/** Resolve a sheet name against `packages/client-core/src/styles`. */
export function readCoreStyle(file: string): string {
	return readFileSync(resolve(CORE_STYLES, file), "utf8");
}

/**
 * Mount the token sheets plus the named app sheets into `document.head`.
 *
 * Returns the injected `<style>` so a test can remove it; sheets accumulate
 * across tests otherwise, which hides an ordering bug in the file under test.
 */
export function mountAppStyles(...files: string[]): HTMLStyleElement {
	const css = [...TOKEN_SHEETS.map(file => readFileSync(file, "utf8")), ...files.map(readAppStyle)].join("\n");
	const sheet = document.createElement("style");
	sheet.textContent = css;
	document.head.appendChild(sheet);
	return sheet;
}
