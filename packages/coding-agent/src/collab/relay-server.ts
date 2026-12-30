/**
 * Minimal RFC 6455 WebSocket relay server for collab live-session sharing.
 *
 * Zero-dependency server side of the @musepi/collab-proto CollabSocket client:
 * HTTP upgrade handshake, a masked-client / unmasked-server frame codec
 * (fragmentation + control frames included), and the relay room semantics the
 * client treats as contract:
 *
 * - `?role=host|peer` routing on `GET /r/<roomId>`; the first host creates
 *   the room, a second host gets close 4009.
 * - Peers get close 4004 when no host is present and 4029 when the room is
 *   full; peers are numbered 1..N, the host is peer 0.
 * - JSON control messages `{t:"peer-joined"|"peer-left",peer}` to the host and
 *   `{t:"room-closed"}` (followed by a close code) to peers when the room is
 *   gone for good. A host drop that the room may recover from closes peers
 *   with 4001 and no `room-closed`, so they retry instead of ending.
 * - Byte-transparent envelope forwarding: the 4-byte target peerId is
 *   rewritten to the sender's id before fan-out (0 = broadcast to every other
 *   peer in the room, N = directed to that peer).
 *
 * Resilience the room semantics rest on:
 *
 * - A WebSocket ping every 25 s keeps Cloudflare's idle timer from closing a
 *   quiet tunnel and drops peers that stop answering (half-open sockets).
 * - A host drop keeps the room usable for 30 s so the same roomId can reclaim
 *   it; peers closed with 4001 retry inside that window instead of dying. A
 *   host that closes normally (1000) or a relay that stops (1001) ends the
 *   room at once — the clients treat those as terminal, not as a blip.
 * - Per-address limits: a small cap on sockets that have not upgraded yet
 *   (page/assets, half-sent headers), a live-upgrade count, a new-upgrade rate,
 *   an inbound byte rate, an Origin check, and global connection/room caps.
 *   The pending and upgrade budgets are separate so one UI load cannot spend
 *   the join budget; a response is destroyed once flushed so no client holds a
 *   slot on a missing FIN. Rejections keep the existing close meanings
 *   (4004/4009/4029); overload and policy rejections use 1013/1008.
 *
 * The relay never sees plaintext: envelopes carry AES-GCM sealed payloads, and
 * the JSON control channel carries no session data. Clients send no strings —
 * any text frames from a client are ignored.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as net from "node:net";
import * as path from "node:path";
import * as tls from "node:tls";
import * as zlib from "node:zlib";
import { listenHostFor } from "../daemon/listen-scope";
import type { RelayControlMessage } from "./protocol";
import { rewriteEnvelopePeer, unpackEnvelope } from "./protocol";

// ── Constants ───────────────────────────────────────────────────────────────

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const DEFAULT_MAX_PEERS = 16;
/**
 * One address may hold at most half the seats, so a single party cannot take
 * every peer slot. NAT'd LAN rooms (several people behind one address) need
 * this raised.
 */
const DEFAULT_MAX_PEERS_PER_IP = DEFAULT_MAX_PEERS / 2;
const DEFAULT_MAX_CONNECTIONS = 256;
const DEFAULT_MAX_CONNECTIONS_PER_IP = 32;
/**
 * Un-upgraded sockets one address may hold at once: page/asset fetches and
 * half-sent headers. A browser opens a handful in parallel and each finishes in
 * milliseconds, so this only bounds a client that parks sockets on purpose.
 */
const DEFAULT_MAX_PENDING_CONNECTIONS_PER_IP = 16;
const DEFAULT_CONNECT_RATE_PER_MINUTE = 60;
const DEFAULT_MAX_ROOMS = 64;
const DEFAULT_MAX_FRAME_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_BYTES_PER_SECOND = 32 * 1024 * 1024;
/** Ping cadence; two intervals of silence drop a peer (half-open detection). */
const DEFAULT_HEARTBEAT_MS = 25_000;
/** How long a room outlives its host so the host can reclaim it. */
const DEFAULT_HOST_GRACE_MS = 30_000;
/** Cap on the raw HTTP upgrade header (before the blank line). */
const MAX_REQUEST_HEADER_BYTES = 16 * 1024;
/** A connection that never completes its upgrade header is dropped. */
const HANDSHAKE_TIMEOUT_MS = 10_000;
const CONNECT_RATE_WINDOW_MS = 60_000;
/**
 * Grace between a terminal write and the socket teardown. The bytes must flush
 * (and the peer get a chance to send its own FIN) before the socket goes away;
 * destroying in the write callback can surface as a reset, while never
 * destroying lets a client that never closes hold its per-address slot.
 */
const END_LINGER_MS = 100;
/** Same shape as @musepi/collab-proto's room path; the legacy `.<key>` suffix may be absent. */
const ROOM_PATH_RE = /^\/r\/([A-Za-z0-9_-]{10,64})(?:\.([A-Za-z0-9_-]+))?$/;

// Close codes the CollabSocket client treats as fatal (relay contract).
const CLOSE_ROOM_CLOSED = 4001;
const CLOSE_NO_SUCH_ROOM = 4004;
const CLOSE_HOST_CONFLICT = 4009;
const CLOSE_ROOM_FULL = 4029;
const CLOSE_PROTOCOL_ERROR = 1002;
/** Policy rejection (Origin, per-address cap, byte rate): retryable. */
const CLOSE_POLICY_VIOLATION = 1008;
/** Relay-level overload (room cap): retryable. */
const CLOSE_TRY_AGAIN_LATER = 1013;
/** The relay itself is stopping: clients treat this as terminal, not a drop. */
const CLOSE_GOING_AWAY = 1001;
/** Host closed the socket on purpose (normal closure): no reclaim window. */
const CLOSE_NORMAL = 1000;

/**
 * Origins the bundled mobile shells run their UI from. The app loads its own
 * assets and then connects to the relay cross-origin, so a same-origin-only
 * check would lock every phone out.
 */
const APP_LOCAL_ORIGINS = new Set(["https://localhost", "capacitor://localhost", "ionic://localhost"]);

// Frame opcodes.
const OP_CONTINUATION = 0x0;
const OP_TEXT = 0x1;
const OP_BINARY = 0x2;
const OP_CLOSE = 0x8;
const OP_PING = 0x9;
const OP_PONG = 0xa;

// ── Frame codec ─────────────────────────────────────────────────────────────

export interface WsFrame {
	opcode: number;
	/** Unmasked payload (mask keys are consumed by the decoder). */
	payload: Uint8Array;
}

/** Protocol violation that should terminate the connection with a close code. */
export class RelayProtocolError extends Error {
	constructor(
		readonly closeCode: number,
		message: string,
	) {
		super(message);
		this.name = "RelayProtocolError";
	}
}

/** Server → client frame. Server frames are never masked. */
export function encodeFrame(opcode: number, payload: Uint8Array, fin = true): Uint8Array {
	const len = payload.byteLength;
	let headerLen = 2;
	if (len >= 126 && len < 65536) headerLen += 2;
	else if (len >= 65536) headerLen += 8;
	const out = new Uint8Array(headerLen + len);
	out[0] = (fin ? 0x80 : 0) | opcode;
	if (len < 126) {
		out[1] = len;
	} else if (len < 65536) {
		out[1] = 126;
		out[2] = (len >>> 8) & 0xff;
		out[3] = len & 0xff;
	} else {
		out[1] = 127;
		const high = Math.floor(len / 0x1_0000_0000);
		const low = len >>> 0;
		out[2] = (high >>> 24) & 0xff;
		out[3] = (high >>> 16) & 0xff;
		out[4] = (high >>> 8) & 0xff;
		out[5] = high & 0xff;
		out[6] = (low >>> 24) & 0xff;
		out[7] = (low >>> 16) & 0xff;
		out[8] = (low >>> 8) & 0xff;
		out[9] = low & 0xff;
	}
	out.set(payload, headerLen);
	return out;
}

/** Control-frame payload with a close code: `[2B BE code][reason bytes]`. */
export function encodeClosePayload(code: number, reason: string): Uint8Array {
	const reasonBytes = new TextEncoder().encode(reason);
	const out = new Uint8Array(2 + reasonBytes.byteLength);
	new DataView(out.buffer).setUint16(0, code, false);
	out.set(reasonBytes, 2);
	return out;
}

/**
 * Incremental decoder for masked client frames. Reassembles fragmented
 * messages and surfaces control frames as they complete. Throws
 * {@link RelayProtocolError} on protocol violations.
 */
export class FrameDecoder {
	#buf = new Uint8Array(4096);
	#off = 0;
	#len = 0;
	#fragOpcode = -1;
	#fragParts: Uint8Array[] = [];

	push(chunk: Uint8Array): WsFrame[] {
		this.#append(chunk);
		const frames: WsFrame[] = [];
		// Process as many complete frames as the buffer holds.
		for (;;) {
			const avail = this.#len - this.#off;
			if (avail < 2) {
				this.#compact();
				return frames;
			}
			const buf = this.#buf;
			const origin = this.#off;
			const first = buf[origin]!;
			const second = buf[origin + 1]!;
			const fin = (first & 0x80) !== 0;
			const opcode = first & 0x0f;
			const masked = (second & 0x80) !== 0;
			if (!masked) throw new RelayProtocolError(CLOSE_PROTOCOL_ERROR, "client frame must be masked");
			let len = second & 0x7f;
			let headerLen = 2;
			if (len === 126) {
				if (avail < 4) {
					this.#compact();
					return frames;
				}
				len = (buf[origin + 2]! << 8) | buf[origin + 3]!;
				headerLen = 4;
			} else if (len === 127) {
				if (avail < 10) {
					this.#compact();
					return frames;
				}
				const high =
					((buf[origin + 2]! << 24) | (buf[origin + 3]! << 16) | (buf[origin + 4]! << 8) | buf[origin + 5]!) >>> 0;
				const low =
					((buf[origin + 6]! << 24) | (buf[origin + 7]! << 16) | (buf[origin + 8]! << 8) | buf[origin + 9]!) >>> 0;
				if (high > 0x1f_ffff) {
					throw new RelayProtocolError(CLOSE_PROTOCOL_ERROR, "frame length too large");
				}
				len = high * 0x1_0000_0000 + low;
				headerLen = 10;
			}
			const maskOffset = origin + headerLen;
			const payloadOffset = maskOffset + 4;
			if (avail < headerLen + 4 + len) {
				this.#compact();
				return frames;
			}

			const isControl = (opcode & 0x08) !== 0;
			if (isControl && (!fin || len > 125)) {
				throw new RelayProtocolError(CLOSE_PROTOCOL_ERROR, "invalid control frame");
			}
			if (isControl) {
				const payload = unmask(buf, payloadOffset, len, maskOffset);
				this.#off = payloadOffset + len;
				frames.push({ opcode, payload });
				continue;
			}

			if (opcode === OP_CONTINUATION) {
				if (this.#fragOpcode === -1) {
					throw new RelayProtocolError(CLOSE_PROTOCOL_ERROR, "unexpected continuation frame");
				}
				this.#fragParts.push(unmask(buf, payloadOffset, len, maskOffset));
				this.#off = payloadOffset + len;
				if (fin) {
					const payload = concatBytes(...this.#fragParts);
					frames.push({ opcode: this.#fragOpcode, payload });
					this.#fragOpcode = -1;
					this.#fragParts = [];
				}
				continue;
			}

			if (opcode !== OP_TEXT && opcode !== OP_BINARY) {
				throw new RelayProtocolError(CLOSE_PROTOCOL_ERROR, `unsupported opcode ${opcode}`);
			}
			const payload = unmask(buf, payloadOffset, len, maskOffset);
			this.#off = payloadOffset + len;
			if (fin) {
				frames.push({ opcode, payload });
			} else {
				if (this.#fragOpcode !== -1) {
					throw new RelayProtocolError(CLOSE_PROTOCOL_ERROR, "nested fragmented message");
				}
				this.#fragOpcode = opcode;
				this.#fragParts = [payload];
			}
		}
	}

	#append(chunk: Uint8Array): void {
		if (chunk.byteLength === 0) return;
		const unread = this.#len - this.#off;
		if (this.#off > 0 && this.#buf.byteLength - this.#len < chunk.byteLength) this.#compact();
		const needed = this.#len + chunk.byteLength;
		if (needed > this.#buf.byteLength) {
			let cap = Math.max(4096, this.#buf.byteLength);
			while (cap < needed) cap *= 2;
			const next = new Uint8Array(cap);
			next.set(this.#buf.subarray(this.#off, this.#len));
			this.#buf = next;
			this.#off = 0;
			this.#len = unread;
		}
		this.#buf.set(chunk, this.#len);
		this.#len += chunk.byteLength;
	}

	#compact(): void {
		if (this.#off === 0) return;
		if (this.#off >= this.#len) {
			this.#off = 0;
			this.#len = 0;
			return;
		}
		this.#buf.copyWithin(0, this.#off, this.#len);
		this.#len -= this.#off;
		this.#off = 0;
	}
}

function unmask(buffer: Uint8Array, payloadOffset: number, len: number, maskOffset: number): Uint8Array {
	const out = new Uint8Array(len);
	const m0 = buffer[maskOffset]!;
	const m1 = buffer[maskOffset + 1]!;
	const m2 = buffer[maskOffset + 2]!;
	const m3 = buffer[maskOffset + 3]!;
	let i = 0;
	for (; i + 4 <= len; i += 4) {
		out[i] = buffer[payloadOffset + i]! ^ m0;
		out[i + 1] = buffer[payloadOffset + i + 1]! ^ m1;
		out[i + 2] = buffer[payloadOffset + i + 2]! ^ m2;
		out[i + 3] = buffer[payloadOffset + i + 3]! ^ m3;
	}
	if (i < len) out[i] = buffer[payloadOffset + i]! ^ m0;
	if (i + 1 < len) out[i + 1] = buffer[payloadOffset + i + 1]! ^ m1;
	if (i + 2 < len) out[i + 2] = buffer[payloadOffset + i + 2]! ^ m2;
	return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
	let total = 0;
	for (const part of parts) total += part.byteLength;
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.byteLength;
	}
	return out;
}

// ── Relay server ────────────────────────────────────────────────────────────

export interface RelayServerOptions {
	/**
	 * Bind host. Defaults to loopback.
	 *
	 * A share reaches other devices, so the relay is the one server here that
	 * genuinely wants a wide bind — but only when the share asked for one. The
	 * previous default of `0.0.0.0` meant every relay, including a loopback-only
	 * one, accepted from every interface. Pass `"0.0.0.0"` (or confirmLan) to
	 * publish; see `listen-scope.ts` for the accept-time check that comes with it.
	 */
	host?: string;
	/** Open the listener to the local network; loopback otherwise. */
	confirmLan?: boolean;
	/** Port to listen on; 0 picks a free port. */
	port: number;
	maxPeers?: number;
	/** Most simultaneous peers one client address may hold in a room; default 8 (half the seats). 0 disables. */
	maxPeersPerIp?: number;
	/** Most simultaneous TCP connections; default 256. 0 disables. */
	maxConnections?: number;
	/** Most simultaneous WebSocket upgrades from one client address; default 32. 0 disables. */
	maxConnectionsPerIp?: number;
	/** Most un-upgraded sockets (page/assets, half-sent headers) one client address may hold; default 16. 0 disables. */
	maxPendingConnectionsPerIp?: number;
	/** WebSocket upgrades accepted per client address per rolling minute; default 60. 0 disables. */
	connectRatePerMinutePerIp?: number;
	/** Most rooms kept at once (host grace counts as kept); default 64. 0 disables. */
	maxRooms?: number;
	/** Per-connection inbound byte rate, 1 s burst; default 32 MiB/s. 0 disables. */
	maxBytesPerSecond?: number;
	/** Ping cadence; a peer silent for one full interval after a ping is dropped. Default 25 s. 0 disables. */
	heartbeatIntervalMs?: number;
	/** How long a room survives its host so the same roomId can reclaim it; default 30 s. 0 tears down immediately. */
	hostGraceMs?: number;
	/** Extra browser origins accepted on the upgrade, on top of same-origin and the bundled app shells. */
	allowedOrigins?: string[];
	maxFrameBytes?: number;
	/** Serve client-core static files (dist/) on plain HTTP/HTTPS so the same
	 *  port hosts both the mobile-adapted browser client and the WebSocket relay
	 *  (LAN / cpolar / Cloudflare / ngrok / Tailscale Serve). */
	staticDir?: string;
	/** TLS key/cert PEM. When set the server accepts wss:// (and https:// for
	 *  the static UI); the LAN share uses a self-signed certificate so the
	 *  browser page runs in a secure context (WebCrypto). */
	tls?: { key: string; cert: string };
	/** Shared room registry. When several relay instances serve one share
	 *  (LAN: plaintext + TLS), they must share a registry or a peer joining
	 *  one instance never finds the host that registered on the other
	 *  (4004 "no such room"). Defaults to an instance-private map. */
	rooms?: Map<string, Room>;
	onStatus?: (line: string) => void;
}

export interface RelayServerHandle {
	/** Actual listening port (useful when port 0 was requested). */
	port: number;
	/** `ws://host:port` origin clients connect to. */
	origin: string;
	close: () => Promise<void>;
	roomCount: () => number;
}

/**
 * Per-connection bookkeeping: which per-address counters this socket holds, so
 * its close releases exactly what it took. `pending` is handed over to
 * `counted` when the socket becomes an upgrade.
 */
interface ConnectionGate {
	/** Counted as an un-upgraded socket for this address. */
	pending: boolean;
	/** Counted as a live upgraded connection for this address. */
	counted: boolean;
}

interface Peer {
	id: number;
	role: "host" | "peer";
	socket: import("node:net").Socket;
	decoder: FrameDecoder;
	room: Room | null;
	/** Peer joined in plaintext mode (no E2E sealing): frames are raw JSON. */
	plaintext: boolean;
	/** Client address the per-address caps and the peer fairness cap key on. */
	ip: string;
	/**
	 * When the outstanding ping was written, or null when the last ping has
	 * been answered (any inbound byte counts). Only a ping that has been
	 * outstanding for a whole heartbeat interval means the peer is gone.
	 */
	awaitingPongSince: number | null;
	/** Remaining inbound bytes (token bucket, refilled at the configured rate). */
	byteBudget: number;
	byteBudgetAt: number;
}

export interface Room {
	id: string;
	host: Peer | null;
	peers: Map<number, Peer>;
	nextPeerId: number;
	/** Set while the host is gone but the room is retained for reclaim. */
	hostGraceTimer?: ReturnType<typeof setTimeout>;
}

export function startRelayServer(options: RelayServerOptions): Promise<RelayServerHandle> {
	const maxPeers = options.maxPeers ?? DEFAULT_MAX_PEERS;
	const maxPeersPerIp = options.maxPeersPerIp ?? DEFAULT_MAX_PEERS_PER_IP;
	const maxConnections = options.maxConnections ?? DEFAULT_MAX_CONNECTIONS;
	const maxConnectionsPerIp = options.maxConnectionsPerIp ?? DEFAULT_MAX_CONNECTIONS_PER_IP;
	const maxPendingConnectionsPerIp = options.maxPendingConnectionsPerIp ?? DEFAULT_MAX_PENDING_CONNECTIONS_PER_IP;
	const connectRatePerMinutePerIp = options.connectRatePerMinutePerIp ?? DEFAULT_CONNECT_RATE_PER_MINUTE;
	const maxRooms = options.maxRooms ?? DEFAULT_MAX_ROOMS;
	const maxBytesPerSecond = options.maxBytesPerSecond ?? DEFAULT_MAX_BYTES_PER_SECOND;
	const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_MS;
	const hostGraceMs = options.hostGraceMs ?? DEFAULT_HOST_GRACE_MS;
	const allowedOrigins = new Set(options.allowedOrigins ?? []);
	const maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
	const onStatus = options.onStatus;
	const rooms = options.rooms ?? new Map<string, Room>();
	const sockets = new Set<net.Socket>();
	const peers = new Set<Peer>();
	/** Live upgraded connections per client address, for the per-address cap. */
	const connectionsByIp = new Map<string, number>();
	/** Sockets that have not upgraded yet, per client address. */
	const pendingByIp = new Map<string, number>();
	/** Recent upgrade times per client address, for the new-connection rate cap. */
	const connectTimesByIp = new Map<string, number[]>();

	const server = options.tls
		? tls.createServer({ key: options.tls.key, cert: options.tls.cert }, socket => {
				try {
					handleConnection(socket);
				} catch {
					socket.destroy();
				}
			})
		: net.createServer(socket => {
				try {
					handleConnection(socket);
				} catch {
					socket.destroy();
				}
			});

	/**
	 * Raw HTTP/1.1 upgrade parsing. Deliberately not node:http — Bun's http
	 * compatibility layer drops bytes written to an upgraded socket (bun 1.3.14),
	 * while a plain net socket behaves identically on both runtimes.
	 */
	function handleConnection(socket: net.Socket): void {
		sockets.add(socket);
		socket.on("error", () => socket.destroy());
		// Every accepted TCP socket leaves the set, admitted or rejected, so the
		// global cap counts live sockets rather than every socket ever seen.
		socket.on("close", () => sockets.delete(socket));
		const ip = normalizeIp(socket.remoteAddress);
		if (!admitConnection(socket)) return;
		const gate: ConnectionGate = { counted: false, pending: false };
		if (!admitPending(socket, ip)) return;
		gate.pending = true;
		const handshakeTimer = setTimeout(() => socket.destroy(), HANDSHAKE_TIMEOUT_MS);
		handshakeTimer.unref?.();
		socket.setKeepAlive(true, DEFAULT_HEARTBEAT_MS);
		socket.on("close", () => {
			clearTimeout(handshakeTimer);
			if (gate.counted) releaseIpCount(ip);
			if (gate.pending) releasePendingCount(ip);
		});
		let buf = "";
		const onData = (chunk: Buffer): void => {
			buf += chunk.toString("latin1");
			const idx = buf.indexOf("\r\n\r\n");
			if (idx === -1) {
				if (buf.length > MAX_REQUEST_HEADER_BYTES) rejectHttp(socket, 431, "request header too large");
				return;
			}
			socket.off("data", onData);
			clearTimeout(handshakeTimer);
			const tail = buf.slice(idx + 4);
			buf = buf.slice(0, idx);
			if (tail) socket.unshift(Buffer.from(tail, "latin1"));
			handleRequest(socket, buf, ip, gate);
		};
		socket.on("data", onData);
	}

	/**
	 * Global connection gate, applied before the upgrade header is parsed so a
	 * flood is rejected at the cheapest point (503). Per-address limits live on
	 * the upgrade path instead — see {@link admitUpgrade}.
	 */
	function admitConnection(socket: net.Socket): boolean {
		if (maxConnections > 0 && sockets.size > maxConnections) {
			rejectHttp(socket, 503, "relay is at capacity");
			return false;
		}
		return true;
	}

	/**
	 * Per-address bound for sockets that have not upgraded: page/assets and
	 * half-sent headers. Kept separate from the upgrade counters so a UI load
	 * cannot spend the join budget, while still stopping one address from
	 * parking sockets until the global cap refuses everyone.
	 */
	function admitPending(socket: net.Socket, ip: string): boolean {
		const pending = pendingByIp.get(ip) ?? 0;
		if (maxPendingConnectionsPerIp > 0 && pending + 1 > maxPendingConnectionsPerIp) {
			rejectHttp(socket, 429, "too many open connections from this address");
			return false;
		}
		pendingByIp.set(ip, pending + 1);
		return true;
	}

	function releasePendingCount(ip: string): void {
		const pending = pendingByIp.get(ip);
		if (pending === undefined) return;
		if (pending <= 1) pendingByIp.delete(ip);
		else pendingByIp.set(ip, pending - 1);
	}

	/**
	 * Per-address gates for WebSocket upgrades: live upgraded connections and
	 * the new-connection rate (429). Page and asset fetches keep their own
	 * bound (see {@link admitPending}), so one UI load cannot spend the budget
	 * the join handshake needs.
	 */
	function admitUpgrade(socket: net.Socket, ip: string): boolean {
		const live = connectionsByIp.get(ip) ?? 0;
		if (maxConnectionsPerIp > 0 && live + 1 > maxConnectionsPerIp) {
			rejectHttp(socket, 429, "too many connections from this address");
			return false;
		}
		if (connectRatePerMinutePerIp > 0) {
			const now = Date.now();
			// Bounded bookkeeping: a busy relay with many client addresses must not
			// accumulate stale rate windows forever.
			if (connectTimesByIp.size > 1024) {
				for (const [address, times] of connectTimesByIp) {
					if (times.every(at => now - at >= CONNECT_RATE_WINDOW_MS)) connectTimesByIp.delete(address);
				}
			}
			const recent = (connectTimesByIp.get(ip) ?? []).filter(at => now - at < CONNECT_RATE_WINDOW_MS);
			if (recent.length >= connectRatePerMinutePerIp) {
				connectTimesByIp.set(ip, recent);
				rejectHttp(socket, 429, "connection rate limit");
				return false;
			}
			recent.push(now);
			connectTimesByIp.set(ip, recent);
		}
		connectionsByIp.set(ip, live + 1);
		return true;
	}

	function releaseIpCount(ip: string): void {
		const live = connectionsByIp.get(ip);
		if (live === undefined) return;
		if (live <= 1) connectionsByIp.delete(ip);
		else connectionsByIp.set(ip, live - 1);
	}

	const staticRoot = options.staticDir ? path.resolve(options.staticDir) : null;
	const staticRootPrefix = staticRoot ? `${staticRoot}${path.sep}` : null;
	const gzipCache = new Map<string, { mtimeMs: number; size: number; gzip: Buffer }>();
	const STATIC_MIME: Record<string, string> = {
		".html": "text/html; charset=utf-8",
		".js": "text/javascript; charset=utf-8",
		".mjs": "text/javascript; charset=utf-8",
		".css": "text/css; charset=utf-8",
		".json": "application/json; charset=utf-8",
		".webmanifest": "application/manifest+json; charset=utf-8",
		".svg": "image/svg+xml",
		".png": "image/png",
		".jpg": "image/jpeg",
		".jpeg": "image/jpeg",
		".webp": "image/webp",
		".ico": "image/x-icon",
		".woff2": "font/woff2",
		".woff": "font/woff",
		".txt": "text/plain; charset=utf-8",
		".map": "application/json; charset=utf-8",
	};
	const COMPRESSIBLE_EXTS = new Set([".html", ".js", ".mjs", ".css", ".json", ".webmanifest", ".svg", ".txt", ".map"]);

	function serveStatic(socket: net.Socket, method: string, rawTarget: string, headers: Map<string, string>): void {
		if (!staticRoot || !staticRootPrefix) {
			rejectHttp(socket, 426, "websocket upgrade required");
			return;
		}
		let pathname: string;
		try {
			pathname = decodeURIComponent(new URL(rawTarget || "/", "http://localhost").pathname);
		} catch {
			rejectHttp(socket, 400, "bad request");
			return;
		}
		// Never serve relay WebSocket paths as static HTML.
		if (ROOM_PATH_RE.test(pathname)) {
			rejectHttp(socket, 426, "websocket upgrade required");
			return;
		}
		const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
		let resolved = path.resolve(staticRoot, rel);
		if (resolved !== staticRoot && !resolved.startsWith(staticRootPrefix)) {
			rejectHttp(socket, 403, "forbidden");
			return;
		}
		let stat: fs.Stats | null = null;
		try {
			stat = fs.statSync(resolved);
			if (stat.isDirectory()) {
				resolved = path.join(resolved, "index.html");
				stat = fs.statSync(resolved);
			}
		} catch {
			// SPA fallback only for extension-less navigation routes.
			if (!path.extname(rel)) {
				const fallback = path.join(staticRoot, "index.html");
				try {
					stat = fs.statSync(fallback);
					resolved = fallback;
				} catch {
					stat = null;
				}
			}
		}
		if (!stat || !stat.isFile()) {
			rejectHttp(socket, 404, "not found");
			return;
		}

		const ext = path.extname(resolved).toLowerCase();
		const contentType = STATIC_MIME[ext] ?? "application/octet-stream";
		const baseName = path.basename(resolved).toLowerCase();
		const isVolatile = ext === ".html" || baseName === "sw.js" || ext === ".webmanifest";
		const cacheControl = isVolatile ? "no-cache" : "public, max-age=31536000, immutable";
		const acceptEncoding = headers.get("accept-encoding") ?? "";
		const canGzip = COMPRESSIBLE_EXTS.has(ext) && stat.size >= 1024 && /\bgzip\b/i.test(acceptEncoding);
		const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}${canGzip ? "-gzip" : ""}"`;

		if (headers.get("if-none-match") === etag) {
			const res = [
				"HTTP/1.1 304 Not Modified",
				`ETag: ${etag}`,
				`Cache-Control: ${cacheControl}`,
				"Vary: Accept-Encoding",
				"Connection: close",
				"",
				"",
			].join("\r\n");
			socket.write(res);
			socket.end();
			return;
		}

		let body: Buffer;
		if (canGzip) {
			const cached = gzipCache.get(resolved);
			if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
				body = cached.gzip;
			} else {
				const raw = fs.readFileSync(resolved);
				body = zlib.gzipSync(raw, { level: 6 });
				gzipCache.set(resolved, { mtimeMs: stat.mtimeMs, size: stat.size, gzip: body });
			}
		} else {
			body = fs.readFileSync(resolved);
		}

		const responseHeaders = [
			"HTTP/1.1 200 OK",
			`Content-Type: ${contentType}`,
			`Content-Length: ${body.byteLength}`,
			`ETag: ${etag}`,
			`Cache-Control: ${cacheControl}`,
			"Vary: Accept-Encoding",
			"X-Content-Type-Options: nosniff",
			...(canGzip ? ["Content-Encoding: gzip"] : []),
			"Connection: close",
			"",
			"",
		].join("\r\n");
		socket.write(responseHeaders);
		if (method !== "HEAD") socket.write(body);
		socket.end();
	}

	function handleRequest(socket: net.Socket, headerText: string, ip: string, gate: ConnectionGate): void {
		const lines = headerText.split("\r\n");
		const requestLine = lines[0] ?? "";
		const [method, target] = requestLine.split(" ");
		if (method !== "GET" && method !== "HEAD") return rejectHttp(socket, 405, "method not allowed");
		const headers = new Map<string, string>();
		for (const line of lines.slice(1)) {
			const colon = line.indexOf(":");
			if (colon === -1) continue;
			headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
		}
		const upgrade = headers.get("upgrade");
		if (upgrade?.toLowerCase() !== "websocket") {
			return serveStatic(socket, method, target ?? "/", headers);
		}
		const key = headers.get("sec-websocket-key");
		if (!key) return rejectHttp(socket, 400, "missing sec-websocket-key");
		// Browsers attach Origin to the upgrade; non-browser clients (terminal
		// joins, native shells) do not. An Origin this relay did not serve is a
		// cross-site page driving the relay without the user's intent.
		const origin = headers.get("origin");
		if (origin !== undefined && !isAllowedOrigin(origin, headers.get("host"), allowedOrigins)) {
			return rejectHttp(socket, 403, "origin not allowed");
		}
		// Hand the socket from the pending counter to the upgrade counter.
		if (gate.pending) {
			gate.pending = false;
			releasePendingCount(ip);
		}
		if (!admitUpgrade(socket, ip)) return;
		gate.counted = true;

		const url = new URL(target ?? "/", "http://localhost");
		const match = ROOM_PATH_RE.exec(url.pathname);
		if (!match) return rejectHttp(socket, 404, "no such room path");
		const role = url.searchParams.get("role");
		if (role !== "host" && role !== "peer") return rejectHttp(socket, 400, "role must be host or peer");
		// Plaintext mode is a peer-only opt-in for browsers on insecure http
		// (no crypto.subtle); hosts always seal.
		const plaintext = role === "peer" && url.searchParams.get("plaintext") === "1";
		// Tunnel and tailscale-serve front ends connect from loopback; the room
		// fairness cap must see the real peer, not the proxy's address, or one
		// proxy address would own every seat.
		const clientIp = isLoopbackAddress(ip) ? (forwardedClientIp(headers) ?? ip) : ip;

		const roomId = match[1]!;
		let room = rooms.get(roomId) ?? null;
		let reclaim = false;
		// Room gating happens before the 101 so rejections are delivered as one
		// merged write (101 + close frame). Bun's net compatibility layer drops
		// the second of two synchronous writes, so splitting them would lose the
		// fatal close code the CollabSocket client relies on.
		let reject: { code: number; reason: string } | null = null;
		if (role === "host" && !room) {
			if (maxRooms > 0 && rooms.size >= maxRooms) {
				reject = { code: CLOSE_TRY_AGAIN_LATER, reason: "relay is at capacity" };
			} else {
				room = { id: roomId, host: null, peers: new Map(), nextPeerId: 1 };
				rooms.set(roomId, room);
			}
		}
		if (!reject) {
			if (role === "host") {
				// A second host never tears the live room down: a stranger who
				// learns the roomId must not be able to evict the real host and
				// its peers. The only exception is a host socket that has already
				// missed a whole heartbeat interval — the same condition the
				// heartbeat drops sockets on — because waiting for that drop would
				// lock the real host out of its own room.
				const incumbent = room!.host;
				if (incumbent && hasMissedHeartbeat(incumbent, Date.now())) {
					incumbent.room = null;
					peers.delete(incumbent);
					incumbent.socket.destroy();
					room!.host = null;
					reclaim = true;
					onStatus?.(`collab relay: replaced unresponsive host in room ${roomId}`);
				} else if (incumbent) {
					reject = { code: CLOSE_HOST_CONFLICT, reason: "host conflict" };
				} else {
					reclaim = room!.hostGraceTimer !== undefined;
				}
			} else if (!room || (!room.host && room.hostGraceTimer === undefined)) {
				reject = { code: CLOSE_NO_SUCH_ROOM, reason: "no such room" };
			} else if (room.peers.size >= maxPeers) {
				reject = { code: CLOSE_ROOM_FULL, reason: "room is full" };
			} else if (maxPeersPerIp > 0 && peersFromIp(room, clientIp) >= maxPeersPerIp) {
				reject = { code: CLOSE_POLICY_VIOLATION, reason: "too many peers from one address" };
			}
		}
		const accept = acceptKey(key);
		// The Date header is required by RFC 7231 for HTTP/1.1 responses and Bun's
		// WebSocket client rejects a 101 without it (node/undici accept either).
		const handshake = new TextEncoder().encode(
			"HTTP/1.1 101 Switching Protocols\r\n" +
				"Upgrade: websocket\r\n" +
				"Connection: Upgrade\r\n" +
				`Sec-WebSocket-Accept: ${accept}\r\n` +
				`Date: ${new Date().toUTCString()}\r\n\r\n`,
		);
		if (reject) {
			// 101 first (the client's HTTP stack must see a successful upgrade),
			// then the fatal WS close frame in a single write + end; the socket is
			// released shortly after so no client holds a slot on its FIN.
			endSocket(
				socket,
				concatBytes(handshake, encodeFrame(OP_CLOSE, encodeClosePayload(reject.code, reject.reason))),
			);
			return;
		}
		socket.write(handshake);

		const peer: Peer = {
			id: 0,
			role,
			socket,
			decoder: new FrameDecoder(),
			room: null,
			plaintext,
			ip: clientIp,
			awaitingPongSince: null,
			byteBudget: maxBytesPerSecond,
			byteBudgetAt: Date.now(),
		};
		peers.add(peer);

		if (role === "host") {
			const target = room!;
			if (target.hostGraceTimer !== undefined) {
				clearTimeout(target.hostGraceTimer);
				target.hostGraceTimer = undefined;
			}
			target.host = peer;
			peer.room = target;
			peer.id = 0;
			// Peers that joined during the grace window were told nobody, so the
			// reclaiming host learns about them now.
			if (reclaim) {
				for (const waiting of target.peers.values()) {
					sendControl(peer, { t: "peer-joined", peer: waiting.id, plaintext: waiting.plaintext });
				}
				onStatus?.(`collab relay: host reclaimed room ${roomId}`);
			} else {
				onStatus?.(`collab relay: host joined room ${roomId}`);
			}
		} else {
			const target = room!;
			const id = target.nextPeerId++;
			peer.id = id;
			peer.room = target;
			target.peers.set(id, peer);
			sendControl(target.host, { t: "peer-joined", peer: id, plaintext: peer.plaintext });
			onStatus?.(`collab relay: peer ${id} joined room ${roomId}`);
		}

		socket.on("data", (chunk: Buffer) => {
			peer.awaitingPongSince = null;
			if (!spendByteBudget(peer, chunk.byteLength)) {
				void closeWithCode(socket, CLOSE_POLICY_VIOLATION, "byte rate limit exceeded");
				return;
			}
			try {
				for (const frame of peer.decoder.push(chunk)) {
					handleFrame(peer, frame);
				}
			} catch (err) {
				if (err instanceof RelayProtocolError) {
					void closeWithCode(socket, err.closeCode, err.message);
				} else {
					void closeWithCode(socket, CLOSE_PROTOCOL_ERROR, "protocol error");
				}
			}
		});
		socket.on("close", () => {
			peers.delete(peer);
			detachPeer(peer);
		});
		socket.on("error", () => {
			peers.delete(peer);
			detachPeer(peer);
		});
	}

	/** Token-bucket inbound rate: false once the peer spent its 1 s burst. */
	function spendByteBudget(peer: Peer, cost: number): boolean {
		if (maxBytesPerSecond <= 0) return true;
		const now = Date.now();
		peer.byteBudget = Math.min(
			maxBytesPerSecond,
			peer.byteBudget + ((now - peer.byteBudgetAt) / 1000) * maxBytesPerSecond,
		);
		peer.byteBudgetAt = now;
		if (peer.byteBudget < cost) return false;
		peer.byteBudget -= cost;
		return true;
	}

	/**
	 * Liveness signal shared by the heartbeat and the host-reclaim path: a ping
	 * has been outstanding for a whole interval, so the peer is gone. A ping
	 * that is merely in flight (the normal RTT case) is not a miss — otherwise
	 * a healthy host could be evicted during every heartbeat round-trip.
	 */
	function hasMissedHeartbeat(peer: Peer, now: number): boolean {
		return (
			heartbeatIntervalMs > 0 &&
			peer.awaitingPongSince !== null &&
			now - peer.awaitingPongSince >= heartbeatIntervalMs
		);
	}

	function peersFromIp(room: Room, ip: string): number {
		let count = 0;
		for (const peer of room.peers.values()) if (peer.ip === ip) count++;
		return count;
	}

	function handleFrame(peer: Peer, frame: WsFrame): void {
		const room = peer.room;
		if (frame.opcode === OP_TEXT) {
			// Clients never send strings; ignore any (defensive).
			return;
		}
		if (frame.opcode === OP_PING) {
			peer.socket.write(encodeFrame(OP_PONG, frame.payload));
			return;
		}
		if (frame.opcode === OP_PONG) {
			return;
		}
		if (frame.opcode === OP_CLOSE) {
			const code =
				frame.payload.byteLength >= 2
					? new DataView(frame.payload.buffer, frame.payload.byteOffset).getUint16(0, false)
					: 1000;
			// Teardown synchronously: the client's close handshake may not deliver
			// a FIN to this socket (Bun's WebSocket stack releases the connection
			// without one), so the socket 'close' event would never fire detachPeer.
			detachPeer(peer, code === CLOSE_NORMAL);
			// Single end(data): the echo must ride the same call as the FIN, and
			// the socket goes away once it flushed rather than on a peer FIN.
			endSocket(peer.socket, encodeFrame(OP_CLOSE, encodeClosePayload(code, "")));
			return;
		}
		if (frame.opcode !== OP_BINARY || !room) return;
		if (frame.payload.byteLength > maxFrameBytes) {
			void closeWithCode(peer.socket, 1009, "frame too large");
			return;
		}
		const envelope = unpackEnvelope(frame.payload);
		if (!envelope) {
			void closeWithCode(peer.socket, CLOSE_PROTOCOL_ERROR, "truncated envelope");
			return;
		}
		routeEnvelope(room, peer, envelope.payload, envelope.peerId);
	}

	function routeEnvelope(room: Room, sender: Peer, sealed: Uint8Array, target: number): void {
		if (target === 0) {
			// Broadcast to every other peer: host → all peers, peer → host.
			const recipients: Peer[] = [];
			if (sender.role === "host") {
				for (const peer of room.peers.values()) recipients.push(peer);
			} else if (room.host && room.host !== sender) {
				recipients.push(room.host);
			}
			for (const recipient of recipients) {
				const copy = copyEnvelopeWithSender(sealed, sender.id);
				if (recipient.socket.writable) recipient.socket.write(encodeFrame(OP_BINARY, copy));
			}
			return;
		}
		const recipient = room.peers.get(target);
		if (!recipient) return;
		const copy = copyEnvelopeWithSender(sealed, sender.id);
		if (recipient.socket.writable) recipient.socket.write(encodeFrame(OP_BINARY, copy));
	}

	function detachPeer(peer: Peer, hostStopped = false): void {
		const room = peer.room;
		if (!room) return;
		peer.room = null;
		peers.delete(peer);
		if (peer.role === "host") {
			// A socket from a host that already lost the room must not touch it.
			if (room.host !== peer) return;
			room.host = null;
			// Keep the room claimable only when the host vanished without saying
			// goodbye. A normal close means sharing stopped on purpose: the room
			// is destroyed now, so a peer retry gets 4004 instead of waiting out
			// the window for a host that is not coming back.
			const recoverable = hostGraceMs > 0 && !hostStopped;
			for (const peer of room.peers.values()) {
				peer.room = null;
				// `room-closed` is the peers' end-of-session signal, so it must
				// only ride a final teardown. While the room is retained the peer
				// is closed with 4001 alone and rejoins when the host reclaims it.
				if (recoverable) {
					closeWithCode(peer.socket, CLOSE_ROOM_CLOSED, "host disconnected");
				} else {
					sendControlAndClose(peer, { t: "room-closed" }, CLOSE_ROOM_CLOSED, "room closed");
				}
			}
			room.peers.clear();
			onStatus?.(`collab relay: host left room ${room.id}`);
			// Peers retry 4001 and land back in the same room while the grace runs.
			if (recoverable) {
				room.hostGraceTimer = setTimeout(() => destroyRoom(room), hostGraceMs);
				room.hostGraceTimer.unref?.();
				onStatus?.(`collab relay: room ${room.id} retained for ${hostGraceMs}ms`);
			} else {
				destroyRoom(room);
			}
		} else {
			room.peers.delete(peer.id);
			if (room.host) sendControl(room.host, { t: "peer-left", peer: peer.id });
			onStatus?.(`collab relay: peer ${peer.id} left room ${room.id}`);
		}
	}

	function destroyRoom(room: Room): void {
		if (room.hostGraceTimer !== undefined) {
			clearTimeout(room.hostGraceTimer);
			room.hostGraceTimer = undefined;
		}
		rooms.delete(room.id);
		for (const peer of room.peers.values()) {
			peer.room = null;
			sendControlAndClose(peer, { t: "room-closed" }, CLOSE_ROOM_CLOSED, "room closed");
		}
		room.peers.clear();
		room.host = null;
	}

	const heartbeatTimer =
		heartbeatIntervalMs > 0
			? setInterval(() => {
					const now = Date.now();
					for (const peer of peers) {
						// A ping unanswered for a whole interval means the connection
						// is half-open: the client is gone and only a TCP retransmit
						// would ever notice.
						if (hasMissedHeartbeat(peer, now)) {
							peer.socket.destroy();
							continue;
						}
						// A ping still in flight has the rest of its interval to be
						// answered; pinging again would only reset the clock.
						if (peer.awaitingPongSince !== null) continue;
						peer.awaitingPongSince = now;
						if (peer.socket.writable && !peer.socket.destroyed) {
							peer.socket.write(encodeFrame(OP_PING, new Uint8Array(0)));
						}
					}
				}, heartbeatIntervalMs)
			: undefined;
	heartbeatTimer?.unref?.();

	const { promise, resolve, reject } = Promise.withResolvers<RelayServerHandle>();
	const srv = server as unknown as tls.Server;
	// Bind policy + the accept-time private-network check, both from one place.
	// Attached to `srv`, so it covers the plaintext listener and its TLS twin
	// identically — see the note in `listen-scope.ts` about `tls.Server`.
	const host = listenHostFor(srv, {
		confirmLan: options.confirmLan === true || options.host === "0.0.0.0",
		// Reported through the caller's own status channel rather than a logger
		// this module does not import: the relay already narrates its lifecycle
		// that way (room joins, host drops), so a refusal belongs in the same
		// stream as the rest of its diagnostics.
		onRejected: reason => options.onStatus?.(`relay refused a connection: ${reason}`),
	});
	srv.once("error", reject);
	srv.listen({ port: options.port, host }, () => {
		srv.off("error", reject);
		const port = (srv.address() as AddressInfo).port;
		resolve({
			port,
			origin: `${options.tls ? "wss" : "ws"}://${host}:${port}`,
			roomCount: () => rooms.size,
			close: async () => {
				if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer);
				for (const room of rooms.values()) {
					if (room.hostGraceTimer !== undefined) {
						clearTimeout(room.hostGraceTimer);
						room.hostGraceTimer = undefined;
					}
					if (room.host) room.host.socket.end();
					for (const peer of room.peers.values()) {
						peer.room = null;
						sendControlAndClose(peer, { t: "room-closed" }, CLOSE_GOING_AWAY, "sharing stopped");
					}
					room.peers.clear();
					room.host = null;
				}
				rooms.clear();
				peers.clear();
				connectionsByIp.clear();
				pendingByIp.clear();
				connectTimesByIp.clear();
				// Destroy any stragglers so server.close() always settles even if
				// a peer never finished its close handshake.
				for (const s of sockets) if (!s.destroyed) s.destroy();
				const { promise: closed, resolve: resolveClosed } = Promise.withResolvers<void>();
				server.close(() => resolveClosed());
				await closed;
			},
		});
	});
	return promise;
}

/** `::ffff:127.0.0.1` and `127.0.0.1` are the same client behind a dual-stack bind. */
function normalizeIp(address: string | undefined): string {
	if (!address) return "unknown";
	return address.startsWith("::ffff:") ? address.slice("::ffff:".length) : address;
}

/** The immediate peer is a local proxy (tunnel agent, tailscale serve). */
function isLoopbackAddress(ip: string): boolean {
	return ip === "127.0.0.1" || ip === "::1" || ip === "localhost";
}

const IP_LITERAL_RE = /^[0-9A-Fa-f:.]{3,45}$/;

/**
 * The peer address a local proxy reports. Read only for loopback peers: on a
 * LAN bind the socket address is authoritative, so a remote client cannot pick
 * its own fairness bucket by sending a header.
 */
function forwardedClientIp(headers: Map<string, string>): string | null {
	const candidate = (headers.get("cf-connecting-ip") ?? headers.get("x-forwarded-for")?.split(",")[0])?.trim();
	return candidate && IP_LITERAL_RE.test(candidate) ? candidate : null;
}

/**
 * Browser upgrade gate: the relay's own pages (same origin as the request's
 * Host), the bundled mobile shells that load their UI locally, and explicitly
 * configured origins. Clients that send no Origin at all (terminal joins,
 * native WebSocket stacks) are not browser pages and pass.
 */
function isAllowedOrigin(origin: string, requestHost: string | undefined, extra: Set<string>): boolean {
	if (extra.has(origin)) return true;
	let url: URL;
	try {
		url = new URL(origin);
	} catch {
		return false;
	}
	if (APP_LOCAL_ORIGINS.has(`${url.protocol}//${url.host}`)) return true;
	if (!requestHost) return false;
	return stripDefaultPort(url.host) === stripDefaultPort(requestHost);
}

/** The Host header carries no scheme, so both sides drop their default port. */
function stripDefaultPort(host: string): string {
	return host.toLowerCase().replace(/:(80|443)$/, "");
}

function copyEnvelopeWithSender(sealed: Uint8Array, senderId: number): Uint8Array {
	const copy = new Uint8Array(4 + sealed.byteLength);
	copy.set(sealed, 4);
	rewriteEnvelopePeer(copy, senderId);
	return copy;
}

function sendControl(peer: Peer | null, msg: RelayControlMessage): void {
	if (!peer?.socket.writable) return;
	peer.socket.write(encodeFrame(OP_TEXT, new TextEncoder().encode(JSON.stringify(msg))));
}

/**
 * One merged write of the control message + fatal close frame. Bun's net
 * compatibility layer drops the second of two synchronous writes, so control
 * + close must share a single write when fired from the same tick (host drop,
 * server shutdown).
 */
function sendControlAndClose(peer: Peer, msg: RelayControlMessage, code: number, reason: string): void {
	if (!peer.socket.writable) return;
	const payload = concatBytes(
		encodeFrame(OP_TEXT, new TextEncoder().encode(JSON.stringify(msg))),
		encodeFrame(OP_CLOSE, encodeClosePayload(code, reason)),
	);
	endSocket(peer.socket, payload);
}

function closeWithCode(socket: import("node:net").Socket, code: number, reason: string): Promise<void> {
	const { promise, resolve } = Promise.withResolvers<void>();
	if (socket.destroyed) {
		resolve();
		return promise;
	}
	// Single end(data): the close frame must ride the same call as the FIN
	// (Bun drops the second of two synchronous writes, and its WebSocket
	// client waits for the close echo before releasing the connection).
	endSocket(socket, encodeFrame(OP_CLOSE, encodeClosePayload(code, reason)));
	resolve();
	return promise;
}

function rejectHttp(socket: import("node:net").Socket, status: number, message: string): void {
	const body = `${status} ${message}`;
	const response =
		`HTTP/1.1 ${status} ${message}\r\n` +
		"content-type: text/plain\r\n" +
		`content-length: ${Buffer.byteLength(body)}\r\n` +
		`Date: ${new Date().toUTCString()}\r\n` +
		"connection: close\r\n\r\n" +
		body;
	endSocket(socket, response);
}

/**
 * Finish a terminal response and release the socket shortly afterwards. Every
 * response path uses this: a client is free to ignore the response and never
 * close, and the relay must not keep a connection (and a per-address slot) for
 * it.
 *
 * The timer is a *hang* guard, not a transfer deadline. A fixed 100 ms was
 * both: the peer bundle is a 9 MB script, and on a phone's Wi-Fi that takes
 * far longer than 100 ms to leave the socket's buffer, so the guard fired
 * mid-write, the client saw fewer bytes than `content-length` promised, and
 * the page reported `ERR_CONTENT_LENGTH_MISMATCH` with nothing rendered. The
 * idle window below extends while the socket is still flushing, so a slow
 * link finishes and a vanished client is still released.
 */
const END_IDLE_MS = 10_000;

function endSocket(socket: import("node:net").Socket, payload: Uint8Array | string): void {
	let idle: ReturnType<typeof setTimeout> | undefined;
	const arm = (): void => {
		if (idle) clearTimeout(idle);
		idle = setTimeout(() => socket.destroy(), END_IDLE_MS);
		idle.unref?.();
	};
	// `drain` fires whenever the buffer empties, so a slow but live transfer
	// keeps re-arming; `finish` means the payload is out and the peer may take
	// its time to FIN.
	socket.on("drain", arm);
	socket.on("finish", () => {
		if (idle) clearTimeout(idle);
		// Once everything is written, closing is safe; keep the short linger so
		// a peer that never reads its side does not pin the connection.
		const linger = setTimeout(() => socket.destroy(), END_LINGER_MS);
		linger.unref?.();
	});
	socket.on("error", () => {
		if (idle) clearTimeout(idle);
		socket.destroy();
	});
	arm();
	socket.end(payload);
}

function acceptKey(key: string): string {
	return createHash("sha1")
		.update(key + WS_GUID)
		.digest("base64");
}
