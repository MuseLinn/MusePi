import type { RpcClient } from "@musepi/client-core";
import { Segmented, useLocale } from "@musepi/client-core";
import {
	billableTokensOf,
	type CachedUsageDashboard,
	type CachedUsageMap,
	cacheHitRateFromBuckets,
	forecastQuotaLimit,
	formatCompactCount,
	formatShortEta,
	formatTokenBookEquivalent,
	inferQuotaWindowMs,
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
} from "@musepi/client-core/src/lib/usage-insights";
import { usePointerLight } from "@musepi/client-core/src/lib/use-pointer-light";
import { ChevronDown, ChevronUp, Sparkles } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { UsageLimitView, UsageReportsData, UsageReportView } from "./usage-panel";

type StatsTab = "overview" | "models" | "quotas";
type StatsRange = "7d" | "30d" | "12m";

const MODEL_COLORS = ["#4c8dff", "#34b97c", "#9b7bff", "#f5a742", "#e0688a", "#3ec6c8"];

function usedFractionOf(limit: UsageLimitView): number | null {
	const amount = limit.amount;
	if (amount.usedFraction !== undefined) return amount.usedFraction;
	if (amount.used !== undefined && amount.limit !== undefined && amount.limit > 0) return amount.used / amount.limit;
	if (amount.unit === "percent" && amount.used !== undefined) return amount.used / 100;
	if (amount.remainingFraction !== undefined) return Math.max(0, 1 - amount.remainingFraction);
	return null;
}

function resolveDashboard(cache: CachedUsageMap, range: StatsRange): CachedUsageDashboard | null {
	if (cache[range]?.main) return cache[range]!.main;
	if (range === "12m" && cache["30d"]?.yearly) return cache["30d"]!.yearly!;
	if (range === "12m" && cache["7d"]?.yearly) return cache["7d"]!.yearly!;
	return cache["30d"]?.main ?? cache["7d"]?.main ?? cache["12m"]?.main ?? cache["24h"]?.main ?? null;
}

function buildMiniHeatmap(
	dashboard: CachedUsageDashboard | null,
): Array<{ key: string; tokens: number; level: number }> {
	const dayMap = new Map<string, number>();
	for (const pt of dashboard?.timeSeries ?? []) {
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

function paceLabel(status: "idle" | "ok" | "tight" | "exhaust", isZh: boolean): string {
	if (status === "exhaust") return isZh ? "预计耗尽" : "Depleting";
	if (status === "tight") return isZh ? "配速偏紧" : "Burning fast";
	if (status === "ok") return isZh ? "充裕" : "On track";
	return isZh ? "待命" : "Standby";
}

/**
 * Restrained, collapsible empty-state statistics summary card.
 *
 * Reads the persisted `musepi-gui-usage-stats` cache immediately so first paint
 * has zero flicker, and refreshes `usage.reports` only when expanded (or when
 * switching to the Quotas tab). Defaults to a compact summary pill so the
 * welcome screen stays serene until the user chooses to expand it.
 */
export function WelcomeStatsCard({ rpc }: { rpc?: RpcClient | null }): ReactNode {
	const locale = useLocale();
	const isZh = locale.toLowerCase().startsWith("zh");
	const [mode, setMode] = useState<WelcomeStatsMode>(readWelcomeStatsMode);
	const [metricMode, setMetricModeState] = useState<UsageMetricMode>(readUsageMetricMode);
	const [tab, setTab] = useState<StatsTab>("overview");
	const [range, setRange] = useState<StatsRange>("30d");
	const [cache, setCache] = useState<CachedUsageMap>(readCachedUsageMap);
	const [focusedModel, setFocusedModel] = useState<string | null>(null);
	const [quotaReports, setQuotaReports] = useState<UsageReportView[]>([]);
	const [quotaLoading, setQuotaLoading] = useState(false);
	const bookSeedRef = useRef(0.37 + Math.random() * 0.55);
	const surfaceRef = useRef<HTMLElement | null>(null);
	const pillRef = useRef<HTMLButtonElement | null>(null);
	usePointerLight(surfaceRef, { glowSize: 280, nearDistance: 180, restingOpacity: 0 });
	usePointerLight(pillRef, { glowSize: 180, nearDistance: 140, restingOpacity: 0 });

	useEffect(() => {
		const syncMode = (): void => setMode(readWelcomeStatsMode());
		const syncMetric = (): void => setMetricModeState(readUsageMetricMode());
		const onStorage = (ev: StorageEvent): void => {
			if (ev.key === "musepi-gui-usage-stats") setCache(readCachedUsageMap());
			if (ev.key === "musepi-gui-welcome-stats") syncMode();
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

	const refreshQuotas = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		setQuotaLoading(true);
		try {
			const res = await rpc.request<UsageReportsData | null>("usage.reports", {});
			if (res?.reports) setQuotaReports(res.reports);
		} catch {
			// Keep previous snapshot silently.
		} finally {
			setQuotaLoading(false);
		}
	}, [rpc]);

	useEffect(() => {
		if (mode === "expanded" && tab === "quotas" && quotaReports.length === 0) {
			void refreshQuotas();
		}
	}, [mode, tab, quotaReports.length, refreshQuotas]);

	const dashboard = useMemo(() => resolveDashboard(cache, range), [cache, range]);
	const yearlyDashboard = useMemo(
		() => cache[range]?.yearly ?? cache["30d"]?.yearly ?? cache["12m"]?.main ?? dashboard,
		[cache, range, dashboard],
	);

	const overall = dashboard?.overall;
	const buckets = overall
		? {
				input: overall.totalInputTokens,
				output: overall.totalOutputTokens,
				cacheRead: overall.totalCacheReadTokens,
				cacheWrite: overall.totalCacheWriteTokens,
			}
		: null;
	const displayTokens = buckets ? (metricMode === "billable" ? billableTokensOf(buckets) : totalTokensOf(buckets)) : 0;
	const cacheHit = cacheHitRateFromBuckets(buckets);
	const activeDays = (dashboard?.timeSeries ?? []).filter(p => p.requests > 0).length;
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

	const heatCells = useMemo(() => buildMiniHeatmap(yearlyDashboard), [yearlyDashboard]);
	const modelRows = useMemo(() => {
		const list = (dashboard?.byModel ?? []).map(m => {
			const b = {
				input: m.totalInputTokens,
				output: m.totalOutputTokens,
				cacheRead: m.totalCacheReadTokens,
				cacheWrite: m.totalCacheWriteTokens,
			};
			return {
				id: `${m.provider}/${m.model}`,
				model: m.model,
				provider: m.provider,
				calls: m.totalRequests,
				tokens: metricMode === "billable" ? billableTokensOf(b) : totalTokensOf(b),
			};
		});
		return list.sort((a, b) => b.tokens - a.tokens).slice(0, 6);
	}, [dashboard, metricMode]);

	if (mode === "hidden") return null;

	const modelPeak = Math.max(1, ...modelRows.map(r => r.tokens));
	const totalModelTokens = modelRows.reduce((s, r) => s + r.tokens, 0);

	const toggleExpanded = (): void => {
		const next: WelcomeStatsMode = mode === "expanded" ? "compact" : "expanded";
		setMode(next);
		setWelcomeStatsMode(next);
	};

	const changeMetricMode = (next: UsageMetricMode): void => {
		setMetricModeState(next);
		setUsageMetricMode(next);
	};

	if (mode === "compact") {
		if (!dashboard || !overall) {
			return (
				<div className="gui-welcome-stats-strip">
					<button
						ref={pillRef}
						type="button"
						className="gui-welcome-stats-pill gui-liquid-glass gui-edge-glow"
						onClick={toggleExpanded}
						aria-expanded={false}
					>
						<Sparkles size={12} aria-hidden="true" />
						<span>{isZh ? "查看本地用量统计" : "View usage stats"}</span>
						<ChevronDown size={13} aria-hidden="true" />
					</button>
				</div>
			);
		}
		return (
			<div className="gui-welcome-stats-strip">
				<button
					ref={pillRef}
					type="button"
					className="gui-welcome-stats-pill gui-liquid-glass gui-edge-glow"
					onClick={toggleExpanded}
					aria-expanded={false}
				>
					<span className="gui-welcome-stats-pill__item">
						<span className="tabular-nums font-semibold">{formatCompactCount(displayTokens)}</span>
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
							<span className="tabular-nums font-semibold">{(cacheHit * 100).toFixed(1)}%</span>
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
			</div>
		);
	}

	return (
		<section
			ref={surfaceRef}
			className="gui-welcome-stats gui-liquid-glass gui-edge-glow"
			aria-label={isZh ? "使用统计概览" : "Usage overview"}
		>
			<header className="gui-welcome-stats__head">
				<div className="gui-welcome-stats__head-left">
					<Segmented<StatsTab>
						className="gui-seg--compact"
						ariaLabel={isZh ? "统计视图" : "Stats tab"}
						value={tab}
						options={[
							{ value: "overview", label: isZh ? "概览" : "Overview" },
							{ value: "models", label: isZh ? "模型" : "Models" },
							{ value: "quotas", label: isZh ? "配额" : "Quotas" },
						]}
						onChange={setTab}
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
				<div className="gui-welcome-stats__body">
					{!dashboard || !overall ? (
						<p className="gui-welcome-stats__empty">
							{isZh
								? "暂无本地缓存数据，打开设置 → 使用统计同步后将在此显示。"
								: "No cached stats yet. Open Settings → Usage to sync."}
						</p>
					) : (
						<>
							<div className="gui-welcome-stats__kpis">
								<div className="gui-welcome-stats__kpi">
									<span className="gui-welcome-stats__kpi-lbl">{isZh ? "会话数" : "Sessions"}</span>
									<span className="gui-welcome-stats__kpi-val tabular-nums">
										{dashboard.sessionCount ?? 0}
									</span>
								</div>
								<div className="gui-welcome-stats__kpi">
									<span className="gui-welcome-stats__kpi-lbl">{isZh ? "请求数" : "Requests"}</span>
									<span className="gui-welcome-stats__kpi-val tabular-nums">
										{overall.totalRequests.toLocaleString("en-US")}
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
										{formatCompactCount(displayTokens)}
									</span>
								</div>
								<div className="gui-welcome-stats__kpi">
									<span className="gui-welcome-stats__kpi-lbl">{isZh ? "活跃天数" : "Active days"}</span>
									<span className="gui-welcome-stats__kpi-val tabular-nums">{activeDays}</span>
								</div>
								<button
									type="button"
									className="gui-welcome-stats__kpi gui-welcome-stats__eng-only"
									aria-pressed={cacheScope === "top" && topModelCacheHit !== null}
									style={{ textAlign: "left", cursor: topModelCacheHit !== null ? "pointer" : "default" }}
									title={isZh ? "点击切换全局平均 / 主力模型缓存命中率" : "Click to toggle average / top-model cache hit rate"}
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
										{shownCacheHit === null ? "—" : `${(shownCacheHit * 100).toFixed(1)}%`}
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
									{isZh ? "读取自本机统计缓存（不含云端）" : "From local usage cache (excludes cloud)"}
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
			) : tab === "models" ? (
				<div className="gui-welcome-stats__body">
					{modelRows.length === 0 ? (
						<p className="gui-welcome-stats__empty">
							{isZh ? "暂无模型用量记录。" : "No model usage recorded yet."}
						</p>
					) : (
						<>
							{focusedModel ? (
								<div className="gui-welcome-stats__focus-bar">
									<span>
										{isZh ? "聚焦模型" : "Focused"}: {focusedModel}
									</span>
									<button
										type="button"
										className="gui-welcome-stats__link"
										onClick={() => setFocusedModel(null)}
									>
										{isZh ? "恢复全览" : "Reset"}
									</button>
								</div>
							) : null}
							<div className="gui-welcome-stats__models">
								{modelRows.map((row, idx) => {
									const active = focusedModel === row.id;
									const dimmed = focusedModel !== null && !active;
									const share =
										totalModelTokens > 0 ? Math.round((row.tokens / totalModelTokens) * 1000) / 10 : 0;
									return (
										<button
											key={row.id}
											type="button"
											className="gui-welcome-stats__model-row"
											data-focused={active ? "1" : undefined}
											data-dimmed={dimmed ? "1" : undefined}
											onClick={() => setFocusedModel(prev => (prev === row.id ? null : row.id))}
										>
											<span
												className="gui-welcome-stats__swatch"
												style={{ background: MODEL_COLORS[idx % MODEL_COLORS.length] }}
											/>
											<span className="gui-welcome-stats__model-name" title={row.id}>
												{row.model}
											</span>
											<span className="gui-welcome-stats__model-bar">
												<span
													style={{
														width: `${Math.max(4, (row.tokens / modelPeak) * 100)}%`,
														background: MODEL_COLORS[idx % MODEL_COLORS.length],
													}}
												/>
											</span>
											<span className="gui-welcome-stats__model-val tabular-nums">
												{formatCompactCount(row.tokens)} · {share}%
											</span>
										</button>
									);
								})}
							</div>
						</>
					)}
				</div>
			) : (
				<div className="gui-welcome-stats__body">
					{quotaLoading && quotaReports.length === 0 ? (
						<p className="gui-welcome-stats__empty">{isZh ? "正在读取实时配额…" : "Loading live quotas…"}</p>
					) : quotaReports.length === 0 ? (
						<div className="gui-welcome-stats__empty-row">
							<span>{isZh ? "暂未获取到可展示的配额池。" : "No live quota pools reported."}</span>
							{rpc ? (
								<button type="button" className="gui-welcome-stats__link" onClick={() => void refreshQuotas()}>
									{isZh ? "刷新" : "Refresh"}
								</button>
							) : null}
						</div>
					) : (
						<div className="gui-welcome-stats__quotas">
							{quotaReports.map(report => (
								<div key={report.provider} className="gui-welcome-stats__quota-card">
									<div className="gui-welcome-stats__quota-head">{report.provider}</div>
									{report.limits.map(limit => {
										const used = usedFractionOf(limit);
										if (used === null) return null;
										const forecast = forecastQuotaLimit(
											used,
											limit.window?.resetsAt ?? null,
											inferQuotaWindowMs(limit.window?.label ?? limit.label),
										);
										const remPct = Math.round(forecast.remainingFraction * 100);
										const etaText =
											forecast.willExhaust && forecast.exhaustInMs !== null
												? isZh
													? `预计 ${formatShortEta(forecast.exhaustInMs, locale)}耗尽`
													: `Est. empty in ${formatShortEta(forecast.exhaustInMs, locale)}`
												: forecast.resetInMs > 0
													? isZh
														? `${formatShortEta(forecast.resetInMs, locale)}后重置`
														: `Resets in ${formatShortEta(forecast.resetInMs, locale)}`
													: "";
										return (
											<div
												key={limit.id}
												className="gui-welcome-stats__quota-win"
												data-pace={forecast.status}
											>
												<div className="gui-welcome-stats__quota-row">
													<span>{limit.label}</span>
													<span className="gui-welcome-stats__pace" data-pace={forecast.status}>
														{paceLabel(forecast.status, isZh)}
													</span>
												</div>
												<div className="gui-welcome-stats__quota-track">
													<span style={{ width: `${Math.max(2, remPct)}%` }} />
												</div>
												<div className="gui-welcome-stats__quota-meta tabular-nums">
													<span>{isZh ? `剩余 ${remPct}%` : `${remPct}% left`}</span>
													<span>{etaText}</span>
												</div>
											</div>
										);
									})}
								</div>
							))}
						</div>
					)}
				</div>
			)}
		</section>
	);
}
