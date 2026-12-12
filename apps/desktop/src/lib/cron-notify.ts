/**
 * Which finished runs the reader has not been told about yet.
 *
 * The task center's poller already sees every run; the question is which ones
 * are news. A per-run set held in memory answers that only for the life of one
 * window — a run that finished while the app was closed was absorbed by the
 * first poll and never mentioned again. The mark is a timestamp instead,
 * persisted: anything that finished after it is news, whether the app was open
 * at the time or not.
 *
 * The first observation of a profile has no mark, and adopts what is already
 * there rather than replaying a backlog nobody asked for.
 */
import { isSettledRun } from "@musepi/client-core/src/lib/scheduled-note";

export interface CronRunRow {
	id: string;
	taskId: string;
	status: string;
	/** When the run settled. A run still in flight has none. */
	finishedAt?: number;
}

const SEEN_KEY = "musepi-cron-seen-at";
const EMPTY_TASKS: ReadonlySet<string> = new Set();

export function readCronSeenAt(): number | undefined {
	try {
		const raw = localStorage.getItem(SEEN_KEY);
		if (!raw) return undefined;
		const at = Number(raw);
		return Number.isFinite(at) ? at : undefined;
	} catch {
		return undefined;
	}
}

export function saveCronSeenAt(at: number): void {
	try {
		localStorage.setItem(SEEN_KEY, String(at));
	} catch {
		// storage unavailable: the mark stays in memory for this window
	}
}

/**
 * The runs to announce, oldest first.
 *
 * One run per task: several runs of one routine that landed between two polls
 * would stack into the same deck anyway, and only the newest still describes
 * what the routine says now. A silent task is skipped entirely — it runs in its
 * conversation and announces nothing.
 */
export function runsSince<T extends CronRunRow>(
	runs: readonly T[],
	seenAt: number,
	silentTasks: ReadonlySet<string> = EMPTY_TASKS,
): T[] {
	const newestByTask = new Map<string, T>();
	for (const run of runs) {
		if (silentTasks.has(run.taskId)) continue;
		if (!isSettledRun(run.status)) continue;
		const finished = run.finishedAt;
		if (typeof finished !== "number" || !Number.isFinite(finished) || finished <= seenAt) continue;
		const held = newestByTask.get(run.taskId);
		if (!held || (held.finishedAt ?? 0) < finished) newestByTask.set(run.taskId, run);
	}
	return [...newestByTask.values()].sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0));
}

/**
 * One poll's worth of news, and the mark to carry into the next poll.
 *
 * `seenAt` is undefined on the first observation of a profile: nothing is
 * announced, and the mark starts here. The mark is the observation time rather
 * than the newest run's `finishedAt`, so a run that settles between the
 * response and this line is still newer than the mark next time.
 */
export function observeCronRuns<T extends CronRunRow>(
	runs: readonly T[],
	seenAt: number | undefined,
	now: number,
	silentTasks: ReadonlySet<string> = EMPTY_TASKS,
): { fresh: T[]; mark: number } {
	if (seenAt === undefined) return { fresh: [], mark: now };
	return { fresh: runsSince(runs, seenAt, silentTasks), mark: now };
}
