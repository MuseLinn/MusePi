import { motionDisabled } from "@musepi/client-core";

/**
 * Bidirectional Welcome ⇄ Session composer morph and welcome-chrome exit layer.
 *
 * Keeps the real composer DOM mounted without layout reflow or `scale()` text
 * distortion:
 * - Layer A (`.gui-composer-morph-shell`) sits directly inside `.gui-scenes`
 *   at `z-index: 4` (below `.gui-composer-host` at `z-index: 5`, above the
 *   cross-fading scene backgrounds), animating position, width, height, and
 *   clamped `border-radius` inside a `contain: strict` box.
 * - Layer B rides on the real `composerWrapRef` using pure `translate3d`
 *   anchored at the bottom center (zero text/icon warping), while CSS hides
 *   only the real shell/frame chrome for the 340ms flight so borders never
 *   double-draw.
 * - On Welcome → Session, non-form welcome chrome (`.gui-brand`, greeting,
 *   stats, tip, suggestion chips, setup banner) is snapshotted right before
 *   submit and exits cleanly over 150ms (OpenCode `draft_handoff` parity).
 *
 * Both layers start paused at `currentTime = 0` and release on the next
 * `requestAnimationFrame` so a heavy mount commit never consumes the morph
 * timeline before Frame 1 paints.
 */

const MORPH_DURATION_MS = 340;
const MORPH_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const WELCOME_EXIT_DURATION_MS = 150;
const WELCOME_EXIT_TTL_MS = 600;
const WELCOME_EXIT_SELECTORS = [
	".gui-brand",
	".gui-welcome-greet",
	".gui-welcome-stats",
	".gui-welcome-setup",
	".gui-tip",
	".gui-suggest-reveal",
] as const;

export interface RectBox {
	left: number;
	top: number;
	width: number;
	height: number;
}

export interface ComposerSurfaceSnapshot {
	backgroundColor: string;
	backgroundImage: string;
	borderTopWidth: string;
	borderTopStyle: string;
	borderTopColor: string;
	borderRightWidth: string;
	borderRightStyle: string;
	borderRightColor: string;
	borderBottomWidth: string;
	borderBottomStyle: string;
	borderBottomColor: string;
	borderLeftWidth: string;
	borderLeftStyle: string;
	borderLeftColor: string;
	boxShadow: string;
	backdropFilter: string;
	webkitBackdropFilter: string;
}

export interface ComposerMorphSnapshot {
	rect: RectBox;
	radiusPx: number;
	surface: ComposerSurfaceSnapshot;
}

interface PendingWelcomeExit {
	layer: HTMLElement;
	capturedAt: number;
	expireTimer: number;
}

interface ActiveMorph {
	shell: HTMLElement | null;
	exitLayer: HTMLElement | null;
	wrap: HTMLElement;
	scenesEl: HTMLElement | null;
	animations: Animation[];
	startRaf: number;
	cleanupTimer: number;
	cleanup(): void;
}

let pendingWelcomeExit: PendingWelcomeExit | null = null;
let activeMorph: ActiveMorph | null = null;

function morphAllowed(): boolean {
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

function toRectBox(rect: DOMRect | RectBox): RectBox {
	return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

/** Clamp CSS pill radii (e.g. `999px`) to half the element height so radius interpolation never snaps. */
export function clampComposerRadiusPx(rawRadius: string | null | undefined, height: number): number {
	const parsed = Number.parseFloat(rawRadius ?? "");
	const maxRadius = Math.max(0, height / 2);
	if (!Number.isFinite(parsed) || parsed < 0) return Math.min(16, maxRadius);
	return Math.min(parsed, maxRadius);
}

function resolveComposerCard(wrapEl: HTMLElement): HTMLElement {
	return (
		wrapEl.querySelector<HTMLElement>(".gui-composer-frame") ??
		wrapEl.querySelector<HTMLElement>(".gui-composer-shell") ??
		wrapEl
	);
}

function readSurfaceSnapshot(el: HTMLElement): ComposerSurfaceSnapshot {
	const cs = getComputedStyle(el);
	return {
		backgroundColor: cs.backgroundColor || "",
		backgroundImage: cs.backgroundImage || "",
		borderTopWidth: cs.borderTopWidth || "",
		borderTopStyle: cs.borderTopStyle || "",
		borderTopColor: cs.borderTopColor || "",
		borderRightWidth: cs.borderRightWidth || "",
		borderRightStyle: cs.borderRightStyle || "",
		borderRightColor: cs.borderRightColor || "",
		borderBottomWidth: cs.borderBottomWidth || "",
		borderBottomStyle: cs.borderBottomStyle || "",
		borderBottomColor: cs.borderBottomColor || "",
		borderLeftWidth: cs.borderLeftWidth || "",
		borderLeftStyle: cs.borderLeftStyle || "",
		borderLeftColor: cs.borderLeftColor || "",
		boxShadow: cs.boxShadow || "",
		backdropFilter: cs.backdropFilter || "",
		webkitBackdropFilter: cs.getPropertyValue("-webkit-backdrop-filter") || "",
	};
}

function hasVisibleBackground(surface: ComposerSurfaceSnapshot): boolean {
	const bg = surface.backgroundColor;
	return Boolean(
		(bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)") ||
			(surface.backgroundImage && surface.backgroundImage !== "none"),
	);
}

function applySurfaceSnapshot(
	el: HTMLElement,
	primary: ComposerSurfaceSnapshot,
	fallback: ComposerSurfaceSnapshot,
): void {
	const src = hasVisibleBackground(primary) ? primary : fallback;
	const s = el.style;
	if (src.backgroundColor) s.backgroundColor = src.backgroundColor;
	if (src.backgroundImage && src.backgroundImage !== "none") s.backgroundImage = src.backgroundImage;
	s.borderTopWidth = primary.borderTopWidth || fallback.borderTopWidth;
	s.borderTopStyle = primary.borderTopStyle || fallback.borderTopStyle;
	s.borderTopColor = primary.borderTopColor || fallback.borderTopColor;
	s.borderRightWidth = primary.borderRightWidth || fallback.borderRightWidth;
	s.borderRightStyle = primary.borderRightStyle || fallback.borderRightStyle;
	s.borderRightColor = primary.borderRightColor || fallback.borderRightColor;
	s.borderBottomWidth = primary.borderBottomWidth || fallback.borderBottomWidth;
	s.borderBottomStyle = primary.borderBottomStyle || fallback.borderBottomStyle;
	s.borderBottomColor = primary.borderBottomColor || fallback.borderBottomColor;
	s.borderLeftWidth = primary.borderLeftWidth || fallback.borderLeftWidth;
	s.borderLeftStyle = primary.borderLeftStyle || fallback.borderLeftStyle;
	s.borderLeftColor = primary.borderLeftColor || fallback.borderLeftColor;
	s.boxShadow = primary.boxShadow || fallback.boxShadow;
	const backdrop = primary.backdropFilter || fallback.backdropFilter;
	if (backdrop) s.backdropFilter = backdrop;
	const webkitBackdrop = primary.webkitBackdropFilter || fallback.webkitBackdropFilter;
	if (webkitBackdrop) s.setProperty("-webkit-backdrop-filter", webkitBackdrop);
}

/** Snapshot the active composer card geometry, clamped radius, and surface styles. */
export function captureComposerMorphSnapshot(
	wrapEl: HTMLElement | null,
	options?: { settleTransitions?: boolean },
): ComposerMorphSnapshot | null {
	if (!wrapEl) return null;
	const card = resolveComposerCard(wrapEl);
	const prevTransition = options?.settleTransitions ? card.style.transition : null;
	if (options?.settleTransitions) card.style.transition = "none";
	const rect = toRectBox(card.getBoundingClientRect());
	const cs = getComputedStyle(card);
	const radiusPx = clampComposerRadiusPx(cs.borderTopLeftRadius, rect.height);
	const surface = readSurfaceSnapshot(card);
	if (options?.settleTransitions) card.style.transition = prevTransition ?? "";
	return { rect, radiusPx, surface };
}

function clearPendingWelcomeExit(): void {
	if (!pendingWelcomeExit) return;
	window.clearTimeout(pendingWelcomeExit.expireTimer);
	pendingWelcomeExit.layer.remove();
	pendingWelcomeExit = null;
}

function copyComputedTextStyle(source: HTMLElement, target: HTMLElement): void {
	const cs = getComputedStyle(source);
	const s = target.style;
	s.color = cs.color;
	s.fontFamily = cs.fontFamily;
	s.fontSize = cs.fontSize;
	s.fontWeight = cs.fontWeight;
	s.fontStyle = cs.fontStyle;
	s.lineHeight = cs.lineHeight;
	s.letterSpacing = cs.letterSpacing;
	s.textAlign = cs.textAlign;
	s.backgroundColor = cs.backgroundColor;
	s.backgroundImage = cs.backgroundImage;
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
	s.borderRadius = cs.borderRadius;
	s.boxShadow = cs.boxShadow;
	s.paddingTop = cs.paddingTop;
	s.paddingRight = cs.paddingRight;
	s.paddingBottom = cs.paddingBottom;
	s.paddingLeft = cs.paddingLeft;
	s.display = cs.display;
	s.alignItems = cs.alignItems;
	s.justifyContent = cs.justifyContent;
	s.flexDirection = cs.flexDirection;
	s.gap = cs.gap;
	s.opacity = cs.opacity;
}

/**
 * Snapshot visible non-form welcome chrome synchronously right before submit
 * unmounts `<HeroComposer>`, so the wordmark, greeting, tip, and chips fade
 * away cleanly instead of vanishing on frame 0.
 */
export function captureWelcomeExitChrome(wrapEl: HTMLElement | null): boolean {
	if (!wrapEl || !morphAllowed()) return false;
	clearPendingWelcomeExit();

	const layer = document.createElement("div");
	layer.className = "gui-welcome-exit-layer";
	layer.setAttribute("aria-hidden", "true");
	layer.style.position = "fixed";
	layer.style.inset = "0";
	layer.style.pointerEvents = "none";
	layer.style.zIndex = "4";
	layer.style.overflow = "hidden";

	let clonedCount = 0;
	for (const selector of WELCOME_EXIT_SELECTORS) {
		const nodes = wrapEl.querySelectorAll<HTMLElement>(selector);
		for (const node of nodes) {
			if (
				node.closest(".gui-welcome-form, .gui-composer-shell, .gui-composer-frame") ||
				node.querySelector(".gui-welcome-form, .gui-composer-shell, .gui-composer-frame")
			) {
				continue;
			}
			const r = node.getBoundingClientRect();
			if (r.width < 1 || r.height < 1) continue;
			const clone = node.cloneNode(true) as HTMLElement;
			clone.removeAttribute("id");
			for (const child of clone.querySelectorAll("[id]")) child.removeAttribute("id");
			copyComputedTextStyle(node, clone);
			clone.style.position = "fixed";
			clone.style.left = `${r.left}px`;
			clone.style.top = `${r.top}px`;
			clone.style.width = `${r.width}px`;
			clone.style.height = `${r.height}px`;
			clone.style.margin = "0";
			clone.style.boxSizing = "border-box";
			clone.style.pointerEvents = "none";
			clone.style.animation = "none";
			clone.style.transition = "none";
			layer.appendChild(clone);
			clonedCount += 1;
		}
	}

	if (clonedCount === 0) return false;
	document.body.appendChild(layer);
	const expireTimer = window.setTimeout(clearPendingWelcomeExit, WELCOME_EXIT_TTL_MS);
	pendingWelcomeExit = { layer, capturedAt: performance.now(), expireTimer };
	return true;
}

/** Cancel any active composer morph and restore DOM attributes immediately. */
export function cancelActiveComposerMorph(): void {
	if (!activeMorph) return;
	activeMorph.cleanup();
}

function pauseAtZero(anim: Animation): void {
	try {
		anim.pause?.();
		anim.currentTime = 0;
	} catch {
		// minimal WAAPI mocks lacking pause/currentTime
	}
}

function startSynced(animations: Animation[]): void {
	let now: number | null = null;
	try {
		const raw = document.timeline?.currentTime;
		if (typeof raw === "number") now = raw;
	} catch {
		now = null;
	}
	for (const anim of animations) {
		try {
			anim.play?.();
		} catch {
			// minimal WAAPI mock
		}
		if (now !== null) {
			try {
				anim.startTime = now;
			} catch {
				// leave animation on default timeline
			}
		}
	}
}

export interface PlayComposerMorphOptions {
	wrap: HTMLElement | null;
	prev: ComposerMorphSnapshot | null;
	toSession: boolean;
	scenesEl?: HTMLElement | null;
}

/**
 * Run the two-layer bidirectional Welcome ⇄ Session composer morph.
 * Returns `true` if a morph was started, `false` when skipped cleanly.
 */
export function playComposerBidirectionalMorph({
	wrap,
	prev,
	toSession,
	scenesEl = null,
}: PlayComposerMorphOptions): boolean {
	if (!wrap || !prev || !morphAllowed() || typeof wrap.animate !== "function") {
		if (toSession) clearPendingWelcomeExit();
		return false;
	}
	const next = captureComposerMorphSnapshot(wrap, { settleTransitions: true });
	if (!next) {
		if (toSession) clearPendingWelcomeExit();
		return false;
	}

	const dw = Math.abs(prev.rect.width - next.rect.width);
	const dh = Math.abs(prev.rect.height - next.rect.height);
	const dl = Math.abs(prev.rect.left - next.rect.left);
	const dt = Math.abs(prev.rect.top - next.rect.top);
	if (dl < 1 && dt < 1 && dw < 1 && dh < 1) {
		if (toSession) clearPendingWelcomeExit();
		return false;
	}

	cancelActiveComposerMorph();

	let exitLayer: HTMLElement | null = null;
	if (toSession && pendingWelcomeExit) {
		if (performance.now() - pendingWelcomeExit.capturedAt <= WELCOME_EXIT_TTL_MS) {
			window.clearTimeout(pendingWelcomeExit.expireTimer);
			exitLayer = pendingWelcomeExit.layer;
			pendingWelcomeExit = null;
		} else {
			clearPendingWelcomeExit();
		}
	}

	// Layer A: isolated surface shell placed directly inside `.gui-scenes` at z-index 4
	// so real un-scaled editor text and icons stay crisp on top (`.gui-composer-host` z-index 5).
	const mountInScenes = Boolean(scenesEl?.isConnected);
	const scenesRect = mountInScenes ? scenesEl!.getBoundingClientRect() : null;
	const originLeft = scenesRect ? prev.rect.left - scenesRect.left : prev.rect.left;
	const originTop = scenesRect ? prev.rect.top - scenesRect.top : prev.rect.top;
	const targetLeft = scenesRect ? next.rect.left - scenesRect.left : next.rect.left;
	const targetTop = scenesRect ? next.rect.top - scenesRect.top : next.rect.top;

	const shell = document.createElement("div");
	shell.className = "gui-composer-morph-shell";
	shell.setAttribute("aria-hidden", "true");
	shell.style.position = mountInScenes ? "absolute" : "fixed";
	shell.style.left = "0";
	shell.style.top = "0";
	shell.style.margin = "0";
	shell.style.zIndex = "4";
	shell.style.pointerEvents = "none";
	shell.style.boxSizing = "border-box";
	shell.style.contain = "strict";
	shell.style.transformOrigin = "top left";
	shell.style.willChange = "transform, width, height, border-radius";
	applySurfaceSnapshot(shell, next.surface, prev.surface);

	const parentHost = mountInScenes ? scenesEl! : document.body;
	if (mountInScenes) {
		const composerHost = wrap.closest(".gui-composer-host");
		if (composerHost && composerHost.parentElement === scenesEl) {
			scenesEl!.insertBefore(shell, composerHost);
		} else {
			scenesEl!.appendChild(shell);
		}
	} else {
		parentHost.appendChild(shell);
	}

	if (scenesEl) scenesEl.dataset.sceneMorph = "1";
	wrap.dataset.composerMorphing = "1";

	const animations: Animation[] = [];
	const shellAnim = shell.animate(
		[
			{
				transform: `translate3d(${originLeft.toFixed(1)}px, ${originTop.toFixed(1)}px, 0)`,
				width: `${Math.max(1, prev.rect.width).toFixed(1)}px`,
				height: `${Math.max(1, prev.rect.height).toFixed(1)}px`,
				borderRadius: `${prev.radiusPx.toFixed(1)}px`,
			},
			{
				transform: `translate3d(${targetLeft.toFixed(1)}px, ${targetTop.toFixed(1)}px, 0)`,
				width: `${Math.max(1, next.rect.width).toFixed(1)}px`,
				height: `${Math.max(1, next.rect.height).toFixed(1)}px`,
				borderRadius: `${next.radiusPx.toFixed(1)}px`,
			},
		],
		{
			duration: MORPH_DURATION_MS,
			easing: MORPH_EASING,
			fill: "both",
			composite: "replace",
		},
	);
	animations.push(shellAnim);

	// Layer B: un-scaled content ride anchored by bottom center so text and icons stay crisp.
	const dx = prev.rect.left + prev.rect.width / 2 - (next.rect.left + next.rect.width / 2);
	const dy = prev.rect.top + prev.rect.height - (next.rect.top + next.rect.height);
	const wrapAnim = wrap.animate(
		[{ transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)` }, { transform: "translate3d(0, 0, 0)" }],
		{
			duration: MORPH_DURATION_MS,
			easing: MORPH_EASING,
			fill: "both",
			composite: "replace",
		},
	);
	animations.push(wrapAnim);

	// Cross-reveal incoming chrome lightly so shape change leads the eye.
	const card = resolveComposerCard(wrap);
	if (typeof card.animate === "function") {
		animations.push(
			card.animate([{ opacity: 0.35 }, { opacity: 1 }], {
				duration: 140,
				delay: 40,
				easing: MORPH_EASING,
				fill: "both",
			}),
		);
	}

	// On Session → Welcome, gently rise the emerging welcome wordmark/chips behind the pill.
	if (!toSession) {
		for (const selector of WELCOME_EXIT_SELECTORS) {
			const nodes = wrap.querySelectorAll<HTMLElement>(selector);
			for (const node of nodes) {
				if (typeof node.animate !== "function") continue;
				animations.push(
					node.animate(
						[
							{ opacity: 0, transform: "translate3d(0, 8px, 0)" },
							{ opacity: 1, transform: "translate3d(0, 0, 0)" },
						],
						{
							duration: 200,
							delay: 60,
							easing: MORPH_EASING,
							fill: "both",
						},
					),
				);
			}
		}
	}

	if (exitLayer && typeof exitLayer.animate === "function") {
		animations.push(
			exitLayer.animate(
				[
					{ opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
					{ opacity: 0, transform: "translate3d(0, -10px, 0) scale(0.985)" },
				],
				{
					duration: WELCOME_EXIT_DURATION_MS,
					easing: MORPH_EASING,
					fill: "both",
				},
			),
		);
	}

	let finished = false;
	const state: ActiveMorph = {
		shell,
		exitLayer,
		wrap,
		scenesEl,
		animations,
		startRaf: 0,
		cleanupTimer: 0,
		cleanup(): void {
			if (finished) return;
			finished = true;
			if (state.startRaf && typeof window.cancelAnimationFrame === "function") {
				window.cancelAnimationFrame(state.startRaf);
				state.startRaf = 0;
			}
			window.clearTimeout(state.cleanupTimer);
			for (const anim of state.animations) {
				try {
					anim.cancel();
				} catch {
					// already finished
				}
			}
			state.shell?.remove();
			state.exitLayer?.remove();
			delete state.wrap.dataset.composerMorphing;
			if (state.scenesEl) delete state.scenesEl.dataset.sceneMorph;
			if (activeMorph === state) activeMorph = null;
		},
	};
	activeMorph = state;

	const armCleanup = (): void => {
		if (finished) return;
		state.cleanupTimer = window.setTimeout(() => state.cleanup(), MORPH_DURATION_MS + 80);
		Promise.allSettled([shellAnim.finished, wrapAnim.finished]).then(() => state.cleanup());
	};

	const canPauseStart =
		typeof window.requestAnimationFrame === "function" &&
		typeof shellAnim.pause === "function" &&
		typeof shellAnim.play === "function";

	if (canPauseStart) {
		for (const anim of animations) pauseAtZero(anim);
		state.startRaf = window.requestAnimationFrame(() => {
			state.startRaf = 0;
			if (finished) return;
			startSynced(animations);
			armCleanup();
		});
	} else {
		startSynced(animations);
		armCleanup();
	}

	return true;
}
