import { describe, expect, test } from "bun:test";
import type { SessionEntry } from "@musepi/pi-wire";
import { presentationPolicyFor } from "./presentation-policy";
import {
	createTurnDeriveCache,
	deriveTurns,
	deriveTurnsUncached,
	MAX_SESSION_DERIVE_CACHES,
	resetSessionDeriveCaches,
	sessionDeriveCache,
} from "./turn-derive";

/** Minimal EntryBase fields shared by every SessionEntry. */
const base = { parentId: null, timestamp: "0" };

let seq = 0;
function withId(overrides: object): SessionEntry {
	return { ...base, id: `e${++seq}`, ...overrides } as unknown as SessionEntry;
}

const userMsg = (text = "hi"): SessionEntry =>
	withId({ type: "message", message: { role: "user", content: text, timestamp: 1 } });

const assistantText = (text = "ok"): SessionEntry =>
	withId({ type: "message", message: { role: "assistant", content: [{ type: "text", text }], timestamp: 1 } });

const assistantToolCall = (id: string, name = "read"): SessionEntry =>
	withId({
		type: "message",
		message: { role: "assistant", content: [{ type: "toolCall", id, name, arguments: {} }], timestamp: 1 },
	});

const toolResult = (toolCallId: string, toolName = "read"): SessionEntry =>
	withId({
		type: "message",
		message: {
			role: "toolResult",
			toolCallId,
			toolName,
			content: [{ type: "text", text: "out" }],
			isError: false,
			timestamp: 1,
		},
	});

const bashExecution = (): SessionEntry =>
	withId({ type: "message", message: { role: "bashExecution", content: "ls", timestamp: 1 } });

const custom = (customType: string): SessionEntry =>
	withId({ type: "custom_message", customType, content: "x", display: true });

const advisor = (): SessionEntry =>
	withId({ type: "custom_message", customType: "advisor", content: "hint", display: true });

const modelChange = (model: string): SessionEntry => withId({ type: "model_change", model });

/** One completed round: user → tool work → reply. */
function round(): SessionEntry[] {
	return [userMsg(), assistantToolCall(`c${++seq}`), toolResult(`c${seq}`), assistantText("done")];
}

function expectParity(entries: readonly SessionEntry[], working: boolean): void {
	const cached = deriveTurns(entries, working, createTurnDeriveCache());
	const uncached = deriveTurnsUncached(entries, working);
	expect(cached.folds).toEqual(uncached.folds);
	expect(cached.units).toEqual(uncached.units);
}

describe("deriveTurns parity with uncached builders", () => {
	test("empty transcript", () => {
		expectParity([], false);
		expectParity([], true);
	});

	test("single text-only round (no fold)", () => {
		expectParity([userMsg(), assistantText("hi")], false);
	});

	test("single tool round, idle and working", () => {
		const entries = [...round()];
		expectParity(entries, false);
		expectParity(entries, true);
	});

	test("multi-round session with mixed shapes", () => {
		const entries: SessionEntry[] = [
			modelChange("acme/fast"),
			userMsg("q1"),
			assistantText("a1"),
			...round(),
			// advisor-started turn (isTurnStart includes advisors)
			advisor(),
			assistantToolCall(`c${++seq}`),
			bashExecution(),
			toolResult(`c${seq}`, "bash"),
			assistantText("advisor reply"),
			modelChange("acme/slow"),
			userMsg("q2"),
			custom("hook:lint"),
			assistantText("final"),
		];
		expectParity(entries, false);
		expectParity(entries, true);
		expectParity(entries, false);
	});

	test("pre-compaction entries + trailing compaction row", () => {
		const compaction = withId({ type: "compaction", content: "x" });
		expectParity([...round(), compaction, ...round()], false);
	});
});

describe("deriveTurns incremental caching", () => {
	test("identical inputs return the same result by reference", () => {
		const cache = createTurnDeriveCache();
		const entries = [...round(), ...round()];
		const a = deriveTurns(entries, false, cache);
		const b = deriveTurns(entries, false, cache);
		expect(a).toBe(b);
	});

	test("streaming append reuses completed-round spans (absolute shifts correct)", () => {
		const cache = createTurnDeriveCache();
		const first = round();
		const r1 = deriveTurns(first, false, cache);
		// Stream a second round in: the first round's fold must be reused
		// internally AND come out with identical absolute indexes.
		const second = [...first, ...round()];
		const r2 = deriveTurns(second, false, cache);
		expect(r2.folds.slice(0, r1.folds.length)).toEqual(r1.folds);
		expect(deriveTurnsUncached(second, false).folds).toEqual(r2.folds);
	});

	test("history prepend hits the same span cache (indexes shift, content stable)", () => {
		const cache = createTurnDeriveCache();
		const tail = [...round(), ...round()];
		deriveTurns(tail, false, cache);
		// Page in an older round ABOVE: every existing round shifts by +4
		// but its content (and span key) is unchanged.
		const prepended = [...round(), ...tail];
		const r = deriveTurns(prepended, false, cache);
		expect(r.folds).toEqual(deriveTurnsUncached(prepended, false).folds);
		expect(r.units).toEqual(deriveTurnsUncached(prepended, false).units);
	});

	test("working flag keeps the live fold under standard and flips it under detailed", () => {
		const cache = createTurnDeriveCache();
		const entries = [...round(), userMsg(), assistantToolCall(`c${++seq}`), toolResult(`c${seq}`)];
		const idle = deriveTurns(entries, false, cache);
		const working = deriveTurns(entries, true, cache);
		expect(idle.folds.length).toBe(2);
		expect(working.folds.length).toBe(2);
		expect(deriveTurnsUncached(entries, true).folds).toEqual(working.folds);

		const detailedWorking = deriveTurns(entries, true, cache, presentationPolicyFor("detailed"));
		expect(detailedWorking.folds.length).toBe(1);
		expect(deriveTurnsUncached(entries, true, presentationPolicyFor("detailed")).folds).toEqual(
			detailedWorking.folds,
		);
	});

	test("truncated tail prunes stale span entries", () => {
		const cache = createTurnDeriveCache();
		const full = [...round(), ...round(), ...round()];
		deriveTurns(full, false, cache);
		expect(cache.spans.size).toBe(3);
		const truncated = full.slice(0, 4); // keep one round
		const r = deriveTurns(truncated, false, cache);
		expect(r.folds).toEqual(deriveTurnsUncached(truncated, false).folds);
		expect(cache.spans.size).toBe(1);
	});

	test("endpoint identity changes defeat the cache (no stale data)", () => {
		const cache = createTurnDeriveCache();
		const entries = [...round()];
		const a = deriveTurns(entries, false, cache);
		// (a) An in-place ID change alters the signature → full recompute.
		const first = entries[0] as { id: string };
		first.id = "mutated-id";
		const b = deriveTurns(entries, false, cache);
		expect(b.folds).toEqual(deriveTurnsUncached(entries, false).folds);
		expect(b).not.toBe(a);
		// (b) Replacing the tail entry object (new reference, same id/length)
		// trips the endpoint identity guard even though the signature matches.
		const replaced: SessionEntry[] = [
			...entries.slice(0, -1),
			withId({
				type: "message",
				message: { role: "assistant", content: [{ type: "text", text: "replaced" }], timestamp: 1 },
			}),
		];
		// Keep the id stable so only object identity differs.
		(replaced[replaced.length - 1] as { id: string }).id = (entries[entries.length - 1] as { id: string }).id;
		const d = deriveTurns(replaced, false, cache);
		expect(d).not.toBe(b);
		expect(d.units.map(u => u.replyIdx)).toEqual(deriveTurnsUncached(replaced, false).units.map(u => u.replyIdx));
	});
});

describe("turn derive runs (one structural pass)", () => {
	test("the cached derive and the uncached baseline agree on runs", () => {
		const entries = [
			userMsg(),
			assistantToolCall("r1", "read"),
			toolResult("r1", "read"),
			assistantToolCall("g1", "grep"),
			toolResult("g1", "grep"),
			assistantText("done"),
		];
		const cache = createTurnDeriveCache();
		const cached = deriveTurns(entries, false, cache);
		const baseline = deriveTurnsUncached(entries, false);
		expect(cached.runs).toEqual(baseline.runs);
		// Reference stability: a second call with no structural change returns
		// the same result object, so the transcript's memos stay valid.
		expect(deriveTurns(entries, false, cache).runs).toBe(cached.runs);
		expect(cached.runs.map(run => run.headIdx)).toEqual([1]);
	});
});

describe("session derive cache registry", () => {
	test("a remount with the same sessionKey reuses the cache and its references", () => {
		resetSessionDeriveCaches();
		const entries = [userMsg(), assistantText("hello")];
		const firstMount = sessionDeriveCache("ses-warm");
		const first = deriveTurns(entries, false, firstMount);

		// Simulated remount: a later render asks the registry again and gets
		// the identical cache, so the unchanged entries return the identical
		// result object instead of a full re-derive.
		const secondMount = sessionDeriveCache("ses-warm");
		expect(secondMount).toBe(firstMount);
		expect(deriveTurns(entries, false, secondMount)).toBe(first);
		resetSessionDeriveCaches();
	});

	test("different sessions never share a cache; the registry is LRU-capped", () => {
		resetSessionDeriveCaches();
		const a = sessionDeriveCache("ses-a");
		expect(sessionDeriveCache("ses-b")).not.toBe(a);
		// Touch a so b becomes the least recently used, then overflow the cap:
		// b is evicted first, a survives. The cap is read from the module so
		// this pins eviction ORDER, not a magic number.
		expect(sessionDeriveCache("ses-a")).toBe(a);
		for (let i = 0; i < MAX_SESSION_DERIVE_CACHES - 1; i++) sessionDeriveCache(`ses-fill-${i}`);
		expect(sessionDeriveCache("ses-a")).toBe(a);
		resetSessionDeriveCaches();
		expect(sessionDeriveCache("ses-a")).not.toBe(a);
		resetSessionDeriveCaches();
	});

	test("a six-session round-robin keeps warm caches across revisits (#W408)", () => {
		// The lane holds many bots; rotating through six sessions must not
		// evict the first session's derive cache (a cold re-derive costs
		// ~10ms at 8k entries and re-renders every span).
		resetSessionDeriveCaches();
		const entries = [userMsg(), assistantText("hello")];
		const first = deriveTurns(entries, false, sessionDeriveCache("ses-r0"));
		for (let i = 1; i <= 5; i++) {
			deriveTurns([userMsg(), assistantText(`other ${i}`)], false, sessionDeriveCache(`ses-r${i}`));
		}
		const revisit = deriveTurns(entries, false, sessionDeriveCache("ses-r0"));
		expect(revisit).toBe(first);
		resetSessionDeriveCaches();
	});

	test("rebuilt entry objects miss the identity guards and re-derive correctly", () => {
		resetSessionDeriveCaches();
		const cache = sessionDeriveCache("ses-rebuilt");
		const built = [userMsg(), assistantText("same text")];
		const first = deriveTurns(built, false, cache);
		// A fresh snapshot produces NEW objects carrying the SAME ids:
		// the span key matches by id, so only the endpoint-identity guard
		// stands between this call and serving the previous visit's spans.
		const rebuilt = built.map(entry =>
			withId({
				...entry,
				id: (entry as { id: string }).id,
				message: (entry as { message: unknown }).message,
			}),
		);
		const second = deriveTurns(rebuilt, false, cache);
		expect(second.folds).toEqual(first.folds);
		expect(second.units).toEqual(first.units);
		expect(second).not.toBe(first);
		resetSessionDeriveCaches();
	});

	test("headless leading turn parity before and after user message backfill", () => {
		const cache = createTurnDeriveCache();
		const headless: SessionEntry[] = [
			assistantToolCall("c1"),
			toolResult("c1"),
			assistantToolCall("c2"),
			toolResult("c2"),
			assistantText("done"),
		];
		expectParity(headless, false);
		expectParity(headless, true);

		const beforeBackfill = deriveTurns(headless, false, cache);
		expect(beforeBackfill.folds).toHaveLength(1);
		expect(beforeBackfill.folds[0]!.startIdx).toBe(-1);
		expect(beforeBackfill.folds[0]!.headerIdx).toBe(0);

		const afterBackfill: SessionEntry[] = [userMsg("original prompt"), ...headless];
		const after = deriveTurns(afterBackfill, false, cache);
		const uncachedAfter = deriveTurnsUncached(afterBackfill, false);
		expect(after.folds).toEqual(uncachedAfter.folds);
		expect(after.units).toEqual(uncachedAfter.units);
		expect(after.folds).toHaveLength(1);
		expect(after.folds[0]!.startIdx).toBe(0);
		expect(after.folds[0]!.headerIdx).toBe(1);
	});

	test("incremental round scans match uncached baseline across artifact and failed streaming updates", () => {
		const cache = createTurnDeriveCache();
		let live: SessionEntry[] = [userMsg("start")];
		const steps: SessionEntry[] = [
			withId({
				type: "message",
				message: {
					role: "assistant",
					content: [{ type: "toolCall", id: "art-1", name: "board", arguments: {} }],
					stopReason: "toolUse",
					timestamp: 10,
				},
			}),
			withId({
				type: "message",
				message: {
					role: "toolResult",
					toolCallId: "art-1",
					toolName: "board",
					content: [{ type: "text", text: "failed" }],
					isError: true,
					timestamp: 11,
				},
			}),
			assistantToolCall("c-ok"),
			toolResult("c-ok"),
			assistantToolCall("c-err"),
			withId({
				type: "message",
				message: {
					role: "toolResult",
					toolCallId: "c-err",
					toolName: "read",
					content: [{ type: "text", text: "boom" }],
					isError: true,
					timestamp: 12,
				},
			}),
			assistantText("all done"),
		];
		for (const step of steps) {
			live = [...live, step];
			const cached = deriveTurns(live, true, cache);
			const uncached = deriveTurnsUncached(live, true);
			expect(cached.folds).toEqual(uncached.folds);
			expect(cached.units).toEqual(uncached.units);
			expect(cached.runs).toEqual(uncached.runs);
		}
		// Replace the live tail assistant text in place (streaming chunk update).
		live = [...live.slice(0, -1), assistantText("all done v2")];
		const replaced = deriveTurns(live, false, cache);
		const replacedUncached = deriveTurnsUncached(live, false);
		expect(replaced.folds).toEqual(replacedUncached.folds);
		expect(replaced.units).toEqual(replacedUncached.units);
		expect(replaced.runs).toEqual(replacedUncached.runs);
	});
});
