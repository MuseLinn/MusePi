import { afterEach, describe, expect, it } from "bun:test";
import {
	BUILTIN_SEND_LANDING_EFFECTS,
	CLASSIC_MOTION_EFFECTS,
	DEFAULT_SEND_LANDING_EFFECT_ID,
	getSendLandingEffect,
	getSendLandingEffects,
	pickRandomPoofVariant,
	samplePerimeterAnchors,
	setContributedMotionEffects,
	validateMotionEffect,
} from "./index";

afterEach(() => {
	setContributedMotionEffects([]);
});

describe("classic motion effects catalog & registry", () => {
	it("defaults landing effect to poof-random and exposes all 14 cataloged effects", () => {
		expect(DEFAULT_SEND_LANDING_EFFECT_ID).toBe("poof-random");
		expect(BUILTIN_SEND_LANDING_EFFECTS.map(e => e.id)).toEqual([
			"poof-random",
			"comic-puff",
			"ripple",
			"spark",
			"speedline",
			"none",
		]);
		expect(CLASSIC_MOTION_EFFECTS.length).toBe(14);
		for (const entry of CLASSIC_MOTION_EFFECTS) {
			expect(entry.plannedTargets.length).toBeGreaterThan(0);
			expect(entry.reducedMotionBehavior.length).toBeGreaterThan(0);
		}
	});

	it("never repeats the same random Poof variant consecutively", () => {
		let prev = pickRandomPoofVariant();
		for (let i = 0; i < 20; i += 1) {
			const next = pickRandomPoofVariant();
			expect(next).not.toBe(prev);
			prev = next;
		}
	});

	it("samples rounded-rect perimeter anchors with outward unit normals", () => {
		const anchors = samplePerimeterAnchors({ left: 100, top: 200, width: 220, height: 48 }, 24, 3, 16);
		expect(anchors.length).toBe(24);
		for (const anchor of anchors) {
			const mag = Math.hypot(anchor.nx, anchor.ny);
			expect(mag).toBeCloseTo(1, 3);
		}
	});

	it("sanitizes plugin-contributed effects and rejects unsafe CSS colors", () => {
		expect(validateMotionEffect({ id: "bad", displayName: "Bad", base: "unknown" })).toBeNull();

		const sanitized = validateMotionEffect({
			id: "neon-poof",
			displayName: "Neon Poof",
			base: "poof",
			colors: {
				primary: "url(https://evil.example/a.png)",
				secondary: "#cbd5e1",
			},
			scale: 99,
			durationMs: 10,
		});
		expect(sanitized).not.toBeNull();
		expect(sanitized!.colors?.primary).toBeUndefined();
		expect(sanitized!.colors?.secondary).toBe("#cbd5e1");
		expect(sanitized!.scale).toBe(1.8);
		expect(sanitized!.durationMs).toBe(160);

		setContributedMotionEffects([sanitized!]);
		expect(getSendLandingEffects()[0]?.id).toBe("neon-poof");
		expect(getSendLandingEffect("neon-poof").source).toBe("plugin");
		expect(getSendLandingEffect("does-not-exist").id).toBe("poof-random");
	});
});
