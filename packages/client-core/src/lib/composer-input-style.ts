import { useSyncExternalStore } from "react";

/** Which base form the composer input opens in:
 *  - `"frame"` (default): always the radius-xl frame; height still
 *    auto-sizes, but the resting floor drops to one row.
 *  - `"pill"`: opens as a radius-full capsule pill and expands to the
 *    frame automatically once the content passes the 1.5-line threshold.
 *  One global appearance preference (not per-bot): workbench and bot
 *  lanes share SessionComposer, so one setting drives both. */
export type ComposerInputStyle = "frame" | "pill";

export const COMPOSER_INPUT_STYLE_KEY = "musepi-gui-composer-input-style";

const CHANGE_EVENT = "musepi-gui-composer-input-style-changed";

/** Read the preference. Absent/junk/non-browser resolves to the frame
 *  default — existing users keep today's shape and its lowered floor. */
export function readComposerInputStyle(): ComposerInputStyle {
	if (typeof localStorage === "undefined") return "frame";
	return localStorage.getItem(COMPOSER_INPUT_STYLE_KEY) === "pill" ? "pill" : "frame";
}

/** Persist the preference and notify every mounted composer + setting page. */
export function writeComposerInputStyle(style: ComposerInputStyle): void {
	if (typeof localStorage === "undefined") return;
	if (style === "frame") localStorage.removeItem(COMPOSER_INPUT_STYLE_KEY);
	else localStorage.setItem(COMPOSER_INPUT_STYLE_KEY, style);
	window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Subscribe to preference changes. Returns a disposer. */
export function subscribeComposerInputStyle(listener: () => void): () => void {
	if (typeof window === "undefined") return () => {};
	window.addEventListener(CHANGE_EVENT, listener);
	return () => window.removeEventListener(CHANGE_EVENT, listener);
}

/** The live input-style preference for a composer (or the settings page). */
export function useComposerInputStyle(): ComposerInputStyle {
	return useSyncExternalStore(subscribeComposerInputStyle, readComposerInputStyle, readComposerInputStyle);
}
