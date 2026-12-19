import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Computer-use target outline/pointer feedback, values aligned with dsh
 * cua-animations (rc1): cobalt stroke rgb(42 102 217) at 3px with mid/accent
 * glow (BorderColor.h), exit fade 1000ms (Presence FadeMs), pointer press
 * shrink .89 held 200ms, border stay 60s / pointer stay ~30s. The overlay is
 * an Electron BrowserWindow page (glow.html) fed by main.cjs over IPC; there
 * is no DOM harness for it here, so this pins the rendering contract of the
 * three surfaces (glow.html, glow-preload.cjs, main.cjs routing) plus the
 * settings preview mock, structurally — like glass-fallback does.
 */

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const read = (rel: string): string => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");

const GLOW_HTML = "apps/desktop/electron/glow.html";
const GLOW_PRELOAD = "apps/desktop/electron/glow-preload.cjs";
const MAIN = "apps/desktop/electron/main.cjs";
const MISC_CSS = "apps/desktop/src/styles/gui-misc.css";

const compact = (s: string): string => s.replace(/\s+/g, " ");

describe("target outline uses the dsh cobalt stroke", () => {
	test("glow.html declares the cobalt palette and a 3px frame border", () => {
		const html = read(GLOW_HTML);
		expect(html).toContain("--target-stroke: rgb(42 102 217)");
		expect(html).toContain("--target-mid: rgb(64 130 237)");
		expect(html).toContain("--target-accent: rgb(107 169 250)");
		const targetRule = html.slice(html.indexOf(".target {"), html.indexOf(".target.is-live"));
		expect(compact(targetRule)).toContain("border: 3px solid var(--target-stroke)");
	});

	test("the settings preview mock wears the same outline", () => {
		const css = read(MISC_CSS);
		const finder = css.slice(css.indexOf(".gui-cgp-finder {"), css.indexOf(".gui-cgp-finder-bar"));
		// 3px cobalt stroke at 90% — the holder accent carries the color when
		// the registry provides one, cobalt is the fallback (#W329).
		expect(compact(finder)).toContain(
			"border: 3px solid color-mix(in oklab, var(--cgp-accent, rgb(42 102 217)) 90%, transparent)",
		);
	});
});

describe("outline and pointer fade out when the sequence ends", () => {
	test("glow.html fades over the dsh 1000ms and knows ending/restart", () => {
		const html = read(GLOW_HTML);
		expect(html).toContain("--glow-fade-ms: 1000ms");
		expect(html).toContain("transition: opacity var(--glow-fade-ms) ease-out");
		expect(html).toContain("bridge.onEnding?.(() => endOverlays())");
		expect(html).toContain("bridge.onRestart?.(");
		// Leaving .is-live is what plays the fade (base transition is 1000ms,
		// the live state only shortens the fade-in).
		expect(html).toContain('frame.classList.remove("is-live")');
		expect(html).toContain('cursor.classList.remove("is-live")');
	});

	test("glow is pure visual feedback; status and identity live only in the top capsule (#W546)", () => {
		const html = read(GLOW_HTML);
		// The old top badge and per-frame bot label duplicated the identity
		// capsule; neither may come back into the overlay.
		expect(html).not.toContain('class="badge"');
		expect(html).not.toContain(".badge-detail");
		expect(html).not.toContain(".bot-label");
		expect(html).not.toContain("botLabel");
		// The accent still follows the holder; the theme carries no label.
		expect(html).toContain("bridge.onTheme");
		expect(html).toContain("--glow-accent");
		const main = read(MAIN);
		expect(main).not.toContain("glowLabel");
		expect(main).toContain('win.webContents.send("glow:theme", { accent: glowAccent })');
		expect(main).toContain('ipcMain.handle("cua:holders"');
		// Reduced motion keeps the static ring/frame/pointer and drops animation.
		expect(html).toContain("prefers-reduced-motion: reduce");
		expect(html).toContain("animation: none");
	});

	test("main sends ending before a delayed destroy, and restart aborts it", () => {
		const main = read(MAIN);
		expect(main).toContain('w.webContents.send("glow:ending")');
		expect(main).toContain("}, 1050);");
		expect(main).toContain('w.webContents.send("glow:restart")');
		expect(main).toContain("clearTimeout(glowDestroyTimer)");
		const preload = read(GLOW_PRELOAD);
		expect(preload).toContain('ipcRenderer.on("glow:ending"');
		expect(preload).toContain('ipcRenderer.on("glow:restart"');
	});
});

describe("virtual pointer press morph and stay durations", () => {
	test("click presses shrink .89 and brighten for 200ms", () => {
		const html = read(GLOW_HTML);
		expect(html).toContain(".agent-cursor.is-pressed::before");
		expect(html).toContain("transform: scale(0.89)");
		expect(html).toContain("brightness(1.18)");
		expect(html).toContain("const PRESS_HOLD_MS = 200;");
		expect(html).toContain('cursor.classList.add("is-pressed")');
	});

	test("the pointer is a pure arrowhead with no tail/handle", () => {
		const html = read(GLOW_HTML);
		expect(html).toContain("clip-path: polygon(0 0, 0 100%, 26% 76%, 44% 68%, 100% 62%)");
		expect(html).not.toContain("polygon(0 0, 0 100%, 26% 76%, 44% 100%, 62% 92%, 44% 68%, 100% 62%)");
		expect(html).not.toContain("44% 100%, 62% 92%");
	});

	test("the after ring is not permanent; it only animates as click feedback", () => {
		const html = read(GLOW_HTML);
		const after = compact(
			html.slice(html.indexOf(".agent-cursor::after {"), html.indexOf(".agent-cursor[data-press")),
		);
		expect(after).toContain("opacity: 0");
		expect(compact(html)).toContain('.agent-cursor[data-press="true"]::after');
		expect(compact(html)).toContain("animation: ring-pulse 420ms ease-out");
		// The one-shot trigger resets after the pulse so no ring stays armed.
		expect(html).toContain("const RING_PULSE_MS = 420;");
		expect(html).toContain("delete cursor.dataset.press");
	});

	test("border stays 60s and pointer ~30s before their fades", () => {
		const html = read(GLOW_HTML);
		expect(html).toContain("const FRAME_STAY_MS = 60000;");
		expect(html).toContain("const POINTER_STAY_MS = 30000;");
	});
});

describe("outline follows the operated window", () => {
	test("glow.html moves only the frame on follow events", () => {
		const html = compact(read(GLOW_HTML));
		expect(html).toContain('if (ev.kind === "follow")');
		expect(html).toContain('frame.classList.remove("is-live")');
	});

	test("main broadcasts a rect-less follow so a gone window drops its frame", () => {
		const main = compact(read(MAIN));
		expect(main).toContain('if (input.kind === "follow")');
		expect(main).toContain('w.webContents.send("glow:target", { kind: "follow", windowId: input.windowId })');
	});
});

describe("main routes pointer-only events to the overlay", () => {
	test("glow-target falls back to the action point when there is no rect", () => {
		const main = read(MAIN);
		const handler = main.slice(main.indexOf('ipcMain.handle("glow-target"'));
		// The anchor falls back to input.point instead of dropping the event.
		expect(compact(handler)).toContain(': input.point && typeof input.point.x === "number"');
		expect(handler).not.toContain('if (!rect || typeof rect.x !== "number") return { ok: true };');
	});
});
