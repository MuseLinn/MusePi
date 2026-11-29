/**
 * Put text into the session composer from outside it — the notification
 * detail's "fix with agent" hand-off.
 *
 * The composer owns a CodeMirror view, and a draft restore is keyed by
 * connection + session. Writing the draft store alone would not surface in the
 * open composer until a session switch, so this inserts into the live editor
 * when one is mounted and falls back to the draft store when it is not (the
 * reader is on the inbox page, not in a chat).
 */

import { EditorView } from "@codemirror/view";
import { draftKey, writeDraft } from "@musepi/client-core/src/lib/drafts";

/** The live composer editor, if a chat surface is mounted. */
function composerEditor(): HTMLElement | null {
	return document.querySelector<HTMLElement>(".gui-composer [contenteditable='true'], .gui-composer textarea");
}

/**
 * Seed the composer with `text` and focus it.
 *
 * `scope`/`sessionId` address the draft the composer would restore, so a
 * prefill survives even when no editor is mounted yet. Returns false when
 * neither surface was reachable — the caller then says so instead of leaving a
 * button that looked like it worked.
 */
export function prefillComposer(text: string, target: { scope?: string; sessionId?: string | null } = {}): boolean {
	if (!text) return false;
	const editor = composerEditor();
	if (editor) {
		const view = EditorView.findFromDOM(editor);
		if (view) {
			const end = view.state.doc.length;
			view.dispatch({
				changes: { from: end, to: end, insert: text },
				selection: { anchor: end + text.length },
				userEvent: "input.paste",
			});
			view.focus();
			return true;
		}
		if (editor instanceof HTMLTextAreaElement) {
			editor.focus();
			editor.value = `${editor.value}${text}`;
			editor.dispatchEvent(new Event("input", { bubbles: true }));
			return true;
		}
	}
	if (target.scope) {
		const key = draftKey(target.scope, target.sessionId ?? null);
		writeDraft(key, text);
		return true;
	}
	return false;
}
