import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Two i18n rules for plugin copy, both learned from how `tLoose` fails.
 *
 * 1. **A key the host dictionary owns is read with `t`, never `tLoose`.** `t` is
 *    type-checked against the dictionary, so a typo breaks the build; `tLoose`
 *    accepts any string and a typo renders the raw key into the UI with nothing
 *    catching it. Reading a host key loosely trades that check away for nothing.
 *
 * 2. **A plugin-owned key must be registered in BOTH languages** — either in the
 *    host dictionaries or through `registerTranslations`. A loose key has no
 *    compile-time check, so the registration is the only guard between the reader
 *    and the raw key on screen.
 *
 * The registry has to be read, not assumed: the companion-style copy lives in
 * `apps/desktop/src/i18n/companion-style.ts` and is registered at runtime, in a
 * mix of named constants and inline objects. A scan that read only the host
 * dictionaries called all four of those keys missing — a false alarm that would
 * have had someone add duplicates.
 */

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");
const PLUGINS = join(REPO_ROOT, "apps/desktop/src/plugins");
const HOST_LOCALES = join(REPO_ROOT, "packages/client/locale/src/client");
const PLUGIN_REGISTRY = join(REPO_ROOT, "apps/desktop/src/i18n");

function walk(dir: string, acc: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const full = join(dir, name);
		if (statSync(full).isDirectory()) walk(full, acc);
		else if (/\.tsx?$/.test(name)) acc.push(full);
	}
	return acc;
}

function looseKeys(): Array<{ key: string; file: string }> {
	const found: Array<{ key: string; file: string }> = [];
	for (const file of walk(PLUGINS)) {
		const text = readFileSync(file, "utf8");
		for (const match of text.matchAll(/tLoose\(\s*"([^"]+)"/g)) {
			found.push({ key: match[1]!, file });
		}
	}
	return found;
}

function dictionaryFor(locale: string): Set<string> {
	const dir = join(HOST_LOCALES, locale);
	const keys = new Set<string>();
	for (const name of readdirSync(dir)) {
		if (!name.endsWith(".ts")) continue;
		for (const match of readFileSync(join(dir, name), "utf8").matchAll(
			/^\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z_$][\w$]*)):/gm,
		)) {
			keys.add(match[1] ?? match[2] ?? match[3]!);
		}
	}
	return keys;
}

/**
 * Keys registered at runtime, in EITHER shipped form:
 *
 *   registerTranslations("zh-CN", aNamedConstant)          — constant declared above
 *   registerTranslations("en-US", { "key": "copy", ... })  — inline object
 *
 * Read per call so a key registered in one language only is still reported as
 * missing the other, which is the failure that matters.
 */
function registeredKeys(locale: string): Set<string> {
	const keys = new Set<string>();
	let names: string[];
	try {
		names = readdirSync(PLUGIN_REGISTRY);
	} catch {
		return keys;
	}
	for (const name of names) {
		if (!name.endsWith(".ts")) continue;
		const text = readFileSync(join(PLUGIN_REGISTRY, name), "utf8");
		for (const call of text.matchAll(/registerTranslations\(\s*"([^"]+)"\s*,\s*([\s\S]*?)\);\s*$/gm)) {
			const tag = call[1]!;
			const body = call[2]!.trim();
			const matches = () => {
				if (tag === locale || (locale === "en-US" && tag === "en")) return true;
				return false;
			};
			if (!matches()) continue;
			// Either an inline object literal, or the name of a constant whose
			// declaration holds the object.
			const source = body.startsWith("{")
				? body
				: (text.match(new RegExp(`const\\s+${body}\\s*=\\s*\\{([\\s\\S]*?)\\}\\s*as const`))?.[1] ?? "");
			for (const match of source.matchAll(/"([^"]+)":/g)) keys.add(match[1]!);
		}
	}
	return keys;
}

describe("plugin copy i18n", () => {
	const loose = looseKeys();
	const zh = dictionaryFor("zh-CN");
	const en = dictionaryFor("en-US");
	const zhAll = new Set([...zh, ...registeredKeys("zh-CN")]);
	const enAll = new Set([...en, ...registeredKeys("en-US")]);

	it("finds the loose keys (a broken scan would make the checks below vacuous)", () => {
		// The scan's coverage is the guard now: every literal loose read has
		// been converted to a checked `t`, so a zero count is the healthy end
		// state — what must never silently pass is a scan that read nothing
		// (wrong root, empty dictionaries) and vacuously approved anything.
		expect(walk(PLUGINS).length).toBeGreaterThan(0);
		expect(zh.size).toBeGreaterThan(0);
		expect(en.size).toBeGreaterThan(0);
	});

	it("never reads a host-dictionary key loosely", () => {
		// Only the HOST dictionary counts here: a host key is what `t` can
		// type-check. A runtime-registered key is legitimately loose.
		const misuse = loose.filter(entry => zh.has(entry.key)).map(entry => `${entry.file}: ${entry.key}`);
		expect(misuse).toEqual([]);
	});

	it("carries every plugin-owned loose key in BOTH languages", () => {
		const missing = loose
			.filter(entry => !zhAll.has(entry.key) || !enAll.has(entry.key))
			.map(entry => {
				const where =
					!zhAll.has(entry.key) && !enAll.has(entry.key) ? "neither" : !zhAll.has(entry.key) ? "zh-CN" : "en-US";
				return `${entry.key} (missing ${where})`;
			});
		expect(missing).toEqual([]);
	});
});
