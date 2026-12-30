/**
 * The left panels' search row must line up with the primary action above it.
 *
 * The two share `.gui-side-panel-head`, which owns the pane's inset as padding.
 * The search field is ALSO a direct child of the pane in the bot lane, where it
 * needs that inset as a margin — so an unscoped margin applied inside the head
 * as well and pushed the field right by the inset and up by its own bottom
 * margin. Reading the JSX cannot tell the two apart (identical class names), so
 * the assertion is the measured left edge of each row.
 */
import type { CSSProperties, ReactNode } from "react";
import { CapabilitySidePanel } from "../../src/plugins/capability-panel/CapabilitySidePanel";
import { ScheduledTasksPanel } from "../../src/plugins/scheduled-panel/ScheduledTasksPanel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readBox } from "../gui-probe-helpers";

const PANE_W = 256;

const keeper = (panel: ReactNode) => (
	<div className="gui-main" style={{ width: 900, height: 620 }}>
		<div
			className="gui-side-keeper"
			data-panel="scheduled"
			style={{ "--gui-side-w": `${PANE_W}px` } as CSSProperties}
		>
			{panel}
		</div>
	</div>
);

const rows = (body: ParentNode) => ({
	primary: readBox(body.querySelector(".gui-side-panel-primary")),
	search: readBox(body.querySelector(".gui-side-panel-search")),
	head: readBox(body.querySelector(".gui-side-panel-head")),
	pane: readBox(body.querySelector(".gui-pane-side")),
});

const scenarios = {
	"capability-search-align": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(keeper(<CapabilitySidePanel width={PANE_W} collapsed={false} />), root);
		},
		async measure(body: ParentNode) {
			const boxes = rows(body);
			return {
				...boxes,
				// Both rows start on the same x, and the search starts below the
				// primary's bottom edge (the head's gap), never above it.
				searchMatchesPrimaryLeft: boxes.search && boxes.primary ? boxes.search.left === boxes.primary.left : false,
				searchGap: boxes.search && boxes.primary ? boxes.search.top - (boxes.primary.top + boxes.primary.h) : null,
			};
		},
		expect: {
			searchMatchesPrimaryLeft: true,
		},
	},
	"scheduled-search-align": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(keeper(<ScheduledTasksPanel width={PANE_W} collapsed={false} />), root);
		},
		async measure(body: ParentNode) {
			const boxes = rows(body);
			return {
				...boxes,
				searchMatchesPrimaryLeft: boxes.search && boxes.primary ? boxes.search.left === boxes.primary.left : false,
				searchGap: boxes.search && boxes.primary ? boxes.search.top - (boxes.primary.top + boxes.primary.h) : null,
			};
		},
		expect: {
			searchMatchesPrimaryLeft: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
