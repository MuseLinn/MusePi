import type { ReactNode } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./FloatingPicker.css";

const CLOSE_MS = 130;

// Module-level menu mutex: at most one floating menu may be open at a
// time. The composer's model + thinking selectors each own their open
// state, and there is no click-outside handler — without this, clicking
// the second anchor left both menus on screen. Opening one closes the
// previously-open instance (which still plays its exit fade).
let activeMenu: { close(): void } | null = null;
let floatingMenuOpen = false;
const floatingMenuListeners = new Set<() => void>();

function setFloatingMenuOpen(open: boolean): void {
	if (floatingMenuOpen === open) return;
	floatingMenuOpen = open;
	for (const listener of floatingMenuListeners) listener();
}

export function subscribeFloatingMenuOpen(listener: () => void): () => void {
	floatingMenuListeners.add(listener);
	return () => floatingMenuListeners.delete(listener);
}

export function getFloatingMenuOpen(): boolean {
	return floatingMenuOpen;
}

/** Nearest ancestor that can actually scroll vertically — the container a
 *  wheel gesture belongs to when the popup itself cannot consume it. */
function nearestScrollable(start: HTMLElement | null): HTMLElement | null {
	let el = start?.parentElement ?? null;
	while (el) {
		const { overflowY } = getComputedStyle(el);
		if (/(auto|scroll|overlay)/.test(overflowY) && el.scrollHeight > el.clientHeight + 1) return el;
		el = el.parentElement;
	}
	return null;
}

/** Whether `el` scrolls vertically right now. Both callers read the computed
 *  overflow and the scroll range, so a box that stopped overflowing stops
 *  being a wheel target. */
function isVerticalScroller(el: HTMLElement): boolean {
	const { overflowY } = getComputedStyle(el);
	return /(auto|scroll|overlay)/.test(overflowY) && el.scrollHeight > el.clientHeight + 1;
}

/** Nearest box between `node` and `stop` (inclusive) that can scroll vertically.
 *  Measured from the wheel's own target, because a popup can hold a scrolling
 *  list inside a wrapper that does not scroll itself. */
function scrollableUnder(node: EventTarget | null, stop: HTMLElement): HTMLElement | null {
	let el: Element | null = node instanceof Element ? node : null;
	while (el) {
		if (el instanceof HTMLElement && isVerticalScroller(el)) return el;
		if (el === stop) return null;
		el = el.parentElement;
	}
	return null;
}

/** First vertical scroller inside the popup. A wheel over the popup's own
 *  chrome (search field, header row, padding) belongs to the list it frames,
 *  not to the page behind the portal. Only read when the pointer missed every
 *  scroller, and the caller caches it per placement — walking the subtree and
 *  reading computed styles on each wheel tick is not affordable for a menu
 *  with hundreds of rows. */
function firstScrollableWithin(root: HTMLElement): HTMLElement | null {
	for (const el of root.querySelectorAll<HTMLElement>("*")) {
		if (isVerticalScroller(el)) return el;
	}
	return null;
}

/**
 * Fixed-position floating menu anchored to a button (openchamber/radix
 * semantics): rendered through a portal into document.body so no ancestor's
 * overflow-hidden / backdrop-filter / transform can clip or misplace it —
 * that was the cause of the clipped dropdowns inside the welcome composer
 * and the chat surface. Opens upward when there is more room above the
 * anchor, else downward. Enter/exit both animate (gui-menu-in / -out); the
 * exit keeps the menu mounted for CLOSE_MS so the fade can play.
 *
 * Enter uses a two-phase mount: the popup first paints at opacity 0 WITHOUT
 * the animation class, then requestAnimationFrame adds it. Chromium applies
 * backdrop-filter only after the element settles, so animating opacity on
 * the very first frame made frosted menus flash transparent → suddenly
 * glassy; the pre-paint lets the blur layer composite before the fade.
 *
 * Card-surface ownership: the `className` option lands on THIS wrapper.
 * Menus that pass one (gui-proj-menu, gui-todo-popup, …) render plain
 * content; panels that are self-contained cards (gui-quota-panel,
 * gui-color-picker) must NOT pass a className and carry their surface on
 * the inner root. Applying the same card class to BOTH layers double-draws
 * the rounded frosted container (nested glass boxes behind the content).
 */
/** A point anchor (right-click coordinates): a zero-size rect at (x,y). */
export interface MenuPoint {
	x: number;
	y: number;
}

/**
 * Where the popup grows from its anchor.
 *
 * `bottom` (default) is the menu/select shape: drop below and flip above.
 * `left` is the flyout shape for edge-docked triggers — the right icon rail
 * sits flush against the window's right edge, so a popup below it would be
 * clamped almost to zero width by the viewport shift. A `left` menu pins its
 * RIGHT edge to the anchor's left edge, aligns its top with the anchor and
 * clamps into the viewport both axes.
 */
export type MenuSide = "bottom" | "top" | "left" | "right";

const SIDEWAYS_CLIP = new Set(["hidden", "clip", "auto", "scroll", "overlay"]);

/** The left and right edges the menu can be seen between: the window, cut
 *  to the nearest ancestor that clips sideways. A side panel, a dialog
 *  scroller or a peek card all shrink that room; measuring only the
 *  window lets the popup sit under the column that is clipping it.
 *
 *  Menu cards are skipped: they are portaled layers, so their own
 *  `overflow` clips nothing. Counting the card that owns a flyout as its
 *  room clamped every flyout back onto the menu that opened it — the
 *  「二级菜单遮挡一级菜单」 report. The internal scroll box is skipped for
 *  the same reason: its computed `overflow-x` is `auto` whenever
 *  `overflow-y` scrolls, which would shrink the room back to the card. */
export function menuRoom(
	from: Element | null,
	viewport: { width: number } = { width: typeof window !== "undefined" ? window.innerWidth : 0 },
): { left: number; right: number } {
	const viewW = viewport.width;
	for (let node = from?.parentElement ?? null; node; node = node.parentElement) {
		if (node.classList.contains("gui-menu-popup") || node.classList.contains("gui-menu-scroll")) continue;
		if (!SIDEWAYS_CLIP.has(getComputedStyle(node).overflowX)) continue;
		const box = node.getBoundingClientRect();
		return { left: Math.max(0, box.left), right: Math.min(viewW, box.right) };
	}
	return { left: 0, right: viewW };
}

/** The attach box for a flyout: the card that owns its row, measured in LAYOUT
 *  units, plus the row's own vertical offset inside that card.
 *
 *  The card is `position: fixed` with inline `left`/`top`, and the enter
 *  keyframes scale it from its anchor corner — so `getBoundingClientRect()`
 *  answers with a mid-animation box (188px wide read as 180.48px on the frame
 *  the flyout opens). A flyout pinned to THAT box stopped a few pixels short of
 *  the card's edge and nothing re-measured it once the animation ended. Layout
 *  width and the inline offsets are stable from the first frame, and the row
 *  offset divided by that same scale is the row's real position. */
function flyoutAnchor(card: HTMLElement, rowRect: { top: number }): { left: number; right: number; top: number } {
	const rect = card.getBoundingClientRect();
	const px = (value: string): number | null =>
		value.endsWith("px") && Number.isFinite(Number.parseFloat(value)) ? Number.parseFloat(value) : null;
	const left =
		px(card.style.left) ??
		(px(card.style.right) !== null
			? window.innerWidth - (px(card.style.right) as number) - card.offsetWidth
			: rect.left);
	// A menu that opened upward carries inline `bottom` instead of `top`.
	const top =
		px(card.style.top) ??
		(px(card.style.bottom) !== null
			? window.innerHeight - (px(card.style.bottom) as number) - card.offsetHeight
			: rect.top);
	const scale = card.offsetWidth > 0 && rect.width > 0 ? rect.width / card.offsetWidth : 1;
	return { left, right: left + card.offsetWidth, top: top + (rowRect.top - rect.top) / scale };
}

export function useFloatingMenu(
	open: boolean,
	onOpenChange?: (open: boolean) => void,
	options?: {
		className?: string;
		align?: "left" | "right";
		anchor?: HTMLElement | MenuPoint | null;
		side?: MenuSide;
		/** Distance in px from the anchor (default 6). */
		gap?: number;
		/** Cover the managed webview with a dismissal layer while open. Menus
		 *  that only read or edit a value (quote cards) set this false so the
		 *  page keeps scrolling — including the wheel that lands on the layer
		 *  itself, which every other popup swallows. */
		blockPage?: boolean;
		/** A flyout that belongs to another open menu (the app menu's groups).
		 *  It sits INSIDE that menu: it must not close it through the mutex,
		 *  must not take over the mutex, and must not toggle the shared
		 *  "a menu is open" flag its parent already owns. */
		nested?: boolean;
		/** When false, a `side: "bottom"` menu stays below the anchor even if
		 *  there is more room above. Height still clamps to the remaining
		 *  viewport so the popup can scroll instead of covering a hero above. */
		flip?: boolean;
		/** Vertical flip policy for `side: "bottom"`. `"roomy"` (default) opens
		 *  toward whichever side has more room — the menu/context shape.
		 *  `"overflow"` is the select shape: hang below the trigger and flip
		 *  above ONLY when the menu would overflow the bottom edge, so an
		 *  anchored picker mid-page covers what is below the field, not the
		 *  rows above it. Height still clamps on the opening side. Neither
		 *  mode ever flips into the SMALLER room: a tall menu anchored near
		 *  the top (the bot look popover) would flip up into a sliver and
		 *  clip at the window edge instead of scrolling in the room below. */
		flipMode?: "roomy" | "overflow";
		/** Wear the shared liquid-glass material on the wrapper (default
		 *  true). The shell owns the surface for every menu by default;
		 *  set false only when the CONTENT is its own glass pane (the
		 *  getting-started popover) — two material layers would
		 *  double-paint and starve the inner warp of backdrop. */
		material?: boolean;
		/** Scroll ownership (pickers, W441): "inner" makes the clamped
		 *  `.gui-menu-scroll` wrapper a non-scrolling flex column, so the
		 *  picker's fixed chrome (tabs / search / footer) stays put and its
		 *  `.gui-picker-list` is the only scroller. Default "wrapper" keeps
		 *  the legacy single-scroller menus unchanged. */
		scroll?: "wrapper" | "inner";
	},
): {
	anchorRef: (el: HTMLElement | null) => void;
	renderMenu(children: ReactNode): ReactNode;
} {
	const {
		className = "gui-menu-popup",
		align = "left",
		anchor: anchorOption,
		side = "bottom",
		gap = 6,
		blockPage = true,
		nested = false,
		flip = true,
		flipMode = "roomy",
		material = true,
		scroll = "wrapper",
	} = options ?? {};
	const anchorRef = useRef<HTMLElement | null>(null);
	const setAnchor = (el: HTMLElement | null): void => {
		anchorRef.current = el;
	};
	// Portal container element — measured after first mount so horizontal
	// clamping uses the REAL menu width instead of the estimate below
	// (Base-UI/floating-ui flip+shift parity, hand-rolled).
	const menuRef = useRef<HTMLDivElement | null>(null);
	const measuredRef = useRef(false);
	/** The popup's own scroller, resolved from the subtree on the first wheel
	 *  that lands on non-scrolling chrome. `undefined` = not resolved yet,
	 *  `null` = resolved and nothing scrolls. Placements change the clamp and
	 *  may re-mount rows, so it is dropped on every open / re-position. */
	const scrollOwnerRef = useRef<HTMLElement | null | undefined>(undefined);
	// Declarative anchor (Pop parity): an element passed straight in beats
	// the imperative callback ref — read at positioning time so the layout
	// effect below sees it on the SAME commit the menu opens. A point
	// anchor (ContextMenu parity) positions at the pointer instead.
	// Render-time read: no DOM global exists under SSR / static-markup tests,
	// where an element anchor cannot exist either — fall back to the ref.
	const anchorEl =
		typeof HTMLElement !== "undefined" && anchorOption instanceof HTMLElement ? anchorOption : anchorRef.current;
	const [pos, setPos] = useState<{
		left?: number;
		right?: number;
		top?: number;
		bottom?: number;
		up: boolean;
		maxH: number;
	} | null>(null);
	const [closing, setClosing] = useState(false);
	const [entered, setEntered] = useState(false);
	// Latest close callback without re-running the mutex effect.
	const closeRef = useRef<() => void>(() => {});
	closeRef.current = () => onOpenChange?.(false);

	// Viewport padding so a clamped menu never touches the window edge.
	const MENU_EDGE_PAD = 8;
	// Width/height assumed on the very first open (menu not mounted yet);
	// snapped to the real offsetWidth/offsetHeight on the next frame (see
	// re-measure effect below).
	const MENU_ESTIMATED_W = 260;
	const MENU_ESTIMATED_H = 300;
	const positionMenu = (resetEntered: boolean): void => {
		const anchor = anchorOption ?? anchorRef.current;
		if (!anchor) return;
		// Point anchors (right-click menus) are a zero-size rect at (x,y);
		// element anchors use their layout box.
		const r =
			anchor instanceof HTMLElement
				? anchor.getBoundingClientRect()
				: { left: anchor.x, top: anchor.y, right: anchor.x, bottom: anchor.y, width: 0, height: 0 };
		const room = menuRoom(anchor instanceof HTMLElement ? anchor : null);
		const menuW = menuRef.current?.offsetWidth ?? MENU_ESTIMATED_W;
		// A menu wider than its room (a 380px popover over a 260px side
		// panel) cannot be clamped INTO the room — pinning its left edge to
		// the room's left just pushes the overflow out the window's right
		// edge. The portal is fixed at the root and escapes the clipping
		// ancestor visually, so fall back to the window room, which always
		// has the final say on what is actually visible.
		const roomW = room.right - room.left;
		const effRoom = menuW > roomW - MENU_EDGE_PAD * 2 ? { left: 0, right: window.innerWidth } : room;
		// Natural (unclamped) height: after a maxHeight clamp the box
		// height shrinks, but scrollHeight still reports the FULL content
		// height — using it keeps the flip decision stable across the
		// re-measure/scroll repositions instead of reacting to the clamp.
		const menuEl = menuRef.current;
		const menuH = menuEl ? Math.max(menuEl.offsetHeight, menuEl.scrollHeight) : MENU_ESTIMATED_H;
		setClosing(false);
		// Entered is reset ONLY on a fresh open (the two-phase enter fades in
		// from opacity 0). Scroll/resize re-positioning must NOT touch it —
		// resetting here made menus flicker transparent → glassy on every
		// scroll tick inside the menu or its scrolling container.
		if (resetEntered) setEntered(false);
		// Flyout (edge-docked trigger): pin the menu's right edge to the
		// anchor's left edge and slide it into the viewport. The vertical
		// axis prefers a top alignment with the anchor and only lifts the
		// menu as far as it must to fit; tall content scrolls inside.
		// Flyout toward the RIGHT (submenu inside a menu): pin the menu's left
		// edge to the CARD's right edge, so a group opens beside the menu
		// instead of on top of it. The card, not the row, is the attach box —
		// a row stops at the card's inner padding, so anchoring to it tucked
		// the flyout under the card's border.
		if (side === "right") {
			const card = anchor instanceof HTMLElement ? anchor.closest<HTMLElement>(".gui-menu-popup") : null;
			const attach = card ? flyoutAnchor(card, r) : { left: r.left, right: r.right, top: r.top };
			// Beside the card; when that side has no room, flip to the other
			// one. Only a window too narrow for either side lets the flyout
			// cover its parent, and then the side that covers less wins.
			const beside = attach.right + gap;
			const before = attach.left - gap - menuW;
			const overflowRight = beside + menuW - (effRoom.right - MENU_EDGE_PAD);
			const overflowLeft = effRoom.left + MENU_EDGE_PAD - before;
			const left =
				overflowRight <= 0 ? beside : overflowLeft <= 0 ? before : overflowRight <= overflowLeft ? beside : before;
			const clampedLeft = Math.max(
				effRoom.left + MENU_EDGE_PAD,
				Math.min(left, effRoom.right - MENU_EDGE_PAD - menuW),
			);
			const availH = window.innerHeight - MENU_EDGE_PAD * 2;
			const clampedH = Math.min(menuH, availH);
			const top = Math.max(MENU_EDGE_PAD, Math.min(attach.top, window.innerHeight - clampedH - MENU_EDGE_PAD));
			setPos(prev =>
				prev?.left === clampedLeft && prev.top === top && prev.bottom === undefined && prev.maxH === availH
					? prev
					: { left: clampedLeft, top, up: false, maxH: availH },
			);
			return;
		}
		if (side === "left") {
			const left = Math.max(
				effRoom.left + MENU_EDGE_PAD,
				Math.min(r.left - gap - menuW, effRoom.right - menuW - MENU_EDGE_PAD),
			);
			const availH = window.innerHeight - MENU_EDGE_PAD * 2;
			const clampedH = Math.min(menuH, availH);
			const top = Math.max(MENU_EDGE_PAD, Math.min(r.top, window.innerHeight - clampedH - MENU_EDGE_PAD));
			setPos(prev =>
				prev?.left === left && prev.top === top && prev.bottom === undefined && prev.maxH === availH
					? prev
					: { left, top, up: false, maxH: availH },
			);
			return;
		}
		// Align: right -> menu's right edge on anchor's right edge; left ->
		// menu's left edge on anchor's left edge. Then CLAMP horizontally into
		// the viewport — the previous anchor-only clamp (right: innerWidth -
		// r.right) pushed menus past the LESS-visible edge: an overlay opened
		// on the far-left header got clipped by the window edge.
		const rawLeft = align === "right" ? r.right - menuW : r.left;
		const left = Math.min(
			Math.max(rawLeft, effRoom.left + MENU_EDGE_PAD),
			Math.max(effRoom.left + MENU_EDGE_PAD, effRoom.right - menuW - MENU_EDGE_PAD),
		);
		// Bottom edge: a menu that spans the composer's columns must stop above
		// the composer card instead of running under it (the card paints its own
		// surface, so the menu's last rows read as cut off). Menus that stay
		// clear of the composer keep the plain viewport edge.
		const composerRect = document.querySelector<HTMLElement>(".gui-composer-frame")?.getBoundingClientRect();
		const spansComposer = composerRect !== undefined && left < composerRect.right && left + menuW > composerRect.left;
		const bottomEdge =
			spansComposer && composerRect !== undefined
				? Math.min(window.innerHeight, composerRect.top) - MENU_EDGE_PAD
				: window.innerHeight - MENU_EDGE_PAD;
		// Flip up when the menu would overflow the bottom edge (top + height >
		// edge) as well as when there is simply more room above — a tall menu
		// near the bottom must not clip (Base-UI flip parity for the vertical
		// axis). In "overflow" (select) mode the roomier-side preference is
		// dropped: the menu hangs below its trigger unless it truly does not
		// fit there, so a mid-page picker never covers the rows above the field.
		// Both modes share one guard: never flip into the SMALLER room. When
		// the menu overflows below but the space above is even tighter (a
		// tall popover anchored to a panel head at the window top), flipping
		// up only swaps a scrollable clamp for a clipped sliver at the edge —
		// staying below shows strictly more of the menu.
		const flipUpForBottomOverflow = r.bottom + gap + menuH > bottomEdge;
		const roomAbove = r.top;
		const roomBelow = bottomEdge - r.bottom;
		const roomierAbove = roomAbove > roomBelow;
		const flipDownForTopOverflow = r.top - gap - menuH < MENU_EDGE_PAD && roomBelow > roomAbove;
		const up =
			side === "top"
				? !(flip && flipDownForTopOverflow)
				: flip && (flipMode === "overflow" ? flipUpForBottomOverflow && roomierAbove : roomierAbove);
		// Height clamp: never extend past the edge on the opening side (a tall
		// attach menu anchored near the top opened upward and clipped at the
		// viewport top). The wrapper scrolls (inline overflowY) when its content
		// exceeds the clamp; the 0 floor keeps a negative value from disabling
		// the clamp entirely.
		const maxH = Math.max(0, up ? r.top - gap - MENU_EDGE_PAD : bottomEdge - r.bottom - gap);
		const top = !up ? r.bottom + gap : undefined;
		const bottom = up ? window.innerHeight - r.top + gap : undefined;
		setPos(prev => {
			// Skip identical positions (scroll inside the menu moves the
			// anchor's rect not at all; every tick otherwise re-renders the
			// wrapper AND re-runs the [open,pos] enter effect — churn that
			// also risks a visible hitch on low-end machines).
			if (
				prev?.left === left &&
				prev.top === top &&
				prev.bottom === bottom &&
				prev.up === up &&
				prev.maxH === maxH
			) {
				return prev;
			}
			return { left, top, bottom, up, maxH };
		});
	};
	useLayoutEffect(() => {
		if (!open) {
			measuredRef.current = false;
			scrollOwnerRef.current = undefined;
			return;
		}
		positionMenu(true);
	}, [open, align, side, flip, flipMode]);

	// A placement change can re-clamp the popup and change which descendant
	// scrolls, so the cached owner is dropped whenever `pos` becomes a new
	// object (positionMenu dedupes identical placements, so plain scrolling
	// does not invalidate it).
	useEffect(() => {
		scrollOwnerRef.current = undefined;
	}, [open, pos]);

	// Re-position on scroll/resize: an anchor inside a scrolling container
	// (settings provider cards, onboarding provider list) moves with the
	// container; without this the menu stays at its open-time viewport
	// position — the anchor scrolls away and the menu reads as floating
	// over unrelated content ("被界面挡住" reports). Capture-phase scroll
	// so container scrolls that don't bubble (overflow-y auto) still fire.
	// Position updates keep `entered` — resetting it on scroll made menus
	// flicker on every tick (transparent → glassy re-enter).
	useEffect(() => {
		if (!open) return;
		positionMenu(false);
		const onScroll = (): void => positionMenu(false);
		document.addEventListener("scroll", onScroll, true);
		window.addEventListener("resize", onScroll);
		return () => {
			document.removeEventListener("scroll", onScroll, true);
			window.removeEventListener("resize", onScroll);
		};
	}, [open, align, side, flip, flipMode, anchorOption]);

	// One-shot re-measure: first positioning ran before the portal existed
	// (estimated width) — after mount, snap left/right to the real menu
	// width so right-aligned menus keep their right edge ON the anchor.
	useLayoutEffect(() => {
		if (!open || !pos || measuredRef.current) return;
		if (!menuRef.current) return;
		measuredRef.current = true;
		positionMenu(false);
	}, [open, pos]);

	// Two-phase enter: paint at opacity 0, then start the fade next frame so
	// the frosted backdrop is ready before it becomes visible.
	//
	// Keyed on `open`/`entered`/pos-PRESENCE — not on the `pos` object. This
	// effect used to depend on `pos`, so every scroll-driven reposition
	// (which mints a new pos object whenever any measured edge moves by a
	// sub-pixel) cancelled the pending enter rAFs; the fade then started
	// late, mid-scroll, and the menu visibly scaled from its anchor while
	// the reader was already scrolling the list (the branch-list jitter
	// report). The boolean presence flips once when the first placement
	// lands (the effect may run before positionMenu's setPos commits), so
	// the enter still retries that once — and never again on placement
	// changes, which happen around it.
	const hasPos = pos !== null;
	useLayoutEffect(() => {
		if (!open || entered || !hasPos) return;
		let inner = 0;
		const outer = requestAnimationFrame(() => {
			inner = requestAnimationFrame(() => setEntered(true));
		});
		return () => {
			cancelAnimationFrame(outer);
			if (inner !== 0) cancelAnimationFrame(inner);
		};
	}, [open, entered, hasPos]);

	// Animated exit: when open flips false, mark closing, unmount after the
	// fade-out duration (re-entering while closing aborts the timer).
	useEffect(() => {
		if (open) {
			setClosing(false);
			return;
		}
		if (!pos) return;
		setClosing(true);
		const id = setTimeout(() => setPos(null), CLOSE_MS);
		return () => clearTimeout(id);
	}, [open, pos]);

	// Close the menu when the window resizes away from the anchor.
	useEffect(() => {
		if (!open) return;
		const onResize = (): void => setPos(null);
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, [open]);

	// Unified dismissal (single implementation for every floating menu):
	// outside mousedown (the anchor toggles itself via its own onClick, so
	// clicks ON it stay) and Escape both close. Callers previously wrote
	// per-menu document listeners — some with Escape, some without — so the
	// behavior drifted; this is the one place it lives now.
	useEffect(() => {
		if (!open) return;
		const close = (): void => onOpenChange?.(false);
		const onDocDown = (e: MouseEvent): void => {
			const path = e.composedPath();
			const el = anchorEl;
			if (
				path.some(
					n =>
						n instanceof HTMLElement &&
						(n.classList?.contains("gui-menu-popup") || (el !== null && (n === el || el.contains(n)))),
				)
			) {
				return;
			}
			close();
		};
		const onKey = (e: KeyboardEvent): void => {
			if (e.key !== "Escape") return;
			// Claim Escape in capture phase and stop propagation so outer modals
			// (such as OnboardingOverlay) and window-level bare-Escape bindings
			// never close the underlying modal or interrupt the running turn
			// while a floating dropdown is open.
			e.preventDefault();
			e.stopPropagation();
			e.stopImmediatePropagation();
			close();
			if (anchorEl instanceof HTMLElement) anchorEl.focus();
		};
		document.addEventListener("mousedown", onDocDown);
		document.addEventListener("keydown", onKey, true);
		return () => {
			document.removeEventListener("mousedown", onDocDown);
			document.removeEventListener("keydown", onKey, true);
		};
	}, [open, onOpenChange, anchorEl]);

	// Global mutex: opening this menu closes whatever else is open
	// (model selector vs thinking selector, slash menu vs insert menu…).
	// A nested flyout is owned by its parent menu and stays out of the
	// mutex entirely — otherwise opening a group's flyout would close the
	// very menu it hangs off.
	useEffect(() => {
		if (!open || nested) return;
		activeMenu?.close();
		const mine = { close: () => closeRef.current() };
		activeMenu = mine;
		if (blockPage) setFloatingMenuOpen(true);
		return () => {
			if (activeMenu === mine) {
				activeMenu = null;
				if (blockPage) setFloatingMenuOpen(false);
			}
		};
	}, [open, blockPage, nested]);

	/** The last content rendered while open. Owners typically clear their
	 *  items in the SAME render that flips `open` false (SessionSidebar's
	 *  `items={sessionCtx ? [...] : ...}`), which would leave the exit fade
	 *  playing on an empty shell — the wrapper collapsed to a padding-thin
	 *  strip for 130ms (the reported 扁条). Frozen here, the exit plays on
	 *  the full menu and unmounts into nothing. */
	const frozenChildrenRef = useRef<ReactNode>(null);

	const renderMenu = (children: ReactNode): ReactNode => {
		if (open) frozenChildrenRef.current = children;
		if (!pos) return null;
		return createPortal(
			<div
				ref={menuRef}
				data-header-menu=""
				className={`gui-menu-popup${material ? " gui-liquid-glass gui-pane-regular" : ""} ${className}${closing ? " gui-menu-popup--closing" : ""}${!closing && entered ? " gui-menu-popup--entered" : ""}`}
				onWheel={event => {
					const el = menuRef.current;
					if (!el) return;
					// A scrollable box under the pointer owns the gesture: it
					// scrolls natively while it has room, and at either edge its
					// own `overscroll-behavior: contain` stops the chain. Adding
					// a forwarded scroll on top of that moved the surface behind
					// the menu (user: 浮层滚到头后背景跟着滚) — the popup is
					// portaled, so the gesture never belonged to the page.
					if (scrollableUnder(event.target, el)) return;
					// The pointer missed every scroller (search field, header row,
					// padding): the wheel belongs to the list the popup frames,
					// not to the page behind the portal.
					let own = scrollOwnerRef.current;
					// A detached owner (rows re-rendered) or one that stopped
					// overflowing must be resolved again, or the wheel would land
					// on an orphan box and be lost.
					if (own && (!own.isConnected || !isVerticalScroller(own))) own = undefined;
					if (own === undefined) {
						own = firstScrollableWithin(el);
						scrollOwnerRef.current = own;
					}
					if (own) {
						const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? own.clientHeight : 1;
						own.scrollBy({ top: event.deltaY * scale });
						return;
					}
					// Nothing inside the popup can scroll: the layer still owns
					// the gesture and swallows it. Forwarding to the surface the
					// anchor lives in (the「＋」menu report) scrolled the chat and
					// session list behind an open popup — the popup is portaled,
					// so that surface was never its scroll ancestor. Only a layer
					// that documents the page must keep scrolling (quote cards,
					// `blockPage: false`) passes the wheel through deliberately.
					if (blockPage) return;
					const target =
						nearestScrollable(anchorOption instanceof HTMLElement ? anchorOption : anchorRef.current) ??
						document.querySelector<HTMLElement>(".gui-transcript") ??
						(document.scrollingElement as HTMLElement | null);
					if (!target) return;
					const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? target.clientHeight : 1;
					target.scrollBy({ top: event.deltaY * scale });
				}}
				style={{
					// Inline position wins over the menu-specific classes
					// (gui-creds-menu etc. declare position:absolute + top/right
					// for their legacy inline mode — the portal container must
					// stay fixed). Every offset is set explicitly so a class's
					// static top/right/bottom cannot leak: for position:fixed a
					// `100%` top resolves to the viewport height, which pushed
					// upward-opening menus off-screen (gui-creds-menu bug).
					position: "fixed",
					left: pos.left ?? "auto",
					right: pos.right ?? "auto",
					top: pos.top ?? "auto",
					bottom: pos.bottom ?? "auto",
					// Height clamp (see positionMenu): the inner scroll box
					// (.gui-menu-scroll) scrolls instead of overflowing past the
					// window edge; overflow-x stays hidden via .gui-menu-popup.
					// The shell itself must NEVER scroll: the liquid-glass warp
					// child and the ::after rim are absolute layers of the shell,
					// and inside a scroller they travel with the content — one
					// wheel tick and the frost/edge are gone (the reported flat
					// menu after scrolling). Glass on the outermost layer,
					// scrolling one layer down.
					maxHeight: `${pos.maxH}px`,
					display: "flex",
					flexDirection: "column",
					// Growth origin: scale from the edge that touches the trigger.
					transformOrigin:
						side === "left"
							? "right top"
							: side === "right"
								? "left top"
								: align === "right"
									? pos.up
										? "bottom right"
										: "top right"
									: pos.up
										? "bottom left"
										: "top left",
				}}
			>
				<div
					className={`gui-menu-scroll${scroll === "inner" ? " gui-menu-scroll--inner" : ""}`}
					style={
						scroll === "inner"
							? {
									// Keep the wrapper out of the scroll chain: the picker list is
									// the only scroller (shared picker scroll contract, W441).
									overflow: "hidden",
									minHeight: 0,
									overscrollBehavior: "contain",
								}
							: { overflowY: "auto", minHeight: 0, overscrollBehavior: "contain" }
					}
				>
					{open ? children : frozenChildrenRef.current}
				</div>
			</div>,
			/* Portal INSIDE the React root (sibling of gui-shell, so no ancestor
			 * clips it) rather than document.body: React's delegated listeners
			 * live on the root container, and a body-level portal never bubbles
			 * through it — menu-item clicks silently died. */
			document.getElementById("root") ?? document.body,
		);
	};

	return { anchorRef: setAnchor, renderMenu };
}
