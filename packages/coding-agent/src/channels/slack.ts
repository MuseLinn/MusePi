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

interface SlackFile {
	name?: string;
	mimetype?: string;
	url_private_download?: string;
	url_private?: string;
}

interface SlackEnvelope {
	envelope_id?: string;
	type?: string;
	payload?: {
		type?: string;
		user?: { id?: string; username?: string; name?: string };
		channel?: { id?: string };
		message?: { ts?: string };
		actions?: { action_id?: string; value?: string }[];
		event?: {
			type?: string;
			subtype?: string;
			text?: string;
			channel?: string;
			user?: string;
			bot_id?: string;
			ts?: string;
			thread_ts?: string;
			channel_type?: string;
			files?: SlackFile[];
		};
	};
}

const SLACK_CAPABILITIES: ChannelCapabilities = {
	mode: "chat",
	streaming: "native-card",
	interactiveActions: "buttons",
	messageMutation: { edit: true, recall: true },
	threads: true,
	inbound: { images: true, files: true, voice: true },
	outbound: { markdown: true, images: true, files: true },
};

const SLACK_STREAM_THROTTLE_MS = 500;

/** Slack bot adapter over Socket Mode (`apps.connections.open`) so a desktop
 *  daemon needs no public Events URL. Supports native streaming
 *  (`chat.startStream` / `appendStream` / `stopStream` with edit fallback),
 *  Block Kit interactive button actions, inbound `file_share` attachments,
 *  assistant thread status, and message edit/recall. */
export class SlackChannel implements ChannelAdapter {
	readonly kind = "slack" as const;
	readonly capabilities: ChannelCapabilities = SLACK_CAPABILITIES;
	static readonly API = "https://slack.com/api";
	static readonly TEXT_CHUNK = 3000;
	#botToken = "";
	#appToken = "";
	#state: ChannelStatus["state"] = "off";
	#detail: string | undefined;
	#socket: WebSocket | null = null;
	#stopped = false;
	#reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	#onMessage: ChannelInboundSink | null = null;
	#onActionCallback: ((callback: ChannelActionCallback) => Promise<{ ackText?: string } | void>) | null = null;
	#lastThreads = new Map<string, string>();
	#lastTs = new Map<string, string>();

	async configure(config: Record<string, unknown>): Promise<void> {
		this.#botToken =
			typeof config.botToken === "string" ? config.botToken : typeof config.token === "string" ? config.token : "";
		this.#appToken = typeof config.appToken === "string" ? config.appToken : "";
	}

	async start(): Promise<void> {
		if (!this.#botToken || !this.#appToken) {
			this.#state = "error";
			this.#detail = "missing botToken/appToken — configure the channel first";
			throw new Error(this.#detail);
		}
		this.#stopped = false;
		this.#state = "connecting";
		this.#detail = "connecting…";
		await this.#connect();
	}

	async #connect(): Promise<void> {
		const opened = await this.#api("apps.connections.open", {}, this.#appToken);
		const url = typeof opened.url === "string" ? opened.url : "";
		if (!url) throw new Error("slack apps.connections.open returned no url");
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
				void this.#handleFrame(String(event.data)).catch(() => {});
			};
			ws.onerror = () => {
				if (!settled) {
					settled = true;
					reject(new Error("slack socket mode connection failed"));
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
				logger.warn("slack reconnect failed", { error: err instanceof Error ? err.message : String(err) });
				this.#scheduleReconnect();
			});
		}, 2000);
		this.#reconnectTimer.unref?.();
	}

	async #handleFrame(raw: string): Promise<void> {
		let envelope: SlackEnvelope;
		try {
			envelope = JSON.parse(raw) as SlackEnvelope;
		} catch {
			return;
		}
		if (envelope.envelope_id && this.#socket?.readyState === 1) {
			this.#socket.send(JSON.stringify({ envelope_id: envelope.envelope_id }));
		}
		if (envelope.type === "disconnect") {
			this.#socket?.close();
			return;
		}
		if (envelope.type === "interactive" && envelope.payload?.type === "block_actions") {
			await this.#handleBlockActions(envelope.payload);
			return;
		}
		const event = envelope.payload?.event;
		if (!event || (event.type !== "message" && event.type !== "app_mention")) return;
		if (event.bot_id) return;
		if (event.subtype && event.subtype !== "file_share") return;
		const channel = event.channel;
		if (!channel) return;

		const images: { data: string; mimeType: string }[] = [];
		const files: ChannelIncomingFile[] = [];
		const notes: string[] = [];
		for (const f of event.files ?? []) {
			const url = f.url_private_download ?? f.url_private;
			if (!url) continue;
			const mime = f.mimetype ?? "";
			const isImage = mime.startsWith("image/");
			const isAudio = mime.startsWith("audio/");
			try {
				const res = await fetch(url, { headers: { Authorization: `Bearer ${this.#botToken}` } });
				if (!res.ok) {
					notes.push(`📎 ${f.name ?? "file"}`);
					continue;
				}
				const bytes = Buffer.from(await res.arrayBuffer());
				if (bytes.length === 0 || bytes.length > MAX_INCOMING_FILE_BYTES) {
					notes.push(`📎 ${f.name ?? "file"}`);
					continue;
				}
				if (isImage) {
					images.push({ data: bytes.toString("base64"), mimeType: mime });
				} else {
					files.push({
						name: f.name ?? (isAudio ? "voice.mp3" : "file"),
						data: bytes,
						kind: isAudio ? "audio" : "file",
						...(mime ? { mimeType: mime } : {}),
					});
				}
			} catch {
				notes.push(`📎 ${f.name ?? "file"}`);
			}
		}

		const textParts = [event.text ?? "", ...notes].filter(s => s.trim().length > 0);
		const text = textParts.join("\n");
		if (!text.trim() && images.length === 0 && files.length === 0) return;
		const thread = event.thread_ts ?? event.ts;
		if (thread) this.#lastThreads.set(channel, thread);
		if (event.ts) this.#lastTs.set(channel, event.ts);
		const chatType = event.channel_type === "im" ? "dm" : "group";
		await this.#onMessage?.(this.kind, channel, text, images.length > 0 ? images : undefined, {
			messageId: event.ts,
			...(event.user ? { senderId: event.user } : {}),
			...(thread ? { threadId: thread } : {}),
			chatType,
			mentioned: chatType === "dm" ? true : event.type === "app_mention",
			...(files.length > 0 ? { files } : {}),
		});
	}

	async #handleBlockActions(payload: NonNullable<SlackEnvelope["payload"]>): Promise<void> {
		const action = payload.actions?.[0];
		const channelId = payload.channel?.id ?? "";
		const messageTs = payload.message?.ts ?? "";
		if (!action?.value || !channelId) return;
		let parsed: { musepiActionId?: unknown; optionId?: unknown };
		try {
			parsed = JSON.parse(action.value) as typeof parsed;
		} catch {
			return;
		}
		if (typeof parsed.musepiActionId !== "string" || typeof parsed.optionId !== "string") return;
		const res = await this.#onActionCallback?.({
			kind: this.kind,
			from: channelId,
			actionId: parsed.musepiActionId,
			optionId: parsed.optionId,
			...(messageTs ? { messageId: messageTs } : {}),
			...(payload.user?.id ? { senderId: payload.user.id } : {}),
			...(payload.user?.name || payload.user?.username
				? { senderName: payload.user.name ?? payload.user.username }
				: {}),
		});
		if (messageTs) {
			await this.updateActionPrompt(channelId, messageTs, res?.ackText ?? "Handled").catch(() => {});
		}
	}

	async openStream(opts: ChannelStreamOptions): Promise<ChannelStreamSession | null> {
		if (this.#state !== "connected") return null;
		const thread = opts.threadId ?? this.#lastThreads.get(opts.to);
		let mode: "native" | "edit" | null = null;
		let ts: string | null = null;
		let lastSentAt = 0;
		let buffered = "";

		const ensureStarted = async (initialText: string): Promise<boolean> => {
			if (mode !== null && ts !== null) return true;
			try {
				const started = await this.#api("chat.startStream", {
					channel: opts.to,
					markdown_text: initialText,
					...(thread ? { thread_ts: thread } : {}),
				});
				const streamTs = typeof started.ts === "string" ? started.ts : "";
				if (streamTs) {
					mode = "native";
					ts = streamTs;
					return true;
				}
			} catch {
				// Fall back to postMessage + chat.update.
			}
			try {
				const posted = await this.#api("chat.postMessage", {
					channel: opts.to,
					text: initialText.slice(0, SlackChannel.TEXT_CHUNK),
					...(thread ? { thread_ts: thread } : {}),
				});
				const msgTs = typeof posted.ts === "string" ? posted.ts : "";
				if (!msgTs) return false;
				mode = "edit";
				ts = msgTs;
				return true;
			} catch {
				return false;
			}
		};

		return {
			update: async (fullText: string, delta: string) => {
				buffered += delta;
				const now = Date.now();
				if (mode === null) {
					if (fullText.length < 16 && now - lastSentAt < 400) return;
					lastSentAt = now;
					const ok = await ensureStarted(fullText);
					if (ok) buffered = "";
					return;
				}
				if (now - lastSentAt < SLACK_STREAM_THROTTLE_MS) return;
				lastSentAt = now;
				if (mode === "native" && ts) {
					const chunk = buffered;
					buffered = "";
					if (chunk) {
						await this.#api("chat.appendStream", { channel: opts.to, ts, markdown_text: chunk }).catch(() => {});
					}
				} else if (mode === "edit" && ts) {
					buffered = "";
					await this.editMessage(opts.to, ts, fullText.slice(0, SlackChannel.TEXT_CHUNK)).catch(() => {});
				}
			},
			finish: async (finalText: string) => {
				if (mode === null || ts === null) return false;
				if (mode === "native") {
					if (buffered) {
						await this.#api("chat.appendStream", { channel: opts.to, ts, markdown_text: buffered }).catch(
							() => {},
						);
						buffered = "";
					}
					await this.#api("chat.stopStream", { channel: opts.to, ts }).catch(() => {});
					return true;
				}
				const chunks = chunkText(finalText, SlackChannel.TEXT_CHUNK);
				try {
					await this.editMessage(opts.to, ts, chunks[0] ?? finalText);
					for (const chunk of chunks.slice(1)) {
						await this.#api("chat.postMessage", {
							channel: opts.to,
							text: chunk,
							...(thread ? { thread_ts: thread } : {}),
						});
					}
					return true;
				} catch {
					return false;
				}
			},
			abort: async (reasonText?: string) => {
				if (mode === "native" && ts) {
					if (reasonText) {
						await this.#api("chat.appendStream", {
							channel: opts.to,
							ts,
							markdown_text: `\n\n${reasonText}`,
						}).catch(() => {});
					}
					await this.#api("chat.stopStream", { channel: opts.to, ts }).catch(() => {});
				} else if (mode === "edit" && ts && reasonText) {
					await this.editMessage(opts.to, ts, reasonText).catch(() => {});
				}
			},
		};
	}

	async sendActionPrompt(prompt: ChannelActionPrompt): Promise<ChannelSentMessage | null> {
		if (this.#state !== "connected") return null;
		const thread = prompt.threadId ?? this.#lastThreads.get(prompt.to);
		const text = prompt.body?.trim() ? `*${prompt.title}*\n${prompt.body.trim()}` : `*${prompt.title}*`;
		const elements = prompt.options.map(option => ({
			type: "button",
			action_id: `musepi_${option.id}`,
			text: { type: "plain_text", text: option.label.slice(0, 75) },
			value: JSON.stringify({ musepiActionId: prompt.actionId, optionId: option.id }),
			...(option.style === "primary" ? { style: "primary" } : option.style === "danger" ? { style: "danger" } : {}),
		}));
		try {
			const res = await this.#api("chat.postMessage", {
				channel: prompt.to,
				text,
				...(thread ? { thread_ts: thread } : {}),
				blocks: [
					{ type: "section", text: { type: "mrkdwn", text } },
					{ type: "actions", elements },
				],
			});
			const ts = typeof res.ts === "string" ? res.ts : "";
			return ts ? { messageId: ts } : null;
		} catch (err) {
			logger.warn("slack action prompt send failed", {
				error: err instanceof Error ? err.message : String(err),
			});
			return null;
		}
	}

	async updateActionPrompt(to: string, messageId: string, statusText: string): Promise<void> {
		if (this.#state !== "connected") return;
		await this.#api("chat.update", {
			channel: to,
			ts: messageId,
			text: statusText,
			blocks: [{ type: "section", text: { type: "mrkdwn", text: statusText } }],
		}).catch(() => {});
	}

	async editMessage(to: string, messageId: string, text: string): Promise<void> {
		if (this.#state !== "connected") throw new Error("slack channel not connected");
		await this.#api("chat.update", { channel: to, ts: messageId, text });
	}

	async recallMessage(to: string, messageId: string): Promise<void> {
		if (this.#state !== "connected") throw new Error("slack channel not connected");
		await this.#api("chat.delete", { channel: to, ts: messageId });
	}

	async send(payload: ChannelSendPayload): Promise<void> {
		if (this.#state !== "connected") throw new Error("slack channel not connected");
		const to = payload.to;
		if (!to) throw new Error("slack send needs a target channel id");
		const thread = payload.threadId ?? this.#lastThreads.get(to);
		for (const chunk of chunkText(payload.text, SlackChannel.TEXT_CHUNK)) {
			await this.#api("chat.postMessage", {
				channel: to,
				text: chunk,
				...(thread ? { thread_ts: thread } : {}),
			});
		}
	}

	async startTyping(to: string): Promise<void> {
		if (this.#state !== "connected") return;
		const thread = this.#lastThreads.get(to);
		if (!thread) return;
		await this.#api("assistant.threads.setStatus", {
			channel_id: to,
			thread_ts: thread,
			status: "is thinking…",
		}).catch(() => {});
	}

	async stopTyping(to: string): Promise<void> {
		const thread = this.#lastThreads.get(to);
		if (!thread) return;
		await this.#api("assistant.threads.setStatus", {
			channel_id: to,
			thread_ts: thread,
			status: "",
		}).catch(() => {});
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
				botToken: this.#botToken ? `••••${this.#botToken.slice(-4)}` : "",
				appToken: this.#appToken ? `••••${this.#appToken.slice(-4)}` : "",
			},
		};
	}

	attach(host: ChannelHost): void {
		this.#onMessage = (kind, from, text, images, meta) => host.handleIncoming(kind, from, text, images, meta);
		this.#onActionCallback = host.handleActionCallback ? callback => host.handleActionCallback!(callback) : null;
	}

	async #api(method: string, body: Record<string, unknown>, token = this.#botToken): Promise<Record<string, unknown>> {
		const res = await fetch(`${SlackChannel.API}/${method}`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" },
			body: JSON.stringify(body),
		});
		const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
		if (!res.ok || data.ok === false) {
			throw new Error(`slack ${method} failed: ${String(data.error ?? res.status)}`);
		}
		return data;
	}
}
