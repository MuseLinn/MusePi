/**
 * A finished scheduled run, as a notification-center note.
 *
 * The task center already learns that a run settled (`crons.changed` → poll),
 * and the note is built from that same payload — no second source, no second
 * fetch. What this module adds is the *shape*: a note that says which routine
 * ran, what it said, and which conversation to open, instead of the generic
 * "completion" toast whose title is a template and whose dedupe key is shared
 * by every session in the app.
 *
 * The reference centre's cron note carries the job's name as its title and the
 * job's stored result as its body, groups by job, and links back to the run.
 * Those four facts are what make a routine's history readable later; a note
 * without them reads as "something finished", which is what we had.
 */

export type ScheduledRunStatus = "success" | "error" | "running" | string;

export interface ScheduledRunNoteInput {
	taskId: string;
	/** The task's own name. Falls back to `fallbackTitle` when it has none. */
	taskName?: string;
	/** The run's own id: two runs of one task are two notes, not one replaced. */
	runId: string;
	status: ScheduledRunStatus;
	error?: string;
	/** What the run last said, as the daemon recorded it. */
	summary?: string;
	/** The conversation the run landed in, when the daemon reported one. */
	sessionId?: string;
	fallbackTitle: string;
	/** Shown when a successful run recorded no text of its own. */
	fallbackBody: string;
}

export interface ScheduledRunNote {
	kind: "success" | "error";
	title: string;
	message: string;
	details?: string;
	origin: "cron";
	channel: "cron";
	/** Notes from one routine collapse into one deck, as a job's history does. */
	group: string;
	/** Unique per run: a note is that run, so a later run must not overwrite it. */
	dedupeKey: string;
	sessionId?: string;
	/** The task's own id, so the detail can open it in the task center. */
	meta: Readonly<Record<string, string>>;
}

/**
 * Build the note for one settled run.
 *
 * A failed run's body is the failure, because that is the thing a reader has
 * to act on; whatever the run had said by then becomes the technical detail
 * rather than being dropped. A successful run's body is what it said, and a
 * run that said nothing (a turn ending on a tool call) gets the caller's own
 * sentence rather than an empty card.
 */
export function scheduledRunNote(run: ScheduledRunNoteInput): ScheduledRunNote {
	const title = run.taskName?.trim() || run.fallbackTitle;
	const failed = run.status === "error";
	const said = run.summary?.trim();
	const body = failed ? run.error?.trim() || run.fallbackBody : said || run.fallbackBody;
	const note: ScheduledRunNote = {
		kind: failed ? "error" : "success",
		title,
		message: body,
		origin: "cron",
		channel: "cron",
		group: `cron:${run.taskId}`,
		dedupeKey: `cron:${run.taskId}:${run.runId}`,
		// The task, not just its name: a reader who wants the schedule, its next
		// run or its history needs the id to open it, and the group string is a
		// deck identity rather than an address.
		meta: { taskId: run.taskId },
	};
	// A failure keeps what the run managed to say: the error names what broke,
	// the text names what it was doing when it broke.
	if (failed && said && said !== body) note.details = said;
	if (run.sessionId) note.sessionId = run.sessionId;
	return note;
}

/** Whether a run is worth a note at all. A run still in flight has no outcome,
 *  and re-noting a run already announced would turn the feed into a ticker. */
export function isSettledRun(status: ScheduledRunStatus): boolean {
	return status === "success" || status === "error";
}
