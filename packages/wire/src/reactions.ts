/**
 * Structural reaction-emoji validation (#W373): ONE canonical form for a
 * reaction pick, shared by the daemon store, the `react` tool and the
 * transcript client so the same pick lands identically from any surface.
 *
 * The rule is structural, not a set membership test: exactly one grapheme
 * cluster (Intl.Segmenter), every codepoint in an emoji-bearing class,
 * skin tones and variation selectors folded away, text-presentation code
 * points re-suffixed with VS16 so they still render as emoji. ZWJ
 * sequences (families, professions) count as the one grapheme they are.
 * Anything else — multi-grapheme text, plain letters, overlong input —
 * is refused (null), never silently truncated.
 */

const VARIANTS = /[\u{1F3FB}-\u{1F3FF}]|️/gu;
const EXTENDED_PICTOGRAPHIC = /\p{Extended_Pictographic}/u;
const EMOJI_PRESENTATION = /\p{Emoji_Presentation}/u;
const REGIONAL_INDICATOR = /[\u{1F1E6}-\u{1F1FF}]/u;
const KEYCAP = /^[#*0-9]\u20E3$/u;
const MAX_UTF16_UNITS = 64;

let segmenter: Intl.Segmenter | null = null;
function graphemeCount(text: string): number {
	if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
		segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
		return [...segmenter.segment(text)].length;
	}
	// Older runtimes (tests on thin engines): count codepoints minus the
	// glue (ZWJ joins, VS16, skin tones already stripped by the caller).
	return [...text.replaceAll("‍", "")].length;
}

function hasEmojiCodepoint(bare: string): boolean {
	if (KEYCAP.test(bare)) return true;
	const chars = [...bare];
	// A flag is exactly two regional indicators.
	if (chars.length === 2 && chars.every(char => REGIONAL_INDICATOR.test(char))) return true;
	return chars.some(char => EXTENDED_PICTOGRAPHIC.test(char));
}

/**
 * The canonical reaction emoji for a raw pick, or null when the pick is
 * not exactly one emoji grapheme. Canonical form: skin tones and VS16
 * folded away, VS16 re-added only where the base codepoint defaults to
 * text presentation (so ❤️ stays ❤️ and 👍 stays 👍).
 */
export function normalizeReactionEmoji(raw: unknown): string | null {
	if (typeof raw !== "string" || raw.length > MAX_UTF16_UNITS) return null;
	const bare = raw.trim().replace(VARIANTS, "");
	if (!bare || graphemeCount(bare) !== 1 || !hasEmojiCodepoint(bare)) return null;
	const chars = [...bare];
	if (chars.length === 1 && !EMOJI_PRESENTATION.test(chars[0]) && !KEYCAP.test(bare)) {
		// Text-presentation base (e.g. U+2764 ❤, U+2600 ☀): VS16 makes it emoji.
		return `${bare}️`;
	}
	return bare;
}

/** True when the raw pick is a valid single reaction emoji. */
export function isValidReactionEmoji(raw: unknown): boolean {
	return normalizeReactionEmoji(raw) !== null;
}
