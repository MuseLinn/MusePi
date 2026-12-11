import chromaJs from "chroma-js";
import { Monitor, Moon, Palette, Sun } from "lucide";
import type { IconInput } from "morphicons";
import { defineMorphIcon } from "morphicons/element";
import { useSyncExternalStore } from "react";
import { readVersioned, readVersionedOneOf, type VersionedKey, writeVersioned } from "./storage-keys";

export type SystemTheme = "light" | "dark";
export type ThemePreference = "system" | "light" | "dark";
/** Accent axis — orthogonal to the scheme, like opencode's data-theme ×
 *  data-color-scheme split. Each preset carries its own light/dark pair and
 *  an accent foreground derived from the scheme (never a fixed color).
 *  "theme" (the fresh-install default) resolves the accent from the ACTIVE
 *  `data-ui-theme` hue registry in tokens.css, so every color theme supplies
 *  its own accent instead of inheriting one global brand gold; the explicit
 *  presets and "custom" remain user overrides on top of it. */
export type AccentPreference = "theme" | "brand" | "mono" | "ocean" | "jade" | "custom";

/** Client-local appearance keys. `musepi.<area>.v1` is the current spelling;
 *  the `omp-collab-*` names are the pre-rename ones, migrated on first read. */
export const THEME_KEY: VersionedKey = { key: "musepi.theme.preference.v1", legacy: ["omp-collab-theme"] };
export const ACCENT_KEY: VersionedKey = { key: "musepi.theme.accent.v1", legacy: ["omp-collab-accent"] };
export const CUSTOM_ACCENT_KEY: VersionedKey = {
	key: "musepi.theme.accent-custom.v1",
	legacy: ["omp-collab-accent-custom"],
};
const DARK_SCHEME_QUERY = "(prefers-color-scheme: dark)";

/**
 * Authoritative system scheme reported by a native shell. ArkWeb only tracks
 * the OS while `.darkMode(WebDarkMode.Auto)` is set, and Capacitor WebViews
 * sometimes freeze `prefers-color-scheme` at their boot value. When a native
 * shell pushes its colour mode, use it instead of the media query so
 * "follow system" really follows the system. `null` = no native report.
 */
let nativeColorMode: SystemTheme | null = null;

/** Update the native system scheme. Only affects the "system" preference. */
export function setNativeColorMode(mode: SystemTheme | null): void {
	if (nativeColorMode === mode) return;
	nativeColorMode = mode;
	if (preference === "system") {
		applyResolvedTheme();
		emit();
	}
}

function readStoredPreference(): ThemePreference {
	return readVersionedOneOf(THEME_KEY, ["light", "dark", "system"] as const) ?? "system";
}

function getSystemTheme(): SystemTheme {
	if (nativeColorMode !== null) return nativeColorMode;
	if (typeof window === "undefined") return "dark";
	// dsh ui-theme alignment: a missing matchMedia (non-browser runs, exotic
	// WebViews) is NO system signal, not a crash — `system` resolves to
	// light there (their service holds `media` as undefined and its
	// snapshot resolves `media?.matches === true ? dark : light`).
	return window.matchMedia?.(DARK_SCHEME_QUERY).matches ? "dark" : "light";
}

// Module-level store shared by the toggle (writer) and any reader so an explicit
// override and the system default resolve through one source.
let preference: ThemePreference = readStoredPreference();
let resolved: SystemTheme = preference === "system" ? getSystemTheme() : preference;
const listeners = new Set<() => void>();

/* ── UI theme axis: separate LIGHT and DARK theme picks (openchamber /
 *    opencode parity). Orthogonal to the scheme and the accent: the active
 *    `data-ui-theme` id is resolved per scheme, and tokens.css scopes each
 *    preset's overrides under [data-theme="light"|"dark"]. "default" is the
 *    base scheme palette (no overrides). Declared before applyResolvedTheme
 *    so the module-init apply call sees initialized state (no TDZ). ── */

export type UiThemeId =
	| "default"
	| "warm"
	| "cool"
	| "midnight"
	| "graphite"
	| "anthro"
	| "openchamber"
	| "catppuccin"
	| "nord"
	| "tokyonight"
	| "aura"
	| "ayu"
	| "dracula"
	| "gruvbox"
	| "kanagawa"
	| "monokai"
	| "solarized"
	| "vesper";

const PAIRED: ReadonlyArray<{ id: UiThemeId; label: string }> = [
	{ id: "anthro", label: "Anthropic" },
	{ id: "openchamber", label: "OpenChamber" },
	{ id: "catppuccin", label: "Catppuccin" },
	{ id: "nord", label: "Nord" },
	{ id: "tokyonight", label: "Tokyo Night" },
	{ id: "aura", label: "Aura" },
	{ id: "ayu", label: "Ayu" },
	{ id: "dracula", label: "Dracula" },
	{ id: "gruvbox", label: "Gruvbox" },
	{ id: "kanagawa", label: "Kanagawa" },
	{ id: "monokai", label: "Monokai" },
	{ id: "solarized", label: "Solarized" },
	{ id: "vesper", label: "Vesper" },
];

export const LIGHT_THEME_PRESETS: ReadonlyArray<{ id: UiThemeId; label: string }> = [
	{ id: "default", label: "Default" },
	{ id: "warm", label: "Warm" },
	{ id: "cool", label: "Cool" },
	...PAIRED,
];

export const DARK_THEME_PRESETS: ReadonlyArray<{ id: UiThemeId; label: string }> = [
	{ id: "default", label: "Default" },
	{ id: "midnight", label: "Midnight" },
	{ id: "graphite", label: "Graphite" },
	...PAIRED,
];

/** Themes with BOTH a light and a dark variant — available in unified mode,
 *  where one pick drives both schemes (each variant has its own token block
 *  in tokens.css, so following-system switches apply the right one). */
export const UNIFIED_THEME_PRESETS: ReadonlyArray<{ id: UiThemeId; label: string }> = [
	{ id: "default", label: "Default" },
	...PAIRED,
];

const LIGHT_THEME_STORAGE_KEY: VersionedKey = {
	key: "musepi.theme.ui-light.v1",
	legacy: ["omp-collab-ui-theme-light"],
};
const DARK_THEME_STORAGE_KEY: VersionedKey = {
	key: "musepi.theme.ui-dark.v1",
	legacy: ["omp-collab-ui-theme-dark"],
};
/** Unified-mode state: "1" = one theme drives both schemes; otherwise the
 *  separate light/dark picks apply. */
const UNIFIED_MODE_KEY: VersionedKey = {
	key: "musepi.theme.ui-unified-mode.v1",
	legacy: ["omp-collab-ui-theme-unified-mode"],
};
const UNIFIED_THEME_KEY: VersionedKey = {
	key: "musepi.theme.ui-unified.v1",
	legacy: ["omp-collab-ui-theme-unified"],
};

function readStoredUiTheme(spec: VersionedKey, presets: ReadonlyArray<{ id: UiThemeId; label: string }>): UiThemeId {
	const stored = readVersionedOneOf(
		spec,
		presets.map(p => p.id),
	);
	return stored ?? "default";
}

let lightThemeId: UiThemeId = readStoredUiTheme(LIGHT_THEME_STORAGE_KEY, LIGHT_THEME_PRESETS);
let darkThemeId: UiThemeId = readStoredUiTheme(DARK_THEME_STORAGE_KEY, DARK_THEME_PRESETS);
let unifiedMode: boolean = readStoredFlag(UNIFIED_MODE_KEY);
let unifiedThemeId: UiThemeId = readStoredUiTheme(UNIFIED_THEME_KEY, UNIFIED_THEME_PRESETS);
const uiThemeListeners = new Set<() => void>();

function readStoredFlag(spec: VersionedKey): boolean {
	return readVersioned(spec) === "1";
}

/** Mirror the scheme-resolved theme pick onto `data-ui-theme`. Unified mode
 *  resolves one theme id that has both variants; separate mode picks per
 *  scheme (light/dark stores). */
function applyUiTheme(): void {
	if (typeof document === "undefined") return;
	const id = unifiedMode ? unifiedThemeId : resolved === "light" ? lightThemeId : darkThemeId;
	document.documentElement.dataset.uiTheme = id;
	// A follow-theme accent is resolved from --theme-hue / --theme-l etc. on
	// the ROOT element. Changing the color theme (or the scheme, via
	// applyResolvedTheme) must re-materialize those inline tokens.
	applyAccent();
}

function emitUiTheme(): void {
	for (const listener of uiThemeListeners) listener();
}

function subscribeUiTheme(callback: () => void): () => void {
	uiThemeListeners.add(callback);
	return () => uiThemeListeners.delete(callback);
}

function setUiThemeId(next: UiThemeId, spec: VersionedKey, store: (v: UiThemeId) => void): void {
	store(next);
	writeVersioned(spec, next);
	applyUiTheme();
	emitUiTheme();
}

/** Reader + writer for the theme axis: separate light/dark picks, plus the
 *  unified mode (one theme across both schemes) and its pick. */
export function useUiThemePreferences(): {
	lightThemeId: UiThemeId;
	darkThemeId: UiThemeId;
	setLightTheme: (next: UiThemeId) => void;
	setDarkTheme: (next: UiThemeId) => void;
	unifiedMode: boolean;
	unifiedThemeId: UiThemeId;
	setUnifiedMode: (next: boolean) => void;
	setUnifiedTheme: (next: UiThemeId) => void;
} {
	const light = useSyncExternalStore(
		subscribeUiTheme,
		() => lightThemeId,
		() => "default" as UiThemeId,
	);
	const dark = useSyncExternalStore(
		subscribeUiTheme,
		() => darkThemeId,
		() => "default" as UiThemeId,
	);
	const unified = useSyncExternalStore(
		subscribeUiTheme,
		() => unifiedMode,
		() => false,
	);
	const unifiedId = useSyncExternalStore(
		subscribeUiTheme,
		() => unifiedThemeId,
		() => "default" as UiThemeId,
	);
	return {
		lightThemeId: light,
		darkThemeId: dark,
		setLightTheme: next => setUiThemeId(next, LIGHT_THEME_STORAGE_KEY, v => (lightThemeId = v)),
		setDarkTheme: next => setUiThemeId(next, DARK_THEME_STORAGE_KEY, v => (darkThemeId = v)),
		unifiedMode: unified,
		unifiedThemeId: unifiedId,
		setUnifiedMode: next => {
			unifiedMode = next;
			writeVersioned(UNIFIED_MODE_KEY, next ? "1" : "0");
			applyUiTheme();
			emitUiTheme();
		},
		setUnifiedTheme: next => setUiThemeId(next, UNIFIED_THEME_KEY, v => (unifiedThemeId = v)),
	};
}

function emit(): void {
	for (const listener of listeners) listener();
}

function applyResolvedTheme(): void {
	resolved = preference === "system" ? getSystemTheme() : preference;
	if (typeof document !== "undefined") {
		// data-theme is the legacy knob (peer-client peer), data-color-scheme the
		// v2 orthogonal axis (kimi-code web naming) — keep both in sync.
		document.documentElement.dataset.theme = resolved;
		document.documentElement.dataset.colorScheme = resolved;
		document.documentElement.style.colorScheme = resolved;
		applyUiTheme();
		// Custom-accent companions (hover direction, readability) are
		// scheme-derived — re-derive when the scheme flips.
		applyAccent();
	}
}

/** Module init — deferred to the END of the file so every `let` store below
 *  (ui-theme axis, accent axis) is initialized before the first apply
 *  (accessing a later `let` from module scope would throw a TDZ error). */
function initThemeModule(): void {
	if (typeof window === "undefined") return;
	applyResolvedTheme();
	applyAccent();
	// The module-init apply above is the "first paint" — user-initiated
	// flips AFTER this point must show the veil (without this, the FIRST
	// click skipped the overlay entirely).
	themeBooted = true;
	// No media query to hold (see getSystemTheme) → no subscription, the
	// same guard the dsh theme service applies at construction.
	window.matchMedia?.(DARK_SCHEME_QUERY)?.addEventListener("change", () => {
		// System changes only move the needle while following the system.
		if (preference === "system") {
			applyResolvedTheme();
			emit();
		}
	});
}

/**
 * Smooth theme/accent flips via a full-screen overlay + morphing icon
 * (sun↔moon for the scheme, palette for accent): the overlay fades in,
 * the icon morphs, the swap happens under it, then the overlay fades out.
 * A transient `*` color transition on every element was too expensive on
 * M1 (whole-window color tween) — the overlay hides the swap for a
 * fraction of the cost. The module-init apply is skipped.
 */
let themeBooted = false;

/** MorphIcons icon data (lucide IconNodes) keyed by the overlay icon
 *  name — the shapes the veil's icon morphs BETWEEN (shape interpolation,
 *  not a cross-fade of two stacked SVGs). */
const MORPH_ICONS: Record<string, IconInput> = {
	sun: Sun,
	moon: Moon,
	monitor: Monitor,
	palette: Palette,
};

/** Theme-mode icons keyed by preference (monitor = follow system). */
export const THEME_MODE_ICON: Record<ThemePreference, "monitor" | "sun" | "moon"> = {
	system: "monitor",
	light: "sun",
	dark: "moon",
};

/** Picking the already-active theme/accent: no veil, jiggle the caller's
 *  control instead. */
function emitThemeShake(): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new Event("musepi-theme-toggle-shake"));
}

/** CSS var() substitution inserts empty comment tokens between numeric
 * channels (Chromium serializes an oklch with comments between L/C/H).
 * That is valid CSS but chroma-js and canvas consumers cannot parse it.
 * Follow-theme accents are written as concrete inline values, so this is a
 * belt-and-braces guard for CSS-only reads (SSR / before module init). */
function normalizeColorToken(value: string): string {
	return value
		.replace(/\/\*[\s\S]*?\*\//g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function readVar(name: string, fallback: string): string {
	const root = document.documentElement;
	const value = normalizeColorToken(getComputedStyle(root).getPropertyValue(name));
	return value || fallback;
}

/**
 * Predict a CSS variable's computed value for a TARGET theme/accent without
 * repainting: flip the dataset attributes, read computed style, restore —
 * all synchronous in one frame, so no paint ever shows the wrong theme.
 */
/** Restore a dataset attribute captured by a predictor; undefined = delete
 *  (assigning undefined would write the literal string "undefined"). */
function restoreDataset(name: string, prev: string | undefined): void {
	const root = document.documentElement;
	if (prev === undefined) delete root.dataset[name];
	else root.dataset[name] = prev;
}

function predictBg(targetResolved: SystemTheme): string {
	const root = document.documentElement;
	const prevTheme = root.dataset.theme;
	const prevColorScheme = root.dataset.colorScheme;
	const prevUi = root.dataset.uiTheme;
	const targetUi = unifiedMode ? unifiedThemeId : targetResolved === "light" ? lightThemeId : darkThemeId;
	// tokens.css matches the light palette on EITHER data-theme OR
	// data-color-scheme (applyResolvedTheme writes both) — flip both or a
	// stale colorScheme keeps the wrong --bg.
	root.dataset.theme = targetResolved;
	root.dataset.colorScheme = targetResolved;
	root.dataset.uiTheme = targetUi;
	const bg = getComputedStyle(root).getPropertyValue("--bg").trim();
	restoreDataset("theme", prevTheme);
	restoreDataset("colorScheme", prevColorScheme);
	restoreDataset("uiTheme", prevUi);
	return bg || (targetResolved === "dark" ? "#17151a" : "#f5f2ea");
}

function predictAccent(targetAccent: AccentPreference): string {
	const root = document.documentElement;
	const prev = root.dataset.accent;
	// A follow-theme accent materializes its whole family as CONCRETE inline
	// tokens (deriveThemeAccent -> --accent: oklch(...)). Inline declarations
	// outrank every [data-accent] block in tokens.css, so flipping only the
	// dataset while probing would read the CURRENT accent back: leaving
	// `data-accent="theme"` then would predict the theme accent as the target
	// color, the veil icon would keep its old color, and the theme->preset
	// flip would show a color-less morph. Drop the overrides for the probe
	// (same rationale as predictBg flipping both scheme attributes).
	const inlinePrev = ACCENT_INLINE_VARS.map(
		name => [name, root.style.getPropertyValue(name), root.style.getPropertyPriority(name)] as const,
	);
	for (const name of ACCENT_INLINE_VARS) root.style.removeProperty(name);
	root.dataset.accent = targetAccent;
	const value = normalizeColorToken(getComputedStyle(root).getPropertyValue("--accent"));
	for (const [name, inlineValue, priority] of inlinePrev) {
		if (inlineValue) root.style.setProperty(name, inlineValue, priority);
	}
	restoreDataset("accent", prev);
	return value || "#d9a441";
}

type ThemeOverlayOpts = {
	/** Icon shown on the FROM side (defaults to `icon` = no morph). */
	fromIcon?: string;
	/** Veil color when the overlay appears (default: current --bg). */
	fromColor?: string;
	/** Veil color it fades INTO while the swap happens (default: fromColor). */
	toColor?: string;
	/** Accent color for the from-icon (default: current --accent). */
	fromAccent?: string;
	/** Accent color the to-icon morphs into (default: fromAccent). */
	toAccent?: string;
};

/**
 * Smooth theme/accent flips via a full-screen overlay + a MorphIcons icon
 * that SHAPE-MORPHS (Procrustes-optimal rotation + polar-space
 * interpolation, spring physics — the same morphicons.com effect the
 * composer's send/stop icon uses) from the current mode's icon into the
 * target's. The veil fades from the current scheme color to the target
 * scheme color while the morph runs, the swap fires mid-fade, then the
 * veil fades out. Picking the already-active mode skips the veil and
 * emits `musepi-theme-toggle-shake` so the caller's button can jiggle
 * instead. The module-init apply is skipped.
 */
function withColorTransition(fn: () => void, icon: keyof typeof MORPH_ICONS, opts: ThemeOverlayOpts = {}): void {
	const root = typeof document !== "undefined" ? document.documentElement : null;
	if (!root || !themeBooted) {
		fn();
		themeBooted = true;
		return;
	}
	if (root.querySelector(".gui-theme-overlay")) return; // a flip is already running
	const fromIcon = opts.fromIcon && MORPH_ICONS[opts.fromIcon] ? opts.fromIcon : icon;
	const fromColor = opts.fromColor ?? readVar("--bg", "#17151a");
	const toColor = opts.toColor ?? fromColor;
	const fromAccent = opts.fromAccent ?? readVar("--accent", "#d9a441");
	const toAccent = opts.toAccent ?? fromAccent;
	defineMorphIcon(); // idempotent per tag — registers <morph-icon>
	const overlay = document.createElement("div");
	overlay.className = "gui-theme-overlay";
	overlay.setAttribute("role", "presentation");
	overlay.style.setProperty("--overlay-from", fromColor);
	overlay.style.setProperty("--overlay-to", toColor);
	const iconEl = document.createElement("morph-icon");
	iconEl.setAttribute("size", "76");
	iconEl.setAttribute("stroke-width", "1.6");
	iconEl.style.color = fromAccent;
	// Plant the CURRENT icon with no animation; the TARGET morphs in at
	// --morph (shape interpolation, not a cross-fade of two icons).
	iconEl.set(MORPH_ICONS[fromIcon]);
	overlay.appendChild(iconEl);
	document.body.appendChild(overlay);
	requestAnimationFrame(() => overlay.classList.add("gui-theme-overlay--in"));
	setTimeout(() => {
		overlay.classList.add("gui-theme-overlay--morph");
		iconEl.morphTo(MORPH_ICONS[icon], "snappy");
		iconEl.style.color = toAccent; // CSS color transition trails the morph
	}, 200);
	// The swap + veil fade-out must wait for the morph to FINISH — a fixed
	// 340ms teardown cut the spring at ~140ms of travel, leaving the icon
	// half-morphed when the veil vanished. morphicons exposes no completion
	// event/promise (progress is a controlled-seek input, not a live read),
	// so time it from the spring physics: snappy is k=420/c=30 → ζ≈0.73,
	// ωn≈20.5 rad/s, ~1% settle = 5/(ζ·ωn) ≈ 334ms, started at 200ms →
	// ~534ms. 560ms = completion + margin, so the flip fires and the veil
	// fades out only after the icon has fully settled.
	setTimeout(() => {
		fn();
		overlay.classList.remove("gui-theme-overlay--in");
		overlay.classList.add("gui-theme-overlay--out");
		setTimeout(() => overlay.remove(), 260);
	}, 560);
}

export function setThemePreference(next: ThemePreference): void {
	if (next === preference) {
		emitThemeShake();
		return;
	}
	const targetResolved: SystemTheme = next === "system" ? getSystemTheme() : next;
	withColorTransition(
		() => {
			preference = next;
			writeVersioned(THEME_KEY, next);
			applyResolvedTheme();
			// Emit INSIDE the swap callback: the store must read the NEW
			// preference. Emitting outside it (synchronously after
			// withColorTransition returns) broadcasts the OLD value — the
			// toggle buttons then lag one click behind (clicked "light",
			// theme flips, but the button still shows "system").
			emit();
		},
		THEME_MODE_ICON[next],
		{
			fromIcon: THEME_MODE_ICON[preference],
			fromColor: readVar("--bg", "#17151a"),
			toColor: predictBg(targetResolved),
		},
	);
}

function subscribe(callback: () => void): () => void {
	listeners.add(callback);
	return () => listeners.delete(callback);
}

/** Reader for the active resolved theme. Reflects system default and overrides. */
export function useSystemTheme(): SystemTheme {
	return useSyncExternalStore(
		subscribe,
		() => resolved,
		() => "dark" as SystemTheme,
	);
}

/** Reader + writer for the theme preference (powers the toggle). */
export function useThemePreference(): {
	preference: ThemePreference;
	resolved: SystemTheme;
	setPreference: (next: ThemePreference) => void;
} {
	const pref = useSyncExternalStore(
		subscribe,
		() => preference,
		() => "system" as ThemePreference,
	);
	const res = useSyncExternalStore(
		subscribe,
		() => resolved,
		() => "dark" as SystemTheme,
	);
	return { preference: pref, resolved: res, setPreference: setThemePreference };
}

/* ── Accent axis — orthogonal to the scheme; recolours only the accent. ── */

function readStoredAccent(): AccentPreference {
	// No stored preference → FOLLOW THE THEME. Existing installs keep the
	// explicit preset they chose; a missing value used to mean "brand",
	// which pinned every color theme to one global gold.
	return readVersionedOneOf(ACCENT_KEY, ["theme", "brand", "mono", "ocean", "jade", "custom"] as const) ?? "theme";
}

/** Default custom accent = the brand gold, so the picker never opens empty. */
const DEFAULT_CUSTOM_ACCENT = "#d9a441";

function normalizeHex(input: string): string | null {
	const match = /^#?([0-9a-f]{6})$/i.exec(input.trim());
	return match ? `#${match[1]!.toLowerCase()}` : null;
}

function readStoredCustomAccent(): string {
	return normalizeHex(readVersioned(CUSTOM_ACCENT_KEY) ?? "") ?? DEFAULT_CUSTOM_ACCENT;
}

function hexToRgb(hex: string): [number, number, number] {
	const value = Number.parseInt(hex.slice(1), 16);
	return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function rgbToHex(r: number, g: number, b: number): string {
	const clamp = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));
	return `#${[clamp(r), clamp(g), clamp(b)].map(v => v.toString(16).padStart(2, "0")).join("")}`;
}

function withAlphaHex(hex: string, alpha: number): string {
	return `${hex}${Math.round(alpha * 255)
		.toString(16)
		.padStart(2, "0")}`;
}

/** WCAG relative luminance of an sRGB color (0 = black, 1 = white). */
function relativeLuminance(r: number, g: number, b: number): number {
	const channel = (v: number): number => {
		const c = v / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/**
 * Derive the full accent family from a single custom color — in OKLCH via
 * chroma-js, so custom accents follow the same perceptual derivation the
 * hand-tuned presets encode (hover = L±0.07 away from the resting state,
 * foreground picked by contrast, not by a bare luminance flip).
 *
 * Why this matters (chroma.js PoC, 设计板「色彩管线」): the previous sRGB
 * derivation produced accent-fg contrasts as low as 2.2:1 for the brand gold
 * itself and 1.2:1 for pale accents; the OKLCH derivation keeps every tested
 * accent ≥ 4.5:1. Gamut: out-of-sRGB hover targets drop chroma (hue and the
 * lightness intent survive).
 *
 * `muted`/`bd` stay alpha variants (18% / 35%) and the brand-mark gradient
 * keeps its 135° two-stop shape — those were never the problem.
 */
export function deriveCustomAccent(hex: string, scheme: SystemTheme): Record<string, string> {
	const [L, C, H] = chromaJs(hex).oklch();
	// Hover steps ~0.07 along the lightness axis away from the resting state
	// (matches the preset blocks: brand dark 0.75→0.83, ocean light 0.50→0.44).
	// Accents already near-white (L > 0.85, e.g. a user-picked near-mono) step
	// back toward mid-tones instead — same direction the mono preset encodes.
	const step = 0.07;
	let hoverL = L > 0.85 ? L - step : scheme === "dark" ? L + step : L - step;
	hoverL = Math.min(0.98, Math.max(0.02, hoverL));
	// Gamut: reduce chroma until the target lightness survives sRGB clamping
	// (hue and the lightness intent survive; only saturation gives).
	let hover = chromaJs.oklch(hoverL, C, H);
	for (let guard = 0; guard < 40; guard++) {
		const back = hover.oklch();
		if (Math.abs(back[0] - hoverL) < 0.02) break;
		hover = chromaJs.oklch(hoverL, Math.max(0, C - 0.02 * (guard + 1)), H);
	}
	const fgInk = "#17151a";
	const fgPaper = "#fdfdfd";
	const accentHex = chromaJs(hex).hex();
	const accentFg = chromaJs.contrast(fgInk, accentHex) >= chromaJs.contrast(fgPaper, accentHex) ? fgInk : fgPaper;
	return {
		"--accent": accentHex,
		"--accent-fg": accentFg,
		"--accent-muted": withAlphaHex(accentHex, 0.18),
		"--accent-hover": hover.hex(),
		"--accent-bd": withAlphaHex(accentHex, 0.35),
		"--brand-mark-gradient": `linear-gradient(135deg, ${accentHex} 0%, ${chromaJs
			.oklch(Math.max(0.05, L - 0.1), C, H)
			.hex()} 100%)`,
	};
}

/** Best-case WCAG contrast of on-accent text for a candidate accent — the
 *  grade the accent's own foreground will get (the picker surfaces it next to
 *  the accent-vs-background grade; the sRGB derivation bug this guards
 *  against produced 2.2:1 on the brand gold). Uses chroma.contrast, the
 *  standard WCAG implementation. */
export function accentInkContrast(hex: string): number {
	const inkDark = "#17151a";
	const inkPaper = "#fdfdfd";
	return Math.max(chromaJs.contrast(inkDark, hex), chromaJs.contrast(inkPaper, hex));
}

const ACCENT_INLINE_VARS = [
	"--accent",
	"--accent-fg",
	"--accent-muted",
	"--accent-hover",
	"--accent-bd",
	"--brand-mark-gradient",
] as const;

/** Concrete --accent* values for `data-accent="theme"`.
 *
 * tokens.css defines the ladder with var() channels, which is fine for CSS
 * but serializes with empty comment tokens when read back through
 * getComputedStyle; chroma-js (pet palette, SketchPad) rejects that string.
 * The numeric theme variables are plain literals, so build the same values
 * here and write them inline — one clean token for CSS and JS alike. Re-read
 * on every scheme/theme flip (applyUiTheme -> applyAccent) so hue and the
 * light-scheme lightness stay in sync. */
function deriveThemeAccent(root: HTMLElement): Record<string, string> {
	const computed = getComputedStyle(root);
	const number = (name: string, fallback: number): number => {
		const parsed = Number.parseFloat(computed.getPropertyValue(name).trim());
		return Number.isFinite(parsed) ? parsed : fallback;
	};
	const lightness = number("--theme-l", 0.7507);
	const chroma = number("--theme-c", 0.1295);
	const hue = number("--theme-hue", 79.85);
	const hoverLightness = number("--theme-hover-l", 0.8307);
	const inkLightness = number("--theme-fg-l", 0.26);
	const base = `oklch(${lightness} ${chroma} ${hue})`;
	return {
		"--accent": base,
		"--accent-fg": `oklch(${inkLightness} 0.05 ${hue})`,
		"--accent-muted": `oklch(${lightness} ${chroma} ${hue} / 18%)`,
		"--accent-hover": `oklch(${hoverLightness} ${chroma} ${hue})`,
		"--accent-bd": `oklch(${lightness} ${chroma} ${hue} / 35%)`,
		"--brand-mark-gradient": `linear-gradient(135deg, ${base} 0%, oklch(0.46 ${chroma} ${hue}) 100%)`,
	};
}

let accent: AccentPreference = readStoredAccent();
let customAccent: string = readStoredCustomAccent();
const accentListeners = new Set<() => void>();

function emitAccent(): void {
	for (const listener of accentListeners) listener();
}

function applyAccent(): void {
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	if (accent === "custom") {
		root.dataset.accent = "custom";
		const tokens = deriveCustomAccent(customAccent, resolved);
		for (const [name, value] of Object.entries(tokens)) {
			root.style.setProperty(name, value);
		}
	} else {
		root.dataset.accent = accent;
		// Drop inline overrides so the preset blocks in tokens.css win again.
		for (const name of ACCENT_INLINE_VARS) {
			root.style.removeProperty(name);
		}
		// Follow-theme needs a clean, fully resolved token for JS consumers.
		// The CSS block is still the no-JS fallback (same values).
		if (accent === "theme") {
			for (const [name, value] of Object.entries(deriveThemeAccent(root))) {
				root.style.setProperty(name, value);
			}
		}
	}
}

export function setAccentPreference(next: AccentPreference): void {
	if (next === accent) return; // already active — no veil
	withColorTransition(
		() => {
			accent = next;
			writeVersioned(ACCENT_KEY, next);
			applyAccent();
			// Emit inside the swap (see setThemePreference) so the swatch
			// buttons read the NEW accent, not the pre-swap value.
			emitAccent();
		},
		"palette",
		{
			fromAccent: readVar("--accent", "#d9a441"),
			toAccent: predictAccent(next),
		},
	);
}

/** Pick a custom accent color; switches the accent axis to "custom". */
export function setCustomAccentColor(input: string): void {
	const hex = normalizeHex(input);
	if (!hex) return;
	customAccent = hex;
	writeVersioned(CUSTOM_ACCENT_KEY, hex);
	if (accent === "custom") {
		applyAccent();
	}
	emitAccent();
}

/**
 * Apply a custom accent color: persists it, switches the accent axis to
 * "custom", and runs the full-screen veil + morphicon transition — the
 * exact experience of switching presets (the picker's 「应用」 button).
 * Unlike setCustomAccentColor this ALWAYS veils, even when the custom axis
 * is already active (a color change still reads as a switch).
 */
export function applyCustomAccent(input: string): void {
	const hex = normalizeHex(input);
	if (!hex) return;
	withColorTransition(
		() => {
			customAccent = hex;
			accent = "custom";
			writeVersioned(CUSTOM_ACCENT_KEY, hex);
			writeVersioned(ACCENT_KEY, "custom");
			applyAccent();
			// Emit inside the swap so subscribers read the NEW color.
			emitAccent();
		},
		"palette",
		{
			fromAccent: readVar("--accent", "#d9a441"),
			toAccent: hex,
		},
	);
}

function subscribeAccent(callback: () => void): () => void {
	accentListeners.add(callback);
	return () => accentListeners.delete(callback);
}

/**
 * Notify on every accent change, including a custom colour replaced by another
 * custom colour.
 *
 * The HarmonyOS bar mirrors `--accent` and cannot read CSS variables, so it
 * needs a push per change. The DOM route is not enough: `data-accent` stays
 * `"custom"` when one custom colour replaces another, and assigning the same
 * attribute value is not a mutation, so the bar kept the old colour while the
 * page showed the new one. Emitted from inside the swap, so a listener reads
 * the NEW colour (the same contract `useAccentPreference` relies on).
 */
export function onAccentChange(callback: () => void): () => void {
	return subscribeAccent(callback);
}

/** Reader + writer for the accent preference (presets + custom color). */
export function useAccentPreference(): {
	accent: AccentPreference;
	customAccent: string;
	setAccent: (next: AccentPreference) => void;
	setCustomAccent: (next: string) => void;
	applyCustomAccent: (next: string) => void;
} {
	const value = useSyncExternalStore(
		subscribeAccent,
		() => accent,
		() => "theme" as AccentPreference,
	);
	const custom = useSyncExternalStore(
		subscribeAccent,
		() => customAccent,
		() => DEFAULT_CUSTOM_ACCENT,
	);
	return {
		accent: value,
		customAccent: custom,
		setAccent: setAccentPreference,
		setCustomAccent: setCustomAccentColor,
		applyCustomAccent,
	};
}

export const ACCENT_PRESETS: ReadonlyArray<{ id: AccentPreference; label: string }> = [
	{ id: "theme", label: "Follow theme" },
	{ id: "brand", label: "Brand gold" },
	{ id: "mono", label: "Mono" },
	{ id: "ocean", label: "Ocean blue" },
	{ id: "jade", label: "Jade green" },
];

initThemeModule();
