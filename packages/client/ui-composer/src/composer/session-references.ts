/**
 * `@`-referenced conversations, made legible to the model.
 *
 * The `@history://<id>` token in the draft paints a chip for the reader, but on
 * its own the model receives only an opaque id: no title, and nothing that says
 * "this is a conversation you should read". The reference client appends a
 * `<referenced_sessions>` block naming each cited conversation (id, title, and
 * a pointer the read tool resolves) before the prompt leaves. This is that
 * client-side step for MusePi — `history://<id>` is the pointer here, resolved
 * by the `read` tool.
 */

const SESSION_TOKEN_RE = /@history:\/\/([A-Za-z0-9_-]+)/g;

export interface ReferencedSession {
	id: string;
	title: string;
}

/** Unique session ids cited by `@history://<id>` tokens, in first-seen order. */
export function extractReferencedSessions(text: string): string[] {
	const ids: string[] = [];
	const seen = new Set<string>();
	for (const match of text.matchAll(SESSION_TOKEN_RE)) {
		const id = match[1];
		if (!id || seen.has(id)) continue;
		seen.add(id);
		ids.push(id);
	}
	return ids;
}

function xmlAttr(value: string): string {
	return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function renderReferencedSessions(sessions: readonly ReferencedSession[]): string {
	if (sessions.length === 0) return "";
	const lines = sessions.map(
		session =>
			`<session id="${xmlAttr(session.id)}" title="${xmlAttr(session.title)}" ref="history://${xmlAttr(session.id)}" />`,
	);
	return ["<referenced_sessions>", ...lines, "</referenced_sessions>"].join("\n");
}

/** Append the reference block for every `@history://<id>` in `text`. Returns
 *  `text` unchanged when it cites no conversation. */
export function withSessionReferences(text: string, titleOf: (id: string) => string | undefined): string {
	const ids = extractReferencedSessions(text);
	if (ids.length === 0) return text;
	const block = renderReferencedSessions(ids.map(id => ({ id, title: titleOf(id)?.trim() || id })));
	return block ? `${text}\n\n${block}` : text;
}
