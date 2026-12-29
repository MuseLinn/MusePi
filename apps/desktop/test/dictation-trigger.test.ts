/**
 * Dictation trigger state machine (electron/dictation-trigger.cjs):
 * hold / double-tap / hold-or-double-tap sequences over injected times.
 */
import { describe, expect, test } from "bun:test";
import { createRequire } from "node:module";

const requireCjs = createRequire(import.meta.url);
const { DictationTriggerMachine } = requireCjs("../electron/dictation-trigger.cjs") as {
	DictationTriggerMachine: new (
		mode: string,
	) => {
		handle(event: "press" | "release" | "cancel", now: number): string | null;
		handleTimeout(now: number): string | null;
		reset(): void;
	};
};

function run(machine: InstanceType<typeof DictationTriggerMachine>, steps: [string, number][]): (string | null)[] {
	return steps.map(([event, now]) => machine.handle(event as "press" | "release" | "cancel", now));
}

describe("hold mode", () => {
	test("press starts, release stops, repeats are ignored", () => {
		const machine = new DictationTriggerMachine("hold");
		expect(
			run(machine, [
				["press", 0],
				["press", 50],
				["release", 900],
				["release", 950],
			]),
		).toEqual(["start", null, "stop", null]);
	});
});

describe("doubleTap mode", () => {
	test("two quick taps start hands-free, next press stops", () => {
		const machine = new DictationTriggerMachine("doubleTap");
		expect(
			run(machine, [
				["press", 0],
				["release", 120], // tap 1 (no start yet)
				["press", 300], // within 350ms gap -> start (locked)
				["release", 420], // ignored while locked
				["press", 2000], // stop
				["release", 2120],
			]),
		).toEqual([null, null, "start", null, "stop", null]);
	});

	test("slow taps and long presses never lock", () => {
		const machine = new DictationTriggerMachine("doubleTap");
		expect(
			run(machine, [
				["press", 0],
				["release", 120],
				["press", 800], // gap 680ms > 350ms: new first tap
				["release", 920],
				["press", 2000],
				["release", 2600], // held 600ms: not a tap
				["press", 2800], // previous release was not a tap: no lock
				["release", 2920],
			]),
		).toEqual([null, null, null, null, null, null, null, null]);
	});
});

describe("holdOrDoubleTap mode", () => {
	test("long hold stops on release", () => {
		const machine = new DictationTriggerMachine("holdOrDoubleTap");
		expect(
			run(machine, [
				["press", 0],
				["release", 1500],
			]),
		).toEqual(["start", "stop"]);
	});

	test("quick tap then second quick tap locks hands-free", () => {
		const machine = new DictationTriggerMachine("holdOrDoubleTap");
		expect(
			run(machine, [
				["press", 0],
				["release", 120], // pending
				["press", 300], // candidate
				["release", 420], // lock
				["release", 500], // ignored (already released)
				["press", 3000], // stop
				["release", 3120],
			]),
		).toEqual(["start", "pending", null, "lock", null, "stop", null]);
	});

	test("quick tap expires to stop when no second tap arrives", () => {
		const machine = new DictationTriggerMachine("holdOrDoubleTap");
		expect(machine.handle("press", 0)).toBe("start");
		expect(machine.handle("release", 120)).toBe("pending");
		expect(machine.handleTimeout(300)).toBeNull(); // gap not yet elapsed
		expect(machine.handleTimeout(500)).toBe("stop");
		expect(machine.handle("release", 600) === null).toBe(true);
	});

	test("second press held long stops on its release instead of locking", () => {
		const machine = new DictationTriggerMachine("holdOrDoubleTap");
		expect(
			run(machine, [
				["press", 0],
				["release", 120],
				["press", 300],
				["release", 1200],
			]),
		).toEqual(["start", "pending", null, "stop"]);
	});

	test("reset returns to idle from locked", () => {
		const machine = new DictationTriggerMachine("holdOrDoubleTap");
		run(machine, [
			["press", 0],
			["release", 120],
			["press", 300],
			["release", 420],
		]);
		machine.reset();
		expect(machine.handle("press", 5000)).toBe("start");
	});
});

describe("toggle mode and cancel transitions", () => {
	test("toggle fires on clean release and ignores cancelled taps", () => {
		const machine = new DictationTriggerMachine("toggle");
		expect(
			run(machine, [
				["press", 0],
				["release", 120],
				["press", 500],
				["cancel", 560],
				["release", 620],
			]),
		).toEqual([null, "toggle", null, null, null]);
	});

	test("hold cancels active recording cleanly", () => {
		const machine = new DictationTriggerMachine("hold");
		expect(
			run(machine, [
				["press", 0],
				["cancel", 80],
				["release", 150],
				["press", 500],
			]),
		).toEqual(["start", "cancel", null, "start"]);
	});

	test("doubleTap clears a cancelled first tap but preserves locked recording", () => {
		const machine = new DictationTriggerMachine("doubleTap");
		expect(
			run(machine, [
				["press", 0],
				["cancel", 50],
				["release", 100],
				["press", 200],
				["release", 300],
				["press", 450], // locks hands-free
				["cancel", 600], // e.g. Alt+Tab while hands-free stays locked
				["press", 900], // stops locked session
			]),
		).toEqual([null, null, null, null, null, "start", null, "stop"]);
	});

	test("holdOrDoubleTap cancels transient states and preserves locked recording", () => {
		const machine = new DictationTriggerMachine("holdOrDoubleTap");
		expect(
			run(machine, [
				["press", 0],
				["cancel", 50],
				["release", 100],
				["press", 300],
				["release", 380], // pendingLock
				["cancel", 420], // cancelled pendingLock
				["press", 1000],
				["release", 1080],
				["press", 1200],
				["release", 1280], // locked
				["cancel", 1500], // stays locked
				["press", 2000], // stops locked session
			]),
		).toEqual([
			"start",
			"cancel",
			null,
			"start",
			"pending",
			"cancel",
			"start",
			"pending",
			null,
			"lock",
			null,
			"stop",
		]);
	});
});
