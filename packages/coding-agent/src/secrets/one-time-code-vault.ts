/**
 * In-memory one-time-code vault (daemon process only).
 *
 * A code exists for at most {@link ONE_TIME_CODE_TTL_MS}, bound to the asking
 * owner (bot id, else session id) + its canonical https origin. Claiming is an
 * atomic single-winner transition (held → claimed → spent); a page that
 * explicitly did not run the fill may restore the claim, while an uncertain
 * fill stays spent and is never replayed. Nothing here touches disk, the
 * vault, env or logs; the value is never returned to the model.
 */

export const ONE_TIME_CODE_TTL_MS = 10 * 60_000;
export const ONE_TIME_CODE_MIN_LENGTH = 4;
export const ONE_TIME_CODE_MAX_LENGTH = 12;

export type OneTimeCodeErrorCode = "missing" | "expired" | "origin-mismatch" | "already-used" | "invalid";

export class OneTimeCodeError extends Error {
	readonly code: OneTimeCodeErrorCode;
	constructor(code: OneTimeCodeErrorCode, message: string) {
		super(message);
		this.name = "OneTimeCodeError";
		this.code = code;
	}
}

/**
 * Canonicalize a URL to its origin for one-time-code binding. Strict https
 * only (no plain http, even localhost) and no embedded credentials; path,
 * query and fragment are normalized away.
 */
export function normalizeOneTimeCodeOrigin(raw: unknown): string {
	if (typeof raw !== "string" || raw.trim() === "") {
		throw new Error("origin must be an https URL");
	}
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		throw new Error("origin must be an https URL");
	}
	if (url.username || url.password) {
		throw new Error("origin must not contain credentials");
	}
	if (url.protocol !== "https:") {
		throw new Error("origin must be an https URL");
	}
	return url.origin;
}

/**
 * Remove whitespace; allow alphanumeric segments joined by single hyphens
 * (`12-34 56`); 4–12 alphanumeric characters total. Hyphens are formatting
 * only and are stripped from the canonical code stored/typed.
 */
export function normalizeOneTimeCode(raw: unknown): string {
	if (typeof raw !== "string") throw new OneTimeCodeError("invalid", "Enter the 4–12 character verification code");
	const compact = raw.replace(/\s+/g, "");
	if (!/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(compact)) {
		throw new OneTimeCodeError("invalid", "The code must be 4–12 letters or digits, with single hyphens allowed");
	}
	const code = compact.replace(/-/g, "");
	if (code.length < ONE_TIME_CODE_MIN_LENGTH || code.length > ONE_TIME_CODE_MAX_LENGTH) {
		throw new OneTimeCodeError("invalid", "The code must be 4–12 letters or digits");
	}
	return code;
}

type OneTimeCodeState = "held" | "claimed" | "spent";

export interface StoredOneTimeCode {
	ownerKey: string;
	origin: string;
	code: string;
	expiresAt: number;
	state: OneTimeCodeState;
	claimId?: string;
}

export interface OneTimeCodeInspection {
	origin: string;
	expiresAt: number;
}

export interface OneTimeCodeClaim {
	code: string;
	claimId: string;
}

export class OneTimeCodeVault {
	readonly #codes = new Map<string, StoredOneTimeCode>();
	readonly #now: () => number;
	readonly #ttlMs: number;
	#claimSeq = 0;

	constructor(options: { now?: () => number; ttlMs?: number } = {}) {
		this.#now = options.now ?? Date.now;
		this.#ttlMs = options.ttlMs ?? ONE_TIME_CODE_TTL_MS;
	}

	/** Replace any previous code for this owner and store a validated code. */
	issue(ownerKey: string, origin: string, rawCode: unknown): number {
		const canonicalOrigin = normalizeOneTimeCodeOrigin(origin);
		const code = normalizeOneTimeCode(rawCode);
		const expiresAt = this.#now() + this.#ttlMs;
		this.#codes.set(ownerKey, { ownerKey, origin: canonicalOrigin, code, expiresAt, state: "held" });
		return expiresAt;
	}

	clear(ownerKey: string): void {
		this.#codes.delete(ownerKey);
	}

	/** Inspect the bound code without consuming it (no value leaves this object). */
	inspect(ownerKey: string, origin: string): OneTimeCodeInspection {
		const entry = this.#forOrigin(ownerKey, origin);
		if (entry.state === "spent" || entry.state === "claimed") {
			throw new OneTimeCodeError(
				"already-used",
				"The one-time code was already used; ask the user with request_one_time_code again",
			);
		}
		return { origin: entry.origin, expiresAt: entry.expiresAt };
	}

	/**
	 * Atomic claim (single winner): held → claimed. Concurrent callers after
	 * the first see `already-used`; an uncertain fill stays claimed/spent and
	 * is never replayed. Returns the code for the daemon's own CDP fill only.
	 */
	claim(ownerKey: string, origin: string): OneTimeCodeClaim {
		const entry = this.#forOrigin(ownerKey, origin);
		if (entry.state === "spent" || entry.state === "claimed") {
			throw new OneTimeCodeError(
				"already-used",
				"The one-time code was already used; ask the user with request_one_time_code again",
			);
		}
		const claimId = `${this.#now()}-${++this.#claimSeq}`;
		entry.state = "claimed";
		entry.claimId = claimId;
		return { code: entry.code, claimId };
	}

	/** A page explicitly did not execute the fill: return this claim to held. */
	restore(ownerKey: string, origin: string, claimId: string): boolean {
		const canonicalOrigin = normalizeOneTimeCodeOrigin(origin);
		const entry = this.#codes.get(ownerKey);
		if (!entry) return false;
		if (entry.expiresAt <= this.#now()) {
			this.#codes.delete(ownerKey);
			return false;
		}
		if (entry.state !== "claimed" || entry.claimId !== claimId || entry.origin !== canonicalOrigin) return false;
		entry.state = "held";
		entry.claimId = undefined;
		return true;
	}

	/** Mark a claim spent (success OR uncertain outcome). Kept until expiry so
	 *  a second use fails as already-used and the value stays out of reuse. */
	finish(ownerKey: string, claimId: string): boolean {
		const entry = this.#codes.get(ownerKey);
		if (!entry || entry.state !== "claimed" || entry.claimId !== claimId) return false;
		entry.state = "spent";
		entry.claimId = undefined;
		return true;
	}

	/** Drop expired entries (housekeeping; claim/restore also enforce TTL). */
	sweep(): void {
		const now = this.#now();
		for (const [owner, entry] of this.#codes) {
			if (entry.expiresAt <= now) this.#codes.delete(owner);
		}
	}

	/** True only while a code is held and still claimable. */
	has(ownerKey: string): boolean {
		const entry = this.#codes.get(ownerKey);
		if (!entry) return false;
		if (entry.expiresAt <= this.#now()) {
			this.#codes.delete(ownerKey);
			return false;
		}
		return entry.state === "held";
	}

	/** Test-only: current state without exposing the code value. */
	stateOf(ownerKey: string): OneTimeCodeState | "missing" {
		const entry = this.#codes.get(ownerKey);
		if (!entry) return "missing";
		if (entry.expiresAt <= this.#now()) {
			this.#codes.delete(ownerKey);
			return "missing";
		}
		return entry.state;
	}

	clearAll(): void {
		this.#codes.clear();
	}

	#forOrigin(ownerKey: string, origin: string): StoredOneTimeCode {
		const canonicalOrigin = normalizeOneTimeCodeOrigin(origin);
		const entry = this.#codes.get(ownerKey);
		if (!entry) {
			throw new OneTimeCodeError(
				"missing",
				"No one-time code is held for this session; ask with request_one_time_code first",
			);
		}
		if (entry.expiresAt <= this.#now()) {
			this.#codes.delete(ownerKey);
			throw new OneTimeCodeError(
				"expired",
				"The held one-time code expired; ask the user with request_one_time_code again",
			);
		}
		if (entry.origin !== canonicalOrigin) {
			throw new OneTimeCodeError(
				"origin-mismatch",
				`The held one-time code is bound to ${entry.origin}, not ${canonicalOrigin}`,
			);
		}
		return entry;
	}
}

let vaultSingleton: OneTimeCodeVault | undefined;

export function getOneTimeCodeVault(): OneTimeCodeVault {
	vaultSingleton ??= new OneTimeCodeVault();
	return vaultSingleton;
}

/** Test seam: install a fresh vault (or leave undefined to recreate lazily). */
export function setOneTimeCodeVaultForTest(vault: OneTimeCodeVault | undefined): void {
	vaultSingleton = vault;
}

/** Owner key used to bind a code to the asking bot, else the session. */
export function oneTimeCodeOwnerKey(session: {
	botLane?: boolean;
	botId?: string;
	getSessionId?: () => string | null;
}): string {
	if (session.botLane && session.botId?.trim()) return `bot:${session.botId.trim()}`;
	const sessionId = session.getSessionId?.();
	return `session:${sessionId ?? "anonymous"}`;
}
