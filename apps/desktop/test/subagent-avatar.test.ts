import "./dom-shim";
import { describe, expect, test } from "bun:test";
import { orbStateFromSignals } from "@musepi/client-core/src/lib/agent-signals";
import { subagentSignals } from "@musepi/client-ui-agents/src/client/SubagentAvatar";
import type { AgentSnapshot, SubagentProgressPayload } from "@musepi/pi-wire";

const agent = (status: AgentSnapshot["status"]): AgentSnapshot => ({
	id: "sub-1",
	displayName: "Researcher",
	kind: "sub",
	parentId: "main",
	status,
	hasSessionFile: true,
	createdAt: 1,
	lastActivity: 2,
});

const payload = (progress: Record<string, unknown>): SubagentProgressPayload =>
	({ progress }) as unknown as SubagentProgressPayload;

describe("subagentSignals", () => {
	test("a running tool becomes a tool presence with its activity verb", () => {
		const signals = subagentSignals(agent("running"), payload({ currentTool: "grep", status: "running" }), 10);
		expect(signals).toMatchObject({ phase: "tool", activity: "searching", toolName: "grep", working: true });
	});

	test("a parked approval is attention, not work", () => {
		expect(subagentSignals(agent("running"), payload({ awaitingApproval: true, currentTool: "bash" }))).toMatchObject(
			{
				phase: "awaiting-user",
				approvals: 1,
				toolName: "bash",
			},
		);
	});

	test("completed, failed and parked map to their result/lifecycle states", () => {
		expect(subagentSignals(agent("idle"), payload({ status: "completed" }))).toMatchObject({
			justFinished: true,
			outcome: { kind: "success" },
		});
		expect(subagentSignals(agent("aborted"), payload({ status: "failed" }))).toMatchObject({
			phase: "error",
			toolFailed: true,
		});
		expect(subagentSignals(agent("parked"))).toMatchObject({ phase: "paused" });
		expect(subagentSignals(agent("idle"))).toMatchObject({ phase: "idle" });
	});

	test("the shared orb projection follows the same reading", () => {
		// One projection for every avatar host: the subagent panel no longer
		// keeps a private copy that could disagree with the chat capsule.
		expect(orbStateFromSignals({ approvals: 1 })).toBe("waiting");
		expect(orbStateFromSignals({ phase: "streaming" })).toBe("composing");
		expect(orbStateFromSignals({ phase: "tool", activity: "searching" })).toBe("searching");
		expect(orbStateFromSignals({ phase: "thinking" })).toBe("solving");
		expect(orbStateFromSignals({ phase: "idle" })).toBe("listening");
	});
});
