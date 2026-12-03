import { describe, expect, it } from "bun:test";
import { agentRoleOf, DEFAULT_AGENT_ROLE } from "./agent-role";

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
});
