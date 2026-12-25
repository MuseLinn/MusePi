import { afterAll, afterEach, describe, expect, it, vi } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
	formatSwipeQuoteSnippet,
	rubberBandSwipe,
	SWIPE_DECAY,
	SWIPE_MAX_OFFSET,
	SWIPE_QUOTE_MAX_CHARS,
	SWIPE_THRESHOLD,
	SwipeReplyRow,
	shouldExcludeSwipeTarget,
} from "../src/components/transcript/SwipeReplyRow";
import { Transcript } from "../src/components/transcript/Transcript";
import * as haptics from "../src/lib/haptics";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterAll(() => {
	GlobalRegistrator.unregister();
});

afterEach(() => {
	vi.restoreAllMocks();
	document.documentElement.classList.remove("gui-motion-off");
});

interface MockMediaOptions {
	coarse?: boolean;
	hoverNone?: boolean;
	reducedMotion?: boolean;
}

function mockMatchMedia({ coarse = true, hoverNone = false, reducedMotion = false }: MockMediaOptions = {}): {
	setReducedMotion(next: boolean): void;
} {
	let reduced = reducedMotion;
	const listeners = new Set<(event: MediaQueryListEvent) => void>();

	vi.spyOn(window, "matchMedia").mockImplementation((query: string): MediaQueryList => {
		const isReduced = query === "(prefers-reduced-motion: reduce)";
		return {
			get matches(): boolean {
				return query === "(pointer: coarse)"
					? coarse
					: query === "(hover: none)"
						? hoverNone
						: isReduced
							? reduced
							: false;
			},
			media: query,
			onchange: null,
			addEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => {
				if (isReduced && typeof cb === "function") listeners.add(cb as (event: MediaQueryListEvent) => void);
			},
			removeEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => {
				if (isReduced && typeof cb === "function") listeners.delete(cb as (event: MediaQueryListEvent) => void);
			},
			addListener: () => {},
			removeListener: () => {},
			dispatchEvent: () => false,
		} as unknown as MediaQueryList;
	});

	return {
		setReducedMotion(next: boolean): void {
			reduced = next;
			const event = { matches: next, media: "(prefers-reduced-motion: reduce)" } as MediaQueryListEvent;
			for (const listener of listeners) listener(event);
		},
	};
}

function makeTouchEvent(type: string, clientX: number, clientY = 0): TouchEvent {
	const event = new Event(type, { bubbles: true, cancelable: true }) as unknown as TouchEvent;
	const touches = type === "touchend" || type === "touchcancel" ? [] : [{ clientX, clientY }];
	Object.defineProperty(event, "touches", { value: touches, configurable: true });
	return event;
}

function makePointerEvent(
	type: string,
	{
		clientX,
		clientY = 0,
		pointerType = "touch",
		pointerId = 1,
	}: {
		clientX: number;
		clientY?: number;
		pointerType?: string;
		pointerId?: number;
	},
): PointerEvent {
	const event = new Event(type, { bubbles: true, cancelable: true }) as unknown as PointerEvent;
	Object.defineProperty(event, "clientX", { value: clientX, configurable: true });
	Object.defineProperty(event, "clientY", { value: clientY, configurable: true });
	Object.defineProperty(event, "pointerType", { value: pointerType, configurable: true });
	Object.defineProperty(event, "pointerId", { value: pointerId, configurable: true });
	return event;
}

function setHorizontalMetrics(el: HTMLElement, scrollWidth: number, clientWidth: number): void {
	Object.defineProperty(el, "scrollWidth", { value: scrollWidth, configurable: true });
	Object.defineProperty(el, "clientWidth", { value: clientWidth, configurable: true });
}

function assistantUsage(): AssistantMessage["usage"] {
	return { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } };
}

function userEntry(id: string, content: string, timestamp = 1): SessionEntry {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: "2026-12-26T02:00:00Z",
		message: { role: "user", content, timestamp },
	};
}

function assistantEntry(id: string, text: string, timestamp = 2): SessionEntry {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: "2026-12-26T02:00:05Z",
		message: {
			role: "assistant",
			content: [{ type: "text", text }],
			model: "test/model",
			usage: assistantUsage(),
			stopReason: "stop",
			timestamp,
		},
	};
}

describe("rubberBandSwipe and formatSwipeQuoteSnippet", () => {
	it("returns 0 for non-positive or non-finite dx and caps monotonically at SWIPE_MAX_OFFSET (64px)", () => {
		expect(rubberBandSwipe(0)).toBe(0);
		expect(rubberBandSwipe(-25)).toBe(0);
		expect(rubberBandSwipe(Number.NaN)).toBe(0);
		expect(rubberBandSwipe(Number.POSITIVE_INFINITY)).toBe(0);

		let prev = 0;
		for (const dx of [12, 32, 64, 104, 180, 600, 4000]) {
			const offset = rubberBandSwipe(dx);
			expect(offset).toBeCloseTo(SWIPE_MAX_OFFSET * (1 - Math.exp(-dx / SWIPE_DECAY)), 8);
			expect(offset).toBeGreaterThan(prev);
			expect(offset).toBeLessThanOrEqual(SWIPE_MAX_OFFSET);
			prev = offset;
		}
		const first60 = rubberBandSwipe(60);
		const second60 = rubberBandSwipe(120) - first60;
		expect(second60).toBeLessThan(first60);
		expect(rubberBandSwipe(100)).toBeLessThan(SWIPE_THRESHOLD);
		expect(rubberBandSwipe(105)).toBeGreaterThanOrEqual(SWIPE_THRESHOLD);
	});

	it("cleans whitespace and caps overly long quote snippets cleanly", () => {
		expect(formatSwipeQuoteSnippet(undefined)).toBe("");
		expect(formatSwipeQuoteSnippet("   \n\t  ")).toBe("");
		expect(formatSwipeQuoteSnippet("  Line A\r\n\r\n\r\n\r\nLine B  ")).toBe("Line A\n\nLine B");

		const longText = "a".repeat(SWIPE_QUOTE_MAX_CHARS + 50);
		const formatted = formatSwipeQuoteSnippet(longText);
		expect(formatted.length).toBe(SWIPE_QUOTE_MAX_CHARS);
		expect(formatted.endsWith("…")).toBe(true);
	});
});

describe("SwipeReplyRow gesture contract", () => {
	it("triggers quote callback and haptic(10) once on threshold crossing, and resets detent below threshold", async () => {
		mockMatchMedia({ coarse: true });
		const hapticSpy = vi.spyOn(haptics, "haptic").mockImplementation(() => {});
		const onSwipeReply = vi.fn();

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<SwipeReplyRow onSwipeReply={onSwipeReply} replyLabel="Quote and reply">
						<div className="msg-body">Hello from assistant</div>
					</SwipeReplyRow>,
				);
			});

			const row = host.querySelector<HTMLElement>(".sr-row");
			const body = host.querySelector<HTMLElement>(".msg-body");
			expect(row !== null && body !== null).toBe(true);
			if (!row || !body) return;

			// Sub-threshold horizontal drag (dx = 40 -> ~24.7px < 46px): dragging, not armed, no haptic.
			await act(async () => {
				body.dispatchEvent(makeTouchEvent("touchstart", 20, 100));
				body.dispatchEvent(makeTouchEvent("touchmove", 60, 102));
			});
			expect(row.dataset.dragging).toBe("true");
			expect(row.dataset.armed).toBe("false");
			expect(hapticSpy).toHaveBeenCalledTimes(0);
			const partialPx = Number.parseFloat(row.style.getPropertyValue("--swipe-px"));
			expect(partialPx).toBeCloseTo(rubberBandSwipe(40), 1);

			// Cross threshold (dx = 140 -> ~52.4px >= 46px): armed + single haptic(10).
			await act(async () => {
				body.dispatchEvent(makeTouchEvent("touchmove", 160, 104));
				body.dispatchEvent(makeTouchEvent("touchmove", 200, 104));
			});
			expect(row.dataset.armed).toBe("true");
			expect(hapticSpy).toHaveBeenCalledTimes(1);
			expect(hapticSpy).toHaveBeenLastCalledWith(10);
			expect(Number.parseFloat(row.style.getPropertyValue("--swipe-progress"))).toBe(1);
			expect(Number.parseFloat(row.style.getPropertyValue("--swipe-px"))).toBeLessThanOrEqual(SWIPE_MAX_OFFSET);

			// Drag back below threshold (dx = 30 -> ~19.6px < 46px): detent resets.
			await act(async () => {
				body.dispatchEvent(makeTouchEvent("touchmove", 50, 104));
			});
			expect(row.dataset.armed).toBe("false");

			// Cross threshold again (dx = 160 -> ~54.9px >= 46px): haptic(10) fires again once.
			await act(async () => {
				body.dispatchEvent(makeTouchEvent("touchmove", 180, 104));
			});
			expect(row.dataset.armed).toBe("true");
			expect(hapticSpy).toHaveBeenCalledTimes(2);
			expect(hapticSpy).toHaveBeenLastCalledWith(10);

			// Release past threshold -> calls onSwipeReply once and snaps back to 0.
			await act(async () => {
				body.dispatchEvent(makeTouchEvent("touchend", 180, 104));
			});
			expect(onSwipeReply).toHaveBeenCalledTimes(1);
			expect(row.dataset.dragging).toBe("false");
			expect(row.dataset.armed).toBe("false");
			expect(row.style.getPropertyValue("--swipe-px")).toBe("0.00px");
			expect(row.style.getPropertyValue("--swipe-progress")).toBe("0.0000");
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("snaps back without triggering on sub-threshold release or touchcancel", async () => {
		mockMatchMedia({ hoverNone: true, coarse: false });
		const hapticSpy = vi.spyOn(haptics, "haptic").mockImplementation(() => {});
		const onSwipeReply = vi.fn();

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<SwipeReplyRow onSwipeReply={onSwipeReply}>
						<div className="msg-body">Short pull</div>
					</SwipeReplyRow>,
				);
			});

			const row = host.querySelector<HTMLElement>(".sr-row");
			const body = host.querySelector<HTMLElement>(".msg-body");
			expect(row !== null && body !== null).toBe(true);
			if (!row || !body) return;

			// Release below threshold (dx = 50 -> ~29.2px < 46px).
			await act(async () => {
				body.dispatchEvent(makeTouchEvent("touchstart", 10, 50));
				body.dispatchEvent(makeTouchEvent("touchmove", 60, 52));
			});
			expect(row.dataset.dragging).toBe("true");
			expect(row.dataset.armed).toBe("false");
			await act(async () => {
				body.dispatchEvent(makeTouchEvent("touchend", 60, 52));
			});
			expect(row.dataset.dragging).toBe("false");
			expect(row.style.getPropertyValue("--swipe-px")).toBe("0.00px");
			expect(onSwipeReply).toHaveBeenCalledTimes(0);
			expect(hapticSpy).toHaveBeenCalledTimes(0);

			// Past-threshold touchcancel snaps back WITHOUT triggering callback.
			await act(async () => {
				body.dispatchEvent(makeTouchEvent("touchstart", 10, 50));
				body.dispatchEvent(makeTouchEvent("touchmove", 180, 52));
			});
			expect(row.dataset.armed).toBe("true");
			await act(async () => {
				body.dispatchEvent(makeTouchEvent("touchcancel", 180, 52));
			});
			expect(row.dataset.dragging).toBe("false");
			expect(row.dataset.armed).toBe("false");
			expect(row.style.getPropertyValue("--swipe-px")).toBe("0.00px");
			expect(onSwipeReply).toHaveBeenCalledTimes(0);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("ignores vertical scroll gestures (dy > dx), shallow diagonals, and left swipes", async () => {
		mockMatchMedia({ coarse: true });
		const onSwipeReply = vi.fn();

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<SwipeReplyRow onSwipeReply={onSwipeReply}>
						<div className="msg-body">Scrollable content</div>
					</SwipeReplyRow>,
				);
			});

			const row = host.querySelector<HTMLElement>(".sr-row");
			const body = host.querySelector<HTMLElement>(".msg-body");
			expect(row !== null && body !== null).toBe(true);
			if (!row || !body) return;

			// Vertical scroll first, then horizontal drift in the same touch -> stays aborted.
			await act(async () => {
				body.dispatchEvent(makeTouchEvent("touchstart", 40, 100));
				body.dispatchEvent(makeTouchEvent("touchmove", 46, 130));
				body.dispatchEvent(makeTouchEvent("touchmove", 220, 135));
				body.dispatchEvent(makeTouchEvent("touchend", 220, 135));
			});
			expect(row.dataset.dragging).toBe("false");
			expect(row.style.getPropertyValue("--swipe-px")).toBe("0.00px");
			expect(onSwipeReply).toHaveBeenCalledTimes(0);

			// Shallow diagonal (dx = 16, dy = 14 -> 16 <= 14 * 1.4) -> aborted.
			await act(async () => {
				body.dispatchEvent(makeTouchEvent("touchstart", 40, 100));
				body.dispatchEvent(makeTouchEvent("touchmove", 56, 114));
				body.dispatchEvent(makeTouchEvent("touchmove", 200, 116));
				body.dispatchEvent(makeTouchEvent("touchend", 200, 116));
			});
			expect(row.dataset.dragging).toBe("false");
			expect(onSwipeReply).toHaveBeenCalledTimes(0);

			// Left swipe (dx = -160) -> ignored.
			await act(async () => {
				body.dispatchEvent(makeTouchEvent("touchstart", 200, 100));
				body.dispatchEvent(makeTouchEvent("touchmove", 40, 100));
				body.dispatchEvent(makeTouchEvent("touchend", 40, 100));
			});
			expect(row.dataset.dragging).toBe("false");
			expect(onSwipeReply).toHaveBeenCalledTimes(0);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("excludes overflowing inner horizontal scrollers (.tr-table-scroll, pre, katex, mermaid) and interactive controls", async () => {
		mockMatchMedia({ coarse: true });
		const onSwipeReply = vi.fn();

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<SwipeReplyRow onSwipeReply={onSwipeReply}>
						<div className="tr-table-scroll">
							<table>
								<tbody>
									<tr>
										<td className="table-cell">Wide cell</td>
									</tr>
								</tbody>
							</table>
						</div>
						<pre className="wide-pre">
							<code className="wide-code">const x = 1;</code>
						</pre>
						<pre className="narrow-pre">
							<code className="narrow-code">short</code>
						</pre>
						<div className="katex-display">
							<span className="math-inner">E = mc^2</span>
						</div>
						<div className="tr-mermaid">
							<span className="mermaid-inner">graph TD</span>
						</div>
						<div className="tr-mermaid-ascii">
							<span className="ascii-inner">A --&gt; B</span>
						</div>
						<button type="button" className="inner-btn">
							Copy
						</button>
						<a href="#ref" className="inner-link">
							Link
						</a>
					</SwipeReplyRow>,
				);
			});

			const row = host.querySelector<HTMLElement>(".sr-row");
			const tableScroll = host.querySelector<HTMLElement>(".tr-table-scroll");
			const tableCell = host.querySelector<HTMLElement>(".table-cell");
			const widePre = host.querySelector<HTMLElement>(".wide-pre");
			const wideCode = host.querySelector<HTMLElement>(".wide-code");
			const narrowPre = host.querySelector<HTMLElement>(".narrow-pre");
			const narrowCode = host.querySelector<HTMLElement>(".narrow-code");
			const katex = host.querySelector<HTMLElement>(".katex-display");
			const mathInner = host.querySelector<HTMLElement>(".math-inner");
			const mermaid = host.querySelector<HTMLElement>(".tr-mermaid");
			const mermaidInner = host.querySelector<HTMLElement>(".mermaid-inner");
			const ascii = host.querySelector<HTMLElement>(".tr-mermaid-ascii");
			const asciiInner = host.querySelector<HTMLElement>(".ascii-inner");
			const btn = host.querySelector<HTMLElement>(".inner-btn");
			const link = host.querySelector<HTMLElement>(".inner-link");

			expect(
				row !== null &&
					tableScroll !== null &&
					tableCell !== null &&
					widePre !== null &&
					wideCode !== null &&
					narrowPre !== null &&
					narrowCode !== null &&
					katex !== null &&
					mathInner !== null &&
					mermaid !== null &&
					mermaidInner !== null &&
					ascii !== null &&
					asciiInner !== null &&
					btn !== null &&
					link !== null,
			).toBe(true);
			if (
				!row ||
				!tableScroll ||
				!tableCell ||
				!widePre ||
				!wideCode ||
				!narrowPre ||
				!narrowCode ||
				!katex ||
				!mathInner ||
				!mermaid ||
				!mermaidInner ||
				!ascii ||
				!asciiInner ||
				!btn ||
				!link
			) {
				return;
			}

			setHorizontalMetrics(tableScroll, 720, 320);
			setHorizontalMetrics(widePre, 640, 320);
			setHorizontalMetrics(narrowPre, 200, 320);
			setHorizontalMetrics(katex, 500, 320);
			setHorizontalMetrics(mermaid, 520, 320);
			setHorizontalMetrics(ascii, 480, 320);

			// Every overflowing scroller and interactive control is excluded.
			for (const target of [tableCell, wideCode, mathInner, mermaidInner, asciiInner, btn, link]) {
				expect(shouldExcludeSwipeTarget(target, row)).toBe(true);
				await act(async () => {
					target.dispatchEvent(makeTouchEvent("touchstart", 10, 40));
					target.dispatchEvent(makeTouchEvent("touchmove", 190, 40));
					target.dispatchEvent(makeTouchEvent("touchend", 190, 40));
				});
			}
			expect(onSwipeReply).toHaveBeenCalledTimes(0);

			// Non-overflowing <pre> is NOT excluded, so swiping it still replies.
			expect(shouldExcludeSwipeTarget(narrowCode, row)).toBe(false);
			await act(async () => {
				narrowCode.dispatchEvent(makeTouchEvent("touchstart", 10, 40));
				narrowCode.dispatchEvent(makeTouchEvent("touchmove", 190, 40));
				narrowCode.dispatchEvent(makeTouchEvent("touchend", 190, 40));
			});
			expect(onSwipeReply).toHaveBeenCalledTimes(1);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("respects desktop fine-pointer guard, mouse pointer isolation, and reduced-motion attributes", async () => {
		const media = mockMatchMedia({ coarse: false, hoverNone: false, reducedMotion: false });
		const onSwipeReply = vi.fn();

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<SwipeReplyRow onSwipeReply={onSwipeReply}>
						<div className="msg-body">Desktop text selection</div>
					</SwipeReplyRow>,
				);
			});

			const row = host.querySelector<HTMLElement>(".sr-row");
			const body = host.querySelector<HTMLElement>(".msg-body");
			expect(row !== null && body !== null).toBe(true);
			if (!row || !body) return;

			// Desktop fine-pointer defaults to disabled.
			expect(row.dataset.enabled).toBe("false");
			expect(row.dataset.reducedMotion).toBe("false");
			await act(async () => {
				body.dispatchEvent(makeTouchEvent("touchstart", 10, 40));
				body.dispatchEvent(makeTouchEvent("touchmove", 200, 40));
				body.dispatchEvent(makeTouchEvent("touchend", 200, 40));
			});
			expect(onSwipeReply).toHaveBeenCalledTimes(0);

			// Reduced motion tracks both OS media query and .gui-motion-off class.
			await act(async () => {
				media.setReducedMotion(true);
			});
			expect(row.dataset.reducedMotion).toBe("true");
			await act(async () => {
				media.setReducedMotion(false);
			});
			expect(row.dataset.reducedMotion).toBe("false");
			await act(async () => {
				document.documentElement.classList.add("gui-motion-off");
				await Promise.resolve();
			});
			expect(row.dataset.reducedMotion).toBe("true");

			// Even when enabled={true}, mouse pointers NEVER trigger swipe (text selection safe).
			await act(async () => {
				root.render(
					<SwipeReplyRow onSwipeReply={onSwipeReply} enabled>
						<div className="msg-body">Explicitly enabled row</div>
					</SwipeReplyRow>,
				);
			});
			expect(row.dataset.enabled).toBe("true");
			await act(async () => {
				body.dispatchEvent(makePointerEvent("pointerdown", { clientX: 10, pointerType: "mouse" }));
				body.dispatchEvent(makePointerEvent("pointermove", { clientX: 200, pointerType: "mouse" }));
				body.dispatchEvent(makePointerEvent("pointerup", { clientX: 200, pointerType: "mouse" }));
			});
			expect(onSwipeReply).toHaveBeenCalledTimes(0);

			// Touch pointers DO trigger when enabled={true}.
			await act(async () => {
				body.dispatchEvent(makePointerEvent("pointerdown", { clientX: 10, pointerType: "touch", pointerId: 7 }));
				body.dispatchEvent(makePointerEvent("pointermove", { clientX: 200, pointerType: "touch", pointerId: 7 }));
				body.dispatchEvent(makePointerEvent("pointerup", { clientX: 200, pointerType: "touch", pointerId: 7 }));
			});
			expect(onSwipeReply).toHaveBeenCalledTimes(1);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});
});

describe("Transcript SwipeReplyRow integration", () => {
	it("wires swipe-to-reply around user and assistant message rows and invokes onQuote with snippet + id", async () => {
		mockMatchMedia({ coarse: true });
		const hapticSpy = vi.spyOn(haptics, "haptic").mockImplementation(() => {});
		const onQuote = vi.fn();

		const entries: SessionEntry[] = [
			userEntry("u-1", "Please summarize the deployment plan"),
			assistantEntry("a-1", "Here is the three-step deployment rollout."),
		];

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<Transcript
						entries={entries}
						stream={null}
						streamDone
						activeTools={new Map()}
						working={false}
						onQuote={onQuote}
					/>,
				);
			});

			const userRowBody = host.querySelector<HTMLElement>('[data-entry-id="u-1"] .tr-body');
			const assistantRowBody = host.querySelector<HTMLElement>('[data-entry-id="a-1"] .tr-body');
			expect(userRowBody !== null && assistantRowBody !== null).toBe(true);
			if (!userRowBody || !assistantRowBody) return;

			// Swipe user row past threshold.
			await act(async () => {
				userRowBody.dispatchEvent(makeTouchEvent("touchstart", 12, 40));
				userRowBody.dispatchEvent(makeTouchEvent("touchmove", 190, 42));
				userRowBody.dispatchEvent(makeTouchEvent("touchend", 190, 42));
			});
			expect(onQuote).toHaveBeenCalledTimes(1);
			expect(onQuote).toHaveBeenLastCalledWith("Please summarize the deployment plan", "u-1");
			expect(hapticSpy).toHaveBeenCalledTimes(1);
			expect(hapticSpy).toHaveBeenLastCalledWith(10);

			// Swipe assistant row past threshold.
			await act(async () => {
				assistantRowBody.dispatchEvent(makeTouchEvent("touchstart", 12, 80));
				assistantRowBody.dispatchEvent(makeTouchEvent("touchmove", 190, 82));
				assistantRowBody.dispatchEvent(makeTouchEvent("touchend", 190, 82));
			});
			expect(onQuote).toHaveBeenCalledTimes(2);
			expect(onQuote).toHaveBeenLastCalledWith("Here is the three-step deployment rollout.", "a-1");
			expect(hapticSpy).toHaveBeenCalledTimes(2);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("dispatches musepi-gui-quote-append (and mobile restore-prompt when .sh-composer is mounted) when onQuote is omitted", async () => {
		mockMatchMedia({ coarse: true });
		const quoteEvents: Array<{ text?: string; messageId?: string }> = [];
		const restoreEvents: Array<{ text?: string; mode?: string }> = [];
		const onQuoteEvent = (e: Event): void => {
			quoteEvents.push((e as CustomEvent<{ text?: string; messageId?: string }>).detail);
		};
		const onRestoreEvent = (e: Event): void => {
			restoreEvents.push((e as CustomEvent<{ text?: string; mode?: string }>).detail);
		};
		window.addEventListener("musepi-gui-quote-append", onQuoteEvent);
		window.addEventListener("musepi-gui-restore-prompt", onRestoreEvent);

		const composerStub = document.createElement("div");
		composerStub.className = "sh-composer";
		document.body.appendChild(composerStub);

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<Transcript
						entries={[assistantEntry("a-9", "Line one\nLine two")]}
						stream={null}
						streamDone
						activeTools={new Map()}
						working={false}
					/>,
				);
			});

			const body = host.querySelector<HTMLElement>('[data-entry-id="a-9"] .tr-body');
			expect(body !== null).toBe(true);
			if (!body) return;

			await act(async () => {
				body.dispatchEvent(makeTouchEvent("touchstart", 10, 40));
				body.dispatchEvent(makeTouchEvent("touchmove", 190, 41));
				body.dispatchEvent(makeTouchEvent("touchend", 190, 41));
			});

			expect(quoteEvents).toEqual([{ text: "Line one\nLine two", messageId: "a-9" }]);
			expect(restoreEvents).toEqual([{ text: "> Line one\n> Line two", mode: "prepend" }]);
		} finally {
			window.removeEventListener("musepi-gui-quote-append", onQuoteEvent);
			window.removeEventListener("musepi-gui-restore-prompt", onRestoreEvent);
			await act(async () => root.unmount());
			host.remove();
			composerStub.remove();
		}
	});

	it("does not wrap compact read-only transcripts without onQuote", async () => {
		mockMatchMedia({ coarse: true });
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<Transcript
						compact
						entries={[assistantEntry("a-compact", "Subagent trace line")]}
						stream={null}
						streamDone
						activeTools={new Map()}
						working={false}
					/>,
				);
			});
			const swipeRows = host.querySelectorAll(".sr-row");
			expect(swipeRows.length).toBe(0);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});
});
