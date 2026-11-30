/**
 * A read-only list of scheduled tasks, shared by the room's pane and a bot's
 * settings.
 *
 * Both surfaces answer the same question — "which routines are attached to this
 * thing, and when do they run?" — and they differ only in how the set is chosen:
 * a room's is its members', a bot's is its own. Two copies of the rendering
 * would drift in exactly the places that are easy to miss (the paused state, the
 * time format), so the list is one component and the selection is a function.
 *
 * Nothing here edits. The task center owns that; a second editor over one store
 * is how two surfaces start disagreeing about what is in it.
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
		const botId = typeof task.botId === "string" ? task.botId : "";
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

/** The list, with its own empty line. No heading: the caller owns the label. */
export function RoutineList({
	routines,
	emptyHint,
}: {
	routines: readonly RoutineView[];
	emptyHint: string;
}): ReactNode {
	if (routines.length === 0) return <span className="gui-room-settings-hint">{emptyHint}</span>;
	return (
		<div className="gui-room-settings-routines" role="list">
			{routines.map(routine => (
				<div key={routine.id} role="listitem" className="gui-room-settings-routine" data-routine-id={routine.id}>
					<span className="gui-room-settings-routine-name" data-enabled={routine.enabled ? "true" : "false"}>
						{routine.name}
					</span>
					<span className="gui-room-settings-routine-when">
						{routine.enabled ? formatNextRun(routine.nextRunAt) : t("agents.groupRoutinesPaused")}
					</span>
				</div>
			))}
		</div>
	);
}
