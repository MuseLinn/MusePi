import { describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ViewStore } from "../view-store";
import { ViewStoreService } from "./view-store-service";

/**
 * `session.searchSeed` — the repair path for a session this daemon never
 * adopted.
 *
 * The store only holds sessions that were created or resumed here, so a
 * transcript written by the CLI (or another profile) was on disk, listed by
 * `session.list` (which merges an SDK disk scan), and unreachable by
 * `session.search`. The service asks the host to project that jsonl into a
 * snapshot and upserts it, and the caller re-runs its search.
 */

function freshStore(): ViewStore {
	return new ViewStore(join(mkdtempSync(join(tmpdir(), "musepi-views-seed-")), "views.db"));
}

describe("ViewStoreService session.searchSeed", () => {
	it("seeds a session the store does not hold yet and reports it", async () => {
		const store = freshStore();
		const asked: string[] = [];
		const service = new ViewStoreService(store, async sessionId => {
			asked.push(sessionId);
			// Stand-in for the host projecting the jsonl transcript.
			store.upsert(
				sessionId,
				{
					entries: [
						{
							type: "message",
							id: "m1",
							parentId: null,
							timestamp: new Date(0).toISOString(),
							message: { role: "user", timestamp: 0, content: "turpentine budget" },
						},
					],
					header: {
						type: "session",
						id: sessionId,
						version: 3,
						timestamp: new Date(0).toISOString(),
						cwd: "/tmp",
					},
					cursor: 0,
					agents: [],
					state: { isStreaming: false, queuedMessageCount: 0 },
				} as never,
				null,
				{ force: true },
			);
			return { ok: true };
		});

		expect(store.hasSession("cli-session")).toBe(false);
		await expect(service.materializeSession({ sessionId: "cli-session" })).resolves.toEqual({ seeded: true });
		expect(asked).toEqual(["cli-session"]);
		expect(store.hasSession("cli-session")).toBe(true);
		// The whole point: the message is now searchable.
		expect(store.search("turpentine").length).toBeGreaterThan(0);
	});

	it("stays a no-op for a session the store already covers", async () => {
		const store = freshStore();
		store.upsert(
			"known",
			{ entries: [], agents: [], cursor: 0, header: { type: "session", id: "known" } } as never,
			null,
			{ force: true },
		);
		let calls = 0;
		const service = new ViewStoreService(store, async () => {
			calls++;
			return { ok: true };
		});
		await expect(service.materializeSession({ sessionId: "known" })).resolves.toEqual({ seeded: false });
		// Not read from disk: the row is already searchable, and this runs on a
		// keystroke path.
		expect(calls).toBe(0);
	});

	it("tries each session once per daemon lifetime", async () => {
		const store = freshStore();
		let calls = 0;
		const service = new ViewStoreService(store, async () => {
			calls++;
			// A transcript that cannot be decoded: nothing lands in the store.
			return { ok: false };
		});
		await expect(service.materializeSession({ sessionId: "gone" })).resolves.toEqual({ seeded: false });
		await expect(service.materializeSession({ sessionId: "gone" })).resolves.toEqual({ seeded: false });
		// A miss is not worth re-reading on every keystroke.
		expect(calls).toBe(1);
	});

	it("answers false when the daemon has no materialize source wired", async () => {
		const service = new ViewStoreService(freshStore());
		await expect(service.materializeSession({ sessionId: "x" })).resolves.toEqual({ seeded: false });
	});

	it("survives a failing materialize and does not keep retrying", async () => {
		const store = freshStore();
		let calls = 0;
		const service = new ViewStoreService(store, async () => {
			calls++;
			throw new Error("EACCES");
		});
		await expect(service.materializeSession({ sessionId: "locked" })).resolves.toEqual({ seeded: false });
		await expect(service.materializeSession({ sessionId: "locked" })).resolves.toEqual({ seeded: false });
		expect(calls).toBe(1);
	});

	it("requires a session id", async () => {
		const service = new ViewStoreService(freshStore(), async () => ({ ok: true }));
		await expect(service.materializeSession({})).rejects.toThrow(/sessionId required/);
		await expect(service.materializeSession({ sessionId: "" })).rejects.toThrow(/sessionId required/);
	});
});
