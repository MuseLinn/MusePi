import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import {
	clearNotificationHistory,
	recordNotificationHistory,
	removeNotificationHistoryEntry,
} from "@musepi/client-core/src/lib/notification-history";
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
			finished: Promise.resolve(),
			playState: "finished",
			onfinish: null,
		} as unknown as Animation;
	};
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
		if (this.classList.contains("gui-notification-group-rows")) {
			// Visible rows only: the fold measures its target height by hiding
			// the members, exactly as a browser lays the list out without them.
			const visible = Array.from(this.children).filter(
				child => (child as HTMLElement).style.display !== "none",
			).length;
			return rectOf(0, Math.max(0, visible * 66 - 6));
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

/** Every animation started on the item carrying `text` (detached nodes included). */
function animationsOn(text: string): RecordedAnimation[] {
	return animations.filter(record => record.element.textContent?.includes(text));
}

function transformFrames(call: RecordedAnimation | undefined): Array<{ transform?: string; opacity?: number }> {
	if (!call) return [];
	return call.keyframes as Array<{ transform?: string; opacity?: number }>;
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
		// The members themselves travel: each starts tucked at the head card's
		// slot (66px / 132px above its own) and slides down into place, so the
		// stack visibly unfolds from its head instead of fading in at rest.
		expect(transformFrames(animationsOn("Retry 2")[0])[0]?.transform).toBe("translateY(-66px) scale(0.99)");
		expect(transformFrames(animationsOn("Retry 1")[0])[0]?.transform).toBe("translateY(-132px) scale(0.99)");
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

		expect(listHeightKeyframes()).toEqual(["324px", "192px"]);
		// The members fold back INTO the head card (and out), then unmount —
		// the collapse is a process on the stack itself, not a vanish.
		const foldedMember = transformFrames(animationsOn("Retry 1")[0]);
		expect(foldedMember.at(-1)?.transform).toBe("translateY(-132px) scale(0.99)");
		// No opacity anywhere in the fold: an opacity keyframe on the row
		// makes its glass card a backdrop root and voids the frost for the
		// whole travel (the glass-loss bug this motion lost).
		expect(foldedMember.every(frame => frame.opacity === undefined)).toBe(true);
		// Rows below travel the full removed height on the way up.
		expect(transformFrames(animationsOn("Plain A")[0]).at(-1)?.transform).toBe("translateY(-132px)");

		// Once the fold lands, the group is the collapsed head again.
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 350));
		});
		expect(document.querySelectorAll(".gui-notification-row-open")).toHaveLength(3);
		expect(document.querySelector('[data-collapsed-stack="true"]') !== null).toBe(true);
	});

	test("removing a row carries the rows below up with it instead of teleporting them", async () => {
		await openPopover();
		await act(async () => document.querySelector<HTMLButtonElement>('[data-collapsed-stack="true"]')!.click());
		await settle();
		animations = [];

		// Dismiss Plain A through its own row button (dust exit, then delete).
		const plainRow = [...document.querySelectorAll<HTMLElement>(".gui-notification-item")].find(node =>
			node.textContent?.includes("Plain A"),
		)!;
		await act(async () => plainRow.querySelector<HTMLButtonElement>(".gui-notification-row-dismiss")!.click());
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 700));
		});
		// Plain B sat at pitch 4 and lands at pitch 3: FLIP'd up by one pitch.
		expect(transformFrames(animationsOn("Plain B")[0])[0]?.transform).toBe("translateY(66px)");

		// The same displacement covers deletions that arrive from elsewhere
		// (the detail panel's delete, a day clear) — one entries-change FLIP
		// path, not per-caller wiring.
		animations = [];
		await act(async () => removeNotificationHistoryEntry(13));
		await settle();
		expect(transformFrames(animationsOn("Plain B")[0])[0]?.transform).toBe("translateY(66px)");
	});

	test("large stacks paginate on expand and cap WAAPI member animations and stagger", async () => {
		await act(async () => {
			clearNotificationHistory();
			const now = Date.now();
			for (let i = 0; i < 20; i++) {
				recordNotificationHistory({
					id: 100 + i,
					kind: "warning",
					title: "Notice",
					message: `Rate limit retry ${i + 1}`,
					source: "session:retry",
					createdAt: now - (20 - i) * 1_000,
				});
			}
		});

		await openPopover();
		expect(document.querySelectorAll(".gui-notification-row-open")).toHaveLength(1);

		await act(async () => document.querySelector<HTMLButtonElement>('[data-collapsed-stack="true"]')!.click());
		await settle();

		// Head + first 8 members = 9 rows initially, with a Show more button for the remaining 11.
		expect(document.querySelectorAll(".gui-notification-row-open")).toHaveLength(9);
		const showMore = document.querySelector<HTMLButtonElement>(".gui-notification-stack-more");
		expect(showMore === null).toBe(false);
		expect(showMore?.textContent).toContain("11");

		// Member animations are capped at 6 with bounded stagger (<= 84ms).
		const memberAnims = animations.filter(record => record.element.dataset.member === "true");
		expect(memberAnims.length).toBeLessThanOrEqual(6);
		for (const anim of memberAnims) {
			const delay =
				typeof anim.options === "object" && anim.options ? (anim.options as KeyframeAnimationOptions).delay : 0;
			expect(Number(delay ?? 0)).toBeLessThanOrEqual(84);
		}

		// Clicking Show more reveals the rest of the stack.
		await act(async () => showMore!.click());
		await settle();
		expect(document.querySelectorAll(".gui-notification-row-open")).toHaveLength(20);
		expect(document.querySelector(".gui-notification-stack-more") === null).toBe(true);
	});
});
