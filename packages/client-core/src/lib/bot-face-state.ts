/**
 * Bot presence → face state. One projection for the daemon's bot row, the
 * desktop lane, and the OS computer-use identity capsule:
 *
 * - `botFaceSignals` turns the daemon's bot activity (phase/working/tool)
 *   into the shared `AgentSignals` contract (Aora reads this directly).
 * - `botFaceState` projects the same signals into the compact `OrbState`
 *   vocabulary (orb/hex/spark/pet read this); a settled unread reply keeps
 *   the composing expression until read.
 *
 * Kept in client-core (not in a desktop panel) so the OS identity capsule's
 * hidden avatar renderer cannot drift from the lane's faces.
 */
import type { OrbState } from "../vendor/thinking-orbs";
import { type AgentSignals, agentSignalsFromPresence, orbStateFromSignals } from "./agent-signals";

export interface BotFaceActivity {
	text?: string;
	working?: boolean;
	phase?: string;
	tool?: string | null;
	updatedAt?: number;
	waitingFor?: readonly unknown[];
}

/** Daemon presence → shared signals (phase, working, active tool, pending marks). */
export function botFaceSignals(activity: BotFaceActivity | null | undefined): AgentSignals {
	const phase = activity?.phase;
	return agentSignalsFromPresence(
		activity
			? {
					phase,
					working: activity.working === true,
					pendingApprovals: phase === "awaiting-approval" ? 1 : 0,
					pendingQuestions: phase === "awaiting-input" ? 1 : 0,
					activeTool: activity.tool ?? null,
				}
			: null,
	);
}

/** The compact face state the avatar presets draw for one bot row. */
export function botFaceState(activity: BotFaceActivity | null | undefined, unread = false): OrbState {
	if (unread && activity && activity.working !== true) return "composing";
	return orbStateFromSignals(botFaceSignals(activity));
}
