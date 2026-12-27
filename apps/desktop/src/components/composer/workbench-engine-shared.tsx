/**
 * Shared SVG glyphs and live `session.getEngine` / `session-engine` stream
 * state hook for Workbench runtime & local-model capsules.
 */
import type { RpcClient } from "@musepi/client-core";
import { type ReactNode, useEffect, useState } from "react";
import type { SessionEngineResponse, SessionLocalAgentInfo } from "./WorkbenchEngineSwitcher";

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
	const [internalEngine, setInternalEngine] = useState<string>(() => controlledEngine || "native");
	const [localAgent, setLocalAgent] = useState<SessionLocalAgentInfo | null>(null);
	const activeEngine = controlledEngine !== undefined ? controlledEngine || "native" : internalEngine;

	useEffect(() => {
		if (!sessionId) return;
		let alive = true;
		void rpc
			.request<SessionEngineResponse>("session.getEngine", { sessionId })
			.then(res => {
				if (!alive || !res || typeof res.engine !== "string") return;
				setInternalEngine(res.engine || "native");
				setLocalAgent(res.localAgent ?? null);
			})
			.catch(() => {
				// Older daemon without session.getEngine stays on MusePi Native.
			});
		return () => {
			alive = false;
		};
	}, [rpc, sessionId]);

	useEffect(() => {
		if (!sessionId || typeof rpc.addEventListener !== "function") return;
		return rpc.addEventListener(event => {
			const envelope = event as {
				kind?: string;
				payload?: {
					kind?: string;
					sessionId?: string;
					engine?: string;
					localAgent?: SessionLocalAgentInfo | null;
					payload?: {
						sessionId?: string;
						engine?: string;
						localAgent?: SessionLocalAgentInfo | null;
					};
				};
			};
			const inner =
				envelope.kind === "session-engine"
					? envelope.payload
					: envelope.payload?.kind === "session-engine"
						? (envelope.payload.payload ?? envelope.payload)
						: null;
			if (!inner || inner.sessionId !== sessionId) return;
			if (typeof inner.engine === "string") setInternalEngine(inner.engine || "native");
			if ("localAgent" in inner) setLocalAgent(inner.localAgent ?? null);
		});
	}, [rpc, sessionId]);

	return { activeEngine, localAgent, setInternalEngine, setLocalAgent };
}
