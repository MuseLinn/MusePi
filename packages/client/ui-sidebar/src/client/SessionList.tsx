import { compactAge, t } from "@musepi/client-core";
import type { InlineRemoteSessionItem } from "@musepi/client-core/src/lib/connection/multi-host-sidebar";
import { animateFlip, captureRectsByKey, type FlipPoint, takeFlipHandoff } from "@musepi/client-core/src/lib/flip";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import type { SessionListNode } from "@musepi/client-core/src/lib/session-list-types";
import { capSidebarVisualIndent, resolveSessionRowState } from "@musepi/client-core/src/lib/session-row-state";
import { setActiveSidebarSessionDrag, writeSidebarSessionDragData } from "@musepi/client-core/src/lib/session-tabs";
import {
	applySidebarPendingOverlay,
	beginSidebarPendingWrite,
	getSidebarPendingLayerVersion,
	reconcileSidebarPendingLabels,
	subscribeSidebarPendingLayer,
} from "@musepi/client-core/src/lib/sidebar-pending-layer";
import { Icon } from "@musepi/client-ui-primitives";
import type { CSSProperties, ReactNode } from "react";
import {
	createContext,
	memo,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { flattenTree, sessionAncestorIds, sessionSortKey, sortSessionTree } from "./session-list-shared";
import { clearSessionHover, isUserFork, reportSessionHover, type SessionHoverPayload } from "./SessionHoverCard";

/** All session ids currently visible in split view panes (null in single-pane mode). */
export const SplitVisibleSessionsContext = createContext<ReadonlySet<string> | null>(null);

/** Saved split group hover state when the user switched away to a standalone session. */
export const SplitGroupHoverContext = createContext<{
	readonly memberIds: ReadonlySet<string>;
	readonly hovered: boolean;
	readonly setHovered: (next: boolean) => void;
} | null>(null);

export type { SessionListEntry, SessionListNode } from "@musepi/client-core/src/lib/session-list-types";

/**
 * 会话列表节点(命名来源:本组件渲染的是左侧栏的**会话列表** — 每个节点
 * 是一个会话记录,可按 分组/项目/日期 聚合,行上带生命周期状态/置顶/工作脉动)。
 *
 * ⚠️ 命名陷阱:这里的 "SessionList" 与 TUI 的 `/tree`(**会话内消息树**:
 * entry id/parentId 层级、分支导航)是**两个不同的概念**。本组件仅在"用户
 * 从另一会话分叉出新会话"时借用 /tree 的父子结构画分支标记(判定见
 * {@link isUserFork}),它本身不是消息树。消息树的 GUI 侧载体见
 * `lib/message-tree.ts`(buildMessageTree),对应 TUI `/tree` / 未来 `/trace`。
 */

/** Session lifecycle status (kept exported for legacy callers). */
export type SessionStatus = "complete" | "interrupted" | "aborted" | "error" | "pending" | "unknown";

/** Shared wall clock for the compact row ages: `session.tree` only arrives on
 *  events (turn end, create, select), so a row that idles would keep reading
 *  "5m" forever. One interval for the whole list (30s granularity — the label
 *  never changes faster), shared by every SessionList instance. */
const AGE_TICK_MS = 30_000;
let ageNow = Date.now();
let ageTimer: number | null = null;
const ageListeners = new Set<() => void>();

function subscribeAgeClock(listener: () => void): () => void {
	// Re-read the clock on subscribe: the module loaded earlier in the app's
	// life, and useSyncExternalStore re-renders when the post-subscribe
	// snapshot differs, so the first paint never shows a stale age.
	ageNow = Date.now();
	ageListeners.add(listener);
	ageTimer ??= window.setInterval(() => {
		ageNow = Date.now();
		for (const notify of ageListeners) notify();
	}, AGE_TICK_MS);
	return () => {
		ageListeners.delete(listener);
		if (ageListeners.size === 0 && ageTimer !== null) {
			window.clearInterval(ageTimer);
			ageTimer = null;
		}
	};
}

/** Compact row age (Kimi Code parity): "5m", "12h", "2w" instead of a clock
 *  time or a month/day date, so rows stay comparable at any distance back. */
function rowTime(ts: string, now: number): string {
	const ms = new Date(ts).getTime();
	return Number.isNaN(ms) ? "" : compactAge(ms, now);
}

/** Full timestamp for the row tooltip — keeps both readings so the compact
 *  label can be last-activity without losing the creation date. */
function fullTime(ts: string): string {
	const d = new Date(ts);
	if (Number.isNaN(d.getTime())) return "";
	return d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

/** Accent wash for a matched title fragment — the same palette language as
 *  `.gui-settings-match`, inline so row titles need no new stylesheet rule.
 *  `color` is pinned to the inherited title color because the UA `mark` style
 *  would otherwise paint the fragment black. */
const SEARCH_HIT_STYLE: CSSProperties = {
	background: "color-mix(in oklab, var(--color-accent) 22%, transparent)",
	color: "inherit",
};

/**
 * Split `text` into plain/marked segments around the first occurrence of each
 * whitespace token (case-insensitive). The filter itself is subsequence-fuzzy,
 * so a row that only matches as a scattered subsequence renders unmarked
 * instead of marking noise.
 */
function searchSegments(text: string, query: string): Array<{ text: string; hit: boolean }> {
	const q = query.trim().toLowerCase();
	if (!q || !text) return [{ text, hit: false }];
	const lower = text.toLowerCase();
	const marks = new Array<boolean>(text.length).fill(false);
	let any = false;
	for (const token of q.split(/\s+/)) {
		if (!token) continue;
		const at = lower.indexOf(token);
		if (at < 0) continue;
		any = true;
		for (let i = at; i < at + token.length; i++) marks[i] = true;
	}
	if (!any) return [{ text, hit: false }];
	const segments: Array<{ text: string; hit: boolean }> = [];
	let start = 0;
	let hit = marks[0]!;
	for (let i = 1; i <= text.length; i++) {
		const next = i < text.length ? marks[i]! : !hit;
		if (next === hit) continue;
		segments.push({ text: text.slice(start, i), hit });
		start = i;
		hit = next;
	}
	return segments;
}

/** Row title with the matched fragments marked. */
function SearchHitText({ text, query }: { text: string; query: string }): ReactNode {
	return searchSegments(text, query).map((segment, index) =>
		segment.hit ? (
			<mark key={index} className="rounded-[3px]" style={SEARCH_HIT_STYLE}>
				{segment.text}
			</mark>
		) : (
			segment.text
		),
	);
}
/** The 8-ray starburst for a running turn — built once at module scope so a
 *  memoized row never rebuilds 8 `<line>` elements on re-render. */
const WORKING_RAYS = Array.from({ length: 8 }, (_, i) => {
	const a = (i * Math.PI) / 4;
	return (
		<line
			key={i}
			x1={8 + Math.cos(a) * 2.4}
			y1={8 + Math.sin(a) * 2.4}
			x2={8 + Math.cos(a) * 6.6}
			y2={8 + Math.sin(a) * 6.6}
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			opacity={0.3 + (i / 7) * 0.7}
		/>
	);
});

/** Indent guides for one flat node: one vertical line per ancestor level,
 *  drawn in the disclosure gutter so the row title keeps the parent's left
 *  edge (the old in-flow 1em guides pushed every child title right). The
 *  deepest guide (--branch) carries the blossom dot and closes with an
 *  elbow when this row is its parent's last child. Ancestor lines are
 *  skipped once that ancestor has no following sibling, so a finished
 *  branch never leaks into the next row. */
function treeGuides(indent: number, continuations: readonly boolean[]): ReactNode {
	const { visualIndent, visualContinuations } = capSidebarVisualIndent(indent, continuations);
	if (visualIndent <= 0) return null;
	return Array.from({ length: visualIndent }, (_, i) => {
		const branch = i === visualIndent - 1;
		const continues = visualContinuations[i] ?? false;
		if (!branch && !continues) return null;
		return (
			<span
				key={i}
				className={`gui-tree-guide${branch ? " gui-tree-guide--branch" : ""}${
					branch && !continues ? " gui-tree-guide--last" : ""
				}`}
				style={{ left: `${17 + i * 8}px` }}
			/>
		);
	});
}

/** 子树展开态持久化：默认折叠子会话（如顾问会话、子代理会话），避免主列表被
 *  重复子行淹没；用户点击父行 chevron 或选中子会话时展开并记住。 */
const EXPANDED_STORAGE_KEY = "musepi-gui-session-subtree-expanded";

function readExpandedIds(): ReadonlySet<string> {
	try {
		const raw = localStorage.getItem(EXPANDED_STORAGE_KEY);
		if (!raw) return new Set();
		const parsed: unknown = JSON.parse(raw);
		return new Set(Array.isArray(parsed) ? (parsed as string[]) : []);
	} catch {
		return new Set();
	}
}

function writeExpandedIds(ids: ReadonlySet<string>): void {
	try {
		localStorage.setItem(EXPANDED_STORAGE_KEY, JSON.stringify([...ids]));
	} catch {
		/* 存储不可用时展开态仅保留在内存。 */
	}
}

/** 收起/展开单行高度补间：与全局伸缩规范（use-collapse.ts / HeroComposer
 *  建议区）同一阶梯 —— 240ms、cubic-bezier(0.22,1,0.36,1)。子树多行同时补间，
 *  视觉上整棵子树同步收缩。 */
const SUBTREE_ANIM_MS = 240;
const SUBTREE_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

type SubtreePhase = "leaving" | "entering";
interface SubtreeSnapshot {
	expanded: ReadonlySet<string>;
	phases: ReadonlyMap<string, SubtreePhase>;
	hasCollapsed: boolean;
}

/** 子树展开共享存储（默认折叠）：侧栏头部「全部展开/收起」按钮需要同时驱动所有
 *  SessionList 实例，因此提升为模块级存储（useSyncExternalStore 订阅）。 */
let subtreeExpanded: ReadonlySet<string> = readExpandedIds();
/** 动画中的节点：leaving = 子树行高收缩到 0、尚未从树剪除；entering = 已
 *  提交展开、行高从 0 长开。两阶段保证动画期间渲染树稳定。 */
const subtreePhases = new Map<string, SubtreePhase>();
/** 注册过的「有子会话的父行」id —— 全量展开/收起时的目标集合。 */
const subtreeParentIds = new Set<string>();
const subtreeListeners = new Set<() => void>();
const subtreeTimers = new Map<string, ReturnType<typeof setTimeout>>();

function computeHasCollapsed(): boolean {
	for (const id of subtreeParentIds) {
		if (!subtreeExpanded.has(id)) return true;
	}
	return false;
}

let subtreeSnapshot: SubtreeSnapshot = {
	expanded: subtreeExpanded,
	phases: new Map(),
	hasCollapsed: false,
};

function emitSubtrees(): void {
	subtreeSnapshot = {
		expanded: subtreeExpanded,
		phases: new Map(subtreePhases),
		hasCollapsed: computeHasCollapsed(),
	};
	for (const listener of subtreeListeners) listener();
}

function subscribeSubtrees(listener: () => void): () => void {
	subtreeListeners.add(listener);
	return () => subtreeListeners.delete(listener);
}

function getSubtreesSnapshot(): SubtreeSnapshot {
	return subtreeSnapshot;
}

function armSubtreeTimer(id: string, fn: () => void): void {
	const prev = subtreeTimers.get(id);
	if (prev !== undefined) clearTimeout(prev);
	subtreeTimers.set(
		id,
		setTimeout(() => {
			subtreeTimers.delete(id);
			fn();
		}, SUBTREE_ANIM_MS + 40),
	);
}

function setSubtreePhase(id: string, phase: SubtreePhase | null): void {
	if (phase === null) subtreePhases.delete(id);
	else subtreePhases.set(id, phase);
	emitSubtrees();
}

function commitSubtreeExpanded(next: ReadonlySet<string>): void {
	subtreeExpanded = next;
	writeExpandedIds(next);
	emitSubtrees();
}

/** 收起/展开某一棵子树（父行 chevron）。收起先播收缩动画再剪枝；展开先
 *  提交再播长高动画。动画期间忽略重复点击，避免相位互相打断。 */
function toggleSubtreeCollapse(id: string): void {
	if (subtreePhases.has(id)) return;
	if (!subtreeExpanded.has(id)) {
		const next = new Set(subtreeExpanded);
		next.add(id);
		commitSubtreeExpanded(next);
		setSubtreePhase(id, "entering");
		armSubtreeTimer(id, () => setSubtreePhase(id, null));
	} else {
		setSubtreePhase(id, "leaving");
		armSubtreeTimer(id, () => {
			const next = new Set(subtreeExpanded);
			next.delete(id);
			commitSubtreeExpanded(next);
			setSubtreePhase(id, null);
		});
	}
}

/** 当前是否存在已收起的子树（头部「全部展开/收起」判断切换方向用）。 */
export function hasCollapsedSubtrees(): boolean {
	return computeHasCollapsed();
}

/** Reactive form of {@link hasCollapsedSubtrees}: the sidebar's header icon
 *  follows individual fold changes (the plain function reads the module
 *  store without subscribing). */
export function useHasCollapsedSubtrees(): boolean {
	const { hasCollapsed } = useSyncExternalStore(subscribeSubtrees, getSubtreesSnapshot, getSubtreesSnapshot);
	return hasCollapsed;
}

/** 全量收起/展开所有已注册的父行。逐棵走 toggleSubtreeCollapse 的动画
 *  路径，视觉与单棵 chevron 折叠一致（多棵同时补间）。 */
export function setAllSubtreesCollapsed(collapse: boolean): void {
	if (collapse) {
		for (const id of [...subtreeExpanded]) {
			if (subtreeParentIds.has(id)) toggleSubtreeCollapse(id);
		}
	} else {
		for (const id of subtreeParentIds) {
			if (!subtreeExpanded.has(id)) toggleSubtreeCollapse(id);
		}
	}
}

/** Reveal a session selected by navigation or creation: expand only the
 *  ancestor chain that hides it, leaving every unrelated fold untouched.
 *  Returns false while the selected node is absent so a late-arriving new
 *  session is retried on the next tree update. */
export function revealSessionInTree(nodes: SessionListNode[], selectedId: string): boolean {
	const ancestors = sessionAncestorIds(nodes, selectedId);
	if (!ancestors) return false;
	const next = new Set(subtreeExpanded);
	let changed = false;
	for (const id of ancestors) {
		const timer = subtreeTimers.get(id);
		if (timer !== undefined) {
			clearTimeout(timer);
			subtreeTimers.delete(id);
		}
		if (subtreePhases.delete(id)) changed = true;
		if (!next.has(id)) {
			next.add(id);
			changed = true;
		}
	}
	if (changed) commitSubtreeExpanded(next);
	return true;
}

function registerSubtreeParents(ids: ReadonlySet<string>): void {
	let added = false;
	for (const id of ids) {
		if (!subtreeParentIds.has(id)) {
			subtreeParentIds.add(id);
			added = true;
		}
	}
	if (added) emitSubtrees();
}

/** 折叠剪枝：未展开的父节点子树从渲染树剔除（返回新树，输入不变）。 */
function pruneCollapsedNodes(
	nodes: SessionListNode[],
	expanded: ReadonlySet<string>,
	expandAll = false,
): SessionListNode[] {
	return nodes.map(n => {
		if (expandAll || expanded.has(n.entry.id)) {
			return n.children.length > 0 ? { ...n, children: pruneCollapsedNodes(n.children, expanded, expandAll) } : n;
		}
		return { ...n, children: [] };
	});
}

/** 每节点的直接子会话数(渲染折叠 chevron 用,取自剪枝前的树)。 */
function childCountMap(nodes: SessionListNode[]): Map<string, number> {
	const map = new Map<string, number>();
	const walk = (list: SessionListNode[]): void => {
		for (const n of list) {
			map.set(n.entry.id, n.children.length);
			walk(n.children);
		}
	};
	walk(nodes);
	return map;
}

/**
 * One session row. Memoized on **primitives only** (the parent resolves the
 * Set/Map lookups to booleans before rendering), so a sidebar re-render —
 * a 5s status poll, a streaming update, a pinned/tag change — re-renders only
 * the rows whose own props actually changed instead of the whole list.
 * `onSelect` / `onContextMenu` must be stable (useCallback) at the call site
 * for the memo to hold.
 */
const SessionRow = memo(function SessionRow({
	id,
	label,
	editableLabel,
	emoji,
	parentLabel,
	forked,
	timestamp,
	updatedAt,
	timeLabel,
	selected,
	splitVisible = false,
	splitGroupMember = false,
	splitGroupHovered = false,
	onSplitGroupHover,
	unread,
	failed,
	paused,
	working,
	retitling,
	untitled,
	indent,
	continuations,
	searchQuery,
	subagent,
	agentName,
	advisor,
	childCount,
	collapsed,
	anim,
	needsYou,
	subtitle,
	hostBadge,
	hostKind,
	hostSessionAttr,
	showFoldGutter = true,
	onToggleCollapse,
	onSelect,
	onContextMenu,
	onRename,
}: {
	id: string;
	label: string;
	/** Raw label used when entering inline rename (empty for untitled). */
	editableLabel: string;
	emoji?: string;
	/** Fork source label, or null when the parent row is absent. Only rendered
	 *  when `forked` is true — a subagent/advisor row has a parentId too. */
	parentLabel: string | null;
	/** 这一行由用户分叉而来({@link isUserFork})——分支标记只在为真时出现;
	 *  子代理/顾问行有父但不算分叉。由列表算好传入,行内不再重算血缘。 */
	forked: boolean;
	timestamp: string;
	/** Last-activity time; the row's compact label prefers it over `timestamp`. */
	updatedAt?: string;
	/** Compact age label ("5m", "12h", "2w"), computed by the list against
	 *  the shared clock so an idle row keeps aging without a tree refresh. */
	timeLabel: string;
	selected: boolean;
	splitVisible?: boolean;
	splitGroupMember?: boolean;
	splitGroupHovered?: boolean;
	onSplitGroupHover?(hovered: boolean): void;
	unread: boolean;
	/** Unread AND the latest completed turn failed (host read state) — the
	 *  row shows the failure marker instead of the plain unread dot. */
	failed: boolean;
	paused: boolean;
	working: boolean;
	/** An AI rename (`session.retitle`) is generating this row's title — the
	 *  row shows a spinner until the request settles. */
	retitling: boolean;
	untitled: boolean;
	indent: number;
	/** Per ancestor guide level: whether that line continues below this row. */
	continuations: readonly boolean[];
	searchQuery: string;
	/** 子代理会话行（父会话的子树行）——渲染子代理标记。 */
	subagent: boolean;
	/** 子代理定义名（`session_init.agent`）——行尾显示，回答“是哪个子代理”。 */
	agentName?: string | null;
	/** 顾问 transcript 行——渲染顾问标记（区别于任务子代理）。 */
	advisor: boolean;
	/** 直接子会话数（>0 = 父行,渲染折叠 chevron）。 */
	childCount: number;
	/** 子树当前是否收起。 */
	collapsed: boolean;
	/** 折叠补间相位：自身或某位祖先的子树正在收起/展开，本行行高跟随补间。 */
	anim: SubtreePhase | null;
	/** 这个会话欠用户东西（待审批 / 待回答 / 待回复）：行尾出现提示标记,
	 *  也是悬浮卡去拉明细的唯一判据。 */
	needsYou: boolean;
	/** Optional muted project subtitle shown beneath the title in status/flat views. */
	subtitle?: string;
	/** Optional host label badge rendered inline for merged remote/WSL sessions. */
	hostBadge?: string;
	/** Optional host kind (`wsl`, `ssh`, `remote`) for subtle badge tinting. */
	hostKind?: string;
	/** Optional `hostId:sessionId` attribute placed on the row button for merged remote sessions. */
	hostSessionAttr?: string;
	/** Reserve left disclosure gutter only when at least one sibling row has children. */
	showFoldGutter?: boolean;
	onToggleCollapse?(id: string): void;
	onSelect(id: string): void;
	onContextMenu?(sessionId: string, x: number, y: number): void;
	/** Double-click title inline rename. Absent keeps the title read-only. */
	onRename?(id: string, title: string): void;
}): ReactNode {
	const itemRef = useRef<HTMLLIElement | null>(null);
	const [editingTitle, setEditingTitle] = useState(false);
	const [titleDraft, setTitleDraft] = useState("");
	const cancelTitleEdit = useRef(false);
	const titleCommitted = useRef(false);
	const commitTitle = (): void => {
		if (titleCommitted.current) return;
		titleCommitted.current = true;
		setEditingTitle(false);
		if (cancelTitleEdit.current) {
			cancelTitleEdit.current = false;
			return;
		}
		const next = titleDraft.trim();
		if (next.length > 0 && next !== editableLabel) {
			beginSidebarPendingWrite(id, { label: next });
			onRename?.(id, next);
		}
	};
	const beginTitleEdit = (): void => {
		if (!onRename) return;
		cancelTitleEdit.current = false;
		titleCommitted.current = false;
		setTitleDraft(editableLabel);
		setEditingTitle(true);
	};
	// 子树折叠的高度补间（use-collapse.ts 同一规范的行级版）：收起把行高锁
	// 到当前值再补到 0px，展开反方向；结束时清掉内联样式回归自然布局。用
	// useLayoutEffect 避免新挂载的展开行在首帧以全高闪现再塌缩。
	useLayoutEffect(() => {
		const li = itemRef.current;
		if (!li || anim === null) return;
		li.style.overflow = "hidden";
		li.style.transition = "none";
		li.style.height = anim === "leaving" ? `${li.scrollHeight}px` : "0px";
		// 强制回流，让起点高度在启用补间前生效。
		void li.offsetHeight;
		li.style.transition = `height ${SUBTREE_ANIM_MS}ms ${SUBTREE_EASING}`;
		li.style.height = anim === "leaving" ? "0px" : `${li.scrollHeight}px`;
		const settle = (): void => {
			if (anim === "entering") {
				li.style.height = "";
				li.style.overflow = "";
			}
		};
		const timer = setTimeout(settle, SUBTREE_ANIM_MS + 60);
		const onEnd = (): void => {
			clearTimeout(timer);
			settle();
		};
		li.addEventListener("transitionend", onEnd, { once: true });
		return () => {
			clearTimeout(timer);
			li.removeEventListener("transitionend", onEnd);
		};
	}, [anim]);
	const rowMainContent = (
		<div className="gui-session-row-body">
			<div className="gui-session-row-headline">
				{treeGuides(indent, continuations)}
				{emoji && (
					<span className="gui-session-emoji" aria-hidden="true">
						{emoji}
					</span>
				)}
				{editingTitle ? (
					<input
						className="gui-session-title gui-session-title-input"
						value={titleDraft}
						autoFocus
						aria-label={t("settings.renameTask")}
						placeholder={t("transcript.untitledSession")}
						onClick={event => event.stopPropagation()}
						onDoubleClick={event => event.stopPropagation()}
						onDragStart={event => event.stopPropagation()}
						onChange={event => setTitleDraft(event.target.value)}
						onBlur={commitTitle}
						onKeyDown={event => {
							if (event.key === "Enter") {
								event.preventDefault();
								commitTitle();
							} else if (event.key === "Escape") {
								event.preventDefault();
								cancelTitleEdit.current = true;
								setEditingTitle(false);
							}
						}}
					/>
				) : (
					<span
						className="gui-session-title"
						title={onRename ? t("settings.renameTask") : undefined}
						onDoubleClick={event => {
							if (!onRename) return;
							event.preventDefault();
							event.stopPropagation();
							beginTitleEdit();
						}}
					>
						{searchQuery.trim() ? <SearchHitText text={label} query={searchQuery} /> : label}
					</span>
				)}
				{hostBadge ? (
					<span className="gui-host-badge" data-host-kind={hostKind} title={hostBadge}>
						{hostBadge}
					</span>
				) : null}
				{failed && (
					<span
						className="gui-dot gui-dot-danger gui-session-failed"
						role="img"
						aria-label={t("general.sessionUnreadFailed")}
						title={t("general.sessionUnreadFailed")}
					/>
				)}
				{needsYou && (
					<span
						className="gui-session-needs-you"
						role="img"
						aria-label={t("general.needsMeRowMarker")}
						title={t("general.needsMeRowMarker")}
					/>
				)}
				{retitling && (
					<span
						className="gui-tree-working"
						data-ai-retitling="1"
						role="img"
						aria-label={t("general.aiRenaming")}
						title={t("general.aiRenaming")}
					>
						<Icon name="loader-4" className="gui-tree-working-spin" />
					</span>
				)}
				{paused && (
					<span className="gui-tree-pause" role="img" aria-label={t("tools.paused")} title={t("tools.paused")}>
						<Icon name="pause" className="h-3 w-3" />
					</span>
				)}
				{working && (
					<span
						className="gui-tree-working"
						role="img"
						aria-label={t("settings.inProgress")}
						title={t("settings.inProgress")}
					>
						<svg className="gui-tree-working-spin" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
							{WORKING_RAYS}
						</svg>
					</span>
				)}
				{forked && parentLabel && (
					<span
						className="gui-tree-fork"
						role="img"
						aria-label={t("general.forkedSession")}
						title={t("general.forkedFromWithName", { name: parentLabel })}
					>
						<Icon name="git-branch" className="h-3 w-3" />
					</span>
				)}
				{subagent && agentName ? (
					<span className="gui-tree-agent" title={`${t("general.subagentSession")}: ${agentName}`}>
						{agentName}
					</span>
				) : null}
				{subagent && (
					<span
						className="gui-tree-fork"
						role="img"
						aria-label={
							agentName ? `${t("general.subagentSession")}: ${agentName}` : t("general.subagentSession")
						}
						title={agentName ? `${t("general.subagentSession")}: ${agentName}` : t("general.subagentSession")}
					>
						<Icon name="ai-agent-fill" className="h-3 w-3" />
					</span>
				)}
				{advisor && (
					<span
						className="gui-tree-advisor"
						role="img"
						aria-label={t("general.advisorSession")}
						title={t("general.advisorSession")}
					>
						<Icon name="sparkling" className="h-3 w-3" />
					</span>
				)}
			</div>
			{subtitle ? (
				<div className="gui-session-subtitle">
					<Icon name="folder-3" className="h-3 w-3 flex-shrink-0 opacity-75" />
					<span className="gui-session-subtitle-text">{subtitle}</span>
				</div>
			) : null}
		</div>
	);
	const hoverPayloadFor = (el: HTMLElement, focusReply = false): SessionHoverPayload => ({
		id,
		label,
		forked,
		parentLabel,
		timestamp,
		updatedAt,
		needsYou,
		advisor,
		...(focusReply ? { focusReply: true } : {}),
		anchor: el.getBoundingClientRect(),
	});
	const rowState = resolveSessionRowState({ failed, needsYou, working, paused, unread });
	return (
		<li ref={itemRef} data-session-id={id} data-advisor={advisor || undefined}>
			<div
				className={`gui-session-row${selected ? " gui-session-row-active" : ""}${
					splitVisible && !selected ? " gui-session-row-split-visible" : ""
				}${splitGroupHovered && !selected ? " gui-session-row-split-group-hover" : ""}${
					unread && !failed ? " gui-session-row--unread" : ""
				}${subtitle ? " gui-session-row--with-subtitle" : ""}${indent > 0 ? " gui-session-row--child" : ""}`}
				data-row-state={rowState}
				data-thumb-active={selected ? "" : undefined}
				data-split-visible={splitVisible ? "true" : undefined}
				data-split-group-hover={splitGroupHovered ? "true" : undefined}
				onClick={event => {
					if ((event.target as HTMLElement).closest("button")) return;
					tapFeedback();
					clearSessionHover();
					onSelect(id);
				}}
				onContextMenu={e => {
					e.preventDefault();
					e.stopPropagation();
					onContextMenu?.(id, e.clientX, e.clientY);
				}}
				onMouseEnter={e => {
					if (splitGroupMember) onSplitGroupHover?.(true);
					reportSessionHover(hoverPayloadFor(e.currentTarget));
				}}
				onMouseLeave={() => {
					if (splitGroupMember) onSplitGroupHover?.(false);
					clearSessionHover();
				}}
				onKeyDown={e => {
					// → 键开卡（KiroCrew 同路径）：焦点在行主按钮上时立即出卡并聚焦回复框。
					if (
						e.key === "ArrowRight" &&
						!e.altKey &&
						!e.metaKey &&
						!e.ctrlKey &&
						!e.shiftKey &&
						(e.target as HTMLElement).closest(".gui-session-row-main")
					) {
						e.preventDefault();
						reportSessionHover(hoverPayloadFor(e.currentTarget, true));
					}
				}}
				{...(untitled ? { "data-untitled": "1" } : {})}
				aria-busy={retitling || undefined}
				draggable
				onDragStart={e => {
					clearSessionHover();
					const dragTitle = label?.trim() || id;
					writeSidebarSessionDragData(e.dataTransfer, {
						sessionId: id,
						title: dragTitle,
						isBot: false,
					});
					e.dataTransfer.effectAllowed = "copyMove";
					// Use a compact off-cursor pill so Chromium's full-row snapshot does
					// not sit directly over the centered SplitDropOverlay badge.
					if (typeof e.dataTransfer.setDragImage === "function" && typeof document !== "undefined") {
						const ghost = document.createElement("div");
						ghost.className = "gui-session-drag-ghost";
						ghost.textContent = dragTitle.length > 28 ? `${dragTitle.slice(0, 27)}…` : dragTitle;
						document.body.appendChild(ghost);
						e.dataTransfer.setDragImage(ghost, -16, -12);
						requestAnimationFrame(() => ghost.remove());
					}
				}}
				onDragEnd={() => {
					setActiveSidebarSessionDrag(null);
				}}
			>
				{/* Sub-session fold: its own control, beside the row's main
				 * button — nested buttons are the shape this split removes. */}
				{childCount > 0 ? (
					<button
						type="button"
						className="gui-tree-fold"
						aria-label={t(collapsed ? "general.expandSubtree" : "general.collapseSubtree")}
						aria-expanded={!collapsed}
						title={t(collapsed ? "general.expandSubtree" : "general.collapseSubtree")}
						onClick={e => {
							e.stopPropagation();
							onToggleCollapse?.(id);
						}}
					>
						<Icon
							name="arrow-right-s"
							className={`h-3 w-3 gui-tree-fold-arrow${collapsed ? "" : " gui-tree-fold-arrow--open"}`}
						/>
					</button>
				) : showFoldGutter ? (
					<span className="gui-tree-fold gui-tree-fold--leaf" aria-hidden="true" />
				) : null}
				{editingTitle ? (
					// Rename keeps a plain container: an <input> inside a <button> is
					// nested interactive content, which is the shape this split exists
					// to remove.
					<div className="gui-session-row-main">{rowMainContent}</div>
				) : (
					<button
						type="button"
						className="gui-session-row-main"
						data-host-session={hostSessionAttr}
						aria-current={selected ? "true" : undefined}
						onClick={() => {
							tapFeedback();
							clearSessionHover();
							onSelect(id);
						}}
					>
						{rowMainContent}
					</button>
				)}
				{childCount > 1 && collapsed ? (
					<span className="gui-tree-child-count" aria-hidden="true">
						{childCount}
					</span>
				) : null}
				{/* Last activity beats creation time: a session resumed today
				 *  should not still read "3 days ago". The tooltip carries
				 *  both readings so the creation date is never lost. */}
				<span
					className="gui-session-time"
					title={
						updatedAt && updatedAt !== timestamp
							? `${t("general.lastActive")}: ${fullTime(updatedAt)} · ${t("general.createdAt")}: ${fullTime(timestamp)}`
							: fullTime(timestamp)
					}
				>
					{timeLabel}
				</span>
				{onContextMenu && !editingTitle ? (
					<button
						type="button"
						className="gui-session-more-trigger"
						title={t("tools.more")}
						aria-label={t("tools.more")}
						aria-haspopup="menu"
						onClick={e => {
							e.stopPropagation();
							clearSessionHover();
							const rect = e.currentTarget.getBoundingClientRect();
							onContextMenu(id, rect.right, rect.bottom + 4);
						}}
					>
						<Icon name="more" className="h-3.5 w-3.5" />
					</button>
				) : null}
			</div>
		</li>
	);
});

/** Where the list's scroll container sat when rects were captured — the
 *  FLIP baseline has to be corrected for any scrolling between commits, or
 *  the settle animation would travel by the scroll delta as well. */
interface FlipAnchor {
	el: Element;
	left: number;
	top: number;
	scrollLeft: number;
	scrollTop: number;
}

function flipAnchorOf(root: HTMLElement): FlipAnchor | null {
	let el = root.parentElement;
	while (el) {
		const style = getComputedStyle(el);
		const scrollableY =
			(style.overflowY === "auto" || style.overflowY === "scroll" || style.overflowY === "overlay") &&
			el.scrollHeight > el.clientHeight;
		const scrollableX =
			(style.overflowX === "auto" || style.overflowX === "scroll" || style.overflowX === "overlay") &&
			el.scrollWidth > el.clientWidth;
		if (scrollableX || scrollableY) {
			const rect = el.getBoundingClientRect();
			return { el, left: rect.left, top: rect.top, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop };
		}
		el = el.parentElement;
	}
	return null;
}

function SessionListComponent({
	nodes,
	selectedId,
	onSelect,
	onContextMenu,
	unread,
	failed,
	pausedIds,
	workingIds,
	emojis,
	subtitles,
	maxVisible,
	searchQuery = "",
	sort = "statusTime",
	retitlingId = null,
	needsYouIds,
	onRenameSession,
	inlineRemoteItems,
	activeHostLabel,
	onOpenRemoteSession,
	onRemoteContextMenu,
}: {
	nodes: SessionListNode[];
	selectedId: string | null;
	onSelect(id: string): void;
	onContextMenu?(sessionId: string, x: number, y: number): void;
	retitlingId?: string | null;
	unread?: ReadonlySet<string>;
	failed?: ReadonlySet<string>;
	pausedIds?: ReadonlySet<string>;
	workingIds?: ReadonlySet<string>;
	needsYouIds?: ReadonlySet<string>;
	/** Kept optional for legacy callers; rows now render live state only. */
	statuses?: ReadonlyMap<string, SessionStatus>;
	/** Kept optional for legacy callers. */
	manualTags?: ReadonlyMap<string, SessionStatus>;
	emojis?: ReadonlyMap<string, string>;
	/** Optional muted project subtitle per session id. */
	subtitles?: ReadonlyMap<string, string>;
	/** Progressive disclosure cap for root rows when not searching. */
	maxVisible?: number;
	onRenameSession?(id: string, title: string): void;
	sort?: "statusTime" | "none";
	searchQuery?: string;
	/** Remote/WSL sessions merged inline into this logical project list. */
	inlineRemoteItems?: readonly InlineRemoteSessionItem[];
	/** Active host label shown on local rows when a project mixes multiple hosts (Orca parity). */
	activeHostLabel?: string;
	onOpenRemoteSession?(hostId: string, sessionId: string): void;
	onRemoteContextMenu?(item: InlineRemoteSessionItem, x: number, y: number): void;
}): ReactNode {
	const now = useSyncExternalStore(
		subscribeAgeClock,
		() => ageNow,
		() => ageNow,
	);
	const _pendingVersion = useSyncExternalStore(
		subscribeSidebarPendingLayer,
		getSidebarPendingLayerVersion,
		getSidebarPendingLayerVersion,
	);
	const [showAll, setShowAll] = useState(false);
	const remoteById = useMemo(() => {
		const map = new Map<string, InlineRemoteSessionItem>();
		const walk = (item: InlineRemoteSessionItem, session: InlineRemoteSessionItem["session"]): void => {
			map.set(session.id, {
				hostId: item.hostId,
				hostLabel: item.hostLabel,
				hostKind: item.hostKind,
				session,
			});
			for (const child of session.children ?? []) {
				walk(item, child);
			}
		};
		for (const item of inlineRemoteItems ?? []) {
			walk(item, item.session);
		}
		return map;
	}, [inlineRemoteItems]);
	const mergedNodes = useMemo<SessionListNode[]>(() => {
		if (!inlineRemoteItems || inlineRemoteItems.length === 0) return nodes;
		const toNode = (session: InlineRemoteSessionItem["session"], parentId: string | null): SessionListNode => {
			const iso = new Date(session.updatedAt || Date.now()).toISOString();
			return {
				entry: {
					type: "session",
					parentId: session.parentId ?? parentId,
					id: session.id,
					label: session.label,
					timestamp: iso,
					updatedAt: iso,
					...(session.subagent ? { subagent: true } : {}),
					...(session.advisor ? { advisor: true } : {}),
					...(session.agentName ? { agentName: session.agentName } : {}),
				},
				label: session.label,
				children: (session.children ?? []).map(child => toNode(child, session.id)),
			};
		};
		const synthetic: SessionListNode[] = inlineRemoteItems.map(item => toNode(item.session, null));
		return [...nodes, ...synthetic];
	}, [nodes, inlineRemoteItems]);
	const ordered = useMemo(
		() =>
			sort !== "none"
				? sortSessionTree(mergedNodes, (a, b) => {
						return sessionSortKey(b) - sessionSortKey(a) || b.entry.id.localeCompare(a.entry.id);
					})
				: mergedNodes,
		[mergedNodes, sort],
	);
	const { expanded: expandedIds, phases } = useSyncExternalStore(
		subscribeSubtrees,
		getSubtreesSnapshot,
		getSubtreesSnapshot,
	);
	const expandAll = searchQuery.trim().length > 0;
	const childCounts = useMemo(() => childCountMap(ordered), [ordered]);
	useEffect(() => {
		const parents = new Set<string>();
		for (const [id, count] of childCounts) {
			if (count > 0) parents.add(id);
		}
		registerSubtreeParents(parents);
	}, [childCounts]);
	const visibleOrdered = useMemo(() => {
		if (!maxVisible || showAll || searchQuery.trim() || ordered.length <= maxVisible) {
			return ordered;
		}
		const head = ordered.slice(0, maxVisible);
		if (selectedId && !head.some(n => n.entry.id === selectedId || sessionAncestorIds([n], selectedId) !== null)) {
			const selectedRoot = ordered.find(
				n => n.entry.id === selectedId || sessionAncestorIds([n], selectedId) !== null,
			);
			if (selectedRoot) return [...head, selectedRoot];
		}
		return head;
	}, [ordered, maxVisible, showAll, searchQuery, selectedId]);
	const hiddenCount = ordered.length - visibleOrdered.length;
	const flat = useMemo(
		() => flattenTree(pruneCollapsedNodes(visibleOrdered, expandedIds, expandAll)),
		[visibleOrdered, expandedIds, expandAll],
	);
	const parentOf = useMemo(() => {
		const map = new Map<string, string>();
		const walk = (list: SessionListNode[]): void => {
			for (const n of list) {
				for (const c of n.children) map.set(c.entry.id, n.entry.id);
				walk(n.children);
			}
		};
		walk(visibleOrdered);
		return map;
	}, [visibleOrdered]);
	const animFor = (id: string): SubtreePhase | null => {
		let current = parentOf.get(id);
		while (current !== undefined) {
			const phase = phases.get(current);
			if (phase !== undefined) return phase;
			current = parentOf.get(current);
		}
		return null;
	};
	const listRef = useRef<HTMLUListElement | null>(null);
	const flipPrevRef = useRef<{ points: Map<string, FlipPoint>; anchor: FlipAnchor | null } | null>(null);
	const flatIdsKey = flat.map(f => f.node.entry.id).join("\n");
	useLayoutEffect(() => {
		const root = listRef.current;
		if (!root) {
			flipPrevRef.current = null;
			return;
		}
		const prev = flipPrevRef.current;
		const anchor = flipAnchorOf(root);
		const current = captureRectsByKey(root, "[data-session-id]", "data-session-id");
		flipPrevRef.current = { points: current, anchor };
		for (const id of current.keys()) {
			if (prev?.points.has(id)) continue;
			const from = takeFlipHandoff(id);
			if (from) animateFlip(root, "[data-session-id]", "data-session-id", new Map([[id, from]]));
		}
		if (!prev) return;
		let adjusted = prev.points;
		if (prev.anchor && anchor && prev.anchor.el === anchor.el) {
			const dx = anchor.left - prev.anchor.left + (prev.anchor.scrollLeft - anchor.scrollLeft);
			const dy = anchor.top - prev.anchor.top + (prev.anchor.scrollTop - anchor.scrollTop);
			if (dx !== 0 || dy !== 0) {
				adjusted = new Map([...prev.points].map(([id, p]) => [id, { x: p.x + dx, y: p.y + dy }] as const));
			}
		}
		animateFlip(root, "[data-session-id]", "data-session-id", adjusted);
	}, [flatIdsKey]);
	const splitVisibleIds = useContext(SplitVisibleSessionsContext);
	const splitGroupHover = useContext(SplitGroupHoverContext);
	useEffect(() => {
		reconcileSidebarPendingLabels(flat.map(f => ({ id: f.node.entry.id, label: f.node.entry.label ?? "" })));
	}, [flat]);
	const remoteByIdRef = useRef(remoteById);
	remoteByIdRef.current = remoteById;
	const onSelectRef = useRef(onSelect);
	onSelectRef.current = onSelect;
	const onOpenRemoteSessionRef = useRef(onOpenRemoteSession);
	onOpenRemoteSessionRef.current = onOpenRemoteSession;
	const onContextMenuRef = useRef(onContextMenu);
	onContextMenuRef.current = onContextMenu;
	const onRemoteContextMenuRef = useRef(onRemoteContextMenu);
	onRemoteContextMenuRef.current = onRemoteContextMenu;
	const handleRowSelect = useCallback((id: string): void => {
		const remoteItem = remoteByIdRef.current.get(id);
		if (remoteItem && onOpenRemoteSessionRef.current) {
			onOpenRemoteSessionRef.current(remoteItem.hostId, remoteItem.session.id);
		} else {
			onSelectRef.current(id);
		}
	}, []);
	const handleRowContextMenu = useCallback((id: string, x: number, y: number): void => {
		const remoteItem = remoteByIdRef.current.get(id);
		if (remoteItem && onRemoteContextMenuRef.current) {
			onRemoteContextMenuRef.current(remoteItem, x, y);
		} else {
			onContextMenuRef.current?.(id, x, y);
		}
	}, []);
	if (flat.length === 0) return null;
	const byId = new Map(flat.map(f => [f.node.entry.id, f.node]));
	const hasAnyParent = flat.some(f => (childCounts.get(f.node.entry.id) ?? 0) > 0);
	return (
		<ul ref={listRef} className={`gui-session-list${hasAnyParent ? "" : " gui-session-list--flat"}`}>
			{flat.map(({ node, indent, continuations }) => {
				const parent = node.entry.parentId ? byId.get(node.entry.parentId) : null;
				const rawLabel = node.entry.label ?? "";
				const baseUnread = unread?.has(node.entry.id) ?? false;
				const baseFailed = failed?.has(node.entry.id) ?? false;
				const overlaid = applySidebarPendingOverlay(node.entry.id, {
					label: rawLabel || undefined,
					unread: baseUnread,
					failed: baseFailed,
				});
				const effectiveRawLabel = overlaid.label ?? rawLabel;
				const advisorUntitled = node.entry.advisor === true && !effectiveRawLabel.trim();
				const forked = isUserFork(node.entry);
				const remoteItem = remoteById.get(node.entry.id);
				const timeLabel = rowTime(node.entry.updatedAt ?? node.entry.timestamp, now);
				const needsYou = needsYouIds?.has(node.entry.id) ?? false;
				const isSplitVisible = splitVisibleIds?.has(node.entry.id) ?? false;
				const isSplitGroupMember = splitGroupHover?.memberIds.has(node.entry.id) ?? false;
				return (
					<SessionRow
						key={remoteItem ? `${remoteItem.hostId}:${node.entry.id}` : node.entry.id}
						id={node.entry.id}
						label={
							advisorUntitled
								? t("general.advisorSession")
								: effectiveRawLabel || t("transcript.untitledSession")
						}
						editableLabel={effectiveRawLabel}
						emoji={emojis?.get(node.entry.id)}
						subtitle={indent === 0 ? subtitles?.get(node.entry.id) : undefined}
						hostBadge={indent === 0 ? (remoteItem?.hostLabel ?? activeHostLabel) : undefined}
						hostKind={indent === 0 ? remoteItem?.hostKind : undefined}
						hostSessionAttr={remoteItem ? `${remoteItem.hostId}:${remoteItem.session.id}` : undefined}
						showFoldGutter={hasAnyParent}
						parentLabel={parent ? (parent.entry.label ?? t("transcript.untitledSession")) : null}
						forked={forked}
						timestamp={node.entry.timestamp}
						updatedAt={node.entry.updatedAt}
						timeLabel={timeLabel}
						selected={node.entry.id === selectedId}
						splitVisible={isSplitVisible}
						splitGroupMember={isSplitGroupMember}
						splitGroupHovered={Boolean(isSplitGroupMember && splitGroupHover?.hovered)}
						onSplitGroupHover={splitGroupHover?.setHovered}
						unread={overlaid.unread ?? baseUnread}
						failed={overlaid.failed ?? baseFailed}
						paused={remoteItem ? remoteItem.session.paused === true : (pausedIds?.has(node.entry.id) ?? false)}
						working={
							remoteItem
								? remoteItem.session.working === true && remoteItem.session.paused !== true
								: (workingIds?.has(node.entry.id) ?? false)
						}
						retitling={retitlingId === node.entry.id}
						untitled={!advisorUntitled && !effectiveRawLabel.trim()}
						indent={indent}
						continuations={continuations}
						searchQuery={searchQuery}
						subagent={node.entry.subagent === true}
						agentName={node.entry.advisor === true ? null : node.entry.agentName}
						advisor={node.entry.advisor === true}
						childCount={childCounts.get(node.entry.id) ?? 0}
						collapsed={(!expandAll && !expandedIds.has(node.entry.id)) || phases.get(node.entry.id) === "leaving"}
						anim={animFor(node.entry.id)}
						needsYou={needsYou}
						onToggleCollapse={toggleSubtreeCollapse}
						onSelect={handleRowSelect}
						onContextMenu={onContextMenu || onRemoteContextMenu ? handleRowContextMenu : undefined}
						onRename={remoteItem ? undefined : onRenameSession}
					/>
				);
			})}
			{hiddenCount > 0 ? (
				<li>
					<button type="button" className="gui-session-more-btn" onClick={() => setShowAll(true)}>
						<Icon name="arrow-down-s" className="h-3.5 w-3.5 opacity-70" />
						<span>{t("settings.showMoreSessions", { count: hiddenCount })}</span>
					</button>
				</li>
			) : null}
		</ul>
	);
}

/**
 * Memoized shell around the list body: callers pass useMemo'd Sets/Maps and
 * stable callbacks, so a sidebar re-render that doesn't move any prop (menu
 * toggles, hover state) skips the whole list — the sort/flatten memos inside
 * already guard the pipeline, and the row elements are memoized on their
 * own primitive props below this.
 */
export const SessionList = memo(SessionListComponent);
