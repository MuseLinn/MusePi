import type { MarketplaceCardEntry } from "./types";

/**
 * A curated set of marketplace apps that only make sense together.
 *
 * A collection is its OWN entry, not a tag on an app: curation can reshuffle
 * one without touching any app's manifest, and an app can belong to several.
 * That is the shape the reference marketplace uses (a separate editorial
 * document with `appRefs`), and it is what keeps this list from becoming a
 * second, drifting copy of the catalog.
 *
 * Deliberate constraints, each learned from the reference's own rules:
 *
 *  - `title` is required. It is the only explanation of why unrelated apps sit
 *    together, so a collection without one is dropped rather than rendered as
 *    a nameless pile of cards.
 *  - `appRefs` holds at least 2 members (one app is just that app) and at most
 *    6 (there is no collection detail page to absorb an overflow).
 *  - `appRefs` name entries by their catalog name, never by install coordinate:
 *    a curated list must not be able to point an install at a source of its
 *    own choosing.
 */
export interface MarketplaceCollection {
	/** Stable slug; doubles as the i18n key and the React key. */
	id: string;
	/** Human title, required. */
	title: string;
	/** One line on what the set is for. */
	blurb?: string;
	/** Catalog names of the members, in read order (2–6). */
	appRefs: readonly string[];
}

/** A collection resolved against the catalog that is actually present. */
export interface ResolvedCollection {
	collection: MarketplaceCollection;
	/** Members found in the catalog, in the collection's own order. */
	entries: MarketplaceCardEntry[];
}

/** Fewer members than this is a single app, not a set. */
const MIN_MEMBERS = 2;
/** More than this has nowhere to be shown: collections have no detail page. */
const MAX_MEMBERS = 6;

function validShape(collection: MarketplaceCollection): boolean {
	const title = collection.title.trim();
	if (title.length === 0) return false;
	return dedupe(collection.appRefs).length >= MIN_MEMBERS;
}

function dedupe(refs: readonly string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const ref of refs) {
		const name = ref.trim();
		if (name.length === 0 || seen.has(name)) continue;
		seen.add(name);
		out.push(name);
	}
	return out;
}

/**
 * Resolve collections against the entries the market actually returned.
 *
 * Unknown names are skipped rather than rendered as placeholders: a member
 * that is not in any configured source cannot be installed from here, and a
 * collection that silently lost half its members is a worse promise than one
 * that is not shown. A collection that drops below {@link MIN_MEMBERS} after
 * resolution is dropped whole — the same rule the reference applies, for the
 * same reason.
 */
export function resolveCollections(
	collections: readonly MarketplaceCollection[],
	entries: readonly MarketplaceCardEntry[],
): ResolvedCollection[] {
	const byName = new Map<string, MarketplaceCardEntry>();
	for (const entry of entries) byName.set(entry.name, entry);
	const out: ResolvedCollection[] = [];
	for (const collection of collections) {
		if (!validShape(collection)) continue;
		const members: MarketplaceCardEntry[] = [];
		for (const ref of dedupe(collection.appRefs).slice(0, MAX_MEMBERS)) {
			const entry = byName.get(ref);
			if (entry !== undefined) members.push(entry);
		}
		if (members.length < MIN_MEMBERS) continue;
		out.push({ collection, entries: members.slice(0, MAX_MEMBERS) });
	}
	return out;
}
