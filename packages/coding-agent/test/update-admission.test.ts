import { describe, expect, it } from "bun:test";
import { UPDATE_ADMISSION_ERROR_CODE, UpdateAdmissionLock } from "@musepi/pi-coding-agent/daemon/update-admission";

/**
 * The lock is the only thing standing between an idle check and a new turn
 * starting while the process is handed to the installer.
 */
describe("UpdateAdmissionLock", () => {
	it("admits work until engaged", () => {
		const lock = new UpdateAdmissionLock();
		expect(() => lock.assertAdmitted()).not.toThrow();
		expect(lock.engage()).toBe(1);
		expect(lock.engaged).toBe(true);
		expect(() => lock.assertAdmitted()).toThrow(UPDATE_ADMISSION_ERROR_CODE);
	});

	it("keeps the first engagement instant and token", () => {
		const lock = new UpdateAdmissionLock();
		const token = lock.engage();
		const first = lock.engagedAt;
		expect(lock.engage()).toBe(token);
		expect(lock.engagedAt).toBe(first);
	});

	it("releases a failed handoff", () => {
		const lock = new UpdateAdmissionLock();
		lock.engage();
		expect(lock.release()).toBe(true);
		expect(lock.engaged).toBe(false);
		expect(() => lock.assertAdmitted()).not.toThrow();
		expect(lock.release()).toBe(false);
	});

	it("a late unlock carrying an older generation does not open the current lock", () => {
		const lock = new UpdateAdmissionLock();
		const first = lock.engage();
		expect(lock.release(first)).toBe(true);
		const second = lock.engage();
		expect(second).toBeGreaterThan(first);
		// The first attempt's delayed unlock lands now: it must not release
		// the second attempt's lock.
		expect(lock.release(first)).toBe(false);
		expect(lock.engaged).toBe(true);
		expect(() => lock.assertAdmitted()).toThrow(UPDATE_ADMISSION_ERROR_CODE);
		expect(lock.release(second)).toBe(true);
		expect(lock.engaged).toBe(false);
	});

	it("an unknown generation never releases an engaged lock", () => {
		const lock = new UpdateAdmissionLock();
		lock.engage();
		expect(lock.release(999)).toBe(false);
		expect(lock.engaged).toBe(true);
	});

	it("reports the refusal as retryable", () => {
		const lock = new UpdateAdmissionLock();
		lock.engage();
		expect(() => lock.assertAdmitted()).toThrow(/retry/);
	});
});
