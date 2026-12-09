/**
 * The unified wait, extracted from `ProcessTool` so `job_output` can reach it.
 *
 * It races three legs and returns on whichever settles first: a matching peer
 * message, a watched job settling, or the poll window elapsing (plus an abort).
 * That "either one, first to arrive" shape is the reason it cannot be split
 * into a message wait and a job wait — the whole point is that the caller does
 * not have to know which will come first.
 *
 * It used to be a private method reading `this.session`, `this.#messaging()` and
 * `this.#ownerId()`. Those are now explicit arguments: nothing here needs the
 * tool object, and both `hub` and `job_output` supply the same three things.
 */

import type { AgentToolResult, AgentToolUpdateCallback } from "@musepi/pi-agent-core";
import { IrcBus } from "../../irc/bus";
import type { AgentRegistry } from "../../registry/agent-registry";
import type { Settings } from "../../config/settings";
import type { ToolSession } from "..";
import {
	buildJobResult,
	noMatchingJobsResult,
	nothingToWaitForResult,
	resolvePollWindow,
	snapshotJobs,
	visibleJobs,
} from "./jobs";
import { drainPendingInbox, executeMessageWait, messageResult, normalizeIrcTimeoutMs } from "./messaging";
import type { CoordinationDetails } from "./types";

/** The three things the wait needs from the calling session's peer surface. */
export interface WaitMessagingDeps {
	registry: AgentRegistry;
	senderId: string;
	settings: Settings;
}

/** Parameters the wait reads; `hub`'s and `job_output`'s schemas both supply them. */
export interface WaitParams {
	ids?: string[];
	from?: string;
	timeoutMs?: number;
}

const PROGRESS_INTERVAL_MS = 500;

/**
 * Block until the FIRST of: a matching peer message, a watched job settling,
 * window expiry, or abort — never "when everything finishes"; the model
 * re-issues to keep waiting. With no job legs it degrades to a pure message
 * wait; with no messaging it is exactly the old job poll.
 */
export async function executeWait(
	session: ToolSession,
	deps: {
		messaging: WaitMessagingDeps | null;
		ownerId: string | undefined;
		manager: ToolSession["asyncJobManager"];
	},
	params: WaitParams,
	signal?: AbortSignal,
	onUpdate?: AgentToolUpdateCallback<CoordinationDetails>,
): Promise<AgentToolResult<CoordinationDetails>> {
	const { messaging, manager, ownerId } = deps;
	const from = params.from?.trim() || undefined;

	// A message already buffered on the session satisfies the wait first.
	if (messaging) {
		const pending = drainPendingInbox(messaging.registry, messaging.senderId, from);
		if (pending) return messageResult(messaging.senderId, pending);
	}

	// Resolve which jobs to watch:
	// - explicit `ids` → exactly those (owner-scoped; missing ids corrected);
	// - omitted → every running job the caller owns.
	const ids = params.ids;
	const jobsToWatch = manager
		? ids?.length
			? visibleJobs(manager, ids, ownerId)
			: manager.getRunningJobs(ownerId ? { ownerId } : undefined)
		: [];
	if (manager && ids?.length && jobsToWatch.length === 0) {
		return noMatchingJobsResult(session, ids);
	}
	const runningJobs = jobsToWatch.filter(j => j.status === "running");
	if (manager && jobsToWatch.length > 0 && runningJobs.length === 0) {
		// Every explicitly watched job already settled — immediate snapshot.
		return buildJobResult(session, manager, "wait", jobsToWatch, []);
	}

	if (!manager || runningJobs.length === 0) {
		// No job legs: pure message wait — or nothing to block on at all.
		if (!messaging) return nothingToWaitForResult(session);
		// The bus mailbox is a separate store from the session-pending buffer
		// drained above, and only `executeMessageWait` below ever reads it. A
		// peer that sends and then stops running leaves its message queued
		// there, so without this take the liveness gate would answer "nothing
		// to wait for" while `hub inbox` hands back the very message being
		// waited on. Single atomic take: the rest of the backlog stays queued.
		const queued = IrcBus.global().take(messaging.senderId, from);
		if (queued) return messageResult(messaging.senderId, queued);
		if (!from) {
			// A bare wait can only be satisfied by a running peer eventually
			// sending something; with none, return the snapshot immediately
			// instead of blocking a full message-timeout window.
			const hasRunningPeer = messaging.registry
				.listVisibleTo(messaging.senderId)
				.some(ref => messaging.registry.isRunning(ref));
			if (!hasRunningPeer) return nothingToWaitForResult(session);
		}
		return executeMessageWait(messaging, { from, timeoutMs: params.timeoutMs }, signal);
	}

	// Wait window: explicit timeout wins (0 = no window); otherwise the
	// `async.pollWaitDuration` fixed value or smart ladder. The ladder
	// starts at the floor and climbs as the agent waits in a tight loop,
	// then resets once it steps away (see AsyncJobManager.nextPollWaitMs).
	const window = resolvePollWindow(session, manager, ownerId);
	const windowMs = params.timeoutMs !== undefined ? normalizeIrcTimeoutMs(params.timeoutMs) : window.waitMs;
	const usedSmartWindow = window.smart && params.timeoutMs === undefined;

	const racePromises: Promise<unknown>[] = runningJobs.map(j => j.promise);

	// Message leg: park a bus waiter with no timeout of its own — the race
	// window governs. Cancelled via sentinel so late losers do not reject.
	const busAbort = messaging ? new AbortController() : undefined;
	const busCancelled = new Error("hub wait settled");
	let removeBusAbortListener: (() => void) | undefined;
	const busLeg =
		messaging && busAbort
			? IrcBus.global()
					.wait(messaging.senderId, { from }, 0, busAbort.signal)
					.then(
						message => ({ message, error: null as Error | null }),
						error => ({
							message: null,
							error:
								error === busCancelled ? null : error instanceof Error ? error : new Error(String(error)),
						}),
					)
			: undefined;
	if (busLeg) racePromises.push(busLeg);
	if (busAbort && signal) {
		if (signal.aborted) {
			busAbort.abort(signal.reason instanceof Error ? signal.reason : new Error("hub wait aborted"));
		} else {
			const onAbort = (): void => {
				busAbort.abort(signal.reason instanceof Error ? signal.reason : new Error("hub wait aborted"));
			};
			signal.addEventListener("abort", onAbort, { once: true });
			removeBusAbortListener = () => signal.removeEventListener("abort", onAbort);
		}
	}

	const { promise: timeoutPromise, resolve: timeoutResolve } = Promise.withResolvers<void>();
	const timeoutHandle = windowMs > 0 ? setTimeout(() => timeoutResolve(), windowMs) : undefined;
	if (timeoutHandle) racePromises.push(timeoutPromise);

	const watchedJobIds = runningJobs.map(job => job.id);
	manager.watchJobs(watchedJobIds);

	const emitProgress = () => {
		if (!onUpdate) return;
		onUpdate({
			content: [{ type: "text", text: "" }],
			details: { op: "wait", jobs: snapshotJobs(session, jobsToWatch) },
		});
	};
	const progressTimer = onUpdate ? setInterval(emitProgress, PROGRESS_INTERVAL_MS) : undefined;
	emitProgress();

	try {
		if (signal) {
			const { promise: abortPromise, resolve: abortResolve } = Promise.withResolvers<void>();
			const onAbort = () => abortResolve();
			signal.addEventListener("abort", onAbort, { once: true });
			racePromises.push(abortPromise);
			try {
				await Promise.race(racePromises);
			} finally {
				signal.removeEventListener("abort", onAbort);
			}
		} else {
			await Promise.race(racePromises);
		}
	} finally {
		manager.unwatchJobs(watchedJobIds);
		if (timeoutHandle) clearTimeout(timeoutHandle);
		if (progressTimer) clearInterval(progressTimer);
		busAbort?.abort(busCancelled);
		removeBusAbortListener?.();
		if (usedSmartWindow) {
			// Reset the idle-gap clock: escalate if the agent waits again soon,
			// drop back to the floor once it goes quiet for a while.
			manager.recordPollWaitEnd(ownerId);
		}
	}

	// A message consumed by the bus waiter must never be dropped — it wins
	// even a photo-finish race (job results re-deliver themselves; a
	// dequeued message would otherwise be lost).
	if (busLeg && messaging) {
		const settled = await busLeg;
		if (settled.message) return messageResult(messaging.senderId, settled.message);
	}

	return buildJobResult(session, manager, "wait", jobsToWatch, []);
}
