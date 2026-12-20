import "./happy-dom-shim"; // MUST be first: component module graphs define HTMLElement subclasses at evaluation time.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SelectionToolbar } from "@musepi/client-ui-conversation/src/client/SelectionToolbar";
import { MENU_ANIM_MS } from "@musepi/client-ui-primitives/client";
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";

const BOARD_CSS = readFileSync(resolve(import.meta.dir, "../src/styles/gui-board.css"), "utf8");
const SETTINGS_CSS = readFileSync(resolve(import.meta.dir, "../src/styles/gui-settings.css"), "utf8");
const POINTER_CSS = readFileSync(resolve(import.meta.dir, "../src/styles/gui-pointer-light.css"), "utf8");

describe("ContextMenu quote width & SelectionToolbar ghost-hit regression", () => {
	test("gui-context-menu caps width so long selected quote previews cannot stretch full screen", () => {
		const block = SETTINGS_CSS.slice(
			SETTINGS_CSS.indexOf(".gui-context-menu {"),
			SETTINGS_CSS.indexOf(".gui-context-menu--entered"),
		);
		expect(block).toContain("max-width:");
		const quoteBlock = POINTER_CSS.slice(
			POINTER_CSS.indexOf(".gui-context-quote {"),
			POINTER_CSS.indexOf(".gui-context-rail {"),
		);
		expect(quoteBlock).toContain("max-width: 100%");
		expect(quoteBlock).toContain("text-overflow: ellipsis");
	});

	test("gui-select-pop disables pointer events while pending or closing", () => {
		const baseStart = BOARD_CSS.indexOf(".gui-select-pop {");
		const baseEnd = BOARD_CSS.indexOf(".gui-select-pop--entered");
		const enteredEnd = BOARD_CSS.indexOf(".gui-select-pop--closing");
		const closingEnd = BOARD_CSS.indexOf("@keyframes gui-select-pop-in");
		expect(BOARD_CSS.slice(baseStart, baseEnd)).toContain("pointer-events: none");
		expect(BOARD_CSS.slice(baseEnd, enteredEnd)).toContain("pointer-events: auto");
		expect(BOARD_CSS.slice(enteredEnd, closingEnd)).toContain("pointer-events: none");
	});

	test("deselect click (mousedown → mouseup) unmounts SelectionToolbar instead of deadlocking at opacity 0", async () => {
		const host = document.createElement("div");
		host.textContent = "selectable message text";
		document.body.appendChild(host);
		const rootHost = document.createElement("div");
		document.body.appendChild(rootHost);
		const containerRef = createRef<HTMLDivElement>();
		(containerRef as { current: HTMLElement | null }).current = host;

		// Simulate real DOM selection mode (selection=undefined) where onMouseUp is bound.
		const origGetSel = window.getSelection;
		let collapsed = false;
		const textNode = host.firstChild!;
		window.getSelection = (() => ({
			isCollapsed: collapsed,
			anchorNode: textNode,
			focusNode: textNode,
			toString: () => (collapsed ? "" : "selectable"),
			getRangeAt: () => ({
				startContainer: textNode,
				commonAncestorContainer: textNode,
				toString: () => (collapsed ? "" : "selectable"),
				cloneContents: () => document.createDocumentFragment(),
				getBoundingClientRect: () => ({ left: 100, top: 100, right: 180, bottom: 120, width: 80, height: 20 }),
				getClientRects: () => [{ left: 100, top: 100, right: 180, bottom: 120, width: 80, height: 20 }],
			}),
		})) as unknown as typeof window.getSelection;

		const root = createRoot(rootHost);
		try {
			await act(async () => {
				root.render(
					createElement(SelectionToolbar, {
						containerRef,
						onQuote: () => {},
						onAsk: () => {},
						onCopy: () => {},
					}),
				);
			});

			// Open toolbar via mouseup inside host.
			await act(async () => {
				host.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 160, clientY: 110 }));
				await new Promise(r => setTimeout(r, 30));
			});
			expect(document.body.querySelectorAll(".gui-select-pop")).toHaveLength(1);

			// Click empty space inside host to deselect: mousedown triggers dismiss(),
			// mouseup 30ms later (collapsed selection) MUST NOT cancel dismiss()'s timer.
			collapsed = true;
			await act(async () => {
				host.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
				await new Promise(r => setTimeout(r, 30));
				host.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 160, clientY: 110 }));
				await new Promise(r => setTimeout(r, MENU_ANIM_MS + 100));
			});
			expect(document.body.querySelectorAll(".gui-select-pop")).toHaveLength(0);
		} finally {
			window.getSelection = origGetSel;
			await act(async () => {
				root.unmount();
			});
			host.remove();
			rootHost.remove();
		}
	});
});
