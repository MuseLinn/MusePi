import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { buildPluginStaticInventory } from "../src/extensibility/plugins/management/static-inventory";

const CAPABILITIES_ROOT = path.resolve(import.meta.dir, "../src/plugins/capabilities");

describe("buildPluginStaticInventory suggestedPrompts and fileViewers", () => {
	test("extracts suggestedPrompts and fileViewers from android-emulator, blender, and cad-simulation", () => {
		for (const [dirName, expectedExt, expectedSlot] of [
			["android-emulator", ".apk", "panel.tab.android-emulator"],
			["blender", ".blend", "panel.tab.blender"],
			["cad-simulation", ".step", "panel.tab.cad-viewport"],
		] as const) {
			const pluginPath = path.join(CAPABILITIES_ROOT, dirName);
			const pkg = JSON.parse(fs.readFileSync(path.join(pluginPath, "package.json"), "utf8")) as Record<
				string,
				unknown
			>;
			const inv = buildPluginStaticInventory({
				pluginPath,
				packageJson: pkg,
				isHostedSlot: () => true,
			});
			expect(inv.suggestedPrompts?.length ?? 0).toBeGreaterThanOrEqual(3);
			expect(inv.fileViewers?.some(fv => fv.panelSlot === expectedSlot && fv.extensions.includes(expectedExt))).toBe(
				true,
			);
		}
	});

	test("deduplicates plugin.json + package.json prompts and rejects invalid fileViewers entries", () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-static-inv-"));
		try {
			fs.writeFileSync(
				path.join(tmp, "plugin.json"),
				JSON.stringify({ suggestedPrompts: ["Prompt A", "  Prompt B  ", "Prompt A"] }),
				"utf8",
			);
			const inv = buildPluginStaticInventory({
				pluginPath: tmp,
				packageJson: {
					musepi: {
						suggestedPrompts: ["Prompt B", "Prompt C"],
						fileViewers: [
							{
								extensions: ["RECRAFT.JSON", ".cany", "bad/ext"],
								label: "RE & Craft",
								panelSlot: "panel.tab.re-craft",
							},
							{ extensions: [".bad"], label: "Wrong slot", panelSlot: "sidebar.footer" },
							{ extensions: [], label: "Empty", panelSlot: "panel.tab.empty" },
						],
					},
				},
				isHostedSlot: () => true,
			});
			expect(inv.suggestedPrompts).toEqual(["Prompt A", "Prompt B", "Prompt C"]);
			expect(inv.fileViewers).toEqual([
				{ extensions: [".recraft.json", ".cany"], label: "RE & Craft", panelSlot: "panel.tab.re-craft" },
			]);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
});
