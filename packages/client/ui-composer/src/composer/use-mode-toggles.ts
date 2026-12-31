import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { onStreamKind } from "@musepi/client-core/src/lib/daemon-events-hub";
import { useCallback, useEffect, useState } from "react";

export type VisionMode = "auto" | "on" | "off";
export type OrchestratorMode = "orchestrator" | "legacy";
export type OrchestratorPhase = "planner" | "executor" | "review";

export interface OrchestratorModelInfo {
	id: string;
	name?: string;
	provider?: string;
}

/** Shared compact label for active Orchestrator phase badges. */
export function orchestratorBadgeLabel(phase?: OrchestratorPhase, readOnlyLocked?: boolean): string {
	if (phase === "executor") return t("settings.orchestratorBadgeExecute");
	if (phase === "review") return t("settings.orchestratorBadgeReview");
	if (readOnlyLocked && phase === "planner") return t("settings.orchestratorBadgePlan");
	return t("settings.orchestratorBadge");
}

/** Derive the canonical `@executor` chip, fallback flag, and target label for Orchestrator pickers. */
export function resolveOrchestratorRoleDisplay(
	modelRoles?: Readonly<{ executor?: string; smol?: string }> | null,
	resolvedRoleModels?: Readonly<{
		executor?: { id?: string; name?: string } | null;
		smol?: { id?: string; name?: string } | null;
	}> | null,
): { chip: "@executor"; fallbackFromSmol: boolean; targetLabel: string | null } {
	const explicitExecutor = Boolean(modelRoles?.executor?.trim());
	const execResolved = resolvedRoleModels?.executor ?? resolvedRoleModels?.smol;
	const targetLabel = execResolved?.name || execResolved?.id || modelRoles?.executor || modelRoles?.smol || null;
	return { chip: "@executor", fallbackFromSmol: !explicitExecutor, targetLabel };
}

/**
 * session.modes toggle-relevant subset (TUI /fast /computer /vision
 * /prewalk parity): fast priority tier (enabled intent + whether the
 * active model actually realizes it), computer tool availability, the
 * inspect_image delegation mode, and the Orchestrator/Prewalk state.
 */
export interface ModeToggleState {
	fastModeEnabled: boolean;
	fastModeActive: boolean;
	computerEnabled: boolean;
	vision: { mode: VisionMode; active: boolean; model?: string | null };
	prewalk: {
		enabled: boolean;
		mode?: OrchestratorMode;
		phase?: OrchestratorPhase;
		readOnlyLocked?: boolean;
		planner?: OrchestratorModelInfo | null;
		target?: OrchestratorModelInfo | null;
		thinkingLevel?: string | null;
	};
}

const EMPTY: ModeToggleState = {
	fastModeEnabled: false,
	fastModeActive: false,
	computerEnabled: false,
	vision: { mode: "auto", active: false, model: null },
	prewalk: { enabled: false, target: null, thinkingLevel: null },
};

/** Reconciliation cadence for toggles changed outside this window (see the
 *  hook doc). Local mutations never wait for it. */
const MODE_TOGGLES_RECONCILE_MS = 30_000;

/** Pick + normalize the toggle fields out of the full session.modes
 *  response (goal/plan/todo ride along in the wire shape; this UI only
 *  consumes the four session-mode toggles). Defensive against an older
 *  daemon omitting any field. */
function parsePrewalk(raw: unknown): ModeToggleState["prewalk"] {
	const prewalk = (raw ?? {}) as {
		enabled?: boolean;
		mode?: string;
		phase?: string;
		readOnlyLocked?: boolean;
		planner?: OrchestratorModelInfo | null;
		target?: OrchestratorModelInfo | null;
		thinkingLevel?: string | null;
	};
	const mode: OrchestratorMode | undefined =
		prewalk.mode === "orchestrator" || prewalk.mode === "legacy" ? prewalk.mode : undefined;
	const phase: OrchestratorPhase | undefined =
		prewalk.phase === "planner" || prewalk.phase === "executor" || prewalk.phase === "review"
			? prewalk.phase
			: undefined;
	return {
		enabled: prewalk.enabled === true || Boolean(prewalk.target?.id),
		...(mode ? { mode } : {}),
		...(phase ? { phase } : {}),
		...(typeof prewalk.readOnlyLocked === "boolean" ? { readOnlyLocked: prewalk.readOnlyLocked } : {}),
		...(prewalk.planner !== undefined ? { planner: prewalk.planner } : {}),
		target: prewalk.target ?? null,
		thinkingLevel: prewalk.thinkingLevel ?? null,
	};
}

function parseModes(res: unknown): ModeToggleState {
	const r = (res ?? {}) as Record<string, unknown>;
	const vision = (r.vision ?? {}) as { mode?: string; active?: boolean; model?: string | null };
	return {
		fastModeEnabled: r.fastModeEnabled === true,
		fastModeActive: r.fastModeActive === true,
		computerEnabled: r.computerEnabled === true,
		vision: {
			mode: vision.mode === "on" || vision.mode === "off" ? vision.mode : "auto",
			active: vision.active === true,
			model: vision.model ?? null,
		},
		prewalk: parsePrewalk(r.prewalk),
	};
}

/**
 * Session mode toggles for the composer footer (TUI /fast /computer
 * /vision /prewalk parity).
 *
 * Every mutation this hook exposes merges the daemon's response straight
 * into local state, so the local user never waits for a poll tick. The
 * interval exists for the one thing no event covers: a toggle changed
 * somewhere else (the TUI, another device, a `/fast` slash command in a
 * terminal). Those values live only on the live AgentSession — unlike
 * goal/plan/todo, which ride `SessionState` on `state` frames — so a slow
 * read is the only way to notice them.
 *
 * It is therefore a reconciliation pass, not the mechanism: 30s instead of
 * 10s, and visibility-gated so a hidden tab costs nothing. Fail silently:
 * RPC errors keep the last known state.
 */
export function useModeToggles(
	rpc: RpcClient | null,
	sessionId: string,
): {
	state: ModeToggleState;
	toggleFast(): void;
	toggleComputer(): void;
	setVision(mode: VisionMode): void;
	armPrewalk(): void;
	setPrewalk(enabled: boolean): void;
} {
	const [state, setState] = useState<ModeToggleState>(EMPTY);

	const refresh = useCallback((): void => {
		if (!rpc || !sessionId) return;
		void rpc
			.request<unknown>("session.modes", { sessionId })
			.then(res => {
				const next = parseModes(res);
				// Value-compare: skip the setState (and re-render) when the
				// toggle subset did not move (useModes pattern).
				setState(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
			})
			.catch(() => {});
	}, [rpc, sessionId]);

	// Reconciliation read (see the hook doc): slow, and paused while the tab
	// is hidden.
	useEffect(() => {
		if (!rpc || !sessionId) return;
		refresh();
		let id = setInterval(refresh, MODE_TOGGLES_RECONCILE_MS);
		const onVis = (): void => {
			clearInterval(id);
			if (document.visibilityState === "visible") {
				refresh();
				id = setInterval(refresh, MODE_TOGGLES_RECONCILE_MS);
			}
		};
		document.addEventListener("visibilitychange", onVis);
		const offPhase = onStreamKind(rpc, "orchestrator_phase_changed", event => {
			if (event.sessionId && event.sessionId !== sessionId) return;
			const payload = event.payload as { sessionId?: string; prewalk?: unknown } | undefined;
			if (payload?.sessionId && payload.sessionId !== sessionId) return;
			if (!payload?.prewalk) return;
			const nextPrewalk = parsePrewalk(payload.prewalk);
			setState(prev =>
				JSON.stringify(prev.prewalk) === JSON.stringify(nextPrewalk) ? prev : { ...prev, prewalk: nextPrewalk },
			);
		});
		return () => {
			clearInterval(id);
			offPhase();
			document.removeEventListener("visibilitychange", onVis);
		};
	}, [rpc, sessionId, refresh]);

	const toggleFast = useCallback((): void => {
		if (!rpc || !sessionId) return;
		void rpc
			.request<{ enabled: boolean; active: boolean }>("session.setFastMode", {
				sessionId,
				enabled: !state.fastModeEnabled,
			})
			.then(res => {
				if (res) setState(prev => ({ ...prev, fastModeEnabled: res.enabled, fastModeActive: res.active }));
			})
			.catch(() => {});
	}, [rpc, sessionId, state.fastModeEnabled]);

	const toggleComputer = useCallback((): void => {
		if (!rpc || !sessionId) return;
		void rpc
			.request<{ enabled: boolean }>("session.setComputerEnabled", {
				sessionId,
				enabled: !state.computerEnabled,
			})
			.then(res => {
				if (res) setState(prev => ({ ...prev, computerEnabled: res.enabled }));
			})
			.catch(() => {});
	}, [rpc, sessionId, state.computerEnabled]);

	const setVision = useCallback(
		(mode: VisionMode): void => {
			if (!rpc || !sessionId) return;
			void rpc
				.request<{ mode: VisionMode; active: boolean; model?: string | null }>("session.setVisionMode", {
					sessionId,
					mode,
				})
				.then(res => {
					if (res)
						setState(prev => ({ ...prev, vision: { mode: res.mode, active: res.active, model: res.model } }));
				})
				.catch(() => {});
		},
		[rpc, sessionId],
	);

	const setPrewalk = useCallback(
		(enabled: boolean): void => {
			if (!rpc || !sessionId) return;
			// Arm or disarm Orchestrator/Prewalk; daemon resolves @executor → @smol canonically.
			void rpc
				.request<{
					armed: boolean;
					prewalk?: ModeToggleState["prewalk"];
				}>("session.armPrewalk", { sessionId, enabled })
				.then(res => {
					if (!res) return;
					setState(prev => ({
						...prev,
						prewalk: res.prewalk
							? parsePrewalk(res.prewalk)
							: { enabled: res.armed, target: null, thinkingLevel: null },
					}));
				})
				.catch(() => {});
		},
		[rpc, sessionId],
	);

	const armPrewalk = useCallback((): void => {
		setPrewalk(true);
	}, [setPrewalk]);

	return { state, toggleFast, toggleComputer, setVision, armPrewalk, setPrewalk };
}
