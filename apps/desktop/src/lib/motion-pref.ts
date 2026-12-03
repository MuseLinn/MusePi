/**
 * The app's motion preference, in one place.
 *
 * Three surfaces read this and each used to decide it itself: the shell's
 * startup pass, the companion bubble window, and every mounted avatar. Two of
 * them checked `=== "off"`, which made the `reduced` step behave exactly like
 * `full` — the setting's own copy promises that decorative loops stop, so the
 * root class has to follow "not full", not one literal.
 *
 * The value is read from storage and mirrored onto `html.gui-motion-off`
 * because the CSS already gates on that class; anything that wants to know the
 * preference should read the class (through {@link motionIsOff}) so a live
 * switch reaches it without a second subscription.
 */
const MOTION_KEY = "musepi-gui-motion";
export const MOTION_CLASS = "gui-motion-off";

export type MotionPreference = "full" | "reduced" | "off";

/** The stored preference, defaulting to `full` when absent or unreadable. */
export function readMotionPreference(): MotionPreference {
	try {
		const value = localStorage.getItem(MOTION_KEY);
		return value === "reduced" || value === "off" ? value : "full";
	} catch {
		return "full";
	}
}

/** Whether decorative motion is off — `reduced` included. */
export function motionIsOff(preference: MotionPreference = readMotionPreference()): boolean {
	return preference !== "full";
}

/** Apply the preference to the root element (and keep storage in step). */
export function applyMotionPreference(preference: MotionPreference): void {
	try {
		localStorage.setItem(MOTION_KEY, preference);
	} catch {
		// storage unavailable — the class still applies for this window
	}
	if (typeof document !== "undefined") {
		document.documentElement.classList.toggle(MOTION_CLASS, motionIsOff(preference));
	}
}

/** Whether the root currently carries the off class. */
export function rootMotionIsOff(): boolean {
	return typeof document !== "undefined" && document.documentElement.classList.contains(MOTION_CLASS);
}
