import type { TranslationKey, UiThemeId } from "@musepi/client-core";

/** i18n key per built-in ui-theme preset — the one label table for every surface
 *  that names a built-in palette (settings appearance page, first-run primer). */
export const THEME_PRESET_LABEL: Record<UiThemeId, TranslationKey> = {
	default: "settings.themePresetDefault",
	"default-animated": "settings.themePresetDefaultAnimated",
	warm: "settings.themePresetWarm",
	cool: "settings.themePresetCool",
	midnight: "settings.themePresetMidnight",
	graphite: "settings.themePresetGraphite",
	anthro: "settings.themePresetAnthro",
	openchamber: "settings.themePresetOpenchamber",
	catppuccin: "settings.themePresetCatppuccin",
	nord: "settings.themePresetNord",
	tokyonight: "settings.themePresetTokyonight",
	aura: "settings.themePresetAura",
	ayu: "settings.themePresetAyu",
	dracula: "settings.themePresetDracula",
	gruvbox: "settings.themePresetGruvbox",
	kanagawa: "settings.themePresetKanagawa",
	monokai: "settings.themePresetMonokai",
	solarized: "settings.themePresetSolarized",
	vesper: "settings.themePresetVesper",
};

/** Narrow check for whether a theme id is one of the 19 built-in presets. */
export function isBuiltinUiThemeId(id: string): id is UiThemeId {
	return Object.hasOwn(THEME_PRESET_LABEL, id);
}

/** Resolve a display label for either a built-in preset or a plugin/user theme. */
export function resolveThemePresetLabel(
	id: string,
	translate: (key: TranslationKey) => string,
	fallbackLabel?: string,
): string {
	if (isBuiltinUiThemeId(id)) return translate(THEME_PRESET_LABEL[id]);
	return fallbackLabel && fallbackLabel.trim().length > 0 ? fallbackLabel : id;
}
