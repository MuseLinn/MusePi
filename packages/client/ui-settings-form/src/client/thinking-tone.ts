/**
 * Brand-family tinting and energy-ramp math for the thinking-effort ladder.
 * Clean-room Apache-2.0 implementation.
 */

export type ThinkingBrandTone = "default" | "gemini" | "claude" | "openai" | "deepseek";

export function resolveThinkingBrandTone(modelOrProvider: string | null | undefined): ThinkingBrandTone {
	const raw = String(modelOrProvider ?? "").toLowerCase();
	if (!raw) return "default";
	if (/claude|anthropic|sonnet|opus|haiku/.test(raw)) return "claude";
	if (/deepseek/.test(raw)) return "deepseek";
	if (/gemini|google|neon|carbon|hydrogen|argon|orchestrator/.test(raw)) return "gemini";
	if (/openai|gpt|codex|\bo[134](?:-|\b|\/)/.test(raw)) return "openai";
	return "default";
}

/**
 * Energy intensity (0..1) ramps smoothly only past the quiet lower rungs so
 * `off` and `low` remain calm with paused shimmer/star animations.
 */
export function computeThinkingEnergy(position: number, last: number): number {
	if (!Number.isFinite(position) || !Number.isFinite(last) || last <= 0) return 0;
	const frac = Math.max(0, Math.min(1, position / last));
	if (frac <= 0.25) return 0;
	return Number(Math.min(1, (frac - 0.25) / 0.75).toFixed(3));
}

export interface SliderStarParticle {
	readonly id: number;
	readonly topPct: number;
	readonly durationSec: number;
	readonly delaySec: number;
	readonly scale: number;
}

const GOLDEN_RATIO = 0.6180339887498949;
const STAR_COUNT = 14;

/** Deterministic golden-ratio distributed stars (zero Math.random hydration drift). */
export const THINKING_STAR_PARTICLES: readonly SliderStarParticle[] = Array.from({ length: STAR_COUNT }, (_, id) => {
	const phase = ((id + 1) * GOLDEN_RATIO) % 1;
	const yPhase = ((id + 3) * GOLDEN_RATIO * 1.37) % 1;
	return {
		id,
		topPct: Math.round((14 + yPhase * 72) * 10) / 10,
		durationSec: Number((2.2 + phase * 1.9).toFixed(2)),
		delaySec: Number((-phase * 3.2).toFixed(2)),
		scale: Number((0.68 + ((id * 29) % 10) * 0.045).toFixed(2)),
	};
});
