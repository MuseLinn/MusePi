import { describe, expect, it } from "bun:test";
import * as path from "node:path";
import type { SessionNotification } from "@musepi/pi-utils/acp";
import { resolveAcpDialect } from "../../src/local-agents/acp-dialect";
import { AcpDriver } from "../../src/local-agents/acp-driver";
import { AcpSharedServerPool } from "../../src/local-agents/acp-shared-server";
import { createDaemonPermissionBridge } from "../../src/local-agents/permission-bridge";
import {
	disposeLocalDriversForSession,
	localAgentModel,
	registerLocalAcpDriver,
	type RemoteLocalAgentEvent,
} from "../../src/local-agents/provider";
import { builtinLocalAgent } from "../../src/local-agents/registry";
import type { ClientBridge } from "../../src/session/client-bridge";

const FIXTURE = path.join(import.meta.dir, "fixtures/fake-acp-p0.ts");

function fakeSpec(scenario: string, extraEnv: Record<string, string> = {}) {
	return {
		id: "fake-p0",
		command: "bun",
		args: ["run", FIXTURE],
		env: { FAKE_ACP_SCENARIO: scenario, ...extraEnv },
		cwd: path.dirname(FIXTURE),
	};
}

describe("ACP P0-1: dialect normalization + remote tool/plan forwarding", () => {
	it("normalizes OpenCode rawOutput.metadata output/exit onto shared stdout/exitCode", () => {
		const dialect = resolveAcpDialect("opencode@work");
		expect(dialect).toBeDefined();
		expect(dialect?.defaultEnv?.OPENCODE_ENABLE_QUESTION_TOOL).toBe("false");
		expect(dialect?.defaultEnv?.OPENCODE_CLIENT).toBe("acp");
		expect(builtinLocalAgent("opencode")?.env?.OPENCODE_ENABLE_QUESTION_TOOL).toBe("false");

		const normalized = dialect?.normalizeToolUpdate?.({
			toolCallId: "t-1",
			status: "completed",
			rawOutput: { metadata: { exit: 0, output: "ok" } },
		});
		expect((normalized?.rawOutput as Record<string, unknown>)?.stdout).toBe("ok");
		expect((normalized?.rawOutput as Record<string, unknown>)?.exitCode).toBe(0);
	});

	it("forwards tool_call, tool_call_update (with OpenCode normalization), and plan via onRemoteEvent", async () => {
		const sessionId = `p0-tool-plan-${Date.now()}`;
		const remoteEvents: RemoteLocalAgentEvent[] = [];
		const savedSessions: Array<{ engineId: string; sessionId: string; cwd: string }> = [];

		registerLocalAcpDriver({
			resolveSpec: id => ({
				...fakeSpec("tool-and-plan"),
				id,
			}),
			resolveKind: () => "acp",
			session: { getSessionId: () => sessionId } as never,
			sessionId,
			onRemoteEvent: ev => remoteEvents.push(ev),
			savePersistedSession: info => savedSessions.push(info),
		});

		try {
			const { streamSimple } = await import("@musepi/pi-ai");
			const model = localAgentModel("opencode");
			const s = streamSimple(
				model,
				{ messages: [{ role: "user", content: "run tests", timestamp: Date.now() }] },
				{ sessionId },
			);
			let finalText = "";
			for await (const ev of s) {
				if (ev.type === "text_delta") finalText += ev.delta;
			}
			expect(finalText).toContain("all green");
			expect(savedSessions).toHaveLength(1);
			expect(savedSessions[0]?.sessionId).toBe("fresh-session-1");

			// Plan forwarded as todo_write start -> update -> auto-settled end.
			const planStart = remoteEvents.find(e => e.type === "tool_execution_start" && e.toolName === "todo_write");
			const planUpdate = remoteEvents.find(e => e.type === "tool_execution_update" && e.toolName === "todo_write");
			const planEnd = remoteEvents.find(e => e.type === "tool_execution_end" && e.toolName === "todo_write");
			expect(planStart).toBeDefined();
			expect(planUpdate).toBeDefined();
			expect(planEnd).toBeDefined();
			expect(planUpdate?.type === "tool_execution_update" && planUpdate.partialResult.content[0]?.text).toContain(
				"[x] Inspect tests",
			);

			// Tool call forwarded as bash start -> end with normalized stdout + exitCode.
			const bashStart = remoteEvents.find(e => e.type === "tool_execution_start" && e.toolCallId === "tc-1");
			const bashEnd = remoteEvents.find(e => e.type === "tool_execution_end" && e.toolCallId === "tc-1");
			expect(bashStart?.type === "tool_execution_start" && bashStart.toolName).toBe("bash");
			expect(bashEnd?.type === "tool_execution_end" && bashEnd.isError).toBe(false);
			expect(bashEnd?.type === "tool_execution_end" && bashEnd.result.content[0]?.text).toBe("29 pass, 0 fail");
			expect(bashEnd?.type === "tool_execution_end" && bashEnd.result.details?.exitCode).toBe(0);
		} finally {
			await disposeLocalDriversForSession(sessionId);
		}
	});

	it("persists remote ACP tool calls and plans in Agent history without re-executing locally", async () => {
		const { Agent } = await import("@musepi/pi-agent-core");
		const { type } = await import("@musepi/musepi-type");
		const sessionId = `p0-agent-history-${Date.now()}`;
		let localBashRuns = 0;

		registerLocalAcpDriver({
			resolveSpec: id => ({
				...fakeSpec("tool-and-plan"),
				id,
			}),
			resolveKind: () => "acp",
			session: { getSessionId: () => sessionId } as never,
			sessionId,
		});

		try {
			const agent = new Agent({
				sessionId,
				initialState: {
					model: localAgentModel("opencode"),
					systemPrompt: ["Test"],
					tools: [
						{
							name: "bash",
							label: "bash",
							description: "Should never run locally for ACP tool calls",
							parameters: type({ "command?": "string" }),
							async execute() {
								localBashRuns += 1;
								return { content: [{ type: "text" as const, text: "local" }] };
							},
						},
					],
					messages: [],
				},
			});

			await agent.prompt("run tests");

			expect(localBashRuns).toBe(0);
			const assistant = agent.state.messages.find(m => m.role === "assistant");
			expect(assistant).toBeDefined();
			const toolCalls = (assistant?.role === "assistant" ? assistant.content : []).filter(
				c => c.type === "toolCall",
			);
			expect(toolCalls.some(c => c.type === "toolCall" && c.id === "tc-1" && c.name === "bash")).toBe(true);
			expect(toolCalls.some(c => c.type === "toolCall" && c.name === "todo_write")).toBe(true);

			const toolResults = agent.state.messages.filter(m => m.role === "toolResult");
			const bashResult = toolResults.find(m => m.role === "toolResult" && m.toolCallId === "tc-1");
			const planResult = toolResults.find(m => m.role === "toolResult" && m.toolName === "todo_write");
			expect(bashResult).toBeDefined();
			expect(
				bashResult?.role === "toolResult" && bashResult.content[0]?.type === "text" && bashResult.content[0].text,
			).toBe("29 pass, 0 fail");
			expect(
				bashResult?.role === "toolResult" && (bashResult.details as { exitCode?: number } | undefined)?.exitCode,
			).toBe(0);
			expect(planResult).toBeDefined();
			expect(
				planResult?.role === "toolResult" &&
					Array.isArray((planResult.details as { phases?: unknown[] } | undefined)?.phases),
			).toBe(true);
		} finally {
			await disposeLocalDriversForSession(sessionId);
		}
	});
});

describe("ACP P0-2: session/load resume with replay suppression and fallback", () => {
	it("resumes via session/load, suppresses historical replay chunks, and skips re-sending system instructions", async () => {
		const updates: SessionNotification[] = [];
		const driver = new AcpDriver(
			{
				...fakeSpec("load-resume", { FAKE_ACP_EXPECTED_CWD: path.dirname(FIXTURE) }),
				resumeSessionId: "saved-session-42",
				systemPrompt: "Be concise.",
			},
			{ onUpdate: u => updates.push(u) },
		);
		try {
			const started = await driver.start();
			expect(started.sessionId).toBe("saved-session-42");
			expect(started.resumed).toBe(true);
			expect(driver.resumed).toBe(true);
			// Historical replay from session/load must not leak into live updates.
			const replayTexts = updates
				.map(u => (u.update as { content?: { text?: string } }).content?.text ?? "")
				.join("");
			expect(replayTexts).not.toContain("HISTORICAL_REPLAY_DO_NOT_LEAK");

			await driver.prompt("continue");
			const liveTexts = updates.map(u => (u.update as { content?: { text?: string } }).content?.text ?? "").join("");
			expect(liveTexts).toContain("sid:saved-session-42 instructions:false");
		} finally {
			await driver.dispose();
		}
	});

	it("falls back cleanly to session/new when session/load is refused for another folder", async () => {
		const driver = new AcpDriver({
			...fakeSpec("load-resume", { FAKE_ACP_EXPECTED_CWD: "/some/other/workspace" }),
			id: "opencode",
			resumeSessionId: "saved-session-42",
		});
		try {
			const started = await driver.start();
			expect(started.sessionId).toBe("fresh-session-1");
			expect(started.resumed).toBe(false);
			expect(driver.resumed).toBe(false);
		} finally {
			await driver.dispose();
		}
	});
});

describe("ACP P0-3: elicitation/create form & URL bridge + driver routing", () => {
	it("routes elicitation/create through ClientBridge on both direct and shared-server drivers", async () => {
		const bridge: ClientBridge = {
			capabilities: { requestPermission: true, elicitation: true },
			requestElicitation: async req => {
				expect(req.mode).toBe("form");
				return { action: "accept", content: { env: "prod", confirm: true } };
			},
		};

		// Direct driver
		const directUpdates: SessionNotification[] = [];
		const direct = new AcpDriver(fakeSpec("elicitation"), {
			onUpdate: u => directUpdates.push(u),
			permissionBridge: bridge,
		});
		try {
			await direct.start();
			await direct.prompt("deploy");
			const text = directUpdates
				.map(u => (u.update as { content?: { text?: string } }).content?.text ?? "")
				.join("");
			expect(text).toContain("cap:true");
			expect(text).toContain('"action":"accept"');
			expect(text).toContain('"env":"prod"');
			expect(text).toContain('"confirm":true');
		} finally {
			await direct.dispose();
		}

		// Shared-server pooled driver
		const pool = new AcpSharedServerPool({ idleStopMs: 5_000 });
		const pooledUpdates: SessionNotification[] = [];
		const pooled = new AcpDriver(
			{ ...fakeSpec("elicitation"), sharedServer: true },
			{ onUpdate: u => pooledUpdates.push(u), permissionBridge: bridge, sharedPool: pool },
		);
		try {
			await pooled.start();
			await pooled.prompt("deploy");
			const text = pooledUpdates
				.map(u => (u.update as { content?: { text?: string } }).content?.text ?? "")
				.join("");
			expect(text).toContain("cap:true");
			expect(text).toContain('"env":"prod"');
		} finally {
			await pooled.dispose();
			await pool.closeAll();
		}
	});

	it("createDaemonPermissionBridge handles form fields, companion __other, URL allow/decline, and fail-closed guards", async () => {
		const bridge = createDaemonPermissionBridge({
			getApprovalMode: () => "always-ask",
			approvals: {
				uiContext: {
					select: async (title: string, _options: string[]) =>
						title.includes("https://auth.example.com") ? "Continue" : "Decline",
					input: async () => "42",
					askDialog: async (
						questions: Array<{
							id: string;
							question: string;
							options: Array<{ label: string }>;
							multi?: boolean;
						}>,
					) => ({
						kind: "submit" as const,
						results: questions.map(q => ({
							id: q.id,
							question: q.question,
							options: q.options.map(o => o.label),
							multi: Boolean(q.multi),
							selectedOptions: q.id === "flag" ? ["Yes"] : [q.options[0]?.label ?? ""],
							...(q.id === "env" ? { customInput: "custom-stage" } : {}),
						})),
					}),
				} as never,
			},
		});

		expect(bridge.capabilities.elicitation).toBe(true);

		// Single numeric input via ui.input
		const singleInt = await bridge.requestElicitation?.({
			mode: "form",
			sessionId: "s1",
			message: "Pick retry count",
			requestedSchema: {
				type: "object",
				properties: { retries: { type: "integer", title: "Retries" } },
				required: ["retries"],
			},
		});
		expect(singleInt).toEqual({ action: "accept", content: { retries: 42 } });

		// Multi-field form with companion __other + boolean coercion
		const multiForm = await bridge.requestElicitation?.({
			mode: "form",
			sessionId: "s1",
			message: "Configure deploy",
			requestedSchema: {
				type: "object",
				properties: {
					env: { type: "string", enum: ["staging", "prod"] },
					env__other: { type: "string" },
					flag: { type: "boolean" },
				},
				required: ["env", "flag"],
			},
		});
		expect(multiForm).toEqual({
			action: "accept",
			content: { env: "staging", env__other: "custom-stage", flag: true },
		});

		// Fail-closed when required key is missing from properties
		const invalidReq = await bridge.requestElicitation?.({
			mode: "form",
			sessionId: "s1",
			message: "Broken schema",
			requestedSchema: {
				type: "object",
				properties: { a: { type: "string" } },
				required: ["missing_key"],
			},
		});
		expect(invalidReq).toEqual({ action: "decline" });

		// URL elicitation allows https and rejects javascript:
		const okUrl = await bridge.requestElicitation?.({
			mode: "url",
			sessionId: "s1",
			message: "Sign in",
			url: "https://auth.example.com/oauth",
			elicitationId: "e-1",
		});
		expect(okUrl).toEqual({ action: "accept", content: {} });

		const badUrl = await bridge.requestElicitation?.({
			mode: "url",
			sessionId: "s1",
			message: "Bad link",
			url: "javascript:alert(1)",
			elicitationId: "e-2",
		});
		expect(badUrl).toEqual({ action: "decline" });
	});
});
