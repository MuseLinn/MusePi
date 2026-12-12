import { useSyncExternalStore } from "react";

/**
 * Sidebar hover-card preference (KiroCrew `chat.quick-reply-card-on-hover`
 * parity): when off, the hover layer is not mounted at all — no hover card,
 * no ArrowRight open. Renderer-local (localStorage), default ON; the
 * companion event wakes same-document readers (the settings toggle and the
 * sidebar live in different subtrees; `storage` events only reach other
 * windows), mirroring lib/session-tabs.
 */
export const HOVER_CARD_ENABLED_KEY = "musepi-gui-hover-card";
export const HOVER_CARD_CHANGED_EVENT = "musepi-gui-hover-card-changed";

export function readHoverCardEnabled(): boolean {
	try {
		return localStorage.getItem(HOVER_CARD_ENABLED_KEY) !== "0";
	} catch {
		return true;
	}
}

export function setHoverCardEnabled(on: boolean): void {
	try {
		localStorage.setItem(HOVER_CARD_ENABLED_KEY, on ? "1" : "0");
	} catch {
		// Storage can be unavailable in embedded or restricted contexts.
	}
	if (typeof window !== "undefined") window.dispatchEvent(new Event(HOVER_CARD_CHANGED_EVENT));
}

function subscribe(onStoreChange: () => void): () => void {
	if (typeof window === "undefined") return () => {};
	window.addEventListener("storage", onStoreChange);
	window.addEventListener(HOVER_CARD_CHANGED_EVENT, onStoreChange);
	return () => {
		window.removeEventListener("storage", onStoreChange);
		window.removeEventListener(HOVER_CARD_CHANGED_EVENT, onStoreChange);
	};
}

/** Live view of the hover-card toggle for same-document readers. */
export function useHoverCardEnabled(): boolean {
	return useSyncExternalStore(subscribe, readHoverCardEnabled, () => true);
}
