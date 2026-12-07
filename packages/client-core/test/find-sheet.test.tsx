/**
 * Find in conversation: the two halves that can silently break.
 *
 * 1. The TIMESTAMP→ENTRY translation. `session.search` answers with message
 *    timestamps (the searchable projection is the message table) while the
 *    transcript addresses rows by entry id, so a regression here means a tap on
 *    a result does nothing at all — the worst failure, because the sheet closes
 *    and the reader is left wondering what they pressed.
 *
 * 2. The sheet's state machine: an empty query must not search, a stale answer
 *    must not overwrite a newer one, and a failed search must say so instead of
 *    showing "no matches" (which reads as "it is not in here").
 *
 * The DOM is registered before the component graph is imported. bunfig's
 * preload only holds happy-dom for the duration of `react-dom`'s own
 * evaluation and then removes it, and `FindSheet` pulls in the shared search
 * field, which reaches a module that extends `HTMLElement` at import time — so
 * a static import here would evaluate that class with no DOM to extend.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { FindSheet as FindSheetType } from "../src/components/shell/FindSheet";
import { t } from "../src/i18n/index.js";
import type { SessionClient } from "../src/lib/client";

let FindSheet: typeof FindSheetType;
let findEntryIdForHit: typeof import("../src/components/shell/FindSheet").findEntryIdForHit;
let findHitTime: typeof import("../src/components/shell/FindSheet").findHitTime;
let splitSnippet: typeof import("../src/components/shell/FindSheet").splitSnippet;

beforeAll(async () => {
	GlobalRegistrator.register();
	(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
	const module = await import("../src/components/shell/FindSheet");
	FindSheet = module.FindSheet;
	findEntryIdForHit = module.findEntryIdForHit;
	findHitTime = module.findHitTime;
	splitSnippet = module.splitSnippet;
});

afterAll(() => {
	GlobalRegistrator.unregister();
});

afterEach(() => {
	document.body.innerHTML = "";
});

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function flush(frames = 8): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await sleep(20);
	});
}

/** Type into a field the way a user does (React's own input tracking). */
async function typeInto(input: HTMLInputElement | null, value: string): Promise<void> {
	await act(async () => {
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
		setter?.call(input, value);
		input?.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

describe("findEntryIdForHit", () => {
	const entries = [
		{ id: "e1", message: { timestamp: 1_000_000 } },
		{ id: "e2", message: { timestamp: 2_000_000 } },
		{ id: "e3", timestamp: new Date(3_000_000).toISOString() },
	];

	it("lands on the entry whose message timestamp matches", () => {
		expect(findEntryIdForHit(entries, 2_000_000)).toBe("e2");
	});

	it("falls back to the ISO timestamp when there is no message timestamp", () => {
		// Entries written by an older build carry the ISO field only.
		expect(findEntryIdForHit(entries, 3_000_000)).toBe("e3");
	});

	it("absorbs a few milliseconds of clock disagreement", () => {
		// The stored message timestamp and the entry's do not come from one clock.
		expect(findEntryIdForHit(entries, 2_000_040)).toBe("e2");
	});

	it("returns null rather than the nearest entry when nothing is close", () => {
		// Jumping to an unrelated row is worse than not jumping: the reader would
		// be dropped somewhere that does not contain what they searched for.
		expect(findEntryIdForHit(entries, 9_000_000)).toBeNull();
		expect(findEntryIdForHit([], 1)).toBeNull();
		expect(findEntryIdForHit([{ id: "x" }], 1)).toBeNull();
	});
});

describe("findHitTime", () => {
	// A fixed "now" so the cases do not drift with the clock.
	const now = new Date(2026, 2, 15, 14, 30).getTime();

	it("shows a clock time for today", () => {
		// Same day is how a person refers to it, so the date would be noise.
		expect(findHitTime(new Date(2026, 2, 15, 9, 5).getTime(), now)).toBe("09:05");
	});

	it("shows month/day plus the clock for an earlier day this year", () => {
		expect(findHitTime(new Date(2026, 1, 3, 18, 40).getTime(), now)).toBe("2/3 18:40");
	});

	it("adds the year once the hit is from another year", () => {
		// Otherwise two hits a year apart read as the same day.
		expect(findHitTime(new Date(2023, 10, 7, 12, 0).getTime(), now)).toBe("2023/11/7");
	});

	it("never says 'N days ago'", () => {
		// The relative wording is what made an old match unlocatable.
		const text = findHitTime(new Date(2023, 0, 1).getTime(), now);
		expect(text).not.toContain("前");
		expect(text).toMatch(/^\d{4}\/\d+\/\d+$/);
	});
});

describe("splitSnippet", () => {
	it("marks every occurrence, case-insensitively", () => {
		// The daemon's search is a case-insensitive LIKE, so a case-sensitive
		// highlighter would fail to mark the text the search said it matched.
		expect(splitSnippet("Session and SESSION", "session")).toEqual([
			{ text: "Session", match: true },
			{ text: " and ", match: false },
			{ text: "SESSION", match: true },
		]);
	});

	it("returns null when there is nothing to mark", () => {
		expect(splitSnippet("nothing here", "absent")).toBeNull();
		expect(splitSnippet("anything", "   ")).toBeNull();
		expect(splitSnippet("", "x")).toBeNull();
	});

	it("keeps the surrounding text in order", () => {
		const parts = splitSnippet("before HIT after", "hit");
		expect(parts?.map(part => part.text).join("")).toBe("before HIT after");
		expect(parts?.filter(part => part.match).map(part => part.text)).toEqual(["HIT"]);
	});
});

describe("FindSheet", () => {
	it("does not search on an empty query and explains itself instead", async () => {
		let calls = 0;
		const client = {
			rpc: async () => {
				calls += 1;
				return { matches: [] };
			},
		} as unknown as SessionClient;
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<FindSheet client={client} sessionId="s1" open onClose={() => {}} onJump={() => {}} />);
			});
			await flush();
			expect(calls).toBe(0);
			expect(document.body.textContent).toContain(t("transcript.findHint"));
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("lists hits with their time and reports the count", async () => {
		const client = {
			rpc: async () => ({
				matches: [
					{ timestamp: 1_700_000_000_000, content: "第一处命中" },
					{ timestamp: 1_700_100_000_000, content: "第二处命中" },
				],
			}),
		} as unknown as SessionClient;
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		const jumped: number[] = [];
		try {
			await act(async () => {
				root.render(
					<FindSheet client={client} sessionId="s1" open onClose={() => {}} onJump={ts => jumped.push(ts)} />,
				);
			});
			await flush();
			await typeInto(document.querySelector<HTMLInputElement>(".sh-find-field input"), "命中");
			await flush(14);
			const rows = document.querySelectorAll<HTMLElement>("[data-find-hit]");
			expect(rows.length).toBe(2);
			expect(document.body.textContent).toContain(t("transcript.findMatchCount", { count: "2" }));
			await act(async () => rows[0]?.click());
			await flush();
			expect(jumped).toEqual([1_700_000_000_000]);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("says the search failed instead of claiming there are no matches", async () => {
		const client = {
			rpc: async () => {
				throw new Error("daemon refused");
			},
		} as unknown as SessionClient;
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<FindSheet client={client} sessionId="s1" open onClose={() => {}} onJump={() => {}} />);
			});
			await flush();
			await typeInto(document.querySelector<HTMLInputElement>(".sh-find-field input"), "x");
			await flush(14);
			expect(document.body.textContent).toContain(t("transcript.findFailed"));
			// The distinction matters: "no matches" would tell the reader the phrase
			// is not in the conversation, which a failed call cannot establish.
			expect(document.body.textContent).not.toContain(t("transcript.findNoMatches"));
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});
});
