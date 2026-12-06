/**
 * Inline attachment references inside a stored user message.
 *
 * The send path rewrites a composer mention into plain text before the message
 * is stored: `@image1` becomes `[Image #1]`, `@file1` becomes
 * `[Attachment:name]`. Those are the WIRE strings the model and the tools read
 * — `inspect_image` parses `[Image #N]` and `attachment://N` — so the stored
 * text keeps them verbatim and the display label is derived here instead. The
 * transcript should not show a reader the plumbing: this module finds those
 * runs so the renderer can draw a chip in their place, the same way the
 * composer draws one while typing.
 *
 * Three historical spellings stay parseable so old conversations keep their
 * chips: `[Image #N]` (current), `[图片 N]` / `[图片:name]` (what the GUI wrote
 * before it aligned with the TUI), and `[Attachment:name]`. Every form is
 * anchored on the bracket that opens it, so a model's own prose about 图片 is
 * not swallowed; `[Attachment:…]` never matches the `[Attachment] blob://…`
 * reference LINE, which is handled separately and lifted out of the body.
 */

export type InlineRefKind = "image" | "file" | "bot";

/** A mention is `@name`, terminated at a word boundary: the same rule the
 *  room router applies (`mentionedBotIds`), so a chip only exists where the
 *  daemon would also have read a mention. `@` inside a word (an email, a
 *  decorator) is not a mention because the character before it matters. */
const MENTION_REF =
	/(?<=^|[\s(（「【,，.。!！?？;；:：、>》」】])(?:@)([^\s@,，.。!！?？;；:：、)）】"\]']+)/gu;

export interface InlineRef {
	start: number;
	end: number;
	kind: InlineRefKind;
	/** What the chip shows: the localized ordinal label, or the file's name. */
	label: string;
	/** The image ordinal, when the run carries one. Absent on a name-form run
	 *  and on every file reference. */
	ordinal?: number;
}

/** `[Image #N]` (current wire form), plus the older `[图片 N]` / `[图片:name]`
 *  and the `[Image:name]` name form. The TUI also writes `[Image #N, WxH]`;
 *  the size tail is ignored here. */
const IMAGE_REF = /\[Image #([1-9]\d*)(?:,[^\]\n]*)?\]|\[图片 ?([1-9]\d*)\]|\[图片:(.+?)\]|\[Image:(.+?)\]/g;
/** `[Attachment:name]` — an `@file` expansion. Name is greedy: it may hold brackets. */
const FILE_REF = /\[Attachment:(.+?)\]/g;

/** Every inline reference in `text`, in scan order. Overlaps cannot occur: the
 *  two patterns start with different words. */
export function parseInlineRefs(text: string): InlineRef[] {
	const refs: InlineRef[] = [];
	if (text.includes("[Image") || text.includes("[图片")) {
		for (const match of text.matchAll(IMAGE_REF)) {
			const start = match.index ?? 0;
			const ordinal = match[1] ?? match[2];
			const name = match[3] ?? match[4];
			refs.push({
				start,
				end: start + match[0].length,
				kind: "image",
				// Identity only, never display copy: the ordinal is what the chip
				// localizes at paint time (`<图片|Image> N`), and what the recorded
				// reference is matched on. The legacy name form has no number to
				// show, so the name stands in.
				label: ordinal !== undefined ? String(Number(ordinal)) : (name ?? ""),
				...(ordinal === undefined ? {} : { ordinal: Number(ordinal) }),
			});
		}
	}
	if (text.includes("@")) {
		for (const match of text.matchAll(MENTION_REF)) {
			const start = match.index ?? 0;
			const name = match[1] ?? "";
			// A bare "@" with no name is punctuation, not a reference.
			if (name === "") continue;
			refs.push({ start, end: start + match[0].length, kind: "bot", label: name });
		}
	}
	if (text.includes("[Attachment:")) {
		for (const match of text.matchAll(FILE_REF)) {
			const start = match.index ?? 0;
			refs.push({
				start,
				end: start + match[0].length,
				kind: "file",
				label: match[1] ?? "",
			});
		}
	}
	return refs.sort((a, b) => a.start - b.start);
}
