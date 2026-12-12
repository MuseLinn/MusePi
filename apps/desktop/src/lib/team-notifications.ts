import type { RpcClient } from "@musepi/client-core";
import {
	type PendingLearningEntry,
	registerPendingLearning,
	unregisterPendingLearning,
} from "./notification-learnings";
import { type IslandWorkView, registerWorkView, unregisterWorkView } from "./notification-works";
import { dispatchNotification, type NotifyEvent } from "./notify";

/**
 * Team-wide activity watcher: the centre-side twin of the island.
 *
 * The island shows one session's live activity (works, learnings, goals) —
 * but only in that session's chat. This watcher polls the same daemon reads
 * (`bot.list`, `bot.works`, `bot.learnings`) for the whole team and raises a
 * stamped centre note the moment something starts waiting on the person or
 * settles: a bot proposes a learning skill (approve/reject in the centre,
 * same queue the island pod gates), a delegation blocks on a question
 * (nudge from the centre), a delegation finishes or fails. Identity rides
 * in `meta` exactly like an approval's (`member` = the bot the note is
 * about, so the feed faces it; `learningId`/`workId` = the actionable id),
 * and the payloads sit in the notification registries so the detail panel
 * renders live controls over the same RPCs.
 *
 * The first poll only seeds (baselines + registries): learnings and blocked
 * works already pending at launch are the island badge's business, not a
 * toast flood. Everything after the seed dispatches once per transition —
 * dedupe keys are per-transition (`work:<id>:done`, `learning:<bot>:<id>`),
 * so a re-poll never re-raises a settled note.
 */

interface BotRow {
	id: string;
	name?: string;
}

interface LearningRow {
	id: string;
	action: "create" | "update";
	name: string;
	description: string;
	body: string;
	at: number;
}

export interface WorkSnapshot {
	id: string;
	status: string;
	question?: string;
	reply?: string;
	fromName?: string;
	toName?: string;
	task: string;
	updatedAt: number;
}

/** What one poll-to-poll change is worth raising, if anything. */
export interface ActivityTransition {
	event: NotifyEvent;
	dedupeKey: string;
	details: string;
	lastMessage: string;
}

export function workFingerprint(work: WorkSnapshot): string {
	return `${work.status}|${work.question ?? ""}`;
}

/**
 * The note a work transition earns, or null. `prev` undefined means the
 * watcher just met this work: at seed time everything is silent; after the
 * seed a work first seen already settled still earns its settled note (it
 * ran unseen between polls), a fresh question earns its question, a fresh
 * running work earns nothing.
 */
export function workTransition(
	prev: WorkSnapshot | undefined,
	next: WorkSnapshot,
	seeded: boolean,
): ActivityTransition | null {
	if (!seeded) return null;
	if (prev === undefined) {
		if (next.status === "done") {
			return {
				event: "completion",
				dedupeKey: `work:${next.id}:done`,
				details: next.task,
				lastMessage: next.task,
			};
		}
		if (next.status === "failed" || next.status === "abandoned") {
			return {
				event: "error",
				dedupeKey: `work:${next.id}:${next.status}`,
				details: next.task,
				lastMessage: next.task,
			};
		}
		if (next.status === "running" && next.question) {
			return {
				event: "question",
				dedupeKey: `work:${next.id}:question:${next.updatedAt}`,
				details: next.question,
				lastMessage: next.question,
			};
		}
		return null;
	}
	if (workFingerprint(prev) === workFingerprint(next)) return null;
	// A new or changed blocking question outranks a simultaneous settle:
	// the person must answer for work to move at all.
	if (next.status === "running" && next.question && next.question !== prev.question) {
		return {
			event: "question",
			dedupeKey: `work:${next.id}:question:${next.updatedAt}`,
			details: next.question,
			lastMessage: next.question,
		};
	}
	switch (next.status) {
		case "done":
			return {
				event: "completion",
				dedupeKey: `work:${next.id}:done`,
				details: next.reply ?? next.task,
				lastMessage: next.task,
			};
		case "failed":
		case "abandoned":
			return {
				event: "error",
				dedupeKey: `work:${next.id}:${next.status}`,
				details: next.reply ?? next.task,
				lastMessage: next.task,
			};
		default:
			// running (resume/nudge progress), cancelled (someone's own
			// press): not the person's news.
			return null;
	}
}

/** A learning earns its note once: first seen after the seed. */
export function learningIsNew(seen: ReadonlySet<string>, learningId: string, seeded: boolean): boolean {
	return seeded && !seen.has(learningId);
}

type DispatchSink = (
	event: NotifyEvent,
	ctx: { lastMessage: string },
	opts: { meta?: Readonly<Record<string, string>>; details?: string; dedupeKey?: string },
) => void;

const defaultDispatch: DispatchSink = (event, ctx, opts) => dispatchNotification(event, ctx, opts);

export function startTeamActivityWatcher(
	rpc: RpcClient,
	opts?: { intervalMs?: number; dispatch?: DispatchSink },
): () => void {
	const dispatch = opts?.dispatch ?? defaultDispatch;
	const intervalMs = opts?.intervalMs ?? 12_000;
	let stopped = false;
	let seeded = false;
	const seenLearnings = new Set<string>();
	const workById = new Map<string, WorkSnapshot>();

	const tick = async (): Promise<void> => {
		if (stopped) return;
		try {
			const bots = ((await rpc.request("bot.list", {})) as BotRow[] | undefined) ?? [];
			const works = ((await rpc.request("bot.works", {})) as IslandWorkView[] | undefined) ?? [];

			const liveWorkIds = new Set<string>();
			for (const work of works) {
				liveWorkIds.add(work.id);
				registerWorkView(work);
				const snapshot: WorkSnapshot = {
					id: work.id,
					status: work.status,
					question: work.question,
					reply: work.reply,
					fromName: work.fromName,
					toName: work.toName,
					task: work.task,
					updatedAt: work.updatedAt,
				};
				const transition = workTransition(workById.get(work.id), snapshot, seeded);
				workById.set(work.id, snapshot);
				if (transition) {
					dispatch(
						transition.event,
						{ lastMessage: transition.lastMessage },
						{
							meta: {
								workId: work.id,
								member: work.toBotId,
								...(work.toName ? { memberLabel: work.toName } : {}),
							},
							details: transition.details,
							dedupeKey: transition.dedupeKey,
						},
					);
				}
			}
			for (const id of [...workById.keys()]) {
				if (!liveWorkIds.has(id)) {
					workById.delete(id);
					unregisterWorkView(id);
				}
			}

			for (const bot of bots) {
				const items = ((await rpc.request("bot.learnings", { id: bot.id })) as LearningRow[] | undefined) ?? [];
				const live = new Set<string>();
				for (const item of items) {
					const key = `${bot.id}:${item.id}`;
					live.add(key);
					const entry: PendingLearningEntry = {
						botId: bot.id,
						learningId: item.id,
						action: item.action,
						name: item.name,
						description: item.description,
					};
					registerPendingLearning(entry);
					if (learningIsNew(seenLearnings, key, seeded)) {
						dispatch(
							"question",
							{ lastMessage: item.name },
							{
								meta: {
									botId: bot.id,
									learningId: item.id,
									member: bot.id,
									...(bot.name ? { memberLabel: bot.name } : {}),
								},
								details: item.description,
								dedupeKey: `learning:${bot.id}:${item.id}`,
							},
						);
					}
					seenLearnings.add(key);
				}
				// Decided learnings leave this bot's queue: prune them from
				// the seen set and the registry (the centre controls fold
				// away with the payload, as a settled ask's card does).
				for (const key of [...seenLearnings]) {
					if (key.startsWith(`${bot.id}:`) && !live.has(key)) {
						seenLearnings.delete(key);
						unregisterPendingLearning(bot.id, key.slice(bot.id.length + 1));
					}
				}
			}
			seeded = true;
		} catch {
			// A failed poll retries next cycle; the registries keep the
			// last known payloads, and the island remains the live surface.
		}
	};

	void tick();
	const timer = setInterval(() => void tick(), intervalMs);
	return () => {
		stopped = true;
		clearInterval(timer);
	};
}
