import type { ChannelAccess } from "./access";
import type { ChannelHost, ChannelIncomingMeta } from "./types";

/** Originating IM channel metadata forwarded alongside inbound prompts. */
export interface ChannelMessageOrigin {
	kind: string;
	chatType?: "dm" | "group";
	senderName?: string;
	senderId?: string;
}

/** Session operations the daemon injects into the command handler. */
export interface ChannelOps {
	listSessions(): Promise<{ id: string; title: string }[]>;
	/** Start a new session, optionally with an opening prompt and originating channel kind. */
	startSession(prompt?: string, kind?: string, origin?: ChannelMessageOrigin): Promise<string>;
	/** Optional: when a channel is owned by a specific bot role, resolve that bot's
	 *  existing active session so unbound IM messages land directly in the bot's thread. */
	resolveBotSession?(kind: string): Promise<string | null>;
	stopSession(id: string): Promise<void>;
	currentSessionId(): string | null;
	/** Send a plain prompt to a live session (images = base64 attachments). */
	sendPrompt(
		sessionId: string,
		text: string,
		images?: { data: string; mimeType: string }[],
		origin?: ChannelMessageOrigin,
	): Promise<void>;
	/** Native "typing…" indicator toward every peer bound to this session
	 *  (no-op for adapters without one). The daemon stops it when the agent
	 *  reply is pushed back (server #pushChannelReplies). */
	startTyping?(sessionId: string): void;
	/** Resolve a pending tool approval from an IM reply (`1` / `2`). Returns
	 *  true when the prompt was settled here, false if already handled. */
	resolveApproval?(sessionId: string, requestId: string, approved: boolean): boolean;
}

/** Serializable chat↔session binding snapshot (daemon persists it to disk so
 *  a plain text message still routes after a daemon restart). */
export interface ChannelBindingSnapshot {
	bindings: Record<string, string>;
}

type Lang = "zh" | "en";
/** Per-channel reply language: Chinese-market channels answer in Chinese,
 *  the rest keep the original English surface (same strings the GUI shows). */
function langOf(kind: string): Lang {
	switch (kind) {
		case "wechat":
		case "feishu":
		case "lark":
		case "huawei-today":
		case "wecom":
		case "dingtalk":
		case "qq":
			return "zh";
		default:
			return "en";
	}
}

interface MsgTable {
	help: string;
	noSessionToStop: string;
	noSuchSession(id: string): string;
	usageSwitch: string;
	newBound(short: string, withPrompt: boolean): string;
	bound(short: string): string;
	stopped(short: string): string;
	nowNeedsBinding: string;
	sendFailed(msg: string): string;
	/** Turn ended with stopReason aborted — the user is still waiting. */
	aborted: string;
	/** Turn ended with stopReason error / no reply at all. */
	failed(reason: string): string;
	unknown(cmd: string): string;
	untitled: string;
	currentMark: string;
}

const MESSAGES: Record<Lang, MsgTable> = {
	zh: {
		help: "命令一览：\n/new <prompt> — 新建会话\n/list — 会话列表\n/switch <序号|id> — 绑定会话\n/stop [序号|id] — 停止会话\n/now <text> — 向绑定会话发消息\n直接发文本 — 发给绑定的会话（未绑定会自动新建）",
		noSessionToStop: "没有可停止的会话。",
		noSuchSession: (id: string) => `没有会话 ${id}，/list 查看序号。`,
		usageSwitch: "用法：/switch <序号|id>",
		newBound: (short: string, withPrompt: boolean) =>
			withPrompt ? `已新建会话 ${short} 并绑定，正在处理…` : `已新建会话 ${short} 并绑定，直接发文本即可。`,
		bound: (short: string) => `已绑定会话 ${short}`,
		stopped: (short: string) => `已停止会话 ${short}`,
		nowNeedsBinding: "/now <text> — 需要先绑定会话（/switch 或直接发文本）",
		sendFailed: (msg: string) => `发送失败：${msg}`,
		aborted: "⏹ 这一轮已中止。",
		failed: (reason: string) => (reason ? `❌ 任务失败：${reason}` : "❌ 任务失败。"),
		unknown: (cmd: string) => `未知命令 ${cmd}。/help 查看命令。`,
		untitled: "（未命名）",
		currentMark: "▶",
	},
	en: {
		help: "/new <prompt> — new session\n/list — sessions\n/switch <ordinal|id> — bind session\n/stop [ordinal|id] — stop session\n/now <text> — prompt bound session\nplain text — prompt bound session (auto-creates one when unbound)",
		noSessionToStop: "No session to stop.",
		noSuchSession: (id: string) => `No session ${id}. /list to see ordinals.`,
		usageSwitch: "usage: /switch <ordinal|sessionId>",
		newBound: (short: string, withPrompt: boolean) =>
			withPrompt
				? `New session ${short} bound — working on it…`
				: `New session ${short} bound. Send text to prompt it.`,
		bound: (short: string) => `Bound to ${short}`,
		stopped: (short: string) => `Stopped ${short}`,
		nowNeedsBinding: "/now <text> — needs a bound session (/switch or send plain text)",
		sendFailed: (msg: string) => `send failed: ${msg}`,
		aborted: "⏹ This turn was aborted.",
		failed: (reason: string) => (reason ? `❌ Run failed: ${reason}` : "❌ Run failed."),
		unknown: (cmd: string) => `Unknown command ${cmd}. /help`,
		untitled: "(untitled)",
		currentMark: "▶",
	},
};

/** Localized turn-failure note (a channel peer is waiting on the other end —
 *  an aborted or errored run must say so instead of leaving them in silence). */
export function channelFailureText(kind: string, stop: "aborted" | "error", reason?: string): string {
	const m = MESSAGES[langOf(kind)];
	return stop === "aborted" ? m.aborted : m.failed(reason ?? "");
}

/** Parse a concise IM reply answering a pending numbered tool approval. */
function parseImApprovalReply(text: string): boolean | null {
	const normalized = text.trim().toLowerCase();
	if (
		normalized === "1" ||
		normalized === "允许" ||
		normalized === "批准" ||
		normalized === "allow" ||
		normalized === "yes"
	) {
		return true;
	}
	if (
		normalized === "2" ||
		normalized === "拒绝" ||
		normalized === "deny" ||
		normalized === "no" ||
		normalized === "reject"
	) {
		return false;
	}
	return null;
}

/** Short display id: full session ids are untypeable on a phone keyboard. */
function shortId(id: string): string {
	return id.length > 8 ? id.slice(0, 8) : id;
}

/** Chat ↔ session command router (Proma bridge-command-handler pattern,
 *  musepi-flavoured: no workspace/model switching — sessions only).
 *
 *  `/help /new [prompt] /list /stop [ordinal|id] /switch <ordinal|id> /now <text>`
 *  Bare text routes to the bound session; unbound text auto-creates and binds
 *  one (Telegram-DM parity: the first message already gets an answer).
 *  Bindings are keyed per channel+sender and persisted via the daemon so they
 *  survive a restart. */
export class ChannelCommandHandler implements ChannelHost {
	readonly #ops: ChannelOps;
	readonly #replyFn: (kind: string, from: string, text: string) => Promise<void>;
	/** `${kind}:${from}` → sessionId (keyed per channel so two transports can
	 *  never collide on the same sender id). */
	readonly #binding = new Map<string, string>();
	/** `${kind}:${from}` → last inbound message id, so the reply can quote the
	 *  message it actually answers (not merely the newest one in the chat). */
	readonly #lastMessageIds = new Map<string, string>();
	/** `${kind}:${messageId}` of recently handled inbound events. Platforms
	 *  redeliver after a reconnect; without this a replay starts a second turn. */
	readonly #seenMessageIds = new Map<string, number>();
	readonly #lastThreadIds = new Map<string, string>();
	readonly #persist?: { load(): ChannelBindingSnapshot; save(snapshot: ChannelBindingSnapshot): void };
	readonly #access?: ChannelAccess;
	readonly #pendingApprovals = new Map<string, { requestId: string; tool: string }[]>();
	static readonly DEDUP_TTL_MS = 10 * 60 * 1000;
	static readonly DEDUP_MAX = 2_000;

	constructor(
		ops: ChannelOps,
		reply: (kind: string, from: string, text: string) => Promise<void>,
		persist?: { load(): ChannelBindingSnapshot; save(snapshot: ChannelBindingSnapshot): void },
		access?: ChannelAccess,
	) {
		this.#ops = ops;
		this.#replyFn = reply;
		this.#persist = persist;
		this.#access = access;
		for (const [key, sessionId] of Object.entries(persist?.load().bindings ?? {})) {
			this.#binding.set(key, sessionId);
		}
	}

	/** Peers (channel + sender) bound to a session — the daemon pushes agent
	 *  replies and stops the typing indicator for exactly these. */
	peersFor(sessionId: string): { kind: string; from: string; messageId?: string; threadId?: string }[] {
		const peers: { kind: string; from: string; messageId?: string; threadId?: string }[] = [];
		for (const [key, sid] of this.#binding) {
			if (sid !== sessionId) continue;
			const sep = key.indexOf(":");
			peers.push({
				kind: key.slice(0, sep),
				from: key.slice(sep + 1),
				messageId: this.#lastMessageIds.get(key),
				threadId: this.#lastThreadIds.get(key),
			});
		}
		return peers;
	}

	/** Drop every binding pointing at a session (session closed from the GUI —
	 *  stale bindings would auto-reactivate it on the next channel message). */
	unbindSession(sessionId: string): void {
		let changed = false;
		for (const [key, sid] of this.#binding) {
			if (sid === sessionId) {
				this.#binding.delete(key);
				this.#lastMessageIds.delete(key);
				this.#lastThreadIds.delete(key);
				changed = true;
			}
		}
		this.#pendingApprovals.delete(sessionId);
		if (changed) this.#save();
	}

	/** Push a numbered tool-approval prompt (`1` allow / `2` reject) to every
	 *  IM peer bound to `sessionId` (ds-bot parity). */
	async notifyApprovalRequest(
		sessionId: string,
		req: { requestId: string; tool: string; prompt?: string },
	): Promise<void> {
		const peers = this.peersFor(sessionId);
		if (peers.length === 0) return;
		const queue = this.#pendingApprovals.get(sessionId) ?? [];
		if (!queue.some(item => item.requestId === req.requestId)) {
			queue.push({ requestId: req.requestId, tool: req.tool });
			this.#pendingApprovals.set(sessionId, queue);
		}
		const rawSummary = (req.prompt ?? "").trim();
		const summary = rawSummary.length > 300 ? `${rawSummary.slice(0, 300)}…` : rawSummary;
		for (const peer of peers) {
			const zh = langOf(peer.kind) === "zh";
			const body = zh
				? `⚠️ 需要审批：${req.tool}${summary ? `\n${summary}` : ""}\n1. 允许一次\n2. 拒绝\n（直接回复 1 或 2）`
				: `⚠️ Approval needed: ${req.tool}${summary ? `\n${summary}` : ""}\n1. Allow once\n2. Reject\n(Reply 1 or 2)`;
			await this.#replyFn(peer.kind, peer.from, body).catch(() => {});
		}
	}

	/** Drop a settled approval so a late `1` / `2` reply does not target it. */
	notifyApprovalResolved(sessionId: string, requestId: string): void {
		const queue = this.#pendingApprovals.get(sessionId);
		if (!queue) return;
		const next = queue.filter(item => item.requestId !== requestId);
		if (next.length === 0) this.#pendingApprovals.delete(sessionId);
		else this.#pendingApprovals.set(sessionId, next);
	}

	/** Notify bound IM peers that a secret/privacy approval requires desktop
	 *  confirmation instead of silently waiting with no feedback. */
	async notifySensitiveApproval(sessionId: string, kind: "secret" | "privacy", label?: string): Promise<void> {
		const peers = this.peersFor(sessionId);
		if (peers.length === 0) return;
		for (const peer of peers) {
			const zh = langOf(peer.kind) === "zh";
			const tag = label?.trim() ? (zh ? `（${label.trim()}）` : ` (${label.trim()})`) : "";
			const body = zh
				? `🔒 需要你在电脑端确认${kind === "secret" ? "密钥请求" : "隐私操作"}${tag}，IM 端不支持直接放行。`
				: `🔒 Desktop confirmation required for ${kind === "secret" ? "secret request" : "privacy approval"}${tag} — cannot be approved from IM.`;
			await this.#replyFn(peer.kind, peer.from, body).catch(() => {});
		}
	}

	#save(): void {
		this.#persist?.save({ bindings: Object.fromEntries(this.#binding) });
	}

	async handleIncoming(
		kind: string,
		from: string,
		text: string,
		images?: { data: string; mimeType: string }[],
		meta?: ChannelIncomingMeta,
	): Promise<void> {
		if (meta?.fromSelf) return;
		if (meta?.messageId && this.#isDuplicate(kind, meta.messageId)) return;
		const decision = this.#access?.decide(kind, from, meta);
		if (decision?.action === "ignore") return;
		const m = MESSAGES[langOf(kind)];
		const reply = (target: string, body: string): Promise<void> => this.#replyFn(kind, target, body);
		const say = (body: string): Promise<void> => reply(from, body);
		if (decision?.action === "pair") {
			await say(decision.reply);
			return;
		}
		const peerKey = `${kind}:${from}`;
		if (meta?.messageId) this.#lastMessageIds.set(peerKey, meta.messageId);
		if (meta?.threadId) this.#lastThreadIds.set(peerKey, meta.threadId);
		else this.#lastThreadIds.delete(peerKey);
		const trimmed = text.trim();
		if (!trimmed && (!images || images.length === 0)) return;
		if (trimmed.startsWith("/")) {
			await this.#runCommand(kind, from, trimmed);
			return;
		}
		// Plain message (optionally with image attachments) → bound session;
		// unbound senders get a fresh session bound automatically (Telegram-DM
		// parity) instead of a dead end telling them to learn /commands first.
		const origin: ChannelMessageOrigin = {
			kind,
			chatType: meta?.chatType ?? "dm",
			...(meta?.senderName ? { senderName: meta.senderName } : {}),
			...(meta?.senderId ? { senderId: meta.senderId } : { senderId: from }),
		};
		const sessionId = this.#binding.get(peerKey);
		if (sessionId) {
			const pending = this.#pendingApprovals.get(sessionId);
			if (pending && pending.length > 0 && (!images || images.length === 0)) {
				const approvalDecision = parseImApprovalReply(trimmed);
				if (approvalDecision !== null) {
					const entry = pending.shift()!;
					if (pending.length === 0) this.#pendingApprovals.delete(sessionId);
					const handled = this.#ops.resolveApproval?.(sessionId, entry.requestId, approvalDecision) ?? false;
					const zh = langOf(kind) === "zh";
					const ack = !handled
						? zh
							? "ℹ️ 该审批已在电脑端处理。"
							: "ℹ️ Already handled on desktop."
						: approvalDecision
							? zh
								? "✅ 已允许一次。"
								: "✅ Allowed once."
							: zh
								? "❌ 已拒绝。"
								: "❌ Rejected.";
					await say(ack);
					return;
				}
			}
			this.#ops.startTyping?.(sessionId);
			await this.#ops.sendPrompt(sessionId, trimmed, images, origin).catch(err => {
				void say(m.sendFailed(err instanceof Error ? err.message : String(err)));
			});
			return;
		}
		const botSessionId = await this.#ops.resolveBotSession?.(kind);
		if (botSessionId) {
			this.#binding.set(peerKey, botSessionId);
			this.#save();
			this.#ops.startTyping?.(botSessionId);
			await this.#ops.sendPrompt(botSessionId, trimmed, images, origin).catch(err => {
				void say(m.sendFailed(err instanceof Error ? err.message : String(err)));
			});
			return;
		}
		const id = await this.#ops.startSession(trimmed || undefined, kind, origin);
		this.#binding.set(peerKey, id);
		this.#save();
		if (images && images.length > 0) {
			this.#ops.startTyping?.(id);
			await this.#ops.sendPrompt(id, trimmed, images, origin).catch(err => {
				void say(m.sendFailed(err instanceof Error ? err.message : String(err)));
			});
		}
		await say(m.newBound(shortId(id), Boolean(trimmed)));
	}

	async #runCommand(kind: string, from: string, text: string): Promise<void> {
		const m = MESSAGES[langOf(kind)];
		const reply = (target: string, body: string): Promise<void> => this.#replyFn(kind, target, body);
		const say = (body: string): Promise<void> => reply(from, body);
		const peerKey = `${kind}:${from}`;
		const [cmd, ...rest] = text.split(/\s+/);
		const arg = rest.join(" ").trim();
		switch (cmd) {
			case "/help":
				await say(m.help);
				return;
			case "/new": {
				const id = await this.#ops.startSession(arg || undefined, kind);
				this.#binding.set(peerKey, id);
				this.#save();
				if (arg) this.#ops.startTyping?.(id);
				await say(m.newBound(shortId(id), Boolean(arg)));
				return;
			}
			case "/list": {
				const sessions = await this.#ops.listSessions();
				if (sessions.length === 0) {
					await say(langOf(kind) === "zh" ? "暂无会话。" : "No sessions.");
					return;
				}
				const boundId = this.#binding.get(peerKey);
				await say(
					sessions
						.map(
							(s, i) =>
								`${s.id === boundId ? m.currentMark : " "} ${i + 1}. ${s.title || m.untitled} (${shortId(s.id)})`,
						)
						.join("\n"),
				);
				return;
			}
			case "/switch": {
				if (!arg) {
					await say(m.usageSwitch);
					return;
				}
				const sessions = await this.#ops.listSessions();
				const target = sessions.find(s => s.id === arg) ?? sessions[Number(arg) - 1];
				if (!target) {
					await say(m.noSuchSession(arg));
					return;
				}
				this.#binding.set(peerKey, target.id);
				this.#save();
				await say(m.bound(shortId(target.id)));
				return;
			}
			case "/stop": {
				const sessions = await this.#ops.listSessions();
				const target = arg
					? (sessions.find(s => s.id === arg) ?? sessions[Number(arg) - 1])
					: sessions.find(s => s.id === this.#binding.get(peerKey));
				if (!target) {
					await say(m.noSessionToStop);
					return;
				}
				await this.#ops.stopSession(target.id);
				await say(m.stopped(shortId(target.id)));
				return;
			}
			case "/now": {
				const sessionId = this.#binding.get(peerKey);
				if (!sessionId || !arg) {
					await say(m.nowNeedsBinding);
					return;
				}
				this.#ops.startTyping?.(sessionId);
				await this.#ops.sendPrompt(sessionId, arg);
				return;
			}
			default:
				await say(m.unknown(cmd));
		}
	}

	#isDuplicate(kind: string, messageId: string): boolean {
		const now = Date.now();
		if (this.#seenMessageIds.size >= ChannelCommandHandler.DEDUP_MAX) {
			for (const [key, at] of this.#seenMessageIds) {
				if (now - at > ChannelCommandHandler.DEDUP_TTL_MS) this.#seenMessageIds.delete(key);
			}
			if (this.#seenMessageIds.size >= ChannelCommandHandler.DEDUP_MAX) {
				const oldest = this.#seenMessageIds.keys().next().value;
				if (oldest !== undefined) this.#seenMessageIds.delete(oldest);
			}
		}
		const key = `${kind}:${messageId}`;
		const seenAt = this.#seenMessageIds.get(key);
		if (seenAt !== undefined && now - seenAt <= ChannelCommandHandler.DEDUP_TTL_MS) return true;
		this.#seenMessageIds.set(key, now);
		return false;
	}
}
