import { describe, expect, test } from "bun:test";
import { companionBotFor } from "../src/lib/companion";

const roster = new Map([
	["kimi", { name: "Kimi", avatar: "punk:notes", color: "#4f7cff" }],
	["nova", { name: "Nova", avatar: "photo" }],
]);

describe("companionBotFor (W445)", () => {
	test("resolves a bot session's identity from the roster", () => {
		const bot = companionBotFor({ id: "bot", name: "Role name", ownerId: "kimi" }, roster);
		expect(bot).toEqual({ id: "kimi", name: "Kimi", avatar: "punk:notes", color: "#4f7cff" });
	});

	test("falls back to the role name and a deterministic tint when the roster lacks the bot", () => {
		const bot = companionBotFor({ id: "bot", name: "Nova", ownerId: "unknown" }, new Map());
		expect(bot?.id).toBe("unknown");
		expect(bot?.name).toBe("Nova");
		expect(bot?.avatar).toBeUndefined();
		expect(typeof bot?.color).toBe("string");
		expect((bot?.color ?? "").length).toBeGreaterThan(0);
	});

	test("carries the fetched photo data URL for a photo face", () => {
		const bot = companionBotFor({ id: "bot", ownerId: "nova" }, roster, {
			nova: "data:image/png;base64,AAAA",
		});
		expect(bot?.avatar).toBe("photo");
		expect(bot?.photoSrc).toBe("data:image/png;base64,AAAA");
	});

	test("leaves workbench, room and nameless sessions without a bot identity", () => {
		expect(companionBotFor({ id: "coder", ownerId: "kimi" }, roster)).toBeUndefined();
		expect(companionBotFor({ id: "group", ownerId: "room-1" }, roster)).toBeUndefined();
		expect(companionBotFor({ id: "bot", ownerId: "ghost" }, roster)).toBeUndefined();
		expect(companionBotFor({ id: "bot", ownerId: "" }, roster)).toBeUndefined();
		expect(companionBotFor(undefined, roster)).toBeUndefined();
	});
});
