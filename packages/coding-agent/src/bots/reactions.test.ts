import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	appendPendingReactionNotesToManager,
	normalizeReaction,
	type ReactionNote,
	ReactionNotesStore,
	ReactionsStore,
	reactionKey,
	reactionNoteContent,
	reactionNoteDetails,
} from "./reactions";

let dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
	dirs = [];
});

function storeAt(): { store: ReactionsStore; file: string } {
	const dir = mkdtempSync(join(tmpdir(), "reactions-"));
	dirs.push(dir);
	const file = join(dir, "reactions.json");
	return { store: new ReactionsStore(() => file), file };
}

describe("normalizeReaction", () => {
	it("accepts offered emoji and folds skin tones / variation selectors", () => {
		expect(normalizeReaction("👍")).toBe("👍");
		expect(normalizeReaction("👍🏽")).toBe("👍");
		expect(normalizeReaction("❤️")).toBe("❤️");
		expect(normalizeReaction(" ❤️️ ")).toBe("❤️");
	});

	// #W373: validation is structural — any single emoji grapheme passes,
	// the six quick picks are a UI shortcut, not a gate.
	it("accepts any single emoji grapheme (structural, not the offered set)", () => {
		expect(normalizeReaction("👀")).toBe("👀");
		expect(normalizeReaction("🎉")).toBe("🎉");
		// ZWJ sequence counts as one grapheme; skin tone folds away.
		expect(normalizeReaction("👨‍👩‍👧‍👦")).toBe("👨‍👩‍👧‍👦");
		expect(normalizeReaction("👨🏽‍💻")).toBe("👨‍💻");
		// Flag (regional-indicator pair) and keycap sequences.
		expect(normalizeReaction("🇺🇸")).toBe("🇺🇸");
		expect(normalizeReaction("#️⃣")).toBe("#⃣");
	});

	it("rejects multi-grapheme text and oversized input", () => {
		expect(normalizeReaction("hello")).toBeNull();
		expect(normalizeReaction("👍👍")).toBeNull();
		expect(normalizeReaction("👍".repeat(40))).toBeNull();
		expect(normalizeReaction("")).toBeNull();
		expect(normalizeReaction(42)).toBeNull();
		expect(normalizeReaction(undefined)).toBeNull();
	});
});

describe("ReactionsStore", () => {
	it("one pick per reactor: set replaces, clear removes only theirs, repeat is unchanged", () => {
		const { store } = storeAt();
		const key = reactionKey("sess-1", "entry-1");
		expect(store.set(key, { by: "user" }, "👍").changed).toBe(true);
		expect(store.set(key, { by: "user" }, "👍").changed).toBe(false);
		expect(store.set(key, { by: "bot-a", name: "Alice" }, "❤️").entries).toHaveLength(2);
		// Bot replaces its own pick without touching the user's.
		const replaced = store.set(key, { by: "bot-a" }, "😂");
		expect(replaced.entries).toEqual([
			{ emoji: "👍", by: "user", at: expect.any(Number) },
			{ emoji: "😂", by: "bot-a", at: expect.any(Number) },
		]);
		// Clearing a pick that does not exist is a no-op.
		expect(store.set(key, { by: "bot-b" }, null).changed).toBe(false);
		expect(store.set(key, { by: "bot-a" }, null).entries).toHaveLength(1);
	});

	it("toggleUser: same emoji clears, a different one replaces", () => {
		const { store } = storeAt();
		const key = reactionKey("sess-1", "entry-9");
		expect(store.toggleUser(key, "👍").entries.map(e => e.emoji)).toEqual(["👍"]);
		expect(store.toggleUser(key, "❤️").entries.map(e => e.emoji)).toEqual(["❤️"]);
		expect(store.toggleUser(key, "❤️").entries).toEqual([]);
	});

	it("persists across instances and projects per session", () => {
		const { store, file } = storeAt();
		store.set(reactionKey("sess-1", "e1"), { by: "user" }, "👍");
		store.set(reactionKey("sess-1", "e2"), { by: "bot-a" }, "😂");
		store.set(reactionKey("sess-2", "e1"), { by: "user" }, "🙏");
		const reopened = new ReactionsStore(() => file);
		expect(reopened.forSession("sess-1")).toEqual({
			e1: [{ emoji: "👍", by: "user", at: expect.any(Number) }],
			e2: [{ emoji: "😂", by: "bot-a", at: expect.any(Number) }],
		});
		expect(Object.keys(reopened.forSession("sess-2"))).toEqual(["e1"]);
		expect(reopened.forKey(reactionKey("sess-9", "nope"))).toEqual([]);
	});
});

function note(overrides: Partial<ReactionNote> = {}): ReactionNote {
	return {
		id: "note-1",
		sessionId: "sess-1",
		entryId: "assistant:1",
		emoji: "❤️",
		removed: false,
		excerpt: "working on it",
		content: reactionNoteContent("❤️", "working on it"),
		at: 100,
		...overrides,
	};
}

describe("ReactionNotesStore", () => {
	it("persists pending notes per session across instances; corrupt/missing reads empty", () => {
		const dir = mkdtempSync(join(tmpdir(), "reaction-notes-"));
		dirs.push(dir);
		const file = join(dir, "reaction-notes.json");
		const store = new ReactionNotesStore(() => file);
		expect(store.forSession("sess-1")).toEqual([]);
		store.append(note());
		store.append(note({ id: "note-2", sessionId: "sess-2", removed: true, emoji: "😂" }));
		const reopened = new ReactionNotesStore(() => file);
		expect(reopened.forSession("sess-1").map(n => n.id)).toEqual(["note-1"]);
		expect(reopened.forSession("sess-2").map(n => [n.id, n.removed])).toEqual([["note-2", true]]);
		// Re-appending the same id replaces instead of duplicating.
		reopened.append(note({ excerpt: "updated", content: reactionNoteContent("❤️", "updated") }));
		expect(reopened.forSession("sess-1")).toHaveLength(1);
		expect(reopened.forSession("sess-1")[0]!.excerpt).toBe("updated");
		// Removing the last note drops the session key.
		reopened.removeMany("sess-1", ["note-1"]);
		expect(reopened.forSession("sess-1")).toEqual([]);
		writeFileSync(file, "{not json");
		expect(new ReactionNotesStore(() => file).forSession("sess-2")).toEqual([]);
	});

	it("formats add/change/remove notes and keeps the noteId in details", () => {
		expect(reactionNoteContent("❤️", "working on it")).toBe("(The user reacted ❤️ to your message “working on it”.)");
		expect(reactionNoteContent(undefined, "working on it")).toBe(
			"(The user removed their reaction from your message “working on it”.)",
		);
		expect(reactionNoteContent("❤️", "")).toBe("(The user reacted ❤️ to your message.)");
		expect(reactionNoteDetails(note())).toEqual({
			entryId: "assistant:1",
			emoji: "❤️",
			noteId: "note-1",
		});
		expect(reactionNoteDetails(note({ id: "n2", removed: true, emoji: "😂" }))).toEqual({
			entryId: "assistant:1",
			emoji: "😂",
			removed: true,
			noteId: "n2",
		});
	});

	it("appends pending notes into a transcript manager idempotently", () => {
		const dir = mkdtempSync(join(tmpdir(), "reaction-notes-"));
		dirs.push(dir);
		const store = new ReactionNotesStore(() => join(dir, "reaction-notes.json"));
		const entries: Array<{ type: string; customType?: string; details?: unknown; content?: string }> = [];
		const manager = {
			getEntries: () => entries,
			appendCustomMessageEntry: (
				customType: string | undefined,
				content: string | undefined,
				_display: boolean | undefined,
				details?: unknown,
			) => {
				entries.push({ type: "custom_message", customType, content, details });
				return `entry-${entries.length}`;
			},
		};
		store.append(note());
		store.append(note({ id: "note-2", emoji: "😂", excerpt: "", content: reactionNoteContent("😂", "") }));
		expect(appendPendingReactionNotesToManager(store, "sess-1", manager)).toEqual(["note-1", "note-2"]);
		expect(entries.map(entry => entry.content)).toEqual([
			"(The user reacted ❤️ to your message “working on it”.)",
			"(The user reacted 😂 to your message.)",
		]);
		expect(store.forSession("sess-1")).toEqual([]);
		// Replaying a note after a crash (already in the transcript) only clears it.
		store.append(note());
		expect(appendPendingReactionNotesToManager(store, "sess-1", manager)).toEqual(["note-1"]);
		expect(entries).toHaveLength(2);
		expect(store.forSession("sess-1")).toEqual([]);
	});
});
