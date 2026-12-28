import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	contributedSidebarPanels,
	PEEK_CLOSED,
	peekReducer,
	railPeekEligible,
	resolveSidebarPanel,
} from "../src/lib/rail-peek";

const base = {
	sideCollapsed: true,
	settingsActive: false,
	narrowSidebarOpen: false,
};

describe("railPeekEligible", () => {
	test("closed docked panel on 首页 floats on hover", () => {
		expect(railPeekEligible(base)).toBe(true);
	});

	test("a docked (open) panel never floats a duplicate", () => {
		expect(railPeekEligible({ ...base, sideCollapsed: false })).toBe(false);
	});

	test("settings and the narrow drawer are excluded", () => {
		expect(railPeekEligible({ ...base, settingsActive: true })).toBe(false);
		expect(railPeekEligible({ ...base, narrowSidebarOpen: true })).toBe(false);
		expect(railPeekEligible({ ...base, narrowSidebar: true })).toBe(false);
	});

	test("a page destination is NOT excluded — its rail button owns a panel too", () => {
		expect(railPeekEligible(base)).toBe(true);
	});
});

const docked = {
	settingsActive: false,
	sideCollapsed: false,
	peekPanel: null,
	activePanelId: null,
	pageDestinationActive: false,
};

describe("resolveSidebarPanel", () => {
	test("the active destination's own panel takes the slot", () => {
		expect(resolveSidebarPanel({ ...docked, activePanelId: "home" })).toBe("home");
		expect(resolveSidebarPanel({ ...docked, activePanelId: "scheduled", pageDestinationActive: true })).toBe(
			"scheduled",
		);
		expect(resolveSidebarPanel({ ...docked, activePanelId: "capability", pageDestinationActive: true })).toBe(
			"capability",
		);
	});

	test("a page destination that owns no panel leaves the slot empty", () => {
		expect(resolveSidebarPanel({ ...docked, pageDestinationActive: true }) === null).toBe(true);
	});

	test("a plugin destination's panel is addressed by its own id", () => {
		expect(resolveSidebarPanel({ ...docked, activePanelId: "bot", pageDestinationActive: true })).toBe("bot");
	});

	test("a folded panel stays hidden until a rail button reports its panel", () => {
		expect(resolveSidebarPanel({ ...docked, sideCollapsed: true }) === null).toBe(true);
		expect(resolveSidebarPanel({ ...docked, sideCollapsed: true, peekPanel: "home" })).toBe("home");
		expect(resolveSidebarPanel({ ...docked, sideCollapsed: true, peekPanel: "bot" })).toBe("bot");
	});

	test("settings takes the slot back from every docked or floating panel", () => {
		expect(resolveSidebarPanel({ ...docked, settingsActive: true }) === null).toBe(true);
		expect(
			resolveSidebarPanel({
				...docked,
				settingsActive: true,
				sideCollapsed: true,
				peekPanel: "scheduled",
				activePanelId: "scheduled",
			}),
		).toBeNull();
	});
});

describe("contributedSidebarPanels (resident contributed panes, W304)", () => {
	test("every contributed panel stays mounted; only the active one is promoted", () => {
		// The bot lane used to mount only while its destination was active:
		// leaving unmounted the whole tree (poll, search, selection all
		// restarted on return — the switch lag). Resident like the built-in
		// panes, visibility is data-panel's job alone.
		const panels = contributedSidebarPanels(
			[
				{ slot: "sidebar.panel.bot", code: "x" },
				{ slot: "sidebar.panel.extra", code: "x" },
				{ slot: "sidebar.panel.home", code: "x" },
				{ slot: "sidebar.panel.scheduled", code: "x" },
				{ slot: "sidebar.panel.capability", code: "x" },
				{ slot: "sidebar.panel.gettingStarted", code: "x" },
				{ slot: "sidebar.panel.bot", code: "y", error: "boom" },
				{ slot: "panel.tab.notes", code: "x" },
			],
			"bot",
		);
		expect(panels.map(p => p.slot)).toEqual(["sidebar.panel.bot", "sidebar.panel.extra"]);
		expect(panels.map(p => p.promoted)).toEqual([true, false]);
	});

	test("no active contributed destination promotes nothing (all stay resident-hidden)", () => {
		const panels = contributedSidebarPanels(
			[
				{ slot: "sidebar.panel.bot", code: "x" },
				{ slot: "sidebar.panel.extra", code: "x" },
			],
			null,
		);
		expect(panels.map(p => p.promoted)).toEqual([false, false]);
	});

	test("an errored contribution never mounts (no error card in the slot)", () => {
		const panels = contributedSidebarPanels(
			[
				{ slot: "sidebar.panel.bot", code: "", error: "compile failed" },
				{ slot: "sidebar.panel.extra", code: "x" },
			],
			"bot",
		);
		expect(panels.map(p => p.slot)).toEqual(["sidebar.panel.extra"]);
	});
});

/**
 * Resident contributed panes (W304): the wrapper carries the promotion box.
 * The old direct-child selector promoted EVERY `.gui-contributed-slot`
 * whenever `data-panel` held any non-built-in id, which is harmless with
 * one mount and wrong with resident mounts — the contributed wrapper must
 * be selected by its own `data-contributed-panel` identity, and the inner
 * pane must fill the promoted wrapper instead of sizing itself.
 */
describe("resident contributed pane promotion (CSS contract)", () => {
	const sheet = readFileSync(join(import.meta.dir, "../src/styles/gui-side-panel.css"), "utf8");

	test("the docked promotion targets the promoted contributed wrapper by its panel id", () => {
		// `data-panel` lives on the keeper and the contributed wrapper carries
		// both its own panel id and the promotion marker, so the selector
		// walks keeper → promoted wrapper (never the same-element compound,
		// which can never match across the two elements).
		expect(sheet).toContain('[data-panel] > [data-contributed-panel][data-promoted="true"] {');
		expect(sheet).not.toContain("[data-panel] > [data-contributed-panel] {");
		expect(sheet).not.toContain("> .gui-contributed-slot {\n\tposition: relative;");
	});

	test("capsule and peek promotions follow the same wrapper", () => {
		// The keeper carries BOTH `data-panel` and `data-capsule`; the capsule
		// rule must compound them on the keeper instead of requiring a nested
		// `[data-panel]` element that resident contributed wrappers never have.
		expect(sheet).toContain(
			'.gui-side-keeper[data-capsule="true"][data-panel] > [data-contributed-panel][data-promoted="true"] {',
		);
		expect(sheet).not.toContain('[data-capsule="true"] [data-panel] > [data-contributed-panel]');
		expect(sheet).toContain('[data-peek="true"] > [data-contributed-panel][data-promoted="true"] {');
		expect(sheet).not.toContain('\n.gui-side-keeper[data-peek="true"] > [data-contributed-panel] {');
	});

	test("the inner pane fills the promoted wrapper", () => {
		expect(sheet).toContain("[data-contributed-panel] > .gui-pane-side");
	});
});

describe("peekReducer", () => {
	test("hover opens, leaving starts the fade-out CLOSE, elapsed finishes it", () => {
		const open = peekReducer(PEEK_CLOSED, { type: "open", panelId: "scheduled" });
		expect(open).toEqual({ phase: "open", panelId: "scheduled" });
		const closing = peekReducer(open, { type: "close" });
		// The panel id survives the close so the pane stays mounted for its
		// 140ms exit transition; only `elapsed` unmounts it as a peek.
		expect(closing).toEqual({ phase: "closing", panelId: "scheduled" });
		expect(peekReducer(closing, { type: "elapsed" })).toBe(PEEK_CLOSED);
	});

	test("re-entering during the fade-out cancels the exit, other phases untouched", () => {
		const closing = { phase: "closing", panelId: "home" } as const;
		expect(peekReducer(closing, { type: "hold" })).toEqual({ phase: "open", panelId: "home" });
		// A hold on an open or closed peek is a no-op returning the same object.
		const open = { phase: "open", panelId: "home" } as const;
		expect(peekReducer(open, { type: "hold" })).toBe(open);
		expect(peekReducer(PEEK_CLOSED, { type: "hold" })).toBe(PEEK_CLOSED);
		expect(peekReducer(PEEK_CLOSED, { type: "close" })).toBe(PEEK_CLOSED);
		expect(peekReducer(open, { type: "elapsed" })).toBe(open);
	});

	test("opening another destination's panel replaces the id, from any phase", () => {
		const closing = { phase: "closing", panelId: "home" } as const;
		expect(peekReducer(closing, { type: "open", panelId: "capability" })).toEqual({
			phase: "open",
			panelId: "capability",
		});
	});

	test("dismiss (Escape / commit / ineligible) closes from any phase, idempotently", () => {
		const open = { phase: "open", panelId: "bot" } as const;
		expect(peekReducer(open, { type: "dismiss" })).toBe(PEEK_CLOSED);
		expect(peekReducer({ phase: "closing", panelId: "bot" }, { type: "dismiss" })).toBe(PEEK_CLOSED);
		expect(peekReducer(PEEK_CLOSED, { type: "dismiss" })).toBe(PEEK_CLOSED);
	});
});

/**
 * The floating card and the docked card must be the SAME BOX. A preview that
 * sits somewhere else is the reported "expanding shows it slightly left, then
 * it jumps right": hovering showed one seat and committing moved to another.
 *
 * The seat is therefore expressed in the keeper's coordinate space, not from
 * viewport math. `position: fixed` plus rail-width tokens drifted 30px left and
 * 20px up, and needed a `--gui-rail-w-current` token kept in sync with the wide
 * rail. Absolute in the keeper cannot drift: the keeper IS the docked slot.
 */
describe("peek card geometry", () => {
	const sheet = readFileSync(join(import.meta.dir, "../src/styles/gui-side-panel.css"), "utf8");
	const rule = (() => {
		const start = sheet.indexOf('.gui-side-keeper[data-peek="true"] > .gui-pane-side');
		expect(start).toBeGreaterThan(-1);
		const open = sheet.indexOf("{", start);
		const close = sheet.indexOf("}", open);
		// Comments explain the failure mode and name the rejected properties;
		// the assertions below are about the DECLARATIONS only.
		return sheet.slice(open, close).replace(/\/\*[\s\S]*?\*\//g, "");
	})();

	test("sits in the keeper's box instead of the viewport", () => {
		expect(rule).toContain("position: absolute");
		expect(rule).not.toContain("position: fixed");
		// No viewport/rail arithmetic may decide the seat.
		expect(rule).not.toContain("--gui-rail-w");
		expect(rule).not.toContain("100vw");
	});

	test("reproduces the docked card's offsets", () => {
		expect(rule).toMatch(/top:\s*calc\(var\(--gui-header-h\) \+ var\(--gui-card-gutter\)\)/);
		expect(rule).toContain("bottom: calc(var(--gui-card-gutter) * 2)");
		expect(rule).toContain("left: var(--gui-card-gutter)");
		// An absolute card needs its own layer to paint over the chat column.
		expect(rule).toContain("z-index:");
	});

	test("peek-open reveals built-in panes (home/scheduled/capability) as well as promoted contributed panes", () => {
		const start = sheet.indexOf('.gui-side-keeper[data-peek="true"][data-peek-open="true"][data-panel="home"]');
		expect(start).toBeGreaterThan(-1);
		const open = sheet.indexOf("{", start);
		const close = sheet.indexOf("}", open);
		const header = sheet.slice(start, open);
		const body = sheet.slice(open, close);
		expect(header).toContain('[data-panel="home"]');
		expect(header).toContain('[data-panel="scheduled"] > .gui-scheduled-slot');
		expect(header).toContain('[data-panel="capability"] > .gui-capability-slot');
		expect(header).toContain('[data-peek-open="true"] > [data-contributed-panel][data-promoted="true"]');
		expect(body).toContain("opacity: 1;");
		expect(body).toContain("transform: translateX(0);");
		expect(body).toContain("pointer-events: auto;");
		expect(body).toContain("content-visibility: visible;");
	});
});
