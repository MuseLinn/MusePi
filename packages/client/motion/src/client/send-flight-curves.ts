/**
 * Shared send-flight spring curves and landing-time resolver.
 *
 * Pure math and declarative data (zero DOM), consumed by desktop, mobile,
 * HarmonyOS, settings previews, and Cordis motion extensions.
 *
 * Each built-in preset couples three damped harmonic channels (position,
 * scale, height) plus an optional position-bound parabolic arc so the
 * landing effect fires at actual visual touchdown instead of mid-air.
 */

import { compileSpring } from "./spring-motion";

export type BuiltinSendFlightCurveId = "fluid" | "crisp" | "arc" | "slingshot" | "pillow";

export interface FlightChannelSpec {
	/** Natural response period in seconds (`ω = 2π / response`). */
	response: number;
	/** Damping ratio ζ (`1` = critical, `< 1` = subtle overshoot). */
	dampingFraction: number;
	/** Normalized initial velocity (`units/sec`). */
	initialVelocity?: number;
	/** Channel launch delay in ms. */
	delayMs?: number;
	/** Soft overshoot clamp in pixels (0 disables overshoot clamping). */
	maxOvershootPx?: number;
}

export interface SendFlightCurveSpec {
	/** Stable preset ID (e.g. `fluid`, `crisp`, or plugin id). */
	id: string;
	/** Display name for contributed curves (built-ins are locale-owned). */
	displayName: string;
	/** Primary travel spring driving translation into the transcript slot. */
	position: FlightChannelSpec;
	/** Scale spring keeping the bubble crisp and organic without distortion. */
	scale: FlightChannelSpec;
	/** Row-displacement spring gliding prior messages upward in lockstep. */
	height: FlightChannelSpec;
	/** Optional velocity-coupled surface pulse magnitude (0–0.12). */
	surfacePulse?: {
		response: number;
		dampingFraction: number;
		delayMs?: number;
		amount: number;
	};
	/** Parabolic arc lift in pixels bound strictly to `clamp01(position)`. */
	arcLiftPx: number;
	/** Optional source marker for contributed plugins. */
	source?: "builtin" | "plugin";
}

export interface FlightSample {
	position: number;
	scale: number;
	height: number;
	surfaceScale: number;
	arcX: number;
	arcY: number;
}

export interface FlightTimelineFrame extends FlightSample {
	timeMs: number;
	offset: number;
}

export interface FlightTimeline {
	durationMs: number;
	channelEndMs: number;
	landingMs: number;
	frames: FlightTimelineFrame[];
}

export const MOTION_PRESETS_CHANGED_EVENT = "musepi-motion-presets-changed";
export const DEFAULT_SEND_FLIGHT_CURVE_ID: BuiltinSendFlightCurveId = "fluid";

const TIMELINE_SAMPLES = 48;

export const BUILTIN_SEND_FLIGHT_CURVES: readonly SendFlightCurveSpec[] = [
	{
		id: "fluid",
		displayName: "Fluid Spring",
		position: { response: 0.44, dampingFraction: 0.99, initialVelocity: 0, delayMs: 20, maxOvershootPx: 8 },
		scale: { response: 0.34, dampingFraction: 0.86, initialVelocity: 3.4, delayMs: 0, maxOvershootPx: 0 },
		height: { response: 0.38, dampingFraction: 0.96, initialVelocity: 0, delayMs: 0, maxOvershootPx: 4 },
		surfacePulse: { response: 0.76, dampingFraction: 0.93, delayMs: 0, amount: 0.045 },
		arcLiftPx: 0,
		source: "builtin",
	},
	{
		id: "crisp",
		displayName: "Crisp Direct",
		position: { response: 0.34, dampingFraction: 1.0, initialVelocity: 0, delayMs: 0, maxOvershootPx: 0 },
		scale: { response: 0.34, dampingFraction: 1.0, initialVelocity: 0, delayMs: 0, maxOvershootPx: 0 },
		height: { response: 0.34, dampingFraction: 1.0, initialVelocity: 0, delayMs: 0, maxOvershootPx: 0 },
		surfacePulse: { response: 0.34, dampingFraction: 1.0, delayMs: 0, amount: 0 },
		arcLiftPx: 0,
		source: "builtin",
	},
	{
		id: "arc",
		displayName: "Gentle Arc",
		position: { response: 0.38, dampingFraction: 0.82, initialVelocity: 1.8, delayMs: 18, maxOvershootPx: 7 },
		scale: { response: 0.3, dampingFraction: 0.88, initialVelocity: 3.0, delayMs: 0, maxOvershootPx: 0 },
		height: { response: 0.36, dampingFraction: 0.92, initialVelocity: 0, delayMs: 0, maxOvershootPx: 3 },
		surfacePulse: { response: 0.54, dampingFraction: 0.8, delayMs: 0, amount: 0.05 },
		arcLiftPx: 24,
		source: "builtin",
	},
	{
		id: "slingshot",
		displayName: "Slingshot",
		position: { response: 0.32, dampingFraction: 0.72, initialVelocity: 3.2, delayMs: 24, maxOvershootPx: 11 },
		scale: { response: 0.26, dampingFraction: 0.78, initialVelocity: 4.2, delayMs: 0, maxOvershootPx: 0 },
		height: { response: 0.32, dampingFraction: 0.84, initialVelocity: 0, delayMs: 0, maxOvershootPx: 5 },
		surfacePulse: { response: 0.46, dampingFraction: 0.74, delayMs: 0, amount: 0.085 },
		arcLiftPx: 34,
		source: "builtin",
	},
	{
		id: "pillow",
		displayName: "Marshmallow Float",
		position: { response: 0.5, dampingFraction: 0.86, initialVelocity: 0.7, delayMs: 12, maxOvershootPx: 5 },
		scale: { response: 0.42, dampingFraction: 0.9, initialVelocity: 1.8, delayMs: 0, maxOvershootPx: 0 },
		height: { response: 0.44, dampingFraction: 0.92, initialVelocity: 0, delayMs: 0, maxOvershootPx: 3 },
		surfacePulse: { response: 0.62, dampingFraction: 0.84, delayMs: 0, amount: 0.06 },
		arcLiftPx: 18,
		source: "builtin",
	},
];

let contributedCurves: SendFlightCurveSpec[] = [];

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const clamp01 = (value: number): number => clamp(value, 0, 1);

function sanitizeChannel(raw: Partial<FlightChannelSpec> | undefined, fallback: FlightChannelSpec): FlightChannelSpec {
	const response =
		typeof raw?.response === "number" && Number.isFinite(raw.response)
			? clamp(raw.response, 0.14, 1.2)
			: fallback.response;
	const dampingFraction =
		typeof raw?.dampingFraction === "number" && Number.isFinite(raw.dampingFraction)
			? clamp(raw.dampingFraction, 0.45, 1.6)
			: fallback.dampingFraction;
	const initialVelocity =
		typeof raw?.initialVelocity === "number" && Number.isFinite(raw.initialVelocity)
			? clamp(raw.initialVelocity, -4, 8)
			: (fallback.initialVelocity ?? 0);
	const delayMs =
		typeof raw?.delayMs === "number" && Number.isFinite(raw.delayMs)
			? clamp(Math.round(raw.delayMs), 0, 120)
			: (fallback.delayMs ?? 0);
	const maxOvershootPx =
		typeof raw?.maxOvershootPx === "number" && Number.isFinite(raw.maxOvershootPx)
			? clamp(raw.maxOvershootPx, 0, 24)
			: (fallback.maxOvershootPx ?? 0);
	return { response, dampingFraction, initialVelocity, delayMs, maxOvershootPx };
}

/** Validate and clamp a plugin-supplied flight curve specification. */
export function validateFlightCurve(raw: unknown): SendFlightCurveSpec | null {
	if (typeof raw !== "object" || raw === null) return null;
	const r = raw as Record<string, unknown>;
	if (typeof r.id !== "string" || r.id.trim().length === 0) return null;
	if (typeof r.displayName !== "string" || r.displayName.trim().length === 0) return null;
	const base = BUILTIN_SEND_FLIGHT_CURVES[0]!;
	const position = sanitizeChannel(r.position as Partial<FlightChannelSpec> | undefined, base.position);
	const scale = sanitizeChannel(r.scale as Partial<FlightChannelSpec> | undefined, base.scale);
	const height = sanitizeChannel(r.height as Partial<FlightChannelSpec> | undefined, base.height);
	const arcLiftPx = typeof r.arcLiftPx === "number" && Number.isFinite(r.arcLiftPx) ? clamp(r.arcLiftPx, 0, 64) : 0;
	const rawPulse = (typeof r.surfacePulse === "object" && r.surfacePulse !== null ? r.surfacePulse : null) as Record<
		string,
		unknown
	> | null;
	const surfacePulse = rawPulse
		? {
				response:
					typeof rawPulse.response === "number" && Number.isFinite(rawPulse.response)
						? clamp(rawPulse.response, 0.2, 1.4)
						: 0.6,
				dampingFraction:
					typeof rawPulse.dampingFraction === "number" && Number.isFinite(rawPulse.dampingFraction)
						? clamp(rawPulse.dampingFraction, 0.5, 1.4)
						: 0.9,
				delayMs:
					typeof rawPulse.delayMs === "number" && Number.isFinite(rawPulse.delayMs)
						? clamp(Math.round(rawPulse.delayMs), 0, 120)
						: 0,
				amount:
					typeof rawPulse.amount === "number" && Number.isFinite(rawPulse.amount)
						? clamp(rawPulse.amount, 0, 0.14)
						: 0,
			}
		: undefined;
	return {
		id: r.id.trim(),
		displayName: r.displayName.trim(),
		position,
		scale,
		height,
		...(surfacePulse ? { surfacePulse } : {}),
		arcLiftPx,
		source: "plugin",
	};
}

function notifyMotionPresetsChanged(): void {
	if (typeof window !== "undefined") {
		window.dispatchEvent(new Event(MOTION_PRESETS_CHANGED_EVENT));
	}
}

/** Replace plugin-contributed send-flight curves (`contributed → built-in`). */
export function setContributedFlightCurves(curves: readonly SendFlightCurveSpec[]): void {
	const validated = curves
		.map(item => validateFlightCurve(item))
		.filter((item): item is SendFlightCurveSpec => item !== null);
	if (JSON.stringify(validated) === JSON.stringify(contributedCurves)) return;
	contributedCurves = validated;
	notifyMotionPresetsChanged();
}

/** Merged curve catalog (`contributed → built-in`, first id wins). */
export function getSendFlightCurves(): SendFlightCurveSpec[] {
	const seen = new Set<string>();
	const out: SendFlightCurveSpec[] = [];
	for (const curve of [...contributedCurves, ...BUILTIN_SEND_FLIGHT_CURVES]) {
		if (seen.has(curve.id)) continue;
		seen.add(curve.id);
		out.push(curve);
	}
	return out;
}

/** Resolve a flight curve by id, falling back to `fluid`. */
export function getSendFlightCurve(id: string | null | undefined): SendFlightCurveSpec {
	const curves = getSendFlightCurves();
	return curves.find(c => c.id === id) ?? BUILTIN_SEND_FLIGHT_CURVES[0]!;
}

/**
 * Compute parabolic arc displacement bound strictly to normalized travel
 * progress `u = clamp01(position)` so the arc lands cleanly with the bubble.
 */
export function computeArcOffset(positionProgress: number, arcLiftPx: number): { arcX: number; arcY: number } {
	if (!Number.isFinite(arcLiftPx) || arcLiftPx <= 0) return { arcX: 0, arcY: 0 };
	const u = clamp01(positionProgress);
	const bow = Math.sin(u * Math.PI) * arcLiftPx;
	if (bow <= 1e-9) return { arcX: 0, arcY: 0 };
	return {
		arcX: -bow * 0.55,
		arcY: -bow,
	};
}

interface CompiledChannel {
	delayMs: number;
	endMs: number;
	at(timeMs: number): number;
}

function compileChannel(cfg: FlightChannelSpec, distance: number): CompiledChannel {
	const evaluate = compileSpring({
		from: 0,
		to: 1,
		response: cfg.response,
		dampingFraction: cfg.dampingFraction,
		velocity: cfg.initialVelocity ?? 0,
		maxDuration: 3,
	});
	let durationMs = 1500;
	for (let sample = 1; sample <= 360; sample += 1) {
		const sec = sample / 120;
		const st = evaluate(sec);
		if (Math.abs(1 - st.value) <= 0.001 && Math.abs(st.velocity) <= 0.01) {
			durationMs = sec * 1000;
			break;
		}
	}
	const delayMs = cfg.delayMs ?? 0;
	const limit = (cfg.maxOvershootPx ?? 0) / Math.max(1, Math.abs(distance));
	return {
		delayMs,
		endMs: delayMs + durationMs,
		at(timeMs: number): number {
			if (timeMs <= delayMs) return 0;
			if (timeMs >= delayMs + durationMs) return 1;
			const p = evaluate((timeMs - delayMs) / 1000).value;
			if (p <= 1) return p;
			const overshoot = p - 1;
			return 1 + (limit === 0 ? 0 : (limit * overshoot) / (limit + overshoot));
		},
	};
}

function compilePulse(spec: SendFlightCurveSpec["surfacePulse"]): { endMs: number; at(timeMs: number): number } {
	if (!spec || spec.amount <= 0) {
		return { endMs: 0, at: () => 1 };
	}
	const evaluate = compileSpring({
		from: 0,
		to: 1,
		response: spec.response,
		dampingFraction: spec.dampingFraction,
		velocity: 0,
		maxDuration: 3,
	});
	const channel = compileChannel(
		{ response: spec.response, dampingFraction: spec.dampingFraction, delayMs: spec.delayMs ?? 0 },
		1,
	);
	let peakVelocity = 0;
	for (let i = 0; i <= 360; i += 1) {
		peakVelocity = Math.max(peakVelocity, evaluate(i / 120).velocity);
	}
	const delayMs = spec.delayMs ?? 0;
	return {
		endMs: channel.endMs,
		at(timeMs: number): number {
			if (peakVelocity <= 0 || timeMs <= delayMs || timeMs >= channel.endMs) return 1;
			const v = evaluate((timeMs - delayMs) / 1000).velocity;
			return 1 - (spec.amount * v) / peakVelocity;
		},
	};
}

/** Sample all channels of a curve at `elapsedSec`. */
export function sampleFlightCurve(curve: SendFlightCurveSpec, elapsedSec: number, distancePx = 110): FlightSample {
	const timeMs = Math.max(0, elapsedSec * 1000);
	const position = compileChannel(curve.position, distancePx).at(timeMs);
	const scale = compileChannel(curve.scale, distancePx).at(timeMs);
	const height = compileChannel(curve.height, distancePx).at(timeMs);
	const surfaceScale = compilePulse(curve.surfacePulse).at(timeMs);
	const { arcX, arcY } = computeArcOffset(position, curve.arcLiftPx);
	return { position, scale, height, surfaceScale, arcX, arcY };
}

/**
 * Resolve exact visual touchdown time in ms so landing effects fire when the
 * bubble actually arrives at its resting slot (post-apex for parabolic arcs).
 */
export function resolveLandingMs(curve: SendFlightCurveSpec, distancePx = 110): number {
	const travelY = Math.abs(distancePx) > 1 ? Math.abs(distancePx) : 110;
	const posCh = compileChannel(curve.position, travelY);
	const endMs = Math.max(posCh.endMs, 160);
	const stepMs = 4;
	let apexY = 0;
	let apexMs = 0;
	const samples: Array<{ timeMs: number; position: number; y: number }> = [];

	for (let timeMs = 0; timeMs <= endMs; timeMs += stepMs) {
		const position = posCh.at(timeMs);
		const { arcY } = computeArcOffset(position, curve.arcLiftPx);
		const y = travelY * (1 - position) + arcY;
		if (y < apexY) {
			apexY = y;
			apexMs = timeMs;
		}
		samples.push({ timeMs, position, y });
	}

	if (curve.arcLiftPx === 0) {
		const hit = samples.find(pt => pt.position >= 0.955);
		return hit ? Math.round(hit.timeMs) : Math.round(endMs * 0.65);
	}
	if (apexY < -1.5) {
		const hit = samples.find(pt => pt.timeMs >= apexMs && Math.abs(pt.y) <= 1.8);
		if (hit) return Math.round(hit.timeMs);
	}
	const hit = samples.find(pt => pt.position >= 0.99 && Math.abs(pt.y) <= 1.2);
	return hit ? Math.round(hit.timeMs) : Math.round(endMs * 0.65);
}

/** Build a synchronized multi-channel WAAPI keyframe timeline for a flight. */
export function createFlightTimeline(
	curve: SendFlightCurveSpec,
	distancePx: number,
	sampleCount = TIMELINE_SAMPLES,
): FlightTimeline {
	const dist = Math.max(24, Math.abs(distancePx));
	const positionCh = compileChannel(curve.position, dist);
	const scaleCh = compileChannel(curve.scale, dist);
	const heightCh = compileChannel(curve.height, dist);
	const pulse = compilePulse(curve.surfacePulse);

	const channelEndMs = Math.max(positionCh.endMs, scaleCh.endMs, heightCh.endMs);
	const durationMs = Math.max(channelEndMs, pulse.endMs);

	const times = new Set<number>();
	const count = Math.max(12, sampleCount);
	for (let i = 0; i < count; i += 1) {
		times.add((durationMs * i) / (count - 1));
	}
	for (const ch of [positionCh, scaleCh, heightCh]) {
		if (ch.delayMs > 0 && ch.delayMs < durationMs) times.add(ch.delayMs);
		if (ch.endMs > 0 && ch.endMs < durationMs) times.add(ch.endMs);
	}

	const sortedTimes = [...times].sort((a, b) => a - b);
	const frames = sortedTimes.map((timeMs, idx) => {
		const isLast = idx === sortedTimes.length - 1;
		const position = isLast ? 1 : positionCh.at(timeMs);
		const { arcX, arcY } = computeArcOffset(position, curve.arcLiftPx);
		return {
			timeMs,
			offset: isLast ? 1 : clamp01(durationMs > 0 ? timeMs / durationMs : 1),
			position,
			scale: isLast ? 1 : scaleCh.at(timeMs),
			height: isLast ? 1 : heightCh.at(timeMs),
			surfaceScale: isLast ? 1 : pulse.at(timeMs),
			arcX,
			arcY,
		};
	});

	return {
		durationMs,
		channelEndMs,
		landingMs: resolveLandingMs(curve, dist),
		frames,
	};
}
