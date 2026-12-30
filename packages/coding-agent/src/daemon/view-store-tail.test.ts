import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanSnapshotTail, ViewStore } from "./view-store";

/**
 * Tail-window loading contracts (LIMIT-style paging):
 * - loadTail returns exactly the last N entries with header/state/cursor
 *   intact and the true total count, without materializing the full blob;
 * - the scanner is string-aware: brackets, commas and escapes inside entry
 *   content (bash output, code) must not confuse element boundaries;
 * - malformed/missing data yields undefined so callers fall back to load().
 */

function tempDbPath(): string {
	return join(mkdtempSync(join(tmpdir(), "viewstore-tail-")), "views.db");
}

function entry(i: number, text: string) {
	return {
		type: "message",
		id: `e${i}`,
		parentId: i === 0 ? null : `e${i - 1}`,
		timestamp: `2026-12-11T00:00:${String(i).padStart(2, "0")}.000Z`,
		message: { role: i % 2 === 0 ? "user" : "assistant", content: text, timestamp: i },
	};
}

function snapshotWith(entries: unknown[]) {
	return {
		header: { type: "session", id: "s1", timestamp: "2026-12-11T00:00:00.000Z", cwd: "/w" },
		entries,
		state: { cwd: "/w", isStreaming: false },
		agents: [],
		cursor: 4242,
	} as never;
}

describe("ViewStore.loadTail", () => {
	it("returns only the last N entries with fields intact and the true total", () => {
		const store = new ViewStore(tempDbPath());
		const entries = Array.from({ length: 10 }, (_, i) => entry(i, `text ${i}`));
		store.upsert("s1", snapshotWith(entries), null, { force: true });

		const tailed = store.loadTail("s1", 3);
		expect(tailed).toBeDefined();
		expect(tailed?.totalEntries).toBe(10);
		expect(tailed?.snapshot.entries.map(e => (e as { id: string }).id)).toEqual(["e7", "e8", "e9"]);
		expect(tailed?.snapshot.cursor).toBe(4242);
		expect(tailed && (tailed.snapshot.state as { cwd?: string }).cwd).toBe("/w");
		expect(tailed && (tailed.snapshot.header as { cwd?: string }).cwd).toBe("/w");
	});

	it("a limit covering the whole array returns everything", () => {
		const store = new ViewStore(tempDbPath());
		const entries = [entry(0, "a"), entry(1, "b")];
		store.upsert("s1", snapshotWith(entries), null, { force: true });

		const tailed = store.loadTail("s1", 200);
		expect(tailed?.totalEntries).toBe(2);
		expect(tailed?.snapshot.entries).toHaveLength(2);
	});

	it("returns undefined for unknown sessions and invalid limits", () => {
		const store = new ViewStore(tempDbPath());
		expect(store.loadTail("nope", 5)).toBeUndefined();
		store.upsert("s1", snapshotWith([entry(0, "a")]), null, { force: true });
		expect(store.loadTail("s1", 0)).toBeUndefined();
		expect(store.loadTail("s1", -1)).toBeUndefined();
		expect(store.loadTail("s1", 1.5)).toBeUndefined();
	});

	it("serves header-only lookups and falls back for legacy inline-entries rows", () => {
		const dbPath = tempDbPath();
		const store = new ViewStore(dbPath);
		const entries = Array.from({ length: 5 }, (_, i) => entry(i, `row ${i}`));
		store.upsert("s-new", snapshotWith(entries), null, { force: true });
		expect(store.loadHeader("s-new")?.cwd).toBe("/w");
		expect(store.loadTail("s-new", 2)?.snapshot.entries.map(e => (e as { id: string }).id)).toEqual(["e3", "e4"]);
		store.close();

		// Inject a legacy row whose entries live inline inside materialized_sessions.
		const raw = new Database(dbPath);
		raw.query("INSERT INTO materialized_sessions (session_id, cursor, snapshot, updated_at) VALUES (?, ?, ?, ?)").run(
			"s-legacy",
			99,
			JSON.stringify({
				header: { type: "session", id: "s-legacy", cwd: "/legacy" },
				entries,
				state: { cwd: "/legacy" },
				agents: [],
				cursor: 99,
			}),
			1,
		);
		raw.close();

		const reopened = new ViewStore(dbPath);
		expect(reopened.loadHeader("s-legacy")?.cwd).toBe("/legacy");
		const legacyTail = reopened.loadTail("s-legacy", 2);
		expect(legacyTail?.totalEntries).toBe(5);
		expect(legacyTail?.snapshot.entries.map(e => (e as { id: string }).id)).toEqual(["e3", "e4"]);
		expect(reopened.load("s-legacy")?.entries).toHaveLength(5);
		reopened.remove("s-new");
		expect(reopened.loadTail("s-new", 2)).toBeUndefined();
		reopened.close();
	});

	it("pages history from session_entries without requiring a full snapshot load", () => {
		const store = new ViewStore(tempDbPath());
		const entries = Array.from({ length: 10 }, (_, i) => entry(i, `text ${i}`));
		store.upsert("s1", snapshotWith(entries), null, { force: true });

		const tail = store.loadHistoryPage("s1", undefined, 3);
		expect(tail?.stale).toBe(false);
		expect(tail?.entries.map(e => (e as { id: string }).id)).toEqual(["e7", "e8", "e9"]);
		expect(tail?.hasMore).toBe(true);
		expect(tail?.remaining).toBe(7);
		expect(tail?.nextBeforeId).toBe("e7");

		const older = store.loadHistoryPage("s1", "e7", 3);
		expect(older?.entries.map(e => (e as { id: string }).id)).toEqual(["e4", "e5", "e6"]);
		expect(older?.nextBeforeId).toBe("e4");

		const stale = store.loadHistoryPage("s1", "gone", 3);
		expect(stale).toEqual({ entries: [], hasMore: false, remaining: 0, nextBeforeId: null, stale: true });
		store.close();
	});
});

describe("scanSnapshotTail", () => {
	it("is string-aware: brackets, commas and escapes inside content do not split elements", () => {
		const tricky = [
			entry(0, 'open [brace { and "quote" and ]}'),
			entry(1, "comma, separated, values"),
			entry(2, 'backslash \\" and newline\ninside'),
			entry(3, '{"fake":"object","arr":[1,2,3]}'),
			entry(4, "tail"),
		];
		const json = JSON.stringify({ header: { cwd: "/w" }, entries: tricky, state: {}, cursor: 9 });

		const scanned = scanSnapshotTail(json, 2);
		expect(scanned?.totalEntries).toBe(5);
		const parsed = scanned?.entrySpans.map(
			([s, e]) => JSON.parse(json.slice(s, e)) as { id: string; message: { content: string } },
		);
		expect(parsed?.map(p => p.id)).toEqual(["e3", "e4"]);
		expect(parsed?.[0].message.content).toBe('{"fake":"object","arr":[1,2,3]}');
		const fields = scanned?.fields;
		expect(fields?.get("cursor")).toBeDefined();
		expect(JSON.parse(json.slice(...fields!.get("cursor")!))).toBe(9);
		expect(JSON.parse(json.slice(...fields!.get("header")!))).toEqual({ cwd: "/w" });
	});

	it("returns undefined on malformed documents instead of guessing", () => {
		expect(scanSnapshotTail("not json", 2)).toBeUndefined();
		expect(scanSnapshotTail('{"entries": {"0":1}}', 2)).toBeUndefined();
		expect(scanSnapshotTail('{"entries": [1,2', 2)).toBeUndefined();
		expect(scanSnapshotTail('{"state": {}}', 2)).toBeUndefined();
	});
});
