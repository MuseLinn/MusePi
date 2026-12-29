import "./ScrollEdgeBlur.css";
import type { ReactNode } from "react";

export interface ScrollEdgeBlurProps {
	/** Which edge of the scroll frame the band anchors to. */
	edge: "top" | "end";
	/** Opt out of `.gui-scroll-frame:has()` reveal so the owning page drives display and offset. */
	overlay?: boolean;
	/**
	 * Render 5 self-masked graduated blur layers (`1 → 2.5 → 5 → 9 → 14px`)
	 * inside an unmasked wrapper with zero tint wash. In Chromium 145+ /
	 * Electron 45+, putting `mask-image` on a parent creates a Backdrop Root
	 * that suppresses child `backdrop-filter`; pairing `backdrop-filter` and
	 * `mask-image` per layer delivers continuous blur with exact `ΔRGB = 0`
	 * against translucent card surfaces above or below the scroller.
	 *
	 * Customize reach with CSS custom properties:
	 * - `--edge-blur-solid` (default `0px`, e.g. sticky toolbar height)
	 * - `--edge-blur-tail` (default `44px`, feather distance beyond solid zone)
	 */
	progressive?: boolean;
}

/**
 * Progressive-blur scroll edge (one band).
 *
 * Render it as a SIBLING of the scroller inside a `.gui-scroll-frame`: the
 * frame's `:has()` rules read the scroller's own `data-top-scroll` /
 * `data-bottom-scroll` (useScrollShadow) and reveal the band. A band inside
 * the scroller would align to its padding edge and stop at the content box,
 * which leaves a sharp strip and a vertical seam on padded panes.
 */
export function ScrollEdgeBlur({ edge, overlay, progressive = false }: ScrollEdgeBlurProps): ReactNode {
	return (
		<div
			className={`gui-edge-blur gui-edge-blur--${edge}${overlay ? " gui-edge-blur--overlay" : ""}${progressive ? " gui-edge-blur--progressive" : ""}`}
			aria-hidden="true"
		>
			<span className="gui-edge-blur-tint" />
			{progressive ? (
				<>
					<span className="gui-edge-blur-layer gui-edge-blur-layer--p1" />
					<span className="gui-edge-blur-layer gui-edge-blur-layer--p2" />
					<span className="gui-edge-blur-layer gui-edge-blur-layer--p3" />
					<span className="gui-edge-blur-layer gui-edge-blur-layer--p4" />
					<span className="gui-edge-blur-layer gui-edge-blur-layer--p5" />
				</>
			) : (
				<span className="gui-edge-blur-layer" />
			)}
		</div>
	);
}
