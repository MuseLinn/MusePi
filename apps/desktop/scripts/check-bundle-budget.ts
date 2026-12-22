#!/usr/bin/env bun
/**
 * Packaging & bundle-budget guard for apps/desktop.
 *
 * Checks static packaging hygiene invariants (without requiring a full
 * Electron installer build):
 * - `electronLanguages` stays constrained instead of bundling all 55 locales (~49 MB);
 * - `.pdb` debug symbols and pi-natives source/bench trees stay excluded;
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

if (errors.length > 0) {
	for (const err of errors) console.error(`FAIL: ${err}`);
	process.exit(1);
}

console.log(
	`desktop packaging budget OK (electronLanguages=${langs.join(",")}, exclusions verified${checkedPlugins ? ", staged plugins within 1.5 MB cap" : ""})`,
);
