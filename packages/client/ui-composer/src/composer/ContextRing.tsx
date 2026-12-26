import { SlidingNumber, t } from "@musepi/client-core";
import { formatTokenCount } from "@musepi/client-core/src/lib/format-tokens";
import {
	AutoCompactThresholdControl,
	type CompactionThresholdView,
} from "@musepi/client-ui-composer/src/composer/auto-compact-threshold";
import { Icon, useFloatingMenu } from "@musepi/client-ui-primitives";
import type { CSSProperties, ReactNode } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { fmtQuotaDuration } from "./usage-panel";

/** Snapcompact wire-savings estimate (TUI /context parity) — wire shape
 *  of `SnapcompactSavingsEstimate` served by session.contextUsage. */
export interface SnapcompactSavingsView {
	visionCapable: boolean;
	systemPrompt?: {
		applied: boolean;
		reason?: "empty" | "margin" | "budget";
		textTokens: number;
		frames: number;
		imageTokens: number;
		savedTokens: number;
		scope: string;
	};
	toolResults?: {
		total: number;
		swapped: number;
		textTokens: number;
		frames: number;
		imageTokens: number;
		savedTokens: number;
	};
	savedTokens: number;
}

/** Provider subscription quota (TUI /usage parity) shown in the popover
 *  next to the token breakdown. Same-provider credentials merge into
 *  side-by-side columns with the aggregate at the far right (the tray /
 *  TUI /usage treatment — several opencode-go credentials no longer show
 *  as an ambiguous flattened list). */
export interface UsageQuotaView {
	providers: Array<{
		provider: string;
		/** Per limit-window: one column per credential + trailing total. */
		windows: Array<{
			label: string;
			resetsIn?: string;
			cells: Array<{ cred: string; usedPercent: number; resetsIn?: string }>;
		}>;
	}>;
}

/** Session token/cost summary (issue #8) — wire shape of the `usage` block
 *  served by session.contextUsage. `cacheHitRate` is computed daemon-side with
 *  the TUI's own helper, so the GUI cannot drift from the terminal. */
export interface UsageSummaryView {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	totalTokens: number;
	/** Estimated spend in USD; 0 when the catalog has no price. */
	cost: number;
	/** null when there have been no cache reads at all. */
	cacheHitRate: number | null;
	/** Off-transcript spend folded into `cost`, by call family (`compaction`, `recap`). */
	offTranscriptCost?: Record<string, number>;
}

/** USD with sub-cent precision kept visible — session totals are small. */
export function formatSpend(cost: number): string {
	if (cost >= 1) return `$${cost.toFixed(2)}`;
	if (cost >= 0.01) return `$${cost.toFixed(3)}`;
	return `$${cost.toFixed(4)}`;
}

/** Bar tone for the popover quota meters (err ≥85%, warn ≥50%). */
function quotaTone(usedPercent: number): string {
	if (usedPercent >= 85) return "gui-usage-bar--err";
	if (usedPercent >= 50) return "gui-usage-bar--warn";
	return "gui-usage-bar--ok";
}

/** Minimal RPC surface required to load provider subscription quota reports. */
export interface QuotaRpcLike {
	request<T>(method: string, params?: Record<string, unknown>): Promise<T>;
}

/** Fetch and normalize `usage.reports` into the compact ContextRing quota view.
 *  Shared by both `SessionComposer` and `HeroComposer` so provider quota stays
 *  single-sourced across active sessions and the empty home composer. */
export async function fetchUsageQuotaView(
	rpc: QuotaRpcLike | null | undefined,
	sessionId?: string | null,
): Promise<UsageQuotaView | null> {
	if (!rpc) return null;
	try {
		const res = await rpc.request<{
			reports?: Array<{
				provider: string;
				metadata?: Record<string, unknown>;
				limits?: Array<{
					label: string;
					scope?: { accountId?: string; windowId?: string };
					amount?: {
						used?: number;
						limit?: number;
						unit?: string;
						usedFraction?: number;
						remainingFraction?: number;
					};
					window?: { id?: string; label?: string; resetsAt?: number; resetLabel?: string };
				}>;
			}>;
		}>("usage.reports", sessionId ? { sessionId } : {});
		const reports = res?.reports ?? [];
		if (reports.length === 0) return null;
		const providers: Array<{
			provider: string;
			windows: Array<{
				key: string;
				label: string;
				cells: Array<{ cred: string; usedPercent: number; resetsIn?: string }>;
			}>;
		}> = [];
		for (const report of reports) {
			let providerEntry = providers.find(p => p.provider === report.provider);
			if (!providerEntry) {
				providerEntry = { provider: report.provider, windows: [] };
				providers.push(providerEntry);
			}
			const meta = report.metadata ?? {};
			const cred =
				(typeof meta.email === "string" && meta.email ? meta.email : undefined) ??
				(typeof meta.accountId === "string" && meta.accountId ? meta.accountId : undefined) ??
				report.provider;
			for (const limit of report.limits ?? []) {
				const amount = limit.amount;
				let usedFraction = amount?.usedFraction;
				if (usedFraction === undefined && amount) {
					if (amount.used !== undefined && amount.limit !== undefined && amount.limit > 0) {
						usedFraction = amount.used / amount.limit;
					} else if (amount.unit === "percent" && amount.used !== undefined) {
						usedFraction = amount.used / 100;
					} else if (amount.remainingFraction !== undefined) {
						usedFraction = Math.max(0, 1 - amount.remainingFraction);
					}
				}
				if (usedFraction === undefined) continue;
				const windowId = limit.window?.id ?? limit.scope?.windowId ?? "default";
				const winKey = `${limit.label}|${windowId}`;
				let win = providerEntry.windows.find(w => w.key === winKey);
				if (!win) {
					win = { key: winKey, label: limit.label, cells: [] };
					providerEntry.windows.push(win);
				}
				const resetsAt = limit.window?.resetsAt;
				win.cells.push({
					cred,
					usedPercent: Math.max(0, usedFraction * 100),
					...(resetsAt && resetsAt > Date.now() ? { resetsIn: fmtQuotaDuration(resetsAt - Date.now()) } : {}),
				});
			}
		}
		const cleaned = providers
			.map(p => ({ provider: p.provider, windows: p.windows.filter(w => w.cells.length > 0) }))
			.filter(p => p.windows.length > 0);
		return cleaned.length > 0 ? { providers: cleaned } : null;
	} catch {
		return null;
	}
}

/** Peak provider quota utilization (0..100) across fetched subscription windows. */
function maxQuotaPercent(quota: UsageQuotaView | null): number | null {
	if (!quota || quota.providers.length === 0) return null;
	let peak: number | null = null;
	for (const provider of quota.providers) {
		for (const win of provider.windows) {
			for (const cell of win.cells) {
				if (peak === null || cell.usedPercent > peak) peak = cell.usedPercent;
			}
		}
	}
	return peak;
}

/**
 * Context-window & provider subscription quota ring: a liquid-glass donut
 * showing the live session's context percentage (or provider quota in
 * session-less home mode), colored by utilization (ok / warn / danger).
 * Hovering or clicking opens an interactive popover with the exact token
 * breakdown, provider subscription quota, compaction threshold, and compact
 * action.
 */
export function ContextRing({
	mode = "context",
	percent,
	tokens,
	contextWindow,
	threshold = null,
	thresholdBusy = false,
	thresholdError = null,
	onThresholdChange,
	onThresholdReset,
	onThresholdSwitchToPercent,
	onCompact,
	compacting = false,
	compactFailed = false,
	snapcompact = null,
	usage = null,
	anchored = null,
	onOpenChange,
	fetchQuota,
}: {
	/** `"context"` (active session: context window + quota) or `"quota"` (home composer: subscription quota). */
	mode?: "context" | "quota";
	percent: number | null | undefined;
	tokens: number | null | undefined;
	contextWindow: number | null | undefined;
	/** Effective auto-compaction policy (issue #42): when a threshold is in
	 * force the ring fills against it (that's when compaction fires), not the
	 * physical window. The same shape drives the popover's percent control. */
	threshold?: CompactionThresholdView | null;
	thresholdBusy?: boolean;
	thresholdError?: string | null;
	onThresholdChange?(percent: number): void;
	onThresholdReset?(): void;
	onThresholdSwitchToPercent?(percent: number): void;
	/** Shows a "压缩上下文" button in the popover (TUI /compact parity). */
	onCompact?: () => void;
	/** Compaction in flight — disables the action and shows progress. */
	compacting?: boolean;
	/** Last compaction attempt failed — danger styling, transient. */
	compactFailed?: boolean;
	/** Snapcompact estimated wire savings (TUI /context parity); null/undefined hides the block. */
	snapcompact?: SnapcompactSavingsView | null;
	/** Session tokens + cost + cache hit rate; null/undefined hides the block. */
	usage?: UsageSummaryView | null;
	/** False when the context breakdown is a local estimate (no engine or
	 *  provider usage anchor yet) — the popover then notes it is estimated. */
	anchored?: boolean | null;
	/** Provider subscription quota (TUI /usage parity) — fetched lazily
	 *  when the popover opens; null/undefined hides the block. */
	fetchQuota?: () => Promise<UsageQuotaView | null>;
	/** Popover open/close: the host loads the full /context facets (thresholds,
	 *  snapcompact, breakdown) on open. The ring itself stays projection-fed. */
	onOpenChange?(open: boolean): void;
}): ReactNode {
	const [pinned, setPinned] = useState(false);
	const [hovered, setHovered] = useState(false);
	const [quota, setQuota] = useState<UsageQuotaView | null>(null);
	const [quotaLoading, setQuotaLoading] = useState(false);
	const [quotaLoaded, setQuotaLoaded] = useState(false);
	const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const fetchQuotaRef = useRef(fetchQuota);
	fetchQuotaRef.current = fetchQuota;
	const lastQuotaFetchAtRef = useRef(0);
	const quotaRef = useRef<UsageQuotaView | null>(null);
	quotaRef.current = quota;
	const open = pinned || hovered;

	const clearHoverTimer = useCallback((): void => {
		if (hoverTimerRef.current !== null) {
			clearTimeout(hoverTimerRef.current);
			hoverTimerRef.current = null;
		}
	}, []);

	const handleMenuOpenChange = useCallback(
		(next: boolean): void => {
			if (!next) {
				clearHoverTimer();
				setPinned(false);
				setHovered(false);
			}
		},
		[clearHoverTimer],
	);

	const { anchorRef, renderMenu } = useFloatingMenu(open, handleMenuOpenChange);

	useEffect(() => {
		return () => clearHoverTimer();
	}, [clearHoverTimer]);

	useEffect(() => {
		onOpenChange?.(open);
	}, [open, onOpenChange]);

	useEffect(() => {
		// Close only if neither context data nor quota inspection is available.
		if (percent == null && !fetchQuota && mode !== "quota") {
			setPinned(false);
			setHovered(false);
		}
	}, [percent, fetchQuota, mode]);

	// Subscription quota is fetched lazily on popover open (the
	// provider call is a network round-trip — don't pay it on mount).
	// Read `fetchQuota` through a ref and guard with a 30s TTL so parent
	// re-renders or quick hover re-opens never flash `"…"` or re-poll.
	useEffect(() => {
		const fetcher = fetchQuotaRef.current;
		if (!open || !fetcher) return;
		const now = Date.now();
		if (quotaRef.current !== null && now - lastQuotaFetchAtRef.current < 30_000) return;
		let cancelled = false;
		if (quotaRef.current === null) setQuotaLoading(true);
		void fetcher()
			.then(v => {
				if (!cancelled) {
					lastQuotaFetchAtRef.current = Date.now();
					setQuota(v);
					setQuotaLoaded(true);
				}
			})
			.catch(() => {
				if (!cancelled) {
					if (quotaRef.current === null) setQuota(null);
					setQuotaLoaded(true);
				}
			})
			.finally(() => {
				if (!cancelled) setQuotaLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [open]);

	const handleHoverEnter = useCallback((): void => {
		clearHoverTimer();
		if (open) return;
		hoverTimerRef.current = setTimeout(() => {
			hoverTimerRef.current = null;
			setHovered(true);
		}, 140);
	}, [clearHoverTimer, open]);

	const handleHoverLeave = useCallback((): void => {
		clearHoverTimer();
		if (pinned) return;
		hoverTimerRef.current = setTimeout(() => {
			hoverTimerRef.current = null;
			setHovered(false);
		}, 180);
	}, [clearHoverTimer, pinned]);

	const handleClick = useCallback((): void => {
		clearHoverTimer();
		if (pinned) {
			setPinned(false);
			setHovered(false);
		} else {
			setPinned(true);
		}
	}, [clearHoverTimer, pinned]);

	const isQuotaOnly = mode === "quota";
	const thresholdTokens = threshold?.thresholdTokens ?? null;
	const quotaPeak = maxQuotaPercent(quota);
	const pct = isQuotaOnly ? (quotaPeak ?? 0) : (percent ?? 0);
	// Ring benchmark (issue #42): a configured soft cap is the operative
	// limit — compaction fires AT the threshold, so the arc/tone fill
	// against it (a 300K cap on a 1M window must read full-yellow at 300K,
	// not 28%). The popover keeps the physical-window rows so the true
	// capacity is never hidden.
	const effPct =
		!isQuotaOnly && thresholdTokens != null && thresholdTokens > 0 && tokens != null
			? (tokens / thresholdTokens) * 100
			: pct;
	// The arc clamps at 100% (a full ring), but the displayed numbers keep
	// the REAL value: a big-window model switched to a small one can exceed
	// its window, and showing "100%" would hide the overflow (TUI shows the
	// true "123.4%/200K" + error color).
	const clamped = Math.min(100, Math.max(0, effPct));
	const tone = isQuotaOnly
		? quotaPeak == null
			? "idle"
			: clamped >= 85
				? "danger"
				: clamped >= 50
					? "warn"
					: "ok"
		: clamped >= 90
			? "danger"
			: clamped >= 70
				? "warn"
				: "ok";
	const color =
		tone === "danger"
			? "var(--color-danger)"
			: tone === "warn"
				? "var(--color-warning)"
				: tone === "idle"
					? "var(--color-accent)"
					: "var(--color-ok)";
	const radius = 8;
	const circumference = 2 * Math.PI * radius;
	// Keep a crisp resting arc glint when non-zero (or in idle quota mode)
	// so the ring reads immediately as an interactive gauge on dark glass.
	const visualPct =
		isQuotaOnly && quotaPeak == null ? 28 : clamped > 0 ? Math.max(clamped, 4) : tokens != null && tokens > 0 ? 4 : 0;
	const dash = (visualPct / 100) * circumference;
	const ringLabel = isQuotaOnly
		? quotaPeak != null
			? `${t("general.subscriptionUsage")} · ${Math.round(quotaPeak)}%`
			: t("general.subscriptionUsage")
		: `${t("general.contextUsage")} · ${Math.round(effPct)}%`;
	// Liquid-glass ring (user 2026-09-29): the RING ITSELF is the material —
	// a thicker arc carrying a tone-gradient stroke + a soft chromatic glow,
	// over a frosted track. The button around it stays a bare hit target, not
	// a glass icon (that reading was the earlier miss).
	const gradId = `ctx-ring-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
	const strokeWidth = 3.4;

	return (
		<div
			className="gui-context-ring"
			data-context-ring="true"
			data-ring-mode={mode}
			ref={anchorRef}
			onMouseEnter={handleHoverEnter}
			onMouseLeave={handleHoverLeave}
		>
			<button
				type="button"
				className="gui-context-ring-btn"
				title={ringLabel}
				aria-label={ringLabel}
				aria-expanded={open}
				onClick={handleClick}
			>
				<svg width="20" height="20" viewBox="0 0 20 20" className="gui-context-ring-svg">
					<defs>
						<linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
							<stop offset="0%" stopColor={`color-mix(in srgb, ${color} 45%, white)`} />
							<stop offset="100%" stopColor={color} />
						</linearGradient>
					</defs>
					{/* Frosted glass track: two hairlines (rim + inner wash) read
					 *  as material without a filled disc behind the hole. */}
					<circle
						cx="10"
						cy="10"
						r={radius}
						fill="none"
						stroke="color-mix(in oklab, var(--color-text) 16%, transparent)"
						strokeWidth={strokeWidth}
					/>
					<circle
						cx="10"
						cy="10"
						r={radius}
						fill="none"
						stroke={`url(#${gradId})`}
						strokeWidth={strokeWidth}
						strokeLinecap="round"
						strokeDasharray={`${dash} ${circumference - dash}`}
						transform="rotate(-90 10 10)"
						className="gui-context-ring-arc"
						style={{ "--ring-glow": `color-mix(in srgb, ${color} 60%, transparent)` } as CSSProperties}
					/>
				</svg>
			</button>
			{renderMenu(
				<div
					className="gui-context-pop"
					data-context-pop="true"
					role="tooltip"
					onMouseEnter={handleHoverEnter}
					onMouseLeave={handleHoverLeave}
				>
					{!isQuotaOnly && (
						<>
							<div className="gui-context-pop-title">{t("general.contextUsage")}</div>
							<div className="gui-context-pop-row">
								<span>{t("general.used")}</span>
								<span className="gui-context-pop-val">
									{tokens != null ? <SlidingNumber value={tokens} format={formatTokenCount} /> : "—"}
								</span>
							</div>
							<div className="gui-context-pop-row">
								<span>{t("general.window")}</span>
								<span className="gui-context-pop-val">
									{contextWindow != null ? (
										<SlidingNumber value={contextWindow} format={formatTokenCount} />
									) : (
										"—"
									)}
								</span>
							</div>
							<div className="gui-context-pop-row">
								<span>{t("general.utilization")}</span>
								<span className="gui-context-pop-val" style={{ color }}>
									<SlidingNumber value={Math.round(effPct)} />%
								</span>
							</div>
							{anchored === false && (
								<div className="gui-context-pop-note" data-context-estimated="true">
									{t("general.contextEstimated")}
								</div>
							)}
							{/* Prompt-cache hit rate + session spend (issue #8, TUI
							 *  `cache_hit` status-line parity). A silent cache miss
							 *  otherwise just reads as "the model got slower and more
							 *  expensive" with nothing to look at. */}
							{usage?.cacheHitRate != null && (
								<div className="gui-context-pop-row">
									<span>{t("general.cacheHit")}</span>
									<span className="gui-context-pop-val">{usage.cacheHitRate.toFixed(1)}%</span>
								</div>
							)}
							{usage != null && usage.cost > 0 && (
								<div className="gui-context-pop-row">
									<span>{t("general.sessionSpend")}</span>
									<span className="gui-context-pop-val">{formatSpend(usage.cost)}</span>
								</div>
							)}
							{/* Compaction spend is real billed cost that the transcript never
							 * shows, so the total alone would read as "the model got
							 * expensive" with nothing to point at. */}
							{usage?.offTranscriptCost?.compaction != null && usage.offTranscriptCost.compaction > 0 && (
								<div className="gui-context-pop-row">
									<span>{t("general.compactionSpend")}</span>
									<span className="gui-context-pop-val">
										{formatSpend(usage.offTranscriptCost.compaction)}
									</span>
								</div>
							)}
							{usage != null && usage.cacheRead > 0 && (
								<div className="gui-context-pop-note">
									{t("general.cacheReadTokens")} {formatTokenCount(usage.cacheRead)}
								</div>
							)}
							{pct > 100 && (
								<div className="gui-context-pop-note" style={{ color: "var(--color-danger)" }}>
									{t("general.contextOverWindow")} — {t("general.overWindowCompact.info")}
								</div>
							)}
							{/* Adjustment follows the readings: the slider is a control, not
							 * another usage row, and the section hairline keeps it apart
							 * from the snapcompact/quota diagnostics below. */}
							{threshold && onThresholdChange && (
								<AutoCompactThresholdControl
									view={threshold}
									busy={thresholdBusy}
									error={thresholdError}
									onChange={onThresholdChange}
									onReset={onThresholdReset ?? (() => {})}
									onSwitchToPercent={onThresholdSwitchToPercent ?? (() => {})}
								/>
							)}
							{snapcompact && (
								<div className="gui-context-pop-snap">
									<div className="gui-context-pop-row">
										<span>{t("context.snapcompactSavings")}</span>
										<span className="gui-context-pop-val">
											{snapcompact.visionCapable ? `~${formatTokenCount(snapcompact.savedTokens)}` : "—"}
										</span>
									</div>
									{!snapcompact.visionCapable ? (
										<div className="gui-context-pop-note">{t("context.modelDoesNotSupport")}</div>
									) : (
										<>
											{snapcompact.systemPrompt && (
												<div className="gui-context-pop-note">
													{snapcompact.systemPrompt.applied
														? t("context.systemPromptImagedTextWithTextWithFramesWithSaved", {
																text: formatTokenCount(snapcompact.systemPrompt.textTokens),
																frames: String(snapcompact.systemPrompt.frames),
																saved: formatTokenCount(snapcompact.systemPrompt.savedTokens),
															})
														: t("context.systemPromptStaysTextWithReason", {
																reason: t(
																	snapcompact.systemPrompt.reason === "empty"
																		? "context.reasonEmpty"
																		: snapcompact.systemPrompt.reason === "margin"
																			? "context.reasonInsufficientSavings"
																			: "context.reasonImageBudget",
																),
															})}
												</div>
											)}
											{snapcompact.toolResults && snapcompact.toolResults.swapped > 0 && (
												<div className="gui-context-pop-note">
													{t("context.toolResultsImagedWithImagedWithSaved", {
														imaged: String(snapcompact.toolResults.swapped),
														saved: formatTokenCount(snapcompact.toolResults.savedTokens),
													})}
												</div>
											)}
										</>
									)}
								</div>
							)}
						</>
					)}
					{quotaLoading ? (
						<div
							className={
								isQuotaOnly ? "gui-context-pop-quota gui-context-pop-quota--solo" : "gui-context-pop-quota"
							}
						>
							<div className="gui-context-pop-quota-title">{t("general.subscriptionUsage")}</div>
							<div className="gui-context-pop-note">…</div>
						</div>
					) : quota && quota.providers.length > 0 ? (
						<div
							className={
								isQuotaOnly ? "gui-context-pop-quota gui-context-pop-quota--solo" : "gui-context-pop-quota"
							}
						>
							<div className="gui-context-pop-quota-title">{t("general.subscriptionUsage")}</div>
							{quota.providers.map(provider => (
								<div key={provider.provider} className="gui-context-pop-provider">
									<div className="gui-context-pop-provider-name">{provider.provider}</div>
									{provider.windows.map((win, wi) => {
										const avg =
											win.cells.reduce((sum, cell) => sum + cell.usedPercent, 0) /
											Math.max(1, win.cells.length);
										const cols = `${win.cells.map(() => "minmax(0, 1fr)").join(" ")} 44px`;
										const resetsIn = win.cells.find(cell => cell.resetsIn)?.resetsIn;
										return (
											<div key={`${win.label}|${wi}`} className="gui-context-pop-window">
												<div className="gui-context-pop-window-label">
													{win.label}
													{resetsIn ? ` · resets in ${resetsIn}` : ""}
												</div>
												<div className="gui-context-pop-cols" style={{ gridTemplateColumns: cols }}>
													{win.cells.slice(0, 4).map((cell, ci) => (
														<div
															key={`${provider.provider}|${wi}|${ci}:${cell.cred}`}
															className="gui-context-pop-cell"
															title={cell.cred}
														>
															<div className="gui-context-pop-cell-label">{cell.cred}</div>
															<div className="gui-usage-bar-track">
																<div
																	className={`gui-usage-bar gui-context-quota-bar ${quotaTone(cell.usedPercent)}`}
																	style={
																		{
																			width: `${Math.min(100, Math.max(0, cell.usedPercent))}%`,
																			"--quota-bar-delay": `${ci * 40}ms`,
																		} as CSSProperties
																	}
																/>
															</div>
															<div className="gui-context-pop-cell-pct">
																{Math.round(cell.usedPercent)}%
															</div>
														</div>
													))}
													<div className="gui-context-pop-cell gui-context-pop-cell--total">
														<div className="gui-context-pop-cell-label">{t("general.total")}</div>
														<div className="gui-usage-bar-track">
															<div
																className={`gui-usage-bar gui-context-quota-bar ${quotaTone(avg)}`}
																style={
																	{
																		width: `${Math.min(100, Math.max(0, avg))}%`,
																		"--quota-bar-delay": `${Math.min(win.cells.length, 4) * 40}ms`,
																	} as CSSProperties
																}
															/>
														</div>
														<div className="gui-context-pop-cell-pct">{Math.round(avg)}%</div>
													</div>
												</div>
											</div>
										);
									})}
								</div>
							))}
						</div>
					) : isQuotaOnly && quotaLoaded ? (
						<div className="gui-context-pop-quota gui-context-pop-quota--solo">
							<div className="gui-context-pop-quota-title">{t("general.subscriptionUsage")}</div>
							<div className="gui-context-pop-note">{t("general.noSubscriptionUsageReported")}</div>
						</div>
					) : null}
					{!isQuotaOnly && onCompact && (
						<button
							type="button"
							className={`gui-context-pop-action${compactFailed ? " gui-context-pop-action--danger" : ""}`}
							onClick={onCompact}
							disabled={compacting}
							title={compactFailed ? t("composer.compactionFailed") : t("composer.compactContext")}
							aria-label={t("composer.compactContext")}
						>
							<Icon name="collapse-vertical" className="h-3.5 w-3.5" />
							<span>{compacting ? t("composer.compacting") : t("composer.compactContext")}</span>
						</button>
					)}
				</div>,
			)}
		</div>
	);
}
