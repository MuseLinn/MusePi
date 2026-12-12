import { describe, expect, test } from "bun:test";
import { GAZE_TRAVEL, SPHERE_R } from "@musepi/client-core/src/lib/companion-face";
import {
	faceTravelForAttention,
	followHeadPose,
	GAZE_HOLD,
	GAZE_PITCH_SHAPE_DEG,
	GAZE_PITCH_SPHERE_DEG,
	GAZE_PX_SHAPE,
	GAZE_PX_SPHERE,
	GAZE_PY_SHAPE,
	GAZE_PY_SPHERE,
	GAZE_TRAVEL_ABSORB,
	GAZE_YAW_SHAPE_DEG,
	GAZE_YAW_SPHERE_DEG,
	gazeAbsorbForShape,
	HP_TX_ABSORB,
	HP_TY_ABSORB,
	headphonePose2D,
	headphonesAllowedForBody,
} from "@musepi/client-core/src/lib/companion-gaze-follow";

describe("companion follow absorb — r22 constants", () => {
	test("authoring rest travel stays at the compatibility 42", () => {
		expect(GAZE_TRAVEL_ABSORB).toEqual({ x: 42, y: 42 });
		expect(GAZE_TRAVEL).toEqual(GAZE_TRAVEL_ABSORB);
		expect(faceTravelForAttention(0, true)).toEqual({ x: 42, y: 42 });
		expect(faceTravelForAttention(0, false)).toEqual({ x: 42, y: 42 });
	});

	test("sphere follow uses al() translations and 0.55 of the anatomy turn", () => {
		const g = gazeAbsorbForShape(true);
		expect(g.kind).toBe("sphere");
		expect(g.yawDeg).toBeCloseTo(GAZE_YAW_SPHERE_DEG * GAZE_HOLD, 10);
		expect(g.pitchDeg).toBeCloseTo(GAZE_PITCH_SPHERE_DEG * GAZE_HOLD, 10);
		expect(g.yawDeg).toBeCloseTo(9.9, 10);
		expect(g.pitchDeg).toBeCloseTo(7.7, 10);
		expect(g.faceX).toBeCloseTo(GAZE_PX_SPHERE * SPHERE_R, 10);
		expect(g.faceY).toBeCloseTo(GAZE_PY_SPHERE * SPHERE_R, 10);
		expect(g.faceX).toBeCloseTo(3.15, 10);
		expect(g.faceY).toBeCloseTo(2.52, 10);
	});

	test("non-sphere follow uses the wider anatomy table, still × 0.55 on the turn", () => {
		const g = gazeAbsorbForShape(false);
		expect(g.kind).toBe("shape");
		expect(g.yawDeg).toBeCloseTo(GAZE_YAW_SHAPE_DEG * GAZE_HOLD, 10);
		expect(g.pitchDeg).toBeCloseTo(GAZE_PITCH_SHAPE_DEG * GAZE_HOLD, 10);
		expect(g.yawDeg).toBeCloseTo(14.3, 10);
		expect(g.pitchDeg).toBeCloseTo(10.45, 10);
		expect(g.faceX).toBeCloseTo(GAZE_PX_SHAPE * SPHERE_R, 10);
		expect(g.faceY).toBeCloseTo(GAZE_PY_SHAPE * SPHERE_R, 10);
		expect(g.faceX).toBeCloseTo(7.35, 10);
		expect(g.faceY).toBeCloseTo(5.775, 10);
	});

	test("follow attention blends both axes off 42 toward the micro-translation", () => {
		const mid = faceTravelForAttention(0.5, true);
		expect(mid.x).toBeCloseTo((42 + 3.15) / 2, 10);
		expect(mid.y).toBeCloseTo((42 + 2.52) / 2, 10);
		const full = faceTravelForAttention(1, true);
		expect(full.x).toBeCloseTo(3.15, 10);
		expect(full.y).toBeCloseTo(2.52, 10);
		// Do not leave the follow X axis parked on the rest 42.
		expect(full.x).toBeLessThan(10);
	});
});

describe("companion follow pose and headphones", () => {
	test("+Y attention nods down and −Y looks up", () => {
		const down = followHeadPose({ headX: 0, headY: 1, attention: 1, isSphere: true });
		const up = followHeadPose({ headX: 0, headY: -1, attention: 1, isSphere: true });
		expect(down.pitch).toBeCloseTo(-7.7 * (Math.PI / 180), 10);
		expect(up.pitch).toBeCloseTo(7.7 * (Math.PI / 180), 10);
	});

	test("gazeShapeMul scales only the turn, never the face translation", () => {
		const heart = followHeadPose({
			headX: 1,
			headY: 1,
			attention: 1,
			isSphere: false,
			gazeShapeMul: 0.6,
		});
		const full = followHeadPose({ headX: 1, headY: 1, attention: 1, isSphere: false });
		expect(heart.yaw).toBeCloseTo(full.yaw * 0.6, 10);
		expect(heart.pitch).toBeCloseTo(full.pitch * 0.6, 10);
		const travel = faceTravelForAttention(1, false);
		expect(travel.x).toBeCloseTo(7.35, 10);
		expect(travel.y).toBeCloseTo(5.775, 10);
	});

	test("headphones stay 2D and only on the default gold sphere", () => {
		const hp = headphonePose2D(1, -1, 1);
		expect(hp.yaw).toBe(0);
		expect(hp.pitch).toBe(0);
		expect(hp.roll).toBe(0);
		expect(hp.tx).toBe(HP_TX_ABSORB);
		expect(hp.ty).toBe(-HP_TY_ABSORB);
		expect(HP_TX_ABSORB).toBe(6);
		expect(HP_TY_ABSORB).toBe(8);
		expect(headphonesAllowedForBody("sphere")).toBe(true);
		expect(headphonesAllowedForBody(undefined)).toBe(true);
		expect(headphonesAllowedForBody("capsule")).toBe(false);
		expect(headphonesAllowedForBody("heart")).toBe(false);
	});
});
