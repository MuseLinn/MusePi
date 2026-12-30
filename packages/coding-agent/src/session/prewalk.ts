import type { Agent, AgentMessage, AgentToolResult, AgentTurnEndContext } from "@musepi/pi-agent-core";
import { invalidateMessageCache } from "@musepi/pi-agent-core/compaction";
import type { Model, ToolResultMessage } from "@musepi/pi-ai";
import { logger, prompt } from "@musepi/pi-utils";
import type { ModelRegistry } from "../config/model-registry";
import { resolvePrewalkTarget } from "../config/model-resolver";
import type { Settings } from "../config/settings";
import type { LocalProtocolOptions } from "../internal-urls";
import { resolveApprovedPlan } from "../plan-mode/approved-plan";
import { listPlanFiles, readPlanFile } from "../plan-mode/plan-files";
import type { PlanModeState } from "../plan-mode/state";
import orchestratorExecutorPrompt from "../prompts/system/orchestrator-executor.md" with { type: "text" };
import orchestratorFinalReviewPrompt from "../prompts/system/orchestrator-final-review.md" with { type: "text" };
import orchestratorPlannerPrompt from "../prompts/system/orchestrator-planner.md" with { type: "text" };
import orchestratorReplanPrompt from "../prompts/system/orchestrator-replan.md" with { type: "text" };
import planYoloHandoffPrompt from "../prompts/system/plan-yolo-handoff.md" with { type: "text" };
import prewalkChecklistPrompt from "../prompts/system/prewalk-checklist.md" with { type: "text" };
import prewalkContinuePrompt from "../prompts/system/prewalk-continue.md" with { type: "text" };
import prewalkPlanPrompt from "../prompts/system/prewalk-plan.md" with { type: "text" };
import { type ConfiguredThinkingLevel, prewalkWouldBeNoop } from "../thinking";
import { ORCHESTRATOR_HANDOFF_TOOL_NAME, ORCHESTRATOR_REPLAN_TOOL_NAME } from "../tools/orchestrator";
import type { PlanProposalHandler } from "../tools/resolve";
import { ToolError } from "../tools/tool-errors";
import type {
	PersistedPrewalkState,
	PlanYolo,
	Prewalk,
	PrewalkMode,
	PrewalkModelInfo,
	PrewalkPhase,
	PrewalkSnapshot,
} from "./agent-session-types";
import {
	isPrewalkInternalCustomType,
	PREWALK_CHECKLIST_MESSAGE_TYPE,
	PREWALK_CONTINUE_MESSAGE_TYPE,
	PREWALK_EXECUTOR_HANDOFF_MESSAGE_TYPE,
	PREWALK_FINAL_REVIEW_MESSAGE_TYPE,
	PREWALK_ORCHESTRATOR_CONTEXT_MESSAGE_TYPE,
	PREWALK_PLAN_MESSAGE_TYPE,
	PREWALK_REPLAN_MESSAGE_TYPE,
	PREWALK_STATE_CUSTOM_TYPE,
} from "./messages";
import { extractXdevResultMeta, isReadOnlyToolResult } from "./orchestrator-guard";
import type { SessionManager } from "./session-manager";

/** Default consecutive executor tool-error turns before automatically handing back to Planner. */
const DEFAULT_EXECUTOR_CONSECUTIVE_ERROR_THRESHOLD = 2;
/** Default executor turns before triggering a periodic Planner review checkpoint. */
const DEFAULT_EXECUTOR_REVIEW_TURN_THRESHOLD = 6;

const PREWALK_ACTION_TOOLS: Record<string, true> = {
	edit: true,
	write: true,
};
const PLAN_YOLO_HANDOFF_MESSAGE_TYPE = "plan-yolo-handoff";

/** Whether a message is an ephemeral internal Orchestrator steering/context message. */
export function isPrewalkInternalMessage(message: AgentMessage): boolean {
	return message.role === "custom" && isPrewalkInternalCustomType(message.customType);
}

/** Serialize an armed prewalk/orchestrator config into its journal entry shape. */
export function toPersistedPrewalkState(prewalk: Prewalk): PersistedPrewalkState {
	return {
		armed: true,
		mode: prewalk.mode ?? "orchestrator",
		target: `${prewalk.target.provider}/${prewalk.target.id}`,
		...(prewalk.thinkingLevel ? { thinkingLevel: prewalk.thinkingLevel } : {}),
	};
}

function findSuccessfulToolResult(toolResults: ToolResultMessage[], toolName: string): ToolResultMessage | undefined {
	return toolResults.find(result => result.toolName === toolName && !result.isError);
}

function extractReplanReason(result: ToolResultMessage): string {
	const details = result.details;
	if (details && typeof details === "object" && "reason" in details && typeof details.reason === "string") {
		const trimmed = details.reason.trim();
		if (trimmed) return trimmed;
	}
	return "executor requested re-plan";
}

function toModelInfo(model: Model | undefined): PrewalkModelInfo | null {
	if (!model) return null;
	return {
		id: model.id,
		...(model.name ? { name: model.name } : {}),
		...(model.provider ? { provider: model.provider } : {}),
	};
}

/**
 * Whether a completed tool result is the first workspace-mutating action that
 * arms the legacy one-way prewalk hand-off.
 */
function isPrewalkImplementationAction(result: ToolResultMessage): boolean {
	if (!PREWALK_ACTION_TOOLS[result.toolName]) return false;
	const xdev = extractXdevResultMeta(result);
	if (!xdev) return true;
	return xdev.tier === "write" || xdev.tier === "exec";
}

/**
 * Whether a tool result reflects real workspace investigation or task work
 * rather than purely reading internal help/memory metadata.
 */
function isWorkspaceExplorationAction(result: ToolResultMessage): boolean {
	if (result.isError) return false;
	if (result.toolName === "memory" || result.toolName === "memory_search" || result.toolName === "memory_view") {
		return false;
	}
	const details = result.details;
	if (details && typeof details === "object") {
		const pathLike =
			("path" in details && typeof details.path === "string" ? details.path : null) ??
			("uri" in details && typeof details.uri === "string" ? details.uri : null) ??
			("url" in details && typeof details.url === "string" ? details.url : null);
		if (pathLike && /^(?:skill|memory|rule|doc|help):\/\//i.test(pathLike)) return false;
	}
	if (result.toolName === "read") {
		// Inspect only the leading non-empty text chunk instead of joining the
		// full file body just to test a URI scheme prefix.
		for (const part of result.content) {
			if (part.type !== "text") continue;
			const head = part.text.slice(0, 64).trimStart();
			if (!head) continue;
			if (/^(?:skill|memory|rule|doc|help):\/\//i.test(head)) return false;
			break;
		}
	}
	return true;
}

/** Capabilities the prewalk coordinator borrows from its owning session. */
export interface PrewalkCoordinatorHost {
	agent: Agent;
	sessionManager: SessionManager;
	model(): Model | undefined;
	configuredThinkingLevel(): ConfiguredThinkingLevel | undefined;
	emitNotice(level: "info" | "warning" | "error", message: string, source?: string): void;
	setModelTemporary(
		model: Model,
		thinkingLevel?: ConfiguredThinkingLevel,
		options?: { ephemeral?: boolean },
	): Promise<void>;
	setActiveToolsByName(names: string[]): Promise<void>;
	getActiveToolNames(): string[];
	getEnabledToolNames(): string[];
	hasBuiltInTool(name: string): boolean;
	getPlanModeState(): PlanModeState | undefined;
	setPlanModeState(state: PlanModeState | undefined): void;
	getPlanReferencePath(): string;
	setPlanProposalHandler(handler: PlanProposalHandler | null): void;
	waitForSessionMessagePersistence(message: AgentMessage): Promise<void>;
	localProtocolOptions(): LocalProtocolOptions;
	mountOrchestratorTools?(): Promise<void>;
	unmountOrchestratorTools?(): Promise<void>;
	onPhaseChanged?(snapshot: PrewalkSnapshot): void;
	persistPrewalkState?(state: PersistedPrewalkState): void;
	getReviewTurnThreshold?(): number;
	isFinalReviewEnabled?(): boolean;
}

/** Initial state and harness thresholds for prewalk/orchestrator flows. */
export interface PrewalkCoordinatorOptions {
	prewalk?: Prewalk;
	planYolo?: PlanYolo;
	reviewTurnThreshold?: number;
	finalReviewEnabled?: boolean;
	consecutiveErrorThreshold?: number;
}

/** Coordinates bidirectional Planner ⇄ Executor orchestration and automatic plan-yolo handoffs. */
export class PrewalkCoordinator {
	readonly #host: PrewalkCoordinatorHost;
	#prewalk: Prewalk | undefined;
	#phase: PrewalkPhase = "planner";
	#readOnlyActive = false;
	#plannerModel: Model | undefined;
	#plannerThinkingLevel: ConfiguredThinkingLevel | undefined;
	#planInjected = false;
	#continuePending = false;
	#todoSeen = false;
	#executorTurns = 0;
	#executorDidMutate = false;
	#consecutiveErrors = 0;
	#userIntervened = false;
	#reviewTurnThresholdOverride: number | undefined;
	#finalReviewEnabledOverride: boolean | undefined;
	#consecutiveErrorThreshold: number;
	#planYolo: PlanYolo | undefined;
	#planYoloPreviousTools: string[] | undefined;
	#planYoloArmed = false;

	constructor(host: PrewalkCoordinatorHost, options: PrewalkCoordinatorOptions = {}) {
		this.#host = host;
		this.#prewalk = options.prewalk;
		this.#planYolo = options.planYolo;
		this.#reviewTurnThresholdOverride = options.reviewTurnThreshold;
		this.#finalReviewEnabledOverride = options.finalReviewEnabled;
		this.#consecutiveErrorThreshold =
			options.consecutiveErrorThreshold ?? DEFAULT_EXECUTOR_CONSECUTIVE_ERROR_THRESHOLD;
	}

	get #reviewTurnThreshold(): number {
		const value =
			this.#reviewTurnThresholdOverride ??
			this.#host.getReviewTurnThreshold?.() ??
			DEFAULT_EXECUTOR_REVIEW_TURN_THRESHOLD;
		return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : DEFAULT_EXECUTOR_REVIEW_TURN_THRESHOLD;
	}

	get #finalReviewEnabled(): boolean {
		return this.#finalReviewEnabledOverride ?? this.#host.isFinalReviewEnabled?.() ?? true;
	}

	/** Current prewalk execution target, if armed. */
	get state(): Prewalk | undefined {
		return this.#prewalk;
	}

	/** Active phase inside the Planner ⇄ Executor ⇄ Review cycle. */
	get phase(): PrewalkPhase {
		return this.#phase;
	}

	/** Whether read-only enforcement is currently active for planning or review. */
	get isReadOnlyLocked(): boolean {
		return this.#readOnlyActive;
	}

	get #isOrchestrator(): boolean {
		return this.#prewalk?.mode === "orchestrator";
	}

	/** Read-only snapshot exposed to tools, daemon RPC, and UI clients. */
	getSnapshot(): PrewalkSnapshot {
		const prewalk = this.#prewalk;
		if (!prewalk) {
			return { enabled: false, target: null, thinkingLevel: null };
		}
		const mode: PrewalkMode = prewalk.mode ?? "legacy";
		const plannerModel = this.#phase === "planner" ? (this.#host.model() ?? this.#plannerModel) : this.#plannerModel;
		return {
			enabled: true,
			mode,
			phase: this.#phase,
			readOnlyLocked: this.#readOnlyActive,
			planner: toModelInfo(plannerModel),
			target: toModelInfo(prewalk.target),
			thinkingLevel: prewalk.thinkingLevel ?? null,
		};
	}

	#emitPhaseChanged(): void {
		this.#host.onPhaseChanged?.(this.getSnapshot());
	}

	#isNoop(prewalk: Prewalk): boolean {
		return prewalkWouldBeNoop(
			this.#host.model(),
			this.#host.configuredThinkingLevel(),
			prewalk.target,
			prewalk.thinkingLevel,
		);
	}

	#resetCycleCounters(): void {
		this.#phase = "planner";
		this.#readOnlyActive = false;
		this.#planInjected = false;
		this.#continuePending = false;
		this.#todoSeen = false;
		this.#executorTurns = 0;
		this.#executorDidMutate = false;
		this.#consecutiveErrors = 0;
		this.#userIntervened = false;
	}

	#clearPrewalkState(): void {
		this.#prewalk = undefined;
		this.#plannerModel = undefined;
		this.#plannerThinkingLevel = undefined;
		this.#resetCycleCounters();
	}

	#disarmNoop(prewalk: Prewalk): void {
		this.#clearPrewalkState();
		void this.#host.unmountOrchestratorTools?.().catch(() => {});
		this.#emitPhaseChanged();
		this.#host.emitNotice(
			"info",
			`Prewalk: target ${prewalk.target.provider}/${prewalk.target.id} already matches the active model and thinking level; nothing to switch.`,
			"prewalk",
		);
	}

	/** Ensures Orchestrator control tools are mounted before the next planning turn. */
	async ensureToolsMounted(): Promise<void> {
		if (!this.#isOrchestrator) return;
		await this.#host.mountOrchestratorTools?.();
	}

	/**
	 * Synchronously removes any queued internal Orchestrator steering messages so
	 * an abort or error never leaves hidden steers behind to resurrect a run.
	 */
	dropQueuedPrewalkSteers(): number {
		const agent = this.#host.agent as Agent & {
			peekSteeringQueue?: () => readonly AgentMessage[];
			peekFollowUpQueue?: () => readonly AgentMessage[];
			replaceQueues?: (steering: AgentMessage[], followUp: AgentMessage[]) => void;
		};
		if (typeof agent.peekSteeringQueue !== "function" || typeof agent.replaceQueues !== "function") {
			return 0;
		}
		const steering = agent.peekSteeringQueue();
		const kept = steering.filter(message => !isPrewalkInternalMessage(message));
		const removed = steering.length - kept.length;
		if (removed > 0) {
			const followUp = typeof agent.peekFollowUpQueue === "function" ? [...agent.peekFollowUpQueue()] : [];
			agent.replaceQueues(kept, followUp);
		}
		return removed;
	}

	/** Removes superseded internal Prewalk/Orchestrator instructions from live context. */
	#scrubInternalMessages(liveMessages: AgentMessage[]): void {
		for (let index = liveMessages.length - 1; index >= 0; index--) {
			if (!isPrewalkInternalMessage(liveMessages[index]!)) continue;
			invalidateMessageCache(liveMessages[index]!);
			liveMessages.splice(index, 1);
		}
		const stateMessages = this.#host.agent.state.messages;
		const filtered = stateMessages.filter(message => !isPrewalkInternalMessage(message));
		if (filtered.length !== stateMessages.length) {
			this.#host.agent.replaceMessages(filtered);
		}
	}

	/** Transfers control from Planner/Review into the writable Executor phase. */
	async #handoffToExecutor(
		liveMessages: AgentMessage[],
		context: AgentTurnEndContext,
		reason: string,
		useExplicitProtocol: boolean,
	): Promise<void> {
		const prewalk = this.#prewalk;
		if (!prewalk) return;

		await this.#host.waitForSessionMessagePersistence(context.message);
		for (const toolResult of context.toolResults) {
			await this.#host.waitForSessionMessagePersistence(toolResult);
		}
		this.#scrubInternalMessages(liveMessages);

		const target = prewalk.target;
		if (this.#isNoop(prewalk)) {
			this.#disarmNoop(prewalk);
			return;
		}

		if (this.#phase === "planner" || !this.#plannerModel) {
			this.#plannerModel = this.#host.model();
			this.#plannerThinkingLevel = this.#host.configuredThinkingLevel();
		}

		const isOrchestrator = this.#isOrchestrator;
		this.#readOnlyActive = false;
		await this.#host.setModelTemporary(target, prewalk.thinkingLevel, { ephemeral: true });
		if (isOrchestrator) {
			this.#phase = "executor";
			this.#planInjected = false;
			this.#continuePending = false;
			this.#executorTurns = 0;
			this.#executorDidMutate = false;
			this.#consecutiveErrors = 0;
			this.#userIntervened = false;
		} else {
			// Legacy one-way `/prewalk`: stays on target model once handed off.
			this.#clearPrewalkState();
		}
		this.#emitPhaseChanged();
		this.#host.emitNotice("info", `Prewalk: switched to ${target.provider}/${target.id} (${reason}).`, "prewalk");
		this.#host.agent.steer({
			role: "custom",
			customType: useExplicitProtocol ? PREWALK_EXECUTOR_HANDOFF_MESSAGE_TYPE : PREWALK_CHECKLIST_MESSAGE_TYPE,
			content: useExplicitProtocol ? orchestratorExecutorPrompt : prewalkChecklistPrompt,
			attribution: "agent",
			display: false,
			timestamp: Date.now(),
		});
	}

	/** Returns control from the Executor back to the saved Planner model. */
	async #returnToPlanner(
		liveMessages: AgentMessage[] | undefined,
		reason: string,
		options: {
			injectReplan?: boolean;
			injectFinalReview?: boolean;
			lockReadOnly?: boolean;
			silent?: boolean;
		} = {},
	): Promise<void> {
		if (liveMessages) this.#scrubInternalMessages(liveMessages);
		const planner = this.#plannerModel;
		const plannerLevel = this.#plannerThinkingLevel;
		this.#resetCycleCounters();
		this.#phase = options.injectFinalReview ? "review" : "planner";
		this.#readOnlyActive = options.lockReadOnly === true;
		if (planner) {
			await this.#host.setModelTemporary(planner, plannerLevel, { ephemeral: true });
		}
		this.#emitPhaseChanged();
		if (!options.silent && planner) {
			this.#host.emitNotice(
				"info",
				`Prewalk: returned to planner ${planner.provider}/${planner.id} (${reason}).`,
				"prewalk",
			);
		}
		if (options.injectReplan) {
			this.#host.agent.steer({
				role: "custom",
				customType: PREWALK_REPLAN_MESSAGE_TYPE,
				content: orchestratorReplanPrompt,
				attribution: "agent",
				display: false,
				timestamp: Date.now(),
			});
		} else if (options.injectFinalReview) {
			this.#host.agent.steer({
				role: "custom",
				customType: PREWALK_FINAL_REVIEW_MESSAGE_TYPE,
				content: orchestratorFinalReviewPrompt,
				attribution: "agent",
				display: false,
				timestamp: Date.now(),
			});
		}
	}

	/**
	 * Safe cleanup when a turn ends due to manual abort or provider/runtime error:
	 * never advances the state machine, never injects steering, restores Planner
	 * model, unlocks read-only mode, and keeps Orchestrator armed for the next prompt.
	 */
	async #recoverFromAbnormalStop(reason: string): Promise<void> {
		this.dropQueuedPrewalkSteers();
		const wasActive = this.#phase === "executor" || this.#phase === "review" || this.#readOnlyActive;
		const planner = this.#phase === "executor" || this.#phase === "review" ? this.#plannerModel : undefined;
		const plannerLevel = this.#plannerThinkingLevel;
		this.#resetCycleCounters();
		if (planner) {
			await this.#host.setModelTemporary(planner, plannerLevel, { ephemeral: true });
		}
		if (wasActive) this.#emitPhaseChanged();
		if (planner) {
			this.#host.emitNotice(
				"info",
				`Prewalk: restored planner ${planner.provider}/${planner.id} after ${reason}.`,
				"prewalk",
			);
		}
	}

	/**
	 * Called when the user submits a new prompt: always hand control back to
	 * the Planner so new requirements or follow-up questions start on the
	 * planning model.
	 */
	async onUserPrompt(): Promise<void> {
		if (!this.#prewalk) return;
		this.dropQueuedPrewalkSteers();
		if (this.#phase !== "planner" || this.#readOnlyActive) {
			await this.#returnToPlanner(undefined, "new user prompt", { silent: false });
		}
	}

	/**
	 * Called before a user prompt runs to enter Orchestrator's read-only planning
	 * phase, mount control tools, and provide ephemeral Planner instructions.
	 */
	async prepareTurnForPrompt(): Promise<AgentMessage | undefined> {
		const prewalk = this.#prewalk;
		if (!prewalk || !this.#isOrchestrator || this.#phase !== "planner") return undefined;
		if (this.#isNoop(prewalk)) return undefined;
		if (this.#host.getPlanModeState()?.enabled === true) return undefined;

		this.#plannerModel = this.#host.model();
		this.#plannerThinkingLevel = this.#host.configuredThinkingLevel();
		await this.ensureToolsMounted();
		this.#readOnlyActive = true;
		this.#emitPhaseChanged();
		return {
			role: "custom",
			customType: PREWALK_ORCHESTRATOR_CONTEXT_MESSAGE_TYPE,
			content: orchestratorPlannerPrompt,
			attribution: "agent",
			display: false,
			timestamp: Date.now(),
		};
	}

	/**
	 * Re-enter read-only Planner mode when a queued `followUp` user message
	 * starts a new logical turn inside `agent-loop` (bypassing `prompt()` setup).
	 */
	async prepareTurnForQueuedFollowUp(liveMessages: AgentMessage[]): Promise<void> {
		if (!this.#prewalk || !this.#isOrchestrator || this.#phase !== "planner" || this.#readOnlyActive) return;
		let firstUserIndex = -1;
		for (let i = liveMessages.length - 1; i >= 0; i--) {
			const msg = liveMessages[i]!;
			if (msg.role === "assistant") break;
			if (msg.role === "custom" && msg.customType === PREWALK_ORCHESTRATOR_CONTEXT_MESSAGE_TYPE) return;
			if (msg.role === "user") firstUserIndex = i;
		}
		if (firstUserIndex === -1) return;
		const contextMessage = await this.prepareTurnForPrompt();
		if (contextMessage) {
			liveMessages.splice(firstUserIndex, 0, contextMessage);
		}
	}

	/**
	 * Called when the user steers/interrupts mid-run (never for `followUp`):
	 * mark intervention so the next turn boundary returns control to the Planner.
	 */
	onUserSteer(): void {
		if (!this.#prewalk || this.#phase !== "executor") return;
		this.#userIntervened = true;
	}

	/**
	 * Called when `AgentSession.abort()` settles: restore Planner model and clear
	 * transient cycle state without injecting follow-up steers.
	 */
	async onAbort(): Promise<void> {
		if (!this.#prewalk && !this.#readOnlyActive) return;
		await this.#recoverFromAbnormalStop("abort");
	}

	/**
	 * Called when the user manually changes the active model: treat the new model
	 * as the authoritative Planner so returning never overwrites user choice.
	 */
	async onManualModelChange(
		model: Model | undefined,
		thinkingLevel: ConfiguredThinkingLevel | undefined,
	): Promise<void> {
		if (!this.#prewalk) return;
		this.#plannerModel = model;
		this.#plannerThinkingLevel = thinkingLevel;
		if (this.#phase !== "planner" || this.#readOnlyActive) {
			this.dropQueuedPrewalkSteers();
			this.#resetCycleCounters();
			this.#emitPhaseChanged();
		}
	}

	/** Keeps saved Planner thinking level synced with manual adjustments. */
	onManualThinkingLevelChange(thinkingLevel: ConfiguredThinkingLevel | undefined): void {
		if (!this.#prewalk) return;
		this.#plannerThinkingLevel = thinkingLevel;
	}

	/**
	 * Reset transient cycle state across session transitions (`newSession`,
	 * `switchSession`, `fork`, `resetSessionContext`).
	 */
	async resetForSessionChange(options: { preserveArmed: boolean }): Promise<void> {
		this.dropQueuedPrewalkSteers();
		const wasExecuting = this.#phase === "executor" || this.#phase === "review";
		const restorePlanner = options.preserveArmed && wasExecuting ? this.#plannerModel : undefined;
		const restoreLevel = this.#plannerThinkingLevel;
		if (!options.preserveArmed) {
			const hadPrewalk = this.#prewalk !== undefined || this.#readOnlyActive;
			this.#clearPrewalkState();
			await this.#host.unmountOrchestratorTools?.();
			if (hadPrewalk) this.#emitPhaseChanged();
			return;
		}
		this.#resetCycleCounters();
		if (restorePlanner) {
			await this.#host.setModelTemporary(restorePlanner, restoreLevel, { ephemeral: true });
		}
		this.#plannerModel = this.#host.model();
		this.#plannerThinkingLevel = this.#host.configuredThinkingLevel();
		if (this.#prewalk) this.#emitPhaseChanged();
	}

	/** Advances the Planner ⇄ Executor ⇄ Review cycle at a completed assistant-turn boundary. */
	async advanceAtTurnEnd(liveMessages: AgentMessage[], context: AgentTurnEndContext | undefined): Promise<void> {
		const prewalk = this.#prewalk;
		if (!prewalk || context?.message.role !== "assistant") return;

		// Never advance orchestration or inject steering after an aborted or errored turn.
		if (context.message.stopReason === "aborted" || context.message.stopReason === "error") {
			await this.#recoverFromAbnormalStop(context.message.stopReason);
			return;
		}

		// Subagent terminal signal: never steer replan or final-review after `yield`.
		if (findSuccessfulToolResult(context.toolResults, "yield")) {
			return;
		}

		const hasToolResults = context.toolResults.length > 0;

		// ── Phase 2: Executor loop with explicit & heuristic return to Planner ──
		if (this.#phase === "executor") {
			this.#executorTurns += 1;
			if (context.toolResults.some(result => !isReadOnlyToolResult(result))) {
				this.#executorDidMutate = true;
			}
			const turnHadErrors = context.toolResults.some(result => result.isError);
			if (turnHadErrors) {
				this.#consecutiveErrors += 1;
			} else if (hasToolResults) {
				this.#consecutiveErrors = 0;
			}

			const replanResult = findSuccessfulToolResult(context.toolResults, ORCHESTRATOR_REPLAN_TOOL_NAME);
			if (replanResult) {
				await this.#returnToPlanner(liveMessages, `executor re-plan: ${extractReplanReason(replanResult)}`, {
					injectReplan: true,
					lockReadOnly: true,
				});
				return;
			}
			if (this.#userIntervened) {
				await this.#returnToPlanner(liveMessages, "user intervened mid-execution", {
					injectReplan: true,
					lockReadOnly: true,
				});
				return;
			}
			if (this.#consecutiveErrors >= this.#consecutiveErrorThreshold) {
				await this.#returnToPlanner(liveMessages, "repeated execution errors", {
					injectReplan: true,
					lockReadOnly: true,
				});
				return;
			}
			if (this.#reviewTurnThreshold > 0 && hasToolResults && this.#executorTurns >= this.#reviewTurnThreshold) {
				await this.#returnToPlanner(liveMessages, "periodic review checkpoint", {
					injectReplan: true,
					lockReadOnly: true,
				});
				return;
			}
			if (!hasToolResults) {
				if (this.#executorDidMutate && this.#finalReviewEnabled) {
					await this.#returnToPlanner(liveMessages, "final review", {
						injectFinalReview: true,
						lockReadOnly: true,
					});
				} else {
					await this.#returnToPlanner(liveMessages, "execution complete", { silent: true });
				}
			}
			return;
		}

		// ── Phase 3: Planner final review (finish directly or re-dispatch Executor) ──
		if (this.#phase === "review") {
			if (findSuccessfulToolResult(context.toolResults, ORCHESTRATOR_HANDOFF_TOOL_NAME)) {
				await this.#handoffToExecutor(liveMessages, context, "review follow-up handoff", true);
				return;
			}
			if (!hasToolResults) {
				this.#scrubInternalMessages(liveMessages);
				this.#resetCycleCounters();
				this.#emitPhaseChanged();
			}
			return;
		}

		// ── Phase 1: Planner read-only triage & handoff to Executor ──
		if (this.#isNoop(prewalk)) {
			this.#scrubInternalMessages(liveMessages);
			this.#disarmNoop(prewalk);
			return;
		}

		// Structured tool handoff in Orchestrator mode.
		if (this.#isOrchestrator && findSuccessfulToolResult(context.toolResults, ORCHESTRATOR_HANDOFF_TOOL_NAME)) {
			await this.#handoffToExecutor(liveMessages, context, "orchestrator_handoff tool", true);
			return;
		}

		// Pure Q&A / greeting / review in Orchestrator mode finishes cleanly.
		if (this.#isOrchestrator && !hasToolResults && !this.#continuePending) {
			this.#scrubInternalMessages(liveMessages);
			if (this.#readOnlyActive) {
				this.#readOnlyActive = false;
				this.#emitPhaseChanged();
			}
			return;
		}

		// Legacy fallback path (disabled in Orchestrator mode while read-only locked).
		if (this.#isOrchestrator && this.#readOnlyActive) {
			return;
		}

		if (context.toolResults.some(result => result.toolName === "todo" && !result.isError)) this.#todoSeen = true;

		if (this.#planInjected && hasToolResults) {
			this.#continuePending = true;
		} else if (this.#continuePending) {
			this.#continuePending = false;
			this.#host.agent.steer({
				role: "custom",
				customType: PREWALK_CONTINUE_MESSAGE_TYPE,
				content: prewalkContinuePrompt,
				attribution: "agent",
				display: false,
				timestamp: Date.now(),
			});
		}

		const todoGateOpen = this.#todoSeen || !this.#host.getActiveToolNames().includes("todo");
		const action = todoGateOpen
			? context.toolResults.find(result => isPrewalkImplementationAction(result))
			: undefined;
		if (!action) {
			const shouldInjectPlanNudge = this.#isOrchestrator
				? !this.#planInjected &&
					!this.#readOnlyActive &&
					context.toolResults.some(result => isWorkspaceExplorationAction(result))
				: !this.#planInjected;
			if (shouldInjectPlanNudge) {
				this.#planInjected = true;
				this.#continuePending = true;
				this.#host.agent.steer({
					role: "custom",
					customType: PREWALK_PLAN_MESSAGE_TYPE,
					content: prewalkPlanPrompt,
					display: false,
					attribution: "agent",
					timestamp: Date.now(),
				});
				this.#host.emitNotice("info", "Prewalk: injected deep-plan nudge.", "prewalk");
			}
			return;
		}

		await this.#handoffToExecutor(liveMessages, context, `first ${action.toolName} call`, false);
	}

	/** Arms orchestrator or legacy prewalk mode synchronously; tool mounting finishes before the next prompt. */
	arm(
		target: Model,
		thinkingLevel?: ConfiguredThinkingLevel,
		mode: PrewalkMode = "legacy",
		options: { persist?: boolean } = {},
	): boolean {
		const active = this.#prewalk;
		if (active) {
			this.#host.emitNotice(
				"info",
				`Prewalk: already armed for ${active.target.provider}/${active.target.id}, waiting for planner handoff.`,
				"prewalk",
			);
			return (
				active.target.provider === target.provider &&
				active.target.id === target.id &&
				active.thinkingLevel === thinkingLevel &&
				(active.mode ?? "legacy") === mode
			);
		}
		const candidate: Prewalk = { target, thinkingLevel, mode };
		if (this.#isNoop(candidate)) {
			this.#disarmNoop(candidate);
			return false;
		}
		this.#prewalk = candidate;
		this.#plannerModel = this.#host.model();
		this.#plannerThinkingLevel = this.#host.configuredThinkingLevel();
		this.#resetCycleCounters();
		if (mode === "orchestrator") {
			void this.#host.mountOrchestratorTools?.().catch(error => {
				logger.warn("Failed to mount orchestrator tools on arm", {
					error: error instanceof Error ? error.message : String(error),
				});
			});
		}
		if (options.persist !== false) {
			this.#host.persistPrewalkState?.(toPersistedPrewalkState(candidate));
		}
		this.#emitPhaseChanged();
		this.#host.emitNotice(
			"info",
			mode === "orchestrator"
				? `Orchestrator: armed for ${target.provider}/${target.id} — Planner runs read-only and calls orchestrator_handoff when ready.`
				: `Prewalk: armed for ${target.provider}/${target.id} — switching at the first edit/write.`,
			"prewalk",
		);
		return true;
	}

	/** Disarms orchestrator/prewalk mode and cleanly awaits tool unmount and Planner restoration. */
	async disarm(options: { persist?: boolean } = {}): Promise<boolean> {
		if (!this.#prewalk && !this.#readOnlyActive) return false;
		this.dropQueuedPrewalkSteers();
		const restorePlanner = this.#phase !== "planner" ? this.#plannerModel : undefined;
		const restoreLevel = this.#plannerThinkingLevel;
		this.#clearPrewalkState();
		if (options.persist !== false) {
			this.#host.persistPrewalkState?.({ armed: false });
		}
		this.#emitPhaseChanged();
		await this.#host.unmountOrchestratorTools?.();
		if (restorePlanner) {
			await this.#host.setModelTemporary(restorePlanner, restoreLevel, { ephemeral: true });
		}
		this.#host.emitNotice("info", "Prewalk: disarmed; staying on the current model.", "prewalk");
		return true;
	}

	/** Lazily enables plan-yolo's plan phase before the first prompt is built. */
	async armPlanYoloIfNeeded(): Promise<void> {
		if (!this.#planYolo || this.#planYoloArmed) return;
		this.#planYoloArmed = true;
		const previousTools = this.#host.getEnabledToolNames();
		const augmentations = this.#host.hasBuiltInTool("write") ? ["write"] : [];
		await this.#host.setActiveToolsByName([...new Set([...previousTools, ...augmentations])]);
		this.#planYoloPreviousTools = previousTools;
		this.#host.setPlanModeState({
			enabled: true,
			planFilePath: this.#host.getPlanReferencePath() || "local://PLAN.md",
			workflow: "parallel",
		});
		this.#host.setPlanProposalHandler(title => this.#finalizePlanYoloProposal(title));
	}

	async #finalizePlanYoloProposal(title: string): Promise<AgentToolResult<unknown>> {
		const planYolo = this.#planYolo;
		const state = this.#host.getPlanModeState();
		if (!planYolo || !state?.enabled) throw new ToolError("Plan mode is not active.");
		const { planFilePath, title: resolvedTitle } = await resolveApprovedPlan({
			suppliedTitle: title,
			statePlanFilePath: state.planFilePath,
			readPlan: url =>
				readPlanFile(url, {
					localProtocolOptions: this.#host.localProtocolOptions(),
					cwd: this.#host.sessionManager.getCwd(),
				}),
			listPlanFiles: () => listPlanFiles({ localProtocolOptions: this.#host.localProtocolOptions() }),
		});
		this.#host.setPlanModeState(undefined);
		const previousTools = this.#planYoloPreviousTools;
		try {
			if (previousTools) await this.#host.setActiveToolsByName(previousTools);
		} catch (error) {
			this.#host.setPlanModeState(state);
			throw error;
		}
		this.#host.setPlanProposalHandler(null);
		this.#planYolo = undefined;
		this.#planYoloPreviousTools = undefined;
		await this.#host.setModelTemporary(planYolo.target, planYolo.thinkingLevel, { ephemeral: true });
		this.#host.emitNotice(
			"info",
			`Plan-yolo: plan approved, switched to ${planYolo.target.provider}/${planYolo.target.id} to implement "${resolvedTitle}".`,
			"plan-yolo",
		);
		this.#host.agent.steer({
			role: "custom",
			customType: PLAN_YOLO_HANDOFF_MESSAGE_TYPE,
			content: prompt.render(planYoloHandoffPrompt, { planFilePath, title: resolvedTitle }),
			attribution: "agent",
			display: false,
			timestamp: Date.now(),
		});
		return {
			content: [{ type: "text", text: `Plan approved. Implementing now with ${planYolo.target.id}.` }],
			details: { planFilePath, title: resolvedTitle, planExists: true },
		};
	}
}

/**
 * Restore Orchestrator/Prewalk state from the session journal's latest
 * `prewalk-state` custom entry. Returns `true` if armed.
 */
export function restorePrewalkFromJournal(
	session: {
		sessionManager: Pick<SessionManager, "getEntries">;
		armPrewalk(
			target: Model,
			thinkingLevel?: ConfiguredThinkingLevel,
			mode?: PrewalkMode,
			options?: { persist?: boolean },
		): boolean;
	},
	settings: Settings,
	modelRegistry: ModelRegistry,
): boolean {
	let latest: PersistedPrewalkState | undefined;
	const entries = session.sessionManager.getEntries();
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i]!;
		if (entry.type !== "custom" || entry.customType !== PREWALK_STATE_CUSTOM_TYPE) continue;
		const data = entry.data;
		if (!data || typeof data !== "object" || Array.isArray(data)) continue;
		const record = data as Record<string, unknown>;
		if (typeof record.armed !== "boolean") continue;
		const mode = record.mode === "orchestrator" || record.mode === "legacy" ? record.mode : undefined;
		const target = typeof record.target === "string" && record.target.trim() ? record.target.trim() : undefined;
		const thinkingLevel =
			typeof record.thinkingLevel === "string" && record.thinkingLevel.trim()
				? record.thinkingLevel.trim()
				: undefined;
		latest = {
			armed: record.armed,
			...(mode ? { mode } : {}),
			...(target ? { target } : {}),
			...(thinkingLevel ? { thinkingLevel } : {}),
		};
		break;
	}
	if (!latest?.armed) return false;
	const resolved = resolvePrewalkTarget({
		settings,
		modelRegistry,
		explicitTarget: latest.target,
	});
	if (!resolved.model) {
		logger.warn("Could not restore persisted prewalk target", {
			target: latest.target,
			error: resolved.error,
		});
		return false;
	}
	const effectiveThinking = (latest.thinkingLevel as ConfiguredThinkingLevel | undefined) ?? resolved.thinkingLevel;
	const mode: PrewalkMode = latest.mode ?? settings.get("prewalk.mode");
	return session.armPrewalk(resolved.model, effectiveThinking, mode, { persist: false });
}
