import { describe, expect, test } from "bun:test";
import {
	BEAD_SIZE_DEFAULT,
	type BeadCell,
	beadHolesFromFace,
	buildBeadGrid,
	clampBeadSize,
	classifyBeadIvory,
	offsetPolyline,
	pointInPolygon,
} from "../src/lib/companion-beads";
import { polyOf } from "../src/lib/companion-body";
import { faceFor } from "../src/lib/companion-face";

/** Unit square [0,10]x[0,10] — grid math is easy to verify by hand. */
const SQUARE: Array<[number, number]> = [
	[0, 0],
	[10, 0],
	[10, 10],
	[0, 10],
];

/** Small square hole covering the (3,3) grid centre of SQUARE at size 6. */
const HOLE: Array<[number, number]> = [
	[2, 2],
	[4.5, 2],
	[4.5, 4.5],
	[2, 4.5],
];

describe("clampBeadSize", () => {
	test("defaults to 6 and clamps to the 6–28 preview range", () => {
		expect(BEAD_SIZE_DEFAULT).toBe(6);
		expect(clampBeadSize(undefined)).toBe(6);
		expect(clampBeadSize(NaN)).toBe(6);
		expect(clampBeadSize("x")).toBe(6);
		expect(clampBeadSize(0)).toBe(6);
		expect(clampBeadSize(2)).toBe(6);
		expect(clampBeadSize(6)).toBe(6);
		expect(clampBeadSize(28)).toBe(28);
		expect(clampBeadSize(99)).toBe(28);
		expect(clampBeadSize(12.6)).toBe(13);
	});
});

describe("pointInPolygon", () => {
	test("classifies inside, outside and degenerate polygons", () => {
		expect(pointInPolygon(5, 5, SQUARE)).toBe(true);
		expect(pointInPolygon(15, 5, SQUARE)).toBe(false);
		expect(pointInPolygon(5, -1, SQUARE)).toBe(false);
		expect(pointInPolygon(5, 5, [])).toBe(false);
		expect(pointInPolygon(5, 5, [[0, 0]])).toBe(false);
	});
});

describe("buildBeadGrid", () => {
	test("samples only inside cells, each a circle of r = size*0.42", () => {
		// Grid centres at …, -3, 3, 9, 15 … — inside the 10×10 square are
		// x,y ∈ {3, 9}: four cells, none outside the body.
		const grid = buildBeadGrid(SQUARE, [], 6);
		expect(grid.size).toBe(6);
		expect(grid.count + grid.ivory).toBe(grid.beads.length);
		expect(grid.beads.length).toBe(4);
		expect(grid.beads[0]?.r).toBe(+(6 * 0.42).toFixed(2));
		expect(grid.bbox).toEqual({ minX: 0, minY: 0, maxX: 10, maxY: 10 });
	});

	test("paints cells inside a hole ivory and counts them apart", () => {
		// Size 6 holes clamp up to 6; the square is 10 wide so only the
		// centre cell lands inside, and it falls in the hole.
		const grid = buildBeadGrid(SQUARE, [HOLE], 6);
		expect(grid.ivory).toBeGreaterThan(0);
		expect(grid.beads.every(b => b.ivory || !pointInPolygon(b.x, b.y, HOLE))).toBe(true);
		expect(grid.beads.filter(b => pointInPolygon(b.x, b.y, HOLE)).every(b => b.ivory)).toBe(true);
	});

	test("every bead centre lies inside the body outline", () => {
		// Orb-local scaling, as the renderer fits outlines (radius 114).
		const raw = polyOf("star");
		const max = Math.max(...raw.map(([x, y]) => Math.hypot(x, y)));
		const poly = raw.map(([x, y]): [number, number] => [114 + (x * 114) / max, 114 + (y * 114) / max]);
		const grid = buildBeadGrid(poly, [], 8);
		expect(grid.beads.length).toBeGreaterThan(20);
		expect(grid.beads.every(b => pointInPolygon(b.x, b.y, poly))).toBe(true);
	});
	test("the shade ramp darkens with distance from the light point", () => {
		const grid = buildBeadGrid(SQUARE, [], 6);
		const near = grid.beads.reduce((best, b) => (Math.hypot(b.x, b.y) < Math.hypot(best.x, best.y) ? b : best));
		const far = grid.beads.reduce((best, b) => (Math.hypot(b.x, b.y) > Math.hypot(best.x, best.y) ? b : best));
		const shadeT = (b: typeof near): number => (b.shade.from === "a" ? b.shade.t * 0.5 : 0.5 + b.shade.t * 0.5);
		expect(shadeT(near)).toBeLessThan(shadeT(far));
	});

	test("a degenerate body yields an empty grid at the clamped size", () => {
		const grid = buildBeadGrid([], [], 100);
		expect(grid.beads).toEqual([]);
		expect(grid.count).toBe(0);
		expect(grid.size).toBe(28);
	});
});

/** A bead cell at a probe point — shade/radius are irrelevant to classification. */
function probeBead(x: number, y: number): BeadCell {
	return { x, y, r: 2, ivory: false, shade: { from: "a", to: "b", t: 0 } };
}

/** First point (2-unit scan) inside `inside` but outside `outside` — the
 *  cell whose ivory state MUST flip when the face moves from one pose to
 *  the other. */
function findProbe(inside: Array<[number, number]>, outside: Array<[number, number]>): [number, number] {
	const xs = inside.map(p => p[0]);
	const ys = inside.map(p => p[1]);
	for (let y = Math.min(...ys); y <= Math.max(...ys); y += 2) {
		for (let x = Math.min(...xs); x <= Math.max(...xs); x += 2) {
			if (pointInPolygon(x, y, inside) && !pointInPolygon(x, y, outside)) return [x, y];
		}
	}
	throw new Error("no probe point distinguishes the two poses");
}

describe("live bead holes follow the face", () => {
	test("a blink (closed lash) drops ivory cells the open eye held", () => {
		const open = faceFor("open");
		const closed = faceFor("closed");
		const probe = findProbe(open[0]!, closed[0]!);
		const bead = probeBead(probe[0], probe[1]);
		const openHoles = beadHolesFromFace(open[0]!, open[1]!, [], 0);
		const closedHoles = beadHolesFromFace(closed[0]!, closed[1]!, [], 0);
		expect(classifyBeadIvory([bead], openHoles)).toEqual([true]);
		expect(classifyBeadIvory([bead], closedHoles)).toEqual([false]);
	});

	test("a gaze-translated pose carries its ivory cells with it", () => {
		const open = faceFor("open");
		const shifted = open[0]!.map(([x, y]): [number, number] => [x + 24, y + 10]);
		const probe = findProbe(shifted, open[0]!);
		const bead = probeBead(probe[0], probe[1]);
		expect(classifyBeadIvory([bead], beadHolesFromFace(open[0]!, open[1]!, [], 0))).toEqual([false]);
		expect(classifyBeadIvory([bead], beadHolesFromFace(shifted, [], [], 0))).toEqual([true]);
	});

	test("the mouth curve thickens into a bead hole along the stroke", () => {
		const mouth: Array<[number, number]> = [
			[40, 50],
			[50, 52],
			[60, 50],
		];
		const holes = beadHolesFromFace([], [], mouth, 4);
		expect(holes).toHaveLength(1);
		const poly = holes[0]!;
		// On the curve and within half the stroke width: ivory.
		expect(pointInPolygon(50, 52, poly)).toBe(true);
		expect(pointInPolygon(50, 55, poly)).toBe(true);
		// Beyond the thickened stroke: shell.
		expect(pointInPolygon(50, 60, poly)).toBe(false);
		expect(classifyBeadIvory([probeBead(50, 52), probeBead(50, 62)], holes)).toEqual([true, false]);
	});

	test("offsetPolyline degenerates to nothing below two points", () => {
		expect(offsetPolyline([], 4)).toEqual([]);
		expect(offsetPolyline([[1, 2]], 4)).toEqual([]);
		// Two points still thicken into a capped capsule around the segment.
		const capsule = offsetPolyline(
			[
				[0, 0],
				[20, 0],
			],
			3,
		);
		expect(capsule.length).toBeGreaterThan(4);
		expect(pointInPolygon(10, 0, capsule)).toBe(true);
		expect(pointInPolygon(10, 6, capsule)).toBe(false);
	});

	test("degenerate rings never become holes", () => {
		expect(beadHolesFromFace([], [[0, 0]], [[5, 5]], 4)).toEqual([]);
	});
});
