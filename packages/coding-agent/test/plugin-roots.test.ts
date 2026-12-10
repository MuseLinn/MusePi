import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { discoverBundledPluginPaths } from "../src/discovery/builtin";
import { FIRST_PARTY_PLUGIN_ENTRY_GLOBS, FIRST_PARTY_PLUGIN_ROOTS } from "../src/extensions/plugin-roots";

/**
 * A promoted plugin must stay discoverable.
 *
 * The regression this pins: `ui-brand`, `ui-seasonal-touches` and
 * `ui-settings-shortcuts` were moved from `apps/desktop/src/plugins` into
 * `packages/client`, and NOTHING was told about the new root. Discovery found 94
 * entries and zero from `packages/client`, so the three packages compiled but
 * never registered — `extensions.list` returned nothing for their seats, and the
 * GUI rendered an empty row where the seasonal toggle used to be. The build
 * passed and the dist manifest still declared the components, which is why it went
 * unnoticed.
 *
 * Two failure modes are covered, because the first alone would not have caught it:
 *
 * - the shared root list still names every tree a promoted package can live in;
 * - the REAL repository is walked and the promoted packages are actually found —
 *   a roots list nobody applies, or a path that resolves one level short, passes
 *   the first check and fails this one.
 */

describe("first-party plugin roots", () => {
	test("names the promoted-package root", () => {
		expect(FIRST_PARTY_PLUGIN_ROOTS).toContain("packages/client");
	});

	test("every root has a matching entry glob, and vice versa", () => {
		// Discovery reads directories, the catalog generator reads globs. A root in
		// one but not the other is the same bug wearing a quieter face.
		for (const root of FIRST_PARTY_PLUGIN_ROOTS) {
			const covered = FIRST_PARTY_PLUGIN_ENTRY_GLOBS.some(glob => glob.startsWith(root));
			expect({ root, covered }).toEqual({ root, covered: true });
		}
		for (const glob of FIRST_PARTY_PLUGIN_ENTRY_GLOBS) {
			const covered = FIRST_PARTY_PLUGIN_ROOTS.some(root => glob.startsWith(root));
			expect({ glob, covered }).toEqual({ glob, covered: true });
		}
	});

	test("the real tree discovers the packages promoted into packages/client", async () => {
		// Read the directory rather than hard-coding the three names: a fourth
		// promoted package must be covered by this test the day it lands.
		const repoRoot = path.resolve(import.meta.dir, "../../..");
		const clientDir = path.join(repoRoot, "packages", "client");
		const promoted = (await fs.readdir(clientDir, { withFileTypes: true }))
			.filter(entry => entry.isDirectory())
			.map(entry => entry.name);

		const discovered = (await discoverBundledPluginPaths({ scope: "all" })).map(entry => entry.replaceAll("\\", "/"));
		const foundInClient = discovered.filter(entry => entry.includes("packages/client/"));

		// A promoted package declares itself with a `musepi` manifest; only those are
		// plugins, and only those must appear. `packages/client` also holds shared
		// libraries (locale, ui-primitives) that are not plugins.
		const pluginNames: string[] = [];
		for (const name of promoted) {
			const manifest = path.join(clientDir, name, "package.json");
			try {
				const pkg = JSON.parse(await fs.readFile(manifest, "utf8")) as { musepi?: unknown };
				if (pkg.musepi !== undefined) pluginNames.push(name);
			} catch {
				// No manifest: not a package.
			}
		}

		expect(pluginNames.length).toBeGreaterThan(0);
		const missing = pluginNames.filter(
			name => !foundInClient.some(entry => entry.includes(`packages/client/${name}/`)),
		);
		expect(missing).toEqual([]);
	});
});
