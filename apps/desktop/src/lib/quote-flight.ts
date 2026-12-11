/**
 * The hand-off, made visible: a chip carrying the pressed control's label
 * flies from it onto the composer and lands fading (the reference centre's
 * FlyingQuote — the destination is seen before the view swaps).
 *
 * The chip is a solid-paint clone, not a glass pane, so its landing fade is
 * the leaving-element exception to the glass-motion norm; the travel
 * itself is transform-only on the clone. No composer mounted (the inbox
 * page owns the surface), reduced motion, or motion-off → no flight, and
 * the caller's staged prefill still carries the hand-off.
 */

/** How long the chip kept a fallback removal in case `onfinish` never fires. */
const FALLBACK_REMOVE_MS = 700;

export function flyToComposer(source: HTMLElement): boolean {
	if (typeof document === "undefined") return false;
	if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true) return false;
	if (document.documentElement.classList.contains("gui-motion-off")) return false;
	const target = document.querySelector<HTMLElement>(".gui-composer-editor");
	if (!target) return false;
	const from = source.getBoundingClientRect();
	const to = target.getBoundingClientRect();
	if (from.width <= 0 || to.width <= 0) return false;

	const chip = document.createElement("div");
	chip.className = "gui-quote-flight";
	chip.setAttribute("aria-hidden", "true");
	chip.textContent = (source.getAttribute("aria-label") ?? source.textContent ?? "").trim().slice(0, 64);
	Object.assign(chip.style, {
		left: `${from.left}px`,
		top: `${from.top}px`,
		width: `${from.width}px`,
		height: `${from.height}px`,
	});
	document.body.appendChild(chip);

	const dx = to.left + to.width / 2 - (from.left + from.width / 2);
	const dy = to.top + to.height / 2 - (from.top + from.height / 2);
	const scale = Math.min(1.6, Math.max(0.6, to.width / from.width));
	const landed = `translate(${dx}px, ${dy}px) scale(${scale})`;
	const flight = chip.animate(
		[
			{ transform: "none", opacity: 1 },
			{ transform: landed, opacity: 1, offset: 0.78 },
			{ transform: landed, opacity: 0 },
		],
		{ duration: 420, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
	);
	const remove = (): void => chip.remove();
	flight.onfinish = remove;
	window.setTimeout(remove, FALLBACK_REMOVE_MS);
	return true;
}
