/**
 * Align happy-dom's `selectionchange` event timing with the W3C Selection API.
 *
 * happy-dom's `Selection.#associateRange()` dispatches `selectionchange`
 * synchronously inside `collapse()` / `addRange()`. CodeMirror 6 calls
 * `selection.collapse()` inside `EditorView.update()` while `updateState` is
 * non-idle, so synchronous re-entry invokes `onSelectionChange -> flush ->
 * EditorView.update()` and throws "Calls to EditorView.update are not allowed
 * while an update is in progress".
 *
 * Per the W3C spec, `selectionchange` is queued asynchronously and coalesced
 * per document. Patching `Document.prototype.dispatchEvent` on each registered
 * happy-dom Window fixes every CodeMirror test without altering production code.
 */
const PATCHED = Symbol.for("musepi.happyDomSelectionChangePatched");

export function patchHappyDomSelectionChange(): void {
	const doc = (globalThis as { document?: { dispatchEvent?: unknown } }).document;
	const proto = doc ? (Object.getPrototypeOf(doc) as Record<PropertyKey, unknown> | null) : null;
	if (!proto || proto[PATCHED]) return;
	const original = doc?.dispatchEvent;
	if (typeof original !== "function") return;

	const pending = new WeakSet<object>();
	const flushing = new WeakSet<object>();

	proto.dispatchEvent = function patchedDispatchEvent(this: object, event: Event): boolean {
		if (event?.type === "selectionchange" && !flushing.has(this)) {
			if (!pending.has(this)) {
				pending.add(this);
				queueMicrotask(() => {
					pending.delete(this);
					// Skip if the happy-dom window was already torn down between tests.
					if (!(this as { defaultView?: unknown }).defaultView) return;
					flushing.add(this);
					try {
						original.call(this, event);
					} finally {
						flushing.delete(this);
					}
				});
			}
			return true;
		}
		return original.call(this, event);
	};
	proto[PATCHED] = true;
}
