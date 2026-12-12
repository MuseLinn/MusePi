/**
 * A bot's face grammar, pinned.
 *
 * `BotIdentity.avatar` is one short string and three surfaces read it — the
 * lane, the room capsule and the settings preview. The rules that matter are
 * the ones a wrong read would break silently: a bot that never chose a face
 * must look exactly as it did before faces existed, an unknown preset must not
 * blank the avatar, and a `preset:seed` pair must keep both halves.
 */
import { describe, expect, test } from "bun:test";
import { botFace } from "@musepi/client-core/src/lib/bot-face";

const KNOWN = ["orbs", "pet", "hex", "spark", "punk", "aora"];

describe("botFace", () => {
	test("a bot that never chose a face follows the app-wide one, seeded on its id", () => {
		// The pre-faces behaviour, which every existing identity relies on.
		expect(botFace({ id: "marvin" }, KNOWN)).toEqual({ seed: "marvin" });
		expect(botFace({ id: "marvin", avatar: "" }, KNOWN)).toEqual({ seed: "marvin" });
		expect(botFace({ id: "marvin", avatar: "   " }, KNOWN)).toEqual({ seed: "marvin" });
	});

	test("a bare preset id selects that face and seeds it on the id", () => {
		// One bot per face is the common case, and it must still look stable.
		expect(botFace({ id: "marvin", avatar: "aora" }, KNOWN)).toEqual({ preset: "aora", seed: "marvin" });
	});

	test("preset:seed keeps both halves", () => {
		expect(botFace({ id: "marvin", avatar: "punk:abc" }, KNOWN)).toEqual({ preset: "punk", seed: "abc" });
	});

	test("an empty seed after the colon falls back to the id", () => {
		// `punk:` is what clearing the seed field writes; it must not become a
		// face seeded on the empty string, which renders one shared individual.
		expect(botFace({ id: "marvin", avatar: "punk:" }, KNOWN)).toEqual({ preset: "punk", seed: "marvin" });
	});

	test("an unknown preset never blanks the avatar", () => {
		// A build that stopped shipping a preset must not erase a bot's face into
		// nothing: the whole string becomes the seed of the app-wide shape, which
		// is exactly how a pre-faces identity behaves.
		expect(botFace({ id: "marvin", avatar: "retired-face" }, KNOWN)).toEqual({ seed: "retired-face" });
		// The colon form of an unknown preset is not split: the head names no
		// face, so the whole value seeds the default.
		expect(botFace({ id: "marvin", avatar: "retired-face:x" }, KNOWN)).toEqual({ seed: "retired-face:x" });
	});

	test("aora/shape names a concrete Aora body and keeps the id as the seed", () => {
		expect(botFace({ id: "marvin", avatar: "aora/blob" }, KNOWN)).toEqual({
			preset: "aora",
			style: "blob",
			seed: "marvin",
		});
		expect(botFace({ id: "marvin", avatar: "aora/blob:notes" }, KNOWN)).toEqual({
			preset: "aora",
			style: "blob",
			seed: "notes",
		});
	});

	test("pet/style names an r22 companion body and keeps the id as the seed", () => {
		expect(botFace({ id: "marvin", avatar: "pet" }, KNOWN)).toEqual({ preset: "pet", seed: "marvin" });
		expect(botFace({ id: "marvin", avatar: "pet/heart" }, KNOWN)).toEqual({
			preset: "pet",
			style: "heart",
			seed: "marvin",
		});
		expect(botFace({ id: "marvin", avatar: "pet/capsule:notes" }, KNOWN)).toEqual({
			preset: "pet",
			style: "capsule",
			seed: "notes",
		});
	});

	test("photo names the uploaded-picture face, seeded or not", () => {
		// `photo` is not a shipped preset — surfaces fetch the image by bot id —
		// so it must resolve before the known-preset check, seeded on the id.
		expect(botFace({ id: "marvin", avatar: "photo" }, KNOWN)).toEqual({ preset: "photo", seed: "marvin" });
		expect(botFace({ id: "marvin", avatar: "photo:abc" }, KNOWN)).toEqual({ preset: "photo", seed: "abc" });
	});

	test("the id is the seed when the chosen face carries none", () => {
		// Two bots on the same face must still be told apart by their own seed.
		const a = botFace({ id: "a", avatar: "hex" }, KNOWN);
		const b = botFace({ id: "b", avatar: "hex" }, KNOWN);
		expect(a.preset).toBe(b.preset);
		expect(a.seed).not.toBe(b.seed);
	});
});
