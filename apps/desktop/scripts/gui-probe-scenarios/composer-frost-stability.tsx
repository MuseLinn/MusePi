/**
 * Behaviour proof for the corner-frost LAYER's own lifecycle.
 *
 * Two things had to be true for the reported "smooth animation plus a jumping
 * one" to be impossible:
 *
 *  1. ONE layer owns the corners. A second canvas (welcome mock, plugin mount,
 *     double render) draws a second curve over the same pixels.
 *  2. An idle card does not reallocate its bitmap. Assigning `canvas.width` /
 *     `canvas.height` CLEARS the bitmap, so a paint that reallocates every frame
 *     blinks the surface between the clear and the redraw — the smooth value
 *     curve stays smooth while the visible ink jumps.
 *  3. The dendritic glyph is one fixed shape that is only scaled. Re-rolling it
 *     per frame changes the branches under the curve.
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
	"composer-frost-stability": {
		capture: ".gui-composer",
		async render(root) {
			ensureLiquidGlass();
			await mount(
				<div
					className="gui-composer"
					style={{ width: 680, margin: "40px auto 24px", "--radius-xl": "12px" } as CSSProperties}
				>
					<ComposerFrame
						hero
						heroActive={false}
						shellHeader={chips}
						attachments={[]}
						onRemoveAttachment={() => {}}
						onEditSketch={() => {}}
						// Settled at a mid value: the curve has stopped, so any change in
						// the shape or the bitmap is the layer fighting itself.
						textLength={80}
						footerLeft={<span>l</span>}
						footerRight={<span>r</span>}
					>
						<textarea readOnly rows={2} />
					</ComposerFrame>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 1600));
		},
		async measure(body) {
			const host = body.querySelector<HTMLElement>(".gui-composer-frost");
			const canvas = body.querySelector<HTMLCanvasElement>(".gui-composer-frost-canvas");
			if (!host || !canvas) throw new Error("frost layer missing");
			const ctx = canvas.getContext("2d");
			if (!ctx) throw new Error("no 2d context");

			const reallocsAtSettle = Number(host.dataset.frostReallocs ?? "0");
			const shapes: string[] = [];
			for (let i = 0; i < 16; i += 1) {
				shapes.push(host.dataset.frostGlyph ?? "-");
				await new Promise(resolve => setTimeout(resolve, 22));
			}
			const uniqueShapes = [...new Set(shapes)];

			return {
				elements: {
					frostLayers: { count: body.querySelectorAll(".gui-composer-frost").length },
					snowLayers: { count: body.querySelectorAll(".gui-composer-snow-canvas").length },
				},
				glyphFingerprint: uniqueShapes[0] ?? "-",
				shapeChanges: uniqueShapes.length - 1,
				// Reallocations while the card sat idle: each one clears the canvas.
				idleReallocs: Number(host.dataset.frostReallocs ?? "0") - reallocsAtSettle,
			} as Record<string, unknown>;
		},
		expect: {
			// ONE canvas owns the corners; a second one overlays a second curve.
			frostLayers: { count: 1 },
			snowLayers: { count: 1 },
			// Idle means idle: one settled glyph, one bitmap.
			shapeChanges: { max: 0 },
			idleReallocs: { max: 0 },
		},
	},
} satisfies Record<string, GuiScenario>;
