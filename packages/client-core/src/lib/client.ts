/**
 * Peer-side session replica for the collab web client.
 *
 * Owns the relay socket, applies host frames in strict arrival order, and
 * exposes an immutable {@link PeerSnapshot} through a
 * `useSyncExternalStore`-compatible subscribe/getSnapshot pair. The snapshot
 * object (and every replaced collection inside it) gets a new reference per
 * applied frame, so React change detection is reference equality all the way.
 */

import { COLLAB_PROTO, CollabSocket, encodeBase64Url, importRoomKey, parseCollabLink } from "@musepi/collab-proto";
import {
	type AgentSnapshot,
	type AssistantMessage,
	type CollabAskRequest,
	type CollabUiRequest,
	type CollabUiResponseValue,
	entryStartMs,
	type HostFrame,
	type ImageContent,
	type PeerFrame,
	roundDurationRecord,
	type SessionEntry,
	type SessionHeader,
	type SessionState,
	type SubagentLifecyclePayload,
	type SubagentProgressPayload,
	type ToolApprovalRequest,
	type WorkspaceSessionInfo,
} from "@musepi/pi-wire";
import { laneOfHeader, showsCompactionMarks } from "../components/shell/session-lane.js";
import type { TranslationKey } from "../i18n/index.js";
import { t } from "../i18n/index.js";
import { dismissActionToastSource, pushActionToast } from "./action-toast";

export type ConnectionPhase = "connecting" | "waiting" | "live" | "workspace" | "reconnecting" | "ended";

/** Listener notification window: frames inside it coalesce into one render. */
const BATCH_WINDOW_MS = 16;

export interface ActiveTool {
	toolCallId: string;
	toolName: string;
	args: unknown;
	intent?: string;
	partialResult?: unknown;
	startedAt: number;
}

/** A tool call awaiting the authoritative host's approve/deny decision. */
export type ApprovalRequest = ToolApprovalRequest;

export interface ApprovalResponseOptions {
	scope?: "once" | "session" | "always";
	note?: string;
}

export interface ExtendedApprovalRequest extends ApprovalRequest {
	alwaysAllow?: { dirs: string[]; scope: "bot" | "group"; roomId?: string };
	origin?: "interactive" | "routine" | "webhook" | "delegation" | "channel";
	expiresAt?: number;
	onceOnly?: boolean;
}

export interface PendingAskRequest {
	requestId: string;
	title: string;
	mode: "select" | "input" | "dialog";
	options?: string[];
	multi?: boolean;
	prefill?: string;
	questions?: unknown[];
}

export interface PendingHandoff {
	requestId: string;
	kind: "computer" | "browser";
	reason: string;
	origin?: string;
	botId?: string;
}

export interface InteractiveRequest {
	requestId: string;
	kind:
		| "computer-handoff-request"
		| "browser-handoff"
		| "secret-request"
		| "secret-proxy-approval"
		| "credential-use-request"
		| "code-request"
		| "mail-connect-request"
		| "mail-send-request"
		| "mcp-auth-request"
		| "connector-request";
	payload: Record<string, unknown>;
}

export interface MemoryActivityNotice {
	seq: number;
	kind: string;
	backend: string;
	scope: string;
	count?: number;
	at: number;
}

export interface OlderHistoryPage {
	entries: SessionEntry[];
	hasMore: boolean;
	remaining: number;
	nextBeforeId: string | null;
	stale: boolean;
}

/** One live PTY event from an attached host terminal. */
export interface TerminalStreamEvent {
	kind: "terminal-output" | "terminal-exit" | "terminal-state";
	seq: number;
	payload: Record<string, unknown>;
}

/** The client surface the shell renders against — shared by the collab peer
 *  (PeerClient) and the daemon host (HostClient) transports. The host view
 *  implements the workspace/UI-request members as inert stubs. */
export interface SessionClient {
	subscribe(listener: () => void): () => void;
	getSnapshot(): PeerSnapshot;
	sendPrompt(text: string, images?: ImageContent[]): Promise<void>;
	/** Deliver a hidden renderer diagnostic (`display: false` custom message)
	 *  asking the agent to repair a broken GenUI block without inserting a user bubble. */
	sendUiRepair?(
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
	): Promise<void>;

	/** Session-level config (thinking ladder) — sanitized host-side; the UI
	 *  updates from the returned `state` broadcast, never optimistically. */
	sendThinkingLevel(level: string | undefined): void;
	/** Switch the session's model (`provider/id`, as `hostModels` reports it).
	 *  The host resolves it against its own list, so an unknown value is refused
	 *  there; the UI follows the `state` broadcast like the thinking ladder. */
	sendModel(model: string): void;
	/** Models the host offered when this peer joined. Empty when it offered none
	 *  (an older host, or a session whose catalogue cannot be read). */
	readonly hostModels: readonly HostModelOption[];
	sendAbort(): void;
	selectWorkspaceSession(sessionId: string | null): void;
	sendUiResponse(reqId: number, value?: CollabUiResponseValue): void;
	sendAgentCmd(cmd: "chat" | "kill" | "revive", agentId: string, text?: string): void;
	fetchTranscript(agentId: string, fromByte: number): Promise<TranscriptResult | null>;
	/** `opts.timeoutMs` raises the per-call cap for long-running methods —
	 *  stt.transcribe loads a GB-scale local model on first use (the host
	 *  transport enforces its own default cap; the collab link has none and
	 *  accepts the argument for interface parity). */
	rpc<T>(method: string, params?: unknown, opts?: { timeoutMs?: number }): Promise<T>;
	/**
	 * Daemon **global** event stream (`events.subscribe` — extensions.changed,
	 * stt.downloadProgress / Done / Error). Only the host transport carries
	 * these: a collab link has no `stt.*` RPC and its `t:"event"` frames are
	 * session-scoped, so the collab peer hands back an inert unsubscribe.
	 * Payloads are untyped daemon bags — narrow with `isSttDownloadEvent`.
	 */
	onDaemonEvent(listener: (payload: Record<string, unknown>) => void): () => void;
	/** Live PTY output/state for a terminal this client attached. Optional so
	 *  test fakes can omit it; PeerClient and HostClient both implement it. */
	onTerminalEvent?(listener: (event: TerminalStreamEvent) => void): () => void;
	/** Pending tool approval for the host to approve/deny (see
	 *  {@link ApprovalRequest}); null when none. Writable collab peers receive
	 *  the same queue as the daemon host; read-only peers never receive it. */
	readonly approvalRequest: ApprovalRequest | null;
	respondApproval(requestId: string, approve: boolean, options?: ApprovalResponseOptions): void;
	restoreEntryPayload?(entryId: string): Promise<SessionEntry | null>;
	loadOlderHistory?(beforeId?: string, maxMessages?: number): Promise<OlderHistoryPage>;
	readonly plaintext: boolean;
	readonly workspace: readonly WorkspaceSessionInfo[] | null;
	readonly focusedSessionId: string | null;
}

/**
 * One model the HOST offered when this peer joined.
 *
 * `id` is `provider/id`, which is both what a picker shows and exactly what
 * `sendModel` hands back — one spelling for the whole round trip, so a choice
 * the picker rendered can never fail to resolve. `name` is the display label
 * the host's own catalogue uses.
 */
export interface HostModelOption {
	id: string;
	name: string;
	provider: string;
}

export interface PeerSnapshot {
	phase: ConnectionPhase;
	endedReason: string | null;
	header: SessionHeader | null;
	entries: readonly SessionEntry[];
	state: SessionState | null;
	agents: readonly AgentSnapshot[];
	/** Keyed by `payload.progress.id`. */
	progress: ReadonlyMap<string, SubagentProgressPayload>;
	/** Keyed by `payload.id`. */
	lifecycle: ReadonlyMap<string, SubagentLifecyclePayload>;
	/** Streaming assistant ghost; held until the matching entry lands. */
	stream: AssistantMessage | null;
	streamDone: boolean;
	activeTools: ReadonlyMap<string, ActiveTool>;
	/** agent_start..agent_end, reconciled by state.isStreaming. */
	working: boolean;
	/** auto_compaction in flight (start event without its end) — suppresses
	 *  the chat-level working indicator; the compaction notice owns the wait
	 *  feedback (design doc §B judgment table). */
	compacting: boolean;
	/** Frozen per-round totals (final assistant msg ts → ms) — each completed
	 *  round's "已工作 X 秒" stays under its final message. */
	roundDurations: ReadonlyMap<number, number>;
	/** True when this peer joined through a read-only (view) link. */
	readOnly: boolean;
	/** Multi-session workspace directory (workspace-mode shares). */
	workspace: readonly WorkspaceSessionInfo[] | null;
	/** Session currently streamed after a workspace focus; null on the directory. */
	focusedSessionId: string | null;
	/** Pending host-side UI request (`ask` select/editor) this peer can answer. */
	uiRequest: CollabUiRequest | null;
	/** True while a multi-select (checkbox) ui-request awaits the host's
	 *  re-issue after the peer toggled an option — the dialog stays mounted
	 *  and options are disabled until the follow-up frame arrives. */
	uiRequestPending: boolean;
	/** Pending tool approval shared by the daemon host and writable peers. */
	approvalRequest: ApprovalRequest | null;
	/** Reactive copy of the models offered by the host/daemon. */
	hostModels?: readonly HostModelOption[];
	/** Full pending approval queue preserving extended daemon metadata. */
	approvals?: readonly ExtendedApprovalRequest[];
	/** Pending ask cards including multi-question dialogs. */
	pendingAsks?: readonly PendingAskRequest[];
	/** Pending computer or browser handoffs awaiting user action. */
	pendingHandoffs?: readonly PendingHandoff[];
	/** Pending interactive secret/auth/connector/mail/handoff requests. */
	interactiveRequests?: readonly InteractiveRequest[];
	/** Host-computed session projections (e.g. `session.reactions`, todos, goals). */
	projections?: ReadonlyMap<string, unknown>;
	/** Latest memory write reported in this session. */
	memoryActivity?: MemoryActivityNotice | null;
	/** Whether the focused session is currently paused. */
	paused?: boolean;
}
const TRANSCRIPT_TIMEOUT_MS = 10_000;
/** Default RPC deadline so silent half-open mobile links cannot hang forever. */
const DEFAULT_RPC_TIMEOUT_MS = 30_000;
/** Mirrors the TUI peer's WELCOME_TIMEOUT_MS: a host that never answers hello ends the join. */
const WELCOME_TIMEOUT_MS = 30_000;
/** Mirrors the TUI peer's SNAPSHOT_PROGRESS_TIMEOUT_MS: every snapshot chunk must make progress. */
const SNAPSHOT_PROGRESS_TIMEOUT_MS = 30_000;

/**
 * One fetch-transcript round trip.
 * - `rows`: decoded JSONL from `fromByte`; `newSize` is the next offset base.
 * - `error`: terminal read failure reported by the host (unchanged cursor);
 *   callers must surface it and stop polling instead of hot retrying.
 * Transient failures (timeout, session end) resolve `null` and are retryable.
 */
export type TranscriptResult = { kind: "rows"; text: string; newSize: number } | { kind: "error"; message: string };

interface PendingTranscript {
	resolve: (result: TranscriptResult | null) => void;
	timer: Timer;
}

interface PendingRpc {
	resolve: (data: unknown) => void;
	reject: (err: Error) => void;
	/** Deadline timer armed only when the caller passed `opts.timeoutMs`. */
	timer?: Timer;
}

/** This browser profile's stable device id, kept in local storage. */
const DEVICE_PROFILE_STORAGE_KEY = "musepi-collab-device-profile";

let cachedDeviceClaim: { id: string; kind?: string; platform?: string; browser?: string } | undefined;
let deviceClaimResolved = false;

/**
 * The device this client claims at hello: a stable per-profile id (survives
 * reconnects, so the host directory can tell a returning phone from a new
 * peer) plus display facts parsed from the user agent. Display facts only —
 * the claim grants nothing by itself.
 */
function collabDeviceClaim(): { id: string; kind?: string; platform?: string; browser?: string } | undefined {
	if (deviceClaimResolved) return cachedDeviceClaim;
	deviceClaimResolved = true;
	try {
		const storage = globalThis.localStorage;
		let id = storage?.getItem(DEVICE_PROFILE_STORAGE_KEY) ?? undefined;
		if (!id) {
			id = globalThis.crypto.randomUUID();
			storage?.setItem(DEVICE_PROFILE_STORAGE_KEY, id);
		}
		const userAgent = globalThis.navigator?.userAgent ?? "";
		const kind = /Android|iPhone|iPod/i.test(userAgent)
			? "phone"
			: /iPad|Tablet/i.test(userAgent)
				? "tablet"
				: "desktop";
		const browser = /Edg\//.test(userAgent)
			? "Edge"
			: /Chrome\//.test(userAgent)
				? "Chrome"
				: /Firefox\//.test(userAgent)
					? "Firefox"
					: /Safari\//.test(userAgent)
						? "Safari"
						: undefined;
		const platform = globalThis.navigator?.platform || undefined;
		cachedDeviceClaim = { id, kind, platform, browser };
	} catch {
		cachedDeviceClaim = undefined;
	}
	return cachedDeviceClaim;
}

export class PeerClient {
	readonly #socket: CollabSocket<HostFrame, PeerFrame>;
	readonly #name: string;
	/** Invoked once when the first `welcome` frame lands — the host accepted
	 *  the join. Used by the app shell to persist the connection (recent
	 *  list, URL hash) only after the handshake actually succeeded; a failed
	 *  or timed-out connect never fires it. */
	onWelcome?: () => void;
	/** Plaintext (no E2E) peer — browser on insecure http without crypto.subtle. */
	readonly #plaintext: boolean;
	/** base64url write token from a full link; absent when joined via a view link. */
	readonly #writeToken: string | undefined;
	/** Stable device claim sent with hello (see `collabDeviceClaim`). */
	readonly #device = collabDeviceClaim();
	readonly #listeners = new Set<() => void>();
	readonly #terminalListeners = new Set<(event: TerminalStreamEvent) => void>();
	readonly #pendingTranscripts = new Map<number, PendingTranscript>();
	readonly #pendingRpcs = new Map<number, PendingRpc>();
	#reqSeq = 0;
	#rpcSeq = 0;
	#everConnected = false;
	/** Set by a reconnect, consumed on the next welcome (see #handleOpen). */
	#refocusOnWelcome = false;
	#welcomed = false;
	/** Endpoint the current/last socket attempt dialled (candidate walk). */
	#routeAddress: string | null = null;
	/** Welcome budget, stretched by the extra candidates a link may carry. */
	readonly #welcomeTimeoutMs: number;
	#welcomeTimer: Timer | null = null;
	#snapshotProgressTimer: Timer | null = null;

	/**
	 * Connection lifecycle. Legal transitions (enforced only by convention at
	 * the single assignment point {@link PeerClient.#setPhase}; every other
	 * field mutation commits through #commit):
	 *
	 *   connecting ─→ waiting ─→ live ─→ reconnecting ─→ waiting/live/workspace
	 *       │           │         │            │
	 *       ├→ workspace┤         ├→ workspace ┤→ ended (terminal)
	 *       └───────────┴─────────┴────────────┘
	 *   ended ─→ connecting   (only via an explicit connect() rejoin)
	 */
	#phase: ConnectionPhase = "connecting";
	#endedReason: string | null = null;
	#header: SessionHeader | null = null;
	#entries: readonly SessionEntry[] = [];
	#state: SessionState | null = null;
	#agents: readonly AgentSnapshot[] = [];
	#progress: ReadonlyMap<string, SubagentProgressPayload> = new Map();
	#lifecycle: ReadonlyMap<string, SubagentLifecyclePayload> = new Map();
	#stream: AssistantMessage | null = null;
	#streamDone = false;
	#activeTools: ReadonlyMap<string, ActiveTool> = new Map();
	#working = false;
	/** auto_compaction_start seen without its end event — while true the
	 *  chat-level working indicator is suppressed (the compaction notice
	 *  owns the wait feedback; design doc §B). */
	#compacting = false;
	#roundDurations: ReadonlyMap<number, number> = new Map();
	#readOnly = false;
	/** Models the host offered in its welcome; empty when it offered none. */
	#hostModels: readonly HostModelOption[] = [];
	#workspace: readonly WorkspaceSessionInfo[] | null = null;
	#focusedSessionId: string | null = null;
	#uiRequest: CollabUiRequest | null = null;
	#uiRequestPending = false;
	#uiRequestQueue: CollabUiRequest[] = [];
	#approvalRequest: ApprovalRequest | null = null;
	#approvalQueue: ApprovalRequest[] = [];
	#pendingAsks: PendingAskRequest[] = [];
	#askReqIds = new Map<number, string>();
	#askSeq = 0;
	#snapshot: PeerSnapshot;
	/** Non-null while a window flush of listener notifications is pending. */
	#flushTimer: Timer | null = null;

	/** @throws Error when the link does not parse. */
	constructor(link: string, displayName: string, options: { plaintext?: boolean } = {}) {
		const parsed = parseCollabLink(link);
		if ("error" in parsed) throw new Error(parsed.error);
		this.#name = displayName;
		this.#plaintext = !!options.plaintext;
		this.#writeToken = parsed.writeToken ? encodeBase64Url(parsed.writeToken) : undefined;
		const alternates = parsed.wsUrls && parsed.wsUrls.length > 1 ? parsed.wsUrls.length - 1 : 0;
		this.#welcomeTimeoutMs = Math.min(WELCOME_TIMEOUT_MS + alternates * 6_000, 60_000);
		this.#socket = new CollabSocket<HostFrame, PeerFrame>({
			wsUrl: parsed.wsUrl,
			...(parsed.wsUrls ? { wsUrls: parsed.wsUrls } : {}),
			role: "peer",
			plaintext: this.#plaintext,
			key: this.#plaintext ? undefined : importRoomKey(parsed.key),
		});
		this.#socket.onRouteAttempt = url => {
			this.#routeAddress = url;
			if (this.#phase === "connecting" || this.#phase === "waiting" || this.#phase === "reconnecting") {
				this.#commit();
			}
		};
		this.#socket.onOpen = () => this.#handleOpen();
		this.#socket.onFrame = frame => this.#applyFrameSafe(frame);
		this.#socket.onControl = msg => {
			if (msg.t === "room-closed") this.#end(t("sessions.roomClosed"));
		};
		this.#socket.onClose = (reason, willReconnect) => this.#handleClose(reason, willReconnect);
		this.#snapshot = this.#buildSnapshot();
	}

	connect(): void {
		if (this.#phase === "ended") {
			this.#setPhase("connecting");
			this.#endedReason = null;
			this.#commit();
		}
		this.#socket.connect();
		if (!this.#welcomed && this.#welcomeTimer === null) {
			this.#welcomeTimer = setTimeout(() => {
				this.#welcomeTimer = null;
				if (!this.#welcomed) this.#end(t("sessions.timedOutWaitingHost"));
			}, this.#welcomeTimeoutMs);
		}
	}

	close(): void {
		this.#clearWelcomeTimer();
		this.#clearSnapshotProgressTimer();
		this.#socket.close();
	}

	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	/** Cached stable reference; replaced (with fresh collection refs) per applied frame. */
	getSnapshot(): PeerSnapshot {
		return this.#snapshot;
	}

	/** The only writer of #phase — see the transition table at its declaration. */
	#setPhase(next: ConnectionPhase): void {
		this.#phase = next;
	}

	/** True when this peer joined in plaintext mode (no E2E encryption). */
	get plaintext(): boolean {
		return this.#plaintext;
	}

	/** Candidate endpoint that carried (or is carrying) this connection. */
	get routeAddress(): string | null {
		return this.#routeAddress;
	}

	async sendPrompt(text: string, images?: ImageContent[]): Promise<void> {
		if (this.#workspace !== null && this.#focusedSessionId === null) {
			// Bounded: on a half-open link the create would never answer and the
			// composer would sit on "sending" forever. The liveness probe owns
			// the actual reconnect; this only releases the UI.
			const created = await this.rpc<{ sessionId: string }>("session.create", {}, { timeoutMs: 20_000 });
			if (this.#focusedSessionId !== null) throw new Error("Session selection changed before the prompt was sent");
			this.selectWorkspaceSession(created.sessionId);
			await this.#waitForFocusedSession(created.sessionId);
		}
		const owner = this.#header?.owner ?? this.#workspace?.find(s => s.id === this.#focusedSessionId)?.owner;
		if (owner?.kind === "group") {
			await this.rpc("group.send", { id: owner.id, text }, { timeoutMs: 60_000 });
			return;
		}
		const trimmed = text.trim();
		if (trimmed.startsWith("!") && trimmed.length > 1 && (!images || images.length === 0)) {
			await this.rpc(
				"session.bashCommand",
				{
					...(this.#focusedSessionId ? { sessionId: this.#focusedSessionId } : {}),
					command: trimmed,
				},
				{ timeoutMs: 60_000 },
			);
			return;
		}
		this.#socket.send({
			t: "prompt",
			text,
			images: images && images.length > 0 ? images : undefined,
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
		this.#socket.send({
			t: "ui-repair",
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

	/** A workspace focus is asynchronous host-side. Wait for its fresh snapshot
	 *  before prompting so the first message cannot land in the previous session. */
	#waitForFocusedSession(sessionId: string): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			let unsubscribe: (() => void) | null = null;
			const timer = setTimeout(() => {
				unsubscribe?.();
				reject(new Error("Timed out waiting for the new session"));
			}, WELCOME_TIMEOUT_MS);
			const finish = (error?: Error): void => {
				clearTimeout(timer);
				unsubscribe?.();
				if (error) reject(error);
				else resolve();
			};
			unsubscribe = this.subscribe(() => {
				if (this.#focusedSessionId !== sessionId) {
					finish(new Error("Session selection changed before the prompt was sent"));
				} else if (this.#phase === "live") {
					finish();
				} else if (this.#phase === "ended") {
					finish(new Error(this.#endedReason ?? "Connection ended"));
				}
			});
		});
	}

	sendThinkingLevel(level: string | undefined): void {
		this.#socket.send({ t: "config", thinkingLevel: level });
	}

	/**
	 * Ask the host to switch the session's model.
	 *
	 * `provider/id`, exactly as `HostModelOption.id` reports it — the host
	 * resolves that string against its own list, so a value the picker never
	 * showed is refused instead of half-applied. Only a peer with a write token
	 * gets here at all; a read-only one is rejected host-side and the refusal
	 * is announced there.
	 */
	sendModel(model: string): void {
		this.#socket.send({ t: "config", model });
	}

	/** The models the host offered in its welcome; empty when it offered none. */
	get hostModels(): readonly HostModelOption[] {
		return this.#hostModels;
	}

	sendUiResponse(reqId: number, value?: CollabUiResponseValue): void {
		const askId = this.#askReqIds.get(reqId);
		if (askId) {
			this.#socket.send({ t: "ask-response", requestId: askId, answer: value ?? null });
			if (this.#uiRequest?.reqId === reqId) {
				if (this.#uiRequest.kind === "select" && this.#uiRequest.selectionMarker === "checkbox") {
					this.#uiRequestPending = true;
				}
				this.#commit();
			}
			return;
		}
		this.#socket.send({ t: "ui-response", reqId, value });
		if (this.#uiRequest?.reqId === reqId) {
			// Multi-select (checkbox) questions run a host-side toggle loop:
			// the host re-issues a fresh request (new reqId, same title) with
			// the updated checked set. Keep the dialog mounted in a pending
			// state until the follow-up replaces it, so the mobile ask UI
			// doesn't flash away mid-selection. Single-choice settles at once.
			if (this.#uiRequest.kind === "select" && this.#uiRequest.selectionMarker === "checkbox") {
				this.#uiRequestPending = true;
			} else {
				this.#showNextUiRequest();
			}
			this.#commit();
		}
	}

	sendAbort(): void {
		this.#socket.send({ t: "abort" });
	}

	/** Multi-session workspace directory; null in single-session shares. */
	get workspace(): readonly WorkspaceSessionInfo[] | null {
		return this.#workspace;
	}

	/** Session the peer is currently streaming, or null on the directory. */
	get focusedSessionId(): string | null {
		return this.#focusedSessionId;
	}

	/** Focus a session from the workspace directory (null returns to it). */
	selectWorkspaceSession(sessionId: string | null): void {
		this.#focusedSessionId = sessionId;
		this.#clearApprovals();
		this.#clearAsks();
		// Both a focus switch and a return to the draft discard the previous
		// session's rendered state. The next welcome (or workspace directory)
		// must never leave the old transcript visible under a new title.
		this.#header = null;
		this.#entries = [];
		this.#state = null;
		this.#agents = [];
		this.#stream = null;
		this.#streamDone = false;
		this.#activeTools = new Map();
		this.#progress = new Map();
		this.#lifecycle = new Map();
		this.#working = false;
		this.#compacting = false;
		this.#roundDurations = new Map();
		this.#clearUiRequests();
		if (sessionId !== null) this.#setPhase("waiting");
		this.#socket.send({ t: "workspace-select", sessionId });
		this.#commit();
	}

	sendAgentCmd(cmd: "chat" | "kill" | "revive", agentId: string, text?: string): void {
		this.#socket.send({ t: "agent-cmd", cmd, agentId, text });
	}

	/** Send a decision without settling locally; the host broadcasts the end frame. */
	respondApproval(requestId: string, approve: boolean, options?: ApprovalResponseOptions): void {
		const frame = {
			t: "approval-response" as const,
			requestId,
			approved: approve,
			...(options?.scope ? { scope: options.scope } : {}),
			...(options?.note?.trim() ? { note: options.note.trim() } : {}),
		};
		this.#socket.send(frame as PeerFrame);
	}

	async restoreEntryPayload(entryId: string): Promise<SessionEntry | null> {
		const res = await this.rpc<{ entry?: SessionEntry | null }>("session.entryPayload", {
			...(this.#focusedSessionId ? { sessionId: this.#focusedSessionId } : {}),
			entryId,
		});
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
				this.#commit();
			}
		}
		return entry;
	}

	async loadOlderHistory(beforeId?: string, maxMessages = 200): Promise<OlderHistoryPage> {
		const anchor = beforeId ?? this.#entries[0]?.id;
		const res = await this.rpc<Partial<OlderHistoryPage>>("session.history", {
			...(this.#focusedSessionId ? { sessionId: this.#focusedSessionId } : {}),
			...(anchor ? { beforeId: anchor } : {}),
			maxMessages,
		});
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
				this.#commit();
			}
		}
		return page;
	}

	get approvalRequest(): ApprovalRequest | null {
		return this.#approvalRequest;
	}

	/**
	 * Incremental subagent-transcript read. Resolves a {@link TranscriptResult}
	 * (`rows` or terminal `error`), or `null` on transient failure (10s timeout,
	 * session end) where re-polling from the same cursor is correct.
	 */
	fetchTranscript(agentId: string, fromByte: number): Promise<TranscriptResult | null> {
		const reqId = ++this.#reqSeq;
		const { promise, resolve } = Promise.withResolvers<TranscriptResult | null>();
		const timer = setTimeout(() => {
			this.#pendingTranscripts.delete(reqId);
			resolve(null);
		}, TRANSCRIPT_TIMEOUT_MS);
		this.#pendingTranscripts.set(reqId, { resolve, timer });
		this.#socket.send({ t: "fetch-transcript", reqId, agentId, fromByte });
		return promise;
	}

	/**
	 * Host RPC: board / cron / workspace / fs capabilities. Resolves with the
	 * method's data payload; rejects with the host's error string when the
	 * host answers `ok:false`.
	 *
	 * Defaults to a 30s deadline so requests written into half-open mobile
	 * sockets always release the UI; explicit `opts.timeoutMs` overrides it
	 * (e.g. longer deadlines for `stt.transcribe`, or `0` to disable).
	 */
	rpc<T>(method: string, params?: unknown, opts?: { timeoutMs?: number }): Promise<T> {
		if (method === "session.askAnswer") {
			const record =
				params && typeof params === "object" ? (params as { requestId?: unknown; answer?: unknown }) : {};
			if (typeof record.requestId !== "string" || !record.requestId) {
				return Promise.reject(new Error("session.askAnswer: requestId required"));
			}
			this.#socket.send({ t: "ask-response", requestId: record.requestId, answer: record.answer ?? null });
			return Promise.resolve({ ok: true } as T);
		}
		const reqId = ++this.#rpcSeq;
		const { promise, resolve, reject } = Promise.withResolvers<T>();
		const pending: PendingRpc = {
			resolve: resolve as PendingRpc["resolve"],
			reject,
		};
		const timeoutMs = opts?.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
		if (timeoutMs > 0) {
			pending.timer = setTimeout(() => {
				if (!this.#pendingRpcs.delete(reqId)) return;
				reject(new Error(t("sessions.rpcTimedOut", { method })));
			}, timeoutMs);
		}
		this.#pendingRpcs.set(reqId, pending);
		this.#socket.send({ t: "rpc-request", reqId, method, params });
		return promise;
	}

	/**
	 * Collab links never carry daemon global events: `CollabHost`#rpcDispatch
	 * is a closed whitelist (no `stt.*`), and its `t:"event"` frames are
	 * session-scoped. Inert by contract — callers fall back to polling or to
	 * the "voice needs daemon backend" guide.
	 */
	onDaemonEvent(_listener: (payload: Record<string, unknown>) => void): () => void {
		return () => {};
	}

	onTerminalEvent(listener: (event: TerminalStreamEvent) => void): () => void {
		this.#terminalListeners.add(listener);
		return () => {
			this.#terminalListeners.delete(listener);
		};
	}

	/** Test seam: apply a synthetic host frame through the real apply path. */
	/** Test seam: run the socket-open path without a real socket. */
	applyOpenForTest(): void {
		this.#handleOpen();
	}

	applyFrameForTest(frame: HostFrame): void {
		this.#applyFrameSafe(frame);
	}

	#handleOpen(): void {
		this.#routeAddress = this.#socket.currentUrl ?? this.#routeAddress;
		this.#socket.send({
			t: "hello",
			proto: COLLAB_PROTO,
			name: this.#name,
			writeToken: this.#writeToken,
			...(this.#device ? { device: this.#device } : {}),
		});
		// A workspace-mode host answers `hello` with the DIRECTORY only; a
		// welcome arrives solely after `workspace-select`. So a reconnecting
		// peer that just re-greets gets the directory and nothing else — the
		// screen stays on "Reconnecting…" while the host believes the peer is
		// connected. Measured on a device: inbound frames after a drop were all
		// 119-byte control frames, repeating, with no welcome among them.
		//
		// Re-arm the focus so the directory frame below re-asks. It is sent from
		// the `workspace` handler, not here, because the host only admits this
		// peer once it has processed our `hello`.
		this.#refocusOnWelcome = this.#everConnected && this.#focusedSessionId !== null;
		this.#setPhase(this.#everConnected ? "reconnecting" : "waiting");
		this.#everConnected = true;
		this.#commit();
	}

	#handleClose(reason: string, willReconnect: boolean): void {
		this.#clearSnapshotProgressTimer();
		if (this.#phase === "ended") return;
		// The transport's own reason, before translation: a cold start that
		// ends is usually a socket that never opened or a relay that dropped
		// the first frame, and both show up only here. One STRING, not an
		// object — Capacitor's console bridge stringifies arguments, so an
		// object arrives on the device as `[object Object]` and the reason is
		// lost exactly where it is needed.
		console.debug(
			`collab: socket closed reason=${reason} willReconnect=${willReconnect} phase=${this.#phase} focused=${this.#focusedSessionId ?? "none"}`,
		);
		if (willReconnect) {
			this.#setPhase("reconnecting");
			this.#commit();
			return;
		}
		this.#end(this.#translateCloseReason(reason));
	}

	/**
	 * CollabSocket emits raw English reasons; translate at the UI layer (the
	 * socket is a pure transport). "connection lost (code N)" carries a code
	 * that must be extracted before matching the `{0}`-placeholder key.
	 */
	#translateCloseReason(reason: string): string {
		const codeMatch = /^connection lost \(code (\d+)\)$/.exec(reason);
		if (codeMatch) {
			return t("sessions.connectionLostWithCode", { code: codeMatch[1]! });
		}
		return t(reason as TranslationKey);
	}

	#end(reason: string): void {
		if (this.#phase === "ended") return;
		// A peer that ends is the one thing a device run cannot otherwise see:
		// the shell simply stops rendering the transcript, and the reason lives
		// only in an i18n string. One line here is what turns "the phone was
		// blank" into "the snapshot never finished". Debug-level, so a normal
		// session stays quiet, and a single STRING because Capacitor's console
		// bridge flattens objects to `[object Object]`.
		console.debug(
			`collab: ended reason=${reason} phase=${this.#phase} focused=${this.#focusedSessionId ?? "none"} welcomed=${this.#welcomed}`,
		);
		this.#clearWelcomeTimer();
		this.#clearSnapshotProgressTimer();
		this.#setPhase("ended");
		this.#endedReason = reason;
		for (const [, pending] of this.#pendingTranscripts) {
			clearTimeout(pending.timer);
			pending.resolve(null);
		}
		this.#pendingTranscripts.clear();
		for (const [, pending] of this.#pendingRpcs) {
			if (pending.timer !== undefined) clearTimeout(pending.timer);
			pending.reject(new Error(reason));
		}
		this.#pendingRpcs.clear();
		this.#clearUiRequests();
		this.#clearApprovals();
		this.#clearAsks();
		this.#commit();
		this.#socket.close();
	}

	#clearWelcomeTimer(): void {
		if (this.#welcomeTimer !== null) {
			clearTimeout(this.#welcomeTimer);
			this.#welcomeTimer = null;
		}
	}

	#armSnapshotProgressTimer(): void {
		this.#clearSnapshotProgressTimer();
		this.#snapshotProgressTimer = setTimeout(() => {
			this.#snapshotProgressTimer = null;
			this.#end(t("sessions.timedOutWaitingHostSSession"));
		}, SNAPSHOT_PROGRESS_TIMEOUT_MS);
	}

	#clearSnapshotProgressTimer(): void {
		if (this.#snapshotProgressTimer !== null) {
			clearTimeout(this.#snapshotProgressTimer);
			this.#snapshotProgressTimer = null;
		}
	}

	/** Surfaces apply failures instead of letting the socket's recv chain swallow them. */
	#applyFrameSafe(frame: HostFrame): void {
		try {
			this.#applyFrame(frame);
		} catch (err) {
			console.warn("collab: failed to apply frame", frame.t, err);
			if (frame.t === "welcome" && !this.#welcomed) {
				this.#end(
					t("sessions.failedApplySessionSnapshotWithReason", {
						reason: err instanceof Error ? err.message : String(err),
					}),
				);
				return;
			}
			this.#pushNotice("error", t("sessions.failedApplyFrameWithFrame", { frame: frame.t }));
			this.#commit();
		}
	}

	#applyFrame(frame: HostFrame): void {
		switch (frame.t) {
			case "welcome":
				// First welcome = the join handshake succeeded. Fire the shell's
				// persistence hook once so failed/timed-out connects never record.
				if (!this.#welcomed) this.onWelcome?.();
				// Reset accumulator: a fresh welcome arriving mid-load (reconnect)
				// supersedes any partially-streamed snapshot from the prior session.
				this.#header = frame.header;
				this.#entries = [];
				this.#state = frame.state;
				this.#agents = [...frame.agents];
				this.#stream = null;
				this.#streamDone = false;
				this.#activeTools = new Map();
				this.#progress = new Map();
				this.#lifecycle = new Map();
				this.#working = frame.state.isStreaming;
				this.#readOnly = frame.readOnly === true;
				// A host that predates the field sends none; keeping the previous
				// list would offer models the reconnected host may not have.
				this.#hostModels = Array.isArray(frame.models) ? frame.models : [];
				this.#clearUiRequests();
				this.#clearApprovals();
				this.#clearAsks();
				// A reconnect must re-ask for the session it was reading, and only
				// AFTER the host has admitted this peer — a `workspace-select` sent
				// alongside `hello` races the admission, so the host dropped it and
				// the peer kept a focused id while nothing streamed: the screen
				// fell back to the draft with an empty transcript. Measured on a
				// device with airplane mode: back online, title "New session", turn
				// still present on the host.
				this.#refocusOnWelcome = false;
				this.#welcomed = true;
				this.#clearWelcomeTimer();
				if (frame.entryCount === 0) {
					this.#clearSnapshotProgressTimer();
					this.#setPhase("live");
				} else {
					this.#armSnapshotProgressTimer();
				}
				this.#endedReason = null;
				break;
			case "snapshot-chunk": {
				// Stream transcript fragments into the live snapshot. The host
				// always closes the train with `final: true`; that flip is what
				// moves the peer from "waiting" to "live".
				this.#entries = [...this.#entries, ...frame.entries];
				if (frame.final) {
					this.#clearSnapshotProgressTimer();
					this.#setPhase("live");
				} else {
					this.#armSnapshotProgressTimer();
				}
				break;
			}
			case "entry":
				this.#entries = [...this.#entries, frame.entry];
				if (this.#streamDone && frame.entry.type === "message" && frame.entry.message.role === "assistant") {
					this.#stream = null;
					this.#streamDone = false;
				}
				break;
			case "event":
				this.#applyEvent(frame.event);
				break;
			case "state":
				this.#state = frame.state;
				// Host state is authoritative for liveness in both directions: the
				// payload is built at fire time, so `isStreaming` is never stale.
				// This covers a connected peer that misses the discrete `agent_start`
				// without receiving a new `welcome` (for example, mid-stream).
				this.#working = frame.state.isStreaming;
				if (!frame.state.isStreaming) {
					// Host idle implies no tool can be running, so clear any card
					// pinned by a dropped `tool_execution_end` off this signal.
					this.#activeTools = new Map();
					if (this.#streamDone) {
						this.#stream = null;
						this.#streamDone = false;
					}
				}
				break;
			case "agents":
				this.#agents = [...frame.agents];
				break;
			case "bus":
				if (frame.channel === "task:subagent:progress") {
					const payload = frame.data as SubagentProgressPayload;
					this.#progress = new Map(this.#progress).set(payload.progress.id, payload);
				} else if (frame.channel === "task:subagent:lifecycle") {
					const payload = frame.data as SubagentLifecyclePayload;
					this.#lifecycle = new Map(this.#lifecycle).set(payload.id, payload);
				}
				break;
			case "ui-request":
				// A host re-issue of a multi-select loop (pending checkbox) replaces
				// the current request in place; a genuinely new request queues.
				if (this.#uiRequest && this.#uiRequestPending && this.#uiRequest.title === frame.request.title) {
					this.#uiRequest = frame.request;
					this.#uiRequestPending = false;
				} else if (this.#uiRequest) {
					this.#uiRequestQueue = [...this.#uiRequestQueue, frame.request];
				} else {
					this.#uiRequest = frame.request;
				}
				break;
			case "ui-request-end":
				this.#uiRequestPending = false;
				if (this.#uiRequest?.reqId === frame.reqId) this.#showNextUiRequest();
				else this.#uiRequestQueue = this.#uiRequestQueue.filter(request => request.reqId !== frame.reqId);
				break;
			case "approval-request": {
				if (this.#readOnly) break;
				const request = frame.request;
				if (this.#approvalRequest?.requestId === request.requestId) {
					this.#approvalRequest = request;
				} else if (this.#approvalQueue.some(item => item.requestId === request.requestId)) {
					this.#approvalQueue = this.#approvalQueue.map(item =>
						item.requestId === request.requestId ? request : item,
					);
				} else if (this.#approvalRequest) {
					this.#approvalQueue = [...this.#approvalQueue, request];
				} else {
					this.#approvalRequest = request;
				}
				break;
			}
			case "approval-request-end":
				if (this.#approvalRequest?.requestId === frame.requestId) this.#showNextApproval();
				else this.#approvalQueue = this.#approvalQueue.filter(request => request.requestId !== frame.requestId);
				break;
			case "ask-request":
				if (this.#readOnly) break;
				this.#upsertAsk(frame.request);
				break;
			case "ask-request-end":
				this.#dropAsk(frame.requestId);
				break;
			case "transcript": {
				const pending = this.#pendingTranscripts.get(frame.reqId);
				if (pending) {
					this.#pendingTranscripts.delete(frame.reqId);
					clearTimeout(pending.timer);
					pending.resolve(
						frame.error !== undefined
							? { kind: "error", message: frame.error }
							: { kind: "rows", text: frame.text, newSize: frame.newSize },
					);
				}
				break;
			}
			case "rpc-result": {
				const pending = this.#pendingRpcs.get(frame.reqId);
				if (pending) {
					this.#pendingRpcs.delete(frame.reqId);
					if (pending.timer !== undefined) clearTimeout(pending.timer);
					if (frame.ok) pending.resolve(frame.data);
					else pending.reject(new Error(frame.error ?? "rpc failed"));
				}
				break;
			}
			case "workspace":
				this.#workspace = frame.sessions;
				// First workspace directory = join handshake succeeded in workspace
				// mode. Fire `onWelcome` once so workspace-mode paired computers
				// persist to Saved Hosts even before a session is focused.
				if (!this.#welcomed) {
					this.#welcomed = true;
					this.onWelcome?.();
				}
				// Directory refreshes also arrive while a session is focused or
				// hydrating. Keep that selection; only a directory focus (nothing
				// selected) returns to the workspace draft.
				//
				// Reconnecting used to clear it too, and the host re-sends this
				// frame on every hello — so any network drop put the peer back on
				// the draft while the conversation it was reading still existed on
				// the host. Measured on a device with airplane mode: the state went
				// `reconnecting` → `workspace`, the title read "New session" and the
				// transcript was the welcome copy, while `session.list` on the host
				// still held the turn. The focus is exactly what a reconnect needs
				// to KEEP.
				if (this.#focusedSessionId === null) {
					this.#clearApprovals();
					this.#clearAsks();
					this.#setPhase("workspace");
				} else if (this.#refocusOnWelcome) {
					// The host has now processed our hello, so a select lands.
					this.#refocusOnWelcome = false;
					this.#socket.send({ t: "workspace-select", sessionId: this.#focusedSessionId });
				}
				// Workspace mode never sends a welcome until a session is
				// focused — cancel the hello timeout or peers time out on
				// the directory.
				this.#clearWelcomeTimer();
				break;
			case "workspace-session":
				if (this.#workspace !== null) {
					this.#workspace = this.#workspace.map(s => (s.id === frame.session.id ? frame.session : s));
				}
				break;
			case "bye":
				this.#end(frame.reason);
				return; // #end already committed
			case "terminal-event": {
				const payload =
					frame.payload && typeof frame.payload === "object" && !Array.isArray(frame.payload) ? frame.payload : {};
				const event: TerminalStreamEvent = { kind: frame.kind, seq: frame.seq, payload };
				for (const listener of [...this.#terminalListeners]) listener(event);
				return;
			}
			case "error": {
				const errCode = (frame as { code?: unknown }).code;
				if (errCode === "device_revoked" || /device[_\s]revoked/i.test(frame.message)) {
					this.#end("revoked");
					return; // #end already committed
				}
				if (!this.#welcomed && this.#workspace === null) {
					// Pre-welcome errors are the host's targeted reply to our
					// hello (e.g. protocol mismatch): no welcome will follow.
					// End with the host's reason instead of waiting out the
					// welcome timeout. (Workspace directory: a failed session
					// focus must not kill the connection — toast instead.)
					this.#end(frame.message);
					return; // #end already committed
				}
				// A failed workspace focus returns the peer to the directory.
				if (this.#workspace !== null && this.#focusedSessionId !== null) {
					this.#focusedSessionId = null;
					this.#setPhase("workspace");
				}
				this.#pushNotice("error", frame.message);
				break;
			}
			default:
				// unknown frame type from a newer host — ignore
				break;
		}
		this.#commit();
	}

	#applyEvent(event: Extract<HostFrame, { t: "event" }>["event"]): void {
		switch (event.type) {
			case "message_start":
			case "message_update":
				if (event.message.role === "assistant") {
					this.#stream = event.message;
					this.#streamDone = false;
				}
				break;
			case "message_end":
				if (event.message.role === "assistant") {
					this.#stream = event.message;
					this.#streamDone = true;
				}
				break;
			case "tool_execution_start": {
				const tool: ActiveTool = {
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					args: event.args,
					intent: event.intent,
					startedAt: Date.now(),
				};
				this.#activeTools = new Map(this.#activeTools).set(event.toolCallId, tool);
				break;
			}
			case "tool_execution_update": {
				const existing = this.#activeTools.get(event.toolCallId);
				const tool: ActiveTool = existing
					? { ...existing, partialResult: event.partialResult }
					: {
							toolCallId: event.toolCallId,
							toolName: event.toolName,
							args: event.args,
							partialResult: event.partialResult,
							startedAt: Date.now(),
						};
				this.#activeTools = new Map(this.#activeTools).set(event.toolCallId, tool);
				break;
			}
			case "tool_execution_end": {
				const next = new Map(this.#activeTools);
				next.delete(event.toolCallId);
				this.#activeTools = next;
				break;
			}
			case "agent_start":
				this.#working = true;
				break;
			case "agent_end":
				this.#working = false;
				// Freeze this run's total under the SHARED record contract
				// (pi-wire roundDurationRecord — the same helper the daemon and
				// every other GUI write side call, so collab-peer totals share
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
					if (rec) {
						const next = new Map(this.#roundDurations);
						next.set(rec.turnStartMs, rec.durationMs);
						this.#roundDurations = next;
					}
				}
				break;
			case "notice":
				this.#pushNotice(event.level, event.message);
				break;
			case "auto_retry_start":
				this.#pushNotice(
					"info",
					t("sessions.retryWithAttemptWithMaxWithReason", {
						attempt: String(event.attempt),
						max: String(event.maxAttempts),
						reason: event.errorMessage,
					}),
					"session:retry",
				);
				break;
			case "auto_retry_end":
				if (event.success) dismissActionToastSource("session:retry");
				else this.#pushNotice("error", event.finalError ?? t("sessions.retryFailed"), "session:retry");
				break;
			case "auto_compaction_start":
				this.#compacting = true;
				if (!showsCompactionMarks(laneOfHeader(this.#header))) break;
				this.#pushNotice(
					"info",
					t("sessions.compactingContextWithReason", { reason: event.reason }),
					"session:compaction",
				);
				break;
			case "auto_compaction_end":
				this.#compacting = false;
				if (!showsCompactionMarks(laneOfHeader(this.#header))) break;
				if (event.skipped) {
					dismissActionToastSource("session:compaction");
					break;
				}
				this.#pushNotice(
					"info",
					event.aborted
						? t("sessions.compactionAborted")
						: event.errorMessage
							? t("sessions.compactionFailedWithReason", { reason: event.errorMessage })
							: t("sessions.contextCompacted"),
					"session:compaction",
				);
				break;
			case "prompt_dropped": {
				// Daemon-synthetic: the prompt never reached the agent (preflight
				// denial / abort raced setup / pre-dispatch throw). Mobile has no
				// optimistic echo to retract — without this the cleared composer
				// text simply vanishes. Restore it ahead of any current draft.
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
			default:
				// turn_start/turn_end/thinking_level_changed/unknown — ignore
				break;
		}
	}

	#pushNotice(level: "info" | "warning" | "error", message: string, dedupeKey?: string): void {
		pushActionToast({ kind: level, message, dedupeKey });
	}

	#clearUiRequests(): void {
		this.#uiRequest = null;
		this.#uiRequestPending = false;
		this.#uiRequestQueue = [];
	}

	#showNextUiRequest(): void {
		const [next, ...rest] = this.#uiRequestQueue;
		this.#uiRequest = next ?? null;
		this.#uiRequestQueue = rest;
	}

	#clearApprovals(): void {
		this.#approvalRequest = null;
		this.#approvalQueue = [];
	}

	#clearAsks(): void {
		this.#pendingAsks = [];
		this.#askReqIds.clear();
	}

	#upsertAsk(request: CollabAskRequest): void {
		const pending: PendingAskRequest = {
			requestId: request.requestId,
			title: request.title,
			mode: request.mode,
			...(request.mode !== "dialog" && request.options ? { options: request.options } : {}),
			...(request.mode !== "dialog" && request.multi ? { multi: true } : {}),
			...(request.mode === "input" && request.prefill ? { prefill: request.prefill } : {}),
			...(request.mode === "dialog" && Array.isArray(request.questions) ? { questions: request.questions } : {}),
		};
		const index = this.#pendingAsks.findIndex(item => item.requestId === request.requestId);
		if (index >= 0) {
			const next = [...this.#pendingAsks];
			next[index] = pending;
			this.#pendingAsks = next;
		} else {
			this.#pendingAsks = [...this.#pendingAsks, pending];
		}
		if (request.mode === "dialog") return;
		let reqId = [...this.#askReqIds.entries()].find(([, id]) => id === request.requestId)?.[0];
		if (reqId === undefined) {
			reqId = ++this.#askSeq;
			this.#askReqIds.set(reqId, request.requestId);
		}
		const ui: CollabUiRequest =
			request.mode === "select"
				? {
						kind: "select",
						title: request.title,
						options: request.options ?? [],
						selectionMarker: request.multi ? "checkbox" : "radio",
						reqId,
					}
				: {
						kind: "editor",
						title: request.title,
						...(request.prefill ? { prefill: request.prefill } : {}),
						reqId,
					};
		if (this.#uiRequest && this.#uiRequest.reqId !== reqId) {
			this.#uiRequestQueue = [...this.#uiRequestQueue, ui];
		} else {
			this.#uiRequest = ui;
			this.#uiRequestPending = false;
		}
	}

	#dropAsk(requestId: string): void {
		this.#pendingAsks = this.#pendingAsks.filter(item => item.requestId !== requestId);
		for (const [reqId, mapped] of this.#askReqIds) {
			if (mapped !== requestId) continue;
			this.#askReqIds.delete(reqId);
			if (this.#uiRequest?.reqId === reqId) this.#showNextUiRequest();
			else this.#uiRequestQueue = this.#uiRequestQueue.filter(item => item.reqId !== reqId);
		}
	}

	#showNextApproval(): void {
		const [next, ...rest] = this.#approvalQueue;
		this.#approvalRequest = next ?? null;
		this.#approvalQueue = rest;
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
			readOnly: this.#readOnly,
			workspace: this.#workspace,
			focusedSessionId: this.#focusedSessionId,
			uiRequest: this.#uiRequest,
			uiRequestPending: this.#uiRequestPending,
			approvalRequest: this.#approvalRequest,
			hostModels: this.#hostModels,
			approvals: this.#approvalRequest ? [this.#approvalRequest, ...this.#approvalQueue] : [],
			pendingAsks: this.#pendingAsks,
		};
	}

	/**
	 * Publish a state change. The snapshot is updated synchronously —
	 * `getSnapshot()` always reflects the latest applied frame, so callers
	 * (and tests) may read it immediately. Only the listener notification is
	 * deferred: frames arriving within one BATCH_WINDOW_MS window coalesce
	 * into a single render.
	 *
	 * The window is wall-clock (not a microtask) because wire frames arrive
	 * one task apart (a WS message per chunk) — a microtask flush would run
	 * between frames and batch nothing. 16ms bounds the echo delay below a
	 * perceptible frame while folding a token burst into ~1 render per
	 * animation frame.
	 *
	 * No `notifyNow` path exists because no controlled input reads the
	 * snapshot — composer drafts and ask editors keep local state, so a
	 * window-delayed echo can never roll a caret back.
	 */
	#commit(): void {
		this.#snapshot = this.#buildSnapshot();
		if (this.#flushTimer !== null) return;
		this.#flushTimer = setTimeout(() => {
			this.#flushTimer = null;
			for (const listener of this.#listeners) listener();
		}, BATCH_WINDOW_MS);
	}
}
