import chromaJs from "chroma-js";
import { Monitor, Moon, Palette, Sun } from "lucide";
import type { IconInput } from "morphicons";
import { defineMorphIcon } from "morphicons/element";
import { useSyncExternalStore } from "react";
import { getBuiltinThemeProfile } from "./builtin-themes";
import { readVersioned, readVersionedOneOf, type VersionedKey, writeVersioned } from "./storage-keys";
import {
	computeThemeSwatches,
	deriveThemeTokensFromSeeds,
	hasThemeWallpapers,
	PLUGIN_THEME_INLINE_VARS,
	type ResolvedPluginTheme,
	type ResolvedWallpaperSurface,
	type ThemeLoadError,
	type ThemeSwatches,
} from "./theme-plugin";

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

/** Any selectable UI theme id: a built-in preset, a plugin/user theme id
 *  (`plugin:...` / `user:...`), or a paired unified id (`pair:<labelKey>`). */
export type ActiveUiThemeId = UiThemeId | (string & {});

export interface ThemeCatalogItem {
	id: ActiveUiThemeId;
	label: string;
	source: "builtin" | "plugin" | "user";
	pluginName?: string;
	swatches: ThemeSwatches;
	hasWallpapers: boolean;
	description?: string;
	/** Paired unified id resolves separate light/dark plugin ids when both exist. */
	lightId?: string;
	darkId?: string;
}

export type WallpaperVeilMode = "auto" | "subtle" | "strong";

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

const STRONG_CONTRAST_KEY: VersionedKey = { key: "musepi.theme.strong-contrast.v1", legacy: [] };
const WALLPAPERS_ENABLED_KEY: VersionedKey = { key: "musepi.theme.wallpapers.v1", legacy: [] };
const WALLPAPER_VEIL_KEY: VersionedKey = { key: "musepi.theme.wallpaper-veil.v1", legacy: [] };

const BUILTIN_LIGHT_IDS = new Set<string>(LIGHT_THEME_PRESETS.map(p => p.id));
const BUILTIN_DARK_IDS = new Set<string>(DARK_THEME_PRESETS.map(p => p.id));
const BUILTIN_UNIFIED_IDS = new Set<string>(UNIFIED_THEME_PRESETS.map(p => p.id));

function isDynamicThemeId(id: string): boolean {
	return id.startsWith("plugin:") || id.startsWith("user:") || id.startsWith("pair:");
}

function readStoredUiTheme(spec: VersionedKey, builtinIds: Set<string>): ActiveUiThemeId {
	const raw = readVersioned(spec)?.trim();
	if (!raw) return "default";
	if (builtinIds.has(raw) || isDynamicThemeId(raw)) return raw;
	return "default";
}

function readStoredFlag(spec: VersionedKey, defaultValue = false): boolean {
	const raw = readVersioned(spec);
	if (raw === null) return defaultValue;
	return raw === "1";
}

function readStoredVeilMode(): WallpaperVeilMode {
	return readVersionedOneOf(WALLPAPER_VEIL_KEY, ["auto", "subtle", "strong"] as const) ?? "auto";
}

// Declare plugin theme + contrast + wallpaper stores BEFORE applyUiTheme / initThemeModule (no TDZ).
let pluginThemes: readonly ResolvedPluginTheme[] = [];
let pluginThemeErrors: readonly ThemeLoadError[] = [];
let pluginThemesHydrated = false;
let strongContrast: boolean = readStoredFlag(STRONG_CONTRAST_KEY, false);
let wallpapersEnabled: boolean = readStoredFlag(WALLPAPERS_ENABLED_KEY, true);
let wallpaperVeilMode: WallpaperVeilMode = readStoredVeilMode();
let lightThemeId: ActiveUiThemeId = readStoredUiTheme(LIGHT_THEME_STORAGE_KEY, BUILTIN_LIGHT_IDS);
let darkThemeId: ActiveUiThemeId = readStoredUiTheme(DARK_THEME_STORAGE_KEY, BUILTIN_DARK_IDS);
let unifiedMode: boolean = readStoredFlag(UNIFIED_MODE_KEY, false);
let unifiedThemeId: ActiveUiThemeId = readStoredUiTheme(UNIFIED_THEME_KEY, BUILTIN_UNIFIED_IDS);
const uiThemeListeners = new Set<() => void>();
let catalogVersion = 0;

function findPluginThemeById(id: string, scheme: SystemTheme): ResolvedPluginTheme | null {
	if (id.startsWith("pair:")) {
		const key = id.slice("pair:".length);
		return pluginThemes.find(t => t.mode === scheme && t.label.toLowerCase() === key) ?? null;
	}
	return pluginThemes.find(t => t.id === id) ?? null;
}

/** Resolve the currently active theme id (built-in or plugin/user) for a scheme. */
export function resolveActiveThemeId(scheme: SystemTheme = resolved): ActiveUiThemeId {
	return unifiedMode ? unifiedThemeId : scheme === "light" ? lightThemeId : darkThemeId;
}

/** Resolve the active plugin theme object for a scheme, or null if a built-in theme is active. */
export function resolveActivePluginTheme(scheme: SystemTheme = resolved): ResolvedPluginTheme | null {
	const id = resolveActiveThemeId(scheme);
	if (!isDynamicThemeId(id)) return null;
	return findPluginThemeById(id, scheme);
}

/** Replace the loaded plugin theme catalog (called on daemon connect and HMR).
 *  Never switches the user's active theme on their behalf. */
export function setPluginThemes(
	themes: readonly ResolvedPluginTheme[],
	errors: readonly ThemeLoadError[] = [],
): void {
	pluginThemes = themes.map(theme => ({
		...theme,
		swatches: computeThemeSwatches(theme.seeds, theme.mode),
	}));
	pluginThemeErrors = [...errors];
	pluginThemesHydrated = true;
	catalogVersion++;
	// If a stored plugin id vanished after hydration, fall back to "default" in memory
	// without overwriting unrelated valid selections.
	if (isDynamicThemeId(lightThemeId) && !findPluginThemeById(lightThemeId, "light")) {
		lightThemeId = "default";
	}
	if (isDynamicThemeId(darkThemeId) && !findPluginThemeById(darkThemeId, "dark")) {
		darkThemeId = "default";
	}
	if (isDynamicThemeId(unifiedThemeId) && !findPluginThemeById(unifiedThemeId, resolved)) {
		unifiedThemeId = "default";
	}
	applyUiTheme();
	emitUiTheme();
}

export function getPluginThemes(): readonly ResolvedPluginTheme[] {
	return pluginThemes;
}

export function getPluginThemeErrors(): readonly ThemeLoadError[] {
	return pluginThemeErrors;
}

export function isStrongContrastEnabled(): boolean {
	return strongContrast;
}

export function setStrongContrast(enabled: boolean): void {
	if (strongContrast === enabled) return;
	strongContrast = enabled;
	writeVersioned(STRONG_CONTRAST_KEY, enabled ? "1" : "0");
	applyUiTheme();
	emitUiTheme();
}

export function isWallpapersEnabled(): boolean {
	return wallpapersEnabled;
}

export function setWallpapersEnabled(enabled: boolean): void {
	if (wallpapersEnabled === enabled) return;
	wallpapersEnabled = enabled;
	writeVersioned(WALLPAPERS_ENABLED_KEY, enabled ? "1" : "0");
	applyUiTheme();
	emitUiTheme();
}

export function getWallpaperVeilMode(): WallpaperVeilMode {
	return wallpaperVeilMode;
}

export function setWallpaperVeilMode(mode: WallpaperVeilMode): void {
	if (wallpaperVeilMode === mode) return;
	wallpaperVeilMode = mode;
	writeVersioned(WALLPAPER_VEIL_KEY, mode);
	applyUiTheme();
	emitUiTheme();
}

/** Build the merged built-in + plugin catalog for one mode picker. */
function buildThemeCatalog(): {
	lightPresets: ThemeCatalogItem[];
	darkPresets: ThemeCatalogItem[];
	unifiedPresets: ThemeCatalogItem[];
	pluginThemes: readonly ResolvedPluginTheme[];
	errors: readonly ThemeLoadError[];
	hydrated: boolean;
} {
	const builtinItems = (
		presets: ReadonlyArray<{ id: UiThemeId; label: string }>,
		scheme: SystemTheme,
	): ThemeCatalogItem[] =>
		presets.map(preset => {
			const profile = getBuiltinThemeProfile(preset.id, scheme);
			return {
				id: preset.id,
				label: preset.label,
				source: "builtin" as const,
				swatches: profile.swatches,
				hasWallpapers: Boolean(profile.homeWallpaper),
			};
		});

	const pluginItems = (scheme: SystemTheme): ThemeCatalogItem[] =>
		pluginThemes
			.filter(theme => theme.mode === scheme)
			.map(theme => ({
				id: theme.id,
				label: theme.label,
				source: theme.source,
				pluginName: theme.pluginName,
				swatches: theme.swatches,
				hasWallpapers: hasThemeWallpapers(theme.wallpapers),
				description: theme.description,
			}));

	// Pair Dark + Light plugin themes sharing the same label for Unified mode.
	const byLabel = new Map<string, { light?: ResolvedPluginTheme; dark?: ResolvedPluginTheme }>();
	for (const theme of pluginThemes) {
		const key = theme.label.toLowerCase();
		const entry = byLabel.get(key) ?? {};
		if (theme.mode === "light") entry.light = theme;
		else entry.dark = theme;
		byLabel.set(key, entry);
	}
	const pairedUnified: ThemeCatalogItem[] = [];
	for (const [key, pair] of byLabel) {
		if (!pair.light || !pair.dark) continue;
		const display = resolved === "light" ? pair.light : pair.dark;
		pairedUnified.push({
			id: `pair:${key}`,
			label: display.label,
			source: display.source,
			pluginName: display.pluginName,
			swatches: display.swatches,
			hasWallpapers: hasThemeWallpapers(pair.light.wallpapers) || hasThemeWallpapers(pair.dark.wallpapers),
			description: display.description,
			lightId: pair.light.id,
			darkId: pair.dark.id,
		});
	}
	pairedUnified.sort((a, b) => a.label.localeCompare(b.label));

	return {
		lightPresets: [...builtinItems(LIGHT_THEME_PRESETS, "light"), ...pluginItems("light")],
		darkPresets: [...builtinItems(DARK_THEME_PRESETS, "dark"), ...pluginItems("dark")],
		unifiedPresets: [...builtinItems(UNIFIED_THEME_PRESETS, resolved), ...pairedUnified],
		pluginThemes,
		errors: pluginThemeErrors,
		hydrated: pluginThemesHydrated,
	};
}

let cachedCatalogVersion = -1;
let cachedCatalogResolved: SystemTheme | null = null;
let cachedCatalogSnapshot = buildThemeCatalog();

function getThemeCatalogSnapshot() {
	if (cachedCatalogVersion !== catalogVersion || cachedCatalogResolved !== resolved) {
		cachedCatalogSnapshot = buildThemeCatalog();
		cachedCatalogVersion = catalogVersion;
		cachedCatalogResolved = resolved;
	}
	return cachedCatalogSnapshot;
}

function applyThemeSurfaceTokens(root: HTMLElement): void {
	for (const name of PLUGIN_THEME_INLINE_VARS) {
		root.style.removeProperty(name);
	}
	const rawId = resolveActiveThemeId(resolved);
	const plugin = isDynamicThemeId(rawId) ? findPluginThemeById(rawId, resolved) : null;
	if (plugin) {
		root.dataset.uiTheme = "plugin";
		root.dataset.uiThemeId = plugin.id;
		const derived = deriveThemeTokensFromSeeds(plugin.seeds, resolved, strongContrast);
		for (const [name, value] of Object.entries(derived)) {
			root.style.setProperty(name, value);
		}
	} else {
		const builtinId = isDynamicThemeId(rawId) ? "default" : rawId;
		root.dataset.uiTheme = builtinId;
		delete root.dataset.uiThemeId;
		const profile = getBuiltinThemeProfile(builtinId, resolved);
		root.style.setProperty("--theme-home-glow", profile.homeGlow);
		root.style.setProperty("--theme-link", profile.link);
		root.style.setProperty("--code-fg-inline", profile.codeForeground);
	}
	if (wallpaperVeilMode === "subtle") {
		root.style.setProperty("--theme-wallpaper-veil", strongContrast ? "45%" : "18%");
	} else if (wallpaperVeilMode === "strong") {
		root.style.setProperty("--theme-wallpaper-veil", "62%");
	} else {
		root.style.removeProperty("--theme-wallpaper-veil");
	}
}

/** Mirror the scheme-resolved theme pick onto `data-ui-theme`. Unified mode
 *  resolves one theme id that has both variants; separate mode picks per
 *  scheme (light/dark stores). Plugin themes materialize concrete OKLCH/hex
 *  inline tokens on `:root` so `data-accent="theme"` and JS consumers work
 *  identically to built-in presets. */
function applyUiTheme(): void {
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	if (strongContrast) root.dataset.contrast = "strong";
	else delete root.dataset.contrast;
	applyThemeSurfaceTokens(root);
	// A follow-theme accent is resolved from --theme-hue / --theme-l etc. on
	// the ROOT element. Changing the color theme (or the scheme, via
	// applyResolvedTheme) must re-materialize those inline tokens.
	applyAccent();
	if (typeof window !== "undefined") window.dispatchEvent(new Event("musepi-ui-theme-changed"));
}

function emitUiTheme(): void {
	catalogVersion++;
	for (const listener of uiThemeListeners) listener();
}

function subscribeUiTheme(callback: () => void): () => void {
	uiThemeListeners.add(callback);
	return () => uiThemeListeners.delete(callback);
}

function setUiThemeId(next: ActiveUiThemeId, spec: VersionedKey, store: (v: ActiveUiThemeId) => void): void {
	store(next);
	writeVersioned(spec, next);
	applyUiTheme();
	emitUiTheme();
}

/** Reader + writer for the theme axis: separate light/dark picks, plus the
 *  unified mode (one theme across both schemes) and its pick. */
export function useUiThemePreferences(): {
	lightThemeId: ActiveUiThemeId;
	darkThemeId: ActiveUiThemeId;
	setLightTheme: (next: ActiveUiThemeId) => void;
	setDarkTheme: (next: ActiveUiThemeId) => void;
	unifiedMode: boolean;
	unifiedThemeId: ActiveUiThemeId;
	setUnifiedMode: (next: boolean) => void;
	setUnifiedTheme: (next: ActiveUiThemeId) => void;
} {
	const light = useSyncExternalStore(
		subscribeUiTheme,
		() => lightThemeId,
		() => "default" as ActiveUiThemeId,
	);
	const dark = useSyncExternalStore(
		subscribeUiTheme,
		() => darkThemeId,
		() => "default" as ActiveUiThemeId,
	);
	const unified = useSyncExternalStore(
		subscribeUiTheme,
		() => unifiedMode,
		() => false,
	);
	const unifiedId = useSyncExternalStore(
		subscribeUiTheme,
		() => unifiedThemeId,
		() => "default" as ActiveUiThemeId,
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

/** Reactive merged catalog of built-in + loaded plugin/user themes. */
export function useThemeCatalog() {
	return useSyncExternalStore(subscribeUiTheme, getThemeCatalogSnapshot, getThemeCatalogSnapshot);
}

/** Reactive Strong Contrast toggle (`data-contrast="strong"`). */
export function useStrongContrast(): [boolean, (enabled: boolean) => void] {
	const enabled = useSyncExternalStore(
		subscribeUiTheme,
		() => strongContrast,
		() => false,
	);
	return [enabled, setStrongContrast];
}

/** Reactive theme wallpaper master toggle. */
export function useWallpapersEnabled(): [boolean, (enabled: boolean) => void] {
	const enabled = useSyncExternalStore(
		subscribeUiTheme,
		() => wallpapersEnabled,
		() => true,
	);
	return [enabled, setWallpapersEnabled];
}

/** Reactive wallpaper readability veil mode (`auto` | `subtle` | `strong`). */
export function useWallpaperVeil(): [WallpaperVeilMode, (mode: WallpaperVeilMode) => void] {
	const mode = useSyncExternalStore(
		subscribeUiTheme,
		() => wallpaperVeilMode,
		() => "auto" as WallpaperVeilMode,
	);
	return [mode, setWallpaperVeilMode];
}

export interface ActiveThemeWallpapersState {
	enabled: boolean;
	strongContrast: boolean;
	veilMode: WallpaperVeilMode;
	homeGlow: string;
	isPluginHomeWallpaper: boolean;
	home?: ResolvedWallpaperSurface;
	chat?: ResolvedWallpaperSurface;
	chatColumn?: ResolvedWallpaperSurface;
}

let cachedWallpapersKey = "";
let cachedWallpapersSnapshot: ActiveThemeWallpapersState = {
	enabled: true,
	strongContrast: false,
	veilMode: "auto",
	homeGlow: "rgba(217, 164, 65, 0.16)",
	isPluginHomeWallpaper: false,
};

function getActiveThemeWallpapersSnapshot(): ActiveThemeWallpapersState {
	const activeId = resolveActiveThemeId(resolved);
	const key = `${resolved}|${activeId}|${catalogVersion}|${wallpapersEnabled}|${strongContrast}|${wallpaperVeilMode}`;
	if (key === cachedWallpapersKey) return cachedWallpapersSnapshot;
	cachedWallpapersKey = key;
	const plugin = isDynamicThemeId(activeId) ? findPluginThemeById(activeId, resolved) : null;
	if (plugin) {
		cachedWallpapersSnapshot = {
			enabled: wallpapersEnabled,
			strongContrast,
			veilMode: wallpaperVeilMode,
			homeGlow: plugin.seeds.homeGlow ?? `${plugin.swatches.accent}28`,
			isPluginHomeWallpaper: Boolean(wallpapersEnabled && plugin.wallpapers?.home),
			home: wallpapersEnabled ? plugin.wallpapers?.home : undefined,
			chat: wallpapersEnabled ? plugin.wallpapers?.chat : undefined,
			chatColumn: wallpapersEnabled ? plugin.wallpapers?.chatColumn : undefined,
		};
		return cachedWallpapersSnapshot;
	}
	const builtinId = isDynamicThemeId(activeId) ? "default" : activeId;
	const profile = getBuiltinThemeProfile(builtinId, resolved);
	cachedWallpapersSnapshot = {
		enabled: wallpapersEnabled,
		strongContrast,
		veilMode: wallpaperVeilMode,
		homeGlow: profile.homeGlow,
		isPluginHomeWallpaper: false,
		home: wallpapersEnabled ? profile.homeWallpaper : undefined,
		chat: undefined,
		chatColumn: undefined,
	};
	return cachedWallpapersSnapshot;
}

/** Reactive wallpaper stack & glow for the active theme + scheme. */
export function useActiveThemeWallpapers(): ActiveThemeWallpapersState {
	const subscribeAll = (callback: () => void): (() => void) => {
		const unsubUi = subscribeUiTheme(callback);
		const unsubScheme = subscribe(callback);
		return () => {
			unsubUi();
			unsubScheme();
		};
	};
	return useSyncExternalStore(subscribeAll, getActiveThemeWallpapersSnapshot, getActiveThemeWallpapersSnapshot);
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
	const targetRaw = unifiedMode ? unifiedThemeId : targetResolved === "light" ? lightThemeId : darkThemeId;
	const targetPlugin = isDynamicThemeId(targetRaw) ? findPluginThemeById(targetRaw, targetResolved) : null;
	if (targetPlugin) {
		return targetPlugin.swatches.bg;
	}
	const targetUi = isDynamicThemeId(targetRaw) ? "default" : targetRaw;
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
