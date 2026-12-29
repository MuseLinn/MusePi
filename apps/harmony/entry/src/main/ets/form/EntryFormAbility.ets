import { FormExtensionAbility, formBindingData, formInfo, formProvider } from '@kit.FormKit';
import { Want } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { PrefsStore } from '../common/prefs';

const TAG: string = 'MusePiForm';
const DOMAIN: number = 0x0000;
const FORM_IDS_PREF_KEY: string = 'widget_form_ids';

/**
 * The desktop widget's data, published by the shell.
 *
 * A form renders in another process (the card's own VM), so it cannot read the
 * app's preferences or the page's state. Everything it shows has to be handed
 * over as a binding, which is why this is a plain record rather than a class.
 *
 * Keys are the card's `$state` names in `widget_card.ets`; adding a field means
 * adding it in both places.
 */
interface CardData {
	hostLabel: string;
	sessionCount: string;
	statusText: string;
	/** `live` | `offline` — picks the status pill & dot colour in the card. */
	status: string;
	/** Active session title mirrored from the running host, if any. */
	activeSessionTitle: string;
	/** `'1'` when an agent turn is actively streaming/running, `'0'` otherwise. */
	runningTurn: string;
	/** `'dark'` (warm obsidian) | `'light'` (warm linen). */
	themeMode: string;
	/** `'zh-CN'` | `'en-US'` — localizes card chrome strings inside the card VM. */
	locale: string;
}

/**
 * The last data the app published.
 *
 * Kept in module scope because `onAddForm` is called with no arguments beyond
 * the want: a card added to the desktop has to be filled with the current
 * state, and there is no other channel to ask the app for it. The app writes
 * here through `publishCardData` whenever a value changes.
 */
let current: CardData = {
	hostLabel: '',
	sessionCount: '0',
	statusText: '',
	status: 'offline',
	activeSessionTitle: '',
	runningTurn: '0',
	themeMode: 'dark',
	locale: 'zh-CN',
};

/** Cache key the provider hands to the card. One card, one key. */
const CARD_KEY: string = 'musepi_card';

/** Form ids the app has added, mirrored to PrefsStore so updates survive restarts. */
const formIds: string[] = [];
let formIdsHydrated: boolean = false;

function loadPersistedFormIds(): void {
	if (formIdsHydrated) {
		return;
	}
	const raw = PrefsStore.get(FORM_IDS_PREF_KEY, '');
	if (raw.trim() === '') {
		formIdsHydrated = true;
		return;
	}
	try {
		const parsed = JSON.parse(raw) as string[];
		if (Array.isArray(parsed)) {
			for (const item of parsed) {
				if (typeof item === 'string' && item !== '' && formIds.indexOf(item) < 0) {
					formIds.push(item);
				}
			}
		}
		formIdsHydrated = true;
	} catch {
		formIdsHydrated = true;
	}
}

function savePersistedFormIds(): void {
	PrefsStore.set(FORM_IDS_PREF_KEY, JSON.stringify(formIds));
}

/**
 * Publish the shell's state to every card on the desktop.
 *
 * `updateForm` is fire-and-forget by design: a card that is not currently
 * visible (another page of the launcher, a folded folder) can fail to update,
 * and the next publish will reach it. Logging and moving on is right here —
 * throwing would take down whichever UI action triggered the publish.
 */
export function publishCardData(next: CardData): void {
	current = next;
	loadPersistedFormIds();
	if (formIds.length === 0) {
		return;
	}
	const binding = formBindingData.createFormBindingData(next);
	for (const id of formIds) {
		formProvider.updateForm(id, binding).catch((e: Error) => {
			hilog.warn(DOMAIN, TAG, 'updateForm failed for %{public}s: %{public}s', id, e.message);
		});
	}
}

/** The data a freshly added card should show. */
function cardBinding(): formBindingData.FormBindingData {
	return formBindingData.createFormBindingData(current);
}

export default class EntryFormAbility extends FormExtensionAbility {
	/**
	 * A card was added to the desktop.
	 *
	 * The returned string is the cache key the card uses to read its data; the
	 * binding object carries the values themselves. Both are required — a card
	 * with a binding but no key renders its defaults.
	 */
	onAddForm(want: Want): formBindingData.FormBindingData {
		PrefsStore.init(this.context);
		loadPersistedFormIds();
		const id = want.parameters?.['ohos.extra.param.key.form_identity'];
		if (typeof id === 'string' && id !== '' && formIds.indexOf(id) < 0) {
			formIds.push(id);
			savePersistedFormIds();
		}
		current = {
			hostLabel: current.hostLabel,
			sessionCount: current.sessionCount,
			statusText: current.statusText,
			status: current.status,
			activeSessionTitle: current.activeSessionTitle,
			runningTurn: current.runningTurn,
			themeMode: current.themeMode,
			locale: PrefsStore.get('locale', current.locale),
		};
		hilog.info(DOMAIN, TAG, 'onAddForm: %{public}s', typeof id === 'string' ? id : 'unknown');
		return cardBinding();
	}

	/**
	 * The card was removed, or the launcher stopped showing it.
	 *
	 * Dropping the id is what keeps `publishCardData` from talking to a card
	 * that no longer exists — an update to a dead id rejects every time.
	 */
	onRemoveForm(formId: string): void {
		PrefsStore.init(this.context);
		loadPersistedFormIds();
		const at = formIds.indexOf(formId);
		if (at >= 0) {
			formIds.splice(at, 1);
			savePersistedFormIds();
		}
		hilog.info(DOMAIN, TAG, 'onRemoveForm: %{public}s', formId);
	}

	/** The card asked to be refreshed (its own timer, or the launcher's). */
	onUpdateForm(formId: string): void {
		PrefsStore.init(this.context);
		loadPersistedFormIds();
		if (formId !== '' && formIds.indexOf(formId) < 0) {
			formIds.push(formId);
			savePersistedFormIds();
		}
		current = {
			hostLabel: current.hostLabel,
			sessionCount: current.sessionCount,
			statusText: current.statusText,
			status: current.status,
			activeSessionTitle: current.activeSessionTitle,
			runningTurn: current.runningTurn,
			themeMode: current.themeMode,
			locale: PrefsStore.get('locale', current.locale),
		};
		formProvider.updateForm(formId, cardBinding()).catch((e: Error) => {
			hilog.warn(DOMAIN, TAG, 'onUpdateForm failed: %{public}s', e.message);
		});
	}

	/** The user tapped a control inside the card. */
	onFormEvent(formId: string, message: string): void {
		hilog.info(DOMAIN, TAG, 'onFormEvent %{public}s: %{public}s', formId, message);
	}

	/** Card cache key, so the launcher can persist the last binding. */
	onAcquireFormState(want: Want): formInfo.FormState {
		return want.uri === '' ? formInfo.FormState.UNKNOWN : formInfo.FormState.READY;
	}
}

/** Exposed for the shell page to read the cache key it must match. */
export function cardKey(): string {
	return CARD_KEY;
}
