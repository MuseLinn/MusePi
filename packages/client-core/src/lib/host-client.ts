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
	ConnectionPhase,
	HostModelOption,
	PeerSnapshot,
	SessionClient,
	TranscriptResult,
} from "./client.js";
import { detectClientSurface } from "./surface.js";

interface PendingRpc {
	resolve: (value: unknown) => void;
	reject: (err: Error) => void;
	timeout: ReturnType<typeof setTimeout>;
}

/** How long to wait for a JSON-RPC response before timing out. */
const RPC_TIMEOUT_MS = 15_000;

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
	readonly #token: string | undefined;
	#ws: WebSocket | null = null;
	#rpcSeq = 0;
	#pending = new Map<number, PendingRpc>();
	#listeners = new Set<() => void>();
	/** Daemon global-event subscribers (`events.subscribe`). Registered
	 *  lazily so a shell that never opens the voice panel costs nothing. */
	#daemonListeners = new Set<(payload: Record<string, unknown>) => void>();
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
	#roundDurations = new Map<number, number>();
	#uiRequest: CollabUiRequest | null = null;
	#approvalRequest: ApprovalRequest | null = null;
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

	constructor(wsUrl: string, token?: string) {
		this.#wsUrl = wsUrl;
		this.#token = token;
	}

	connect(): void {
		if (this.#ws) return;
		const wsUrl = this.#token ? `${this.#wsUrl}?token=${encodeURIComponent(this.#token)}` : this.#wsUrl;
		const ws = new WebSocket(wsUrl);
		ws.onopen = () => this.#onOpen();
		ws.onmessage = (ev: MessageEvent) => this.#onMessage(ev.data);
		ws.onclose = (ev: CloseEvent) => this.#onClose(ev.reason || "connection closed");
		ws.onerror = () => {
			/* onclose fires after error */
		};
		this.#ws = ws;
	}

	close(): void {
		this.#ws?.close();
		this.#ws = null;
		this.#phase = "ended";
		this.#endedReason = "closed";
		this.#clearPending(new Error("closed"));
		this.#notify();
	}

	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	getSnapshot(): PeerSnapshot {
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
			approvalRequest: this.#approvalRequest,
		};
	}

	async sendPrompt(text: string, images?: ImageContent[]): Promise<void> {
		if (!this.#sessionId) return;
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

	async sendUiRepair(text: string, options?: { auto?: boolean; signature?: string }): Promise<void> {
		if (!this.#sessionId) return;
		await this.#rpc("session.uiRepair", {
			sessionId: this.#sessionId,
			text,
			auto: options?.auto,
			signature: options?.signature,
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
			this.#roundDurations = new Map();
			this.#uiRequest = null;
			this.#approvalRequest = null;
			this.#phase = "workspace";
			this.#notify();
			void this.#refreshWorkspace();
			return;
		}
		if (previous === sessionId && this.#phase === "live") return;
		this.#sessionId = sessionId;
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
		this.#roundDurations = new Map();
		this.#uiRequest = null;
		this.#approvalRequest = null;
		this.#notify();
		void this.#subscribeSession(sessionId).catch(err => {
			this.#phase = "ended";
			this.#endedReason = err instanceof Error ? err.message : String(err);
			this.#notify();
		});
	}

	sendUiResponse(reqId: number, value?: string): void {
		const requestId = this.#askReqIds.get(reqId);
		if (!requestId || !this.#sessionId) return;
		void this.rpc("session.askAnswer", {
			sessionId: this.#sessionId,
			requestId,
			answer: value ?? null,
		});
	}

	respondApproval(requestId: string, approve: boolean): void {
		if (!this.#sessionId) return;
		void this.rpc(approve ? "tool.approve" : "tool.deny", {
			sessionId: this.#sessionId,
			requestId,
		});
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
		if (
			method === "session.create" ||
			method === "session.delete" ||
			method === "session.rename" ||
			method === "session.abort"
		) {
			return promise.then(result => {
				void this.#refreshWorkspace();
				return result;
			});
		}
		return promise;
	}

	/**
	 * Daemon global stream (`events.subscribe`): extensions.changed plus
	 * `stt.download*` — the only channel that reports speech-model download
	 * progress and failures. The first subscriber triggers the subscribe RPC;
	 * later ones reuse it, so an N-panel shell opens exactly one.
	 */
	onDaemonEvent(listener: (payload: Record<string, unknown>) => void): () => void {
		this.#daemonListeners.add(listener);
		if (!this.#daemonSubscribed) {
			this.#daemonSubscribed = true;
			// Fire-and-forget: an older daemon without events.subscribe just
			// leaves us event-less, and consumers fall back to polling.
			void this.#rpc("events.subscribe", {}).catch(() => {});
		}
		return () => {
			this.#daemonListeners.delete(listener);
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
		return this.#approvalRequest;
	}

	#onOpen(): void {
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
		const list = Array.isArray(rows)
			? (rows as Array<{
					id: string;
					title?: string | null;
					cwd?: string | null;
					messageCount?: number;
					working?: boolean;
					paused?: boolean;
					live?: boolean;
					updatedAt?: number | string;
					timestamp?: number | string;
					agentRole?: { id?: string; name?: string; ownerId?: string; dm?: boolean };
				}>)
			: [];
		const mapped: WorkspaceSessionInfo[] = list.map(row => {
			const rawTs = row.updatedAt ?? row.timestamp;
			const updatedAt =
				typeof rawTs === "number"
					? rawTs
					: typeof rawTs === "string"
						? Date.parse(rawTs) || Date.now()
						: Date.now();
			const roleId = row.agentRole?.id;
			const owner: { kind: "bot" | "group"; id: string } | undefined =
				roleId === "bot" || roleId === "group" ? { kind: roleId, id: row.agentRole?.ownerId ?? row.id } : undefined;
			return {
				id: row.id,
				title: typeof row.title === "string" ? row.title : null,
				cwd: typeof row.cwd === "string" ? row.cwd : null,
				messageCount: typeof row.messageCount === "number" ? row.messageCount : 0,
				working: row.working === true,
				paused: row.paused === true,
				live: row.live === true,
				updatedAt,
				...(owner ? { owner } : {}),
				...(typeof row.agentRole?.name === "string" ? { ownerName: row.agentRole.name } : {}),
				...(row.agentRole?.dm === true ? { dm: true } : {}),
			};
		});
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
					/** Opaque tool partial result (objects included). */
					partialResult?: unknown;
				}>;
				agentsProgress?: Array<{ id: string; progress: SubagentProgressPayload }>;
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
		for (const ap of initial.agentsProgress ?? []) {
			this.#progress.set(ap.id, ap.progress);
		}
		this.#phase = "live";
		this.#notify();
	}

	async #bootstrap(): Promise<void> {
		try {
			// 1. Load workspace sessions and pick the most recent.
			// Call #rpc directly so #subscribeSession fires in the same microtask tick.
			const sessions = this.#applyWorkspaceRows(await this.#rpc("session.list", {}));
			let sessionId = sessions[0]?.id;
			if (!sessionId) {
				// No sessions yet — create one (cwd defaults daemon-side).
				const created = (await this.#rpc("session.create", {}, { timeoutMs: 45_000 })) as {
					id?: string;
					sessionId?: string;
				};
				sessionId = created.id ?? created.sessionId ?? "";
				if (!sessionId) throw new Error("session.create returned no session id");
				void this.#refreshWorkspace();
			}

			// 2. The model catalogue, read alongside the subscription so the sheet
			// has something to offer the first time it opens.
			void this.#loadHostModels();
			await this.#subscribeSession(sessionId);
		} catch (err) {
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

		// Subscription event (bare { kind, seq, payload }).
		if (!("kind" in record)) return;
		const kind = record.kind;
		const payload = record.payload;
		if (typeof kind !== "string") return;
		this.#handleStreamEvent(kind, payload);
	}

	#handleStreamEvent(kind: string, payload: unknown): void {
		switch (kind) {
			case "entry": {
				// Protocol contract: entry payload is a SessionEntry.
				if (!asRecord(payload)) return;
				const entry = payload as SessionEntry;
				this.#entries = [...this.#entries, entry];
				// If we held a stream ghost for this entry, clear it.
				if (this.#stream && entry.type === "message" && entry.message.role === "assistant") {
					this.#stream = null;
					this.#streamDone = false;
				}
				break;
			}
			case "event": {
				const record = asRecord(payload);
				if (!record) return;
				// Fan out to global-event subscribers first: session events and
				// daemon events share this `kind`, and #applyEvent drops the
				// types it does not model (stt.download* among them).
				for (const listener of [...this.#daemonListeners]) listener(record);
				this.#applyEvent(record);
				break;
			}
			case "state": {
				const record = asRecord(payload);
				if (!record) return;
				// Protocol contract: state payload is a SessionState.
				this.#state = record as unknown as SessionState;
				this.#working = this.#state?.isStreaming === true;
				break;
			}
			case "agent-progress": {
				const record = asRecord(payload);
				if (!record || !("id" in record) || typeof record.id !== "string" || !("progress" in record)) {
					return;
				}
				this.#progress = new Map(this.#progress).set(record.id, record.progress as SubagentProgressPayload);
				break;
			}
			case "agent-lifecycle": {
				const record = asRecord(payload);
				if (!record || !("id" in record) || typeof record.id !== "string") return;
				this.#lifecycle = new Map(this.#lifecycle).set(record.id, record as unknown as SubagentLifecyclePayload);
				break;
			}
			case "stream-end": {
				const record = asRecord(payload);
				this.#phase = "ended";
				this.#endedReason =
					record && "reason" in record && typeof record.reason === "string" ? record.reason : "stream ended";
				break;
			}
			case "approval-request": {
				const record = asRecord(payload);
				if (!record || !("requestId" in record) || typeof record.requestId !== "string") return;
				const rawReview = asRecord(record.review);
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
				this.#approvalRequest = {
					requestId: record.requestId,
					tool: typeof record.tool === "string" ? record.tool : "tool",
					args: record.args,
					prompt: typeof record.prompt === "string" ? record.prompt : null,
					...(review ? { review } : {}),
				};
				break;
			}
			case "approval-request-end": {
				const record = asRecord(payload);
				if (!record || typeof record.requestId !== "string") return;
				if (this.#approvalRequest?.requestId === record.requestId) this.#approvalRequest = null;
				break;
			}
			case "ask-request": {
				const record = asRecord(payload);
				if (!record || !("requestId" in record) || typeof record.requestId !== "string") return;
				const numId = ++this.#askSeq;
				this.#askReqIds.set(numId, record.requestId);
				const title = typeof record.title === "string" ? record.title : "question";
				const mode = record.mode;
				if (mode === "select") {
					const options = Array.isArray(record.options)
						? record.options.filter((o): o is string => typeof o === "string")
						: [];
					this.#uiRequest = {
						kind: "select",
						title,
						options,
						selectionMarker: record.multi === true ? "checkbox" : "radio",
						reqId: numId,
					};
				} else if (mode === "input") {
					this.#uiRequest = {
						kind: "editor",
						title,
						prefill: typeof record.prefill === "string" ? record.prefill : undefined,
						reqId: numId,
					};
				} else {
					// mode "dialog" (multi-question) — Composer has no renderer;
					// surface as a notice so the host is not blind.
					this.#pushNotice("info", title);
				}
				break;
			}
			case "ask-request-end": {
				const record = asRecord(payload);
				if (!record || typeof record.requestId !== "string") return;
				for (const [numId, requestId] of this.#askReqIds) {
					if (requestId !== record.requestId) continue;
					this.#askReqIds.delete(numId);
					if (this.#uiRequest?.reqId === numId) this.#uiRequest = null;
				}
				break;
			}
			case "provider-auth":
			case "provider-prompt":
			case "provider-progress": {
				const record = asRecord(payload);
				if (!record) return;
				for (const listener of [...this.#daemonListeners]) listener({ ...record, type: kind });
				return;
			}
			case "recap": {
				const record = asRecord(payload);
				if (record && "text" in record && typeof record.text === "string") {
					this.#pushNotice("info", record.text);
				}
				break;
			}
			default:
				// pause-state, global-pause-state, title — ignore for the
				// minimal host view.
				break;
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
		this.#phase = "ended";
		this.#endedReason = reason;
		this.#clearPending(new Error(`disconnected: ${reason}`));
		this.#notify();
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
		for (const listener of this.#listeners) {
			try {
				listener();
			} catch {
				// listener error — non-fatal
			}
		}
	}
}
