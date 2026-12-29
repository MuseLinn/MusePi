import "./happy-dom-shim";
import { afterEach, describe, expect, test } from "bun:test";
import {
	applySyncedThemePreference,
	getBuiltinThemeProfile,
	getPluginThemes,
	resolveActivePluginTheme,
	setPluginThemes,
	setStrongContrast,
	setWallpapersEnabled,
	setWallpaperVeilMode,
	ThemeWallpaperLayer,
} from "@musepi/client-core";
import { resolveCodeThemeSurface } from "@musepi/client-core/src/lib/appearance";
import { resolveCodeTokenPalette } from "@musepi/client-core/src/lib/highlight";
import { renderToStaticMarkup } from "react-dom/server";

afterEach(() => {
	setPluginThemes([], []);
	applySyncedThemePreference({
		unifiedMode: false,
		lightThemeId: "default",
		darkThemeId: "default",
		unifiedThemeId: "default",
	});
	setStrongContrast(false);
	setWallpapersEnabled(true);
	setWallpaperVeilMode("auto");
	localStorage.clear();
	document.documentElement.dataset.uiTheme = "default";
	delete document.documentElement.dataset.uiThemeId;
	delete document.documentElement.dataset.contrast;
});

describe("theme plugin runtime integration", () => {
	test("hydrates plugin themes without automatically switching the active theme", () => {
		const beforeUiTheme = document.documentElement.dataset.uiTheme;
		setPluginThemes([
			{
				id: "plugin:nebula:dark",
				rawId: "dark",
				label: "Nebula Dusk",
				mode: "dark",
				source: "plugin",
				pluginId: "nebula",
				pluginName: "Nebula Pack",
				seeds: { background: "#12101a", foreground: "#ece8f5", primary: "#a78bfa" },
				syntax: { keyword: "#c4b5fd", string: "#6ee7b7", codeBg: "#0e0c15", codeFg: "#ece8f5" },
				swatches: { bg: "#12101a", card: "#1c1926", fg: "#ece8f5", accent: "#a78bfa" },
			},
		]);
		expect(getPluginThemes()).toHaveLength(1);
		expect(document.documentElement.dataset.uiTheme).toBe(beforeUiTheme);
		expect(resolveActivePluginTheme("dark") === null).toBe(true);
	});

	test("applies strong contrast dataset and wallpaper veil mode overrides", () => {
		setStrongContrast(true);
		expect(document.documentElement.dataset.contrast).toBe("strong");
		setWallpaperVeilMode("subtle");
		expect(document.documentElement.style.getPropertyValue("--theme-wallpaper-veil")).toBe("45%");
		setWallpaperVeilMode("strong");
		expect(document.documentElement.style.getPropertyValue("--theme-wallpaper-veil")).toBe("62%");
		setStrongContrast(false);
		expect(document.documentElement.dataset.contrast).toBeUndefined();
	});

	test("built-in themes provide distinct syntax palettes and ambient Home wallpaper markup", () => {
		const defaultDark = getBuiltinThemeProfile("default", "dark");
		const defaultAnimatedDark = getBuiltinThemeProfile("default-animated", "dark");
		const catppuccinDark = getBuiltinThemeProfile("catppuccin", "dark");
		expect(defaultDark.syntax.keyword).not.toBe(catppuccinDark.syntax.keyword);
		expect(defaultDark.homeWallpaper).toBeUndefined();
		expect(defaultAnimatedDark.homeWallpaper?.dataUrl).toStartWith("data:image/svg+xml;base64,");
		expect(catppuccinDark.homeWallpaper?.dataUrl).toStartWith("data:image/svg+xml;base64,");
		const surface = resolveCodeThemeSurface("dark", "theme");
		expect(surface.bg.length).toBeGreaterThan(0);
		const palette = resolveCodeTokenPalette("dark", "theme");
		expect(palette.keyword).toMatch(/^#[0-9a-f]{6}$/i);

		const cleanHomeMarkup = renderToStaticMarkup(<ThemeWallpaperLayer surface="home" />);
		expect(cleanHomeMarkup).toContain("gui-theme-wallpaper--home");
		expect(cleanHomeMarkup).toContain("gui-theme-home-glow");
		expect(cleanHomeMarkup).not.toContain("<img");

		applySyncedThemePreference({ unifiedMode: true, unifiedThemeId: "default-animated" });
		const homeMarkup = renderToStaticMarkup(<ThemeWallpaperLayer surface="home" />);
		expect(homeMarkup).toContain("gui-theme-wallpaper--home");
		expect(homeMarkup).toContain("gui-theme-home-glow");
		expect(homeMarkup).toContain("<img");
		expect(homeMarkup).toContain("data:image/svg+xml;base64,");

		setWallpapersEnabled(false);
		const disabledMarkup = renderToStaticMarkup(<ThemeWallpaperLayer surface="home" />);
		expect(disabledMarkup).not.toContain("<img");
		expect(disabledMarkup).toContain("gui-theme-home-glow");
	});
});
