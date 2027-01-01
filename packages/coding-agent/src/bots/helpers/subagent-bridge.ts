/**
 * L0 subagent telemetry bridge for Bot background helpers (`run_subagent`).
 *
 * Mirrors `local-agents/subagent-bridge.ts` by projecting Bot helper card
 * transitions (`helper-started`, `helper-updated`, `helper-completed`) onto the
 * shared L0 EventBus channels (`TASK_SUBAGENT_LIFECYCLE_CHANNEL` and
 * `TASK_SUBAGENT_PROGRESS_CHANNEL`) so trace viewers, HUDs, and L1/L2 monitors
 * observe native `task`, external local agents, and Bot `run_subagent` helpers
 * through one unified contract.
 */
import type { HelperCardPayload, HelperStatus } from "@musepi/pi-wire";
import {
	type AgentProgress,
	type SubagentLifecyclePayload,
	type SubagentProgressPayload,
	TASK_SUBAGENT_LIFECYCLE_CHANNEL,
	TASK_SUBAGENT_PROGRESS_CHANNEL,
} from "../../task/types";
import type { EventBus } from "../../utils/event-bus";

export type BotHelperEventKind = "helper-started" | "helper-updated" | "helper-completed";

/** Tracks active helper start timestamps by helperId for accurate durationMs telemetry. */
const helperStartTimes = new Map<string, number>();

/** Map a Bot helper terminal/active status onto the L0 subagent lifecycle status. */
export function mapHelperStatusToLifecycleStatus(status: HelperStatus): SubagentLifecyclePayload["status"] {
	switch (status) {
		case "running":
			return "started";
		case "completed":
			return "completed";
		case "failed":
			return "failed";
		case "stopped":
			return "aborted";
	}
}

/** Map a Bot helper status onto the L0 `AgentProgress.status` union. */
export function mapHelperStatusToProgressStatus(status: HelperStatus): AgentProgress["status"] {
	switch (status) {
		case "running":
			return "running";
		case "completed":
			return "completed";
		case "failed":
			return "failed";
		case "stopped":
			return "aborted";
	}
}

/**
 * Project a Bot helper card transition onto the shared L0 subagent channels
 * (`TASK_SUBAGENT_LIFECYCLE_CHANNEL` and `TASK_SUBAGENT_PROGRESS_CHANNEL`).
 */
export function emitBotHelperSubagentTelemetry(
	eventBus: EventBus | undefined,
	parentSessionId: string,
	kind: BotHelperEventKind,
	payload: HelperCardPayload,
	now: number = Date.now(),
): void {
	if (!eventBus) return;
	if (kind === "helper-started") {
		helperStartTimes.set(payload.helperId, now);
	}
	const startedAt = helperStartTimes.get(payload.helperId) ?? now;
	const durationMs = Math.max(0, now - startedAt);
	if (kind === "helper-completed") {
		helperStartTimes.delete(payload.helperId);
	}

	const recentOutput = payload.progress?.trim()
		? [payload.progress.trim()]
		: payload.result?.trim()
			? [payload.result.trim()]
			: [];

	const progress: AgentProgress = {
		index: 0,
		id: payload.helperId,
		agent: "bot-helper",
		agentSource: "bundled",
		status: mapHelperStatusToProgressStatus(payload.status),
		task: payload.task,
		description: payload.name,
		recentTools: [],
		recentOutput,
		toolCount: 0,
		tokens: 0,
		requests: 0,
		cost: 0,
		durationMs,
		...(payload.progress?.trim() ? { lastIntent: payload.progress.trim() } : {}),
	};

	if (kind === "helper-started" || kind === "helper-completed") {
		const lifecyclePayload: SubagentLifecyclePayload = {
			id: payload.helperId,
			agent: "bot-helper",
			agentSource: "bundled",
			description: payload.name,
			status: mapHelperStatusToLifecycleStatus(payload.status),
			index: 0,
			sessionId: parentSessionId,
			detached: true,
		};
		eventBus.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecyclePayload);
	}

	const progressPayload: SubagentProgressPayload = {
		index: 0,
		agent: "bot-helper",
		agentSource: "bundled",
		task: payload.task,
		progress,
		sessionId: parentSessionId,
		detached: true,
	};
	eventBus.emit(TASK_SUBAGENT_PROGRESS_CHANNEL, progressPayload);
}
