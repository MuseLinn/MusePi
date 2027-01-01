import { motionDisabled } from "@musepi/client-motion/client";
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
	const { signature, collapsed, transformOrigin = "50% 0", enterFrom = "translateX(24px) scale(0.96)" } = options;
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
		if (typeof window === "undefined" || motionDisabled()) return;

		const arrivals: HTMLElement[] = [];
		const moveCandidates: Array<{ element: HTMLElement; origin: DOMRect }> = [];

		// Phase 1 (Read + cancel running WAAPI): capture each moving card's live
		// visual origin BEFORE cancelling its running WAAPI animation, so we
		// don't interleave layout reads and animation writes across cards.
		for (const [id, element] of cardRefs.current) {
			// Never run WAAPI arrival/FLIP animations on hidden collapsed followers.
			if (getComputedStyle(element).visibility === "hidden") continue;
			const before = from.get(id);
			if (!before) {
				if (!seenIds.current.has(id)) arrivals.push(element);
				continue;
			}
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
			moveCandidates.push({ element, origin });
		}

		// Phase 2 (Batched Read): measure settled destination rects and computed
		// transforms for all moving cards in one shared layout pass.
		const moves: Array<{ element: HTMLElement; dy: number; scaleBy: number; destination: string }> = [];
		for (const { element, origin } of moveCandidates) {
			const after = element.getBoundingClientRect();
			const dy = origin.top - after.top;
			const scaleBy = origin.width > 0 && after.width > 0 ? origin.width / after.width : 1;
			if (Math.abs(dy) < 0.5 && Math.abs(scaleBy - 1) < 0.005) continue;
			moves.push({ element, dy, scaleBy, destination: getComputedStyle(element).transform });
		}

		// Phase 3 (Batched Write): launch WAAPI animations without forcing further reflows.
		for (const element of arrivals) {
			const arrival = element.animate(
				[
					{ transform: enterFrom, transformOrigin },
					{ transform: "translate3d(0, 0, 0) scale(1)", transformOrigin },
				],
				{ duration: 280, easing: "cubic-bezier(0.19, 1, 0.22, 1)" },
			);
			arrival.onfinish = () => captureRects();
		}
		for (const { element, dy, scaleBy, destination } of moves) {
			element.animate(
				[
					{ transform: `translate3d(0, ${dy}px, 0) scale(${scaleBy})`, transformOrigin },
					{ transform: destination, transformOrigin },
				],
				{ duration: 240, easing: "cubic-bezier(0.19, 1, 0.22, 1)" },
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
