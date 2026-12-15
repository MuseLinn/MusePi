import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Contract: the native composer bar can attach files.
 *
 * The bar's attach button sends an `attach` composer intent; the page
 * opens its always-mounted file input, ArkWeb surfaces the pick
 * through `onShowFileSelector`, the shell answers with the system
 * document picker, and the chosen URIs flow back into the page's own
 * `addFiles` chain (image previews, file uploads, count badge) — no
 * second attachment path. Folder/save selector modes and a missing
 * host context decline with an empty list and a log line, never a
 * silently dropped selector.
 */
const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const INDEX = readFileSync(join(HARMONY, "entry/src/main/ets/pages/Index.ets"), "utf8");
const COMPOSER = readFileSync(join(import.meta.dir, "../src/components/shell/Composer.tsx"), "utf8");
const STRINGS_ZH = readFileSync(join(HARMONY, "entry/src/main/resources/base/element/string.json"), "utf8");
const STRINGS_EN = readFileSync(join(HARMONY, "entry/src/main/resources/en_US/element/string.json"), "utf8");
const SCRIPT = readFileSync(join(HARMONY, "scripts/lucide-to-fill.ts"), "utf8");

describe("the native bar offers attach", () => {
	test("the paperclip button sends the attach intent", () => {
		expect(INDEX).toContain("Image($r('app.media.composer_attach'))");
		expect(INDEX).toContain("this.composerIntent('attach', '')");
		expect(INDEX).toContain(".accessibilityText($r('app.string.composer_attach_a11y'))");
	});

	test("the icon is generated fill geometry, both locales labelled", () => {
		expect(SCRIPT).toContain('name: "composer_attach"');
		expect(SCRIPT).toContain('lucide: "paperclip"');
		expect(existsSync(join(HARMONY, "entry/src/main/resources/base/media/composer_attach.svg"))).toBe(true);
		expect(STRINGS_ZH).toContain('"name": "composer_attach_a11y"');
		expect(STRINGS_EN).toContain('"name": "composer_attach_a11y"');
	});

	test("the page answers the intent with its file input", () => {
		const start = COMPOSER.indexOf('intent.type === "attach"');
		expect(start).toBeGreaterThan(-1);
		expect(COMPOSER.slice(start, start + 500)).toContain("fileRef.current?.click();");
	});
});

describe("the shell answers the file selector with the system picker", () => {
	test("onShowFileSelector hands picker URIs back to the page", () => {
		const start = INDEX.indexOf(".onShowFileSelector(");
		expect(start).toBeGreaterThan(-1);
		const block = INDEX.slice(start, start + 2200);
		expect(block).toContain("new picker.DocumentViewPicker(ctx)");
		expect(block).toContain("docPicker.select(options)");
		expect(block).toContain("event.result.handleFileList(uris)");
		expect(INDEX).toContain("import { picker } from '@kit.CoreFileKit';");
	});

	test("multi-pick, image filter and honest declines are wired", () => {
		const start = INDEX.indexOf(".onShowFileSelector(");
		const block = INDEX.slice(start, start + 2200);
		expect(block).toContain("mode === 1 ? 500 : 1");
		expect(block).toContain("accept[0] === 'image/*'");
		expect(block).toContain("mode === 2 || mode === 3");
		expect(block).toContain("event.result.handleFileList([])");
		expect(block).toContain("file selector declined");
	});
});
