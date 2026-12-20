/**
 * Transcript reading preferences: the three-tier grouped policy, live
 * running-turn grouping as default, deferred collapse, folded replies, and the
 * three settings rows that persist the choice.
 */
import "./happy-dom-shim"; // MUST be first: installs the DOM globals.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Transcript, t } from "@musepi/client-core";
import {
	presentationPolicyFor,
	transcriptPresentationPolicy,
} from "@musepi/client-core/src/components/transcript/presentation-policy";
import {
	buildRoundFolds,
	foldDefaultOpen,
	foldSpan,
	isInsideFold,
} from "@musepi/client-core/src/components/transcript/round-collapse";
import {
	COLLAPSE_TIMING_KEY,
	FOLDED_REPLIES_KEY,
	readTranscriptPrefs,
	setCollapseTiming,
	setFoldedReplies,
	setTranscriptView,
	TRANSCRIPT_PREFS_CHANGED_EVENT,
	TRANSCRIPT_VIEW_KEY,
} from "@musepi/client-core/src/components/transcript/transcript-prefs";
import {
	createTurnDeriveCache,
	deriveTurns,
	deriveTurnsUncached,
} from "@musepi/client-core/src/components/transcript/turn-derive";
import { TranscriptReadingSection } from "@musepi/client-ui-settings-form/src/client/chat";
import type { SessionEntry } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

// ── Fixtures ─────────────────────────────────────────────────────────────

const base = { parentId: null, timestamp: "0" };
let seq = 0;

function withId(overrides: object): SessionEntry {
	return { ...base, id: `p${++seq}`, ...overrides } as unknown as SessionEntry;
}

const userMsg = (text = "hi"): SessionEntry =>
	withId({ type: "message", message: { role: "user", content: text, timestamp: 1 } });

const assistantText = (text = "ok"): SessionEntry =>
	withId({ type: "message", message: { role: "assistant", content: [{ type: "text", text }], timestamp: 1 } });

const assistantToolCall = (id: string): SessionEntry =>
	withId({
		type: "message",
		message: { role: "assistant", content: [{ type: "toolCall", id, name: "read", arguments: {} }], timestamp: 1 },
	});

const toolResult = (toolCallId: string): SessionEntry =>
	withId({
		type: "message",
		message: {
			role: "toolResult",
			toolCallId,
			toolName: "read",
			content: [{ type: "text", text: "out" }],
			isError: false,
			timestamp: 1,
		},
	});

/** One round with two tool steps and an intermediate reply before the final
 *  answer — the shape `foldedReplies` decides about. */
function twoStepRound(): SessionEntry[] {
	return [
		userMsg("do the thing"),
		assistantToolCall("c1"),
		toolResult("c1"),
		assistantText("intermediate finding"),
		assistantToolCall("c2"),
		toolResult("c2"),
		assistantText("final answer"),
	];
}

// ── Policy ───────────────────────────────────────────────────────────────

describe("transcript presentation policy", () => {
	it("maps the three modes to their capabilities", () => {
		expect(presentationPolicyFor("compact")).toMatchObject({
			mode: "compact",
			foldCompletedTurns: true,
			stepGrouping: "collapsed",
			deferTrailingFold: false,
			liveProcessDetail: false,
			settledReasoningPreview: false,
		});
		expect(presentationPolicyFor("standard")).toMatchObject({
			mode: "standard",
			foldCompletedTurns: true,
			stepGrouping: "collapsed",
			deferTrailingFold: false,
			liveProcessDetail: true,
			settledReasoningPreview: true,
		});
		expect(presentationPolicyFor("detailed")).toMatchObject({
			mode: "detailed",
			foldCompletedTurns: true,
			stepGrouping: "history",
			deferTrailingFold: false,
			liveProcessDetail: true,
			settledReasoningPreview: true,
		});
		// Every mode defers the trailing round under next-input — the timing
		// is independent of the grouping choice.
		for (const mode of ["compact", "standard", "detailed"] as const) {
			expect(presentationPolicyFor(mode, "next-input").deferTrailingFold).toBe(true);
			expect(presentationPolicyFor(mode, "completion").deferTrailingFold).toBe(false);
		}
	});

	it("defaults to standard live grouping with immediate completion folding", () => {
		const policy = presentationPolicyFor("standard");
		expect(policy.collapseTiming).toBe("completion");
		expect(policy.foldedReplies).toBe("final");
		expect(policy.deferTrailingFold).toBe(false);
		expect(presentationPolicyFor("standard", "completion", "final")).toBe(policy);
		expect(presentationPolicyFor("standard", "completion")).toBe(policy);
	});

	it("returns a stable object per choice and keeps all twelve distinct", () => {
		const policies = new Set<object>();
		for (const mode of ["compact", "standard", "detailed"] as const) {
			for (const timing of ["completion", "next-input"] as const) {
				for (const replies of ["all", "final"] as const) {
					const policy = presentationPolicyFor(mode, timing, replies);
					expect(presentationPolicyFor(mode, timing, replies)).toBe(policy);
					policies.add(policy);
				}
			}
			expect(presentationPolicyFor(mode, "next-input")).not.toBe(presentationPolicyFor(mode, "completion"));
			expect(presentationPolicyFor(mode, "completion", "all")).not.toBe(
				presentationPolicyFor(mode, "completion", "final"),
			);
		}
		expect(policies.size).toBe(12);
	});

	it("derives the live policy from the stored preferences", () => {
		setTranscriptView("detailed");
		setCollapseTiming("next-input");
		setFoldedReplies("all");
		expect(transcriptPresentationPolicy()).toBe(presentationPolicyFor("detailed", "next-input", "all"));
	});
});

// ── Default live grouping ────────────────────────────────────────────────

describe("default reading groups every round including the running turn", () => {
	it("groups both finished and running rounds under standard", () => {
		const entries = twoStepRound();
		const folds = buildRoundFolds(entries, false);
		expect(folds).toHaveLength(1);
		expect(buildRoundFolds(entries, false)).toEqual(
			buildRoundFolds(entries, false, presentationPolicyFor("standard", "completion", "final")),
		);
		// Running rounds group by default too (standard sets stepGrouping: "collapsed").
		expect(buildRoundFolds(entries, true)).toHaveLength(1);
		// Detailed still keeps the running round ungrouped.
		expect(buildRoundFolds(entries, true, presentationPolicyFor("detailed"))).toHaveLength(0);
		// The finished round folds closed: no deferral, global default decides.
		const fold = folds[0]!;
		expect(fold.deferred).toBe(false);
		expect(foldDefaultOpen(fold, { working: false, lastEntryIdx: entries.length - 1, defaultExpanded: false })).toBe(
			false,
		);
	});

	it("keeps only the final reply visible by default", () => {
		const folds = buildRoundFolds(twoStepRound(), false);
		const fold = folds[0]!;
		expect(fold.finalIdx).toBe(6);
		expect(fold.replies).toEqual([]);
		// Intermediate reply and process rows fold; the final answer does not.
		expect(isInsideFold(folds, 3)).toBe(true);
		expect(isInsideFold(folds, 1)).toBe(true);
		expect(isInsideFold(folds, 6)).toBe(false);
	});

	it("compact and standard group the running round, detailed keeps it open", () => {
		const entries = twoStepRound();
		expect(buildRoundFolds(entries, true, presentationPolicyFor("compact"))).toHaveLength(1);
		expect(buildRoundFolds(entries, true, presentationPolicyFor("standard"))).toHaveLength(1);
		expect(buildRoundFolds(entries, true, presentationPolicyFor("detailed"))).toHaveLength(0);
	});
});

// ── Collapse timing ──────────────────────────────────────────────────────

describe("collapseTiming=next-input defers the latest completed round", () => {
	it("keeps the finished last round expanded until a later user message exists", () => {
		const deferred = presentationPolicyFor("detailed", "next-input");
		expect(buildRoundFolds(twoStepRound(), false, deferred)).toHaveLength(0);
		expect(buildRoundFolds(twoStepRound(), true, deferred)).toHaveLength(0);
	});

	it("folds the earlier round once the next user message turns it into history", () => {
		const deferred = presentationPolicyFor("detailed", "next-input");
		const entries = [...twoStepRound(), userMsg("next question"), assistantText("next answer")];
		const folds = buildRoundFolds(entries, true, deferred);
		expect(folds).toHaveLength(1);
		expect(folds[0]!.startIdx).toBe(0);
		expect(folds[0]!.endIdx).toBe(6);
		// The new trailing round is still flat.
		expect(folds.some(fold => fold.startIdx === 7)).toBe(false);
	});

	it("completion folds the same round immediately", () => {
		const immediate = presentationPolicyFor("detailed", "completion");
		const entries = [...twoStepRound(), userMsg("next question"), assistantText("next answer")];
		const folds = buildRoundFolds(entries, false, immediate);
		expect(folds).toHaveLength(1);
		expect(folds[0]!.startIdx).toBe(0);
	});
});

// ── Grouping modes + next-input (running round stays open) ───────────────

describe("grouping modes defer the trailing fold instead of hiding it", () => {
	it.each(["compact", "standard"] as const)(
		"%s keeps a running group open and defers the finished one (builder)",
		mode => {
			const entries = twoStepRound();
			const lastEntryIdx = entries.length - 1;
			const deferred = presentationPolicyFor(mode, "next-input");
			expect(deferred.deferTrailingFold).toBe(true);
			expect(deferred.stepGrouping).toBe("collapsed");

			// Running: the header groups the in-flight round but must not hide
			// its process (dsh turnClosed === false → always open).
			const running = buildRoundFolds(entries, true, deferred);
			expect(running).toHaveLength(1);
			expect(running[0]!.deferred).toBe(false);
			expect(foldDefaultOpen(running[0]!, { working: true, lastEntryIdx, defaultExpanded: false })).toBe(true);

			// Finished: the round stays open until the next prompt.
			const idle = buildRoundFolds(entries, false, deferred);
			expect(idle).toHaveLength(1);
			expect(idle[0]!.deferred).toBe(true);
			expect(foldDefaultOpen(idle[0]!, { working: false, lastEntryIdx, defaultExpanded: false })).toBe(true);

			// Next prompt: the earlier round is history and closes under the
			// global default; the new trailing round has no work to fold.
			const history = [...entries, userMsg("next question"), assistantText("next answer")];
			const folds = buildRoundFolds(history, false, deferred);
			expect(folds).toHaveLength(1);
			expect(folds[0]!.deferred).toBe(false);
			expect(
				foldDefaultOpen(folds[0]!, {
					working: false,
					lastEntryIdx: history.length - 1,
					defaultExpanded: false,
				}),
			).toBe(false);

			// completion closes the finished trailing round immediately.
			const completed = buildRoundFolds(entries, false, presentationPolicyFor(mode, "completion"))[0]!;
			expect(completed.deferred).toBe(false);
			expect(foldDefaultOpen(completed, { working: false, lastEntryIdx, defaultExpanded: false })).toBe(false);
		},
	);

	it.each(["compact", "standard"] as const)("%s materializes the deferred fold in deriveTurns", mode => {
		const entries = twoStepRound();
		const cache = createTurnDeriveCache();
		const deferred = presentationPolicyFor(mode, "next-input");
		const idle = deriveTurns(entries, false, cache, deferred);
		expect(idle.folds).toHaveLength(1);
		expect(idle.folds[0]!.deferred).toBe(true);
		expect(idle.folds).toEqual(deriveTurnsUncached(entries, false, deferred).folds);

		const running = deriveTurns(entries, true, cache, deferred);
		expect(running.folds).toHaveLength(1);
		expect(running.folds[0]!.deferred).toBe(false);

		const completed = deriveTurns(entries, false, cache, presentationPolicyFor(mode, "completion"));
		expect(completed.folds[0]!.deferred).toBe(false);
	});

	it("opens only the running group, not earlier history", () => {
		const entries = [
			...twoStepRound(),
			userMsg("next question"),
			assistantToolCall("c3"),
			toolResult("c3"),
			assistantText("next answer"),
		];
		const folds = buildRoundFolds(entries, true, presentationPolicyFor("compact", "completion"));
		expect(folds).toHaveLength(2);
		const options = { working: true, lastEntryIdx: entries.length - 1, defaultExpanded: false };
		expect(foldDefaultOpen(folds[0]!, options)).toBe(false);
		expect(foldDefaultOpen(folds[1]!, options)).toBe(true);
	});

	it("detailed next-input still leaves the trailing round flat", () => {
		expect(buildRoundFolds(twoStepRound(), false, presentationPolicyFor("detailed", "next-input"))).toHaveLength(0);
		expect(
			deriveTurns(twoStepRound(), false, createTurnDeriveCache(), presentationPolicyFor("detailed", "next-input"))
				.folds,
		).toHaveLength(0);
	});

	it.each(["compact", "standard"] as const)("%s clears deferred in deriveTurns once the next prompt arrives", mode => {
		const entries = [...twoStepRound(), userMsg("next question"), assistantText("next answer")];
		const folds = deriveTurns(
			entries,
			false,
			createTurnDeriveCache(),
			presentationPolicyFor(mode, "next-input"),
		).folds;
		expect(folds).toHaveLength(1);
		expect(folds[0]!.deferred).toBe(false);
	});
});

// ── Transcript: reader choices survive default changes ───────────────────

describe("transcript fold choices survive dynamic defaults", () => {
	let root: Root | null = null;
	let host: HTMLDivElement | null = null;

	beforeEach(() => {
		localStorage.clear();
		setTranscriptView("compact");
		setCollapseTiming("completion");
		setFoldedReplies("final");
	});

	afterEach(() => {
		if (root) act(() => root?.unmount());
		root = null;
		host?.remove();
		host = null;
		localStorage.clear();
	});

	function mountFold(foldEntries: SessionEntry[], working: boolean, sessionKey: string): HTMLDivElement {
		const el = document.createElement("div");
		document.body.appendChild(el);
		root = createRoot(el);
		act(() => {
			root?.render(
				<Transcript
					entries={foldEntries}
					stream={null}
					streamDone
					activeTools={new Map()}
					working={working}
					defaultRoundFoldExpanded={false}
					sessionKey={sessionKey}
				/>,
			);
		});
		host = el;
		return el;
	}

	function rerenderFold(foldEntries: SessionEntry[], working: boolean, sessionKey: string): void {
		act(() => {
			root?.render(
				<Transcript
					entries={foldEntries}
					stream={null}
					streamDone
					activeTools={new Map()}
					working={working}
					defaultRoundFoldExpanded={false}
					sessionKey={sessionKey}
				/>,
			);
		});
	}

	function foldHeader(el: HTMLElement): HTMLButtonElement {
		const header = el.querySelector<HTMLButtonElement>("button.tr-round-fold");
		if (!header) throw new Error("no fold header rendered");
		return header;
	}

	function storedStates(sessionKey: string): Record<string, boolean> {
		const raw = localStorage.getItem(`musepi-transcript-folds:${sessionKey}`);
		return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
	}

	it("keeps a reader's closed fold across running → completed", () => {
		const entries = twoStepRound();
		const ownerId = entries[0]!.id!;
		const el = mountFold(entries, true, "prefs-fold-running");
		// A grouped running round opens by default; the reader closes it.
		expect(foldHeader(el).getAttribute("aria-expanded")).toBe("true");
		act(() => foldHeader(el).click());
		expect(foldHeader(el).getAttribute("aria-expanded")).toBe("false");
		expect(storedStates("prefs-fold-running")).toEqual({ [ownerId]: false });

		// The same round completes: its default becomes closed, but the stored
		// choice is absolute, so it must not invert to open.
		rerenderFold(entries, false, "prefs-fold-running");
		expect(foldHeader(el).getAttribute("aria-expanded")).toBe("false");
	});

	it("keeps a reader's closed fold across deferred → history", () => {
		setCollapseTiming("next-input");
		const round = twoStepRound();
		const ownerId = round[0]!.id!;
		const el = mountFold(round, false, "prefs-fold-deferred");
		// The deferred completion opens by default; the reader closes it.
		expect(foldHeader(el).getAttribute("aria-expanded")).toBe("true");
		act(() => foldHeader(el).click());
		expect(foldHeader(el).getAttribute("aria-expanded")).toBe("false");
		expect(storedStates("prefs-fold-deferred")).toEqual({ [ownerId]: false });

		// The next prompt turns the round into history (default closed): the
		// reader's closed choice must stay closed.
		const history = [...round, userMsg("next question"), assistantText("next answer")];
		rerenderFold(history, false, "prefs-fold-deferred");
		expect(foldHeader(el).getAttribute("aria-expanded")).toBe("false");
	});

	it("keeps a reader's opened fold when the default collapses again", () => {
		setCollapseTiming("next-input");
		const round = twoStepRound();
		const el = mountFold(round, false, "prefs-fold-opened");
		// Reader opens nothing (already open), closes then re-opens: two toggles.
		act(() => foldHeader(el).click());
		act(() => foldHeader(el).click());
		expect(foldHeader(el).getAttribute("aria-expanded")).toBe("true");

		const history = [...round, userMsg("next question"), assistantText("next answer")];
		rerenderFold(history, false, "prefs-fold-opened");
		expect(foldHeader(el).getAttribute("aria-expanded")).toBe("true");
	});
});

// ── Folded replies ───────────────────────────────────────────────────────

describe("foldedReplies", () => {
	it("keeps every assistant reply visible when set to all", () => {
		const entries = twoStepRound();
		const folds = buildRoundFolds(entries, false, presentationPolicyFor("detailed", "completion", "all"));
		const fold = folds[0]!;
		expect(fold.replies).toEqual([3]);
		expect(isInsideFold(folds, 3)).toBe(false);
		// Process rows still fold, and the final answer is still visible.
		expect(isInsideFold(folds, 1)).toBe(true);
		expect(isInsideFold(folds, 2)).toBe(true);
		expect(isInsideFold(folds, 4)).toBe(true);
		expect(isInsideFold(folds, 5)).toBe(true);
		expect(isInsideFold(folds, 6)).toBe(false);
	});

	it("exposes the kept reply in the relative span", () => {
		const span = foldSpan(twoStepRound(), 0, null, 6, "all");
		expect(span?.repliesRel).toEqual([3]);
		expect(foldSpan(twoStepRound(), 0, null, 6, "final")?.repliesRel).toEqual([]);
	});

	it("rebuilds folds when the reply preference changes under a warm cache", () => {
		const entries = twoStepRound();
		const cache = createTurnDeriveCache();
		const kept = deriveTurns(entries, false, cache, presentationPolicyFor("detailed", "completion", "final"));
		const all = deriveTurns(entries, false, cache, presentationPolicyFor("detailed", "completion", "all"));
		expect(kept.folds[0]!.replies).toEqual([]);
		expect(all.folds[0]!.replies).toEqual([3]);
	});
});

// ── Persisted preferences + settings rows ───────────────────────────────

describe("transcript preferences", () => {
	beforeEach(() => {
		localStorage.clear();
	});

	it("falls back to the defaults for missing, removed, or unknown stored values", () => {
		expect(readTranscriptPrefs()).toEqual({
			transcriptView: "standard",
			collapseTiming: "completion",
			foldedReplies: "final",
		});
		localStorage.setItem(TRANSCRIPT_VIEW_KEY, "verbose");
		localStorage.setItem(COLLAPSE_TIMING_KEY, "later");
		localStorage.setItem(FOLDED_REPLIES_KEY, "some");
		expect(readTranscriptPrefs()).toEqual({
			transcriptView: "standard",
			collapseTiming: "completion",
			foldedReplies: "final",
		});
		localStorage.setItem(TRANSCRIPT_VIEW_KEY, "normal");
		expect(readTranscriptPrefs().transcriptView).toBe("standard");
	});

	it("persists each preference and notifies same-document readers", () => {
		let events = 0;
		const listener = (): void => {
			events++;
		};
		window.addEventListener(TRANSCRIPT_PREFS_CHANGED_EVENT, listener);
		setTranscriptView("compact");
		setCollapseTiming("next-input");
		setFoldedReplies("all");
		window.removeEventListener(TRANSCRIPT_PREFS_CHANGED_EVENT, listener);
		expect(readTranscriptPrefs()).toEqual({
			transcriptView: "compact",
			collapseTiming: "next-input",
			foldedReplies: "all",
		});
		expect(events).toBe(3);
	});

	it("keeps the chosen value when storage rejects writes", () => {
		// happy-dom's WebIDL storage cannot be patched per method, so swap the
		// global for a stub that accepts reads but refuses writes.
		const realStorage = globalThis.localStorage;
		const stored = new Map<string, string>();
		const stub = {
			getItem: (key: string): string | null => stored.get(key) ?? null,
			setItem: (): void => {
				throw new Error("blocked");
			},
			removeItem: (): void => {},
			clear: (): void => {
				stored.clear();
			},
		} as unknown as Storage;
		Object.defineProperty(globalThis, "localStorage", { configurable: true, value: stub });
		try {
			setTranscriptView("compact");
			setCollapseTiming("next-input");
			// The mirror carries the choice even though nothing was stored.
			expect(readTranscriptPrefs()).toMatchObject({ transcriptView: "compact", collapseTiming: "next-input" });
			expect(stored.size).toBe(0);
		} finally {
			Object.defineProperty(globalThis, "localStorage", { configurable: true, value: realStorage });
			// A successful write re-syncs the mirror and clears the unsynced mark.
			setTranscriptView("detailed");
			setCollapseTiming("completion");
		}
	});
});

describe("settings 会话 rows", () => {
	let root: Root | null = null;
	let host: HTMLDivElement | null = null;

	beforeEach(() => {
		localStorage.clear();
	});

	afterEach(() => {
		if (root) act(() => root?.unmount());
		root = null;
		host?.remove();
		host = null;
		localStorage.clear();
	});

	function mount(): HTMLDivElement {
		const el = document.createElement("div");
		document.body.appendChild(el);
		root = createRoot(el);
		act(() => {
			root?.render(<TranscriptReadingSection />);
		});
		host = el;
		return el;
	}

	function buttonByText(scope: HTMLElement, label: string): HTMLButtonElement {
		const button = [...scope.querySelectorAll("button")].find(b => b.textContent?.trim() === label);
		if (!button) throw new Error(`no button labelled "${label}"`);
		return button;
	}

	it("renders the three rows with the stored choice", () => {
		localStorage.setItem(TRANSCRIPT_VIEW_KEY, "compact");
		const scope = mount();
		expect(scope.querySelector(".gui-select-trigger")?.textContent).toBe(t("general.transcriptViewCompact"));
		expect(scope.textContent).toContain(t("general.collapseTiming"));
		expect(scope.textContent).toContain(t("general.foldedReplies"));
		expect(scope.textContent).not.toContain("general.");
	});

	it("persists a collapsed timing and reply choice from the rows", () => {
		const scope = mount();
		act(() => buttonByText(scope, t("general.collapseTimingNextInput")).click());
		expect(localStorage.getItem(COLLAPSE_TIMING_KEY)).toBe("next-input");
		act(() => buttonByText(scope, t("general.foldedRepliesAll")).click());
		expect(localStorage.getItem(FOLDED_REPLIES_KEY)).toBe("all");
	});

	it("persists the work-details level from the dropdown", () => {
		const scope = mount();
		const trigger = scope.querySelector<HTMLElement>(".gui-select-trigger");
		if (!trigger) throw new Error("no work-details trigger");
		act(() => trigger.click());
		const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
			node => node.textContent?.trim() === t("general.transcriptViewDetailed"),
		);
		if (!option) throw new Error("no detailed option");
		act(() => option.click());
		expect(localStorage.getItem(TRANSCRIPT_VIEW_KEY)).toBe("detailed");
	});
});
