/**
 * Bead (拼豆) paint mode for the builtin companion — the product port of the
 * r22 preview's `buildBeadNodes` (preview-svg.js).
 *
 * The smooth shell path is replaced by a grid of small circles sampled over
 * the body polygon: only cells whose centre falls inside the body survive,
 * cells inside a face hole paint ivory at the CURRENT frame (the renderer
 * reclassifies the fixed grid from the live eye rings and mouth curve every
 * frame — see `beadHolesFromFace` / `classifyBeadIvory` below), and every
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

/**
 * Thicken an open centreline into a closed polygon (`offsetPolyline` in the
 * r22 preview engine): offset both sides by `halfThick` along the local
 * perpendicular, joined by semicircular caps at the ends. This is how the
 * preview turns the mouth curve into a bead hole (`max(1.6, sw / 2)`).
 * Degenerate centrelines (< 2 points) yield no polygon.
 */
export function offsetPolyline(
	centerline: readonly BodyPointLike[],
	halfThick: number,
	capSteps = 14,
): Array<[number, number]> {
	const n = centerline.length;
	if (n < 2) return [];
	const half = Math.max(0, halfThick || 0);
	const tangent = (i: number): [number, number] => {
		let x1: number, y1: number, x2: number, y2: number;
		if (i <= 0) {
			[x1, y1] = centerline[0]!;
			[x2, y2] = centerline[1]!;
		} else if (i >= n - 1) {
			[x1, y1] = centerline[n - 2]!;
			[x2, y2] = centerline[n - 1]!;
		} else {
			[x1, y1] = centerline[i - 1]!;
			[x2, y2] = centerline[i + 1]!;
		}
		const len = Math.hypot(x2 - x1, y2 - y1) || 1;
		return [(x2 - x1) / len, (y2 - y1) / len];
	};
	const left: Array<[number, number]> = [];
	const right: Array<[number, number]> = [];
	for (let i = 0; i < n; i++) {
		const [x, y] = centerline[i]!;
		const [dx, dy] = tangent(i);
		left.push([x + dy * half, y - dx * half]);
		right.push([x - dy * half, y + dx * half]);
	}
	const wrapPi = (a: number): number => {
		while (a <= -Math.PI) a += 2 * Math.PI;
		while (a > Math.PI) a -= 2 * Math.PI;
		return a;
	};
	// True half-cap: |sweep| ≤ π, sweeping the outward side of the end point.
	const semicircle = (
		centre: BodyPointLike,
		from: BodyPointLike,
		to: BodyPointLike,
		outward: readonly [number, number],
	): Array<[number, number]> => {
		const a0 = Math.atan2(from[1] - centre[1], from[0] - centre[0]);
		const a1 = Math.atan2(to[1] - centre[1], to[0] - centre[0]);
		let sweep = wrapPi(a1 - a0);
		const mid = a0 + sweep / 2;
		if (Math.cos(mid) * outward[0] + Math.sin(mid) * outward[1] < 0) {
			sweep = sweep > 0 ? sweep - 2 * Math.PI : sweep + 2 * Math.PI;
		}
		sweep = Math.max(-Math.PI, Math.min(Math.PI, sweep));
		const pts: Array<[number, number]> = [];
		for (let i = 1; i < capSteps; i++) {
			const ang = a0 + (sweep * i) / capSteps;
			pts.push([centre[0]! + half * Math.cos(ang), centre[1]! + half * Math.sin(ang)]);
		}
		return pts;
	};
	const te = tangent(n - 1);
	const ts = tangent(0);
	const endCap = semicircle(centerline[n - 1]!, left[n - 1]!, right[n - 1]!, te);
	const startCap = semicircle(centerline[0]!, right[0]!, left[0]!, [-ts[0], -ts[1]]);
	return left.concat(endCap, right.slice().reverse(), startCap);
}

/**
 * The live bead holes for one frame (the preview's per-frame `holes`):
 * the two eye rings plus the mouth curve thickened by half the mouth
 * stroke width (floored at the preview's 1.6). Rings with fewer than 3
 * points and centrelines with fewer than 2 are dropped — the caller feeds
 * the same projected rings the filled face paths paint from, so the ivory
 * tracks blink, gaze, head pose, mood and drift by construction.
 */
export function beadHolesFromFace(
	eye0: readonly BodyPointLike[],
	eye1: readonly BodyPointLike[],
	mouthPts: readonly BodyPointLike[],
	mouthHalfWidth: number,
): Array<[number, number]>[] {
	const holes: Array<[number, number]>[] = [];
	for (const ring of [eye0, eye1]) {
		if (ring && ring.length >= 3) holes.push(ring.map(p => [p[0], p[1]] as [number, number]));
	}
	if (mouthPts && mouthPts.length >= 2) {
		const mouth = offsetPolyline(mouthPts, Math.max(1.6, mouthHalfWidth || 0));
		if (mouth.length >= 3) holes.push(mouth);
	}
	return holes;
}

/**
 * Reclassify the FIXED bead grid against one frame's holes: the returned
 * flags align with `beads` (true = inside some hole = ivory). The grid
 * itself never moves — only this classification changes per frame.
 */
export function classifyBeadIvory(beads: readonly BeadCell[], holes: readonly (readonly BodyPointLike[])[]): boolean[] {
	const holePts = (holes ?? []).filter(h => h && h.length >= 3);
	return beads.map(b => holePts.some(hp => pointInPolygon(b.x, b.y, hp)));
}
