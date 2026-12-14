/**
 * Shared typing driver for React controlled fields under happy-dom.
 *
 * Why the full key sequence: with happy-dom 20.14 + React 19, writing via
 * the prototype setter and dispatching a bare `input` event no longer
 * reaches React's onChange (the value tracker swallows it — native and
 * onInput listeners fire, onChange never does; verified by probe in
 * #W210/#W214). A real key sequence (keydown→keypress→input→keyup) after
 * the native set drives onChange again, the way a person's typing does.
 *
 * Keep in sync with the sibling copy in packages/client-core/test/ — the
 * two test trees cannot import each other's files.
 */
export function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
	const proto =
		el instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
	Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
	el.focus();
	for (const type of ["keydown", "keypress", "input", "keyup"] as const) {
		el.dispatchEvent(new window.KeyboardEvent(type, { bubbles: true, key: value.slice(-1) }));
	}
}

/** Selects ride the native `change` event (no key sequence exists). */
export function setSelectValue(el: HTMLSelectElement, value: string): void {
	Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")?.set?.call(el, value);
	el.dispatchEvent(new window.Event("change", { bubbles: true }));
}
