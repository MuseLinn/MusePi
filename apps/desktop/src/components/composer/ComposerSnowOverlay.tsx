import { motionDisabled } from "@musepi/client-core";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { SeasonId } from "../../lib/seasonal-touches";

const SNOW_CANVAS_HEIGHT = 108;
const SNOW_CAP_OVERLAP = 34;
const DEFAULT_SHELL_RADIUS = 16;
const MAX_DPR = 2;
const EDITING_CONTROL_KEYS = new Set(["Backspace", "Delete", "Enter"]);
const GRAVITY_PX_S2 = 165;
const FROST_TEXT_LEN_MAX = 240;

export function frostIntensityForLength(textLength: number): number {
	if (!Number.isFinite(textLength) || textLength <= 0) return 0;
	const t = Math.min(1, textLength / FROST_TEXT_LEN_MAX);
	return 0.18 + 0.82 * Math.sqrt(t);
}

interface Snowflake {
	x: number;
	y: number;
	r: number;
	vy: number;
	swayAmp: number;
	swayFreq: number;
	phase: number;
	alpha: number;
}

export interface ShedFlake {
	x: number;
	y: number;
	vx: number;
	vy: number;
	r: number;
	alpha: number;
	life: number;
	maxLife: number;
}

export interface SnowCapSimulation {
	width: number;
	radius: number;
	baseTopY: number;
	accum: Float32Array;
	capFill: Float32Array;
	shedFlakes: ShedFlake[];
	idleSeconds: number;
}

/**
 * Compute the Y coordinate of the outer shell's rounded top edge inside the
 * snow-cap canvas, where `baseTopY` is the horizontal top edge (`H - overlap`).
 */
export function shellTopEdgeY(x: number, width: number, radius: number, baseTopY: number): number {
	const r = Math.max(0, Math.min(radius, width / 2));
	if (r <= 0) return baseTopY;
	if (x < r) {
		const dx = r - x;
		return baseTopY + (r - Math.sqrt(Math.max(0, r * r - dx * dx)));
	}
	if (x > width - r) {
		const dx = x - (width - r);
		return baseTopY + (r - Math.sqrt(Math.max(0, r * r - dx * dx)));
	}
	return baseTopY;
}

/** Smooth 0..1 interpolation for corner tapering. */
function smoothstep(edge0: number, edge1: number, x: number): number {
	if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
	const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
	return t * t * (3 - 2 * t);
}

/**
 * Baseline organic snow-cap thickness at column `x`, tapering to 0 at the
 * outer corners so accumulation follows the rounded shell border cleanly.
 */
export function baseSnowThickness(x: number, width: number, radius: number): number {
	if (width <= 0) return 0;
	const edgeDist = Math.min(x, width - x);
	const cornerFade = smoothstep(5, Math.max(14, radius + 4), edgeDist);
	const wave = 2.3 + Math.sin(x * 0.043) * 1.05 + Math.sin(x * 0.117 + 1.4) * 0.58 + Math.cos(x * 0.23 + 0.7) * 0.3;
	return Math.max(0.35, wave) * cornerFade;
}

function readLightTheme(): boolean {
	if (typeof document === "undefined") return false;
	const root = document.documentElement;
	if (root.dataset.theme === "light" || root.dataset.colorScheme === "light") return true;
	if (root.dataset.theme === "dark" || root.dataset.colorScheme === "dark") return false;
	return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)").matches;
}

function useComposerVisualState(): { light: boolean; reducedMotion: boolean } {
	const [light, setLight] = useState(readLightTheme);
	const [reducedMotion, setReducedMotion] = useState(() => motionDisabled());

	useEffect(() => {
		if (typeof document === "undefined") return;
		const sync = (): void => {
			setLight(readLightTheme());
			setReducedMotion(motionDisabled());
		};
		sync();

		const observer = new MutationObserver(sync);
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["data-theme", "data-color-scheme", "class"],
		});

		const mqMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
		const mqScheme = window.matchMedia?.("(prefers-color-scheme: light)");
		mqMotion?.addEventListener?.("change", sync);
		mqScheme?.addEventListener?.("change", sync);

		return () => {
			observer.disconnect();
			mqMotion?.removeEventListener?.("change", sync);
			mqScheme?.removeEventListener?.("change", sync);
		};
	}, []);

	return { light, reducedMotion };
}

function createFlakes(width: number, height: number): Snowflake[] {
	const count = Math.max(18, Math.min(48, Math.round(width / 16)));
	const flakes: Snowflake[] = [];
	for (let i = 0; i < count; i++) {
		flakes.push({
			x: Math.random() * width,
			y: Math.random() * Math.max(16, height - SNOW_CAP_OVERLAP),
			r: 0.8 + Math.random() * 1.35,
			vy: 14 + Math.random() * 20,
			swayAmp: 4 + Math.random() * 8,
			swayFreq: 0.7 + Math.random() * 1.1,
			phase: Math.random() * Math.PI * 2,
			alpha: 0.28 + Math.random() * 0.56,
		});
	}
	return flakes;
}

export function createSnowCapSimulation(width: number, radius: number, baseTopY: number): SnowCapSimulation {
	const len = Math.max(1, width + 1);
	const capFill = new Float32Array(len);
	capFill.fill(1);
	return {
		width,
		radius,
		baseTopY,
		accum: new Float32Array(len),
		capFill,
		shedFlakes: [],
		idleSeconds: 0,
	};
}

/** Whether a keyboard event represents a text-editing keystroke that should jostle the snow cap. */
export function isSnowShakeKey(event: {
	key: string;
	ctrlKey?: boolean;
	metaKey?: boolean;
	altKey?: boolean;
	isComposing?: boolean;
}): boolean {
	if (event.ctrlKey || event.metaKey || event.altKey) return false;
	if (event.isComposing) return true;
	if (EDITING_CONTROL_KEYS.has(event.key)) return true;
	return event.key.length === 1;
}

/**
 * Apply a typing tremor impulse to the snow cap: dislodges localized snow patches
 * along the rounded top rim and spawns tumbling snow crumbs from the shaken spots.
 */
export function applySnowShakeImpulse(sim: SnowCapSimulation, intensity = 1): void {
	const { width, radius, baseTopY, accum, capFill, shedFlakes } = sim;
	if (width <= 12) return;

	const clamped = Math.max(0.35, Math.min(1.8, intensity));
	sim.idleSeconds = 0;

	const minX = Math.max(6, radius * 0.55);
	const maxX = Math.max(minX + 4, width - minX);
	const span = maxX - minX;
	const clusters = 2 + Math.floor(Math.random() * 2);

	for (let c = 0; c < clusters; c++) {
		const center = minX + Math.random() * span;
		const halfSpread = 12 + Math.random() * 18;
		const start = Math.max(1, Math.floor(center - halfSpread));
		const end = Math.min(width - 1, Math.ceil(center + halfSpread));
		const strength = (0.18 + Math.random() * 0.16) * clamped;

		let shedBudget = 0;
		for (let ix = start; ix <= end; ix++) {
			const dist = Math.abs(ix - center) / halfSpread;
			if (dist >= 1) continue;
			const falloff = (1 - dist * dist) ** 2;
			const prevFill = capFill[ix] ?? 1;
			const prevAccum = accum[ix] ?? 0;

			const nextFill = Math.max(0, prevFill - strength * falloff);
			const nextAccum = Math.max(0, prevAccum - strength * 2.1 * falloff);
			capFill[ix] = nextFill;
			accum[ix] = nextAccum;
			shedBudget += prevFill - nextFill + (prevAccum - nextAccum) * 0.35;
		}

		const spawnCount = Math.min(6, Math.max(1, Math.round(shedBudget * 0.55)));
		for (let s = 0; s < spawnCount; s++) {
			if (shedFlakes.length >= 160) shedFlakes.shift();
			const sx = Math.max(4, Math.min(width - 4, center + (Math.random() - 0.5) * halfSpread * 1.3));
			const edgeY = shellTopEdgeY(sx, width, radius, baseTopY);
			const outward = sx < width * 0.3 ? -1 : sx > width * 0.7 ? 1 : Math.random() < 0.5 ? -1 : 1;
			// Roughly 70% of crumbs hop upward first before gravity pulls them down.
			const popsUp = Math.random() < 0.7;
			const vy = popsUp ? -(26 + Math.random() * 44) * clamped : 8 + Math.random() * 22;
			shedFlakes.push({
				x: sx,
				y: edgeY - (0.6 + Math.random() * 2.2),
				vx: outward * (8 + Math.random() * 22) + (Math.random() - 0.5) * 14,
				vy,
				r: 0.75 + Math.random() * 1.35,
				alpha: 0.65 + Math.random() * 0.32,
				life: 0,
				maxLife: 0.62 + Math.random() * 0.45,
			});
		}
	}
}

function drawSeasonalParticleFrame(
	ctx: CanvasRenderingContext2D,
	flakes: Snowflake[],
	shedFlakes: ShedFlake[],
	season: Exclude<SeasonId, "winter">,
	width: number,
	radius: number,
	baseTopY: number,
	t: number,
	dt: number,
	light: boolean,
): void {
	for (let i = 0; i < flakes.length; i++) {
		const f = flakes[i];
		if (season === "summer") {
			// Fireflies drift gently upward/sideways with soft pulsing glow.
			f.y -= f.vy * 0.28 * dt;
			f.x += Math.sin(t * f.swayFreq + f.phase) * f.swayAmp * 0.55 * dt;
			if (f.y < -6 || f.x < -12 || f.x > width + 12) {
				f.x = Math.random() * width;
				f.y = baseTopY - 4 - Math.random() * 14;
				f.phase = Math.random() * Math.PI * 2;
				continue;
			}
			const pulse = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 2.4 + f.phase * 2));
			const edgeFade = smoothstep(0, 24, Math.min(f.x, width - f.x));
			const topFade = smoothstep(0, 18, f.y);
			const alpha = f.alpha * pulse * edgeFade * topFade;
			if (alpha <= 0.01) continue;
			const glowRgb = light ? "217, 152, 24" : "253, 224, 118";
			ctx.save();
			ctx.fillStyle = `rgba(${glowRgb}, ${alpha.toFixed(3)})`;
			ctx.shadowColor = `rgba(${glowRgb}, ${(alpha * 0.9).toFixed(3)})`;
			ctx.shadowBlur = 6;
			ctx.beginPath();
			ctx.arc(f.x, f.y, f.r * 1.15, 0, Math.PI * 2);
			ctx.fill();
			ctx.restore();
			continue;
		}

		// Spring sakura petals / Autumn maple-gold leaves drift down and tumble.
		const speedScale = season === "spring" ? 0.85 : 1.05;
		f.y += f.vy * speedScale * dt;
		const drawX = f.x + Math.sin(t * f.swayFreq + f.phase) * (f.swayAmp * 1.35);
		const edgeY = shellTopEdgeY(drawX, width, radius, baseTopY);
		if (f.y >= edgeY - 1 || drawX < -10 || drawX > width + 10) {
			f.x = Math.random() * width;
			f.y = -4 - Math.random() * 14;
			f.phase = Math.random() * Math.PI * 2;
			continue;
		}
		const topFade = smoothstep(0, 22, f.y);
		const bottomFade = 1 - smoothstep(edgeY - 10, edgeY, f.y);
		const edgeFade = smoothstep(0, 24, Math.min(drawX, width - drawX));
		const alpha = f.alpha * topFade * bottomFade * edgeFade;
		if (alpha <= 0.01) continue;

		const rgb =
			season === "spring" ? (light ? "236, 138, 166" : "255, 198, 218") : light ? "212, 118, 52" : "245, 162, 86";
		const angle = t * 1.6 + f.phase;
		ctx.save();
		ctx.translate(drawX, f.y);
		ctx.rotate(angle);
		ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
		ctx.beginPath();
		ctx.ellipse(0, 0, f.r * 2.1, f.r * 1.05, 0, 0, Math.PI * 2);
		ctx.fill();
		ctx.restore();
	}

	// Render typing-disturbed seasonal particles hopping up then drifting down.
	const shedRgb =
		season === "spring"
			? light
				? "236, 138, 166"
				: "255, 206, 224"
			: season === "summer"
				? light
					? "217, 152, 24"
					: "253, 224, 118"
				: light
					? "212, 118, 52"
					: "245, 162, 86";
	for (let i = shedFlakes.length - 1; i >= 0; i--) {
		const p = shedFlakes[i];
		p.life += dt;
		if (p.life >= p.maxLife || p.y >= SNOW_CANVAS_HEIGHT) {
			shedFlakes.splice(i, 1);
			continue;
		}
		p.vy += GRAVITY_PX_S2 * 0.72 * dt;
		p.vx *= Math.exp(-2.4 * dt);
		p.x += p.vx * dt;
		p.y += p.vy * dt;
		const progress = p.life / p.maxLife;
		const alpha = p.alpha * (1 - progress * progress);
		if (alpha <= 0.01) continue;
		ctx.fillStyle = `rgba(${shedRgb}, ${alpha.toFixed(3)})`;
		ctx.beginPath();
		ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
		ctx.fill();
	}
}

function drawSnowCapRun(
	ctx: CanvasRenderingContext2D,
	topPoints: Array<[number, number]>,
	bottomPoints: Array<[number, number]>,
	light: boolean,
): void {
	if (topPoints.length < 2) return;
	ctx.save();
	ctx.beginPath();
	ctx.moveTo(topPoints[0][0], topPoints[0][1]);
	for (let i = 1; i < topPoints.length; i++) {
		const prev = topPoints[i - 1];
		const curr = topPoints[i];
		const mx = (prev[0] + curr[0]) * 0.5;
		const my = (prev[1] + curr[1]) * 0.5;
		ctx.quadraticCurveTo(prev[0], prev[1], mx, my);
	}
	const lastTop = topPoints[topPoints.length - 1];
	ctx.lineTo(lastTop[0], lastTop[1]);
	for (let i = bottomPoints.length - 1; i >= 0; i--) {
		ctx.lineTo(bottomPoints[i][0], bottomPoints[i][1]);
	}
	ctx.closePath();

	if (light) {
		ctx.shadowColor = "rgba(130, 175, 232, 0.42)";
		ctx.shadowBlur = 4;
		ctx.shadowOffsetY = 1;
		ctx.fillStyle = "rgba(255, 255, 255, 0.96)";
		ctx.fill();
		ctx.shadowBlur = 0;
		ctx.shadowOffsetY = 0;
		ctx.strokeStyle = "rgba(150, 188, 236, 0.72)";
		ctx.lineWidth = 1.05;
		ctx.stroke();
	} else {
		ctx.shadowColor = "rgba(215, 235, 255, 0.42)";
		ctx.shadowBlur = 6;
		ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
		ctx.fill();
	}
	ctx.restore();
}

function drawSnowCap(
	ctx: CanvasRenderingContext2D,
	width: number,
	radius: number,
	baseTopY: number,
	accum: Float32Array,
	capFill: Float32Array,
	light: boolean,
): void {
	const step = 2;
	const insetX = Math.min(5, width * 0.05);
	const span = Math.max(0, width - insetX * 2);
	const cols = Math.max(2, Math.ceil(span / step) + 1);
	let topPoints: Array<[number, number]> = [];
	let bottomPoints: Array<[number, number]> = [];

	const flush = (): void => {
		if (topPoints.length >= 2) {
			drawSnowCapRun(ctx, topPoints, bottomPoints, light);
		}
		topPoints = [];
		bottomPoints = [];
	};

	for (let i = 0; i < cols; i++) {
		const x = Math.min(width - insetX, insetX + i * step);
		const edgeY = shellTopEdgeY(x, width, radius, baseTopY);
		const idx = Math.min(accum.length - 1, Math.max(0, Math.round(x)));
		const extra = accum[idx] ?? 0;
		const fill = capFill[idx] ?? 1;
		const thickness = baseSnowThickness(x, width, radius) * fill + extra;
		if (thickness <= 0.18) {
			flush();
			continue;
		}
		topPoints.push([x, edgeY - thickness]);
		bottomPoints.push([x, edgeY + 0.6]);
	}
	flush();
}

function acquireCanvas2D(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
	let ctx: CanvasRenderingContext2D | null = null;
	try {
		ctx = canvas.getContext("2d");
	} catch {
		return null;
	}
	if (!ctx || typeof ctx.createRadialGradient !== "function" || typeof ctx.arc !== "function") {
		return null;
	}
	try {
		const probe = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
		if (!probe || typeof probe.addColorStop !== "function") return null;
	} catch {
		return null;
	}
	return ctx;
}

/**
 * Falling snow particles and rounded-edge snow accumulation cap anchored to the
 * top border of `.gui-composer-shell`.
 */
export function ComposerSnowCap({ season = "winter" }: { season?: SeasonId } = {}): ReactNode {
	const canvasRef = useRef<HTMLCanvasElement | null>(null);
	const { light, reducedMotion } = useComposerVisualState();

	useEffect(() => {
		const canvas = canvasRef.current;
		const shell = canvas?.parentElement;
		if (!canvas || !shell) return;

		const ctx = acquireCanvas2D(canvas);
		if (!ctx) return;

		let width = 0;
		let radius = DEFAULT_SHELL_RADIUS;
		let dpr = 1;
		let flakes: Snowflake[] = [];
		let sim = createSnowCapSimulation(0, DEFAULT_SHELL_RADIUS, SNOW_CANVAS_HEIGHT - SNOW_CAP_OVERLAP);
		let rafId = 0;
		let lastTime = 0;
		let lastShakeAt = 0;

		const syncSize = (): void => {
			const rect = shell.getBoundingClientRect();
			const nextWidth = Math.max(0, Math.round(rect.width));
			if (nextWidth === 0) return;
			const parsedRadius = Number.parseFloat(getComputedStyle(shell).borderTopLeftRadius);
			radius = Number.isFinite(parsedRadius) && parsedRadius > 0 ? parsedRadius : DEFAULT_SHELL_RADIUS;
			dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, MAX_DPR));

			if (nextWidth !== width) {
				width = nextWidth;
				canvas.width = Math.round(width * dpr);
				canvas.height = Math.round(SNOW_CANVAS_HEIGHT * dpr);
				flakes = createFlakes(width, SNOW_CANVAS_HEIGHT);
				sim = createSnowCapSimulation(width, radius, SNOW_CANVAS_HEIGHT - SNOW_CAP_OVERLAP);
			} else {
				sim.radius = radius;
			}
		};

		const renderStatic = (): void => {
			if (!ctx || width <= 0) return;
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			ctx.clearRect(0, 0, width, SNOW_CANVAS_HEIGHT);
			if (season === "winter") {
				drawSnowCap(ctx, width, radius, SNOW_CANVAS_HEIGHT - SNOW_CAP_OVERLAP, sim.accum, sim.capFill, light);
			}
		};

		const triggerShake = (intensity = 1): void => {
			if (reducedMotion || width <= 0) return;
			const now = typeof performance !== "undefined" ? performance.now() : Date.now();
			if (now - lastShakeAt < 22) return;
			lastShakeAt = now;
			applySnowShakeImpulse(sim, intensity);
			if (!rafId && !document.hidden) {
				rafId = requestAnimationFrame(stepFrame);
			}
		};

		const onShellInput = (): void => {
			triggerShake(1);
		};

		const onShellKeyDown = (event: KeyboardEvent): void => {
			if (!isSnowShakeKey(event)) return;
			triggerShake(event.key === "Enter" ? 1.2 : 0.92);
		};

		const stepFrame = (now: number): void => {
			rafId = 0;
			if (!ctx || width <= 0) return;
			if (document.hidden) return;

			const dt = lastTime === 0 ? 1 / 60 : Math.min(0.05, (now - lastTime) / 1000);
			lastTime = now;
			const t = now / 1000;
			const baseTopY = SNOW_CANVAS_HEIGHT - SNOW_CAP_OVERLAP;
			sim.baseTopY = baseTopY;
			sim.idleSeconds += dt;

			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			ctx.clearRect(0, 0, width, SNOW_CANVAS_HEIGHT);

			const { accum, capFill, shedFlakes } = sim;

			if (season !== "winter") {
				drawSeasonalParticleFrame(ctx, flakes, shedFlakes, season, width, radius, baseTopY, t, dt, light);
				rafId = requestAnimationFrame(stepFrame);
				return;
			}

			const particleRgb = light ? "125, 170, 232" : "255, 255, 255";

			for (let i = 0; i < flakes.length; i++) {
				const f = flakes[i];
				f.y += f.vy * dt;
				const drawX = f.x + Math.sin(t * f.swayFreq + f.phase) * f.swayAmp;
				const edgeY = shellTopEdgeY(drawX, width, radius, baseTopY);

				if (f.y >= edgeY - 1 || drawX < -8 || drawX > width + 8) {
					const ix = Math.round(drawX);
					if (ix >= 4 && ix < accum.length - 4) {
						const fade = smoothstep(2, Math.max(8, radius * 0.95), Math.min(ix, width - ix));
						if ((capFill[ix] ?? 1) < 1) {
							capFill[ix] = Math.min(1, (capFill[ix] ?? 0) + 0.22 * fade);
							capFill[ix - 1] = Math.min(1, (capFill[ix - 1] ?? 0) + 0.14 * fade);
							capFill[ix + 1] = Math.min(1, (capFill[ix + 1] ?? 0) + 0.14 * fade);
						} else {
							accum[ix] = Math.min(3.5, accum[ix] + 0.38 * fade);
							accum[ix - 1] = Math.min(3.5, accum[ix - 1] + 0.22 * fade);
							accum[ix + 1] = Math.min(3.5, accum[ix + 1] + 0.22 * fade);
						}
					}
					f.x = Math.random() * width;
					f.y = -4 - Math.random() * 14;
					f.phase = Math.random() * Math.PI * 2;
					continue;
				}

				const topFade = smoothstep(0, 22, f.y);
				const bottomFade = 1 - smoothstep(edgeY - 10, edgeY, f.y);
				const edgeFade = smoothstep(0, 24, Math.min(drawX, width - drawX));
				const alpha = f.alpha * topFade * bottomFade * edgeFade;
				if (alpha <= 0.01) continue;

				ctx.fillStyle = `rgba(${particleRgb}, ${alpha.toFixed(3)})`;
				ctx.beginPath();
				ctx.arc(drawX, f.y, f.r, 0, Math.PI * 2);
				ctx.fill();
			}

			// Render snow crumbs dislodged from the rim when typing (part pops upward, then arcs down).
			const shedRgb = light ? "148, 188, 242" : "245, 250, 255";
			for (let i = shedFlakes.length - 1; i >= 0; i--) {
				const p = shedFlakes[i];
				p.life += dt;
				if (p.life >= p.maxLife || p.y >= SNOW_CANVAS_HEIGHT) {
					shedFlakes.splice(i, 1);
					continue;
				}
				p.vy += GRAVITY_PX_S2 * dt;
				p.vx *= Math.exp(-2.6 * dt);
				p.x += p.vx * dt;
				p.y += p.vy * dt;

				const progress = p.life / p.maxLife;
				const fade = (1 - progress * progress) * (1 - smoothstep(SNOW_CANVAS_HEIGHT - 14, SNOW_CANVAS_HEIGHT, p.y));
				const alpha = p.alpha * fade;
				if (alpha <= 0.01) continue;

				ctx.fillStyle = `rgba(${shedRgb}, ${alpha.toFixed(3)})`;
				ctx.beginPath();
				ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
				ctx.fill();
			}

			// Smooth and gently melt dynamic accumulation; slowly regrow shaken snow after typing pauses.
			const regrow = sim.idleSeconds > 1.2 ? 1 - Math.exp(-0.16 * dt) : 0;
			for (let i = 1; i < accum.length - 1; i++) {
				accum[i] = (accum[i - 1] * 0.15 + accum[i] * 0.7 + accum[i + 1] * 0.15) * 0.996;
				if (regrow > 0 && capFill[i] < 1) {
					const neighborAvg = (capFill[i - 1] + capFill[i] + capFill[i + 1]) / 3;
					capFill[i] = Math.min(1, neighborAvg + (1 - neighborAvg) * regrow);
				}
			}

			drawSnowCap(ctx, width, radius, baseTopY, accum, capFill, light);
			rafId = requestAnimationFrame(stepFrame);
		};

		syncSize();
		if (reducedMotion) {
			renderStatic();
		} else {
			rafId = requestAnimationFrame(stepFrame);
		}

		shell.addEventListener("input", onShellInput, true);
		shell.addEventListener("keydown", onShellKeyDown, true);

		const ro =
			typeof ResizeObserver !== "undefined"
				? new ResizeObserver(() => {
						syncSize();
						if (reducedMotion) renderStatic();
					})
				: null;
		ro?.observe(shell);

		const onVisibility = (): void => {
			if (document.hidden) {
				if (rafId) cancelAnimationFrame(rafId);
				rafId = 0;
				return;
			}
			lastTime = 0;
			if (!reducedMotion && !rafId) {
				rafId = requestAnimationFrame(stepFrame);
			}
		};
		document.addEventListener("visibilitychange", onVisibility);

		return () => {
			if (rafId) cancelAnimationFrame(rafId);
			shell.removeEventListener("input", onShellInput, true);
			shell.removeEventListener("keydown", onShellKeyDown, true);
			ro?.disconnect();
			document.removeEventListener("visibilitychange", onVisibility);
		};
	}, [light, reducedMotion, season]);

	return <canvas ref={canvasRef} className="gui-composer-snow-canvas" aria-hidden="true" />;
}

/** Deterministic PRNG so ice-crystal branches stay identical across resizes. */
function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function drawCrystalBranch(
	ctx: CanvasRenderingContext2D,
	x: number,
	y: number,
	angle: number,
	length: number,
	depth: number,
	rand: () => number,
	strokeColor: string,
	baseAlpha: number,
	cornerX: number,
	cornerY: number,
	reach: number,
): void {
	if (depth <= 0 || length < 2.2) return;

	const bend = (rand() - 0.5) * 0.22;
	const mx = x + Math.cos(angle + bend * 0.5) * (length * 0.5);
	const my = y + Math.sin(angle + bend * 0.5) * (length * 0.5);
	const ex = x + Math.cos(angle + bend) * length;
	const ey = y + Math.sin(angle + bend) * length;

	const dist = Math.hypot(ex - cornerX, ey - cornerY);
	const falloff = 1 - smoothstep(reach * 0.18, reach, dist);
	const alpha = baseAlpha * (0.35 + depth * 0.16) * falloff;
	if (alpha <= 0.008) return;

	ctx.strokeStyle = strokeColor;
	ctx.globalAlpha = alpha;
	ctx.lineWidth = Math.max(0.32, depth * 0.22);
	ctx.beginPath();
	ctx.moveTo(x, y);
	ctx.quadraticCurveTo(mx, my, ex, ey);
	ctx.stroke();

	const subCount = depth >= 3 ? 4 : 3;
	for (let i = 0; i < subCount; i++) {
		const frac = 0.2 + (i / subCount) * 0.62 + rand() * 0.08;
		const bx = x + (ex - x) * frac;
		const by = y + (ey - y) * frac;
		const side = i % 2 === 0 ? 1 : -1;
		const spread = 0.48 + rand() * 0.34;
		drawCrystalBranch(
			ctx,
			bx,
			by,
			angle + side * spread,
			length * (0.34 + rand() * 0.2),
			depth - 1,
			rand,
			strokeColor,
			baseAlpha * 0.82,
			cornerX,
			cornerY,
			reach,
		);
	}
}

function paintFrostTexture(
	ctx: CanvasRenderingContext2D,
	width: number,
	height: number,
	light: boolean,
	intensity: number,
	season: SeasonId,
): void {
	ctx.clearRect(0, 0, width, height);
	if (season !== "winter" || intensity <= 0.01) return;
	const rand = mulberry32(20261205);
	const reach = Math.min(180, Math.max(76, width * (0.14 + 0.14 * intensity)));

	// Soft frost haze anchored at the top-right corner.
	const haze = ctx.createRadialGradient(width, 0, 0, width, 0, reach * 0.92);
	if (light) {
		haze.addColorStop(0, `rgba(182, 214, 248, ${(0.38 * intensity).toFixed(3)})`);
		haze.addColorStop(0.42, `rgba(196, 222, 248, ${(0.16 * intensity).toFixed(3)})`);
		haze.addColorStop(1, "rgba(210, 230, 252, 0)");
	} else {
		haze.addColorStop(0, `rgba(225, 240, 255, ${(0.15 * intensity).toFixed(3)})`);
		haze.addColorStop(0.42, `rgba(215, 232, 255, ${(0.06 * intensity).toFixed(3)})`);
		haze.addColorStop(1, "rgba(215, 232, 255, 0)");
	}
	ctx.fillStyle = haze;
	ctx.fillRect(0, 0, width, height);

	// Subtle secondary cool mist at the bottom-left corner.
	const leftHaze = ctx.createRadialGradient(0, height, 0, 0, height, reach * 0.45);
	leftHaze.addColorStop(
		0,
		light
			? `rgba(182, 214, 248, ${(0.16 * intensity).toFixed(3)})`
			: `rgba(225, 240, 255, ${(0.055 * intensity).toFixed(3)})`,
	);
	leftHaze.addColorStop(1, "rgba(225, 240, 255, 0)");
	ctx.fillStyle = leftHaze;
	ctx.fillRect(0, 0, width, height);

	const strokeColor = light ? "rgb(134, 178, 234)" : "rgb(235, 245, 255)";
	const crystalAlpha = (light ? 0.28 : 0.2) * intensity;

	ctx.save();
	ctx.lineCap = "round";

	// Dense feathery plumes along the top-right corner and right rim.
	const trPlumes = Math.max(4, Math.round(16 * intensity));
	for (let i = 0; i < trPlumes; i++) {
		const alongTop = i < Math.ceil(trPlumes * 0.56);
		const topCount = Math.max(1, Math.ceil(trPlumes * 0.56));
		const sideCount = Math.max(1, trPlumes - topCount);
		const offset = alongTop
			? (i / topCount) * (reach * 0.72)
			: ((i - topCount) / sideCount) * Math.min(height * 0.75, reach * 0.65);
		const sx = alongTop ? width - offset : width - 0.5;
		const sy = alongTop ? 0.5 : offset;
		const baseAngle = alongTop ? Math.PI * (0.58 + rand() * 0.34) : Math.PI * (0.76 + rand() * 0.34);
		const len = reach * (0.28 + rand() * 0.32) * (1 - offset / (reach * 1.15));
		drawCrystalBranch(ctx, sx, sy, baseAngle, Math.max(12, len), 4, rand, strokeColor, crystalAlpha, width, 0, reach);
	}

	// Whisper-light frost needles in the bottom-left corner.
	const blPlumes = Math.max(1, Math.round(4 * intensity));
	for (let i = 0; i < blPlumes; i++) {
		const len = reach * (0.14 + rand() * 0.1);
		drawCrystalBranch(
			ctx,
			2 + i * 7,
			height - 1,
			-Math.PI * (0.15 + rand() * 0.28),
			len,
			3,
			rand,
			strokeColor,
			crystalAlpha * 0.55,
			0,
			height,
			reach * 0.5,
		);
	}

	// Fine crystalline frost specks near the top-right perimeter.
	ctx.fillStyle = strokeColor;
	const speckCount = Math.round(42 * intensity);
	for (let i = 0; i < speckCount; i++) {
		const dist = rand() ** 1.6 * reach * 0.78;
		const theta = Math.PI * (0.52 + rand() * 0.46);
		const px = width + Math.cos(theta) * dist;
		const py = Math.sin(theta) * dist;
		if (px < 0 || px > width || py < 0 || py > height) continue;
		ctx.globalAlpha = (light ? 0.24 : 0.18) * intensity * (1 - dist / reach);
		ctx.beginPath();
		ctx.arc(px, py, 0.45 + rand() * 0.65, 0, Math.PI * 2);
		ctx.fill();
	}
	ctx.restore();
}

/**
 * Static dendritic frost texture clipped to the inner composer card's rounded
 * corners, scaling dynamically with the composer's current text length.
 */
export function ComposerFrostCorners({
	textLength = 0,
	season = "winter",
}: {
	textLength?: number;
	season?: SeasonId;
} = {}): ReactNode {
	const hostRef = useRef<HTMLDivElement | null>(null);
	const canvasRef = useRef<HTMLCanvasElement | null>(null);
	const { light } = useComposerVisualState();
	const intensity = frostIntensityForLength(textLength);

	useEffect(() => {
		const host = hostRef.current;
		const canvas = canvasRef.current;
		if (!host || !canvas) return;

		const ctx = acquireCanvas2D(canvas);
		if (!ctx) return;

		const render = (): void => {
			const rect = host.getBoundingClientRect();
			const w = Math.max(0, Math.round(rect.width));
			const h = Math.max(0, Math.round(rect.height));
			if (w === 0 || h === 0) return;
			const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, MAX_DPR));
			canvas.width = Math.round(w * dpr);
			canvas.height = Math.round(h * dpr);
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			paintFrostTexture(ctx, w, h, light, intensity, season);
		};

		render();
		const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(render) : null;
		ro?.observe(host);
		return () => ro?.disconnect();
	}, [light, intensity, season]);

	return (
		<div ref={hostRef} className="gui-composer-frost" aria-hidden="true">
			<canvas ref={canvasRef} className="gui-composer-frost-canvas" />
		</div>
	);
}
