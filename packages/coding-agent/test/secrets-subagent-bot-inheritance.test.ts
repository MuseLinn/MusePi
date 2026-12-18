/**
 * W501: a task subagent must act as the same bot as its parent. Credential
 * grants and bash secret injection are scoped by `ToolSession.botId`, so the
 * spawn chain has to carry the parent's bot identity all the way down.
 */
import { describe, expect, it } from "bun:test";
import { toolSessionBotId } from "../src/sdk";
import {
	buildExecutorOptions,
	type EffectiveSubagentPolicy,
	type StructuredSubagentRequest,
} from "../src/task/structured-subagent";
import type { ToolSession } from "../src/tools";

function parentSession(extra: { botId?: string } = {}): ToolSession {
	return {
		cwd: "/work",
		hasUI: false,
		getSessionId: () => "parent-session",
		getAgentId: () => "parent-agent",
		...extra,
	} as unknown as ToolSession;
}

const AGENT = {
	name: "task",
	description: "test",
	systemPrompt: "test",
	source: "bundled",
} as const;

function executorOptionsFor(session: ToolSession) {
	const request = {
		session,
		invocationKind: "task",
		assignment: "do the work",
	} as unknown as StructuredSubagentRequest;
	const policy = {
		discovery: {},
		agentName: "task",
		agent: AGENT,
		effectiveAgent: AGENT,
		schema: { source: "none" },
		planMode: false,
		isIsolated: false,
		mergeMode: "patch",
		applyChanges: false,
		enableLsp: false,
		enableIrc: false,
	} as unknown as EffectiveSubagentPolicy;
	const lease = { sessionFile: null, artifactsDir: "/tmp/artifacts", temporary: true, unregister: undefined };
	return buildExecutorOptions(request, policy, lease as never, "child-1");
}

describe("subagent bot identity inheritance", () => {
	it("toolSessionBotId uses the session's own botId, else the inherited parentBotId", () => {
		expect(toolSessionBotId({ botId: "bot-a" })).toBe("bot-a");
		expect(toolSessionBotId({ parentBotId: "bot-a" })).toBe("bot-a");
		expect(toolSessionBotId({ botId: "bot-a", parentBotId: "bot-b" })).toBe("bot-a");
		expect(toolSessionBotId({})).toBeUndefined();
	});

	it("a structured task spawn forwards the parent's botId as parentBotId", () => {
		expect(executorOptionsFor(parentSession({ botId: "bot-a" })).parentBotId).toBe("bot-a");
		// A user session has no bot identity; the subagent stays unrestricted.
		expect(executorOptionsFor(parentSession()).parentBotId).toBeUndefined();
	});
});
