/**
 * Lexical relevance for saved-credential alternatives.
 *
 * A request card offers existing entries the user may pick instead of retyping
 * a value. Alphabetical/all order gave a long vault arbitrary choices; this
 * scores the requested name's words against each candidate's name (strong) and
 * purpose (light). Pure, deterministic and dependency-free: callers filter by
 * kind / scope / availability first, then rank and cap.
 */

/** Category words every credential name carries: matching on them says nothing
 *  about which credential is meant, so they are dropped from the comparison. */
const GENERIC_TOKENS: ReadonlySet<string> = new Set([
	"token",
	"tokens",
	"key",
	"keys",
	"secret",
	"secrets",
	"api",
	"apis",
	"my",
	"the",
	"for",
	"of",
	"to",
	"in",
	"on",
	"and",
	"or",
	"with",
	"a",
	"an",
	"credential",
	"credentials",
	"login",
	"logins",
	"signin",
	"env",
	"value",
	"vault",
]);

const TOKEN_SPLIT = /[^\p{L}\p{N}]+/u;
const NON_ASCII = /[^\x00-\x7f]/u;

/**
 * Normalise a name or sentence into comparable words: camelCase boundaries
 * are split (`stripeWebhookSecret` → `stripe`, `webhook`, `secret`), separators
 * such as `_`, `-`, `.`, `/` and whitespace split too, everything lowercases,
 * and generic credential words plus one-letter noise are dropped.
 */
export function relevanceTokens(text: string | undefined | null): string[] {
	if (typeof text !== "string" || text.length === 0) return [];
	const spaced = text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
	const out: string[] = [];
	for (const raw of spaced.toLowerCase().split(TOKEN_SPLIT)) {
		if (raw.length === 0) continue;
		if (raw.length === 1 && !NON_ASCII.test(raw)) continue;
		if (GENERIC_TOKENS.has(raw)) continue;
		out.push(raw);
	}
	return out;
}

export interface RelevanceField {
	/** Text to tokenise (name, purpose, site, username…); empty is ignored. */
	text: string | undefined;
	/** A hit in this field adds this many points. Name should outweigh prose. */
	weight: number;
}

/** One candidate's score: unique query words matched across weighted fields. */
export function relevanceScore(queryTokens: readonly string[], fields: readonly RelevanceField[]): number {
	if (queryTokens.length === 0) return 0;
	let score = 0;
	for (const field of fields) {
		if (!field.text || field.weight <= 0) continue;
		const tokens = new Set(relevanceTokens(field.text));
		if (tokens.size === 0) continue;
		let hits = 0;
		for (const query of queryTokens) if (tokens.has(query)) hits += 1;
		score += hits * field.weight;
	}
	return score;
}

/** Deterministic ascending name order (code-point, not locale-dependent). */
function compareName(a: string, b: string): number {
	if (a < b) return -1;
	if (a > b) return 1;
	return 0;
}

/**
 * Rank candidates by relevance, descending, breaking ties by name ascending
 * and keeping the caller's original order for exact duplicates. The input is
 * never mutated.
 */
export function rankByRelevance<T>(
	items: readonly T[],
	queryText: string,
	fieldsOf: (item: T) => readonly RelevanceField[],
	nameOf: (item: T) => string,
): T[] {
	const query = relevanceTokens(queryText);
	return items
		.map((item, index) => ({
			item,
			index,
			score: relevanceScore(query, fieldsOf(item)),
		}))
		.sort((a, b) => b.score - a.score || compareName(nameOf(a.item), nameOf(b.item)) || a.index - b.index)
		.map(entry => entry.item);
}
