/**
 * Session info card (desktop GUI).
 *
 * The right panel owns the session's metadata when it is open; this tile is the
 * same metadata as a workspace column, so reading it never requires opening the
 * panel: session title, model reference ("provider/id"), working-tree diff
 * totals, live/ended subagents, todo-board progress, the MCP connectors the
 * session may use, running plugins, the open panel tabs, and the surfaces that
 * can still be opened here. It has two seats:
 *
 * - `dock`: an independent glass column between the chat column and the panel
 *   host, with its own scroll. It keeps that column while the panel is open as
 *   long as the shared row still leaves the transcript a usable width beside
 *   both; below that the column folds to 0 and the panel takes the row.
 * - `float`: the same tile over the transcript's right edge, inside the chat
 *   column, for a row too narrow to dock and only after an explicit reveal. It
 *   starts below the chat card's header row, stops above the composer, and
 *   paints under menus and tooltips.
 *
 * Wiring split: app.tsx owns the open state (per-session, see
 * `useSessionInfoCardVisibility`), ChatView picks the seat and supplies the panel
 * tabs + surface callbacks, and this module reads only what the daemon already
 * exposes — `session.contextUsage` for the model, `git.numstat` for the diff
 * totals, `connectors.list` for the MCP servers, and the shared extension
 * registry for running plugins.
 *
 * The connectors and plugins readouts are the session's only entry points for
 * those two choices: the composer carries no second copy. Subagent and todo
 * rows are readouts too — they open the trajectory surface instead of
 * duplicating its timeline.
 */

import type { RpcClient } from "@musepi/client-core";
import { fractionPercent, ProgressMeter, SlidingNumber, type TranslationKey, t, useLocale } from "@musepi/client-core";
import { formatLocalAgentModelLabel } from "@musepi/client-core/src/lib/acp-model-variants";
import { copyToClipboard, openExternalUrl } from "@musepi/client-core/src/lib/electron";
import { fmtCost, fmtDuration } from "@musepi/client-core/src/lib/format";
import { requestGitRoot } from "@musepi/client-core/src/lib/git-root";
import {
	type GitFileStats,
	type GitStatusFile,
	type GitStatusView,
	onGitStatusChanged,
	readGitStatusCached,
} from "@musepi/client-core/src/lib/git-status-cache";
import {
	CARD_GUTTER_PX as CARD_GUTTER_PX_METRIC,
	PANEL_RAIL_WIDTH_PX as PANEL_RAIL_WIDTH_PX_METRIC,
	PANEL_WIDTH_PX as PANEL_WIDTH_METRIC,
} from "@musepi/client-core/src/lib/layout-metrics";
import type { PanelTab } from "@musepi/client-core/src/lib/panel-tabs";
import { pathBaseName } from "@musepi/client-core/src/lib/project-label";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import type { SessionLocalAgentInfo } from "@musepi/client-core/src/lib/session-engine-store";
import { SlotComponentHost, SlotComponentMount } from "@musepi/client-core/src/lib/slot-host-engine";
import {
	extensionDisplayName,
	useExtensionRegistry,
	useSlotComponentsByPrefix,
} from "@musepi/client-core/src/lib/slot-registry";
import {
	readHiddenSurfaces,
	SURFACE_HIDDEN_KEY,
	SURFACES,
	surfaceVisible,
} from "@musepi/client-core/src/lib/surfaces/registry";
import { useGitWatch } from "@musepi/client-core/src/lib/use-git-watch";
import { agentProgressFraction } from "@musepi/client-core/src/tool-render/tools/task";
import { ConnectorPanel, nextSelection, useConnectors } from "@musepi/client-ui-composer/src/composer/connector-panel";
import {
	SESSION_INFO_AGENTS_SLOT,
	SESSION_INFO_SLOT,
	SESSION_INFO_SLOT_PREFIX,
} from "@musepi/client-ui-conversation/client";
import { Icon, type IconName, Reveal, useFlipList, useFloatingMenu } from "@musepi/client-ui-primitives";
import type { SessionInfoPluginRow, SessionInfoSlotData } from "@musepi/client-ui-slots";
import type { ContextUsageProjection, SessionEntry, SubagentProgressPayload } from "@musepi/pi-wire";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/** One preference per session; the `musepi-gui-` prefix is the GUI's key rule. */
const SESSION_INFO_STORAGE_PREFIX = "musepi-gui-session-info-";

/**
 * Width the docked column reserves for itself, matching the right panel and the
 * status cards. gui-chat.css carries the same number for `.gui-session-info`;
 * the constant is what ChatView budgets against.
 */
export const SESSION_INFO_DOCK_WIDTH_PX = PANEL_WIDTH_METRIC;

/** Chat column width the dock must leave free so the overview card always
 *  yields BEFORE narrowing the fixed 820px centered reading column (820px
 *  content + 20px left/right px-5 gutters). */
const DOCK_MIN_CHAT_COLUMN_PX = 860;

/** Workspace card gutter, right rail and panel card width: the same numbers the
 *  stylesheets read from `styles/generated/layout-tokens.css`. */
const CARD_GUTTER_PX = CARD_GUTTER_PX_METRIC;
const RAIL_WIDTH_PX = PANEL_RAIL_WIDTH_PX_METRIC;
const PANEL_WIDTH_PX = PANEL_WIDTH_METRIC;

/** Panel footprint assumed when the panel has not reported its width yet. */
export const SESSION_INFO_PANEL_ROW_PX = PANEL_WIDTH_PX + CARD_GUTTER_PX * 2;

/**
 * Everything the shared row spends before the chat column sees a pixel: the
 * dock (288 + its gutters), the rail (44 + its gutters) and the folded right
 * panel's leftover gutter. Below this row width ChatView floats the tile
 * instead of docking it.
 */
export const SESSION_INFO_DOCK_MIN_ROW_PX =
	SESSION_INFO_DOCK_WIDTH_PX +
	CARD_GUTTER_PX * 2 +
	RAIL_WIDTH_PX +
	CARD_GUTTER_PX * 2 +
	CARD_GUTTER_PX +
	DOCK_MIN_CHAT_COLUMN_PX;

export interface SessionInfoSeatInput {
	/** Measured width of the shared workspace row; null before it is measured. */
	rowWidth: number | null;
	/** Panel footprint on that row (`panelRowWidth`), 0 while it is folded. */
	panelRowWidth: number;
	/** The panel is open and has an active tab (it renders something). */
	panelOpen: boolean;
	/** The session info preference for this session. */
	open: boolean;
	/** Focus mode hides both seats. */
	focusMode: boolean;
	/** The user asked for the float seat on a narrow row. */
	floatRequested: boolean;
	/** The open session's lane. A bot or room conversation has no workspace
	 *  to report (branch, files, diff), so the card has nothing to say. */
	lane?: "workbench" | "bot";
}

export interface SessionInfoSeat {
	/** Row still leaves the chat column a readable width with the dock. */
	roomy: boolean;
	/** ... and still fits the open panel beside that dock. */
	roomyBesidePanel: boolean;
	/** The dock is this row's seat: roomy, and either the panel is closed or
	 *  it fits beside the dock. Below that the column folds to 0 and the panel
	 *  takes the row; the card never changes seats for it. */
	dock: boolean;
	/** Narrow row: only the explicit reveal floats the card. */
	float: boolean;
	visible: boolean;
	/** The row is too narrow to dock at all (the float is the only seat). */
	narrow: boolean;
}

/**
 * Which seat the card takes on this row.
 *
 * Three width answers: the row must
 * leave the transcript a readable column with the dock, the same must hold
 * with the open panel beside it, and the dock only gives way when the second
 * fails. An unmeasured row docks nothing — treating "not measured yet" as wide
 * docked a 304px column into a 771px row and squeezed the transcript to 451px,
 * where tool cards wrapped one character per line.
 */
export function sessionInfoSeat(input: SessionInfoSeatInput): SessionInfoSeat {
	// In the bot lane the card is absent, not merely closed: its facts are about
	// a coding workspace, and offering a toggle onto an empty card is worse than
	// not offering it.
	if (input.lane === "bot") {
		return { roomy: false, roomyBesidePanel: false, dock: false, float: false, visible: false, narrow: true };
	}
	const rowWidth = input.rowWidth;
	const roomy = rowWidth !== null && rowWidth >= SESSION_INFO_DOCK_MIN_ROW_PX;
	const roomyBesidePanel =
		roomy && (!input.panelOpen || (rowWidth ?? 0) >= SESSION_INFO_DOCK_MIN_ROW_PX + input.panelRowWidth);
	const dock = roomy && (!input.panelOpen || roomyBesidePanel);
	const narrow = !dock;
	const float = input.open && !input.focusMode && narrow && input.floatRequested;
	const dockOpen = input.open && !input.focusMode && dock;
	return {
		roomy,
		roomyBesidePanel,
		dock,
		float,
		visible: dockOpen || float,
		narrow,
	};
}

/** Same cadence as the other working-tree readouts — they describe one tree. */
const POLL_MS = 15_000;

/** One root from `session.directories.list` (primary first). */
interface SessionDirectoryView {
	path: string;
	primary: boolean;
	exists: boolean;
}

type DirectoryStatus = "loading" | "ready" | "non-git" | "missing" | "error";

/** A changed file inside one root, flattened from staged/working/untracked. */
interface DirectoryFileRow {
	path: string;
	status: string;
	added: number;
	removed: number;
	binary: boolean;
}

interface DirectoryRow {
	path: string;
	primary: boolean;
	exists: boolean;
	state: DirectoryStatus;
	branch?: string | null;
	ahead?: number;
	behind?: number;
	files?: number;
	added?: number;
	removed?: number;
	fileRows?: DirectoryFileRow[];
}

/** Current-branch PR from `github.prStatus`. */
interface PrView {
	number: number;
	title: string;
	state: string;
	isDraft: boolean;
	url: string;
}

type UsageState = "loading" | "ready" | "error";
/** Session-hygiene actions the header menu runs against the daemon. */
type MaintenanceOp = "shake" | "fresh" | "clear";

function sessionInfoStorageKey(sessionId: string): string {
	return `${SESSION_INFO_STORAGE_PREFIX}${sessionId}`;
}

/** Stored preference, or null when this session never chose. */
function readSessionInfoPreference(sessionId: string | null): boolean | null {
	if (!sessionId) return null;
	try {
		const raw = localStorage.getItem(sessionInfoStorageKey(sessionId));
		if (raw === "1") return true;
		if (raw === "0") return false;
		return null;
	} catch {
		return null;
	}
}

function writeSessionInfoPreference(sessionId: string | null, open: boolean): void {
	if (!sessionId) return;
	try {
		localStorage.setItem(sessionInfoStorageKey(sessionId), open ? "1" : "0");
	} catch {
		/* Storage full / disabled — the card's visibility is cosmetic. */
	}
}

interface SessionInfoVisibility {
	open: boolean;
	toggle(): void;
}

/**
 * Per-session open state.
 *
 * The stored choice is the whole answer: opening the right panel no longer
 * hides the card (it keeps its dock seat beside the panel), so nothing here
 * reacts to the panel. A session that never chose starts open.
 */
export function useSessionInfoCardVisibility({ sessionId }: { sessionId: string | null }): SessionInfoVisibility {
	const [open, setOpen] = useState<boolean>(() => readSessionInfoPreference(sessionId) ?? true);

	useEffect(() => {
		setOpen(readSessionInfoPreference(sessionId) ?? true);
	}, [sessionId]);

	const toggle = useCallback((): void => {
		setOpen(current => {
			const next = !current;
			writeSessionInfoPreference(sessionId, next);
			return next;
		});
	}, [sessionId]);

	return { open, toggle };
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Flatten `git.status`'s three lists into one row per path. A path that is
 *  both staged and edited again keeps one row whose ± sums both sides. */
function buildDirectoryFileRows(status: GitStatusView): DirectoryFileRow[] {
	const byPath = new Map<string, DirectoryFileRow>();
	const staged = status.fileStats?.staged ?? {};
	const working = status.fileStats?.working ?? {};
	const add = (files: GitStatusFile[] | undefined, stats: Record<string, GitFileStats>): void => {
		for (const file of files ?? []) {
			const stat = stats[file.path];
			const existing = byPath.get(file.path);
			byPath.set(file.path, {
				path: file.path,
				status: existing?.status ?? file.status,
				added: (existing?.added ?? 0) + (stat?.added ?? 0),
				removed: (existing?.removed ?? 0) + (stat?.removed ?? 0),
				binary: (existing?.binary ?? false) || stat?.binary === true,
			});
		}
	};
	add(status.staged, staged);
	add(status.unstaged, working);
	add(status.untracked, working);
	return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/** A subagent still producing progress (vs. a finished one). */
const isLiveAgent = (p: SubagentProgressPayload): boolean =>
	p.progress.status === "pending" || p.progress.status === "running";

/** Live but parked on a user decision — it cannot move until the human answers. */
const isAwaitingApproval = (p: SubagentProgressPayload): boolean => p.progress.awaitingApproval === true;

/** Latest todo-tool snapshot from the transcript (result details carry
 *  `{ phases: [{ name, tasks: [{ content, status }] }] }`). Returns null
 *  when the session has no todo board yet. */
function latestTodo(entries: readonly SessionEntry[]): { done: number; total: number; current: string | null } | null {
	for (let i = entries.length - 1; i >= 0; i--) {
		const e = entries[i];
		if (e?.type !== "message") continue;
		const msg = e.message;
		if (msg.role !== "toolResult" || msg.toolName !== "todo" || msg.isError) continue;
		const phases = (msg.details as { phases?: unknown } | null)?.phases;
		if (!Array.isArray(phases)) continue;
		let total = 0;
		let done = 0;
		let current: string | null = null;
		for (const phase of phases) {
			if (!phase || typeof phase !== "object") continue;
			const tasks = (phase as { tasks?: unknown }).tasks;
			if (!Array.isArray(tasks)) continue;
			for (const task of tasks) {
				if (!task || typeof task !== "object") continue;
				const { content, status } = task as { content?: unknown; status?: unknown };
				if (typeof content !== "string") continue;
				total++;
				if (status === "completed") done++;
				else if (status === "in_progress" && current === null) current = content;
			}
		}
		if (total > 0) return { done, total, current };
	}
	return null;
}

/** Collapsible card section — same disclosure language as the plugins row. */
function InfoSection({
	title,
	trailing,
	children,
}: {
	title: string;
	trailing?: ReactNode;
	children: ReactNode;
}): ReactNode {
	const [open, setOpen] = useState(true);
	return (
		<section className="gui-session-info-section">
			<button
				type="button"
				className="gui-session-info-section-head"
				aria-expanded={open}
				onClick={() => setOpen(value => !value)}
			>
				<span className="gui-session-info-section-label">{title}</span>
				{trailing}
				<Icon
					name="arrow-down-s"
					className={`gui-session-info-chev${open ? "" : " gui-session-info-chev--closed"}`}
				/>
			</button>
			<Reveal open={open}>{children}</Reveal>
		</section>
	);
}

interface SessionInfoCardProps {
	sessionId: string | null;
	rpc: RpcClient | null;
	/** Working tree the diff totals describe. */
	cwd?: string | null;
	/** Session title; falls back to the untitled-session copy. */
	title?: string | null;
	/** Host-computed `contextUsage` projection (the model readout). */
	contextUsage?: ContextUsageProjection | null;
	/** Active local/ACP runtime metadata when this session is non-native. */
	localAgent?: SessionLocalAgentInfo | null;
	/** Open panel tabs, in strip order. */
	tabs: readonly PanelTab[];
	activeTabId?: string | null;
	/** Subagent progress keyed by agent id; ended agents stay in the map. */
	progress?: ReadonlyMap<string, SubagentProgressPayload> | null;
	/** Transcript entries, read for the latest todo-board snapshot. */
	entries?: readonly SessionEntry[];
	/** Whether the session is working — keeps an unfinished todo board visible
	 *  while every task is still pending. */
	working?: boolean;
	/** Seat: a docked column or the floating card. ChatView picks it (measured
	 *  row width + the explicit narrow-row reveal); the tile itself only paints
	 *  the difference. */
	mode?: "dock" | "float";
	/** Float only: px from the chat body's top. The header row floats over that
	 *  box, so the default starts the card below it. */
	top?: number;
	/**
	 * Float only: px the card's cap must leave at the bottom for the composer.
	 *
	 * The composer is `position: absolute; bottom: 0` over the transcript, so it
	 * owns no flow space and the card's box would otherwise run to the column's
	 * bottom and be painted under it. The host measures the composer zone and
	 * passes it here: the card is a SIBLING of the element that publishes
	 * `--chat-composer-inset`, so a reader registration cannot reach it.
	 */
	bottomInset?: number;
	/** Playing the exit animation; the host unmounts the card afterwards. */
	closing?: boolean;
	onSelectTab?(id: string): void;
	onOpenSurface?(id: string): void;
	/** Open the settings pane at a section — the connector section's
	 *  manage entry passes "mcp". */
	onOpenSettings?(section?: string): void;
	/** The daemon rewrote persisted entries in place (context shake), so the
	 *  rendered transcript is now stale and needs a fresh snapshot. */
	onSessionRewritten?(): void;
	/** Open a session artifact (the shake recovery snapshot) in the host's
	 *  read-only preview. Absent ⇒ the removed-content link stays hidden. */
	onOpenArtifact?(id: string): void;
}

export function SessionInfoCard({
	sessionId,
	rpc,
	cwd,
	title,
	contextUsage = null,
	localAgent = null,
	tabs,
	activeTabId = null,
	progress = null,
	entries = [],
	working = false,
	mode = "float",
	top = 44,
	bottomInset = 0,
	closing = false,
	onSelectTab,
	onOpenSurface,
	onOpenSettings,
	onSessionRewritten,
	onOpenArtifact,
}: SessionInfoCardProps): ReactNode {
	// The model readout comes from the same host projection as the composer
	// ring, the Context tab and the Agent tab; for local/ACP runtimes prefer
	// the concrete runtime + model name over the synthetic `local/<engine>` id.
	const model = localAgent
		? formatLocalAgentModelLabel(localAgent, t("agents.botEngineCliDefault"))
		: (contextUsage?.model ?? null);
	const modelTitle = localAgent
		? [localAgent.route, contextUsage?.model].filter(Boolean).join(" · ")
		: (model ?? undefined);
	const usageState: UsageState = contextUsage ? "ready" : "loading";
	const [prewalkInfo, setPrewalkInfo] = useState<{ enabled: boolean; targetLabel: string | null } | null>(null);
	const [pr, setPr] = useState<PrView | null>(null);
	useEffect(() => {
		if (!rpc || !sessionId || localAgent) {
			setPrewalkInfo(null);
			return;
		}
		let alive = true;
		void rpc
			.request<{
				prewalk?: {
					enabled?: boolean;
					target?: { id?: string; name?: string } | null;
				};
			}>("session.modes", { sessionId })
			.then(res => {
				if (!alive) return;
				const pw = res?.prewalk;
				const enabled = pw?.enabled === true || Boolean(pw?.target?.id);
				setPrewalkInfo({
					enabled,
					targetLabel: pw?.target?.name || pw?.target?.id || null,
				});
			})
			.catch(() => {
				if (alive) setPrewalkInfo(null);
			});
		return () => {
			alive = false;
		};
	}, [rpc, sessionId, localAgent, working]);
	const [directories, setDirectories] = useState<DirectoryRow[]>([]);
	// Per-root disclosure. The primary root starts open (it is the session's
	// own tree); additional roots start folded so a many-root project stays
	// glanceable. `openDirs` wins once the user toggles a row.
	const [openDirs, setOpenDirs] = useState<Record<string, boolean>>({});
	useGitWatch(rpc, [cwd ?? "", ...directories.map(directory => directory.path)]);
	const [directoryReload, setDirectoryReload] = useState(0);
	const [reloadToken, setReloadToken] = useState(0);
	// A finished agent turn is the natural refresh point; there is no timer.
	const previousWorking = useRef(working);
	useEffect(() => {
		if (previousWorking.current && !working) setDirectoryReload(token => token + 1);
		previousWorking.current = working;
	}, [working]);

	useEffect(() => {
		if (!rpc || !sessionId) return;
		let alive = true;
		const load = async (): Promise<void> => {
			try {
				const result = cwd ? await rpc.request<{ pr?: PrView | null }>("github.prStatus", { cwd }) : null;
				if (alive) setPr(result?.pr ?? null);
			} catch {
				if (alive) setPr(null);
			}
		};
		void load();
		// The same rule the directory readouts and the resource section follow: a
		// hidden window has no pixel to update, so the tick is skipped; coming
		// back samples once instead of waiting out the interval.
		const timer = setInterval(() => {
			if (!document.hidden) void load();
		}, POLL_MS);
		const onVisible = (): void => {
			if (!document.hidden) void load();
		};
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			alive = false;
			clearInterval(timer);
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [rpc, sessionId, cwd]);

	// Project directories: the primary root and every added source use the same
	// row — branch, file count and ± totals, with the primary carrying a badge.
	// A non-Git source is a state, not an error.
	useEffect(() => {
		if (!rpc || !sessionId) {
			setDirectories([]);
			return;
		}
		let alive = true;
		const load = async (): Promise<void> => {
			const list = await rpc
				.request<{ directories?: SessionDirectoryView[] }>("session.directories.list", { sessionId })
				.catch(() => null);
			const rows = list?.directories ?? [];
			// Older daemons answer without the primary; the session cwd is still
			// the one root the card must show.
			const roots =
				rows.some(directory => directory.primary) || !cwd
					? rows
					: [{ path: cwd, primary: true, exists: true }, ...rows];
			const statuses: DirectoryRow[] = [];
			// Four at a time: a project with many roots must not fan out one
			// `git status` per directory in a single burst.
			for (let index = 0; index < roots.length; index += 4) {
				statuses.push(
					...(await Promise.all(
						roots.slice(index, index + 4).map(async (directory): Promise<DirectoryRow> => {
							const base = {
								path: directory.path,
								primary: directory.primary,
								exists: directory.exists,
							};
							if (!directory.exists) return { ...base, state: "missing" };
							try {
								const status = await readGitStatusCached(rpc, directory.path, { ttlMs: 30_000 });
								if (!status || status.error) {
									return {
										...base,
										state: status?.error === "not a git repository" ? "non-git" : "error",
									};
								}
								const fileRows = buildDirectoryFileRows(status);
								return {
									...base,
									state: "ready",
									branch: status.branch ?? null,
									ahead: status.ahead ?? 0,
									behind: status.behind ?? 0,
									files: fileRows.length,
									added: status.added ?? 0,
									removed: status.deleted ?? 0,
									fileRows,
								};
							} catch {
								return { ...base, state: "error" };
							}
						}),
					)),
				);
			}
			if (alive) setDirectories(statuses);
		};
		void load();
		// No timer: refresh on the events that actually change the answer.
		// The 15s cache still collapses a burst (focus + turn end + stage) into
		// one request per root.
		const refresh = (): void => {
			if (!document.hidden) void load();
		};
		window.addEventListener("focus", refresh);
		document.addEventListener("visibilitychange", refresh);
		const offStatusChanged = onGitStatusChanged(refresh);
		return () => {
			alive = false;
			window.removeEventListener("focus", refresh);
			document.removeEventListener("visibilitychange", refresh);
			offStatusChanged();
		};
	}, [rpc, sessionId, cwd, reloadToken, directoryReload]);

	// A hidden-surface edit in another part of the GUI arrives as a storage event;
	// re-reading on it keeps 「可打开」 honest without polling.
	const [hiddenSurfaces, setHiddenSurfaces] = useState<readonly string[]>(readHiddenSurfaces);
	useEffect(() => {
		const onStorage = (event: StorageEvent): void => {
			if (event.key === SURFACE_HIDDEN_KEY) setHiddenSurfaces(readHiddenSurfaces());
		};
		window.addEventListener("storage", onStorage);
		return () => window.removeEventListener("storage", onStorage);
	}, []);

	// ── Connectors (MCP): which servers this session may use ────────────────
	// The panel below is the single picker; `useConnectors` owns the write-back
	// (`connectors.setSelected`) and the draft-to-live pending handoff.
	const {
		snapshot: connectorSnapshot,
		loadFailed: connectorsLoadFailed,
		setSelection: setConnectorSelection,
	} = useConnectors(rpc, sessionId, cwd);
	const connectorServers = connectorSnapshot?.servers ?? [];

	// ── Plugins: the shared extension registry the GUI's other hosts read ────
	// 分区组件(`chat.session-info.plugins`)与内置回退拿到的是同一份读数:
	// 卡片读注册表一次,counts 与 rows 都从这里出。
	const extensionRegistry = useExtensionRegistry(rpc);
	const locale = useLocale();
	const pluginEntries = useMemo(
		() =>
			(extensionRegistry?.extensions ?? []).filter(
				entry => entry.kind === "plugin-module" || entry.kind === "extension-module",
			),
		[extensionRegistry],
	);
	const extraSections = useSlotComponentsByPrefix(rpc, SESSION_INFO_SLOT_PREFIX).filter(
		item => item.slot !== SESSION_INFO_SLOT && item.slot !== SESSION_INFO_AGENTS_SLOT,
	);

	const sessionInfoPlugins = useMemo(() => {
		const rows: SessionInfoPluginRow[] = pluginEntries.map(entry => ({
			id: entry.id,
			// The same name the extension center shows in this UI language: the
			// card is a second surface for one inventory, not a second naming.
			label: extensionDisplayName(entry, locale),
			active: entry.state === "active",
		}));
		return { runningPlugins: rows.filter(row => row.active).length, pluginEntries: rows };
	}, [pluginEntries, locale]);

	// ── Subagents: live/ended split + per-agent elapsed timers ─────────────
	// A blocked agent leads the card: it is the one row that needs the human.
	// `sort` is stable, so rows within a state keep their wire order.
	const liveAgents = useMemo(
		() =>
			progress
				? [...progress.entries()]
						.filter(([, entry]) => isLiveAgent(entry))
						.sort(([, a], [, b]) => Number(isAwaitingApproval(b)) - Number(isAwaitingApproval(a)))
				: [],
		[progress],
	);
	const endedAgents = useMemo(
		() => (progress ? [...progress.entries()].filter(([, entry]) => !isLiveAgent(entry)) : []),
		[progress],
	);
	const [endedOpen, setEndedOpen] = useState(false);
	// Elapsed seconds per agent id, measured from first sighting in this mount
	// (the wire payload carries no start timestamp).
	const firstSeenRef = useRef<Map<string, number>>(new Map());
	const liveAgentsListRef = useRef<HTMLDivElement | null>(null);
	const liveAgentIds = useMemo(() => liveAgents.map(([id]) => id), [liveAgents]);
	useFlipList(liveAgentsListRef, liveAgentIds);
	const [tick, setTick] = useState(0);
	useEffect(() => {
		if (!progress || liveAgents.length === 0) return;
		const now = Date.now();
		for (const [id, entry] of progress) {
			if (isLiveAgent(entry) && !firstSeenRef.current.has(id)) firstSeenRef.current.set(id, now);
		}
		const timer = window.setInterval(() => setTick(value => value + 1), 1000);
		return () => window.clearInterval(timer);
	}, [progress, liveAgents.length]);
	const elapsed = useCallback((agentId: string): string => {
		const start = firstSeenRef.current.get(agentId);
		if (!start) return "";
		const seconds = Math.max(0, Math.floor((Date.now() - start) / 1000));
		return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
	}, []);

	// Read-only projection for the section seats: the host owns the fraction,
	// the elapsed clock and the trajectory callback, so a plugin section and
	// the built-in fallback render the same agent the same way. `tick` is a
	// dependency because the elapsed strings are time-based, not props.
	const sessionInfo = useMemo<SessionInfoSlotData>(() => {
		const rows = [
			...liveAgents.map(([id, entry]) => ({
				id,
				agent: entry.agent,
				task: entry.task,
				percent: fractionPercent(agentProgressFraction(entry.progress)),
				blocked: isAwaitingApproval(entry),
				elapsed: elapsed(id),
				durationMs: entry.progress.durationMs,
				cost: entry.progress.cost,
				ended: false,
			})),
			...endedAgents.map(([id, entry]) => ({
				id,
				agent: entry.agent,
				task: entry.task,
				percent: fractionPercent(agentProgressFraction(entry.progress)),
				blocked: false,
				elapsed: elapsed(id),
				durationMs: entry.progress.durationMs,
				cost: entry.progress.cost,
				ended: true,
			})),
		];
		return {
			...sessionInfoPlugins,
			agents: rows,
			openTrajectory: () => onOpenSurface?.("trajectory"),
		};
	}, [sessionInfoPlugins, liveAgents, endedAgents, elapsed, tick, onOpenSurface]);

	// ── Todo board progress ────────────────────────────────────────────────
	const todo = useMemo(() => latestTodo(entries), [entries]);
	// An unfinished board stays visible while the session works even before the
	// first task flips to in_progress; a finished board drops out of the card.
	const showTodo = Boolean(todo && (todo.current || working) && todo.done < todo.total);

	const openSurfaces = useMemo(() => new Set(tabs.map(item => item.surface)), [tabs]);
	const surfaces = useMemo(() => {
		const hidden = new Set(hiddenSurfaces);
		return SURFACES.filter(
			// Tertiary surfaces are tab hosts (an agent's session), not launchers.
			surface =>
				surface.group !== "tertiary" &&
				!hidden.has(surface.id) &&
				surfaceVisible(surface, { rpc, sessionId, cwd: cwd ?? undefined, openSurfaces }),
		);
	}, [rpc, sessionId, cwd, openSurfaces, hiddenSurfaces]);

	const sessionTitle = title?.trim() || t("general.sessionInfoUntitled");

	const retry = useCallback((): void => setReloadToken(token => token + 1), []);

	// ── Header overflow menu: copy workspace path + session maintenance ─────
	// Low-frequency actions live with the session's metadata instead of the
	// context panel: shaking context / resetting the provider stream / clearing
	// the session are hygiene verbs, not context-usage readouts. The clear verb
	// asks first (destructive); busy state blocks a second run, and the outcome
	// lands in the status line under the header.
	const [menuOpen, setMenuOpen] = useState(false);
	const [maintenanceBusy, setMaintenanceBusy] = useState<MaintenanceOp | null>(null);
	const [actionStatus, setActionStatus] = useState<{
		text: string;
		error: boolean;
		/** Shake recovery snapshot, when this action produced one. */
		artifact?: string;
	} | null>(null);
	const { anchorRef: menuAnchorRef, renderMenu } = useFloatingMenu(menuOpen, setMenuOpen, { align: "right" });
	const { confirm } = useConfirm();

	const copyWorkspacePath = async (): Promise<void> => {
		if (!cwd) return;
		const copied = await copyToClipboard(cwd);
		setActionStatus({
			text: copied ? t("general.workspacePathCopied") : t("general.copyFailed"),
			error: !copied,
		});
	};

	const runMaintenance = async (op: MaintenanceOp): Promise<void> => {
		if (!rpc || !sessionId || maintenanceBusy) return;
		if (op === "clear" && !(await confirm(t("sessionInfo.confirmClearContext"), undefined, { destructive: true })))
			return;
		setMaintenanceBusy(op);
		setActionStatus(null);
		try {
			if (op === "shake") {
				const result = await rpc.request<{
					toolResultsDropped: number;
					blocksDropped: number;
					imagesDropped?: number;
					tokensFreed: number;
					artifactId?: string;
				}>("session.shake", { sessionId, mode: "elide" });
				const dropped = result.toolResultsDropped + result.blocksDropped + (result.imagesDropped ?? 0);
				setActionStatus({
					text:
						dropped === 0
							? t("sessionInfo.maintenanceNothingToDo")
							: t("tools.shakeResultBlocksTokensWithDroppedWithTokens", {
									dropped: result.toolResultsDropped,
									tokens: result.tokensFreed,
								}),
					error: false,
					artifact: result.artifactId,
				});
				// The daemon rewrote persisted entries in place and ships no
				// entry event for it: re-read the transcript or the cards keep
				// showing the pre-shake tool output.
				if (dropped > 0) onSessionRewritten?.();
			} else if (op === "fresh") {
				const result = await rpc.request<{ closedProviderSessions: number }>("session.fresh", { sessionId });
				setActionStatus({
					text: t("tools.freshResultSessionsWithClosed", { closed: result.closedProviderSessions }),
					error: false,
				});
			} else {
				const result = await rpc.request<{ droppedCount: number }>("session.resetContext", { sessionId });
				setActionStatus({
					text: t("tools.clearResultMessagesWithDropped", { dropped: result.droppedCount }),
					error: false,
				});
			}
		} catch (err) {
			setActionStatus({ text: errorText(err), error: true });
		} finally {
			setMaintenanceBusy(null);
		}
	};

	// `fresh`/`clear` behave as no-ops while a turn streams (the daemon refuses
	// mid-turn and reports zero), so the menu blocks them up front instead of
	// showing a success that changed nothing. `shake` rewrites persisted history
	// and has no undo, so holding it to idle too keeps one rule for the group.
	const maintenanceBlocked = maintenanceBusy !== null || working;
	const maintenanceItem = (op: MaintenanceOp, icon: IconName, label: string, hint: string): ReactNode => (
		<button
			type="button"
			className={`gui-context-item${op === "clear" ? " gui-context-item--danger" : ""}`}
			role="menuitem"
			disabled={maintenanceBlocked}
			/* The consequence stays in the tooltip: a permanent second line under
			 * every row turns a four-item menu into a paragraph. */
			title={working ? t("sessionInfo.maintenanceBusy") : hint}
			onClick={() => {
				setMenuOpen(false);
				void runMaintenance(op);
			}}
		>
			<Icon name={icon} className="h-3.5 w-3.5" />
			<span className="min-w-0 flex-1 truncate">{label}</span>
		</button>
	);

	const floating = mode === "float";
	return (
		<aside
			className={`gui-session-info gui-session-info--${mode}${closing ? " gui-session-info--closing" : ""}`}
			role="region"
			aria-label={t("sessionInfo.title")}
			data-mode={mode}
			/* Float geometry only: the dock is an in-flow flex column whose box
			 * and scroll come from CSS. Inline top on the dock would fight the
			 * card gutter and detach it from the column it shares with the chat. */
			style={
				floating
					? {
							top: `${top}px`,
							maxHeight: `calc(100% - ${top}px - ${bottomInset}px - 12px)`,
						}
					: undefined
			}
		>
			<header className="gui-session-info-head">
				<Icon name="information" className="gui-session-info-head-icon" />
				<span className="gui-session-info-title" title={sessionTitle}>
					{sessionTitle}
				</span>
				<button
					ref={menuAnchorRef}
					type="button"
					className="gui-session-info-more"
					title={t("tools.more")}
					aria-label={t("tools.more")}
					aria-haspopup="menu"
					aria-expanded={menuOpen}
					onClick={() => setMenuOpen(value => !value)}
				>
					<Icon name="more" className="h-3.5 w-3.5" />
				</button>
			</header>
			{renderMenu(
				<div className="gui-context-menu" role="menu" aria-label={t("tools.more")}>
					<button
						type="button"
						className="gui-context-item"
						role="menuitem"
						disabled={!cwd}
						onClick={() => {
							setMenuOpen(false);
							void copyWorkspacePath();
						}}
					>
						<Icon name="clipboard" className="h-3.5 w-3.5" />
						<span className="min-w-0 flex-1 truncate">{t("general.copyWorkspacePath")}</span>
					</button>
					<button
						type="button"
						className="gui-context-item"
						role="menuitem"
						disabled={maintenanceBlocked || !onSessionRewritten}
						onClick={() => {
							setMenuOpen(false);
							onSessionRewritten?.();
						}}
					>
						<Icon name="restart" className="h-3.5 w-3.5" />
						<span className="min-w-0 flex-1 truncate">{t("sessionInfo.reloadTranscript")}</span>
					</button>
					<div className="gui-context-divider" role="separator" />
					{maintenanceItem(
						"shake",
						"scissors",
						t("sessionInfo.maintenanceShake"),
						t("sessionInfo.maintenanceShakeHint"),
					)}
					{maintenanceItem(
						"fresh",
						"restart",
						t("sessionInfo.maintenanceFresh"),
						t("sessionInfo.maintenanceFreshHint"),
					)}
					{maintenanceItem(
						"clear",
						"delete-bin",
						t("sessionInfo.maintenanceClear"),
						t("sessionInfo.maintenanceClearHint"),
					)}
				</div>,
			)}
			{maintenanceBusy !== null ? (
				<p className="gui-session-info-note gui-session-info-note--busy" role="status">
					<Icon name="loader-4" className="h-3 w-3 animate-spin" />
					<span>
						{maintenanceBusy === "shake"
							? t("sessionInfo.maintenanceShake")
							: maintenanceBusy === "fresh"
								? t("sessionInfo.maintenanceFresh")
								: t("sessionInfo.maintenanceClear")}
					</span>
				</p>
			) : actionStatus ? (
				<p
					className="gui-session-info-note"
					data-state={actionStatus.error ? "error" : undefined}
					role={actionStatus.error ? "alert" : "status"}
				>
					<span>{actionStatus.text}</span>
					{actionStatus.artifact && onOpenArtifact ? (
						<button
							type="button"
							className="gui-session-info-link"
							onClick={() => onOpenArtifact(actionStatus.artifact!)}
						>
							{t("sessionInfo.viewRemovedContent")}
						</button>
					) : null}
				</p>
			) : null}

			<div className="gui-session-info-model" data-state={usageState} title={modelTitle}>
				<Icon name="ai-agent" className="gui-session-info-row-icon" />
				<span className="gui-session-info-row-label">{t("sessionInfo.model")}</span>
				<span className="gui-session-info-model-value">
					{model ?? (usageState === "loading" ? t("sessionInfo.loading") : t("sessionInfo.unavailable"))}
				</span>
				{prewalkInfo?.enabled && !localAgent ? (
					<span
						className="gui-session-info-orchestrator-pill"
						title={
							prewalkInfo.targetLabel
								? `编排模式：规划当前模型 → 执行 @smol · ${prewalkInfo.targetLabel}`
								: "编排模式已开启"
						}
					>
						<Icon name="git-branch" className="gui-session-info-orchestrator-icon" />
						<span>编排</span>
					</span>
				) : null}
			</div>
			{prewalkInfo?.enabled && !localAgent ? (
				<div
					className="gui-session-info-orchestrator-route"
					title={prewalkInfo.targetLabel ? `执行模型：@smol · ${prewalkInfo.targetLabel}` : "执行模型：@smol"}
				>
					<span className="gui-session-info-row-label">执行</span>
					<code className="gui-session-info-orchestrator-role">@smol</code>
					{prewalkInfo.targetLabel ? (
						<span className="gui-session-info-model-value">· {prewalkInfo.targetLabel}</span>
					) : null}
				</div>
			) : null}

			<section className="gui-session-info-changes">
				<div className="gui-session-info-section-label">{t("sessionInfo.projectDirectories")}</div>
				{directories.length === 0 ? (
					<p className="gui-session-info-note">{t("sessionInfo.loading")}</p>
				) : (
					directories.map(directory => {
						const open = openDirs[directory.path] ?? directory.primary;
						const collapsible = directory.state === "ready" || directory.state === "error";
						const openGit = (): void => {
							requestGitRoot(directory.path);
							onOpenSurface?.("git");
						};
						const summary =
							directory.state === "ready"
								? t("general.changesFileCount", { count: directory.files ?? 0 })
								: directory.state === "non-git"
									? t("general.notGitDirectory")
									: directory.state === "missing"
										? t("sessionInfo.directoryMissing")
										: directory.state === "loading"
											? t("sessionInfo.loading")
											: t("sessionInfo.unavailable");
						const fileRows = directory.fileRows ?? [];
						const visibleFiles = fileRows.slice(0, 6);
						return (
							<div key={directory.path} className="gui-session-info-dir-block" data-state={directory.state}>
								<button
									type="button"
									className="gui-session-info-dir"
									data-state={directory.state}
									title={directory.path}
									aria-expanded={collapsible ? open : undefined}
									onClick={() => {
										if (!collapsible) return;
										setOpenDirs(current => ({ ...current, [directory.path]: !open }));
									}}
								>
									{collapsible ? (
										<Icon
											name="arrow-down-s"
											className={`gui-session-info-chev${open ? "" : " gui-session-info-chev--closed"}`}
										/>
									) : (
										<span className="gui-session-info-chev-spacer" />
									)}
									<Icon name="folder" className="gui-session-info-row-icon" />
									<span className="gui-session-info-dir-name">{pathBaseName(directory.path)}</span>
									{directory.primary ? (
										<span className="gui-session-info-dir-badge">{t("sessionInfo.primaryDirectory")}</span>
									) : null}
									<span className="gui-session-info-dir-status">{summary}</span>
									{directory.state === "ready" ? (
										<span className="gui-session-info-dir-nums">
											<span className="gui-session-info-num-add">
												+<SlidingNumber value={directory.added ?? 0} />
											</span>
											<span className="gui-session-info-num-del">
												−<SlidingNumber value={directory.removed ?? 0} />
											</span>
										</span>
									) : null}
								</button>
								{directory.state === "error" ? (
									<button type="button" className="gui-session-info-dir-retry" onClick={retry}>
										{t("sessionInfo.retry")}
									</button>
								) : null}
								{collapsible ? (
									<Reveal open={open}>
										<div className="gui-session-info-dir-body">
											<div className="gui-session-info-dir-branch">
												<Icon name="git-branch" className="gui-session-info-row-icon" />
												<span className="gui-session-info-dir-branch-name">
													{directory.branch ?? t("sessionInfo.unavailable")}
												</span>
												{(directory.ahead ?? 0) > 0 ? (
													<span className="gui-session-info-dir-track">↑{directory.ahead}</span>
												) : null}
												{(directory.behind ?? 0) > 0 ? (
													<span className="gui-session-info-dir-track">↓{directory.behind}</span>
												) : null}
											</div>
											{visibleFiles.length > 0 ? (
												<ul className="gui-session-info-dir-files">
													{visibleFiles.map(file => (
														<li key={file.path}>
															<button
																type="button"
																className="gui-session-info-file"
																title={file.path}
																onClick={openGit}
															>
																<span
																	className="gui-session-info-file-status"
																	data-status={file.status}
																>
																	{file.status}
																</span>
																<span className="gui-session-info-file-path">{file.path}</span>
																{!file.binary && (file.added > 0 || file.removed > 0) ? (
																	<span className="gui-session-info-dir-nums">
																		<span className="gui-session-info-num-add">
																			+<SlidingNumber value={file.added} />
																		</span>
																		<span className="gui-session-info-num-del">
																			−<SlidingNumber value={file.removed} />
																		</span>
																	</span>
																) : null}
															</button>
														</li>
													))}
												</ul>
											) : (
												<p className="gui-session-info-note">{t("general.sessionInfoNoChanges")}</p>
											)}
											{fileRows.length > visibleFiles.length ? (
												<button type="button" className="gui-session-info-fold" onClick={openGit}>
													{t("sessionInfo.moreFiles", { count: fileRows.length - visibleFiles.length })}
												</button>
											) : null}
											<button type="button" className="gui-session-info-dir-open" onClick={openGit}>
												{t("sessionInfo.openChanges")}
											</button>
										</div>
									</Reveal>
								) : null}
							</div>
						);
					})
				)}
			</section>

			{pr ? (
				<button
					type="button"
					className="gui-session-info-pr"
					title={pr.title}
					onClick={() => void openExternalUrl(pr.url)}
				>
					<Icon name="git-pull-request" className="gui-session-info-row-icon" />
					<span className="gui-session-info-item-label">{t("general.prNumber", { number: pr.number })}</span>
					<span className="gui-session-info-count">
						{pr.isDraft
							? t("general.prDraft")
							: pr.state.toLowerCase() === "merged"
								? t("general.prStateMerged")
								: pr.state.toLowerCase() === "closed"
									? t("general.prStateClosed")
									: t("general.prStateOpen")}
					</span>
				</button>
			) : null}

			{liveAgents.length > 0 || endedAgents.length > 0 ? (
				<SlotComponentHost
					rpc={rpc}
					slot={SESSION_INFO_AGENTS_SLOT}
					sessionInfo={sessionInfo}
					fallback={
						<InfoSection
							title={t("general.agents")}
							trailing={
								liveAgents.length > 0 ? (
									<span className="gui-session-info-count gui-session-info-count--live">
										<SlidingNumber value={liveAgents.length} />
									</span>
								) : undefined
							}
						>
							<div ref={liveAgentsListRef} className="gui-session-info-agents">
								{liveAgents.map(([id, entry]) => {
									// Same fraction the TUI task card and the peer swarm card use,
									// so a row reads the same progress everywhere. Floored, capped
									// while running: the track never claims the agent is done.
									const pct = fractionPercent(agentProgressFraction(entry.progress));
									const blocked = isAwaitingApproval(entry);
									return (
										<button
											key={id}
											data-flip-key={id}
											type="button"
											className={`gui-session-info-agent${blocked ? " gui-session-info-agent--blocked" : ""}`}
											title={entry.task}
											onClick={() => onOpenSurface?.("trajectory")}
										>
											<Icon
												name={blocked ? "alert" : "loader-4"}
												className={`gui-session-info-row-icon${blocked ? "" : " gui-session-info-spin"}`}
											/>
											<span className="gui-session-info-item-label">
												{entry.agent}
												{entry.task ? ` · ${entry.task}` : ""}
											</span>
											{blocked ? (
												// A parked agent has no progress to plot; the state text
												// takes the track's place instead of freezing it.
												<span className="gui-session-info-agent-state">
													{t("sessionInfo.awaitingApproval")}
												</span>
											) : (
												<ProgressMeter
													className="gui-session-info-bar"
													value={pct}
													label={entry.agent}
													valueText={`${pct}%`}
												/>
											)}
											<span className="gui-session-info-elapsed">{elapsed(id)}</span>
											{entry.progress.cost > 0 ? (
												<span className="gui-session-info-elapsed">{fmtCost(entry.progress.cost)}</span>
											) : null}
										</button>
									);
								})}
								{endedAgents.length > 0 ? (
									<button
										type="button"
										className="gui-session-info-agent gui-session-info-agent--ended"
										aria-expanded={endedOpen}
										onClick={() => setEndedOpen(value => !value)}
									>
										<Icon
											name="arrow-down-s"
											className={`gui-session-info-chev${endedOpen ? "" : " gui-session-info-chev--closed"}`}
										/>
										<span className="gui-session-info-item-label">{t("general.ended")}</span>
										<span className="gui-session-info-count">{endedAgents.length}</span>
									</button>
								) : null}
								<Reveal open={endedOpen}>
									<ul className="gui-session-info-list">
										{endedAgents.map(([id, entry]) => (
											<li key={id}>
												<button
													type="button"
													className="gui-session-info-agent gui-session-info-agent--ended"
													title={entry.task}
													onClick={() => onOpenSurface?.("trajectory")}
												>
													<Icon name="check" className="gui-session-info-row-icon" />
													<span className="gui-session-info-item-label">{entry.agent}</span>
													<span className="gui-session-info-elapsed">
														{entry.progress.durationMs > 0
															? fmtDuration(entry.progress.durationMs)
															: elapsed(id)}
													</span>
													{entry.progress.cost > 0 ? (
														<span className="gui-session-info-elapsed">
															{fmtCost(entry.progress.cost)}
														</span>
													) : null}
												</button>
											</li>
										))}
									</ul>
								</Reveal>
							</div>
						</InfoSection>
					}
				/>
			) : null}

			{showTodo && todo ? (
				<InfoSection
					title={t("general.todoProgress")}
					trailing={<span className="gui-session-info-count">{`${todo.done}/${todo.total}`}</span>}
				>
					<button
						type="button"
						className="gui-session-info-agent"
						title={todo.current ?? undefined}
						onClick={() => onOpenSurface?.("trajectory")}
					>
						<Icon name="list-check-2" className="gui-session-info-row-icon" />
						<span className="gui-session-info-item-label">{todo.current ?? t("general.todoProgress")}</span>
					</button>
				</InfoSection>
			) : null}

			{/* 连接器分区始终渲染：没有配置任何 MCP 服务器时它不是空白，而是
			 * 「未连接连接器」+ 管理入口 —— 信息卡是会话侧唯一的连接器入口，
			 * 新用户必须先看到去哪里添加。 */}
			{connectorServers.length > 0 ? (
				<section className="gui-session-info-connectors">
					<ConnectorPanel
						collapsible
						snapshot={connectorSnapshot}
						loadFailed={connectorsLoadFailed}
						onToggleServer={name =>
							connectorSnapshot && setConnectorSelection(nextSelection(connectorSnapshot, name))
						}
						onToggleServers={names =>
							setConnectorSelection(names.length === connectorSnapshot?.servers.length ? null : names)
						}
						onSelectAll={() => setConnectorSelection([])}
						onUseAll={() => setConnectorSelection(null)}
						onManage={() => onOpenSettings?.("connectors")}
					/>
				</section>
			) : (
				<section className="gui-session-info-connectors gui-session-info-connectors--empty flex flex-col gap-1">
					<div className="gui-session-info-section-label">{t("tools.connectorsPanelTitle")}</div>
					<button
						type="button"
						className="gui-connector-link gui-session-info-manage-connectors self-start"
						onClick={() => onOpenSettings?.("connectors")}
					>
						{t("settings.connectors")}
					</button>
				</section>
			)}

			{/* 「插件」分区是 Cordis 贡献点(chat.session-info.plugins):插件停用或
			 *  编译失败时分区不渲染(不占座位、也不出错误脸),卡片其余分区照常。
			 *  fallback={null} 只为让宿主过滤掉编译失败的条目后渲染空。 */}
			{pluginEntries.length > 0 ? (
				<SlotComponentHost
					rpc={rpc}
					slot={SESSION_INFO_SLOT}
					sessionId={sessionId}
					sessionInfo={sessionInfo}
					fallback={null}
				/>
			) : null}

			{/* Any other `chat.session-info.<id>` contribution lands here as its own
			 *  partition, so a plugin can add a card section without a host change.
			 *  `plugins` is excluded: it has the dedicated seat above. */}
			{extraSections.map(item => (
				<SlotComponentMount
					key={`${item.slot}:${item.extensionId}`}
					item={item}
					rpc={rpc}
					sessionId={sessionId}
					cwd={cwd ?? undefined}
					sessionInfo={sessionInfo}
				/>
			))}

			<section className="gui-session-info-tabs">
				<div className="gui-session-info-section-label">{t("general.sessionInfoOpenTabs")}</div>
				{tabs.length === 0 ? (
					<p className="gui-session-info-note gui-session-info-tabs-empty">{t("general.sessionInfoNoTabs")}</p>
				) : (
					<ul className="gui-session-info-list">
						{tabs.map(item => {
							const active = item.id === activeTabId;
							return (
								<li key={item.id}>
									<button
										type="button"
										className={`gui-session-info-item${active ? " gui-session-info-item--active" : ""}`}
										title={item.label}
										aria-current={active ? "true" : undefined}
										onClick={() => onSelectTab?.(item.id)}
									>
										<Icon name={surfaceIcon(item.surface)} className="gui-session-info-row-icon" />
										<span className="gui-session-info-item-label">{item.label}</span>
									</button>
								</li>
							);
						})}
					</ul>
				)}
			</section>

			<section className="gui-session-info-surfaces">
				<div className="gui-session-info-section-label">{t("general.sessionInfoSurfaces")}</div>
				<div className="gui-session-info-surface-grid">
					{surfaces.map(surface => (
						<button
							key={surface.id}
							type="button"
							className="gui-session-info-surface"
							title={t(surface.label as TranslationKey)}
							onClick={() => onOpenSurface?.(surface.id)}
						>
							<Icon name={surface.icon as IconName} className="gui-session-info-row-icon" />
							<span className="gui-session-info-surface-label">{t(surface.label as TranslationKey)}</span>
						</button>
					))}
				</div>
			</section>
		</aside>
	);
}

/** Tab icons come from the surface registry; extension tabs get a generic glyph. */
function surfaceIcon(surface: string): IconName {
	const descriptor = SURFACES.find(entry => entry.id === surface);
	return (descriptor?.icon ?? "stack") as IconName;
}
