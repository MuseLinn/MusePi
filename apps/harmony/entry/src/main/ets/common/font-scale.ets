/**
 * The page's interface font-size stops, as the shell applies them.
 *
 * The preference is one value shared with the web layer (`fontScale` in
 * `common/prefs.ets`): the base size in vp the page writes to
 * `--gui-font-scale`. The three stops are the product's, defined once by
 * the settings controls on both sides — this file only parses and scales,
 * it does not invent new stops. Anything unrecognised is the default stop,
 * matching the web readers (`storedInterfaceFontScale` in MobileSettings,
 * `currentPrefs` in native-prefs.ts), so a corrupt or future value cannot
 * paint native text at a nonsense size.
 *
 * Scaling is proportional to the 15vp default stop: a surface designed at
 * `base` vp renders at `base * step / 15`. ArkUI numeric font sizes are in
 * fp, so the framework still applies the system accessibility font scale
 * on top — this ratio is only the app's own preference, and multiplying
 * the system factor in by hand would double-apply it.
 */

/** The default (middle) stop, in vp. */
export const FONT_SCALE_DEFAULT: number = 15;

/** Parse a stored `fontScale` preference into its stop, defaulting to 15. */
export function fontScaleStepOf(value: string): number {
	if (value === '13' || value === '17') {
		return Number(value);
	}
	return FONT_SCALE_DEFAULT;
}

/** A design size at `step`, rounded to a whole vp and never below 1vp. */
export function scaledFontSize(base: number, step: number): number {
	const stop = step === 13 || step === 17 ? step : FONT_SCALE_DEFAULT;
	return Math.max(1, Math.round(base * stop / FONT_SCALE_DEFAULT));
}
