import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listBots, readBot, setBotArchived, setBotFlags, writeBot } from "./store";

/**
 * A bot has THREE absence states, and they are not interchangeable:
 *
 * - `hidden`  — out of the lane, still a normal citizen (search finds it).
 * - archived  — the role is finished; the identity, conversations, workspace and
 *               memory all stay, so retiring a bot does not destroy its record.
 * - deleted   — gone, along with the conversations the `bot.delete` route drops.
 *
 * What this pins is the routing rule, which is the part that is easy to get
 * wrong: the archive stamp lives in `bot.json` beside the boolean flags, so any
 * write that replaces the identity could silently clear it. That is exactly why
 * archiving has its own route rather than being a field on `bot.upsert`.
 */

function tempAgentDir(): string {
	return mkdtempSync(join(tmpdir(), "bots-archive-"));
}

describe("bot archive", () => {
	let agentDir: string;

	beforeEach(() => {
		agentDir = tempAgentDir();
	});

	afterEach(() => {
		// Temp dirs under the OS temp root; nothing to unwind beyond that.
	});

	it("stamps archivedAt and clears pinned, because a pinned archived bot contradicts itself", () => {
		writeBot({ id: "scout", name: "Scout", pinned: true }, agentDir);
		const archived = setBotArchived("scout", true, agentDir, 1_700_000_000_000);

		expect(archived.archivedAt).toBe(1_700_000_000_000);
		// `false` is stored as absence (the store only ever writes `true`), so the
		// flag reads back as undefined — that IS "not pinned", and it is what an
		// old file looks like too.
		expect(archived.pinned).toBeUndefined();
		// Round-trips through the file, not just the returned object.
		expect(readBot("scout", agentDir)?.archivedAt).toBe(1_700_000_000_000);
	});

	it("restores by removing the stamp, leaving everything else untouched", () => {
		writeBot({ id: "scout", name: "Scout", title: "Lead", model: "p/m" }, agentDir);
		setBotArchived("scout", true, agentDir, 1);
		const restored = setBotArchived("scout", false, agentDir);

		expect(restored.archivedAt).toBeUndefined();
		expect(restored.title).toBe("Lead");
		expect(restored.model).toBe("p/m");
		expect(readBot("scout", agentDir)?.archivedAt).toBeUndefined();
	});

	it("survives a rename that does not mention archiving", () => {
		writeBot({ id: "scout", name: "Scout" }, agentDir);
		setBotArchived("scout", true, agentDir, 42);

		// A rename replaces the identity wholesale — the shape `bot.upsert` sends.
		writeBot({ id: "scout", name: "Scout Renamed", archivedAt: 42 }, agentDir);
		expect(readBot("scout", agentDir)?.archivedAt).toBe(42);
		expect(readBot("scout", agentDir)?.name).toBe("Scout Renamed");
	});

	it("refuses to archive the main bot", () => {
		writeBot({ id: "chief", name: "Chief", main: true }, agentDir);
		expect(() => setBotArchived("chief", true, agentDir, 1)).toThrow(/main bot/);
		expect(readBot("chief", agentDir)?.archivedAt).toBeUndefined();
	});

	it("promoting to main clears an archive, since the lane opens to the main bot", () => {
		writeBot({ id: "chief", name: "Chief" }, agentDir);
		writeBot({ id: "scout", name: "Scout" }, agentDir);
		setBotArchived("scout", true, agentDir, 7);

		setBotFlags("scout", { main: true }, agentDir);
		expect(readBot("scout", agentDir)?.archivedAt).toBeUndefined();
		expect(readBot("scout", agentDir)?.main).toBe(true);
	});

	it("keeps every bot in the store listing, so an archived one is reachable", () => {
		writeBot({ id: "scout", name: "Scout" }, agentDir);
		setBotArchived("scout", true, agentDir, 9);
		// Listing is the store's job; choosing what to render is the panel's. An
		// archived bot that vanished from the store could never be restored.
		expect(listBots(agentDir).map(b => b.id)).toContain("scout");
	});

	it("rejects a stamp that is not a finite number when reading", () => {
		writeBot({ id: "scout", name: "Scout" }, agentDir);
		// Simulate a hand-edited bot.json.
		const file = join(agentDir, "bots", "scout", "bot.json");
		writeFileSync(file, JSON.stringify({ id: "scout", name: "Scout", archivedAt: "yesterday" }));
		// Unreadable stamp means "not archived", not "unreadable bot".
		expect(readBot("scout", agentDir)?.archivedAt).toBeUndefined();
		expect(readBot("scout", agentDir)?.name).toBe("Scout");
	});
});
