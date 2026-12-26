import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ResolvedPluginTheme } from "../src/lib/theme-plugin";

GlobalRegistrator.register();

const {
	applySyncedThemePreference,
	FOLLOW_DESKTOP_THEME_KEY,
	getActiveThemeSurfacePalette,
	getWallpaperVeilMode,
	isFollowDesktopThemeEnabled,
	isStrongContrastEnabled,
	isWallpapersEnabled,
	resolveActivePluginTheme,
	resolveActiveThemeId,
	setAccentPreference,
	setFollowDesktopTheme,
	setPluginThemes,
	setStrongContrast,
	setThemePreference,
	setWallpapersEnabled,
	setWallpaperVeilMode,
} = await import("../src/lib/theme");

const PAIRED_LIGHT: ResolvedPluginTheme = {
	id: "plugin:sakura-light",
	rawId: "sakura-light",
	label: "Sakura",
	mode: "light",
	source: "plugin",
	pluginId: "sakura-pack",
	pluginName: "Sakura Pack",
	seeds: {
		background: "#fdf6f8",
		foreground: "#2b1d22",
		primary: "#d45c82",
		card: "#fffafd",
		border: "#e8d2da",
	},
	swatches: { bg: "#fdf6f8", card: "#fffafd", fg: "#2b1d22", accent: "#d45c82" },
};

const PAIRED_DARK: ResolvedPluginTheme = {
	id: "plugin:sakura-dark",
	rawId: "sakura-dark",
	label: "Sakura",
	mode: "dark",
	source: "plugin",
	pluginId: "sakura-pack",
	pluginName: "Sakura Pack",
	seeds: {
		background: "#1c1318",
		foreground: "#f7e8ee",
		primary: "#f085a6",
		card: "#281b22",
		border: "#4a323e",
	},
	swatches: { bg: "#1c1318", card: "#281b22", fg: "#f7e8ee", accent: "#f085a6" },
};

const PALETTE_VARS = ["--bg", "--sidebar", "--bg-raised", "--card", "--fg", "--fg-muted", "--accent", "--border"];

afterEach(() => {
	localStorage.clear();
	setFollowDesktopTheme(true);
	setPluginThemes([], []);
	setStrongContrast(false);
	setWallpapersEnabled(true);
	setWallpaperVeilMode("auto");
	setThemePreference("system");
	setAccentPreference("theme");
	applySyncedThemePreference({
		unifiedMode: false,
		unifiedThemeId: "default",
		lightThemeId: "default",
		darkThemeId: "default",
		customAccent: "#d9a441",
	});
	const root = document.documentElement;
	for (const name of PALETTE_VARS) root.style.removeProperty(name);
	delete root.dataset.uiThemeId;
});

afterAll(() => {
	void GlobalRegistrator.unregister();
});

describe("followDesktopTheme preference", () => {
	test("defaults to true and persists toggle updates", () => {
		expect(FOLLOW_DESKTOP_THEME_KEY.key).toBe("musepi.theme.follow-desktop.v1");
		expect(isFollowDesktopThemeEnabled()).toBe(true);

		setFollowDesktopTheme(false);
		expect(isFollowDesktopThemeEnabled()).toBe(false);
		expect(localStorage.getItem(FOLLOW_DESKTOP_THEME_KEY.key)).toBe("0");

		setFollowDesktopTheme(true);
		expect(isFollowDesktopThemeEnabled()).toBe(true);
		expect(localStorage.getItem(FOLLOW_DESKTOP_THEME_KEY.key)).toBe("1");
	});
});

describe("applySyncedThemePreference", () => {
	test("applies paired plugin theme, wallpapers, veil, contrast, and custom accent while keeping local scheme", () => {
		setThemePreference("dark");
		expect(document.documentElement.dataset.theme).toBe("dark");

		setPluginThemes([PAIRED_LIGHT, PAIRED_DARK]);
		applySyncedThemePreference({
			unifiedMode: true,
			unifiedThemeId: "pair:sakura",
			lightThemeId: PAIRED_LIGHT.id,
			darkThemeId: PAIRED_DARK.id,
			strongContrast: true,
			wallpapersEnabled: false,
			wallpaperVeilMode: "strong",
			accent: "custom",
			customAccent: "#3b82f6",
			updatedAt: 123456,
		});

		expect(document.documentElement.dataset.theme).toBe("dark");
		expect(document.documentElement.dataset.uiTheme).toBe("plugin");
		expect(document.documentElement.dataset.uiThemeId).toBe("plugin:sakura-dark");
		expect(resolveActiveThemeId("dark")).toBe("pair:sakura");
		expect(resolveActivePluginTheme("dark")?.id).toBe("plugin:sakura-dark");
		expect(isStrongContrastEnabled()).toBe(true);
		expect(isWallpapersEnabled()).toBe(false);
		expect(getWallpaperVeilMode()).toBe("strong");
		expect(document.documentElement.dataset.accent).toBe("custom");
		expect(document.documentElement.style.getPropertyValue("--accent")).toBe("#3b82f6");

		// Switching local device scheme to light resolves the paired light variant.
		setThemePreference("light");
		expect(document.documentElement.dataset.theme).toBe("light");
		expect(document.documentElement.dataset.uiTheme).toBe("plugin");
		expect(document.documentElement.dataset.uiThemeId).toBe("plugin:sakura-light");
	});

	test("applies built-in theme and ignores invalid fields", () => {
		setThemePreference("light");
		applySyncedThemePreference({
			unifiedMode: true,
			unifiedThemeId: "default-animated",
			wallpapersEnabled: true,
			wallpaperVeilMode: "subtle",
		});

		expect(resolveActiveThemeId("light")).toBe("default-animated");
		expect(document.documentElement.dataset.uiTheme).toBe("default-animated");
		expect(getWallpaperVeilMode()).toBe("subtle");

		applySyncedThemePreference({
			unifiedThemeId: "unknown-theme-xyz",
			wallpaperVeilMode: "invalid" as "auto",
			accent: "invalid",
			customAccent: "not-a-color",
		});

		expect(resolveActiveThemeId("light")).toBe("default-animated");
		expect(getWallpaperVeilMode()).toBe("subtle");
		expect(document.documentElement.dataset.accent).toBe("theme");
	});
});

describe("getActiveThemeSurfacePalette", () => {
	test("reads concrete #rrggbb surface tokens from :root computed styles", () => {
		const root = document.documentElement;
		setThemePreference("dark");
		root.style.setProperty("--bg", "#111827");
		root.style.setProperty("--sidebar", "#0f172a");
		root.style.setProperty("--bg-raised", "#1f2937");
		root.style.setProperty("--fg", "#f9fafb");
		root.style.setProperty("--fg-muted", "#9ca3af");
		root.style.setProperty("--accent", "#38bdf8");
		root.style.setProperty("--border", "#334155");

		const palette = getActiveThemeSurfacePalette();
		expect(palette).toEqual({
			dark: true,
			bg: "#111827",
			sidebar: "#0f172a",
			card: "#1f2937",
			fg: "#f9fafb",
			muted: "#9ca3af",
			accent: "#38bdf8",
			border: "#334155",
		});
	});

	test("falls back cleanly to valid hex values for light mode", () => {
		setThemePreference("light");
		const palette = getActiveThemeSurfacePalette();
		const hexRe = /^#[0-9a-f]{6}$/;
		expect(palette.dark).toBe(false);
		expect(palette.bg).toMatch(hexRe);
		expect(palette.sidebar).toMatch(hexRe);
		expect(palette.card).toMatch(hexRe);
		expect(palette.fg).toMatch(hexRe);
		expect(palette.muted).toMatch(hexRe);
		expect(palette.accent).toMatch(hexRe);
		expect(palette.border).toMatch(hexRe);
	});
});
