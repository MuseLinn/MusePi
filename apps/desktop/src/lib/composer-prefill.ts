/**
 * Put text into the session composer from outside it — the notification
 * detail's "fix with agent" hand-off, and any other surface that stages a
 * prompt.
 *
 * The composer owns a CodeMirror view, and a draft restore is keyed by
 * connection + session. Writing the draft store alone would not surface in the
 * open composer until a session switch, so this inserts into the live editor
 * when one is mounted and falls back to the draft store when it is not (the
 * reader is on the inbox page, not in a chat).
 */

import { EditorView } from "@codemirror/view";
import { draftKey, writeDraft } from "@musepi/client-core/src/lib/drafts";

/**
 * The live composer editor, if a chat surface is mounted.
 *
 * `.gui-composer-editor[data-composer-input]` is the host `ComposerEditor`
 * renders and both skins stamp. It used to look for `.gui-composer`, a class no
 * real surface ever had — only stylesheets and test fixtures used that name —
 * so the lookup missed in the running app and every hand-off silently did
 * nothing while its test passed against the fixture.
 */
function composerEditor(): HTMLElement | null {
	return document.querySelector<HTMLElement>(".gui-composer-editor[data-composer-input]");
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
	const host = composerEditor();
	if (host) {
		// CodeMirror first: `findFromDOM` accepts the host and resolves the view
		// whose `dom` sits inside it, which is the only path that keeps undo
		// history and the mention popover consistent.
		const view = EditorView.findFromDOM(host) ?? EditorView.findFromDOM(host.querySelector(".cm-editor") ?? host);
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
		// A plain textarea skin, either at the host or one level in: the host the
		// app renders is a wrapper `div`, so testing the host itself alone left a
		// textarea composer untouched while still reporting success.
		const textarea = host instanceof HTMLTextAreaElement ? host : host.querySelector<HTMLTextAreaElement>("textarea");
		if (textarea) {
			textarea.focus();
			textarea.value = `${textarea.value}${text}`;
			textarea.dispatchEvent(new Event("input", { bubbles: true }));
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
