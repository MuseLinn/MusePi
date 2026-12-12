import { describe, expect, it } from "bun:test";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import type { SessionEntry } from "@musepi/pi-wire";
import { settle } from "./settle-store";

/**
 * Payload-restore overlay contracts: the daemon ships heavy blocks as
 * empty shells (omitted marker); the full entry is restored on first
 * display and overlaid onto every subsequent snapshot — deduped per
 * entry, retryable after failure, identity-stable for untouched entries.
 */

function shell(): SessionEntry {
	return {
		type: "message",
		id: "m1",
		parentId: null,
		timestamp: "2026-12-11T00:00:00.000Z",
		message: {
			role: "assistant",
			timestamp: 1,
			content: [{ type: "text", text: "", omitted: { entryId: "m1", bytes: 99 } } as never],
		},
	} as SessionEntry;
}

function full(): SessionEntry {
	return {
		type: "message",
		id: "m1",
		parentId: null,
		timestamp: "2026-12-11T00:00:00.000Z",
		message: { role: "assistant", timestamp: 1, content: [{ type: "text", text: "restored body" }] },
	} as SessionEntry;
}

describe("GuiSessionStore payload restore overlay", () => {
	it("claims each entry restore once until forgotten", () => {
		const store = new GuiSessionStore("s1", { entries: [shell()], cursor: 0 }, "/tmp");
		expect(store.requestEntryRestore("m1")).toBe(true);
		expect(store.requestEntryRestore("m1")).toBe(false);
		store.forgetEntryRestore("m1");
		expect(store.requestEntryRestore("m1")).toBe(true);
		store.dispose();
	});

	it("overlays the restored entry onto the snapshot by id", async () => {
		const store = new GuiSessionStore("s1", { entries: [shell()], cursor: 0 }, "/tmp");
		const restored = full();
		store.requestEntryRestore("m1");
		store.applyRestoredEntry(restored);
		await settle();
		const entries = store.getSnapshot().entries;
		expect(entries).toHaveLength(1);
		expect(entries[0]).toBe(restored);
		const block = (entries[0].message as { content: Array<{ text?: string }> }).content[0];
		expect(block.text).toBe("restored body");
		store.dispose();
	});

	it("re-applying the same restored entry is a no-op (stable snapshot reference)", async () => {
		const store = new GuiSessionStore("s1", { entries: [shell()], cursor: 0 }, "/tmp");
		const restored = full();
		store.applyRestoredEntry(restored);
		const before = store.getSnapshot();
		store.applyRestoredEntry(restored);
		expect(store.getSnapshot()).toBe(before);
		store.dispose();
	});
});
