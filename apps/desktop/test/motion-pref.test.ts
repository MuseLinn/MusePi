import "./happy-dom-shim";
import { describe, expect, it } from "bun:test";
import { applyMotionPreference, MOTION_CLASS, motionIsOff } from "../src/lib/motion-pref";

/**
 * The motion preference has three steps, and two of them must stop decorative
 * loops: `reduced` exists precisely so a person can keep the app calm without
 * turning motion off entirely. The class every stylesheet gates on used to be
 * written from the literal `"off"`, so `reduced` behaved like `full` and this
 * avatar's idle cycle kept running — the setting read as ignored.
 */
describe("motion preference", () => {
	it("counts reduced as off, and full as the only on", () => {
		expect(motionIsOff("full")).toBe(false);
		expect(motionIsOff("reduced")).toBe(true);
		expect(motionIsOff("off")).toBe(true);
	});

	it("mirrors the preference onto the root class", () => {
		applyMotionPreference("full");
		expect(document.documentElement.classList.contains(MOTION_CLASS)).toBe(false);
		applyMotionPreference("reduced");
		expect(document.documentElement.classList.contains(MOTION_CLASS)).toBe(true);
		applyMotionPreference("full");
		expect(document.documentElement.classList.contains(MOTION_CLASS)).toBe(false);
	});
});
