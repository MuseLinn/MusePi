/**
 * Guards the build manifest the daemon assembles every plugin surface from.
 *
 * The failure this pins is silent by construction: a surface missing from the
 * manifest never mounts, and nothing errors. `browser.host` vanished this way
 * (a plugin's second surface replaced the first), so the test drives the real
 * `index.ts` sources of the shipped plugins instead of a hand-written fixture.
 */
import { describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { buildPlugins } from "../scripts/build-plugins";
import {
	declaresSurface,
	type ManifestDeclaration,
	mergeDeclarations,
	parseDeclaredDestinations,
	parseDeclaredSlots,
	SURFACE_CALL_PATHS,
} from "../scripts/plugin-manifest";

const appRoot = path.resolve(import.meta.dir, "..");

async function declare(pluginDir: string): Promise<ManifestDeclaration[]> {
	const root = path.join(appRoot, pluginDir);
	const source = await Bun.file(path.join(root, "index.ts")).text();
	const declared = parseDeclaredSlots(source);
	const surfaces = [...new Set(declared.map(row => row.moduleUrl))];
	let merged: ManifestDeclaration[] = [];
	for (const moduleUrl of surfaces) {
		const relative = moduleUrl.replace(/^\.\//, "");
		merged = mergeDeclarations(merged, declared, {
			relative,
			file: `${path.basename(pluginDir)}-${path.basename(relative, ".tsx")}.js`,
		});
	}
	return merged;
}

describe("plugin build manifest", () => {
	it("keeps every surface of a plugin that declares more than one", async () => {
		const rows = await declare("src/plugins/browser-ui");
		// The persistent host and the pane are separate surfaces of one plugin;
		// the host is what puts a <webview> on screen at all.
		expect(rows.map(row => row.slot).sort()).toEqual(["browser.host", "panel.tab.browser"]);
		expect(rows.find(row => row.slot === "browser.host")?.file).toBe("browser-ui-host.js");
	});

	it("carries availability through, so an on-demand tab stays off the rail", async () => {
		const rows = await declare("../../packages/coding-agent/src/plugins/workspace/compaction-summary");
		expect(rows).toEqual([
			{
				slot: "panel.tab.compaction",
				file: "compaction-summary-summary-panel.js",
				label: "压缩摘要",
				order: 20,
				availability: "on-demand",
			},
		]);
	});

	it("keeps one dock entry per pill, with its id and order", async () => {
		const rows = await declare("../../packages/coding-agent/src/plugins/style/stats-pills");
		expect(
			rows.filter(row => row.slot === "conversation.composer.dock").map(row => ({ id: row.id, order: row.order })),
		).toEqual([
			{ id: "activity", order: 0 },
			{ id: "usage", order: 1 },
		]);
	});

	it("lifts key and entryKinds so keyed dispatch survives the manifest path", () => {
		const declared = parseDeclaredSlots(
			`ctx.slots.register({ slot: "main", key: "conversation", entryKinds: ["user"], moduleUrl: "./page.tsx" });`,
		);
		expect(declared).toEqual([{ slot: "main", moduleUrl: "./page.tsx", key: "conversation", entryKinds: ["user"] }]);
		const merged = mergeDeclarations(undefined, declared, { relative: "page.tsx", file: "page.js" });
		expect(merged).toEqual([{ slot: "main", file: "page.js", key: "conversation", entryKinds: ["user"] }]);
	});

	it("keeps the file-workspace panel tab declared in the build manifest", async () => {
		const rows = await declare("src/plugins/file-workspace");
		expect(rows).toEqual([
			{
				slot: "panel.tab.files",
				file: "file-workspace-page.js",
				label: "文件",
				availability: "always",
			},
		]);
	});

	it("drops a declaration whose module does not belong to the surface being built", () => {
		const declared = parseDeclaredSlots(
			`ctx.slots.register({ slot: "a.one", moduleUrl: "./one.tsx" });\n` +
				`ctx.slots.register({ slot: "a.two", moduleUrl: "./two.tsx" });`,
		);
		const merged = mergeDeclarations(undefined, declared, { relative: "two.tsx", file: "two.js" });
		expect(merged.map(row => row.slot)).toEqual(["a.two"]);
	});
});

/**
 * A surface the build says a plugin has not declared is one the daemon skips
 * at load time, so the plugin's contribution disappears with no error. The
 * documented call form is the namespaced one, `ctx.destinations.register(...)`,
 * whose property is the bare `register` — a check written against the method
 * name alone records `false` and the destination never reaches the GUI.
 */
describe("plugin surface detection", () => {
	it("sees the namespaced call form plugins are documented to write", () => {
		const source = `
			export function apply(ctx) {
				ctx.destinations.register({
					id: "bot",
					label: "rail bot",
					icon: "robot-2",
				});
			}
		`;
		expect(declaresSurface(source, "registerDestination")).toBe(true);
	});

	it("still sees the flat form", () => {
		expect(declaresSurface(`pi.registerDestination({ id: "bot" });`, "registerDestination")).toBe(true);
	});

	it("says no for a plugin that registers no destination", () => {
		// The guard that makes the cases above meaningful: a detector that
		// answered true for everything would pass them and gate nothing.
		expect(
			declaresSurface(`ctx.slots.register({ slot: "a.one", moduleUrl: "./one.tsx" });`, "registerDestination"),
		).toBe(false);
		expect(declaresSurface("export function apply() {}", "registerDestination")).toBe(false);
	});

	it("does not mistake a longer method name for the verb", () => {
		// `registerDestinationView` must not satisfy `registerDestination`, or a
		// plugin declaring a different surface would be listed as this one.
		expect(declaresSurface(`pi.registerDestinationView({ id: "bot" });`, "registerDestination")).toBe(false);
	});

	it("maps each surface-gated verb to the call paths it is actually reached through", () => {
		// Three of the five are not derivable from the method name, which is why
		// the table is written down: `tools.registerView` renames the verb,
		// `skins.register` and `destinations.register` move it into the
		// namespace, and `registerStatusBarSegment` has no namespaced form.
		expect(SURFACE_CALL_PATHS.registerDestination).toEqual(["registerDestination", "destinations.register"]);
		expect(SURFACE_CALL_PATHS.registerToolView).toEqual(["registerToolView", "tools.registerView"]);
		expect(SURFACE_CALL_PATHS.registerScrollbarSkin).toEqual(["registerScrollbarSkin", "skins.register"]);
		expect(SURFACE_CALL_PATHS.registerStatusBarSegment).toEqual(["registerStatusBarSegment"]);
		for (const [verb, paths] of Object.entries(SURFACE_CALL_PATHS)) {
			for (const path of paths) {
				expect(declaresSurface(`ctx.somewhere.${path}({});`, verb as keyof typeof SURFACE_CALL_PATHS)).toBe(true);
			}
		}
		expect(SURFACE_CALL_PATHS.registerMarkdownBlock).toEqual([
			"registerMarkdownBlock",
			"slots.registerMarkdownBlock",
		]);
	});
});

describe("declared destinations", () => {
	it("lifts the real bot-lane destination, including fields after the nested morphIcon", async () => {
		const source = await Bun.file(path.join(appRoot, "src", "plugins", "bot-lane", "index.ts")).text();
		expect(parseDeclaredDestinations(source)).toEqual([
			{
				id: "bot",
				label: "rail bots",
				icon: "robot",
				morphIcon: { idle: "bot", current: "bot" },
				panelId: "bot",
				keepsLane: true,
				order: 5,
			},
		]);
	});

	it("lifts the real pr-board destination and the flat registerDestination form", async () => {
		const source = await Bun.file(path.join(appRoot, "src", "plugins", "pr-board", "index.ts")).text();
		expect(parseDeclaredDestinations(source)).toEqual([
			{
				id: "prboard",
				label: "settings.prBoard",
				icon: "git-pull-request",
				morphIcon: { idle: "prboard", current: "prboard" },
				order: 30,
			},
		]);
		expect(
			parseDeclaredDestinations(
				`pi.registerDestination({ id: "x", label: "X", icon: "star", order: -2, keepsLane: true });`,
			),
		).toEqual([{ id: "x", label: "X", icon: "star", keepsLane: true, order: -2 }]);
	});

	it("ignores commented-out examples and runtime-computed registrations", () => {
		expect(
			parseDeclaredDestinations(`
				// ctx.destinations.register({ id: "commented", label: "no", icon: "star" });
				/* ctx.destinations.register({ id: "block", label: "no", icon: "star" }); */
				export function apply(ctx: any, id: string) {
					ctx.destinations.register({ id, label: "runtime", icon: "star" });
				}
			`),
		).toEqual([]);
	});
});

/**
 * The manifest is the only thing the daemon reads, so the real pass has to be
 * the thing under test: a destination missing from it never mounts and never
 * errors, which is the failure this capability exists to prevent. Asserting on
 * the detector alone would keep passing while the manifest said `false`.
 */
describe("build manifest surfaces", () => {
	it("records a destination declared through the namespaced form", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "build-plugins-"));
		try {
			// A plugin the build will visit (it declares a component) written in
			// the documented namespaced form only.
			const pluginRoot = path.join(root, "plugins", "bot-lane");
			await fs.mkdir(path.join(pluginRoot, "ui"), { recursive: true });
			await fs.writeFile(
				path.join(pluginRoot, "index.ts"),
				[
					"export function apply(ctx: any) {",
					'	ctx.slots.register({ slot: "sidebar.panel.bot", moduleUrl: "./ui/panel.tsx", label: "Bot" });',
					'	ctx.destinations.register({ id: "bot", label: "Bot", icon: "robot-2", panelId: "bot" });',
					"}",
					'export const name = "bot-lane";',
					"export const inject: string[] = [];",
				].join("\n"),
				"utf8",
			);
			await fs.writeFile(
				path.join(pluginRoot, "ui", "panel.tsx"),
				"export default function Panel() { return null; }\n",
				"utf8",
			);

			// A plugin with no UI declaration is still recorded as scanned, so the
			// daemon's collectors do not mount its module graph for nothing.
			const plainRoot = path.join(root, "plugins", "plain-tool");
			await fs.mkdir(plainRoot, { recursive: true });
			await fs.writeFile(path.join(plainRoot, "index.ts"), "export function apply() {}\n", "utf8");
			const outDir = path.join(root, "out");
			const { manifestPath } = await buildPlugins({
				pluginsDir: path.join(root, "plugins"),
				// No bundled plugins in this fixture; the build must tolerate that.
				bundledDir: path.join(root, "no-bundled-plugins"),
				outDir,
			});

			// The file the daemon actually reads, not a helper's return value.
			const manifest = (await Bun.file(manifestPath).json()) as {
				surfaces: Record<string, { destinations?: boolean; skins?: boolean }>;
				declarations: Record<string, Array<{ slot: string }>>;
				destinations?: Record<
					string,
					Array<{ id: string; label: string; icon: string; panelId?: string; order?: number }>
				>;
			};
			const entryKey = path.join(pluginRoot, "index.ts").split(path.sep).join("/");
			expect(manifest.surfaces[entryKey]?.destinations).toBe(true);
			// The destination descriptor is lifted into the manifest so the light
			// nav response never has to load the plugin to read it.
			expect(manifest.destinations?.[entryKey]).toEqual([
				{ id: "bot", label: "Bot", icon: "robot-2", panelId: "bot" },
			]);
			// The component itself is still compiled and declared: the destination
			// did not come at the price of the panel it owns.
			expect(manifest.declarations[entryKey]?.map(row => row.slot)).toEqual(["sidebar.panel.bot"]);
			const plainKey = path.join(plainRoot, "index.ts").split(path.sep).join("/");
			expect(manifest.surfaces[plainKey]).toEqual({
				toolViews: false,
				widgets: false,
				markdownBlocks: false,
				statusBar: false,
				skins: false,
				uiThemes: false,
				destinations: false,
			});
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	it("records markdown-block surfaces and known-empty rows for plugins with no UI", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "build-plugins-"));
		try {
			const mdRoot = path.join(root, "plugins", "md-demo");
			await fs.mkdir(path.join(mdRoot, "ui"), { recursive: true });
			await fs.writeFile(
				path.join(mdRoot, "index.ts"),
				[
					"export const name = 'md-demo';",
					"export const inject = ['slots'] as const;",
					"export function apply(ctx: any) {",
					'	ctx.slots.registerMarkdownBlock({ kind: "demo", label: "Demo", moduleUrl: "./ui/block.tsx" });',
					"}",
				].join("\n"),
				"utf8",
			);
			await fs.writeFile(
				path.join(mdRoot, "ui", "block.tsx"),
				"export default function Block() { return null; }\n",
				"utf8",
			);
			const plainRoot = path.join(root, "plugins", "plain");
			await fs.mkdir(plainRoot, { recursive: true });
			await fs.writeFile(
				path.join(plainRoot, "index.ts"),
				"export const name = 'plain';\nexport function apply() {}\n",
				"utf8",
			);

			const outDir = path.join(root, "out");
			const { manifestPath } = await buildPlugins({
				pluginsDir: path.join(root, "plugins"),
				bundledDir: path.join(root, "no-bundled-plugins"),
				packagePluginsDir: path.join(root, "no-package-plugins"),
				outDir,
			});
			const manifest = (await Bun.file(manifestPath).json()) as {
				surfaces: Record<string, { markdownBlocks?: boolean; destinations?: boolean }>;
				declarations: Record<string, Array<{ slot: string }>>;
			};
			const mdKey = path.join(mdRoot, "index.ts").split(path.sep).join("/");
			expect(manifest.surfaces[mdKey]?.markdownBlocks).toBe(true);
			const plainKey = path.join(plainRoot, "index.ts").split(path.sep).join("/");
			expect(manifest.declarations[plainKey]).toEqual([]);
			expect(manifest.surfaces[plainKey]).toMatchObject({
				toolViews: false,
				widgets: false,
				statusBar: false,
				skins: false,
				uiThemes: false,
				destinations: false,
				markdownBlocks: false,
			});
			expect(declaresSurface("ctx.ui.theme({ id: 'x', label: 'X' })", "registerUiTheme")).toBe(true);
			expect(declaresSurface("export function apply() {}", "registerUiTheme")).toBe(false);
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});
});
