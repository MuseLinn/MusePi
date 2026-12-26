/**
 * Surface palette pushed from the WebView shell (`harmonyNative.setThemePalette`)
 * so native chrome (root window, side rail, session pane, and native settings)
 * fuses seamlessly with the active web theme and survives cold launch.
 */
export interface HarmonyThemeSurfacePalette {
	dark: boolean;
	bg: string;
	sidebar: string;
	card: string;
	fg: string;
	muted: string;
	accent: string;
	border: string;
}

interface ThemeSurfacePaletteInput {
	dark?: boolean;
	bg?: string;
	sidebar?: string;
	card?: string;
	fg?: string;
	muted?: string;
	accent?: string;
	border?: string;
}

export const THEME_PALETTE_PREF_KEY: string = 'themePalette';

const THEME_HEX_PATTERN: RegExp = /^#[0-9a-fA-F]{6}$/;

/** Strictly validate a 6-digit `#RRGGBB` hex color string. */
export function isValidThemeHex(raw: string): boolean {
	return THEME_HEX_PATTERN.test(raw.trim());
}

function normalizeThemeHex(raw: string | undefined): string | null {
	if (typeof raw !== 'string') {
		return null;
	}
	const trimmed = raw.trim();
	if (!THEME_HEX_PATTERN.test(trimmed)) {
		return null;
	}
	return trimmed.toUpperCase();
}

/**
 * Parse and strictly validate a JSON-encoded `HarmonyThemeSurfacePalette`.
 * Returns `null` when unset, malformed, or when any field fails validation.
 */
export function parseThemeSurfacePalette(raw: string): HarmonyThemeSurfacePalette | null {
	const trimmed = raw.trim();
	if (trimmed === '') {
		return null;
	}
	try {
		const parsed = JSON.parse(trimmed) as ThemeSurfacePaletteInput;
		if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return null;
		}
		if (typeof parsed.dark !== 'boolean') {
			return null;
		}
		const bg = normalizeThemeHex(parsed.bg);
		const sidebar = normalizeThemeHex(parsed.sidebar);
		const card = normalizeThemeHex(parsed.card);
		const fg = normalizeThemeHex(parsed.fg);
		const muted = normalizeThemeHex(parsed.muted);
		const accent = normalizeThemeHex(parsed.accent);
		const border = normalizeThemeHex(parsed.border);
		if (bg === null || sidebar === null || card === null || fg === null
			|| muted === null || accent === null || border === null) {
			return null;
		}
		return {
			dark: parsed.dark,
			bg: bg,
			sidebar: sidebar,
			card: card,
			fg: fg,
			muted: muted,
			accent: accent,
			border: border,
		};
	} catch (_e) {
		return null;
	}
}

/** Return the palette only when its polarity matches the active scheme. */
export function activeThemePalette(
	palette: HarmonyThemeSurfacePalette | null,
	dark: boolean,
): HarmonyThemeSurfacePalette | null {
	if (palette === null) {
		return null;
	}
	return palette.dark === dark ? palette : null;
}

/** Structural equality check to avoid redundant state updates and disk flushes. */
export function isSameThemePalette(
	a: HarmonyThemeSurfacePalette | null,
	b: HarmonyThemeSurfacePalette | null,
): boolean {
	if (a === b) {
		return true;
	}
	if (a === null || b === null) {
		return false;
	}
	return a.dark === b.dark
		&& a.bg === b.bg
		&& a.sidebar === b.sidebar
		&& a.card === b.card
		&& a.fg === b.fg
		&& a.muted === b.muted
		&& a.accent === b.accent
		&& a.border === b.border;
}

/** Convert `#RRGGBB` + alpha (0..1) into ArkUI `#AARRGGBB`. */
export function themeHexWithAlpha(hex: string, alpha: number): string {
	const normalized = normalizeThemeHex(hex);
	if (normalized === null) {
		return hex;
	}
	const clamped = Math.min(1, Math.max(0, alpha));
	const aa = Math.round(clamped * 255).toString(16).padStart(2, '0').toUpperCase();
	return `#${aa}${normalized.slice(1)}`;
}

/** Blend two `#RRGGBB` colors linearly (`ratio` in 0..1 toward `targetHex`). */
export function shiftThemeHex(baseHex: string, targetHex: string, ratio: number): string {
	const base = normalizeThemeHex(baseHex);
	const target = normalizeThemeHex(targetHex);
	if (base === null || target === null) {
		return baseHex;
	}
	const t = Math.min(1, Math.max(0, ratio));
	const r1 = parseInt(base.slice(1, 3), 16);
	const g1 = parseInt(base.slice(3, 5), 16);
	const b1 = parseInt(base.slice(5, 7), 16);
	const r2 = parseInt(target.slice(1, 3), 16);
	const g2 = parseInt(target.slice(3, 5), 16);
	const b2 = parseInt(target.slice(5, 7), 16);
	const r = Math.round(r1 + (r2 - r1) * t).toString(16).padStart(2, '0').toUpperCase();
	const g = Math.round(g1 + (g2 - g1) * t).toString(16).padStart(2, '0').toUpperCase();
	const b = Math.round(b1 + (b2 - b1) * t).toString(16).padStart(2, '0').toUpperCase();
	return `#${r}${g}${b}`;
}
