import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeReaction, ReactionsStore, reactionKey } from "./reactions";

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
