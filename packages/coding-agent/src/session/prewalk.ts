import type { Agent, AgentMessage, AgentToolResult, AgentTurnEndContext } from "@musepi/pi-agent-core";
import { invalidateMessageCache } from "@musepi/pi-agent-core/compaction";
import type { AssistantMessage, Model, ToolResultMessage } from "@musepi/pi-ai";
import { prompt } from "@musepi/pi-utils";
import type { LocalProtocolOptions } from "../internal-urls";
import { resolveApprovedPlan } from "../plan-mode/approved-plan";
import { listPlanFiles, readPlanFile } from "../plan-mode/plan-files";
import type { PlanModeState } from "../plan-mode/state";
import planYoloHandoffPrompt from "../prompts/system/plan-yolo-handoff.md" with { type: "text" };
import prewalkChecklistPrompt from "../prompts/system/prewalk-checklist.md" with { type: "text" };
import prewalkContinuePrompt from "../prompts/system/prewalk-continue.md" with { type: "text" };
import prewalkPlanPrompt from "../prompts/system/prewalk-plan.md" with { type: "text" };
import { type ConfiguredThinkingLevel, prewalkWouldBeNoop } from "../thinking";
import type { PlanProposalHandler } from "../tools/resolve";
import { ToolError } from "../tools/tool-errors";
import type { PlanYolo, Prewalk } from "./agent-session-types";
import { PREWALK_PLAN_MESSAGE_TYPE } from "./messages";
import type { SessionManager } from "./session-manager";

const PREWALK_CONTINUE_MESSAGE_TYPE = "prewalk-continue";
const PREWALK_CHECKLIST_MESSAGE_TYPE = "prewalk-checklist";
const PREWALK_REPLAN_MESSAGE_TYPE = "prewalk-replan";
const PREWALK_ORCHESTRATOR_CONTEXT_MESSAGE_TYPE = "prewalk-orchestrator-context";
const PREWALK_EXECUTOR_HANDOFF_MESSAGE_TYPE = "prewalk-executor-handoff";
const PREWALK_FINAL_REVIEW_MESSAGE_TYPE = "prewalk-final-review";

const PREWALK_INTERNAL_CUSTOM_TYPES: ReadonlySet<string> = new Set([
	PREWALK_PLAN_MESSAGE_TYPE,
	PREWALK_CONTINUE_MESSAGE_TYPE,
	PREWALK_CHECKLIST_MESSAGE_TYPE,
	PREWALK_REPLAN_MESSAGE_TYPE,
	PREWALK_ORCHESTRATOR_CONTEXT_MESSAGE_TYPE,
	PREWALK_EXECUTOR_HANDOFF_MESSAGE_TYPE,
	PREWALK_FINAL_REVIEW_MESSAGE_TYPE,
]);

/** File-mutating tools temporarily disabled during Orchestrator's read-only planning phase. */
const PLANNER_RESTRICTED_TOOLS: ReadonlySet<string> = new Set(["edit", "write", "ast_edit"]);

/** Consecutive executor tool-error turns before automatically handing back to Planner. */
const EXECUTOR_CONSECUTIVE_ERROR_THRESHOLD = 2;
/** Executor turns before triggering a periodic Planner review checkpoint. */
const EXECUTOR_REVIEW_TURN_THRESHOLD = 6;

const ORCHESTRATOR_HANDOFF_PATTERN = /<orchestrator-handoff\s*\/?>/i;
const ORCHESTRATOR_REPLAN_PATTERN = /<orchestrator-replan(?:\s+reason=["']([^"']*)["'])?\s*\/?>/i;

const PREWALK_ORCHESTRATOR_PLANNER_PROMPT = [
	"[Orchestrator — Read-Only Planning Phase]",
	"You are the Planner model in dual-model Orchestrator mode. File-editing tools (edit, write, ast_edit) are disabled during planning; read-only exploration and read-only commands remain available.",
	"- Pure Q&A, greetings, explanations, or code review (no file edits or side effects needed): answer directly and finish. Do NOT write an execution plan or emit a handoff tag.",
	"- Simple, unambiguous edit: state a brief plan (target files, exact change, verification) and end your message with `<orchestrator-handoff/>` on its own line.",
	"- Complex task: investigate with read-only tools first, finalize design decisions, exact steps, target files/symbols, verification commands, and explicit Re-plan conditions, then end your message with `<orchestrator-handoff/>` on its own line to unlock editing tools and hand off to the Executor.",
].join("\n");

const PREWALK_EXECUTOR_HANDOFF_PROMPT = [
	"[Orchestrator — Writable Execution Phase]",
	"Control has transferred to the Executor model and editing tools are now unlocked.",
	"Follow the Planner's plan above step by step, apply the edits, and run the specified verification commands.",
	'- If you hit an unexpected blocker, a mismatch with the plan\'s assumptions, repeated failures, or any Re-plan condition stated in the plan, stop editing, summarize what was completed and what blocked you, and end your response with `<orchestrator-replan reason="..."/>` on its own line to return control to the Planner.',
	"- When all planned changes and verifications succeed, report a concise execution summary (files modified and verification results) so the Planner can run a final review.",
].join("\n");

const PREWALK_REPLAN_PROMPT = [
	"[Orchestrator — Return to Planner for Re-plan]",
	"Control has returned to the Planner model in read-only mode.",
	"Inspect what the Executor already accomplished, diagnose the blocker or new user requirement, and either:",
	"1. Summarize and finish directly (without `<orchestrator-handoff/>`) if all goals are verified, or",
	"2. Revise the plan with clear remaining steps and Re-plan conditions, then end your message with `<orchestrator-handoff/>` on its own line to resume execution.",
].join("\n");

const PREWALK_FINAL_REVIEW_PROMPT = [
	"[Orchestrator — Planner Final Review]",
	"The Executor reports that implementation is complete. Control has returned to the Planner model in read-only mode.",
	"Verify the Executor's reported changes and test/check results against the original plan (you may run read-only checks if needed):",
	"- If everything is complete and verified, present the final user-facing summary directly (do NOT emit `<orchestrator-handoff/>`).",
	"- If anything is missing, unverified, or requires further edits, specify the remaining fixes and end your message with `<orchestrator-handoff/>` on its own line to send it back to the Executor.",
].join("\n");

/** Hidden plan steering is consumed within the live run and must not reappear after a context rebuild. */
export function isPrewalkPlanNudge(message: AgentMessage): boolean {
	return message.role === "custom" && message.customType === PREWALK_PLAN_MESSAGE_TYPE;
}

/** Whether a message is an ephemeral internal Orchestrator steering/context message. */
export function isPrewalkInternalMessage(message: AgentMessage): boolean {
	return message.role === "custom" && PREWALK_INTERNAL_CUSTOM_TYPES.has(message.customType);
}

const PREWALK_ACTION_TOOLS: Record<string, true> = {
	edit: true,
	write: true,
};
const PLAN_YOLO_HANDOFF_MESSAGE_TYPE = "plan-yolo-handoff";

function extractAssistantText(message: AssistantMessage): string {
	return message.content
		.filter((part): part is { type: "text"; text: string } => part.type === "text")
		.map(part => part.text)
		.join("\n");
}

function hasOrchestratorHandoffSignal(message: AssistantMessage): boolean {
	return ORCHESTRATOR_HANDOFF_PATTERN.test(extractAssistantText(message));
}

function extractOrchestratorReplanReason(message: AssistantMessage): string | undefined {
	const match = ORCHESTRATOR_REPLAN_PATTERN.exec(extractAssistantText(message));
	if (!match) return undefined;
	return match[1]?.trim() || "executor requested re-plan";
}

/**
 * Whether a completed tool result is the first workspace-mutating action that
 * arms the prewalk hand-off (fallback when write tools were not read-only locked).
 */
function isPrewalkImplementationAction(result: ToolResultMessage): boolean {
	if (!PREWALK_ACTION_TOOLS[result.toolName]) return false;
	const details = result.details;
	if (!details || typeof details !== "object" || !("xdev" in details) || !details.xdev) return true;
	const xdev = details.xdev;
	if (typeof xdev !== "object" || !("tier" in xdev)) return false;
	return xdev.tier === "write" || xdev.tier === "exec";
}

/**
 * Whether a tool result reflects real workspace investigation or task work
 * rather than purely reading internal help/memory metadata (e.g. a greeting or
 * self-introduction that only checked `skill://musepi-help` or `memory://`).
 */
function isWorkspaceExplorationAction(result: ToolResultMessage): boolean {
	if (result.isError) return false;
	const details = result.details;
	if (details && typeof details === "object") {
		const pathLike =
			("path" in details && typeof details.path === "string" ? details.path : null) ??
			("uri" in details && typeof details.uri === "string" ? details.uri : null) ??
			("url" in details && typeof details.url === "string" ? details.url : null);
		if (pathLike && /^(?:skill|memory|rule|doc|help):\/\//i.test(pathLike)) return false;
	}
	const text = result.content
		.filter((part): part is { type: "text"; text: string } => part.type === "text")
		.map(part => part.text)
		.join("\n");
	if (result.toolName === "read" && /^(?:skill|memory|rule|doc|help):\/\//i.test(text.trim())) {
		return false;
	}
	if (result.toolName === "memory" || result.toolName === "memory_search" || result.toolName === "memory_view") {
		return false;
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
}

/** Initial state for prewalk and plan-yolo startup flows. */
export interface PrewalkCoordinatorOptions {
	prewalk?: Prewalk;
	planYolo?: PlanYolo;
}

/** Coordinates bidirectional Planner ⇄ Executor orchestration and automatic plan-yolo handoffs. */
export class PrewalkCoordinator {
	readonly #host: PrewalkCoordinatorHost;
	#prewalk: Prewalk | undefined;
	#phase: "planner" | "executor" | "review" = "planner";
	#plannerModel: Model | undefined;
	#plannerThinkingLevel: ConfiguredThinkingLevel | undefined;
	#savedFullTools: string[] | undefined;
	#planInjected = false;
	#continuePending = false;
	#todoSeen = false;
	#executorTurns = 0;
	#executorDidWork = false;
	#consecutiveErrors = 0;
	#userIntervened = false;
	#planYolo: PlanYolo | undefined;
	#planYoloPreviousTools: string[] | undefined;
	#planYoloArmed = false;

	constructor(host: PrewalkCoordinatorHost, options: PrewalkCoordinatorOptions = {}) {
		this.#host = host;
		this.#prewalk = options.prewalk;
		this.#planYolo = options.planYolo;
	}

	/** Current prewalk execution target, if orchestrator mode is armed. */
	get state(): Prewalk | undefined {
		return this.#prewalk;
	}

	/** Active phase inside the Planner ⇄ Executor ⇄ Review cycle. */
	get phase(): "planner" | "executor" | "review" {
		return this.#phase;
	}

	/** Whether read-only tool gating is currently active for planning or review. */
	get isReadOnlyLocked(): boolean {
		return this.#savedFullTools !== undefined;
	}

	get #isOrchestrator(): boolean {
		return this.#prewalk?.mode === "orchestrator";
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
		this.#planInjected = false;
		this.#continuePending = false;
		this.#todoSeen = false;
		this.#executorTurns = 0;
		this.#executorDidWork = false;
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
		this.#host.emitNotice(
			"info",
			`Prewalk: target ${prewalk.target.provider}/${prewalk.target.id} already matches the active model and thinking level; nothing to switch.`,
			"prewalk",
		);
	}

	/** Locks out file-mutating tools during Orchestrator's Planner / Final Review phases. */
	async #lockReadOnlyTools(): Promise<void> {
		if (this.#savedFullTools !== undefined) return;
		if (this.#host.getPlanModeState()?.enabled === true) return;
		const currentTools = this.#host.getActiveToolNames();
		const hasRestricted = currentTools.some(name => PLANNER_RESTRICTED_TOOLS.has(name));
		if (!hasRestricted) return;
		const readOnlyTools = currentTools.filter(name => !PLANNER_RESTRICTED_TOOLS.has(name));
		this.#savedFullTools = [...currentTools];
		try {
			await this.#host.setActiveToolsByName(readOnlyTools);
		} catch (error) {
			this.#savedFullTools = undefined;
			throw error;
		}
	}

	/** Restores the full active toolset after exiting read-only planning or review. */
	async #restoreFullTools(): Promise<void> {
		const saved = this.#savedFullTools;
		if (!saved) return;
		this.#savedFullTools = undefined;
		await this.#host.setActiveToolsByName(saved);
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
		this.#scrubPlanNudge(liveMessages);

		const target = prewalk.target;
		if (this.#isNoop(prewalk)) {
			await this.#restoreFullTools();
			this.#disarmNoop(prewalk);
			return;
		}

		if (this.#phase === "planner" || !this.#plannerModel) {
			this.#plannerModel = this.#host.model();
			this.#plannerThinkingLevel = this.#host.configuredThinkingLevel();
		}

		const isOrchestrator = this.#isOrchestrator;
		await this.#restoreFullTools();
		await this.#host.setModelTemporary(target, prewalk.thinkingLevel, { ephemeral: true });
		if (isOrchestrator) {
			this.#phase = "executor";
			this.#planInjected = false;
			this.#continuePending = false;
			this.#executorTurns = 0;
			this.#executorDidWork = false;
			this.#consecutiveErrors = 0;
			this.#userIntervened = false;
		} else {
			// Legacy one-way `/prewalk`: stays on target model once handed off.
			this.#clearPrewalkState();
		}
		this.#host.emitNotice("info", `Prewalk: switched to ${target.provider}/${target.id} (${reason}).`, "prewalk");
		this.#host.agent.steer({
			role: "custom",
			customType: useExplicitProtocol ? PREWALK_EXECUTOR_HANDOFF_MESSAGE_TYPE : PREWALK_CHECKLIST_MESSAGE_TYPE,
			content: useExplicitProtocol ? PREWALK_EXECUTOR_HANDOFF_PROMPT : prewalkChecklistPrompt,
			attribution: "agent",
			display: false,
			timestamp: Date.now(),
		});
	}

	/** Returns control from the Executor back to the saved Planner model. */
	async #returnToPlanner(
		reason: string,
		options: {
			injectReplan?: boolean;
			injectFinalReview?: boolean;
			lockReadOnly?: boolean;
			silent?: boolean;
		} = {},
	): Promise<void> {
		const planner = this.#plannerModel;
		const plannerLevel = this.#plannerThinkingLevel;
		this.#resetCycleCounters();
		if (options.injectFinalReview) {
			this.#phase = "review";
		}
		if (planner) {
			await this.#host.setModelTemporary(planner, plannerLevel, { ephemeral: true });
		}
		if (options.lockReadOnly) {
			await this.#lockReadOnlyTools();
		} else {
			await this.#restoreFullTools();
		}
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
				content: PREWALK_REPLAN_PROMPT,
				attribution: "agent",
				display: false,
				timestamp: Date.now(),
			});
		} else if (options.injectFinalReview) {
			this.#host.agent.steer({
				role: "custom",
				customType: PREWALK_FINAL_REVIEW_MESSAGE_TYPE,
				content: PREWALK_FINAL_REVIEW_PROMPT,
				attribution: "agent",
				display: false,
				timestamp: Date.now(),
			});
		}
	}

	/**
	 * Safe cleanup when a turn ends due to manual abort or provider/runtime error:
	 * never advances the state machine, never injects steering, restores Planner
	 * model + full tools, and keeps Orchestrator armed for the next user prompt.
	 */
	async #recoverFromAbnormalStop(reason: string): Promise<void> {
		this.dropQueuedPrewalkSteers();
		const wasExecutingOrReviewing = this.#phase === "executor" || this.#phase === "review";
		const planner = wasExecutingOrReviewing ? this.#plannerModel : undefined;
		const plannerLevel = this.#plannerThinkingLevel;
		this.#resetCycleCounters();
		if (planner) {
			await this.#host.setModelTemporary(planner, plannerLevel, { ephemeral: true });
		}
		await this.#restoreFullTools();
		if (wasExecutingOrReviewing && planner) {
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
		if (this.#phase !== "planner") {
			await this.#returnToPlanner("new user prompt", { silent: false });
		}
	}

	/**
	 * Called before a user prompt runs to enter Orchestrator's read-only planning
	 * phase and provide the ephemeral Planner coordination instructions.
	 */
	async prepareTurnForPrompt(): Promise<AgentMessage | undefined> {
		const prewalk = this.#prewalk;
		if (!prewalk || !this.#isOrchestrator || this.#phase !== "planner") return undefined;
		if (this.#isNoop(prewalk)) return undefined;
		if (this.#host.getPlanModeState()?.enabled === true) return undefined;

		this.#plannerModel = this.#host.model();
		this.#plannerThinkingLevel = this.#host.configuredThinkingLevel();
		await this.#lockReadOnlyTools();
		return {
			role: "custom",
			customType: PREWALK_ORCHESTRATOR_CONTEXT_MESSAGE_TYPE,
			content: PREWALK_ORCHESTRATOR_PLANNER_PROMPT,
			attribution: "agent",
			display: false,
			timestamp: Date.now(),
		};
	}

	/**
	 * Called when the user steers/interrupts mid-run: mark intervention so the
	 * next turn boundary returns control to the Planner for re-evaluation.
	 */
	onUserSteer(): void {
		if (!this.#prewalk || this.#phase !== "executor") return;
		this.#userIntervened = true;
	}

	/**
	 * Called when `AgentSession.abort()` settles: restore Planner model & full
	 * tools and clear transient cycle state without injecting follow-up steers.
	 */
	async onAbort(): Promise<void> {
		if (!this.#prewalk && !this.#savedFullTools) return;
		await this.#recoverFromAbnormalStop("abort");
	}

	/**
	 * Called when the user manually changes the active model (e.g. via `setModel`,
	 * `cycleModel`, or role switch): treat the new model as the authoritative
	 * Planner so returning to Planner never overwrites the user's explicit choice.
	 */
	async onManualModelChange(
		model: Model | undefined,
		thinkingLevel: ConfiguredThinkingLevel | undefined,
	): Promise<void> {
		if (!this.#prewalk) return;
		this.#plannerModel = model;
		this.#plannerThinkingLevel = thinkingLevel;
		if (this.#phase !== "planner") {
			this.dropQueuedPrewalkSteers();
			this.#resetCycleCounters();
			await this.#restoreFullTools();
		}
	}

	/**
	 * Called when the user manually adjusts the thinking level: keep the saved
	 * Planner thinking snapshot in sync so returning to Planner preserves it.
	 */
	onManualThinkingLevelChange(thinkingLevel: ConfiguredThinkingLevel | undefined): void {
		if (!this.#prewalk) return;
		this.#plannerThinkingLevel = thinkingLevel;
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

		const hasToolResults = context.toolResults.length > 0;

		// ── Phase 2: Executor loop with explicit & heuristic return to Planner ──
		if (this.#phase === "executor") {
			this.#executorTurns += 1;
			if (hasToolResults) this.#executorDidWork = true;
			const turnHadErrors = context.toolResults.some(result => result.isError);
			if (turnHadErrors) {
				this.#consecutiveErrors += 1;
			} else if (hasToolResults) {
				this.#consecutiveErrors = 0;
			}

			const explicitReplanReason = extractOrchestratorReplanReason(context.message);
			if (explicitReplanReason) {
				await this.#returnToPlanner(`executor re-plan: ${explicitReplanReason}`, {
					injectReplan: true,
					lockReadOnly: true,
				});
				return;
			}
			if (this.#userIntervened) {
				await this.#returnToPlanner("user intervened mid-execution", {
					injectReplan: true,
					lockReadOnly: true,
				});
				return;
			}
			if (this.#consecutiveErrors >= EXECUTOR_CONSECUTIVE_ERROR_THRESHOLD) {
				await this.#returnToPlanner("repeated execution errors", {
					injectReplan: true,
					lockReadOnly: true,
				});
				return;
			}
			if (hasToolResults && this.#executorTurns >= EXECUTOR_REVIEW_TURN_THRESHOLD) {
				await this.#returnToPlanner("periodic review checkpoint", {
					injectReplan: true,
					lockReadOnly: true,
				});
				return;
			}
			if (!hasToolResults) {
				if (this.#executorDidWork) {
					// Stage 3: Planner final review of completed implementation.
					await this.#returnToPlanner("final review", {
						injectFinalReview: true,
						lockReadOnly: true,
					});
				} else {
					// Executor responded without doing work: silently restore Planner.
					await this.#returnToPlanner("execution complete", { silent: true });
				}
			}
			return;
		}

		// ── Phase 3: Planner final review (either finish directly or re-dispatch Executor) ──
		if (this.#phase === "review") {
			if (hasOrchestratorHandoffSignal(context.message)) {
				await this.#handoffToExecutor(liveMessages, context, "review follow-up handoff", true);
				return;
			}
			if (!hasToolResults) {
				this.#resetCycleCounters();
				await this.#restoreFullTools();
			}
			return;
		}

		// ── Phase 1: Planner read-only triage & handoff to Executor ──
		if (this.#isNoop(prewalk)) {
			this.#scrubPlanNudge(liveMessages);
			await this.#restoreFullTools();
			this.#disarmNoop(prewalk);
			return;
		}

		// Primary Antigravity path: Planner explicitly signals handoff after read-only planning.
		if (this.#isOrchestrator && hasOrchestratorHandoffSignal(context.message)) {
			await this.#handoffToExecutor(liveMessages, context, "explicit planner handoff", true);
			return;
		}

		// Pure Q&A / greeting / review in Orchestrator mode finishes directly without injecting a plan.
		if (this.#isOrchestrator && !hasToolResults && !this.#continuePending) {
			await this.#restoreFullTools();
			return;
		}

		if (context.toolResults.some(result => result.toolName === "todo" && !result.isError)) this.#todoSeen = true;

		const hasWorkspaceWork = context.toolResults.some(result => isWorkspaceExplorationAction(result));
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

		// Fallback / legacy path when write tools are active (direct edit after todo).
		const todoGateOpen = this.#todoSeen || !this.#host.getActiveToolNames().includes("todo");
		const action = todoGateOpen
			? context.toolResults.find(result => isPrewalkImplementationAction(result))
			: undefined;
		if (!action) {
			const shouldInjectPlanNudge = this.#isOrchestrator
				? !this.#planInjected && !this.isReadOnlyLocked && hasWorkspaceWork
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

	/** Arms orchestrator or legacy prewalk mode. */
	arm(target: Model, thinkingLevel?: ConfiguredThinkingLevel, mode?: "orchestrator" | "legacy"): boolean {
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
				active.thinkingLevel === thinkingLevel
			);
		}
		const candidate: Prewalk = { target, thinkingLevel, ...(mode ? { mode } : {}) };
		if (this.#isNoop(candidate)) {
			this.#disarmNoop(candidate);
			return false;
		}
		this.#prewalk = candidate;
		this.#plannerModel = this.#host.model();
		this.#plannerThinkingLevel = this.#host.configuredThinkingLevel();
		this.#resetCycleCounters();
		this.#host.emitNotice(
			"info",
			`Prewalk: armed for ${target.provider}/${target.id} — Planner runs read-only and hands off to Executor when ready.`,
			"prewalk",
		);
		return true;
	}

	/** Disarms orchestrator mode, restoring Planner model and full tools if restricted. */
	disarm(): boolean {
		if (!this.#prewalk) return false;
		this.dropQueuedPrewalkSteers();
		const restorePlanner = this.#phase !== "planner" ? this.#plannerModel : undefined;
		const restoreLevel = this.#plannerThinkingLevel;
		const restoreTools = this.#savedFullTools;
		this.#savedFullTools = undefined;
		this.#clearPrewalkState();
		if (restoreTools) {
			void this.#host.setActiveToolsByName(restoreTools).catch(() => {});
		}
		if (restorePlanner) {
			void this.#host.setModelTemporary(restorePlanner, restoreLevel, { ephemeral: true }).catch(() => {});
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

	#scrubPlanNudge(liveMessages: AgentMessage[]): void {
		if (!this.#planInjected) return;
		const isPlanNudge = isPrewalkPlanNudge;
		for (let index = liveMessages.length - 1; index >= 0; index--) {
			if (!isPlanNudge(liveMessages[index])) continue;
			invalidateMessageCache(liveMessages[index]);
			liveMessages.splice(index, 1);
		}
		const stateMessages = this.#host.agent.state.messages;
		const filtered = stateMessages.filter(message => !isPlanNudge(message));
		if (filtered.length !== stateMessages.length) this.#host.agent.replaceMessages(filtered);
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
