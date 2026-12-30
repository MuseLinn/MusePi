import { describe, expect, it } from "bun:test";
import { type Agent, type AgentMessage, type AgentTurnEndContext, ThinkingLevel } from "@musepi/pi-agent-core";
import type { AssistantMessage, Model, StopReason, ToolResultMessage } from "@musepi/pi-ai";
import { buildModel } from "@musepi/pi-catalog/build";
import { isBashCommandMutating } from "../src/session/orchestrator-guard";
import {
	isPrewalkInternalMessage,
	PrewalkCoordinator,
	type PrewalkCoordinatorHost,
	type PrewalkCoordinatorOptions,
} from "../src/session/prewalk";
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
	extraOptions: Partial<PrewalkCoordinatorOptions> = {},
) {
	let activeModel: Model = initialPlanner;
	let activeLevel: ConfiguredThinkingLevel | undefined = plannerLevel;
	let activeTools = ["read", "grep", "bash", "edit", "write", "ast_edit", "todo"];
	let steeringQueue: AgentMessage[] = [];
	const steered: AgentMessage[] = [];
	const notices: string[] = [];
	const switches: Array<{ model: string; level?: ConfiguredThinkingLevel }> = [];
	const phaseChanges: Array<{ phase?: string; readOnlyLocked?: boolean; enabled: boolean }> = [];
	let mounted = 0;
	let unmounted = 0;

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
		mountOrchestratorTools: async () => {
			mounted += 1;
		},
		unmountOrchestratorTools: async () => {
			unmounted += 1;
		},
		onPhaseChanged: snapshot => {
			phaseChanges.push({
				enabled: snapshot.enabled,
				phase: snapshot.phase,
				readOnlyLocked: snapshot.readOnlyLocked,
			});
		},
	};

	const coordinator = new PrewalkCoordinator(host, {
		prewalk: { target: executor, thinkingLevel: ThinkingLevel.Low, mode: "orchestrator" },
		...extraOptions,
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
		agentState,
		steered,
		notices,
		switches,
		phaseChanges,
		turn,
		getMounted: () => mounted,
		getUnmounted: () => unmounted,
		getActiveModel: () => activeModel,
		getActiveLevel: () => activeLevel,
		setActiveModel: (model: Model, level?: ConfiguredThinkingLevel) => {
			activeModel = model;
			activeLevel = level;
		},
		getSteeringQueue: () => [...steeringQueue],
		pushExternalSteer: (msg: AgentMessage) => steeringQueue.push(msg),
	};
}

describe("PrewalkCoordinator tool-driven Orchestrator & recovery", () => {
	const planner = makeModel("anthropic", "claude-opus", "Claude Opus");
	const executor = makeModel("deepseek", "deepseek-flash", "DeepSeek Flash");
	const manualModel = makeModel("google", "gemini-pro", "Gemini Pro");

	it("keeps Planner read-only via flag (no tool list churn), ignores literal XML tags, and scrubs pure Q&A context", async () => {
		const h = createHarness(planner, executor);

		const ctxMsg = await h.coordinator.prepareTurnForPrompt();
		expect(ctxMsg).toBeDefined();
		expect(isPrewalkInternalMessage(ctxMsg!)).toBe(true);
		expect(h.getMounted()).toBe(1);
		expect(h.coordinator.isReadOnlyLocked).toBe(true);
		h.agentState.messages.push(ctxMsg!);

		// Literal XML tags in prose must NOT trigger a handoff anymore.
		const liveMessages: AgentMessage[] = [ctxMsg!];
		await h.coordinator.advanceAtTurnEnd(
			liveMessages,
			h.turn([], { text: 'Discussing <orchestrator-handoff/> and <orchestrator-replan reason="x"/> literally.' }),
		);
		expect(h.coordinator.phase).toBe("planner");
		expect(h.coordinator.isReadOnlyLocked).toBe(false);
		expect(h.switches.length).toBe(0);
		expect(h.steered.length).toBe(0);
		expect(liveMessages.length).toBe(0);
		expect(h.agentState.messages.length).toBe(0);
	});

	it("runs full 3-stage tool-driven cycle: Handoff -> Re-plan -> Handoff -> Final Review -> Finish", async () => {
		const h = createHarness(planner, executor);

		const ctxMsg = await h.coordinator.prepareTurnForPrompt();
		const liveMessages: AgentMessage[] = ctxMsg ? [ctxMsg] : [];
		h.agentState.messages = [...liveMessages];

		await h.coordinator.advanceAtTurnEnd(
			liveMessages,
			h.turn([makeToolResult("orchestrator_handoff", { details: { action: "handoff", plan: "edit app.ts" } })]),
		);
		expect(h.coordinator.phase).toBe("executor");
		expect(h.coordinator.isReadOnlyLocked).toBe(false);
		expect(h.getActiveModel().id).toBe("deepseek-flash");
		expect(h.getActiveLevel()).toBe(ThinkingLevel.Low);
		expect(liveMessages.some(isPrewalkInternalMessage)).toBe(false);
		expect(h.steered.some(m => "customType" in m && m.customType === "prewalk-executor-handoff")).toBe(true);

		// Executor calls orchestrator_replan tool with reason.
		await h.coordinator.advanceAtTurnEnd(
			liveMessages,
			h.turn([
				makeToolResult("orchestrator_replan", {
					details: { action: "replan", reason: "schema mismatch" },
				}),
			]),
		);
		expect(h.coordinator.phase).toBe("planner");
		expect(h.coordinator.isReadOnlyLocked).toBe(true);
		expect(h.getActiveModel().id).toBe("claude-opus");
		expect(h.getActiveLevel()).toBe(ThinkingLevel.High);
		expect(h.steered.some(m => "customType" in m && m.customType === "prewalk-replan")).toBe(true);

		// Planner hands off again.
		await h.coordinator.advanceAtTurnEnd(
			liveMessages,
			h.turn([makeToolResult("orchestrator_handoff", { details: { action: "handoff", plan: "revised plan" } })]),
		);
		expect(h.coordinator.phase).toBe("executor");

		// Executor mutates workspace and finishes -> triggers Planner Final Review.
		await h.coordinator.advanceAtTurnEnd(
			liveMessages,
			h.turn([makeToolResult("edit", { details: { path: "src/app.ts" } })]),
		);
		await h.coordinator.advanceAtTurnEnd(liveMessages, h.turn([], { text: "Edits and tests passed." }));
		expect(h.coordinator.phase).toBe("review");
		expect(h.coordinator.isReadOnlyLocked).toBe(true);
		expect(h.getActiveModel().id).toBe("claude-opus");
		expect(h.steered.some(m => "customType" in m && m.customType === "prewalk-final-review")).toBe(true);

		// Planner approves in final review -> finishes cleanly.
		await h.coordinator.advanceAtTurnEnd(liveMessages, h.turn([], { text: "Verified all changes. Done." }));
		expect(h.coordinator.phase).toBe("planner");
		expect(h.coordinator.isReadOnlyLocked).toBe(false);
	});

	it("skips Final Review when Executor performed only read-only actions", async () => {
		const h = createHarness(planner, executor);
		await h.coordinator.prepareTurnForPrompt();
		await h.coordinator.advanceAtTurnEnd([], h.turn([makeToolResult("orchestrator_handoff")]));
		expect(h.coordinator.phase).toBe("executor");

		await h.coordinator.advanceAtTurnEnd([], h.turn([makeToolResult("read")]));
		await h.coordinator.advanceAtTurnEnd([], h.turn([], { text: "No changes needed." }));
		expect(h.coordinator.phase).toBe("planner");
		expect(h.coordinator.isReadOnlyLocked).toBe(false);
		expect(h.getActiveModel().id).toBe("claude-opus");
		expect(h.steered.some(m => "customType" in m && m.customType === "prewalk-final-review")).toBe(false);
	});

	it("respects reviewTurnThreshold=0 and stops steering after subagent yield", async () => {
		const h = createHarness(planner, executor, ThinkingLevel.High, { reviewTurnThreshold: 0 });
		await h.coordinator.prepareTurnForPrompt();
		await h.coordinator.advanceAtTurnEnd([], h.turn([makeToolResult("orchestrator_handoff")]));
		expect(h.coordinator.phase).toBe("executor");

		for (let i = 0; i < 8; i++) {
			await h.coordinator.advanceAtTurnEnd([], h.turn([makeToolResult("read")]));
		}
		expect(h.coordinator.phase).toBe("executor");

		const steerCountBeforeYield = h.steered.length;
		await h.coordinator.advanceAtTurnEnd([], h.turn([makeToolResult("yield")]));
		expect(h.coordinator.phase).toBe("executor");
		expect(h.steered.length).toBe(steerCountBeforeYield);
	});

	it("returns to Planner on repeated errors, user steer, and new user prompt", async () => {
		const h = createHarness(planner, executor);
		await h.coordinator.prepareTurnForPrompt();
		await h.coordinator.advanceAtTurnEnd([], h.turn([makeToolResult("orchestrator_handoff")]));
		expect(h.coordinator.phase).toBe("executor");

		await h.coordinator.advanceAtTurnEnd([], h.turn([makeToolResult("bash", { isError: true })]));
		expect(h.coordinator.phase).toBe("executor");
		await h.coordinator.advanceAtTurnEnd([], h.turn([makeToolResult("bash", { isError: true })]));
		expect(h.coordinator.phase).toBe("planner");
		expect(h.getActiveModel().id).toBe("claude-opus");

		await h.coordinator.advanceAtTurnEnd([], h.turn([makeToolResult("orchestrator_handoff")]));
		expect(h.coordinator.phase).toBe("executor");
		h.coordinator.onUserSteer();
		await h.coordinator.advanceAtTurnEnd([], h.turn([makeToolResult("edit")]));
		expect(h.coordinator.phase).toBe("planner");

		await h.coordinator.advanceAtTurnEnd([], h.turn([makeToolResult("orchestrator_handoff")]));
		expect(h.coordinator.phase).toBe("executor");
		await h.coordinator.onUserPrompt();
		expect(h.coordinator.phase).toBe("planner");
	});

	it("recovers cleanly on abort, API error, manual switch, session reset, and async disarm", async () => {
		const h = createHarness(planner, executor);
		await h.coordinator.prepareTurnForPrompt();
		await h.coordinator.advanceAtTurnEnd([], h.turn([makeToolResult("orchestrator_handoff")]));

		const userSteer: AgentMessage = { role: "user", content: "hold on", timestamp: Date.now() };
		h.pushExternalSteer(userSteer);
		await h.coordinator.onAbort();
		expect(h.coordinator.phase).toBe("planner");
		expect(h.coordinator.isReadOnlyLocked).toBe(false);
		expect(h.getActiveModel().id).toBe("claude-opus");
		expect(h.getSteeringQueue()).toEqual([userSteer]);

		// API error does not inject steering.
		await h.coordinator.advanceAtTurnEnd([], h.turn([makeToolResult("orchestrator_handoff")]));
		const steerBeforeErr = h.steered.length;
		h.coordinator.onUserSteer();
		await h.coordinator.advanceAtTurnEnd([], h.turn([], { stopReason: "error", text: "" }));
		expect(h.coordinator.phase).toBe("planner");
		expect(h.steered.length).toBe(steerBeforeErr);

		// preserveArmed=true restores Planner and keeps Orchestrator armed.
		await h.coordinator.advanceAtTurnEnd([], h.turn([makeToolResult("orchestrator_handoff")]));
		await h.coordinator.resetForSessionChange({ preserveArmed: true });
		expect(h.coordinator.phase).toBe("planner");
		expect(h.coordinator.state).toBeDefined();
		expect(h.getActiveModel().id).toBe("claude-opus");

		// Manual model change updates saved Planner snapshot.
		h.setActiveModel(manualModel, ThinkingLevel.Medium);
		await h.coordinator.onManualModelChange(manualModel, ThinkingLevel.Medium);
		expect(h.coordinator.getSnapshot().planner?.id).toBe("gemini-pro");

		// preserveArmed=false disarms and unmounts tools cleanly.
		await h.coordinator.resetForSessionChange({ preserveArmed: false });
		expect(h.coordinator.state).toBeUndefined();
		expect(h.getUnmounted()).toBe(1);

		// Re-arm then await async disarm.
		expect(h.coordinator.arm(executor, ThinkingLevel.Low, "orchestrator", { persist: false })).toBe(true);
		expect(await h.coordinator.disarm({ persist: false })).toBe(true);
		expect(h.coordinator.state).toBeUndefined();
		expect(h.getUnmounted()).toBe(2);
	});

	it("reads review threshold and final-review toggle dynamically from host getters", async () => {
		let reviewInterval = 0;
		const finalReview = false;
		const h = createHarness(planner, executor);
		const dynamicCoordinator = new PrewalkCoordinator(
			{
				agent: {
					state: h.agentState,
					steer: (msg: AgentMessage) => h.steered.push(msg),
					replaceMessages: (next: AgentMessage[]) => {
						h.agentState.messages = next;
					},
				} as unknown as Agent,
				sessionManager: { getCwd: () => "/tmp/project" } as never,
				model: () => h.getActiveModel(),
				configuredThinkingLevel: () => h.getActiveLevel(),
				emitNotice: (_level, message) => h.notices.push(message),
				setModelTemporary: async (model, level) => h.setActiveModel(model, level),
				setActiveToolsByName: async () => {},
				getActiveToolNames: () => ["read", "edit", "write"],
				getEnabledToolNames: () => ["read", "edit", "write"],
				hasBuiltInTool: () => true,
				getPlanModeState: () => undefined,
				setPlanModeState: () => {},
				getPlanReferencePath: () => "local://PLAN.md",
				setPlanProposalHandler: () => {},
				waitForSessionMessagePersistence: async () => {},
				localProtocolOptions: () => ({}) as never,
				getReviewTurnThreshold: () => reviewInterval,
				isFinalReviewEnabled: () => finalReview,
			},
			{ prewalk: { target: executor, thinkingLevel: ThinkingLevel.Low, mode: "orchestrator" } },
		);

		await dynamicCoordinator.prepareTurnForPrompt();
		await dynamicCoordinator.advanceAtTurnEnd([], h.turn([makeToolResult("orchestrator_handoff")]));
		for (let i = 0; i < 4; i++) {
			await dynamicCoordinator.advanceAtTurnEnd([], h.turn([makeToolResult("edit")]));
		}
		expect(dynamicCoordinator.phase).toBe("executor");

		// Raising interval takes effect immediately on the next executor turn.
		reviewInterval = 2;
		await dynamicCoordinator.advanceAtTurnEnd([], h.turn([makeToolResult("edit")]));
		expect(dynamicCoordinator.phase).toBe("planner");

		// Disabling final review skips review even after mutating execution.
		await dynamicCoordinator.advanceAtTurnEnd([], h.turn([makeToolResult("orchestrator_handoff")]));
		reviewInterval = 0;
		await dynamicCoordinator.advanceAtTurnEnd([], h.turn([makeToolResult("edit")]));
		await dynamicCoordinator.advanceAtTurnEnd([], h.turn([], { text: "Done." }));
		expect(dynamicCoordinator.phase).toBe("planner");
		expect(dynamicCoordinator.isReadOnlyLocked).toBe(false);
	});

	it("re-enters read-only Planner for queued user followUp messages only and is idempotent", async () => {
		const h = createHarness(planner, executor);

		// Non-user tail (synthetic/custom) must NOT lock read-only mode.
		const customOnlyTail: AgentMessage[] = [
			makeAssistantMessage({ text: "done" }),
			{ role: "custom", customType: "aside", content: "note", display: false, timestamp: Date.now() },
		];
		await h.coordinator.prepareTurnForQueuedFollowUp(customOnlyTail);
		expect(h.coordinator.isReadOnlyLocked).toBe(false);
		expect(customOnlyTail.length).toBe(2);

		// Trailing user follow-up splices orchestrator context right before the first user msg.
		const userTail: AgentMessage[] = [
			makeAssistantMessage({ text: "review done" }),
			{ role: "user", content: "now refactor foo.ts", timestamp: Date.now() },
		];
		await h.coordinator.prepareTurnForQueuedFollowUp(userTail);
		expect(h.coordinator.isReadOnlyLocked).toBe(true);
		expect(userTail.length).toBe(3);
		expect(userTail[1] && isPrewalkInternalMessage(userTail[1])).toBe(true);
		expect(userTail[2]?.role).toBe("user");

		// Calling again is a no-op (idempotent).
		await h.coordinator.prepareTurnForQueuedFollowUp(userTail);
		expect(userTail.length).toBe(3);
	});

	it("catches in-place sed edits even when -i follows -e expression flags", () => {
		expect(isBashCommandMutating("sed -e 's/a/b/' -i file.ts").mutating).toBe(true);
		expect(isBashCommandMutating("sed -e 's/foo/bar/' file.ts").mutating).toBe(false);
		expect(isBashCommandMutating("perl -e 'print \"info\"' file.ts").mutating).toBe(false);
		expect(isBashCommandMutating("perl -e 's/a/b/' -i file.ts").mutating).toBe(true);
	});
});
