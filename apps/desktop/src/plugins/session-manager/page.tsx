import type { RpcClient, TranslationKey } from "@musepi/client-core";
import {
	Segmented,
	type SegmentedOption,
	SESSION_OUTCOME_LABEL_KEYS,
	t,
	useArchivedSessions,
} from "@musepi/client-core";
import { projectLabels } from "@musepi/client-core/src/lib/project-label";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import {
	Button,
	Checkbox,
	GuiSelect,
	Icon,
	IconSwap,
	InspectorCard,
	Reveal,
	SearchField,
	type SelectOption,
	StackedMeter,
	type StackedMeterSegment,
	StatTile,
} from "@musepi/client-ui-primitives";
import { Switch } from "@musepi/client-ui-settings-form";
import { hitText } from "@musepi/client-ui-settings-form/src/client/shared";
import { Layers, Users } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SessionStorageSection } from "../../components/SessionStorageSection";
import {
	CLEANUP_ACTION_KEY,
	CLEANUP_DAYS_KEY,
	CLEANUP_KEY,
	cleanupAction as readCleanupAction,
	cleanupCandidates,
	cleanupDays as readCleanupDays,
	cleanupEnabled as readCleanupEnabled,
	runCleanupOnce,
} from "../../lib/session-cleanup";
import {
	BOT_ALL,
	botOptions,
	buildSessionViews,
	clampPage,
	filterViews,
	formatSessionTime,
	laneCounts,
	type LaneFilter,
	laneOfRow,
	matchesSessionText,
	pageSlice,
	pageTotal,
	PROJECT_ALL,
	PROJECT_NONE,
	projectOptions,
	type SessionFilters,
	type SessionOutcome,
	type SessionSort,
	type SessionView,
	shortModelLabel,
	sortViews,
	type StatusFilter,
	toggleAll,
} from "./model";
import type { SessionLastPrompts, SessionListRow, SessionMessage, SessionSearchResult } from "./types";

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
	sessionId?: string | null;
	onOpenSession?: (arg: string) => void;
}

/**
 * Settings → 会话 (Cordis `settings.section` id `sessions`): lane-separated
 * session management for workbench, bot, and room conversations. Reads
 * `session.list` for rows, `session.lastPrompts` for one page of prompt
 * previews, `session.search` for cross-session message matches,
 * `history.messages` (plus one-shot `session.searchSeed` when unmaterialized)
 * for inline transcript previews, and `session.delete` for permanent removal.
 */

type SortOptionValue = "updatedAt:desc" | "updatedAt:asc" | "title:asc" | "messageCount:desc";

const STATUS_LABEL: Record<SessionOutcome, TranslationKey> = SESSION_OUTCOME_LABEL_KEYS;

const STATUS_DOT: Record<SessionOutcome, string> = {
	complete: "bg-[var(--color-success)]",
	interrupted: "bg-[var(--color-warning)]",
	aborted: "bg-[var(--color-text-faint)]",
	error: "bg-[var(--color-danger)]",
	pending: "bg-[var(--color-accent)]",
	unknown: "bg-[var(--color-text-faint)]",
};

const STATUS_OPTIONS: Array<{ value: StatusFilter; label: TranslationKey }> = [
	{ value: "all", label: "settings.sessionManager.allStatuses" },
	{ value: "running", label: "settings.inProgress" },
	{ value: "completed", label: "settings.sessionManager.statusFinished" },
	{ value: "archived", label: "settings.archived" },
];

const DAY_OPTIONS: Array<{ value: string; label: TranslationKey }> = [
	{ value: "0", label: "settings.sessionManager.anyTime" },
	{ value: "1", label: "settings.sessionManager.last24Hours" },
	{ value: "7", label: "settings.sessionManager.last7Days" },
	{ value: "30", label: "settings.sessionManager.last30Days" },
	{ value: "90", label: "settings.sessionManager.last90Days" },
];

const SORT_OPTIONS: Array<{ value: SortOptionValue; label: TranslationKey; sort: SessionSort }> = [
	{ value: "updatedAt:desc", label: "settings.sessionManager.sortNewest", sort: { key: "updatedAt", dir: "desc" } },
	{ value: "updatedAt:asc", label: "settings.sessionManager.sortOldest", sort: { key: "updatedAt", dir: "asc" } },
	{ value: "title:asc", label: "settings.sessionManager.sortTitle", sort: { key: "title", dir: "asc" } },
	{
		value: "messageCount:desc",
		label: "settings.sessionManager.sortMessages",
		sort: { key: "messageCount", dir: "desc" },
	},
];

const DETAIL_SCOPE_OPTIONS: Array<{ value: "matches" | "all"; label: TranslationKey }> = [
	{ value: "matches", label: "settings.sessionManager.onlyMatches" },
	{ value: "all", label: "settings.sessionManager.allMessages" },
];

const DEFAULT_FILTERS: SessionFilters = {
	lane: "project",
	project: PROJECT_ALL,
	bot: BOT_ALL,
	status: "all",
	days: 0,
	query: "",
};

const MIN_SEARCH_CHARS = 2;
const SEARCH_LIMIT = 200;
const TRANSCRIPT_LIMIT = 200;
const CLAMP_CHARS = 1200;

const MIN_DAYS = 1;
const MAX_DAYS = 365;

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Collapse whitespace and replace raw image/attachment markers with short tags. */
function promptText(raw: string | undefined): string | null {
	if (raw === undefined) return null;
	const cleaned = hitText(raw)
		.replace(/\[Image\s*#\d+[^\]]*\]/gi, "[图片]")
		.replace(/\[Attachment\][^\s]*/gi, "[附件]")
		.replace(/\s+/g, " ")
		.trim();
	return cleaned.length > 0 ? cleaned : null;
}

function bySeq(a: SessionMessage, b: SessionMessage): number {
	return a.seq - b.seq;
}

function highlight(text: string, query: string): ReactNode {
	const term = query.trim();
	if (term.length === 0) return text;
	const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
	const nodes: ReactNode[] = [];
	let cursor = 0;
	for (const match of text.matchAll(pattern)) {
		const index = match.index ?? 0;
		if (index > cursor) nodes.push(text.slice(cursor, index));
		nodes.push(<mark key={`${index}:${match[0]}`}>{match[0]}</mark>);
		cursor = index + match[0].length;
	}
	if (cursor < text.length) nodes.push(text.slice(cursor));
	return nodes;
}

interface MessageRowProps {
	message: SessionMessage;
	query: string;
	expanded: boolean;
	onToggleExpanded(): void;
}

function MessageRow({ message, query, expanded, onToggleExpanded }: MessageRowProps): ReactNode {
	const text = hitText(message.content).trim();
	const long = text.length > CLAMP_CHARS;
	const shown = long && !expanded ? `${text.slice(0, CLAMP_CHARS)}…` : text;
	return (
		<div className="gui-sm-msg">
			<div className="gui-sm-msg-head">
				<span className={`gui-sm-role gui-sm-role--${message.role}`}>{message.role}</span>
				<span className="tabular-nums">{new Date(message.timestamp).toLocaleString()}</span>
				{message.model && <span className="truncate font-mono">{message.model}</span>}
			</div>
			<div className="gui-sm-msg-body">{highlight(shown, query)}</div>
			{long && (
				<Button size="xs" variant="ghost" className="gui-sm-msg-more" onClick={onToggleExpanded}>
					{expanded ? t("settings.sessionManager.collapseMessage") : t("settings.sessionManager.expandMessage")}
				</Button>
			)}
		</div>
	);
}

export default function SessionManagerPage({ rpc, sessionId, onOpenSession }: SlotProps): ReactNode {
	const [rows, setRows] = useState<SessionListRow[] | null>(null);
	const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
	const [loadError, setLoadError] = useState<string | null>(null);
	const [reloadToken, setReloadToken] = useState(0);

	const { archived, ids: archivedIds, archive, unarchive } = useArchivedSessions();
	const { confirm } = useConfirm();
	const archivedSignature = archived.map(entry => `${entry.sessionId}:${entry.archivedAt}`).join("\n");
	const archivedTimes = useMemo(() => {
		const map = new Map<string, number>();
		for (const entry of archived) map.set(entry.sessionId, entry.archivedAt);
		return map;
	}, [archivedSignature]);

	useEffect(() => {
		if (!rpc) {
			setRows([]);
			setLoadState("ready");
			return;
		}
		let alive = true;
		setLoadState("loading");
		setLoadError(null);
		void rpc
			.request<SessionListRow[]>("session.list", {})
			.then(list => {
				if (!alive) return;
				setRows(Array.isArray(list) ? list : []);
				setLoadState("ready");
			})
			.catch(error => {
				if (!alive) return;
				setRows(null);
				setLoadError(errorText(error));
				setLoadState("error");
			});
		return () => {
			alive = false;
		};
	}, [rpc, reloadToken]);

	const views = useMemo(() => {
		const list = rows ?? [];
		const projectPaths = list
			.filter(row => laneOfRow(row) === "project")
			.map(row => row.cwd)
			.filter((cwd): cwd is string => typeof cwd === "string" && cwd.length > 0);
		return buildSessionViews(list, archivedTimes, projectLabels(projectPaths));
	}, [rows, archivedTimes]);

	const counts = useMemo(() => laneCounts(views), [views]);
	const runningCount = useMemo(() => views.filter(view => view.status === "running").length, [views]);
	const archivedCount = useMemo(() => views.filter(view => view.status === "archived").length, [views]);
	const projects = useMemo(() => projectOptions(views), [views]);
	const bots = useMemo(() => botOptions(views), [views]);

	const [filters, setFilters] = useState<SessionFilters>(DEFAULT_FILTERS);
	const userPickedLaneRef = useRef(false);
	const [query, setQuery] = useState("");
	const [sortKey, setSortKey] = useState<SortOptionValue>("updatedAt:desc");
	const [page, setPage] = useState(1);
	const [selected, setSelected] = useState<Set<string>>(new Set());
	const [busy, setBusy] = useState(false);
	const [opError, setOpError] = useState<string | null>(null);
	const [expandedId, setExpandedId] = useState<string | null>(null);
	const [detailScope, setDetailScope] = useState<"matches" | "all">("matches");
	const [expandedMessages, setExpandedMessages] = useState<Set<string>>(new Set());
	const [hoverLane, setHoverLane] = useState<string | null>(null);
	const [copiedId, setCopiedId] = useState<string | null>(null);
	const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		return () => {
			if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
		};
	}, []);

	// If a workspace has zero workbench sessions but does have Bot/Room rows,
	// land on the populated lane once after initial load instead of an empty view.
	useEffect(() => {
		if (loadState !== "ready" || userPickedLaneRef.current) return;
		if (filters.lane === "project" && counts.project === 0 && counts.all > 0) {
			const fallback: LaneFilter = counts.bot > 0 ? "bot" : "all";
			setFilters(previous => (previous.lane === fallback ? previous : { ...previous, lane: fallback }));
		}
	}, [loadState, counts.project, counts.bot, counts.all, filters.lane]);

	const sort = useMemo(
		() => SORT_OPTIONS.find(option => option.value === sortKey)?.sort ?? SORT_OPTIONS[0]!.sort,
		[sortKey],
	);

	// ── cross-session message search ────────────────────────────────────
	const [searchState, setSearchState] = useState<{ query: string; result: SessionSearchResult } | null>(null);
	const [searching, setSearching] = useState(false);

	useEffect(() => {
		const term = query.trim();
		if (term.length < MIN_SEARCH_CHARS) {
			setSearchState(null);
			setSearching(false);
			return;
		}
		setSearching(true);
		const timer = setTimeout(() => {
			if (!rpc) {
				setSearching(false);
				return;
			}
			void rpc
				.request<SessionSearchResult>("session.search", { query: term, limit: SEARCH_LIMIT })
				.then(result => setSearchState({ query: term, result: result ?? { matches: [], sessions: [] } }))
				.catch(() => setSearchState(null))
				.finally(() => setSearching(false));
		}, 300);
		return () => clearTimeout(timer);
	}, [query, rpc]);

	const hitsBySession = useMemo(() => {
		const term = query.trim();
		const map = new Map<string, SessionMessage[]>();
		if (!searchState || searchState.query !== term) return map;
		for (const match of searchState.result.matches) {
			const list = map.get(match.sessionId) ?? [];
			list.push(match);
			map.set(match.sessionId, list);
		}
		return map;
	}, [searchState, query]);

	const term = query.trim();

	const filtered = useMemo(() => {
		const now = Date.now();
		const base = filterViews(views, { ...filters, query: "" }, now);
		if (term.length === 0) return base;
		return base.filter(view => matchesSessionText(view, term) || hitsBySession.has(view.id));
	}, [views, filters, term, hitsBySession]);

	const otherLaneMatches = useMemo(() => {
		if (term.length === 0 || filters.lane === "all") return 0;
		const now = Date.now();
		const allBase = filterViews(
			views,
			{ lane: "all", project: PROJECT_ALL, bot: BOT_ALL, status: filters.status, days: filters.days, query: "" },
			now,
		);
		let extra = 0;
		for (const view of allBase) {
			if (view.lane === filters.lane) continue;
			if (matchesSessionText(view, term) || hitsBySession.has(view.id)) extra += 1;
		}
		return extra;
	}, [views, filters.lane, filters.status, filters.days, term, hitsBySession]);

	const sorted = useMemo(() => sortViews(filtered, sort), [filtered, sort]);
	const pages = pageTotal(sorted.length);
	const currentPage = clampPage(page, sorted.length);
	const visible = pageSlice(sorted, currentPage);
	const visibleIds = visible.map(view => view.id);
	const visibleKey = visibleIds.join(",");

	// Selection never outlives the filters that produced it.
	useEffect(() => {
		const allowed = new Set(filtered.map(view => view.id));
		setSelected(previous => {
			if (previous.size === 0) return previous;
			let changed = false;
			const next = new Set<string>();
			for (const id of previous) {
				if (allowed.has(id)) next.add(id);
				else changed = true;
			}
			return changed ? next : previous;
		});
	}, [filtered]);

	const selectedViews = useMemo(() => views.filter(view => selected.has(view.id)), [views, selected]);
	const selectedCount = selectedViews.length;
	const selectionHasCurrent = sessionId != null && selected.has(sessionId);
	const canDelete = (view: SessionView): boolean => sessionId == null || view.id !== sessionId;
	const filtersActive =
		filters.project !== PROJECT_ALL ||
		filters.bot !== BOT_ALL ||
		filters.status !== "all" ||
		filters.days !== 0 ||
		term.length > 0;

	const switchLane = (nextLane: LaneFilter): void => {
		userPickedLaneRef.current = true;
		setFilters(previous => ({
			...previous,
			lane: nextLane,
			project: PROJECT_ALL,
			bot: BOT_ALL,
		}));
		setPage(1);
	};

	const resetFilters = (): void => {
		setFilters(previous => ({
			lane: previous.lane,
			project: PROJECT_ALL,
			bot: BOT_ALL,
			status: "all",
			days: 0,
			query: "",
		}));
		setQuery("");
		setPage(1);
		setSelected(new Set());
	};

	const copySessionId = useCallback((id: string): void => {
		void navigator.clipboard?.writeText(id).catch(() => {});
		setCopiedId(id);
		if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
		copyTimerRef.current = setTimeout(() => {
			setCopiedId(prev => (prev === id ? null : prev));
			copyTimerRef.current = null;
		}, 1500);
	}, []);

	// ── last prompt per visible row (one batched read) ───────────────────
	const promptsRef = useRef(new Map<string, string | null>());
	const [, refreshPrompts] = useState(0);
	useEffect(() => {
		if (!rpc || visibleIds.length === 0) return;
		const missing = visibleIds.filter(id => !promptsRef.current.has(id));
		if (missing.length === 0) return;
		let alive = true;
		void rpc
			.request<SessionLastPrompts>("session.lastPrompts", { sessionIds: missing })
			.then(map => {
				if (!alive) return;
				for (const id of missing) promptsRef.current.set(id, promptText(map?.[id]));
			})
			.catch(() => {
				if (!alive) return;
				for (const id of missing) promptsRef.current.set(id, null);
			})
			.finally(() => {
				if (alive) refreshPrompts(version => version + 1);
			});
		return () => {
			alive = false;
		};
	}, [rpc, visibleKey]);

	// ── expanded transcript (+ one-shot searchSeed recovery) ─────────────
	const transcriptsRef = useRef(new Map<string, SessionMessage[]>());
	const seededRef = useRef(new Set<string>());
	const [, refreshTranscript] = useState(0);
	const detailHits = expandedId === null ? [] : (hitsBySession.get(expandedId) ?? []);
	const showMatches = detailScope === "matches" && detailHits.length > 0;
	const needsTranscript = expandedId !== null && !showMatches && !transcriptsRef.current.has(expandedId);
	const expandedView = expandedId === null ? null : (views.find(view => view.id === expandedId) ?? null);
	const expandedMessageCount = expandedView?.messageCount ?? 0;

	useEffect(() => {
		if (!rpc || expandedId === null || !needsTranscript) return;
		const targetId = expandedId;
		let alive = true;
		const fetchMessages = async (): Promise<SessionMessage[]> => {
			const first = await rpc.request<SessionMessage[]>("history.messages", {
				sessionId: targetId,
				limit: TRANSCRIPT_LIMIT,
				tail: true,
			});
			const rowsFirst = Array.isArray(first) ? first : [];
			if (rowsFirst.length > 0 || expandedMessageCount <= 0 || seededRef.current.has(targetId)) {
				return rowsFirst;
			}
			seededRef.current.add(targetId);
			const seed = await rpc
				.request<{ seeded?: boolean }>("session.searchSeed", { sessionId: targetId })
				.catch(() => null);
			if (seed?.seeded !== true) return rowsFirst;
			const second = await rpc.request<SessionMessage[]>("history.messages", {
				sessionId: targetId,
				limit: TRANSCRIPT_LIMIT,
				tail: true,
			});
			return Array.isArray(second) ? second : [];
		};
		void fetchMessages()
			.then(list => {
				if (!alive) return;
				transcriptsRef.current.set(targetId, list);
			})
			.catch(() => {
				if (!alive) return;
				transcriptsRef.current.set(targetId, []);
			})
			.finally(() => {
				if (alive) refreshTranscript(version => version + 1);
			});
		return () => {
			alive = false;
		};
	}, [rpc, expandedId, needsTranscript, expandedMessageCount]);

	const toggleExpanded = (view: SessionView): void => {
		setExpandedId(previous => (previous === view.id ? null : view.id));
		setDetailScope("matches");
		setExpandedMessages(new Set());
	};

	const toggleMessage = (key: string): void => {
		setExpandedMessages(previous => {
			const next = new Set(previous);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});
	};

	// ── mutations ────────────────────────────────────────────────────────
	const deleteViews = useCallback(
		async (targets: SessionView[]): Promise<void> => {
			if (!rpc || targets.length === 0) return;
			setBusy(true);
			setOpError(null);
			const removed = new Set<string>();
			const failures: string[] = [];
			for (const view of targets) {
				try {
					await rpc.request("session.delete", { sessionId: view.id });
					removed.add(view.id);
					if (archivedIds.has(view.id)) unarchive(view.id);
				} catch (error) {
					failures.push(errorText(error));
				}
			}
			if (removed.size > 0) {
				setRows(previous => (previous ? previous.filter(row => !removed.has(row.id)) : previous));
				setSelected(previous => {
					const next = new Set(previous);
					for (const id of removed) next.delete(id);
					return next;
				});
				setExpandedId(previous => (previous !== null && removed.has(previous) ? null : previous));
			}
			if (failures.length > 0) {
				const summary = t("settings.sessionManager.partialFailure", { count: failures.length });
				setOpError(`${summary} ${failures[0] ?? ""}`.trim());
			}
			setBusy(false);
		},
		[rpc, archivedIds, unarchive],
	);

	const archiveOne = (view: SessionView): void => {
		archive(view.id, view.cwd ?? undefined);
	};

	const deleteOne = useCallback(
		async (view: SessionView): Promise<void> => {
			if (sessionId != null && view.id === sessionId) return;
			if (localStorage.getItem("musepi-gui-confirm-delete") !== "0") {
				const promptTextMsg =
					view.lane === "bot"
						? t("settings.sessionManager.confirmDeleteBot")
						: t("settings.sessionManager.confirmDelete", { count: 1 });
				const ok = await confirm(promptTextMsg, t("settings.delete"), {
					destructive: true,
				});
				if (!ok) return;
			}
			await deleteViews([view]);
		},
		[confirm, deleteViews, sessionId],
	);

	const bulkArchive = async (): Promise<void> => {
		const targets = selectedViews.filter(view => view.status !== "archived");
		if (targets.length === 0) return;
		const ok = await confirm(
			t("settings.sessionManager.confirmArchive", { count: targets.length }),
			t("settings.archive"),
		);
		if (!ok) return;
		for (const view of targets) archive(view.id, view.cwd ?? undefined);
		setSelected(new Set());
	};

	const bulkUnarchive = async (): Promise<void> => {
		const targets = selectedViews.filter(view => view.status === "archived");
		if (targets.length === 0) return;
		const ok = await confirm(
			t("settings.sessionManager.confirmUnarchive", { count: targets.length }),
			t("settings.unarchive"),
		);
		if (!ok) return;
		for (const view of targets) unarchive(view.id);
		setSelected(new Set());
	};

	const bulkDelete = async (): Promise<void> => {
		if (selectedCount === 0 || selectionHasCurrent) return;
		const ok = await confirm(
			t("settings.sessionManager.confirmDelete", { count: selectedCount }),
			t("settings.delete"),
			{ destructive: true },
		);
		if (!ok) return;
		await deleteViews(selectedViews);
	};

	// ── retention preferences (lib/session-cleanup owns the storage keys) ─
	const [cleanupOn, setCleanupOn] = useState<boolean>(readCleanupEnabled);
	const [cleanupDays, setCleanupDays] = useState<number>(readCleanupDays);
	const [cleanupAction, setCleanupAction] = useState<"archive" | "delete">(readCleanupAction);
	const [candidates, setCandidates] = useState<string[]>([]);
	const [runningCleanup, setRunningCleanup] = useState(false);
	const lastRunRef = useRef(0);
	const cleanedRef = useRef<Set<string>>(new Set());

	const computeCandidates = useCallback(async (): Promise<string[]> => {
		if (!rpc) return [];
		const list = await cleanupCandidates(rpc, cleanupDays, sessionId ?? null);
		return list.map(candidate => candidate.id).filter(id => !cleanedRef.current.has(id));
	}, [rpc, cleanupDays, sessionId]);

	useEffect(() => {
		void computeCandidates().then(setCandidates);
	}, [computeCandidates]);

	const runCleanup = useCallback(
		async (force = false): Promise<void> => {
			if (runningCleanup) return;
			if (!cleanupOn && !force) return;
			if (!force && Date.now() - lastRunRef.current < 86_400_000) return;
			setRunningCleanup(true);
			try {
				const ids = await computeCandidates();
				if (rpc && ids.length > 0) {
					await runCleanupOnce(rpc, ids, cleanupAction);
					for (const id of ids) cleanedRef.current.add(id);
				}
				lastRunRef.current = Date.now();
				setCandidates(await computeCandidates());
			} finally {
				setRunningCleanup(false);
			}
		},
		[runningCleanup, cleanupOn, rpc, cleanupAction, computeCandidates],
	);

	useEffect(() => {
		if (!cleanupOn) return;
		const timer = setInterval(() => void runCleanup(), 3_600_000);
		return () => clearInterval(timer);
	}, [cleanupOn, runCleanup]);

	const setDays = (next: number): void => {
		const clamped = Math.min(MAX_DAYS, Math.max(MIN_DAYS, next));
		setCleanupDays(clamped);
		localStorage.setItem(CLEANUP_DAYS_KEY, String(clamped));
	};

	const [autoTitle, setAutoTitle] = useState<boolean>(() => localStorage.getItem("musepi-gui-autotitle") !== "0");
	const [confirmDelete, setConfirmDelete] = useState<boolean>(
		() => localStorage.getItem("musepi-gui-confirm-delete") !== "0",
	);

	// ── derived option lists ─────────────────────────────────────────────
	const laneOptions = useMemo<SegmentedOption<LaneFilter>[]>(() => {
		const opts: SegmentedOption<LaneFilter>[] = [
			{ value: "project", label: t("settings.sessionManager.laneWorkbench"), badge: counts.project },
			{ value: "bot", label: t("settings.sessionManager.laneBot"), badge: counts.bot },
		];
		if (counts.group > 0 || filters.lane === "group") {
			opts.push({ value: "group", label: t("settings.sessionManager.laneGroup"), badge: counts.group });
		}
		opts.push({ value: "all", label: t("settings.sessionManager.laneAll"), badge: counts.all });
		return opts;
	}, [counts.project, counts.bot, counts.group, counts.all, filters.lane]);

	const projectSelectOptions = useMemo<SelectOption<string>[]>(
		() => [
			{ value: PROJECT_ALL, label: t("settings.sessionManager.allProjects") },
			...projects.map(option => ({
				value: option.value,
				label: `${option.value === PROJECT_NONE ? t("settings.sessionManager.noProject") : option.label} (${option.count})`,
			})),
		],
		[projects],
	);

	const botSelectOptions = useMemo<SelectOption<string>[]>(
		() => [
			{ value: BOT_ALL, label: t("settings.sessionManager.allBots") },
			...bots.map(option => ({
				value: option.value,
				label: `${option.label} (${option.count})`,
			})),
		],
		[bots],
	);

	const statusSelectOptions = useMemo<SelectOption<StatusFilter>[]>(
		() => STATUS_OPTIONS.map(option => ({ value: option.value, label: t(option.label) })),
		[],
	);

	const daySelectOptions = useMemo<SelectOption<string>[]>(
		() => DAY_OPTIONS.map(option => ({ value: option.value, label: t(option.label) })),
		[],
	);

	const sortSelectOptions = useMemo<SelectOption<SortOptionValue>[]>(
		() => SORT_OPTIONS.map(option => ({ value: option.value, label: t(option.label) })),
		[],
	);

	const overviewSegments = useMemo<StackedMeterSegment[]>(
		() => [
			{
				key: "project",
				label: t("settings.sessionManager.laneWorkbench"),
				value: counts.project,
				tone: "accent",
			},
			{
				key: "bot",
				label: t("settings.sessionManager.laneBot"),
				value: counts.bot,
				tone: "output",
			},
			{
				key: "group",
				label: t("settings.sessionManager.laneGroup"),
				value: counts.group,
				tone: "input",
			},
		],
		[counts.project, counts.bot, counts.group],
	);

	const allVisibleSelected = visibleIds.length > 0 && visibleIds.every(id => selected.has(id));
	const someVisibleSelected = visibleIds.some(id => selected.has(id));
	const hasArchiveTargets = selectedViews.some(view => view.status !== "archived");
	const hasUnarchiveTargets = selectedViews.some(view => view.status === "archived");

	const statusOf = (view: SessionView): { label: string; dot: string; title: string } => {
		if (view.status === "archived") {
			return {
				label: t("settings.archived"),
				dot: "bg-[var(--color-text-faint)]",
				title: t("settings.sessionManager.archivedAt", {
					time: formatSessionTime(view.completedAt),
				}),
			};
		}
		if (view.status === "running") {
			return { label: t("settings.inProgress"), dot: STATUS_DOT.pending, title: t("settings.inProgress") };
		}
		const outcome = view.outcome ?? "complete";
		return {
			label: t(STATUS_LABEL[outcome]),
			dot: STATUS_DOT[outcome],
			title: t("settings.sessionManager.finishedAt", { time: formatSessionTime(view.completedAt) }),
		};
	};

	const renderDetail = (view: SessionView): ReactNode => {
		const hits = hitsBySession.get(view.id) ?? [];
		const transcript = transcriptsRef.current.get(view.id);
		const rowsToShow = showMatches ? [...detailHits].sort(bySeq) : (transcript ?? []);
		const loading = !showMatches && transcript === undefined;
		const truncated = !showMatches && (transcript?.length ?? 0) >= TRANSCRIPT_LIMIT;
		const copied = copiedId === view.id;
		return (
			<div className="gui-sm-detail">
				<div className="gui-sm-detail-head">
					<span className="gui-sm-detail-title">
						{showMatches
							? t("settings.sessionManager.messageHits", { count: hits.length })
							: t("settings.sessionManager.messageCount", { count: view.messageCount })}
					</span>
					{loading && <span className="gui-sm-detail-note">{t("settings.sessionManager.messagesLoading")}</span>}
					{hits.length > 0 && (
						<Segmented
							ariaLabel={t("settings.sessionManager.onlyMatches")}
							value={detailScope}
							options={DETAIL_SCOPE_OPTIONS.map(option => ({ value: option.value, label: t(option.label) }))}
							onChange={value => setDetailScope(value)}
						/>
					)}
					<div className="gui-sm-detail-actions">
						<Button
							size="xs"
							variant="ghost"
							className="gui-sm-copy-id"
							title={
								copied
									? t("settings.sessionManager.copiedId")
									: `${t("settings.sessionManager.copyId")}: ${view.id}`
							}
							aria-label={copied ? t("settings.sessionManager.copiedId") : t("settings.sessionManager.copyId")}
							onClick={() => copySessionId(view.id)}
						>
							<IconSwap
								swapped={copied}
								primary={<Icon name="file-copy" className="h-3 w-3" />}
								secondary={<Icon name="check" className="h-3 w-3" />}
							/>
							<span className="font-mono">{view.id.slice(0, 8)}</span>
						</Button>
						{onOpenSession && (
							<Button size="xs" variant="secondary" onClick={() => onOpenSession(view.id)}>
								{t("settings.sessionManager.openSession")}
							</Button>
						)}
					</div>
				</div>
				<div className="gui-sm-detail-scroll">
					{loading ? (
						<div className="gui-sm-detail-note">{t("settings.sessionManager.messagesLoading")}</div>
					) : rowsToShow.length === 0 ? (
						<div className="gui-sm-detail-note">{t("settings.noMessages")}</div>
					) : (
						<>
							{truncated && (
								<div className="gui-sm-detail-note">
									{t("settings.sessionManager.messagesTruncated", { count: TRANSCRIPT_LIMIT })}
								</div>
							)}
							{rowsToShow.map(message => {
								const key = `${message.sessionId}:${message.seq}`;
								return (
									<MessageRow
										key={key}
										message={message}
										query={showMatches ? term : ""}
										expanded={expandedMessages.has(key)}
										onToggleExpanded={() => toggleMessage(key)}
									/>
								);
							})}
						</>
					)}
				</div>
			</div>
		);
	};

	const renderBody = (): ReactNode => {
		if (loadState === "error") {
			return (
				<div className="gui-sm-state" role="alert">
					<div className="gui-group-label">{t("settings.sessionManager.error")}</div>
					<p className="m-0 text-[12px] text-[var(--color-text-faint)]">{loadError}</p>
					<Button size="xs" leadingIcon="refresh" onClick={() => setReloadToken(token => token + 1)}>
						{t("settings.sessionManager.retry")}
					</Button>
				</div>
			);
		}
		if (loadState === "loading" && rows === null) {
			return (
				<div className="gui-sm-state gui-sm-state--row" role="status">
					<Icon name="loader-4" className="h-3.5 w-3.5 animate-spin" />
					<span>{t("settings.sessionManager.loading")}</span>
				</div>
			);
		}
		if (sorted.length === 0) {
			return (
				<div className="gui-sm-empty" role="status">
					<p className="m-0 text-[13px] font-medium">
						{views.length === 0 ? t("settings.sessionManager.empty") : t("settings.sessionManager.emptyFiltered")}
					</p>
					{views.length === 0 ? (
						<p className="m-0 mt-1 text-[12px] text-[var(--color-text-faint)]">
							{t("settings.sessionManager.emptyHint")}
						</p>
					) : (
						<div className="gui-sm-empty-actions">
							{otherLaneMatches > 0 && (
								<Button size="xs" variant="secondary" onClick={() => switchLane("all")}>
									{t("settings.sessionManager.crossLaneHint", { count: otherLaneMatches })}
									{" · "}
									{t("settings.sessionManager.showAllLanes")}
								</Button>
							)}
							{filtersActive && (
								<Button size="xs" variant="ghost" onClick={resetFilters}>
									{t("settings.sessionManager.reset")}
								</Button>
							)}
						</div>
					)}
				</div>
			);
		}
		return (
			<div className="gui-sm-list">
				{visible.map(view => {
					const prompt = promptsRef.current.get(view.id);
					const showPrompt = prompt !== null && prompt !== undefined && prompt !== view.title;
					const current = !canDelete(view);
					const expanded = expandedId === view.id;
					const isSelected = selected.has(view.id);
					const hits = hitsBySession.get(view.id)?.length ?? 0;
					const status = statusOf(view);
					const modelShort = shortModelLabel(view.model);
					const laneBadge =
						view.lane === "bot"
							? t("settings.sessionManager.botBadge")
							: view.lane === "group"
								? view.isDm
									? t("settings.sessionManager.dmBadge")
									: t("settings.sessionManager.groupBadge")
								: null;
					const contextText =
						view.lane === "bot"
							? view.ownerName && view.ownerName !== view.title
								? view.ownerName
								: t("settings.sessionManager.botSessionNote")
							: view.lane === "group"
								? view.isDm
									? t("settings.sessionManager.dmBadge")
									: t("settings.sessionManager.groupBadge")
								: view.cwd === null
									? t("settings.sessionManager.noProject")
									: view.project;

					return (
						<div
							key={view.id}
							className="gui-sm-item"
							data-session-row={view.id}
							data-lane={view.lane}
							data-expanded={expanded ? "true" : undefined}
							data-selected={isSelected ? "true" : undefined}
						>
							<div className="gui-sm-item-main">
								<Checkbox
									className="gui-sm-check"
									checked={isSelected}
									stopPropagation
									onChange={() => setSelected(previous => toggleAll(previous, [view.id]))}
									ariaLabel={t("settings.sessionManager.selectRow", { title: view.title })}
								/>
								<button
									type="button"
									className="gui-sm-title-btn"
									onClick={() => toggleExpanded(view)}
									aria-expanded={expanded}
									title={t("settings.sessionManager.expandRow", { title: view.title })}
								>
									<Icon name="arrow-down-s" className="gui-sm-chevron" />
									{laneBadge && (
										<span className="gui-sm-lane-pill" data-lane={view.lane}>
											{laneBadge}
										</span>
									)}
									<span className="gui-sm-title">{view.title}</span>
									{current && (
										<span className="gui-sm-pill gui-sm-pill--current">
											{t("settings.sessionManager.currentSession")}
										</span>
									)}
									{hits > 0 && (
										<span className="gui-sm-pill gui-sm-pill--hits">
											{t("settings.sessionManager.messageHits", { count: hits })}
										</span>
									)}
								</button>
								<div className="gui-sm-item-right">
									<span className="gui-sm-status" title={status.title}>
										<span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${status.dot}`} />
										<span>{status.label}</span>
									</span>
									<div className="gui-sm-item-actions">
										{onOpenSession && (
											<Button
												size="icon"
												variant="ghost"
												className="gui-sm-action-btn"
												disabled={busy || current}
												title={t("settings.sessionManager.openSession")}
												aria-label={t("settings.sessionManager.openSession")}
												leadingIcon="chat-history"
												onClick={() => onOpenSession(view.id)}
											/>
										)}
										{view.status === "archived" ? (
											<Button
												size="icon"
												variant="ghost"
												className="gui-sm-action-btn"
												title={t("settings.unarchive")}
												aria-label={t("settings.unarchive")}
												leadingIcon="restart"
												onClick={() => unarchive(view.id)}
											/>
										) : (
											<Button
												size="icon"
												variant="ghost"
												className="gui-sm-action-btn"
												title={t("settings.archive")}
												aria-label={t("settings.archive")}
												leadingIcon="inbox-archive"
												onClick={() => archiveOne(view)}
											/>
										)}
										<Button
											size="icon"
											variant="ghost"
											className="gui-sm-action-btn gui-sm-delete-btn"
											disabled={busy || current}
											title={
												current ? t("settings.sessionManager.deleteCurrentBlocked") : t("settings.delete")
											}
											aria-label={t("settings.delete")}
											leadingIcon="delete-bin"
											onClick={() => void deleteOne(view)}
										/>
									</div>
								</div>
							</div>

							<div className="gui-sm-item-meta">
								<span
									className="gui-sm-chip gui-sm-chip--context"
									title={view.lane === "project" ? (view.cwd ?? undefined) : (view.ownerId ?? undefined)}
								>
									{view.lane === "bot" ? (
										<Icon name="robot" className="gui-sm-chip-icon" />
									) : view.lane === "group" ? (
										<Users size={11} strokeWidth={2} aria-hidden="true" className="gui-sm-chip-icon" />
									) : (
										<Icon name="folder" className="gui-sm-chip-icon" />
									)}
									<span className="truncate">{contextText}</span>
								</span>
								<span className="gui-sm-chip tabular-nums">
									{t("settings.sessionManager.messageCount", { count: view.messageCount })}
								</span>
								{view.agentCount > 0 && (
									<span className="gui-sm-chip tabular-nums">
										<Icon name="node-tree" className="gui-sm-chip-icon" />
										<span>{t("settings.sessionManager.subagentCount", { count: view.agentCount })}</span>
									</span>
								)}
								{view.source === "cron" && (
									<span className="gui-sm-chip">
										<Icon name="timer" className="gui-sm-chip-icon" />
										<span>{t("settings.sessionManager.cronSource")}</span>
									</span>
								)}
								{modelShort && (
									<span className="gui-sm-chip gui-sm-chip--mono" title={view.model ?? undefined}>
										<span className="truncate">{modelShort}</span>
									</span>
								)}
								<span className="gui-sm-time tabular-nums" title={view.updatedAt ?? undefined}>
									{formatSessionTime(view.updatedAt)}
								</span>
							</div>

							{showPrompt && (
								<div className="gui-sm-item-prompt" title={prompt}>
									{prompt}
								</div>
							)}

							<Reveal open={expanded} className="gui-sm-detail-reveal">
								{expanded ? renderDetail(view) : null}
							</Reveal>
						</div>
					);
				})}
			</div>
		);
	};

	const showProjectFilter = (filters.lane === "project" || filters.lane === "all") && projects.length >= 2;
	const showBotFilter = filters.lane === "bot" && bots.length >= 2;

	return (
		<div className="gui-sm-root">
			<p className="gui-settings-page-desc">{t("settings.sessionManager.description")}</p>

			{loadState === "ready" && views.length > 0 && (
				<InspectorCard
					className="gui-sm-overview"
					title={t("settings.sessionManager.overviewTotal")}
					icon={<Layers size={13} aria-hidden="true" />}
					meta={
						<span className="gui-sm-overview-total tabular-nums">
							{t("settings.sessionManager.totalCount", { count: counts.all })}
						</span>
					}
				>
					<StackedMeter
						size="sm"
						segments={overviewSegments}
						activeKey={hoverLane}
						onHoverKey={setHoverLane}
						ariaLabel={t("settings.sessionManager.overviewTotal")}
					/>
					<div className="gui-sm-overview-stats">
						<button
							type="button"
							className="gui-sm-stat-btn"
							onMouseEnter={() => setHoverLane("project")}
							onMouseLeave={() => setHoverLane(null)}
							onClick={() => {
								userPickedLaneRef.current = true;
								setFilters(previous => ({
									...previous,
									lane: "project",
									project: PROJECT_ALL,
									bot: BOT_ALL,
									status: "all",
								}));
								setPage(1);
							}}
						>
							<StatTile
								layout="inline"
								compact
								dotTone="accent"
								label={t("settings.sessionManager.laneWorkbench")}
								value={counts.project}
								active={hoverLane === "project" || (hoverLane === null && filters.lane === "project")}
								dimmed={hoverLane !== null && hoverLane !== "project"}
							/>
						</button>
						{(counts.bot > 0 || filters.lane === "bot") && (
							<button
								type="button"
								className="gui-sm-stat-btn"
								onMouseEnter={() => setHoverLane("bot")}
								onMouseLeave={() => setHoverLane(null)}
								onClick={() => {
									userPickedLaneRef.current = true;
									setFilters(previous => ({
										...previous,
										lane: "bot",
										project: PROJECT_ALL,
										bot: BOT_ALL,
										status: "all",
									}));
									setPage(1);
								}}
							>
								<StatTile
									layout="inline"
									compact
									dotTone="output"
									label={t("settings.sessionManager.laneBot")}
									value={counts.bot}
									active={hoverLane === "bot" || (hoverLane === null && filters.lane === "bot")}
									dimmed={hoverLane !== null && hoverLane !== "bot"}
								/>
							</button>
						)}
						{counts.group > 0 && (
							<button
								type="button"
								className="gui-sm-stat-btn"
								onMouseEnter={() => setHoverLane("group")}
								onMouseLeave={() => setHoverLane(null)}
								onClick={() => {
									userPickedLaneRef.current = true;
									setFilters(previous => ({
										...previous,
										lane: "group",
										project: PROJECT_ALL,
										bot: BOT_ALL,
										status: "all",
									}));
									setPage(1);
								}}
							>
								<StatTile
									layout="inline"
									compact
									dotTone="input"
									label={t("settings.sessionManager.laneGroup")}
									value={counts.group}
									active={hoverLane === "group" || (hoverLane === null && filters.lane === "group")}
									dimmed={hoverLane !== null && hoverLane !== "group"}
								/>
							</button>
						)}
						{runningCount > 0 && (
							<button
								type="button"
								className="gui-sm-stat-btn"
								onClick={() => {
									userPickedLaneRef.current = true;
									setFilters(previous => ({
										...previous,
										lane: "all",
										project: PROJECT_ALL,
										bot: BOT_ALL,
										status: "running",
									}));
									setPage(1);
								}}
							>
								<StatTile
									layout="inline"
									compact
									dotTone="accent"
									label={t("settings.sessionManager.overviewRunning")}
									value={runningCount}
									active={filters.status === "running"}
								/>
							</button>
						)}
						{archivedCount > 0 && (
							<button
								type="button"
								className="gui-sm-stat-btn"
								onClick={() => {
									userPickedLaneRef.current = true;
									setFilters(previous => ({
										...previous,
										lane: "all",
										project: PROJECT_ALL,
										bot: BOT_ALL,
										status: "archived",
									}));
									setPage(1);
								}}
							>
								<StatTile
									layout="inline"
									compact
									dotTone="warn"
									label={t("settings.sessionManager.overviewArchived")}
									value={archivedCount}
									active={filters.status === "archived"}
								/>
							</button>
						)}
					</div>
				</InspectorCard>
			)}

			<div className="gui-sm-toolbar">
				<div className="gui-sm-bar-top">
					<Segmented
						className="gui-sm-lanes"
						ariaLabel={t("settings.sessionManager.laneLabel")}
						value={filters.lane}
						options={laneOptions}
						onChange={switchLane}
					/>
					<div className="gui-sm-bar-top-right">
						<SearchField
							size="compact"
							className="gui-sm-search"
							value={query}
							onChange={value => {
								setQuery(value);
								setPage(1);
							}}
							placeholder={t("settings.sessionManager.searchPlaceholder")}
							trailing={
								searching ? (
									<Icon name="loader-4" className="h-3.5 w-3.5 flex-none animate-spin opacity-60" />
								) : null
							}
						/>
						<Button
							size="icon"
							variant="ghost"
							className="gui-sm-refresh-btn"
							title={t("settings.sessionManager.refresh")}
							aria-label={t("settings.sessionManager.refresh")}
							leadingIcon="refresh"
							onClick={() => {
								promptsRef.current.clear();
								transcriptsRef.current.clear();
								seededRef.current.clear();
								setReloadToken(token => token + 1);
							}}
						/>
					</div>
				</div>

				<div className="gui-sm-bar-filters">
					<div className="gui-sm-bar-filters-start">
						<Checkbox
							className="gui-sm-select-all"
							checked={allVisibleSelected}
							indeterminate={someVisibleSelected && !allVisibleSelected}
							disabled={visibleIds.length === 0}
							onChange={() => setSelected(previous => toggleAll(previous, visibleIds))}
							ariaLabel={t("settings.sessionManager.selectAll")}
						/>
						{showProjectFilter && (
							<GuiSelect
								className="gui-sm-select"
								ariaLabel={t("settings.sessionManager.project")}
								value={filters.project}
								options={projectSelectOptions}
								onChange={value => {
									setFilters(previous => ({ ...previous, project: value }));
									setPage(1);
								}}
							/>
						)}
						{showBotFilter && (
							<GuiSelect
								className="gui-sm-select"
								ariaLabel={t("settings.sessionManager.botFilter")}
								value={filters.bot}
								options={botSelectOptions}
								onChange={value => {
									setFilters(previous => ({ ...previous, bot: value }));
									setPage(1);
								}}
							/>
						)}
						<GuiSelect
							className="gui-sm-select"
							ariaLabel={t("settings.sessionManager.status")}
							value={filters.status}
							options={statusSelectOptions}
							onChange={value => {
								setFilters(previous => ({ ...previous, status: value }));
								setPage(1);
							}}
						/>
						<GuiSelect
							className="gui-sm-select"
							ariaLabel={t("settings.sessionManager.updatedWithin")}
							value={String(filters.days)}
							options={daySelectOptions}
							onChange={value => {
								setFilters(previous => ({ ...previous, days: Number(value) }));
								setPage(1);
							}}
						/>
					</div>
					<div className="gui-sm-bar-filters-end">
						<GuiSelect
							className="gui-sm-select gui-sm-select--sort"
							ariaLabel={t("settings.sessionManager.sortLabel")}
							value={sortKey}
							options={sortSelectOptions}
							onChange={value => {
								setSortKey(value);
								setPage(1);
							}}
						/>
						{filtersActive && (
							<Button size="xs" variant="ghost" onClick={resetFilters}>
								{t("settings.sessionManager.reset")}
							</Button>
						)}
					</div>
				</div>
			</div>

			<Reveal open={selectedCount > 0} className="gui-sm-bulk-reveal">
				<div className="gui-sm-bulk">
					<span className="gui-sm-bulk-count tabular-nums" aria-live="polite">
						{t("settings.sessionManager.selectedCount", { count: selectedCount })}
					</span>
					<div className="gui-sm-bulk-actions">
						<Button
							size="xs"
							leadingIcon="inbox-archive"
							disabled={busy || !hasArchiveTargets}
							onClick={() => void bulkArchive()}
						>
							{t("settings.sessionManager.bulkArchive")}
						</Button>
						<Button
							size="xs"
							leadingIcon="restart"
							disabled={busy || !hasUnarchiveTargets}
							onClick={() => void bulkUnarchive()}
						>
							{t("settings.sessionManager.bulkUnarchive")}
						</Button>
						<Button
							variant="danger"
							size="xs"
							leadingIcon="delete-bin"
							disabled={busy || selectionHasCurrent}
							title={selectionHasCurrent ? t("settings.sessionManager.deleteCurrentBlocked") : undefined}
							onClick={() => void bulkDelete()}
						>
							{t("settings.sessionManager.bulkDelete")}
						</Button>
						<Button variant="ghost" size="xs" onClick={() => setSelected(new Set())}>
							{t("settings.sessionManager.clearSelection")}
						</Button>
					</div>
				</div>
			</Reveal>

			{otherLaneMatches > 0 && sorted.length > 0 && (
				<div className="gui-sm-cross-lane">
					<span>{t("settings.sessionManager.crossLaneHint", { count: otherLaneMatches })}</span>
					<Button size="xs" variant="ghost" onClick={() => switchLane("all")}>
						{t("settings.sessionManager.showAllLanes")}
					</Button>
				</div>
			)}

			{opError && (
				<p className="m-0 mt-2 text-[12px] text-[var(--color-danger)]" role="alert">
					{opError}
				</p>
			)}

			<div className="mt-3">{renderBody()}</div>

			<div className="gui-sm-footer">
				<span className="tabular-nums">{t("settings.sessionManager.totalCount", { count: sorted.length })}</span>
				{pages > 1 && (
					<div className="gui-sm-pagination">
						<span className="tabular-nums">
							{t("settings.sessionManager.pageInfo", { page: currentPage, pages })}
						</span>
						<Button size="xs" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>
							{t("settings.sessionManager.prevPage")}
						</Button>
						<Button size="xs" disabled={currentPage >= pages} onClick={() => setPage(currentPage + 1)}>
							{t("settings.sessionManager.nextPage")}
						</Button>
					</div>
				)}
			</div>

			<div className="gui-settings-section mt-6">
				<div className="gui-settings-section-title">{t("general.sessionDefaults")}</div>
				<div className="gui-settings-group-card">
					<div className="gui-settings-row">
						<div>
							<div className="gui-settings-row-label">{t("general.autoTitle")}</div>
							<div className="gui-settings-row-desc">{t("general.autoTitleDescription")}</div>
						</div>
						<Switch
							checked={autoTitle}
							ariaLabel={t("general.autoTitle")}
							onChange={next => {
								setAutoTitle(next);
								localStorage.setItem("musepi-gui-autotitle", next ? "1" : "0");
							}}
						/>
					</div>
					<div className="gui-settings-row">
						<div>
							<div className="gui-settings-row-label">{t("general.showDeleteDialog")}</div>
							<div className="gui-settings-row-desc">{t("general.showDeleteDialogDescription")}</div>
						</div>
						<Switch
							checked={confirmDelete}
							ariaLabel={t("general.showDeleteDialog")}
							onChange={next => {
								setConfirmDelete(next);
								localStorage.setItem("musepi-gui-confirm-delete", next ? "1" : "0");
							}}
						/>
					</div>
				</div>
			</div>

			<div className="gui-settings-section mt-4">
				<div className="gui-settings-section-title">{t("general.sessionRetention")}</div>
				<div className="gui-settings-section-desc">{t("general.sessionRetentionDescription")}</div>
				<div className="gui-settings-group-card">
					<div className="gui-settings-row">
						<div>
							<div className="gui-settings-row-label">{t("general.enableAutoCleanup")}</div>
							<div className="gui-settings-row-desc">{t("general.enableAutoCleanupDescription")}</div>
						</div>
						<Switch
							checked={cleanupOn}
							ariaLabel={t("general.enableAutoCleanup")}
							onChange={next => {
								setCleanupOn(next);
								localStorage.setItem(CLEANUP_KEY, next ? "1" : "0");
							}}
						/>
					</div>
					<div className={`gui-settings-row${cleanupOn ? "" : " gui-settings-row--disabled"}`}>
						<div>
							<div className="gui-settings-row-label">{t("general.retentionDays")}</div>
							<div className="gui-settings-row-desc">{t("general.retentionDaysDescription")}</div>
						</div>
						<div className="gui-settings-control">
							<div className="gui-settings-stepper" aria-disabled={!cleanupOn}>
								<button
									type="button"
									className="gui-stepper-btn"
									disabled={!cleanupOn}
									aria-label={t("general.decrease")}
									onClick={() => setDays(cleanupDays - 1)}
								>
									<Icon name="subtract" className="h-3.5 w-3.5" />
								</button>
								<span className="gui-stepper-value">{cleanupDays}</span>
								<button
									type="button"
									className="gui-stepper-btn"
									disabled={!cleanupOn}
									aria-label={t("general.increase")}
									onClick={() => setDays(cleanupDays + 1)}
								>
									<Icon name="add" className="h-3.5 w-3.5" />
								</button>
								<span className="gui-settings-stepper-unit">{t("general.days")}</span>
							</div>
						</div>
					</div>
					<div className={`gui-settings-row${cleanupOn ? "" : " gui-settings-row--disabled"}`}>
						<div>
							<div className="gui-settings-row-label">{t("general.sessionExpiryAction")}</div>
							<div className="gui-settings-row-desc">{t("general.sessionExpiryActionDescription")}</div>
						</div>
						<Segmented
							ariaLabel={t("general.sessionExpiryAction")}
							value={cleanupAction}
							options={[
								{ value: "archive", label: t("settings.archive") },
								{ value: "delete", label: t("settings.delete") },
							]}
							onChange={value => {
								setCleanupAction(value);
								localStorage.setItem(CLEANUP_ACTION_KEY, value);
							}}
						/>
					</div>
					<div className="gui-settings-row">
						<div>
							<div className="gui-settings-row-label">{t("general.manualCleanup")}</div>
							<div className="gui-settings-row-desc">
								{runningCleanup
									? t("general.cleanupRunning")
									: t("general.archivableCount", { count: String(candidates.length) })}
							</div>
						</div>
						<Button
							leadingIcon="refresh"
							disabled={runningCleanup || candidates.length === 0}
							onClick={() => void runCleanup(true)}
						>
							{t("general.runCleanupNow")}
						</Button>
					</div>
				</div>
			</div>

			<SessionStorageSection rpc={rpc ?? null} />
		</div>
	);
}
