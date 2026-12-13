/**
 * Delivery-target vocabulary shared by the task editor and the daemon.
 *
 * A task's timing and its destination are independent decisions, and the editor
 * only needs the second one. Keeping the read/write rules here — instead of
 * inlined in the select's `onChange` — is what lets an older record, a
 * bot-owned record and a fresh one all be described by the same three words.
 */

export type ScheduleTargetChoice = "this_chat" | "new_once" | "new" | "bot";

export type ScheduleTarget =
	| { kind: "session"; sessionId: string }
	| { kind: "new_once"; createdSessionId?: string }
	| { kind: "new" };

/** What a stored target means to a reader picking from a list. A set
 *  `create.botId` reads as the `bot` choice — except beside a pinned
 *  session, where the pin is the destination and the botId is ignored
 *  (the daemon applies the same precedence). */
export function targetChoiceOf(target: ScheduleTarget | undefined, createBotId?: string): ScheduleTargetChoice {
	if (target?.kind === "session") return "this_chat";
	if (createBotId) return "bot";
	if (!target) return "new";
	return target.kind;
}

/**
 * The target a choice writes.
 *
 * `this_chat` cannot invent a conversation: it keeps the id the task already
 * names, and returns `null` when there is none, so the caller can refuse the
 * choice instead of arming a target that resolves to nothing.
 *
 * `bot` is not a target kind of its own: the conversation is still created
 * fresh (the daemon's `create.botId` says whose it is), so it resolves like
 * `new_once` — keeping a conversation this task already opened — and never
 * to a pinned session (a bot destination beside `this_chat` would be two
 * competing destinations; the explicit pin wins, botId is ignored there).
 */
export function targetForChoice(
	choice: ScheduleTargetChoice,
	existing: ScheduleTarget | undefined,
): ScheduleTarget | null {
	if (choice === "new") return { kind: "new" };
	if (choice === "new_once" || choice === "bot") {
		// Keep a conversation this task already opened; a switch away and back
		// must not abandon it and mint a second one.
		return existing?.kind === "new_once" ? existing : { kind: "new_once" };
	}
	if (existing?.kind === "session") return existing;
	return null;
}

/** The label key a reader sees for a choice. */
export function targetLabelKey(choice: ScheduleTargetChoice): string {
	if (choice === "this_chat") return "settings.scheduledTargetSession";
	if (choice === "bot") return "settings.scheduledTargetBot";
	return choice === "new_once" ? "settings.scheduledTargetOnce" : "settings.scheduledTargetNew";
}
