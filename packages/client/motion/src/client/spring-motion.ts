/**
 * Spring motion — a reusable, JS-driven damped harmonic oscillator solver.
 *
 * Lives in `@musepi/client-motion` so every client surface (desktop, mobile,
 * HarmonyOS, UI primitives, send-flight, and classic effects) shares one
 * DOM-free physics kernel with zero reverse dependencies.
 *
 * Units: `visualDuration` and `response` in seconds, `bounce` and
 * `dampingFraction` dimensionless, `stiffness` / `damping` / `mass` in the
 * usual physical units.
 */

import { MOTION_SCHEME, type MotionToken, schemePhysics } from "./motion-scheme";

/** A spring's physical parameters, in one of the three dialects. */
export interface SpringConfig {
	/**
	 * Perceptual settle time in seconds. The spring may still be creeping
	 * past this point; the eye reads it as "arrived".
	 */
	visualDuration?: number;
	/**
	 * Overshoot. 0 = critically damped (no overshoot). The useful range is
	 * roughly 0…0.4.
	 */
	bounce?: number;
	/** ArkUI / Motion Scheme natural response period in seconds (`ω = 2π / response`). */
	response?: number;
	/** ArkUI / Motion Scheme damping ratio ζ (`< 1` overshoots, `1` is critically damped). */
	dampingFraction?: number;
	/** Physical stiffness — the spring constant. */
	stiffness?: number;
	/** Physical damping — how quickly the oscillation dies. */
	damping?: number;
	/** Mass of the animated value. */
	mass?: number;
}

export interface SpringOptions extends SpringConfig {
	/** Starting value. */
	from: number;
	/** Value the spring settles on. */
	to: number;
	/** Initial velocity, in units per second. */
	velocity?: number;
	/** Hard stop in seconds. */
	maxDuration?: number;
}

/**
 * Convert perceptual parameters into physical `(stiffness, damping, mass)`.
 * Priority: explicit `stiffness`+`damping` → `response`/`dampingFraction` →
 * legacy `visualDuration`/`bounce`.
 */
export function springPhysics(config: SpringConfig): { stiffness: number; damping: number; mass: number } {
	const { mass = 1 } = config;
	if (config.stiffness !== undefined && config.damping !== undefined) {
		return { stiffness: config.stiffness, damping: config.damping, mass };
	}
	if (config.response !== undefined) {
		return schemePhysics({ response: config.response, dampingFraction: config.dampingFraction ?? 1 }, mass);
	}
	const { visualDuration = 0.44, bounce = 0.22 } = config;
	const overshoot = Math.min(Math.max(bounce, 0), 0.9);
	const logOvershoot = Math.log(overshoot);
	const zeta =
		overshoot === 0 ? 1 : Math.min(0.999, -logOvershoot / Math.sqrt(Math.PI * Math.PI + logOvershoot * logOvershoot));
	const omega = (2 * Math.PI) / Math.max(0.05, visualDuration) / 1.6;
	return {
		stiffness: omega * omega * mass,
		damping: 2 * zeta * omega * mass,
		mass,
	};
}

/**
 * Precompute closed-form damped harmonic oscillator constants so each frame
 * evaluates in O(1) without repeating `Math.log` / `Math.sqrt`.
 */
export function compileSpring(options: SpringOptions): (elapsed: number) => { value: number; velocity: number } {
	const { from, to, velocity: initialVelocity = 0, maxDuration = 4 } = options;
	const displacement = from - to;
	if (displacement === 0 && initialVelocity === 0) {
		return () => ({ value: to, velocity: 0 });
	}
	const { stiffness, damping, mass } = springPhysics(options);
	const omega0 = Math.sqrt(stiffness / mass);
	const zeta = damping / (2 * Math.sqrt(stiffness * mass));

	if (zeta < 1) {
		const omegaD = omega0 * Math.sqrt(1 - zeta * zeta);
		const zetaOmega = zeta * omega0;
		const a = displacement;
		const b = (initialVelocity + zetaOmega * displacement) / omegaD;
		const velCos = b * omegaD - a * zetaOmega;
		const velSin = -(a * omegaD + b * zetaOmega);
		return (elapsed: number) => {
			if (elapsed >= maxDuration) return { value: to, velocity: 0 };
			const t = elapsed > 0 ? elapsed : 0;
			const decay = Math.exp(-zetaOmega * t);
			const angle = omegaD * t;
			const cosA = Math.cos(angle);
			const sinA = Math.sin(angle);
			return {
				value: to + decay * (a * cosA + b * sinA),
				velocity: decay * (velCos * cosA + velSin * sinA),
			};
		};
	}

	if (Math.abs(zeta - 1) < 1e-6) {
		const a = displacement;
		const b = initialVelocity + omega0 * displacement;
		return (elapsed: number) => {
			if (elapsed >= maxDuration) return { value: to, velocity: 0 };
			const t = elapsed > 0 ? elapsed : 0;
			const decay = Math.exp(-omega0 * t);
			const linear = a + b * t;
			return {
				value: to + decay * linear,
				velocity: decay * (b - omega0 * linear),
			};
		};
	}

	const r = omega0 * Math.sqrt(zeta * zeta - 1);
	const r1 = -zeta * omega0 + r;
	const r2 = -zeta * omega0 - r;
	const c2 = (initialVelocity - r1 * displacement) / (r2 - r1);
	const c1 = displacement - c2;
	const c1r1 = c1 * r1;
	const c2r2 = c2 * r2;
	return (elapsed: number) => {
		if (elapsed >= maxDuration) return { value: to, velocity: 0 };
		const t = elapsed > 0 ? elapsed : 0;
		const e1 = Math.exp(r1 * t);
		const e2 = Math.exp(r2 * t);
		return {
			value: to + c1 * e1 + c2 * e2,
			velocity: c1r1 * e1 + c2r2 * e2,
		};
	};
}

/** Sample a spring's value and velocity at `elapsed` seconds. */
export function sampleSpring(options: SpringOptions, elapsed: number): { value: number; velocity: number } {
	return compileSpring(options)(elapsed);
}

/** Normalized progress in `[0, 1]` at `elapsed` seconds. */
export function springProgress(options: SpringOptions, elapsed: number): number {
	const { from, to } = options;
	if (from === to) return 1;
	const { value } = sampleSpring(options, elapsed);
	return Math.max(0, Math.min(1, (value - from) / (to - from)));
}

interface SpringRunner {
	readonly started: number;
	readonly maxDuration: number;
	readonly evaluate: (elapsedS: number) => { value: number; velocity: number };
	readonly onFrame: (value: number, elapsed: number, velocity: number) => void;
	readonly onDone?: () => void;
	stopped: boolean;
}

// Share one requestAnimationFrame driver across all active springs so coupled
// width/height morphs (e.g. Dynamic Island `useMorphWidth` + `HeightMorph`)
// step in lockstep within the same paint frame instead of scheduling separate
// rAF callbacks.
const activeSprings = new Set<SpringRunner>();
let sharedSpringFrame = 0;

function tickActiveSprings(): void {
	sharedSpringFrame = 0;
	const now = performance.now();
	for (const runner of [...activeSprings]) {
		if (runner.stopped) {
			activeSprings.delete(runner);
			continue;
		}
		const elapsed = (now - runner.started) / 1000;
		const { value, velocity } = runner.evaluate(elapsed);
		runner.onFrame(value, elapsed, velocity);
		if (runner.stopped) {
			activeSprings.delete(runner);
			continue;
		}
		if (elapsed >= runner.maxDuration) {
			runner.stopped = true;
			activeSprings.delete(runner);
			runner.onDone?.();
		}
	}
	if (activeSprings.size > 0 && sharedSpringFrame === 0) {
		sharedSpringFrame = requestAnimationFrame(tickActiveSprings);
	}
}

/** Drive a spring via a shared `requestAnimationFrame` loop. Returns a cancel function. */
export function animateSpring(
	options: SpringOptions,
	onFrame: (value: number, elapsed: number, velocity: number) => void,
	onDone?: () => void,
): () => void {
	const runner: SpringRunner = {
		started: performance.now(),
		maxDuration: options.maxDuration ?? 4,
		evaluate: compileSpring(options),
		onFrame,
		onDone,
		stopped: false,
	};
	activeSprings.add(runner);
	if (sharedSpringFrame === 0) {
		sharedSpringFrame = requestAnimationFrame(tickActiveSprings);
	}
	return (): void => {
		runner.stopped = true;
		activeSprings.delete(runner);
		if (activeSprings.size === 0 && sharedSpringFrame !== 0) {
			cancelAnimationFrame(sharedSpringFrame);
			sharedSpringFrame = 0;
		}
	};
}

/** Look up a token from the shared MusePi motion scheme as a `SpringConfig`. */
export function schemeSpring(token: MotionToken): SpringConfig {
	const spec = MOTION_SCHEME[token];
	return { response: spec.response, dampingFraction: spec.dampingFraction };
}

/** Floating Quick Chat morph spring. */
export const MORPH_SPRING: SpringConfig = {
	visualDuration: 0.44,
	bounce: 0.22,
};

/** Gentler spring for compact pill-to-field morphs. */
export const COMPACT_MORPH_SPRING: SpringConfig = {
	visualDuration: 0.32,
	bounce: 0.18,
};

/** Sample a spring into a CSS `linear()` easing curve string. */
export function springEasing(
	config: SpringConfig & Pick<SpringOptions, "maxDuration">,
	samples = 32,
	durationMs?: number,
): string {
	const duration = durationMs ?? config.maxDuration ?? Math.max(0.4, (config.visualDuration ?? 0.44) * 2);
	const durationSec = duration / 1000;
	const evaluate = compileSpring({ from: 0, to: 1, ...config, maxDuration: durationSec });
	const stops: string[] = [];
	for (let index = 0; index <= samples; index++) {
		const fraction = index / samples;
		const { value } = evaluate(fraction * durationSec);
		const printed = index === samples ? 1 : Number(value.toFixed(5));
		stops.push(index === 0 ? "0" : `${printed} ${(fraction * 100).toFixed(3)}%`);
	}
	return `linear(${stops.join(", ")})`;
}
