import type { AgentSnapshot, SubagentLifecyclePayload, SubagentProgressPayload } from "@musepi/pi-wire";
import { Pause as PauseIconData, Play as PlayIconData } from "lucide";
import { ChevronLeft, ChevronRight, GitFork } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { t } from "../../i18n/index.js";
import { buildSwarmGraph, type SwarmGraphEdge, type SwarmGraphNode } from "./rail-tree";
import type { SwarmBoardMessage } from "./status";

const REPLAY_INTERVAL_MS = 900;
const NODE_RADIUS = 17;

export interface SwarmGraphTabProps {
	agents: readonly AgentSnapshot[];
	progress: ReadonlyMap<string, SubagentProgressPayload>;
	lifecycle: ReadonlyMap<string, SubagentLifecyclePayload>;
	messages: readonly SwarmBoardMessage[];
	selectedId: string | null;
	onSelectAgent(id: string | null): void;
	onOpenBoardSeq?(seq: number): void;
}

function nodeMonogram(label: string): string {
	const clean = label.trim();
	const parts = clean.split(/[\s_-]+/).filter(Boolean);
	if (parts.length >= 2) return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
	return clean.slice(0, 2).toUpperCase() || "AG";
}

function shortNodeLabel(label: string): string {
	const clean = label.trim();
	return clean.length > 14 ? `${clean.slice(0, 13)}…` : clean;
}

/**
 * Compute a smooth cubic Bezier curve between node centers clipped to node boundaries,
 * gently bowed sideways when opposite-direction edges coexist between the same pair.
 */
function edgePathGeometry(
	from: SwarmGraphNode,
	to: SwarmGraphNode,
	hasReverse: boolean,
): { d: string; midX: number; midY: number } {
	const dx = to.x - from.x;
	const dy = to.y - from.y;
	const dist = Math.hypot(dx, dy) || 1;
	const ux = dx / dist;
	const uy = dy / dist;

	// Start/end outside the node circle boundary so arrows never get buried.
	const padStart = NODE_RADIUS + 3;
	const padEnd = NODE_RADIUS + 7;
	const x1 = from.x + ux * padStart;
	const y1 = from.y + uy * padStart;
	const x2 = to.x - ux * padEnd;
	const y2 = to.y - uy * padEnd;

	// Perpendicular bow for readability when edges run horizontally or bidirectionally.
	const nx = -uy;
	const ny = ux;
	const bow = hasReverse ? 22 : Math.abs(dy) < 12 ? 20 : 0;
	const cx1 = (x1 + x2) / 2 + nx * bow;
	const cy1 = (y1 + y2) / 2 + ny * bow;
	const midX = 0.25 * x1 + 0.5 * cx1 + 0.25 * x2;
	const midY = 0.25 * y1 + 0.5 * cy1 + 0.25 * y2;

	return {
		d: `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx1.toFixed(1)} ${cy1.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`,
		midX,
		midY,
	};
}

function edgeStrokeWidth(edge: SwarmGraphEdge): number {
	if (edge.kind === "hierarchy") return 1.25;
	return Number(Math.min(4.5, 1.35 + Math.log2(1 + edge.weight) * 1.15).toFixed(2));
}

export function SwarmGraphTab(props: SwarmGraphTabProps): ReactNode {
	const { agents, progress, lifecycle, messages, selectedId, onSelectAgent, onOpenBoardSeq } = props;
	const markerPrefix = useId().replace(/:/g, "");
	const totalSteps = messages.length;

	// `null` tracks live head (`totalSteps`); a number pins timeline replay to that 1-based step.
	const [replayStep, setReplayStep] = useState<number | null>(null);
	const [playing, setPlaying] = useState(false);

	const effectiveStep = totalSteps === 0 ? 0 : replayStep === null ? totalSteps : Math.min(replayStep, totalSteps);
	const isAtLatest = totalSteps === 0 || effectiveStep >= totalSteps;

	// Stop playback automatically if messages shrink to empty or replay reaches the end.
	useEffect(() => {
		if (!playing) return;
		if (totalSteps <= 1) {
			setPlaying(false);
			return;
		}
		const timer = setInterval(() => {
			setReplayStep(prev => {
				const current = prev ?? totalSteps;
				if (current >= totalSteps) {
					setPlaying(false);
					return totalSteps;
				}
				const next = current + 1;
				if (next >= totalSteps) setPlaying(false);
				return next;
			});
		}, REPLAY_INTERVAL_MS);
		return () => clearInterval(timer);
	}, [playing, totalSteps]);

	const graph = useMemo(
		() =>
			buildSwarmGraph({
				agents,
				progress,
				lifecycle,
				messages,
				replayStep: totalSteps === 0 ? null : effectiveStep,
			}),
		[agents, progress, lifecycle, messages, totalSteps, effectiveStep],
	);

	const nodeById = useMemo(() => new Map(graph.nodes.map(n => [n.id, n])), [graph.nodes]);
	const agentIdSet = useMemo(() => new Set(agents.map(a => a.id)), [agents]);

	const directedPairSet = useMemo(() => {
		const set = new Set<string>();
		for (const edge of graph.edges) {
			if (edge.kind === "mention") set.add(`${edge.from}->${edge.to}`);
		}
		return set;
	}, [graph.edges]);

	const togglePlay = () => {
		if (totalSteps <= 1) return;
		if (playing) {
			setPlaying(false);
			return;
		}
		// Restart from step 1 when pressing Play at the end of the timeline.
		if (effectiveStep >= totalSteps) {
			setReplayStep(1);
		}
		setPlaying(true);
	};

	const stepPrev = () => {
		setPlaying(false);
		setReplayStep(Math.max(1, effectiveStep - 1));
	};

	const stepNext = () => {
		setPlaying(false);
		const next = Math.min(totalSteps, effectiveStep + 1);
		setReplayStep(next >= totalSteps ? null : next);
	};

	if (graph.nodes.length === 0) {
		return (
			<div className="ag-graph-empty">
				<GitFork size={18} className="ag-board-empty-icon" aria-hidden />
				<span>{t("agents.swarmGraphEmpty")}</span>
			</div>
		);
	}

	const mentionEdgeCount = graph.edges.filter(e => e.kind === "mention").length;
	const activeMsg = graph.activeStepMessage;

	return (
		<div className="ag-graph">
			<div className="ag-graph-canvas">
				<svg
					className="ag-graph-svg"
					viewBox={`0 0 ${graph.width} ${graph.height}`}
					role="img"
					aria-label={t("agents.swarmGraphLabel")}
				>
					<defs>
						<marker
							id={`${markerPrefix}-hier`}
							viewBox="0 0 8 8"
							refX="6.5"
							refY="4"
							markerWidth="6"
							markerHeight="6"
							orient="auto-start-reverse"
						>
							<path d="M 1 1.5 L 6.5 4 L 1 6.5 z" className="ag-graph-arrow ag-graph-arrow--hierarchy" />
						</marker>
						<marker
							id={`${markerPrefix}-mention`}
							viewBox="0 0 8 8"
							refX="6.5"
							refY="4"
							markerWidth="6"
							markerHeight="6"
							orient="auto-start-reverse"
						>
							<path d="M 1 1.5 L 6.5 4 L 1 6.5 z" className="ag-graph-arrow ag-graph-arrow--mention" />
						</marker>
						<marker
							id={`${markerPrefix}-active`}
							viewBox="0 0 8 8"
							refX="6.5"
							refY="4"
							markerWidth="6.5"
							markerHeight="6.5"
							orient="auto-start-reverse"
						>
							<path d="M 1 1.5 L 6.5 4 L 1 6.5 z" className="ag-graph-arrow ag-graph-arrow--active" />
						</marker>
					</defs>

					{/* Edges */}
					<g className="ag-graph-edges">
						{graph.edges.map(edge => {
							const from = nodeById.get(edge.from);
							const to = nodeById.get(edge.to);
							if (!from || !to) return null;
							const hasReverse = edge.kind === "mention" && directedPairSet.has(`${edge.to}->${edge.from}`);
							const geom = edgePathGeometry(from, to, hasReverse);
							const strokeW = edgeStrokeWidth(edge);
							const markerId = edge.activeAtStep
								? `${markerPrefix}-active`
								: edge.kind === "mention"
									? `${markerPrefix}-mention`
									: `${markerPrefix}-hier`;

							return (
								<g
									key={edge.id}
									data-edge-id={edge.id}
									data-edge-kind={edge.kind}
									data-edge-weight={edge.weight}
								>
									<path
										d={geom.d}
										fill="none"
										strokeWidth={strokeW}
										markerEnd={`url(#${markerId})`}
										className={`ag-graph-edge ag-graph-edge--${edge.kind}${edge.activeAtStep ? " ag-graph-edge--active" : ""}`}
									/>
									{edge.kind === "mention" && edge.weight > 1 ? (
										<g transform={`translate(${geom.midX.toFixed(1)}, ${geom.midY.toFixed(1)})`}>
											<circle r="8" className="ag-graph-weight-bg" />
											<text textAnchor="middle" dy="3.5" className="ag-graph-weight-text">
												{edge.weight}
											</text>
										</g>
									) : null}
								</g>
							);
						})}
					</g>

					{/* Nodes */}
					<g className="ag-graph-nodes">
						{graph.nodes.map(node => {
							const isSelected = selectedId === node.id;
							const isLive = node.phase === "working" || node.phase === "reviewing" || node.phase === "waiting";
							const selectable = agentIdSet.has(node.id);
							const activate = () => {
								if (selectable) onSelectAgent(isSelected ? null : node.id);
							};

							return (
								<g
									key={node.id}
									data-node-id={node.id}
									data-node-phase={node.phase}
									transform={`translate(${node.x}, ${node.y})`}
									className={`ag-graph-node ag-graph-node--${node.phase}${isSelected ? " ag-graph-node--selected" : ""}${node.activeAtStep ? " ag-graph-node--step" : ""}${selectable ? " ag-graph-node--clickable" : ""}`}
									role={selectable ? "button" : undefined}
									tabIndex={selectable ? 0 : undefined}
									aria-label={node.label}
									onClick={activate}
									onKeyDown={e => {
										if (e.key === "Enter" || e.key === " ") {
											e.preventDefault();
											activate();
										}
									}}
								>
									{/* Pure-CSS pulsing status ring for active nodes (zero background rAF). */}
									{isLive ? (
										<circle r={NODE_RADIUS + 4} className={`ag-graph-ring ag-graph-ring--${node.phase}`} />
									) : null}
									<circle r={NODE_RADIUS} className="ag-graph-node-circle" />
									<text textAnchor="middle" dy="4" className="ag-graph-node-glyph">
										{nodeMonogram(node.label)}
									</text>
									<text y={NODE_RADIUS + 14} textAnchor="middle" className="ag-graph-node-label">
										{shortNodeLabel(node.label)}
									</text>
								</g>
							);
						})}
					</g>
				</svg>

				<div className="ag-graph-meta">
					<span className="ag-graph-legend">
						<span className="ag-graph-legend-item">
							<span className="ag-graph-swatch ag-graph-swatch--hier" aria-hidden />
							{t("agents.swarmGraphLegendHierarchy")}
						</span>
						<span className="ag-graph-legend-item">
							<span className="ag-graph-swatch ag-graph-swatch--mention" aria-hidden />
							{t("agents.swarmGraphLegendMention")}
						</span>
					</span>
					<span className="ag-graph-counts">
						{t("agents.swarmGraphEdgesCount", { count: mentionEdgeCount || graph.edges.length })} ·{" "}
						{t("agents.swarmGraphMessagesCount", { count: totalSteps })}
					</span>
				</div>
			</div>

			{/* Interactive Timeline Replay Scrubber */}
			{totalSteps > 0 ? (
				<section className="ag-replay" aria-label={t("agents.swarmGraphReplay")}>
					<div className="ag-replay-head">
						<span className="ag-replay-title">{t("agents.swarmGraphReplay")}</span>
						<span className="ag-replay-step">
							{isAtLatest && !playing
								? `${t("agents.swarmGraphReplayStep", { current: effectiveStep, total: totalSteps })} · ${t("agents.swarmGraphReplayLive")}`
								: t("agents.swarmGraphReplayStep", { current: effectiveStep, total: totalSteps })}
						</span>
					</div>
					<div className="ag-replay-controls">
						<button
							type="button"
							className="ag-iconbtn ag-replay-btn"
							aria-label={t("agents.swarmGraphPrev")}
							disabled={effectiveStep <= 1}
							onClick={stepPrev}
						>
							<ChevronLeft size={14} aria-hidden />
						</button>
						<button
							type="button"
							className="ag-iconbtn ag-replay-btn ag-replay-btn--play"
							aria-label={playing ? t("agents.swarmGraphPause") : t("agents.swarmGraphPlay")}
							disabled={totalSteps <= 1}
							onClick={togglePlay}
						>
							<MorphIcon
								icon={playing ? PauseIconData : PlayIconData}
								size={13}
								spring="snappy"
								reducedMotion="user"
							/>
						</button>
						<button
							type="button"
							className="ag-iconbtn ag-replay-btn"
							aria-label={t("agents.swarmGraphNext")}
							disabled={effectiveStep >= totalSteps}
							onClick={stepNext}
						>
							<ChevronRight size={14} aria-hidden />
						</button>
						<input
							type="range"
							className="ag-replay-slider"
							aria-label={t("agents.swarmGraphReplay")}
							min={1}
							max={totalSteps}
							step={1}
							value={effectiveStep}
							onChange={e => {
								setPlaying(false);
								const next = Number.parseInt(e.target.value, 10);
								if (Number.isFinite(next)) {
									setReplayStep(next >= totalSteps ? null : next);
								}
							}}
						/>
					</div>
					{activeMsg ? (
						<div className="ag-replay-caption">
							<span className="ag-board-seq">#{activeMsg.seq}</span>
							<span className="ag-replay-sender">@{activeMsg.agent}</span>
							<span className="ag-replay-text" title={activeMsg.text}>
								{activeMsg.text}
							</span>
							{onOpenBoardSeq ? (
								<button type="button" className="ag-replay-jump" onClick={() => onOpenBoardSeq(activeMsg.seq)}>
									{t("agents.swarmGraphOpenPost")}
								</button>
							) : null}
						</div>
					) : null}
				</section>
			) : null}
		</div>
	);
}
