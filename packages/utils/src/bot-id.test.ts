import { describe, expect, it } from "bun:test";
import { freeBotId, randomUuidV7 } from "./bot-id";

const BOT_UUIDV7_RE = /^bot-[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("freeBotId", () => {
	it("mints a store-safe 40-char bot-UUIDv7 id regardless of display name", () => {
		for (const name of ["Marvin", "  Bot 2  ", "猫猫", ".hidden", "a".repeat(60)]) {
			const id = freeBotId(name, []);
			expect(id).toMatch(BOT_UUIDV7_RE);
			expect(id).toHaveLength(40);
			expect(id.startsWith(".")).toBe(false);
		}
	});

	it("produces unique, non-colliding ids even for identical names", () => {
		const first = freeBotId("Marvin", []);
		const second = freeBotId("Marvin", [first]);
		const third = freeBotId("Marvin", [first, second]);
		expect(new Set([first, second, third]).size).toBe(3);
	});

	it("randomUuidV7 follows RFC 9562 version 7 and variant bits", () => {
		const u = randomUuidV7();
		expect(u).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
	});
});
