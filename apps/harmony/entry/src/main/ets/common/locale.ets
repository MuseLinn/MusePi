import { common } from '@kit.AbilityKit';
import { i18n } from '@kit.LocalizationKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { PrefsStore } from './prefs';

const TAG: string = 'MuseLocale';
const DOMAIN: number = 0x0000;

/**
 * Normalize MusePi's locale preference (`zh-CN` | `en-US`) to the BCP-47 tag
 * expected by HarmonyOS `ApplicationContext.setLanguage` and
 * `i18n.System.setAppPreferredLanguage`.
 */
export function normalizeHarmonyLanguage(code: string): string {
	const trimmed = typeof code === 'string' ? code.trim() : '';
	if (trimmed.toLowerCase().startsWith('en')) {
		return 'en-US';
	}
	return 'zh-Hans';
}

/**
 * Apply an app-scoped language immediately without restarting the ability.
 *
 * Calls `ApplicationContext.setLanguage` (triggers live `$r('app.string.*')`
 * resource re-resolution across all mounted ArkUI components) and mirrors to
 * `i18n.System.setAppPreferredLanguage` so i18n formatters and cold starts
 * agree.
 */
export function applyAppLanguage(ctx: common.Context | undefined, localeCode: string): boolean {
	if (ctx === undefined) {
		return false;
	}
	const lang = normalizeHarmonyLanguage(localeCode);
	let applied = false;
	try {
		ctx.getApplicationContext().setLanguage(lang);
		applied = true;
	} catch (e) {
		hilog.warn(DOMAIN, TAG, 'setLanguage(%{public}s) failed: %{public}s', lang, JSON.stringify(e));
	}
	try {
		i18n.System.setAppPreferredLanguage(lang);
	} catch (e) {
		hilog.warn(DOMAIN, TAG, 'setAppPreferredLanguage(%{public}s) failed: %{public}s', lang, JSON.stringify(e));
	}
	return applied;
}

/**
 * Restore any user-selected language on cold start once the window content has
 * loaded (`ApplicationContext.setLanguage` requires `loadContent` first).
 */
export function restorePersistedAppLanguage(ctx: common.Context): void {
	PrefsStore.init(ctx);
	const saved = PrefsStore.get('locale', '');
	if (saved === '') {
		return;
	}
	applyAppLanguage(ctx, saved);
}
