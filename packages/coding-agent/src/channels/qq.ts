import { logger } from "@musepi/pi-utils";
import { chunkText } from "./chunk";
import { MAX_INCOMING_FILE_BYTES } from "./inbox";
import type {
	ChannelAdapter,
	ChannelCapabilities,
	ChannelHost,
	ChannelInboundSink,
	ChannelIncomingFile,
	ChannelSendPayload,
	ChannelStatus,
} from "./types";

interface QqAttachment {
	url?: string;
	content_type?: string;
	filename?: string;
}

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
		attachments?: QqAttachment[];
	};
}

const QQ_CAPABILITIES: ChannelCapabilities = {
	mode: "chat",
	streaming: "none",
	interactiveActions: "text-fallback",
	messageMutation: { edit: false, recall: false },
	threads: false,
	inbound: { images: true, files: true, voice: true },
	outbound: { markdown: false, images: false, files: false },
};

/** Official QQ Bot API v2 gateway. Identify uses `QQBot {access_token}` and
 *  `GROUP_AND_C2C_EVENT`. Replies are passive (`msg_id`) so they stay inside
 *  the platform's reply window. */
export class QqChannel implements ChannelAdapter {
	readonly kind = "qq" as const;
	readonly capabilities: ChannelCapabilities = QQ_CAPABILITIES;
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
		const images: { data: string; mimeType: string }[] = [];
		const files: ChannelIncomingFile[] = [];
		const notes: string[] = [];
		for (const att of data.attachments ?? []) {
			if (!att.url) continue;
			const mime = att.content_type ?? "";
			const isImage = mime.startsWith("image/");
			const isAudio = mime.startsWith("audio/");
			try {
				const res = await fetch(att.url);
				if (!res.ok) {
					if (!isImage) notes.push(`📎 ${att.filename ?? "file"}`);
					continue;
				}
				const bytes = Buffer.from(await res.arrayBuffer());
				if (bytes.length === 0 || bytes.length > MAX_INCOMING_FILE_BYTES) {
					notes.push(`📎 ${att.filename ?? "file"}`);
					continue;
				}
				if (isImage) {
					images.push({ data: bytes.toString("base64"), mimeType: mime });
				} else {
					files.push({
						name: att.filename ?? (isAudio ? "voice.silk" : "file"),
						data: bytes,
						kind: isAudio ? "audio" : "file",
						...(mime ? { mimeType: mime } : {}),
					});
				}
			} catch {
				if (!isImage) notes.push(`📎 ${att.filename ?? "file"}`);
			}
		}
		const text = [data.content?.trim() ?? "", ...notes].filter(Boolean).join("\n");
		if (!from || (!text && images.length === 0 && files.length === 0)) return;
		if (data.id) this.#replyMsg.set(from, { msgId: data.id, group });
		await this.#onMessage?.(this.kind, from, text, images.length > 0 ? images : undefined, {
			messageId: data.id,
			...(data.author?.member_openid || data.author?.user_openid
				? { senderId: data.author.member_openid ?? data.author.user_openid }
				: {}),
			...(data.author?.username ? { senderName: data.author.username } : {}),
			chatType: group ? "group" : "dm",
			mentioned: true,
			...(files.length > 0 ? { files } : {}),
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
			capabilities: this.capabilities,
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
