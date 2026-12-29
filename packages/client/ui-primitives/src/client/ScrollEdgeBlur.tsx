import type { ReactNode } from "react";

/**
 * Progressive-blur scroll edge (one band).
 *
 * Render it as a SIBLING of the scroller inside a `.gui-scroll-frame`: the
 * frame's `:has()` rules read the scroller's own `data-top-scroll` /
 * `data-bottom-scroll` (useScrollShadow) and reveal the band. A band inside
 * the scroller would align to its padding edge and stop at the content box,
 * which leaves a sharp strip and a vertical seam on padded panes.
 *
 * `overlay` is for a page that owns its edge flags and positions the band
 * itself (capability center, whose top band tracks the sticky tool row).
 *
 * `progressive` renders 5 self-masked graduated blur layers inside an
 * unmasked band wrapper — in Chromium 145+ / Electron 45+, putting
 * `mask-image` on a parent creates a Backdrop Root that suppresses child
 * `backdrop-filter`, whereas pairing `backdrop-filter` and `mask-image` on
 * each individual layer produces a continuous progressive blur.
 */
export function ScrollEdgeBlur({
	edge,
	overlay,
	progressive = false,
}: {
	edge: "top" | "end";
	overlay?: boolean;
	progressive?: boolean;
}): ReactNode {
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
