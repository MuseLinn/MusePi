/**
 * Holding a row's screen position across a disclosure animation.
 *
 * Kimi's client does this with `pinScroll(headEl)` → `scrollController.hold()`:
 * it records the clicked element's viewport offset, switches the scroller to an
 * anchored mode, and re-corrects that offset on every frame for a short window
 * while the disclosure opens or closes. The result is that the line the reader
 * clicked does not move, whichever direction it was toggled and whatever else
 * the scroller was doing (including being pinned to the bottom).
 *
 * The same job here: a pure correction function, and a driver that owns the
 * animation-frame loop plus its own lifecycle callbacks.
 */

/** How long a hold keeps correcting by default.
 *
 *  The disclosure track animates for 220ms and the virtualizer re-measures after
 *  it settles, which is a SECOND height change the reader must not be carried
 *  by. A window that ends with the track leaves that re-measure unheld —
 *  measured as a 758px jump landing after the hold had released. This value
 *  covers the animation and its settle. */
export const HOLD_MS = 400;

/**
 * The scrollTop delta that puts a row back at `wantedOffset`.
 *
 * A row's offset inside the scroller is `constant - scrollTop`, so a row that
 * drifted DOWN past its wanted offset (current > wanted) needs a LARGER
 * scrollTop: the delta is `current - wanted`. Sign matters — the reverse makes
 * the row run away from where the reader clicked. Rounding keeps the
 * correction from oscillating on sub-pixel layouts.
 */
export function holdCorrection(currentOffset: number, wantedOffset: number): number {
	return Math.round(currentOffset - wantedOffset);
}

export interface HeldScroll {
	/** Release early (new hold, unmount, session switch). Idempotent. */
	stop(): void;
}

export interface HoldOptions {
	now?: () => number;
	/** Called after every frame that actually moved the scroller, so the caller
	 *  can mark the write as its own rather than the reader's. */
	onCorrect?: () => void;
	/** The hold took ownership of the viewport. */
	onStart?: () => void;
	/** The hold released it — after {@link HOLD_MS}, or on `stop()`. */
	onStop?: () => void;
}

/**
 * Keep a row at its current viewport offset for {@link HOLD_MS}.
 *
 * `scroller` must be the element that actually scrolls. `locate` resolves the
 * row on every frame, because a disclosure re-render can REPLACE the clicked
 * element: holding a detached node measures 0×0 and would slam the scroller to
 * the top, while giving up leaves the reader to the jump the hold exists to
 * prevent. The caller supplies the same lookup it uses for its own state, so
 * the hold keeps following the row the reader is looking at.
 *
 * Corrections run in the frame callback, i.e. after layout and before paint, so
 * a row carried away by an expanding track is put back without a visible jump.
 *
 * `onStart`/`onStop` are always paired: a caller that suspends the bottom pin
 * while `onStart` is in effect gets `onStop` exactly once, whether the hold ran
 * its full window or was stopped early.
 */
export function holdRowPosition(
	scroller: HTMLElement,
	locate: () => HTMLElement | null,
	options: HoldOptions = {},
): HeldScroll {
	const now = options.now ?? Date.now;
	const start = locate();
	if (start === null) return { stop: () => {} };
	// The offset is measured against the SCROLLER's own box, not the viewport:
	// the transcript can sit under sticky chrome or inside a shifted pane, and an
	// absolute screen Y would then hold the row at the wrong place (and drift if
	// the shell moves).
	const offsetOf = (node: HTMLElement): number =>
		node.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
	const wantedOffset = offsetOf(start);
	const until = now() + HOLD_MS;
	let frame = 0;
	let stopped = false;

	const release = (): void => {
		if (stopped) return;
		stopped = true;
		window.cancelAnimationFrame(frame);
		options.onStop?.();
	};

	const step = (): void => {
		if (stopped) return;
		if (now() >= until) {
			release();
			return;
		}
		// Re-resolve the row every frame: a disclosure re-render can replace the
		// clicked element, and a detached node measures 0×0 at (0,0) — correcting
		// against that slams the scroller to the top (measured: 1277 → 0).
		const current = locate();
		if (current === null) {
			release();
			return;
		}
		const delta = holdCorrection(offsetOf(current), wantedOffset);
		if (delta !== 0) {
			scroller.scrollTop += delta;
			options.onCorrect?.();
		}
		frame = window.requestAnimationFrame(step);
	};
	options.onStart?.();
	// The first correction lands on the next frame: on the click's own commit the
	// track has not grown yet, so measuring now would only capture the
	// pre-animation position.
	frame = window.requestAnimationFrame(step);

	return { stop: release };
}
