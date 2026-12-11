import { useLayoutEffect, useRef } from "react";

/**
 * FLIP for a card deck that folds/unfolds by switching cards between in-flow
 * and absolutely-pinned deck slots.
 *
 * `position` does not interpolate, so a card returning to flow lands at its
 * final offset in one frame — measured, every card was already there 90ms
 * after the fold began. The fix is the one framer-motion's `layout` performs:
 * capture every card's box before the change, then animate each card FROM
 * where it was TO where it is now. The layout still jumps in one frame; the
 * animation is what covers it, which is all `layout` does as well.
 *
 * The capture runs after every commit (effects run in declaration order, so
 * the animate effect reads the PREVIOUS commit's boxes), and the animate
 * effect runs when `signature` or `collapsed` changes. A card with no
 * captured box is new: it enters rather than FLIPs, and only once — a deck
 * that unmounts and remounts (the bell sheet covering the live cards) does
 * not replay its arrivals on the way back.
 *
 * Both shells fold their decks this way — the desktop deck under the bell and
 * the peer/mobile strip — so the mechanism lives here once; what differs per
 * shell is the deck's geometry (CSS) and the direction a card enters from.
 */
export function useDeckFlip(options: {
	/** Changes iff the deck's membership or order changed (ids joined upstream). */
	signature: string;
	/** Whether the deck currently presents as a collapsed stack. */
	collapsed: boolean;
	/** Transform origin the entering/FLIP transform is measured from. */
	transformOrigin?: string;
	/** Where a newly arrived card starts, as a CSS transform value. */
	enterFrom?: string;
}): (id: number, element: HTMLElement | null) => void {
	const { signature, collapsed, transformOrigin = "50% 0", enterFrom = "translateX(16px)" } = options;
	const cardRefs = useRef(new Map<number, HTMLElement>());
	const lastRects = useRef(new Map<number, DOMRect>());
	const seenIds = useRef(new Set<number>());

	const captureRects = (): void => {
		const next = new Map<number, DOMRect>();
		for (const [id, element] of cardRefs.current) {
			// A card mid-FLIP reports its animated position, not its layout
			// position. Capturing that as the next FLIP's origin erases the
			// travel (measured: a card intermittently snapped while its
			// siblings travelled, whenever a store burst — pause/reset writes
			// on hover — committed between the FLIP start and its end). Keep
			// the last settled rect for cards with a running animation; with
			// none yet (mount, mid-arrival) store nothing — the arrival's
			// finish recaptures below, and a missing entry reads as "new"
			// rather than as a wrong origin.
			const running =
				typeof element.getAnimations === "function" &&
				element.getAnimations().some(animation => animation.playState === "running");
			if (running) {
				const previous = lastRects.current.get(id);
				if (previous) next.set(id, previous);
				continue;
			}
			next.set(id, element.getBoundingClientRect());
		}
		lastRects.current = next;
	};

	const animateDeckChange = (from: Map<number, DOMRect>): void => {
		if (typeof window === "undefined") return;
		const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
		if (reduce || document.documentElement.classList.contains("gui-motion-off")) return;
		for (const [id, element] of cardRefs.current) {
			const before = from.get(id);
			if (!before) {
				if (!seenIds.current.has(id)) {
					// `composite: "add"`: the arrival slides ON TOP of the card's
					// deck transform instead of replacing it. With replace, a
					// folded card rendered at the head's slot unscaled for the
					// whole arrival — and the mount capture stored exactly
					// those rects, so the first fold FLIP for the oldest card
					// measured dy=0 and snapped (probe deck-motion).
					// Transform ONLY, never opacity: the animated element wraps a
					// backdrop-filter pane, and an opacity below 1 on (or under)
					// that pane makes it a backdrop root — the frost has nothing
					// to sample and the glass vanishes for the whole arrival,
					// then snaps back at rest. The slide alone reads as the
					// entrance (the reference banner enters the same way).
					const arrival = element.animate(
						[
							{ transform: enterFrom, transformOrigin },
							{ transform: "none", transformOrigin },
						],
						{ duration: 220, easing: "ease-out", composite: "add" },
					);
					arrival.onfinish = () => captureRects();
				}
				continue;
			}
			// Interruption continuity: a card whose FLIP (or arrival) is still
			// running sits VISUALLY between its settled box and its
			// destination. Measuring that visual box and cancelling the
			// running WAAPI animation gives the reversed travel its true
			// origin; the settled capture alone would compute dy from where
			// the card used to be and snap it the rest of the way (the
			// reference centre's layout animations continue from the visual
			// position for the same reason). Only WAAPI animations created
			// here are cancelled — they carry no animationName; a named CSS
			// animation (the fly-to-bell exit) is never touched.
			let origin = before;
			if (typeof element.getAnimations === "function") {
				const runningWaapi = element
					.getAnimations()
					.filter(
						animation =>
							animation.playState === "running" &&
							!("animationName" in animation && (animation as { animationName?: string }).animationName),
					);
				if (runningWaapi.length > 0) {
					origin = element.getBoundingClientRect();
					for (const animation of runningWaapi) animation.cancel();
				}
			}
			const after = element.getBoundingClientRect();
			const dy = origin.top - after.top;
			const scaleBy = origin.width > 0 && after.width > 0 ? origin.width / after.width : 1;
			if (Math.abs(dy) < 0.5 && Math.abs(scaleBy - 1) < 0.005) continue;
			// Land on the card's COMPUTED transform, not `none`: in the folded
			// state the destination is the deck's own translate+scale, and
			// ending at `none` made the CSS transition replay that move a
			// second time when the WAAPI effect released — cards below the
			// head visibly travelled twice (the head, whose destination is
			// `none` either way, never showed it).
			const destination = getComputedStyle(element).transform;
			element.animate(
				[
					{ transform: `translateY(${dy}px) scale(${scaleBy})`, transformOrigin },
					{ transform: destination, transformOrigin },
				],
				{ duration: 200, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
			);
		}
		// A dismissed card's id is forgotten once it has left, so a later toast
		// can never be mistaken for an old arrival (or vice versa).
		for (const id of seenIds.current) {
			if (!cardRefs.current.has(id)) seenIds.current.delete(id);
		}
		for (const id of cardRefs.current.keys()) seenIds.current.add(id);
	};

	useLayoutEffect(() => {
		animateDeckChange(lastRects.current);
	}, [collapsed, signature]);

	useLayoutEffect(() => {
		captureRects();
	});

	return (id, element) => {
		if (element) cardRefs.current.set(id, element);
		else cardRefs.current.delete(id);
	};
}
