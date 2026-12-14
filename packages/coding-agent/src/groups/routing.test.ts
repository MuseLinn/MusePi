import { describe, expect, it } from "bun:test";
import { mentionedBotIds, resolveAutoChoice, routeMessage, tagsEveryone } from "./routing";
import type { GroupIdentity } from "./store";

const members = [
	{ id: "hagen", name: "Hagen" },
	{ id: "leo", name: "Leo" },
	{ id: "dan", name: "蛋总" },
];

const room = (responder?: GroupIdentity["responder"]): Pick<GroupIdentity, "memberIds" | "responder"> => ({
	memberIds: members.map(member => member.id),
	...(responder ? { responder } : {}),
});

describe("mentions", () => {
	it("matches a name only at a word boundary", () => {
		// `@Leo` inside `@Leonie` is not a mention of Leo.
		expect(mentionedBotIds("@Leonie 看一下", members)).toEqual([]);
		expect(mentionedBotIds("@Leo 看一下", members)).toEqual(["leo"]);
	});

	it("prefers the longer name when one contains the other", () => {
		const overlapping = [
			{ id: "a", name: "Hagen" },
			{ id: "b", name: "Hagen 统筹" },
		];
		// The longer name owns the mention; the shorter one must not also claim it.
		expect(mentionedBotIds("@Hagen 统筹 你来", overlapping)).toEqual(["b"]);
	});

	it("recognises both spellings of an everyone tag", () => {
		expect(tagsEveryone("@所有人 报个到")).toBe(true);
		expect(tagsEveryone("@everyone standup")).toBe(true);
		expect(tagsEveryone("所有人看一下")).toBe(false);
	});
});

describe("routeMessage", () => {
	it("answers the one bot a line names", () => {
		expect(routeMessage({ group: room(), members, text: "@Leo 修一下构建" })).toEqual({
			kind: "member",
			botId: "leo",
			reason: "mentioned",
		});
	});

	it("asks everyone when a line names several or tags all", () => {
		expect(routeMessage({ group: room(), members, text: "@Leo @Hagen 各看一眼" })).toEqual({
			kind: "everyone",
			reason: "mentioned-all",
		});
		expect(routeMessage({ group: room(), members, text: "@所有人 报个到" })).toEqual({
			kind: "everyone",
			reason: "mentioned-all",
		});
	});

	it("prefers the @ list's explicit picks over parsing the text", () => {
		// The person chose from a list; a stray `@` in the prose must not win.
		expect(routeMessage({ group: room(), members, text: "@Leo 我随便提一句", picked: ["dan"] })).toEqual({
			kind: "member",
			botId: "dan",
			reason: "mentioned",
		});
	});

	it("falls to the room's rule when nothing is named", () => {
		expect(routeMessage({ group: room({ kind: "member", botId: "dan" }), members, text: "早上好" })).toEqual({
			kind: "member",
			botId: "dan",
			reason: "default",
		});
		expect(routeMessage({ group: room({ kind: "everyone" }), members, text: "早上好" })).toEqual({
			kind: "everyone",
			reason: "default",
		});
		// `mentions` means silence unless named — not "ask the first member".
		expect(routeMessage({ group: room({ kind: "mentions" }), members, text: "早上好" })).toEqual({
			kind: "none",
			reason: "no-member",
		});
	});

	it("hands `auto` to the decision service instead of guessing", () => {
		// Routing must not pretend to know what only the decider can answer.
		expect(routeMessage({ group: room({ kind: "auto", fallbackBotId: "leo" }), members, text: "你怎么看" })).toEqual({
			kind: "auto",
			fallbackBotId: "leo",
		});
	});

	it("never routes to a bot outside the room", () => {
		const narrowed = { memberIds: ["leo"], responder: undefined };
		// `Hagen` is a real bot but not a member here, so naming it is not a route.
		expect(routeMessage({ group: narrowed, members, text: "@Hagen 在吗" })).toEqual({
			kind: "member",
			botId: "leo",
			reason: "default",
		});
	});
});

describe("resolveAutoChoice", () => {
	it("accepts the decider's pick when it is a member", () => {
		expect(resolveAutoChoice("dan", members, "leo")).toEqual({ kind: "member", botId: "dan", reason: "mentioned" });
	});

	it("falls back when the decider abstains, errs, or names a stranger", () => {
		// All three are the same fact to the room: no usable answer.
		expect(resolveAutoChoice(null, members, "leo")).toEqual({ kind: "member", botId: "leo", reason: "fallback" });
		expect(resolveAutoChoice("stranger", members, "leo")).toEqual({
			kind: "member",
			botId: "leo",
			reason: "fallback",
		});
		expect(resolveAutoChoice(undefined, members, undefined)).toEqual({
			kind: "member",
			botId: "hagen",
			reason: "fallback",
		});
	});
});

describe("direct rooms", () => {
	const dm = { memberIds: ["hagen", "leo"], dm: true as const };
	// Only the two members are resolvable, as a real direct room's would be.
	const pair = members.filter(member => member.id === "hagen" || member.id === "leo");

	it("always answers with the other member, whatever the text says", () => {
		// A direct room has one possible answer; @-mention or rule would only be
		// a way to get it wrong.
		// `speakingAs` names whose turn it is; the other member answers.
		expect(routeMessage({ group: dm, members: pair, text: "@Hagen 在吗", speakingAs: "hagen" })).toEqual({
			kind: "member",
			botId: "leo",
			reason: "default",
		});
		// No `speakingAs` (the person typed): a two-person room answers with its
		// first member, which is the only other party there is.
		expect(routeMessage({ group: dm, members: pair, text: "随便聊聊" })).toEqual({
			kind: "member",
			botId: "hagen",
			reason: "default",
		});
	});

	it("a single-member DM (peer deleted) answers nobody for the survivor's own posts", () => {
		// #W260: the survivor's room stays as history; its only member
		// posting must not round-trip into a self turn, while a
		// person-typed line still gets the survivor's answer.
		const lone = { memberIds: ["leo"], dm: true as const };
		const leoOnly = members.filter(member => member.id === "leo");
		expect(routeMessage({ group: lone, members: leoOnly, text: "我自己说一句", speakingAs: "leo" })).toEqual({
			kind: "none",
			reason: "no-member",
		});
		expect(routeMessage({ group: lone, members: leoOnly, text: "在吗" })).toEqual({
			kind: "member",
			botId: "leo",
			reason: "default",
		});
	});

	it("is not a direct room when the member count is not two", () => {
		// A `dm` flag on a three-bot room is a mislabel, not a two-person chat.
		expect(routeMessage({ group: { memberIds: ["hagen", "leo", "dan"], dm: true }, members, text: "在吗" })).toEqual({
			kind: "member",
			botId: "hagen",
			reason: "default",
		});
	});
});
