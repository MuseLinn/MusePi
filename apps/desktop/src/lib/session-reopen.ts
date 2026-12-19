/**
 * Bounded retries for opening a session.
 *
 * A daemon rebuilt faster than the shell noticed the drop accepts the socket
 * before it accepts requests, so an open can come back "not connected" while
 * the daemon is still starting. One refusal is not a verdict on the session:
 * `runSessionReopen` retries on a bounded backoff, and `stillWanted` ends the
 * retries the moment the user takes over (the welcome page or another
 * session), so a deliberate leave is never undone. `SessionOpenScheduler`
 * gives every open intent — the reconnect restore and a user pick during it —
 * the same chain, with only the newest intent surviving.
 */

/** What one open attempt settled to. `transient` is the only retryable one. */
export type SessionOpenOutcome =
	| { status: "opened" }
	/** The socket refused the request (not accepting yet / closed again). */
	| { status: "transient"; error: unknown }
	/** A newer user action owns the screen; this attempt has no say. */
	| { status: "superseded" }
	/** A verdict on the session itself (gone, unreadable): retrying repeats it. */
	| { status: "failed"; error: unknown };

type SessionReopenStatus = "opened" | "cancelled" | "superseded" | "failed" | "exhausted";

export interface SessionReopenResult {
	status: SessionReopenStatus;
	/** Open attempts actually issued (0 when the user had already left). */
	attempts: number;
	/** Last transient error when the retries ran out. */
	error: unknown;
	/** Only on `exhausted`: the intent still owned the screen when the
	 *  attempts ran out, so the caller must abandon visibly. */
	mustAbandon?: boolean;
}

/** The scheduler's two intent facts, split so the retry decision can stay
 *  a pure function (`reopenStep`): only their conjunction decides, but
 *  the spec pins which half failed. */
interface ReopenIntent {
	/** This run's generation is still the newest one. */
	generationCurrent: boolean;
	/** The screen still shows this run's session. */
	wanted: boolean;
}

/** Why this run opens: a user pick (row click, create, boot restore) may
 *  take the screen; a background restore (reconnect, gap resync) must not —
 *  the store is replaced underneath whatever surface the user is on. */
export type SessionOpenMode = "pick" | "restore";

export interface SessionReopenOptions {
	sessionId: string;
	/** Forwarded to every attempt; defaults to a user pick. */
	mode?: SessionOpenMode;
	open: (sessionId: string, mode: SessionOpenMode) => Promise<SessionOpenOutcome>;
	/** False once the user left this session or a newer restore took over.
	 *  Superseded by `intent` when both are given. */
	stillWanted?: () => boolean;
	/** The split intent facts the pure step decides on. */
	intent?: () => ReopenIntent;
	/** Injectable for tests; a real timer by default. */
	wait?: (ms: number) => Promise<void>;
	maxAttempts?: number;
}

/** Bounded so a daemon that never comes back cannot keep the shell retrying. */
export const SESSION_REOPEN_MAX_ATTEMPTS = 6;

/** Backoff for attempts 1..5: ~7s total, enough to cover a daemon rebuild that
 *  finishes after the socket does. Longer rebuilds arrive as a new `open`. */
export const SESSION_REOPEN_RETRY_DELAYS_MS: readonly number[] = [250, 600, 1_200, 2_000, 3_000];

/** Delay before the next attempt, after `attemptsMade` settle with a refusal.
 *  The last delay repeats, so a custom attempt cap stays bounded. */
export function reopenRetryDelay(attemptsMade: number): number {
	const delays = SESSION_REOPEN_RETRY_DELAYS_MS;
	const index = Math.min(Math.max(attemptsMade - 1, 0), delays.length - 1);
	return delays[index] ?? 0;
}

/**
 * Whether an open error means "the connection is not ready", not "this session
 * is broken". The transport rejects a request on a socket that is closed or
 * still opening; a request timeout is deliberately excluded — a slow daemon
 * may already be serving the session.
 */
export function isConnectionNotReadyError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error ?? "");
	return /not connected|connection closed|cannot connect/i.test(message);
}

const defaultWait = (ms: number): Promise<void> =>
	new Promise(resolve => {
		setTimeout(resolve, ms);
	});

/** One scheduler decision, made pure (`spec/ReopenDrive.tla` mirrors it
 *  branch for branch). Driven at two points: before an attempt
 *  (`outcome: null` — cancelled when the intent moved on, exhausted when
 *  no attempts remain, else attempt) and after an attempt settles
 *  (opened/superseded/failed are terminal; transient waits out the
 *  backoff or exhausts). Exhaustion precedence at the pre-attempt point
 *  matches the loop that used to live here: a zero-cap run exhausts
 *  without ever consulting intent. `mustAbandon` is only meaningful on
 *  `exhausted` — the intent still owned the screen when attempts ran
 *  out, so the give-up must be shown, not silent. */
export interface ReopenStepInput {
	intent: ReopenIntent;
	/** Open attempts already issued. */
	attemptsMade: number;
	maxAttempts: number;
	/** The attempt just settled, or null before the first attempt and
	 *  again after a backoff wait. */
	outcome: SessionOpenOutcome["status"] | null;
}

export interface ReopenStep {
	next: "attempt" | "wait" | "opened" | "cancelled" | "superseded" | "failed" | "exhausted";
	/** Attempts still available after this step's accounting. */
	attemptsLeft: number;
	mustAbandon: boolean;
	/** Backoff before the next decision; 0 unless `next` is "wait". */
	delayMs: number;
}

export function reopenStep(input: ReopenStepInput): ReopenStep {
	const { intent, attemptsMade, maxAttempts, outcome } = input;
	const wanted = intent.generationCurrent && intent.wanted;
	const attemptsLeft = Math.max(maxAttempts - attemptsMade, 0);
	if (outcome !== null) {
		if (outcome === "opened" || outcome === "superseded" || outcome === "failed") {
			return { next: outcome, attemptsLeft, mustAbandon: false, delayMs: 0 };
		}
		// transient: the only retryable outcome.
		if (attemptsMade >= maxAttempts) {
			return { next: "exhausted", attemptsLeft: 0, mustAbandon: wanted, delayMs: 0 };
		}
		return { next: "wait", attemptsLeft, mustAbandon: false, delayMs: reopenRetryDelay(attemptsMade) };
	}
	if (attemptsMade >= maxAttempts) {
		return { next: "exhausted", attemptsLeft: 0, mustAbandon: wanted, delayMs: 0 };
	}
	if (!wanted) return { next: "cancelled", attemptsLeft, mustAbandon: false, delayMs: 0 };
	return { next: "attempt", attemptsLeft, mustAbandon: false, delayMs: 0 };
}

/** One attempt, with a thrown request folded into the same outcome the caller
 *  would have returned — an exception must not escape the retry chain and turn
 *  a refused open into a silent one. */
async function settleOpen(
	open: SessionReopenOptions["open"],
	sessionId: string,
	mode: SessionOpenMode,
): Promise<SessionOpenOutcome> {
	try {
		return await open(sessionId, mode);
	} catch (error) {
		return isConnectionNotReadyError(error) ? { status: "transient", error } : { status: "failed", error };
	}
}

/** Re-open one session with bounded backoff; resolves once it is open, the
 *  user left, another open took over, or a non-transient failure settled it.
 *  All decisions go through `reopenStep`; this loop only drives effects
 *  (attempt, wait) and folds errors into the result. */
export async function runSessionReopen(options: SessionReopenOptions): Promise<SessionReopenResult> {
	const maxAttempts = options.maxAttempts ?? SESSION_REOPEN_MAX_ATTEMPTS;
	const wait = options.wait ?? defaultWait;
	const readIntent = (): ReopenIntent =>
		options.intent ? options.intent() : { generationCurrent: options.stillWanted?.() ?? true, wanted: true };
	let attempts = 0;
	let error: unknown = null;
	let outcome: SessionOpenOutcome["status"] | null = null;
	for (;;) {
		const step = reopenStep({ intent: readIntent(), attemptsMade: attempts, maxAttempts, outcome });
		if (step.next === "attempt") {
			attempts++;
			const settled = await settleOpen(options.open, options.sessionId, options.mode ?? "pick");
			outcome = settled.status;
			if (settled.status === "transient" || settled.status === "failed") error = settled.error;
			continue;
		}
		if (step.next === "wait") {
			await wait(step.delayMs);
			outcome = null;
			continue;
		}
		if (step.next === "exhausted") {
			return { status: "exhausted", attempts, error, mustAbandon: step.mustAbandon };
		}
		return {
			status: step.next,
			attempts,
			error: step.next === "failed" || step.next === "cancelled" ? error : null,
		};
	}
}

export interface SessionOpenHooks {
	/** Make this session the current intent. Called by `open` before the first
	 *  `wanted` check; the attempt must never be the thing that records it. */
	select: (sessionId: string) => void;
	/** One open attempt; the scheduler re-issues it with backoff. `mode` is the
	 *  run's intent: a pick may take the screen, a restore must not. */
	open: (sessionId: string, mode: SessionOpenMode) => Promise<SessionOpenOutcome>;
	/** The session the user currently wants; null on the welcome page. */
	wanted: () => string | null;
	/**
	 * Whether this session is already open on screen (its store is the live
	 * one). `open` on the wanted, already-open session is a no-op: re-issuing
	 * it fetched a fresh snapshot and rebuilt the store — the loading
	 * skeleton flashing on every click of the current row (reported from the
	 * bot lane, where the row stays clickable while its chat is open).
	 * Deliberate re-opens (resync, session.reload) go through `restore`,
	 * which never takes this shortcut.
	 */
	alreadyOpen?: (sessionId: string) => boolean;
	/** Ran out of bounded attempts: return to the welcome page with the reason. */
	abandon: (sessionId: string, error: unknown) => void;
	/** Injectable for tests; a real timer by default. */
	wait?: (ms: number) => Promise<void>;
	maxAttempts?: number;
}

/**
 * Owns every open intent for the app, so a user open and the reconnect restore
 * cannot undercut each other.
 *
 * `open` is the user's pick: it records the intent through `select` before the
 * first `wanted` check, because an intent recorded only inside the attempt
 * would let the run cancel itself before that attempt ever runs (the reported
 * "click another session, no request" failure). `restore` deliberately does
 * not record anything — it only re-opens a session the screen already shows,
 * and stops immediately when the user has moved on.
 *
 * Every call starts a new run and supersedes the previous one. A replaced run
 * stops before its next attempt (never after), which is what keeps the newest
 * intent from inheriting a cancellation: the run it replaced cannot fail
 * silently and leave the screen claiming a session nobody is fetching. The
 * winner retries on its own bounded schedule and falls back to the visible
 * failure through `abandon` only when the attempts are used up.
 */
export class SessionOpenScheduler {
	#generation = 0;
	readonly #hooks: SessionOpenHooks;

	constructor(hooks: SessionOpenHooks) {
		this.#hooks = hooks;
	}

	/** User-initiated open (row pick, create, deep link, tab): commits the pick
	 *  first, then retries on the bounded schedule. Opening the session that
	 *  is already wanted and already open settles immediately — no select
	 *  (no mark-read round trip), no attempt, no reload. */
	open(sessionId: string): Promise<SessionReopenResult> {
		if (this.#hooks.wanted() === sessionId && this.#hooks.alreadyOpen?.(sessionId) === true) {
			return Promise.resolve({ status: "opened", attempts: 0, error: null });
		}
		this.#hooks.select(sessionId);
		return this.#start(sessionId, "pick");
	}

	/** Reconnect restore of the session already on screen; never invents intent. */
	restore(sessionId: string): Promise<SessionReopenResult> {
		return this.#start(sessionId, "restore");
	}

	#start(sessionId: string, mode: SessionOpenMode): Promise<SessionReopenResult> {
		const generation = ++this.#generation;
		return runSessionReopen({
			sessionId,
			mode,
			open: this.#hooks.open,
			intent: (): ReopenIntent => ({
				generationCurrent: this.#generation === generation,
				wanted: this.#hooks.wanted() === sessionId,
			}),
			wait: this.#hooks.wait,
			maxAttempts: this.#hooks.maxAttempts,
		}).then(result => {
			// The pure step decided abandonment at exhaustion time; the
			// scheduler only performs it.
			if (result.status === "exhausted" && result.mustAbandon === true) {
				this.#hooks.abandon(sessionId, result.error);
			}
			return result;
		});
	}
}
