import { describe, expect, test } from "bun:test";
import { MOTION_SCHEME, MOTION_TOKENS, schemePhysics, settleSeconds } from "@musepi/client-motion";
import { motionTokensCss, motionTokensEts } from "../src/lib/motion-scheme-emit";
import { sampleSpring, schemeSpring, springPhysics } from "../src/lib/spring-motion";

function timeToReach(target: number, response: number, dampingFraction: number): number {
	const opts = { from: 0, to: 1, response, dampingFraction };
	for (let ms = 1; ms <= 2000; ms++) {
		if (sampleSpring(opts, ms / 1000).value >= target) return ms;
	}
	return Number.POSITIVE_INFINITY;
}

function maxSampledValue(response: number, dampingFraction: number): number {
	const opts = { from: 0, to: 1, response, dampingFraction };
	let max = 0;
	for (let ms = 0; ms <= 2000; ms++) {
		const value = sampleSpring(opts, ms / 1000).value;
		if (value > max) max = value;
	}
	return max;
}

describe("motion scheme", () => {
	test("schemePhysics converts response and dampingFraction using unit-mass oscillator math", () => {
		const spec = MOTION_SCHEME.spatialDefault;
		const omega = (2 * Math.PI) / spec.response;
		const physics = schemePhysics(spec);
		expect(physics.mass).toBe(1);
		expect(physics.stiffness).toBeCloseTo(omega * omega, 6);
		expect(physics.damping).toBeCloseTo(2 * spec.dampingFraction * omega, 6);
	});

	test("springPhysics prioritizes explicit stiffness/damping, then response, then legacy visualDuration/bounce", () => {
		expect(springPhysics({ stiffness: 250, damping: 22, response: 0.2, visualDuration: 0.5 })).toEqual({
			stiffness: 250,
			damping: 22,
			mass: 1,
		});

		const fromResponse = springPhysics({ response: 0.28, dampingFraction: 0.7, visualDuration: 0.9 });
		const expected = schemePhysics({ response: 0.28, dampingFraction: 0.7 });
		expect(fromResponse.stiffness).toBeCloseTo(expected.stiffness, 6);
		expect(fromResponse.damping).toBeCloseTo(expected.damping, 6);
		expect(fromResponse.mass).toBe(1);

		const legacy = springPhysics({ visualDuration: 0.44, bounce: 0.22 });
		expect(legacy.stiffness).toBeGreaterThan(0);
		expect(legacy.damping).toBeGreaterThan(0);
		expect(legacy.mass).toBe(1);
	});

	test("response ordering is strictly fast < default < slow for both families", () => {
		expect(MOTION_SCHEME.spatialFast.response).toBeLessThan(MOTION_SCHEME.spatialDefault.response);
		expect(MOTION_SCHEME.spatialDefault.response).toBeLessThan(MOTION_SCHEME.spatialSlow.response);
		expect(MOTION_SCHEME.effectsFast.response).toBeLessThan(MOTION_SCHEME.effectsDefault.response);
		expect(MOTION_SCHEME.effectsDefault.response).toBeLessThan(MOTION_SCHEME.effectsSlow.response);
	});

	test("effects springs do not overshoot and settle monotonically fast < default < slow", () => {
		for (const token of ["effectsFast", "effectsDefault", "effectsSlow"] as const) {
			const spec = MOTION_SCHEME[token];
			expect(maxSampledValue(spec.response, spec.dampingFraction)).toBeLessThanOrEqual(1 + 1e-6);
		}
		expect(settleSeconds(MOTION_SCHEME.effectsFast)).toBeLessThan(settleSeconds(MOTION_SCHEME.effectsDefault));
		expect(settleSeconds(MOTION_SCHEME.effectsDefault)).toBeLessThan(settleSeconds(MOTION_SCHEME.effectsSlow));
	});

	test("spatial springs overshoot modestly (< 15%) and hit 95% fast < default < slow", () => {
		for (const token of ["spatialFast", "spatialDefault", "spatialSlow", "spatialRelease"] as const) {
			const spec = MOTION_SCHEME[token];
			const peak = maxSampledValue(spec.response, spec.dampingFraction);
			expect(peak).toBeGreaterThan(1);
			expect(peak).toBeLessThan(1.15);
		}
		expect(
			timeToReach(0.95, MOTION_SCHEME.spatialFast.response, MOTION_SCHEME.spatialFast.dampingFraction),
		).toBeLessThan(
			timeToReach(0.95, MOTION_SCHEME.spatialDefault.response, MOTION_SCHEME.spatialDefault.dampingFraction),
		);
		expect(
			timeToReach(0.95, MOTION_SCHEME.spatialDefault.response, MOTION_SCHEME.spatialDefault.dampingFraction),
		).toBeLessThan(timeToReach(0.95, MOTION_SCHEME.spatialSlow.response, MOTION_SCHEME.spatialSlow.dampingFraction));
	});

	test("motionTokensCss emits all 7 variables and durations with linear() ending at 1 100.000%", () => {
		const css = motionTokensCss();
		const kebabNames = MOTION_TOKENS.map(t => t.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase());
		for (const name of kebabNames) {
			const curveMatch = css.match(new RegExp(`--motion-${name}: (linear\\([^;]+\\));`));
			expect(curveMatch).not.toBeNull();
			expect(curveMatch?.[1].endsWith(", 1 100.000%)")).toBe(true);
			expect(css).toMatch(new RegExp(`--motion-${name}-duration: \\d+ms;`));
		}
	});

	test("motionTokensEts emits all 7 ArkTS helper functions", () => {
		const ets = motionTokensEts();
		expect(ets).toContain("import { curves } from '@kit.ArkUI';");
		for (const token of MOTION_TOKENS) {
			const fnName = `motion${token[0]!.toUpperCase()}${token.slice(1)}`;
			const { response, dampingFraction } = MOTION_SCHEME[token];
			expect(ets).toContain(`export function ${fnName}(): ICurve {`);
			expect(ets).toContain(`return curves.springMotion(${response}, ${dampingFraction});`);
		}
	});

	test("schemeSpring returns the token response and dampingFraction", () => {
		expect(schemeSpring("spatialRelease")).toEqual({
			response: MOTION_SCHEME.spatialRelease.response,
			dampingFraction: MOTION_SCHEME.spatialRelease.dampingFraction,
		});
	});
});
