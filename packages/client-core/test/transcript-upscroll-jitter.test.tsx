import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Transcript } from "../src/components/transcript/Transcript";
import { TRANSCRIPT_WINDOW_MAX } from "../src/components/transcript/transcript-window";

/**
 * Sliding-window mount contract (replaces the retired virtualizer harness).
 *
 * This suite used to drive the REAL tanstack virtualizer through an upscroll
 * over a long expanded advisor card and pin the content anchor across every
 * paint. Commit 128159469 replaced row virtualization with a sliding index
 * window (`transcript-window.ts` + the step effect in `Transcript.tsx`):
 * rows keep natural height, nothing is measured, and there is no
 * virtualizer left anywhere in the repo to capture (`useVirtualizer` has
 * zero call sites). The window invariants that replace it are pinned here
 * at the level happy-dom can observe:
 *
 *  1. Only a bounded subset of rows is mounted (≤ TRANSCRIPT_WINDOW_MAX),
 *     never the whole history.
 *  2. Scrolling near an edge slides the window: rows join on that side,
 *     the far side sheds past the cap, and a row key is never mounted
 *     twice (React identity survives the slide).
 *  3. The slide works in BOTH directions — up brings older rows in, down
 *     (away from the tail) brings newer ones back.
 *
 * What this does NOT cover, and must not be read as covering: the
 * pixel-level reading-position anchor (the same entry sitting at the
 * viewport top across a slide). That invariant moved with the architecture
 * — under the window it is guaranteed by real browser layout (mounted rows
 * paint at natural height and the top-growth compensation writes the added
 * height into scrollTop in Transcript's layout effect), which happy-dom
 * has no layout engine to reproduce. It needs a real-browser probe (the
 * gui-probe transcript scenarios) rather than a DOM unit test.
 */

const VIEWPORT_H = 800;
const ROW_H = 40;

// Module evaluation reads HTMLElement below, so the DOM registers at import
// time (the retired harness did the same), not in beforeAll.
GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const proto = HTMLElement.prototype as HTMLElement & Record<string, unknown>;
const descClientHeight = Object.getOwnPropertyDescriptor(proto, "clientHeight");
const descScrollHeight = Object.getOwnPropertyDescriptor(proto, "scrollHeight");
const descScrollTop = Object.getOwnPropertyDescriptor(proto, "scrollTop");
const origScrollTo = proto.scrollTo;

const scrollTopStore = new WeakMap<HTMLElement, number>();

function isScroller(el: HTMLElement): boolean {
	return el.classList?.contains("tr-root") === true;
}

/** Mounted row count backing the scroller's scrollHeight (harness = layout). */
let mountedRowsFn: (() => number) | null = null;

beforeAll(() => {
	Object.defineProperty(proto, "clientHeight", {
		configurable: true,
		get(this: HTMLElement) {
			if (isScroller(this)) return VIEWPORT_H;
			return descClientHeight?.get?.call(this) ?? 0;
		},
	});
	Object.defineProperty(proto, "scrollHeight", {
		configurable: true,
		get(this: HTMLElement) {
			if (isScroller(this)) return (mountedRowsFn?.() ?? 0) * ROW_H;
			return descScrollHeight?.get?.call(this) ?? 0;
		},
	});
	Object.defineProperty(proto, "scrollTop", {
		configurable: true,
		get(this: HTMLElement) {
			return scrollTopStore.get(this) ?? 0;
		},
		set(this: HTMLElement, v: number) {
			if (!isScroller(this)) {
				scrollTopStore.set(this, v);
				return;
			}
			const max = Math.max(0, (mountedRowsFn?.() ?? 0) * ROW_H - VIEWPORT_H);
			// Store only: the harness dispatches scroll events explicitly, so
			// programmatic compensation writes inside Transcript's layout
			// effects cannot recurse through this setter.
			scrollTopStore.set(this, Math.max(0, Math.min(v, max)));
		},
	});
	proto.scrollTo = function (this: HTMLElement, opts: unknown) {
		const top = (opts as { top?: number })?.top;
		if (typeof top === "number") this.scrollTop = top;
	};
});

afterAll(() => {
	if (descClientHeight) Object.defineProperty(proto, "clientHeight", descClientHeight);
	else delete (proto as Record<string, unknown>).clientHeight;
	if (descScrollHeight) Object.defineProperty(proto, "scrollHeight", descScrollHeight);
	else delete (proto as Record<string, unknown>).scrollHeight;
	if (descScrollTop) Object.defineProperty(proto, "scrollTop", descScrollTop);
	else delete (proto as Record<string, unknown>).scrollTop;
	proto.scrollTo = origScrollTo;
	GlobalRegistrator.unregister();
});

function assistantUsage(): AssistantMessage["usage"] {
	return { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } };
}

function entries(count: number): SessionEntry[] {
	const out: SessionEntry[] = [];
	for (let i = 0; i < count; i++) {
		const user = i % 2 === 0;
		out.push({
			type: "message",
			id: `e-${i}`,
			parentId: i === 0 ? null : `e-${i - 1}`,
			timestamp: "2026-07-09T00:00:00Z",
			message: user
				? { role: "user", content: [{ type: "text", text: `prompt ${i}` }], timestamp: i }
				: {
						role: "assistant",
						content: [{ type: "text", text: `reply ${i}` }],
						model: "test/model",
						usage: assistantUsage(),
						stopReason: "stop",
						timestamp: i,
					},
		} as SessionEntry);
	}
	return out;
}

interface Harness {
	container: HTMLElement;
	root: Root;
	scroller: HTMLElement;
	rowKeys(): string[];
}

async function mountTranscript(count: number): Promise<Harness> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	const rowKeys = () => [...container.querySelectorAll<HTMLElement>(".tr-vrow")].map(el => el.dataset.entryKey ?? "");
	// The geometry backer reads the LIVE mounted-row count, so it must be
	// installed before first render — a null backer reads scrollHeight=0
	// during the window step effect and the two edges trigger each other
	// forever (maximum update depth in the harness, not the product).
	mountedRowsFn = () => rowKeys().length;
	await act(async () => {
		root.render(
			createElement(Transcript, {
				entries: entries(count),
				stream: null,
				streamDone: true,
				activeTools: new Map(),
				working: false,
				sessionKey: "s1",
			}),
		);
	});
	// Effects settle across a few frames (scroller ref, first-frame
	// expansion, RO pin registration).
	for (let i = 0; i < 4; i++) {
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 30));
		});
	}
	const scroller = container.querySelector<HTMLElement>(".tr-root");
	if (!scroller) throw new Error("no scroller");
	const harness: Harness = {
		container,
		root,
		scroller,
		rowKeys,
	};
	return harness;
}

async function flushFrames(ms = 60): Promise<void> {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, ms));
	});
}

async function scrollTo(h: Harness, top: number): Promise<void> {
	await act(async () => {
		h.scroller.scrollTop = top;
		h.scroller.dispatchEvent(new Event("scroll"));
	});
	await flushFrames();
}

const roots: Root[] = [];
afterEach(async () => {
	mountedRowsFn = null;
	for (const root of roots.splice(0)) await act(async () => root.unmount());
	document.body.innerHTML = "";
});

describe("transcript sliding window (mount layer)", () => {
	it("mounts only a bounded subset of a long history", async () => {
		const h = await mountTranscript(300);
		roots.push(h.root);
		const keys = h.rowKeys();
		expect(keys.length).toBeLessThan(300);
		expect(keys.length).toBeLessThanOrEqual(TRANSCRIPT_WINDOW_MAX);
		expect(keys.length).toBeGreaterThanOrEqual(40);
		// No row key mounted twice.
		expect(new Set(keys).size).toBe(keys.length);
	});

	it("slides toward older rows when scrolled to the top edge, keeping row identity", async () => {
		const h = await mountTranscript(300);
		roots.push(h.root);
		const before = h.rowKeys();
		expect(before.length).toBeGreaterThan(0);
		expect(new Set(before).size).toBe(before.length);

		// Drive to the newest edge first: the window must follow the tail
		// (the settle state varies with RO timing, so pin the direction).
		for (let i = 0; i < 6; i++) await scrollTo(h, Number.MAX_SAFE_INTEGER);
		const atTail = h.rowKeys();
		expect(new Set(atTail).size).toBe(atTail.length);
		expect(atTail).toContain("e-299");

		// Now scroll to the top edge: first step brings older rows in while
		// keeping the tail rows overlapped in place (identity survives), then
		// walking all the way up reaches row 0 within the window cap.
		const tailFirst = atTail[0]!;
		await scrollTo(h, 0);
		const afterStep = h.rowKeys();
		expect(new Set(afterStep).size).toBe(afterStep.length);
		expect(afterStep).toContain(tailFirst);
		expect(
			afterStep.indexOf(tailFirst),
			`tail window ${atTail[0]}..${atTail.at(-1)} (${atTail.length}) -> step window ${afterStep[0]}..${afterStep.at(-1)} (${afterStep.length})`,
		).toBeGreaterThan(0);
		for (let i = 0; i < 8; i++) await scrollTo(h, 0);
		const afterUp = h.rowKeys();
		expect(new Set(afterUp).size).toBe(afterUp.length);
		expect(afterUp.length).toBeLessThanOrEqual(TRANSCRIPT_WINDOW_MAX);
		// The very first row is back: the window walked all the way up.
		expect(afterUp[0]).toBe("e-0");

		// And back down again: the newest rows return, still without
		// duplicating a key.
		for (let i = 0; i < 8; i++) await scrollTo(h, Number.MAX_SAFE_INTEGER);
		const afterDown = h.rowKeys();
		expect(new Set(afterDown).size).toBe(afterDown.length);
		expect(afterDown).toContain("e-299");
		// The window moved back down: its first row is strictly newer than
		// the up-window's first row.
		const firstNum = (key: string) => Number(key.slice(2));
		expect(firstNum(afterDown[0]!)).toBeGreaterThan(firstNum(afterUp[0]!));
	});
});
