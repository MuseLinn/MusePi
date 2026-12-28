/**
 * Lightbox open/close morph math (M1.10 §3.3 一镜到底): the shared-element
 * flight between the source thumbnail rect and the lightbox stage rect,
 * linearized the same way the scene-switch FLIP (`morphFrame` in ChatView)
 * does it — translate + scale from a `top left` transform origin.
 *
 * Kept DOM-free so contract tests can pin the geometry without mounting
 * the lightbox.
 */

export interface MorphRect {
	left: number;
	top: number;
	width: number;
	height: number;
}

export interface MorphTransform {
	dx: number;
	dy: number;
	sx: number;
	sy: number;
}

/**
 * Transform that maps `target` (the element's final layout rect) onto
 * `origin` (the source thumbnail rect), for a `top left` transform origin:
 *
 *   translate(dx, dy) scale(sx, sy)  applied to the target element
 *
 * makes its box coincide with the origin rect. The lightbox renders at its
 * final layout first, then plays this transform reversed (origin → identity)
 * so the image appears to grow out of the thumbnail.
 *
 * Returns `null` for degenerate input (zero/negative/non-finite dimension)
 * so callers can fall back to the plain fade — a zero-sized source cannot
 * be flown from.
 */
export function computeMorph(origin: MorphRect, target: MorphRect): MorphTransform | null {
	for (const r of [origin, target]) {
		if (!Number.isFinite(r.left) || !Number.isFinite(r.top)) return null;
		if (!Number.isFinite(r.width) || !Number.isFinite(r.height)) return null;
		if (r.width <= 0 || r.height <= 0) return null;
	}
	return {
		dx: origin.left - target.left,
		dy: origin.top - target.top,
		sx: origin.width / target.width,
		sy: origin.height / target.height,
	};
}

import { oneTakeMotion } from "@musepi/client-motion/client";

export { motionDisabled } from "@musepi/client-motion/client";

export interface FlyOptions {
	/** Fly the box HOME into the source rectangle instead of out of it. */
	reverse?: boolean;
	fill?: FillMode;
}

/**
 * The shared-element flight: one recipe for every FLIP in the app (image
 * lightbox, standalone widget, composer scene swap). Geometry comes from
 * {@link computeMorph}; duration and curve from the one-take tokens.
 * Returns null for a degenerate rect, so callers fall back to their plain fade.
 */
export function flyFrame(
	element: HTMLElement,
	from: MorphRect,
	to: MorphRect,
	options: FlyOptions = {},
): Animation | null {
	const m = computeMorph(from, to);
	if (!m) return null;
	const motion = oneTakeMotion();
	const away = `translate(${m.dx}px, ${m.dy}px) scale(${m.sx}, ${m.sy})`;
	const frames = options.reverse
		? [
				{ transform: "none", transformOrigin: "top left" },
				{ transform: away, transformOrigin: "top left" },
			]
		: [
				{ transform: away, transformOrigin: "top left" },
				{ transform: "none", transformOrigin: "top left" },
			];
	return element.animate(frames, {
		duration: motion.durationMs,
		easing: motion.easing,
		...(options.fill ? { fill: options.fill } : {}),
	});
}

// ── Uniform (never-stretching) image flights ─────────────────────────────
//
// `flyFrame` scales x and y independently, which squashes the picture
// whenever the thumbnail's aspect differs from the stage's (a square
// cover chip flying to a wide contain stage). The image flight instead
// keeps ONE scale for both axes and aligns the *content* boxes (the
// image as fitted by each endpoint's `object-fit`), clipping to the
// endpoint box only where a cover/none fit overflows it. Contain↔contain
// flights carry no clip at all, so the stage shadow is never cut.
// `fill` endpoints have no aspect-preserving mapping and return null —
// callers fall back to `flyFrame`.

export interface NaturalSize {
	width: number;
	height: number;
}

/** Where the image content itself sits inside a box, per `object-fit`. */
export function fittedContentBox(box: MorphRect, natural: NaturalSize, fit: string): MorphRect {
	if (fit === "fill") return { ...box };
	let width: number;
	let height: number;
	if (fit === "none") {
		width = natural.width;
		height = natural.height;
	} else if (fit === "cover") {
		const scale = Math.max(box.width / natural.width, box.height / natural.height);
		width = natural.width * scale;
		height = natural.height * scale;
	} else {
		// contain / scale-down / anything else: fit wholly inside.
		const scale = Math.min(box.width / natural.width, box.height / natural.height);
		width = natural.width * scale;
		height = natural.height * scale;
	}
	return {
		left: box.left + (box.width - width) / 2,
		top: box.top + (box.height - height) / 2,
		width,
		height,
	};
}

export interface FlightClip {
	top: number;
	right: number;
	bottom: number;
	left: number;
	radius: number;
}

export interface FlightEnd {
	dx: number;
	dy: number;
	scale: number;
	clip?: FlightClip;
}

export interface ImageFlightInfo {
	natural: NaturalSize;
	/** The flying element's own fit (the stage image's) — its local content box. */
	layoutFit: string;
	fromFit: string;
	toFit: string;
	fromRadius: number;
	toRadius: number;
}

function flightEndpoint(
	layout: MorphRect,
	localContent: MorphRect,
	box: MorphRect,
	fit: string,
	radius: number,
	natural: NaturalSize,
): FlightEnd {
	const content = fittedContentBox(box, natural, fit);
	const scale = content.width / localContent.width;
	const dx = content.left - layout.left - scale * (localContent.left - layout.left);
	const dy = content.top - layout.top - scale * (localContent.top - layout.top);
	const end: FlightEnd = { dx, dy, scale };
	if (fit === "cover" || fit === "none") {
		// Content can overflow this endpoint's box: clip in local (pre-scale)
		// coordinates to the part that lands inside the box on screen.
		const pLeft = (box.left - layout.left - dx) / scale;
		const pTop = (box.top - layout.top - dy) / scale;
		const pRight = (box.left + box.width - layout.left - dx) / scale;
		const pBottom = (box.top + box.height - layout.top - dy) / scale;
		end.clip = {
			top: Math.max(0, pTop),
			left: Math.max(0, pLeft),
			right: Math.max(0, layout.width - pRight),
			bottom: Math.max(0, layout.height - pBottom),
			radius: Math.max(0, radius) / scale,
		};
	}
	return end;
}

/**
 * Both endpoint keyframes for one uniform flight, in the flying element's
 * local space (`top left` origin): `from` maps its content onto the
 * `from` box's content, `to` onto the `to` box's. Either direction is the
 * same call with the boxes swapped, which is also what makes a
 * mid-flight reversal continuous — pass the *visual* box as `from`.
 * Returns null for degenerate boxes/natural size or a `fill` fit.
 */
export function imageFlightFrames(
	layout: MorphRect,
	from: MorphRect,
	to: MorphRect,
	info: ImageFlightInfo,
): { from: FlightEnd; to: FlightEnd } | null {
	for (const r of [layout, from, to]) {
		if (!Number.isFinite(r.left) || !Number.isFinite(r.top)) return null;
		if (!Number.isFinite(r.width) || !Number.isFinite(r.height)) return null;
		if (r.width <= 0 || r.height <= 0) return null;
	}
	const { natural } = info;
	if (!(natural.width > 0) || !(natural.height > 0)) return null;
	if (!Number.isFinite(natural.width) || !Number.isFinite(natural.height)) return null;
	if (info.fromFit === "fill" || info.toFit === "fill" || info.layoutFit === "fill") return null;
	if (!Number.isFinite(info.fromRadius) || !Number.isFinite(info.toRadius)) return null;
	const localContent = fittedContentBox(layout, natural, info.layoutFit);
	if (!(localContent.width > 0) || !(localContent.height > 0)) return null;
	return {
		from: flightEndpoint(layout, localContent, from, info.fromFit, info.fromRadius, natural),
		to: flightEndpoint(layout, localContent, to, info.toFit, info.toRadius, natural),
	};
}

function flightPx(value: number): string {
	return `${Math.max(0, Math.round(value * 100) / 100)}px`;
}

function flightKeyframe(end: FlightEnd, clip: FlightClip | undefined): Keyframe {
	const transform =
		end.dx === 0 && end.dy === 0 && end.scale === 1
			? "none"
			: `translate(${end.dx}px, ${end.dy}px) scale(${end.scale})`;
	return {
		transform,
		transformOrigin: "top left",
		...(clip
			? {
					clipPath: `inset(${flightPx(clip.top)} ${flightPx(clip.right)} ${flightPx(clip.bottom)} ${flightPx(
						clip.left,
					)} round ${flightPx(clip.radius)})`,
				}
			: {}),
	};
}

/**
 * The uniform image flight on the one-take token. When either endpoint
 * needs a clip (cover/none), both keyframes carry one — the unclipped
 * endpoint gets zero insets at its own radius — so WAAPI interpolates
 * the inset instead of jumping between inset() and none.
 */
export function flyImageFrame(
	element: HTMLElement,
	layout: MorphRect,
	from: MorphRect,
	to: MorphRect,
	info: ImageFlightInfo,
	options: { fill?: FillMode } = {},
): Animation | null {
	const frames = imageFlightFrames(layout, from, to, info);
	if (!frames) return null;
	const needsClip = frames.from.clip !== undefined || frames.to.clip !== undefined;
	const fromClip = needsClip
		? (frames.from.clip ?? {
				top: 0,
				right: 0,
				bottom: 0,
				left: 0,
				radius: Math.max(0, info.fromRadius) / frames.from.scale,
			})
		: undefined;
	const toClip = needsClip
		? (frames.to.clip ?? {
				top: 0,
				right: 0,
				bottom: 0,
				left: 0,
				radius: Math.max(0, info.toRadius) / frames.to.scale,
			})
		: undefined;
	const motion = oneTakeMotion();
	return element.animate([flightKeyframe(frames.from, fromClip), flightKeyframe(frames.to, toClip)], {
		duration: motion.durationMs,
		easing: motion.easing,
		...(options.fill ? { fill: options.fill } : {}),
	});
}
