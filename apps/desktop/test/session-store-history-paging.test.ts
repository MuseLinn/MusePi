import { describe, expect, it } from "bun:test";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import type { SessionEntry } from "@musepi/pi-wire";

/**
 * History-paging progress contract (P0-3) at the store layer:
 *
 * - hasMore with a null tail cursor derives the anchor from the oldest
 *   LOADED entry (P0-8) — history must never be walled off silently.
 * - A fully-overlapped page adopts the daemon's explicit nextBeforeId when
 *   the view holds it: monotone progress instead of a scroll-driven retry
 *   loop on the same cursor.
 * - A page that advances nothing while history remains (and no usable
 *   anchor) fails soft: warn + fold closed, not an infinite zero-progress
 *   RPC loop.
 * - markHistoryStale closes the fold on the daemon's stale verdict.
 */

let n = 0;
function msg(text: string): SessionEntry {
	n += 1;
	const ts = Date.UTC(2026, 0, 1, 0, 0, n);
	return {
		type: "message",
		id: `m${n}`,
		parentId: null,
		timestamp: new Date(ts).toISOString(),
		message: { role: "user", timestamp: ts, content: text },
	} as unknown as SessionEntry;
}

function storeWithTail(entries: SessionEntry[], hasMore = true): GuiSessionStore {
	return new GuiSessionStore("s1", { entries, cursor: 0, tail: { hasMore, beforeId: null } }, "/tmp");
}

describe("GuiSessionStore history paging (P0-3)", () => {
	it("derives the cursor from the oldest loaded entry when the tail ships hasMore + null beforeId (P0-8)", () => {
		const e1 = msg("a");
		const e2 = msg("b");
		const store = storeWithTail([e1, e2]);
		expect(store.hasMore).toBe(true);
		expect(store.historyBeforeId).toBe(e1.id);
	});

	it("keeps hasMore false when the tail says the window is complete", () => {
		const store = storeWithTail([msg("a")], false);
		expect(store.hasMore).toBe(false);
		expect(store.historyBeforeId === null).toBe(true);
	});

	it("advances the cursor to the fresh oldest entry on a normal page", () => {
		const e2 = msg("b");
		const store = storeWithTail([e2]);
		const older = [msg("older-1")];
		store.prependEntries(older, 0, older[0]?.id ?? null);
		expect(store.historyBeforeId).toBe(older[0]?.id);
		expect(store.hasMore).toBe(false); // remaining = 0
		const snap = store.getSnapshot();
		expect(snap.entries[0]?.id).toBe(older[0]?.id);
	});

	it("adopts the daemon's nextBeforeId when the page is fully overlapped — progress, not a retry loop", () => {
		const e1 = msg("a");
		const e2 = msg("b");
		const store = storeWithTail([e1, e2]);
		// The daemon answered with a page the view already holds (duplicate-id
		// boundary ambiguity) plus an explicit next anchor the view holds and
		// that differs from the current cursor — the store must adopt it so
		// the following page advances instead of replaying this one.
		store.prependEntries([e1], 3, e2.id);
		expect(store.historyBeforeId).toBe(e2.id);
		expect(store.hasMore).toBe(true);
	});

	it("fails soft on a zero-progress page with history remaining: fold closes instead of looping", () => {
		const e1 = msg("a");
		const store = storeWithTail([e1]);
		// All entries already held AND the daemon's next anchor is unusable
		// (not held) — the same request would replay forever on scroll.
		store.prependEntries([e1], 5, "not-held");
		expect(store.hasMore).toBe(false);
	});

	it("fails soft on an empty page that claims history remains", () => {
		const store = storeWithTail([msg("a")]);
		store.prependEntries([], 4, null);
		expect(store.hasMore).toBe(false);
	});

	it("markHistoryStale closes the fold after the daemon's stale verdict", () => {
		const store = storeWithTail([msg("a")]);
		store.markHistoryStale();
		expect(store.hasMore).toBe(false);
	});

	it("multi-page walk makes monotone progress without repeating entries", () => {
		const t1 = msg("t1");
		const t2 = msg("t2");
		const store = storeWithTail([t1, t2]);
		const page1 = [msg("p1a"), msg("p1b")];
		store.prependEntries(page1, 2, page1[0]?.id ?? null);
		expect(store.historyBeforeId).toBe(page1[0]?.id);
		expect(store.hasMore).toBe(true);
		const page2 = [msg("p2a")];
		store.prependEntries(page2, 0, page2[0]?.id ?? null);
		expect(store.historyBeforeId).toBe(page2[0]?.id);
		expect(store.hasMore).toBe(false);
		const ids = store.getSnapshot().entries.map(e => e.id);
		expect(new Set(ids).size).toBe(ids.length);
		expect(ids[0]).toBe(page2[0]?.id);
	});

	/**
	 * Terminal paging state. Every one of these failures sets `hasMore = false`,
	 * which is what makes the rail's load-more control disappear — so without a
	 * flag the user's only signal is an affordance silently going away. The
	 * failure a consumer observes: after any of these, the transcript shows the
	 * "older history unavailable" row and no further page is attempted.
	 */
	describe("GuiSessionStore historyBlocked (terminal paging state)", () => {
		it("is clear on a fresh store whose tail still has history", () => {
			const store = storeWithTail([msg("a")]);
			expect(store.hasMore).toBe(true);
			expect(store.historyBlocked).toBe(false);
		});

		it("is set when the daemon refuses the cursor as stale and no recovery was offered", () => {
			const store = storeWithTail([msg("a")]);
			store.markHistoryStale();
			expect(store.historyBlocked).toBe(true);
			expect(store.historyBlockedReason).toBe("stale");
		});

		it("says WHY paging stopped, so a surface can explain it instead of only hiding the control", () => {
			const stale = storeWithTail([msg("a")]);
			stale.markHistoryStale();
			expect(stale.historyBlockedReason).toBe("stale");

			const stalled = storeWithTail([msg("b")]);
			stalled.prependEntries([], 4, null);
			expect(stalled.historyBlockedReason).toBe("stalled");
		});

		it("reports no reason while paging is still possible", () => {
			const store = storeWithTail([msg("a")]);
			expect(store.historyBlocked).toBe(false);
			expect(store.historyBlockedReason === null).toBe(true);
		});

		it("is set when a page advances nothing while history remains", () => {
			const e1 = msg("a");
			const store = storeWithTail([e1]);
			store.prependEntries([e1], 5, "not-held");
			expect(store.historyBlocked).toBe(true);
		});

		it("is set when an empty page still claims history remains", () => {
			const store = storeWithTail([msg("a")]);
			store.prependEntries([], 4, null);
			expect(store.historyBlocked).toBe(true);
		});

		it("stays clear on a normal page — progress is not a terminal state", () => {
			const e2 = msg("b");
			const store = storeWithTail([e2]);
			const older = [msg("older")];
			store.prependEntries(older, 2, older[0]?.id ?? null);
			expect(store.hasMore).toBe(true);
			expect(store.historyBlocked).toBe(false);
		});

		it("re-arms on a fresh snapshot: the terminal state belongs to the view that hit it", () => {
			const store = storeWithTail([msg("a")]);
			store.markHistoryStale();
			expect(store.historyBlocked).toBe(true);
			const fresh = msg("fresh");
			store.reloadFromSnapshot({
				entries: [fresh],
				cursor: 1,
				tail: { hasMore: true, beforeId: null },
			});
			expect(store.historyBlocked).toBe(false);
			expect(store.hasMore).toBe(true);
		});
	});
});

describe("GuiSessionStore history loading state machine", () => {
	it("loads one older page on demand and settles without refetching", async () => {
		const tail = msg("latest");
		const older = msg("older");
		const store = storeWithTail([tail]);
		let calls = 0;
		const loading = store.loadOlder(async () => {
			calls++;
			expect(store.getSnapshot().historyLoading).toBe(true);
			return { entries: [older], hasMore: false, remaining: 0, nextBeforeId: older.id };
		});

		await expect(loading).resolves.toBe(true);
		expect(store.getSnapshot().entries.map(entry => entry.id)).toEqual([older.id, tail.id]);
		expect(store.getSnapshot().historyLoading).toBe(false);
		await expect(store.loadOlder(async () => null)).resolves.toBe(false);
		expect(calls).toBe(1);
	});

	it("coalesces overlapping requests into one page", async () => {
		const store = storeWithTail([msg("latest")]);
		const gate = Promise.withResolvers<null>();
		let calls = 0;
		const fetchPage = async (): Promise<null> => {
			calls++;
			await gate.promise;
			return null;
		};
		const first = store.loadOlder(fetchPage);
		const second = store.loadOlder(fetchPage);
		gate.resolve(null);
		await expect(Promise.all([first, second])).resolves.toEqual([false, false]);
		expect(calls).toBe(1);
	});

	it("keeps the loaded tail and reports a failed page instead of looking empty or loading forever", async () => {
		const tail = msg("latest");
		const store = storeWithTail([tail]);
		await expect(
			store.loadOlder(async () => {
				throw new Error("offline");
			}),
		).resolves.toBe(false);
		expect(store.getSnapshot().entries.map(entry => entry.id)).toEqual([tail.id]);
		expect(store.getSnapshot().historyLoading).toBe(false);
		expect(store.historyBlocked).toBe(true);
		expect(store.hasMore).toBe(false);
	});

	it("treats an empty page for known older history as a visible terminal failure", async () => {
		const tail = msg("latest");
		const store = storeWithTail([tail]);
		await expect(store.loadOlder(async () => null)).resolves.toBe(false);
		expect(store.getSnapshot().entries.map(entry => entry.id)).toEqual([tail.id]);
		expect(store.getSnapshot().historyLoading).toBe(false);
		expect(store.historyBlocked).toBe(true);
		expect(store.hasMore).toBe(false);
	});

	it("recovers from ONE stale answer with a fresh snapshot and pages in the same gesture", async () => {
		const tail = msg("latest");
		const store = storeWithTail([tail]);
		const freshTail = msg("fresh tail");
		const older = msg("older");
		let reads = 0;
		const loaded = store.loadOlder(
			async beforeId => {
				reads++;
				if (reads === 1) {
					// The first read is refused: the anchor is gone from the daemon.
					return { entries: [], hasMore: false, remaining: 0, nextBeforeId: null, stale: true };
				}
				// The retry uses the anchor the fresh snapshot supplied.
				expect(beforeId).toBe(freshTail.id);
				return { entries: [older], hasMore: false, remaining: 0, nextBeforeId: older.id };
			},
			async () => {
				// Recovery replaces the view with a fresh daemon snapshot whose
				// tail cursor the daemon still knows.
				store.reloadFromSnapshot({
					entries: [freshTail],
					cursor: 9,
					tail: { hasMore: true, beforeId: freshTail.id },
				});
				return true;
			},
		);

		await expect(loaded).resolves.toBe(true);
		// Two RPC reads total: the refused one and the retry. The reader never
		// had to close and reopen the conversation.
		expect(reads).toBe(2);
		expect(store.getSnapshot().entries.map(entry => entry.id)).toEqual([older.id, freshTail.id]);
		expect(store.historyBlocked).toBe(false);
	});

	it("stays blocked when the recovery round trip produces no usable cursor", async () => {
		const tail = msg("latest");
		const store = storeWithTail([tail]);
		let reads = 0;
		const loaded = store.loadOlder(
			async () => {
				reads++;
				return { entries: [], hasMore: false, remaining: 0, nextBeforeId: null, stale: true };
			},
			async () => false,
		);

		await expect(loaded).resolves.toBe(false);
		// No retry against a cursor nothing supplied: that is the zero-progress
		// loop P0-3 rules out.
		expect(reads).toBe(1);
		expect(store.historyBlocked).toBe(true);
	});

	it("does not retry when the recovered read is refused too", async () => {
		const tail = msg("latest");
		const freshTail = msg("fresh tail");
		const store = storeWithTail([tail]);
		let reads = 0;
		const loaded = store.loadOlder(
			async () => {
				reads++;
				return { entries: [], hasMore: false, remaining: 0, nextBeforeId: null, stale: true };
			},
			async () => {
				store.reloadFromSnapshot({
					entries: [freshTail],
					cursor: 9,
					tail: { hasMore: true, beforeId: freshTail.id },
				});
				return true;
			},
		);

		await expect(loaded).resolves.toBe(false);
		expect(reads).toBe(2);
	});

	it("drops a page started before a snapshot reload", async () => {
		const staleTail = msg("stale tail");
		const freshTail = msg("fresh tail");
		const stalePage = msg("stale older page");
		const store = storeWithTail([staleTail]);
		const gate = Promise.withResolvers<{
			entries: SessionEntry[];
			hasMore: boolean;
			remaining: number;
			nextBeforeId: string;
		}>();
		const loading = store.loadOlder(() => gate.promise);
		store.reloadFromSnapshot({ entries: [freshTail], cursor: 2, tail: { hasMore: true, beforeId: freshTail.id } });
		gate.resolve({ entries: [stalePage], hasMore: false, remaining: 0, nextBeforeId: stalePage.id });

		await expect(loading).resolves.toBe(false);
		expect(store.getSnapshot().entries.map(entry => entry.id)).toEqual([freshTail.id]);
		expect(store.getSnapshot().historyLoading).toBe(false);
	});
});
