#!/usr/bin/env bun
/**
 * Packaging & bundle-budget guard for apps/desktop.
 *
 * Checks static packaging hygiene invariants (without requiring a full
 * Electron installer build):
 * - `electronLanguages` stays constrained instead of bundling all 55 locales (~49 MB);
 * - `.pdb` debug symbols and pi-natives source/bench trees stay excluded;
 * - if `dist/index.html` exists, its cold-boot stylesheet stays free of lazy
 *   Univer CSS (which must ship separately at `dist/univer/sheets.css`);
 * - if `vendor/daemon/bundled-plugins` is present, no single staged plugin
 *   bundle exceeds 1.5 MB (catches `@musepi/pi-coding-agent/*` host inlining).
 */
import * as fs from "node:fs";
import * as path from "node:path";

const desktopDir = path.resolve(import.meta.dir, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(desktopDir, "package.json"), "utf8")) as {
	build?: {
		electronLanguages?: string[];
		files?: string[];
	};
};

const errors: string[] = [];

const langs = pkg.build?.electronLanguages ?? [];
if (langs.length === 0 || langs.length > 10) {
	errors.push(`build.electronLanguages must be a bounded list (1..10); got ${langs.length}`);
}

const files = pkg.build?.files ?? [];
for (const required of ["!**/*.pdb", "!node_modules/@musepi/pi-natives/bench/**"]) {
	if (!files.includes(required)) {
		errors.push(`build.files is missing required exclusion: ${required}`);
	}
}

const stagedPluginsDirs = [
	path.join(desktopDir, "vendor", "daemon", "plugins"),
	path.join(desktopDir, "vendor", "daemon", "bundled-plugins"),
];
const MAX_PLUGIN_JS_BYTES = 1.5 * 1024 * 1024;
let checkedPlugins = false;
for (const stagedPluginsDir of stagedPluginsDirs) {
	if (!fs.existsSync(stagedPluginsDir)) continue;
	checkedPlugins = true;
	for (const entry of fs.readdirSync(stagedPluginsDir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const jsPath = path.join(stagedPluginsDir, entry.name, "index.js");
		if (!fs.existsSync(jsPath)) continue;
		const bytes = fs.statSync(jsPath).size;
		if (bytes > MAX_PLUGIN_JS_BYTES) {
			errors.push(
				`Staged plugin ${entry.name}/index.js is ${(bytes / 1024 / 1024).toFixed(2)} MB (> 1.50 MB cap — likely inlining host package)`,
			);
		}
	}
}

const distDir = path.join(desktopDir, "dist");
const indexHtmlPath = path.join(distDir, "index.html");
if (fs.existsSync(indexHtmlPath)) {
	const html = fs.readFileSync(indexHtmlPath, "utf8");
	const cssMatch = html.match(/<link rel="stylesheet" href="\.\/([^"]+\.css)">/);
	if (cssMatch) {
		const entryCssPath = path.join(distDir, cssMatch[1]);
		if (fs.existsSync(entryCssPath)) {
			const entryCss = fs.readFileSync(entryCssPath, "utf8");
			if (entryCss.includes(".univer-sr-only") || entryCss.includes("--univer-tw-")) {
				errors.push(
					`Cold-boot stylesheet ${cssMatch[1]} contains lazy Univer CSS (remove static @univerjs CSS import)`,
				);
			}
			if (entryCss.includes(".milkdown-latex-inline-edit") || entryCss.includes("--crepe-shadow-1")) {
				errors.push(
					`Cold-boot stylesheet ${cssMatch[1]} contains lazy Crepe CSS (load dist/crepe/crepe.css on demand)`,
				);
			}
			if (entryCss.includes(".katex-mathml") || entryCss.includes(".katex-html")) {
				errors.push(
					`Cold-boot stylesheet ${cssMatch[1]} contains lazy KaTeX CSS (load dist/katex/katex.min.css on demand)`,
				);
			}
			if (entryCss.includes(".monaco-editor .view-lines")) {
				errors.push(
					`Cold-boot stylesheet ${cssMatch[1]} contains lazy Monaco CSS (load dist/monaco-workers/editor.main.css on demand)`,
				);
			}
			const MAX_ENTRY_CSS_BYTES = 2.0 * 1024 * 1024;
			if (entryCss.length > MAX_ENTRY_CSS_BYTES) {
				errors.push(
					`Cold-boot stylesheet ${cssMatch[1]} is ${(entryCss.length / 1024 / 1024).toFixed(2)} MB (> 2.00 MB cap)`,
				);
			}
		}
	}
	const univerCssPath = path.join(distDir, "univer", "sheets.css");
	if (!fs.existsSync(univerCssPath)) {
		errors.push("Missing lazy Univer stylesheet at dist/univer/sheets.css (run build:fix)");
	}
	const katexCssPath = path.join(distDir, "katex", "katex.min.css");
	if (!fs.existsSync(katexCssPath)) {
		errors.push("Missing lazy KaTeX stylesheet at dist/katex/katex.min.css (run build:fix)");
	}
	const crepeCssPath = path.join(distDir, "crepe", "crepe.css");
	if (!fs.existsSync(crepeCssPath)) {
		errors.push("Missing lazy Crepe stylesheet at dist/crepe/crepe.css (run build:fix)");
	}
	const monacoCssPath = path.join(distDir, "monaco-workers", "editor.main.css");
	if (!fs.existsSync(monacoCssPath)) {
		errors.push("Missing lazy Monaco stylesheet at dist/monaco-workers/editor.main.css (run build:monaco)");
	}
}

if (errors.length > 0) {
	for (const err of errors) console.error(`FAIL: ${err}`);
	process.exit(1);
}

console.log(
	`desktop packaging budget OK (electronLanguages=${langs.join(",")}, exclusions verified${checkedPlugins ? ", staged plugins within 1.5 MB cap" : ""})`,
);
