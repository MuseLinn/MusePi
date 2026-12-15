/**
 * The idle owner-memory review runner (#W360 item 2).
 *
 * Runs beside the existing after-idle enqueue (same schedule, same memory
 * directory): when a bot/group conversation goes quiet, the owner's new
 * words since the last review are read by the session's own model, which
 * suggests keep/change/remove per saved entry. Suggestions PARK in the
 * pending-review queue for the person's one-click decision — this runner
 * writes nothing but the cursor and the queue file.
 *
 * Failure posture matches every other background memory pass: no model, a
 * backend without entries, or a malformed reply all end the run quietly.
 * The cursor advances only after a successful parse (or when there was
 * nothing new), so a failed call retries on the next idle window instead
 * of silently dropping speech.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { completeSimple, Effort, type Model } from "@musepi/pi-ai";
import { type MemoryReviewOwnerKind, parkPendingMemoryReview } from "../bots/memory-reviews";
import type { Settings } from "../config/settings";
import { resolveMemoryBackend } from "../memory-backend/resolve";
import { getMemoryRoot } from "./index";
import {
	buildReviewTranscript,
	parseReviewSuggestions,
	type ReviewLine,
	reviewRequest,
	reviewSystemPrompt,
} from "./review-plan";

interface ReviewSessionLike {
	sessionId: string;
	model?: Model;
	settings: Settings;
	modelRegistry: { resolver(model: Model, sessionId?: string): unknown };
	sessionManager: { getEntries(): readonly unknown[] };
	getMemoryScope(): string | undefined;
}

/** Cursor file: the last reviewed owner-line timestamp, per memory root. */
function cursorPath(memoryRoot: string): string {
	return join(memoryRoot, "reviewed.json");
}

function readCursor(memoryRoot: string): string | null {
	try {
		const parsed = JSON.parse(readFileSync(cursorPath(memoryRoot), "utf8")) as { through?: unknown };
		return typeof parsed.through === "string" ? parsed.through : null;
	} catch {
		return null;
	}
}

async function writeCursor(memoryRoot: string, through: string): Promise<void> {
	const { writeFileAtomic } = await import("@musepi/pi-utils");
	await writeFileAtomic(cursorPath(memoryRoot), `${JSON.stringify({ through })}\n`, { private: true });
}

function textOf(message: Record<string, unknown>): string {
	const content = message.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((part): part is { type: "text"; text: string } => {
			const p = part as { type?: unknown; text?: unknown };
			return p.type === "text" && typeof p.text === "string";
		})
		.map(part => part.text)
		.join("\n");
}

/**
 * Normalize raw session entries to review lines. Authority rule: a user
 * message counts as the owner's ONLY when nothing marks it as arriving
 * through an external channel (a sender/channel/origin field on the entry
 * or the message). Marked lines demote to context ("other"), never to
 * authority. Assistant text is context; everything else is skipped.
 */
export function reviewLinesFromEntries(entries: readonly unknown[]): ReviewLine[] {
	const lines: ReviewLine[] = [];
	for (const raw of entries) {
		if (!raw || typeof raw !== "object") continue;
		const entry = raw as Record<string, unknown>;
		if (entry.type !== "message") continue;
		const message = entry.message as Record<string, unknown> | undefined;
		if (!message || typeof message !== "object") continue;
		const role = message.role;
		if (role !== "user" && role !== "assistant") continue;
		const text = textOf(message).trim();
		if (!text) continue;
		const external =
			entry.sender !== undefined ||
			entry.channel !== undefined ||
			entry.origin !== undefined ||
			message.sender !== undefined ||
			message.channel !== undefined ||
			message.origin !== undefined;
		lines.push({
			at: typeof entry.timestamp === "string" ? entry.timestamp : "",
			speaker: role === "user" && !external ? "owner" : "other",
			text,
		});
	}
	return lines;
}

/**
 * Run one idle review for a bot/group session. `cwd` is the identity
 * memory directory the scheduler keyed on (the same value enqueue got).
 * Best-effort by contract: never throws.
 */
export async function runOwnerMemoryReview(input: {
	session: ReviewSessionLike;
	agentDir: string;
	cwd: string;
	ownerKind: MemoryReviewOwnerKind;
	ownerId: string;
}): Promise<void> {
	try {
		const { session, agentDir, cwd, ownerKind, ownerId } = input;
		const model = session.model;
		if (!model) return;
		const backend = await resolveMemoryBackend(session.settings);
		if (!backend.listEntries) return;
		const memoryRoot = getMemoryRoot(agentDir, cwd);
		const through = existsSync(cursorPath(memoryRoot)) ? readCursor(memoryRoot) : null;
		const lines = reviewLinesFromEntries(session.sessionManager.getEntries());
		const built = buildReviewTranscript(lines, through);
		if (!built.transcript) {
			if (built.nextThrough && built.nextThrough !== through) await writeCursor(memoryRoot, built.nextThrough);
			return;
		}
		const entries = await backend.listEntries({ agentDir, cwd, session: session as never });
		const apiKey = session.modelRegistry.resolver(model, session.sessionId) as never;
		const response = await completeSimple(
			model,
			{
				systemPrompt: [reviewSystemPrompt()],
				messages: [
					{
						role: "user",
						content: [{ type: "text", text: reviewRequest(entries, built.transcript) }],
						timestamp: Date.now(),
					},
				],
			},
			{ apiKey, maxTokens: 4096, reasoning: Effort.Low },
		);
		if (response.stopReason === "error") return;
		const raw = response.content
			.filter((part): part is { type: "text"; text: string } => part.type === "text")
			.map(part => part.text)
			.join("\n");
		const suggestions = parseReviewSuggestions(raw, entries);
		if (built.nextThrough) await writeCursor(memoryRoot, built.nextThrough);
		// Keep-only reviews are recorded nowhere: parking them would nag the
		// person about memory that needs no decision.
		if (suggestions.some(s => s.action !== "keep")) {
			parkPendingMemoryReview(ownerKind, ownerId, suggestions, agentDir);
		}
	} catch {
		// Background housekeeping: a failed review costs a log line elsewhere,
		// never the conversation. The cursor did not advance on failure, so
		// the next idle window retries the same slice.
	}
}
