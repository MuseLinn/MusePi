import chromaJs from "chroma-js";
import { useSyncExternalStore } from "react";
import { getBuiltinThemeProfile } from "./builtin-themes";
import { cssColorToHex } from "./color";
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
export const THEME_BOOT_CACHE_KEY = "musepi.theme.boot-cache.v1";

export interface ThemeBootCache {
	scheme: SystemTheme;
	uiTheme: string;
	uiThemeId?: string;
	accent: AccentPreference;
	contrast?: "strong";
	vars: Record<string, string>;
}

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
	| "default-animated"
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
	{ id: "default", label: "Default (Clean)" },
	{ id: "default-animated", label: "Default (Animated SVG)" },
	{ id: "warm", label: "Warm" },
	{ id: "cool", label: "Cool" },
	...PAIRED,
];

export const DARK_THEME_PRESETS: ReadonlyArray<{ id: UiThemeId; label: string }> = [
	{ id: "default", label: "Default (Clean)" },
	{ id: "default-animated", label: "Default (Animated SVG)" },
	{ id: "midnight", label: "Midnight" },
	{ id: "graphite", label: "Graphite" },
	...PAIRED,
];

/** Themes with BOTH a light and a dark variant — available in unified mode,
 *  where one pick drives both schemes (each variant has its own token block
 *  in tokens.css, so following-system switches apply the right one). */
export const UNIFIED_THEME_PRESETS: ReadonlyArray<{ id: UiThemeId; label: string }> = [
	{ id: "default", label: "Default (Clean)" },
	{ id: "default-animated", label: "Default (Animated SVG)" },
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
export const FOLLOW_DESKTOP_THEME_KEY: VersionedKey = { key: "musepi.theme.follow-desktop.v1", legacy: [] };

export interface SyncedThemePreference {
	unifiedMode?: boolean;
	unifiedThemeId?: string;
	lightThemeId?: string;
	darkThemeId?: string;
	strongContrast?: boolean;
	wallpapersEnabled?: boolean;
	wallpaperVeilMode?: WallpaperVeilMode;
	accent?: string;
	customAccent?: string;
	updatedAt?: number;
}

export interface ActiveThemeSurfacePalette {
	dark: boolean;
	bg: string;
	sidebar: string;
	card: string;
	fg: string;
	muted: string;
	accent: string;
	border: string;
}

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
let followDesktopTheme: boolean = readStoredFlag(FOLLOW_DESKTOP_THEME_KEY, true);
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
export function setPluginThemes(themes: readonly ResolvedPluginTheme[], errors: readonly ThemeLoadError[] = []): void {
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

export function isFollowDesktopThemeEnabled(): boolean {
	return followDesktopTheme;
}

export function setFollowDesktopTheme(enabled: boolean): void {
	if (followDesktopTheme === enabled) return;
	followDesktopTheme = enabled;
	writeVersioned(FOLLOW_DESKTOP_THEME_KEY, enabled ? "1" : "0");
	emitUiTheme();
}

export function useFollowDesktopTheme(): [boolean, (enabled: boolean) => void] {
	const enabled = useSyncExternalStore(
		subscribeUiTheme,
		() => followDesktopTheme,
		() => true,
	);
	return [enabled, setFollowDesktopTheme];
}

const VALID_ACCENTS = new Set<AccentPreference>(["theme", "brand", "mono", "ocean", "jade", "custom"]);
const VALID_VEIL_MODES = new Set<WallpaperVeilMode>(["auto", "subtle", "strong"]);

function normalizeSyncedThemeId(raw: unknown, builtinIds: Set<string>): ActiveUiThemeId | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;
	return builtinIds.has(trimmed) || isDynamicThemeId(trimmed) ? trimmed : null;
}

/** Atomically apply synced desktop theme preferences while keeping OS
 *  light/dark/system scheme local to the mobile device. */
export function applySyncedThemePreference(pref: SyncedThemePreference): void {
	if (typeof pref !== "object" || pref === null) return;
	let changed = false;
	let accentChanged = false;

	if (typeof pref.unifiedMode === "boolean") {
		unifiedMode = pref.unifiedMode;
		writeVersioned(UNIFIED_MODE_KEY, pref.unifiedMode ? "1" : "0");
		changed = true;
	}
	const nextUnified = normalizeSyncedThemeId(pref.unifiedThemeId, BUILTIN_UNIFIED_IDS);
	if (nextUnified !== null) {
		unifiedThemeId = nextUnified;
		writeVersioned(UNIFIED_THEME_KEY, nextUnified);
		changed = true;
	}
	const nextLight = normalizeSyncedThemeId(pref.lightThemeId, BUILTIN_LIGHT_IDS);
	if (nextLight !== null) {
		lightThemeId = nextLight;
		writeVersioned(LIGHT_THEME_STORAGE_KEY, nextLight);
		changed = true;
	}
	const nextDark = normalizeSyncedThemeId(pref.darkThemeId, BUILTIN_DARK_IDS);
	if (nextDark !== null) {
		darkThemeId = nextDark;
		writeVersioned(DARK_THEME_STORAGE_KEY, nextDark);
		changed = true;
	}
	if (typeof pref.strongContrast === "boolean") {
		strongContrast = pref.strongContrast;
		writeVersioned(STRONG_CONTRAST_KEY, pref.strongContrast ? "1" : "0");
		changed = true;
	}
	if (typeof pref.wallpapersEnabled === "boolean") {
		wallpapersEnabled = pref.wallpapersEnabled;
		writeVersioned(WALLPAPERS_ENABLED_KEY, pref.wallpapersEnabled ? "1" : "0");
		changed = true;
	}
	if (typeof pref.wallpaperVeilMode === "string" && VALID_VEIL_MODES.has(pref.wallpaperVeilMode)) {
		wallpaperVeilMode = pref.wallpaperVeilMode;
		writeVersioned(WALLPAPER_VEIL_KEY, pref.wallpaperVeilMode);
		changed = true;
	}
	if (typeof pref.accent === "string" && VALID_ACCENTS.has(pref.accent as AccentPreference)) {
		accent = pref.accent as AccentPreference;
		writeVersioned(ACCENT_KEY, accent);
		changed = true;
		accentChanged = true;
	}
	if (typeof pref.customAccent === "string") {
		const hex = normalizeHex(pref.customAccent);
		if (hex) {
			customAccent = hex;
			writeVersioned(CUSTOM_ACCENT_KEY, hex);
			changed = true;
			accentChanged = true;
		}
	}

	if (!changed) return;
	applyUiTheme();
	emitUiTheme();
	if (accentChanged) emitAccent();
	emit();
}

function resolveConcreteHex(raw: string, backdropHex?: string): string {
	const trimmed = raw.trim();
	if (!trimmed) return "";
	const direct = normalizeHex(trimmed);
	if (direct) return direct;
	if (backdropHex && trimmed.includes("/")) {
		try {
			const alphaMatch = /\/\s*([0-9.]+)(%?)\s*\)$/.exec(trimmed);
			if (alphaMatch) {
				const num = Number.parseFloat(alphaMatch[1]!);
				const alpha = alphaMatch[2] === "%" ? num / 100 : num;
				if (Number.isFinite(alpha) && alpha >= 0 && alpha < 1) {
					const opaque = trimmed.replace(/\s*\/[^)]+\)$/, ")");
					const fgHex = cssColorToHex(opaque);
					if (fgHex) return chromaJs.mix(backdropHex, fgHex, alpha, "rgb").hex().toLowerCase();
				}
			}
		} catch {
			// Fall through to cssColorToHex below.
		}
	}
	return cssColorToHex(trimmed);
}

/** Read concrete `#rrggbb` surface palette values from `:root` computed styles
 *  for native shells (e.g. HarmonyOS ArkTS chrome & settings). */
export function getActiveThemeSurfacePalette(): ActiveThemeSurfacePalette {
	const root = typeof document !== "undefined" ? document.documentElement : null;
	const dark = root ? root.dataset.theme !== "light" : resolved === "dark";
	const computed = root && typeof getComputedStyle === "function" ? getComputedStyle(root) : null;
	const readHex = (names: readonly string[], fallback: string, backdrop?: string): string => {
		if (computed) {
			for (const name of names) {
				const raw = computed.getPropertyValue(name).trim();
				if (!raw) continue;
				const hex = resolveConcreteHex(raw, backdrop);
				if (hex) return hex;
			}
		}
		return fallback;
	};
	const bg = readHex(["--bg"], dark ? "#1c1c1e" : "#f7f6f3");
	const sidebar = readHex(["--sidebar", "--bg"], bg);
	const card = readHex(["--bg-raised", "--card"], dark ? "#252527" : "#ffffff");
	const fg = readHex(["--fg"], dark ? "#ece7dc" : "#28221d");
	const muted = readHex(["--fg-muted"], dark ? "#bfb8aa" : "#64594f");
	const accentHex = readHex(["--accent"], dark ? "#d9a441" : "#9c6d1e");
	const border = readHex(["--border"], dark ? "#38383a" : "#dedcd8", bg);
	return { dark, bg, sidebar, card, fg, muted, accent: accentHex, border };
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
				hasWallpapers: Boolean(profile.homeWallpaper || profile.chatWallpaper),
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

function readThemeBootCache(): ThemeBootCache | null {
	try {
		if (typeof localStorage === "undefined") return null;
		const raw = localStorage.getItem(THEME_BOOT_CACHE_KEY);
		if (!raw) return null;
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object") return null;
		const rec = parsed as Record<string, unknown>;
		if (rec.scheme !== "light" && rec.scheme !== "dark") return null;
		if (typeof rec.uiTheme !== "string" || !rec.uiTheme.trim()) return null;
		if (typeof rec.accent !== "string" || !VALID_ACCENTS.has(rec.accent as AccentPreference)) return null;
		const vars: Record<string, string> = {};
		if (rec.vars && typeof rec.vars === "object" && !Array.isArray(rec.vars)) {
			for (const [key, value] of Object.entries(rec.vars as Record<string, unknown>)) {
				if (key.startsWith("--") && typeof value === "string" && value.trim()) {
					vars[key] = value.trim();
				}
			}
		}
		return {
			scheme: rec.scheme,
			uiTheme: rec.uiTheme.trim(),
			uiThemeId: typeof rec.uiThemeId === "string" && rec.uiThemeId.trim() ? rec.uiThemeId.trim() : undefined,
			accent: rec.accent as AccentPreference,
			contrast: rec.contrast === "strong" ? "strong" : undefined,
			vars,
		};
	} catch {
		return null;
	}
}

function writeThemeBootCache(root: HTMLElement): void {
	try {
		if (typeof localStorage === "undefined") return;
		const uiTheme = root.dataset.uiTheme?.trim() || "default";
		const uiThemeId = root.dataset.uiThemeId?.trim() || undefined;
		const contrast = root.dataset.contrast === "strong" ? "strong" : undefined;
		const computed = typeof getComputedStyle === "function" ? getComputedStyle(root) : null;
		const vars: Record<string, string> = {};
		const keys: readonly string[] = [...PLUGIN_THEME_INLINE_VARS, ...ACCENT_INLINE_VARS, "--theme-wallpaper-veil"];
		for (const name of keys) {
			const inlineVal = root.style.getPropertyValue(name).trim();
			const raw = inlineVal || computed?.getPropertyValue(name).trim() || "";
			if (raw && !raw.includes("/*")) {
				vars[name] = raw;
			}
		}
		// Preserve previously cached core surface vars when writing during cold boot before CSS finishes loading.
		if (!vars["--bg"]) {
			const prev = readThemeBootCache();
			if (
				prev &&
				prev.scheme === resolved &&
				prev.uiTheme === uiTheme &&
				prev.uiThemeId === uiThemeId &&
				prev.accent === accent &&
				prev.contrast === contrast
			) {
				for (const [key, value] of Object.entries(prev.vars)) {
					if (!(key in vars)) vars[key] = value;
				}
			}
		}
		const payload: ThemeBootCache = {
			scheme: resolved,
			uiTheme,
			...(uiThemeId ? { uiThemeId } : {}),
			accent,
			...(contrast ? { contrast } : {}),
			vars,
		};
		localStorage.setItem(THEME_BOOT_CACHE_KEY, JSON.stringify(payload));
	} catch {
		// Ignore quota or private-mode storage errors.
	}
}

function isPendingDynamicTheme(rawId: string = resolveActiveThemeId(resolved)): boolean {
	return isDynamicThemeId(rawId) && !pluginThemesHydrated;
}

function applyThemeSurfaceTokens(root: HTMLElement): boolean {
	const rawId = resolveActiveThemeId(resolved);
	const plugin = isDynamicThemeId(rawId) ? findPluginThemeById(rawId, resolved) : null;
	let pendingPlugin = false;
	if (plugin) {
		for (const name of PLUGIN_THEME_INLINE_VARS) {
			root.style.removeProperty(name);
		}
		root.dataset.uiTheme = "plugin";
		root.dataset.uiThemeId = plugin.id;
		const derived = deriveThemeTokensFromSeeds(plugin.seeds, resolved, strongContrast);
		for (const [name, value] of Object.entries(derived)) {
			root.style.setProperty(name, value);
		}
	} else if (isPendingDynamicTheme(rawId)) {
		const cached = readThemeBootCache();
		const cacheMatches =
			cached !== null &&
			cached.scheme === resolved &&
			cached.uiTheme === "plugin" &&
			Boolean(cached.uiThemeId) &&
			(cached.uiThemeId === rawId || rawId.startsWith("pair:"));
		if (cacheMatches && cached) {
			// Restore/preserve cached plugin tokens until setPluginThemes() hydrates — avoid flashing "default".
			root.dataset.uiTheme = "plugin";
			if (cached.uiThemeId) root.dataset.uiThemeId = cached.uiThemeId;
			for (const [name, value] of Object.entries(cached.vars)) {
				root.style.setProperty(name, value);
			}
			pendingPlugin = true;
		} else if (root.dataset.uiTheme === "plugin" && root.dataset.uiThemeId) {
			// Already hydrated by the pre-React boot script; keep intact until setPluginThemes() resolves.
			pendingPlugin = true;
		} else {
			for (const name of PLUGIN_THEME_INLINE_VARS) {
				root.style.removeProperty(name);
			}
			root.dataset.uiTheme = "default";
			delete root.dataset.uiThemeId;
			const profile = getBuiltinThemeProfile("default", resolved);
			root.style.setProperty("--theme-home-glow", profile.homeGlow);
			root.style.setProperty("--theme-link", profile.link);
			root.style.setProperty("--code-fg-inline", profile.codeForeground);
			pendingPlugin = true;
		}
	} else {
		for (const name of PLUGIN_THEME_INLINE_VARS) {
			root.style.removeProperty(name);
		}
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
	return pendingPlugin;
}

/** Mirror the scheme-resolved theme pick onto `data-ui-theme`. Unified mode
 *  resolves one theme id that has both variants; separate mode picks per
 *  scheme (light/dark stores). Plugin themes materialize concrete OKLCH/hex
 *  inline tokens on `:root` so `data-accent="theme"` and JS consumers work
 *  identically to built-in presets. */
// Derived `:root` color tokens whose stylesheet definitions wrap `var(--fg)`,
// `var(--bg-*)`, or `var(--accent)` in nested `color-mix(in oklab/srgb, ...)`.
// Resolving them once per theme/accent/glass change avoids re-evaluating those
// chains on every descendant style recalc during window resize.
const FLATTENABLE_ROOT_COLOR_VARS = [
	"--color-text",
	"--color-text-muted",
	"--color-text-faint",
	"--gui-card-surface",
	"--gui-card-surface-fade",
	"--glass-card-bg",
	"--glass-float-bg",
	"--glass-hairline",
	"--glass-hairline-strong",
	"--glass-rim-hi",
	"--glass-pane-tint-plain",
	"--glass-pane-tint-ultrathin",
	"--glass-pane-tint-thin",
	"--glass-pane-tint-regular",
	"--glass-pane-tint-thick",
	"--glass-pane-tint-ultrathick",
	"--glass-pane-tint-step",
	"--glass-pane-tint",
	"--glass-pane-band-plain",
	"--glass-pane-band-bottom",
	"--glass-pane-band",
	"--glass-pane-side",
	"--glass-on-pane-tint",
	"--glass-on-pane-tint-hover",
	"--glass-on-pane-tint-warn",
	"--glass-hover",
	"--glass-hover-strong",
	"--glass-active",
	"--gui-grip-rest",
	"--gui-grip-hover",
	"--gui-grip-drag",
	"--control-fill",
	"--control-fill-hover",
	"--control-focus-border",
	"--color-warning-soft",
	"--color-danger-soft",
	"--color-danger-bd",
] as const;

const flattenedInlineVars = new Set<string>();
let colorResolveProbe: HTMLDivElement | null = null;

function resolveCssColorOnce(raw: string): string | null {
	if (!raw || (!raw.includes("color-mix(") && !raw.includes("oklch("))) return null;
	if (!document.body) return null;
	if (!colorResolveProbe || !colorResolveProbe.isConnected) {
		colorResolveProbe = document.createElement("div");
		colorResolveProbe.setAttribute("aria-hidden", "true");
		colorResolveProbe.style.cssText =
			"position:fixed;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none;contain:strict";
		document.body.appendChild(colorResolveProbe);
	}
	colorResolveProbe.style.color = "";
	colorResolveProbe.style.color = raw;
	const resolvedColor = getComputedStyle(colorResolveProbe).color;
	if (
		!resolvedColor ||
		(!resolvedColor.startsWith("rgb") &&
			!resolvedColor.startsWith("oklab(") &&
			!resolvedColor.startsWith("oklch(") &&
			!resolvedColor.startsWith("color("))
	) {
		return null;
	}
	return resolvedColor;
}

/** Resolve hot derived `:root` `color-mix()` / `oklch()` color tokens to flat
 *  computed colors. Always clears previously flattened inline overrides first
 *  so theme, scheme, accent, contrast, and glass-alpha changes re-cascade. */
export function refreshFlattenedRootColorTokens(): void {
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	for (const name of flattenedInlineVars) {
		root.style.removeProperty(name);
	}
	flattenedInlineVars.clear();
	if (!document.body) return;
	const cs = getComputedStyle(root);
	const resolvedEntries: Array<[string, string]> = [];
	for (const name of FLATTENABLE_ROOT_COLOR_VARS) {
		// Never clobber an explicit inline override owned by another path.
		if (root.style.getPropertyValue(name)) continue;
		const val = cs.getPropertyValue(name).trim();
		const flat = resolveCssColorOnce(val);
		if (flat) resolvedEntries.push([name, flat]);
	}
	for (const [name, flat] of resolvedEntries) {
		root.style.setProperty(name, flat);
		flattenedInlineVars.add(name);
	}
}

function applyUiTheme(): void {
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	if (strongContrast) root.dataset.contrast = "strong";
	else delete root.dataset.contrast;
	const pendingPlugin = applyThemeSurfaceTokens(root);
	// Avoid clobbering cached plugin accent vars with fallback gold before stylesheets/catalog hydrate.
	if (!pendingPlugin || accent !== "theme" || !root.style.getPropertyValue("--accent").trim()) {
		applyAccent(true);
	}
	if (!pendingPlugin) {
		writeThemeBootCache(root);
	}
	refreshFlattenedRootColorTokens();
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
	withColorTransition(() => {
		store(next);
		writeVersioned(spec, next);
		applyUiTheme();
		emitUiTheme();
	}, "ui-theme");
}

/** Apply a paired Light/Dark plugin theme in one transition. */
export function applyPairedPluginTheme(lightId: string, darkId: string, labelKey: string): void {
	withColorTransition(() => {
		if (unifiedMode) {
			unifiedThemeId = `pair:${labelKey}`;
			writeVersioned(UNIFIED_THEME_KEY, unifiedThemeId);
		} else {
			lightThemeId = lightId;
			darkThemeId = darkId;
			writeVersioned(LIGHT_THEME_STORAGE_KEY, lightId);
			writeVersioned(DARK_THEME_STORAGE_KEY, darkId);
		}
		applyUiTheme();
		emitUiTheme();
	}, "ui-theme");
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
			withColorTransition(() => {
				const wasUnified = unifiedMode;
				unifiedMode = next;
				writeVersioned(UNIFIED_MODE_KEY, next ? "1" : "0");
				if (!wasUnified && next) {
					const currentId = resolved === "light" ? lightThemeId : darkThemeId;
					if (isDynamicThemeId(currentId)) {
						const active = findPluginThemeById(currentId, resolved);
						if (active) {
							const key = active.label.toLowerCase();
							const hasLight = pluginThemes.some(t => t.mode === "light" && t.label.toLowerCase() === key);
							const hasDark = pluginThemes.some(t => t.mode === "dark" && t.label.toLowerCase() === key);
							if (hasLight && hasDark) {
								unifiedThemeId = `pair:${key}`;
								writeVersioned(UNIFIED_THEME_KEY, unifiedThemeId);
							}
						}
					} else if (BUILTIN_UNIFIED_IDS.has(currentId)) {
						unifiedThemeId = currentId;
						writeVersioned(UNIFIED_THEME_KEY, unifiedThemeId);
					}
				}
				applyUiTheme();
				emitUiTheme();
			}, "ui-theme");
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
		chat: wallpapersEnabled ? profile.chatWallpaper : undefined,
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
	}
}

/** Module init — deferred to the END of the file so every `let` store below
 *  (ui-theme axis, accent axis) is initialized before the first apply
 *  (accessing a later `let` from module scope would throw a TDZ error). */
function initThemeModule(): void {
	if (typeof window === "undefined") return;
	applyResolvedTheme();
	if (
		!isPendingDynamicTheme() ||
		accent !== "theme" ||
		!document.documentElement.style.getPropertyValue("--accent").trim()
	) {
		applyAccent();
	}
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
 * Smooth theme/accent transitions using the View Transitions API
 * (`document.startViewTransition`) with a brief `.gui-theme-transitioning`
 * CSS fallback when View Transitions are unavailable. Zero rAF; switches
 * apply instantaneously under `.gui-motion-off` or `prefers-reduced-motion`.
 */
type ThemeTransitionKind = "scheme" | "accent" | "ui-theme";

interface ViewTransitionLike {
	finished?: Promise<unknown>;
	ready?: Promise<unknown>;
}

type DocumentWithViewTransition = Document & {
	startViewTransition?: (update: () => void) => ViewTransitionLike;
};

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const THEME_TRANSITION_STYLE_ID = "musepi-theme-transition-style";
const THEME_TRANSITION_FALLBACK_MS = 280;
let themeTransitionTimer: ReturnType<typeof setTimeout> | null = null;

/** Theme-mode icons keyed by preference (monitor = follow system). */
export const THEME_MODE_ICON: Record<ThemePreference, "monitor" | "sun" | "moon"> = {
	system: "monitor",
	light: "sun",
	dark: "moon",
};

/** Picking the already-active theme/accent: jiggle the caller's control instead. */
function emitThemeShake(): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new Event("musepi-theme-toggle-shake"));
}

function isThemeMotionReduced(root: HTMLElement): boolean {
	if (root.classList.contains("gui-motion-off")) return true;
	if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
		try {
			if (window.matchMedia(REDUCED_MOTION_QUERY).matches) return true;
		} catch {
			// Ignore exotic matchMedia failures.
		}
	}
	return false;
}

function ensureThemeTransitionStyles(): void {
	if (typeof document === "undefined" || !document.head) return;
	if (document.getElementById(THEME_TRANSITION_STYLE_ID)) return;
	const style = document.createElement("style");
	style.id = THEME_TRANSITION_STYLE_ID;
	style.textContent = [
		"::view-transition-old(root), ::view-transition-new(root) { animation-duration: 300ms; animation-timing-function: cubic-bezier(0.22, 1, 0.36, 1); mix-blend-mode: normal; }",
		":root[data-theme-transition='scheme']::view-transition-new(root) { animation-name: musepi-vt-circular-reveal; }",
		":root[data-theme-transition='scheme']::view-transition-old(root) { animation-name: musepi-vt-hold; }",
		"@keyframes musepi-vt-circular-reveal { from { clip-path: circle(0% at var(--theme-vt-x, 50%) var(--theme-vt-y, 50%)); opacity: 0.92; } to { clip-path: circle(150% at var(--theme-vt-x, 50%) var(--theme-vt-y, 50%)); opacity: 1; } }",
		"@keyframes musepi-vt-hold { from { opacity: 1; } to { opacity: 1; } }",
		":root.gui-theme-transitioning, :root.gui-theme-transitioning body, :root.gui-theme-transitioning .sh-mobile-settings, :root.gui-theme-transitioning .sh-setting-group, :root.gui-theme-transitioning .ms-hero-card, :root.gui-theme-transitioning .sh-mobile-setting-row { transition: background-color 240ms cubic-bezier(0.22, 1, 0.36, 1), color 240ms cubic-bezier(0.22, 1, 0.36, 1), border-color 240ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 240ms cubic-bezier(0.22, 1, 0.36, 1); }",
		"@media (prefers-reduced-motion: reduce) { ::view-transition-old(root), ::view-transition-new(root) { animation: none !important; } :root.gui-theme-transitioning, :root.gui-theme-transitioning * { transition: none !important; } }",
		":root.gui-motion-off::view-transition-old(root), :root.gui-motion-off::view-transition-new(root) { animation: none !important; }",
		":root.gui-motion-off.gui-theme-transitioning, :root.gui-motion-off.gui-theme-transitioning * { transition: none !important; }",
	].join("\n");
	document.head.appendChild(style);
}

function applyWithCssFallback(root: HTMLElement, fn: () => void): void {
	if (themeTransitionTimer !== null) {
		clearTimeout(themeTransitionTimer);
		themeTransitionTimer = null;
	}
	root.classList.add("gui-theme-transitioning");
	fn();
	themeTransitionTimer = setTimeout(() => {
		root.classList.remove("gui-theme-transitioning");
		themeTransitionTimer = null;
	}, THEME_TRANSITION_FALLBACK_MS);
}

/**
 * Run a theme or accent mutation inside a smooth View Transition
 * (`document.startViewTransition`) when available, falling back to a brief
 * `.gui-theme-transitioning` CSS class otherwise. Instant (no transition,
 * no class, no timer) when reduced motion or `.gui-motion-off` is active.
 */
function withColorTransition(fn: () => void, kind: ThemeTransitionKind = "scheme"): void {
	const root = typeof document !== "undefined" ? document.documentElement : null;
	if (!root) {
		fn();
		return;
	}
	if (isThemeMotionReduced(root)) {
		if (themeTransitionTimer !== null) {
			clearTimeout(themeTransitionTimer);
			themeTransitionTimer = null;
		}
		root.classList.remove("gui-theme-transitioning");
		delete root.dataset.themeTransition;
		fn();
		return;
	}

	ensureThemeTransitionStyles();
	const doc = document as DocumentWithViewTransition;
	if (typeof doc.startViewTransition === "function") {
		if (themeTransitionTimer !== null) {
			clearTimeout(themeTransitionTimer);
			themeTransitionTimer = null;
			root.classList.remove("gui-theme-transitioning");
		}
		root.dataset.themeTransition = kind;
		root.style.setProperty("--theme-vt-x", "50%");
		root.style.setProperty("--theme-vt-y", "50%");
		try {
			const transition = doc.startViewTransition(() => {
				fn();
			});
			const cleanup = (): void => {
				if (root.dataset.themeTransition === kind) {
					delete root.dataset.themeTransition;
				}
			};
			if (transition?.finished && typeof transition.finished.then === "function") {
				void transition.finished.then(cleanup, cleanup);
			} else {
				cleanup();
			}
			return;
		} catch {
			delete root.dataset.themeTransition;
			// Fall through to the CSS transition fallback if View Transitions fail.
		}
	}

	applyWithCssFallback(root, fn);
}

export function setThemePreference(next: ThemePreference): void {
	if (next === preference) {
		emitThemeShake();
		return;
	}
	withColorTransition(() => {
		preference = next;
		writeVersioned(THEME_KEY, next);
		applyResolvedTheme();
		emit();
	}, "scheme");
}

function subscribe(callback: () => void): () => void {
	listeners.add(callback);
	return () => listeners.delete(callback);
}

/** Snapshot of the current user theme preference (`"system"` / `"light"` / `"dark"`). */
export function getThemePreference(): ThemePreference {
	return preference;
}

/** Snapshot of the currently resolved color scheme (`"light"` / `"dark"`). */
export function getResolvedSystemTheme(): SystemTheme {
	return resolved;
}

/** Subscribe to theme preference / resolved color scheme changes. */
export function subscribeTheme(callback: () => void): () => void {
	return subscribe(callback);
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

function applyAccent(skipFlatten = false): void {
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
	if (!skipFlatten) refreshFlattenedRootColorTokens();
}

export function setAccentPreference(next: AccentPreference): void {
	if (next === accent) return; // already active — no transition
	withColorTransition(() => {
		accent = next;
		writeVersioned(ACCENT_KEY, next);
		applyAccent();
		if (typeof document !== "undefined" && !isPendingDynamicTheme()) {
			writeThemeBootCache(document.documentElement);
		}
		emitAccent();
	}, "accent");
}

/** Pick a custom accent color; switches the accent axis to "custom". */
export function setCustomAccentColor(input: string): void {
	const hex = normalizeHex(input);
	if (!hex) return;
	customAccent = hex;
	writeVersioned(CUSTOM_ACCENT_KEY, hex);
	if (accent === "custom") {
		applyAccent();
		if (typeof document !== "undefined" && !isPendingDynamicTheme()) {
			writeThemeBootCache(document.documentElement);
		}
	}
	emitAccent();
}

/**
 * Apply a custom accent color: persists it, switches the accent axis to
 * "custom", and runs the smooth theme transition.
 */
export function applyCustomAccent(input: string): void {
	const hex = normalizeHex(input);
	if (!hex) return;
	withColorTransition(() => {
		customAccent = hex;
		accent = "custom";
		writeVersioned(CUSTOM_ACCENT_KEY, hex);
		writeVersioned(ACCENT_KEY, "custom");
		applyAccent();
		if (typeof document !== "undefined" && !isPendingDynamicTheme()) {
			writeThemeBootCache(document.documentElement);
		}
		emitAccent();
	}, "accent");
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

/** Re-read theme preferences from storage with plugin hydration cleared
 *  (replays cold-boot initialization deterministically across tests). */
export function reloadThemeStateFromStorageForTests(): void {
	pluginThemes = [];
	pluginThemeErrors = [];
	pluginThemesHydrated = false;
	strongContrast = readStoredFlag(STRONG_CONTRAST_KEY, false);
	wallpapersEnabled = readStoredFlag(WALLPAPERS_ENABLED_KEY, true);
	wallpaperVeilMode = readStoredVeilMode();
	followDesktopTheme = readStoredFlag(FOLLOW_DESKTOP_THEME_KEY, true);
	lightThemeId = readStoredUiTheme(LIGHT_THEME_STORAGE_KEY, BUILTIN_LIGHT_IDS);
	darkThemeId = readStoredUiTheme(DARK_THEME_STORAGE_KEY, BUILTIN_DARK_IDS);
	unifiedMode = readStoredFlag(UNIFIED_MODE_KEY, false);
	unifiedThemeId = readStoredUiTheme(UNIFIED_THEME_KEY, BUILTIN_UNIFIED_IDS);
	preference = readStoredPreference();
	accent = readStoredAccent();
	customAccent = readStoredCustomAccent();
	catalogVersion++;
	if (typeof document !== "undefined") {
		applyResolvedTheme();
		if (
			!isPendingDynamicTheme() ||
			accent !== "theme" ||
			!document.documentElement.style.getPropertyValue("--accent").trim()
		) {
			applyAccent();
		}
	}
	emitUiTheme();
	emitAccent();
	emit();
}

initThemeModule();
