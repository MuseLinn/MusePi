/**
 * The trace body: one turn's steps, grouped the way the turn actually ran.
 *
 * Presentational only — no dialog shell. The host wraps it (the desktop uses its
 * `DialogFrame`), which keeps this in the shared client where the mobile surface
 * and the future bot lane can reuse it without reaching for a desktop component.
 *
 * Three hierarchy decisions, each answering something the first version got
 * wrong:
 *
 * 1. **A turn total, then a split.** Four equal numbers have no reader. The
 *    span is stated once, and one bar shows how much of it the tools took, how
 *    much the model took, and how much belongs to neither (queueing, waiting on
 *    a person). The remainder is drawn as empty track, never filled in.
 * 2. **Rounds, not a flat alternation.** A model request and the tool calls it
 *    fired are one unit of work; interleaving them flat makes the eye re-scan
 *    every line. Each request opens a round, its tools sit under it, and a
 *    hairline separates rounds.
 * 3. **Magnitude, not a wall-clock axis.** Steps inside one turn differ by
 *    thousands of times (23ms next to 5 minutes), so an absolute axis renders
 *    every bar as an invisible sliver. Bars are scaled to the turn's longest
 *    step instead, which is the question people actually ask: which one ate the
 *    time. Position-in-time stays in the data for a future timeline view.
 *
 * Failures are never colour-only: the row carries the word as well.
 */

import { useScrollShadow } from "@musepi/client-ui-primitives";
import { Brain, ChevronRight, CircleAlert, Terminal, X } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useMemo, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import { fmtDuration } from "../../lib/format.js";
import { Segmented, type SegmentedOption } from "../shell/Segmented";
import type { TraceStep, TraceSubStep, TurnTrace } from "./turn-trace";

export type TraceViewMode = "timeline" | "ranking";

/** `12.5k` / `1.2M`: tokens at a glance, never a full seven-digit number. */
function compactTokens(value: number): string {
	if (value < 1_000) return String(value);
	if (value < 1_000_000) return `${(value / 1_000).toFixed(value < 10_000 ? 1 : 0)}k`;
	return `${(value / 1_000_000).toFixed(1)}M`;
}

function fmtCost(value: number): string {
	if (!Number.isFinite(value) || value <= 0) return "—";
	return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`;
}

/**
 * A duration whose value is known to be incomplete: "0ms" for a turn whose tools
 * recorded nothing reads as "the tools took no time", which is the opposite of
 * the truth. Untimed steps make the number a floor, so it says so ("44.1s+"),
 * and a total with no timed step at all says "untimed" instead of a zero.
 */
function durationStat(ms: number, untimed: number): string {
	if (untimed === 0) return fmtDuration(ms);
	if (ms === 0) return t("transcript.traceUnTimed");
	return `${fmtDuration(ms)}+`;
}

/** A request and the work it set off. Tools that ran before any request keep a
 *  lead round of their own rather than being dropped. */
interface TraceRound {
	key: string;
	model?: TraceStep;
	tools: TraceStep[];
}

function groupRounds(steps: readonly TraceStep[]): TraceRound[] {
	const rounds: TraceRound[] = [];
	let current: TraceRound | null = null;
	for (const step of steps) {
		if (step.kind === "model") {
			current = { key: `${step.id}:round`, model: step, tools: [] };
			rounds.push(current);
			continue;
		}
		if (current === null) {
			current = { key: `lead:${step.id}`, tools: [] };
			rounds.push(current);
		}
		current.tools.push(step);
	}
	return rounds;
}

/** The model id without its routing group: `group/deepseek-v4.1-flash` reads as
 *  `deepseek-v4.1-flash`, which is the part a person recognises. */
function shortModel(model: string): string {
	const slashed = model.split("/");
	return slashed[slashed.length - 1] ?? model;
}

function ToolGlyph({ kind }: { kind: TraceStep["kind"] }): ReactNode {
	return kind === "model" ? (
		<Brain size={12} aria-hidden="true" className="tr-trace-glyph" />
	) : (
		<Terminal size={12} aria-hidden="true" className="tr-trace-glyph" />
	);
}

function SubRow({
	child,
	maxMs,
	view,
	spanMs,
	parentOffsetPct,
	parentWidthPct,
}: {
	child: TraceSubStep;
	maxMs: number;
	view: TraceViewMode;
	spanMs: number;
	parentOffsetPct: number;
	parentWidthPct: number;
}): ReactNode {
	const barStyle: CSSProperties =
		view === "timeline"
			? {
					insetInlineStart: `${parentOffsetPct}%`,
					width: `${Math.min(Math.max(0.8, parentWidthPct), Math.max(0.8, (child.durationMs / spanMs) * 100))}%`,
				}
			: {
					insetInlineStart: "0%",
					width: `${Math.max(2, Math.min(100, (child.durationMs / maxMs) * 100))}%`,
				};
	return (
		<li className="tr-trace-row tr-trace-row--sub" data-kind="subagent" data-status={child.status}>
			<span className="tr-trace-lead" aria-hidden="true">
				<ChevronRight size={11} className="tr-trace-sub-mark" />
			</span>
			<span className="tr-trace-main">
				<span className="tr-trace-name" title={child.detail ?? child.label}>
					{child.label}
				</span>
				{child.tokens !== undefined && <span className="tr-trace-meta">{compactTokens(child.tokens)}</span>}
				{child.status === "error" && (
					<span className="tr-trace-failed">
						<CircleAlert size={11} aria-hidden="true" />
						{t("transcript.traceFailed")}
					</span>
				)}
			</span>
			<span className={`tr-trace-gauge${view === "timeline" ? " tr-trace-gauge--timeline" : ""}`} aria-hidden="true">
				<span className="tr-trace-gauge-fill tr-trace-gauge-fill--sub" style={barStyle} />
			</span>
			<span className="tr-trace-time">
				<span className="tr-trace-duration">{fmtDuration(child.durationMs)}</span>
			</span>
		</li>
	);
}

function StepRow({
	step,
	maxMs,
	turnStartedAt,
	view,
	modelLabel,
}: {
	step: TraceStep;
	maxMs: number;
	turnStartedAt: number;
	view: TraceViewMode;
	/** Shown instead of the model id: the round names it once, and a repeated
	 *  id five times down the list is noise, not information. */
	modelLabel?: string;
}): ReactNode {
	const isModel = step.kind === "model";
	const failed = step.status === "error";
	const startOffsetMs = Math.max(0, step.startedAt - turnStartedAt);
	const endOffsetMs = step.durationMs === undefined ? null : startOffsetMs + step.durationMs;
	const offsetPct = Math.min(Math.max(0, step.offsetPct), 99.2);
	const timelineWidth = Math.min(100 - offsetPct, Math.max(0.8, step.widthPct));
	const rankingWidth = step.durationMs === undefined ? 2 : Math.max(2, Math.min(100, (step.durationMs / maxMs) * 100));
	const barStyle: CSSProperties =
		view === "timeline"
			? { insetInlineStart: `${offsetPct}%`, width: `${timelineWidth}%` }
			: { insetInlineStart: "0%", width: `${rankingWidth}%` };
	const durationText = step.durationMs === undefined ? t("transcript.traceUnTimed") : fmtDuration(step.durationMs);
	const timeTitle =
		endOffsetMs === null
			? `+${fmtDuration(startOffsetMs)} · ${durationText}`
			: `+${fmtDuration(startOffsetMs)} → +${fmtDuration(endOffsetMs)} · ${durationText}`;
	return (
		<li
			className={`tr-trace-row${isModel ? " tr-trace-row--model" : ""}`}
			data-kind={step.kind}
			data-status={step.status}
		>
			<span className="tr-trace-lead" aria-hidden="true">
				<ToolGlyph kind={step.kind} />
			</span>
			<span className="tr-trace-main">
				<span className="tr-trace-name" title={isModel ? step.label : (step.detail ?? step.label)}>
					{isModel ? (modelLabel ?? shortModel(step.label)) : step.label}
				</span>
				{!isModel && step.detail !== undefined && step.detail !== step.label && (
					<span className="tr-trace-detail" title={step.detail}>
						{step.detail}
					</span>
				)}
				{failed && (
					<span className="tr-trace-failed">
						<CircleAlert size={11} aria-hidden="true" />
						{t("transcript.traceFailed")}
					</span>
				)}
				{step.running && <span className="tr-trace-running">{t("transcript.traceLive")}</span>}
				{isModel && step.tokens !== undefined && (
					<span className="tr-trace-meta">
						{compactTokens(step.tokens.input)} ↓ / {compactTokens(step.tokens.output)} ↑
					</span>
				)}
			</span>
			<span
				className={`tr-trace-gauge${view === "timeline" ? " tr-trace-gauge--timeline" : ""}`}
				title={timeTitle}
				aria-hidden="true"
			>
				<span
					className={`tr-trace-gauge-fill${failed ? " tr-trace-gauge-fill--failed" : ""}`}
					data-running={step.running ? "true" : undefined}
					style={barStyle}
				/>
			</span>
			<span className="tr-trace-time" title={timeTitle}>
				<span className="tr-trace-duration" data-running={step.running ? "true" : undefined}>
					{durationText}
				</span>
				<span className="tr-trace-offset">{`+${fmtDuration(startOffsetMs)}`}</span>
			</span>
		</li>
	);
}

export function TurnTracePanel({
	trace,
	className,
	defaultView = "timeline",
	onClose,
}: {
	trace: TurnTrace;
	className?: string;
	/** Initial visualization mode: true waterfall timeline or duration ranking. */
	defaultView?: TraceViewMode;
	/** Close the host dialog; the host passes it so the formal header can own
	 *  the close affordance (presentational-only hosts may omit it). */
	onClose?(): void;
}): ReactNode {
	const { totals } = trace;
	const [view, setView] = useState<TraceViewMode>(defaultView);
	const scrollRef = useRef<HTMLDivElement | null>(null);
	// Shared scroll-edge feather: data-top/bottom-scroll drive the mask in
	// transcript.css, only while content really continues past that edge.
	useScrollShadow(scrollRef);
	const viewOptions = useMemo<readonly SegmentedOption<TraceViewMode>[]>(
		() => [
			{ value: "timeline", label: t("transcript.traceViewTimeline") },
			{ value: "ranking", label: t("transcript.traceViewRanking") },
		],
		[],
	);
	const untimedOf = (kind: TraceStep["kind"]): number =>
		trace.steps.filter(step => step.kind === kind && step.durationMs === undefined).length;

	const spanMs = Math.max(1, trace.endedAt - trace.startedAt);
	// Shares of the TURN, not of the timed total: the leftover is queueing and
	// waiting on a person, and hiding it would overstate the two known parts.
	// The two measured parts are clamped so they can never add up to a bar
	// that claims more time than the turn had.
	const rawTool = (totals.toolMs / spanMs) * 100;
	const rawModel = (totals.modelMs / spanMs) * 100;
	const overfill = rawTool + rawModel > 100 ? 100 / (rawTool + rawModel) : 1;
	const toolShare = rawTool * overfill;
	const modelShare = rawModel * overfill;
	const restShare = Math.max(0, 100 - toolShare - modelShare);
	// A big remainder is real information (queueing, waiting on a person); a
	// sliver is rounding. Only the former earns a legend entry.
	const showRest = restShare >= 5;
	const maxMs = Math.max(
		1,
		...trace.steps.map(step => step.durationMs ?? 0),
		...trace.steps.flatMap(step => (step.children ?? []).map(child => child.durationMs)),
	);
	const rounds = groupRounds(trace.steps);
	// The model is worth naming when it CHANGES (a mid-turn switch is real
	// information); repeating the same id on every round is not. Computed in a
	// pass, not inline, so rendering stays free of side effects.
	const modelLabels = new Map<string, string>();
	let previousModel: string | null = null;
	for (const round of rounds) {
		if (round.model === undefined) continue;
		modelLabels.set(
			round.key,
			round.model.label === previousModel ? t("transcript.traceRequest") : shortModel(round.model.label),
		);
		previousModel = round.model.label;
	}
	const rankedSteps = useMemo(() => {
		const ordered = [...trace.steps];
		ordered.sort((a, b) => {
			if (a.durationMs === undefined && b.durationMs === undefined) return a.startedAt - b.startedAt;
			if (a.durationMs === undefined) return 1;
			if (b.durationMs === undefined) return -1;
			return b.durationMs - a.durationMs || a.startedAt - b.startedAt;
		});
		return ordered;
	}, [trace.steps]);
	const modelStepCount = trace.steps.filter(step => step.kind === "model").length;
	const toolStepCount = trace.steps.filter(step => step.kind === "tool").length;
	const failedSteps = Math.max(
		totals.failed,
		trace.steps.reduce(
			(count, step) =>
				count +
				(step.status === "error" ? 1 : 0) +
				(step.children ?? []).filter(child => child.status === "error").length,
			0,
		),
	);
	const durationLabel = fmtDuration(trace.endedAt - trace.startedAt);

	return (
		<div
			className={`tr-trace${className ? ` ${className}` : ""}`}
			data-live={trace.live ? "true" : undefined}
			data-view={view}
		>
			{/* Formal dialog header (W466): icon + visible title + live badge,
			 *  timeline/ranking switch, and the dialog-owning host's close button.
			 *  DialogFrame itself only carries the accessible label. */}
			<header className="tr-trace-head">
				<div className="tr-trace-title">
					<span className="tr-trace-title-icon" aria-hidden="true">
						<Brain size={15} />
					</span>
					<span className="tr-trace-title-name">{t("transcript.traceTitle")}</span>
					{trace.live && <span className="tr-trace-live">{t("transcript.traceLive")}</span>}
				</div>
				<div className="tr-trace-head-actions">
					<Segmented<TraceViewMode>
						value={view}
						options={viewOptions}
						onChange={setView}
						ariaLabel={t("transcript.traceViewModeAria")}
						className="gui-seg--compact tr-trace-view-switch"
					/>
					{onClose !== undefined && (
						<button
							type="button"
							className="tr-trace-close"
							onClick={onClose}
							aria-label={t("settings.close")}
							title={t("settings.close")}
						>
							<X size={16} aria-hidden="true" />
						</button>
					)}
				</div>
			</header>

			{/* Six-cell summary strip: duration, cost, tokens, AI steps, tool
			 *  calls, errors. Every value is text; the error cell adds an icon and
			 *  danger tone only when it is non-zero. */}
			<div className="tr-trace-stats" role="group" aria-label={t("transcript.traceTitle")}>
				<div className="tr-trace-stat">
					<span className="tr-trace-stat-label">{t("transcript.traceDuration")}</span>
					<span className="tr-trace-stat-value tr-trace-hero-total">{durationLabel}</span>
				</div>
				<div className="tr-trace-stat">
					<span className="tr-trace-stat-label">{t("transcript.traceCost")}</span>
					<span className="tr-trace-stat-value">{fmtCost(totals.cost)}</span>
				</div>
				<div className="tr-trace-stat">
					<span className="tr-trace-stat-label">{t("transcript.traceTokens")}</span>
					<span className="tr-trace-stat-value tr-trace-meta">
						{compactTokens(totals.input)} ↓ / {compactTokens(totals.output)} ↑
					</span>
				</div>
				<div className="tr-trace-stat">
					<span className="tr-trace-stat-label">{t("transcript.traceSteps")}</span>
					<span className="tr-trace-stat-value">{modelStepCount}</span>
				</div>
				<div className="tr-trace-stat">
					<span className="tr-trace-stat-label">{t("transcript.traceTools")}</span>
					<span className="tr-trace-stat-value">{toolStepCount}</span>
				</div>
				<div
					className={`tr-trace-stat${failedSteps > 0 ? " tr-trace-stat--danger" : ""}`}
					data-tone={failedSteps > 0 ? "danger" : "neutral"}
				>
					<span className="tr-trace-stat-label">{t("transcript.traceErrors")}</span>
					<span className="tr-trace-stat-value">
						{failedSteps > 0 && <CircleAlert size={12} aria-hidden="true" />}
						{failedSteps}
					</span>
				</div>
			</div>

			<div
				ref={scrollRef}
				className="tr-trace-scroll"
				tabIndex={0}
				role="region"
				aria-label={t("transcript.traceTitle")}
			>
				<div className="tr-trace-scroll-inner">
					<div className="tr-trace-hero">
						<div className="tr-trace-split" aria-hidden="true">
							<span className="tr-trace-split-tools" style={{ width: `${toolShare}%` }} />
							<span className="tr-trace-split-model" style={{ width: `${modelShare}%` }} />
							{showRest && <span className="tr-trace-split-rest" style={{ width: `${restShare}%` }} />}
						</div>
						<div className="tr-trace-legend">
							<span className="tr-trace-legend-tools">
								<span className="tr-trace-legend-dot" aria-hidden="true" />
								{t("transcript.traceToolTime")} {durationStat(totals.toolMs, untimedOf("tool"))}
							</span>
							<span className="tr-trace-legend-model">
								<span className="tr-trace-legend-dot" aria-hidden="true" />
								{t("transcript.traceModelTime")} {durationStat(totals.modelMs, untimedOf("model"))}
							</span>
							{showRest && (
								<span className="tr-trace-legend-rest">
									<span className="tr-trace-legend-dot" aria-hidden="true" />
									{t("transcript.traceRestTime")} {fmtDuration(spanMs - totals.toolMs - totals.modelMs)}
								</span>
							)}
						</div>
					</div>

					{view === "timeline" ? (
						<>
							<div className="tr-trace-axis" aria-hidden="true">
								<span className="tr-trace-axis-spacer" />
								<span className="tr-trace-axis-spacer" />
								<span className="tr-trace-axis-ticks">
									<span>0s</span>
									<span>{fmtDuration(spanMs / 2)}</span>
									<span>{fmtDuration(spanMs)}</span>
								</span>
								<span className="tr-trace-axis-spacer" />
							</div>
							<ol className="tr-trace-list">
								{rounds.map((round, index) => (
									<li key={round.key} className="tr-trace-round" data-first={index === 0 ? "true" : undefined}>
										{round.model !== undefined && (
											<StepRow
												step={round.model}
												maxMs={maxMs}
												turnStartedAt={trace.startedAt}
												view="timeline"
												modelLabel={modelLabels.get(round.key)}
											/>
										)}
										{round.tools.length > 0 && (
											<ol className="tr-trace-tools">
												{round.tools.map((step, stepIndex) => (
													<StepRow
														key={`${step.id}:${stepIndex}`}
														step={step}
														maxMs={maxMs}
														turnStartedAt={trace.startedAt}
														view="timeline"
													/>
												))}
												{round.tools.flatMap((step, stepIndex) =>
													(step.children ?? []).map((child, childIndex) => (
														<SubRow
															key={`${step.id}:sub:${child.id}:${childIndex}`}
															child={child}
															maxMs={maxMs}
															view="timeline"
															spanMs={spanMs}
															parentOffsetPct={step.offsetPct}
															parentWidthPct={step.widthPct}
														/>
													)),
												)}
											</ol>
										)}
									</li>
								))}
							</ol>
						</>
					) : (
						<ol className="tr-trace-list tr-trace-list--ranked">
							{rankedSteps.map((step, stepIndex) => (
								<StepRow
									key={`${step.id}:rank:${stepIndex}`}
									step={step}
									maxMs={maxMs}
									turnStartedAt={trace.startedAt}
									view="ranking"
								/>
							))}
						</ol>
					)}

					{(totals.untimedSteps > 0 || totals.failed > 0) && (
						<footer className="tr-trace-foot">
							{totals.failed > 0 && (
								<span className="tr-trace-note tr-trace-note--failed">
									<CircleAlert size={12} aria-hidden="true" />
									{t("transcript.traceFailedNote", { count: String(totals.failed) })}
								</span>
							)}
							{totals.untimedSteps > 0 && (
								<span className="tr-trace-note">
									{t("transcript.traceUntimedNote", { count: String(totals.untimedSteps) })}
								</span>
							)}
						</footer>
					)}
				</div>
			</div>
		</div>
	);
}
