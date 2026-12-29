import { setLocale } from "../i18n/index.js";
import { REQUIRE_AUTH_PREF_KEY } from "./biometric-auth";
import { isHarmonyShell } from "./capacitor";
import { cssColorToHex } from "./color";
import { readVersioned, readVersionedOneOf, writeVersioned } from "./storage-keys";
import {
	ACCENT_KEY,
	ACCENT_PRESETS,
	type AccentPreference,
	applyCustomAccent,
	CUSTOM_ACCENT_KEY,
	onAccentChange,
	setAccentPreference,
	setThemePreference,
	THEME_KEY,
	type ThemePreference,
} from "./theme";

const FONT_SCALE_KEY = "musepi-gui-font-scale";
const MATERIAL_KEY = "musepi-tabbar-material";

/** Preference keys the HarmonyOS shell owns. Kept in exact lockstep with
 *  `PREF_KEYS` in `apps/harmony/entry/src/main/ets/common/prefs.ets`. */
export const NATIVE_PREF_KEYS = [
	"theme",
	"accent",
	"accentCustom",
	"fontScale",
	"fontFollowSystem",
	"locale",
	"tabBarMaterial",
	"requireAuth",
	"notifyOnFinish",
	"notifyOnAsk",
	"notifyDnd",
	"voiceStyle",
	"voiceLocale",
	"voiceSpeed",
	"voicePitch",
	"voicePerson",
	"searchAgentModel",
] as const;

export type NativePrefKey = (typeof NATIVE_PREF_KEYS)[number];

const NATIVE_PREF_KEY_SET: ReadonlySet<string> = new Set(NATIVE_PREF_KEYS);

export function isPrefKey(value: string): value is NativePrefKey {
	return NATIVE_PREF_KEY_SET.has(value);
}

/**
 * Apply one preference that the native settings page changed.
 *
 * The page is still the renderer — it owns `data-theme`, `--accent`, the font
 * scale variable and the locale — so the shell writes through the same setters
 * the in-page controls use instead of setting attributes behind their backs.
 * That keeps one source of truth per preference: the store, with two writers.
 */
export function applyNativePref(key: string, value: string): void {
	if (!isPrefKey(key)) return;
	switch (key) {
		case "theme":
			setThemePreference(value as ThemePreference);
			break;
		case "accent":
			if (value === "custom") return; // needs a colour via accentCustom
			setAccentPreference(value as AccentPreference);
			break;
		case "accentCustom":
			applyNativeCustomAccent(value);
			break;
		case "fontScale": {
			if (value !== "13" && value !== "15" && value !== "17") return;
			document.documentElement.style.setProperty("--gui-font-scale", `${value}px`);
			try {
				localStorage.setItem(FONT_SCALE_KEY, value);
			} catch {
				// storage unavailable — the variable still applies this session
			}
			break;
		}
		case "locale":
			setLocale(value);
			break;
		case "tabBarMaterial": {
			try {
				localStorage.setItem(MATERIAL_KEY, value);
			} catch {
				// storage unavailable
			}
			try {
				window.harmonyNative?.setTabBarMaterial?.(Number(value));
			} catch {
				// bridge absent
			}
			break;
		}
		case "requireAuth": {
			writeVersioned(REQUIRE_AUTH_PREF_KEY, value === "1" || value === "true" ? "1" : "0");
			break;
		}
		case "notifyOnFinish":
		case "notifyOnAsk":
		case "fontFollowSystem":
		case "notifyDnd":
		case "voiceStyle":
		case "voiceLocale":
		case "voiceSpeed":
		case "voicePitch":
		case "voicePerson":
		case "searchAgentModel": {
			try {
				localStorage.setItem(`musepi-mobile-${key}`, value);
			} catch {
				// storage unavailable
			}
			break;
		}
	}
}

/**
 * Apply a custom accent chosen in the native picker.
 *
 * A preset travels as `accent = <id>`; a custom colour cannot, because the id
 * carries no colour and the whole accent family is derived from it. The shell
 * therefore sends the hex, and the page runs the SAME entry point its own
 * picker's apply button uses (`applyCustomAccent`) — one code path, one veil,
 * one store write, so the native and in-page pickers cannot drift.
 */
export function applyNativeCustomAccent(hex: string): void {
	const normalized = /^#?[0-9a-f]{6}$/i.exec(hex.trim());
	if (!normalized) return;
	// The bar's push comes from the accent subscription, not from here: the
	// swap runs behind a ~560ms veil, so reading `--accent` on this tick would
	// read the PREVIOUS colour (measured: green applied, bar still gold).
	applyCustomAccent(hex.trim());
}

/**
 * Tell the shell the page's font-scale choice.
 *
 * The accent has a store subscription for the same job; the font scale has
 * no store — its setter is the interface font-size control's effect, which
 * calls this after applying the value. Native-origin changes arrive the
 * other way (`applyPref` → `__musepiPref`), so both writers end at one
 * stored value and the shell's type follows either surface.
 */
export function publishFontScalePref(value: string): void {
	if (!isHarmonyShell()) return;
	if (value !== "13" && value !== "15" && value !== "17") return;
	pushPref("fontScale", value);
}

/** Send the page's resolved accent to the native bar. */
function pushAccentColor(): void {
	if (!isHarmonyShell()) return;
	try {
		const accent = cssColorToHex(getComputedStyle(document.documentElement).getPropertyValue("--accent"));
		if (accent) window.harmonyNative?.setAccentColor?.(accent);
	} catch {
		// bridge absent
	}
}

/**
 * The resolved colour of every accent preset, for the native swatch row.
 *
 * Each preset is previewed inside its own `data-accent` scope (plus the current
 * scheme attributes, because the light variants are scoped on the same
 * element), so the swatch a user taps is painted with the value that tap will
 * install — no duplicated palette in ArkTS.
 */
export function readAccentPalette(): string {
	const root = document.documentElement;
	const palette: Record<string, string> = {};
	const probe = document.createElement("div");
	probe.style.cssText = "position:absolute;visibility:hidden;width:0;height:0;pointer-events:none";
	probe.dataset.theme = root.dataset.theme ?? "";
	if (root.dataset.colorScheme) probe.dataset.colorScheme = root.dataset.colorScheme;
	document.body.appendChild(probe);
	try {
		for (const preset of ACCENT_PRESETS) {
			probe.dataset.accent = preset.id;
			const hex = cssColorToHex(getComputedStyle(probe).getPropertyValue("--accent"));
			if (hex) palette[preset.id] = hex;
		}
	} finally {
		probe.remove();
	}
	return JSON.stringify(palette);
}

function pushPref(key: NativePrefKey, value: string): void {
	try {
		window.harmonyNative?.setPref?.(key, value);
	} catch {
		// bridge absent
	}
}

/** Current values the page holds, in the shell's vocabulary. */
function currentPrefs(): Partial<Record<NativePrefKey, string>> {
	const theme = readVersionedOneOf(THEME_KEY, ["system", "light", "dark"] as const) ?? "system";
	const accent =
		readVersionedOneOf(ACCENT_KEY, ["theme", "brand", "mono", "ocean", "jade", "custom"] as const) ?? "theme";
	const font = localStorage.getItem(FONT_SCALE_KEY);
	const locale = localStorage.getItem("omp.collab.locale");
	const material = localStorage.getItem(MATERIAL_KEY);
	return {
		theme,
		accent,
		fontScale: font === "13" || font === "17" ? font : "15",
		locale: locale?.toLowerCase().startsWith("en") ? "en-US" : "zh-CN",
		tabBarMaterial: material ?? "0",
	};
}

/**
 * Adopt whatever the shell has stored, or hand it the page's current values.
 *
 * Installing over an existing app must not reset the user's theme: the shell's
 * store starts empty on the first launch after this change, so an empty answer
 * means "migrate from the WebView", not "use defaults". A non-empty answer wins.
 */
export function syncNativePrefs(): void {
	if (!isHarmonyShell()) return;
	let stored: Record<string, string> = {};
	try {
		const raw = window.harmonyNative?.getPrefs?.() ?? "";
		if (raw) stored = JSON.parse(raw) as Record<string, string>;
	} catch {
		stored = {};
	}
	const keys = Object.keys(stored);
	if (keys.length === 0) {
		// First launch after this change: the shell has no record, so the page
		// hands over what it has been rendering. This is the one moment the page
		// is allowed to tell the shell its scheme — afterwards the shell owns it.
		const current = currentPrefs();
		for (const [k, v] of Object.entries(current)) {
			if (v !== undefined) pushPref(k as NativePrefKey, v);
		}
		// The shell has no record at all, so it also has no custom colour. Hand
		// it the page's own, or the native swatch would paint the brand gold
		// while the page renders the user's colour.
		const custom = readVersioned(CUSTOM_ACCENT_KEY);
		if (custom) {
			try {
				window.harmonyNative?.setPref?.("accentCustom", custom);
			} catch {
				// bridge absent
			}
		}
		try {
			window.harmonyNative?.setThemeColor?.(document.documentElement.dataset.theme !== "light");
		} catch {
			// bridge absent
		}
	} else {
		// Order matters: the accent axis is applied first, then a stored custom
		// colour — `accent = custom` on its own is skipped (it carries no
		// colour), so without this pass a boot with a custom accent would land
		// on whatever preset the page last rendered.
		for (const key of keys) applyNativePref(key, stored[key] ?? "");
		if (stored.accent === "custom" && stored.accentCustom) {
			applyNativeCustomAccent(stored.accentCustom);
		}
	}
	pushAccentPalette();
}

/** Re-send the preset colours (scheme or accent changed). */
export function pushAccentPalette(): void {
	if (!isHarmonyShell()) return;
	try {
		window.harmonyNative?.setAccentPalette?.(readAccentPalette());
	} catch {
		// bridge absent
	}
}

/** Wire the shell's push channel. Returns the disposer. */
export function installNativePrefBridge(): () => void {
	if (!isHarmonyShell()) return () => {};
	const host = window as unknown as Record<string, unknown>;
	host.__musepiPref = (key: string, value: string): void => {
		applyNativePref(key, value);
		if (key === "accent" || key === "theme") pushAccentPalette();
	};
	// A separate entry point because the payload is a colour, not a key/value
	// pair: see `applyNativeCustomAccent`.
	host.__musepiCustomAccent = (hex: string): void => {
		applyNativeCustomAccent(hex);
		pushAccentPalette();
	};
	// The bar's colour follows the accent STORE, not the DOM: one custom colour
	// replacing another leaves `data-accent` unchanged, so an attribute
	// observer never fires and the bar kept the previous colour.
	const offAccent = onAccentChange(() => {
		pushAccentColor();
		pushAccentPalette();
	});
	return () => {
		offAccent();
		delete host.__musepiPref;
		delete host.__musepiCustomAccent;
	};
}
