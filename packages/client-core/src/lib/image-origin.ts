/**
 * The origin-hide contract for image preview flights: while a preview is
 * open (and while its image is still flying home), the thumbnail it grew
 * out of is hidden on the page, so the dimmed page behind the preview
 * never shows a second copy of the picture. `visibility` (not `display`)
 * keeps the layout slot, so nothing reflows and a flight can still be
 * measured against the hidden rect.
 *
 * One mark exists at a time: marking a new origin (a gallery step) moves
 * the mark, and a disconnected element can never hold it. The lightbox
 * marks its `originEl` while open; on the WAAPI/fade paths it unmarks at
 * exit landing, while on the View Transition path the host unmarks in the
 * transition's `onFinished` (see `ImageLightbox`).
 */
export const IMAGE_ORIGIN_ATTR = "data-image-origin-hidden";

let current: HTMLElement | null = null;

export function markImageOrigin(el: HTMLElement | null | undefined): void {
	if (current && current !== el) current.removeAttribute(IMAGE_ORIGIN_ATTR);
	current = el?.isConnected ? el : null;
	current?.setAttribute(IMAGE_ORIGIN_ATTR, "");
}

/** Unmarks `el`, or whatever is currently marked when `el` is omitted. */
export function unmarkImageOrigin(el?: HTMLElement | null): void {
	const target = el === undefined ? current : el;
	if (!target) return;
	target.removeAttribute(IMAGE_ORIGIN_ATTR);
	if (target === current) current = null;
}

export function markedImageOrigin(): HTMLElement | null {
	return current;
}
