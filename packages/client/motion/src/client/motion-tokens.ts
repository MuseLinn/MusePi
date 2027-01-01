/**
 * The one-take motion pair, read from the CSS tokens so WAAPI animations and
 * stylesheet transitions cannot drift apart.
 *
 * Web Animations cannot resolve a CSS custom property in its options, so the
 * values are read once per call; the fallback is the documented pair, used on
 * hosts without styles (tests, plain DOM fixtures).
 */
export interface OneTakeMotion {
	durationMs: number;
	easing: string;
}

const FALLBACK: OneTakeMotion = { durationMs: 280, easing: "cubic-bezier(0.2, 0, 0.2, 1)" };

/** Parse a CSS `<time>` value (`280ms`, `.28s`, `0.3s`) into milliseconds.
 *  Production CSS minifiers (Lightning CSS / Bun) rewrite `280ms` → `.28s`,
 *  which naive `Number.parseFloat` misread as `0.28ms` (instant snap). */
export function parseCssDurationMs(raw: string, fallbackMs: number): number {
	const trimmed = raw.trim().toLowerCase();
	if (!trimmed) return fallbackMs;
	const parsed = Number.parseFloat(trimmed);
	if (!Number.isFinite(parsed) || parsed <= 0) return fallbackMs;
	if (trimmed.endsWith("ms")) return parsed;
	if (trimmed.endsWith("s")) return parsed * 1000;
	return parsed;
}

export function oneTakeMotion(): OneTakeMotion {
	if (typeof document === "undefined") return FALLBACK;
	const style = getComputedStyle(document.documentElement);
	return {
		durationMs: parseCssDurationMs(style.getPropertyValue("--duration-one-take"), FALLBACK.durationMs),
		easing: style.getPropertyValue("--ease-one-take").trim() || FALLBACK.easing,
	};
}
/** The exit curve for chrome that leaves; mirrors `--ease-dismiss`. */
export function dismissEasing(): string {
	if (typeof document === "undefined") return "cubic-bezier(0.8, 0, 0.4, 1)";
	return (
		getComputedStyle(document.documentElement).getPropertyValue("--ease-dismiss").trim() ||
		"cubic-bezier(0.8, 0, 0.4, 1)"
	);
}

/** The app's motion kill-switch and the OS preference, in one place. */
export function motionDisabled(): boolean {
	if (typeof document === "undefined") return true;
	if (document.documentElement?.classList?.contains("gui-motion-off")) return true;
	// No matchMedia (non-browser runs) reads as no reduced-motion
	// preference — the dsh convention for absent media sensing.
	return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}
