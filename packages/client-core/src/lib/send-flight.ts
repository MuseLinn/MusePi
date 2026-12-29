import {
	createFlightTimeline,
	type EffectHandle,
	getSendFlightCurve,
	motionDisabled,
	playSendLandingEffect,
	readSendFlightCurve,
	readSendFlightEffect,
} from "@musepi/client-motion";

/**
 * Composer → transcript zero-style-shift send-flight engine.
 *
 * The real mounted user bubble (`.tr-md` / `.tr-prose`) flies in its exact
 * resting visual appearance — same computed background, border, asymmetric
 * `border-radius`, 3-layer `box-shadow`, typography, and locked final line
 * wrapping — so there is ZERO style snap between the final flight frame and
 * rest.
 *
 * While flying, the bubble is briefly promoted to `position: fixed` at its
 * resting viewport rect (with its parent slot reserving the exact box size)
 * so travel out of the composer is never clipped by `.tr-root`'s scrollport.
 * Prior visible rows glide upward on the exact same `document.timeline` clock
 * (`t0`), and the selected landing effect (`poof-random` by default) fires at
 * physical touchdown (`timeline.landingMs`).
 */

const FLIGHT_TTL_MS = 1400;
const MAX_IMAGE_GHOSTS = 4;
const IMAGE_FLIGHT_MS = 360;
const IMAGE_STAGGER_MS = 24;
const SPRING_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const FLIGHT_Z_INDEX = "1200";
const MAX_PRIOR_GLIDE_ROWS = 14;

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

interface PendingFlight {
	scopeKey: string | null;
	capturedAt: number;
	hasText: boolean;
	textRect: RectLike;
	images: ImageOrigin[];
}

interface RestorableStyle {
	el: HTMLElement;
	cssText: string;
	prevFlyingAttr: string | undefined;
}

interface ActiveFlight {
	ghosts: HTMLElement[];
	animations: Animation[];
	effectHandles: EffectHandle[];
	landingNodes: Array<{ el: HTMLElement; prevAttr: string | undefined }>;
	restorables: RestorableStyle[];
	raf1: number;
	raf2: number;
	effectTimer: number;
	cleanupTimer: number;
	cleanup(): void;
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

/**
 * Cancel all in-flight bubble transitions, landing effects, and image ghosts,
 * immediately restoring inline styles and `data-flight-landing` attributes.
 */
export function cancelActiveSendFlights(): void {
	for (const flight of [...activeFlights]) {
		flight.cleanup();
	}
}

/**
 * Snapshot composer coordinates and up to four visible image thumbnails
 * immediately before the send path clears the input.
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
		hasText: trimmed.length > 0,
		textRect,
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
	img.style.zIndex = FLIGHT_Z_INDEX;
	img.style.transformOrigin = "top left";
	img.style.willChange = "transform, opacity";
	img.style.borderRadius = origin.borderRadius;
	img.style.boxShadow = "0 12px 28px -10px rgba(0, 0, 0, 0.42)";
	return img;
}

function collectPriorRows(targetRow: HTMLElement): HTMLElement[] {
	const vrow = targetRow.closest<HTMLElement>(".tr-vrow");
	if (!vrow) return [];
	const rows: HTMLElement[] = [];
	let cursor = vrow.previousElementSibling;
	while (cursor && rows.length < MAX_PRIOR_GLIDE_ROWS) {
		if (cursor instanceof HTMLElement && cursor.classList.contains("tr-vrow")) {
			const rect = cursor.getBoundingClientRect();
			if (rect.bottom > -40) rows.push(cursor);
		}
		cursor = cursor.previousElementSibling;
	}
	return rows;
}

function syncStartTime(animations: Animation[]): void {
	let now: CSSNumberish | number | null = null;
	try {
		now = document.timeline?.currentTime ?? null;
	} catch {
		now = null;
	}
	for (const anim of animations) {
		try {
			if (now !== null) anim.startTime = now;
			else anim.play();
		} catch {
			try {
				anim.play();
			} catch {
				// ignore unsupported animation playback APIs
			}
		}
	}
}

export interface PlaySendFlightOptions {
	scopeKey?: string | null;
	/** Override the active curve preset (used by live settings previews & probes). */
	curveId?: string;
	/** Override the active landing effect preset. */
	effectId?: string;
	/** Playback speed multiplier (`1` normal, `0.3` slow motion). */
	playbackRate?: number;
}

/**
 * Consume the pending flight and animate the real mounted user bubble from the
 * captured composer coordinates into its resting slot with zero style shift.
 */
export function playSendFlight(targetRow: HTMLElement | null, options?: PlaySendFlightOptions): boolean {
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

	const playbackRate = Math.max(0.15, Math.min(4, options?.playbackRate ?? 1));
	const curve = getSendFlightCurve(options?.curveId ?? readSendFlightCurve());
	const effectId = options?.effectId ?? readSendFlightEffect();

	const ghosts: HTMLElement[] = [];
	const animations: Animation[] = [];
	const effectHandles: EffectHandle[] = [];
	const landingNodes: Array<{ el: HTMLElement; prevAttr: string | undefined }> = [];
	const restorables: RestorableStyle[] = [];

	const markLanding = (el: HTMLElement): void => {
		landingNodes.push({ el, prevAttr: el.dataset.flightLanding });
		el.dataset.flightLanding = "1";
	};
	const saveStyle = (el: HTMLElement): void => {
		restorables.push({ el, cssText: el.style.cssText, prevFlyingAttr: el.dataset.flying });
	};

	const rowRoot = targetRow.closest<HTMLElement>(".tr-row--user") ?? targetRow;
	markLanding(rowRoot);

	let timelineDurationMs = 0;
	let landingMs = 0;

	// 1. Real-bubble zero-style-shift spring flight.
	if (flight.hasText) {
		const startDx = flight.textRect.left + flight.textRect.width - (bodyRect.left + bodyRect.width);
		const startDy = flight.textRect.top + flight.textRect.height - (bodyRect.top + bodyRect.height);
		const travelY = Math.max(Math.abs(startDy), Math.hypot(startDx, startDy), 48);
		const clampedDx = Math.max(-420, Math.min(420, startDx));
		const clampedDy = Math.max(-220, Math.min(360, startDy));
		const startScale = Math.max(0.84, Math.min(1.06, flight.textRect.width / Math.max(48, bodyRect.width)));

		const timeline = createFlightTimeline(curve, travelY);
		timelineDurationMs = timeline.durationMs;
		landingMs = timeline.landingMs;

		// Preserve parent slot geometry while promoting the real bubble to fixed
		// coordinates — never altering its background, border, radius, or shadow.
		const slotParent = bodyTarget.parentElement;
		if (slotParent && typeof window !== "undefined" && bodyRect.bottom > 0 && bodyRect.top < window.innerHeight) {
			const parentRect = slotParent.getBoundingClientRect();
			saveStyle(slotParent);
			slotParent.style.minWidth = `${parentRect.width}px`;
			slotParent.style.minHeight = `${parentRect.height}px`;

			saveStyle(bodyTarget);
			bodyTarget.dataset.flying = "true";
			bodyTarget.style.position = "fixed";
			bodyTarget.style.left = `${bodyRect.left}px`;
			bodyTarget.style.top = `${bodyRect.top}px`;
			bodyTarget.style.width = `${bodyRect.width}px`;
			bodyTarget.style.height = `${bodyRect.height}px`;
			bodyTarget.style.margin = "0";
			bodyTarget.style.boxSizing = "border-box";
			bodyTarget.style.zIndex = FLIGHT_Z_INDEX;
			bodyTarget.style.pointerEvents = "none";
			bodyTarget.style.transformOrigin = "right bottom";
			bodyTarget.style.willChange = "transform";
		} else {
			saveStyle(bodyTarget);
			bodyTarget.dataset.flying = "true";
			bodyTarget.style.transformOrigin = "right bottom";
			bodyTarget.style.willChange = "transform";
		}

		const bubbleFrames: Keyframe[] = timeline.frames.map((frame, idx) => {
			if (idx === timeline.frames.length - 1) {
				return { transform: "translate3d(0px, 0px, 0) scale(1)", offset: 1 };
			}
			const x = clampedDx * (1 - frame.position) + frame.arcX;
			const y = clampedDy * (1 - frame.position) + frame.arcY;
			const baseScale = startScale + (1 - startScale) * frame.scale;
			const s = baseScale * frame.surfaceScale;
			return {
				transform: `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${s.toFixed(4)})`,
				offset: frame.offset,
			};
		});

		const bubbleAnim = bodyTarget.animate(bubbleFrames, {
			duration: timeline.durationMs,
			easing: "linear",
			fill: "both",
		});
		bubbleAnim.playbackRate = playbackRate;
		bubbleAnim.pause();
		bubbleAnim.currentTime = 0;
		animations.push(bubbleAnim);

		// Glide prior visible rows upward in lockstep on the `height` spring.
		const priorRows = collectPriorRows(targetRow);
		const rowShift = Math.min(
			180,
			Math.max(24, (targetRow.closest(".tr-vrow") ?? targetRow).getBoundingClientRect().height),
		);
		if (priorRows.length > 0 && rowShift > 0) {
			const rowFrames: Keyframe[] = timeline.frames.map((frame, idx) => ({
				transform:
					idx === timeline.frames.length - 1
						? "translate3d(0px, 0px, 0)"
						: `translate3d(0px, ${(rowShift * (1 - frame.height)).toFixed(2)}px, 0)`,
				offset: idx === timeline.frames.length - 1 ? 1 : frame.offset,
			}));
			for (const row of priorRows) {
				saveStyle(row);
				row.style.willChange = "transform";
				const rowAnim = row.animate(rowFrames, {
					duration: timeline.durationMs,
					easing: "linear",
					fill: "both",
				});
				rowAnim.playbackRate = playbackRate;
				rowAnim.pause();
				rowAnim.currentTime = 0;
				animations.push(rowAnim);
			}
		}
	}

	// 2. Attached image thumbnail FLIP flights.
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
			imgAnim.playbackRate = playbackRate;
			imgAnim.pause();
			imgAnim.currentTime = 0;
			animations.push(imgAnim);
			if (destEl && idx === 0) {
				const revealAnim = destEl.animate([{ opacity: 0 }, { opacity: 0, offset: 0.45 }, { opacity: 1 }], {
					duration: IMAGE_FLIGHT_MS + delay,
					easing: SPRING_EASE,
					fill: "none",
				});
				revealAnim.playbackRate = playbackRate;
				revealAnim.pause();
				revealAnim.currentTime = 0;
				animations.push(revealAnim);
			}
		});
	}

	if (animations.length === 0) {
		for (const { el, prevAttr } of landingNodes) {
			if (prevAttr === undefined) delete el.dataset.flightLanding;
			else el.dataset.flightLanding = prevAttr;
		}
		return false;
	}

	const maxMs =
		Math.ceil(
			Math.max(timelineDurationMs, IMAGE_FLIGHT_MS + flight.images.length * IMAGE_STAGGER_MS) / playbackRate,
		) + 180;
	let finished = false;
	const active: ActiveFlight = {
		ghosts,
		animations,
		effectHandles,
		landingNodes,
		restorables,
		raf1: 0,
		raf2: 0,
		effectTimer: 0,
		cleanupTimer: 0,
		cleanup(): void {
			if (finished) return;
			finished = true;
			if (active.raf1) window.cancelAnimationFrame(active.raf1);
			if (active.raf2) window.cancelAnimationFrame(active.raf2);
			window.clearTimeout(active.effectTimer);
			window.clearTimeout(active.cleanupTimer);
			for (const anim of animations) {
				try {
					anim.cancel();
				} catch {
					// already finished
				}
			}
			for (const ghost of ghosts) ghost.remove();
			for (const handle of effectHandles) handle.cancel();
			for (let i = restorables.length - 1; i >= 0; i -= 1) {
				const item = restorables[i]!;
				item.el.style.cssText = item.cssText;
				if (item.prevFlyingAttr === undefined) delete item.el.dataset.flying;
				else item.el.dataset.flying = item.prevFlyingAttr;
			}
			for (const { el, prevAttr } of landingNodes) {
				if (prevAttr === undefined) delete el.dataset.flightLanding;
				else el.dataset.flightLanding = prevAttr;
			}
			activeFlights.delete(active);
		},
	};
	activeFlights.add(active);

	const triggerLandingEffect = (): void => {
		if (finished || effectId === "none") return;
		const parsedRadius = Number.parseFloat(getComputedStyle(bodyTarget).borderTopLeftRadius || "16");
		const handle = playSendLandingEffect(effectId, bodyTarget, {
			playbackRate,
			borderRadiusPx: Number.isFinite(parsedRadius) ? parsedRadius : 16,
			// Render surround smoke beneath the z-index: 1200 flying bubble so text stays crisp.
			zIndex: 1199,
		});
		effectHandles.push(handle);
	};

	const launch = (): void => {
		if (finished) return;
		syncStartTime(animations);
		if (flight.hasText && effectId !== "none") {
			active.effectTimer = window.setTimeout(
				triggerLandingEffect,
				Math.max(0, Math.round(landingMs / playbackRate)),
			);
		}
	};

	// Double-rAF start aligns WAAPI `document.timeline.currentTime` after paint
	// so frame 0 never drops when the transcript row just mounted.
	active.raf1 = window.requestAnimationFrame(() => {
		active.raf1 = 0;
		active.raf2 = window.requestAnimationFrame(() => {
			active.raf2 = 0;
			launch();
		});
	});
	active.cleanupTimer = window.setTimeout(() => active.cleanup(), maxMs);
	Promise.allSettled(animations.map(a => a.finished)).then(() => {
		// Wait for any landing smoke spawned near touchdown to finish fading.
		const effectWait = effectHandles.map(h => h.finished);
		if (effectWait.length === 0) active.cleanup();
		else
			Promise.allSettled(effectWait).then(
				() => active.cleanup(),
				() => active.cleanup(),
			);
	});
	return true;
}
