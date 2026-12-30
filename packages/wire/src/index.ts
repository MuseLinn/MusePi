/**
 * Shared wire types for the omp collab live-session protocol.
 *
 * Dependency-free JSON shapes produced by `@musepi/pi-coding-agent`
 * (`src/collab/protocol.ts` and friends). Browser and test clients import this
 * package instead of depending on the coding-agent runtime; conformance is
 * asserted type-only in `packages/coding-agent/test/collab/web-wire.types.ts`.
 *
 * Unknown entry/event variants arrive over the wire as plain JSON. The unions
 * below cover only the variants this client renders; consumers cast at the
 * JSON boundary and every `switch` keeps a tolerant `default:` branch.
 */

import type { WindowStats } from "./window-stats";

// ═══════════════════════════════════════════════════════════════════════════
// Content blocks
// ═══════════════════════════════════════════════════════════════════════════

export interface TextContent {
	type: "text";
	text: string;
}

export interface ImageContent {
	type: "image";
	/** Base64-encoded image data. */
	data: string;
	/** e.g. "image/png". */
	mimeType: string;
}

/**
 * Video block. Unlike images, video bytes rarely ride the transcript: `url`
 * (remote or file) carries the media and `data` is only used for small inline
 * clips. Providers that cannot accept video degrade it to a text note.
 */
export interface VideoContent {
	type: "video";
	/** Base64-encoded video bytes; absent when `url` carries the media. */
	data?: string;
	/** e.g. "video/mp4". */
	mimeType: string;
	/** Remote (https) or local (file://) URL when the bytes are not inline. */
	url?: string;
}

export interface ThinkingContent {
	type: "thinking";
	thinking: string;
}

export interface RedactedThinkingContent {
	type: "redactedThinking";
	data: string;
}

export interface ToolCallContent {
	type: "toolCall";
	id: string;
	name: string;
	arguments: Record<string, unknown>;
	intent?: string;
}

export type AssistantContent = TextContent | ThinkingContent | RedactedThinkingContent | ToolCallContent;

export type StopReason = "stop" | "length" | "toolUse" | "error" | "aborted";

export interface WireUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	totalTokens: number;
	cost: { total: number };
}

// ═══════════════════════════════════════════════════════════════════════════
// Messages
// ═══════════════════════════════════════════════════════════════════════════

export interface PdfSelectionRect {
	origin: { x: number; y: number };
	size: { width: number; height: number };
}

export interface PdfFormattedSelection {
	pageIndex: number;
	rect: PdfSelectionRect;
	segmentRects: PdfSelectionRect[];
}

/** One-based pages for people; zero-based glyph offsets and page indexes for PDFium. */
export interface PdfQuoteAnchor {
	startPage: number;
	endPage: number;
	startIndex: number;
	endIndex: number;
	selections: PdfFormattedSelection[];
	fileSize?: number;
	fileMtime?: number;
}

export type OfficeQuoteAnchor =
	| { kind: "word"; paragraphId: number }
	| { kind: "workbook"; sheet: string; startCell: string; endCell: string }
	| { kind: "presentation"; slide: number; shapeId: string };

/** Normalized 0..1 rectangle inside an image preview for region comments. */
export interface ImageQuoteAnchor {
	/** Stable annotation identifier for in-image persistence and jump-to-region. */
	id?: string;
	/** Underlying file or virtual preview path (`musepi-image://...`) to reopen. */
	targetPath?: string;
	x: number;
	y: number;
	width: number;
	height: number;
	/** Natural pixel size at capture time for readable prompt labels. */
	naturalWidth?: number;
	naturalHeight?: number;
}

/**
 * Locator for a quoted fragment inside the rendered text of the message it
 * came from. Offsets count characters of the message body's text stream (the
 * concatenated data of every descendant text node), so they survive
 * re-rendering and virtualization; `prefix`/`suffix` disambiguate repeated
 * fragments. `quote` carries the Markdown form for the prompt, so it cannot be
 * used for lookup — `text` is the same fragment as the reader selected it.
 */
export interface ChatQuoteAnchor {
	text: string;
	/** Up to 32 characters before the fragment in the message text stream. */
	prefix?: string;
	/** Up to 32 characters after the fragment in the message text stream. */
	suffix?: string;
	/** Stream offset at capture time; a tie-breaker, not a position. */
	start?: number;
}

export type DisplayContext =
	| {
			kind: "browser-annotation";
			pageUrl: string;
			prompt: string;
			comment?: string;
			image?: string;
	  }
	| {
			kind: "chat-quote";
			messageId?: string;
			quote: string;
			comment?: string;
			anchor?: ChatQuoteAnchor;
	  }
	| {
			kind: "file-quote";
			path: string;
			quote: string;
			language?: string;
			startLine?: number;
			endLine?: number;
			pdf?: PdfQuoteAnchor;
			office?: OfficeQuoteAnchor;
			image?: ImageQuoteAnchor;
			comment?: string;
	  }
	| {
			/**
			 * An attachment the composer referenced with `@`.
			 *
			 * The sent text still carries the model-facing pointer (`[图片 1]`,
			 * `[Attachment:name]`) — the reader's message is what the model reads.
			 * This record is what lets the transcript paint that run as the same
			 * icon+label chip the composer showed, instead of making the renderer
			 * re-parse the pointer out of prose it cannot trust.
			 *
			 * `ordinal` and `name` together form the lookup key: an image is
			 * addressed by its 1-based position among the message's images, a file
			 * by the name the pointer carries.
			 */
			kind: "attachment-ref";
			attachmentKind: "image" | "file";
			/** 1-based position among the message's images; absent for a file. */
			ordinal?: number;
			/** The attachment's own name (the pointer's tail). */
			name: string;
	  }
	| {
			/**
			 * A bot-to-bot message (`message_bot` ask/tell) delivered into this
			 * bot's own session as a user message. Presentation-only provenance:
			 * the body text (with its `[Sender]` header line) is exactly what
			 * the model reads; this record lets the transcript hang the compact
			 * received marker (sender face + name, click into the DM) above the
			 * full message instead of re-parsing the header out of prose.
			 */
			kind: "bot-message";
			fromBotId: string;
			fromName: string;
			context?: string;
			/** Cross-bot relay hop count (W340 D3); absent on legacy records. */
			hop?: number;
	  }
	| {
			/**
			 * Provenance for messages delivered from an external IM channel
			 * (Feishu, Lark, WeChat, Telegram, Discord, Slack, WeCom, DingTalk, QQ).
			 * Kept out of desktop prose and injected into the LLM request by
			 * `convertToLlm` so the bot knows where the user is chatting from.
			 * Optional peer/message/thread fields also anchor per-turn reply routing
			 * so local turns on the same bound session never leak to IM.
			 */
			kind: "im-channel";
			channel: string;
			peerId?: string;
			chatType?: "dm" | "group";
			senderName?: string;
			senderId?: string;
			messageId?: string;
			threadId?: string;
	  }
	| {
			/**
			 * Provenance for messages sent from a first-party MusePi client surface
			 * (desktop app, mini-chat, web browser, mobile/HarmonyOS shell, TUI, or
			 * voice call). Kept out of local desktop prose and projected into a
			 * compact per-message origin header by `convertToLlm` so the model
			 * always knows the active surface without mutating the static system prompt.
			 */
			kind: "client-surface";
			surface: ClientSurfaceKind;
			platform?: string;
	  };

export type ClientSurfaceKind = "desktop" | "mini-chat" | "web" | "mobile" | "harmony" | "tui" | "voice";

export type ClientSurfaceDisplayContext = Extract<DisplayContext, { kind: "client-surface" }>;

export type MessageDisplayContext = DisplayContext | DisplayContext[];

export interface UserMessage {
	role: "user";
	content: string | (TextContent | ImageContent | VideoContent)[];
	/** True if the message was injected by the system (e.g. auto-continue). */
	synthetic?: boolean;
	/** Presentation-only provenance for annotation and quote cards. */
	displayContext?: MessageDisplayContext;
	/** Idempotency identity of the client request that produced this message.
	 *  Persisted with the message so a daemon restart can still answer a
	 *  retried send without appending a duplicate. */
	requestIdentity?: string;
	/** Canonical content fingerprint paired with `requestIdentity`. Same
	 *  identity + same fingerprint is a retry; different fingerprint is a
	 *  conflict. */
	requestFingerprint?: string;
	/** Unix timestamp in milliseconds. */
	timestamp: number;
	/** 会话内条目树父节点 id(/tree 语义;live 事件暂缺,live 消息树需发射端打标)。 */
	parentId?: string | null;
}

export interface DeveloperMessage {
	role: "developer";
	content: string | (TextContent | ImageContent | VideoContent)[];
	timestamp: number;
	/** 会话内条目树父节点 id(/tree 语义)。 */
	parentId?: string | null;
}

export interface AssistantMessage {
	role: "assistant";
	content: AssistantContent[];
	model: string;
	/** Provider id the turn was sent through (`provider/id` identity partner).
	 *  Optional because historical entries predate the field; the per-turn usage
	 *  popover shows it when present and falls back to the model alone. */
	provider?: string;
	usage: WireUsage;
	stopReason: StopReason;
	errorMessage?: string;
	timestamp: number;
	/** Provider request duration / first-token latency in ms — present on
	 *  settled turns (TUI usage-row parity; the GUI shows them under the
	 *  final message of a turn). */
	duration?: number;
	ttft?: number;
	/** 会话内条目树父节点 id(/tree 语义)。 */
	parentId?: string | null;
}

export interface ToolResultMessage {
	role: "toolResult";
	toolCallId: string;
	toolName: string;
	content: (TextContent | ImageContent | VideoContent)[];
	details?: unknown;
	isError: boolean;
	timestamp: number;
	/** When the call started executing (epoch ms). Absent on journals written
	 *  before this was recorded, and on calls that never ran (validation or
	 *  interrupt before start) — readers must treat absence as UNKNOWN, never
	 *  as zero. */
	startedAt?: number;
	/** Execution time in ms, measured around the tool's own run. Same
	 *  absence rule as {@link startedAt}. */
	durationMs?: number;
	/** 会话内条目树父节点 id(/tree 语义)。 */
	parentId?: string | null;
}

export interface BashExecutionMessage {
	role: "bashExecution";
	command: string;
	output: string;
	exitCode: number | undefined;
	cancelled: boolean;
	truncated: boolean;
	timestamp: number;
	/** True when the "!!" prefix excluded this result from the model context. */
	excludeFromContext?: boolean;
	/** 会话内条目树父节点 id(/tree 语义)。 */
	parentId?: string | null;
}

export type WireMessage = UserMessage | DeveloperMessage | AssistantMessage | ToolResultMessage | BashExecutionMessage;

// ═══════════════════════════════════════════════════════════════════════════
// Session entries (rendered subset; cast `as SessionEntry` at the JSON
// boundary and skip unknown `type`s in a tolerant `default:`)
// ═══════════════════════════════════════════════════════════════════════════

export type SessionKind = "coding" | "bot" | "group";

/** 会话归属：项目会话按目录反查，bot 会话按 bot id 直达。
 *
 *  `group` 会话是一个房间的共享时间线：成员各自在自己的会话里跑，房间只
 *  记录"谁在这条时间线上说过什么"。房间 id 指向 `groups/<id>/group.json`，
 *  与会话一一对应（一个房间一条时间线，不按轮次拆分）。 */
export type SessionOwner =
	{ kind: "project"; id: string } | { kind: "bot"; id: string } | { kind: "group"; id: string };

export interface SessionHeader {
	type: "session";
	id: string;
	title?: string;
	timestamp: string;
	cwd: string;
	/** User-picked model for a history (non-live) session — persisted by
	 *  session.setModel and applied when the session is next continued. */
	model?: string;
	/** User-picked thinking effort for a history session (setThinkingLevel). */
	thinkingLevel?: string;
	/** 会话预设 id:`agentPresets.select` 与创建路径落盘,session.modes
	 *  读回 —— GUI 用它决定 design 风格 chip 与上下文面板的预设名。
	 *  旧名 `modeId` 仍被读取(改名之前写下的会话头),新写入只用本字段。 */
	agentPreset?: string | null;
	/** M3.2 创作面 project metadata(docs/review/0.5.0-m3.1-creation-surface-design.md
	 *  §4 契约,≤16KiB,daemon 侧校验)。创建路径经 persistHeaderPatch 落入
	 *  view-store 快照头;shape 校验归 daemon/creation.ts。 */
	projectMetadata?: Record<string, unknown>;
	/** Additional workspace directories beyond `cwd` (multi-root). Absolute,
	 *  normalized, deduplicated. Absent on legacy single-cwd sessions. */
	additionalDirectories?: string[];
	/** 缺失 = `coding`：改名之前写下的会话头不必迁移。 */
	kind?: SessionKind;
	/** 缺失 = 按 `cwd` 反查的 `{ kind: "project" }`。 */
	owner?: SessionOwner;
}

export interface EntryBase {
	id: string;
	parentId: string | null;
	timestamp: string;
}

export interface MessageEntry extends EntryBase {
	type: "message";
	message: WireMessage;
}

export interface CustomMessageEntry extends EntryBase {
	type: "custom_message";
	customType: string;
	content: string | (TextContent | ImageContent)[];
	details?: unknown;
	display: boolean;
}

/**
 * Payload-only journal entry. It never reaches the model context and no
 * transcript row renders it; readers that need the payload (e.g. the turn-tail
 * `deliverables/presented` declaration) scan it by `customType`.
 */
export interface CustomEntry extends EntryBase {
	type: "custom";
	customType: string;
	data?: unknown;
}

export interface CompactionEntry extends EntryBase {
	type: "compaction";
	summary: string;
	shortSummary?: string;
	firstKeptEntryId: string;
	tokensBefore: number;
	/** Estimated context tokens after the rewrite; absent on legacy entries. */
	tokensAfter?: number;
	/** Compaction strategy used for display; absent on legacy/extension entries. */
	method?: string;
	/** Non-fatal progress warning attached to this compaction. */
	warning?: string;
}

export interface BranchSummaryEntry extends EntryBase {
	type: "branch_summary";
	fromId: string;
	summary: string;
}

export interface ModelChangeEntry extends EntryBase {
	type: "model_change";
	/** Model in "provider/modelId" format. */
	model: string;
	role?: string;
}

export interface ThinkingLevelChangeEntry extends EntryBase {
	type: "thinking_level_change";
	thinkingLevel?: string | null;
}

/** `customType` marker for durable fork-provenance boundaries (ignored by LLM context). */
export const FORK_BOUNDARY_CUSTOM_TYPE = "fork_boundary";

export type ForkBoundarySource = "session" | "message" | "btw";

export interface ForkBoundaryData {
	/** How the child session diverged from its parent. */
	source: ForkBoundarySource;
	/** Source session ID. */
	parentSessionId: string;
	/** Display title of the source session captured at fork time. */
	parentTitle?: string;
	/** Whether the fork stayed in the parent folder or created a Git worktree. */
	workspaceMode?: "current" | "worktree";
	/** Worktree directory created for `workspaceMode === "worktree"`. */
	worktreePath?: string;
	/** Git branch checked out for `workspaceMode === "worktree"`. */
	worktreeBranch?: string;
	/** Entry/message ID targeted by `session.forkAt`. */
	forkedAtMessageId?: string;
}

/** Narrow a `SessionEntry` to its `fork_boundary` payload when present and valid. */
export function readForkBoundaryData(entry: {
	type?: string;
	customType?: string;
	data?: unknown;
}): ForkBoundaryData | null {
	if (entry.type !== "custom" || entry.customType !== FORK_BOUNDARY_CUSTOM_TYPE) return null;
	if (!entry.data || typeof entry.data !== "object") return null;
	const raw = entry.data as Record<string, unknown>;
	const source = raw.source;
	if (source !== "session" && source !== "message" && source !== "btw") return null;
	if (typeof raw.parentSessionId !== "string" || !raw.parentSessionId.trim()) return null;
	const workspaceMode =
		raw.workspaceMode === "current" || raw.workspaceMode === "worktree" ? raw.workspaceMode : undefined;
	return {
		source,
		parentSessionId: raw.parentSessionId.trim(),
		...(typeof raw.parentTitle === "string" && raw.parentTitle.trim() ? { parentTitle: raw.parentTitle.trim() } : {}),
		...(workspaceMode ? { workspaceMode } : {}),
		...(typeof raw.worktreePath === "string" && raw.worktreePath.trim()
			? { worktreePath: raw.worktreePath.trim() }
			: {}),
		...(typeof raw.worktreeBranch === "string" && raw.worktreeBranch.trim()
			? { worktreeBranch: raw.worktreeBranch.trim() }
			: {}),
		...(typeof raw.forkedAtMessageId === "string" && raw.forkedAtMessageId.trim()
			? { forkedAtMessageId: raw.forkedAtMessageId.trim() }
			: {}),
	};
}

export type SessionEntry =
	| MessageEntry
	| CustomMessageEntry
	| CustomEntry
	| CompactionEntry
	| BranchSummaryEntry
	| ModelChangeEntry
	| ThinkingLevelChangeEntry;

/** Entry start instant (ms): message entries carry the wire timestamp as a
 *  number; every other entry type parses its ISO `timestamp`. On the
 *  production path the two are the same instant (materialized views stamp
 *  `entry.timestamp = new Date(message.timestamp).toISOString()`) — reading
 *  the numeric field directly keeps the anchor robust against lossy
 *  re-serialization. */
export function entryStartMs(e: SessionEntry): number {
	return e.type === "message" ? e.message.timestamp : Date.parse(e.timestamp);
}

/** 回合起点判定(唯一实现,daemon 与全部 GUI 写侧共用):user message,或
 *  advisor 定制消息且 display=true(agent 主动发起的轮没有 user 消息,
 *  冻结用时必须锚在该顾问笔记上而不是几小时前的上一条用户消息)。 */
export function isTurnStartEntry(e: SessionEntry | undefined): boolean {
	if (!e) return false;
	// Total by contract: this predicate is applied to raw journal records, not
	// only well-formed entries (the daemon indexes unvalidated JSONL lines), so a
	// `type: "message"` row with no `message` must be skipped rather than throw —
	// a throw on one malformed line takes the daemon down with it.
	if (e.type === "message") return e.message?.role === "user";
	if (e.type === "custom_message") return e.customType === "advisor" && e.display === true;
	return false;
}

/**
 * 顾问笔记的人读文本:`details.notes[].note`,多条以 "; " 连接,空的丢弃。
 *
 * 顾问条目的 `content` 是**给模型看的** `<advisory severity="…" guidance="…">`
 * XML —— 同一段文字外加严重度/引导属性,写给人看的部分在 notes 里。任何把这条
 * 笔记渲染给人看的表面都必须走这里:daemon 的轮次摘要(导航条悬停面板直接渲染它)、
 * GUI 的 Markdown 导出,等等。回退到 `content` 会把 XML 标签摆到用户面前。
 */
export function advisorNoteText(details: unknown): string {
	if (details === null || typeof details !== "object" || !("notes" in details)) return "";
	const notes = (details as { notes?: unknown }).notes;
	if (!Array.isArray(notes)) return "";
	return notes
		.map(n => (typeof (n as { note?: unknown } | null)?.note === "string" ? (n as { note: string }).note : ""))
		.filter(s => s.trim().length > 0)
		.join("; ");
}

/** Frozen round-total record, shared by the daemon (agent_end in the
 *  materialized view) and every GUI write side: ONE key space, so daemon-seeded
 *  snapshots and live GUI writes hit the same lookup. Key = 回合起点
 *  entryStartMs;value = 末条事件 entryStartMs − 起点(同一 wire 时钟,
 *  绝不混 Date.now——provider 时钟滞后时 wall-clock 会把总时长吹大几个量级)。
 *  末条早于起点(时钟回拨)返回 null,不冻结垃圾值。 */
export function roundDurationRecord(
	entries: readonly SessionEntry[],
): { turnStartMs: number; durationMs: number } | null {
	let turnStartMs: number | undefined;
	for (const e of entries) {
		if (!isTurnStartEntry(e)) continue;
		const ts = entryStartMs(e);
		if (Number.isFinite(ts)) turnStartMs = ts;
	}
	if (turnStartMs === undefined) return null;
	const last = entries[entries.length - 1];
	const endMs = last ? entryStartMs(last) : Number.NaN;
	if (!Number.isFinite(endMs) || endMs < turnStartMs) return null;
	return { turnStartMs, durationMs: endMs - turnStartMs };
}

/** customType of collab peer prompts injected on the host. */
export const COLLAB_PROMPT_MESSAGE_TYPE = "collab-prompt";

/** `details` shape of `custom_message` entries with `customType === "collab-prompt"`. */
export interface CollabPromptDetails {
	from?: string;
	deviceKind?: string;
	devicePlatform?: string;
}

/** Wire form of a TTSR rule (rule violation → stream rewind + inject). */
export interface WireTtsrRule {
	name: string;
	description?: string;
	content?: string;
}

/** Wire form of a session custom message (irc 等). */
export interface WireCustomMessage {
	role: "custom";
	customType: string;
	content: string | (TextContent | ImageContent)[];
	display: boolean;
	details?: unknown;
	attribution?: string;
	timestamp: number;
}

// ═══════════════════════════════════════════════════════════════════════════
// Events (handled subset)
// ═══════════════════════════════════════════════════════════════════════════

export type AgentEvent =
	| { type: "agent_start" }
	| { type: "agent_end" }
	| { type: "turn_start" }
	| { type: "turn_end" }
	| { type: "message_start"; message: WireMessage }
	/** Carries the FULL accumulating partial message — no delta tracking needed. */
	| { type: "message_update"; message: WireMessage }
	| { type: "message_end"; message: WireMessage }
	| { type: "tool_execution_start"; toolCallId: string; toolName: string; args: unknown; intent?: string }
	| { type: "tool_execution_update"; toolCallId: string; toolName: string; args: unknown; partialResult: unknown }
	| { type: "tool_execution_end"; toolCallId: string; toolName: string; result: unknown; isError?: boolean }
	| {
			type: "notice";
			level: "info" | "warning" | "error";
			message: string;
			source?: string;
			/** One-line headline; absent for a message-only daemon notice. */
			title?: string;
			/** Technical context: stack, path, reason code. */
			details?: string;
			/** Stable identity a producer can retract with `notice_dismiss`. */
			key?: string;
	  }
	| { type: "notice_dismiss"; key: string }
	| { type: "ttsr_triggered"; rules: WireTtsrRule[] }
	| { type: "irc_message"; message: WireCustomMessage }
	| { type: "auto_compaction_start"; reason: string; action: string }
	| { type: "auto_compaction_end"; aborted: boolean; willRetry: boolean; errorMessage?: string; skipped?: boolean }
	| { type: "auto_retry_start"; attempt: number; maxAttempts: number; delayMs: number; errorMessage: string }
	| { type: "auto_retry_end"; success: boolean; attempt: number; finalError?: string }
	| { type: "thinking_level_changed"; thinkingLevel?: string }
	/**
	 * Daemon-synthetic (RPC session.branchAt, TUI navigateTree parity): the
	 * session tree leaf moved IN PLACE — 撤回 / 编辑 / 重试 / branch switch.
	 * `leafId` is the VIEW key ("role:timestamp") of the new leaf's nearest
	 * message ancestor, or null when the leaf moved to the ROOT (rewind of
	 * the first user message → active path is empty). Journaled + broadcast
	 * via the daemon's publishWireEvent so GUI clients refresh their
	 * snapshot; carries no transcript rows of its own.
	 *
	 * `path` / `pathEntries` (additive, daemon ≥ this revision): the active
	 * path AFTER the move in VIEW-key space — `path` = entry ids root →
	 * leaf, `pathEntries` = the wire rows for those ids (message entries
	 * only, parentId = nearest MESSAGE ancestor's view key, same convention
	 * the materialized view uses). Lets subscribers re-anchor locally even
	 * when the branch target sits OUTSIDE the tail window (>200 entries):
	 * re-fetching session.resume only returns the newest 200 rows, which
	 * left long-session 撤回 looking like a no-op (old tail stayed on
	 * screen). Truncated from the LEAF end to the daemon's tail window
	 * (TAIL_ENTRIES); a cut chain reads exactly like a tail window
	 * (root-most kept entry's parentId points outside the payload).
	 * Absent on older daemons — clients fall back to the resume re-fetch.
	 */
	| {
			type: "session_leaf_moved";
			leafId: string | null;
			path?: string[];
			pathEntries?: SessionEntry[];
	  }
	/**
	 * Daemon-synthetic: a user prompt was dropped before dispatch (usage
	 * preflight denial / abort raced turn setup — `AgentSession.prompt`
	 * hands the typed text back via `setPromptDropped` instead of silently
	 * losing it). The daemon session host registers that hook at adoption
	 * and publishes this so GUI clients can restore the text into the
	 * composer instead of watching the send vanish. Journaled like
	 * `session_leaf_moved`; a reconnect replay re-restoring the text is the
	 * desired outcome (the prompt never reached the model either way).
	 */
	| { type: "prompt_dropped"; text: string; images?: ImageContent[] }
	/**
	 * Daemon-synthetic: the turn-change recorder finalized one agent run's
	 * file snapshot (the review surface's `session.turnChanges` data). The
	 * daemon publishes this via publishWireEvent right after recording, so
	 * the announcement is journaled beside the turn it summarizes and any
	 * client can discover snapshots by scanning the session log instead of
	 * inferring turn ends locally. `turnSeq` is the recorder's per-session
	 * turn sequence (the RPC coordinate), NOT the journal seq this record
	 * carries. Carries no transcript rows of its own. Absent on older
	 * daemons — clients fall back to end-of-run inference.
	 */
	| { type: "turn_changes_recorded"; turnSeq: number };

// ═══════════════════════════════════════════════════════════════════════════
// File references
// ═══════════════════════════════════════════════════════════════════════════

/** Canonical blob hash shape: exactly 64 lowercase hex chars (a SHA-256 digest). */
export const BLOB_HASH_RE = /^[a-f0-9]{64}$/;

/** Persisted blob reference prefix: `BlobStore` results and transport image data. */
export const BLOB_REF_PREFIX = "blob:sha256:";

/** Readable blob reference prefix, carried by prompt lines and `read`. */
export const BLOB_URL_PREFIX = "blob://";

/**
 * Artifact session id charset: a session file basename without `.jsonl`. The id
 * is joined into a filesystem path below the sessions root, so separators are
 * excluded by construction.
 */
export const ARTIFACT_SESSION_ID_RE = /^[A-Za-z0-9._-]+$/;

/**
 * Reference to file bytes crossing the daemon/GUI/tool boundary.
 *
 * - `blob` — content-addressed bytes; `hash` is the identity, the rest is
 *   display metadata supplied by the uploading client.
 * - `artifact` — a numbered session artifact. Without `sessionId` it resolves
 *   in the caller's session; with one it is pinned to that session.
 * - `workspace` — a workspace-relative path.
 */
export type FileRef =
	| { scheme: "blob"; hash: string; size?: number; mimeType?: string; name?: string }
	| { scheme: "artifact"; sessionId?: string; seq: string }
	| { scheme: "workspace"; path: string };

/** Blob branch of {@link FileRef}; attachment results only ever store blobs. */
export type BlobFileRef = Extract<FileRef, { scheme: "blob" }>;

/** Attachment results always echo the display metadata the upload supplied. */
export type AttachmentFileRef = BlobFileRef & { size: number; mimeType: string; name: string };

/** Absolute-reference prefix; a workspace path never carries one. */
const SCHEME_PREFIX_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;

function isArtifactSessionId(value: string): boolean {
	return ARTIFACT_SESSION_ID_RE.test(value) && value !== "." && value !== ".." && !value.startsWith(".");
}

/**
 * Split an `artifact://` payload into its optional session pin and numeric seq.
 * The seq is a per-session counter, so a non-numeric id cannot name an artifact.
 */
function parseArtifactRef(rest: string): FileRef | null {
	const slash = rest.indexOf("/");
	if (slash < 0) return /^\d+$/.test(rest) ? { scheme: "artifact", seq: rest } : null;
	const sessionId = rest.slice(0, slash);
	const seq = rest.slice(slash + 1);
	if (!isArtifactSessionId(sessionId) || !/^\d+$/.test(seq)) return null;
	return { scheme: "artifact", sessionId, seq };
}

/**
 * A workspace ref must stay inside the workspace: absolute roots (POSIX, UNC,
 * or a Windows drive) and any `..` segment would address something else.
 */
function parseWorkspaceRef(value: string): FileRef | null {
	if (!value || SCHEME_PREFIX_RE.test(value) || value.startsWith("/") || value.startsWith("\\")) return null;
	if (value.split(/[\\/]+/).includes("..")) return null;
	return { scheme: "workspace", path: value };
}

/**
 * Parse one reference into a {@link FileRef}, or null when it is not a valid
 * reference. Blob hashes, artifact session ids, and workspace escapes are
 * rejected here, so every caller shares one validation boundary.
 */
export function parseFileRef(input: string): FileRef | null {
	const value = input.trim();
	if (value.startsWith(BLOB_REF_PREFIX)) {
		const hash = value.slice(BLOB_REF_PREFIX.length);
		return BLOB_HASH_RE.test(hash) ? { scheme: "blob", hash } : null;
	}
	if (value.startsWith(BLOB_URL_PREFIX)) {
		const hash = value.slice(BLOB_URL_PREFIX.length);
		return BLOB_HASH_RE.test(hash) ? { scheme: "blob", hash } : null;
	}
	if (value.startsWith("artifact://")) return parseArtifactRef(value.slice("artifact://".length));
	if (SCHEME_PREFIX_RE.test(value)) return null;
	return parseWorkspaceRef(value);
}

/**
 * Render a reference in the form consumers read: blobs and artifacts as their
 * URL form, workspace refs as the relative path itself.
 */
export function formatFileRef(ref: FileRef): string {
	switch (ref.scheme) {
		case "blob":
			return `${BLOB_URL_PREFIX}${ref.hash}`;
		case "artifact":
			return ref.sessionId ? `artifact://${ref.sessionId}/${ref.seq}` : `artifact://${ref.seq}`;
		case "workspace":
			return ref.path;
	}
}

// ═══════════════════════════════════════════════════════════════════════════
// Attachments (attachment.put / attachment.get / attachment.stat)
// ═══════════════════════════════════════════════════════════════════════════

/** `attachment.put` success payload. */
export interface AttachmentPutResult {
	ref: AttachmentFileRef;
	/** `formatFileRef(ref)` — the reference prompt lines carry. */
	url: string;
}

/** `attachment.get` payload: one base64 page of a stored blob. */
export interface AttachmentGetResult {
	/** Base64 bytes of the page, starting at `offset`. */
	content: string;
	/** Full blob size, not the page size. */
	size: number;
	offset: number;
}

/** `attachment.stat` payload. A probe never fails: an unknown or malformed
 *  hash is simply `exists: false`. */
export interface AttachmentStatResult {
	exists: boolean;
	size: number;
}

// ═══════════════════════════════════════════════════════════════════════════
// Daemon global events (events.subscribe — NOT session events)
// ═══════════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════════
// Speech models (stt.modelStatus / stt.modelDownload)
// ═══════════════════════════════════════════════════════════════════════════

/** One speech-model tier as reported by `stt.modelStatus`. */
export interface SttModelRow {
	key: string;
	label: string;
	cached: boolean;
}

/**
 * `stt.modelStatus` payload. `downloads` lists tiers mid-fetch so a window
 * mounted mid-download can render its progress row immediately instead of
 * waiting for the next progress tick.
 *
 * `defaultKey`/`defaultCached` support the first-use guide flow: the client
 * can tell, without resolving settings itself, whether the model a dictation
 * would actually load is already on disk — and prompt the guided install
 * instead of surfacing a bare RPC error (A 快赢包: 语音首次使用引导).
 */
export interface SttModelStatusResponse {
	models: SttModelRow[];
	downloads?: string[];
	/** Tier `stt.transcribe` loads when the caller omits `modelKey` (settings `stt.modelName` resolved). */
	defaultKey?: string;
	/** Whether that tier is fully present in the local cache. */
	defaultCached?: boolean;
}

/**
 * One finished dictation as kept by `stt.history*` (local JSONL store in
 * the agent dir). `rawText` is the transcript as recognized;
 * `finalText` is what landed after cleanup → replacements → enhance.
 * Retention is governed by `stt.historyEnabled` /
 * `stt.historyRetentionDays`; audio itself is never stored.
 */
export interface SttHistoryEntry {
	id: string;
	/** Epoch ms when the run finished. */
	ts: number;
	rawText: string;
	finalText: string;
	replacedCount: number;
	cleaned: boolean;
	enhanced: boolean;
	processingMs: number;
	audioSeconds: number;
	modelKey: string;
	/** Where the dictation ran: "composer" | "hero" | "global". */
	source: string;
}

/** `stt.historyList` payload, newest first. */
export interface SttHistoryListResponse {
	entries: SttHistoryEntry[];
}

/** `stt.historyAdd` request entry: a finished run without id/ts (daemon assigns both). */
export type SttHistoryDraftEntry = Omit<SttHistoryEntry, "id" | "ts">;

/**
 * Speech-model download events. These ride the daemon's **global** event
 * stream (`events.subscribe`), not the session stream — `stt.modelDownload`
 * is fire-and-forget (GB-scale fetches outlive the 15s RPC timeout), so
 * progress AND both terminal outcomes are delivered here. A consumer that
 * only awaits the RPC will never see a download failure.
 */
export type SttDownloadEvent =
	| {
			type: "stt.downloadProgress";
			modelKey: string;
			percent: number;
			loaded?: number;
			total?: number;
			label?: string;
	  }
	| { type: "stt.downloadDone"; modelKey: string }
	| { type: "stt.downloadError"; modelKey: string; message: string };

/** Runtime guard: the daemon sends these as untyped `payload` bags. */
export function isSttDownloadEvent(value: unknown): value is SttDownloadEvent {
	if (typeof value !== "object" || value === null) return false;
	const v = value as { type?: unknown; modelKey?: unknown; percent?: unknown };
	if (typeof v.type !== "string" || !v.type.startsWith("stt.download")) return false;
	if (v.type === "stt.downloadProgress") return typeof v.percent === "number";
	return v.type === "stt.downloadDone" || v.type === "stt.downloadError";
}

// ═══════════════════════════════════════════════════════════════════════════
// Speech models (tts.modelStatus / tts.modelDownload)
// ═══════════════════════════════════════════════════════════════════════════

/** One local TTS model tier as reported by `tts.modelStatus`. */
export interface TtsModelRow {
	key: string;
	label: string;
	cached: boolean;
	/**
	 * The tier's voice catalog (registry order = sherpa speaker-id order). The
	 * picker's per-tier voice radios render exactly this list and write the
	 * chosen id to `tts.localVoice`; shells must not invent ids. Optional so
	 * older daemons/peers keep interoping (absence → no voice sub-list).
	 */
	voices?: { id: string; label: string; gender?: "female" | "male"; lang?: "zh" | "en" }[];
}

/** `tts.synthesize` payload: compact base64 PCM16LE mono audio (~8× smaller
 *  than JSON floats), MP3 (Edge Neural TTS), or legacy `audio` float-array fallback. */
export interface TtsSynthesizeResponse {
	audioBase64?: string | null;
	encoding?: "pcm16le" | "mp3";
	audio?: number[] | null;
	sampleRate: number;
	/** True when the daemon applied the requested speech rate natively (pitch-preserved). */
	rateApplied?: boolean;
	error?: string;
}

/** Detected host GPU entry reported by `voice.runtimeStatus`. */
export interface VoiceGpuInfo {
	name: string;
	vendor: "nvidia" | "amd" | "intel" | "apple" | "other";
	discrete: boolean;
	vramMb?: number;
	driverVersion?: string;
	/** DirectML adapter index on Windows (excluding virtual/remote display adapters). */
	dmlDeviceId?: number;
}

/** Execution provider diagnostics for one local speech/tiny runtime backend. */
export interface VoiceEngineRuntimeInfo {
	runtimeSource?: "bundled" | "external";
	runtimeDir?: string;
	compiledProviders: string[];
	activeProvider: string;
	numThreads?: number;
	recommendedDmlDeviceId?: number;
	selectedDmlDeviceId?: number;
	fallbackReason?: string;
}

/** `voice.runtimeStatus` payload: honest hardware & backend capability report. */
export interface VoiceRuntimeStatusResponse {
	platform: string;
	arch: string;
	cpu: { model: string; logicalCores: number };
	gpus: VoiceGpuInfo[];
	cuda: { detected: boolean; toolkitPath?: string; version?: string };
	sherpa: VoiceEngineRuntimeInfo & { runtimeSource: "bundled" | "external"; numThreads: number };
	onnx: VoiceEngineRuntimeInfo;
	settings: {
		device: string;
		cpuThreads: number;
		dmlDeviceId: number;
		sherpaRuntimeDir: string;
	};
	cloud: {
		edgeAvailable: boolean;
		geminiConfigured: boolean;
	};
}

/** `tts.modelStatus` payload. `downloads` lists model keys mid-fetch so a
 *  window mounted mid-download can render its progress row immediately.
 *  `defaultKey` mirrors the resolved `tts.localModel` config (the radio seed). */
export interface TtsModelStatusResponse {
	models: TtsModelRow[];
	downloads?: string[];
	defaultKey?: string;
}

/** `tts.rewrite` payload: one markdown block rewritten into spoken prose by
 *  the session's tiny/smol role. `null` means no model/key resolved, the
 *  rewrite timed out or failed, or the block was judged unspeakable — the
 *  caller falls back to mechanical sanitization. */
export interface TtsRewriteResponse {
	text: string | null;
}

/**
 * Local TTS model download events — the TTS mirror of the STT channel: same
 * global event stream, same fire-and-forget download contract (the RPC
 * returns immediately; progress AND both terminal outcomes ride events).
 */
export type TtsDownloadEvent =
	| {
			type: "tts.downloadProgress";
			modelKey: string;
			percent: number;
			/** Human-readable stage text (daemon-localized). */
			label?: string;
			/** Byte counts when the worker reports them (STT shape parity);
			 *  currently absent — the TTS workers emit integer percent only. */
			loaded?: number;
			total?: number;
	  }
	| { type: "tts.downloadDone"; modelKey: string }
	| { type: "tts.downloadError"; modelKey: string; message: string };

/** Runtime guard: the daemon sends these as untyped `payload` bags. */
export function isTtsDownloadEvent(value: unknown): value is TtsDownloadEvent {
	if (typeof value !== "object" || value === null) return false;
	const v = value as { type?: unknown; modelKey?: unknown; percent?: unknown };
	if (typeof v.type !== "string" || !v.type.startsWith("tts.download")) return false;
	if (v.type === "tts.downloadProgress") return typeof v.percent === "number";
	return v.type === "tts.downloadDone" || v.type === "tts.downloadError";
}

// ═══════════════════════════════════════════════════════════════════════════
// State & agents
// ═══════════════════════════════════════════════════════════════════════════

export interface WireModel {
	id: string;
	name: string;
	provider: string;
	contextWindow: number | null;
}

export interface ContextUsage {
	tokens: number | null;
	contextWindow: number | null;
	percent: number | null;
}

/**
 * One host-computed projection value (session-projection seam).
 *
 * `values` is keyed by projection name; each value is a complete current read
 * model derived from committed session events. Clients never fold domain
 * events themselves: the daemon publishes a baseline on open/subscribe and a
 * change list whenever a unit's view changes.
 */
export interface SessionProjectionValues {
	readonly [key: string]: unknown;
}

/** One changed projection key in a live push frame. */
export interface SessionProjectionChange {
	key: string;
	value: unknown;
}

/** Baseline projection state attached to a session snapshot / subscribe. */
export interface SessionProjectionSnapshot {
	values: SessionProjectionValues;
	/** Highest journal seq the values reflect; 0 when all values are sampled
	 *  outside the journal (model/route metadata). */
	seq: number;
}

/**
 * Live context occupancy and whole-session usage — the `contextUsage`
 * projection. It replaces the GUI's per-surface `session.contextUsage` polls:
 * one host unit folds committed messages, samples the live stats at turn
 * boundaries, and pushes whole values to every subscriber.
 */
export interface ContextUsageProjection {
	/** `provider/id` when known, never a bare id. */
	model: string | null;
	tokens: number;
	contextWindow: number;
	percent: number;
	usage: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		totalTokens: number;
		cost: number;
		cacheHitRate: number | null;
	};
	/** Visible-window timing fold (`deriveWindowStats`), shared with `session.contextUsage.windowStats`. */
	windowStats?: WindowStats;
}

/**
 * Goal and plan switches — the `sessionMode` projection.
 *
 * These two have no wire event of their own: `session.setGoal` / `session.setPlan`
 * write them through the live session, so the daemon samples them after the RPC
 * and pushes the result. A client therefore renders the badges from a pushed
 * value instead of re-reading `session.modes` on a timer, and a change made by
 * the TUI or another device lands immediately.
 */
export interface SessionModeProjection {
	/** Active goal, or null when goal mode is off. */
	goal: { enabled: boolean; objective?: string; status?: string } | null;
	plan: boolean;
}

export interface Participant {
	name: string;
	role: "host" | "peer";
	/** True when the peer joined through a read-only (view) link. */
	readOnly?: boolean;
}

/** Debounced footer snapshot broadcast by the host. */
export interface SessionState {
	isStreaming: boolean;
	queuedMessageCount: number;
	sessionName?: string;
	/** Host cwd — display only; the peer never chdirs. */
	cwd: string;
	model?: WireModel;
	thinkingLevel?: string;
	contextUsage?: ContextUsage;
	participants: Participant[];
	isAborting?: boolean;
	/** Live goal mode (GUI badge) — populated by the daemon for live sessions. */
	goalMode?: { enabled: boolean; objective?: string; status?: string } | null;
	/** Live plan mode (read-only proposal flow). */
	planMode?: boolean;
	/** Aggregated todo progress per phase (done/total). */
	todo?: { name: string; done: number; total: number }[];
	/** Per-session pause gate state (daemon fills for live + archived
	 *  sessions; persisted across idle-archive/reactivation). */
	paused?: boolean;
	pausedAt?: number | null;
}

/** One session's current presence, independent of whether the GUI streams it. */
export type SessionPresencePhase =
	| "idle"
	| "starting"
	| "thinking"
	| "tool"
	| "awaiting-approval"
	| "awaiting-input"
	| "streaming"
	| "compacting"
	| "finalizing"
	| "error"
	| "paused";

export interface SessionPresence {
	sessionId: string;
	phase: SessionPresencePhase;
	working: boolean;
	live: boolean;
	paused: boolean;
	activeTool: string | null;
	pendingApprovals: number;
	pendingQuestions: number;
	updatedAt: string;
}

/**
 * 会话里的一个意图：用户在做的一件**事**，可以横跨很多轮。
 *
 * 它不是一条消息，也不是一个话题标签。一个有转折的会话会有好几个意图，而且
 * 一个意图可以落在另一个意图的跨度里。两侧都按这个理解用：面板按"最近触动的
 * 在前"排，悬浮卡的概要取最近那一个。
 */
export interface SessionSummaryIntent {
	/** 短目标，用用户自己的说法。 */
	title: string;
	/** 为什么开始做这件事。 */
	initialIntent: string;
	/** 现在**实际为真**的事，是 runbook 不是流水账。 */
	progress: string[];
	/** 模型的推断，不是用户提过的要求；展示时必须与事实分开。 */
	nextSteps: { what: string; why: string; expect: string }[];
	/** `[首轮, 末轮]` 用户发言区间。列表，因为一个意图可以休眠后再续上。 */
	ranges: [number, number][];
	status: "active" | "completed" | "abandoned";
	/** 结果**是否被确认过**，与 `status` 是两条轴。false 表示讨论结束了但成果
	 *  从没被验证——合并了没跑过、修了没看过。这是整份摘要里最有用的一条事实。 */
	verified: boolean | null;
	/** 这个意图覆盖到的最高轮次；面板与小卡都按它排序。 */
	lastTouchedTurn: number;
	/** 触发这个意图的那一轮（"一个问题引发了这件事"，它本身不是目标）。 */
	originTurn: number | null;
}

/**
 * 一个会话的意图摘要。
 *
 * 由后台在轮次结束后生成，**不是**用户聊天记录的一部分：它是模型的派生物，
 * 所以随会话一起失效（转录一动就算旧）。
 */
export interface SessionSummary {
	/** 最近触动的在前——落盘时就是这个顺序。 */
	intents: SessionSummaryIntent[];
	/** 这个项目必须怎么跑的零散事实（某个必需参数、改完必须做的一步）。 */
	constraints: string[];
}

export interface AgentCapabilities {
	/** Whether `agents.kill` can cancel this individual agent without aborting its parent. */
	canKill?: boolean;
	/** Whether `agents.revive` can restore this agent when parked/aborted. */
	canRevive?: boolean;
	/** Whether `agents.chat` can send follow-up turns directly to this agent. */
	canChat?: boolean;
}

export interface AgentSnapshot {
	id: string;
	/** Instance label — the name the user sees for this run. Never the
	 *  shared agent definition name: several spawns of one definition would
	 *  otherwise collapse onto the same title. */
	displayName: string;
	/** Agent definition that produced this row (`scout`, `designer`, …).
	 *  Display metadata only; address and title stay instance-level. */
	agentName?: string;
	kind: "main" | "sub";
	parentId?: string;
	status: "running" | "idle" | "parked" | "aborted";
	/** Whether the host has a transcript file for this agent (gates remote transcript fetch). */
	hasSessionFile: boolean;
	createdAt: number;
	lastActivity: number;
	/** Child session id (`session.list` row identity) — the id the GUI opens
	 *  as a conversation. Absent while the child has never been scanned; the
	 *  transcript still resolves from the agent id. */
	sessionId?: string;
	/** Last known activity gist (assignment summary for a persisted child);
	 *  the roster's second line when no live progress frame exists. */
	activity?: string;
	/** Control capabilities for this agent. Omitted fields default to true for native MusePi agents. */
	capabilities?: AgentCapabilities;
}

// ═══════════════════════════════════════════════════════════════════════════
// Bus payloads (task subagent lifecycle/progress channels)
// ═══════════════════════════════════════════════════════════════════════════

export interface AgentProgress {
	index: number;
	id: string;
	agent: string;
	status: "pending" | "running" | "completed" | "failed" | "aborted";
	task: string;
	description?: string;
	lastIntent?: string;
	currentTool?: string;
	currentToolArgs?: string;
	currentToolStartMs?: number;
	recentTools: { tool: string; args: string; endMs: number }[];
	recentOutput: string[];
	toolCount: number;
	requests: number;
	tokens: number;
	contextTokens?: number;
	contextWindow?: number;
	cost: number;
	durationMs: number;
	/** True while the subagent is parked on a user decision (approval or ask)
	 *  forwarded to the parent session's UI. Cleared when the prompt settles. */
	awaitingApproval?: boolean;
	resolvedModel?: string;
}

export interface SubagentProgressPayload {
	index: number;
	agent: string;
	task: string;
	parentToolCallId?: string;
	assignment?: string;
	progress: AgentProgress;
	sessionFile?: string;
	/** Owning daemon session id (routing metadata; absent on legacy emitters). */
	sessionId?: string;
}

export interface SubagentLifecyclePayload {
	id: string;
	agent: string;
	description?: string;
	status: "started" | "completed" | "failed" | "aborted";
	sessionFile?: string;
	parentToolCallId?: string;
	index: number;
	/** Owning daemon session id (routing metadata; absent on legacy emitters). */
	sessionId?: string;
}

// ═══════════════════════════════════════════════════════════════════════════
// Frames (JSON inside the AES-GCM seal)
// ═══════════════════════════════════════════════════════════════════════════

export type CollabUiSelectItem = string | { label: string; description?: string };

export type CollabUiResponseValue = string | undefined;

export type CollabUiRequestDraft =
	| {
			kind: "select";
			title: string;
			options: CollabUiSelectItem[];
			initialIndex?: number;
			selectionMarker?: "radio" | "checkbox";
			checkedIndices?: number[];
			markableCount?: number;
			helpText?: string;
	  }
	| {
			kind: "editor";
			title: string;
			prefill?: string;
	  };

export type CollabUiRequest = CollabUiRequestDraft & { reqId: number };

/** A tool call awaiting an operator decision on the authoritative host. */
/** A pending ask the host wants a writable peer to answer. */
export type CollabAskRequest =
	| {
			requestId: string;
			title: string;
			options: string[] | null;
			multi: boolean;
			mode: "select" | "input";
			timeoutMs?: number;
			initialIndex?: number;
			helpText?: string;
			disabledIndices?: readonly number[];
			prefill?: string;
	  }
	| {
			requestId: string;
			title: string;
			mode: "dialog";
			questions: unknown[] | null;
			timeoutMs?: number;
			helpText?: string;
	  };

export interface ToolApprovalRequest {
	requestId: string;
	tool: string;
	args: unknown;
	prompt: string | null;
	review?: {
		decision: "manual" | "reject";
		reasonCode: string;
		reason: string;
		riskLevel?: "low" | "medium" | "high" | "critical" | null;
		model?: string;
	};
}

export type PeerFrame =
	| {
			t: "hello";
			proto: number;
			name: string;
			/**
			 * base64url write token proving full-link possession; absent for
			 * read-only (view) links. The host marks peers without a valid token
			 * read-only and rejects their mutating frames.
			 */
			writeToken?: string;
			/**
			 * Self-claimed device identity for the owner-facing device list:
			 * a stable per-profile id plus display facts. Untrusted claims —
			 * the host sanitizes them and they grant nothing by themselves.
			 */
			device?: { id: string; name?: string; kind?: string; platform?: string; browser?: string };
	  }
	| { t: "prompt"; text: string; images?: ImageContent[] }
	/** Host-initiated or manual GenUI repair diagnostic. Delivered as a hidden
	 *  developer-facing custom message (`display: false`) instead of a user bubble. */
	| {
			t: "ui-repair";
			text: string;
			auto?: boolean;
			signature?: string;
			targetKind?: "ui-block" | "widget";
			artifactKey?: string;
			toolCallId?: string;
			blockHash?: string;
			chainId?: string;
			attempt?: number;
	  }
	/** Session-level config from a writable peer (thinking ladder; design 二期 F2).
	 *  The host sanitizes via parseConfiguredThinkingLevel and mirrors the new
	 *  state back through the regular `state` broadcast — the UI never
	 *  assumes the change took effect until it sees the round-trip.
	 *
	 *  `model` is `provider/id` and is resolved against the session's OWN
	 *  available list: a peer names a model, it does not supply one. Either
	 *  field may be sent alone, because a client picker changes one at a time. */
	| { t: "config"; thinkingLevel?: string; model?: string }
	| { t: "ui-response"; reqId: number; value?: CollabUiResponseValue }
	| { t: "approval-response"; requestId: string; approved: boolean }
	| { t: "ask-response"; requestId: string; answer?: unknown }
	| { t: "abort" }
	| { t: "agent-cmd"; cmd: "chat" | "kill" | "revive"; agentId: string; text?: string }
	| { t: "fetch-transcript"; reqId: number; agentId: string; fromByte: number }
	/** Multi-session workspace: pick a session to stream live (null returns to the directory). */
	| { t: "workspace-select"; sessionId: string | null }
	/**
	 * Peer RPC: request a host-side capability (board / cron / workspace /
	 * fs). The host answers with a directed `rpc-result` carrying the same
	 * `reqId`. Mutating methods are rejected for read-only peers.
	 */
	| { t: "rpc-request"; reqId: number; method: string; params?: unknown };

/** EventBus channels mirrored to peers (task subagent traffic only). */
export type BusChannel = "task:subagent:progress" | "task:subagent:lifecycle";

export type HostFrame =
	| {
			t: "welcome";
			proto: number;
			header: SessionHeader;
			state: SessionState;
			agents: AgentSnapshot[];
			/** Baseline projection values (the session-projection seam). */
			projections?: SessionProjectionSnapshot;
			/**
			 * Total number of `SessionEntry` items the host will deliver in the
			 * `snapshot-chunk` frames that follow. Peers stay in the loading
			 * phase until they have accumulated all of them (or a chunk arrives
			 * with `final: true`).
			 */
			entryCount: number;
			/** True when this peer joined through a read-only (view) link. */
			readOnly?: boolean;
			/**
			 * Models the host can actually run, offered so a peer's picker lists
			 * real choices instead of a free-text field it cannot validate.
			 *
			 * Sent here rather than in every `state` broadcast: the catalogue
			 * changes when the host's profile does, not between turns. Absent on
			 * a host that predates this field, or one whose session cannot
			 * enumerate its models — a peer then offers no switcher.
			 */
			models?: Array<{ id: string; name: string; provider: string }>;
	  }
	/**
	 * Targeted snapshot fragment delivered after `welcome`. Hosts split the
	 * transcript into chunks bounded by byte size so a multi-MB session is not
	 * forced through one giant frame the relay may stall on. The last chunk
	 * carries `final: true`; peers finalize the replica on that frame.
	 */
	| { t: "snapshot-chunk"; entries: SessionEntry[]; final: boolean }
	| { t: "entry"; entry: SessionEntry }
	| { t: "event"; event: AgentEvent }
	| { t: "state"; state: SessionState }
	/** Host-computed projection changes (one frame per committed event that
	 *  changed at least one unit view). */
	| { t: "projection"; changes: SessionProjectionChange[] }
	/** Mirrored EventBus traffic (task subagent lifecycle/progress channels only). */
	| { t: "bus"; channel: BusChannel; data: unknown }
	| { t: "agents"; agents: AgentSnapshot[] }
	| { t: "ui-request"; request: CollabUiRequest }
	| { t: "ui-request-end"; reqId: number }
	| { t: "approval-request"; request: ToolApprovalRequest }
	| { t: "approval-request-end"; requestId: string }
	| { t: "ask-request"; request: CollabAskRequest }
	| { t: "ask-request-end"; requestId: string }
	/** Targeted reply to fetch-transcript; `text` is decoded JSONL from `fromByte`, `newSize` the next offset base. */
	| { t: "transcript"; reqId: number; text: string; newSize: number; error?: string }
	/** Targeted reply to rpc-request; `ok:false` carries the failure reason. */
	| { t: "rpc-result"; reqId: number; ok: boolean; data?: unknown; error?: string }
	/** Multi-session workspace: full directory (after hello in workspace mode). */
	| { t: "workspace"; sessions: WorkspaceSessionInfo[] }
	/** One card changed (working flipped, message count grew, …). */
	| { t: "workspace-session"; session: WorkspaceSessionInfo }
	| { t: "bye"; reason: string }
	| { t: "error"; message: string }
	/** Live PTY output/state pushed to a peer that attached a host terminal. */
	| {
			t: "terminal-event";
			kind: "terminal-output" | "terminal-exit" | "terminal-state";
			seq: number;
			payload: Record<string, unknown>;
	  };

/**
 * Compact session card for the multi-session workspace view. Deliberately
 * excludes transcripts — the peer focuses a session to stream its detail,
 * keeping the directory cheap to sync.
 */
export interface WorkspaceSessionInfo {
	id: string;
	/** First user message, truncated; null when the session never sent. */
	title: string | null;
	cwd: string | null;
	messageCount: number;
	/** A live agent is currently streaming/running in this session. */
	working: boolean;
	paused: boolean;
	/** True when the host can stream this session live (active agent session). */
	live: boolean;
	/** Read-only peers may not focus+prompt sessions they don't own. */
	readOnly?: boolean;
	/** 通道：缺失 = `coding`（旧 host 不下发该字段）。 */
	kind?: SessionKind;
	/** 归属：缺失 = 客户端按 cwd 归到项目。 */
	owner?: SessionOwner;
	/**
	 * True when this card is a two-member direct (`dm`) room's session —
	 * the phone reads the DM timeline in its read-only direct-room form
	 * (`directRoom` in the transcript) off this flag; a plain group room
	 * leaves it absent.
	 */
	dm?: boolean;
	/**
	 * The owner's readable name — a bot's own name, or a room's.
	 *
	 * Sent because every client that renders a lane needs it and none of them
	 * can look it up: a phone has no `bot.list`, and a card is the only thing it
	 * receives. A rename then reaches those clients on the next push instead of
	 * leaving the row on a stale name. Absent for a project session, and for a
	 * bot whose identity has since been deleted.
	 */
	ownerName?: string;
	updatedAt: number;
}

export type WireFrame = PeerFrame | HostFrame;

// ═══════════════════════════════════════════════════════════════════════════
// RPC payloads (board / cron / workspace / fs over rpc-request)
//
// JSON shapes shared with the desktop GUI and the daemon stores. The daemon
// (boards.ts / crons.ts) and the GUI board define structurally identical
// local types; the wire package pins the serialized contract so host, peer
// and mock agree on one grammar.
// ═══════════════════════════════════════════════════════════════════════════

/** One widget instance on a board (8px-grid pixel layout, kimi-style). */
export interface BoardWidget {
	id: string;
	type: string;
	title: string;
	data: Record<string, unknown>;
	pos: { x: number; y: number; w: number; h: number };
}

/** One board canvas; `builtin` seed examples are protected from mutation. */
export interface BoardData {
	id: string;
	title: string;
	widgets: BoardWidget[];
	builtin?: boolean;
}

export type CronScheduleKind = "once" | "daily" | "weekly" | "monthly" | "cron";

export interface CronSchedule {
	kind: CronScheduleKind;
	/** HH:mm — daily / weekly / monthly */
	time?: string;
	/** HH:mm list — daily (openchamber parity: multiple fire times a day) */
	times?: string[];
	/** YYYY-MM-DD — once */
	date?: string;
	/** 0 (Sun) .. 6 (Sat) — weekly */
	weekdays?: number[];
	/** 1..31 — monthly */
	dayOfMonth?: number;
	/** cron expression (5 fields) — kind=cron */
	cron?: string;
	/** Idle-run window HH:mm–HH:mm; due runs outside defer to its start. */
	idleWindow?: { start: string; end: string };
	timezone?: string;
}

/** What a watch trigger watches (see ScheduleTrigger). `track` (command/
 *  tool/http) narrows a JSON result to items compared by the listed fields. */
export type WatchSpec =
	| { kind: "files"; paths: string[] }
	| { kind: "command"; command: string; cwd?: string; track?: string[] }
	| { kind: "tool"; toolName: string; args: Record<string, unknown>; track?: string[] }
	| { kind: "http"; url: string; track?: string[] };

/** One way a scheduled task can fire; a task carries at least one. */
export type ScheduleTrigger =
	| { kind: "schedule"; schedule: CronSchedule }
	| { kind: "watch"; watch: WatchSpec; everyMinutes: number; suppressNote?: boolean };

export type CronStatus = "idle" | "running" | "success" | "error";

export interface CronTask {
	id: string;
	name: string;
	enabled: boolean;
	triggers: ScheduleTrigger[];
	/** Epoch ms after which the task stops firing (ended state). */
	endsAt?: number;
	prompt: string;
	cwd: string;
	/** Task-level model id; unset → session default. */
	model?: string;
	/** Task-level thinking effort; unset → session default. */
	thinkingLevel?: "default" | "low" | "medium" | "high";
	state: {
		createdAt: number;
		lastRunAt?: number;
		lastStatus?: CronStatus;
		lastError?: string;
		lastSessionId?: string;
		nextRunAt?: number;
	};
}

/** One scheduled-task run (persisted, bounded history). */
export interface CronRun {
	id: string;
	taskId: string;
	startedAt: number;
	finishedAt?: number;
	status: CronStatus;
	error?: string;
	sessionId?: string;
}

/** One entry in a workspace tree (paths relative to `rootPath`, `/`-separated). */
export interface WorkspaceEntry {
	name: string;
	path: string;
	isDir: boolean;
	size: number;
	mtime: number;
	depth: number;
}

/**
 * Persisted project registry entry (`workspace.*` RPCs, `<config>/projects.json`).
 *
 * `managed` entries are created explicitly by the user; `implicit` entries are
 * backfilled from a session cwd so the GUI can list history projects that were
 * never registered. `additionalDirs` are the secondary workspace roots beyond
 * `root` (the primary directory).
 */
/**
 * Per-host setup stored on a logical `WorkspaceProject` (`projects.json`).
 * Lets one project map to distinct directories and default engine/model choices
 * across local, WSL, SSH, and Docker hosts (Phase 2).
 */
export interface WorkspaceHostSetup {
	hostId: string;
	path: string;
	defaultEngine?: string;
	defaultModel?: string;
	updatedAt: number;
}

export interface WorkspaceProject {
	id: string;
	root: string;
	name: string;
	kind: "managed" | "implicit";
	additionalDirs: string[];
	createdAt: number;
	lastOpenedAt: number;
	/** Per-host locations and optional runtime/model defaults (persisted). */
	hostSetups?: WorkspaceHostSetup[];
	/** Origin remote slug (`owner/repo`) derived daemon-side at list time;
	 *  null when the root has no parseable origin. Not persisted. */
	gitRemote?: string | null;
}

/** A caller-supplied directory that was already part of a workspace. */
export interface WorkspaceDuplicateDirectory {
	/** The path exactly as the caller supplied it. */
	path: string;
	/** The normalized directory already present. */
	directory: string;
}

/** One directory in a session workspace, primary first. */
export interface SessionDirectoryInfo {
	path: string;
	primary: boolean;
	/** False when the directory no longer exists on disk. */
	exists: boolean;
}

/**
 * Wire protocol version carried in `hello`; the host rejects mismatches.
 *
 * - `1` (legacy): `welcome` carried the full `entries` array inline.
 * - `2`: `welcome` carries only metadata (header/state/agents/entryCount);
 *   transcript entries follow in `snapshot-chunk` frames, so multi-MB
 *   sessions are not gated on a single welcome frame fitting under the
 *   peer's first-welcome timeout.
 * - `3`: host asks peers through `ui-request`/`ui-request-end` host frames
 *   answered by the `ui-response` peer frame. Peers that predate the
 *   grammar would silently drop `ui-request` (asks hang forever on the
 *   host), so they must be rejected at hello.
 * - `4`: daemon ask cards travel as `ask-request`/`ask-request-end` and are
 *   answered with `ask-response`. A v3 peer would drop those frames and
 *   leave the host waiting, so hello rejects the older protocol.
 */
export const COLLAB_PROTO = 4;

/** Parameter key used for intent tracing (e.g. prompt explanation/reasoning) */
export const INTENT_FIELD = "i";

// ═══════════════════════════════════════════════════════════════════════════
// Envelope & link constants
// ═══════════════════════════════════════════════════════════════════════════

/** Plaintext envelope prefix: `[4B uint32 BE peerId][sealed payload]`. */
export const ENVELOPE_HEADER_LENGTH = 4;

export const ROOM_ID_BYTES = 16;

/**
 * AES-256-GCM share key; the seal key for every collab frame. Named for what it
 * protects — one share — not for the relay room that happens to carry it: the
 * room is a transport unit, and a key handed to several devices is still one
 * share's secret. `ROOM_KEY_BYTES` keeps its name because the wire, the parser
 * and stored links already spell it that way.
 */
export const ROOM_KEY_BYTES = 32;

/**
 * Random write token appended to the share key in full links
 * (`base64url(key ∥ token)`); view links carry the bare key. Possession
 * proves prompt/abort/agent-cmd capability to the host.
 */
export const WRITE_TOKEN_BYTES = 16;

/**
 * Relay origin a collab link resolves against when it carries no origin of its
 * own. EMPTY on purpose: this repository does not operate a relay, so nothing
 * here can promise that a share reaches the internet. A user configures
 * `collab.relayUrl` (a self-hosted relay, a LAN address, or a tunnel origin)
 * and the value flows through as an ordinary string.
 *
 * It used to name a third-party relay inherited from the upstream project.
 * That made an unconfigured `/collab` silently send a session's sealed traffic
 * to a service this project neither runs nor has any agreement with.
 */
export const DEFAULT_RELAY_URL = "";

/**
 * Share viewer/upload base for `/share` links (`<base>/<id>#<key>`). Empty for
 * the same reason as {@link DEFAULT_RELAY_URL}: uploading a session export to
 * somebody else's server is not a default this project can make on the user's
 * behalf. `share.serverUrl` (or the gist store) provides one.
 */
export const DEFAULT_SHARE_URL = "";

export interface ParsedCollabLink {
	/** wss://host[:port]/r/<roomId> — no query, no fragment. */
	wsUrl: string;
	/**
	 * Every endpoint this room answers on, priority order, first === {@link wsUrl}:
	 * the same relay reached by LAN address, tunnel URL, or tailnet name.
	 * Absent when the link carries only its primary endpoint.
	 */
	wsUrls?: string[];
	roomId: string;
	key: Uint8Array;
	/** Write token from a full link; absent for read-only (view) links. */
	writeToken?: Uint8Array;
}

// ═══════════════════════════════════════════════════════════════════════════
// Relay control messages (TEXT JSON, unencrypted, no session data)
// ═══════════════════════════════════════════════════════════════════════════

/** Relay → host control message. */
export type RelayControlToHost = {
	t: "peer-joined" | "peer-left";
	peer: number /** Set on peer-joined when the peer joined in plaintext (no E2E) mode. */;
	plaintext?: boolean;
};
/** Relay → peer control message. */
export type RelayControlToPeer = { t: "room-closed" };
export type RelayControlMessage = RelayControlToHost | RelayControlToPeer;

export * from "./agent-lineage";
export * from "./bot-activity";
export * from "./credential-requests";
export * from "./helpers";
/** 插件声明式配置契约(§4 管理页 schema 驱动表单,daemon/GUI 共用)。 */
export * from "./plugin-config";
/** 反应 emoji 结构校验(daemon store / react 工具 / transcript 共用单源,#W373)。 */
export * from "./reactions";
/** Agent 密钥 wire 契约(daemon ↔ GUI,值永不回传)。 */
export * from "./secret";
/** 可见窗口性能折叠(`session.contextUsage.windowStats`,daemon 与 renderer 共用)。 */
export * from "./window-stats";

export type VoiceGateState = "accept" | "uncertain" | "reject";

export interface VoiceSpeakerStatusResponse {
	hasProfile: boolean;
	model: string | null;
	sampleCount: number;
	acceptThreshold: number | null;
	rejectThreshold: number | null;
}

export interface VoiceFrontendProcessResponse {
	audio: number[];
	state: VoiceGateState;
	score: number | null;
	enhanced: boolean;
	segmentId: number;
}

export interface VoiceFrontendStreamResult {
	segmentId: number;
	text: string;
	state: VoiceGateState;
	score: number | null;
	enhanced: boolean;
}

export type VoiceFrontendStreamEvent =
	| { type: "voice.frontendPartial"; sessionId: string; segmentId: number; text: string; state: VoiceGateState }
	| { type: "voice.frontendSegment"; sessionId: string; segmentId: number; text: string; state: VoiceGateState };

export function isVoiceFrontendStreamEvent(value: unknown): value is VoiceFrontendStreamEvent {
	if (typeof value !== "object" || value === null) return false;
	const event = value as Record<string, unknown>;
	return (
		(event.type === "voice.frontendPartial" || event.type === "voice.frontendSegment") &&
		typeof event.sessionId === "string" &&
		typeof event.segmentId === "number" &&
		typeof event.text === "string" &&
		(event.state === "accept" || event.state === "uncertain" || event.state === "reject")
	);
}

export * from "./bot-identity";
export * from "./external-api";
export * from "./foreign-sources";
export * from "./plugin-inventory";
export * from "./project-config";
export * from "./voice-call";
