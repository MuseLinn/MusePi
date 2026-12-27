import { buildCandidateUrls } from "../remote-hosts";
import { RpcClient, type StreamEvent } from "../rpc";
import type { ConnectionTarget } from "./targets";

export type NodeConnectionState = "idle" | "connecting" | "open" | "closed" | "error";

export interface NodePoolEntry {
	id: string;
	target: ConnectionTarget;
	state: NodeConnectionState;
	connectedUrl: string | null;
	lastError: string | null;
}

export interface NodeRpcLike {
	readonly connectedUrl: string;
	onStatus: ((phase: "connecting" | "open" | "closed") => void) | null;
	connect(): Promise<void>;
	run?(): void;
	close(): void;
	request<T = unknown>(method: string, params?: unknown): Promise<T>;
	addEventListener(handler: (event: StreamEvent) => void): () => void;
}

export interface NodeConnectionPoolOptions {
	connectTimeoutMs?: number;
	clientFactory?: (urls: readonly string[], options?: { connectTimeoutMs?: number }, nodeId?: string) => NodeRpcLike;
}

interface PoolSlot {
	target: ConnectionTarget;
	client: NodeRpcLike | null;
	unsubscribeEvent: (() => void) | null;
	state: NodeConnectionState;
	lastError: string | null;
	connecting: Promise<NodeRpcLike> | null;
}

/**
 * Decentralized multi-node connection pool.
 *
 * Keeps concurrent RpcClient sessions keyed by `nodeId` ("local" plus any
 * paired computer/VPS targets) so switching sessions or observing background
 * runs across machines never tears down another node's live stream. Each node
 * uses `buildCandidateUrls` for automatic LAN -> Tailscale -> Tunnel roaming.
 */
export class NodeConnectionPool {
	readonly #slots = new Map<string, PoolSlot>();
	readonly #listeners = new Set<(entries: NodePoolEntry[]) => void>();
	readonly #eventListeners = new Set<(nodeId: string, event: StreamEvent) => void>();
	readonly #connectTimeoutMs: number;
	readonly #clientFactory: (
		urls: readonly string[],
		options?: { connectTimeoutMs?: number },
		nodeId?: string,
	) => NodeRpcLike;

	constructor(options: NodeConnectionPoolOptions = {}) {
		this.#connectTimeoutMs = options.connectTimeoutMs ?? 4000;
		this.#clientFactory =
			options.clientFactory ?? ((urls, opts) => new RpcClient(urls, opts) as unknown as NodeRpcLike);
	}

	register(target: ConnectionTarget): void {
		const existing = this.#slots.get(target.id);
		if (existing) {
			const prevUrls = buildCandidateUrls(existing.target).join("|");
			const nextUrls = buildCandidateUrls(target).join("|");
			existing.target = target;
			if (prevUrls !== nextUrls && existing.client) {
				this.disconnect(target.id);
			} else {
				this.#emit();
			}
			return;
		}
		this.#slots.set(target.id, {
			target,
			client: null,
			unsubscribeEvent: null,
			state: "idle",
			lastError: null,
			connecting: null,
		});
		this.#emit();
	}

	unregister(nodeId: string): void {
		const slot = this.#slots.get(nodeId);
		if (!slot) return;
		this.#teardown(slot);
		this.#slots.delete(nodeId);
		this.#emit();
	}

	/** Reconcile registered nodes against the latest target catalog. */
	syncTargets(targets: readonly ConnectionTarget[]): void {
		const keep = new Set(targets.map(t => t.id));
		for (const id of [...this.#slots.keys()]) {
			if (!keep.has(id)) this.unregister(id);
		}
		for (const target of targets) {
			this.register(target);
		}
	}

	getClient(nodeId: string): NodeRpcLike | null {
		return this.#slots.get(nodeId)?.client ?? null;
	}

	status(nodeId: string): NodeConnectionState {
		return this.#slots.get(nodeId)?.state ?? "idle";
	}

	snapshot(): NodePoolEntry[] {
		return [...this.#slots.entries()].map(([id, slot]) => ({
			id,
			target: slot.target,
			state: slot.state,
			connectedUrl: slot.client?.connectedUrl ?? null,
			lastError: slot.lastError,
		}));
	}

	subscribe(listener: (entries: NodePoolEntry[]) => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	/** Subscribe to multiplexed stream events from every connected node. */
	onNodeEvent(listener: (nodeId: string, event: StreamEvent) => void): () => void {
		this.#eventListeners.add(listener);
		return () => this.#eventListeners.delete(listener);
	}

	async connect(nodeId: string): Promise<NodeRpcLike> {
		const slot = this.#slots.get(nodeId);
		if (!slot) throw new Error(`Unknown node "${nodeId}"`);
		if (slot.client && slot.state === "open") return slot.client;
		if (slot.connecting) return slot.connecting;

		const candidates = buildCandidateUrls(slot.target);
		if (candidates.length === 0) throw new Error(`Node "${nodeId}" has no reachable endpoint`);

		this.#teardown(slot);
		slot.state = "connecting";
		slot.lastError = null;
		this.#emit();

		const client = this.#clientFactory(candidates, { connectTimeoutMs: this.#connectTimeoutMs }, nodeId);
		slot.client = client;
		client.onStatus = phase => {
			if (slot.client !== client) return;
			slot.state = phase;
			this.#emit();
		};
		slot.unsubscribeEvent = client.addEventListener(event => {
			for (const listener of this.#eventListeners) listener(nodeId, event);
		});

		const pending = client
			.connect()
			.then(() => {
				client.run?.();
				if (slot.client === client) {
					slot.state = "open";
					slot.lastError = null;
					this.#emit();
				}
				return client;
			})
			.catch(err => {
				if (slot.client === client) {
					slot.state = "error";
					slot.lastError = err instanceof Error ? err.message : String(err);
					this.#emit();
				}
				throw err;
			})
			.finally(() => {
				if (slot.connecting === pending) slot.connecting = null;
			});

		slot.connecting = pending;
		return pending;
	}

	/** Route an RPC to a specific node, lazily connecting it without touching other nodes. */
	async request<T = unknown>(nodeId: string, method: string, params?: unknown): Promise<T> {
		const client = await this.connect(nodeId);
		return client.request<T>(method, params);
	}

	disconnect(nodeId: string): void {
		const slot = this.#slots.get(nodeId);
		if (!slot) return;
		this.#teardown(slot);
		slot.state = "closed";
		this.#emit();
	}

	dispose(): void {
		for (const slot of this.#slots.values()) {
			this.#teardown(slot);
			slot.state = "closed";
		}
		this.#slots.clear();
		this.#listeners.clear();
		this.#eventListeners.clear();
	}

	#teardown(slot: PoolSlot): void {
		slot.unsubscribeEvent?.();
		slot.unsubscribeEvent = null;
		if (slot.client) {
			slot.client.onStatus = null;
			try {
				slot.client.close();
			} catch {}
			slot.client = null;
		}
		slot.connecting = null;
	}

	#emit(): void {
		const snap = this.snapshot();
		for (const listener of this.#listeners) listener(snap);
	}
}
