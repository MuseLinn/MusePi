import { describe, expect, it } from "bun:test";
import { AORA_BODY_IDS } from "@musepi/client-core/src/lib/aora-bodies";
import {
	BOT_TINTS,
	encodeBotAvatar,
	matchingTint,
	sameTint,
	tintFromText,
} from "@musepi/client-core/src/lib/bot-tints";
import { listBodies } from "@musepi/client-core/src/lib/companion-body";
import { PET_BODY_IDS } from "@musepi/client-core/src/lib/pet-bodies";
import {
	AORA_BODY_IDS as TOOL_AORA_BODY_IDS,
	BOT_TINTS as TOOL_BOT_TINTS,
	PET_BODY_IDS as TOOL_PET_BODY_IDS,
} from "@musepi/pi-coding-agent/bots/look";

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

	it("writes an r22 companion body as pet/style, and omits the default sphere", () => {
		expect(encodeBotAvatar("pet", "hagen", "hagen", "heart")).toBe("pet/heart");
		expect(encodeBotAvatar("pet", "notes", "hagen", "capsule")).toBe("pet/capsule:notes");
		expect(encodeBotAvatar("pet", "hagen", "hagen", "sphere")).toBe("pet");
		expect(encodeBotAvatar("pet", "hagen", "hagen")).toBe("pet");
	});

	it("shares the colour, Aora and r22 catalogues with the model-facing tool", () => {
		expect([...BOT_TINTS]).toEqual([...TOOL_BOT_TINTS]);
		expect([...AORA_BODY_IDS]).toEqual([...TOOL_AORA_BODY_IDS]);
		expect([...PET_BODY_IDS]).toEqual([...TOOL_PET_BODY_IDS]);
		expect([...PET_BODY_IDS]).toEqual(listBodies());
	});
});
