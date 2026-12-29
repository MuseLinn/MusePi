import { describe, expect, test } from "bun:test";
import {
	createVoiceCancelTracker,
	VOICE_CANCEL_HYSTERESIS_PX,
	VOICE_CANCEL_THRESHOLD_PX,
	voiceCancelProgress,
} from "../src/lib/voice-cancel-gesture";

describe("voiceCancelProgress", () => {
	test("clamps downward drags to 0 and upward drags to [0, 1]", () => {
		expect(VOICE_CANCEL_THRESHOLD_PX).toBe(56);
		expect(VOICE_CANCEL_HYSTERESIS_PX).toBe(8);
		expect(voiceCancelProgress(0)).toBe(0);
		expect(voiceCancelProgress(24)).toBe(0);
		expect(voiceCancelProgress(-28)).toBe(0.5);
		expect(voiceCancelProgress(-56)).toBe(1);
		expect(voiceCancelProgress(-120)).toBe(1);
	});
});

describe("createVoiceCancelTracker", () => {
	test("arms once on upward crossing, holds through hysteresis jitter, and disarms below rearm threshold", () => {
		let detents = 0;
		const tracker = createVoiceCancelTracker(() => {
			detents += 1;
		});

		tracker.start(300);
		// Drag up 40px: not armed yet.
		expect(tracker.move(260)).toEqual({
			active: true,
			armed: false,
			progress: 40 / 56,
			crossed: false,
		});
		expect(detents).toBe(0);

		// Drag up 56px: crosses threshold, fires once.
		expect(tracker.move(244)).toEqual({
			active: true,
			armed: true,
			progress: 1,
			crossed: true,
		});
		expect(detents).toBe(1);

		// Jitter between 50px and 58px: stays armed, does not re-fire.
		expect(tracker.move(250)).toMatchObject({ armed: true, crossed: false });
		expect(tracker.move(242)).toMatchObject({ armed: true, crossed: false });
		expect(detents).toBe(1);

		// Drop back to 48px (56 - 8): disarms cleanly.
		expect(tracker.move(252)).toMatchObject({ armed: false, crossed: false });
		expect(tracker.end()).toEqual({ shouldCancel: false });
	});

	test("returns shouldCancel true when released while armed", () => {
		let detents = 0;
		const tracker = createVoiceCancelTracker(() => {
			detents += 1;
		});
		tracker.start(200);
		tracker.move(130);
		expect(detents).toBe(1);
		expect(tracker.end()).toEqual({ shouldCancel: true });
		// Subsequent end without start does not cancel.
		expect(tracker.end()).toEqual({ shouldCancel: false });
	});

	test("cancel resets tracker state without triggering cancellation", () => {
		const tracker = createVoiceCancelTracker(() => {});
		tracker.start(200);
		tracker.move(120);
		tracker.cancel();
		expect(tracker.end()).toEqual({ shouldCancel: false });
		expect(tracker.move(100)).toEqual({
			active: false,
			armed: false,
			progress: 0,
			crossed: false,
		});
	});
});
