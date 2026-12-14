/**
 * Catmull-Rom → cubic Bézier smoothing for the zero-dependency charts.
 *
 * The curve passes through every data point (values stay exact where the
 * dots sit); segment endpoints use the one-sided tangent (the endpoint
 * duplicated), so the first/last points lie on the curve with no overshoot
 * hook beyond the data. Degenerate inputs stay literal: 0 points = "",
 * 1 point = a lone moveto (dot only), 2 points = one straight segment —
 * no invented arc where there is nothing to smooth between.
 */
export interface ChartPoint {
	x: number;
	y: number;
}

const f = (n: number): string => n.toFixed(2);

export function smoothLinePath(points: ReadonlyArray<ChartPoint>): string {
	if (points.length === 0) return "";
	const first = points[0]!;
	if (points.length === 1) return `M${f(first.x)},${f(first.y)}`;
	if (points.length === 2) {
		const second = points[1]!;
		return `M${f(first.x)},${f(first.y)} L${f(second.x)},${f(second.y)}`;
	}
	let d = `M${f(first.x)},${f(first.y)}`;
	for (let i = 0; i < points.length - 1; i++) {
		const p0 = points[Math.max(0, i - 1)]!;
		const p1 = points[i]!;
		const p2 = points[i + 1]!;
		const p3 = points[Math.min(points.length - 1, i + 2)]!;
		const c1x = p1.x + (p2.x - p0.x) / 6;
		const c1y = p1.y + (p2.y - p0.y) / 6;
		const c2x = p2.x - (p3.x - p1.x) / 6;
		const c2y = p2.y - (p3.y - p1.y) / 6;
		d += ` C${f(c1x)},${f(c1y)} ${f(c2x)},${f(c2y)} ${f(p2.x)},${f(p2.y)}`;
	}
	return d;
}
