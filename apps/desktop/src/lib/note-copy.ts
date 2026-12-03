/**
 * The copy a note shows, in the reader's own language.
 *
 * A producer that is the app itself sends an id plus parameters instead of a
 * finished sentence, so one note can read in whatever language the reader is
 * using — the stored English stays as the fallback for a locale that has no
 * entry. The reference centre does the same (`i18n{id, params}` → `noteText`),
 * and its version is strict about the source: only ids its own catalog knows
 * are translated, and only string/number parameters fill placeholders.
 *
 * The stored fields are still what a note is; this only decides which words a
 * reader sees. `entry.title`/`entry.message` are the producer's own text and
 * the fallback whenever the id is unknown here.
 */
import { hasTranslation, tLoose } from "@musepi/client-core";
import type { NotificationHistoryEntry, NotificationI18nRef } from "@musepi/client-core/src/lib/notification-history";

/** Copy for a note the app wrote, or null when this build has no such entry. */
export interface NoteCopy {
	title: string;
	message: string;
}

const MAX_PARAMS = 16;

/**
 * Only the parameters a catalog entry could interpolate: strings and numbers,
 * bounded. A stored row is untrusted, and a nested object passed to the
 * translator would at best render as `[object Object]`.
 */
function safeParams(ref: NotificationI18nRef): Record<string, string | number> | undefined {
	if (!ref.params) return undefined;
	const out: Record<string, string | number> = {};
	let count = 0;
	for (const [key, value] of Object.entries(ref.params)) {
		if (count >= MAX_PARAMS) break;
		if (typeof value !== "string" && typeof value !== "number") continue;
		out[key] = value;
		count += 1;
	}
	return count > 0 ? out : undefined;
}

/**
 * Resolve a note's copy for the current locale.
 *
 * The producer sends ONE id and one parameter set for the whole note, so the
 * catalog carries a title under `<id>` and a body under `<id>.body` — the same
 * shape the reference uses (`SYSTEM_NOTE_TITLE_KEY` / `SYSTEM_NOTE_BODY_KEY`
 * keyed by the same id). The id is also the key the copy has always stored, so
 * an existing producer needs no new field.
 *
 * A missing translation is NOT a reason to blank the note: the translator
 * answers with a key-derived string, and a key is not a sentence. The check is
 * `hasTranslation` rather than "does the result look like the key", because
 * `translate` strips a namespace before its last lookup — an unknown
 * `note.unknown` comes back as `"unknown"`, indistinguishable from a real
 * entry. Either half falling back keeps the producer's own text for that half:
 * losing a reader's notification is worse than showing it in the language it
 * was written in.
 */
export function noteCopy(entry: NotificationHistoryEntry): NoteCopy {
	const ref = entry.i18n;
	const fallback: NoteCopy = { title: entry.title, message: entry.message };
	if (!ref?.id) return fallback;
	const params = safeParams(ref);
	const bodyId = `${ref.id}.body`;
	return {
		title: hasTranslation(ref.id) ? tLoose(ref.id, params) : fallback.title,
		message: hasTranslation(bodyId) ? tLoose(bodyId, params) : fallback.message,
	};
}
