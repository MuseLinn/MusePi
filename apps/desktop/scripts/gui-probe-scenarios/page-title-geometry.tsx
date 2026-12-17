/**
 * Every first-class page's title row must start on the SAME line.
 *
 * Each destination is its own component with its own root element, so the
 * "page inset" used to be re-decided per page: the task center's root added
 * 20px around a header that already carried 18px (title at 38), the board added
 * 24 (title at 42), the capability center 20, the PR board 18 + `px-4` on the
 * body. This scenario renders each page at the same width and reads where the
 * back control (nested board view only), the title and the first body region
 * land. First-class pages carry no back button, so their titles start at the
 * shared page inset instead of being pushed right by a removed control.
 */
import type { ReactNode } from "react";
import { BoardPage } from "../../src/plugins/board-page/BoardPage";
import { PrBoardPage } from "../../src/plugins/pr-board/PrBoardPage";
import { ScheduledTasksPage } from "../../src/plugins/scheduled-tasks/ScheduledTasksPage";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readBox } from "../gui-probe-helpers";

const page = (node: ReactNode) => (
	<div className="gui-main" style={{ width: 1180, height: 760 }}>
		<div className="gui-page-card flex min-h-0 flex-1 flex-col" style={{ width: 1180, height: 760 }}>
			{node}
		</div>
	</div>
);

const geometry = (body: ParentNode) => {
	const back = readBox(body.querySelector(".gui-workspace-header-back"));
	const icon = readBox(body.querySelector(".gui-workspace-header-icon"));
	const title = readBox(body.querySelector(".gui-workspace-header-title"));
	const copy = readBox(body.querySelector(".gui-workspace-header-copy"));
	return {
		back,
		icon,
		title,
		copy,
		// The number that was different on every page: the title's left edge.
		titleLeft: title?.left ?? null,
		titleTop: title?.top ?? null,
	};
};

const scenarios = {
	"page-task-center": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			await mount(page(<ScheduledTasksPage onBack={() => {}} />), root);
		},
		async measure(body: ParentNode) {
			// The view switch is the shared sliding Segmented now.
			const tabs = readBox(body.querySelector(".gui-seg"));
			const firstTab = readBox(body.querySelector(".gui-seg-item"));
			const tabStyle = body.querySelector<HTMLElement>(".gui-seg-item");
			const style = tabStyle ? getComputedStyle(tabStyle) : null;
			const boxes = geometry(body);
			return {
				...boxes,
				primary: readBox(body.querySelector(".gui-scheduled-empty")),
				tabs,
				firstTab,
				// The tab row starts on the header's copy block, i.e. directly under
				// the icon that leads the title row — the same vertical line the
				// title block itself starts on.
				tabsMatchTitleBlock: tabs && boxes.copy ? tabs.left === boxes.copy.left : false,
				tabDisplay: style?.display ?? null,
				tabHeight: firstTab?.h ?? null,
			};
		},
		expect: {
			// One page inset for every destination: `--gui-page-inset` (20) plus
			// the card gutter (8) plus the header's own 55px lead (icon + gap).
			// No back button: first-class pages own the whole surface.
			titleLeft: 83,
			titleTop: 46,
			tabsMatchTitleBlock: true,
			// A flex item's `inline-flex` computes to `flex`; the row layout is
			// what matters, and a stacked tab would have measured ~56px tall.
			tabDisplay: "flex",
			// Compact Segmented item: 12px * 1.4 line + 2 * 3px padding.
			tabHeight: 23,
		},
	},
	"page-board": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			await mount(page(<BoardPage onBack={() => {}} />), root);
		},
		async measure(body: ParentNode) {
			return { ...geometry(body), primary: readBox(body.querySelector(".gui-board-home-grid")) };
		},
		expect: { titleLeft: 83, titleTop: 46 },
	},
	"page-pr-board": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			await mount(page(<PrBoardPage rpc={null} onBack={() => {}} />), root);
		},
		async measure(body: ParentNode) {
			return { ...geometry(body), primary: readBox(body.querySelector(".gui-prboard-body")) };
		},
		expect: { titleLeft: 83, titleTop: 46 },
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
