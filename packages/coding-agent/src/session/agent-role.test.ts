import { describe, expect, it } from "bun:test";
import { agentRoleOf, DEFAULT_AGENT_ROLE, sessionRowTitle } from "./agent-role";

describe("agentRoleOf", () => {
	it("puts a main session in the coder lane", () => {
		expect(agentRoleOf({})).toEqual({ id: "coder" });
		expect(agentRoleOf(null)).toEqual(DEFAULT_AGENT_ROLE);
		expect(agentRoleOf(undefined)).toEqual(DEFAULT_AGENT_ROLE);
	});

	it("falls back to coder for a session recorded before roles existed", () => {
		// A persisted row with no identity facts: no subagent/advisor flag and
		// no agent definition name.
		expect(agentRoleOf({ subagent: false, agentName: undefined })).toEqual({ id: "coder" });
	});

	it("keeps a subagent's own definition name instead of calling it coder", () => {
		expect(agentRoleOf({ subagent: true, agentName: "sonic" })).toEqual({ id: "subagent", name: "sonic" });
	});

	it("still reports a subagent whose definition name has not been scanned", () => {
		expect(agentRoleOf({ subagent: true })).toEqual({ id: "subagent" });
	});

	it("labels an advisor transcript as the advisor, never as coder or a task subagent", () => {
		// The disk scan marks advisor transcripts as both child transcripts and
		// advisor records; the advisor reading wins.
		expect(agentRoleOf({ subagent: true, advisor: true })).toEqual({ id: "advisor" });
		expect(agentRoleOf({ advisor: true, agentName: "sonic" })).toEqual({ id: "advisor" });
	});

	it("puts a bot session in the bot lane and keeps its name", () => {
		expect(agentRoleOf({ bot: true, botName: "Marvin" })).toEqual({ id: "bot", name: "Marvin" });
		expect(agentRoleOf({ bot: true })).toEqual({ id: "bot" });
	});

	it("does not let a bot fact hide an advisor transcript", () => {
		expect(agentRoleOf({ advisor: true, bot: true })).toEqual({ id: "advisor" });
	});

	it("does not hand out the shared default object", () => {
		const role = agentRoleOf({});
		role.id = "advisor";
		expect(DEFAULT_AGENT_ROLE.id).toBe("coder");
		expect(agentRoleOf({}).id).toBe("coder");
	});
});

describe("agentRoleOf: rooms", () => {
	it("names a room as its own lane, with the name and id to reach it", () => {
		// A room's timeline belongs to several bots at once, so reading it as
		// one of them would be wrong about all of them.
		expect(agentRoleOf({ group: true, groupName: "设计组", ownerId: "design" })).toEqual({
			id: "group",
			name: "设计组",
			ownerId: "design",
		});
	});

	it("keeps a room distinct from a bot", () => {
		expect(agentRoleOf({ bot: true, botName: "Hagen" })).toEqual({ id: "bot", name: "Hagen" });
		expect(agentRoleOf({ group: true })).toEqual({ id: "group" });
	});

	it("marks a two-bot direct-message room with dm (W447)", () => {
		expect(agentRoleOf({ group: true, groupName: "我 ↔ Leo", ownerId: "dm-hagen-leo", groupDm: true })).toEqual({
			id: "group",
			name: "我 ↔ Leo",
			ownerId: "dm-hagen-leo",
			dm: true,
		});
		// A plain group room never carries the dm flag, so the tab strip keeps it.
		expect(agentRoleOf({ group: true, groupName: "设计组", ownerId: "design" })).toEqual({
			id: "group",
			name: "设计组",
			ownerId: "design",
		});
	});
});

describe("sessionRowTitle", () => {
	it("prefers the stored title, then the first message", () => {
		expect(sessionRowTitle({ title: "Fix the parser", firstUserMessage: "hello", role: { id: "coder" } })).toBe(
			"Fix the parser",
		);
		expect(sessionRowTitle({ firstUserMessage: "hello", role: { id: "coder" } })).toBe("hello");
	});

	it("falls back to a bot's own name when it has nothing else", () => {
		// The 0.8.0 regression: a bot chat is excluded from the sidebar tree and
		// has no title until it speaks, so every client showed 未命名会话 for a
		// bot that already had a name.
		expect(sessionRowTitle({ role: { id: "bot", name: "Hagen" } })).toBe("Hagen");
	});

	it("always labels a bot row with the bot's name, even over a stored title", () => {
		// Historical bot sessions may still carry an auto/user title on disk;
		// the chat chrome must never surface it as the bot's session title.
		expect(
			sessionRowTitle({
				title: "帮我清理缓存",
				firstUserMessage: "帮我清理缓存",
				role: { id: "bot", name: "Hagen" },
			}),
		).toBe("Hagen");
	});

	it("never renames another lane from its lane name", () => {
		// A coder / subagent / advisor label is the session's own title; using
		// the lane's agent name here would rename real sessions.
		expect(sessionRowTitle({ role: { id: "coder" } })).toBeUndefined();
		expect(sessionRowTitle({ role: { id: "subagent", name: "sonic" } })).toBeUndefined();
		expect(sessionRowTitle({ role: { id: "advisor" } })).toBeUndefined();
		expect(sessionRowTitle({ role: { id: "group", name: "设计组" } })).toBeUndefined();
	});

	it("ignores a blank stored title and a blank bot name", () => {
		expect(sessionRowTitle({ title: "   ", role: { id: "bot", name: "  " } })).toBeUndefined();
		expect(sessionRowTitle({ title: "", firstUserMessage: "", role: { id: "bot" } })).toBeUndefined();
	});
});
