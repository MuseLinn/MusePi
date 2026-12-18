/**
 * Automatic return of a delegated work's terminal result to the delegating
 * bot. The text is a fresh turn input for that bot's own conversation, not a
 * user message: it names the settled work and sender, bounds the preview and
 * tells the model to decide from the latest user context instead of polling.
 */

import type { BotWork } from "./work";

/** Longest result excerpt injected into the delegator's conversation. */
export const MAX_WORK_RESULT_CHARS = 12_000;

export interface WorkResultMessageOptions {
	/** Display name of the receiver (falls back to its id). */
	toName: string;
	maxChars?: number;
}

function excerpt(text: string, limit: number): { text: string; truncated: boolean } {
	if (text.length <= limit) return { text, truncated: false };
	return { text: text.slice(0, limit), truncated: true };
}

/** Format the automatic return turn for one settled delegation. */
export function formatWorkResultMessage(work: BotWork, options: WorkResultMessageOptions): string {
	const limit = Math.max(1, options.maxChars ?? MAX_WORK_RESULT_CHARS);
	const toName = options.toName.trim() || work.toBotId;
	const rawOutcome =
		work.status === "done"
			? (work.reply ?? "")
			: work.status === "failed"
				? (work.error ?? "The receiver failed without an error message.")
				: work.status === "abandoned"
					? (work.error ?? "The receiver abandoned this work without finishing it.")
					: (work.error ?? work.reply ?? "");
	const outcome = excerpt(rawOutcome, limit);
	const task = excerpt(work.task.replace(/\s+/g, " ").trim(), 500);
	const lines: string[] = [
		`[Work result — work ${work.id} delegated to ${toName} — not a user message]`,
		`Status: ${work.status}`,
		`Delegated to: ${toName} (${work.toBotId})`,
		...(task.text ? [`Task: ${task.text}${task.truncated ? "…" : ""}`] : []),
	];
	if (work.status === "done") {
		lines.push("", "Result:", outcome.text || "(the receiver finished without a reply)");
	} else if (work.status === "failed") {
		lines.push("", "Failure:", outcome.text);
	} else if (work.status === "abandoned") {
		lines.push("", "Abandoned:", outcome.text);
	} else {
		lines.push("", "Result:", outcome.text || "(no result recorded)");
	}
	if (outcome.truncated) {
		lines.push(
			"",
			`[Result truncated to ${limit} characters. The full outcome is stored on work ${work.id}; use check_work with workId "${work.id}" to read it.]`,
		);
	}
	const next =
		work.status === "done"
			? "Continue with the latest user conversation and decide the next step."
			: work.status === "abandoned"
				? "Use resume_work if the task should be retried by the receiver, or handle it another way; check the latest user conversation first."
				: "Tell the user or choose a recovery step (resume_work if the task should be retried); check the latest user conversation first.";
	lines.push(
		"",
		`This is the automatic result of a work you delegated to ${toName} (work ${work.id}), not a message from the user. ${next} Respect any newer user instruction or cancellation. It is already settled and this result is delivered once; do not poll or wait for it again. check_work(workId "${work.id}") remains available if you need the recorded status or full result.`,
	);
	return lines.join("\n");
}

/**
 * How the returned result enters the delegator's session: a new turn when
 * idle, or a queued follow-up when the bot is working or waiting on a user
 * card. Never steer: a result must not cut in front of the user's current
 * reply or dismiss a card they are answering.
 */
export function workResultDeliveryLane(input: {
	streaming?: boolean;
	awaitingUserCard?: boolean;
}): "wake" | "followUp" {
	return input.streaming === true || input.awaitingUserCard === true ? "followUp" : "wake";
}
