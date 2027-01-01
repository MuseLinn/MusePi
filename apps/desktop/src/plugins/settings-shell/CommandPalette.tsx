import type { RpcClient } from "@musepi/client-core";
import { playSpeedline, t, tLoose, type TranslationKey } from "@musepi/client-core";
import { Segmented, type SegmentedOption } from "@musepi/client-core/src/components/shell/Segmented";
import { tFor } from "@musepi/client-core/src/i18n/index";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import { matchSettingRows, useSettingSearchRows } from "@musepi/client-core/src/lib/settings-search";
import { TextSearchIndex } from "@musepi/client-core/src/lib/text-search";
import { useFocusTrap } from "@musepi/client-core/src/lib/use-focus-trap";
import { useScrollShadow } from "@musepi/client-core/src/lib/use-scroll-shadow";
import { useSlidingThumb } from "@musepi/client-core/src/lib/use-sliding-thumb";
import { useTwoPhaseEnter } from "@musepi/client-core/src/lib/use-two-phase-enter";
import { GuiSelect, HeightMorph, Icon, shortcutLabel } from "@musepi/client-ui-primitives";
import { MENU_ANIM_MS, useBackdropDismiss } from "@musepi/client-ui-primitives/client";
import { ScrollEdgeBlur } from "@musepi/client-ui-primitives/src/client/ScrollEdgeBlur";
import { ArrowUp, LayoutGrid, Loader2, MessageSquare, Rocket, Search, Sparkles, X } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
	executeSearchAgentIntent,
	formatShortModelLabel,
	runLiveSearchAgent,
	SEARCH_AGENT_AUTO_VALUE,
	type SearchAgentState,
	searchBilingualSettings,
	useSearchAgentModel,
} from "./search-agent";
import { navGroups, SearchAgentCard } from "./SettingsNav";

type PaletteTab = "all" | "actions" | "sessions";

/** One session-title tier step is worth this many body matches: a title hit
 *  always outranks the daemon's content hits, while the tiers still order the
 *  titles themselves. */
const TITLE_SCORE_WEIGHT = 20;

interface SearchRow {
	sessionId: string;
	label: string;
	count: number;
	snippet: string;
}

let cachedHighlightQuery = "";
let cachedHighlightRe: RegExp | null = null;

function highlightRegexFor(query: string): RegExp | null {
	const key = query.trim();
	if (key === cachedHighlightQuery) return cachedHighlightRe;
	const tokens = key
		.split(/\s+/)
		.filter(Boolean)
		.sort((a, b) => b.length - a.length);
	cachedHighlightQuery = key;
	cachedHighlightRe =
		tokens.length === 0
			? null
			: new RegExp(`(${tokens.map(tok => tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
	return cachedHighlightRe;
}

/** Highlight matched query tokens inline, falling back to subsequence chars for fuzzy hits. */
function highlightMatch(text: string, query: string): ReactNode {
	const re = highlightRegexFor(query);
	if (!re) return text;
	const parts = text.split(re);
	if (parts.length > 1) {
		return parts.map((part, i) =>
			i % 2 === 1 ? (
				<mark key={i} className="gui-palette-mark">
					{part}
				</mark>
			) : (
				part
			),
		);
	}
	// Fuzzy subsequence fallback (e.g. "nwt" -> "New Task", "apr" -> "Appearance").
	const needle = query.trim().replace(/\s+/g, "").toLowerCase();
	if (!needle) return text;
	const lower = text.toLowerCase();
	const matched = new Set<number>();
	let cursor = 0;
	for (let i = 0; i < lower.length && cursor < needle.length; i++) {
		if (lower[i] === needle[cursor]) {
			matched.add(i);
			cursor++;
		}
	}
	if (cursor < needle.length) return text;
	const nodes: ReactNode[] = [];
	let buf = "";
	let inMark = false;
	const flush = (key: number): void => {
		if (!buf) return;
		nodes.push(
			inMark ? (
				<mark key={key} className="gui-palette-mark">
					{buf}
				</mark>
			) : (
				buf
			),
		);
		buf = "";
	};
	for (let i = 0; i < text.length; i++) {
		const hit = matched.has(i);
		if (hit !== inMark) {
			flush(i);
			inMark = hit;
		}
		buf += text[i];
	}
	flush(text.length);
	return nodes;
}

/**
 * Command palette (ZCode/openchamber parity, ⌘K / sidebar 搜索): quick
 * actions (建议 + 面板) and cross-session message search (daemon
 * session.search), with arrow-key navigation and Enter to run. The 文件 tab
 * of the reference palette needs a daemon file-search RPC that does not
 * exist yet, so the tabs are 全部 / 操作 / 任务.
 */
export function CommandPalette({
	open,
	onClose,
	rpc,
	sessions,
	onNewSession,
	onOpenWorkspace,
	onSettings,
	onToggleSidebar,
	onToggleTerminal,
	onTogglePreview,
	onSelectSession,
	onOpenCapability,
	onToggleFocusMode,
	onOpenShortcuts,
	onImportSessions,
	onShowWhatsNew,
	onOpenSetting,
}: {
	open: boolean;
	onClose(): void;
	rpc: RpcClient;
	/** Recent sessions (label lookup for search results). */
	sessions: { id: string; label: string }[];
	onNewSession(): void;
	onOpenWorkspace(): void;
	onSettings(): void;
	onToggleSidebar(): void;
	onToggleTerminal(): void;
	onTogglePreview(): void;
	onSelectSession(id: string): void;
	/** 能力中心 (设计稿 05): optional — the palette item hides when absent. */
	onOpenCapability?(): void;
	/** 专注模式 / 快捷键 / 导入会话 / 新功能 — optional so a host without the
	 *  surface hides the row instead of offering a dead command. */
	onToggleFocusMode?(): void;
	onOpenShortcuts?(): void;
	onImportSessions?(): void;
	onShowWhatsNew?(): void;
	/** Open a settings page (and optionally scroll to one schema row). */
	onOpenSetting?(section: string, key: string): void;
}): ReactNode {
	const [query, setQuery] = useState("");
	const [tab, setTab] = useState<PaletteTab>("all");
	// Seed for the next open (openchamber parity: the palette remembers the
	// last query). Written on close, read back on open — never while typing.
	const [seed, setSeed] = useState("");
	const [rows, setRows] = useState<SearchRow[] | null>(null);
	const [searching, setSearching] = useState(false);
	const [active, setActive] = useState(0);
	const [configOpen, setConfigOpen] = useState(false);
	const [agentState, setAgentState] = useState<SearchAgentState>({ status: "idle" });
	const [agentStatus, setAgentStatus] = useState<{ ok: boolean; message: string } | null>(null);
	const abortRef = useRef<AbortController | null>(null);
	const searchModel = useSearchAgentModel(rpc);
	const shortModelLabel = formatShortModelLabel(searchModel.effectiveModel);
	const pendingSelectRef = useRef(false);
	// Only keyboard navigation (↑/↓) may scroll the active row into view.
	// Running scrollIntoView on mouse hover causes hovering near the top/bottom
	// edge (especially with scroll-margin) to shift rows under the cursor and
	// trigger a runaway hover-scroll loop.
	const scrollActiveIntoViewRef = useRef(false);
	const pointerMovedRef = useRef(false);
	const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);
	const inputRef = useRef<HTMLInputElement | null>(null);
	// Stay mounted through the exit (Pop/DialogFrame parity): the parent
	// renders us unconditionally and drives `open`; closing plays
	// gui-menu-out before unmounting. Two-phase enter via the hook.
	const [visible, setVisible] = useState(open);
	const [closing, setClosing] = useState(false);
	// On a closed → open transition the first render still returns null while
	// `visible` catches up. Arm the trap only after the dialog has mounted;
	// otherwise it captures no opener, installs no Tab handler, and never retries.
	const dialogRef = useFocusTrap<HTMLDivElement>(open && visible);
	const enteredCls = useTwoPhaseEnter(open);
	// Opened by the capsule's shared-surface morph: the browser owns the
	// geometry for this open cycle, so the palette's own two-phase entrance
	// must stay suppressed (DialogFrame parity) — otherwise it replays when
	// the transition marker leaves and reads as a flash after the morph.
	const vtSuppressedRef = useRef(false);
	if (!open) {
		vtSuppressedRef.current = false;
	} else if (typeof document !== "undefined" && document.documentElement.classList.contains("gui-view-transition")) {
		vtSuppressedRef.current = true;
	}
	const vtSuppressed = vtSuppressedRef.current;
	useScrollShadow(listRef);
	useEffect(() => {
		if (open) {
			setVisible(true);
			setClosing(false);
			// Re-seed on open only: a ⌘K toggle restores the last query and
			// selects it so typing immediately replaces it while arrow keys keep it.
			if (seed) {
				setQuery(seed);
				pendingSelectRef.current = true;
			}
			return;
		}
		// Capture the query for the next open (openchamber parity: the palette
		// remembers it, so ⌘K does not wipe a half-typed search).
		setSeed(query);
		setConfigOpen(false);
		setClosing(true);
		const t = setTimeout(() => {
			setVisible(false);
			setClosing(false);
		}, MENU_ANIM_MS);
		return () => clearTimeout(t);
	}, [open]);

	useLayoutEffect(() => {
		if (!open || !visible || !pendingSelectRef.current) return;
		pendingSelectRef.current = false;
		inputRef.current?.select();
	}, [open, visible, query]);

	// Pasting a full session id resolves to exactly that session (openchamber
	// parity). Fuzzy text search cannot do this: an id is a long hex string
	// that never matches a label, so pasting a copied id got "no results".
	const exactSession = useMemo(() => {
		const q = query.trim();
		if (!q) return null;
		return sessions.find(s => s.id === q) ?? null;
	}, [query, sessions]);
	// Cross-session message search (debounced), like the daemon's search.
	useEffect(() => {
		if (open) {
			setActive(0);
			const q = query.trim();
			if (!q) {
				setRows(null);
				setSearching(false);
				return;
			}
			// An exact session id resolves locally — a fuzzy search would never
			// match it anyway, so skip the round trip entirely.
			if (exactSession) {
				setRows(null);
				setSearching(false);
				return;
			}
			let cancelled = false;
			setSearching(true);
			const id = setTimeout(() => {
				void rpc
					.request<{
						matches: {
							sessionId: string;
							content: string;
							timestamp: string;
						}[];
						sessions: { sessionId: string; messageCount: number }[];
					}>("session.search", { query: q, limit: 40 })
					.then(res => {
						if (cancelled) return;
						const counts = new Map((res?.sessions ?? []).map(s => [s.sessionId, s.messageCount]));
						const labelsById = new Map(sessions.map(s => [s.id, s.label]));
						const labelOf = (id: string): string => labelsById.get(id) ?? t("transcript.untitledSession");
						const seen = new Map<string, SearchRow>();
						for (const m of res?.matches ?? []) {
							if (!seen.has(m.sessionId)) {
								seen.set(m.sessionId, {
									sessionId: m.sessionId,
									label: labelOf(m.sessionId),
									count: counts.get(m.sessionId) ?? 1,
									snippet: m.content.trim().slice(0, 90),
								});
							}
						}
						setRows([...seen.values()].slice(0, 12));
						setSearching(false);
					})
					.catch(() => {
						if (cancelled) return;
						setRows([]);
						setSearching(false);
					});
			}, 250);
			return () => {
				cancelled = true;
				clearTimeout(id);
			};
		}
		// Closed: defer the reset until the exit animation finished so the
		// list doesn't collapse mid-fade.
		if (!visible) {
			abortRef.current?.abort();
			abortRef.current = null;
			setQuery("");
			setRows(null);
			setAgentState({ status: "idle" });
			setAgentStatus(null);
		}
		return;
	}, [query, open, visible, rpc, sessions, exactSession]);

	useEffect(() => {
		abortRef.current?.abort();
		abortRef.current = null;
		setAgentState({ status: "idle" });
		setAgentStatus(null);
	}, [query]);

	useEffect(() => () => abortRef.current?.abort(), []);

	const cancelAgent = useCallback((): void => {
		abortRef.current?.abort();
		abortRef.current = null;
		setAgentState({ status: "idle" });
	}, []);

	useEffect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent): void => {
			if (e.key === "Escape") {
				// Claim the key (lib/escape-stop): unclaimed Escape interrupts
				// the running turn. If an AI search request is running, cancel it first.
				e.preventDefault();
				if (agentState.status === "thinking") cancelAgent();
				else onClose();
			} else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
				e.preventDefault();
				const count = listRef.current?.querySelectorAll("[data-palette-row]").length ?? 0;
				if (count === 0) return;
				const delta = e.key === "ArrowDown" ? 1 : -1;
				pointerMovedRef.current = false;
				scrollActiveIntoViewRef.current = true;
				setActive(n => (n + delta + count) % count);
			} else if ((e.key === "Home" || e.key === "End") && !inputRef.current?.value) {
				const count = listRef.current?.querySelectorAll("[data-palette-row]").length ?? 0;
				if (count === 0) return;
				e.preventDefault();
				pointerMovedRef.current = false;
				scrollActiveIntoViewRef.current = true;
				setActive(e.key === "Home" ? 0 : count - 1);
			} else if (
				(e.ctrlKey || e.metaKey) &&
				!e.altKey &&
				!e.shiftKey &&
				(e.key === "1" || e.key === "2" || e.key === "3")
			) {
				e.preventDefault();
				const next: PaletteTab = e.key === "1" ? "all" : e.key === "2" ? "actions" : "sessions";
				setTab(next);
				setActive(0);
				inputRef.current?.focus();
			}
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [open, onClose]);

	const run = (fn: () => void, sourceEl?: HTMLElement | null): void => {
		const target =
			sourceEl ?? (document.querySelector(".gui-palette-row--active, [aria-selected='true']") as HTMLElement | null);
		if (target) playSpeedline(target, { durationMs: 220 });
		tapFeedback();
		fn();
		onClose();
	};

	// Every visible row, flattened for keyboard navigation. Sections own the
	// grouping; only this list owns the index, so sections never hand-compute
	// offsets when a tab or query change reshuffles them.
	interface PaletteItem {
		icon: string;
		label: string;
		/** Every language the label was declared in; a query in either one finds
		 *  the row, so a command keeps its name across a UI language switch. */
		terms?: readonly string[];
		/** Keyboard shortcut keycap (formatted with shortcutLabel). */
		hint?: string;
		/** Metadata pill (e.g. settings section label or message match count). */
		tag?: string;
		snippet?: string;
		fn(): void;
	}

	/** A command row: the label renders in the current locale, and the search
	 *  matches both languages through the shared text-search primitive. */
	const command = (icon: string, key: TranslationKey, fn: () => void, hint?: string): PaletteItem => ({
		icon,
		label: t(key),
		terms: [t(key), tFor("en-US", key)],
		hint,
		fn,
	});

	const queryText = query.trim();

	const actions: PaletteItem[] = [
		command("add-circle", "settings.newTask", onNewSession, "⌘N"),
		command("folder-open", "settings.addProject", onOpenWorkspace, "⌘O"),
		command("settings-3", "settings.settings", onSettings),
	];
	const panels: PaletteItem[] = [
		command("layout-left", "settings.toggleSidebar", onToggleSidebar, "⌘B"),
		command("terminal-box", "general.toggleTerminal", onToggleTerminal, "⌘J"),
		command("equalizer-2", "general.togglePreview", onTogglePreview, "⌘E"),
		...(onToggleFocusMode ? [command("fullscreen", "general.focusMode", onToggleFocusMode, "⌘⇧E")] : []),
		...(onOpenCapability ? [command("star", "tools.capabilityCenter", onOpenCapability)] : []),
		// openchamber parity: a Reload UI escape hatch. Every renderer-side
		// recovery path (a stale extension slot, derived state blown away by a
		// hot reload) bottoms out in one full reload; without this command the
		// user has to restart the window by hand.
		command("refresh", "general.reloadUi", () => window.location.reload()),
	];
	/** Commands that open an existing surface rather than move the layout. */
	const more: PaletteItem[] = [
		...(onOpenShortcuts ? [command("command", "general.keyboardShortcuts", onOpenShortcuts)] : []),
		...(onImportSessions ? [command("download", "settings.importSessions", onImportSessions)] : []),
		...(onShowWhatsNew ? [command("notification-3", "settings.whatSNew", onShowWhatsNew)] : []),
	];

	/** Title hits over the local session list, through the same primitive the
	 *  settings search uses: the daemon only searches message bodies, so a
	 *  session named after the query is scored here. */
	const titleHits = useMemo(() => {
		if (!queryText) return new Map<string, number>();
		const hits = new TextSearchIndex(sessions, session => ({ fuzzy: [session.label] })).rank(queryText);
		return new Map(hits.map(hit => [hit.item.id, hit.score]));
	}, [queryText, sessions]);

	/** Sessions in relevance order — never the daemon's arrival order.
	 *  Title hits come from the local session list (the daemon only searches
	 *  message bodies), body hits carry their match count, and both are
	 *  ranked together: any title hit outranks a session with many loose body
	 *  matches, while a heavily-hit body outranks a session with no title hit. */
	const sessionRows = useMemo<PaletteItem[]>(() => {
		const untitled = t("transcript.untitledSession");
		if (exactSession) {
			return [
				{
					icon: "chat-1",
					label: exactSession.label || untitled,
					fn: () => onSelectSession(exactSession.id),
				},
			];
		}
		if (!queryText) {
			return sessions.slice(0, 8).map(s => ({
				icon: "chat-1",
				label: s.label || untitled,
				fn: () => onSelectSession(s.id),
			}));
		}
		const byId = new Map<string, SearchRow>();
		for (const row of rows ?? []) byId.set(row.sessionId, row);
		for (const session of sessions) {
			if (byId.has(session.id) || !titleHits.has(session.id)) continue;
			byId.set(session.id, { sessionId: session.id, label: session.label, count: 0, snippet: "" });
		}
		const ranked = [...byId.values()]
			.map(row => ({
				row,
				score: (titleHits.get(row.sessionId) ?? 0) * TITLE_SCORE_WEIGHT + Math.min(row.count, 40),
			}))
			.sort((a, b) => b.score - a.score || b.row.count - a.row.count);
		return ranked.slice(0, 12).map(({ row }) => ({
			icon: "chat-1",
			label: row.label || untitled,
			tag: row.count > 0 ? String(row.count) : undefined,
			snippet: row.snippet || undefined,
			fn: () => onSelectSession(row.sessionId),
		}));
	}, [exactSession, queryText, rows, sessions, onSelectSession, titleHits]);

	/** Settings pages and schema rows for the current query. Combines the
	 *  live schema index (`settings.schema {all:true}`) with the rich bilingual
	 *  keyword catalog so Chinese/English phrases (e.g. "git 账号", "语音播报",
	 *  "深色模式") resolve instantaneously. */
	const settingRows = useSettingSearchRows(rpc);
	const settingPages = useMemo(() => navGroups([], { contributionsKnown: false }).flatMap(group => group.items), []);
	const settingPageLabels = useMemo(
		() => new Map(settingPages.map(item => [item.id, item.label] as const)),
		[settingPages],
	);
	const settingItems = useMemo<PaletteItem[]>(() => {
		if (!queryText || !onOpenSetting) return [];
		const items: PaletteItem[] = [];
		const seen = new Set<string>();
		const pageIndex = new TextSearchIndex(settingPages, item => ({ fuzzy: [item.label, item.id] }));
		for (const item of pageIndex.search(queryText).slice(0, 6)) {
			const dedupe = `page:${item.id}`;
			if (seen.has(dedupe)) continue;
			seen.add(dedupe);
			items.push({
				icon: item.icon,
				label: item.label,
				tag: t("settings.settings"),
				fn: () => onOpenSetting(item.id, ""),
			});
		}
		for (const hit of searchBilingualSettings(queryText, { limit: 6 })) {
			const dedupe = hit.settingKey ? `row:${hit.section}:${hit.settingKey}` : `page:${hit.section}`;
			if (seen.has(dedupe)) continue;
			seen.add(dedupe);
			items.push({
				icon: hit.icon,
				label: settingPageLabels.get(hit.section) ?? hit.title,
				tag: t("settings.settings"),
				fn: () => onOpenSetting(hit.section, hit.settingKey ?? ""),
			});
		}
		for (const row of matchSettingRows(settingRows, queryText, 6)) {
			const dedupe = `row:${row.section}:${row.key}`;
			if (seen.has(dedupe)) continue;
			seen.add(dedupe);
			items.push({
				icon: "settings-3",
				label: tLoose(row.label),
				tag: settingPageLabels.get(row.section) ?? t("settings.settings"),
				snippet: row.description ? tLoose(row.description) : undefined,
				fn: () => onOpenSetting(row.section, row.key),
			});
		}
		return items;
	}, [onOpenSetting, queryText, settingPageLabels, settingPages, settingRows]);

	const runAgentAction = useCallback(async (): Promise<void> => {
		if (!queryText) return;
		tapFeedback();
		abortRef.current?.abort();
		const controller = new AbortController();
		abortRef.current = controller;
		setAgentStatus(null);
		setAgentState({ status: "thinking", query: queryText, model: searchModel.effectiveModel });
		const result = await runLiveSearchAgent({
			query: queryText,
			rpc,
			model: searchModel.effectiveModel,
			signal: controller.signal,
		});
		if (abortRef.current !== controller) return;
		abortRef.current = null;
		if (!result) {
			setAgentState({ status: "idle" });
			return;
		}
		setAgentState(result);
	}, [queryText, rpc, searchModel.effectiveModel]);

	const applyLocalFallback = useCallback(async (): Promise<void> => {
		if (!queryText) return;
		const result = await executeSearchAgentIntent({
			query: queryText,
			rpc,
			model: searchModel.effectiveModel,
			onNavigate: onOpenSetting ? (section, key) => onOpenSetting(section, key ?? "") : undefined,
			onSelectSession,
			sectionLabel: section => settingPageLabels.get(section) ?? section,
		});
		setAgentState({ status: "idle" });
		setAgentStatus({ ok: result.ok, message: result.message });
	}, [onOpenSetting, onSelectSession, queryText, rpc, searchModel.effectiveModel, settingPageLabels]);

	const continueInChat = useCallback(
		async (q: string): Promise<void> => {
			const result = await executeSearchAgentIntent({
				query: q,
				rpc,
				model: searchModel.effectiveModel,
				onSelectSession: id => {
					onSelectSession(id);
					onClose();
				},
				sectionLabel: section => settingPageLabels.get(section) ?? section,
				forceLiveAgent: true,
			});
			if (result.ok) setAgentState({ status: "idle" });
			setAgentStatus({ ok: result.ok, message: result.message });
		},
		[onClose, onSelectSession, rpc, searchModel.effectiveModel, settingPageLabels],
	);

	const showAskAiRow = tab !== "sessions" && queryText.length > 0;

	// A query filters the commands too, ranked by the same tiers: with "鹅鹅"
	// typed, the three unrelated suggestions must not sit above the session
	// that actually matched.
	const matchItems = (items: readonly PaletteItem[]): PaletteItem[] => [
		...new TextSearchIndex(items, item => ({ fuzzy: item.terms ?? [item.label] })).search(queryText),
	];
	const actionRows = matchItems(actions);
	const panelRows = matchItems(panels);
	const moreRows = matchItems(more);
	const actionTotal = actionRows.length + panelRows.length + moreRows.length + settingItems.length;
	const sessionTotal = sessionRows.length;
	const allTotal = actionTotal + sessionTotal;
	const tabOptions: SegmentedOption<PaletteTab>[] = [
		{
			value: "all",
			label: t("tools.all"),
			icon: LayoutGrid,
			badge: queryText && allTotal > 0 ? allTotal : undefined,
		},
		{
			value: "actions",
			label: t("general.actions"),
			icon: Rocket,
			badge: queryText && actionTotal > 0 ? actionTotal : undefined,
		},
		{
			value: "sessions",
			label: t("general.sessions"),
			icon: MessageSquare,
			badge: queryText && sessionTotal > 0 ? sessionTotal : undefined,
		},
	];

	const sections: { title: string; rows: PaletteItem[] }[] = [];
	if (tab !== "sessions") {
		if (actionRows.length > 0) sections.push({ title: t("general.suggestions"), rows: actionRows });
		if (panelRows.length > 0) sections.push({ title: t("general.panels"), rows: panelRows });
		if (moreRows.length > 0) sections.push({ title: t("general.moreActions"), rows: moreRows });
		if (settingItems.length > 0) sections.push({ title: t("settings.settings"), rows: settingItems });
	}
	if (tab !== "actions" && sessionRows.length > 0) {
		sections.push({
			title: queryText ? t("general.sessions") : t("general.recentSessions"),
			rows: sessionRows,
		});
	}
	if (showAskAiRow) {
		sections.push({
			title: t("settings.searchAgentSend"),
			rows: [
				{
					icon: "sparkling",
					label: t("settings.searchAgentRowAsk"),
					snippet: t("settings.searchAgentRowAskHint", { model: shortModelLabel }),
					tag: shortModelLabel,
					hint: "⇧↵",
					fn: () => void runAgentAction(),
				},
			],
		});
	}
	const items = sections.flatMap(section => section.rows);
	const rowThumb = useSlidingThumb(open && items[active] ? `${tab}:${queryText}:${active}:${items.length}` : null);
	useEffect(() => {
		setActive(current => Math.max(0, Math.min(current, items.length - 1)));
	}, [items.length]);
	useEffect(() => {
		if (!scrollActiveIntoViewRef.current) return;
		scrollActiveIntoViewRef.current = false;
		const list = listRef.current;
		if (!list) return;
		// Row 0 sits directly below the first section heading ("建议"); calling
		// scrollIntoView on row 0 aligns it to the top edge of the scroller and
		// clips the section heading halfway above the viewport.
		if (active === 0) {
			list.scrollTop = 0;
			return;
		}
		list.querySelector<HTMLElement>(`[data-palette-row="${active}"]`)?.scrollIntoView({ block: "nearest" });
	}, [active]);
	useEffect(() => {
		if (open && listRef.current) listRef.current.scrollTop = 0;
	}, [open, tab, queryText]);

	// Row index per section, computed once: a filtered section shrinks without
	// renumbering the ones after it.
	const sectionOffsets = sections.map((_, index) =>
		sections.slice(0, index).reduce((sum, section) => sum + section.rows.length, 0),
	);

	// A close that rides the capsule's shared-surface morph: the browser
	// captures the open palette as the morphing snapshot and the page behind
	// it as the new state. This component still keeps its own copy mounted
	// for the ordinary exit animation (two-phase enter), and the morph marks
	// that copy unnamed for the new snapshot — so it painted a second,
	// full-size palette behind the shrinking snapshot ("two dialogs" during
	// the close flight). Hide the mounted copy while <html> carries the
	// transition marker; a plain close with no morph keeps its own exit.
	const vtLeaving =
		!open &&
		visible &&
		typeof document !== "undefined" &&
		document.documentElement.classList.contains("gui-view-transition");

	const backdropDismiss = useBackdropDismiss(onClose);

	if (!visible) return null;
	return createPortal(
		<div className={`gui-palette-backdrop${closing ? " gui-palette-backdrop--closing" : ""}`} {...backdropDismiss}>
			<div
				ref={dialogRef}
				className={`gui-palette${vtLeaving ? " gui-palette--vt-leaving" : vtSuppressed ? " gui-palette--static" : enteredCls ? " gui-palette--entered" : ""}${closing ? " gui-palette--closing" : ""}`}
				role="dialog"
				aria-modal="true"
				aria-label={t("settings.search")}
				onClick={e => e.stopPropagation()}
				onKeyDown={e => {
					if (
						e.key === "Enter" &&
						!e.defaultPrevented &&
						!e.nativeEvent.isComposing &&
						e.keyCode !== 229 &&
						e.target === inputRef.current
					) {
						if ((e.shiftKey || e.ctrlKey || e.metaKey) && queryText) {
							e.preventDefault();
							void runAgentAction();
							return;
						}
						const item = items[active];
						if (item) {
							e.preventDefault();
							// Executing the explicit "Ask AI" row keeps the palette open to show the response card.
							if (showAskAiRow && item.label === t("settings.searchAgentRowAsk")) {
								void runAgentAction();
							} else {
								run(item.fn);
							}
						} else if (queryText) {
							e.preventDefault();
							void runAgentAction();
						}
					}
				}}
			>
				<div className="gui-palette-search">
					<Search className="gui-palette-search-icon h-4 w-4" aria-hidden="true" />
					<input
						ref={inputRef}
						role="combobox"
						aria-autocomplete="list"
						aria-controls="gui-palette-listbox"
						aria-expanded={open}
						aria-activedescendant={items[active] ? `gui-palette-option-${active}` : undefined}
						value={query}
						onChange={e => setQuery(e.target.value)}
						placeholder={t("general.searchActionsTasksMessages")}
						spellCheck={false}
						autoComplete="off"
					/>
					{searching && <Loader2 className="gui-palette-spinner h-3.5 w-3.5" aria-hidden="true" />}
					{query && (
						<button
							type="button"
							tabIndex={-1}
							className="gui-palette-clear"
							aria-label={t("settings.clear")}
							onClick={() => {
								setQuery("");
								setSeed("");
								inputRef.current?.focus();
							}}
						>
							<X className="h-3.5 w-3.5" aria-hidden="true" />
						</button>
					)}
					{queryText && (
						<button
							type="button"
							tabIndex={-1}
							className="gui-search-agent-send"
							data-palette-agent-send=""
							disabled={agentState.status === "thinking"}
							title={`${t("settings.searchAgentSend")} · ${shortModelLabel}`}
							aria-label={t("settings.searchAgentSend")}
							onClick={() => void runAgentAction()}
						>
							<ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
						</button>
					)}
					<kbd className="gui-palette-esc" aria-hidden="true">
						Esc
					</kbd>
				</div>
				<div className="gui-palette-bar" onMouseDown={e => e.preventDefault()}>
					<Segmented
						value={tab}
						options={tabOptions}
						className="gui-palette-seg"
						ariaLabel={t("settings.search")}
						onChange={next => {
							setTab(next);
							setActive(0);
						}}
					/>
				</div>
				<div className="gui-scroll-frame gui-scroll-frame--dissolve gui-palette-frame">
					<div
						className="gui-palette-body"
						id="gui-palette-listbox"
						data-scroll-dissolve-target="both"
						role="listbox"
						ref={listRef}
						onScroll={() => {
							pointerMovedRef.current = false;
							rowThumb.onScroll();
						}}
						onPointerMove={e => {
							const prev = lastPointerRef.current;
							if (!prev || Math.abs(e.clientX - prev.x) > 1 || Math.abs(e.clientY - prev.y) > 1) {
								lastPointerRef.current = { x: e.clientX, y: e.clientY };
								pointerMovedRef.current = true;
							}
						}}
					>
						{(agentState.status !== "idle" || agentStatus) && (
							<div className="mx-2 mb-2 flex flex-col gap-1" data-search-agent-action="">
								{agentState.status !== "idle" && (
									<SearchAgentCard
										state={agentState}
										rpc={rpc}
										sectionLabel={section => settingPageLabels.get(section) ?? section}
										onCancel={cancelAgent}
										onRetry={() => void runAgentAction()}
										onDismiss={cancelAgent}
										onNavigate={
											onOpenSetting
												? (section, key) => {
														onOpenSetting(section, key ?? "");
														onClose();
													}
												: undefined
										}
										onContinueChat={q => void continueInChat(q)}
										onApplyLocalFallback={() => void applyLocalFallback()}
										onApplied={() =>
											setAgentState(prev => (prev.status === "proposal" ? { ...prev, applied: true } : prev))
										}
									/>
								)}
								{agentStatus && (
									<div
										role="status"
										data-search-agent-status=""
										className={`truncate px-1 text-[11px] font-medium ${
											agentStatus.ok ? "text-[var(--color-ok,var(--ok))]" : "text-[var(--color-text-muted)]"
										}`}
									>
										{agentStatus.message}
									</div>
								)}
							</div>
						)}
						{/* 高度形变 (HeightMorph): a tab switch morphs the panel from the
						 * old body height, instead of snapping to the new one. Only the
						 * tab is the morph key — typing already streams rows in, and a
						 * height spring per keystroke would read as jitter. */}
						<HeightMorph morphKey={tab}>
							{sections.length === 0 && agentState.status === "idle" ? (
								<div className="gui-palette-empty">
									<Search className="gui-palette-empty-icon h-5 w-5" aria-hidden="true" />
									<span>{searching ? "…" : t("general.noResults")}</span>
									{queryText && !searching && (
										<button
											type="button"
											tabIndex={-1}
											className="gui-palette-empty-reset"
											onClick={() => {
												setQuery("");
												setSeed("");
												setTab("all");
												inputRef.current?.focus();
											}}
										>
											{t("settings.clear")}
										</button>
									)}
								</div>
							) : (
								<div className="gui-palette-list" ref={rowThumb.setRoot}>
									<span
										className="gui-slide-thumb gui-palette-thumb"
										ref={rowThumb.thumbRef}
										aria-hidden="true"
									/>
									{sections.map((section, sectionIndex) => (
										<div className="gui-palette-section" key={section.title}>
											<div className="gui-palette-section-title">
												<span>{section.title}</span>
												<span className="gui-palette-section-count">{section.rows.length}</span>
											</div>
											{section.rows.map((row, rowIndex) => {
												const idx = sectionOffsets[sectionIndex] + rowIndex;
												const isActive = active === idx;
												return (
													<button
														key={`${row.label}-${idx}`}
														type="button"
														role="option"
														id={`gui-palette-option-${idx}`}
														aria-selected={isActive}
														tabIndex={-1}
														data-palette-row={idx}
														data-thumb-active={isActive ? "" : undefined}
														className={`gui-palette-row${isActive ? " gui-palette-row--active" : ""}`}
														onMouseEnter={() => {
															if (!pointerMovedRef.current || active === idx) return;
															scrollActiveIntoViewRef.current = false;
															setActive(idx);
														}}
														onMouseMove={() => {
															if (!pointerMovedRef.current || active === idx) return;
															scrollActiveIntoViewRef.current = false;
															setActive(idx);
														}}
														onClick={event => run(row.fn, event.currentTarget)}
													>
														<span className="gui-palette-row-icon" aria-hidden="true">
															<Icon name={row.icon as never} className="h-3.5 w-3.5" />
														</span>
														<span className="min-w-0 flex-1">
															<span className="gui-palette-row-label block truncate text-left">
																{highlightMatch(row.label, queryText)}
															</span>
															{row.snippet && (
																<span className="gui-palette-row-snippet block truncate text-left">
																	{highlightMatch(row.snippet, queryText)}
																</span>
															)}
														</span>
														{row.tag && <span className="gui-palette-tag">{row.tag}</span>}
														{row.hint && (
															<span className="gui-palette-kbd">{shortcutLabel(row.hint)}</span>
														)}
													</button>
												);
											})}
										</div>
									))}
								</div>
							)}
						</HeightMorph>
					</div>
					<ScrollEdgeBlur edge="top" />
					<ScrollEdgeBlur edge="end" />
				</div>
				<div
					id="gui-palette-config-drawer"
					className={`gui-palette-drawer${configOpen ? " gui-palette-drawer--open" : ""}`}
					data-palette-config-drawer=""
				>
					<div className="min-h-0 overflow-hidden">
						{configOpen && (
							<div className="flex items-center gap-2 px-3.5 py-2">
								<div className="flex min-w-0 flex-1 items-center gap-2" data-search-agent-model-picker="">
									<span className="flex-none text-[11.5px] text-[var(--color-text-muted)]">
										{t("settings.searchAgentModelLabel")}
									</span>
									<GuiSelect
										className="min-w-0 flex-1 text-[11.5px]"
										ariaLabel={t("settings.searchAgentModelLabel")}
										value={searchModel.selectedModel ?? SEARCH_AGENT_AUTO_VALUE}
										options={searchModel.options}
										onChange={searchModel.setSelectedModel}
									/>
								</div>
								<button
									type="button"
									className="gui-palette-config"
									onClick={event => run(onSettings, event.currentTarget)}
								>
									<Icon name="settings-3" className="h-3.5 w-3.5" />
									<span>{t("settings.settings")}</span>
								</button>
							</div>
						)}
					</div>
				</div>
				<div className="gui-palette-footer">
					<div className="flex min-w-0 items-center gap-2">
						<button
							type="button"
							className={`gui-palette-config${configOpen ? " gui-palette-config--active" : ""}`}
							aria-expanded={configOpen}
							aria-controls="gui-palette-config-drawer"
							onClick={() => setConfigOpen(open => !open)}
						>
							<Icon name="settings-3" className="h-3.5 w-3.5" />
							<span>{t("general.configure")}</span>
						</button>
						<span
							className="inline-flex max-w-[150px] items-center gap-1 rounded-[var(--radius-full)] bg-[color-mix(in_oklab,var(--color-text)_5%,transparent)] px-2 py-0.5 text-[11px] leading-[1.3] text-[var(--color-text-faint)]"
							data-palette-model-pill=""
							title={searchModel.effectiveModel ?? t("settings.searchAgentModelAuto")}
						>
							<Sparkles className="h-2.5 w-2.5 flex-none text-[var(--color-accent)]" aria-hidden="true" />
							<span className="truncate">{formatShortModelLabel(searchModel.effectiveModel)}</span>
						</span>
					</div>
					<div className="gui-palette-hints" aria-hidden="true">
						<span className="gui-palette-hint">
							<kbd>↑↓</kbd>
						</span>
						<span className="gui-palette-hint">
							<kbd>↵</kbd>
						</span>
						<span className="gui-palette-hint">
							<kbd>{shortcutLabel("⌘1–3")}</kbd>
						</span>
					</div>
				</div>
			</div>
		</div>,
		/* Inside the React root (not body) so delegated listeners fire. */
		document.getElementById("root") ?? document.body,
	);
}
