/** Bot/notification channels for MusePi daemon (CollabDialog "use bot
 *  channel" + task-completion pushes).
 *
 * Kind-agnostic adapter contract: each channel implements connect/disconnect/
 * send and reports a status. Incoming IM messages flow through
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

export type ChannelCapability = "chat" | "push-only";

export interface ChannelStatus {
	kind: ChannelKind;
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
	/** Config snapshot for the GUI (secrets masked). */
	config: Record<string, unknown>;
}

export interface ChannelAdapter {
	readonly kind: ChannelKind;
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
	/** True when a group message @mentioned this bot. */
	mentioned?: boolean;
	/** Forum topic, Discord/Slack thread, or Feishu thread id. */
	threadId?: string;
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
				/** Merge runtime-acquired credentials (wechat QR bot_token) into
				 *  the persisted config WITHOUT touching a running adapter. */
				persistRuntimeConfig(kind: ChannelKind, patch: Record<string, unknown>): void;
			}) => ChannelAdapter
		>
	>;
}
