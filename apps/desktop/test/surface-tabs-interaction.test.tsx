import "./happy-dom-shim";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { SurfaceTabStrip } from "@musepi/client-ui-layout/src/client/surface-tabs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const roots: Root[] = [];
const hosts: HTMLElement[] = [];

afterEach(() => {
	while (roots.length) {
		const root = roots.pop()!;
		act(() => root.unmount());
	}
	while (hosts.length) hosts.pop()!.remove();
});

function mount(element: React.ReactElement): HTMLElement {
	const host = document.createElement("div");
	document.body.appendChild(host);
	hosts.push(host);
	const root = createRoot(host);
	roots.push(root);
	act(() => root.render(element));
	return host;
}

describe("SurfaceTabStrip interactive audio & offscreen controls", () => {
	it("toggles mute on click and Enter/Space without activating or closing the tab", () => {
		const onActivate = vi.fn();
		const onClose = vi.fn();
		const onToggleMute = vi.fn();

		const host = mount(
			<SurfaceTabStrip
				tabs={[
					{ id: "other", title: "Other" },
					{
						id: "game",
						title: "Game",
						audio: {
							audible: true,
							muted: false,
							onToggleMute,
							muteLabel: "Mute tab",
							unmuteLabel: "Unmute tab",
						},
					},
				]}
				activeId="other"
				onActivate={onActivate}
				onClose={onClose}
				onReorder={() => {}}
			/>,
		);

		const audioBtn = host.querySelector<HTMLElement>('[data-tab-audio="audible"]');
		expect(audioBtn === null).toBe(false);
		act(() => {
			audioBtn!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
			audioBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(onToggleMute).toHaveBeenCalledTimes(1);
		expect(onActivate).not.toHaveBeenCalled();
		expect(onClose).not.toHaveBeenCalled();

		act(() => {
			audioBtn!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
			audioBtn!.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
		});
		expect(onToggleMute).toHaveBeenCalledTimes(3);
		expect(onActivate).not.toHaveBeenCalled();
		expect(onClose).not.toHaveBeenCalled();
	});

	it("marks only completely scrolled-off tabs with data-tab-offscreen and clears when width is zero or non-overflowing", () => {
		const host = mount(
			<SurfaceTabStrip
				tabs={[
					{ id: "t0", title: "T0" },
					{ id: "t1", title: "T1" },
					{ id: "t2", title: "T2" },
					{ id: "t3", title: "T3" },
				]}
				activeId="t2"
				onActivate={() => {}}
				onClose={() => {}}
				onReorder={() => {}}
			/>,
		);

		const strip = host.querySelector<HTMLElement>(".gui-surface-tabs")!;
		const tabs = [...strip.querySelectorAll<HTMLElement>(":scope > .gui-surface-tab")];
		expect(tabs).toHaveLength(4);

		// Simulate horizontal overflow: strip viewport is x=[100, 300] (width 200).
		let stripWidth = 200;
		let scrollWidth = 528;
		let clientWidth = 200;
		const tabRects = [
			{ left: -164, right: -32, width: 132 }, // completely off left
			{ left: -32, right: 100, width: 132 }, // right edge touches strip left -> offscreen
			{ left: 100, right: 232, width: 132 }, // visible
			{ left: 300, right: 432, width: 132 }, // left edge touches strip right -> offscreen
		];
		Object.defineProperty(strip, "scrollWidth", { configurable: true, get: () => scrollWidth });
		Object.defineProperty(strip, "clientWidth", { configurable: true, get: () => clientWidth });
		strip.getBoundingClientRect = () =>
			({ left: 100, right: 100 + stripWidth, width: stripWidth, top: 0, bottom: 26, height: 26 }) as DOMRect;
		tabs.forEach((el, idx) => {
			const r = tabRects[idx]!;
			el.getBoundingClientRect = () =>
				({ left: r.left, right: r.right, width: r.width, top: 0, bottom: 26, height: 26 }) as DOMRect;
		});

		act(() => {
			strip.dispatchEvent(new Event("scroll"));
		});
		expect(tabs.map(el => el.dataset.tabOffscreen)).toEqual(["true", "true", undefined, "true"]);

		// Zero-width viewport (collapsed pane / SSR) must clear all offscreen markers.
		stripWidth = 0;
		clientWidth = 0;
		act(() => {
			strip.dispatchEvent(new Event("scroll"));
		});
		expect(tabs.map(el => el.dataset.tabOffscreen)).toEqual([undefined, undefined, undefined, undefined]);

		// Re-mark, then clear when strip no longer overflows.
		stripWidth = 200;
		clientWidth = 200;
		act(() => {
			strip.dispatchEvent(new Event("scroll"));
		});
		expect(tabs[0]!.dataset.tabOffscreen).toBe("true");

		scrollWidth = 200;
		act(() => {
			strip.dispatchEvent(new Event("scroll"));
		});
		expect(tabs.map(el => el.dataset.tabOffscreen)).toEqual([undefined, undefined, undefined, undefined]);
	});
});
