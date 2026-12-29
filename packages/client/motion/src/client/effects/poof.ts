/**
 * Classic macOS Dock "Poof" white-smoke effect.
 *
 * Clean-room implementation using one parent container with `filter: drop-shadow(...)`
 * so opaque borderless circles merge into a single scalloped cartoon cloud silhouette,
 * accompanied by cool-gray dust specks. Supports both:
 *  - `mode: "surround"` — perimeter-adaptive halo around a newly landed bubble
 *  - `mode: "vanish"` — centered classic cluster when a button/chip/item disappears
 */

import { motionDisabled } from "../motion-tokens";

export type PoofVariantId = "poof-dense" | "poof-cushion" | "poof-cascade" | "poof-swirl";

export interface EffectHandle {
	cancel(): void;
	finished: Promise<void>;
	/** Shift an active overlay effect when its anchor row moves (e.g. tail-row push-up). */
	setOffset?(dx: number, dy: number): void;
}

export interface PoofOptions {
	/** `"surround"` wraps the rect perimeter; `"vanish"` bursts from the center. */
	mode?: "surround" | "vanish";
	/** Pick a fixed variant or `"random"` (rotates without immediate repeat). */
	variant?: PoofVariantId | "random";
	/** Visual scale multiplier (`0.6`–`1.6`). */
	scale?: number;
	/** Base duration in ms (defaults to `400`). */
	durationMs?: number;
	/** Optional cloud fill color (validated safe CSS color). */
	color?: string;
	/** Optional speck fill color (validated safe CSS color). */
	speckColor?: string;
	/** Slow-motion multiplier (`1` normal, `0.3` slow preview). */
	playbackRate?: number;
	/** Target border radius used for perimeter anchoring. */
	borderRadiusPx?: number;
	/** Override overlay z-index (e.g. `1199` to sit beneath a `1200` bubble). */
	zIndex?: number;
}

export interface PerimeterAnchor {
	x: number;
	y: number;
	nx: number;
	ny: number;
	weight: number;
}

const POOF_VARIANTS: readonly PoofVariantId[] = ["poof-dense", "poof-cushion", "poof-cascade", "poof-swirl"];
const POOF_EASE = "cubic-bezier(0.25, 0.6, 0.35, 1)";
let lastRandomVariant: PoofVariantId | null = null;

/** Shared no-op handle returned under reduced-motion or absent DOM. */
export function noopEffectHandle(): EffectHandle {
	return { cancel: () => {}, finished: Promise.resolve() };
}

/** Pick a Poof variant without repeating the immediately preceding random pick. */
export function pickRandomPoofVariant(): PoofVariantId {
	const pool = lastRandomVariant ? POOF_VARIANTS.filter(v => v !== lastRandomVariant) : POOF_VARIANTS;
	const picked = pool[Math.floor(Math.random() * pool.length)] ?? "poof-dense";
	lastRandomVariant = picked;
	return picked;
}

/** Create a viewport-anchored fixed overlay container for unclipped effects. */
export function createFxOverlay(zIndex?: number): HTMLDivElement {
	const layer = document.createElement("div");
	layer.className = "mp-fx-layer";
	layer.setAttribute("aria-hidden", "true");
	if (zIndex !== undefined) layer.style.zIndex = String(zIndex);
	document.body.appendChild(layer);
	return layer;
}

/** Wrap a list of animations + overlay node into a clean cancellable handle. */
export function finalizeEffect(
	layer: HTMLElement,
	animations: Animation[],
	fallbackMs: number,
	playbackRate = 1,
): EffectHandle {
	const rate = Math.max(0.1, Math.min(4, playbackRate));
	if (rate !== 1) {
		for (const anim of animations) {
			try {
				anim.playbackRate = rate;
			} catch {
				// ignore unsupported playbackRate in mock environments
			}
		}
	}
	let done = false;
	let timer = 0;
	let resolveFinished: () => void = () => {};
	const finished = new Promise<void>(resolve => {
		resolveFinished = resolve;
	});
	const cleanup = (): void => {
		if (done) return;
		done = true;
		window.clearTimeout(timer);
		for (const anim of animations) {
			try {
				anim.cancel();
			} catch {
				// already finished
			}
		}
		layer.remove();
		resolveFinished();
	};
	timer = window.setTimeout(cleanup, Math.ceil(fallbackMs / rate) + 160);
	const setOffset = (dx: number, dy: number): void => {
		if (done) return;
		layer.style.transform =
			Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05 ? "" : `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
	};
	if (animations.length === 0) {
		cleanup();
	} else {
		Promise.allSettled(animations.map(a => a.finished)).then(cleanup, cleanup);
	}
	return { cancel: cleanup, finished, setOffset };
}

/** Extract a DOMRect-like box from an element or explicit rect. */
export function resolveTargetRect(
	target: Element | DOMRect | { left: number; top: number; width: number; height: number },
): {
	left: number;
	top: number;
	width: number;
	height: number;
} {
	if ("getBoundingClientRect" in target) {
		const r = target.getBoundingClientRect();
		return { left: r.left, top: r.top, width: r.width, height: r.height };
	}
	return {
		left: target.left,
		top: target.top,
		width: target.width,
		height: target.height,
	};
}

/** Deterministic 360° rounded-rect perimeter sampler with outward unit normals. */
export function samplePerimeterAnchors(
	rect: { left: number; top: number; width: number; height: number },
	count: number,
	tuckPx = 4,
	radiusPx = 16,
): PerimeterAnchor[] {
	const w = Math.max(20, rect.width);
	const h = Math.max(20, rect.height);
	const r = Math.min(radiusPx, h / 2, w / 2);
	const topLen = Math.max(0, w - 2 * r);
	const sideLen = Math.max(0, h - 2 * r);
	const arcLen = Math.PI * r * 0.5;
	const total = 2 * topLen + 2 * sideLen + 4 * arcLen;
	const out: PerimeterAnchor[] = [];

	for (let i = 0; i < count; i += 1) {
		let s = (((i + 0.35) / count) * total) % total;
		let x = 0;
		let y = 0;
		let nx = 0;
		let ny = 0;
		if (s < topLen) {
			x = r + s;
			y = 0;
			nx = 0;
			ny = -1;
		} else {
			s -= topLen;
			if (s < arcLen) {
				const a = -Math.PI / 2 + (s / arcLen) * (Math.PI / 2);
				x = w - r + Math.cos(a) * r;
				y = r + Math.sin(a) * r;
				nx = Math.cos(a);
				ny = Math.sin(a);
			} else {
				s -= arcLen;
				if (s < sideLen) {
					x = w;
					y = r + s;
					nx = 1;
					ny = 0;
				} else {
					s -= sideLen;
					if (s < arcLen) {
						const a = (s / arcLen) * (Math.PI / 2);
						x = w - r + Math.cos(a) * r;
						y = h - r + Math.sin(a) * r;
						nx = Math.cos(a);
						ny = Math.sin(a);
					} else {
						s -= arcLen;
						if (s < topLen) {
							x = w - r - s;
							y = h;
							nx = 0;
							ny = 1;
						} else {
							s -= topLen;
							if (s < arcLen) {
								const a = Math.PI / 2 + (s / arcLen) * (Math.PI / 2);
								x = r + Math.cos(a) * r;
								y = h - r + Math.sin(a) * r;
								nx = Math.cos(a);
								ny = Math.sin(a);
							} else {
								s -= arcLen;
								if (s < sideLen) {
									x = 0;
									y = h - r - s;
									nx = -1;
									ny = 0;
								} else {
									s -= sideLen;
									const a = Math.PI + (s / arcLen) * (Math.PI / 2);
									x = r + Math.cos(a) * r;
									y = r + Math.sin(a) * r;
									nx = Math.cos(a);
									ny = Math.sin(a);
								}
							}
						}
					}
				}
			}
		}
		const weight = ny > 0.25 ? 1.18 : Math.abs(nx) > 0.7 ? 1.05 : 0.92;
		out.push({
			x: rect.left + x - nx * tuckPx,
			y: rect.top + y - ny * tuckPx,
			nx,
			ny,
			weight,
		});
	}
	return out;
}

function makeDot(cls: string, x: number, y: number, diameter: number): HTMLSpanElement {
	const dot = document.createElement("span");
	dot.className = cls;
	dot.style.left = `${x.toFixed(1)}px`;
	dot.style.top = `${y.toFixed(1)}px`;
	dot.style.width = `${diameter.toFixed(1)}px`;
	dot.style.height = `${diameter.toFixed(1)}px`;
	return dot;
}

function spawnLobe(
	cluster: HTMLElement,
	x: number,
	y: number,
	diameter: number,
	bx: number,
	by: number,
	ex: number,
	ey: number,
	delayMs: number,
	durationMs: number,
	animations: Animation[],
): void {
	const lobe = makeDot("mp-poof-lobe", x, y, diameter);
	cluster.appendChild(lobe);
	animations.push(
		lobe.animate(
			[
				{ opacity: 0, transform: "translate(-50%, -50%) scale(0.4)", offset: 0 },
				{ opacity: 1, offset: 0.1 },
				{
					opacity: 1,
					transform: `translate(calc(-50% + ${bx.toFixed(1)}px), calc(-50% + ${by.toFixed(1)}px)) scale(1)`,
					offset: 0.2,
				},
				{ opacity: 1, offset: 0.7 },
				{
					opacity: 0,
					transform: `translate(calc(-50% + ${ex.toFixed(1)}px), calc(-50% + ${ey.toFixed(1)}px)) scale(0.5)`,
					offset: 1,
				},
			],
			{ duration: durationMs, delay: delayMs, easing: POOF_EASE, fill: "both" },
		),
	);
}

function spawnSpeck(
	cluster: HTMLElement,
	x: number,
	y: number,
	diameter: number,
	ex: number,
	ey: number,
	delayMs: number,
	durationMs: number,
	animations: Animation[],
): void {
	const speck = makeDot("mp-poof-speck", x, y, diameter);
	cluster.appendChild(speck);
	animations.push(
		speck.animate(
			[
				{ opacity: 0, transform: "translate(-50%, -50%) scale(0.6)", offset: 0 },
				{ opacity: 0.9, offset: 0.15 },
				{ opacity: 0.9, offset: 0.7 },
				{
					opacity: 0,
					transform: `translate(calc(-50% + ${ex.toFixed(1)}px), calc(-50% + ${ey.toFixed(1)}px)) scale(0.5)`,
					offset: 1,
				},
			],
			{ duration: durationMs, delay: delayMs, easing: POOF_EASE, fill: "both" },
		),
	);
}

function appendClassicCluster(
	cluster: HTMLElement,
	cx: number,
	cy: number,
	size: number,
	delayMs: number,
	durationMs: number,
	speckCount: number,
	animations: Animation[],
): void {
	const s = size / 128;
	const endAngle = Math.random() * Math.PI * 2;
	const endR = 10 * s;
	spawnLobe(
		cluster,
		cx,
		cy,
		58 * s,
		0,
		0,
		Math.cos(endAngle) * endR,
		Math.sin(endAngle) * endR,
		delayMs,
		durationMs,
		animations,
	);
	for (let i = 0; i < 7; i += 1) {
		const a = (i / 7) * Math.PI * 2 + ((Math.random() - 0.5) * 28 * Math.PI) / 180;
		const d = (30 + Math.random() * 7) * s;
		const r = (16 + Math.random() * 3) * s;
		const bx = Math.cos(a) * r;
		const by = Math.sin(a) * r * 0.82;
		const a2 = a + ((Math.random() - 0.5) * 30 * Math.PI) / 180;
		const r2 = r * (1.7 + Math.random() * 0.4);
		spawnLobe(
			cluster,
			cx,
			cy,
			d,
			bx,
			by,
			Math.cos(a2) * r2,
			Math.sin(a2) * r2 * 0.9,
			delayMs,
			durationMs,
			animations,
		);
	}
	for (let i = 0; i < speckCount; i += 1) {
		const a = (i / Math.max(1, speckCount)) * Math.PI * 2 + ((Math.random() - 0.5) * 50 * Math.PI) / 180;
		const d = (3 + Math.random() * 2) * s;
		const r = (30 + Math.random() * 14) * s;
		spawnSpeck(cluster, cx, cy, d, Math.cos(a) * r, Math.sin(a) * r * 0.9, delayMs, durationMs, animations);
	}
}

function shuffle<T>(items: readonly T[]): T[] {
	const out = [...items];
	for (let i = out.length - 1; i > 0; i -= 1) {
		const j = Math.floor(Math.random() * (i + 1));
		[out[i], out[j]] = [out[j]!, out[i]!];
	}
	return out;
}

/** Play the classic macOS Dock "Poof" smoke effect around or over `target`. */
export function playPoof(
	target: Element | DOMRect | { left: number; top: number; width: number; height: number },
	options: PoofOptions = {},
): EffectHandle {
	if (typeof document === "undefined" || motionDisabled()) return noopEffectHandle();
	const rect = resolveTargetRect(target);
	if (rect.width < 2 || rect.height < 2) return noopEffectHandle();

	const mode = options.mode ?? "surround";
	const variant = options.variant === "random" || !options.variant ? pickRandomPoofVariant() : options.variant;
	const scaleMul = Math.max(0.5, Math.min(2, options.scale ?? 1));
	const durationMs = Math.max(180, Math.min(1200, options.durationMs ?? 460));
	const radiusPx = options.borderRadiusPx ?? 16;

	const layer = createFxOverlay(options.zIndex);
	const cluster = document.createElement("div");
	cluster.className = "mp-poof-cluster";
	if (options.color) cluster.style.setProperty("--mp-poof-color", options.color);
	if (options.speckColor) cluster.style.setProperty("--mp-poof-speck", options.speckColor);
	layer.appendChild(cluster);

	const animations: Animation[] = [];
	const perimeter = 2 * (rect.width + rect.height);
	let maxEndMs = durationMs + 40;

	if (mode === "vanish") {
		const cx = rect.left + rect.width / 2;
		const cy = rect.top + rect.height / 2;
		const size = Math.max(64, Math.min(144, Math.max(rect.width, rect.height) * 1.45)) * scaleMul;
		appendClassicCluster(cluster, cx, cy, size, 0, durationMs, 6, animations);
		maxEndMs = durationMs;
	} else if (variant === "poof-dense") {
		const nInner = Math.max(22, Math.min(44, Math.round(perimeter / 14)));
		samplePerimeterAnchors(rect, nInner, 4, radiusPx).forEach((a, i) => {
			const d = (20 + Math.random() * 8) * a.weight * scaleMul;
			const r1 = (9 + Math.random() * 5) * scaleMul;
			const driftA = Math.atan2(a.ny, a.nx) + ((Math.random() - 0.5) * 26 * Math.PI) / 180;
			const r2 = r1 * (1.75 + Math.random() * 0.3);
			spawnLobe(
				cluster,
				a.x,
				a.y,
				d,
				a.nx * r1,
				a.ny * r1 * 0.86,
				Math.cos(driftA) * r2,
				Math.sin(driftA) * r2 * 0.9,
				(i % 3) * 6,
				durationMs,
				animations,
			);
		});
		const nOuter = Math.max(10, Math.min(20, Math.round(perimeter / 30)));
		samplePerimeterAnchors(rect, nOuter, 1, radiusPx).forEach(a => {
			const d = (14 + Math.random() * 7) * a.weight * scaleMul;
			const r1 = (15 + Math.random() * 6) * scaleMul;
			const driftA = Math.atan2(a.ny, a.nx) + ((Math.random() - 0.5) * 32 * Math.PI) / 180;
			const r2 = r1 * (1.55 + Math.random() * 0.3);
			spawnLobe(
				cluster,
				a.x,
				a.y,
				d,
				a.nx * r1,
				a.ny * r1 * 0.86,
				Math.cos(driftA) * r2,
				Math.sin(driftA) * r2 * 0.9,
				15 + Math.random() * 25,
				durationMs,
				animations,
			);
		});
		const nSpecks = Math.max(12, Math.min(22, Math.round(perimeter / 28)));
		samplePerimeterAnchors(rect, nSpecks, 2, radiusPx).forEach(a => {
			const r = (26 + Math.random() * 18) * scaleMul;
			spawnSpeck(
				cluster,
				a.x,
				a.y,
				(3 + Math.random() * 1.8) * scaleMul,
				a.nx * r,
				a.ny * r * 0.9,
				0,
				durationMs,
				animations,
			);
		});
	} else if (variant === "poof-cushion") {
		const nBottom = Math.max(16, Math.round(rect.width / 11));
		const bBottom = rect.top + rect.height - 2;
		for (let i = 0; i < nBottom; i += 1) {
			const frac = nBottom === 1 ? 0.5 : i / (nBottom - 1);
			const x = rect.left + 4 + frac * Math.max(16, rect.width - 8);
			const y = bBottom + (Math.random() - 0.5) * 6;
			const sideNorm = (frac - 0.5) * 2;
			const d = (24 + Math.random() * 10) * scaleMul;
			const r1 = (11 + Math.random() * 6) * scaleMul;
			const bx = sideNorm * 1.35 * r1;
			const by = (Math.abs(sideNorm) > 0.65 ? 0.15 : 0.45) * r1;
			spawnLobe(
				cluster,
				x,
				y,
				d,
				bx,
				by,
				bx * (1.8 + Math.random() * 0.35),
				by * 1.4 - (5 + Math.random() * 4) * scaleMul,
				Math.random() * 20,
				durationMs + 20,
				animations,
			);
		}
		const nWisps = Math.max(10, Math.round(perimeter / 42));
		samplePerimeterAnchors(rect, nWisps, 4, radiusPx)
			.filter(a => a.ny < 0.55)
			.forEach(a => {
				const d = (14 + Math.random() * 5) * scaleMul;
				const r1 = (8 + Math.random() * 5) * scaleMul;
				const bx = a.nx * r1;
				const by = a.ny * r1 * 0.85;
				spawnLobe(
					cluster,
					a.x,
					a.y,
					d,
					bx,
					by,
					bx * 1.85,
					by * 1.6 - 4 * scaleMul,
					14 + Math.random() * 14,
					durationMs,
					animations,
				);
			});
		for (let i = 0; i < 14; i += 1) {
			const side = i % 2 === 0 ? -1 : 1;
			const ox = side < 0 ? rect.left + 8 + Math.random() * 24 : rect.left + rect.width - 8 - Math.random() * 24;
			const oy = bBottom - Math.random() * 12;
			spawnSpeck(
				cluster,
				ox,
				oy,
				(3 + Math.random() * 1.8) * scaleMul,
				side * (26 + Math.random() * 22) * scaleMul,
				(-4 + Math.random() * 18) * scaleMul,
				10,
				durationMs + 10,
				animations,
			);
		}
		maxEndMs = durationMs + 48;
	} else if (variant === "poof-cascade") {
		const clusterCount = Math.max(5, Math.min(8, Math.round(perimeter / 95)));
		const anchors = samplePerimeterAnchors(rect, clusterCount, 2, radiusPx);
		const order = shuffle(anchors.map((_, idx) => idx));
		let maxStagger = 0;
		order.forEach((anchorIdx, step) => {
			const a = anchors[anchorIdx]!;
			const delay = Math.round((step / Math.max(1, clusterCount - 1)) * 68);
			if (delay > maxStagger) maxStagger = delay;
			appendClassicCluster(
				cluster,
				a.x,
				a.y,
				(56 + Math.random() * 16) * scaleMul,
				delay,
				durationMs,
				3 + (step % 2),
				animations,
			);
		});
		maxEndMs = maxStagger + durationMs;
	} else {
		// poof-swirl: subtle tangential drift clockwise or counter-clockwise
		const dir = Math.random() < 0.5 ? 1 : -1;
		const nLobes = Math.max(22, Math.min(40, Math.round(perimeter / 16)));
		samplePerimeterAnchors(rect, nLobes, 4, radiusPx).forEach((a, i) => {
			const d = (18 + Math.random() * 8) * a.weight * scaleMul;
			const tx = -a.ny * dir;
			const ty = a.nx * dir;
			const r1 = (9 + Math.random() * 5) * scaleMul;
			const bx = (a.nx * 0.8 + tx * 0.45) * r1;
			const by = (a.ny * 0.8 + ty * 0.45) * r1 * 0.9;
			const ex = (a.nx * 1.45 + tx * 1.05) * r1;
			const ey = (a.ny * 1.35 + ty * 1.05) * r1 * 0.9;
			spawnLobe(cluster, a.x, a.y, d, bx, by, ex, ey, (i % 4) * 6, durationMs + 30, animations);
		});
		const nSpecks = Math.max(12, Math.min(20, Math.round(perimeter / 30)));
		samplePerimeterAnchors(rect, nSpecks, 2, radiusPx).forEach(a => {
			const tx = -a.ny * dir;
			const ty = a.nx * dir;
			const r = (24 + Math.random() * 16) * scaleMul;
			spawnSpeck(
				cluster,
				a.x,
				a.y,
				(3 + Math.random() * 1.6) * scaleMul,
				(a.nx * 0.72 + tx * 0.85) * r,
				(a.ny * 0.72 + ty * 0.85) * r,
				8,
				durationMs + 20,
				animations,
			);
		});
		maxEndMs = durationMs + 54;
	}

	return finalizeEffect(layer, animations, maxEndMs, options.playbackRate);
}
