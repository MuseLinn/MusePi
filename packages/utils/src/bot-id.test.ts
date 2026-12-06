import { describe, expect, it } from "bun:test";
import { freeBotId } from "./bot-id";

describe("freeBotId", () => {
	it("slugs a display name into the store's id grammar", () => {
		expect(freeBotId("Marvin", [])).toBe("marvin");
		expect(freeBotId("  Bot 2  ", [])).toBe("bot-2");
		// An identity with no latin letters still needs an id.
		expect(freeBotId("猫猫", [])).toBe("bot");
		expect(freeBotId(".hidden", [])).toBe("hidden");
		// The store's own ceiling, so a long name cannot mint an unreadable id.
		expect(freeBotId("a".repeat(60), [])).toHaveLength(40);
	});

	it("suffixes until the id is free instead of reusing an existing identity", () => {
		// `bot.upsert` replaces the whole identity; a reused id would wipe the
		// bot that already owns it.
		expect(freeBotId("Marvin", ["marvin"])).toBe("marvin-2");
		expect(freeBotId("Marvin", ["marvin", "marvin-2"])).toBe("marvin-3");
		// A suffixed id already taken elsewhere does not push the base off.
		expect(freeBotId("Marvin", ["marvin-2"])).toBe("marvin");
	});
});
