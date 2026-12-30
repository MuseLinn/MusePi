import { RailTooltip } from "@musepi/client-ui-primitives/src/client/RailTooltip";
/**
 * The right panel's collapse hint: action label plus the live keycaps, on one
 * line. Rendered through the real `RailTooltip`, so the screenshot shows the
 * shipped surface and the measurement shows the keycap row.
 */
import { type ReactNode, useState } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

function Hint(): ReactNode {
	const [anchor, setAnchor] = useState<HTMLElement | null>(null);
	return (
		<div className="gui-right-rail" style={{ marginLeft: "auto", marginTop: 60 }}>
			<button type="button" ref={el => setAnchor(el)} className="gui-right-rail-btn" aria-label="收起右侧面板">
				<span aria-hidden="true">◧</span>
			</button>
			<RailTooltip anchor={anchor} label="收起右侧面板" keys={["Ctrl", "E"]} suppressed={false} />
		</div>
	);
}

const scenarios = {
	"collapse-hint": {
		capture: ".gui-rail-tooltip",
		async render(root: HTMLElement) {
			await mount(<Hint />, root);
			// The hint has a deliberate show delay; let it elapse.
			await sleep(400);
		},
		async measure(body: ParentNode) {
			const tip = body.querySelector<HTMLElement>(".gui-rail-tooltip");
			const keys = [...body.querySelectorAll<HTMLElement>(".gui-rail-tooltip-keys .gui-shortcut-key")];
			return {
				elements: {
					result: {
						visible: tip ? getComputedStyle(tip).opacity === "1" : false,
						label: tip?.querySelector(".gui-rail-tooltip-label")?.textContent ?? null,
						keycaps: keys.map(key => key.textContent).join(","),
						// One line: label and chips share a row.
						rowDisplay: tip?.querySelector(".gui-rail-tooltip-row")
							? getComputedStyle(tip.querySelector(".gui-rail-tooltip-row") as HTMLElement).display
							: null,
					},
				},
			};
		},
		expect: {
			result: {
				visible: true,
				label: "收起右侧面板",
				keycaps: "Ctrl,E",
				rowDisplay: "flex",
			},
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
