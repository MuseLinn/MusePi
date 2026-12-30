import { logger } from "@musepi/pi-utils";
import type { ChannelAccess } from "./access";
import type { ChannelReplyTarget } from "./turn-routing";
import {
	type ChannelActionCallback,
	type ChannelActionPrompt,
	type ChannelHost,
	type ChannelIncomingFile,
	type ChannelIncomingMeta,
	type ChannelPlatformEvent,
	channelPlatformOf,
	type ChannelSentMessage,
} from "./types";

/** Originating IM channel metadata forwarded alongside inbound prompts. */
export interface ChannelMessageOrigin {
	kind: string;
	from: string;
	chatType?: "dm" | "group";
	senderName?: string;
	senderId?: string;
	messageId?: string;
	threadId?: string;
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
	/** Native "typing…" indicator toward the originating peer (or active turn
	 *  targets when omitted; no-op for adapters without one). The daemon stops
	 *  it when the agent reply is pushed back (server #pushChannelReplies). */
	startTyping?(sessionId: string, target?: ChannelReplyTarget): void;
	/** Resolve a pending tool approval from an IM reply (`1` / `2`) or button click.
	 *  Returns true when the prompt was settled here, false if already handled. */
	resolveApproval?(sessionId: string, requestId: string, approved: boolean): boolean;
	/** Optional: send an interactive button card (approval / choice) through an adapter. */
	sendActionPrompt?(kind: string, prompt: ChannelActionPrompt): Promise<ChannelSentMessage | null>;
	/** Optional: settle a previously sent interactive button card across peers. */
	updateActionPrompt?(kind: string, to: string, messageId: string, statusText: string): Promise<void>;
	/** Optional: persist inbound files/audio into the session inbox and return reference lines. */
	materializeFiles?(sessionId: string, files: ChannelIncomingFile[]): Promise<string[]>;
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
	switch (channelPlatformOf(kind)) {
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
	aborted: string;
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

interface PendingApprovalCard {
	kind: string;
	from: string;
	messageId: string;
}

interface PendingApprovalEntry {
	requestId: string;
	tool: string;
	cards: PendingApprovalCard[];
}

function parseApprovalActionId(actionId: string): { sessionId: string; requestId: string } | null {
	if (!actionId.startsWith("approval:")) return null;
	const rest = actionId.slice("approval:".length);
	const sep = rest.indexOf(":");
	if (sep <= 0 || sep >= rest.length - 1) return null;
	return { sessionId: rest.slice(0, sep), requestId: rest.slice(sep + 1) };
}

/** Chat ↔ session command router (Proma bridge-command-handler pattern,
 *  musepi-flavoured: no workspace/model switching — sessions only).
 *
 *  `/help /new [prompt] /list /stop [ordinal|id] /switch <ordinal|id> /now <text>`
 *  Bare text routes to the bound session; unbound text auto-creates and binds
 *  one. Supports interactive button approval cards with desktop↔IM sync and
 *  inbound file/audio materialization. */
export class ChannelCommandHandler implements ChannelHost {
	readonly #ops: ChannelOps;
	readonly #replyFn: (kind: string, from: string, text: string) => Promise<void>;
	readonly #binding = new Map<string, string>();
	readonly #lastMessageIds = new Map<string, string>();
	readonly #seenMessageIds = new Map<string, number>();
	readonly #lastThreadIds = new Map<string, string>();
	readonly #persist?: { load(): ChannelBindingSnapshot; save(snapshot: ChannelBindingSnapshot): void };
	readonly #access?: ChannelAccess;
	readonly #pendingApprovals = new Map<string, PendingApprovalEntry[]>();
	readonly #pendingFirstMessages = new Map<
		string,
		{
			from: string;
			text: string;
			images?: { data: string; mimeType: string }[];
			meta?: ChannelIncomingMeta;
			receivedAt: number;
		}
	>();
	static readonly DEDUP_TTL_MS = 10 * 60 * 1000;
	static readonly DEDUP_MAX = 2_000;
	static readonly STASH_TTL_MS = 10 * 60 * 1000;
	static readonly STASH_MAX = 64;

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

	/** Push an interactive approval card to the target IM peers (falling back to
	 *  all bound peers when `targets` is omitted for legacy callers), using a
	 *  numbered `1` / `2` text reply when the adapter does not support buttons. */
	async notifyApprovalRequest(
		sessionId: string,
		req: { requestId: string; tool: string; prompt?: string },
		targets?: readonly ChannelReplyTarget[],
	): Promise<void> {
		const peers = targets !== undefined ? targets : this.peersFor(sessionId);
		if (peers.length === 0) return;
		const queue = this.#pendingApprovals.get(sessionId) ?? [];
		let entry = queue.find(item => item.requestId === req.requestId);
		if (!entry) {
			entry = { requestId: req.requestId, tool: req.tool, cards: [] };
			queue.push(entry);
			this.#pendingApprovals.set(sessionId, queue);
		}
		const rawSummary = (req.prompt ?? "").trim();
		const summary = rawSummary.length > 300 ? `${rawSummary.slice(0, 300)}…` : rawSummary;
		for (const peer of peers) {
			const zh = langOf(peer.kind) === "zh";
			if (this.#ops.sendActionPrompt) {
				const sent = await this.#ops
					.sendActionPrompt(peer.kind, {
						to: peer.from,
						actionId: `approval:${sessionId}:${req.requestId}`,
						title: zh ? `需要审批：${req.tool}` : `Approval needed: ${req.tool}`,
						...(summary ? { body: summary } : {}),
						options: [
							{ id: "allow", label: zh ? "允许一次" : "Allow once", style: "primary" },
							{ id: "deny", label: zh ? "拒绝" : "Reject", style: "danger" },
						],
						...(peer.messageId ? { replyTo: peer.messageId } : {}),
						...(peer.threadId ? { threadId: peer.threadId } : {}),
					})
					.catch(() => null);
				if (sent?.messageId) {
					entry.cards.push({ kind: peer.kind, from: peer.from, messageId: sent.messageId });
					continue;
				}
			}
			const body = zh
				? `⚠️ 需要审批：${req.tool}${summary ? `\n${summary}` : ""}\n1. 允许一次\n2. 拒绝\n（直接回复 1 或 2）`
				: `⚠️ Approval needed: ${req.tool}${summary ? `\n${summary}` : ""}\n1. Allow once\n2. Reject\n(Reply 1 or 2)`;
			await this.#replyFn(peer.kind, peer.from, body).catch(() => {});
		}
	}

	/** Handle an interactive button click from any IM adapter. */
	async handleActionCallback(callback: ChannelActionCallback): Promise<{ ackText?: string }> {
		const decision = this.#access?.decide(callback.kind, callback.from, {
			senderId: callback.senderId,
			senderName: callback.senderName,
			chatType: "dm",
		});
		const zh = langOf(callback.kind) === "zh";
		if (decision && decision.action !== "allow") {
			return { ackText: zh ? "⛔ 无权操作此审批。" : "⛔ Unauthorized to respond." };
		}
		const parsed = parseApprovalActionId(callback.actionId);
		if (!parsed) {
			return { ackText: zh ? "ℹ️ 操作已过期。" : "ℹ️ Action expired." };
		}
		const { sessionId, requestId } = parsed;
		const approved = callback.optionId === "allow";
		const queue = this.#pendingApprovals.get(sessionId);
		const entry = queue?.find(item => item.requestId === requestId);
		const otherCards = entry
			? entry.cards.filter(
					card =>
						!(
							card.kind === callback.kind &&
							card.from === callback.from &&
							card.messageId === callback.messageId
						),
				)
			: [];
		if (queue) {
			const next = queue.filter(item => item.requestId !== requestId);
			if (next.length === 0) this.#pendingApprovals.delete(sessionId);
			else this.#pendingApprovals.set(sessionId, next);
		}
		const handled = this.#ops.resolveApproval?.(sessionId, requestId, approved) ?? false;
		const ackText = !handled
			? zh
				? "ℹ️ 该审批已在电脑端处理。"
				: "ℹ️ Already handled on desktop."
			: approved
				? zh
					? "✅ 已允许一次。"
					: "✅ Allowed once."
				: zh
					? "❌ 已拒绝。"
					: "❌ Rejected.";

		if (this.#ops.updateActionPrompt) {
			for (const card of otherCards) {
				await this.#ops.updateActionPrompt(card.kind, card.from, card.messageId, ackText).catch(() => {});
			}
		}
		return { ackText };
	}

	/** Optional platform event hook (reactions, bot_added, doc comments). */
	async handlePlatformEvent(_event: ChannelPlatformEvent): Promise<void> {
		// Extension point wired by DaemonServer; default is a safe no-op.
	}

	/** Drop a settled approval and settle any open IM interactive cards so
	 *  desktop & IM never leave stale clickable buttons. */
	notifyApprovalResolved(sessionId: string, requestId: string): void {
		const queue = this.#pendingApprovals.get(sessionId);
		if (!queue) return;
		const entry = queue.find(item => item.requestId === requestId);
		const next = queue.filter(item => item.requestId !== requestId);
		if (next.length === 0) this.#pendingApprovals.delete(sessionId);
		else this.#pendingApprovals.set(sessionId, next);
		if (entry && entry.cards.length > 0 && this.#ops.updateActionPrompt) {
			for (const card of entry.cards) {
				const zh = langOf(card.kind) === "zh";
				const statusText = zh ? "ℹ️ 已在电脑端处理。" : "ℹ️ Handled on desktop.";
				void this.#ops.updateActionPrompt(card.kind, card.from, card.messageId, statusText).catch(() => {});
			}
		}
	}

	/** Notify target IM peers (falling back to all bound peers when `targets`
	 *  is omitted) that a secret/privacy approval requires desktop confirmation
	 *  instead of silently waiting with no feedback. */
	async notifySensitiveApproval(
		sessionId: string,
		kind: "secret" | "privacy",
		label?: string,
		targets?: readonly ChannelReplyTarget[],
	): Promise<void> {
		const peers = targets !== undefined ? targets : this.peersFor(sessionId);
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

	/** Send a short localized confirmation/welcome message to an IM user after
	 *  owner pairing approval or QR auto-pairing. */
	async sendPairingWelcome(kind: string, to: string, botName?: string, hasReplayedMessage = false): Promise<void> {
		const zh = langOf(kind) === "zh";
		const name = botName?.trim();
		const body = zh
			? name
				? hasReplayedMessage
					? `已批准配对，正在用「${name}」处理你刚才的消息…`
					: `已连接「${name}」，现在可以直接发消息对话。`
				: hasReplayedMessage
					? "配对已批准，正在处理你刚才的消息…"
					: "配对已批准，现在可以直接发消息对话。"
			: name
				? hasReplayedMessage
					? `Pairing approved — handling your previous message with "${name}"…`
					: `Connected to "${name}". You can chat directly now.`
				: hasReplayedMessage
					? "Pairing approved — handling your previous message…"
					: "Pairing approved. You can chat directly now.";
		await this.#replyFn(kind, to, body).catch(() => {});
	}

	/** After pairing approval, send a confirmation message and automatically
	 *  replay the stashed first message so the user doesn't have to resend it. */
	async replayPendingMessage(kind: string, senderId: string, botName?: string): Promise<boolean> {
		const key = `${kind}:${senderId.trim()}`;
		const stashed = this.#pendingFirstMessages.get(key);
		this.#pendingFirstMessages.delete(key);
		const fresh =
			stashed && Date.now() - stashed.receivedAt <= ChannelCommandHandler.STASH_TTL_MS ? stashed : undefined;
		await this.sendPairingWelcome(kind, fresh?.from ?? senderId, botName, Boolean(fresh));
		if (!fresh) return false;
		const replayMeta = fresh.meta ? { ...fresh.meta, messageId: undefined } : undefined;
		await this.handleIncoming(kind, fresh.from, fresh.text, fresh.images, replayMeta);
		return true;
	}

	/** Silently drop any stashed message when the owner rejects pairing. */
	discardPendingMessage(kind: string, senderId: string): void {
		this.#pendingFirstMessages.delete(`${kind}:${senderId.trim()}`);
	}

	/** Send a short localized connectivity test ping (errors propagate so RPC
	 *  can surface actionable hints such as `needs_inbound`). */
	async sendTestPing(kind: string, to: string, botName?: string): Promise<void> {
		const zh = langOf(kind) === "zh";
		const name = botName?.trim();
		const body = zh
			? name
				? `已连通「${name}」，当前通道收发正常。`
				: "MusePi 通道测试成功，当前收发正常。"
			: name
				? `Test message from "${name}" — connection is working.`
				: "MusePi test message — connection is working.";
		await this.#replyFn(kind, to, body);
	}

	#save(): void {
		this.#persist?.save({ bindings: Object.fromEntries(this.#binding) });
	}

	async #appendMaterializedFiles(sessionId: string, text: string, files?: ChannelIncomingFile[]): Promise<string> {
		if (!files || files.length === 0 || !this.#ops.materializeFiles) return text;
		try {
			const lines = await this.#ops.materializeFiles(sessionId, files);
			if (lines.length === 0) return text;
			return text ? `${text}\n${lines.join("\n")}` : lines.join("\n");
		} catch (error) {
			logger.warn("channel attachment materialize failed", {
				sessionId,
				error: error instanceof Error ? error.message : String(error),
			});
			const note = "[attachment could not be saved]";
			return text ? `${text}\n${note}` : note;
		}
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
			const senderId = meta?.senderId?.trim() || from;
			const stashKey = `${kind}:${senderId}`;
			if (this.#pendingFirstMessages.size >= ChannelCommandHandler.STASH_MAX) {
				const oldest = this.#pendingFirstMessages.keys().next().value;
				if (oldest !== undefined) this.#pendingFirstMessages.delete(oldest);
			}
			this.#pendingFirstMessages.set(stashKey, {
				from,
				text,
				...(images ? { images } : {}),
				...(meta ? { meta } : {}),
				receivedAt: Date.now(),
			});
			await say(decision.reply);
			return;
		}
		const peerKey = `${kind}:${from}`;
		if (meta?.messageId) this.#lastMessageIds.set(peerKey, meta.messageId);
		if (meta?.threadId) this.#lastThreadIds.set(peerKey, meta.threadId);
		else this.#lastThreadIds.delete(peerKey);
		const trimmed = text.trim();
		const hasFiles = Boolean(meta?.files && meta.files.length > 0);
		if (!trimmed && (!images || images.length === 0) && !hasFiles) return;
		if (trimmed.startsWith("/")) {
			await this.#runCommand(kind, from, trimmed);
			return;
		}
		const origin: ChannelMessageOrigin = {
			kind,
			from,
			chatType: meta?.chatType ?? "dm",
			...(meta?.senderName ? { senderName: meta.senderName } : {}),
			...(meta?.senderId ? { senderId: meta.senderId } : { senderId: from }),
			...(meta?.messageId ? { messageId: meta.messageId } : {}),
			...(meta?.threadId ? { threadId: meta.threadId } : {}),
		};
		const typingTarget: ChannelReplyTarget = {
			kind,
			from,
			...(meta?.messageId ? { messageId: meta.messageId } : {}),
			...(meta?.threadId ? { threadId: meta.threadId } : {}),
		};
		const sessionId = this.#binding.get(peerKey);
		if (sessionId) {
			const pending = this.#pendingApprovals.get(sessionId);
			if (pending && pending.length > 0 && (!images || images.length === 0) && !hasFiles) {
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
					if (this.#ops.updateActionPrompt) {
						for (const card of entry.cards) {
							await this.#ops.updateActionPrompt(card.kind, card.from, card.messageId, ack).catch(() => {});
						}
					}
					await say(ack);
					return;
				}
			}
			const promptText = await this.#appendMaterializedFiles(sessionId, trimmed, meta?.files);
			this.#ops.startTyping?.(sessionId, typingTarget);
			await this.#ops.sendPrompt(sessionId, promptText, images, origin).catch(err => {
				void say(m.sendFailed(err instanceof Error ? err.message : String(err)));
			});
			return;
		}
		const botSessionId = await this.#ops.resolveBotSession?.(kind);
		if (botSessionId) {
			this.#binding.set(peerKey, botSessionId);
			this.#save();
			const promptText = await this.#appendMaterializedFiles(botSessionId, trimmed, meta?.files);
			this.#ops.startTyping?.(botSessionId, typingTarget);
			await this.#ops.sendPrompt(botSessionId, promptText, images, origin).catch(err => {
				void say(m.sendFailed(err instanceof Error ? err.message : String(err)));
			});
			return;
		}
		const id = await this.#ops.startSession(hasFiles ? undefined : trimmed || undefined, kind, origin);
		this.#binding.set(peerKey, id);
		this.#save();
		if ((images && images.length > 0) || hasFiles) {
			const promptText = await this.#appendMaterializedFiles(id, trimmed, meta?.files);
			this.#ops.startTyping?.(id, typingTarget);
			await this.#ops.sendPrompt(id, promptText, images, origin).catch(err => {
				void say(m.sendFailed(err instanceof Error ? err.message : String(err)));
			});
		} else if (trimmed) {
			this.#ops.startTyping?.(id, typingTarget);
		}
		await say(m.newBound(shortId(id), Boolean(trimmed || hasFiles)));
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
				const origin: ChannelMessageOrigin | undefined = arg
					? { kind, from, chatType: "dm", senderId: from }
					: undefined;
				const id = await this.#ops.startSession(arg || undefined, kind, origin);
				this.#binding.set(peerKey, id);
				this.#save();
				if (arg) this.#ops.startTyping?.(id, { kind, from });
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
				const target: ChannelReplyTarget = { kind, from };
				this.#ops.startTyping?.(sessionId, target);
				await this.#ops.sendPrompt(sessionId, arg, undefined, {
					kind,
					from,
					chatType: "dm",
					senderId: from,
				});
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
