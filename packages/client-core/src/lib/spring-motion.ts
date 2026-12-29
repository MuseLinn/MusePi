/**
 * Compatibility re-export: the closed-form damped harmonic oscillator solver
 * now lives in `@musepi/client-motion` so every surface (desktop, mobile,
 * HarmonyOS, primitives, send-flight, and classic effects) shares one kernel.
 */
export type { SpringConfig, SpringOptions } from "@musepi/client-motion";
export {
	animateSpring,
	COMPACT_MORPH_SPRING,
	compileSpring,
	MORPH_SPRING,
	sampleSpring,
	schemeSpring,
	springEasing,
	springPhysics,
	springProgress,
} from "@musepi/client-motion";
