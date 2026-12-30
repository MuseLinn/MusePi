/**
 * A list of scheduled tasks, shared by the room's pane, a bot's manage pages,
 * and a bot's settings dialog.
 *
 * All surfaces answer the same question — "which routines are attached to this
 * thing, and when do they run?" — and they differ only in how the set is chosen:
 * a room's is its members', a bot's is its own. Consolidating here in
 * client-core lets desktop and peer sheets render one implementation without
 * reverse-layer imports.
 */
import { ChevronDown, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { useId, useState } from "react";
import { t } from "../../i18n/index.js";

/** One routine as these surfaces show it. */
export interface RoutineView {
	id: string;
	name: string;
	enabled: boolean;
	nextRunAt?: number;
	lastRunAt?: number;
	lastStatus?: string;
}

/**
 * The bot a task belongs to, read from `target` with `create.botId` and the
 * legacy `botId` field as fallbacks.
 */
export function ownerOf(task: Record<string, unknown>): string {
	const target = task.target as { kind?: unknown; sessionId?: unknown } | undefined;
	if (target?.kind === "session" && typeof target.sessionId === "string") {
		return target.sessionId.startsWith("bot:") ? target.sessionId.slice("bot:".length) : "";
	}
	const create = task.create as { botId?: unknown } | undefined;
	if (typeof create?.botId === "string" && create.botId.trim()) return create.botId.trim();
	return typeof task.botId === "string" ? task.botId.trim() : "";
}

/**
 * The routines a set of owners has.
 *
 * Ownership is the bot that runs the task, never the folder it stores: a bot may
 * work in a real project folder other bots share, so a folder match would claim
 * tasks that are not this room's (or this bot's).
 */
export function routinesFor(tasks: readonly Record<string, unknown>[], ownerIds: readonly string[]): RoutineView[] {
	const owners = new Set(ownerIds);
	const routines: RoutineView[] = [];
	for (const task of tasks) {
		const botId = ownerOf(task);
		if (!botId || !owners.has(botId)) continue;
		const state = (task.state ?? {}) as { nextRunAt?: unknown; lastRunAt?: unknown; lastStatus?: unknown };
		const id = typeof task.id === "string" ? task.id : "";
		const rawName = typeof task.name === "string" ? task.name : "";
		routines.push({
			id,
			name: rawName || id,
			enabled: task.enabled !== false,
			nextRunAt: typeof state.nextRunAt === "number" ? state.nextRunAt : undefined,
			lastRunAt: typeof state.lastRunAt === "number" ? state.lastRunAt : undefined,
			lastStatus: typeof state.lastStatus === "string" ? state.lastStatus : undefined,
		});
	}
	return routines;
}

/** `MM-DD HH:mm`, the same shape the task center prints. */
export function formatNextRun(ms: number | undefined): string {
	if (!ms) return "";
	const date = new Date(ms);
	const pad = (value: number): string => String(value).padStart(2, "0");
	return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The new-routine jump every surface that knows its owner draws the same way. */
function NewRoutineButton({ onNew }: { onNew(): void }): ReactNode {
	return (
		<button
			type="button"
			className="gui-btn gui-btn--small gui-room-settings-routine-new"
			data-routine-new=""
			onClick={onNew}
		>
			+ {t("agents.botRoutinesNew")}
		</button>
	);
}

/** The list, with its own empty line. No heading: the caller owns the label. */
export function RoutineList({
	routines,
	emptyHint,
	onToggle,
	onRunNow,
	onNew,
	busy = false,
}: {
	routines: readonly RoutineView[];
	emptyHint: string;
	/** Pause or resume one routine. Omitted → the list is read-only. */
	onToggle?(routine: RoutineView, enabled: boolean): void;
	/** Run one routine now. Omitted → no run action is drawn. */
	onRunNow?(routine: RoutineView): void;
	/** Jump to the task centre's editor to create one. */
	onNew?(): void;
	/** A write is in flight: disable the controls rather than dropping clicks. */
	busy?: boolean;
}): ReactNode {
	if (routines.length === 0) {
		return (
			<>
				<span className="gui-room-settings-hint">{emptyHint}</span>
				{onNew ? (
					<div className="gui-room-settings-routines-head">
						<NewRoutineButton onNew={onNew} />
					</div>
				) : null}
			</>
		);
	}
	return (
		<div>
			{onNew ? (
				<div className="gui-room-settings-routines-head">
					<NewRoutineButton onNew={onNew} />
				</div>
			) : null}
			<div className="gui-room-settings-routines" role="list">
				{routines.map(routine => (
					<div key={routine.id} role="listitem" className="gui-room-settings-routine" data-routine-id={routine.id}>
						<span className="gui-room-settings-routine-name" data-enabled={routine.enabled ? "true" : "false"}>
							{routine.name}
						</span>
						<span className="gui-room-settings-routine-when">
							{routine.enabled ? formatNextRun(routine.nextRunAt) : t("agents.groupRoutinesPaused")}
						</span>
						{onToggle || onRunNow ? (
							<span className="gui-room-settings-routine-actions">
								{onRunNow ? (
									<button
										type="button"
										className="gui-room-settings-routine-action"
										data-routine-action="run"
										disabled={busy}
										title={t("agents.groupRoutinesRunNow")}
										aria-label={t("agents.groupRoutinesRunNow")}
										onClick={() => onRunNow(routine)}
									>
										<svg viewBox="0 0 24 24" aria-hidden="true">
											<path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86A1 1 0 0 0 8 5.14z" />
										</svg>
									</button>
								) : null}
								{onToggle ? (
									<button
										type="button"
										role="switch"
										className="gui-room-settings-routine-action"
										data-routine-action="toggle"
										data-enabled={routine.enabled ? "true" : "false"}
										aria-checked={routine.enabled}
										disabled={busy}
										title={routine.enabled ? t("agents.groupRoutinesPause") : t("agents.groupRoutinesResume")}
										aria-label={
											routine.enabled ? t("agents.groupRoutinesPause") : t("agents.groupRoutinesResume")
										}
										onClick={() => onToggle(routine, !routine.enabled)}
									>
										<span className="gui-room-settings-routine-knob" aria-hidden="true" />
									</button>
								) : null}
							</span>
						) : null}
					</div>
				))}
			</div>
		</div>
	);
}

/** Collapsible scheduled-tasks header + expandable RoutineList for the Bot Hub. */
export function CollapsibleRoutinesSummary({
	routines,
	loading = false,
	failed = false,
	defaultExpanded = false,
	busy = false,
	onToggle,
	onRunNow,
	onNew,
	onOpenAll,
	onRetry,
}: {
	routines: readonly RoutineView[];
	loading?: boolean;
	failed?: boolean;
	defaultExpanded?: boolean;
	busy?: boolean;
	onToggle?(routine: RoutineView, enabled: boolean): void;
	onRunNow?(routine: RoutineView): void;
	onNew?(): void;
	onOpenAll?(): void;
	onRetry?(): void;
}): ReactNode {
	const [expanded, setExpanded] = useState(defaultExpanded);
	const bodyId = useId();
	const count = routines.length;
	const summaryLabel = loading
		? t("agents.botRoutinesLoading")
		: failed
			? t("agents.botRoutinesLoadFailed")
			: count === 0
				? t("agents.botHubScheduledEmpty")
				: count === 1
					? t("agents.botHubScheduledCountOne")
					: t("agents.botHubScheduledCount", { count });

	return (
		<div className="bm-hub-routines-block" data-bot-hub-routines="">
			<button
				type="button"
				className="bm-hub-routines-toggle"
				data-bot-hub-routines-toggle=""
				aria-expanded={expanded}
				aria-controls={bodyId}
				aria-label={expanded ? t("agents.botHubScheduledCollapse") : t("agents.botHubScheduledExpand")}
				onClick={() => setExpanded(prev => !prev)}
			>
				<span>{summaryLabel}</span>
				<ChevronDown size={16} aria-hidden className="bm-hub-routines-chev" />
			</button>
			{expanded ? (
				<div id={bodyId} className="bm-hub-routines-card bm-page" data-bot-hub-routines-body="">
					<RoutineList
						routines={routines}
						emptyHint={failed ? t("agents.botRoutinesLoadFailed") : t("agents.botRoutinesEmpty")}
						busy={busy}
						onNew={onNew}
						onToggle={onToggle}
						onRunNow={onRunNow}
					/>
					{failed && onRetry ? (
						<div className="bm-hub-routines-footer">
							<button type="button" className="bm-hub-link-btn" onClick={onRetry}>
								{t("settings.retry")}
							</button>
						</div>
					) : null}
					{onOpenAll ? (
						<div className="bm-hub-routines-footer">
							<button
								type="button"
								className="bm-hub-link-btn"
								data-bot-hub-routines-manage=""
								onClick={onOpenAll}
							>
								<span>{t("agents.botHubManageRoutines")}</span>
								<ChevronRight size={14} aria-hidden />
							</button>
						</div>
					) : null}
				</div>
			) : null}
		</div>
	);
}
