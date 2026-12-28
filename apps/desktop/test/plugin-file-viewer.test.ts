import { beforeEach, describe, expect, test } from "bun:test";
import { resetPanelTabPatternsForTest, resolvePanelTabForPath } from "@musepi/client-core/src/lib/resource-tabs";
import type { PluginStaticInventory } from "@musepi/pi-wire";
import { listFileViewers, resetFileViewers, subscribeFileViewers, VIEWER_PRIORITY } from "../src/lib/file-viewers";
import { registerPluginFileViewers } from "../src/lib/plugin-file-viewer";

function makeDeclared(fileViewers: NonNullable<PluginStaticInventory["fileViewers"]>): PluginStaticInventory {
	return {
		manifests: ["musepi-cordis"],
		counts: {
			skills: 0,
			agents: 0,
			rules: 0,
			commands: 0,
			mcpServers: 0,
			hooks: 0,
			extensions: 1,
			slots: 1,
			uiModules: 0,
			assets: 0,
		},
		items: {
			skills: [],
			agents: [],
			rules: [],
			commands: [],
			mcpServers: [],
			hooks: [],
			extensions: ["./index.ts"],
			slots: [],
			uiModules: [],
			assets: [],
		},
		dynamicSlotCalls: 0,
		fileViewers,
	};
}

describe("registerPluginFileViewers", () => {
	beforeEach(() => {
		resetFileViewers();
		resetPanelTabPatternsForTest();
	});

	test("registers binary viewers at override priority, text viewers at fallback, skips disabled plugins, and cleans up", () => {
		let notifications = 0;
		const unsubscribe = subscribeFileViewers(() => {
			notifications += 1;
		});

		const dispose = registerPluginFileViewers([
			{
				name: "musepi-re-craft-studio",
				enabled: true,
				declared: makeDeclared([
					{ extensions: [".recraft.json", ".cany"], label: "逆向复现工作台", panelSlot: "panel.tab.re-craft" },
				]),
			},
			{
				name: "musepi-blender",
				enabled: false,
				declared: makeDeclared([{ extensions: [".blend"], label: "Blender", panelSlot: "panel.tab.blender" }]),
			},
		]);

		expect(notifications).toBeGreaterThanOrEqual(2);
		expect(resolvePanelTabForPath("out/demo.recraft.json")).toBe("ext:panel.tab.re-craft");
		expect(resolvePanelTabForPath("captures/app.cany")).toBe("ext:panel.tab.re-craft");
		expect(resolvePanelTabForPath("scenes/hero.blend")).toBe("files");

		const viewers = listFileViewers();
		const cany = viewers.find(v =>
			v.matches({
				name: "app.cany",
				path: "captures/app.cany",
				size: 0,
				bytes: new Uint8Array(new ArrayBuffer(0)),
				ext: "cany",
			}),
		);
		const recraftJson = viewers.find(v =>
			v.matches({
				name: "demo.recraft.json",
				path: "out/demo.recraft.json",
				size: 0,
				bytes: new Uint8Array(new ArrayBuffer(0)),
				ext: "json",
			}),
		);
		expect(cany?.priority).toBe(VIEWER_PRIORITY.override);
		expect(recraftJson?.priority).toBe(VIEWER_PRIORITY.fallback);

		dispose();
		unsubscribe();
		expect(resolvePanelTabForPath("captures/app.cany")).toBe("files");
		expect(listFileViewers()).toHaveLength(0);
	});
});
