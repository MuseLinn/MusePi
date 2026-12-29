import { afterAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Transcript } from "../src/components/transcript/Transcript";
import { getLocaleSnapshot, setLocale, t } from "../src/i18n/index.js";
import { initTooltips } from "../src/lib/tooltips";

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

/** A thinking-only assistant message: the model's scratch work, not a reply. */
function assistantThinking(timestamp: number, id = `assistant-think-${timestamp}`): SessionEntry {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: "2026-07-09T00:00:00Z",
		message: {
			role: "assistant",
			content: [{ type: "thinking", thinking: "weighing the options" }],
			model: "test/model",
			usage: assistantUsage(),
			stopReason: "stop",
			timestamp,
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
		const reveal = (): HTMLElement | null => container.querySelector<HTMLElement>(".tr-advisor-reveal.gui-collapse");
		expect(head()?.getAttribute("aria-expanded")).toBe("false");
		expect(reveal()).not.toBeNull();
		expect(reveal()?.classList.contains("gui-collapse--open")).toBe(false);
		expect(reveal()?.getAttribute("aria-hidden")).toBe("true");
		expect(reveal()?.hasAttribute("inert")).toBe(true);
		expect(container.querySelectorAll(".tr-advisor-note").length).toBe(3);

		await act(async () => {
			head()?.click();
		});
		expect(head()?.getAttribute("aria-expanded")).toBe("true");
		expect(reveal()?.classList.contains("gui-collapse--open")).toBe(true);
		expect(reveal()?.getAttribute("aria-hidden")).toBe("false");
		expect(reveal()?.hasAttribute("inert")).toBe(false);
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
		expect(reveal()?.classList.contains("gui-collapse--open")).toBe(true);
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
		// The expanded fold opens its activity-span container so its rows render again.
		expect(container.querySelector(".tr-activity-slot[data-activity-span]")?.getAttribute("data-open")).toBe("true");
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

describe("bot-chat reactions (picker bar, multi-toggle, storage sync)", () => {
	const V2_KEY = "musepi.botReactions.v2";

	function fireStorageEvent(key: string): void {
		let event: Event;
		try {
			event = new StorageEvent("storage", { key });
		} catch {
			event = new Event("storage");
			Object.defineProperty(event, "key", { value: key });
		}
		if ((event as { key?: unknown }).key !== key) {
			Object.defineProperty(event, "key", { value: key });
		}
		window.dispatchEvent(event);
	}

	it("toggles the quick picks inline and opens the full emoji panel from the + button", async () => {
		localStorage.removeItem(V2_KEY);
		localStorage.setItem(V2_KEY, JSON.stringify({ "session-1:assistant-2": ["👍"] }));
		const { container, root } = await mount(
			transcriptEl([userEntry(1), assistantText(2)], { botChat: true, sessionKey: "session-1" }),
		);
		const row = container.querySelector<HTMLElement>(".tr-row--assistant");
		expect(row).not.toBeNull();
		// The seeded reaction shows as a chip; the full panel starts closed.
		const seededChip = row!.querySelector<HTMLElement>("[data-bot-reaction-chip='👍']");
		expect(seededChip).not.toBeNull();
		expect(seededChip?.classList.contains("tr-bot-reaction-chip")).toBe(true);
		expect(seededChip?.getAttribute("aria-pressed")).toBe("true");
		// W440: selected reactions hang in a dock inside the message body
		// (the bubble box), never in the hover action row.
		const dock = row!.querySelector<HTMLElement>("[data-bot-reaction-dock]");
		expect(dock).not.toBeNull();
		expect(row!.querySelector(".tr-body")?.contains(dock)).toBe(true);
		expect(dock?.contains(seededChip)).toBe(true);
		expect(seededChip?.closest(".tr-actions")).toBeNull();
		expect(row!.classList.contains("tr-row--has-reactions")).toBe(true);
		expect(row!.querySelector(".tr-actions [data-bot-reaction-chip]")).toBeNull();
		// The panel rides the shared floating-menu portal (document level),
		// so it is queried on the document, not inside the row.
		expect(document.querySelector("[data-bot-emoji-panel]")).toBeNull();

		// The quick picks sit inline as toggles (seven: 👍👎❤️😂😮😢🙏).
		const options = [...row!.querySelectorAll<HTMLButtonElement>("[data-bot-reaction-emoji]")];
		expect(options.map(o => o.dataset.botReactionEmoji)).toEqual(["👍", "👎", "❤️", "😂", "😮", "😢", "🙏"]);
		expect(options.find(o => o.dataset.botReactionEmoji === "👍")?.getAttribute("aria-pressed")).toBe("true");

		// The + button opens the full emoji panel in the portal.
		const reactButton = row!.querySelector<HTMLButtonElement>("[data-bot-reaction-button]");
		expect(reactButton).not.toBeNull();
		await act(async () => reactButton!.click());
		expect(document.querySelector("[data-bot-emoji-panel]")).not.toBeNull();
		expect(reactButton!.getAttribute("aria-expanded")).toBe("true");

		// Multi-toggle: ❤️ stacks beside 👍 in the dock; a second click removes it.
		const heart = options.find(o => o.dataset.botReactionEmoji === "❤️")!;
		await act(async () => heart.click());
		expect(row!.querySelector("[data-bot-reaction-chip='❤️']")).not.toBeNull();
		expect(row!.querySelector("[data-bot-reaction-chip='👍']")).not.toBeNull();
		expect(row!.querySelector(".tr-actions [data-bot-reaction-chip]")).toBeNull();
		await act(async () => heart.click());
		expect(row!.querySelector("[data-bot-reaction-chip='❤️']")).toBeNull();
		expect(row!.querySelector("[data-bot-reaction-chip='👍']")).not.toBeNull();
		// The hover row only carries the reaction controls, not a repeated
		// list of selected chips.
		expect(row!.querySelectorAll("[data-bot-reaction-emoji]").length).toBe(7);

		// Another window's write arrives via the storage event.
		localStorage.setItem(V2_KEY, JSON.stringify({ "session-1:assistant-2": ["😂"] }));
		await act(async () => {
			fireStorageEvent(V2_KEY);
		});
		expect(row!.querySelector("[data-bot-reaction-chip='😂']")).not.toBeNull();
		expect(row!.querySelector("[data-bot-reaction-chip='👍']")).toBeNull();

		await act(async () => root.unmount());
		localStorage.removeItem(V2_KEY);
	});

	it("renders no dock and no row clearance class while no reaction is selected", async () => {
		localStorage.removeItem(V2_KEY);
		const { container, root } = await mount(
			transcriptEl([userEntry(1), assistantText(2)], { botChat: true, sessionKey: "session-1" }),
		);
		const row = container.querySelector<HTMLElement>(".tr-row--assistant")!;
		expect(row.querySelector("[data-bot-reaction-dock]")).toBeNull();
		expect(row.querySelector("[data-bot-reaction-chip]")).toBeNull();
		expect(row.classList.contains("tr-row--has-reactions")).toBe(false);
		// The reaction controls (quick picks + full panel button) still live in
		// the hover action row.
		expect(row.querySelectorAll(".tr-actions [data-bot-reaction-emoji]").length).toBe(7);
		expect(row.querySelector(".tr-actions [data-bot-reaction-button]")).not.toBeNull();
		await act(async () => root.unmount());
	});
});

describe("bot-chat server reactions: reactor names on hover/focus (W464)", () => {
	const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
	const initialLocale = getLocaleSnapshot();

	function rect40(): DOMRect {
		return {
			x: 10,
			y: 10,
			left: 10,
			top: 10,
			right: 50,
			bottom: 50,
			width: 40,
			height: 40,
			toJSON: () => ({}),
		} as DOMRect;
	}

	function pointerEvent(type: string, target: Element, related?: Element): void {
		const event = new PointerEvent(type, {
			bubbles: true,
			pointerType: "mouse",
			...(related ? { relatedTarget: related } : {}),
		});
		target.dispatchEvent(event);
	}

	afterAll(() => {
		setLocale(initialLocale);
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
	});

	it("aggregates two reactors under one chip, names them in the title, and still toggles on click", async () => {
		setLocale("zh-CN");
		localStorage.removeItem("musepi.botReactions.v2");
		const toggles: string[] = [];
		const { container, root } = await mount(
			transcriptEl([userEntry(1), assistantText(2)], {
				botChat: true,
				sessionKey: "session-1",
				serverReactions: new Map([
					[
						"assistant-2",
						[
							{ emoji: "❤️", by: "xiaoyan", name: "小研" },
							{ emoji: "❤️", by: "user" },
						],
					],
				]),
				onToggleReaction: (_sessionId: string, _entryId: string, emoji: string) => toggles.push(emoji),
			}),
		);
		const row = container.querySelector<HTMLElement>(".tr-row--assistant")!;
		const chips = [...row.querySelectorAll<HTMLButtonElement>("[data-bot-reaction-chip]")];
		// One pill for the shared emoji: count 2, mine highlighted, both names in
		// the hover/focus explanation (the person reads as 你, never "user").
		expect(chips).toHaveLength(1);
		expect(chips[0]!.dataset.botReactionChip).toBe("❤️");
		expect(chips[0]!.textContent).toBe("❤️2");
		expect(chips[0]!.classList.contains("tr-bot-react--on")).toBe(true);
		expect(chips[0]!.getAttribute("title")).toBe("你、小研 用 ❤️ 回应了");

		await act(async () => chips[0]!.click());
		expect(toggles).toEqual(["❤️"]);
		await act(async () => root.unmount());
	});

	it("hover and keyboard focus show the shared tooltip with who reacted; leaving hides it", async () => {
		setLocale("zh-CN");
		initTooltips();
		const toggles: string[] = [];
		const { container, root } = await mount(
			transcriptEl([userEntry(1), assistantText(2)], {
				botChat: true,
				sessionKey: "session-1",
				serverReactions: new Map([["assistant-2", [{ emoji: "😊", by: "user" }]]]),
				onToggleReaction: (_sessionId: string, _entryId: string, emoji: string) => toggles.push(emoji),
			}),
		);
		const chip = container.querySelector<HTMLButtonElement>("[data-bot-reaction-chip='😊']")!;
		chip.getBoundingClientRect = rect40;
		await act(async () => {
			pointerEvent("pointerover", chip);
		});
		await sleep(180);
		const tooltip = document.getElementById("musepi-gui-tooltip");
		expect(tooltip).not.toBeNull();
		expect(tooltip!.textContent).toBe("你 用 😊 回应了");
		expect(tooltip!.classList.contains("gui-tooltip--show")).toBe(true);
		expect(chip.getAttribute("aria-describedby")).toContain("musepi-gui-tooltip");
		// The explanation never intercepts the click that toggles the reaction.
		await act(async () => chip.click());
		expect(toggles).toEqual(["😊"]);

		await act(async () => {
			pointerEvent("pointerout", chip, document.body);
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		});
		expect(tooltip!.classList.contains("gui-tooltip--show")).toBe(false);

		await act(async () => {
			chip.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
		});
		await sleep(180);
		expect(tooltip!.textContent).toBe("你 用 😊 回应了");
		expect(tooltip!.classList.contains("gui-tooltip--show")).toBe(true);
		await act(async () => {
			chip.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
			await root.unmount();
		});
	});

	it("lists every reactor in English and names legacy self-only picks", async () => {
		setLocale("en-US");
		localStorage.setItem("musepi.botReactions.v2", JSON.stringify({ "session-1:assistant-2": ["🙏"] }));
		const { container, root } = await mount(
			transcriptEl([userEntry(1), assistantText(2)], {
				botChat: true,
				sessionKey: "session-1",
			}),
		);
		const legacy = container.querySelector<HTMLButtonElement>("[data-bot-reaction-chip='🙏']")!;
		expect(legacy.getAttribute("title")).toBe("You reacted with 🙏");
		await act(async () => root.unmount());

		localStorage.removeItem("musepi.botReactions.v2");
		const multi = await mount(
			transcriptEl([userEntry(1), assistantText(2)], {
				botChat: true,
				sessionKey: "session-1",
				serverReactions: new Map([
					[
						"assistant-2",
						[
							{ emoji: "❤️", by: "user" },
							{ emoji: "❤️", by: "xiaoyan", name: "小研" },
							{ emoji: "❤️", by: "leo", name: "Leo" },
						],
					],
				]),
				onToggleReaction: () => {},
			}),
		);
		const chip = multi.container.querySelector<HTMLButtonElement>("[data-bot-reaction-chip='❤️']")!;
		expect(chip.getAttribute("title")).toBe("You, 小研, Leo reacted with ❤️");
		await act(async () => multi.root.unmount());
		setLocale(initialLocale);
	});

	it("routes a first reaction through the host RPC when the entry has no server picks yet", async () => {
		localStorage.removeItem("musepi.botReactions.v2");
		const toggles: Array<[string, string, string]> = [];
		const { container, root } = await mount(
			transcriptEl([userEntry(1), assistantText(2)], {
				botChat: true,
				sessionKey: "session-1",
				serverReactions: new Map(),
				onToggleReaction: (sessionId: string, entryId: string, emoji: string) =>
					toggles.push([sessionId, entryId, emoji]),
			}),
		);
		const quick = container.querySelector<HTMLButtonElement>('.tr-row--assistant [data-bot-reaction-emoji="👍"]');
		expect(quick).not.toBeNull();
		await act(async () => quick?.click());
		expect(toggles).toEqual([["session-1", "assistant-2", "👍"]]);
		// Server mode must not echo the pick into the legacy device-local store.
		expect(localStorage.getItem("musepi.botReactions.v2")).toBeNull();
		expect(container.querySelector("[data-bot-reaction-chip='👍']")).toBeNull();
		await act(async () => root.unmount());
	});
});

describe("bot-chat message toolbar belongs only to real message rows (W444)", () => {
	const V2_KEY = "musepi.botReactions.v2";

	it("omits the action row, quick picks and reaction dock on thinking-only and tool-only rows", async () => {
		localStorage.removeItem(V2_KEY);
		localStorage.setItem(
			V2_KEY,
			JSON.stringify({
				"session-1:assistant-think-2": ["👍"],
				"session-1:assistant-5": ["❤️"],
			}),
		);
		const { container, root } = await mount(
			transcriptEl(
				[userEntry(1), assistantThinking(2), assistantToolCall("c1"), toolResult("c1"), assistantText(5)],
				{
					botChat: true,
					sessionKey: "session-1",
					onQuote: () => {},
					// Open the round and skip run-summarising so the thinking
					// and tool-call rows render directly, as they do behind an
					// expanded fold in the bot lane.
					defaultRoundFoldExpanded: true,
					toolCallSummary: false,
				},
			),
		);
		const rows = [...container.querySelectorAll<HTMLElement>(".tr-row--assistant")];
		const findRow = (selector: string): HTMLElement | undefined =>
			rows.find(row => row.querySelector(selector) !== null);
		const thinkingRow = findRow(".tr-think");
		const toolRow = findRow(".tv-card");
		const replyRow = rows.at(-1);
		expect(thinkingRow).toBeDefined();
		expect(toolRow).toBeDefined();
		expect(replyRow).toBeDefined();
		expect(thinkingRow).not.toBe(toolRow);
		expect(replyRow!.querySelector(".tr-md")).not.toBeNull();

		// Thinking-only: the 思考过程 fold is visible, but it is working
		// material — no hover toolbar, no reaction quick picks, no dock.
		expect(thinkingRow!.querySelector(".tr-actions")).toBeNull();
		expect(thinkingRow!.querySelector("[data-bot-reaction-emoji]")).toBeNull();
		expect(thinkingRow!.querySelector("[data-bot-reaction-dock]")).toBeNull();
		expect(thinkingRow!.classList.contains("tr-row--has-reactions")).toBe(false);

		// Tool-call-only: the card is there, the toolbar is not.
		expect(toolRow!.querySelector(".tr-actions")).toBeNull();
		expect(toolRow!.querySelector("[data-bot-reaction-emoji]")).toBeNull();
		expect(toolRow!.querySelector("[data-bot-reaction-dock]")).toBeNull();
		expect(toolRow!.classList.contains("tr-row--has-reactions")).toBe(false);

		// The real reply keeps the toolbar, 7 quick picks, the + panel button
		// and its bottom-right reaction dock.
		expect(replyRow!.querySelector(".tr-actions")).not.toBeNull();
		expect(replyRow!.querySelectorAll(".tr-actions [data-bot-reaction-emoji]")).toHaveLength(7);
		expect(replyRow!.querySelector(".tr-actions [data-bot-reaction-button]")).not.toBeNull();
		expect(replyRow!.querySelector("[data-bot-reaction-dock] [data-bot-reaction-chip='❤️']")).not.toBeNull();
		expect(replyRow!.classList.contains("tr-row--has-reactions")).toBe(true);

		// The user's own prompt is a message row too: its toolbar stays.
		const userRow = container.querySelector<HTMLElement>(".tr-row--user");
		expect(userRow?.querySelector(".tr-actions")).not.toBeNull();
		expect(userRow?.querySelectorAll(".tr-actions [data-bot-reaction-emoji]")).toHaveLength(7);

		await act(async () => root.unmount());
		localStorage.removeItem(V2_KEY);
	});

	it("never draws the toolbar on the synthetic activity-fold or tool-run summary rows", async () => {
		localStorage.removeItem(V2_KEY);
		const { container, root } = await mount(
			transcriptEl(
				[
					userEntry(1),
					assistantToolCall("c1"),
					toolResult("c1"),
					assistantToolCall("c2"),
					toolResult("c2"),
					assistantText(6),
				],
				{
					botChat: true,
					sessionKey: "session-1",
					defaultRoundFoldExpanded: true,
					onQuote: () => {},
				},
			),
		);
		const assistantRows = [...container.querySelectorAll<HTMLElement>(".tr-row--assistant")];
		const foldRow = assistantRows.find(row => row.querySelector(".tr-round-fold") !== null);
		const runRow = assistantRows.find(row => row.querySelector(".tr-run-summary") !== null);
		expect(foldRow).toBeDefined();
		expect(runRow).toBeDefined();
		for (const row of [foldRow, runRow]) {
			expect(row!.querySelector(".tr-actions")).toBeNull();
			expect(row!.querySelector("[data-bot-reaction-emoji]")).toBeNull();
			expect(row!.querySelector("[data-bot-reaction-dock]")).toBeNull();
		}
		await act(async () => root.unmount());
	});
});

describe("bot-chat unread user rows (dsbot semantics)", () => {
	it("marks a user row 未读 until an assistant entry lands after it", async () => {
		const first = await mount(
			transcriptEl([userEntry(1, "user-a"), userEntry(2, "user-b")], { botChat: true, sessionKey: "session-1" }),
		);
		const rowsA = first.container.querySelectorAll(".tr-row--user");
		expect(rowsA).toHaveLength(2);
		for (const row of rowsA) {
			expect(row.querySelector(".tr-bot-unread")?.textContent).toBe(t("transcript.unread"));
			expect(row.querySelector(".tr-bot-time")).toBeNull();
		}
		await act(async () => first.root.unmount());

		const second = await mount(
			transcriptEl([userEntry(1, "user-a"), assistantText(2), userEntry(3, "user-b")], {
				botChat: true,
				sessionKey: "session-1",
			}),
		);
		const rowsB = second.container.querySelectorAll(".tr-row--user");
		expect(rowsB).toHaveLength(2);
		// Consumed by the assistant reply after it: timestamp again, no 未读.
		expect(rowsB[0]?.querySelector(".tr-bot-unread")).toBeNull();
		expect(rowsB[0]?.querySelector(".tr-bot-time")).not.toBeNull();
		// The trailing user row still awaits consumption.
		expect(rowsB[1]?.querySelector(".tr-bot-unread")?.textContent).toBe(t("transcript.unread"));
		await act(async () => second.root.unmount());
	});

	it("does not mark rows outside botChat, and the live stream consumes the latest user row", async () => {
		const plain = await mount(transcriptEl([userEntry(1, "user-a")]));
		expect(plain.container.querySelector(".tr-bot-unread")).toBeNull();
		await act(async () => plain.root.unmount());

		const streaming = await mount(
			transcriptEl([userEntry(1, "user-a")], {
				botChat: true,
				sessionKey: "session-1",
				stream: {
					role: "assistant",
					content: [{ type: "text", text: "working" }],
					timestamp: 2,
				},
			}),
		);
		expect(streaming.container.querySelector(".tr-row--user .tr-bot-unread")).toBeNull();
		expect(streaming.container.querySelector(".tr-row--user .tr-bot-time")).not.toBeNull();
		await act(async () => streaming.root.unmount());
	});
});

describe("bot-chat clock slot (W479)", () => {
	const initialLocale = getLocaleSnapshot();
	afterAll(() => {
		setLocale(initialLocale);
	});
	const at = (hour: number, minute: number): string => new Date(2026, 0, 15, hour, minute, 0).toISOString();
	const timed = (entry: SessionEntry, timestamp: string): SessionEntry =>
		({ ...(entry as object), timestamp }) as SessionEntry;
	const roomLine = (
		id: string,
		speakerKind: "person" | "bot",
		name: string,
		hour: number,
		minute: number,
	): SessionEntry =>
		({
			type: "custom_message",
			id,
			parentId: null,
			timestamp: at(hour, minute),
			customType: "room-message",
			content: `${name || "person"} line`,
			details: { speakerKind, name, ...(speakerKind === "bot" ? { botId: name } : {}) },
			display: true,
		}) as unknown as SessionEntry;

	it("moves unread into the body right slot and swaps it to 24-hour time once consumed", async () => {
		const prompt = timed(userEntry(1, "u-clock"), at(17, 20));
		const reply = timed(assistantText(2, "done"), at(17, 21));
		const extras = { botChat: true, sessionKey: "session-clock", messageLayout: "bubble" };
		const mounted = await mount(transcriptEl([prompt], extras));
		const pending = mounted.container.querySelector<HTMLElement>(".tr-row--user")!;
		const unread = pending.querySelector<HTMLElement>(".tr-bot-unread");
		expect(unread?.textContent).toBe(t("transcript.unread"));
		expect(unread?.parentElement?.classList.contains("tr-body")).toBe(true);
		expect(unread?.parentElement === pending).toBe(false);
		expect(pending.querySelector(".tr-bot-time")).toBeNull();

		await act(async () => {
			mounted.root.render(transcriptEl([prompt, reply], extras));
		});
		const consumedRow = mounted.container.querySelector<HTMLElement>(".tr-row--user")!;
		const clock = consumedRow.querySelector<HTMLTimeElement>("time.tr-bot-time");
		expect(consumedRow.querySelector(".tr-bot-unread")).toBeNull();
		expect(clock?.parentElement?.classList.contains("tr-body")).toBe(true);
		expect(clock?.textContent).toBe("17:20");
		expect(clock?.getAttribute("dateTime")).toBe(prompt.timestamp);
		const assistantClock = mounted.container.querySelector<HTMLTimeElement>(".tr-row--assistant time.tr-bot-time");
		expect(assistantClock?.parentElement?.classList.contains("tr-body")).toBe(true);
		expect(assistantClock?.textContent).toBe("17:21");
		await act(async () => mounted.root.unmount());
	});

	it("keeps HH:MM 24-hour in en-US too, including flat layout", async () => {
		const prompt = timed(userEntry(1, "u-en"), at(17, 20));
		const reply = timed(assistantText(2, "done"), at(17, 21));
		setLocale("en-US");
		try {
			const mounted = await mount(
				transcriptEl([prompt, reply], { botChat: true, sessionKey: "session-en", messageLayout: "flat" }),
			);
			const texts = [...mounted.container.querySelectorAll<HTMLTimeElement>("time.tr-bot-time")].map(
				node => node.textContent,
			);
			expect(texts).toEqual(["17:20", "17:21"]);
			for (const node of mounted.container.querySelectorAll<HTMLTimeElement>("time.tr-bot-time")) {
				expect(node.parentElement?.classList.contains("tr-body")).toBe(true);
			}
			await act(async () => mounted.root.unmount());
		} finally {
			setLocale(initialLocale);
		}
	});

	it("gives DM room lines their own clock and unread slot without DM hiding rules", async () => {
		const entries = [
			roomLine("dm-p1", "person", "", 17, 20),
			roomLine("dm-b1", "bot", "Hagen", 17, 21),
			roomLine("dm-p2", "person", "", 17, 22),
		];
		const mounted = await mount(
			transcriptEl(entries, {
				botChat: true,
				directRoom: true,
				messageLayout: "bubble",
				onQuote: () => {},
			}),
		);
		const userRows = [...mounted.container.querySelectorAll<HTMLElement>(".tr-row--user")];
		const botRow = mounted.container.querySelector<HTMLElement>(".tr-row--assistant")!;
		expect(userRows).toHaveLength(2);
		expect(userRows[0]?.classList.contains("tr-row--dm")).toBe(true);
		const firstClock = userRows[0]?.querySelector<HTMLTimeElement>("time.tr-bot-time");
		expect(firstClock?.parentElement?.classList.contains("tr-body")).toBe(true);
		expect(firstClock?.textContent).toBe("17:20");
		const botClock = botRow.querySelector<HTMLTimeElement>("time.tr-bot-time");
		expect(botClock?.parentElement?.classList.contains("tr-body")).toBe(true);
		expect(botClock?.textContent).toBe("17:21");
		const lastUnread = userRows[1]?.querySelector<HTMLElement>(".tr-bot-unread");
		expect(lastUnread?.textContent).toBe(t("transcript.unread"));
		expect(lastUnread?.parentElement?.classList.contains("tr-body")).toBe(true);
		await act(async () => mounted.root.unmount());
	});

	it("enables quote on group-room bot lines without reactions while keeping the clock/unread slot", async () => {
		const quoted: Array<{ text: string; messageId?: string }> = [];
		const entries = [
			roomLine("g-p1", "person", "", 17, 20),
			roomLine("g-b1", "bot", "Hagen", 17, 21),
			roomLine("g-p2", "person", "", 17, 22),
		];
		const mounted = await mount(
			transcriptEl(entries, {
				botChat: true,
				messageLayout: "bubble",
				onQuote: (text: string, messageId?: string) => quoted.push({ text, messageId }),
			}),
		);
		const botRow = mounted.container.querySelector<HTMLElement>(".tr-row--custom")!;
		const botClock = botRow.querySelector<HTMLTimeElement>("time.tr-bot-time");
		expect(botClock?.parentElement?.classList.contains("tr-body")).toBe(true);
		expect(botClock?.textContent).toBe("17:21");
		const quoteBtn = botRow.querySelector<HTMLButtonElement>(`button[aria-label="${t("settings.quoteReply")}"]`);
		expect(quoteBtn === null).toBe(false);
		await act(async () => {
			quoteBtn?.click();
		});
		expect(quoted.length).toBe(1);
		expect(quoted[0]?.messageId).toBe("g-b1");
		expect(quoted[0]?.text.startsWith("Hagen：")).toBe(true);
		expect(botRow.querySelector(".tr-bot-reaction-dock") === null).toBe(true);
		expect(botRow.querySelector("[data-bot-reaction-emoji]") === null).toBe(true);
		const userRows = [...mounted.container.querySelectorAll<HTMLElement>(".tr-row--user")];
		expect(userRows).toHaveLength(2);
		expect(userRows[0]?.querySelector<HTMLTimeElement>("time.tr-bot-time")?.textContent).toBe("17:20");
		expect(userRows[1]?.querySelector(".tr-bot-unread")?.textContent).toBe(t("transcript.unread"));
		await act(async () => mounted.root.unmount());
	});
});
