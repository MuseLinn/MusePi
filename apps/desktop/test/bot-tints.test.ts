import { describe, expect, it } from "bun:test";
import { AORA_BODY_IDS as TOOL_AORA_BODY_IDS, BOT_TINTS as TOOL_BOT_TINTS } from "@musepi/pi-coding-agent/bots/look";
import { AORA_BODY_IDS } from "../src/lib/aora-bodies";
import { BOT_TINTS, encodeBotAvatar, matchingTint, sameTint, tintFromText } from "../src/lib/bot-tints";

describe("bot tints", () => {
	it("offers twelve colours, two rows of six", () => {
		expect(BOT_TINTS).toHaveLength(12);
		expect(new Set(BOT_TINTS).size).toBe(12);
	});

	it("hashes a name to a stable palette entry", () => {
		const first = tintFromText("Hagen");
		expect(BOT_TINTS).toContain(first);
		expect(tintFromText("Hagen")).toBe(first);
		expect(tintFromText("  Hagen  ")).toBe(first);
		expect(tintFromText("Linn")).not.toBe(first);
	});

	it("treats hex case as the same tint", () => {
		expect(sameTint("#EF4444", "#ef4444")).toBe(true);
		expect(matchingTint("#EF4444")).toBe("#ef4444");
		expect(matchingTint("#123456")).toBeUndefined();
	});

	it("writes a face token without repeating the bot's own id as a seed", () => {
		expect(encodeBotAvatar("punk", "hagen", "hagen")).toBe("punk");
		expect(encodeBotAvatar("punk", "notes", "hagen")).toBe("punk:notes");
		expect(encodeBotAvatar(undefined, "hagen", "hagen")).toBe("");
		expect(encodeBotAvatar(undefined, "notes", "hagen")).toBe("notes");
	});

	it("writes an Aora body as aora/shape, and only adds a seed when it is not the id", () => {
		expect(encodeBotAvatar("aora", "hagen", "hagen", "blob")).toBe("aora/blob");
		expect(encodeBotAvatar("aora", "notes", "hagen", "blob")).toBe("aora/blob:notes");
		expect(encodeBotAvatar("aora", "hagen", "hagen")).toBe("aora");
	});

	it("shares the colour and Aora catalogues with the model-facing tool", () => {
		expect([...BOT_TINTS]).toEqual([...TOOL_BOT_TINTS]);
		expect([...AORA_BODY_IDS]).toEqual([...TOOL_AORA_BODY_IDS]);
	});
});
