/**
 * Geometry proof for the reported "extra rectangular border inside the rounded
 * inner card": the frost layer must reach the card's own border box on all four
 * sides, with the card's own radius.
 *
 * The card is a CONCENTRIC hairline now (the tray above it is the glass pane),
 * so it consumes no pane token — the gap and radius assertions are what still
 * carry this proof.
 */
import { ensureLiquidGlass } from "@musepi/client-core";
import type { CSSProperties } from "react";
import { ComposerFrame } from "@musepi/client-core/src/lib/composer-frame";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

const chips = (
	<div className="gui-project-row flex w-full min-w-0 items-center gap-1.5">
		<button type="button" className="gui-project-chip">
			<span>MusePi</span>
		</button>
	</div>
);

export default {
	"composer-frost-box": {
		capture: ".gui-composer",
		async render(root) {
			ensureLiquidGlass();
			await mount(
				<div
					className="gui-composer"
					style={{ width: 680, margin: "88px auto 24px", paddingTop: 72, "--radius-xl": "12px" } as CSSProperties}
				>
					<ComposerFrame
						hero
						heroActive={false}
						shellHeader={chips}
						attachments={[]}
						onRemoveAttachment={() => {}}
						onEditSketch={() => {}}
						textLength={0}
						footerLeft={<span>l</span>}
						footerRight={<span>r</span>}
					>
						<textarea readOnly placeholder="描述你想完成的任务..." rows={2} />
					</ComposerFrame>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 400));
		},
		async measure(body) {
			const frame = body.querySelector<HTMLElement>(".gui-composer-frame");
			const frost = body.querySelector<HTMLElement>(".gui-composer-frost");
			const canvas = body.querySelector<HTMLCanvasElement>(".gui-composer-frost-canvas");
			if (!frame || !frost || !canvas) throw new Error("composer layers missing");

			const f = frame.getBoundingClientRect();
			const r = frost.getBoundingClientRect();
			const cs = getComputedStyle(frost);
			const fcs = getComputedStyle(frame);
			return {
				elements: {
					frame: {
						box: { w: Math.round(f.width), h: Math.round(f.height) },
						overflow: fcs.overflow,
						// The card is a child of the tray's pane, so it must not claim the
						// class (a nested refractor bends the tray's own fill only).
						isPane: frame.classList.contains("gui-liquid-glass"),
					},
					frost: {
						inset: cs.inset,
						radius: cs.borderTopLeftRadius,
						// 0 means the frost reaches the card's visible edge.
						gapLeft: { count: Math.round(r.left - f.left) },
						gapTop: { count: Math.round(r.top - f.top) },
						gapRight: { count: Math.round(f.right - r.right) },
						gapBottom: { count: Math.round(f.bottom - r.bottom) },
					},
				},
				canvasBitmap: `${canvas.width}x${canvas.height}`,
				canvasCss: `${canvas.clientWidth}x${canvas.clientHeight}`,
			} as Record<string, unknown>;
		},
		expect: {
			frame: {
				overflow: "hidden",
				isPane: false,
			},
			frost: {
				// The frost must reach the card's own painted outline on all four
				// sides. A 1px CSS border on the frame pushed the layer inward and
				// left this ring exposed as a rectangle inside the rounded card.
				gapLeft: { count: 0 },
				gapTop: { count: 0 },
				gapRight: { count: 0 },
				gapBottom: { count: 0 },
				radius: "12px",
			},
		},
	},
} satisfies Record<string, GuiScenario>;
