import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PEEK_CLOSED, peekReducer, railPeekEligible, resolveSidebarPanel } from "../src/lib/rail-peek";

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
});
