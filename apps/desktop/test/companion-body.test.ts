import { describe, expect, test } from "bun:test";
import {
	buildLiveBody,
	gazeShapeMulOf,
	isUnionKind,
	lerpContour,
	lerpRadial,
	listBodies,
	polyFromRadial,
	polyOf,
	sampleRadial,
	silhouetteKind,
} from "@musepi/client-core/src/lib/companion-body";
import { headphonesAllowedForBody } from "@musepi/client-core/src/lib/companion-gaze-follow";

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
	test("the product catalog is the 25-body r22 set in r22 order, with the note family and sphereWide excluded", () => {
		expect(listBodies()).toEqual([
			"sphere",
			"capsule",
			"pebble",
			"bean",
			"egg",
			"squircle",
			"tablet",
			"cylinder",
			"hex",
			"gem",
			"crystal",
			"wedge",
			"shield",
			"dome",
			"arch",
			"cloud",
			"teardrop",
			"leaf",
			"square",
			"sparkle",
			"clover",
			"flower",
			"heart",
			"house",
			"star",
		]);
		for (const excluded of ["noteHint", "note", "sphereWide"]) {
			expect(listBodies().includes(excluded)).toBe(false);
		}
		expect(listBodies().some(name => name.startsWith("note"))).toBe(false);
		expect(isUnionKind("balls")).toBe(true);
		expect(isUnionKind("loft")).toBe(true);
		expect(isUnionKind("extrusion")).toBe(true);
		expect(isUnionKind("union")).toBe(true);
		expect(isUnionKind("solid")).toBe(false);
		expect(silhouetteKind("capsule")).toBe("balls");
		expect(silhouetteKind("heart")).toBe("loft");
		expect(silhouetteKind("clover")).toBe("extrusion");
		expect(silhouetteKind("sphere")).toBe("solid");
		expect(silhouetteKind("hex")).toBe("extrusion");
		expect(silhouetteKind("square")).toBe("extrusion");
		expect(silhouetteKind("house")).toBe("extrusion");
		expect(silhouetteKind("star")).toBe("extrusion");
		expect(silhouetteKind("pebble")).toBe("solid");
		expect(gazeShapeMulOf("wedge")).toBe(0.55);
		expect(gazeShapeMulOf("heart")).toBe(0.6);
	});

	test("the original seven bodies keep their exact outlines", () => {
		const pinned: Record<string, { length: number; first: [number, number]; last: [number, number] }> = {
			bean: { length: 160, first: [0.829875, -0.02248], last: [0.827075, -0.053936] },
			tablet: { length: 160, first: [1.079216, 0], last: [1.083004, -0.04249] },
			cloud: { length: 480, first: [1.001235, -0.012846], last: [1.000412, -0.027009] },
			clover: { length: 318, first: [0.353755, 0.80583], last: [0.403656, 0.81143] },
			heart: { length: 480, first: [0.903574, 0.04669], last: [0.907856, 0.03615] },
		};
		for (const [name, want] of Object.entries(pinned)) {
			const poly = polyOf(name);
			expect(poly.length).toBe(want.length);
			expect(poly[0]).toEqual(want.first);
			expect(poly[poly.length - 1]).toEqual(want.last);
		}
	});

	test("headphones stay allowed only on the default golden sphere", () => {
		expect(headphonesAllowedForBody("sphere")).toBe(true);
		expect(headphonesAllowedForBody(undefined)).toBe(true);
		expect(headphonesAllowedForBody(null)).toBe(true);
		for (const name of listBodies()) {
			if (name !== "sphere") expect(headphonesAllowedForBody(name)).toBe(false);
		}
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
