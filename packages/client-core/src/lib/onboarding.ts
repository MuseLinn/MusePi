export const DONE_KEY = "musepi-gui-onboarding-done";
export const SPLASH_SEEN_KEY = "musepi-gui-splash-seen";
export const SPLASH_VERSION = "1";
export const PLAY_SPLASH_EVENT = "musepi-play-splash";
export const ONBOARDING_SPOTLIGHT_EVENT = "musepi-onboarding-spotlight";
export const ONBOARDING_TOUR_EVENT = "musepi-onboarding-tour";
export const SETTINGS_TOUR_EVENT = "musepi-settings-tour";

export type OnboardingSpotlightDismissMode = "send" | "click" | "manual";

export interface OnboardingSpotlightDetail {
	/** CSS selector (comma-separated fallbacks allowed) for the live anchor element. */
	selector: string;
	/** Localized concise headline. */
	title: string;
	/** Localized single-sentence action hint. */
	body: string;
	/** How the cue clears automatically once the user completes the gesture. */
	autoDismissOn?: OnboardingSpotlightDismissMode;
	/** Optional auto-hide fallback timeout in ms (0 or omitted = persistent until dismissed). */
	autoHideMs?: number;
	/** Whether to celebrate dismissal with a restrained spark burst on the target. */
	celebrate?: boolean;
}

/** True when the user has never dismissed the primer. */
export function onboardingPending(): boolean {
	try {
		return localStorage.getItem(DONE_KEY) === null;
	} catch {
		return false;
	}
}

/** True when the current procedural splash version has not been shown yet. */
export function splashPending(): boolean {
	try {
		return localStorage.getItem(SPLASH_SEEN_KEY) !== SPLASH_VERSION;
	} catch {
		return false;
	}
}

/** Persist that the current splash version has played or been skipped. */
export function markSplashSeen(): void {
	try {
		localStorage.setItem(SPLASH_SEEN_KEY, SPLASH_VERSION);
	} catch {
		// ignore storage quota/privacy failures
	}
}

/** Dispatch a single-step non-blocking contextual spotlight cue onto a live element. */
export function showOnboardingSpotlight(detail: OnboardingSpotlightDetail): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent<OnboardingSpotlightDetail>(ONBOARDING_SPOTLIGHT_EVENT, { detail }));
}

/** Dispatch a multi-step non-blocking transparent guided tour across live UI elements. */
export function showOnboardingTour(steps: readonly OnboardingSpotlightDetail[]): void {
	if (typeof window === "undefined" || steps.length === 0) return;
	window.dispatchEvent(
		new CustomEvent<readonly OnboardingSpotlightDetail[]>(ONBOARDING_TOUR_EVENT, { detail: steps }),
	);
}
