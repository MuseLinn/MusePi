/**
 * Capsule-mode window frame math (W526).
 *
 * In capsule styles the pet window shrink-wraps the visible pill instead of
 * keeping the classic 320×290 transparent box. The renderer measures the
 * visible boxes in CSS px and reports the desired window size; the main
 * process keeps the window's bottom-center anchored while resizing. This
 * module is pure so both the measurement and the anchoring can be unit
 * tested without Electron.
 */

/** Transparent breathing room around the visible capsule content (CSS px):
 *  enough for the pill's drop shadow and focus ring, never a blank panel. */
export const PET_CAPSULE_WINDOW_PAD = { x: 12, top: 10, bottom: 10 } as const;

interface CapsuleBox {
	left: number;
	top: number;
	right: number;
	bottom: number;
	width: number;
	height: number;
}

export interface CapsuleWindowMeasure {
	/** The resting pill (always present). */
	pill: CapsuleBox;
	/** Quick bar / composer below the pill, only while expanded. */
	quickbar?: CapsuleBox | null;
	/** Unread badge riding the pill's corner while expanded. */
	badge?: CapsuleBox | null;
}

/**
 * Desired window size for a capsule frame.
 *
 * The layout centers the pill in the window, so horizontal margins are
 * symmetric around the pill's center (a badge overhanging one side pushes
 * both sides out); vertical size is the visible content's height plus the
 * fixed top/bottom padding. Returns null until the pill has a laid-out size.
 */
export function capsuleWindowSize(measure: CapsuleWindowMeasure): { width: number; height: number } | null {
	const { pill } = measure;
	if (!(pill.width > 0) || !(pill.height > 0)) return null;
	const boxes: CapsuleBox[] = [pill];
	for (const extra of [measure.quickbar, measure.badge]) {
		if (extra && extra.width > 0 && extra.height > 1) boxes.push(extra);
	}
	let left = pill.left;
	let right = pill.right;
	let top = pill.top;
	let bottom = pill.bottom;
	for (const box of boxes) {
		left = Math.min(left, box.left);
		right = Math.max(right, box.right);
		top = Math.min(top, box.top);
		bottom = Math.max(bottom, box.bottom);
	}
	const centerX = pill.left + pill.width / 2;
	const half = Math.max(centerX - left, right - centerX);
	return {
		width: Math.ceil(half * 2 + PET_CAPSULE_WINDOW_PAD.x * 2),
		height: Math.ceil(bottom - top + PET_CAPSULE_WINDOW_PAD.top + PET_CAPSULE_WINDOW_PAD.bottom),
	};
}
