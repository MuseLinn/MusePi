/**
 * Bead (拼豆) paint mode for the builtin companion — the product port of the
 * r22 preview's `buildBeadNodes` (preview-svg.js).
 *
 * The smooth shell path is replaced by a grid of small circles sampled over
 * the body polygon: only cells whose centre falls inside the body survive,
 * cells inside a face hole (the rest-pose eye rings) paint ivory, and every
 * other cell takes the shell palette by position — the same radial palette
 * ramp the preview used (light at 0.34/0.26, falling to the dark stop),
 * expressed here as a two-stop recipe the renderer resolves against the
 * live `--gui-pet-shell-*` variables (see CompanionArt's bead fill).
 *
 * This module is pure geometry: no DOM, no React. The renderer owns the
 * circles and the shared glass highlight gradient; the face, headphones and
 * accessories keep drawing on top exactly as in smooth mode.
 */

export type BodyPointLike = readonly [number, number];

/** Bead cell size range, straight from the preview engine (`setBeadSize`):
 *  default 6, clamped to 6–28 (in the caller's coordinate units — the
 *  renderer's orb-local face units). */
export const BEAD_SIZE_DEFAULT = 6;
export const BEAD_SIZE_MIN = 6;
export const BEAD_SIZE_MAX = 28;

/** Clamp a stored/configured bead size onto the preview range. Anything
 *  unparseable (undefined, NaN, non-numeric) reads as the default. */
export function clampBeadSize(value: unknown): number {
	const n = Math.round(Number(value) || BEAD_SIZE_DEFAULT);
	return Math.max(BEAD_SIZE_MIN, Math.min(BEAD_SIZE_MAX, n));
}

/** Even-odd point-in-polygon, the preview's `pointInPoly` verbatim. */
export function pointInPolygon(x: number, y: number, pts: readonly BodyPointLike[]): boolean {
	if (!pts || pts.length < 3) return false;
	let inside = false;
	for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
		const xi = pts[i]![0];
		const yi = pts[i]![1];
		const xj = pts[j]![0];
		const yj = pts[j]![1];
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi) inside = !inside;
	}
	return inside;
}

/** One bead cell. `ivory` cells (inside a face hole) ignore `shade`. */
export interface BeadCell {
	x: number;
	y: number;
	/** Circle radius — always `size * 0.42` (preview). */
	r: number;
	ivory: boolean;
	/** Two-stop shell palette recipe: mix `from` → `to` by `t` (0..1). */
	shade: { from: "a" | "b"; to: "b" | "c"; t: number };
}

export interface BeadGrid {
	beads: BeadCell[];
	/** Body (non-ivory) bead count — the preview's `count`. */
	count: number;
	ivory: number;
	size: number;
	bbox: { minX: number; minY: number; maxX: number; maxY: number };
}

const EMPTY_BBOX = { minX: 0, minY: 0, maxX: 0, maxY: 0 };

/** The preview's palette ramp parameter: distance from the light point
 *  (0.34, 0.26) in bbox-normalised space, scaled by the gradient radius. */
function shadeAt(u: number, v: number): BeadCell["shade"] {
	const t = Math.hypot(u - 0.34, v - 0.26) / 0.92;
	if (t < 0.5) return { from: "a", to: "b", t: t / 0.5 };
	return { from: "b", to: "c", t: Math.min(1, (t - 0.5) / 0.5) };
}

/**
 * Sample the bead grid over `bodyPts` (preview `buildBeadNodes`): grid origin
 * anchored at `floor((min - size) / size) * size + size / 2` on both axes,
 * cells kept only when their centre is inside the body, ivory when inside
 * any hole polygon.
 */
export function buildBeadGrid(
	bodyPts: readonly BodyPointLike[],
	holes: readonly (readonly BodyPointLike[])[],
	beadSize?: number,
): BeadGrid {
	const size = clampBeadSize(beadSize ?? BEAD_SIZE_DEFAULT);
	if (!bodyPts || bodyPts.length < 3) return { beads: [], count: 0, ivory: 0, size, bbox: { ...EMPTY_BBOX } };
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	for (const p of bodyPts) {
		if (p[0] < minX) minX = p[0];
		if (p[1] < minY) minY = p[1];
		if (p[0] > maxX) maxX = p[0];
		if (p[1] > maxY) maxY = p[1];
	}
	const holePts = (holes ?? []).filter(h => h && h.length >= 3);
	const beads: BeadCell[] = [];
	let bodyN = 0;
	let ivoryN = 0;
	const r = size * 0.42;
	const x0 = Math.floor((minX - size) / size) * size + size / 2;
	const y0 = Math.floor((minY - size) / size) * size + size / 2;
	const bw = Math.max(1e-3, maxX - minX);
	const bh = Math.max(1e-3, maxY - minY);
	for (let y = y0; y <= maxY + size; y += size) {
		for (let x = x0; x <= maxX + size; x += size) {
			if (!pointInPolygon(x, y, bodyPts)) continue;
			let ivory = false;
			for (const hp of holePts) {
				if (pointInPolygon(x, y, hp)) {
					ivory = true;
					break;
				}
			}
			beads.push({
				x: +x.toFixed(2),
				y: +y.toFixed(2),
				r: +r.toFixed(2),
				ivory,
				shade: shadeAt((x - minX) / bw, (y - minY) / bh),
			});
			if (ivory) ivoryN++;
			else bodyN++;
		}
	}
	return { beads, count: bodyN, ivory: ivoryN, size, bbox: { minX, minY, maxX, maxY } };
}
