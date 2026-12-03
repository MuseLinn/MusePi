/**
 * Delivery-target vocabulary shared by the task editor and the daemon.
 *
 * A task's timing and its destination are independent decisions, and the editor
 * only needs the second one. Keeping the read/write rules here — instead of
 * inlined in the select's `onChange` — is what lets an older record, a
 * bot-owned record and a fresh one all be described by the same three words.
 */

export type ScheduleTargetChoice = "this_chat" | "new_once" | "new";

export type ScheduleTarget =
	| { kind: "session"; sessionId: string }
	| { kind: "new_once"; createdSessionId?: string }
	| { kind: "new" };

/** What a stored target means to a reader picking from a list. */
export function targetChoiceOf(target: ScheduleTarget | undefined): ScheduleTargetChoice {
	if (!target) return "new";
	if (target.kind === "session") return "this_chat";
	return target.kind;
}

/**
 * The target a choice writes.
 *
 * `this_chat` cannot invent a conversation: it keeps the id the task already
 * names, and returns `null` when there is none, so the caller can refuse the
 * choice instead of arming a target that resolves to nothing.
 */
export function targetForChoice(
	choice: ScheduleTargetChoice,
	existing: ScheduleTarget | undefined,
): ScheduleTarget | null {
	if (choice === "new") return { kind: "new" };
	if (choice === "new_once") {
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
	return choice === "new_once" ? "settings.scheduledTargetOnce" : "settings.scheduledTargetNew";
}
