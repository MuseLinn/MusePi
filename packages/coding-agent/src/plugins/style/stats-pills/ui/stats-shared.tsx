/**
 * 性能与用量读数（slot: `conversation.composer.dock`）— 插件自己的组件。
 *
 * 两枚胶囊（液态玻璃样式用本应用的设计令牌）：
 *
 * - **活动**（`data-composer-stat="activity"`）：轮次/步数 + 解码速度；
 *   窗口里有任一计时读数时是可点击按钮，点开弹窗列出模型耗时、工具耗时、
 *   平均首字、速度；
 * - **用量**（`data-composer-stat="usage"`）：token 总量 + 缓存命中率；
 *   点击弹窗按账单桶拆分（命中、未缓存输入、输入、缓存读、缓存写、输出、
 *   花费）。
 *
 * 数据全部来自宿主已有的 `session.contextUsage` RPC：
 *
 * - `usage` 块 — token 用量、花费、缓存命中率（持久投影，翻页/压缩不动）；
 * - `windowStats` 块 — 可见窗口计时折叠（轮次、步数、耗时、首字、解码），
 *   回答「这次会话现在有多快」。
 *
 * 显示规则（与宿主原来的读数行一致，避免用户升级后看到不一样的数字）：
 *
 * - **简洁模式**：只显示速度与缓存命中率两枚纯读数胶囊，无弹窗；
 * - **详细模式**：两枚胶囊都可点击（活动胶囊在没有计时读数时退化为纯读数）；
 * - **没有读数时保留固定高度并显示 `—`**——初始加载和空会话不推动输入区。
 *
 * 弹窗行为约定：同一行最多开一个；Escape 或点外部关闭；弹窗门户到
 * body 并用锚点量位，不被输入区的裁切上下文吞掉。
 *
 * 简洁/详细偏好存在 localStorage，与设置页的那一行共用同一个键，所以在哪边
 * 改都同帧生效。
 */

import "./stats-pills.css";

// ── 平台面 ──────────────────────────────────────────────────────────────
// 宿主把此文件编译给 renderer，但在 daemon 工程内做类型检查（无 DOM lib）。
// 只声明用到的最小表面；组件通过 `React` 标识符取宿主的 React 实例
// （编译器 define: React → window.MusePiReact，绝不裸 import react）。

declare const React: {
	createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown;
	createPortal: (children: unknown, container: unknown) => unknown;
	Fragment: unknown;
	useState: <T>(initial: T | (() => T)) => [T, (v: T | ((prev: T) => T)) => void];
	useEffect: (fn: () => void | (() => void), deps?: readonly unknown[]) => void;
	useLayoutEffect: (fn: () => void | (() => void), deps?: readonly unknown[]) => void;
	useRef: <T>(initial: T | null) => { current: T | null };
	useSyncExternalStore: <T>(subscribe: (cb: () => void) => () => void, get: () => T, getServer: () => T) => T;
};
declare const window: {
	addEventListener(type: string, cb: (ev?: unknown) => void): void;
	removeEventListener(type: string, cb: (ev?: unknown) => void): void;
	matchMedia?(query: string): { readonly matches: boolean };
	readonly innerWidth?: number;
	readonly innerHeight: number;
};
declare const localStorage: {
	getItem(key: string): string | null;
};
declare const document: {
	readonly body: unknown;
	readonly documentElement?: { readonly classList?: { contains(token: string): boolean } };
	readonly hidden?: boolean;
	addEventListener(type: string, cb: (ev?: unknown) => void): void;
	removeEventListener(type: string, cb: (ev?: unknown) => void): void;
};
declare function requestAnimationFrame(cb: (time: number) => void): number;
declare function cancelAnimationFrame(id: number): void;

interface RectLike {
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
}
interface StyleLike {
	left: string;
	top: string;
	width: string;
	height: string;
	borderRadius: string;
	opacity: string;
	transform: string;
}
export interface ElemLike {
	getBoundingClientRect(): RectLike;
	contains?(node: unknown): boolean;
	readonly offsetWidth?: number;
	readonly offsetHeight?: number;
	readonly style?: StyleLike;
}

export type ReactNode = unknown;
export type StatsMode = "detailed" | "compact";
type StatId = "activity" | "usage";

/** One `session.contextUsage` usage row, as the daemon sends it. */
export interface UsageView {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	totalTokens: number;
	cost: number;
	cacheHitRate: number | null;
}

/** One `session.contextUsage.windowStats` row (pi-wire 的 WindowStats 形状)。 */
export interface WindowStatsView {
	turns: number;
	steps: number;
	llmMs: number;
	toolMs: number;
	ttftMs: number;
	ttftSteps: number;
	decodeMs: number;
	decodeTokens: number;
}

interface ContextUsageResponse {
	usage?: UsageView | null;
	windowStats?: WindowStatsView | null;
}

export interface SlotProps {
	rpc?: {
		request: <T>(method: string, params?: Record<string, unknown>) => Promise<T>;
		addEventListener?: (listener: (event: { sessionId?: string; kind?: string }) => void) => () => void;
	} | null;
	sessionId?: string | null;
}

const STATS_MODE_KEY = "musepi-gui-stats-mode";
const STATS_MODE_EVENT = "musepi-stats-mode-changed";
const POLL_INTERVAL_MS = 3000;
/** Stop periodic polling after this many consecutive unchanged reads on an idle session;
 *  resumes immediately on any RPC session event or sessionId change. */
const IDLE_UNCHANGED_POLL_LIMIT = 2;

interface SharedReadingState {
	usage: UsageView | null;
	windowStats: WindowStatsView | null;
}

interface SharedSessionEntry {
	state: SharedReadingState;
	listeners: Set<() => void>;
	timer: ReturnType<typeof setInterval> | null;
	inFlight: boolean;
	unchangedPolls: number;
	idlePaused: boolean;
	unsubEvents: (() => void) | null;
	onVisibilityChange: (() => void) | null;
}

const EMPTY_READINGS: SharedReadingState = { usage: null, windowStats: null };
const SHARED_READINGS = new WeakMap<object, Map<string, SharedSessionEntry>>();
/** Tracks whether an empty-state placeholder rendered before a pill populated, so
 *  `mpstats-pill-morph` plays strictly one-shot on real empty -> populated transitions. */
const PENDING_EMPTY_MORPH = new Set<StatId>();

function markEmptyRendered(): void {
	PENDING_EMPTY_MORPH.add("activity");
	PENDING_EMPTY_MORPH.add("usage");
}

function consumePendingMorph(stat: StatId): boolean {
	if (!PENDING_EMPTY_MORPH.has(stat)) return false;
	PENDING_EMPTY_MORPH.delete(stat);
	return true;
}

function sameUsage(a: UsageView | null, b: UsageView | null): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.input === b.input &&
		a.output === b.output &&
		a.cacheRead === b.cacheRead &&
		a.cacheWrite === b.cacheWrite &&
		a.totalTokens === b.totalTokens &&
		a.cost === b.cost &&
		a.cacheHitRate === b.cacheHitRate
	);
}

function sameWindowStats(a: WindowStatsView | null, b: WindowStatsView | null): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.turns === b.turns &&
		a.steps === b.steps &&
		a.llmMs === b.llmMs &&
		a.toolMs === b.toolMs &&
		a.ttftMs === b.ttftMs &&
		a.ttftSteps === b.ttftSteps &&
		a.decodeMs === b.decodeMs &&
		a.decodeTokens === b.decodeTokens
	);
}

function normalizeSessionId(sessionId: string | null | undefined): string | null {
	if (typeof sessionId !== "string") return null;
	const trimmed = sessionId.trim();
	return trimmed.length > 0 ? trimmed : null;
}

function subscribeSharedReadings(
	rpc: NonNullable<SlotProps["rpc"]>,
	sessionId: string,
	onChange: () => void,
): { getSnapshot: () => SharedReadingState; unsubscribe: () => void } {
	let bySession = SHARED_READINGS.get(rpc);
	if (!bySession) {
		bySession = new Map();
		SHARED_READINGS.set(rpc, bySession);
	}
	let entry = bySession.get(sessionId);
	if (!entry) {
		entry = {
			state: EMPTY_READINGS,
			listeners: new Set(),
			timer: null,
			inFlight: false,
			unchangedPolls: 0,
			idlePaused: false,
			unsubEvents: null,
			onVisibilityChange: null,
		};
		bySession.set(sessionId, entry);
	}
	const activeEntry = entry;
	const activeMap = bySession;
	activeEntry.listeners.add(onChange);

	const stopTimer = (): void => {
		if (activeEntry.timer !== null) {
			clearInterval(activeEntry.timer);
			activeEntry.timer = null;
		}
	};

	const poll = (): void => {
		if (activeEntry.inFlight || activeEntry.listeners.size === 0 || activeEntry.idlePaused) return;
		if (typeof document !== "undefined" && document.hidden === true) return;
		activeEntry.inFlight = true;
		void rpc
			.request<ContextUsageResponse | null>("session.contextUsage", { sessionId })
			.then(row => {
				if (activeEntry.listeners.size === 0) return;
				if (row === null) {
					activeEntry.unchangedPolls += 1;
					if (activeEntry.unchangedPolls >= IDLE_UNCHANGED_POLL_LIMIT) {
						activeEntry.idlePaused = true;
						stopTimer();
					}
					return;
				}
				const nextUsage = row.usage ?? null;
				const nextWindow = row.windowStats ?? null;
				const unchanged =
					sameUsage(activeEntry.state.usage, nextUsage) &&
					sameWindowStats(activeEntry.state.windowStats, nextWindow);
				if (unchanged) {
					activeEntry.unchangedPolls += 1;
					if (activeEntry.unchangedPolls >= IDLE_UNCHANGED_POLL_LIMIT) {
						activeEntry.idlePaused = true;
						stopTimer();
					}
					return;
				}
				activeEntry.unchangedPolls = 0;
				activeEntry.idlePaused = false;
				activeEntry.state = { usage: nextUsage, windowStats: nextWindow };
				for (const listener of activeEntry.listeners) listener();
			})
			.catch(() => {
				// A transient read failure must not erase the last good readings.
			})
			.finally(() => {
				activeEntry.inFlight = false;
			});
	};

	const ensurePolling = (): void => {
		if (activeEntry.listeners.size === 0) return;
		activeEntry.idlePaused = false;
		activeEntry.unchangedPolls = 0;
		poll();
		if (activeEntry.timer === null) {
			activeEntry.timer = setInterval(poll, POLL_INTERVAL_MS);
		}
	};

	if (activeEntry.timer === null && !activeEntry.idlePaused) {
		ensurePolling();
	}

	if (activeEntry.unsubEvents === null && typeof rpc.addEventListener === "function") {
		activeEntry.unsubEvents = rpc.addEventListener(event => {
			if (event.sessionId !== sessionId) return;
			ensurePolling();
		});
	}

	if (activeEntry.onVisibilityChange === null && typeof document !== "undefined") {
		const onVis = (): void => {
			if (document.hidden !== true && activeEntry.listeners.size > 0 && activeEntry.idlePaused) {
				activeEntry.idlePaused = false;
				activeEntry.unchangedPolls = IDLE_UNCHANGED_POLL_LIMIT - 1;
				poll();
			}
		};
		activeEntry.onVisibilityChange = onVis;
		document.addEventListener("visibilitychange", onVis);
	}

	return {
		getSnapshot: () => activeEntry.state,
		unsubscribe: () => {
			activeEntry.listeners.delete(onChange);
			if (activeEntry.listeners.size === 0) {
				stopTimer();
				if (activeEntry.unsubEvents) {
					activeEntry.unsubEvents();
					activeEntry.unsubEvents = null;
				}
				if (activeEntry.onVisibilityChange && typeof document !== "undefined") {
					document.removeEventListener("visibilitychange", activeEntry.onVisibilityChange);
					activeEntry.onVisibilityChange = null;
				}
				activeMap.delete(sessionId);
			}
		},
	};
}

/** 空读数占位（第一枚胶囊负责，精致微胶囊占位保持 24px 恒定高度，消除原始 `—` 字符与跳动）。 */
export function StatsEmpty(): ReactNode {
	markEmptyRendered();
	return React.createElement(
		"span",
		{ className: "mpstats-empty", "data-composer-stat": "idle", "aria-hidden": true },
		React.createElement("span", { className: "mpstats-empty-dot" }),
	);
}

/** 简洁/详细偏好：两枚胶囊各自订阅同一个 localStorage 键。 */
export function useStatsMode(): StatsMode {
	return React.useSyncExternalStore(subscribeStatsMode, readStatsMode, () => "detailed" as StatsMode);
}

/** `session.contextUsage` 读数。同一 `(rpc, sessionId)` 下的两枚胶囊共享一次
 *  轮询并在同一帧同步更新；空闲会话读数未变化时跳过状态写入并暂停轮询，
 *  收到会话事件或切换会话后再唤醒，彻底消除周期性闪烁与重渲染。 */
export function useStatsReadings(
	rpc: SlotProps["rpc"],
	sessionId: string | null | undefined,
): { usage: UsageView | null; windowStats: WindowStatsView | null } {
	const currentSessionId = normalizeSessionId(sessionId);
	const [readings, setReadings] = React.useState<{
		sessionId: string | null;
		usage: UsageView | null;
		windowStats: WindowStatsView | null;
	}>({ sessionId: null, usage: null, windowStats: null });
	React.useEffect(() => {
		setReadings(current =>
			current.sessionId === currentSessionId
				? current
				: { sessionId: currentSessionId, usage: null, windowStats: null },
		);
		if (!rpc || !currentSessionId) return;
		let alive = true;
		const applySnapshot = (next: SharedReadingState): void => {
			setReadings(current => {
				if (
					current.sessionId === currentSessionId &&
					sameUsage(current.usage, next.usage) &&
					sameWindowStats(current.windowStats, next.windowStats)
				) {
					return current;
				}
				return { sessionId: currentSessionId, usage: next.usage, windowStats: next.windowStats };
			});
		};
		const sub = subscribeSharedReadings(rpc, currentSessionId, () => {
			if (!alive) return;
			applySnapshot(sub.getSnapshot());
		});
		const initial = sub.getSnapshot();
		if (initial !== EMPTY_READINGS) {
			applySnapshot(initial);
		}
		return () => {
			alive = false;
			sub.unsubscribe();
		};
	}, [rpc, currentSessionId]);
	return currentSessionId === readings.sessionId
		? { usage: readings.usage, windowStats: readings.windowStats }
		: { usage: null, windowStats: null };
}

function readStatsMode(): StatsMode {
	try {
		return localStorage.getItem(STATS_MODE_KEY) === "compact" ? "compact" : "detailed";
	} catch {
		return "detailed";
	}
}

function subscribeStatsMode(onChange: () => void): () => void {
	const onEvent = (): void => onChange();
	window.addEventListener(STATS_MODE_EVENT, onEvent);
	window.addEventListener("storage", onEvent);
	return () => {
		window.removeEventListener(STATS_MODE_EVENT, onEvent);
		window.removeEventListener("storage", onEvent);
	};
}

// ── 数字格式 ──────────────────────────────────────────────────────────────

/** Compact token count ("1.2M", "34.5K", "812"). */
function formatTokens(n: number): string {
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
	if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
	return String(Math.round(n));
}

/** USD with sub-cent precision kept visible — session totals are small. */
function formatSpend(cost: number): string {
	if (cost >= 1) return `$${cost.toFixed(2)}`;
	if (cost >= 0.01) return `$${cost.toFixed(3)}`;
	return `$${cost.toFixed(4)}`;
}

/** Compact duration: 45.2s under a minute, 2m42s from there on. */
function formatDuration(ms: number): string {
	const s = ms / 1000;
	if (s < 60) return `${Math.round(s * 10) / 10}s`;
	const whole = Math.round(s);
	return `${Math.floor(whole / 60)}m${whole % 60}s`;
}

/** Decode speed reading; null when no decode-timed step exists. */
function formatSpeed(stats: WindowStatsView): string | null {
	return stats.decodeMs > 0 ? `${((stats.decodeTokens / stats.decodeMs) * 1000).toFixed(1)} tok/s` : null;
}

/**
 * Cache-hit percent text: integer text when integer rounding stays
 * below 100, otherwise the minimum decimal precision that still rounds below
 * 100; a full hit returns "100".
 */
function formatHitRate(percent: number): string {
	for (let prec = 0; prec <= 2; prec += 1) {
		const text = percent.toFixed(prec);
		if (Number.parseFloat(text) < 100) return text;
	}
	return "100";
}

/** Billed input buckets + output — the usage pill's「总 tok」figure. */
function billedTotalTokens(usage: UsageView): number {
	return usage.input + usage.cacheRead + usage.cacheWrite + usage.output;
}

/** True when the session has billed any tokens — gates the usage pill. */
export function hasTokenActivity(usage: UsageView | null): boolean {
	return usage !== null && (usage.input + usage.cacheRead + usage.cacheWrite > 0 || usage.output > 0);
}

/** True when the window carries no timing figure at all. */
function hasAnyTiming(stats: WindowStatsView): boolean {
	return stats.llmMs > 0 || stats.toolMs > 0 || stats.ttftSteps > 0 || stats.decodeMs > 0;
}

// ── 图标（内联 SVG，插件不引宿主的图标库）───────────────────────────────

function GaugeIcon(): ReactNode {
	return React.createElement(
		"svg",
		{ width: 12, height: 12, viewBox: "0 0 16 16", fill: "none", "aria-hidden": true },
		React.createElement("circle", { cx: 8, cy: 9, r: 5.5, stroke: "currentColor", strokeWidth: 1.4 }),
		React.createElement("path", {
			d: "M8 9 L10.5 5.5",
			stroke: "currentColor",
			strokeWidth: 1.4,
			strokeLinecap: "round",
		}),
		React.createElement("path", {
			d: "M2.5 4.5 L4 6",
			stroke: "currentColor",
			strokeWidth: 1.4,
			strokeLinecap: "round",
		}),
	);
}

function DatabaseIcon(): ReactNode {
	return React.createElement(
		"svg",
		{ width: 12, height: 12, viewBox: "0 0 16 16", fill: "none", "aria-hidden": true },
		React.createElement("ellipse", { cx: 8, cy: 4, rx: 5, ry: 2, stroke: "currentColor", strokeWidth: 1.4 }),
		React.createElement("path", {
			d: "M3 4 V12 C3 13.1 5.2 14 8 14 C10.8 14 13 13.1 13 12 V4",
			stroke: "currentColor",
			strokeWidth: 1.4,
		}),
		React.createElement("path", {
			d: "M3 8 C3 9.1 5.2 10 8 10 C10.8 10 13 9.1 13 8",
			stroke: "currentColor",
			strokeWidth: 1.4,
		}),
	);
}

// ── 共享玻璃壳体双向弹簧形变 ────────────────────────────────────────────

interface MorphBox {
	left: number;
	top: number;
	width: number;
	height: number;
	radius: number;
}

const POP_EXPANDED_RADIUS = 16;
const POP_FALLBACK_WIDTH = 220;
const POP_FALLBACK_HEIGHT = 116;
const POP_GAP_PX = 8;
const POP_VIEWPORT_PAD = 8;
const SPRING_STIFFNESS = 380;
const SPRING_DAMPING = 30;
const SPRING_MAX_MS = 520;

function isMotionReduced(): boolean {
	if (document.documentElement?.classList?.contains("gui-motion-off")) return true;
	return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
}

function readAnchorBox(el: ElemLike | null): MorphBox {
	const rect = el?.getBoundingClientRect();
	const width = rect && rect.width > 0 ? rect.width : 120;
	const height = rect && rect.height > 0 ? rect.height : 24;
	return {
		left: rect ? rect.left : 0,
		top: rect ? rect.top : 0,
		width,
		height,
		radius: Math.min(height / 2, 12),
	};
}

function computeExpandedBox(anchor: MorphBox, contentWidth: number, contentHeight: number): MorphBox {
	const width = Math.max(contentWidth || POP_FALLBACK_WIDTH, 210);
	const height = Math.max(contentHeight || POP_FALLBACK_HEIGHT, 64);
	const rawLeft = anchor.left + anchor.width / 2 - width / 2;
	const vw = typeof window.innerWidth === "number" && window.innerWidth > 0 ? window.innerWidth : 0;
	const left =
		vw > width + POP_VIEWPORT_PAD * 2
			? Math.min(Math.max(rawLeft, POP_VIEWPORT_PAD), vw - width - POP_VIEWPORT_PAD)
			: rawLeft;
	const top = anchor.top - POP_GAP_PX - height;
	return { left, top, width, height, radius: POP_EXPANDED_RADIUS };
}

function lerp(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

function lerpBox(from: MorphBox, to: MorphBox, t: number): MorphBox {
	return {
		left: lerp(from.left, to.left, t),
		top: lerp(from.top, to.top, t),
		width: Math.max(24, lerp(from.width, to.width, t)),
		height: Math.max(24, lerp(from.height, to.height, t)),
		radius: Math.max(0, lerp(from.radius, to.radius, t)),
	};
}

function applyBoxStyle(el: ElemLike | null, box: MorphBox, pinSize: boolean): void {
	const style = el?.style;
	if (!style) return;
	style.left = `${box.left.toFixed(2)}px`;
	style.top = `${box.top.toFixed(2)}px`;
	style.borderRadius = `${box.radius.toFixed(2)}px`;
	style.transform = "";
	if (pinSize) {
		style.width = `${box.width.toFixed(2)}px`;
		style.height = `${box.height.toFixed(2)}px`;
	} else {
		style.width = "";
		style.height = "";
	}
}

/** Semi-implicit Euler spring from 0 -> 1, interruptible on cleanup. */
function startMorphSpring(onFrame: (progress: number) => void, onComplete: () => void): () => void {
	if (isMotionReduced() || typeof requestAnimationFrame !== "function") {
		onFrame(1);
		onComplete();
		return () => {};
	}
	let cancelled = false;
	let rafId = 0;
	let position = 0;
	let velocity = 0;
	let startTime: number | null = null;
	let lastTime: number | null = null;

	const step = (now: number): void => {
		if (cancelled) return;
		if (startTime === null) startTime = now;
		if (lastTime === null) lastTime = now;
		const dt = Math.min(Math.max((now - lastTime) / 1000, 0.001), 1 / 30);
		lastTime = now;
		const force = (1 - position) * SPRING_STIFFNESS;
		const damping = -velocity * SPRING_DAMPING;
		velocity += (force + damping) * dt;
		position += velocity * dt;

		const elapsed = now - startTime;
		if ((Math.abs(1 - position) < 0.002 && Math.abs(velocity) < 0.002) || elapsed >= SPRING_MAX_MS) {
			onFrame(1);
			onComplete();
			return;
		}
		onFrame(position);
		rafId = requestAnimationFrame(step);
	};

	rafId = requestAnimationFrame(step);
	return () => {
		cancelled = true;
		if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
	};
}

// ── 弹窗骨架 ────────────────────────────────────────────────────────────

/**
 * 门户到 body 的共享玻璃浮窗：展开时从原位胶囊几何弹簧生长至浮窗，
 * 收起时从当前实时几何反向弹簧缩回原位胶囊（支持中途打断）；
 * 外部点按按实例判断，点另一枚胶囊时自动互斥收起。
 */
function Popover(props: {
	open: boolean;
	onClose(): void;
	onExited(): void;
	anchorRef: { current: ElemLike | null };
	pillLabel: ReactNode;
	title: string;
	titleValue?: string;
	icon: ReactNode;
	children: ReactNode;
}): ReactNode {
	const { open, onClose, onExited, anchorRef, pillLabel, title, titleValue, icon, children } = props;
	const [morphState, setMorphState] = React.useState<"opening" | "open" | "closing">(open ? "opening" : "closing");
	const popRef = React.useRef<ElemLike | null>(null);
	const bodyRef = React.useRef<ElemLike | null>(null);
	const echoRef = React.useRef<ElemLike | null>(null);
	const currentBoxRef = React.useRef<MorphBox | null>(null);
	const onCloseRef = React.useRef<(() => void) | null>(null);
	const onExitedRef = React.useRef<(() => void) | null>(null);
	onCloseRef.current = onClose;
	onExitedRef.current = onExited;

	React.useLayoutEffect(() => {
		if (!open) return;
		const onKey = (ev?: unknown): void => {
			const key = (ev as { key?: string } | undefined)?.key;
			if (key === "Escape") onCloseRef.current?.();
		};
		const onPointer = (ev?: unknown): void => {
			const target = (ev as { target?: unknown } | undefined)?.target;
			const insideAnchor = anchorRef.current?.contains?.(target) === true;
			const insidePop = popRef.current?.contains?.(target) === true;
			if (!insideAnchor && !insidePop) onCloseRef.current?.();
		};
		document.addEventListener("keydown", onKey);
		document.addEventListener("pointerdown", onPointer);
		return () => {
			document.removeEventListener("keydown", onKey);
			document.removeEventListener("pointerdown", onPointer);
		};
	}, [open, anchorRef]);

	React.useLayoutEffect(() => {
		const popEl = popRef.current;
		const bodyEl = bodyRef.current;
		const echoEl = echoRef.current;
		if (!popEl) return;

		const anchorBox = readAnchorBox(anchorRef.current);

		if (open) {
			const bodyW = bodyEl?.offsetWidth ?? 0;
			const bodyH = bodyEl?.offsetHeight ?? 0;
			const targetBox = computeExpandedBox(anchorBox, bodyW, bodyH);
			const startBox = currentBoxRef.current ?? anchorBox;

			const paint = (t: number): void => {
				const box = lerpBox(startBox, targetBox, t);
				currentBoxRef.current = box;
				applyBoxStyle(popEl, box, t < 1);
				if (bodyEl?.style) {
					const bodyOpacity = t >= 1 ? 1 : Math.min(1, Math.max(0, (t - 0.14) / 0.68));
					bodyEl.style.opacity = bodyOpacity.toFixed(3);
				}
				if (echoEl?.style) {
					const echoOpacity = t >= 1 ? 0 : Math.min(1, Math.max(0, 1 - t * 3.2));
					echoEl.style.opacity = echoOpacity.toFixed(3);
				}
			};

			setMorphState("opening");
			paint(0);
			return startMorphSpring(paint, () => {
				currentBoxRef.current = targetBox;
				applyBoxStyle(popEl, targetBox, false);
				if (bodyEl?.style) bodyEl.style.opacity = "1";
				if (echoEl?.style) echoEl.style.opacity = "0";
				setMorphState("open");
			});
		}

		// Closing: morph smoothly back from current live geometry to the pill's real-time rect.
		const liveRect = popEl.getBoundingClientRect();
		const startBox: MorphBox = currentBoxRef.current ?? {
			left: liveRect.left,
			top: liveRect.top,
			width: liveRect.width > 0 ? liveRect.width : POP_FALLBACK_WIDTH,
			height: liveRect.height > 0 ? liveRect.height : POP_FALLBACK_HEIGHT,
			radius: POP_EXPANDED_RADIUS,
		};

		const paintClose = (t: number): void => {
			const box = lerpBox(startBox, anchorBox, t);
			currentBoxRef.current = box;
			applyBoxStyle(popEl, box, true);
			if (bodyEl?.style) {
				const bodyOpacity = Math.min(1, Math.max(0, 1 - t * 2.2));
				bodyEl.style.opacity = bodyOpacity.toFixed(3);
			}
			if (echoEl?.style) {
				const echoOpacity = Math.min(1, Math.max(0, (t - 0.45) / 0.45));
				echoEl.style.opacity = echoOpacity.toFixed(3);
			}
		};

		setMorphState("closing");
		paintClose(0);
		return startMorphSpring(paintClose, () => {
			currentBoxRef.current = null;
			onExitedRef.current?.();
		});
	}, [open, anchorRef]);

	const effectiveMorphState = !open ? "closing" : morphState === "closing" ? "opening" : morphState;
	const popClassName =
		effectiveMorphState === "closing"
			? "mpstats-pop mpstats-pop--closing"
			: effectiveMorphState === "opening"
				? "mpstats-pop mpstats-pop--morphing"
				: "mpstats-pop";
	return React.createPortal(
		React.createElement(
			"div",
			{
				ref: popRef,
				className: popClassName,
				"data-morph-state": effectiveMorphState,
				role: "dialog",
				"aria-label": title,
			},
			React.createElement(
				"div",
				{ className: "mpstats-pop-echo", ref: echoRef, "aria-hidden": true },
				icon,
				React.createElement("span", { className: "mpstats-pill-label" }, pillLabel),
			),
			React.createElement(
				"div",
				{ className: "mpstats-pop-motion", ref: bodyRef },
				React.createElement(
					"div",
					{ className: "mpstats-pop-title" },
					icon,
					React.createElement("span", null, title),
					titleValue !== undefined
						? React.createElement("span", { className: "mpstats-pop-val" }, titleValue)
						: null,
				),
				React.createElement("div", { className: "mpstats-pop-rule", "aria-hidden": true }),
				children,
			),
		),
		document.body,
	);
}

function PopRow({ label, value }: { label: string; value: string }): ReactNode {
	return React.createElement(
		"div",
		{ className: "mpstats-pop-row" },
		React.createElement("span", null, label),
		React.createElement("span", { className: "mpstats-pop-val" }, value),
	);
}

// ── 胶囊 ────────────────────────────────────────────────────────────────

interface PopoverConfig {
	title: string;
	titleValue?: string;
	rows: readonly ReactNode[];
}

interface PillShellProps {
	stat: StatId;
	icon: ReactNode;
	label: ReactNode;
	ariaLabel: string;
	open: boolean;
	onToggle(): void;
	/** false → 纯读数（span），true → 可点击（button + 弹窗）。 */
	clickable: boolean;
	anchorRef: { current: ElemLike | null };
	popover?: PopoverConfig | null;
}

/** One-shot morph class: applies `mpstats-pill--morph-in` strictly once when
 *  transitioning from empty -> populated, then clears it so subsequent poll ticks
 *  or re-renders never replay `mpstats-pill-morph`. */
function useOneShotPillMorph(stat: StatId): { morphing: boolean; clearMorph: () => void } {
	const [morphing, setMorphing] = React.useState<boolean>(() => consumePendingMorph(stat));
	React.useEffect(() => {
		if (!morphing) return;
		const timer = setTimeout(() => setMorphing(false), 280);
		return () => clearTimeout(timer);
	}, [morphing]);
	const clearMorph = (): void => {
		if (morphing) setMorphing(false);
	};
	return { morphing, clearMorph };
}

/** 一枚胶囊：可点击时是 button + 弹窗，否则只是静态读数。
 *  由本组件统一拥有 `portalMounted`，保证弹窗门户卸载与原位胶囊 ghost 清除
 *  落在同一次 React 提交内，消除收起着陆时的空帧闪烁。 */
function PillShell(props: PillShellProps): ReactNode {
	const { stat, icon, label, ariaLabel, open, onToggle, clickable, anchorRef, popover } = props;
	const { morphing, clearMorph } = useOneShotPillMorph(stat);
	const canPopover = clickable && popover != null;
	const [portalMounted, setPortalMounted] = React.useState(canPopover && open);

	if (canPopover && open && !portalMounted) {
		setPortalMounted(true);
	} else if (portalMounted && (!canPopover || (!open && isMotionReduced()))) {
		setPortalMounted(false);
	}

	const openRef = React.useRef<boolean>(open);
	openRef.current = open;
	const handlePortalExited = (): void => {
		if (!openRef.current) setPortalMounted(false);
	};

	const isPortalMounted = canPopover && (open || (portalMounted && !isMotionReduced()));
	const ghost = isPortalMounted;
	const morphCls = morphing ? " mpstats-pill--morph-in" : "";
	const ghostCls = ghost ? " mpstats-pill--ghost" : "";
	const inner = [icon, React.createElement("span", { className: "mpstats-pill-label", key: "l" }, label)];
	if (!clickable) {
		return React.createElement(
			"span",
			{
				className: `mpstats-pill${morphCls}`,
				"data-composer-stat": stat,
				"data-pill-morph": morphing ? "enter" : undefined,
				onAnimationEnd: clearMorph,
				key: stat,
			},
			...inner,
		);
	}
	return React.createElement(
		"span",
		{ className: "mpstats-anchor", ref: anchorRef, "data-composer-stat": stat, key: stat },
		React.createElement(
			"button",
			{
				type: "button",
				className: `${open ? "mpstats-pill mpstats-pill--open" : "mpstats-pill"}${morphCls}${ghostCls}`,
				"data-pill-morph": morphing ? "enter" : undefined,
				"data-pill-ghost": ghost ? "true" : undefined,
				"aria-haspopup": "dialog",
				"aria-expanded": open,
				"aria-label": ariaLabel,
				onAnimationEnd: clearMorph,
				onClick: onToggle,
			},
			...inner,
		),
		isPortalMounted && popover
			? React.createElement(
					Popover,
					{
						open,
						onClose: onToggle,
						onExited: handlePortalExited,
						anchorRef,
						pillLabel: label,
						title: popover.title,
						titleValue: popover.titleValue,
						icon,
					},
					...popover.rows,
				)
			: null,
	);
}

/** 活动胶囊：轮次/步数 + 解码速度；弹窗列耗时分解。 */
export function ActivityPill(props: {
	stats: WindowStatsView;
	compact: boolean;
	open: boolean;
	onToggle(): void;
	anchorRef: { current: ElemLike | null };
}): ReactNode {
	const { stats, compact, open, onToggle, anchorRef } = props;
	const speed = formatSpeed(stats);
	const icon = React.createElement(GaugeIcon);
	if (compact) {
		return speed === null
			? null
			: React.createElement(
					"span",
					{ className: "mpstats-pill", "data-composer-stat": "activity", key: "activity" },
					icon,
					React.createElement("span", { className: "mpstats-pill-label" }, speed),
				);
	}
	const counts = `${stats.turns} 轮 · ${stats.steps} 步`;
	const label = React.createElement(
		React.Fragment,
		null,
		counts,
		speed !== null
			? React.createElement("span", { className: "mpstats-pill-sep", "aria-hidden": true, key: "s" }, "·")
			: null,
		speed !== null ? React.createElement("span", { key: "v" }, speed) : null,
	);
	// A window without one timed figure has no dialog rows to show, so the
	// pill stays a plain reading instead of a button opening an empty dialog.
	const clickable = hasAnyTiming(stats);
	const rows: ReactNode[] = [];
	if (stats.llmMs > 0)
		rows.push(React.createElement(PopRow, { label: "模型耗时", value: formatDuration(stats.llmMs), key: "llm" }));
	if (stats.toolMs > 0)
		rows.push(React.createElement(PopRow, { label: "工具耗时", value: formatDuration(stats.toolMs), key: "tool" }));
	if (stats.ttftSteps > 0)
		rows.push(
			React.createElement(PopRow, {
				label: "平均首字",
				value: formatDuration(stats.ttftMs / stats.ttftSteps),
				key: "ttft",
			}),
		);
	if (speed !== null) rows.push(React.createElement(PopRow, { label: "速度", value: speed, key: "speed" }));
	return React.createElement(PillShell, {
		stat: "activity",
		icon,
		label,
		ariaLabel: speed === null ? counts : `${counts} · ${speed}`,
		open,
		onToggle,
		clickable,
		anchorRef,
		popover: clickable ? { title: counts, rows } : null,
	});
}

/** 用量胶囊：token 总量 + 缓存命中率；弹窗按账单桶拆分。 */
export function UsagePill(props: {
	usage: UsageView;
	compact: boolean;
	open: boolean;
	onToggle(): void;
	anchorRef: { current: ElemLike | null };
}): ReactNode {
	const { usage, compact, open, onToggle, anchorRef } = props;
	const icon = React.createElement(DatabaseIcon);
	const hit = usage.cacheHitRate;
	const hitText = hit !== null ? `缓存命中 ${formatHitRate(hit)}%` : null;
	if (compact) {
		return hitText === null
			? null
			: React.createElement(
					"span",
					{ className: "mpstats-pill", "data-composer-stat": "usage", key: "usage" },
					icon,
					React.createElement("span", { className: "mpstats-pill-label" }, hitText),
				);
	}
	const total = billedTotalTokens(usage);
	const totalText = `${formatTokens(total)} tokens`;
	const label = React.createElement(
		React.Fragment,
		null,
		totalText,
		hitText !== null
			? React.createElement("span", { className: "mpstats-pill-sep", "aria-hidden": true, key: "s" }, "·")
			: null,
		hitText !== null ? React.createElement("span", { key: "v" }, hitText) : null,
	);
	const rows: ReactNode[] = [];
	if (hit !== null)
		rows.push(React.createElement(PopRow, { label: "缓存命中率", value: `${formatHitRate(hit)}%`, key: "hit" }));
	if (usage.input > usage.cacheRead)
		rows.push(
			React.createElement(PopRow, {
				label: "未缓存输入",
				value: formatTokens(usage.input - usage.cacheRead),
				key: "uncached",
			}),
		);
	rows.push(React.createElement(PopRow, { label: "输入", value: formatTokens(usage.input), key: "input" }));
	rows.push(React.createElement(PopRow, { label: "缓存读", value: formatTokens(usage.cacheRead), key: "read" }));
	if (usage.cacheWrite !== 0)
		rows.push(React.createElement(PopRow, { label: "缓存写", value: formatTokens(usage.cacheWrite), key: "write" }));
	rows.push(React.createElement(PopRow, { label: "输出", value: formatTokens(usage.output), key: "output" }));
	if (usage.cost > 0)
		rows.push(React.createElement(PopRow, { label: "花费", value: formatSpend(usage.cost), key: "cost" }));
	return React.createElement(PillShell, {
		stat: "usage",
		icon,
		label,
		ariaLabel: hitText === null ? totalText : `${totalText} · ${hitText}`,
		open,
		onToggle,
		clickable: true,
		anchorRef,
		popover: {
			title: totalText,
			titleValue: String(total),
			rows,
		},
	});
}
