/**
 * Scene-morph tool (M1.10 §3.3 一镜到底, peer/安卓壳批次 B).
 *
 * Two halves:
 *  - Outgoing scene: `stageLeavingScene` freezes the leaving scene as a
 *    fixed-position clone at its last viewport rect, hides its shared
 *    elements (they continue on the incoming side) and collapses the clone —
 *    height → 0 with the 8px slide, no full-screen opacity (§3.3 #2).
 *  - Incoming scene: `useMorphTarget` flies a mounted shared element from
 *    the rect cached for its `data-morph-id` (§3.3 #1, translate+scale
 *    linearized the way the desktop `morphFrame` / lightbox morph are).
 *
 * Flight geometry is the shared pure core in `components/image-morph.ts`
 * (single implementation — no local copy). Motion degradation (§3.4):
 * `gui-motion-off` / `prefers-reduced-motion` short-circuits both halves —
 * instant switch, no intermediate frames, glass material untouched.
 *
 * The clone is taken synchronously in the interaction handler, BEFORE the
 * React state flip commits: the original never visibly disappears (the
 * clone covers it), and React still owns/removes the original node.
 */

import { dismissEasing, oneTakeMotion } from "@musepi/client-motion/client";
import type { RefObject } from "react";
import { useLayoutEffect, useRef } from "react";
import { computeMorph, type MorphRect, motionDisabled } from "../components/image-morph";
import { animateSpring } from "./spring-motion";

/** 非共享元素滑出幅度 (§3.3 #2: 高度形变到 0 + 8px 下滑). */
export const SCENE_COLLAPSE_SLIDE_PX = 8;

/** Shared-element identity for a session title, used by both ends of the
 * mobile 列表↔会话 morph (workspace card ↔ header title). */
export function sessionTitleMorphId(sessionId: string): string {
	return `session-title-${sessionId}`;
}

/**
 * Shared-element identity for the accent tile that travels between tab slots.
 *
 * It is deliberately ONE constant, not one id per tab. Only one item is active
 * at a time, so the element that must travel is the single tile — the same
 * element before and after the switch. Keying it by destination (`tab-a`,
 * `tab-b`) meant the rect cached under the OUTGOING id was looked up under the
 * INCOMING one, so the lookup never matched and the tile teleported between
 * slots with no flight at all — the exact blink the constant prevents.
 */
export const TAB_DESTINATION_MORPH_ID = "tab-destination";

/** Kept for callers that still ask per destination; every tab resolves to the
 *  single travelling tile. */
export function tabMorphId(_tab: string): string {
	return TAB_DESTINATION_MORPH_ID;
}

export interface FlyElementOptions {
	durationMs?: number;
	easing?: string;
	/** Use clean 2-stop endpoints instead of 5-stop pre-warped frames (for spring curves like linear()). */
	twoStop?: boolean;
}

/**
 * Fly an element from the rect cached for it, generalised over the key.
 *
 * `useMorphTarget` covers the "mounted element carries the id" case. A tab bar
 * is the other case: the element that must travel is a single accent tile that
 * MOVES between two fixed slots, so there is no id on the new element to hang a
 * hook on — the caller passes the destination rect itself. Same keyframes and
 * same motion pair, so the two paths cannot drift.
 */
export function flyElement(
	el: HTMLElement | null,
	origin: MorphRect | null,
	options?: FlyElementOptions,
): Animation | null {
	if (!el || !origin || motionDisabled() || typeof el.animate !== "function") return null;
	const r = el.getBoundingClientRect();
	if (
		Math.abs(origin.left - r.left) < 0.5 &&
		Math.abs(origin.top - r.top) < 0.5 &&
		Math.abs(origin.width - r.width) < 0.5 &&
		Math.abs(origin.height - r.height) < 0.5
	) {
		return null;
	}
	const frames = sceneKeyframes(origin, { left: r.left, top: r.top, width: r.width, height: r.height });
	if (!frames) return null;
	// Preserve any resting inline transform (such as the tab bar indicator's
	// `translate(x, y)` slot placement). WAAPI defaults to `composite: "replace"`,
	// so animating bare delta frames would wipe out the resting translate during
	// flight and snap back on finish.
	const baseTransform = el.style.transform && el.style.transform !== "none" ? `${el.style.transform} ` : "";
	const motion = oneTakeMotion();
	const duration = options?.durationMs ?? motion.durationMs;
	const easing = options?.easing ?? motion.easing;
	const stops = options?.twoStop ? [frames[0], frames[frames.length - 1]] : frames;
	const keyframes = stops.map(transform => ({
		transform: `${baseTransform}${transform}`,
		transformOrigin: "top left",
	}));
	try {
		return el.animate(keyframes, { duration, easing, fill: "backwards" });
	} catch {
		return el.animate(keyframes, {
			duration,
			easing: "cubic-bezier(0.22, 1, 0.36, 1)",
			fill: "backwards",
		});
	}
}

/**
 * 高度形变时长阶梯 (§3.2): delta/6, clamped to [240, 480] — the HeightMorph
 * standard, so a full-screen collapse eases slower than a small panel.
 */
export function heightMorphMs(delta: number): number {
	if (!Number.isFinite(delta) || delta <= 0) return 240;
	return Math.min(480, Math.max(240, Math.round(delta / 6)));
}

/**
 * Flight keyframes for the incoming shared element: five linearized stops
 * from the source rect to identity (the morphFrame travel distribution —
 * short per-frame segments read as continuous flight). Returns null for
 * degenerate rects so the caller skips the flight.
 */
export function sceneKeyframes(origin: MorphRect, target: MorphRect): string[] | null {
	const m = computeMorph(origin, target);
	if (!m) return null;
	const at = (k: number): string =>
		`translate(${m.dx * k}px, ${m.dy * k}px) scale(${1 + (m.sx - 1) * k}, ${1 + (m.sy - 1) * k})`;
	return [at(1), at(0.8), at(0.55), at(0.28), at(0)];
}

// ── Shared-rect cache (source side → target side, across one commit) ──

const rectCache = new Map<string, MorphRect>();

/** Cache every `[data-morph-id]` rect under `scope` (viewport coords).
 * Clears previous entries — call once per scene switch, before any DOM
 * change (rects must be the pre-switch layout). */
export function cacheMorphRects(scope: ParentNode = document): void {
	rectCache.clear();
	if (typeof document === "undefined") return;
	for (const el of scope.querySelectorAll<HTMLElement>("[data-morph-id]")) {
		const id = el.dataset.morphId;
		if (!id) continue;
		const r = el.getBoundingClientRect();
		if (r.width > 0 && r.height > 0) {
			rectCache.set(id, { left: r.left, top: r.top, width: r.width, height: r.height });
		}
	}
}

/** Take (and clear) the cached source rect for a morph id. */
export function takeMorphRect(id: string): MorphRect | null {
	const rect = rectCache.get(id);
	rectCache.delete(id);
	return rect ?? null;
}

/**
 * Seed the shared morph rect cache from an external source (such as a native
 * HarmonyOS session row tapped before handing control back to the WebView).
 * Clears previous entries and ignores malformed or degenerate rects.
 */
export function seedMorphRect(id: string, rect: MorphRect): void {
	if (!id || id.trim() === "") return;
	if (
		!Number.isFinite(rect.left) ||
		!Number.isFinite(rect.top) ||
		!Number.isFinite(rect.width) ||
		!Number.isFinite(rect.height) ||
		rect.width <= 0 ||
		rect.height <= 0
	) {
		return;
	}
	rectCache.clear();
	rectCache.set(id, {
		left: rect.left,
		top: rect.top,
		width: rect.width,
		height: rect.height,
	});
}

/** Fly `el` from the cached rect of `id`, if one was staged this switch. */
export function flyFromCache(id: string, el: HTMLElement): void {
	if (motionDisabled()) return;
	const from = takeMorphRect(id);
	if (!from) return;
	const r = el.getBoundingClientRect();
	const frames = sceneKeyframes(from, { left: r.left, top: r.top, width: r.width, height: r.height });
	if (!frames) return;
	const motion = oneTakeMotion();
	el.animate(
		frames.map(transform => ({ transform, transformOrigin: "top left" })),
		{ duration: motion.durationMs, easing: motion.easing },
	);
}

/**
 * Shared-element target hook: attach the returned ref to the incoming
 * element carrying `data-morph-id={id}`. When the id changes (or on mount)
 * and a source rect was cached for it, the element flies from the source —
 * WAAPI directly on the DOM, no React state involved.
 */
export function useMorphTarget<T extends HTMLElement>(id: string | null): RefObject<T | null> {
	const ref = useRef<T | null>(null);
	useLayoutEffect(() => {
		if (!id) return;
		const el = ref.current;
		if (el) flyFromCache(id, el);
	}, [id]);
	return ref;
}

// ── Content-driven width morph ──

const MORPH_WIDTH_SETTLE_S = 0.32;

function morphWidthBounce(delta: number): number {
	const fraction = Math.max(0.05, Math.min(0.14, 8 / Math.max(24, delta)));
	return Math.min(fraction, 10 / Math.max(24, delta));
}

/**
 * Spring an element's width between measured content widths when `morphKey`
 * changes — the island pill (status text, notices, DM/room switch, compact↔full)
 * is the primary caller. An auto width cannot transition, so the new width is
 * measured with any ceiling lifted, the live width + velocity captured (for
 * smooth mid-flight retargeting), and the shared damped spring runs to the
 * new width without clobbering the element's CSS transitions; inline styles
 * release once converged so CSS owns the resting geometry again.
 *
 * Siblings, not substitutes — the morph family by job:
 * - `morphSurfaceClip` (view-transition.ts): a surface clips out of / back
 *   into its trigger rect (panel folds, anchored dialogs).
 * - `flyElement` / `useMorphTarget` (above): a shared element TRAVELS
 *   between scenes/slots.
 * - `HeightMorph` (ui-primitives): content HEIGHT changes.
 * - this hook: content WIDTH changes on one persistent element.
 */
export function useMorphWidth<T extends HTMLElement>(
	ref: RefObject<T | null>,
	morphKey: string,
	opts?: { maxWidth?: number },
): void {
	const prevTarget = useRef<number | null>(null);
	const active = useRef(false);
	const liveWidth = useRef<number | null>(null);
	const liveVelocity = useRef(0);
	const stopSpring = useRef<(() => void) | undefined>(undefined);
	const cap = opts?.maxWidth;
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		stopSpring.current?.();
		stopSpring.current = undefined;

		const inFlight = active.current && liveWidth.current !== null;
		const from = inFlight ? liveWidth.current! : prevTarget.current;
		const initialVelocity = inFlight ? liveVelocity.current : 0;

		el.style.width = "auto";
		el.style.maxWidth = "none";
		const measured = Math.min(el.offsetWidth, cap ?? Number.POSITIVE_INFINITY);
		prevTarget.current = measured;

		const prevWillChange = el.style.willChange;
		const release = (): void => {
			active.current = false;
			liveWidth.current = null;
			liveVelocity.current = 0;
			el.style.width = "";
			el.style.maxWidth = "";
			el.style.willChange = prevWillChange;
		};

		// A View Transition (such as BotMessageMarker -> BotDmCapsule) captures
		// the destination capsule in its natural resting box; pinning the old
		// width here would snapshot the incoming capsule squeezed.
		const vtOwnsGeometry = document.documentElement.classList.contains("gui-vt-bot-marker");
		if (
			from === null ||
			vtOwnsGeometry ||
			motionDisabled() ||
			(Math.abs(measured - from) < 1 && Math.abs(initialVelocity) < 4)
		) {
			release();
			return;
		}

		active.current = true;
		liveWidth.current = from;
		el.style.width = `${from}px`;
		el.style.willChange = "width";
		if (cap !== undefined) el.style.maxWidth = `${cap}px`;
		void el.offsetWidth;

		let settled = false;
		const settle = (): void => {
			if (settled) return;
			settled = true;
			stopSpring.current?.();
			stopSpring.current = undefined;
			release();
		};

		const delta = Math.abs(measured - from);
		const expanding = measured > from;
		const settleS = expanding ? MORPH_WIDTH_SETTLE_S : Math.min(0.24, MORPH_WIDTH_SETTLE_S);
		stopSpring.current = animateSpring(
			{
				from,
				to: measured,
				velocity: initialVelocity,
				visualDuration: settleS,
				// Critically damped on shrink with a brisker settle so narrow capsules
				// never squeeze past their resting width or drag at the tail.
				bounce: expanding ? morphWidthBounce(delta) : 0,
				maxDuration: settleS * 3,
			},
			(value, _elapsed, velocity) => {
				liveWidth.current = value;
				liveVelocity.current = velocity;
				el.style.width = `${Math.max(0, value)}px`;
				if (Math.abs(value - measured) < 0.5 && Math.abs(velocity) < 4) settle();
			},
			settle,
		);

		return () => {
			// Stop only the rAF loop here: if a new morphKey commits mid-flight,
			// the next effect run preserves `liveWidth` and `liveVelocity`.
			stopSpring.current?.();
			stopSpring.current = undefined;
		};
	}, [morphKey, cap, ref]);
}

// ── Leaving-scene freeze (clone + collapse) ──

/** Copy live canvas bitmaps into the clone (cloneNode clones the element,
 * not the pixel buffer — the dot-matrix brand mark would land blank). */
function copyCanvases(source: HTMLElement, clone: HTMLElement): void {
	const from = source.querySelectorAll("canvas");
	const to = clone.querySelectorAll("canvas");
	for (let i = 0; i < from.length && i < to.length; i++) {
		const ctx = to[i].getContext("2d");
		if (ctx && from[i].width > 0 && from[i].height > 0) ctx.drawImage(from[i], 0, 0);
	}
}

const SCROLLER_SELECTOR = ".sh-tab-page, .sh-connect, .sh-panel, .ms-settings-master, .ms-settings-detail";

/** Preserve inner scroll positions after the clone is attached to the DOM
 *  (detached elements silently clamp scrollTop/scrollLeft to 0). */
function copyScrollOffsets(source: HTMLElement, clone: HTMLElement): void {
	if (source.scrollTop > 0 || source.scrollLeft > 0) {
		clone.scrollTop = source.scrollTop;
		clone.scrollLeft = source.scrollLeft;
	}
	const from = source.querySelectorAll<HTMLElement>(SCROLLER_SELECTOR);
	const to = clone.querySelectorAll<HTMLElement>(SCROLLER_SELECTOR);
	for (let i = 0; i < from.length && i < to.length; i++) {
		const s = from[i];
		if (s.scrollTop > 0 || s.scrollLeft > 0) {
			to[i].scrollTop = s.scrollTop;
			to[i].scrollLeft = s.scrollLeft;
		}
	}
}

/** Hide completely offscreen settings category blocks inside the leaving clone
 *  so mobile WebViews skip painting them without collapsing scrollHeight (which
 *  would clamp scrollTop back to 0 and flash the top of the page). */
function pruneOffscreenCloneBlocks(source: HTMLElement, clone: HTMLElement, viewportRect: DOMRect): void {
	const srcBlocks = source.querySelectorAll<HTMLElement>(".ms-settings-category");
	const cloneBlocks = clone.querySelectorAll<HTMLElement>(".ms-settings-category");
	for (let i = 0; i < srcBlocks.length && i < cloneBlocks.length; i++) {
		const r = srcBlocks[i].getBoundingClientRect();
		if (r.bottom < viewportRect.top - 40 || r.top > viewportRect.bottom + 40) {
			cloneBlocks[i].style.visibility = "hidden";
		}
	}
}

/**
 * Freeze the outgoing scene and collapse it in place (§3.3 #2).
 * Call from the interaction handler that flips the scene, BEFORE the state
 * update commits: the clone (a detached copy — React keeps ownership of the
 * original) is appended at the original's viewport rect and starts
 * collapsing immediately, so the very next paint already shows the morph.
 * Shared elements inside the clone are hidden — their flight continues on
 * the incoming side. Motion-off: no clone at all, instant switch.
 */
/** Node-count ceiling above which cloning the leaving scene would cause a
 *  main-thread jank spike (e.g. a long chat transcript). Above this limit,
 *  skip the DOM clone and let the incoming scene's GPU enter beat carry the
 *  transition cleanly. */
const MAX_LEAVE_CLONE_NODES = 650;

function exceedsLeaveCloneBudget(root: HTMLElement): boolean {
	if (typeof document === "undefined" || typeof document.createTreeWalker !== "function") return false;
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
	let count = 0;
	while (walker.nextNode()) {
		if (++count > MAX_LEAVE_CLONE_NODES) return true;
	}
	return false;
}

export type SceneLeaveDirection = "forward" | "backward" | "vertical";

export function stageLeavingScene(root: HTMLElement | null, options?: { direction?: SceneLeaveDirection }): void {
	if (!root || typeof document === "undefined" || !document.body) return;
	if (motionDisabled() || !root.isConnected) return;
	if (exceedsLeaveCloneBudget(root)) return;
	const rect = root.getBoundingClientRect();
	if (rect.width <= 0 || rect.height <= 0) return;
	const clone = root.cloneNode(true) as HTMLElement;
	copyCanvases(root, clone);
	pruneOffscreenCloneBlocks(root, clone, rect);
	// The shared elements keep flying on the incoming side — drop the
	// frozen copies so nothing double-paints during the collapse.
	for (const shared of clone.querySelectorAll<HTMLElement>("[data-morph-id]")) {
		shared.style.opacity = "0";
	}
	const wrap = document.createElement("div");
	wrap.className = "sh-scene-leaving";
	wrap.setAttribute("aria-hidden", "true");
	wrap.setAttribute("inert", "");
	wrap.style.left = `${rect.left}px`;
	wrap.style.top = `${rect.top}px`;
	wrap.style.width = `${rect.width}px`;
	wrap.style.height = `${rect.height}px`;
	wrap.appendChild(clone);
	document.body.appendChild(wrap);
	copyScrollOffsets(root, clone);
	// Animate compositor-only properties (opacity + transform) instead of
	// layout-triggering `height`, preventing per-frame reflow on mobile WebViews.
	const direction = options?.direction;
	const endTransform =
		direction === "forward"
			? "translate3d(-72px, 0, 0)"
			: direction === "backward"
				? "translate3d(72px, 0, 0)"
				: `translate3d(0, ${SCENE_COLLAPSE_SLIDE_PX}px, 0)`;
	const duration = direction && direction !== "vertical" ? 280 : Math.min(200, heightMorphMs(rect.height));
	const anim = wrap.animate(
		[
			{ opacity: 1, transform: "translate3d(0, 0, 0)" },
			{ opacity: 0, transform: endTransform },
		],
		{ duration, easing: dismissEasing(), fill: "forwards" },
	);
	const done = (): void => wrap.remove();
	anim.addEventListener("finish", done, { once: true });
	anim.addEventListener("cancel", done, { once: true });
	// Backgrounded tabs can stall the finish event; the fallback clears the
	// clone right after the timeline would have ended either way.
	setTimeout(done, duration + 120);
}
