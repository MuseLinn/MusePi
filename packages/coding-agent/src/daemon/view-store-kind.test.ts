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
