import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { clearNotificationHistory, recordNotificationHistory } from "@musepi/client-core/src/lib/notification-history";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import NotificationCenter from "../src/plugins/notification-center/bell";

/**
 * The fold's motion contract, measured the way a reader sees it: expanding a
 * stack animates the day list's height to the EXPANDED height and carries the
 * rows below the group from where they were (FLIP), and folding animates back
 * to the collapsed height. happy-dom has no layout, so rows report a fixed
 * geometry (60px tall on a 66px pitch) and `animate()` calls are recorded —
 * the assertions are on the keyframes the component actually starts, which is
 * the motion surface. These fail on the predictive measurements this replaces:
 * the expand target came from the day's total row count, the collapse target
 * from a list lookup that never matched, and plain rows below a group had no
 * FLIP identity at all, so they teleported.
 */

let host: HTMLDivElement;
let root: Root;
let previousLocale: string;

const SETTLE_MS = 200;

async function settle(): Promise<void> {
	await act(async () => {
		await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
		await new Promise(resolve => setTimeout(resolve, SETTLE_MS));
	});
}

interface RecordedAnimation {
	element: HTMLElement;
	keyframes: unknown;
	options: unknown;
}

let animations: RecordedAnimation[] = [];
let originalAnimate: typeof HTMLElement.prototype.animate | undefined;
let originalRect: typeof HTMLElement.prototype.getBoundingClientRect;

function rectOf(top: number, height: number, width = 380): DOMRect {
	return { x: 0, y: top, top, bottom: top + height, left: 0, right: width, width, height } as DOMRect;
}

beforeEach(async () => {
	previousLocale = getLocaleSnapshot();
	setLocale("en-US");
	clearNotificationHistory();
	host = document.createElement("div");
	host.id = "root";
	document.body.appendChild(host);
	root = createRoot(host);

	animations = [];
	originalAnimate = HTMLElement.prototype.animate;
	originalRect = HTMLElement.prototype.getBoundingClientRect;
	HTMLElement.prototype.animate = function (
		this: HTMLElement,
		keyframes: Keyframe[] | PropertyIndexedKeyframes,
		options?: KeyframeAnimationOptions | number,
	) {
		animations.push({ element: this, keyframes, options });
		return {
			cancel: () => {},
			finish: () => {},
			playState: "finished",
			onfinish: null,
		} as unknown as Animation;
	};
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
		if (this.classList.contains("gui-notification-group-rows")) {
			return rectOf(0, Math.max(0, this.childElementCount * 66 - 6));
		}
		if (this.classList.contains("gui-notification-item")) {
			const siblings = this.parentElement ? Array.from(this.parentElement.children) : [];
			return rectOf(Math.max(0, siblings.indexOf(this)) * 66, 60);
		}
		return originalRect.call(this);
	});

	// Feed order is newest first: a three-note retry stack over two plain notes.
	const now = Date.now();
	const seed = (id: number, message: string, createdAt: number, source?: string): void => {
		recordNotificationHistory({
			id,
			kind: "info",
			title: "Notice",
			message,
			source,
			createdAt,
		});
	};
	seed(15, "Plain B", now - 50_000);
	seed(14, "Plain A", now - 40_000);
	seed(13, "Retry 1", now - 30_000, "session:retry");
	seed(12, "Retry 2", now - 20_000, "session:retry");
	seed(11, "Retry 3", now - 10_000, "session:retry");

	await act(async () => root.render(<NotificationCenter />));
});

afterEach(async () => {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, SETTLE_MS));
		root.unmount();
	});
	host.remove();
	clearNotificationHistory();
	setLocale(previousLocale);
	vi.restoreAllMocks();
	HTMLElement.prototype.getBoundingClientRect = originalRect;
	if (originalAnimate) HTMLElement.prototype.animate = originalAnimate;
	else delete (HTMLElement.prototype as { animate?: unknown }).animate;
});

async function openPopover(): Promise<void> {
	await act(async () => host.querySelector<HTMLButtonElement>(".gui-notification-trigger")!.click());
	await settle();
	animations = [];
}

/** The height keyframes started on the (single) day list, as [from, to] px strings. */
function listHeightKeyframes(): [string | undefined, string | undefined] {
	const call = [...animations]
		.reverse()
		.find(record => record.element.classList.contains("gui-notification-group-rows"));
	if (!call) return [undefined, undefined];
	const frames = call.keyframes as Array<{ height?: string }>;
	return [frames[0]?.height, frames.at(-1)?.height];
}

/** The FLIP transform keyframes started on the item carrying `text`. */
function flipKeyframesOn(text: string): string | undefined {
	const item = [...document.querySelectorAll<HTMLElement>(".gui-notification-item")].find(node =>
		node.textContent?.includes(text),
	);
	if (!item) return undefined;
	const call = animations.find(record => record.element === item);
	if (!call) return undefined;
	const frames = call.keyframes as Array<{ transform?: string }>;
	return frames[0]?.transform;
}

describe("NotificationFeed fold motion", () => {
	test("expanding animates the list to its expanded height and carries the rows below", async () => {
		await openPopover();
		expect(document.querySelectorAll(".gui-notification-row-open")).toHaveLength(3);

		await act(async () => document.querySelector<HTMLButtonElement>('[data-collapsed-stack="true"]')!.click());
		await settle();

		// The group really opened: head + two members + the two plain notes.
		expect(document.querySelectorAll(".gui-notification-row-open")).toHaveLength(5);
		// Collapsed list: 3 rows on a 66px pitch less the last gap = 192px;
		// expanded: 5 rows = 324px. (The predictive measurement targeted the
		// day's row count instead of the stack's, landing on 300px.)
		expect(listHeightKeyframes()).toEqual(["192px", "324px"]);
		// Plain A sat below the group at pitch 1 and lands at pitch 3: the FLIP
		// starts it 132px above its final slot. A plain row has no stack
		// identity, and used to have no FLIP identity either — it teleported.
		expect(flipKeyframesOn("Plain A")).toBe("translateY(-132px)");
	});

	test("folding animates the list back to the collapsed height and carries the rows below", async () => {
		await openPopover();
		await act(async () => document.querySelector<HTMLButtonElement>('[data-collapsed-stack="true"]')!.click());
		await settle();
		animations = [];

		const fewer = [...document.querySelectorAll<HTMLButtonElement>(".gui-notification-stack-action")].find(
			node => node.textContent === "Show fewer",
		)!;
		await act(async () => fewer.click());
		await settle();

		expect(document.querySelectorAll(".gui-notification-row-open")).toHaveLength(3);
		expect(listHeightKeyframes()).toEqual(["324px", "192px"]);
		expect(flipKeyframesOn("Plain A")).toBe("translateY(132px)");
	});
});
