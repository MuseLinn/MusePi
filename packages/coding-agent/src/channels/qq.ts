import { logger } from "@musepi/pi-utils";
import { chunkText } from "./chunk";
import type { ChannelAdapter, ChannelHost, ChannelInboundSink, ChannelSendPayload, ChannelStatus } from "./types";

interface QqPayload {
	op?: number;
	t?: string;
	s?: number | null;
	d?: {
		heartbeat_interval?: number;
		id?: string;
		content?: string;
		author?: { user_openid?: string; member_openid?: string; username?: string };
		group_openid?: string;
	};
}

/** Official QQ Bot API v2 gateway. Identify uses `QQBot {access_token}` and
 *  `GROUP_AND_C2C_EVENT`. Replies are passive (`msg_id`) so they stay inside
 *  the platform's reply window. */
export class QqChannel implements ChannelAdapter {
	readonly kind = "qq" as const;
	static readonly TOKEN_URL = "https://api.bot.qq.com/app/getAppAccessToken";
	static readonly API = "https://api.sgroup.qq.com";
	static readonly GATEWAY_FALLBACK = "wss://api.bot.qq.com/websocket/";
	static readonly INTENTS = 1 << 25;
	static readonly TEXT_CHUNK = 1500;
	#appId = "";
	#clientSecret = "";
	#token = "";
	#tokenExpiresAt = 0;
	#state: ChannelStatus["state"] = "off";
	#detail: string | undefined;
	#socket: WebSocket | null = null;
	#heartbeatTimer: ReturnType<typeof setInterval> | null = null;
	#lastSeq: number | null = null;
	#sessionId = "";
	#stopped = false;
	#reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	#onMessage: ChannelInboundSink | null = null;
	#replyMsg = new Map<string, { msgId: string; group: boolean }>();
	#msgSeq = new Map<string, number>();

	async configure(config: Record<string, unknown>): Promise<void> {
		this.#appId = typeof config.appId === "string" ? config.appId : "";
		this.#clientSecret =
			typeof config.clientSecret === "string"
				? config.clientSecret
				: typeof config.token === "string"
					? config.token
					: "";
	}

	async start(): Promise<void> {
		if (!this.#appId || !this.#clientSecret) {
			this.#state = "error";
			this.#detail = "missing appId/clientSecret — configure the channel first";
			throw new Error(this.#detail);
		}
		this.#stopped = false;
		this.#state = "connecting";
		this.#detail = "connecting…";
		await this.#refreshToken();
		await this.#connect();
	}

	async #refreshToken(): Promise<void> {
		if (this.#token && Date.now() < this.#tokenExpiresAt - 60_000) return;
		const res = await fetch(QqChannel.TOKEN_URL, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ appId: this.#appId, clientSecret: this.#clientSecret }),
		});
		const data = (await res.json()) as { access_token?: string; expires_in?: number | string; code?: number };
		if (!data.access_token) throw new Error(`qq token failed: ${data.code ?? res.status}`);
		this.#token = data.access_token;
		this.#tokenExpiresAt = Date.now() + Number(data.expires_in ?? 7200) * 1000;
	}

	async #gatewayUrl(): Promise<string> {
		try {
			const res = await fetch(`${QqChannel.API}/gateway`, {
				headers: { Authorization: `QQBot ${this.#token}` },
			});
			const data = (await res.json()) as { url?: string };
			if (data.url) return data.url;
		} catch {
			// Fall through to the documented default gateway.
		}
		return QqChannel.GATEWAY_FALLBACK;
	}

	async #connect(): Promise<void> {
		const url = await this.#gatewayUrl();
		await new Promise<void>((resolve, reject) => {
			const ws = new WebSocket(url);
			this.#socket = ws;
			let handshake = false;
			ws.onmessage = event => {
				let msg: QqPayload;
				try {
					msg = JSON.parse(String(event.data)) as QqPayload;
				} catch {
					return;
				}
				if (typeof msg.s === "number") this.#lastSeq = msg.s;
				if (msg.op === 10) {
					this.#startHeartbeat(msg.d?.heartbeat_interval ?? 45_000);
					if (this.#sessionId) this.#resume();
					else this.#identify();
					return;
				}
				if (msg.op === 0 && msg.t === "READY") {
					this.#sessionId = (msg.d as { session_id?: string } | undefined)?.session_id ?? this.#sessionId;
					handshake = true;
					this.#state = "connected";
					this.#detail = "connected";
					resolve();
					return;
				}
				if (msg.op === 0 && (msg.t === "C2C_MESSAGE_CREATE" || msg.t === "GROUP_AT_MESSAGE_CREATE")) {
					void this.#handleMessage(msg.t, msg.d).catch(() => {});
				}
				if (msg.op === 7) ws.close();
				if (msg.op === 9) {
					this.#sessionId = "";
					ws.close();
				}
			};
			ws.onerror = () => {
				if (!handshake) reject(new Error("qq gateway connection failed"));
			};
			ws.onclose = () => {
				this.#stopHeartbeat();
				this.#socket = null;
				if (!this.#stopped) this.#scheduleReconnect();
			};
		});
	}

	#identify(): void {
		this.#sendOp(2, {
			token: `QQBot ${this.#token}`,
			intents: QqChannel.INTENTS,
			shard: [0, 1],
			properties: { $os: "linux", $browser: "musepi", $device: "musepi" },
		});
	}

	#resume(): void {
		this.#sendOp(6, { token: `QQBot ${this.#token}`, session_id: this.#sessionId, seq: this.#lastSeq });
	}

	#startHeartbeat(interval: number): void {
		this.#stopHeartbeat();
		this.#heartbeatTimer = setInterval(() => this.#sendOp(1, this.#lastSeq), interval);
		this.#heartbeatTimer.unref?.();
	}

	#stopHeartbeat(): void {
		if (this.#heartbeatTimer) {
			clearInterval(this.#heartbeatTimer);
			this.#heartbeatTimer = null;
		}
	}

	#scheduleReconnect(): void {
		if (this.#stopped || this.#reconnectTimer) return;
		this.#state = "connecting";
		this.#detail = "reconnecting…";
		this.#reconnectTimer = setTimeout(() => {
			this.#reconnectTimer = null;
			void this.#refreshToken()
				.then(() => this.#connect())
				.catch(err => {
					logger.warn("qq reconnect failed", { error: err instanceof Error ? err.message : String(err) });
					this.#scheduleReconnect();
				});
		}, 2000);
		this.#reconnectTimer.unref?.();
	}

	#sendOp(op: number, d: unknown): void {
		if (this.#socket?.readyState === 1) this.#socket.send(JSON.stringify({ op, d }));
	}

	async #handleMessage(type: string, data: QqPayload["d"]): Promise<void> {
		if (!data) return;
		const group = type === "GROUP_AT_MESSAGE_CREATE";
		const from = group ? (data.group_openid ?? "") : (data.author?.user_openid ?? "");
		const text = data.content?.trim() ?? "";
		if (!from || !text) return;
		if (data.id) this.#replyMsg.set(from, { msgId: data.id, group });
		await this.#onMessage?.(this.kind, from, text, undefined, {
			messageId: data.id,
			...(data.author?.member_openid || data.author?.user_openid
				? { senderId: data.author.member_openid ?? data.author.user_openid }
				: {}),
			...(data.author?.username ? { senderName: data.author.username } : {}),
			chatType: group ? "group" : "dm",
			mentioned: true,
		});
	}

	async send(payload: ChannelSendPayload): Promise<void> {
		if (this.#state !== "connected") throw new Error("qq channel not connected");
		const to = payload.to;
		if (!to) throw new Error("qq send needs a target openid");
		await this.#refreshToken();
		const reply = this.#replyMsg.get(to);
		const path =
			reply?.group || payload.threadId === "group" ? `/v2/groups/${to}/messages` : `/v2/users/${to}/messages`;
		for (const chunk of chunkText(payload.text, QqChannel.TEXT_CHUNK)) {
			const seq = (this.#msgSeq.get(to) ?? 0) + 1;
			this.#msgSeq.set(to, seq);
			const res = await fetch(`${QqChannel.API}${path}`, {
				method: "POST",
				headers: { Authorization: `QQBot ${this.#token}`, "Content-Type": "application/json" },
				body: JSON.stringify({
					content: chunk,
					msg_type: 0,
					...(reply?.msgId || payload.replyTo ? { msg_id: payload.replyTo ?? reply?.msgId, msg_seq: seq } : {}),
				}),
			});
			if (!res.ok) throw new Error(`qq send failed: HTTP ${res.status}`);
		}
	}

	async stop(): Promise<void> {
		this.#stopped = true;
		this.#stopHeartbeat();
		if (this.#reconnectTimer) {
			clearTimeout(this.#reconnectTimer);
			this.#reconnectTimer = null;
		}
		this.#socket?.close();
		this.#socket = null;
		this.#sessionId = "";
		this.#state = "off";
		this.#detail = undefined;
	}

	status(): ChannelStatus {
		return {
			kind: this.kind,
			state: this.#state,
			detail: this.#detail,
			config: {
				appId: this.#appId,
				clientSecret: this.#clientSecret ? `••••${this.#clientSecret.slice(-4)}` : "",
			},
		};
	}

	attach(host: ChannelHost): void {
		this.#onMessage = (kind, from, text, images, meta) => host.handleIncoming(kind, from, text, images, meta);
	}
}
