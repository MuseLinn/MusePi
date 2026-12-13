import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";

/**
 * Desktop-surface bundled plugins name themselves in both shipped languages.
 *
 * The session-side inventory is pinned by
 * `packages/coding-agent/test/bundled-plugin-locales.test.ts`; this twin
 * covers the two roots that test cannot see: desktop Cordis plugins
 * (`apps/desktop/src/plugins/*`) and promoted workspace packages
 * (`packages/client/*` carrying a `musepi.extensions` entry). A package that
 * ships here without a zh-CN title/description follows the English fallback
 * into the plugin list — the exact half-English inventory this guard exists
 * to prevent. Resolution mirrors the daemon's (`locale/<tag>.json` meta wins,
 * the manifest label is the fallback), so a Chinese manifest label alone also
 * satisfies the contract.
 */
const REPO_ROOT = path.resolve(import.meta.dir, "../../..");

interface ManifestLike {
	name?: unknown;
	musepi?: { label?: unknown; description?: unknown; extensions?: unknown };
}

async function pluginPackageDirs(root: string): Promise<string[]> {
	const out: string[] = [];
	let entries: import("node:fs").Dirent[];
	try {
		entries = await fs.readdir(root, { withFileTypes: true });
	} catch {
		return out;
	}
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const dir = path.join(root, entry.name);
		try {
			const pkg = JSON.parse(await fs.readFile(path.join(dir, "package.json"), "utf8")) as ManifestLike;
			if (Array.isArray(pkg.musepi?.extensions)) out.push(dir);
		} catch {
			// No package.json (locale-only shells) or unreadable — not a plugin package.
		}
	}
	return out;
}

async function localeMeta(dir: string, tag: string): Promise<{ title?: string; description?: string }> {
	try {
		const raw = JSON.parse(await fs.readFile(path.join(dir, "locale", `${tag}.json`), "utf8")) as {
			meta?: { title?: unknown; description?: unknown };
		};
		return {
			title: typeof raw.meta?.title === "string" ? raw.meta.title : undefined,
			description: typeof raw.meta?.description === "string" ? raw.meta.description : undefined,
		};
	} catch {
		return {};
	}
}

describe("desktop bundled plugin display text", () => {
	test("every desktop/promoted plugin package resolves a Chinese title and description", async () => {
		const dirs = [
			...(await pluginPackageDirs(path.join(REPO_ROOT, "apps/desktop/src/plugins"))),
			...(await pluginPackageDirs(path.join(REPO_ROOT, "packages/client"))),
		];
		expect(dirs.length).toBeGreaterThan(10);
		const problems: string[] = [];
		const hasCjk = (s: string | undefined): boolean => s !== undefined && /[一-鿿]/.test(s);
		for (const dir of dirs) {
			const pkg = JSON.parse(await fs.readFile(path.join(dir, "package.json"), "utf8")) as ManifestLike;
			const zh = await localeMeta(dir, "zh-CN");
			// Resolution falls back to the manifest label, so an English-only
			// label would pass a naive presence check while still rendering
			// English in a Chinese UI. Require actual Chinese text: either a
			// zh-CN locale title, or a Chinese manifest label.
			const titleOk =
				hasCjk(zh.title) || hasCjk(typeof pkg.musepi?.label === "string" ? pkg.musepi.label : undefined);
			const descriptionOk =
				hasCjk(zh.description) ||
				hasCjk(typeof pkg.musepi?.description === "string" ? pkg.musepi.description : undefined);
			const rel = path.relative(REPO_ROOT, dir);
			if (!titleOk) problems.push(`${rel}: no Chinese title`);
			if (!descriptionOk) problems.push(`${rel}: no Chinese description`);
		}
		expect(problems).toEqual([]);
	});
});
