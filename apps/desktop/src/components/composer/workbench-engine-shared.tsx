/**
 * Shared SVG glyphs and thin React subscription adapter over the headless
 * `session-engine-store` for Workbench runtime & local-model capsules.
 */
import type { RpcClient } from "@musepi/client-core";
import {
	getSessionEngineController,
	type SessionLocalAgentInfo,
} from "@musepi/client-core/src/lib/session-engine-store";
import { type ReactNode, useCallback, useEffect, useState, useSyncExternalStore } from "react";

export function AcpChevronSvg(): ReactNode {
	return (
		<svg viewBox="0 0 16 16" className="gui-acp-chev" aria-hidden="true">
			<path
				d="M4.5 6.5 8 10l3.5-3.5"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.6"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

export function AcpCheckSvg(): ReactNode {
	return (
		<svg viewBox="0 0 16 16" className="gui-acp-option-check" aria-hidden="true">
			<path
				d="m3.5 8.5 3 3 6-7"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.8"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

export function AcpLockSvg(): ReactNode {
	return (
		<svg viewBox="0 0 16 16" className="gui-acp-lock" aria-hidden="true">
			<rect x="3.5" y="7" width="9" height="6.5" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
			<path
				d="M5.5 7V5.25a2.5 2.5 0 0 1 5 0V7"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.4"
				strokeLinecap="round"
			/>
		</svg>
	);
}

const NOOP_SUBSCRIBE = (): (() => void) => () => {};

export function useSessionEngineState(
	rpc: RpcClient,
	sessionId: string | null,
	controlledEngine?: string | null,
): {
	activeEngine: string;
	localAgent: SessionLocalAgentInfo | null;
	setInternalEngine: (engine: string) => void;
	setLocalAgent: (agent: SessionLocalAgentInfo | null) => void;
} {
	const controller = getSessionEngineController(rpc);
	const [draftEngine, setDraftEngine] = useState<string>(() => controlledEngine || "native");
	const [draftAgent, setDraftAgent] = useState<SessionLocalAgentInfo | null>(null);

	const subscribe = useCallback(
		(listener: () => void) => (sessionId ? controller.subscribe(sessionId, listener) : NOOP_SUBSCRIBE()),
		[controller, sessionId],
	);
	const getSnapshot = useCallback(() => controller.getSnapshot(sessionId), [controller, sessionId]);
	const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

	useEffect(() => {
		if (!sessionId) return;
		void controller.hydrate(sessionId);
	}, [controller, sessionId]);

	const setInternalEngine = useCallback(
		(engine: string): void => {
			if (!sessionId) {
				setDraftEngine(engine || "native");
				return;
			}
			controller.commit(sessionId, engine, controller.getSnapshot(sessionId).localAgent);
		},
		[controller, sessionId],
	);

	const setLocalAgent = useCallback(
		(agent: SessionLocalAgentInfo | null): void => {
			if (!sessionId) {
				setDraftAgent(agent);
				return;
			}
			controller.commit(sessionId, controller.getSnapshot(sessionId).engine, agent);
		},
		[controller, sessionId],
	);

	const storedEngine = sessionId ? snap.engine : draftEngine;
	const activeEngine = controlledEngine !== undefined ? controlledEngine || "native" : storedEngine;
	const localAgent = sessionId ? snap.localAgent : draftAgent;

	return { activeEngine, localAgent, setInternalEngine, setLocalAgent };
}
