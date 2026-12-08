/**
 * Shared types for the hub tool — the merged agent-coordination surface
 * covering peer messaging (IRC bus), background-job control, and supervised
 * long-running processes (launch).
 */

import type { AgentToolResult } from "@musepi/pi-agent-core";
import type { IrcDeliveryReceipt, IrcMessage } from "../../irc/bus";
import type { LaunchParams, LaunchToolDetails } from "./launch";

/**
 * Hub operations: messaging (`send`/`wait`/`inbox`/`list`) and process
 * supervision (`start`/`ps`/`logs`/`stop`/`restart`/`describe`, plus
 * `send`/`wait` when they carry `name`). Background jobs moved to the
 * standalone `job_list` / `job_kill` / `job_output` tools.
 */
export type HubOp =
	| "send"
	| "wait"
	| "inbox"
	| "list"
	| "start"
	| "ps"
	| "logs"
	| "stop"
	| "restart"
	| "describe";

/** Peer row surfaced by `op:"list"`. */
export interface HubPeerInfo {
	id: string;
	displayName: string;
	kind: string;
	status: string;
	parentId?: string;
	unread: number;
	lastActivity: number;
	activity?: string;
}

/** Background-job row surfaced by `job_list`/`job_kill`/`job_output` results. */
export interface JobSnapshot {
	id: string;
	type: "bash" | "task" | "agnes-video";
	status: "running" | "completed" | "failed" | "cancelled";
	label: string;
	durationMs: number;
	/** Effective task model selector, including an explicit reasoning suffix when configured. */
	resolvedModel?: string;
	resultText?: string;
	errorText?: string;
}

export type CancelStatus = "cancelled" | "not_found" | "already_completed";

export interface CancelOutcome {
	id: string;
	status: CancelStatus;
	message: string;
}

/**
 * A live subagent from the AgentRegistry that has no backing job in the
 * AsyncJobManager — e.g. an idle agent woken (or a parked agent revived) via
 * a hub message, or a spawn owned by another agent. Surfaced by `jobs` and
 * empty-wait snapshots so the hub's picture matches the UI's running-agent
 * count.
 */
export interface AgentActivitySnapshot {
	id: string;
	parentId?: string;
	/** Latest activity gist recorded by the registry (display-only). */
	activity?: string;
	/** Time since the agent was registered. */
	ageMs: number;
	/** Whether a live streaming session corroborates the claimed running status. */
	live: boolean;
}

/**
 * Result tag on coordination details — a render-layer label, not a tool `op`.
 *
 * It keeps `jobs` and `cancel` because those two snapshots still exist as
 * results: they now arrive from the standalone `job_list` and `job_kill` tools,
 * which take no `op` argument at all. Typing this as `HubOp` tied the renderer
 * to the tool's argument surface, so dropping an op from the tool broke the
 * renderer for a result that never changed.
 */
export type CoordinationOp = "send" | "wait" | "inbox" | "list" | "jobs" | "cancel";

/** Result details for messaging and job ops; fields are disjoint per op. */
export interface CoordinationDetails {
	op: CoordinationOp;
	from?: string;
	to?: string;
	receipts?: IrcDeliveryReceipt[];
	/** Message consumed by `wait` / `send await:true`; null when the wait timed out. */
	waited?: IrcMessage | null;
	inbox?: IrcMessage[];
	peers?: HubPeerInfo[];
	jobs?: JobSnapshot[];
	cancelled?: { id: string; status: CancelStatus }[];
	/** Running subagents not represented by a job row in this result. */
	agents?: AgentActivitySnapshot[];
}

/** Hub result details: coordination snapshots or launch (process) state. */
export type HubDetails = CoordinationDetails | LaunchToolDetails;

/** Partially-streamed hub call arguments, as seen by the renderers. */
export type HubRenderArgs = {
	op?: string;
	to?: string;
	message?: string;
	replyTo?: string;
	await?: boolean;
	from?: string;
	timeoutMs?: number;
	peek?: boolean;
	ids?: string[];
} & Partial<Omit<LaunchParams, "op">>;

/**
 * An error result carrying whatever details the failing op produces, so callers
 * keep their own detail type. Generic because `HubDetails` is a union: a
 * coordination error must not widen to a launch result, and vice versa. Omit
 * `details` when the failure has no op-shaped state; the renderer then falls
 * back to the call arguments to pick a frame.
 */
export function hubErrorResult<T extends HubDetails>(text: string, details?: T): AgentToolResult<T> {
	return {
		content: [{ type: "text", text }],
		...(details ? { details } : {}),
		isError: true,
	};
}
