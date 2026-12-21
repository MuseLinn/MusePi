import { describe, expect, test } from "bun:test";
import { BEAD_SIZE_DEFAULT, buildBeadGrid, clampBeadSize, pointInPolygon } from "../src/lib/companion-beads";
import { polyOf } from "../src/lib/companion-body";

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
