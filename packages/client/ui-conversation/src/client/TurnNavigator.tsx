import { getLocaleSnapshot, nearBottomTolerancePx, type TurnIndexItem, t } from "@musepi/client-core";
import { ArrowUp as ArrowUpIconData, LoaderCircle as LoaderCircleIconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { FocusEvent as ReactFocusEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PacMan } from "./pac-man";
import "./turn-navigator.css";

/** Chat-mode source: one record per turn from the daemon index, plus the
 *  paging state for history the index does not cover yet. */
export interface TurnNavigatorDataSource {
	turns: readonly TurnIndexItem[];
	/** Daemon still has history older than the index — the load control pages it. */
	hasMoreAbove: boolean;
	/** A page is in flight; the control owns its own pending state. */
	loadingOlder: boolean;
	onRequestOlder?: () => void;
}

/** Optional enriched turn metadata that callers or future daemon payloads may attach. */
interface EnrichedTurnMeta {
	replySummary?: string;
	assistantSummary?: string;
	compactedBefore?: boolean;
	topicBreak?: boolean;
}

export type TurnNavigatorSide = "right" | "left";
export type TurnNavigatorStyle = "burger" | "pacman";

/** Client-local preference, versioned like the shortcut registry
 *  (`musepi.shortcut-bindings.v1`). The pre-rename `omp-collab-turnrail-*`
 *  scalars are read once, folded in, and removed. */
export const TURN_NAV_KEY = "musepi.turn-navigator.v1";
export const TURN_NAV_CHANGED_EVENT = "musepi-turn-navigator-changed";
const LEGACY_SIDE_KEY = "omp-collab-turnrail-side";
const LEGACY_STYLE_KEY = "omp-collab-turnrail-style";

interface TurnNavigatorPref {
	side: TurnNavigatorSide;
	style: TurnNavigatorStyle;
}

const DEFAULT_PREF: TurnNavigatorPref = { side: "right", style: "burger" };

function normalizeSide(value: unknown): TurnNavigatorSide | null {
	return value === "left" || value === "right" ? value : null;
}

function normalizeStyle(value: unknown): TurnNavigatorStyle | null {
	return value === "burger" || value === "pacman" ? value : null;
}

/** Fold the old scalar keys into the versioned one and drop them. */
function migrateLegacyPref(): TurnNavigatorPref | null {
	try {
		const side = normalizeSide(localStorage.getItem(LEGACY_SIDE_KEY));
		const style = normalizeStyle(localStorage.getItem(LEGACY_STYLE_KEY));
		if (side === null && style === null) return null;
		const pref: TurnNavigatorPref = { side: side ?? DEFAULT_PREF.side, style: style ?? DEFAULT_PREF.style };
		localStorage.setItem(TURN_NAV_KEY, JSON.stringify(pref));
		localStorage.removeItem(LEGACY_SIDE_KEY);
		localStorage.removeItem(LEGACY_STYLE_KEY);
		return pref;
	} catch {
		return null;
	}
}

/** Read the preference; corrupt or absent state falls back to the migrated
 *  legacy values, then to the defaults. */
export function readTurnNavPref(): TurnNavigatorPref {
	try {
		const raw = localStorage.getItem(TURN_NAV_KEY);
		if (raw !== null) {
			const parsed: unknown = JSON.parse(raw);
			if (parsed !== null && typeof parsed === "object") {
				const record = parsed as Record<string, unknown>;
				return {
					side: normalizeSide(record.side) ?? DEFAULT_PREF.side,
					style: normalizeStyle(record.style) ?? DEFAULT_PREF.style,
				};
			}
		}
	} catch {
		// corrupt JSON: fall through to the legacy migration / defaults
	}
	return migrateLegacyPref() ?? DEFAULT_PREF;
}

/** Merge one field into the preference and persist it. */
export function writeTurnNavPref(patch: Partial<TurnNavigatorPref>): TurnNavigatorPref {
	const next = { ...readTurnNavPref(), ...patch };
	try {
		localStorage.setItem(TURN_NAV_KEY, JSON.stringify(next));
	} catch {
		// storage unavailable — the session keeps the in-memory choice
	}
	return next;
}

/** Fixed pitch between marks. Dot rail keeps crisp breathing room around the history pill and dots. */
const PITCH_BURGER = 16;
const PITCH_PACMAN = 16;
/** Padding above the first mark and below the last. */
const INSET_PX = 8;
/** Rows rendered beyond the viewport so marks slide in under the fade. */
const OVERSCAN = 4;
/** Fade band reserved at a scrollable end. */
const FADE_PX = 24;
const MAX_FRAME_PX = 420;
/** Reading line from the scrollport's top, capped for tall viewports. */
const READING_LINE_MAX_PX = 96;
/** Pac-man proximity wave sizing (kept for pacman preset parity). */
const FALLOFF = [1, 0.6, 0.35, 0.15] as const;
const MARK_BASE_PX = 10;
const MARK_ACTIVE_PX = 14;
const MARK_FOCUS_PACMAN_PX = 16;

/** Long-conversation smart clustering thresholds. */
const CLUSTER_MIN_TURNS = 12;
const RECENT_UNCOLLAPSED_COUNT = 7;
const TIME_GAP_BREAK_MS = 45 * 60 * 1000;
const INDEX_GAP_BREAK = 40;

interface NavigatorTurn {
	index: number;
	summary: string;
	replySummary?: string;
	timestamp?: string;
	startIdx?: number;
	kind: "user" | "advisor";
	compactedBefore?: boolean;
	topicBreak?: boolean;
	/** Chat mode: stable entry id the jump dispatcher resolves. */
	entryId?: string;
	/** Canvas mode: node id the caller selects. */
	id?: string;
}

export interface TurnClusterSection {
	id: string;
	title: string;
	rangeLabel: string;
	turnCountLabel: string;
	compacted: boolean;
	turns: readonly NavigatorTurn[];
}

export type TurnRailNode =
	| {
			kind: "turn";
			domId: string;
			turn: NavigatorTurn;
	  }
	| {
			kind: "cluster";
			domId: string;
			startIndex: number;
			endIndex: number;
			turns: readonly NavigatorTurn[];
			sections: readonly TurnClusterSection[];
	  };

function reducedMotion(): boolean {
	return (
		document.documentElement.classList.contains("gui-motion-off") ||
		window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
	);
}

function parseTimestampMs(ts?: string): number | null {
	if (!ts) return null;
	const ms = Date.parse(ts);
	return Number.isFinite(ms) ? ms : null;
}

function pad2(n: number): string {
	return n < 10 ? `0${n}` : String(n);
}

/** Format an ISO timestamp as compact `HH:MM` in local time. */
export function formatTurnClock(ts?: string): string {
	const ms = parseTimestampMs(ts);
	if (ms === null) return "";
	const d = new Date(ms);
	return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Format a cluster's date + time span, e.g. `Dec 26, 10:12–10:48` or `12月26日 10:12–10:48`. */
function formatClusterRange(turns: readonly NavigatorTurn[]): string {
	const firstMs = parseTimestampMs(turns[0]?.timestamp);
	const lastMs = parseTimestampMs(turns[turns.length - 1]?.timestamp);
	if (firstMs === null) return "";
	const startDate = new Date(firstMs);
	const startClock = `${pad2(startDate.getHours())}:${pad2(startDate.getMinutes())}`;
	const locale = getLocaleSnapshot();
	const isZh = locale.toLowerCase().startsWith("zh");
	const dateLabel = isZh
		? `${startDate.getMonth() + 1}月${startDate.getDate()}日`
		: startDate.toLocaleDateString("en-US", { month: "short", day: "numeric" });
	if (lastMs === null || lastMs === firstMs) {
		return isZh ? `${dateLabel} ${startClock}` : `${dateLabel}, ${startClock}`;
	}
	const endDate = new Date(lastMs);
	const endClock = `${pad2(endDate.getHours())}:${pad2(endDate.getMinutes())}`;
	const span = startClock === endClock ? startClock : `${startClock}–${endClock}`;
	return isZh ? `${dateLabel} ${span}` : `${dateLabel}, ${span}`;
}

function formatClusterTurnCount(count: number): string {
	const isZh = getLocaleSnapshot().toLowerCase().startsWith("zh");
	return isZh ? `${count} 轮` : `${count} ${count === 1 ? "turn" : "turns"}`;
}

function formatCompactedTag(): string {
	const isZh = getLocaleSnapshot().toLowerCase().startsWith("zh");
	return isZh ? "压缩分段" : "Compacted";
}

function formatClusterBadgeCount(count: number): string {
	return count > 99 ? "99+" : String(count);
}

/**
 * Partition collapsed history turns into internal timeline sub-sections by
 * compaction boundary, explicit topic break, or significant time/index gaps.
 * These sub-sections render inside the single history-cluster popover so the
 * vertical rail never shows multiple confusing cluster icons.
 */
function buildClusterSections(turns: readonly NavigatorTurn[]): TurnClusterSection[] {
	const sections: TurnClusterSection[] = [];
	let bucket: NavigatorTurn[] = [];

	const flush = (): void => {
		if (bucket.length === 0) return;
		const first = bucket[0]!;
		sections.push({
			id: `gui-turn-cluster-sec-${first.index}`,
			title: first.summary,
			rangeLabel: formatClusterRange(bucket),
			turnCountLabel: formatClusterTurnCount(bucket.length),
			compacted: first.compactedBefore === true,
			turns: bucket,
		});
		bucket = [];
	};

	for (const turn of turns) {
		if (bucket.length > 0) {
			const prev = bucket[bucket.length - 1]!;
			const prevMs = parseTimestampMs(prev.timestamp);
			const curMs = parseTimestampMs(turn.timestamp);
			const timeGap = prevMs !== null && curMs !== null && Math.abs(curMs - prevMs) >= TIME_GAP_BREAK_MS;
			const indexGap =
				prev.startIdx !== undefined &&
				turn.startIdx !== undefined &&
				turn.startIdx - prev.startIdx >= INDEX_GAP_BREAK;
			const explicitBreak = turn.compactedBefore === true || turn.topicBreak === true;
			if (explicitBreak || timeGap || indexGap) {
				flush();
			}
		}
		bucket.push(turn);
	}
	flush();
	return sections;
}

/**
 * Collapse all earlier turns before the recent window into ONE compact
 * history-cluster pill for long conversations (`>= 12` turns), while keeping
 * the recent window (and an immediately-adjacent active turn) as crisp
 * individual dots below it. Topic/compaction/time breaks group sub-sections
 * inside the cluster's popover card rather than spawning extra rail buttons.
 */
export function buildTurnRailNodes(turns: readonly NavigatorTurn[], activeIndex: number | null): TurnRailNode[] {
	if (turns.length < CLUSTER_MIN_TURNS) {
		return turns.map(turn => ({
			kind: "turn",
			domId: `gui-turn-mark-${turn.index}`,
			turn,
		}));
	}
	let recentStart = Math.max(0, turns.length - RECENT_UNCOLLAPSED_COUNT);
	if (activeIndex !== null && activeIndex === recentStart - 1 && recentStart > 2) {
		recentStart -= 1;
	}
	const olderTurns = turns.slice(0, recentStart);
	const recentTurns = turns.slice(recentStart);
	const nodes: TurnRailNode[] = [];

	if (olderTurns.length === 1) {
		const solo = olderTurns[0]!;
		nodes.push({ kind: "turn", domId: `gui-turn-mark-${solo.index}`, turn: solo });
	} else if (olderTurns.length > 1) {
		const first = olderTurns[0]!;
		const last = olderTurns[olderTurns.length - 1]!;
		nodes.push({
			kind: "cluster",
			domId: `gui-turn-cluster-${first.index}`,
			startIndex: first.index,
			endIndex: last.index,
			turns: olderTurns,
			sections: buildClusterSections(olderTurns),
		});
	}

	for (const turn of recentTurns) {
		nodes.push({ kind: "turn", domId: `gui-turn-mark-${turn.index}`, turn });
	}
	return nodes;
}

/** Extract an assistant reply preview on demand from the mounted transcript DOM
 *  when the turn data itself did not carry one. Zero cost until hover/focus. */
function readMountedReplyPreview(root: HTMLElement | null, timestamp?: string): string | undefined {
	if (!root || !timestamp || typeof root.querySelectorAll !== "function") return undefined;
	const markers = root.querySelectorAll<HTMLElement>(
		".tr-row[data-turn-start-ts], .tr-round-fold[data-turn-start-ts]",
	);
	let anchor: HTMLElement | null = null;
	for (const el of markers) {
		if (el.dataset?.turnStartTs === timestamp) {
			anchor = el;
			break;
		}
	}
	if (!anchor) return undefined;
	let cursor: Element | null = anchor.nextElementSibling;
	let steps = 0;
	while (cursor && steps < 12) {
		steps += 1;
		if (cursor.hasAttribute("data-turn-start-ts")) break;
		if (cursor.classList.contains("tr-row--assistant")) {
			const textEl = cursor.querySelector<HTMLElement>(".tr-md") ?? cursor;
			const text = (textEl.textContent ?? "").replace(/\s+/g, " ").trim();
			if (text) return text.slice(0, 160);
		}
		cursor = cursor.nextElementSibling;
	}
	return undefined;
}

/**
 * Which turn is under the reading line, computed WITHOUT the DOM.
 */
function activeTurnByOffset(root: HTMLElement, turns: readonly TurnIndexItem[], count: number): number | null {
	if (turns.length === 0 || count <= 0) return null;
	const scrollable = root.scrollHeight - root.clientHeight;
	if (scrollable <= 0) return turns.length - 1;
	const line = Math.min(READING_LINE_MAX_PX, root.clientHeight * 0.2);
	const fraction = Math.min(1, Math.max(0, (root.scrollTop + line) / scrollable));
	const maxIdx = turns[turns.length - 1]?.startIdx ?? 0;
	const targetIdx = fraction * maxIdx;
	let found = 0;
	for (let i = 0; i < turns.length; i++) {
		if ((turns[i]?.startIdx ?? 0) <= targetIdx) found = i;
		else break;
	}
	return found;
}

/**
 * Transcript Turn Navigator minimap:
 * - Vertical dot rail with accented active indicator and a single compact
 *   numeric history-cluster pill for long conversations (`>= 12` turns).
 * - Hover or keyboard focus (`:focus-visible`) opens a frosted-glass preview card
 *   (single-turn prompt + assistant reply summary + `index/total` + `HH:MM`, or a
 *   grouped scrollable timeline card split internally by compaction/topic/time)
 *   whose rows jump smoothly to any turn.
 */
export function TurnNavigator({
	rootRef,
	nodeTurns,
	activeTurnIndex,
	onSelectNode,
	turnsData,
	onJumpToTurn,
}: {
	rootRef: RefObject<HTMLDivElement | null>;
	/** Canvas mode: the transcript scroller is not mounted there, so the marks
	 *  ARE the active-path user messages and clicks hand the node to the caller. */
	nodeTurns?: readonly { id: string; summary: string; replySummary?: string; timestamp?: string }[];
	/** Index into nodeTurns of the turn the active leaf belongs to. */
	activeTurnIndex?: number | null;
	onSelectNode?(nodeId: string): void;
	/** Chat mode: the turn index and the daemon paging state. */
	turnsData?: TurnNavigatorDataSource;
	/** Chat mode: the clicked turn's entry id — the caller pages history in and
	 *  dispatches the jump, so an unloaded row is still reachable. */
	onJumpToTurn?(entryId: string): void;
}): ReactNode {
	const [initialPref] = useState<TurnNavigatorPref>(readTurnNavPref);
	const [side, setSide] = useState<TurnNavigatorSide>(initialPref.side);
	const [style, setStyle] = useState<TurnNavigatorStyle>(initialPref.style);
	const [previewNodeIdx, setPreviewNodeIdx] = useState<number | null>(null);
	const [active, setActive] = useState<number | null>(null);
	const [scrollTop, setScrollTop] = useState(0);
	const [frameHeight, setFrameHeight] = useState(0);
	const navRef = useRef<HTMLDivElement | null>(null);
	const frameRef = useRef<HTMLDivElement | null>(null);
	/** While the pointer works the rail, the active mark must not move under it. */
	const pointerInsideRef = useRef(false);

	const pitch = style === "pacman" ? PITCH_PACMAN : PITCH_BURGER;

	const turns = useMemo<NavigatorTurn[]>(() => {
		if (nodeTurns) {
			return nodeTurns.map((turn, index) => ({
				index,
				summary: turn.summary,
				replySummary: turn.replySummary,
				timestamp: turn.timestamp,
				kind: "user" as const,
				id: turn.id,
			}));
		}
		return (turnsData?.turns ?? []).map((turn, index) => {
			const meta = turn as TurnIndexItem & EnrichedTurnMeta;
			return {
				index,
				summary: turn.summary,
				replySummary: meta.replySummary ?? meta.assistantSummary,
				timestamp: turn.timestamp,
				startIdx: turn.startIdx,
				kind: turn.kind,
				compactedBefore: meta.compactedBefore,
				topicBreak: meta.topicBreak,
				entryId: turn.entryId,
			};
		});
	}, [nodeTurns, turnsData]);

	const nodes = useMemo<TurnRailNode[]>(() => buildTurnRailNodes(turns, active), [turns, active]);

	const activeNodeIndex = useMemo(() => {
		if (active === null) return null;
		return nodes.findIndex(node =>
			node.kind === "turn" ? node.turn.index === active : active >= node.startIndex && active <= node.endIndex,
		);
	}, [nodes, active]);

	/** Timestamp → absolute turn index; the transcript rows carry the same key. */
	const tsToIndex = useMemo(() => {
		const map = new Map<string, number>();
		if (nodeTurns) return map;
		(turnsData?.turns ?? []).forEach((turn, index) => map.set(turn.timestamp, index));
		return map;
	}, [nodeTurns, turnsData]);

	// Clamp preview index if the node list shrinks after a session switch.
	useEffect(() => {
		setPreviewNodeIdx(prev => (prev !== null && prev >= nodes.length ? null : prev));
	}, [nodes.length]);

	// Preferences are written by the appearance settings; pick them up live.
	useEffect(() => {
		const onChange = (): void => {
			const next = readTurnNavPref();
			setSide(next.side);
			setStyle(next.style);
		};
		window.addEventListener(TURN_NAV_CHANGED_EVENT, onChange);
		return () => window.removeEventListener(TURN_NAV_CHANGED_EVENT, onChange);
	}, []);

	const computeActive = useCallback((): void => {
		if (nodeTurns) {
			setActive(activeTurnIndex ?? null);
			return;
		}
		const root = rootRef.current;
		if (!root || turns.length === 0) {
			setActive(null);
			return;
		}
		const remaining = root.scrollHeight - root.scrollTop - root.clientHeight;
		if (remaining <= nearBottomTolerancePx(root.clientHeight)) {
			setActive(turns.length - 1);
			return;
		}
		const rootTop = root.getBoundingClientRect().top;
		const line = Math.min(READING_LINE_MAX_PX, root.clientHeight * 0.2);
		let index = turns.length - 1;
		let sawMarker = false;
		for (const el of root.querySelectorAll<HTMLElement>(
			".tr-row[data-turn-start-ts], .tr-round-fold[data-turn-start-ts]",
		)) {
			if (el.getBoundingClientRect().top - rootTop > line) break;
			const found = tsToIndex.get(el.dataset.turnStartTs ?? "");
			if (found !== undefined) {
				index = found;
				sawMarker = true;
			}
		}
		if (!sawMarker) {
			const byOffset = activeTurnByOffset(root, turnsData?.turns ?? [], turns.length);
			if (byOffset !== null) index = byOffset;
		} else if (index === turns.length - 1) {
			const byOffset = activeTurnByOffset(root, turnsData?.turns ?? [], turns.length);
			if (byOffset !== null && byOffset < index) index = byOffset;
		}
		setActive(index);
	}, [activeTurnIndex, nodeTurns, rootRef, tsToIndex, turns.length, turnsData]);

	useEffect(() => {
		computeActive();
	}, [computeActive]);

	// Scroll-spy, rAF-throttled on scroll/DOM churn (never continuous rAF).
	useEffect(() => {
		const root = rootRef.current;
		if (!root) return;
		let raf = 0;
		const onScroll = (): void => {
			if (raf !== 0) return;
			raf = requestAnimationFrame(() => {
				raf = 0;
				computeActive();
			});
		};
		root.addEventListener("scroll", onScroll, { passive: true });
		window.addEventListener("resize", onScroll, { passive: true });
		const mutation = new MutationObserver(onScroll);
		mutation.observe(root, { subtree: true, childList: true });
		const resize = new ResizeObserver(onScroll);
		resize.observe(root);
		return () => {
			root.removeEventListener("scroll", onScroll);
			window.removeEventListener("resize", onScroll);
			mutation.disconnect();
			resize.disconnect();
			if (raf !== 0) cancelAnimationFrame(raf);
		};
	}, [computeActive, rootRef]);

	// Observe frame height for virtualization and popover anchoring.
	useEffect(() => {
		const frame = frameRef.current;
		if (!frame) return;
		const sync = (): void => setFrameHeight(frame.clientHeight);
		sync();
		if (typeof ResizeObserver !== "function") return;
		const observer = new ResizeObserver(sync);
		observer.observe(frame);
		return () => observer.disconnect();
	}, [nodes.length, style]);

	// Keep the active node inside the fade-free band while the pointer is outside.
	useEffect(() => {
		const frame = frameRef.current;
		if (!frame || activeNodeIndex === null || activeNodeIndex < 0 || pointerInsideRef.current) return;
		const top = INSET_PX + activeNodeIndex * pitch;
		const viewTop = frame.scrollTop + FADE_PX;
		const viewBottom = frame.scrollTop + frame.clientHeight - FADE_PX;
		if (top >= viewTop && top + pitch <= viewBottom) return;
		const target = Math.max(0, top - (frame.clientHeight - pitch) / 2);
		if (typeof frame.scrollTo === "function") {
			frame.scrollTo({ top: target, behavior: reducedMotion() ? "auto" : "smooth" });
		} else {
			frame.scrollTop = target;
		}
	}, [activeNodeIndex, frameHeight, pitch, nodes.length]);

	const revealNode = useCallback(
		(nodeIndex: number): void => {
			const frame = frameRef.current;
			if (!frame) return;
			const top = INSET_PX + nodeIndex * pitch;
			const viewTop = frame.scrollTop + FADE_PX;
			const viewBottom = frame.scrollTop + frame.clientHeight - FADE_PX;
			if (top >= viewTop && top + pitch <= viewBottom) return;
			frame.scrollTop = Math.max(0, top - (frame.clientHeight - pitch) / 2);
		},
		[pitch],
	);

	const jumpToTurn = useCallback(
		(turnIndex: number): void => {
			const turn = turns[turnIndex];
			if (!turn) return;
			if (turn.id && onSelectNode) {
				onSelectNode(turn.id);
				return;
			}
			if (turn.entryId) onJumpToTurn?.(turn.entryId);
		},
		[onJumpToTurn, onSelectNode, turns],
	);

	const jumpToNode = useCallback(
		(nodeIndex: number): void => {
			const node = nodes[nodeIndex];
			if (!node) return;
			if (node.kind === "turn") {
				jumpToTurn(node.turn.index);
				return;
			}
			const first = node.turns[0];
			if (first) jumpToTurn(first.index);
		},
		[jumpToTurn, nodes],
	);

	const onFrameKeyDown = useCallback(
		(event: ReactKeyboardEvent<HTMLDivElement>): void => {
			const length = nodes.length;
			if (length === 0) return;
			const fallbackActive = activeNodeIndex !== null && activeNodeIndex >= 0 ? activeNodeIndex : length - 1;
			const current = previewNodeIdx ?? fallbackActive;
			const moveTo = (index: number): void => {
				const next = Math.max(0, Math.min(length - 1, index));
				setPreviewNodeIdx(next);
				revealNode(next);
			};
			switch (event.key) {
				case "ArrowUp":
					event.preventDefault();
					moveTo(current - 1);
					break;
				case "ArrowDown":
					event.preventDefault();
					moveTo(current + 1);
					break;
				case "Home":
					event.preventDefault();
					moveTo(0);
					break;
				case "End":
					event.preventDefault();
					moveTo(length - 1);
					break;
				case "Enter":
				case " ":
					event.preventDefault();
					jumpToNode(current);
					setPreviewNodeIdx(null);
					break;
				case "Escape":
					event.preventDefault();
					setPreviewNodeIdx(null);
					event.currentTarget.blur();
					break;
				default:
					break;
			}
		},
		[activeNodeIndex, jumpToNode, nodes.length, previewNodeIdx, revealNode],
	);

	const onNavBlur = useCallback((event: ReactFocusEvent<HTMLDivElement>): void => {
		const nextTarget = event.relatedTarget as Node | null;
		if (nextTarget && navRef.current?.contains(nextTarget)) return;
		setPreviewNodeIdx(null);
	}, []);

	const pacmanSize = (nodeIndex: number, isActive: boolean): number => {
		const base = isActive ? MARK_ACTIVE_PX : MARK_BASE_PX;
		if (previewNodeIdx === null) return base;
		const factor = FALLOFF[Math.min(Math.abs(nodeIndex - previewNodeIdx), FALLOFF.length - 1)] ?? 0;
		return Math.round(base + (MARK_FOCUS_PACMAN_PX - base) * factor);
	};

	if (turns.length === 0) return null;

	const totalHeight = INSET_PX * 2 + nodes.length * pitch;
	const viewport = frameHeight || MAX_FRAME_PX;
	const maxScroll = Math.max(0, totalHeight - viewport);
	const fadeTop = scrollTop > 1;
	const fadeBottom = scrollTop < maxScroll - 1;
	const mask =
		fadeTop || fadeBottom
			? `linear-gradient(to bottom, ${
					fadeTop ? `transparent, black ${FADE_PX}px` : "black"
				}, ${fadeBottom ? `black calc(100% - ${FADE_PX}px), transparent` : "black"})`
			: undefined;

	const firstVisible = Math.max(0, Math.floor((scrollTop - INSET_PX) / pitch) - OVERSCAN);
	const lastVisible = Math.min(nodes.length, Math.ceil((scrollTop + viewport - INSET_PX) / pitch) + OVERSCAN);
	const previewNode = previewNodeIdx === null ? undefined : nodes[previewNodeIdx];
	const previewTop =
		previewNodeIdx === null
			? 0
			: Math.min(
					Math.max(INSET_PX + previewNodeIdx * pitch + pitch / 2 - scrollTop, 28),
					Math.max(28, viewport - 28),
				);

	const singlePreviewTurn = previewNode?.kind === "turn" ? previewNode.turn : null;
	const singleReplyPreview = singlePreviewTurn
		? (singlePreviewTurn.replySummary ?? readMountedReplyPreview(rootRef.current, singlePreviewTurn.timestamp))
		: undefined;
	const singleClock = singlePreviewTurn ? formatTurnClock(singlePreviewTurn.timestamp) : "";

	// Only the daemon's verdict may raise the pager.
	const olderPager = turnsData?.hasMoreAbove === true ? turnsData : null;

	return (
		<div
			ref={navRef}
			className="gui-turn-nav gui-turn-nav--rail"
			data-side={side}
			data-style={style}
			onPointerEnter={() => {
				pointerInsideRef.current = true;
			}}
			onPointerLeave={() => {
				pointerInsideRef.current = false;
				setPreviewNodeIdx(null);
			}}
			onBlur={onNavBlur}
		>
			{olderPager && (
				<button
					type="button"
					className="gui-turn-loadmore"
					aria-label={t("settings.loadMorePrompts")}
					title={t("settings.loadMorePrompts")}
					disabled={olderPager.loadingOlder}
					onClick={() => {
						if (!olderPager.loadingOlder) olderPager.onRequestOlder?.();
					}}
				>
					<MorphIcon
						icon={olderPager.loadingOlder ? LoaderCircleIconData : ArrowUpIconData}
						size={14}
						spring="snappy"
						reducedMotion="user"
						className="gui-turn-loadmore-icon"
					/>
				</button>
			)}
			<div
				ref={frameRef}
				className="gui-turn-frame"
				role="listbox"
				tabIndex={0}
				aria-label={t("settings.jumpTurn")}
				aria-activedescendant={previewNode ? previewNode.domId : undefined}
				style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
				onScroll={event => setScrollTop(event.currentTarget.scrollTop)}
				onKeyDown={onFrameKeyDown}
				onFocus={() => {
					if (previewNodeIdx === null && nodes.length > 0) {
						const fallback =
							activeNodeIndex !== null && activeNodeIndex >= 0 ? activeNodeIndex : nodes.length - 1;
						setPreviewNodeIdx(fallback);
					}
				}}
			>
				<div className="gui-turn-marks" style={{ height: `${totalHeight}px` }}>
					{nodes.slice(firstVisible, lastVisible).map((node, slot) => {
						const nodeIndex = firstVisible + slot;
						const isPreview = previewNodeIdx === nodeIndex;
						const isActive = activeNodeIndex === nodeIndex;
						const isCluster = node.kind === "cluster";
						const isAdvisor = node.kind === "turn" && node.turn.kind === "advisor";
						const label =
							node.kind === "turn"
								? node.turn.summary || t("settings.noText")
								: `${node.turns[0]?.summary || t("settings.noText")} (${formatClusterTurnCount(node.turns.length)})`;
						return (
							<button
								key={node.domId}
								id={node.domId}
								type="button"
								role="option"
								tabIndex={-1}
								aria-selected={isPreview}
								aria-current={isActive ? "true" : undefined}
								aria-label={label}
								className={`gui-turn-mark${isCluster ? " gui-turn-mark--cluster" : ""}${
									isAdvisor ? " gui-turn-mark--advisor" : ""
								}${isPreview ? " gui-turn-mark--preview" : ""}${isActive ? " gui-turn-mark--active" : ""}`}
								style={{ top: `${INSET_PX + nodeIndex * pitch}px`, height: `${pitch}px` }}
								onPointerEnter={() => setPreviewNodeIdx(nodeIndex)}
								onFocus={() => setPreviewNodeIdx(nodeIndex)}
								onClick={() => jumpToNode(nodeIndex)}
							>
								{isCluster ? (
									<span className="gui-turn-cluster-dot" aria-hidden="true">
										{formatClusterBadgeCount(node.turns.length)}
									</span>
								) : style === "pacman" ? (
									<span
										className="gui-turn-mark-bar"
										style={{ width: `${pacmanSize(nodeIndex, isActive)}px` }}
									>
										<PacMan
											size={pacmanSize(nodeIndex, isActive)}
											side={side === "left" ? "left" : "right"}
											mouth={isActive ? 0.04 : isPreview ? 0.6 : 0.3}
											animating={isPreview}
										/>
									</span>
								) : (
									<span className="gui-turn-mark-bar" />
								)}
							</button>
						);
					})}
				</div>
			</div>
			{previewNode && previewNode.kind === "turn" && singlePreviewTurn && (
				<div
					className="gui-turn-preview gui-turn-preview--single"
					role="tooltip"
					style={{ top: `${previewTop}px` }}
				>
					<button
						type="button"
						className="gui-turn-card-btn"
						onClick={() => {
							jumpToTurn(singlePreviewTurn.index);
							setPreviewNodeIdx(null);
						}}
					>
						<div className="gui-turn-card-head">
							{singlePreviewTurn.kind === "advisor" && (
								<span className="gui-turn-preview-kind">{t("general.advisor")}</span>
							)}
							<span className="gui-turn-preview-text">{singlePreviewTurn.summary || t("settings.noText")}</span>
						</div>
						{singleReplyPreview && <div className="gui-turn-preview-reply">{singleReplyPreview}</div>}
						<div className="gui-turn-preview-footer">
							<span className="gui-turn-preview-index">
								{singlePreviewTurn.index + 1}/{turns.length}
							</span>
							{singleClock && <span className="gui-turn-preview-time">{singleClock}</span>}
						</div>
					</button>
				</div>
			)}
			{previewNode && previewNode.kind === "cluster" && (
				<div
					className="gui-turn-preview gui-turn-preview--cluster"
					role="dialog"
					aria-label={previewNode.turns[0]?.summary || t("settings.jumpTurn")}
					style={{ top: `${previewTop}px` }}
				>
					<div className="gui-turn-cluster-head">
						<div className="gui-turn-cluster-title">{previewNode.turns[0]?.summary || t("settings.noText")}</div>
						<div className="gui-turn-cluster-meta">
							{[formatClusterRange(previewNode.turns), formatClusterTurnCount(previewNode.turns.length)]
								.filter(Boolean)
								.join(" · ")}
						</div>
					</div>
					<div className="gui-turn-cluster-list">
						{previewNode.sections.length > 1
							? previewNode.sections.map(section => (
									<div key={section.id} className="gui-turn-cluster-section">
										<div className="gui-turn-cluster-section-head">
											{section.compacted && (
												<span className="gui-turn-cluster-section-badge">{formatCompactedTag()}</span>
											)}
											<span className="gui-turn-cluster-section-meta">
												{[section.rangeLabel, section.turnCountLabel].filter(Boolean).join(" · ")}
											</span>
										</div>
										{section.turns.map(item => {
											const clock = formatTurnClock(item.timestamp);
											const rowActive = active === item.index;
											return (
												<button
													key={item.entryId ?? item.id ?? item.index}
													type="button"
													className={`gui-turn-cluster-row${rowActive ? " gui-turn-cluster-row--active" : ""}`}
													onClick={() => {
														jumpToTurn(item.index);
														setPreviewNodeIdx(null);
													}}
												>
													{clock && <span className="gui-turn-cluster-time">{clock}</span>}
													<span className="gui-turn-cluster-snippet">
														{item.summary || t("settings.noText")}
													</span>
												</button>
											);
										})}
									</div>
								))
							: previewNode.turns.map(item => {
									const clock = formatTurnClock(item.timestamp);
									const rowActive = active === item.index;
									return (
										<button
											key={item.entryId ?? item.id ?? item.index}
											type="button"
											className={`gui-turn-cluster-row${rowActive ? " gui-turn-cluster-row--active" : ""}`}
											onClick={() => {
												jumpToTurn(item.index);
												setPreviewNodeIdx(null);
											}}
										>
											{clock && <span className="gui-turn-cluster-time">{clock}</span>}
											<span className="gui-turn-cluster-snippet">
												{item.summary || t("settings.noText")}
											</span>
										</button>
									);
								})}
					</div>
				</div>
			)}
		</div>
	);
}
