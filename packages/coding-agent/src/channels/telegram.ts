import { logger } from "@musepi/pi-utils";
import { chunkText } from "./chunk";
import type { ChannelAdapter, ChannelHost, ChannelInboundSink, ChannelSendPayload, ChannelStatus } from "./types";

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

/** Telegram bot adapter — official Bot API over HTTP long-polling
 *  (getUpdates offset-based), zero dependencies. Images/files via
 *  sendPhoto/sendDocument (multipart). Incoming messages route through the
 *  registry's command handler; replies go back to the source chat. */
export class TelegramChannel implements ChannelAdapter {
	readonly kind = "telegram" as const;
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
	/** Last inbound topic / reply target per chat, so drafts and the final
	 *  send stay in the same forum thread. */
	#lastThreadIds = new Map<string, number>();
	#lastReplyIds = new Map<string, number>();
	#draftIds = new Map<string, number>();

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
				// 409 = a second instance is polling this token, 429 = flood.
				// Retrying on the fixed cadence just burns CPU and deepens it.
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

	async #getUpdates(): Promise<
		{
			update_id: number;
			message?: {
				message_id?: number;
				message_thread_id?: number;
				chat?: { id: number; type?: string };
				text?: string;
				caption?: string;
				photo?: { file_id: string }[];
				document?: { file_id: string; file_name?: string };
				voice?: { file_id?: string };
				sticker?: { file_id?: string };
				from?: { id: number };
			};
		}[]
	> {
		const res = await fetch(
			`${TelegramChannel.API}${this.#token}/getUpdates?timeout=20&offset=${this.#offset}&limit=20`,
		);
		if (!res.ok) throw new TelegramError("getUpdates", res.status, await res.text().catch(() => ""));
		const data = (await res.json()) as { ok: boolean; result?: unknown[] };
		return Array.isArray(data.result) ? (data.result as never) : [];
	}

	async #handleUpdate(u: {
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
			document?: { file_id: string; file_name?: string };
			voice?: { file_id?: string };
			sticker?: { file_id?: string };
			entities?: { type?: string; offset?: number; length?: number }[];
		};
	}): Promise<void> {
		this.#offset = Math.max(this.#offset, u.update_id + 1);
		const msg = u.message;
		if (!msg?.chat) return;
		const chatId = String(msg.chat.id);
		if (typeof msg.message_thread_id === "number") this.#lastThreadIds.set(chatId, msg.message_thread_id);
		if (typeof msg.message_id === "number") this.#lastReplyIds.set(chatId, msg.message_id);
		const text = msg.text ?? msg.caption ?? "";
		const images: { data: string; mimeType: string }[] = [];
		const notes: string[] = [];
		if (msg.photo && msg.photo.length > 0) {
			// Largest photo is last in the array.
			const fileId = msg.photo.at(-1)?.file_id;
			if (fileId) {
				const data = await this.#downloadFile(fileId);
				if (data) images.push({ data, mimeType: "image/jpeg" });
			}
		}
		// Documents are not representable as session content parts — surface
		// their name next to a sticker/voice so nothing arrives silently.
		if (msg.document?.file_id) {
			notes.push(`📎 ${msg.document.file_name ?? "file"}`);
		}
		if (msg.voice) notes.push("🎙 语音消息（当前无法转写，请以文字发送）");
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
		});
	}

	#telegramMentioned(text: string, entities?: { type?: string; offset?: number; length?: number }[]): boolean {
		if (this.#botUsername && text.toLowerCase().includes(`@${this.#botUsername.toLowerCase()}`)) return true;
		return (entities ?? []).some(entity => entity.type === "mention" || entity.type === "text_mention");
	}

	async #downloadFile(fileId: string): Promise<string | null> {
		try {
			const info = (await (
				await fetch(`${TelegramChannel.API}${this.#token}/getFile?file_id=${encodeURIComponent(fileId)}`)
			).json()) as { ok: boolean; result?: { file_path?: string } };
			if (!info.ok || !info.result?.file_path) return null;
			const res = await fetch(`https://api.telegram.org/file/bot${this.#token}/${info.result.file_path}`);
			if (!res.ok) return null;
			const bytes = Buffer.from(await res.arrayBuffer());
			if (bytes.length > 20 * 1024 * 1024) return null;
			return bytes.toString("base64");
		} catch {
			return null;
		}
	}

	async stop(): Promise<void> {
		this.#stopped = true;
		this.#polling = false;
		for (const timer of this.#typingTimers.values()) clearInterval(timer);
		this.#typingTimers.clear();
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
				// A caption rides the FIRST photo only (Telegram repeats it on every
				// message of an album otherwise).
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
		// Chunked, not truncated — slice() silently dropped the tail of long
		// agent replies (Telegram caps a single message at 4096 chars).
		for (const [idx, chunk] of chunkText(payload.text, TelegramChannel.TEXT_CHUNK).entries()) {
			const part = new FormData();
			part.append("chat_id", to);
			this.#appendThreadAndReply(part, threadId, idx === 0 ? replyTo : undefined);
			part.append("text", toTelegramHtml(chunk));
			part.append("parse_mode", "HTML");
			try {
				await this.#sendWithRetry("sendMessage", part);
			} catch (err) {
				// Only a markup rejection may drop the HTML — a 429 has already
				// been waited out by #sendWithRetry and must not be resent as a
				// duplicate (that is how one slow reply became two messages).
				if (!isEntityParseError(err)) throw err;
				const plain = new FormData();
				plain.append("chat_id", to);
				this.#appendThreadAndReply(plain, threadId, idx === 0 ? replyTo : undefined);
				plain.append("text", chunk);
				await this.#sendWithRetry("sendMessage", plain);
			}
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

	/** Native typing indicator (Telegram sendChatAction). The client shows
	 *  "typing…" for ~5s, so an active agent turn re-arms it on a heartbeat. */
	async startTyping(to: string): Promise<void> {
		if (this.#state !== "connected" || this.#typingTimers.has(to)) return;
		try {
			await this.#sendChatAction(to, "typing");
			await this.sendDraft(to, "");
			const timer = setInterval(() => {
				void this.#sendChatAction(to, "typing").catch(() => {});
				void this.sendDraft(to, "").catch(() => {});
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

	async #post(method: string, body: FormData): Promise<void> {
		const res = await fetch(`${TelegramChannel.API}${this.#token}/${method}`, { method: "POST", body });
		if (!res.ok) {
			throw new TelegramError(method, res.status, await res.text().catch(() => ""));
		}
	}

	/** Send honouring Telegram's own flow control: a 429 is waited out
	 *  (retry_after) and resent; every other error propagates. */
	async #sendWithRetry(method: string, body: FormData, attempts = 3): Promise<void> {
		for (let attempt = 0; attempt < attempts; attempt++) {
			try {
				await this.#post(method, body);
				return;
			} catch (err) {
				const wait = err instanceof TelegramError && err.status === 429 ? err.retryAfter : undefined;
				if (wait === undefined || attempt === attempts - 1) throw err;
				await this.#sleep((wait + 0.25) * 1000);
			}
		}
	}

	#sleep(ms: number): Promise<void> {
		return new Promise(resolve => {
			const timer = setTimeout(resolve, ms);
			timer.unref?.();
		});
	}

	/** Registry wiring: incoming messages → command handler. */
	attach(host: ChannelHost): void {
		this.#onMessage = (kind, from, text, images, meta) => host.handleIncoming(kind, from, text, images, meta);
	}
}
