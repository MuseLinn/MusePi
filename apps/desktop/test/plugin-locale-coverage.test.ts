import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Every first-party plugin must ship an English display name.
 *
 * The manifest's own `label`/`description` occupy the `en` slot as a FALLBACK
 * (`localizedPluginText` in `@musepi/wire`: "兜底文案占 en 位"). So a plugin with
 * only `locale/zh-CN.json` and no English file shows its CHINESE title in an
 * English UI — the fallback is Chinese text, not English text.
 *
 * That was true of all 35 in-tree plugins plus the promoted `ui-brand` package.
 * This test is the ratchet: adding a plugin without an English file fails here
 * rather than surfacing as a Chinese title in someone's English interface.
 */

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");
const ROOTS = [join(REPO_ROOT, "apps/desktop/src/plugins"), join(REPO_ROOT, "packages/client")];

interface PluginDir {
	name: string;
	dir: string;
}

/** Directories that declare themselves plugins: a `musepi` block in package.json. */
function pluginDirs(): PluginDir[] {
	const found: PluginDir[] = [];
	for (const root of ROOTS) {
		let names: string[];
		try {
			names = readdirSync(root);
		} catch {
			continue;
		}
		for (const name of names) {
			const dir = join(root, name);
			const manifest = join(dir, "package.json");
			if (!existsSync(manifest)) continue;
			let pkg: { musepi?: unknown };
			try {
				pkg = JSON.parse(readFileSync(manifest, "utf8")) as { musepi?: unknown };
			} catch {
				continue;
			}
			if (pkg.musepi) found.push({ name: `${root}/${name}`, dir });
		}
	}
	return found;
}

/** Read `locale/<tag>.json` and return its `meta.title`, or undefined. */
function localeTitle(dir: string, tag: string): string | undefined {
	const file = join(dir, "locale", `${tag}.json`);
	if (!existsSync(file)) return undefined;
	try {
		const body = JSON.parse(readFileSync(file, "utf8")) as { meta?: { title?: unknown } };
		const title = body.meta?.title;
		return typeof title === "string" && title.trim() ? title : undefined;
	} catch {
		return undefined;
	}
}

describe("plugin locale coverage", () => {
	const plugins = pluginDirs();

	it("finds the plugin set (a regression here means the scan broke, not that plugins vanished)", () => {
		// A scan that silently found nothing would make every check below vacuous.
		expect(plugins.length).toBeGreaterThan(30);
	});

	it("every plugin with a Chinese display name also has an English one", () => {
		const missing = plugins
			.filter(plugin => localeTitle(plugin.dir, "zh-CN") !== undefined)
			.filter(plugin => localeTitle(plugin.dir, "en-US") === undefined)
			.map(plugin => plugin.name);

		expect(missing).toEqual([]);
	});

	it("the English name is actually English, not the Chinese string copied over", () => {
		// A copy-paste `en-US.json` would satisfy the file check above and ship
		// Chinese text under the English tag — the exact failure the file exists to
		// prevent.
		const copied = plugins
			.map(plugin => ({
				name: plugin.name,
				zh: localeTitle(plugin.dir, "zh-CN"),
				en: localeTitle(plugin.dir, "en-US"),
			}))
			.filter(entry => entry.zh !== undefined && entry.en !== undefined && entry.zh === entry.en)
			.map(entry => entry.name);

		expect(copied).toEqual([]);
	});

	it("each locale file is an object with a meta.title", () => {
		const malformed = plugins.flatMap(plugin =>
			["zh-CN", "en-US"]
				.filter(tag => existsSync(join(plugin.dir, "locale", `${tag}.json`)))
				.filter(tag => localeTitle(plugin.dir, tag) === undefined)
				.map(tag => `${plugin.name}/locale/${tag}.json`),
		);
		expect(malformed).toEqual([]);
	});
});
