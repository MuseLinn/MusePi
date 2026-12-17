import { afterAll, describe, expect, test } from "bun:test";
import {
	aggregateReactionChips,
	BOT_REACTION_EMOJI,
	botReactionFor,
	botReactionKey,
	reactionChipSummary,
	toggleBotReaction,
} from "../src/components/transcript/Transcript";
import { getLocaleSnapshot, setLocale } from "../src/i18n/index.js";

function fakeStorage(initial?: Record<string, string>): {
	storage: {
		getItem(key: string): string | null;
		setItem(key: string, value: string): void;
		removeItem(key: string): void;
	};
	values: Map<string, string>;
} {
	const values = new Map<string, string>(Object.entries(initial ?? {}));
	return {
		values,
		storage: {
			getItem: key => values.get(key) ?? null,
			setItem: (key, value) => void values.set(key, value),
			removeItem: key => void values.delete(key),
		},
	};
}

const V2 = "musepi.botReactions.v2";
const V1 = "musepi.botReactions.v1";

describe("bot reactions (local multi-toggle store)", () => {
	test("the quick set is the dsbot six plus 👎", () => {
		expect(BOT_REACTION_EMOJI).toEqual(["👍", "👎", "❤️", "😂", "😮", "😢", "🙏"]);
	});

	test("canonical key anchors to the owning session, entry fallback when unknown", () => {
		expect(botReactionKey("session-9", "entry-1")).toBe("session-9:entry-1");
		expect(botReactionKey(null, "entry-1")).toBe("entry-1");
		expect(botReactionKey(undefined, "entry-1")).toBe("entry-1");
		expect(botReactionKey("", "entry-1")).toBe("entry-1");
	});

	test("multiple emojis toggle independently; picking again clears only that one", () => {
		const { storage } = fakeStorage();
		const key = botReactionKey("s1", "entry-1");
		expect(botReactionFor(key, storage)).toEqual([]);
		expect(toggleBotReaction(key, "👍", storage)).toEqual(["👍"]);
		expect(toggleBotReaction(key, "❤️", storage)).toEqual(["👍", "❤️"]);
		expect(botReactionFor(key, storage)).toEqual(["👍", "❤️"]);
		expect(toggleBotReaction(key, "👍", storage)).toEqual(["❤️"]);
		expect(toggleBotReaction(key, "❤️", storage)).toEqual([]);
		expect(botReactionFor(key, storage)).toEqual([]);
	});

	test("entries are independent; invalid picks are ignored, other emojis toggle", () => {
		const { storage } = fakeStorage();
		toggleBotReaction(botReactionKey("s1", "a"), "😂", storage);
		toggleBotReaction(botReactionKey("s1", "b"), "🙏", storage);
		expect(botReactionFor(botReactionKey("s1", "a"), storage)).toEqual(["😂"]);
		expect(botReactionFor(botReactionKey("s1", "b"), storage)).toEqual(["🙏"]);
		// Structural gate (#W373): any single emoji toggles on; multi-grapheme
		// text and plain words are no-ops.
		expect(toggleBotReaction(botReactionKey("s1", "a"), "🎉", storage)).toEqual(["😂", "🎉"]);
		expect(toggleBotReaction(botReactionKey("s1", "a"), "👍👍", storage)).toEqual(["😂", "🎉"]);
		expect(toggleBotReaction(botReactionKey("s1", "a"), "hello", storage)).toEqual(["😂", "🎉"]);
	});

	test("legacy v1 single reactions migrate by bare entry id; invalid ones drop", () => {
		const { storage, values } = fakeStorage({
			[V1]: JSON.stringify({ "entry-1": "👍", "entry-2": "🎉" }),
		});
		const key = botReactionKey("s1", "entry-1");
		// Read folds the legacy pick in…
		expect(botReactionFor(key, storage)).toEqual(["👍"]);
		// …and the next write migrates it to the canonical v2 key, removing v1.
		toggleBotReaction(key, "❤️", storage);
		expect(JSON.parse(values.get(V2) ?? "{}")).toEqual({ "s1:entry-1": ["👍", "❤️"] });
		expect(JSON.parse(values.get(V1) ?? "{}")).toEqual({ "entry-2": "🎉" });
		// 🎉 is structurally valid (#W373): its legacy entry folds in too.
		expect(botReactionFor(botReactionKey("s1", "entry-2"), storage)).toEqual(["🎉"]);
	});

	test("corrupt stored JSON reads as no reaction and recovers on write", () => {
		const { storage } = fakeStorage({ [V2]: "{not json" });
		const key = botReactionKey("s1", "entry-1");
		expect(botReactionFor(key, storage)).toEqual([]);
		expect(toggleBotReaction(key, "😮", storage)).toEqual(["😮"]);
		expect(botReactionFor(key, storage)).toEqual(["😮"]);
	});
});

describe("reaction reactor aggregation and hover text (W464)", () => {
	const initialLocale = getLocaleSnapshot();
	afterAll(() => setLocale(initialLocale));

	test("same emoji from two people collapses into one chip with both reactors", () => {
		const chips = aggregateReactionChips([
			{ emoji: "❤️", by: "xiaoyan", name: "小研" },
			{ emoji: "👍", by: "user" },
			{ emoji: "❤️", by: "user" },
			{ emoji: "😂", by: "leo", name: "Leo" },
		]);
		expect(chips).toEqual([
			{
				emoji: "👍",
				count: 1,
				mine: true,
				reactors: [{ by: "user" }],
			},
			{
				emoji: "❤️",
				count: 2,
				mine: true,
				reactors: [{ by: "user" }, { by: "xiaoyan", name: "小研" }],
			},
			{ emoji: "😂", count: 1, mine: false, reactors: [{ by: "leo", name: "Leo" }] },
		]);
	});

	test("hover text names the reactor(s) and localizes the person in both languages", () => {
		const userOnly = aggregateReactionChips([{ emoji: "😊", by: "user", name: "user" }])[0]!;
		const userAndBot = aggregateReactionChips([
			{ emoji: "😊", by: "xiaoyan", name: "小研" },
			{ emoji: "😊", by: "user" },
		])[0]!;
		const botsOnly = aggregateReactionChips([
			{ emoji: "😊", by: "leo", name: "Leo" },
			{ emoji: "😊", by: "no-name" },
		])[0]!;

		setLocale("zh-CN");
		expect(reactionChipSummary(userOnly)).toBe("你 用 😊 回应了");
		expect(reactionChipSummary(userAndBot)).toBe("你、小研 用 😊 回应了");
		expect(reactionChipSummary(botsOnly)).toBe("Leo、no-name 用 😊 回应了");

		setLocale("en-US");
		expect(reactionChipSummary(userOnly)).toBe("You reacted with 😊");
		expect(reactionChipSummary(userAndBot)).toBe("You, 小研 reacted with 😊");
		expect(reactionChipSummary(botsOnly)).toBe("Leo, no-name reacted with 😊");
	});

	test("a bot reactor without a display name falls back to its id, never an empty label", () => {
		setLocale("zh-CN");
		const chip = aggregateReactionChips([{ emoji: "❤️", by: "hagen" }])[0]!;
		expect(reactionChipSummary(chip)).toBe("hagen 用 ❤️ 回应了");
	});
});
