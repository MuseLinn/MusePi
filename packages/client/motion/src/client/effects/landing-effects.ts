/**
 * Alternate message-landing effects alongside classic macOS Dock "Poof":
 *  - `playComicPuff`  — Q弹漫画噗烟 (outlined cartoon puffs + impact ring + stars)
 *  - `playRipple`     — 液态玻璃涟漪 (matching-radius concentric rings + sheen pass)
 *  - `playSpark`      — 微星芒 (compact 4-point star bursts around the perimeter)
 *  - `playSpeedline`  — 漫画速度线 (crisp short radial action ticks)
 */

import { motionDisabled } from "../motion-tokens";
import {
	createFxOverlay,
	type EffectHandle,
	finalizeEffect,
	noopEffectHandle,
	resolveTargetRect,
	samplePerimeterAnchors,
} from "./poof";

export interface LandingEffectOptions {
	scale?: number;
	durationMs?: number;
	color?: string;
	playbackRate?: number;
	borderRadiusPx?: number;
	zIndex?: number;
}

const STAR_SVG =
	'<svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true"><path d="M12 1 L14.8 9.2 L23 12 L14.8 14.8 L12 23 L9.2 14.8 L1 12 L9.2 9.2 Z" fill="currentColor"/></svg>';

type RectInput = Element | DOMRect | { left: number; top: number; width: number; height: number };

/** Q弹漫画噗烟: bold outlined puffs + expanding impact ring + 4 corner stars. */
export function playComicPuff(target: RectInput, options: LandingEffectOptions = {}): EffectHandle {
	if (typeof document === "undefined" || motionDisabled()) return noopEffectHandle();
	const rect = resolveTargetRect(target);
	if (rect.width < 2 || rect.height < 2) return noopEffectHandle();

	const scaleMul = Math.max(0.5, Math.min(2, options.scale ?? 1));
	const durationMs = Math.max(220, Math.min(900, options.durationMs ?? 420));
	const radiusPx = options.borderRadiusPx ?? 16;
	const layer = createFxOverlay(options.zIndex);
	const animations: Animation[] = [];

	// Expanding rounded impact ring
	const ring = document.createElement("div");
	ring.className = "mp-comic-puff-ring";
	ring.style.left = `${rect.left - 2}px`;
	ring.style.top = `${rect.top - 2}px`;
	ring.style.width = `${rect.width + 4}px`;
	ring.style.height = `${rect.height + 4}px`;
	ring.style.borderRadius = `${radiusPx}px`;
	if (options.color) ring.style.borderColor = options.color;
	layer.appendChild(ring);
	animations.push(
		ring.animate(
			[
				{ opacity: 0.9, transform: "scale(0.96)" },
				{ opacity: 0, transform: "scale(1.1, 1.24)" },
			],
			{ duration: Math.round(durationMs * 0.72), easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "both" },
		),
	);

	// Outlined cartoon cloud lobes along the perimeter
	const perimeter = 2 * (rect.width + rect.height);
	const count = Math.max(10, Math.min(20, Math.round(perimeter / 34)));
	samplePerimeterAnchors(rect, count, 2, radiusPx).forEach((a, i) => {
		const size = (16 + (i % 3) * 5) * a.weight * scaleMul;
		const dot = document.createElement("span");
		dot.className = "mp-comic-puff-dot";
		dot.style.left = `${a.x.toFixed(1)}px`;
		dot.style.top = `${a.y.toFixed(1)}px`;
		dot.style.width = `${size.toFixed(1)}px`;
		dot.style.height = `${size.toFixed(1)}px`;
		if (options.color) dot.style.background = options.color;
		layer.appendChild(dot);

		const dist = (18 + (i % 4) * 5) * scaleMul;
		const dx = a.nx * dist;
		const dy = a.ny * dist - 4;
		animations.push(
			dot.animate(
				[
					{ opacity: 0, transform: "translate(-50%, -50%) scale(0.25)", offset: 0 },
					{
						opacity: 1,
						transform: `translate(calc(-50% + ${(dx * 0.68).toFixed(1)}px), calc(-50% + ${(dy * 0.68).toFixed(1)}px)) scale(1.18)`,
						offset: 0.28,
					},
					{
						opacity: 1,
						transform: `translate(calc(-50% + ${dx.toFixed(1)}px), calc(-50% + ${dy.toFixed(1)}px)) scale(0.95)`,
						offset: 0.65,
					},
					{
						opacity: 0,
						transform: `translate(calc(-50% + ${(dx * 1.18).toFixed(1)}px), calc(-50% + ${(dy - 5).toFixed(1)}px)) scale(0.18)`,
						offset: 1,
					},
				],
				{ duration: durationMs, delay: (i % 3) * 14, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "both" },
			),
		);
	});

	// 4 comic corner stars
	const corners = [
		{ x: rect.left - 4, y: rect.top - 4, dx: -14, dy: -16 },
		{ x: rect.left + rect.width + 4, y: rect.top - 4, dx: 14, dy: -16 },
		{ x: rect.left - 6, y: rect.top + rect.height + 2, dx: -16, dy: 10 },
		{ x: rect.left + rect.width + 6, y: rect.top + rect.height + 2, dx: 16, dy: 10 },
	];
	corners.forEach((c, idx) => {
		const star = document.createElement("span");
		star.className = "mp-spark-star";
		star.innerHTML = STAR_SVG;
		star.style.left = `${c.x.toFixed(1)}px`;
		star.style.top = `${c.y.toFixed(1)}px`;
		star.style.color = options.color ?? "var(--accent, #f59e0b)";
		layer.appendChild(star);
		animations.push(
			star.animate(
				[
					{ opacity: 0, transform: "translate(-50%, -50%) scale(0.2) rotate(-25deg)", offset: 0 },
					{
						opacity: 1,
						transform: `translate(calc(-50% + ${(c.dx * 0.65).toFixed(1)}px), calc(-50% + ${(c.dy * 0.65).toFixed(1)}px)) scale(1.1) rotate(12deg)`,
						offset: 0.35,
					},
					{
						opacity: 0,
						transform: `translate(calc(-50% + ${c.dx.toFixed(1)}px), calc(-50% + ${c.dy.toFixed(1)}px)) scale(0.35) rotate(48deg)`,
						offset: 1,
					},
				],
				{ duration: durationMs, delay: idx * 24, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "both" },
			),
		);
	});

	return finalizeEffect(layer, animations, durationMs + 100, options.playbackRate);
}

/** 液态玻璃涟漪: dual concentric same-radius glass rings + diagonal sheen pass. */
export function playRipple(target: RectInput, options: LandingEffectOptions = {}): EffectHandle {
	if (typeof document === "undefined" || motionDisabled()) return noopEffectHandle();
	const rect = resolveTargetRect(target);
	if (rect.width < 2 || rect.height < 2) return noopEffectHandle();

	const durationMs = Math.max(240, Math.min(900, options.durationMs ?? 460));
	const radiusPx = options.borderRadiusPx ?? 16;
	const layer = createFxOverlay(options.zIndex);
	const animations: Animation[] = [];

	[0, 80].forEach((delay, idx) => {
		const ring = document.createElement("div");
		ring.className = "mp-ripple-ring";
		ring.style.left = `${rect.left}px`;
		ring.style.top = `${rect.top}px`;
		ring.style.width = `${rect.width}px`;
		ring.style.height = `${rect.height}px`;
		ring.style.borderRadius = `${radiusPx}px`;
		if (options.color) ring.style.borderColor = options.color;
		layer.appendChild(ring);
		const endScaleX = 1.07 + idx * 0.04;
		const endScaleY = 1.24 + idx * 0.1;
		animations.push(
			ring.animate(
				[
					{ opacity: 0.78, transform: "scale(0.99)" },
					{ opacity: 0, transform: `scale(${endScaleX}, ${endScaleY})` },
				],
				{ duration: durationMs, delay, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "both" },
			),
		);
	});

	const sheen = document.createElement("div");
	sheen.className = "mp-ripple-sheen";
	sheen.style.left = `${rect.left}px`;
	sheen.style.top = `${rect.top}px`;
	sheen.style.width = `${rect.width}px`;
	sheen.style.height = `${rect.height}px`;
	sheen.style.borderRadius = `${radiusPx}px`;
	layer.appendChild(sheen);

	return finalizeEffect(layer, animations, durationMs + 120, options.playbackRate);
}

/** 微星芒: crisp 4-point twinkling star burst rising softly around the perimeter. */
export function playSpark(target: RectInput, options: LandingEffectOptions = {}): EffectHandle {
	if (typeof document === "undefined" || motionDisabled()) return noopEffectHandle();
	const rect = resolveTargetRect(target);
	if (rect.width < 2 || rect.height < 2) return noopEffectHandle();

	const scaleMul = Math.max(0.5, Math.min(2, options.scale ?? 1));
	const durationMs = Math.max(280, Math.min(1000, options.durationMs ?? 520));
	const radiusPx = options.borderRadiusPx ?? 16;
	const layer = createFxOverlay(options.zIndex);
	const animations: Animation[] = [];

	const count = 8;
	samplePerimeterAnchors(rect, count, -2, radiusPx).forEach((a, idx) => {
		const star = document.createElement("span");
		star.className = "mp-spark-star";
		star.innerHTML = STAR_SVG;
		const size = (10 + (idx % 3) * 4) * scaleMul;
		star.style.width = `${size.toFixed(1)}px`;
		star.style.height = `${size.toFixed(1)}px`;
		star.style.left = `${a.x.toFixed(1)}px`;
		star.style.top = `${a.y.toFixed(1)}px`;
		star.style.color = options.color ?? (idx % 2 === 0 ? "var(--accent, #38bdf8)" : "var(--fg, #ffffff)");
		layer.appendChild(star);

		const dist = (18 + (idx % 3) * 10) * scaleMul;
		const dx = a.nx * dist;
		const dy = a.ny * dist - 10 * scaleMul;
		animations.push(
			star.animate(
				[
					{ opacity: 0, transform: "translate(-50%, -50%) scale(0.2) rotate(0deg)", offset: 0 },
					{
						opacity: 1,
						transform: `translate(calc(-50% + ${(dx * 0.55).toFixed(1)}px), calc(-50% + ${(dy * 0.55).toFixed(1)}px)) scale(1.15) rotate(24deg)`,
						offset: 0.34,
					},
					{
						opacity: 0,
						transform: `translate(calc(-50% + ${dx.toFixed(1)}px), calc(-50% + ${dy.toFixed(1)}px)) scale(0.25) rotate(68deg)`,
						offset: 1,
					},
				],
				{ duration: durationMs, delay: (idx % 4) * 32, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "both" },
			),
		);
	});

	return finalizeEffect(layer, animations, durationMs + 140, options.playbackRate);
}

/** 漫画速度线: snappy short radial speed lines bursting outward for 220ms. */
export function playSpeedline(target: RectInput, options: LandingEffectOptions = {}): EffectHandle {
	if (typeof document === "undefined" || motionDisabled()) return noopEffectHandle();
	const rect = resolveTargetRect(target);
	if (rect.width < 2 || rect.height < 2) return noopEffectHandle();

	const scaleMul = Math.max(0.5, Math.min(2, options.scale ?? 1));
	const durationMs = Math.max(160, Math.min(500, options.durationMs ?? 240));
	const radiusPx = options.borderRadiusPx ?? 16;
	const layer = createFxOverlay(options.zIndex);
	const animations: Animation[] = [];

	const count = 10;
	samplePerimeterAnchors(rect, count, -4, radiusPx).forEach((a, idx) => {
		const angleDeg = (Math.atan2(a.ny, a.nx) * 180) / Math.PI;
		const len = (14 + (idx % 3) * 7) * scaleMul;
		const tick = document.createElement("span");
		tick.className = "mp-speedline";
		tick.style.left = `${a.x.toFixed(1)}px`;
		tick.style.top = `${a.y.toFixed(1)}px`;
		tick.style.width = `${len.toFixed(1)}px`;
		if (options.color) tick.style.setProperty("--mp-speedline-color", options.color);
		layer.appendChild(tick);

		const travel = 18 * scaleMul;
		animations.push(
			tick.animate(
				[
					{ opacity: 0, transform: `rotate(${angleDeg.toFixed(1)}deg) translateX(0px) scaleX(0.35)` },
					{
						opacity: 0.95,
						transform: `rotate(${angleDeg.toFixed(1)}deg) translateX(${(travel * 0.45).toFixed(1)}px) scaleX(1.1)`,
						offset: 0.32,
					},
					{
						opacity: 0,
						transform: `rotate(${angleDeg.toFixed(1)}deg) translateX(${travel.toFixed(1)}px) scaleX(0.25)`,
					},
				],
				{ duration: durationMs, delay: (idx % 2) * 18, easing: "cubic-bezier(0.2, 0.9, 0.3, 1)", fill: "both" },
			),
		);
	});

	return finalizeEffect(layer, animations, durationMs + 60, options.playbackRate);
}
