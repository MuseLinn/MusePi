/** Bot/notification channels for MusePi daemon (CollabDialog "use bot
 *  channel" + task-completion pushes).
 *
 * Kind-agnostic adapter contract: each channel implements connect/disconnect/
 * send, reports status + normalized capabilities, and optionally participates
 * in real-time streaming, clickable interactive actions, message edits/recalls,
 * inbound files/voice, and platform events. Incoming IM messages flow through
 * ChannelCommandHandler (/help /new /list /stop …), which the daemon wires to
 * its session operations. Huawei today-screen is push-only (task results). */

export type ChannelKind =
	| "wechat"
	| "discord"
	| "huawei-today"
	| "feishu"
	| "lark"
	| "telegram"
	| "slack"
	| "wecom"
	| "dingtalk"
	| "qq";

/** Extract the base platform key from a single- or multi-instance channel id
 *  (e.g. `feishu#2` → `feishu`, `wechat` → `wechat`). */
export function channelPlatformOf(kindOrId: string): string {
	const idx = kindOrId.indexOf("#");
	return idx > 0 ? kindOrId.slice(0, idx) : kindOrId;
}

export type ChannelCapability = "chat" | "push-only";

export type ChannelStreamingMode = "native-card" | "draft" | "edit" | "none";

export type ChannelInteractiveMode = "buttons" | "text-fallback" | "none";

/** Normalized cross-platform capability descriptor surfaced by every adapter
 *  and returned via `channels.list` so clients can render accurate controls
 *  and badges without hardcoding per-kind assumptions. */
export interface ChannelCapabilities {
	mode: ChannelCapability;
	streaming: ChannelStreamingMode;
	interactiveActions: ChannelInteractiveMode;
	messageMutation: { edit: boolean; recall: boolean };
	threads: boolean;
	inbound: {
		images: boolean;
		files: boolean;
		voice: boolean;
		reactions?: boolean;
		comments?: boolean;
	};
	outbound: {
		markdown: boolean;
		images: boolean;
		files: boolean;
	};
}

/** Conservative fallback capability descriptor for third-party/legacy channel
 *  plugins that do not yet declare `adapter.capabilities`. */
export function defaultChannelCapabilities(
	kind: string,
	mode: ChannelCapability = kind === "huawei-today" ? "push-only" : "chat",
): ChannelCapabilities {
	if (mode === "push-only") {
		return {
			mode: "push-only",
			streaming: "none",
			interactiveActions: "none",
			messageMutation: { edit: false, recall: false },
			threads: false,
			inbound: { images: false, files: false, voice: false },
			outbound: { markdown: true, images: false, files: false },
		};
	}
	return {
		mode: "chat",
		streaming: "none",
		interactiveActions: "text-fallback",
		messageMutation: { edit: false, recall: false },
		threads: false,
		inbound: { images: false, files: false, voice: false },
		outbound: { markdown: false, images: false, files: false },
	};
}

export interface ChannelStatus {
	/** Instance identifier (`feishu`, `feishu#2`, `wechat`, …). */
	kind: ChannelKind;
	/** Underlying platform key (`feishu`, `wechat`, …). Defaults to `channelPlatformOf(kind)`. */
	platform?: string;
	/** Optional user-facing account label (e.g. "研发飞书", "个人微信"). */
	label?: string;
	state: "off" | "connecting" | "connected" | "waiting_scan" | "error";
	/** Human-readable detail (e.g. "waiting for QR scan", error message). */
	detail?: string;
	/** Optional owning bot id: when set, inbound IM messages route to this bot's
	 *  session (persona, memory, tools, permissions) instead of a generic session. */
	botId?: string;
	/** Whether this channel has a saved configuration or is currently active. */
	configured?: boolean;
	/** `chat` is bidirectional IM; `push-only` never receives user messages. */
	capability?: ChannelCapability;
	/** Normalized platform capability matrix for GUI badges and runtime gating. */
	capabilities?: ChannelCapabilities;
	/** Config snapshot for the GUI (secrets masked). */
	config: Record<string, unknown>;
}

/** Options passed to `adapter.openStream(opts)` when starting a live reply. */
export interface ChannelStreamOptions {
	to: string;
	replyTo?: string;
	threadId?: string;
}

/** Live streaming reply handle returned by `adapter.openStream()`.
 *  `finish()` returns `true` when the final answer has already been delivered
 *  through the stream (so the daemon skips a duplicate `send()`), or `false`
 *  when the transport is ephemeral (e.g. Telegram DM draft) or failed and the
 *  caller should fall back to `send()`. */
export interface ChannelStreamSession {
	update(fullText: string, delta: string): Promise<void>;
	finish(finalText: string): Promise<boolean>;
	abort(reasonText?: string): Promise<void>;
}

export interface ChannelActionOption {
	id: string;
	label: string;
	style?: "primary" | "danger" | "default";
}

export interface ChannelActionPrompt {
	to: string;
	actionId: string;
	title: string;
	body?: string;
	options: ChannelActionOption[];
	replyTo?: string;
	threadId?: string;
}

export interface ChannelSentMessage {
	messageId: string;
}

export interface ChannelActionCallback {
	kind: string;
	from: string;
	actionId: string;
	optionId: string;
	messageId?: string;
	senderId?: string;
	senderName?: string;
}

export interface ChannelIncomingFile {
	name: string;
	mimeType?: string;
	data: Buffer;
	kind: "file" | "audio";
	durationSec?: number;
	transcript?: string;
}

export type ChannelPlatformEvent =
	| {
			kind: string;
			type: "bot_added";
			chatId: string;
			senderId?: string;
			botName?: string;
	  }
	| {
			kind: string;
			type: "reaction";
			chatId?: string;
			messageId: string;
			senderId?: string;
			emoji: string;
			action: "added" | "removed";
	  }
	| {
			kind: string;
			type: "comment";
			fileToken: string;
			fileType: string;
			commentId: string;
			replyId?: string;
			senderId?: string;
			mentionedBot: boolean;
			at?: number;
	  };

export interface ChannelAdapter {
	readonly kind: ChannelKind;
	readonly capabilities?: ChannelCapabilities;
	/** Start (idempotent). Resolves once connected; throws on failure. */
	start(): Promise<void>;
	/** Stop (idempotent). */
	stop(): Promise<void>;
	/** Send a text message through the channel (IM) or push a result (today). */
	send(payload: ChannelSendPayload): Promise<void>;
	status(): ChannelStatus;
	/** Update configuration (persisted by the registry) and reconnect. */
	configure(config: Record<string, unknown>): Promise<void>;
	/** Optional: wire the incoming-message router (IM channels). Called once
	 *  when the registry constructs the adapter. */
	attach?(host: ChannelHost): void;
	/** Optional: native "typing…" indicator (wechat iLink sendtyping; Telegram
	 *  sendChatAction). Daemon starts it when a channel prompt is dispatched
	 *  into a session and stops it when the reply is pushed back. */
	startTyping?(to: string): Promise<void>;
	stopTyping?(to: string): Promise<void>;
	/** Optional: open a live streaming reply (native card / draft / message edit). */
	openStream?(opts: ChannelStreamOptions): Promise<ChannelStreamSession | null>;
	/** Optional: send an interactive button card (approval / choice prompt). */
	sendActionPrompt?(prompt: ChannelActionPrompt): Promise<ChannelSentMessage | null>;
	/** Optional: settle a previously sent interactive card (remove buttons, show result). */
	updateActionPrompt?(to: string, messageId: string, statusText: string): Promise<void>;
	/** Optional: edit a previously sent bot message in place. */
	editMessage?(to: string, messageId: string, text: string): Promise<void>;
	/** Optional: recall/delete a previously sent bot message. */
	recallMessage?(to: string, messageId: string): Promise<void>;
}

export interface ChannelSendPayload {
	/** IM: chat/target id; today-screen: ignored (push to the bound account). */
	to?: string;
	text: string;
	/** Markdown body (today-screen renders it; IM falls back to plain text). */
	markdown?: string;
	/** Task-result semantics for today-screen cards. */
	taskName?: string;
	taskResult?: string;
	/** IM: the platform id of the inbound message this reply answers. Quoting
	 *  the exact message beats quoting "whatever arrived last" — in a busy group
	 *  chat the answer otherwise hangs under an unrelated line. */
	replyTo?: string;
	/** IM: forum topic / thread / Slack thread_ts to keep the reply in. */
	threadId?: string;
	/** Image attachments (base64 data) — Discord sends them as message
	 *  attachments; WeChat uploads them to its CDN (AES-128-ECB) and sends
	 *  IMAGE items. */
	images?: { data: string; mimeType: string }[];
	/** File attachments (base64 data) — Discord multipart; WeChat CDN
	 *  FILE items (media_type=3). */
	files?: { name: string; data: string; mimeType: string }[];
}

/** An incoming IM message's image attachments (base64, decoded by the
 *  adapter — WeChat CDN bytes are AES-128-ECB decrypted; Discord downloads
 *  its attachment URLs). */
export interface ChannelIncomingImage {
	data: string;
	mimeType: string;
}

/** Everything about an inbound message that is not its content: the
 *  platform message id (quoted replies / replay dedupe), the sender, a
 *  self-flag for loop protection, and the platform timestamp. */
export interface ChannelIncomingMeta {
	messageId?: string;
	senderId?: string;
	senderName?: string;
	/** True when the platform says the bot itself sent the message. */
	fromSelf?: boolean;
	/** Platform timestamp of the message (epoch ms). */
	at?: number;
	/** DM vs group/guild/channel. Missing means DM. */
	chatType?: "dm" | "group";
	/** Platform-specific chat mode (`topic` for Feishu topic groups). */
	chatMode?: "p2p" | "group" | "topic";
	/** True when a group message @mentioned this bot. */
	mentioned?: boolean;
	/** Forum topic, Discord/Slack thread, or Feishu thread id. */
	threadId?: string;
	/** Downloaded non-image attachments (files & voice/audio notes). */
	files?: ChannelIncomingFile[];
	/** Origin event category (`comment` for Feishu doc comments). */
	eventType?: "message" | "comment";
}

/** The adapter-side callback shape (what `attach()` installs). Declared here so
 *  every adapter forwards the same five arguments — a shorter signature
 *  silently swallowed the message id. */
export type ChannelInboundSink = (
	kind: string,
	from: string,
	text: string,
	images?: ChannelIncomingImage[],
	meta?: ChannelIncomingMeta,
) => Promise<void>;

export interface ChannelHost {
	/** Route an incoming IM message: parse /commands, answer, bind chats.
	 *  `kind` identifies the transport so replies route back through it.
	 *  `images` ride along and are forwarded to the bound session; `meta`
	 *  carries the message id so the reply can quote it. */
	handleIncoming(
		kind: string,
		from: string,
		text: string,
		images?: ChannelIncomingImage[],
		meta?: ChannelIncomingMeta,
	): Promise<void>;
	/** Route a click on an interactive button card (approval / choice). */
	handleActionCallback?(callback: ChannelActionCallback): Promise<{ ackText?: string } | void>;
	/** Route non-message platform events (doc comment, reaction, bot added). */
	handlePlatformEvent?(event: ChannelPlatformEvent): Promise<void>;
}

export interface ChannelRegistryOptions {
	configPath: string;
	host: ChannelHost;
	/** Factory map: kind → adapter (lazily constructed per kind). The
	 *  registry instance is passed for status/host access; the interface
	 *  stays minimal to avoid a circular type import. */
	factories: Partial<
		Record<
			ChannelKind,
			(registry: {
				host: ChannelHost;
				/** Instance identifier for multi-account adapters (e.g. `wechat#2`). */
				instanceId?: string;
				/** Merge runtime-acquired credentials (wechat QR bot_token) into
				 *  the persisted config WITHOUT touching a running adapter. */
				persistRuntimeConfig(kind: ChannelKind, patch: Record<string, unknown>): void;
			}) => ChannelAdapter
		>
	>;
}
