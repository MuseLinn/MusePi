import { afterAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Transcript } from "../src/components/transcript/Transcript";
import { t } from "../src/i18n/index.js";

// The assertions below are INTERACTION-driven (wheel release, card toggle,
// virtualized remount), which bun:test's default environment cannot do —
// register happy-dom globally for this file, as the other effect-driven
// suites do.
GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterAll(() => {
	GlobalRegistrator.unregister();
});

function assistantUsage(): AssistantMessage["usage"] {
	return { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } };
}

function userEntry(timestamp: number, id = `user-${timestamp}`): SessionEntry {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: "2026-07-09T00:00:00Z",
		message: { role: "user", content: "do it", timestamp },
	};
}

function assistantText(timestamp: number, text = "done"): SessionEntry {
	return {
		type: "message",
		id: `assistant-${timestamp}`,
		parentId: null,
		timestamp: "2026-07-09T00:00:00Z",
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

function assistantToolCall(id: string): SessionEntry {
	return {
		type: "message",
		id: `assistant-tool-${id}`,
		parentId: null,
		timestamp: "2026-07-09T00:00:00Z",
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id, name: "read", arguments: {} }],
			model: "test/model",
			usage: assistantUsage(),
			stopReason: "stop",
			timestamp: 3,
		},
	};
}

function toolResult(toolCallId: string): SessionEntry {
	return {
		type: "message",
		id: `result-${toolCallId}`,
		parentId: null,
		timestamp: "2026-07-09T00:00:00Z",
		message: {
			role: "toolResult",
			toolCallId,
			toolName: "read",
			content: [{ type: "text", text: "file contents" }],
			isError: false,
			timestamp: 4,
		},
	};
}

/** One completed round: user → tool work → reply (derives a round fold). */
function toolRound(): SessionEntry[] {
	return [userEntry(1), assistantToolCall("c1"), toolResult("c1"), assistantText(5)];
}

/** A persisted advisor card with more than 3 notes (collapsed shows 3). */
function advisorEntry(noteCount: number): SessionEntry {
	return {
		type: "custom_message",
		id: "advisor-1",
		parentId: null,
		timestamp: "2026-07-09T00:00:01Z",
		customType: "advisor",
		content: "x",
		display: true,
		details: {
			notes: Array.from({ length: noteCount }, (_, i) => ({ note: `note ${i + 1}`, severity: "nit" })),
		},
	};
}

function transcriptEl(entries: readonly SessionEntry[], extras: Record<string, unknown> = {}): ReactNode {
	return createElement(Transcript, {
		entries,
		stream: null,
		streamDone: true,
		activeTools: new Map(),
		working: false,
		...extras,
	});
}

interface Mounted {
	container: HTMLElement;
	root: Root;
}

async function mount(element: ReactNode): Promise<Mounted> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	// Act flushes effects AND the state updates those effects schedule, so
	// assertions observe the settled render rather than the first paint.
	await act(async () => {
		root.render(element);
	});
	return { container, root };
}

/** The transcript's scroller in these tests is its own .tr-root (no outer
 *  .gui-transcript). happy-dom reports zero sizes, so pin the geometry the
 *  scroll-anchor state machine reads. */
function defineScrollerGeometry(
	scroller: HTMLElement,
	geometry: { scrollTop: number; clientHeight: number; scrollHeight: number },
): void {
	Object.defineProperty(scroller, "scrollTop", { configurable: true, writable: true, value: geometry.scrollTop });
	Object.defineProperty(scroller, "clientHeight", { configurable: true, value: geometry.clientHeight });
	Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: geometry.scrollHeight });
}

function wheelUp(scroller: HTMLElement): void {
	scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
}

function fireScroll(scroller: HTMLElement): void {
	scroller.dispatchEvent(new Event("scroll"));
}

describe("back-to-bottom affordance geometry (fold-collapse lingering button)", () => {
	it("stays hidden when a wheel-up releases intent over a pane that cannot scroll", async () => {
		// Contract: the button needs BOTH the released intent AND live
		// geometry. A wheel-up over a pane whose content fits releases
		// `following` synchronously, and no scroll event ever re-adjudicates
		// it — intent alone used to render the button over a static pane
		// (user: 折叠消息后内容已不超出视口,按钮却仍显示). A regression to
		// intent-only visibility renders .tr-back-bottom here and fails.
		const { container, root } = await mount(transcriptEl([userEntry(1), assistantText(2)]));
		const scroller = container.querySelector<HTMLElement>(".tr-root");
		expect(scroller).not.toBeNull();
		// happy-dom sizes are 0/0: the pane cannot scroll away from bottom.
		await act(async () => {
			wheelUp(scroller!);
		});
		expect(container.querySelector(".tr-back-bottom")).toBeNull();
		await act(async () => root.unmount());
	});

	it("shows while genuinely scrolled away, and hides again once content no longer overflows", async () => {
		const { container, root } = await mount(transcriptEl([userEntry(1), assistantText(2)]));
		const scroller = container.querySelector<HTMLElement>(".tr-root")!;
		defineScrollerGeometry(scroller, { scrollTop: 400, clientHeight: 800, scrollHeight: 2000 });

		await act(async () => {
			wheelUp(scroller);
		});
		await act(async () => {
			fireScroll(scroller);
		});
		expect(container.querySelector(".tr-back-bottom")).not.toBeNull();

		// A fold collapse shrinks the content below the viewport: the pane
		// can no longer scroll away, so the affordance must drop — even
		// though no user gesture re-armed the following intent yet.
		defineScrollerGeometry(scroller, { scrollTop: 0, clientHeight: 800, scrollHeight: 700 });
		await act(async () => {
			fireScroll(scroller);
		});
		expect(container.querySelector(".tr-back-bottom")).toBeNull();
		await act(async () => root.unmount());
	});
});

describe("advisor-card manual expansion survives row remounts", () => {
	it("keeps the entryId-keyed expansion when the row unmounts and remounts", async () => {
		// Contract: transcript rows are virtualized — scrolling a card out of
		// the overscan window unmounts it. The manual expansion must live at
		// the transcript level keyed by the ENTRY ID; component-local useState
		// reset it on remount (user: 手动展开顾问卡,滚动离开再回来被折叠).
		const entries = [userEntry(1), advisorEntry(5), assistantText(9)];
		const { container, root } = await mount(transcriptEl(entries));

		const head = (): HTMLElement | null => container.querySelector<HTMLElement>(".tr-advisor-head");
		expect(head()?.getAttribute("aria-expanded")).toBe("false");
		expect(container.querySelectorAll(".tr-advisor-note").length).toBe(3);

		await act(async () => {
			head()?.click();
		});
		expect(head()?.getAttribute("aria-expanded")).toBe("true");
		expect(container.querySelectorAll(".tr-advisor-note").length).toBe(5);

		// Simulate the virtualizer dropping the row (scrolled out) and
		// mounting it again: remove the entry, then restore the list.
		await act(async () => {
			root.render(transcriptEl([userEntry(1), assistantText(9)]));
		});
		expect(container.querySelector(".tr-advisor")).toBeNull();
		await act(async () => {
			root.render(transcriptEl(entries));
		});

		// The remounted card must still be expanded — all 5 notes visible.
		expect(head()?.getAttribute("aria-expanded")).toBe("true");
		expect(container.querySelectorAll(".tr-advisor-note").length).toBe(5);
		await act(async () => root.unmount());
	});
});

describe("round-fold manual expansion is not overwritten by re-derivation", () => {
	it("stays open across a history prepend that shifts every row index", async () => {
		// Contract: the fold's open state is a user deviation keyed by the
		// round's user-message ENTRY ID. Re-deriving turns (a history
		// page-in prepends entries and shifts all indexes) must not re-apply
		// the auto-collapse over the user's manual expansion — index-keyed
		// state silently dropped it.
		const round = toolRound();
		const { container, root } = await mount(transcriptEl(round));

		const foldHead = (): HTMLElement | null => container.querySelector<HTMLElement>(".tr-round-fold");
		expect(foldHead()).not.toBeNull();
		expect(foldHead()?.classList.contains("tr-round-fold--open")).toBe(false);

		await act(async () => {
			foldHead()?.click();
		});
		expect(foldHead()?.classList.contains("tr-round-fold--open")).toBe(true);

		// History page-in: an older user message prepends; every absolute
		// index shifts by one.
		const older = userEntry(0, "user-older-page");
		await act(async () => {
			root.render(transcriptEl([older, ...round]));
		});

		expect(foldHead()?.classList.contains("tr-round-fold--open")).toBe(true);
		// The expanded fold renders its hidden-span rows again.
		expect(container.querySelector(".tr-fold-slot--open")).not.toBeNull();
		await act(async () => root.unmount());
	});
});

class TailResizeObserver {
	static instances: TailResizeObserver[] = [];
	readonly observed: HTMLElement[] = [];
	readonly callback: ResizeObserverCallback;

	constructor(callback: ResizeObserverCallback) {
		this.callback = callback;
		TailResizeObserver.instances.push(this);
	}

	observe(element: Element): void {
		this.observed.push(element as HTMLElement);
	}

	unobserve(_element: Element): void {}
	disconnect(): void {}

	trigger(): void {
		this.callback([], this as unknown as ResizeObserver);
	}
}

async function mountWithTail(): Promise<Mounted & { tail: HTMLElement; scroller: HTMLElement }> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	await act(async () => {
		root.render(
			createElement(
				"div",
				null,
				transcriptEl([userEntry(1), assistantText(2)]),
				createElement("div", { className: "gui-chat-tail-spacer" }),
			),
		);
	});
	const tail = container.querySelector<HTMLElement>(".gui-chat-tail-spacer")!;
	const scroller = container.querySelector<HTMLElement>(".tr-root")!;
	return { container, root, tail, scroller };
}

describe("composer tail geometry", () => {
	it("observes the tail sibling and re-pins its growth only while following", async () => {
		const original = globalThis.ResizeObserver;
		TailResizeObserver.instances = [];
		globalThis.ResizeObserver = TailResizeObserver as unknown as typeof ResizeObserver;
		const mounted = await mountWithTail();
		try {
			defineScrollerGeometry(mounted.scroller, { scrollTop: 1200, clientHeight: 800, scrollHeight: 2000 });
			const observer = TailResizeObserver.instances.find(candidate => candidate.observed.includes(mounted.tail));
			expect(observer).toBeDefined();
			defineScrollerGeometry(mounted.scroller, { scrollTop: 1200, clientHeight: 800, scrollHeight: 2200 });
			await act(async () => observer!.trigger());
			expect(mounted.scroller.scrollTop).toBe(2200);

			defineScrollerGeometry(mounted.scroller, { scrollTop: 400, clientHeight: 800, scrollHeight: 2200 });
			await act(async () => {
				wheelUp(mounted.scroller);
				fireScroll(mounted.scroller);
			});
			defineScrollerGeometry(mounted.scroller, { scrollTop: 400, clientHeight: 800, scrollHeight: 2400 });
			await act(async () => observer!.trigger());
			expect(mounted.scroller.scrollTop).toBe(400);
		} finally {
			await act(async () => mounted.root.unmount());
			globalThis.ResizeObserver = original;
		}
	});

	it("keeps the back-to-bottom button above the composer and floating cards as their heights change", async () => {
		let reader: HTMLElement | null = null;
		const registerComposerInsetReader = (element: HTMLElement | null): (() => void) | undefined => {
			reader = element;
			element?.style.setProperty("--chat-composer-inset", "96px");
			element?.style.setProperty("--chat-floating-panel-clearance", "72px");
			return element ? () => {} : undefined;
		};
		const { container, root } = await mount(
			transcriptEl([userEntry(1), assistantText(2)], { registerComposerInsetReader }),
		);
		try {
			const scroller = container.querySelector<HTMLElement>(".tr-root")!;
			defineScrollerGeometry(scroller, { scrollTop: 400, clientHeight: 800, scrollHeight: 2000 });
			await act(async () => {
				wheelUp(scroller);
				fireScroll(scroller);
			});
			expect(reader !== null && reader === container.querySelector(".tr-back-bottom")).toBe(true);
			const button = reader! as HTMLElement;
			expect(button.style.bottom).toBe(
				"calc(24px + var(--chat-composer-inset, 0px) + var(--chat-floating-panel-clearance, 0px))",
			);
			expect(button.style.getPropertyValue("--chat-composer-inset")).toBe("96px");
			expect(button.style.getPropertyValue("--chat-floating-panel-clearance")).toBe("72px");

			button.style.setProperty("--chat-composer-inset", "184px");
			button.style.setProperty("--chat-floating-panel-clearance", "128px");
			expect(button.style.getPropertyValue("--chat-composer-inset")).toBe("184px");
			expect(button.style.getPropertyValue("--chat-floating-panel-clearance")).toBe("128px");
			expect(button.style.bottom).toContain("24px");
		} finally {
			await act(async () => root.unmount());
		}
	});
});

describe("compaction summary action", () => {
	it("shows before and after tokens and opens the selected compaction through a native button", async () => {
		const opened: string[] = [];
		const entry = {
			type: "compaction" as const,
			id: "compaction-1",
			parentId: null,
			timestamp: "2026-10-27T00:00:00Z",
			summary: "Current task and evidence",
			firstKeptEntryId: "later",
			tokensBefore: 791_000,
			tokensAfter: 76_600,
		};
		const { container, root } = await mount(
			transcriptEl([entry], { onOpenCompaction: (selected: { id: string }) => opened.push(selected.id) }),
		);
		const button = container.querySelector<HTMLButtonElement>(".tr-compact-open");
		expect(button?.tagName).toBe("BUTTON");
		expect(button?.textContent).toContain("791k → 76.6k tokens");
		// The card states what the pass freed, not just the two counts.
		expect(button?.textContent).toContain("714k");
		await act(async () => button?.click());
		expect(opened).toEqual(["compaction-1"]);
		await act(async () => root.unmount());
	});

	it("keeps legacy compaction entries free of an invented after-token value", async () => {
		const entry = {
			type: "compaction" as const,
			id: "compaction-legacy",
			parentId: null,
			timestamp: "2026-10-27T00:00:00Z",
			summary: "Legacy",
			firstKeptEntryId: "later",
			tokensBefore: 1000,
		};
		const { container, root } = await mount(transcriptEl([entry]));
		expect(container.querySelector(".tr-compact-card")?.textContent).not.toContain("→");
		await act(async () => root.unmount());
	});
});

describe("tool-run summary stays mounted while expanded", () => {
	it("keeps the summary line and reveals the run's rows under it", async () => {
		// Contract: the summary IS the control that re-folds the run, so it has
		// to survive its own expansion (openchamber's ProgressiveGroup and the
		// Kimi client's `ar-head` both keep the head mounted and grow the body).
		// Dropping the row while open removed the line the reader just clicked,
		// and with it any way back — the run appeared to vanish.
		const entries = [
			userEntry(1),
			assistantToolCall("c1"),
			toolResult("c1"),
			assistantToolCall("c2"),
			toolResult("c2"),
			assistantText(6),
		];
		const { container, root } = await mount(transcriptEl(entries, { defaultRoundFoldExpanded: true }));

		const summary = (): HTMLElement | null => container.querySelector<HTMLElement>(".tr-run-summary");
		expect(summary()?.getAttribute("aria-expanded")).toBe("false");

		await act(async () => summary()?.click());

		expect(summary()?.getAttribute("aria-expanded")).toBe("true");
		// Open means the run's own cards are mounted…
		expect(container.querySelectorAll(".tv-card").length).toBeGreaterThanOrEqual(2);
		// …and the line they hang under is still there, so a second click folds.
		await act(async () => summary()?.click());
		expect(summary()?.getAttribute("aria-expanded")).toBe("false");
		await act(async () => root.unmount());
	});
});

describe("fold hold-anchor wiring", () => {
	it("marks the element that actually scrolls, not the content column", async () => {
		// Contract: `useHoldAnchor` finds its scroll host through
		// `[data-transcript-scroller]`. The attribute is written at the ONE place
		// that resolves the scroller (`resolveScroller`: the outer
		// `.gui-transcript` on desktop, `.tr-root` on the web shell). Marking the
		// JSX `.tr-root` instead pointed the hook at an element that never
		// scrolls, so writing `scrollTop` on it silently did nothing and a fold
		// closing above the reader still dragged the content up.
		const outer = document.createElement("div");
		outer.className = "gui-transcript";
		document.body.appendChild(outer);
		const inner = document.createElement("div");
		outer.appendChild(inner);
		const root = createRoot(inner);
		await act(async () => {
			root.render(transcriptEl(toolRound()));
		});

		const column = outer.querySelector<HTMLElement>(".tr-root");
		expect(column).not.toBeNull();
		// The resolved scroll host is the outer wrapper (desktop scrolls
		// `.gui-transcript`, the web shell scrolls `.tr-root`); the content
		// column must never claim to be it.
		expect(outer.getAttribute("data-transcript-scroller")).toBe("1");
		expect(column!.hasAttribute("data-transcript-scroller")).toBe(false);
		// The hook's own lookup — the attribute must be findable from inside the
		// transcript, which is the only thing that makes the anchor work.
		expect(column!.closest("[data-transcript-scroller]")).toBe(outer);
		await act(async () => root.unmount());
		// Unmounting does not clear it: the ref callback is what writes it, and the
		// next mount re-establishes it on the host it resolves. What matters is
		// that it never lands on the content column.
		outer.remove();
	});
});
describe("message quote action", () => {
	it("quotes the highlighted passage instead of the whole message", async () => {
		const quoted: string[] = [];
		const { container, root } = await mount(
			transcriptEl([userEntry(1), assistantText(2, "alpha beta gamma")], {
				onQuote: (text: string) => quoted.push(text),
			}),
		);
		const body = container.querySelector<HTMLElement>(".tr-row--assistant .tr-body");
		expect(body).not.toBeNull();

		const walker = document.createTreeWalker(body!, NodeFilter.SHOW_TEXT);
		let node: Node | null = walker.nextNode();
		while (node !== null && !node.textContent?.includes("beta")) node = walker.nextNode();
		expect(node).not.toBeNull();
		const start = node!.textContent!.indexOf("beta");
		const range = document.createRange();
		range.setStart(node!, start);
		range.setEnd(node!, start + "beta".length);
		const selection = window.getSelection()!;
		selection.removeAllRanges();
		selection.addRange(range);

		const quote = [...container.querySelectorAll<HTMLButtonElement>(".tr-row--assistant .tr-action")].find(
			button => button.title === t("settings.quoteReply"),
		);
		expect(quote).not.toBeUndefined();
		await act(async () => quote?.click());
		expect(quoted).toEqual(["beta"]);

		selection.removeAllRanges();
		await act(async () => root.unmount());
	});
});
