/**
 * Host-side session client for the daemon's JSON-RPC WebSocket.
 *
 * The "runtime serves the renderer" compat chain: this client connects to the
 * daemon as a host (bearer token, not a collab share key), calls
 * session.subscribe for the initial snapshot + live event stream, and feeds
 * the same PeerSnapshot shape the peer renderer consumes.
 *
 * The renderer (Transcript, tool cards, composer) is identical — only the
 * transport and auth differ.
 */
import {
	type AgentSnapshot,
	type AssistantMessage,
	type CollabUiRequest,
	entryStartMs,
	type ImageContent,
	roundDurationRecord,
	type SessionEntry,
	type SessionHeader,
	type SessionState,
	type SubagentLifecyclePayload,
	type SubagentProgressPayload,
	type WorkspaceSessionInfo,
} from "@musepi/pi-wire";
import { laneOfHeader, showsCompactionMarks } from "../components/shell/session-lane.js";
import { dismissActionToastSource, pushActionToast } from "./action-toast.js";
import type {
	ActiveTool,
	ApprovalRequest,
	ApprovalResponseOptions,
	ConnectionPhase,
	ExtendedApprovalRequest,
	HostModelOption,
	InteractiveRequest,
	MemoryActivityNotice,
	OlderHistoryPage,
	PeerSnapshot,
	PendingAskRequest,
	PendingHandoff,
	SessionClient,
	TerminalStreamEvent,
	TranscriptResult,
} from "./client.js";
import { detectClientSurface } from "./surface.js";

interface PendingRpc {
	resolve: (value: unknown) => void;
	reject: (err: Error) => void;
	timeout: ReturnType<typeof setTimeout>;
}

export interface HostClientOptions {
	/** Optional alternate WebSocket endpoints walked on reconnect. */
	wsUrls?: readonly string[];
	/** Upper bound for exponential reconnect backoff in milliseconds. */
	maxReconnectDelayMs?: number;
}

/** How long to wait for a JSON-RPC response before timing out. */
const RPC_TIMEOUT_MS = 15_000;
const BASE_RECONNECT_DELAY_MS = 1_000;
const DEFAULT_MAX_RECONNECT_DELAY_MS = 30_000;

const WORKSPACE_REFRESH_METHODS: ReadonlySet<string> = new Set([
	"session.create",
	"session.delete",
	"session.rename",
	"session.abort",
	"session.fork",
	"session.forkAt",
	"bot.upsert",
	"bot.open",
	"bot.delete",
	"group.upsert",
	"group.open",
	"group.delete",
]);

const INTERACTIVE_REQUEST_KINDS: ReadonlySet<string> = new Set([
	"computer-handoff-request",
	"browser-handoff",
	"secret-request",
	"secret-proxy-approval",
	"credential-use-request",
	"code-request",
	"mail-connect-request",
	"mail-send-request",
	"mcp-auth-request",
	"connector-request",
]);

const INTERACTIVE_REQUEST_END_TO_START: Readonly<Record<string, InteractiveRequest["kind"]>> = {
	"computer-handoff-request-end": "computer-handoff-request",
	"browser-handoff-end": "browser-handoff",
	"secret-request-end": "secret-request",
	"secret-proxy-approval-end": "secret-proxy-approval",
	"credential-use-request-end": "credential-use-request",
	"code-request-end": "code-request",
	"mail-connect-request-end": "mail-connect-request",
	"mail-send-request-end": "mail-send-request",
	"mcp-auth-request-end": "mcp-auth-request",
	"connector-request-end": "connector-request",
};

const SESSION_SCOPED_STREAM_KINDS: ReadonlySet<string> = new Set([
	"entry",
	"state",
	"agent-progress",
	"agent-lifecycle",
	"approval-request",
	"approval-request-end",
	"ask-request",
	"ask-request-end",
	"projection",
	"memory-activity",
	"title",
	"pause-state",
	"stream-end",
	...INTERACTIVE_REQUEST_KINDS,
	...Object.keys(INTERACTIVE_REQUEST_END_TO_START),
]);

function buildAuthenticatedWsUrl(baseUrl: string, token?: string): string {
	if (!token) return baseUrl;
	try {
		const parsed = new URL(baseUrl);
		parsed.searchParams.set("token", token);
		return parsed.toString();
	} catch {
		const sep = baseUrl.includes("?") ? "&" : "?";
		return `${baseUrl}${sep}token=${encodeURIComponent(token)}`;
	}
}

function parseApprovalRequest(payload: Record<string, unknown>): ExtendedApprovalRequest | null {
	if (typeof payload.requestId !== "string") return null;
	const offer = asRecord(payload.alwaysAllow);
	const alwaysAllow =
		offer &&
		Array.isArray(offer.dirs) &&
		offer.dirs.length > 0 &&
		offer.dirs.every((dir): dir is string => typeof dir === "string")
			? {
					dirs: [...offer.dirs],
					scope: offer.scope === "group" ? ("group" as const) : ("bot" as const),
					...(typeof offer.roomId === "string" ? { roomId: offer.roomId } : {}),
				}
			: undefined;
	const rawReview = asRecord(payload.review);
	const review =
		rawReview &&
		(rawReview.decision === "manual" || rawReview.decision === "reject") &&
		typeof rawReview.reasonCode === "string" &&
		typeof rawReview.reason === "string"
			? {
					decision: rawReview.decision as "manual" | "reject",
					reasonCode: rawReview.reasonCode,
					reason: rawReview.reason,
					...(rawReview.riskLevel === "low" ||
					rawReview.riskLevel === "medium" ||
					rawReview.riskLevel === "high" ||
					rawReview.riskLevel === "critical" ||
					rawReview.riskLevel === null
						? { riskLevel: rawReview.riskLevel as "low" | "medium" | "high" | "critical" | null }
						: {}),
					...(typeof rawReview.model === "string" ? { model: rawReview.model } : {}),
				}
			: undefined;
	const origin =
		payload.origin === "interactive" ||
		payload.origin === "routine" ||
		payload.origin === "webhook" ||
		payload.origin === "delegation" ||
		payload.origin === "channel"
			? payload.origin
			: undefined;
	const expiresAt =
		typeof payload.expiresAt === "number" && Number.isFinite(payload.expiresAt) ? payload.expiresAt : undefined;
	const onceOnly = payload.onceOnly === true ? true : undefined;
	return {
		requestId: payload.requestId,
		tool: typeof payload.tool === "string" ? payload.tool : "tool",
		args: payload.args ?? null,
		prompt: typeof payload.prompt === "string" ? payload.prompt : null,
		...(alwaysAllow ? { alwaysAllow } : {}),
		...(review ? { review } : {}),
		...(origin ? { origin } : {}),
		...(expiresAt !== undefined ? { expiresAt } : {}),
		...(onceOnly ? { onceOnly } : {}),
	};
}

function parseHandoffPayload(kind: "computer" | "browser", payload: Record<string, unknown>): PendingHandoff | null {
	if (typeof payload.requestId !== "string") return null;
	return {
		requestId: payload.requestId,
		kind,
		reason: typeof payload.reason === "string" ? payload.reason : "",
		...(typeof payload.origin === "string" ? { origin: payload.origin } : {}),
		...(typeof payload.botId === "string" ? { botId: payload.botId } : {}),
	};
}

/** Daemon update-admission refusal prefix (`daemon/update-admission.ts`):
 *  the daemon is inside an OTA restart handoff and refused the prompt means
 *  "not sent, retry after relaunch" — the composer keeps the draft and
 *  says so once, instead of showing the raw English error. */
export const UPDATE_RESTART_PENDING_PREFIX = "UPDATE_RESTART_PENDING";

export function isUpdateRestartPendingError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error ?? "");
	return message.startsWith(UPDATE_RESTART_PENDING_PREFIX);
}

/** Narrow an unknown wire value to a plain record (single property reads). */
function asRecord(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

/**
 * Host client: connects to the daemon WS via ?token=, JSON-RPC for
 * session.subscribe, then processes entry/event/state events.
 */
export class HostClient implements SessionClient {
	readonly #wsUrl: string;
	readonly #wsUrls: string[];
	readonly #token: string | undefined;
	readonly #maxReconnectDelayMs: number;
	#ws: WebSocket | null = null;
	#candidateIndex = 0;
	#reconnectAttempt = 0;
	#reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	#closedByUser = false;
	#everConnected = false;
	#onlineListenerAttached = false;
	#rpcSeq = 0;
	#pending = new Map<number, PendingRpc>();
	#listeners = new Set<() => void>();
	/** Daemon global-event subscribers (`events.subscribe`). Registered
	 *  once per connection so `bots.changed` / `session.reactions.changed` /
	 *  `stt.download*` arrive cleanly. */
	#daemonListeners = new Set<(payload: Record<string, unknown>) => void>();
	#terminalListeners = new Set<(event: TerminalStreamEvent) => void>();
	#daemonSubscribed = false;

	// Session state (mirrors PeerClient's internal state).
	#sessionId: string | null = null;
	#workspace: WorkspaceSessionInfo[] | null = null;
	#header: SessionHeader | null = null;
	#entries: SessionEntry[] = [];
	#state: SessionState | null = null;
	#agents: AgentSnapshot[] = [];
	#progress = new Map<string, SubagentProgressPayload>();
	#lifecycle = new Map<string, SubagentLifecyclePayload>();
	#stream: AssistantMessage | null = null;
	#streamDone = false;
	#activeTools = new Map<string, ActiveTool>();
	#working = false;
	/** auto_compaction in flight — see PeerSnapshot.compacting (design doc §B). */
	#compacting = false;
	#paused = false;
	#roundDurations = new Map<number, number>();
	#projections = new Map<string, unknown>();
	#memoryActivity: MemoryActivityNotice | null = null;
	#memoryActivitySeq = 0;
	#uiRequest: CollabUiRequest | null = null;
	#uiRequestQueue: CollabUiRequest[] = [];
	#pendingAsks: PendingAskRequest[] = [];
	#approvals: ExtendedApprovalRequest[] = [];
	#pendingHandoffs: PendingHandoff[] = [];
	#interactiveRequests: InteractiveRequest[] = [];
	/** Daemon `askRequestId` (string) keyed by the CollabUiRequest `reqId` the
	 *  composer answers with — the two id spaces differ. */
	#askReqIds = new Map<number, string>();
	#askSeq = 0;
	/** Stable identity for send idempotency on this client instance. */
	#clientId = crypto.randomUUID();
	#phase: ConnectionPhase = "connecting";
	#endedReason: string | null = null;
	/** Models the daemon offered; filled once after the connection opens. */
	#hostModels: readonly HostModelOption[] = [];
	/** Cached snapshot reference updated strictly on state mutation. */
	#snapshot: PeerSnapshot;

	readonly #onOnline = (): void => {
		if (this.#closedByUser || this.#ws) return;
		this.#clearReconnectTimer();
		this.#reconnectAttempt = 0;
		this.#openSocket();
	};

	constructor(wsUrl: string, token?: string, options?: HostClientOptions) {
		this.#wsUrl = wsUrl;
		const extras = (options?.wsUrls ?? []).filter(url => typeof url === "string" && url.trim() !== "");
		this.#wsUrls = [wsUrl, ...extras.filter(url => url !== wsUrl)];
		this.#token = token;
		this.#maxReconnectDelayMs = options?.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS;
		this.#snapshot = this.#buildSnapshot();
	}

	connect(): void {
		if (this.#ws) return;
		this.#closedByUser = false;
		this.#attachOnlineListener();
		this.#openSocket();
	}

	#openSocket(): void {
		if (this.#ws || this.#closedByUser) return;
		const target = this.#wsUrls[this.#candidateIndex % this.#wsUrls.length] ?? this.#wsUrl;
		const wsUrl = buildAuthenticatedWsUrl(target, this.#token);
		const ws = new WebSocket(wsUrl);
		ws.onopen = () => {
			if (this.#ws !== ws) return;
			this.#onOpen();
		};
		ws.onmessage = (ev: MessageEvent) => {
			if (this.#ws !== ws) return;
			this.#onMessage(ev.data);
		};
		ws.onclose = (ev: CloseEvent) => {
			if (this.#ws !== ws) return;
			this.#onClose(ev.reason || "connection closed");
		};
		ws.onerror = () => {
			/* onclose fires after error */
		};
		this.#ws = ws;
	}

	#attachOnlineListener(): void {
		if (
			this.#onlineListenerAttached ||
			typeof window === "undefined" ||
			typeof window.addEventListener !== "function"
		) {
			return;
		}
		window.addEventListener("online", this.#onOnline);
		this.#onlineListenerAttached = true;
	}

	#detachOnlineListener(): void {
		if (
			!this.#onlineListenerAttached ||
			typeof window === "undefined" ||
			typeof window.removeEventListener !== "function"
		) {
			return;
		}
		window.removeEventListener("online", this.#onOnline);
		this.#onlineListenerAttached = false;
	}

	#clearReconnectTimer(): void {
		if (this.#reconnectTimer !== null) {
			clearTimeout(this.#reconnectTimer);
			this.#reconnectTimer = null;
		}
	}

	close(): void {
		this.#closedByUser = true;
		this.#clearReconnectTimer();
		this.#detachOnlineListener();
		const ws = this.#ws;
		this.#ws = null;
		ws?.close();
		this.#phase = "ended";
		this.#endedReason = "closed";
		this.#clearPending(new Error("closed"));
		this.#notify();
	}

	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	/** Cached stable reference; replaced strictly inside `#notify()`. */
	getSnapshot(): PeerSnapshot {
		return this.#snapshot;
	}

	#buildSnapshot(): PeerSnapshot {
		return {
			phase: this.#phase,
			endedReason: this.#endedReason,
			header: this.#header,
			entries: this.#entries,
			state: this.#state,
			agents: this.#agents,
			progress: this.#progress,
			lifecycle: this.#lifecycle,
			stream: this.#stream,
			streamDone: this.#streamDone,
			activeTools: this.#activeTools,
			working: this.#working,
			compacting: this.#compacting,
			roundDurations: this.#roundDurations,
			readOnly: false,
			workspace: this.#workspace,
			focusedSessionId: this.#sessionId,
			uiRequest: this.#uiRequest,
			uiRequestPending: false,
			approvalRequest: this.#approvals[0] ?? null,
			hostModels: this.#hostModels,
			approvals: this.#approvals,
			pendingAsks: this.#pendingAsks,
			pendingHandoffs: this.#pendingHandoffs,
			interactiveRequests: this.#interactiveRequests,
			projections: this.#projections,
			memoryActivity: this.#memoryActivity,
			paused: this.#paused,
		};
	}

	async sendPrompt(text: string, images?: ImageContent[]): Promise<void> {
		if (!this.#sessionId) {
			const created = (await this.#rpc("session.create", {}, { timeoutMs: 45_000 })) as {
				id?: string;
				sessionId?: string;
			};
			const createdId = created?.id ?? created?.sessionId ?? "";
			if (!createdId) throw new Error("session.create returned no session id");
			this.#sessionId = createdId;
			this.#notify();
			await this.#subscribeSession(createdId);
			void this.#refreshWorkspace().catch(() => {});
		}
		const owner = this.#header?.owner ?? this.#workspace?.find(s => s.id === this.#sessionId)?.owner;
		if (owner?.kind === "group") {
			await this.#rpc("group.send", { id: owner.id, text }, { timeoutMs: 60_000 });
			return;
		}
		const trimmed = text.trim();
		if (trimmed.startsWith("!") && trimmed.length > 1 && (!images || images.length === 0)) {
			await this.#rpc(
				"session.bashCommand",
				{ sessionId: this.#sessionId, command: trimmed },
				{ timeoutMs: 60_000 },
			);
			return;
		}
		await this.#rpc("session.send", {
			sessionId: this.#sessionId,
			text,
			clientId: this.#clientId,
			clientRequestId: crypto.randomUUID(),
			displayContext: detectClientSurface(),
			images: images && images.length > 0 ? images : undefined,
			deliverAs: "prompt",
		});
	}

	async sendUiRepair(
		text: string,
		options?: {
			auto?: boolean;
			signature?: string;
			targetKind?: "ui-block" | "widget";
			artifactKey?: string;
			toolCallId?: string;
			blockHash?: string;
			chainId?: string;
			attempt?: number;
		},
	): Promise<void> {
		if (!this.#sessionId) return;
		await this.#rpc("session.uiRepair", {
			sessionId: this.#sessionId,
			text,
			auto: options?.auto,
			signature: options?.signature,
			targetKind: options?.targetKind,
			artifactKey: options?.artifactKey,
			toolCallId: options?.toolCallId,
			blockHash: options?.blockHash,
			chainId: options?.chainId,
			attempt: options?.attempt,
		});
	}

	sendThinkingLevel(level: string | undefined): void {
		if (!this.#sessionId) return;
		void this.#rpc("session.thinking", { sessionId: this.#sessionId, level });
	}

	/**
	 * Switch the session's model over the daemon RPC.
	 *
	 * The host transport takes `provider/id` like the collab one, and splits it
	 * here because `session.setModel` wants the two apart — the provider half is
	 * what disambiguates two providers serving the same bare id.
	 */
	sendModel(model: string): void {
		if (!this.#sessionId) return;
		const slash = model.indexOf("/");
		const provider = slash > 0 ? model.slice(0, slash) : undefined;
		const id = slash > 0 ? model.slice(slash + 1) : model;
		void this.#rpc("session.setModel", {
			sessionId: this.#sessionId,
			model: provider === undefined ? { id } : { id, provider },
		}).catch(() => {
			// A refusal is the host's answer (unknown model, a generation-only
			// endpoint); the session state broadcast keeps the old model, which is
			// the truthful thing the UI should show.
		});
	}

	/**
	 * The daemon's catalogue, read once through `models.listAvailable`.
	 *
	 * The host transport has an RPC for this, so the list is fetched rather than
	 * carried on a frame. It is cached after the first successful answer: a
	 * profile's model set does not change between turns, and re-reading it every
	 * time the sheet opens would be a round trip for data that cannot have moved.
	 */
	get hostModels(): readonly HostModelOption[] {
		return this.#hostModels;
	}

	sendAbort(): void {
		if (!this.#sessionId) return;
		// TUI Esc parity: dequeue queued user messages before the abort (see
		// the daemon's session.abort handler) and restore their text into the
		// composer — without the clear, abort's post-abort drain auto-resumes
		// a queued steer and the stop reads as ignored.
		void this.#rpc("session.abort", { sessionId: this.#sessionId, clearQueue: true })
			.then(res => {
				const restored = asRecord(asRecord(res)?.restored);
				if (!restored) return;
				const items = [
					...(Array.isArray(restored.steering) ? restored.steering : []),
					...(Array.isArray(restored.followUp) ? restored.followUp : []),
				];
				const texts = items
					.map(item => (typeof asRecord(item)?.text === "string" ? (asRecord(item)!.text as string) : ""))
					.filter(t => t.length > 0);
				const images = items.flatMap(item => {
					const imgs = asRecord(item)?.images;
					return Array.isArray(imgs) ? imgs : [];
				});
				const text = texts.join("\n\n");
				if ((text.length > 0 || images.length > 0) && typeof window !== "undefined") {
					window.dispatchEvent(
						new CustomEvent("musepi-gui-restore-prompt", {
							detail: { text, ...(images.length > 0 ? { images } : {}), mode: "prepend" },
						}),
					);
				}
			})
			.catch(() => {});
	}

	selectWorkspaceSession(sessionId: string | null): void {
		const previous = this.#sessionId;
		if (previous && previous !== sessionId) {
			void this.#rpc("session.unsubscribe", { sessionId: previous }).catch(() => {});
		}
		if (sessionId === null) {
			this.#sessionId = null;
			this.#resetSessionState();
			this.#phase = "workspace";
			this.#notify();
			void this.#refreshWorkspace().catch(() => {});
			return;
		}
		if (previous === sessionId && this.#phase === "live") return;
		this.#sessionId = sessionId;
		this.#resetSessionState();
		this.#notify();
		void this.#subscribeSession(sessionId).catch(err => {
			this.#phase = "ended";
			this.#endedReason = err instanceof Error ? err.message : String(err);
			this.#notify();
		});
	}

	#resetSessionState(): void {
		this.#header = null;
		this.#entries = [];
		this.#state = null;
		this.#agents = [];
		this.#progress = new Map();
		this.#lifecycle = new Map();
		this.#stream = null;
		this.#streamDone = false;
		this.#activeTools = new Map();
		this.#working = false;
		this.#compacting = false;
		this.#paused = false;
		this.#roundDurations = new Map();
		this.#projections = new Map();
		this.#memoryActivity = null;
		this.#uiRequest = null;
		this.#uiRequestQueue = [];
		this.#pendingAsks = [];
		this.#askReqIds.clear();
		this.#approvals = [];
		this.#pendingHandoffs = [];
		this.#interactiveRequests = [];
	}

	sendUiResponse(reqId: number, value?: string): void {
		const requestId = this.#askReqIds.get(reqId);
		if (!requestId || !this.#sessionId) return;
		void this.rpc("session.askAnswer", {
			sessionId: this.#sessionId,
			requestId,
			answer: value ?? null,
		}).catch(() => {});
	}

	respondApproval(requestId: string, approve: boolean, options?: ApprovalResponseOptions): void {
		if (!this.#sessionId) return;
		const note = options?.note?.trim() ? options.note.trim() : undefined;
		if (!approve) {
			void this.rpc("tool.deny", {
				sessionId: this.#sessionId,
				requestId,
				...(note ? { note } : {}),
			}).catch(() => {});
			return;
		}
		if (options?.scope === "always") {
			void this.rpc("tool.alwaysAllow", {
				sessionId: this.#sessionId,
				requestId,
			}).catch(() => {});
			return;
		}
		if (options?.scope === "session") {
			void this.rpc("tool.allowForSession", {
				sessionId: this.#sessionId,
				requestId,
				...(note ? { note } : {}),
			}).catch(() => {});
			return;
		}
		void this.rpc("tool.approve", {
			sessionId: this.#sessionId,
			requestId,
			...(note ? { note } : {}),
		}).catch(() => {});
	}

	async restoreEntryPayload(entryId: string): Promise<SessionEntry | null> {
		if (!this.#sessionId) return null;
		const res = (await this.rpc("session.entryPayload", {
			sessionId: this.#sessionId,
			entryId,
		})) as { entry?: SessionEntry | null };
		const entry = res?.entry ?? null;
		if (entry) {
			let replaced = false;
			const next = this.#entries.map(item => {
				if (item.id === entry.id) {
					replaced = true;
					return entry;
				}
				return item;
			});
			if (replaced) {
				this.#entries = next;
				this.#notify();
			}
		}
		return entry;
	}

	async loadOlderHistory(beforeId?: string, maxMessages = 200): Promise<OlderHistoryPage> {
		if (!this.#sessionId) {
			return { entries: [], hasMore: false, remaining: 0, nextBeforeId: null, stale: true };
		}
		const anchor = beforeId ?? this.#entries[0]?.id;
		const res = (await this.rpc("session.history", {
			sessionId: this.#sessionId,
			...(anchor ? { beforeId: anchor } : {}),
			maxMessages,
		})) as Partial<OlderHistoryPage>;
		const page: OlderHistoryPage = {
			entries: Array.isArray(res?.entries) ? res.entries : [],
			hasMore: res?.hasMore === true,
			remaining: typeof res?.remaining === "number" ? res.remaining : 0,
			nextBeforeId: typeof res?.nextBeforeId === "string" ? res.nextBeforeId : null,
			stale: res?.stale === true,
		};
		if (!page.stale && page.entries.length > 0) {
			const seen = new Set(this.#entries.map(entry => entry.id));
			const fresh = page.entries.filter(entry => !seen.has(entry.id));
			if (fresh.length > 0) {
				this.#entries = [...fresh, ...this.#entries];
				this.#notify();
			}
		}
		return page;
	}

	sendAgentCmd(cmd: "chat" | "kill" | "revive", agentId: string, text?: string): void {
		if (cmd === "chat") {
			void this.rpc("agents.chat", { agentId, text });
		} else {
			void this.rpc(cmd === "kill" ? "agents.kill" : "agents.revive", { agentId });
		}
	}

	async fetchTranscript(agentId: string, fromByte: number): Promise<TranscriptResult | null> {
		try {
			const res = (await this.rpc("agents.transcript", { agentId, fromByte })) as {
				text?: string;
				newSize?: number;
				error?: string;
			};
			if (typeof res.error === "string") return { kind: "error", message: res.error };
			if (typeof res.text === "string" && typeof res.newSize === "number") {
				return { kind: "rows", text: res.text, newSize: res.newSize };
			}
			return null;
		} catch {
			return null;
		}
	}

	rpc<T>(method: string, params?: unknown, opts?: { timeoutMs?: number }): Promise<T> {
		const promise = this.#rpc(method, params, opts) as Promise<T>;
		if (WORKSPACE_REFRESH_METHODS.has(method)) {
			return promise.then(result => {
				void this.#refreshWorkspace().catch(() => {});
				return result;
			});
		}
		return promise;
	}

	#ensureDaemonSubscribed(): void {
		if (this.#daemonSubscribed) return;
		this.#daemonSubscribed = true;
		// Fire-and-forget: an older daemon without events.subscribe just
		// leaves us event-less, and consumers fall back to polling.
		void this.#rpc("events.subscribe", {}).catch(() => {});
	}

	/**
	 * Daemon global stream (`events.subscribe`): extensions.changed,
	 * bots.changed, session.reactions.changed, and `stt.download*`.
	 */
	onDaemonEvent(listener: (payload: Record<string, unknown>) => void): () => void {
		this.#daemonListeners.add(listener);
		this.#ensureDaemonSubscribed();
		return () => {
			this.#daemonListeners.delete(listener);
		};
	}

	onTerminalEvent(listener: (event: TerminalStreamEvent) => void): () => void {
		this.#terminalListeners.add(listener);
		return () => {
			this.#terminalListeners.delete(listener);
		};
	}

	get plaintext(): boolean {
		return false;
	}

	get workspace(): readonly WorkspaceSessionInfo[] | null {
		return this.#workspace;
	}

	get focusedSessionId(): string | null {
		return this.#sessionId;
	}

	get approvalRequest(): ApprovalRequest | null {
		return this.#approvals[0] ?? null;
	}

	#onOpen(): void {
		this.#reconnectAttempt = 0;
		this.#clearReconnectTimer();
		this.#daemonSubscribed = false;
		void this.#bootstrap();
	}

	/**
	 * Read the daemon's model catalogue once and notify the shell.
	 *
	 * `models.listAvailable` answers flat rows carrying `provider`, so the
	 * identity string (`provider/id`) and the display label are derived from the
	 * same row — the same rule the desktop's bot pickers use, so one model cannot
	 * read as two different things in two places.
	 */
	async #loadHostModels(): Promise<void> {
		try {
			const rows = (await this.#rpc("models.listAvailable", {})) as Array<{
				id?: unknown;
				name?: unknown;
				provider?: unknown;
			}>;
			const options: HostModelOption[] = (Array.isArray(rows) ? rows : [])
				.filter(row => typeof row?.id === "string" && row.id !== "" && typeof row.provider === "string")
				.map(row => ({
					id: `${row.provider as string}/${row.id as string}`,
					name: typeof row.name === "string" && row.name ? row.name : (row.id as string),
					provider: row.provider as string,
				}));
			if (options.length === 0) return;
			this.#hostModels = options;
			this.#notify();
		} catch {
			// A host that cannot enumerate models keeps the conversation working;
			// the sheet simply offers no switcher.
		}
	}

	#applyWorkspaceRows(rows: unknown): WorkspaceSessionInfo[] {
		const list = Array.isArray(rows) ? rows : [];
		const mapped: WorkspaceSessionInfo[] = [];
		for (const item of list) {
			const row = asRecord(item);
			if (!row) continue;
			const id = typeof row.id === "string" ? row.id : typeof row.sessionId === "string" ? row.sessionId : "";
			if (!id) continue;
			const rawTs = row.updatedAt ?? row.timestamp;
			const updatedAt =
				typeof rawTs === "number"
					? rawTs
					: typeof rawTs === "string"
						? Date.parse(rawTs) || Date.now()
						: Date.now();
			const agentRole = asRecord(row.agentRole);
			const roleId = agentRole?.id;
			const rawOwner = asRecord(row.owner);
			const owner: { kind: "bot" | "group"; id: string } | undefined =
				rawOwner && (rawOwner.kind === "bot" || rawOwner.kind === "group") && typeof rawOwner.id === "string"
					? { kind: rawOwner.kind, id: rawOwner.id }
					: roleId === "bot" || roleId === "group"
						? { kind: roleId, id: typeof agentRole?.ownerId === "string" ? agentRole.ownerId : id }
						: undefined;
			const ownerName =
				typeof row.ownerName === "string"
					? row.ownerName
					: typeof agentRole?.name === "string"
						? agentRole.name
						: undefined;
			const dm = row.dm === true || agentRole?.dm === true;
			const extended: WorkspaceSessionInfo & Record<string, unknown> = {
				id,
				title: typeof row.title === "string" ? row.title : null,
				cwd: typeof row.cwd === "string" ? row.cwd : null,
				messageCount: typeof row.messageCount === "number" ? row.messageCount : 0,
				working: row.working === true,
				paused: row.paused === true,
				live: row.live === true,
				updatedAt,
				...(typeof row.kind === "string" ? { kind: row.kind as WorkspaceSessionInfo["kind"] } : {}),
				...(owner ? { owner } : {}),
				...(ownerName ? { ownerName } : {}),
				...(dm ? { dm: true } : {}),
				...(row.readOnly === true ? { readOnly: true } : {}),
				...(typeof row.parentId === "string" || row.parentId === null ? { parentId: row.parentId } : {}),
				...(row.subagent === true ? { subagent: true } : {}),
				...(row.advisor === true ? { advisor: true } : {}),
				...(typeof row.agentCount === "number" ? { agentCount: row.agentCount } : {}),
				...(asRecord(row.presence) ? { presence: row.presence } : {}),
				...(asRecord(row.read) ? { read: row.read } : {}),
				...(typeof row.engine === "string" ? { engine: row.engine } : {}),
				...(typeof row.status === "string" ? { status: row.status } : {}),
				...(typeof row.model === "string" ? { model: row.model } : {}),
			};
			mapped.push(extended);
		}
		this.#workspace = mapped;
		this.#notify();
		return mapped;
	}

	async refreshWorkspace(): Promise<WorkspaceSessionInfo[]> {
		return this.#refreshWorkspace();
	}

	async #refreshWorkspace(): Promise<WorkspaceSessionInfo[]> {
		const rows = await this.#rpc("session.list", {});
		return this.#applyWorkspaceRows(rows);
	}

	async #subscribeSession(sessionId: string): Promise<void> {
		this.#sessionId = sessionId;
		const result = (await this.#rpc("session.subscribe", { sessionId })) as {
			initial: {
				header: SessionHeader;
				entries: SessionEntry[];
				state: SessionState;
				agents: AgentSnapshot[];
				activeTools?: Array<{
					toolCallId: string;
					toolName: string;
					args?: unknown;
					intent?: string;
					partialResult?: unknown;
				}>;
				agentsProgress?: Array<{ id: string; progress: SubagentProgressPayload }>;
				pendingApprovals?: unknown[];
				pendingAsks?: unknown[];
				pendingHandoffs?: unknown[];
				compacting?: boolean;
				paused?: boolean;
				roundDurations?: Record<string, number> | Array<[number, number]>;
				projections?: { values?: Record<string, unknown> };
			};
		};
		// Guard against switching sessions while subscribe was in flight.
		if (this.#sessionId !== sessionId) return;
		const initial = result.initial;
		this.#header = initial.header;
		this.#entries = initial.entries;
		this.#state = initial.state;
		this.#agents = initial.agents;
		this.#working = initial.state?.isStreaming === true;
		this.#compacting = initial.compacting === true;
		this.#paused = initial.paused === true;
		this.#activeTools = new Map();
		for (const tool of initial.activeTools ?? []) {
			this.#activeTools.set(tool.toolCallId, {
				toolCallId: tool.toolCallId,
				toolName: tool.toolName,
				args: tool.args,
				intent: tool.intent,
				partialResult: tool.partialResult,
				startedAt: Date.now(),
			});
		}
		this.#progress = new Map();
		for (const ap of initial.agentsProgress ?? []) {
			this.#progress.set(ap.id, ap.progress);
		}
		const nextDurations = new Map<number, number>();
		if (Array.isArray(initial.roundDurations)) {
			for (const entry of initial.roundDurations) {
				if (Array.isArray(entry) && typeof entry[0] === "number" && typeof entry[1] === "number") {
					nextDurations.set(entry[0], entry[1]);
				}
			}
		} else if (asRecord(initial.roundDurations)) {
			for (const [key, val] of Object.entries(initial.roundDurations!)) {
				const ts = Number(key);
				if (Number.isFinite(ts) && typeof val === "number") nextDurations.set(ts, val);
			}
		}
		this.#roundDurations = nextDurations;
		const nextProjections = new Map<string, unknown>();
		const projValues = asRecord(initial.projections?.values);
		if (projValues) {
			for (const [key, value] of Object.entries(projValues)) nextProjections.set(key, value);
		}
		this.#projections = nextProjections;
		this.#approvals = [];
		for (const rawApproval of initial.pendingApprovals ?? []) {
			const record = asRecord(rawApproval);
			const parsed = record ? parseApprovalRequest(record) : null;
			if (parsed) this.#upsertApproval(parsed);
		}
		this.#uiRequest = null;
		this.#uiRequestQueue = [];
		this.#pendingAsks = [];
		this.#askReqIds.clear();
		for (const rawAsk of initial.pendingAsks ?? []) {
			const record = asRecord(rawAsk);
			if (record) this.#enqueueAskRequest(record);
		}
		this.#pendingHandoffs = [];
		for (const rawHandoff of initial.pendingHandoffs ?? []) {
			const record = asRecord(rawHandoff);
			if (!record) continue;
			const kind = record.kind === "browser" ? "browser" : "computer";
			const parsed = parseHandoffPayload(kind, record);
			if (parsed) this.#pendingHandoffs.push(parsed);
		}
		this.#phase = "live";
		this.#notify();
	}

	async #bootstrap(): Promise<void> {
		try {
			this.#ensureDaemonSubscribed();
			// 1. Load workspace sessions and pick the most recent (or keep active on reconnect).
			// Call #rpc directly so #subscribeSession fires in the same microtask tick.
			const sessions = this.#applyWorkspaceRows(await this.#rpc("session.list", {}));
			let sessionId =
				this.#everConnected && this.#sessionId && sessions.some(s => s.id === this.#sessionId)
					? this.#sessionId
					: sessions[0]?.id;
			if (!sessionId) {
				// No sessions yet — create one (cwd defaults daemon-side).
				const created = (await this.#rpc("session.create", {}, { timeoutMs: 45_000 })) as {
					id?: string;
					sessionId?: string;
				};
				sessionId = created.id ?? created.sessionId ?? "";
				if (!sessionId) throw new Error("session.create returned no session id");
				void this.#refreshWorkspace().catch(() => {});
			}
			this.#everConnected = true;

			// 2. The model catalogue, read alongside the subscription so the sheet
			// has something to offer the first time it opens.
			void this.#loadHostModels();
			await this.#subscribeSession(sessionId);
		} catch (err) {
			if (!this.#closedByUser && this.#everConnected) {
				this.#phase = "reconnecting";
				this.#endedReason = err instanceof Error ? err.message : String(err);
				this.#notify();
				return;
			}
			this.#phase = "ended";
			this.#endedReason = err instanceof Error ? err.message : String(err);
			this.#notify();
		}
	}

	#onMessage(data: unknown): void {
		let msg: unknown;
		try {
			msg = typeof data === "string" ? JSON.parse(data) : data;
		} catch {
			return;
		}
		const record = asRecord(msg);
		if (!record) return;

		// JSON-RPC response.
		if ("jsonrpc" in record && "id" in record) {
			const response = record as {
				id: number;
				result?: unknown;
				error?: { code: number; message: string };
			};
			const pending = this.#pending.get(response.id);
			if (!pending) return;
			this.#pending.delete(response.id);
			clearTimeout(pending.timeout);
			if (response.error) {
				pending.reject(new Error(`RPC error ${response.error.code}: ${response.error.message}`));
			} else {
				pending.resolve(response.result);
			}
			return;
		}

		// Subscription event (bare { kind, seq, sessionId?, payload }).
		if (!("kind" in record)) return;
		const kind = record.kind;
		const payload = record.payload;
		if (typeof kind !== "string") return;
		const envelopeSessionId = typeof record.sessionId === "string" ? record.sessionId : undefined;
		const seq = typeof record.seq === "number" ? record.seq : 0;
		this.#handleStreamEvent(kind, payload, envelopeSessionId, seq);
	}

	#upsertApproval(approval: ExtendedApprovalRequest): void {
		const index = this.#approvals.findIndex(item => item.requestId === approval.requestId);
		if (index >= 0) {
			const next = [...this.#approvals];
			next[index] = approval;
			this.#approvals = next;
		} else {
			this.#approvals = [...this.#approvals, approval];
		}
	}

	#enqueueAskRequest(record: Record<string, unknown>): void {
		if (typeof record.requestId !== "string") return;
		const requestId = record.requestId;
		const title = typeof record.title === "string" ? record.title : "question";
		const mode: PendingAskRequest["mode"] =
			record.mode === "select" || record.mode === "input" || record.mode === "dialog" ? record.mode : "input";
		const options = Array.isArray(record.options)
			? record.options.filter((o): o is string => typeof o === "string")
			: undefined;
		const questions = Array.isArray(record.questions) ? record.questions : undefined;
		const pendingAsk: PendingAskRequest = {
			requestId,
			title,
			mode,
			...(options ? { options } : {}),
			...(record.multi === true ? { multi: true } : {}),
			...(typeof record.prefill === "string" ? { prefill: record.prefill } : {}),
			...(questions ? { questions } : {}),
		};
		const existingIdx = this.#pendingAsks.findIndex(item => item.requestId === requestId);
		if (existingIdx >= 0) {
			const next = [...this.#pendingAsks];
			next[existingIdx] = pendingAsk;
			this.#pendingAsks = next;
		} else {
			this.#pendingAsks = [...this.#pendingAsks, pendingAsk];
		}

		const numId = ++this.#askSeq;
		this.#askReqIds.set(numId, requestId);
		let draft: CollabUiRequest | null = null;
		if (mode === "select") {
			draft = {
				kind: "select",
				title,
				options: options ?? [],
				selectionMarker: record.multi === true ? "checkbox" : "radio",
				reqId: numId,
			};
		} else if (mode === "input") {
			draft = {
				kind: "editor",
				title,
				prefill: typeof record.prefill === "string" ? record.prefill : undefined,
				reqId: numId,
			};
		} else {
			// mode "dialog" (multi-question): keep the full ask in `pendingAsks`,
			// and project a single-question prompt when possible or surface a notice.
			this.#pushNotice("info", title);
		}
		if (draft) {
			if (!this.#uiRequest) this.#uiRequest = draft;
			else this.#uiRequestQueue = [...this.#uiRequestQueue, draft];
		}
	}

	#handleStreamEvent(kind: string, payload: unknown, envelopeSessionId?: string, seq = 0): void {
		const payloadRecord = asRecord(payload);
		const eventSessionId =
			envelopeSessionId ?? (typeof payloadRecord?.sessionId === "string" ? payloadRecord.sessionId : undefined);
		const isOtherSession =
			eventSessionId !== undefined && this.#sessionId !== null && eventSessionId !== this.#sessionId;

		if (kind === "event") {
			if (!payloadRecord) return;
			// Fan out daemon global events first regardless of sessionId.
			for (const listener of [...this.#daemonListeners]) listener(payloadRecord);
			const type = payloadRecord.type;
			if (type === "bots.changed" || type === "groups.changed" || type === "workspace.changed") {
				void this.#refreshWorkspace().catch(() => {});
				return;
			}
			if (type === "session.reactions.changed") {
				if (payloadRecord.sessionId === this.#sessionId && typeof payloadRecord.entryId === "string") {
					const prev = asRecord(this.#projections.get("session.reactions")) ?? {};
					const nextReactions = { ...prev, [payloadRecord.entryId]: payloadRecord.reactions };
					this.#projections = new Map(this.#projections).set("session.reactions", nextReactions);
					this.#notify();
				}
				return;
			}
			if (isOtherSession) return;
			this.#applyEvent(payloadRecord);
			this.#notify();
			return;
		}

		if (isOtherSession && SESSION_SCOPED_STREAM_KINDS.has(kind)) return;

		if (INTERACTIVE_REQUEST_KINDS.has(kind)) {
			if (!payloadRecord || typeof payloadRecord.requestId !== "string") return;
			const reqKind = kind as InteractiveRequest["kind"];
			const item: InteractiveRequest = {
				requestId: payloadRecord.requestId,
				kind: reqKind,
				payload: payloadRecord,
			};
			const existingIdx = this.#interactiveRequests.findIndex(r => r.requestId === item.requestId);
			this.#interactiveRequests =
				existingIdx >= 0
					? this.#interactiveRequests.map((r, idx) => (idx === existingIdx ? item : r))
					: [...this.#interactiveRequests, item];
			if (reqKind === "computer-handoff-request" || reqKind === "browser-handoff") {
				const handoff = parseHandoffPayload(reqKind === "browser-handoff" ? "browser" : "computer", payloadRecord);
				if (handoff) {
					const hIdx = this.#pendingHandoffs.findIndex(h => h.requestId === handoff.requestId);
					this.#pendingHandoffs =
						hIdx >= 0
							? this.#pendingHandoffs.map((h, idx) => (idx === hIdx ? handoff : h))
							: [...this.#pendingHandoffs, handoff];
				}
			}
			for (const listener of [...this.#daemonListeners]) listener({ ...payloadRecord, type: kind });
			this.#notify();
			return;
		}

		const endStartKind = INTERACTIVE_REQUEST_END_TO_START[kind];
		if (endStartKind) {
			if (!payloadRecord || typeof payloadRecord.requestId !== "string") return;
			const requestId = payloadRecord.requestId;
			this.#interactiveRequests = this.#interactiveRequests.filter(r => r.requestId !== requestId);
			if (endStartKind === "computer-handoff-request" || endStartKind === "browser-handoff") {
				this.#pendingHandoffs = this.#pendingHandoffs.filter(h => h.requestId !== requestId);
			}
			for (const listener of [...this.#daemonListeners]) listener({ ...payloadRecord, type: kind });
			this.#notify();
			return;
		}

		switch (kind) {
			case "entry": {
				if (!payloadRecord) return;
				const entry = payloadRecord as unknown as SessionEntry;
				this.#entries = [...this.#entries, entry];
				if (this.#stream && entry.type === "message" && entry.message.role === "assistant") {
					this.#stream = null;
					this.#streamDone = false;
				}
				break;
			}
			case "state": {
				if (!payloadRecord) return;
				this.#state = payloadRecord as unknown as SessionState;
				this.#working = this.#state?.isStreaming === true;
				break;
			}
			case "projection": {
				const changes = payloadRecord?.changes;
				if (!Array.isArray(changes)) return;
				const next = new Map(this.#projections);
				let changed = false;
				for (const change of changes) {
					const rec = asRecord(change);
					if (!rec || typeof rec.key !== "string") continue;
					next.set(rec.key, rec.value);
					changed = true;
				}
				if (!changed) return;
				this.#projections = next;
				break;
			}
			case "memory-activity": {
				if (
					!payloadRecord ||
					typeof payloadRecord.kind !== "string" ||
					typeof payloadRecord.backend !== "string" ||
					typeof payloadRecord.scope !== "string"
				) {
					return;
				}
				this.#memoryActivity = {
					seq: ++this.#memoryActivitySeq,
					kind: payloadRecord.kind,
					backend: payloadRecord.backend,
					scope: payloadRecord.scope,
					...(typeof payloadRecord.count === "number" ? { count: payloadRecord.count } : {}),
					at: typeof payloadRecord.at === "number" ? payloadRecord.at : Date.now(),
				};
				break;
			}
			case "title": {
				const title = typeof payloadRecord?.title === "string" ? payloadRecord.title : null;
				if (this.#header) this.#header = { ...this.#header, title: title ?? undefined };
				if (this.#workspace && this.#sessionId) {
					this.#workspace = this.#workspace.map(s => (s.id === this.#sessionId ? { ...s, title } : s));
				}
				break;
			}
			case "pause-state": {
				const paused = payloadRecord?.paused === true;
				this.#paused = paused;
				if (this.#workspace && this.#sessionId) {
					this.#workspace = this.#workspace.map(s => (s.id === this.#sessionId ? { ...s, paused } : s));
				}
				break;
			}
			case "agent-progress": {
				if (!payloadRecord || typeof payloadRecord.id !== "string" || !("progress" in payloadRecord)) {
					return;
				}
				this.#progress = new Map(this.#progress).set(
					payloadRecord.id,
					payloadRecord.progress as SubagentProgressPayload,
				);
				break;
			}
			case "agent-lifecycle": {
				if (!payloadRecord || typeof payloadRecord.id !== "string") return;
				this.#lifecycle = new Map(this.#lifecycle).set(
					payloadRecord.id,
					payloadRecord as unknown as SubagentLifecyclePayload,
				);
				break;
			}
			case "stream-end": {
				this.#phase = "ended";
				this.#endedReason =
					payloadRecord && typeof payloadRecord.reason === "string" ? payloadRecord.reason : "stream ended";
				break;
			}
			case "approval-request": {
				const parsed = payloadRecord ? parseApprovalRequest(payloadRecord) : null;
				if (!parsed) return;
				this.#upsertApproval(parsed);
				break;
			}
			case "approval-request-end": {
				if (!payloadRecord || typeof payloadRecord.requestId !== "string") return;
				const next = this.#approvals.filter(item => item.requestId !== payloadRecord.requestId);
				if (next.length === this.#approvals.length) return;
				this.#approvals = next;
				break;
			}
			case "ask-request": {
				if (!payloadRecord || typeof payloadRecord.requestId !== "string") return;
				this.#enqueueAskRequest(payloadRecord);
				break;
			}
			case "ask-request-end": {
				if (!payloadRecord || typeof payloadRecord.requestId !== "string") return;
				const reqId = payloadRecord.requestId;
				this.#pendingAsks = this.#pendingAsks.filter(item => item.requestId !== reqId);
				for (const [numId, mappedId] of this.#askReqIds) {
					if (mappedId !== reqId) continue;
					this.#askReqIds.delete(numId);
					if (this.#uiRequest?.reqId === numId) {
						const [next, ...rest] = this.#uiRequestQueue;
						this.#uiRequest = next ?? null;
						this.#uiRequestQueue = rest;
					} else {
						this.#uiRequestQueue = this.#uiRequestQueue.filter(item => item.reqId !== numId);
					}
				}
				break;
			}
			case "provider-auth":
			case "provider-prompt":
			case "provider-progress": {
				if (!payloadRecord) return;
				for (const listener of [...this.#daemonListeners]) listener({ ...payloadRecord, type: kind });
				return;
			}
			case "recap": {
				if (payloadRecord && typeof payloadRecord.text === "string") {
					this.#pushNotice("info", payloadRecord.text);
				}
				break;
			}
			case "terminal-output":
			case "terminal-exit":
			case "terminal-state": {
				const event: TerminalStreamEvent = {
					kind,
					seq,
					payload: payloadRecord ?? {},
				};
				for (const listener of [...this.#terminalListeners]) listener(event);
				return;
			}
			default:
				return;
		}
		this.#notify();
	}

	#applyEvent(event: Record<string, unknown>): void {
		// Mirrors PeerClient.#applyEvent. Fields are narrowed with `in`
		// before use; the event payload is the daemon's wire agent event.
		const type = event.type;
		if (typeof type !== "string") return;

		switch (type) {
			case "message_start":
			case "message_update":
			case "message_end": {
				const message = asRecord(event.message);
				if (message && message.role === "assistant") {
					// Protocol contract: message payload is an AssistantMessage.
					this.#stream = message as unknown as AssistantMessage;
					this.#streamDone = type === "message_end";
				} else if (type === "message_end" && message && message.role === "bashExecution") {
					// session.bashCommand broadcasts message_end without an entry frame;
					// append it locally so `!cmd` shell cards render live on Mobile/Harmony.
					const ts = typeof message.timestamp === "number" ? message.timestamp : Date.now();
					const syntheticId = `__bash-${ts}-${String(message.command ?? "").slice(0, 24)}`;
					if (!this.#entries.some(entry => entry.id === syntheticId)) {
						this.#entries = [
							...this.#entries,
							{
								type: "message",
								id: syntheticId,
								parentId: this.#entries[this.#entries.length - 1]?.id ?? null,
								timestamp: new Date(ts).toISOString(),
								message: message as unknown as Extract<SessionEntry, { type: "message" }>["message"],
							} satisfies SessionEntry,
						];
					}
				}
				break;
			}
			case "tool_execution_start":
			case "tool_execution_update":
			case "tool_execution_end": {
				const toolCallId = event.toolCallId;
				if (typeof toolCallId !== "string") return;
				if (type === "tool_execution_end") {
					const next = new Map(this.#activeTools);
					next.delete(toolCallId);
					this.#activeTools = next;
					break;
				}
				const toolName = event.toolName;
				if (typeof toolName !== "string") return;
				const existing = this.#activeTools.get(toolCallId);
				const tool: ActiveTool = existing
					? { ...existing, partialResult: event.partialResult }
					: {
							toolCallId,
							toolName,
							args: event.args,
							intent: typeof event.intent === "string" ? event.intent : undefined,
							partialResult: event.partialResult,
							startedAt: Date.now(),
						};
				this.#activeTools = new Map(this.#activeTools).set(toolCallId, tool);
				break;
			}
			case "agent_start":
				this.#working = true;
				break;
			case "agent_end":
				this.#working = false;
				// Freeze this run's total under the SHARED record contract
				// (pi-wire roundDurationRecord — the same helper the daemon and
				// every other GUI write side call, so host-rendered totals share
				// ONE key space with daemon-seeded snapshots). The final
				// message's entry frame can land AFTER agent_end — the stream
				// ghost still holds it then (cleared once the entry folds in) —
				// so fold the ghost in as a synthetic tail entry before
				// computing, or the end anchor would stop at the last tool
				// result and undercount the reply generation.
				{
					const ghost = this.#stream?.role === "assistant" ? this.#stream : undefined;
					const last = this.#entries[this.#entries.length - 1];
					const entries =
						ghost !== undefined && (last === undefined || entryStartMs(last) < ghost.timestamp)
							? [
									...this.#entries,
									{
										type: "message",
										id: "__stream-ghost__",
										parentId: null,
										timestamp: new Date(ghost.timestamp).toISOString(),
										message: ghost,
									} satisfies SessionEntry,
								]
							: this.#entries;
					const rec = roundDurationRecord(entries);
					if (rec) this.#roundDurations = new Map(this.#roundDurations).set(rec.turnStartMs, rec.durationMs);
				}
				break;
			case "notice": {
				const level = event.level;
				const message = event.message;
				if ((level === "info" || level === "error" || level === "warning") && typeof message === "string") {
					this.#pushNotice(level, message);
				}
				break;
			}
			case "auto_retry_start": {
				const attempt = event.attempt;
				const maxAttempts = event.maxAttempts;
				const errorMessage = event.errorMessage;
				if (typeof attempt === "number" && typeof maxAttempts === "number" && typeof errorMessage === "string") {
					this.#pushNotice("info", `retry ${attempt}/${maxAttempts}: ${errorMessage}`, "session:retry");
				}
				break;
			}
			case "auto_retry_end": {
				if (event.success === false) {
					this.#pushNotice(
						"error",
						typeof event.finalError === "string" ? event.finalError : "retry failed",
						"session:retry",
					);
				} else {
					dismissActionToastSource("session:retry");
				}
				break;
			}
			case "auto_compaction_start": {
				// `compacting` suppresses the model-liveness pill while a
				// compaction owns the wait, so it stays true for every lane; only
				// the visible MARK is lane-dependent. A bot conversation keeps
				// its context rewrite unnoticeable.
				this.#compacting = true;
				if (!showsCompactionMarks(laneOfHeader(this.#header))) break;
				const reason = event.reason;
				if (typeof reason === "string") {
					this.#pushNotice("info", `compacting context (${reason})`, "session:compaction");
				}
				break;
			}
			case "auto_compaction_end": {
				this.#compacting = false;
				if (!showsCompactionMarks(laneOfHeader(this.#header))) break;
				if (event.skipped === true) {
					dismissActionToastSource("session:compaction");
					break;
				}
				this.#pushNotice(
					"info",
					event.aborted === true
						? "compaction aborted"
						: typeof event.errorMessage === "string"
							? `compaction failed: ${event.errorMessage}`
							: "context compacted",
					"session:compaction",
				);
				break;
			}
			case "prompt_dropped": {
				const droppedText = typeof event.text === "string" ? event.text : "";
				const droppedImages = Array.isArray(event.images) ? event.images : undefined;
				if (typeof window !== "undefined" && (droppedText.length > 0 || (droppedImages?.length ?? 0) > 0)) {
					window.dispatchEvent(
						new CustomEvent("musepi-gui-restore-prompt", {
							detail: {
								text: droppedText,
								...(droppedImages && droppedImages.length > 0 ? { images: droppedImages } : {}),
								mode: "prepend",
							},
						}),
					);
				}
				break;
			}
			case "session_leaf_moved": {
				if (Array.isArray(event.pathEntries)) {
					this.#entries = event.pathEntries as SessionEntry[];
				} else if (this.#sessionId) {
					void this.#subscribeSession(this.#sessionId).catch(() => {});
				}
				break;
			}
			default:
				// turn_start, turn_end, thinking_level_changed, irc_message,
				// ttsr_triggered — ignore for the minimal host view.
				break;
		}
	}

	#pushNotice(level: "info" | "warning" | "error", message: string, dedupeKey?: string): void {
		pushActionToast({ kind: level, message, dedupeKey });
	}

	#onClose(reason: string): void {
		this.#ws = null;
		this.#clearPending(new Error(`disconnected: ${reason}`));
		if (this.#closedByUser) {
			this.#phase = "ended";
			this.#endedReason = reason;
			this.#notify();
			return;
		}
		this.#phase = "reconnecting";
		this.#endedReason = reason;
		this.#notify();
		if (this.#wsUrls.length > 1) {
			this.#candidateIndex = (this.#candidateIndex + 1) % this.#wsUrls.length;
		}
		const delay = Math.min(
			BASE_RECONNECT_DELAY_MS * 2 ** Math.min(this.#reconnectAttempt, 6),
			this.#maxReconnectDelayMs,
		);
		this.#reconnectAttempt += 1;
		this.#clearReconnectTimer();
		this.#reconnectTimer = setTimeout(() => {
			this.#reconnectTimer = null;
			this.#openSocket();
		}, delay);
	}

	#rpc(method: string, params: unknown, opts?: { timeoutMs?: number }): Promise<unknown> {
		return new Promise<unknown>((resolve, reject) => {
			if (!this.#ws || (typeof this.#ws.readyState === "number" && this.#ws.readyState !== 1)) {
				reject(new Error(`RPC socket not open: ${method}`));
				return;
			}
			const id = ++this.#rpcSeq;
			this.#pending.set(id, {
				resolve,
				reject,
				timeout: setTimeout(() => {
					this.#pending.delete(id);
					reject(new Error(`RPC timeout: ${method}`));
				}, opts?.timeoutMs ?? RPC_TIMEOUT_MS),
			});
			this.#ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
		});
	}

	#clearPending(reason: Error): void {
		for (const [, pending] of this.#pending) {
			clearTimeout(pending.timeout);
			pending.reject(reason);
		}
		this.#pending.clear();
	}

	#notify(): void {
		this.#snapshot = this.#buildSnapshot();
		for (const listener of this.#listeners) {
			try {
				listener();
			} catch {
				// listener error — non-fatal
			}
		}
	}
}
