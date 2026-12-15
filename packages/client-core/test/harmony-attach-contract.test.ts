import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Contract: the native composer bar can attach files (HarmonyOS).
 *
 * The shell presents the system document picker itself on the paperclip
 * tap, reads the picks, and pushes them to the page as base64; the page
 * rebuilds Files and runs its normal addFiles chain (image previews,
 * uploads, count badge) — no second attachment path.
 *
 * Why not the page's <input type="file">: ArkWeb only surfaces its file
 * selector for a trusted tap on the input. A JS click() dispatched from
 * a native intent (runJavaScript) does not count and silently opens
 * nothing — verified on device (W312). The handler registration
 * (.onShowFileSelector) is therefore absent by design; these assertions
 * pin both halves of the replacement wiring and its absence.
 */
const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const INDEX = readFileSync(join(HARMONY, "entry/src/main/ets/pages/Index.ets"), "utf8");
const COMPOSER = readFileSync(join(import.meta.dir, "../src/components/shell/Composer.tsx"), "utf8");
const STRINGS_ZH = readFileSync(join(HARMONY, "entry/src/main/resources/base/element/string.json"), "utf8");
const STRINGS_EN = readFileSync(join(HARMONY, "entry/src/main/resources/en_US/element/string.json"), "utf8");
const SCRIPT = readFileSync(join(HARMONY, "scripts/lucide-to-fill.ts"), "utf8");

describe("the native bar offers attach", () => {
	test("the paperclip button presents the picker from the shell", () => {
		expect(INDEX).toContain("Image($r('app.media.composer_attach'))");
		expect(INDEX).toContain("void this.presentAttachPicker();");
		expect(INDEX).toContain(".accessibilityText($r('app.string.composer_attach_a11y'))");
		expect(INDEX).not.toContain("composerIntent('attach'");
	});

	test("the icon is generated fill geometry, both locales labelled", () => {
		expect(SCRIPT).toContain('name: "composer_attach"');
		expect(SCRIPT).toContain('lucide: "paperclip"');
		expect(existsSync(join(HARMONY, "entry/src/main/resources/base/media/composer_attach.svg"))).toBe(true);
		expect(STRINGS_ZH).toContain('"name": "composer_attach_a11y"');
		expect(STRINGS_EN).toContain('"name": "composer_attach_a11y"');
	});
});

describe("the shell presents the picker and pushes files", () => {
	test("presentAttachPicker reads picks and pushes base64 items", () => {
		const start = INDEX.indexOf("private async presentAttachPicker()");
		expect(start).toBeGreaterThan(-1);
		const block = INDEX.slice(start, start + 2600);
		expect(block).toContain("new picker.DocumentViewPicker(ctx)");
		expect(block).toContain("docPicker.select(options)");
		expect(block).toContain("window.__musepiAttachFiles && window.__musepiAttachFiles(");
		expect(INDEX).toContain("import { fileIo as fs, picker } from '@kit.CoreFileKit';");
	});

	test("no file-selector callback is registered (synthetic clicks never fire it)", () => {
		expect(INDEX).not.toContain(".onShowFileSelector(");
		expect(INDEX).not.toContain("handleFileList");
	});

	test("reads are size-capped and failures log instead of vanishing", () => {
		const start = INDEX.indexOf("private async readAttachFile(");
		expect(start).toBeGreaterThan(-1);
		const block = INDEX.slice(start, start + 1400);
		expect(block).toContain("ATTACH_MAX_BYTES");
		expect(block).toContain("attach read failed");
		expect(block).toContain("await fs.open(uri");
	});
});

describe("the page rebuilds Files from the push", () => {
	test("the composer registers the push handler and feeds addFiles", () => {
		const start = COMPOSER.indexOf("__musepiAttachFiles =");
		expect(start).toBeGreaterThan(-1);
		const block = COMPOSER.slice(start, start + 1200);
		expect(block).toContain("new File([bytes]");
		expect(block).toContain("void addFiles(picked);");
		expect(COMPOSER).not.toContain('intent.type === "attach"');
	});
});
