import { flushSync } from "react-dom";
import { motionDisabled, oneTakeMotion } from "./motion-tokens";

/**
 * View Transitions for a surface that has a visible trigger — the browser's
 * own shared-element transition (what HarmonyOS calls 共享元素转场 / 一镜到底).
 *
 * The trigger element is named for the OLD snapshot only; the destination
 * (a dialog) carries the same `view-transition-name` in CSS. The browser
 * matches the two rectangles, animates position and size on one composited
 * group, and cross-fades the content — no hand-written transforms, no second
 * panel, and the content of either side never stretches because each snapshot
 * is drawn at its own size.
 *
 * This module is the one owner of the morph contract for every client
 * surface. It lives in the lowest client package so lower UI packages
 * (plugin market, locale) consume the same helpers instead of hand-rolling
 * a local `startViewTransition`; `client-core` re-exports it from its
 * historical `lib/view-transition` path.
 */

type ViewTransitionDocument = Document & {
	startViewTransition?: (update: () => void) => { finished: Promise<void> };
};

/** A CSS custom-ident for a shared surface: `prefix` + a sanitized id. */
export function surfaceName(prefix: string, id: string): string {
	return `${prefix}-${id.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

/** Motion must be allowed by the runtime, the app toggle, and the OS setting. */
export function sharedSurfaceTransitionAllowed(): boolean {
	const doc = globalThis.document as ViewTransitionDocument | undefined;
	if (!doc?.startViewTransition) return false;
	return !motionDisabled();
}

export interface SurfaceClipRect {
	top: number;
	right: number;
	bottom: number;
	left: number;
}

export function clipPathForAnchor(anchor: SurfaceClipRect, surface: SurfaceClipRect, radius: number): string {
	const top = Math.max(0, anchor.top - surface.top);
	const right = Math.max(0, surface.right - anchor.right);
	const bottom = Math.max(0, surface.bottom - anchor.bottom);
	const left = Math.max(0, anchor.left - surface.left);
	return `inset(${top}px ${right}px ${bottom}px ${left}px round ${radius}px)`;
}

/**
 * Marker + transition bootstrap shared by every one-take entry point: the
 * class tells the dialog CSS to skip its own entrance while the browser owns
 * the geometry, and it leaves with the transition.
 */
const transitionClassUsers = new Map<string, number>();
const activeLeavingSurfaces = new Map<string, Set<HTMLElement>>();

function retainTransitionClasses(classes: readonly string[]): void {
	for (const name of classes) {
		transitionClassUsers.set(name, (transitionClassUsers.get(name) ?? 0) + 1);
		document.documentElement.classList.add(name);
	}
}

function releaseTransitionClasses(classes: readonly string[]): void {
	for (const name of classes) {
		const users = (transitionClassUsers.get(name) ?? 1) - 1;
		if (users <= 0) {
			transitionClassUsers.delete(name);
			document.documentElement.classList.remove(name);
		} else {
			transitionClassUsers.set(name, users);
		}
	}
}

function trackLeavingSurface(name: string, el: HTMLElement): void {
	let set = activeLeavingSurfaces.get(name);
	if (!set) {
		set = new Set();
		activeLeavingSurfaces.set(name, set);
	}
	set.add(el);
}

function untrackLeavingSurface(name: string, el: HTMLElement): void {
	const set = activeLeavingSurfaces.get(name);
	if (!set) return;
	set.delete(el);
	if (set.size === 0) activeLeavingSurfaces.delete(name);
}

function setRootPropIfChanged(root: HTMLElement, prop: string, value: string): void {
	if (root.style.getPropertyValue(prop) !== value) {
		root.style.setProperty(prop, value);
	}
}

function removeRootPropIfSet(root: HTMLElement, prop: string): void {
	if (root.style.getPropertyValue(prop)) {
		root.style.removeProperty(prop);
	}
}

function beginTransition(
	doc: ViewTransitionDocument,
	update: () => void,
	classes: readonly string[],
	onFinished?: () => void,
	onCleanup?: () => void,
): { finished: Promise<void> } {
	const classesToRetain = ["gui-view-transition", ...classes];
	retainTransitionClasses(classesToRetain);
	let transition: { finished: Promise<void> };
	try {
		transition = doc.startViewTransition(() => flushSync(update));
	} catch {
		// Nested or otherwise refused by the browser: the update must still
		// land (the dialog opens without its morph) instead of the click
		// handler throwing the open away.
		releaseTransitionClasses(classesToRetain);
		onCleanup?.();
		flushSync(update);
		onFinished?.();
		return { finished: Promise.resolve() };
	}
	void transition.finished.finally(() => {
		releaseTransitionClasses(classesToRetain);
		onCleanup?.();
		onFinished?.();
	});
	return transition;
}

/** Options shared by every entry point: `surfaceOnly` drops the root
 *  snapshots, so the surrounding page never cross-fades (a named surface
 *  morphs alone). Without it a full-window transition reads as a flash. */
export interface MorphOptions {
	/** Drop the root snapshots (default for named-surface morphs: the page
	 *  must never cross-fade, only the named surface moves). Pass false to
	 *  keep the window cross-fade. */
	surfaceOnly?: boolean;
	/** Extra class on <html> for the transition window (per-scene naming). */
	extraClass?: string;
	/** Called once the browser has finished the transition (or cancelled it). */
	onFinished?: () => void;
}

/** Classes for one transition window. Named-surface morphs default to
 *  `surfaceOnly`: the root must never cross-fade, or the whole window flashes. */
function transitionClasses(options: MorphOptions | undefined, surfaceOnlyDefault: boolean): string[] {
	const classes: string[] = [];
	if (options?.surfaceOnly ?? surfaceOnlyDefault) classes.push("gui-vt-surface-only");
	if (options?.extraClass) classes.push(...options.extraClass.split(/\s+/).filter(Boolean));
	return classes;
}

/**
 * Run `update` inside a same-document view transition with `element` as the
 * shared rectangle. Falls back to a plain update where the API or motion is
 * unavailable, so the dialog keeps its ordinary entrance. Returns the
 * transition handle when a morph actually started, so callers can guard
 * against overlapping morphs; `undefined` means the update already landed.
 */
export function morphSurfaceFrom(
	element: Element | null,
	name: string,
	update: () => void,
	options?: MorphOptions,
): { finished: Promise<void> } | undefined {
	const doc = globalThis.document as ViewTransitionDocument | undefined;
	if (!element || !doc?.startViewTransition || !sharedSurfaceTransitionAllowed()) {
		update();
		return undefined;
	}
	const origin = element as HTMLElement;
	// Clear any tracked leaving surface for this name in O(1) without forcing
	// style resolution across every open `.gui-dialog`. Fall back to checking
	// only `.gui-dialog--closing` nodes (0 in steady state) for dialogs closed
	// outside `morphSurfaceBack`.
	const trackedLeaving = activeLeavingSurfaces.get(name);
	if (trackedLeaving) {
		for (const leaving of trackedLeaving) {
			if (leaving !== origin) leaving.style.viewTransitionName = "none";
		}
	}
	for (const dialog of document.querySelectorAll<HTMLElement>(".gui-dialog--closing")) {
		if (dialog === origin || trackedLeaving?.has(dialog)) continue;
		if (getComputedStyle(dialog).viewTransitionName === name) dialog.style.viewTransitionName = "none";
	}
	const previous = origin.style.viewTransitionName;
	origin.style.viewTransitionName = name;
	return beginTransition(
		doc,
		() => {
			// The new state must hold exactly one element with this name: the
			// destination is what carries it now.
			origin.style.viewTransitionName = previous;
			update();
		},
		transitionClasses(options, true),
		options?.onFinished,
		() => {
			origin.style.viewTransitionName = previous;
		},
	);
}

/**
 * The reverse move, for a dialog that closes back to its trigger.
 *
 * The dialog already carries the name in the old snapshot (its class supplies
 * it). Inside the update the leaving dialog drops it and the destination takes
 * it, so the new state names exactly one element and the browser pairs the two
 * rectangles in the other direction.
 */
export function morphSurfaceBack(
	from: Element | null,
	to: Element | null,
	name: string,
	update: () => void,
	options?: MorphOptions,
): { finished: Promise<void> } | undefined {
	const doc = globalThis.document as ViewTransitionDocument | undefined;
	if (!to || !doc?.startViewTransition || !sharedSurfaceTransitionAllowed()) {
		update();
		return undefined;
	}
	const destination = to as HTMLElement;
	const leaving = from as HTMLElement | null;
	const previous = destination.style.viewTransitionName;
	if (leaving) trackLeavingSurface(name, leaving);
	return beginTransition(
		doc,
		() => {
			if (leaving) leaving.style.viewTransitionName = "none";
			destination.style.viewTransitionName = name;
			update();
		},
		transitionClasses(options, true),
		options?.onFinished,
		() => {
			destination.style.viewTransitionName = previous;
			if (leaving) {
				untrackLeavingSurface(name, leaving);
				leaving.style.viewTransitionName = "";
			}
		},
	);
}

export interface ClipMorphOptions extends MorphOptions {
	direction: "from-anchor" | "to-anchor";
}

interface ActiveClipMorph {
	id: number;
	viewTransitionName: string;
	anchorClip: string;
	/** The surface rectangle published for this morph, restored with it. */
	surfaceBox: { top: string; left: string; width: string; height: string };
}

const activeClipMorphs = new WeakMap<HTMLElement, ActiveClipMorph>();
let clipMorphSequence = 0;

/** The named surface's border box, published as the transition's coordinate space.
 *
 *  A fold changes the surface's box to nothing (`width: 0`), and the browser
 *  sizes `::view-transition-group` from the NEW state unless told otherwise.
 *  The group then collapses to a 2×2 box in the window's top-left corner and
 *  the old snapshot is squeezed into it — the panel visibly "disappears" and
 *  the clip lands somewhere else entirely. Pinning the group to the box the
 *  morph is measured against (the folded-away rect when folding, the expanded
 *  rect when unfolding) keeps the snapshot at its real size, so the inset is
 *  the only thing that moves. */
function publishSurfaceRect(root: HTMLElement, rect: DOMRect): void {
	setRootPropIfChanged(root, "--gui-vt-surface-top", `${Math.round(rect.top)}px`);
	setRootPropIfChanged(root, "--gui-vt-surface-left", `${Math.round(rect.left)}px`);
	setRootPropIfChanged(root, "--gui-vt-surface-w", `${Math.round(rect.width)}px`);
	setRootPropIfChanged(root, "--gui-vt-surface-h", `${Math.round(rect.height)}px`);
}

function readSurfaceBox(root: HTMLElement): ActiveClipMorph["surfaceBox"] {
	return {
		top: root.style.getPropertyValue("--gui-vt-surface-top"),
		left: root.style.getPropertyValue("--gui-vt-surface-left"),
		width: root.style.getPropertyValue("--gui-vt-surface-w"),
		height: root.style.getPropertyValue("--gui-vt-surface-h"),
	};
}

function restoreSurfaceBox(root: HTMLElement, box: ActiveClipMorph["surfaceBox"]): void {
	for (const [name, value] of [
		["--gui-vt-surface-top", box.top],
		["--gui-vt-surface-left", box.left],
		["--gui-vt-surface-w", box.width],
		["--gui-vt-surface-h", box.height],
	] as const) {
		if (value) setRootPropIfChanged(root, name, value);
		else removeRootPropIfSet(root, name);
	}
}

/** Clip one named surface from or back to its persistent trigger rectangle. */
export function morphSurfaceClip(
	surface: Element | null,
	anchor: Element | null,
	name: string,
	update: () => void,
	options: ClipMorphOptions,
): { finished: Promise<void> } | undefined {
	const doc = globalThis.document as ViewTransitionDocument | undefined;
	if (!surface || !anchor || !doc?.startViewTransition || !sharedSurfaceTransitionAllowed()) {
		update();
		return undefined;
	}
	const surfaceElement = surface as HTMLElement;
	const anchorElement = anchor as HTMLElement;
	const root = doc.documentElement as HTMLElement;
	const previous = activeClipMorphs.get(surfaceElement);
	const active: ActiveClipMorph = {
		id: ++clipMorphSequence,
		viewTransitionName: previous?.viewTransitionName ?? surfaceElement.style.viewTransitionName,
		anchorClip: previous?.anchorClip ?? root.style.getPropertyValue("--gui-vt-anchor-clip"),
		surfaceBox: previous?.surfaceBox ?? readSurfaceBox(root),
	};
	activeClipMorphs.set(surfaceElement, active);
	const anchorRect = anchorElement.getBoundingClientRect();
	const radius = Number.parseFloat(getComputedStyle(anchorElement).borderTopLeftRadius) || 0;
	// Measure the surface border box once and publish both clip insets and
	// group bounds from the same DOMRect.
	const publishGeometry = (): void => {
		const rect = surfaceElement.getBoundingClientRect();
		if (rect.width > 0 && rect.height > 0) {
			setRootPropIfChanged(root, "--gui-vt-anchor-clip", clipPathForAnchor(anchorRect, rect, radius));
		}
		publishSurfaceRect(root, rect);
	};
	if (options.direction === "to-anchor") {
		publishGeometry();
	}
	surfaceElement.style.viewTransitionName = name;
	const directionClass = `gui-vt-clip-${options.direction}`;
	return beginTransition(
		doc,
		() => {
			update();
			if (options.direction === "from-anchor") {
				publishGeometry();
			}
		},
		[...transitionClasses(options, true), directionClass],
		options?.onFinished,
		() => {
			if (activeClipMorphs.get(surfaceElement) !== active) return;
			surfaceElement.style.viewTransitionName = active.viewTransitionName;
			if (active.anchorClip) setRootPropIfChanged(root, "--gui-vt-anchor-clip", active.anchorClip);
			else removeRootPropIfSet(root, "--gui-vt-anchor-clip");
			restoreSurfaceBox(root, active.surfaceBox);
			activeClipMorphs.delete(surfaceElement);
		},
	);
}

/**
 * A plain same-document transition for a layout change (grid ⇄ list). Named
 * elements morph individually; everything else cross-fades, which is the
 * "shared container" half of Huawei's one-take: the container's bounds and its
 * children's movement read as one continuous change.
 */
export function withViewTransition(
	update: () => void,
	options?: MorphOptions,
): { finished: Promise<void> } | undefined {
	const doc = globalThis.document as ViewTransitionDocument | undefined;
	if (!doc?.startViewTransition || !sharedSurfaceTransitionAllowed()) {
		update();
		return undefined;
	}
	return beginTransition(doc, update, transitionClasses(options, false), options?.onFinished);
}

export interface InterruptibleClipLayoutSync {
	/**
	 * Synchronize the neighbouring flex main view's width with the clip morph
	 * without squashing the panel's own inner layout:
	 * - `"width"`: animate a wrapper's `width` (`0px <-> openWidth`) while its
	 *   inner card stays full-width and clips via `clip-path`.
	 * - `"margin-left"`: animate the surface's `margin-left` (`openMargin <->
	 *   -(width + marginRight)`) so its flex footprint shrinks to `0px` while
	 *   the card itself stays pinned at its full width and right edge.
	 */
	mode: "width" | "margin-left";
	/** Element to animate for `"width"` mode; defaults to the clip surface. */
	target?: ClipTarget;
}

export interface InterruptibleClipOptions {
	direction: "from-anchor" | "to-anchor";
	/** When the collapsed resting state is a visible strip (e.g. a 56px capsule
	 *  column) rather than 0px, clip toward/from that strip width on the given
	 *  edge instead of collapsing to the toggle button's 26x26 box. */
	collapsedWidth?: number;
	collapsedEdge?: "left" | "right";
	/** Optional synchronized flex-width animation so the adjacent main column
	 *  resizes smoothly in lockstep with the clip-path fold/unfold. */
	layoutSync?: InterruptibleClipLayoutSync;
	onFinished?: () => void;
}

export type ClipTarget = Element | (() => Element | null) | null;

interface ClipInsets {
	top: number;
	right: number;
	bottom: number;
	left: number;
	radius: number;
}

interface ActiveLayoutSync {
	mode: "width" | "margin-left";
	element: HTMLElement;
	animation: Animation;
	from: number;
	to: number;
	openValue: number;
	closedValue: number;
	prevWidth: string;
	prevFlexShrink: string;
	prevMarginLeft: string;
}

interface ActiveInterruptibleClip {
	id: number;
	direction: "from-anchor" | "to-anchor";
	animation: Animation;
	from: ClipInsets;
	to: ClipInsets;
	anchorClip: ClipInsets;
	openClip: ClipInsets;
	prevWillChange: string;
	prevPointerEvents: string;
	layout?: ActiveLayoutSync;
}

const activeInterruptibleClips = new WeakMap<HTMLElement, ActiveInterruptibleClip>();
let interruptibleClipSequence = 0;

function resolveClipTarget(target: ClipTarget): HTMLElement | null {
	const el = typeof target === "function" ? target() : target;
	return (el as HTMLElement | null) ?? null;
}

function clipInsetsForAnchor(anchor: SurfaceClipRect, surface: SurfaceClipRect, radius: number): ClipInsets {
	const surfaceWidth = Math.max(0, surface.right - surface.left);
	const surfaceHeight = Math.max(0, surface.bottom - surface.top);
	// Clamp insets to the surface's own dimensions so an external anchor (such
	// as the right-rail collapse button sitting outside `.gui-pane-right--inner`)
	// meets the panel's near edge immediately instead of spending initial frames
	// clipped beyond 100%.
	const top = Math.min(surfaceHeight, Math.max(0, anchor.top - surface.top));
	const bottom = Math.min(Math.max(0, surfaceHeight - top), Math.max(0, surface.bottom - anchor.bottom));
	const left = Math.min(surfaceWidth, Math.max(0, anchor.left - surface.left));
	const right = Math.min(Math.max(0, surfaceWidth - left), Math.max(0, surface.right - anchor.right));
	return { top, right, bottom, left, radius };
}

function clipInsetsForCollapsedStrip(
	surface: SurfaceClipRect,
	collapsedWidth: number,
	edge: "left" | "right",
	radius: number,
): ClipInsets {
	const surfaceWidth = Math.max(0, surface.right - surface.left);
	const inset = Math.max(0, surfaceWidth - Math.max(0, collapsedWidth));
	return edge === "right"
		? { top: 0, right: 0, bottom: 0, left: inset, radius }
		: { top: 0, right: inset, bottom: 0, left: 0, radius };
}

function formatClipInsets(c: ClipInsets): string {
	return `inset(${c.top.toFixed(2)}px ${c.right.toFixed(2)}px ${c.bottom.toFixed(2)}px ${c.left.toFixed(2)}px round ${c.radius.toFixed(2)}px)`;
}

const CLIP_INSET_RE = /inset\(\s*([^)]+)\s*\)/i;
const CLIP_ROUND_SPLIT_RE = /\s+round\s+/i;

function parseClipInsets(raw: string): ClipInsets | null {
	const match = CLIP_INSET_RE.exec(raw);
	if (!match) return null;
	const [insetsPart = "", roundPart = ""] = match[1]!.split(CLIP_ROUND_SPLIT_RE);
	const nums = insetsPart
		.trim()
		.split(/\s+/)
		.map(token => Number.parseFloat(token))
		.filter(n => Number.isFinite(n));
	if (nums.length === 0) return null;
	const top = nums[0]!;
	const right = nums[1] ?? top;
	const bottom = nums[2] ?? top;
	const left = nums[3] ?? right;
	const radiusRaw = Number.parseFloat(roundPart.trim().split(/\s+/)[0] ?? "");
	const radius = Number.isFinite(radiusRaw) ? radiusRaw : 0;
	return { top, right, bottom, left, radius };
}

function interpolateClipInsets(from: ClipInsets, to: ClipInsets, t: number): ClipInsets {
	const clamped = Math.max(0, Math.min(1, t));
	return {
		top: from.top + (to.top - from.top) * clamped,
		right: from.right + (to.right - from.right) * clamped,
		bottom: from.bottom + (to.bottom - from.bottom) * clamped,
		left: from.left + (to.left - from.left) * clamped,
		radius: from.radius + (to.radius - from.radius) * clamped,
	};
}

function readLiveClipInsets(
	el: HTMLElement,
	active: ActiveInterruptibleClip,
): { current: ClipInsets; progress: number; hasExactProgress: boolean } {
	const rawProgress = active.animation.effect?.getComputedTiming?.().progress;
	const hasExactProgress = typeof rawProgress === "number" && Number.isFinite(rawProgress);
	const progress = hasExactProgress ? Math.max(0, Math.min(1, rawProgress)) : 0.5;
	// Prefer WAAPI's eased `getComputedTiming().progress` in O(1) to avoid
	// forcing synchronous style resolution on every mid-flight interruption.
	if (hasExactProgress) {
		return {
			current: interpolateClipInsets(active.from, active.to, progress),
			progress,
			hasExactProgress: true,
		};
	}
	const computed =
		typeof getComputedStyle === "function" ? parseClipInsets(getComputedStyle(el).clipPath || "") : null;
	return {
		current: computed ?? interpolateClipInsets(active.from, active.to, progress),
		progress,
		hasExactProgress: false,
	};
}

/**
 * Cancel any in-flight interruptible WAAPI clip animation on `surface` and
 * restore its inline styles immediately. Used when a View Transition (such as
 * `gui-vt-agent-island`) takes ownership of the panel open/close gesture so
 * no competing `clip-path` masks the shared-element snapshot.
 */
function cleanupLayoutSync(layout: ActiveLayoutSync | undefined): void {
	if (!layout) return;
	layout.animation.cancel();
	if (layout.mode === "width") {
		layout.element.style.width = layout.prevWidth;
		layout.element.style.flexShrink = layout.prevFlexShrink;
	} else {
		layout.element.style.marginLeft = layout.prevMarginLeft;
	}
}

function readLiveLayoutValue(layout: ActiveLayoutSync, progress: number, hasExactProgress: boolean): number {
	if (hasExactProgress) {
		return layout.from + (layout.to - layout.from) * progress;
	}
	const cs = typeof getComputedStyle === "function" ? getComputedStyle(layout.element) : null;
	const raw = cs ? Number.parseFloat(layout.mode === "width" ? cs.width : cs.marginLeft) : Number.NaN;
	if (Number.isFinite(raw)) return raw;
	return layout.from + (layout.to - layout.from) * Math.max(0, Math.min(1, progress));
}

export function cancelSurfaceClip(surface: Element | null): void {
	const surfaceElement = surface as HTMLElement | null;
	if (!surfaceElement) return;
	const prev = activeInterruptibleClips.get(surfaceElement);
	if (!prev) return;
	activeInterruptibleClips.delete(surfaceElement);
	prev.animation.cancel();
	cleanupLayoutSync(prev.layout);
	surfaceElement.style.willChange = prev.prevWillChange;
	surfaceElement.style.pointerEvents = prev.prevPointerEvents;
	surfaceElement.style.clipPath = "";
}

/**
 * Interruptible WAAPI clip-path morph for collapsing and expanding side panels
 * toward/from their persistent toggle anchor (or capsule strip width).
 *
 * Accepts either direct DOM elements or lazy getters so panels that mount
 * lazily on first expand (e.g. `ContextPanel` behind `panelShellMounted`) or
 * swap their inner `<aside>` root when toggling collapsed state (e.g. Bot
 * lane capsule vs full pane) always resolve the live connected element AFTER
 * `flushSync(update)`.
 */
export function animateSurfaceClip(
	surface: ClipTarget,
	anchor: ClipTarget,
	update: () => void,
	options: InterruptibleClipOptions,
): { finished: Promise<void> } {
	const initialSurface = resolveClipTarget(surface);

	const cleanupActive = (el: HTMLElement | null): void => {
		if (!el) return;
		const existing = activeInterruptibleClips.get(el);
		if (!existing) return;
		activeInterruptibleClips.delete(el);
		existing.animation.cancel();
		cleanupLayoutSync(existing.layout);
		el.style.willChange = existing.prevWillChange;
		el.style.pointerEvents = existing.prevPointerEvents;
		el.style.clipPath = "";
	};

	const finishImmediately = (alreadyFlushed = false): { finished: Promise<void> } => {
		cleanupActive(initialSurface);
		if (!alreadyFlushed) flushSync(update);
		options.onFinished?.();
		return { finished: Promise.resolve() };
	};

	if (motionDisabled()) {
		return finishImmediately();
	}

	const motion = oneTakeMotion();
	const prev = initialSurface ? activeInterruptibleClips.get(initialSurface) : undefined;

	let surfaceElement: HTMLElement | null = initialSurface;
	let anchorElement: HTMLElement | null = resolveClipTarget(anchor);
	let from: ClipInsets;
	let to: ClipInsets;
	let anchorClip: ClipInsets;
	let openClip: ClipInsets;
	let duration = motion.durationMs;
	let prevWillChange = prev ? prev.prevWillChange : (surfaceElement?.style.willChange ?? "");
	let prevPointerEvents = prev ? prev.prevPointerEvents : (surfaceElement?.style.pointerEvents ?? "");

	let layoutPlan:
		| {
				mode: "width" | "margin-left";
				element: HTMLElement;
				from: number;
				to: number;
				openValue: number;
				closedValue: number;
				prevWidth: string;
				prevFlexShrink: string;
				prevMarginLeft: string;
		  }
		| undefined;

	const buildFreshLayoutPlan = (
		resolvedSurface: HTMLElement,
		surfaceRect: SurfaceClipRect & { width: number },
		direction: "from-anchor" | "to-anchor",
	): typeof layoutPlan => {
		const spec = options.layoutSync;
		if (!spec) return undefined;
		const targetEl = (spec.target ? resolveClipTarget(spec.target) : null) ?? resolvedSurface;
		if (!targetEl || typeof targetEl.animate !== "function") return undefined;
		if (spec.mode === "width") {
			const openValue = targetEl === resolvedSurface ? surfaceRect.width : targetEl.getBoundingClientRect().width;
			if (openValue <= 0) return undefined;
			const closedValue = 0;
			return {
				mode: "width",
				element: targetEl,
				from: direction === "from-anchor" ? closedValue : openValue,
				to: direction === "from-anchor" ? openValue : closedValue,
				openValue,
				closedValue,
				prevWidth: targetEl.style.width,
				prevFlexShrink: targetEl.style.flexShrink,
				prevMarginLeft: targetEl.style.marginLeft,
			};
		}
		const cs = typeof getComputedStyle === "function" ? getComputedStyle(targetEl) : null;
		const openValue = cs ? Number.parseFloat(cs.marginLeft) || 0 : 0;
		const marginRight = cs ? Number.parseFloat(cs.marginRight) || 0 : 0;
		const closedValue = -(surfaceRect.width + marginRight);
		return {
			mode: "margin-left",
			element: targetEl,
			from: direction === "from-anchor" ? closedValue : openValue,
			to: direction === "from-anchor" ? openValue : closedValue,
			openValue,
			closedValue,
			prevWidth: targetEl.style.width,
			prevFlexShrink: targetEl.style.flexShrink,
			prevMarginLeft: targetEl.style.marginLeft,
		};
	};

	if (options.direction === "from-anchor") {
		if (prev && initialSurface) {
			const { current, progress, hasExactProgress } = readLiveClipInsets(initialSurface, prev);
			const prevLayout = prev.layout;
			const liveLayoutVal = prevLayout ? readLiveLayoutValue(prevLayout, progress, hasExactProgress) : undefined;
			activeInterruptibleClips.delete(initialSurface);
			prev.animation.cancel();
			prevLayout?.animation.cancel();
			flushSync(update);
			surfaceElement = resolveClipTarget(surface) ?? initialSurface;
			const restoreInitialSurface = (): void => {
				initialSurface.style.willChange = prev.prevWillChange;
				initialSurface.style.pointerEvents = prev.prevPointerEvents;
				initialSurface.style.clipPath = "";
			};
			if (!surfaceElement || typeof surfaceElement.animate !== "function") {
				restoreInitialSurface();
				cleanupLayoutSync(prevLayout);
				return finishImmediately(true);
			}
			if (surfaceElement !== initialSurface) {
				restoreInitialSurface();
				prevWillChange = surfaceElement.style.willChange;
				prevPointerEvents = surfaceElement.style.pointerEvents;
			}
			from = current;
			to = prev.openClip;
			anchorClip = prev.anchorClip;
			openClip = prev.openClip;
			duration =
				prev.direction === "to-anchor"
					? Math.max(140, Math.round(motion.durationMs * (0.35 + 0.65 * progress)))
					: motion.durationMs;
			if (
				prevLayout &&
				liveLayoutVal !== undefined &&
				(surfaceElement === initialSurface || prevLayout.element !== initialSurface)
			) {
				layoutPlan = {
					mode: prevLayout.mode,
					element: prevLayout.element,
					from: liveLayoutVal,
					to: prevLayout.openValue,
					openValue: prevLayout.openValue,
					closedValue: prevLayout.closedValue,
					prevWidth: prevLayout.prevWidth,
					prevFlexShrink: prevLayout.prevFlexShrink,
					prevMarginLeft: prevLayout.prevMarginLeft,
				};
			} else if (prevLayout) {
				cleanupLayoutSync(prevLayout);
			}
		} else {
			flushSync(update);
			surfaceElement = resolveClipTarget(surface);
			anchorElement = resolveClipTarget(anchor);
			if (!surfaceElement || typeof surfaceElement.animate !== "function") {
				return finishImmediately(true);
			}
			if (options.collapsedWidth === undefined && !anchorElement) {
				return finishImmediately(true);
			}
			prevWillChange = surfaceElement.style.willChange;
			prevPointerEvents = surfaceElement.style.pointerEvents;
			const surfaceRect = surfaceElement.getBoundingClientRect();
			if (surfaceRect.width === 0 || surfaceRect.height === 0) {
				options.onFinished?.();
				return { finished: Promise.resolve() };
			}
			const surfaceRadius = Number.parseFloat(getComputedStyle(surfaceElement).borderTopLeftRadius) || 0;
			openClip = { top: 0, right: 0, bottom: 0, left: 0, radius: surfaceRadius };
			if (options.collapsedWidth !== undefined) {
				anchorClip = clipInsetsForCollapsedStrip(
					surfaceRect,
					options.collapsedWidth,
					options.collapsedEdge ?? "left",
					surfaceRadius,
				);
			} else {
				const anchorRect = anchorElement!.getBoundingClientRect();
				const anchorRadius = Number.parseFloat(getComputedStyle(anchorElement!).borderTopLeftRadius) || 0;
				anchorClip = clipInsetsForAnchor(anchorRect, surfaceRect, anchorRadius);
			}
			from = anchorClip;
			to = openClip;
			layoutPlan = buildFreshLayoutPlan(surfaceElement, surfaceRect, "from-anchor");
		}
		surfaceElement.style.pointerEvents = prevPointerEvents;
	} else {
		if (!surfaceElement || typeof surfaceElement.animate !== "function") {
			return finishImmediately();
		}
		if (options.collapsedWidth === undefined && !anchorElement) {
			return finishImmediately();
		}
		if (prev) {
			const { current, progress, hasExactProgress } = readLiveClipInsets(surfaceElement, prev);
			const prevLayout = prev.layout;
			const liveLayoutVal = prevLayout ? readLiveLayoutValue(prevLayout, progress, hasExactProgress) : undefined;
			activeInterruptibleClips.delete(surfaceElement);
			prev.animation.cancel();
			prevLayout?.animation.cancel();
			from = current;
			to = prev.anchorClip;
			anchorClip = prev.anchorClip;
			openClip = prev.openClip;
			duration =
				prev.direction === "from-anchor"
					? Math.max(140, Math.round(motion.durationMs * (0.35 + 0.65 * progress)))
					: motion.durationMs;
			if (prevLayout && liveLayoutVal !== undefined) {
				layoutPlan = {
					mode: prevLayout.mode,
					element: prevLayout.element,
					from: liveLayoutVal,
					to: prevLayout.closedValue,
					openValue: prevLayout.openValue,
					closedValue: prevLayout.closedValue,
					prevWidth: prevLayout.prevWidth,
					prevFlexShrink: prevLayout.prevFlexShrink,
					prevMarginLeft: prevLayout.prevMarginLeft,
				};
			}
		} else {
			const surfaceRect = surfaceElement.getBoundingClientRect();
			if (surfaceRect.width === 0 || surfaceRect.height === 0) {
				flushSync(update);
				options.onFinished?.();
				return { finished: Promise.resolve() };
			}
			const surfaceRadius = Number.parseFloat(getComputedStyle(surfaceElement).borderTopLeftRadius) || 0;
			openClip = { top: 0, right: 0, bottom: 0, left: 0, radius: surfaceRadius };
			if (options.collapsedWidth !== undefined) {
				anchorClip = clipInsetsForCollapsedStrip(
					surfaceRect,
					options.collapsedWidth,
					options.collapsedEdge ?? "left",
					surfaceRadius,
				);
			} else {
				const anchorRect = anchorElement!.getBoundingClientRect();
				const anchorRadius = Number.parseFloat(getComputedStyle(anchorElement!).borderTopLeftRadius) || 0;
				anchorClip = clipInsetsForAnchor(anchorRect, surfaceRect, anchorRadius);
			}
			from = openClip;
			to = anchorClip;
			layoutPlan = buildFreshLayoutPlan(surfaceElement, surfaceRect, "to-anchor");
		}
		surfaceElement.style.pointerEvents = "none";
	}

	surfaceElement.style.willChange = "clip-path";
	const animation = surfaceElement.animate(
		[{ clipPath: formatClipInsets(from) }, { clipPath: formatClipInsets(to) }],
		{ duration, easing: motion.easing, fill: "both" },
	);

	let activeLayout: ActiveLayoutSync | undefined;
	if (layoutPlan) {
		if (layoutPlan.mode === "width") {
			layoutPlan.element.style.flexShrink = "0";
		}
		const layoutAnimation = layoutPlan.element.animate(
			layoutPlan.mode === "width"
				? [{ width: `${layoutPlan.from.toFixed(2)}px` }, { width: `${layoutPlan.to.toFixed(2)}px` }]
				: [{ marginLeft: `${layoutPlan.from.toFixed(2)}px` }, { marginLeft: `${layoutPlan.to.toFixed(2)}px` }],
			{ duration, easing: motion.easing, fill: "both" },
		);
		activeLayout = {
			...layoutPlan,
			animation: layoutAnimation,
		};
	}

	const id = ++interruptibleClipSequence;
	const active: ActiveInterruptibleClip = {
		id,
		direction: options.direction,
		animation,
		from,
		to,
		anchorClip,
		openClip,
		prevWillChange,
		prevPointerEvents,
		layout: activeLayout,
	};
	activeInterruptibleClips.set(surfaceElement, active);

	const animatedEl = surfaceElement;
	const finished = animation.finished
		.then(() => {
			if (activeInterruptibleClips.get(animatedEl)?.id !== id) return;
			activeInterruptibleClips.delete(animatedEl);
			if (options.direction === "to-anchor") {
				flushSync(update);
			}
			animation.cancel();
			cleanupLayoutSync(activeLayout);
			animatedEl.style.willChange = prevWillChange;
			animatedEl.style.pointerEvents = prevPointerEvents;
			animatedEl.style.clipPath = "";
			options.onFinished?.();
		})
		.catch(() => {
			// Cancelled by a mid-flight interruption; the replacement animation owns cleanup.
		});

	return { finished };
}

export interface SharedElementFlightOptions {
	/** Key grouping flights that can interrupt and reverse each other. */
	key?: string;
	/** Explicit starting rect measured before a state flush changed layout. */
	fromRect?: SurfaceClipRect & { width: number; height: number };
	/** Explicit ending rect (e.g. predicted resting box after a live flex resize). */
	toRect?: SurfaceClipRect & { width: number; height: number };
	/** Element cloned as the flying ghost; defaults to `from`. */
	source?: Element | null;
	/** Called once the flight finishes or is cancelled. */
	onFinished?: () => void;
}

interface HiddenFlightTarget {
	element: HTMLElement;
	prevOpacity: string;
	prevAnimation: string;
}

interface ActiveSharedElementFlight {
	id: number;
	ghost: HTMLElement;
	animation: Animation;
	hidden: HiddenFlightTarget[];
}

const activeSharedElementFlights = new Map<string, ActiveSharedElementFlight>();
let sharedElementFlightSequence = 0;

function restoreHiddenFlightTargets(targets: readonly HiddenFlightTarget[]): void {
	for (const target of targets) {
		target.element.style.opacity = target.prevOpacity;
		target.element.style.animation = target.prevAnimation;
	}
}

function stripGhostAttributes(el: HTMLElement): void {
	el.removeAttribute("id");
	el.style.viewTransitionName = "none";
	el.style.animation = "none";
	if (el.childElementCount === 0) return;
	for (const child of el.querySelectorAll<HTMLElement>("*")) {
		if (child.hasAttribute("id")) child.removeAttribute("id");
		child.style.viewTransitionName = "none";
		if (child.classList.contains("gui-bot-settings-face--pop")) {
			child.style.animation = "none";
		}
	}
}

/**
 * Fly a fixed-position WAAPI clone between two elements without starting a
 * `document.startViewTransition`. Used where the surrounding layout MUST resize
 * live every frame (e.g. opening/closing the right panel from the avatar
 * island alongside `animateSurfaceClip`'s synchronized `margin-left` animation),
 * since a View Transition freezes `::view-transition-new(root)` at the final width.
 */
export function flySharedElementGhost(
	from: Element | null,
	to: Element | null,
	options?: SharedElementFlightOptions,
): { finished: Promise<void> } | undefined {
	const key = options?.key ?? "default";
	const prev = activeSharedElementFlights.get(key);
	let interruptedRect: (SurfaceClipRect & { width: number; height: number }) | undefined;
	if (prev) {
		const live = prev.ghost.getBoundingClientRect();
		if (live.width > 0 && live.height > 0) interruptedRect = live;
		activeSharedElementFlights.delete(key);
		prev.animation.cancel();
		prev.ghost.remove();
		restoreHiddenFlightTargets(prev.hidden);
	}

	const fromEl = from as HTMLElement | null;
	const toEl = to as HTMLElement | null;
	const sourceEl = (options?.source as HTMLElement | null | undefined) ?? fromEl;
	if (motionDisabled() || !sourceEl || !toEl || typeof document === "undefined") {
		options?.onFinished?.();
		return undefined;
	}

	// Batch all style/layout reads before mutating or appending the ghost DOM
	// so Chromium never flushes a synchronous recalc right after hiding endpoints.
	const fromRect = interruptedRect ?? options?.fromRect ?? fromEl?.getBoundingClientRect();
	const toRect = options?.toRect ?? toEl.getBoundingClientRect();
	if (!fromRect || fromRect.width === 0 || fromRect.height === 0 || toRect.width === 0 || toRect.height === 0) {
		options?.onFinished?.();
		return undefined;
	}
	const sourceBorderRadius = getComputedStyle(sourceEl).borderRadius;
	const motion = oneTakeMotion();

	const ghost = sourceEl.cloneNode(true) as HTMLElement;
	if (typeof ghost.animate !== "function") {
		options?.onFinished?.();
		return undefined;
	}

	stripGhostAttributes(ghost);
	ghost.setAttribute("aria-hidden", "true");
	ghost.style.position = "fixed";
	ghost.style.left = `${fromRect.left.toFixed(2)}px`;
	ghost.style.top = `${fromRect.top.toFixed(2)}px`;
	ghost.style.width = `${fromRect.width.toFixed(2)}px`;
	ghost.style.height = `${fromRect.height.toFixed(2)}px`;
	ghost.style.margin = "0";
	ghost.style.pointerEvents = "none";
	ghost.style.transformOrigin = "top left";
	ghost.style.zIndex = "900";
	ghost.style.willChange = "transform";
	if (sourceBorderRadius) ghost.style.borderRadius = sourceBorderRadius;
	document.body.appendChild(ghost);

	const hidden: HiddenFlightTarget[] = [];
	const endpoints = toEl !== fromEl ? [fromEl, toEl] : [fromEl];
	for (const el of endpoints) {
		if (!el) continue;
		hidden.push({
			element: el,
			prevOpacity: el.style.opacity,
			prevAnimation: el.style.animation,
		});
		el.style.opacity = "0";
		el.style.animation = "none";
	}

	const dx = toRect.left - fromRect.left;
	const dy = toRect.top - fromRect.top;
	const sx = toRect.width / fromRect.width;
	const sy = toRect.height / fromRect.height;
	const animation = ghost.animate(
		[
			{ transform: "translate3d(0px, 0px, 0px) scale(1, 1)" },
			{
				transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0px) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`,
			},
		],
		{ duration: motion.durationMs, easing: motion.easing, fill: "both" },
	);

	const id = ++sharedElementFlightSequence;
	activeSharedElementFlights.set(key, { id, ghost, animation, hidden });
	const finished = animation.finished
		.then(() => {
			if (activeSharedElementFlights.get(key)?.id !== id) return;
			activeSharedElementFlights.delete(key);
			animation.cancel();
			ghost.remove();
			restoreHiddenFlightTargets(hidden);
			options?.onFinished?.();
		})
		.catch(() => {
			// Cancelled by a mid-flight interruption; the replacement flight owns cleanup.
		});

	return { finished };
}
