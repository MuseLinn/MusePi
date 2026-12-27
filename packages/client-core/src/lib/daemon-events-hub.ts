/**
 * Headless daemon event & stream-kind multiplexer.
 *
 * Framework-agnostic: zero React or DOM imports. Attaches at most ONE
 * `rpc.addEventListener` subscription per `RpcClient`, dispatches O(1) by
 * `payload.type` (`onDaemonEvent`) or `event.kind` (`onStreamKind`), and
 * detaches automatically when the last subscriber leaves.
 */

export interface HubStreamEvent {
	readonly kind?: string;
	readonly sessionId?: string;
	readonly payload?: unknown;
}

export interface DaemonEventHubRpc {
	addEventListener?(listener: (event: HubStreamEvent) => void): () => void;
}

type HubListener = (event: HubStreamEvent) => void;

interface RpcHub {
	byType: Map<string, Set<HubListener>>;
	byKind: Map<string, Set<HubListener>>;
	totalListeners: number;
	unlisten: (() => void) | null;
}

const hubsByRpc = new WeakMap<DaemonEventHubRpc, RpcHub>();

function getHub(rpc: DaemonEventHubRpc): RpcHub {
	let hub = hubsByRpc.get(rpc);
	if (!hub) {
		hub = {
			byType: new Map(),
			byKind: new Map(),
			totalListeners: 0,
			unlisten: null,
		};
		hubsByRpc.set(rpc, hub);
	}
	return hub;
}

function attachIfNeeded(rpc: DaemonEventHubRpc, hub: RpcHub): void {
	if (hub.unlisten || typeof rpc.addEventListener !== "function") return;
	hub.unlisten = rpc.addEventListener(event => {
		const kind = typeof event?.kind === "string" ? event.kind : undefined;
		if (kind) {
			const kindListeners = hub.byKind.get(kind);
			if (kindListeners) {
				for (const listener of [...kindListeners]) listener(event);
			}
		}
		const payloadType =
			event?.payload && typeof event.payload === "object" ? (event.payload as { type?: unknown }).type : undefined;
		if (typeof payloadType === "string") {
			const typeListeners = hub.byType.get(payloadType);
			if (typeListeners) {
				for (const listener of [...typeListeners]) listener(event);
			}
		}
	});
}

function detachIfIdle(hub: RpcHub): void {
	if (hub.totalListeners > 0 || !hub.unlisten) return;
	const off = hub.unlisten;
	hub.unlisten = null;
	off();
}

function subscribeMap(
	rpc: DaemonEventHubRpc,
	mapSelector: (hub: RpcHub) => Map<string, Set<HubListener>>,
	key: string,
	listener: HubListener,
): () => void {
	const hub = getHub(rpc);
	const map = mapSelector(hub);
	let set = map.get(key);
	if (!set) {
		set = new Set();
		map.set(key, set);
	}
	set.add(listener);
	hub.totalListeners += 1;
	attachIfNeeded(rpc, hub);
	let active = true;
	return () => {
		if (!active) return;
		active = false;
		const current = map.get(key);
		if (current?.delete(listener)) {
			hub.totalListeners = Math.max(0, hub.totalListeners - 1);
			if (current.size === 0) map.delete(key);
			detachIfIdle(hub);
		}
	};
}

/** Subscribe to daemon events matching `event.payload.type === eventType`. */
export function onDaemonEvent(
	rpc: DaemonEventHubRpc | null | undefined,
	eventType: string,
	listener: HubListener,
): () => void {
	if (!rpc) return () => {};
	return subscribeMap(rpc, hub => hub.byType, eventType, listener);
}

/** Subscribe to daemon events matching any `event.payload.type` in `eventTypes`. */
export function onDaemonEvents(
	rpc: DaemonEventHubRpc | null | undefined,
	eventTypes: readonly string[],
	listener: HubListener,
): () => void {
	if (!rpc || eventTypes.length === 0) return () => {};
	const offs = eventTypes.map(type => onDaemonEvent(rpc, type, listener));
	return () => {
		for (const off of offs) off();
	};
}

/** Subscribe to stream envelopes matching `event.kind === kind`. */
export function onStreamKind(
	rpc: DaemonEventHubRpc | null | undefined,
	kind: string,
	listener: HubListener,
): () => void {
	if (!rpc) return () => {};
	return subscribeMap(rpc, hub => hub.byKind, kind, listener);
}

/** Subscribe to stream envelopes matching any `event.kind` in `kinds`. */
export function onStreamKinds(
	rpc: DaemonEventHubRpc | null | undefined,
	kinds: readonly string[],
	listener: HubListener,
): () => void {
	if (!rpc || kinds.length === 0) return () => {};
	const offs = kinds.map(kind => onStreamKind(rpc, kind, listener));
	return () => {
		for (const off of offs) off();
	};
}
