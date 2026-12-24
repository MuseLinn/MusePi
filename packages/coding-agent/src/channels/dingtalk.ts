import { logger } from "@musepi/pi-utils";
import { chunkText } from "./chunk";
import type {
	ChannelAdapter,
	ChannelCapabilities,
	ChannelHost,
	ChannelInboundSink,
	ChannelSendPayload,
	ChannelStatus,
} from "./types";

interface DingTalkPush {
	specVersion?: string;
	type?: string;
	headers?: { topic?: string; messageId?: string; contentType?: string };
	data?: string;
}

interface DingTalkRobotMessage {
	conversationId?: string;
	conversationType?: string;
	msgId?: string;
	msgtype?: string;
	senderStaffId?: string;
	senderNick?: string;
	sessionWebhook?: string;
	text?: { content?: string };
	content?: {
		recognition?: string;
		richText?: { text?: string }[];
	};
}

const DINGTALK_CAPABILITIES: ChannelCapabilities = {
	mode: "chat",
	streaming: "none",
	interactiveActions: "text-fallback",
	messageMutation: { edit: false, recall: false },
	threads: false,
	inbound: { images: false, files: false, voice: true },
	outbound: { markdown: true, images: false, files: false },
};

function looksLikeMarkdown(text: string): boolean {
	return /\*\*|`|^#{1,6}\s|^[-*]\s|\[[^\]]+\]\(https?:\/\//m.test(text);
}

/** DingTalk robot over Stream Mode. Opens a gateway ticket, holds the
 *  WebSocket, and ACKs `/v1.0/im/bot/messages/get` so the platform does
 *  not redeliver after 60s. Replies go to the inbound `sessionWebhook`. */
export class DingtalkChannel implements ChannelAdapter {
	readonly kind = "dingtalk" as const;
	readonly capabilities: ChannelCapabilities = DINGTALK_CAPABILITIES;
	static readonly OPEN_URL = "https://api.dingtalk.com/v1.0/gateway/connections/open";
	static readonly TOPIC = "/v1.0/im/bot/messages/get";
	static readonly TEXT_CHUNK = 2000;
	#clientId = "";
	#clientSecret = "";
	#state: ChannelStatus["state"] = "off";
	#detail: string | undefined;
	#socket: WebSocket | null = null;
	#stopped = false;
	#reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	#onMessage: ChannelInboundSink | null = null;
	#webhooks = new Map<string, string>();
	#seen = new Set<string>();

	async configure(config: Record<string, unknown>): Promise<void> {
		this.#clientId =
			typeof config.clientId === "string" ? config.clientId : typeof config.appKey === "string" ? config.appKey : "";
		this.#clientSecret =
			typeof config.clientSecret === "string"
				? config.clientSecret
				: typeof config.appSecret === "string"
					? config.appSecret
					: "";
	}

	async start(): Promise<void> {
		if (!this.#clientId || !this.#clientSecret) {
			this.#state = "error";
			this.#detail = "missing clientId/clientSecret — configure the channel first";
			throw new Error(this.#detail);
		}
		this.#stopped = false;
		this.#state = "connecting";
		this.#detail = "connecting…";
		await this.#connect();
	}

	async #connect(): Promise<void> {
		const res = await fetch(DingtalkChannel.OPEN_URL, {
			method: "POST",
			headers: { "Content-Type": "application/json", Accept: "application/json" },
			body: JSON.stringify({
				clientId: this.#clientId,
				clientSecret: this.#clientSecret,
				subscriptions: [{ type: "CALLBACK", topic: DingtalkChannel.TOPIC }],
				ua: "musepi-dingtalk-stream/1.0.0",
			}),
		});
		if (!res.ok) throw new Error(`dingtalk connections.open failed: HTTP ${res.status}`);
		const data = (await res.json()) as { endpoint?: string; ticket?: string };
		if (!data.endpoint || !data.ticket) throw new Error("dingtalk connections.open missing endpoint/ticket");
		const url = `${data.endpoint.replace(/\/$/, "")}/connect?ticket=${encodeURIComponent(data.ticket)}`;
		await new Promise<void>((resolve, reject) => {
			const ws = new WebSocket(url);
			this.#socket = ws;
			let settled = false;
			ws.onopen = () => {
				this.#state = "connected";
				this.#detail = "connected";
				if (!settled) {
					settled = true;
					resolve();
				}
			};
			ws.onmessage = event => {
				void this.#handlePush(String(event.data)).catch(() => {});
			};
			ws.onerror = () => {
				if (!settled) {
					settled = true;
					reject(new Error("dingtalk stream connection failed"));
				}
			};
			ws.onclose = () => {
				this.#socket = null;
				if (!this.#stopped) this.#scheduleReconnect();
			};
		});
	}

	#scheduleReconnect(): void {
		if (this.#stopped || this.#reconnectTimer) return;
		this.#state = "connecting";
		this.#detail = "reconnecting…";
		this.#reconnectTimer = setTimeout(() => {
			this.#reconnectTimer = null;
			void this.#connect().catch(err => {
				logger.warn("dingtalk reconnect failed", { error: err instanceof Error ? err.message : String(err) });
				this.#scheduleReconnect();
			});
		}, 2000);
		this.#reconnectTimer.unref?.();
	}

	async #handlePush(raw: string): Promise<void> {
		let push: DingTalkPush;
		try {
			push = JSON.parse(raw) as DingTalkPush;
		} catch {
			return;
		}
		const messageId = push.headers?.messageId;
		if (messageId) this.#ack(messageId);
		if (push.type !== "CALLBACK" || push.headers?.topic !== DingtalkChannel.TOPIC) return;
		if (messageId) {
			if (this.#seen.has(messageId)) return;
			this.#seen.add(messageId);
		}
		let body: DingTalkRobotMessage;
		try {
			body = JSON.parse(push.data ?? "{}") as DingTalkRobotMessage;
		} catch {
			return;
		}
		const from = body.conversationId ?? body.senderStaffId ?? "";
		let text = "";
		if (body.msgtype === "audio" && body.content?.recognition?.trim()) {
			text = body.content.recognition.trim();
		} else if (body.msgtype === "richText" && Array.isArray(body.content?.richText)) {
			text = body.content.richText
				.map(part => (typeof part.text === "string" ? part.text : ""))
				.join("")
				.trim();
		} else {
			text = body.text?.content?.trim() ?? body.content?.recognition?.trim() ?? "";
		}
		if (!from || !text) return;
		if (body.sessionWebhook) this.#webhooks.set(from, body.sessionWebhook);
		const chatType = body.conversationType === "2" ? "group" : "dm";
		await this.#onMessage?.(this.kind, from, text, undefined, {
			messageId: body.msgId ?? messageId,
			...(body.senderStaffId ? { senderId: body.senderStaffId } : {}),
			...(body.senderNick ? { senderName: body.senderNick } : {}),
			chatType,
			mentioned: true,
		});
	}

	#ack(messageId: string): void {
		if (this.#socket?.readyState !== 1) return;
		this.#socket.send(
			JSON.stringify({
				code: 200,
				message: "OK",
				headers: { messageId, contentType: "application/json" },
				data: JSON.stringify({ status: "SUCCESS", message: "OK" }),
			}),
		);
	}

	async send(payload: ChannelSendPayload): Promise<void> {
		if (this.#state !== "connected") throw new Error("dingtalk channel not connected");
		const to = payload.to;
		if (!to) throw new Error("dingtalk send needs a target conversation id");
		const webhook = this.#webhooks.get(to);
		if (!webhook) throw new Error("dingtalk send has no session webhook for this conversation");
		const useMarkdown = Boolean(payload.markdown?.trim()) || looksLikeMarkdown(payload.text);
		const bodyText = payload.markdown?.trim() || payload.text;
		for (const chunk of chunkText(bodyText, DingtalkChannel.TEXT_CHUNK)) {
			const firstLine =
				chunk
					.split("\n")[0]
					?.replace(/^#+\s*/, "")
					.slice(0, 64) || "MusePi";
			const res = await fetch(webhook, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(
					useMarkdown
						? { msgtype: "markdown", markdown: { title: firstLine, text: chunk } }
						: { msgtype: "text", text: { content: chunk } },
				),
			});
			if (!res.ok) throw new Error(`dingtalk session webhook failed: HTTP ${res.status}`);
		}
	}

	async stop(): Promise<void> {
		this.#stopped = true;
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
			capabilities: this.capabilities,
			config: {
				clientId: this.#clientId,
				clientSecret: this.#clientSecret ? `••••${this.#clientSecret.slice(-4)}` : "",
			},
		};
	}

	attach(host: ChannelHost): void {
		this.#onMessage = (kind, from, text, images, meta) => host.handleIncoming(kind, from, text, images, meta);
	}
}
