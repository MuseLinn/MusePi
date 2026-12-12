/**
 * Behaviour proof for the corner-frost grow/recede curve.
 *
 * The composer's text length is driven 0 → 160 → 0 the way typing and deleting
 * do, and the layer's OWN painted progress is sampled every frame.
 *
 * One animation is a curve: monotone in each direction, with per-frame steps a
 * 180ms ease can physically produce, and it turns around at most where the text
 * length turns around. The bug this guards was structural: the effect listed the
 * derived target in its dependencies, so every keystroke tore the loop down and
 * restarted it from a stale value — the smooth curve and a second, jumping one
 * ran side by side. A restart shows up here as a large per-frame step or as a
 * reversal while the text length is still moving the same way.
 */
import { ensureLiquidGlass } from "@musepi/client-core";
import type { CSSProperties } from "react";
import { useEffect, useState } from "react";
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

function Harness(): React.ReactElement {
	const [textLength, setTextLength] = useState(0);
	useEffect(() => {
		let current = 0;
		let direction = 1;
		const tick = window.setInterval(() => {
			current += direction * 2;
			if (current >= 16) {
				current = 16;
				direction = -1;
			}
			if (current <= 0) {
				current = 0;
				direction = 1;
			}
			setTextLength(current);
		}, 120);
		return () => window.clearInterval(tick);
	}, []);
	return (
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
				textLength={textLength}
				footerLeft={<span>l</span>}
				footerRight={<span>r</span>}
			>
				<textarea readOnly rows={2} />
			</ComposerFrame>
		</div>
	);
}

export default {
	"composer-frost-motion": {
		capture: ".gui-composer",
		async render(root) {
			ensureLiquidGlass();
			await mount(<Harness />, root);
			// Let the drive reach the middle of a recede before sampling.
			await new Promise(resolve => setTimeout(resolve, 1400));
		},
		async measure(body) {
			const progress: number[] = [];
			const targets: number[] = [];
			for (let i = 0; i < 70; i += 1) {
				const layer = body.querySelector<HTMLElement>(".gui-composer-frost");
				progress.push(Number(layer?.dataset.frostProgress ?? "-1"));
				targets.push(Number(layer?.dataset.frostTarget ?? "-1"));
				await new Promise(resolve => setTimeout(resolve, 16));
			}
			let maxJump = 0;
			let reversals = 0;
			let lastDir = 0;
			for (let i = 1; i < progress.length; i += 1) {
				const d = progress[i]! - progress[i - 1]!;
				maxJump = Math.max(maxJump, Math.abs(d));
				const dir = Math.sign(d);
				if (dir !== 0 && lastDir !== 0 && dir !== lastDir) reversals += 1;
				if (dir !== 0) lastDir = dir;
			}
			return {
				elements: {
					// Exactly one layer: two canvases stacked on one card read as two
					// animations fighting for the same pixels.
					frostLayers: { count: body.querySelectorAll(".gui-composer-frost").length },
					snowLayers: { count: body.querySelectorAll(".gui-composer-snow-canvas").length },
				},
				maxJump: Number(maxJump.toFixed(3)),
				reversals,
				progress: progress.slice(0, 30).map(v => Number(v.toFixed(2))),
				targets: targets.slice(0, 30).map(v => Number(v.toFixed(2))),
			} as Record<string, unknown>;
		},
		expect: {
			// ONE canvas owns the corners. A second one (welcome mock, plugin mount)
			// overlays a second curve on the same card.
			frostLayers: { count: 1 },
			snowLayers: { count: 1 },
			// A per-frame step above this is not a 180ms ease: it is a restart.
			maxJump: { max: 0.08 },
		},
	},
} satisfies Record<string, GuiScenario>;
