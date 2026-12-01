import { describe, expect, it } from "bun:test";
import { roomSpeakerOf } from "./Transcript";

/**
 * A room's line has to say who said it.
 *
 * Several identities share one timeline, so a line with no attribution leaves
 * the reader guessing — which is the whole reason the daemon writes
 * `speakerKind`, `botId` and the bot's name into the entry's `details`. This
 * reads that back, and is tested apart from the renderer because the failure is
 * a data one: a transcript that renders fine while dropping the name looks
 * correct in a screenshot.
 */
describe("roomSpeakerOf", () => {
	it("reads the bot that spoke, and its name", () => {
		expect(roomSpeakerOf({ speakerKind: "bot", botId: "hagen", name: "Hagen" })).toEqual({
			kind: "bot",
			botId: "hagen",
			name: "Hagen",
		});
	});

	it("keeps the person's own line distinguishable", () => {
		// The person's line is drawn with the accent, so the kind has to survive.
		expect(roomSpeakerOf({ speakerKind: "person", name: "林" }).kind).toBe("person");
	});

	it("trims the name rather than printing padding", () => {
		expect(roomSpeakerOf({ speakerKind: "bot", name: "  Hagen  " }).name).toBe("Hagen");
	});

	it("survives details that are missing or the wrong shape", () => {
		// An older transcript, or a hand-edited one, must not throw on render.
		for (const details of [null, undefined, "text", 42, []]) {
			const speaker = roomSpeakerOf(details);
			expect(speaker).toEqual({ kind: "bot", name: "", botId: "" });
		}
	});

	it("treats an unknown kind as a bot", () => {
		// Only "person" is special: anything else in a room is one of the bots,
		// which is the safer default — an unknown speaker does not read as you.
		expect(roomSpeakerOf({ speakerKind: "system", name: "x" }).kind).toBe("bot");
	});
});
