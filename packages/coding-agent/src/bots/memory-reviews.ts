/**
 * Pending memory reviews, per owner: idle-review suggestions a bot (or a
 * room) produced that have NOT landed anywhere yet, waiting for the
 * person's approve / reject on the island (#W360 item 2).
 *
 * The review never writes memory directly — the same gate the pending
 * learnings queue applies to skills applies here to facts: a suggestion
 * becomes an `editEntry` call only after the person confirms it.
 *
 * One file per owner domain, mirroring `learnings.ts`:
 * `bots/<id>/memory-reviews.json`, `groups/<id>/memory-reviews.json`.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@musepi/pi-utils";
import type { ReviewSuggestion } from "../memories/review-plan";

export type MemoryReviewOwnerKind = "bot" | "group";

export interface PendingMemoryReview {
	id: string;
	at: number;
	suggestions: ReviewSuggestion[];
}

export const MAX_PENDING_MEMORY_REVIEWS = 20;

function reviewsPath(ownerKind: MemoryReviewOwnerKind, ownerId: string, agentDir: string): string {
	return join(agentDir, ownerKind === "bot" ? "bots" : "groups", ownerId, "memory-reviews.json");
}

function suggestionFrom(value: unknown): ReviewSuggestion | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const row = value as {
		action?: unknown;
		entryId?: unknown;
		entryText?: unknown;
		newText?: unknown;
		reason?: unknown;
	};
	if (row.action !== "keep" && row.action !== "change" && row.action !== "remove") return null;
	if (typeof row.entryId !== "string" || !row.entryId || typeof row.entryText !== "string") return null;
	return {
		action: row.action,
		entryId: row.entryId,
		entryText: row.entryText,
		...(row.action === "change" && typeof row.newText === "string" && row.newText ? { newText: row.newText } : {}),
		...(typeof row.reason === "string" && row.reason ? { reason: row.reason } : {}),
	};
}

function reviewFrom(value: unknown): PendingMemoryReview | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const row = value as { id?: unknown; at?: unknown; suggestions?: unknown };
	if (typeof row.id !== "string" || !row.id || !Array.isArray(row.suggestions)) return null;
	const suggestions = row.suggestions.flatMap(item => {
		const suggestion = suggestionFrom(item);
		return suggestion ? [suggestion] : [];
	});
	if (suggestions.length === 0) return null;
	return {
		id: row.id,
		at: typeof row.at === "number" && Number.isFinite(row.at) ? row.at : 0,
		suggestions,
	};
}

/** An owner's pending memory reviews, oldest first; missing/corrupt = none. */
export function readPendingMemoryReviews(
	ownerKind: MemoryReviewOwnerKind,
	ownerId: string,
	agentDir: string = getAgentDir(),
): PendingMemoryReview[] {
	const path = reviewsPath(ownerKind, ownerId, agentDir);
	if (!existsSync(path)) return [];
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as { reviews?: unknown };
		if (!Array.isArray(parsed.reviews)) return [];
		return parsed.reviews.flatMap(entry => {
			const review = reviewFrom(entry);
			return review ? [review] : [];
		});
	} catch {
		return [];
	}
}

function writePendingMemoryReviews(
	ownerKind: MemoryReviewOwnerKind,
	ownerId: string,
	reviews: readonly PendingMemoryReview[],
	agentDir: string,
): void {
	const path = reviewsPath(ownerKind, ownerId, agentDir);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify({ reviews }, null, 2)}\n`, "utf8");
}

/**
 * Park one review's suggestions for a person to decide. Returns null when
 * the queue is full (the review is dropped; the next idle window's cursor
 * has already advanced, so nothing is silently retried forever).
 */
export function parkPendingMemoryReview(
	ownerKind: MemoryReviewOwnerKind,
	ownerId: string,
	suggestions: readonly ReviewSuggestion[],
	agentDir: string = getAgentDir(),
	now: number = Date.now(),
): PendingMemoryReview | null {
	const current = readPendingMemoryReviews(ownerKind, ownerId, agentDir);
	if (current.length >= MAX_PENDING_MEMORY_REVIEWS) return null;
	const review: PendingMemoryReview = {
		id: `review-${randomBytes(3).toString("hex")}`,
		at: now,
		suggestions: [...suggestions],
	};
	writePendingMemoryReviews(ownerKind, ownerId, [...current, review], agentDir);
	return review;
}

/** Remove one pending review; returns it, or null when it was not queued. */
export function removePendingMemoryReview(
	ownerKind: MemoryReviewOwnerKind,
	ownerId: string,
	reviewId: string,
	agentDir: string = getAgentDir(),
): PendingMemoryReview | null {
	const current = readPendingMemoryReviews(ownerKind, ownerId, agentDir);
	const found = current.find(entry => entry.id === reviewId) ?? null;
	if (!found) return null;
	writePendingMemoryReviews(
		ownerKind,
		ownerId,
		current.filter(entry => entry.id !== reviewId),
		agentDir,
	);
	return found;
}
