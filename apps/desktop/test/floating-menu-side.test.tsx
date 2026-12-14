import "./happy-dom-shim"; // MUST be first: component module graphs touch DOM globals at evaluation time.
import { afterEach, describe, expect, test } from "bun:test";
import { useFloatingMenu } from "@musepi/client-ui-primitives";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * `useFloatingMenu` flyout side — the second half of the right-rail overflow
 * fix (2026-10-18).
 *
 * Portalling alone was not enough. The rail is flush against the window's
 * right edge, so a popup anchored to a rail button and opened DOWNWARD gets
 * shifted back into the viewport by the horizontal clamp and collapses to a
 * sliver against that edge. `side: "left"` pins the popup's RIGHT edge to the
 * anchor's LEFT edge instead, so it grows into the space the rail cannot use.
 *
 * Contracts asserted on the portalled wrapper's inline style:
 * - with `side: "left"` the popup's right edge stays left of the anchor's left
 *   edge (it flew out, not under the trigger) and inside the viewport;
 * - tall content is clamped to the viewport and scrolls internally;
 * - `side: "bottom"` (the default) is unchanged — existing menus must not move.
 */

const mounted: Root[] = [];

// happy-dom lays nothing out (every offset* is 0), so the primitive would fall
// back to its 260×300 open-time estimate. Give the popup a real measured box at
// the prototype level so placement arithmetic uses it on the FIRST pass too.
const MENU_W = 168;
const MENU_H = 120;
const widthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
const heightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");

function stubMenuSize(menuH: number = MENU_H): void {
	Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
		configurable: true,
		get(this: HTMLElement) {
			return this.classList.contains("harness-menu") ? MENU_W : (widthDescriptor?.get?.call(this) ?? 0);
		},
	});
	Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
		configurable: true,
		get(this: HTMLElement) {
			return this.classList.contains("harness-menu") ? menuH : (heightDescriptor?.get?.call(this) ?? 0);
		},
	});
}

function restoreMenuSize(): void {
	if (widthDescriptor) Object.defineProperty(HTMLElement.prototype, "offsetWidth", widthDescriptor);
	if (heightDescriptor) Object.defineProperty(HTMLElement.prototype, "offsetHeight", heightDescriptor);
}

afterEach(() => {
	while (mounted.length > 0) {
		const root = mounted.pop();
		if (root) act(() => root.unmount());
	}
	restoreMenuSize();
	document.body.innerHTML = "";
});

const VIEWPORT_W = window.innerWidth;
const VIEWPORT_H = window.innerHeight;
const EDGE_PAD = 8;
const GAP = 8;

/** A detached anchor whose viewport rect is what the contract is about. */
function stubAnchor(rect: { left: number; top: number; right: number; bottom: number }): HTMLElement {
	const el = document.createElement("button");
	const box = {
		...rect,
		width: rect.right - rect.left,
		height: rect.bottom - rect.top,
		x: rect.left,
		y: rect.top,
		toJSON: () => ({}),
	};
	el.getBoundingClientRect = () => box as DOMRect;
	document.body.appendChild(el);
	return el;
}

/** Renders an open menu for `anchor` using `side`; returns the portalled wrapper. */
function renderMenu(
	side: "bottom" | "left" | "right",
	anchor: HTMLElement,
	options: { flip?: boolean; flipMode?: "roomy" | "overflow"; menuHeight?: number } = {},
): HTMLDivElement {
	const host = document.createElement("div");
	host.id = "root";
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.push(root);

	function Harness() {
		const { renderMenu: render } = useFloatingMenu(true, () => {}, {
			className: "harness-menu",
			side,
			anchor,
			gap: GAP,
			flip: options.flip,
			flipMode: options.flipMode,
		});
		return createElement("div", null, render(createElement("div", null, "item")));
	}

	stubMenuSize(options.menuHeight);
	act(() => root.render(createElement(Harness)));

	const menu = host.querySelector<HTMLDivElement>(".harness-menu");
	if (!menu) throw new Error("the menu did not mount");
	return menu;
}

const num = (v: string): number => Number.parseFloat(v);

describe("useFloatingMenu flyout side", () => {
	test("side=left grows away from a right-edge anchor instead of under it", () => {
		// A rail button hugging the window's right edge.
		const anchorLeft = VIEWPORT_W - 60;
		const anchor = stubAnchor({ left: anchorLeft, top: 300, right: VIEWPORT_W - 28, bottom: 332 });
		const menu = renderMenu("left", anchor);

		const left = num(menu.style.left);
		expect(Number.isFinite(left)).toBe(true);
		// The popup's right edge sits left of the anchor's left edge — it flew
		// OUT into the workspace, not under the rail.
		expect(left + MENU_W).toBeLessThanOrEqual(anchorLeft);
		// Fully inside the viewport on both axes.
		expect(left).toBeGreaterThanOrEqual(EDGE_PAD);
		expect(left + MENU_W).toBeLessThanOrEqual(VIEWPORT_W - EDGE_PAD);
		expect(num(menu.style.top)).toBeGreaterThanOrEqual(EDGE_PAD);
	});

	test("side=left clamps a tall menu into the viewport and scrolls it", () => {
		const anchor = stubAnchor({
			left: VIEWPORT_W - 60,
			top: VIEWPORT_H - 40,
			right: VIEWPORT_W - 28,
			bottom: VIEWPORT_H - 8,
		});
		const menu = renderMenu("left", anchor);

		const maxHeight = num(menu.style.maxHeight);
		expect(maxHeight).toBeGreaterThan(0);
		// Room is reserved at both window edges rather than running off-window.
		expect(maxHeight).toBeLessThanOrEqual(VIEWPORT_H - EDGE_PAD * 2);
		// The shell never scrolls (its liquid-glass layers would travel with
		// the content); the inner scroll box owns the overflow.
		expect(menu.style.overflowY).toBe("");
		expect(menu.querySelector<HTMLElement>(".gui-menu-scroll")?.style.overflowY).toBe("auto");

		const top = num(menu.style.top);
		expect(top).toBeGreaterThanOrEqual(EDGE_PAD);
		expect(top + Math.min(MENU_H, maxHeight)).toBeLessThanOrEqual(VIEWPORT_H - EDGE_PAD + 0.5);
	});

	test("side=bottom (the default shape) still drops below the anchor", () => {
		const anchor = stubAnchor({ left: 400, top: 200, right: 460, bottom: 232 });
		const menu = renderMenu("bottom", anchor);

		// Existing call sites must not move: the popup hangs BELOW the anchor and
		// shares its left edge (align defaults to left).
		expect(num(menu.style.top)).toBeGreaterThanOrEqual(232);
		expect(menu.style.bottom).toBe("auto");
		expect(num(menu.style.left)).toBe(400);
	});

	test("flip=false keeps a bottom menu below even when more room is above", () => {
		// Mid-low in the viewport: default flip would prefer the larger space
		// above. The colour picker must not cover a hero sitting over the dots.
		const bottom = VIEWPORT_H - 180;
		const anchor = stubAnchor({ left: 400, top: bottom - 32, right: 460, bottom });
		const menu = renderMenu("bottom", anchor, { flip: false });
		expect(num(menu.style.top)).toBeGreaterThanOrEqual(bottom);
		expect(menu.style.bottom).toBe("auto");
	});

	test("flipMode=overflow keeps a fitting menu below despite more room above", () => {
		// Same mid-low anchor as the roomy default above: the 120px menu fits
		// in the ~172px below, so a select must hang below its trigger instead
		// of covering the rows over the field (the bot-settings picker report).
		const bottom = VIEWPORT_H - 180;
		const anchor = stubAnchor({ left: 400, top: bottom - 32, right: 460, bottom });
		const menu = renderMenu("bottom", anchor, { flipMode: "overflow" });
		expect(num(menu.style.top)).toBeGreaterThanOrEqual(bottom);
		expect(menu.style.bottom).toBe("auto");
	});

	test("flipMode=overflow flips above only when the menu overflows the bottom", () => {
		// Near the viewport bottom the 120px menu cannot fit below: flip up and
		// anchor the menu's bottom edge to the trigger's top.
		const bottom = VIEWPORT_H - 24;
		const anchor = stubAnchor({ left: 400, top: bottom - 32, right: 460, bottom });
		const menu = renderMenu("bottom", anchor, { flipMode: "overflow" });
		expect(menu.style.top).toBe("auto");
		expect(num(menu.style.bottom)).toBeGreaterThanOrEqual(0);
	});

	test("overflow mode never flips a tall menu into the smaller room above", () => {
		// The bot look popover shape: a tall hero anchor at the window top and
		// a menu taller than the room below it. Flipping up would clamp the
		// menu to the few dozen px above the hero (the reported popover
		// clipped at the window top, tabs visible, body gone). Staying below
		// scrolls in the far larger room.
		const anchor = stubAnchor({ left: 400, top: 48, right: 460, bottom: 238 });
		const menu = renderMenu("bottom", anchor, { flipMode: "overflow", menuHeight: VIEWPORT_H - 100 });
		expect(menu.style.bottom).toBe("auto");
		expect(num(menu.style.top)).toBeGreaterThanOrEqual(238);
		expect(num(menu.style.maxHeight)).toBeGreaterThan(48);
	});

	test("a menu wider than its clipping room clamps to the window, not past its edge", () => {
		// A 168px menu anchored inside a 124px-wide overflow-x clip ancestor
		// at the window's right edge (a narrow side panel): pinning to the
		// room's left edge pushes the right side off-window. The portal
		// escapes the clip ancestor, so the window room governs instead.
		const clip = document.createElement("div");
		clip.style.overflowX = "clip";
		clip.getBoundingClientRect = () =>
			({
				left: VIEWPORT_W - 124,
				top: 0,
				right: VIEWPORT_W,
				bottom: VIEWPORT_H,
				width: 124,
				height: VIEWPORT_H,
				x: VIEWPORT_W - 124,
				y: 0,
				toJSON: () => ({}),
			}) as DOMRect;
		document.body.appendChild(clip);
		const anchor = stubAnchor({
			left: VIEWPORT_W - 60,
			top: 200,
			right: VIEWPORT_W - 28,
			bottom: 232,
		});
		clip.appendChild(anchor);
		const menu = renderMenu("bottom", anchor);
		const left = num(menu.style.left);
		expect(left).toBeGreaterThanOrEqual(EDGE_PAD);
		expect(left + MENU_W).toBeLessThanOrEqual(VIEWPORT_W - EDGE_PAD + 0.5);
	});

	test("side=right opens a flyout beside its menu card, not on top of it", () => {
		// The app-menu case: the anchor is a group row INSIDE a portalled menu
		// card that is `overflow: hidden` and mid-enter (scaled to 96%). Reading
		// either as the flyout's room covered the first-level menu.
		const card = document.createElement("div");
		card.className = "gui-menu-popup";
		document.body.appendChild(card);
		Object.defineProperty(card, "offsetWidth", { configurable: true, get: () => 188 });
		card.getBoundingClientRect = () =>
			({
				left: 100,
				right: 100 + 188 * 0.96,
				top: 50,
				bottom: 300,
				width: 188 * 0.96,
				height: 250,
				x: 100,
				y: 50,
				toJSON: () => ({}),
			}) as DOMRect;
		const row = stubAnchor({ left: 104, top: 180, right: 284, bottom: 208 });
		card.appendChild(row);

		const menu = renderMenu("right", row);

		// Beside the card's LAYOUT right edge (100 + 188), not the scaled one.
		expect(num(menu.style.left)).toBeGreaterThanOrEqual(100 + 188);
		// Vertical origin follows the row at its SETTLED position: the row sits
		// 130px below the card's scaled top, so once the enter animation ends it
		// is at 50 + 130 / 0.96. Pinning the mid-animation 180 would drift.
		expect(Math.abs(num(menu.style.top) - (50 + 130 / 0.96))).toBeLessThanOrEqual(1);
	});
});
