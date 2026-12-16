/**
 * A list of scheduled tasks, shared by the room's pane and a bot's settings.
 *
 * Both surfaces answer the same question — "which routines are attached to this
 * thing, and when do they run?" — and they differ only in how the set is chosen:
 * a room's is its members', a bot's is its own. Two copies of the rendering
 * would drift in exactly the places that are easy to miss (the paused state, the
 * time format), so the list is one component and the selection is a function.
 *
 * The room's pane can also PAUSE and RUN a routine, because both are one-click
 * facts about a routine this screen already lists — sending the person to the
 * task centre to toggle a switch they can see here is the trip that makes them
 * stop using either place. Editing the task itself (schedule, prompt, target)
 * still belongs to the task centre: two editors over one record is how two
 * surfaces start disagreeing about what is in it. A caller that passes no
 * actions therefore gets a strictly read-only list.
 */
import { t } from "@musepi/client-core";
import type { ReactNode } from "react";

/** One routine as these surfaces show it. */
export interface RoutineView {
	id: string;
	name: string;
	enabled: boolean;
	nextRunAt?: number;
}

/**
 * The bot a task belongs to, read from `target` with the legacy field as a
 * fallback.
 *
 * A task's destination is what makes it a bot's routine: `{ kind: "session",
 * sessionId: "bot:<id>" }` is the bot case, and an older record still spells the
 * same thing as `botId`. Both are read here so a migrated task does not silently
 * leave the room's list, which is the failure mode a field rename invites.
 */
export function ownerOf(task: Record<string, unknown>): string {
	const target = task.target as { kind?: unknown; sessionId?: unknown } | undefined;
	if (target?.kind === "session" && typeof target.sessionId === "string") {
		// Only the `bot:` form names a bot. A task pinned to an ordinary session is
		// that session's work, not a bot's routine — rooms and bot settings ask
		// "whose work is this", and a plain conversation answers "nobody's bot".
		return target.sessionId.startsWith("bot:") ? target.sessionId.slice("bot:".length) : "";
	}
	// A bot-surface "new routine" lands in the task center with the bot chosen
	// as the destination conversation: `create.botId` (the shape the daemon's
	// own targetBotIdOf reads first). Without this read the routine ran on the
	// bot but vanished from the bot's own routines list and settings pane.
	const create = task.create as { botId?: unknown } | undefined;
	if (typeof create?.botId === "string" && create.botId.trim()) return create.botId.trim();
	return typeof task.botId === "string" ? task.botId.trim() : "";
}

/**
 * The routines a set of owners has.
 *
 * Ownership is the bot that runs the task, never the folder it stores: a bot may
 * work in a real project folder other bots share, so a folder match would claim
 * tasks that are not this room's (or this bot's). A task with no owner belongs
 * to nobody here — it is a plain scheduled session.
 */
export function routinesFor(tasks: readonly Record<string, unknown>[], ownerIds: readonly string[]): RoutineView[] {
	const owners = new Set(ownerIds);
	const routines: RoutineView[] = [];
	for (const task of tasks) {
		const botId = ownerOf(task);
		if (!botId || !owners.has(botId)) continue;
		const state = (task.state ?? {}) as { nextRunAt?: unknown };
		routines.push({
			id: typeof task.id === "string" ? task.id : "",
			name: typeof task.name === "string" ? task.name : "",
			enabled: task.enabled !== false,
			nextRunAt: typeof state.nextRunAt === "number" ? state.nextRunAt : undefined,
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

/** The new-routine jump every surface that knows its owner draws the same
 *  way: text button, full label (no icon font dependency in shared code). */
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
	/** Jump to the task centre's editor to create one. Omitted → no entry —
	 *  surfaces that do not know their owner (a room) draw none. */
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
						{/* The actions are siblings of the text, not a trailing column:
						 *  the name must keep the full width it had when this list was
						 *  read-only, or a long task name starts truncating the moment
						 *  the controls appear. */}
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
										{/* A play triangle, inlined: a compiled plugin cannot render
										 *  the host's icon components. */}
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
