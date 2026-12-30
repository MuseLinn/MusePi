import type { ApprovalRequest } from "./client";

/**
 * Shared live-activity state projection for every mobile presence surface:
 *   - in-app `MobileAgentIsland` (pulse cadence + one-tap approval)
 *   - HarmonyOS Live View capsule/card (`window.harmonyNative.setLiveView`)
 *   - Android Live Updates notification (`MuseLiveActivity.update`)
 *
 * DOM- and React-free so tests and native bridge formatters share one owner.
 * The page owns all state derivation and localized copy; native shells only
 * render the snapshot and send back user intents.
 */

export type LiveActivityPhase = "idle" | "thinking" | "tool" | "approval" | "done";

export interface LiveActivityApproval {
	readonly requestId: string;
	readonly tool: string;
	readonly prompt?: string;
	readonly approveLabel: string;
	readonly denyLabel: string;
}

export interface LiveActivitySnapshot {
	readonly phase: LiveActivityPhase;
	readonly active: boolean;
	readonly title: string;
	readonly detail: string;
	readonly stepCount: number;
	readonly approval?: LiveActivityApproval;
	/** Focused host session; Android uses this for the notification tap deep link. */
	readonly sessionId?: string;
}

export interface LiveActivityLabels {
	readonly running: string;
	readonly done: string;
	readonly approvalNeeded: string;
	readonly approve: string;
	readonly deny: string;
	formatTool(tool: string): string;
}

export interface LiveActivityInput {
	readonly working: boolean;
	readonly streaming: boolean;
	readonly activeTools: ReadonlyMap<string, { toolName: string }>;
	readonly approvalRequest: ApprovalRequest | null;
	readonly uiRequest: unknown | null;
	readonly title: string;
	readonly wasActive: boolean;
	readonly labels: LiveActivityLabels;
	readonly sessionId?: string | null;
}

/**
 * Project current session signals into one unified live-activity snapshot.
 *
 * Priority order:
 *   1. `approvalRequest` (actionable tool approval with approve/deny)
 *   2. `uiRequest` (non-tool prompt awaiting user input)
 *   3. `activeTools` (latest active tool running)
 *   4. `working || streaming` (model thinking / generating)
 *   5. `wasActive` (single transition snapshot marking completion)
 *   6. `idle`
 */
export function projectLiveActivity(input: LiveActivityInput): LiveActivitySnapshot {
	const snap = projectLiveActivityState(input);
	const sessionId = input.sessionId?.trim();
	return sessionId ? { ...snap, sessionId } : snap;
}

function projectLiveActivityState(input: LiveActivityInput): LiveActivitySnapshot {
	const { working, streaming, activeTools, approvalRequest, uiRequest, title, wasActive, labels } = input;

	if (approvalRequest) {
		return {
			phase: "approval",
			active: true,
			title,
			detail: approvalRequest.tool || labels.approvalNeeded,
			stepCount: activeTools.size,
			approval: {
				requestId: approvalRequest.requestId,
				tool: approvalRequest.tool,
				prompt: approvalRequest.prompt ?? undefined,
				approveLabel: labels.approve,
				denyLabel: labels.deny,
			},
		};
	}

	if (uiRequest !== null && uiRequest !== undefined) {
		return {
			phase: "approval",
			active: true,
			title,
			detail: labels.approvalNeeded,
			stepCount: activeTools.size,
		};
	}

	if (activeTools.size > 0) {
		let lastToolName = "";
		for (const tool of activeTools.values()) {
			lastToolName = tool.toolName;
		}
		return {
			phase: "tool",
			active: true,
			title,
			detail: labels.formatTool(lastToolName),
			stepCount: activeTools.size,
		};
	}

	if (working || streaming) {
		return {
			phase: "thinking",
			active: true,
			title,
			detail: labels.running,
			stepCount: 0,
		};
	}

	if (wasActive) {
		return {
			phase: "done",
			active: false,
			title,
			detail: labels.done,
			stepCount: 0,
		};
	}

	return {
		phase: "idle",
		active: false,
		title,
		detail: "",
		stepCount: 0,
	};
}

/** Stable signature for deduplicating native bridge pushes during streaming. */
export function liveActivitySignature(snap: LiveActivitySnapshot): string {
	return `${snap.phase}|${snap.active ? 1 : 0}|${snap.title}|${snap.detail}|${snap.stepCount}|${snap.approval?.requestId ?? ""}|${snap.sessionId ?? ""}`;
}
