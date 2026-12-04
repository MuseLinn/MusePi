import { describe, expect, test } from "bun:test";
import { type DaemonConnection, DaemonServer, type DaemonSessionHost } from "../../src/daemon/server";
import { ViewStore } from "../../src/daemon/view-store";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * session.search over sessions this daemon never adopted.
 *
 * The view store only holds rows for sessions created or resumed here, while
 * `session.list` merges an SDK disk scan — so a transcript written by the CLI
 * was listed but unreachable by search (measured on a real profile: 26 session
 * files on disk, 6 rows in the store). A short result set now triggers a bounded
 * repair: seed up to three known-but-unmaterialized sessions from their jsonl,
 * then answer once more.
 *
 * Bounded is the whole contract — this runs on a keystroke path, so it must not
 * turn into a directory scan, and it must leave the first answer intact when
 * nothing can be repaired.
 */

const QUERY = "turpentine";

function snapshotFor(sessionId: string, text: string): unknown {
	return {
		header: { type: "session", id: sessionId, version: 3, timestamp: new Date(0).toISOString(), cwd: "/tmp" },
		entries: [
			{
				type: "message",
				id: "m1",
				parentId: null,
				timestamp: new Date(0).toISOString(),
				message: { role: "user", timestamp: 0, content: text },
			},
		],
		agents: [],
		cursor: 0,
		state: { cwd: "/tmp", isStreaming: false, queuedMessageCount: 0 },
	};
}

interface Harness {
	server: DaemonServer;
	conn: DaemonConnection;
	store: ViewStore;
	/** Session ids the repair actually read from disk. */
	read: string[];
}

function harness(options: { known: string[]; rows?: Record<string, string>; readFails?: boolean }): Harness {
	const store = new ViewStore(join(mkdtempSync(join(tmpdir(), "musepi-search-seed-")), "views.db"));
	for (const [sessionId, text] of Object.entries(options.rows ?? {})) {
		store.upsert(sessionId, snapshotFor(sessionId, text) as never, null, { force: true });
	}
	const read: string[] = [];
	const host = {
		cwd: () => "/tmp",
		viewStore: store,
		checkpointSeq: () => Promise.resolve(0),
		get: () => undefined,
		snapshot: async (sessionId: string) => {
			read.push(sessionId);
			if (options.readFails === true) throw new Error("EACCES");
			// Only sessions that really have a transcript on disk resolve.
			if (!options.known.includes(sessionId)) throw new Error(`Unknown session: ${sessionId}`);
			return snapshotFor(sessionId, `${QUERY} in ${sessionId}`);
		},
		knownSessions: async () =>
			options.known.map(sessionId => ({
				sessionId,
				parentId: null,
				cursor: 0,
				createdAt: Date.now(),
				updatedAt: Date.now(),
				title: sessionId,
				status: "complete" as const,
			})),
		setCollabToolProvider: () => {},
		setScheduledTaskProvider: () => {},
		setOnExtensionNotification: () => {},
		setPluginManagementProvider: () => {},
		setOnBotsChanged: () => {},
		setMcpAuthFlow: () => {},
		setConnectorConnectPort: () => {},
	} as unknown as DaemonSessionHost;
	return {
		server: new DaemonServer(host),
		conn: { id: "search-seed", writableLength: () => 0, send: () => {} } as unknown as DaemonConnection,
		store,
		read,
	};
}

describe("session.search covers unadopted sessions", () => {
	test("seeds a session the store never held and answers with its matches", async () => {
		// The reported failure: `cli-only` is on disk and listed, but the store
		// holds nothing for it, so searching its text found nothing.
		const h = harness({ known: ["cli-only"] });
		const res = (await h.server.handle("session.search", { query: QUERY, limit: 40 }, h.conn)) as {
			matches: { sessionId: string }[];
		};
		expect(h.read).toEqual(["cli-only"]);
		expect(res.matches.map(m => m.sessionId)).toContain("cli-only");
	});

	test("does not read the disk when the store already answers", async () => {
		const h = harness({ known: ["cli-only"], rows: { "cli-only": `${QUERY} already here` } });
		const res = (await h.server.handle("session.search", { query: QUERY, limit: 40 }, h.conn)) as {
			matches: { sessionId: string }[];
		};
		expect(res.matches.map(m => m.sessionId)).toContain("cli-only");
		// Zero disk reads: the store had the answer, and this is a keystroke.
		expect(h.read).toEqual([]);
	});

	test("caps the repair at three sessions per search", async () => {
		const known = ["a", "b", "c", "d", "e"];
		const h = harness({ known });
		await h.server.handle("session.search", { query: QUERY, limit: 40 }, h.conn);
		expect(h.read).toHaveLength(3);
	});

	test("leaves the first answer intact when nothing can be repaired", async () => {
		const h = harness({ known: ["cli-only"], readFails: true });
		const res = (await h.server.handle("session.search", { query: QUERY, limit: 40 }, h.conn)) as {
			matches: unknown[];
			sessions: unknown[];
		};
		// A failed repair must not turn a working search into an error or an
		// empty list.
		expect(res.matches).toEqual([]);
		expect(res.sessions).toEqual([]);
	});

	test("answers a single seeded session without repeating the read", async () => {
		const h = harness({ known: ["cli-only"] });
		await h.server.handle("session.search", { query: QUERY, limit: 40 }, h.conn);
		await h.server.handle("session.search", { query: QUERY, limit: 40 }, h.conn);
		// Second search finds the row in the store; no second disk read.
		expect(h.read).toEqual(["cli-only"]);
	});
});
