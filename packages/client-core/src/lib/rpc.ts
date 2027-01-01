/**
 * Browser JSON-RPC 2.0 client over the daemon's WebSocket transport.
 *
 * Lives here rather than in the desktop shell because plugins need it: a slot
 * contribution receives `rpc` and nothing else from the host, and typing that
 * field against a desktop-only module would make every plugin depend on the app.
 * (src/daemon/ws-transport.ts).
 *
 * The daemon multiplexes two kinds of frames on one connection:
 * - JSON-RPC responses: `{ jsonrpc, id, result | error }` (id matches a
 *   pending request);
 * - subscription events: bare `{ kind, seq, payload }` envelopes pushed by
 *   session.subscribe / session.resume (no jsonrpc/id fields).
 *
 * Callers can attach an event handler to receive the second kind; requests
 * resolve against their id. Reconnecting restores nothing — the session UI
 * drives resume via session.resume after reconnect.
 */

import { type RpcProgressTick, withSlowHint } from "./rpc-slow-hint";

export interface RpcError {
	code: number;
	message: string;
	data?: unknown;
}

export interface StreamEvent {
	kind: string;
	seq: number;
	payload: unknown;
	/** Subscribing session (B1: multi-session routing). Absent for
	 *  UI-command/global envelopes (terminal, pause, provider). */
	sessionId?: string;
}

/** Timer handle as typed by bun-types (browser bundle overrides). */
type TimerHandle = Timer;

/** A request unanswered this long is rejected (dead socket / hung daemon) —
 *  without this, a silently-dead connection hangs every caller forever.
 *  Long-running methods (stt.transcribe loads a GB-scale local model on
 *  first use; tts.synthesize warms Kokoro) pass a larger per-call cap.
 *
 *  45s, not the historical 15s. The floor has to cover the slowest legitimate
 *  work the GUI starts: `session.create` instantiates the extension set for a
 *  new context (measured in seconds on a daemon restoring many sessions), and
 *  a model turn can sit in provider prep for a while. At 15s those turned into
 *  "request timeout" banners that a retry immediately fixed — the caller read
 *  a spurious failure, not a slow one. Liveness is NOT this timer's job: the
 *  keepalive loop below (ping every 20s, force-close after 45s of total
 *  silence) decides whether the SOCKET is dead, and a dead socket rejects
 *  every pending request at once with "connection closed". So this is a
 *  per-request ceiling, and a generous one is safe. */
const REQUEST_TIMEOUT_MS = 45_000;

/** OAuth logins keep the request open while the user authorizes in a
 *  browser — routinely far beyond {@link REQUEST_TIMEOUT_MS}. The daemon
 *  flow is abortable via `providers.loginCancel`. Ceiling covers the
 *  longest device-code lifetime servers mint (Console: 600s) plus slack:
 *  a 5-minute cap read as a failed login when approval simply took longer,
 *  while the credential had in fact been stored daemon-side. */
export const PROVIDER_LOGIN_TIMEOUT_MS = 660_000;

/** Per-call overrides for {@link RpcClient.request}. */
export interface RpcRequestOptions {
	/** Reject the request after this long instead of {@link REQUEST_TIMEOUT_MS}. */
	timeoutMs?: number;
	/**
	 * Report "still waiting" for a slow request. Fires once at
	 * {@link RPC_SLOW_HINT_AFTER_MS} and then every second, carrying the
	 * elapsed time — so a caller can show "正在加载… 3s" instead of a frozen
	 * screen. Does not change the request's outcome.
	 */
	onSlowHint?: (tick: RpcProgressTick) => void;
}
/** App-level keepalive cadence. Browsers cannot send WS ping frames, so
 *  liveness is probed with a lightweight RPC ("system.ping"). */
const KEEPALIVE_INTERVAL_MS = 20_000;
/** No response of ANY kind for this long ⇒ the socket is silently dead
 *  (macOS sleep tears the connection down without a close frame on wake);
 *  force-close so the close handler's reconnect path takes over. */
const KEEPALIVE_DEAD_MS = 45_000;

/** Tracks replaced clients whose close event is part of an intentional daemon
 * restart. Consuming once lets later unexpected closes recover normally. */
export class ExpectedDisconnects {
	readonly #clients = new WeakSet<RpcClient>();

	expect(client: RpcClient): void {
		this.#clients.add(client);
	}

	consume(client: RpcClient): boolean {
		const expected = this.#clients.has(client);
		if (expected) this.#clients.delete(client);
		return expected;
	}
}

export class RpcClient {
	#url: string;
	/** Candidate endpoints in priority order (same daemon, several routes). */
	readonly #candidates: string[];
	/** Index of the candidate that last opened — tried first on reconnect. */
	#preferredIndex = 0;
	readonly #connectTimeoutMs: number;
	#ws: WebSocket | null = null;
	#nextId = 1;
	readonly #pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
	#onEvent: ((event: StreamEvent) => void) | null = null;
	#extraEvents = new Set<(event: StreamEvent) => void>();
	#onStatus: ((phase: "connecting" | "open" | "closed") => void) | null = null;
	#closedByUser = false;
	#lastClose: { code: number; reason: string } | null = null;
	#lastRttMs: number | null = null;
	#pingSeq = 0;
	readonly #pingSentAt = new Map<number, number>();
	// ── Auto-reconnect (openchamber parity: terminalApi.scheduleReconnect).
	// Exponential backoff capped at 8s (60s while the tab is hidden or the
	// machine offline — i.e. the lid is closed); becoming visible again or
	// the network returning wakes the retry immediately. Reconnect restores
	// the socket only — the app re-runs session.resume for the open session.
	#reconnectTimer: TimerHandle | null = null;
	#wakeCleanup: (() => void) | null = null;
	#failures = 0;
	// ── Liveness (sleep/wake freeze fix, 2026-08-20): last response time +
	// a ping loop. The close event does NOT fire for a silently-dead socket
	// (Electron tears WebSockets down on system sleep; the renderer resumes
	// with a half-open connection) — without detection the UI hangs forever.
	#lastPongAt = 0;
	#pingTimer: TimerHandle | null = null;

	constructor(url: string | readonly string[], options?: { connectTimeoutMs?: number }) {
		const list = (Array.isArray(url) ? url : [url]).filter(entry => typeof entry === "string" && entry.length > 0);
		this.#candidates = [...new Set(list.length > 0 ? list : [String(url)])];
		this.#url = this.#candidates[0] as string;
		this.#connectTimeoutMs = options?.connectTimeoutMs ?? 4000;
	}

	/** The endpoint the live socket (or the last successful open) uses. */
	get connectedUrl(): string {
		return this.#url;
	}

	/** Last unexpected WebSocket close, including daemon revoke code 4003. */
	get lastClose(): { code: number; reason: string } | null {
		return this.#lastClose;
	}

	/** Round-trip of the latest `system.ping` probe, or null before the first reply. */
	get lastRttMs(): number | null {
		return this.#lastRttMs;
	}

	/** Monotonic counter incremented on every measured `system.ping` reply. */
	get pingSeq(): number {
		return this.#pingSeq;
	}

	set onEvent(handler: ((event: StreamEvent) => void) | null) {
		this.#onEvent = handler;
	}

	/** Subscribe a second listener (terminal panel etc.) alongside onEvent. */
	addEventListener(handler: (event: StreamEvent) => void): () => void {
		this.#extraEvents.add(handler);
		return () => this.#extraEvents.delete(handler);
	}

	set onStatus(handler: ((phase: "connecting" | "open" | "closed") => void) | null) {
		this.#onStatus = handler;
	}

	/** Open the socket. Does not resolve until the connection is open.
	 *
	 *  With several candidate endpoints (the same daemon reached by LAN,
	 *  tunnel, or forwarded port), each is tried in priority order — the
	 *  last one that opened first — until one completes the handshake.
	 *  A candidate that neither opens nor errors within the attempt
	 *  timeout is abandoned for the next, so a black-holed route (home
	 *  LAN address dialed from outside) cannot stall the walk. */
	connect(): Promise<void> {
		this.#closedByUser = false;
		this.#onStatus?.("connecting");
		return this.#connectCandidates();
	}

	async #connectCandidates(): Promise<void> {
		const order = [this.#preferredIndex, ...this.#candidates.keys().filter(index => index !== this.#preferredIndex)];
		let lastError: Error | undefined;
		for (const index of order) {
			if (this.#closedByUser) throw new Error("connection closed");
			const url = this.#candidates[index] as string;
			try {
				await this.#attemptConnect(url);
				this.#preferredIndex = index;
				this.#url = url;
				this.#onStatus?.("open");
				return;
			} catch (error) {
				lastError = error instanceof Error ? error : new Error(String(error));
			}
		}
		throw lastError ?? new Error(`cannot connect to ${this.#url}`);
	}

	#attemptConnect(url: string): Promise<void> {
		const ws = new WebSocket(url);
		this.#ws = ws;
		const { promise, resolve, reject } = Promise.withResolvers<void>();
		const cleanup = (): void => {
			clearTimeout(timer);
			ws.removeEventListener("open", onOpen);
			ws.removeEventListener("error", onError);
		};
		const onOpen = (): void => {
			cleanup();
			resolve();
		};
		const onError = (): void => {
			cleanup();
			reject(new Error(`cannot connect to ${url}`));
		};
		const timer = setTimeout(() => {
			cleanup();
			try {
				ws.close();
			} catch {
				// already closed
			}
			reject(new Error(`cannot connect to ${url} (timeout)`));
		}, this.#connectTimeoutMs);
		ws.addEventListener("open", onOpen);
		ws.addEventListener("error", onError);
		return promise;
	}

	/** Cancel a pending reconnect and its wake listeners. */
	#cancelReconnect(): void {
		clearTimeout(this.#reconnectTimer ?? undefined);
		this.#reconnectTimer = null;
		this.#wakeCleanup?.();
		this.#wakeCleanup = null;
	}

	/** Start the liveness ping loop (called on every successful open). */
	#startKeepalive(): void {
		this.#stopKeepalive();
		this.#lastPongAt = Date.now();
		this.#pingTimer = setInterval(() => {
			const ws = this.#ws;
			if (!ws || ws.readyState !== WebSocket.OPEN) return;
			// No response of any kind within the budget ⇒ silently dead —
			// force close so the close handler's reconnect path recovers.
			if (Date.now() - this.#lastPongAt > KEEPALIVE_DEAD_MS) {
				console.error("[rpc] keepalive: connection unresponsive — closing");
				ws.close();
				return;
			}
			try {
				// The ping rides #pending like any request: its response (or
				// the request timeout) updates #lastPongAt via the message
				// handler, and a stale entry is cleaned up on timeout/close.
				const id = this.#nextId++;
				const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
				if (!hidden) {
					this.#pingSentAt.set(id, typeof performance !== "undefined" ? performance.now() : Date.now());
				}
				this.#pending.set(id, {
					resolve: () => {},
					reject: () => {},
				});
				ws.send(JSON.stringify({ jsonrpc: "2.0", id, method: "system.ping", params: {} }));
			} catch {
				// Dead socket — the close event fires and recovery takes over.
			}
		}, KEEPALIVE_INTERVAL_MS);
	}

	#stopKeepalive(): void {
		clearInterval(this.#pingTimer ?? undefined);
		this.#pingTimer = null;
	}

	/** Backoff retry (openchamber scheduleReconnect parity). */
	#scheduleReconnect(): void {
		if (this.#closedByUser) return;
		if (this.#reconnectTimer) return;
		this.#failures += 1;
		const slow =
			(typeof document !== "undefined" && document.visibilityState === "hidden") ||
			(typeof navigator !== "undefined" && !navigator.onLine);
		const delay = Math.min(500 * 2 ** Math.min(this.#failures - 1, 10), slow ? 60_000 : 8_000);
		// Waking from sleep (lid open → visibilitychange/online) retries right
		// away instead of waiting out the backoff.
		const wake = (): void => {
			if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
			if (typeof navigator !== "undefined" && !navigator.onLine) return;
			clearTimeout(this.#reconnectTimer ?? undefined);
			this.#reconnectTimer = null;
			this.#wakeCleanup?.();
			this.#wakeCleanup = null;
			void this.#retry();
		};
		if (typeof window !== "undefined") window.addEventListener("online", wake);
		if (typeof document !== "undefined") document.addEventListener("visibilitychange", wake);
		this.#wakeCleanup = () => {
			if (typeof window !== "undefined") window.removeEventListener("online", wake);
			if (typeof document !== "undefined") document.removeEventListener("visibilitychange", wake);
		};
		this.#reconnectTimer = setTimeout(wake, delay);
	}

	async #retry(): Promise<void> {
		if (this.#closedByUser) return;
		this.#onStatus?.("connecting");
		try {
			await this.connect();
			this.#failures = 0;
			console.log("[rpc] reconnected");
			this.run();
		} catch {
			// Requests sent on the dead connection can never be answered —
			// reject them instead of hanging the caller forever.
			for (const { reject } of this.#pending.values()) reject(new Error("connection closed"));
			this.#pending.clear();
			this.#pingSentAt.clear();
			this.#scheduleReconnect();
		}
	}

	close(): void {
		this.#closedByUser = true;
		this.#cancelReconnect();
		this.#stopKeepalive();
		this.#ws?.close();
		this.#ws = null;
		for (const { reject } of this.#pending.values()) reject(new Error("connection closed"));
		this.#pending.clear();
		this.#pingSentAt.clear();
		this.#lastRttMs = null;
	}

	request<T = unknown>(method: string, params?: unknown, opts?: RpcRequestOptions): Promise<T> {
		const ws = this.#ws;
		if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("not connected"));
		const id = this.#nextId++;
		const promise = new Promise<T>((resolve, reject) => {
			// A request on a silently-dead socket would otherwise hang the
			// caller forever (no close frame arrives on macOS sleep teardown)
			// — bound every request so the UI stays responsive and the
			// keepalive loop decides whether the socket itself is dead.
			const timer = setTimeout(() => {
				if (!this.#pending.has(id)) return;
				this.#pending.delete(id);
				this.#pingSentAt.delete(id);
				reject(new Error(`request timeout: ${method}`));
			}, opts?.timeoutMs ?? REQUEST_TIMEOUT_MS);
			if (method === "system.ping") {
				const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
				if (!hidden) {
					this.#pingSentAt.set(id, typeof performance !== "undefined" ? performance.now() : Date.now());
				}
			}
			this.#pending.set(id, {
				resolve: v => {
					clearTimeout(timer);
					resolve(v as T);
				},
				reject: e => {
					clearTimeout(timer);
					reject(e);
				},
			});
			ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
		});
		// A slow request reports that it is still waiting rather than sitting
		// behind a frozen screen — see withSlowHint. Callers that pass nothing
		// get the plain promise with no extra timer.
		if (opts?.onSlowHint) return withSlowHint(promise, opts.onSlowHint);
		return promise;
	}

	/** Wire the message handler (called once after connect; loops internally). */
	run(): void {
		const ws = this.#ws;
		if (!ws) return;
		this.#startKeepalive();
		ws.addEventListener("message", (ev: MessageEvent<string>) => {
			let msg: unknown;
			try {
				msg = JSON.parse(ev.data) as unknown;
			} catch {
				return;
			}
			if (typeof msg !== "object" || msg === null) return;
			const m = msg as Record<string, unknown>;
			if (typeof m.jsonrpc === "string" && typeof m.id === "number") {
				// JSON-RPC response — any response proves the socket is alive.
				this.#lastPongAt = Date.now();
				const id = m.id as number;
				const sentAt = this.#pingSentAt.get(id);
				if (sentAt !== undefined) {
					this.#pingSentAt.delete(id);
					const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
					if (!hidden) {
						const now = typeof performance !== "undefined" ? performance.now() : Date.now();
						this.#lastRttMs = Math.max(0, Math.round(now - sentAt));
						this.#pingSeq += 1;
					}
				}
				const pending = this.#pending.get(id);
				if (!pending) return;
				this.#pending.delete(id);
				if ("error" in m && m.error) {
					pending.reject(new Error(String((m.error as RpcError).message ?? "RPC error")));
				} else {
					pending.resolve(m.result);
				}
				return;
			}
			// Subscription event envelope: { kind, seq, payload }.
			if (typeof m.kind === "string" && typeof m.seq === "number") {
				const event = m as unknown as StreamEvent;
				this.#onEvent?.(event);
				for (const handler of this.#extraEvents) handler(event);
				return;
			}
			// Coalesced frame (daemon EventBatcher): { kind: "batch", events }.
			// Inner envelopes keep their own seq — fan out exactly like
			// individually-framed envelopes so consumers see no difference.
			if (m.kind === "batch" && Array.isArray(m.events)) {
				for (const inner of m.events as unknown[]) {
					if (typeof inner !== "object" || inner === null) continue;
					const event = inner as StreamEvent;
					this.#onEvent?.(event);
					for (const handler of this.#extraEvents) handler(event);
				}
				return;
			}
		});
		ws.addEventListener("close", (ev: CloseEvent) => {
			this.#ws = null;
			this.#stopKeepalive();
			if (!this.#closedByUser) {
				// Surface the wire close code so an abnormal drop (1006 = no
				// status, renderer crash / transport loss) is distinguishable
				// from a clean server close (1000) in the error banner and
				// console — the daemon logs its side too (ws-transport).
				const code = typeof ev.code === "number" ? ev.code : 1006;
				const reason = typeof ev.reason === "string" ? ev.reason : "";
				this.#lastClose = { code, reason };
				const detail = code === 1000 ? "" : ` (code ${code}${reason ? `: ${reason}` : ""})`;
				const message = `connection closed${detail}`;
				console.error(`[rpc] ${message}`);
				for (const { reject } of this.#pending.values()) reject(new Error(message));
				this.#pending.clear();
				this.#pingSentAt.clear();
				this.#lastRttMs = null;
				this.#onStatus?.("closed");
				// Unannounced drop (daemon restart, machine sleep): retry forever.
				this.#scheduleReconnect();
			}
		});
	}
}
