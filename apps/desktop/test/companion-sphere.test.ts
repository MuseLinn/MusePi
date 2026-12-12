import { describe, expect, test } from "bun:test";
import { mouthPath, mouthQuadPoints, SPHERE_C, SPHERE_R } from "@musepi/client-core/src/lib/companion-face";
import {
	clipRingToFrontHorizon,
	mapOnSphereST,
	projectFaceRing,
	projectOnSphere,
	projectOpenPolyline,
	projectRingOnSphere,
} from "@musepi/client-core/src/lib/companion-sphere";

describe("companion sphere — r22 Rodrigues map", () => {
	test("the origin stays on the front pole", () => {
		expect(mapOnSphereST(0, 0)).toEqual([0, 0, 1]);
	});

	test("the map is not the old planar lift z = √(1-r²)", () => {
		const x = 0.5;
		const [sx, sy, sz] = mapOnSphereST(x, 0);
		const planar = Math.sqrt(1 - x * x);
		expect(sz).toBeCloseTo(Math.cos(x), 10);
		expect(sx).toBeCloseTo(Math.sin(x), 10);
		expect(sy).toBe(0);
		expect(Math.abs(sz - planar)).toBeGreaterThan(0.01);
	});

	test("an untilted point lands on the orthographic (x, y) of the ST map", () => {
		const faceX = SPHERE_C + 0.4 * SPHERE_R;
		const faceY = SPHERE_C - 0.25 * SPHERE_R;
		const pr = projectOnSphere(faceX, faceY, { pitch: 0, yaw: 0, roll: 0 });
		const [nx, ny, nz] = mapOnSphereST(0.4, -0.25);
		expect(pr.x).toBeCloseTo(SPHERE_C + nx * SPHERE_R, 8);
		expect(pr.y).toBeCloseTo(SPHERE_C + ny * SPHERE_R, 8);
		expect(pr.z).toBeCloseTo(nz, 8);
		expect(pr.vis).toBe(true);
	});

	test("a downward pointer pitch (+Y, negative Rx) nods the front pole down the screen", () => {
		const front = projectOnSphere(SPHERE_C, SPHERE_C, { pitch: -7.7 * (Math.PI / 180), yaw: 0, roll: 0 });
		expect(front.y).toBeGreaterThan(SPHERE_C);
		expect(front.vis).toBe(true);
		const up = projectOnSphere(SPHERE_C, SPHERE_C, { pitch: 7.7 * (Math.PI / 180), yaw: 0, roll: 0 });
		expect(up.y).toBeLessThan(SPHERE_C);
	});

	test("yaw slides a centred point sideways and keeps it on the front", () => {
		const right = projectOnSphere(SPHERE_C, SPHERE_C, { pitch: 0, yaw: 9.9 * (Math.PI / 180), roll: 0 });
		expect(right.x).toBeGreaterThan(SPHERE_C);
		expect(right.vis).toBe(true);
	});
});

describe("companion sphere — front-horizon clip", () => {
	test("a fully front ring is left alone and not sealed by an arc", () => {
		const ring = projectRingOnSphere(
			[
				[SPHERE_C - 20, SPHERE_C - 20],
				[SPHERE_C + 20, SPHERE_C - 20],
				[SPHERE_C + 20, SPHERE_C + 20],
				[SPHERE_C - 20, SPHERE_C + 20],
			],
			{ pitch: 0, yaw: 0, roll: 0 },
		);
		const clipped = clipRingToFrontHorizon(ring);
		expect(clipped.hidden).toBe(false);
		expect(clipped.closedByArc).toBe(false);
		expect(clipped.pts).toHaveLength(ring.pts.length);
	});

	test("a ring rotated onto the back hemisphere is hidden", () => {
		const ring = projectRingOnSphere(
			[
				[SPHERE_C - 16, SPHERE_C - 16],
				[SPHERE_C + 16, SPHERE_C - 16],
				[SPHERE_C + 16, SPHERE_C + 16],
				[SPHERE_C - 16, SPHERE_C + 16],
			],
			{ pitch: 0, yaw: Math.PI, roll: 0 },
		);
		const clipped = clipRingToFrontHorizon(ring);
		expect(clipped.hidden).toBe(true);
		expect(clipped.pts).toEqual([]);
	});

	test("a ring that crosses the limb is sealed with a horizon arc", () => {
		const ring = projectRingOnSphere(
			[
				[SPHERE_C - 90, SPHERE_C - 40],
				[SPHERE_C + 90, SPHERE_C - 40],
				[SPHERE_C + 90, SPHERE_C + 40],
				[SPHERE_C - 90, SPHERE_C + 40],
			],
			{ pitch: 0, yaw: 1.2, roll: 0 },
		);
		const clipped = clipRingToFrontHorizon(ring);
		expect(clipped.hidden).toBe(false);
		expect(clipped.closedByArc).toBe(true);
		expect(clipped.pts.some(p => p.onHorizon)).toBe(true);
	});

	test("projectFaceRing hides a fully back ring and keeps a front one drawable", () => {
		const pts: Array<[number, number]> = [
			[SPHERE_C - 12, SPHERE_C - 10],
			[SPHERE_C + 12, SPHERE_C - 10],
			[SPHERE_C + 12, SPHERE_C + 10],
			[SPHERE_C - 12, SPHERE_C + 10],
		];
		expect(projectFaceRing(pts, { pitch: 0, yaw: 0, roll: 0 }).hidden).toBe(false);
		expect(projectFaceRing(pts, { pitch: 0, yaw: Math.PI, roll: 0 }).hidden).toBe(true);
	});

	test("an open mouth stroke is projected without inventing a closing arc", () => {
		const stroke: Array<[number, number]> = [
			[SPHERE_C - 18, SPHERE_C + 30],
			[SPHERE_C, SPHERE_C + 38],
			[SPHERE_C + 18, SPHERE_C + 30],
		];
		const out = projectOpenPolyline(stroke, { pitch: 0, yaw: 0, roll: 0 });
		expect(out.length).toBe(3);
		expect(out[1][1]).toBeGreaterThan(out[0][1]);
	});
});

describe("product mouth sampling", () => {
	test("mouthQuadPoints starts and ends on the product quadratic", () => {
		const frame = { x: SPHERE_C, y: SPHERE_C + 40, angle: 0 };
		const spec = [16, 6, 22, 0];
		const pts = mouthQuadPoints(frame, spec, 17);
		const path = mouthPath(frame, spec);
		expect(pts[0][0]).toBeCloseTo(SPHERE_C - 16, 6);
		expect(pts[pts.length - 1][0]).toBeCloseTo(SPHERE_C + 16, 6);
		expect(path.startsWith("M")).toBe(true);
		expect(path.includes("Q")).toBe(true);
	});
});
