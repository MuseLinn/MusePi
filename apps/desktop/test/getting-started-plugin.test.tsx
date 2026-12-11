import "./happy-dom-shim";
import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { buildPlugins } from "../scripts/build-plugins";
import { declaresSurface, parseDeclaredSlots } from "../scripts/plugin-manifest";
import { apply, name } from "../src/plugins/getting-started/index";

/**
 * The getting-started plugin contributes ONLY the floating panel's content
 * slot: the rail capsule, its popover anchoring and its visibility are
 * host-owned, and there is deliberately NO rail destination — a destination
 * would displace the second-tier session column to show a checklist, the
 * wrong weight for a popover-shaped feature. These contracts pin the single
 * registration, the build-manifest row that lets the host serve the panel
 * without an on-demand compile, and the absence of a destination. Panel and
 * capsule behaviour live in `getting-started-panel.test.tsx` and
 * `getting-started-capsule.test.tsx`.
 */

const PLUGIN_DIR = path.resolve(import.meta.dir, "../src/plugins/getting-started");
const APP_SRC = path.resolve(import.meta.dir, "../src");
const INDEX_SOURCE = fs.readFileSync(path.join(PLUGIN_DIR, "index.ts"), "utf8");

function fakeCtx() {
	const components: unknown[] = [];
	return {
		components,
		ctx: {
			slots: { register: (c: unknown) => components.push(c) },
		},
	};
}

describe("getting-started plugin", () => {
	it("registers only the floating panel seat — no rail destination", () => {
		const { ctx, components } = fakeCtx();
		apply(ctx as never);
		expect(components).toEqual([expect.objectContaining({ slot: "sidebar.panel.gettingStarted" })]);
		// The ctx surface has no destinations service at all: registering one
		// would throw here, which is exactly the shape being pinned.
		expect((ctx as { destinations?: unknown }).destinations).toBeUndefined();
	});

	it("names itself for the plugin list", () => {
		expect(name).toBe("musepi-getting-started");
	});

	it("declares a moduleUrl so the build compiles the panel into the manifest", () => {
		const row = parseDeclaredSlots(INDEX_SOURCE).find(entry => entry.slot === "sidebar.panel.gettingStarted");
		expect(row !== undefined).toBe(true);
		expect(row?.moduleUrl).toBe("./panel.tsx");
	});

	it("declares no destination surface for the build to record", () => {
		expect(declaresSurface(INDEX_SOURCE, "registerDestination")).toBe(false);
	});

	it("compiles into a manifest row under the entry that declares it", async () => {
		// The real files, copied into a fixture tree: the manifest is the only
		// thing the daemon reads, so a row missing here is a panel that never
		// mounts and never errors.
		const root = await fs.mkdtempSync(path.join(os.tmpdir(), "getting-started-build-"));
		const pluginRoot = path.join(root, "plugins", "getting-started");
		try {
			await fs.mkdirSync(pluginRoot, { recursive: true });
			// The panel implementation lives with the host components (the slot
			// re-exports it), so the fixture carries it — and the shared popup it
			// renders its overflow menu through — at the path the re-export
			// resolves to: <root>/components/.
			await fs.mkdirSync(path.join(root, "components"), { recursive: true });
			for (const shared of ["GettingStartedPanel.tsx", "MenuPopup.tsx"]) {
				await fs.copyFileSync(path.join(APP_SRC, "components", shared), path.join(root, "components", shared));
			}
			// Mirror the desktop's isolated workspace links so bare @musepi
			// imports resolve the same modules the real build sees.
			const workspaceModules = path.resolve(APP_SRC, "..", "node_modules", "@musepi");
			const fixtureModules = path.join(root, "node_modules", "@musepi");
			await fs.mkdirSync(fixtureModules, { recursive: true });
			for (const entry of await fs.readdirSync(workspaceModules)) {
				await fs.symlinkSync(
					path.join(workspaceModules, entry),
					path.join(fixtureModules, entry),
					process.platform === "win32" ? "junction" : "dir",
				);
			}
			for (const file of ["index.ts", "panel.tsx", "package.json"]) {
				await fs.copyFileSync(path.join(PLUGIN_DIR, file), path.join(pluginRoot, file));
			}
			const { manifestPath } = await buildPlugins({
				pluginsDir: path.join(root, "plugins"),
				bundledDir: path.join(root, "no-bundled-plugins"),
				outDir: path.join(root, "out"),
			});
			const manifest = (await Bun.file(manifestPath).json()) as {
				surfaces: Record<string, { destinations?: boolean }>;
				declarations: Record<string, Array<{ slot: string; file: string }>>;
			};
			const entryKey = path.join(pluginRoot, "index.ts").split(path.sep).join("/");
			expect(manifest.surfaces[entryKey]?.destinations).toBeFalsy();
			const rows = manifest.declarations[entryKey] ?? [];
			expect(rows.map(row => row.slot)).toEqual(["sidebar.panel.gettingStarted"]);
			expect(rows[0]?.file).toBe("getting-started-panel.js");
		} finally {
			await fs.rmSync(root, { recursive: true, force: true });
		}
	});
});
