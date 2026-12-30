import type { AppMenuActions } from "@musepi/client-ui-layout/src/client/AppMenu";
import { AppMenu } from "@musepi/client-ui-layout/src/client/AppMenu";
import { MenuPopup } from "@musepi/client-ui-primitives/client";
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

/**
 * The shipped arrangement: the header button owns a portalled popup and the
 * groups live INSIDE it. The bare harness above cannot show the failure this
 * guards — the popup's own `overflow: hidden` (rounded corners) used to be read
 * as the flyout's room, which clamped every group back on top of the menu that
 * opened it.
 */
function PopupHarness(): React.ReactNode {
	const [anchor, setAnchor] = useState<HTMLElement | null>(null);
	return (
		<div style={{ padding: 40 }}>
			<button ref={setAnchor} type="button" className="gui-header-menu-btn">
				menu
			</button>
			<MenuPopup open className="gui-app-menu" align="left" anchor={anchor}>
				<AppMenu actions={actions} onClose={noop} />
			</MenuPopup>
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
									(list.querySelector(".gui-app-menu-row--group")?.getBoundingClientRect().right ??
										0) as number,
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
	// Inside the real popup, the flyout still opens BESIDE its row — never on
	// top of the first-level menu (the parent's own overflow is not its room).
	"app-menu-flyout-beside-parent": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(<PopupHarness />, root);
			const rows = document.querySelectorAll<HTMLElement>(".gui-app-menu-row--group");
			// 前往: the group whose flyout the report caught covering the menu.
			const row = rows[4];
			if (!row) throw new Error("group row missing");
			row.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, relatedTarget: document.body }));
			await new Promise(resolve => setTimeout(resolve, 400));
		},
		async measure() {
			const parent = document.querySelector<HTMLElement>(".gui-app-menu")?.getBoundingClientRect();
			const flyout = document.querySelector<HTMLElement>(".gui-app-menu--sub")?.getBoundingClientRect();
			const row = document
				.querySelector<HTMLElement>('.gui-app-menu-row--group[data-open="true"]')
				?.getBoundingClientRect();
			return {
				flyoutExists: flyout !== undefined,
				// Real overlap with the menu that opened it. A flyout flipped to
				// the card's left side is clear of it even though its left edge is
				// far to the left — only an intersection counts as covering.
				overlapX:
					parent && flyout
						? Math.round(Math.max(0, Math.min(parent.right, flyout.right) - Math.max(parent.left, flyout.left)))
						: -1,
				beside:
					parent && flyout
						? flyout.left >= parent.right - 1
							? "right"
							: flyout.right <= parent.left + 1
								? "left"
								: "over"
						: "none",
				// And it aligns with the row it belongs to, not the card's top.
				rowAlignY: row && flyout ? Math.round(flyout.top - row.top) : -1,
			};
		},
		expect: {
			flyoutExists: true,
			overlapX: { max: 0 },
			rowAlignY: { max: 1, min: -1 },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
