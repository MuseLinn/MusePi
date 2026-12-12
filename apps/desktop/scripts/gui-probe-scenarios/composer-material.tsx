/**
 * Read the composer's real geometry + material off the rendered card and print
 * it, so a claim about the border can be checked against numbers rather than a
 * downscaled screenshot. Left as a scenario (not a scratch script) because the
 * numbers are the evidence for this change.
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
	"composer-material": {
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
			await new Promise(resolve => setTimeout(resolve, 500));
		},
		async measure(body) {
			const frame = body.querySelector<HTMLElement>(".gui-composer-frame");
			const chip = body.querySelector<HTMLElement>(".gui-project-chip");
			if (!frame || !chip) throw new Error("composer or chip missing");
			const fs = getComputedStyle(frame);
			const cs = getComputedStyle(chip);
			const fsAfter = getComputedStyle(frame, "::after");
			return {
				elements: {
					frame: {
						radius: fs.borderTopLeftRadius,
						// The card's edge is a single concentric inset shadow, never a
						// CSS border or liquid-glass ::after band that draws sharp corner lines.
						borderWidth: fs.borderTopWidth,
						hasAfterContent: fsAfter.content !== "none",
						hasInsetShadow: fs.boxShadow !== "none",
					},
					chip: {
						radius: cs.borderTopLeftRadius,
						borderWidth: cs.borderTopWidth,
						height: Math.round(chip.getBoundingClientRect().height),
					},
				},
			} as Record<string, unknown>;
		},
		expect: {
			frame: {
				radius: "12px",
				borderWidth: "0px",
				hasAfterContent: false,
				hasInsetShadow: true,
			},
			chip: {
				// Full pill, never a square box around it.
				radius: "9999px",
				borderWidth: "0px",
			},
		},
	},
} satisfies Record<string, GuiScenario>;
