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

interface DiscordMessage {
	id?: string;
	author?: { id?: string; username?: string; bot?: boolean };
	channel_id?: string;
	guild_id?: string;
	content?: string;
	timestamp?: string;
	attachments?: { url?: string; content_type?: string; filename?: string; duration_secs?: number }[];
	mentions?: { id?: string }[];
	mention_everyone?: boolean;
	message_reference?: { message_id?: string };
}

interface DiscordInteraction {
	id?: string;
	token?: string;
	type?: number;
	channel_id?: string;
	guild_id?: string;
	message?: { id?: string };
	member?: { user?: { id?: string; username?: string; bot?: boolean } };
	user?: { id?: string; username?: string; bot?: boolean };
	data?: { name?: string; custom_id?: string; options?: { name?: string; value?: string | number }[] };
}

const DISCORD_CAPABILITIES: ChannelCapabilities = {
	mode: "chat",
	streaming: "edit",
	interactiveActions: "buttons",
	messageMutation: { edit: true, recall: true },
	threads: true,
	inbound: { images: true, files: true, voice: true },
	outbound: { markdown: true, images: true, files: true },
};

const MAX_ACTION_TOKENS = 500;
const EDIT_THROTTLE_MS = 900;

/** Slash commands registered on READY. Names match ChannelCommandHandler. */
export const DISCORD_SLASH_COMMANDS = [
	{ name: "help", description: "Show MusePi channel commands", type: 1 },
	{
		name: "new",
		description: "Start a new session",
		type: 1,
		options: [{ name: "prompt", description: "Opening prompt", type: 3, required: false }],
	},
	{ name: "list", description: "List sessions", type: 1 },
	{
		name: "switch",
		description: "Bind this chat to a session",
		type: 1,
		options: [{ name: "target", description: "Session ordinal or id", type: 3, required: true }],
	},
	{
		name: "stop",
		description: "Stop a session",
		type: 1,
		options: [{ name: "target", description: "Session ordinal or id", type: 3, required: false }],
	},
	{
		name: "now",
		description: "Send a prompt to the bound session",
		type: 1,
		options: [{ name: "text", description: "Prompt text", type: 3, required: true }],
	},
] as const;

/** Map a Discord slash invocation onto the existing `/command` text surface. */
export function discordSlashToCommand(name: string, options?: { name?: string; value?: string | number }[]): string {
	const value = (key: string): string => {
		const found = options?.find(option => option.name === key)?.value;
		return found === undefined ? "" : String(found);
	};
	switch (name) {
		case "help":
			return "/help";
		case "new":
			return value("prompt") ? `/new ${value("prompt")}` : "/new";
		case "list":
			return "/list";
		case "switch":
			return `/switch ${value("target")}`.trim();
		case "stop":
			return value("target") ? `/stop ${value("target")}` : "/stop";
		case "now":
			return `/now ${value("text")}`.trim();
		default:
			return `/${name}`;
	}
}

/** Minimal Discord bot adapter — no discord.js dependency. Implements gateway
 *  v10 (hello/heartbeat/resume/identify + MESSAGE_CREATE + INTERACTION_CREATE),
 *  throttled edit streaming, interactive button components, inbound file/audio
 *  downloads, and REST edit/recall. */
export class DiscordChannel implements ChannelAdapter {
	readonly kind = "discord" as const;
	readonly capabilities: ChannelCapabilities = DISCORD_CAPABILITIES;
	#token = "";
	#state: ChannelStatus["state"] = "off";
	#detail: string | undefined;
	#socket: WebSocket | null = null;
	#heartbeatTimer: ReturnType<typeof setInterval> | null = null;
	#lastSeq: number | null = null;
	#selfId = "";
	#sessionId = "";
	#resumeUrl = "";
	#awaitingAck = false;
	#reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	#reconnectAttempts = 0;
	#stopped = false;
	#onMessage: ChannelInboundSink | null = null;
	#onActionCallback: ((callback: ChannelActionCallback) => Promise<{ ackText?: string } | void>) | null = null;
	#applicationId = "";
	#commandsRegistered = false;
	#replyChannels = new Map<string, string>();
	#actionTokens = new Map<string, { actionId: string; optionId: string }>();

	static readonly GATEWAY_URL = "wss://gateway.discord.gg/?v=10&encoding=json";
	static readonly TEXT_CHUNK = 2000;
	static readonly REST = "https://discord.com/api/v10";
	static readonly TYPING_REFRESH_MS = 8_000;
	static readonly INTENTS = (1 << 9) | (1 << 12) | (1 << 15);
	#typingTimers = new Map<string, ReturnType<typeof setInterval>>();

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
			await this.#connect();
		} catch (err) {
			this.#state = "error";
			this.#detail = err instanceof Error ? err.message : String(err);
			throw err;
		}
	}

	#connect(): Promise<void> {
		return new Promise((resolve, reject) => {
			const ws = new WebSocket(this.#resumeUrl || DiscordChannel.GATEWAY_URL);
			this.#socket = ws;
			let handshake = false;
			const handshakeTimer = setTimeout(() => {
				if (handshake) return;
				ws.close(4000, "gateway handshake timeout");
				reject(new Error("discord gateway handshake timed out"));
			}, 20_000);
			handshakeTimer.unref?.();
			ws.onopen = () => {};
			ws.onmessage = e => {
				let msg: { op?: number; t?: string; d?: unknown; s?: number | null };
				try {
					msg = JSON.parse(String(e.data)) as typeof msg;
				} catch {
					return;
				}
				if (typeof msg.s === "number") this.#lastSeq = msg.s;
				if (msg.op === 10) {
					const hello = msg.d as { heartbeat_interval?: number };
					this.#startHeartbeat(hello.heartbeat_interval ?? 41250);
					if (this.#sessionId) this.#resume();
					else this.#identify();
					return;
				}
				if (msg.op === 1) {
					this.#sendOp(1, this.#lastSeq);
					return;
				}
				if (msg.op === 11) {
					this.#awaitingAck = false;
					return;
				}
				if (msg.op === 7) {
					ws.close(4004, "gateway requested reconnect");
					return;
				}
				if (msg.op === 9) {
					if (msg.d !== true) {
						this.#sessionId = "";
						this.#lastSeq = null;
					}
					ws.close(4009, "invalid session");
					return;
				}
				if (msg.op === 0 && msg.t === "READY") {
					const ready = msg.d as {
						user?: { id?: string };
						session_id?: string;
						resume_gateway_url?: string;
					};
					this.#selfId = ready.user?.id ?? "";
					this.#sessionId = ready.session_id ?? "";
					this.#applicationId = (ready as { application?: { id?: string } }).application?.id ?? this.#selfId;
					if (ready.resume_gateway_url) this.#resumeUrl = ready.resume_gateway_url;
					handshake = true;
					clearTimeout(handshakeTimer);
					this.#markConnected();
					void this.#registerSlashCommands();
					resolve();
					return;
				}
				if (msg.op === 0 && msg.t === "RESUMED") {
					handshake = true;
					clearTimeout(handshakeTimer);
					this.#markConnected();
					resolve();
					return;
				}
				if (msg.op === 0 && msg.t === "MESSAGE_CREATE") {
					void this.#handleMessage(msg.d as DiscordMessage).catch(() => {});
				}
				if (msg.op === 0 && msg.t === "INTERACTION_CREATE") {
					void this.#handleInteraction(msg.d as DiscordInteraction).catch(() => {});
				}
			};
			ws.onerror = () => {
				if (!handshake) {
					clearTimeout(handshakeTimer);
					reject(new Error("gateway connection failed"));
				}
			};
			ws.onclose = () => {
				clearTimeout(handshakeTimer);
				this.#stopHeartbeat();
				this.#socket = null;
				this.#state = "off";
				this.#detail = "disconnected";
				if (!this.#stopped) this.#scheduleReconnect();
			};
		});
	}

	#markConnected(): void {
		this.#reconnectAttempts = 0;
		this.#state = "connected";
		this.#detail = "connected";
	}

	#identify(): void {
		this.#sendOp(2, {
			token: this.#token,
			intents: DiscordChannel.INTENTS,
			properties: { os: "linux", browser: "musepi", device: "musepi" },
		});
	}

	#resume(): void {
		this.#sendOp(6, { token: this.#token, session_id: this.#sessionId, seq: this.#lastSeq });
	}

	#startHeartbeat(interval: number): void {
		this.#stopHeartbeat();
		this.#awaitingAck = false;
		this.#heartbeatTimer = setInterval(() => this.#beat(), interval);
		this.#heartbeatTimer.unref?.();
	}

	#stopHeartbeat(): void {
		if (this.#heartbeatTimer) {
			clearInterval(this.#heartbeatTimer);
			this.#heartbeatTimer = null;
		}
		this.#awaitingAck = false;
	}

	#beat(): void {
		if (this.#awaitingAck) {
			this.#socket?.close(4000, "heartbeat ack timeout");
			return;
		}
		this.#awaitingAck = true;
		this.#sendOp(1, this.#lastSeq);
	}

	#scheduleReconnect(): void {
		if (this.#stopped || this.#reconnectTimer) return;
		const wait = Math.min(1000 * 2 ** this.#reconnectAttempts, 60_000);
		this.#reconnectAttempts++;
		this.#state = "connecting";
		this.#detail = `reconnecting in ${Math.round(wait / 1000)}s…`;
		this.#reconnectTimer = setTimeout(() => {
			this.#reconnectTimer = null;
			void this.#connect().catch(err => {
				logger.warn("discord reconnect failed", { error: err instanceof Error ? err.message : String(err) });
				this.#scheduleReconnect();
			});
		}, wait);
		this.#reconnectTimer.unref?.();
	}

	#sendOp(op: number, d: unknown): void {
		const ws = this.#socket;
		if (!ws || ws.readyState !== WebSocket.OPEN) return;
		ws.send(JSON.stringify({ op, d }));
	}

	async #handleMessage(m: DiscordMessage): Promise<void> {
		if (!m.author || m.author.bot || m.author.id === this.#selfId) return;
		let from = m.channel_id ?? "unknown";
		if (m.guild_id && m.id && m.channel_id) {
			const threadId = await this.#ensureThread(m.channel_id, m.id, m.content ?? "MusePi");
			if (threadId) {
				this.#replyChannels.set(m.channel_id, threadId);
				from = threadId;
			}
		}
		const images: { data: string; mimeType: string }[] = [];
		const files: ChannelIncomingFile[] = [];
		const notes: string[] = [];
		for (const a of m.attachments ?? []) {
			if (!a.url) continue;
			const isImage = Boolean(a.content_type?.startsWith("image/"));
			const isAudio = Boolean(a.content_type?.startsWith("audio/"));
			try {
				const res = await fetch(a.url);
				if (!res.ok) {
					if (!isImage) notes.push(`📎 ${a.filename ?? "file"}`);
					continue;
				}
				const bytes = Buffer.from(await res.arrayBuffer());
				if (bytes.length > MAX_INCOMING_FILE_BYTES) {
					notes.push(`📎 ${a.filename ?? "file"}（超过 20MB，已跳过）`);
					continue;
				}
				if (isImage) {
					images.push({ data: bytes.toString("base64"), mimeType: a.content_type! });
				} else if (bytes.length > 0) {
					files.push({
						name: a.filename ?? (isAudio ? "voice.ogg" : "file"),
						data: bytes,
						kind: isAudio ? "audio" : "file",
						...(a.content_type ? { mimeType: a.content_type } : {}),
						...(typeof a.duration_secs === "number" ? { durationSec: a.duration_secs } : {}),
					});
				}
			} catch {
				if (!isImage) notes.push(`📎 ${a.filename ?? "file"}`);
			}
		}
		const body = notes.length > 0 ? [m.content ?? "", ...notes].filter(Boolean).join("\n") : (m.content ?? "");
		const parsedAt = m.timestamp ? Date.parse(m.timestamp) : Number.NaN;
		const chatType = m.guild_id ? "group" : "dm";
		const mentioned =
			chatType === "dm" || m.mention_everyone === true || (m.mentions ?? []).some(user => user.id === this.#selfId);
		await this.#onMessage?.(this.kind, from, body, images.length > 0 ? images : undefined, {
			messageId: m.id,
			...(m.author?.id ? { senderId: m.author.id } : {}),
			...(m.author?.username ? { senderName: m.author.username } : {}),
			...(Number.isFinite(parsedAt) ? { at: parsedAt } : {}),
			chatType,
			mentioned,
			...(from !== (m.channel_id ?? from) ? { threadId: from } : {}),
			...(files.length > 0 ? { files } : {}),
		});
	}

	async #registerSlashCommands(): Promise<void> {
		if (this.#commandsRegistered || !this.#applicationId) return;
		try {
			const res = await fetch(`${DiscordChannel.REST}/applications/${this.#applicationId}/commands`, {
				method: "PUT",
				headers: { Authorization: `Bot ${this.#token}`, "Content-Type": "application/json" },
				body: JSON.stringify(DISCORD_SLASH_COMMANDS),
			});
			if (res.ok) this.#commandsRegistered = true;
			else {
				logger.warn("discord slash command registration failed", {
					status: res.status,
					body: (await res.text().catch(() => "")).slice(0, 160),
				});
			}
		} catch (err) {
			logger.warn("discord slash command registration failed", {
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	async #handleInteraction(interaction: DiscordInteraction): Promise<void> {
		if (interaction.type === 1 && interaction.id && interaction.token) {
			await fetch(`${DiscordChannel.REST}/interactions/${interaction.id}/${interaction.token}/callback`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ type: 1 }),
			}).catch(() => {});
			return;
		}
		if (interaction.type === 3 && interaction.data?.custom_id) {
			const user = interaction.member?.user ?? interaction.user;
			if (user?.bot) return;
			const token = interaction.data.custom_id;
			const mapping = this.#actionTokens.get(token);
			this.#actionTokens.delete(token);
			let ackText = "Handled";
			if (mapping && interaction.channel_id) {
				const res = await this.#onActionCallback?.({
					kind: this.kind,
					from: interaction.channel_id,
					actionId: mapping.actionId,
					optionId: mapping.optionId,
					...(interaction.message?.id ? { messageId: interaction.message.id } : {}),
					...(user?.id ? { senderId: user.id } : {}),
					...(user?.username ? { senderName: user.username } : {}),
				});
				if (res?.ackText) ackText = res.ackText;
			}
			if (interaction.id && interaction.token) {
				await fetch(`${DiscordChannel.REST}/interactions/${interaction.id}/${interaction.token}/callback`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						type: 7,
						data: { content: ackText.slice(0, DiscordChannel.TEXT_CHUNK), components: [] },
					}),
				}).catch(() => {});
			}
			return;
		}
		if (interaction.type !== 2 || !interaction.data?.name) return;
		const user = interaction.member?.user ?? interaction.user;
		if (user?.bot) return;
		if (interaction.id && interaction.token) {
			await fetch(`${DiscordChannel.REST}/interactions/${interaction.id}/${interaction.token}/callback`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ type: 5 }),
			}).catch(() => {});
		}
		const from = interaction.channel_id ?? "unknown";
		const text = discordSlashToCommand(interaction.data.name, interaction.data.options);
		await this.#onMessage?.(this.kind, from, text, undefined, {
			messageId: interaction.id,
			...(user?.id ? { senderId: user.id } : {}),
			...(user?.username ? { senderName: user.username } : {}),
		});
		if (interaction.token) {
			await fetch(`${DiscordChannel.REST}/webhooks/${this.#applicationId}/${interaction.token}/messages/@original`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ content: "Working…" }),
			}).catch(() => {});
		}
	}

	async #ensureThread(channelId: string, messageId: string, name: string): Promise<string | null> {
		try {
			const res = await fetch(`${DiscordChannel.REST}/channels/${channelId}/messages/${messageId}/threads`, {
				method: "POST",
				headers: { Authorization: `Bot ${this.#token}`, "Content-Type": "application/json" },
				body: JSON.stringify({
					name: name.trim().slice(0, 80) || "MusePi",
					auto_archive_duration: 60,
				}),
			});
			if (!res.ok) return null;
			const data = (await res.json()) as { id?: string };
			return typeof data.id === "string" ? data.id : null;
		} catch {
			return null;
		}
	}

	async stop(): Promise<void> {
		this.#stopped = true;
		if (this.#reconnectTimer) {
			clearTimeout(this.#reconnectTimer);
			this.#reconnectTimer = null;
		}
		for (const timer of this.#typingTimers.values()) clearInterval(timer);
		this.#typingTimers.clear();
		this.#actionTokens.clear();
		this.#stopHeartbeat();
		this.#socket?.close();
		this.#socket = null;
		this.#sessionId = "";
		this.#resumeUrl = "";
		this.#lastSeq = null;
		this.#commandsRegistered = false;
		this.#replyChannels.clear();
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

	async openStream(opts: ChannelStreamOptions): Promise<ChannelStreamSession | null> {
		if (this.#state !== "connected") return null;
		const to = opts.threadId ?? this.#replyChannels.get(opts.to) ?? opts.to;
		const url = `${DiscordChannel.REST}/channels/${to}/messages`;
		let messageId: string | null = null;
		let lastSentAt = 0;

		return {
			update: async (fullText: string) => {
				const now = Date.now();
				if (messageId === null) {
					if (fullText.length < 24 && now - lastSentAt < 500) return;
					lastSentAt = now;
					const content = fullText.slice(0, DiscordChannel.TEXT_CHUNK);
					const body = opts.replyTo
						? JSON.stringify({ content, message_reference: { message_id: opts.replyTo } })
						: JSON.stringify({ content });
					const data = await this.#postMessage(url, body, "application/json").catch(() => null);
					if (typeof data?.id === "string") messageId = data.id;
					return;
				}
				if (now - lastSentAt < EDIT_THROTTLE_MS) return;
				lastSentAt = now;
				await this.editMessage(to, messageId, fullText.slice(0, DiscordChannel.TEXT_CHUNK)).catch(() => {});
			},
			finish: async (finalText: string) => {
				if (messageId === null) return false;
				const chunks = chunkText(finalText, DiscordChannel.TEXT_CHUNK);
				try {
					await this.editMessage(to, messageId, chunks[0] ?? finalText);
					for (const chunk of chunks.slice(1)) {
						await this.#postMessage(url, JSON.stringify({ content: chunk }), "application/json");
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
		const to = prompt.threadId ?? this.#replyChannels.get(prompt.to) ?? prompt.to;
		const url = `${DiscordChannel.REST}/channels/${to}/messages`;
		const buttons = prompt.options.map(option => {
			const token = `mp:${randomBytes(6).toString("hex")}`;
			if (this.#actionTokens.size >= MAX_ACTION_TOKENS) {
				const oldest = this.#actionTokens.keys().next().value;
				if (oldest !== undefined) this.#actionTokens.delete(oldest);
			}
			this.#actionTokens.set(token, { actionId: prompt.actionId, optionId: option.id });
			return {
				type: 2,
				style: option.style === "primary" ? 3 : option.style === "danger" ? 4 : 2,
				label: option.label.slice(0, 80),
				custom_id: token,
			};
		});
		const content = (
			prompt.body?.trim() ? `**${prompt.title}**\n${prompt.body.trim()}` : `**${prompt.title}**`
		).slice(0, DiscordChannel.TEXT_CHUNK);
		try {
			const data = await this.#postMessage(
				url,
				JSON.stringify({
					content,
					...(prompt.replyTo ? { message_reference: { message_id: prompt.replyTo } } : {}),
					components: [{ type: 1, components: buttons }],
				}),
				"application/json",
			);
			return typeof data?.id === "string" ? { messageId: data.id } : null;
		} catch (err) {
			logger.warn("discord action prompt send failed", {
				error: err instanceof Error ? err.message : String(err),
			});
			return null;
		}
	}

	async updateActionPrompt(to: string, messageId: string, statusText: string): Promise<void> {
		if (this.#state !== "connected") return;
		const target = this.#replyChannels.get(to) ?? to;
		const url = `${DiscordChannel.REST}/channels/${target}/messages/${messageId}`;
		await this.#requestMessage(
			url,
			"PATCH",
			JSON.stringify({ content: statusText.slice(0, DiscordChannel.TEXT_CHUNK), components: [] }),
			"application/json",
		).catch(() => {});
	}

	async editMessage(to: string, messageId: string, text: string): Promise<void> {
		if (this.#state !== "connected") throw new Error("discord channel not connected");
		const target = this.#replyChannels.get(to) ?? to;
		const url = `${DiscordChannel.REST}/channels/${target}/messages/${messageId}`;
		await this.#requestMessage(
			url,
			"PATCH",
			JSON.stringify({ content: text.slice(0, DiscordChannel.TEXT_CHUNK) }),
			"application/json",
		);
	}

	async recallMessage(to: string, messageId: string): Promise<void> {
		if (this.#state !== "connected") throw new Error("discord channel not connected");
		const target = this.#replyChannels.get(to) ?? to;
		const url = `${DiscordChannel.REST}/channels/${target}/messages/${messageId}`;
		await this.#requestMessage(url, "DELETE");
	}

	async send(payload: ChannelSendPayload): Promise<void> {
		if (this.#state !== "connected") throw new Error("discord channel not connected");
		const to = payload.threadId ?? (payload.to ? (this.#replyChannels.get(payload.to) ?? payload.to) : undefined);
		if (!to) throw new Error("discord send needs a target channel id");
		const url = `${DiscordChannel.REST}/channels/${to}/messages`;
		const replyTo = payload.replyTo;
		const chunks = chunkText(payload.text, DiscordChannel.TEXT_CHUNK);
		const images = payload.images ?? [];
		const files = payload.files ?? [];
		if (images.length > 0 || files.length > 0) {
			const form = new FormData();
			form.append("content", chunks[0] ?? "");
			for (const [idx, img] of images.entries()) {
				const ext = img.mimeType.split("/")[1]?.replace("jpeg", "jpg") ?? "png";
				form.append(
					`files[${idx}]`,
					new Blob([Buffer.from(img.data, "base64")], { type: img.mimeType }),
					`musepi-${Date.now()}-${idx}.${ext}`,
				);
			}
			for (const [idx, file] of files.entries()) {
				form.append(
					`files[${images.length + idx}]`,
					new Blob([Buffer.from(file.data, "base64")], { type: file.mimeType }),
					file.name,
				);
			}
			await this.#postMessage(url, form);
			for (const chunk of chunks.slice(1)) {
				await this.#postMessage(url, JSON.stringify({ content: chunk }), "application/json");
			}
			return;
		}
		for (const [idx, chunk] of chunks.entries()) {
			const body =
				idx === 0 && replyTo
					? JSON.stringify({ content: chunk, message_reference: { message_id: replyTo } })
					: JSON.stringify({ content: chunk });
			await this.#postMessage(url, body, "application/json");
		}
	}

	async #postMessage(
		url: string,
		body: string | FormData,
		contentType?: string,
	): Promise<Record<string, unknown> | null> {
		return this.#requestMessage(url, "POST", body, contentType);
	}

	async #requestMessage(
		url: string,
		method: "POST" | "PATCH" | "DELETE",
		body?: string | FormData,
		contentType?: string,
	): Promise<Record<string, unknown> | null> {
		const headers: Record<string, string> = { Authorization: `Bot ${this.#token}` };
		if (contentType) headers["Content-Type"] = contentType;
		for (let attempt = 0; attempt < 3; attempt++) {
			const res = await fetch(url, { method, headers, ...(body !== undefined ? { body } : {}) });
			if (res.ok) {
				if (res.status === 204) return null;
				const raw = await res.text().catch(() => "");
				if (!raw) return null;
				try {
					return JSON.parse(raw) as Record<string, unknown>;
				} catch {
					return null;
				}
			}
			const text = await res.text().catch(() => "");
			if (res.status === 429 && attempt < 2 && (body === undefined || typeof body === "string")) {
				await this.#sleep(this.#retryAfterMs(res, text));
				continue;
			}
			throw new Error(`discord ${method} failed: ${res.status} ${text.slice(0, 160)}`);
		}
		return null;
	}

	#retryAfterMs(res: Response, body: string): number {
		const header = Number(res.headers.get("retry-after"));
		if (Number.isFinite(header) && header > 0) return Math.min(header * 1000, 60_000);
		try {
			const parsed = JSON.parse(body) as { retry_after?: number };
			if (typeof parsed.retry_after === "number" && parsed.retry_after > 0) {
				return Math.min(parsed.retry_after * 1000, 60_000);
			}
		} catch {
			// Discord sometimes returns a non-JSON 429 body.
		}
		return 1_000;
	}

	#sleep(ms: number): Promise<void> {
		return new Promise(resolve => {
			const timer = setTimeout(resolve, ms);
			timer.unref?.();
		});
	}

	async startTyping(to: string): Promise<void> {
		if (this.#state !== "connected" || this.#typingTimers.has(to)) return;
		try {
			await this.#sendTyping(to);
			const timer = setInterval(() => void this.#sendTyping(to).catch(() => {}), DiscordChannel.TYPING_REFRESH_MS);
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

	async #sendTyping(to: string): Promise<void> {
		const res = await fetch(`${DiscordChannel.REST}/channels/${to}/typing`, {
			method: "POST",
			headers: { Authorization: `Bot ${this.#token}` },
		});
		if (!res.ok) throw new Error(`discord typing failed: ${res.status}`);
	}

	attach(host: ChannelHost): void {
		this.#onMessage = (kind, from, text, images, meta) => host.handleIncoming(kind, from, text, images, meta);
		this.#onActionCallback = host.handleActionCallback ? callback => host.handleActionCallback!(callback) : null;
	}

	log(message: string): void {
		logger.info(message);
	}
}
