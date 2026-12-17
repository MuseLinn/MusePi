/**
 * Per-memory-root bookkeeping for the model-backed lesson review.
 *
 * The review used to run its three small-model passes on every trigger, even
 * when `learned.md` had not changed since the previous run. This state is the
 * gate that stops that: it stores the content fingerprint the last successful
 * review ended on, plus when the review last ran and how it ended. A failed
 * run keeps the previous fingerprint (never the failed content) and records a
 * retry time, so the next trigger after the backoff still sees the change.
 *
 * The file lives beside `learned.md` so `memory.clear` removes it with the
 * rest of the root. Its name does not end in `.md`, and the memory listing
 * reads only `learned.md`, `archive.md`, threads, and `memory/*.md`, so it
 * never shows up as a saved fact.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { writeFileAtomic } from "@musepi/pi-utils";

export const MEMORY_REVIEW_STATE_FILE = ".memory-review.json";

export type MemoryReviewResult = "ok" | "skipped-unchanged" | "timeout" | "error";

export interface MemoryReviewState {
	version: 1;
	/** Fingerprint of `learned.md` at the last successful review. An empty
	 *  string means no successful review has been recorded yet. */
	learnedHash: string;
	/** Last successful review time (ms epoch); 0 when none succeeded yet. */
	reviewedAt: number;
	/** Last trigger that reached the fingerprint comparison (ms epoch). */
	lastAttemptAt: number;
	lastResult: MemoryReviewResult;
	lastError?: string;
	/** Next time a failed review may retry (ms epoch); absent after success. */
	retryAt?: number;
}

export function memoryReviewStatePath(memoryRoot: string): string {
	return path.join(memoryRoot, MEMORY_REVIEW_STATE_FILE);
}

/** Stable content fingerprint for the change gate and the pass snapshot check. */
export function hashLearnedContent(content: string): string {
	return crypto.createHash("sha256").update(content).digest("hex");
}

function isReviewResult(value: unknown): value is MemoryReviewResult {
	return value === "ok" || value === "skipped-unchanged" || value === "timeout" || value === "error";
}

/**
 * Read one root's review state. Missing or malformed files read as "no state":
 * the review then treats the next trigger as the first one rather than
 * skipping work because of unreadable bookkeeping.
 */
export async function readMemoryReviewState(memoryRoot: string): Promise<MemoryReviewState | undefined> {
	let raw: string;
	try {
		raw = await fs.readFile(memoryReviewStatePath(memoryRoot), "utf8");
	} catch {
		return undefined;
	}
	try {
		const parsed = JSON.parse(raw) as Partial<MemoryReviewState> | null;
		if (!parsed || typeof parsed !== "object") return undefined;
		if (
			typeof parsed.learnedHash !== "string" ||
			typeof parsed.reviewedAt !== "number" ||
			typeof parsed.lastAttemptAt !== "number" ||
			!isReviewResult(parsed.lastResult)
		) {
			return undefined;
		}
		return {
			version: 1,
			learnedHash: parsed.learnedHash,
			reviewedAt: parsed.reviewedAt,
			lastAttemptAt: parsed.lastAttemptAt,
			lastResult: parsed.lastResult,
			...(typeof parsed.lastError === "string" ? { lastError: parsed.lastError } : {}),
			...(typeof parsed.retryAt === "number" ? { retryAt: parsed.retryAt } : {}),
		};
	} catch {
		return undefined;
	}
}

export async function writeMemoryReviewState(memoryRoot: string, state: MemoryReviewState): Promise<void> {
	await fs.mkdir(memoryRoot, { recursive: true });
	await writeFileAtomic(memoryReviewStatePath(memoryRoot), `${JSON.stringify(state, null, 2)}\n`, { private: true });
}
