import { describe, expect, test } from "bun:test";
import { BOT_REACTION_EMOJI, botReactionFor, toggleBotReaction } from "../src/components/transcript/Transcript";

function fakeStorage(initial?: string): {
	storage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
	values: Map<string, string>;
} {
	const values = new Map<string, string>();
	if (initial !== undefined) values.set("musepi.botReactions.v1", initial);
	return {
		values,
		storage: {
			getItem: key => values.get(key) ?? null,
			setItem: (key, value) => void values.set(key, value),
		},
	};
}

describe("bot reactions (device-local store)", () => {
	test("picking an emoji stores it; picking it again clears it", () => {
		const { storage } = fakeStorage();
		expect(botReactionFor("entry-1", storage)).toBeNull();
		expect(toggleBotReaction("entry-1", "👍", storage)).toBe("👍");
		expect(botReactionFor("entry-1", storage)).toBe("👍");
		expect(toggleBotReaction("entry-1", "👍", storage)).toBeNull();
		expect(botReactionFor("entry-1", storage)).toBeNull();
	});

	test("switching emoji replaces instead of stacking; entries are independent", () => {
		const { storage } = fakeStorage();
		toggleBotReaction("entry-1", "👍", storage);
		expect(toggleBotReaction("entry-1", "❤️", storage)).toBe("❤️");
		toggleBotReaction("entry-2", "🎉", storage);
		expect(botReactionFor("entry-1", storage)).toBe("❤️");
		expect(botReactionFor("entry-2", storage)).toBe("🎉");
	});

	test("corrupt stored JSON reads as no reaction and recovers on write", () => {
		const { storage } = fakeStorage("{not json");
		expect(botReactionFor("entry-1", storage)).toBeNull();
		expect(toggleBotReaction("entry-1", "😂", storage)).toBe("😂");
		expect(botReactionFor("entry-1", storage)).toBe("😂");
	});

	test("the offered set is the four quick reactions", () => {
		expect(BOT_REACTION_EMOJI).toEqual(["👍", "❤️", "😂", "🎉"]);
	});
});
