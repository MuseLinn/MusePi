/**
 * Client-side theme plugin derivation engine: turns validated declarative
 * `ThemeSeeds` into concrete OKLCH/hex MusePi CSS variables with automatic
 * WCAG AA (>= 4.5:1) text contrast clamping, Strong Contrast overrides,
 * theme-card swatches, and theme JSONC export.
 */
import chromaJs from "chroma-js";
import type {
	ResolvedPluginTheme,
	ResolvedThemeWallpapers,
	ResolvedWallpaperSurface,
	SyntaxTokenRole,
	ThemeLoadError,
	ThemeMode,
	ThemeSeeds,
	ThemeSwatches,
	ThemeSyntaxTokens,
} from "@musepi/pi-utils/ui-theme-schema";

export {
	normalizeAlphaColor,
	normalizeOpaqueHex,
	normalizeSyntaxTokens,
	normalizeThemeMode,
	normalizeThemeSeeds,
	parseThemeJsonc,
	parseWallpaperSpec,
	RESERVED_THEME_IDS,
	RESERVED_THEME_LABELS,
	type ResolvedPluginTheme,
	type ResolvedThemeWallpapers,
	type ResolvedWallpaperSurface,
	SYNTAX_TOKEN_ROLES,
	stripJsoncComments,
	type SyntaxTokenRole,
	type ThemeLoadError,
	type ThemeMode,
	type ThemeSeeds,
	type ThemeSwatches,
	type ThemeSyntaxTokens,
	type ThemeWallpaperSpec,
	type WallpaperRendering,
	type WallpaperSurfaceName,
} from "@musepi/pi-utils/ui-theme-schema";

/** Default opaque fallback seeds per mode (matching MusePi's warm editorial palette). */
export const MODE_DEFAULT_SEEDS: Record<ThemeMode, { background: string; foreground: string; primary: string }> = {
	dark: {
		background: "#181715",
		foreground: "#ede7db",
		primary: "#d9a441",
	},
	light: {
		background: "#faf8f5",
		foreground: "#2b2118",
		primary: "#9e6b1e",
	},
};

/** Every CSS custom property written inline when a plugin theme (or built-in atmosphere) is active. */
export const PLUGIN_THEME_INLINE_VARS = [
	"--bg",
	"--bg-raised",
	"--bg-inset",
	"--bg-overlay",
	"--fg",
	"--fg-muted",
	"--fg-faint",
	"--theme-hue",
	"--theme-l",
	"--theme-c",
	"--theme-hover-l",
	"--theme-fg-l",
	"--theme-accent",
	"--border",
	"--border-strong",
	"--ok",
	"--warn",
	"--err",
	"--theme-link",
	"--theme-home-glow",
	"--theme-sidebar-bg",
	"--theme-card-border",
	"--code-fg-inline",
	"--glass-hairline",
	"--glass-hairline-strong",
] as const;

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function safeOklch(color: string, fallback: [number, number, number]): [number, number, number] {
	try {
		const [l, c, h] = chromaJs(color).oklch();
		return [
			Number.isFinite(l) ? clamp(l, 0, 1) : fallback[0],
			Number.isFinite(c) ? clamp(c, 0, 0.4) : fallback[1],
			Number.isFinite(h) ? h : fallback[2],
		];
	} catch {
		return fallback;
	}
}

function oklchToHex(l: number, c: number, h: number): string {
	const targetL = clamp(l, 0, 1);
	let currentC = clamp(c, 0, 0.4);
	let color = chromaJs.oklch(targetL, currentC, h);
	for (let i = 0; i < 24; i++) {
		const [rl] = color.oklch();
		if (Math.abs(rl - targetL) < 0.015) break;
		currentC = Math.max(0, currentC - 0.015);
		color = chromaJs.oklch(targetL, currentC, h);
	}
	return color.hex();
}

function safeOpaqueColor(value: string | undefined, fallback: string): string {
	if (!value) return fallback;
	try {
		const parsed = chromaJs(value);
		return parsed.alpha() < 0.999 ? fallback : parsed.hex();
	} catch {
		return fallback;
	}
}

function minContrastAgainst(fgHex: string, surfaces: readonly string[]): number {
	let best = Number.POSITIVE_INFINITY;
	for (const surface of surfaces) {
		try {
			const ratio = chromaJs.contrast(fgHex, surface);
			if (ratio < best) best = ratio;
		} catch {
			// skip unparseable surface
		}
	}
	return Number.isFinite(best) ? best : 0;
}

/** Iteratively shift lightness until text achieves >= target contrast against all surfaces. */
function enforceContrast(
	l: number,
	c: number,
	h: number,
	surfaces: readonly string[],
	mode: ThemeMode,
	minRatio: number,
): { hex: string; l: number } {
	let curL = clamp(l, 0.02, 0.99);
	const step = mode === "dark" ? 0.02 : -0.02;
	let hex = oklchToHex(curL, c, h);
	for (let i = 0; i < 45; i++) {
		if (minContrastAgainst(hex, surfaces) >= minRatio) break;
		const nextL = clamp(curL + step, 0.02, 0.99);
		if (nextL === curL) break;
		curL = nextL;
		hex = oklchToHex(curL, c, h);
	}
	return { hex, l: curL };
}

function hexWithAlpha(hex: string, alpha: number): string {
	const a = Math.round(clamp(alpha, 0, 1) * 255)
		.toString(16)
		.padStart(2, "0");
	return `${hex}${a}`;
}

/** Compute concrete preview swatches from theme seeds. */
export function computeThemeSwatches(seeds: ThemeSeeds, mode: ThemeMode): ThemeSwatches {
	const defaults = MODE_DEFAULT_SEEDS[mode];
	const bgHex = safeOpaqueColor(seeds.background, defaults.background);
	const fgHex = safeOpaqueColor(seeds.foreground, defaults.foreground);
	const accentHex = safeOpaqueColor(seeds.primary, defaults.primary);
	const [bl, bc, bh] = safeOklch(bgHex, [mode === "dark" ? 0.2 : 0.98, 0.005, 80]);
	const derivedCard = oklchToHex(mode === "dark" ? bl + 0.045 : Math.min(1, bl + 0.015), bc, bh);
	const cardHex = safeOpaqueColor(seeds.card, derivedCard);
	return { bg: bgHex, card: cardHex, fg: fgHex, accent: accentHex };
}

/**
 * Derive concrete MusePi CSS custom properties from declarative `ThemeSeeds`.
 *
 * All written color values are concrete hex or `oklch(L C H)` literals (never
 * `oklch(var(...))`) so JS readers (`chroma-js`, companion palette, transition
 * veil, canvas consumers) can parse `getComputedStyle` directly.
 */
export function deriveThemeTokensFromSeeds(
	seeds: ThemeSeeds,
	mode: ThemeMode,
	strongContrast = false,
): Record<string, string> {
	const defaults = MODE_DEFAULT_SEEDS[mode];
	const bgHex = safeOpaqueColor(seeds.background, defaults.background);
	const [bgL, bgC, bgH] = safeOklch(bgHex, [mode === "dark" ? 0.2 : 0.98, 0.005, 80]);

	const cardOverride = strongContrast ? (seeds.cardStrong ?? seeds.card) : seeds.card;
	const derivedRaisedL = mode === "dark" ? clamp(bgL + 0.038, 0.05, 0.98) : clamp(bgL + 0.018, 0.05, 1);
	const raisedHex = safeOpaqueColor(cardOverride, oklchToHex(derivedRaisedL, bgC, bgH));
	const insetHex = safeOpaqueColor(
		seeds.inset,
		oklchToHex(mode === "dark" ? clamp(bgL - 0.028, 0.02, 0.95) : clamp(bgL - 0.036, 0.02, 0.95), bgC, bgH),
	);
	const overlayHex = safeOpaqueColor(
		seeds.overlay,
		oklchToHex(mode === "dark" ? clamp(bgL + 0.068, 0.08, 0.99) : clamp(bgL - 0.02, 0.05, 0.98), bgC, bgH),
	);

	const surfaces = [bgHex, raisedHex, insetHex, overlayHex] as const;

	// Text ladder with guaranteed WCAG AA (>= 4.5:1) and strict lightness ordering.
	const rawFgHex = safeOpaqueColor(seeds.foreground, defaults.foreground);
	const [rawFgL, fgC, fgH] = safeOklch(rawFgHex, [mode === "dark" ? 0.93 : 0.25, 0.012, bgH]);
	const fg = enforceContrast(rawFgL, fgC, fgH, surfaces, mode, 4.5);

	const mutedTargetL = mode === "dark" ? Math.min(fg.l - 0.1, fg.l * 0.85) : Math.max(fg.l + 0.16, fg.l * 1.65);
	const muted = enforceContrast(mutedTargetL, fgC * 0.9, fgH, [bgHex, raisedHex], mode, 4.5);

	const faintTargetL = mode === "dark" ? Math.min(muted.l - 0.06, fg.l * 0.75) : Math.max(muted.l + 0.05, muted.l * 1.1);
	const faint = enforceContrast(faintTargetL, fgC * 0.75, fgH, [bgHex, raisedHex], mode, 4.5);

	// Guarantee strict ordering even if clamping pushed muted/faint toward fg.
	let finalMutedL = muted.l;
	let finalFaintL = faint.l;
	if (mode === "dark") {
		if (finalMutedL >= fg.l) finalMutedL = Math.max(0.02, fg.l - 0.01);
		if (finalFaintL >= finalMutedL) finalFaintL = Math.max(0.02, finalMutedL - 0.01);
	} else {
		if (finalMutedL <= fg.l) finalMutedL = Math.min(0.99, fg.l + 0.01);
		if (finalFaintL <= finalMutedL) finalFaintL = Math.min(0.99, finalMutedL + 0.01);
	}

	// Theme-native accent ladder (`data-accent="theme"` reads these numbers directly).
	const primaryHex = safeOpaqueColor(seeds.primary, defaults.primary);
	const [pL, pC, pH] = safeOklch(primaryHex, [mode === "dark" ? 0.75 : 0.58, 0.12, 80]);
	const hoverL = mode === "dark" ? clamp(pL + 0.08, 0.05, 0.98) : clamp(pL - 0.07, 0.05, 0.98);
	let fgInkL: number;
	if (seeds.primaryForeground) {
		const [inkL] = safeOklch(seeds.primaryForeground, [mode === "dark" ? 0.2 : 0.98, 0.02, pH]);
		fgInkL = inkL;
	} else {
		const darkInk = "#17151a";
		const lightInk = "#fdfdfd";
		fgInkL = chromaJs.contrast(darkInk, primaryHex) >= chromaJs.contrast(lightInk, primaryHex) ? 0.2 : 0.985;
	}

	const accentOklch = `oklch(${pL.toFixed(4)} ${pC.toFixed(4)} ${pH.toFixed(2)})`;
	const borderBase =
		(strongContrast ? seeds.borderStrong : seeds.border) ??
		(strongContrast
			? hexWithAlpha(fg.hex, mode === "dark" ? 0.28 : 0.26)
			: hexWithAlpha(fg.hex, mode === "dark" ? 0.13 : 0.12));
	const borderStrong =
		seeds.borderStrong ??
		(strongContrast
			? hexWithAlpha(fg.hex, mode === "dark" ? 0.42 : 0.38)
			: hexWithAlpha(fg.hex, mode === "dark" ? 0.2 : 0.18));

	const defaultGlow = hexWithAlpha(primaryHex, mode === "dark" ? 0.16 : 0.11);
	const homeGlow = seeds.homeGlow ?? defaultGlow;
	const linkColor = seeds.link ?? primaryHex;
	const codeFgInline = seeds.codeForeground ?? primaryHex;
	const sidebarBg = (strongContrast ? seeds.sidebarStrong : seeds.sidebar) ?? bgHex;
	const cardBorder = (strongContrast ? seeds.cardBorderStrong : seeds.cardBorder) ?? borderBase;

	const tokens: Record<string, string> = {
		"--bg": bgHex,
		"--bg-raised": raisedHex,
		"--bg-inset": insetHex,
		"--bg-overlay": overlayHex,
		"--fg": fg.hex,
		"--fg-muted": oklchToHex(finalMutedL, fgC * 0.9, fgH),
		"--fg-faint": oklchToHex(finalFaintL, fgC * 0.75, fgH),
		"--theme-hue": pH.toFixed(2),
		"--theme-l": pL.toFixed(4),
		"--theme-c": pC.toFixed(4),
		"--theme-hover-l": hoverL.toFixed(4),
		"--theme-fg-l": fgInkL.toFixed(4),
		"--theme-accent": accentOklch,
		"--border": borderBase,
		"--border-strong": borderStrong,
		"--theme-link": linkColor,
		"--theme-home-glow": homeGlow,
		"--theme-sidebar-bg": sidebarBg,
		"--theme-card-border": cardBorder,
		"--code-fg-inline": codeFgInline,
		"--glass-hairline": strongContrast ? hexWithAlpha(fg.hex, 0.3) : hexWithAlpha(fg.hex, 0.18),
		"--glass-hairline-strong": strongContrast ? hexWithAlpha(fg.hex, 0.44) : hexWithAlpha(fg.hex, 0.3),
	};

	if (seeds.success) tokens["--ok"] = seeds.success;
	if (seeds.warning) tokens["--warn"] = seeds.warning;
	if (seeds.error) tokens["--err"] = seeds.error;
	return tokens;
}

/** Build a clean, portable MusePi/Antigravity-compatible JSONC theme document for export. */
export function buildExportableThemeJson(opts: {
	id: string;
	label: string;
	mode: ThemeMode;
	seeds: ThemeSeeds;
	syntax?: Partial<Record<SyntaxTokenRole, string>> & { codeBg?: string; codeFg?: string };
	description?: string;
}): string {
	const payload: Record<string, unknown> = {
		id: opts.id,
		label: opts.label,
		mode: opts.mode,
		...(opts.description ? { description: opts.description } : {}),
		seeds: opts.seeds,
		...(opts.syntax && Object.keys(opts.syntax).length > 0 ? { syntax: opts.syntax } : {}),
	};
	return `${JSON.stringify(payload, null, 2)}\n`;
}

/** Convenience helper to check if a resolved theme carries any wallpaper surface. */
export function hasThemeWallpapers(
	wallpapers: ResolvedThemeWallpapers | undefined,
): wallpapers is ResolvedThemeWallpapers {
	if (!wallpapers) return false;
	return Boolean(wallpapers.home || wallpapers.chat || wallpapers.chatColumn);
}

/** Count active wallpaper surfaces on a theme for UI badges. */
export function countThemeWallpapers(wallpapers: ResolvedThemeWallpapers | undefined): number {
	if (!wallpapers) return 0;
	let count = 0;
	if (wallpapers.home) count++;
	if (wallpapers.chat) count++;
	if (wallpapers.chatColumn) count++;
	return count;
}

/** Narrow check for whether a wallpaper surface is usable. */
export function isWallpaperSurface(value: ResolvedWallpaperSurface | undefined): value is ResolvedWallpaperSurface {
	return Boolean(value?.dataUrl);
}
