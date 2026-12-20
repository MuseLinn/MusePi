/**
 * The capability center keeps a local mirror of the product-skills plugin's
 * skill list (the browser bundle must not import the agent package). A drifted
 * mirror silently changes what the UI calls "built-in": a shipped skill looks
 * user-installed (uninstall button appears) or a user skill looks built-in
 * (uninstall blocked). The plugin list, its `skills/` directory, and the UI
 * mirror are one contract, so they are compared from source.
 */
import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

const appRoot = path.resolve(import.meta.dir, "..");
const repoRoot = path.resolve(appRoot, "..", "..");

function namesIn(source: string): string[] {
	const match = /PRODUCT_SKILL_NAMES[^=]*=\s*\[([^\]]*)\]/.exec(source);
	if (!match) throw new Error("PRODUCT_SKILL_NAMES array not found");
	return [...match[1]!.matchAll(/"([^"]+)"/g)].map(entry => entry[1]!);
}

async function read(relative: string): Promise<string> {
	return Bun.file(path.join(repoRoot, relative)).text();
}

describe("product skill inventory", () => {
	it("keeps the capability center mirror equal to the plugin list", async () => {
		const plugin = namesIn(await read("packages/coding-agent/src/plugins/prompt/product-skills/index.ts"));
		const gui = namesIn(await read("packages/client/ui-plugin-market/src/client/CapabilityCenter.tsx"));
		expect(gui).toEqual(plugin);
	});

	it("matches the actual skill directories inside musepi-product-skills", async () => {
		const plugin = namesIn(await read("packages/coding-agent/src/plugins/prompt/product-skills/index.ts"));
		const skillsDir = path.join(repoRoot, "packages/coding-agent/src/plugins/prompt/product-skills/skills");
		const dirs = fs
			.readdirSync(skillsDir, { withFileTypes: true })
			.filter(entry => entry.isDirectory())
			.map(entry => entry.name)
			.sort();
		expect([...plugin].sort()).toEqual(dirs);
	});

	it("does not list a maintainer-only skill as shipped", async () => {
		const plugin = namesIn(await read("packages/coding-agent/src/plugins/prompt/product-skills/index.ts"));
		expect(plugin).not.toContain("musepi-contributing");
	});

	it("removes the legacy bundled-skills directory", () => {
		expect(fs.existsSync(path.join(repoRoot, "packages/coding-agent/src/bundled-skills"))).toBe(false);
	});
});
