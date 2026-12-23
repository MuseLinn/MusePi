import { logger } from "@musepi/pi-utils";
import { chunkText } from "./chunk";
import type { ChannelAdapter, ChannelHost, ChannelInboundSink, ChannelSendPayload, ChannelStatus } from "./types";

interface SlackEnvelope {
	envelope_id?: string;
	type?: string;
	payload?: {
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
		};
	};
}

/** Slack bot adapter over Socket Mode (`apps.connections.open`) so a desktop
 *  daemon needs no public Events URL. Replies stay in the assistant thread
 *  and can stream with `chat.startStream` / `appendStream` / `stopStream`. */
export class SlackChannel implements ChannelAdapter {
	readonly kind = "slack" as const;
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
	#lastThreads = new Map<string, string>();
	#lastTs = new Map<string, string>();
	#streams = new Map<string, { channel: string; ts: string }>();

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
		const event = envelope.payload?.event;
		if (!event || (event.type !== "message" && event.type !== "app_mention")) return;
		if (event.bot_id || event.subtype) return;
		const channel = event.channel;
		if (!channel || !event.text) return;
		const thread = event.thread_ts ?? event.ts;
		if (thread) this.#lastThreads.set(channel, thread);
		if (event.ts) this.#lastTs.set(channel, event.ts);
		const chatType = event.channel_type === "im" ? "dm" : "group";
		await this.#onMessage?.(this.kind, channel, event.text, undefined, {
			messageId: event.ts,
			...(event.user ? { senderId: event.user } : {}),
			...(thread ? { threadId: thread } : {}),
			chatType,
			mentioned: chatType === "dm" ? true : event.type === "app_mention",
		});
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
		if (this.#state !== "connected" || this.#streams.has(to)) return;
		const thread = this.#lastThreads.get(to);
		try {
			const started = await this.#api("chat.startStream", {
				channel: to,
				markdown_text: "Thinking…",
				...(thread ? { thread_ts: thread } : {}),
			});
			const ts = typeof started.ts === "string" ? started.ts : "";
			if (ts) this.#streams.set(to, { channel: to, ts });
			if (thread) {
				await this.#api("assistant.threads.setStatus", {
					channel_id: to,
					thread_ts: thread,
					status: "is thinking…",
				}).catch(() => {});
			}
		} catch {
			// Streaming is optional cosmetics.
		}
	}

	async stopTyping(to: string): Promise<void> {
		const stream = this.#streams.get(to);
		if (!stream) return;
		this.#streams.delete(to);
		await this.#api("chat.stopStream", { channel: stream.channel, ts: stream.ts }).catch(() => {});
		const thread = this.#lastThreads.get(to);
		if (thread) {
			await this.#api("assistant.threads.setStatus", {
				channel_id: to,
				thread_ts: thread,
				status: "",
			}).catch(() => {});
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
			config: {
				botToken: this.#botToken ? `••••${this.#botToken.slice(-4)}` : "",
				appToken: this.#appToken ? `••••${this.#appToken.slice(-4)}` : "",
			},
		};
	}

	attach(host: ChannelHost): void {
		this.#onMessage = (kind, from, text, images, meta) => host.handleIncoming(kind, from, text, images, meta);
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
