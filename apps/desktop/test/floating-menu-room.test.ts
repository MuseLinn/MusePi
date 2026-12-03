import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { menuRoom } from "../src/lib/use-floating-menu";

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
});
