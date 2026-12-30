import type { ToolResultMessage } from "@musepi/pi-wire";
import type { ReactNode } from "react";
import { memo, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import { messageText } from "../../lib/format";
import { collapseStyle, useCollapseHeight } from "../../lib/use-collapse.js";
import { mcpAppMetaFromResult, type McpAppToolCardMeta } from "../../mcp-apps/tool-card-meta";
import { ResultVideo } from "../../tool-render/parts";
import { BotMessageMarker, messageBotPeer } from "../../tool-render/tools/bot-marker";
import {
	extractRunCodeRichDisplay,
	extractRunCodeSubCalls,
	type RunCodeSubCall,
	stripRunCodeRichDisplay,
} from "../../tool-render/tools/run-code";
import { ToolView } from "../../tool-render/ToolView";
import type { ToolRenderHost, ToolResultImage } from "../../tool-render/types";
import { detailsRecord } from "../../tool-render/util";
import type { WidgetRevisionInfo } from "./artifact-revisions";
import { ImageCardStack } from "./image-card-stack";
import { ImageStatusGrid, type ImageStatusSlot } from "./image-status-grid";
import { Markdown } from "./Markdown";
import { isArtifactTool, resultPicturesOf, toolShotsOf } from "./tool-media";
import { toolKind } from "./toolcard-shared";
import { SupersededWidgetBar, WidgetCard, widgetPayloadFromResult, widgetStandaloneEnabled } from "./widget-standalone";

/** Hoist a tool result's pictures out of the foldable card: the card keeps the
 *  text/log content (its ZCode summary), while the media renders inline in the
 *  message flow. Both channels are hoisted — content image blocks and
 *  `details.images` (image generators, see tool-media) — and stripped from the
 *  card result so the body never re-renders them. Artifact cards keep their
 *  media inside. */
export function hoistToolMedia(
	result: ToolResultMessage | undefined,
	keepMediaInside: boolean,
): { images: ToolResultImage[]; cardResult: ToolResultMessage | undefined } {
	if (!result || keepMediaInside) return { images: [], cardResult: result };
	const images = resultPicturesOf(result);
	if (images.length === 0) return { images: [], cardResult: result };
	const details = detailsRecord(result);
	return {
		images,
		cardResult: {
			...result,
			content: result.content.filter(block => block.type !== "image"),
			...(details !== null && Array.isArray(details.images) ? { details: { ...details, images: [] } } : {}),
		},
	};
}

/** The centered message_bot marker, or null when the call names no peer
 *  (a refusal or an unparsed result keeps the structured card). The peer
 *  resolves from args first: the marker is readable while the call runs,
 *  not only once the reply lands. */
function messageBotMarker(args: unknown, result: ToolResultMessage | undefined, host?: ToolRenderHost): ReactNode {
	const text = result ? messageText(result).trim() : "";
	let parsed: Record<string, unknown> | null = null;
	if (text.startsWith("{")) {
		try {
			const value: unknown = JSON.parse(text);
			if (value !== null && typeof value === "object" && !Array.isArray(value)) {
				parsed = value as Record<string, unknown>;
			}
		} catch {
			parsed = null;
		}
	}
	// A refusal names no destination: the marker would point nowhere, and
	// the failure belongs in the readable card (bot-team Body shows it).
	if (parsed && typeof parsed.error === "string") return null;
	const peer = messageBotPeer(args, parsed);
	if (!peer) return null;
	return <BotMessageMarker peerId={peer.id} peerName={peer.name} host={host} />;
}

/** `request_secret` settles into one permanent transcript line. While the card is
 *  above the composer there is nothing to draw here (the card IS the surface);
 *  after the answer, the name, outcome and any narrowing stay readable. */
function SecretLine({
	args,
	result,
	running,
	host,
}: {
	args: unknown;
	result?: ToolResultMessage;
	running?: boolean;
	host?: ToolRenderHost;
}): ReactNode {
	if (running && !result) return null;
	const details = detailsRecord(result) ?? {};
	const argsRecord = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
	const read = (key: string): string =>
		typeof details[key] === "string"
			? (details[key] as string)
			: typeof argsRecord[key] === "string"
				? (argsRecord[key] as string)
				: "";
	const status = typeof details.status === "string" ? details.status : undefined;
	const narrowed = Array.isArray(details.scope) && details.scope.length > 0;
	// A login is a saved sign-in, not a value: same row, different words, and its
	// line says what it will be used for rather than which env var it reaches.
	const isLogin = details.fillWith === "browser" || typeof details.site === "string";
	const title = isLogin ? t("tools.loginLineLabel") : t("tools.secretLineLabel");
	const name = read("name");
	const site = read("site");
	const state =
		status === "saved"
			? t(isLogin ? "tools.loginLineSaved" : "tools.secretLineSaved")
			: status === "available"
				? t(isLogin ? "tools.loginLineAvailable" : "tools.secretLineAvailable")
				: status === "cancelled"
					? t("tools.secretLineCancelled")
					: t("tools.secretLineInterrupted");
	// Where the entry now lives, so the line is a way in rather than a dead end.
	const canOpen = typeof host?.openSettings === "function" && (status === "saved" || status === "available");
	return (
		<section className="tr-secret-line" data-status={status ?? "interrupted"} aria-label={`${title} ${name}`}>
			{/* The hover card names the store and offers the way in, which is what a
			 *  line about a saved credential is for: "where did it go?" */}
			<div className="tr-secret-hover" role="tooltip">
				<div className="tr-secret-hover-head">
					<span className="tr-secret-hover-title">{t("tools.secretHoverTitle")}</span>
					<span className="tr-secret-hover-sub">{t("tools.secretHoverWhere")}</span>
				</div>
				{canOpen ? (
					<button type="button" className="tr-secret-hover-action" onClick={() => host?.openSettings?.("secrets")}>
						<span>{t("tools.secretHoverOpen")}</span>
						<svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
							<path
								d="M5 12h14M13 6l6 6-6 6"
								stroke="currentColor"
								strokeWidth="2"
								strokeLinecap="round"
								strokeLinejoin="round"
							/>
						</svg>
					</button>
				) : null}
			</div>
			<span className="tr-secret-label">{title}</span>
			<button
				type="button"
				className="tr-secret-name"
				disabled={!canOpen}
				onClick={canOpen ? () => host?.openSettings?.("secrets") : undefined}
			>
				{name || t("tools.secretLineAnonymous")}
			</button>
			{site ? <span className="tr-secret-scope">{site}</span> : null}
			{narrowed ? <span className="tr-secret-scope">{t("tools.secretScopeWorkspace")}</span> : null}
			{read("purpose") ? <span className="tr-secret-purpose">{read("purpose")}</span> : null}
			<span className="tr-secret-state">{state}</span>
		</section>
	);
}

const PROGRESS_CLOCK_FMT =
	typeof Intl !== "undefined" ? new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }) : null;

/** Posting time in the viewer's locale, right-aligned on the title row. */
function progressTime(timestamp: number | undefined): { label: string; iso: string } | null {
	if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return null;
	const date = new Date(timestamp);
	return {
		label: PROGRESS_CLOCK_FMT
			? PROGRESS_CLOCK_FMT.format(date)
			: date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }),
		iso: date.toISOString(),
	};
}

/** `notify_user` is a progress update, not a tool log: a foldable row with the
 * title, a live/completed state dot and the posting time pinned to the right.
 * A running update starts open (the reader is waiting for it); a completed one
 * starts folded so the transcript stays scannable, and either state can be
 * toggled. */
function ProgressUpdate({
	args,
	running,
	timestamp,
}: {
	args: unknown;
	running?: boolean;
	timestamp?: number;
}): ReactNode {
	const record = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : null;
	const title = record !== null && typeof record.title === "string" ? record.title : "";
	const message = record !== null && typeof record.message === "string" ? record.message : "";
	const time = progressTime(timestamp);
	const [open, setOpen] = useState(running === true);
	const bodyRef = useRef<HTMLDivElement | null>(null);
	useCollapseHeight(open, bodyRef);
	const hasBody = message.length > 0;
	return (
		<section className="tr-progress-update" data-running={running === true} data-open={open}>
			<span className="tr-progress-dot" aria-hidden />
			<div className="tr-progress-main">
				<button
					type="button"
					className="tr-progress-head"
					aria-expanded={hasBody ? open : undefined}
					onClick={hasBody ? () => setOpen(v => !v) : undefined}
					disabled={!hasBody}
				>
					<span className="tr-progress-chev" aria-hidden />
					<span className="tr-progress-title">{title || t("tools.toolNotifyUser")}</span>
					{time !== null && (
						<time className="tr-progress-time" dateTime={time.iso}>
							{time.label}
						</time>
					)}
				</button>
				{hasBody && (
					<div
						ref={bodyRef}
						className={`tr-progress-body-wrap${open ? "" : " tr-progress-body-wrap--closed"}`}
						style={collapseStyle(open)}
					>
						<div className="tr-progress-body">
							<Markdown text={message} repair="off" />
						</div>
					</div>
				)}
			</div>
		</section>
	);
}

export interface ToolCardProps {
	toolCallId: string;
	name: string;
	args: unknown;
	intent?: string;
	result?: ToolResultMessage;
	running?: boolean;
	/** No result and the agent is idle: the call was cut off mid-flight. */
	interrupted?: boolean;
	partialResult?: unknown;
	/** Message timestamp (epoch ms); the progress row's right-aligned time. */
	timestamp?: number;
	/** Wall-clock start of a live call (epoch ms); drives the elapsed readout. */
	startedAt?: number;
	host?: ToolRenderHost;
	/** display.taskCardStyle parity: "classic" uses the plain tool-call card
	 *  instead of the swarm member-grid card. */
	taskCardStyle?: "swarm" | "classic";
	/** Open the transcript-level full-size image preview (lightbox) at this
	 *  tool's inline media; images are hoisted out of the folded card. */
	onPreviewImage?(images: { src: string; alt: string }[], index: number, element?: HTMLElement | null): void;
	/** Optional: the turn's picture only. A closed turn's reply renders text,
	 *  but keeps its media row (the card body stays out) — see
	 *  round-collapse's media exemption. */
	mediaOnly?: boolean;
	/** Optional host renderer for hoisted SEP-1865 MCP App (`ui://`) results.
	 *  Keeps `ToolCard` host-agnostic while allowing desktop/web shells to mount
	 *  an inline `McpAppFrame` with an "open in side panel" action. */
	renderMcpApp?: (meta: McpAppToolCardMeta) => ReactNode;
	/** Revision grouping metadata for `widget` calls sharing an id or title. */
	widgetRevision?: WidgetRevisionInfo;
	/** Full revision lookup table threaded into `run_code` nested `widget` sub-calls. */
	widgetRevisions?: ReadonlyMap<string, WidgetRevisionInfo>;
	/** True only for a live-observed, settled widget call eligible for auto-repair. */
	canAutoRepairWidget?: boolean;
	/** Per-call live-observed lookup threaded into `run_code` nested `widget` sub-calls. */
	canAutoRepairWidgetFor?: (toolCallId: string) => boolean;
}

/** Widget cards render expanded by default (GUI setting
 *  musepi-gui-widget-expanded, written by the appearance chat PrefToggle as
 *  "1"/"0": unset or "1" → expanded, "0" → collapsed; default on — the card
 *  IS the visualization). Artifact cards (`tool-media.isArtifactTool`) never
 *  auto-collapse when the turn completes: process tools fold away, the
 *  artifact stays. */
function widgetDefaultOpen(): boolean {
	try {
		return localStorage.getItem("musepi-gui-widget-expanded") !== "0";
	} catch {
		return true;
	}
}

function isVideoTool(name: string): boolean {
	return name === "agnes_video_gen" || name === "generate_video";
}

function imageSlotFromSubCall(sub: RunCodeSubCall, parentRunning: boolean): ImageStatusSlot {
	const argObj = sub.args && typeof sub.args === "object" ? (sub.args as Record<string, unknown>) : {};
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
	const res = sub.result ?? sub.partialResult;
	const pics = resultPicturesOf(res);
	const isErr = sub.result?.isError === true;
	const errText =
		isErr && Array.isArray(sub.result?.content)
			? sub.result.content
					.filter((c): c is { type: "text"; text: string } => c.type === "text" && typeof c.text === "string")
					.map(c => c.text)
					.join(" ")
					.trim() || undefined
			: undefined;
	const state: ImageStatusSlot["state"] =
		pics.length > 0 ? "done" : isErr ? "error" : parentRunning && sub.running ? "generating" : "queued";
	const pic = pics[0];
	const src = pic ? (pic.data.startsWith("blob:") ? pic.data : `data:${pic.mimeType};base64,${pic.data}`) : undefined;
	return {
		id: sub.toolCallId,
		state,
		src,
		mimeType: pic?.mimeType,
		alt: prompt,
		prompt,
		error: errText,
		aspectRatio,
	};
}

/** Sub-call count above which hoisted `run_code` visual cards paginate. */
const SUB_CALL_LIST_LIMIT = 24;
const SUB_CALL_LIST_INITIAL = 20;

function RunCodeSubCallList({ nodes }: { nodes: readonly ReactNode[] }): ReactNode {
	const [limit, setLimit] = useState(SUB_CALL_LIST_INITIAL);
	if (nodes.length <= SUB_CALL_LIST_LIMIT) return <>{nodes}</>;
	const shown = nodes.slice(0, limit);
	const remaining = nodes.length - shown.length;
	return (
		<>
			{shown}
			{remaining > 0 ? (
				<button type="button" className="tv-expand tr-subcall-more" onClick={() => setLimit(prev => prev * 2)}>
					{t("tools.runCodeShowMoreCalls", { count: String(remaining) })}
				</button>
			) : null}
		</>
	);
}

/** Render `run_code` nested visual/artifact sub-calls by reusing the exact same
 *  `ImageStatusGrid` (for 2+ consecutive `generate_image` calls) and `<ToolCard>`
 *  stack as non-PTC turns — zero duplicated card implementations. */
function renderRunCodeSubCalls(
	subCalls: readonly RunCodeSubCall[],
	opts: {
		parentRunning: boolean;
		mediaOnly?: boolean;
		host?: ToolRenderHost;
		taskCardStyle?: "swarm" | "classic";
		onPreviewImage?: ToolCardProps["onPreviewImage"];
		renderMcpApp?: ToolCardProps["renderMcpApp"];
		widgetRevisions?: ReadonlyMap<string, WidgetRevisionInfo>;
		canAutoRepairWidgetFor?: (toolCallId: string) => boolean;
	},
): ReactNode[] {
	const visible = subCalls.filter(sub => {
		if (sub.name === "present") return false;
		if (sub.name === "widget" && opts.widgetRevisions?.get(sub.toolCallId)?.sameTurnSuperseded) return false;
		return true;
	});
	const nodes: ReactNode[] = [];
	for (let i = 0; i < visible.length; i++) {
		const sub = visible[i]!;
		if (sub.name === "generate_image") {
			let end = i;
			while (end + 1 < visible.length && visible[end + 1]?.name === "generate_image") end++;
			if (end > i) {
				const slots = visible.slice(i, end + 1).map(item => imageSlotFromSubCall(item, opts.parentRunning));
				const filtered = opts.mediaOnly
					? slots.filter(slot => slot.state === "done" || slot.state === "error")
					: slots;
				if (filtered.length > 0) {
					nodes.push(
						<ImageStatusGrid
							key={`rc-img-group-${sub.toolCallId}`}
							slots={filtered}
							host={opts.host}
							onOpen={(idx, list, el) => opts.onPreviewImage?.(list, idx, el)}
						/>,
					);
				}
				i = end;
				continue;
			}
		}
		const subRunning = opts.parentRunning && sub.running === true;
		const subMediaOnly = opts.mediaOnly === true && !isArtifactTool(sub.name) && !isVideoTool(sub.name);
		const subWidgetRev = sub.name === "widget" ? opts.widgetRevisions?.get(sub.toolCallId) : undefined;
		const subCanAutoRepair =
			sub.name === "widget" && !subRunning && !opts.parentRunning
				? opts.canAutoRepairWidgetFor?.(sub.toolCallId) === true
				: false;
		nodes.push(
			<ToolCard
				key={sub.toolCallId}
				toolCallId={sub.toolCallId}
				name={sub.name}
				args={sub.args}
				result={sub.result as ToolResultMessage | undefined}
				partialResult={sub.partialResult}
				running={subRunning}
				interrupted={!opts.parentRunning && !sub.result}
				startedAt={sub.startedAt}
				host={opts.host}
				taskCardStyle={opts.taskCardStyle}
				mediaOnly={subMediaOnly}
				onPreviewImage={opts.onPreviewImage}
				renderMcpApp={opts.renderMcpApp}
				widgetRevision={subWidgetRev}
				canAutoRepairWidget={subCanAutoRepair}
			/>,
		);
	}
	return nodes;
}

const TOOL_SUMMARY_MAX_CHARS = 1000;
const TOOL_IMAGE_GRID_MAX = 12;

function firstNonEmptyLine(text: string): string {
	for (const rawLine of text.split("\n")) {
		const trimmed = rawLine.trim();
		if (trimmed.length > 0) return trimmed;
	}
	return "";
}

function capToolResultSummary(result: ToolResultMessage): {
	result: ToolResultMessage;
	capped: boolean;
} {
	if (!result.isError || !Array.isArray(result.content)) return { result, capped: false };
	const line = firstNonEmptyLine(messageText(result));
	if (line.length <= TOOL_SUMMARY_MAX_CHARS) return { result, capped: false };
	let replaced = false;
	const nextContent = result.content.map(block => {
		if (replaced || block.type !== "text" || typeof block.text !== "string") return block;
		const idx = block.text.indexOf(line);
		if (idx < 0) return block;
		replaced = true;
		return {
			...block,
			text: `${block.text.slice(0, idx)}${line.slice(0, TOOL_SUMMARY_MAX_CHARS)}…${block.text.slice(idx + line.length)}`,
		};
	});
	return replaced ? { result: { ...result, content: nextContent }, capped: true } : { result, capped: false };
}

/** Wire-type adapter over the shared per-tool renderer stack. Media-carrying
 *  results (read image, generate_image, inspect_image, browser screenshots)
 *  are HOISTED out of the card: the tool card keeps its ZCode fold behavior
 *  as a text/log summary, while the result images render inline right below
 *  it in the message flow (craft-agents message-image parity) so the user
 *  never has to expand a folded card to see the picture. */
export const ToolCard = memo(function ToolCard(props: ToolCardProps): ReactNode {
	const {
		toolCallId,
		name,
		intent,
		args,
		result,
		running,
		interrupted,
		partialResult,
		timestamp,
		startedAt,
		host,
		taskCardStyle,
		mediaOnly,
		onPreviewImage,
		widgetRevision,
		widgetRevisions,
		canAutoRepairWidget,
		canAutoRepairWidgetFor,
	} = props;
	const [summaryExpanded, setSummaryExpanded] = useState(false);
	const [showAllMedia, setShowAllMedia] = useState(false);
	// A progress update is prose, not a tool card; no fold, no "using" chrome.
	if (name === "notify_user" && !mediaOnly) {
		return <ProgressUpdate args={args} running={running} timestamp={timestamp} />;
	}
	// `message_user` is a direct 1v1 chat message sent by a bot during a
	// bot-to-bot or background turn: render as clean chat prose, no tool chrome.
	if (name === "message_user" && !mediaOnly) {
		const record = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : null;
		const text = record !== null && typeof record.message === "string" ? record.message.trim() : "";
		if (!text) return null;
		return (
			<div className="tr-direct-user-msg">
				<Markdown text={text} repair="off" />
			</div>
		);
	}
	// A bot message is a transcript EVENT, not process: the centered marker
	// renders in the flow itself (never folded into a round), and the
	// artifact-row exemption in round-collapse keeps its row visible beside
	// it. A missing peer (refused call) keeps the old card so the refusal
	// stays readable.
	if (name === "message_bot" && !mediaOnly) {
		const marker = messageBotMarker(args, result, host);
		if (marker) return marker;
	}
	// A secret request keeps one settled line; the typing surface is the card
	// above the composer, not a transcript row.
	if ((name === "request_secret" || name === "request_login") && !mediaOnly) {
		return <SecretLine args={args} result={result} running={running} host={host} />;
	}
	const partial =
		running && !result ? (typeof partialResult === "string" ? partialResult : messageText(partialResult)) : "";
	const isRunCodeCarrier = name === "run_code" || name === "wait_for_script";
	const structuredPartial =
		(name === "browser" ||
			name === "widget" ||
			isRunCodeCarrier ||
			name === "agnes_video_gen" ||
			name === "generate_video" ||
			name === "generate_image") &&
		running &&
		!result &&
		typeof partialResult === "object" &&
		partialResult !== null &&
		"content" in partialResult &&
		Array.isArray(partialResult.content)
			? (partialResult as ToolResultMessage)
			: undefined;
	const effectiveResult = result ?? structuredPartial;
	// A widget call IS its artifact: with the standalone display on, the card
	// replaces the tool row instead of appearing under a folded one. One
	// payload, one surface — a closed row above a second copy read as a
	// duplication bug.
	if (name === "widget" && widgetStandaloneEnabled()) {
		const payload = widgetPayloadFromResult(effectiveResult);
		if (widgetRevision?.sameTurnSuperseded) return null;
		if (payload && widgetRevision && !widgetRevision.isLatest) {
			return (
				<SupersededWidgetBar
					revision={widgetRevision}
					payload={payload}
					host={host}
					className="tr-widget-inplace"
				/>
			);
		}
		if (payload) {
			return (
				<WidgetCard
					payload={payload}
					host={host}
					revision={widgetRevision}
					toolCallId={toolCallId}
					allowRepair={Boolean(host?.sendPrompt)}
					autoRepair={canAutoRepairWidget === true}
					className="tr-widget-inplace"
				/>
			);
		}
	}
	const effectiveDetails = isRunCodeCarrier ? detailsRecord(effectiveResult) : null;
	const runCodeSubCalls = isRunCodeCarrier ? extractRunCodeSubCalls(effectiveDetails) : [];
	const runCodeRich =
		isRunCodeCarrier && runCodeSubCalls.length === 0 ? extractRunCodeRichDisplay(effectiveDetails) : null;
	const runCodeSubNodes =
		runCodeSubCalls.length > 0
			? renderRunCodeSubCalls(runCodeSubCalls, {
					parentRunning: running === true,
					mediaOnly,
					host,
					taskCardStyle,
					onPreviewImage,
					renderMcpApp: props.renderMcpApp,
					widgetRevisions,
					canAutoRepairWidgetFor,
				})
			: [];
	const runCodeHasImageSlots = (runCodeRich?.imageSlots.length ?? 0) > 0;
	const runCodeHasLegacySurface =
		runCodeRich !== null &&
		(runCodeRich.imageSlots.length > 0 || runCodeRich.widgets.length > 0 || Boolean(runCodeRich.videoUrl));
	// Artifact cards are the deliverable, not process noise, so they never
	// start collapsed. `run_code` hoists its nested visual/artifact sub-calls
	// OUTSIDE its developer box via the shared `<ToolCard>` / `ImageStatusGrid`
	// stack so the code row folds cleanly to one line when done.
	const artifactDefaultOpen = name === "widget" ? widgetDefaultOpen() : true;
	const isArtifact = isArtifactTool(name);
	const { images, cardResult } = hoistToolMedia(
		effectiveResult,
		isArtifact || runCodeHasImageSlots || runCodeSubCalls.length > 0,
	);
	// Computer screenshots live in `details.screenshots` (not content
	// blocks), so the picture hoist misses them — pull them out here too, and
	// blank them from the card result (with a screenshotCount fallback for the
	// summary badge) so the folded body never duplicates.
	const shotSrcs =
		isArtifact || runCodeHasImageSlots || runCodeSubCalls.length > 0 ? [] : toolShotsOf(name, effectiveResult);
	let mediaResult =
		runCodeSubCalls.length > 0 || runCodeRich?.hasAny ? stripRunCodeRichDisplay(cardResult) : cardResult;
	if (shotSrcs.length > 0 && mediaResult) {
		const details = detailsRecord(mediaResult);
		mediaResult = { ...mediaResult, details: { ...details, screenshots: [], screenshotCount: shotSrcs.length } };
	}
	const mediaItems = [
		...images
			// Omitted snapshot blocks ship with empty `data` until the host
			// restores the full `toolResult` entry; skip them instead of
			// synthesizing an empty `data:<mime>;base64,` URL that fails decode.
			.filter(img => img.data.length > 0)
			.map((img, i) => ({
				// Persisted images over the blob threshold keep a `blob:sha256:` ref;
				// ImageCardStack resolves it through the host (lib/blob-image).
				src: img.data.startsWith("blob:") ? img.data : `data:${img.mimeType};base64,${img.data}`,
				mimeType: img.mimeType,
				alt: t("tools.toolResultWithCount", { count: String(i + 1) }),
			})),
		...shotSrcs.map((src, i) => ({ src, alt: t("tools.computerScreenshotWithCount", { count: String(i + 1) }) })),
	];
	const hoistedRunCodeNodes =
		runCodeSubNodes.length > 0 ? (
			<RunCodeSubCallList nodes={runCodeSubNodes} />
		) : runCodeHasLegacySurface && runCodeRich ? (
			<>
				{runCodeRich.imageSlots.length > 0 && (
					<ImageStatusGrid
						slots={runCodeRich.imageSlots}
						host={host}
						onOpen={(idx, list, el) => onPreviewImage?.(list, idx, el)}
					/>
				)}
				{runCodeRich.widgets.map((payload, index) => (
					<WidgetCard
						key={`${payload.type}-${payload.title ?? index}`}
						payload={payload}
						host={host}
						className="tr-widget-inplace"
					/>
				))}
				{runCodeRich.videoUrl && <ResultVideo src={runCodeRich.videoUrl} />}
			</>
		) : null;
	const visibleMediaItems =
		showAllMedia || mediaItems.length <= TOOL_IMAGE_GRID_MAX ? mediaItems : mediaItems.slice(0, TOOL_IMAGE_GRID_MAX);
	const overflowMediaCount =
		mediaItems.length > TOOL_IMAGE_GRID_MAX && !showAllMedia ? mediaItems.length - TOOL_IMAGE_GRID_MAX : 0;
	const mediaStack =
		mediaItems.length > 0 ? (
			<div className="tr-tool-media-wrap">
				<ImageCardStack
					items={visibleMediaItems}
					host={host}
					onOpen={(idx, list, el) => onPreviewImage?.(list, idx, el)}
				/>
				{overflowMediaCount > 0 ? (
					<button
						type="button"
						className="tr-img-overflow-badge"
						aria-label={t("tools.toolImagesOverflow", { count: String(overflowMediaCount) })}
						onClick={() => {
							if (onPreviewImage) onPreviewImage(mediaItems, TOOL_IMAGE_GRID_MAX);
							else setShowAllMedia(true);
						}}
					>
						+{overflowMediaCount}
					</button>
				) : null}
			</div>
		) : null;
	// A closed turn's reply keeps its picture/rich cards without the tool card
	// chrome (AssistantBody passes `mediaOnly` when the fold is closed).
	const mcpAppMeta = props.renderMcpApp && result ? mcpAppMetaFromResult(name, args, result) : undefined;
	if (mediaOnly) {
		if (!hoistedRunCodeNodes && mediaItems.length === 0 && !mcpAppMeta) return null;
		return (
			<>
				{hoistedRunCodeNodes}
				{mediaStack}
				{mcpAppMeta && props.renderMcpApp ? props.renderMcpApp(mcpAppMeta) : null}
			</>
		);
	}
	const cappedResultInfo = mediaResult ? capToolResultSummary(mediaResult) : null;
	const displayedResult = summaryExpanded || !cappedResultInfo ? mediaResult : cappedResultInfo.result;
	const partialCapped = partial.length > TOOL_SUMMARY_MAX_CHARS;
	const displayedPartial =
		partial && !summaryExpanded && partialCapped ? `${partial.slice(0, TOOL_SUMMARY_MAX_CHARS)}…` : partial;
	const hasCappedSummary = Boolean(cappedResultInfo?.capped || partialCapped);
	return (
		<>
			<ToolView
				toolCallId={toolCallId}
				name={name}
				args={args}
				result={displayedResult}
				running={running}
				interrupted={interrupted}
				intent={intent}
				kind={toolKind(name, intent)}
				partial={displayedPartial || undefined}
				startedAt={startedAt}
				host={host}
				taskCardStyle={taskCardStyle}
				/* ZCode parity: live tools open while they run, fold when done;
				 * live `ask` stays folded to one line because the interactive
				 * AskCard already sits docked directly below it (opencode
				 * question_row parity); artifacts stay open per user setting;
				 * a cut-off call opens so its interruption note is readable. */
				defaultOpen={
					isArtifact ? artifactDefaultOpen : (running === true && name !== "ask") || interrupted === true
				}
				collapseWhenDone={!isArtifact && name !== "ask"}
			/>
			{hasCappedSummary ? (
				<button
					type="button"
					className="tr-tool-sum-toggle"
					aria-expanded={summaryExpanded}
					onClick={() => setSummaryExpanded(v => !v)}
				>
					{t(summaryExpanded ? "tools.toolSummaryShowLess" : "tools.toolSummaryShowMore")}
				</button>
			) : null}
			{hoistedRunCodeNodes}
			{mediaStack}
			{mcpAppMeta && props.renderMcpApp ? props.renderMcpApp(mcpAppMeta) : null}
		</>
	);
});
