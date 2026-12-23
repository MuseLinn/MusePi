import { createLarkChannel, type LarkChannel, LoggerLevel } from "@larksuiteoapi/node-sdk";
import { logger } from "@musepi/pi-utils";
import type { ChannelAdapter, ChannelHost, ChannelInboundSink, ChannelSendPayload, ChannelStatus } from "./types";

/** Subset of the official Channel SDK that FeishuChannel drives. Tests inject
 *  a fake so connect/send never touch Feishu. */
export interface FeishuChannelClient {
	connect(): Promise<void>;
	disconnect(): Promise<void>;
	on(name: "message", handler: (msg: FeishuNormalizedMessage) => unknown): unknown;
	on(name: "reconnecting" | "reconnected", handler: () => unknown): unknown;
	on(name: "error", handler: (err: unknown) => unknown): unknown;
	send(
		to: string,
		input: { markdown: string } | { image: { source: Buffer } } | { file: { source: Buffer; fileName: string } },
		opts?: { replyTo?: string; replyInThread?: boolean },
	): Promise<{ messageId: string }>;
	stream(
		to: string,
		input: { markdown: (controller: { append(chunk: string): Promise<void> }) => Promise<void> },
		opts?: { replyTo?: string; replyInThread?: boolean },
	): Promise<{ messageId: string }>;
	downloadResource(fileKey: string, type: "image" | "file"): Promise<Buffer>;
	addReaction?(messageId: string, emojiType: string): Promise<string>;
	removeReaction?(messageId: string, reactionId: string): Promise<void>;
}

export interface FeishuNormalizedMessage {
	messageId: string;
	chatId: string;
	chatType?: "p2p" | "group";
	senderId: string;
	senderName?: string;
	senderType?: string;
	mentionAll?: boolean;
	mentionedBot?: boolean;
	content: string;
	rawContentType: string;
	resources: { type: string; fileKey: string; fileName?: string }[];
	threadId?: string;
	createTime: number;
}

export type FeishuChannelFactory = (opts: { appId: string; appSecret: string; domain: string }) => FeishuChannelClient;

function defaultFactory(opts: { appId: string; appSecret: string; domain: string }): FeishuChannelClient {
	const channel: LarkChannel = createLarkChannel({
		appId: opts.appId,
		appSecret: opts.appSecret,
		domain: opts.domain,
		transport: "websocket",
		loggerLevel: LoggerLevel.warn,
		source: "musepi",
		// Keep the previous receive surface: DMs stay open and group messages
		// are not dropped for a missing @mention. Pairing/allowlists are a
		// separate policy change.
		policy: { requireMention: false, dmMode: "open" },
		handshakeTimeoutMs: 15_000,
	});
	return channel as unknown as FeishuChannelClient;
}

/** Feishu / Lark bot channel on the official Channel SDK (`createLarkChannel`).
 *  WebSocket long-connection receive stays the zero-public-IP path; outbound
 *  replies use markdown cards, thread replies, and `stream()` for the final
 *  agent answer. One adapter covers feishu (open.feishu.cn) and Lark
 *  (open.larksuite.com). */
export class FeishuChannel implements ChannelAdapter {
	readonly kind: "feishu" | "lark";
	#config: { appId: string; appSecret: string; domain: string } = {
		appId: "",
		appSecret: "",
		domain: "https://open.feishu.cn",
	};
	#state: ChannelStatus["state"] = "off";
	#detail: string | undefined;
	#channel: FeishuChannelClient | null = null;
	#onMessage: ChannelInboundSink | null = null;
	#factory: FeishuChannelFactory;
	/** Last incoming message id per chat — replies quote it (thread reply). */
	#lastMessageIds = new Map<string, string>();
	#lastThreadIds = new Map<string, string>();
	#lastChatTypes = new Map<string, "p2p" | "group">();
	#typingReactions = new Map<string, { messageId: string; reactionId: string }>();

	constructor(kind: "feishu" | "lark" = "feishu", factory: FeishuChannelFactory = defaultFactory) {
		this.kind = kind;
		this.#factory = factory;
	}

	static readonly DOMAINS: Record<"feishu" | "lark", string> = {
		feishu: "https://open.feishu.cn",
		lark: "https://open.larksuite.com",
	};

	async configure(config: Record<string, unknown>): Promise<void> {
		this.#config = {
			appId: typeof config.appId === "string" ? config.appId : "",
			appSecret: typeof config.appSecret === "string" ? config.appSecret : "",
			domain: typeof config.domain === "string" && config.domain ? config.domain : FeishuChannel.DOMAINS[this.kind],
		};
	}

	async start(): Promise<void> {
		if (!this.#config.appId || !this.#config.appSecret) {
			this.#state = "error";
			this.#detail = "missing appId/appSecret — configure the channel first";
			throw new Error(this.#detail);
		}
		this.#state = "connecting";
		this.#detail = "connecting…";
		try {
			const channel = this.#factory({
				appId: this.#config.appId,
				appSecret: this.#config.appSecret,
				domain: this.#config.domain,
			});
			channel.on("message", msg => {
				void this.#handleMessage(msg).catch(() => {});
			});
			channel.on("reconnecting", () => {
				if (this.#state === "off") return;
				this.#state = "connecting";
				this.#detail = "reconnecting…";
			});
			channel.on("reconnected", () => {
				if (this.#state === "off") return;
				this.#state = "connected";
				this.#detail = "connected";
			});
			channel.on("error", err => {
				const message = err instanceof Error ? err.message : String(err);
				logger.warn(`${this.kind} channel error`, { error: message });
				if (this.#state === "off") return;
				this.#state = "error";
				this.#detail = message;
			});
			await channel.connect();
			this.#channel = channel;
			this.#state = "connected";
			this.#detail = "connected";
		} catch (err) {
			this.#state = "error";
			this.#detail = err instanceof Error ? err.message : String(err);
			throw err;
		}
	}

	async #handleMessage(msg: FeishuNormalizedMessage): Promise<void> {
		const chatId = msg.chatId || "unknown";
		const chatType = msg.chatType === "group" ? "group" : "p2p";
		this.#lastChatTypes.set(chatId, chatType);
		if (msg.messageId) this.#lastMessageIds.set(chatId, msg.messageId);
		if (msg.threadId) this.#lastThreadIds.set(chatId, msg.threadId);
		else this.#lastThreadIds.delete(chatId);
		const images: { data: string; mimeType: string }[] = [];
		const notes: string[] = [];
		for (const resource of msg.resources ?? []) {
			if (resource.type === "image" && this.#channel) {
				try {
					const bytes = await this.#channel.downloadResource(resource.fileKey, "image");
					if (bytes.length > 0 && bytes.length <= 20 * 1024 * 1024) {
						images.push({ data: bytes.toString("base64"), mimeType: "image/png" });
					}
				} catch (err) {
					logger.warn(`${this.kind} image download failed`, {
						error: err instanceof Error ? err.message : String(err),
					});
				}
			} else if (resource.type === "file") {
				notes.push(`📎 ${resource.fileName ?? "file"}`);
			}
		}
		const text = notes.length > 0 ? [msg.content, ...notes].filter(Boolean).join("\n") : msg.content;
		if (!text.trim() && images.length === 0) return;
		const replyChatType = msg.chatType === "group" ? "group" : "dm";
		await this.#onMessage?.(this.kind, chatId, text, images.length > 0 ? images : undefined, {
			messageId: msg.messageId,
			...(msg.senderId ? { senderId: msg.senderId } : {}),
			...(msg.senderName ? { senderName: msg.senderName } : {}),
			...(msg.senderType === "app" ? { fromSelf: true } : {}),
			...(msg.threadId ? { threadId: msg.threadId } : {}),
			...(Number.isFinite(msg.createTime) ? { at: msg.createTime } : {}),
			chatType: replyChatType,
			mentioned: replyChatType === "dm" ? true : msg.mentionedBot === true || msg.mentionAll === true,
		});
	}
	async stop(): Promise<void> {
		this.#typingReactions.clear();
		this.#lastChatTypes.clear();
		this.#lastMessageIds.clear();
		this.#lastThreadIds.clear();
		await this.#channel?.disconnect().catch(() => {});
		this.#channel = null;
		this.#state = "off";
		this.#detail = undefined;
	}

	async startTyping(to: string): Promise<void> {
		if (this.#state !== "connected" || !this.#channel?.addReaction) return;
		if (this.#typingReactions.has(to)) return;
		const messageId = this.#lastMessageIds.get(to);
		if (!messageId) return;
		try {
			const reactionId = await this.#channel.addReaction(messageId, "OnIt");
			if (reactionId) this.#typingReactions.set(to, { messageId, reactionId });
		} catch {
			// Best-effort processing indicator; never block the turn.
		}
	}

	async stopTyping(to: string): Promise<void> {
		const active = this.#typingReactions.get(to);
		if (!active) return;
		this.#typingReactions.delete(to);
		if (!this.#channel?.removeReaction) return;
		await this.#channel.removeReaction(active.messageId, active.reactionId).catch(() => {});
	}

	status(): ChannelStatus {
		return {
			kind: this.kind,
			state: this.#state,
			detail: this.#detail,
			config: {
				appId: this.#config.appId,
				appSecret: this.#config.appSecret ? `••••${this.#config.appSecret.slice(-4)}` : "",
				domain: this.#config.domain,
			},
		};
	}

	async send(payload: ChannelSendPayload): Promise<void> {
		if (this.#state !== "connected" || !this.#channel) throw new Error(`${this.kind} channel not connected`);
		const to = payload.to;
		if (!to) throw new Error(`${this.kind} send needs a target chat id`);
		const replyTo = payload.replyTo ?? this.#lastMessageIds.get(to);
		const threadId = payload.threadId ?? this.#lastThreadIds.get(to);
		const chatType = this.#lastChatTypes.get(to) ?? "p2p";
		// DM replies should appear directly in the 1-on-1 chat stream (no forced
		// collapsed thread box). Only reply inside a thread when the user actually
		// spoke inside one; groups without a thread quote-reply without collapsing.
		const opts: { replyTo?: string; replyInThread?: boolean } = threadId
			? { ...(replyTo ? { replyTo } : {}), replyInThread: true }
			: chatType === "group" && replyTo
				? { replyTo }
				: {};
		if (payload.images && payload.images.length > 0) {
			await this.#channel.send(to, { image: { source: Buffer.from(payload.images[0].data, "base64") } }, opts);
			if (payload.text.trim()) await this.#sendMarkdown(to, payload.text, opts);
			this.#lastMessageIds.delete(to);
			this.#lastThreadIds.delete(to);
			return;
		}
		if (payload.files && payload.files.length > 0) {
			await this.#channel.send(
				to,
				{ file: { source: Buffer.from(payload.files[0].data, "base64"), fileName: payload.files[0].name } },
				opts,
			);
			if (payload.text.trim()) await this.#sendMarkdown(to, payload.text, opts);
			this.#lastMessageIds.delete(to);
			this.#lastThreadIds.delete(to);
			return;
		}
		await this.#sendMarkdown(to, payload.text, opts);
		this.#lastMessageIds.delete(to);
		this.#lastThreadIds.delete(to);
	}

	async #sendMarkdown(to: string, text: string, opts: { replyTo?: string; replyInThread?: boolean }): Promise<void> {
		const channel = this.#channel;
		if (!channel) return;
		try {
			await channel.stream(
				to,
				{
					markdown: async controller => {
						await controller.append(text);
					},
				},
				opts,
			);
		} catch (err) {
			logger.warn(`${this.kind} stream failed, falling back to markdown send`, {
				error: err instanceof Error ? err.message : String(err),
			});
			await channel.send(to, { markdown: text }, opts);
		}
	}

	attach(host: ChannelHost): void {
		this.#onMessage = (kind, from, text, images, meta) => host.handleIncoming(kind, from, text, images, meta);
	}

	log(message: string): void {
		logger.info(message);
	}
}

/** Inbound user images are message resources; `/im/v1/images/:key` only
 *  serves files this bot uploaded. */
export function feishuInboundImageUrl(domain: string, messageId: string, imageKey: string): string {
	return `${domain}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/resources/${encodeURIComponent(imageKey)}?type=image`;
}
