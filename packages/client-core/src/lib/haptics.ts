/**
 * Light vibration for key interactions in the Capacitor shell.
 *
 * Calls `navigator.vibrate()` when available (Android WebView, some mobile
 * browsers). Desktop web and reduced-motion users skip silently. The API is
 * best-effort — no permission prompt, no error surfaced.
 */

/** Reduced-motion opt-out (vibration is a physical sensation, not motion,
 *  but the conservative choice matches the mobile design doc principle of
 *  "skip all non-essential sensory feedback when prefers-reduced-motion"). */
function prefersReducedMotion(): boolean {
	try {
		return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	} catch {
		return false;
	}
}

/** Trigger a single vibration pulse or a pattern. Desktop web and
 *  reduced-motion no-op silently. */
export function haptic(pattern: number | readonly number[]): void {
	if (prefersReducedMotion()) return;
	try {
		// HarmonyOS shell rung first: ArkWeb exposes `navigator.vibrate`
		// but does not drive the system vibrator with it, while the native
		// bridge does. A pattern collapses to its ON segments' total.
		const harmony = (window as unknown as { harmonyNative?: { vibrate?: (ms: number) => void } }).harmonyNative;
		if (typeof harmony?.vibrate === "function") {
			const ms: number = Array.isArray(pattern)
				? (pattern as readonly number[]).reduce((sum, v, i) => (i % 2 === 0 ? sum + v : sum), 0)
				: (pattern as number);
			harmony.vibrate(Math.min(500, Math.max(1, Math.round(ms))));
			return;
		}
		if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
			navigator.vibrate(pattern as number | number[]);
		}
	} catch {
		// API unavailable (iOS Safari, permission-blocked) — silent.
	}
}
