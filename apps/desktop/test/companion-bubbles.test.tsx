import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { CompanionActivity, CompanionSessionCard } from "@musepi/client-core/src/lib/companion";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { CompanionBubbles as CompanionBubblesComponent } from "../src/companion-bubbles";
import { defineGlobal } from "./define-global";

type ActivityListener = (payload: CompanionActivity) => void;

const roots: Root[] = [];
let CompanionBubbles: typeof CompanionBubblesComponent;
let ownsDomRegistration = false;

beforeAll(async () => {
	if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
	defineGlobal("document", { body: {}, head: {}, documentElement: {} } as unknown as Document);
	const wasRegistered = GlobalRegistrator.isRegistered;
	const hasRealDom = typeof document !== "undefined" && typeof document.addEventListener === "function";
	if (wasRegistered && !hasRealDom) await GlobalRegistrator.unregister();
	if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
	ownsDomRegistration = !wasRegistered || !hasRealDom;
	(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
	({ CompanionBubbles } = await import("../src/companion-bubbles"));
});

afterAll(async () => {
	if (ownsDomRegistration) await GlobalRegistrator.unregister();
	if (!GlobalRegistrator.isRegistered) await GlobalRegistrator.register();
	expect(GlobalRegistrator.isRegistered).toBe(true);
});

afterEach(() => {
	while (roots.length > 0) {
		const root = roots.pop();
		if (root) act(() => root.unmount());
	}
	document.body.innerHTML = "";
	delete (window as unknown as Record<string, unknown>).electronAPI;
});

/**
 * How many cards are still LIVE — i.e. not playing their exit.
 *
 * A dismissed card leaves the DOM for the length of its exit animation so
 * the motion can play, but it is gone as far as the user is concerned: it
 * is inert, and the stack no longer counts it. A test that asserted
 * "the list is gone from the DOM" would therefore fail for the right
 * reason (the exit exists) and the wrong one (it also checked the wrong
 * thing).
 */
function liveCardCount(): number {
	return document.querySelectorAll(".pet-bubble:not([data-exiting])").length;
}

/** True when nothing is live — the list is empty of anything the user can
 *  still act on, whether or not an exit is still playing. */
function listIsEmpty(): boolean {
	return liveCardCount() === 0;
}

function mountBubbles(): {
	push(payload: CompanionActivity): void;
	advance(): void;
	opens: string[];
	visibility: boolean[];
	modes: Array<{ mode: string; count: number }>;
	reads: string[];
	allReads: number[];
	approvals: Array<{ requestId: string; approved: boolean }>;
	asks: Array<{ requestId: string; answer: string | null }>;
} {
	const activityListeners: ActivityListener[] = [];
	const advanceListeners: Array<() => void> = [];
	const opens: string[] = [];
	const visibility: boolean[] = [];
	const modes: Array<{ mode: string; count: number }> = [];
	const reads: string[] = [];
	const allReads: number[] = [];
	const approvals: Array<{ requestId: string; approved: boolean }> = [];
	const asks: Array<{ requestId: string; answer: string | null }> = [];
	(window as unknown as Record<string, unknown>).electronAPI = {
		onPetActivity(callback: ActivityListener) {
			activityListeners.push(callback);
			return () => {};
		},
		onBubblesAdvance(callback: () => void) {
			advanceListeners.push(callback);
			return () => {};
		},
		petOpenSession(sessionId: string) {
			opens.push(sessionId);
			return Promise.resolve();
		},
		petMarkRead(sessionId: string) {
			reads.push(sessionId);
			return Promise.resolve();
		},
		petMarkAllRead() {
			allReads.push(1);
			return Promise.resolve();
		},
		petApprove(requestId: string, approved: boolean) {
			approvals.push({ requestId, approved });
			return Promise.resolve();
		},
		petAskAnswer(requestId: string, answer: string | null) {
			asks.push({ requestId, answer });
			return Promise.resolve();
		},
		setBubblesVisible(visible: boolean) {
			visibility.push(visible);
			return Promise.resolve();
		},
		setBubblesContentSize() {
			return Promise.resolve();
		},
		setBubblesHitbox() {
			return Promise.resolve();
		},
		bubblesSetMode(mode: string, count: number) {
			modes.push({ mode, count });
			return Promise.resolve();
		},
		requestPetState() {
			return Promise.resolve();
		},
	};
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push(root);
	act(() => root.render(createElement(CompanionBubbles)));
	return {
		push(payload) {
			act(() => {
				for (const listener of activityListeners) listener(payload);
			});
		},
		advance() {
			act(() => {
				for (const listener of advanceListeners) listener();
			});
		},
		opens,
		visibility,
		modes,
		reads,
		allReads,
		approvals,
		asks,
	};
}

const firstCard: CompanionSessionCard = {
	sessionId: "main-session",
	title: "Main session",
	phase: "done",
	statusText: "Completed",
};
const secondCard: CompanionSessionCard = {
	sessionId: "background-session",
	title: "Background session",
	phase: "working",
	statusText: "Working",
};

describe("desktop pet bubble state transitions", () => {
	test("an expanded card opens its session instead of collapsing the list", () => {
		const bridge = mountBubbles();
		bridge.push({ sessions: [firstCard, secondCard] });
		const stackedBody = document.querySelector<HTMLElement>(".pet-bubbles--stacked .pet-bubble__body");
		expect(stackedBody === null).toBe(false);
		act(() => stackedBody!.click());
		expect(document.querySelector(".pet-bubbles--expanded") === null).toBe(false);

		const expandedBody = document.querySelector<HTMLElement>(
			".pet-bubbles--expanded .pet-bubble--session .pet-bubble__body",
		);
		act(() => expandedBody!.click());

		expect(bridge.opens).toEqual(["main-session"]);
		expect(document.querySelector(".pet-bubbles--expanded") === null).toBe(false);
	});

	test("a bot session card wears the bot's face, name and tint; bot-less cards do not", () => {
		const bridge = mountBubbles();
		const botCard: CompanionSessionCard = {
			sessionId: "bot-session",
			activityKey: "turn-1",
			title: "整理这周的发布说明",
			phase: "working",
			statusText: "Working",
			bot: { id: "kimi", name: "Kimi", avatar: "punk:notes", color: "#4f7cff" },
		};
		bridge.push({ sessions: [botCard, secondCard] });
		const top = document.querySelector<HTMLElement>(".pet-bubbles--stacked > .pet-bubble--session")!;
		expect(top.querySelector(".pet-bubble__sender")?.getAttribute("data-bot-id")).toBe("kimi");
		expect(top.querySelector(".pet-bubble__sender-face .gui-agent-avatar") !== null).toBe(true);
		const name = top.querySelector<HTMLElement>(".pet-bubble__sender-name")!;
		expect(name.textContent).toBe("Kimi");
		expect(name.style.color === "#4f7cff" || name.style.color === "rgb(79, 124, 255)").toBe(true);

		// Expand: the workbench card (no bot) keeps its old shape, without a
		// sender row.
		act(() => top.querySelector<HTMLElement>(".pet-bubble__body")!.click());
		const cards = [...document.querySelectorAll<HTMLElement>(".pet-bubbles--expanded .pet-bubble--session")];
		const plain = cards.find(card => card.querySelector(".pet-bubble__title")?.textContent === "Background session");
		expect(plain !== undefined).toBe(true);
		expect(plain!.querySelector(".pet-bubble__sender") === null).toBe(true);
	});

	test("an event bubble and an approval bubble stamp the bot identity when carried", () => {
		const bridge = mountBubbles();
		const bot = { id: "kimi", name: "Kimi", color: "#4f7cff" };
		bridge.push({
			bubble: { kind: "question", text: "批准 bash？", requestId: "r-1", sessionId: "bot-session", bot },
		});
		const question = document.querySelector<HTMLElement>(".pet-bubbles--stacked > .pet-bubble--question")!;
		expect(question.querySelector(".pet-bubble__sender-name")?.textContent).toBe("Kimi");
		expect(question.querySelector(".pet-bubble__sender-face .gui-agent-avatar") !== null).toBe(true);
	});

	test("an approval request bubble stamps the bot identity when carried", () => {
		const bridge = mountBubbles();
		const bot = { id: "kimi", name: "Kimi", color: "#4f7cff" };
		bridge.push({ approval: { requestId: "a-1", tool: "bash", bot } });
		const approval = document.querySelector<HTMLElement>(".pet-bubbles--stacked > .pet-bubble--question")!;
		expect(approval.querySelector(".pet-bubble__sender")?.getAttribute("data-bot-id")).toBe("kimi");
		expect(approval.querySelector(".pet-bubble__sender-name")?.textContent).toBe("Kimi");
	});

	test("the pet-side toggle advances expanded, stacked and count in one place", () => {
		const bridge = mountBubbles();
		bridge.push({ sessions: [firstCard, secondCard] });
		expect(document.querySelector(".pet-bubbles--stacked") === null).toBe(false);

		bridge.advance();
		expect(listIsEmpty()).toBe(true);
		expect(bridge.visibility.at(-1)).toBe(false);

		bridge.advance();
		expect(document.querySelector(".pet-bubbles--stacked") === null).toBe(false);
		act(() => document.querySelector<HTMLElement>(".pet-bubbles--stacked .pet-bubble__body")!.click());
		expect(document.querySelector(".pet-bubbles--expanded") === null).toBe(false);

		bridge.advance();
		expect(document.querySelector(".pet-bubbles--stacked") === null).toBe(false);
	});

	test("a new activity takes priority once without repeated snapshots stealing it", () => {
		const bridge = mountBubbles();
		bridge.push({ sessions: [secondCard] });
		bridge.push({ sessions: [secondCard, firstCard] });
		const topTitle = () =>
			document.querySelector(".pet-bubbles--stacked > .pet-bubble .pet-bubble__title")?.textContent;
		expect(topTitle()).toBe("Main session");

		bridge.push({ sessions: [firstCard, secondCard] });
		expect(topTitle()).toBe("Main session");
		const failedSecond = { ...secondCard, phase: "error" as const, activityKey: "turn-2" };
		bridge.push({ sessions: [firstCard, failedSecond] });
		expect(topTitle()).toBe("Background session");
		bridge.push({ sessions: [failedSecond, firstCard] });
		expect(topTitle()).toBe("Background session");
	});

	test("count mode reopens only for a new activity revision", () => {
		const bridge = mountBubbles();
		const firstTurn = { ...firstCard, activityKey: "turn-1" };
		bridge.push({ sessions: [firstTurn] });
		bridge.advance();
		expect(listIsEmpty()).toBe(true);

		bridge.push({ sessions: [firstTurn] });
		expect(listIsEmpty()).toBe(true);
		bridge.push({ sessions: [{ ...firstTurn, activityKey: "turn-2" }] });
		expect(document.querySelector(".pet-bubbles--stacked") === null).toBe(false);
	});

	test("clear all suppresses the current activities without reads or approvals", () => {
		const bridge = mountBubbles();
		const firstTurn = { ...firstCard, activityKey: "turn-1" };
		const approval = { requestId: "request-1", tool: "bash" };
		bridge.push({ sessions: [firstTurn], approval });
		act(() => document.querySelector<HTMLElement>(".pet-bubbles--stacked > .pet-bubble")!.click());
		act(() => document.querySelector<HTMLElement>(".pet-bubbles__clear")!.click());
		expect(bridge.reads).toEqual([]);
		expect(bridge.allReads).toEqual([]);
		expect(bridge.approvals).toEqual([]);
		expect(listIsEmpty()).toBe(true);

		bridge.push({ sessions: [firstTurn], approval });
		expect(listIsEmpty()).toBe(true);
		bridge.push({
			sessions: [{ ...firstTurn, activityKey: "turn-2" }],
			approval: { requestId: "request-2", tool: "bash" },
		});
		// The new activity REPLACES the card that was fading out — same
		// session, newer turn — and the approval bubble joins it. The
		// approval is the NEWEST item, so it takes the top of the stack and
		// the session card sits below it; the stack says so.
		// The approval is the newest item, so it takes the top of the stack;
		// the session card and the approval that was cleared sit below it.
		expect(document.querySelector(".pet-bubbles--stacked > .pet-bubble--question") === null).toBe(false);
		expect(document.querySelector(".pet-bubble__more")?.textContent).toContain("2");
		// Clicking the top card with more cards below expands the stack
		// rather than acting on the card that was clicked.
		const clickTarget = document.querySelector<HTMLElement>(
			".pet-bubbles--stacked > .pet-bubble:not([data-exiting])",
		);
		expect(clickTarget === null).toBe(false);
		act(() => clickTarget!.click());
		expect(document.querySelectorAll(".pet-bubbles--expanded .pet-bubble").length).toBe(3);
		expect(bridge.reads).toEqual([]);
		expect(bridge.allReads).toEqual([]);
		expect(bridge.approvals).toEqual([]);
	});

	test("clear all keeps the native window visible until exiting cards unmount", async () => {
		const bridge = mountBubbles();
		const firstTurn = { ...firstCard, activityKey: "turn-1" };
		const approval = { requestId: "request-exit-1", tool: "bash" };
		bridge.push({ sessions: [firstTurn], approval });
		act(() => document.querySelector<HTMLElement>(".pet-bubbles--stacked > .pet-bubble")!.click());
		act(() => document.querySelector<HTMLElement>(".pet-bubbles__clear")!.click());

		// Pet badge count drops immediately, while the bubbles window stays
		// visible for the exit animation so background throttling cannot stall
		// the BUBBLE_EXIT_MS cleanup timer before the DOM clears.
		expect(bridge.modes.at(-1)).toEqual({ mode: "stacked", count: 0 });
		expect(bridge.visibility.at(-1)).toBe(true);
		expect(document.querySelector(".pet-bubbles") === null).toBe(false);

		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 260));
		});

		expect(document.querySelector(".pet-bubbles") === null).toBe(true);
		expect(bridge.visibility.at(-1)).toBe(false);
	});

	test("confirming a finished card marks its session read in the main window", () => {
		const bridge = mountBubbles();
		bridge.push({ sessions: [firstCard] });
		act(() => document.querySelector<HTMLElement>(".pet-bubble--session .pet-bubble__action--primary")!.click());
		expect(bridge.reads).toEqual(["main-session"]);
		expect(listIsEmpty()).toBe(true);
	});

	test("dismissing one card remembers only its current activity and keeps it unread", () => {
		const bridge = mountBubbles();
		const firstTurn = { ...firstCard, activityKey: "turn-1" };
		bridge.push({ sessions: [firstTurn] });
		act(() => document.querySelector<HTMLElement>(".pet-bubble--session .pet-bubble__dismiss")!.click());
		expect(bridge.reads).toEqual([]);
		expect(listIsEmpty()).toBe(true);

		bridge.push({ sessions: [firstTurn] });
		expect(listIsEmpty()).toBe(true);
		bridge.push({ sessions: [{ ...firstTurn, activityKey: "turn-2" }] });
		expect(document.querySelector(".pet-bubbles--stacked") === null).toBe(false);
		expect(bridge.reads).toEqual([]);
	});

	test("a select ask answers from its option and dismissAsk clears the card", () => {
		const bridge = mountBubbles();
		bridge.push({
			ask: {
				requestId: "ask-1",
				title: "Pick a path",
				sessionId: "main-session",
				mode: "select",
				options: ["Keep", "Rewrite"],
			},
		});
		const option = [...document.querySelectorAll<HTMLButtonElement>(".pet-bubble__ask-option")].find(
			button => button.textContent === "Rewrite",
		);
		expect(option === undefined).toBe(false);
		act(() => option!.click());
		expect(bridge.asks).toEqual([{ requestId: "ask-1", answer: "Rewrite" }]);
		expect(bridge.approvals).toEqual([]);

		bridge.push({
			ask: {
				requestId: "ask-2",
				title: "Need a note",
				mode: "input",
			},
		});
		expect(document.querySelector(".pet-bubble") === null).toBe(false);
		bridge.push({ dismissAsk: "ask-2" });
		expect(listIsEmpty()).toBe(true);
	});

	test("accent and motion pushes land on the bubbles document", () => {
		const bridge = mountBubbles();
		bridge.push({ accent: "oklch(0.7 0.1 40)", motion: "off" });
		expect(document.documentElement.style.getPropertyValue("--accent")).toBe("oklch(0.7 0.1 40)");
		expect(document.documentElement.classList.contains("gui-motion-off")).toBe(true);
	});

	test("applies only a readable package bubble palette", () => {
		const bridge = mountBubbles();
		const pet = {
			kind: "petdex" as const,
			pkg: {
				id: "atlas-pet",
				displayName: "Atlas pet",
				spritesheet: "data:image/png;base64,AA==",
				width: 64,
				height: 64,
				importedAt: 1,
				theme: { bubble: { background: "#5F6B62", foreground: "#FFFFFF", border: "#87928A" } },
			},
		};
		bridge.push({ pet, sessions: [firstCard] });
		const stack = document.querySelector<HTMLElement>(".pet-bubbles--stacked")!;
		expect(stack.style.getPropertyValue("--pet-package-bubble-bg")).toBe("#5F6B62");
		expect(stack.style.getPropertyValue("--pet-package-bubble-border")).toBe("#87928A");
		expect(stack.style.getPropertyValue("--color-text")).toBe("#FFFFFF");

		bridge.push({
			pet: {
				...pet,
				pkg: {
					...pet.pkg,
					theme: { bubble: { background: "#FFFFFF", foreground: "#FFFF00", border: "#87928A" } },
				},
			},
		});
		expect(stack.style.getPropertyValue("--pet-package-bubble-bg")).toBe("");
		expect(stack.style.getPropertyValue("--pet-package-bubble-border")).toBe("");
		expect(stack.style.getPropertyValue("--color-text")).toBe("");
	});

	test("theme push clears stale inline plugin theme variables", () => {
		const bridge = mountBubbles();
		const doc = document.documentElement;
		doc.dataset.uiTheme = "plugin";
		doc.dataset.uiThemeId = "light-paper";
		doc.classList.add("gui-glass-adaptive");
		doc.style.setProperty("--fg", "oklch(0.26 0.03 60)");
		doc.style.setProperty("--color-text", "oklch(0.26 0.03 60)");
		doc.style.setProperty("--glass-bg-strong", "oklch(1 0 0 / 72%)");

		bridge.push({ theme: "dark" });

		expect(doc.dataset.theme).toBe("dark");
		expect(doc.dataset.colorScheme).toBe("dark");
		expect(doc.style.colorScheme).toBe("dark");
		expect(doc.dataset.uiTheme).toBeUndefined();
		expect(doc.dataset.uiThemeId).toBeUndefined();
		expect(doc.classList.contains("gui-glass-adaptive")).toBe(false);
		expect(doc.style.getPropertyValue("--fg")).toBe("");
		expect(doc.style.getPropertyValue("--color-text")).toBe("");
		expect(doc.style.getPropertyValue("--glass-bg-strong")).toBe("");
	});
});
