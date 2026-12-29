import type { AgentEvent, ThinkingLevel } from "@musepi/pi-agent-core";
import type { CompactionResult } from "@musepi/pi-agent-core/compaction";
import type { Effort, ImageContent } from "@musepi/pi-ai";
import type { SessionEntry } from "@musepi/pi-wire";
import type { Rule } from "../capability/rule";
import type { RetryErrorUpdate } from "../extensibility/shared-events";
import type { Goal, GoalModeState } from "../goals/state";
import type { ConfiguredThinkingLevel } from "../thinking";
import type { TodoItem } from "../tools/todo";
import type { PrewalkSnapshot } from "./agent-session-types";
import type { CustomMessage } from "./messages";

/** Session-specific events that extend the core AgentEvent. */
export type AgentSessionEvent =
	| Exclude<AgentEvent, { type: "agent_end" }>
	| (Extract<AgentEvent, { type: "agent_end" }> & {
			/** False when an async delivery will resume the session before its true final settle. */
			isTerminal?: boolean;
	  })
	| {
			type: "auto_compaction_start";
			reason: "threshold" | "overflow" | "idle" | "incomplete";
			action: "context-full" | "remote" | "handoff" | "shake" | "snapcompact";
	  }
	| {
			type: "auto_compaction_end";
			action: "context-full" | "remote" | "handoff" | "shake" | "snapcompact";
			result: CompactionResult | undefined;
			aborted: boolean;
			willRetry: boolean;
			errorMessage?: string;
			/** True when compaction was skipped for a benign reason. */
			skipped?: boolean;
	  }
	| {
			type: "auto_retry_start";
			attempt: number;
			maxAttempts: number;
			delayMs: number;
			errorMessage: string;
			errorId?: number;
	  }
	| {
			type: "auto_retry_end";
			success: boolean;
			attempt: number;
			finalError?: string;
			retryErrors?: RetryErrorUpdate[];
	  }
	| { type: "retry_fallback_applied"; from: string; to: string; role: string; reason?: string }
	| { type: "retry_fallback_succeeded"; model: string; role: string }
	| { type: "model_changed" }
	| { type: "ttsr_triggered"; rules: Rule[] }
	| { type: "todo_reminder"; todos: TodoItem[]; attempt: number; maxAttempts: number }
	| { type: "todo_auto_clear" }
	| { type: "irc_message"; message: CustomMessage }
	| {
			type: "notice";
			level: "info" | "warning" | "error";
			message: string;
			source?: string;
			/** One-line headline. Absent for a bare daemon notice, which renders
			 *  as message-only, exactly as before. */
			title?: string;
			/** Technical context the card cannot show in full (a stack, a path). */
			details?: string;
			/** Stable identity the producer can later retract with
			 *  `notice_dismiss`. Without one, a notice cannot be withdrawn. */
			key?: string;
	  }
	/** Retract a notice published under `key` — the condition it reported is
	 *  over (a failure recovered, a wait ended). Every surface drops it. */
	| { type: "notice_dismiss"; key: string }
	| {
			type: "thinking_level_changed";
			thinkingLevel: ThinkingLevel | undefined;
			/** The user-configured selector when it differs from the effective level. */
			configured?: ConfiguredThinkingLevel;
			/** The level `auto` resolved to this turn, once classified. */
			resolved?: Effort;
	  }
	| { type: "goal_updated"; goal: Goal | null; state?: GoalModeState }
	| { type: "orchestrator_phase_changed"; prewalk: PrewalkSnapshot }
	/**
	 * Daemon-synthetic — NEVER emitted by the agent loop itself. RPC
	 * session.branchAt (撤回/编辑/重试/branch switch) moved the session tree
	 * leaf in place; the daemon publishes it via publishWireEvent so the
	 * journal, the live stream and GUI clients share one fact (wire type:
	 * session_leaf_moved in @musepi/pi-wire). `leafId` is the new leaf's
	 * view key ("role:timestamp"), null = moved to the ROOT. `path` /
	 * `pathEntries` (optional, kept in sync with the wire type): the active
	 * path after the move in view-key space — message entries root → leaf,
	 * parentId = nearest message ancestor's view key, truncated to the
	 * daemon tail window.
	 */
	| {
			type: "session_leaf_moved";
			leafId: string | null;
			path?: string[];
			pathEntries?: SessionEntry[];
	  }
	/**
	 * Daemon-synthetic — NEVER emitted by the agent loop itself. A user
	 * prompt was dropped before dispatch (usage preflight denial, or an
	 * abort/dispose raced turn setup): `prompt()` hands the typed text back
	 * through `setPromptDropped` and the daemon session host republishes it
	 * via publishWireEvent (wire type: prompt_dropped in @musepi/pi-wire) so
	 * GUI clients restore it into the composer instead of losing the send.
	 */
	| { type: "prompt_dropped"; text: string; images?: ImageContent[] }
	/**
	 * Daemon-synthetic — NEVER emitted by the agent loop itself. The daemon
	 * turn-change recorder finalized one run's file snapshot; the session
	 * host republishes it via publishWireEvent (wire type:
	 * turn_changes_recorded in @musepi/pi-wire) so the journal itself
	 * announces where the review surface's per-turn snapshots live.
	 * `turnSeq` is the recorder's per-session sequence (the
	 * `session.turnChanges` RPC coordinate), not the journal seq.
	 */
	| { type: "turn_changes_recorded"; turnSeq: number };

/** Listener function for agent session events. */
export type AgentSessionEventListener = (event: AgentSessionEvent) => void;
