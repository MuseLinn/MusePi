import type { RpcClient } from "@musepi/client-core";
import type { TodoPhaseView } from "@musepi/client-ui-composer/src/composer/todo-panel";
import type { SessionModeProjection } from "@musepi/pi-wire";
import { useCallback, useEffect, useMemo, useState } from "react";

/** session.modes wire shape (TUI /goal /plan parity). */
export interface ComposerModes {
	goalMode: { enabled: boolean; objective?: string; status?: string } | null;
	planMode: boolean;
	isCompacting: boolean;
	todo: TodoPhaseView[];
	/** 会话预设 id（"design" 等）——design 会话的 composer 风格 chips 依赖它判型。 */
	agentPreset?: string | null;
}

/**
 * Goal / plan mode (TUI /goal /plan parity).
 *
 * Nothing here polls for state. GOAL / PLAN come from the daemon's
 * `sessionMode` projection (`sessionModeProjection`), which the host samples and
 * pushes after every RPC that writes them — so a switch flipped by the TUI or
 * another device lands as a frame instead of on a timer.
 *
 * `session.modes` is still fetched once per surface for the session preset and
 * the compaction flag (neither is projected yet); it is a one-shot read on
 * mount and after a local mutation, not a repeating poll.
 *
 * It also arms goal mode (one tap with no live goal makes the NEXT SENT MESSAGE
 * the objective). The session todo board is NOT here: it lives in the agent
 * island (`agent-island/use-session-todos`), derived from the transcript.
 */
export function useModes(
	rpc: RpcClient | null,
	sessionId: string,
	sessionMode: SessionModeProjection | null = null,
	onError?: (mode: "plan" | "goal", error: unknown) => void,
): {
	modes: ComposerModes | null;
	setModes(next: ComposerModes | null | ((prev: ComposerModes | null) => ComposerModes | null)): void;
	goalArmed: boolean;
	setGoalArmed(armed: boolean): void;
	toggleGoalMode(): void;
	togglePlanMode(): void;
	refreshModes(): void;
} {
	const [modes, setModes] = useState<ComposerModes | null>(null);
	const refreshModes = useCallback((): void => {
		if (!rpc || !sessionId) return;
		void rpc
			.request<typeof modes>("session.modes", { sessionId })
			.then(res => {
				// Value-compare: keep the previous reference when nothing
				// changed so the tick never re-renders the composer.
				if (res) setModes(prev => (JSON.stringify(prev) === JSON.stringify(res) ? prev : res));
			})
			.catch(() => {});
	}, [rpc, sessionId]);
	// One-shot: the preset and compaction flag are not projected yet, so this
	// reads them once per surface. Goal and plan arrive as pushed projection
	// values (below) and never wait for it.
	useEffect(() => {
		refreshModes();
	}, [refreshModes]);
	// Armed goal: one tap with no live goal arms goal
	// mode — the NEXT SENT MESSAGE becomes the objective (no popup dialog,
	// same one-tap shape as the plan-mode toggle). A second tap disarms.
	const [goalArmed, setGoalArmed] = useState(false);
	// The projection is the live source; `modes` covers the first frame after
	// mount (before the snapshot's projection baseline has been read).
	const liveGoal = sessionMode ? sessionMode.goal : (modes?.goalMode ?? null);
	const livePlan = sessionMode ? sessionMode.plan : (modes?.planMode ?? false);
	// Callers read the badges off `modes`; merging the projection in here keeps
	// them unchanged while the live values become push-driven. `modes` still
	// answers for the preset/compaction fields it owns.
	const mergedModes: ComposerModes | null = useMemo(
		() =>
			modes
				? { ...modes, goalMode: liveGoal, planMode: livePlan }
				: sessionMode
					? { goalMode: liveGoal, planMode: livePlan, isCompacting: false, todo: [] }
					: null,
		[modes, liveGoal, livePlan, sessionMode],
	);
	// A goal arriving from the daemon (projection frame / own send) clears the
	// armed state.
	useEffect(() => {
		if (liveGoal?.enabled === true) setGoalArmed(false);
	}, [liveGoal?.enabled]);
	const toggleGoalMode = (): void => {
		if (!rpc || !sessionId) return;
		// End an active goal without prompting (TUI /goal off parity).
		if (liveGoal?.enabled === true) {
			void rpc
				.request("session.setGoal", { sessionId })
				.then(res => setModes(res as typeof modes))
				.catch(err => onError?.("goal", err));
			return;
		}
		setGoalArmed(v => !v);
	};
	const togglePlanMode = (): void => {
		if (!rpc || !sessionId) return;
		void rpc
			.request("session.setPlan", { sessionId })
			.then(res => setModes(res as typeof modes))
			.catch(err => onError?.("plan", err));
	};

	return {
		modes: mergedModes,
		setModes,
		goalArmed,
		setGoalArmed,
		toggleGoalMode,
		togglePlanMode,
		refreshModes,
	};
}
