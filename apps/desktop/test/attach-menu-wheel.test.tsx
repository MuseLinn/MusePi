import "./happy-dom-shim"; // MUST be first: the component graph defines DOM globals at evaluation time.
import { afterEach, describe, expect, test } from "bun:test";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AttachMenu } from "@musepi/client-ui-composer/src/composer/AttachMenu";

/**
 * The「＋」attach menu is a list of buttons with no scroll box of its own, so
 * it renders as a short fixed popup portaled into the app root. A wheel over
 * it therefore belongs to the menu: nothing inside can scroll, and the
 * surface behind the portal (the chat, the session list) is not its scroll
 * ancestor. Forwarding there scrolled the session list under the open menu —
 * the user report this pins.
 */

const mounted: Root[] = [];

afterEach(() => {
	while (mounted.length > 0) {
		const root = mounted.pop();
		if (root) act(() => root.unmount());
	}
	document.body.innerHTML = "";
});

/** A scrollable container that records programmatic scrolling (happy-dom lays
 *  nothing out, so the geometry is declared). */
function scrollableContainer(): { el: HTMLDivElement; scrolled: () => number } {
	const el = document.createElement("div");
	el.style.overflowY = "auto";
	let total = 0;
	Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => 800 });
	Object.defineProperty(el, "clientHeight", { configurable: true, get: () => 300 });
	Object.defineProperty(el, "scrollTop", { configurable: true, get: () => total, set: () => {} });
	el.scrollBy = ((opts: ScrollToOptions) => {
		total += opts.top ?? 0;
	}) as typeof el.scrollBy;
	document.body.appendChild(el);
	return { el, scrolled: () => total };
}

function renderAttachMenu(scroller: HTMLElement): { menu: HTMLElement; opener: HTMLButtonElement } {
	// The component renders where the composer puts it: inside a scrolling column.
	const host = document.createElement("div");
	host.id = "root";
	scroller.appendChild(host);
	const root = createRoot(host);
	mounted.push(root);

	const noop = (): void => {};
	act(() =>
		root.render(
			createElement(AttachMenu, {
				goalMode: false,
				planMode: false,
				onToggleGoal: noop,
				onTogglePlan: noop,
				onGuidedGoal: noop,
				onPickImages: noop,
				onInsert: noop,
			}),
		),
	);
	const opener = host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]');
	if (!opener) throw new Error("the attach button did not mount");

	act(() => {
		opener.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
	});

	const menu = host.querySelector<HTMLElement>(".gui-attach-menu");
	if (!menu) throw new Error("the attach menu did not open");
	return { menu, opener };
}

function wheel(el: HTMLElement, deltaY: number): void {
	act(() => {
		el.dispatchEvent(new window.WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true }));
	});
}

describe("attach menu wheel", () => {
	test("a wheel over the open menu never scrolls the container behind it", () => {
		const { el: scroller, scrolled } = scrollableContainer();
		const { menu } = renderAttachMenu(scroller);

		wheel(menu, 120);
		wheel(menu, -120);
		wheel(menu.querySelector<HTMLElement>(".gui-attach-opt")!, 120);

		expect(scrolled(), "reported bug: the session list scrolled under the open menu").toBe(0);
		expect(menu.isConnected).toBe(true);
		expect(menu.className).not.toContain("gui-menu-popup--closing");
	});
});
