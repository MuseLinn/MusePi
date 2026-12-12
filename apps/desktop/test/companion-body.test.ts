import { describe, expect, test } from "bun:test";
import {
	buildLiveBody,
	isUnionKind,
	lerpContour,
	lerpRadial,
	listBodies,
	polyFromRadial,
	polyOf,
	sampleRadial,
	silhouetteKind,
} from "@musepi/client-core/src/lib/companion-body";

/** Depth of the top indent: how far the mid-cleft sits below the two lobes. */
function cleftDepth(pts: Array<[number, number]>): number {
	let leftPeak = Number.POSITIVE_INFINITY;
	let rightPeak = Number.POSITIVE_INFINITY;
	let cleft = Number.NEGATIVE_INFINITY;
	for (const [x, y] of pts) {
		if (x < -0.1 && y < leftPeak) leftPeak = y;
		if (x > 0.1 && y < rightPeak) rightPeak = y;
		if (Math.abs(x) < 0.25 && y < 0.2 && y > cleft) cleft = y;
	}
	return cleft - (leftPeak + rightPeak) / 2;
}

describe("companion body — r22 mid-morph contour", () => {
	test("the product catalog has the approved concave and wrap bodies, and omits the banned silhouettes", () => {
		const names = new Set(listBodies());
		for (const name of ["sphere", "capsule", "bean", "tablet", "cloud", "heart", "clover"]) {
			expect(names.has(name)).toBe(true);
		}
		for (const banned of ["square", "hex", "house", "noteHint", "note"]) {
			expect(names.has(banned)).toBe(false);
		}
		expect(isUnionKind("balls")).toBe(true);
		expect(isUnionKind("loft")).toBe(true);
		expect(isUnionKind("extrusion")).toBe(true);
		expect(isUnionKind("union")).toBe(true);
		expect(isUnionKind("solid")).toBe(false);
		expect(silhouetteKind("capsule")).toBe("balls");
		expect(silhouetteKind("heart")).toBe("loft");
		expect(silhouetteKind("clover")).toBe("extrusion");
		expect(silhouetteKind("sphere")).toBe("solid");
	});

	test("a settled union snaps to the true-union outline", () => {
		const same = buildLiveBody({ from: "heart", to: "heart", mix: 0 });
		expect(same.displayMode).toBe("true-union");
		expect(same.shapePoly).toEqual(polyOf("heart"));
		const landed = buildLiveBody({ from: "sphere", to: "heart", mix: 0.92 });
		expect(landed.displayMode).toBe("true-union");
		expect(landed.shapePoly).toEqual(polyOf("heart"));
	});

	test("mid-morph into a union or balls body uses contour interpolation, not lerpRadial", () => {
		for (const to of ["heart", "cloud", "clover", "capsule", "bean", "tablet"] as const) {
			const live = buildLiveBody({ from: "sphere", to, mix: 0.5 });
			expect(live.displayMode).toBe("contour-morph");
		}
		const solid = buildLiveBody({ from: "sphere", to: "sphere", mix: 0.5 });
		expect(solid.displayMode).toBe("radial");
		const almost = buildLiveBody({ from: "sphere", to: "heart", mix: 0.91 });
		expect(almost.displayMode).toBe("contour-morph");
	});

	test("contour interpolation keeps a heart notch that radial sampling flattens", () => {
		const contour = lerpContour(polyOf("sphere"), polyOf("heart"), 0.5, 192);
		const radial = polyFromRadial(
			lerpRadial(sampleRadial(polyOf("sphere"), 192), sampleRadial(polyOf("heart"), 192), 0.5),
		);
		const contourDepth = cleftDepth(contour);
		const radialDepth = cleftDepth(radial);
		const settled = cleftDepth(polyOf("heart"));
		expect(settled).toBeGreaterThan(0.05);
		expect(contourDepth).toBeGreaterThan(radialDepth);
		expect(contourDepth).toBeGreaterThan(0.06);
		// The settled true-union path must still be the extracted heart, not a radial stand-in.
		expect(cleftDepth(buildLiveBody({ from: "sphere", to: "heart", mix: 1 }).shapePoly)).toBeCloseTo(settled, 8);
	});
});
