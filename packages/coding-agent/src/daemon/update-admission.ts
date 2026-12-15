/**
 * Daemon admission lock for the desktop update handoff.
 *
 * The shell engages it only after an idle inspection, immediately before it
 * stops the daemon and hands the process to the installer. Refusing new work
 * for that window is better than starting a turn the install would kill: the
 * client keeps the message and retries after the relaunch. A handoff that
 * fails releases the lock, so the daemon returns to normal.
 *
 * Generations follow dsh `installDesktopUpdateTaskControl`: engaging mints
 * the next generation, and a successful release advances it again — so a
 * late unlock carrying an older attempt's generation can never open a newer
 * attempt's lock. `release()` without a generation is the legacy
 * unconditional path (older shells); tokened releases mismatch as no-ops.
 */

/** Stable prefix clients match on, same `CODE: message` shape as SESSION_BUSY. */
export const UPDATE_ADMISSION_ERROR_CODE = "UPDATE_RESTART_PENDING";

export class UpdateAdmissionLock {
	#engagedAt: number | null = null;
	#generation = 0;

	get engaged(): boolean {
		return this.#engagedAt !== null;
	}

	/** Epoch ms when the lock engaged; null while admitted. */
	get engagedAt(): number | null {
		return this.#engagedAt;
	}

	/** The current lock generation (0 before the first engagement). While
	 *  engaged this is the token a matching `release` must present. */
	get generation(): number {
		return this.#generation;
	}

	/** Engage for the handoff and return its generation token. Already
	 *  engaged keeps the first instant and returns the same token. */
	engage(): number {
		if (this.#engagedAt !== null) return this.#generation;
		this.#engagedAt = Date.now();
		return ++this.#generation;
	}

	/** Release after a failed handoff, advancing the generation so any
	 *  in-flight lock attempt holding the old token is superseded. With a
	 *  token, only the owning generation releases — a late unlock from an
	 *  older attempt is a no-op and leaves the current lock engaged. */
	release(generation?: number): boolean {
		if (this.#engagedAt === null) {
			if (generation === undefined) this.#generation++;
			return false;
		}
		if (generation !== undefined && generation !== this.#generation) return false;
		this.#engagedAt = null;
		this.#generation++;
		return true;
	}

	/** Throw the retryable refusal for one new-work entry point. */
	assertAdmitted(): void {
		if (this.#engagedAt === null) return;
		throw new Error(`${UPDATE_ADMISSION_ERROR_CODE}: MusePi is restarting to install an update; retry in a moment`);
	}
}
