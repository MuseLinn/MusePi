import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { menuRoom } from "@musepi/client-ui-primitives";

/**
 * A floating menu is portalled, so the window is not always the room it can
 * be seen in. A side panel, a dialog scroller or a peek card clips sideways;
 * measuring only the viewport lets the popup sit under that column.
 */

afterEach(() => {
	document.body.innerHTML = "";
});

function box(left: number, right: number): DOMRect {
	return {
		left,
		right,
		top: 0,
		bottom: 400,
		width: right - left,
		height: 400,
		x: left,
		y: 0,
		toJSON: () => ({}),
	} as DOMRect;
}

describe("menuRoom", () => {
	it("cuts the window to the nearest ancestor that clips sideways", () => {
		const clip = document.createElement("div");
		clip.style.overflowX = "clip";
		clip.getBoundingClientRect = () => box(80, 500);
		const inner = document.createElement("button");
		clip.append(inner);
		document.body.append(clip);
		expect(menuRoom(inner, { width: 1000 })).toEqual({ left: 80, right: 500 });
	});

	it("skips overflow-x visible ancestors and uses the window", () => {
		const wrap = document.createElement("div");
		wrap.style.overflowX = "visible";
		const inner = document.createElement("button");
		wrap.append(inner);
		document.body.append(wrap);
		expect(menuRoom(inner, { width: 1000 })).toEqual({ left: 0, right: 1000 });
	});

	it("prefers a closer clip over a wider ancestor", () => {
		const outer = document.createElement("div");
		outer.style.overflowX = "hidden";
		outer.getBoundingClientRect = () => box(0, 800);
		const innerClip = document.createElement("div");
		innerClip.style.overflowX = "auto";
		innerClip.getBoundingClientRect = () => box(200, 480);
		const inner = document.createElement("button");
		innerClip.append(inner);
		outer.append(innerClip);
		document.body.append(outer);
		expect(menuRoom(inner, { width: 1200 })).toEqual({ left: 200, right: 480 });
	});

	it("skips a menu card's own overflow when measuring a flyout", () => {
		// A menu card is `overflow: hidden` for its rounded corners, but it is a
		// portalled layer: its flyout is not clipped by it, so counting it as the
		// room pinned every flyout on top of the menu that opened it.
		const card = document.createElement("div");
		card.className = "gui-menu-popup";
		card.style.overflowX = "hidden";
		card.getBoundingClientRect = () => box(100, 288);
		const inner = document.createElement("button");
		card.append(inner);
		document.body.append(card);
		expect(menuRoom(inner, { width: 1000 })).toEqual({ left: 0, right: 1000 });
	});

	it("skips the menu's own scroll box when measuring a flyout", () => {
		// The scroll box is internal to the portalled card; its computed
		// overflow-x is `auto` whenever overflow-y scrolls, so counting it
		// would shrink the room back to the card and pin flyouts on top of
		// the menu that opened them.
		const card = document.createElement("div");
		card.className = "gui-menu-popup";
		card.style.overflowX = "hidden";
		card.getBoundingClientRect = () => box(100, 288);
		const scroll = document.createElement("div");
		scroll.className = "gui-menu-scroll";
		scroll.style.overflowX = "auto";
		scroll.getBoundingClientRect = () => box(100, 288);
		const inner = document.createElement("button");
		scroll.append(inner);
		card.append(scroll);
		document.body.append(card);
		expect(menuRoom(inner, { width: 1000 })).toEqual({ left: 0, right: 1000 });
	});

	it("still respects a real clipper OUTSIDE the menu card", () => {
		const panel = document.createElement("div");
		panel.style.overflowX = "clip";
		panel.getBoundingClientRect = () => box(80, 500);
		const card = document.createElement("div");
		card.className = "gui-menu-popup";
		card.style.overflowX = "hidden";
		card.getBoundingClientRect = () => box(100, 288);
		const inner = document.createElement("button");
		card.append(inner);
		panel.append(card);
		document.body.append(panel);
		expect(menuRoom(inner, { width: 1000 })).toEqual({ left: 80, right: 500 });
	});
});
