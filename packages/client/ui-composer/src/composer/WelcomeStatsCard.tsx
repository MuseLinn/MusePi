import type { RpcClient, SpringOptions } from "@musepi/client-core";
import { animateSpring, motionDisabled, Segmented, SlidingNumber, useLocale } from "@musepi/client-core";
import {
	billableTokensOf,
	type CachedUsageDashboard,
	type CachedUsageMap,
	cacheHitRateFromBuckets,
	formatCompactCount,
	formatTokenBookEquivalent,
	groupModelsByBaseFamily,
	readCachedUsageMap,
	readUsageMetricMode,
	readWelcomeStatsMode,
	setUsageMetricMode,
	setWelcomeStatsMode,
	totalTokensOf,
	USAGE_METRIC_MODE_CHANGED_EVENT,
	type UsageMetricMode,
	WELCOME_STATS_CHANGED_EVENT,
	type WelcomeStatsMode,
	welcomeStatsModeKey,
} from "@musepi/client-core/src/lib/usage-insights";
import { getUsageQuotaController, type UsageQuotaSnapshot } from "@musepi/client-core/src/lib/usage-quota-store";
import { usePointerLight } from "@musepi/client-core/src/lib/use-pointer-light";
import { morphBounce, Reveal } from "@musepi/client-ui-primitives";
import { Bot, ChevronDown, ChevronUp, Sparkles } from "lucide-react";
import {
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { QuotaSummaryGrid } from "./QuotaDisplay";

export type WelcomeStatsScene = "workbench" | "bot";

export interface WelcomeStatsBotInfo {
	id: string;
	name: string;
	color?: string;
}

interface LedgerOwnerWire {
	key: string;
	ownerKind?: string;
	input: number;
	cacheRead: number;
	cacheWrite: number;
	output: number;
	calls: number;
	total: number;
	buckets?: Array<{ start: number; calls: number; total: number }>;
}

interface BotUsageRow {
	id: string;
	name: string;
	color?: string;
	calls: number;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	tokens: number;
}

type StatsTab = "overview" | "breakdown" | "quotas";
type StatsRange = "7d" | "30d" | "12m";

const MODEL_COLORS = ["#4c8dff", "#34b97c", "#9b7bff", "#f5a742", "#e0688a", "#3ec6c8"];

function resolveDashboard(cache: CachedUsageMap, range: StatsRange): CachedUsageDashboard | null {
	if (cache[range]?.main) return cache[range]!.main;
	if (range === "12m" && cache["30d"]?.yearly) return cache["30d"]!.yearly!;
	if (range === "12m" && cache["7d"]?.yearly) return cache["7d"]!.yearly!;
	return cache["30d"]?.main ?? cache["7d"]?.main ?? cache["12m"]?.main ?? cache["24h"]?.main ?? null;
}

function buildMiniHeatmap(
	points: ReadonlyArray<{ timestamp: number; tokens: number }> | null | undefined,
): Array<{ key: string; tokens: number; level: number }> {
	const dayMap = new Map<string, number>();
	for (const pt of points ?? []) {
		const d = new Date(pt.timestamp);
		const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
		dayMap.set(k, (dayMap.get(k) ?? 0) + pt.tokens);
	}
	const today = new Date();
	today.setHours(0, 0, 0, 0);
	const cells: Array<{ key: string; tokens: number; level: number }> = [];
	let peak = 0;
	// 20 weeks x 7 days = 140 days, compact enough to sit gracefully on the empty state.
	for (let offset = 139; offset >= 0; offset -= 1) {
		const d = new Date(today);
		d.setDate(d.getDate() - offset);
		const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
		const tokens = dayMap.get(key) ?? 0;
		if (tokens > peak) peak = tokens;
		cells.push({ key, tokens, level: 0 });
	}
	if (peak > 0) {
		for (const cell of cells) {
			if (cell.tokens > 0) {
				cell.level = Math.max(1, Math.min(4, Math.ceil((cell.tokens / peak) * 4)));
			}
		}
	}
	return cells;
}

interface SurfaceBox {
	width: number;
	height: number;
	radius: number;
}

const SURFACE_EXPAND_SETTLE_S = 0.34;
const SURFACE_COLLAPSE_SETTLE_S = 0.28;

function measureSurfaceBox(node: HTMLElement): SurfaceBox {
	const rect = node.getBoundingClientRect();
	const computed = typeof getComputedStyle === "function" ? getComputedStyle(node) : null;
	const rawRadius = computed ? Number.parseFloat(computed.borderTopLeftRadius) : Number.NaN;
	const fallbackRadius = rect.height > 0 ? Math.min(18, rect.height / 2) : 14;
	const radius = Number.isFinite(rawRadius)
		? rect.height > 0
			? Math.min(rawRadius, rect.height / 2)
			: rawRadius
		: fallbackRadius;
	return { width: rect.width, height: rect.height, radius };
}

/**
 * Shared-surface bidirectional spring morph for the welcome stats pill <-> card.
 * Animates width, height, and effective border-radius simultaneously on ONE
 * liquid-glass container so collapsing contracts smoothly into the pill instead
 * of unmounting the card and shrinking an invisible wrapper.
 */
function useWelcomeStatsSurfaceMorph(ref: RefObject<HTMLDivElement | null>, morphKey: string): void {
	const prevKey = useRef(morphKey);
	const prevBox = useRef<SurfaceBox | null>(null);
	const liveBox = useRef<SurfaceBox | null>(null);
	const liveVelocity = useRef({ width: 0, height: 0 });
	const morphing = useRef(false);
	const dirty = useRef(false);

	const el = ref.current;
	if (el) {
		if (morphing.current && liveBox.current) {
			prevBox.current = liveBox.current;
		} else {
			prevBox.current = measureSurfaceBox(el);
		}
	}

	useLayoutEffect(() => {
		if (morphing.current) dirty.current = true;
	});

	useLayoutEffect(() => {
		const node = ref.current;
		if (!node || prevKey.current === morphKey) return;
		prevKey.current = morphKey;
		const from = prevBox.current;
		if (!from) return;

		const prevWillChange = node.style.willChange;
		node.style.transition = "none";
		node.style.width = "";
		node.style.height = "";
		node.style.borderRadius = "";
		node.style.overflow = "";
		void node.offsetHeight;
		const target = measureSurfaceBox(node);

		const dw = target.width - from.width;
		const dh = target.height - from.height;
		if (Math.abs(dw) < 1 && Math.abs(dh) < 1) {
			liveBox.current = null;
			liveVelocity.current = { width: 0, height: 0 };
			node.style.transition = "";
			return;
		}
		if (motionDisabled()) {
			liveBox.current = null;
			liveVelocity.current = { width: 0, height: 0 };
			node.style.transition = "";
			return;
		}

		const rawNormVel =
			Math.abs(dh) >= Math.abs(dw)
				? dh !== 0
					? liveVelocity.current.height / dh
					: 0
				: dw !== 0
					? liveVelocity.current.width / dw
					: 0;
		const initialVelocity = Number.isFinite(rawNormVel) ? Math.max(-6, Math.min(6, rawNormVel)) : 0;

		morphing.current = true;
		dirty.current = false;
		liveBox.current = from;
		node.dataset.morphing = "true";
		node.style.width = `${from.width}px`;
		node.style.height = `${from.height}px`;
		node.style.borderRadius = `${from.radius}px`;
		node.style.overflow = "hidden";
		node.style.willChange = "width, height, border-radius";
		void node.offsetHeight;

		let ro: ResizeObserver | undefined;
		if (typeof ResizeObserver !== "undefined") {
			ro = new ResizeObserver(() => {
				if (morphing.current) dirty.current = true;
			});
			for (const child of node.children) ro.observe(child);
		}

		let fromBox = { ...from };
		let targetBox = { ...target };
		const expanding = dh > 0 || (Math.abs(dh) < 1 && dw > 0);
		const settleS = expanding ? SURFACE_EXPAND_SETTLE_S : SURFACE_COLLAPSE_SETTLE_S;
		const travel = Math.max(Math.abs(dw), Math.abs(dh));
		const spring: SpringOptions = {
			from: 0,
			to: 1,
			velocity: initialVelocity,
			visualDuration: settleS,
			bounce: expanding ? morphBounce(travel) : 0,
			maxDuration: settleS * 3,
		};

		let settled = false;
		const settle = (interrupted = false): void => {
			if (settled) return;
			settled = true;
			stop?.();
			ro?.disconnect();
			morphing.current = false;
			dirty.current = false;
			if (!interrupted) {
				liveBox.current = null;
				liveVelocity.current = { width: 0, height: 0 };
			}
			delete node.dataset.morphing;
			node.style.width = "";
			node.style.height = "";
			node.style.borderRadius = "";
			node.style.transition = "";
			node.style.overflow = "";
			node.style.willChange = prevWillChange;
		};

		let stop: (() => void) | undefined;
		stop = animateSpring(
			spring,
			(progress: number, _elapsed: number, velocity: number) => {
				if (dirty.current && progress < 1) {
					dirty.current = false;
					const pinnedW = node.style.width;
					const pinnedH = node.style.height;
					const pinnedR = node.style.borderRadius;
					node.style.width = "";
					node.style.height = "";
					node.style.borderRadius = "";
					const natural = measureSurfaceBox(node);
					node.style.width = pinnedW;
					node.style.height = pinnedH;
					node.style.borderRadius = pinnedR;
					if (
						natural.height > 0 &&
						(Math.abs(natural.height - targetBox.height) > 1 || Math.abs(natural.width - targetBox.width) > 1)
					) {
						const denom = Math.max(0.05, 1 - progress);
						const curW = fromBox.width + (targetBox.width - fromBox.width) * progress;
						const curH = fromBox.height + (targetBox.height - fromBox.height) * progress;
						const curR = fromBox.radius + (targetBox.radius - fromBox.radius) * progress;
						targetBox = natural;
						fromBox = {
							width: (curW - targetBox.width * progress) / denom,
							height: (curH - targetBox.height * progress) / denom,
							radius: (curR - targetBox.radius * progress) / denom,
						};
					}
				}
				const nextW = Math.max(0, fromBox.width + (targetBox.width - fromBox.width) * progress);
				const nextH = Math.max(0, fromBox.height + (targetBox.height - fromBox.height) * progress);
				const rawR = Math.max(0, fromBox.radius + (targetBox.radius - fromBox.radius) * progress);
				const nextR = nextH > 0 ? Math.min(rawR, nextH / 2) : rawR;
				liveBox.current = { width: nextW, height: nextH, radius: nextR };
				liveVelocity.current = {
					width: (targetBox.width - fromBox.width) * velocity,
					height: (targetBox.height - fromBox.height) * velocity,
				};
				node.style.width = `${nextW}px`;
				node.style.height = `${nextH}px`;
				node.style.borderRadius = `${nextR}px`;
				const remW = Math.abs(targetBox.width - fromBox.width) * Math.abs(progress - 1);
				const remH = Math.abs(targetBox.height - fromBox.height) * Math.abs(progress - 1);
				const moving = Math.max(Math.abs(liveVelocity.current.width), Math.abs(liveVelocity.current.height));
				if (remW < 0.5 && remH < 0.5 && moving < 4) settle(false);
			},
			() => settle(false),
		);

		return () => settle(true);
	}, [morphKey, ref]);
}

/**
 * Restrained, collapsible empty-state statistics summary card.
 *
 * Reads the persisted `musepi-gui-usage-stats` cache immediately so first paint
 * has zero flicker, and refreshes `usage.reports` only when expanded (or when
 * switching to the Quotas tab). Defaults to a compact summary pill so the
 * welcome screen stays serene until the user chooses to expand it.
 */
export function WelcomeStatsCard({
	rpc,
	scene = "workbench",
	bots = [],
}: {
	rpc?: RpcClient | null;
	scene?: WelcomeStatsScene;
	bots?: readonly WelcomeStatsBotInfo[];
}): ReactNode {
	const locale = useLocale();
	const isZh = locale.toLowerCase().startsWith("zh");
	const isBotScene = scene === "bot";
	const [mode, setMode] = useState<WelcomeStatsMode>(readWelcomeStatsMode);
	const [metricMode, setMetricModeState] = useState<UsageMetricMode>(readUsageMetricMode);
	const [tab, setTab] = useState<StatsTab>("overview");
	const [range, setRange] = useState<StatsRange>("30d");
	const [cache, setCache] = useState<CachedUsageMap>(readCachedUsageMap);
	const [focusedKey, setFocusedKey] = useState<string | null>(null);
	const quotaController = rpc ? getUsageQuotaController(rpc) : null;
	const subscribeQuota = useCallback(
		(listener: () => void) => (quotaController ? quotaController.subscribe(listener) : () => {}),
		[quotaController],
	);
	const emptyQuotaSnap: UsageQuotaSnapshot = useMemo(
		() => ({
			data: null,
			routeQuotas: {},
			routeLoading: {},
			loading: false,
			refreshing: false,
			error: null,
			fromPersistence: false,
		}),
		[],
	);
	const getQuotaSnap = useCallback(
		() => (quotaController ? quotaController.getSnapshot() : emptyQuotaSnap),
		[quotaController, emptyQuotaSnap],
	);
	const quotaSnap = useSyncExternalStore(subscribeQuota, getQuotaSnap, getQuotaSnap);
	const [liveBotOwners, setLiveBotOwners] = useState<LedgerOwnerWire[] | null>(null);
	const bookSeedRef = useRef(0.37 + Math.random() * 0.55);
	const surfaceRef = useRef<HTMLDivElement | null>(null);
	usePointerLight(surfaceRef, {
		glowSize: mode === "expanded" ? 280 : 180,
		nearDistance: mode === "expanded" ? 180 : 140,
		restingOpacity: 0,
	});
	useWelcomeStatsSurfaceMorph(surfaceRef, `${mode}:${tab}`);
	useEffect(() => {
		const node = surfaceRef.current;
		if (!node || typeof IntersectionObserver === "undefined") return;
		const observer = new IntersectionObserver(entries => {
			const visible = entries.some(entry => entry.isIntersecting);
			if (visible) delete node.dataset.offscreen;
			else node.dataset.offscreen = "true";
		});
		observer.observe(node);
		return () => observer.disconnect();
	}, []);

	useEffect(() => {
		const syncMode = (): void => setMode(readWelcomeStatsMode());
		const syncMetric = (): void => setMetricModeState(readUsageMetricMode());
		const onStorage = (ev: StorageEvent): void => {
			if (ev.key === "musepi-gui-usage-stats") setCache(readCachedUsageMap());
			if (ev.key === welcomeStatsModeKey()) syncMode();
			if (ev.key === "musepi-gui-usage-metric-mode") syncMetric();
		};
		window.addEventListener(WELCOME_STATS_CHANGED_EVENT, syncMode);
		window.addEventListener(USAGE_METRIC_MODE_CHANGED_EVENT, syncMetric);
		window.addEventListener("storage", onStorage);
		return () => {
			window.removeEventListener(WELCOME_STATS_CHANGED_EVENT, syncMode);
			window.removeEventListener(USAGE_METRIC_MODE_CHANGED_EVENT, syncMetric);
			window.removeEventListener("storage", onStorage);
		};
	}, []);

	const refreshQuotas = useCallback(
		(refresh = false): void => {
			if (!quotaController) return;
			void quotaController.load({ refresh });
		},
		[quotaController],
	);

	useEffect(() => {
		if (mode === "expanded" && tab === "quotas" && quotaController) {
			void quotaController.load();
		}
	}, [mode, tab, quotaController]);

	// Bot scene reads live per-bot ledger stats so the Bot landing stays fresh
	// even before the user visits Settings → Usage. Falls back to cache on error.
	useEffect(() => {
		if (!isBotScene || !rpc || mode === "hidden") return;
		let alive = true;
		void rpc
			.request<{ owners?: LedgerOwnerWire[] } | null>("usage.byOwner", { range })
			.then(res => {
				if (!alive) return;
				const owners = (res?.owners ?? []).filter(o => o.ownerKind === "bot");
				setLiveBotOwners(owners);
			})
			.catch(() => {
				if (alive) setLiveBotOwners(null);
			});
		return () => {
			alive = false;
		};
	}, [isBotScene, rpc, range, mode]);

	const dashboard = useMemo(() => resolveDashboard(cache, range), [cache, range]);
	const yearlyDashboard = useMemo(
		() => cache[range]?.yearly ?? cache["30d"]?.yearly ?? cache["12m"]?.main ?? dashboard,
		[cache, range, dashboard],
	);

	const botMetaMap = useMemo(() => new Map(bots.map(b => [b.id, b] as const)), [bots]);
	const botRows = useMemo((): BotUsageRow[] => {
		const list: BotUsageRow[] =
			liveBotOwners !== null
				? liveBotOwners.map(o => {
						const meta = botMetaMap.get(o.key);
						const b = {
							input: o.input,
							output: o.output,
							cacheRead: o.cacheRead,
							cacheWrite: o.cacheWrite,
						};
						return {
							id: o.key,
							name: meta?.name ?? `${isZh ? "已删除 Bot" : "Deleted bot"} · ${o.key.slice(0, 6)}`,
							color: meta?.color,
							calls: o.calls,
							input: o.input,
							output: o.output,
							cacheRead: o.cacheRead,
							cacheWrite: o.cacheWrite,
							tokens: metricMode === "billable" ? billableTokensOf(b) : totalTokensOf(b),
						};
					})
				: (dashboard?.byBot ?? []).map(row => {
						const meta = botMetaMap.get(row.botId);
						const b = {
							input: row.totalInputTokens,
							output: row.totalOutputTokens,
							cacheRead: row.totalCacheReadTokens,
							cacheWrite: row.totalCacheWriteTokens,
						};
						return {
							id: row.botId,
							name: meta?.name ?? row.name,
							color: meta?.color,
							calls: row.totalRequests,
							input: row.totalInputTokens,
							output: row.totalOutputTokens,
							cacheRead: row.totalCacheReadTokens,
							cacheWrite: row.totalCacheWriteTokens,
							tokens: metricMode === "billable" ? billableTokensOf(b) : totalTokensOf(b),
						};
					});
		return list.sort((a, b) => b.tokens - a.tokens);
	}, [liveBotOwners, dashboard, botMetaMap, metricMode, isZh]);

	const botHeatPoints = useMemo(() => {
		if (liveBotOwners !== null) {
			return liveBotOwners.flatMap(o =>
				(o.buckets ?? []).map(b => ({ timestamp: b.start, tokens: b.total, requests: b.calls })),
			);
		}
		return (dashboard?.botSeries ?? []).map(p => ({
			timestamp: p.timestamp,
			tokens: p.tokens,
			requests: p.requests,
		}));
	}, [liveBotOwners, dashboard]);

	const botTotals = useMemo(() => {
		const acc = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 };
		for (const row of botRows) {
			acc.input += row.input;
			acc.output += row.output;
			acc.cacheRead += row.cacheRead;
			acc.cacheWrite += row.cacheWrite;
			acc.calls += row.calls;
		}
		const tokens = metricMode === "billable" ? billableTokensOf(acc) : totalTokensOf(acc);
		const cacheHitRate = cacheHitRateFromBuckets(acc);
		const activeDaySet = new Set<string>();
		for (const pt of botHeatPoints) {
			if (pt.requests > 0 || pt.tokens > 0) {
				const d = new Date(pt.timestamp);
				activeDaySet.add(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`);
			}
		}
		return {
			...acc,
			tokens,
			cacheHitRate,
			activeDays: activeDaySet.size,
			activeBots: botRows.filter(r => r.calls > 0 || r.tokens > 0).length,
			topBot: botRows[0] ?? null,
		};
	}, [botRows, botHeatPoints, metricMode]);

	const overall = dashboard?.overall;
	const buckets = overall
		? {
				input: overall.totalInputTokens,
				output: overall.totalOutputTokens,
				cacheRead: overall.totalCacheReadTokens,
				cacheWrite: overall.totalCacheWriteTokens,
			}
		: null;
	const displayTokens = isBotScene
		? botTotals.tokens
		: buckets
			? metricMode === "billable"
				? billableTokensOf(buckets)
				: totalTokensOf(buckets)
			: 0;
	const cacheHit = isBotScene ? botTotals.cacheHitRate : cacheHitRateFromBuckets(buckets);
	const activeDays = isBotScene
		? botTotals.activeDays
		: (dashboard?.timeSeries ?? []).filter(p => p.requests > 0).length;
	const [cacheScope, setCacheScope] = useState<"avg" | "top">("avg");
	const topModel = useMemo(() => {
		const list = [...(dashboard?.byModel ?? [])].sort((a, b) => b.totalRequests - a.totalRequests);
		return list[0] ?? null;
	}, [dashboard]);
	const topModelCacheHit = useMemo(() => {
		if (!topModel) return null;
		return cacheHitRateFromBuckets({
			input: topModel.totalInputTokens,
			output: topModel.totalOutputTokens,
			cacheRead: topModel.totalCacheReadTokens,
			cacheWrite: topModel.totalCacheWriteTokens,
		});
	}, [topModel]);
	const shownCacheHit = cacheScope === "top" && topModelCacheHit !== null ? topModelCacheHit : cacheHit;

	const bookEq = useMemo(
		() =>
			formatTokenBookEquivalent(displayTokens, locale, {
				seed: bookSeedRef.current,
				billable: metricMode === "billable",
			}),
		[displayTokens, locale, metricMode],
	);

	const heatCells = useMemo(
		() => buildMiniHeatmap(isBotScene && botHeatPoints.length > 0 ? botHeatPoints : yearlyDashboard?.timeSeries),
		[isBotScene, botHeatPoints, yearlyDashboard],
	);
	const [expandedFamily, setExpandedFamily] = useState<string | null>(null);
	const modelFamilies = useMemo(() => {
		const list = (dashboard?.byModel ?? []).map(m => {
			const b = {
				input: m.totalInputTokens,
				output: m.totalOutputTokens,
				cacheRead: m.totalCacheReadTokens,
				cacheWrite: m.totalCacheWriteTokens,
			};
			return {
				id: `${m.provider}/${m.model}`,
				label: m.model,
				calls: m.totalRequests,
				tokens: metricMode === "billable" ? billableTokensOf(b) : totalTokensOf(b),
				color: undefined as string | undefined,
			};
		});
		return groupModelsByBaseFamily(list).slice(0, 6);
	}, [dashboard, metricMode]);

	const breakdownRows = useMemo(
		() =>
			isBotScene
				? botRows.slice(0, 6).map(r => ({
						id: r.id,
						label: r.name,
						calls: r.calls,
						tokens: r.tokens,
						color: r.color,
						variants: undefined as ReturnType<typeof groupModelsByBaseFamily>[number]["variants"] | undefined,
					}))
				: modelFamilies.map(g => ({
						id: g.variants.length === 1 ? g.variants[0]!.id : g.key,
						label: g.label,
						calls: g.calls,
						tokens: g.tokens,
						color: g.color,
						variants: g.variants.length > 1 ? g.variants : undefined,
					})),
		[isBotScene, botRows, modelFamilies],
	);

	if (mode === "hidden") return null;

	const breakdownPeak = Math.max(1, ...breakdownRows.map(r => r.tokens));
	const totalBreakdownTokens = breakdownRows.reduce((s, r) => s + r.tokens, 0);
	const hasOverviewData = isBotScene ? botRows.length > 0 : Boolean(dashboard && overall);

	const toggleExpanded = (): void => {
		const next: WelcomeStatsMode = mode === "expanded" ? "compact" : "expanded";
		setMode(next);
		setWelcomeStatsMode(next);
	};

	const changeMetricMode = (next: UsageMetricMode): void => {
		setMetricModeState(next);
		setUsageMetricMode(next);
	};

	const content =
		mode === "compact" ? (
			!hasOverviewData ? (
				<button type="button" className="gui-welcome-stats-pill" onClick={toggleExpanded} aria-expanded={false}>
					{isBotScene ? <Bot size={12} aria-hidden="true" /> : <Sparkles size={12} aria-hidden="true" />}
					<span>
						{isBotScene
							? bots.length > 0
								? isZh
									? `${bots.length} 个 Bot 就绪 · 查看用量统计`
									: `${bots.length} bots ready · View usage`
								: isZh
									? "查看 Bot 用量统计"
									: "View bot usage"
							: isZh
								? "查看本地用量统计"
								: "View usage stats"}
					</span>
					<ChevronDown size={13} className="gui-welcome-stats-pill__chev" aria-hidden="true" />
				</button>
			) : isBotScene ? (
				<button type="button" className="gui-welcome-stats-pill" onClick={toggleExpanded} aria-expanded={false}>
					<Bot size={12} className="gui-welcome-stats-pill__muted" aria-hidden="true" />
					<span className="gui-welcome-stats-pill__item">
						<span className="tabular-nums font-semibold">
							<SlidingNumber value={displayTokens} format={formatCompactCount} />
						</span>
						<span className="gui-welcome-stats-pill__muted">
							{metricMode === "billable" ? (isZh ? "计费" : "billable") : "tok"}
						</span>
					</span>
					<span className="gui-welcome-stats-pill__sep" aria-hidden="true">
						·
					</span>
					<span className="gui-welcome-stats-pill__item">
						<span className="tabular-nums font-semibold">
							<SlidingNumber value={botTotals.activeBots} />
						</span>
						<span className="gui-welcome-stats-pill__muted">{isZh ? "个活跃 Bot" : "active bots"}</span>
					</span>
					{botTotals.topBot ? (
						<>
							<span className="gui-welcome-stats-pill__sep gui-welcome-stats-pill__book" aria-hidden="true">
								·
							</span>
							<span className="gui-welcome-stats-pill__bot-name gui-welcome-stats-pill__muted">
								{isZh ? "主力" : "Top"} {botTotals.topBot.name}
							</span>
						</>
					) : null}
					<ChevronDown size={13} className="gui-welcome-stats-pill__chev" aria-hidden="true" />
				</button>
			) : (
				<button type="button" className="gui-welcome-stats-pill" onClick={toggleExpanded} aria-expanded={false}>
					<span className="gui-welcome-stats-pill__item">
						<span className="tabular-nums font-semibold">
							<SlidingNumber value={displayTokens} format={formatCompactCount} />
						</span>
						<span className="gui-welcome-stats-pill__muted">
							{metricMode === "billable" ? (isZh ? "计费 Token" : "billable") : "tok"}
						</span>
					</span>
					{cacheHit !== null ? (
						<span className="gui-welcome-stats-pill__sep" aria-hidden="true">
							·
						</span>
					) : null}
					{cacheHit !== null ? (
						<span className="gui-welcome-stats-pill__item">
							<span className="gui-welcome-stats-pill__muted">{isZh ? "缓存" : "Cache"}</span>
							<span className="tabular-nums font-semibold">
								<SlidingNumber value={cacheHit * 100} decimals={1} />%
							</span>
						</span>
					) : null}
					{bookEq ? (
						<>
							<span className="gui-welcome-stats-pill__sep gui-welcome-stats-pill__book" aria-hidden="true">
								·
							</span>
							<span className="gui-welcome-stats-pill__book gui-welcome-stats-pill__muted">
								≈ {bookEq.copies.toLocaleString("en-US")}× {isZh ? bookEq.book.zh : bookEq.book.en}
							</span>
						</>
					) : null}
					<ChevronDown size={13} className="gui-welcome-stats-pill__chev" aria-hidden="true" />
				</button>
			)
		) : (
			<section
				className="gui-welcome-stats"
				data-scene={scene}
				aria-label={
					isBotScene
						? isZh
							? "Bot 用量统计概览"
							: "Bot usage overview"
						: isZh
							? "使用统计概览"
							: "Usage overview"
				}
			>
				<header className="gui-welcome-stats__head">
					<div className="gui-welcome-stats__head-left">
						<Segmented<StatsTab>
							className="gui-seg--compact"
							ariaLabel={isZh ? "统计视图" : "Stats tab"}
							value={tab}
							options={[
								{ value: "overview", label: isZh ? "概览" : "Overview" },
								{
									value: "breakdown",
									label: isBotScene ? "Bot" : isZh ? "模型" : "Models",
								},
								{ value: "quotas", label: isZh ? "配额" : "Quotas" },
							]}
							onChange={next => {
								setTab(next);
								setFocusedKey(null);
							}}
						/>
					</div>
					<div className="gui-welcome-stats__head-right">
						{tab !== "quotas" ? (
							<>
								<Segmented<UsageMetricMode>
									className="gui-seg--compact gui-welcome-stats__eng-only"
									ariaLabel={isZh ? "统计口径" : "Token scope"}
									value={metricMode}
									options={[
										{ value: "all", label: isZh ? "总计" : "Total" },
										{ value: "billable", label: isZh ? "计费" : "Billable" },
									]}
									onChange={changeMetricMode}
								/>
								<Segmented<StatsRange>
									className="gui-seg--compact"
									ariaLabel={isZh ? "时间范围" : "Date range"}
									value={range}
									options={[
										{ value: "7d", label: isZh ? "7 天" : "7d" },
										{ value: "30d", label: isZh ? "30 天" : "30d" },
										{ value: "12m", label: isZh ? "全部" : "All" },
									]}
									onChange={setRange}
								/>
							</>
						) : null}
						<button
							type="button"
							className="gui-welcome-stats__collapse"
							onClick={toggleExpanded}
							aria-label={isZh ? "收起统计卡片" : "Collapse stats card"}
							title={isZh ? "收起" : "Collapse"}
						>
							<ChevronUp size={14} aria-hidden="true" />
						</button>
					</div>
				</header>

				{tab === "overview" ? (
					<div key="overview" className="gui-welcome-stats__body">
						{!hasOverviewData ? (
							<p className="gui-welcome-stats__empty">
								{isBotScene
									? isZh
										? "暂无 Bot 用量记录，选择上方 Bot 开始对话后将在此统计。"
										: "No bot usage recorded yet. Start a chat with a bot above to track usage."
									: isZh
										? "暂无本地缓存数据，打开设置 → 使用统计同步后将在此显示。"
										: "No cached stats yet. Open Settings → Usage to sync."}
							</p>
						) : (
							<>
								{isBotScene ? (
									<div className="gui-welcome-stats__kpis">
										<div className="gui-welcome-stats__kpi">
											<span className="gui-welcome-stats__kpi-lbl">
												{metricMode === "billable"
													? isZh
														? "Bot 计费"
														: "Bot billable"
													: isZh
														? "Bot 消耗"
														: "Bot tokens"}
											</span>
											<span className="gui-welcome-stats__kpi-val tabular-nums">
												<SlidingNumber value={displayTokens} format={formatCompactCount} />
											</span>
										</div>
										<div className="gui-welcome-stats__kpi">
											<span className="gui-welcome-stats__kpi-lbl">{isZh ? "Bot 调用" : "Bot calls"}</span>
											<span className="gui-welcome-stats__kpi-val tabular-nums">
												<SlidingNumber value={botTotals.calls} format={n => n.toLocaleString("en-US")} />
											</span>
										</div>
										<div className="gui-welcome-stats__kpi">
											<span className="gui-welcome-stats__kpi-lbl">{isZh ? "活跃 Bot" : "Active bots"}</span>
											<span className="gui-welcome-stats__kpi-val tabular-nums">
												<SlidingNumber value={botTotals.activeBots} />
												{bots.length > 0 ? ` / ${bots.length}` : null}
											</span>
										</div>
										<div className="gui-welcome-stats__kpi">
											<span className="gui-welcome-stats__kpi-lbl">{isZh ? "主力 Bot" : "Top bot"}</span>
											<span
												className="gui-welcome-stats__kpi-val gui-welcome-stats__kpi-model"
												title={botTotals.topBot?.name}
											>
												{botTotals.topBot?.name ?? "—"}
											</span>
										</div>
										<div className="gui-welcome-stats__kpi">
											<span className="gui-welcome-stats__kpi-lbl">{isZh ? "活跃天数" : "Active days"}</span>
											<span className="gui-welcome-stats__kpi-val tabular-nums">
												<SlidingNumber value={activeDays} />
											</span>
										</div>
										<div className="gui-welcome-stats__kpi gui-welcome-stats__eng-only">
											<span className="gui-welcome-stats__kpi-lbl">{isZh ? "缓存命中率" : "Cache hit"}</span>
											<span className="gui-welcome-stats__kpi-val tabular-nums">
												{cacheHit === null ? (
													"—"
												) : (
													<>
														<SlidingNumber value={cacheHit * 100} decimals={1} />%
													</>
												)}
											</span>
										</div>
									</div>
								) : (
									<div className="gui-welcome-stats__kpis">
										<div className="gui-welcome-stats__kpi">
											<span className="gui-welcome-stats__kpi-lbl">{isZh ? "会话数" : "Sessions"}</span>
											<span className="gui-welcome-stats__kpi-val tabular-nums">
												<SlidingNumber value={dashboard?.sessionCount ?? 0} />
											</span>
										</div>
										<div className="gui-welcome-stats__kpi">
											<span className="gui-welcome-stats__kpi-lbl">{isZh ? "请求数" : "Requests"}</span>
											<span className="gui-welcome-stats__kpi-val tabular-nums">
												<SlidingNumber
													value={overall?.totalRequests ?? 0}
													format={n => n.toLocaleString("en-US")}
												/>
											</span>
										</div>
										<div className="gui-welcome-stats__kpi">
											<span className="gui-welcome-stats__kpi-lbl">
												{metricMode === "billable"
													? isZh
														? "计费 Token"
														: "Billable"
													: isZh
														? "Token 总量"
														: "Tokens"}
											</span>
											<span className="gui-welcome-stats__kpi-val tabular-nums">
												<SlidingNumber value={displayTokens} format={formatCompactCount} />
											</span>
										</div>
										<div className="gui-welcome-stats__kpi">
											<span className="gui-welcome-stats__kpi-lbl">{isZh ? "活跃天数" : "Active days"}</span>
											<span className="gui-welcome-stats__kpi-val tabular-nums">
												<SlidingNumber value={activeDays} />
											</span>
										</div>
										<button
											type="button"
											className="gui-welcome-stats__kpi gui-welcome-stats__kpi-button gui-welcome-stats__eng-only"
											aria-pressed={cacheScope === "top" && topModelCacheHit !== null}
											data-interactive={topModelCacheHit !== null ? "true" : undefined}
											title={
												isZh
													? "点击切换全局平均 / 主力模型缓存命中率"
													: "Click to toggle average / top-model cache hit rate"
											}
											onClick={() => {
												if (topModelCacheHit !== null) setCacheScope(s => (s === "avg" ? "top" : "avg"));
											}}
										>
											<span className="gui-welcome-stats__kpi-lbl">
												{isZh
													? cacheScope === "top" && topModelCacheHit !== null
														? "缓存命中 · 主力"
														: "缓存命中率 · 均值"
													: cacheScope === "top" && topModelCacheHit !== null
														? "Cache hit · Top"
														: "Cache hit · Avg"}
											</span>
											<span className="gui-welcome-stats__kpi-val tabular-nums">
												{shownCacheHit === null ? (
													"—"
												) : (
													<>
														<SlidingNumber value={shownCacheHit * 100} decimals={1} />%
													</>
												)}
											</span>
										</button>
										<div className="gui-welcome-stats__kpi">
											<span className="gui-welcome-stats__kpi-lbl">{isZh ? "最常用模型" : "Top model"}</span>
											<span
												className="gui-welcome-stats__kpi-val gui-welcome-stats__kpi-model"
												title={topModel?.model}
											>
												{topModel?.model ?? "—"}
											</span>
										</div>
									</div>
								)}
								<div className="gui-welcome-stats__heat" aria-hidden="true">
									{heatCells.map(cell => (
										<span
											key={cell.key}
											className="gui-welcome-stats__cell"
											data-level={cell.level}
											title={`${cell.key} · ${formatCompactCount(cell.tokens)} tok`}
										/>
									))}
								</div>
								{bookEq ? <p className="gui-welcome-stats__book">{bookEq.text}</p> : null}
								<footer className="gui-welcome-stats__foot">
									<span>
										{isBotScene && liveBotOwners !== null
											? isZh
												? "Bot 实时账本统计（不含云端）"
												: "Live bot usage ledger (excludes cloud)"
											: isZh
												? "读取自本机统计缓存（不含云端）"
												: "From local usage cache (excludes cloud)"}
									</span>
									<button
										type="button"
										className="gui-welcome-stats__link"
										onClick={() =>
											window.dispatchEvent(
												new CustomEvent("musepi-gui-open-settings-section", { detail: "usage" }),
											)
										}
									>
										{isZh ? "完整统计" : "Full stats"}
									</button>
								</footer>
							</>
						)}
					</div>
				) : tab === "breakdown" ? (
					<div key="breakdown" className="gui-welcome-stats__body">
						{breakdownRows.length === 0 ? (
							<p className="gui-welcome-stats__empty">
								{isBotScene
									? isZh
										? "暂无 Bot 用量记录。"
										: "No bot usage recorded yet."
									: isZh
										? "暂无模型用量记录。"
										: "No model usage recorded yet."}
							</p>
						) : (
							<>
								{focusedKey ? (
									<div className="gui-welcome-stats__focus-bar">
										<span>
											{isBotScene ? (isZh ? "聚焦 Bot" : "Focused bot") : isZh ? "聚焦模型" : "Focused"}:{" "}
											{breakdownRows.find(r => r.id === focusedKey)?.label ?? focusedKey}
										</span>
										<button
											type="button"
											className="gui-welcome-stats__link"
											onClick={() => setFocusedKey(null)}
										>
											{isZh ? "恢复全览" : "Reset"}
										</button>
									</div>
								) : null}
								<div className="gui-welcome-stats__models">
									{breakdownRows.map((row, idx) => {
										const hasVariants = Boolean(row.variants && row.variants.length > 1);
										const isExpanded = hasVariants && expandedFamily === row.id;
										const active = focusedKey === row.id;
										const dimmed = focusedKey !== null && !active;
										const share =
											totalBreakdownTokens > 0
												? Math.round((row.tokens / totalBreakdownTokens) * 1000) / 10
												: 0;
										const color = row.color ?? MODEL_COLORS[idx % MODEL_COLORS.length];
										return (
											<div key={row.id} className="gui-welcome-stats__model-group">
												<button
													type="button"
													className="gui-welcome-stats__model-row"
													data-focused={active ? "1" : undefined}
													data-dimmed={dimmed ? "1" : undefined}
													aria-expanded={hasVariants ? isExpanded : undefined}
													onClick={() => {
														if (hasVariants) {
															setExpandedFamily(prev => (prev === row.id ? null : row.id));
														} else {
															setFocusedKey(prev => (prev === row.id ? null : row.id));
														}
													}}
												>
													<span className="gui-welcome-stats__swatch" style={{ background: color }} />
													<span className="gui-welcome-stats__model-name" title={row.label}>
														{row.label}
														{hasVariants ? (
															<span className="gui-welcome-stats__tier-count tabular-nums">
																{isExpanded ? " ▾" : " ▸"}
																{row.variants!.length}
															</span>
														) : null}
													</span>
													<span className="gui-welcome-stats__model-bar">
														<span
															style={{
																transform: `scaleX(${Math.max(0.04, row.tokens / breakdownPeak)})`,
																background: color,
															}}
														/>
													</span>
													<span className="gui-welcome-stats__model-val tabular-nums">
														{formatCompactCount(row.tokens)} · {share}%
													</span>
												</button>
												{hasVariants ? (
													<Reveal open={isExpanded}>
														<div className="gui-welcome-stats__tiers">
															{row.variants!.map((variant, vIdx) => {
																const vShare =
																	row.tokens > 0
																		? Math.round((variant.tokens / row.tokens) * 1000) / 10
																		: 0;
																const mixPct = Math.max(45, 100 - vIdx * 18);
																const tierColor = `color-mix(in oklab, ${color} ${mixPct}%, var(--color-text) ${100 - mixPct}%)`;
																return (
																	<div
																		key={variant.id}
																		className="gui-welcome-stats__tier-row"
																		title={variant.label}
																	>
																		<span className="gui-welcome-stats__tier-label">
																			{variant.variantLabel}
																		</span>
																		<span className="gui-welcome-stats__model-bar">
																			<span
																				style={{
																					transform: `scaleX(${Math.max(0.04, variant.tokens / Math.max(1, row.tokens))})`,
																					background: tierColor,
																				}}
																			/>
																		</span>
																		<span className="gui-welcome-stats__model-val tabular-nums">
																			{formatCompactCount(variant.tokens)} · {vShare}%
																		</span>
																	</div>
																);
															})}
														</div>
													</Reveal>
												) : null}
											</div>
										);
									})}
								</div>
							</>
						)}
					</div>
				) : (
					<div key="quotas" className="gui-welcome-stats__body">
						<QuotaSummaryGrid
							data={quotaSnap.data}
							loading={quotaSnap.loading}
							refreshing={quotaSnap.refreshing}
							compact
							showHeader={false}
							showDisplayToggle={false}
							onRefresh={quotaController ? () => refreshQuotas(true) : undefined}
						/>
					</div>
				)}
			</section>
		);

	return (
		<div className="gui-welcome-stats-morph">
			<div
				ref={surfaceRef}
				className={`gui-welcome-stats-surface gui-liquid-glass gui-edge-glow${
					mode === "expanded" ? " gui-welcome-stats-surface--expanded" : " gui-welcome-stats-surface--compact"
				}`}
				data-mode={mode}
				data-scene={scene}
			>
				{content}
			</div>
		</div>
	);
}
