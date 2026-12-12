import { flushSync } from "react-dom";
import { motionDisabled } from "./motion-tokens";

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
	const left = Math.max(0, surface.left - anchor.left);
	return `inset(${top}px ${right}px ${bottom}px ${left}px round ${radius}px)`;
}

/**
 * Marker + transition bootstrap shared by every one-take entry point: the
 * class tells the dialog CSS to skip its own entrance while the browser owns
 * the geometry, and it leaves with the transition.
 */
const transitionClassUsers = new Map<string, number>();

function retainTransitionClasses(classes: readonly string[]): void {
	for (const name of classes) {
		transitionClassUsers.set(name, (transitionClassUsers.get(name) ?? 0) + 1);
		document.documentElement.classList.add(name);
	}
}

function releaseTransitionClasses(classes: readonly string[]): void {
	for (const name of classes) {
		const users = (transitionClassUsers.get(name) ?? 1) - 1;
		if (users === 0) {
			transitionClassUsers.delete(name);
			document.documentElement.classList.remove(name);
		} else {
			transitionClassUsers.set(name, users);
		}
	}
}

function beginTransition(
	doc: ViewTransitionDocument,
	update: () => void,
	classes: readonly string[],
	onFinished?: () => void,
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
		flushSync(update);
		onFinished?.();
		return { finished: Promise.resolve() };
	}
	void transition.finished.finally(() => {
		releaseTransitionClasses(classesToRetain);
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
	if (options?.extraClass) classes.push(options.extraClass);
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
	// A dialog that is still exiting from the last open holds the same name via
	// CSS; two elements with one name make the browser ignore both, which is the
	// "sometimes it just fades" case. The origin is what should carry it now.
	for (const dialog of document.querySelectorAll<HTMLElement>(".gui-dialog")) {
		if (dialog === origin) continue;
		if (getComputedStyle(dialog).viewTransitionName === name) dialog.style.viewTransitionName = "none";
	}
	const previous = origin.style.viewTransitionName;
	origin.style.viewTransitionName = name;
	const transition = beginTransition(
		doc,
		() => {
			// The new state must hold exactly one element with this name: the
			// destination is what carries it now.
			origin.style.viewTransitionName = previous;
			update();
		},
		transitionClasses(options, true),
		options?.onFinished,
	);
	void transition.finished.finally(() => {
		origin.style.viewTransitionName = previous;
	});
	return transition;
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
	const transition = beginTransition(
		doc,
		() => {
			if (leaving) leaving.style.viewTransitionName = "none";
			destination.style.viewTransitionName = name;
			update();
		},
		transitionClasses(options, true),
		options?.onFinished,
	);
	void transition.finished.finally(() => {
		destination.style.viewTransitionName = previous;
		if (leaving) leaving.style.viewTransitionName = "";
	});
	return transition;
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
function publishSurfaceBox(root: HTMLElement, surface: HTMLElement): void {
	const rect = surface.getBoundingClientRect();
	root.style.setProperty("--gui-vt-surface-top", `${Math.round(rect.top)}px`);
	root.style.setProperty("--gui-vt-surface-left", `${Math.round(rect.left)}px`);
	root.style.setProperty("--gui-vt-surface-w", `${Math.round(rect.width)}px`);
	root.style.setProperty("--gui-vt-surface-h", `${Math.round(rect.height)}px`);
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
		if (value) root.style.setProperty(name, value);
		else root.style.removeProperty(name);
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
	const publishClip = (): void => {
		const rect = surfaceElement.getBoundingClientRect();
		if (rect.width === 0 || rect.height === 0) return;
		root.style.setProperty("--gui-vt-anchor-clip", clipPathForAnchor(anchorRect, rect, radius));
	};
	if (options.direction === "to-anchor") {
		publishClip();
		publishSurfaceBox(root, surfaceElement);
	}
	surfaceElement.style.viewTransitionName = name;
	const directionClass = `gui-vt-clip-${options.direction}`;
	const transition = beginTransition(
		doc,
		() => {
			update();
			if (options.direction === "from-anchor") {
				publishClip();
				publishSurfaceBox(root, surfaceElement);
			}
		},
		[...transitionClasses(options, true), directionClass],
		options?.onFinished,
	);
	void transition.finished.finally(() => {
		if (activeClipMorphs.get(surfaceElement) !== active) return;
		surfaceElement.style.viewTransitionName = active.viewTransitionName;
		if (active.anchorClip) root.style.setProperty("--gui-vt-anchor-clip", active.anchorClip);
		else root.style.removeProperty("--gui-vt-anchor-clip");
		restoreSurfaceBox(root, active.surfaceBox);
		activeClipMorphs.delete(surfaceElement);
	});
	return transition;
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
