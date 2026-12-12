/**
 * Sphere projection for the builtin companion face (r22 C1).
 *
 * Face-plane coordinates, already in body-radii / radians, are stuck onto the
 * unit sphere with a Rodrigues / ST map (`sinc = sin(v)/v`, `A = cos(v)`),
 * then rotated by the head Euler and drawn with an orthographic (x, y)
 * projection. This is not the older planar lift `z = √(1-r²)` followed by
 * Euler, and it is not the headphones-only `DCAM` / `projectP` camera.
 *
 * `clipRingToFrontHorizon` keeps the front hemisphere (z > 0) and seals a
 * back-facing chain with a silhouette arc, matching the approved preview.
 */
import { type Ring, SPHERE_C, SPHERE_R } from "@musepi/client-core/src/lib/companion-face";

export type HeadPose = {
	pitch?: number;
	yaw?: number;
	roll?: number;
	/** Cached Ry(yaw) * Rx(pitch) * Rz(roll) matrix, filled by the projector. */
	_m?: number[];
};

export type SpherePoint = {
	x: number;
	y: number;
	z: number;
	vis: boolean;
	nx: number;
	ny: number;
	nz: number;
	onHorizon?: boolean;
};

export type SphereRing = {
	pts: SpherePoint[];
	visMean: number;
	width: number;
	hidden: boolean;
	closedByArc?: boolean;
};

export type SphereSpace = {
	SPHERE_C: number;
	SPHERE_R: number;
};

const DEFAULT_SPACE: SphereSpace = { SPHERE_C, SPHERE_R };

/** ST-like Rodrigues map of a face-plane point onto the unit sphere. */
export function mapOnSphereST(x: number, y: number): [number, number, number] {
	const v = Math.hypot(x, y);
	const sinc = v > 1e-12 ? Math.sin(v) / v : 1;
	const A = Math.cos(v);
	return [sinc * x, sinc * y, A];
}

/** Ry(yaw) * Rx(pitch) * Rz(roll). */
function eulerMatrix(pitch: number, yaw: number, roll: number): number[] {
	const cp = Math.cos(pitch),
		sp = Math.sin(pitch);
	const cy = Math.cos(yaw),
		sy = Math.sin(yaw);
	const cr = Math.cos(roll),
		sr = Math.sin(roll);
	const a00 = cy,
		a01 = 0,
		a02 = sy;
	const a10 = 0,
		a11 = 1,
		a12 = 0;
	const a20 = -sy,
		a21 = 0,
		a22 = cy;
	const b00 = 1,
		b01 = 0,
		b02 = 0;
	const b10 = 0,
		b11 = cp,
		b12 = -sp;
	const b20 = 0,
		b21 = sp,
		b22 = cp;
	const m00 = a00 * b00 + a01 * b10 + a02 * b20;
	const m01 = a00 * b01 + a01 * b11 + a02 * b21;
	const m02 = a00 * b02 + a01 * b12 + a02 * b22;
	const m10 = a10 * b00 + a11 * b10 + a12 * b20;
	const m11 = a10 * b01 + a11 * b11 + a12 * b21;
	const m12 = a10 * b02 + a11 * b12 + a12 * b22;
	const m20 = a20 * b00 + a21 * b10 + a22 * b20;
	const m21 = a20 * b01 + a21 * b11 + a22 * b21;
	const m22 = a20 * b02 + a21 * b12 + a22 * b22;
	return [
		m00 * cr + m01 * sr,
		m00 * -sr + m01 * cr,
		m02,
		m10 * cr + m11 * sr,
		m10 * -sr + m11 * cr,
		m12,
		m20 * cr + m21 * sr,
		m20 * -sr + m21 * cr,
		m22,
	];
}

function applyMat(m: number[], x: number, y: number, z: number): [number, number, number] {
	return [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];
}

export function projectOnSphere(
	faceX: number,
	faceY: number,
	pose: HeadPose,
	space: SphereSpace = DEFAULT_SPACE,
): SpherePoint {
	const x = (faceX - space.SPHERE_C) / space.SPHERE_R;
	const y = (faceY - space.SPHERE_C) / space.SPHERE_R;
	const p0 = mapOnSphereST(x, y);
	let m = pose._m;
	if (!m) {
		m = eulerMatrix(pose.pitch || 0, pose.yaw || 0, pose.roll || 0);
		pose._m = m;
	}
	const p = applyMat(m, p0[0], p0[1], p0[2]);
	return {
		x: space.SPHERE_C + p[0] * space.SPHERE_R,
		y: space.SPHERE_C + p[1] * space.SPHERE_R,
		z: p[2],
		vis: p[2] > 0,
		nx: p[0],
		ny: p[1],
		nz: p[2],
	};
}

export function projectRingOnSphere(pts: Ring, pose: HeadPose, space: SphereSpace = DEFAULT_SPACE): SphereRing {
	const out: SpherePoint[] = [];
	let visN = 0;
	let minX = 1e9,
		maxX = -1e9;
	pose._m = eulerMatrix(pose.pitch || 0, pose.yaw || 0, pose.roll || 0);
	for (let i = 0; i < pts.length; i++) {
		const pr = projectOnSphere(pts[i][0], pts[i][1], pose, space);
		out.push(pr);
		if (pr.vis) {
			visN++;
			if (pr.x < minX) minX = pr.x;
			if (pr.x > maxX) maxX = pr.x;
		}
	}
	return {
		pts: out,
		visMean: pts.length ? visN / pts.length : 0,
		width: visN ? maxX - minX : 0,
		hidden: visN < Math.max(3, pts.length * 0.18),
	};
}

/**
 * Clip a projected ring to the front hemisphere. Default eps is 0 (z > 0).
 * Overflow points (face-plane rr > 1, hypot > r0) still count as front so a
 * rest mouth that extends off the seat does not jump.
 */
export function clipRingToFrontHorizon(
	ring: SphereRing | SpherePoint[],
	space: SphereSpace = DEFAULT_SPACE,
	eps = 0,
): SphereRing {
	const src = Array.isArray(ring) ? ring : ring.pts;
	const n = src.length;
	const empty = (): SphereRing => ({ pts: [], hidden: true, closedByArc: false, visMean: 0, width: 0 });
	if (!n) return empty();

	const radiusOf = (p: SpherePoint): number => Math.hypot(p.nx || 0, p.ny || 0, p.nz || 0);
	let r0 = 0,
		nR = 0;
	for (let i = 0; i < n; i++) {
		if (src[i].z > 0.1) {
			r0 += radiusOf(src[i]);
			nR++;
		}
	}
	r0 = nR ? r0 / nR : radiusOf(src[0]) || 1;

	const isFront = (p: SpherePoint): boolean => {
		if (radiusOf(p) > r0 * 1.02) return true;
		return p.z > eps;
	};

	let frontN = 0;
	for (let i = 0; i < n; i++) if (isFront(src[i])) frontN++;
	if (frontN === 0) return empty();
	if (frontN === n) {
		const visMean = !Array.isArray(ring) && ring.visMean != null ? ring.visMean : 1;
		const width = !Array.isArray(ring) ? ring.width || 0 : 0;
		return { pts: src, hidden: false, closedByArc: false, visMean, width };
	}

	const C0 = space.SPHERE_C;
	const inferS = (p: SpherePoint): number => {
		const den = Math.hypot(p.nx || 0, p.ny || 0);
		if (den < 1e-9) return space.SPHERE_R;
		return Math.hypot(p.x - C0, p.y - C0) / den;
	};
	const S = inferS(src[0]);

	const horizonHit = (a: SpherePoint, b: SpherePoint): SpherePoint => {
		const t = (eps - a.z) / (b.z - a.z || 1e-12);
		const ix = a.nx + t * (b.nx - a.nx);
		const iy = a.ny + t * (b.ny - a.ny);
		const r = Math.hypot(a.nx, a.ny, a.nz) || 1;
		const len = Math.hypot(ix, iy) || 1e-9;
		const nx = (ix / len) * r,
			ny = (iy / len) * r,
			nz = 0;
		return { x: C0 + nx * S, y: C0 + ny * S, z: 0, vis: true, nx, ny, nz, onHorizon: true };
	};

	const angOf = (p: SpherePoint): number => Math.atan2(p.ny, p.nx);
	const onArc = (a0: number, da: number, a: number): boolean => {
		let d = a - a0;
		while (d <= -Math.PI) d += Math.PI * 2;
		while (d > Math.PI) d -= Math.PI * 2;
		if (da >= 0) return d >= -1e-9 && d <= da + 1e-9;
		return d <= 1e-9 && d >= da - 1e-9;
	};

	const arcBetween = (p0: SpherePoint, p1: SpherePoint, backAngs: number[]): SpherePoint[] => {
		const a0 = angOf(p0),
			a1 = angOf(p1);
		let short = a1 - a0;
		while (short <= -Math.PI) short += Math.PI * 2;
		while (short > Math.PI) short -= Math.PI * 2;
		const long = short > 0 ? short - Math.PI * 2 : short + Math.PI * 2;
		let use = short;
		if (backAngs.length) {
			let shortHits = 0,
				longHits = 0;
			for (let i = 0; i < backAngs.length; i++) {
				if (onArc(a0, short, backAngs[i])) shortHits++;
				if (onArc(a0, long, backAngs[i])) longHits++;
			}
			use = shortHits >= longHits ? short : long;
		}
		const steps = Math.max(4, Math.min(16, Math.round(Math.abs(use) / (Math.PI / 12))));
		const r = Math.hypot(p0.nx, p0.ny, p0.nz) || 1;
		const out: SpherePoint[] = [];
		for (let i = 1; i < steps; i++) {
			const a = a0 + use * (i / steps);
			const nx = Math.cos(a) * r,
				ny = Math.sin(a) * r;
			out.push({ x: C0 + nx * S, y: C0 + ny * S, z: 0, vis: true, nx, ny, nz: 0, onHorizon: true });
		}
		return out;
	};

	const mid: SpherePoint[] = [];
	const backAngs: number[] = [];
	for (let i = 0; i < n; i++) {
		const a = src[i],
			b = src[(i + 1) % n];
		const aF = isFront(a),
			bF = isFront(b);
		if (!aF) backAngs.push(angOf(a));
		if (aF) mid.push(a);
		if (aF !== bF) mid.push(horizonHit(a, b));
	}
	const closed: SpherePoint[] = [];
	for (let i = 0; i < mid.length; i++) {
		const p = mid[i],
			q = mid[(i + 1) % mid.length];
		closed.push(p);
		if (p.onHorizon && q.onHorizon) {
			const arc = arcBetween(p, q, backAngs);
			for (let k = 0; k < arc.length; k++) closed.push(arc[k]);
		}
	}
	let visN = 0,
		minX = 1e9,
		maxX = -1e9;
	for (let i = 0; i < closed.length; i++) {
		const pr = closed[i];
		if (pr.vis || pr.z > eps || pr.onHorizon) {
			visN++;
			if (pr.x < minX) minX = pr.x;
			if (pr.x > maxX) maxX = pr.x;
		}
	}
	return {
		pts: closed,
		hidden: visN < Math.max(3, n * 0.18),
		closedByArc: true,
		visMean: closed.length ? visN / closed.length : 0,
		width: visN ? maxX - minX : 0,
	};
}

/** Project a face-plane ring and convert the visible horizon-clipped points to 2D. */
export function projectFaceRing(
	pts: Ring,
	pose: HeadPose,
	space: SphereSpace = DEFAULT_SPACE,
): { pts: Ring; hidden: boolean } {
	const clipped = clipRingToFrontHorizon(projectRingOnSphere(pts, pose, space), space);
	if (clipped.hidden || !clipped.pts.length) return { pts: [], hidden: true };
	const out: Ring = [];
	for (const p of clipped.pts) {
		if (p.vis || p.onHorizon) out.push([p.x, p.y]);
	}
	return { pts: out, hidden: out.length < 3 };
}

/** Project an open polyline (the product mouth). No horizon seal — a
 *  back-facing cap would invent a silhouette the stroke does not have. */
export function projectOpenPolyline(pts: Ring, pose: HeadPose, space: SphereSpace = DEFAULT_SPACE): Ring {
	pose._m = eulerMatrix(pose.pitch || 0, pose.yaw || 0, pose.roll || 0);
	const out: Ring = [];
	for (let i = 0; i < pts.length; i++) {
		const pr = projectOnSphere(pts[i][0], pts[i][1], pose, space);
		const radius = Math.hypot(pr.nx, pr.ny, pr.nz);
		if (pr.vis || radius > 1.02) out.push([pr.x, pr.y]);
	}
	return out;
}

/** Open polyline path (mouth strokes stay open). */
export function toOpenPath(pts: Ring): string {
	if (!pts.length) return "";
	return pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join("");
}
