import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Contract: three shell capabilities are wired end to end, not half.
 *
 *  1. Haptics — the page's `haptic()` prefers the HarmonyOS vibrate rung
 *     (ArkWeb's `navigator.vibrate` does not drive the motor), the shell
 *     clamps and pulses, and shell-owned presses (tab taps, send, mic)
 *     tap through the same method.
 *  2. Clipboard — the copy path prefers the native pasteboard rung on
 *     HarmonyOS before `navigator.clipboard`, and the shell method
 *     resolves false instead of rejecting into the WebView.
 *  3. Voice — the native composer-bar mic button exists, reports a
 *     `voice` intent, the page toggles capture on it, and the capture
 *     kind rides back in `setComposerState` so the button can paint its
 *     recording state. The web composer's own mic is hidden on this
 *     shell (headless mode), so without this path voice is unreachable.
 *
 * Each leg is asserted at the source because a missing rung fails
 * silently at runtime (capability checks read absence as "not offered").
 */
const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const INDEX = readFileSync(join(HARMONY, "entry/src/main/ets/pages/Index.ets"), "utf8");
const MODULE = readFileSync(join(HARMONY, "entry/src/main/module.json5"), "utf8");
const MIC_SVG = join(HARMONY, "entry/src/main/resources/base/media/composer_mic.svg");
const CAPACITOR = readFileSync(join(import.meta.dir, "../src/lib/capacitor.ts"), "utf8");
const HAPTICS = readFileSync(join(import.meta.dir, "../src/lib/haptics.ts"), "utf8");
const ELECTRON = readFileSync(join(import.meta.dir, "../src/lib/electron.ts"), "utf8");
const COMPOSER = readFileSync(join(import.meta.dir, "../src/components/shell/Composer.tsx"), "utf8");

function methodListBlock(): string {
	const start = INDEX.indexOf("methodList:");
	const end = INDEX.indexOf("controller:", start);
	expect(start).toBeGreaterThan(-1);
	expect(end).toBeGreaterThan(start);
	return INDEX.slice(start, end);
}

describe("haptics are wired from page and shell presses", () => {
	test("the bridge exposes vibrate and the shell pulses with a clamp", () => {
		expect(methodListBlock()).toContain("'vibrate'");
		expect(INDEX).toContain("vibrate: (ms: number): void => this.vibrate(ms)");
		expect(INDEX).toContain("vibrator.startVibration({ type: 'time', duration: duration }");
		expect(INDEX).toContain("Math.min(500, Math.max(1, Math.round(ms)))");
	});

	test("the VIBRATE permission is declared", () => {
		expect(MODULE).toContain('"name": "ohos.permission.VIBRATE"');
	});

	test("the page haptic() prefers the shell rung over navigator.vibrate", () => {
		const shell = HAPTICS.indexOf("harmonyNative");
		// The call form, not the header comment's mention of the API.
		const dom = HAPTICS.indexOf("navigator.vibrate(pattern");
		expect(shell).toBeGreaterThan(-1);
		expect(dom).toBeGreaterThan(shell);
		expect(CAPACITOR).toContain("vibrate?: (ms: number) => void");
	});

	test("shell-owned presses tap through the same pulse", () => {
		expect(INDEX).toContain("this.tapHaptic()");
		const onTab = INDEX.indexOf("private onTabChanged");
		const block = INDEX.slice(onTab, onTab + 600);
		expect(block).toContain("this.tapHaptic()");
	});
});

describe("clipboard writes go through the native pasteboard on HarmonyOS", () => {
	test("the bridge exposes setClipboard backed by the system pasteboard", () => {
		expect(methodListBlock()).toContain("'setClipboard'");
		expect(INDEX).toContain("setClipboard: (text: string): Promise<boolean> => this.setClipboard(text)");
		expect(INDEX).toContain("pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text)");
		expect(INDEX).toContain("getSystemPasteboard().setData(data)");
		expect(CAPACITOR).toContain("setClipboard?: (text: string) => Promise<boolean>");
	});

	test("the copy path prefers the shell rung before navigator.clipboard", () => {
		const shell = ELECTRON.indexOf("setClipboard");
		const dom = ELECTRON.indexOf("clipboard?.writeText");
		expect(shell).toBeGreaterThan(-1);
		expect(dom).toBeGreaterThan(shell);
	});
});

describe("the native composer bar can drive voice capture", () => {
	test("the mic button exists as a fill-only icon and reports a voice intent", () => {
		expect(existsSync(MIC_SVG)).toBe(true);
		const svg = readFileSync(MIC_SVG, "utf8");
		expect(svg).not.toContain("stroke=");
		expect(INDEX).toContain("$r('app.media.composer_mic')");
		expect(INDEX).toContain("this.composerIntent('voice', '')");
	});

	test("the shell mirrors the capture kind and announces first-use setup", () => {
		expect(INDEX).toContain("voice?: string");
		expect(INDEX).toContain("this.cVoice = voice");
		expect(INDEX).toContain("composer_voice_setup_needed");
	});

	test("the page pushes the voice kind and toggles capture on the intent", () => {
		expect(COMPOSER).toContain("voice: voice.kind");
		const at = COMPOSER.indexOf('intent.type === "voice"');
		expect(at).toBeGreaterThan(-1);
		const block = COMPOSER.slice(at, at + 600);
		expect(block).toContain("ctl.stop()");
		expect(block).toContain("ctl.start()");
	});
});
