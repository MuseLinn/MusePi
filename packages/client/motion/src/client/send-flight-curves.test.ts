import { afterEach, describe, expect, it } from "bun:test";
import {
	BUILTIN_SEND_FLIGHT_CURVES,
	computeArcOffset,
	createFlightTimeline,
	DEFAULT_SEND_FLIGHT_CURVE_ID,
	getSendFlightCurve,
	getSendFlightCurves,
	resolveLandingMs,
	sampleFlightCurve,
	setContributedFlightCurves,
	validateFlightCurve,
} from "./send-flight-curves";

afterEach(() => {
	setContributedFlightCurves([]);
});

describe("send-flight-curves", () => {
	it("ships fluid spring as default with clean product names", () => {
		expect(DEFAULT_SEND_FLIGHT_CURVE_ID).toBe("fluid");
		const ids = BUILTIN_SEND_FLIGHT_CURVES.map(c => c.id);
		expect(ids).toEqual(["fluid", "crisp", "arc", "slingshot", "pillow"]);
		const joined = BUILTIN_SEND_FLIGHT_CURVES.map(c => `${c.id} ${c.displayName}`).join(" ");
		expect(joined.toLowerCase()).not.toContain("comma");
		expect(joined.toLowerCase()).not.toContain("opencode");
	});

	it("binds parabolic arc offset strictly to clamped travel progress", () => {
		expect(computeArcOffset(0, 24)).toEqual({ arcX: 0, arcY: 0 });
		expect(computeArcOffset(1, 24).arcY).toBeCloseTo(0, 5);
		expect(computeArcOffset(1.4, 24).arcY).toBeCloseTo(0, 5);
		const mid = computeArcOffset(0.5, 24);
		expect(mid.arcY).toBeCloseTo(-24, 5);
		expect(mid.arcX).toBeCloseTo(-13.2, 5);
		expect(computeArcOffset(0.5, 0)).toEqual({ arcX: 0, arcY: 0 });
	});

	it("computes realistic landing timestamps for every built-in curve", () => {
		for (const curve of BUILTIN_SEND_FLIGHT_CURVES) {
			const tl = createFlightTimeline(curve, 110);
			expect(tl.frames.length).toBeGreaterThanOrEqual(12);
			expect(tl.landingMs).toBeGreaterThan(100);
			expect(tl.landingMs).toBeLessThanOrEqual(tl.durationMs);
			const end = tl.frames[tl.frames.length - 1]!;
			expect(end.offset).toBe(1);
			expect(end.position).toBeCloseTo(1, 5);
		}
		const crisp = getSendFlightCurve("crisp");
		expect(resolveLandingMs(crisp, 110)).toBeGreaterThan(180);
		expect(sampleFlightCurve(crisp, 1.5, 110).position).toBe(1);
	});

	it("clamps plugin curves and merges contributed before built-in", () => {
		const invalid = validateFlightCurve({ id: "", displayName: "Bad" });
		expect(invalid).toBeNull();

		const clamped = validateFlightCurve({
			id: "plugin-snap",
			displayName: "Plugin Snap",
			position: { response: 0.01, dampingFraction: 5, initialVelocity: 99, delayMs: 900, maxOvershootPx: 900 },
			scale: { response: 0.3, dampingFraction: 0.9 },
			height: { response: 0.3, dampingFraction: 0.9 },
			arcLiftPx: 999,
		});
		expect(clamped).not.toBeNull();
		expect(clamped!.position.response).toBe(0.14);
		expect(clamped!.position.dampingFraction).toBe(1.6);
		expect(clamped!.position.initialVelocity).toBe(8);
		expect(clamped!.position.delayMs).toBe(120);
		expect(clamped!.position.maxOvershootPx).toBe(24);
		expect(clamped!.arcLiftPx).toBe(64);

		setContributedFlightCurves([clamped!]);
		expect(getSendFlightCurves()[0]?.id).toBe("plugin-snap");
		expect(getSendFlightCurve("plugin-snap").source).toBe("plugin");
		expect(getSendFlightCurve("missing-id").id).toBe("fluid");
	});
});
