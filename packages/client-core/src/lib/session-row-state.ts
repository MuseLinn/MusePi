/**
 * Canonical session-row status & indentation rules shared across sidebar rows,
 * hover cards, and future dashboard views.
 *
 * Framework-agnostic (zero React/DOM imports). Modeled after Orca's
 * `agentRowDotState` + `agentRowDisplayDotState` + `applyAgentRowLineage`:
 * - Single explicit verdict precedence:
 *   `failed` > `waiting` (needs user) > `working` > `monitoring` > `paused` > `unread` > `idle`
 * - Child indentation caps visually at depth 1 so nested subagent/fork chains
 *   keep readable title width inside narrow sidebars.
 */

export type SessionRowState = "failed" | "waiting" | "working" | "monitoring" | "paused" | "unread" | "idle";

export interface SessionRowStateInput {
	readonly failed?: boolean;
	readonly needsYou?: boolean;
	readonly working?: boolean;
	readonly monitoring?: boolean;
	readonly paused?: boolean;
	readonly unread?: boolean;
}

/** Resolve the single highest-priority verdict state for one session row. */
export function resolveSessionRowState(input: SessionRowStateInput): SessionRowState {
	if (input.failed) return "failed";
	if (input.needsYou) return "waiting";
	if (input.working) return "working";
	if (input.monitoring) return "monitoring";
	if (input.paused) return "paused";
	if (input.unread) return "unread";
	return "idle";
}

/** Maximum visual indentation depth for nested child rows in the sidebar. */
export const MAX_SIDEBAR_VISUAL_INDENT = 1;

/** Cap deep child indentation while keeping ancestor continuity honest. */
export function capSidebarVisualIndent(
	indent: number,
	continuations: readonly boolean[],
): { visualIndent: number; visualContinuations: readonly boolean[] } {
	if (indent <= 0) return { visualIndent: 0, visualContinuations: [] };
	if (indent <= MAX_SIDEBAR_VISUAL_INDENT) {
		return { visualIndent: indent, visualContinuations: continuations };
	}
	return {
		visualIndent: MAX_SIDEBAR_VISUAL_INDENT,
		visualContinuations: continuations.slice(-MAX_SIDEBAR_VISUAL_INDENT),
	};
}
