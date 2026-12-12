import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useSlidingThumb } from "../src/lib/use-sliding-thumb";

/**
 * Wiring contract for the shared sliding thumb. Geometry (offsets) is 0
 * under happy-dom, so this asserts placement state only — the real travel
 * distance and easing are covered by the Chromium probes
 * (model-menu-filter-rail, pr-board).
 */
function Harness(): React.ReactNode {
	const [active, setActive] = useState<string | null>("b");
	const thumb = useSlidingThumb(active);
	return createElement(
		"div",
		{ ref: thumb.setRoot, onScroll: thumb.onScroll, className: "thumb-host" },
		createElement("span", { className: "gui-slide-thumb", ref: thumb.thumbRef, "aria-hidden": "true" }),
		["a", "b", "c"].map(key =>
			createElement(
				"button",
				{
					key,
					type: "button",
					"data-thumb-active": active === key ? "" : undefined,
					onClick: () => setActive(key === active ? null : key),
				},
				key,
			),
		),
	);
}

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

describe("useSlidingThumb", () => {
	test("paints the thumb on the active row and hides it when none is active", async () => {
		await act(async () => {
			root.render(createElement(Harness));
		});
		const thumb = host.querySelector<HTMLSpanElement>(".gui-slide-thumb")!;
		expect(thumb.style.opacity).toBe("1");
		expect(thumb.style.transform).toContain("translate3d(0px, 0px, 0)");

		const activeRow = host.querySelectorAll("button")[1]!;
		await act(async () => activeRow.click());
		expect(thumb.style.opacity).toBe("0");
		expect(host.querySelectorAll("[data-thumb-active]").length).toBe(0);

		const firstRow = host.querySelectorAll("button")[0]!;
		await act(async () => firstRow.click());
		expect(thumb.style.opacity).toBe("1");
		expect(host.querySelectorAll("[data-thumb-active]").length).toBe(1);
	});
});
