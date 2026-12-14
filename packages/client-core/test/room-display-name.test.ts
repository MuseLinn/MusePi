import { describe, expect, test } from "bun:test";
import { t } from "../src/i18n/index.js";
import { roomDisplayName, viewerFirstMembers } from "../src/lib/room-settings";

/**
 * A DM room's stored name was written from its initiator's side ("我 ↔ 对方").
 * The rendered title flips with the viewing bot; without a viewer context
 * (cold restore) it falls back to the neutral member-name join and the
 * stored name is never rewritten.
 */
const members = [
	{ id: "hagen", name: "Hagen" },
	{ id: "leo", name: "Leo" },
];
const dm = { name: "我 ↔ Leo", dm: true, memberIds: ["hagen", "leo"] };

describe("roomDisplayName", () => {
	test("flips to the viewer's side from either bot's chat", () => {
		expect(roomDisplayName(dm, members, "hagen")).toBe(`${t("agents.directMessageSelf")} ↔ Leo`);
		expect(roomDisplayName(dm, members, "leo")).toBe(`${t("agents.directMessageSelf")} ↔ Hagen`);
	});

	test("no viewer context falls back to the member-name join, never the stored self name", () => {
		expect(roomDisplayName(dm, members, undefined)).toBe("Hagen、Leo");
		expect(roomDisplayName(dm, members, null)).toBe("Hagen、Leo");
	});

	test("a viewer who is not a member gets no flip", () => {
		expect(roomDisplayName(dm, members, "outsider")).toBe("Hagen、Leo");
	});

	test("an ordinary group's stored name is untouched, viewer or not", () => {
		const group = { name: "设计组", dm: false, memberIds: ["hagen", "leo"] };
		expect(roomDisplayName(group, members, "hagen")).toBe("设计组");
		expect(roomDisplayName(group, members, undefined)).toBe("设计组");
	});

	test("a DM whose peer was deleted titles as a chat with a deleted bot (#W260)", () => {
		const lone = { name: "我 ↔ Leo", dm: true, memberIds: ["leo"] };
		const onlyLeo = [{ id: "leo", name: "Leo" }];
		expect(roomDisplayName(lone, onlyLeo, "leo")).toBe(t("agents.dmDeletedPeerTitle"));
		expect(roomDisplayName(lone, onlyLeo, undefined)).toBe(t("agents.dmDeletedPeerTitle"));
		// Member-missing fallbacks stay safe for the order helper too.
		expect(viewerFirstMembers(onlyLeo, "leo").map(m => m.id)).toEqual(["leo"]);
	});

	test("a nameless room joins member names", () => {
		expect(roomDisplayName({ name: "  ", dm: false, memberIds: ["hagen", "leo"] }, members)).toBe("Hagen、Leo");
	});
});

describe("viewerFirstMembers (#W219)", () => {
	const trio = [...members, { id: "dan", name: "Dan" }];

	test("leads a DM pair with the viewer from either side", () => {
		expect(viewerFirstMembers(members, "leo").map(m => m.id)).toEqual(["leo", "hagen"]);
		expect(viewerFirstMembers(members, "hagen").map(m => m.id)).toEqual(["hagen", "leo"]);
	});

	test("keeps stored order without a viewer, for outsiders, and for groups", () => {
		expect(viewerFirstMembers(members, undefined).map(m => m.id)).toEqual(["hagen", "leo"]);
		expect(viewerFirstMembers(members, "outsider").map(m => m.id)).toEqual(["hagen", "leo"]);
		expect(viewerFirstMembers(trio, "leo").map(m => m.id)).toEqual(["hagen", "leo", "dan"]);
	});

	test("does not mutate the input array", () => {
		const input = [...members];
		viewerFirstMembers(input, "leo");
		expect(input.map(m => m.id)).toEqual(["hagen", "leo"]);
	});
});
