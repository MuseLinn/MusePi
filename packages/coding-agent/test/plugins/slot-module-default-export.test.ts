import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..", "..");
const PLUGIN_ROOTS = [
	join(REPO_ROOT, "apps", "desktop", "src", "plugins"),
	join(REPO_ROOT, "packages", "client-core", "src", "plugins"),
];

/**
 * A slot contributor that does not default-export its component fails
 * SILENTLY: the slot host imports the module and finds `undefined`, so the
 * seat stays empty with no error anywhere. That is how the notification inbox
 * opened as a blank page once.
 *
 * So: every `slots.register({ moduleUrl })` must point at a module whose
 * default export exists.
 */
function contributedModules(indexSource: string): string[] {
	const out: string[] = [];
	for (const match of indexSource.matchAll(/register\(\{([\s\S]*?)\}\)/g)) {
		const body = match[1] ?? "";
		const moduleUrl = /\bmoduleUrl:\s*"([^"]+)"/.exec(body)?.[1];
		if (moduleUrl) out.push(moduleUrl);
	}
	return out;
}

describe("slot contributors export a component", () => {
	const roots = PLUGIN_ROOTS.filter(root => {
		try {
			return statSync(root).isDirectory();
		} catch {
			return false;
		}
	});

	test("every registered moduleUrl names a module with a default export", () => {
		const missing: string[] = [];
		for (const root of roots) {
			for (const dir of readdirSync(root)) {
				const index = join(root, dir, "index.ts");
				let source: string;
				try {
					source = readFileSync(index, "utf8");
				} catch {
					continue;
				}
				for (const moduleUrl of contributedModules(source)) {
					if (!moduleUrl.startsWith("./")) continue;
					const file = join(root, dir, moduleUrl);
					let mod: string;
					try {
						mod = readFileSync(file, "utf8");
					} catch {
						missing.push(`${dir}${moduleUrl} (file missing)`);
						continue;
					}
					// Both spellings are legitimate: `export default X` and the
					// re-export form `export { X as default } from "..."`.
					if (!/export\s+default\s|as\s+default\s*\}/.test(mod)) missing.push(`${dir}${moduleUrl}`);
				}
			}
		}
		expect(missing).toEqual([]);
	});
});
