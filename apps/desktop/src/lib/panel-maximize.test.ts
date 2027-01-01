import { describe, expect, it } from "bun:test";
import {
	cancelPendingMaximizeCollapse,
	collapseMaximizedPanel,
	computeCollapseSpacerDelayFrac,
	exitPanelMaximized,
	getPanelMaximized,
	installPanelMaximizeController,
	measurePanelMaximizedGeometry,
	panelMaximizeColumn,
	panelSeamX,
	pinMaximizedForClip,
	releaseMaximizedClipPin,
	seamAnchorRight,
	setPanelMaximized,
	updatePanelMaximized,
} from "@musepi/client-core/src/lib/panel-maximize";
import { Window } from "happy-dom";

/**
 * The right panel's width grip sits in the middle of the gap between the scene
 * card (or the docked session-info card beside it) and the panel. `null` is
 * the contract that hides the band: a band left at its previous seam is the
 * reported "握把错位" after a scene swap.
 */
describe("panelSeamX", () => {
	it("sits in the middle of the card/panel gap", () => {
		expect(panelSeamX({ right: 1000 }, { left: 1016 }, 1600)).toBe(1008);
	});

	it("places nothing without a card", () => {
		expect(panelSeamX(null, { left: 1016 }, 1600)).toBeNull();
	});

	it("places nothing when the card is parked off-screen", () => {
		expect(panelSeamX({ right: 0 }, { left: 1016 }, 1600)).toBeNull();
		expect(panelSeamX({ right: 1600 }, { left: 0 }, 1600)).toBeNull();
	});

	it("keeps the seam when the panel covers the card (maximized)", () => {
		// Worst case for the old `cardRect.right >= panelRect.left` guard: a
		// left-parked scene card under a maximized panel still has a seam.
		expect(panelSeamX({ right: 1200 }, { left: 280 }, 1600)).toBe(740);
	});
});

describe("seamAnchorRight", () => {
	it("uses the docked session-info card right edge when the seat is open", () => {
		expect(seamAnchorRight({ right: 700 }, { right: 1004, width: 304, height: 600 }, { right: 996 })).toEqual({
			right: 996,
		});
	});

	it("clips to the seat edge while the session-info seat is shrinking closed", () => {
		expect(seamAnchorRight({ right: 860 }, { right: 1004, width: 144, height: 600 }, { right: 1148 })).toEqual({
			right: 1004,
		});
	});

	it("falls back to the scene card when the seat is closed or absent", () => {
		expect(seamAnchorRight({ right: 1000 }, { right: 1000, width: 0, height: 600 }, { right: 1000 })).toEqual({
			right: 1000,
		});
		expect(seamAnchorRight({ right: 1000 }, null, null)).toEqual({ right: 1000 });
		expect(seamAnchorRight(null, null, null)).toBeNull();
	});
});

describe("split-mode maximize anchor", () => {
	it("covers full .gui-workbench-panes including split headers when outside .gui-chat-surface", () => {
		const win = new Window();
		const doc = win.document;
		const frame = doc.createElement("div");
		frame.className = "gui-workbench-frame";
		frame.setAttribute("data-split-active", "true");
		const panes = doc.createElement("div");
		panes.className = "gui-workbench-panes";
		panes.getBoundingClientRect = (() => ({
			left: 80,
			top: 0,
			width: 900,
			height: 680,
			right: 980,
			bottom: 680,
		})) as never;
		const card = doc.createElement("div");
		card.className = "gui-split-pane-card";
		card.getBoundingClientRect = (() => ({
			left: 80,
			top: 48,
			width: 446,
			height: 632,
			right: 526,
			bottom: 680,
		})) as never;
		panes.appendChild(card);
		const dock = doc.createElement("div");
		dock.className = "gui-workbench-right-dock";
		const panel = doc.createElement("aside");
		panel.className = "gui-pane-right--inner";
		dock.appendChild(panel);
		frame.appendChild(panes);
		frame.appendChild(dock);
		doc.body.appendChild(frame);

		expect(panelMaximizeColumn(panel as unknown as HTMLElement) === (panes as unknown as HTMLElement)).toBe(true);
		measurePanelMaximizedGeometry(panel as unknown as HTMLElement);
		expect(panel.style.getPropertyValue("--pane-max-left")).toBe("80px");
		expect(panel.style.getPropertyValue("--pane-max-top")).toBe("0px");
		expect(panel.style.getPropertyValue("--pane-max-width")).toBe("900px");
		expect(panel.style.getPropertyValue("--pane-max-height")).toBe("680px");
	});
});

describe("portaled topbar maximize button", () => {
	it("toggles maximize on .gui-pane-right--inner when clicked inside #gui-right-panel-head-slot", () => {
		const win = new Window();
		const prevWindow = globalThis.window;
		const prevDocument = globalThis.document;
		const prevElement = globalThis.Element;
		const prevHTMLElement = globalThis.HTMLElement;
		const prevMouseEvent = globalThis.MouseEvent;
		globalThis.window = win as unknown as typeof window;
		globalThis.document = win.document as unknown as Document;
		globalThis.Element = win.Element as unknown as typeof Element;
		globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
		globalThis.MouseEvent = win.MouseEvent as unknown as typeof MouseEvent;
		const dispose = installPanelMaximizeController();
		try {
			const frame = win.document.createElement("div");
			frame.className = "gui-workbench-frame";
			const topbar = win.document.createElement("div");
			topbar.className = "gui-workbench-topbar";
			const slot = win.document.createElement("div");
			slot.id = "gui-right-panel-head-slot";
			const btn = win.document.createElement("button");
			btn.className = "gui-pane-tool";
			btn.setAttribute("data-panel-maximize", "");
			slot.appendChild(btn);
			topbar.appendChild(slot);

			const panel = win.document.createElement("aside");
			panel.className = "gui-pane-right--inner";
			frame.append(topbar, panel);
			win.document.body.appendChild(frame);

			btn.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
			expect(getPanelMaximized()).toBe(true);
			expect(panel.classList.contains("gui-pane-right--maximized")).toBe(true);

			exitPanelMaximized(panel as unknown as HTMLElement, { sync: false, restoreWidth: false });
			expect(getPanelMaximized()).toBe(false);
		} finally {
			dispose();
			globalThis.window = prevWindow;
			globalThis.document = prevDocument;
			globalThis.Element = prevElement;
			globalThis.HTMLElement = prevHTMLElement;
			globalThis.MouseEvent = prevMouseEvent;
		}
	});
});

describe("single-session maximized header pin & collapse rect pin", () => {
	it("starts body below topbar when #gui-right-panel-head-slot keeps .gui-pane-head and pins rect on collapse", () => {
		const win = new Window();
		const prevWindow = globalThis.window;
		const prevDocument = globalThis.document;
		const prevElement = globalThis.Element;
		const prevHTMLElement = globalThis.HTMLElement;
		globalThis.window = win as unknown as typeof window;
		globalThis.document = win.document as unknown as Document;
		globalThis.Element = win.Element as unknown as typeof Element;
		globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
		try {
			const frame = win.document.createElement("div");
			frame.className = "gui-workbench-frame";
			const topbar = win.document.createElement("div");
			topbar.className = "gui-workbench-topbar";
			topbar.getBoundingClientRect = (() => ({
				left: 0,
				top: 0,
				right: 1280,
				bottom: 42,
				width: 1280,
				height: 42,
			})) as never;
			const slot = win.document.createElement("div");
			slot.id = "gui-right-panel-head-slot";
			const head = win.document.createElement("div");
			head.className = "gui-pane-head";
			slot.appendChild(head);
			topbar.appendChild(slot);

			const surface = win.document.createElement("div");
			surface.className = "gui-chat-surface";
			const card = win.document.createElement("div");
			card.className = "gui-chat-column";
			card.getBoundingClientRect = (() => ({
				left: 260,
				top: 42,
				right: 900,
				bottom: 720,
				width: 640,
				height: 678,
			})) as never;
			const rail = win.document.createElement("div");
			rail.className = "gui-right-rail";
			rail.getBoundingClientRect = (() => ({
				left: 1236,
				top: 42,
				right: 1280,
				bottom: 720,
				width: 44,
				height: 678,
			})) as never;
			const panel = win.document.createElement("aside");
			panel.className = "gui-pane-right--inner gui-pane-right--maximized";
			surface.append(card, panel, rail);
			frame.append(topbar, surface);
			win.document.body.appendChild(frame);

			measurePanelMaximizedGeometry(panel as unknown as HTMLElement);
			expect(panel.style.getPropertyValue("--pane-max-left")).toBe("260px");
			expect(panel.style.getPropertyValue("--pane-max-top")).toBe("42px");
			expect(panel.style.getPropertyValue("--pane-max-width")).toBe("976px");
			expect(panel.style.getPropertyValue("--pane-max-height")).toBe("678px");

			// Simulate React flipping open=false (dropping maximized class & CSS vars)
			setPanelMaximized(true);
			panel.classList.remove("gui-pane-right--maximized");
			panel.style.removeProperty("--pane-max-left");
			panel.style.removeProperty("--pane-max-top");
			collapseMaximizedPanel(panel as unknown as HTMLElement);
			expect(getPanelMaximized()).toBe(false);
			expect(win.document.documentElement.dataset.rightPanelMaximized).toBeUndefined();
			expect(panel.classList.contains("gui-pane-right--collapsing-max")).toBe(true);
			expect(panel.style.left).toBe("260px");
			expect(panel.style.top).toBe("42px");
			expect(panel.style.width).toBe("976px");
			expect(panel.style.height).toBe("678px");
			expect(panel.style.transform).toBe("translateX(48px)");
			cancelPendingMaximizeCollapse(panel as unknown as HTMLElement);
			expect(panel.classList.contains("gui-pane-right--collapsing-max")).toBe(false);
			expect(panel.style.transform).toBe("");
			exitPanelMaximized(panel as unknown as HTMLElement, { sync: false, restoreWidth: false });
			expect(panel.classList.contains("gui-pane-right--collapsing-max")).toBe(false);

			// Clip-to-anchor collapse prefers the live positive rect over stale
			// cached geometry, clears maximize store state immediately, and does
			// not mutate transform so WAAPI clip-path shrinks straight to the
			// top-right collapse button.
			setPanelMaximized(true);
			panel.classList.add("gui-pane-right--maximized");
			measurePanelMaximizedGeometry(panel as unknown as HTMLElement);
			panel.getBoundingClientRect = (() => ({
				left: 272,
				top: 42,
				right: 1236,
				bottom: 720,
				width: 964,
				height: 678,
			})) as never;
			pinMaximizedForClip(panel as unknown as HTMLElement);
			expect(getPanelMaximized()).toBe(false);
			expect(win.document.documentElement.dataset.rightPanelMaximized).toBeUndefined();
			expect(panel.dataset.clipCollapsingMax).toBe("true");
			expect(panel.style.left).toBe("272px");
			expect(panel.style.width).toBe("964px");
			expect(panel.style.top).toBe("42px");
			expect(panel.style.transform).toBe("");
			// ContextPanel's collapse effect must no-op while clip owns exit.
			collapseMaximizedPanel(panel as unknown as HTMLElement);
			expect(panel.style.transform).toBe("");
			releaseMaximizedClipPin(panel as unknown as HTMLElement);
			expect(panel.dataset.clipCollapsingMax).toBeUndefined();
			expect(panel.classList.contains("gui-pane-right--collapsing-max")).toBe(false);
		} finally {
			globalThis.window = prevWindow;
			globalThis.document = prevDocument;
			globalThis.Element = prevElement;
			globalThis.HTMLElement = prevHTMLElement;
		}
	});
});

describe("2-phase maximized clip collapse spacer choreography", () => {
	it("clamps spacer shrink delay fraction to [0.25, 0.65]", () => {
		expect(computeCollapseSpacerDelayFrac(1000, 300)).toBe(0.65);
		expect(computeCollapseSpacerDelayFrac(1000, 500)).toBe(0.5);
		expect(computeCollapseSpacerDelayFrac(1000, 900)).toBe(0.25);
		expect(computeCollapseSpacerDelayFrac(300, 300)).toBe(0.25);
		expect(computeCollapseSpacerDelayFrac(0, 300)).toBe(0.25);
	});

	it("animates .gui-pane-max-spacer in phase 2 and cancels cleanly on release", () => {
		const win = new Window();
		const prevWindow = globalThis.window;
		const prevDocument = globalThis.document;
		const prevElement = globalThis.Element;
		const prevHTMLElement = globalThis.HTMLElement;
		const prevGetComputedStyle = globalThis.getComputedStyle;
		globalThis.window = win as unknown as typeof window;
		globalThis.document = win.document as unknown as Document;
		globalThis.Element = win.Element as unknown as typeof Element;
		globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
		globalThis.getComputedStyle = (() => ({
			getPropertyValue: (name: string) =>
				name === "--duration-one-take" ? "320ms" : name === "--ease-one-take" ? "ease-out" : "",
		})) as never;
		try {
			const surface = win.document.createElement("div");
			surface.className = "gui-chat-surface";
			const card = win.document.createElement("div");
			card.className = "gui-chat-column";
			card.getBoundingClientRect = (() => ({
				left: 260,
				top: 42,
				right: 940,
				bottom: 720,
				width: 680,
				height: 678,
			})) as never;
			const panel = win.document.createElement("aside");
			panel.className = "gui-pane-right--inner";
			panel.style.width = "300px";
			panel.getBoundingClientRect = (() => ({
				left: 940,
				top: 42,
				right: 1240,
				bottom: 720,
				width: 300,
				height: 678,
			})) as never;
			surface.append(card, panel);
			win.document.body.appendChild(surface);

			updatePanelMaximized(panel as unknown as HTMLElement, true);
			const spacer = surface.querySelector(".gui-pane-max-spacer") as unknown as HTMLElement | null;
			expect(spacer !== null).toBe(true);

			let capturedKeyframes: Keyframe[] | undefined;
			let capturedOptions: KeyframeAnimationOptions | undefined;
			let cancelled = 0;
			(spacer as unknown as { animate: HTMLElement["animate"] }).animate = ((
				keyframes: Keyframe[],
				options: KeyframeAnimationOptions,
			) => {
				capturedKeyframes = keyframes;
				capturedOptions = options;
				return {
					cancel: () => {
						cancelled += 1;
					},
				} as unknown as Animation;
			}) as HTMLElement["animate"];

			panel.getBoundingClientRect = (() => ({
				left: 240,
				top: 42,
				right: 1240,
				bottom: 720,
				width: 1000,
				height: 678,
			})) as never;
			pinMaximizedForClip(panel as unknown as HTMLElement);
			expect(capturedKeyframes as unknown).toEqual([
				{ width: "300px", flexBasis: "300px", offset: 0 },
				{ width: "300px", flexBasis: "300px", offset: 0.65 },
				{ width: "0px", flexBasis: "0px", offset: 1 },
			]);
			expect(capturedOptions as unknown).toEqual({ duration: 320, easing: "ease-out", fill: "forwards" });

			releaseMaximizedClipPin(panel as unknown as HTMLElement);
			expect(cancelled).toBe(1);
			expect(surface.querySelector(".gui-pane-max-spacer") === null).toBe(true);
		} finally {
			globalThis.window = prevWindow;
			globalThis.document = prevDocument;
			globalThis.Element = prevElement;
			globalThis.HTMLElement = prevHTMLElement;
			globalThis.getComputedStyle = prevGetComputedStyle;
		}
	});
});

describe("real app.tsx .gui-chat-col topbar & split-pane isolation", () => {
	it("resolves .gui-workbench-topbar and #gui-right-panel-head-slot from .gui-chat-col sibling", () => {
		const win = new Window();
		const prevWindow = globalThis.window;
		const prevDocument = globalThis.document;
		const prevElement = globalThis.Element;
		const prevHTMLElement = globalThis.HTMLElement;
		const prevMouseEvent = globalThis.MouseEvent;
		globalThis.window = win as unknown as typeof window;
		globalThis.document = win.document as unknown as Document;
		globalThis.Element = win.Element as unknown as typeof Element;
		globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
		globalThis.MouseEvent = win.MouseEvent as unknown as typeof MouseEvent;
		const dispose = installPanelMaximizeController();
		try {
			// Mirror apps/desktop/src/app.tsx: .gui-workbench-topbar sits inside
			// .gui-chat-col as a sibling of .gui-chat-col-keeper (outside .gui-workbench-frame).
			const chatCol = win.document.createElement("div");
			chatCol.className = "gui-chat-col";

			const topbar = win.document.createElement("div");
			topbar.className = "gui-workbench-topbar";
			topbar.getBoundingClientRect = (() => ({
				left: 0,
				top: 0,
				right: 1280,
				bottom: 44,
				width: 1280,
				height: 44,
			})) as never;
			const slot = win.document.createElement("div");
			slot.id = "gui-right-panel-head-slot";
			slot.className = "gui-right-panel-head-slot--morphing";
			const head = win.document.createElement("div");
			head.className = "gui-pane-head";
			const btn = win.document.createElement("button");
			btn.className = "gui-pane-tool";
			btn.setAttribute("data-panel-maximize", "");
			head.appendChild(btn);
			slot.appendChild(head);
			topbar.appendChild(slot);

			const keeper = win.document.createElement("div");
			keeper.className = "gui-chat-col-keeper";
			const surface = win.document.createElement("div");
			surface.className = "gui-surface-area gui-chat-surface";
			const frame = win.document.createElement("div");
			frame.className = "gui-workbench-frame";
			const card = win.document.createElement("div");
			card.className = "gui-chat-column";
			card.getBoundingClientRect = (() => ({
				left: 260,
				top: 40,
				right: 920,
				bottom: 720,
				width: 660,
				height: 680,
			})) as never;
			const rail = win.document.createElement("div");
			rail.className = "gui-right-rail";
			rail.getBoundingClientRect = (() => ({
				left: 1236,
				top: 44,
				right: 1280,
				bottom: 720,
				width: 44,
				height: 676,
			})) as never;
			const panel = win.document.createElement("aside");
			panel.className = "gui-pane-right--inner";
			frame.append(card, panel, rail);
			surface.appendChild(frame);
			keeper.appendChild(surface);
			chatCol.append(topbar, keeper);
			win.document.body.appendChild(chatCol);

			btn.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
			expect(getPanelMaximized()).toBe(true);
			expect(panel.classList.contains("gui-pane-right--maximized")).toBe(true);
			measurePanelMaximizedGeometry(panel as unknown as HTMLElement);
			// Portaled head kept in topbar -> maximized body starts at topbar.bottom (44), not card.top (40).
			expect(panel.style.getPropertyValue("--pane-max-top")).toBe("44px");
			expect(panel.style.getPropertyValue("--pane-max-left")).toBe("260px");
			expect(panel.style.getPropertyValue("--pane-max-width")).toBe("976px");

			exitPanelMaximized(panel as unknown as HTMLElement, { sync: false, restoreWidth: false });
			expect(slot.classList.contains("gui-right-panel-head-slot--morphing")).toBe(false);
		} finally {
			dispose();
			globalThis.window = prevWindow;
			globalThis.document = prevDocument;
			globalThis.Element = prevElement;
			globalThis.HTMLElement = prevHTMLElement;
			globalThis.MouseEvent = prevMouseEvent;
		}
	});

	it("does not match the single-session #gui-right-panel-head-slot from inside a .gui-split-pane", () => {
		const win = new Window();
		const prevWindow = globalThis.window;
		const prevDocument = globalThis.document;
		const prevElement = globalThis.Element;
		const prevHTMLElement = globalThis.HTMLElement;
		globalThis.window = win as unknown as typeof window;
		globalThis.document = win.document as unknown as Document;
		globalThis.Element = win.Element as unknown as typeof Element;
		globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
		try {
			const globalSlot = win.document.createElement("div");
			globalSlot.id = "gui-right-panel-head-slot";
			globalSlot.className = "gui-right-panel-head-slot--morphing";
			const head = win.document.createElement("div");
			head.className = "gui-pane-head";
			globalSlot.appendChild(head);
			win.document.body.appendChild(globalSlot);

			const splitPane = win.document.createElement("div");
			splitPane.className = "gui-split-pane";
			const frame = win.document.createElement("div");
			frame.className = "gui-workbench-frame";
			const panel = win.document.createElement("aside");
			panel.className = "gui-pane-right--inner";
			frame.appendChild(panel);
			splitPane.appendChild(frame);
			win.document.body.appendChild(splitPane);

			exitPanelMaximized(panel as unknown as HTMLElement, { sync: false, restoreWidth: false });
			expect(globalSlot.classList.contains("gui-right-panel-head-slot--morphing")).toBe(true);
		} finally {
			globalThis.window = prevWindow;
			globalThis.document = prevDocument;
			globalThis.Element = prevElement;
			globalThis.HTMLElement = prevHTMLElement;
		}
	});
});
