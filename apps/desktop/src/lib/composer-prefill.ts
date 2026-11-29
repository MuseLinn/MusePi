/**
 * Put text into the session composer from outside it — the notification
 * detail's "fix with agent" hand-off, and any other surface that stages a
 * prompt.
 *
 * The composer keeps its text in component state, so writing storage would not
 * surface until a session switch — and the two draft stores in the tree are
 * not even the same keys. What both composer skins DO share is a window event,
 * `musepi-gui-insert-text`: the terminal and the settings page append a
 * selection through it, and the welcome composer (no session yet) listens for
 * it too. That channel is the contract here; reaching for the editor's DOM was
 * a parallel path that missed whenever no composer was mounted, which is why
 * the hand-off silently did nothing.
 *
 * The event can arrive before the surface exists: the caller usually switches
 * to the chat view in the same gesture and the composer mounts a frame later.
 * So the text is staged for a short window and delivered once a composer
 * appears.
 */

/** The window event both composer skins listen for. */
export const INSERT_TEXT_EVENT = "musepi-gui-insert-text";

/** How long a staged prompt keeps trying to reach a composer. Long enough for
 *  a view swap plus an editor mount, short enough that a prompt cannot surface
 *  minutes later under unrelated typing. */
const STAGE_WINDOW_MS = 4000;
const POLL_MS = 60;

/**
 * True when a chat surface (either skin) is mounted.
 *
 * Keyed on the class `ComposerEditor` always renders, not on
 * `data-composer-input`: that marker belongs to the session skin alone — the
 * welcome composer focuses itself and deliberately omits it — and the welcome
 * surface is exactly where this hand-off usually lands.
 */
function composerMounted(): boolean {
	return document.querySelector(".gui-composer-editor") !== null;
}

/** Deliver through the shared channel the composer listens on. */
function deliver(text: string): void {
	window.dispatchEvent(new CustomEvent(INSERT_TEXT_EVENT, { detail: { text } }));
}

/**
 * Seed the composer with `text` and focus it.
 *
 * Returns true when the text was delivered or staged. A caller that switches
 * views in the same gesture can therefore trust it: the staged delivery runs
 * once the composer appears.
 */
export function prefillComposer(text: string): boolean {
	if (!text) return false;
	if (composerMounted()) {
		deliver(text);
		return true;
	}
	// Nothing mounted yet — the chat surface is still swapping in. Keep trying
	// for a moment, then stop rather than appending into unrelated typing.
	const deadline = Date.now() + STAGE_WINDOW_MS;
	const tick = (): void => {
		if (composerMounted()) {
			deliver(text);
			return;
		}
		if (Date.now() > deadline) return;
		window.setTimeout(tick, POLL_MS);
	};
	window.setTimeout(tick, POLL_MS);
	return true;
}
