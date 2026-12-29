/**
 * Client-side WebSocket wrapper for collab live-session sharing. Generic over
 * the frame type: hosts pass their rich `CollabFrame`, peers pass the wire
 * `PeerFrame`/`HostFrame`. Pure transport — no i18n, no logging dependency,
 * no agent imports. Callers translate close reasons at the UI layer.
 *
 * Connects to a relay room, seals/opens AES-GCM frames, and reconnects with
 * exponential backoff on transient drops. Close 4001 (host dropped) is
 * transient inside the relay's host grace — see {@link shouldRetryRoomClosed}
 * — while a room that is gone (4004), stolen (4009), full (4029), the relay
 * stopping (1001), and decryption failures never reconnect. Host frames get
 * WS backpressure (send stalls past a buffered-amount threshold); peers
 * benefit from the same buffering for pending sends across reconnects.
 */
import type { RelayControlMessage } from "@musepi/pi-wire";
import { open, seal } from "./crypto";
import { packEnvelope, unpackEnvelope } from "./link";

const FATAL_CLOSE_REASONS: Record<number, string> = {
	4004: "no such room",
	4009: "a host is already connected for this room",
	4029: "room is full",
	1001: "sharing stopped",
};
/**
 * The object that dispatches `online`/`offline`, or null outside a browser.
 *
 * Typed structurally rather than as `window`: this package is compiled by its
 * consumers too, and `packages/tsconfig.workspace.json` does not include the
 * full DOM lib — so a bare `window` reference failed the host's type check
 * while being perfectly valid at runtime behind its own guard. Naming only the
 * two members used keeps the dependency explicit and the type portable.
 */
function onlineHost(): {
	addEventListener(type: "online", listener: () => void): void;
	removeEventListener(type: "online", listener: () => void): void;
} | null {
	// The global `window` is what a browser and every host install; read it
	// through `globalThis` so no DOM type declaration is needed at compile time
	// while the runtime object is still the one the platform provides.
	const candidate = (globalThis as { window?: unknown }).window;
	if (candidate === undefined || candidate === null) return null;
	const host = candidate as {
		addEventListener?: unknown;
		removeEventListener?: unknown;
	};
	if (typeof host.addEventListener !== "function" || typeof host.removeEventListener !== "function") return null;
	return host as {
		addEventListener(type: "online", listener: () => void): void;
		removeEventListener(type: "online", listener: () => void): void;
	};
}

/** Relay contract: the room closed because its host dropped. */
export const CLOSE_ROOM_CLOSED = 4001;
/**
 * Room-closed retry budget, shared by both collab clients (this one and the
 * coding agent's terminal client) so a peer behaves the same in a browser and
 * in a terminal. The relay keeps a room for 30 s after an unexpected host
 * drop; retries inside that budget may land back in the room, and a room that
 * is really gone answers 4004 (fatal) first anyway.
 */
export const ROOM_CLOSED_RETRY_MS = 30_000;
/** How many 4001 closes one retry streak tolerates. */
export const ROOM_CLOSED_MAX_RETRIES = 5;

export interface RoomClosedRetry {
	/** First 4001 of the current streak. */
	since: number;
	/** 4001 closes counted in the streak. */
	retries: number;
}

/**
 * Whether a peer may keep retrying after 4001. A host that stops on purpose
 * sends a sealed `bye` first (the peer ends its own session); this window only
 * covers the case where the socket vanished without one.
 */
export function shouldRetryRoomClosed(state: RoomClosedRetry, now = Date.now()): boolean {
	return now - state.since < ROOM_CLOSED_RETRY_MS && state.retries <= ROOM_CLOSED_MAX_RETRIES;
}

const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;
/** Max enveloped frames buffered while a reconnect is pending; overflow is dropped. */
const MAX_PENDING_SENDS = 256;
const WS_BACKPRESSURE_THRESHOLD = 64 * 1024;
const WS_BACKPRESSURE_DRAIN_THRESHOLD = 32 * 1024;
const WS_BACKPRESSURE_DRAIN_RETRY_MS = 25;

export interface CollabSocketOptions {
	/** wss://host[:port]/r/<roomId> — no query string. */
	wsUrl: string;
	/**
	 * Alternate room endpoints in priority order (the same room reached by LAN
	 * address, tunnel URL, or tailnet name). A failed or hanging attempt walks
	 * to the next candidate instead of waiting out the backoff ladder; the
	 * candidate that last opened is tried first on the next cycle.
	 */
	wsUrls?: readonly string[];
	/** Per-candidate handshake budget; a silent candidate is abandoned for the next. Default 6000. */
	connectTimeoutMs?: number;
	role: "host" | "peer";
	/** Room key; a pending import promise is awaited inside the seal/open chains. Required unless {@link plaintext}. */
	key?: CryptoKey | PromiseLike<CryptoKey>;
	/**
	 * Peer in plaintext mode: frames are raw JSON instead of AES-GCM sealed.
	 * Only for browsers on insecure http (no crypto.subtle); the host encodes
	 * per-peer and never needs this flag.
	 */
	plaintext?: boolean;
}

/** Explicit socket lifecycle (see #state). */
export type CollabSocketState = "idle" | "dialing" | "open" | "backoff" | "closed";

export class CollabSocket<TReceive, TSend = TReceive> {
	/** Fires after every successful (re)connect. */
	onOpen?: () => void;
	/** Fires when an attempt starts against a candidate endpoint (UI route label). */
	onRouteAttempt?: (url: string) => void;
	onFrame?: (frame: TReceive, fromPeer: number) => void;
	onControl?: (msg: RelayControlMessage) => void;
	/**
	 * Fires once per terminal close (intentional, fatal code, or bad key).
	 * `willReconnect=true` for transient drops that will retry. `reason` is the
	 * raw English message (or the relay-provided reason string) — translate at
	 * the UI layer.
	 */
	onClose?: (reason: string, willReconnect: boolean) => void;

	readonly #opts: CollabSocketOptions;
	/** Candidate room endpoints, deduped, priority order. */
	readonly #candidates: string[];
	readonly #connectTimeoutMs: number;
	/** Index of the candidate that last opened; leads every new cycle. */
	#preferredIndex = 0;
	/** Attempt order for the current cycle (preferred first, then the rest). */
	#order: number[] = [0];
	#orderPos = 0;
	/** Whether the current socket completed its handshake. */
	#openedCurrent = false;
	#currentUrl: string | null = null;
	#connectTimer: Timer | undefined;
	#ws: WebSocket | null = null;
	#retryTimer: Timer | undefined;
	/** Browser `online` listener while a retry is pending (see #armOnlineRetry). */
	#onlineHandler: (() => void) | null = null;
	#backpressureDrainTimer: Timer | undefined;
	#attempt = 0;
	/**
	 * Explicit lifecycle, written only through #setState:
	 *   idle ─→ dialing ─→ open ─→ dialing (next candidate) / backoff ─→ dialing
	 *     └────────────→ closed (intentional close or fatal failure)
	 * `closed` is terminal until connect() re-arms the socket.
	 */
	#state: CollabSocketState = "idle";
	/** Terminal state: intentional close or fatal failure. Cleared by connect(). */
	#closed = false;
	/** 4001 retry streak state; reset by every successful open. */
	#roomClosed: RoomClosedRetry | undefined;
	/** Serializes seal() so frames hit the wire in send() order. */
	#sendChain: Promise<void> = Promise.resolve();
	/** Serializes open() so frames are delivered in arrival order. */
	#recvChain: Promise<void> = Promise.resolve();
	/** Envelopes sealed while disconnected, flushed on the next open. */
	#pendingSends: Uint8Array<ArrayBuffer>[] = [];

	constructor(opts: CollabSocketOptions) {
		this.#opts = opts;
		const listed = opts.wsUrls && opts.wsUrls.length > 0 ? opts.wsUrls : [opts.wsUrl];
		this.#candidates = [...new Set(listed.includes(opts.wsUrl) ? listed : [...listed, opts.wsUrl])];
		this.#order = this.#attemptOrder();
		this.#connectTimeoutMs = opts.connectTimeoutMs ?? 6000;
	}

	#attemptOrder(): number[] {
		return [
			this.#preferredIndex,
			...Array.from(this.#candidates.keys()).filter(index => index !== this.#preferredIndex),
		];
	}

	/** The only writer of #state (and of the derived #closed flag). */
	#setState(next: CollabSocketState): void {
		this.#state = next;
		this.#closed = next === "closed";
	}

	/** Current lifecycle state (diagnostics/tests). */
	get connectionState(): CollabSocketState {
		return this.#state;
	}

	/** Candidate the live (or last attempted) socket dialled, without query. */
	get currentUrl(): string | null {
		return this.#currentUrl;
	}

	get candidateCount(): number {
		return this.#candidates.length;
	}

	get isOpen(): boolean {
		return this.#ws?.readyState === WebSocket.OPEN;
	}

	connect(): void {
		if (this.#ws || this.#retryTimer) return;
		this.#attempt = 0;
		this.#roomClosed = undefined;
		this.#order = this.#attemptOrder();
		this.#orderPos = 0;
		this.#openSocket();
	}

	send(frame: TSend, targetPeer = 0): void {
		this.#sendChain = this.#sendChain
			.then(async () => {
				if (this.#closed) return;
				const openWs = this.#ws;
				if (openWs && openWs.readyState === WebSocket.OPEN) this.#drainPendingSends(openWs);
				const payload = this.#opts.plaintext
					? new TextEncoder().encode(JSON.stringify(frame))
					: await seal(await this.#opts.key!, frame);
				const envelope = packEnvelope(targetPeer, payload) as Uint8Array<ArrayBuffer>;
				const ws = this.#ws;
				if (ws && ws.readyState === WebSocket.OPEN) {
					if (this.#pendingSends.length > 0) {
						this.#enqueuePendingSend(envelope);
						if (ws.bufferedAmount < WS_BACKPRESSURE_DRAIN_THRESHOLD) {
							this.#drainPendingSends(ws);
						} else {
							this.#scheduleBackpressureDrain(ws);
						}
						return;
					}
					if (ws.bufferedAmount >= WS_BACKPRESSURE_THRESHOLD) {
						this.#enqueuePendingSend(envelope);
						this.#scheduleBackpressureDrain(ws);
						return;
					}
					ws.send(envelope);
					return;
				}
				this.#enqueuePendingSend(envelope);
			})
			.catch(() => {
				// dropped frame; the socket-level close path reports actionable failures
			});
	}

	/** Intentional close: clears any retry timer, suppresses reconnect. A later connect() starts fresh. */
	close(): void {
		const hadActivity = this.#ws !== null || this.#retryTimer !== undefined;
		this.#clearConnectTimer();
		this.#clearRetry();
		this.#clearBackpressure();
		const wasClosed = this.#closed;
		this.#setState("closed");
		this.#pendingSends.length = 0;
		const ws = this.#ws;
		this.#ws = null;
		if (ws) {
			try {
				ws.close(1000);
			} catch {
				// already closing/closed
			}
		}
		if (hadActivity && !wasClosed) this.onClose?.("closed", false);
	}

	#openSocket(): void {
		this.#clearBackpressure();
		this.#setState("dialing");
		const index = this.#order[this.#orderPos] ?? 0;
		const base = this.#candidates[index] as string;
		this.#currentUrl = base;
		this.#openedCurrent = false;
		this.onRouteAttempt?.(base);
		const url = new URL(base);
		url.searchParams.set("role", this.#opts.role);
		if (this.#opts.plaintext) url.searchParams.set("plaintext", "1");
		const ws = new WebSocket(url.toString());
		ws.binaryType = "arraybuffer";
		this.#ws = ws;
		// A candidate that neither opens nor closes (home LAN address dialed
		// from outside) must not stall the walk until the OS gives up.
		this.#connectTimer = setTimeout(() => {
			this.#connectTimer = undefined;
			if (this.#ws !== ws || this.#openedCurrent || this.#closed) return;
			this.#ws = null;
			try {
				ws.close();
			} catch {
				// already closing/closed
			}
			this.onClose?.("connection timed out", true);
			this.#advanceOrBackoff();
		}, this.#connectTimeoutMs);
		ws.onopen = () => {
			if (this.#ws !== ws) return;
			this.#clearConnectTimer();
			this.#disarmOnlineRetry();
			this.#setState("open");
			this.#openedCurrent = true;
			this.#preferredIndex = index;
			this.#attempt = 0;
			// The relay admitted the room, so any room-closed streak is over.
			this.#roomClosed = undefined;
			if (this.#pendingSends.length > 0) {
				this.#drainPendingSends(ws);
				if (this.#pendingSends.length > 0) this.#scheduleBackpressureDrain(ws);
			}
			this.onOpen?.();
		};
		ws.onmessage = (event: MessageEvent) => {
			if (this.#ws !== ws) return;
			this.#handleMessage(ws, event.data);
		};
		ws.onerror = () => {
			// The paired close event carries the actionable state; nothing to do here.
		};
		ws.onclose = (event: CloseEvent) => {
			if (this.#ws !== ws) return;
			this.#clearBackpressure();
			this.#ws = null;
			this.#handleClose(event.code, event.reason);
		};
	}

	#handleMessage(ws: WebSocket, data: unknown): void {
		if (typeof data === "string") {
			try {
				this.onControl?.(JSON.parse(data) as RelayControlMessage);
			} catch {
				console.warn("collab: ignoring malformed control message");
			}
			return;
		}
		const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data instanceof Uint8Array ? data : null;
		if (!bytes) {
			console.warn("collab: ignoring binary message of unexpected shape");
			return;
		}
		const envelope = unpackEnvelope(bytes);
		if (!envelope) {
			console.warn("collab: ignoring truncated envelope");
			return;
		}
		this.#recvChain = this.#recvChain
			.then(async () => {
				if (this.#ws !== ws) return;
				let frame: TReceive;
				if (this.#opts.plaintext) {
					try {
						frame = JSON.parse(new TextDecoder().decode(envelope.payload)) as TReceive;
					} catch {
						this.#failFatal("bad key or corrupted frame");
						return;
					}
				} else {
					try {
						frame = (await open(await this.#opts.key!, envelope.payload)) as TReceive;
					} catch {
						this.#failFatal("bad key or corrupted frame");
						return;
					}
				}
				if (this.#ws !== ws) return;
				this.onFrame?.(frame, envelope.peerId);
			})
			.catch(() => {
				// listener threw; keep the receive chain alive
			});
	}

	#handleClose(code: number, reason: string): void {
		if (this.#closed) return;
		this.#clearConnectTimer();
		const fatalReason = FATAL_CLOSE_REASONS[code];
		if (fatalReason !== undefined) {
			// A candidate that never opened may simply be the wrong relay for
			// this room; only a fatal answer from an admitted socket (or from
			// every candidate) is terminal.
			if (!this.#openedCurrent && this.#orderPos < this.#order.length - 1) {
				this.onClose?.(fatalReason, true);
				this.#advanceOrBackoff();
				return;
			}
			this.#setState("closed");
			this.#pendingSends.length = 0;
			this.onClose?.(fatalReason, false);
			return;
		}
		if (code === CLOSE_ROOM_CLOSED) {
			const now = Date.now();
			this.#roomClosed ??= { since: now, retries: 0 };
			this.#roomClosed.retries++;
			if (!shouldRetryRoomClosed(this.#roomClosed, now)) {
				this.#setState("closed");
				this.#pendingSends.length = 0;
				this.onClose?.("room closed", false);
				return;
			}
			// Host dropped, relay still holds the room: rejoin instead of dying.
			this.onClose?.("room closed, waiting for the host", true);
			this.#advanceOrBackoff();
			return;
		}
		this.onClose?.(reason || `connection lost (code ${code})`, true);
		this.#advanceOrBackoff();
	}

	/**
	 * Move to the next candidate now; when the cycle is exhausted, fall back
	 * to the backoff ladder and restart it from the preferred candidate.
	 */
	#advanceOrBackoff(): void {
		if (this.#orderPos < this.#order.length - 1) {
			this.#orderPos++;
			this.#openSocket();
			return;
		}
		this.#orderPos = 0;
		this.#order = this.#attemptOrder();
		this.#scheduleRetry();
	}

	#clearConnectTimer(): void {
		if (this.#connectTimer !== undefined) {
			clearTimeout(this.#connectTimer);
			this.#connectTimer = undefined;
		}
	}

	/** Decryption failure: wrong key or corrupted frame. Never reconnect. */
	#failFatal(reason: string): void {
		if (this.#closed) return;
		this.#setState("closed");
		this.#clearConnectTimer();
		this.#clearRetry();
		this.#clearBackpressure();
		this.#pendingSends.length = 0;
		const ws = this.#ws;
		this.#ws = null;
		if (ws) {
			try {
				ws.close(1000);
			} catch {
				// already closing/closed
			}
		}
		this.onClose?.(reason, false);
	}

	#scheduleRetry(): void {
		this.#setState("backoff");
		const base = Math.min(BACKOFF_BASE_MS * 2 ** this.#attempt, BACKOFF_MAX_MS);
		this.#attempt++;
		const delay = base * (0.75 + Math.random() * 0.5);
		this.#retryTimer = setTimeout(() => {
			this.#retryTimer = undefined;
			this.#disarmOnlineRetry();
			if (this.#closed) return;
			this.#openSocket();
		}, delay);
		// Backoff exists to spare a host that is down, not to punish a phone
		// whose radio just came back. The ceiling is 30s, so after a few drops a
		// peer waits half a minute while the network is already fine. Retry on
		// the browser's own restore signal and reset the ladder.
		//
		// This is a robustness improvement, not a fix for an observed defect:
		// the drop it addresses could not be reproduced here, because toggling
		// an emulator's radio with `svc wifi` does not change the WebView's
		// network state (`online`/`offline` never fire), and a real share stop
		// ends the peer terminally rather than entering backoff.
		this.#armOnlineRetry();
	}

	/** Retry as soon as the platform says the network is back. */
	#armOnlineRetry(): void {
		if (this.#onlineHandler !== null) return;
		const host = onlineHost();
		if (host === null) return;
		const handler = (): void => {
			if (this.#closed || this.#retryTimer === undefined) return;
			clearTimeout(this.#retryTimer);
			this.#retryTimer = undefined;
			this.#attempt = 0;
			this.#order = this.#attemptOrder();
			this.#orderPos = 0;
			this.#openSocket();
		};
		this.#onlineHandler = handler;
		host.addEventListener("online", handler);
	}

	#disarmOnlineRetry(): void {
		if (this.#onlineHandler === null) return;
		onlineHost()?.removeEventListener("online", this.#onlineHandler);
		this.#onlineHandler = null;
	}

	#clearRetry(): void {
		this.#disarmOnlineRetry();
		if (this.#retryTimer !== undefined) {
			clearTimeout(this.#retryTimer);
			this.#retryTimer = undefined;
		}
	}

	#clearBackpressure(): void {
		if (this.#backpressureDrainTimer !== undefined) {
			clearTimeout(this.#backpressureDrainTimer);
			this.#backpressureDrainTimer = undefined;
		}
	}

	#enqueuePendingSend(envelope: Uint8Array<ArrayBuffer>): void {
		if (this.#pendingSends.length >= MAX_PENDING_SENDS) return;
		this.#pendingSends.push(envelope);
	}

	#drainPendingSends(ws: WebSocket): void {
		while (
			this.#pendingSends.length > 0 &&
			this.#ws === ws &&
			ws.readyState === WebSocket.OPEN &&
			ws.bufferedAmount < WS_BACKPRESSURE_DRAIN_THRESHOLD
		) {
			const envelope = this.#pendingSends.shift();
			if (!envelope) return;
			ws.send(envelope);
		}
	}

	/** Buffered-amount backpressure: drain queued envelopes in order once bufferedAmount drops. */
	#scheduleBackpressureDrain(ws: WebSocket): void {
		if (this.#backpressureDrainTimer !== undefined) return;
		this.#backpressureDrainTimer = setTimeout(() => {
			this.#backpressureDrainTimer = undefined;
			this.#sendChain = this.#sendChain
				.then(async () => {
					if (this.#closed || this.#ws !== ws || ws.readyState !== WebSocket.OPEN) return;
					this.#drainPendingSends(ws);
					if (this.#pendingSends.length > 0) this.#scheduleBackpressureDrain(ws);
				})
				.catch(() => {
					// dropped frame; socket-level close handles reconnection
				});
		}, WS_BACKPRESSURE_DRAIN_RETRY_MS);
	}
}
