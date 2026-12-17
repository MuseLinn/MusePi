import "./happy-dom-shim";
import { describe, expect, it } from "bun:test";
import { AppRail } from "@musepi/client-ui-layout/src/client/AppRail";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { railDestinationsFrom, railItemFrom, railItemsFrom } from "../src/lib/rail-destinations";

describe("rail items", () => {
	it("keeps a plugin destination that names a panel", () => {
		const items = railItemsFrom([{ id: "bot", label: "rail bot", icon: "robot-2", panelId: "bot" }]);
		expect(items[0]?.panelId).toBe("bot");
	});

	it("keeps a plugin destination without a panel", () => {
		const items = railItemsFrom([{ id: "bot", label: "rail bot", icon: "robot-2" }]);
		expect(items[0]?.panelId).toBeUndefined();
	});
});

describe("built-in destinations keep their panel", () => {
	// Regression (review Critical 1): the built-in branch once joined a
	// descriptor with a decoration that omitted `panelId`, so home / scheduled /
	// capability rendered without `panelId` — dead hover-peek and no
	// click-to-commit. Built from the REAL merged list, not hand-written items.
	const builtin = [
		{ id: "home", label: "rail sessions", icon: "chat-1", panelId: "home", order: 0 },
		{ id: "scheduled", label: "settings.scheduledTasks", icon: "calendar-schedule", panelId: "scheduled", order: 10 },
		{ id: "board", label: "settings.board", icon: "layout-column", order: 20 },
	];

	it("carries panelId from the descriptor for every destination that declared one", () => {
		const items = railDestinationsFrom(builtin, [], {}, null, () => {});
		expect(items.find(item => item.id === "home")?.panelId).toBe("home");
		expect(items.find(item => item.id === "scheduled")?.panelId).toBe("scheduled");
		// A built-in that declared no panel keeps none (single-column page).
		expect(items.find(item => item.id === "board")?.panelId).toBeUndefined();
	});

	it("keeps a merged plugin destination's own panel id", () => {
		const items = railDestinationsFrom(
			builtin,
			[{ id: "bot", label: "rail bot", icon: "robot-2", panelId: "bot" }],
			{},
			"bot",
			() => {},
		);
		const bot = items.find(item => item.id === "bot");
		expect(bot?.panelId).toBe("bot");
		expect(bot?.active).toBe(true);
	});

	it("carries the plugin-registered prboard destination and drops it when absent", () => {
		// pr-board self-registers (order 30, no panel): present only while its
		// plugin contributes it — the disable case is contributes-nothing.
		const contributed = [{ id: "prboard", label: "settings.prBoard", icon: "git-pull-request", order: 30 }];
		let selected: string | null = null;
		const items = railDestinationsFrom(builtin, contributed, {}, "prboard", (id: string) => {
			selected = id;
		});
		const prboard = items.find(item => item.id === "prboard")!;
		expect(prboard).not.toBeUndefined();
		expect(prboard.label).toBe("settings.prBoard");
		expect(prboard.icon).toBe("git-pull-request");
		expect(prboard.panelId).toBeUndefined();
		expect(prboard.active).toBe(true);
		prboard.onSelect?.();
		expect(selected).toBe("prboard");
		// Order 30 sits between board (20) and where capability (40) would be.
		const ids = items.map(item => item.id);
		expect(ids.indexOf("prboard")).toBe(ids.indexOf("board") + 1);

		const without = railDestinationsFrom(builtin, [], {}, null, () => {});
		expect(without.find(item => item.id === "prboard")).toBeUndefined();
	});

	it("falls back to a visible glyph for an icon the sprite does not know", () => {
		const item = railItemFrom({ id: "x", label: "x", icon: "not-a-real-icon" }, { onSelect() {} });
		expect(item.icon).toBe("apps-2-ai");
	});

	it("renders data-rail-panel and a hover handler for a BUILT-IN id", async () => {
		// The regression was invisible to hand-written fixtures: it needs the
		// real builder feeding the real rail. Home must report its panel.
		const items = railDestinationsFrom(builtin, [], {}, null, () => {});
		let peeked: string | undefined;
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () =>
			root.render(
				createElement(AppRail, {
					destinations: items,
					panelAvailable: true,
					onTogglePanel() {},
					onPeekPanel: (id: string) => {
						peeked = id;
					},
					onPeekEnd() {},
				}),
			),
		);
		const home = host.querySelector<HTMLElement>('[data-rail-destination="home"]')!;
		expect(home.getAttribute("data-rail-panel")).toBe("home");
		// A panel-less built-in still reports none and starts no peek.
		expect(host.querySelector('[data-rail-destination="board"]')?.hasAttribute("data-rail-panel") !== true).toBe(
			true,
		);
		await act(async () => root.unmount());
		document.body.innerHTML = "";
		expect(peeked).toBeUndefined();
	});
});

describe("a plugin destination can carry the selection in its glyph", () => {
	it("resolves a host-known morph pair so the icon changes shape when current", () => {
		const item = railItemFrom(
			{ id: "bot", label: "rail bots", icon: "robot", morphIcon: { idle: "bot", current: "bot" } },
			{ onSelect() {} },
		);
		// The pair is icon DATA, not a name: `MorphIcon` reads geometry the
		// sprite cannot supply.
		expect(item.morphIcon === undefined).toBe(false);
		expect(item.morphIcon?.idle).not.toBe(item.morphIcon?.current);
	});

	it("resolves the prboard morph pair for the plugin-registered rail row (W456)", () => {
		const item = railItemFrom(
			{
				id: "prboard",
				label: "settings.prBoard",
				icon: "git-pull-request",
				morphIcon: { idle: "prboard", current: "prboard" },
			},
			{ onSelect() {} },
		);
		expect(item.icon).toBe("git-pull-request");
		expect(item.morphIcon === undefined).toBe(false);
		expect(item.morphIcon?.idle).not.toBe(item.morphIcon?.current);
	});

	it("drops a name the host does not know, leaving the static icon", () => {
		const item = railItemFrom(
			{ id: "bot", label: "rail bots", icon: "robot", morphIcon: { idle: "made-up", current: "made-up" } },
			{ onSelect() {} },
		);
		// A morph is decoration: an unknown name must not make the lane vanish.
		expect(item.morphIcon).toBeUndefined();
		expect(item.icon).toBe("robot");
	});

	it("never lets a prototype name reach the sprite lookup", () => {
		// `in` would accept `toString`; the glyph would render as an empty <use>.
		const item = railItemFrom({ id: "x", label: "x", icon: "toString" }, { onSelect() {} });
		expect(item.icon).toBe("apps-2-ai");
	});
});
