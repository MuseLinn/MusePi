/**
 * Transcript message-content renderers: pure entry -> JSX building blocks
 * (user/assistant/tool bodies, thinking blocks, round fold headers, TTSR &
 * advisor cards) plus the conversation.chat.node compat seat and its dispatch
 * helper. Extracted from Transcript.tsx — the windowed list, Row chrome and
 * EntryRow dispatch stay there; they import from this module.
 */

import { ChannelBrandIcon, FoldRegion, Reveal, useFloatingMenu } from "@musepi/client-ui-primitives/client";
import type {
	AssistantMessage,
	ImageContent,
	MessageDisplayContext,
	SessionEntry,
	TextContent,
	ToolResultMessage,
	VideoContent,
} from "@musepi/pi-wire";
import { entryStartMs } from "@musepi/pi-wire";
import { ChartNoAxesColumn, ChevronRight, CircleAlert, Clock, Gauge } from "lucide-react";
import type { ComponentType, MouseEvent, ReactNode } from "react";
import { createElement, Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import { useLocale } from "../../i18n/use-locale.js";
import { useResolvedImageItems } from "../../lib/blob-image";
import type { ActiveTool } from "../../lib/client";
import { fmtDuration } from "../../lib/format.js";
import { openFileInPanel } from "../../lib/open-file-panel.js";
import { collapseStyle, useCollapseHeight } from "../../lib/use-collapse.js";
import type { McpAppToolCardMeta } from "../../mcp-apps/tool-card-meta";
import {
	type DisplayContext,
	displayContextQuote,
	normalizeDisplayContexts,
	officeQuoteLocation,
	textWithoutDisplayContext,
} from "../../messages/display-context";
import type { ToolRenderHost } from "../../tool-render";
import { ResultVideo } from "../../tool-render/parts";
import { type PresentedFile, PresentFilesCard } from "../../tool-render/presented.js";
import { BotMessageMarker } from "../../tool-render/tools/bot-marker";
import { browserActionLabel, type BrowserOperationAction } from "../../tool-render/tools/browser-activity";
import { hasRunCodeStandaloneSurface } from "../../tool-render/tools/run-code.js";
import { detailsRecord } from "../../tool-render/util.js";
import type { WidgetRevisionInfo } from "./artifact-revisions";
import { CanvasJumpCard, extractCanvasJumpBlocks } from "./canvas-jump";
import { TurnErrorBody } from "./error-notice.js";
import { fileTypeBadge } from "./file-badge.js";
import { type FileCardItem, FileCards } from "./FileCards";
import { ImageCardStack } from "./image-card-stack";
import { ImageStatusGrid, type ImageStatusSlot } from "./image-status-grid";
import { type InlineRef, parseInlineRefs } from "./inline-refs";
import { Markdown } from "./Markdown";
import { compactPathLabel, scanPathRefs, scanUrlRefs } from "./path-refs";
import { requestQuoteReveal } from "./quote-highlight";
import type { RoundFold, ToolRunSummary } from "./round-collapse";
import { splitThinkingSentences } from "./thinking-sentences";
import { type ToolActivityPolicy, toolRowHidden } from "./tool-activity-policy";
import { isArtifactTool, resultDeliverablePicturesOf, resultPicturesOf } from "./tool-media";
import { ToolCard } from "./ToolCard";
import { TurnFilesCard } from "./turn-files-card.js";
import type { TurnFileChange } from "./turn-files.js";
import { TurnSourcesCard } from "./turn-sources-card.js";
import type { TurnSources } from "./turn-sources.js";
import { isUsageReport, parseUsageReport, UsageCard } from "./usage-card";
import { useWorkingNow } from "./use-working-now";
import { UserAttachmentCards } from "./user-attachment-cards";
import { type AttachmentRef, parseAttachmentRefs } from "./user-attachments";

export function ThinkingBlock({
	text,
	redacted,
	streaming = false,
	durationMs,
	settledDetail = true,
}: {
	text: string;
	redacted?: boolean;
	/** True while the message is still being produced — sentences that MOUNT
	 *  during streaming play the fade-in once; settled blocks render plain
	 *  (no animation, no replay on expand). */
	streaming?: boolean;
	/** Request duration for the settled label (`思考过程 · 12s`). */
	durationMs?: number;
	/** Presentation policy: a settled row keeps its duration detail. Compact
	 *  mode drops it so the label carries status without numbers. */
	settledDetail?: boolean;
}): ReactNode {
	const [open, setOpen] = useState(false);
	// Auto-open while the model is thinking, auto-collapse ~1s after it
	// finishes (proma Reasoning AUTO_CLOSE_DELAY parity) — but ONLY until
	// the user touches the toggle: a manual expand/collapse is respected
	// and never overridden by the auto lifecycle.
	const userTouchedRef = useRef(false);
	const autoClosedRef = useRef(false);
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const stickToBottomRef = useRef(true);
	const toggle = (): void => {
		userTouchedRef.current = true;
		setOpen(v => !v);
	};
	useEffect(() => {
		if (!streaming || userTouchedRef.current) return;
		// Debounce auto-open slightly so ultra-short thoughts never flicker open-and-shut.
		const timer = setTimeout(() => {
			if (userTouchedRef.current) return;
			stickToBottomRef.current = true;
			setOpen(true);
		}, 260);
		return () => clearTimeout(timer);
	}, [streaming]);
	useEffect(() => {
		if (!streaming || !open || !stickToBottomRef.current) return;
		const el = scrollRef.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [text, open, streaming]);
	useEffect(() => {
		if (streaming || userTouchedRef.current || autoClosedRef.current) return;
		const timer = setTimeout(() => {
			autoClosedRef.current = true;
			setOpen(false);
		}, 500);
		return () => clearTimeout(timer);
	}, [streaming]);
	// Body lives in the shared FoldRegion track: opening mounts first, then the
	// track opens; closing lands at zero before the content unmounts.
	// Split into sentences for the progressive reveal while streaming.
	// Fence-aware: ``` blocks are atomic — a boundary inside a fence (JSON
	// `...`, a comment ending in ". ") must not split the fence across
	// sentences. Keys are STABLE indices: sentences already mounted never
	// remount (no replay on expand); only NEW sentences (mounting while
	// streaming) animate.
	const sentences = useMemo(() => (redacted ? [] : splitThinkingSentences(text)), [text, redacted]);
	// Every sentence renders. There is no render budget and no 展开全部: the
	// body is a bounded inline scroller (transcript.css `.tr-think-scroll`), so
	// a long reasoning dump costs the same fixed height whether it holds 8
	// sentences or 800, and the reader scrolls the thought in place instead of
	// a button swapping in a page-tall block that pushes the answer away.
	const shownSentences = sentences;
	// Settled label detail: the duration distinguishes a settled thought row
	// from a bare status line. Compact mode drops it.
	const showDuration = settledDetail && !streaming && !redacted && durationMs !== undefined;
	return (
		<div className="tr-think">
			<button type="button" className="tr-think-head" onClick={toggle}>
				{/* The same boxed affordance every foldable process row uses: the
				 *  glyph column is the anchor, so 思考过程 / 活动 / run summaries line
				 *  up on one x instead of three different chevron sizes. */}
				<span className="tr-round-fold-icon" aria-hidden>
					<ChevronRight size={12} className={`tr-chev${open ? " tr-chev--open" : ""}`} />
				</span>
				<span
					className={
						redacted ? undefined : streaming ? "tr-think-label" : "tr-think-label tr-think-label--settled"
					}
				>
					{redacted
						? t("transcript.redacted")
						: streaming
							? t("transcript.thinkingInProgress")
							: showDuration
								? `${t("transcript.thinkingProcess")} · ${fmtDuration(durationMs)}`
								: t("transcript.thinkingDone")}
				</span>
			</button>
			<FoldRegion open={open}>
				{/* One bounded scroller, not a truncation button: the thought keeps
				 *  its own scroll position and never grows the transcript without
				 *  limit. The scrollbar is hidden by contract (see
				 *  `docs/gui/design.md` §3c) — wheel, keyboard and touch still
				 *  scroll it. */}
				<div
					ref={scrollRef}
					className="tr-think-scroll"
					onScroll={e => {
						if (!streaming) return;
						const el = e.currentTarget;
						stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
					}}
				>
					<div className="tr-think-body">
						{redacted ? (
							t("transcript.text")
						) : shownSentences.length > 1 ? (
							shownSentences.map((s, i) => (
								// Sentences are anonymous text splits — the index is their identity.
								// Each sentence renders through Markdown (TUI parity: thinking
								// supports inline markdown); the div wrapper keeps the reveal
								// animation outside the markdown tree.
								<div key={i} className={`tr-think-sentence${streaming ? " tr-think-sentence--live" : ""}`}>
									<Markdown text={s} repair="off" />
								</div>
							))
						) : (
							<Markdown text={text} repair="off" />
						)}
					</div>
				</div>
			</FoldRegion>
		</div>
	);
}

export function ActivityScrollViewport({
	open,
	live,
	children,
}: {
	open: boolean;
	live: boolean;
	children: ReactNode;
}): ReactNode {
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const innerRef = useRef<HTMLDivElement | null>(null);
	const stickRef = useRef(live);
	const prevLiveRef = useRef(live);
	const prevOpenRef = useRef(open);

	const syncFades = useCallback((el: HTMLDivElement): void => {
		const top = el.scrollTop > 2;
		const bottom = el.scrollHeight - el.scrollTop - el.clientHeight > 2;
		if ((el.dataset.fadeTop === "true") !== top) {
			if (top) el.dataset.fadeTop = "true";
			else delete el.dataset.fadeTop;
		}
		if ((el.dataset.fadeBottom === "true") !== bottom) {
			if (bottom) el.dataset.fadeBottom = "true";
			else delete el.dataset.fadeBottom;
		}
	}, []);

	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		const becameLive = live && !prevLiveRef.current;
		const becameOpen = open && !prevOpenRef.current;
		prevLiveRef.current = live;
		prevOpenRef.current = open;
		if (becameLive) stickRef.current = true;
		if (!open) return;
		if (live && stickRef.current) {
			el.scrollTop = el.scrollHeight;
		} else if (becameOpen && !live) {
			el.scrollTop = 0;
		}
		syncFades(el);
	}, [open, live, syncFades]);

	useEffect(() => {
		const el = scrollRef.current;
		const inner = innerRef.current;
		if (!el || !inner) return;
		const update = (): void => {
			if (live && open && stickRef.current) {
				el.scrollTop = el.scrollHeight;
			}
			syncFades(el);
		};
		update();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(update);
		observer.observe(el);
		observer.observe(inner);
		return () => observer.disconnect();
	}, [live, open, syncFades]);

	return (
		<div
			ref={scrollRef}
			className="tr-activity-scroll"
			data-activity-scroll=""
			data-live={live ? "true" : "false"}
			onScroll={event => {
				const el = event.currentTarget;
				if (live) {
					stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 28;
				}
				syncFades(el);
			}}
		>
			<div ref={innerRef} className="tr-activity-scroll-inner">
				{children}
			</div>
		</div>
	);
}

/** One reasoning block inside a {@link ThinkingGroup}. */
export interface ThinkingGroupItem {
	key: string;
	text: string;
	redacted?: boolean;
	durationMs?: number;
	streaming?: boolean;
}

/** The collected reasoning blocks of one activity span (W466). More than one
 *  thought in a turn collapses into one compact "思考过程 ×N · 总耗时" fold
 *  instead of a column of identical thought rows; expanding shows every
 *  collected thought in one bounded scroller. */
export interface ThinkingGroupData {
	id: string;
	count: number;
	/** Sum of the recorded request durations (undefined when none recorded). */
	totalMs?: number;
	inProgress?: boolean;
	items: ThinkingGroupItem[];
}

export function ThinkingGroup({ group }: { group: ThinkingGroupData }): ReactNode {
	const [open, setOpen] = useState(false);
	const parts = [`${t("transcript.thinkingProcess")} ×${group.count}`];
	if (group.totalMs !== undefined && group.totalMs > 0) {
		parts.push(t("transcript.thinkingGroupTotal", { duration: fmtDuration(group.totalMs) }));
	}
	if (group.inProgress) parts.push(t("transcript.thinkingInProgress"));
	return (
		<div
			className={`tr-think tr-think-group${open ? " tr-think-group--open" : ""}`}
			data-thinking-group
			data-count={group.count}
			data-open={open ? "true" : "false"}
		>
			<button
				type="button"
				className="tr-think-head tr-think-group-head"
				aria-expanded={open}
				onClick={() => setOpen(value => !value)}
			>
				<span className="tr-round-fold-icon" aria-hidden>
					<ChevronRight size={12} className={`tr-chev${open ? " tr-chev--open" : ""}`} />
				</span>
				<span className="tr-think-label tr-think-label--settled tr-think-group-label">{parts.join(" · ")}</span>
			</button>
			<FoldRegion open={open}>
				<div className="tr-think-scroll tr-think-group-scroll">
					<div className="tr-think-body">
						{group.items.map((item, index) => (
							<div
								key={item.key}
								className="tr-think-group-item"
								data-streaming={item.streaming ? "true" : undefined}
							>
								<div className="tr-think-group-item-head">
									<span className="tr-think-group-item-index">{`#${index + 1}`}</span>
									<span className="tr-think-group-item-duration">
										{item.durationMs !== undefined
											? fmtDuration(item.durationMs)
											: t("transcript.traceUnTimed")}
									</span>
								</div>
								<div className="tr-think-sentence">
									{item.redacted ? t("transcript.redacted") : <Markdown text={item.text} repair="off" />}
								</div>
							</div>
						))}
					</div>
				</div>
			</FoldRegion>
		</div>
	);
}

/** Long-thinking display: the body is an inline scroll box with this maximum
 *  height (see `docs/gui/design.md` §3c). Past it the thought scrolls in place
 *  rather than growing the transcript, so the answer below never gets pushed
 *  off screen by a reasoning dump. */
export const THINK_MAX_H = "min(40vh, 340px)";

export function msgText(msg: { content?: unknown }): string {
	const c = msg.content;
	if (typeof c === "string") return c;
	if (Array.isArray(c)) {
		return c
			.filter((b): b is { type: "text"; text: string } => typeof b === "object" && b !== null && b.type === "text")
			.map(b => b.text)
			.join(" ");
	}
	return "";
}

/** A custom-role message on the live message seam. `WireMessage` declares
 *  provider roles only, but the daemon forwards every agent message — advisor
 *  cards, async-job results, IRC relay, hook notices — on the same
 *  message_start/update/end events, and persists them as `custom_message`
 *  entries. */
export interface LiveCustomMessage {
	customType: string;
	content: string | (TextContent | ImageContent)[];
	display: boolean;
	details?: unknown;
	timestamp: number;
}

/** Narrow an untyped live message to its custom-role shape, or undefined when
 *  it is an ordinary provider message. */
export function readLiveCustomMessage(message: unknown): LiveCustomMessage | undefined {
	if (typeof message !== "object" || message === null) return undefined;
	const customType = "customType" in message ? message.customType : undefined;
	if (typeof customType !== "string") return undefined;
	const content = "content" in message ? message.content : undefined;
	if (typeof content !== "string" && !Array.isArray(content)) return undefined;
	const display = "display" in message ? message.display : undefined;
	const details = "details" in message ? message.details : undefined;
	const timestamp = "timestamp" in message ? message.timestamp : undefined;
	return {
		customType,
		// Per-block validation belongs to the renderer (MsgContent switches on
		// each block type); the seam guarantees only string-or-block-array.
		content: content as LiveCustomMessage["content"],
		display: typeof display === "boolean" ? display : true,
		...(details !== undefined ? { details } : {}),
		timestamp: typeof timestamp === "number" ? timestamp : Date.now(),
	};
}

/** 分支拓扑只统计会话分叉:普通 provider 消息。custom 角色消息(顾问卡、
 *  IRC、async 结果——live 消息缝上的插入展示卡)与 custom /
 *  model_change / thinking_level_change 等非 message 簿记条目都不是分叉;
 *  历史 rekey 保留直接父链(非 message 节点也在链上);分支判定仍只计
 *  message——展示卡若计入 children 索引,同父的卡和消息会凭空凑出
 *  "2 个分支"。 */
export function isBranchFormingEntry(entry: SessionEntry): boolean {
	if (entry.type !== "message") return false;
	return readLiveCustomMessage(entry.message) === undefined;
}

/** conversation.chat.node seat 派发键 (DSH `conversation.chat.node` entryKey 类比):
 *  entry / message role -> 稳定渲染器 kind 字符串。宿主(调用方)按此派发到
 *  注册的 seat 渲染器;内置类型(a message/compaction/…) 走内建渲染,扩展可
 *  追加 (augment,经 `children`) 或贡献新 kind。 */
export function transcriptNodeKind(entry: SessionEntry): string {
	switch (entry.type) {
		case "message": {
			// Custom-role messages cross the live message seam (advisor cards,
			// async results, IRC relay) even though the wire type declares only
			// provider roles. They render through the custom-message body, so
			// they dispatch on customType exactly like `custom_message` entries.
			const custom = readLiveCustomMessage(entry.message);
			if (custom) return `custom_message:${custom.customType}`;
			const role = entry.message.role;
			switch (role) {
				case "user":
					return "message:user";
				case "assistant":
					return "message:assistant";
				case "toolResult":
					return "message:tool_result";
				case "bashExecution":
					return "message:bash_execution";
				case "developer":
					return "message:developer";
				default:
					return `message:${role}`;
			}
		}
		case "custom_message":
			return `custom_message:${entry.customType}`;
		case "compaction":
			return "compaction";
		case "branch_summary":
			return "branch_summary";
		case "custom":
			return typeof entry.customType === "string" && entry.customType ? `custom:${entry.customType}` : "custom";
		case "model_change":
			return "model_change";
		case "thinking_level_change":
			return "thinking_level_change";
		default:
			return "unknown";
	}
}

/** conversation.chat.node seat 注入 (DSH `conversation.chat.node` analog):宿主
 *  (GUI) 提供按条目派发的渲染器 —— 按 `transcriptNodeKind(entry)` 分发,
 *  可用 `children`(内建 MusePi 渲染)增强/追加,或独立渲染。缺省 -> 仅内建
 *  渲染(inert)。调用方 MUST memoize 该回调(其身份参与 EntryRow 的
 *  memo 比较 —— 见 entryRowEqual)。 */
export type TranscriptNodeInjection = {
	/** 该 transcript 条目原始 wire 值。 */
	entry: SessionEntry;
	/** transcriptNodeKind(entry) —— seat 派发键。 */
	kind: string;
	/** 归属回合序号(尚未在渲染路径计算时缺省)。 */
	turnIndex?: number;
	/** 内建 MusePi 渲染 —— “增强而不替换” (DSH 不 replace 核心)。 */
	children: ReactNode;
};

/** Compat slot-host registry on window (populated by the `musepi serve`
 *  injected script, NOT by the bundle): kind -> extension component. The
 *  client-core bundle stays passive — it only READS this registry when no
 *  host injected renderTranscriptNode; peers in a plain browser have no
 *  registry and keep the built-in rendering. */
export interface MusePiCompatHost {
	register(
		slot: string,
		entryKinds: string[],
		Component: ComponentType<Record<string, unknown>>,
		extensionId: string,
	): void;
	/** Components registered for a slot (all kinds). */
	getForSlot(slot: string): Array<{
		Component: ComponentType<Record<string, unknown>>;
		extensionId: string;
		entryKinds: string[];
	}>;
	/** Components registered for a slot that own the given kind (transcript
	 *  node dispatch). */
	get(
		slot: string,
		kind: string,
	): { Component: ComponentType<Record<string, unknown>>; extensionId: string } | undefined;
	/** Drop every registration. A peer mounting a new host's components calls
	 *  this first so the previous host's entries cannot linger beside (or be
	 *  mistaken for) the new host's. Optional: registries created by the
	 *  daemon's injected script live one page load and never switch hosts. */
	reset?(): void;
}

export function compatHostRenderer(kind: string): ((node: TranscriptNodeInjection) => ReactNode) | undefined {
	const host = (globalThis as { MusePiCompatHost?: MusePiCompatHost }).MusePiCompatHost;
	const entry = host?.get("conversation.chat.node", kind);
	if (!entry) return undefined;
	const { Component, extensionId } = entry;
	return (node: TranscriptNodeInjection) =>
		createElement(Component, {
			node: { entry: node.entry, kind: node.kind, children: node.children },
			extensionId,
			slot: "conversation.chat.node",
			children: node.children,
		});
}

/** Compact token counts (TUI formatNumber parity): 142, 1.8K, 453K. */
function fmtCompact(n: number): string {
	return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

/** Whether a turn carries billable token usage worth showing. A measured
 *  duration alone (a local engine that reports no usage) or a context report
 *  alone must not render a zeroed usage footer. */
export function hasReportedTurnUsage(usage: AssistantMessage["usage"] | null | undefined): boolean {
	if (!usage) return false;
	return (
		(usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0) > 0 ||
		(usage.totalTokens ?? 0) > 0
	);
}

/** Gate shared by the usage footer and the work-row visibility rule. */
export function showsTurnUsage(message: Pick<AssistantMessage, "usage" | "duration">): boolean {
	return message.duration !== undefined && hasReportedTurnUsage(message.usage);
}

/**
 * Compact per-turn usage line (W525). The row carries the turn's token usage
 * as labelled values — input (uncached + cache writes), output, and the cache
 * hit rate when cache was read — followed by the generation timing (duration
 * and output throughput). It carries no wall-clock stamp: the transcript's own
 * message clock is the single chronology, and in bot chat that clock rides the
 * same footer line (`.tr-bot-time--inline`) instead of opening another line.
 */
export interface TurnModelUsageBreakdown {
	provider?: string;
	model: string;
	steps: number;
	totalTokens: number;
}

export function formatRoundModelsMeta(
	roundModels: readonly TurnModelUsageBreakdown[] | undefined,
	fallbackModel: string | undefined,
	thinkingLevel: string | undefined,
): string | undefined {
	if (roundModels && roundModels.length > 1) {
		const chain = roundModels.map(entry => entry.model).join(" ⇄ ");
		return thinkingLevel ? `${chain} · ${thinkingLevel}` : chain;
	}
	return modelLevelMeta(fallbackModel, thinkingLevel);
}

function TurnUsage({
	message,
	botTime,
	roundModels,
}: {
	message: AssistantMessage;
	/** Bot-chat clock shown inline at the end of this footer line (same
	 *  element/format as the row's own permanent clock slot). */
	botTime?: { text: string; iso?: string };
	/** Multi-model breakdown when an orchestrated round ran >= 2 distinct models. */
	roundModels?: readonly TurnModelUsageBreakdown[];
}): ReactNode {
	const [open, setOpen] = useState(false);
	// Shared floating layer: portal (no transcript-column clipping), flip +
	// clamp, enter/exit animation and dismissal (outside click / Escape)
	// come from the hook — the hand-rolled listeners are gone.
	const usageMenu = useFloatingMenu(open, setOpen, { align: "left", material: false });

	const { usage, duration, ttft } = message;
	// Prompt tokens = uncached input + cache writes (the same sum the TUI row
	// calls input); cached reads are reported separately as the hit rate.
	const prompt = usage.input + usage.cacheWrite;
	const total = usage.input + usage.cacheRead + usage.cacheWrite + usage.output;
	const cacheDenominator = usage.cacheRead + usage.input;
	const hitRate = cacheDenominator > 0 ? Math.round((usage.cacheRead / cacheDenominator) * 100) : undefined;
	const showHit = hitRate !== undefined && usage.cacheRead > 0;
	const full = (n: number): string => new Intl.NumberFormat("en-US").format(n);
	const durationText = duration !== undefined ? `${(duration / 1000).toFixed(1)}s` : undefined;
	const speed =
		duration !== undefined && duration > 100 && usage.output > 0
			? ((usage.output / duration) * 1000).toFixed(1)
			: undefined;
	const ttftText =
		ttft !== undefined && ttft > 0
			? ttft >= 1000
				? `${(ttft / 1000).toFixed(1)}s`
				: t("transcript.usageMilliseconds", { value: String(Math.round(ttft)) })
			: undefined;
	const provider = message.provider?.trim() || undefined;
	const model = message.model?.trim() || undefined;
	const speedText = speed !== undefined ? t("transcript.usagePerSecond", { value: speed }) : undefined;

	// Screen-reader summary: the same facts in words (the values alone read as
	// a row of bare numbers without their labels).
	const summary = [
		`${t("transcript.usageInput")} ${fmtCompact(prompt)}`,
		`${t("transcript.usageOutput")} ${fmtCompact(usage.output)}`,
		showHit ? `${t("general.cacheHit")} ${hitRate}%` : null,
		durationText ?? null,
		speedText ?? null,
	]
		.filter((part): part is string => part !== null)
		.join(" · ");

	return (
		<div className="tr-usage-wrap">
			<button
				ref={usageMenu.anchorRef}
				type="button"
				className="tr-usage tr-usage--button"
				aria-expanded={open}
				aria-haspopup="dialog"
				aria-label={t("transcript.usageOpenAria", { summary })}
				onClick={() => setOpen(current => !current)}
			>
				<span className="tr-usage-lead">
					<ChartNoAxesColumn size={12} aria-hidden="true" />
					<span>{t("transcript.turnUsage")}</span>
				</span>
				<span className="tr-usage-item" data-usage-item="input">
					<span className="tr-usage-label">{t("transcript.usageInput")}</span>
					<span className="tr-usage-value tabular-nums">{fmtCompact(prompt)}</span>
				</span>
				<span className="tr-usage-item" data-usage-item="output">
					<span className="tr-usage-label">{t("transcript.usageOutput")}</span>
					<span className="tr-usage-value tabular-nums">{fmtCompact(usage.output)}</span>
				</span>
				{showHit && (
					<span className="tr-usage-item" data-usage-item="cache">
						<span className="tr-usage-label">{t("transcript.usageCache")}</span>
						<span className="tr-usage-value tabular-nums">{hitRate}%</span>
					</span>
				)}
				{durationText !== undefined && (
					<span className="tr-usage-item tr-usage-item--time" data-usage-item="duration">
						<Clock size={11} aria-hidden="true" className="tr-usage-icon" />
						<span className="tr-usage-value tabular-nums">{durationText}</span>
					</span>
				)}
				{speedText !== undefined && (
					<span className="tr-usage-item tr-usage-item--speed" data-usage-item="speed">
						<Gauge size={11} aria-hidden="true" className="tr-usage-icon" />
						<span className="tr-usage-value tabular-nums">{speedText}</span>
					</span>
				)}
			</button>
			{botTime && (
				<time className="tr-bot-time tr-bot-time--inline" dateTime={botTime.iso}>
					{botTime.text}
				</time>
			)}
			{usageMenu.renderMenu(
				<div className="tr-usage-pop" role="dialog" aria-label={t("transcript.turnUsage")}>
					<div className="tr-usage-pop-head">
						<span className="tr-usage-pop-title">{t("transcript.turnUsage")}</span>
						<span className="tr-usage-pop-total">
							<span className="tr-usage-pop-total-label">{t("transcript.usageTotalLabel")}</span>
							<span className="tr-usage-pop-total-value tabular-nums">
								{t("transcript.usageTotalTokens", { tokens: full(total) })}
							</span>
						</span>
					</div>
					<div className="tr-usage-pop-group" data-usage-group="input">
						<div className="tr-usage-pop-group-head">
							<span className="tr-usage-pop-group-label">{t("transcript.usageGroupInput")}</span>
							{showHit && (
								<span className="tr-usage-pop-badge tabular-nums">
									{t("general.cacheHit")} {hitRate}%
								</span>
							)}
						</div>
						<div className="tr-usage-pop-row">
							<span className="tr-usage-pop-label">{t("transcript.usageUncachedInput")}</span>
							<span className="tr-usage-pop-value tabular-nums">{full(usage.input)}</span>
						</div>
						{usage.cacheRead > 0 && (
							<div className="tr-usage-pop-row">
								<span className="tr-usage-pop-label">{t("sessionInfo.cacheRead")}</span>
								<span className="tr-usage-pop-value tabular-nums">{full(usage.cacheRead)}</span>
							</div>
						)}
						{usage.cacheWrite > 0 && (
							<div className="tr-usage-pop-row">
								<span className="tr-usage-pop-label">{t("sessionInfo.cacheWrite")}</span>
								<span className="tr-usage-pop-value tabular-nums">{full(usage.cacheWrite)}</span>
							</div>
						)}
					</div>
					<div className="tr-usage-pop-group" data-usage-group="output">
						<div className="tr-usage-pop-group-head">
							<span className="tr-usage-pop-group-label">{t("transcript.usageGroupOutput")}</span>
						</div>
						<div className="tr-usage-pop-row">
							<span className="tr-usage-pop-label">{t("sessionInfo.output")}</span>
							<span className="tr-usage-pop-value tabular-nums">{full(usage.output)}</span>
						</div>
					</div>
					{(durationText !== undefined || ttftText !== undefined || speedText !== undefined) && (
						<div className="tr-usage-pop-group" data-usage-group="speed">
							<div className="tr-usage-pop-group-head">
								<span className="tr-usage-pop-group-label">{t("transcript.usageGroupSpeed")}</span>
							</div>
							{durationText !== undefined && (
								<div className="tr-usage-pop-row">
									<span className="tr-usage-pop-label">{t("transcript.usageDuration")}</span>
									<span className="tr-usage-pop-value tabular-nums">{durationText}</span>
								</div>
							)}
							{ttftText !== undefined && (
								<div className="tr-usage-pop-row">
									<span className="tr-usage-pop-label">{t("transcript.usageFirstToken")}</span>
									<span className="tr-usage-pop-value tabular-nums">{ttftText}</span>
								</div>
							)}
							{speedText !== undefined && (
								<div className="tr-usage-pop-row">
									<span className="tr-usage-pop-label">{t("transcript.usageSpeedLabel")}</span>
									<span className="tr-usage-pop-value tabular-nums">{speedText}</span>
								</div>
							)}
						</div>
					)}
					{roundModels && roundModels.length > 1 ? (
						<div className="tr-usage-pop-group" data-usage-group="model">
							<div className="tr-usage-pop-group-head">
								<span className="tr-usage-pop-group-label">{t("transcript.usageGroupModel")}</span>
								<span className="tr-usage-pop-badge tabular-nums">
									{t("transcript.usageOrchestratorModels", { count: roundModels.length })}
								</span>
							</div>
							{roundModels.map(entry => (
								<div key={`${entry.provider ?? ""}:${entry.model}`} className="tr-usage-pop-row">
									<span className="tr-usage-pop-label tr-usage-pop-value--wrap">
										{entry.provider ? `${entry.provider}/${entry.model}` : entry.model}
									</span>
									<span className="tr-usage-pop-value tabular-nums">
										{entry.steps}× · {fmtCompact(entry.totalTokens)}
									</span>
								</div>
							))}
						</div>
					) : (
						(provider !== undefined || model !== undefined) && (
							<div className="tr-usage-pop-group" data-usage-group="model">
								<div className="tr-usage-pop-group-head">
									<span className="tr-usage-pop-group-label">{t("transcript.usageGroupModel")}</span>
								</div>
								{provider !== undefined && (
									<div className="tr-usage-pop-row">
										<span className="tr-usage-pop-label">{t("transcript.usageProvider")}</span>
										<span className="tr-usage-pop-value tr-usage-pop-value--wrap tabular-nums">
											{provider}
										</span>
									</div>
								)}
								{model !== undefined && (
									<div className="tr-usage-pop-row">
										<span className="tr-usage-pop-label">{t("transcript.usageModel")}</span>
										<span className="tr-usage-pop-value tr-usage-pop-value--wrap tabular-nums">{model}</span>
									</div>
								)}
							</div>
						)
					)}
				</div>,
			)}
		</div>
	);
}

export function MsgContent({
	content,
	onPreviewImage,
	host,
}: {
	content: string | readonly (TextContent | ImageContent | VideoContent)[];
	/** Open the full-size image preview lightbox at this message image
	 *  (all of the message's images form the gallery). */
	onPreviewImage?(images: { src: string; alt: string }[], index: number, element?: HTMLElement | null): void;
	/** Resolves persisted `blob:sha256:` image refs (peers/exports omit it). */
	host?: ToolRenderHost;
	/** Open the bot a `@mention` names. The host supplies it only in a bot
	 *  conversation: a workbench session has no roster, so a mention there has
	 *  nothing to open and the chip stays inert text. */
	onOpenBot?: (botName: string) => void;
}): ReactNode {
	// All image blocks of this message, in order — the preview gallery.
	const images = useMemo(() => {
		if (typeof content === "string") return [];
		return content
			.filter((b): b is ImageContent => b.type === "image")
			.map(b => ({
				// Persisted images over the blob threshold keep a `blob:sha256:`
				// ref; ImageCardStack resolves it through the host.
				src:
					typeof b.data === "string" && b.data.startsWith("blob:")
						? b.data
						: `data:${b.mimeType};base64,${b.data}`,
				mimeType: b.mimeType,
				alt: t("settings.attachment"),
			}));
	}, [content]);
	if (typeof content === "string") {
		// ACP-mode `/usage` report (buildUsageReportText) renders as a card,
		// not raw monospace text — the output is code-generated with a stable
		// shape, so parsing it is safe.
		const usage = isUsageReport(content) ? parseUsageReport(content) : null;
		if (usage) return <UsageCard usage={usage} />;
		const { content: rest, blocks } = extractCanvasJumpBlocks(content);
		return (
			<>
				<Markdown text={rest} repair="off" />
				{blocks.map(b => (
					// Extracted blocks have no stable id — index is identity.
					<CanvasJumpCard key={b.canvasId} block={b} />
				))}
			</>
		);
	}
	return (
		<>
			{content.map((block, i) => {
				switch (block.type) {
					case "text": {
						// /usage report → card (same as the plain-string path).
						const usage = isUsageReport(block.text) ? parseUsageReport(block.text) : null;
						if (usage) {
							return <UsageCard usage={usage} />;
						}
						// Anonymous content blocks have no stable id — index is identity.
						const { content: rest, blocks: jumps } = extractCanvasJumpBlocks(block.text);
						return (
							<Fragment key={`t${i}`}>
								<Markdown text={rest} repair="off" />
								{jumps.map(j => (
									// Extracted blocks have no stable id — index is identity.
									<CanvasJumpCard key={j.canvasId} block={j} />
								))}
							</Fragment>
						);
					}
					case "image":
						// A lone image keeps its in-flow position (the old
						// thumbnail's spot); multiple images collapse into
						// one stack after the blocks.
						if (images.length > 1) return null;
						// Anonymous content blocks have no stable id — index is identity.
						return (
							<ImageCardStack
								key={`img${i}`}
								items={images}
								host={host}
								onOpen={(idx, list, el) => onPreviewImage?.(list, idx, el)}
							/>
						);
					case "video":
						return (
							<ResultVideo
								key={`vid${i}`}
								src={block.url ?? (block.data ? `data:${block.mimeType};base64,${block.data}` : null)}
								title={t("settings.attachment")}
							/>
						);
					default:
						return null;
				}
			})}
			{images.length > 1 && (
				<ImageCardStack items={images} host={host} onOpen={(i, list, el) => onPreviewImage?.(list, i, el)} />
			)}
		</>
	);
}

/** User-message text with the chat-settings variants:
 * plain rendering instead of markdown, and long messages clamped to two
 * lines with an expand/collapse toggle. */
const USER_COLLAPSE_MIN_CHARS = 240;

/** Renders the attachment references inside user text as chips.
 *
 * The send path turns a composer mention into the wire pointer the model and
 * the tools read (`[Image #N]`, `[Attachment:name]`), and it records the same
 * reference as structured data on the message. These records are preferred:
 * they say which attachment the pointer means without the renderer having to
 * re-derive it from prose. A message written before that record existed falls
 * back to parsing the pointer out of the text, so older conversations keep
 * their chips. Either way the chip's copy is localized at paint time. */
function UserTextWithRefs({
	text,
	refs: recorded,
	images,
	onOpenBot,
	onPreviewImage,
}: {
	text: string;
	refs?: readonly InlineRef[];
	images?: readonly { src: string; alt: string }[];
	/** Open the bot a mention names. Absent = mentions are inert (a peer with no
	 *  roster, an exported transcript). */
	onOpenBot?: (botName: string) => void;
	onPreviewImage?(images: { src: string; alt: string }[], index: number, element?: HTMLElement | null): void;
}): ReactNode {
	// The chip copy is localized, and `t()` is resolved during render: without
	// subscribing, a language switch would leave the previous language painted.
	useLocale();
	const recordedRefs = recorded && recorded.length > 0 ? matchRecordedRefs(text, recorded) : parseInlineRefs(text);
	// Path and URL spans (#W375): explicit paths (`src/a.ts:42`, `@src/a.ts`,
	// `./x`) chipify in user text too; recorded attachment refs keep priority,
	// and an `@path` span beats the bot-mention reading of the same run.
	const pathRefs = scanPathRefs(text, { allowAt: true }).filter(
		path =>
			!recordedRefs.some(
				ref =>
					ref.kind !== "bot" &&
					((path.start >= ref.start && path.start < ref.end) || (ref.start >= path.start && ref.start < path.end)),
			),
	);
	const botRefs = recordedRefs.filter(
		ref => ref.kind !== "bot" || !pathRefs.some(path => path.start <= ref.start && ref.start < path.end),
	);
	const urlRefs = scanUrlRefs(text).filter(
		url =>
			!botRefs.some(ref => url.start >= ref.start && url.start < ref.end) &&
			!pathRefs.some(path => url.start >= path.start && url.start < path.end),
	);
	type Span =
		| { start: number; end: number; kind: "ref"; ref: InlineRef }
		| { start: number; end: number; kind: "path"; display: string; path: string; line: number | null; isDir: boolean }
		| { start: number; end: number; kind: "url"; url: string };
	const spans: Span[] = [
		...botRefs.map(ref => ({ start: ref.start, end: ref.end, kind: "ref" as const, ref })),
		...pathRefs.map(path => ({
			start: path.start,
			end: path.end,
			kind: "path" as const,
			display: path.target.display,
			path: path.target.path,
			line: path.target.line,
			isDir: path.target.isDir,
		})),
		...urlRefs.map(url => ({ start: url.start, end: url.end, kind: "url" as const, url: url.url })),
	].sort((a, b) => a.start - b.start || b.end - a.end);
	if (spans.length === 0) return text;
	const parts: ReactNode[] = [];
	let cursor = 0;
	for (const span of spans) {
		if (span.start < cursor) continue;
		if (span.start > cursor) parts.push(text.slice(cursor, span.start));
		if (span.kind === "url") {
			parts.push(
				<a
					key={span.start}
					href={span.url}
					target="_blank"
					rel="noopener"
					onClick={(event: MouseEvent<HTMLAnchorElement>) => {
						if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
						event.preventDefault();
						window.dispatchEvent(new CustomEvent("musepi-open-url", { detail: { url: span.url } }));
					}}
				>
					{span.url}
				</a>,
			);
		} else if (span.kind === "path") {
			const badge = fileTypeBadge(span.path, span.isDir);
			parts.push(
				<button
					key={span.start}
					type="button"
					className={`tr-inline-ref tr-inline-ref--${span.isDir ? "folder" : "file"} tr-inline-ref--path tr-inline-ref--action`}
					data-file-kind={badge?.kind}
					data-file-icon={badge?.icon}
					data-file-glyph={badge?.icon ? undefined : badge?.glyph}
					title={span.display}
					aria-label={span.display}
					onClick={() => void openFileInPanel(span.path, span.line ? { line: span.line } : undefined)}
				>
					<span className="tr-inline-ref-label">
						{compactPathLabel({
							path: span.path,
							line: span.line,
							endLine: null,
							isDir: span.isDir,
							display: span.display,
						})}
					</span>
				</button>,
			);
		} else {
			const ref = span.ref;
			const chipText = refChipLabel(ref);
			const label = <span className="tr-inline-ref-label">{chipText}</span>;
			const fileBadge = ref.kind === "file" ? fileTypeBadge(ref.label, false) : null;
			const imageIndex = ref.kind === "image" && ref.ordinal !== undefined ? ref.ordinal - 1 : -1;
			const canOpenImage =
				ref.kind === "image" &&
				onPreviewImage !== undefined &&
				images !== undefined &&
				imageIndex >= 0 &&
				imageIndex < images.length;
			// A mention or image chip behaves like a link when the host can
			// resolve it. Without a resolver it stays a span: an inert chip
			// that looks clickable is worse than one that does not.
			parts.push(
				ref.kind === "bot" && onOpenBot ? (
					<button
						key={ref.start}
						type="button"
						className="tr-inline-ref tr-inline-ref--bot tr-inline-ref--action"
						title={`@${ref.label}`}
						onClick={() => onOpenBot(ref.label)}
					>
						{label}
					</button>
				) : canOpenImage && images && onPreviewImage ? (
					<button
						key={ref.start}
						type="button"
						className="tr-inline-ref tr-inline-ref--image tr-inline-ref--action"
						title={chipText}
						aria-label={chipText}
						onClick={event =>
							onPreviewImage(
								images.map(item => ({ src: item.src, alt: item.alt })),
								imageIndex,
								event.currentTarget,
							)
						}
					>
						{label}
					</button>
				) : (
					<span
						key={ref.start}
						className={`tr-inline-ref tr-inline-ref--${ref.kind}`}
						data-file-kind={fileBadge?.kind}
						data-file-icon={fileBadge?.icon}
						data-file-glyph={fileBadge?.icon ? undefined : fileBadge?.glyph}
					>
						{label}
					</span>
				),
			);
		}
		cursor = span.end;
	}
	if (cursor < text.length) parts.push(text.slice(cursor));
	return <>{parts}</>;
}

/** What a chip shows. The stored text carries the wire pointer (`[Image #1]`),
 *  but the reader sees their own language — an image chip reads `图片 1` under
 *  zh-CN and `Image 1` under en-US, with no rewrite of the message. */
function refChipLabel(ref: InlineRef): string {
	if (ref.kind !== "image" || ref.ordinal === undefined) return ref.label;
	return `${t("composer.refImage")} ${ref.ordinal}`;
}

/**
 * Locate the pointer runs a message's recorded references describe.
 *
 * The record says WHAT the reference is; the text says WHERE it sits. Matching
 * on the recorded IDENTITY (an image by ordinal, a file by name) is stricter
 * than re-parsing every bracket in the prose — a reader's own `[Image #1]` in
 * quoted text keeps its brackets because no record claims it. Identity is the
 * ordinal, never the painted label: the label is localized, so matching on it
 * would drop every chip the moment the reader switched language. A record with
 * no matching run contributes nothing rather than a chip in the wrong place.
 */
function matchRecordedRefs(text: string, recorded: readonly InlineRef[]): InlineRef[] {
	const candidates = parseInlineRefs(text);
	const out: InlineRef[] = [];
	const used = new Set<number>();
	for (const record of recorded) {
		const index = candidates.findIndex((candidate, i) => {
			if (used.has(i) || candidate.kind !== record.kind) return false;
			if (record.kind === "image" && record.ordinal !== undefined) return candidate.ordinal === record.ordinal;
			return candidate.label === record.label;
		});
		if (index === -1) continue;
		used.add(index);
		out.push(candidates[index]!);
	}
	return out.sort((a, b) => a.start - b.start);
}

/** The chip labels a message's attachment-ref records describe, in order. */
function recordedRefs(contexts: readonly DisplayContext[]): InlineRef[] {
	const out: InlineRef[] = [];
	for (const context of contexts) {
		if (context.kind !== "attachment-ref") continue;
		out.push({
			start: -1,
			end: -1,
			kind: context.attachmentKind,
			// Display copy only; matching uses `ordinal`. A reader's language
			// supplies the noun at paint time, never here.
			label:
				context.attachmentKind === "image" && context.ordinal !== undefined ? `${context.ordinal}` : context.name,
			...(context.attachmentKind === "image" && context.ordinal !== undefined ? { ordinal: context.ordinal } : {}),
		});
	}
	return out;
}
/**
 * The user body: prose, with attachment references drawn as inline chips.
 *
 * A reference is an atom inside the sentence the reader wrote, so a message
 * that carries one renders as ONE text flow. Rendering each prose run through
 * the markdown renderer instead would wrap every run in its own paragraph,
 * breaking the bubble into one line per reference — that is why the split is
 * not an option here, and why the reader's own line breaks are preserved by
 * pre-wrap rather than re-interpreted.
 *
 * A message with no reference keeps the ordinary markdown body.
 */
function UserBody({
	text,
	plain,
	refs,
	images,
	onOpenBot,
	onPreviewImage,
}: {
	text: string;
	plain: boolean;
	// The message's recorded references; absent for conversation history written
	// before they existed, which falls back to reading the pointers from text.
	refs?: readonly InlineRef[];
	images?: readonly { src: string; alt: string }[];
	/** Open the bot a mention names; absent leaves the mention inert. */
	onOpenBot?: (botName: string) => void;
	onPreviewImage?(images: { src: string; alt: string }[], index: number, element?: HTMLElement | null): void;
}): ReactNode {
	const hasRefs = refs !== undefined && refs.length > 0;
	if (plain) {
		return (
			<span className="tr-md tr-user-plain">
				<UserTextWithRefs
					text={text}
					refs={refs}
					images={images}
					onOpenBot={onOpenBot}
					onPreviewImage={onPreviewImage}
				/>
			</span>
		);
	}
	if (!hasRefs && parseInlineRefs(text).length === 0)
		return <Markdown text={text} repair="off" onOpenBot={onOpenBot} />;
	// Whitespace-preserving so the reader's own line breaks survive.
	return (
		<span className="tr-md tr-user-plain tr-user-refs">
			<UserTextWithRefs
				text={text}
				refs={refs}
				images={images}
				onOpenBot={onOpenBot}
				onPreviewImage={onPreviewImage}
			/>
		</span>
	);
}

export function UserText({
	text,
	plain,
	collapse,
	refs,
	images,
	onOpenBot,
	onPreviewImage,
}: {
	text: string;
	plain: boolean;
	collapse: boolean;
	/** The message's recorded attachment references, when it has any. */
	refs?: readonly InlineRef[];
	images?: readonly { src: string; alt: string }[];
	/** Open the bot a `@mention` names. Absent = the mention is inert text, which
	 *  is correct for a peer or an export with no roster. */
	onOpenBot?: (botName: string) => void;
	onPreviewImage?(images: { src: string; alt: string }[], index: number, element?: HTMLElement | null): void;
}): ReactNode {
	const [open, setOpen] = useState(false);
	// The clamp preview is the settled closed state only: it comes OFF when
	// expanding (the morph grows out of the preview height with the full
	// body clipped underneath) and back ON once a collapse settles (the
	// body shrinks INTO the preview instead of snapping to 2 lines).
	const [clamped, setClamped] = useState(true);
	const bodyRef = useRef<HTMLDivElement | null>(null);
	// Preview height cache for the morph endpoints — the hook measures after
	// the clamp class already flipped, so a live read there sees the other
	// state; this only measures while the clamp is actually mounted.
	const previewHRef = useRef(0);
	useEffect(() => {
		if (clamped && bodyRef.current) previewHRef.current = bodyRef.current.clientHeight;
	});
	useCollapseHeight(open, bodyRef, {
		closedHeight: () => previewHRef.current,
		onSettled: isOpen => {
			if (!isOpen) setClamped(true);
		},
	});
	const body = (
		<UserBody
			text={text}
			plain={plain}
			refs={refs}
			images={images}
			onOpenBot={onOpenBot}
			onPreviewImage={onPreviewImage}
		/>
	);
	if (!collapse || text.length <= USER_COLLAPSE_MIN_CHARS) return body;
	return (
		<div className={`tr-md tr-user-collapse${clamped ? " tr-user-collapse--clamped" : ""}`}>
			<div ref={bodyRef} className="tr-user-collapse-body">
				{body}
			</div>
			<button
				type="button"
				className="tr-user-collapse-toggle"
				aria-expanded={open}
				onClick={() => {
					if (open) {
						// Clamp reapplies when the collapse settles (onSettled).
						setOpen(false);
					} else {
						// Unclamp first so the morph starts from the preview.
						setClamped(false);
						setOpen(true);
					}
				}}
			>
				{t(open ? "tools.collapse" : "tools.expand")}
			</button>
		</div>
	);
}

/** The display-context kinds that render as a card above the message body.
 *  `bot-message` is excluded: it renders as the received marker capsule,
 *  never as a quote card. */
type DisplayContextCardKind = Exclude<
	DisplayContext,
	{ kind: "attachment-ref" | "bot-message" | "im-channel" | "client-surface" }
>;

function DisplayContextCard({
	context,
	onJumpToMessage,
}: {
	context: DisplayContextCardKind;
	onJumpToMessage?(messageId: string): void;
}): ReactNode {
	const [expanded, setExpanded] = useState(false);
	const source =
		context.kind === "browser-annotation"
			? context.pageUrl
			: context.kind === "file-quote"
				? context.path
				: t("settings.quoteReply");
	return (
		<div className="tr-display-context">
			{context.kind === "chat-quote" && context.messageId ? (
				<button
					type="button"
					className="tr-display-context-source"
					onClick={() => {
						// Reveal the anchored fragment while the row mounts; the
						// source label alone still jumps to the message when the
						// anchor no longer resolves.
						if (context.anchor) {
							requestQuoteReveal({ entryId: context.messageId!, anchor: context.anchor });
						}
						onJumpToMessage?.(context.messageId!);
					}}
				>
					{source}
				</button>
			) : context.kind === "file-quote" ? (
				<button
					type="button"
					className="tr-display-context-source"
					onClick={() =>
						void openFileInPanel(context.path, {
							pdf: context.pdf,
							office: context.office,
							quote: context.quote,
						})
					}
				>
					{source}
					{context.pdf
						? ` · ${t("pdfPageRange", { start: context.pdf.startPage, end: context.pdf.endPage })}`
						: context.office
							? ` · ${officeQuoteLocation(context.office)}`
							: ""}
				</button>
			) : (
				<span className="tr-display-context-source">{source}</span>
			)}
			<div className={`tr-display-context-quote${expanded ? "" : " tr-display-context-quote--clamped"}`}>
				{displayContextQuote(context)}
			</div>
			<button
				type="button"
				className="tr-display-context-toggle"
				aria-expanded={expanded}
				onClick={() => setExpanded(current => !current)}
			>
				{t(expanded ? "tools.collapse" : "tools.expand")}
			</button>
			{context.comment?.trim() ? <div className="tr-display-context-comment">{context.comment}</div> : null}
		</div>
	);
}

export function UserMsgContent({
	content,
	plain,
	collapse,
	displayContext,
	botChat = false,
	onJumpToMessage,
	onPreviewImage,
	host,
	onOpenBot,
}: {
	content: string | readonly (TextContent | ImageContent | VideoContent)[];
	plain: boolean;
	collapse: boolean;
	displayContext?: MessageDisplayContext;
	onJumpToMessage?(messageId: string): void;
	/** Open the full-size image preview lightbox at this message image
	 *  (all of the message's images form the gallery). */
	onPreviewImage?(images: { src: string; alt: string }[], index: number, element?: HTMLElement | null): void;
	/** Host capabilities for the non-image attachment cards (size + preview).
	 *  Absent in peers/exports: the cards still render, without those actions. */
	host?: ToolRenderHost;
	/** Open the bot a `@mention` names. The host supplies it only in a BOT
	 *  conversation: a workbench session has no roster, so a mention there has
	 *  nothing to open and the chip stays a plain span. */
	onOpenBot?: (botName: string) => void;
	/** Bot-lane rendering (#W220): a `bot-message` context renders ONLY the
	 *  centered received capsule (ds-bot/rakazo parity — the body lives in
	 *  the DM transcript the capsule opens). Off the bot lane the marker
	 *  hangs over the full body as before. */
	botChat?: boolean;
}): ReactNode {
	const contexts = normalizeDisplayContexts(displayContext);
	// `attachment-ref` is not a card: its pointer already sits in the body, and
	// the body renders it as a chip. Only the card-bearing kinds come through
	// here. `bot-message` is not a card either (#W213): it renders the compact
	// received marker above the untouched body instead.
	const cards = contexts
		.filter(
			(context): context is DisplayContextCardKind =>
				context.kind !== "attachment-ref" &&
				context.kind !== "bot-message" &&
				context.kind !== "im-channel" &&
				context.kind !== "client-surface",
		)
		.map((context, index) => (
			<DisplayContextCard key={`${context.kind}-${index}`} context={context} onJumpToMessage={onJumpToMessage} />
		));
	const botMessage = contexts.find(context => context.kind === "bot-message");
	const receivedMarker = botMessage ? (
		<BotMessageMarker direction="received" peerId={botMessage.fromBotId} peerName={botMessage.fromName} host={host} />
	) : null;
	const imChannel = contexts.find(context => context.kind === "im-channel");
	const imOrigin = imChannel
		? (() => {
				const names: Record<string, string> = {
					feishu: t("settings.imPlatformFeishu"),
					lark: "Lark",
					wechat: t("settings.imPlatformWechat"),
					telegram: "Telegram",
					discord: "Discord",
					slack: "Slack",
					wecom: t("settings.imPlatformWecom"),
					dingtalk: t("settings.imPlatformDingtalk"),
					qq: "QQ",
				};
				const baseChannel = imChannel.channel.includes("#")
					? imChannel.channel.slice(0, imChannel.channel.indexOf("#"))
					: imChannel.channel;
				const channelName = names[baseChannel] ?? baseChannel;
				const base =
					imChannel.chatType === "group"
						? t("transcript.imOriginGroup", { channel: channelName })
						: t("transcript.imOriginDm", { channel: channelName });
				const fullLabel =
					imChannel.chatType === "group" && imChannel.senderName ? `${base} · ${imChannel.senderName}` : base;
				const shortLabel =
					imChannel.chatType === "group" && imChannel.senderName ? imChannel.senderName : channelName;
				return { fullLabel, shortLabel };
			})()
		: null;
	const imOriginMarker =
		imChannel && imOrigin ? (
			<div
				className="tr-im-origin"
				data-channel={imChannel.channel}
				title={imOrigin.fullLabel}
				aria-label={imOrigin.fullLabel}
			>
				<ChannelBrandIcon kind={imChannel.channel} size="xs" className="tr-im-origin-ico" />
				<span className="tr-im-origin-text">{imOrigin.shortLabel}</span>
			</div>
		) : null;
	// Recorded attachment references: what the composer resolved at send time.
	// Absent on conversation history written before they existed, which is why
	// the body still falls back to reading the pointers out of the text.
	const attachmentRefs = recordedRefs(contexts);
	// Attachment references live in the message text (the model reads them);
	// the transcript lifts them out of the body and renders cards instead.
	const attachments = useMemo(() => {
		const refs: AttachmentRef[] = [];
		const seen = new Set<string>();
		const texts =
			typeof content === "string"
				? [textWithoutDisplayContext(content, displayContext)]
				: content.flatMap(block =>
						block.type === "text" ? [textWithoutDisplayContext(block.text, displayContext)] : [],
					);
		for (const text of texts) {
			for (const ref of parseAttachmentRefs(text).refs) {
				if (seen.has(ref.hash)) continue;
				seen.add(ref.hash);
				refs.push(ref);
			}
		}
		return refs;
	}, [content, displayContext]);
	// All image blocks of this message, in order — the preview gallery.
	const images = useMemo(() => {
		if (typeof content === "string") return [];
		return content
			.filter((b): b is ImageContent => b.type === "image")
			.map(b => ({
				// Persisted images over the blob threshold keep a `blob:sha256:`
				// ref; ImageCardStack resolves it through the host.
				src:
					typeof b.data === "string" && b.data.startsWith("blob:")
						? b.data
						: `data:${b.mimeType};base64,${b.data}`,
				mimeType: b.mimeType,
				alt: t("settings.attachment"),
			}));
	}, [content]);
	const resolvedImages = useResolvedImageItems(images, host);
	const userText = (text: string): ReactNode => {
		const remainder = textWithoutDisplayContext(text, displayContext);
		const visible = parseAttachmentRefs(remainder).text;
		return visible ? (
			<UserText
				text={visible}
				plain={plain}
				collapse={collapse}
				refs={attachmentRefs}
				images={resolvedImages}
				onOpenBot={onOpenBot}
				onPreviewImage={onPreviewImage}
			/>
		) : null;
	};
	// Bot lane (#W220): the received capsule REPLACES the bubble — no body,
	// no quote cards. The text still lives in the DM transcript the capsule
	// opens, and in the model context either way (display-only change).
	// (After the hooks above: an early return before them breaks hook order.)
	if (botMessage && botChat) return receivedMarker;
	if (typeof content === "string") {
		const parsed = parseAttachmentRefs(textWithoutDisplayContext(content, displayContext));
		if (contexts.length === 0 && parsed.refs.length === 0)
			return (
				<UserText text={content} plain={plain} collapse={collapse} refs={attachmentRefs} onOpenBot={onOpenBot} />
			);
		return (
			<>
				{receivedMarker}
				{imOriginMarker}
				{cards}
				{parsed.text ? (
					<UserText
						text={parsed.text}
						plain={plain}
						collapse={collapse}
						refs={attachmentRefs}
						onOpenBot={onOpenBot}
					/>
				) : null}
				{attachments.length > 0 && <UserAttachmentCards refs={attachments} host={host} />}
			</>
		);
	}
	return (
		<>
			{receivedMarker}
			{imOriginMarker}
			{content.map((block, i) => {
				switch (block.type) {
					case "text":
						// Anonymous content blocks have no stable id — index is identity.
						return <Fragment key={`t${i}`}>{userText(block.text)}</Fragment>;
					case "image":
						// A lone image keeps its in-flow position (the old
						// thumbnail's spot); multiple images collapse into
						// one stack after the blocks.
						if (images.length > 1) return null;
						// Anonymous content blocks have no stable id — index is identity.
						return (
							<ImageCardStack
								key={`img${i}`}
								items={images}
								host={host}
								onOpen={(idx, list, el) => onPreviewImage?.(list, idx, el)}
							/>
						);
					case "video":
						return (
							<ResultVideo
								key={`vid${i}`}
								src={block.url ?? (block.data ? `data:${block.mimeType};base64,${block.data}` : null)}
								title={t("settings.attachment")}
							/>
						);
					default:
						return null;
				}
			})}
			{images.length > 1 && (
				<ImageCardStack items={images} host={host} onOpen={(i, list, el) => onPreviewImage?.(list, i, el)} />
			)}
			{attachments.length > 0 && <UserAttachmentCards refs={attachments} host={host} />}
			{cards}
		</>
	);
}

/** Escalate granularity as the round grows: <1 min → seconds only,
 *  <1 h → minutes+seconds, ≥1 h → hours+minutes+seconds — long tasks stay
 *  readable ("已工作 17 分 49 秒" / "1 时 2 分 3 秒") instead of a bare
 *  seconds counter. */
export function workingLabel(kind: "working" | "took", seconds: number): string {
	const h = Math.floor(seconds / 3600);
	const m = Math.floor((seconds % 3600) / 60);
	const s = seconds % 60;
	if (h > 0)
		return kind === "working"
			? t("settings.workingHMSWithHoursWithMinutesWithSeconds", { hours: h, minutes: m, seconds: s })
			: t("settings.tookHMSWithHoursWithMinutesWithSeconds", { hours: h, minutes: m, seconds: s });
	if (m > 0)
		return kind === "working"
			? t("settings.workingMSWithMinutesWithSeconds", { minutes: m, seconds: s })
			: t("settings.tookMSWithMinutesWithSeconds", { minutes: m, seconds: s });
	return kind === "working"
		? t("settings.workingSWithSeconds", { seconds })
		: t("settings.tookSWithSeconds", { seconds });
}

/** `model · level` badge for the work-timer row — the model id plus the
 *  auto-classified (or user-picked) thinking effort. Omitted when neither
 *  is known (ancient sessions, model-less tool messages). */
export function modelLevelMeta(model: string | undefined, thinkingLevel: string | undefined): string | undefined {
	if (!model && !thinkingLevel) return undefined;
	return [model, thinkingLevel].filter((v): v is string => v !== undefined && v.length > 0).join(" · ");
}

/** ZCode-style live "已工作 X 秒" row under the working message — craft-agents
 *  ProcessingIndicator parity: the shared 1s ticker derives elapsed from a
 *  DATA anchor (`start` = the round's last-user-message timestamp), so
 *  switching sessions and back does NOT restart the count. A completed round
 *  (`freezeMs` = the frozen round duration recorded at agent_end) renders a
 *  static total with the spinner dropped — each round's total stays under
 *  its final message ("每轮单独计时"). */
export function WorkingLine({
	start,
	freezeMs,
	meta,
}: {
	start: number;
	freezeMs?: number;
	/** `model · level` badge beside the timer — shows the model and the
	 *  auto-classified (or user-picked) thinking effort this round used. */
	meta?: string;
}): ReactNode {
	const now = useWorkingNow(freezeMs === undefined);
	const seconds =
		freezeMs !== undefined ? Math.max(0, Math.round(freezeMs / 1000)) : Math.max(0, Math.round((now - start) / 1000));
	const label = workingLabel(freezeMs !== undefined ? "took" : "working", seconds);
	return (
		<div className="tr-working" role="status">
			{freezeMs === undefined && <span className="tr-working-spin" aria-hidden="true" />}
			{label}
			{meta !== undefined && <span className="tr-working-meta">{meta}</span>}
		</div>
	);
}

/** Round anchor (craft-agents parity: "Find the last user message timestamp
 *  for accurate elapsed time"): the timestamp of the last user message — the
 *  round's start, stable across component remounts. */
export function lastUserMessageTs(entries: readonly SessionEntry[]): number | undefined {
	for (let i = entries.length - 1; i >= 0; i--) {
		const e = entries[i];
		if (e.type === "message" && e.message.role === "user") return e.message.timestamp;
	}
	return undefined;
}

/** How long since anything new arrived, for the presence line's quiet notice.
 *  Anchored on the newest entry's own timestamp so the row can say "no new
 *  output for N minutes" without a per-row clock. */
export function quietSince(entries: readonly SessionEntry[], now = Date.now()): number | undefined {
	const last = entries.at(-1);
	if (!last) return undefined;
	const at = entryStartMs(last);
	return Number.isFinite(at) ? Math.max(0, now - at) : undefined;
}

/** Completed-round fold header (openchamber 活动 header parity): an activity
 *  glyph + 活动 label + a WHAT-HAPPENED summary — 更改了 N 个文件 +A/−R ·
 *  探索了代码库 · 运行了 N 条命令 — instead of the old duration + bare
 *  counts (the duration stays in the frozen 已工作 line under the final
 *  reply, so the header and the timer no longer duplicate). Clicking expands
 *  the round's tool activities back inline. The undo button branches back to
 *  the round's user message — the same session.branchAt revert the
 *  per-message button uses. */
export function RoundFoldHeader({
	fold,
	open,
	startTs,
	detail,
	showToolDuration = true,
	onToggle,
	onOpenTrace,
}: {
	fold: RoundFold;
	open: boolean;
	/** 轮起始(user 消息)时间戳:折叠态 user 行不挂载,导航条 scroll-spy
	 *  靠这个 data 锚点把折叠轮纳入当前轮高亮(isTurnStart 同口径)。 */
	startTs?: string;
	/** Running-process detail (`liveProcessDetail`): the latest work snippet
	 *  while the round is still executing. Omitted for settled rounds, which
	 *  keep the category summary only. */
	detail?: string;
	/** Show aggregate tool duration on the header (`compact` drops numeric
	 *  duration noise while keeping counts, changes, and failures). */
	showToolDuration?: boolean;
	/** The clicked header element: the caller holds THIS row's viewport offset
	 *  across the disclosure, the way Kimi's `TurnFold.toggle` → `pinScroll`. */
	onToggle(head: HTMLElement | null): void;
	/** Host-supplied: open this round's trace waterfall. Omitted on surfaces
	 *  without one, which is why the affordance is conditional. */
	onOpenTrace?(): void;
}): ReactNode {
	const changed = fold.filesChanged > 0;
	// Position holding lives with the CALLER (`beginHold` in Transcript), which
	// pins this header across both directions at any scroll position — the same
	// contract as Kimi's `TurnFold.toggle` → `pinScroll`. The old close-only pin
	// here corrected the same header a second time and left it +26px off when the
	// two disagreed, so it is gone; the ref is still needed to hand the element
	// to the caller's hold.
	const headerRef = useRef<HTMLButtonElement | null>(null);
	// Summary segments: changes · explored · commands,
	// falling back to the bare tool count for rounds with neither signal.
	const segments: ReactNode[] = [];
	if (changed) {
		segments.push(
			<span key="changes" className="tr-round-fold-changes">
				<span className="tr-round-fold-changes-files">
					{t("transcript.roundChangedWithCount", { count: String(fold.filesChanged) })}
				</span>
				{fold.added > 0 && <span className="tr-round-fold-add">+{fold.added}</span>}
				{fold.removed > 0 && <span className="tr-round-fold-remove">−{fold.removed}</span>}
			</span>,
		);
	}
	if (fold.exploreCount > 0) segments.push(<span key="explore">{t("transcript.exploredCodebase")}</span>);
	if (fold.webCount > 0) {
		segments.push(<span key="web">{t("transcript.roundWebWithCount", { count: String(fold.webCount) })}</span>);
	}
	if (fold.commandCount > 0) {
		segments.push(
			<span key="cmds">{t("transcript.roundCommandsWithCount", { count: String(fold.commandCount) })}</span>,
		);
	}
	if (fold.subagentCount > 0) {
		segments.push(
			<span key="agents">{t("transcript.roundSubagentsWithCount", { count: String(fold.subagentCount) })}</span>,
		);
	}
	// How long the tools actually ran, not how long the turn took: the two
	// answer different questions, and only this one says where the minutes went.
	// Under a second it is noise, and compact mode omits duration numbers.
	if (showToolDuration && fold.toolMs >= 1_000) {
		segments.push(
			<span key="tool-time">{t("transcript.roundToolTime", { duration: fmtDuration(fold.toolMs) })}</span>,
		);
	}
	// A failure is never averaged into the counts: the closed header says how
	// many there were, so the reader knows to open the round.
	if (fold.failedCount > 0) {
		segments.push(
			<span key="failed" className="tr-round-fold-failed">
				<CircleAlert size={11} aria-hidden="true" />
				{t("transcript.roundFailedWithCount", { count: String(fold.failedCount) })}
			</span>,
		);
	}
	if (segments.length === 0 && fold.toolCount > 0) {
		segments.push(
			<span key="tools">
				{fold.toolCount === 1
					? t("transcript.roundToolOne")
					: t("transcript.roundToolsWithCount", { count: String(fold.toolCount) })}
			</span>,
		);
	}
	const header = (
		<button
			ref={headerRef}
			type="button"
			className={`tr-round-fold${open ? " tr-round-fold--open" : ""}`}
			data-turn-start-ts={startTs}
			data-hold-key={`fold:${fold.startIdx}`}
			onClick={(event: MouseEvent<HTMLButtonElement>) => onToggle(event.currentTarget)}
			aria-expanded={open}
		>
			{/* Boxed glyph (openchamber's TurnActivity header): the box carries the
			 *  expand affordance, so there is no separate free-standing chevron. */}
			<span className="tr-round-fold-icon" aria-hidden>
				<ChevronRight size={12} />
			</span>
			<span className="tr-round-fold-label">{t("agents.activity")}</span>
			<span className="tr-round-fold-bar" aria-hidden />
			{segments.map((seg, i) => (
				// segments are authored above, each with its own stable key —
				// the wrapper re-keys positionally only for the separator
				// pairing (React reconciles the inner span by its own key).
				<Fragment key={i}>
					{i > 0 && <span className="tr-round-fold-sep">·</span>}
					{seg}
				</Fragment>
			))}
			{detail !== undefined && (
				<>
					<span className="tr-round-fold-sep">·</span>
					<span className="tr-round-fold-preview">{detail}</span>
				</>
			)}
			{/* No raw preview and no revert action: the row is the turn's summary
			 *  and its toggle. Revert belongs to the message it reverts (the user
			 *  row's own affordance), not to a collapsed-process header. */}
		</button>
	);
	if (onOpenTrace === undefined) return header;
	// A sibling, not a child: the header IS a button, and a button inside a
	// button is invalid HTML that swallows one of the two clicks.
	return (
		<div className="tr-round-fold-wrap">
			{header}
			<button type="button" className="tr-round-fold-trace" onClick={onOpenTrace}>
				{t("transcript.traceOpen")}
			</button>
		</div>
	);
}

/** 工具调用汇总 one-line summary (Kimi parity): a run of consecutive tool
 *  work rows (see round-collapse.buildToolRuns) collapses to a
 *  category-aggregated abstract — 读取了 N 个文件 · 编辑了 N 个文件 ·
 *  运行了 N 个命令 — styled after the 活动 fold header's tokens. Click
 *  toggles the run between the summary and its full row sequence (the
 *  process must stay reachable — folding hides 过程, never information). */
export function ToolRunLine({
	run,
	open,
	onToggle,
}: {
	run: ToolRunSummary;
	open: boolean;
	/** The clicked header element: the caller holds THIS row's viewport offset
	 *  across the disclosure animation, the way Kimi's `pinScroll(headEl)` does. */
	onToggle(head: HTMLElement | null): void;
}): ReactNode {
	const segments: ReactNode[] = [];
	if (run.reads > 0) {
		segments.push(<span key="reads">{t("transcript.runReadWithCount", { count: String(run.reads) })}</span>);
	}
	if (run.edits > 0) {
		segments.push(<span key="edits">{t("transcript.runEditWithCount", { count: String(run.edits) })}</span>);
	}
	if (run.commands > 0) {
		segments.push(<span key="cmds">{t("transcript.runCommandWithCount", { count: String(run.commands) })}</span>);
	}
	if (run.plugins > 0) {
		segments.push(<span key="plugins">{t("transcript.runPluginWithCount", { count: String(run.plugins) })}</span>);
	}
	// The run still counts a failed action, but the line says so: "运行了 3 个
	// 命令" over one that exited non-zero reads as three successes.
	if (run.failed > 0) {
		segments.push(
			<span key="failed" className="tr-run-failed">
				{t("transcript.runFailedWithCount", { count: String(run.failed) })}
			</span>,
		);
	}
	if (run.browser) {
		const order: BrowserOperationAction[] = [
			"click",
			"fill",
			"select",
			"press",
			"scroll",
			"screenshot",
			"type",
			"goto",
			"evaluate",
			"drag",
			"hover",
			"wait",
		];
		const actions = order
			.filter(action => run.browser?.actions[action])
			.map(action => ({ action, summary: run.browser!.actions[action]! }))
			.sort(
				(left, right) =>
					right.summary.count - left.summary.count || order.indexOf(left.action) - order.indexOf(right.action),
			);
		const visible = actions.slice(0, 2);
		if (run.browser.pages > 0) {
			segments.push(
				<span key="browser-pages">
					{t("transcript.runBrowserPagesWithCount", { count: String(run.browser.pages) })}
				</span>,
			);
		}
		for (const { action, summary } of visible) {
			segments.push(
				<span key={`browser-${action}`}>
					{t("transcript.runBrowserActionWithCount", {
						action: browserActionLabel(action),
						count: String(summary.count),
					})}
					{summary.failed > 0 ? ` (${t("tools.failed")} ${summary.failed})` : ""}
				</span>,
			);
		}
		if (run.browser.pages === 0 && visible.length === 0) {
			segments.push(
				<span key="browser-calls">
					{t("transcript.runBrowserCallsWithCount", { count: String(run.browser.calls) })}
				</span>,
			);
		}
		const remainingFailures =
			run.browser.residualFailures - visible.reduce((total, item) => total + item.summary.failed, 0);
		if (remainingFailures > 0) {
			segments.push(
				<span key="browser-failures">
					{t("transcript.runBrowserFailuresWithCount", { count: String(remainingFailures) })}
				</span>,
			);
		}
		if (run.browser.recoveredFailures > 0) {
			segments.push(
				<span key="browser-retries">
					{t("transcript.runBrowserRetriesWithCount", { count: String(run.browser.recoveredFailures) })}
				</span>,
			);
		}
	}
	if (run.other > 0) {
		segments.push(<span key="other">{t("transcript.runOtherWithCount", { count: String(run.other) })}</span>);
	}
	return (
		<button
			type="button"
			className={`tr-run-summary${open ? " tr-run-summary--open" : ""}`}
			data-hold-key={`run:${run.key}`}
			onClick={(event: MouseEvent<HTMLButtonElement>) => onToggle(event.currentTarget)}
			aria-expanded={open}
		>
			<span className="tr-round-fold-icon" aria-hidden>
				<ChevronRight size={12} />
			</span>
			{segments.map((seg, i) => (
				<Fragment key={i}>
					{i > 0 && <span className="tr-round-fold-sep">·</span>}
					{seg}
				</Fragment>
			))}
		</button>
	);
}

/** TUI TtsrNotificationComponent parity: rule violation → stream rewind →
 *  rule inject warning block (warning-tinted, collapsible description). */
export function TtsrBlock({ rules }: { rules: { name: string; description?: string; content?: string }[] }): ReactNode {
	const [open, setOpen] = useState(false);
	const bodyRef = useRef<HTMLDivElement | null>(null);
	useCollapseHeight(open, bodyRef);
	return (
		<div className="tr-ttsr" role="status">
			<button type="button" className="tr-ttsr-head" onClick={() => setOpen(v => !v)} aria-expanded={open}>
				<span className="tr-ttsr-icon" aria-hidden="true">
					⚠
				</span>
				<span className="tr-ttsr-title">{t("settings.rulesInjected")}</span>
				<span className="tr-ttsr-names">{rules.map(r => r.name).join("、")}</span>
				<ChevronRight size={11} className={`tr-chev${open ? " tr-chev--open" : ""}`} />
			</button>
			<div
				ref={bodyRef}
				className={`tr-ttsr-body${open ? "" : " tr-ttsr-body--closed"}`}
				style={collapseStyle(open)}
			>
				<div className="tr-ttsr-desc">{t("settings.rulesInjectedDesc")}</div>
				{rules.map(r => (
					<div key={r.name} className="tr-ttsr-rule">
						<span className="tr-ttsr-rule-name">{r.name}</span>
						{(r.description || r.content) && (
							<span className="tr-ttsr-rule-desc">{(r.description || (r.content ?? "")).slice(0, 200)}</span>
						)}
					</div>
				))}
			</div>
		</div>
	);
}

/** TUI createAdvisorMessageCard parity: batched advisor notes rendered as a
 *  distinct voice — severity-tinted rail + badge, blocker count in the meta,
 *  collapse past 3 notes. Reads `details.notes[]` (clean note text), NEVER the
 *  model-facing `<advisory>` content template.
 *
 *  The expansion state is CONTROLLED (keyed by the entry id at the transcript
 *  level): transcript rows are virtualized, so the block unmounts once it
 *  leaves the overscan window — component-local useState reset the manual
 *  expansion when the row remounted (user: 展开顾问卡滚动离开再回来被折叠). */
export type AdvisorNote = { note?: string; severity?: string; advisor?: string };
export function AdvisorBlock({
	notes,
	open,
	onToggle,
}: {
	notes: AdvisorNote[];
	open: boolean;
	onToggle(): void;
}): ReactNode {
	const blockers = notes.filter(n => n.severity === "blocker").length;
	const shown = open ? notes : notes.slice(0, 3);
	const hidden = notes.length - shown.length;
	return (
		<div className="tr-advisor" role="status">
			<button type="button" className="tr-advisor-head" onClick={onToggle} aria-expanded={open}>
				<span className="tr-advisor-tag">{t("general.advisor")}</span>
				<span className="tr-advisor-meta">
					{t("general.advisorNotes", { count: notes.length })}
					{blockers > 0 ? ` · ${t("general.advisorBlockers", { count: blockers })}` : ""}
				</span>
				<ChevronRight size={11} className={`tr-chev${open ? " tr-chev--open" : ""}`} />
			</button>
			<Reveal open={open} className="tr-advisor-reveal">
				<div className="tr-advisor-body">
					{shown.map((note, i) => (
						<div
							key={i}
							className={`tr-advisor-note${note.severity ? ` tr-advisor-note--${note.severity}` : ""}`}
						>
							<span className="tr-advisor-rail" aria-hidden />
							<div className="tr-advisor-main">
								<div className="tr-advisor-notehead">
									{note.severity ? <span className="tr-advisor-badge">{note.severity}</span> : null}
									{note.advisor && note.advisor !== "default" ? (
										<span className="tr-advisor-who">[{note.advisor}]</span>
									) : null}
								</div>
								<div className="tr-advisor-notebody">{note.note}</div>
							</div>
						</div>
					))}
					{hidden > 0 ? (
						<div className="tr-advisor-more">{t("general.advisorMore", { count: hidden })}</div>
					) : null}
				</div>
			</Reveal>
		</div>
	);
}

/**
 * Block-level liveness for a streaming text block. The `pending` flag is
 * message-scoped — it stays true while the whole turn runs (tool calls,
 * subagents, …) long after THIS block stopped growing. Without block-level
 * tracking the finished block keeps `streaming` on, so its tail stays raw
 * plain text and only renders markdown when the next event flips `pending`
 * (user: "正文直到下一次工具调用或思考才一次性渲染 markdown"). The block is
 * treated as settled once it has been idle past {@link STREAM_IDLE_MS}, and
 * re-animates if it grows again. Model token gaps under the threshold keep
 * the per-char effect running; the pause at the end of a block is what
 * freezes it.
 */
const STREAM_IDLE_MS = 700;

function StreamingTextBlock({
	text,
	live,
	pending,
	working,
	supersededUiBlocks,
	smoothStreaming,
	onImagePreview,
	onOpenBot,
}: {
	text: string;
	/** This block is the message's last text block and the message is
	 *  pending — the only case where the block can still be growing. */
	live: boolean;
	/** The reply can still grow (the turn is running). Unlike `live`, an idle
	 *  gap does not clear it: ui-block diagnostics wait for the turn to end. */
	pending: boolean;
	/** The agent is still working on this turn — the automatic repair waits
	 *  for it, a settled reply's diagnostics do not. */
	working?: boolean;
	supersededUiBlocks?: ReadonlySet<string>;
	smoothStreaming?: boolean;
	/** Forwarded to Markdown: prose pictures (markdown / ui-block) preview. */
	onImagePreview?(img: HTMLImageElement): void;
	/** Forwarded to Markdown: `@bot` mentions in assistant prose chipify. */
	onOpenBot?(botName: string): void;
}): ReactNode {
	const [streaming, setStreaming] = useState(live);
	// useLayoutEffect so the resume lands before paint (an idle → growing
	// transition would otherwise flash one settled frame).
	useLayoutEffect(() => {
		if (!live) {
			setStreaming(false);
			return;
		}
		setStreaming(true);
		const timer = setTimeout(() => setStreaming(false), STREAM_IDLE_MS);
		return () => clearTimeout(timer);
	}, [text, live]);
	return (
		<Markdown
			text={text}
			streaming={streaming}
			pending={pending}
			working={working}
			repair="reply"
			supersededUiBlocks={supersededUiBlocks}
			smoothStreaming={smoothStreaming}
			onImagePreview={onImagePreview}
			onOpenBot={onOpenBot}
		/>
	);
}

export function AssistantBody({
	message,
	results,
	active,
	pending,
	working,
	roundDuration,
	host,
	toolPolicy,
	textOnly = false,
	settledReasoningPreview = true,
	suppressThinking = false,
	showTokenUsage = false,
	usageHere = false,
	botTime,
	smoothStreaming = true,
	taskCardStyle = "swarm",
	/** Turn-final aggregated file artifacts (本轮文件卡片展示在最底部):
	 *  set only on the turn's FINAL assistant message; undefined elsewhere. */
	artifacts,
	/** Turn-wide file changes (本轮修改文件卡). When present it supersedes the
	 *  artifact chips — one file surface per turn, not two. */
	turnFiles,
	/** Turn-delivered files (`present`); the delivery card renders at the tail. */
	presented,
	/** Turn-wide browsed pages (来源卡). Empty turns keep it undefined. */
	sources,
	/** Session thinking level — rendered as `model · level` beside the work
	 *  timer (auto-thinking transparency). */
	thinkingLevel,
	/** Open the transcript full-size image preview (lightbox) for this turn's
	 *  hoisted tool-result media. */
	onPreviewImage,
	renderMcpApp,
	/** Attempt count for a failed turn, merged in from the transcript-wide error
	 *  surface plan. This message owns its round's reason, so the count belongs
	 *  here rather than on a second row repeating the failure. */
	errorAttempt,
	/** Open the bot an assistant-prose `@mention` names; absent = inert. */
	onOpenBot,
	roundModels,
	widgetRevisions,
	supersededUiBlocks,
	canAutoRepairWidget,
}: {
	message: AssistantMessage;
	results: ReadonlyMap<string, ToolResultMessage>;
	active: ReadonlyMap<string, ActiveTool>;
	/** Still streaming — suppress stop-reason chips on the partial message. */
	pending: boolean;
	/** Agent liveness — an unpaired tool call is queued while working, and
	 *  interrupted once the agent is idle (see ToolCard). */
	working?: boolean;
	/** Frozen round duration (ms, recorded at agent_end) — renders the
	 *  completed round's total under its final message. The LIVE count is the
	 *  tail presence row's job now, so this is the only timer left here. */
	roundDuration?: number;
	/** Multi-model breakdown when an orchestrated round ran >= 2 distinct models. */
	roundModels?: readonly TurnModelUsageBreakdown[];
	host?: ToolRenderHost;
	/** The resolved tool-activity answer for this row's lane. One decision for
	 *  cards, the summary and the failure exception — see `toolActivityPolicy`. */
	toolPolicy: ToolActivityPolicy;
	/** Collapsed 活动 fold's reply row: render TEXT blocks (plus the media a
	 *  tool call produced). The turn's process (thinking + tool cards) folds
	 *  into the activity row, so the closed turn reads as "活动 … " + the
	 *  answer, openchamber's model. */
	textOnly?: boolean;
	/** Keep a settled reasoning row's duration detail (`思考过程 · 12s`). The
	 *  presentation policy clears it in compact mode. */
	settledReasoningPreview?: boolean;
	/** This turn's reasoning is drawn by the Transcript-level ThinkingGroup
	 *  (W466); the message body must not paint its own thought rows again. */
	suppressThinking?: boolean;
	/** display.showTokenUsage parity: gate the per-turn usage row. */
	showTokenUsage?: boolean;
	/** The usage row renders on the ROUND's final reply only — every assistant
	 *  message in the wire carries usage, so gating by showTokenUsage alone
	 *  stamped a raw stat line under every tool-call row. */
	usageHere?: boolean;
	/** display.smoothStreaming parity: false disables the reveal. */
	smoothStreaming?: boolean;
	/** display.taskCardStyle parity: "classic" swaps the swarm member grid
	 *  card for the plain tool-call card. */
	taskCardStyle?: "swarm" | "classic";
	/** Turn-final aggregated file artifacts (see above). */
	artifacts?: FileCardItem[];
	/** Turn-wide file changes (see above). */
	turnFiles?: TurnFileChange[];
	/** Turn-delivered files (`present`), rendered as the delivery card. */
	presented?: PresentedFile[];
	/** Turn-wide browsed pages (see above). */
	sources?: TurnSources;
	/** Session thinking level — rendered as `model · level` beside the work
	 *  timer (auto-thinking transparency). */
	thinkingLevel?: string;
	/** Open the transcript full-size image preview (lightbox) for this turn's
	 *  hoisted tool-result media. */
	onPreviewImage?: (images: { src: string; alt: string }[], index: number, element?: HTMLElement | null) => void;
	/** Optional host renderer for hoisted MCP App (`ui://`) tool results. */
	renderMcpApp?: (meta: McpAppToolCardMeta) => ReactNode;
	/** Attempt count for a failed turn (see the prop comment above). */
	errorAttempt?: number;
	/** Bot-chat clock rendered inline at the end of the usage footer line
	 *  (the row suppresses its own separate clock slot when the usage row is
	 *  shown, so there is never a second chronology line). W525. */
	botTime?: { text: string; iso?: string };
	/** Open the bot an assistant-prose `@mention` names; absent = inert. */
	onOpenBot?: (botName: string) => void;
	/** Revision grouping metadata for `widget` calls sharing an id or title. */
	widgetRevisions?: ReadonlyMap<string, WidgetRevisionInfo>;
	/** ```ui block hashes replaced by a later repair turn. */
	supersededUiBlocks?: ReadonlySet<string>;
	/** Whether a specific widget tool call was observed live and may auto-repair. */
	canAutoRepairWidget?: (toolCallId: string) => boolean;
}): ReactNode {
	// Caret goes on the LAST text block only (not the last block of any
	// kind — a trailing thinking/tool block must not get the caret).
	const lastTextIdx = message.content.map(b => b.type).lastIndexOf("text");
	const blocks: ReactNode[] = [];
	const content = message.content;
	for (let i = 0; i < content.length; i++) {
		const block = content[i];
		if (!block) continue;
		if (block.type === "toolCall" && block.name === "generate_image") {
			let end = i;
			let count = 1;
			let scan = i + 1;
			while (scan < content.length) {
				const next = content[scan];
				if (next && next.type === "toolCall" && next.name === "generate_image") {
					end = scan;
					count++;
					scan++;
				} else if (next && next.type === "text" && next.text.trim() === "") {
					// Skip whitespace-only text spacers models emit between parallel image calls.
					scan++;
				} else {
					break;
				}
			}
			if (count >= 2) {
				const group = content.slice(i, end + 1);
				const slots: ImageStatusSlot[] = [];
				for (const item of group) {
					if (item.type !== "toolCall") continue;
					const act = active.get(item.id);
					const res = results.get(item.id);
					const callArgs = act?.args ?? item.arguments;
					const argObj = callArgs && typeof callArgs === "object" ? (callArgs as Record<string, unknown>) : {};
					const prompt =
						typeof argObj.prompt === "string"
							? argObj.prompt
							: typeof argObj.subject === "string"
								? argObj.subject
								: undefined;
					const aspectRatio =
						typeof argObj.aspectRatio === "string"
							? argObj.aspectRatio
							: typeof argObj.aspect_ratio === "string"
								? argObj.aspect_ratio
								: undefined;
					const pics = resultPicturesOf(res);
					const isErr = res?.isError === true;
					const errText =
						isErr && Array.isArray(res?.content)
							? res.content
									.filter(
										(c): c is { type: "text"; text: string } =>
											c.type === "text" && typeof c.text === "string",
									)
									.map(c => c.text)
									.join(" ")
									.trim() || undefined
							: undefined;
					const state: ImageStatusSlot["state"] =
						pics.length > 0 ? "done" : isErr ? "error" : act !== undefined || pending ? "generating" : "queued";
					const pic = pics[0];
					const src = pic
						? pic.data.startsWith("blob:")
							? pic.data
							: `data:${pic.mimeType};base64,${pic.data}`
						: undefined;
					slots.push({
						id: item.id,
						state,
						src,
						mimeType: pic?.mimeType,
						alt: prompt,
						prompt,
						error: errText,
						aspectRatio,
					});
				}
				const hasVisibleSlot = !textOnly || slots.some(s => s.state === "done" || s.state === "error");
				if (hasVisibleSlot) {
					const visibleSlots = textOnly ? slots.filter(s => s.state === "done" || s.state === "error") : slots;
					blocks.push(
						<ImageStatusGrid
							key={`img-group-${block.id}`}
							slots={visibleSlots}
							host={host}
							onOpen={(idx, list, el) => onPreviewImage?.(list, idx, el)}
						/>,
					);
				}
				i = end;
				continue;
			}
		}
		switch (block.type) {
			case "thinking": {
				if (textOnly || suppressThinking) continue;
				// openchamber ReasoningPart parity: never render an EMPTY
				// thinking block once the message is complete — but while
				// streaming, an empty block means the model is thinking with no
				// text yet: show a lightweight loading line (animated dots)
				// instead of nothing (user: thinking state without content).
				const text = (block.thinking ?? "").trim();
				if (!text) {
					if (!pending) continue;
					// Anonymous content blocks have no stable id — index is identity.
					blocks.push(
						<div key={`k${i}`} className="tr-think tr-think--pending" role="status">
							<span className="tr-think-label">{t("transcript.thinkingInProgress")}</span>
							<span className="tr-think-dots" aria-hidden>
								<i />
								<i />
								<i />
							</span>
						</div>,
					);
					continue;
				}
				// Anonymous content blocks have no stable id — index is identity.
				blocks.push(
					<ThinkingBlock
						key={`k${i}`}
						text={block.thinking}
						streaming={pending}
						durationMs={pending ? undefined : message.duration}
						settledDetail={settledReasoningPreview}
					/>,
				);
				continue;
			}
			case "redactedThinking":
				if (textOnly || suppressThinking) continue;
				blocks.push(<ThinkingBlock key={`k${i}`} text="" redacted />);
				continue;
			case "text": {
				// Whitespace-only text blocks (a model/provider emitting "\n" or
				// spaces beside its thinking/tool calls) are not an answer: rendering
				// them made an empty full-width bubble of padding + background, and
				// in bot chat an orphan clock under it (W525).
				if (block.text.trim() === "") continue;
				blocks.push(
					<StreamingTextBlock
						key={`t${i}`}
						text={block.text}
						live={pending && i === lastTextIdx}
						pending={pending}
						working={working}
						supersededUiBlocks={supersededUiBlocks}
						smoothStreaming={smoothStreaming}
						onImagePreview={
							onPreviewImage
								? img =>
										onPreviewImage(
											[
												{
													src: img.currentSrc || img.src,
													alt: img.alt,
													...(img.dataset.localSrc ? { localPath: img.dataset.localSrc } : {}),
												},
											],
											0,
											img,
										)
								: undefined
						}
						onOpenBot={onOpenBot}
					/>,
				);
				continue;
			}
			case "toolCall": {
				// `message_bot` is a conversation event, not process: its centered
				// capsule (sender-side marker / receiver-side arrival) stays visible
				// in a bot lane even when tool cards are hidden by default, and even
				// inside a closed fold's text-only reply row. Without this the sender
				// never saw the DM capsule while the receiver still got the received
				// one. A failed/refused call still falls back to the reason card.
				const botMessageEvent = block.name === "message_bot" || block.name === "message_user";
				// Caller-decided: Transcript passes `toolPolicy` per row, so
				// an EXPANDED 活动 row always shows its process while the setting
				// still hides it everywhere else (including the live round).
				// Suppressing the row outright — the old behaviour — left the
				// process unreachable whenever the round produced no fold.
				if (textOnly) {
					// A closed 活动 fold reads as the answer: thinking and tool
					// cards are process. Artifact cards (`widget` / `board` /
					// `schedule_task` / `notify_user` / `message_bot` / …) and
					// pictures a call produced are output, so the reply keeps them
					// visible even when tool activity is hidden (bot mode).
					const produced = results.get(block.id);
					const isArtifact = isArtifactTool(block.name);
					const isRunCodeCarrier = block.name === "run_code" || block.name === "wait_for_script";
					const hasStandaloneRich =
						resultDeliverablePicturesOf(block.name, produced).length > 0 ||
						(isRunCodeCarrier && hasRunCodeStandaloneSurface(detailsRecord(produced)));
					// A failed call is the reason the turn went wrong, so the fold
					// shows it rather than swallowing it with the rest of the process.
					if (!botMessageEvent && !isArtifact && toolRowHidden(toolPolicy, produced) && !hasStandaloneRich)
						continue;
					blocks.push(
						<ToolCard
							key={block.id}
							toolCallId={block.id}
							name={block.name}
							intent={block.intent}
							args={block.arguments}
							result={produced}
							host={botMessageEvent || isArtifact || hasStandaloneRich ? host : undefined}
							mediaOnly={!isArtifact && hasStandaloneRich}
							onPreviewImage={onPreviewImage}
							renderMcpApp={renderMcpApp}
							widgetRevision={block.name === "widget" ? widgetRevisions?.get(block.id) : undefined}
							widgetRevisions={isRunCodeCarrier ? widgetRevisions : undefined}
							canAutoRepairWidget={
								block.name === "widget" && !pending && working !== true
									? canAutoRepairWidget?.(block.id)
									: false
							}
							canAutoRepairWidgetFor={
								isRunCodeCarrier && !pending && working !== true ? canAutoRepairWidget : undefined
							}
						/>,
					);
					continue;
				}
				const act = active.get(block.id);
				const result = results.get(block.id);
				const livePartial =
					!result &&
					act?.partialResult &&
					typeof act.partialResult === "object" &&
					"content" in act.partialResult &&
					Array.isArray((act.partialResult as { content?: unknown }).content)
						? (act.partialResult as ToolResultMessage)
						: undefined;
				const effective = result ?? livePartial;
				// Failures survive the setting: hiding the one call that broke
				// turns a diagnosis into silence. In bot mode (`toolPolicy.hidden`),
				// deliverables (artifact cards, live/completed generated media, and
				// `run_code` sub-call cards) still surface cleanly without process chrome.
				const isRunCodeCarrier = block.name === "run_code" || block.name === "wait_for_script";
				const hiddenByPolicy = !botMessageEvent && toolRowHidden(toolPolicy, result);
				let policyMediaOnly = false;
				if (hiddenByPolicy) {
					const isArtifact = isArtifactTool(block.name);
					const isSingleImageGen = block.name === "generate_image";
					const hasStandaloneRich =
						resultDeliverablePicturesOf(block.name, effective).length > 0 ||
						(isRunCodeCarrier && hasRunCodeStandaloneSurface(detailsRecord(effective)));
					if (!isArtifact && !isSingleImageGen && !hasStandaloneRich) continue;
					policyMediaOnly = !isArtifact && !(isSingleImageGen && !result);
				}
				const args = act?.args ?? block.arguments;
				blocks.push(
					<ToolCard
						key={block.id}
						toolCallId={block.id}
						name={block.name}
						intent={block.intent ?? act?.intent}
						args={args}
						result={result}
						host={host}
						timestamp={message.timestamp}
						startedAt={act?.startedAt}
						running={!result && (act !== undefined || pending)}
						/* A persisted turn cut off mid-execution: no result, no live
						 * tool, and the agent is idle. Settle it as interrupted
						 * instead of leaving the card pending forever. */
						interrupted={!result && act === undefined && !pending && working !== true}
						partialResult={act?.partialResult}
						taskCardStyle={taskCardStyle}
						mediaOnly={policyMediaOnly}
						onPreviewImage={onPreviewImage}
						renderMcpApp={renderMcpApp}
						widgetRevision={block.name === "widget" ? widgetRevisions?.get(block.id) : undefined}
						widgetRevisions={isRunCodeCarrier ? widgetRevisions : undefined}
						canAutoRepairWidget={
							block.name === "widget" && !pending && working !== true ? canAutoRepairWidget?.(block.id) : false
						}
						canAutoRepairWidgetFor={
							isRunCodeCarrier && !pending && working !== true ? canAutoRepairWidget : undefined
						}
					/>,
				);
				continue;
			}
			default:
				continue;
		}
	}
	const stop = message.stopReason;
	const failed = !pending && (stop === "error" || stop === "aborted");
	return (
		<>
			{blocks}
			{failed ? (
				<TurnErrorBody
					kind={stop === "error" ? "error" : "aborted"}
					raw={message.errorMessage}
					attempt={errorAttempt}
				/>
			) : null}
			{!pending &&
				(() => {
					const hasTurnFiles = turnFiles !== undefined && turnFiles.length > 0;
					const turnFilePaths = hasTurnFiles
						? new Set(turnFiles.map(file => file.path.replaceAll("\\", "/")))
						: null;
					const uniquePresented =
						presented !== undefined && presented.length > 0
							? turnFilePaths
								? presented.filter(file => !turnFilePaths.has(file.path.replaceAll("\\", "/")))
								: presented
							: [];
					return (
						<>
							{hasTurnFiles ? (
								<TurnFilesCard files={turnFiles} />
							) : artifacts !== undefined ? (
								<FileCards items={artifacts} />
							) : null}
							{uniquePresented.length > 0 && <PresentFilesCard files={uniquePresented} host={host} />}
						</>
					);
				})()}
			{!pending && sources !== undefined && <TurnSourcesCard sources={sources} />}
			{/* The live ticker moved to the tail presence row: one live timer per
			 *  session, so a streaming reply no longer carries a second one. A
			 *  COMPLETED round keeps its frozen total here, under its final
			 *  message (每轮单独计时). */}
			{!pending && roundDuration !== undefined && (
				<WorkingLine
					start={0}
					freezeMs={roundDuration}
					meta={formatRoundModelsMeta(roundModels, message.model, thinkingLevel)}
				/>
			)}
			{showTokenUsage && usageHere && !pending && !failed && showsTurnUsage(message) && (
				<TurnUsage message={message} botTime={botTime} roundModels={roundModels} />
			)}
		</>
	);
}

/**
 * Whether an assistant message paints anything at all under the current
 * activity policy (W525). Mirrors {@link AssistantBody}: answer text (non-blank),
 * a visible thought, a visible tool card or its produced media, a failure body,
 * turn surface cards, the frozen round timer or the per-turn usage row. A
 * message whose every block is hidden — tool-only / whitespace-only text rows
 * under hidden bot tool activity, with thinking folded into its group — must
 * render no row at all instead of an empty bubble and an orphan bot-chat clock.
 */
export function hasVisibleAssistantBody(
	message: AssistantMessage,
	opts: {
		results: ReadonlyMap<string, ToolResultMessage>;
		active?: ReadonlyMap<string, ActiveTool>;
		textOnly?: boolean;
		suppressThinking?: boolean;
		pending?: boolean;
		toolPolicy: ToolActivityPolicy;
		roundDuration?: number;
		showTokenUsage?: boolean;
		usageHere?: boolean;
		artifacts?: unknown;
		turnFiles?: readonly unknown[];
		presented?: readonly unknown[];
		sources?: unknown;
	},
): boolean {
	const content = Array.isArray(message.content) ? message.content : [];
	for (const block of content) {
		if (block === null || typeof block !== "object") continue;
		switch (block.type) {
			case "text":
				if (typeof block.text === "string" && block.text.trim() !== "") return true;
				break;
			case "thinking": {
				if (opts.textOnly || opts.suppressThinking) break;
				const thought = typeof block.thinking === "string" ? block.thinking.trim() : "";
				// While pending, an empty thought block draws the loading line.
				if (thought !== "" || opts.pending === true) return true;
				break;
			}
			case "redactedThinking":
				if (!opts.textOnly && !opts.suppressThinking) return true;
				break;
			case "toolCall": {
				// `message_bot` is a conversation-event capsule, not process: it stays
				// visible in a bot lane even with hidden tool activity or in a closed
				// fold's text-only reply (same rule as AssistantBody).
				if (block.name === "message_bot" || block.name === "message_user") return true;
				const produced = opts.results.get(block.id);
				if (!toolRowHidden(opts.toolPolicy, produced)) return true;
				const act = opts.active?.get(block.id);
				const livePartial =
					!produced &&
					act?.partialResult &&
					typeof act.partialResult === "object" &&
					"content" in act.partialResult &&
					Array.isArray((act.partialResult as { content?: unknown }).content)
						? (act.partialResult as ToolResultMessage)
						: undefined;
				const effective = produced ?? livePartial;
				if (isArtifactTool(block.name) || block.name === "generate_image") return true;
				if (resultDeliverablePicturesOf(block.name, effective).length > 0) return true;
				if (
					(block.name === "run_code" || block.name === "wait_for_script") &&
					hasRunCodeStandaloneSurface(detailsRecord(effective))
				)
					return true;
				break;
			}
			default:
				break;
		}
	}
	const pending = opts.pending === true;
	const failed = !pending && (message.stopReason === "error" || message.stopReason === "aborted");
	if (!pending && failed) return true;
	if (!pending) {
		if (opts.turnFiles !== undefined && opts.turnFiles.length > 0) return true;
		if (opts.turnFiles === undefined || opts.turnFiles.length === 0) {
			if (opts.artifacts !== undefined) return true;
		}
		if (opts.presented !== undefined && opts.presented.length > 0) return true;
		if (opts.sources !== undefined) return true;
		if (opts.roundDuration !== undefined) return true;
		if (opts.showTokenUsage && opts.usageHere && showsTurnUsage(message)) return true;
	}
	return false;
}
