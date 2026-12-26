/**
 * The page's interface font-size stops, as the shell applies them.
 *
 * The preference is one value shared with the web layer (`fontScale` in
 * `common/prefs.ets`): the base size in vp the page writes to
 * `--gui-font-scale`. Five crisp stops cover ultra-compact through extra-large
 * (`12 | 14 | 15 | 17 | 19`), with legacy `'13'` cleanly migrating to `'14'`.
 *
 * When `fontFollowSystem` is enabled, HarmonyOS `Configuration.fontSizeScale`
 * maps onto the nearest of the 5 stops so native ArkUI chrome and the bundled
 * WebView share one unified typographic scale.
 */

/** The five interface font-size stops, in vp. */
export const FONT_SCALE_STOPS: number[] = [12, 14, 15, 17, 19];

/** String stop values matching preference storage and slider indices 0..4. */
export const FONT_SCALE_STOP_STRINGS: string[] = ['12', '14', '15', '17', '19'];

/** The default (middle) stop, in vp. */
export const FONT_SCALE_DEFAULT: number = 15;

/** Parse a stored `fontScale` preference into one of the 5 stops, defaulting to 15. */
export function fontScaleStepOf(value: string): number {
	if (value === '12' || value === '14' || value === '15' || value === '17' || value === '19') {
		return Number(value);
	}
	// Migrate legacy 3-stop Small ('13') cleanly to the new Small ('14') stop.
	if (value === '13') {
		return 14;
	}
	return FONT_SCALE_DEFAULT;
}

/** Map HarmonyOS `Configuration.fontSizeScale` (e.g. 0.85, 1.0, 1.15, 1.3+) to the nearest 5-stop size. */
export function resolveSystemFontStep(systemFontScale: number): number {
	const scale = Number.isFinite(systemFontScale) && systemFontScale > 0 ? systemFontScale : 1.0;
	if (scale <= 0.88) {
		return 12;
	}
	if (scale <= 0.96) {
		return 14;
	}
	if (scale <= 1.08) {
		return 15;
	}
	if (scale <= 1.24) {
		return 17;
	}
	return 19;
}

/** Resolve the effective font step honoring the Follow System Text Size toggle. */
export function effectiveFontScaleStep(
	storedValue: string,
	followSystem: boolean,
	systemFontScale: number = 1.0,
): number {
	if (followSystem) {
		return resolveSystemFontStep(systemFontScale);
	}
	return fontScaleStepOf(storedValue);
}

/** A design size at `step`, rounded to a whole vp and never below 1vp. */
export function scaledFontSize(base: number, step: number): number {
	const normalized = step === 13 ? 14 : step;
	const valid = normalized === 12 || normalized === 14 || normalized === 15 || normalized === 17 || normalized === 19;
	const stop = valid ? normalized : FONT_SCALE_DEFAULT;
	return Math.max(1, Math.round(base * stop / FONT_SCALE_DEFAULT));
}
