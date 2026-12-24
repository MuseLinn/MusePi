import { randomBytes } from "node:crypto";
import { logger } from "@musepi/pi-utils";
import { chunkText } from "./chunk";
import { MAX_INCOMING_FILE_BYTES } from "./inbox";
import type {
	ChannelActionCallback,
	ChannelActionPrompt,
	ChannelAdapter,
	ChannelCapabilities,
	ChannelHost,
	ChannelInboundSink,
	ChannelIncomingFile,
	ChannelSendPayload,
	ChannelSentMessage,
	ChannelStatus,
	ChannelStreamOptions,
	ChannelStreamSession,
} from "./types";

/** A Bot API rejection carrying the two fields the retry policy needs:
 *  HTTP 429 + `retry_after` means "wait and resend", HTTP 400 with an entity
 *  parse complaint means "drop the markup and resend plain". */
export class TelegramError extends Error {
	readonly status: number;
	readonly retryAfter: number | undefined;
	constructor(method: string, status: number, body: string) {
		super(`telegram ${method} failed: ${status} ${body.slice(0, 160)}`);
		this.name = "TelegramError";
		this.status = status;
		let retryAfter: number | undefined;
		try {
			retryAfter = (JSON.parse(body) as { parameters?: { retry_after?: number } }).parameters?.retry_after;
		} catch {
			retryAfter = undefined;
		}
		this.retryAfter = retryAfter;
	}
}

/** Only a markup rejection justifies resending without HTML — a 429 must be
 *  waited out instead (resending duplicates the message and deepens the limit). */
export function isEntityParseError(err: unknown): boolean {
	return (
		err instanceof TelegramError &&
		err.status === 400 &&
		/can't parse entities|unsupported start tag|unexpected end tag/i.test(err.message)
	);
}

/** Private chats have a positive id; groups and channels are negative. */
export function isPrivateTelegramChat(chatId: string): boolean {
	const n = Number(chatId);
	return Number.isFinite(n) && n > 0;
}

let telegramDraftSeq = 1;
function nextTelegramDraftId(): number {
	telegramDraftSeq = telegramDraftSeq >= 2_147_483_646 ? 1 : telegramDraftSeq + 1;
	return telegramDraftSeq;
}

/** Escape the three characters Telegram's HTML parse mode treats as markup. */
function escapeHtml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Render an agent reply's markdown-ish body to Telegram HTML (fenced code,
 *  inline code, bold, italic, links). HTML is the safe parse mode: only
 *  & < > are structural, so a stray < in a tool output cannot break a send —
 *  and send() still falls back to plain text if the parser rejects it. */
export function toTelegramHtml(text: string): string {
	const fences: string[] = [];
	// 1. Pull fenced blocks out first so inline rules never touch their body.
	let body = text.replace(/```[\w-]*\n?([\s\S]*?)```/g, (_m, code: string) => {
		fences.push(`<pre>${escapeHtml(String(code).replace(/\n$/, ""))}</pre>`);
		return `\u0000FENCE${fences.length - 1}\u0000`;
	});
	body = escapeHtml(body);
	body = body
		.replace(/`([^`\n]+)`/g, "<code>$1</code>")
		.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
		.replace(/(^|\s)_([^_\n]+)_(?=\s|$)/g, "$1<i>$2</i>")
		.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>');
	return body.replace(/\u0000FENCE(\d+)\u0000/g, (_m, i: string) => fences[Number(i)] ?? "");
}

const TELEGRAM_CAPABILITIES: ChannelCapabilities = {
	mode: "chat",
	streaming: "draft",
	interactiveActions: "buttons",
	messageMutation: { edit: true, recall: true },
	threads: true,
	inbound: { images: true, files: true, voice: true },
	outbound: { markdown: true, images: true, files: true },
};

const MAX_ACTION_TOKENS = 500;
const DRAFT_THROTTLE_MS = 400;
const GROUP_EDIT_THROTTLE_MS = 900;

interface TelegramUpdate {
	update_id: number;
	message?: {
		message_id?: number;
		message_thread_id?: number;
		chat?: { id: number; type?: string };
		from?: { id?: number; username?: string; first_name?: string; is_bot?: boolean };
		date?: number;
		text?: string;
		caption?: string;
		photo?: { file_id: string }[];
		document?: { file_id: string; file_name?: string; mime_type?: string };
		voice?: { file_id?: string; duration?: number; mime_type?: string };
		audio?: { file_id?: string; file_name?: string; duration?: number; mime_type?: string };
		sticker?: { file_id?: string };
		entities?: { type?: string; offset?: number; length?: number }[];
	};
	callback_query?: {
		id?: string;
		from?: { id?: number; username?: string; first_name?: string; is_bot?: boolean };
		message?: {
			message_id?: number;
			chat?: { id: number; type?: string };
		};
		data?: string;
	};
}

/** Telegram bot adapter — official Bot API over HTTP long-polling
 *  (getUpdates offset-based), zero dependencies. Supports live drafts in DMs,
 *  throttled message edits in groups, inline keyboard action callbacks,
 *  inbound photo/document/voice downloads, and edit/recall. */
export class TelegramChannel implements ChannelAdapter {
	readonly kind = "telegram" as const;
	readonly capabilities: ChannelCapabilities = TELEGRAM_CAPABILITIES;
	static readonly API = "https://api.telegram.org/bot";
	static readonly TEXT_CHUNK = 4096;
	/** Telegram's typing indicator expires after ~5s. */
	static readonly TYPING_REFRESH_MS = 4_000;
	#token = "";
	#botUsername = "";
	/** Per-chat typing heartbeats — cleared in stopTyping()/stop(). */
	#typingTimers = new Map<string, ReturnType<typeof setInterval>>();
	#state: ChannelStatus["state"] = "off";
	#detail: string | undefined;
	#offset = 0;
	#polling = false;
	#stopped = false;
	#timer: ReturnType<typeof setTimeout> | null = null;
	#onMessage: ChannelInboundSink | null = null;
	#onActionCallback: ((callback: ChannelActionCallback) => Promise<{ ackText?: string } | void>) | null = null;
	/** Last inbound topic / reply target per chat, so drafts and the final
	 *  send stay in the same forum thread. */
	#lastThreadIds = new Map<string, number>();
	#lastReplyIds = new Map<string, number>();
	#draftIds = new Map<string, number>();
	#actionTokens = new Map<string, { actionId: string; optionId: string }>();

	async configure(config: Record<string, unknown>): Promise<void> {
		this.#token = typeof config.token === "string" ? config.token : "";
	}

	async start(): Promise<void> {
		if (!this.#token) {
			this.#state = "error";
			this.#detail = "missing bot token — configure the channel first";
			throw new Error(this.#detail);
		}
		this.#stopped = false;
		this.#state = "connecting";
		this.#detail = "connecting…";
		try {
			await this.#getMe();
		} catch (err) {
			this.#state = "error";
			this.#detail = err instanceof Error ? err.message : String(err);
			throw err;
		}
		this.#state = "connected";
		this.#detail = "connected";
		this.#polling = true;
		void this.#pollLoop().catch(err => {
			logger.warn("telegram poll loop failed", { error: err instanceof Error ? err.message : String(err) });
			if (!this.#stopped) {
				this.#state = "error";
				this.#detail = "polling stopped";
			}
		});
	}

	async #getMe(): Promise<void> {
		const res = await fetch(`${TelegramChannel.API}${this.#token}/getMe`);
		const body = await res.text().catch(() => "");
		if (!res.ok) throw new TelegramError("getMe", res.status, body);
		let parsed: { ok?: boolean; result?: { username?: string } } = {};
		try {
			parsed = JSON.parse(body) as { ok?: boolean; result?: { username?: string } };
		} catch {
			parsed = {};
		}
		if (parsed.ok !== true) throw new TelegramError("getMe", res.status, body || "getMe rejected the bot token");
		this.#botUsername = typeof parsed.result?.username === "string" ? parsed.result.username : "";
	}

	async #pollLoop(): Promise<void> {
		let backoff = 0;
		while (this.#polling && !this.#stopped) {
			try {
				const updates = await this.#getUpdates();
				backoff = 0;
				for (const u of updates) await this.#handleUpdate(u);
			} catch (err) {
				logger.warn("telegram getUpdates failed", {
					error: err instanceof Error ? err.message : String(err),
				});
				const hinted = err instanceof TelegramError ? err.retryAfter : undefined;
				backoff = backoff === 0 ? (hinted ?? 3) : Math.min(backoff * 2, 60);
				await this.#sleep(backoff * 1000);
			}
			if (this.#stopped) break;
			await new Promise(resolve => {
				this.#timer = setTimeout(resolve, 1200);
			});
		}
	}

	async #getUpdates(): Promise<TelegramUpdate[]> {
		const res = await fetch(
			`${TelegramChannel.API}${this.#token}/getUpdates?timeout=20&offset=${this.#offset}&limit=20`,
		);
		if (!res.ok) throw new TelegramError("getUpdates", res.status, await res.text().catch(() => ""));
		const data = (await res.json()) as { ok: boolean; result?: unknown[] };
		return Array.isArray(data.result) ? (data.result as TelegramUpdate[]) : [];
	}

	async #handleUpdate(u: TelegramUpdate): Promise<void> {
		this.#offset = Math.max(this.#offset, u.update_id + 1);
		if (u.callback_query) {
			await this.#handleCallbackQuery(u.callback_query);
			return;
		}
		const msg = u.message;
		if (!msg?.chat) return;
		const chatId = String(msg.chat.id);
		if (typeof msg.message_thread_id === "number") this.#lastThreadIds.set(chatId, msg.message_thread_id);
		if (typeof msg.message_id === "number") this.#lastReplyIds.set(chatId, msg.message_id);
		const text = msg.text ?? msg.caption ?? "";
		const images: { data: string; mimeType: string }[] = [];
		const files: ChannelIncomingFile[] = [];
		const notes: string[] = [];
		if (msg.photo && msg.photo.length > 0) {
			const fileId = msg.photo.at(-1)?.file_id;
			if (fileId) {
				const bytes = await this.#downloadFileBytes(fileId);
				if (bytes) images.push({ data: bytes.toString("base64"), mimeType: "image/jpeg" });
			}
		}
		if (msg.document?.file_id) {
			const name = msg.document.file_name ?? "file";
			const bytes = await this.#downloadFileBytes(msg.document.file_id);
			if (bytes) {
				files.push({
					name,
					data: bytes,
					kind: "file",
					...(msg.document.mime_type ? { mimeType: msg.document.mime_type } : {}),
				});
			} else {
				notes.push(`📎 ${name}`);
			}
		}
		if (msg.voice?.file_id) {
			const bytes = await this.#downloadFileBytes(msg.voice.file_id);
			if (bytes) {
				files.push({
					name: "voice.ogg",
					data: bytes,
					kind: "audio",
					mimeType: msg.voice.mime_type ?? "audio/ogg",
					...(typeof msg.voice.duration === "number" ? { durationSec: msg.voice.duration } : {}),
				});
			} else {
				notes.push("🎙 语音消息（当前无法转写，请以文字发送）");
			}
		} else if (msg.voice) {
			notes.push("🎙 语音消息（当前无法转写，请以文字发送）");
		}
		if (msg.audio?.file_id) {
			const name = msg.audio.file_name ?? "audio.mp3";
			const bytes = await this.#downloadFileBytes(msg.audio.file_id);
			if (bytes) {
				files.push({
					name,
					data: bytes,
					kind: "audio",
					mimeType: msg.audio.mime_type ?? "audio/mpeg",
					...(typeof msg.audio.duration === "number" ? { durationSec: msg.audio.duration } : {}),
				});
			} else {
				notes.push(`🎙 ${name}`);
			}
		}
		if (msg.sticker) notes.push("[sticker]");
		const finalText = notes.length > 0 ? (text ? `${text}\n${notes.join("\n")}` : notes.join("\n")) : text;
		const chatType = msg.chat.type === "private" || msg.chat.type === undefined ? "dm" : "group";
		await this.#onMessage?.(this.kind, chatId, finalText, images.length > 0 ? images : undefined, {
			messageId: msg.message_id === undefined ? undefined : String(msg.message_id),
			...(msg.from?.id !== undefined ? { senderId: String(msg.from.id) } : {}),
			...(msg.from?.username
				? { senderName: msg.from.username }
				: msg.from?.first_name
					? { senderName: msg.from.first_name }
					: {}),
			...(msg.from?.is_bot === true ? { fromSelf: true } : {}),
			...(typeof msg.date === "number" ? { at: msg.date * 1000 } : {}),
			chatType,
			mentioned: chatType === "dm" ? true : this.#telegramMentioned(finalText, msg.entities),
			...(typeof msg.message_thread_id === "number" ? { threadId: String(msg.message_thread_id) } : {}),
			...(files.length > 0 ? { files } : {}),
		});
	}

	async #handleCallbackQuery(cb: NonNullable<TelegramUpdate["callback_query"]>): Promise<void> {
		if (!cb.id) return;
		const token = cb.data ?? "";
		const mapping = this.#actionTokens.get(token);
		this.#actionTokens.delete(token);
		const chatId = cb.message?.chat?.id !== undefined ? String(cb.message.chat.id) : "";
		const messageId = cb.message?.message_id !== undefined ? String(cb.message.message_id) : "";

		let ackText = "";
		if (mapping && chatId) {
			const res = await this.#onActionCallback?.({
				kind: this.kind,
				from: chatId,
				actionId: mapping.actionId,
				optionId: mapping.optionId,
				...(messageId ? { messageId } : {}),
				...(cb.from?.id !== undefined ? { senderId: String(cb.from.id) } : {}),
				...(cb.from?.username
					? { senderName: cb.from.username }
					: cb.from?.first_name
						? { senderName: cb.from.first_name }
						: {}),
			});
			ackText = res?.ackText ?? "";
		}

		const answerForm = new FormData();
		answerForm.append("callback_query_id", cb.id);
		if (ackText) answerForm.append("text", ackText.slice(0, 180));
		await this.#post("answerCallbackQuery", answerForm).catch(() => {});

		if (mapping && chatId && messageId) {
			await this.updateActionPrompt(chatId, messageId, ackText || "Handled").catch(() => {});
		}
	}

	#telegramMentioned(text: string, entities?: { type?: string; offset?: number; length?: number }[]): boolean {
		if (this.#botUsername && text.toLowerCase().includes(`@${this.#botUsername.toLowerCase()}`)) return true;
		return (entities ?? []).some(entity => entity.type === "mention" || entity.type === "text_mention");
	}

	async #downloadFileBytes(fileId: string): Promise<Buffer | null> {
		try {
			const info = (await (
				await fetch(`${TelegramChannel.API}${this.#token}/getFile?file_id=${encodeURIComponent(fileId)}`)
			).json()) as { ok: boolean; result?: { file_path?: string } };
			if (!info.ok || !info.result?.file_path) return null;
			const res = await fetch(`https://api.telegram.org/file/bot${this.#token}/${info.result.file_path}`);
			if (!res.ok) return null;
			const bytes = Buffer.from(await res.arrayBuffer());
			if (bytes.length === 0 || bytes.length > MAX_INCOMING_FILE_BYTES) return null;
			return bytes;
		} catch {
			return null;
		}
	}

	async stop(): Promise<void> {
		this.#stopped = true;
		this.#polling = false;
		for (const timer of this.#typingTimers.values()) clearInterval(timer);
		this.#typingTimers.clear();
		this.#actionTokens.clear();
		if (this.#timer) {
			clearTimeout(this.#timer);
			this.#timer = null;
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
			config: { token: this.#token ? `••••${this.#token.slice(-4)}` : "" },
		};
	}

	async send(payload: ChannelSendPayload): Promise<void> {
		if (this.#state !== "connected") throw new Error("telegram channel not connected");
		const to = payload.to;
		if (!to) throw new Error("telegram send needs a target chat id");
		const threadId =
			payload.threadId ?? (this.#lastThreadIds.has(to) ? String(this.#lastThreadIds.get(to)) : undefined);
		const replyTo = payload.replyTo ?? (this.#lastReplyIds.has(to) ? String(this.#lastReplyIds.get(to)) : undefined);
		if (payload.images && payload.images.length > 0) {
			for (const [idx, img] of payload.images.entries()) {
				const form = new FormData();
				form.append("chat_id", to);
				this.#appendThreadAndReply(form, threadId, idx === 0 ? replyTo : undefined);
				if (idx === 0 && payload.text.trim()) {
					form.append("caption", toTelegramHtml(payload.text.slice(0, 1024)));
					form.append("parse_mode", "HTML");
				}
				form.append("photo", new Blob([Buffer.from(img.data, "base64")], { type: img.mimeType }), "photo.jpg");
				await this.#post("sendPhoto", form);
			}
			return;
		}
		if (payload.files && payload.files.length > 0) {
			for (const file of payload.files) {
				const form = new FormData();
				form.append("chat_id", to);
				this.#appendThreadAndReply(form, threadId, replyTo);
				form.append("caption", file.name);
				form.append("document", new Blob([Buffer.from(file.data, "base64")], { type: file.mimeType }), file.name);
				await this.#post("sendDocument", form);
			}
			return;
		}
		for (const [idx, chunk] of chunkText(payload.text, TelegramChannel.TEXT_CHUNK).entries()) {
			await this.#sendHtmlChunk(to, chunk, threadId, idx === 0 ? replyTo : undefined);
		}
	}

	async #sendHtmlChunk(to: string, chunk: string, threadId?: string, replyTo?: string): Promise<string | null> {
		const part = new FormData();
		part.append("chat_id", to);
		this.#appendThreadAndReply(part, threadId, replyTo);
		part.append("text", toTelegramHtml(chunk));
		part.append("parse_mode", "HTML");
		try {
			const res = await this.#sendWithRetry("sendMessage", part);
			return typeof res?.message_id === "number" ? String(res.message_id) : null;
		} catch (err) {
			if (!isEntityParseError(err)) throw err;
			const plain = new FormData();
			plain.append("chat_id", to);
			this.#appendThreadAndReply(plain, threadId, replyTo);
			plain.append("text", chunk);
			const res = await this.#sendWithRetry("sendMessage", plain);
			return typeof res?.message_id === "number" ? String(res.message_id) : null;
		}
	}

	#appendThreadAndReply(form: FormData, threadId?: string, replyTo?: string): void {
		if (threadId) form.append("message_thread_id", threadId);
		if (replyTo) form.append("reply_parameters", JSON.stringify({ message_id: Number(replyTo) }));
	}

	/** Private chats can stream a partial answer with sendMessageDraft; the
	 *  draft is ephemeral and send() still posts the persisted reply. */
	async sendDraft(to: string, text: string, threadId?: string): Promise<void> {
		if (this.#state !== "connected") return;
		if (!isPrivateTelegramChat(to)) return;
		const draftId = this.#draftIds.get(to) ?? nextTelegramDraftId();
		this.#draftIds.set(to, draftId);
		const form = new FormData();
		form.append("chat_id", to);
		form.append("draft_id", String(draftId));
		form.append("text", text.slice(0, TelegramChannel.TEXT_CHUNK));
		const thread = threadId ?? (this.#lastThreadIds.has(to) ? String(this.#lastThreadIds.get(to)) : undefined);
		if (thread) form.append("message_thread_id", thread);
		await this.#post("sendMessageDraft", form).catch(() => {});
	}

	async openStream(opts: ChannelStreamOptions): Promise<ChannelStreamSession | null> {
		if (this.#state !== "connected") return null;
		const to = opts.to;
		const threadId = opts.threadId ?? (this.#lastThreadIds.has(to) ? String(this.#lastThreadIds.get(to)) : undefined);
		const replyTo = opts.replyTo ?? (this.#lastReplyIds.has(to) ? String(this.#lastReplyIds.get(to)) : undefined);

		if (isPrivateTelegramChat(to)) {
			let lastSentAt = 0;
			return {
				update: async (fullText: string) => {
					const now = Date.now();
					if (now - lastSentAt < DRAFT_THROTTLE_MS) return;
					lastSentAt = now;
					await this.sendDraft(to, fullText, threadId);
				},
				finish: async () => {
					this.#draftIds.delete(to);
					// Ephemeral draft: let the daemon post the persisted HTML message via send().
					return false;
				},
				abort: async () => {
					this.#draftIds.delete(to);
				},
			};
		}

		// Group chats: post initial message then edit it on a throttle.
		let messageId: string | null = null;
		let lastSentAt = 0;
		return {
			update: async (fullText: string) => {
				const now = Date.now();
				if (messageId === null) {
					if (fullText.length < 24 && now - lastSentAt < 500) return;
					lastSentAt = now;
					const form = new FormData();
					form.append("chat_id", to);
					this.#appendThreadAndReply(form, threadId, replyTo);
					form.append("text", fullText.slice(0, TelegramChannel.TEXT_CHUNK));
					const res = await this.#post("sendMessage", form).catch(() => null);
					if (typeof res?.message_id === "number") messageId = String(res.message_id);
					return;
				}
				if (now - lastSentAt < GROUP_EDIT_THROTTLE_MS) return;
				lastSentAt = now;
				await this.editMessage(to, messageId, fullText.slice(0, TelegramChannel.TEXT_CHUNK)).catch(() => {});
			},
			finish: async (finalText: string) => {
				if (messageId === null) return false;
				const chunks = chunkText(finalText, TelegramChannel.TEXT_CHUNK);
				try {
					await this.editMessage(to, messageId, chunks[0] ?? finalText);
					for (const chunk of chunks.slice(1)) {
						await this.#sendHtmlChunk(to, chunk, threadId);
					}
					return true;
				} catch {
					return false;
				}
			},
			abort: async (reasonText?: string) => {
				if (messageId !== null && reasonText) {
					await this.editMessage(to, messageId, reasonText).catch(() => {});
				}
			},
		};
	}

	async sendActionPrompt(prompt: ChannelActionPrompt): Promise<ChannelSentMessage | null> {
		if (this.#state !== "connected") return null;
		const threadId =
			prompt.threadId ??
			(this.#lastThreadIds.has(prompt.to) ? String(this.#lastThreadIds.get(prompt.to)) : undefined);
		const replyTo =
			prompt.replyTo ?? (this.#lastReplyIds.has(prompt.to) ? String(this.#lastReplyIds.get(prompt.to)) : undefined);
		const buttons = prompt.options.map(option => {
			const token = `mp:${randomBytes(6).toString("hex")}`;
			if (this.#actionTokens.size >= MAX_ACTION_TOKENS) {
				const oldest = this.#actionTokens.keys().next().value;
				if (oldest !== undefined) this.#actionTokens.delete(oldest);
			}
			this.#actionTokens.set(token, { actionId: prompt.actionId, optionId: option.id });
			return { text: option.label.slice(0, 48), callback_data: token };
		});
		const text = prompt.body?.trim() ? `${prompt.title}\n${prompt.body.trim()}` : prompt.title;
		const form = new FormData();
		form.append("chat_id", prompt.to);
		this.#appendThreadAndReply(form, threadId, replyTo);
		form.append("text", text.slice(0, TelegramChannel.TEXT_CHUNK));
		form.append("reply_markup", JSON.stringify({ inline_keyboard: [buttons] }));
		try {
			const res = await this.#post("sendMessage", form);
			return typeof res?.message_id === "number" ? { messageId: String(res.message_id) } : null;
		} catch (err) {
			logger.warn("telegram action prompt send failed", {
				error: err instanceof Error ? err.message : String(err),
			});
			return null;
		}
	}

	async updateActionPrompt(to: string, messageId: string, statusText: string): Promise<void> {
		if (this.#state !== "connected") return;
		const form = new FormData();
		form.append("chat_id", to);
		form.append("message_id", messageId);
		form.append("text", statusText.slice(0, TelegramChannel.TEXT_CHUNK));
		await this.#post("editMessageText", form).catch(() => {});
	}

	async editMessage(to: string, messageId: string, text: string): Promise<void> {
		if (this.#state !== "connected") throw new Error("telegram channel not connected");
		const form = new FormData();
		form.append("chat_id", to);
		form.append("message_id", messageId);
		form.append("text", toTelegramHtml(text.slice(0, TelegramChannel.TEXT_CHUNK)));
		form.append("parse_mode", "HTML");
		try {
			await this.#sendWithRetry("editMessageText", form);
		} catch (err) {
			if (!isEntityParseError(err)) throw err;
			const plain = new FormData();
			plain.append("chat_id", to);
			plain.append("message_id", messageId);
			plain.append("text", text.slice(0, TelegramChannel.TEXT_CHUNK));
			await this.#sendWithRetry("editMessageText", plain);
		}
	}

	async recallMessage(to: string, messageId: string): Promise<void> {
		if (this.#state !== "connected") throw new Error("telegram channel not connected");
		const form = new FormData();
		form.append("chat_id", to);
		form.append("message_id", messageId);
		await this.#post("deleteMessage", form);
	}

	/** Native typing indicator (Telegram sendChatAction). Real drafts are driven
	 *  by `openStream()` once text deltas arrive. */
	async startTyping(to: string): Promise<void> {
		if (this.#state !== "connected" || this.#typingTimers.has(to)) return;
		try {
			await this.#sendChatAction(to, "typing");
			const timer = setInterval(() => {
				void this.#sendChatAction(to, "typing").catch(() => {});
			}, TelegramChannel.TYPING_REFRESH_MS);
			timer.unref?.();
			this.#typingTimers.set(to, timer);
		} catch {
			// Typing is cosmetics — never block the reply path.
		}
	}

	async stopTyping(to: string): Promise<void> {
		const timer = this.#typingTimers.get(to);
		if (timer) {
			clearInterval(timer);
			this.#typingTimers.delete(to);
		}
	}

	async #sendChatAction(to: string, action: string): Promise<void> {
		const form = new FormData();
		form.append("chat_id", to);
		form.append("action", action);
		const thread = this.#lastThreadIds.get(to);
		if (thread !== undefined) form.append("message_thread_id", String(thread));
		await this.#post("sendChatAction", form);
	}

	async #post(method: string, body: FormData): Promise<Record<string, unknown> | null> {
		const res = await fetch(`${TelegramChannel.API}${this.#token}/${method}`, { method: "POST", body });
		const text = await res.text().catch(() => "");
		if (!res.ok) {
			throw new TelegramError(method, res.status, text);
		}
		if (!text) return null;
		try {
			const parsed = JSON.parse(text) as { ok?: boolean; result?: unknown };
			return parsed.result && typeof parsed.result === "object" ? (parsed.result as Record<string, unknown>) : null;
		} catch {
			return null;
		}
	}

	/** Send honouring Telegram's own flow control: a 429 is waited out
	 *  (retry_after) and resent; every other error propagates. */
	async #sendWithRetry(method: string, body: FormData, attempts = 3): Promise<Record<string, unknown> | null> {
		for (let attempt = 0; attempt < attempts; attempt++) {
			try {
				return await this.#post(method, body);
			} catch (err) {
				const wait = err instanceof TelegramError && err.status === 429 ? err.retryAfter : undefined;
				if (wait === undefined || attempt === attempts - 1) throw err;
				await this.#sleep((wait + 0.25) * 1000);
			}
		}
		return null;
	}

	#sleep(ms: number): Promise<void> {
		return new Promise(resolve => {
			const timer = setTimeout(resolve, ms);
			timer.unref?.();
		});
	}

	/** Registry wiring: incoming messages & button callbacks → command handler. */
	attach(host: ChannelHost): void {
		this.#onMessage = (kind, from, text, images, meta) => host.handleIncoming(kind, from, text, images, meta);
		this.#onActionCallback = host.handleActionCallback ? callback => host.handleActionCallback!(callback) : null;
	}
}
