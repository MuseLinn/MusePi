/**
 * Follow-gaze travel and head pose for the builtin companion (r22 C2).
 *
 * Authoring / attention=0 (idle look=0.18, happy, and other rest expressions
 * that carry a look) keeps `GAZE_TRAVEL_ABSORB = { x: 42, y: 42 }` so rest
 * mouths do not jump relative to the r16–r21 previews. That 42 is a
 * compatibility value, not an anatomy value.
 *
 * Once follow attention rises, X and Y both blend from 42 toward the
 * anatomy `al()` micro-translations. Head yaw/pitch come from the same
 * table, then multiplied by `Zb*hold = 0.55`. `gazeShapeMul` scales only
 * the turn, never the translation. Pitch is `demoPitch - headY * attention
 * * …` so +Y is a nod down and −Y is a look up.
 *
 * Headphones stay a 2D overlay: `HP_TX=6`, `HP_TY=8`, yaw/pitch = 0, and
 * only on the default gold sphere.
 */
import { SPHERE_R } from "@musepi/client-core/src/lib/companion-face";

/** Rest / authoring travel, used while attention is 0. */
export const GAZE_TRAVEL_ABSORB = { x: 42, y: 42 } as const;

export const GAZE_HOLD = 0.55;
export const GAZE_YAW_SPHERE_DEG = 18;
export const GAZE_PITCH_SPHERE_DEG = 14;
export const GAZE_YAW_SHAPE_DEG = 26;
export const GAZE_PITCH_SHAPE_DEG = 19;
export const GAZE_PX_SPHERE = 0.03;
export const GAZE_PY_SPHERE = 0.024;
export const GAZE_PX_SHAPE = 0.07;
export const GAZE_PY_SHAPE = 0.055;

/** 2D body lean, in degrees, at full horizontal follow attention. */
export const GAZE_HEAD_ROLL_ABSORB_DEG = 4;

/** Headphones: 2D shift only. Never a 3D yaw/pitch. */
export const HP_TX_ABSORB = 6;
export const HP_TY_ABSORB = 8;

export type GazeAbsorb = {
	yawDeg: number;
	pitchDeg: number;
	faceX: number;
	faceY: number;
	kind: "sphere" | "shape";
};

export function gazeAbsorbForShape(isSphere: boolean, radius: number = SPHERE_R): GazeAbsorb {
	if (isSphere) {
		return {
			yawDeg: GAZE_YAW_SPHERE_DEG * GAZE_HOLD,
			pitchDeg: GAZE_PITCH_SPHERE_DEG * GAZE_HOLD,
			faceX: GAZE_PX_SPHERE * radius,
			faceY: GAZE_PY_SPHERE * radius,
			kind: "sphere",
		};
	}
	return {
		yawDeg: GAZE_YAW_SHAPE_DEG * GAZE_HOLD,
		pitchDeg: GAZE_PITCH_SHAPE_DEG * GAZE_HOLD,
		faceX: GAZE_PX_SHAPE * radius,
		faceY: GAZE_PY_SHAPE * radius,
		kind: "shape",
	};
}

/**
 * Face-plane travel at a given follow attention. Rest (attention=0) stays
 * on the compatibility 42; follow blends both axes toward the anatomy
 * micro-translation. Do not leave the follow X axis on 42.
 */
export function faceTravelForAttention(
	attention: number,
	isSphere: boolean,
	radius: number = SPHERE_R,
): { x: number; y: number } {
	const att = Math.max(0, Math.min(1, attention));
	const follow = gazeAbsorbForShape(isSphere, radius);
	return {
		x: GAZE_TRAVEL_ABSORB.x * (1 - att) + follow.faceX * att,
		y: GAZE_TRAVEL_ABSORB.y * (1 - att) + follow.faceY * att,
	};
}

export type FollowHeadPose = {
	yaw: number;
	pitch: number;
	roll: number;
	gazeShapeMul: number;
};

/**
 * Head Euler, in radians, for the face projector.
 * `gazeShapeMul` (heart 0.6, wedge 0.55) scales rotation only.
 */
export function followHeadPose(opts: {
	headX: number;
	headY: number;
	attention: number;
	isSphere: boolean;
	gazeShapeMul?: number;
	demoYaw?: number;
	demoPitch?: number;
	demoRoll?: number;
	radius?: number;
}): FollowHeadPose {
	const att = Math.max(0, Math.min(1, opts.attention));
	const mul = opts.gazeShapeMul == null ? 1 : opts.gazeShapeMul;
	const absorb = gazeAbsorbForShape(opts.isSphere, opts.radius ?? SPHERE_R);
	const toRad = Math.PI / 180;
	return {
		yaw: (opts.demoYaw || 0) + opts.headX * att * mul * absorb.yawDeg * toRad,
		// Face-space / CSS y grows downward. A positive Rx sends a front
		// point up the screen, so follow pitch takes the opposite sign of
		// headY: a pointer below the pet (+Y) is a nod down.
		pitch: (opts.demoPitch || 0) - opts.headY * att * mul * absorb.pitchDeg * toRad,
		roll: (opts.demoRoll || 0) * toRad,
		gazeShapeMul: mul,
	};
}

export type HeadphonePose2D = {
	yaw: 0;
	pitch: 0;
	tx: number;
	ty: number;
	roll: 0;
	scale: number;
};

/** 2D headset shift. yaw/pitch are always 0. */
export function headphonePose2D(headX: number, headY: number, attention: number): HeadphonePose2D {
	const att = Math.max(0, Math.min(1, attention));
	return {
		yaw: 0,
		pitch: 0,
		tx: headX * att * HP_TX_ABSORB,
		ty: headY * att * HP_TY_ABSORB,
		roll: 0,
		scale: 1,
	};
}

/** Headphones appear only on the default gold sphere, never on capsule / heart / … */
export function headphonesAllowedForBody(bodyName: string | null | undefined): boolean {
	return !bodyName || bodyName === "sphere";
}
