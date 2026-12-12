import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Segmented } from "@musepi/client-core";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * Segmented drag contract (mirrors the ladders' drag feel): a press that
 * travels commits the nearest segment once on release — wherever the
 * pointer is released, since tracking lives on window listeners, never on
 * pointer capture (capturing at press retargets the click to the root and
 * kills ordinary clicks; arming it mid-move proved unreliable in Electron).
 * A press without travel stays an ordinary button click. Geometry is
 * stubbed (happy-dom has no layout): a 304px track → 100px segments after
 * the 2px inset.
 */

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
});

function Harness({ onChange }: { onChange(value: string): void }) {
	const [value, setValue] = useState("one");
	return createElement(Segmented<string>, {
		value,
		ariaLabel: "Pick",
		options: [
			{ value: "one", label: "One" },
			{ value: "two", label: "Two" },
			{ value: "three", label: "Three" },
		],
		onChange: next => {
			setValue(next);
			onChange(next);
		},
	});
}

function stubTrackRect(): HTMLElement {
	const seg = host.querySelector<HTMLElement>(".gui-seg")!;
	seg.getBoundingClientRect = () =>
		({
			x: 0,
			y: 0,
			left: 0,
			top: 0,
			width: 304,
			height: 32,
			right: 304,
			bottom: 32,
			toJSON: () => ({}),
		}) as DOMRect;
	return seg;
}

function pointer(type: string, clientX: number, target: Element): void {
	const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 });
	// React listens for pointer events by name; happy-dom has no
	// PointerEvent constructor in every version, and the handler only
	// reads clientX/button/pointerId/currentTarget.
	Object.defineProperty(event, "pointerId", { value: 7 });
	target.dispatchEvent(event);
}

describe("Segmented drag", () => {
	test("dragging to the third segment commits it once on release", async () => {
		const calls: string[] = [];
		await act(async () => {
			root.render(createElement(Harness, { onChange: (v: string) => calls.push(v) }));
		});
		const seg = stubTrackRect();
		await act(async () => pointer("pointerdown", 10, seg));
		await act(async () => pointer("pointermove", 250, seg));
		// Mid-drag the thumb follows fractionally and nothing committed yet.
		expect(calls).toEqual([]);
		expect(seg.classList.contains("gui-seg--dragging")).toBe(true);
		await act(async () => pointer("pointerup", 250, seg));
		expect(calls).toEqual(["three"]);
		expect(seg.classList.contains("gui-seg--dragging")).toBe(false);
		// The trailing click of the drag gesture cannot re-fire the segment.
		const third = seg.querySelectorAll<HTMLButtonElement>(".gui-seg-item")[2]!;
		await act(async () => third.click());
		expect(calls).toEqual(["three"]);
	});

	test("a press without travel is an ordinary click", async () => {
		const calls: string[] = [];
		await act(async () => {
			root.render(createElement(Harness, { onChange: (v: string) => calls.push(v) }));
		});
		const seg = stubTrackRect();
		const second = seg.querySelectorAll<HTMLButtonElement>(".gui-seg-item")[1]!;
		await act(async () => pointer("pointerdown", 150, seg));
		await act(async () => pointer("pointerup", 150, seg));
		await act(async () => second.click());
		expect(calls).toEqual(["two"]);
	});

	test("release outside the track still commits (window-tracked drag)", async () => {
		const calls: string[] = [];
		await act(async () => {
			root.render(createElement(Harness, { onChange: (v: string) => calls.push(v) }));
		});
		const seg = stubTrackRect();
		const first = seg.querySelectorAll<HTMLButtonElement>(".gui-seg-item")[0]!;
		await act(async () => pointer("pointerdown", 10, first));
		// The pointer leaves the track entirely: moves and the release land
		// on document.body, never on the root — window tracking commits.
		await act(async () => pointer("pointermove", 250, document.body));
		expect(calls).toEqual([]);
		expect(seg.classList.contains("gui-seg--dragging")).toBe(true);
		await act(async () => pointer("pointerup", 250, document.body));
		expect(calls).toEqual(["three"]);
		expect(seg.classList.contains("gui-seg--dragging")).toBe(false);
	});

	test("cancel settles nothing", async () => {
		const calls: string[] = [];
		await act(async () => {
			root.render(createElement(Harness, { onChange: (v: string) => calls.push(v) }));
		});
		const seg = stubTrackRect();
		await act(async () => pointer("pointerdown", 10, seg));
		await act(async () => pointer("pointermove", 250, seg));
		await act(async () => pointer("pointercancel", 250, seg));
		expect(calls).toEqual([]);
		expect(seg.classList.contains("gui-seg--dragging")).toBe(false);
	});
});
