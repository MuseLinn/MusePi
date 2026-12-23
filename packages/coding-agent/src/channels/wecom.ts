import { randomBytes } from "node:crypto";
import { logger } from "@musepi/pi-utils";
import { chunkText } from "./chunk";
import type { ChannelAdapter, ChannelHost, ChannelInboundSink, ChannelSendPayload, ChannelStatus } from "./types";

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

/** WeCom 智能机器人 over the official WebSocket long connection
 *  (`wss://openws.work.weixin.qq.com`). No public callback URL and no
 *  payload encryption. Inbound `msgid`s are remembered so a redelivery
 *  cannot start a second turn. */
export class WecomChannel implements ChannelAdapter {
	readonly kind = "wecom" as const;
	static readonly WS_URL = "wss://openws.work.weixin.qq.com";
	static readonly TEXT_CHUNK = 2000;
	static readonly PING_MS = 30_000;
	#botId = "";
	#secret = "";
	#state: ChannelStatus["state"] = "off";
	#detail: string | undefined;
	#socket: WebSocket | null = null;
	#pingTimer: ReturnType<typeof setInterval> | null = null;
	#stopped = false;
	#reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	#onMessage: ChannelInboundSink | null = null;
	#seen = new Set<string>();
	#replyReq = new Map<string, string>();
	#chatIds = new Map<string, string>();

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
			const ws = new WebSocket(WecomChannel.WS_URL);
			this.#socket = ws;
			let handshake = false;
			const reqId = randomBytes(8).toString("hex");
			ws.onopen = () => {
				ws.send(
					JSON.stringify({
						cmd: "aibot_subscribe",
						headers: { req_id: reqId },
						body: { bot_id: this.#botId, secret: this.#secret },
					}),
				);
			};
			ws.onmessage = event => {
				let frame: WecomFrame;
				try {
					frame = JSON.parse(String(event.data)) as WecomFrame;
				} catch {
					return;
				}
				if (!handshake && frame.headers?.req_id === reqId) {
					if (frame.errcode && frame.errcode !== 0) {
						reject(new Error(`wecom subscribe failed: ${frame.errmsg ?? frame.errcode}`));
						ws.close();
						return;
					}
					handshake = true;
					this.#state = "connected";
					this.#detail = "connected";
					this.#startPing();
					resolve();
					return;
				}
				if (frame.cmd === "aibot_msg_callback") void this.#handleMessage(frame).catch(() => {});
			};
			ws.onerror = () => {
				if (!handshake) reject(new Error("wecom websocket connection failed"));
			};
			ws.onclose = () => {
				this.#stopPing();
				this.#socket = null;
				if (!this.#stopped) this.#scheduleReconnect();
			};
		});
	}

	#startPing(): void {
		this.#stopPing();
		this.#pingTimer = setInterval(() => {
			this.#send({ cmd: "ping", headers: { req_id: randomBytes(6).toString("hex") } });
		}, WecomChannel.PING_MS);
		this.#pingTimer.unref?.();
	}

	#stopPing(): void {
		if (this.#pingTimer) {
			clearInterval(this.#pingTimer);
			this.#pingTimer = null;
		}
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
		if (frame.headers?.req_id) this.#replyReq.set(from, frame.headers.req_id);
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

	async send(payload: ChannelSendPayload): Promise<void> {
		if (this.#state !== "connected") throw new Error("wecom channel not connected");
		const to = payload.to;
		if (!to) throw new Error("wecom send needs a target chat id");
		const reqId = this.#replyReq.get(to);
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
		this.#stopPing();
		if (this.#reconnectTimer) {
			clearTimeout(this.#reconnectTimer);
			this.#reconnectTimer = null;
		}
		this.#socket?.close();
		this.#socket = null;
		this.#state = "off";
		this.#detail = undefined;
	}

	status(): ChannelStatus {
		return {
			kind: this.kind,
			state: this.#state,
			detail: this.#detail,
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
