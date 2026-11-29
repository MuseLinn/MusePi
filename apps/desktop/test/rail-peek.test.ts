import { describe, expect, test } from "bun:test";
import { railPeekEligible, resolveSidebarPanel } from "../src/lib/rail-peek";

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
		expect(resolveSidebarPanel({ ...docked, pageDestinationActive: true })).toBeNull();
	});

	test("a plugin destination's panel is addressed by its own id", () => {
		expect(resolveSidebarPanel({ ...docked, activePanelId: "bot", pageDestinationActive: true })).toBe("bot");
	});

	test("a folded panel stays hidden until a rail button reports its panel", () => {
		expect(resolveSidebarPanel({ ...docked, sideCollapsed: true })).toBeNull();
		expect(resolveSidebarPanel({ ...docked, sideCollapsed: true, peekPanel: "home" })).toBe("home");
		expect(resolveSidebarPanel({ ...docked, sideCollapsed: true, peekPanel: "bot" })).toBe("bot");
	});

	test("settings takes the slot back from every docked or floating panel", () => {
		expect(resolveSidebarPanel({ ...docked, settingsActive: true })).toBeNull();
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
