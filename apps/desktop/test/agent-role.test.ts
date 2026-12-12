import "./happy-dom-shim";
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { setLocale } from "@musepi/client-core";
import {
	agentDisplayName,
	agentRoleLabel,
	DEFAULT_AGENT_ROLE,
	toolLaneOf,
	useAgentRole,
} from "@musepi/client-core/src/lib/agent-role";
import { act, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

/**
 * The role contract's readable side. Two strings stay separate:
 *  - the agent's NAME (助手 / a subagent's definition name / 顾问 / a bot's own
 *    name), and
 *  - the LANE tag (编码 / 子代理 / 顾问 / Bot) that rides beside it.
 * Every lane the daemon publishes has a reading, and a lane it may add later
 * falls back to its own name/id instead of disappearing.
 */

beforeEach(() => setLocale("zh-CN"));
afterAll(() => setLocale("en-US"));

describe("agent role readings", () => {
	it("names the workbench lane's agent and tags its coder role", () => {
		expect(agentDisplayName(DEFAULT_AGENT_ROLE)).toBe("助手");
		expect(agentRoleLabel(DEFAULT_AGENT_ROLE)).toBe("编码");
		setLocale("en-US");
		expect(agentDisplayName(DEFAULT_AGENT_ROLE)).toBe("Assistant");
		expect(agentRoleLabel(DEFAULT_AGENT_ROLE)).toBe("Coder");
	});

	it("keeps a subagent's definition name as its name and tags the subagent lane", () => {
		expect(agentDisplayName({ id: "subagent", name: "sonic" })).toBe("sonic");
		expect(agentRoleLabel({ id: "subagent", name: "sonic" })).toBe("子代理");
		// Before the definition name is scanned, the lane label stands in.
		expect(agentDisplayName({ id: "subagent" })).toBe("子代理");
	});

	it("reads an advisor transcript as the advisor, not as the coder", () => {
		expect(agentDisplayName({ id: "advisor" })).toBe("顾问");
		expect(agentRoleLabel({ id: "advisor" })).toBe("顾问");
	});

	it("reads an unknown lane from its own name or id instead of dropping it", () => {
		expect(agentDisplayName({ id: "futurelane", name: "MarsBot" })).toBe("MarsBot");
		expect(agentDisplayName({ id: "futurelane" })).toBe("助手");
		expect(agentRoleLabel({ id: "futurelane", name: "MarsBot" })).toBe("MarsBot");
		expect(agentRoleLabel({ id: "futurelane" })).toBe("futurelane");
	});

	it("names a bot by its own name and tags the bot lane", () => {
		expect(agentDisplayName({ id: "bot", name: "MarsBot" })).toBe("MarsBot");
		expect(agentDisplayName({ id: "bot" })).toBe("Bot");
		expect(agentRoleLabel({ id: "bot" })).toBe("Bot");
	});
});

describe("useAgentRole across a session switch", () => {
	const fakeRpc = (): RpcClient =>
		({
			request: async (method: string, params?: { sessionId?: string }) => {
				if (method !== "session.list") return {};
				const id = params?.sessionId;
				return [{ id, agentRole: id === "bot-1" ? { id: "bot", name: "Kimi" } : { id: "coder" } }];
			},
			addEventListener: () => () => {},
		}) as unknown as RpcClient;

	/** Committed role ids, in render order, tagged with the session asked for. */
	function RoleProbe({ rpc, sessionId, sink }: { rpc: RpcClient; sessionId: string; sink: string[] }) {
		const role = useAgentRole(rpc, sessionId);
		useLayoutEffect(() => {
			sink.push(`${sessionId}:${role.id}`);
		});
		return null;
	}

	it("never reports the previous session's role for the new one", async () => {
		// The transcript derives its lane from this role, so a role carried over
		// from the session just left is not cosmetic: a bot opened from the
		// workbench would lose its lane, and a workbench opened from a bot would
		// keep hiding its cards.
		const sink: string[] = [];
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		const rpc = fakeRpc();
		try {
			await act(async () => {
				root.render(createElement(RoleProbe, { rpc, sessionId: "bot-1", sink }));
			});
			await act(async () => {
				await Promise.resolve();
			});
			await act(async () => {
				root.render(createElement(RoleProbe, { rpc, sessionId: "wb-1", sink }));
			});
			await act(async () => {
				await Promise.resolve();
			});
			// The workbench session must never be rendered under the bot's role.
			expect(sink.filter(entry => entry === "wb-1:bot")).toEqual([]);
			expect(sink.at(-1)).toBe("wb-1:coder");
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});
});

describe("toolLaneOf (the role's transcript lane)", () => {
	it("gives a bot session the bot lane", () => {
		expect(toolLaneOf({ id: "bot", name: "MarsBot" })).toBe("bot");
	});

	it("gives every other lane the workbench", () => {
		// Subagents and advisors are the coding lane's own children, so their
		// transcripts keep the workbench's tool cards.
		expect(toolLaneOf(DEFAULT_AGENT_ROLE)).toBe("workbench");
		expect(toolLaneOf({ id: "subagent", name: "sonic" })).toBe("workbench");
		expect(toolLaneOf({ id: "advisor" })).toBe("workbench");
		// A lane the daemon adds later starts on the workbench, never on the bot's
		// hidden default.
		expect(toolLaneOf({ id: "futurelane", name: "MarsBot" })).toBe("workbench");
	});
});
