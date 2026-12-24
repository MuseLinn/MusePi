import { createLarkChannel, type LarkChannel, LoggerLevel } from "@larksuiteoapi/node-sdk";
import { logger } from "@musepi/pi-utils";
import { MAX_INCOMING_FILE_BYTES } from "./inbox";
import type {
	ChannelActionCallback,
	ChannelActionPrompt,
	ChannelAdapter,
	ChannelCapabilities,
	ChannelHost,
	ChannelInboundSink,
	ChannelIncomingFile,
	ChannelPlatformEvent,
	ChannelSendPayload,
	ChannelSentMessage,
	ChannelStatus,
	ChannelStreamOptions,
	ChannelStreamSession,
} from "./types";

/** Subset of the official Channel SDK that FeishuChannel drives. Tests inject
 *  a fake so connect/send never touch Feishu. Optional members keep legacy
 *  fakes valid while enabling full SDK capabilities in production. */
export interface FeishuChannelClient {
	connect(): Promise<void>;
	disconnect(): Promise<void>;
	on(name: "message", handler: (msg: FeishuNormalizedMessage) => unknown): unknown;
	on(name: "reconnecting" | "reconnected", handler: () => unknown): unknown;
	on(name: "error", handler: (err: unknown) => unknown): unknown;
	on(name: "cardAction", handler: (evt: FeishuCardActionEvent) => unknown): unknown;
	on(name: "reaction", handler: (evt: FeishuReactionEvent) => unknown): unknown;
	on(name: "botAdded", handler: (evt: FeishuBotAddedEvent) => unknown): unknown;
	on(name: "comment", handler: (evt: FeishuCommentEvent) => unknown): unknown;
	send(
		to: string,
		input:
			| { markdown: string }
			| { card: object }
			| { image: { source: Buffer } }
			| { file: { source: Buffer; fileName: string } },
		opts?: { replyTo?: string; replyInThread?: boolean },
	): Promise<{ messageId: string }>;
	stream(
		to: string,
		input: { markdown: (controller: { append(chunk: string): Promise<void> }) => Promise<void> },
		opts?: { replyTo?: string; replyInThread?: boolean },
	): Promise<{ messageId: string }>;
	updateCard?(messageId: string, card: object): Promise<void>;
	editMessage?(messageId: string, text: string): Promise<void>;
	recallMessage?(messageId: string): Promise<void>;
	downloadResource(fileKey: string, type: "image" | "file"): Promise<Buffer>;
	addReaction?(messageId: string, emojiType: string): Promise<string>;
	removeReaction?(messageId: string, reactionId: string): Promise<void>;
	getChatMode?(chatId: string): Promise<"p2p" | "group" | "topic">;
}

export interface FeishuCardActionEvent {
	messageId: string;
	chatId: string;
	operator: { openId: string; userId?: string; name?: string };
	action: { value: unknown; tag: string; name?: string; option?: string };
}

export interface FeishuReactionEvent {
	messageId: string;
	operator: { openId: string; userId?: string };
	emojiType: string;
	action: "added" | "removed";
	actionTime?: number;
}

export interface FeishuBotAddedEvent {
	chatId: string;
	operator: { openId: string; userId?: string };
	botName?: string;
	external?: boolean;
}

export interface FeishuCommentEvent {
	fileToken: string;
	fileType: string;
	commentId: string;
	replyId?: string;
	operator: { openId: string; userId?: string; unionId?: string };
	mentionedBot: boolean;
	timestamp: number;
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
	resources: { type: string; fileKey: string; fileName?: string; mimeType?: string; duration?: number }[];
	threadId?: string;
	createTime: number;
}

export type FeishuChannelFactory = (opts: { appId: string; appSecret: string; domain: string }) => FeishuChannelClient;

const FEISHU_CAPABILITIES: ChannelCapabilities = {
	mode: "chat",
	streaming: "native-card",
	interactiveActions: "buttons",
	messageMutation: { edit: true, recall: true },
	threads: true,
	inbound: { images: true, files: true, voice: true, reactions: true, comments: true },
	outbound: { markdown: true, images: true, files: true },
};

const MAX_CHAT_MODE_CACHE = 500;

function buildActionCard(prompt: ChannelActionPrompt): object {
	const actions = prompt.options.map(option => ({
		tag: "button",
		text: { tag: "plain_text", content: option.label },
		type: option.style === "primary" ? "primary" : option.style === "danger" ? "danger" : "default",
		value: { musepiActionId: prompt.actionId, optionId: option.id },
	}));
	const elements: object[] = [];
	if (prompt.body?.trim()) {
		elements.push({ tag: "markdown", content: prompt.body.trim() });
	}
	elements.push({ tag: "action", actions });
	return {
		config: { wide_screen_mode: true },
		header: {
			title: { tag: "plain_text", content: prompt.title },
			template: "blue",
		},
		elements,
	};
}

function buildResolvedCard(statusText: string, title?: string): object {
	return {
		config: { wide_screen_mode: true },
		...(title
			? {
					header: {
						title: { tag: "plain_text", content: title },
						template: "grey",
					},
				}
			: {}),
		elements: [{ tag: "markdown", content: statusText }],
	};
}

function defaultFactory(opts: { appId: string; appSecret: string; domain: string }): FeishuChannelClient {
	const channel: LarkChannel = createLarkChannel({
		appId: opts.appId,
		appSecret: opts.appSecret,
		domain: opts.domain,
		transport: "websocket",
		loggerLevel: LoggerLevel.warn,
		source: "musepi",
		// Keep the previous receive surface: DMs stay open and group messages
		// are not dropped for a missing @mention. Pairing/allowlists are enforced
		// in ChannelAccess.
		policy: { requireMention: false, dmMode: "open" },
		handshakeTimeoutMs: 15_000,
	});
	return channel as unknown as FeishuChannelClient;
}

/** Feishu / Lark bot channel on the official Channel SDK (`createLarkChannel`).
 *  WebSocket long-connection receive stays the zero-public-IP path; outbound
 *  replies use live streaming markdown cards (`openStream`), interactive button
 *  cards (`cardAction`), topic-group detection (`getChatMode`), edit/recall,
 *  inbound file/audio downloads, and comment/reaction/botAdded events. */
export class FeishuChannel implements ChannelAdapter {
	readonly kind: "feishu" | "lark";
	readonly capabilities: ChannelCapabilities = FEISHU_CAPABILITIES;
	#config: { appId: string; appSecret: string; domain: string } = {
		appId: "",
		appSecret: "",
		domain: "https://open.feishu.cn",
	};
	#state: ChannelStatus["state"] = "off";
	#detail: string | undefined;
	#channel: FeishuChannelClient | null = null;
	#onMessage: ChannelInboundSink | null = null;
	#onActionCallback: ((callback: ChannelActionCallback) => Promise<{ ackText?: string } | void>) | null = null;
	#onPlatformEvent: ((event: ChannelPlatformEvent) => Promise<void>) | null = null;
	#factory: FeishuChannelFactory;
	/** Last incoming message id per chat — replies quote it (thread reply). */
	#lastMessageIds = new Map<string, string>();
	#lastThreadIds = new Map<string, string>();
	#lastChatTypes = new Map<string, "p2p" | "group">();
	#chatModes = new Map<string, "p2p" | "group" | "topic">();
	#cardTitles = new Map<string, string>();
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
			channel.on("cardAction", evt => {
				void this.#handleCardAction(evt).catch(() => {});
			});
			channel.on("reaction", evt => {
				void this.#onPlatformEvent?.({
					kind: this.kind,
					type: "reaction",
					messageId: evt.messageId,
					senderId: evt.operator.openId || evt.operator.userId,
					emoji: evt.emojiType,
					action: evt.action,
				}).catch(() => {});
			});
			channel.on("botAdded", evt => {
				void this.#onPlatformEvent?.({
					kind: this.kind,
					type: "bot_added",
					chatId: evt.chatId,
					senderId: evt.operator.openId || evt.operator.userId,
					...(evt.botName ? { botName: evt.botName } : {}),
				}).catch(() => {});
			});
			channel.on("comment", evt => {
				void this.#handleComment(evt).catch(() => {});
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

	async #resolveChatMode(chatId: string, rawChatType: "p2p" | "group"): Promise<"p2p" | "group" | "topic"> {
		if (rawChatType === "p2p") return "p2p";
		const cached = this.#chatModes.get(chatId);
		if (cached) return cached;
		if (!this.#channel?.getChatMode) return "group";
		try {
			const mode = await this.#channel.getChatMode(chatId);
			if (this.#chatModes.size >= MAX_CHAT_MODE_CACHE) {
				const oldest = this.#chatModes.keys().next().value;
				if (oldest !== undefined) this.#chatModes.delete(oldest);
			}
			this.#chatModes.set(chatId, mode);
			return mode;
		} catch {
			return "group";
		}
	}

	async #handleCardAction(evt: FeishuCardActionEvent): Promise<void> {
		const raw = evt.action?.value;
		if (!raw || typeof raw !== "object") return;
		const val = raw as { musepiActionId?: unknown; optionId?: unknown };
		if (typeof val.musepiActionId !== "string" || typeof val.optionId !== "string") return;
		const res = await this.#onActionCallback?.({
			kind: this.kind,
			from: evt.chatId,
			actionId: val.musepiActionId,
			optionId: val.optionId,
			messageId: evt.messageId,
			senderId: evt.operator.openId || evt.operator.userId,
			...(evt.operator.name ? { senderName: evt.operator.name } : {}),
		});
		const ackText = res?.ackText ?? "Handled";
		const title = this.#cardTitles.get(evt.messageId);
		this.#cardTitles.delete(evt.messageId);
		await this.#channel?.updateCard?.(evt.messageId, buildResolvedCard(ackText, title)).catch(() => {});
	}

	async #handleComment(evt: FeishuCommentEvent): Promise<void> {
		await this.#onPlatformEvent?.({
			kind: this.kind,
			type: "comment",
			fileToken: evt.fileToken,
			fileType: evt.fileType,
			commentId: evt.commentId,
			...(evt.replyId ? { replyId: evt.replyId } : {}),
			senderId: evt.operator.openId || evt.operator.userId,
			mentionedBot: evt.mentionedBot,
			at: evt.timestamp,
		}).catch(() => {});
		if (!evt.mentionedBot) return;
		const target = evt.operator.openId || evt.operator.userId || evt.fileToken;
		const prompt = `[Doc comment mention] fileType=${evt.fileType} fileToken=${evt.fileToken} commentId=${evt.commentId}${evt.replyId ? ` replyId=${evt.replyId}` : ""}`;
		await this.#onMessage?.(this.kind, target, prompt, undefined, {
			messageId: evt.commentId,
			senderId: evt.operator.openId || evt.operator.userId,
			chatType: "dm",
			mentioned: true,
			at: evt.timestamp,
			eventType: "comment",
		});
	}

	async #handleMessage(msg: FeishuNormalizedMessage): Promise<void> {
		const chatId = msg.chatId || "unknown";
		const chatType = msg.chatType === "group" ? "group" : "p2p";
		const chatMode = await this.#resolveChatMode(chatId, chatType);
		this.#lastChatTypes.set(chatId, chatType);
		if (msg.messageId) this.#lastMessageIds.set(chatId, msg.messageId);
		if (msg.threadId) this.#lastThreadIds.set(chatId, msg.threadId);
		else this.#lastThreadIds.delete(chatId);
		const images: { data: string; mimeType: string }[] = [];
		const files: ChannelIncomingFile[] = [];
		const notes: string[] = [];
		for (const resource of msg.resources ?? []) {
			if (resource.type === "image" && this.#channel) {
				try {
					const bytes = await this.#channel.downloadResource(resource.fileKey, "image");
					if (bytes.length > 0 && bytes.length <= MAX_INCOMING_FILE_BYTES) {
						images.push({ data: bytes.toString("base64"), mimeType: "image/png" });
					}
				} catch (err) {
					logger.warn(`${this.kind} image download failed`, {
						error: err instanceof Error ? err.message : String(err),
					});
				}
			} else if ((resource.type === "file" || resource.type === "audio") && this.#channel) {
				const isAudio = resource.type === "audio";
				const name = resource.fileName ?? (isAudio ? "voice.ogg" : "file");
				try {
					const bytes = await this.#channel.downloadResource(resource.fileKey, "file");
					if (bytes.length > 0 && bytes.length <= MAX_INCOMING_FILE_BYTES) {
						files.push({
							name,
							data: bytes,
							kind: isAudio ? "audio" : "file",
							...(resource.mimeType ? { mimeType: resource.mimeType } : {}),
							...(typeof resource.duration === "number" ? { durationSec: resource.duration } : {}),
						});
					} else {
						notes.push(`📎 ${name}`);
					}
				} catch (err) {
					logger.warn(`${this.kind} ${resource.type} download failed`, {
						error: err instanceof Error ? err.message : String(err),
					});
					notes.push(`${isAudio ? "🎙" : "📎"} ${name}`);
				}
			}
		}
		const text = notes.length > 0 ? [msg.content, ...notes].filter(Boolean).join("\n") : msg.content;
		if (!text.trim() && images.length === 0 && files.length === 0) return;
		const replyChatType = msg.chatType === "group" ? "group" : "dm";
		await this.#onMessage?.(this.kind, chatId, text, images.length > 0 ? images : undefined, {
			messageId: msg.messageId,
			...(msg.senderId ? { senderId: msg.senderId } : {}),
			...(msg.senderName ? { senderName: msg.senderName } : {}),
			...(msg.senderType === "app" ? { fromSelf: true } : {}),
			...(msg.threadId ? { threadId: msg.threadId } : {}),
			...(Number.isFinite(msg.createTime) ? { at: msg.createTime } : {}),
			chatType: replyChatType,
			chatMode,
			mentioned: replyChatType === "dm" ? true : msg.mentionedBot === true || msg.mentionAll === true,
			...(files.length > 0 ? { files } : {}),
			eventType: "message",
		});
	}

	async stop(): Promise<void> {
		this.#typingReactions.clear();
		this.#lastChatTypes.clear();
		this.#lastMessageIds.clear();
		this.#lastThreadIds.clear();
		this.#chatModes.clear();
		this.#cardTitles.clear();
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

	#buildSendOpts(
		to: string,
		override?: { replyTo?: string; threadId?: string },
	): { replyTo?: string; replyInThread?: boolean } {
		const replyTo = override?.replyTo ?? this.#lastMessageIds.get(to);
		const threadId = override?.threadId ?? this.#lastThreadIds.get(to);
		const chatType = this.#lastChatTypes.get(to) ?? "p2p";
		const chatMode = this.#chatModes.get(to);
		if (threadId || chatMode === "topic") {
			return { ...(replyTo ? { replyTo } : {}), replyInThread: true };
		}
		if (chatType === "group" && replyTo) {
			return { replyTo };
		}
		return {};
	}

	async openStream(opts: ChannelStreamOptions): Promise<ChannelStreamSession | null> {
		const channel = this.#channel;
		if (this.#state !== "connected" || !channel) return null;
		const sendOpts = this.#buildSendOpts(opts.to, opts);

		const queue: string[] = [];
		let closed = false;
		let streamFailed = false;
		let appendedAny = false;
		let lastFullText = "";
		let wake: (() => void) | null = null;
		const notify = () => {
			if (wake) {
				const fn = wake;
				wake = null;
				fn();
			}
		};

		const streamPromise = channel
			.stream(
				opts.to,
				{
					markdown: async controller => {
						while (true) {
							if (queue.length > 0) {
								const chunk = queue.shift()!;
								await controller.append(chunk);
								appendedAny = true;
								continue;
							}
							if (closed) return;
							await new Promise<void>(resolve => {
								wake = resolve;
							});
						}
					},
				},
				sendOpts,
			)
			.catch(err => {
				streamFailed = true;
				logger.warn(`${this.kind} live stream failed`, {
					error: err instanceof Error ? err.message : String(err),
				});
			});

		return {
			update: async (fullText: string, delta: string) => {
				if (streamFailed || closed) return;
				const nextChunk = delta || fullText.slice(lastFullText.length);
				if (!nextChunk) return;
				lastFullText = fullText;
				queue.push(nextChunk);
				notify();
			},
			finish: async (finalText: string) => {
				if (streamFailed) return false;
				const remainder = finalText.length > lastFullText.length ? finalText.slice(lastFullText.length) : "";
				if (remainder) {
					queue.push(remainder);
					lastFullText = finalText;
				}
				closed = true;
				notify();
				await streamPromise;
				if (streamFailed || !appendedAny) return false;
				this.#lastMessageIds.delete(opts.to);
				this.#lastThreadIds.delete(opts.to);
				return true;
			},
			abort: async (reasonText?: string) => {
				if (!closed && reasonText && !streamFailed && appendedAny) {
					queue.push(`\n\n${reasonText}`);
				}
				closed = true;
				notify();
				await streamPromise;
			},
		};
	}

	async sendActionPrompt(prompt: ChannelActionPrompt): Promise<ChannelSentMessage | null> {
		if (this.#state !== "connected" || !this.#channel) return null;
		const opts = this.#buildSendOpts(prompt.to, prompt);
		const card = buildActionCard(prompt);
		try {
			const res = await this.#channel.send(prompt.to, { card }, opts);
			if (!res?.messageId) return null;
			if (this.#cardTitles.size >= MAX_CHAT_MODE_CACHE) {
				const oldest = this.#cardTitles.keys().next().value;
				if (oldest !== undefined) this.#cardTitles.delete(oldest);
			}
			this.#cardTitles.set(res.messageId, prompt.title);
			return { messageId: res.messageId };
		} catch (err) {
			logger.warn(`${this.kind} action card send failed`, {
				error: err instanceof Error ? err.message : String(err),
			});
			return null;
		}
	}

	async updateActionPrompt(_to: string, messageId: string, statusText: string): Promise<void> {
		if (this.#state !== "connected" || !this.#channel?.updateCard) return;
		const title = this.#cardTitles.get(messageId);
		this.#cardTitles.delete(messageId);
		await this.#channel.updateCard(messageId, buildResolvedCard(statusText, title)).catch(() => {});
	}

	async editMessage(_to: string, messageId: string, text: string): Promise<void> {
		if (this.#state !== "connected" || !this.#channel?.editMessage) return;
		await this.#channel.editMessage(messageId, text);
	}

	async recallMessage(_to: string, messageId: string): Promise<void> {
		if (this.#state !== "connected" || !this.#channel?.recallMessage) return;
		await this.#channel.recallMessage(messageId);
	}

	status(): ChannelStatus {
		return {
			kind: this.kind,
			state: this.#state,
			detail: this.#detail,
			capabilities: this.capabilities,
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
		const opts = this.#buildSendOpts(to, payload);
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
		this.#onActionCallback = host.handleActionCallback ? callback => host.handleActionCallback!(callback) : null;
		this.#onPlatformEvent = host.handlePlatformEvent ? event => host.handlePlatformEvent!(event) : null;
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
