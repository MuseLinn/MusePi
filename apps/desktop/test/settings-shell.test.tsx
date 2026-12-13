import "./happy-dom-shim"; // MUST be first: component module graphs define HTMLElement subclasses at evaluation time.
import { afterAll, afterEach, describe, expect, test, vi } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { computeSettingsShellState, settingsOpenAction } from "../src/lib/settings-shell";
import { SettingsNav } from "../src/plugins/settings-shell/SettingsNav";

/**
 * Settings-shell slot-replacement contracts (2026-09-24):
 *
 * 1. Slot decision table (computeSettingsShellState): while settings is
 *    open — or inside its 150ms close window — the nav slot is mounted and
 *    the sidebar/chat keepers are display:none; closed means fully restored.
 *    This is the "设置打开时侧栏槽位渲染设置导航、关闭恢复" contract at the
 *    decision point app.tsx renders from. The live click-through it drives
 *    (open → nav click switches content → back restores the sidebar) was
 *    verified via CDP against the built bundle; see the task report.
 *    A page destination without a left panel (board/PR) hides the sidebar
 *    keeper — its own surface keeps rendering in the chat column. Scheduled
 *    and capability are the exceptions: each owns a real second-tier panel
 *    in that slot (2026-11-08), so the keeper stays visible until settings
 *    takes the slot back.
 * 2. The nav column (SettingsNav) is controlled and slot-agnostic: clicking
 *    a row reports the row's section id through onSelect, and the highlight
 *    follows the activeSection prop — the click→switch chain the settings
 *    pane depends on (lib/settings-nav.ts owns the id contract).
 */

// Nav labels resolve through t(); pin zh-CN so row lookups are deterministic
// (happy-dom's navigator defaults to en-US). Restored so later test files in
// the same process see the default locale.
setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});
afterEach(() => {
	vi.restoreAllMocks();
});

describe("computeSettingsShellState", () => {
	test("closed: workspace visible, no slot", () => {
		const s = computeSettingsShellState({ settingsOpen: false, leavingSettings: false });
		expect(s.settingsActive).toBe(false);
		expect(s.navSlotMounted).toBe(false);
		expect(s.sideKeeperHidden).toBe(false);
		expect(s.chatColKeeperHidden).toBe(false);
	});

	test("open: nav slot mounted, sidebar + chat keepers hidden", () => {
		const s = computeSettingsShellState({ settingsOpen: true, leavingSettings: false });
		expect(s.settingsActive).toBe(true);
		expect(s.navSlotMounted).toBe(true);
		expect(s.navSlotLeaving).toBe(false);
		expect(s.sideKeeperHidden).toBe(true);
		expect(s.chatColKeeperHidden).toBe(true);
	});

	test("leaving (close window): slot stays mounted for the blur-out", () => {
		// `closeSettings` flips both flags only when its 150ms timer fires, so
		// the window really is settingsOpen + leavingSettings together. The
		// shell must NOT unmount early or the fade would clip, and the chat
		// keeper must stay hidden through it: the shell is a flex:1 sibling in
		// the same column, so revealing the keeper mid-fade would split the
		// column 50/50 instead of cross-fading.
		const s = computeSettingsShellState({ settingsOpen: true, leavingSettings: true });
		expect(s.settingsActive).toBe(true);
		expect(s.navSlotMounted).toBe(true);
		expect(s.navSlotLeaving).toBe(true);
		expect(s.sideKeeperHidden).toBe(true);
		expect(s.chatColKeeperHidden).toBe(true);
	});

	test("closed after leave: identical to never-opened (keepers reveal)", () => {
		const s = computeSettingsShellState({ settingsOpen: false, leavingSettings: false });
		expect(s).toEqual({
			settingsActive: false,
			navSlotMounted: false,
			navSlotLeaving: false,
			sideKeeperHidden: false,
			chatColKeeperHidden: false,
		});
	});

	test("a page destination without a second-tier panel folds the session panel", () => {
		// 看板 / PR own a single-column surface: the session list would
		// describe a view that is not on screen. The sidebar stays MOUNTED
		// (display:none) so returning to 首页 restores expanded groups.
		const s = computeSettingsShellState({
			settingsOpen: false,
			leavingSettings: false,
			pageDestinationActive: true,
		});
		expect(s.sideKeeperHidden).toBe(true);
		expect(s.chatColKeeperHidden).toBe(false);
		expect(s.settingsActive).toBe(false);
		expect(s.navSlotMounted).toBe(false);
	});

	test("scheduled destination keeps the slot visible for its second-tier panel", () => {
		// The old layout put a 260px column inside the page instead. That
		// column disappeared on the empty state and sat right of the slot, so
		// the destination still read as one container with three tabs.
		const s = computeSettingsShellState({
			settingsOpen: false,
			leavingSettings: false,
			pageDestinationActive: true,
			scheduledPanelActive: true,
		});
		expect(s.sideKeeperHidden).toBe(false);
		expect(s.chatColKeeperHidden).toBe(false);
		expect(s.settingsActive).toBe(false);
		expect(s.navSlotMounted).toBe(false);
	});

	test("capability destination keeps the slot visible for its second-tier panel", () => {
		// The three tabs used to be buttons inside the page header; they now
		// live in the rail's sidebar slot, so folding the keeper would delete
		// the destination's only navigation column.
		const s = computeSettingsShellState({
			settingsOpen: false,
			leavingSettings: false,
			pageDestinationActive: true,
			capabilityPanelActive: true,
		});
		expect(s.sideKeeperHidden).toBe(false);
		expect(s.chatColKeeperHidden).toBe(false);
		expect(s.settingsActive).toBe(false);
		expect(s.navSlotMounted).toBe(false);
	});

	test("settings takes the slot back from either second-tier panel", () => {
		for (const panel of [{ scheduledPanelActive: true }, { capabilityPanelActive: true }]) {
			const s = computeSettingsShellState({
				settingsOpen: true,
				leavingSettings: false,
				pageDestinationActive: true,
				...panel,
			});
			expect(s.sideKeeperHidden).toBe(true);
			expect(s.navSlotMounted).toBe(true);
			expect(s.chatColKeeperHidden).toBe(true);
		}
	});

	test("settings still hides both keepers while a page destination is flagged", () => {
		const s = computeSettingsShellState({
			settingsOpen: true,
			leavingSettings: false,
			pageDestinationActive: true,
		});
		expect(s.sideKeeperHidden).toBe(true);
		expect(s.chatColKeeperHidden).toBe(true);
		expect(s.navSlotMounted).toBe(true);
	});
});

describe("settingsOpenAction (open-settings request routing)", () => {
	// The overview's cards/quick links dispatch while settings is ALREADY
	// open: the request must switch section in place (the row-nonce channel
	// ⌘K uses), not drop on the floor — the old bare `if (settingsOpen)
	// return` made every in-shell dispatch a dead button.
	test("closed: the blur-open path runs, with or without a target", () => {
		expect(settingsOpenAction({ settingsOpen: false, leavingSettings: false }, "model")).toBe("open");
		expect(settingsOpenAction({ settingsOpen: false, leavingSettings: false }, undefined)).toBe("open");
	});

	test("open with a target: switch in place", () => {
		expect(settingsOpenAction({ settingsOpen: true, leavingSettings: false }, "connectors")).toBe("switch");
		expect(settingsOpenAction({ settingsOpen: true, leavingSettings: false }, "appearance")).toBe("switch");
	});

	test("open without a target: noop (event-prop accident keeps the current page)", () => {
		expect(settingsOpenAction({ settingsOpen: true, leavingSettings: false }, undefined)).toBe("noop");
	});

	test("leaving (close window): noop, the close wins", () => {
		expect(settingsOpenAction({ settingsOpen: true, leavingSettings: true }, "model")).toBe("noop");
	});
});

describe("SettingsNav interaction", () => {
	const host = document.createElement("div");
	document.body.appendChild(host);
	// One root for the whole describe: re-creating it per test trips React's
	// "container already passed to createRoot()" warning.
	const root = createRoot(host);
	const picked: string[] = [];

	function mount(activeSection: string): HTMLButtonElement[] {
		act(() => {
			root.render(
				createElement(SettingsNav, {
					extTabs: [],
					// This suite exercises the click/highlight path, not plugin
					// ownership: declare the contribution list unsettled so every
					// page keeps its row (a live registry hides unclaimed
					// plugin-owned pages once it answers).
					contributionsKnown: false,
					activeSection,
					onSelect: (id: string) => picked.push(id),
					onBack: () => {},
					query: "",
					onQueryChange: () => {},
				}),
			);
		});
		return Array.from(host.querySelectorAll<HTMLButtonElement>(".gui-settings-nav"));
	}

	test("clicking a row reports its section id (nav click → section request)", () => {
		const rows = mount("appearance");
		// The nav exposes every built-in section row plus the bottom
		// user-area entries (onboarding / what's-new) — all clickable.
		// A count floor rather than an exact number: rows are added and retired
		// as sections merge, and the behaviour under test is the click path, not
		// the tally. (27 built-in rows today; this floor guards a nav that
		// renders nothing rather than pinning the roster.)
		expect(rows.length).toBeGreaterThanOrEqual(20);
		const extensionsRow = rows.find(b => b.querySelector(".gui-settings-nav-label")?.textContent === "扩展与诊断");
		expect(extensionsRow === undefined).toBe(false);
		act(() => {
			extensionsRow!.click();
		});
		// "扩展与诊断" is the nav label of the `skills` section — the exact path of
		// the reported bug (clicking it must request skills, whose content
		// branch is the ExtensionsCenter).
		expect(picked).toContain("skills");
	});

	test("the highlight follows the activeSection prop, not click order", () => {
		const rows = mount("model");
		const active = rows.find(b => b.className.includes("gui-settings-nav--active"));
		expect(active?.querySelector(".gui-settings-nav-label")?.textContent).toBe("模型与供应商");
	});

	test("collapsed search portals out, preserves the rail, and restores focus on Escape", async () => {
		vi.spyOn(window, "matchMedia").mockReturnValue({
			matches: true,
			media: "(max-width: 900px)",
			addEventListener: () => {},
			removeEventListener: () => {},
		} as unknown as MediaQueryList);
		function ControlledNav() {
			const [query, setQuery] = useState("");
			return createElement(SettingsNav, {
				extTabs: [],
				contributionsKnown: false,
				activeSection: "appearance",
				onSelect: (id: string) => picked.push(id),
				onBack: () => {},
				query,
				onQueryChange: setQuery,
			});
		}
		act(() => root.render(createElement(ControlledNav)));
		const railCount = host.querySelectorAll(".gui-settings-nav").length;
		const fab = host.querySelector<HTMLButtonElement>(".gui-settings-search-fab")!;
		act(() => fab.click());
		expect(host.querySelector(".gui-settings-search-pop") === null).toBe(true);
		const popup = document.body.querySelector(".gui-settings-search-pop");
		expect(popup === null).toBe(false);
		const input = popup!.querySelector<HTMLInputElement>("input")!;
		const propsKey = Object.keys(input).find(key => key.startsWith("__reactProps$"))!;
		const props = (input as unknown as Record<string, { onChange(event: unknown): void }>)[propsKey]!;
		input.value = "模型";
		act(() => props.onChange({ target: input, currentTarget: input }));
		expect(host.querySelectorAll(".gui-settings-nav").length).toBe(railCount);
		const result = document.body.querySelector<HTMLButtonElement>(".gui-settings-search-pop-item")!;
		act(() => result.click());
		expect(picked).toContain("model");
		await act(async () => Bun.sleep(150));
		expect(document.body.querySelector(".gui-settings-search-pop") === null).toBe(true);
		act(() => fab.click());
		const reopenedInput = document.body.querySelector<HTMLInputElement>(".gui-settings-search-pop input")!;
		act(() => reopenedInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
		await act(async () => Bun.sleep(150));
		expect(document.body.querySelector(".gui-settings-search-pop") === null).toBe(true);
		expect(document.activeElement).toBe(fab);
	});

	test("collapsed search closes its state as well as its popup on resize", async () => {
		vi.spyOn(window, "matchMedia").mockReturnValue({
			matches: true,
			media: "(max-width: 900px)",
			addEventListener: () => {},
			removeEventListener: () => {},
		} as unknown as MediaQueryList);
		act(() =>
			root.render(
				createElement(SettingsNav, {
					extTabs: [],
					activeSection: "appearance",
					onSelect: () => {},
					onBack: () => {},
					query: "",
					onQueryChange: () => {},
				}),
			),
		);
		const fab = host.querySelector<HTMLButtonElement>(".gui-settings-search-fab")!;
		act(() => fab.click());
		expect(document.body.querySelector(".gui-settings-search-pop") === null).toBe(false);
		await act(async () => {
			window.dispatchEvent(new Event("resize"));
			await Bun.sleep(150);
		});
		expect(fab.getAttribute("aria-expanded")).toBe("false");
		expect(document.body.querySelector(".gui-settings-search-pop") === null).toBe(true);
	});
});
