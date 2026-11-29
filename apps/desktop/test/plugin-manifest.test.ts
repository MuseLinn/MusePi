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
import {
	declaresSurface,
	type ManifestDeclaration,
	mergeDeclarations,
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
	});
});

/** The build manifest's surface row for the shipped bot destination plugin is
 *  produced from the same source the collector gates on, so a plugin written in
 *  the documented form is never skipped. */
describe("build manifest surfaces", () => {
	it("records a destination declared through the namespaced form", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "surfaces-"));
		try {
			const pluginRoot = path.join(dir, "bot-lane");
			await fs.mkdir(pluginRoot, { recursive: true });
			const entry = path.join(pluginRoot, "index.ts");
			await fs.writeFile(
				entry,
				`export function apply(ctx) {
					ctx.destinations.register({ id: "bot", label: "Bot", icon: "robot-2", panelId: "bot" });
				}
				export const name = "bot-lane";`,
				"utf8",
			);
			// Same read the build does: the entry module's own source.
			const source = await Bun.file(entry).text();
			expect(declaresSurface(source, "registerDestination")).toBe(true);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});
