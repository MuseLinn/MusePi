import { describe, expect, it } from "bun:test";
import { isUpdateRestartPendingError, UPDATE_RESTART_PENDING_PREFIX } from "../src/lib/host-client";

/**
 * The OTA admission refusal must be recognizable renderer-side so the
 * composer can keep the draft, skip the raw daemon error, and show the
 * localized restart notice once (Composer.tsx) instead of pretending the
 * prompt was sent.
 */
describe("isUpdateRestartPendingError", () => {
	it("matches the daemon refusal by its stable prefix", () => {
		expect(
			isUpdateRestartPendingError(
				new Error(`${UPDATE_RESTART_PENDING_PREFIX}: MusePi is restarting to install an update; retry in a moment`),
			),
		).toBe(true);
		expect(isUpdateRestartPendingError(`${UPDATE_RESTART_PENDING_PREFIX}: x`)).toBe(true);
	});

	it("leaves other send failures on the generic path", () => {
		expect(isUpdateRestartPendingError(new Error("session not found: abc"))).toBe(false);
		expect(isUpdateRestartPendingError(new Error("request timeout: session.resume"))).toBe(false);
		expect(isUpdateRestartPendingError(null)).toBe(false);
		expect(isUpdateRestartPendingError(undefined)).toBe(false);
	});
});
