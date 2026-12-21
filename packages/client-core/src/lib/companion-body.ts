/**
 * Live body outlines for the companion (r22 C3).
 *
 * Mid-morph between union / loft / extrusion / balls (bean, tablet, capsule,
 * and concave shapes such as cloud / heart / clover) interpolates the
 * outlines by arc length, instead of `lerpRadial`, which star-samples from
 * the origin and flattens notches until the mix settles. Settled frames
 * (`mix >= 0.92`, or a union morphing to itself) still snap to the extracted
 * true-union polygon.
 *
 * The product state table stays at 31 entries. This module does not add a
 * note series or custom shapes; the full r22 body set (square / hex / house
 * included) lives in the outlines catalog.
 */
import { COMPANION_BODY_OUTLINES, type CompanionBodyOutline } from "./companion-body-outlines-data";

export type SilhouetteKind = "solid" | "union" | "balls" | "loft" | "extrusion";
export type BodyPoint = [number, number];

type BodyDescriptor = {
	name: string;
	size: number;
	silhouette: { kind: SilhouetteKind; isLoop: boolean };
	gazeShapeMul: number;
	concave: boolean;
};

export type LiveBody = {
	name: string;
	shapePoly: BodyPoint[];
	size: number;
	descriptor: BodyDescriptor;
	displayMode: "true-union" | "contour-morph" | "radial";
	from: string;
	to: string;
	mix: number;
};

const TAU = Math.PI * 2;
const DEFAULT_RAYS = 192;
const SETTLE_MIX = 0.92;

type BodyEntry = {
	poly: BodyPoint[];
	descriptor: BodyDescriptor;
};

const BODIES: Record<string, BodyEntry> = Object.create(null) as Record<string, BodyEntry>;

function ellipsePoly(rx: number, ry: number, n = 128): BodyPoint[] {
	const pts: BodyPoint[] = [];
	for (let i = 0; i < n; i++) {
		const a = (i / n) * TAU;
		pts.push([rx * Math.cos(a), ry * Math.sin(a)]);
	}
	return pts;
}

function capsulePoly(rx: number, ry: number, n = 128): BodyPoint[] {
	const pts: BodyPoint[] = [];
	const straight = Math.max(0, ry - rx);
	for (let i = 0; i < n; i++) {
		const a = (i / n) * TAU;
		const x = rx * Math.cos(a);
		const y = straight * Math.sign(Math.sin(a) || 1) + rx * Math.sin(a);
		pts.push([x, y * (ry / (straight + rx))]);
	}
	return pts;
}

function defaultDescriptor(name: string, kind: SilhouetteKind = "solid"): BodyDescriptor {
	return {
		name,
		size: 1,
		silhouette: { kind, isLoop: true },
		gazeShapeMul: 1,
		concave: false,
	};
}

function registerBody(def: {
	name: string;
	poly: BodyPoint[];
	kind?: SilhouetteKind;
	gazeShapeMul?: number;
	concave?: boolean;
	size?: number;
}): void {
	BODIES[def.name] = {
		poly: def.poly.map(p => [p[0], p[1]] as BodyPoint),
		descriptor: {
			name: def.name,
			size: def.size ?? 1,
			silhouette: { kind: def.kind ?? "solid", isLoop: true },
			gazeShapeMul: def.gazeShapeMul ?? 1,
			concave: !!def.concave,
		},
	};
}

function registerOutline(outline: CompanionBodyOutline): void {
	registerBody({
		name: outline.name,
		poly: outline.poly,
		kind: outline.silhouetteKind,
		gazeShapeMul: outline.gazeShapeMul,
		concave: outline.concave,
	});
}

// Default gold sphere and the analytic capsule; the remaining r22 bodies
// come from the approved preview outlines (the note family stays omitted).
registerBody({ name: "sphere", poly: ellipsePoly(1, 1, 128), kind: "solid", gazeShapeMul: 1 });
registerBody({ name: "capsule", poly: capsulePoly(0.78, 1.08, 128), kind: "balls", gazeShapeMul: 1 });
for (const outline of COMPANION_BODY_OUTLINES) registerOutline(outline);

export function listBodies(): string[] {
	return Object.keys(BODIES);
}

export function isKnownBody(name: string | undefined): name is string {
	return !!name && Object.hasOwn(BODIES, name);
}

export function gazeShapeMulOf(name: string): number {
	return descriptorOf(name).gazeShapeMul;
}

function descriptorOf(name: string): BodyDescriptor {
	return BODIES[name]?.descriptor ?? defaultDescriptor(name);
}

export function silhouetteKind(name: string): SilhouetteKind {
	return descriptorOf(name).silhouette.kind;
}

export function isUnionKind(kind: string | undefined): boolean {
	return kind === "union" || kind === "balls" || kind === "loft" || kind === "extrusion";
}

export function polyOf(name: string): BodyPoint[] {
	const poly = BODIES[name]?.poly ?? BODIES.sphere.poly;
	return poly.map(p => [p[0], p[1]] as BodyPoint);
}

function rayHit(poly: BodyPoint[], th: number): number {
	const dx = Math.cos(th),
		dy = Math.sin(th);
	let best = Infinity;
	for (let i = 0; i < poly.length; i++) {
		const ax = poly[i][0],
			ay = poly[i][1];
		const bx = poly[(i + 1) % poly.length][0],
			by = poly[(i + 1) % poly.length][1];
		const sx = bx - ax,
			sy = by - ay;
		const den = dx * sy - dy * sx;
		if (Math.abs(den) < 1e-9) continue;
		const t = (ax * sy - ay * sx) / den;
		const u = (ax * dy - ay * dx) / den;
		if (t > 0 && u >= -1e-9 && u <= 1 + 1e-9 && t < best) best = t;
	}
	return best === Infinity ? 0 : best;
}

export function sampleRadial(poly: BodyPoint[], n = DEFAULT_RAYS): Float64Array {
	const r = new Float64Array(n);
	for (let k = 0; k < n; k++) r[k] = rayHit(poly, (k / n) * TAU - Math.PI / 2);
	return r;
}

export function polyFromRadial(r: ArrayLike<number>, scale = 1, cx = 0, cy = 0): BodyPoint[] {
	const n = r.length;
	const pts: BodyPoint[] = [];
	for (let k = 0; k < n; k++) {
		const th = (k / n) * TAU - Math.PI / 2;
		const rr = r[k] * scale;
		pts.push([cx + rr * Math.cos(th), cy + rr * Math.sin(th)]);
	}
	return pts;
}

export function lerpRadial(a: ArrayLike<number>, b: ArrayLike<number>, t: number): Float64Array {
	const n = Math.min(a.length, b.length);
	const out = new Float64Array(n);
	for (let i = 0; i < n; i++) out[i] = a[i] + (b[i] - a[i]) * t;
	return out;
}

function closePolyOpen(poly: BodyPoint[]): BodyPoint[] {
	if (!poly || poly.length < 3) return [];
	const p: BodyPoint[] = [];
	for (let i = 0; i < poly.length; i++) p.push([poly[i][0], poly[i][1]]);
	const n = p.length;
	if (Math.hypot(p[0][0] - p[n - 1][0], p[0][1] - p[n - 1][1]) < 1e-9) p.pop();
	return p;
}

function polySignedArea(pts: BodyPoint[]): number {
	let a = 0;
	for (let i = 0, n = pts.length; i < n; i++) {
		const p = pts[i],
			q = pts[(i + 1) % n];
		a += p[0] * q[1] - q[0] * p[1];
	}
	return a / 2;
}

function startIndexTop(pts: BodyPoint[]): number {
	let k = 0;
	for (let i = 1; i < pts.length; i++) {
		if (pts[i][1] < pts[k][1] - 1e-12 || (Math.abs(pts[i][1] - pts[k][1]) <= 1e-12 && pts[i][0] < pts[k][0])) k = i;
	}
	return k;
}

function resampleClosedArc(poly: BodyPoint[], n = DEFAULT_RAYS): BodyPoint[] {
	n = Math.max(8, n || DEFAULT_RAYS);
	let src = closePolyOpen(poly);
	if (src.length < 3) return src;
	if (polySignedArea(src) < 0) src = src.slice().reverse();
	const i0 = startIndexTop(src);
	src = src.slice(i0).concat(src.slice(0, i0));
	const m = src.length;
	const seg = new Float64Array(m);
	let L = 0;
	for (let i = 0; i < m; i++) {
		const a = src[i],
			b = src[(i + 1) % m];
		seg[i] = Math.hypot(b[0] - a[0], b[1] - a[1]);
		L += seg[i];
	}
	if (L < 1e-9) return src;
	const out: BodyPoint[] = [];
	for (let k = 0; k < n; k++) {
		let d = (k / n) * L;
		let i = 0;
		while (i < m - 1 && d > seg[i]) {
			d -= seg[i];
			i++;
		}
		const t = seg[i] > 1e-12 ? d / seg[i] : 0;
		const a = src[i],
			b = src[(i + 1) % m];
		out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
	}
	return out;
}

export function lerpContour(a: BodyPoint[], b: BodyPoint[], t: number, n = DEFAULT_RAYS): BodyPoint[] {
	n = Math.max(8, n || DEFAULT_RAYS);
	const A = resampleClosedArc(a, n);
	const B = resampleClosedArc(b, n);
	const out: BodyPoint[] = [];
	const m = Math.min(A.length, B.length);
	for (let i = 0; i < m; i++) {
		out.push([A[i][0] + (B[i][0] - A[i][0]) * t, A[i][1] + (B[i][1] - A[i][1]) * t]);
	}
	return out;
}

export function buildLiveBody(opts: { from?: string; to?: string; mix?: number; nRay?: number }): LiveBody {
	const from = opts.from || "sphere";
	const to = opts.to || from;
	const mix = opts.mix == null ? 1 : opts.mix;
	const nRay = opts.nRay || DEFAULT_RAYS;
	const descFrom = descriptorOf(from);
	const descTo = descriptorOf(to);
	const size = (descFrom.size || 1) + ((descTo.size || 1) - (descFrom.size || 1)) * mix;
	const kindFrom = silhouetteKind(from);
	const kindTo = silhouetteKind(to);
	const settledToUnion = isUnionKind(kindTo) && mix >= SETTLE_MIX;
	const settledSameUnion = isUnionKind(kindFrom) && from === to;
	let shapePoly: BodyPoint[];
	let displayMode: LiveBody["displayMode"];
	if (settledSameUnion || settledToUnion) {
		shapePoly = polyOf(to);
		displayMode = "true-union";
	} else if (isUnionKind(kindFrom) || isUnionKind(kindTo)) {
		shapePoly = lerpContour(polyOf(from), polyOf(to), mix, nRay);
		displayMode = "contour-morph";
	} else {
		const rNow = lerpRadial(sampleRadial(polyOf(from), nRay), sampleRadial(polyOf(to), nRay), mix);
		shapePoly = polyFromRadial(rNow, 1, 0, 0);
		displayMode = "radial";
	}
	const name = mix >= 0.5 ? to : from;
	const desc = name === to ? descTo : descFrom;
	return { name, shapePoly, size, descriptor: desc, displayMode, from, to, mix };
}
