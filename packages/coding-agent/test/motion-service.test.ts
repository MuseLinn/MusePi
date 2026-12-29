import { describe, expect, it } from "bun:test";
import type { Extension } from "../src/extensibility/extensions/types";
import {
	registerMotionEffectFor,
	registerSendFlightCurveFor,
} from "../src/extensibility/plugins/services/motion-service";

function makeExtensionStub(): Extension {
	return {
		path: "plugin.ts",
		resolvedPath: "plugin.ts",
		sendFlightCurves: [],
		motionEffects: [],
	} as unknown as Extension;
}

describe("motion-service", () => {
	it("registers and clamps plugin send-flight curves", () => {
		const ext = makeExtensionStub();
		registerSendFlightCurveFor(ext, {
			id: "spring-bounce",
			displayName: "Spring Bounce",
			position: { response: 0.01, dampingFraction: 0.1, initialVelocity: 25, delayMs: 500, maxOvershootPx: 100 },
			scale: { response: 0.3, dampingFraction: 0.85 },
			height: { response: 0.35, dampingFraction: 0.9 },
			arcLiftPx: 120,
		});
		expect(ext.sendFlightCurves.length).toBe(1);
		const saved = ext.sendFlightCurves[0]!;
		expect(saved.position.response).toBe(0.14);
		expect(saved.position.dampingFraction).toBe(0.45);
		expect(saved.position.initialVelocity).toBe(8);
		expect(saved.position.delayMs).toBe(120);
		expect(saved.position.maxOvershootPx).toBe(24);
		expect(saved.arcLiftPx).toBe(64);
	});

	it("registers valid motion effects and rejects unsafe CSS color strings", () => {
		const ext = makeExtensionStub();
		registerMotionEffectFor(ext, {
			id: "cloud-blue",
			displayName: "Blue Poof",
			base: "poof",
			colors: { primary: "#e0f2fe", secondary: "#94a3b8" },
			scale: 3,
			durationMs: 2500,
		});
		expect(ext.motionEffects.length).toBe(1);
		expect(ext.motionEffects[0]!.scale).toBe(1.8);
		expect(ext.motionEffects[0]!.durationMs).toBe(1200);

		expect(() =>
			registerMotionEffectFor(ext, {
				id: "evil",
				displayName: "Evil",
				base: "poof",
				colors: { primary: "url(https://attacker.invalid/x.svg)" },
			}),
		).toThrow(/may not fetch/);

		expect(() =>
			registerMotionEffectFor(ext, {
				id: "bad-base",
				displayName: "Bad Base",
				base: "unknown" as "poof",
			}),
		).toThrow(/base must be/);
	});
});
