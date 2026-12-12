/**
 * Part handoff pack: what a bot's next conversation part starts knowing
 * about the previous one.
 *
 * A part switch archives the outgoing session whole (searchable in the
 * session store) and opens a fresh one under the same identity. The pack
 * is the deterministic bridge — no extra model call: the last compaction
 * summary when the old part produced one, plus the most recent
 * user/assistant turns verbatim-truncated. The bot's own memory (resident
 * injection + recall) is the other continuity line and is already in the
 * new part's prompt by construction.
 *
 * Delivered as a hidden custom message (`part-handoff`) at the new part's
 * head, so it reaches the model from the first turn without ever showing
 * in the transcript as a user bubble.
 */

export const PART_HANDOFF_CUSTOM_TYPE = "part-handoff";

/** Structural minimum of a journal entry for handoff purposes. */
export interface HandoffEntry {
	type?: string;
	message?: { role?: string; content?: unknown };
	summary?: string;
}

const MAX_MESSAGES = 10;
const MAX_MESSAGE_CHARS = 400;
const MAX_SUMMARY_CHARS = 2_000;

function messageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map(part =>
			part !== null && typeof part === "object" && (part as { type?: unknown }).type === "text"
				? String((part as { text?: unknown }).text ?? "")
				: "",
		)
		.join("");
}

function truncate(text: string, cap: number): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > cap ? `${flat.slice(0, cap)}…` : flat;
}

export type PartSwitchReason = "manual" | "context" | "workspace";

const REASON_TEXT: Record<PartSwitchReason, string> = {
	manual: "the user started a fresh part",
	context: "the previous part filled its context window",
	workspace: "the working folder changed",
};

/**
 * Build the handoff pack for a bot's next part. `partIndex` is the NEW
 * part's 1-based number (archived count + 2 when one part is being
 * archived into this switch, or archived count + 1 for a first session).
 */
export function buildPartHandoff(
	entries: readonly HandoffEntry[],
	opts: { botName: string; partIndex: number; reason: PartSwitchReason },
): string {
	const lines: string[] = [
		`[New conversation part ${opts.partIndex}]`,
		`This is a fresh part of your ongoing conversation with the user as ${opts.botName}; the previous part ended because ${REASON_TEXT[opts.reason]}.`,
		"Your identity, instructions, working folder and memory are unchanged, and your long-term memory is already in this prompt. Earlier parts are archived whole and are not loaded into this part's context; use the bot_history tool to search or browse them when you need something from before.",
	];

	let summary: string | null = null;
	const recent: string[] = [];
	for (const entry of entries) {
		if (entry.type === "compaction" && typeof entry.summary === "string" && entry.summary.trim()) {
			summary = truncate(entry.summary, MAX_SUMMARY_CHARS);
		} else if (entry.type === "message" && entry.message) {
			const role = entry.message.role;
			if (role !== "user" && role !== "assistant") continue;
			const text = truncate(messageText(entry.message.content), MAX_MESSAGE_CHARS);
			if (text) recent.push(`- ${role === "user" ? "User" : "You"}: ${text}`);
		}
	}
	if (summary) {
		lines.push("", "Where the previous part left off (its compaction summary):", summary);
	}
	if (recent.length > 0) {
		lines.push("", "Most recent exchanges in the previous part:", ...recent.slice(-MAX_MESSAGES));
	}
	return lines.join("\n");
}
