import "./happy-dom-shim"; // MUST be first: component module graphs define HTMLElement subclasses at evaluation time.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { type MarketplaceCardEntry, MarketplaceGrid, setLocale } from "@musepi/client-core";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

/**
 * Collection sheet layering/interaction contract (能力中心 → 插件市场 → 合集):
 *
 * 1. The sheet portals to document.body. In place it was trapped inside the
 *    capability scroller: the pane's filled entrance transform and the glass
 *    page card are containing blocks for `position: fixed`, so `inset: 0`
 *    covered the whole scroll height instead of the viewport and the sheet
 *    scrolled away with the list.
 * 2. Escape closes it (claimed on document capture) and focus returns to
 *    the card that opened it; opening moves focus into the sheet.
 * 3. The wheel over the sheet's non-scrolling chrome is owned by the layer
 *    (prevented + driven into the member list), never chained to the page
 *    behind the modal.
 */

setLocale("zh-CN");
beforeEach(() => {
	localStorage.clear();
});
afterAll(() => {
	setLocale("en-US");
});

const ENTRIES: MarketplaceCardEntry[] = [
	{ name: "alpha", description: "Alpha tool", installed: true, marketplace: "default" },
	{ name: "beta", description: "Beta tool", marketplace: "default" },
	{ name: "gamma", description: "Gamma tool", marketplace: "default" },
];

const COLLECTIONS = [
	{ id: "task-flow", title: "任务与流程", blurb: "长任务有头有尾。", appRefs: ["alpha", "beta", "gamma"] },
];

async function flush(): Promise<void> {
	await act(async () => {
		await Promise.resolve();
	});
}

async function renderMarket(): Promise<{ host: HTMLDivElement; unmount(): Promise<void> }> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(createElement(MarketplaceGrid, { entries: ENTRIES, collections: COLLECTIONS }));
	});
	await flush();
	return {
		host,
		async unmount() {
			await act(async () => {
				root.unmount();
			});
			host.remove();
		},
	};
}

describe("marketplace collection sheet", () => {
	test("portals to the body, owns Escape/focus, and returns focus to its card", async () => {
		const { host, unmount } = await renderMarket();
		const card = document.querySelector<HTMLButtonElement>(".mpc-card--hero");
		expect(card === null).toBe(false);

		await act(async () => {
			card!.click();
		});
		await flush();

		const layer = document.querySelector<HTMLElement>(".mpc-sheet-layer");
		expect(layer === null).toBe(false);
		// Portal: the layer's parent is the body, not the render host — a
		// transformed/scrolling ancestor can no longer trap `fixed`.
		expect(layer!.parentElement).toBe(document.body);
		expect(host.contains(layer)).toBe(false);
		expect(document.querySelector(".mpc-sheet")?.getAttribute("aria-label")).toBe("任务与流程");

		// Focus moved into the sheet on open.
		const closeButton = document.querySelector<HTMLButtonElement>(".mpc-sheet-close");
		expect(closeButton === null).toBe(false);
		expect(document.activeElement).toBe(closeButton);

		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		});
		await flush();

		expect(document.querySelector(".mpc-sheet-layer") === null).toBe(true);
		// Focus returned to the card that opened the sheet.
		expect(document.activeElement).toBe(card);

		await unmount();
	});

	test("wheel over the sheet chrome drives the member list instead of the page behind", async () => {
		const { unmount } = await renderMarket();
		const card = document.querySelector<HTMLButtonElement>(".mpc-card--hero")!;

		await act(async () => {
			card.click();
		});
		await flush();

		const list = document.querySelector<HTMLElement>(".mpc-sheet-list");
		const head = document.querySelector<HTMLElement>(".mpc-sheet-head");
		expect(list === null).toBe(false);
		expect(head === null).toBe(false);

		const wheel = new window.WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true });
		await act(async () => {
			head!.dispatchEvent(wheel);
		});
		await flush();

		// The layer swallows the wheel (no chaining to the scroller behind)
		// and applies the delta to its own list.
		expect(wheel.defaultPrevented).toBe(true);
		expect(list!.scrollTop).toBeGreaterThan(0);

		await unmount();
	});
});
