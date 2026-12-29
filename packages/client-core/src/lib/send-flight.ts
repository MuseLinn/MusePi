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
 * Clones the real mounted user bubble (`.tr-md` / `.tr-prose` / `.tr-user-plain`)
 * into a `document.body` fixed portal while copying its exact computed surface
 * and typography styles verbatim — same background, border, asymmetric
 * `border-radius`, `box-shadow`, backdrop filter, padding, font metrics, and
 * locked line wrapping — so there is ZERO style snap between the final flight
 * frame and rest.
 *
 * Keeping the flying clone under `document.body` isolates it from:
 * - `.gui-scene-chat` (`contain: layout style; overflow: clip`),
 * - `.gui-chat-column` (`z-index: 0` stacking context trap),
 * - `.gui-transcript[data-top-scroll="true"]` (`mask-image`), and
 * - macOS `.gui-main` (`backdrop-filter` containing block).
 *
 * Meanwhile the real mounted bubble stays in flow at `opacity: 0` to reserve
 * exact layout space with zero reflow, and a passive scroll listener tracks the
 * live viewport rect during streaming updates. Prior visible rows glide upward
 * on the same `document.timeline` clock, and the selected landing effect
 * (`poof-random` by default) fires directly around the live bubble rect at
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
	scrollHost: HTMLElement | null;
	onScroll: (() => void) | null;
	startRaf: number;
	trackRaf: number;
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

function toRectLike(rect: RectLike): RectLike {
	return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function validFlightImageSrc(raw: string): boolean {
	return /^(?:data:image\/|blob:|file:|https?:\/\/)/i.test(raw);
}

/**
 * Cancel all in-flight bubble clones, landing effects, and image ghosts,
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

function buildBubbleClone(bodyTarget: HTMLElement, bodyRect: RectLike): HTMLElement {
	const clone = bodyTarget.cloneNode(true) as HTMLElement;
	clone.removeAttribute("id");
	for (const node of clone.querySelectorAll("[id]")) {
		node.removeAttribute("id");
	}
	clone.classList.add("tr-send-flight-ghost", "tr-send-flight-ghost--text");
	clone.setAttribute("aria-hidden", "true");
	clone.dataset.flying = "true";

	const cs = getComputedStyle(bodyTarget);
	const s = clone.style;

	// `.tr-user-plain` is a `<span>` blockified by flex `.tr-body`; preserve box display under `document.body`.
	s.display = cs.display === "inline" || !cs.display ? "block" : cs.display;

	const bgColor = cs.backgroundColor;
	const hasComputedBg =
		Boolean(bgColor && bgColor !== "transparent" && bgColor !== "rgba(0, 0, 0, 0)") ||
		Boolean(cs.backgroundImage && cs.backgroundImage !== "none");
	if (hasComputedBg) {
		s.backgroundColor = cs.backgroundColor;
		s.backgroundImage = cs.backgroundImage;
		s.backgroundClip = cs.backgroundClip;
		s.backgroundOrigin = cs.backgroundOrigin;
		s.backgroundPosition = cs.backgroundPosition;
		s.backgroundRepeat = cs.backgroundRepeat;
		s.backgroundSize = cs.backgroundSize;
	} else if (bodyTarget.style.background) {
		s.background = bodyTarget.style.background;
	}

	if ((!cs.borderTopStyle || cs.borderTopStyle === "none") && bodyTarget.style.border) {
		s.border = bodyTarget.style.border;
	} else {
		s.borderTopWidth = cs.borderTopWidth;
		s.borderTopStyle = cs.borderTopStyle;
		s.borderTopColor = cs.borderTopColor;
		s.borderRightWidth = cs.borderRightWidth;
		s.borderRightStyle = cs.borderRightStyle;
		s.borderRightColor = cs.borderRightColor;
		s.borderBottomWidth = cs.borderBottomWidth;
		s.borderBottomStyle = cs.borderBottomStyle;
		s.borderBottomColor = cs.borderBottomColor;
		s.borderLeftWidth = cs.borderLeftWidth;
		s.borderLeftStyle = cs.borderLeftStyle;
		s.borderLeftColor = cs.borderLeftColor;
	}

	if (cs.borderTopLeftRadius && cs.borderTopRightRadius && cs.borderBottomRightRadius && cs.borderBottomLeftRadius) {
		s.borderTopLeftRadius = cs.borderTopLeftRadius;
		s.borderTopRightRadius = cs.borderTopRightRadius;
		s.borderBottomRightRadius = cs.borderBottomRightRadius;
		s.borderBottomLeftRadius = cs.borderBottomLeftRadius;
	} else if (cs.borderRadius || bodyTarget.style.borderRadius) {
		s.borderRadius = cs.borderRadius || bodyTarget.style.borderRadius;
	}

	s.boxShadow = cs.boxShadow;
	s.backdropFilter = cs.backdropFilter;
	const webkitBackdrop = cs.getPropertyValue("-webkit-backdrop-filter");
	if (webkitBackdrop) s.setProperty("-webkit-backdrop-filter", webkitBackdrop);

	s.paddingTop = cs.paddingTop;
	s.paddingRight = cs.paddingRight;
	s.paddingBottom = cs.paddingBottom;
	s.paddingLeft = cs.paddingLeft;
	s.color = cs.color;
	s.fontFamily = cs.fontFamily;
	s.fontSize = cs.fontSize;
	s.fontWeight = cs.fontWeight;
	s.fontStyle = cs.fontStyle;
	s.lineHeight = cs.lineHeight;
	s.letterSpacing = cs.letterSpacing;
	s.wordSpacing = cs.wordSpacing;
	s.textAlign = cs.textAlign;
	s.whiteSpace = cs.whiteSpace;
	s.overflowWrap = cs.overflowWrap;
	s.wordBreak = cs.wordBreak;
	s.fontVariantNumeric = cs.fontVariantNumeric;

	s.position = "fixed";
	s.left = `${bodyRect.left}px`;
	s.top = `${bodyRect.top}px`;
	s.width = `${bodyRect.width}px`;
	s.height = `${bodyRect.height}px`;
	s.margin = "0";
	s.boxSizing = "border-box";
	s.maxWidth = "none";
	s.maxHeight = "none";
	s.zIndex = FLIGHT_Z_INDEX;
	s.pointerEvents = "none";
	s.transformOrigin = "right bottom";
	s.willChange = "transform";
	s.animation = "none";
	s.transition = "none";
	return clone;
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

function syncPlayback(animations: Animation[], playbackRate: number): void {
	let now: number | null = null;
	try {
		const raw = document.timeline?.currentTime;
		if (typeof raw === "number") now = raw;
	} catch {
		now = null;
	}
	for (const anim of animations) {
		if (playbackRate !== 1) {
			try {
				anim.playbackRate = playbackRate;
			} catch {
				// ignore unsupported playbackRate in mock environments
			}
		}
		if (now !== null) {
			try {
				anim.startTime = now;
			} catch {
				// leave animation running on its default clock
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
	/** Hold animation paused at `t = 0` until the next painted frame so heavy
	 *  route-mount commits cannot consume the flight timeline before Frame 1. */
	deferStartToPaint?: boolean;
	/** Idempotent callback fired at touchdown (or cleanup if cancelled early). */
	onLanding?: () => void;
}

/**
 * Consume the pending flight and animate a pixel-identical `document.body`
 * portal clone of the mounted user bubble into its resting slot.
 */
export function playSendFlight(targetRow: HTMLElement | null, options?: PlaySendFlightOptions): boolean {
	if (!targetRow || !flightAllowed() || !hasPendingSendFlight(options?.scopeKey)) return false;
	const flight = pendingFlight!;
	pendingFlight = null;

	const bodyTarget =
		targetRow.querySelector<HTMLElement>(".tr-md, .tr-prose, .tr-user-plain") ??
		targetRow.querySelector<HTMLElement>(".tr-body") ??
		targetRow;
	const rowRoot = targetRow.closest<HTMLElement>(".tr-row--user") ?? targetRow;

	// Cancel any CSS `tr-row-enter` transform/opacity animation BEFORE measuring
	// the resting viewport rect so the clone matches the final settled slot.
	const prevLandingAttr = rowRoot.dataset.flightLanding;
	rowRoot.dataset.flightLanding = "1";

	const bodyRect = toRectLike(bodyTarget.getBoundingClientRect());
	if (bodyRect.width < 2 || bodyRect.height < 2) {
		if (prevLandingAttr === undefined) delete rowRoot.dataset.flightLanding;
		else rowRoot.dataset.flightLanding = prevLandingAttr;
		return false;
	}

	cancelActiveSendFlights();

	const playbackRate = Math.max(0.15, Math.min(4, options?.playbackRate ?? 1));
	const curve = getSendFlightCurve(options?.curveId ?? readSendFlightCurve());
	const effectId = options?.effectId ?? readSendFlightEffect();

	const ghosts: HTMLElement[] = [];
	const animations: Animation[] = [];
	const effectHandles: EffectHandle[] = [];
	const landingNodes: Array<{ el: HTMLElement; prevAttr: string | undefined }> = [
		{ el: rowRoot, prevAttr: prevLandingAttr },
	];
	const restorables: RestorableStyle[] = [];

	const saveStyle = (el: HTMLElement): void => {
		restorables.push({ el, cssText: el.style.cssText, prevFlyingAttr: el.dataset.flying });
	};

	let clone: HTMLElement | null = null;
	let timelineDurationMs = 0;
	let landingMs = 0;

	// 1. Pixel-identical portal clone spring flight.
	if (flight.hasText) {
		const startDx = flight.textRect.left + flight.textRect.width - (bodyRect.left + bodyRect.width);
		const startDy = flight.textRect.top + flight.textRect.height - (bodyRect.top + bodyRect.height);
		const clampedDx = Math.max(-420, Math.min(420, startDx));
		const clampedDy = Math.max(-220, Math.min(520, startDy));
		const travelY = Math.max(Math.abs(clampedDy), Math.hypot(clampedDx, clampedDy), 48);
		const startScale = Math.max(0.86, Math.min(1.04, flight.textRect.width / Math.max(48, bodyRect.width)));

		const timeline = createFlightTimeline(curve, travelY);
		timelineDurationMs = timeline.durationMs;
		landingMs = timeline.landingMs;

		clone = buildBubbleClone(bodyTarget, bodyRect);
		document.body.appendChild(clone);
		ghosts.push(clone);

		// Reserve 100% exact layout space in-flow with zero reflow or clipping.
		saveStyle(bodyTarget);
		bodyTarget.dataset.flying = "true";
		bodyTarget.style.opacity = "0";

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

		const bubbleAnim = clone.animate(bubbleFrames, {
			duration: timeline.durationMs,
			easing: "linear",
			fill: "both",
		});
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
			animations.push(imgAnim);
			if (destEl && idx === 0) {
				const revealAnim = destEl.animate([{ opacity: 0 }, { opacity: 0, offset: 0.45 }, { opacity: 1 }], {
					duration: IMAGE_FLIGHT_MS + delay,
					easing: SPRING_EASE,
					fill: "none",
				});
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

	let landingNotified = false;
	const notifyLanding = (): void => {
		if (landingNotified) return;
		landingNotified = true;
		options?.onLanding?.();
	};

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
		scrollHost: null,
		onScroll: null,
		startRaf: 0,
		trackRaf: 0,
		effectTimer: 0,
		cleanupTimer: 0,
		cleanup(): void {
			if (finished) return;
			finished = true;
			notifyLanding();
			if (active.startRaf && typeof window.cancelAnimationFrame === "function") {
				window.cancelAnimationFrame(active.startRaf);
				active.startRaf = 0;
			}
			if (active.trackRaf && typeof window.cancelAnimationFrame === "function") {
				window.cancelAnimationFrame(active.trackRaf);
				active.trackRaf = 0;
			}
			if (active.scrollHost && active.onScroll) {
				active.scrollHost.removeEventListener("scroll", active.onScroll);
			}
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

	// Prefer Desktop's outer `.gui-transcript` scroller over the inner static `.tr-root`.
	const scrollHost = targetRow.closest<HTMLElement>(".gui-transcript") ?? targetRow.closest<HTMLElement>(".tr-root");
	const vrowEl = targetRow.closest<HTMLElement>(".tr-vrow");
	const entryKey = vrowEl?.dataset.entryKey ?? null;
	let liveBodyTarget: HTMLElement = bodyTarget;
	let trackedLeft = bodyRect.left;
	let trackedTop = bodyRect.top;
	const trackedEffects: Array<{ handle: EffectHandle; originLeft: number; originTop: number }> = [];

	const escapeSelectorKey = (key: string): string =>
		typeof CSS !== "undefined" && typeof CSS.escape === "function"
			? CSS.escape(key)
			: key.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

	const findBubbleIn = (root: ParentNode | null): HTMLElement | null => {
		if (!root) return null;
		return (
			root.querySelector<HTMLElement>(".tr-md, .tr-prose, .tr-user-plain") ??
			root.querySelector<HTMLElement>(".tr-body") ??
			null
		);
	};

	const resolveLiveTarget = (): HTMLElement | null => {
		if (liveBodyTarget.isConnected) return liveBodyTarget;
		// Defense-in-depth if React ever swaps the optimistic node under the same vrow key.
		let replacementRow: HTMLElement | null = null;
		if (vrowEl?.isConnected) {
			replacementRow = vrowEl.querySelector<HTMLElement>(".tr-row--user") ?? vrowEl;
		} else if (entryKey && scrollHost?.isConnected) {
			replacementRow = scrollHost.querySelector<HTMLElement>(
				`.tr-vrow[data-entry-key="${escapeSelectorKey(entryKey)}"] .tr-row--user`,
			);
		}
		const nextBody = findBubbleIn(replacementRow);
		if (!nextBody) return null;
		const nextRowRoot = nextBody.closest<HTMLElement>(".tr-row--user") ?? replacementRow;
		if (nextRowRoot && nextRowRoot.dataset.flightLanding !== "1") {
			landingNodes.push({ el: nextRowRoot, prevAttr: nextRowRoot.dataset.flightLanding });
			nextRowRoot.dataset.flightLanding = "1";
		}
		saveStyle(nextBody);
		nextBody.dataset.flying = "true";
		nextBody.style.opacity = "0";
		liveBodyTarget = nextBody;
		return nextBody;
	};

	const syncLivePosition = (): boolean => {
		if (finished) return false;
		const currentTarget = resolveLiveTarget();
		if (!currentTarget) {
			active.cleanup();
			return false;
		}
		const cur = currentTarget.getBoundingClientRect();
		if (cur.width < 2 || cur.height < 2) return true;
		if (scrollHost?.isConnected) {
			const hostRect = scrollHost.getBoundingClientRect();
			if (hostRect.height > 0 && (cur.bottom < hostRect.top - 40 || cur.top > hostRect.bottom + 40)) {
				active.cleanup();
				return false;
			}
		}
		if (Math.abs(cur.left - trackedLeft) > 0.25 || Math.abs(cur.top - trackedTop) > 0.25) {
			trackedLeft = cur.left;
			trackedTop = cur.top;
			if (clone) {
				clone.style.left = `${cur.left}px`;
				clone.style.top = `${cur.top}px`;
			}
			for (const entry of trackedEffects) {
				entry.handle.setOffset?.(cur.left - entry.originLeft, cur.top - entry.originTop);
			}
		}
		return true;
	};

	if (clone && scrollHost) {
		const onScroll = (): void => {
			syncLivePosition();
		};
		active.scrollHost = scrollHost;
		active.onScroll = onScroll;
		scrollHost.addEventListener("scroll", onScroll, { passive: true });
	}

	if (clone && typeof window.requestAnimationFrame === "function") {
		const trackFrame = (): void => {
			active.trackRaf = 0;
			if (finished) return;
			if (!syncLivePosition()) return;
			active.trackRaf = window.requestAnimationFrame(trackFrame);
		};
		active.trackRaf = window.requestAnimationFrame(trackFrame);
	}

	const triggerLandingEffect = (): void => {
		if (finished) return;
		notifyLanding();
		if (effectId === "none") return;
		syncLivePosition();
		const currentTarget = resolveLiveTarget();
		let liveRect = currentTarget
			? toRectLike(currentTarget.getBoundingClientRect())
			: { left: trackedLeft, top: trackedTop, width: bodyRect.width, height: bodyRect.height };
		if ((liveRect.width < 2 || liveRect.height < 2) && clone) {
			liveRect = toRectLike(clone.getBoundingClientRect());
		}
		if (liveRect.width < 2 || liveRect.height < 2) return;
		if (clone) {
			clone.style.left = `${liveRect.left}px`;
			clone.style.top = `${liveRect.top}px`;
		}
		trackedLeft = liveRect.left;
		trackedTop = liveRect.top;
		const anchorEl = currentTarget ?? clone;
		if (!anchorEl) return;
		const parsedRadius = Number.parseFloat(getComputedStyle(anchorEl).borderTopLeftRadius || "16");
		const handle = playSendLandingEffect(effectId, anchorEl, {
			playbackRate,
			borderRadiusPx: Number.isFinite(parsedRadius) ? parsedRadius : 16,
			// Render surround smoke beneath the z-index: 1200 portal clone in document.body.
			zIndex: 1199,
		});
		effectHandles.push(handle);
		trackedEffects.push({ handle, originLeft: liveRect.left, originTop: liveRect.top });
	};

	const armTimers = (): void => {
		if (finished) return;
		if (flight.hasText) {
			active.effectTimer = window.setTimeout(
				triggerLandingEffect,
				Math.max(0, Math.round(landingMs / playbackRate)),
			);
		} else {
			notifyLanding();
		}
		active.cleanupTimer = window.setTimeout(() => active.cleanup(), maxMs);
	};

	const canDeferStart =
		options?.deferStartToPaint === true &&
		typeof window.requestAnimationFrame === "function" &&
		animations.every(a => typeof a.pause === "function" && typeof a.play === "function");

	if (canDeferStart) {
		for (const anim of animations) {
			try {
				anim.pause();
				anim.currentTime = 0;
			} catch {
				// ignore unsupported pause/currentTime
			}
		}
		active.startRaf = window.requestAnimationFrame(() => {
			active.startRaf = 0;
			if (finished) return;
			syncLivePosition();
			for (const anim of animations) {
				try {
					anim.play();
				} catch {
					// ignore unsupported play
				}
			}
			syncPlayback(animations, playbackRate);
			armTimers();
		});
	} else {
		syncPlayback(animations, playbackRate);
		armTimers();
	}

	Promise.allSettled(animations.map(a => a.finished)).then(() => {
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
