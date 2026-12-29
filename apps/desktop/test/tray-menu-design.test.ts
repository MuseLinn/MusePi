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
		for (const icon of ["Plus", "MessageSquare", "AppWindow", "Power", "RotateCw", "Settings"]) {
			expect(src).toContain(icon);
		}
	});

	test("recent Bots section renders daemon rows with faces and the DS state grammar", () => {
		const src = read(MAIN);
		// The section exists only when the daemon projected bots, caps at
		// eight rows, and opens the bot conversation on click.
		expect(src).toContain("bots.length > 0");
		expect(src).toContain("bots.slice(0, 8)");
		expect(src).toContain('trayApi?.action("focus-bot"');
		// Faces come from the bot lane's own grammar (preset/seed/tint plus
		// look overrides and uploaded photos), not a tray-local reinvention.
		expect(src).toContain("AgentAvatar");
		expect(src).toContain("botFace(b, FACE_IDS)");
		expect(src).toContain("ink={face.faceColor}");
		expect(src).toContain("material={face.material}");
		expect(src).toContain("pinnedMood={b.defaultMood}");
		expect(src).toContain("photoSrc={b.photoSrc}");
		// The tray window imports gui-pet.css so companion/pet, photo, and
		// orb-cycle faces all have their sizing and paint rules.
		expect(src).toContain('./styles/gui-pet.css"');
		const petCss = read("apps/desktop/src/styles/gui-pet.css");
		expect(petCss).toContain(".gui-avatar-pet");
		expect(petCss).toContain(".gui-agent-avatar-photo");
		expect(petCss).toContain(".gui-agent-avatar-photo-fallback");
		expect(petCss).toContain(".gui-agent-avatar-cycle");
		// DS row grammar: bullet for active states, words only for
		// waiting/working (unread is the bullet alone, idle plain).
		expect(src).toContain("gui-tray-menu__bot-marker");
		expect(src).toContain("general.botTrayWaiting");
		expect(src).toContain("general.botTrayWorking");
	});

	test("footer carries reload-interface and settings actions, routed in main", () => {
		const src = read(MAIN);
		expect(src).toContain('"reload-main-window"');
		expect(src).toContain('"open-settings"');
		expect(src).toContain("general.reloadInterface");
		const main = read("apps/desktop/electron/main.cjs");
		expect(main).toContain('case "reload-main-window"');
		expect(main).toContain("mainWindow.reload()");
		expect(main).toContain('case "open-settings"');
		expect(main).toContain('"tray:open-settings"');
		expect(main).toContain('case "focus-bot"');
		// A bot with no session yet gets one created over the tray socket
		// before the open-session send.
		expect(main).toContain('trayRequest("session.create", { botId: action.botId })');
		const preload = read("apps/desktop/electron/preload.cjs");
		expect(preload).toContain("onTrayOpenSettings");
	});

	test("the native menu mirrors the bots section and the DS footer pair", () => {
		const tray = read("apps/desktop/electron/tray.cjs");
		expect(tray).toContain('label: "最近的 Bot"');
		expect(tray).toContain("等你处理");
		expect(tray).toContain("进行中");
		expect(tray).toContain('label: "重新载入界面"');
		expect(tray).toContain('accelerator: "CommandOrControl+,"');
		// The rebuild signature covers bot rows, or the Linux menu would
		// stay stale while the self-drawn surfaces update.
		expect(tray).toContain("snapshot.bots");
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

	test("the root wears the solid ultrathick step on every platform (no see-through experiment)", () => {
		// The transparent-window acrylic experiment was reverted: on real
		// Win11 windows the DWM frame insets showed through inside the
		// pane rim and the tray read as several nested interfaces. The
		// solid self-drawn surface is the design; native-material
		// platforms keep the opaque window branch in main.cjs.
		const src = read(MAIN);
		expect(src).toContain("gui-tray-menu gui-liquid-glass gui-pane-ultrathick");
		expect(src).not.toContain("gui-pane-thin");
		expect(src).not.toContain("trayNativeMaterial");
	});

	test("the window height follows content (no fixed-height void under short content)", () => {
		const src = read(MAIN);
		expect(src).toContain("set-size");
		// Natural height is measured from the children's occupied span, NOT
		// the scroller's scroll height: when content fits, that value
		// equals the stretched client height and the report just echoes
		// the current window height — short content could never shrink
		// the window.
		expect(src).toContain("offsetTop");
		expect(src).not.toContain("scroller.scrollHeight");
		const main = read("apps/desktop/electron/main.cjs");
		expect(main).toContain('"set-size"');
	});

	test("the set-size handler resizes via the content-bounds pair (no width ratchet)", () => {
		// The outer-size read and the bounds write use different units on
		// frameless windows (frame insets in between): feeding one into
		// the other grew the tray ~1-3 DIP per resize report — 335->755
		// DIP wide while reports arrived every ~1s even while hidden.
		// The content-bounds pair keeps one unit both ways (verified
		// stable over repeated same-target calls, Electron 45.3.4).
		const main = read("apps/desktop/electron/main.cjs");
		const at = main.indexOf('case "set-size"');
		expect(at).toBeGreaterThanOrEqual(0);
		const block = main.slice(at, main.indexOf("break;", at));
		expect(block).toContain("getContentBounds()");
		expect(block).toContain("setContentBounds(");
		expect(block).not.toContain("getSize()");
		expect(block).not.toContain("setBounds(");
	});

	test("the tray window is opaque on native-material platforms (solid surface)", () => {
		// Transparent frameless acrylic does sample the desktop
		// (electron#38532), but the DWM frame insets then nest visibly
		// inside the pane rim on real windows — reverted by design
		// decision. Opaque on macOS vibrancy / Win11 acrylic, transparent
		// per-pixel fallback only on Windows 10 / Linux.
		const main = read("apps/desktop/electron/main.cjs");
		const at = main.indexOf("function createTrayMenuWindow()");
		expect(at).toBeGreaterThanOrEqual(0);
		const block = main.slice(at, main.indexOf("trayMenuWindow.setAlwaysOnTop", at));
		expect(block).toContain('transparent: !(process.platform === "darwin"');
		expect(block).not.toContain("transparent: true,");
	});

	test("geometry reports (set-size) never dismiss the menu", () => {
		// The tray-menu:action IPC handler hides the menu after handling
		// (click intents dismiss). set-size is a ResizeObserver geometry
		// report that lands ~20ms after show — hiding on it flashed the
		// menu open-and-closed on every warm right-click (tray diag:
		// show -> set-size -> silent hide, four times in a row).
		const main = read("apps/desktop/electron/main.cjs");
		expect(main).toContain('type !== "set-size"');
	});

	test("zero usage shows only the empty note, not a Token 0 totals line", () => {
		const src = read(MAIN);
		expect(src).toContain("usageRows.length > 0");
		// Rows can exist while the totals snapshot is still zero — the
		// totals line itself stays hidden until either total is nonzero.
		expect(src).toContain("((usage.totalTokens ?? 0) > 0 || (usage.totalCost ?? 0) > 0)");
	});

	test("tray menu reuses unified usage reports (builtin + local-cli) and display mode", () => {
		const src = read(MAIN);
		expect(src).toContain("@musepi/client-core/src/lib/usage-quota-store");
		expect(src).toContain("buildUsageRowsFromReports");
		expect(src).toContain("QUOTA_DISPLAY_MODE_KEY");
		expect(src).toContain("gui-tray-menu__source-chip");
		expect(src).toContain("gui-tray-menu__stale-chip");
		const server = read("packages/coding-agent/src/daemon/server.ts");
		expect(server).toContain("#getTrayUsageReports()");
		expect(server).toContain('get<UsageService>("usage")');
		const tray = read("apps/desktop/electron/tray.cjs");
		expect(tray).toContain("peakReportFraction");
		expect(tray).toContain("snapshot.usage.reports");
	});
});
