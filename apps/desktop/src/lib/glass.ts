// Glass pipeline (settings → 外观).
//
// One fixed alpha per scheme, written to --gui-glass-alpha; CSS derives
// the scrim strength and the adaptive text colours from it. There is no
// preset selector any more: it used to trade see-through against blur,
// and with the window no longer borrowing an OS material there is no true
// see-through left to trade — the selector only offered a choice of how
// legible the glass happened to be. Legibility is not a preference, so
// it is derived instead: .gui-glass-adaptive is always on.
//
// Previously persisted ids (musepi-gui-glass, -v3) are ignored rather
// than migrated; there is nothing left to migrate them to.

/** Transparency per scheme (0–1, higher = more see-through). The light
 *  scheme sits lower so a bright translucent glass does not wash out. */
const GLASS_ALPHA = { dark: 0.55, light: 0.38 } as const;

/** Resolve the native window material for the current UI theme: the light
 *  scheme needs the bright vibrancy material — under-window dims the
 *  backdrop, which turns a light translucent glass grey. */
export function glassMaterialStyle(): "light" | "dark" {
	const theme = document.documentElement.dataset.theme;
	return theme === "light" ? "light" : "dark";
}

/** Write the fixed alpha and turn the adaptive-contrast class on. The
 *  window-transparency toggle strips the class when the user turns panes
 *  opaque, which is the one path that legitimately drops it. */
export function applyGlass(): void {
	const alpha = glassMaterialStyle() === "light" ? GLASS_ALPHA.light : GLASS_ALPHA.dark;
	const root = document.documentElement;
	root.style.setProperty("--gui-glass-alpha", String(alpha));
	root.classList.add("gui-glass-adaptive");
}

export type GlassMaterialStyle = "light" | "dark";

/** Glass tint for every liquid-glass pane (settings → 外观 → 玻璃底色). The
 *  material always keeps its frost, edge and lift; this decides whether the
 *  panes also lay their neutral tint. Default ON, so only an explicit "0"
 *  turns it off. The composer-era key is still read once for upgrades. */
export const GLASS_TINT_KEY = "musepi-gui-glass-tint";
const LEGACY_COMPOSER_TINT_KEY = "musepi-gui-composer-tint";

/** Read the persisted choice (new key first, then the composer-era fallback). */
export function readGlassTint(): boolean {
	try {
		const stored = localStorage.getItem(GLASS_TINT_KEY) ?? localStorage.getItem(LEGACY_COMPOSER_TINT_KEY);
		return stored !== "0";
	} catch {
		return true;
	}
}

/** Mirror the tint preference onto the root attribute the stylesheet reads. */
export function applyGlassTint(enabled: boolean): void {
	document.documentElement.dataset.glassTint = enabled ? "on" : "off";
}

/** Persist the choice and apply it; clears the superseded composer-only key. */
export function writeGlassTint(enabled: boolean): void {
	try {
		localStorage.setItem(GLASS_TINT_KEY, enabled ? "1" : "0");
		localStorage.removeItem(LEGACY_COMPOSER_TINT_KEY);
	} catch {
		// storage unavailable
	}
	applyGlassTint(enabled);
}

/**
 * Mirror the glass state onto the native window material (electron shell).
 * Call whenever the transparency toggle, the theme, or the window's
 * electronAPI availability changes; the main process maps the style onto
 * the matching vibrancy material / opaque base color.
 */
export function applyGlassMaterial(enabled: boolean): void {
	const glassApi = (
		window as unknown as { electronAPI?: { setWindowGlass?: (on: boolean, style?: GlassMaterialStyle) => void } }
	).electronAPI;
	void glassApi?.setWindowGlass?.(enabled, glassMaterialStyle());
}
