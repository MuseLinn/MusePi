/**
 * Unified subscription quota presentation primitives (builtin OAuth + local CLI).
 *
 * Replaces four divergent quota UIs across composer, `/usage`, WelcomeStatsCard,
 * Settings → Usage, and LocalAgentsPane with one shared component family backed
 * by `getUsageQuotaController(rpc)` and `QuotaDisplayMode` (`used` / `remaining`).
 */
import { Segmented, t, useLocale } from "@musepi/client-core";
import { ModelBrandIcon } from "@musepi/client-core/src/components/model-brand-icon";
import {
	formatShortEta,
	inferQuotaWindowMs,
	QuotaPaceTracker,
} from "@musepi/client-core/src/lib/usage-insights";
import {
	fmtQuotaDuration,
	formatQuotaPercent,
	getUsageQuotaController,
	type LocalAgentQuotaView,
	nextResetDeadlineMs,
	QUOTA_DISPLAY_MODE_CHANGED_EVENT,
	type QuotaDisplayMode,
	quotaReportKey,
	quotaToneOf,
	quotaUsedFraction,
	readQuotaDisplayMode,
	reportAccountLabel,
	reportDisplayName,
	reportPeakSummary,
	reportPlanLabel,
	reportPrimaryWindows,
	reportSourceOf,
	reportUrgencyFraction,
	setQuotaDisplayMode,
	sortReportsByUrgency,
	type UsageActiveAccountView,
	type UsageLimitView,
	type UsageQuotaRpc,
	type UsageQuotaSnapshot,
	type UsageReportsData,
	type UsageReportView,
} from "@musepi/client-core/src/lib/usage-quota-store";
import { Icon, Reveal, useFloatingMenu } from "@musepi/client-ui-primitives";
import { LoaderCircle as LoaderCircleIconData, RefreshCw as RefreshCwIconData } from "lucide";
import { Gauge } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

const EMPTY_QUOTA_SNAPSHOT: UsageQuotaSnapshot = {
	data: null,
	routeQuotas: {},
	routeLoading: {},
	loading: false,
	refreshing: false,
	error: null,
	fromPersistence: false,
};

const NOOP_SUBSCRIBE = (): (() => void) => () => {};
// Module-scoped passive sliding-window tracker shared by usage cards and Settings → Usage.
const sharedQuotaPaceTracker = new QuotaPaceTracker();

function useQuotaDisplayMode(): [QuotaDisplayMode, (next: QuotaDisplayMode) => void] {
	const [mode, setMode] = useState<QuotaDisplayMode>(readQuotaDisplayMode);
	useEffect(() => {
		const sync = (): void => setMode(readQuotaDisplayMode());
		window.addEventListener(QUOTA_DISPLAY_MODE_CHANGED_EVENT, sync);
		return () => window.removeEventListener(QUOTA_DISPLAY_MODE_CHANGED_EVENT, sync);
	}, []);
	const update = useCallback((next: QuotaDisplayMode): void => {
		setMode(next);
		setQuotaDisplayMode(next);
	}, []);
	return [mode, update];
}

function useQuotaNow(reports: readonly UsageReportView[] | undefined, onResetDue?: () => void): number {
	const [now, setNow] = useState(() => Date.now());
	const lastDeadlineRef = useRef<number | null>(null);
	useEffect(() => {
		const timer = window.setInterval(() => {
			if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
			setNow(Date.now());
		}, 30_000);
		return () => window.clearInterval(timer);
	}, []);
	useEffect(() => {
		if (!reports || reports.length === 0 || !onResetDue) return;
		const next = nextResetDeadlineMs(reports, now);
		if (lastDeadlineRef.current !== null && lastDeadlineRef.current <= now && next !== lastDeadlineRef.current) {
			lastDeadlineRef.current = next;
			onResetDue();
			return;
		}
		if (lastDeadlineRef.current === null || (next !== null && next < lastDeadlineRef.current)) {
			lastDeadlineRef.current = next;
		}
	}, [reports, now, onResetDue]);
	return now;
}

function openSettingsSection(section: string): void {
	window.dispatchEvent(new CustomEvent("musepi-gui-open-settings-section", { detail: section }));
}

function paceBadgeText(status: "idle" | "ok" | "tight" | "exhaust", isZh: boolean): string | null {
	if (status === "exhaust") return isZh ? "预计耗尽" : "Depleting";
	if (status === "tight") return isZh ? "配速偏紧" : "Burning fast";
	if (status === "ok") return isZh ? "充裕" : "On track";
	return null;
}

function formatExactTime(ts: number, locale: string): string {
	try {
		return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(ts);
	} catch {
		return new Date(ts).toLocaleString();
	}
}

function sourceBadgeLabel(source: "builtin" | "local-cli", isZh: boolean): string {
	return source === "local-cli" ? (isZh ? "本地 CLI" : "Local CLI") : isZh ? "内置" : "Built-in";
}

function gapLabel(account: {
	email?: string;
	accountId?: string;
	projectId?: string;
	orgName?: string;
	orgId?: string;
}): string {
	const base = account.email ?? account.accountId ?? account.projectId ?? "OAuth account";
	const org = account.orgName ?? account.orgId;
	return !org || org === base ? base : `${base} · ${org}`;
}

function shortCause(cause: string): string {
	const stripped = cause.replace(/^oauth refresh failed:\s*/i, "");
	const clause = stripped.split(/[;\n]/, 1)[0] ?? stripped;
	return clause.length > 80 ? `${clause.slice(0, 77)}…` : clause;
}

function groupQuotaLimits(
	limits: readonly UsageLimitView[],
): Array<{ groupTitle: string | null; items: Array<{ limit: UsageLimitView; displayLabel: string }> }> {
	const SEP = " · ";
	const groups = new Map<string, Array<{ limit: UsageLimitView; displayLabel: string }>>();
	let prefixedCount = 0;
	for (const limit of limits) {
		const idx = limit.label.indexOf(SEP);
		if (idx > 0 && idx + SEP.length < limit.label.length) {
			const groupTitle = limit.label.slice(0, idx).trim();
			const displayLabel = limit.label.slice(idx + SEP.length).trim();
			if (groupTitle && displayLabel) {
				prefixedCount += 1;
				const list = groups.get(groupTitle);
				if (list) list.push({ limit, displayLabel });
				else groups.set(groupTitle, [{ limit, displayLabel }]);
				continue;
			}
		}
		const list = groups.get("");
		if (list) list.push({ limit, displayLabel: limit.label });
		else groups.set("", [{ limit, displayLabel: limit.label }]);
	}
	const namedGroups = [...groups.keys()].filter(Boolean).length;
	if (prefixedCount < 2 || namedGroups < 2) {
		return [{ groupTitle: null, items: limits.map(limit => ({ limit, displayLabel: limit.label })) }];
	}
	return [...groups.entries()].map(([key, items]) => ({ groupTitle: key || null, items }));
}

// ── Dual-concentric SVG ring (outer = weekly/7d, inner = 5h/short) ──────────

export function QuotaConcentricRing({
	weeklyUsed,
	shortUsed,
	displayMode = "used",
	size = 44,
	ariaLabel,
}: {
	weeklyUsed: number | null;
	shortUsed: number | null;
	displayMode?: QuotaDisplayMode;
	size?: number;
	ariaLabel?: string;
}): ReactNode {
	const strokeWidth = size <= 30 ? 3.5 : 5;
	const outerR = size <= 30 ? 11.5 : 22;
	const innerR = size <= 30 ? 6.5 : 14;
	const viewSize = size <= 30 ? 28 : 54;
	const center = viewSize / 2;
	const hasBoth = weeklyUsed !== null && shortUsed !== null;

	const renderArc = (used: number | null, radius: number, key: string): ReactNode => {
		if (used === null || !Number.isFinite(used)) return null;
		const clamped = Math.min(1, Math.max(0, used));
		const shown = displayMode === "remaining" ? 1 - clamped : clamped;
		const pct = Math.round(Math.max(0, Math.min(100, shown * 100)) * 10) / 10;
		const tone = quotaToneOf(clamped);
		return (
			<g key={key} className="gui-quota-ring-layer" data-ring={key} data-tone={tone}>
				<circle className="gui-quota-ring-track" cx={center} cy={center} r={radius} strokeWidth={strokeWidth} />
				{pct > 0 ? (
					<circle
						className="gui-quota-ring-arc"
						cx={center}
						cy={center}
						r={radius}
						strokeWidth={strokeWidth}
						pathLength={100}
						strokeDasharray={`${pct} 100`}
						transform={`rotate(-90 ${center} ${center})`}
					/>
				) : null}
			</g>
		);
	};

	return (
		<svg
			className="gui-quota-ring"
			viewBox={`0 0 ${viewSize} ${viewSize}`}
			width={size}
			height={size}
			fill="none"
			role={ariaLabel ? "img" : undefined}
			aria-label={ariaLabel}
			aria-hidden={ariaLabel ? undefined : true}
		>
			{hasBoth ? (
				<>
					{renderArc(weeklyUsed, outerR, "weekly")}
					{renderArc(shortUsed, innerR, "short")}
				</>
			) : (
				renderArc(weeklyUsed ?? shortUsed, outerR, weeklyUsed !== null ? "weekly" : "short")
			)}
		</svg>
	);
}

// ── Shared single-limit meter row ───────────────────────────────────────────

function QuotaLimitRow({
	limit,
	poolKey,
	displayLabel,
	now,
	locale,
	isZh,
	displayMode,
	compact = false,
}: {
	limit: UsageLimitView;
	poolKey?: string;
	displayLabel?: string;
	now: number;
	locale: string;
	isZh: boolean;
	displayMode: QuotaDisplayMode;
	compact?: boolean;
}): ReactNode {
	const used = quotaUsedFraction(limit);
	const formatted = formatQuotaPercent(used, displayMode);
	const tone = quotaToneOf(used, limit.status);
	const barWidth =
		used === null ? 0 : Math.min(100, Math.max(0, (displayMode === "remaining" ? 1 - used : used) * 100));
	const resetsAt = limit.window?.resetsAt;
	const resetsIn = typeof resetsAt === "number" && resetsAt > now ? fmtQuotaDuration(resetsAt - now) : null;
	const windowSpanMs = inferQuotaWindowMs(limit.window?.label ?? limit.label, {
		durationMs: limit.window?.durationMs ?? null,
		windowId: limit.window?.id ?? limit.scope?.windowId ?? null,
		resetsAtMs: resetsAt ?? null,
		nowMs: now,
	});
	const forecast =
		used === null
			? null
			: poolKey
				? sharedQuotaPaceTracker.observe(poolKey, used, resetsAt ?? null, windowSpanMs, now)
				: sharedQuotaPaceTracker.observe(limit.id, used, resetsAt ?? null, windowSpanMs, now);
	const expectedFrac =
		forecast && forecast.resetInMs > 0
			? displayMode === "remaining"
				? forecast.expectedRemainingFraction
				: forecast.expectedUsedFraction
			: null;
	const expectedMarkPct =
		expectedFrac !== null && expectedFrac > 0.01 && expectedFrac < 0.99 ? expectedFrac * 100 : null;
	const paceTickTitle =
		expectedMarkPct !== null
			? displayMode === "remaining"
				? isZh
					? `线性应余约 ${Math.round(expectedMarkPct)}%`
					: `Linear expected ~${Math.round(expectedMarkPct)}% left`
				: isZh
					? `按时间线预计已用约 ${Math.round(expectedMarkPct)}%`
					: `Linear expected ~${Math.round(expectedMarkPct)}% used`
			: undefined;
	const paceText = forecast && !compact ? paceBadgeText(forecast.status, isZh) : null;
	const exhaustHint =
		forecast?.willExhaust && forecast.exhaustInMs !== null
			? isZh
				? `约 ${formatShortEta(forecast.exhaustInMs, locale)}耗尽`
				: `~${formatShortEta(forecast.exhaustInMs, locale)} left`
			: null;
	const pctSuffix = displayMode === "remaining" ? (isZh ? " 剩余" : " left") : isZh ? " 已用" : " used";
	const labelText = displayLabel ?? limit.label;
	return (
		<div className="gui-quota-meter-row" data-tone={tone}>
			<div className="gui-quota-meter-head">
				<span className="gui-quota-meter-label" title={limit.label}>
					{labelText}
				</span>
				<span className="gui-quota-meter-right">
					{paceText && forecast ? (
						<span className="gui-usage-pace-pill" data-pace={forecast.status}>
							{paceText}
						</span>
					) : null}
					<span className="gui-quota-meter-val tabular-nums">
						{formatted ? (compact ? formatted.text : `${formatted.text}${pctSuffix}`) : "—"}
					</span>
				</span>
			</div>
			{formatted ? (
				<div className="gui-quota-meter-track" title={paceTickTitle} aria-hidden="true">
					<span className="gui-quota-meter-fill" data-tone={tone} style={{ width: `${barWidth}%` }} />
					{expectedMarkPct !== null && forecast ? (
						<span
							className="gui-quota-meter-tick"
							data-trend={forecast.paceTrend}
							style={{ left: `${expectedMarkPct.toFixed(1)}%` }}
						/>
					) : null}
				</div>
			) : null}
			{resetsIn || exhaustHint ? (
				<div className="gui-quota-meter-meta" title={resetsAt ? formatExactTime(resetsAt, locale) : undefined}>
					{resetsIn ? <span>{isZh ? `${resetsIn}后重置` : `Resets in ${resetsIn}`}</span> : null}
					{exhaustHint ? <span className="gui-quota-meter-eta">{exhaustHint}</span> : null}
				</div>
			) : null}
		</div>
	);
}

// ── Shared gap rows (○ unreported / ✗ disabled / ⚠ expiring) ────────────────

function QuotaGapsBlock({
	data,
	isZh,
	onFix,
}: {
	data: UsageReportsData;
	isZh: boolean;
	onFix?: () => void;
}): ReactNode {
	if (
		data.unreportedAccounts.length === 0 &&
		data.disabledCredentials.length === 0 &&
		data.reloginDeadlines.length === 0
	) {
		return null;
	}
	return (
		<div className="gui-usage-gaps">
			{data.unreportedAccounts.map(account => (
				<div className="gui-usage-gap" key={`unreported:${account.provider}:${gapLabel(account)}`}>
					<span className="gui-usage-gap-glyph">○</span> {account.provider} · {gapLabel(account)} —{" "}
					{t("general.noUsageData")}
				</div>
			))}
			{data.disabledCredentials.map(credential => (
				<div
					className="gui-usage-gap gui-usage-gap--disabled"
					key={`disabled:${credential.provider}:${gapLabel(credential)}`}
				>
					<span className="gui-usage-gap-glyph">✗</span> {credential.provider} · {gapLabel(credential)} —{" "}
					{t("general.disabled")}: {shortCause(credential.cause)}{" "}
					{onFix ? (
						<button type="button" className="gui-quota-inline-link" onClick={onFix}>
							{isZh ? "去重登" : "Re-login"}
						</button>
					) : (
						<span className="gui-usage-note">({t("general.reLoginRestore")})</span>
					)}
				</div>
			))}
			{data.reloginDeadlines.map(deadline => (
				<div
					className="gui-usage-gap gui-usage-gap--relogin"
					key={`relogin:${deadline.provider}:${gapLabel(deadline)}`}
				>
					<span className="gui-usage-gap-glyph">⚠</span> {deadline.provider} · {gapLabel(deadline)} —{" "}
					{deadline.remainingMs > 0
						? t("general.reLoginWithinWithTime", { time: fmtQuotaDuration(deadline.remainingMs) })
						: t("general.grantExpiredReLogin")}
				</div>
			))}
		</div>
	);
}

// ── Unified QuotaSummaryGrid (Settings → Usage & WelcomeStatsCard) ──────────

export function QuotaSummaryGrid({
	data,
	loading = false,
	refreshing = false,
	compact = false,
	onRefresh,
	onFixCredentials,
	showHeader = true,
	showDisplayToggle = true,
}: {
	data: UsageReportsData | null;
	loading?: boolean;
	refreshing?: boolean;
	compact?: boolean;
	onRefresh?: () => void;
	onFixCredentials?: () => void;
	showHeader?: boolean;
	showDisplayToggle?: boolean;
}): ReactNode {
	const locale = useLocale();
	const isZh = locale.toLowerCase().startsWith("zh");
	const [displayMode, setDisplayMode] = useQuotaDisplayMode();
	const reports = useMemo(() => sortReportsByUrgency(data?.reports ?? []), [data?.reports]);
	const now = useQuotaNow(reports, onRefresh);

	if (loading && reports.length === 0) {
		return (
			<div className="gui-quota-empty" role="status">
				{isZh ? "正在读取订阅配额…" : "Loading subscription quotas…"}
			</div>
		);
	}
	if (!data || (reports.length === 0 && data.disabledCredentials.length === 0 && data.reloginDeadlines.length === 0)) {
		return (
			<div className="gui-quota-empty">
				<span>{isZh ? "暂未获取到可展示的订阅额度。" : "No subscription quotas reported yet."}</span>
				{onRefresh ? (
					<button type="button" className="gui-quota-inline-link" onClick={onRefresh}>
						{isZh ? "刷新" : "Refresh"}
					</button>
				) : null}
			</div>
		);
	}

	return (
		<div className={`gui-quota-summary${compact ? " gui-quota-summary--compact" : ""}`} data-quota-summary="">
			{showHeader ? (
				<div className="gui-usage-panel-head">
					<div className="gui-quota-head-left">
						<span className="gui-usage-panel-title">{t("settings.usageQuotaTitle")}</span>
						<span className="gui-usage-panel-badge tabular-nums">
							{reports.length} {isZh ? "个来源" : reports.length === 1 ? "source" : "sources"}
						</span>
					</div>
					<div className="gui-quota-head-actions">
						{showDisplayToggle ? (
							<Segmented<QuotaDisplayMode>
								className="gui-seg--compact"
								ariaLabel={isZh ? "额度显示口径" : "Quota display mode"}
								value={displayMode}
								options={[
									{ value: "used", label: isZh ? "已用" : "Used" },
									{ value: "remaining", label: isZh ? "剩余" : "Left" },
								]}
								onChange={setDisplayMode}
							/>
						) : null}
						{onRefresh ? (
							<button
								type="button"
								className="gui-quota-icon-btn"
								disabled={refreshing}
								aria-label={isZh ? "刷新额度" : "Refresh quotas"}
								title={isZh ? "刷新额度" : "Refresh quotas"}
								onClick={onRefresh}
							>
								<MorphIcon
									icon={refreshing ? LoaderCircleIconData : RefreshCwIconData}
									size={13}
									spring="snappy"
									className={refreshing ? "gui-spin" : undefined}
								/>
							</button>
						) : null}
					</div>
				</div>
			) : null}
			<div className="gui-usage-quota-grid" data-single={reports.length === 1 ? "true" : undefined}>
				{reports.map((report, index) => {
					const source = reportSourceOf(report);
					const displayName = reportDisplayName(report);
					const plan = reportPlanLabel(report);
					const showPlanChip = Boolean(plan && plan.toLowerCase() !== displayName.toLowerCase());
					const account = reportAccountLabel(report);
					const isStale = report.metadata?.stale === true;
					const { weekly, short, extra } = reportPrimaryWindows(report);
					const weeklyUsed = weekly ? quotaUsedFraction(weekly) : null;
					const shortUsed = short ? quotaUsedFraction(short) : null;
					const extraPeakUsed = extra.reduce<number | null>((best, item) => {
						const frac = quotaUsedFraction(item);
						if (frac === null || frac <= 0) return best;
						return best === null || frac > best ? frac : best;
					}, null);
					const outerRingUsed =
						weeklyUsed !== null && weeklyUsed > 0.001 ? weeklyUsed : (extraPeakUsed ?? weeklyUsed);
					const cardTone = quotaToneOf(reportUrgencyFraction(report));
					const orderedLimits = [
						...(weekly ? [weekly] : []),
						...(short ? [short] : []),
						...(compact ? [] : extra),
					];
					const limitGroups = groupQuotaLimits(orderedLimits);
					return (
						<div
							key={quotaReportKey(report, index)}
							className="gui-usage-quota-card gui-quota-card gui-edge-glow"
							data-quota-source={source}
							data-quota-provider={report.provider}
							data-tone={cardTone}
							data-stale={isStale ? "true" : undefined}
						>
							<div className="gui-usage-quota-head">
								<span className="gui-quota-brand-tile" aria-hidden="true">
									<ModelBrandIcon provider={report.provider} modelId="" size={compact ? 14 : 16} />
								</span>
								<div className="gui-quota-card-ident">
									<div className="gui-quota-card-title-row">
										<span className="gui-quota-card-name">{displayName}</span>
										{showPlanChip ? <span className="gui-quota-plan-chip">{plan}</span> : null}
										<span className="gui-quota-source-chip" data-source={source}>
											{sourceBadgeLabel(source, isZh)}
										</span>
										{isStale ? (
											<span
												className="gui-quota-stale-chip"
												title={isZh ? "最近刷新失败，显示缓存结果" : "Showing cached data"}
											>
												{isZh ? "缓存" : "Cached"}
											</span>
										) : null}
									</div>
									{account ? (
										<div className="gui-quota-card-account" title={account}>
											{account}
										</div>
									) : null}
								</div>
								{outerRingUsed !== null || shortUsed !== null ? (
									<QuotaConcentricRing
										weeklyUsed={outerRingUsed}
										shortUsed={shortUsed}
										displayMode={displayMode}
										size={compact ? 28 : 34}
										ariaLabel={`${displayName} quota`}
									/>
								) : null}
							</div>
							<div className="gui-usage-quota-limits">
								{limitGroups.map((group, groupIdx) =>
									group.groupTitle ? (
										<div key={`${group.groupTitle}:${groupIdx}`} className="gui-quota-limit-group">
											<div className="gui-quota-group-title">{group.groupTitle}</div>
											{group.items.map(({ limit, displayLabel }) => (
												<QuotaLimitRow
													key={limit.id}
													poolKey={`${quotaReportKey(report, index)}:${limit.id}`}
													limit={limit}
													displayLabel={displayLabel}
													now={now}
													locale={locale}
													isZh={isZh}
													displayMode={displayMode}
													compact={compact}
												/>
											))}
										</div>
									) : (
										group.items.map(({ limit, displayLabel }) => (
											<QuotaLimitRow
												key={limit.id}
												poolKey={`${quotaReportKey(report, index)}:${limit.id}`}
												limit={limit}
												displayLabel={displayLabel}
												now={now}
												locale={locale}
												isZh={isZh}
												displayMode={displayMode}
												compact={compact}
											/>
										))
									),
								)}
								{compact && extra.length > 0 ? (
									<div className="gui-quota-more-hint">
										{isZh ? `另有 ${extra.length} 个子窗口` : `+${extra.length} more window(s)`}
									</div>
								) : null}
							</div>
						</div>
					);
				})}
			</div>
			{!compact ? <QuotaGapsBlock data={data} isZh={isZh} onFix={onFixCredentials} /> : null}
		</div>
	);
}

// ── Unified QuotaRosterCard (QuotaPillButton popover & `/usage` command) ────

export function QuotaRosterCard({
	data,
	loading,
	refreshing = false,
	onRefresh,
	onClose,
}: {
	data: UsageReportsData | null;
	loading: boolean;
	refreshing?: boolean;
	onRefresh?: () => void;
	onClose(): void;
}): ReactNode {
	const locale = useLocale();
	const isZh = locale.toLowerCase().startsWith("zh");
	const [displayMode, setDisplayMode] = useQuotaDisplayMode();
	const [expandedKey, setExpandedKey] = useState<string | null>(null);
	const reports = useMemo(() => sortReportsByUrgency(data?.reports ?? []), [data?.reports]);
	const now = useQuotaNow(reports, onRefresh);

	return (
		<div className="gui-quota-panel" role="dialog" aria-label={t("general.subscriptionUsage")} data-quota-roster="">
			<div className="gui-quota-roster-head">
				<div className="gui-quota-head-left">
					<span className="gui-quota-title">{t("general.subscriptionUsage")}</span>
					{data?.fetchedAt ? (
						<span className="gui-quota-age">
							{t("general.usageAgoWithTime", { time: fmtQuotaDuration(Math.max(0, now - data.fetchedAt)) })}
						</span>
					) : null}
				</div>
				<div className="gui-quota-head-actions">
					<Segmented<QuotaDisplayMode>
						className="gui-seg--compact"
						ariaLabel={isZh ? "额度显示口径" : "Quota display mode"}
						value={displayMode}
						options={[
							{ value: "used", label: isZh ? "已用" : "Used" },
							{ value: "remaining", label: isZh ? "剩余" : "Left" },
						]}
						onChange={setDisplayMode}
					/>
					{onRefresh ? (
						<button
							type="button"
							className="gui-quota-icon-btn"
							disabled={refreshing || loading}
							aria-label={isZh ? "刷新额度" : "Refresh quotas"}
							title={isZh ? "刷新额度" : "Refresh quotas"}
							onClick={onRefresh}
						>
							<MorphIcon
								icon={refreshing || loading ? LoaderCircleIconData : RefreshCwIconData}
								size={13}
								spring="snappy"
								className={refreshing || loading ? "gui-spin" : undefined}
							/>
						</button>
					) : null}
					<button
						type="button"
						className="gui-quota-icon-btn"
						onClick={onClose}
						aria-label={t("settings.close")}
						title={t("settings.close")}
					>
						<Icon name="close" className="h-3.5 w-3.5" />
					</button>
				</div>
			</div>

			{loading && reports.length === 0 ? (
				<div className="gui-quota-note">{isZh ? "正在读取订阅额度…" : "Loading quotas…"}</div>
			) : data &&
			  (reports.length > 0 ||
					data.unreportedAccounts.length > 0 ||
					data.disabledCredentials.length > 0 ||
					data.reloginDeadlines.length > 0) ? (
				<div className="gui-quota-roster-list">
					{reports.map((report, index) => {
						const key = quotaReportKey(report, index);
						const source = reportSourceOf(report);
						const plan = reportPlanLabel(report);
						const account = reportAccountLabel(report);
						const isStale = report.metadata?.stale === true;
						const { weekly, short, extra } = reportPrimaryWindows(report);
						const weeklyUsed = weekly ? quotaUsedFraction(weekly) : null;
						const shortUsed = short ? quotaUsedFraction(short) : null;
						const isOpen = expandedKey === key;
						const activeAccount: UsageActiveAccountView | null = data.activeAccount;
						const isActive =
							activeAccount?.provider === report.provider &&
							((activeAccount.accountId && report.metadata?.accountId === activeAccount.accountId) ||
								(activeAccount.email && report.metadata?.email === activeAccount.email));
						const chipPair = [
							...(short ? [{ label: "5h", frac: shortUsed }] : []),
							...(weekly ? [{ label: "7d", frac: weeklyUsed }] : []),
						];
						return (
							<div
								key={key}
								className="gui-quota-roster-row"
								data-open={isOpen ? "true" : undefined}
								data-quota-source={source}
							>
								<button
									type="button"
									className="gui-quota-roster-trigger"
									aria-expanded={isOpen}
									onClick={() => setExpandedKey(prev => (prev === key ? null : key))}
								>
									<QuotaConcentricRing
										weeklyUsed={weeklyUsed}
										shortUsed={shortUsed}
										displayMode={displayMode}
										size={26}
									/>
									<span className="gui-quota-roster-id">
										<span className="gui-quota-roster-title-line">
											<ModelBrandIcon provider={report.provider} modelId="" size={13} />
											<span className="gui-quota-card-name">
												{isActive ? "● " : ""}
												{reportDisplayName(report)}
											</span>
											{plan && plan.toLowerCase() !== reportDisplayName(report).toLowerCase() ? (
												<span className="gui-quota-plan-chip">{plan}</span>
											) : null}
											<span className="gui-quota-source-chip" data-source={source}>
												{sourceBadgeLabel(source, isZh)}
											</span>
											{isStale ? (
												<span className="gui-quota-stale-chip">{isZh ? "缓存" : "Cached"}</span>
											) : null}
										</span>
										{account ? <span className="gui-quota-card-account">{account}</span> : null}
									</span>
									<span className="gui-quota-roster-metrics tabular-nums">
										{chipPair.map(item => {
											const fmt = formatQuotaPercent(item.frac, displayMode);
											if (!fmt) return null;
											return (
												<span
													key={item.label}
													className="gui-quota-roster-metric"
													data-tone={quotaToneOf(item.frac)}
												>
													<small>{item.label}</small> {fmt.text}
												</span>
											);
										})}
									</span>
									<Icon
										name="arrow-down"
										className={`gui-usage-chevron${isOpen ? " gui-usage-chevron--open" : ""}`}
									/>
								</button>
								<Reveal open={isOpen}>
									<div className="gui-quota-roster-detail">
										{[...(weekly ? [weekly] : []), ...(short ? [short] : []), ...extra].map(limit => (
											<QuotaLimitRow
												key={limit.id}
												poolKey={`${key}:${limit.id}`}
												limit={limit}
												now={now}
												locale={locale}
												isZh={isZh}
												displayMode={displayMode}
											/>
										))}
									</div>
								</Reveal>
							</div>
						);
					})}
					<QuotaGapsBlock
						data={data}
						isZh={isZh}
						onFix={() => {
							onClose();
							openSettingsSection("model");
						}}
					/>
				</div>
			) : (
				<div className="gui-quota-note">{t("general.noSubscriptionUsageReported")}</div>
			)}

			<div className="gui-quota-roster-foot">
				<button
					type="button"
					className="gui-quota-foot-link"
					onClick={() => {
						onClose();
						openSettingsSection("usage");
					}}
				>
					<span>{isZh ? "查看用量统计" : "Usage details"}</span>
					<Icon name="arrow-right-s" className="h-3.5 w-3.5" />
				</button>
				<button
					type="button"
					className="gui-quota-foot-link"
					onClick={() => {
						onClose();
						openSettingsSection("model");
					}}
				>
					<span>{isZh ? "管理模型与本地代理" : "Models & local agents"}</span>
					<Icon name="arrow-right-s" className="h-3.5 w-3.5" />
				</button>
			</div>
		</div>
	);
}

// ── Restrained composer QuotaPillButton (sits next to ContextRing) ──────────

export function QuotaPillButton({
	rpc,
	sessionId,
}: {
	rpc: UsageQuotaRpc | null | undefined;
	sessionId?: string | null;
}): ReactNode {
	const locale = useLocale();
	const isZh = locale.toLowerCase().startsWith("zh");
	const controller = rpc ? getUsageQuotaController(rpc) : null;
	const subscribe = useCallback(
		(listener: () => void) => (controller ? controller.subscribe(listener) : NOOP_SUBSCRIBE()),
		[controller],
	);
	const getSnap = useCallback(() => (controller ? controller.getSnapshot() : EMPTY_QUOTA_SNAPSHOT), [controller]);
	const snap = useSyncExternalStore(subscribe, getSnap, getSnap);
	const [displayMode] = useQuotaDisplayMode();
	const [pinned, setPinned] = useState(false);
	const [hovered, setHovered] = useState(false);
	const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const open = pinned || hovered;

	const clearTimer = useCallback((): void => {
		if (hoverTimerRef.current !== null) {
			clearTimeout(hoverTimerRef.current);
			hoverTimerRef.current = null;
		}
	}, []);

	useEffect(() => () => clearTimer(), [clearTimer]);

	const handleMenuOpenChange = useCallback(
		(next: boolean): void => {
			if (!next) {
				clearTimer();
				setPinned(false);
				setHovered(false);
			}
		},
		[clearTimer],
	);

	const { anchorRef, renderMenu } = useFloatingMenu(open, handleMenuOpenChange);

	useEffect(() => {
		if (!open || !controller) return;
		void controller.load({ sessionId });
	}, [open, controller, sessionId]);

	const peak = useMemo(() => (snap.data?.reports ? reportPeakSummary(snap.data.reports) : null), [snap.data?.reports]);
	const peakFmt = peak ? formatQuotaPercent(peak.usedFraction, displayMode) : null;
	const tone = peak ? quotaToneOf(peak.usedFraction) : "muted";
	const highlight = tone === "danger" || tone === "warn";

	if (!rpc) return null;

	return (
		<>
			<button
				ref={anchorRef}
				type="button"
				className="gui-quota-pill-btn"
				data-tone={highlight ? tone : "idle"}
				data-open={open ? "true" : undefined}
				aria-label={isZh ? "订阅额度" : "Subscription quotas"}
				aria-expanded={open}
				title={
					peak && peakFmt
						? `${peak.provider} · ${peak.label}: ${peakFmt.text}`
						: isZh
							? "订阅额度"
							: "Subscription quotas"
				}
				onMouseEnter={() => {
					clearTimer();
					if (open) return;
					hoverTimerRef.current = setTimeout(() => {
						hoverTimerRef.current = null;
						setHovered(true);
					}, 160);
				}}
				onMouseLeave={() => {
					clearTimer();
					if (pinned) return;
					hoverTimerRef.current = setTimeout(() => {
						hoverTimerRef.current = null;
						setHovered(false);
					}, 180);
				}}
				onClick={() => {
					clearTimer();
					if (pinned) {
						setPinned(false);
						setHovered(false);
					} else {
						setPinned(true);
					}
				}}
			>
				<Gauge size={14} strokeWidth={1.8} aria-hidden="true" />
				{peakFmt && highlight ? <span className="gui-quota-pill-pct tabular-nums">{peakFmt.text}</span> : null}
			</button>
			{renderMenu(
				<div
					onMouseEnter={() => clearTimer()}
					onMouseLeave={() => {
						if (pinned) return;
						clearTimer();
						hoverTimerRef.current = setTimeout(() => {
							hoverTimerRef.current = null;
							setHovered(false);
						}, 180);
					}}
				>
					<QuotaRosterCard
						data={snap.data}
						loading={snap.loading}
						refreshing={snap.refreshing}
						onRefresh={() => {
							void controller?.load({ sessionId, refresh: true });
						}}
						onClose={() => {
							setPinned(false);
							setHovered(false);
						}}
					/>
				</div>,
			)}
		</>
	);
}

// ── LocalAgentsPane row hover/pin quota quick-peek card ─────────────────────

export function LocalAgentQuotaPopoverCard({
	name,
	quota,
	loading,
	onRefresh,
	paths,
}: {
	name: string;
	quota: LocalAgentQuotaView | null;
	loading: boolean;
	onRefresh?: () => void;
	paths?: readonly string[];
}): ReactNode {
	const locale = useLocale();
	const isZh = locale.toLowerCase().startsWith("zh");
	const [displayMode] = useQuotaDisplayMode();
	const now = Date.now();
	const hasOk = quota?.status === "ok" && quota.groups.length > 0;
	const firstWindows = hasOk ? (quota.groups[0]?.windows ?? []) : [];
	const weeklyWin = firstWindows.find(w => w.window === "weekly");
	const shortWin = firstWindows.find(w => w.window === "5h" || w.window === "rolling");
	const weeklyUsed =
		weeklyWin && !weeklyWin.disabled && weeklyWin.remainingFraction !== null
			? Math.max(0, Math.min(1, 1 - weeklyWin.remainingFraction))
			: null;
	const shortUsed =
		shortWin && !shortWin.disabled && shortWin.remainingFraction !== null
			? Math.max(0, Math.min(1, 1 - shortWin.remainingFraction))
			: null;

	return (
		<div className="gui-la-quota-card" data-la-quota-card="">
			<div className="gui-la-quota-head">
				<span className="gui-la-quota-title">{name}</span>
				{quota?.planType ? <span className="gui-quota-plan-chip">{quota.planType}</span> : null}
				{quota?.stale ? <span className="gui-quota-stale-chip">{isZh ? "缓存" : "Cached"}</span> : null}
				{onRefresh ? (
					<button
						type="button"
						className="gui-quota-icon-btn"
						disabled={loading}
						aria-label={isZh ? "刷新额度" : "Refresh quota"}
						onClick={onRefresh}
					>
						<MorphIcon
							icon={loading ? LoaderCircleIconData : RefreshCwIconData}
							size={12}
							spring="snappy"
							className={loading ? "gui-spin" : undefined}
						/>
					</button>
				) : null}
			</div>
			{loading && !hasOk ? (
				<div className="gui-quota-note">{isZh ? "正在读取 CLI 额度…" : "Checking CLI quota…"}</div>
			) : quota?.status === "unsupported" ? (
				<div className="gui-quota-note">
					{quota.unsupportedReason === "version"
						? isZh
							? "请升级 CLI 后查看额度"
							: "Update CLI to view quota"
						: quota.unsupportedReason === "api-key"
							? isZh
								? "API Key 模式无订阅额度窗口"
								: "API key mode has no plan windows"
							: isZh
								? "当前未上报订阅额度"
								: "No subscription quota reported"}
				</div>
			) : quota?.status === "error" ? (
				<div className="gui-quota-note">
					{quota.error === "rate-limited"
						? isZh
							? "额度查询被限流，请稍后重试"
							: "Quota rate limited — try again later"
						: isZh
							? "无法读取额度"
							: "Could not read quota"}
				</div>
			) : hasOk ? (
				<div className="gui-la-quota-body">
					{weeklyUsed !== null || shortUsed !== null ? (
						<QuotaConcentricRing
							weeklyUsed={weeklyUsed}
							shortUsed={shortUsed}
							displayMode={displayMode}
							size={40}
						/>
					) : null}
					<div className="gui-usage-quota-limits">
						{quota.groups.flatMap((group, gIdx) =>
							group.windows.map((win, wIdx) => {
								const used =
									win.disabled || win.remainingFraction === null
										? null
										: Math.max(0, Math.min(1, 1 - win.remainingFraction));
								const view: UsageLimitView = {
									id: `${gIdx}:${win.window}:${wIdx}`,
									label: group.label
										? `${group.label} · ${win.label ?? win.window}`
										: (win.label ??
											(win.window === "5h" ? "5-hour" : win.window === "weekly" ? "Weekly" : win.window)),
									window: {
										id: win.window,
										label: win.window,
										...(win.resetAt !== null ? { resetsAt: win.resetAt } : {}),
									},
									amount: {
										unit: "percent",
										...(used !== null ? { usedFraction: used } : {}),
									},
									status: win.disabled ? "unknown" : undefined,
								};
								return (
									<QuotaLimitRow
										key={view.id}
										poolKey={`local-agent:${name}:${view.id}`}
										limit={view}
										now={now}
										locale={locale}
										isZh={isZh}
										displayMode={displayMode}
										compact
									/>
								);
							}),
						)}
					</div>
				</div>
			) : null}
			{paths && paths.length > 0 ? (
				<div className="gui-la-quota-paths">
					{paths.filter(Boolean).map(p => (
						<code key={p} className="gui-la-quota-path" title={p}>
							{p}
						</code>
					))}
				</div>
			) : null}
		</div>
	);
}
