import { describe, expect, test } from "bun:test";
import { type PetVoiceSnapshot, petVoiceState } from "../src/pet-voice-state";

/**
 * The pet mic button used to render a locally-timed busy pulse that knew
 * nothing about the real dictation phase. It now derives from the main
 * window's pushed snapshot; this pins the derivation table, including the
 * precedence calls: a live phase beats a stale error string (the hook's
 * error auto-dismisses on its own timer), and an authoritative starting
 * snapshot beats the error channels.
 */

const snap = (partial: Partial<PetVoiceSnapshot>): PetVoiceSnapshot => ({
	phase: "idle",
	error: null,
	starting: false,
	...partial,
});

describe("petVoiceState", () => {
	test("no snapshot and nothing pending is idle", () => {
		expect(petVoiceState(null, false, false)).toBe("idle");
		expect(petVoiceState(snap({}), false, false)).toBe("idle");
	});

	test("a click awaiting its first snapshot reads as starting", () => {
		expect(petVoiceState(null, true, false)).toBe("starting");
		expect(petVoiceState(snap({}), true, false)).toBe("starting");
	});

	test("the first-use setup dialog in flight also reads as starting", () => {
		expect(petVoiceState(snap({ starting: true }), false, false)).toBe("starting");
	});

	test("engine phases pass through untouched", () => {
		expect(petVoiceState(snap({ phase: "recording" }), true, false)).toBe("recording");
		expect(petVoiceState(snap({ phase: "transcribing" }), false, false)).toBe("transcribing");
	});

	test("a live phase beats a stale error string", () => {
		expect(petVoiceState(snap({ phase: "recording", error: "stale failure" }), false, false)).toBe("recording");
	});

	test("a snapshot error beats the local pending window, from either channel", () => {
		expect(petVoiceState(snap({ error: "microphone unavailable" }), true, false)).toBe("error");
		expect(petVoiceState(null, true, true)).toBe("error");
		expect(petVoiceState(snap({}), false, true)).toBe("error");
	});

	test("an in-flight setup (snapshot starting) beats error channels — repeat clicks during first-use setup stay starting", () => {
		expect(petVoiceState(snap({ starting: true, error: "stale failure" }), false, false)).toBe("starting");
		// The safety timer of a repeat click fires localError while the dialog
		// is legitimately still downloading: the snapshot is authoritative.
		expect(petVoiceState(snap({ starting: true }), true, true)).toBe("starting");
	});
});
