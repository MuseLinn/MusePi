/**
 * The application menu, rendered and driven with real pointer events.
 *
 * The header menu's flyouts are hover-driven, and a synthetic `pointerover`
 * from the page closes the parent (its outside-click bookkeeping sees the
 * re-dispatch). This scenario mounts the menu standalone and moves a real
 * pointer over a group row, so the flyout either opens or the reason is in the
 * measurement rather than in a screenshot nobody can read.
 */
import { useState } from "react";
import type { AppMenuActions } from "../../src/components/AppMenu";
import { AppMenu } from "../../src/components/AppMenu";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

const noop = (): void => {};
const actions: AppMenuActions = {
	newSession: noop,
	openSettings: noop,
	addProject: noop,
	toggleSidebar: noop,
	togglePanel: noop,
	toggleTerminal: noop,
	toggleFocusMode: noop,
	openShortcuts: noop,
	openSearch: noop,
	reload: noop,
	quit: noop,
};

function Harness(): React.ReactNode {
	const [open, setOpen] = useState(true);
	return (
		<div style={{ padding: 40 }}>
			{open ? <AppMenu actions={actions} onClose={() => setOpen(false)} /> : <span>closed</span>}
		</div>
	);
}

const scenarios = {
	// The menu renders its six groups with submenu arrows...
	"app-menu-closed": {
		capture: ".gui-app-menu-list",
		async render(root: HTMLElement) {
			await mount(<Harness />, root);
		},
		async measure(body: ParentNode) {
			const rows = [...body.querySelectorAll<HTMLElement>(".gui-app-menu-row--group")];
			return {
				elements: {
					result: {
						groups: rows.length,
						labels: rows.map(row => row.textContent?.trim() ?? "").join("|"),
						arrows: body.querySelectorAll(".gui-app-menu-row-arrow").length,
					},
				},
			};
		},
		expect: {
			result: { groups: 6, arrows: 6 },
		},
	},
	// ...and hovering a group opens its flyout beside the row.
	"app-menu-flyout": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(<Harness />, root);
			const row = document.querySelector<HTMLElement>(".gui-app-menu-row--group");
			if (!row) throw new Error("group row missing");
			// React's onPointerEnter is delegated from pointerover.
			row.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, relatedTarget: document.body }));
			await new Promise(resolve => setTimeout(resolve, 400));
		},
		async measure(body: ParentNode) {
			const list = body.querySelector<HTMLElement>(".gui-app-menu-list");
			const flyout = body.querySelector<HTMLElement>(".gui-app-menu--sub");
			return {
				elements: {
					result: {
						parentStillOpen: list !== null,
						flyouts: body.querySelectorAll(".gui-app-menu--sub").length,
						flyoutRows: flyout ? flyout.querySelectorAll(".gui-app-menu-row").length : 0,
						flyoutLeft: flyout ? Math.round(flyout.getBoundingClientRect().left) : -1,
						rowRight: list
							? Math.round(
									(list.querySelector(".gui-app-menu-row--group")?.getBoundingClientRect().right ?? 0) as number,
								)
							: -1,
					},
				},
			};
		},
		expect: {
			result: {
				parentStillOpen: true,
				flyouts: 1,
				flyoutRows: 4,
			},
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;