import { afterAll, afterEach, beforeEach, describe, expect, setSystemTime, test, vi } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Toasts } from "../src/components/shell/Toasts";
import { dismissActionToast, getToasts, pushActionToast } from "../src/lib/action-toast";
import { clearNotificationHistory, listNotificationHistory } from "../src/lib/notification-history";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => void GlobalRegistrator.unregister());

const roots: Root[] = [];
function mount(): void {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push(root);
	act(() => root.render(<Toasts />));
}
function toast(level: "info" | "warning" | "error"): HTMLElement {
	const element = document.querySelector<HTMLElement>(`.sh-toast-${level}`);
	if (!element) throw new Error(`${level} toast did not render`);
	return element;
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
	const startedAt = Date.now();
	act(() => {
		vi.advanceTimersByTime(ms);
		setSystemTime(startedAt + ms);
	});
}

/** Recorded `element.animate()` calls: the arrival motion surface. */
interface RecordedAnimation {
	element: HTMLElement;
	keyframes: unknown;
}

let recordedAnimations: RecordedAnimation[] = [];
let restoreAnimate: (() => void) | undefined;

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

function firstOpacityOn(element: HTMLElement): number | undefined {
	const call = recordedAnimations.find(record => record.element === element);
	if (!call) return undefined;
	const frames = call.keyframes as Array<{ opacity?: number | string }>;
	const opacity = frames[0]?.opacity;
	return typeof opacity === "number" ? opacity : opacity === undefined ? undefined : Number(opacity);
}

function stripDeck(): string | null {
	return document.querySelector(".sh-toasts")?.getAttribute("data-deck") ?? null;
}

beforeEach(() => {
	vi.useFakeTimers();
	setSystemTime(20_000);
});
afterEach(() => {
	restoreAnimate?.();
	clearNotificationHistory();
	while (roots.length > 0) {
		const root = roots.pop();
		if (root) act(() => root.unmount());
	}
	for (const item of getToasts()) dismissActionToast(item.id);
	document.body.innerHTML = "";
	vi.useRealTimers();
	setSystemTime();
});

describe("Toasts", () => {
	test("renders store content in the bottom strip", () => {
		mount();
		act(() => void pushActionToast({ kind: "info", message: "上下文已压缩" }));
		expect(toast("info").textContent).toContain("上下文已压缩");
	});

	test("the polite live region exists before the first toast", () => {
		mount();
		const strip = document.querySelector(".sh-toasts") as HTMLElement;
		expect(strip.getAttribute("role")).toBe("status");
		expect(strip.getAttribute("aria-live")).toBe("polite");

		act(() => void pushActionToast({ message: "info" }));
		expect(toast("info").getAttribute("role")).toBeNull();
		act(() => void pushActionToast({ kind: "error", message: "bad" }));
		expect(toast("error").getAttribute("role")).toBe("alert");
	});

	test("a focused card leaving the strip releases the hold", () => {
		mount();
		act(() => {
			pushActionToast({ message: "a", dedupeKey: "focus-a" });
			pushActionToast({ message: "b", dedupeKey: "focus-b" });
			pushActionToast({ message: "c", dedupeKey: "focus-c" });
		});
		expect(stripDeck()).toBe("true");
		const close = document.querySelectorAll<HTMLButtonElement>(".sh-toast-close")[0]!;
		act(() => close.focus());
		expect(stripDeck()).toBeNull();
		act(() => dismissActionToast(getToasts()[0]!.id));
		expect(stripDeck()).toBe("true");
	});

	test("a touch swipe past the threshold dismisses (keeping the note); a short drag snaps back", () => {
		mount();
		act(() => void pushActionToast({ message: "swipe me", dedupeKey: "swipe-1" }));
		const swipe = (fromX: number, toX: number): void => {
			const card = toast("info");
			const fire = (type: string, clientX: number) =>
				card.dispatchEvent(
					new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: "touch", clientX, clientY: 100 }),
				);
			act(() => {
				fire("pointerdown", fromX);
				fire("pointermove", toX);
				fire("pointerup", toX);
			});
		};
		// Short drag: snaps back, card stays.
		swipe(200, 160);
		expect(getToasts()).toHaveLength(1);
		// Past the 80px dismiss distance: gone (exit plays, note kept in history).
		swipe(200, 110);
		expect(getToasts()).toHaveLength(0);
		expect(listNotificationHistory().some(entry => entry.message === "swipe me")).toBe(true);
	});

	test("hovering resets the lifetime; leaving resumes the full countdown", () => {
		mount();
		act(() => void pushActionToast({ message: "6s" }));
		advance(3000);
		hover(toast("info"), true);
		advance(10_000);
		expect(document.querySelector(".sh-toast-info")).not.toBeNull();
		hover(toast("info"), false);
		// Half the ORIGINAL remainder is gone by design (hover reset it): the
		// card only spends its exit after a full fresh lifetime.
		advance(3000);
		expect(document.querySelector(".sh-toast--closing") === null).toBe(true);
		advance(3000);
		// The lifetime ran out on schedule; the card is spending its exit, the
		// same 240ms the desktop deck keeps a dismissed row mounted for.
		expect(document.querySelector(".sh-toast--closing") === null).toBe(false);
		advance(240);
		expect(document.querySelector(".sh-toast-info") === null).toBe(true);
	});

	test("errors stay visible and announce assertively", () => {
		mount();
		act(() => void pushActionToast({ kind: "error", message: "失败" }));
		const element = toast("error");
		expect(element.getAttribute("role")).toBe("alert");
		advance(60_000);
		expect(document.querySelector(".sh-toast-error")).not.toBeNull();
	});

	test("several toasts fold into a deck behind the newest card", () => {
		mount();
		act(() => {
			pushActionToast({ message: "a", dedupeKey: "deck-a" });
			pushActionToast({ message: "b", dedupeKey: "deck-b" });
		});
		// The strip folds like the desktop deck and the bell feed: newest card
		// full, older cards behind it as edges — instead of a plain column
		// outside the notification centre, the only place stacking showed.
		expect(stripDeck()).toBe("true");
		const cards = [...document.querySelectorAll<HTMLElement>(".sh-toast")];
		expect(cards.map(card => card.dataset.stackIndex)).toEqual(["1", "0"]);

		const head = cards[1]!;
		const pill = head.querySelector<HTMLButtonElement>(".sh-toast-deck-count");
		if (!pill) throw new Error("collapsed deck did not render its count");
		expect(pill.textContent).toBe("2");
		expect(pill.getAttribute("aria-label")).toBe("Show all 2 notifications");
		expect(pill.getAttribute("aria-expanded")).toBe("false");

		act(() => pill.click());
		expect(stripDeck()).toBeNull();
		expect(pill.getAttribute("aria-expanded")).toBe("true");

		act(() => pill.click());
		expect(stripDeck()).toBe("true");
	});

	test("a collapsed deck paints rounded shelves above the head and hides the follower cards (W456)", () => {
		mount();
		act(() => {
			pushActionToast({ message: "a", dedupeKey: "shelf-a" });
			pushActionToast({ message: "b", dedupeKey: "shelf-b" });
			pushActionToast({ message: "c", dedupeKey: "shelf-c" });
		});
		expect(stripDeck()).toBe("true");
		const shelves = [...document.querySelectorAll<HTMLElement>(".sh-toast-stack-shelf")];
		expect(shelves.map(shelf => shelf.dataset.depth)).toEqual(["2", "1"]);
		expect(shelves.every(shelf => shelf.getAttribute("aria-hidden") === "true")).toBe(true);
		expect(shelves.every(shelf => shelf.classList.contains("gui-liquid-glass"))).toBe(true);
		// Followers stay mounted for the FLIP, never as painted clipped cards.
		const cards = [...document.querySelectorAll<HTMLElement>(".sh-toast")];
		expect(cards.length).toBe(3);
		expect(cards.every(card => card.querySelector(".sh-toast-pane") !== null)).toBe(true);
	});

	test("a single toast paints no shelves (W456)", () => {
		mount();
		act(() => void pushActionToast({ message: "solo", dedupeKey: "shelf-solo" }));
		expect(stripDeck()).toBeNull();
		expect(document.querySelectorAll(".sh-toast-stack-shelf").length).toBe(0);
	});

	test("deck motion targets the positioning wrapper, the glass pane rides inside it", () => {
		// Same rule as the desktop deck: the .sh-toast box carries the
		// backdrop-filter, so FLIP/swipe/exit transforms must land on a
		// wrapper around the pane or the frost vanishes mid-motion.
		mount();
		act(() => {
			pushActionToast({ message: "a", dedupeKey: "glass-a" });
			pushActionToast({ message: "b", dedupeKey: "glass-b" });
		});
		for (const card of document.querySelectorAll<HTMLElement>(".sh-toast")) {
			expect(card.querySelector(".sh-toast-pane")).not.toBeNull();
		}
	});

	test("hovering the strip expands its deck", () => {
		mount();
		act(() => {
			pushActionToast({ message: "a", dedupeKey: "hover-deck-a" });
			pushActionToast({ message: "b", dedupeKey: "hover-deck-b" });
		});
		expect(stripDeck()).toBe("true");
		hover(document.querySelectorAll(".sh-toast")[0] as HTMLElement, true);
		expect(stripDeck()).toBeNull();
		hover(document.querySelectorAll(".sh-toast")[0] as HTMLElement, false);
		// The fold waits out the hover-intent window (a FLIP sliding a card
		// back under the pointer must not re-expand it); timers resume at once.
		expect(stripDeck()).toBeNull();
		advance(300);
		expect(stripDeck()).toBe("true");
	});

	test("a toast with a title shows the headline over the body", () => {
		mount();
		act(() => void pushActionToast({ title: "Saved", message: "All done" }));
		const card = toast("info");
		expect(card.textContent).toContain("Saved");
		expect(card.textContent).toContain("All done");
	});

	test("a newly arrived card animates in instead of popping into place", () => {
		recordAnimations();
		mount();
		act(() => void pushActionToast({ message: "arriving" }));
		// Transform-only arrival (desktop parity): opacity on the animated
		// box voids the pane's backdrop sampling for the whole entrance.
		expect(firstOpacityOn(toast("info"))).toBeUndefined();
	});

	test("dismissing a card plays its exit, and the follower takes the head slot at once", () => {
		mount();
		act(() => {
			pushActionToast({ message: "a", dedupeKey: "exit-a" });
			pushActionToast({ message: "b", dedupeKey: "exit-b" });
		});
		const cards = [...document.querySelectorAll<HTMLElement>(".sh-toast")];
		const [first, second] = cards;
		act(() => second!.querySelector<HTMLButtonElement>(".sh-toast-close")!.click());

		// The leaving card stays mounted through its exit…
		expect(second!.classList.contains("sh-toast--closing")).toBe(true);
		expect(document.querySelectorAll(".sh-toast")).toHaveLength(2);
		// …and the follower is already the head, not after the exit settles.
		expect(first?.dataset.stackIndex).toBe("0");

		advance(240);
		expect(document.querySelectorAll(".sh-toast")).toHaveLength(1);
		expect(document.querySelector(".sh-toast")).toBe(first);
	});

	test("the close button clears the notification itself, not only its card", () => {
		mount();
		act(() => void pushActionToast({ message: "delete me", dedupeKey: "close-delete" }));
		const id = getToasts()[0]!.id;
		expect(listNotificationHistory().some(entry => entry.id === id)).toBe(true);
		act(() => toast("info").querySelector<HTMLButtonElement>(".sh-toast-close")!.click());
		expect(listNotificationHistory().some(entry => entry.id === id)).toBe(false);
	});

	test("hovering the strip pauses every visible toast", () => {
		mount();
		act(() => void pushActionToast({ message: "a", dedupeKey: "a" }));
		act(() => void pushActionToast({ message: "b", dedupeKey: "b" }));
		hover(document.querySelectorAll(".sh-toast")[0] as HTMLElement, true);
		expect(getToasts().every(item => item.expiresAt === Number.POSITIVE_INFINITY)).toBe(true);
	});
});
