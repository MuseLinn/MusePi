import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Switch } from "@musepi/client-ui-settings-form";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * Switch drag contract (mirrors the ladders): press+travel commits the
 * side the knob rests on, once, on release; a plain click toggles; a
 * cancelled gesture writes nothing. Geometry is stubbed (happy-dom has
 * no layout): a 36px track, 16px knob, 16px of travel.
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

function Harness({ onChange }: { onChange(next: boolean): void }) {
	const [checked, setChecked] = useState(false);
	return createElement(Switch, {
		checked,
		ariaLabel: "Toggle",
		onChange: next => {
			setChecked(next);
			onChange(next);
		},
	});
}

function stubRects(): HTMLElement {
	const track = host.querySelector<HTMLElement>(".gui-toggle")!;
	const knob = host.querySelector<HTMLElement>(".gui-toggle-knob")!;
	track.getBoundingClientRect = () =>
		({ x: 0, y: 0, left: 0, top: 0, width: 36, height: 20, right: 36, bottom: 20, toJSON: () => ({}) }) as DOMRect;
	knob.getBoundingClientRect = () =>
		({ x: 2, y: 2, left: 2, top: 2, width: 16, height: 16, right: 18, bottom: 18, toJSON: () => ({}) }) as DOMRect;
	return track;
}

function pointer(type: string, clientX: number, target: Element): void {
	const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 });
	Object.defineProperty(event, "pointerId", { value: 3 });
	target.dispatchEvent(event);
}

describe("Switch drag", () => {
	test("dragging right commits on once on release and swallows the click", async () => {
		const calls: boolean[] = [];
		await act(async () => {
			root.render(createElement(Harness, { onChange: (n: boolean) => calls.push(n) }));
		});
		const track = stubRects();
		await act(async () => pointer("pointerdown", 4, track));
		await act(async () => pointer("pointermove", 30, track));
		expect(calls).toEqual([]);
		expect(track.classList.contains("gui-toggle--dragging")).toBe(true);
		await act(async () => pointer("pointerup", 30, track));
		expect(calls).toEqual([true]);
		expect(track.classList.contains("gui-toggle--dragging")).toBe(false);
		await act(async () => track.click());
		expect(calls).toEqual([true]);
	});

	test("a plain click toggles", async () => {
		const calls: boolean[] = [];
		await act(async () => {
			root.render(createElement(Harness, { onChange: (n: boolean) => calls.push(n) }));
		});
		const track = stubRects();
		await act(async () => pointer("pointerdown", 10, track));
		await act(async () => pointer("pointerup", 10, track));
		await act(async () => track.click());
		expect(calls).toEqual([true]);
	});

	test("dragging back left commits off; cancel writes nothing", async () => {
		const calls: boolean[] = [];
		await act(async () => {
			root.render(createElement(Harness, { onChange: (n: boolean) => calls.push(n) }));
		});
		const track = stubRects();
		await act(async () => track.click());
		expect(calls).toEqual([true]);
		await act(async () => pointer("pointerdown", 34, track));
		await act(async () => pointer("pointermove", 4, track));
		await act(async () => pointer("pointerup", 4, track));
		expect(calls).toEqual([true, false]);
		// Cancel mid-drag: no commit.
		await act(async () => pointer("pointerdown", 4, track));
		await act(async () => pointer("pointermove", 34, track));
		await act(async () => pointer("pointercancel", 34, track));
		expect(calls).toEqual([true, false]);
	});
});
