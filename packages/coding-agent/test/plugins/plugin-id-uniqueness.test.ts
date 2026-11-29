import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..", "..");
const PLUGINS_DIR = join(REPO_ROOT, "apps", "desktop", "src", "plugins");
const CODING_PLUGINS = join(import.meta.dir, "..", "src", "plugins");

/**
 * Two bundled plugins resolving to one extension id is not a cosmetic clash:
 * the extension capability de-duplicates by the entry's parent directory name,
 * so the loser is marked `shadowed` and its slots never mount. That is exactly
 * how the notification bell disappeared once — a second plugin occupied the
 * `notifications` directory name.
 */
function entryDirNames(root: string): Map<string, string[]> {
	const byName = new Map<string, string[]>();
	let dirs: string[];
	try {
		dirs = readdirSync(root, { withFileTypes: true })
			.filter(entry => entry.isDirectory())
			.map(entry => entry.name);
	} catch {
		return byName;
	}
	for (const dir of dirs) {
		const index = join(root, dir, "index.ts");
		try {
			readFileSync(index);
		} catch {
			continue;
		}
		const existing = byName.get(dir);
		if (existing) existing.push(dir);
		else byName.set(dir, [dir]);
	}
	return byName;
}

describe("desktop plugin ids", () => {
	test("no two desktop plugins share an entry directory name", () => {
		const names = entryDirNames(PLUGINS_DIR);
		const clashes = [...names.values()].filter(group => group.length > 1);
		expect(clashes).toEqual([]);
	});

	test("the notification centre has its own id", () => {
		const names = entryDirNames(PLUGINS_DIR);
		expect(names.has("notification-center")).toBe(true);
	});

	test("a desktop plugin id never repeats an agent plugin entry name", () => {
		const desktop = new Set(entryDirNames(PLUGINS_DIR).keys());
		const agentDirs = new Set<string>();
		const walk = (root: string): void => {
			let entries: Array<{ name: string; isDirectory(): boolean }>;
			try {
				entries = readdirSync(root, { withFileTypes: true });
			} catch {
				return;
			}
			for (const entry of entries) {
				if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
				const full = join(root, entry.name);
				try {
					readFileSync(join(full, "index.ts"));
					agentDirs.add(entry.name);
				} catch {
					// Not a plugin package root; keep descending.
				}
				walk(full);
			}
		};
		walk(CODING_PLUGINS);
		expect([...desktop].filter(name => agentDirs.has(name))).toEqual([]);
	});
});
