/**
 * Thin React subscription adapter over the headless `session-requests-store`.
 *
 * Keeps protocol payload decoding (reusing `secretRequestFromPayload` and
 * `secretProxyApprovalFromPayload` without duplication), single multiplexed
 * `rpc.addEventListener`, answered-card echo suppression, and per-session
 * lifecycle entirely in `packages/client-core/src/lib/session-requests-store.ts`.
 */

import { secretProxyApprovalFromPayload } from "@musepi/client-core/src/components/ProxyApprovalCard";
import {
	EMPTY_SESSION_REQUESTS_SNAPSHOT,
	getSessionRequestsController,
	type SessionRequestsController,
	type SessionRequestsRpc,
	type SessionRequestsSideEffects,
	type SessionRequestsSnapshot,
} from "@musepi/client-core/src/lib/session-requests-store";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { secretRequestFromPayload } from "./secret-wiring";

const NOOP_SUBSCRIBE = (): (() => void) => () => {};
const SHARED_DECODERS = {
	decodeSecretRequest: secretRequestFromPayload,
	decodeProxyApproval: secretProxyApprovalFromPayload,
};

export interface UseSessionRequestsResult {
	readonly requests: SessionRequestsSnapshot;
	readonly controller: SessionRequestsController | null;
}

export function useSessionRequests(
	rpc: SessionRequestsRpc | null,
	sessionId: string | null | undefined,
	sideEffects?: SessionRequestsSideEffects,
): UseSessionRequestsResult {
	const controller = rpc && sessionId ? getSessionRequestsController(rpc, sessionId) : null;
	const sideEffectsRef = useRef<SessionRequestsSideEffects | undefined>(sideEffects);
	sideEffectsRef.current = sideEffects;

	const subscribe = useCallback(
		(listener: () => void) => {
			if (!controller) return NOOP_SUBSCRIBE();
			// Attach decoders BEFORE subscribing so the very first pushed or replayed
			// event on this controller is decoded synchronously without an effect gap.
			const detachDecoders = controller.attachDecoders(SHARED_DECODERS);
			const unsub = controller.subscribe(listener);
			return () => {
				unsub();
				detachDecoders();
			};
		},
		[controller],
	);
	const getSnapshot = useCallback(
		() => (controller ? controller.getSnapshot() : EMPTY_SESSION_REQUESTS_SNAPSHOT),
		[controller],
	);
	const requests = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

	useEffect(() => {
		if (!controller) return;
		const bridge: SessionRequestsSideEffects = {
			onSecretRequest: request => sideEffectsRef.current?.onSecretRequest?.(request),
			onSecretRequestEnd: requestId => sideEffectsRef.current?.onSecretRequestEnd?.(requestId),
			onConnectorRequest: request => sideEffectsRef.current?.onConnectorRequest?.(request),
			onConnectorRequestEnd: requestId => sideEffectsRef.current?.onConnectorRequestEnd?.(requestId),
			onMailSendRequest: request => sideEffectsRef.current?.onMailSendRequest?.(request),
			onMailSendRequestEnd: requestId => sideEffectsRef.current?.onMailSendRequestEnd?.(requestId),
			onComputerHandoff: request => sideEffectsRef.current?.onComputerHandoff?.(request),
			onComputerHandoffEnd: requestId => sideEffectsRef.current?.onComputerHandoffEnd?.(requestId),
			onBrowserHandoffEnd: requestId => sideEffectsRef.current?.onBrowserHandoffEnd?.(requestId),
			onMailConnectRequest: request => sideEffectsRef.current?.onMailConnectRequest?.(request),
			onMailConnectRequestEnd: requestId => sideEffectsRef.current?.onMailConnectRequestEnd?.(requestId),
		};
		return controller.attachSideEffects(bridge);
	}, [controller]);

	return { requests, controller };
}
