/**
 * Archive ⇄ restore, the pair a reader needs to trust the gesture.
 *
 * Archiving is a local list edit, not a deletion: the session stays on disk and
 * the row only leaves the sidebar. That is exactly why the reverse has to be
 * real — an archive with no way back is a delete the user did not ask for. The
 * notification centre also leans on this: a note from an archived conversation
 * must be able to open it, which means lifting the archive first.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
	archivedSessionIds,
	archiveSession,
	isSessionArchived,
	readArchivedSessions,
	toggleArchivedSession,
	unarchiveSession,
	writeArchivedSessions,
} from "./session-archive";

if (!globalThis.document) GlobalRegistrator.register();

beforeEach(() => {
	writeArchivedSessions([]);
});

describe("session archive", () => {
	test("archives and restores one session", () => {
		archiveSession("s1", "/work/a");
		expect(isSessionArchived("s1")).toBe(true);
		expect(readArchivedSessions()).toEqual([{ sessionId: "s1", archivedAt: expect.any(Number), cwd: "/work/a" }]);

		unarchiveSession("s1");
		expect(isSessionArchived("s1")).toBe(false);
		expect(readArchivedSessions()).toEqual([]);
	});

	test("archiving twice does not duplicate the row", () => {
		archiveSession("s1");
		archiveSession("s1");
		expect(readArchivedSessions()).toHaveLength(1);
	});

	test("restoring something that was never archived is a no-op", () => {
		expect(unarchiveSession("never")).toEqual([]);
	});

	test("the toggle is its own inverse", () => {
		toggleArchivedSession("s1");
		expect(isSessionArchived("s1")).toBe(true);
		toggleArchivedSession("s1");
		expect(isSessionArchived("s1")).toBe(false);
	});

	test("reports the archived set", () => {
		archiveSession("a");
		archiveSession("b");
		expect([...archivedSessionIds()].sort()).toEqual(["a", "b"]);
	});

	test("survives the storage round trip", () => {
		// The archive lives in localStorage, so the pair must work after a reload —
		// otherwise restoring looks available until the app restarts.
		archiveSession("persisted", "/work/b");
		const raw = localStorage.getItem("musepi-sessions-archived");
		expect(raw).not.toBeNull();
		expect(raw).toContain("persisted");
	});
});
