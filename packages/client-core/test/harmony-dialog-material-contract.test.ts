import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Contract: every native popup surface carries the immersive material.
 *
 * Official basis (组件适配沉浸光感): popup-class components take the thick
 * end of the ladder — dialogs default to ULTRA_THICK under the app-level
 * switch, sheets take an explicit SheetOptions.systemMaterial. Three
 * surfaces exist in this shell and self-drawn dialogs do not:
 *  - promptAction.showDialog (row-delete confirm, Index) — system-rendered,
 *    options carry systemMaterial explicitly;
 *  - UIContext.showAlertDialog (clear-data confirm, MuseSettings) — same;
 *  - the two bindSheet panels — SheetOptions.systemMaterial (THICK).
 * The app-level switch (`ohos.arkui.UIMaterial.state=enable` in
 * module.json5) is what makes Toast/system pickers immersive by default;
 * per-call materials keep the two confirm dialogs immersive even if that
 * switch is ever turned down.
 */
const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const INDEX = readFileSync(join(HARMONY, "entry/src/main/ets/pages/Index.ets"), "utf8");
const SETTINGS = readFileSync(join(HARMONY, "entry/src/main/ets/components/MuseSettings.ets"), "utf8");
const MODULE_JSON5 = readFileSync(join(HARMONY, "entry/src/main/module.json5"), "utf8");

describe("the immersive switch and surfaces", () => {
	test("the app-level immersive switch is enabled for the entry module", () => {
		expect(MODULE_JSON5).toContain('"name": "ohos.arkui.UIMaterial.state"');
		expect(MODULE_JSON5).toContain('"value": "enable"');
	});

	test("sheet panels carry the immersive material (THICK, shadow on)", () => {
		expect(INDEX).toContain("systemMaterial: this.sheetMaterial()");
		expect(INDEX).toContain("style: uiMaterial.ImmersiveStyle.THICK");
		expect(INDEX).toContain("applyShadow: true");
	});

	test("the delete confirm states its dialog material explicitly", () => {
		const start = INDEX.indexOf("getPromptAction().showDialog({");
		expect(start).toBeGreaterThan(-1);
		expect(INDEX.slice(start, start + 500)).toContain("systemMaterial: this.dialogMaterial(),");
		expect(INDEX).toContain("style: uiMaterial.ImmersiveStyle.ULTRA_THICK");
	});

	test("the clear-data alert states its dialog material explicitly", () => {
		const start = SETTINGS.indexOf("showAlertDialog({");
		expect(start).toBeGreaterThan(-1);
		expect(SETTINGS.slice(start, start + 500)).toContain("systemMaterial: this.dialogMaterial(),");
		expect(SETTINGS).toContain("style: uiMaterial.ImmersiveStyle.ULTRA_THICK");
	});
});
