/**
 * GUI i18n — re-export the guest-client i18n surface (same locale registry,
 * same runtime switching; the GUI and guest-client stay in sync on one locale).
 */

export type { TranslationMap } from "@musepi/client-core/src/i18n/index.js";
export {
	getLocaleSnapshot,
	registerTranslations,
	setLocale,
	subscribeLocale,
	t,
	tLoose,
} from "@musepi/client-core/src/i18n/index.js";
/** The locale hook lives in its own subpath (the main barrel stays React-free). */
export { useLocale } from "@musepi/client-locale/use-locale";
