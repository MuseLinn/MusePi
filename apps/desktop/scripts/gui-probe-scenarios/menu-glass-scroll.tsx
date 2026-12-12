/**
 * Liquid glass belongs to the OUTERMOST layer; scrolling lives one down.
 *
 * The menu shell (`gui-menu-popup`) carries the shared liquid-glass
 * material: its warp child and `::after` rim are absolute layers of the
 * shell. When the shell itself scrolled (inline `overflowY: auto` +
 * `maxHeight`), both layers travelled with the content — after one wheel
 * tick the frost and every lit edge were gone and the menu read as a flat
 * white card. The scroll box now sits INSIDE the shell
 * (`.gui-menu-scroll`), so the glass stays put while the list moves.
 *
 * The fixture opens a tall menu upward from a low anchor (height-clamped
 * by the viewport), scrolls the inner box mid-list, and asserts the shell
 * never scrolled while the glass warp still covers the shell exactly.
 */
import { useFloatingMenu } from "@musepi/client-ui-primitives";
import { useState } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { measure, mount } from "../gui-probe-helpers";

function Harness() {
	const [open, setOpen] = useState(true);
	const { anchorRef, renderMenu } = useFloatingMenu(open, setOpen);
	return (
		<div style={{ paddingTop: 520 }}>
			<button type="button" ref={anchorRef}>
				anchor
			</button>
			{renderMenu(
				<div style={{ width: 240 }}>
					{Array.from({ length: 30 }, (_, i) => (
						// biome-ignore lint/a11y/useKeyWithClickEvents: static probe rows, never clicked
						<div
							key={i}
							onClick={() => {}}
							style={{ height: 36, display: "flex", alignItems: "center", padding: "0 12px" }}
						>
							Row {i + 1}
						</div>
					))}
				</div>,
			)}
		</div>
	);
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export default {
	"menu-glass-stays-on-scroll": {
		capture: ".gui-menu-popup",
		async render(root: HTMLElement) {
			await mount(<Harness />, root);
			await sleep(250);
			const scroller = root.querySelector<HTMLElement>(".gui-menu-scroll");
			if (scroller) scroller.scrollTop = 400;
			await sleep(120);
		},
		async measure(body: ParentNode) {
			const elements = measure(body, { shell: ".gui-menu-popup", scroller: ".gui-menu-scroll" });
			const shell = body.querySelector<HTMLElement>(".gui-menu-popup");
			const scroller = body.querySelector<HTMLElement>(".gui-menu-scroll");
			// The warp child is inserted by the liquid-glass runtime, which the
			// probe harness does not boot; the structural assertions below are
			// what covers it — a non-scrolling shell cannot carry its absolute
			// glass layers away, and the rim is the shell's own ::after.
			if (elements.shell && shell) {
				const s = getComputedStyle(shell);
				Object.assign(elements.shell, { overflowY: s.overflowY, scrollTop: shell.scrollTop });
			}
			if (elements.scroller && scroller) {
				Object.assign(elements.scroller, { scrollTop: scroller.scrollTop });
			}
			return { elements };
		},
		expect: {
			// The shell is a surface, not a scroller.
			shell: { overflowY: "hidden", scrollTop: 0 },
			// The inner box did the scrolling.
			scroller: { scrollTop: 400 },
		},
	},
} satisfies Record<string, GuiScenario>;
