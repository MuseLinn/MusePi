import { randomInt } from "node:crypto";

/**
 * Short-lived, single-use pairing codes for the MusePi mobile app.
 *
 * A code is the no-camera path into a LAN share: the app posts it to the
 * daemon's loopback-bridged `pair.resolve` endpoint and gets back the share's
 * web link, so the user can type six digits instead of a URL. Two properties
 * are load-bearing and easy to lose:
 *
 * - **Single use.** A code is spent the moment it resolves. The dialog shows
 *   the code on screen, so a code that kept working for its whole TTL would
 *   also keep working for anyone who photographed the screen.
 * - **Bounded lifetime.** Unused codes expire; the TTL bounds the window in
 *   which a leaked-but-unused code is worth anything.
 *
 * Kept transport-free so the endpoint's contract is testable without standing
 * up a socket, and so a host without a daemon (the TUI's own LAN share) can
 * mint codes from the same rules.
 */

/** How long an unused code stays resolvable. */
export const PAIR_CODE_TTL_MS = 10 * 60 * 1000;
/** Failed resolve attempts before live 6-digit codes are invalidated. */
export const PAIR_CODE_MAX_FAILED_ATTEMPTS = 5;

interface Entry {
	webLink: string;
	expiresAt: number;
	failures: number;
}

export class PairCodes {
	#entries = new Map<string, Entry>();

	/**
	 * Mint a code bound to `webLink`. `now` is injectable so tests can drive
	 * expiry without waiting.
	 */
	mint(webLink: string, now = Date.now()): { code: string; expiresAt: number } {
		this.prune(now);
		let code = "";
		do {
			code = String(randomInt(100000, 1000000));
		} while (this.#entries.has(code));
		const expiresAt = now + PAIR_CODE_TTL_MS;
		this.#entries.set(code, { webLink, expiresAt, failures: 0 });
		return { code, expiresAt };
	}

	/**
	 * Spend `code`: the link comes back exactly once, or null when the code is
	 * unknown, already spent, or expired. Failed lookups count against live
	 * codes and invalidate them after {@link PAIR_CODE_MAX_FAILED_ATTEMPTS}.
	 */
	spend(code: string, now = Date.now()): string | null {
		const entry = this.#entries.get(code);
		// Unknown includes already-spent — a spent code is deleted, not marked.
		if (!entry) {
			this.#recordFailure(now);
			return null;
		}
		this.#entries.delete(code);
		if (entry.expiresAt < now) {
			this.#recordFailure(now);
			return null;
		}
		return entry.webLink;
	}

	#recordFailure(now: number): void {
		this.prune(now);
		for (const [liveCode, entry] of this.#entries) {
			entry.failures += 1;
			if (entry.failures >= PAIR_CODE_MAX_FAILED_ATTEMPTS) {
				this.#entries.delete(liveCode);
			}
		}
	}

	/** Drop expired codes. Called lazily from mint(). */
	prune(now = Date.now()): void {
		for (const [code, entry] of this.#entries) {
			if (entry.expiresAt < now) this.#entries.delete(code);
		}
	}

	/** Forget every code — sharing stopped, so none of them lead anywhere. */
	clear(): void {
		this.#entries.clear();
	}

	/** Live (unspent, unexpired) code count. */
	get size(): number {
		return this.#entries.size;
	}
}

const PAIR_RESOLVE_WINDOW_MS = 60_000;
const PAIR_RESOLVE_MAX_FAILURES = 8;
/** Maximum distinct peer IPs retained in {@link PairResolveLimiter} (LRU cap). */
export const MAX_PAIR_LIMITER_ENTRIES = 1024;

/** Per-peer failure budget for `pair.resolve`. Six-digit codes are guessable
 *  on a LAN unless failed attempts are capped. */
export class PairResolveLimiter {
	#failures = new Map<string, { count: number; resetAt: number }>();
	readonly #maxEntries: number;

	constructor(maxEntries = MAX_PAIR_LIMITER_ENTRIES) {
		this.#maxEntries = Math.max(1, Math.floor(maxEntries));
	}

	allowed(peer: string, now = Date.now()): boolean {
		const entry = this.#failures.get(peer);
		if (!entry) return true;
		if (entry.resetAt <= now) {
			this.#failures.delete(peer);
			return true;
		}
		// Refresh LRU recency.
		this.#failures.delete(peer);
		this.#failures.set(peer, entry);
		return entry.count < PAIR_RESOLVE_MAX_FAILURES;
	}

	fail(peer: string, now = Date.now()): void {
		const entry = this.#failures.get(peer);
		if (!entry || entry.resetAt <= now) {
			this.#failures.delete(peer);
			if (this.#failures.size >= this.#maxEntries) this.#pruneAndEvict(now);
			this.#failures.set(peer, { count: 1, resetAt: now + PAIR_RESOLVE_WINDOW_MS });
			return;
		}
		entry.count += 1;
		// Refresh LRU recency.
		this.#failures.delete(peer);
		this.#failures.set(peer, entry);
	}

	/** Tracked peer entry count (diagnostics/tests). */
	get size(): number {
		return this.#failures.size;
	}

	#pruneAndEvict(now: number): void {
		for (const [key, entry] of this.#failures) {
			if (entry.resetAt <= now) this.#failures.delete(key);
		}
		while (this.#failures.size >= this.#maxEntries) {
			const oldest = this.#failures.keys().next().value;
			if (oldest === undefined) break;
			this.#failures.delete(oldest);
		}
	}
}
