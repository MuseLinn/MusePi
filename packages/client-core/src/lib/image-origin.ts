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
import { motionDisabled } from "@musepi/client-motion/client";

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

/**
 * Landing veil: a copy of the picture laid over the origin's rect,
 * fading out over ~160ms (`tr-img-lb-veil` in image-lightbox.css). The
 * origin itself is restored underneath in the same commit, so the photo
 * never pops — only what the page draws OVER it (a transcript fade band,
 * a chip's glass) softens in. Mount it immediately BEFORE unmarking.
 * No-ops when motion is off, the element is gone, or its rect is empty.
 */
export function veilImageOrigin(el: HTMLElement | null | undefined, src: string | undefined): void {
	if (!el?.isConnected || !src || motionDisabled()) return;
	const rect = el.getBoundingClientRect();
	if (!(rect.width > 0) || !(rect.height > 0)) return;
	if (!Number.isFinite(rect.left) || !Number.isFinite(rect.top)) return;
	const img = el instanceof HTMLImageElement ? el : el.querySelector<HTMLImageElement>("img");
	const veil = document.createElement("img");
	veil.src = src;
	veil.alt = "";
	veil.setAttribute("aria-hidden", "true");
	veil.draggable = false;
	veil.className = "tr-img-lb-veil";
	veil.style.left = `${rect.left}px`;
	veil.style.top = `${rect.top}px`;
	veil.style.width = `${rect.width}px`;
	veil.style.height = `${rect.height}px`;
	if (img) {
		const style = getComputedStyle(img);
		veil.style.objectFit = style.objectFit && style.objectFit !== "fill" ? style.objectFit : "contain";
		veil.style.borderRadius = style.borderTopLeftRadius;
	}
	document.body.appendChild(veil);
	window.setTimeout(() => veil.remove(), 200);
}
