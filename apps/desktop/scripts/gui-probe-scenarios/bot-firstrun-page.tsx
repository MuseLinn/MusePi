/**
 * The lane's first run, as the PAGE it now is.
 *
 * The reference's first-run screen lives in the main column: a mark, one
 * sentence about what a bot is, the primary action, then a quieter route. The
 * panel keeps a line pointing here. This probe measures the page because a
 * centred block in a 260px column is a different design, not a smaller one.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";
import { BotLaneFirstRun } from "../../src/components/BotLaneFirstRun";

const page = (
	<div
		style={{ width: 900, height: 620, display: "flex", background: "var(--color-background)" } as CSSProperties}
	>
		<BotLaneFirstRun rpc={{ request: async () => [] } as never} onCreated={() => {}} />
	</div>
);

export default {
	"bot-firstrun-page": {
		capture: "div",
		async render(root: HTMLElement) {
			await mount(page, root);
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(body: ParentNode) {
			const page = body.querySelector<HTMLElement>(".gui-bot-firstrun");
			const mark = body.querySelector<HTMLElement>(".gui-bot-firstrun-mark");
			const action = body.querySelector<HTMLElement>("[data-bot-firstrun-action='create']");
			const pageBox = page?.getBoundingClientRect();
			const titleBox = body.querySelector<HTMLElement>(".gui-bot-firstrun-title")?.getBoundingClientRect();
			// Centred on the COLUMN's centre line: this is a page, so its block
			// sits in the middle of the surface rather than at the top edge.
			const centred =
				pageBox && titleBox
					? Math.abs((titleBox.left + titleBox.right) / 2 - (pageBox.left + pageBox.right) / 2) < 6
					: false;
			return {
				elements: { page: readElement(page), mark: readElement(mark), action: readElement(action) },
				hasMark: mark !== null && (mark.getBoundingClientRect().width ?? 0) >= 60,
				centred,
				// The headline is a page headline, not a panel label.
				titleSize: Number.parseFloat(getComputedStyle(body.querySelector<HTMLElement>(".gui-bot-firstrun-title")!).fontSize),
				actionIsReachable: (action?.getBoundingClientRect().height ?? 0) >= 28,
			};
		},
		expect: {
			hasMark: true,
			centred: true,
			actionIsReachable: true,
		},
	},
} satisfies Record<string, GuiScenario>;
