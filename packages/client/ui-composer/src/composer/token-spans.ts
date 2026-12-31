import { parseMentionTokens } from "@musepi/client-ui-composer/src/composer/mention-token";

/**
 * Token span parser shared by the CodeMirror composer decorations (TUI editor
 * parity): line-leading slash commands, message-leading shell bangs,
 * standalone magic keywords and attachment-mention tokens become paint spans.
 *
 * CodeMirror owns the text and the caret now, so this module only answers
 * "which ranges are tokens"; the host paints `HL_CLASS[kind]` as mark
 * decorations and resolves hover/click from coordinates. A `@名字` candidate
 * is painted ONLY when 名字 resolves against the live chip list, and the same
 * gate drives the send-path expansion so paint and expand cannot disagree.
 * Bare `@path` stays unpainted and unexpanded (print-mode/TUI semantics); a
 * token whose attachment was removed stops resolving and reverts to text.
 */

export type HighlightKind = "slash" | "bang" | "magic" | "mention" | "bot" | "reference";

export interface HighlightSpan {
	start: number;
	end: number;
	kind: HighlightKind;
	/** For `reference` spans: what the token points at, and the label to show
	 *  in its place. Absent on every other kind. */
	reference?: {
		kind: "file" | "folder" | "session" | "plugin" | "rule" | "resource";
		label: string;
		/** Decoded identifier behind `history://`, `plugin://`, `rule://`, or `mcp://`. */
		refId?: string;
	};
}

/** Standalone magic keywords (same prose-boundary regex as the agent and
 *  magic-keyword-tip.tsx: no letters/digits/underscore/slash/hyphen/dot/
 *  paren adjacency — "/ultrathink" or "foo.ultrathink" stay plain). */
const MAGIC_WORDS = ["ultrathink", "orchestrate", "workflowz"] as const;

const KW = (kw: string): RegExp =>
	new RegExp(String.raw`(?<![\p{L}\p{N}_./\\-])(?<!::)${kw}(?![\p{L}\p{N}_/\\-])(?!\.[\p{L}\p{N}_-])(?!\()`, "gu");

/** Line-leading slash commands only — the TUI executes a command only when
 *  it opens the line, so mid-text "/btw" must NOT read as live syntax.
 *  (The daemon dispatches the whole-message head — a mid-draft line-leading
 *  token is an affordance, not a promise; the tip row shares this rule.) */
const LEADING_SLASH_RE = /(^|\n)(\/[^\s/][^\s]*)/gu;

/** Line-leading shell prefix (TUI !/!! parity): "!" or "!!" opening a line
 *  plus the command head. "! cmd" also executes (the send path trims the
 *  body), so inner whitespace rides inside the pill. */
const LEADING_BANG_RE = /(^|\n)(!!?[^\S\n]*[^\s]+)/gu;

/** `@` followed by a session reference or a file path.
 *
 * Inserting from the `@` menu writes the raw token (`history://<id>`,
 * `src/app.ts`) rather than a display name, because that is what the send
 * path forwards and what the read tool resolves. Left as-is it reads as a
 * wall of characters in the composer; this pattern is what lets the editor
 * show it as a chip instead. The path branch requires a separator (or a
 * trailing `/`) so prose like `@张三` stays plain text. */
const AT_REFERENCE_RE = /@(history:\/\/[^\s]+|plugin:\/\/[^\s]+|rule:\/\/[^\s]+|mcp:\/\/[^\s]+|[^\s@]*[/\\][^\s]*)/gu;

function decodeSafe(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

/** Optional display-label resolvers for `plugin://` and `rule://` chips. */
export interface ReferenceLabelResolvers {
	pluginTitle?(id: string): string | undefined;
	ruleTitle?(id: string): string | undefined;
}

/**
 * What an `@` reference points at, plus the label to render for it.
 *
 * A session shows its id's leading slice — the title lives in the session
 * list, which this parser deliberately does not reach into; plugins and rules
 * resolve via optional host caches (falling back to their decoded id); an MCP
 * resource shows its decoded trailing path segment; a path shows its last
 * segment so a deep path still says what it is.
 */
function referenceOf(
	raw: string,
	sessionTitle?: SessionTitleResolver,
	refResolvers?: ReferenceLabelResolvers,
): { kind: "file" | "folder" | "session" | "plugin" | "rule" | "resource"; label: string; refId?: string } | null {
	if (raw.startsWith("history://")) {
		const id = raw.slice("history://".length).split(/[/?#]/)[0] ?? "";
		// A titled session says what the conversation was about; an id slice
		// only says that *some* session was referenced.
		const title = id === "" ? undefined : sessionTitle?.(id)?.trim();
		return {
			kind: "session",
			label: title !== undefined && title !== "" ? title : id.slice(0, 8) || "session",
			...(id ? { refId: id } : {}),
		};
	}
	if (raw.startsWith("plugin://")) {
		const rawId = raw.slice("plugin://".length).split(/[/?#]/)[0] ?? "";
		const id = decodeSafe(rawId).trim();
		if (!id) return null;
		const label = refResolvers?.pluginTitle?.(id)?.trim() || id;
		return { kind: "plugin", label, refId: id };
	}
	if (raw.startsWith("rule://")) {
		const rawId = raw.slice("rule://".length).split(/[?#]/)[0] ?? "";
		const id = decodeSafe(rawId).trim();
		if (!id) return null;
		const label =
			refResolvers?.ruleTitle?.(id)?.trim() ||
			id
				.split(/[/:\\]/)
				.filter(Boolean)
				.at(-1) ||
			id;
		return { kind: "rule", label, refId: id };
	}
	if (raw.startsWith("mcp://")) {
		const inner = raw.slice("mcp://".length).split(/[?#]/)[0] ?? "";
		const segments = inner.split(/[:/\\]+/).filter(Boolean);
		const last = segments.at(-1);
		if (!last) return null;
		return { kind: "resource", label: decodeSafe(last), refId: inner };
	}
	if (raw === "" || raw === "/" || raw === "\\") return null;
	const isFolder = raw.endsWith("/") || raw.endsWith("\\");
	const segments = raw.split(/[/\\]/).filter(Boolean);
	const last = segments.at(-1);
	if (last === undefined) return null;
	return { kind: isFolder ? "folder" : "file", label: last };
}

/** Attachment data behind a mention pill, resolved by the host from its
 *  live chip list. Returning null means "no chip with this name" — the
 *  token is plain text: not painted here, not expanded on send. */
export interface MentionPreview {
	kind: "image" | "file";
	name: string;
	size?: number;
	/** Image thumbnail (data URL) for the hover card. */
	dataUrl?: string;
}

export type MentionResolver = (name: string) => MentionPreview | null;

/** Session id → display title, supplied by the host that owns the session
 *  list. Absent (or returning undefined) falls back to the id slice. */
export type SessionTitleResolver = (sessionId: string) => string | undefined;

/** Bot mention name matcher, supplied by hosts whose conversation can address
 *  bots (`canMentionBots`). */
export type BotMentionResolver = (name: string) => boolean;

export function parseHighlightSpans(
	text: string,
	resolveMention: MentionResolver,
	sessionTitle?: SessionTitleResolver,
	resolveBot?: BotMentionResolver,
	refResolvers?: ReferenceLabelResolvers,
): HighlightSpan[] {
	const spans: HighlightSpan[] = [];
	// "@" references to a file or a session come first: they are whole tokens
	// (a path, a history:// URL) that must render as one chip, and the mention
	// scanner below would otherwise split a path at its slashes.
	for (const m of text.matchAll(AT_REFERENCE_RE)) {
		const idx = m.index ?? 0;
		const raw = m[1] ?? "";
		const reference = referenceOf(raw, sessionTitle, refResolvers);
		if (reference === null) continue;
		spans.push({ start: idx, end: idx + m[0].length, kind: "reference", reference });
	}
	// Mentions next: only candidates that resolve against the live chips or
	// active bots are painted. Pushed BEFORE slash/bang/magic so the stable
	// sort hands equal-start regions to the pill (an attachment or bot named
	// "workflowz" reads as a reference, not the thinking trigger); unresolved
	// candidates stay absent, leaving magic/slash free to claim the region.
	for (const m of parseMentionTokens(text)) {
		if (resolveMention(m.name)) {
			spans.push({ start: m.start, end: m.end, kind: "mention" });
		} else if (resolveBot?.(m.name)) {
			spans.push({ start: m.start, end: m.end, kind: "bot" });
		}
	}
	for (const m of text.matchAll(LEADING_SLASH_RE)) {
		const idx = (m.index ?? 0) + m[1]!.length;
		spans.push({ start: idx, end: idx + m[2]!.length, kind: "slash" });
	}
	for (const m of text.matchAll(LEADING_BANG_RE)) {
		const idx = (m.index ?? 0) + m[1]!.length;
		spans.push({ start: idx, end: idx + m[2]!.length, kind: "bang" });
	}
	for (const w of MAGIC_WORDS) {
		for (const m of text.matchAll(KW(w))) {
			const idx = m.index ?? 0;
			spans.push({ start: idx, end: idx + w.length, kind: "magic" });
		}
	}
	return dedupeSpans(spans.sort((a, b) => a.start - b.start));
}

/** First span wins: later spans that begin inside a painted one are dropped
 *  (the decoration set relies on that non-overlap invariant). "!!workflowz" is
 *  a shell bang, not a thinking trigger. */
function dedupeSpans(sorted: HighlightSpan[]): HighlightSpan[] {
	const out: HighlightSpan[] = [];
	let cursor = -1;
	for (const s of sorted) {
		if (s.start < cursor) continue;
		out.push(s);
		cursor = s.end;
	}
	return out;
}

export const HL_CLASS: Record<HighlightKind, string> = {
	slash: "gui-ta-hl-slash",
	bang: "gui-ta-hl-bang",
	magic: "gui-ta-hl-magic",
	// Mention, bot and reference are the same chip: `use-composer-marks` resolves
	// them to the reference class with a `revealAs` label. This entry remains the
	// fallback for a mark built with `mentionName` but no label — that path still
	// hides the `@` and paints the plain text run.
	mention: "gui-ta-hl-mention",
	bot: "gui-ta-ref",
	reference: "gui-ta-ref",
};
