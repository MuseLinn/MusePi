import { describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ViewStore } from "./view-store";

/** 与 `creation.test.ts:21` 的本地辅助同形（该函数不导出，复制形状而不是跨文件 import）。 */
function snapshot(header: Record<string, unknown>) {
	return {
		header: { type: "session", id: "s1", timestamp: "2026-11-28T00:00:00.000Z", cwd: "/w", ...header },
		entries: [],
		state: { cwd: "/w" },
		agents: [],
		cursor: 0,
	} as never;
}

function tempDbPath(): string {
	return join(mkdtempSync(join(tmpdir(), "viewstore-kind-")), "views.db");
}

describe("ViewStore session kind", () => {
	it("keeps a bot kind in a second connection to the same database", () => {
		const path = tempDbPath();
		new ViewStore(path).upsert("s1", snapshot({ kind: "bot", owner: { kind: "bot", id: "marvin" } }), null, {
			force: true,
		});

		// A second instance over the same file is the restart case: WAL commits
		// are visible to a new connection without closing the first.
		const row = new ViewStore(path).list().find(r => r.sessionId === "s1");
		expect(row?.kind).toBe("bot");
		expect(row?.owner).toEqual({ kind: "bot", id: "marvin" });
	});

	it("preserves the kind when a later persist omits it", () => {
		const store = new ViewStore(tempDbPath());
		store.upsert("s1", snapshot({ kind: "bot" }), null, { force: true });
		store.upsert("s1", snapshot({}), null, { force: true });
		expect(store.list().find(r => r.sessionId === "s1")?.kind).toBe("bot");
	});

	it("reports coding for a row written without the key", () => {
		const store = new ViewStore(tempDbPath());
		store.upsert("s1", snapshot({}), null, { force: true });
		expect(store.list().find(r => r.sessionId === "s1")?.kind).toBe("coding");
	});
});

describe("ViewStore header re-injection", () => {
	// A streaming persist replays the view snapshot, whose header has no
	// kind/owner. The COLUMN already survives that (see above); these pin the
	// other half — the stored snapshot header must keep the value too, or an
	// adopt/reactivation path reading persisted.header.kind sees nothing.
	it("keeps kind and owner in the stored header when a later persist omits them", () => {
		const store = new ViewStore(tempDbPath());
		store.upsert("s1", snapshot({ kind: "bot", owner: { kind: "bot", id: "marvin" } }), null, { force: true });
		store.upsert("s1", snapshot({}), null, { force: true });

		const loaded = store.load("s1");
		expect(loaded?.header.kind).toBe("bot");
		expect(loaded?.header.owner).toEqual({ kind: "bot", id: "marvin" });
		const row = store.list().find(r => r.sessionId === "s1");
		expect(row?.kind).toBe("bot");
		expect(row?.owner).toEqual({ kind: "bot", id: "marvin" });
	});

	it("leaves a key-less coding session's header without kind/owner", () => {
		const store = new ViewStore(tempDbPath());
		store.upsert("s1", snapshot({}), null, { force: true });
		store.upsert("s1", snapshot({}), null, { force: true });

		const loaded = store.load("s1");
		expect(loaded?.header).not.toHaveProperty("kind");
		expect(loaded?.header).not.toHaveProperty("owner");
	});

	it("honours an explicit kind in the incoming header", () => {
		const store = new ViewStore(tempDbPath());
		store.upsert("s1", snapshot({ kind: "bot" }), null, { force: true });
		store.upsert("s1", snapshot({ kind: "coding" }), null, { force: true });

		expect(store.load("s1")?.header.kind).toBe("coding");
		expect(store.list().find(r => r.sessionId === "s1")?.kind).toBe("coding");
	});
});
