import {
	type ClientRect,
	type CollisionDetection,
	DndContext,
	type DragEndEvent,
	PointerSensor,
	TouchSensor,
	useDroppable,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import type { RpcClient } from "@musepi/client-core";
import { AgentsPanel, setActivePanelFocus, SlidingNumber, t, type TranslationKey } from "@musepi/client-core";
import { sessionArtifactFiles } from "@musepi/client-core/src/lib/artifact-index";
import {
	browserPanelDescriptor,
	browserTarget,
	reconcileBrowserPanelTabs,
} from "@musepi/client-core/src/lib/browser-panel-tabs";
import { containingBlockOrigin } from "@musepi/client-core/src/lib/containing-block-origin";
import { onStreamKind } from "@musepi/client-core/src/lib/daemon-events-hub";
import {
	canMoveEditorHistory,
	type EditorHistoryDirection,
	type EditorLocation,
	EMPTY_EDITOR_HISTORY,
	moveEditorHistory,
	pushEditorHistory,
	updateEditorHistoryCurrent,
} from "@musepi/client-core/src/lib/editor-navigation";
import { copyToClipboard, openExternalUrl } from "@musepi/client-core/src/lib/electron";
import {
	discardFilePreviewBuffer,
	FILE_WORKSPACE_SURFACE,
	filePreviewBuffers,
	filePreviewWorkspacePath,
	type FileWorkspaceHost,
} from "@musepi/client-core/src/lib/file-workspace";
import { fmtCost } from "@musepi/client-core/src/lib/format";
import {
	browserTabsForSession,
	closeTab as closeBrowserTab,
	getHostState as getBrowserHostState,
	reloadTab as reloadBrowserTab,
	renameTab as renameBrowserTab,
	selectTab as selectBrowserTab,
	setBrowserSession,
	setTabMuted as setBrowserTabMuted,
	subscribeHost as subscribeBrowserHost,
} from "@musepi/client-core/src/lib/managed-browser-host";
import {
	clearPanelMaximizedGeometry,
	collapseMaximizedPanel,
	exitPanelMaximized,
	getPanelMaximized,
	measurePanelMaximizedGeometry,
	panelMaximizeColumn,
	panelSeamAnchorRect,
	panelSeamX,
	SCENE_CARD_SELECTOR,
	SESSION_INFO_SEAT_SELECTOR,
	subscribePanelMaximize,
} from "@musepi/client-core/src/lib/panel-maximize";
import type { PanelShellProps } from "@musepi/client-core/src/lib/panel-shell";
import { panelDropPointer, type PanelDropZone, resolvePanelDrop } from "@musepi/client-core/src/lib/panel-tab-dnd";
import {
	closePanelTabs,
	nudgePanelSplitRatio,
	PANEL_SPLIT_DIVIDER_PX,
	type PanelColumn,
	panelSplitRatio,
	panelSplitRatioAt,
	type PanelTab,
	panelTabId,
	tabsInColumn,
} from "@musepi/client-core/src/lib/panel-tabs";
import {
	MAX_PANEL_WIDTH,
	maxPanelWidth,
	MIN_PANEL_WIDTH,
	PANEL_WIDTH_COLLAPSE_PX,
	PANEL_WIDTH_DEFAULT_PX,
	panelFits,
	setPanelOccupancy,
} from "@musepi/client-core/src/lib/panel-width";
import { useConfirm, usePrompt } from "@musepi/client-core/src/lib/prompt-dialog";
import { resolvePanelTabForPath } from "@musepi/client-core/src/lib/resource-tabs";
import { useShellLayout } from "@musepi/client-core/src/lib/responsive-shell";
import { selectLaunchablePanelTabs, selectPanelTabComponent } from "@musepi/client-core/src/lib/slot-core";
import {
	resolveManagedBrowserPanelTab,
	SlotComponentHost,
	SlotComponentMount,
} from "@musepi/client-core/src/lib/slot-host-engine";
import { extTabGlyph, surfaceGlyph } from "@musepi/client-core/src/lib/surface-glyphs";
import {
	AGENT_INFO_SURFACE,
	agentTabDescriptor,
	isInspectorSurface,
	panelWidth,
	surfaceById,
	surfaceLaneHidden,
	surfaceRequiresSession,
	SURFACES,
	writePanelWidth,
} from "@musepi/client-core/src/lib/surfaces/registry";
import { type PointerDragHandlers, usePointerDrag } from "@musepi/client-core/src/lib/use-pointer-drag";
import { AgentInfoPane } from "@musepi/client-ui-agents/src/client/agent-info-pane";
import { GroupDetailPanel } from "@musepi/client-ui-agents/src/client/GroupDetailPanel";
import { RoomSettingsPane } from "@musepi/client-ui-agents/src/client/RoomSettingsPane";
import { SubagentAvatar } from "@musepi/client-ui-agents/src/client/SubagentAvatar";
import { SubagentPanel, SubagentSessionView } from "@musepi/client-ui-agents/src/client/SubagentPanel";
import { ContextMenu } from "@musepi/client-ui-conversation/src/client/ContextMenu";
import { SideSessionView } from "@musepi/client-ui-conversation/src/client/SideSessionView";
import { RIGHT_PANEL_SLOT } from "@musepi/client-ui-layout/client";
import { PanelTabsEmptyState } from "@musepi/client-ui-layout/src/client/panel-tabs-empty-state";
import { SurfaceTabStripSortable } from "@musepi/client-ui-layout/src/client/surface-tabs";
import {
	HeightMorph,
	Icon,
	type IconName,
	InspectorCard,
	LiquidPrismGauge,
	ScrollEdgeBlur,
	ScrollHeaderHost,
	StackedMeter,
	type StackedMeterSegment,
	StatTile,
	type StatTileDotTone,
	useScrollShadow,
} from "@musepi/client-ui-primitives";
import { FadeScroll } from "@musepi/client-ui-primitives/client";
import { observeResize } from "@musepi/client-ui-primitives/src/client/shared-resize";
import { SplitterGrip } from "@musepi/client-ui-primitives/src/client/SplitterGrip";
import { restrictToXAxis } from "@musepi/client-ui-settings-form";
import type { AgentSnapshot, ContextUsageProjection, WireMessage } from "@musepi/pi-wire";
import {
	Columns2 as Columns2IconData,
	Maximize2 as Maximize2IconData,
	Minimize2 as Minimize2IconData,
	PanelLeft as PanelLeftIconData,
} from "lucide";
import { LayoutGrid, X } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import {
	Fragment,
	type KeyboardEvent as ReactKeyboardEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { JobsPane } from "./JobsPane";

/** Electron <webview> tag (managed browser peer, mounted by
 *  ManagedBrowserHost): the DOM element exposes loadURL/executeJavaScript/etc.
 *  at runtime; only the JSX shape is typed. */
declare global {
	namespace JSX {
		interface IntrinsicElements {
			webview: React.DetailedHTMLProps<
				React.HTMLAttributes<HTMLElement> & {
					src?: string;
					partition?: string;
					allowpopups?: boolean;
					webpreferences?: string;
					onDidFinishLoad?: () => void;
				},
				HTMLElement
			>;
		}
	}
}

/** ZCode right-pane tool views. Backends land behind daemon RPCs; until
 *  then each shows an honest placeholder with its future scope. (The
 *  terminal lives in the bottom dock now, not here.) Exported so the
 *  right-edge rail (RightRail) renders the same icon set. */

function fmtTokens(n: number): string {
	if (!Number.isFinite(n)) return "0";
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
	if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
	return String(n);
}

/** Share of prompt tokens served from cache — the same ratio for the session
 *  totals and for one message's usage, so both tables read one rule. */
function cacheHitPercent(usage: { input: number; cacheRead: number }): number | null {
	const prompt = usage.cacheRead + usage.input;
	return prompt > 0 ? (usage.cacheRead / prompt) * 100 : null;
}

/** Raw-message list cap: recent rows are the ones worth reading, and the
 *  panel is a fixed-height column over the transcript. */
const RAW_MESSAGE_LIMIT = 50;
/** Expanded row preview budget (characters). The copy action always writes the
 *  whole message; the preview only refuses to build an unbounded DOM node. */
const RAW_MESSAGE_PREVIEW_CHARS = 4000;

/** Locale time for an epoch-ms number (or an ISO/number string from older
 *  payloads). One implementation serves job rows and raw-message rows. */
function fmtTimestamp(ts: number | string, options: Intl.DateTimeFormatOptions): string {
	const date = new Date(ts);
	if (Number.isNaN(date.getTime())) return String(ts);
	return date.toLocaleString(undefined, options);
}

function fmtMessageTime(ts: number): string {
	return fmtTimestamp(ts, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Wire roles the panel localizes; anything else keeps its wire identifier,
 *  which is what a raw-message row is for. */
function rawRoleLabel(role: WireMessage["role"]): string {
	if (role === "user") return t("general.user");
	if (role === "assistant") return t("general.assistant");
	if (role === "toolResult") return t("context.roleToolResult");
	return role;
}

/** Expanded row body. Mounted only for the one open row, so the transcript
 *  re-renders that stream in do not serialize every collapsed message. */
function RawMessageJson({ message }: { message: WireMessage }): ReactNode {
	const json = useMemo(() => JSON.stringify(message, null, 2), [message]);
	const preview = json.length > RAW_MESSAGE_PREVIEW_CHARS ? `${json.slice(0, RAW_MESSAGE_PREVIEW_CHARS)}…` : json;
	return (
		<>
			<pre className="gui-ctx-raw-json">{preview}</pre>
			{json.length > RAW_MESSAGE_PREVIEW_CHARS && (
				<div className="gui-ctx-raw-note">{t("context.rawMessageTruncated")}</div>
			)}
		</>
	);
}

interface TokenFigures {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cacheHit: number | null;
}

/** Structured token breakdown block (input / output / cache read / cache write
 *  + cache hit bar), with optional proportional stacked composition bar. */
function TokenTable({
	title,
	figures,
	showBar = false,
	compact = false,
}: {
	title: string;
	figures: TokenFigures | null;
	showBar?: boolean;
	compact?: boolean;
}): ReactNode {
	const [hoveredKey, setHoveredKey] = useState<string | null>(null);
	const buckets: readonly { key: string; label: string; raw: number; value: string; tone: StatTileDotTone }[] = [
		{
			key: "input",
			label: t("sessionInfo.input"),
			raw: figures?.input ?? 0,
			value: figures ? fmtTokens(figures.input) : "—",
			tone: "input",
		},
		{
			key: "output",
			label: t("sessionInfo.output"),
			raw: figures?.output ?? 0,
			value: figures ? fmtTokens(figures.output) : "—",
			tone: "output",
		},
		{
			key: "cacheRead",
			label: t("sessionInfo.cacheRead"),
			raw: figures?.cacheRead ?? 0,
			value: figures ? fmtTokens(figures.cacheRead) : "—",
			tone: "cache-read",
		},
		{
			key: "cacheWrite",
			label: t("sessionInfo.cacheWrite"),
			raw: figures?.cacheWrite ?? 0,
			value: figures ? fmtTokens(figures.cacheWrite) : "—",
			tone: "cache-write",
		},
	];
	const sum = buckets.reduce((acc, item) => acc + Math.max(0, item.raw), 0);
	const hitPct = figures === null || figures.cacheHit === null ? null : figures.cacheHit;
	const segments: readonly StackedMeterSegment[] = buckets.map(b => ({
		key: b.key,
		label: b.label,
		value: b.raw,
		formattedValue: b.value,
		tone: b.tone,
	}));
	return (
		<div className={`gui-ctx-token-section${compact ? " gui-ctx-token-section--compact" : ""}`}>
			<div className="gui-ctx-subhead">
				<span className="gui-ctx-subhead-title">{title}</span>
				{sum > 0 ? <span className="gui-ctx-meta-pill tabular-nums">{fmtTokens(sum)}</span> : null}
			</div>
			{showBar && sum > 0 ? (
				<StackedMeter segments={segments} activeKey={hoveredKey} onHoverKey={setHoveredKey} />
			) : null}
			<div className="gui-ctx-token-grid">
				{buckets.map(item => {
					const share = sum > 0 && item.raw > 0 ? ` (${((item.raw / sum) * 100).toFixed(1)}%)` : "";
					return (
						<StatTile
							key={item.key}
							layout="inline"
							compact={compact}
							dotTone={item.tone}
							label={item.label}
							value={item.value}
							active={hoveredKey === item.key}
							dimmed={hoveredKey !== null && hoveredKey !== item.key}
							title={`${item.label}: ${item.value}${share}`}
							onMouseEnter={showBar ? () => setHoveredKey(item.key) : undefined}
							onMouseLeave={showBar ? () => setHoveredKey(null) : undefined}
						/>
					);
				})}
			</div>
			<div className="gui-ctx-hit-row">
				<span className="gui-ctx-hit-lbl">{t("sessionInfo.cacheHitRate")}</span>
				<div className="gui-ctx-hit-meter">
					<StackedMeter
						size="sm"
						segments={
							hitPct !== null
								? [
										{
											key: "hit",
											label: t("sessionInfo.cacheHitRate"),
											value: Math.max(0, hitPct),
											formattedValue: `${hitPct.toFixed(1)}%`,
											tone: "success",
										},
										{
											key: "miss",
											label: "",
											value: Math.max(0, 100 - hitPct),
											tone: "input",
										},
									]
								: []
						}
						className="gui-ctx-hit-stacked"
					/>
				</div>
				<span className="gui-ctx-hit-val tabular-nums">{hitPct === null ? "—" : `${hitPct.toFixed(1)}%`}</span>
			</div>
		</div>
	);
}

function BrowserPanelTabIcon({ favicon }: { favicon: string | null }): ReactNode {
	const [failed, setFailed] = useState(false);
	if (favicon && !failed) {
		return (
			<img
				src={favicon}
				alt=""
				className="h-3.5 w-3.5 rounded-[3px] object-contain"
				onError={() => setFailed(true)}
			/>
		);
	}
	return <Icon name={surfaceById("browser")?.icon as IconName} className="h-3.5 w-3.5" />;
}

/**
 * The owning session's subagent roster, read from the daemon's disk-backed
 * scan (`session.agents`). Live progress rows come from the session store;
 * this is the durable half — a finished one-shot subagent leaves the registry,
 * but its transcript and child session stay on disk, so the roster must not be
 * rebuilt from the registry alone.
 *
 * The scan hits the filesystem, so it is NOT polled on a short timer: a
 * `agent-lifecycle` frame (spawned / completed / failed / aborted) means the
 * disk row set just changed, and that is when it is re-read. The slow interval
 * behind it is a safety net for the one case events cannot cover — a child
 * whose row appears without this daemon emitting anything (a transcript
 * written by another process).
 */
function useSubagentRoster(rpc: RpcClient, sessionId: string | null, enabled: boolean): readonly AgentSnapshot[] {
	const [roster, setRoster] = useState<readonly AgentSnapshot[]>([]);
	useEffect(() => {
		if (!sessionId) {
			setRoster([]);
			return;
		}
		if (!enabled) return;
		let alive = true;
		const poll = (): void => {
			void rpc
				.request<{
					agents: {
						id: string;
						sessionId: string;
						displayName: string;
						agentName?: string | null;
						kind: string;
						status: string;
						activity?: string | null;
						lastActivity?: number | null;
						hasSessionFile?: boolean;
						capabilities?: AgentSnapshot["capabilities"];
					}[];
				}>("session.agents", { sessionId })
				.then(d => {
					if (!alive) return;
					setRoster(
						(d.agents ?? []).map(row => ({
							id: row.id,
							displayName: row.displayName,
							...(row.agentName ? { agentName: row.agentName } : undefined),
							kind: "sub" as const,
							parentId: sessionId,
							status:
								row.status === "running" ||
								row.status === "idle" ||
								row.status === "parked" ||
								row.status === "aborted"
									? row.status
									: "idle",
							hasSessionFile: row.hasSessionFile !== false,
							createdAt: row.lastActivity ?? 0,
							lastActivity: row.lastActivity ?? 0,
							sessionId: row.sessionId,
							...(row.activity ? { activity: row.activity } : undefined),
							...(row.capabilities ? { capabilities: row.capabilities } : undefined),
						})),
					);
				})
				.catch(() => {
					/* fail-open: keep the rows already shown */
				});
		};
		poll();
		const timer = setInterval(poll, ROSTER_FALLBACK_MS);
		// A lifecycle frame means the disk row set changed; coalesce a burst
		// (a parallel spawn emits one frame per member) into one scan.
		let pending: ReturnType<typeof setTimeout> | null = null;
		const off = onStreamKind(rpc, "agent-lifecycle", event => {
			if (event.sessionId !== undefined && event.sessionId !== sessionId) return;
			if (pending !== null) return;
			pending = setTimeout(() => {
				pending = null;
				if (alive) poll();
			}, ROSTER_REFRESH_COALESCE_MS);
		});
		return () => {
			alive = false;
			clearInterval(timer);
			if (pending !== null) clearTimeout(pending);
			off();
		};
	}, [rpc, sessionId, enabled]);
	return roster;
}

/** Live rows first (status, progress, completion markers), enriched with the
 *  durable roster's child session id / summary, then the roster rows the
 *  store does not know about. One row per agent id. */
function mergeSubagentRoster(
	live: readonly AgentSnapshot[],
	roster: readonly AgentSnapshot[],
): readonly AgentSnapshot[] {
	if (roster.length === 0) return live;
	const persisted = new Map(roster.map(agent => [agent.id, agent]));
	const merged = live.map(agent => {
		const disk = persisted.get(agent.id);
		if (!disk) return agent;
		persisted.delete(agent.id);
		return {
			...agent,
			sessionId: agent.sessionId ?? disk.sessionId,
			activity: agent.activity ?? disk.activity,
			hasSessionFile: agent.hasSessionFile || disk.hasSessionFile,
			...(agent.capabilities || disk.capabilities
				? { capabilities: agent.capabilities ?? disk.capabilities }
				: undefined),
		};
	});
	if (persisted.size === 0) return merged;
	const rest = [...persisted.values()].sort((a, b) => b.lastActivity - a.lastActivity);
	return [...merged, ...rest];
}

/** Width the panel opens at when nothing is stored. 340 is the first snap point
 *  that reads as a tool column without taking a third of the row from the chat
 *  column (450 measured as a near-1:1 split against a 550px chat column at
 *  1440). The double-click reset must not call `panelWidth()` itself — it reads
 *  the stored width, so the reset would be a no-op. */
const DEFAULT_PANEL_WIDTH = PANEL_WIDTH_DEFAULT_PX;

/** Dedicated blank right-panel home tab surface (`+` → New blank tab). */
export const BLANK_PANEL_SURFACE = "blank";

/**
 * Right pane — ZCode-style session tools: 上下文 / 文件 tabs plus a tool
 * rail (git graph, PRs, diff, notes, browser). The file tree and context
 * summary are live; the tool views are framed placeholders waiting on
 * their daemon backends (the terminal lives in the bottom dock).
 */
export interface McpAppListEntry {
	readonly serverName: string;
	readonly toolName: string;
	readonly title?: string;
	readonly description?: string;
	readonly ui?: {
		readonly resourceUri?: string;
		readonly entrypoints?: readonly { readonly type: string; readonly title?: string; readonly label?: string }[];
	};
}

export interface AuxPaneMcpApp {
	readonly appKey: string;
	readonly serverName: string;
	readonly label: string;
	readonly description?: string;
}

/**
 * Filter SEP-1865 MCP App descriptors to tools that explicitly declare an
 * `aux_pane` entrypoint. Inline-only tools (omitted/empty `entrypoints`) stay
 * in the conversation transcript instead of flooding the side-panel `+` menu.
 */
export function selectAuxPaneMcpApps(apps: readonly McpAppListEntry[]): AuxPaneMcpApp[] {
	const out: AuxPaneMcpApp[] = [];
	for (const app of apps) {
		if (!app.ui?.resourceUri) continue;
		const auxEp = app.ui.entrypoints?.find(ep => ep.type === "aux_pane");
		if (!auxEp) continue;
		const label = auxEp.title?.trim() || auxEp.label?.trim() || app.title?.trim() || app.toolName;
		out.push({
			appKey: `${app.serverName}/${app.toolName}`,
			serverName: app.serverName,
			label,
			...(app.description ? { description: app.description } : {}),
		});
	}
	out.sort((a, b) => a.serverName.localeCompare(b.serverName) || a.label.localeCompare(b.label));
	return out;
}

/** Group `aux_pane` MCP Apps by `serverName`, preserving sorted order. */
export function groupMcpAppsByServer(
	apps: readonly AuxPaneMcpApp[],
): Array<{ serverName: string; apps: AuxPaneMcpApp[] }> {
	const groups = new Map<string, AuxPaneMcpApp[]>();
	for (const app of apps) {
		const list = groups.get(app.serverName);
		if (list) list.push(app);
		else groups.set(app.serverName, [app]);
	}
	return [...groups.entries()].map(([serverName, list]) => ({ serverName, apps: list }));
}

/** Scroll frame lifting Agent/Bot identity heads above progressive blur + dissolve. */
function AgentInfoScrollFrame({ children }: { children: ReactNode }): ReactNode {
	const scrollRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(scrollRef);
	return (
		<ScrollHeaderHost className="gui-agent-info-host flex min-h-0 min-w-0 flex-1 flex-col">
			<div
				ref={scrollRef}
				className="gui-agent-info-scroller min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
				data-scroll-dissolve-target="both"
			>
				{children}
			</div>
			<ScrollEdgeBlur edge="top" />
			<ScrollEdgeBlur edge="end" />
		</ScrollHeaderHost>
	);
}

export function ContextPanel({
	snap,
	rpc,
	className,
	open = true,
	openRequest = null,
	browserOpenRequest = null,
	onBrowserTakeover,
	extTabs = [],
	onViewChange,
	panelTabs,
	onExpandPanel,
	onCollapsePanel,
	agentId,
	onAgentSelect,
	onOpenSession,
	onNewSession,
	agentHost,
	leafId,
	activePathIds,
	/** 激活路径过滤集(回退/切分支后时间线/统计只呈现当前分支)。 */
	pathEntries,
	onBranchTo,
	onSwitchTo,
	onForkAt,
	onJumpToEntry,
	planShowRequest,
	noteShowRequest,
	reviewRequest,
	overviewEntries,
	overviewLoading,
	overviewError,
	onLoadOlderHistory,
	onOpenSettings,
	onAddProvider,
	cwd: cwdOverride,
	sessionTitle = null,
	room,
	onRoomSaved,
	selfBotId,
	onOpenBotChat,
	bot,
	onBotSaved,
	renderBotManagePane,
	botManageTabRequest,
	onJumpToSessionEntry,
	onOpenFileInPanel,
	renderComposer,
	renderMcpAppPanel,
}: PanelShellProps): ReactNode {
	// `??` is not enough here: the store's view always carries a cwd STRING, so a
	// session opened without one hands us "" — a non-null value that would
	// shadow the host's project cwd and leave the files surface unopenable.
	const cwd = snap?.state?.cwd || cwdOverride || "";
	const browserSessionId = snap?.sessionId ?? null;
	// Room island landing: details first, settings behind its gear. Switching
	// rooms resets to details — a fresh room must not inherit another's editor.
	const [roomView, setRoomView] = useState<"detail" | "settings">("detail");
	const roomId = room?.id ?? null;
	useEffect(() => {
		setRoomView("detail");
	}, [roomId]);
	const subagentRoster = useSubagentRoster(rpc, browserSessionId, open);
	const rosterAgents = useMemo(
		() => mergeSubagentRoster(snap?.agents ?? [], subagentRoster),
		[snap?.agents, subagentRoster],
	);
	const browserHost = useSyncExternalStore(subscribeBrowserHost, getBrowserHostState, getBrowserHostState);
	const browserTabs = useMemo(
		() => browserTabsForSession(browserSessionId, browserHost),
		[browserSessionId, browserHost],
	);
	useEffect(() => setBrowserSession(browserSessionId), [browserSessionId]);
	// Runtime-only editor locations survive file-tab remounts, but never cross
	// workspaces. Ordinary cursor movement updates the current entry in place.
	const editorHistoryRef = useRef(EMPTY_EDITOR_HISTORY);
	const editorLocationRef = useRef<EditorLocation | null>(null);
	const [editorHistoryAvailability, setEditorHistoryAvailability] = useState({ back: false, forward: false });
	useEffect(() => {
		editorHistoryRef.current = EMPTY_EDITOR_HISTORY;
		editorLocationRef.current = null;
		setEditorHistoryAvailability({ back: false, forward: false });
	}, [cwd]);
	// Session stats: message counts by role + wall-clock run time. P1-12: the
	// counts and the first timestamp only move when the entry LIST shape
	// changes — a streaming content upsert replaces a message object in place —
	// so the O(n) scan gates on structureRev instead of running on every
	// streamed frame.
	const { messageCount, userMessageCount, assistantMessageCount, firstTs } = useMemo(() => {
		const entries = snap?.entries ?? [];
		let messages = 0;
		let user = 0;
		let assistant = 0;
		let first: string | undefined;
		for (const entry of entries) {
			if (first === undefined && typeof entry.timestamp === "string") first = entry.timestamp;
			if (entry.type !== "message") continue;
			messages += 1;
			if (entry.message.role === "user") user += 1;
			else if (entry.message.role === "assistant") assistant += 1;
		}
		return { messageCount: messages, userMessageCount: user, assistantMessageCount: assistant, firstTs: first };
	}, [snap?.structureRev]);
	const runMinutes =
		typeof firstTs === "string" ? Math.max(0, Math.round((Date.now() - new Date(firstTs).getTime()) / 60000)) : 0;

	// Cumulative token usage over every settled assistant message: input /
	// output / cache-read / cache-write buckets, their spend, and the cache hit
	// rate. The final usage of a round lands on
	// the same message through a content upsert — no structureRev bump — so the
	// memo also keys on `working`: the write→idle flip is that round's settle
	// signal.
	const usageTotals = useMemo(() => {
		const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: 0 };
		for (const entry of snap?.entries ?? []) {
			if (entry.type !== "message") continue;
			const message = entry.message;
			if (message.role !== "assistant") continue;
			const usage = message.usage;
			if (!usage) continue;
			totals.input += usage.input;
			totals.output += usage.output;
			totals.cacheRead += usage.cacheRead;
			totals.cacheWrite += usage.cacheWrite;
			totals.totalTokens += usage.totalTokens;
			totals.cost += usage.cost?.total ?? 0;
		}
		return totals;
	}, [snap?.structureRev, snap?.working]);
	const cacheHitRate = cacheHitPercent(usageTotals);
	// Latest settled assistant message with non-zero usage (falling back to the
	// trailing assistant entry if all are zero so an empty/aborted turn does not
	// blank out the panel with a wall of zeros).
	const latestAssistant = useMemo(() => {
		const entries = snap?.entries ?? [];
		let fallback: { usage: Extract<WireMessage, { role: "assistant" }>["usage"] | null } | null = null;
		for (let index = entries.length - 1; index >= 0; index -= 1) {
			const entry = entries[index];
			if (entry?.type !== "message" || entry.message.role !== "assistant") continue;
			const u = entry.message.usage ?? null;
			if (!fallback) fallback = { usage: u };
			if (u && (u.totalTokens > 0 || u.input > 0 || u.output > 0 || u.cacheRead > 0)) {
				return { usage: u };
			}
		}
		return fallback;
	}, [snap?.structureRev, snap?.working]);
	// Raw message rows, newest first and capped. The row keeps the wire message
	// itself and serializes only when expanded or copied.
	const rawMessages = useMemo(() => {
		const entries = snap?.entries ?? [];
		const rows: { id: string; message: WireMessage }[] = [];
		for (let index = entries.length - 1; index >= 0 && rows.length < RAW_MESSAGE_LIMIT; index -= 1) {
			const entry = entries[index];
			if (entry?.type !== "message") continue;
			rows.push({ id: entry.id, message: entry.message });
		}
		return rows;
	}, [snap?.structureRev, snap?.working]);
	const hiddenRawMessageCount = Math.max(0, messageCount - rawMessages.length);

	// 本会话产物 (KiroCrew two-source shape): every file this chat produced,
	// derived from the loaded entries with the transcript cards' own
	// aggregation (last write wins, newest turn first). Gated like the usage
	// totals above — a streaming content upsert does not add files, the
	// settle flip does.
	const sessionFiles = useMemo(
		() => sessionArtifactFiles(snap?.entries ?? []),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[snap?.structureRev, snap?.working],
	);

	// Tool selection is controlled from ChatView (shared with RightRail).
	// Context-window usage is the host-computed `contextUsage` projection — the
	// same whole value the composer ring and the Agent tab read, so this tab
	// cannot show a different number.
	const ctxUsage = snap?.projections?.get("contextUsage") as ContextUsageProjection | undefined;
	// Raw-message interactions: one row expands at a time; copy feedback clears
	// itself after the standard two-second confirmation. Both reset when the
	// panel switches sessions (ids are only meaningful inside one transcript).
	const [expandedRawId, setExpandedRawId] = useState<string | null>(null);
	const [copiedRawId, setCopiedRawId] = useState<string | null>(null);
	const copyResetRef = useRef<number | null>(null);
	useEffect(() => {
		setExpandedRawId(null);
		setCopiedRawId(null);
	}, [snap?.sessionId]);
	useEffect(
		() => () => {
			if (copyResetRef.current !== null) window.clearTimeout(copyResetRef.current);
		},
		[],
	);
	const copyRawMessage = useCallback((id: string, value: string): void => {
		void copyToClipboard(value).then(ok => {
			if (!ok) return;
			setCopiedRawId(id);
			if (copyResetRef.current !== null) window.clearTimeout(copyResetRef.current);
			copyResetRef.current = window.setTimeout(() => {
				setCopiedRawId(current => (current === id ? null : current));
				copyResetRef.current = null;
			}, 2000);
		});
	}, []);
	// Docked detail snapshot: the selection is owned by ChatView (the
	// swarm-card member row in the transcript opens it too), so the layer
	// resolves against the live snapshot here. The agents-hub rows and the
	// sub-session rows open the agent TAB instead (agentTabDescriptor) —
	// the drawer is the transcript-driven secondary entry.
	const agent = agentId !== null ? (rosterAgents.find(a => a.id === agentId) ?? null) : null;
	const dockAgentId = agent?.id ?? null;
	const agentProgress = dockAgentId !== null ? (snap?.progress.get(dockAgentId)?.progress ?? null) : null;
	const dockOpen = agentId !== null;
	// The roster highlights whichever agent session is focused, so a tab the
	// user opened (or restored) reads as the selection the drawer used to own.
	const activeAgentTabKey = (() => {
		const active = panelTabs.tabs.find(tab => tab.id === panelTabs.activeId);
		return active?.surface === "agent" ? (active.dedupeKey ?? null) : null;
	})();
	// Surface-tab context menu (right-click): close / close others / close all.
	const [tabMenu, setTabMenu] = useState<{ id: string; x: number; y: number } | null>(null);
	// Promise-based dialogs shared by the tab strip's tab menu and the file
	// close guard (rename prompt / discard-unsaved confirm).
	const { prompt } = usePrompt();
	const { confirm } = useConfirm();
	// Relay external reveal requests into the FilePane preview. One-shot per
	// nonce: the request object stays non-null forever (it is only ever
	// re-issued with a higher nonce), so an effect that re-runs for any other
	// reason must not re-navigate. That is exactly what happened to the
	// browser relay below — a re-render snapped the panel back to the browser
	// tab, so "open a new tab" looked broken.
	const revealedNonceRef = useRef({ file: 0, browser: 0 });
	useEffect(() => {
		if (!openRequest || openRequest.nonce === revealedNonceRef.current.file) return;
		if (!selectPanelTabComponent(extTabs, FILE_WORKSPACE_SURFACE)) return;
		revealedNonceRef.current.file = openRequest.nonce;
		const name = openRequest.path.split(/[\\/]/).pop() || openRequest.path;
		// Resource resolver (dsh parity): a registered pattern may claim this
		// path for another surface (extension > builtin > files fallback).
		// The claim only wins when that surface's component is actually
		// registered — a stale pattern must never open a dead tab.
		const resolved = resolvePanelTabForPath(openRequest.path);
		if (resolved !== FILE_WORKSPACE_SURFACE && selectPanelTabComponent(extTabs, resolved)) {
			onViewChange(resolved);
			panelTabs.open({
				surface: resolved,
				target: openRequest.path,
				label: name,
				preview: openRequest.pin !== true,
			});
			return;
		}
		onViewChange(FILE_WORKSPACE_SURFACE);
		panelTabs.open({
			surface: FILE_WORKSPACE_SURFACE,
			target: openRequest.path,
			label: name,
			preview: openRequest.pin !== true,
		});
	}, [openRequest, onViewChange, panelTabs.open, extTabs]);

	const syncEditorHistoryAvailability = useCallback((): void => {
		setEditorHistoryAvailability({
			back: canMoveEditorHistory(editorHistoryRef.current, "back"),
			forward: canMoveEditorHistory(editorHistoryRef.current, "forward"),
		});
	}, []);
	const [activeEditorLine, setActiveEditorLine] = useState<{ path: string; line: number } | null>(null);
	const onEditorPositionChange = useCallback((location: EditorLocation): void => {
		editorLocationRef.current = location;
		editorHistoryRef.current = updateEditorHistoryCurrent(editorHistoryRef.current, location);
		if (typeof location.lineNumber === "number" && location.lineNumber > 0) {
			setActiveEditorLine(prev =>
				prev && prev.path === location.path && prev.line === location.lineNumber
					? prev
					: { path: location.path, line: location.lineNumber },
			);
		}
	}, []);
	const openEditorLocation = useCallback(
		(location: EditorLocation, newInstance: boolean): void => {
			const target = filePreviewWorkspacePath(cwd, location.path);
			const descriptor = {
				surface: "files" as const,
				target,
				label: location.path.split(/[\\/]/).pop() || location.path,
				preview: false,
			};
			const id = panelTabId(descriptor);
			const windows = /^[A-Za-z]:[\\/]/.test(cwd) || cwd.startsWith("\\\\");
			const existing = panelTabs.tabs.find(tab => {
				if (tab.id === id) return true;
				if (tab.surface !== "files" || tab.target === null) return false;
				const tabTarget = filePreviewWorkspacePath(cwd, tab.target);
				return windows ? tabTarget.toLowerCase() === target.toLowerCase() : tabTarget === target;
			});
			// History never pins a preview merely because the user went back to it.
			if (existing && !newInstance) panelTabs.activate(existing.id);
			else panelTabs.open(descriptor, { forceNew: newInstance });
		},
		[cwd, panelTabs],
	);
	const onEditorNavigate = useCallback(
		(source: EditorLocation, target: EditorLocation): void => {
			editorHistoryRef.current = pushEditorHistory(editorHistoryRef.current, source, target);
			editorLocationRef.current = target;
			syncEditorHistoryAvailability();
			if (source.path !== target.path) openEditorLocation(target, true);
		},
		[openEditorLocation, syncEditorHistoryAvailability],
	);
	const navigateEditorHistory = useCallback(
		(direction: EditorHistoryDirection): EditorLocation | null => {
			const current = editorLocationRef.current;
			if (current) editorHistoryRef.current = updateEditorHistoryCurrent(editorHistoryRef.current, current);
			const result = moveEditorHistory(editorHistoryRef.current, direction);
			if (!result) return null;
			editorHistoryRef.current = result.history;
			editorLocationRef.current = result.location;
			syncEditorHistoryAvailability();
			openEditorLocation(result.location, false);
			return result.location;
		},
		[openEditorLocation, syncEditorHistoryAvailability],
	);

	const openBrowserPanel = useCallback(
		(options?: { column?: PanelColumn; forceNew?: boolean; url?: string }): string => {
			const managed = resolveManagedBrowserPanelTab({
				forceNew: options?.forceNew,
				url: options?.url,
				sessionId: browserSessionId,
			});
			const existing = panelTabs.tabs.find(tab => browserTarget(tab) === managed.id);
			panelTabs.open(browserPanelDescriptor(managed, t("tools.browserEmptyTab")), {
				column: options?.column ?? existing?.column,
				maxPerSurface: Number.POSITIVE_INFINITY,
			});
			return managed.id;
		},
		[browserSessionId, panelTabs.open, panelTabs.tabs],
	);
	const revealBrowserTab = useCallback(
		(tabId: string): void => {
			const managed = browserTabs.find(tab => tab.id === tabId);
			if (!managed) return;
			selectBrowserTab(tabId);
			const existing = panelTabs.tabs.find(tab => browserTarget(tab) === tabId);
			panelTabs.open(browserPanelDescriptor(managed, t("tools.browserEmptyTab")), {
				column: existing?.column,
				maxPerSurface: Number.POSITIVE_INFINITY,
			});
		},
		[browserTabs, panelTabs.open, panelTabs.tabs],
	);

	useEffect(() => {
		const desired = reconcileBrowserPanelTabs(panelTabs, browserTabs, t("tools.browserEmptyTab"));
		const current = new Map(panelTabs.tabs.filter(tab => tab.surface === "browser").map(tab => [tab.id, tab]));
		const desiredTabs = desired.tabs.filter(tab => tab.surface === "browser");
		const desiredIds = new Set(desiredTabs.map(tab => tab.id));
		const removed = [...current.keys()].filter(id => !desiredIds.has(id));
		if (removed.length > 0) panelTabs.closeMany(removed);
		for (const tab of desiredTabs) {
			const existing = current.get(tab.id);
			if (existing?.label === tab.label) continue;
			const managed = browserTabs.find(candidate => candidate.id === browserTarget(tab));
			if (!managed) continue;
			panelTabs.open(browserPanelDescriptor(managed, t("tools.browserEmptyTab")), {
				column: tab.column,
				reveal: false,
				now: tab.touchedAt,
				maxPerSurface: Number.POSITIVE_INFINITY,
			});
		}
	}, [browserTabs, panelTabs]);

	const hostActiveRef = useRef<string | null>(null);
	const panelCloseHostSyncRef = useRef(false);
	useEffect(() => {
		const activeId = browserHost.activeId;
		if (hostActiveRef.current === activeId) return;
		hostActiveRef.current = activeId;
		if (panelCloseHostSyncRef.current) {
			panelCloseHostSyncRef.current = false;
			return;
		}
		if (!activeId) return;
		const managed = browserTabs.find(tab => tab.id === activeId);
		if (!managed) return;
		const existing = panelTabs.tabs.find(tab => browserTarget(tab) === activeId);
		panelTabs.open(browserPanelDescriptor(managed, t("tools.browserEmptyTab")), {
			column: existing?.column,
			maxPerSurface: Number.POSITIVE_INFINITY,
		});
	}, [browserHost.activeId, browserTabs, panelTabs.open, panelTabs.tabs]);

	useEffect(() => {
		if (!browserOpenRequest || browserOpenRequest.nonce === revealedNonceRef.current.browser) return;
		revealedNonceRef.current.browser = browserOpenRequest.nonce;
		openBrowserPanel();
	}, [browserOpenRequest, openBrowserPanel]);

	const agentBrowserTabRef = useRef<string | null>(null);
	useEffect(() => {
		// The maximize store is read directly (not mirrored into a ref): it is
		// a module-level external store, always current at callback time.
		if (getPanelMaximized() || !browserHost.agentActivity || !browserHost.activity) return;
		if (!browserTabs.some(tab => tab.id === browserHost.activity?.tabId)) return;
		const key = browserHost.activity.id;
		if (agentBrowserTabRef.current === key) return;
		agentBrowserTabRef.current = key;
		revealBrowserTab(browserHost.activity.tabId);
		if (!open) onExpandPanel?.();
	}, [browserHost.agentActivity, browserHost.activity, browserTabs, revealBrowserTab, open, onExpandPanel]);
	// One resizable width for the whole panel: switching tabs or views never
	// mutates the user's preferred width (kimi-code usePanelTabs / opencode
	// width.rs pattern). Effective width is derived non-destructively from
	// `preferredWidth` clamped to the live layout cap (`widthCap`), so transient
	// view switches or narrow windows never permanently shrink the panel.
	const [preferredWidth, setPreferredWidth] = useState(() => panelWidth());
	const preferredWidthRef = useRef(preferredWidth);
	preferredWidthRef.current = preferredWidth;
	const [widthCap, setWidthCap] = useState<number>(MAX_PANEL_WIDTH);
	const width = Math.min(preferredWidth, widthCap);
	// Maximize (openchamber fullscreen-surface / proma quick-window parity):
	// the panel floats over the session column at near-full width/height;
	// toggling off returns to the persisted width. The toggle itself lives in
	// lib/panel-maximize.ts: one document-level controller owns the store, the
	// class, the measured geometry and the FLIP. This component only reads the
	// store for the labels/icon and tags its buttons with `data-panel-maximize`.
	const maximized = useSyncExternalStore(subscribePanelMaximize, getPanelMaximized, getPanelMaximized);
	// Floating tabs (dsh dockkit float parity, reduced): a tab lifted out of
	// the docked columns into a viewport-fixed card. Rects persist per
	// session; the tab stays in panelTabs state (strip membership is derived
	// by filtering floated ids out of the docked views below).
	const floatStorageKey = `musepi-gui-panel-floats:${snap?.sessionId ?? cwd}`;
	const [floatRects, setFloatRects] = useState<Record<string, FloatRect>>(() => loadFloatRects(floatStorageKey));
	useEffect(() => {
		setFloatRects(loadFloatRects(floatStorageKey));
	}, [floatStorageKey]);
	const updateFloatRect = (id: string, rect: FloatRect): void => {
		setFloatRects(current => {
			const next = { ...current, [id]: rect };
			saveFloatRects(floatStorageKey, next);
			return next;
		});
	};
	const floatedIds = useMemo(
		() => new Set(Object.keys(floatRects).filter(id => panelTabs.tabs.some(t => t.id === id))),
		[floatRects, panelTabs.tabs],
	);
	// Prune rects for tabs that no longer exist (closed elsewhere).
	useEffect(() => {
		const stale = Object.keys(floatRects).filter(id => !panelTabs.tabs.some(t => t.id === id));
		if (stale.length === 0) return;
		setFloatRects(current => {
			const next = { ...current };
			for (const id of stale) delete next[id];
			saveFloatRects(floatStorageKey, next);
			return next;
		});
	}, [floatRects, panelTabs.tabs, floatStorageKey]);
	const floatTab = (id: string): void => {
		const w = Math.min(720, Math.max(360, Math.round(window.innerWidth * 0.55)));
		const h = Math.min(540, Math.max(300, Math.round(window.innerHeight * 0.65)));
		const cascade = floatedIds.size * 36;
		updateFloatRect(id, {
			x: 120 + (cascade % 240),
			y: 90 + (cascade % 160),
			w,
			h,
		});
	};
	const dockTab = (id: string): void => {
		setFloatRects(current => {
			const next = { ...current };
			delete next[id];
			saveFloatRects(floatStorageKey, next);
			return next;
		});
	};
	const bringFloatForward = (id: string): void => {
		setFloatRects(current => {
			const rect = current[id];
			if (!rect) return current;
			const next = { ...current };
			delete next[id];
			next[id] = rect;
			return next;
		});
	};
	const dockedTabs = panelTabs.tabs.filter(t => !floatedIds.has(t.id));
	const dockedActiveTab =
		dockedTabs.find(t => t.id === panelTabs.activeId) ?? dockedTabs[dockedTabs.length - 1] ?? null;
	// Publish the row footprint for the surfaces that budget beside this panel
	// (the session info dock). The width here is the user's setting, so the
	// reader gets the final answer in the same commit that opens the panel
	// instead of a rect measured mid-animation.
	useLayoutEffect(() => {
		// While the width grip is dragging, publishing occupancy per move
		// re-renders the whole chat view every frame (the footprint store
		// feeds ChatView's dock budgeting) — the drag visibly stutters.
		// The release publishes the settled width explicitly (onDragEnd).
		// The drag itself no longer changes `width` state per move (transient
		// DOM width, see onDragMove), so this gate is now belt-and-braces for
		// the maximized/open flips that can still land mid-gesture.
		if (widthDraggingRef.current) return;
		setPanelOccupancy({ open, maximized, width });
	}, [open, maximized, width]);
	useLayoutEffect(() => () => setPanelOccupancy({ open: false, maximized: false, width: 0 }), []);
	// Width drag runs on the normalised pointer-drag primitive (capture +
	// preventDefault + pointerId filtering) rather than window listeners: the
	// ad-hoc version had no capture, so the pointer left the 4px strip and the
	// gesture kept selecting whatever text it crossed.
	const resizeStartRef = useRef(0);
	const resizeWidthRef = useRef(0);
	/** True between grip threshold-crossing and release: gates the occupancy
	 *  publish above (see its comment). */
	const widthDraggingRef = useRef(false);
	/** Snap points for right-panel width (px), taken only when the drag ends
	 *  within SNAP_RADIUS. The old rule snapped EVERY release to the nearest
	 *  point, so no other width was reachable (260–300 all landed on 300). */
	const SNAP_POINTS = [300, 480, 800];
	const SNAP_RADIUS = 24;
	const snapWidth = (w: number): number => {
		// Points are further apart than the radius, so at most one can match.
		for (const sp of SNAP_POINTS) {
			if (Math.abs(sp - w) <= SNAP_RADIUS) return sp;
		}
		return w;
	};
	// Width budget: the panel stops growing while the CHAT column keeps
	// MIN_CHAT_WIDTH. Both edges used to compute it are fixed during the drag
	// (the panel's right edge and the chat column's left edge), so the cap is
	// stable — and a fixed 1200 let the panel squeeze the chat out entirely.
	const panelRef = useRef<HTMLElement | null>(null);
	const resizeHandleRef = useRef<HTMLDivElement | null>(null);
	// The grip pill escapes the panel's `overflow: clip` with `position: fixed`,
	// so it cannot read its own seam from layout — nothing may place a fixed
	// child at the midpoint of a gap the clip box hides. This effect measures
	// that midpoint and publishes it as `--gui-pane-resize-seam` for the band.
	//
	// Layout alone is not a trigger: a scene swap (session ↔ welcome) replaces
	// the card WITHOUT resizing the panel, and a maximized panel floats over the
	// card without either box changing. So every box the seam depends on is
	// observed — the panel, the card, the card's ancestors up to the scene stack
	// (the card's own box does not change when the stack, not the card, moves),
	// and the window — and a card that goes away hands the seam to the next one.
	// Mutations are batched to the next frame, a write compares before it sets,
	// and a seam that cannot be placed hides the band instead of leaving the
	// last value on screen.
	useLayoutEffect(() => {
		const panel = panelRef.current;
		if (!panel || !open || maximized) return;
		const set = (name: string, value: string): void => {
			if (panel.style.getPropertyValue(name) === value) return;
			panel.style.setProperty(name, value);
		};
		const write = (): void => {
			const cardRect = panelSeamAnchorRect(panel);
			const panelRect = panel.getBoundingClientRect();
			// A fixed box declares its own height: the band spans the panel, not
			// the viewport. Only the y coordinate needs the containing-block
			// correction — x is taken from the raw viewport seam because a
			// maximized panel can be the band's own containing block.
			const origin = containingBlockOrigin(panel);
			set("--gui-pane-resize-seam-y", `${(panelRect.top + panelRect.bottom) / 2 - origin.y}px`);
			set("--gui-pane-resize-h", `${panelRect.height}px`);
			const seam = panelSeamX(cardRect, panelRect, window.innerWidth);
			const handle = resizeHandleRef.current;
			if (seam === null) {
				handle?.setAttribute("data-seam", "hidden");
				return;
			}
			set("--gui-pane-resize-seam", `${seam}px`);
			handle?.removeAttribute("data-seam");
		};
		let frame = 0;
		const unobservers: Array<() => void> = [];
		const observed = new WeakSet<Element>();
		const surface = panel.closest<HTMLElement>(".gui-chat-surface");
		const observeNode = (el: Element): void => {
			if (observed.has(el)) return;
			observed.add(el);
			unobservers.push(observeResize(el, schedule));
		};
		const observeSeamBoxes = (): void => {
			observeNode(panel);
			if (!surface) return;
			observeNode(surface);
			surface
				.querySelectorAll<HTMLElement>(`${SCENE_CARD_SELECTOR}, ${SESSION_INFO_SEAT_SELECTOR}`)
				.forEach(observeNode);
		};
		const schedule = (): void => {
			if (frame) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				observeSeamBoxes();
				write();
			});
		};
		observeSeamBoxes();
		write();
		// A scene swap or session-info dock toggle keeps the surface and
		// mounts/classes the card, which changes which boxes own the seam.
		const mutations = new MutationObserver(schedule);
		if (surface) mutations.observe(surface, { childList: true, subtree: true, attributeFilter: ["class"] });
		const onTransitionEnd = (event: TransitionEvent): void => {
			if (event.propertyName === "width" || event.propertyName === "transform") schedule();
		};
		surface?.addEventListener("transitionend", onTransitionEnd);
		window.addEventListener("resize", schedule, { passive: true });
		return () => {
			if (frame) cancelAnimationFrame(frame);
			for (const off of unobservers) off();
			mutations.disconnect();
			surface?.removeEventListener("transitionend", onTransitionEnd);
			window.removeEventListener("resize", schedule);
		};
		// NOT [width]: width changes are exactly what the ResizeObserver on
		// the panel already reports — rebinding the observers on every drag
		// frame (the old dep) tore down and rebuilt three observers per move.
		// Maximized panels unmount `widthSeam`, so skip the surface observer
		// storm while maximized or closed.
	}, [open, maximized]);
	const maxWidthRef = useRef(MAX_PANEL_WIDTH);
	/**
	 * Room the panel may take, measured from the CHAT column, not from the panel.
	 *
	 * Measuring the panel's own right edge made the cap depend on the panel's
	 * current width: once a narrow window had squeezed the panel to a sliver, its
	 * right edge moved left by the same amount, the "budget" came back large, and
	 * the fold check saw plenty of room (measured: a 43px panel that never
	 * folded at 1040px). The chat column's left edge plus its own width are the
	 * fixed quantities, so the budget is derived from them instead.
	 */
	const measureCap = useCallback((): number | null => {
		const panel = panelRef.current;
		const surface = panel?.closest<HTMLElement>(".gui-chat-surface") ?? panel?.parentElement ?? null;
		const rowRect = panel?.parentElement?.getBoundingClientRect();
		// Inactive or hidden scenes (e.g. while switching to Settings, Tasks, or
		// Capabilities) report 0x0 rects. Return null so layout clamping ignores
		// unlaid-out scenes instead of shrinking or collapsing the panel.
		if (rowRect && (rowRect.width <= 0 || rowRect.height <= 0)) return null;
		// The column to protect is the session card OR the welcome card inside
		// this panel's own chat surface — never a hidden scene elsewhere in DOM.
		const column = (
			surface?.querySelector<HTMLElement>(".gui-chat-column, .gui-welcome-card") ??
			document.querySelector<HTMLElement>(".gui-chat-column, .gui-welcome-card")
		)?.getBoundingClientRect();
		if (!column || column.width <= 0 || column.height <= 0) return null;
		// The panel's parent row is the whole shell row, which INCLUDES the right
		// icon rail (44px). The panel may only reach the rail's left edge; using
		// the row's right edge added that rail to the budget and a 1040px window
		// then kept a 251px panel while the chat column sat at 348px.
		const rail = (
			surface?.querySelector<HTMLElement>(".gui-right-rail") ??
			document.querySelector<HTMLElement>(".gui-right-rail")
		)?.getBoundingClientRect();
		const rowRight = rail && rail.width > 0 ? rail.left : rowRect?.right;
		if (rowRight === undefined || rowRight <= 0) return null;
		// `panelRight` is the row's right edge: the panel may occupy everything
		// between the chat column's end and the shared row's end.
		return maxPanelWidth(rowRight, column.left);
	}, []);
	// Both endpoints ride refs. Reading a render-closure `width` on release
	// meant the snap used the value from the render that STARTED the drag, so
	// every drag snapped back to where it began (user: 拖拽会回弹).
	// Gesture shield (see .gui-drag-shield): armed on pointerdown — i.e. BEFORE
	// the 4px threshold — because the page is an OOPIF peer and a captured
	// pointer alone loses the moves that leave the handle, so the drag would
	// stall the moment it crossed onto the page.
	const [gestureShield, setGestureShield] = useState(false);
	useEffect(() => {
		const clearResizing = (): void => {
			document.body.classList.remove("gui-resizing");
		};
		window.addEventListener("blur", clearResizing);
		return () => {
			window.removeEventListener("blur", clearResizing);
			clearResizing();
		};
	}, []);
	const resizeDrag = usePointerDrag({
		onDragStart: () => {
			widthDraggingRef.current = true;
			resizeStartRef.current = width;
			resizeWidthRef.current = width;
			maxWidthRef.current = measureCap() ?? widthCap;
			// body.gui-resizing freezes text selection, disables width transitions,
			// and pauses full-tree ChatView ResizeObserver setStates for smooth live drag.
			document.body.classList.add("gui-resizing");
		},
		onDragMove: ctx => {
			const budget = maxWidthRef.current;
			const next = Math.min(budget, Math.max(MIN_PANEL_WIDTH, resizeStartRef.current + (ctx.startX - ctx.x)));
			resizeWidthRef.current = next;
			// Real-time live width update directly on the panel DOM node (zero
			// React setState during drag); ChatView's hot ResizeObservers are
			// muted while `body.gui-resizing` is set so every frame stays fast.
			const panel = panelRef.current;
			if (panel) panel.style.width = `${Math.max(PANEL_WIDTH_COLLAPSE_PX, next)}px`;
		},
		onDragEnd: () => {
			setGestureShield(false);
			widthDraggingRef.current = false;
			// Snap first, then re-clamp: a snap point must not push the chat
			// below its minimum on a narrow window.
			const settled = Math.min(maxWidthRef.current, snapWidth(resizeWidthRef.current));
			// Pin the DOM width explicitly: when the settled value equals the
			// pre-drag state value, React's style diff sees no change and
			// would leave the last transient drag width on screen.
			const panel = panelRef.current;
			if (panel) panel.style.width = `${Math.max(PANEL_WIDTH_COLLAPSE_PX, settled)}px`;
			setPreferredWidth(settled);
			writePanelWidth(settled);
			// Publish the settled footprint now (the occupancy effect was
			// gated during the drag; setPreferredWidth alone may bail out when
			// the settled value equals the last move value).
			setPanelOccupancy({ open, maximized: getPanelMaximized(), width: settled });
			// Commit layout while transitions are suppressed, then clear
			// `body.gui-resizing` synchronously so fold/expand animations never get stuck.
			void panel?.offsetWidth;
			document.body.classList.remove("gui-resizing");
		},
		onTap: () => setGestureShield(false),
	});
	// The handle stays live while MAXIMIZED too: it used to be nulled there, so
	// the edge looked (and was) inert — the panel is the widest it ever gets in
	// that state, which is exactly when a user grabs it (user: 拆分后宽度无法调节).
	// Grabbing it drops out of maximize and keeps dragging the docked width.
	const resizeHandleHandlers: PointerDragHandlers = {
		...resizeDrag,
		onPointerDown: e => {
			if (maximized) exitPanelMaximized(panelRef.current);
			setGestureShield(true);
			resizeDrag.onPointerDown(e);
		},
	};
	// Keyboard and double-click write through the same contract as the drag
	// release: clamp to the chat column's budget, then persist. The budget is
	// re-measured here because a key press can follow a layout change the
	// window-resize observer never saw (sidebar collapse, panel fold).
	const commitPanelWidth = (next: number): void => {
		// Same start condition as a pointer grab: a maximized panel has no width
		// style, so the write would be invisible. The exit flushes synchronously,
		// which also makes the budget below measure the docked box.
		if (maximized) exitPanelMaximized(panelRef.current);
		const cap = measureCap() ?? widthCap;
		maxWidthRef.current = cap;
		const settled = Math.round(Math.min(cap, Math.max(MIN_PANEL_WIDTH, next)));
		setPreferredWidth(settled);
		writePanelWidth(settled);
	};
	// 2% of the current width per press, 10% with Shift — the sidebar grip's
	// step (app.tsx nudgeSideWidth), so both width seams answer keys alike.
	const nudgePanelWidth = (direction: -1 | 1, coarse: boolean): void => {
		commitPanelWidth(width + direction * width * (coarse ? 0.1 : 0.02));
	};
	const onResizeHandleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
		if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
		event.preventDefault();
		// Left moves the seam left (the separator convention), and this panel's
		// seam is its left edge — so Left WIDENS it. The sidebar grip's sign is
		// the opposite because its seam is its right edge.
		nudgePanelWidth(event.key === "ArrowLeft" ? 1 : -1, event.shiftKey);
	};
	// The budget is enforced on EVERY layout, not only on a window resize: the
	// chat column's minimum is what the panel may not take, and the room it has
	// also changes when the sidebar folds or the panel is reopened from a wider
	// window with a persisted width. One measurement pass per trigger does
	// both jobs — clamp the committed width to the cap, and fold instead of
	// rendering a sliver when no usable room remains (a folded panel costs
	// the chat column nothing, which is the whole point of the chat-first
	// budget). This used to be two effects, two resize listeners and two
	// measureCap() rect reads per event for the same answer; the ResizeObserver
	// remains only on the parent row (its box is the fixed frame the budget
	// is measured against), never on the panel or column, whose widths are
	// exactly what a clamp changes — observing them would loop.
	const [roomTooNarrow, setRoomTooNarrow] = useState(false);
	useLayoutEffect(() => {
		let rafId = 0;
		const measure = (): void => {
			rafId = 0;
			const cap = measureCap();
			if (cap === null) return;
			maxWidthRef.current = cap;
			// Only re-render when the effective clamped width actually changes;
			// while preferredWidth fits comfortably inside cap, shrinking the
			// window must not re-render the entire right panel subtree at 60Hz.
			setWidthCap(prev => {
				const pref = preferredWidthRef.current;
				return Math.min(pref, prev) === Math.min(pref, cap) && prev >= pref && cap >= pref
					? prev
					: prev === cap
						? prev
						: cap;
			});
			const tooNarrow = !panelFits(cap);
			setRoomTooNarrow(prev => (prev === tooNarrow ? prev : tooNarrow));
		};
		const schedule = (): void => {
			// Skip redundant React state churn for a closed right panel during active drags or OS resizes.
			if (
				!open &&
				typeof document !== "undefined" &&
				(document.body?.classList.contains("gui-resizing") ||
					document.body?.classList.contains("gui-window-resizing"))
			) {
				return;
			}
			if (rafId) return;
			rafId = requestAnimationFrame(measure);
		};
		measure();
		const row = panelRef.current?.parentElement;
		const unobserveRow = row ? observeResize(row, schedule) : () => {};
		window.addEventListener("resize", schedule, { passive: true });
		return () => {
			if (rafId) cancelAnimationFrame(rafId);
			unobserveRow();
			window.removeEventListener("resize", schedule);
		};
	}, [measureCap, open]);
	useEffect(() => {
		if (!roomTooNarrow || !open) return;
		onCollapsePanel?.();
	}, [roomTooNarrow, open, onCollapsePanel]);
	// Maximized geometry: the panel takes the chat surface's box — the rounded
	// container the conversation occupies, same insets and radius — instead of
	// a viewport-relative overlay. The surface is not a box the panel can anchor
	// to (`.gui-scene-chat` is its nearest positioned ancestor), so its rect is
	// measured onto --pane-max-* and re-measured on every surface resize: a
	// window resize, sidebar toggle or rail drag keeps the panel flush instead
	// of leaving it off the container's insets.
	// Maximize geometry: measure the visible scene CARD (the session column, or
	// the welcome card), not .gui-chat-surface — the surface also contains this
	// panel, the rail and the collapsed panel's session-info dock, so the old
	// surface rect maximized the panel OVER the rail. The measured vars now
	// position ONLY the panel: there is no scrim to drive (user 2026-09-16 —
	// 最大化不要遮罩，正常缩放卡片尺寸即可). The owner of the measurement is
	// panel-maximize.ts; this effect re-runs it when the anchor resizes or the
	// panel folds. The session id is a dependency because the welcome↔session
	// swap replaces the anchor card WITHOUT resizing the surface — the old
	// observer would then watch a detached card and paint the previous scene's
	// box. Scene enter animations translate the card, so the final write waits
	// for animationend instead of capturing the mid-flight rect.
	useLayoutEffect(() => {
		const panel = panelRef.current;
		const column = panelMaximizeColumn(panel);
		if (!maximized || !open || !panel || !column) return;
		const measure = (): void => measurePanelMaximizedGeometry(panel);
		measure();
		// `panel-maximize.ts` owns the ResizeObserver for maximized geometry;
		// keep only the scene `animationend` re-sync here so a welcome↔session
		// enter animation settles cleanly onto the final card box.
		const scene = column.closest<HTMLElement>(".gui-scene");
		scene?.addEventListener("animationend", measure);
		return () => {
			scene?.removeEventListener("animationend", measure);
			clearPanelMaximizedGeometry(panel);
		};
	}, [maximized, open, snap?.sessionId]);
	// Collapsing the right panel without clicking Restore first must exit
	// maximize immediately so the closed pane never retains fixed maximized
	// geometry (which leaves the floating capsule dangling and shifts the
	// expand/collapse animation anchor on re-open).
	useLayoutEffect(() => {
		if (open || !maximized) return;
		collapseMaximizedPanel(panelRef.current);
	}, [open, maximized]);
	// Reveal glow (dsh parity): re-activating the tab that is ALREADY on screen
	// (rail click, shortcut) flashes the pane edge once so the click visibly
	// lands somewhere. Detected as the active tab's touchedAt advancing while
	// its id stays put; a switch to a background tab changes id and never
	// glows, because that change is already visible. Maximized/sheet panels
	// are excluded — the glow is a docked-pane affordance.
	const [revealFlash, setRevealFlash] = useState(false);
	const prevActiveRef = useRef<{ id: string | null; touchedAt: number }>({ id: null, touchedAt: 0 });
	const activePanelTabForGlow = dockedActiveTab;
	useEffect(() => {
		const prev = prevActiveRef.current;
		const current = {
			id: activePanelTabForGlow?.id ?? null,
			touchedAt: activePanelTabForGlow?.touchedAt ?? 0,
		};
		prevActiveRef.current = current;
		if (!current.id || prev.id !== current.id || prev.touchedAt === 0 || prev.touchedAt === current.touchedAt) return;
		if (!open || maximized) return;
		setRevealFlash(true);
		const timer = window.setTimeout(() => setRevealFlash(false), 650);
		return () => window.clearTimeout(timer);
	}, [activePanelTabForGlow, open, maximized]);
	const layout = useShellLayout();
	// A compact or medium window cannot keep a docked bot column beside the
	// chat. The same pane becomes a SessionsSheet-style card over the transcript,
	// opened from the right rail.
	const asSheet = layout !== "wide" && bot !== undefined;
	const sheetOpen = asSheet && open;
	const canPortalHead = open && !asSheet && !panelTabs.split;
	const [headSlotEl, setHeadSlotEl] = useState<HTMLElement | null>(() =>
		canPortalHead && typeof document !== "undefined" ? document.getElementById("gui-right-panel-head-slot") : null,
	);
	useLayoutEffect(() => {
		if (!canPortalHead) {
			setHeadSlotEl(null);
			return;
		}
		const sync = (): void => {
			const el = document.getElementById("gui-right-panel-head-slot");
			setHeadSlotEl(prev => (prev === el ? prev : el));
		};
		sync();
		window.addEventListener("musepi-right-head-slot", sync);
		return () => window.removeEventListener("musepi-right-head-slot", sync);
	}, [canPortalHead]);
	const panelClass = sheetOpen
		? `ss-card bm-sheet gui-bot-manage-sheet${className ? ` ${className}` : ""}`
		: `gui-pane-right gui-pane-right--inner${open && !asSheet ? "" : " gui-pane-right--inner--closed"}${maximized && open && !asSheet ? " gui-pane-right--maximized" : ""}${revealFlash ? " gui-pane-right--reveal" : ""}${className ? ` ${className}` : ""}`;
	useLayoutEffect(() => {
		const root = document.documentElement;
		const docked = open && !asSheet;
		root.dataset.rightPanelDocked = docked ? "true" : "false";
		const panel = panelRef.current;
		const publish = (): void => {
			if (!docked) {
				root.style.setProperty("--gui-right-dock-w", "44px");
				return;
			}
			// Keep the docked width steady while maximized so the shell header,
			// rail, and split pane headers never jump mid-morph.
			if (maximized) return;
			const measured = panel?.offsetWidth || 0;
			const panelWidth = measured > 0 ? measured : Math.max(PANEL_WIDTH_COLLAPSE_PX, width);
			root.style.setProperty("--gui-right-dock-w", `${panelWidth + 44}px`);
		};
		publish();
		if (!docked || maximized || !panel) return;
		return observeResize(panel, publish, { box: "border-box" });
	}, [open, asSheet, maximized, width]);
	// The width seam only exists while the panel is DOCKED. Maximized, the
	// panel floats over the very card the seam is shared with, so the card's
	// right edge sits under the panel and the "seam" is a line inside it —
	// nothing to grab and nothing to show. Not rendering the band (rather than
	// positioning it away) also keeps it out of the keyboard tab order. A grab
	// still leaves maximize: `.gui-pane-resize-x` stays mounted for one frame
	// on the way out, and the pointerdown handler exits first.
	const widthSeam = (
		<div
			ref={resizeHandleRef}
			className="gui-pane-resize-x"
			role="separator"
			aria-orientation="vertical"
			aria-label={t("settings.resizeRightPanel")}
			tabIndex={0}
			{...(resizeHandleHandlers ?? {})}
			onKeyDown={onResizeHandleKeyDown}
			onDoubleClick={() => commitPanelWidth(DEFAULT_PANEL_WIDTH)}
		>
			<SplitterGrip />
		</div>
	);
	// Header chrome title (nav unification): the rail owns navigation;
	// the strip labels the active view. `view` is derived from the active
	// PANEL TAB (tab-primary, docs §3.3.2) — the body switch and the strip
	// read one source, so they cannot disagree.
	const activePanelTab = panelTabs.tabs.find(t => t.id === panelTabs.activeId) ?? null;
	const view = activePanelTab?.surface ?? null;

	const activateTab = useCallback(
		(id: string): void => {
			const tab = panelTabs.tabs.find(candidate => candidate.id === id);
			const managedId = tab ? browserTarget(tab) : null;
			if (managedId) selectBrowserTab(managedId);
			panelTabs.activate(id);
		},
		[panelTabs],
	);

	const closeTabsFromPanel = useCallback(
		(ids: readonly string[]): void => {
			if (ids.length === 0) return;
			const closing = new Set(ids);
			const closesHostActive = panelTabs.tabs.some(
				tab => closing.has(tab.id) && browserTarget(tab) === browserHost.activeId,
			);
			if (closesHostActive) panelCloseHostSyncRef.current = true;
			const next = closePanelTabs(panelTabs, ids);
			panelTabs.closeMany(ids);
			for (const tab of panelTabs.tabs) {
				if (!closing.has(tab.id)) continue;
				const managedId = browserTarget(tab);
				if (managedId) closeBrowserTab(managedId);
				if (tab.surface.startsWith("mcp-app:")) {
					const appKey = tab.surface.slice("mcp-app:".length);
					if (rpc && snap?.sessionId) {
						void rpc.request("mcp.apps.clearModelContext", { sessionId: snap.sessionId, appKey }).catch(() => {
							// Best-effort cleanup when closing an MCP App tab.
						});
					}
					if (typeof window !== "undefined") {
						window.dispatchEvent(new CustomEvent("musepi-mcp-app-closed", { detail: { appKey } }));
					}
				}
			}
			const nextActive = next.tabs.find(tab => tab.id === next.activeId);
			const nextManagedId = nextActive ? browserTarget(nextActive) : null;
			if (nextManagedId) selectBrowserTab(nextManagedId);
			// The last tab closing folds the panel: the rail stays as the way back
			// in, while an open-but-empty panel would hold a full column of blank
			// chrome beside the chat for no surface at all.
			if (next.tabs.length === 0) onCollapsePanel?.();
		},
		[browserHost.activeId, panelTabs, onCollapsePanel],
	);

	// Close a tab whose file has unsaved in-app edits only after the user
	// confirms — discarding is destructive and silent. Declining keeps it.
	const closeTabWithGuard = useCallback(
		async (id: string): Promise<void> => {
			const tab = panelTabs.tabs.find(t => t.id === id);
			if (
				tab?.dirty &&
				!(await confirm(t("settings.discardUnsavedChanges"), t("settings.closeAnyway"), { destructive: true }))
			)
				return;
			if (tab?.surface === "files" && tab.target) discardFilePreviewBuffer(cwd, tab.target);
			closeTabsFromPanel([id]);
		},
		[closeTabsFromPanel, panelTabs, confirm, cwd],
	);

	// Mirror the inline editor's dirty state onto the file tab: the dot
	// comes from `dirty` on PanelTab, and `setDirty` finds the tab by the
	// path the FilePane registered (target is relative to cwd).
	const onFileDirty = useCallback(
		(path: string, dirty: boolean): void => {
			const id = panelTabId({ surface: "files", target: path });
			panelTabs.setDirty(id, dirty);
		},
		[panelTabs],
	);

	// Double-clicking an italic preview tab performs a non-preview reopen.
	// The upsert rule pins it without changing identity, order, or column.
	const pinTab = useCallback(
		(id: string): void => {
			const tab = panelTabs.tabs.find(t => t.id === id);
			if (!tab?.preview) return;
			panelTabs.open(
				{
					surface: tab.surface,
					target: tab.target,
					label: tab.label,
					dedupeKey: tab.dedupeKey,
					readOnly: tab.readOnly,
					preview: false,
				},
				{ column: tab.column },
			);
		},
		[panelTabs],
	);

	const duplicateTab = useCallback(
		(id: string): void => {
			const sourceIndex = panelTabs.tabs.findIndex(candidate => candidate.id === id);
			const tab = panelTabs.tabs[sourceIndex];
			const managedId = tab ? browserTarget(tab) : null;
			if (tab && managedId) {
				const source = browserTabs.find(candidate => candidate.id === managedId);
				if (!source) return;
				const rightNeighbour = panelTabs.tabs[sourceIndex + 1];
				const duplicateId = openBrowserPanel({ column: tab.column, forceNew: true, url: source.url });
				if (rightNeighbour?.column === tab.column) panelTabs.reorder(`browser::${duplicateId}`, rightNeighbour.id);
				return;
			}
			panelTabs.duplicate(id);
		},
		[openBrowserPanel, panelTabs],
	);

	/** Close a batch (close others / close all): confirm once for every dirty
	 *  tab, then close only the ones the user accepted. Tab strips do not
	 *  name individual files, so each dirty tab gets its own confirm. */
	const closeManyWithGuard = useCallback(
		async (ids: readonly string[]): Promise<void> => {
			const keep = new Set<string>();
			for (const id of ids) {
				const tab = panelTabs.tabs.find(t => t.id === id);
				if (
					tab?.dirty &&
					!(await confirm(t("settings.discardUnsavedChanges"), t("settings.closeAnyway"), { destructive: true }))
				) {
					keep.add(id);
				}
			}
			const closing = ids.filter(id => !keep.has(id));
			for (const id of closing) {
				const tab = panelTabs.tabs.find(t => t.id === id);
				if (tab?.surface === "files" && tab.target) discardFilePreviewBuffer(cwd, tab.target);
			}
			closeTabsFromPanel(closing);
		},
		[closeTabsFromPanel, panelTabs, confirm, cwd],
	);

	const fileWorkspace: FileWorkspaceHost = {
		buffers: filePreviewBuffers,
		openRequest,
		openFile: (path, name, options) =>
			panelTabs.open(
				{
					surface: FILE_WORKSPACE_SURFACE,
					target: path,
					label: name,
					preview: !options.pin && !options.newTab,
				},
				{ forceNew: options.newTab === true },
			),
		setDirty: onFileDirty,
		closeTab: id => void closeTabWithGuard(id),
		onNewSession,
		canNavigateBack: editorHistoryAvailability.back,
		canNavigateForward: editorHistoryAvailability.forward,
		navigateHistory: navigateEditorHistory,
		onEditorNavigate,
		onEditorPositionChange,
	};
	const fileWorkspaceComponent = selectPanelTabComponent(extTabs, FILE_WORKSPACE_SURFACE);
	const browserComponent = selectPanelTabComponent(extTabs, "browser");
	const notesComponent = selectPanelTabComponent(extTabs, "notes");
	const artifactsComponent = selectPanelTabComponent(extTabs, "artifacts");
	const gitComponent = selectPanelTabComponent(extTabs, "git");
	const jobsComponent = selectPanelTabComponent(extTabs, "jobs");
	const reviewComponent = selectPanelTabComponent(extTabs, "review");
	const trajectoryComponent = selectPanelTabComponent(extTabs, "trajectory");
	const panelLane: "bot" | "workbench" = bot !== undefined || room !== undefined ? "bot" : "workbench";
	const primarySurfaces = SURFACES.filter(
		surface =>
			surface.group === "primary" &&
			surface.availability === "always" &&
			!surfaceLaneHidden(surface, panelLane) &&
			(surface.id !== FILE_WORKSPACE_SURFACE || fileWorkspaceComponent !== undefined) &&
			(surface.id !== "notes" || notesComponent !== undefined) &&
			(surface.id !== "artifacts" || artifactsComponent !== undefined) &&
			(surface.id !== "git" || gitComponent !== undefined) &&
			(surface.id !== "review" || reviewComponent !== undefined) &&
			(surface.id !== "trajectory" || trajectoryComponent !== undefined),
	);
	const launchableExtTabs = useMemo(() => selectLaunchablePanelTabs(extTabs), [extTabs]);
	const promotedExtTabs = useMemo(
		() => launchableExtTabs.filter(item => item.slot === "panel.tab.side-question"),
		[launchableExtTabs],
	);
	const pluginExtTabs = useMemo(
		() => launchableExtTabs.filter(item => item.slot !== "panel.tab.side-question"),
		[launchableExtTabs],
	);
	const [liveMcpApps, setLiveMcpApps] = useState<readonly AuxPaneMcpApp[]>([]);
	useEffect(() => {
		if (!open || !rpc) return;
		let cancelled = false;
		const refresh = (): void => {
			void rpc
				.request<{ apps?: readonly McpAppListEntry[] }>("mcp.apps.list", {
					...(snap?.sessionId ? { sessionId: snap.sessionId } : {}),
					...(cwd ? { cwd } : {}),
				})
				.then(res => {
					if (cancelled) return;
					const apps = Array.isArray(res?.apps) ? res.apps : [];
					setLiveMcpApps(selectAuxPaneMcpApps(apps));
				})
				.catch(() => {
					if (!cancelled) setLiveMcpApps([]);
				});
		};
		refresh();
		if (typeof window === "undefined") {
			return () => {
				cancelled = true;
			};
		}
		window.addEventListener("focus", refresh);
		window.addEventListener("musepi-mcp-servers-changed", refresh);
		return () => {
			cancelled = true;
			window.removeEventListener("focus", refresh);
			window.removeEventListener("musepi-mcp-servers-changed", refresh);
		};
	}, [open, rpc, snap?.sessionId, cwd]);
	// Session-scoped surfaces (context / trajectory / agents) stay listed while
	// the welcome scene owns the panel — an entry that names what is there beats
	// a silently shorter list — but they are not launchable without a session.
	const sessionMissing = !snap?.sessionId;
	const surfaceLaunchable = (surface: (typeof SURFACES)[number]): boolean =>
		!surfaceRequiresSession(surface) || !sessionMissing;

	// ── Split columns (dsh 0.2.0 two-column parity) ────────────────────
	// One DndContext spans both column strips so a tab drags across
	// columns; the drag-end routes same-column pairs to reorder and
	// cross-column pairs (or column drop zones) to moveToColumn.
	// Desktop drags arm on mousedown; touch keeps the long-press gate so a
	// swipe still scrolls the strip. This drops the pointer activator's
	// isPrimary/button preconditions on Electron.
	const splitSensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
		useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
	);
	const tabsCol = (col: PanelColumn): PanelTab[] =>
		tabsInColumn(panelTabs.tabs, col).filter(t => !floatedIds.has(t.id));
	// Column 0's share of the split track. The divider drags it and it is
	// persisted with the rest of the panel layout, so a session reopens with
	// the columns where the user left them.
	const splitRatio = panelSplitRatio(panelTabs);
	const tabForColumn = (col: PanelColumn): PanelTab | null => {
		const colTabs = tabsCol(col);
		const active = panelTabs.columnActive[col];
		return colTabs.find(t => t.id === active) ?? colTabs[colTabs.length - 1] ?? null;
	};
	const onSplitDragEnd = (e: DragEndEvent): void => {
		const active = String(e.active.id);
		const over = e.over ? String(e.over.id) : null;
		if (!over || active === over) return;
		if (over === "panel-col-0" || over === "panel-col-1") {
			panelTabs.moveToColumn(active, over === "panel-col-0" ? 0 : 1);
			return;
		}
		const overTab = panelTabs.tabs.find(tb => tb.id === over);
		const activeTab = panelTabs.tabs.find(tb => tb.id === active);
		if (!overTab || !activeTab) return;
		if (overTab.column === activeTab.column) {
			panelTabs.reorder(active, over);
			return;
		}
		// Cross-column chip drop: move first, then reorder inside the now-shared
		// column so the tab lands where the pointer released instead of at the
		// column's end. Both updaters are functional, so they compose in order.
		panelTabs.moveToColumn(active, overTab.column);
		panelTabs.reorder(active, over);
	};

	// Drop resolution (lib/panel-tab-dnd.ts): containment picks the target, a
	// same-column zone falls back to that column's nearest chip (releasing
	// between chips reorders), and just-off-strip drops still land on the
	// nearest chip. Keeps one stable verdict per pointer position, so the
	// strips no longer animate every frame while a chip hovers a boundary.
	const panelDropCollision: CollisionDetection = useCallback(
		args => {
			// PointerSensor normally supplies coordinates; the first collision
			// pass and keyboard activation do not. A null pointer used to return
			// no collisions at all, so the drop ended with `over: null` and the
			// tab snapped back. Fall back to the dragged chip's centre.
			const pointer = panelDropPointer(args.pointerCoordinates, args.collisionRect);
			const rects = new Map<string, ClientRect>();
			for (const container of args.droppableContainers) {
				const rect = args.droppableRects.get(container.id);
				if (rect) rects.set(String(container.id), rect);
			}
			const tabs = panelTabs.tabs.map(tab => ({ id: tab.id, column: tab.column }));
			const zones: PanelDropZone[] = panelTabs.split
				? [
						{ id: "panel-col-0", column: 0 },
						{ id: "panel-col-1", column: 1 },
					]
				: [{ id: "panel-split-zone", column: 0, kind: "split" }];
			const hit = resolvePanelDrop({
				activeId: String(args.active.id),
				pointer,
				rects,
				tabs,
				zones,
			});
			return hit ? [{ id: hit.id }] : [];
		},
		[panelTabs.tabs, panelTabs.split],
	);

	// 「+」surface picker (dsh strip add-control parity): every primary
	// surface is launchable from the strip itself, into the clicked column.
	const [addMenu, setAddMenu] = useState<{ column: PanelColumn; x: number; y: number } | null>(null);

	const openBlankPanelTab = (column: PanelColumn): void => {
		const label = t("transcript.panelBlankTabTitle");
		if (!panelTabs.tabs.some(tab => tab.surface === BLANK_PANEL_SURFACE)) {
			panelTabs.open({ surface: BLANK_PANEL_SURFACE, label }, { column });
			return;
		}
		let index = 2;
		while (panelTabs.tabs.some(tab => tab.id === `${BLANK_PANEL_SURFACE}::blank-${index}`)) index += 1;
		panelTabs.open({ surface: BLANK_PANEL_SURFACE, dedupeKey: `blank-${index}`, label }, { column });
	};

	const renderEmptyState = (column?: PanelColumn): ReactNode => (
		<PanelTabsEmptyState
			heading={t("general.startHere")}
			items={[
				...primarySurfaces.map(s => {
					const launchable = surfaceLaunchable(s);
					return {
						id: s.id,
						label: t(s.label as TranslationKey),
						icon: <Icon name={s.icon as IconName} className="h-4 w-4" />,
						disabled: !launchable,
						hint: launchable ? undefined : t("general.sessionRequired"),
						onSelect: () => {
							if (s.id === "browser") {
								if (column !== undefined) openBrowserPanel({ column, forceNew: true });
								else openBrowserPanel();
								return;
							}
							if (column !== undefined) {
								panelTabs.open({ surface: s.id, label: t(s.label as TranslationKey) }, { column });
							} else {
								onViewChange(s.id);
							}
						},
					};
				}),
				...promotedExtTabs.map(item => {
					const Glyph = extTabGlyph(item.slot);
					const surfaceId = `ext:${item.slot}`;
					const label = item.label ?? item.slot;
					return {
						id: surfaceId,
						label,
						icon: Glyph ? (
							<Glyph className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
						) : (
							<Icon name="plug" className="h-4 w-4" />
						),
						onSelect: () =>
							column !== undefined
								? panelTabs.open({ surface: surfaceId, label }, { column })
								: onViewChange(surfaceId),
					};
				}),
				...pluginExtTabs.map(item => {
					const Glyph = extTabGlyph(item.slot);
					const surfaceId = `ext:${item.slot}`;
					const label = item.label ?? item.slot;
					return {
						id: surfaceId,
						label,
						hint: "插件",
						icon: Glyph ? (
							<Glyph className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
						) : (
							<Icon name="plug" className="h-4 w-4" />
						),
						onSelect: () =>
							column !== undefined
								? panelTabs.open({ surface: surfaceId, label }, { column })
								: onViewChange(surfaceId),
					};
				}),
				...liveMcpApps.map(app => ({
					id: `mcp-app:${app.appKey}`,
					label: app.label,
					hint: app.serverName,
					icon: <Icon name="plug" className="h-4 w-4" />,
					onSelect: () =>
						column !== undefined
							? panelTabs.open({ surface: `mcp-app:${app.appKey}`, label: app.label }, { column })
							: onViewChange(`mcp-app:${app.appKey}`),
				})),
			]}
		/>
	);

	// Single-column drag-to-split (dsh dock-zone parity, user 2026-09-29):
	//  dragging a tab onto the body's right half splits the panel and seats
	//  the tab in column 1 — no pre-clicked split toggle needed. Same
	//  containment collision as the split strips: stable verdict, no flicker.
	const [stripDragId, setStripDragId] = useState<string | null>(null);
	const onStripDragEnd = (e: DragEndEvent): void => {
		const active = String(e.active.id);
		const over = e.over ? String(e.over.id) : null;
		setStripDragId(null);
		if (over === "panel-split-zone") {
			panelTabs.setSplit(true);
			panelTabs.moveToColumn(active, 1);
			return;
		}
		if (!over || active === over) return;
		panelTabs.reorder(active, over);
	};

	/** A body this build cannot render — an unknown surface id or one whose
	 *  provider is not installed. Says so instead of borrowing another
	 *  surface's content (the tab's own label would otherwise lie). */
	const surfaceUnavailable = (): ReactNode => (
		<div className="gui-pane-tab-empty">
			<span className="gui-pane-tab-empty-icon">
				<Icon name="layout-column" />
			</span>
			<p className="gui-pane-tab-empty-title">{t("tools.bundlePluginDisabled")}</p>
		</div>
	);

	/** Panel body for ONE column's displayed tab. Both split columns and
	 *  the single-column layout render through here, so a surface looks
	 *  identical in either shape. The browser singleton renders only in
	 *  the globally-focused column (the page host projects onto one slot). */
	const renderPanelBody = (bodyView: string | null, bodyTab: PanelTab | null): ReactNode =>
		bodyView === BLANK_PANEL_SURFACE ? (
			<div
				key={bodyTab?.id ?? BLANK_PANEL_SURFACE}
				className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
				data-blank-panel-tab={bodyTab?.id ?? BLANK_PANEL_SURFACE}
			>
				{renderEmptyState(bodyTab?.column)}
			</div>
		) : bodyView === "browser" ? (
			bodyTab !== null && bodyTab.id !== panelTabs.activeId ? (
				<button
					type="button"
					className="gui-pane-tab-empty gui-pane-tab-empty--clickable"
					onClick={() => activateTab(bodyTab.id)}
				>
					<span className="gui-pane-tab-empty-icon">
						<Icon name="window" />
					</span>
					<p className="gui-pane-tab-empty-title">{t("settings.browserShownOtherColumn")}</p>
					<p className="gui-pane-tab-empty-hint">{t("settings.clickFocusBrowserTab")}</p>
				</button>
			) : /* Browser pane renders OUTSIDE the feather-scroll container:
			 * the page is a DOM <webview> owned by the always-mounted
			 * ManagedBrowserHost, which mirrors THIS pane's slot rect
			 * (fixed overlay). The slot must sit in a plain flex column —
			 * a padded/scrollable wrapper breaks the height chain the
			 * ResizeObserver measures. See docs/review/0.5.0-sidepanel-
			 * browser-rendering.md §1.2 (A1: the old "native WebContentsView
			 * projection" motive is gone; the host stays for the maximized
			 * layering and blank start-page glass stacking). */
			browserComponent ? (
				<SlotComponentMount
					item={browserComponent}
					rpc={rpc}
					sessionId={snap?.sessionId}
					cwd={cwd}
					panelTab={bodyTab ?? undefined}
					browser={{ open, openRequest: browserOpenRequest, onTakeover: onBrowserTakeover }}
				/>
			) : (
				/* The browser surface is the bundled `browser-ui` plugin's
				 * `panel.tab.browser` component. A build that cannot render it
				 * says so — it no longer falls back to a second, weaker embedded
				 * browser of its own (see the removed LegacyBrowserPane): two
				 * browser panes meant two implementations to keep correct, and
				 * the fallback also drove the shared headless Chromium just to
				 * show its tab strip. */
				surfaceUnavailable()
			)
		) : bodyView === "git" || bodyView === "diff" || bodyView === "pr" ? (
			gitComponent ? (
				<SlotComponentMount
					item={gitComponent}
					rpc={rpc}
					sessionId={snap?.sessionId}
					cwd={cwd}
					panelTab={bodyTab ?? undefined}
				/>
			) : (
				<div className="gui-pane-tab-empty">
					<span className="gui-pane-tab-empty-icon">
						<Icon name="git-branch" />
					</span>
					<p className="gui-pane-tab-empty-title">{t("tools.bundlePluginDisabled")}</p>
				</div>
			)
		) : bodyView === "review" ? (
			reviewComponent ? (
				<SlotComponentMount
					item={reviewComponent}
					rpc={rpc}
					sessionId={snap?.sessionId}
					cwd={cwd}
					panelTab={bodyTab ?? undefined}
					review={{
						entries: snap?.entries ?? [],
						reviewRequest,
						onOpenFile: path =>
							panelTabs.open({
								surface: FILE_WORKSPACE_SURFACE,
								target: path,
								label: path.split(/[\\/]/).pop() || path,
								preview: true,
							}),
					}}
				/>
			) : (
				<div className="gui-pane-tab-empty">
					<span className="gui-pane-tab-empty-icon">
						<Icon name="history" />
					</span>
					<p className="gui-pane-tab-empty-title">{t("tools.bundlePluginDisabled")}</p>
				</div>
			)
		) : bodyView === "files" ? (
			/* FilePane is a full-height flex column whose file list owns the
			 * scroll. Wrapping it in the feather-scroll (padding + overflow-y)
			 * made the 100%-height child overflow that padded box, so the tab
			 * painted a second scrollbar beside the list's own. The wrapper
			 * keeps the shared gutter but never scrolls. */
			<div className="flex min-h-0 flex-1 flex-col px-2.5 pb-3 pt-1.5">
				{!cwd ? (
					/* A workspace is the files surface's whole precondition. Without
					 * one there is no tree to show, and falling through to another
					 * surface's body would paint the wrong content under this tab. */
					<div className="gui-pane-tab-empty">
						<span className="gui-pane-tab-empty-icon">
							<Icon name="folder" />
						</span>
						<p className="gui-pane-tab-empty-title">{t("settings.noWorkspace")}</p>
					</div>
				) : fileWorkspaceComponent ? (
					<SlotComponentMount
						item={fileWorkspaceComponent}
						rpc={rpc}
						sessionId={snap?.sessionId}
						cwd={cwd}
						panelTab={bodyTab ?? undefined}
						fileWorkspace={fileWorkspace}
					/>
				) : (
					<div className="gui-pane-tab-empty">
						<span className="gui-pane-tab-empty-icon">
							<Icon name="folder" />
						</span>
						<p className="gui-pane-tab-empty-title">{t("tools.bundlePluginDisabled")}</p>
					</div>
				)}
			</div>
		) : bodyView === "jobs" ? (
			/* Background jobs (composer chip target): JobPane owns its own
			 * polling and output tail; this wrapper only supplies the scroll
			 * box the panel body expects. */
			snap?.sessionId && rpc ? (
				jobsComponent ? (
					<div className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
						<SlotComponentMount
							item={jobsComponent}
							rpc={rpc}
							sessionId={snap.sessionId}
							cwd={cwd}
							panelTab={bodyTab ?? undefined}
							jobs={{ visible: open }}
						/>
					</div>
				) : (
					<div className="gui-pane-tab-empty">
						<span className="gui-pane-tab-empty-icon">
							<Icon name="task" />
						</span>
						<p className="gui-pane-tab-empty-title">{t("tools.bundlePluginDisabled")}</p>
					</div>
				)
			) : (
				<div className="gui-pane-tab-empty">
					<span className="gui-pane-tab-empty-icon">
						<Icon name="task" />
					</span>
					<p className="gui-pane-tab-empty-title">{t("general.sessionRequired")}</p>
				</div>
			)
		) : bodyView === "trajectory" ? (
			/* Trajectory renders OUTSIDE the feather-scroll (browser/git
			 * parity): its root is a flex-1 column with its own scroll list —
			 * a scroll-wrapper + percentage-height chain lets that nested
			 * list inflate to content height and escape the chat card. */
			trajectoryComponent ? (
				<SlotComponentMount
					item={trajectoryComponent}
					rpc={rpc}
					sessionId={snap?.sessionId}
					cwd={cwd}
					panelTab={bodyTab ?? undefined}
					trajectory={{
						entries: snap?.entries ?? [],
						fullEntries: overviewEntries ?? null,
						pathEntries: pathEntries ?? null,
						fullLoading: overviewLoading,
						fullError: overviewError,
						onLoadOlderHistory,
						modelId: snap?.state?.model?.id,
						roundDurations: snap?.roundDurations,
						onJumpToEntry,
						leafId,
						activePathIds,
						onBranchTo,
						onSwitchTo,
						onForkAt,
					}}
				/>
			) : (
				<div className="gui-pane-tab-empty">
					<span className="gui-pane-tab-empty-icon">
						<Icon name="list-unordered" />
					</span>
					<p className="gui-pane-tab-empty-title">{t("tools.bundlePluginDisabled")}</p>
				</div>
			)
		) : bodyView === "agent" ? (
			/* Subagent session tab: the drawer's live transcript + chat promoted
			 * to a first-class panel tab. Resolved by tab identity (the agent
			 * id), so a roster row and a sub-session row focus ONE tab. The body
			 * is a plain flex column — Transcript owns its scroll. A tab can
			 * outlive its agent (session ended / daemon restarted), so the miss
			 * path is a real state: point at the child session instead. */
			(() => {
				const agentKey = bodyTab?.dedupeKey ?? null;
				const tabTarget = bodyTab?.target ?? null;
				// A live-progress row opens the tab without a child session id, so
				// the address falls back to the agent id; the roster path supplies
				// the real child session id.
				const childSessionId = tabTarget !== null && tabTarget !== agentKey ? tabTarget : null;
				// The roster is the source of truth; a tab can still outlive its
				// row (daemon restarted, row not scanned yet), and the tab itself
				// carries everything the transcript reader needs — agent id,
				// label and child session id — so a missing row is a degraded
				// header, not an empty tab.
				const tabAgent =
					agentKey === null
						? null
						: (rosterAgents.find(agent => agent.id === agentKey) ??
							(bodyTab
								? {
										id: agentKey,
										displayName: bodyTab.label,
										kind: "sub" as const,
										parentId: snap?.sessionId ?? undefined,
										status: "idle" as const,
										hasSessionFile: true,
										createdAt: 0,
										lastActivity: 0,
										...(childSessionId ? { sessionId: childSessionId } : undefined),
									}
								: null));
				if (tabAgent !== null) {
					return (
						<div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
							<SubagentSessionView
								agent={tabAgent}
								progress={snap?.progress.get(tabAgent.id)?.progress ?? null}
								rpc={rpc}
								host={agentHost}
								sessionId={childSessionId ?? tabAgent.sessionId ?? null}
								parentSessionId={snap?.sessionId ?? null}
								onOpenSession={onOpenSession}
								pollEnabled={open}
							/>
						</div>
					);
				}
				return (
					<div className="gui-pane-tab-empty">
						<span className="gui-pane-tab-empty-icon">
							<Icon name="ai-agent" />
						</span>
						<p className="gui-pane-tab-empty-title">{t("agents.subagentUnavailable")}</p>
						<p className="gui-pane-tab-empty-hint">{t("agents.subagentUnavailableHint")}</p>
						{tabTarget !== null && onOpenSession ? (
							<button type="button" className="gui-btn" onClick={() => onOpenSession(tabTarget)}>
								{t("general.openSubagentSession")}
							</button>
						) : null}
					</div>
				);
			})()
		) : bodyView === "session" ? (
			<SideSessionView
				renderComposer={renderComposer}
				sessionId={bodyTab?.target ?? null}
				label={bodyTab?.label ?? t("general.sideSession")}
				readOnly={bodyTab?.readOnly === true}
				rpc={rpc}
				activeSessionId={snap?.sessionId ?? null}
				onOpenSession={onOpenSession}
			/>
		) : bodyView === AGENT_INFO_SURFACE ? (
			// A room's island opens the ROOM, not an agent: there is no single
			// identity to describe, and what a person wants here are the room's own
			// facts — its members, its notice, who answers, its shared list.
			// `room !== undefined` is the LANE test, not a data test: the chat passes
			// `undefined` for a workbench session and a value (possibly null while
			// the list is loading) for a room. Reading `room ? … : …` instead made a
			// room whose list had not arrived fall through to the AGENT pane, which
			// would describe a single identity that a shared timeline does not have.
			room !== undefined ? (
				room ? (
					roomView === "settings" ? (
						<RoomSettingsPane
							rpc={rpc}
							room={room}
							embedded
							onClose={() => setRoomView("detail")}
							onOpenBot={onOpenBotChat}
							onSaved={next => {
								// The chat's own room state is the source here; a pane write is
								// already persisted, so the next group.list poll agrees.
								onRoomSaved?.(next);
							}}
						/>
					) : (
						<GroupDetailPanel
							room={room}
							viewerBotId={selfBotId}
							onClose={() => onViewChange?.(null)}
							onOpenSettings={() => setRoomView("settings")}
							onOpenBot={onOpenBotChat}
						/>
					)
				) : (
					<div className="gui-pane-tab-empty">
						<span className="gui-pane-tab-empty-icon">
							<Icon name="notification-3" />
						</span>
						<span>{t("agents.groupsSettingsUnavailable")}</span>
					</div>
				)
			) : bot !== undefined ? (
				// A bot chat has one identity to describe, but it is not the
				// coding-session inspector: model, preset and face live on the
				// bot, and the person looks for those here. `bot !== undefined`
				// is the LANE test (same as `room` above); a null value is the
				// identity still loading or a bot that has been deleted.
				bot && renderBotManagePane ? (
					<AgentInfoScrollFrame>
						{renderBotManagePane({
							rpc,
							bot,
							sessionId: snap?.sessionId,
							activeTools: snap?.activeTools,
							approvalWaiting: (snap?.approvals?.length ?? 0) > 0,
							tabRequest: botManageTabRequest,
							onSaved: onBotSaved,
							onOpenKnowledge: () => onViewChange?.("notes"),
							onOpenSession,
							onJumpToTurn: onJumpToSessionEntry,
							onOpenFileInPanel,
						})}
					</AgentInfoScrollFrame>
				) : (
					<div className="gui-pane-tab-empty">
						<span className="gui-pane-tab-empty-icon">
							<Icon name="ai-agent" />
						</span>
						<span>{t("agents.botManageUnavailable")}</span>
					</div>
				)
			) : snap?.sessionId ? (
				<AgentInfoScrollFrame>
					<AgentInfoPane
						rpc={rpc}
						sessionId={snap.sessionId}
						cwd={cwd}
						title={sessionTitle ?? snap.state?.sessionName ?? null}
						snap={snap}
						onOpenSurface={onViewChange}
						onOpenSettings={onOpenSettings}
						onAddProvider={onAddProvider}
					/>
				</AgentInfoScrollFrame>
			) : (
				<div className="gui-pane-tab-empty">
					<span className="gui-pane-tab-empty-icon">
						<Icon name="ai-agent" />
					</span>
					<p className="gui-pane-tab-empty-title">{t("general.sessionRequired")}</p>
				</div>
			)
		) : bodyView === "notes" ? (
			/* Notes render OUTSIDE the feather-scroll (files/trajectory parity):
			 * NotesPane owns the panel's only scroller (its content column),
			 * and nesting it inside FadeScroll left a second scroll box whose
			 * padding-overflow painted a phantom bar under complete content.
			 * The extension blocks dock below the pane instead of scrolling
			 * with it. */
			<div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
				<div className="min-h-0 min-w-0 flex-1 overflow-hidden">
					{notesComponent ? (
						<SlotComponentMount
							item={notesComponent}
							rpc={rpc}
							sessionId={snap?.sessionId}
							cwd={cwd}
							panelTab={bodyTab ?? undefined}
							knowledge={{
								showPlanRequest: planShowRequest,
								showNoteRequest: noteShowRequest,
								onSendTodoToNewSession: onNewSession ? text => onNewSession(text) : undefined,
							}}
						/>
					) : (
						<div className="gui-pane-tab-empty">
							<span className="gui-pane-tab-empty-icon">
								<Icon name="book-open" />
							</span>
							<p className="gui-pane-tab-empty-title">{t("tools.bundlePluginDisabled")}</p>
						</div>
					)}
				</div>
				<div className="gui-pane-extension px-2">
					<SlotComponentHost rpc={rpc} slot={RIGHT_PANEL_SLOT} sessionId={snap?.sessionId} cwd={cwd} />
				</div>
			</div>
		) : bodyView === "artifacts" ? (
			/* Artifacts, same outside-the-scroll rule: the panel owns its two
			 * section heights (session list capped, library list flex-1) and
			 * the viewer fills the body. Session rows preview in the files
			 * surface; browse-all crosses to the left-rail library page by
			 * the window-event seam the other destinations use. */
			<div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-2.5 pb-3 pt-1.5">
				<div className="min-h-0 min-w-0 flex-1 overflow-hidden">
					{artifactsComponent ? (
						<SlotComponentMount
							item={artifactsComponent}
							rpc={rpc}
							sessionId={snap?.sessionId}
							cwd={cwd}
							panelTab={bodyTab ?? undefined}
							artifacts={{
								sessionFiles,
								onOpenFile: path =>
									panelTabs.open({
										surface: FILE_WORKSPACE_SURFACE,
										target: path,
										label: path.split(/[\\/]/).pop() || path,
										preview: true,
									}),
								onBrowseFolder: () => panelTabs.open({ surface: FILE_WORKSPACE_SURFACE }),
								onOpenLibrary: dir =>
									window.dispatchEvent(new CustomEvent("musepi-open-artifacts-page", { detail: { dir } })),
							}}
						/>
					) : (
						<div className="gui-pane-tab-empty">
							<span className="gui-pane-tab-empty-icon">
								<Icon name="stack" />
							</span>
							<p className="gui-pane-tab-empty-title">{t("tools.bundlePluginDisabled")}</p>
						</div>
					)}
				</div>
				<div className="gui-pane-extension">
					<SlotComponentHost rpc={rpc} slot={RIGHT_PANEL_SLOT} sessionId={snap?.sessionId} cwd={cwd} />
				</div>
			</div>
		) : typeof bodyView === "string" && bodyView.startsWith("ext:") ? (
			/* Extension panel tabs (e.g. side-question / btw) own their own
			 * full-height flex layout and inner scroll region (notes/trajectory
			 * parity). Nesting them inside a padded outer FadeScroll caused
			 * double scrollbars and clipped top headers. */
			(() => {
				const item = selectPanelTabComponent(extTabs, bodyView);
				return item ? (
					<div className="gui-pane-ext-host flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
						<SlotComponentMount
							item={item}
							rpc={rpc}
							sessionId={snap?.sessionId}
							cwd={cwd}
							panelTab={bodyTab ?? undefined}
						/>
					</div>
				) : (
					surfaceUnavailable()
				);
			})()
		) : typeof bodyView === "string" && bodyView.startsWith("mcp-app:") ? (
			(() => {
				const appKey = bodyView.slice("mcp-app:".length);
				return renderMcpAppPanel ? (
					<div className="gui-pane-ext-host flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
						{renderMcpAppPanel(appKey)}
					</div>
				) : (
					surfaceUnavailable()
				);
			})()
		) : bodyView === "agents" || bodyView === "context" ? (
			<FadeScroll className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-2.5 pb-3 pt-1.5">
				{bodyView === "agents" ? (
					/* Agents hub (TUI Agent Hub parity): ONE roster for the
					 * session's subagents — live progress rows merged with the
					 * daemon's disk-backed scan, so a finished or daemon-restart
					 * child stays listed. A row opens that agent's session TAB
					 * (agentTabDescriptor carries the child session id, which is
					 * what the tab's "open session" action needs). */
					<>
						{rosterAgents.length === 0 ? (
							<div className="gui-pane-tab-empty">
								<span className="gui-pane-tab-empty-icon">
									<Icon name="ai-agent" />
								</span>
								<p className="gui-pane-tab-empty-title">{t("agents.noSubagents")}</p>
							</div>
						) : (
							<AgentsPanel
								agents={rosterAgents}
								progress={snap?.progress ?? new Map()}
								lifecycle={snap?.lifecycle ?? new Map()}
								selectedId={activeAgentTabKey ?? agentId}
								renderAvatar={(agent, payload, now) => (
									<SubagentAvatar agent={agent} payload={payload} now={now} />
								)}
								onSelect={id => {
									const picked = rosterAgents.find(candidate => candidate.id === id);
									if (picked) panelTabs.open(agentTabDescriptor(picked, picked.sessionId));
								}}
							/>
						)}
						{snap?.sessionId ? (
							<BackgroundJobsSection rpc={rpc} sessionId={snap.sessionId} visible={open} />
						) : null}
					</>
				) : bodyView === "context" ? (
					!snap?.sessionId ? (
						/* No session: every readout here is session-scoped, so the
						 * tab points at the session list instead of painting zeros. */
						<div className="gui-pane-tab-empty">
							<span className="gui-pane-tab-empty-icon">
								<Icon name="donut-chart" />
							</span>
							<p className="gui-pane-tab-empty-title">{t("settings.selectSession")}</p>
							<p className="gui-pane-tab-empty-hint">{t("settings.contextEmptyHint")}</p>
						</div>
					) : (
						<div className="gui-ctx-inspector">
							{/* Card 1: MusePi Liquid Prism Orb Hero — interactive liquid orb +
							 * 85% auto-compact horizon with balanced side readout. */}
							<InspectorCard
								variant="hero"
								tone={
									ctxUsage
										? ctxUsage.percent >= 90
											? "hot"
											: ctxUsage.percent >= 80
												? "warn"
												: "ok"
										: "neutral"
								}
								icon={<Icon name="donut-chart" className="h-3.5 w-3.5" />}
								title={t("settings.contextWindow2")}
								meta={
									<span className="gui-ctx-threshold-pill tabular-nums" title="85%">
										<i className="gui-ctx-threshold-dash" aria-hidden="true" />
										85%
									</span>
								}
							>
								<div className="gui-ctx-hero-body">
									<LiquidPrismGauge
										percent={ctxUsage ? ctxUsage.percent : null}
										threshold={85}
										size={74}
										label={
											ctxUsage
												? t("context.percentUsedWithPercent", {
														percent: String(Math.round(ctxUsage.percent)),
													})
												: t("settings.contextWindow2")
										}
										valueNode={ctxUsage ? <SlidingNumber value={Math.round(ctxUsage.percent)} /> : undefined}
										secondaryValue={
											ctxUsage ? fmtTokens(Math.max(0, ctxUsage.contextWindow - ctxUsage.tokens)) : undefined
										}
										secondaryLabel="free"
									/>
									<div className="gui-ctx-hero-info">
										<div className="gui-ctx-hero-readout tabular-nums">
											<strong className="gui-ctx-hero-used">
												{ctxUsage
													? fmtTokens(ctxUsage.tokens)
													: usageTotals.totalTokens > 0
														? fmtTokens(usageTotals.totalTokens)
														: "—"}
											</strong>
											<span className="gui-ctx-hero-limit">
												/ {ctxUsage ? fmtTokens(ctxUsage.contextWindow) : "—"}
											</span>
										</div>
										{ctxUsage ? (
											<div className="gui-ctx-hero-metrics tabular-nums">
												<span className="gui-ctx-hero-metric">
													<i
														className="gui-ctx-hero-dot"
														data-tone={
															ctxUsage.percent >= 90 ? "hot" : ctxUsage.percent >= 80 ? "warn" : "ok"
														}
														aria-hidden="true"
													/>
													<strong>
														{fmtTokens(Math.max(0, ctxUsage.contextWindow - ctxUsage.tokens))}
													</strong>
												</span>
												<span className="gui-ctx-hero-sep" aria-hidden="true" />
												<span className="gui-ctx-hero-headroom">
													{Math.max(0, Math.round(85 - ctxUsage.percent))}% → 85%
												</span>
											</div>
										) : null}
									</div>
								</div>
							</InspectorCard>

							{/* Card 2: Unified Token breakdown (proportional stacked bar +
							 * session totals + latest assistant turn). */}
							<InspectorCard className="gui-ctx-tokens-card">
								<TokenTable
									title={t("context.sessionTotals")}
									showBar
									figures={{
										input: usageTotals.input,
										output: usageTotals.output,
										cacheRead: usageTotals.cacheRead,
										cacheWrite: usageTotals.cacheWrite,
										cacheHit: cacheHitRate,
									}}
								/>
								<div className="gui-ctx-divider" aria-hidden="true" />
								<TokenTable
									title={t("context.lastAssistantMessage")}
									compact
									figures={
										latestAssistant?.usage
											? {
													input: latestAssistant.usage.input,
													output: latestAssistant.usage.output,
													cacheRead: latestAssistant.usage.cacheRead,
													cacheWrite: latestAssistant.usage.cacheWrite,
													cacheHit: cacheHitPercent(latestAssistant.usage),
												}
											: null
									}
								/>
							</InspectorCard>

							{/* Card 3: Session stats (role counts + spend + duration pill). */}
							<InspectorCard
								title={t("general.stats")}
								meta={
									<span className="gui-ctx-meta-pill tabular-nums">
										{runMinutes} {t("general.minutes")}
									</span>
								}
								className="gui-ctx-stats-card"
							>
								<div className="gui-ctx-stats-grid">
									<StatTile
										layout="stacked"
										value={messageCount}
										label={t("general.messages")}
										valueClassName="gui-ctx-stat-v"
										labelClassName="gui-ctx-stat-l"
									/>
									<StatTile
										layout="stacked"
										value={userMessageCount}
										label={t("general.user")}
										valueClassName="gui-ctx-stat-v"
										labelClassName="gui-ctx-stat-l"
									/>
									<StatTile
										layout="stacked"
										value={assistantMessageCount}
										label={t("general.assistant")}
										valueClassName="gui-ctx-stat-v"
										labelClassName="gui-ctx-stat-l"
									/>
									<StatTile
										layout="stacked"
										value={fmtCost(usageTotals.cost)}
										label={t("settings.cost")}
										valueClassName="gui-ctx-stat-v"
										labelClassName="gui-ctx-stat-l"
									/>
								</div>
							</InspectorCard>

							{/* Card 4: Raw message inspector, newest first. */}
							<InspectorCard
								title={t("context.rawMessages")}
								meta={
									<span className="gui-ctx-meta-pill tabular-nums">
										{hiddenRawMessageCount > 0
											? t("context.rawMessagesTruncatedWithCount", { count: String(rawMessages.length) })
											: rawMessages.length}
									</span>
								}
								className="gui-ctx-raw-card"
							>
								<div className="gui-ctx-raw-list">
									{rawMessages.length === 0 ? (
										<div className="py-2 text-center text-[12px] text-[var(--color-text-muted)]">
											{t("settings.noMessagesYet")}
										</div>
									) : (
										rawMessages.map(row => {
											const expanded = row.id === expandedRawId;
											const copied = row.id === copiedRawId;
											const tokens =
												row.message.role === "assistant" ? (row.message.usage?.totalTokens ?? null) : null;
											return (
												<div
													key={row.id}
													className="gui-ctx-raw-row"
													data-expanded={expanded ? "true" : undefined}
												>
													<div className="gui-ctx-raw-head">
														<button
															type="button"
															className="gui-ctx-raw-expand"
															aria-expanded={expanded}
															title={
																expanded ? t("context.collapseMessage") : t("context.expandMessage")
															}
															onClick={() =>
																setExpandedRawId(current => (current === row.id ? null : row.id))
															}
														>
															<Icon name="arrow-down-s" className="gui-ctx-raw-chev h-3.5 w-3.5" />
															<span className="gui-ctx-raw-role" data-role={row.message.role}>
																{rawRoleLabel(row.message.role)}
															</span>
															<span
																className={`gui-ctx-raw-tok tabular-nums${tokens === null ? " gui-ctx-raw-tok--empty" : ""}`}
																title={t("context.tokens")}
															>
																{tokens === null ? "—" : fmtTokens(tokens)}
															</span>
															<span className="gui-ctx-raw-time tabular-nums">
																{fmtMessageTime(row.message.timestamp)}
															</span>
														</button>
														<button
															type="button"
															className="gui-ctx-raw-copy"
															aria-label={copied ? t("settings.copied") : t("context.copyMessage")}
															title={copied ? t("settings.copied") : t("context.copyMessage")}
															onClick={() =>
																copyRawMessage(row.id, JSON.stringify(row.message, null, 2))
															}
														>
															<Icon name={copied ? "check" : "file-copy-2"} className="h-3.5 w-3.5" />
														</button>
													</div>
													<HeightMorph morphKey={expanded ? "open" : "closed"} fade={false}>
														{expanded ? <RawMessageJson message={row.message} /> : <div />}
													</HeightMorph>
												</div>
											);
										})
									)}
								</div>
							</InspectorCard>
						</div>
					)
				) : (
					surfaceUnavailable()
				)}
				{/* Modes v2 右面板 Phase 0-2:扩展贡献区块(panel.right 槽位) —
				 * 挂内容区末尾,随面板滚动。 */}
				<div className="gui-pane-extension px-2 pt-3">
					<SlotComponentHost rpc={rpc} slot={RIGHT_PANEL_SLOT} sessionId={snap?.sessionId} cwd={cwd} />
				</div>
			</FadeScroll>
		) : (
			/* Unknown surface (a stale persisted tab, or a provider this build
			 * no longer ships): the strip labels the tab, so the body must say
			 * why it is blank — never paint another surface's readings. */
			surfaceUnavailable()
		);

	const surfaceTabVisual = (tab: PanelTab) => {
		const managedId = browserTarget(tab);
		const managed = managedId ? browserTabs.find(candidate => candidate.id === managedId) : undefined;
		const registry = surfaceById(tab.surface);
		const isMcpApp = tab.surface.startsWith("mcp-app:");
		const isBlank = tab.surface === BLANK_PANEL_SURFACE;
		return {
			glyph: managedId || isMcpApp ? undefined : isBlank ? LayoutGrid : surfaceGlyph(tab.surface),
			icon: managedId ? (
				<BrowserPanelTabIcon key={`${managedId}:${managed?.favicon ?? ""}`} favicon={managed?.favicon ?? null} />
			) : isMcpApp ? (
				<Icon name="apps-2-ai" className="h-3.5 w-3.5" />
			) : isBlank ? (
				<LayoutGrid className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
			) : registry ? (
				<Icon name={registry.icon as IconName} className="h-3.5 w-3.5" />
			) : undefined,
			inspector: isInspectorSurface(tab.surface),
			agentActive:
				managedId !== null &&
				(browserHost.busyTabIds.includes(managedId) ||
					(browserHost.activity?.status === "dispatched" && browserHost.activity.tabId === managedId)),
		};
	};

	// Publish the user's currently focused right-panel target (file path or
	// managed browser URL) so the chat composer can pass lightweight panel
	// context to the model on submit.
	useEffect(() => {
		if (!open || !activePanelTab) {
			setActivePanelFocus(null);
			return;
		}
		const managedId = browserTarget(activePanelTab);
		const managed = managedId ? browserTabs.find(candidate => candidate.id === managedId) : undefined;
		const target = activePanelTab.target;
		const isFileTab =
			activePanelTab.surface === FILE_WORKSPACE_SURFACE ||
			activePanelTab.surface === "files" ||
			activePanelTab.surface.startsWith("file");
		const filePath =
			isFileTab && typeof target === "string" && target.length > 0 && !target.startsWith("http")
				? target
				: undefined;
		const matchedEditorLine =
			filePath &&
			activeEditorLine &&
			(activeEditorLine.path === filePath || filePath.endsWith(activeEditorLine.path))
				? activeEditorLine.line
				: filePath && openRequest?.path === filePath && typeof openRequest.line === "number" && openRequest.line > 0
					? openRequest.line
					: undefined;
		const reviewPath = activePanelTab.surface === "review" && reviewRequest?.path ? reviewRequest.path : undefined;
		const mcpAppKey = activePanelTab.surface.startsWith("mcp-app:")
			? activePanelTab.surface.slice("mcp-app:".length)
			: undefined;
		const url =
			managed?.url ??
			(activePanelTab.surface === "browser" && typeof target === "string" && /^https?:\/\//i.test(target)
				? target
				: undefined);
		setActivePanelFocus({
			surface: activePanelTab.surface,
			label: managed?.title || activePanelTab.label,
			target: target ?? undefined,
			filePath,
			line: matchedEditorLine,
			reviewPath,
			mcpAppKey,
			url,
			sessionId: snap?.sessionId ?? null,
		});
	}, [
		open,
		activePanelTab,
		activeEditorLine,
		openRequest?.path,
		openRequest?.line,
		reviewRequest?.path,
		browserTabs,
		snap?.sessionId,
	]);

	useEffect(() => () => setActivePanelFocus(null), []);

	useEffect(() => {
		if (!sheetOpen) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			onCollapsePanel?.();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [sheetOpen, onCollapsePanel]);

	const wrapPanel = (node: ReactNode): ReactNode =>
		sheetOpen
			? createPortal(
					<div
						className="ss-backdrop"
						role="presentation"
						data-bot-manage-sheet=""
						onClick={() => onCollapsePanel?.()}
					>
						{node}
					</div>,
					document.body,
				)
			: node;

	return (
		<>
			{/* Surface-tab context menu (right-click on a panel tab): close /
			 * close others / close all (openchamber tab-menu parity). */}
			{tabMenu !== null && (
				<ContextMenu
					open
					x={tabMenu.x}
					y={tabMenu.y}
					items={(() => {
						const menuIndex = panelTabs.tabs.findIndex(tb => tb.id === tabMenu.id);
						const menuTab = panelTabs.tabs[menuIndex];
						const managedId = menuTab ? browserTarget(menuTab) : null;
						const managed = managedId ? browserTabs.find(candidate => candidate.id === managedId) : null;
						if (menuTab && managed) {
							const hasPage = !managed.blank && managed.url !== "";
							const canExternal = hasPage && /^https?:\/\//i.test(managed.url);
							const closeRight = panelTabs.tabs.filter(
								(tb, index) => index > menuIndex && tb.column === menuTab.column,
							);
							return [
								{
									label: t("tools.browserNewTabRight"),
									icon: "add",
									onSelect: () => openBrowserPanel({ column: menuTab.column, forceNew: true }),
								},
								{
									label: t("tools.browserRefresh"),
									icon: "refresh",
									disabled: !hasPage,
									onSelect: () => {
										selectBrowserTab(managed.id);
										reloadBrowserTab(managed.id);
									},
								},
								{
									label: floatedIds.has(menuTab.id) ? t("general.dockTab") : t("general.floatTab"),
									onSelect: () => {
										setTabMenu(null);
										if (floatedIds.has(menuTab.id)) dockTab(menuTab.id);
										else floatTab(menuTab.id);
									},
								},
								{
									label: t("general.duplicateTab"),
									icon: "file-copy-2",
									onSelect: () => duplicateTab(menuTab.id),
								},
								{
									label: t("tools.browserRenameTab"),
									icon: "edit-2",
									onSelect: () => {
										void prompt({
											title: t("tools.browserRenameTabPrompt"),
											defaultValue: managed.customTitle ?? managed.title,
										}).then(name => {
											if (name !== null) renameBrowserTab(managed.id, name);
										});
									},
								},
								{
									label: t("tools.browserCopyUrl"),
									icon: "clipboard",
									divider: true,
									disabled: !hasPage,
									onSelect: () => {
										void copyToClipboard(managed.url).then(ok => {
											if (!ok) {
												window.dispatchEvent(
													new CustomEvent("musepi-gui-toast", {
														detail: t("tools.browserCopyUrlFailed"),
													}),
												);
											}
										});
									},
								},
								{
									label: t("tools.browserOpenSystem"),
									icon: "external-link",
									disabled: !canExternal,
									onSelect: () => void openExternalUrl(managed.url),
								},
								{
									label: managed.muted ? t("tools.browserUnmuteTab") : t("tools.browserMuteTab"),
									icon: "volume-up",
									disabled: !hasPage,
									onSelect: () => setBrowserTabMuted(managed.id, !managed.muted),
								},
								{
									label: t("general.closeTab"),
									icon: "settings.close",
									divider: true,
									onSelect: () => void closeTabWithGuard(menuTab.id),
								},
								{
									label: t("general.closeOtherTabs"),
									icon: "settings.close",
									disabled: panelTabs.tabs.length <= 1,
									onSelect: () =>
										void closeManyWithGuard(
											panelTabs.tabs.filter(tb => tb.id !== menuTab.id).map(tb => tb.id),
										),
								},
								{
									label: t("tools.browserCloseRightTabs"),
									icon: "settings.close",
									disabled: closeRight.length === 0,
									onSelect: () => void closeManyWithGuard(closeRight.map(tb => tb.id)),
								},
							];
						}
						return [
							{
								label: floatedIds.has(tabMenu.id) ? t("general.dockTab") : t("general.floatTab"),
								onSelect: () => {
									setTabMenu(null);
									if (floatedIds.has(tabMenu.id)) dockTab(tabMenu.id);
									else floatTab(tabMenu.id);
								},
							},
							{
								label: t("general.duplicateTab"),
								icon: "file-copy-2",
								disabled: menuTab?.surface === "context" || Boolean(menuTab?.surface.startsWith("mcp-app:")),
								onSelect: () => duplicateTab(tabMenu.id),
							},
							{
								label: t("general.closeTab"),
								icon: "settings.close",
								onSelect: () => void closeTabWithGuard(tabMenu.id),
							},
							{
								label: t("general.closeOtherTabs"),
								icon: "settings.close",
								divider: true,
								disabled: panelTabs.tabs.length <= 1,
								onSelect: () =>
									void closeManyWithGuard(panelTabs.tabs.filter(tb => tb.id !== tabMenu.id).map(tb => tb.id)),
							},
							{
								label: t("general.closeAllTabs"),
								icon: "settings.close",
								disabled: panelTabs.tabs.length === 0,
								onSelect: () => void closeManyWithGuard(panelTabs.tabs.map(tb => tb.id)),
							},
						];
					})()}
					onClose={() => setTabMenu(null)}
				/>
			)}
			{/* 「+」surface picker: the strip's add control opens any primary
			 *  surface as a new tab in the clicked column (dsh canAddTab
			 *  parity). Browser additionally spawns a blank managed tab. */}
			{addMenu !== null && (
				<ContextMenu
					open
					x={addMenu.x}
					y={addMenu.y}
					items={[
						{
							label: t("transcript.panelNewBlankTab"),
							iconNode: <LayoutGrid className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />,
							onSelect: () => openBlankPanelTab(addMenu.column),
						},
						...(primarySurfaces.length > 0 || promotedExtTabs.length > 0 ? [{ divider: true }] : []),
						...primarySurfaces.map(s => ({
							label: t(s.label as TranslationKey),
							icon: s.icon as IconName,
							disabled: !surfaceLaunchable(s),
							onSelect: () => {
								if (s.id === "browser") {
									openBrowserPanel({ column: addMenu.column, forceNew: true });
									return;
								}
								// Files uses the in-app workspace tree. Selecting another
								// file from that tab creates the file's own tab.
								panelTabs.open({ surface: s.id }, { column: addMenu.column });
							},
						})),
						...promotedExtTabs.map((item, idx) => {
							const Glyph = extTabGlyph(item.slot);
							const surfaceId = `ext:${item.slot}`;
							const label = item.label ?? item.slot;
							return {
								label,
								divider: idx === 0,
								iconNode: Glyph ? (
									<Glyph className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
								) : undefined,
								icon: Glyph ? undefined : ("plug" as IconName),
								onSelect: () => {
									panelTabs.open({ surface: surfaceId, label }, { column: addMenu.column });
								},
							};
						}),
						...(pluginExtTabs.length > 0 || liveMcpApps.length > 0
							? [
									{
										label: "插件",
										icon: "plug" as IconName,
										divider: true,
										disabled: true,
									},
									...pluginExtTabs.map(item => {
										const Glyph = extTabGlyph(item.slot);
										const surfaceId = `ext:${item.slot}`;
										const label = item.label ?? item.slot;
										return {
											label,
											iconNode: Glyph ? (
												<Glyph className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
											) : undefined,
											icon: Glyph ? undefined : ("plug" as IconName),
											onSelect: () => {
												panelTabs.open({ surface: surfaceId, label }, { column: addMenu.column });
											},
										};
									}),
									...groupMcpAppsByServer(liveMcpApps).flatMap(group => [
										{
											label: group.serverName,
											icon: "plug" as IconName,
											divider: true,
											disabled: true,
										},
										...group.apps.map(app => ({
											label: app.label,
											description: app.description,
											icon: "plug" as IconName,
											onSelect: () => {
												panelTabs.open(
													{ surface: `mcp-app:${app.appKey}`, label: app.label },
													{ column: addMenu.column },
												);
											},
										})),
									]),
								]
							: []),
					]}
					onClose={() => setAddMenu(null)}
				/>
			)}
			{/* Maximize: NO scrim (user 2026-09-16 — 最大化不要遮罩，正常缩放卡片尺寸即可).
			 * The panel floats exactly over the measured chat-column card; the
			 * surrounding gutters stay live and the chat keeps working behind it. */}
			{/* One always-mounted gesture shield for both drags that must cross
			 * the browser page peer: the width-grip edge drag (move/up handlers
			 * attached here) and the panel-tab strip drag (dnd-kit listens on
			 * window; the shield only has to BE the hit-test target so moves
			 * over the page stay in this renderer). Pointer capture alone does
			 * not retarget moves that leave the handle for the page's peer —
			 * that is what killed these drags. Always mounted: inserting a
			 * full-screen fixed layer in the render that onDragStart produced
			 * rebuilt the DOM while dnd-kit was measuring droppables, so
			 * pointer-events alone (data-active) arms the gesture. The resize
			 * handlers are inert while no width drag owns the pointer (their
			 * state check ignores foreign pointer ids), so sharing the node
			 * costs the strip drag nothing. */}
			{createPortal(
				<div
					className="gui-drag-shield gui-panel-drag-shield"
					data-active={gestureShield || stripDragId !== null ? "" : undefined}
					data-resize-active={gestureShield ? "" : undefined}
					onPointerMove={resizeDrag.onPointerMove}
					onPointerUp={resizeDrag.onPointerUp}
					onPointerCancel={resizeDrag.onPointerCancel}
					aria-hidden
				/>,
				document.getElementById("transcript.root") ?? document.body,
			)}
			{wrapPanel(
				<aside
					ref={panelRef}
					className={panelClass}
					data-active-panel-surfaces={
						sheetOpen
							? undefined
							: panelTabs.split
								? [tabForColumn(0)?.surface, tabForColumn(1)?.surface].filter(Boolean).join(" ")
								: (dockedActiveTab?.surface ?? "")
					}
					data-bot-manage-sheet-card={sheetOpen ? "" : undefined}
					style={sheetOpen || maximized ? undefined : { width: `${Math.max(PANEL_WIDTH_COLLAPSE_PX, width)}px` }}
					onClick={sheetOpen ? event => event.stopPropagation() : undefined}
				>
					{sheetOpen ? (
						<div className="ss-drag">
							<div className="ss-grabber" aria-hidden />
							<div className="ss-card-head">
								<span className="ss-close" aria-hidden />
								<h2 className="ss-card-title">{bot?.name ?? t("agents.botManageOpen")}</h2>
								<button
									type="button"
									className="ss-close"
									onClick={() => onCollapsePanel?.()}
									title={t("settings.close")}
								>
									<X size={15} />
								</button>
							</div>
						</div>
					) : maximized ? null : (
						widthSeam
					)}
					<div className="gui-pane-inner flex h-full min-h-0 w-full flex-col">
						{panelTabs.split ? (
							<DndContext
								sensors={splitSensors}
								collisionDetection={panelDropCollision}
								modifiers={[restrictToXAxis]}
								onDragStart={e => setStripDragId(String(e.active.id))}
								onDragEnd={e => {
									setStripDragId(null);
									onSplitDragEnd(e);
								}}
								onDragCancel={() => setStripDragId(null)}
							>
								<div className="gui-pane-columns">
									{([0, 1] as const).map(col => {
										const colTabs = tabsCol(col);
										const colTab = tabForColumn(col);
										return (
											<Fragment key={col}>
												{col === 1 && (
													<PanelSplitDivider ratio={splitRatio} onChange={panelTabs.setSplitRatio} />
												)}
												<PanelColumnZone column={col} share={col === 0 ? splitRatio : 1 - splitRatio}>
													{/* dsh TabStrip parity: chips, the add
													 * control and the chrome share ONE row —
													 * no separate control line, the strip
													 * never wraps. Surface-wide chrome
													 * (merge / maximize) rides the second
													 * column's end, the layout's corner. */}
													<PanelHead
														strip={
															<SurfaceTabStripSortable
																tabs={colTabs.map(t => ({
																	...surfaceTabVisual(t),
																	id: t.id,
																	title: t.label,
																	dirty: t.dirty,
																	preview: t.preview,
																}))}
																activeId={colTab?.id ?? null}
																closeLabel={t("general.closeTab")}
																onActivate={activateTab}
																onClose={closeTabWithGuard}
																onPin={pinTab}
																onReorder={panelTabs.reorder}
																onTabContextMenu={(id, x, y) => setTabMenu({ id, x, y })}
															/>
														}
														tools={
															<>
																<button
																	type="button"
																	title={t("general.newTab")}
																	aria-label={t("general.newTab")}
																	className="gui-pane-tool"
																	onClick={e =>
																		setAddMenu({ column: col, x: e.clientX, y: e.clientY })
																	}
																>
																	<Icon name="add" className="h-3.5 w-3.5" />
																</button>
																{col === 1 && (
																	<>
																		<button
																			type="button"
																			title={t("settings.mergePanel")}
																			aria-label={t("settings.mergePanel")}
																			className="gui-pane-tool"
																			onClick={() => panelTabs.setSplit(false)}
																		>
																			<MorphIcon
																				icon={
																					panelTabs.split ? PanelLeftIconData : Columns2IconData
																				}
																				size={14}
																				spring="snappy"
																				reducedMotion="user"
																				className="h-3.5 w-3.5"
																			/>
																		</button>
																		<button
																			type="button"
																			title={
																				maximized
																					? t("settings.restorePanel")
																					: t("settings.maximizePanel")
																			}
																			aria-label={
																				maximized
																					? t("settings.restorePanel")
																					: t("settings.maximizePanel")
																			}
																			aria-pressed={maximized}
																			data-panel-maximize
																			className="gui-pane-tool"
																			onPointerDown={event => event.stopPropagation()}
																		>
																			<MorphIcon
																				icon={maximized ? Minimize2IconData : Maximize2IconData}
																				size={14}
																				spring="snappy"
																				reducedMotion="user"
																				className="h-3.5 w-3.5"
																			/>
																		</button>
																	</>
																)}
															</>
														}
													/>
													<div className="gui-pane-col-body">
														{colTab === null
															? /* Empty column shows the guide (dsh default-page
																 * parity): the same launchable entries as the
																 * zero-tabs state, opening into THIS column. The
																 * column droppable still accepts tab drops. */
																renderEmptyState(col)
															: renderPanelBody(colTab.surface, colTab)}
													</div>
												</PanelColumnZone>
											</Fragment>
										);
									})}
								</div>
							</DndContext>
						) : (
							<DndContext
								sensors={splitSensors}
								collisionDetection={panelDropCollision}
								modifiers={[restrictToXAxis]}
								onDragStart={e => setStripDragId(String(e.active.id))}
								onDragEnd={onStripDragEnd}
								onDragCancel={() => setStripDragId(null)}
							>
								{/* Tab strip row (tab-primary, docs §3.3.2): the strip replaces
								 * the old title bar — the active tab IS the title. The strip
								 * shares ONE DndContext with the body's split drop zone: a tab
								 * dragged onto the right half splits the panel (dsh dock-zone
								 * parity) instead of needing the toggle first. */}
								{(() => {
									const head = (
										<PanelHead
											strip={
												dockedTabs.length > 0 ? (
													<SurfaceTabStripSortable
														tabs={dockedTabs.map(t => ({
															...surfaceTabVisual(t),
															preview: t.preview,
															id: t.id,
															title: t.label,
															dirty: t.dirty,
														}))}
														activeId={dockedActiveTab?.id ?? null}
														closeLabel={t("general.closeTab")}
														onActivate={activateTab}
														onClose={closeTabWithGuard}
														onPin={pinTab}
														onReorder={panelTabs.reorder}
														onTabContextMenu={(id, x, y) => setTabMenu({ id, x, y })}
													/>
												) : null
											}
											tools={
												<>
													{/* `+` opens the surface picker (dsh add-control
													 *  parity): every primary surface is launchable
													 *  from the strip. The old browser-only direct
													 *  button read as dead UI on every other surface
													 *  (user 2026-09-22). */}
													<button
														type="button"
														title={t("general.newTab")}
														aria-label={t("general.newTab")}
														className="gui-pane-tool"
														onClick={e => setAddMenu({ column: 0, x: e.clientX, y: e.clientY })}
													>
														<Icon name="add" className="h-3.5 w-3.5" />
													</button>
													<button
														type="button"
														title={t("settings.splitPanel")}
														aria-label={t("settings.splitPanel")}
														className="gui-pane-tool"
														onClick={() => panelTabs.setSplit(true)}
													>
														<MorphIcon
															icon={panelTabs.split ? PanelLeftIconData : Columns2IconData}
															size={14}
															spring="snappy"
															reducedMotion="user"
															className="h-3.5 w-3.5"
														/>
													</button>
													<button
														type="button"
														title={maximized ? t("settings.restorePanel") : t("settings.maximizePanel")}
														aria-label={
															maximized ? t("settings.restorePanel") : t("settings.maximizePanel")
														}
														aria-pressed={maximized}
														data-panel-maximize
														className="gui-pane-tool"
														onPointerDown={event => event.stopPropagation()}
													>
														<MorphIcon
															icon={maximized ? Minimize2IconData : Maximize2IconData}
															size={14}
															spring="snappy"
															reducedMotion="user"
															className="h-3.5 w-3.5"
														/>
													</button>
												</>
											}
										/>
									);
									return headSlotEl && canPortalHead ? createPortal(head, headSlotEl) : head;
								})()}
								<div className="gui-pane-body-wrap">
									{dockedTabs.length === 0
										? /* Zero tabs → empty-state navigation page (Kimi "从这里开始"
											 * parity): the rail's primary surfaces as launchable entries.
											 * Session-scoped ones stay listed but disabled before a
											 * session exists, with the reason as the hint. */
											renderEmptyState()
										: renderPanelBody(dockedActiveTab?.surface ?? null, dockedActiveTab)}
									<PanelSplitZone active={stripDragId !== null} />
								</div>
							</DndContext>
						)}
					</div>
					{/* Subagent trajectory detail (transcript-driven drill-down): an
					 * in-pane layer, always mounted so the slide plays both ways —
					 * the dock wrapper's --open class drives it (MessageTree
					 * parity). It never leaves the pane's stacking context, and
					 * while it is open the view is the agents surface, so the
					 * managed-browser page host has no slot to project onto. */}
					<div className={`gui-agent-dock${dockOpen ? " gui-agent-dock--open" : ""}`}>
						<SubagentPanel
							agent={agent}
							open={dockOpen}
							rpc={rpc}
							progress={agentProgress}
							host={agentHost}
							parentSessionId={snap?.sessionId ?? null}
							onOpenSession={onOpenSession}
							onClose={() => onAgentSelect(null)}
						/>
					</div>
				</aside>,
			)}
			{/* Floating tabs: portaled so they escape the panel's clip and the
			 * chat column's stacking context; render order is paint order and
			 * interacting raises a float to the end. */}
			{[...floatedIds].map(id => {
				const tab = panelTabs.tabs.find(t => t.id === id);
				const rect = floatRects[id];
				if (!tab || !rect) return null;
				return createPortal(
					<FloatPanel
						key={id}
						tab={tab}
						rect={rect}
						onRect={next => updateFloatRect(id, next)}
						onDock={() => dockTab(id)}
						onClose={() => void closeTabWithGuard(id)}
						onFocus={() => bringFloatForward(id)}
					>
						{renderPanelBody(tab.surface, tab)}
					</FloatPanel>,
					document.body,
				);
			})}
		</>
	);
}

/** A floating tab's viewport rect, persisted per session. */
export interface FloatRect {
	x: number;
	y: number;
	w: number;
	h: number;
}

function loadFloatRects(key: string): Record<string, FloatRect> {
	try {
		const raw = JSON.parse(localStorage.getItem(key) ?? "null") as Record<string, unknown> | null;
		if (!raw || typeof raw !== "object") return {};
		const out: Record<string, FloatRect> = {};
		for (const [id, value] of Object.entries(raw)) {
			const rect = value as Partial<FloatRect>;
			if (
				typeof rect?.x === "number" &&
				typeof rect?.y === "number" &&
				typeof rect?.w === "number" &&
				typeof rect?.h === "number"
			) {
				out[id] = { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
			}
		}
		return out;
	} catch {
		return {};
	}
}

function saveFloatRects(key: string, rects: Record<string, FloatRect>): void {
	try {
		localStorage.setItem(key, JSON.stringify(rects));
	} catch {
		// storage unavailable — floats are cosmetic placement
	}
}

/** One floating panel: drag by the head, resize from the corner, dock back
 *  or close from the head buttons. Bodies render through the same
 *  renderPanelBody the docked columns use, so a floated tab keeps its full
 *  behavior (editors, browser host slot) at a free-floating rect. */
function FloatPanel({
	tab,
	rect,
	onRect,
	onDock,
	onClose,
	onFocus,
	children,
}: {
	tab: PanelTab;
	rect: FloatRect;
	onRect(rect: FloatRect): void;
	onDock(): void;
	onClose(): void;
	onFocus(): void;
	children: ReactNode;
}): ReactNode {
	const startRef = useRef(rect);
	const moveDrag = usePointerDrag({
		onDragStart: () => {
			startRef.current = rect;
		},
		onDragMove: ({ dx, dy }) => {
			const start = startRef.current;
			onRect({
				...start,
				x: Math.min(Math.max(8, start.x + dx), Math.max(8, window.innerWidth - 80)),
				y: Math.min(Math.max(8, start.y + dy), Math.max(8, window.innerHeight - 48)),
			});
		},
	});
	const resizeDrag = usePointerDrag({
		onDragStart: () => {
			startRef.current = rect;
		},
		onDragMove: ({ dx, dy }) => {
			const start = startRef.current;
			onRect({
				...start,
				w: Math.min(Math.max(320, start.w + dx), Math.max(320, window.innerWidth - 16)),
				h: Math.min(Math.max(240, start.h + dy), Math.max(240, window.innerHeight - 16)),
			});
		},
	});
	return (
		<div
			className="gui-pane-float"
			style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
			onPointerDownCapture={onFocus}
		>
			<div className="gui-pane-float-head" {...moveDrag}>
				<span className="gui-pane-float-title">{tab.label}</span>
				<button
					type="button"
					className="gui-pane-tool"
					title={t("general.dockTab")}
					aria-label={t("general.dockTab")}
					onPointerDown={e => e.stopPropagation()}
					onClick={onDock}
				>
					<Icon name="arrow-left" className="h-3.5 w-3.5" />
				</button>
				<button
					type="button"
					className="gui-pane-tool"
					title={t("general.closeTab")}
					aria-label={t("general.closeTab")}
					onPointerDown={e => e.stopPropagation()}
					onClick={onClose}
				>
					<Icon name="close" className="h-3.5 w-3.5" />
				</button>
			</div>
			<div className="gui-pane-float-body">{children}</div>
			<div className="gui-pane-float-resize" {...resizeDrag} aria-hidden />
		</div>
	);
}

/** One header row shared by the single column and both split columns: the
 *  chips box is the only shrinking part, the add control and window chrome
 *  keep their width. Sharing the row is what keeps the strip at one height
 *  while the panel switches shape. */
function PanelHead({ strip, tools }: { strip: ReactNode; tools: ReactNode }): ReactNode {
	return (
		<div className="gui-pane-head" data-gui-window-drag="band">
			<div className="gui-pane-head-strip">{strip}</div>
			<div className="gui-pane-head-tools">{tools}</div>
		</div>
	);
}

/** Split-column drop zone (dsh two-column parity): the whole column is
 * a droppable so a dragged tab can land on empty space, not just on tabs.
 * `share` is the column's flex-grow share of the split track. */
function PanelColumnZone({
	column,
	share,
	children,
}: {
	column: PanelColumn;
	share?: number;
	children: ReactNode;
}): ReactNode {
	const { setNodeRef, isOver } = useDroppable({ id: `panel-col-${column}` });
	return (
		<div
			ref={setNodeRef}
			style={share === undefined ? undefined : { flexGrow: share }}
			className={`gui-pane-col${column === 1 ? " gui-pane-col--second" : ""}${isOver ? " gui-pane-col--over" : ""}`}
		>
			{children}
		</div>
	);
}

/** Divider between the two split columns (VS Code sash / dsh divider parity):
 *  drag to rebalance, double-click to centre, arrow keys for keyboard users.
 *  The drag runs on the shared pointer-drag primitive and mounts the same
 *  gesture shield as the pane-width handle, so moves that cross the browser
 *  peer keep driving the divider instead of stalling. */
function PanelSplitDivider({ ratio, onChange }: { ratio: number; onChange(next: number): void }): ReactNode {
	const [dragging, setDragging] = useState(false);
	const nodeRef = useRef<HTMLDivElement | null>(null);
	const trackRef = useRef<{ left: number; available: number } | null>(null);

	// The track is measured once per gesture from the divider's own parent:
	// the columns cannot resize it mid-drag, and reading it on every move
	// would thrash layout.
	const measureTrack = (element: HTMLElement | null): void => {
		const host = element?.parentElement?.getBoundingClientRect();
		trackRef.current = host ? { left: host.left, available: host.width - PANEL_SPLIT_DIVIDER_PX } : null;
	};
	const endDrag = (): void => {
		document.body.classList.remove("gui-resizing");
		setDragging(false);
	};
	const drag = usePointerDrag({
		onDragStart: ({ element }) => {
			measureTrack(element);
			// Freezes text selection and the pane's width transition, exactly as
			// the outer width handle does.
			document.body.classList.add("gui-resizing");
			setDragging(true);
		},
		onDragMove: ({ x }) => {
			const track = trackRef.current;
			if (track) onChange(panelSplitRatioAt(x, track));
		},
		onDragEnd: endDrag,
		onTap: endDrag,
	});

	const nudge = (delta: number): void => {
		measureTrack(nodeRef.current);
		const available = trackRef.current?.available ?? 0;
		onChange(nudgePanelSplitRatio(ratio, delta, available));
	};
	const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
		if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
		event.preventDefault();
		const step = event.shiftKey ? 0.1 : 0.02;
		nudge(event.key === "ArrowLeft" ? -step : step);
	};

	return (
		<>
			<div
				ref={nodeRef}
				role="separator"
				aria-orientation="vertical"
				aria-label={t("settings.resizePanelColumns")}
				tabIndex={0}
				className={`gui-pane-split-divider${dragging ? " gui-pane-split-divider--active" : ""}`}
				{...drag}
				onKeyDown={onKeyDown}
				onDoubleClick={() => onChange(0.5)}
			/>
			{dragging &&
				createPortal(
					<div
						className="gui-drag-shield gui-panel-drag-shield"
						onPointerMove={drag.onPointerMove}
						onPointerUp={drag.onPointerUp}
						onPointerCancel={drag.onPointerCancel}
						aria-hidden
					/>,
					document.getElementById("transcript.root") ?? document.body,
				)}
		</>
	);
}

/** Right-half split target (dsh dock-zone parity): while a tab drags in the
 * single-column layout, the body's right half becomes a drop zone that
 * splits the panel and seats the tab in column 1. The droppable stays
 * registered at rest: toggling `disabled` from `onDragStart` rebuilt dnd-kit's
 * droppable set in the very frame it measures rects, leaving every chip with
 * a stale/zero rect and `over: null`. Only visibility is toggled now. */
function PanelSplitZone({ active }: { active: boolean }): ReactNode {
	const { setNodeRef, isOver } = useDroppable({ id: "panel-split-zone" });
	return (
		<div
			ref={setNodeRef}
			aria-hidden={!active}
			className={`gui-pane-split-zone${active ? " gui-pane-split-zone--active" : ""}${isOver ? " gui-pane-split-zone--over" : ""}`}
		>
			{active && (
				<>
					<span className="gui-pane-split-zone-icon">
						<Icon name="layout-column" />
					</span>
					<p className="gui-pane-split-zone-label">{t("settings.dropSplitPanel")}</p>
				</>
			)}
		</div>
	);
}

/** Background jobs block (agents hub, below the roster): the session's
 *  running and recent async jobs, folded by default. JobsPane polls
 *  `session.jobs` once a second, so the pane mounts only while the block is
 *  open — a folded block must not spend a poll. */
function BackgroundJobsSection({
	rpc,
	sessionId,
	visible,
}: {
	rpc: RpcClient;
	sessionId: string;
	/** Right panel expanded: a folded panel keeps bodies mounted but idle. */
	visible: boolean;
}): ReactNode {
	const [open, setOpen] = useState(false);
	return (
		<div className="px-1 pb-2 pt-1">
			<button
				type="button"
				className="gui-pane-action"
				aria-expanded={open}
				onClick={() => setOpen(value => !value)}
			>
				<Icon name="task" className="h-3.5 w-3.5 flex-shrink-0" />
				<span className="min-w-0 flex-1 truncate text-left">{t("tools.jobs")}</span>
				<Icon
					name="arrow-down-s"
					className={`h-3.5 w-3.5 flex-shrink-0 transition-transform${open ? "" : " -rotate-90"}`}
				/>
			</button>
			{open ? <JobsPane rpc={rpc} sessionId={sessionId} visible={visible} /> : null}
		</div>
	);
}
/** Roster safety net behind the `agent-lifecycle` push (see useSubagentRoster):
 *  long enough that it is a backstop, not the mechanism. */
const ROSTER_FALLBACK_MS = 15_000;
/** A parallel spawn emits one lifecycle frame per member; one scan covers them. */
const ROSTER_REFRESH_COALESCE_MS = 400;
