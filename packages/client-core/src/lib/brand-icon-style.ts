import { useSyncExternalStore } from "react";

/** How brand marks are rendered: theme colour or each brand's own colour. */
export type BrandIconStyle = "mono" | "color";

const STORAGE_KEY = "musepi-gui-brand-icons";
const CHANGE_EVENT = "musepi-gui-brand-icons-changed";

/**
 * Read the preference. Absent, junk and non-browser values resolve to mono.
 *
 * Read straight from storage on every call: it is the snapshot function of a
 * useSyncExternalStore subscription, where a cached copy would keep returning
 * the old value after an external write (a settings pane, a restored profile).
 */
export function readBrandIconStyle(): BrandIconStyle {
	if (typeof localStorage === "undefined") return "mono";
	return localStorage.getItem(STORAGE_KEY) === "color" ? "color" : "mono";
}

/** Persist the preference and notify every mounted consumer. */
export function writeBrandIconStyle(style: BrandIconStyle): void {
	if (typeof localStorage === "undefined") return;
	localStorage.setItem(STORAGE_KEY, style);
	window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Subscribe to preference changes. Returns a disposer. */
export function subscribeBrandIconStyle(listener: () => void): () => void {
	if (typeof window === "undefined") return () => {};
	window.addEventListener(CHANGE_EVENT, listener);
	return () => window.removeEventListener(CHANGE_EVENT, listener);
}

// The preference is a two-value store read by every model row (a catalog list
// can mount a hundred icons in one commit). A useState + effect per row paid
// two renders plus a subscription each just to learn a value that is almost
// always `mono`; useSyncExternalStore reads the snapshot directly and only
// re-renders when the setting flips. No cache layer: the snapshot is a string,
// so identity comparison is exact and a module-level cache would only be able
// to go stale.

/** Subscribe a component to the live brand-icon preference. */
export function useBrandIconStyle(): BrandIconStyle {
	return useSyncExternalStore(subscribeBrandIconStyle, readBrandIconStyle, readBrandIconStyle);
}
