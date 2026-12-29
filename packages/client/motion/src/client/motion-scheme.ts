/**
 * Shared MusePi motion scheme — single source of truth for spring curves
 * across CSS, JS springs, and HarmonyOS ArkTS.
 *
 * Parameters use ArkUI's `(response, dampingFraction)` dialect, aligned with
 * Material 3 Expressive's split between:
 *   - `spatial*`: position/size changes where slight overshoot is natural.
 *   - `effects*`: opacity/color changes that must settle monotonically (ζ = 1).
 *
 * DOM- and React-free so generators, tests, and native emitters can import it
 * directly.
 */

export interface SchemeSpring {
	/** Natural period / perceptual response time in seconds. */
	readonly response: number;
	/** Damping ratio ζ: < 1 overshoots, 1 is critically damped. */
	readonly dampingFraction: number;
}

export const MOTION_SCHEME = {
	spatialFast: { response: 0.28, dampingFraction: 0.7 },
	spatialDefault: { response: 0.32, dampingFraction: 0.8 },
	spatialSlow: { response: 0.36, dampingFraction: 0.88 },
	spatialRelease: { response: 0.28, dampingFraction: 0.64 },
	effectsFast: { response: 0.2, dampingFraction: 1 },
	effectsDefault: { response: 0.28, dampingFraction: 1 },
	effectsSlow: { response: 0.4, dampingFraction: 1 },
} as const satisfies Record<string, SchemeSpring>;

export type MotionToken = keyof typeof MOTION_SCHEME;

export const MOTION_TOKENS = Object.keys(MOTION_SCHEME) as MotionToken[];

export interface SchemePhysics {
	readonly stiffness: number;
	readonly damping: number;
	readonly mass: number;
}

/**
 * Convert `(response, dampingFraction)` to damped harmonic oscillator constants
 * with unit mass: `ω = 2π / response`, `k = ω²`, `c = 2ζω`.
 */
export function schemePhysics(spring: SchemeSpring, mass = 1): SchemePhysics {
	const omega = (2 * Math.PI) / Math.max(0.05, spring.response);
	return {
		stiffness: omega * omega * mass,
		damping: 2 * spring.dampingFraction * omega * mass,
		mass,
	};
}

/**
 * Numerically integrate a unit step (0 → 1, v0 = 0) at 1 ms steps until the
 * spring stays settled within `|x - 1| < 0.001` and `|v| < 0.01`, capped at
 * 2 seconds.
 */
export function settleSeconds(spring: SchemeSpring): number {
	const { stiffness, damping, mass } = schemePhysics(spring, 1);
	const dt = 0.001;
	const maxSeconds = 2;
	const steps = Math.round(maxSeconds / dt);
	let x = 0;
	let v = 0;
	for (let i = 1; i <= steps; i++) {
		// Semi-implicit Euler integration for numerical stability at 1 ms.
		const a = (-stiffness * (x - 1) - damping * v) / mass;
		v += a * dt;
		x += v * dt;
		if (Math.abs(x - 1) < 0.001 && Math.abs(v) < 0.01) {
			return i * dt;
		}
	}
	return maxSeconds;
}
