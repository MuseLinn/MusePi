import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Tray menu design contract (the "very old, never updated" surface):
 * - the root wears the shared liquid-glass material (ultrathick step, for
 *   legibility on the transparent fallback platforms) instead of relying
 *   on the bare window material showing through;
 * - usage renders ONE worst-credential bar per limit window (the old
 *   per-credential columns + aggregate column made the menu a data dump)
 *   with every credential still reachable via the row's title detail;
 * - recent sessions cap at four glanceable rows;
 * - footer actions carry icons; the scroll area uses a thin custom
 *   scrollbar, not the platform classic bar.
 */

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const read = (rel: string): string => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");

const MAIN = "apps/desktop/src/tray-menu-main.tsx";
const CSS = "apps/desktop/src/styles/gui-taskcenter.css";

describe("tray menu design", () => {
	test("root wears the shared material and arms the enhancement", () => {
		const src = read(MAIN);
		expect(src).toContain("gui-tray-menu gui-liquid-glass");
		expect(src).toContain("ensureLiquidGlass()");
		expect(src).toContain("liquid-glass.css");
	});

	test("usage is one worst-credential row per window, not columns", () => {
		const src = read(MAIN);
		expect(src).not.toContain("gui-tray-menu__win-cols");
		expect(src).toContain("gui-tray-menu__win-head");
		expect(src).toContain("gui-tray-menu__win-meta");
	});

	test("recent sessions cap at four and footer actions carry icons", () => {
		const src = read(MAIN);
		expect(src).toContain("sessions.slice(0, 4)");
		for (const icon of ["Plus", "MessageSquare", "AppWindow", "Power"]) {
			expect(src).toContain(icon);
		}
	});

	test("the scroll area wears the shared edge feather (useScrollShadow + gui-fade-scroll)", () => {
		// Every other scroll list in the app fades its hidden edges; the tray
		// scroll area hard-cut its last row against the footer border.
		const src = read(MAIN);
		expect(src).toContain("useScrollShadow");
		expect(src).toContain("gui-tray-menu__scroll gui-fade-scroll");
		expect(src).toContain("ref={scrollRef}");
	});

	test("the scroll area hides its scrollbar (edge feather carries scrollability)", () => {
		// App norm (gui-base): native themed bars, or hidden entirely on
		// glance surfaces — the classic Windows bar with arrow buttons read
		// as an unrelated OS widget inside the glass window. The feather
		// added for the scroll edges is the scrollability signal.
		const css = read(CSS);
		const at = css.indexOf(".gui-tray-menu__scroll {");
		expect(at).toBeGreaterThanOrEqual(0);
		const block = css.slice(at, css.indexOf("}", at));
		expect(block).toContain("scrollbar-width: none");
		expect(css).toContain(".gui-tray-menu__scroll::-webkit-scrollbar {");
		expect(css).toMatch(/\.gui-tray-menu__scroll::-webkit-scrollbar\s*\{[^}]*display:\s*none/);
	});

	test("the root pane step follows the window-material platform branch", () => {
		// Native-material platforms (macOS vibrancy / Win11 acrylic) get the
		// thin step so the OS-blurred desktop shows through the tint;
		// transparent platforms keep ultrathick for legibility. The main
		// process passes the branch as ?material=native on loadFile.
		const src = read(MAIN);
		expect(src).toContain("gui-pane-ultrathick");
		expect(src).toContain("gui-pane-thin");
		expect(src).toContain("material");
		expect(src).toContain("URLSearchParams");
	});

	test("the window height follows content (no fixed-height void under short content)", () => {
		const src = read(MAIN);
		expect(src).toContain("set-size");
		expect(src).toContain("scrollHeight");
		const main = read("apps/desktop/electron/main.cjs");
		expect(main).toContain('"set-size"');
	});

	test("the tray window is transparent so the native material can show through", () => {
		// Electron #38532: a frameless backgroundMaterial window that is
		// not transparent never samples the desktop behind it — DWM
		// paints the brush's flat tint color instead (verified with real
		// windows on Win11 26H2 / Electron 45.3.4: opaque = solid slate,
		// transparent = blurred desktop through the tint). The tray
		// canvas is fully covered by the root pane, so transparent is
		// safe on every platform; Win10/Linux already relied on it.
		const main = read("apps/desktop/electron/main.cjs");
		const at = main.indexOf("function createTrayMenuWindow()");
		expect(at).toBeGreaterThanOrEqual(0);
		const block = main.slice(at, main.indexOf("trayMenuWindow.setAlwaysOnTop", at));
		expect(block).toContain("transparent: true,");
		expect(block).not.toContain("transparent: !(");
	});

	test("zero usage shows only the empty note, not a Token 0 totals line", () => {
		const src = read(MAIN);
		expect(src).toContain("usageRows.length > 0");
	});
});
