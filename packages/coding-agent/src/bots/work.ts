/**
 * Tracked delegations between bots: one file per delegation under
 * `<agentDir>/works/<id>.json`.
 *
 * `message_bot` is a plain message: ask waits, tell fires and forgets. A
 * delegation is a piece of work with a lifecycle — running, done with a
 * reply, failed, or cancelled by the bot that handed it out — and the caller
 * needs a reference it can check and cancel later instead of blocking its
 * whole turn on the answer. One file per delegation (not one shared list)
 * so two bots delegating at once never race a read-modify-write of the same
 * record; a status transition re-reads its own file and only moves forward
 * out of `running`, which is what makes a cancel racing a finish resolve to
 * exactly one outcome.
 */
import { randomBytes } from "node:crypto";
import { type Dirent, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, isEnoent, removeSyncWithRetries } from "@musepi/pi-utils";

type BotWorkStatus = "running" | "done" | "failed" | "cancelled" | "abandoned";

export interface BotWork {
	id: string;
	fromBotId: string;
	/** The delegating bot's conversation part at hand-out time. The automatic
	 *  result returns only to this same part; missing on legacy records, where
	 *  delivery falls back to the delegator's current session. */
	fromSessionId?: string;
	toBotId: string;
	task: string;
	context?: string;
	status: BotWorkStatus;
	reply?: string;
	error?: string;
	/** Atomic one-shot claim set when the terminal result was accepted for
	 *  auto-return to the delegator; a second claim never delivers again. */
	resultDeliveredAt?: number;
	/** Why the auto-return was skipped or failed (deleted bot/session,
	 *  archived part, send failure). Diagnostic only; the reply/error stays. */
	resultDeliveryError?: string;
	/** A blocking question the receiver asked back, and the delegator's answer. */
	question?: string;
	questionAnswer?: string;
	createdAt: number;
	updatedAt: number;
}

const WORK_ID_PATTERN = /^[A-Za-z0-9._-]+$/;

export function isValidWorkId(id: string): boolean {
	return WORK_ID_PATTERN.test(id) && !id.startsWith(".");
}

function worksDir(agentDir: string = getAgentDir()): string {
	return join(agentDir, "works");
}

function workPath(id: string, agentDir: string): string {
	if (!isValidWorkId(id)) throw new Error(`Invalid work id "${id}"`);
	return join(worksDir(agentDir), `${id}.json`);
}

/** The next short reference: the highest existing sequence +1, short random
 *  suffix against two delegations minted in the same instant. */
function mintWorkId(agentDir: string): string {
	let max = 0;
	try {
		for (const entry of readdirSync(worksDir(agentDir))) {
			const match = /^w(\d+)/i.exec(entry);
			if (match) max = Math.max(max, Number(match[1]));
		}
	} catch (error) {
		if (!isEnoent(error)) throw error;
	}
	return `w${max + 1}-${randomBytes(2).toString("hex")}`;
}

function readWorkFile(id: string, agentDir: string): BotWork | null {
	let raw: string;
	try {
		raw = readFileSync(workPath(id, agentDir), "utf8");
	} catch (error) {
		if (isEnoent(error)) return null;
		throw error;
	}
	try {
		const parsed = JSON.parse(raw) as Partial<BotWork>;
		if (typeof parsed.id !== "string" || typeof parsed.fromBotId !== "string" || typeof parsed.toBotId !== "string") {
			return null;
		}
		return parsed as BotWork;
	} catch {
		return null;
	}
}

function writeWorkFile(work: BotWork, agentDir: string): void {
	mkdirSync(worksDir(agentDir), { recursive: true });
	writeFileSync(workPath(work.id, agentDir), `${JSON.stringify(work, null, 2)}\n`, "utf8");
}

export function createBotWork(
	input: { fromBotId: string; fromSessionId?: string; toBotId: string; task: string; context?: string },
	agentDir: string = getAgentDir(),
	now: number = Date.now(),
): BotWork {
	const work: BotWork = {
		id: mintWorkId(agentDir),
		fromBotId: input.fromBotId,
		...(input.fromSessionId ? { fromSessionId: input.fromSessionId } : {}),
		toBotId: input.toBotId,
		task: input.task,
		...(input.context ? { context: input.context } : {}),
		status: "running",
		createdAt: now,
		updatedAt: now,
	};
	writeWorkFile(work, agentDir);
	return work;
}

export function readBotWork(id: string, agentDir: string = getAgentDir()): BotWork | null {
	return isValidWorkId(id) ? readWorkFile(id, agentDir) : null;
}

/** Every delegation, newest first. A corrupt file is skipped, never fatal:
 *  one broken record must not hide the rest of the team's work. */
/**
 * The running delegations one bot is WAITING ON: work it handed out that the
 * receiver has not handed back yet. Incoming work (`toBotId`) is something the
 * bot is doing, never a wait; settled records are history. Oldest first, so a
 * status line can take the first timestamp as when the wait began.
 */
export function waitingWorksOf(
	works: readonly BotWork[],
	botId: string,
): Array<{ workId: string; toBotId: string; since: number }> {
	return works
		.filter(work => work.fromBotId === botId && work.toBotId !== botId && work.status === "running")
		.map(work => ({ workId: work.id, toBotId: work.toBotId, since: work.createdAt }))
		.sort((a, b) => a.since - b.since);
}

export function listBotWorks(
	filter: { fromBotId?: string; toBotId?: string } = {},
	agentDir: string = getAgentDir(),
): BotWork[] {
	let entries: Dirent[];
	try {
		entries = readdirSync(worksDir(agentDir), { withFileTypes: true });
	} catch (error) {
		if (isEnoent(error)) return [];
		throw error;
	}
	const works: BotWork[] = [];
	for (const entry of entries) {
		if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
		const work = readWorkFile(entry.name.slice(0, -".json".length), agentDir);
		if (!work) continue;
		if (filter.fromBotId && work.fromBotId !== filter.fromBotId) continue;
		if (filter.toBotId && work.toBotId !== filter.toBotId) continue;
		works.push(work);
	}
	return works.sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * Delete every delegation record involving one bot (either side).
 *
 * A deleted bot's handed-out and handed-to work is history only the dead
 * could read: the records would otherwise sit in `works/` forever, still
 * answering `check_work` for a bot that no longer exists. Returns how many
 * records went.
 */
export function deleteBotWorks(botId: string, agentDir: string = getAgentDir()): number {
	const doomed = listBotWorks({}, agentDir).filter(work => work.fromBotId === botId || work.toBotId === botId);
	for (const work of doomed) {
		try {
			removeSyncWithRetries(workPath(work.id, agentDir));
		} catch {
			// One stuck file must not stop the rest of the scrub.
		}
	}
	return doomed.length;
}

/**
 * Merge a patch over one delegation's record. Status only ever moves OUT of
 * `running` through here (a cancelled work stays cancelled when its turn
 * later settles), except recording a question/answer on a still-running
 * work. Returns the stored record, or null when it does not exist.
 */
/**
 * Move an abandoned or failed work back to `running` for a fresh attempt.
 * The one sanctioned backward move, kept out of `updateBotWork` (whose
 * forward-only rule is what makes a cancel racing a finish resolve to one
 * outcome): resume is an explicit act by the delegator, never a side effect
 * of a settling turn. The previous error clears; task, context and the
 * question exchange stay on the record. Returns the stored record (status
 * unchanged when the work was not resumable), or null when it does not exist.
 */
export function resumeBotWork(id: string, agentDir: string = getAgentDir(), now: number = Date.now()): BotWork | null {
	const current = readBotWork(id, agentDir);
	if (!current) return null;
	if (current.status !== "abandoned" && current.status !== "failed") return current;
	const next: BotWork = { ...current, status: "running", updatedAt: now };
	delete next.error;
	// A resumed attempt produces a fresh terminal result, so its auto-return
	// may be claimed and delivered once more.
	delete next.resultDeliveredAt;
	delete next.resultDeliveryError;
	writeWorkFile(next, agentDir);
	return next;
}

export function updateBotWork(
	id: string,
	patch: Partial<
		Pick<
			BotWork,
			"status" | "reply" | "error" | "question" | "questionAnswer" | "resultDeliveredAt" | "resultDeliveryError"
		>
	>,
	agentDir: string = getAgentDir(),
	now: number = Date.now(),
): BotWork | null {
	const current = readBotWork(id, agentDir);
	if (!current) return null;
	if (current.status !== "running" && patch.status !== undefined && patch.status !== current.status) {
		return current;
	}
	const next: BotWork = { ...current, ...patch, updatedAt: now };
	writeWorkFile(next, agentDir);
	return next;
}

/**
 * Atomically claim the one automatic result delivery for a settled work.
 *
 * Synchronous read-check-write: two finishing turns (or a resend racing the
 * first) cannot both pass the claim. Cancelled/running/denied records never
 * claim; an already-claimed record returns `claimed: false` so the caller
 * does not enqueue a second turn.
 */
export function claimBotWorkResultDelivery(
	id: string,
	agentDir: string = getAgentDir(),
	now: number = Date.now(),
): { claimed: boolean; work: BotWork | null } {
	const current = readBotWork(id, agentDir);
	if (!current) return { claimed: false, work: null };
	if (current.status !== "done" && current.status !== "failed" && current.status !== "abandoned") {
		return { claimed: false, work: current };
	}
	if (current.resultDeliveredAt !== undefined) return { claimed: false, work: current };
	const next: BotWork = { ...current, resultDeliveredAt: now, updatedAt: now };
	delete next.resultDeliveryError;
	writeWorkFile(next, agentDir);
	return { claimed: true, work: next };
}
