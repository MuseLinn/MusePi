// Glass pipeline (settings → 外观).
import { refreshFlattenedRootColorTokens } from "@musepi/client-core/src/lib/theme";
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
function glassMaterialStyle(): "light" | "dark" {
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
	refreshFlattenedRootColorTokens();
}

type GlassMaterialStyle = "light" | "dark";

export interface TitleBarOverlayColors {
	/** Native titleBarOverlay background (`#00000000` when transparent/glass so
	 *  the painted header shows through; opaque theme hex when panes are solid). */
	color: string;
	/** Native min/max/close glyph color (`#rrggbb`), derived from `--color-text-muted`. */
	symbolColor: string;
	/** Resolved opaque theme base (`#rrggbb`) for Electron window backgroundColor
	 *  when transparency is disabled. */
	surfaceColor?: string;
}

const OVERLAY_SYMBOL_DEFAULT: Record<GlassMaterialStyle, string> = {
	dark: "#c8c4bc",
	light: "#5c574f",
};
const OVERLAY_SURFACE_DEFAULT: Record<GlassMaterialStyle, string> = {
	dark: "#0d0d0f",
	light: "#f6f6f4",
};

let colorProbeCtx: CanvasRenderingContext2D | null = null;
let lastAppliedGlassKey: string | null = null;

function toHex2(n: number): string {
	return Math.max(0, Math.min(255, Math.round(n)))
		.toString(16)
		.padStart(2, "0");
}

function rgbToHex(r: number, g: number, b: number): string {
	return `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`;
}

/** Resolve any computed CSS color (including oklch / color-mix) to RGBA bytes
 *  via a reused 1px canvas. Returns null for empty, invalid, or fully clear values. */
function parseCssColorRgba(raw: string): [number, number, number, number] | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	if (!colorProbeCtx) {
		try {
			const canvas = document.createElement("canvas");
			canvas.width = 1;
			canvas.height = 1;
			colorProbeCtx = canvas.getContext("2d");
		} catch {
			return null;
		}
	}
	const ctx = colorProbeCtx;
	if (!ctx) return null;
	try {
		ctx.clearRect(0, 0, 1, 1);
		ctx.fillStyle = "rgba(0, 0, 0, 0)";
		ctx.fillStyle = trimmed;
		ctx.fillRect(0, 0, 1, 1);
		const d = ctx.getImageData(0, 0, 1, 1).data;
		if (d[3] === 0) return null;
		return [d[0], d[1], d[2], d[3]];
	} catch {
		return null;
	}
}

/** Composite a possibly translucent foreground over an opaque background so
 *  native Electron caption glyphs keep their rendered hue and contrast. */
function blendOver(
	fg: [number, number, number, number],
	bg: [number, number, number, number] | null,
): [number, number, number] {
	if (fg[3] >= 255 || !bg) return [fg[0], fg[1], fg[2]];
	const a = fg[3] / 255;
	return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
}

/** Derive native `titleBarOverlay` colors from the active theme's computed tokens. */
export function resolveTitleBarOverlayColors(enabled: boolean, style = glassMaterialStyle()): TitleBarOverlayColors {
	if (typeof getComputedStyle !== "function") {
		return {
			color: enabled ? "#00000000" : OVERLAY_SURFACE_DEFAULT[style],
			symbolColor: OVERLAY_SYMBOL_DEFAULT[style],
			surfaceColor: OVERLAY_SURFACE_DEFAULT[style],
		};
	}
	const cs = getComputedStyle(document.documentElement);
	const rawBg =
		parseCssColorRgba(cs.getPropertyValue("--theme-sidebar-bg")) ?? parseCssColorRgba(cs.getPropertyValue("--bg"));
	const surfaceRgba = rawBg && rawBg[3] >= 255 ? rawBg : parseCssColorRgba(cs.getPropertyValue("--bg"));
	const surfaceColor = surfaceRgba
		? rgbToHex(surfaceRgba[0], surfaceRgba[1], surfaceRgba[2])
		: OVERLAY_SURFACE_DEFAULT[style];
	const rawSymbol =
		parseCssColorRgba(cs.getPropertyValue("--color-text-muted")) ??
		parseCssColorRgba(cs.getPropertyValue("--fg-muted")) ??
		parseCssColorRgba(cs.getPropertyValue("--color-text"));
	const symbolColor = rawSymbol ? rgbToHex(...blendOver(rawSymbol, surfaceRgba)) : OVERLAY_SYMBOL_DEFAULT[style];
	return {
		color: enabled ? "#00000000" : surfaceColor,
		symbolColor,
		surfaceColor,
	};
}

/** Glass tint for every liquid-glass pane (settings → 外观 → 玻璃底色). The
 *  material always keeps its frost, edge and lift; this decides whether the
 *  panes also lay their neutral tint. Default ON, so only an explicit "0"
 *  turns it off. The composer-era key is still read once for upgrades. */
const GLASS_TINT_KEY = "musepi-gui-glass-tint";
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
 * Mirror the glass state and active theme palette onto the native window
 * material and `titleBarOverlay` (electron shell). Deduplicates identical
 * states so theme attribute observers never spam IPC.
 */
export function applyGlassMaterial(enabled: boolean): void {
	const style = glassMaterialStyle();
	const overlay = resolveTitleBarOverlayColors(enabled, style);
	const key = `${enabled ? 1 : 0}|${style}|${overlay.color}|${overlay.symbolColor}|${overlay.surfaceColor ?? ""}`;
	if (key === lastAppliedGlassKey) return;
	const glassApi = (
		window as unknown as {
			electronAPI?: {
				setWindowGlass?: (on: boolean, style?: GlassMaterialStyle, overlay?: TitleBarOverlayColors) => void;
			};
		}
	).electronAPI;
	if (!glassApi?.setWindowGlass) return;
	lastAppliedGlassKey = key;
	void glassApi.setWindowGlass(enabled, style, overlay);
}
