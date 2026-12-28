import { motionDisabled } from "@musepi/client-motion/client";

/**
 * Composer → transcript WAAPI FLIP send flight engine (inspired by OpenCode
 * Rune's `launch_queued` + `thumb_flight` matched transitions).
 *
 * Captures the composer editor box and up to four visible image thumbnails
 * right before send clears the editor, then flies GPU-only `transform` +
 * `opacity` ghost clones directly into the newly mounted user message bubble
 * and image stack. Zero React re-renders, zero layout thrash, auto-expiring
 * and safely canceled on session switches, rapid re-sends, or reduced motion.
 */

const FLIGHT_TTL_MS = 1400;
const MAX_IMAGE_GHOSTS = 4;
const TEXT_FLIGHT_MS = 320;
const IMAGE_FLIGHT_MS = 360;
const IMAGE_STAGGER_MS = 24;
const SPRING_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const GHOST_Z_INDEX = "1200";

interface RectLike {
	left: number;
	top: number;
	width: number;
	height: number;
}

interface ImageOrigin {
	src: string;
	rect: RectLike;
	borderRadius: string;
}

interface TextStyleSnapshot {
	color: string;
	fontFamily: string;
	fontSize: string;
	fontWeight: string;
	lineHeight: string;
	background: string;
	borderRadius: string;
}

interface PendingFlight {
	scopeKey: string | null;
	capturedAt: number;
	text: string;
	textRect: RectLike;
	textStyle: TextStyleSnapshot;
	images: ImageOrigin[];
}

interface ActiveFlight {
	ghosts: HTMLElement[];
	animations: Animation[];
	landingNodes: Array<{ el: HTMLElement; prevAttr: string | undefined }>;
	cleanupTimer: number;
}

let pendingFlight: PendingFlight | null = null;
const activeFlights = new Set<ActiveFlight>();

function flightAllowed(): boolean {
	if (typeof window === "undefined" || typeof document === "undefined") return false;
	if (motionDisabled()) return false;
	if (document.documentElement.dataset.perfTier === "performance") return false;
	try {
		if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
	} catch {
		// matchMedia unavailable
	}
	return typeof Element !== "undefined" && typeof Element.prototype.animate === "function";
}

function toRectLike(rect: DOMRect): RectLike {
	return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function validFlightImageSrc(raw: string): boolean {
	return /^(?:data:image\/|blob:|file:|https?:\/\/)/i.test(raw);
}

function readTextSnapshot(el: Element): TextStyleSnapshot {
	const cs = getComputedStyle(el);
	return {
		color: cs.color || "#e5e5e7",
		fontFamily: cs.fontFamily || "inherit",
		fontSize: cs.fontSize || "14px",
		fontWeight: cs.fontWeight || "400",
		lineHeight: cs.lineHeight || "1.45",
		background: "color-mix(in oklab, var(--color-surface-raised, var(--bg-raised, #242428)) 92%, transparent)",
		borderRadius: "var(--radius-xl, 12px)",
	};
}

/**
 * Cancel all in-flight ghosts and restore landing nodes immediately.
 * Called on rapid consecutive sends, session teardown, or unmount.
 */
export function cancelActiveSendFlights(): void {
	for (const flight of activeFlights) {
		window.clearTimeout(flight.cleanupTimer);
		for (const anim of flight.animations) {
			try {
				anim.cancel();
			} catch {
				// already finished
			}
		}
		for (const ghost of flight.ghosts) ghost.remove();
		for (const { el, prevAttr } of flight.landingNodes) {
			if (prevAttr === undefined) delete el.dataset.flightLanding;
			else el.dataset.flightLanding = prevAttr;
		}
	}
	activeFlights.clear();
}

/**
 * Snapshot composer text and visible image thumbnails immediately before the
 * send path clears the input.
 */
export function captureSendFlight(
	composerRoot: Element | null | undefined,
	text: string,
	options?: { images?: readonly string[]; scopeKey?: string | null },
): boolean {
	if (!composerRoot || !flightAllowed()) return false;
	const trimmed = text.trim();
	const fallbackImages = (options?.images ?? []).filter(validFlightImageSrc).slice(0, MAX_IMAGE_GHOSTS);
	if (!trimmed && fallbackImages.length === 0) return false;

	const editor =
		composerRoot.querySelector<HTMLElement>(".musepi-composer-editor, textarea, [contenteditable='true']") ??
		(composerRoot as HTMLElement);
	const rawRect = editor.getBoundingClientRect();
	if (rawRect.width < 2 || rawRect.height < 2) return false;
	const textRect = toRectLike(rawRect);

	const images: ImageOrigin[] = [];
	const thumbs = composerRoot.querySelectorAll<HTMLImageElement>("img[src]");
	for (const img of thumbs) {
		if (images.length >= MAX_IMAGE_GHOSTS) break;
		const src = img.getAttribute("src") ?? "";
		if (!validFlightImageSrc(src)) continue;
		const r = img.getBoundingClientRect();
		if (r.width < 16 || r.height < 16) continue;
		images.push({
			src,
			rect: toRectLike(r),
			borderRadius: getComputedStyle(img).borderRadius || "8px",
		});
	}
	if (images.length === 0 && fallbackImages.length > 0) {
		for (let i = 0; i < fallbackImages.length; i++) {
			images.push({
				src: fallbackImages[i]!,
				rect: {
					left: textRect.left + i * 44,
					top: Math.max(0, textRect.top - 48),
					width: 40,
					height: 40,
				},
				borderRadius: "8px",
			});
		}
	}

	pendingFlight = {
		scopeKey: options?.scopeKey ?? null,
		capturedAt: performance.now(),
		text: trimmed.slice(0, 180),
		textRect,
		textStyle: readTextSnapshot(editor),
		images,
	};
	return true;
}

/** Check whether a non-expired pending flight matches the given session scope. */
export function hasPendingSendFlight(scopeKey?: string | null): boolean {
	if (!pendingFlight) return false;
	if (performance.now() - pendingFlight.capturedAt > FLIGHT_TTL_MS) {
		pendingFlight = null;
		return false;
	}
	if (pendingFlight.scopeKey === null) return true;
	return pendingFlight.scopeKey === (scopeKey ?? null);
}

function buildTextGhost(flight: PendingFlight, targetRect: RectLike): HTMLElement {
	const node = document.createElement("div");
	node.className = "tr-send-flight-ghost tr-send-flight-ghost--text";
	node.setAttribute("aria-hidden", "true");
	node.textContent = flight.text;
	node.style.position = "fixed";
	node.style.top = "0";
	node.style.left = "0";
	node.style.margin = "0";
	node.style.width = `${Math.max(24, targetRect.width)}px`;
	node.style.maxHeight = `${Math.max(28, Math.min(targetRect.height, 140))}px`;
	node.style.overflow = "hidden";
	node.style.padding = "8px 12px";
	node.style.boxSizing = "border-box";
	node.style.pointerEvents = "none";
	node.style.zIndex = GHOST_Z_INDEX;
	node.style.transformOrigin = "top left";
	node.style.willChange = "transform, opacity";
	node.style.whiteSpace = "pre-wrap";
	node.style.wordBreak = "break-word";
	node.style.color = flight.textStyle.color;
	node.style.fontFamily = flight.textStyle.fontFamily;
	node.style.fontSize = flight.textStyle.fontSize;
	node.style.fontWeight = flight.textStyle.fontWeight;
	node.style.lineHeight = flight.textStyle.lineHeight;
	node.style.background = flight.textStyle.background;
	node.style.borderRadius = flight.textStyle.borderRadius;
	node.style.border = "1px solid color-mix(in oklab, var(--border, rgba(255,255,255,0.14)) 90%, transparent)";
	node.style.boxShadow = "0 10px 28px -10px rgba(0, 0, 0, 0.36)";
	return node;
}

function buildImageGhost(origin: ImageOrigin, targetRect: RectLike): HTMLElement {
	const img = document.createElement("img");
	img.className = "tr-send-flight-ghost tr-send-flight-ghost--img";
	img.setAttribute("aria-hidden", "true");
	img.alt = "";
	img.src = origin.src;
	img.style.position = "fixed";
	img.style.top = "0";
	img.style.left = "0";
	img.style.margin = "0";
	img.style.width = `${Math.max(20, targetRect.width)}px`;
	img.style.height = `${Math.max(20, targetRect.height)}px`;
	img.style.objectFit = "cover";
	img.style.pointerEvents = "none";
	img.style.zIndex = GHOST_Z_INDEX;
	img.style.transformOrigin = "top left";
	img.style.willChange = "transform, opacity";
	img.style.borderRadius = origin.borderRadius;
	img.style.boxShadow = "0 12px 28px -10px rgba(0, 0, 0, 0.42)";
	return img;
}

/**
 * Consume the pending flight and animate GPU ghost clones from the captured
 * composer coordinates directly into the newly rendered user message row.
 */
export function playSendFlight(targetRow: HTMLElement | null, options?: { scopeKey?: string | null }): boolean {
	if (!targetRow || !flightAllowed() || !hasPendingSendFlight(options?.scopeKey)) return false;
	const flight = pendingFlight!;
	pendingFlight = null;

	const bodyTarget =
		targetRow.querySelector<HTMLElement>(".tr-md, .tr-prose") ??
		targetRow.querySelector<HTMLElement>(".tr-body") ??
		targetRow;
	const bodyRect = bodyTarget.getBoundingClientRect();
	if (bodyRect.width < 2 || bodyRect.height < 2) return false;

	cancelActiveSendFlights();

	const ghosts: HTMLElement[] = [];
	const animations: Animation[] = [];
	const landingNodes: Array<{ el: HTMLElement; prevAttr: string | undefined }> = [];
	const markLanding = (el: HTMLElement): void => {
		landingNodes.push({ el, prevAttr: el.dataset.flightLanding });
		el.dataset.flightLanding = "1";
	};

	const rowRoot = targetRow.closest<HTMLElement>(".tr-row--user") ?? targetRow;
	markLanding(rowRoot);

	// 1. Text message FLIP flight.
	if (flight.text) {
		const startDx = flight.textRect.left;
		const startDy = flight.textRect.top;
		const scaleX = Math.max(0.45, Math.min(1.6, flight.textRect.width / Math.max(24, bodyRect.width)));
		const scaleY = Math.max(
			0.55,
			Math.min(1.5, flight.textRect.height / Math.max(24, Math.min(bodyRect.height, 140))),
		);
		const ghost = buildTextGhost(flight, bodyRect);
		document.body.appendChild(ghost);
		ghosts.push(ghost);

		const textAnim = ghost.animate(
			[
				{ transform: `translate3d(${startDx}px, ${startDy}px, 0) scale(${scaleX}, ${scaleY})`, opacity: 0.94 },
				{
					transform: `translate3d(${bodyRect.left}px, ${bodyRect.top}px, 0) scale(1, 1)`,
					opacity: 0.98,
					offset: 0.78,
				},
				{ transform: `translate3d(${bodyRect.left}px, ${bodyRect.top}px, 0) scale(1, 1)`, opacity: 0 },
			],
			{ duration: TEXT_FLIGHT_MS, easing: SPRING_EASE, fill: "forwards" },
		);
		animations.push(textAnim);

		const revealAnim = bodyTarget.animate([{ opacity: 0 }, { opacity: 0, offset: 0.42 }, { opacity: 1 }], {
			duration: TEXT_FLIGHT_MS,
			easing: SPRING_EASE,
			fill: "none",
		});
		animations.push(revealAnim);
	}

	// 2. Attached image thumbnail FLIP flights (OpenCode thumb_flight parity).
	if (flight.images.length > 0) {
		const destImgs = Array.from(targetRow.querySelectorAll<HTMLElement>(".tr-img-stack-card img, img"));
		const stackFallback = targetRow.querySelector<HTMLElement>(".tr-img-stack");
		const fallbackRect = stackFallback?.getBoundingClientRect() ?? bodyRect;

		flight.images.forEach((origin, idx) => {
			const destEl = destImgs[idx] ?? destImgs[0] ?? null;
			const destRect = destEl ? toRectLike(destEl.getBoundingClientRect()) : toRectLike(fallbackRect);
			if (destRect.width < 2 || destRect.height < 2) return;
			const scaleX = Math.max(0.25, Math.min(2, origin.rect.width / destRect.width));
			const scaleY = Math.max(0.25, Math.min(2, origin.rect.height / destRect.height));
			const ghost = buildImageGhost(origin, destRect);
			document.body.appendChild(ghost);
			ghosts.push(ghost);
			const delay = idx * IMAGE_STAGGER_MS;
			const imgAnim = ghost.animate(
				[
					{
						transform: `translate3d(${origin.rect.left}px, ${origin.rect.top}px, 0) scale(${scaleX}, ${scaleY})`,
						opacity: 0.96,
					},
					{
						transform: `translate3d(${destRect.left}px, ${destRect.top}px, 0) scale(1.03, 1.03)`,
						opacity: 1,
						offset: 0.72,
					},
					{ transform: `translate3d(${destRect.left}px, ${destRect.top}px, 0) scale(1, 1)`, opacity: 0 },
				],
				{ duration: IMAGE_FLIGHT_MS, delay, easing: SPRING_EASE, fill: "forwards" },
			);
			animations.push(imgAnim);
			if (destEl && idx === 0) {
				animations.push(
					destEl.animate([{ opacity: 0 }, { opacity: 0, offset: 0.45 }, { opacity: 1 }], {
						duration: IMAGE_FLIGHT_MS + delay,
						easing: SPRING_EASE,
						fill: "none",
					}),
				);
			}
		});
	}

	if (ghosts.length === 0) {
		for (const { el, prevAttr } of landingNodes) {
			if (prevAttr === undefined) delete el.dataset.flightLanding;
			else el.dataset.flightLanding = prevAttr;
		}
		return false;
	}

	const maxMs = Math.max(TEXT_FLIGHT_MS, IMAGE_FLIGHT_MS + flight.images.length * IMAGE_STAGGER_MS) + 120;
	let finished = false;
	const cleanup = (): void => {
		if (finished) return;
		finished = true;
		window.clearTimeout(active.cleanupTimer);
		for (const ghost of ghosts) ghost.remove();
		for (const { el, prevAttr } of landingNodes) {
			if (prevAttr === undefined) delete el.dataset.flightLanding;
			else el.dataset.flightLanding = prevAttr;
		}
		activeFlights.delete(active);
	};
	const active: ActiveFlight = {
		ghosts,
		animations,
		landingNodes,
		cleanupTimer: window.setTimeout(cleanup, maxMs),
	};
	activeFlights.add(active);
	Promise.allSettled(animations.map(a => a.finished)).then(cleanup, cleanup);
	return true;
}
