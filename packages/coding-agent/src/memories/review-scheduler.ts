/**
 * The memory review that runs after a conversation goes quiet.
 *
 * MusePi already had the pieces — `enqueueMemoryConsolidation` marks a project
 * dirty and the next startup folds it in — but nothing ran during a session. A
 * turn could teach the agent five things and none of them were folded until the
 * app was restarted, which means the memory the model reads mid-conversation is
 * always one session behind what it just learned.
 *
 * This is the missing trigger, modelled on the reference implementation's
 * review-after-idle: wait for the conversation to stop, then fold in what
 * changed. Three properties are what make it safe to run in the background:
 *
 * - **Idle, not per-turn.** Consolidation reads and rewrites the memory files.
 *   Running it on every `agent_end` would put that work in the middle of a
 *   conversation, competing with the next turn for the same files.
 * - **Coalesced.** Five turns in a row must produce one review, not five. A new
 *   turn during the wait cancels and re-arms the timer, so the delay always
 *   measures "quiet since the last turn" rather than "quiet since the first".
 * - **Never on the critical path.** It is fire-and-forget behind the turn: a
 *   review that fails costs a log line, not the answer the person is waiting for.
 *
 * The delay is short (the reference uses two seconds) because the window is
 * "the person has stopped typing", not "the app is idle". A review that lands
 * while they are reading the answer is free; one that lands after they have
 * asked the next question is too late to help.
 */

/** Quiet time before a review starts. */
export const MEMORY_REVIEW_DELAY_MS = 2_000;

/** A review that has not finished by now is not going to help this pause; let
 *  the next idle window try again rather than piling up. */
export const MEMORY_REVIEW_TIMEOUT_MS = 120_000;

export interface MemoryReviewGate {
	/** The session the conversation belongs to — the review is per workspace, so
	 *  the key is its memory root rather than the session id. */
	readonly key: string;
	/** Run the review. Rejections are logged by the caller, never surfaced. */
	run(): Promise<void>;
}

/**
 * One coalescing timer per memory key.
 *
 * The key is the memory root, not the session: two sessions in the same project
 * share one `learned.md`, so two concurrent reviews would read-modify-write the
 * same file. `musemem` already serialises the write itself, but the review reads
 * a snapshot first — running two would fold the same change twice.
 */
export class MemoryReviewScheduler {
	readonly #pending = new Map<string, ReturnType<typeof setTimeout>>();
	readonly #running = new Set<string>();
	readonly #dirty = new Set<string>();
	readonly #gates = new Map<string, MemoryReviewGate>();
	readonly #delayMs: number;
	readonly #timeoutMs: number;
	readonly #onError: (key: string, error: unknown) => void;

	constructor(
		options: {
			delayMs?: number;
			timeoutMs?: number;
			onError?: (key: string, error: unknown) => void;
		} = {},
	) {
		this.#delayMs = options.delayMs ?? MEMORY_REVIEW_DELAY_MS;
		this.#timeoutMs = options.timeoutMs ?? MEMORY_REVIEW_TIMEOUT_MS;
		this.#onError = options.onError ?? (() => {});
	}

	/** A turn ended: (re)arm the review for this memory key. */
	schedule(gate: MemoryReviewGate): void {
		this.#gates.set(gate.key, gate);
		const existing = this.#pending.get(gate.key);
		if (existing !== undefined) clearTimeout(existing);
		// A review already in flight cannot see writes that land after it
		// started. Mark the key dirty so the finishing review arms one follow-up.
		if (this.#running.has(gate.key)) {
			this.#dirty.add(gate.key);
			return;
		}
		const timer = setTimeout(() => {
			this.#pending.delete(gate.key);
			void this.#run(gate);
		}, this.#delayMs);
		// The daemon must not be held open by a pending review.
		timer.unref?.();
		this.#pending.set(gate.key, timer);
	}

	/** A new turn started: whatever was scheduled is now premature. */
	cancel(key: string): void {
		const existing = this.#pending.get(key);
		if (existing === undefined) return;
		clearTimeout(existing);
		this.#pending.delete(key);
	}

	/** Stop everything. Pending reviews are dropped, not awaited. */
	dispose(): void {
		for (const timer of this.#pending.values()) clearTimeout(timer);
		this.#pending.clear();
		this.#dirty.clear();
		this.#gates.clear();
	}

	async #run(gate: MemoryReviewGate): Promise<void> {
		this.#running.add(gate.key);
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const timeout = new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					reject(new Error(`memory review timed out after ${this.#timeoutMs}ms`));
				}, this.#timeoutMs);
				timer.unref?.();
			});
			// Race the review against its ceiling: a review that hangs must not
			// keep this key marked running forever (which would swallow every
			// later schedule for the same workspace).
			await Promise.race([gate.run(), timeout]);
		} catch (error) {
			// A review is background work: its failure must not become the turn's
			// failure, and there is no surface that could act on it.
			this.#onError(gate.key, error);
		} finally {
			if (timer !== undefined) clearTimeout(timer);
			this.#running.delete(gate.key);
			if (this.#dirty.delete(gate.key)) {
				const next = this.#gates.get(gate.key);
				if (next) this.schedule(next);
			}
		}
	}
}
