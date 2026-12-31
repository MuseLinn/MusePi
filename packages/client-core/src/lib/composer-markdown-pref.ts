import { useSyncExternalStore } from "react";

/** Settings → 通用 → 输入 → 在输入框中渲染 Markdown. */
export const COMPOSER_MARKDOWN_KEY = "musepi-gui-composer-markdown";

const CHANGE_EVENT = "musepi-gui-composer-markdown-changed";

/** Read the preference. Unset, junk, or a non-browser host resolves to ON —
 *  live formatting is the default composer experience. `"0"` is the only
 *  stored value that turns it off. */
export function readComposerMarkdown(): boolean {
	if (typeof localStorage === "undefined") return true;
	try {
		return localStorage.getItem(COMPOSER_MARKDOWN_KEY) !== "0";
	} catch {
		return true;
	}
}

/** Persist the preference and notify every mounted composer and settings row. */
export function writeComposerMarkdown(enabled: boolean): void {
	if (typeof localStorage === "undefined") return;
	try {
		localStorage.setItem(COMPOSER_MARKDOWN_KEY, enabled ? "1" : "0");
	} catch {
		return;
	}
	if (typeof window !== "undefined") {
		window.dispatchEvent(new Event(CHANGE_EVENT));
	}
}

/** Subscribe to preference changes, including other windows via `storage`. */
export function subscribeComposerMarkdown(listener: () => void): () => void {
	if (typeof window === "undefined") return () => {};
	const onStorage = (event: StorageEvent): void => {
		if (event.key === COMPOSER_MARKDOWN_KEY || event.key === null) listener();
	};
	window.addEventListener(CHANGE_EVENT, listener);
	window.addEventListener("storage", onStorage);
	return () => {
		window.removeEventListener(CHANGE_EVENT, listener);
		window.removeEventListener("storage", onStorage);
	};
}

/** Live Markdown-in-composer preference for the editor and the settings row. */
export function useComposerMarkdown(): boolean {
	return useSyncExternalStore(subscribeComposerMarkdown, readComposerMarkdown, readComposerMarkdown);
}
