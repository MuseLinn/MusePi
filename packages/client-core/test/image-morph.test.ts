import { describe, expect, it } from "bun:test";
import { computeMorph, fittedContentBox, imageFlightFrames, type MorphRect } from "../src/components/image-morph";

/**
 * Contract (M1.10 §3.3 一镜到底): the lightbox flight is computed by a pure
 * function — translate + scale from a `top left` transform origin that maps
 * the stage-rect element exactly onto the source thumbnail rect. A wrong
 * morph teleports the flying image (bad dx/dy) or squashes it (bad sx/sy);
 * a degenerate source must return null so the caller falls back to the
 * plain fade instead of flying from a zero-sized box.
 */
const rect = (left: number, top: number, width: number, height: number): MorphRect => ({ left, top, width, height });

describe("computeMorph", () => {
	it("identical rects → zero transform (no flight needed)", () => {
		const r = rect(10, 20, 300, 200);
		expect(computeMorph(r, r)).toEqual({ dx: 0, dy: 0, sx: 1, sy: 1 });
	});

	it("translation moves the target's top-left onto the origin's", () => {
		const m = computeMorph(rect(100, 50, 200, 100), rect(40, 80, 400, 200));
		expect(m).not.toBeNull();
		expect(m!.dx).toBe(60);
		expect(m!.dy).toBe(-30);
	});

	it("scale is the origin/target size ratio per axis (non-uniform kept)", () => {
		const m = computeMorph(rect(0, 0, 100, 400), rect(0, 0, 200, 200));
		expect(m!.sx).toBe(0.5);
		expect(m!.sy).toBe(2);
	});

	it("transformed target corners land exactly on the origin's corners", () => {
		const origin = rect(37, -12, 96, 64);
		const target = rect(0, 0, 800, 600);
		const m = computeMorph(origin, target)!;
		// top-left: translate alone
		expect(target.left + m.dx).toBe(origin.left);
		expect(target.top + m.dy).toBe(origin.top);
		// bottom-right: translate + scale about the (unmoved) top-left —
		// i.e. the flight aligns the whole box, center included
		expect(target.left + m.dx + target.width * m.sx).toBeCloseTo(origin.left + origin.width);
		expect(target.top + m.dy + target.height * m.sy).toBeCloseTo(origin.top + origin.height);
	});

	it("degenerate inputs → null (caller degrades to the fade)", () => {
		const ok = rect(0, 0, 10, 10);
		expect(computeMorph(rect(0, 0, 0, 10), ok)).toBeNull();
		expect(computeMorph(rect(0, 0, 10, 0), ok)).toBeNull();
		expect(computeMorph(rect(0, 0, -5, 10), ok)).toBeNull();
		expect(computeMorph(rect(Number.NaN, 0, 10, 10), ok)).toBeNull();
		expect(computeMorph(ok, rect(0, 0, Number.POSITIVE_INFINITY, 10))).toBeNull();
	});
});

/**
 * Uniform flight frames (WAAPI path): the image must never stretch — one
 * scale for both axes, content boxes aligned at both endpoints, and a
 * clip only where an endpoint's fit (cover) overflows its box.
 */
describe("fittedContentBox", () => {
	const natural = { width: 800, height: 520 };

	it("contain letterboxes centered", () => {
		const c = fittedContentBox(rect(10, 20, 220, 220), natural, "contain");
		expect(c.width).toBeCloseTo(220);
		expect(c.height).toBeCloseTo(143);
		expect(c.left).toBeCloseTo(10);
		expect(c.top).toBeCloseTo(20 + (220 - 143) / 2);
	});

	it("cover overflows centered", () => {
		const c = fittedContentBox(rect(10, 20, 220, 220), natural, "cover");
		expect(c.height).toBe(220);
		expect(c.width).toBeCloseTo((220 * 800) / 520);
		expect(c.left).toBeLessThan(10);
		expect(c.top).toBe(20);
	});

	it("none keeps natural size centered; fill returns the box", () => {
		const n = fittedContentBox(rect(0, 0, 100, 100), natural, "none");
		expect(n.width).toBe(800);
		expect(n.left).toBe(-350);
		expect(fittedContentBox(rect(1, 2, 30, 40), natural, "fill")).toEqual(rect(1, 2, 30, 40));
	});
});

describe("imageFlightFrames", () => {
	const natural = { width: 800, height: 520 };
	// Stage layout box and a square cover thumb (the composer-chip case).
	const layout = rect(100, 60, 880, 572);
	const thumb = rect(300, 400, 220, 220);
	const info = { natural, layoutFit: "contain", fromFit: "cover", toFit: "contain", fromRadius: 10, toRadius: 8 };

	it("one uniform scale aligns both content boxes exactly", () => {
		const frames = imageFlightFrames(layout, thumb, layout, info);
		expect(frames === null).toBe(false);
		const local = fittedContentBox(layout, natural, "contain");
		const cover = fittedContentBox(thumb, natural, "cover");
		const { from } = frames!;
		// Content top-left: layout + d + s*(local - layout) === cover top-left.
		expect(layout.left + from.dx + from.scale * (local.left - layout.left)).toBeCloseTo(cover.left);
		expect(layout.top + from.dy + from.scale * (local.top - layout.top)).toBeCloseTo(cover.top);
		// Content bottom-right lands on the cover box's bottom-right.
		expect(layout.left + from.dx + from.scale * (local.left + local.width - layout.left)).toBeCloseTo(
			cover.left + cover.width,
		);
		// The destination endpoint is the identity (stage at rest).
		expect(frames!.to.scale).toBe(1);
		expect(frames!.to.dx).toBe(0);
		expect(frames!.to.dy).toBe(0);
	});

	it("cover endpoint carries a clip inset to the thumb box; contain pair carries none", () => {
		const frames = imageFlightFrames(layout, thumb, layout, info);
		expect(frames!.from.clip === undefined).toBe(false);
		expect(frames!.from.clip!.left).toBeGreaterThan(0);
		expect(frames!.from.clip!.right).toBeGreaterThan(0);
		expect(frames!.from.clip!.top).toBe(0);
		const plain = imageFlightFrames(layout, rect(300, 400, 220, 143), layout, {
			...info,
			fromFit: "contain",
		});
		expect(plain!.from.clip === undefined).toBe(true);
	});

	it("reversed endpoints swap the frames", () => {
		const open = imageFlightFrames(layout, thumb, layout, info)!;
		const close = imageFlightFrames(layout, layout, thumb, {
			...info,
			fromFit: "contain",
			toFit: "cover",
		})!;
		expect(close.from.scale).toBe(open.to.scale);
		expect(close.to.scale).toBeCloseTo(open.from.scale);
		expect(close.to.dx).toBeCloseTo(open.from.dx);
		expect(close.to.dy).toBeCloseTo(open.from.dy);
	});

	it("fill fit or degenerate input → null (caller falls back)", () => {
		expect(imageFlightFrames(layout, thumb, layout, { ...info, fromFit: "fill" })).toBeNull();
		expect(imageFlightFrames(layout, rect(0, 0, 0, 10), layout, info)).toBeNull();
		expect(imageFlightFrames(layout, thumb, layout, { ...info, natural: { width: 0, height: 10 } })).toBeNull();
	});
});
