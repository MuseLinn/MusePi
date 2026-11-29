import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A bundle row names an ENTRY FILE, not a package. So the resolver that decides
 * which package a file belongs to must accept a package's `components[].entry`
 * as well as its `extensions[0]`.
 *
 * When it did not, a bundle row naming a component loaded it with
 * `components: []` — the component mounted, and everything it declared
 * underneath silently never did. This is the seam that makes "one row = one
 * cordis plugin" hold for components, so it is pinned here.
 */
const MANIFEST = {
	name: "demo-family",
	version: "1.2.3",
	musepi: {
		extensions: ["./index.ts"],
		components: [
			{ id: "launch", entry: "./launch.ts", description: "launch" },
			{ id: "gui", entry: "./gui.ts", description: "gui" },
		],
	},
};

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "musepi-sibling-manifest-"));
	writeFileSync(join(root, "package.json"), JSON.stringify(MANIFEST, null, 2));
	for (const file of ["index.ts", "launch.ts", "gui.ts", "stranger.ts"]) {
		writeFileSync(join(root, file), "export function apply() {}\n");
	}
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

/**
 * Exercised through the resolver's own output: a target's `components` array is
 * non-empty exactly for a file the package owns. The resolver is exported for
 * this because the rule is about manifest ownership, not about mounting.
 */
async function resolveTarget(path: string): Promise<{ components: unknown[] }> {
	const { resolveExtensionTarget } = await import("../../src/daemon/cordis-dynamic-plugins");
	return resolveExtensionTarget(path);
}

describe("package ownership for entry files", () => {
	test("the declared entry belongs to the package", async () => {
		const target = await resolveTarget(join(root, "index.ts"));
		expect(target.components.length).toBe(2);
	});

	test("a component entry belongs to the package, with its declarations", async () => {
		const target = await resolveTarget(join(root, "launch.ts"));
		// Before the fix this was `[]`, so the component's own sub-components
		// never mounted.
		expect(target.components.length).toBe(2);
	});

	test("a file the package does not declare gets no component declarations", async () => {
		const target = await resolveTarget(join(root, "stranger.ts"));
		// It still resolves (a bare file extension is legal); what it must NOT
		// inherit is the package's component table.
		expect(target.components).toEqual([]);
	});

	test("a nested directory's entry still finds its package", async () => {
		const nested = join(root, "sub");
		mkdirSync(nested, { recursive: true });
		writeFileSync(join(nested, "index.ts"), "export function apply() {}\n");
		const target = await resolveTarget(join(nested, "index.ts"));
		expect(target.components).toEqual([]);
	});
});
