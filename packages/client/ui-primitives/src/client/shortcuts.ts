/**
 * Shortcut labels, and the platform they need.
 *
 * Split out of `apps/desktop` because a plugin (`ui-settings-shortcuts`) renders
 * the shortcut list, and its labels must be the SAME ones the rest of the UI
 * uses — a plugin with its own copy of `⌘ → Ctrl` would drift from the host the
 * moment either changed.
 *
 * The platform arrives through a setter instead of an import: the desktop shell
 * knows it (`window.electronAPI.platform`), a plain browser and the web build do
 * not, and a package must not reach into the app to find out. A package that
 * imported `lib/electron` would drag the whole Electron bridge into every host
 * that renders a shortcut, including ones with no Electron at all.
 */

let platform = "";

/**
 * Declare the platform this host runs on: `"darwin"`, `"win32"`, `"linux"`, or
 * `""` outside a desktop shell (which is treated as "not macOS" — the Ctrl form
 * is the safe label there).
 */
export function setShortcutPlatform(next: string): void {
	platform = next.toLowerCase();
}

/** The platform this host declared, or "" when it declared none. */
export function shortcutPlatform(): string {
	return platform;
}

export function isMac(): boolean {
	return platform === "darwin";
}

/** Primary modifier label: ⌘ on macOS, Ctrl elsewhere. */
export function modLabel(): string {
	return isMac() ? "⌘" : "Ctrl";
}

/**
 * Render a shortcut for the current platform. Pass the macOS form
 * ("⌘N", "⌘⇧E", "⌥⇧F") — on macOS it renders as-is; elsewhere the
 * symbols map to Ctrl/Shift/Alt. Plain letters and non-modifier keys
 * pass through unchanged.
 */
export function shortcutLabel(keys: string): string {
	if (isMac()) return keys;
	return keys.replace("⌘", "Ctrl+").replace("⇧", "Shift+").replace("⌥", "Alt+").replace(/\+$/, "");
}
