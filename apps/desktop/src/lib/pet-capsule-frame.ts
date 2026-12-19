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

/**
 * Transparent breathing room around the visible capsule content (CSS px),
 * sized to the real paint extents, not just the pill's border box:
 *  - pill shadow (dark `0 8px 24px`, light `0 8px 22px`) plus the expanded
 *    1px accent hairline reaches ~24px sideways, ~32px below, ~16px above;
 *  - quick bar / badge / menu shadows (`0 4px 12px`, menu `0 8px 24px`) and
 *    the expanded accent ring add a few more pixels.
 * W568 keeps these values aligned with the `--pet-capsule-pad-*` CSS vars on
 * `.pet-window--capsule` so the transparent window never clips its shadow.
 */
export const PET_CAPSULE_WINDOW_PAD = { x: 36, top: 32, bottom: 44 } as const;

/**
 * W573: layout boxes live in a fractional viewport (Windows DPI scaling can
 * make `100vh` 201.143 for a 200px window). Subtracting two bottom-anchored
 * edges can then be 123.00000000000003 for an integer 123px stage. A plain
 * `Math.ceil` turns that noise into +1px, the window resizes, the viewport
 * rounds to the other side and the next measurement returns the old size —
 * an endless 1px height/bottom jitter loop. Quantize with a sub-millipixel
 * tolerance so real fractional extents still round up while float noise does
 * not.
 */
const SIZE_EPSILON = 1e-3;

function ceilSize(value: number): number {
	return Math.ceil(value - SIZE_EPSILON);
}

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
	/** Reserved quick-bar slot below the pill (present at rest too, W568). */
	quickbar?: CapsuleBox | null;
	/** Unread badge riding the pill's corner while expanded. */
	badge?: CapsuleBox | null;
	/** Open add menu / popover extending above or beside the quick bar. */
	popover?: CapsuleBox | null;
}

/**
 * Desired window size for a capsule frame.
 *
 * The layout centers the pill in the window, so horizontal margins are
 * symmetric around the pill's center (a badge overhanging one side pushes
 * both sides out); vertical size is the visible content's height plus the
 * fixed top/bottom padding. The resting quick-bar slot is already included
 * by the caller so hover expansion does not resize the window or lift the
 * pill. Returns null until the pill has a laid-out size.
 */
export function capsuleWindowSize(measure: CapsuleWindowMeasure): { width: number; height: number } | null {
	const { pill } = measure;
	if (!(pill.width > 0) || !(pill.height > 0)) return null;
	const boxes: CapsuleBox[] = [pill];
	for (const extra of [measure.quickbar, measure.badge, measure.popover]) {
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
		width: ceilSize(half * 2 + PET_CAPSULE_WINDOW_PAD.x * 2),
		height: ceilSize(bottom - top + PET_CAPSULE_WINDOW_PAD.top + PET_CAPSULE_WINDOW_PAD.bottom),
	};
}
