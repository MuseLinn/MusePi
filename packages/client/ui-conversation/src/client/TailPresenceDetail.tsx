/**
 * Dual-mode body rendered inside the upward L2 liquid-glass `TailPresence` popover.
 *
 * Lives in `@musepi/client-ui-conversation` so `packages/client-core` stays free
 * of desktop/agent-panel coupling and the 1s `useWorkingNow` timer stays scoped
 * to the open popover rather than re-rendering the entire `ChatView`.
 */

import { fmtDuration, t } from "@musepi/client-core";
import type { HelperCardData } from "@musepi/client-core/src/components/HelperCard";
import {
	extractLiveSubCalls,
	livePhraseFor,
	phraseAt,
} from "@musepi/client-core/src/components/transcript/live-phrase";
import { collectTurnFiles } from "@musepi/client-core/src/components/transcript/turn-files.js";
import {
	buildTurnTrace,
	type TurnTrace,
	type TurnTraceTarget,
} from "@musepi/client-core/src/components/transcript/turn-trace";
import { useWorkingNow } from "@musepi/client-core/src/components/transcript/use-working-now";
import type { ActiveTool } from "@musepi/client-core/src/lib/session-store";
import { toolActivityKind } from "@musepi/client-core/src/lib/tool-activity";
import {
	type AgentSnapshot,
	BOT_HELPER_MAX_ACTIVE,
	type SessionEntry,
	type SubagentLifecyclePayload,
	type SubagentProgressPayload,
	type ToolCallContent,
	type ToolResultMessage,
} from "@musepi/pi-wire";
import { ArrowUpRight, Bot, ChevronRight, FileText, Search, Square, Terminal, Wrench } from "lucide-react";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";

/** Maximum recent step rows displayed in the Workbench popover. */
const MAX_RECENT_STEPS = 6;
/** Maximum active helpers surfaced inside the Bot popover. */
const MAX_BOT_HELPERS = 4;

interface RecentStepRow {
	id: string;
	name: string;
	label: string;
	running: boolean;
	isError?: boolean;
	durationMs?: number;
}

function firstLine(text: string): string {
	return text.split(/\r?\n/, 1)[0]?.trim() ?? "";
}

function stepDetailFromArgs(args: unknown): string | undefined {
	if (!args || typeof args !== "object") return undefined;
	const rec = args as Record<string, unknown>;
	for (const key of ["path", "file_path", "command", "query", "pattern", "url", "target", "title", "prompt"]) {
		const value = rec[key];
		if (typeof value === "string" && value.trim()) return value.trim().slice(0, 80);
	}
	return undefined;
}

function stepIcon(name: string): ReactNode {
	const kind = toolActivityKind(name);
	if (kind === "searching" || kind === "browsing") return <Search size={12} aria-hidden="true" />;
	if (kind === "reading" || kind === "writing") return <FileText size={12} aria-hidden="true" />;
	if (kind === "running-commands") return <Terminal size={12} aria-hidden="true" />;
	return <Wrench size={12} aria-hidden="true" />;
}

/** Collect the latest 5–6 steps for the active turn, piercing `run_code` `subCalls`. */
function collectRecentSteps(
	entries: readonly SessionEntry[],
	turnStartIdx: number,
	activeTools: readonly ActiveTool[],
): RecentStepRow[] {
	const steps: RecentStepRow[] = [];
	const seenResultIds = new Set<string>();
	const callArgs = new Map<string, unknown>();

	for (let i = Math.max(0, turnStartIdx); i < entries.length; i++) {
		const entry = entries[i];
		if (entry?.type !== "message") continue;
		const msg = entry.message;
		if (msg.role === "assistant") {
			for (const block of msg.content) {
				if (block.type === "toolCall") callArgs.set(block.id, block.arguments);
			}
			continue;
		}
		if (msg.role === "toolResult") {
			seenResultIds.add(msg.toolCallId);
			if (msg.toolName === "run_code") {
				const subs = extractLiveSubCalls({ partialResult: { details: msg.details } });
				if (subs.length > 0) {
					for (let s = 0; s < subs.length; s++) {
						const sub = subs[s]!;
						steps.push({
							id: `${msg.toolCallId}:sub:${s}`,
							name: sub.name,
							label: stepDetailFromArgs(sub.args) ?? sub.name,
							running: sub.running === true,
							isError: msg.isError,
						});
					}
					continue;
				}
			}
			steps.push({
				id: msg.toolCallId,
				name: msg.toolName,
				label: stepDetailFromArgs(callArgs.get(msg.toolCallId)) ?? msg.toolName,
				running: false,
				isError: msg.isError,
				...(typeof msg.durationMs === "number" ? { durationMs: msg.durationMs } : {}),
			});
		}
	}

	for (const tool of activeTools) {
		if (seenResultIds.has(tool.toolCallId)) continue;
		if (tool.toolName === "run_code") {
			const subs = extractLiveSubCalls({ partialResult: tool.partialResult });
			if (subs.length > 0) {
				for (let s = 0; s < subs.length; s++) {
					const sub = subs[s]!;
					steps.push({
						id: `${tool.toolCallId}:live:${s}`,
						name: sub.name,
						label: stepDetailFromArgs(sub.args) ?? sub.name,
						running: sub.running === true,
					});
				}
				continue;
			}
		}
		steps.push({
			id: tool.toolCallId,
			name: tool.toolName,
			label: tool.intent?.trim() || stepDetailFromArgs(tool.args) || tool.toolName,
			running: true,
		});
	}

	return steps.slice(-MAX_RECENT_STEPS);
}

/** Summarize changed files and line deltas inside the active turn via `collectTurnFiles`. */
function summarizeTurnChangedFiles(
	entries: readonly SessionEntry[],
	turnStartIdx: number,
): { count: number; added: number; removed: number } {
	const blocks: ToolCallContent[] = [];
	const results = new Map<string, ToolResultMessage>();
	for (let i = Math.max(0, turnStartIdx); i < entries.length; i++) {
		const entry = entries[i];
		if (entry?.type !== "message") continue;
		const msg = entry.message;
		if (msg.role === "assistant") {
			for (const block of msg.content) {
				if (block.type === "toolCall") blocks.push(block);
			}
		} else if (msg.role === "toolResult") {
			results.set(msg.toolCallId, msg);
		}
	}
	if (blocks.length === 0) return { count: 0, added: 0, removed: 0 };
	const files = collectTurnFiles(blocks, id => results.get(id));
	let added = 0;
	let removed = 0;
	for (const file of files) {
		added += file.added;
		removed += file.removed;
	}
	return { count: files.length, added, removed };
}

function compactTok(value: number): string {
	if (value < 1_000) return `${value} tok`;
	if (value < 1_000_000) return `${(value / 1_000).toFixed(value < 10_000 ? 1 : 0)}k tok`;
	return `${(value / 1_000_000).toFixed(1)}M tok`;
}

/** Active `task` subagents for the current session. */
export function activeSubagentsOf(
	agents: readonly AgentSnapshot[],
	lifecycle: ReadonlyMap<string, SubagentLifecyclePayload>,
): AgentSnapshot[] {
	return agents.filter(agent => {
		if (agent.kind !== "sub") return false;
		const life = lifecycle.get(agent.id);
		if (life && life.status !== "started") return false;
		return agent.status === "running" || life?.status === "started";
	});
}

export interface WorkbenchTailDetailProps {
	entries: readonly SessionEntry[];
	activeTools: ReadonlyMap<string, ActiveTool>;
	agents: readonly AgentSnapshot[];
	progress: ReadonlyMap<string, SubagentProgressPayload>;
	lifecycle: ReadonlyMap<string, SubagentLifecyclePayload>;
	turnStartIdx: number;
	turnStartMs: number;
	onOpenAgent?(id: string): void;
	onOpenTrace?(trace: TurnTrace, target?: TurnTraceTarget): void;
}

/**
 * Workbench mode popover content: live elapsed total, `.tr-trace-split` bar,
 * active `task` subagent rows, recent 5–6 steps (piercing `run_code` subCalls),
 * and changed-file summary with full trace entry.
 */
export function WorkbenchTailDetail({
	entries,
	activeTools,
	agents,
	progress,
	lifecycle,
	turnStartIdx,
	turnStartMs,
	onOpenAgent,
	onOpenTrace,
}: WorkbenchTailDetailProps): ReactNode {
	const now = useWorkingNow(true);
	const activeList = useMemo(() => [...activeTools.values()], [activeTools]);
	const liveTrace = useMemo(
		() =>
			buildTurnTrace(entries, turnStartIdx, entries.length - 1, {
				now,
				active: activeList,
			}),
		[entries, turnStartIdx, now, activeList],
	);
	const recentSteps = useMemo(
		() => collectRecentSteps(entries, turnStartIdx, activeList),
		[entries, turnStartIdx, activeList],
	);
	const activeSubs = useMemo(() => activeSubagentsOf(agents, lifecycle), [agents, lifecycle]);
	const fileSummary = useMemo(() => summarizeTurnChangedFiles(entries, turnStartIdx), [entries, turnStartIdx]);

	const elapsedMs = Math.max(0, now - turnStartMs);
	const spanMs = Math.max(1, liveTrace ? liveTrace.endedAt - liveTrace.startedAt : elapsedMs);
	const toolMs = liveTrace?.totals.toolMs ?? 0;
	const modelMs = liveTrace?.totals.modelMs ?? 0;
	const totalTokens = liveTrace ? liveTrace.totals.input + liveTrace.totals.output : 0;
	const toolPct = Math.min(100, Math.round((toolMs / spanMs) * 100));
	const modelPct = Math.min(100 - toolPct, Math.round((modelMs / spanMs) * 100));
	const restPct = Math.max(0, 100 - toolPct - modelPct);
	const maxStepMs = Math.max(1, ...recentSteps.map(step => step.durationMs ?? 0));

	return (
		<>
			<div className="presence-pop-head">
				<span className="presence-pop-head-left">
					<span className="presence-pop-title">{t("transcript.presenceDetailLabel")}</span>
					<span className="presence-pop-pill">{t("transcript.presenceTurnRunning")}</span>
				</span>
				<span className="presence-pop-timer">{fmtDuration(elapsedMs)}</span>
			</div>

			<div className="presence-pop-split">
				<div className="tr-trace-split" aria-hidden="true">
					<span className="tr-trace-split-tools" style={{ width: `${toolPct}%` }} />
					<span className="tr-trace-split-model" style={{ width: `${modelPct}%` }} />
					{restPct > 0 && <span className="tr-trace-split-rest" style={{ width: `${restPct}%` }} />}
				</div>
				<div className="presence-pop-legend">
					<span className="presence-pop-legend-item">
						<span className="presence-pop-dot presence-pop-dot--tools" aria-hidden="true" />
						{t("transcript.presenceSplitTools")} {fmtDuration(toolMs)}
					</span>
					<span className="presence-pop-legend-item">
						<span className="presence-pop-dot presence-pop-dot--model" aria-hidden="true" />
						{t("transcript.presenceSplitModel")} {fmtDuration(modelMs)}
					</span>
					{totalTokens > 0 && <span className="presence-pop-tokens">{compactTok(totalTokens)}</span>}
				</div>
			</div>

			{activeSubs.length > 0 && (
				<div className="presence-pop-section">
					<div className="presence-pop-label">{t("transcript.presenceSubagentsTitle")}</div>
					{activeSubs.map(sub => {
						const prog = progress.get(sub.id)?.progress;
						const subText = prog?.lastIntent ?? sub.agentName ?? "";
						return (
							<button
								key={sub.id}
								type="button"
								className="presence-pop-row"
								onClick={() => onOpenAgent?.(sub.id)}
							>
								<span className="presence-pop-icon">
									<Bot size={12} aria-hidden="true" />
								</span>
								<span className="presence-pop-main">
									<span className="presence-pop-name">{sub.displayName}</span>
									{subText ? <span className="presence-pop-sub">{subText}</span> : null}
								</span>
								<ChevronRight size={13} className="presence-pop-meta" aria-hidden="true" />
							</button>
						);
					})}
				</div>
			)}

			<div className="presence-pop-section">
				<div className="presence-pop-label">{t("transcript.presenceRecentSteps")}</div>
				{recentSteps.length === 0 ? (
					<div className="presence-pop-summary">{t("transcript.presenceNoStepsYet")}</div>
				) : (
					recentSteps.map(step => {
						const pct =
							step.durationMs !== undefined
								? Math.max(4, Math.min(100, (step.durationMs / maxStepMs) * 100))
								: step.running
									? 36
									: 4;
						return (
							<div key={step.id} className="presence-pop-row" data-status={step.isError ? "error" : "ok"}>
								<span className="presence-pop-icon">{stepIcon(step.name)}</span>
								<span className="presence-pop-main">
									<span className="presence-pop-name">{step.name}</span>
									{step.label && step.label !== step.name ? (
										<span className="presence-pop-sub">{step.label}</span>
									) : null}
								</span>
								<span className="presence-pop-gauge" aria-hidden="true">
									<span className="presence-pop-gauge-fill" style={{ width: `${pct}%` }} />
								</span>
								{step.durationMs !== undefined ? (
									<span className={`presence-pop-meta${step.running ? " presence-pop-meta--live" : ""}`}>
										{fmtDuration(step.durationMs)}
									</span>
								) : step.running ? (
									<span className="presence-pop-meta presence-pop-meta--live">{t("tools.helperRunning")}</span>
								) : null}
							</div>
						);
					})
				)}
			</div>

			<div className="presence-pop-foot">
				<span className="presence-pop-foot-meta">
					{fileSummary.count > 0 ? (
						<>
							{t("transcript.presenceFilesDelta", { count: String(fileSummary.count) })}
							{fileSummary.added > 0 ? (
								<span className="presence-pop-delta-add">{` +${fileSummary.added}`}</span>
							) : null}
							{fileSummary.removed > 0 ? (
								<span className="presence-pop-delta-del">{` −${fileSummary.removed}`}</span>
							) : null}
						</>
					) : (
						""
					)}
				</span>
				{liveTrace && onOpenTrace ? (
					<button
						type="button"
						className="presence-pop-action"
						onClick={() =>
							onOpenTrace(liveTrace, {
								startIdx: turnStartIdx,
								endIdx: entries.length - 1,
								live: true,
							})
						}
					>
						{t("transcript.presenceOpenFullTrace")} <ArrowUpRight size={12} aria-hidden="true" />
					</button>
				) : null}
			</div>
		</>
	);
}

export interface BotTailDetailProps {
	runningHelpers: readonly HelperCardData[];
	activeTools: ReadonlyMap<string, ActiveTool>;
	entries: readonly SessionEntry[];
	turnStartIdx: number;
	streaming: boolean;
	paused: boolean;
	approvals: number;
	readOnly?: boolean;
	onStopHelper?(helperId: string): Promise<void>;
	onOpenActivityPane?(): void;
}

/**
 * Bot mode popover content: warm, calm assistant phrasing with zero developer
 * trace bars or diff counts. Surfaces up to 4 active `run_subagent` helpers
 * with live progress and one-click stop, plus a single-line turn summary and
 * shortcut into the right-side Activity tab.
 */
export function BotTailDetail({
	runningHelpers,
	activeTools,
	entries,
	turnStartIdx,
	streaming,
	paused,
	approvals,
	readOnly = false,
	onStopHelper,
	onOpenActivityPane,
}: BotTailDetailProps): ReactNode {
	const [stoppingIds, setStoppingIds] = useState<ReadonlySet<string>>(new Set());
	const [stopError, setStopError] = useState<string | null>(null);

	const activeList = useMemo(() => [...activeTools.values()], [activeTools]);
	const newest = activeList[activeList.length - 1];
	const summaryPhrase = useMemo(() => {
		const live = livePhraseFor({
			working: true,
			streaming,
			approvals,
			paused,
			toolName: newest?.toolName ?? null,
			partialResult: newest?.partialResult,
		});
		return phraseAt(live.phrases, "bot-detail", 0) || t("transcript.presenceBotSummaryWorking");
	}, [streaming, approvals, paused, newest?.toolName, newest?.partialResult]);

	const completedSteps = useMemo(() => {
		let count = 0;
		for (let i = Math.max(0, turnStartIdx); i < entries.length; i++) {
			const entry = entries[i];
			if (entry?.type === "message" && entry.message.role === "toolResult") count += 1;
		}
		return count;
	}, [entries, turnStartIdx]);

	const handleStop = async (helperId: string): Promise<void> => {
		if (!onStopHelper || stoppingIds.has(helperId)) return;
		setStopError(null);
		setStoppingIds(prev => {
			const next = new Set(prev);
			next.add(helperId);
			return next;
		});
		try {
			await onStopHelper(helperId);
		} catch (error) {
			setStopError(error instanceof Error ? error.message : String(error));
		} finally {
			setStoppingIds(prev => {
				const next = new Set(prev);
				next.delete(helperId);
				return next;
			});
		}
	};

	const shownHelpers = runningHelpers.slice(0, MAX_BOT_HELPERS);

	return (
		<>
			{shownHelpers.length > 0 && (
				<div className="presence-pop-section">
					<div className="presence-pop-label-row">
						<span className="presence-pop-label">
							{t("transcript.presenceActiveHelpersHeader", {
								count: String(shownHelpers.length),
								max: String(BOT_HELPER_MAX_ACTIVE),
							})}
						</span>
						<span className="presence-pop-hint">{t("transcript.presenceHelpersHint")}</span>
					</div>
					{shownHelpers.map(helper => {
						const stopping = stoppingIds.has(helper.helperId);
						const detailLine = helper.progress?.trim() || firstLine(helper.task);
						return (
							<div key={helper.helperId} className="presence-pop-row" data-helper-id={helper.helperId}>
								<span className="presence-pop-pulse" aria-hidden="true" />
								<span className="presence-pop-main">
									<span className="presence-pop-name">{helper.name}</span>
									{detailLine ? <span className="presence-pop-sub">{detailLine}</span> : null}
								</span>
								{!readOnly && onStopHelper ? (
									<button
										type="button"
										className="presence-pop-stop"
										disabled={stopping}
										onClick={() => void handleStop(helper.helperId)}
									>
										<Square size={10} aria-hidden="true" />
										{stopping ? t("agents.botActivityStopping") : t("agents.botActivityStop")}
									</button>
								) : null}
							</div>
						);
					})}
					{stopError ? <div className="presence-pop-error">{stopError}</div> : null}
				</div>
			)}

			<div className="presence-pop-summary">
				{summaryPhrase}
				{completedSteps > 0
					? ` · ${t("transcript.presenceBotSummarySteps", { count: String(completedSteps) })}`
					: ""}
			</div>

			{onOpenActivityPane ? (
				<div className="presence-pop-foot">
					<button type="button" className="presence-pop-action" onClick={onOpenActivityPane}>
						{t("transcript.presenceOpenActivity")}
					</button>
				</div>
			) : null}
		</>
	);
}
