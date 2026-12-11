/*
 * Deterministic dictation post-processing: the first two stages of the
 * Output pipeline the voice settings page lists as numbered steps
 * (cleanup, then word replacements). The third stage — LLM rewrite via
 * the session's Enhance path — is async and lives with its caller; this
 * module only decides when that stage must be skipped
 * ({@link shouldSkipEnhance}).
 *
 * Engine-level vocabulary bias (Hex's Parakeet decode bias) is deliberately
 * NOT here: the shipped sherpa tiers run greedy decoding with no hotword
 * plumbing, so post-hoc literal replacement is the portable path — the
 * same sounds-like correction Hex falls back to for prompt-only models.
 */

/** One literal `heard => replacement` pair from `stt.wordReplacements`. */
export interface WordReplacement {
	from: string;
	to: string;
}

/**
 * Parse the `stt.wordReplacements` setting: one pair per line as
 * `heard => replacement` (a `→` or `->` separator also works). Blank
 * lines and `#` comments are ignored; a line without a separator, or
 * with an empty heard side, is dropped rather than guessed at. An empty
 * replacement side deletes the heard text.
 */
export function parseWordReplacements(setting: string): WordReplacement[] {
	const pairs: WordReplacement[] = [];
	for (const rawLine of setting.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const sep = line.search(/=>|->|→/);
		if (sep < 0) continue;
		const from = line.slice(0, sep).trim();
		const sepLen = line.startsWith("=>", sep) || line.startsWith("->", sep) ? 2 : 1;
		const to = line.slice(sep + sepLen).trim();
		if (!from) continue;
		pairs.push({ from, to });
	}
	return pairs;
}

/**
 * Apply replacement pairs literally (no regex semantics in either side),
 * longest `from` first so a longer term wins over its own prefix.
 * Returns the rewritten text and how many occurrences were replaced.
 */
export function applyWordReplacements(
	text: string,
	pairs: readonly WordReplacement[],
): { text: string; count: number } {
	let out = text;
	let count = 0;
	const ordered = [...pairs].sort((a, b) => b.from.length - a.from.length);
	for (const { from, to } of ordered) {
		if (!from) continue;
		const hits = out.split(from).length - 1;
		if (hits > 0) {
			count += hits;
			out = out.split(from).join(to);
		}
	}
	return { text: out, count };
}

const FILLER_CHARS = "嗯呃唔欸诶";

const SELF_CORRECTION_PIVOTS = "到的是成在给从为";

/**
 * Clause-initial self-correction markers (`不对，周三`, `不对是周三`):
 * the correction replaces the misspoken tail of the previous clause —
 * the span after its last pivot character (`会议改到周二，不对，周三`
 * keeps `会议改到`). A bare mid-clause `不对` without punctuation is
 * never touched. This is a deliberately small rule set; token-level
 * cleanup belongs to a learned tagger, not to more regex here.
 */
function applySelfCorrections(text: string): string {
	const tokens = text.match(/[^，。；]+[，。；]?/g) ?? [];
	if (tokens.length < 2) return text;
	const marker = /^(?:不对(?:的|是)?|不是|改成|更正为?|应该是|no wait)(.+)?$/i;
	const coreOf = (token: string): string => token.replace(/[，。；]+$/, "");
	const punctOf = (token: string): string => token.slice(coreOf(token).length);
	const out: string[] = [];
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i] as string;
		const match = marker.exec(coreOf(token).trim());
		if (!match) {
			out.push(token);
			continue;
		}
		const rest = (match[1] ?? "").trim();
		if (out.length === 0) {
			if (rest) out.push(rest + punctOf(token));
			continue;
		}
		const prev = out.pop() as string;
		const prevCore = coreOf(prev);
		let head = "";
		for (let j = prevCore.length - 1; j > 0; j--) {
			if (SELF_CORRECTION_PIVOTS.includes(prevCore[j] as string)) {
				head = prevCore.slice(0, j + 1);
				break;
			}
		}
		if (rest) {
			out.push(head + rest + punctOf(token));
		} else if (i + 1 < tokens.length) {
			const next = tokens[i + 1] as string;
			out.push(head + coreOf(next).trim() + punctOf(next));
			i++;
		} else {
			out.push(prev);
		}
	}
	return out.join("");
}

/** Rule-based cleanup of spoken fillers, stutters, and simple corrections. */
export function cleanupDictationText(text: string): string {
	let out = applySelfCorrections(text);

	// Hesitation demonstrative at a clause head: `那个，我觉得…`.
	out = out.replace(/(^|[，。；]\s*)那个[，,](?=\S)/g, "$1");

	// Standalone zh filler runs bounded by start / punctuation / space.
	// A run glued to other characters (`嗯好`) is content, not a filler.
	// Clause-initial fillers take their following comma with them, so no
	// orphan `，` survives at a clause head.
	const run = `[${FILLER_CHARS}]+`;
	out = out.replace(new RegExp(`(^|[，。；])${run}[，,]\\s*`, "g"), "$1");
	out = out.replace(new RegExp(`(^|[，。；、\\s])${run}(?=[，。；、\\s]|$)`, "g"), "$1");

	// English fillers as whole words.
	out = out.replace(/\b(?:um|uh|erm|hmm)\b[, ]*/gi, "");

	// Immediate repeats: English word tokens (`the the`) and zh sentence
	// particles (`的的`). Genuine reduplications (看看) are untouched —
	// only particles and separated tokens collapse.
	out = out.replace(/\b([A-Za-z][A-Za-z0-9']*|[0-9]+)(\s+\1\b)+/gi, "$1");
	out = out.replace(/([的了呢吧吗])\1+/g, "$1");

	// Punctuation/spacing tidy: no space before punctuation, no doubled
	// commas, collapse runs of spaces/tabs (newlines are kept), and drop
	// a trailing enumeration comma left behind by a removed filler.
	out = out.replace(/[ \t]+([，。！？；：、,.!?;:])/g, "$1");
	out = out.replace(/([，。；：、])\s+/g, "$1");
	out = out.replace(/([，。、,])\1+/g, "$1");
	out = out.replace(/[ \t]{2,}/g, " ");
	out = out.replace(/[、，,]\s*$/, "");
	return out.trim();
}

/**
 * Whether the LLM Enhance stage must skip this text, mirroring the
 * rewrite guardrails borrowed from the reference pipeline: numbers
 * alone (a rewrite only reformats them), code-like text, and 1–3
 * character fragments have nothing to gain and something to lose.
 */
/**
 * Numbers-alone or code-like text: the deterministic cleanup rules and
 * the LLM rewrite both only damage it (filler regexes eat identifier
 * fragments, rewrites reformat digits), so both stages skip it.
 * Literal word replacements still apply — those are the user's own
 * explicit rules.
 */
export function looksLikeCodeOrNumbers(text: string): boolean {
	const t = text.trim();
	if (!t) return false;
	if (/^\d[\d\s.,，。:：%]*$/.test(t)) return true;
	if (t.includes("`")) return true;
	const lines = t.split(/\r?\n/);
	return (
		lines.length >= 2 &&
		lines.some(line => /^\s*(?:const|let|var|function|import|export|return|if\s*\(|for\s*\()/.test(line))
	);
}

export function shouldSkipEnhance(text: string): boolean {
	const t = text.trim();
	if (!t) return true;
	if (looksLikeCodeOrNumbers(t)) return true;
	if (t.length <= 3) return true;
	return false;
}

/** Structural subset of a finished run that the source line formats. */
export interface DictationRunMetaInfo {
	modelKey?: string;
	processingMs?: number;
	replacedCount?: number;
	cleaned?: boolean;
	enhanced?: boolean;
}

/**
 * One-line source summary for the dictation strip / global HUD done
 * state: `balanced · 180 ms · Cleaned · 2 replacements applied`.
 * `tr` resolves the few fixed words; empty parts are skipped.
 */
export function formatDictationRunMeta(info: DictationRunMetaInfo, tr: (key: string) => string): string {
	const parts: string[] = [];
	if (info.modelKey) parts.push(info.modelKey);
	if (typeof info.processingMs === "number" && info.processingMs > 0) parts.push(`${info.processingMs} ms`);
	if (info.cleaned) parts.push(tr("Cleaned"));
	if (typeof info.replacedCount === "number" && info.replacedCount > 0) {
		parts.push(`${info.replacedCount} ${tr("replacements applied")}`);
	}
	if (info.enhanced) parts.push(tr("Enhanced"));
	return parts.join(" · ");
}

/** A single contiguous user correction inside a dictated span. */
export interface CorrectionSuggestion {
	from: string;
	to: string;
}

const MAX_CORRECTION_TOKENS = 24;

/**
 * Diff a dictated span against what the user left in the draft before
 * sending. Returns a replacement pair only when the edit is one
 * contiguous span of modest size — broad rewrites and pure
 * insertions/deletions are not correction pairs and return null.
 * Tokenization is CJK-char / word-run based, so it works for spaceless
 * Chinese and spaced English alike.
 */
export function suggestCorrection(dictated: string, current: string): CorrectionSuggestion | null {
	const tokenize = (text: string): string[] =>
		text.match(/\s+|[\u3400-\u9fff\uf900-\ufaff]|[^\s\u3400-\u9fff\uf900-\ufaff]+/g) ?? [];
	const before = tokenize(dictated);
	const after = tokenize(current);
	if (before.join("") === after.join("")) return null;
	let prefix = 0;
	while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
	let suffix = 0;
	while (
		suffix < before.length - prefix &&
		suffix < after.length - prefix &&
		before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
	) {
		suffix++;
	}
	const rawFrom = before.slice(prefix, before.length - suffix);
	const rawTo = after.slice(prefix, after.length - suffix);
	if (rawFrom.length === 0 || rawTo.length === 0) return null;
	// Widen the span by one token of context on each side that has any:
	// a bare `三 -> 四` pair would rewrite every 三 in future dictation,
	// while `周三 -> 周四` carries enough context to be a safe rule.
	const start = prefix > 0 ? prefix - 1 : 0;
	const endBefore = suffix > 0 ? before.length - suffix + 1 : before.length;
	const endAfter = suffix > 0 ? after.length - suffix + 1 : after.length;
	const fromTokens = before.slice(start, endBefore);
	const toTokens = after.slice(start, endAfter);
	if (fromTokens.length > MAX_CORRECTION_TOKENS || toTokens.length > MAX_CORRECTION_TOKENS) return null;
	const from = fromTokens.join("").trim();
	const to = toTokens.join("").trim();
	if (!from || !to || from === to) return null;
	return { from, to };
}

export interface DictationPostprocessOptions {
	/** Raw `stt.wordReplacements` setting text. */
	replacements: string;
	/** `stt.cleanupFillers` — apply {@link cleanupDictationText}. */
	cleanup: boolean;
}

export interface DictationPostprocessResult {
	text: string;
	replacedCount: number;
	/** Cleanup changed the text beyond trimming. */
	cleaned: boolean;
}

/**
 * The deterministic stages in pipeline order: cleanup first (so a
 * self-correction the speaker already withdrew cannot be re-introduced
 * by a replacement), then literal word replacements.
 */
export function applyDictationPostprocess(
	text: string,
	options: DictationPostprocessOptions,
): DictationPostprocessResult {
	const original = text.trim();
	let out = original;
	let cleaned = false;
	if (options.cleanup && !looksLikeCodeOrNumbers(original)) {
		out = cleanupDictationText(out);
		cleaned = out !== original;
	}
	const { text: replaced, count } = applyWordReplacements(out, parseWordReplacements(options.replacements));
	return { text: replaced.trim(), replacedCount: count, cleaned };
}
