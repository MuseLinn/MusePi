import { t } from "@musepi/client-core";
import { formatTokenCount } from "@musepi/client-core/src/lib/format-tokens";
import { SlidingNumber } from "@musepi/client-core/src/lib/sliding-number";
import { CountUp } from "@musepi/client-core/src/widgets/count-up";
import {
	AutoCompactThresholdControl,
	type CompactionThresholdView,
} from "@musepi/client-ui-composer/src/composer/auto-compact-threshold";
import { Icon, useFloatingMenu } from "@musepi/client-ui-primitives";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useId, useState } from "react";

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

/**
 * Context-window usage ring (kimi-code-web / openchamber parity): a
 * conic-gradient donut showing the live session's context percentage,
 * colored by utilization (ok / warn / danger). Hovering or focusing it
 * opens a popover with the exact token breakdown — and, when the caller
 * supplies `onCompact`, a compact-context action right in the card.
 */
export function ContextRing({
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
	const [open, setOpen] = useState(false);
	const [quota, setQuota] = useState<UsageQuotaView | null>(null);
	const [quotaLoading, setQuotaLoading] = useState(false);
	const { anchorRef, renderMenu } = useFloatingMenu(open, setOpen);
	useEffect(() => {
		onOpenChange?.(open);
	}, [open, onOpenChange]);
	useEffect(() => {
		// Close when the data disappears (session gone).
		if (percent == null) setOpen(false);
	}, [percent]);
	// Subscription quota is fetched lazily on first popover open (the
	// provider call is a network round-trip — don't pay it on mount).
	useEffect(() => {
		if (!open || !fetchQuota) return;
		let cancelled = false;
		setQuotaLoading(true);
		void fetchQuota()
			.then(v => {
				if (!cancelled) setQuota(v);
			})
			.catch(() => {
				if (!cancelled) setQuota(null);
			})
			.finally(() => {
				if (!cancelled) setQuotaLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [open, fetchQuota]);

	const thresholdTokens = threshold?.thresholdTokens ?? null;
	const pct = percent ?? 0;
	// Ring benchmark (issue #42): a configured soft cap is the operative
	// limit — compaction fires AT the threshold, so the arc/tone fill
	// against it (a 300K cap on a 1M window must read full-yellow at 300K,
	// not 28%). The popover keeps the physical-window rows so the true
	// capacity is never hidden.
	const effPct =
		thresholdTokens != null && thresholdTokens > 0 && tokens != null ? (tokens / thresholdTokens) * 100 : pct;
	// The arc clamps at 100% (a full ring), but the displayed numbers keep
	// the REAL value: a big-window model switched to a small one can exceed
	// its window, and showing "100%" would hide the overflow (TUI shows the
	// true "123.4%/200K" + error color).
	const clamped = Math.min(100, Math.max(0, effPct));
	const tone = clamped >= 90 ? "danger" : clamped >= 70 ? "warn" : "ok";
	const color =
		tone === "danger" ? "var(--color-danger)" : tone === "warn" ? "var(--color-warning)" : "var(--color-ok)";
	const radius = 8;
	const circumference = 2 * Math.PI * radius;
	const dash = (clamped / 100) * circumference;
	// Liquid-glass ring (user 2026-09-29): the RING ITSELF is the material —
	// a thicker arc carrying a tone-gradient stroke + a soft chromatic glow,
	// over a frosted track. The button around it stays a bare hit target, not
	// a glass icon (that reading was the earlier miss).
	const gradId = `ctx-ring-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
	const strokeWidth = 3.4;

	return (
		<div className="gui-context-ring" ref={anchorRef}>
			<button
				type="button"
				className="gui-context-ring-btn"
				title={`${t("general.contextUsage")} · ${Math.round(effPct)}%`}
				aria-label={`${t("general.contextUsage")} · ${Math.round(effPct)}%`}
				aria-expanded={open}
				onClick={() => setOpen(v => !v)}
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
						stroke="color-mix(in oklab, var(--color-text) 13%, transparent)"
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
				<div className="gui-context-pop" role="tooltip">
					<div className="gui-context-pop-title">{t("general.contextUsage")}</div>
					<div className="gui-context-pop-row">
						<span>{t("general.used")}</span>
						<span className="gui-context-pop-val">
							{tokens != null ? <CountUp value={tokens} format={formatTokenCount} /> : "—"}
						</span>
					</div>
					<div className="gui-context-pop-row">
						<span>{t("general.window")}</span>
						<span className="gui-context-pop-val">
							{contextWindow != null ? <CountUp value={contextWindow} format={formatTokenCount} /> : "—"}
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
							<span className="gui-context-pop-val">{formatSpend(usage.offTranscriptCost.compaction)}</span>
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
					{quotaLoading ? (
						<div className="gui-context-pop-quota">
							<div className="gui-context-pop-quota-title">{t("general.subscriptionUsage")}</div>
							<div className="gui-context-pop-note">…</div>
						</div>
					) : quota && quota.providers.length > 0 ? (
						<div className="gui-context-pop-quota">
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
																	className={`gui-usage-bar ${quotaTone(cell.usedPercent)}`}
																	style={{ width: `${Math.min(100, Math.max(0, cell.usedPercent))}%` }}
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
																className={`gui-usage-bar ${quotaTone(avg)}`}
																style={{ width: `${Math.min(100, Math.max(0, avg))}%` }}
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
					) : null}
					{onCompact && (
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
