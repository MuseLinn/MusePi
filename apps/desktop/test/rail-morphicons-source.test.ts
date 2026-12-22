import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * W456: the primary rail's 产物 destination carries a selection morph pair
 * like the other primary destinations. The prboard pair is pinned by
 * pr-board-plugin.test.ts + rail-destinations.test.tsx; the artifacts
 * decoration lives inline in app.tsx, so this guards against a future edit
 * dropping it back to a static glyph. (Notifications left the rail when the
 * inbox entry was unified into the scheduled destination's menu.)
 */
describe("primary rail morphicon decorations (W456)", () => {
	const app = fs.readFileSync(path.resolve(import.meta.dir, "../src/app.tsx"), "utf8");

	it("gives artifacts a morphIcon pair", () => {
		const start = app.indexOf(`\t\tartifacts: {`);
		expect(start).toBeGreaterThan(-1);
		const block = app.slice(start, start + 520);
		expect(block).toContain("morphIcon:");
		expect(block).toMatch(/morphIcon:\s*\{\s*idle:\s*\w+,\s*current:\s*\w+\s*\}/);
	});

	it("resolves the plugin-registered prboard pair through the host table", () => {
		const plugins = fs.readFileSync(path.resolve(import.meta.dir, "../src/lib/rail-destinations.ts"), "utf8");
		expect(plugins).toContain("prboard:");
		expect(plugins).toContain("GitPullRequestArrow");
	});
});
