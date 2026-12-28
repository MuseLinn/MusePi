import { describe, expect, it } from "bun:test";
import { type Agent, type AgentMessage, type AgentTurnEndContext, ThinkingLevel } from "@musepi/pi-agent-core";
import type { AssistantMessage, Model, StopReason, ToolResultMessage } from "@musepi/pi-ai";
import { buildModel } from "@musepi/pi-catalog/build";
import { isPrewalkInternalMessage, PrewalkCoordinator, type PrewalkCoordinatorHost } from "../src/session/prewalk";
import type { ConfiguredThinkingLevel } from "../src/thinking";

function makeModel(provider: string, id: string, name: string): Model {
	return buildModel({
		id,
		name,
		provider,
		api: "openai-completions",
		baseUrl: "https://example.invalid",
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128_000,
		maxTokens: 8_192,
	});
}

function makeAssistantMessage(options: { text?: string; stopReason?: StopReason } = {}): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text: options.text ?? "ok" }],
		api: "openai-completions",
		provider: "p",
		model: "planner",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: options.stopReason ?? "stop",
		timestamp: Date.now(),
	};
}

function makeToolResult(
	toolName: string,
	options: { isError?: boolean; text?: string; details?: Record<string, unknown> } = {},
): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: `call-${toolName}-${Math.random().toString(36).slice(2, 6)}`,
		toolName,
		content: [{ type: "text", text: options.text ?? "ok" }],
		isError: options.isError ?? false,
		details: options.details,
		timestamp: Date.now(),
	};
}

function createHarness(
	initialPlanner: Model,
	executor: Model,
	plannerLevel: ConfiguredThinkingLevel = ThinkingLevel.High,
) {
	let activeModel: Model = initialPlanner;
	let activeLevel: ConfiguredThinkingLevel | undefined = plannerLevel;
	let activeTools = ["read", "grep", "bash", "edit", "write", "ast_edit", "todo"];
	let steeringQueue: AgentMessage[] = [];
	const steered: AgentMessage[] = [];
	const notices: string[] = [];
	const switches: Array<{ model: string; level?: ConfiguredThinkingLevel }> = [];

	const agentState = { messages: [] as AgentMessage[] };
	const agent = {
		state: agentState,
		steer(msg: AgentMessage) {
			steered.push(msg);
			steeringQueue.push(msg);
		},
		peekSteeringQueue() {
			return [...steeringQueue];
		},
		peekFollowUpQueue() {
			return [] as AgentMessage[];
		},
		replaceQueues(nextSteering: AgentMessage[]) {
			steeringQueue = [...nextSteering];
		},
		replaceMessages(next: AgentMessage[]) {
			agentState.messages = next;
		},
	} as unknown as Agent;

	const host: PrewalkCoordinatorHost = {
		agent,
		sessionManager: { getCwd: () => "/tmp/project" } as never,
		model: () => activeModel,
		configuredThinkingLevel: () => activeLevel,
		emitNotice: (_level, message) => notices.push(message),
		setModelTemporary: async (model, thinkingLevel) => {
			activeModel = model;
			activeLevel = thinkingLevel;
			switches.push({ model: `${model.provider}/${model.id}`, level: thinkingLevel });
		},
		setActiveToolsByName: async names => {
			activeTools = [...names];
		},
		getActiveToolNames: () => [...activeTools],
		getEnabledToolNames: () => ["read", "grep", "bash", "edit", "write", "ast_edit", "todo"],
		hasBuiltInTool: () => true,
		getPlanModeState: () => undefined,
		setPlanModeState: () => {},
		getPlanReferencePath: () => "local://PLAN.md",
		setPlanProposalHandler: () => {},
		waitForSessionMessagePersistence: async () => {},
		localProtocolOptions: () => ({}) as never,
	};

	const coordinator = new PrewalkCoordinator(host, {
		prewalk: { target: executor, thinkingLevel: ThinkingLevel.Low, mode: "orchestrator" },
	});

	const turn = (
		toolResults: ToolResultMessage[],
		options: { text?: string; stopReason?: StopReason } = {},
	): AgentTurnEndContext => ({
		message: makeAssistantMessage(options),
		toolResults,
		willContinue: false,
	});

	return {
		coordinator,
		steered,
		notices,
		switches,
		turn,
		getActiveModel: () => activeModel,
		getActiveLevel: () => activeLevel,
		setActiveModel: (model: Model, level?: ConfiguredThinkingLevel) => {
			activeModel = model;
			activeLevel = level;
		},
		getActiveTools: () => [...activeTools],
		getSteeringQueue: () => [...steeringQueue],
		pushExternalSteer: (msg: AgentMessage) => steeringQueue.push(msg),
	};
}

describe("PrewalkCoordinator Antigravity Orchestrator & recovery", () => {
	const planner = makeModel("anthropic", "claude-opus", "Claude Opus");
	const executor = makeModel("deepseek", "deepseek-flash", "DeepSeek Flash");
	const manualModel = makeModel("google", "gemini-pro", "Gemini Pro");

	it("keeps Planner read-only during planning, answers pure Q&A directly, and unlocks tools on idle", async () => {
		const h = createHarness(planner, executor);

		// Prompt start locks edit/write/ast_edit while keeping read/grep/bash/todo
		const ctxMsg = await h.coordinator.prepareTurnForPrompt();
		expect(ctxMsg).toBeDefined();
		expect(isPrewalkInternalMessage(ctxMsg!)).toBe(true);
		expect(h.coordinator.isReadOnlyLocked).toBe(true);
		expect(h.getActiveTools()).not.toContain("edit");
		expect(h.getActiveTools()).not.toContain("write");
		expect(h.getActiveTools()).not.toContain("ast_edit");
		expect(h.getActiveTools()).toContain("read");
		expect(h.getActiveTools()).toContain("bash");

		// Help skill + failed memory lookup does NOT inject a plan
		await h.coordinator.advanceAtTurnEnd(
			[],
			h.turn([
				makeToolResult("read", { details: { path: "skill://musepi-help" }, text: "skill://musepi-help" }),
				makeToolResult("read", { isError: true, details: { path: "memory://root/memory_summary.md" } }),
			]),
		);
		expect(h.steered.length).toBe(0);
		expect(h.switches.length).toBe(0);

		// Final pure reply without handoff unlocks tools cleanly for idle state
		await h.coordinator.advanceAtTurnEnd([], h.turn([], { text: "你好，我是 MusePi。" }));
		expect(h.coordinator.phase).toBe("planner");
		expect(h.coordinator.isReadOnlyLocked).toBe(false);
		expect(h.getActiveTools()).toContain("edit");
		expect(h.getActiveTools()).toContain("write");
		expect(h.steered.length).toBe(0);
		expect(h.coordinator.state).toBeDefined();
	});

	it("runs full 3-stage cycle: Read-Only Plan -> Explicit Handoff -> Explicit Re-plan -> Final Review", async () => {
		const h = createHarness(planner, executor);

		// Stage 1: Read-only planning
		await h.coordinator.prepareTurnForPrompt();
		expect(h.getActiveTools()).not.toContain("edit");

		await h.coordinator.advanceAtTurnEnd(
			[],
			h.turn([], { text: "Plan:\n1. Update src/app.ts\nRe-plan if tests fail.\n<orchestrator-handoff/>" }),
		);
		expect(h.coordinator.phase).toBe("executor");
		expect(h.getActiveModel().id).toBe("deepseek-flash");
		expect(h.getActiveLevel()).toBe(ThinkingLevel.Low);
		expect(h.coordinator.isReadOnlyLocked).toBe(false);
		expect(h.getActiveTools()).toContain("edit");
		expect(h.steered.some(m => "customType" in m && m.customType === "prewalk-executor-handoff")).toBe(true);

		// Stage 2: Executor encounters blocker and explicitly returns to Planner
		await h.coordinator.advanceAtTurnEnd(
			[],
			h.turn([makeToolResult("read")], {
				text: 'Schema differs from plan.\n<orchestrator-replan reason="schema mismatch"/>',
			}),
		);
		expect(h.coordinator.phase).toBe("planner");
		expect(h.getActiveModel().id).toBe("claude-opus");
		expect(h.getActiveLevel()).toBe(ThinkingLevel.High);
		expect(h.coordinator.isReadOnlyLocked).toBe(true);
		expect(h.getActiveTools()).not.toContain("edit");
		expect(h.steered.some(m => "customType" in m && m.customType === "prewalk-replan")).toBe(true);

		// Planner revises plan and hands off again
		await h.coordinator.advanceAtTurnEnd([], h.turn([], { text: "Revised plan.\n<orchestrator-handoff/>" }));
		expect(h.coordinator.phase).toBe("executor");
		expect(h.getActiveTools()).toContain("edit");

		// Executor performs edit and finishes cleanly -> triggers Stage 3 Planner Final Review
		await h.coordinator.advanceAtTurnEnd([], h.turn([makeToolResult("edit", { details: { path: "src/app.ts" } })]));
		await h.coordinator.advanceAtTurnEnd([], h.turn([], { text: "Edits and tests passed." }));
		expect(h.coordinator.phase).toBe("review");
		expect(h.getActiveModel().id).toBe("claude-opus");
		expect(h.coordinator.isReadOnlyLocked).toBe(true);
		expect(h.steered.some(m => "customType" in m && m.customType === "prewalk-final-review")).toBe(true);

		// Planner approves in final review -> finishes cleanly and unlocks tools
		await h.coordinator.advanceAtTurnEnd([], h.turn([], { text: "Verified all changes. Done." }));
		expect(h.coordinator.phase).toBe("planner");
		expect(h.coordinator.isReadOnlyLocked).toBe(false);
		expect(h.getActiveTools()).toContain("edit");
	});

	it("returns to Planner on repeated errors, user steer, and new user prompt", async () => {
		const h = createHarness(planner, executor);

		// Fallback handoff via todo + edit (when read-only wasn't locked)
		await h.coordinator.advanceAtTurnEnd(
			[],
			h.turn([makeToolResult("todo"), makeToolResult("edit", { details: { path: "src/app.ts" } })]),
		);
		expect(h.coordinator.phase).toBe("executor");

		// Two consecutive tool error turns return control to Planner
		await h.coordinator.advanceAtTurnEnd([], h.turn([makeToolResult("bash", { isError: true })]));
		expect(h.coordinator.phase).toBe("executor");
		await h.coordinator.advanceAtTurnEnd([], h.turn([makeToolResult("bash", { isError: true })]));
		expect(h.coordinator.phase).toBe("planner");
		expect(h.getActiveModel().id).toBe("claude-opus");

		// Re-enter executor, test user steer return
		await h.coordinator.advanceAtTurnEnd([], h.turn([], { text: "Plan\n<orchestrator-handoff/>" }));
		expect(h.coordinator.phase).toBe("executor");
		h.coordinator.onUserSteer();
		await h.coordinator.advanceAtTurnEnd([], h.turn([makeToolResult("edit")]));
		expect(h.coordinator.phase).toBe("planner");
		expect(h.getActiveModel().id).toBe("claude-opus");

		// Re-enter executor, test new user prompt return
		await h.coordinator.advanceAtTurnEnd([], h.turn([], { text: "Plan\n<orchestrator-handoff/>" }));
		expect(h.coordinator.phase).toBe("executor");
		await h.coordinator.onUserPrompt();
		expect(h.coordinator.phase).toBe("planner");
		expect(h.getActiveModel().id).toBe("claude-opus");
	});

	it("recovers cleanly on manual abort: restores Planner, unlocks tools, and drops only internal steers", async () => {
		const h = createHarness(planner, executor);
		await h.coordinator.prepareTurnForPrompt();
		await h.coordinator.advanceAtTurnEnd([], h.turn([], { text: "Plan\n<orchestrator-handoff/>" }));
		expect(h.coordinator.phase).toBe("executor");
		expect(h.getActiveModel().id).toBe("deepseek-flash");

		// Queue a user steer alongside the internal prewalk steer
		const userSteer: AgentMessage = { role: "user", content: "hold on", timestamp: Date.now() };
		h.pushExternalSteer(userSteer);
		expect(h.getSteeringQueue().length).toBeGreaterThanOrEqual(2);

		await h.coordinator.onAbort();
		expect(h.coordinator.phase).toBe("planner");
		expect(h.getActiveModel().id).toBe("claude-opus");
		expect(h.getActiveLevel()).toBe(ThinkingLevel.High);
		expect(h.coordinator.isReadOnlyLocked).toBe(false);
		expect(h.getActiveTools()).toContain("edit");
		expect(h.coordinator.state).toBeDefined();
		// Internal prewalk steer dropped; user steer preserved
		expect(h.getSteeringQueue()).toEqual([userSteer]);
	});

	it("does not advance state or inject steering on API error / aborted stopReason", async () => {
		const h = createHarness(planner, executor);
		await h.coordinator.prepareTurnForPrompt();
		await h.coordinator.advanceAtTurnEnd([], h.turn([], { text: "Plan\n<orchestrator-handoff/>" }));
		expect(h.coordinator.phase).toBe("executor");

		const steerCountBefore = h.steered.length;
		// Even if userIntervened was set, an API error must NOT inject prewalk-replan or prewalk-final-review
		h.coordinator.onUserSteer();
		await h.coordinator.advanceAtTurnEnd([], h.turn([], { stopReason: "error", text: "" }));

		expect(h.coordinator.phase).toBe("planner");
		expect(h.getActiveModel().id).toBe("claude-opus");
		expect(h.coordinator.isReadOnlyLocked).toBe(false);
		expect(h.steered.length).toBe(steerCountBefore);
		expect(h.coordinator.state).toBeDefined();
	});

	it("respects manual model and thinking changes instead of overwriting with stale Planner snapshot", async () => {
		const h = createHarness(planner, executor);
		await h.coordinator.prepareTurnForPrompt();
		await h.coordinator.advanceAtTurnEnd([], h.turn([], { text: "Plan\n<orchestrator-handoff/>" }));
		expect(h.coordinator.phase).toBe("executor");

		// User manually switches model mid-execution (mirrors AgentSession.setModel)
		h.setActiveModel(manualModel, ThinkingLevel.Medium);
		await h.coordinator.onManualModelChange(manualModel, ThinkingLevel.Medium);
		expect(h.coordinator.phase).toBe("planner");
		expect(h.coordinator.isReadOnlyLocked).toBe(false);

		// Next prompt & handoff should snapshot the user's new model as Planner
		await h.coordinator.onUserPrompt();
		expect(h.getActiveModel().id).toBe("gemini-pro");

		// Manual thinking change updates saved Planner level
		h.setActiveModel(manualModel, ThinkingLevel.Max);
		h.coordinator.onManualThinkingLevelChange(ThinkingLevel.Max);
		// Disarm while read-only locked restores full tools cleanly
		await h.coordinator.prepareTurnForPrompt();
		expect(h.coordinator.isReadOnlyLocked).toBe(true);
		h.coordinator.disarm();
		expect(h.coordinator.isReadOnlyLocked).toBe(false);
		expect(h.getActiveTools()).toContain("edit");
	});
});
