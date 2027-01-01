import { motionDisabled, oneTakeMotion } from "@musepi/client-core/src/lib/view-transition";
import { flushSync } from "react-dom";

/**
 * Right-panel maximize/restore — the panel's only controller.
 *
 * ContextPanel renders the chrome but never toggles: its buttons carry
 * `data-panel-maximize`, and this document-level controller owns the click,
 * the store, the class, the measured geometry and the FLIP morph. Compiled
 * surfaces that still render the sprite `#oc-fullscreen` glyph go through the
 * same path instead of growing a second toggle.
 *
 * Geometry: the maximized box is the visible scene CARD inside
 * `.gui-chat-surface` — the session column (`.gui-chat-column`) with a session
 * open, the welcome card (`.gui-welcome-card`) on the welcome scene. The
 * surface also contains this panel and the rail, and the collapsed panel's
 * session-info dock rides beside the session, so the card is selected by
 * content — never by being "the first column in the surface".
 */

const MAXIMIZED_CLASS = "gui-pane-right--maximized";
const MORPHING_CLASS = "gui-pane-right--morphing";
const COLLAPSING_MAX_CLASS = "gui-pane-right--collapsing-max";
const HEAD_SLOT_MORPHING_CLASS = "gui-right-panel-head-slot--morphing";
const HEAD_STRIP_TRANSITION = "transform 240ms cubic-bezier(0.22, 1, 0.36, 1)";
const MAXIMIZE_GLYPH = 'use[href="#oc-fullscreen"], use[href="#oc-fullscreen-exit"]';
const GEOMETRY = ["left", "top", "width", "height"] as const;
const MAXIMIZE_VARS = ["--pane-max-left", "--pane-max-top", "--pane-max-width", "--pane-max-height"] as const;
const SPRING =
	"left 240ms cubic-bezier(0.22, 1, 0.36, 1), top 240ms cubic-bezier(0.22, 1, 0.36, 1), width 240ms cubic-bezier(0.22, 1, 0.36, 1), height 240ms cubic-bezier(0.22, 1, 0.36, 1)";

interface BoxRect {
	left: number;
	top: number;
	width: number;
	height: number;
	right: number;
	bottom: number;
}

function splitPanesBox(target: HTMLElement): BoxRect {
	const rect = target.getBoundingClientRect();
	return {
		left: rect.left,
		top: rect.top,
		width: rect.width,
		height: rect.height,
		right: rect.right,
		bottom: rect.bottom,
	};
}

function findWorkbenchTopbar(panel: HTMLElement, frame: HTMLElement | null): HTMLElement | null {
	return (
		frame?.querySelector<HTMLElement>(":scope > .gui-workbench-topbar") ??
		panel.closest<HTMLElement>(".gui-chat-col")?.querySelector<HTMLElement>(":scope > .gui-workbench-topbar") ??
		null
	);
}

function findRightHeadSlot(panel: HTMLElement, frame: HTMLElement | null): HTMLElement | null {
	const direct =
		frame?.querySelector<HTMLElement>("#gui-right-panel-head-slot") ??
		findWorkbenchTopbar(panel, frame)?.querySelector<HTMLElement>("#gui-right-panel-head-slot") ??
		null;
	if (direct) return direct;
	if (panel.closest(".gui-split-pane")) return null;
	return panel.ownerDocument?.getElementById("gui-right-panel-head-slot") ?? null;
}

function overlayBoxFor(panel: HTMLElement, target: HTMLElement): BoxRect {
	const base = target.classList.contains("gui-workbench-panes")
		? splitPanesBox(target)
		: target.getBoundingClientRect();
	const frame = panel.closest<HTMLElement>(".gui-workbench-frame");
	const topbar = findWorkbenchTopbar(panel, frame);
	const topbarRect = topbar?.getBoundingClientRect();
	const headSlot = findRightHeadSlot(panel, frame);
	const keepsPortaledHead = Boolean(headSlot && headSlot.querySelector(".gui-pane-head"));
	// Single-column lifted mode keeps <PanelHead> (+ / Split / Restore) inside
	// #gui-right-panel-head-slot at its exact topbar coordinates, expanded left
	// over the breadcrumb, so the maximized body starts flush below the topbar.
	// Split mode has no portaled slot, so the panel covers the split headers.
	const top =
		keepsPortaledHead && topbarRect && topbarRect.height > 0
			? Math.max(base.top, topbarRect.bottom)
			: topbarRect && topbarRect.height > 0
				? Math.min(base.top, topbarRect.top)
				: base.top;
	const spacer = activeSpacers.get(panel);
	const rail = frame?.querySelector<HTMLElement>(".gui-right-rail");
	const railRect = rail?.getBoundingClientRect();
	const spacerRect = spacer?.isConnected ? spacer.getBoundingClientRect() : null;
	const right =
		spacerRect && spacerRect.width > 0
			? Math.max(base.right, spacerRect.right)
			: railRect && railRect.width > 0 && railRect.left > base.left
				? railRect.left
				: base.right;
	const bottom = base.bottom;
	return {
		left: base.left,
		top,
		right,
		bottom,
		width: Math.max(0, right - base.left),
		height: Math.max(0, bottom - top),
	};
}

function dockedBodyRect(panel: HTMLElement, base: DOMRect): BoxRect {
	const lifted = panel.closest('.gui-workbench-frame[data-right-dock-lifted="true"]') !== null;
	if (lifted) {
		const body = panel.querySelector<HTMLElement>(".gui-pane-body-wrap, .gui-pane-col-body");
		const bodyRect = body?.getBoundingClientRect();
		if (bodyRect && bodyRect.height > 0) {
			return {
				left: base.left,
				top: bodyRect.top,
				width: base.width,
				height: Math.max(0, base.bottom - bodyRect.top),
				right: base.right,
				bottom: base.bottom,
			};
		}
	}
	return {
		left: base.left,
		top: base.top,
		width: base.width,
		height: base.height,
		right: base.right,
		bottom: base.bottom,
	};
}

function createRestoreSpacer(panel: HTMLElement, widthPx: string): HTMLDivElement | null {
	const parent = panel.parentElement;
	if (!parent) return null;
	const spacer = document.createElement("div");
	spacer.className = "gui-pane-max-spacer";
	spacer.setAttribute("data-pane-max-spacer", "true");
	spacer.style.flex = `0 0 ${widthPx}`;
	spacer.style.width = widthPx;
	spacer.style.minWidth = "0";
	spacer.style.pointerEvents = "none";
	spacer.setAttribute("aria-hidden", "true");
	parent.insertBefore(spacer, panel);
	return spacer;
}

let maximized = false;
const listeners = new Set<() => void>();

export function getPanelMaximized(): boolean {
	return maximized;
}

export function subscribePanelMaximize(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function setPanelMaximized(next: boolean): void {
	if (typeof document !== "undefined") {
		if (next) document.documentElement.dataset.rightPanelMaximized = "true";
		else delete document.documentElement.dataset.rightPanelMaximized;
	}
	if (next === maximized) return;
	maximized = next;
	for (const listener of listeners) listener();
}

/** Every card that carries the conversation next to the right panel: the
 *  session column with a session open, the welcome card on the welcome scene,
 *  and the float-card wrapper around either. */
export const SCENE_CARD_SELECTOR = ".gui-chat-column, .gui-welcome-card, .gui-float-card";

/** Docked session-info column wrapper sitting between the chat column and the
 *  right panel when open (or mid-close transition). */
export const SESSION_INFO_SEAT_SELECTOR = ".gui-session-info-seat";
const SESSION_INFO_DOCK_SELECTOR = ".gui-session-info--dock";

/** Cards inside `scenes`, most specific first — the column holding the
 *  transcript, then any column, then the welcome card, then an outer wrapper.
 *  A generic `.gui-float-card` query is what once let a leaving scene's wrapper
 *  win over the incoming column. */
function sceneCards(panel: HTMLElement | null): HTMLElement[] {
	// The panel is a flex sibling of the scene stack, so the stack is not an
	// ancestor of it; the shared surface owns both. The panel's own subtrees are
	// excluded because its dock and panes reuse the float-card class.
	const surface = panel?.closest<HTMLElement>(".gui-chat-surface") ?? null;
	if (!surface) return [];
	const cards = [...surface.querySelectorAll<HTMLElement>(SCENE_CARD_SELECTOR)].filter(card => !panel?.contains(card));
	const kind = (card: HTMLElement): number => {
		if (card.classList.contains("gui-chat-column")) {
			return card.querySelector(".gui-transcript-wrap") ? 0 : 1;
		}
		return card.classList.contains("gui-welcome-card") ? 2 : 3;
	};
	return cards.sort((a, b) => kind(a) - kind(b));
}

/** The scene card a panel maximizes over: the session column with a session
 *  open, the welcome card on the welcome scene (that scene has no
 *  `.gui-chat-column`, and returning null there left the panel painted with
 *  the previous session's measured box). */
export function panelMaximizeColumn(panel: HTMLElement | null): HTMLElement | null {
	if (!panel) return null;
	// A leaving card has no box of its own (the scene fades, it stays laid out),
	// so the scene class — not the rect — decides that it lost.
	const card =
		sceneCards(panel).find(candidate => {
			if (panel.contains(candidate) || candidate.closest(".gui-scene--leaving") !== null) return false;
			const rect = candidate.getBoundingClientRect();
			return rect.width > 0 && rect.height > 0;
		}) ?? null;
	if (card) return card;
	// Split mode mounts WorkbenchRightDock outside `.gui-chat-surface`; anchor
	// maximize directly to the sibling split-pane viewport instead of falling
	// back to stale CSS overlay defaults.
	const frame = panel.closest<HTMLElement>(".gui-workbench-frame");
	const panes = frame?.querySelector<HTMLElement>(".gui-workbench-panes") ?? null;
	if (panes && !panel.contains(panes)) {
		const rect = panes.getBoundingClientRect();
		if (rect.width > 0 && rect.height > 0) return panes;
	}
	return null;
}

/** Where the right panel's left-edge grip sits on the viewport x-axis: the
 *  middle of the gap between the scene card (or the docked session-info card
 *  beside it) and the panel. `null` means there is no seam — a card parked
 *  off-screen has no edge to grab, so the band must hide rather than stay at
 *  its previous position. The panel overlaying the card (maximized) is NOT an
 *  absent seam. */
export function panelSeamX(
	cardRect: Pick<DOMRect, "right"> | null,
	panelRect: Pick<DOMRect, "left">,
	viewportWidth: number,
): number | null {
	if (!cardRect || cardRect.right <= 0 || cardRect.right >= viewportWidth) return null;
	return (cardRect.right + panelRect.left) / 2;
}

/** Pick the visible left-hand edge adjacent to the right panel: when the
 *  docked session-info seat is open or shrinking closed (`width > 0`), its
 *  inner card edge owns the gap beside the panel; otherwise fall back to the
 *  chat/welcome scene card. Clipping to `seatRect.right` keeps the seam from
 *  jumping past the seat's clip edge while collapsing. */
export function seamAnchorRight(
	cardRect: Pick<DOMRect, "right"> | null,
	seatRect: Pick<DOMRect, "right" | "width" | "height"> | null,
	dockCardRect: Pick<DOMRect, "right"> | null,
): Pick<DOMRect, "right"> | null {
	if (seatRect && seatRect.width > 0 && seatRect.height > 0) {
		return { right: dockCardRect ? Math.min(dockCardRect.right, seatRect.right) : seatRect.right };
	}
	return cardRect;
}

/** Measure the right edge that faces the right panel's left resize seam. */
export function panelSeamAnchorRect(panel: HTMLElement | null): Pick<DOMRect, "right"> | null {
	if (!panel) return null;
	const surface = panel.closest<HTMLElement>(".gui-chat-surface") ?? null;
	const cardRect = panelMaximizeColumn(panel)?.getBoundingClientRect() ?? null;
	if (!surface) return cardRect;
	const seat =
		[...surface.querySelectorAll<HTMLElement>(SESSION_INFO_SEAT_SELECTOR)].find(el => {
			if (panel.contains(el) || el.closest(".gui-scene--leaving") !== null) return false;
			const rect = el.getBoundingClientRect();
			return rect.width > 0 && rect.height > 0;
		}) ?? null;
	if (!seat) return cardRect;
	const dockCard = seat.querySelector<HTMLElement>(SESSION_INFO_DOCK_SELECTOR);
	return seamAnchorRight(cardRect, seat.getBoundingClientRect(), dockCard?.getBoundingClientRect() ?? null);
}

const activeSpacers = new WeakMap<HTMLElement, HTMLDivElement>();
const activeSpacerAnims = new WeakMap<HTMLElement, Animation>();
const lastMaxBoxes = new WeakMap<HTMLElement, BoxRect>();
const activeCollapses = new WeakMap<HTMLElement, { cancel(): void }>();
const activeHeadMorphs = new WeakMap<HTMLElement, { cancel(): void }>();

/** Normalized timeline offset where the retreating maximized panel edge passes
 *  the docked seam and the placeholder spacer starts shrinking to zero. */
export function computeCollapseSpacerDelayFrac(maxWidth: number, dockedWidth: number): number {
	if (!(maxWidth > 0) || !(dockedWidth > 0) || dockedWidth >= maxWidth) return 0.25;
	return Math.min(0.65, Math.max(0.25, (maxWidth - dockedWidth) / maxWidth));
}

function cancelSpacerAnimation(panel: HTMLElement): void {
	const anim = activeSpacerAnims.get(panel);
	if (!anim) return;
	activeSpacerAnims.delete(panel);
	anim.cancel();
}

function clearHeadSlotMorph(panel: HTMLElement): void {
	activeHeadMorphs.get(panel)?.cancel();
	const frame = panel.closest<HTMLElement>(".gui-workbench-frame");
	const headSlot = findRightHeadSlot(panel, frame);
	if (!headSlot) return;
	headSlot.classList.remove(HEAD_SLOT_MORPHING_CLASS);
	headSlot.style.removeProperty("--head-morph-left");
	for (const strip of headSlot.querySelectorAll<HTMLElement>(".gui-pane-head-strip > .gui-surface-tabs")) {
		strip.style.removeProperty("transition");
		strip.style.removeProperty("transform");
	}
}

function setGlobalPanelMaxVars(rect: BoxRect | null): void {
	if (typeof document === "undefined") return;
	const root = document.documentElement.style;
	if (!rect) {
		if (root.getPropertyValue("--gui-panel-max-left")) root.removeProperty("--gui-panel-max-left");
		if (root.getPropertyValue("--gui-panel-max-width")) root.removeProperty("--gui-panel-max-width");
		return;
	}
	const nextLeft = `${rect.left}px`;
	const nextWidth = `${rect.width}px`;
	if (root.getPropertyValue("--gui-panel-max-left") !== nextLeft) root.setProperty("--gui-panel-max-left", nextLeft);
	if (root.getPropertyValue("--gui-panel-max-width") !== nextWidth)
		root.setProperty("--gui-panel-max-width", nextWidth);
}

function ensurePersistentSpacer(panel: HTMLElement, widthPx: string): HTMLDivElement | null {
	const existing = activeSpacers.get(panel);
	if (existing?.isConnected) {
		existing.style.flex = `0 0 ${widthPx}`;
		existing.style.width = widthPx;
		return existing;
	}
	const spacer = createRestoreSpacer(panel, widthPx);
	if (spacer) activeSpacers.set(panel, spacer);
	return spacer;
}

function removePersistentSpacer(panel: HTMLElement): void {
	cancelSpacerAnimation(panel);
	const existing = activeSpacers.get(panel);
	if (existing) {
		existing.remove();
		activeSpacers.delete(panel);
	}
}

/** Write the overlay box onto --pane-max-*; the panel's CSS paints it. */
export function measurePanelMaximizedGeometry(panel: HTMLElement): void {
	const target = panelMaximizeColumn(panel);
	if (!target) {
		clearPanelMaximizedGeometry(panel);
		return;
	}
	const rect = overlayBoxFor(panel, target);
	lastMaxBoxes.set(panel, rect);
	setGlobalPanelMaxVars(rect);
	panel.style.setProperty("--pane-max-left", `${rect.left}px`);
	panel.style.setProperty("--pane-max-top", `${rect.top}px`);
	panel.style.setProperty("--pane-max-width", `${rect.width}px`);
	panel.style.setProperty("--pane-max-height", `${rect.height}px`);
}

export function clearPanelMaximizedGeometry(panel: HTMLElement): void {
	for (const property of MAXIMIZE_VARS) panel.style.removeProperty(property);
	if (!panel.classList.contains(COLLAPSING_MAX_CLASS)) setGlobalPanelMaxVars(null);
}

function clearGeometry(panel: HTMLElement): void {
	for (const property of GEOMETRY) panel.style.removeProperty(property);
	panel.style.removeProperty("transition");
}

interface MaximizeMorph {
	/** Docked inline width, restored verbatim so restore never lands on the CSS fallback. */
	dockedWidth: string;
	/** Stop the morph in place; the caller re-pins the frozen box. */
	cancel(): void;
}

const morphs = new WeakMap<HTMLElement, MaximizeMorph>();
/** Docked width per panel, kept for the whole maximized session. */
const dockedWidths = new WeakMap<HTMLElement, string>();

/**
 * Commit `next` on one panel and morph to it.
 *
 * A click that lands mid-morph reverses from the box the user currently sees
 * (`getBoundingClientRect` of the animated element) instead of being dropped;
 * the previous morph is cancelled first so its transitionend/timeout cannot
 * clear the new one's geometry.
 */
export function updatePanelMaximized(panel: HTMLElement, next: boolean): void {
	const isSplitPanel = panel.closest('.gui-workbench-frame[data-split-active="true"]') !== null;
	const frame = panel.closest<HTMLElement>(".gui-workbench-frame");
	const headSlot = isSplitPanel ? null : findRightHeadSlot(panel, frame);
	const headStrips = headSlot
		? [...headSlot.querySelectorAll<HTMLElement>(".gui-pane-head-strip > .gui-surface-tabs")]
		: [];
	const headStrip = headStrips.length === 1 ? headStrips[0]! : null;
	const firstStripLeft = headStrip ? headStrip.getBoundingClientRect().left : null;
	const firstHeadSlotLeft = headSlot ? headSlot.getBoundingClientRect().left : null;
	// Freeze whatever is on screen now: single-column starts at the docked
	// card box below the topbar; split mode keeps the outer shell at top:0
	// so its transparent header stays in place (same vertical geometry at both
	// ends, zero vertical jump or flash).
	panel.style.transition = "none";
	const inFlight = morphs.get(panel);
	activeCollapses.get(panel)?.cancel();
	activeHeadMorphs.get(panel)?.cancel();
	cancelSpacerAnimation(panel);
	const rawFirst = panel.getBoundingClientRect();
	const wasMaximized = panel.classList.contains(MAXIMIZED_CLASS);
	const first: BoxRect = wasMaximized || inFlight || isSplitPanel ? rawFirst : dockedBodyRect(panel, rawFirst);
	// React clears the inline docked width while maximized, so the value has to
	// outlive the maximize morph or restore falls back to the CSS minimum.
	const dockedBefore = panel.style.width;
	const recordedWidth = inFlight?.dockedWidth || dockedWidths.get(panel) || "";
	inFlight?.cancel();

	// The store drives every React-owned bit of chrome (labels, pressed state,
	// icon, and the inline docked width). Committing it here — before the FLIP
	// pins geometry — keeps a deferred render from rewriting width mid-morph.
	flushSync(() => setPanelMaximized(next));
	panel.classList.toggle(MAXIMIZED_CLASS, next);

	// React owns the docked width, so pick up what it just committed (a resize
	// while maximized may have clamped it); the recorded width is only the
	// fallback for renderers that never set one inline.
	const dockedWidth = next ? recordedWidth || dockedBefore || `${first.width}px` : panel.style.width || recordedWidth;
	if (next) dockedWidths.set(panel, dockedWidth);
	const restoreDockedWidth = (): void => {
		if (dockedWidth) panel.style.width = dockedWidth;
	};
	// Keep a flex spacer in the docked slot for the ENTIRE maximized lifecycle
	// so the conversation column / split panes never reflow when overlaying.
	const holdWidth = dockedWidth || `${Math.max(1, rawFirst.width)}px`;
	if (next) {
		ensurePersistentSpacer(panel, holdWidth);
		measurePanelMaximizedGeometry(panel);
	}
	if (motionDisabled()) {
		clearHeadSlotMorph(panel);
		panel.classList.remove(MORPHING_CLASS);
		clearGeometry(panel);
		if (!next) {
			removePersistentSpacer(panel);
			restoreDockedWidth();
		}
		return;
	}

	// FLIP only the tab strip inside `#gui-right-panel-head-slot` with a
	// compositor transform so `+` / `Split` / `Restore` never move or flash.
	let finishHeadMorph: (() => void) | null = null;
	if (headSlot && headStrip && firstStripLeft !== null) {
		if (next) {
			const lastStripLeft = headStrip.getBoundingClientRect().left;
			const delta = firstStripLeft - lastStripLeft;
			if (Math.abs(delta) > 0.5) {
				headStrip.style.transition = "none";
				headStrip.style.transform = `translateX(${delta}px)`;
				void headStrip.getBoundingClientRect();
				headStrip.style.transition = HEAD_STRIP_TRANSITION;
				headStrip.style.transform = "translateX(0px)";
			}
		} else {
			const dockedStripLeft = headStrip.getBoundingClientRect().left;
			if (firstHeadSlotLeft !== null) headSlot.style.setProperty("--head-morph-left", `${firstHeadSlotLeft}px`);
			headSlot.classList.add(HEAD_SLOT_MORPHING_CLASS);
			const morphStripLeft = headStrip.getBoundingClientRect().left;
			const startDelta = firstStripLeft - morphStripLeft;
			const endDelta = dockedStripLeft - morphStripLeft;
			if (Math.abs(endDelta - startDelta) > 0.5) {
				headStrip.style.transition = "none";
				headStrip.style.transform = `translateX(${startDelta}px)`;
				void headStrip.getBoundingClientRect();
				headStrip.style.transition = HEAD_STRIP_TRANSITION;
				headStrip.style.transform = `translateX(${endDelta}px)`;
			} else {
				headSlot.classList.remove(HEAD_SLOT_MORPHING_CLASS);
				headSlot.style.removeProperty("--head-morph-left");
			}
		}
		finishHeadMorph = () => {
			headSlot.classList.remove(HEAD_SLOT_MORPHING_CLASS);
			headSlot.style.removeProperty("--head-morph-left");
			headStrip.style.removeProperty("transition");
			headStrip.style.removeProperty("transform");
			if (activeHeadMorphs.get(panel)?.cancel === finishHeadMorph) activeHeadMorphs.delete(panel);
		};
		activeHeadMorphs.set(panel, { cancel: finishHeadMorph });
	} else {
		clearHeadSlotMorph(panel);
	}

	let last: BoxRect;
	if (next) {
		for (const property of GEOMETRY) panel.style.removeProperty(property);
		const rawLast = panel.getBoundingClientRect();
		last = {
			left: rawLast.left,
			top: rawLast.top,
			width: rawLast.width,
			height: rawLast.height,
			right: rawLast.right,
			bottom: rawLast.bottom,
		};
	} else {
		if (holdWidth) dockedWidths.set(panel, holdWidth);
		ensurePersistentSpacer(panel, holdWidth);
		for (const property of ["left", "top", "height"] as const) panel.style.removeProperty(property);
		panel.style.removeProperty("width");
		restoreDockedWidth();
		const targetCard = panelMaximizeColumn(panel);
		const cardTop = targetCard
			? (targetCard.classList.contains("gui-workbench-panes")
					? splitPanesBox(targetCard)
					: targetCard.getBoundingClientRect()
				).top
			: null;
		const dockedRaw = panel.getBoundingClientRect();
		const dockedBox = isSplitPanel ? dockedRaw : dockedBodyRect(panel, dockedRaw);
		last =
			!isSplitPanel && cardTop !== null && cardTop > dockedBox.top
				? {
						left: dockedBox.left,
						top: cardTop,
						width: dockedBox.width,
						height: Math.max(0, dockedBox.bottom - cardTop),
						right: dockedBox.right,
						bottom: dockedBox.bottom,
					}
				: dockedBox;
	}

	const finalWidth = next ? "" : dockedWidth || `${last.width}px`;
	if (finalWidth) dockedWidths.set(panel, finalWidth);

	panel.classList.add(MORPHING_CLASS);
	panel.style.left = `${first.left}px`;
	panel.style.top = `${first.top}px`;
	panel.style.width = `${first.width}px`;
	panel.style.height = `${first.height}px`;
	void panel.getBoundingClientRect();
	panel.style.transition = SPRING;
	panel.style.left = `${last.left}px`;
	panel.style.top = `${last.top}px`;
	panel.style.width = `${last.width}px`;
	panel.style.height = `${last.height}px`;

	let timer = 0;
	let done = false;
	let record: MaximizeMorph;
	const finish = (): void => {
		if (done) return;
		done = true;
		panel.removeEventListener("transitionend", onEnd);
		if (timer) window.clearTimeout(timer);
		finishHeadMorph?.();
		if (!next) removePersistentSpacer(panel);
		panel.classList.remove(MORPHING_CLASS);
		clearGeometry(panel);
		if (!next) panel.style.width = finalWidth;
		if (morphs.get(panel) === record) morphs.delete(panel);
	};
	function onEnd(event: TransitionEvent): void {
		if (event.target !== panel || event.propertyName !== "width") return;
		finish();
	}
	record = { dockedWidth, cancel: finish };
	morphs.set(panel, record);
	panel.addEventListener("transitionend", onEnd);
	// Safety net: transitionend never fires when the tab is hidden or the width
	// lands on its target instantly.
	timer = window.setTimeout(finish, 300);
}

/**
 * Drop maximize without a morph. The width drag owns the panel's geometry once
 * it starts, so an in-flight morph must not keep writing width underneath it.
 */
export function exitPanelMaximized(
	panel: HTMLElement | null,
	options?: { sync?: boolean; restoreWidth?: boolean },
): void {
	const sync = options?.sync !== false;
	const restoreWidth = options?.restoreWidth !== false;
	if (!panel) {
		setPanelMaximized(false);
		return;
	}
	const inFlight = morphs.get(panel);
	activeCollapses.get(panel)?.cancel();
	clearHeadSlotMorph(panel);
	inFlight?.cancel();
	lastMaxBoxes.delete(panel);
	removePersistentSpacer(panel);
	if (sync) flushSync(() => setPanelMaximized(false));
	else setPanelMaximized(false);
	panel.classList.remove(MAXIMIZED_CLASS);
	panel.classList.remove(MORPHING_CLASS);
	panel.classList.remove(COLLAPSING_MAX_CLASS);
	clearPanelMaximizedGeometry(panel);
	const dockedWidth = inFlight?.dockedWidth || dockedWidths.get(panel) || panel.style.width;
	clearGeometry(panel);
	if (restoreWidth && dockedWidth) panel.style.width = dockedWidth;
}

/** Cancel an in-flight slide-right exit animation so a panel reopened
 *  outside `morphRightCollapsed` never loses maximize or styles mid-use. */
export function cancelPendingMaximizeCollapse(panel: HTMLElement | null): void {
	if (!panel) return;
	const pending = activeCollapses.get(panel);
	if (!pending) return;
	pending.cancel();
	if (!panel.classList.contains(MAXIMIZED_CLASS)) {
		const dockedWidth = dockedWidths.get(panel);
		if (dockedWidth) panel.style.width = dockedWidth;
	}
}

/** Pin a maximized panel at its last measured overlay rect during an external
 *  WAAPI clip-to-anchor collapse (prevents flex flow/CSS var teardown from
 *  jumping the panel to the top-left corner mid-clip). */
export function pinMaximizedForClip(panel: HTMLElement | null): void {
	if (!panel) return;
	activeCollapses.get(panel)?.cancel();
	clearHeadSlotMorph(panel);
	cancelSpacerAnimation(panel);
	morphs.get(panel)?.cancel();
	const cached = lastMaxBoxes.get(panel);
	const live = panel.getBoundingClientRect();
	const box = live.width > 0 && live.height > 0 ? live : (cached ?? live);
	panel.dataset.clipCollapsingMax = "true";
	panel.classList.add(COLLAPSING_MAX_CLASS);
	panel.style.transition = "none";
	panel.style.left = `${box.left}px`;
	panel.style.top = `${box.top}px`;
	panel.style.width = `${box.width}px`;
	panel.style.height = `${box.height}px`;
	panel.style.transform = "";
	panel.style.opacity = "1";
	setGlobalPanelMaxVars(null);
	setPanelMaximized(false);
	// Phase 2 choreography: keep the docked spacer frozen while the retreating
	// edge sweeps over the chat card, then shrink it smoothly to 0px in lockstep
	// with the remainder of the one-take clip so the chat column never snaps.
	const spacer = activeSpacers.get(panel);
	if (!motionDisabled() && spacer?.isConnected && typeof spacer.animate === "function") {
		const rawDocked = Number.parseFloat(spacer.style.width || dockedWidths.get(panel) || "");
		const dockedW = rawDocked > 0 ? rawDocked : spacer.getBoundingClientRect().width;
		if (dockedW > 0) {
			const delayFrac = computeCollapseSpacerDelayFrac(box.width, dockedW);
			const widthPx = `${dockedW}px`;
			const { durationMs, easing } = oneTakeMotion();
			const anim = spacer.animate(
				[
					{ width: widthPx, flexBasis: widthPx, offset: 0 },
					{ width: widthPx, flexBasis: widthPx, offset: delayFrac },
					{ width: "0px", flexBasis: "0px", offset: 1 },
				],
				{ duration: durationMs, easing, fill: "forwards" },
			);
			activeSpacerAnims.set(panel, anim);
		}
	}
}

export function releaseMaximizedClipPin(panel: HTMLElement | null): void {
	if (!panel) return;
	cancelSpacerAnimation(panel);
	delete panel.dataset.clipCollapsingMax;
	panel.classList.remove(COLLAPSING_MAX_CLASS);
	for (const property of GEOMETRY) panel.style.removeProperty(property);
	panel.style.removeProperty("transition");
	panel.style.removeProperty("opacity");
	panel.style.removeProperty("transform");
	exitPanelMaximized(panel, { sync: false, restoreWidth: false });
}

/** Collapse a maximized panel directly with a smooth slide-right exit animation
 *  pinned to its last maximized rect (React removes .gui-pane-right--maximized
 *  and --pane-max-* on the same render that flips open=false, which otherwise
 *  let the closing panel jump toward the top-left corner). */
export function collapseMaximizedPanel(panel: HTMLElement | null): void {
	if (!panel || motionDisabled()) {
		exitPanelMaximized(panel, { sync: false, restoreWidth: false });
		return;
	}
	if (panel.dataset.clipCollapsingMax === "true") return;
	activeCollapses.get(panel)?.cancel();
	clearHeadSlotMorph(panel);
	const inFlight = morphs.get(panel);
	inFlight?.cancel();
	const cached = lastMaxBoxes.get(panel);
	const live = panel.getBoundingClientRect();
	const box = cached && cached.width > 0 && cached.height > 0 ? cached : live;
	setGlobalPanelMaxVars(null);
	panel.classList.add(COLLAPSING_MAX_CLASS);
	panel.style.transition = "none";
	panel.style.left = `${box.left}px`;
	panel.style.top = `${box.top}px`;
	panel.style.width = `${box.width}px`;
	panel.style.height = `${box.height}px`;
	panel.style.transform = "translateX(0px)";
	panel.style.opacity = "1";
	panel.style.pointerEvents = "none";
	void panel.getBoundingClientRect();
	panel.style.transition = "transform 200ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease";
	panel.style.transform = "translateX(48px)";
	panel.style.opacity = "0";
	setPanelMaximized(false);
	let done = false;
	const cleanup = (finishExit: boolean): void => {
		if (done) return;
		done = true;
		window.clearTimeout(timer);
		panel.classList.remove(COLLAPSING_MAX_CLASS);
		panel.style.removeProperty("transform");
		panel.style.removeProperty("opacity");
		panel.style.removeProperty("pointer-events");
		for (const property of GEOMETRY) panel.style.removeProperty(property);
		panel.style.removeProperty("transition");
		activeCollapses.delete(panel);
		if (finishExit) exitPanelMaximized(panel, { sync: false, restoreWidth: false });
	};
	const timer = window.setTimeout(() => cleanup(true), 210);
	activeCollapses.set(panel, { cancel: () => cleanup(false) });
}

function maximizeButtonFrom(target: EventTarget | null): HTMLButtonElement | null {
	if (!(target instanceof Element)) return null;
	const button = target.closest<HTMLButtonElement>(".gui-pane-tool");
	if (!button) return null;
	if (button.hasAttribute("data-panel-maximize")) return button;
	return button.querySelector(MAXIMIZE_GLYPH) ? button : null;
}

function panelForMaximizeButton(button: HTMLButtonElement): HTMLElement | null {
	const direct = button.closest<HTMLElement>(".gui-pane-right--inner");
	if (direct) return direct;
	// Single-column lifted mode portals <PanelHead> into #gui-right-panel-head-slot
	// inside .gui-workbench-topbar, outside the <aside class="gui-pane-right--inner">.
	if (!button.closest("#gui-right-panel-head-slot")) return null;
	const frame = button.closest<HTMLElement>(".gui-workbench-frame");
	const chatCol = button.closest<HTMLElement>(".gui-chat-col");
	const root: ParentNode = frame ?? chatCol ?? document;
	return (
		root.querySelector<HTMLElement>(".gui-pane-right--inner:not(.gui-pane-right--inner--closed)") ??
		root.querySelector<HTMLElement>(".gui-pane-right--inner")
	);
}

/**
 * Install the single click controller. It runs in the capture phase so a tab
 * strip or dnd ancestor cannot cancel the toggle, and it is the only handler
 * that writes the maximize state.
 */
export function installPanelMaximizeController(): () => void {
	const onClick = (event: MouseEvent): void => {
		const button = maximizeButtonFrom(event.target);
		const panel = button ? panelForMaximizeButton(button) : null;
		if (!panel) return;
		event.stopPropagation();
		updatePanelMaximized(panel, !panel.classList.contains(MAXIMIZED_CLASS));
	};
	let resizeRaf = 0;
	const remeasureMaximized = (): void => {
		const panel = document.querySelector<HTMLElement>(`.${MAXIMIZED_CLASS}`);
		if (panel) measurePanelMaximizedGeometry(panel);
	};
	const scheduleRemeasure = (): void => {
		if (resizeRaf) return;
		resizeRaf = requestAnimationFrame(() => {
			resizeRaf = 0;
			remeasureMaximized();
		});
	};
	let surfaceObserver: ResizeObserver | null = null;
	const syncSurfaceObserver = (): void => {
		surfaceObserver?.disconnect();
		surfaceObserver = null;
		if (!maximized || typeof ResizeObserver === "undefined") return;
		const panel = document.querySelector<HTMLElement>(`.${MAXIMIZED_CLASS}`);
		const surface =
			panel?.closest<HTMLElement>(".gui-chat-surface") ??
			panel?.closest<HTMLElement>(".gui-workbench-frame") ??
			null;
		const target = panelMaximizeColumn(panel);
		if (!surface && !target) return;
		surfaceObserver = new ResizeObserver(scheduleRemeasure);
		if (surface) surfaceObserver.observe(surface);
		if (target && target !== surface) surfaceObserver.observe(target);
	};
	const unsubscribeMax = subscribePanelMaximize(syncSurfaceObserver);
	syncSurfaceObserver();

	document.addEventListener("click", onClick, true);
	window.addEventListener("resize", scheduleRemeasure, { passive: true });
	return () => {
		if (resizeRaf) cancelAnimationFrame(resizeRaf);
		surfaceObserver?.disconnect();
		unsubscribeMax();
		document.removeEventListener("click", onClick, true);
		window.removeEventListener("resize", scheduleRemeasure);
	};
}
