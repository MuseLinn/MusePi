/**
 * Headless per-session engine state store (`session.getEngine` + `session-engine` stream).
 *
 * Framework-agnostic: zero React imports. Multiplexes a single
 * `rpc.addEventListener` subscription per `RpcClient` across every mounted
 * engine/model capsule, keeps monotonic per-session revisions so stale
 * `session.getEngine` replies cannot overwrite fresher pushes or commits, and
 * detaches the stream listener automatically when the last subscriber leaves.
 */

export type LocalAgentKind = "acp" | "codex" | "claude";

export interface SessionLocalAgentInfo {
	route: string;
	engineId: string;
	bindingId: string;
	name: string;
	kind: LocalAgentKind;
	driver: "acp" | "native";
	profileId?: string;
	profileName?: string;
	modelId?: string;
	effort?: string;
	capabilities: {
		streaming: boolean;
		tools: boolean;
		mcp: boolean;
		models: boolean;
		modes: boolean;
		effort: boolean;
	};
	currentModelId?: string;
	currentModeId?: string;
	availableModels?: Array<{ id: string; label: string }>;
	availableModes?: Array<{ id: string; label: string; description?: string }>;
	effortLevels?: string[];
	connected: boolean;
}

export interface SessionEngineResponse {
	ok: true;
	sessionId: string;
	engine: "native" | string;
	localAgent: SessionLocalAgentInfo | null;
	persisted?: boolean;
}

export interface SessionEngineSnapshot {
	readonly engine: string;
	readonly localAgent: SessionLocalAgentInfo | null;
	readonly loaded: boolean;
}

export interface SessionEngineRpc {
	request<T>(method: string, params?: unknown): Promise<T>;
	addEventListener?(listener: (event: unknown) => void): () => void;
}

export interface ParsedSessionEngineEvent {
	readonly sessionId: string;
	readonly engine?: string;
	readonly hasLocalAgent: boolean;
	readonly localAgent: SessionLocalAgentInfo | null;
}

export interface SessionEngineController {
	subscribe(sessionId: string, listener: () => void): () => void;
	getSnapshot(sessionId: string | null): SessionEngineSnapshot;
	hydrate(sessionId: string, opts?: { force?: boolean }): Promise<SessionEngineSnapshot>;
	commit(sessionId: string, engine: string, localAgent?: SessionLocalAgentInfo | null): void;
}

const DEFAULT_SNAPSHOT: SessionEngineSnapshot = {
	engine: "native",
	localAgent: null,
	loaded: false,
};

interface SessionRecord {
	snapshot: SessionEngineSnapshot;
	revision: number;
	inflight: Promise<SessionEngineSnapshot> | null;
}

const controllersByRpc = new WeakMap<SessionEngineRpc, SessionEngineController>();

/** Decode a `session-engine` stream envelope (top-level or nested payload). */
export function parseSessionEngineEnvelope(event: unknown): ParsedSessionEngineEvent | null {
	if (typeof event !== "object" || event === null) return null;
	const envelope = event as {
		kind?: unknown;
		payload?: {
			kind?: unknown;
			sessionId?: unknown;
			engine?: unknown;
			localAgent?: unknown;
			payload?: {
				sessionId?: unknown;
				engine?: unknown;
				localAgent?: unknown;
			};
		};
	};
	const inner =
		envelope.kind === "session-engine"
			? envelope.payload
			: envelope.payload?.kind === "session-engine"
				? (envelope.payload.payload ?? envelope.payload)
				: null;
	if (!inner || typeof inner.sessionId !== "string" || !inner.sessionId) return null;
	const hasLocalAgent = "localAgent" in inner;
	return {
		sessionId: inner.sessionId,
		...(typeof inner.engine === "string" ? { engine: inner.engine || "native" } : {}),
		hasLocalAgent,
		localAgent: hasLocalAgent ? ((inner.localAgent as SessionLocalAgentInfo | null | undefined) ?? null) : null,
	};
}

function createSessionEngineController(rpc: SessionEngineRpc): SessionEngineController {
	const records = new Map<string, SessionRecord>();
	const listenersBySession = new Map<string, Set<() => void>>();
	let totalListeners = 0;
	let unlistenStream: (() => void) | null = null;

	const ensureRecord = (sessionId: string): SessionRecord => {
		let record = records.get(sessionId);
		if (!record) {
			record = { snapshot: DEFAULT_SNAPSHOT, revision: 0, inflight: null };
			records.set(sessionId, record);
		}
		return record;
	};

	const notify = (sessionId: string): void => {
		const listeners = listenersBySession.get(sessionId);
		if (!listeners) return;
		for (const listener of listeners) listener();
	};

	const applyUpdate = (
		sessionId: string,
		patch: { engine?: string; hasLocalAgent?: boolean; localAgent?: SessionLocalAgentInfo | null; loaded?: boolean },
	): SessionEngineSnapshot => {
		const record = ensureRecord(sessionId);
		record.revision += 1;
		const nextEngine = patch.engine !== undefined ? patch.engine || "native" : record.snapshot.engine;
		const nextLocalAgent = patch.hasLocalAgent ? (patch.localAgent ?? null) : record.snapshot.localAgent;
		const nextLoaded = patch.loaded ?? record.snapshot.loaded;
		if (
			nextEngine === record.snapshot.engine &&
			nextLocalAgent === record.snapshot.localAgent &&
			nextLoaded === record.snapshot.loaded
		) {
			return record.snapshot;
		}
		record.snapshot = {
			engine: nextEngine,
			localAgent: nextLocalAgent,
			loaded: nextLoaded,
		};
		notify(sessionId);
		return record.snapshot;
	};

	const attachStream = (): void => {
		if (unlistenStream || typeof rpc.addEventListener !== "function") return;
		unlistenStream = rpc.addEventListener(event => {
			const parsed = parseSessionEngineEnvelope(event);
			if (!parsed) return;
			applyUpdate(parsed.sessionId, {
				...(parsed.engine !== undefined ? { engine: parsed.engine } : {}),
				...(parsed.hasLocalAgent ? { hasLocalAgent: true, localAgent: parsed.localAgent } : {}),
				loaded: true,
			});
		});
	};

	const detachStreamIfIdle = (): void => {
		if (totalListeners > 0 || !unlistenStream) return;
		const off = unlistenStream;
		unlistenStream = null;
		off();
	};

	return {
		subscribe(sessionId: string, listener: () => void): () => void {
			let set = listenersBySession.get(sessionId);
			if (!set) {
				set = new Set();
				listenersBySession.set(sessionId, set);
			}
			set.add(listener);
			totalListeners += 1;
			attachStream();
			return () => {
				const current = listenersBySession.get(sessionId);
				if (current?.delete(listener)) {
					totalListeners = Math.max(0, totalListeners - 1);
					if (current.size === 0) listenersBySession.delete(sessionId);
					detachStreamIfIdle();
				}
			};
		},
		getSnapshot(sessionId: string | null): SessionEngineSnapshot {
			if (!sessionId) return DEFAULT_SNAPSHOT;
			return records.get(sessionId)?.snapshot ?? DEFAULT_SNAPSHOT;
		},
		hydrate(sessionId: string, opts?: { force?: boolean }): Promise<SessionEngineSnapshot> {
			const record = ensureRecord(sessionId);
			if (!opts?.force && record.snapshot.loaded) return Promise.resolve(record.snapshot);
			if (record.inflight) return record.inflight;
			const startRevision = record.revision;
			let run: Promise<SessionEngineSnapshot> | undefined;
			run = (async () => {
				try {
					const res = await rpc.request<SessionEngineResponse>("session.getEngine", { sessionId });
					if (record.revision !== startRevision) return record.snapshot;
					if (res && typeof res.engine === "string") {
						return applyUpdate(sessionId, {
							engine: res.engine || "native",
							hasLocalAgent: true,
							localAgent: res.localAgent ?? null,
							loaded: true,
						});
					}
					return applyUpdate(sessionId, { loaded: true });
				} catch {
					// Older daemon without session.getEngine stays on MusePi Native.
					if (record.revision === startRevision) {
						return applyUpdate(sessionId, { loaded: true });
					}
					return record.snapshot;
				} finally {
					if (record.inflight === run) record.inflight = null;
				}
			})();
			record.inflight = run;
			return run;
		},
		commit(sessionId: string, engine: string, localAgent: SessionLocalAgentInfo | null = null): void {
			applyUpdate(sessionId, {
				engine: engine || "native",
				hasLocalAgent: true,
				localAgent,
				loaded: true,
			});
		},
	};
}

/** Return the shared headless session-engine controller for one `RpcClient`. */
export function getSessionEngineController(rpc: SessionEngineRpc): SessionEngineController {
	let controller = controllersByRpc.get(rpc);
	if (!controller) {
		controller = createSessionEngineController(rpc);
		controllersByRpc.set(rpc, controller);
	}
	return controller;
}
