import type { RpcClient } from "@musepi/client-core";
import { useCallback, useEffect, useState } from "react";

export type VisionMode = "auto" | "on" | "off";

/**
 * session.modes toggle-relevant subset (TUI /fast /computer /vision
 * /prewalk parity): fast priority tier (enabled intent + whether the
 * active model actually realizes it), computer tool availability, the
 * inspect_image delegation mode, and the one-shot prewalk arm state.
 */
export interface ModeToggleState {
	fastModeEnabled: boolean;
	fastModeActive: boolean;
	computerEnabled: boolean;
	vision: { mode: VisionMode; active: boolean; model?: string | null };
	prewalk: {
		enabled: boolean;
		target?: { id: string; name?: string; provider?: string } | null;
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
function parseModes(res: unknown): ModeToggleState {
	const r = (res ?? {}) as Record<string, unknown>;
	const vision = (r.vision ?? {}) as { mode?: string; active?: boolean; model?: string | null };
	const prewalk = (r.prewalk ?? {}) as {
		enabled?: boolean;
		target?: { id: string; name?: string; provider?: string } | null;
		thinkingLevel?: string | null;
	};
	return {
		fastModeEnabled: r.fastModeEnabled === true,
		fastModeActive: r.fastModeActive === true,
		computerEnabled: r.computerEnabled === true,
		vision: {
			mode: vision.mode === "on" || vision.mode === "off" ? vision.mode : "auto",
			active: vision.active === true,
			model: vision.model ?? null,
		},
		prewalk: {
			enabled: prewalk.enabled === true || Boolean(prewalk.target?.id),
			target: prewalk.target ?? null,
			thinkingLevel: prewalk.thinkingLevel ?? null,
		},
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
		return () => {
			clearInterval(id);
			document.removeEventListener("visibilitychange", onVis);
		};
	}, [refresh]);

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
			// Arm or disarm the strong-model → @smol handoff (Orchestrator / Prewalk).
			void rpc
				.request<{
					armed: boolean;
					prewalk?: {
						enabled: boolean;
						target?: { id: string; name?: string; provider?: string } | null;
						thinkingLevel?: string | null;
					};
				}>("session.armPrewalk", { sessionId, model: "@smol", enabled })
				.then(res => {
					if (!res) return;
					setState(prev => ({
						...prev,
						prewalk: res.prewalk ?? { enabled: res.armed, target: null, thinkingLevel: null },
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
