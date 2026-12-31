import { FoldRegion, useFloatingMenu, useScrollShadow } from "@musepi/client-ui-primitives/client";
import type { AssistantMessage, CustomMessageEntry, SessionEntry, ToolResultMessage } from "@musepi/pi-wire";
import { normalizeReactionEmoji, readForkBoundaryData } from "@musepi/pi-wire";
import { play } from "cuelume";
import { Check as CheckIconData, Copy as CopyIconData } from "lucide";
import {
	ArrowDown,
	GitFork,
	Globe,
	ImageDown,
	MessageSquareQuote,
	MoreHorizontal,
	Pencil,
	Plus,
	RefreshCw,
	Smartphone,
	Undo2,
	Volume2,
} from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { electronBridge } from "../../lib/electron-bridge";
import { cancelActiveSendFlights, hasPendingSendFlight, playSendFlight } from "../../lib/send-flight";

/** Tap the Taptic Engine when the desktop bridge is present (electronAPI
 *  is optional - plain browsers skip it silently). */
function hapticTap(): void {
	try {
		electronBridge()?.haptic?.();
	} catch {
		// bridge unavailable
	}
}

import {
	VOICE_CALL_EVENT_CUSTOM_TYPE,
	VOICE_CALL_SUMMARY_CUSTOM_TYPE,
	type VoiceCallEventDetails,
	type VoiceCallSummaryDetails,
} from "@musepi/pi-wire";
import {
	createContext,
	type CSSProperties,
	Fragment,
	memo,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { t } from "../../i18n/index.js";
import { useBackLayer } from "../../lib/back-stack";
import type { ActiveTool } from "../../lib/client";
import { fmtDuration } from "../../lib/format";
import { unmarkImageOrigin } from "../../lib/image-origin";
import { ircPresentation } from "../../lib/irc";
import { morphSurfaceBack, morphSurfaceFrom, sharedSurfaceTransitionAllowed } from "../../lib/view-transition";
import type { McpAppToolCardMeta } from "../../mcp-apps/tool-card-meta";
import { normalizeDisplayContexts } from "../../messages/display-context";
import type { ToolRenderHost } from "../../tool-render";
import type { PresentedFile } from "../../tool-render/presented.js";
import { BotExchangeGroupMarker } from "../../tool-render/tools/bot-marker";
import { ImageSideOpenContext } from "../image-actions-menu";
import { ImageLightbox } from "../image-lightbox";
import { computeArtifactRevisions, type WidgetRevisionInfo } from "./artifact-revisions";
import { BashCard } from "./bash-card";
import { BranchSummaryDivider } from "./branch-summary-divider";
import { CompactionCard } from "./compaction-card";
import { TurnErrorBody } from "./error-notice";
import { planErrorSurfaces } from "./error-surfaces";
import { finalArtifacts } from "./file-artifacts.js";
import type { FileCardItem } from "./FileCards";
import { ForkBoundaryCard } from "./fork-boundary-card";
import { type HeldScroll, holdRowPosition } from "./hold-scroll";
import { IrcCard, ircPairKeyOf } from "./irc-message";
import { livePhraseFor } from "./live-phrase";
import { omittedEntryIdsForRow } from "./omitted-payload.js";
import { type TranscriptPresentationPolicy, transcriptPresentationPolicy } from "./presentation-policy.js";
import { collectQuoteMarks } from "./quote-anchor";
import { QuoteHighlightLayer } from "./quote-highlight";
import { ReactionEmojiPanel } from "./ReactionEmojiPanel.js";
import { roundTimerKeyByRow } from "./render-units";
import { ReplyGuide } from "./ReplyGuide.js";
import {
	classifyFoldEntry,
	foldDefaultOpen,
	foldExemptHas,
	isFoldTurnRecovered,
	type LiveTrimUnit,
	planLiveActivityTrim,
	type RoundFold,
	type ToolRunSummary,
} from "./round-collapse";
import { classifyTranscriptRow, hasTextBlock } from "./row-kinds";
import {
	anchorActionAfterContentChange,
	initialFollowing,
	isAtBottom,
	reconcileFollowingForContentAnchor,
	resolveFollowingAfterScroll,
	shouldShowBackToBottom,
	timelineKeyboardScrollIntent,
	type TimelineScrollMetrics,
	timelineTouchScrollIntent,
	type TimelineUserScrollIntent,
	timelineWheelScrollIntent,
} from "./scroll-anchor";
import {
	captureViewportAnchor,
	readSessionScrollAnchor,
	rememberOutgoingSessionScrollAnchor,
	rememberSessionScrollAnchor,
	type SessionScrollAnchor,
} from "./session-scroll-memory";
import { pickStickyUserEntry, type StickyUserCandidate } from "./sticky-user-message";
import { formatSwipeQuoteSnippet, SwipeReplyRow } from "./SwipeReplyRow";
import { TailPresence } from "./TailPresence";
import { type ToolActivityPolicy, toolActivityPolicy, type ToolLane } from "./tool-activity-policy";
import { ToolCard } from "./ToolCard";
import {
	ActivityScrollViewport,
	AdvisorBlock,
	type AdvisorNote,
	AssistantBody,
	compatHostRenderer,
	hasVisibleAssistantBody,
	isBranchFormingEntry,
	lastUserMessageTs,
	MsgContent,
	msgText,
	quietSince,
	readLiveCustomMessage,
	RoundFoldHeader,
	showsTurnUsage,
	ThinkingGroup,
	type ThinkingGroupData,
	type ThinkingGroupItem,
	ToolRunLine,
	type TranscriptNodeInjection,
	transcriptNodeKind,
	TtsrBlock,
	type TurnModelUsageBreakdown,
	UserMsgContent,
} from "./transcript-content";
import { TRANSCRIPT_PREFS_CHANGED_EVENT } from "./transcript-prefs.js";
import {
	resolveTranscriptWindow,
	tailWindowStart,
	TRANSCRIPT_FIRST_FRAME_ROWS,
	TRANSCRIPT_WINDOW_AHEAD_VIEWPORTS,
	TRANSCRIPT_WINDOW_MIN_AHEAD_PX,
	TRANSCRIPT_WINDOW_SIZE,
	type TranscriptWindowBounds,
	windowAfterPrepend,
	windowAround,
	windowEarlier,
	windowLater,
} from "./transcript-window";
import { createTurnDeriveCache, deriveTurns, sessionDeriveCache } from "./turn-derive.js";
import { collectTurnFiles, type TurnFileChange } from "./turn-files.js";
import { collectTurnPresented, mergePresentedFiles, presentedEntryFiles } from "./turn-presented.js";
import { collectTurnSources, type TurnSources } from "./turn-sources.js";
import { buildTurnTrace, type TurnTrace, type TurnTraceTarget } from "./turn-trace";
import { VoiceCallEventDivider, VoiceCallSummaryCard } from "./VoiceCallCard";

export {
	isBranchFormingEntry,
	type MusePiCompatHost,
	msgText,
	type TranscriptNodeInjection,
	transcriptNodeKind,
} from "./transcript-content";

import "./transcript.css";

// M2 entry-level virtualization (0.5.0 P0①,
// docs/review/0.5.0-transcript-virtualization.md): the transcript
// renders ONLY the rows intersecting the scroller viewport (+overscan)
// through @tanstack/react-virtual, with top/bottom spacers sized from the
// virtualizer's running total, so the scrollbar reflects the FULL loaded
// history and TurnRail jumps mount the target directly (scrollToIndex)
// instead of growing a render window to it. This replaces M1.11's
// grow-only tail window (mem-bench: full-list derive ~200ms/frame at 42k
// entries; the window also only ever grew, so one trip to the top mounted
// all loaded history forever). The per-frame derive cost is bounded by
// turn-derive.ts' incremental per-round cache — completed rounds are never
// re-classified while streaming.

/**
 * The virtual row key of one entry.
 *
 * A user message keys by the request that produced it, not by the entry id the
 * daemon later assigns. The send path inserts an optimistic row whose id is
 * local (`user:optimistic-N`); the authoritative row that takes its place is a
 * different entry with a different id. Keyed by identity, both are the SAME
 * row: React keeps its node and the virtualizer keeps its measurement, so
 * scroll anchoring does not wobble when the ack lands.
 */
export function entryViewKey(entry: SessionEntry, index: number): string {
	// The identity is written by the daemon and re-serialized from its schema
	// (`requestIdentity` is not on the wire type yet), so it is read as a
	// widened field: a snapshot round-trip must not be what drops the key.
	if (entry.type === "message" && entry.message.role === "user") {
		const identity = (entry.message as { requestIdentity?: unknown }).requestIdentity;
		if (typeof identity === "string" && identity !== "") return identity;
	}
	return entry.id ?? `pos:${index}`;
}

/** Top inset for a jump landing: the row must not sit flush against the
 *  scroller's edge (floating status cards / masks live there). */
const JUMP_TOP_INSET = 12;

/** Prepend window during which the virtualizer's measure compensation stays
 *  off — the caller's key-based anchor restore (double rAF after commit)
 *  lands well inside it, and a settle margin covers a slow frame. */
const PREPEND_ADJUST_SUPPRESS_MS = 150;

/** One fold/run track transition. Compensation stays off for this window so
 *  the virtualizer cannot write scrollTop against the animating track every
 *  frame; the settle measure runs just after it. */
const FOLD_TRANSITION_MS = 260;
/** Scroll the entry row carrying `title=<timestamp>` into view and flash it
 *  (jump feedback for the request path and the post-expansion path; the
 *  caller releases bottom-follow before invoking).
 *
 *  Scrolls ONLY the transcript's own scroller: `scrollIntoView` walks every
 *  scrollable ancestor, so a jump used to push the whole shell up and leave the
 *  target half-hidden under the top chrome (user: 轨迹跳转后界面上移被遮挡). */
function jumpFlashRow(root: HTMLElement | null, entryId: string): void {
	const el = root?.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(entryId)}"]`);
	if (!el) return;
	const scroller = root?.closest<HTMLElement>(".gui-transcript") ?? null;
	if (scroller) {
		const offset =
			el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - JUMP_TOP_INSET;
		scroller.scrollTo({ top: Math.max(0, offset), behavior: "smooth" });
	} else {
		el.scrollIntoView({ block: "start", behavior: "smooth" });
	}
	el.classList.remove("tr-flash-highlight");
	// rAF so the class re-add restarts the animation on consecutive jumps.
	requestAnimationFrame(() => {
		el.classList.add("tr-flash-highlight");
		window.setTimeout(() => el.classList.remove("tr-flash-highlight"), 1300);
	});
}

export interface TranscriptAnchor {
	/** Key of the first visible row at capture time — see `entryViewKey`:
	 *  user rows key by request identity, others by entry id. */
	key: string;
	/** The row's distance below the viewport top, px (negative = scrolled
	 *  partially past it). Restored verbatim after the prepend. */
	offset: number;
}

export interface TranscriptAnchorCtl {
	capture(): TranscriptAnchor | null;
	restore(anchor: TranscriptAnchor): void;
}

export interface TranscriptProps {
	entries: readonly SessionEntry[];
	/** Branch-tree source, when it differs from `entries`. The GUI renders the
	 *  ACTIVE PATH only (off-path siblings and the tail beyond the branch leaf
	 *  leave the transcript but stay on the tree), while the layer-1 branch bar
	 *  must still list those off-path siblings — deriving its children from the
	 *  rendered rows left the expanded switcher empty: the bar showed
	 *  "4 branches" (the count comes from the caller's full map) and opened to
	 *  nothing. Defaults to `entries` for callers that render everything. */
	branchEntries?: readonly SessionEntry[];
	/** Topology revision of the session entries. Content upserts during a
	 *  token stream leave this unchanged, so O(n) topology maps keyed on it
	 *  stay referentially stable and memoized rows skip the flush. Tool
	 *  result lookup still follows `entries`: a result body can land on a
	 *  content upsert without a structure change. */
	structureRev?: number;
	stream: AssistantMessage | null;
	streamDone: boolean;
	activeTools: ReadonlyMap<string, ActiveTool>;
	working: boolean;
	/** Frozen round durations by final assistant message timestamp (ms),
	 *  recorded at agent_end — each completed round's total stays visible
	 *  under its final message . */
	roundDurations?: ReadonlyMap<number, number>;
	/** Current session thinking level (SessionState.thinkingLevel — the
	 *  auto-classified or user-picked effort). Shown beside the per-round
	 *  work timer as `model · level` (auto-thinking transparency). */
	thinkingLevel?: string;
	/** Host-injected agent mark for the tail presence row. Omitted on surfaces
	 *  without one (mobile, the subagent panel); the row then drops the avatar
	 *  instead of reserving an empty column. */
	tailAvatar?: ReactNode;
	/** A room line's face, by bot id. Injected by the host for the same reason
	 *  `tailAvatar` is: the transcript has no avatar of its own, and a shared
	 *  timeline's lines are told apart by their speaker's face as much as by the
	 *  name above them. Omitted leaves the line name-only. */
	roomAvatar?(botId: string): ReactNode;
	/** A room line's name tint, by bot id + display name — the host's roster
	 *  color for that bot (its configured color, else the name-hash fallback).
	 *  Omitted leaves bot names in the muted speaker tone. */
	roomSpeakerTint?(botId: string, name: string): string | undefined;
	/** Optional collaboration count slot shown beside the tail timer. */
	tailBadge?: ReactNode;
	/** The expandable body under the tail presence: what this turn is running.
	 *  Omitted means the row is not a button. */
	tailDetail?: ReactNode;
	/** Pending approvals, so the presence line can say it is waiting on the
	 *  person. The transcript does not otherwise receive this; hosts that do
	 *  not pass it keep the tool/thinking states only. */
	approvals?: number;
	/** Session pause, same story as {@link approvals}. */
	paused?: boolean;
	/** Host-supplied: hand this round's trace to the host's own dialog. Omitted
	 *  hides the affordance, which is how mobile and the subagent panel stay
	 *  free of a shell they do not have. */
	/** Open the full trace for one turn (optionally with its live index target). */
	onOpenTrace?(trace: TurnTrace, target?: TurnTraceTarget): void;

	compact?: boolean; // dense variant for the agent drawer
	/** Sub-session drill-down capabilities forwarded to tool renderers. */
	host?: ToolRenderHost;
	/** Open the bot a `@mention` names. Supplied only where a roster exists (a
	 *  bot conversation or a room); elsewhere the mention stays an inert chip. */
	onOpenBot?(botName: string): void;
	/** Gutter replacement (avatars instead of 宿主/代理 labels). */
	userGutter?: ReactNode;
	agentGutter?: ReactNode;
	/** User messages render as plain text instead of markdown. */
	userPlain?: boolean;
	/** Empty-state replacement (mobile welcome hint): rendered in place of
	 *  the bare "no activity yet" line when the transcript has nothing. */
	emptySlot?: ReactNode;
	/** Long user messages clamp to two lines with an expand toggle. */
	collapseLongUserMessages?: boolean;
	/** Completed-round activity folds default EXPANDED — default false (collapsed).
	 *  User toggles per round still win either way. A grouping mode's RUNNING
	 *  round and a round whose collapse is deferred (`next-input`) open
	 *  regardless of this default (see `foldDefaultOpen`). */
	defaultRoundFoldExpanded?: boolean;
	/** 工具调用汇总 (Kimi parity, default ON): within a turn, stretches of ≥2
	 *  consecutive work rows summarize into ONE category-aggregated line
	 *  (`读取了 3 个文件 · 运行了 2 个命令`, round-collapse.buildToolRuns);
	 *  click re-expands the run. false renders every tool card 现状逐条. */
	toolCallSummary?: boolean;
	/** Pin the current turn's prompt to one line at the top while the turn
	 *  scrolls (`stickyUserHeader`). Default on. */
	stickyUserPrompt?: boolean;
	/** Hide the floating ReplyGuide heading outline pill (used inside compact
	 *  embedded drawers such as MaximizedSessionCapsule). */
	disableReplyGuide?: boolean;
	/** TUI display.smoothStreaming parity: false renders streamed text
	 *  without the character-level reveal (also applied via the
	 *  `gui-chat-no-smooth` html class in the desktop GUI). */
	smoothStreaming?: boolean;
	/** Codex 编辑预览 parity: open an image in the host's drawing board
	 *  (the transcript lightbox's edit button). Optional — hides the
	 *  button in hosts without a board. */
	onEditImage?(src: string): void;
	/** Optional host override for clicking a transcript image (e.g. desktop
	 *  opens it inside the right-side file tab). Return `true` to suppress
	 *  the fullscreen lightbox; omit or return `false` to keep it. */
	/** Open an image directly when clicking it (overrides the fullscreen lightbox). */
	onOpenImage?(image: { src: string; alt: string }, el?: HTMLElement | null): boolean | void;
	/** Open an image in the host's side panel from the image menu or lightbox. */
	onOpenImageInPanel?(image: { src: string; alt: string }): boolean | void;
	/** Session identity. A CHANGE re-locks the bottom and jumps to the latest
	 *  position: the transcript stays mounted across sessions, and the
	 *  following flag only ever loosens on user scrolling, so an opened
	 *  session used to inherit
	 *  the previous scroll offset and render at its very first rows. */
	sessionKey?: string;
	/** TUI display.hideToolActivity parity: suppress model-initiated tool
	 *  call cards and running tail tools from the transcript. A failed call is
	 *  never suppressed — see `toolActivityPolicy`. */
	hideToolActivity?: boolean;
	/** The bot lane's own answer to the same question. Unset hides the bot
	 *  lane's tool activity; the workbench lane is unaffected. */
	hideBotToolActivity?: boolean;
	/** Which lane this transcript belongs to (default `workbench`). The host
	 *  knows the session's kind; the transcript does not. */
	lane?: ToolLane;
	/** Bot-chat treatment: rows answer like messages — emoji reactions beside
	 *  the bubble, quote-reply primary, secondary actions under a "more"
	 *  menu, no branch/edit/retry/resend surgery, and a permanently visible
	 *  timestamp. The host owns the lane fact (ChatView derives it from the
	 *  session's agentRole lane, so every shell — desktop, mobile, harmony
	 *  web bundle — gets the same reading); the workbench keeps the full
	 *  flat action bar. */
	botChat?: boolean;
	/** A two-person DM room (#W226): botChat rows keep quote/more, but the
	 *  emoji reaction bar does not render here (reactions belong to the
	 *  1v1 bot lane). Host derives it from the room's direct flag. */
	directRoom?: boolean;
	/** Server-side reactions by entry id (W372 session.reactions projection).
	 *  When present (even empty), rows render from it and toggles go through
	 *  onToggleReaction; absent keeps the legacy device-local picks. */
	serverReactions?: ReadonlyMap<string, ReactionEntryView[]>;
	/** Toggle the person's reaction server-side (host owns the RPC). */
	onToggleReaction?(sessionId: string, entryId: string, emoji: string): void;
	/** How messages are drawn: `bubble` (rounded surfaces) or `flat` (edge to
	 *  edge in the column). Defaults to the workbench's flat reading. */
	messageLayout?: "bubble" | "flat";
	/** Column share a bubble (or flat text) may take, in percent. */
	messageWidth?: number;
	/** Whether a settled thought row is drawn. Unset keeps it visible. */
	showThinking?: boolean;
	/** How many recent rows a RUNNING turn keeps visible; earlier ones fold
	 *  into a "+N more" line. 0 (default) = unlimited — watching the agent work
	 *  is the transcript. */
	liveActivityRows?: number;
	/** TUI display.showTokenUsage parity: show the per-turn token usage row
	 *  under settled assistant messages. */
	showTokenUsage?: boolean;
	/** TUI display.collapseCompacted parity: fold pre-compaction history
	 *  behind the first compaction divider. */
	collapseCompacted?: boolean;
	/** TUI display.taskCardStyle parity: "classic" swaps the swarm member
	 *  grid card for the plain tool-call card. */
	taskCardStyle?: "swarm" | "classic";
	/** TUI colorBlindMode parity: diff additions render blue instead of
	 *  green (root gets `data-colorblind`). */
	colorBlind?: boolean;
	/** Quote-a-message into the composer (引用回复). */
	onQuote?(text: string, messageId?: string): void;
	onJumpToMessage?(messageId: string): void;
	/** Edit: truncate to this message and restore its text (edit-and-reconverse). */
	onEdit?(messageId: string, text: string): void;
	/** Retry: truncate the session to before the USER message that produced
	 *  this assistant reply, then re-send it (TUI /retry parity — the old
	 *  reply goes into the revert backup and is restorable). */
	onRetry?(messageId: string, text: string): void;
	/** Revert (撤回): truncate the session to before this user message. */
	onRevert?(messageId: string, text: string): void;
	/** Fork (分叉): copy the session truncated at this message into a NEW
	 *  session (non-destructive — the original is untouched). user messages
	 *  re-answer via backfilled `text`; assistant/toolResult nodes pass
	 *  `includeTarget: true` to keep the node and continue from it. */
	onFork?(messageId: string, text: string | undefined, includeTarget?: boolean): void;
	/** Open the full summary for a compaction entry in the host UI. */
	onOpenCompaction?(entry: Extract<SessionEntry, { type: "compaction" }>): void;
	/** The compaction entry whose summary panel is currently open and focused.
	 *  The card renders as pressed and clicking again closes the panel. */
	openCompactionEntryId?: string | null;
	/** Close the compaction summary panel (the card's second click). */
	onCloseCompaction?(): void;
	/** Lazy history backfill: fires when the tail window
	 *  is fully expanded AND the user keeps scrolling up — the caller pages
	 *  the next older chunk from session.history and prepends it. */
	onLoadOlder?(): void;
	/** True while the caller is paging the next older chunk — the top
	 *  spacer shows a shimmer so the wait reads as loading, not emptiness. */
	loadingOlder?: boolean;
	/** Older history became unreachable (the daemon refused a stale cursor, or a
	 *  page advanced nothing). Terminal: no further page can succeed, so the
	 *  caller's paging affordances disappear. Without an explicit end state the
	 *  user just finds the load-more control gone and no explanation. */
	historyBlocked?: boolean;
	/** Prepend anchoring (key-based): the caller captures the first visible
	 *  row before paging older history via session.history and restores it
	 *  after the prepend commits. Immune to scrollHeight drift from tail
	 *  streaming and estimate corrections — the old scrollHeight-delta
	 *  compensation jumped blindly into unmeasured space (multi-thousand-px
	 *  yanks) and triggered measurement-correction cascades. */
	anchorCtlRef?: { current: TranscriptAnchorCtl | null };
	/** Jump request (message tree / trajectory tree / canvas jumps): when
	 *  `nonce` advances, expand the tail window (and the compaction fold)
	 *  until the target row mounts, then scroll it into view with the
	 *  flash highlight. Long sessions previously scrolled to the top
	 *  spacer instead — the target stayed unmounted (user: 轨迹跳转不能
	 *  合理处理). */
	jumpRequest?: { entryId: string; nonce: number } | null;
	/** Composer inset channel supplied by the floating desktop host. Web callers
	 * omit it and keep the CSS-only back-to-bottom offset. */
	registerComposerInsetReader?(reader: HTMLElement | null): (() => void) | undefined;
	/** Read an assistant reply aloud (TTS). */
	onSpeak?(text: string, messageId?: string): void;
	/** 当前朗读中的消息 id(播放状态行级指示;null = 无朗读)。 */
	speakingId?: string | null;
	/** 停止朗读(点击播放中的行按钮触发)。 */
	onStopSpeak?(): void;
	/** Save an assistant reply as an image to the clipboard. */
	onSaveImage?(text: string): void;
	/** Branch topology (session-tree nav, layer-1): children counts per
	 *  entry id (from buildMessageTree) + the active path id set. When
	 *  provided, messages with MULTIPLE children render a branch bar
	 *  ("此节点有 N 个分支") that expands sibling switches; entries OFF the
	 *  active path collapse into it. Absent/undefined = plain linear
	 *  rendering (web shell, no branches) — zero behavior change. */
	branchInfo?: {
		childCount: ReadonlyMap<string, number>;
		activePathIds: ReadonlySet<string>;
		onSwitchBranch?(leafEntryId: string): void;
	};
	/** Parent session provenance (for legacy fork fallback notice and parent navigation inside fork cards). */
	parentSession?: { id: string; label: string | null; isFork?: boolean } | null;
	/** Navigate back to the source session when a fork card's parent link is clicked. */
	onOpenParentSession?(id: string): void;
	/** conversation.chat.node seat 注入:
	 *  host 提供按条目派发的渲染器,按 `transcriptNodeKind(entry)` 分发,
	 *  可用 `children`(内建渲染)增强/追加;缺省 -> 仅内建渲染(inert)。
	 *  调用方 MUST memoize(身份参与 EntryRow memo 比较)。 */
	renderTranscriptNode?: (node: TranscriptNodeInjection) => ReactNode;
	/** Optional host renderer for hoisted MCP App (`ui://`) tool results. */
	renderMcpApp?: (meta: McpAppToolCardMeta) => ReactNode;
}

const CLOCK_LOCAL_FMT =
	typeof Intl !== "undefined" ? new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }) : null;
const CLOCK_24H_FMT =
	typeof Intl !== "undefined"
		? new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
		: null;

/** Clock stamp for a branch-switch row. Sibling attempts of one prompt share
 *  a label ("谢谢" ×4), so the switcher needs a second axis to tell them
 *  apart — the entry's own local time does exactly that. */
function branchClock(ts: unknown): string | undefined {
	if (typeof ts !== "string" || ts.length === 0) return undefined;
	const d = new Date(ts);
	if (Number.isNaN(d.getTime())) return undefined;
	return CLOCK_LOCAL_FMT
		? CLOCK_LOCAL_FMT.format(d)
		: d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** Layer-1 branch bar: rendered under a message that has MULTIPLE
 *  children in the entry tree. Collapsed: a thin divider line with the
 *  branch count; expanded (click): sibling switch buttons. The active
 *  child is highlighted. Zero branches → never rendered. */
export function BranchBar({
	count,
	childrenLabels,
	activeChildId,
	onPick,
}: {
	count: number;
	childrenLabels: Array<{ id: string; label: string; time?: string }>;
	activeChildId?: string | null;
	onPick(childId: string): void;
}): ReactNode {
	const [open, setOpen] = useState(false);
	return (
		<div className="tr-branch">
			<button type="button" className="tr-branch-bar" onClick={() => setOpen(v => !v)} aria-expanded={open}>
				<span className="tr-branch-line" aria-hidden />
				<span className="tr-branch-count">
					{t("transcript.nodeHasBranchesWithCount", { count: String(count) })}
				</span>
				<span className="tr-branch-line" aria-hidden />
			</button>
			{/* Kept mounted while closed so BOTH directions animate (the list is
			 *  max-height driven in CSS); `inert` keeps the hidden rows out of
			 *  the tab order. */}
			<div
				className={`tr-branch-list${open ? " tr-branch-list--open" : ""}`}
				role="listbox"
				aria-label={t("transcript.switchBranch")}
				aria-hidden={!open}
				inert={!open}
			>
				{childrenLabels.map(c => (
					<button
						key={c.id}
						type="button"
						role="option"
						aria-selected={c.id === activeChildId}
						className={`tr-branch-item${c.id === activeChildId ? " tr-branch-item--active" : ""}`}
						onClick={() => {
							setOpen(false);
							onPick(c.id);
						}}
					>
						<GitFork size={11} />
						<span className="tr-branch-item-text">{c.label || "…"}</span>
						{c.time && <span className="tr-branch-item-time">{c.time}</span>}
						{c.id === activeChildId && <span className="tr-branch-active-dot" aria-hidden />}
					</button>
				))}
			</div>
		</div>
	);
}

/** Text the user highlighted inside this row, when the selection is
 *  non-empty and belongs to the row. The per-row quote action quotes that
 *  passage; with no selection it falls back to the whole message. */
function selectionTextWithin(root: HTMLElement | null): string | null {
	if (!root || typeof window === "undefined") return null;
	const selection = window.getSelection();
	if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
	const range = selection.getRangeAt(0);
	if (!root.contains(range.commonAncestorContainer)) return null;
	const text = selection.toString().trim();
	return text.length > 0 ? text : null;
}

/** Emoji reactions for bot-chat rows. There is no reaction channel on the
 *  wire yet (no RPC stores or syncs them), so picks are device-local state —
 *  honest within this shell, and the day a sync contract lands only the
 *  storage behind these helpers changes. These two helpers are the ONLY
 *  read/write surface: callers pass a canonical key and never touch storage.
 *
 *  Canonical keys anchor to the immutable owning-part session id plus the
 *  durable entry id (`${sessionId}:${entryId}` — the dsbot reaction-key
 *  ownership rule), so a reaction survives part rollovers and reloads: with
 *  a bare entry id the same entry under a later part would miss its pick.
 *  Legacy v1 picks were keyed by bare entry id with a single emoji; reads
 *  fold a structurally valid legacy pick in (its session is unknowable, so
 *  the bare suffix is the only join), the next write migrates it to the
 *  canonical key and drops the legacy entry. */
export const BOT_REACTION_EMOJI = ["👍", "👎", "❤️", "😂", "😮", "😢", "🙏"] as const;

/** One server-side reaction entry (bot.reactions projection, W372): the
 *  person's own pick (`by: "user"`) highlights as mine; bot picks show as
 *  their bot's quiet feedback. */
export interface ReactionEntryView {
	emoji: string;
	by: string;
	name?: string;
}

/** Who left one reaction, kept per emoji so hover/focus can say who reacted. */
export interface ReactionReactorView {
	by: string;
	name?: string;
}

/** One rendered reaction pill: the emoji, its total count, whether the person
 *  reacted, and every reactor behind the count (W464). Legacy device-local
 *  picks carry only the person. */
export interface ReactionChipView {
	emoji: string;
	count: number;
	mine: boolean;
	reactors: ReactionReactorView[];
}

/** Group per-reactor entries into the per-emoji chips the dock draws. User
 *  entries lead the reactor list, bots keep projection order; quick-pick
 *  emojis sort first (unknown emojis keep their discovery order). */
export function aggregateReactionChips(entries: readonly ReactionEntryView[]): ReactionChipView[] {
	const byEmoji = new Map<string, ReactionChipView>();
	for (const entry of entries) {
		const chip = byEmoji.get(entry.emoji) ?? { emoji: entry.emoji, count: 0, mine: false, reactors: [] };
		chip.count += 1;
		if (entry.by === "user") chip.mine = true;
		chip.reactors.push(entry.name ? { by: entry.by, name: entry.name } : { by: entry.by });
		byEmoji.set(entry.emoji, chip);
	}
	const rank = (emoji: string): number => {
		const index = (BOT_REACTION_EMOJI as readonly string[]).indexOf(emoji);
		return index < 0 ? BOT_REACTION_EMOJI.length : index;
	};
	return [...byEmoji.values()]
		.sort((a, b) => rank(a.emoji) - rank(b.emoji))
		.map(chip => ({
			...chip,
			reactors: [...chip.reactors].sort((a, b) => Number(b.by === "user") - Number(a.by === "user")),
		}));
}

/** Display name of one reactor: the person always reads as the localized
 *  "you", never their stored `user` id; a bot uses its display name and
 *  falls back to its id when the projection carries no name. */
export function reactionReactorName(reactor: ReactionReactorView): string {
	if (reactor.by === "user") return t("settings.botReactYou");
	const name = reactor.name?.trim();
	return name || reactor.by;
}

/** Hover/focus explanation for one chip: "你、小研 用 ❤️ 回应了" / "You, Xiaoyan
 *  reacted with ❤️". Repeated labels collapse so a duplicate projection never
 *  repeats a name. */
export function reactionChipSummary(chip: ReactionChipView): string {
	const seen = new Set<string>();
	const names: string[] = [];
	for (const reactor of chip.reactors) {
		const label = reactionReactorName(reactor);
		if (!label || seen.has(label)) continue;
		seen.add(label);
		names.push(label);
	}
	return t("settings.botReactedWith", {
		names: names.join(t("settings.botReactListSeparator")),
		emoji: chip.emoji,
	});
}

/** Shared empty projection so a server-mode entry with no reactions still
 *  enters the RPC toggle path instead of the legacy device-local store. */
const EMPTY_SERVER_REACTIONS: ReactionEntryView[] = [];
const BOT_REACTIONS_V2_KEY = "musepi.botReactions.v2";
const BOT_REACTIONS_V1_KEY = "musepi.botReactions.v1";

/** Storage keys the reaction sync listens on (exported for the row hook). */
export const BOT_REACTION_STORAGE_KEYS = [BOT_REACTIONS_V2_KEY, BOT_REACTIONS_V1_KEY] as const;

interface ReactionStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem?(key: string): void;
}

function botReactionStorage(): ReactionStorage | null {
	try {
		return typeof localStorage === "undefined" ? null : localStorage;
	} catch {
		return null;
	}
}

/** The canonical reaction key for an entry: owning session first, entry id
 *  alone only when the owning session is unknown. */
export function botReactionKey(sessionId: string | null | undefined, entryId: string): string {
	const owner = sessionId?.trim();
	return owner ? `${owner}:${entryId}` : entryId;
}

/** Structural gate (#W373): any single emoji grapheme is a valid reaction;
 *  the six quick picks above are a shortcut row, not the gate. Canonical
 *  form comes from the shared wire normalizer (skin-tone/VS16 folding). */
function canonicalReaction(emoji: unknown): string | null {
	return normalizeReactionEmoji(emoji);
}

function loadReactionMap(storage: ReactionStorage | null): Record<string, string[]> {
	if (!storage) return {};
	try {
		const parsed: unknown = JSON.parse(storage.getItem(BOT_REACTIONS_V2_KEY) ?? "{}");
		if (typeof parsed !== "object" || parsed === null) return {};
		const out: Record<string, string[]> = {};
		for (const [key, list] of Object.entries(parsed as Record<string, unknown>)) {
			if (Array.isArray(list)) {
				const picked = [...new Set(list.map(canonicalReaction).filter((e): e is string => e !== null))];
				if (picked.length > 0) out[key] = picked;
			}
		}
		return out;
	} catch {
		return {};
	}
}

function loadLegacyReactions(storage: ReactionStorage | null): Record<string, string> {
	if (!storage) return {};
	try {
		const parsed: unknown = JSON.parse(storage.getItem(BOT_REACTIONS_V1_KEY) ?? "{}");
		if (typeof parsed !== "object" || parsed === null) return {};
		const out: Record<string, string> = {};
		for (const [entryId, emoji] of Object.entries(parsed as Record<string, unknown>)) {
			if (typeof emoji === "string") out[entryId] = emoji;
		}
		return out;
	} catch {
		return {};
	}
}

/** The bare entry id a canonical key's legacy pick would have used, if any. */
function legacyEntryIdFor(key: string): string | null {
	const colon = key.lastIndexOf(":");
	return colon > 0 && colon < key.length - 1 ? key.slice(colon + 1) : null;
}

/** The reactions stored for one canonical key (empty when none). A legacy
 *  v1 pick for the same entry folds in until a write migrates it. */
export function botReactionFor(key: string, storage: ReactionStorage | null = botReactionStorage()): string[] {
	const own = loadReactionMap(storage)[key];
	if (own && own.length > 0) return own;
	const entryId = legacyEntryIdFor(key);
	if (entryId) {
		const legacy = canonicalReaction(loadLegacyReactions(storage)[entryId]);
		if (legacy) return [legacy];
	}
	return own ?? [];
}

/** Toggle one reaction on one entry (multi-select): picking an active emoji
 *  again removes only it. Returns the entry's reactions after the toggle.
 *  Anything that is not exactly one emoji grapheme is a no-op. The write
 *  also migrates any folded legacy pick into the canonical key and drops
 *  its v1 entry. */
export function toggleBotReaction(
	key: string,
	rawEmoji: string,
	storage: ReactionStorage | null = botReactionStorage(),
): string[] {
	const emoji = canonicalReaction(rawEmoji);
	if (!emoji) return botReactionFor(key, storage);
	const current = botReactionFor(key, storage);
	const next = current.includes(emoji) ? current.filter(e => e !== emoji) : [...current, emoji];
	const map = loadReactionMap(storage);
	if (next.length > 0) map[key] = next;
	else delete map[key];
	try {
		storage?.setItem(BOT_REACTIONS_V2_KEY, JSON.stringify(map));
	} catch {
		// storage unavailable (private mode) — the row still toggles in memory
	}
	const entryId = legacyEntryIdFor(key);
	if (entryId) {
		const legacy = loadLegacyReactions(storage);
		if (entryId in legacy) {
			delete legacy[entryId];
			try {
				storage?.setItem(BOT_REACTIONS_V1_KEY, JSON.stringify(legacy));
			} catch {
				// see above
			}
		}
	}
	return next;
}

/** A turn paints its orb on one anchor row. The rest of the turn still keeps
 *  the same rail, so every body in the turn shares one left edge instead of
 *  starting flush and jumping in when the orb scrolls past. Set per row by
 *  the entry renderer; explicit `rail` on a synthetic row wins. */
const RowRailContext = createContext(false);

/** Compact embedded transcripts (such as the read-only subagent drawer) omit
 *  swipe-to-reply unless an explicit `onQuote` callback is wired. */
const SwipeReplyDisabledContext = createContext(false);
const EMPTY_OMITTED_RESULT_IDS: ReadonlyMap<string, string> = new Map();

/**
 * Lazy payload restore trigger: mounted next to a row whose entry carries
 * an omission marker, fires the host restore once per mount (the host
 * dedupes per entry, and a restored entry no longer carries the marker,
 * so remounts don't refetch). Renders nothing.
 */
function OmittedPayloadRestorer({ entryId, restore }: { entryId: string; restore: (entryId: string) => void }): null {
	useEffect(() => {
		restore(entryId);
	}, [entryId, restore]);
	return null;
}

/** Bottom-of-message clock (24h HH:MM) for a row's ISO timestamp; the same
 *  string feeds the permanent bot-chat clock slot and the inline usage footer. */
function formatRowClock(title?: string): string | null {
	if (!title) return null;
	const date = new Date(title);
	if (Number.isNaN(date.getTime())) return null;
	return CLOCK_24H_FMT
		? CLOCK_24H_FMT.format(date)
		: date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

function Row({
	kind,
	id,
	className,
	gutter,
	rail,
	botClock = true,
	title,
	turnStart,
	children,
	onQuote,
	onJumpToMessage,
	onEdit,
	onRetry,
	onRevert,
	onFork,
	onSpeak,
	speaking,
	onStopSpeak,
	onSaveImage,
	quoteText,
	retryTarget,
	botChat = false,
	directRoom = false,
	messageActions = true,
	reactionKey,
	serverReactions,
	onToggleReaction,
	unread = false,
	replyGuide = false,
}: {
	kind: "user" | "assistant" | "custom" | "marker" | "bash";
	id?: string;
	/** Extra root classes (room-chain states, #W253). */
	className?: string;
	gutter: ReactNode;
	/** Keep the gutter's width even when this row shows nothing in it.
	 *  A turn paints its orb on ONE anchor row; without this the remaining
	 *  rows collapse the rail and the turn's text starts at two different
	 *  left edges. */
	rail?: boolean;
	/** Bot-chat permanent clock slot. False when the usage footer line already
	 *  carries this row's clock inline (W525) — never two clocks for one row. */
	botClock?: boolean;
	title?: string;
	/** 该行是会话轮次的起始行(user 提示或 display:true 的顾问笔记——
	 *  与 isTurnStart 同口径)。导航条 scroll-spy 靠它把顾问轮纳入
	 *  当前轮高亮(顾问行是 tr-row--custom,不进 .tr-row--user 查询)。 */
	turnStart?: boolean;
	children: ReactNode;
	onQuote?(text: string, messageId?: string): void;
	onJumpToMessage?(messageId: string): void;
	/** Edit: truncate to this message and restore its text (edit-and-reconverse). */
	onEdit?(messageId: string, text: string): void;
	onRetry?(messageId: string, text: string): void;
	/** Revert (撤回): truncate the session to before this user message. */
	onRevert?(messageId: string, text: string): void;
	/** Fork (分叉): copy the session truncated at this message into a NEW
	 *  session (non-destructive — the original is untouched). user messages
	 *  re-answer via backfilled `text`; assistant/toolResult nodes pass
	 *  `includeTarget: true` to keep the node and continue from it. */
	onFork?(messageId: string, text: string | undefined, includeTarget?: boolean): void;
	onSpeak?(text: string, messageId?: string): void;
	/** 该行朗读中(播放状态指示)。 */
	speaking?: boolean;
	/** 停止朗读(播放中的行点击)。 */
	onStopSpeak?(): void;
	/** Visibility gate for the retry action: the row is an assistant reply
	 *  produced by a user message. The retry itself regenerates THIS row —
	 *  the handler receives the row's own `id` (not the user message's) and
	 *  re-runs the agent in place without re-sending user text. */
	retryTarget?: { id: string; text: string } | null;
	/** Bot-chat row (see TranscriptProps.botChat): reactions beside the
	 *  bubble, quote primary, secondary actions in a "more" menu, and no
	 *  fork/edit/retry/revert. */
	botChat?: boolean;
	/** DM room row (see TranscriptProps.directRoom): suppresses the
	 *  reaction bar only; quote/more stay. */
	directRoom?: boolean;
	/** True only for a real conversational message (a user prompt or an
	 *  assistant reply carrying answer text). Working rows — thinking-only or
	 *  tool-call-only assistant messages — pass false: the hover action row,
	 *  its reaction quick-picks and the reaction dock belong to what was SAID,
	 *  not to scratch work (W444). Synthetic fold/run rows pass no handlers,
	 *  so they draw no actions either. */
	messageActions?: boolean;
	/** Canonical reaction key (owning session + entry id); absent falls back
	 *  to the bare entry id. See {@link botReactionKey}. */
	reactionKey?: string;
	/** Server-side reactions for this entry (W372); undefined = legacy local picks. */
	serverReactions?: ReactionEntryView[];
	/** Toggle via the host RPC (server mode); absent = legacy local toggle. */
	onToggleReaction?(emoji: string): void;
	/** Bot-chat user row the bot has not consumed yet (no assistant entry
	 *  after it): shows 未读 under the body instead of the timestamp. */
	unread?: boolean;
	/** Reply reading guide (#W343): mount the back-to-start/chapter capsule
	 *  over this row's body. Set only by the settled-assistant call site. */
	replyGuide?: boolean;
	/** Save-as-image: hands over the rendered message body element so the
	 *  caller rasterizes the REAL markdown DOM
	 *  instead of re-drawing plain text. May return a promise — the row
	 *  shows a spinner while it runs, then morphs to a check on success. */
	onSaveImage?(text: string, element: HTMLElement | null): void | Promise<void>;
	/** Pre-extracted plain text for actions (data-driven, not DOM walk). */
	quoteText?: string;
}): ReactNode {
	const [copied, setCopied] = useState(false);
	// Bot-chat affordances: the stored reactions for this entry and the
	// overflow menu holding the secondary actions (copy/speak/save-image).
	const storageKey = reactionKey ?? (id ? botReactionKey(null, id) : null);
	const [reactions, setReactions] = useState<string[]>(() =>
		botChat && storageKey ? botReactionFor(storageKey) : [],
	);
	// Server-mode reactions (W372): grouped chips (emoji + count, mine
	// highlighted) replace the device-local list when the host supplies
	// the projection; toggles then go through the RPC, not localStorage.
	// Each chip keeps its reactors (W464) so hover/focus can name who reacted.
	const serverChips: ReactionChipView[] | undefined =
		serverReactions !== undefined ? aggregateReactionChips(serverReactions) : undefined;
	const serverOwn = new Set(serverChips?.filter(chip => chip.mine).map(chip => chip.emoji) ?? []);
	// Selected reactions live in a floating pill dock at the message's
	// bottom-right corner (constant, not hover-only), never inside the hover
	// action row. Server projections aggregate both people and bots; the
	// legacy local store keeps one mine-count per chosen emoji (W440).
	const reactionChips: ReactionChipView[] =
		serverChips ?? reactions.map(emoji => ({ emoji, count: 1, mine: true, reactors: [{ by: "user" }] }));
	const showReactionControls = messageActions && botChat && !directRoom && kind !== "custom" && Boolean(storageKey);
	const showReactionDock = showReactionControls && reactionChips.length > 0;
	const handleReactionToggle = (rawEmoji: string): void => {
		const emoji = canonicalReaction(rawEmoji);
		if (!emoji) return;
		if (serverReactions !== undefined) {
			onToggleReaction?.(emoji);
			return;
		}
		if (storageKey) setReactions(toggleBotReaction(storageKey, emoji));
	};
	const [pickerOpen, setPickerOpen] = useState(false);
	// The reaction strip rides the shared floating-menu layer (portal,
	// flip + viewport clamp, glass material, enter/exit animation): the
	// inline absolute span was clipped by the transcript column on
	// left-edge rows and painted an opaque card.
	const { anchorRef: reactionAnchorRef, renderMenu: renderReactionMenu } = useFloatingMenu(pickerOpen, setPickerOpen, {
		align: "left",
		className: "tr-bot-reaction-popup",
	});
	const closePicker = useCallback((): boolean => {
		setPickerOpen(false);
		return true;
	}, []);
	useBackLayer(65, botChat && pickerOpen, closePicker);
	// Another window flips a reaction: the storage event is the sync (same
	// window writes never fire it, other windows always do).
	useEffect(() => {
		if (!botChat || !storageKey || typeof window === "undefined") return;
		const onStorage = (event: StorageEvent): void => {
			if (event.key === null || (BOT_REACTION_STORAGE_KEYS as readonly string[]).includes(event.key)) {
				setReactions(botReactionFor(storageKey));
			}
		};
		window.addEventListener("storage", onStorage);
		return () => window.removeEventListener("storage", onStorage);
	}, [botChat, storageKey]);
	const [moreOpen, setMoreOpen] = useState(false);
	const moreMenu = useFloatingMenu(moreOpen, setMoreOpen, { align: "right", material: false });
	const closeMore = useCallback((): boolean => {
		setMoreOpen(false);
		return true;
	}, []);
	useBackLayer(64, botChat && moreOpen, closeMore);
	const copy = async (): Promise<void> => {
		if (!quoteText) return;
		try {
			if (kind === "assistant" && bodyRef.current && typeof ClipboardItem !== "undefined") {
				// Rich clipboard:
				// markdown source as text/plain + the LIVE rendered HTML, so
				// pasting into rich editors keeps headings/bold/code. Tool
				// and thinking cards are stripped — copy is the answer text.
				const clone = bodyRef.current.cloneNode(true) as HTMLElement;
				clone.querySelectorAll<HTMLElement>(".tv-card, .tr-think, .tr-usage, .tr-bot-reaction-dock").forEach(el => {
					el.remove();
				});
				const payload: Record<string, Blob> = {
					"text/plain": new Blob([quoteText], { type: "text/plain" }),
					"text/html": new Blob([clone.innerHTML], { type: "text/html" }),
				};
				if (typeof ClipboardItem.supports === "function" && ClipboardItem.supports("text/markdown")) {
					payload["text/markdown"] = new Blob([quoteText], { type: "text/markdown" });
				}
				await navigator.clipboard.write([new ClipboardItem(payload)]);
			} else {
				// User rows copy plain text.
				await navigator.clipboard.writeText(quoteText);
			}
			setCopied(true);
			setTimeout(() => setCopied(false), 1500);
		} catch {
			// Rich write unavailable/failed — fall back to plain text.
			try {
				await navigator.clipboard.writeText(quoteText);
			} catch {
				// clipboard unavailable
			}
		}
	};
	const bodyRef = useRef<HTMLDivElement | null>(null);
	const inheritedRail = useContext(RowRailContext);
	// User / job / marker / bash rows own their own layout; the assistant
	// rail is the only one that participates in this scheme.
	const keepsRail = (kind === "assistant" || kind === "custom") && (rail ?? inheritedRail);
	// Secondary actions as factories: the workbench bar shows them inline
	// (icon only); a bot-chat row folds the same buttons into its "more" menu
	// (icon + label), so one handler set serves both layouts.
	const copyButton = (withLabel: boolean): ReactNode =>
		quoteText ? (
			<button
				type="button"
				className={withLabel ? "tr-bot-more-item" : "tr-action"}
				title={t("settings.copyMessage")}
				aria-label={t("settings.copyMessage")}
				onClick={() => {
					play("press");
					hapticTap();
					void copy();
				}}
			>
				{/* Morphing Copy↔Check confirms the action (morphicons +
				 * cuelume feedback per design doc §5b). */}
				<MorphIcon icon={copied ? CheckIconData : CopyIconData} size={13} spring="snappy" />
				{withLabel && <span>{t("settings.copyMessage")}</span>}
			</button>
		) : null;
	// A DM room's bot lines are custom rows carrying assistant actions
	// (quote/speak/save wired at the EntryRow seam); the media actions read
	// the same for them as for an assistant row.
	const speaksLikeAssistant = kind === "assistant" || kind === "custom";
	const speakButton = (withLabel: boolean): ReactNode =>
		onSpeak && speaksLikeAssistant ? (
			<button
				type="button"
				className={withLabel ? "tr-bot-more-item" : `tr-action${speaking ? " tr-action--speaking" : ""}`}
				title={speaking ? t("settings.readAloudStop") : t("settings.readAloud")}
				aria-label={speaking ? t("settings.readAloudStop") : t("settings.readAloud")}
				onClick={() => {
					play("press");
					hapticTap();
					if (speaking) {
						onStopSpeak?.();
					} else if (quoteText) {
						onSpeak(quoteText, id);
					}
				}}
			>
				<Volume2 size={13} />
				{withLabel && <span>{speaking ? t("settings.readAloudStop") : t("settings.readAloud")}</span>}
			</button>
		) : null;
	/* Opens the 保存为图片 export dialog (options + preview);
	 * the dialog's copy button carries the Copy → ✓ morph. */
	const saveImageButton = (withLabel: boolean): ReactNode =>
		onSaveImage && speaksLikeAssistant ? (
			<button
				type="button"
				className={withLabel ? "tr-bot-more-item" : "tr-action"}
				title={t("settings.saveImage")}
				aria-label={t("settings.saveImage")}
				onClick={() => {
					play("press");
					hapticTap();
					if (quoteText) onSaveImage(quoteText, bodyRef.current);
				}}
			>
				<ImageDown size={13} />
				{withLabel && <span>{t("settings.saveImage")}</span>}
			</button>
		) : null;
	const hasSecondaryActions = Boolean(
		quoteText || (onSpeak && speaksLikeAssistant) || (onSaveImage && speaksLikeAssistant),
	);
	const timeText = formatRowClock(title);
	// W444: the hover action row belongs only to a real message row. Working
	// rows (thinking-only / tool-call-only assistant messages) pass
	// messageActions=false; synthetic fold/run rows carry no handlers at all.
	const showMessageActions =
		messageActions &&
		kind !== "marker" &&
		Boolean(onQuote || onEdit || onRetry || onRevert || onSpeak || onSaveImage || quoteText);
	const swipeDisabledByHost = useContext(SwipeReplyDisabledContext);
	const swipeSnippet = formatSwipeQuoteSnippet(quoteText);
	const canSwipeReply =
		(kind === "user" || kind === "assistant" || (kind === "custom" && Boolean(onQuote))) &&
		messageActions &&
		swipeSnippet.length > 0 &&
		(Boolean(onQuote) || !swipeDisabledByHost);
	const handleSwipeReply = useCallback((): void => {
		const snippet = formatSwipeQuoteSnippet(selectionTextWithin(bodyRef.current) ?? quoteText);
		if (!snippet) return;
		if (onQuote) {
			onQuote(snippet, id);
			return;
		}
		if (typeof window === "undefined") return;
		window.dispatchEvent(
			new CustomEvent("musepi-gui-quote-append", {
				detail: { text: snippet, messageId: id },
			}),
		);
		// Mobile/web shell Composer (`.sh-composer`) listens to
		// `musepi-gui-restore-prompt` rather than `musepi-gui-quote-append`.
		if (typeof document !== "undefined" && document.querySelector(".sh-composer") !== null) {
			const blockquote = snippet
				.split("\n")
				.map(line => `> ${line}`)
				.join("\n");
			window.dispatchEvent(
				new CustomEvent("musepi-gui-restore-prompt", {
					detail: { text: blockquote, mode: "prepend" },
				}),
			);
		}
	}, [id, onQuote, quoteText]);
	const rowElement = (
		<div
			className={`tr-row tr-row--${kind}${keepsRail ? " tr-row--railed" : ""}${botChat ? " tr-row--botchat" : ""}${directRoom ? " tr-row--dm" : ""}${showReactionDock ? " tr-row--has-reactions" : ""}${className ? ` ${className}` : ""}`}
			data-turn-start={turnStart ? "" : undefined}
			data-turn-start-ts={turnStart ? title : undefined}
		>
			<div className="tr-gutter" title={title}>
				{gutter}
			</div>
			<div className="tr-body" ref={bodyRef}>
				{children}
				{/* Bottom-right reaction pill dock (W440): anchored to the body /
				 * bubble box, slightly overhanging its corner, always visible.
				 * The hover action row keeps only the reaction controls, more
				 * and quote — the selected chips must not repeat there. */}
				{showReactionDock ? (
					<div
						className="tr-bot-reaction-dock"
						data-bot-reaction-dock=""
						role="group"
						aria-label={t("settings.botReact")}
					>
						{reactionChips.map(chip => (
							<button
								key={chip.emoji}
								type="button"
								className={`tr-bot-reaction-chip${chip.mine ? " tr-bot-react--on" : ""}`}
								data-bot-reaction-chip={chip.emoji}
								title={reactionChipSummary(chip)}
								aria-label={`${t("settings.botReact")} ${chip.emoji}${chip.count > 1 ? ` ×${chip.count}` : ""}`}
								aria-pressed={chip.mine}
								onClick={() => {
									play("press");
									hapticTap();
									handleReactionToggle(chip.emoji);
								}}
							>
								<span className="tr-bot-reaction-chip-emoji">{chip.emoji}</span>
								{chip.count > 1 ? <span className="tr-bot-reaction-chip-count">{chip.count}</span> : null}
							</button>
						))}
					</div>
				) : null}
				{/* Bot-chat clock / unread slot: permanent part of the body flow
				 * after the bubble (and after the reaction dock when present).
				 * User rows align it with the bubble's right edge through the
				 * body's flex-end axis; agent and room rows align it left. */}
				{botChat && kind === "user" && unread ? (
					<span className="tr-bot-unread">{t("transcript.unread")}</span>
				) : botChat && botClock && timeText ? (
					<time className="tr-bot-time" dateTime={title}>
						{timeText}
					</time>
				) : null}
			</div>
			{replyGuide && kind === "assistant" && messageActions ? <ReplyGuide boxRef={bodyRef} /> : null}
			{showMessageActions && (
				<div className="tr-actions">
					{!botChat && timeText && <span className="tr-action-time">{timeText}</span>}
					{!botChat && onRevert && kind === "user" && id && (
						<button
							type="button"
							className="tr-action"
							title={t("general.revertMessage")}
							aria-label={t("general.revertMessage")}
							onClick={() => {
								// Image-only prompts have no text; the host still needs the
								// revert (and may restore the pictures from the entry).
								onRevert(id, quoteText ?? "");
							}}
						>
							<Undo2 size={13} />
						</button>
					)}
					{!botChat && onFork && kind === "user" && id && (
						<button
							type="button"
							className="tr-action"
							title={t("general.forkSessionMessage")}
							aria-label={t("general.forkSessionMessage")}
							onClick={() => {
								if (quoteText) onFork(id, quoteText);
							}}
						>
							<GitFork size={13} />
						</button>
					)}
					{!botChat && copyButton(false)}
					{!botChat && onEdit && kind === "user" && id && (
						<button
							type="button"
							className="tr-action"
							title={t("settings.editResend")}
							aria-label={t("settings.editResend")}
							onClick={() => {
								onEdit(id, quoteText ?? "");
							}}
						>
							<Pencil size={13} />
						</button>
					)}
					{!botChat && onRetry && kind === "assistant" && id && retryTarget && (
						<button
							type="button"
							className="tr-action"
							title={t("settings.retry")}
							aria-label={t("settings.retry")}
							onClick={() => {
								// Retry = regenerate THIS reply in place: truncate
								// to just before it and re-run the agent — the old
								// reply stays on the tree as a sibling branch and
								// NO user text is re-sent (re-sending the producing
								// user message duplicated the turn, user report
								// 2026-10-01). Pass THIS row's id, not the user
								// message's.
								onRetry(id, retryTarget.text);
							}}
						>
							<RefreshCw size={13} />
						</button>
					)}
					{!botChat && onFork && kind === "assistant" && id && (
						<button
							type="button"
							className="tr-action"
							title={t("general.forkSessionMessage")}
							aria-label={t("general.forkSessionMessage")}
							onClick={() => {
								play("press");
								hapticTap();
								// includeTarget: keep THIS reply as the new
								// session's last record and continue from it
								// with a fresh prompt (TUI navigateTree parity
								// for non-user nodes).
								onFork(id, undefined, true);
							}}
						>
							<GitFork size={13} />
						</button>
					)}
					{!botChat && speakButton(false)}
					{!botChat && saveImageButton(false)}
					{/* Bot chat hover row keeps only the reaction CONTROLS (the quick
					 * picks + the full emoji panel button), the "more" menu and
					 * quote. Selected reactions are already shown in the message's
					 * bottom-right dock above, so they are not repeated here
					 * (W440). Fork / edit / retry / revert never render here. */}
					{showReactionControls && (
						<span className="tr-bot-reactors" role="group" aria-label={t("settings.botReact")}>
							<span className="tr-bot-react-picker-wrap">
								{BOT_REACTION_EMOJI.map(emoji => (
									<button
										key={emoji}
										type="button"
										className={`tr-action tr-bot-react${(serverReactions !== undefined ? serverOwn.has(emoji) : reactions.includes(emoji)) ? " tr-bot-react--on" : ""}`}
										data-bot-reaction-emoji={emoji}
										title={`${t("settings.botReact")} ${emoji}`}
										aria-label={`${t("settings.botReact")} ${emoji}`}
										aria-pressed={
											serverReactions !== undefined ? serverOwn.has(emoji) : reactions.includes(emoji)
										}
										onClick={() => {
											play("press");
											hapticTap();
											handleReactionToggle(emoji);
										}}
									>
										{emoji}
									</button>
								))}
								<button
									ref={reactionAnchorRef}
									type="button"
									className="tr-action tr-bot-react-btn"
									data-bot-reaction-button=""
									data-bot-reaction-more=""
									title={t("settings.botReactMore")}
									aria-label={t("settings.botReactMore")}
									aria-haspopup="true"
									aria-expanded={pickerOpen}
									onClick={() => setPickerOpen(open => !open)}
								>
									<Plus size={13} />
								</button>
								{renderReactionMenu(
									<ReactionEmojiPanel
										onPick={native => {
											play("press");
											hapticTap();
											handleReactionToggle(native);
											setPickerOpen(false);
										}}
									/>,
								)}
							</span>
						</span>
					)}
					{botChat && hasSecondaryActions && (
						<span className="tr-bot-more">
							<button
								ref={moreMenu.anchorRef}
								type="button"
								className="tr-action"
								title={t("settings.botMoreActions")}
								aria-label={t("settings.botMoreActions")}
								aria-haspopup="menu"
								aria-expanded={moreOpen}
								onClick={() => setMoreOpen(open => !open)}
							>
								<MoreHorizontal size={15} />
							</button>
							{moreMenu.renderMenu(
								<div className="tr-bot-more-pop" role="menu" onClick={() => setMoreOpen(false)}>
									{copyButton(true)}
									{speakButton(true)}
									{saveImageButton(true)}
								</div>,
							)}
						</span>
					)}
					{onQuote && (
						<button
							type="button"
							className="tr-action"
							title={t("settings.quoteReply")}
							aria-label={t("settings.quoteReply")}
							onClick={() => {
								play("press");
								hapticTap();
								// Selection first: quoting the highlighted passage is
								// what the gesture means when there is one.
								const text = selectionTextWithin(bodyRef.current) ?? quoteText;
								if (text) onQuote(text, id);
							}}
						>
							<MessageSquareQuote size={13} />
						</button>
					)}
				</div>
			)}
		</div>
	);
	if (!canSwipeReply) return rowElement;
	return (
		<SwipeReplyRow onSwipeReply={handleSwipeReply} replyLabel={t("settings.quoteReply")}>
			{rowElement}
		</SwipeReplyRow>
	);
}

/** Plain text of a message for the quote/copy/edit/fork/retry actions.
 *  Full length on purpose: the per-message copy button must hand over the
 *  whole message, and edit-and-resend / fork / TTS / save-image all consume
 *  the same text (a cap would silently drop content on long messages). */
interface EntryRowProps {
	entry: SessionEntry;
	results: ReadonlyMap<string, ToolResultMessage>;
	active: ReadonlyMap<string, ActiveTool>;
	host?: ToolRenderHost;
	/** Open the bot a `@mention` names, where a roster exists. */
	onOpenBot?(botName: string): void;
	/** A room line's face, by bot id — injected by the host, like the transcript's
	 *  own `tailAvatar`. Omitted leaves the line name-only. */
	roomAvatar?(botId: string): ReactNode;
	/** A room line's name tint, by bot id + display name (see TranscriptProps). */
	roomSpeakerTint?(botId: string, name: string): string | undefined;
	/** Room-speaker chain flags (#W253): this line continues the previous
	 *  same-bot line / is continued by the next one. */
	roomChainPrev?: boolean;
	roomChainNext?: boolean;
	userGutter?: ReactNode;
	agentGutter?: ReactNode;
	/** True when this row is the live-streaming assistant message. */
	streamingLast?: boolean;
	/** Hide the floating ReplyGuide pill on assistant rows. */
	disableReplyGuide?: boolean;
	/** Agent liveness — settles an unpaired tool call as interrupted when the
	 *  agent is idle, instead of leaving the card pending forever. */
	working?: boolean;
	/** Round start (last user message ts) for the live ticker. */
	/** Frozen round duration (ms) — the completed round's total. */
	roundDuration?: number;
	userPlain?: boolean;
	collapseLongUserMessages?: boolean;
	/** The resolved tool-activity answer for this row (an expanded fold or the
	 *  live span outranks the setting — see `rowHideTools`). */
	toolPolicy: ToolActivityPolicy;
	/** 活动 header rendered INSIDE this row's content column: it inherits the
	 *  message alignment and
	 *  the row's gutter, so a collapsed turn shows orb + 活动 + answer on ONE line
	 *  instead of the orb floating on a blank row of its own. */
	foldHeader?: ReactNode;
	/** Collapsed 活动 fold: render this row's TEXT blocks plus the media a tool
	 *  call produced (see AssistantBody). */
	textOnly?: boolean;
	/** Presentation policy: a settled reasoning row keeps its duration detail
	 *  (`思考过程 · 12s`); compact mode drops it. */
	settledReasoningPreview?: boolean;
	/** Turn-level ThinkingGroup owns this row's reasoning (W466). */
	suppressThinking?: boolean;
	showTokenUsage?: boolean;
	/** The usage row renders on the round's FINAL reply only (the wire stamps
	 *  usage on every assistant message, tool-call carriers included). */
	usageHere?: boolean;
	smoothStreaming?: boolean;
	/** display.taskCardStyle parity: "classic" swaps the swarm member grid
	 *  card for the plain tool-call card. */
	taskCardStyle?: "swarm" | "classic";
	/** Turn-final aggregated file artifacts (undefined = no cards). */
	artifacts?: FileCardItem[];
	/** Turn-wide file changes (undefined = no change card). */
	turnFiles?: TurnFileChange[];
	/** Turn-delivered files from `present` (undefined = no delivery card). */
	presented?: PresentedFile[];
	/** Turn-wide browsed pages (undefined = no sources card). */
	sources?: TurnSources;
	/** Attempt count for a failed turn, merged in from the transcript-wide error
	 *  surface plan. */
	errorAttempt?: number;
	/** Session thinking level — work-timer `model · level` badge. */
	thinkingLevel?: string;
	/** Multi-model breakdown when an orchestrated round ran >= 2 distinct models. */
	roundModels?: readonly TurnModelUsageBreakdown[];
	/** Revision grouping metadata for `widget` calls sharing an id or title. */
	widgetRevisions?: ReadonlyMap<string, WidgetRevisionInfo>;
	/** ```ui block hashes replaced by a later repair turn. */
	supersededUiBlocks?: ReadonlySet<string>;
	/** True only for a live-observed, settled widget call eligible for auto-repair. */
	canAutoRepairWidget?: (toolCallId: string) => boolean;
	onQuote?(text: string, messageId?: string): void;
	onJumpToMessage?(messageId: string): void;
	onEdit?(messageId: string, text: string): void;
	onRetry?(messageId: string, text: string): void;
	onRevert?(messageId: string, text: string): void;
	onFork?(messageId: string, text: string): void;
	onSpeak?(text: string, messageId?: string): void;
	onSaveImage?(text: string, element: HTMLElement | null): void | Promise<void>;
	/** Bot-chat rows (see TranscriptProps.botChat). */
	botChat?: boolean;
	/** DM room rows (see TranscriptProps.directRoom). */
	directRoom?: boolean;
	/** Bot-chat user row not yet consumed by the bot (see Row.unread). */
	unread?: boolean;
	/** Canonical reaction key for this entry (see {@link botReactionKey}). */
	reactionKey?: string;
	/** Server-side reactions for this entry (W372); undefined = legacy local picks. */
	serverReactions?: ReactionEntryView[];
	/** Toggle via the host RPC (server mode); absent = legacy local toggle. */
	onToggleReaction?(emoji: string): void;
	/** Open the full-size image preview lightbox (transcript-level state). */
	onPreviewImage?(
		images: { src: string; alt: string; localPath?: string }[],
		index: number,
		element?: HTMLElement | null,
	): void;
	/** Open the full summary for a compaction entry in the host UI. */
	onOpenCompaction?(entry: Extract<SessionEntry, { type: "compaction" }>): void;
	/** True when THIS compaction entry's summary panel is the open, focused tab. */
	compactionOpen?: boolean;
	/** Close that panel — the card's second click. */
	onCloseCompaction?(): void;
	/** Fallback parent label for `fork_boundary` cards missing a recorded title. */
	parentSessionLabel?: string | null;
	/** Open the parent session from a `fork_boundary` card. */
	onOpenParentSession?(id: string): void;
	/** Advisor-card expansion for THIS entry (transcript-level state keyed by
	 *  entry id — survives the row's virtualized unmount/remount). */
	advisorOpen?: boolean;
	/** Flip THIS entry's advisor-card expansion. */
	onToggleAdvisor?(entryId: string): void;
	/** 该行朗读中(播放状态指示)。 */
	speaking?: boolean;
	/** 停止朗读(播放中的行点击)。 */
	onStopSpeak?(): void;
	/** The user message whose reply this assistant row is (retry target). */
	retryTarget?: { id: string; text: string } | null;
	/** This IRC row continues the previous row's agent pair (header already
	 *  rendered). */
	ircContinued?: boolean;
	/** conversation.chat.node seat 注入 —— 按条目派发(见 TranscriptProps)。 */
	renderTranscriptNode?: (node: TranscriptNodeInjection) => ReactNode;
	renderMcpApp?: (meta: McpAppToolCardMeta) => ReactNode;
}

/** Advisor-card expansion key: the entry id (wire entries always carry one).
 *  Kept as one place so the open-state lookup and the toggle write the same
 *  key. */
function advisorKeyOf(entry: SessionEntry): string {
	return entry.id;
}

/* ── Round-fold open-state persistence ─────────────────────────────────
 * Which rounds a reader left OPEN or CLOSED, per session — stored as
 * ABSOLUTE states, not deviations from the default.
 *
 * The default is dynamic: a grouping mode opens its running round, a
 * deferred completion stays open until the next prompt, and a historical
 * round follows the global 消息自动折叠 choice. A keyset meaning "differs
 * from the default" would silently invert the reader's choice whenever the
 * same round moved from running to completed or from deferred to history —
 * the key would then mean the opposite. Absolute states keep the choice.
 *
 * Legacy payloads (a JSON array of keys) meant "differs from the pre-
 * preference default"; they are resolved with that default at load time and
 * rewritten in the absolute format.
 *
 * Guards: a corrupt payload yields an empty map rather than throwing (one
 * bad entry must not take the transcript down), and the map is capped (a
 * reader can open every round of a long session).
 */
const FOLD_STORAGE_PREFIX = "musepi-transcript-folds:";
const FOLD_MAX_KEYS = 2000;

// Exported for the persistence contract test; not a public surface.
export { FOLD_MAX_KEYS, readFoldStates, writeFoldStates };

function foldStorageKey(sessionKey: string): string {
	return `${FOLD_STORAGE_PREFIX}${sessionKey}`;
}

/**
 * Stored open states for a session.
 * @param sessionKey - session identity the map belongs to.
 * @param defaultExpanded - the global 消息自动折叠 choice. Only used to
 *   resolve a legacy relative payload (a key meant "the opposite of this
 *   default"); absolute payloads ignore it.
 */
function readFoldStates(sessionKey: string, defaultExpanded: boolean): ReadonlyMap<string, boolean> {
	try {
		const raw = localStorage.getItem(foldStorageKey(sessionKey));
		if (!raw) return new Map();
		const parsed = JSON.parse(raw) as unknown;
		if (Array.isArray(parsed)) {
			const states = new Map<string, boolean>();
			for (const key of parsed) {
				if (typeof key === "string") states.set(key, !defaultExpanded);
			}
			// One-time migration: rewrite the resolved states so later default
			// changes cannot invert them again.
			writeFoldStates(sessionKey, states);
			return states;
		}
		if (parsed === null || typeof parsed !== "object") return new Map();
		const states = new Map<string, boolean>();
		for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
			if (typeof value === "boolean") states.set(key, value);
		}
		return states;
	} catch {
		// Unavailable or corrupt: a fresh map is always safe, and a throw here
		// would break rendering for a preference.
		return new Map();
	}
}

function writeFoldStates(sessionKey: string, states: ReadonlyMap<string, boolean>): void {
	try {
		if (states.size === 0) {
			localStorage.removeItem(foldStorageKey(sessionKey));
			return;
		}
		// Cap by DROPPING the oldest states rather than refusing the write: the
		// newest toggle is what the reader just made, so it must survive.
		const capped = [...states].slice(-FOLD_MAX_KEYS);
		localStorage.setItem(foldStorageKey(sessionKey), JSON.stringify(Object.fromEntries(capped)));
	} catch {
		// Storage full or blocked: the in-memory state still drives this render.
	}
}

function ActivitySpanBody({ render }: { render: () => ReactNode }): ReactNode {
	return render();
}

/** Re-render only when the entry itself or one of its tool pairings changed. */
function entryRowEqual(prev: EntryRowProps, next: EntryRowProps): boolean {
	if (prev.entry !== next.entry || prev.host !== next.host) return false;
	if (prev.userGutter !== next.userGutter || prev.agentGutter !== next.agentGutter) return false;
	if (
		prev.userPlain !== next.userPlain ||
		prev.collapseLongUserMessages !== next.collapseLongUserMessages ||
		prev.streamingLast !== next.streamingLast ||
		prev.working !== next.working ||
		prev.roundDuration !== next.roundDuration ||
		prev.settledReasoningPreview !== next.settledReasoningPreview ||
		prev.suppressThinking !== next.suppressThinking ||
		prev.textOnly !== next.textOnly ||
		prev.toolPolicy.hidden !== next.toolPolicy.hidden ||
		prev.toolPolicy.summarize !== next.toolPolicy.summarize ||
		prev.toolPolicy.suppressErrors !== next.toolPolicy.suppressErrors ||
		prev.errorAttempt !== next.errorAttempt ||
		prev.showTokenUsage !== next.showTokenUsage ||
		prev.smoothStreaming !== next.smoothStreaming ||
		prev.taskCardStyle !== next.taskCardStyle
	) {
		return false;
	}
	if (
		prev.onQuote !== next.onQuote ||
		prev.onJumpToMessage !== next.onJumpToMessage ||
		prev.onEdit !== next.onEdit ||
		prev.onRetry !== next.onRetry
	)
		return false;
	if (prev.artifacts !== next.artifacts) return false;
	if (prev.turnFiles !== next.turnFiles || prev.sources !== next.sources || prev.presented !== next.presented)
		return false;
	if (prev.thinkingLevel !== next.thinkingLevel) return false;
	if (prev.ircContinued !== next.ircContinued) return false;
	// Unread is derived from the entry list (a later reply consumes an
	// unchanged prompt entry), so the memo must refresh the row when it flips.
	if (prev.unread !== next.unread) return false;
	if (prev.botChat !== next.botChat || prev.directRoom !== next.directRoom) return false;
	if (prev.onRevert !== next.onRevert || prev.onFork !== next.onFork) return false;
	if (prev.retryTarget !== next.retryTarget) return false;
	if (prev.onSpeak !== next.onSpeak || prev.onSaveImage !== next.onSaveImage) return false;
	if (prev.speaking !== next.speaking || prev.onStopSpeak !== next.onStopSpeak) return false;
	if (prev.onPreviewImage !== next.onPreviewImage) return false;
	if (prev.onOpenCompaction !== next.onOpenCompaction) return false;
	if (prev.compactionOpen !== next.compactionOpen) return false;
	if (prev.onCloseCompaction !== next.onCloseCompaction) return false;
	if (prev.parentSessionLabel !== next.parentSessionLabel || prev.onOpenParentSession !== next.onOpenParentSession)
		return false;
	if (prev.advisorOpen !== next.advisorOpen || prev.onToggleAdvisor !== next.onToggleAdvisor) return false;
	if (prev.renderTranscriptNode !== next.renderTranscriptNode) return false;
	if (prev.renderMcpApp !== next.renderMcpApp) return false;
	const e = next.entry;
	if (e.type !== "message" || e.message.role !== "assistant") return true;
	for (const block of e.message.content) {
		if (block.type !== "toolCall") continue;
		if (prev.results.get(block.id) !== next.results.get(block.id)) return false;
		if (prev.active.get(block.id) !== next.active.get(block.id)) return false;
	}
	return true;
}

/**
 * Body of a session custom message — advisor cards, TTSR warnings, async-job
 * results, IRC relay, collab prompts, and the generic chip fallback. Shared by
 * persisted `custom_message` entries and the live message seam, where the same
 * notes arrive as a message with a custom role.
 *
 * A plain render helper, not a component: a hidden body must surface as `null`
 * so the caller can skip the row's wrapper entirely.
 */
/**
 * Who a room line came from.
 *
 * The daemon writes `speakerKind`, `botId` and the bot's `name` into the entry's
 * `details`; this reads them back. Kept apart from the renderer so the shape can
 * be tested without building a transcript: a room line with no attribution is
 * the failure a reader notices, and it is a data question, not a styling one.
 */
/** Chain identity of a room line: its bot speaker, or null for every other
 *  entry (any non-bot line breaks a chain, dsbot parity). */
function roomSpeakerKeyOf(entry: SessionEntry): string | null {
	if (entry.type !== "custom_message" || entry.customType !== "room-message") return null;
	const speaker = roomSpeakerOf(entry.details);
	return speaker.kind === "bot" && speaker.botId ? speaker.botId : null;
}

export function roomSpeakerOf(details: unknown): {
	kind: "person" | "bot";
	name: string;
	botId: string;
} {
	const info =
		details !== null && typeof details === "object"
			? (details as { speakerKind?: unknown; name?: unknown; botId?: unknown })
			: {};
	return {
		kind: info.speakerKind === "person" ? "person" : "bot",
		name: typeof info.name === "string" ? info.name.trim() : "",
		botId: typeof info.botId === "string" ? info.botId : "",
	};
}

function renderCustomMessage({
	id,
	customType,
	content,
	details,
	display,
	timestamp,
	onPreviewImage,
	advisorOpen = false,
	onToggleAdvisor,
	ircContinued = false,
	roomAvatar,
	roomSpeakerTint,
	botChat = false,
	directRoom = false,
	unread = false,
	onQuote,
	onSpeak,
	onSaveImage,
	speaking,
	onStopSpeak,
	onOpenBot,
	roomChainPrev = false,
	roomChainNext = false,
}: {
	/** Entry id — the quote action reports it back with the quoted text. */
	id?: string;
	customType: string;
	content: CustomMessageEntry["content"];
	details: unknown;
	display: boolean;
	timestamp: string;
	onPreviewImage?(
		images: { src: string; alt: string; localPath?: string }[],
		index: number,
		element?: HTMLElement | null,
	): void;
	/** Advisor-card expansion (transcript-level, keyed by the entry id). */
	advisorOpen?: boolean;
	onToggleAdvisor?(): void;
	/** This IRC row continues the previous row's agent pair: the route header
	 *  is already on screen, so the row renders its body only. */
	ircContinued?: boolean;
	/** The speaker's face for a room line, injected by the host. */
	roomAvatar?(botId: string): ReactNode;
	/** The speaker's name tint for a room line, injected by the host. */
	roomSpeakerTint?(botId: string, name: string): string | undefined;
	/** Row-action lane flags (see TranscriptProps.botChat / .directRoom):
	 *  a DM room's room-message lines carry quote/more like a 1v1 lane's. */
	botChat?: boolean;
	directRoom?: boolean;
	/** Unconsumed prompt on a room person's line (see EntryRow.unread). */
	unread?: boolean;
	onQuote?(text: string, messageId?: string): void;
	onSpeak?(text: string, messageId?: string): void;
	onSaveImage?(text: string, element: HTMLElement | null): void | Promise<void>;
	speaking?: boolean;
	onStopSpeak?(): void;
	/** Open one bot's own chat by name (the lead avatar button, #W253;
	 *  the mention opener's name-based face). */
	onOpenBot?(botName: string): void;
	/** Consecutive same-speaker room lines (#W253, dsbot chain parity): the
	 *  name row hides on chained lines; the lead avatar shows only on the
	 *  chain's last line (its column stays reserved on chained lines). */
	roomChainPrev?: boolean;
	roomChainNext?: boolean;
}): ReactNode {
	// Reaction feedback notes and GenUI repair diagnostics are model-facing
	// context only; the UI already reflects them on the target message/card.
	if (customType === "bot-reaction" || customType === "ui-block-repair") return null;
	if (customType === "collab-prompt") {
		const from =
			details !== null && typeof details === "object" && "from" in details && typeof details.from === "string"
				? details.from
				: t("settings.unnamedDevice");
		const deviceKind =
			details !== null &&
			typeof details === "object" &&
			"deviceKind" in details &&
			typeof details.deviceKind === "string"
				? details.deviceKind
				: undefined;
		const devicePlatform =
			details !== null &&
			typeof details === "object" &&
			"devicePlatform" in details &&
			typeof details.devicePlatform === "string"
				? details.devicePlatform
				: undefined;
		const deviceHint = `${deviceKind ?? ""} ${devicePlatform ?? ""}`.toLowerCase();
		const isMobileDevice = /(phone|mobile|tablet|ipad|android|ios|harmony|ohos)/.test(deviceHint);
		const deviceOriginTitle = devicePlatform ? `${from} · ${devicePlatform}` : from;
		return (
			<Row kind="user" gutter={<span className="tr-badge">{from}</span>} title={timestamp}>
				<div
					className="tr-im-origin tr-device-origin"
					data-device-origin={isMobileDevice ? "mobile" : "web"}
					title={deviceOriginTitle}
					aria-label={deviceOriginTitle}
				>
					<span className="tr-device-origin-ico" aria-hidden="true">
						{isMobileDevice ? <Smartphone size={11} /> : <Globe size={11} />}
					</span>
					<span className="tr-im-origin-text">{from}</span>
				</div>
				<MsgContent content={content} onPreviewImage={onPreviewImage} />
			</Row>
		);
	}
	if (customType === "room-message") {
		const speaker = roomSpeakerOf(details);
		// The speaker's name wears the bot's tint when the host supplies one;
		// without it the name keeps the muted speaker tone.
		const tint = speaker.kind === "bot" && speaker.botId ? roomSpeakerTint?.(speaker.botId, speaker.name) : undefined;
		// DM room lines carry the 1v1-lane row actions (quote primary, more
		// menu; the reaction bar stays gated off by directRoom in Row). The
		// plain text feeds quote/copy, taken from the content itself.
		const plainText =
			typeof content === "string"
				? content
				: Array.isArray(content)
					? content
							.map(part =>
								part !== null &&
								typeof part === "object" &&
								"text" in part &&
								typeof (part as { text: unknown }).text === "string"
									? (part as { text: string }).text
									: "",
							)
							.join("")
					: "";
		// The quote carries who said it: in the lane it lands in, the plain
		// text alone would not say which bot in the DM said it.
		const dmQuote = (text: string, messageId?: string): void =>
			onQuote?.(speaker.kind === "bot" && speaker.name ? `${speaker.name}：${text}` : text, messageId);
		const isBot = speaker.kind === "bot";
		const hasFace = isBot && !!speaker.botId && !!roomAvatar;
		return (
			<Row
				// A DM room's bot lines draw as assistant rows (#W236): left
				// bubbles under the speaker head, both voices on the same
				// side — never split by viewer. Group rooms keep custom rows.
				kind={speaker.kind === "person" ? "user" : directRoom ? "assistant" : "custom"}
				className={`tr-room${roomChainPrev ? " tr-room-chain-prev" : ""}${roomChainNext ? " tr-room-chain-next" : ""}`}
				gutter=""
				title={timestamp}
				botChat={botChat}
				unread={speaker.kind === "person" ? unread : undefined}
				{...(directRoom
					? {
							id,
							directRoom,
							onQuote: dmQuote,
							quoteText: plainText || undefined,
							onSpeak,
							onSaveImage,
							speaking,
							onStopSpeak,
						}
					: isBot && onQuote
						? {
								id,
								onQuote: dmQuote,
								quoteText: plainText || undefined,
							}
						: {})}
			>
				{/* Lead column (#W253, dsbot parity): the speaker's face sits
				    beside the bubble (bottom-aligned), the name row carries
				    only the tinted name. Chained lines hide the name row and
				    reserve the lead column invisibly, so bubbles stay aligned
				    and the face lands on the chain's last line. */}
				<div className="tr-room-line">
					{hasFace ? (
						roomChainNext ? (
							<span className="tr-room-lead tr-room-lead--hidden" aria-hidden="true">
								{roomAvatar(speaker.botId)}
							</span>
						) : onOpenBot ? (
							<button
								type="button"
								className="tr-room-lead"
								aria-label={t("agents.botDirectOpen", { name: speaker.name || speaker.botId })}
								title={speaker.name || speaker.botId}
								onClick={() => onOpenBot(speaker.name || speaker.botId)}
							>
								{roomAvatar(speaker.botId)}
							</button>
						) : (
							<span className="tr-room-lead">{roomAvatar(speaker.botId)}</span>
						)
					) : null}
					<div className="tr-room-main">
						{speaker.name && !roomChainPrev ? (
							<span className="tr-room-head" data-speaker-kind={speaker.kind}>
								<span className="tr-room-speaker" style={tint ? { color: tint } : undefined}>
									{speaker.name}
								</span>
							</span>
						) : null}
						<MsgContent content={content} onPreviewImage={onPreviewImage} />
					</div>
				</div>
			</Row>
		);
	}
	if (customType === "bot-note") {
		// A silent note from another bot: `message_bot(mode: "note")`. It is drawn
		// as its own row so the reader can tell it apart from a message that woke
		// this bot — the mode exists precisely because those differ.
		const note =
			details !== null && typeof details === "object"
				? (details as { fromBotId?: unknown; name?: unknown; context?: unknown })
				: {};
		const fromName = typeof note.name === "string" && note.name.trim() ? note.name : undefined;
		const fromId = typeof note.fromBotId === "string" ? note.fromBotId : undefined;
		const contextLabel = typeof note.context === "string" && note.context.trim() ? note.context : undefined;
		return (
			<Row kind="custom" gutter="" title={timestamp}>
				<div className="tr-bot-note" data-bot-note="">
					<span className="tr-bot-note-head">
						{fromId && roomAvatar ? (
							<span className="tr-bot-note-face" aria-hidden="true">
								{roomAvatar(fromId)}
							</span>
						) : null}
						<span className="tr-bot-note-prefix">{t("tools.botReceivedPrefix")}</span>
						<span className="tr-bot-note-who">{fromName ?? t("transcript.botNoteUnknownSender")}</span>
						{contextLabel ? <span className="tr-bot-note-context">{contextLabel}</span> : null}
						{/* The one fact a reader needs about the mode: this did not wake
						 * the bot. Without it the row looks like an interruption. */}
						<span className="tr-bot-note-tag">{t("transcript.botNoteSilent")}</span>
					</span>
					<div className="tr-bot-note-body">
						<MsgContent content={content} onPreviewImage={onPreviewImage} />
					</div>
				</div>
			</Row>
		);
	}
	if (customType === "ttsr") {
		const rules =
			details !== null && typeof details === "object" && "rules" in details && Array.isArray(details.rules)
				? (details.rules as { name: string; description?: string; content?: string }[])
				: [];
		return (
			<Row kind="custom" gutter="" title={timestamp}>
				<TtsrBlock rules={rules} />
			</Row>
		);
	}
	if (customType === VOICE_CALL_EVENT_CUSTOM_TYPE && details && typeof details === "object") {
		return (
			<Row kind="custom" gutter="" title={timestamp}>
				<VoiceCallEventDivider details={details as VoiceCallEventDetails} />
			</Row>
		);
	}
	if (customType === VOICE_CALL_SUMMARY_CUSTOM_TYPE && details && typeof details === "object") {
		return (
			<Row kind="custom" gutter="" title={timestamp}>
				<VoiceCallSummaryCard details={details as VoiceCallSummaryDetails} />
			</Row>
		);
	}
	if (customType === "advisor") {
		// Advisor notes (customType "advisor", display:true): renders the
		// details.notes[] as a distinct-voice card (severity rail + badge).
		// The message content is the model-facing `<advisory>` XML — never
		// surface it; only the clean note text from details.
		const notes =
			details !== null && typeof details === "object" && "notes" in details && Array.isArray(details.notes)
				? (details.notes as AdvisorNote[])
				: [];
		return (
			<Row kind="custom" gutter="" title={timestamp} turnStart>
				<AdvisorBlock notes={notes} open={advisorOpen} onToggle={() => onToggleAdvisor?.()} />
			</Row>
		);
	}
	if (customType === "async-result") {
		// Background job completion (async-result custom message) —
		// renders as compact "Background job completed" rows, NOT the
		// raw `<system-notice>` content template (the LLM-facing
		// prompt text must never surface to the user). Mirrors the TUI
		// buildAsyncResultBlock: one row per job with id + duration.
		const jobs = asyncResultJobs(details);
		return (
			<Row kind="custom" gutter="" title={timestamp}>
				<div className="tr-async-result" role="status">
					{jobs.map((job, i) => (
						<div key={i} className="tr-async-result-job">
							<div className="tr-async-result-row">
								<span className="tr-async-result-done" aria-hidden>
									✓
								</span>
								<span className="tr-async-result-text">{t("general.backgroundJobCompleted")}</span>
								{job.type ? <span className="tr-async-result-tag">[{job.type}]</span> : null}
								<span className="tr-async-result-id">{job.jobId ?? "unknown"}</span>
								{typeof job.durationMs === "number" ? (
									<span className="tr-async-result-dur">({fmtDuration(job.durationMs)})</span>
								) : null}
							</div>
							{job.videoUrl ? (
								<video
									className="tr-async-result-video"
									src={job.videoUrl}
									controls
									playsInline
									preload="metadata"
								>
									{t("tools.videoUnavailable")}
								</video>
							) : null}
						</div>
					))}
				</div>
			</Row>
		);
	}
	if (customType === "retry_failure") {
		/*
		 * A terminal retry failure is not a message and must not join the flow: it is
		 * reported by the session-level banner docked above the composer, and only
		 * while this round is the current one.
		 *
		 * This returns null whether or not an assistant row in the same round took the
		 * reason, and that is deliberate. Either way the row's whole content now lives
		 * somewhere else — the body that owns the reason, or the dock — so rendering
		 * anything here would put one failure back into the message flow.
		 */
		return null;
	}
	if (customType.startsWith("irc:")) {
		if (!display) return null;
		const irc = ircPresentation(customType, content, details);
		return (
			<Row kind="custom" gutter="" title={timestamp}>
				<IrcCard presentation={irc} continued={ircContinued}>
					<MsgContent content={irc.body} onPreviewImage={onPreviewImage} />
				</IrcCard>
			</Row>
		);
	}
	if (customType === "tool_registry") {
		// 工具注册表时间线注入行：热插拔
		// 改变下一次请求的 wire 工具集时落一条 display-only custom_message。
		// details = { added, removed, tools }（exit-diagnostics ToolRegistryChangeData）。
		const reg =
			details !== null && typeof details === "object"
				? (details as { added?: unknown; removed?: unknown; tools?: unknown })
				: {};
		const names = (v: unknown): string[] =>
			Array.isArray(v) ? v.filter((n): n is string => typeof n === "string") : [];
		const added = names(reg.added);
		const removed = names(reg.removed);
		const current = names(reg.tools);
		return (
			<Row kind="custom" gutter="" title={timestamp}>
				<div className="tr-tool-registry" role="status">
					<span className="tr-tool-registry-chip">{t("general.toolsUpdated")}</span>
					{added.length > 0 && (
						<span className="tr-tool-registry-delta tr-tool-registry-delta--add">
							{t("general.toolsAddedWithCount", { count: String(added.length) })}
						</span>
					)}
					{removed.length > 0 && (
						<span className="tr-tool-registry-delta tr-tool-registry-delta--remove">
							{t("general.toolsRemovedWithCount", { count: String(removed.length) })}
						</span>
					)}
					<span className="tr-tool-registry-names" title={[...added, ...removed].join(", ")}>
						{t("general.toolRegistryNames")}:{" "}
						{[...added.map(n => `+${n}`), ...removed.map(n => `−${n}`)].join(" ") || current.join(", ")}
					</span>
				</div>
			</Row>
		);
	}
	if (customType === "skill_catalog") {
		// 技能目录时间线注入行：安装/更新/删除技能或目录变化后，会话落一条
		// display-only custom_message（模型看的是重建后的 base prompt）。
		const change =
			details !== null && typeof details === "object"
				? (details as { added?: unknown; removed?: unknown; changed?: unknown })
				: {};
		const names = (value: unknown): string[] =>
			Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : [];
		const added = names(change.added);
		const removed = names(change.removed);
		const changed = names(change.changed);
		return (
			<Row kind="custom" gutter="" title={timestamp}>
				<div className="tr-tool-registry" role="status">
					<span className="tr-tool-registry-chip">{t("general.skillCatalogUpdated")}</span>
					{added.length > 0 && (
						<span className="tr-tool-registry-delta tr-tool-registry-delta--add">
							{t("general.skillCatalogAddedWithCount", { count: String(added.length) })}
						</span>
					)}
					{removed.length > 0 && (
						<span className="tr-tool-registry-delta tr-tool-registry-delta--remove">
							{t("general.skillCatalogRemovedWithCount", { count: String(removed.length) })}
						</span>
					)}
					{changed.length > 0 && (
						<span className="tr-tool-registry-delta">
							{t("general.skillCatalogChangedWithCount", { count: String(changed.length) })}
						</span>
					)}
					<span className="tr-tool-registry-names" title={[...added, ...removed, ...changed].join(", ")}>
						{t("general.skillCatalogNames")}:{" "}
						{[
							...added.map(name => `+${name}`),
							...removed.map(name => `−${name}`),
							...changed.map(name => `~${name}`),
						].join(" ")}
					</span>
				</div>
			</Row>
		);
	}
	if (!display) return null;
	return (
		<Row kind="custom" gutter="" title={timestamp}>
			<div className="tr-custom">
				<span className="tr-chip">{customType}</span>
				<MsgContent content={content} onPreviewImage={onPreviewImage} />
			</div>
		</Row>
	);
}

/** One row of the `async-result` card: a job id + optional kind/label/duration,
 *  plus the produced video for `agnes-video` jobs (the completion row is where
 *  a background generation becomes watchable). */
interface AsyncResultJobRow {
	jobId?: string;
	type?: "bash" | "task" | "agnes-video";
	label?: string;
	durationMs?: number;
	videoUrl?: string;
}

/** Async-job rows carried by an `async-result` custom message (single job on
 *  older frames, `jobs[]` on batched ones). */
function asyncResultJobs(details: unknown): AsyncResultJobRow[] {
	if (details === null || typeof details !== "object") return [{}];
	const jobs = "jobs" in details && Array.isArray(details.jobs) ? details.jobs : undefined;
	if (jobs && jobs.length > 0) return jobs as AsyncResultJobRow[];
	const one: AsyncResultJobRow = {};
	if ("jobId" in details && typeof details.jobId === "string") one.jobId = details.jobId;
	if ("label" in details && typeof details.label === "string") one.label = details.label;
	if ("durationMs" in details && typeof details.durationMs === "number") one.durationMs = details.durationMs;
	if ("type" in details && (details.type === "bash" || details.type === "task" || details.type === "agnes-video")) {
		one.type = details.type;
	}
	if ("videoUrl" in details && typeof details.videoUrl === "string") one.videoUrl = details.videoUrl;
	return [one];
}

const EntryRow = memo(function EntryRow({
	entry,
	results,
	active,
	host,
	onOpenBot,
	roomAvatar,
	roomSpeakerTint,
	userGutter,
	agentGutter,
	userPlain = false,
	collapseLongUserMessages = false,
	streamingLast = false,
	disableReplyGuide = false,
	working = false,
	roundDuration,
	toolPolicy,
	foldHeader,
	textOnly = false,
	settledReasoningPreview = true,
	suppressThinking = false,
	showTokenUsage = false,
	usageHere = false,
	smoothStreaming = true,
	taskCardStyle = "swarm",
	artifacts,
	turnFiles,
	presented,
	sources,
	thinkingLevel,
	roundModels,
	onQuote,
	onJumpToMessage,
	onEdit,
	onRetry,
	onRevert,
	onFork,
	onSpeak,
	onSaveImage,
	onPreviewImage,
	onOpenCompaction,
	compactionOpen = false,
	onCloseCompaction,
	parentSessionLabel,
	onOpenParentSession,
	advisorOpen = false,
	onToggleAdvisor,
	speaking,
	onStopSpeak,
	retryTarget,
	botChat = false,
	directRoom = false,
	reactionKey,
	serverReactions,
	onToggleReaction,
	unread = false,
	ircContinued = false,
	roomChainPrev = false,
	roomChainNext = false,
	renderTranscriptNode,
	renderMcpApp,
	errorAttempt,
	widgetRevisions,
	supersededUiBlocks,
	canAutoRepairWidget,
}: EntryRowProps): ReactNode {
	const row = ((): ReactNode => {
		switch (entry.type) {
			case "message": {
				const msg = entry.message;
				// Live custom messages (advisor cards, async-job results, IRC
				// relay) ride the message seam with a custom role and render as
				// the same card a persisted `custom_message` entry does.
				const custom = readLiveCustomMessage(msg);
				if (custom) {
					return renderCustomMessage({
						customType: custom.customType,
						content: custom.content,
						details: custom.details,
						display: custom.display,
						timestamp: new Date(custom.timestamp).toISOString(),
						onPreviewImage,
						advisorOpen,
						onToggleAdvisor: onToggleAdvisor ? () => onToggleAdvisor(advisorKeyOf(entry)) : undefined,
						ircContinued,
						roomAvatar,
						roomSpeakerTint,
						onOpenBot,
						roomChainPrev,
						roomChainNext,
					});
				}
				// A turn that produced no reply at all is a fact about the request, not
				// something the agent said. Rendered as an assistant row it took the orb
				// and the reply's alignment, so it read as the model's own output — both
				// reference implementations keep errors out of the message stream for
				// the same reason: there is nothing here to attribute to the agent.
				// Checked before the role switch so it needs no block-scoped case.
				if (msg.role === "assistant" && msg.stopReason === "error" && !hasTextBlock(msg.content)) {
					return (
						<Row kind="custom" id={entry.id} gutter="" title={entry.timestamp}>
							<TurnErrorBody kind="error" raw={msg.errorMessage} attempt={errorAttempt} />
						</Row>
					);
				}
				switch (msg.role) {
					case "user": {
						// #W220: a bot-message delivery renders as the centered
						// received capsule alone in the bot lane. The capsule IS
						// the arrival mark, so the row's own 未读 tag would double
						// it — suppressed here (the timestamp below still shows).
						const isBotMessageRow =
							botChat && normalizeDisplayContexts(msg.displayContext).some(c => c.kind === "bot-message");
						// Capsule-only rows ride a custom (event-line) Row so the
						// pill centers across the full timeline width like the
						// sender-side marker, instead of sitting in the user
						// bubble column. Message actions (quote/edit/retry/…)
						// belong to the DM transcript the capsule opens.
						if (isBotMessageRow) {
							return (
								<Row kind="custom" id={entry.id} gutter="" botChat={botChat}>
									<UserMsgContent
										content={msg.content}
										displayContext={msg.displayContext}
										botChat={botChat}
										plain={userPlain}
										collapse={collapseLongUserMessages}
										onJumpToMessage={onJumpToMessage}
										onPreviewImage={onPreviewImage}
										host={host}
										onOpenBot={onOpenBot}
									/>
								</Row>
							);
						}
						return (
							<Row
								kind="user"
								id={entry.id}
								gutter={userGutter ?? t("settings.host")}
								title={entry.timestamp}
								turnStart
								onQuote={onQuote}
								onJumpToMessage={onJumpToMessage}
								onEdit={onEdit}
								onRetry={onRetry}
								onRevert={onRevert}
								onFork={onFork}
								botChat={botChat}
								directRoom={directRoom}
								reactionKey={reactionKey}
								serverReactions={serverReactions}
								onToggleReaction={onToggleReaction}
								unread={unread}
								quoteText={msgText(msg)}
							>
								<UserMsgContent
									content={msg.content}
									displayContext={msg.displayContext}
									botChat={botChat}
									plain={userPlain}
									collapse={collapseLongUserMessages}
									onJumpToMessage={onJumpToMessage}
									onPreviewImage={onPreviewImage}
									host={host}
									onOpenBot={onOpenBot}
								/>
							</Row>
						);
					}
					case "assistant": {
						// W525: a work message whose blocks all render nothing under the
						// activity policy (tool-only / whitespace-only text under hidden
						// bot tool activity, thought folded into its ThinkingGroup) is
						// dropped entirely — no empty bubble, no orphan bot-chat clock.
						// A row owning a real gutter avatar keeps its row so the turn's
						// orb is not lost in hosts that paint per-row avatars.
						const failedHere = !streamingLast && (msg.stopReason === "error" || msg.stopReason === "aborted");
						const usageRowVisible =
							showTokenUsage && usageHere && !streamingLast && !failedHere && showsTurnUsage(msg);
						const visibleBody = hasVisibleAssistantBody(msg, {
							results,
							active,
							textOnly,
							suppressThinking,
							pending: streamingLast,
							toolPolicy,
							roundDuration,
							showTokenUsage,
							usageHere,
							artifacts,
							turnFiles,
							presented,
							sources,
						});
						if (!visibleBody && !agentGutter) return null;
						const isSpokenReply = hasTextBlock(msg.content) && msg.stopReason !== "toolUse";
						const clock = formatRowClock(entry.timestamp);
						return (
							<Row
								kind="assistant"
								id={entry.id}
								gutter={agentGutter ?? t("settings.agent")}
								title={entry.timestamp}
								botClock={!usageRowVisible && isSpokenReply}
								onQuote={onQuote}
								onJumpToMessage={onJumpToMessage}
								onRetry={onRetry}
								onFork={onFork}
								onSpeak={onSpeak}
								onSaveImage={onSaveImage}
								speaking={speaking}
								onStopSpeak={onStopSpeak}
								botChat={botChat}
								directRoom={directRoom}
								messageActions={isSpokenReply}
								reactionKey={reactionKey}
								serverReactions={serverReactions}
								onToggleReaction={onToggleReaction}
								quoteText={msgText(msg)}
								retryTarget={retryTarget}
								replyGuide={!streamingLast && !disableReplyGuide}
							>
								{foldHeader}
								<AssistantBody
									message={msg}
									results={results}
									active={active}
									pending={streamingLast}
									working={working}
									roundDuration={roundDuration}
									host={host}
									toolPolicy={toolPolicy}
									textOnly={textOnly}
									settledReasoningPreview={settledReasoningPreview}
									suppressThinking={suppressThinking}
									showTokenUsage={showTokenUsage}
									usageHere={usageHere}
									botTime={
										botChat && usageRowVisible && clock ? { text: clock, iso: entry.timestamp } : undefined
									}
									smoothStreaming={smoothStreaming}
									taskCardStyle={taskCardStyle}
									artifacts={artifacts}
									turnFiles={turnFiles}
									presented={presented}
									sources={sources}
									thinkingLevel={thinkingLevel}
									roundModels={roundModels}
									onPreviewImage={onPreviewImage}
									renderMcpApp={renderMcpApp}
									errorAttempt={errorAttempt}
									onOpenBot={onOpenBot}
									widgetRevisions={widgetRevisions}
									supersededUiBlocks={supersededUiBlocks}
									canAutoRepairWidget={canAutoRepairWidget}
								/>
							</Row>
						);
					}
					case "bashExecution":
						// User-initiated shell command (! / !! composer parity): the
						// daemon streams the bashExecution message as a wire entry.
						return (
							<Row kind="bash" gutter="&gt;_" title={entry.timestamp}>
								<BashCard message={msg as import("@musepi/pi-wire").BashExecutionMessage} />
							</Row>
						);
					default:
						// toolResult entries are consumed via pairing; developer & unknown roles skipped
						return null;
				}
			}
			case "custom_message":
				return renderCustomMessage({
					id: entry.id,
					customType: entry.customType,
					content: entry.content,
					details: entry.details,
					display: entry.display,
					timestamp: entry.timestamp,
					onPreviewImage,
					advisorOpen,
					onToggleAdvisor: onToggleAdvisor ? () => onToggleAdvisor(advisorKeyOf(entry)) : undefined,
					ircContinued,
					roomAvatar,
					roomSpeakerTint,
					onOpenBot,
					roomChainPrev,
					roomChainNext,
					// Group and DM room bot lines carry quote / swipe-to-reply (reaction
					// controls stay gated off for `kind="custom"` and `directRoom`).
					botChat,
					directRoom,
					unread,
					onQuote,
					onSpeak: directRoom ? onSpeak : undefined,
					onSaveImage: directRoom ? onSaveImage : undefined,
					speaking: directRoom ? speaking : undefined,
					onStopSpeak: directRoom ? onStopSpeak : undefined,
				});
			case "compaction":
				return (
					<CompactionCard
						entry={entry}
						open={compactionOpen}
						onOpen={onOpenCompaction}
						onClose={onCloseCompaction}
					/>
				);
			case "branch_summary":
				return <BranchSummaryDivider summary={entry.summary} />;
			case "custom": {
				const forkData = readForkBoundaryData(entry);
				if (!forkData) return null;
				return (
					<ForkBoundaryCard
						data={forkData}
						fallbackParentLabel={parentSessionLabel}
						onOpenParentSession={onOpenParentSession}
					/>
				);
			}
			case "model_change":
				// No marker row: the composer's model selector shows the live
				// model, and mid-session switches are just noise in the flow
				// (same treatment as thinking_level_change).
				return null;
			case "thinking_level_change":
				// No marker row: the composer's thinking chip (ChatView) derives
				// the live level from these entries, so a transcript marker is
				// redundant noise — keep model_change (informative) visible.
				return null;
			default:
				// unknown entry types from newer hosts — skip tolerantly
				return null;
		}
	})();
	// No row → no wrapper: daemon-internal bookkeeping entries (tool execution
	// markers, session exit) and the marker-less model/thinking switches must
	// not leave a blank `.tr-entry` line in the transcript.
	if (row == null) return null;
	const kind = transcriptNodeKind(entry);
	// Passive compat slot-host dispatch: when the GUI does not inject
	// renderTranscriptNode (client-core standalone / served compat page),
	// fall back to the daemon-hosted extension registry that the serve
	// entry's compat script populated on window.MusePiCompatHost. Peers in
	// a plain browser have no such registry — built-in rendering stays.
	const compat = renderTranscriptNode ?? compatHostRenderer(kind);
	return (
		<div data-entry-kind={kind} data-entry-id={entry.id} className="tr-entry">
			{compat ? compat({ entry, kind, children: row }) : row}
		</div>
	);
}, entryRowEqual);

export const Transcript = memo(function Transcript(props: TranscriptProps): ReactNode {
	const {
		entries,
		branchEntries,
		structureRev,
		stream,
		streamDone,
		activeTools,
		working,
		roundDurations,
		thinkingLevel,
		tailAvatar,
		roomAvatar,
		roomSpeakerTint,
		tailBadge,
		tailDetail,
		approvals = 0,
		paused = false,
		onOpenTrace,
		compact,
		host,
		userGutter,
		agentGutter,
		emptySlot,
		userPlain = false,
		collapseLongUserMessages = false,
		defaultRoundFoldExpanded = false,
		toolCallSummary = true,
		stickyUserPrompt = false,
		disableReplyGuide = false,
		smoothStreaming = true,
		taskCardStyle = "swarm",
		hideToolActivity = false,
		hideBotToolActivity,
		lane = "workbench",
		botChat = false,
		directRoom = false,
		serverReactions,
		onToggleReaction,
		messageLayout = "flat",
		messageWidth,
		showThinking,
		liveActivityRows = 0,
		sessionKey,
		showTokenUsage = false,
		collapseCompacted = false,
		colorBlind = false,
		onQuote,
		onJumpToMessage,
		onEdit,
		onRetry,
		onRevert,
		onFork,
		onOpenCompaction,
		openCompactionEntryId = null,
		onCloseCompaction,
		onLoadOlder,
		loadingOlder = false,
		historyBlocked = false,
		anchorCtlRef,
		jumpRequest = null,
		registerComposerInsetReader,
		onSpeak,
		onSaveImage,
		onEditImage,
		onOpenImage,
		onOpenImageInPanel,
		speakingId,
		onStopSpeak,
		branchInfo,
		parentSession,
		onOpenParentSession,
		renderTranscriptNode,
		renderMcpApp,
	} = props;
	// Content upserts replace the entries array without changing list shape.
	// Hosts that pass structureRev keep topology memos quiet across tokens;
	// hosts that omit it keep the previous entries-identity dependency.
	// Result bodies are content, not topology, so the results map keys on
	// `entries` and still refreshes when a toolResult upserts in place.
	const topologyKey = structureRev ?? entries;
	const entriesRef = useRef(entries);
	entriesRef.current = entries;
	const branchEntriesRef = useRef(branchEntries);
	branchEntriesRef.current = branchEntries;

	// Transcript-reading preferences (Settings → 聊天 → 会话): work-details
	// mode, collapse timing, and folded replies. Read here rather than
	// forwarded by every host (the transcript owns its renderer-local prefs —
	// mermaid mode reads the same way) and re-read on the companion settings
	// event, because localStorage events do not fire in the writing document.
	// The default reading is exactly the pre-preference transcript.
	const [policy, setPolicy] = useState<TranscriptPresentationPolicy>(transcriptPresentationPolicy);
	useEffect(() => {
		const onChanged = (): void => setPolicy(transcriptPresentationPolicy());
		window.addEventListener(TRANSCRIPT_PREFS_CHANGED_EVENT, onChanged);
		return () => window.removeEventListener(TRANSCRIPT_PREFS_CHANGED_EVENT, onChanged);
	}, []);

	// Assistant-prose `@mention` chips dispatch here (Markdown DOM pass);
	// route them through the same opener user-message chips use (#W375).
	const onOpenBotProp = props.onOpenBot;
	useEffect(() => {
		if (!onOpenBotProp) return;
		const onMention = (event: Event): void => {
			const name = (event as CustomEvent<{ name?: unknown }>).detail?.name;
			if (typeof name === "string" && name) onOpenBotProp(name);
		};
		window.addEventListener("musepi-open-bot-mention", onMention);
		return () => window.removeEventListener("musepi-open-bot-mention", onMention);
	}, [onOpenBotProp]);

	const resultsCacheRef = useRef<{
		sealedLen: number;
		firstObj: unknown;
		lastSealedObj: unknown;
		map: Map<string, ToolResultMessage>;
		omittedIds: Map<string, string>;
	} | null>(null);
	const { results, omittedResultIds } = useMemo(() => {
		const len = entries.length;
		const sealedTarget = len > 0 ? len - 1 : 0;
		const prev = resultsCacheRef.current;
		// When any prior toolResult carried an omission marker, skip the
		// append-only reuse path so an in-place payload restore anywhere in
		// the window refreshes `results` immediately.
		const canReuse =
			prev !== null &&
			prev.omittedIds.size === 0 &&
			prev.sealedLen <= sealedTarget &&
			(prev.sealedLen === 0 || (prev.firstObj === entries[0] && prev.lastSealedObj === entries[prev.sealedLen - 1]));
		let sealedMap = canReuse ? prev.map : new Map<string, ToolResultMessage>();
		let sealedOmitted = canReuse ? prev.omittedIds : new Map<string, string>();
		const sealedStart = canReuse ? prev.sealedLen : 0;
		let mutatedSealed = !canReuse;
		let mutatedOmitted = !canReuse;
		for (let i = sealedStart; i < sealedTarget; i++) {
			const entry = entries[i];
			if (entry?.type === "message" && entry.message.role === "toolResult") {
				if (!mutatedSealed) {
					sealedMap = new Map(sealedMap);
					mutatedSealed = true;
				}
				sealedMap.set(entry.message.toolCallId, entry.message);
				if (omittedEntryIdsForRow(entry, EMPTY_OMITTED_RESULT_IDS).length > 0) {
					if (!mutatedOmitted) {
						sealedOmitted = new Map(sealedOmitted);
						mutatedOmitted = true;
					}
					sealedOmitted.set(entry.message.toolCallId, entry.id);
				}
			}
		}
		resultsCacheRef.current = {
			sealedLen: sealedTarget,
			firstObj: sealedTarget > 0 ? entries[0] : undefined,
			lastSealedObj: sealedTarget > 0 ? entries[sealedTarget - 1] : undefined,
			map: sealedMap,
			omittedIds: sealedOmitted,
		};
		if (len > sealedTarget) {
			const tail = entries[sealedTarget];
			if (tail?.type === "message" && tail.message.role === "toolResult") {
				const withTail = new Map(sealedMap);
				withTail.set(tail.message.toolCallId, tail.message);
				if (omittedEntryIdsForRow(tail, EMPTY_OMITTED_RESULT_IDS).length > 0) {
					const withTailOmitted = new Map(sealedOmitted);
					withTailOmitted.set(tail.message.toolCallId, tail.id);
					return { results: withTail, omittedResultIds: withTailOmitted };
				}
				return { results: withTail, omittedResultIds: sealedOmitted };
			}
		}
		return { results: sealedMap, omittedResultIds: sealedOmitted };
	}, [entries]);

	// For every assistant reply, the USER message that produced it — the
	// retry action truncates to that message and re-sends it. Built over
	// the FULL entries (not the windowed slice): a reply whose user message
	// scrolled out of the window still retries correctly.
	/** One resolved answer for every tool row: cards hidden, summaries on/off,
	 *  failures always kept. Each lane reads its own switch; the bot lane's
	 *  default is hidden. */
	const toolPolicy = useMemo(
		() => toolActivityPolicy({ hideToolActivity, hideBotToolActivity, toolCallSummary }, lane),
		[hideToolActivity, hideBotToolActivity, toolCallSummary, lane],
	);

	const retryCacheRef = useRef<{
		sealedLen: number;
		firstObj: unknown;
		lastSealedObj: unknown;
		lastUser: { id: string; text: string } | null;
		map: Map<string, { id: string; text: string }>;
	} | null>(null);
	const retryTargets = useMemo(() => {
		const list = entriesRef.current;
		const len = list.length;
		const sealedTarget = len > 0 ? len - 1 : 0;
		const prev = retryCacheRef.current;
		const canReuse =
			prev !== null &&
			prev.sealedLen <= sealedTarget &&
			(prev.sealedLen === 0 || (prev.firstObj === list[0] && prev.lastSealedObj === list[prev.sealedLen - 1]));
		let sealedMap = canReuse ? prev.map : new Map<string, { id: string; text: string }>();
		let lastUser = canReuse ? prev.lastUser : null;
		let mutatedSealed = !canReuse;
		for (let i = canReuse ? prev.sealedLen : 0; i < sealedTarget; i++) {
			const entry = list[i];
			if (entry?.type !== "message") continue;
			if (entry.message.role === "user") {
				lastUser = { id: entry.id, text: msgText(entry.message) };
			} else if (entry.message.role === "assistant" && lastUser) {
				if (!mutatedSealed) {
					sealedMap = new Map(sealedMap);
					mutatedSealed = true;
				}
				sealedMap.set(entry.id, lastUser);
			}
		}
		retryCacheRef.current = {
			sealedLen: sealedTarget,
			firstObj: sealedTarget > 0 ? list[0] : undefined,
			lastSealedObj: sealedTarget > 0 ? list[sealedTarget - 1] : undefined,
			lastUser,
			map: sealedMap,
		};
		if (len > sealedTarget) {
			const tail = list[sealedTarget];
			if (tail?.type === "message" && tail.message.role === "assistant" && lastUser) {
				const withTail = new Map(sealedMap);
				withTail.set(tail.id, lastUser);
				return withTail;
			}
		}
		return sealedMap;
	}, [topologyKey]);

	// ── Layer-1 branch topology (session-tree nav) ─────────────────────
	// Children index over the FULL entries by parentId (wire seam tags it
	// on message_start). Only built when the caller provides branchInfo —
	// plain linear consumers pay nothing.
	const branchChildren = useMemo(() => {
		const map = new Map<string, SessionEntry[]>();
		if (!branchInfo) return map;
		for (const entry of branchEntriesRef.current ?? entriesRef.current) {
			// 分叉条只数会话分叉(message);custom 簿记/展示卡保留直接父链,
			// 后 parent 到最近 message 祖先,计入会让每条消息都亮"2 个分支"。
			if (!isBranchFormingEntry(entry)) continue;
			const pid = entry.parentId ?? "";
			if (!pid) continue;
			const bucket = map.get(pid);
			if (bucket) bucket.push(entry);
			else map.set(pid, [entry]);
		}
		return map;
	}, [topologyKey, branchInfo]);
	// Short label for a branch-switch button (first text line of a message).
	const entryLabelOf = useCallback((e: SessionEntry): string => {
		if (e.type !== "message") return e.type;
		const m = e.message as { role?: string; content?: unknown };
		const blocks = Array.isArray(m.content) ? (m.content as Array<{ type?: string; text?: string }>) : [];
		const text =
			typeof m.content === "string"
				? m.content
				: blocks
						.filter(b => b?.type === "text")
						.map(b => b.text ?? "")
						.join(" ");
		return text.replace(/\s+/g, " ").trim().slice(0, 60);
	}, []);
	// Which child of `parentId` lies on the active path: prefer the kid whose
	// id is IN the active path set — "last child in entry order" is only right
	// while the newest branch is active; after switching back to an older
	// sibling the highlight must follow the path, not the append order (user
	// report 2026-10-01: highlight stayed on the newer sibling after switching
	// back to the rolled-back branch).
	const activeChildOf = useCallback(
		(parentId: string): string | null => {
			const kids = branchChildren.get(parentId);
			if (!kids || kids.length === 0) return null;
			const onPath = branchInfo?.activePathIds ? kids.find(k => branchInfo.activePathIds.has(k.id)) : undefined;
			return (onPath ?? kids[kids.length - 1]!).id;
		},
		[branchChildren, branchInfo?.activePathIds],
	);

	// Turn-final surfaces (本轮文件/来源卡片展示在最底部): a turn spans
	// multiple assistant messages (one per agent step), so everything the turn
	// produced aggregates across ALL of them and renders once, under the
	// turn's FINAL assistant message. Keyed by the final message's entry id;
	// built over the full entries (window-safe). Turns without a surface are
	// omitted so untouched rows keep their memo (undefined prop = no cards) —
	// only settled results count (finalArtifacts' completed gate).
	// The trailing (still-live) turn is withheld while the agent is working:
	// its "final" message is just the latest settled step, so the card would
	// render mid-turn and keep moving/growing under each new step. Per-edit
	// diffs already show live on the tool cards; the aggregate is an
	// end-of-turn summary (opencode's turn-diff row emits only once the turn
	// ends, running turns excluded) and appears when the turn settles.
	const turnSurfacesByFinal = useMemo(() => {
		const artifacts = new Map<string, FileCardItem[]>();
		const files = new Map<string, TurnFileChange[]>();
		const sources = new Map<string, TurnSources>();
		const presented = new Map<string, PresentedFile[]>();
		const resultOf = (id: string) => results.get(id);
		let turn: AssistantMessage[] = [];
		let finalId: string | null = null;
		let delivered: PresentedFile[] = [];
		const flush = (emit = true): void => {
			if (emit && finalId !== null && turn.length > 0) {
				const blocks = turn.flatMap(m => m.content);
				const produced = finalArtifacts(blocks, id => {
					const r = results.get(id);
					return r !== undefined && r.isError !== true;
				});
				if (produced.length > 0) artifacts.set(finalId, produced);
				const changed = collectTurnFiles(blocks, resultOf);
				if (changed.length > 0) files.set(finalId, changed);
				const browsed = collectTurnSources(blocks, resultOf);
				if (browsed.pages.length > 0) sources.set(finalId, browsed);
				// A durable declaration is authoritative; transcripts from before it
				// existed still aggregate the successful `present` tool results.
				const declared =
					delivered.length > 0 ? mergePresentedFiles(delivered) : collectTurnPresented(blocks, resultOf);
				if (declared.length > 0) presented.set(finalId, declared);
			}
			turn = [];
			finalId = null;
			delivered = [];
		};
		for (const entry of entries) {
			if (entry.type === "custom") {
				const files = presentedEntryFiles(entry);
				if (files.length > 0) delivered.push(...files);
				continue;
			}
			if (entry.type !== "message") continue;
			const m = entry.message;
			if (m.role === "user") {
				flush();
			} else if (m.role === "assistant") {
				turn.push(m);
				finalId = entry.id;
			}
		}
		flush(!working);
		return { artifacts, files, sources, presented };
	}, [topologyKey, entries, entries.length, results, working]);
	const turnArtifactsByFinal = turnSurfacesByFinal.artifacts;
	const artifactRevisions = useMemo(() => computeArtifactRevisions(entries), [topologyKey, entries, entries.length]);
	// Track widget calls observed while a turn is actively running so opening
	// an old historical session never fires an automatic repair turn.
	const liveWidgetCallsRef = useRef<{ sessionKey: string | undefined; ids: Set<string> }>({
		sessionKey,
		ids: new Set(),
	});
	if (liveWidgetCallsRef.current.sessionKey !== sessionKey) {
		liveWidgetCallsRef.current = { sessionKey, ids: new Set() };
	}
	if (working) {
		const recordSubWidgets = (details: unknown): void => {
			if (!details || typeof details !== "object") return;
			const subs = (details as { subCalls?: unknown }).subCalls;
			if (!Array.isArray(subs)) return;
			for (const rawSub of subs) {
				if (!rawSub || typeof rawSub !== "object") continue;
				const sub = rawSub as { name?: unknown; toolCallId?: unknown };
				if (sub.name === "widget" && typeof sub.toolCallId === "string" && sub.toolCallId) {
					liveWidgetCallsRef.current.ids.add(sub.toolCallId);
				}
			}
		};
		for (const activeTool of activeTools.values()) {
			if (activeTool.toolName === "widget") liveWidgetCallsRef.current.ids.add(activeTool.toolCallId);
			else if (activeTool.toolName === "run_code") {
				const pr = activeTool.partialResult;
				if (pr && typeof pr === "object" && "details" in pr) {
					recordSubWidgets((pr as { details?: unknown }).details);
				}
			}
		}
		for (let i = entries.length - 1; i >= 0; i -= 1) {
			const e = entries[i];
			if (e?.type !== "message") continue;
			if (e.message.role === "user") break;
			if (e.message.role === "assistant") {
				for (const block of e.message.content) {
					if (block.type === "toolCall" && block.name === "widget") {
						liveWidgetCallsRef.current.ids.add(block.id);
					} else if (block.type === "toolCall" && block.name === "run_code") {
						recordSubWidgets(results.get(block.id)?.details);
					}
				}
			}
		}
	}
	const canAutoRepairWidget = useCallback(
		(toolCallId: string): boolean => liveWidgetCallsRef.current.ids.has(toolCallId),
		[],
	);

	// display.collapseCompacted parity: fold everything before the FIRST
	// compaction divider behind a toggle row ("show pre-compaction
	// history"). Virtualization renders the folded prefix as zero-height
	// rows (estimate 0), so the compaction fold costs no DOM.
	const [compactedOpen, setCompactedOpen] = useState(false);
	// Completed-round folds: per-round toggle state, keyed by the round's
	// user-message ENTRY ID (stable across history prepends). The map stores
	// the reader's ABSOLUTE open/closed choice so a default that moves with
	// the round's state (running → open, deferred → open, history → global
	// default) never inverts it. Rounds the reader never touched follow the
	// default (`foldOpenOf`).
	const [roundFoldStates, setRoundFoldStates] = useState<ReadonlyMap<string, boolean>>(() =>
		readFoldStates(sessionKey ?? "", defaultRoundFoldExpanded && !toolPolicy.hidden),
	);
	/** Epoch-ms until which virtualizer measure compensation stays off
	 *  (prepend anchor-restore window). 0 = inactive. */
	const sizeAdjustSuppressUntilRef = useRef(0);
	/** A disclosure hold owns the viewport while it corrects: the bottom pin and
	 *  the virtualizer's own compensation both stand down until it ends. */
	const holdActiveRef = useRef(false);
	/** Stop the virtualizer's per-frame scroll compensation while a fold or run
	 *  track animates, then measure once. Without this the track's height change
	 *  and the compensation fight each frame. */
	const markFoldTransition = useCallback((): void => {
		sizeAdjustSuppressUntilRef.current = Math.max(
			sizeAdjustSuppressUntilRef.current,
			Date.now() + FOLD_TRANSITION_MS,
		);
		// No re-measure to schedule: rows keep their natural height under the window,
		// so a fold that changes a row's height only moves the rows below it, and the
		// scroll-anchor hold (below) is what keeps the reading position.
	}, []);
	/** The hold currently owning the viewport: one per transcript, whichever
	 *  disclosure started last. A second toggle releases the first rather than
	 *  letting two loops correct the same scroller. */
	const disclosureHoldRef = useRef<HeldScroll | null>(null);
	/**
	 * Kimi parity for every disclosure header (`TurnFold.toggle` and
	 * `ActivityRun.toggle` both call `pinScroll(headEl)`): hold the CLICKED row's
	 * viewport offset across the height animation AND the re-measure that
	 * follows it, in both directions, whatever the click position.
	 */
	const beginHold = useCallback((head: HTMLElement | null): void => {
		disclosureHoldRef.current?.stop();
		disclosureHoldRef.current = null;
		const scroller = scrollerRef.current;
		if (head === null || scroller === null) return;
		// The disclosure re-renders this row, so the clicked node may be replaced.
		// `locate` re-resolves it by its own data key, which is the same identity
		// the virtualizer and the run/fold state use.
		const key = head.getAttribute("data-hold-key") ?? "";
		const locate = (): HTMLElement | null => {
			if (head.isConnected) return head;
			if (key === "") return null;
			return scroller.querySelector<HTMLElement>(`[data-hold-key="${key}"]`);
		};
		disclosureHoldRef.current = holdRowPosition(scroller, locate, {
			// While held, the bottom pin stands down: re-sticking to the tail is
			// exactly what would carry the clicked line out of the pane.
			onStart: () => {
				holdActiveRef.current = true;
			},
			onStop: () => {
				holdActiveRef.current = false;
			},
			// Our own correction must not read as the reader scrolling, or the
			// follow intent flips and the next tail-ward growth stops sticking.
			onCorrect: () => {
				programmaticScrollRef.current = true;
				lastObservedScrollTopRef.current = scroller.scrollTop;
			},
		});
	}, []);
	const toggleFold = useCallback(
		(key: string, open: boolean, head: HTMLElement | null): void => {
			markFoldTransition();
			// Kimi parity (`TurnFold.toggle` → `pinScroll(headEl)`): the 活动 header
			// keeps its viewport offset across BOTH directions, so a fold opening or
			// closing under the reader does not carry the line they clicked away.
			beginHold(head);
			setRoundFoldStates(prev => {
				const next = new Map(prev);
				// Absolute state, not a deviation: the default moves with the
				// round, and storing only "differs from it" would invert the
				// reader's choice on the next transition.
				next.set(key, open);
				// Persist per session: a reader returning to a session expects the
				// folds as they left them, and a restored reading position inside an
				// open fold depends on it. Best-effort — storage unavailable (private
				// mode, quota) must not break the toggle.
				writeFoldStates(sessionKey ?? "", next);
				return next;
			});
		},
		[sessionKey, beginHold],
	);
	// Advisor-card expansion, stored at the transcript level keyed by the
	// ENTRY ID (falling back to the entry timestamp): rows unmount once the
	// virtualizer scrolls them out of its overscan window, and the card's own
	// useState reset the manual expansion when the row remounted. Same
	// entry-id-keyed transcript-level shape as the fold open states:
	// auto-collapse applies at row mount; the user's toggle wins from then on.
	const [advisorOpenIds, setAdvisorOpenIds] = useState<ReadonlySet<string>>(() => new Set());
	const toggleAdvisorOpen = useCallback((key: string): void => {
		setAdvisorOpenIds(prev => {
			const next = new Set(prev);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});
	}, []);
	// Image preview lightbox: full-size view of clicked message images
	// (all images of the message form the gallery).
	const [previewImg, setPreviewImg] = useState<{
		items: { src: string; alt: string; localPath?: string }[];
		/** Null while the WAAPI close flight plays (items/originRect kept). */
		index: number | null;
		/** The clicked thumbnail, for the one-take open/close. */
		originEl: HTMLElement | null;
		/** WAAPI fallback rect when View Transitions are unavailable. */
		originRect: { left: number; top: number; width: number; height: number } | null;
	} | null>(null);
	const previewImgRef = useRef(previewImg);
	previewImgRef.current = previewImg;
	const openPreview = useCallback(
		(images: { src: string; alt: string; localPath?: string }[], index: number, el?: HTMLElement | null) => {
			const picked = images[index];
			if (picked && onOpenImage?.(picked, el) === true) return;
			const vt = sharedSurfaceTransitionAllowed();
			const next = {
				items: images,
				index,
				originEl: el ?? null,
				originRect: vt ? null : (el?.getBoundingClientRect() ?? null),
			};
			if (el && vt) morphSurfaceFrom(el, "transcript-image", () => setPreviewImg(next), { surfaceOnly: true });
			else setPreviewImg(next);
		},
		[onOpenImage],
	);
	const closePreview = useCallback(() => {
		const prev = previewImgRef.current;
		if (!prev || prev.index === null) return;
		const stage = document.querySelector<HTMLElement>("[data-image-stage]");
		const origin = prev.originEl?.isConnected ? prev.originEl : null;
		if (stage && origin && sharedSurfaceTransitionAllowed()) {
			// Restore the origin BEFORE the new snapshot is captured so
			// `::view-transition-new(transcript-image)` snapshots the visible
			// thumbnail (the browser lifts the named origin out of the root
			// snapshot, so no duplicate ever shows behind the backdrop).
			morphSurfaceBack(
				stage,
				origin,
				"transcript-image",
				() => {
					unmarkImageOrigin(origin);
					setPreviewImg(null);
				},
				{
					surfaceOnly: true,
					onFinished: () => {
						unmarkImageOrigin();
					},
				},
			);
			return;
		}
		// Only the VT path needs the host to restore the origin here: with
		// no stage name the lightbox unmarks itself when its exit lands.
		if (sharedSurfaceTransitionAllowed()) unmarkImageOrigin();
		// Keep items + a freshly measured originRect so the lightbox's
		// WAAPI close flight can play (nulling the whole state here used
		// to starve it of the rect and degrade every non-VT close to a fade).
		const rect = prev.originEl?.isConnected ? prev.originEl.getBoundingClientRect() : prev.originRect;
		setPreviewImg({ ...prev, index: null, originRect: rect });
	}, []);
	// Preview → board is one continuous move: the stage rect becomes the
	// board's, and the lightbox leaves inside the same update (the old path
	// closed the lightbox first, which started a second transition and made
	// the two overlap).
	const editFromPreview = useCallback(
		(src: string) => {
			if (!onEditImage) return;
			const stage = document.querySelector<HTMLElement>("[data-image-stage]");
			const open = (): void => {
				setPreviewImg(null);
				onEditImage(src);
			};
			if (stage) {
				morphSurfaceFrom(stage, "sketch-stage", open, {
					surfaceOnly: true,
					onFinished: () => unmarkImageOrigin(),
				});
			} else {
				unmarkImageOrigin();
				open();
			}
		},
		[onEditImage],
	);
	const firstCompactionIdx = useMemo(
		() => (collapseCompacted ? entriesRef.current.findIndex(e => e.type === "compaction") : -1),
		[topologyKey, collapseCompacted],
	);
	const folding = collapseCompacted && !compactedOpen && firstCompactionIdx > 0;

	const rootRef = useRef<HTMLDivElement | null>(null);
	// Anchored chat quotes carried by the entries: the layer re-finds each
	// fragment in its source message body whenever a row mounts or changes.
	const quoteMarks = useMemo(() => collectQuoteMarks(entriesRef.current), [topologyKey]);
	// M1.3 scroll-anchor state machine (scroll-anchor.ts):
	// `following` is the user's scrolling INTENT — only real user input flips
	// it; programmatic stick-to-bottom writes and layout scroll events only
	// update the geometry ledger. `programmaticScrollRef` marks our own
	// scrollTop writes so the async scroll event classifies itself;
	// `intentRef` holds the wheel/touch/keyboard intent a commit must
	// reconcile BEFORE sticking (a wheel upscroll lands one frame ahead of
	// its scroll event — without the reconcile a streaming commit would
	// swallow it and yank the viewport back to the bottom).
	const followingRef = useRef(sessionKey ? readSessionScrollAnchor(sessionKey) === null : initialFollowing());
	const pendingSessionRestoreRef = useRef<{
		sessionKey: string;
		anchor: SessionScrollAnchor;
		retries: number;
	} | null>(null);
	const [followingUi, setFollowingUi] = useState(followingRef.current);
	const setFollowing = useCallback((next: boolean): void => {
		followingRef.current = next;
		setFollowingUi(next);
	}, []);
	const programmaticScrollRef = useRef(false);
	// Back-to-bottom visibility geometry: `following` is user INTENT and can
	// stay released while the pane no longer scrolls (a wheel-up over a
	// fitting pane releases intent synchronously and no scroll event ever
	// re-adjudicates it; fold collapses can then shrink the content below the
	// viewport). The button additionally requires the LIVE geometry — the
	// pane must actually be scrolled away from the bottom — synced on scroll
	// events, content resizes and bottom pins.
	const [scrolledAway, setScrolledAway] = useState(false);
	const updateScrolledAway = useCallback((m: TimelineScrollMetrics): void => {
		const away = !isAtBottom(m);
		setScrolledAway(prev => (prev === away ? prev : away));
	}, []);
	const syncScrolledAwayFromDom = useCallback((): void => {
		const sc = scrollerRef.current;
		if (!sc) return;
		updateScrolledAway({ scrollTop: sc.scrollTop, viewportHeight: sc.clientHeight, contentHeight: sc.scrollHeight });
	}, [updateScrolledAway]);
	// Back-to-bottom smooth scroll in flight: intermediate scroll events must
	// not be adjudicated as user upscrolls (they'd cancel the animation's
	// re-follow). Cleared on arrival (at bottom) or scrollend.
	const smoothScrollRef = useRef(false);
	const lastObservedScrollTopRef = useRef(0);
	const scrollIntentRef = useRef<TimelineUserScrollIntent | undefined>(undefined);
	const prevLenRef = useRef(entries.length);
	// Prepend detector: a length grow with a new head entry id. Prepends are
	// anchored by the CALLER's key-based anchor restore (anchorCtlRef), so the
	// virtualizer's own measure compensation is suppressed for a short window
	// — otherwise newly mounted rows above the viewport compensate AND the
	// restore re-anchors, shifting the landing twice.
	const prevHeadIdRef = useRef(entries[0]?.id);
	const sentinelRef = useRef<HTMLDivElement | null>(null);
	/** Session-open grace window (epoch ms): scroll events and content-change
	 *  reconciles inside it cannot release `following` (see the sessionKey
	 *  effect). 0 = grace inactive. */
	const openGraceUntilRef = useRef(0);

	// The scrolling host differs per consumer: the desktop GUI scrolls an
	// OUTER .gui-transcript (this component's .tr-root is expanded and
	// static there), the web shell scrolls .tr-root itself. Resolved in the
	// root's ref callback (below) — state, not just a ref, so the
	// virtualizer re-renders once the scroll element exists. Every
	// scroll-affecting path (lock tracking, bottom follow, virtualization)
	// must talk to the real scroller or it silently no-ops.
	const scrollerRef = useRef<HTMLElement | null>(null);
	const resolveScroller = useCallback((el: HTMLDivElement | null): void => {
		rootRef.current = el;
		const sc = el?.closest<HTMLElement>(".gui-transcript") ?? el ?? null;
		scrollerRef.current = sc;
		setScrollerEl(prev => (prev === sc ? prev : sc));
	}, []);

	// Scroll-edge feather for the immersive mobile shell. The hook writes
	// `data-top-scroll` / `data-bottom-scroll` only when the container really
	// overflows past that edge, so a short conversation keeps clean edges and a
	// long one dissolves into the header and the composer instead of being cut
	// by a hard line. Desktop never reads those attributes.
	useScrollShadow(scrollerRef);

	// In-flight round boundary: entries after the last user message while the
	// agent works. That span is never suppressed — watching the agent work IS
	// the transcript (user: 执行过程中活动应该都可见, 结束后才折叠进摘要行).
	// Without a user message there is no round to exempt, so the display
	// setting applies as before (the parity test pins that case).
	const liveFromIdx = useMemo(() => {
		if (!working) return Number.MAX_SAFE_INTEGER;
		const list = entriesRef.current;
		for (let i = list.length - 1; i >= 0; i--) {
			const e = list[i];
			if (e?.type === "message" && e.message.role === "user") return i + 1;
		}
		return Number.MAX_SAFE_INTEGER;
	}, [topologyKey, working]);
	// Optional tail trim for the in-flight span (0 = unlimited, the default):
	// a turn that runs for minutes streams a row per tool call and scrolls the
	// work away. Only that span qualifies — a settled turn belongs to its round
	// fold, and trimming it too would swap content under the fold's animation.
	// `liveTrimRevealed`: clicking the "⋯ 还有 N 行" indicator reveals the whole
	// span (the entries are all in memory; the trim is display-only), resetting
	// per round so the next turn trims again.
	const [liveTrimRevealed, setLiveTrimRevealed] = useState(false);
	useEffect(() => {
		setLiveTrimRevealed(false);
	}, [working, liveFromIdx]);
	// The trim plan itself is derived beside `renderRows` below: its units are
	// tool runs + standalone work rows (never a raw row count, which split
	// runs mid-way), so it needs the run derivation that lands later.

	// Session switch → restore a remembered viewport anchor when the reader
	// left mid-history, otherwise land on the latest message (see `sessionKey`).
	// Runs in layout effect so warm switches with loaded entries settle before
	// paint instead of flashing the bottom first.
	useLayoutEffect(() => {
		pinnedHeightRef.current = null;
		const remembered = sessionKey ? readSessionScrollAnchor(sessionKey) : null;
		if (remembered && sessionKey) {
			pendingSessionRestoreRef.current = { sessionKey, anchor: remembered, retries: 12 };
			setFollowing(false);
			scrollIntentRef.current = undefined;
			openGraceUntilRef.current = 0;
			return;
		}
		pendingSessionRestoreRef.current = null;
		setFollowing(true);
		scrollIntentRef.current = undefined;
		const el = scrollerRef.current;
		if (el) {
			programmaticScrollRef.current = true;
			el.scrollTop = el.scrollHeight;
			lastObservedScrollTopRef.current = el.scrollTop;
			syncScrolledAwayFromDom();
		}
		// Open grace: a fresh session's first second is measurement chaos —
		// fold derivation settles, rows measure in, the browser clamps
		// scrollTop as estimate→measure corrections land. Those unflagged
		// scroll events used to adjudicate as USER upscrolls (following went
		// false) and the transcript parked at its first rows instead of the
		// latest message. During the grace only explicit at-bottom landing
		// confirms follow; unfollow decisions are deferred. A final stick at
		// grace end guarantees the bottom landing even if no content change
		// re-triggers the follow effect.
		openGraceUntilRef.current = Date.now() + 1200;
		const graceTimer = setTimeout(() => {
			openGraceUntilRef.current = 0;
			const sc = scrollerRef.current;
			if (sc && followingRef.current) {
				programmaticScrollRef.current = true;
				sc.scrollTop = sc.scrollHeight;
				lastObservedScrollTopRef.current = sc.scrollTop;
				syncScrolledAwayFromDom();
			}
		}, 1250);
		return () => clearTimeout(graceTimer);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [sessionKey]);

	// Completed-round folds + M1 turn units, derived over the FULL loaded
	// list through the incremental per-round cache (turn-derive.ts): every
	// streamed frame only re-derives the in-flight round, never the whole
	// history (mem-bench: the old full-list build was ~200ms at 42k
	// entries). Result references are structurally shared — unchanged
	// frames return the previous arrays, so the memos below stay valid.
	// The derive cache is per-SESSION, not per-mount: the host remounts this
	// transcript on every switch, and a warm return (retained store, same
	// entry objects) should hit the spans from the last visit instead of a
	// full re-derive — the identity guards in turn-derive keep that safe
	// when entries were rebuilt meanwhile. Keyless mounts (side/subagent
	// views) keep a private cache so co-mounted views never share one.
	const fallbackDeriveCacheRef = useRef(createTurnDeriveCache());
	const deriveCache = sessionKey ? sessionDeriveCache(sessionKey) : fallbackDeriveCacheRef.current;
	const {
		folds,
		units: turnUnits,
		runs,
	} = useMemo(() => deriveTurns(entries, working, deriveCache, policy), [entries, working, deriveCache, policy]);
	// Frozen-total lookup: each turn's LAST assistant row → the turn-start ts
	// key the daemon/GUI recorders freeze the total under (one key space —
	// daemon-seeded snapshots and live GUI writes hit the same entry).
	const roundTimerKeys = useMemo(() => roundTimerKeyByRow(entries, turnUnits), [entries, turnUnits]);
	// Per-turn usage anchors: every round's final reply owns the usage footer,
	// including text-only rounds whose span produces no fold (foldSpan returns
	// null without tool/command work). Tool-only rounds fall back to their last
	// assistant row, matching the round-timer anchor.
	const usageAnchorRows = useMemo(() => {
		const rows = new Set<number>();
		// Proactive bot opening turns sit before the first user turn-start
		// (their kickoff is a hidden developer message). Anchor the final
		// pre-turn assistant reply so it keeps its model/duration/usage footer
		// even after later user turns arrive.
		const firstTurnStart = turnUnits[0]?.startIdx ?? entries.length;
		let preTurnReply = -1;
		let preTurnAssistant = -1;
		for (let i = 0; i < firstTurnStart; i++) {
			const e = entries[i];
			if (e?.type === "message" && e.message.role === "assistant") {
				preTurnAssistant = i;
				if (hasTextBlock(e.message.content)) preTurnReply = i;
			}
		}
		if (preTurnReply >= 0) rows.add(preTurnReply);
		else if (preTurnAssistant >= 0) rows.add(preTurnAssistant);
		for (const unit of turnUnits) {
			if (unit.replyIdx >= 0) {
				rows.add(unit.replyIdx);
				continue;
			}
			for (let i = unit.endIdx; i > unit.startIdx; i--) {
				const e = entries[i];
				if (e?.type === "message" && e.message.role === "assistant") {
					rows.add(i);
					break;
				}
			}
		}
		return rows;
	}, [entries, turnUnits]);

	// Completed-round fold OPEN-state keys are the round's user-message id
	// (fold.userId), NOT the entry index: history prepends shift absolute
	// indexes, and index keys silently dropped the user's fold deviations.
	const foldKeyOf = useCallback((f: RoundFold): string => f.userId ?? `idx:${f.startIdx}`, []);
	// Which surface owns a failed turn's reason. Computed once for the whole
	// transcript because the two writers of one failure — the assistant message and
	// the durable retry_failure row — are siblings here and neither can see the
	// other on its own.
	const errorPlan = useMemo(() => planErrorSurfaces(entries), [entries]);

	// Default open state: a grouping mode's header on the RUNNING round stays
	// open (the process is what the reader is watching), and a round whose
	// collapse is deferred by `next-input` stays open until the next prompt.
	// Per-round reader deviations still win either way.
	const foldDefaultOpenOf = useCallback(
		(f: RoundFold): boolean =>
			foldDefaultOpen(f, {
				working,
				lastEntryIdx: entries.length - 1,
				defaultExpanded: defaultRoundFoldExpanded,
				hideToolActivity: toolPolicy.hidden,
			}),
		[entries.length, working, defaultRoundFoldExpanded, toolPolicy.hidden],
	);
	const foldOpenOf = useCallback(
		(f: RoundFold): boolean => roundFoldStates.get(foldKeyOf(f)) ?? foldDefaultOpenOf(f),
		[roundFoldStates, foldDefaultOpenOf, foldKeyOf],
	);

	// W466: multiple reasoning blocks across a turn's model rounds collapse into
	// one compact expandable ThinkingGroup (`思考过程 ×N · 总耗时`). Only a turn
	// with more than one non-empty thought is grouped — a single thought keeps
	// the existing ThinkingBlock (its streaming auto-open/collapse lifecycle and
	// every existing single-thought contract stays intact). The grouped rows
	// stay in the DOM only through the group's body; the original message rows
	// hide their own `thinking` parts via `suppressThinking`.
	const thinkingGroups = useMemo((): {
		byAnchor: ReadonlyMap<number, ThinkingGroupData>;
		suppressed: ReadonlySet<number>;
	} => {
		const byAnchor = new Map<number, ThinkingGroupData>();
		const suppressed = new Set<number>();
		// Workbench displays reasoning and tool calls interleaved in strict
		// chronological order (AGY parity); only Bot Lane folds multi-round
		// thoughts into one summary card.
		if (showThinking === false || (lane !== "bot" && !botChat)) return { byAnchor, suppressed };
		let lastAssistantIdx = -1;
		entries.forEach((entry, idx) => {
			if (entry.type === "message" && entry.message.role === "assistant") lastAssistantIdx = idx;
		});
		let current: {
			firstIdx: number;
			entryIdxs: number[];
			items: ThinkingGroupItem[];
			totalMs: number;
			anyDuration: boolean;
			inProgress: boolean;
		} | null = null;
		const flush = (): void => {
			if (current === null) return;
			if (current.items.length > 1) {
				const group: ThinkingGroupData = {
					id: `thinking:${current.firstIdx}`,
					count: current.items.length,
					...(current.anyDuration && current.totalMs > 0 ? { totalMs: current.totalMs } : {}),
					...(current.inProgress ? { inProgress: true } : {}),
					items: current.items,
				};
				byAnchor.set(current.firstIdx, group);
				for (const idx of current.entryIdxs) suppressed.add(idx);
			}
			current = null;
		};
		entries.forEach((entry, idx) => {
			if (entry.type !== "message") return;
			const msg = entry.message;
			if (msg.role === "user") {
				flush();
				return;
			}
			if (msg.role !== "assistant") return;
			const content = Array.isArray(msg.content) ? msg.content : [];
			const blocks: Array<{ type: "thinking" | "redactedThinking"; thinking?: string }> = [];
			for (const block of content) {
				const raw = block as { type?: unknown; thinking?: unknown };
				if (raw.type === "redactedThinking") {
					blocks.push({ type: "redactedThinking" });
				} else if (raw.type === "thinking" && typeof raw.thinking === "string" && raw.thinking.trim() !== "") {
					blocks.push({ type: "thinking", thinking: raw.thinking });
				}
			}
			if (blocks.length === 0) return;
			if (current === null) {
				current = { firstIdx: idx, entryIdxs: [], items: [], totalMs: 0, anyDuration: false, inProgress: false };
			}
			const streaming = Boolean(working && idx === lastAssistantIdx);
			if (streaming) current.inProgress = true;
			blocks.forEach((block, blockIdx) => {
				const redacted = block.type === "redactedThinking";
				current!.items.push({
					key: `${entry.id ?? idx}:think:${blockIdx}`,
					text: redacted ? "" : (block.thinking ?? ""),
					...(redacted ? { redacted: true } : {}),
					...(typeof msg.duration === "number" ? { durationMs: msg.duration } : {}),
					...(streaming ? { streaming: true } : {}),
				});
			});
			current.entryIdxs.push(idx);
			if (typeof msg.duration === "number") {
				current.totalMs += msg.duration;
				current.anyDuration = true;
			}
		});
		flush();
		return { byAnchor, suppressed };
	}, [topologyKey, entries, entries.length, showThinking, working, lane, botChat]);

	// 工具调用汇总 (Kimi parity): consecutive work runs (round-collapse
	// .buildToolRuns — streaming live tail exempt) summarized per run at the
	// run head. Expand deviations key on the run head's entry id (stable
	// across history prepends — same lesson as foldKeyOf): an expanded run
	// renders its full row sequence plus the summary line (click re-folds).
	const [runsExpanded, setRunsExpanded] = useState<ReadonlySet<string>>(() => new Set());
	const toggleRun = useCallback(
		(key: string, head: HTMLElement | null): void => {
			markFoldTransition();
			// Kimi parity (`ActivityRun.toggle` → `pinScroll(headEl)`): the line being
			// clicked keeps its viewport offset for the whole disclosure. Without it a
			// bottom-pinned pane re-stuck to the tail and threw the head out of the
			// pane, and a released pane let it drift — either way the reader lost the
			// line they had just clicked.
			beginHold(head);
			setRunsExpanded(prev => {
				const next = new Set(prev);
				if (next.has(key)) next.delete(key);
				else next.add(key);
				return next;
			});
		},
		[beginHold],
	);
	// (Row-height persistence lived here. It existed so the virtualizer could start a
	// revisit with a warm estimate; the window keeps every mounted row at its natural
	// height and never estimates, so there is nothing to persist or read back.)
	// A hold is bound to one DOM row: a session switch or unmount must release
	// it, or the loop keeps correcting against a detached element (and the pin
	// suspension would outlive the transcript it belonged to).
	useEffect(
		() => () => {
			disclosureHoldRef.current?.stop();
			disclosureHoldRef.current = null;
		},
		[sessionKey],
	);
	// Runs ride the same structural derive as the folds (one scan per change);
	// the resolved policy only decides whether to USE them.
	const toolRuns = useMemo(() => (toolPolicy.summarize ? runs : []), [runs, toolPolicy.summarize]);
	const runByHeadIdx = useMemo(() => {
		const map = new Map<number, ToolRunSummary>();
		for (const r of toolRuns) map.set(r.headIdx, r);
		return map;
	}, [toolRuns]);
	const runByRowIdx = useMemo(() => {
		const map = new Map<number, ToolRunSummary>();
		for (const r of toolRuns) {
			for (const i of r.idxs) map.set(i, r);
		}
		return map;
	}, [toolRuns]);
	// O(1) entry -> owning fold / header lookup shared by renderRows and
	// renderEntryRow (replaces the per-row linear `folds.find`).
	const { foldByHeader, foldByEntry } = useMemo(() => {
		const byHeader = new Map<number, RoundFold>();
		const byEntry = new Map<number, RoundFold>();
		for (const fold of folds) {
			byHeader.set(fold.headerIdx, fold);
			for (let i = fold.startIdx + 1; i <= fold.endIdx; i++) byEntry.set(i, fold);
		}
		return { foldByHeader: byHeader, foldByEntry: byEntry };
	}, [folds]);
	// One orb per agent turn: the row that carries the turn's avatar is the
	// fold's header (expanded turn) or its reply (collapsed turn); otherwise
	// the first row that actually mounts an agent body. Keying the owner off
	// the turn — not the predecessor row — keeps a single orb when a tail row
	// (async-job result, hook, run summary) sits between two assistant
	// messages; the old prev-is-assistant test redrew the orb at every such
	// seam (user: 一轮里头像出现很多次).
	// Binary search over the sorted turn spans: called once per mounted row and
	// once per sticky-orb frame, so it must not build an index-per-entry map on
	// every streamed frame.
	const turnStartOf = useCallback(
		(idx: number): number | undefined => {
			let low = 0;
			let high = turnUnits.length - 1;
			let found: number | undefined;
			while (low <= high) {
				const mid = (low + high) >> 1;
				const unit = turnUnits[mid];
				if (unit === undefined) break;
				if (unit.startIdx <= idx) {
					found = mid;
					low = mid + 1;
				} else {
					high = mid - 1;
				}
			}
			if (found === undefined) return undefined;
			const unit = turnUnits[found];
			return unit !== undefined && idx <= unit.endIdx ? unit.startIdx : undefined;
		},
		[turnUnits],
	);
	const orbAnchorByTurnStart = useMemo(() => {
		const map = new Map<number, number | undefined>();
		const runHeads = new Set(toolRuns.map(r => r.headIdx));
		// One lookup per turn instead of a scan of every fold.
		const foldByStart = new Map<number, RoundFold>();
		for (const f of folds) foldByStart.set(f.startIdx, f);
		for (const unit of turnUnits) {
			const fold = foldByStart.get(unit.startIdx);
			if (fold !== undefined) {
				// The 活动 header keeps its own row in BOTH fold states (a closed
				// fold renders the header alone there), so the orb always rides the
				// turn's head row and never moves when the fold toggles.
				map.set(unit.startIdx, fold.headerIdx);
				continue;
			}
			let anchor: number | undefined;
			for (let i = unit.startIdx + 1; i <= unit.endIdx; i++) {
				const entry = entries[i];
				const mountsOrb =
					runHeads.has(i) ||
					(entry?.type === "message" &&
						entry.message.role === "assistant" &&
						!(entry.message.stopReason === "error" && !hasTextBlock(entry.message.content)));
				if (mountsOrb) {
					anchor = i;
					break;
				}
			}
			map.set(unit.startIdx, anchor);
		}
		return map;
	}, [entries, folds, toolRuns, turnUnits]);

	// Index set of rows collapsed inside a CLOSED fold — the virtualizer's
	// estimate for these is ~0 (the fold slot collapses to height 0), which
	// keeps the scrollbar stable when scrolled-past turns mount/unmount.
	// Recomputes only when a fold actually toggles (folds is reference-stable
	// across streamed frames).
	// ── Synthetic timeline rows ──────────────────────────────────────────
	// Live tail trim plan, in render units: settled runs from the derive
	// (a collapsed run paints one summary line; expanded it paints its rows)
	// plus standalone work rows. The in-flight tail run is deliberately not
	// in `toolRuns` (it renders as-is while executing), so its rows enter as
	// standalone units — a pair's result is not a row, so the boundary can
	// never orphan a result from its call card.
	const liveTrim = useMemo(() => {
		if (!working || liveTrimRevealed || liveActivityRows <= 0 || liveFromIdx >= entries.length) return null;
		const units: LiveTrimUnit[] = [];
		const inRun = new Set<number>();
		for (const run of toolRuns) {
			let entryRows = 0;
			let startIdx = -1;
			for (const i of run.idxs) {
				if (i < liveFromIdx) continue;
				inRun.add(i);
				if (startIdx === -1) startIdx = i;
				entryRows++;
			}
			if (startIdx === -1) continue;
			units.push({
				startIdx,
				entryRows,
				visualRows: runsExpanded.has(run.key) ? entryRows : 1,
			});
		}
		// Standalone units are RENDERED rows only: a paired toolResult draws on
		// its call row and never gets a row of its own, so counting it as a
		// unit could land the boundary on an entry that renders nothing (the
		// "+N more" line rides the first visible row and would vanish).
		const callIds = new Set<string>();
		for (let i = liveFromIdx; i < entries.length; i++) {
			const e = entries[i];
			if (e?.type !== "message" || e.message.role !== "assistant") continue;
			for (const block of e.message.content) if (block.type === "toolCall") callIds.add(block.id);
		}
		for (let i = liveFromIdx; i < entries.length; i++) {
			if (inRun.has(i)) continue;
			const e = entries[i];
			if (e?.type === "message" && e.message.role === "toolResult" && callIds.has(e.message.toolCallId)) continue;
			if (classifyTranscriptRow(e) === "work") units.push({ startIdx: i, entryRows: 1, visualRows: 1 });
		}
		units.sort((a, b) => a.startIdx - b.startIdx);
		return planLiveActivityTrim(units, liveActivityRows);
	}, [entries, working, liveFromIdx, liveActivityRows, liveTrimRevealed, toolRuns, runsExpanded]);

	// A wire entry is not a row. The fold header gets a row of its own, and its
	// tool rows carry their result state instead of splitting into a second entry.
	// Here the list is built the same way from entry indexes:
	//
	//   fold row   — 活动 header (always present; never hosted by a content row)
	//   run row    — 工具×N summary (when the run is collapsible)
	//   entry row  — everything else, minus a paired toolResult (its card draws
	//                on the call row), except a result whose call is not loaded.
	//
	// Folds, runs, anchors and branch topology keep ENTRY indexes; only the list
	// position maps through `renderRows`/`renderPos`.
	const useFoldSpan = liveTrim === null;
	const useActivityViewport = !botChat && lane !== "bot" && liveTrim === null;

	type InnerRenderRow =
		{ kind: "run"; run: ToolRunSummary; key: string } | { kind: "entry"; entryIdx: number; key: string };
	type RenderRow =
		| { kind: "fold"; fold: RoundFold; key: string }
		| { kind: "activity-span"; fold: RoundFold; rows: InnerRenderRow[]; isLive: boolean; key: string }
		| { kind: "run"; run: ToolRunSummary; key: string }
		| { kind: "thinking"; group: ThinkingGroupData; fold?: RoundFold; key: string }
		| {
				kind: "bot-exchange-group";
				peers: { id: string; name: string }[];
				count: number;
				entryIdxs: number[];
				key: string;
		  }
		| { kind: "entry"; entryIdx: number; key: string };
	const renderRows = useMemo<RenderRow[]>(() => {
		const callIds = new Set<string>();
		for (const entry of entries) {
			if (entry.type !== "message" || entry.message.role !== "assistant") continue;
			for (const block of entry.message.content) {
				if (block.type === "toolCall") callIds.add(block.id);
			}
		}
		// Bot-to-bot exchange isolation (rakazo foldPeerReplies / ds-bot
		// exchangeTurns parity): in a bot's 1v1 human chat, an incoming
		// `bot-message` renders as its centered receipt capsule (clickable into
		// the two-bot DM overlay), while the bot's own assistant reply(ies) to
		// that peer message stay inside the DM overlay instead of polluting the
		// human chat transcript. Interactive user-input calls (`ask`,
		// `request_secret`) and errors stay visible so the human is never locked
		// out of a question or failure.
		const hiddenBotExchangeIdxs = new Set<number>();
		if (botChat && !directRoom) {
			let inBotExchange = false;
			for (let i = 0; i < entries.length; i++) {
				const entry = entries[i]!;
				if (entry.type !== "message") continue;
				if (entry.message.role === "user") {
					inBotExchange = normalizeDisplayContexts(entry.message.displayContext).some(
						c => c.kind === "bot-message",
					);
					continue;
				}
				if (!inBotExchange) continue;
				if (entry.message.role === "assistant") {
					const hasHumanCard = entry.message.content.some(
						block =>
							block.type === "toolCall" &&
							(block.name === "ask" ||
								block.name === "ask_user" ||
								block.name === "request_secret" ||
								block.name === "notify_user" ||
								block.name === "message_user" ||
								block.name === "message_bot"),
					);
					const isError = entry.message.stopReason === "error";
					if (!hasHumanCard && !isError) {
						hiddenBotExchangeIdxs.add(i);
					}
				}
			}
		}
		const rows: RenderRow[] = [];
		const isProcessRowInFold = (fold: RoundFold, idx: number): boolean =>
			classifyFoldEntry(entries, fold, idx, {
				lane,
				botChat,
				hideTools: toolPolicy.hidden,
				isLiveFold: working && fold.endIdx === entries.length - 1,
			}) === "process";
		let activeSpan: { fold: RoundFold; rows: InnerRenderRow[]; isLive: boolean; spanIndex: number } | null = null;
		const spanCounts = new Map<number, number>();
		const flushSpan = (): void => {
			if (!activeSpan) return;
			if (activeSpan.rows.length > 0) {
				rows.push({
					kind: "activity-span",
					fold: activeSpan.fold,
					rows: activeSpan.rows,
					isLive: activeSpan.isLive,
					key: `activity:${activeSpan.fold.startIdx}:${activeSpan.spanIndex}`,
				});
			}
			activeSpan = null;
		};
		const pushSpanRow = (fold: RoundFold, inner: InnerRenderRow): void => {
			if (activeSpan && activeSpan.fold !== fold) flushSpan();
			if (!activeSpan) {
				const spanIndex = spanCounts.get(fold.startIdx) ?? 0;
				spanCounts.set(fold.startIdx, spanIndex + 1);
				activeSpan = {
					fold,
					rows: [],
					isLive: working && fold.endIdx === entries.length - 1,
					spanIndex,
				};
			}
			activeSpan.rows.push(inner);
		};

		entries.forEach((entry, index) => {
			if (hiddenBotExchangeIdxs.has(index)) return;
			if (
				entry.type === "custom_message" &&
				(entry.customType === "bot-reaction" || entry.customType === "ui-block-repair")
			) {
				return;
			}
			const fold = foldByHeader.get(index);
			if (fold !== undefined && !hiddenBotExchangeIdxs.has(fold.endIdx)) {
				flushSpan();
				// Stable key across open/closed so the header button keeps its
				// DOM node (preserving the chevron rotation transition, focus,
				// and the active scroll-hold anchor).
				rows.push({
					kind: "fold",
					fold,
					key: `fold:${fold.startIdx}`,
				});
			}
			const entryFold = foldByEntry.get(index);
			const inViewportProcess = useFoldSpan && entryFold !== undefined && isProcessRowInFold(entryFold, index);
			if (!inViewportProcess) flushSpan();
			const run = runByHeadIdx.get(index);
			if (run !== undefined) {
				const owner = foldByEntry.get(run.headIdx);
				const blocked = run.idxs.some(i => {
					const f = foldByEntry.get(i);
					return f !== undefined && foldExemptHas(f, i);
				});
				const ownerClosed = owner !== undefined && !foldOpenOf(owner);
				// Live trim: a run hidden behind the trim boundary renders no
				// summary either — before, its summary stayed clickable above
				// the boundary while its tail rows were trimmed away, so
				// expanding it appeared to do nothing.
				const trimmedAway =
					liveTrim !== null && run.headIdx >= liveFromIdx && run.headIdx < liveTrim.firstVisibleIdx;
				// Inside a FoldRegion activity-span, the span owns mount/collapse
				// so the run stays mounted during the close animation and never
				// pops out on frame 0; outside, keep the historical closed skip.
				if (!blocked && !trimmedAway && (inViewportProcess || !ownerClosed)) {
					const runRow: InnerRenderRow = {
						kind: "run",
						run,
						key: `run:${run.key}`,
					};
					if (inViewportProcess && entryFold !== undefined) pushSpanRow(entryFold, runRow);
					else rows.push(runRow);
				}
			}
			const thinkingGroup = thinkingGroups.byAnchor.get(index);
			if (thinkingGroup !== undefined) {
				const owner = foldByEntry.get(index);
				const trimmedAway = liveTrim !== null && index >= liveFromIdx && index < liveTrim.firstVisibleIdx;
				if (!trimmedAway) {
					rows.push({ kind: "thinking", group: thinkingGroup, fold: owner, key: `thinking:${thinkingGroup.id}` });
				}
			}
			if (entry.type === "message" && entry.message.role === "toolResult") {
				const callId = (entry.message as { toolCallId?: string }).toolCallId;
				if (callId !== undefined && callIds.has(callId)) return;
			}
			const entryRow: InnerRenderRow = { kind: "entry", entryIdx: index, key: entryViewKey(entry, index) };
			if (inViewportProcess && entryFold !== undefined) pushSpanRow(entryFold, entryRow);
			else rows.push(entryRow);
		});
		flushSpan();
		// Consolidate consecutive bot-to-bot receipt capsules in 1v1 bot chats
		// (ds-bot commRunOf / rakazo CollaborationMarker parity) into a single
		// centered summary row instead of stacking separate pills.
		if (botChat && !directRoom && rows.length >= 2) {
			const botPeerOf = (row: RenderRow): { id: string; name: string } | null => {
				if (row.kind !== "entry") return null;
				const entry = entries[row.entryIdx];
				if (entry?.type !== "message" || entry.message.role !== "user") return null;
				const ctx = normalizeDisplayContexts(entry.message.displayContext).find(c => c.kind === "bot-message");
				if (ctx?.kind !== "bot-message") return null;
				return { id: ctx.fromBotId, name: ctx.fromName };
			};
			// Non-visual bookkeeping entries (model_change, thinking_level_change,
			// custom metadata, etc.) render null in EntryRow and must not split
			// consecutive bot-to-bot receipt pills into separate rows.
			const isSilentRow = (row: RenderRow): boolean => {
				if (row.kind !== "entry") return false;
				const entry = entries[row.entryIdx];
				if (!entry) return true;
				return (
					entry.type !== "message" &&
					entry.type !== "compaction" &&
					entry.type !== "branch_summary" &&
					entry.type !== "custom_message"
				);
			};
			const merged: RenderRow[] = [];
			let i = 0;
			while (i < rows.length) {
				const firstPeer = botPeerOf(rows[i]!);
				if (!firstPeer) {
					merged.push(rows[i]!);
					i += 1;
					continue;
				}
				const peers: { id: string; name: string }[] = [firstPeer];
				const seenPeers = new Set<string>([firstPeer.id || firstPeer.name]);
				const entryIdxs: number[] = [(rows[i]! as { kind: "entry"; entryIdx: number }).entryIdx];
				let j = i + 1;
				let lastBotRow = i;
				while (j < rows.length) {
					const row = rows[j]!;
					if (isSilentRow(row)) {
						j += 1;
						continue;
					}
					const peer = botPeerOf(row);
					if (!peer) break;
					const peerKey = peer.id || peer.name;
					if (!seenPeers.has(peerKey)) {
						seenPeers.add(peerKey);
						peers.push(peer);
					}
					entryIdxs.push((row as { kind: "entry"; entryIdx: number }).entryIdx);
					lastBotRow = j;
					j += 1;
				}
				if (entryIdxs.length >= 2) {
					merged.push({
						kind: "bot-exchange-group",
						peers,
						count: entryIdxs.length,
						entryIdxs,
						key: `bot-ex:${entryIdxs[0]}:${entryIdxs.length}`,
					});
					i = lastBotRow + 1;
				} else {
					merged.push(rows[i]!);
					i += 1;
				}
			}
			return merged;
		}
		return rows;
	}, [
		botChat,
		directRoom,
		entries,
		foldOpenOf,
		foldByHeader,
		foldByEntry,
		runByHeadIdx,
		runsExpanded,
		thinkingGroups,
		liveTrim,
		liveFromIdx,
		useFoldSpan,
		working,
		lane,
		toolPolicy.hidden,
	]);
	// A row that appears after the first paint rises in once; rows that scroll
	// into the virtual window were already known and stay still. The session
	// switch re-primes without animating the whole history.
	const [enteringKeys, setEnteringKeys] = useState<ReadonlySet<string>>(() => new Set());
	const knownRowKeysRef = useRef<Set<string> | null>(null);
	const knownSessionRef = useRef(sessionKey);
	const pendingFlightRef = useRef<{ sessionKey: string | undefined; keys: string[]; welcomeInit: boolean } | null>(
		null,
	);
	const [workingGateActive, setWorkingGateActive] = useState(false);
	const workingGateTimerRef = useRef<number>(0);
	const releaseWorkingGate = useCallback((): void => {
		if (workingGateTimerRef.current) {
			window.clearTimeout(workingGateTimerRef.current);
			workingGateTimerRef.current = 0;
		}
		setWorkingGateActive(false);
	}, []);
	const flightRetryRafRef = useRef(0);
	useEffect(() => {
		return () => {
			if (flightRetryRafRef.current) {
				cancelAnimationFrame(flightRetryRafRef.current);
				flightRetryRafRef.current = 0;
			}
			if (workingGateTimerRef.current) {
				window.clearTimeout(workingGateTimerRef.current);
				workingGateTimerRef.current = 0;
			}
		};
	}, []);
	useEffect(() => {
		const keys = new Set<string>();
		for (const row of renderRows) {
			if (row.kind === "entry") keys.add(row.key);
		}
		const prevSession = knownSessionRef.current;
		const sessionChanged = prevSession !== sessionKey;
		const promotedProvisional = Boolean(
			prevSession?.startsWith("pending:") && sessionKey && !sessionKey.startsWith("pending:"),
		);
		const previous = sessionChanged && !promotedProvisional ? null : knownRowKeysRef.current;
		knownSessionRef.current = sessionKey;
		knownRowKeysRef.current = keys;
		if (sessionChanged && !promotedProvisional) {
			if (flightRetryRafRef.current) {
				cancelAnimationFrame(flightRetryRafRef.current);
				flightRetryRafRef.current = 0;
			}
			pendingFlightRef.current = null;
			releaseWorkingGate();
			cancelActiveSendFlights();
		}
		if (previous === null) {
			// Welcome -> newly created session: fly the hero prompt straight into
			// the opening user bubble on fresh mount (<= 2 rows).
			if (renderRows.length > 0 && renderRows.length <= 2 && hasPendingSendFlight(sessionKey)) {
				pendingFlightRef.current = { sessionKey, keys: [], welcomeInit: true };
			}
			return;
		}
		const fresh = new Set<string>();
		for (const key of keys) if (!previous.has(key)) fresh.add(key);
		if (fresh.size === 0) return;
		setEnteringKeys(fresh);
		if (hasPendingSendFlight(sessionKey)) {
			pendingFlightRef.current = { sessionKey, keys: [...fresh], welcomeInit: false };
		}
		const timer = window.setTimeout(() => setEnteringKeys(current => (current === fresh ? new Set() : current)), 320);
		return () => {
			window.clearTimeout(timer);
		};
	}, [renderRows, sessionKey]);
	// Single-pass settle sheen: when an active turn returns to idle inside the
	// same session, highlight the latest assistant message once via CSS.
	const [settledKey, setSettledKey] = useState<string | null>(null);
	const prevWorkingForSettleRef = useRef(working);
	const prevSessionForSettleRef = useRef(sessionKey);
	useEffect(() => {
		if (prevSessionForSettleRef.current !== sessionKey) {
			prevSessionForSettleRef.current = sessionKey;
			prevWorkingForSettleRef.current = working;
			setSettledKey(null);
			return;
		}
		const settled = prevWorkingForSettleRef.current && !working;
		prevWorkingForSettleRef.current = working;
		if (!settled) return;
		let key: string | null = null;
		for (let i = entries.length - 1; i >= 0; i--) {
			const entry = entries[i];
			if (entry && entry.type === "message" && entry.message.role === "assistant") {
				key = entryViewKey(entry, i);
				break;
			}
		}
		if (!key) return;
		setSettledKey(key);
		const timer = window.setTimeout(() => setSettledKey(current => (current === key ? null : current)), 820);
		return () => window.clearTimeout(timer);
	}, [working, sessionKey, entries]);
	const renderPos = useMemo(() => {
		const map = new Map<number, number>();
		renderRows.forEach((row, pos) => {
			if (row.kind === "entry") map.set(row.entryIdx, pos);
			else if (row.kind === "activity-span") {
				for (const inner of row.rows) {
					if (inner.kind === "entry") map.set(inner.entryIdx, pos);
				}
			} else if (row.kind === "bot-exchange-group") {
				for (const idx of row.entryIdxs) map.set(idx, pos);
			}
		});
		return map;
	}, [renderRows]);
	/** Row position for an entry index, or the nearest preceding entry row when
	 *  that entry is projected out (jump targets are user/assistant rows, but a
	 *  caller may point at a result). */
	const rowPosForEntry = useCallback(
		(entryIdx: number): number | undefined => {
			const exact = renderPos.get(entryIdx);
			if (exact !== undefined) return exact;
			for (let pos = renderRows.length - 1; pos >= 0; pos--) {
				const row = renderRows[pos];
				if (row?.kind === "entry" && row.entryIdx < entryIdx) return pos;
			}
			return undefined;
		},
		[renderPos, renderRows],
	);

	// ── The mounted window over `renderRows` ──────────────────────────────
	// The scroll host resolves in the ref callback below (desktop scrolls an
	// outer .gui-transcript, the web shell scrolls .tr-root itself).
	const [scrollerEl, setScrollerEl] = useState<HTMLElement | null>(null);
	/**
	 * How many of `renderRows` are mounted, as a sliding index window.
	 *
	 * This replaced row virtualization. Virtualization measured every row and
	 * mounted only those intersecting the viewport, which on this transcript swapped
	 * ~5 rows per frame while scrolling — new rows entered the screen before they
	 * were mounted, so the reader saw bare background until the next frame. Rows here
	 * vary about 10x in height (a 33px status against a 1600px advisor card), so no
	 * row-count overscan can be right for both ends.
	 *
	 * A window has neither problem: rows keep their natural height, nothing is
	 * measured, and the window slides ahead of the reader so the rows they are about
	 * to reach are already mounted.
	 */
	const [windowBounds, setWindowBounds] = useState<TranscriptWindowBounds>(() => ({
		start: tailWindowStart(renderRows.length, TRANSCRIPT_FIRST_FRAME_ROWS),
		end: null,
	}));
	// First-frame expansion: a cold mount paints only TRANSCRIPT_FIRST_FRAME_ROWS
	// rows; once two frames have painted, widen upward to the resting window —
	// but only if the reader is still following the tail with the bounds
	// untouched since mount (any scroll/step in between owns the window now).
	const initialWindowBoundsRef = useRef(windowBounds);
	useEffect(() => {
		let inner = 0;
		const outer = requestAnimationFrame(() => {
			inner = requestAnimationFrame(() => {
				if (!followingRef.current) return;
				const initial = initialWindowBoundsRef.current;
				setWindowBounds(current => {
					if (current.end !== null || current.start !== initial.start) return current;
					const expanded = Math.max(0, current.start - (TRANSCRIPT_WINDOW_SIZE - TRANSCRIPT_FIRST_FRAME_ROWS));
					return expanded === current.start ? current : { start: expanded, end: null };
				});
			});
		});
		return () => {
			cancelAnimationFrame(outer);
			cancelAnimationFrame(inner);
		};
	}, []);

	// The window over `renderRows`: which slice is mounted.
	//
	// No spacers. A spacer has to be given a height, and the only height available
	// before a row is mounted is an estimate — but rows here vary about 10x (a 33px
	// status against a 1600px advisor card), so the estimate is wrong by hundreds of
	// pixels and the scroll position lands inside the spacer: bare background until
	// the next step. Rendering the window's rows without a spacer keeps every pixel
	// accounted for by a real row; the only cost is that the scrollbar describes the
	// window rather than the whole history, which is honest — the history beyond it is
	// not mounted.
	const windowed = resolveTranscriptWindow(renderRows, windowBounds);
	const windowRows = windowed.visible;
	/**
	 * Keep the window on the same rows when older history is prepended.
	 *
	 * Loading an earlier page inserts rows at the FRONT, so every mounted row's index
	 * grows by the number inserted. A window that kept its numbers would silently show
	 * a completely different part of the conversation — the reader's position jumps
	 * while their scrollTop does not move. The window is shifted by the inserted count
	 * instead.
	 *
	 * Detected by the first row's key rather than by a length delta: a length change
	 * cannot say whether rows arrived above or below, and compaction can remove rows
	 * from the bottom in the same commit.
	 */
	const firstRowKeyRef = useRef<string | null>(null);
	useLayoutEffect(() => {
		const firstKey = renderRows[0]?.key ?? null;
		const previous = firstRowKeyRef.current;
		firstRowKeyRef.current = firstKey;
		if (previous === null || firstKey === null || previous === firstKey) return;
		// The row that used to be first is now somewhere below: everything above it is
		// newly prepended history.
		const inserted = renderRows.findIndex(row => row.key === previous);
		if (inserted <= 0) return;
		setWindowBounds(current => windowAfterPrepend(current, inserted, renderRows.length));
	}, [renderRows]);
	// Slide the window a step before the reader reaches its edge.
	//
	// This is the whole reason the window is invisible: the next step is taken while
	// the edge is still a viewport and a half away, so the rows are mounted long
	// before they can be seen. Steps are TRANSCRIPT_WINDOW_STEP rows, small enough
	// that mounting them does not cost a long frame.
	useEffect(() => {
		const scroller = scrollerEl;
		if (scroller === null) return;
		const step = (): void => {
			const top = scroller.scrollTop;
			const height = scroller.clientHeight;
			// A zero-height pane has no edge to stay ahead of. Both "near the
			// top" (scrollTop 0) and "near the bottom" (scrollHeight 0) read as
			// true, so stepping here would slide earlier and later forever —
			// the pane is hidden or the layout has not run yet, and the resting
			// tail window is the only honest answer.
			if (height <= 0) return;
			const ahead = Math.max(TRANSCRIPT_WINDOW_MIN_AHEAD_PX, height * TRANSCRIPT_WINDOW_AHEAD_VIEWPORTS);
			// Near the top edge: bring older rows in.
			if (top < ahead && windowed.startIndex > 0) {
				setWindowBounds(current => windowEarlier(current, renderRows.length));
				return;
			}
			// Near the bottom edge: bring newer rows in. At the live tail the window
			// follows the newest rows, so there is nothing to do.
			const remaining = scroller.scrollHeight - (top + height);
			if (windowed.endIndex < renderRows.length && remaining < ahead) {
				setWindowBounds(current => windowLater(current, renderRows.length));
			}
		};
		// Synchronously on the scroll event, not on a later frame: a step taken in the
		// next frame is a frame in which the viewport can already sit past the window's
		// edge, and that frame paints bare background. Measured: deferring the step to
		// rAF left 23 uncovered frames across one screen of scrolling.
		scroller.addEventListener("scroll", step, { passive: true });
		step();
		// A window whose rows do not fill the viewport yet keeps growing until they do.
		// Without this, a transcript opened in a tall window shows its newest rows and
		// then a band of empty space below them, with nothing to scroll to pull the rest
		// in. The reference implementation fills the same case (`fillNow`).
		const fill = (): void => {
			if (scroller.clientHeight <= 0) return;
			if (scroller.scrollHeight > scroller.clientHeight + 4) return;
			if (windowed.startIndex === 0) return;
			setWindowBounds(current => windowEarlier(current, renderRows.length));
		};
		const observer = new ResizeObserver(fill);
		observer.observe(scroller);
		return () => {
			scroller.removeEventListener("scroll", step);
			observer.disconnect();
		};
	}, [scrollerEl, windowed.startIndex, windowed.endIndex, renderRows.length]);
	/**
	 * Keep the reading position when the window grows upward.
	 *
	 * There is no spacer, so the document is exactly the mounted rows. Adding rows
	 * above grows the document by their height, and at a fixed scrollTop that shows
	 * the reader content they were not looking at — the transcript appears to scroll
	 * backwards under them. Writing the added height into scrollTop cancels it: same
	 * rows, same place on screen.
	 *
	 * The reference implementation does the same (`scrollTop + scrollHeight -
	 * heightBefore`). Only a growth at the TOP needs it; rows appended at the bottom
	 * do not move what is above them.
	 */
	const pinnedHeightRef = useRef<{ height: number; startIndex: number; endIndex: number } | null>(null);
	useLayoutEffect(() => {
		const scroller = scrollerEl;
		if (scroller === null) return;
		const previous = pinnedHeightRef.current;
		const height = scroller.scrollHeight;
		pinnedHeightRef.current = { height, startIndex: windowed.startIndex, endIndex: windowed.endIndex };
		if (previous === null || pendingSessionRestoreRef.current) return;
		// Only when the window expanded UPWARD (older rows joined at the top, so
		// startIndex decreased) without also growing at the bottom, and those
		// rows added height: mixing bottom growth into `height - previous.height`
		// over-shifts scrollTop downward.
		if (windowed.startIndex >= previous.startIndex || windowed.endIndex > previous.endIndex) return;
		const grew = height - previous.height;
		if (grew <= 0) return;
		const wasAtBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 4;
		if (wasAtBottom) return;
		programmaticScrollRef.current = true;
		scroller.scrollTop += grew;
		lastObservedScrollTopRef.current = scroller.scrollTop;
	}, [scrollerEl, windowed.startIndex, windowed.endIndex]);
	// Restore remembered session scroll anchor once entries populate and the
	// target row is mounted in the virtual window.
	useLayoutEffect(() => {
		const pending = pendingSessionRestoreRef.current;
		if (!pending || pending.sessionKey !== sessionKey) return;
		if (entries.length === 0) return;
		const pos = renderRows.findIndex(row => row.key === pending.anchor.key);
		if (pos < 0) {
			pendingSessionRestoreRef.current = null;
			rememberSessionScrollAnchor(pending.sessionKey, null);
			setFollowing(true);
			const sc = scrollerRef.current;
			if (sc) {
				programmaticScrollRef.current = true;
				sc.scrollTop = sc.scrollHeight;
				lastObservedScrollTopRef.current = sc.scrollTop;
				syncScrolledAwayFromDom();
			}
			return;
		}
		const scroller = scrollerRef.current;
		if (!scroller) return;
		const el = scroller.querySelector<HTMLElement>(`[data-row-index="${pos}"]`);
		if (!el) {
			if (pending.retries <= 0) {
				pendingSessionRestoreRef.current = null;
				return;
			}
			pending.retries -= 1;
			setWindowBounds(windowAround(pos, renderRows.length));
			return;
		}
		const scrollerRect = scroller.getBoundingClientRect();
		if (scroller.clientHeight <= 0 && scrollerRect.height <= 0) return;
		const elRect = el.getBoundingClientRect();
		const targetTop = Math.max(0, scroller.scrollTop + (elRect.top - scrollerRect.top) - pending.anchor.offset);
		programmaticScrollRef.current = true;
		scroller.scrollTop = targetTop;
		lastObservedScrollTopRef.current = scroller.scrollTop;
		syncScrolledAwayFromDom();
		pendingSessionRestoreRef.current = null;
	}, [
		sessionKey,
		entries.length,
		renderRows,
		scrollerEl,
		windowed.startIndex,
		windowed.endIndex,
		setFollowing,
		syncScrolledAwayFromDom,
	]);
	const topSpacerHeight = 0;
	const bottomSpacerHeight = 0;
	// Sticky current-turn prompt: the round's user message pinned to the
	// transcript top once its own row scrolls out while the round still fills
	// the viewport. Judged from the mounted rows against the scroller's live
	// geometry.
	const stickyUser = useMemo(() => {
		if (!stickyUserPrompt) return null;
		const scroller = scrollerEl;
		if (scroller === null) return null;
		// With a window there is no per-row geometry table to read: the mounted rows
		// ARE the DOM, so the visible span is measured from their offsets. A row
		// outside the window is not visible by definition, which is exactly what this
		// memo asks.
		const top = scroller.scrollTop;
		const bottom = top + scroller.clientHeight;
		let firstEntry: number | undefined;
		let lastEntry: number | undefined;
		for (const el of scroller.querySelectorAll<HTMLElement>("[data-row-index]")) {
			const index = Number(el.dataset.rowIndex);
			if (!Number.isFinite(index)) continue;
			if (el.offsetTop + el.offsetHeight < top || el.offsetTop > bottom) continue;
			const row = renderRows[index];
			if (row?.kind !== "entry") continue;
			if (firstEntry === undefined || row.entryIdx < firstEntry) firstEntry = row.entryIdx;
			if (lastEntry === undefined || row.entryIdx > lastEntry) lastEntry = row.entryIdx;
		}
		if (firstEntry === undefined || lastEntry === undefined) return null;
		const candidate = pickStickyUserEntry(entries, { first: firstEntry, last: lastEntry });
		// Folded pre-compaction history mounts no rows at all, so a prompt
		// behind the divider is not "above the viewport" in any reachable
		// sense — pinning it would offer a jump into hidden content.
		if (candidate !== null && folding && candidate.index < firstCompactionIdx) return null;
		return candidate;
	}, [entries, firstCompactionIdx, folding, renderRows, stickyUserPrompt, scrollerEl, windowRows]);

	// Top sentinel (M1.11): entering the pane pages the next older chunk from
	// session.history (daemon tail is 200; pages are 500 entries).
	// The bottom lock gate matters: while the tail is followed (streaming),
	// batched renders can transiently swing the sentinel into the root
	// margin and must not expand the window to the full history.
	const windowStartRef = useRef(windowed.startIndex);
	windowStartRef.current = windowed.startIndex;
	useEffect(() => {
		const el = sentinelRef.current;
		if (!el) return;
		// The desktop GUI scrolls an outer .gui-transcript (ancestor of
		// .tr-root); the web shell scrolls .tr-root itself, so no root
		// (viewport) there. Observing with the scroller as root keeps the
		// sentinel tied to the pane, not the viewport.
		const scroller = el.closest<HTMLElement>(".gui-transcript") ?? undefined;
		const obs = new IntersectionObserver(
			([entry]) => {
				if (!entry?.isIntersecting || followingRef.current || pendingSessionRestoreRef.current) return;
				// Wait until the local sliding window has actually reached row 0
				// before paging older daemon history (avoids racing mid-history
				// session restore and redundant session.history RPCs).
				if (windowStartRef.current > 0) return;
				// Reaching the top pages the next older chunk; the caller
				// guards concurrency and restores the captured key anchor
				// (anchorCtlRef, double rAF after commit) — virtualization
				// mounts paged-in rows on demand, no render-window growth.
				onLoadOlder?.();
			},
			// Lookahead: the page RPC must resolve BEFORE the user scrolls into
			// the top spacer, or the scroller shows blank space.
			{ root: scroller, rootMargin: "1200px 0px" },
		);
		obs.observe(el);
		return () => obs.disconnect();
	}, [onLoadOlder]);

	// Jump requests (message tree / trajectory / canvas / branch bar /
	// TurnRail): the virtualizer scrolls straight to the target's estimated
	// position (cheap — no mounting of everything in between), the row mounts
	// in the next window, then the flash effect below re-anchors precisely
	// and plays the highlight.
	const lastJumpNonceRef = useRef(0);
	const pendingJumpRef = useRef<{ entryId: string; nonce: number } | null>(null);
	useEffect(() => {
		const pending = pendingJumpRef.current;
		if (!pending) return;
		const idx = entries.findIndex(e => e.id === pending.entryId);
		const pos = idx < 0 ? undefined : rowPosForEntry(idx);
		if (pos === undefined) {
			pendingJumpRef.current = null;
			return;
		}
		// Wait until the target row is actually mounted: the window moves in the
		// jump, and the flash must not run against a row that is not on screen yet.
		if (pos < windowed.startIndex || pos >= windowed.endIndex) return;
		pendingJumpRef.current = null;
		jumpFlashRow(rootRef.current, pending.entryId);
	}, [windowed.startIndex, windowed.endIndex, entries, rowPosForEntry]);
	useEffect(() => {
		if (!jumpRequest || jumpRequest.nonce === lastJumpNonceRef.current) return;
		lastJumpNonceRef.current = jumpRequest.nonce;
		pendingSessionRestoreRef.current = null;
		const idx = entries.findIndex(e => e.id === jumpRequest.entryId);
		if (idx < 0) return;
		if (folding && idx < firstCompactionIdx) setCompactedOpen(true);
		pendingJumpRef.current = { entryId: jumpRequest.entryId, nonce: jumpRequest.nonce };
		const pos = rowPosForEntry(idx);
		if (pos !== undefined) scrollToRowRef.current?.(pos, "center");
	}, [jumpRequest, entries, folding, firstCompactionIdx, rowPosForEntry]);

	// Sticky-prompt click: same jump machinery as an external jump request, but
	// landing the prompt at the top (align start + the flash's top inset) reads
	// as "returning to the prompt", not "centering a row". Following is released
	// first — otherwise a streaming round re-pins the bottom on the next commit
	// and the jump is yanked away.
	const jumpToStickyUser = useCallback(
		(candidate: StickyUserCandidate): void => {
			pendingSessionRestoreRef.current = null;
			const idx = entries.indexOf(candidate.entry);
			if (idx < 0) return;
			setFollowing(false);
			scrollIntentRef.current = undefined;
			pendingJumpRef.current = { entryId: candidate.entry.id, nonce: 0 };
			const pos = rowPosForEntry(idx);
			if (pos !== undefined) scrollToRowRef.current?.(pos, "start");
		},
		[entries, setFollowing, rowPosForEntry],
	);

	// Key-based prepend anchoring (see anchorCtlRef prop): capture = first
	// mounted row intersecting the viewport top + its offset below the top;
	// restore = scrollToIndex(that key) + offset correction on the next
	// frame. The anchor row was mounted at capture time, so its measurement
	// survives the prepend (cache is keyed by entry id) and the restore
	// lands accurately — no scrollHeight arithmetic anywhere.
	// Scroll the row at `index` into view, and move the window to hold it.
	//
	// The window has to come first: a row outside the window is not mounted, so
	// scrolling to it before widening the window lands on the spacer and the jump
	// is lost. The scroll then writes the mounted row's offset in a layout effect,
	// because the row's position only exists after the window commit.
	const pendingRowScrollRef = useRef<{
		index: number;
		align: "center" | "start";
		smooth: boolean;
		retries: number;
	} | null>(null);
	const settleCancelRef = useRef<(() => void) | null>(null);
	const alignMountedRow = useCallback((index: number, align: "center" | "start", smooth: boolean): boolean => {
		const scroller = scrollerRef.current;
		if (!scroller) return false;
		const el = scroller.querySelector<HTMLElement>(`[data-row-index="${index}"]`);
		if (!el) return false;
		programmaticScrollRef.current = true;
		const scrollerRect = scroller.getBoundingClientRect();
		const elRect = el.getBoundingClientRect();
		const delta =
			align === "center"
				? elRect.top - scrollerRect.top - (scroller.clientHeight - elRect.height) / 2
				: elRect.top - scrollerRect.top;
		const targetTop = Math.max(0, scroller.scrollTop + delta);
		scroller.scrollTo({ top: targetTop, behavior: smooth ? "smooth" : "auto" });
		lastObservedScrollTopRef.current = targetTop;
		return true;
	}, []);
	const scheduleSettleAlign = useCallback(
		(index: number, align: "center" | "start"): void => {
			settleCancelRef.current?.();
			const scroller = scrollerRef.current;
			if (!scroller) return;
			let active = true;
			const stop = (): void => {
				if (!active) return;
				active = false;
				scroller.removeEventListener("wheel", stop);
				scroller.removeEventListener("touchstart", stop);
				scroller.removeEventListener("pointerdown", stop);
			};
			scroller.addEventListener("wheel", stop, { passive: true, once: true });
			scroller.addEventListener("touchstart", stop, { passive: true, once: true });
			scroller.addEventListener("pointerdown", stop, { passive: true, once: true });
			const timer = window.setTimeout(() => {
				if (!active) return;
				alignMountedRow(index, align, false);
				stop();
			}, 120);
			settleCancelRef.current = () => {
				window.clearTimeout(timer);
				stop();
			};
		},
		[alignMountedRow],
	);
	const scrollRowIntoView = useCallback(
		(index: number, align: "center" | "start"): void => {
			const total = renderRows.length;
			if (index < 0 || index >= total) return;
			settleCancelRef.current?.();
			const scroller = scrollerRef.current;
			const wasMounted = scroller?.querySelector<HTMLElement>(`[data-row-index="${index}"]`) !== null;
			const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
			const smooth = wasMounted && !reduced;
			pendingRowScrollRef.current = { index, align, smooth, retries: 6 };
			if (!wasMounted) setWindowBounds(windowAround(index, total));
			requestAnimationFrame(() => {
				const pending = pendingRowScrollRef.current;
				if (!pending || pending.index !== index) return;
				if (alignMountedRow(pending.index, pending.align, pending.smooth)) {
					pendingRowScrollRef.current = null;
					if (!pending.smooth) scheduleSettleAlign(pending.index, pending.align);
				}
			});
		},
		[renderRows.length, alignMountedRow, scheduleSettleAlign],
	);
	useLayoutEffect(() => {
		const pending = pendingRowScrollRef.current;
		if (!pending) return;
		if (alignMountedRow(pending.index, pending.align, pending.smooth)) {
			pendingRowScrollRef.current = null;
			if (!pending.smooth) scheduleSettleAlign(pending.index, pending.align);
			return;
		}
		if (pending.retries <= 0) {
			pendingRowScrollRef.current = null;
			return;
		}
		pending.retries -= 1;
		requestAnimationFrame(() => {
			const current = pendingRowScrollRef.current;
			if (!current || current.index !== pending.index) return;
			if (alignMountedRow(current.index, current.align, current.smooth)) {
				pendingRowScrollRef.current = null;
				if (!current.smooth) scheduleSettleAlign(current.index, current.align);
			}
		});
	});
	// Jump points are declared before this callback in source order (the pending-jump
	// effect and the sticky-prompt handler), so they reach it through a ref rather
	// than forcing a declaration reorder that would be invisible at the call site.
	const scrollToRowRef = useRef<((index: number, align: "center" | "start") => void) | null>(null);
	scrollToRowRef.current = scrollRowIntoView;
	const anchorCtl = useMemo<TranscriptAnchorCtl>(
		() => ({
			capture: () => {
				const scroller = scrollerRef.current;
				if (!scroller) return null;
				return captureViewportAnchor(scroller);
			},
			restore: anchor => {
				const scroller = scrollerRef.current;
				if (!scroller) return;
				// Match any rendered row key (entry or fold summary), mirroring
				// captureViewportAnchor so fold rows restore accurately too.
				const pos = renderRows.findIndex(row => row.key === anchor.key);
				if (pos < 0) return;
				programmaticScrollRef.current = true;
				scrollRowIntoView(pos, "start");
				// scrollToIndex lands the row top at the viewport top; shift by
				// the captured offset so it returns to exactly its prior spot.
				requestAnimationFrame(() => {
					programmaticScrollRef.current = true;
					scroller.scrollTop -= anchor.offset;
					lastObservedScrollTopRef.current = scroller.scrollTop;
				});
			},
		}),
		[renderRows, scrollRowIntoView],
	);
	useEffect(() => {
		if (!anchorCtlRef) return;
		anchorCtlRef.current = anchorCtl;
		return () => {
			if (anchorCtlRef.current === anchorCtl) anchorCtlRef.current = null;
		};
	}, [anchorCtl, anchorCtlRef]);

	// Scroll-event adjudication (M1.3): our own scrollTop writes set
	// `programmaticScrollRef` first, so the async scroll event classifies as
	// "programmatic" and cannot flip the user's following intent; genuine
	// user scrolls re-decide by landing position (at bottom ⇔ follow). Moved
	// off the JSX onScroll attribute — that fired on .tr-root, which is NOT
	// the scroller in the desktop GUI; the listener attaches to the resolved
	// scroller.
	useEffect(() => {
		const scroller = scrollerRef.current;
		if (!scroller) return;
		const onScroll = (): void => {
			const metrics = {
				scrollTop: scroller.scrollTop,
				viewportHeight: scroller.clientHeight,
				contentHeight: scroller.scrollHeight,
			};
			updateScrolledAway(metrics);
			// Back-to-bottom animation in flight: intermediate positions are
			// programmatic, not user upscrolls. Keep ignoring until arrival
			// (landing at the bottom re-arms follow) or the scrollend fallback.
			if (smoothScrollRef.current) {
				lastObservedScrollTopRef.current = scroller.scrollTop;
				if (isAtBottom(metrics)) {
					smoothScrollRef.current = false;
					programmaticScrollRef.current = false;
					setFollowing(true);
					if (sessionKey) rememberSessionScrollAnchor(sessionKey, null);
				}
				return;
			}
			const source = programmaticScrollRef.current ? "programmatic" : "user";
			programmaticScrollRef.current = false;
			lastObservedScrollTopRef.current = scroller.scrollTop;
			const resolved = resolveFollowingAfterScroll({ following: followingRef.current, metrics, source });
			// Open grace: measurement-clamp scroll events are not user
			// upscrolls — only an explicit at-bottom landing may (re)arm
			// follow inside the window.
			if (Date.now() < openGraceUntilRef.current && !isAtBottom(metrics)) {
				setFollowing(followingRef.current);
				return;
			}
			setFollowing(resolved);
			if (sessionKey && !pendingSessionRestoreRef.current && Date.now() >= openGraceUntilRef.current) {
				if (resolved || isAtBottom(metrics)) {
					rememberSessionScrollAnchor(sessionKey, null);
				} else {
					rememberOutgoingSessionScrollAnchor(sessionKey, false, captureViewportAnchor(scroller));
				}
			}
		};
		const onScrollEnd = (): void => {
			smoothScrollRef.current = false;
		};
		scroller.addEventListener("scroll", onScroll);
		scroller.addEventListener("scrollend", onScrollEnd);
		return () => {
			scroller.removeEventListener("scroll", onScroll);
			scroller.removeEventListener("scrollend", onScrollEnd);
		};
	}, [setFollowing, updateScrolledAway, sessionKey]);

	// User scroll-intent capture (wheel/touch/keyboard). The intent exists
	// one frame ahead of its scroll event; a content commit landing in that
	// window reconciles against it before any stick-to-bottom (see the
	// follow effect below).
	useEffect(() => {
		const scroller = scrollerRef.current;
		if (!scroller) return;
		const onWheel = (e: WheelEvent): void => {
			const intent = timelineWheelScrollIntent(e.deltaY);
			scrollIntentRef.current = intent;
			if (intent !== "none") pendingSessionRestoreRef.current = null;
			// Release follow SYNCHRONOUSLY on an upscroll gesture. Without
			// this the async scroll-event adjudication races the RO
			// stick-to-bottom: the RO pins the viewport back to the bottom
			// before the wheel's scroll event is delivered, the event then
			// adjudicates "landed at bottom" and RE-ARMS follow — the user's
			// upscroll is annihilated and every notch fights the pin (the
			// 分页被拽回底部 jitter). Disarming here means the rAF-coalesced
			// pin always sees following=false and no-ops.
			if (intent === "awayFromBottom") setFollowing(false);
		};
		let lastTouchY: number | null = null;
		const onTouchStart = (e: TouchEvent): void => {
			lastTouchY = e.touches[0]?.clientY ?? null;
		};
		const onTouchMove = (e: TouchEvent): void => {
			const y = e.touches[0]?.clientY;
			if (y === undefined) return;
			if (lastTouchY !== null) {
				const intent = timelineTouchScrollIntent(lastTouchY, y);
				scrollIntentRef.current = intent;
				if (intent !== "none") pendingSessionRestoreRef.current = null;
				// Same synchronous release as onWheel (upswipe disarms the
				// bottom pin before the RO can yank the viewport back).
				if (intent === "awayFromBottom") setFollowing(false);
			}
			lastTouchY = y;
		};
		const onKeyDown = (e: KeyboardEvent): void => {
			const target = e.target;
			const editable =
				target instanceof HTMLElement &&
				(target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
			const intent = timelineKeyboardScrollIntent({
				key: e.key,
				shiftKey: e.shiftKey,
				editableTarget: editable,
			});
			if (intent !== "none") {
				scrollIntentRef.current = intent;
				pendingSessionRestoreRef.current = null;
				if (intent === "awayFromBottom") setFollowing(false);
			}
		};
		scroller.addEventListener("wheel", onWheel, { passive: true });
		scroller.addEventListener("touchstart", onTouchStart, { passive: true });
		scroller.addEventListener("touchmove", onTouchMove, { passive: true });
		window.addEventListener("keydown", onKeyDown);
		return () => {
			scroller.removeEventListener("wheel", onWheel);
			scroller.removeEventListener("touchstart", onTouchStart);
			scroller.removeEventListener("touchmove", onTouchMove);
			window.removeEventListener("keydown", onKeyDown);
		};
	}, []);

	const followKey = `${entries.length}:${stream !== null}:${activeTools.size}:${working}`;
	// Live-streaming assistant row: the last assistant entry while the
	// session is working (GUI folds message_start into entries, so this is
	// the row whose text is still growing).
	const lastAssistantIdx = useMemo(() => {
		let idx = -1;
		entriesRef.current.forEach((e, i) => {
			if (e.type === "message" && e.message.role === "assistant") idx = i;
		});
		return idx;
	}, [topologyKey]);
	// Bot-chat read tracking (#W479, dsbot semantics): a person's prompt is a
	// message entry in 1:1 lanes and a room-message line in rooms/DMs. Any
	// later assistant message or bot room line consumes it; until then the
	// row's bottom clock slot reads 未读 instead of its timestamp.
	const botChatReplyTracking = useMemo(() => {
		let lastAgentIdx = -1;
		let lastPromptIdx = -1;
		entriesRef.current.forEach((e, i) => {
			if (e.type === "message") {
				if (e.message.role === "assistant") lastAgentIdx = i;
				else if (e.message.role === "user") lastPromptIdx = i;
			} else if (e.type === "custom_message" && e.customType === "room-message") {
				const speakerKind = roomSpeakerOf(e.details).kind;
				if (speakerKind === "bot") lastAgentIdx = i;
				else if (speakerKind === "person") lastPromptIdx = i;
			}
		});
		return { lastAgentIdx, lastPromptIdx };
	}, [topologyKey]);
	// Round anchor for the live ticker: the LAST user message timestamp
	// — the round's start, data-driven so a session
	// switch mid-round resumes the count instead of restarting it.
	const lastUserTs = useMemo(() => lastUserMessageTs(entriesRef.current), [topologyKey]);
	// Round-true tail: the last assistant entry must BELONG to the current
	// round (timestamp >= the last user message). Right after a send the
	// previous round's final message is still the last assistant entry —
	// mounting the live ticker on it makes "已用时 X 秒" appear under the
	// WRONG message until message_start lands (the jump the user saw).
	// Gate streamingLast on this, and render the ticker as a standalone
	// ghost row under the user message until the new entry exists.
	const lastAssistantEntry = lastAssistantIdx >= 0 ? entries[lastAssistantIdx] : undefined;
	const lastAssistantInRound =
		lastAssistantEntry?.type === "message" &&
		lastUserTs !== undefined &&
		new Date(lastAssistantEntry.message.timestamp).getTime() >= lastUserTs;
	useEffect(() => {
		// followKey is only ever a re-run trigger (the scroll itself is stateless).
		void followKey;
		const el = scrollerRef.current;
		if (el === null) return;
		// Sending a message always re-locks the bottom (user: sending should
		// scroll to the latest) — a fresh user entry means the user is
		// engaging with the tail again.
		if (entries.length > prevLenRef.current) {
			const last = entries[entries.length - 1] as { type?: string; message?: { role?: string } } | undefined;
			if (last?.type === "message" && last.message?.role === "user") {
				setFollowing(true);
				scrollIntentRef.current = undefined;
			}
			const headId = entries[0]?.id;
			if (headId !== undefined && headId !== prevHeadIdRef.current) {
				// Prepend (paged-in older history): the caller restores the
				// captured key anchor a frame after commit — suppress the
				// virtualizer's measure compensation meanwhile so the two
				// mechanisms can't shift the landing twice.
				sizeAdjustSuppressUntilRef.current = Date.now() + PREPEND_ADJUST_SUPPRESS_MS;
			}
			prevHeadIdRef.current = headId;
		}
		prevLenRef.current = entries.length;
		// Reconcile BEFORE sticking: a wheel upscroll one frame ahead of its
		// scroll event must not be swallowed by this commit (it would yank
		// the viewport back to the bottom and re-arm follow). The intent is
		// consumed here; later scroll events adjudicate by landing position.
		// Open grace: measurement chaos after a session switch must not
		// release follow either — the reconcile is skipped entirely (sticks
		// still run, and the grace-end timer guarantees the final landing).
		if (pendingSessionRestoreRef.current) return;
		const inGrace = Date.now() < openGraceUntilRef.current;
		if (!inGrace) {
			setFollowing(
				reconcileFollowingForContentAnchor({
					following: followingRef.current,
					metrics: {
						scrollTop: el.scrollTop,
						viewportHeight: el.clientHeight,
						contentHeight: el.scrollHeight,
					},
					lastObservedScrollTop: lastObservedScrollTopRef.current,
					userScrollIntent: scrollIntentRef.current,
				}),
			);
		}
		scrollIntentRef.current = undefined;
		// A held row owns the viewport while its disclosure animates: re-sticking
		// here would carry the clicked line out of the pane (this is the second
		// writer — the ResizeObserver pin is the other one).
		if (!holdActiveRef.current && anchorActionAfterContentChange(followingRef.current) === "stickToBottom") {
			programmaticScrollRef.current = true;
			el.scrollTop = el.scrollHeight;
			lastObservedScrollTopRef.current = el.scrollTop;
			syncScrolledAwayFromDom();
		}
	}, [followKey, entries, setFollowing]);

	// Launch pending send-flight AFTER scroll-to-bottom has settled (effect
	// declaration order) so the portal clone measures the final resting slot.
	// Kept outside the `enteringKeys` effect so subsequent non-user row churn
	// cannot cancel an in-flight RAF before the user bubble mounts.
	useEffect(() => {
		const pending = pendingFlightRef.current;
		if (!pending || pending.sessionKey !== sessionKey || !hasPendingSendFlight(sessionKey)) return;
		pendingFlightRef.current = null;

		const findTargetUserRow = (rootEl: HTMLElement): HTMLElement | null => {
			for (let i = pending.keys.length - 1; i >= 0; i -= 1) {
				const rawKey = pending.keys[i]!;
				const escaped =
					typeof CSS !== "undefined" && typeof CSS.escape === "function"
						? CSS.escape(rawKey)
						: rawKey.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
				const match = rootEl.querySelector<HTMLElement>(`.tr-vrow[data-entry-key="${escaped}"] .tr-row--user`);
				if (match) return match;
			}
			if (pending.welcomeInit) {
				const users = rootEl.querySelectorAll<HTMLElement>(".tr-row--user");
				return users[users.length - 1] ?? null;
			}
			const enteringUsers = rootEl.querySelectorAll<HTMLElement>('.tr-vrow[data-enter="true"] .tr-row--user');
			return enteringUsers[enteringUsers.length - 1] ?? null;
		};

		const launchFlight = (target: HTMLElement): void => {
			const isWelcome = pending.welcomeInit;
			const started = playSendFlight(target, {
				scopeKey: sessionKey,
				deferStartToPaint: isWelcome,
				...(isWelcome ? { onLanding: releaseWorkingGate } : {}),
			});
			if (isWelcome && started) {
				setWorkingGateActive(true);
				if (workingGateTimerRef.current) window.clearTimeout(workingGateTimerRef.current);
				workingGateTimerRef.current = window.setTimeout(() => {
					workingGateTimerRef.current = 0;
					setWorkingGateActive(false);
				}, 750);
			}
		};

		const rootEl = scrollerRef.current;
		const immediateTarget = rootEl ? findTargetUserRow(rootEl) : null;
		if (immediateTarget) {
			launchFlight(immediateTarget);
			return;
		}
		if (flightRetryRafRef.current) cancelAnimationFrame(flightRetryRafRef.current);
		flightRetryRafRef.current = requestAnimationFrame(() => {
			flightRetryRafRef.current = 0;
			const retryRoot = scrollerRef.current;
			if (!retryRoot || !hasPendingSendFlight(sessionKey)) return;
			const retryTarget = findTargetUserRow(retryRoot);
			if (retryTarget) launchFlight(retryTarget);
		});
	}, [renderRows, sessionKey, releaseWorkingGate]);

	// While following, ANY tail-ward content growth re-pins the bottom:
	// streaming deltas, images finishing decode, deferred code highlighting.
	// Once released, growth never pulls the reading position back (the
	// observer no-ops while !following). Observes .tr-root (the content),
	// not the scroller — the scroller's own box is layout-fixed. The pin
	// writes SYNCHRONOUSLY inside the ResizeObserver callback (pre-paint):
	// RO callbacks are already delivered once per frame with all observations
	// batched, and a fold/stream animation changes content height every frame
	// of its 220ms transition — deferring the write to rAF painted one frame
	// of bottom gap per frame (the collapse stutter: scrollHeight had moved
	// on by the time the deferred write landed).
	useEffect(() => {
		const content = rootRef.current;
		if (!content) return;
		const pinIfFollowing = (): void => {
			// Geometry first: a fold collapse while the user reads must drop the
			// back-to-bottom button even when the pin below no-ops (!following).
			syncScrolledAwayFromDom();
			if (!followingRef.current) return;
			// A held row owns the viewport for the lifetime of its disclosure
			// animation (see `holdRowPosition`): the reader clicked a line and it
			// must stay under the pointer, so re-sticking to the tail here would
			// throw it out of the pane — measured at −758px before this guard.
			if (holdActiveRef.current) return;
			// Belt & braces over the synchronous gesture release: never pin
			// while a fresh away-from-bottom intent is pending (the reconcile
			// that would consume it may not have run yet).
			if (scrollIntentRef.current === "awayFromBottom") return;
			const scroller = scrollerRef.current;
			if (!scroller || !followingRef.current) return;
			programmaticScrollRef.current = true;
			scroller.scrollTop = scroller.scrollHeight;
			lastObservedScrollTopRef.current = scroller.scrollTop;
			syncScrolledAwayFromDom();
		};
		const ro = new ResizeObserver(pinIfFollowing);
		ro.observe(content);
		const tailSibling = content.nextElementSibling;
		if (tailSibling) ro.observe(tailSibling);
		// The scroller's own box too: a window resize shrinks the viewport
		// without touching the content box — scrollTop stays put and the last
		// rows slide under the composer until something else re-pins. While
		// following, any viewport change must re-anchor the live edge.
		const scroller = scrollerRef.current;
		if (scroller) ro.observe(scroller);
		return () => {
			ro.disconnect();
		};
	}, []);

	// Active tools not already represented as toolCall blocks in committed rows or the stream ghost.
	// Memoized: the full-entry scan ran on EVERY render (not just entries
	// changes) — one of the per-frame O(n) loops the virtualization work
	// is eliminating.
	const tailTools = useMemo(() => {
		const renderedToolIds = new Set<string>();
		for (const entry of entries) {
			if (entry.type !== "message" || entry.message.role !== "assistant") continue;
			for (const block of entry.message.content) {
				if (block.type === "toolCall") renderedToolIds.add(block.id);
			}
		}
		if (stream !== null) {
			for (const block of stream.content) {
				if (block.type === "toolCall") renderedToolIds.add(block.id);
			}
		}
		const out: ActiveTool[] = [];
		for (const tool of activeTools.values()) {
			if (!renderedToolIds.has(tool.toolCallId)) out.push(tool);
		}
		return out;
	}, [entries, stream, activeTools]);

	/** The newest running tool, by start time. The phrase reads this — not
	 *  `tailTools`, which by design drops every call already rendered as a
	 *  toolCall block and is therefore usually empty exactly while a tool is
	 *  running (that emptiness is what pinned a working turn on 「正在理清思路」).
	 *  The stream's own tool blocks are not in `activeTools` yet, so a call
	 *  whose card is still streaming is covered by the stream check beside it. */
	const newestActiveTool = useMemo(() => {
		let newest: ActiveTool | undefined;
		for (const tool of activeTools.values()) {
			if (newest === undefined || tool.startedAt >= newest.startedAt) newest = tool;
		}
		return newest;
	}, [activeTools]);

	// Back-to-bottom (M1.10 批次 A, L2 float 规格): visible only when the
	// user has scrolled away (shouldShowBackToBottom semantics from the M1.3
	// state machine). The click re-arms follow and smooth-scrolls; the
	// in-flight animation's intermediate scroll events are adjudicated as
	// programmatic (smoothScrollRef) so they cannot cancel the re-follow.
	const backToBottom = useCallback((): void => {
		pendingSessionRestoreRef.current = null;
		if (sessionKey) rememberSessionScrollAnchor(sessionKey, null);
		setFollowing(true);
		scrollIntentRef.current = undefined;
		const scroller = scrollerRef.current;
		if (!scroller) return;
		smoothScrollRef.current = true;
		programmaticScrollRef.current = true;
		scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" });
	}, [sessionKey, setFollowing]);

	// Render ONE entry row (the virtualizer mounts only the viewport
	// window). Fold/turn/branch decoration all happens here — the
	// virtual-row wrapper itself is rendered by the list map in JSX.
	const hasForkBoundaryEntry = useMemo(() => entries.some(entry => readForkBoundaryData(entry) !== null), [entries]);
	const legacyForkBoundary =
		parentSession?.isFork === true && !hasForkBoundaryEntry
			? {
					source: "session" as const,
					parentSessionId: parentSession.id,
					...(parentSession.label ? { parentTitle: parentSession.label } : {}),
				}
			: null;

	const renderEntryRow = (absIdx: number, entry: SessionEntry, insideActivitySpan = false): ReactNode => {
		// Folded pre-compaction history: the toggle row replaces the first
		// compaction divider; everything before it renders null (its
		// virtual-row wrapper still mounts at estimate 0).
		if (folding && absIdx < firstCompactionIdx) return null;
		if (folding && absIdx === firstCompactionIdx) {
			return (
				<button
					key="compacted-fold"
					type="button"
					className="tr-divider tr-compacted-fold"
					title={t("transcript.showPreCompactionHistory")}
					onClick={() => setCompactedOpen(true)}
				>
					<span>{t("transcript.showPreCompactionHistoryWithCount", { count: String(firstCompactionIdx) })}</span>
				</button>
			);
		}
		const isAssistantMessage = entry.type === "message" && entry.message.role === "assistant";
		const before = entries[absIdx - 1];
		// Consecutive IRC rows between the same two agents share one route
		// header: a relayed back-and-forth otherwise repeats `a → b` on every
		// line. The pair key is direction-free, so a reply continues the route.
		const ircPair = ircPairKeyOf(entry);
		const ircContinued = ircPair !== null && ircPair === (before ? ircPairKeyOf(before) : null);
		// Room-speaker chains (#W253, dsbot syncGroupChains parity): adjacent
		// room-message lines from the same bot form one chain — the name row
		// shows on its head, the lead avatar on its tail.
		const roomKey = roomSpeakerKeyOf(entry);
		const roomChainPrev = roomKey !== null && roomKey === (before ? roomSpeakerKeyOf(before) : null);
		const afterEntry = entries[absIdx + 1];
		const roomChainNext = roomKey !== null && roomKey === (afterEntry ? roomSpeakerKeyOf(afterEntry) : null);
		// Orb ownership is TURN-scoped (orbAnchorByTurnStart): exactly one row
		// per turn carries the avatar, whether that row is the fold header, the
		// collapsed reply, or the first agent body of an unfolded turn. Rows
		// before the first turn start keep the legacy neighbour rule.
		const turnStartIdx = turnStartOf(absIdx);
		const orbAnchor = turnStartIdx === undefined ? undefined : orbAnchorByTurnStart.get(turnStartIdx);
		// The rail is TURN-scoped like the orb: every row of a turn that shows
		// an orb keeps the gutter's width, so the whole turn shares one left
		// edge. Only the anchor row paints the orb; the rest reserve the space.
		const turnShowsOrb = turnStartIdx === undefined || orbAnchor !== undefined;
		const rowRail = agentGutter !== "" && turnShowsOrb;
		const prevIsAssistant =
			before?.type === "message" && (before.message.role === "assistant" || before.message.role === "toolResult");
		// M1 turn header: rendered above the turn-start row (the user
		// prompt or an advisor note — shared isTurnStart semantics).
		// The frozen round duration keys off the turn-START ts (shared
		// recorder contract), with the reply-ts fallback for pre-anchor
		// snapshots.
		// Completed-round folding: working
		// entries between a user message and its final reply fold behind
		// a header once the round is done and isn't the live tail. The
		// header renders ABOVE the final assistant message; the in-span
		// working rows render only while that fold is expanded.
		// 隐藏工具活动 implies "collapsed into 活动": the fold owns the
		// process so nothing becomes unreachable. (foldOpenOf / foldDefaultOpen
		// live at component scope — fold keys are the round's user-message id,
		// stable across history prepends.)
		// The fold this row belongs to — by header row, by reply row, or by
		// sitting inside the span. ONE lookup drives everything below;
		// deriving the roles from separate finds is what lost the header for
		// turns whose first content row is not their reply (the header row
		// suppressed itself while the hoist onto the reply row never fired —
		// verified against a real 1721-entry journal: 34 folds, only 20
		// headers rendered).
		const fold = foldByEntry.get(absIdx);
		const foldOpen = fold !== undefined && foldOpenOf(fold);
		const foldClosed = fold !== undefined && !foldOpen;
		const foldRole =
			fold === undefined
				? "outside"
				: classifyFoldEntry(entries, fold, absIdx, {
						lane,
						botChat,
						hideTools: toolPolicy.hidden,
						isLiveFold: working && fold.endIdx === entries.length - 1,
					});
		const isReplyRow = foldRole === "reply";
		const isExemptRow = foldRole === "output-exempt" || foldRole === "error-exempt";
		const isKeptReplyRow = foldRole === "kept-reply";
		const isHeaderRow = fold !== undefined && absIdx === fold.headerIdx;
		// The usage row is the ROUND's final reply, whether or not the round has
		// a fold. Wire messages stamp usage on every assistant row, so the
		// anchor set keeps tool-call carriers from drawing their own stat line.
		// While a round is still working, an intermediate `toolUse` row must not
		// claim the turn's usage footer just because a later tool-only row has
		// no text block yet.
		const inFlightToolStep =
			working &&
			entry.type === "message" &&
			entry.message.role === "assistant" &&
			entry.message.stopReason === "toolUse";
		const usageHere =
			isAssistantMessage && !inFlightToolStep && (usageAnchorRows.has(absIdx) || absIdx === lastAssistantIdx);
		// Aggregate per-model steps & tokens across the round when >= 2 models
		// participated (Orchestrator Planner ⇄ Executor relay).
		let roundModels: TurnModelUsageBreakdown[] | undefined;
		if (usageHere) {
			const byModel = new Map<string, TurnModelUsageBreakdown>();
			const scanStart = turnStartIdx ?? 0;
			for (let scanIdx = scanStart; scanIdx <= absIdx; scanIdx++) {
				const candidate = entries[scanIdx];
				if (candidate?.type !== "message" || candidate.message.role !== "assistant") continue;
				const modelName = candidate.message.model?.trim();
				if (!modelName) continue;
				const providerName = candidate.message.provider?.trim() || undefined;
				const key = `${providerName ?? ""}\0${modelName}`;
				const u = candidate.message.usage;
				const stepTokens = (u?.input ?? 0) + (u?.cacheRead ?? 0) + (u?.cacheWrite ?? 0) + (u?.output ?? 0);
				const existing = byModel.get(key);
				if (existing) {
					existing.steps += 1;
					existing.totalTokens += stepTokens;
				} else {
					byModel.set(key, { provider: providerName, model: modelName, steps: 1, totalTokens: stepTokens });
				}
			}
			if (byModel.size > 1) {
				roundModels = [...byModel.values()];
			}
		}
		// A folded turn's avatar lives on its fold row (see renderRows); entries
		// never carry it, so the header row and the orb cannot drift apart.
		const rowOwnsOrb =
			fold !== undefined
				? false
				: turnStartIdx === undefined
					? !(isAssistantMessage && prevIsAssistant)
					: orbAnchor === absIdx;
		// Every process row of a closed fold collapses — the 活动 header is its own
		// row now, so the row it used to host no longer has to stay visible to carry
		// it.
		const inHiddenSpan = fold !== undefined && foldRole === "process";
		// ── 工具调用汇总 (Kimi parity) ────────────────────────────────────
		// An active run renders its HEAD slot as the one-line summary and
		// collapses its tail rows into zero-height slots (same .tr-fold-slot
		// animation the round fold uses); clicking the summary (or re-clicking
		// an expanded one) flips the run back to its full row sequence.
		// Suppressed when: the fold is closed (the 活动 header owns the
		// process), a run row is fold-exempt (widget/tail/hook rows are
		// artifacts, not noise) — the whole run renders 现状 then.
		const run = runByRowIdx.get(absIdx);
		const runBlocked = fold !== undefined && (run?.idxs.some(i => foldExemptHas(fold, i)) ?? false);
		const runActive = run !== undefined && !runBlocked && !foldClosed;
		const runOpen = runActive && runsExpanded.has(run.key);
		// The run row owns the summary in both states; its rows are mounted only
		// while the run is expanded.
		const isRunHidden = runActive && !runOpen;
		// Rows in the hidden span stay MOUNTED and collapse to height 0
		// (.tr-fold-slot, animatable via interpolate-size) so folding
		// animates both ways instead of popping in and out. Summarized run
		// tail rows take the same slot treatment.
		// Rows inside an activity-span share the outer fold slot so the whole
		// phase animates and scrolls as one coordinated unit. Only a collapsed
		// tool-run tail row needs its own inner fold slot.
		const collapsible = insideActivitySpan ? isRunHidden : inHiddenSpan || isRunHidden;
		// Collapsed turn = 活动 row + the answer: the reply row renders its
		// TEXT only (thinking/tool parts fold into the activity row). Exempt
		// mid-round assistant rows (carrying a failure, artifact, or media)
		// take the same filter while closed so succeeded sibling process calls
		// in the same assistant message fold away instead of leaking out.
		const exemptFoldClosedAssistant = foldClosed && isExemptRow && isAssistantMessage;
		const rowTextOnly = foldClosed && (isReplyRow || isKeptReplyRow || exemptFoldClosedAssistant);
		// A closed fold shows the 活动 header row + the reply (+ exempt widget
		// rows): every other row of the turn loses its body. The header keeps its
		// OWN row in both states — hoisting it onto the reply made the turn's
		// first row render nothing, which is why the avatar vanished on collapse
		// and why expanding jumped (the header moved rows instead of the content
		// growing).
		const hideRowContent = !insideActivitySpan && foldClosed && foldRole === "process";
		// Per-round work timer: the live tail row ticks from the
		// round start (last user message); completed rounds show
		// their frozen total under the final message. The frozen
		// total lives under the turn-START key (shared recorder
		// contract); pre-anchor snapshots keyed by this row's own
		// assistant ts stay readable via the fallback.
		const isTail = isAssistantMessage && absIdx === lastAssistantIdx;
		const streamingLast = working && isTail && lastAssistantInRound;
		const roundTimerKey = isAssistantMessage ? roundTimerKeys.get(absIdx) : undefined;
		const persistedDuration =
			entry.type === "message" &&
			entry.message.role === "assistant" &&
			usageHere &&
			typeof entry.message.duration === "number"
				? entry.message.duration
				: undefined;
		const roundDuration =
			(roundTimerKey !== undefined ? roundDurations?.get(roundTimerKey) : undefined) ??
			(isAssistantMessage ? roundDurations?.get(entry.message.timestamp) : undefined) ??
			persistedDuration;
		// 隐藏工具活动 hides the process EXCEPT (a) behind an expanded
		// 活动 row — asking to expand it outranks the setting — and
		// (b) during the live round, where the activity is the point.
		// Completed rounds are what the fold + the setting govern.
		// The row's own answer: the setting applies, minus the two places where
		// watching the work IS the point (an expanded fold, the live span).
		const hiddenToolsPolicy: ToolActivityPolicy = { ...toolPolicy, hidden: true, summarize: false };
		const hiddenRecoveredToolsPolicy: ToolActivityPolicy = {
			...toolPolicy,
			hidden: true,
			summarize: false,
			suppressErrors: true,
		};
		const shownToolsPolicy: ToolActivityPolicy = { ...toolPolicy, hidden: false };
		const rowHideTools = !insideActivitySpan && toolPolicy.hidden && !foldOpen && absIdx < liveFromIdx;
		const foldRecovered = foldClosed && fold !== undefined && isFoldTurnRecovered(entries, fold, absIdx);
		const rowToolPolicy = insideActivitySpan
			? shownToolsPolicy
			: rowHideTools || exemptFoldClosedAssistant
				? foldRecovered
					? hiddenRecoveredToolsPolicy
					: hiddenToolsPolicy
				: toolPolicy.hidden && (foldOpen || absIdx >= liveFromIdx)
					? shownToolsPolicy
					: toolPolicy;
		// Tail trim (opt-in): rows the running turn already scrolled past are
		// suppressed and counted on the first visible one. Only work rows and
		// only in the in-flight span (absIdx >= liveFromIdx) — a settled turn
		// belongs to its fold, and trimming it too would swap content under the
		// fold's own animation.
		const inLiveSpan = working && absIdx >= liveFromIdx;
		const trimmedByLiveTail = liveTrim !== null && inLiveSpan && absIdx < liveTrim.firstVisibleIdx;
		// When the boundary unit is a run, the indicator rides its synthetic
		// summary row instead (see renderRow's run case): the head entry row
		// is a zero-height slot while collapsed, and an indicator inside it
		// would never be seen.
		const liveMoreHere =
			liveTrim !== null && inLiveSpan && absIdx === liveTrim.firstVisibleIdx && !runByHeadIdx.has(absIdx);
		// The "+N more" line the trim counts behind: it rides the first VISIBLE
		// row, so it scrolls away with the work it describes instead of
		// stranding a count at the top of a long turn. It is a control, not a
		// count: the trimmed entries are all still in memory, and clicking
		// reveals the whole span (the trim exists for render/scroll cost, not
		// for hiding history — user: 光折叠了我也没法展开).
		const liveMoreLine = liveMoreHere ? (
			<Row
				key={`live-more-${entry.id}`}
				kind="assistant"
				gutter={rowOwnsOrb ? (agentGutter ?? t("settings.agent")) : ""}
				rail={!rowOwnsOrb && rowRail}
			>
				<button
					type="button"
					className="tr-live-more"
					onClick={() => setLiveTrimRevealed(true)}
					title={t("tools.expand")}
				>
					{t("tools.moreLinesWithCount", { count: String(liveTrim?.hiddenCount ?? 0) })}
				</button>
			</Row>
		) : null;
		// Bot-chat read state (dsbot semantics, entries-only): a prompt is
		// consumed once any agent entry lands after it (an assistant message
		// or a bot room line), or while the latest prompt sits behind the live
		// stream. Until then its bottom clock slot carries 未读.
		const isRoomMessage = entry.type === "custom_message" && entry.customType === "room-message";
		const isUserPrompt =
			(entry.type === "message" && entry.message.role === "user") ||
			(isRoomMessage && roomSpeakerOf(entry.details).kind === "person");
		const userUnread =
			botChat &&
			isUserPrompt &&
			botChatReplyTracking.lastAgentIdx <= absIdx &&
			!(stream && absIdx === botChatReplyTracking.lastPromptIdx);
		const stableEntryKey = entryViewKey(entry, absIdx);
		const body = trimmedByLiveTail ? null : collapsible || !hideRowContent ? (
			<Fragment key={stableEntryKey}>
				{liveMoreLine}
				{hideRowContent && !collapsible ? null : (
					<RowRailContext.Provider value={!rowOwnsOrb && rowRail}>
						<EntryRow
							entry={entry}
							results={results}
							active={activeTools}
							host={host}
							roomAvatar={roomAvatar}
							roomSpeakerTint={roomSpeakerTint}
							userGutter={userGutter}
							agentGutter={rowOwnsOrb ? agentGutter : ""}
							userPlain={userPlain}
							collapseLongUserMessages={collapseLongUserMessages}
							toolPolicy={rowToolPolicy}
							textOnly={rowTextOnly}
							settledReasoningPreview={policy.settledReasoningPreview}
							suppressThinking={thinkingGroups.suppressed.has(absIdx)}
							showTokenUsage={showTokenUsage}
							usageHere={usageHere}
							smoothStreaming={smoothStreaming}
							taskCardStyle={taskCardStyle}
							artifacts={turnArtifactsByFinal.get(entry.id)}
							turnFiles={turnSurfacesByFinal.files.get(entry.id)}
							presented={turnSurfacesByFinal.presented.get(entry.id)}
							sources={turnSurfacesByFinal.sources.get(entry.id)}
							errorAttempt={
								entry.id !== undefined ? errorPlan.ownedByAssistant.get(entry.id)?.attempt : undefined
							}
							ircContinued={ircContinued}
							roomChainPrev={roomChainPrev}
							roomChainNext={roomChainNext}
							thinkingLevel={thinkingLevel}
							roundModels={roundModels}
							widgetRevisions={artifactRevisions.widgetByCallId}
							supersededUiBlocks={artifactRevisions.supersededUiBlocks}
							canAutoRepairWidget={canAutoRepairWidget}
							streamingLast={streamingLast}
							disableReplyGuide={disableReplyGuide}
							working={working}
							roundDuration={roundDuration}
							onQuote={onQuote}
							onJumpToMessage={onJumpToMessage}
							onEdit={onEdit}
							onRetry={onRetry}
							onRevert={onRevert}
							onFork={onFork}
							onSpeak={onSpeak}
							onSaveImage={onSaveImage}
							botChat={botChat}
							directRoom={directRoom}
							unread={userUnread}
							reactionKey={botReactionKey(sessionKey, entry.id)}
							serverReactions={
								serverReactions ? (serverReactions.get(entry.id) ?? EMPTY_SERVER_REACTIONS) : undefined
							}
							onToggleReaction={
								onToggleReaction && sessionKey
									? emoji => onToggleReaction(sessionKey, entry.id, emoji)
									: undefined
							}
							onPreviewImage={openPreview}
							onOpenCompaction={onOpenCompaction}
							onCloseCompaction={onCloseCompaction}
							compactionOpen={openCompactionEntryId != null && entry.id === openCompactionEntryId}
							parentSessionLabel={parentSession?.label ?? null}
							onOpenParentSession={onOpenParentSession}
							speaking={speakingId != null && speakingId === entry.id}
							onStopSpeak={onStopSpeak}
							retryTarget={retryTargets.get(entry.id) ?? null}
							advisorOpen={advisorOpenIds.has(advisorKeyOf(entry))}
							onToggleAdvisor={toggleAdvisorOpen}
							renderTranscriptNode={renderTranscriptNode}
							renderMcpApp={renderMcpApp}
						/>
					</RowRailContext.Provider>
				)}
			</Fragment>
		) : null;
		// Summarized run tail rows stay collapsed even inside an OPEN fold —
		// the run's own summary line owns their visibility now.
		const slotOpen = foldOpen && !isRunHidden;
		const slotClass = `tr-fold-slot${slotOpen ? " tr-fold-slot--open" : ""}`;
		const row = collapsible ? (
			// Hidden span rows stay MOUNTED inside the slot and collapse to
			// height 0, so folding animates both ways (returning null popped
			// rows in and out). A closed slot is inert: its content is clipped
			// visually but would otherwise stay in the tab order and the
			// accessibility tree.
			<div className={slotClass} inert={!slotOpen} aria-hidden={slotOpen ? undefined : true}>
				{body}
			</div>
		) : (
			// The standalone header already rides `body` for every row that is
			// not a collapsed slot; mounting it here as well drew the 活动 header
			// twice (and its orb with it) on expanded turns whose first content
			// row is not an assistant message.
			body
		);

		// Layer-1 branch bar: a message with MULTIPLE children gets
		// a switchable divider under it (hidden when the caller
		// provides no branch topology — plain linear sessions).
		// 分叉判定以 branchChildren(只含会话分叉 message)为准,不用调用方的
		// 全量 childCount——后者把 compaction/custom 簿记兄弟也算成孩子,会
		// 在轮中间冒出假"2 个分支"条;count 与可切换列表因此永远一致。
		const kids = (branchChildren.get(entry.id) ?? []).map(c => ({
			id: c.id,
			label: entryLabelOf(c),
			time: branchClock((c as { timestamp?: unknown }).timestamp),
		}));
		// 锚点行折进零高度槽(折叠段隐藏跨距 / 汇总尾行)时分叉条随之隐藏:
		// 它留在原像素位置不动,折叠动画期间看起来就是"位置变来变去"。
		const anchorCollapsed =
			(insideActivitySpan && foldClosed) || hideRowContent || (collapsible && (!foldOpen || isRunHidden));
		if (branchInfo && !anchorCollapsed && kids.length > 1 && entry.type === "message") {
			return (
				<div key={stableEntryKey} className="tr-branch-wrap">
					{row}
					<BranchBar
						count={kids.length}
						childrenLabels={kids}
						activeChildId={activeChildOf(entry.id)}
						onPick={id => branchInfo.onSwitchBranch?.(id)}
					/>
				</div>
			);
		}
		return row;
	};

	// One row of the synthetic list: the fold header and the run summary are rows
	// of their own, so no content row ever hosts them.
	const renderRow = (row: RenderRow): ReactNode => {
		if (row.kind === "bot-exchange-group") {
			return (
				<Row kind="custom" gutter="" botChat={botChat}>
					<BotExchangeGroupMarker peers={row.peers} count={row.count} host={host} />
				</Row>
			);
		}
		if (row.kind === "thinking") {
			// Synthetic row inside the assistant column. The rail is reserved only
			// when this transcript actually paints a gutter rail (agentGutter non-
			// empty): ChatView passes "" so every row of a turn is flush-left, and a
			// hardcoded rail indented the ThinkingGroup 40/64px past the fold header
			// and the reply it belongs to (W525).
			const content = (
				<Row kind="assistant" gutter="" rail={agentGutter !== ""}>
					<ThinkingGroup group={row.group} />
				</Row>
			);
			return row.fold !== undefined ? <FoldRegion open={foldOpenOf(row.fold)}>{content}</FoldRegion> : content;
		}
		if (row.kind === "fold") {
			// `liveProcessDetail`: while a round is still running (only
			// compact/standard fold it), its header names what is happening now
			// instead of only category counts.
			const detail =
				policy.liveProcessDetail && working && row.fold.endIdx === entries.length - 1 && row.fold.preview !== ""
					? row.fold.preview
					: undefined;
			return (
				<Row kind="assistant" gutter={agentGutter ?? t("settings.agent")}>
					<RoundFoldHeader
						fold={row.fold}
						open={foldOpenOf(row.fold)}
						onToggle={head => toggleFold(foldKeyOf(row.fold), !foldOpenOf(row.fold), head)}
						startTs={entries[row.fold.startIdx]?.timestamp ?? entries[row.fold.headerIdx]?.timestamp}
						detail={detail}
						showToolDuration={policy.mode !== "compact"}
						onOpenTrace={
							onOpenTrace === undefined
								? undefined
								: () => {
										// A round still running is traced live: its journal has no
										// row for the tool it is waiting on, and its total is the
										// time so far, not a finished duration.
										const running = working && row.fold.endIdx === entries.length - 1;
										const trace = buildTurnTrace(
											entries,
											row.fold.startIdx,
											row.fold.endIdx,
											running ? { now: Date.now(), active: [...activeTools.values()] } : undefined,
										);
										if (trace !== null) {
											onOpenTrace(trace, {
												startIdx: row.fold.startIdx,
												endIdx: row.fold.endIdx,
												...(running ? { live: true } : {}),
											});
										}
									}
						}
					/>
				</Row>
			);
		}
		const renderRunRow = (run: ToolRunSummary): ReactNode => {
			const runTurnStart = turnStartOf(run.headIdx);
			const runRail = agentGutter !== "" && orbAnchorByTurnStart.get(runTurnStart ?? -1) !== undefined;
			// Trim boundary on this run: the "+N more" line rides the summary
			// row (the head entry row below it is a zero-height slot).
			const boundaryHere =
				liveTrim !== null && run.headIdx === liveTrim.firstVisibleIdx && run.headIdx >= liveFromIdx;
			return (
				<Row kind="assistant" gutter="" rail={runRail}>
					{boundaryHere ? (
						<button
							type="button"
							className="tr-live-more"
							onClick={() => setLiveTrimRevealed(true)}
							title={t("tools.expand")}
						>
							{t("tools.moreLinesWithCount", { count: String(liveTrim.hiddenCount) })}
						</button>
					) : null}
					<ToolRunLine run={run} open={runsExpanded.has(run.key)} onToggle={head => toggleRun(run.key, head)} />
				</Row>
			);
		};
		const renderWithOmittedRestorers = (targetEntry: SessionEntry, node: ReactNode): ReactNode => {
			const restore = host?.restoreEntryPayload;
			if (!restore) return node;
			const ids = omittedEntryIdsForRow(targetEntry, omittedResultIds);
			if (ids.length === 0) return node;
			return (
				<>
					{ids.map(id => (
						<OmittedPayloadRestorer key={id} entryId={id} restore={restore} />
					))}
					{node}
				</>
			);
		};
		if (row.kind === "activity-span") {
			const open = foldOpenOf(row.fold);
			return (
				<div
					className="tr-activity-slot"
					data-activity-span=""
					data-live={row.isLive ? "true" : "false"}
					data-open={open ? "true" : "false"}
				>
					<FoldRegion open={open}>
						<ActivitySpanBody
							render={() => {
								const spanChildren = row.rows.map(inner => {
									if (inner.kind === "run") {
										return <Fragment key={inner.key}>{renderRunRow(inner.run)}</Fragment>;
									}
									const item = entries[inner.entryIdx];
									if (item === undefined) return null;
									const node = renderEntryRow(inner.entryIdx, item, true);
									return <Fragment key={inner.key}>{renderWithOmittedRestorers(item, node)}</Fragment>;
								});
								return useActivityViewport ? (
									<ActivityScrollViewport open={open} live={row.isLive}>
										{spanChildren}
									</ActivityScrollViewport>
								) : (
									spanChildren
								);
							}}
						/>
					</FoldRegion>
				</div>
			);
		}
		if (row.kind === "run") return renderRunRow(row.run);
		const entry = entries[row.entryIdx];
		if (entry === undefined) return null;
		const node = renderEntryRow(row.entryIdx, entry);
		// Payload-omitted rows (heavy blocks shipped as empty shells) restore
		// their full entry on first display — only window-mounted rows pay.
		return renderWithOmittedRestorers(entry, node);
	};

	// Tail rows (stream, pre-stream ticker, unpaired running tools) belong to
	// the live turn. They keep the orb only when that turn has no committed
	// row owning it yet — otherwise the running answer added a second orb at
	// the bottom of a turn that already displayed one.
	const tailTurnStart = turnUnits.at(-1)?.startIdx;
	const tailOwnsOrb = orbAnchorByTurnStart.get(tailTurnStart ?? -1) === undefined;
	// The live turn's own rows keep the rail when a committed row already
	// owns the orb: the running answer must not start flush-left mid-turn.
	const tailRail = agentGutter !== "" && tailTurnStart !== undefined && !tailOwnsOrb;

	/**
	 * Layout travels as data attributes rather than props threaded through every
	 * row: the rows are memoized and virtualized, and a width that changes
	 * should restyle the column, not remount forty message bodies.
	 */
	const layoutData = {
		"data-message-layout": messageLayout,
		"data-view-mode": policy.mode,
		"data-lane": lane,
		...(typeof messageWidth === "number" ? { "data-message-width": String(Math.round(messageWidth)) } : {}),
		// The stylesheet reads the cap as a custom property: a `calc()` on the
		// body cannot see a data attribute, and inline max-width on the root
		// would cap the whole column rather than the message.
		...(showThinking === false ? { "data-show-thinking": "false" } : {}),
		style:
			typeof messageWidth === "number"
				? ({ "--message-w": String(Math.round(messageWidth)) } as CSSProperties)
				: undefined,
	} as const;

	const openInSideHandler = useMemo(
		() =>
			onOpenImageInPanel
				? (item: { src: string; alt?: string }) => {
						void onOpenImageInPanel({ src: item.src, alt: item.alt ?? t("settings.attachment") });
					}
				: null,
		[onOpenImageInPanel],
	);
	return (
		<ImageSideOpenContext.Provider value={openInSideHandler}>
			<SwipeReplyDisabledContext.Provider value={compact === true}>
				<div
					ref={resolveScroller}
					className={`tr-root${compact === true ? " tr-root--compact" : ""}`}
					// Anchor ownership: while following the tail the bottom pin is the only
					// writer (see the `.tr-root[data-follow]` rule); up in history the
					// browser's own scroll anchoring compensates for heights that change
					// above the reader instead of the virtualizer doing it per row.
					data-follow={followingUi ? "1" : undefined}
					data-colorblind={colorBlind ? "true" : undefined}
					{...layoutData}
				>
					{/* Top sticky user pill removed — ReplyGuide owns top navigation. */}
					{entries.length === 0 &&
						stream === null &&
						!working &&
						(emptySlot ?? <div className="tr-empty">{t("transcript.noActivityYet")}</div>)}
					{/* Slim sentinel at the top of the list: paging trigger only.
					 *  Spacing above the mounted window comes from the virtual
					 *  spacer below — the scrollbar now reflects the FULL loaded
					 *  history. */}
					{/* Terminal paging state. The load-more affordances (rail control, top-edge
					 *  hover) disappear once history is unreachable; this says why, instead of
					 *  leaving the user staring at a transcript that silently stops growing. */}
					{historyBlocked && (
						<div className="tr-window-blocked" role="status">
							{t("settings.olderHistoryUnavailable")}
						</div>
					)}
					<div ref={sentinelRef} className="tr-window-top" aria-hidden="true" />
					{loadingOlder && (
						<div className="tr-window-loading" aria-hidden="true">
							<span className="tr-window-loading-bar" />
						</div>
					)}
					{legacyForkBoundary && (
						<ForkBoundaryCard
							data={legacyForkBoundary}
							fallbackParentLabel={parentSession?.label ?? null}
							onOpenParentSession={onOpenParentSession}
							legacy
						/>
					)}
					{topSpacerHeight > 0 && (
						<div
							className="tr-virtual-spacer tr-virtual-spacer--top"
							style={{ height: topSpacerHeight }}
							aria-hidden="true"
						/>
					)}
					{windowRows.map((row, offset) => (
						<div
							key={row.key}
							data-row-index={windowed.startIndex + offset}
							data-entry-key={row.key}
							data-entry-ts={row.kind === "entry" ? entries[row.entryIdx]?.timestamp : undefined}
							data-enter={row.kind === "entry" && enteringKeys.has(row.key) ? "true" : undefined}
							data-turn-settled={row.kind === "entry" && settledKey === row.key ? "true" : undefined}
							className="tr-vrow"
							aria-hidden={
								row.kind === "entry" && folding && row.entryIdx < firstCompactionIdx ? true : undefined
							}
						>
							{renderRow(row)}
						</div>
					))}
					{bottomSpacerHeight > 0 && (
						<div
							className="tr-virtual-spacer tr-virtual-spacer--bottom"
							style={{ height: bottomSpacerHeight }}
							aria-hidden="true"
						/>
					)}
					{stream !== null && (
						<Row
							kind="assistant"
							gutter={tailOwnsOrb ? (agentGutter ?? t("settings.agent")) : ""}
							rail={tailRail}
						>
							<AssistantBody
								message={stream}
								results={results}
								active={activeTools}
								pending={!streamDone}
								working
								roundDuration={
									// Ghost stream row: the round froze under the turn-start
									// key; the stream-ts fallback keeps pre-anchor snapshots
									// (reply-ts keys) readable.
									roundDurations?.get(lastUserTs ?? Number.NaN) ?? roundDurations?.get(stream.timestamp)
								}
								host={host}
								toolPolicy={toolPolicy}
								showTokenUsage={showTokenUsage}
								usageHere
								smoothStreaming={smoothStreaming}
								taskCardStyle={taskCardStyle}
								thinkingLevel={thinkingLevel}
								onPreviewImage={openPreview}
								renderMcpApp={renderMcpApp}
							/>
						</Row>
					)}
					{tailTools.length > 0 && !toolPolicy.hidden && (
						<Row
							kind="assistant"
							gutter={tailOwnsOrb && stream === null ? (agentGutter ?? t("settings.agent")) : ""}
							rail={tailRail}
						>
							{tailTools.map(tool => (
								<div key={tool.toolCallId} className="tr-tail-tool-enter">
									<ToolCard
										toolCallId={tool.toolCallId}
										name={tool.toolName}
										intent={tool.intent}
										args={tool.args}
										running
										startedAt={tool.startedAt}
										partialResult={tool.partialResult}
										host={host}
										taskCardStyle={taskCardStyle}
										onPreviewImage={openPreview}
										renderMcpApp={renderMcpApp}
									/>
								</div>
							))}
						</Row>
					)}
					{/* The turn's live presence, at the very tail: it stands where the
					 * next output will land and stays for the WHOLE turn — a bot's text
					 * in the middle of a turn is not its end, and the engine may spend
					 * minutes writing a file before the next step shows (OpenMausBot's
					 * rule). One live timer per session: an in-message ticker would
					 * duplicate it, so a streaming reply no longer carries one; each
					 * COMPLETED round keeps its frozen total under its final message. */}
					{working &&
						lastUserTs !== undefined &&
						(!workingGateActive || stream !== null || newestActiveTool !== undefined) && (
							<Row
								kind="assistant"
								gutter={tailOwnsOrb && stream === null ? (agentGutter ?? t("settings.agent")) : ""}
								rail={tailRail}
							>
								<div className="tr-ghost-working">
									<TailPresence
										visible={working}
										phrase={livePhraseFor({
											working,
											streaming: stream !== null,
											approvals,
											paused,
											toolName: newestActiveTool?.toolName ?? null,
											partialResult: newestActiveTool?.partialResult,
										})}
										seed={sessionKey ?? ""}
										since={lastUserTs}
										/* A quiet count only means "nothing is arriving": while a
										 * tool or the stream is live, the turn is working and
										 * `entries` simply has not been appended to. Reporting it
										 * then is the bug that made a 5:55 tool run read as
										 * 「暂无新输出」. */
										quietMs={
											stream === null && newestActiveTool === undefined ? quietSince(entries) : undefined
										}
										avatar={tailAvatar}
										badge={tailBadge}
										detail={tailDetail}
									/>
								</div>
							</Row>
						)}
					{/* Back to bottom — sticky LAST child of .tr-root: its natural
			    position is the content tail, so while the tail is below the
			    viewport the sticky constraint pins the button to the pane
			    bottom; near the tail it settles into flow. Visibility needs
			    BOTH the released intent AND live geometry (scrolledAway):
			    intent alone lingers after fold collapses shrink the content
			    below the viewport. */}
					{shouldShowBackToBottom(followingUi, entries.length, scrolledAway) && (
						<button
							ref={registerComposerInsetReader}
							type="button"
							className="tr-back-bottom"
							style={
								registerComposerInsetReader
									? {
											bottom:
												"calc(24px + var(--chat-composer-inset, 0px) + var(--chat-floating-panel-clearance, 0px))",
										}
									: undefined
							}
							onClick={backToBottom}
							aria-label={t("transcript.backBottom")}
							title={t("transcript.backBottom")}
						>
							<ArrowDown size={15} strokeWidth={2.2} />
						</button>
					)}
					{/* The pre-stream thinking state is carried by the input-above
			    status bar (orb + text) — a transcript row with its own gutter
			    orb + 思考中 duplicated it (user: 俩 orbs and thinking). */}
					<ImageLightbox
						items={previewImg?.items ?? []}
						index={previewImg?.index ?? null}
						originRect={previewImg?.originRect ?? null}
						originEl={previewImg?.originEl ?? null}
						stageName={sharedSurfaceTransitionAllowed() ? "transcript-image" : undefined}
						onClose={closePreview}
						onIndexChange={i => setPreviewImg(prev => (prev ? { ...prev, index: i } : prev))}
						onEdit={onEditImage ? editFromPreview : undefined}
					/>
					<QuoteHighlightLayer rootRef={rootRef} marks={quoteMarks} />
				</div>
			</SwipeReplyDisabledContext.Provider>
		</ImageSideOpenContext.Provider>
	);
});
