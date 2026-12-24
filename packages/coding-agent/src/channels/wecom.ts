import { randomBytes } from "node:crypto";
import { logger } from "@musepi/pi-utils";
import WsWebSocket from "ws";
import { chunkText } from "./chunk";
import type {
	ChannelAdapter,
	ChannelCapabilities,
	ChannelHost,
	ChannelInboundSink,
	ChannelSendPayload,
	ChannelStatus,
	ChannelStreamOptions,
	ChannelStreamSession,
} from "./types";

interface WecomFrame {
	cmd?: string;
	headers?: { req_id?: string };
	errcode?: number;
	errmsg?: string;
	body?: {
		msgid?: string;
		chatid?: string;
		chattype?: string;
		from?: { userid?: string };
		msgtype?: string;
		text?: { content?: string };
		voice?: { content?: string };
	};
}

export interface WecomSocketLike {
	readonly readyState: number;
	send(data: string): void;
	close(code?: number, reason?: string): void;
	terminate?(): void;
	on?(event: string, listener: (...args: unknown[]) => void): void;
	onopen?: ((...args: unknown[]) => void) | null;
	onmessage?: ((event: { data: unknown }) => void) | null;
	onerror?: ((...args: unknown[]) => void) | null;
	onclose?: ((...args: unknown[]) => void) | null;
}

export interface WecomChannelOptions {
	createSocket?: (url: string) => WecomSocketLike;
	pingMs?: number;
	passiveReplyTtlMs?: number;
	passiveReplyMarginMs?: number;
	now?: () => number;
}

interface PassiveReqEntry {
	reqId: string;
	receivedAt: number;
	expiresAt: number;
}

/** WeCom 智能机器人 over the official WebSocket long connection
 *  (`wss://openws.work.weixin.qq.com`). Uses `ws` unconditionally because the
 *  gateway matches `Connection`/`Upgrade` headers case-sensitively and `ws`
 *  exposes `terminate()` to clear blackholed sockets. Tracks ping receipts and
 *  expires passive callback `req_id`s back to active `aibot_send_msg`. */
const WECOM_CAPABILITIES: ChannelCapabilities = {
	mode: "chat",
	streaming: "native-card",
	interactiveActions: "text-fallback",
	messageMutation: { edit: false, recall: false },
	threads: false,
	inbound: { images: false, files: false, voice: true },
	outbound: { markdown: true, images: false, files: false },
};

const WECOM_STREAM_THROTTLE_MS = 400;

export class WecomChannel implements ChannelAdapter {
	readonly kind = "wecom" as const;
	readonly capabilities: ChannelCapabilities = WECOM_CAPABILITIES;
	static readonly WS_URL = "wss://openws.work.weixin.qq.com";
	static readonly TEXT_CHUNK = 2000;
	static readonly PING_MS = 30_000;
	static readonly HEARTBEAT_MISS_LIMIT = 2;
	static readonly PASSIVE_REPLY_TTL_MS = 5 * 60_000;
	static readonly PASSIVE_REPLY_MARGIN_MS = 30_000;
	static readonly MAX_REPLY_REQS = 1000;
	readonly #createSocket: (url: string) => WecomSocketLike;
	readonly #pingMs: number;
	readonly #passiveReplyTtlMs: number;
	readonly #passiveReplyMarginMs: number;
	readonly #now: () => number;
	#botId = "";
	#secret = "";
	#state: ChannelStatus["state"] = "off";
	#detail: string | undefined;
	#socket: WecomSocketLike | null = null;
	#socketGen = 0;
	#pingTimer: ReturnType<typeof setInterval> | null = null;
	#pendingPings = new Set<string>();
	#stopped = false;
	#reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	#onMessage: ChannelInboundSink | null = null;
	#seen = new Set<string>();
	#replyReq = new Map<string, PassiveReqEntry>();
	#chatIds = new Map<string, string>();

	constructor(options?: WecomChannelOptions) {
		this.#createSocket = options?.createSocket ?? (url => new WsWebSocket(url) as unknown as WecomSocketLike);
		this.#pingMs = options?.pingMs ?? WecomChannel.PING_MS;
		this.#passiveReplyTtlMs = options?.passiveReplyTtlMs ?? WecomChannel.PASSIVE_REPLY_TTL_MS;
		this.#passiveReplyMarginMs = options?.passiveReplyMarginMs ?? WecomChannel.PASSIVE_REPLY_MARGIN_MS;
		this.#now = options?.now ?? (() => Date.now());
	}

	async configure(config: Record<string, unknown>): Promise<void> {
		this.#botId = typeof config.botId === "string" ? config.botId : "";
		this.#secret = typeof config.secret === "string" ? config.secret : "";
	}

	async start(): Promise<void> {
		if (!this.#botId || !this.#secret) {
			this.#state = "error";
			this.#detail = "missing botId/secret — configure the channel first";
			throw new Error(this.#detail);
		}
		this.#stopped = false;
		this.#state = "connecting";
		this.#detail = "connecting…";
		await this.#connect();
	}

	#connect(): Promise<void> {
		return new Promise((resolve, reject) => {
			const gen = ++this.#socketGen;
			this.#stopPing();
			this.#replyReq.clear();
			const ws = this.#createSocket(WecomChannel.WS_URL);
			this.#socket = ws;
			let handshake = false;
			let settled = false;
			const reqId = randomBytes(8).toString("hex");
			const settleResolve = () => {
				if (settled) return;
				settled = true;
				resolve();
			};
			const settleReject = (err: Error) => {
				if (settled) return;
				settled = true;
				reject(err);
			};
			const onOpen = () => {
				if (this.#socketGen !== gen || this.#socket !== ws) return;
				ws.send(
					JSON.stringify({
						cmd: "aibot_subscribe",
						headers: { req_id: reqId },
						body: { bot_id: this.#botId, secret: this.#secret },
					}),
				);
			};
			const onMessage = (rawData: unknown) => {
				if (this.#socketGen !== gen || this.#socket !== ws) return;
				let frame: WecomFrame;
				try {
					frame = JSON.parse(String(rawData)) as WecomFrame;
				} catch {
					return;
				}
				const frameReqId = frame.headers?.req_id;
				if (!handshake && frameReqId === reqId) {
					if (frame.errcode && frame.errcode !== 0) {
						settleReject(new Error(`wecom subscribe failed: ${frame.errmsg ?? frame.errcode}`));
						ws.close();
						return;
					}
					handshake = true;
					this.#state = "connected";
					this.#detail = "connected";
					this.#startPing(gen, ws);
					settleResolve();
					return;
				}
				if (frameReqId && this.#pendingPings.has(frameReqId)) {
					this.#pendingPings.clear();
					return;
				}
				if (frame.cmd === "aibot_msg_callback") void this.#handleMessage(frame).catch(() => {});
			};
			const onError = () => {
				if (this.#socketGen !== gen || this.#socket !== ws) return;
				if (!handshake) settleReject(new Error("wecom websocket connection failed"));
			};
			const onClose = () => {
				if (this.#socketGen !== gen) return;
				this.#stopPing();
				this.#replyReq.clear();
				if (this.#socket === ws) this.#socket = null;
				if (!handshake) settleReject(new Error("wecom websocket closed before subscribe"));
				if (!this.#stopped) this.#scheduleReconnect();
			};
			if (typeof ws.on === "function") {
				ws.on("open", onOpen);
				ws.on("message", data => onMessage(data));
				ws.on("error", onError);
				ws.on("close", onClose);
			} else {
				ws.onopen = onOpen;
				ws.onmessage = event => onMessage(event.data);
				ws.onerror = onError;
				ws.onclose = onClose;
			}
		});
	}

	#terminateSocket(ws: WecomSocketLike): void {
		try {
			if (typeof ws.terminate === "function") ws.terminate();
			else ws.close();
		} catch {
			// Best-effort teardown for an already-closed socket.
		}
	}

	#startPing(gen: number, ws: WecomSocketLike): void {
		this.#stopPing();
		const timer = setInterval(() => {
			if (this.#stopped || this.#socketGen !== gen || this.#socket !== ws) {
				clearInterval(timer);
				return;
			}
			if (ws.readyState !== 1 || this.#pendingPings.size >= WecomChannel.HEARTBEAT_MISS_LIMIT) {
				logger.warn("wecom heartbeat lost, terminating socket and reconnecting", {
					unansweredPings: this.#pendingPings.size,
					readyState: ws.readyState,
				});
				this.#stopPing();
				this.#replyReq.clear();
				this.#socket = null;
				this.#terminateSocket(ws);
				if (!this.#stopped) this.#scheduleReconnect();
				return;
			}
			const pingId = randomBytes(6).toString("hex");
			this.#pendingPings.add(pingId);
			this.#send({ cmd: "ping", headers: { req_id: pingId } });
		}, this.#pingMs);
		timer.unref?.();
		this.#pingTimer = timer;
	}

	#stopPing(): void {
		if (this.#pingTimer) {
			clearInterval(this.#pingTimer);
			this.#pingTimer = null;
		}
		this.#pendingPings.clear();
	}

	#scheduleReconnect(): void {
		if (this.#stopped || this.#reconnectTimer) return;
		this.#state = "connecting";
		this.#detail = "reconnecting…";
		this.#reconnectTimer = setTimeout(() => {
			this.#reconnectTimer = null;
			void this.#connect().catch(err => {
				logger.warn("wecom reconnect failed", { error: err instanceof Error ? err.message : String(err) });
				this.#scheduleReconnect();
			});
		}, 2000);
		this.#reconnectTimer.unref?.();
	}

	#rememberPassiveReqId(key: string, reqId: string): void {
		const trimmed = reqId.trim();
		if (!trimmed) return;
		const receivedAt = this.#now();
		const expiresAt = receivedAt + this.#passiveReplyTtlMs - this.#passiveReplyMarginMs;
		if (expiresAt <= receivedAt) return;
		this.#replyReq.delete(key);
		this.#replyReq.set(key, { reqId: trimmed, receivedAt, expiresAt });
		while (this.#replyReq.size > WecomChannel.MAX_REPLY_REQS) {
			const oldest = this.#replyReq.keys().next().value;
			if (oldest === undefined) break;
			this.#replyReq.delete(oldest);
		}
	}

	#activePassiveReqId(to: string): string | undefined {
		const entry = this.#replyReq.get(to);
		if (!entry) return undefined;
		const now = this.#now();
		if (now < entry.receivedAt || now >= entry.expiresAt) {
			this.#replyReq.delete(to);
			return undefined;
		}
		return entry.reqId;
	}

	async #handleMessage(frame: WecomFrame): Promise<void> {
		const body = frame.body;
		if (!body) return;
		if (body.msgid) {
			if (this.#seen.has(body.msgid)) return;
			this.#seen.add(body.msgid);
			if (this.#seen.size > 500) this.#seen.delete(this.#seen.values().next().value ?? "");
		}
		const from = body.chattype === "group" && body.chatid ? body.chatid : (body.from?.userid ?? "");
		if (!from) return;
		if (frame.headers?.req_id) this.#rememberPassiveReqId(from, frame.headers.req_id);
		this.#chatIds.set(from, body.chatid ?? from);
		const text =
			body.msgtype === "voice"
				? (body.voice?.content ?? "")
				: (body.text?.content ?? (body.msgtype ? `[${body.msgtype}]` : ""));
		if (!text.trim()) return;
		const chatType = body.chattype === "group" ? "group" : "dm";
		await this.#onMessage?.(this.kind, from, text, undefined, {
			messageId: body.msgid,
			...(body.from?.userid ? { senderId: body.from.userid } : {}),
			chatType,
			mentioned: true,
		});
	}

	async openStream(opts: ChannelStreamOptions): Promise<ChannelStreamSession | null> {
		if (this.#state !== "connected") return null;
		const reqId = this.#activePassiveReqId(opts.to);
		if (!reqId) return null;
		const streamId = randomBytes(6).toString("hex");
		let lastSentAt = 0;
		let sentAny = false;
		return {
			update: async (fullText: string) => {
				const now = Date.now();
				if (sentAny && now - lastSentAt < WECOM_STREAM_THROTTLE_MS) return;
				lastSentAt = now;
				sentAny = true;
				this.#send({
					cmd: "aibot_respond_msg",
					headers: { req_id: reqId },
					body: {
						msgtype: "stream",
						stream: { id: streamId, finish: false, content: fullText.slice(0, WecomChannel.TEXT_CHUNK) },
					},
				});
			},
			finish: async (finalText: string) => {
				const activeReqId = this.#activePassiveReqId(opts.to);
				if (!activeReqId) return false;
				this.#send({
					cmd: "aibot_respond_msg",
					headers: { req_id: activeReqId },
					body: {
						msgtype: "stream",
						stream: { id: streamId, finish: true, content: finalText.slice(0, WecomChannel.TEXT_CHUNK) },
					},
				});
				return true;
			},
			abort: async (reasonText?: string) => {
				if (!sentAny) return;
				const activeReqId = this.#activePassiveReqId(opts.to);
				if (!activeReqId) return;
				this.#send({
					cmd: "aibot_respond_msg",
					headers: { req_id: activeReqId },
					body: {
						msgtype: "stream",
						stream: { id: streamId, finish: true, content: (reasonText ?? "").slice(0, WecomChannel.TEXT_CHUNK) },
					},
				});
			},
		};
	}

	async send(payload: ChannelSendPayload): Promise<void> {
		if (this.#state !== "connected") throw new Error("wecom channel not connected");
		const to = payload.to;
		if (!to) throw new Error("wecom send needs a target chat id");
		const reqId = this.#activePassiveReqId(to);
		for (const chunk of chunkText(payload.text, WecomChannel.TEXT_CHUNK)) {
			if (reqId) {
				this.#send({
					cmd: "aibot_respond_msg",
					headers: { req_id: reqId },
					body: { msgtype: "markdown", markdown: { content: chunk } },
				});
			} else {
				this.#send({
					cmd: "aibot_send_msg",
					headers: { req_id: randomBytes(8).toString("hex") },
					body: {
						chatid: this.#chatIds.get(to) ?? to,
						msgtype: "markdown",
						markdown: { content: chunk },
					},
				});
			}
		}
	}

	#send(frame: unknown): void {
		if (this.#socket?.readyState === 1) this.#socket.send(JSON.stringify(frame));
	}

	async stop(): Promise<void> {
		this.#stopped = true;
		this.#socketGen += 1;
		this.#stopPing();
		this.#replyReq.clear();
		if (this.#reconnectTimer) {
			clearTimeout(this.#reconnectTimer);
			this.#reconnectTimer = null;
		}
		const ws = this.#socket;
		this.#socket = null;
		if (ws) {
			if (ws.readyState === 1) ws.close();
			else this.#terminateSocket(ws);
		}
		this.#state = "off";
		this.#detail = undefined;
	}

	status(): ChannelStatus {
		return {
			kind: this.kind,
			state: this.#state,
			detail: this.#detail,
			capabilities: this.capabilities,
			config: {
				botId: this.#botId,
				secret: this.#secret ? `••••${this.#secret.slice(-4)}` : "",
			},
		};
	}

	attach(host: ChannelHost): void {
		this.#onMessage = (kind, from, text, images, meta) => host.handleIncoming(kind, from, text, images, meta);
	}
}
