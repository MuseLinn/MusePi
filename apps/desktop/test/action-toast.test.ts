/** Action-toast view contracts. Store semantics live in client-core's own suite. */
import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test, vi } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ActionToastStack as ActionToastStackComponent } from "@musepi/client-core/src/components/ActionToast";
import {
	ACTION_TOAST_TTL_MS,
	dismissActionToast,
	getToasts,
	pushActionToast,
	ttlFor,
	WARNING_TOAST_TTL_MS,
} from "@musepi/client-core/src/lib/action-toast";
import { clearNotificationHistory, listNotificationHistory } from "@musepi/client-core/src/lib/notification-history";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { defineGlobal } from "./define-global";

const roots: Root[] = [];
let ActionToastStack: typeof ActionToastStackComponent;
let ownsDomRegistration = false;

beforeAll(async () => {
	// Test entries are evaluated before any suite runs. Load component graphs
	// only after the execution-time DOM is ready, and unload only our own registration.
	// Always cover the stale-DOM replacement branch, not only the current green order.
	if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
	defineGlobal("document", { body: {}, head: {}, documentElement: {} } as unknown as Document);
	const wasRegistered = GlobalRegistrator.isRegistered;
	const hasRealDom = typeof document !== "undefined" && typeof document.addEventListener === "function";
	if (wasRegistered && !hasRealDom) await GlobalRegistrator.unregister();
	if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
	ownsDomRegistration = !wasRegistered || !hasRealDom;
	(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
	({ ActionToastStack } = await import("@musepi/client-core/src/components/ActionToast"));
});

afterAll(async () => {
	if (ownsDomRegistration) await GlobalRegistrator.unregister();
	if (!GlobalRegistrator.isRegistered) await GlobalRegistrator.register();
	expect(GlobalRegistrator.isRegistered).toBe(true);
});

function mount(node: Parameters<Root["render"]>[0]): HTMLDivElement {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push(root);
	act(() => root.render(node));
	return host;
}

function mountStack(
	props: {
		botSender?: (botId: string) => { label?: string; color?: string; avatar?: ReactNode } | null | undefined;
	} = {},
): void {
	mount(createElement(ActionToastStack, props));
}

function toastElement(): HTMLElement {
	const element = document.querySelector<HTMLElement>(".gui-action-toast");
	if (!element) throw new Error("action toast did not render");
	return element;
}

function activeCount(): number {
	return getToasts().length;
}

function rows(): HTMLElement[] {
	return [...document.querySelectorAll<HTMLElement>(".gui-action-toast")];
}

function hover(element: HTMLElement, entering: boolean): void {
	act(() => {
		element.dispatchEvent(
			new MouseEvent(entering ? "mouseover" : "mouseout", {
				bubbles: true,
				relatedTarget: entering ? null : document.body,
			}),
		);
	});
}

function advance(ms: number): void {
	act(() => vi.advanceTimersByTime(ms));
}

function closeFirst(): void {
	const close = toastElement().querySelector<HTMLButtonElement>(".gui-action-toast-close");
	if (!close) throw new Error("toast close button did not render");
	act(() => close.click());
}

/** Click the first card's cancel button: the fly-to-bell dismissal path. */
function cancelFirst(): void {
	const cancel = toastElement().querySelector<HTMLButtonElement>(".gui-action-toast-cancel");
	if (!cancel) throw new Error("toast cancel button did not render");
	act(() => cancel.click());
}

/** Recorded `element.animate()` calls: the deck's motion surface in a DOM with no layout. */
interface RecordedAnimation {
	element: HTMLElement;
	keyframes: unknown;
}

let recordedAnimations: RecordedAnimation[] = [];
let restoreAnimate: (() => void) | undefined;

/** Replace `animate` with a recorder for one test; restored in `afterEach`. */
function recordAnimations(): void {
	recordedAnimations = [];
	const original = HTMLElement.prototype.animate;
	HTMLElement.prototype.animate = function (this: HTMLElement, keyframes: Keyframe[] | PropertyIndexedKeyframes) {
		recordedAnimations.push({ element: this, keyframes });
		return {
			cancel: () => {},
			finish: () => {},
			playState: "finished",
			onfinish: null,
		} as unknown as Animation;
	};
	restoreAnimate = () => {
		if (original) HTMLElement.prototype.animate = original;
		else delete (HTMLElement.prototype as { animate?: unknown }).animate;
		restoreAnimate = undefined;
	};
}

/** The first keyframe's opacity of the first animation started on `element`. */
function firstOpacityOn(element: HTMLElement): number | undefined {
	const call = recordedAnimations.find(record => record.element === element);
	if (!call) return undefined;
	const frames = call.keyframes as Array<{ opacity?: number | string }>;
	const opacity = frames[0]?.opacity;
	return typeof opacity === "number" ? opacity : opacity === undefined ? undefined : Number(opacity);
}

afterEach(() => {
	while (roots.length > 0) {
		const root = roots.pop();
		if (root) act(() => root.unmount());
	}
	restoreAnimate?.();
	// Drain by dismissing whatever is left; ids are monotonic so this cannot
	// disturb a later test's expectations.
	for (const toast of getToasts()) dismissActionToast(toast.id);
	vi.useRealTimers();
	setSystemTime();
	document.body.innerHTML = "";
});

describe("ActionToastStack", () => {
	test("a bot-stamped note wears the bot face and tinted sender label", () => {
		mountStack({
			botSender: botId =>
				botId === "kimi"
					? {
							label: "Kimi",
							color: "#4f7cff",
							avatar: createElement(
								"span",
								{ className: "gui-notification-avatar", "aria-hidden": true },
								createElement("span", { className: "gui-agent-avatar" }),
							),
						}
					: undefined,
		});
		act(
			() =>
				void pushActionToast({
					kind: "success",
					message: "已经按模块分组",
					meta: { member: "kimi", memberLabel: "旧名字" },
				}),
		);
		const card = toastElement();
		expect(card.querySelector(".gui-notification-avatar .gui-agent-avatar") !== null).toBe(true);
		// The avatar takes the kind glyph's seat, exactly like the bell row.
		expect(card.querySelector(".gui-notification-kind") === null).toBe(true);
		const label = card.querySelector<HTMLElement>(".gui-notification-sender-label")!;
		expect(label.textContent).toBe("Kimi");
		expect(label.style.color === "#4f7cff" || label.style.color === "rgb(79, 124, 255)").toBe(true);
	});

	test("an unresolved bot keeps its memberLabel without avatar or tint", () => {
		mountStack({ botSender: () => undefined });
		act(
			() => void pushActionToast({ kind: "info", message: "note", meta: { member: "ghost", memberLabel: "Ghost" } }),
		);
		const card = toastElement();
		expect(card.querySelector(".gui-notification-avatar") === null).toBe(true);
		expect(card.querySelector(".gui-notification-kind") !== null).toBe(true);
		const label = card.querySelector<HTMLElement>(".gui-notification-sender-label")!;
		expect(label.textContent).toBe("Ghost");
		expect(label.style.color).toBe("");
	});

	test("a toast disappears at its lifetime", () => {
		vi.useFakeTimers();
		setSystemTime(10_000);
		mountStack();
		act(() => void pushActionToast({ message: "稍后撤销", actionLabel: "撤销" }));

		advance(ACTION_TOAST_TTL_MS - 1);
		expect(activeCount()).toBe(1);
		advance(1);
		expect(activeCount()).toBe(0);
	});

	test("a focused card leaving the deck releases the hold (no stuck expansion)", () => {
		// Clicking a card focuses its face button; dismissing that card unmounts
		// the focused element WITHOUT a blur event, so `focused` stayed true
		// forever: the deck never folded again and the timers never resumed.
		mountStack();
		act(() => {
			pushActionToast({ message: "first", dedupeKey: "focus-first" });
			pushActionToast({ message: "second", dedupeKey: "focus-second" });
			pushActionToast({ message: "third", dedupeKey: "focus-third" });
		});
		const stack = document.querySelector(".gui-action-toasts") as HTMLElement;
		expect(stack.getAttribute("data-deck")).toBe("true");
		const face = rows()[0]!.querySelector<HTMLButtonElement>(".gui-notification-face-open")!;
		act(() => face.focus());
		expect(stack.getAttribute("data-deck") === null).toBe(true);
		const firstId = Number(rows()[0]!.dataset.toastId);
		act(() => dismissActionToast(firstId));
		expect(stack.getAttribute("data-deck")).toBe("true");
	});

	test("hovering resets the lifetime; leaving resumes the full countdown", () => {
		vi.useFakeTimers();
		setSystemTime(10_000);
		mountStack();
		act(() => void pushActionToast({ message: "稍后撤销", actionLabel: "撤销" }));
		const toast = toastElement();
		const ring = toast.querySelector<SVGCircleElement>(".gui-toast-ring-progress");
		expect(ring !== null).toBe(true);

		// Half-way through (2s of 6s), the ring has drained about a third.
		advance(2_000);
		expect(Number(ring!.style.strokeDashoffset)).toBeGreaterThan(28);
		expect(Number(ring!.style.strokeDashoffset)).toBeLessThan(40);

		// Hover resets the countdown to full (and the ring with it) instead of
		// freezing the remainder: the reader is looking, so the deadline
		// starts over from the moment they leave.
		hover(toast, true);
		expect(Number(ring!.style.strokeDashoffset)).toBeLessThan(2);
		advance(ACTION_TOAST_TTL_MS + 1_000);
		expect(activeCount()).toBe(1);

		hover(toast, false);
		advance(ACTION_TOAST_TTL_MS - 1);
		expect(activeCount()).toBe(1);
		advance(1);
		expect(activeCount()).toBe(0);
	});

	test("focus freezes the lifetime even after the pointer leaves", () => {
		vi.useFakeTimers();
		setSystemTime(10_000);
		mountStack();
		act(() => void pushActionToast({ message: "键盘撤销", actionLabel: "撤销" }));
		const toast = toastElement();
		const action = toast.querySelector<HTMLButtonElement>(".gui-action-toast-btn");
		const outside = document.createElement("button");
		document.body.appendChild(outside);
		if (!action) throw new Error("toast action did not render");

		act(() => action.focus());
		hover(toast, true);
		hover(toast, false);
		advance(ACTION_TOAST_TTL_MS + 1_000);
		expect(activeCount()).toBe(1);

		act(() => outside.focus());
		advance(ACTION_TOAST_TTL_MS);
		expect(activeCount()).toBe(0);
	});

	test("hovering one row freezes every visible toast, and leaving resumes them", () => {
		vi.useFakeTimers();
		setSystemTime(10_000);
		mountStack();
		act(() => {
			pushActionToast({ message: "a", dedupeKey: "a" });
			pushActionToast({ message: "b", dedupeKey: "b" });
		});
		hover(rows()[0], true);
		advance(ACTION_TOAST_TTL_MS + 1_000);
		expect(activeCount()).toBe(2);

		hover(rows()[0], false);
		advance(ACTION_TOAST_TTL_MS);
		expect(activeCount()).toBe(0);
	});

	test("a replacement stays frozen while the stack is hovered", () => {
		vi.useFakeTimers();
		setSystemTime(10_000);
		mountStack();
		act(() => void pushActionToast({ message: "retrying", dedupeKey: "session:retry" }));
		hover(toastElement(), true);
		act(() => void pushActionToast({ message: "retrying again", kind: "info", dedupeKey: "session:retry" }));

		advance(ACTION_TOAST_TTL_MS + 1_000);
		expect(activeCount()).toBe(1);

		hover(toastElement(), false);
		advance(ACTION_TOAST_TTL_MS);
		expect(activeCount()).toBe(0);
	});

	test("an error stays until dismissed and is announced assertively", async () => {
		vi.useFakeTimers();
		mountStack();
		act(() => void pushActionToast({ message: "操作失败", kind: "error" }));
		const toast = toastElement();
		expect(toast.getAttribute("role")).toBe("alert");
		expect(toast.getAttribute("aria-live")).toBe("assertive");

		advance(60_000);
		expect(activeCount()).toBe(1);
		// × plays the dust exit (real-clock animejs) before the note clears.
		vi.useRealTimers();
		await act(async () => closeFirst());
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 400));
		});
		expect(activeCount()).toBe(0);
	});

	test("a warning renders its content and expires at the warning lifetime", () => {
		vi.useFakeTimers();
		mountStack();
		act(() =>
			pushActionToast({
				kind: "warning",
				title: "保存失败",
				message: "请检查文件权限后重试",
				details: "EPERM: operation not permitted",
			}),
		);
		const toast = toastElement();
		// The live card wears the SAME face as a note in the bell: headline over
		// body, in the shared `.gui-notification-face` row.
		expect(toast.querySelector(".gui-notification-face") !== null).toBe(true);
		expect(toast.querySelector(".gui-notification-title")?.textContent).toBe("保存失败");
		expect(toast.querySelector(".gui-notification-message")?.textContent).toBe("请检查文件权限后重试");
		expect(toast.querySelector(".gui-notification-details-line")?.textContent).toBe("EPERM: operation not permitted");

		advance(WARNING_TOAST_TTL_MS);
		expect(activeCount()).toBe(0);
	});

	test("every pushed toast is readable at once, up to the stack cap", () => {
		mountStack();
		act(() => {
			pushActionToast({ message: "one", dedupeKey: "1" });
			pushActionToast({ message: "two", dedupeKey: "2" });
			pushActionToast({ message: "three", dedupeKey: "3" });
			pushActionToast({ message: "four", dedupeKey: "4" });
		});
		const texts = rows().map(row => row.querySelector(".gui-notification-message")?.textContent);
		expect(texts).toHaveLength(3);
		expect(texts).toContain("two");
		expect(texts).toContain("three");
		expect(texts).toContain("four");
	});

	test("a message-only toast still reads as a headline plus a body", () => {
		mountStack();
		act(() => pushActionToast({ kind: "info", message: "Dictation is off" }));
		const toast = toastElement();
		// Without a producer title the KIND becomes the headline, so a live card
		// never shows a single lonely line — the same rule the history list uses.
		expect(toast.querySelector(".gui-notification-title")?.textContent).toBe("Info");
		expect(toast.querySelector(".gui-notification-message")?.textContent).toBe("Dictation is off");
	});

	test("the close button clears the notification itself, not only its card", async () => {
		// × is "clear this note": the history entry goes too, so the centre does
		// not keep a notification the reader just threw away. (Expiry is the
		// opposite: the card flies INTO the centre and stays readable there.)
		mountStack();
		await act(async () => void pushActionToast({ message: "delete me" }));
		const id = getToasts()[0]!.id;
		expect(listNotificationHistory().some(entry => entry.id === id)).toBe(true);

		await act(async () => closeFirst());
		// The clear plays the dust exit first; removal lands when it resolves.
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 400));
		});
		expect(getToasts().some(toast => toast.id === id)).toBe(false);
		expect(listNotificationHistory().some(entry => entry.id === id)).toBe(false);
	});

	test("an expired row stays visible through its fly-to-bell exit, then unmounts", () => {
		// Expiry (and actions) retire the card INTO the centre: it stays
		// mounted for the 240ms flight. (× is different — dust, then gone;
		// covered by the close-clears test above.)
		vi.useFakeTimers();
		setSystemTime(10_000);
		mountStack();
		act(() => void pushActionToast({ message: "bye" }));
		advance(ACTION_TOAST_TTL_MS);
		expect(rows()).toHaveLength(1);
		advance(239);
		expect(rows()).toHaveLength(1);
		advance(1);
		expect(rows()).toHaveLength(0);
	});

	test("the cancel action runs before the toast is dismissed", () => {
		vi.useFakeTimers();
		let cancelled = 0;
		mountStack();
		act(() => void pushActionToast({ message: "retry?", cancelLabel: "取消", onCancel: () => cancelled++ }));
		const cancel = toastElement().querySelector<HTMLButtonElement>(".gui-action-toast-cancel");
		if (!cancel) throw new Error("toast cancel button did not render");
		act(() => cancel.click());
		expect(cancelled).toBe(1);
		expect(activeCount()).toBe(0);
		expect(rows()).toHaveLength(1);
		// The exit keyframe is 240ms (a card flies to the bell, which takes longer
		// than a fade); the row stays mounted for exactly that long.
		advance(240);
		expect(rows()).toHaveLength(0);
	});

	test("Escape dismisses the whole deck (into the centre, not deleted)", async () => {
		vi.useFakeTimers();
		mountStack();
		act(() => {
			pushActionToast({ message: "one", dedupeKey: "esc-1" });
			pushActionToast({ message: "two", dedupeKey: "esc-2" });
		});
		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		expect(getToasts()).toHaveLength(0);
		advance(240);
		expect(rows()).toHaveLength(0);
		// Dismissed into the centre, not cleared: history keeps both notes.
		expect(
			listNotificationHistory().filter(entry => entry.source === "esc-1" || entry.source === "esc-2"),
		).toHaveLength(2);
	});

	test("the countdown on a self-closing toast runs for exactly its lifetime", () => {
		vi.useFakeTimers();
		setSystemTime(10_000);
		mountStack();
		act(() => void pushActionToast({ message: "info" }));
		// The ring is data-driven now (dash offset from the store deadline,
		// not a CSS animation): a fresh card's arc is full (offset 0).
		const infoArc = toastElement().querySelector<SVGCircleElement>(".gui-toast-ring-progress");
		expect(infoArc !== null).toBe(true);
		expect(Number(infoArc!.style.strokeDashoffset)).toBeLessThan(2);

		act(() => void pushActionToast({ message: "warning", kind: "warning", dedupeKey: "w" }));
		const warning = rows().find(row => row.textContent?.includes("warning"));
		const warningArc = warning?.querySelector<SVGCircleElement>(".gui-toast-ring-progress");
		expect(warningArc !== null).toBe(true);

		// The toast really leaves at the duration its countdown advertises.
		advance(WARNING_TOAST_TTL_MS);
		expect(getToasts().some(toast => toast.dedupeKey === "w")).toBe(false);
	});

	test("re-pushing a source drops its still-exiting row", () => {
		vi.useFakeTimers();
		mountStack();
		act(() => void pushActionToast({ message: "已归档会话", cancelLabel: "取消", onCancel: () => {} }));
		cancelFirst();
		act(() => void pushActionToast({ message: "已归档会话", cancelLabel: "取消", onCancel: () => {} }));
		expect(rows()).toHaveLength(1);
		// The exit keyframe is 240ms (a card flies to the bell, which takes longer
		// than a fade); the row stays mounted for exactly that long.
		advance(240);
		expect(rows()).toHaveLength(1);
	});

	test("closing a re-pushed toast leaves one row that then unmounts", () => {
		vi.useFakeTimers();
		mountStack();
		act(() => void pushActionToast({ message: "已归档会话", cancelLabel: "取消", onCancel: () => {} }));
		cancelFirst();
		act(() => void pushActionToast({ message: "已归档会话", cancelLabel: "取消", onCancel: () => {} }));
		cancelFirst();
		expect(rows()).toHaveLength(1);
		// The exit keyframe is 240ms (a card flies to the bell, which takes longer
		// than a fade); the row stays mounted for exactly that long.
		advance(240);
		expect(rows()).toHaveLength(0);
	});

	test("the polite live region announces before the first toast", () => {
		mountStack();
		const stack = document.querySelector(".gui-action-toasts") as HTMLElement;
		expect(stack.getAttribute("role")).toBe("status");
		expect(stack.getAttribute("aria-live")).toBe("polite");

		act(() => void pushActionToast({ message: "info" }));
		expect(toastElement().getAttribute("role") === null).toBe(true);
		act(() => void pushActionToast({ kind: "error", message: "bad" }));
		const error = document.querySelector(".gui-action-toast--error") as HTMLElement;
		expect(error.getAttribute("role")).toBe("alert");
	});
});

describe("the deck's shape", () => {
	test("a collapsed deck scales the cards behind the head instead of faking edges", () => {
		// KiroCrew's deck is the CARDS themselves shrunk about the top centre
		// (scale 1 / .98 / .96 at 0 / 4 / 8px); the old one drew two 10px stripes
		// below the head, which is a decoration rather than a card the user can
		// watch expand.
		mountStack();
		act(() => void pushActionToast({ message: "first" }));
		act(() => void pushActionToast({ message: "second" }));
		const stack = document.querySelector(".gui-action-toasts") as HTMLElement;
		expect(stack.dataset.deck).toBe("true");
		const cards = [...document.querySelectorAll<HTMLElement>(".gui-action-toast")];
		// Oldest first in the DOM; the deck index counts from the head.
		expect(cards.map(card => card.dataset.stackIndex)).toEqual(["1", "0"]);
		// Every card stays a card: the deck is expressed by scale/translate, which
		// only CSS can apply, so what a DOM test can pin is that each row is still
		// its own element with its own box rather than a 10px stripe.
		expect(cards.every(card => card.querySelector(".gui-notification-face") !== null)).toBe(true);
	});

	test("a collapsed deck paints rounded stack shelves while follower cards stay hidden (W456)", () => {
		mountStack();
		act(() => {
			pushActionToast({ message: "first", dedupeKey: "shelf-first" });
			pushActionToast({ message: "second", dedupeKey: "shelf-second" });
			pushActionToast({ message: "third", dedupeKey: "shelf-third" });
		});
		const stack = document.querySelector(".gui-action-toasts") as HTMLElement;
		expect(stack.dataset.deck).toBe("true");
		const shelves = [...document.querySelectorAll<HTMLElement>(".gui-action-toast-stack-shelf")];
		expect(shelves.map(shelf => shelf.dataset.depth)).toEqual(["2", "1"]);
		expect(shelves.every(shelf => shelf.getAttribute("aria-hidden") === "true")).toBe(true);
		// Follower cards remain mounted as FLIP geometry; the shelf is the only
		// peek cue (never a clipped real card again), and each shelf wears the
		// shared liquid-glass material (#W457).
		expect(shelves.every(shelf => shelf.classList.contains("gui-liquid-glass"))).toBe(true);
		expect(document.querySelectorAll(".gui-action-toast").length).toBe(3);
		expect(shelves.length).toBe(2);
		act(() => {
			stack.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
		});
		expect(stack.getAttribute("data-deck")).toBeNull();
		expect(document.querySelectorAll(".gui-action-toast-stack-shelf").length).toBe(0);
	});

	test("a single card never draws a shelf or a deck", () => {
		mountStack();
		act(() => void pushActionToast({ message: "only one", dedupeKey: "shelf-single" }));
		expect(document.querySelectorAll(".gui-action-toasts[data-deck]").length).toBe(0);
		expect(document.querySelectorAll(".gui-action-toast-stack-shelf").length).toBe(0);
		expect(document.querySelectorAll(".gui-action-toast").length).toBe(1);
	});

	test("a newly arrived card animates in instead of popping into place", () => {
		recordAnimations();
		mountStack();
		act(() => void pushActionToast({ message: "arriving" }));
		// The arrival slides in from the edge rather than appearing at rest in
		// the frame it lands. Transform ONLY: an opacity keyframe on the card
		// (or its wrapper) makes the glass pane a backdrop root whose frost
		// vanishes for the whole entrance — measured on a real screen, the
		// card arrived as a flat wash and only turned to glass at rest.
		expect(firstOpacityOn(toastElement())).toBeUndefined();
		const firstCall = recordedAnimations.find(record => record.element === toastElement());
		const frames = (firstCall?.keyframes ?? []) as Array<{ transform?: string }>;
		expect(frames[0]?.transform).toContain("translateX");

		act(() => void pushActionToast({ message: "second arrival", dedupeKey: "second-arrival" }));
		const newest = rows().at(-1)!;
		expect(firstOpacityOn(newest)).toBeUndefined();
	});

	test("dismissing the head lets the next card take its slot at once", () => {
		// `popLayout` in the reference: the leaving card exits flow the instant
		// it is dismissed, so the card behind it slides into the head's slot
		// immediately (and a second close lands under the pointer) instead of
		// waiting out the 240ms exit before anything moves.
		// Driven through the action button: × now dusts first (its own exit
		// precedes removal), while an action dismissal flies — popLayout is
		// the fly path's contract.
		vi.useFakeTimers();
		mountStack();
		act(() => {
			pushActionToast({ message: "first", dedupeKey: "pop-first", actionLabel: "Open", onAction: () => {} });
			pushActionToast({ message: "second", dedupeKey: "pop-second", actionLabel: "Open", onAction: () => {} });
		});
		const [first, second] = rows();
		expect(second?.dataset.stackIndex).toBe("0");
		expect(first?.dataset.stackIndex).toBe("1");
		const action = second!.querySelector<HTMLButtonElement>(".gui-action-toast-btn")!;
		act(() => action.click());

		// Neither the exit timer nor any other clock has run: the follower is
		// already the head, and the leaving card is on its way out.
		expect(second!.classList.contains("gui-action-toast--closing")).toBe(true);
		expect(first?.dataset.stackIndex).toBe("0");

		advance(240);
		expect(rows()).toHaveLength(1);
		expect(rows()[0]).toBe(first);
	});

	test("a collapsed deck names how many cards it holds, and the count expands it", () => {
		mountStack();
		act(() => {
			pushActionToast({ message: "first", dedupeKey: "count-first" });
			pushActionToast({ message: "second", dedupeKey: "count-second" });
		});
		const head = rows().find(card => card.dataset.stackIndex === "0")!;
		const pill = head.querySelector<HTMLButtonElement>(".gui-action-toast-deck-count");
		if (!pill) throw new Error("collapsed deck did not render its count");
		expect(pill.textContent).toBe("2");
		expect(pill.getAttribute("aria-label")).toBe("Show all 2 notifications");

		act(() => pill.click());
		expect(document.querySelector(".gui-action-toasts")?.getAttribute("data-deck") === null).toBe(true);
	});

	test("hovering expands the deck back to full cards", () => {
		mountStack();
		act(() => void pushActionToast({ message: "first" }));
		act(() => void pushActionToast({ message: "second" }));
		const stack = document.querySelector(".gui-action-toasts") as HTMLElement;
		act(() => {
			// React maps onMouseEnter onto the delegated `mouseover`, so that is
			// the event the handler actually listens for.
			stack.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
		});
		expect(document.querySelector(".gui-action-toasts")?.getAttribute("data-deck") === null).toBe(true);
	});
});

describe("a live card is the note", () => {
	test("pressing its face asks the bell to show that note", () => {
		// The two surfaces were two systems partly because a card could only be
		// dismissed: it had no way to become the note in the list. The card and the
		// row share an id, so the card names the note and the bell opens on it.
		mountStack();
		act(() => void pushActionToast({ kind: "error", title: "Reload failed", message: "boom" }));
		const card = toastElement();
		const id = Number(card.dataset.toastId);
		const opened: number[] = [];
		const listener = (event: Event): void => {
			const value = (event as CustomEvent<{ id?: number }>).detail?.id;
			if (typeof value === "number") opened.push(value);
		};
		window.addEventListener("musepi-open-notification-note", listener);
		try {
			act(() => card.querySelector<HTMLButtonElement>(".gui-notification-face-open")?.click());
		} finally {
			window.removeEventListener("musepi-open-notification-note", listener);
		}
		expect(opened).toHaveLength(1);
		expect(Number.isFinite(opened[0])).toBe(true);
		expect(opened[0]).toBe(id);
	});
});

describe("the deck and the sheet", () => {
	test("no cards while the bell is open — the list is showing the same notes", () => {
		// The reference retires pending banners the moment its popover opens, and
		// for the same reason: two copies of one note on screen at once.
		mountStack();
		act(() => void pushActionToast({ message: "live" }));
		expect(document.querySelectorAll(".gui-action-toast")).toHaveLength(1);
		act(() => {
			window.dispatchEvent(new CustomEvent("musepi-notification-sheet", { detail: { open: true } }));
		});
		expect(document.querySelectorAll(".gui-action-toast")).toHaveLength(0);
		act(() => {
			window.dispatchEvent(new CustomEvent("musepi-notification-sheet", { detail: { open: false } }));
		});
		// Closing brings the still-live note back rather than dropping it.
		expect(document.querySelectorAll(".gui-action-toast")).toHaveLength(1);
	});

	test("clearing or deleting notifications inside the sheet also retires their live toasts", () => {
		mountStack();
		act(() => {
			pushActionToast({ message: "first" });
			pushActionToast({ message: "second" });
		});
		expect(document.querySelectorAll(".gui-action-toast")).toHaveLength(2);
		act(() => {
			window.dispatchEvent(new CustomEvent("musepi-notification-sheet", { detail: { open: true } }));
			clearNotificationHistory();
			window.dispatchEvent(new CustomEvent("musepi-notification-sheet", { detail: { open: false } }));
		});
		expect(document.querySelectorAll(".gui-action-toast")).toHaveLength(0);
	});
});

describe("the glass pane is never the animated element", () => {
	test("deck motion targets the positioning wrapper, the liquid-glass pane rides inside it", () => {
		// Animating transform/opacity on the backdrop-filter surface itself
		// makes the real compositor skip its backdrop sampling — the card's
		// frost vanished for the whole fold/clear and snapped back at rest
		// (CDP screenshots lie about this; the eye does not). The reference
		// stack keeps the same split: a motion box places, the glass inside
		// only paints. So the FLIP/deck-slot target must NOT be the pane.
		mountStack();
		act(() => {
			pushActionToast({ kind: "info", message: "one" });
			pushActionToast({ kind: "info", message: "two" });
		});
		const wrappers = rows();
		expect(wrappers.length).toBeGreaterThan(0);
		for (const wrapper of wrappers) {
			expect(wrapper.classList.contains("gui-liquid-glass")).toBe(false);
			expect(wrapper.querySelector(".gui-action-toast-pane.gui-liquid-glass") === null).toBe(false);
		}
	});
});

describe("single live card fallback surface (W479)", () => {
	test("one live card is one rounded glass pane with no shelf or second painted wrapper", () => {
		mountStack();
		act(
			() =>
				void pushActionToast({
					kind: "success",
					title: "已完成任务",
					message: "发布说明已按模块分组",
					ttlMs: 120_000,
				}),
		);
		const cards = rows();
		expect(cards.length).toBe(1);
		const card = cards[0]!;
		const pane = card.querySelector<HTMLElement>(".gui-action-toast-pane");
		expect(pane !== null).toBe(true);
		expect(pane?.parentElement).toBe(card);
		expect(pane?.classList.contains("gui-liquid-glass")).toBe(true);
		expect(card.children.length).toBe(1);
		expect(document.querySelectorAll(".gui-action-toast-stack-shelf").length).toBe(0);
		const stack = document.querySelector<HTMLElement>(".gui-action-toasts");
		expect(stack?.getAttribute("data-deck") === null).toBe(true);
	});

	test("overlay fallback fills target the rounded panes, never the square wrappers", () => {
		// overlay-fallback.css is entry-imported after component styles. The
		// desktop wrapper `.gui-action-toast` and mobile strip wrapper `.sh-toast`
		// have no radius; painting their background-color showed as a rectangular
		// slab behind the rounded glass on win32 / no-filter shells.
		const css = readFileSync(
			resolve(import.meta.dir, "../../../packages/client-core/src/styles/overlay-fallback.css"),
			"utf8",
		).replace(/\/\*[\s\S]*?\*\//g, "");
		const tokens = css.match(/\.(?:gui-action-toast|sh-toast)[-a-z]*/g) ?? [];
		expect(tokens.length).toBeGreaterThanOrEqual(4);
		expect(tokens.every(token => token === ".gui-action-toast-pane" || token === ".sh-toast-pane")).toBe(true);
		expect(/\.gui-action-toast(?![-a-z])/.test(css)).toBe(false);
		expect(/\.sh-toast(?![-a-z])/.test(css)).toBe(false);
	});

	test("win32 keeps live toasts on real liquid glass: no opaque fill or warp hide on the toast", () => {
		// The glass material is the KiroCrew one and keeps working on win32. An
		// earlier fallback painted the square motion wrapper (rectangular slab
		// behind the corners); moving that fill to the pane then replaced the
		// glass with a solid card. Neither toast class nor any liquid-glass
		// layer may appear in a win32 rule.
		const css = readFileSync(
			resolve(import.meta.dir, "../../../packages/client-core/src/styles/overlay-fallback.css"),
			"utf8",
		).replace(/\/\*[\s\S]*?\*\//g, "");
		const win32Rules = css.split("}").filter(block => block.includes('[data-platform="win32"]'));
		expect(win32Rules.length).toBeGreaterThan(0);
		expect(win32Rules.some(rule => /gui-action-toast|sh-toast|gui-liquid-glass-warp/.test(rule))).toBe(false);
	});
});

describe("urgency", () => {
	test("a critical note never counts down", () => {
		// The reference keeps critical notes out of its auto-hide sweep: the two
		// axes exist so "needs the user" can outrank "is a warning".
		expect(ttlFor("info", "critical")).toBe(Number.POSITIVE_INFINITY);
		expect(ttlFor("warning", "critical")).toBe(Number.POSITIVE_INFINITY);
	});

	test("a passive note takes the plain lifetime, whatever its severity", () => {
		// It landed in the list and needs no attention, so a warning's extra
		// reading time would be time nobody spends on it.
		expect(ttlFor("warning", "passive")).toBe(ACTION_TOAST_TTL_MS);
	});

	test("severity still decides the ordinary case", () => {
		expect(ttlFor("warning")).toBe(WARNING_TOAST_TTL_MS);
		expect(ttlFor("info")).toBe(ACTION_TOAST_TTL_MS);
		expect(ttlFor("error")).toBe(Number.POSITIVE_INFINITY);
	});

	test("a card that never expires shows no countdown ring", () => {
		mountStack();
		act(() => void pushActionToast({ kind: "warning", message: "pinned", priority: "critical" }));
		expect(toastElement().querySelector(".gui-toast-ring") === null).toBe(true);
		expect(toastElement().dataset.priority).toBe("critical");
	});
});
