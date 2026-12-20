import { describe, expect, test } from "bun:test";
import {
	computeThinkingEnergy,
	resolveThinkingBrandTone,
	THINKING_STAR_PARTICLES,
} from "./thinking-tone";

describe("thinking-tone helpers", () => {
	test("maps model families and providers to subtle brand tones", () => {
		expect(resolveThinkingBrandTone("anthropic/claude-sonnet-4")).toBe("claude");
		expect(resolveThinkingBrandTone("google/gemini-2.5-pro")).toBe("gemini");
		expect(resolveThinkingBrandTone("openai/gpt-5")).toBe("openai");
		expect(resolveThinkingBrandTone("deepseek/deepseek-r1")).toBe("deepseek");
		expect(resolveThinkingBrandTone("custom/local-model")).toBe("default");
		expect(resolveThinkingBrandTone(null)).toBe("default");
	});

	test("keeps lower rungs calm and ramps energy cleanly to 1 at the top", () => {
		expect(computeThinkingEnergy(0, 4)).toBe(0);
		expect(computeThinkingEnergy(1, 4)).toBe(0);
		expect(computeThinkingEnergy(2.5, 4)).toBeCloseTo(0.5, 2);
		expect(computeThinkingEnergy(4, 4)).toBe(1);
		expect(computeThinkingEnergy(0, 0)).toBe(0);
	});

	test("generates deterministic starfield positions within the track bounds", () => {
		expect(THINKING_STAR_PARTICLES.length).toBeGreaterThan(0);
		for (const star of THINKING_STAR_PARTICLES) {
			expect(star.topPct).toBeGreaterThanOrEqual(14);
			expect(star.topPct).toBeLessThanOrEqual(86);
			expect(star.durationSec).toBeGreaterThan(0);
		}
	});
});
