import { motionDisabled } from "@musepi/client-core";
import type { SeasonId } from "@musepi/client-ui-primitives";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { readComposerCaretRatio } from "./composer/composer-smooth-caret";

const SNOW_CANVAS_HEIGHT = 108;
const SNOW_CAP_OVERLAP = 34;
const DEFAULT_SHELL_RADIUS = 16;
const MAX_DPR = 1.5;
const EDITING_CONTROL_KEYS = new Set(["Backspace", "Delete", "Enter"]);
const GRAVITY_PX_S2 = 165;
const FROST_CLEAR_TEXT_LEN = 16;
/** Settled once the painted value is this close to its target. */
const FROST_SETTLE_EPSILON = 0.004;
/** Grow/recede rate: smooth crystalline creep (~1/e of remaining distance per ~360ms). */
const FROST_EASE_PER_S = 2.8;
/** Seed of the corner dendrites; fixed so one card always grows one shape. */
const FROST_SEED = 20261205;

/**
 * Inverse text-length mapping: empty composer (`textLength = 0`) has full
 * corner frost (`1`), typing decreases it smoothly toward `0` (clear at 16
 * chars), and deleting text regrows it.
 */
export function frostIntensityForLength(textLength: number): number {
	if (!Number.isFinite(textLength) || textLength <= 0) return 1;
	const ratio = Math.min(1, textLength / FROST_CLEAR_TEXT_LEN);
	return Math.max(0, (1 - ratio) ** 1.35);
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

interface ShedFlake {
	x: number;
	y: number;
	vx: number;
	vy: number;
	r: number;
	alpha: number;
	life: number;
	maxLife: number;
	spin: number;
}

export interface SnowCapSimulation {
	width: number;
	radius: number;
	baseTopY: number;
	accum: Float32Array;
	capFill: Float32Array;
	/** Localized elastic rustle energy along the rim (used by summer grass without balding the lawn). */
	sway: Float32Array;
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
	// Wave frequencies are tuned at a 640px shell; scale them by width so a
	// wide tray keeps the same scallop count instead of stacking dozens of
	// drips along the cap's lower edge. Amplitudes stay gentle: the cap
	// should read as a settled snow ledge, not icicles.
	const freqScale = 640 / width;
	const wave = 2.6 + Math.sin(x * 0.043 * freqScale) * 0.7 + Math.sin(x * 0.117 * freqScale + 1.4) * 0.3;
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

/** Proportionally remap existing particles onto a new width instead of wiping them on resize. */
function resizeFlakes(prev: Snowflake[], prevWidth: number, nextWidth: number, height: number): Snowflake[] {
	if (prev.length === 0 || prevWidth <= 0) return createFlakes(nextWidth, height);
	const scale = nextWidth / prevWidth;
	const targetCount = Math.max(18, Math.min(48, Math.round(nextWidth / 16)));
	const next: Snowflake[] = [];
	const keep = Math.min(prev.length, targetCount);
	for (let i = 0; i < keep; i++) {
		const f = prev[i]!;
		next.push({ ...f, x: Math.max(0, Math.min(nextWidth, f.x * scale)) });
	}
	for (let i = keep; i < targetCount; i++) {
		next.push({
			x: Math.random() * nextWidth,
			y: Math.random() * Math.max(16, height - SNOW_CAP_OVERLAP),
			r: 0.8 + Math.random() * 1.35,
			vy: 14 + Math.random() * 20,
			swayAmp: 4 + Math.random() * 8,
			swayFreq: 0.7 + Math.random() * 1.1,
			phase: Math.random() * Math.PI * 2,
			alpha: 0.28 + Math.random() * 0.56,
		});
	}
	return next;
}

function resampleField(src: Float32Array, prevWidth: number, nextWidth: number, fallback: number): Float32Array {
	const len = Math.max(1, nextWidth + 1);
	const dst = new Float32Array(len);
	if (prevWidth <= 0 || src.length === 0) {
		dst.fill(fallback);
		return dst;
	}
	const maxSrc = src.length - 1;
	for (let i = 0; i < len; i++) {
		const pos = (i / Math.max(1, nextWidth)) * prevWidth;
		const lo = Math.max(0, Math.min(maxSrc, Math.floor(pos)));
		const hi = Math.max(0, Math.min(maxSrc, lo + 1));
		const frac = pos - lo;
		dst[i] = (src[lo] ?? fallback) * (1 - frac) + (src[hi] ?? fallback) * frac;
	}
	return dst;
}

/** Proportionally preserve snow accumulation, dislodged gaps, sway, and airborne flakes across width resizes. */
export function resizeSnowCapSimulation(
	prev: SnowCapSimulation,
	nextWidth: number,
	nextRadius: number,
	nextBaseTopY: number,
): SnowCapSimulation {
	if (prev.width <= 0 || nextWidth <= 0) {
		return createSnowCapSimulation(nextWidth, nextRadius, nextBaseTopY);
	}
	const scale = nextWidth / prev.width;
	return {
		width: nextWidth,
		radius: nextRadius,
		baseTopY: nextBaseTopY,
		accum: resampleField(prev.accum, prev.width, nextWidth, 0),
		capFill: resampleField(prev.capFill, prev.width, nextWidth, 1),
		sway: resampleField(prev.sway, prev.width, nextWidth, 0),
		shedFlakes: prev.shedFlakes.map(f => ({
			...f,
			x: Math.max(2, Math.min(nextWidth - 2, f.x * scale)),
		})),
		idleSeconds: prev.idleSeconds,
	};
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
		sway: new Float32Array(len),
		shedFlakes: [],
		idleSeconds: 0,
	};
}

/** Whether a keyboard event represents a text-editing keystroke that disturbs seasonal rim elements. */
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
 * Dislodge localized seasonal rim elements on typing or pointer sweep without
 * shaking the composer shell itself. ~70% of crumbs hop upward before falling.
 * When `preserveBed` is true (summer meadow), typing rustles grass blades and
 * startles fireflies upward without cutting bald patches into `capFill`.
 */
export function applySnowShakeImpulse(
	sim: SnowCapSimulation,
	intensity = 1,
	focusX?: number,
	options?: { preserveBed?: boolean },
): void {
	const { width, radius, baseTopY, accum, capFill, sway, shedFlakes } = sim;
	if (width <= 12) return;

	const preserveBed = options?.preserveBed ?? false;
	const clamped = Math.max(0.35, Math.min(1.8, intensity));
	sim.idleSeconds = 0;

	const minX = Math.max(6, radius * 0.55);
	const maxX = Math.max(minX + 4, width - minX);
	const span = maxX - minX;
	const clusters = focusX !== undefined ? 1 : 2 + Math.floor(Math.random() * 2);

	for (let c = 0; c < clusters; c++) {
		const center =
			focusX !== undefined
				? Math.max(minX, Math.min(maxX, focusX + (Math.random() - 0.5) * 24))
				: minX + Math.random() * span;
		const halfSpread = 12 + Math.random() * 18;
		const start = Math.max(1, Math.floor(center - halfSpread));
		const end = Math.min(width - 1, Math.ceil(center + halfSpread));
		const strength = (0.18 + Math.random() * 0.16) * clamped;

		let shedBudget = 0;
		for (let ix = start; ix <= end; ix++) {
			const dist = Math.abs(ix - center) / halfSpread;
			if (dist >= 1) continue;
			const falloff = (1 - dist * dist) ** 2;
			if (preserveBed) {
				const dir = ix < center ? -1 : 1;
				sway[ix] = Math.max(-1.6, Math.min(1.6, (sway[ix] ?? 0) + dir * strength * 2.8 * falloff));
				shedBudget += strength * 0.65 * falloff;
				continue;
			}
			const prevFill = capFill[ix] ?? 1;
			const prevAccum = accum[ix] ?? 0;

			const nextFill = Math.max(0, prevFill - strength * falloff);
			const nextAccum = Math.max(0, prevAccum - strength * 2.1 * falloff);
			capFill[ix] = nextFill;
			accum[ix] = nextAccum;
			shedBudget += prevFill - nextFill + (prevAccum - nextAccum) * 0.35;
		}

		const spawnCount = Math.min(preserveBed ? 4 : 6, Math.max(1, Math.round(shedBudget * 0.55)));
		for (let s = 0; s < spawnCount; s++) {
			if (shedFlakes.length >= 160) shedFlakes.shift();
			const sx = Math.max(4, Math.min(width - 4, center + (Math.random() - 0.5) * halfSpread * 1.3));
			const edgeY = shellTopEdgeY(sx, width, radius, baseTopY);
			const outward = sx < width * 0.3 ? -1 : sx > width * 0.7 ? 1 : Math.random() < 0.5 ? -1 : 1;
			const popsUp = preserveBed ? true : Math.random() < 0.7;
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
				spin: (Math.random() - 0.5) * 6,
			});
		}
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

/** Shared smooth organic bed contour for spring moss/sakura, summer grass, and autumn leaf drift. */
function drawSeasonalBedRun(
	ctx: CanvasRenderingContext2D,
	width: number,
	radius: number,
	baseTopY: number,
	capFill: Float32Array,
	t: number,
	opts: {
		insetX: number;
		minThick: number;
		maxThick: number;
		freqA: number;
		freqB: number;
		sway: number;
		fillTop: string;
		fillBottom: string;
		stroke: string;
	},
): void {
	const span = Math.max(0, width - opts.insetX * 2);
	if (span < 12) return;
	const step = 3;
	const cols = Math.max(2, Math.ceil(span / step) + 1);
	const topPts: Array<[number, number]> = [];
	const botPts: Array<[number, number]> = [];
	for (let i = 0; i < cols; i++) {
		const x = Math.min(width - opts.insetX, opts.insetX + i * step);
		const edgeY = shellTopEdgeY(x, width, radius, baseTopY);
		const idx = Math.min(capFill.length - 1, Math.max(0, Math.round(x)));
		const fill = capFill[idx] ?? 1;
		const edgeTaper = smoothstep(0, Math.max(10, radius * 0.9), Math.min(x - opts.insetX, width - opts.insetX - x));
		const wave =
			0.5 + 0.3 * Math.sin(x * opts.freqA + t * opts.sway) + 0.2 * Math.sin(x * opts.freqB - t * opts.sway * 0.65);
		const thick = (opts.minThick + (opts.maxThick - opts.minThick) * wave) * edgeTaper * fill;
		topPts.push([x, edgeY - thick]);
		botPts.push([x, edgeY + 1.1]);
	}
	if (topPts.length < 2) return;
	const grad = ctx.createLinearGradient(0, baseTopY - opts.maxThick, 0, baseTopY + 1.5);
	grad.addColorStop(0, opts.fillTop);
	grad.addColorStop(1, opts.fillBottom);
	ctx.save();
	ctx.beginPath();
	ctx.moveTo(topPts[0]![0], topPts[0]![1]);
	for (let i = 1; i < topPts.length; i++) ctx.lineTo(topPts[i]![0], topPts[i]![1]);
	for (let i = botPts.length - 1; i >= 0; i--) ctx.lineTo(botPts[i]![0], botPts[i]![1]);
	ctx.closePath();
	ctx.fillStyle = grad;
	ctx.fill();
	ctx.strokeStyle = opts.stroke;
	ctx.lineWidth = 0.85;
	ctx.beginPath();
	ctx.moveTo(topPts[0]![0], topPts[0]![1]);
	for (let i = 1; i < topPts.length; i++) ctx.lineTo(topPts[i]![0], topPts[i]![1]);
	ctx.stroke();
	ctx.restore();
}

function hash01(seed: number): number {
	const s = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
	return s - Math.floor(s);
}

/** Sakura petal silhouette centered at (0, 0) with tapered base and delicate outer tip notch. */
function drawSakuraPetal(ctx: CanvasRenderingContext2D, rx: number, ry: number): void {
	ctx.beginPath();
	ctx.moveTo(-rx, 0);
	ctx.bezierCurveTo(-rx * 0.45, -ry * 1.15, rx * 0.45, -ry * 1.15, rx, -ry * 0.34);
	ctx.lineTo(rx * 0.68, 0);
	ctx.lineTo(rx, ry * 0.34);
	ctx.bezierCurveTo(rx * 0.45, ry * 1.15, -rx * 0.45, ry * 1.15, -rx, 0);
	ctx.closePath();
	ctx.fill();
}

/** Pointed autumn leaf silhouette centered at (0, 0) with tapered stem base and acute tip. */
function drawAutumnLeaf(ctx: CanvasRenderingContext2D, rx: number, ry: number): void {
	ctx.beginPath();
	ctx.moveTo(-rx, 0);
	ctx.quadraticCurveTo(-rx * 0.12, -ry * 1.25, rx, 0);
	ctx.quadraticCurveTo(-rx * 0.12, ry * 1.25, -rx, 0);
	ctx.closePath();
	ctx.fill();
}

/** Seasonal rim decoration tailored to each season's natural physics. */
function drawSeasonalRimDecor(
	ctx: CanvasRenderingContext2D,
	season: Exclude<SeasonId, "winter">,
	width: number,
	radius: number,
	baseTopY: number,
	capFill: Float32Array,
	swayField: Float32Array,
	t: number,
	light: boolean,
): void {
	const inset = Math.max(10, radius * 0.72);
	const span = Math.max(0, width - inset * 2);
	if (span <= 16) return;

	ctx.save();
	if (season === "spring") {
		// Organic scattered sakura petal clusters resting along the top edge (no rigid lace ribbon).
		const petalColors = light
			? ["rgba(246, 162, 192, 0.92)", "rgba(255, 206, 224, 0.95)", "rgba(236, 134, 170, 0.86)"]
			: ["rgba(255, 198, 220, 0.88)", "rgba(255, 224, 236, 0.82)", "rgba(244, 164, 196, 0.78)"];
		const slots = Math.max(14, Math.floor(span / 22));
		for (let i = 0; i <= slots; i++) {
			// Create natural cluster rhythm: leave gentle breathing gaps instead of uniform stamping.
			if (hash01(i * 19 + 3) < 0.24) continue;
			const jitter = (hash01(i * 31 + 7) - 0.5) * 14;
			const x = Math.max(inset, Math.min(width - inset, inset + (i / slots) * span + jitter));
			const idx = Math.min(capFill.length - 1, Math.max(0, Math.round(x)));
			const fill = capFill[idx] ?? 1;
			if (fill < 0.18) continue;
			const y = shellTopEdgeY(x, width, radius, baseTopY);
			const countInCluster = hash01(i * 41 + 11) > 0.55 ? 2 : 1;
			for (let k = 0; k < countInCluster; k++) {
				const seed = i * 7 + k * 23;
				const px = x + (k === 0 ? 0 : (hash01(seed + 1) - 0.5) * 9);
				const py = y - (1.0 + hash01(seed + 2) * 2.2) * fill;
				const rot = (hash01(seed + 3) - 0.5) * 0.9 + Math.sin(t * 1.2 + seed) * 0.06;
				const rx = (3.4 + hash01(seed + 4) * 1.9) * (0.65 + 0.35 * fill);
				const ry = rx * (0.52 + hash01(seed + 5) * 0.14);
				ctx.save();
				ctx.translate(px, py);
				ctx.rotate(rot);
				ctx.fillStyle = petalColors[(i + k) % petalColors.length]!;
				drawSakuraPetal(ctx, rx, ry);
				ctx.restore();
			}
		}
	} else if (season === "summer") {
		// Lush continuous emerald meadow bank (rooted — stays intact while typing rustles blades & startles fireflies).
		drawSeasonalBedRun(ctx, width, radius, baseTopY, capFill, t, {
			insetX: inset * 0.75,
			minThick: 2.0,
			maxThick: 4.6,
			freqA: 0.055,
			freqB: 0.14,
			sway: 0.8,
			fillTop: light ? "rgba(118, 198, 134, 0.88)" : "rgba(88, 178, 118, 0.72)",
			fillBottom: light ? "rgba(74, 158, 98, 0.72)" : "rgba(42, 110, 68, 0.48)",
			stroke: light ? "rgba(64, 148, 88, 0.5)" : "rgba(148, 226, 168, 0.4)",
		});
		const count = Math.max(12, Math.floor(span / 24));
		for (let i = 0; i <= count; i++) {
			const jitter = (hash01(i * 17 + 5) - 0.5) * 8;
			const x = Math.max(inset, Math.min(width - inset, inset + (i / count) * span + jitter));
			const idx = Math.min(swayField.length - 1, Math.max(0, Math.round(x)));
			const rustle = swayField[idx] ?? 0;
			const y = shellTopEdgeY(x, width, radius, baseTopY);
			const bladeH = 5.6 + hash01(i * 29 + 3) * 3.2;
			const lean = Math.sin(t * 1.85 + i * 1.25) * 2.4 + rustle * 4.2;

			ctx.strokeStyle = light ? "rgba(56, 148, 88, 0.82)" : "rgba(122, 214, 150, 0.76)";
			ctx.lineWidth = 1.25;
			ctx.beginPath();
			ctx.moveTo(x, y + 0.5);
			ctx.quadraticCurveTo(x + lean * 0.45, y - bladeH * 0.55, x + lean, y - bladeH);
			ctx.stroke();

			if (i % 3 === 0) {
				const pulse = 0.38 + 0.62 * (0.5 + 0.5 * Math.sin(t * 2.6 + i * 1.7));
				const glow = light ? "217, 152, 24" : "253, 224, 118";
				ctx.save();
				ctx.shadowColor = `rgba(${glow}, ${(0.72 * pulse).toFixed(3)})`;
				ctx.shadowBlur = 5;
				ctx.fillStyle = `rgba(${glow}, ${(0.88 * pulse).toFixed(3)})`;
				ctx.beginPath();
				ctx.arc(x + lean, y - bladeH - 0.5, 1.45, 0, Math.PI * 2);
				ctx.fill();
				ctx.restore();
			}
		}
	} else {
		// Cozy continuous autumn leaf drift mirroring winter's snowbank thickness.
		drawSeasonalBedRun(ctx, width, radius, baseTopY, capFill, t, {
			insetX: inset * 0.75,
			minThick: 2.4,
			maxThick: 5.4,
			freqA: 0.04,
			freqB: 0.1,
			sway: 0.35,
			fillTop: light ? "rgba(242, 168, 92, 0.92)" : "rgba(226, 128, 66, 0.82)",
			fillBottom: light ? "rgba(196, 98, 48, 0.84)" : "rgba(138, 56, 32, 0.56)",
			stroke: light ? "rgba(182, 82, 42, 0.52)" : "rgba(248, 196, 110, 0.42)",
		});
		const count = Math.max(10, Math.floor(span / 28));
		for (let i = 0; i <= count; i++) {
			const jitter = (hash01(i * 23 + 9) - 0.5) * 10;
			const x = Math.max(inset, Math.min(width - inset, inset + (i / count) * span + jitter));
			const idx = Math.min(capFill.length - 1, Math.max(0, Math.round(x)));
			const fill = capFill[idx] ?? 1;
			if (fill < 0.22) continue;
			const y = shellTopEdgeY(x, width, radius, baseTopY);
			const rot = (hash01(i * 37 + 1) - 0.5) * 1.1 + Math.sin(t * 1.3 + i) * 0.08;
			const color =
				i % 3 === 0
					? light
						? "rgba(212, 92, 42, 0.94)"
						: "rgba(246, 138, 76, 0.92)"
					: i % 3 === 1
						? light
							? "rgba(224, 158, 42, 0.94)"
							: "rgba(250, 198, 88, 0.92)"
						: light
							? "rgba(182, 66, 44, 0.92)"
							: "rgba(234, 106, 78, 0.9)";
			ctx.save();
			ctx.translate(x, y - (2.0 + hash01(i * 13 + 4) * 1.5) * fill);
			ctx.rotate(rot);
			ctx.scale(fill, fill);
			ctx.fillStyle = color;
			drawAutumnLeaf(ctx, 4.8 + hash01(i * 11) * 1.4, 2.3 + hash01(i * 17) * 0.6);
			ctx.restore();
		}
	}
	ctx.restore();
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
		ctx.save();
		ctx.translate(drawX, f.y);
		ctx.rotate(t * 1.6 + f.phase);
		ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
		if (season === "spring") {
			drawSakuraPetal(ctx, f.r * 2.2, f.r * 1.25);
		} else {
			drawAutumnLeaf(ctx, f.r * 2.4, f.r * 1.2);
		}
		ctx.restore();
	}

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
		p.vy += (season === "summer" ? -28 : GRAVITY_PX_S2 * 0.72) * dt;
		p.vx *= Math.exp(-2.4 * dt);
		p.x += p.vx * dt;
		p.y += p.vy * dt;
		const progress = p.life / p.maxLife;
		const alpha = p.alpha * (1 - progress * progress);
		if (alpha <= 0.01) continue;
		ctx.save();
		ctx.translate(p.x, p.y);
		ctx.rotate(p.life * p.spin);
		ctx.fillStyle = `rgba(${shedRgb}, ${alpha.toFixed(3)})`;
		if (season === "summer") {
			ctx.beginPath();
			ctx.arc(0, 0, p.r * 1.15, 0, Math.PI * 2);
			ctx.fill();
		} else if (season === "spring") {
			drawSakuraPetal(ctx, p.r * 2.1, p.r * 1.2);
		} else {
			drawAutumnLeaf(ctx, p.r * 2.2, p.r * 1.1);
		}
		ctx.restore();
	}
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
 * Seasonal particles and rounded-edge rim decoration anchored to the top border
 * of `.gui-composer-shell`.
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
		let lastHoverAt = 0;

		const renderCurrentFrame = (t: number): void => {
			if (!ctx || width <= 0) return;
			const baseTopY = SNOW_CANVAS_HEIGHT - SNOW_CAP_OVERLAP;
			sim.baseTopY = baseTopY;
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			ctx.clearRect(0, 0, width, SNOW_CANVAS_HEIGHT);

			if (season !== "winter") {
				drawSeasonalParticleFrame(ctx, flakes, sim.shedFlakes, season, width, radius, baseTopY, t, 0, light);
				drawSeasonalRimDecor(ctx, season, width, radius, baseTopY, sim.capFill, sim.sway, t, light);
				return;
			}

			const particleRgb = light ? "125, 170, 232" : "255, 255, 255";
			for (let i = 0; i < flakes.length; i++) {
				const f = flakes[i];
				const drawX = f.x + Math.sin(t * f.swayFreq + f.phase) * f.swayAmp;
				const edgeY = shellTopEdgeY(drawX, width, radius, baseTopY);
				if (f.y >= edgeY - 1 || drawX < -8 || drawX > width + 8) continue;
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

			const shedRgb = light ? "148, 188, 242" : "245, 250, 255";
			for (let i = 0; i < sim.shedFlakes.length; i++) {
				const p = sim.shedFlakes[i];
				const progress = p.life / p.maxLife;
				const fade = (1 - progress * progress) * (1 - smoothstep(SNOW_CANVAS_HEIGHT - 14, SNOW_CANVAS_HEIGHT, p.y));
				const alpha = p.alpha * fade;
				if (alpha <= 0.01) continue;
				ctx.fillStyle = `rgba(${shedRgb}, ${alpha.toFixed(3)})`;
				ctx.beginPath();
				ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
				ctx.fill();
			}

			drawSnowCap(ctx, width, radius, baseTopY, sim.accum, sim.capFill, light);
		};

		const renderStatic = (): void => {
			if (!ctx || width <= 0) return;
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			ctx.clearRect(0, 0, width, SNOW_CANVAS_HEIGHT);
			const baseTopY = SNOW_CANVAS_HEIGHT - SNOW_CAP_OVERLAP;
			if (season === "winter") {
				drawSnowCap(ctx, width, radius, baseTopY, sim.accum, sim.capFill, light);
			} else {
				drawSeasonalRimDecor(ctx, season, width, radius, baseTopY, sim.capFill, sim.sway, 0, light);
			}
		};

		const syncSize = (): boolean => {
			const rect = shell.getBoundingClientRect();
			const nextWidth = Math.max(0, Math.round(rect.width));
			if (nextWidth === 0) {
				// Hidden inside a `display: none` keeper: sleep at 0fps instead of
				// burning CPU painting an offscreen canvas every frame.
				width = 0;
				if (rafId) {
					cancelAnimationFrame(rafId);
					rafId = 0;
				}
				return false;
			}
			const parsedRadius = Number.parseFloat(getComputedStyle(shell).borderTopLeftRadius);
			radius = Number.isFinite(parsedRadius) && parsedRadius > 0 ? parsedRadius : DEFAULT_SHELL_RADIUS;
			dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, MAX_DPR));

			if (nextWidth !== width) {
				const prevWidth = width;
				width = nextWidth;
				canvas.width = Math.round(width * dpr);
				canvas.height = Math.round(SNOW_CANVAS_HEIGHT * dpr);
				flakes = resizeFlakes(flakes, prevWidth, width, SNOW_CANVAS_HEIGHT);
				sim = resizeSnowCapSimulation(sim, width, radius, SNOW_CANVAS_HEIGHT - SNOW_CAP_OVERLAP);
				// Setting `canvas.width` synchronously clears the bitmap to transparent.
				// Repaint the current state immediately in the same frame so resizing
				// never flashes blank before the next rAF tick.
				if (reducedMotion) {
					renderStatic();
				} else {
					renderCurrentFrame(lastTime > 0 ? lastTime / 1000 : 0);
				}
			} else {
				sim.radius = radius;
			}
			return true;
		};

		const triggerShake = (intensity = 1, focusX?: number): void => {
			if (reducedMotion || width <= 0) return;
			const now = typeof performance !== "undefined" ? performance.now() : Date.now();
			if (now - lastShakeAt < 22) return;
			lastShakeAt = now;
			applySnowShakeImpulse(sim, intensity, focusX, { preserveBed: season === "summer" });
			if (!rafId && !document.hidden) {
				rafId = requestAnimationFrame(stepFrame);
			}
		};

		const caretFocusX = (): number | undefined => {
			const ratio = readComposerCaretRatio(shell);
			return ratio !== undefined && width > 0 ? ratio * width : undefined;
		};
		const onShellInput = (): void => triggerShake(1, caretFocusX());
		const onShellKeyDown = (event: KeyboardEvent): void => {
			if (!isSnowShakeKey(event)) return;
			triggerShake(event.key === "Enter" ? 1.2 : 0.92, caretFocusX());
		};
		const onShellPointerMove = (event: PointerEvent): void => {
			const now = typeof performance !== "undefined" ? performance.now() : Date.now();
			if (now - lastHoverAt < 140) return;
			const rect = shell.getBoundingClientRect();
			if (event.clientY - rect.top > 28) return;
			lastHoverAt = now;
			triggerShake(0.45, event.clientX - rect.left);
		};

		const stepFrame = (now: number): void => {
			rafId = 0;
			if (!ctx || width <= 0 || document.hidden) return;

			const dt = lastTime === 0 ? 1 / 60 : Math.min(0.05, (now - lastTime) / 1000);
			lastTime = now;
			const t = now / 1000;
			const baseTopY = SNOW_CANVAS_HEIGHT - SNOW_CAP_OVERLAP;
			sim.baseTopY = baseTopY;
			sim.idleSeconds += dt;

			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			ctx.clearRect(0, 0, width, SNOW_CANVAS_HEIGHT);

			const { accum, capFill, sway, shedFlakes } = sim;
			const regrow = sim.idleSeconds > 1.2 ? 1 - Math.exp(-0.18 * dt) : 0;
			const swayDecay = Math.exp(-3.6 * dt);
			for (let i = 1; i < accum.length - 1; i++) {
				accum[i] = (accum[i - 1] * 0.15 + accum[i] * 0.7 + accum[i + 1] * 0.15) * 0.996;
				if (sway[i] !== 0) sway[i] *= swayDecay;
				if (regrow > 0 && capFill[i] < 1) {
					const neighborAvg = (capFill[i - 1] + capFill[i] + capFill[i + 1]) / 3;
					capFill[i] = Math.min(1, neighborAvg + (1 - neighborAvg) * regrow);
				}
			}

			if (season !== "winter") {
				drawSeasonalParticleFrame(ctx, flakes, shedFlakes, season, width, radius, baseTopY, t, dt, light);
				drawSeasonalRimDecor(ctx, season, width, radius, baseTopY, capFill, sway, t, light);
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

			drawSnowCap(ctx, width, radius, baseTopY, accum, capFill, light);
			rafId = requestAnimationFrame(stepFrame);
		};

		const visible = syncSize();
		if (visible) {
			if (reducedMotion) {
				renderStatic();
			} else {
				rafId = requestAnimationFrame(stepFrame);
			}
		}

		shell.addEventListener("input", onShellInput, true);
		shell.addEventListener("keydown", onShellKeyDown, true);
		shell.addEventListener("pointermove", onShellPointerMove, { passive: true });

		let resizeRafId = 0;
		let resizeTrailing = false;
		const handleResize = (): void => {
			const isVisible = syncSize();
			if (!isVisible) return;
			if (!reducedMotion && !document.hidden && !rafId) {
				lastTime = 0;
				rafId = requestAnimationFrame(stepFrame);
			}
		};
		const ro =
			typeof ResizeObserver !== "undefined"
				? new ResizeObserver(() => {
						if (reducedMotion) {
							handleResize();
							return;
						}
						if (resizeRafId) {
							resizeTrailing = true;
							return;
						}
						handleResize();
						resizeRafId = requestAnimationFrame(() => {
							resizeRafId = 0;
							if (resizeTrailing) {
								resizeTrailing = false;
								handleResize();
							}
						});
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
			if (!reducedMotion && width > 0 && !rafId) {
				rafId = requestAnimationFrame(stepFrame);
			}
		};
		document.addEventListener("visibilitychange", onVisibility);

		return () => {
			if (rafId) cancelAnimationFrame(rafId);
			if (resizeRafId) cancelAnimationFrame(resizeRafId);
			shell.removeEventListener("input", onShellInput, true);
			shell.removeEventListener("keydown", onShellKeyDown, true);
			shell.removeEventListener("pointermove", onShellPointerMove);
			ro?.disconnect();
			document.removeEventListener("visibilitychange", onVisibility);
		};
	}, [light, reducedMotion, season]);

	return <canvas ref={canvasRef} className="gui-composer-snow-canvas" aria-hidden="true" />;
}

function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

type FrostCorner = "tr" | "bl";

interface FrostStroke {
	/** Which corner this stroke is anchored to (coordinates are relative to that corner). */
	corner: FrostCorner;
	x1: number;
	y1: number;
	mx: number;
	my: number;
	x2: number;
	y2: number;
	width: number;
	/** Ink strength as fraction of the corner's full ink, before the annulus fade. */
	alpha: number;
	/** Normalized radial distance from the corner [0..1] where this stroke starts/ends. */
	startFrac: number;
	endFrac: number;
}

interface CornerMotif {
	corner: FrostCorner;
	kind: "petal" | "bokeh" | "leaf";
	x: number;
	y: number;
	rx: number;
	ry: number;
	rot: number;
	alpha: number;
	tone: 0 | 1;
	distFrac: number;
}

interface FrostGlyph {
	/** Canonical radius the glyph reaches at full growth (size-independent). */
	reach: number;
	/** Dendritic crystal branches — winter only. */
	strokes: FrostStroke[];
	/** Fine crystalline specks — winter only. */
	specks: { x: number; y: number; r: number; alpha: number; distFrac: number }[];
	/** Sparse ambient corner silhouettes / bokeh — spring, summer, and autumn. */
	motifs: CornerMotif[];
	/** Stable identity of the SHAPE — same geometry, same fingerprint. */
	fingerprint: string;
}

/** Identity of a glyph's geometry: it changes iff the corner art was re-rolled. */
function glyphFingerprint(
	season: SeasonId,
	strokes: FrostStroke[],
	specks: FrostGlyph["specks"],
	motifs: CornerMotif[],
): string {
	let hash = strokes.length * 2654435761 + specks.length * 40503 + motifs.length * 1315423911;
	for (const s of strokes) {
		hash = (hash * 31 + Math.round((s.x1 + s.y1 * 3 + s.x2 * 7 + s.y2 * 11) * 8)) | 0;
	}
	for (const m of motifs) {
		hash = (hash * 31 + Math.round((m.x + m.y * 3 + m.rx * 7 + m.rot * 13) * 8)) | 0;
	}
	return `${season}.${strokes.length || motifs.length}.${(hash >>> 0).toString(36)}`;
}

/** Fixed canonical radius for corner art so resizing the window never mutates or re-rolls geometry. */
const FROST_CANONICAL_REACH = 152;
const FROST_CANONICAL_RIGHT_SPAN = 90;
const frostGlyphCache = new Map<SeasonId, FrostGlyph>();

function getFrostGlyph(season: SeasonId): FrostGlyph {
	const cached = frostGlyphCache.get(season);
	if (cached) return cached;
	const built = buildFrostGlyph(season, mulberry32(FROST_SEED));
	frostGlyphCache.set(season, built);
	return built;
}

/**
 * Build corner art ONCE per season in corner-relative space:
 * - winter: dendritic ice crystals + crystalline specks (glass frost);
 * - spring: sparse soft-focus sakura petals tucked in the corners;
 * - summer: warm sunlight bokeh orbs (zero frost cracks);
 * - autumn: sparse semi-transparent pointed leaf silhouettes.
 */
function buildFrostGlyph(season: SeasonId, rand: () => number): FrostGlyph {
	const strokes: FrostStroke[] = [];
	const specks: FrostGlyph["specks"] = [];
	const motifs: CornerMotif[] = [];
	const reach = FROST_CANONICAL_REACH;

	if (season === "winter") {
		const branch = (
			x: number,
			y: number,
			angle: number,
			length: number,
			depth: number,
			corner: FrostCorner,
			alphaAtBirth: number,
		): void => {
			if (depth <= 0 || length < 2.2) return;

			const bend = (rand() - 0.5) * 0.22;
			const mx = x + Math.cos(angle + bend * 0.5) * (length * 0.5);
			const my = y + Math.sin(angle + bend * 0.5) * (length * 0.5);
			const ex = x + Math.cos(angle + bend) * length;
			const ey = y + Math.sin(angle + bend) * length;

			const dist1 = Math.hypot(x, y);
			const dist2 = Math.hypot(ex, ey);
			const falloff = 1 - smoothstep(reach * 0.18, reach, dist2);
			const alpha = alphaAtBirth * (0.35 + depth * 0.16) * falloff;
			const startFrac = Math.max(0, Math.min(1, Math.min(dist1, dist2) / reach));
			const endFrac = Math.max(startFrac + 0.02, Math.min(1.05, Math.max(dist1, dist2) / reach));
			if (alpha > 0.008)
				strokes.push({
					corner,
					x1: x,
					y1: y,
					mx,
					my,
					x2: ex,
					y2: ey,
					width: Math.max(0.32, depth * 0.22),
					alpha,
					startFrac,
					endFrac,
				});

			const subCount = depth >= 3 ? 4 : 3;
			for (let i = 0; i < subCount; i++) {
				const frac = 0.2 + (i / subCount) * 0.62 + rand() * 0.08;
				const bx = x + (ex - x) * frac;
				const by = y + (ey - y) * frac;
				const side = i % 2 === 0 ? 1 : -1;
				const spread = 0.48 + rand() * 0.34;
				branch(
					bx,
					by,
					angle + side * spread,
					length * (0.34 + rand() * 0.2),
					depth - 1,
					corner,
					alphaAtBirth * 0.82,
				);
			}
		};

		// Dense plumes along the top-right corner and right rim (relative to (width, 0)).
		for (let i = 0; i < 16; i++) {
			const alongTop = i < 9;
			const offset = alongTop ? (i / 9) * (reach * 0.72) : ((i - 9) / 7) * FROST_CANONICAL_RIGHT_SPAN;
			const sx = alongTop ? -offset : -0.5;
			const sy = alongTop ? 0.5 : offset;
			const baseAngle = alongTop ? Math.PI * (0.58 + rand() * 0.34) : Math.PI * (0.76 + rand() * 0.34);
			const len = reach * (0.28 + rand() * 0.32) * (1 - offset / (reach * 1.15));
			branch(sx, sy, baseAngle, Math.max(6, len), 4, "tr", 1);
		}

		// Whisper-light needles in the bottom-left corner (relative to (0, height)).
		for (let i = 0; i < 4; i++) {
			const len = reach * (0.14 + rand() * 0.1);
			branch(2 + i * 7, -1, -Math.PI * (0.15 + rand() * 0.28), len, 3, "bl", 0.55);
		}

		// Fine crystalline specks near the top-right perimeter (relative to (width, 0)).
		for (let i = 0; i < 38; i++) {
			const dist = rand() ** 1.5 * reach * 0.82;
			const theta = Math.PI * (0.52 + rand() * 0.46);
			specks.push({
				x: Math.cos(theta) * dist,
				y: Math.sin(theta) * dist,
				r: 0.55 + rand() * 0.85,
				alpha: 1 - dist / reach,
				distFrac: Math.max(0, Math.min(1, dist / reach)),
			});
		}
	} else if (season === "spring") {
		// Restrained translucent sakura petal silhouettes in the top-right & bottom-left corners.
		const trPetals: Array<[number, number, number, number, number, number, 0 | 1]> = [
			[-22, 14, 9.5, 5.4, 2.55, 0.32, 0],
			[-44, 24, 7.2, 4.1, 2.05, 0.24, 1],
			[-16, 36, 6.4, 3.7, 2.95, 0.22, 1],
			[-64, 12, 5.6, 3.2, 1.75, 0.18, 0],
		];
		for (const [x, y, rx, ry, rot, alpha, tone] of trPetals) {
			motifs.push({
				corner: "tr",
				kind: "petal",
				x,
				y,
				rx,
				ry,
				rot,
				alpha,
				tone,
				distFrac: Math.hypot(x, y) / reach,
			});
		}
		motifs.push({
			corner: "bl",
			kind: "petal",
			x: 18,
			y: -14,
			rx: 6.2,
			ry: 3.6,
			rot: -0.55,
			alpha: 0.18,
			tone: 1,
			distFrac: 0.2,
		});
	} else if (season === "summer") {
		// Soft-focus warm sunlight bokeh circles (no branches/cracks).
		const trBokeh: Array<[number, number, number, number, 0 | 1]> = [
			[-20, 18, 16, 0.16, 0],
			[-46, 12, 11, 0.13, 0],
			[-30, 40, 12, 0.11, 1],
			[-68, 26, 8, 0.1, 0],
			[-14, 52, 7, 0.09, 1],
		];
		for (const [x, y, r, alpha, tone] of trBokeh) {
			motifs.push({
				corner: "tr",
				kind: "bokeh",
				x,
				y,
				rx: r,
				ry: r,
				rot: 0,
				alpha,
				tone,
				distFrac: Math.hypot(x, y) / reach,
			});
		}
		motifs.push({
			corner: "bl",
			kind: "bokeh",
			x: 18,
			y: -14,
			rx: 11,
			ry: 11,
			rot: 0,
			alpha: 0.11,
			tone: 1,
			distFrac: 0.18,
		});
	} else {
		// Sparse semi-transparent autumn leaf silhouettes tucked into the corners.
		const trLeaves: Array<[number, number, number, number, number, number, 0 | 1]> = [
			[-24, 16, 11.5, 5.4, 2.45, 0.28, 0],
			[-50, 26, 8.8, 4.2, 1.9, 0.21, 1],
			[-18, 40, 7.6, 3.6, 2.85, 0.2, 0],
		];
		for (const [x, y, rx, ry, rot, alpha, tone] of trLeaves) {
			motifs.push({
				corner: "tr",
				kind: "leaf",
				x,
				y,
				rx,
				ry,
				rot,
				alpha,
				tone,
				distFrac: Math.hypot(x, y) / reach,
			});
		}
		motifs.push({
			corner: "bl",
			kind: "leaf",
			x: 20,
			y: -13,
			rx: 7.4,
			ry: 3.5,
			rot: -0.42,
			alpha: 0.17,
			tone: 1,
			distFrac: 0.2,
		});
	}

	return {
		reach,
		strokes,
		specks,
		motifs,
		fingerprint: glyphFingerprint(season, strokes, specks, motifs),
	};
}

function paintCornerGrowthTexture(
	ctx: CanvasRenderingContext2D,
	width: number,
	height: number,
	light: boolean,
	progress: number,
	season: SeasonId,
	glyph: FrostGlyph,
): void {
	ctx.clearRect(0, 0, width, height);
	if (progress <= 0.01) return;

	const reach = glyph.reach * (0.22 + 0.78 * progress);

	const haze = ctx.createRadialGradient(width, 0, 0, width, 0, reach * 0.95);
	const leftHaze = ctx.createRadialGradient(0, height, 0, 0, height, reach * 0.5);

	if (season === "winter") {
		haze.addColorStop(
			0,
			light
				? `rgba(182, 214, 248, ${(0.38 * progress).toFixed(3)})`
				: `rgba(225, 240, 255, ${(0.15 * progress).toFixed(3)})`,
		);
		haze.addColorStop(
			0.45,
			light
				? `rgba(196, 222, 248, ${(0.16 * progress).toFixed(3)})`
				: `rgba(215, 232, 255, ${(0.06 * progress).toFixed(3)})`,
		);
		haze.addColorStop(1, "rgba(215, 232, 255, 0)");
		leftHaze.addColorStop(
			0,
			light
				? `rgba(182, 214, 248, ${(0.16 * progress).toFixed(3)})`
				: `rgba(225, 240, 255, ${(0.055 * progress).toFixed(3)})`,
		);
		leftHaze.addColorStop(1, "rgba(225, 240, 255, 0)");
	} else if (season === "spring") {
		haze.addColorStop(
			0,
			light
				? `rgba(248, 178, 202, ${(0.28 * progress).toFixed(3)})`
				: `rgba(255, 192, 216, ${(0.12 * progress).toFixed(3)})`,
		);
		haze.addColorStop(1, "rgba(255, 192, 216, 0)");
		leftHaze.addColorStop(
			0,
			light
				? `rgba(248, 178, 202, ${(0.13 * progress).toFixed(3)})`
				: `rgba(255, 192, 216, ${(0.05 * progress).toFixed(3)})`,
		);
		leftHaze.addColorStop(1, "rgba(255, 192, 216, 0)");
	} else if (season === "summer") {
		haze.addColorStop(
			0,
			light
				? `rgba(245, 198, 78, ${(0.24 * progress).toFixed(3)})`
				: `rgba(253, 224, 118, ${(0.11 * progress).toFixed(3)})`,
		);
		haze.addColorStop(1, "rgba(253, 224, 118, 0)");
		leftHaze.addColorStop(
			0,
			light
				? `rgba(126, 204, 152, ${(0.14 * progress).toFixed(3)})`
				: `rgba(126, 204, 152, ${(0.05 * progress).toFixed(3)})`,
		);
		leftHaze.addColorStop(1, "rgba(126, 204, 152, 0)");
	} else {
		haze.addColorStop(
			0,
			light
				? `rgba(235, 162, 86, ${(0.26 * progress).toFixed(3)})`
				: `rgba(245, 176, 98, ${(0.11 * progress).toFixed(3)})`,
		);
		haze.addColorStop(1, "rgba(245, 176, 98, 0)");
		leftHaze.addColorStop(
			0,
			light
				? `rgba(222, 134, 68, ${(0.13 * progress).toFixed(3)})`
				: `rgba(235, 152, 82, ${(0.05 * progress).toFixed(3)})`,
		);
		leftHaze.addColorStop(1, "rgba(235, 152, 82, 0)");
	}

	ctx.fillStyle = haze;
	ctx.fillRect(0, 0, width, height);
	ctx.fillStyle = leftHaze;
	ctx.fillRect(0, 0, width, height);

	ctx.save();
	if (season === "winter") {
		const strokeColor = light ? "rgb(134, 178, 234)" : "rgb(235, 245, 255)";
		const crystalAlpha = (light ? 0.28 : 0.2) * progress;
		ctx.lineCap = "round";
		// Progressive crystal growth: the recorded dendrite geometry stays anchored
		// to the corner while `progress` sweeps radially outward tip-by-tip.
		ctx.strokeStyle = strokeColor;
		for (const stroke of glyph.strokes) {
			if (progress <= stroke.startFrac) continue;
			const segT = Math.min(1, (progress - stroke.startFrac) / Math.max(0.06, stroke.endFrac - stroke.startFrac));
			if (segT <= 0.01) continue;
			const ox = stroke.corner === "tr" ? width : 0;
			const oy = stroke.corner === "tr" ? 0 : height;
			const x1 = ox + stroke.x1;
			const y1 = oy + stroke.y1;
			const mx = ox + stroke.mx;
			const my = oy + stroke.my;
			const x2 = ox + stroke.x2;
			const y2 = oy + stroke.y2;
			ctx.globalAlpha = crystalAlpha * stroke.alpha * 3.5 * Math.min(1, segT * 1.4);
			ctx.lineWidth = stroke.width;
			ctx.beginPath();
			ctx.moveTo(x1, y1);
			if (segT >= 0.995) {
				ctx.quadraticCurveTo(mx, my, x2, y2);
			} else {
				const qx = x1 + (mx - x1) * segT;
				const qy = y1 + (my - y1) * segT;
				const rx = mx + (x2 - mx) * segT;
				const ry = my + (y2 - my) * segT;
				const px = qx + (rx - qx) * segT;
				const py = qy + (ry - qy) * segT;
				ctx.quadraticCurveTo(qx, qy, px, py);
			}
			ctx.stroke();
		}

		ctx.fillStyle = strokeColor;
		for (const speck of glyph.specks) {
			if (progress <= speck.distFrac) continue;
			const px = width + speck.x;
			const py = speck.y;
			if (px < 0 || px > width || py < 0 || py > height) continue;
			const fadeIn = Math.min(1, (progress - speck.distFrac) / 0.14);
			ctx.globalAlpha = (light ? 0.26 : 0.2) * progress * speck.alpha * fadeIn;
			ctx.beginPath();
			ctx.arc(px, py, speck.r, 0, Math.PI * 2);
			ctx.fill();
		}
	} else {
		// Non-winter seasons render sparse, clean ambient silhouettes / bokeh (no frost cracks).
		for (const m of glyph.motifs) {
			if (progress <= m.distFrac * 0.5) continue;
			const ox = m.corner === "tr" ? width : 0;
			const oy = m.corner === "tr" ? 0 : height;
			const px = ox + m.x;
			const py = oy + m.y;
			if (px < -16 || px > width + 16 || py < -16 || py > height + 16) continue;
			const fadeIn = Math.min(1, (progress - m.distFrac * 0.5) / 0.25);
			const alpha = m.alpha * progress * fadeIn * (light ? 1.15 : 0.9);
			if (alpha <= 0.01) continue;

			if (m.kind === "bokeh") {
				const rgb =
					m.tone === 0 ? (light ? "238, 184, 52" : "253, 224, 118") : light ? "92, 182, 126" : "134, 218, 162";
				const orb = ctx.createRadialGradient(px, py, 0, px, py, m.rx);
				orb.addColorStop(0, `rgba(${rgb}, ${(alpha * 1.1).toFixed(3)})`);
				orb.addColorStop(0.65, `rgba(${rgb}, ${(alpha * 0.42).toFixed(3)})`);
				orb.addColorStop(1, `rgba(${rgb}, 0)`);
				ctx.fillStyle = orb;
				ctx.beginPath();
				ctx.arc(px, py, m.rx, 0, Math.PI * 2);
				ctx.fill();
				continue;
			}

			ctx.save();
			ctx.translate(px, py);
			ctx.rotate(m.rot);
			ctx.globalAlpha = alpha;
			if (m.kind === "petal") {
				ctx.fillStyle =
					m.tone === 0
						? light
							? "rgb(236, 138, 174)"
							: "rgb(255, 198, 220)"
						: light
							? "rgb(248, 176, 202)"
							: "rgb(255, 222, 234)";
				drawSakuraPetal(ctx, m.rx, m.ry);
			} else {
				ctx.fillStyle =
					m.tone === 0
						? light
							? "rgb(210, 108, 48)"
							: "rgb(245, 158, 86)"
						: light
							? "rgb(228, 158, 52)"
							: "rgb(250, 198, 96)";
				drawAutumnLeaf(ctx, m.rx, m.ry);
			}
			ctx.restore();
		}
	}
	ctx.restore();
}

/**
 * Corner growth texture clipped to the inner composer card's rounded corners.
 * Grows out when empty and recedes smoothly as text is typed.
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
	const { light, reducedMotion } = useComposerVisualState();
	const targetIntensity = frostIntensityForLength(textLength);
	// ONE animation owns the whole grow/recede curve: `current` is the value on
	// screen and `target` follows the text. Both live in refs so a keystroke only
	// writes a number — it must never tear the loop down, because restarting it
	// would begin a second curve from a stale value beside the smooth one.
	const currentRef = useRef<number>(reducedMotion ? targetIntensity : 0);
	const targetRef = useRef<number>(targetIntensity);
	const wakeRef = useRef<() => void>(() => {});

	useEffect(() => {
		targetRef.current = targetIntensity;
		const host = hostRef.current;
		if (host) {
			// Probe contract: the value the curve is heading for.
			const rounded = targetIntensity.toFixed(2);
			if (host.dataset.frostTarget !== rounded) host.dataset.frostTarget = rounded;
		}
		wakeRef.current();
	}, [targetIntensity]);

	useEffect(() => {
		const host = hostRef.current;
		const canvas = canvasRef.current;
		if (!host || !canvas) return;

		const ctx = acquireCanvas2D(canvas);
		if (!ctx) return;

		let rafId = 0;
		let lastTime = 0;
		let size = { w: 0, h: 0, dpr: 1 };
		// Dendrites are generated ONCE per season in corner-relative coordinates
		// so resizing the window or composer never mutates or re-rolls the frost.
		const glyph = getFrostGlyph(season);

		const measure = (): boolean => {
			const rect = host.getBoundingClientRect();
			const w = Math.max(0, Math.round(rect.width));
			const h = Math.max(0, Math.round(rect.height));
			if (w === 0 || h === 0) return false;
			const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, MAX_DPR));
			if (w !== size.w || h !== size.h || dpr !== size.dpr) {
				size = { w, h, dpr };
				canvas.width = Math.round(w * dpr);
				canvas.height = Math.round(h * dpr);
				// Probe contract: assigning `width`/`height` REALLOCATES the bitmap and
				// clears it. Doing that per frame is what flickered — the value curve was
				// smooth while the surface blinked empty between clear and draw.
				host.dataset.frostReallocs = String(Number(host.dataset.frostReallocs ?? "0") + 1);
			}
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			return true;
		};

		const paint = (value: number): void => {
			if (!measure()) return;
			paintCornerGrowthTexture(ctx, size.w, size.h, light, value, season, glyph);
			// Probe contract: the value actually on screen, and the identity of the
			// shape drawing it. Only rewritten when it moves, so the loop does not
			// churn the DOM.
			const rounded = value.toFixed(2);
			if (host.dataset.frostProgress !== rounded) host.dataset.frostProgress = rounded;
			if (host.dataset.frostGlyph !== glyph.fingerprint) host.dataset.frostGlyph = glyph.fingerprint;
		};

		const step = (now: number): void => {
			rafId = 0;
			const dt = lastTime === 0 ? 1 / 60 : Math.min(0.05, (now - lastTime) / 1000);
			lastTime = now;
			const target = targetRef.current;
			const diff = target - currentRef.current;
			if (Math.abs(diff) <= FROST_SETTLE_EPSILON) {
				currentRef.current = target;
				paint(target);
				return;
			}
			currentRef.current += diff * (1 - Math.exp(-FROST_EASE_PER_S * dt));
			paint(currentRef.current);
			rafId = requestAnimationFrame(step);
		};

		const wake = (): void => {
			if (reducedMotion || rafId) return;
			if (Math.abs(targetRef.current - currentRef.current) <= FROST_SETTLE_EPSILON) return;
			lastTime = 0;
			rafId = requestAnimationFrame(step);
		};
		wakeRef.current = wake;

		if (reducedMotion) {
			currentRef.current = targetRef.current;
			paint(currentRef.current);
		} else {
			paint(currentRef.current);
			wake();
		}

		let resizeRafId = 0;
		let resizeTrailing = false;
		const ro =
			typeof ResizeObserver !== "undefined"
				? new ResizeObserver(() => {
						if (reducedMotion) {
							paint(currentRef.current);
							return;
						}
						if (resizeRafId) {
							resizeTrailing = true;
							return;
						}
						paint(currentRef.current);
						resizeRafId = requestAnimationFrame(() => {
							resizeRafId = 0;
							if (resizeTrailing) {
								resizeTrailing = false;
								paint(currentRef.current);
							}
						});
					})
				: null;
		ro?.observe(host);

		return () => {
			wakeRef.current = () => {};
			if (rafId) cancelAnimationFrame(rafId);
			if (resizeRafId) cancelAnimationFrame(resizeRafId);
			ro?.disconnect();
		};
	}, [light, reducedMotion, season]);

	return (
		<div ref={hostRef} className="gui-composer-frost" aria-hidden="true">
			<canvas ref={canvasRef} className="gui-composer-frost-canvas" />
		</div>
	);
}
