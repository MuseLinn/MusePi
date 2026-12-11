/**
 * The sidebar-bottom getting-started card, as the shell renders it.
 *
 * Two defects made this scenario necessary. The ⋯ menu used to be a
 * hand-rolled dropdown opening downward from a card docked at the bottom of
 * an `overflow: hidden` sidebar, so the sidebar clipped it — the first item
 * half-visible under the card. The shared MenuPopup portals out and flips up;
 * the menu scenario pins that geometry (menu above the trigger, inside the
 * sidebar box) instead of trusting the screenshot. The card scenario pins
 * the content hierarchy: exactly one next-step row, carrying the only blurb
 * and the only "Try it" pill.
 */
import { GettingStartedCard } from "../../src/components/GettingStartedCard";
import { countAll, type GuiScenario, measure, mount, sleep } from "../gui-probe-helpers";

/** A stand-in sidebar: fixed height, overflow hidden, card docked at the bottom.
 * The holder pins it to the VIEWPORT bottom: the flip decision is made against
 * the window, and the real card sits at the window's bottom edge — a sidebar
 * floating mid-page has room below and (correctly) opens downward. */
const frame = (openMenu: boolean) => (
	<div style={{ height: "100vh", display: "flex", flexDirection: "column", justifyContent: "flex-end" }}>
		<div
			className="gs-probe-sidebar"
			style={{
				display: "flex",
				flexDirection: "column",
				width: 280,
				height: 460,
				overflow: "hidden",
				borderRadius: 16,
				background: "rgba(127,127,127,0.14)",
			}}
		>
			<div style={{ flex: 1, padding: 12, color: "var(--color-text-muted)", fontSize: 12 }}>会话列表（占位）</div>
			<GettingStartedCard onAction={() => {}} />
			{/* The probe clicks the ⋯ after mount; `openMenu` only names the scenario. */}
			<span hidden={openMenu} />
		</div>
	</div>
);

const SELECTORS = {
	sidebar: ".gs-probe-sidebar",
	card: ".gui-getting-started",
	trigger: ".gui-getting-started-more",
};

const boxOf = (body: ParentNode, selector: string) => body.querySelector<HTMLElement>(selector)?.getBoundingClientRect() ?? null;

const scenarios = {
	"card-next-step": {
		capture: ".gs-probe-sidebar",
		async render(root: HTMLElement) {
			await mount(frame(false), root);
		},
		async measure(body: ParentNode) {
			return {
				elements: measure(body, SELECTORS),
				rowCount: countAll(body, ".gui-getting-started-row"),
				nextRowCount: countAll(body, ".gui-getting-started-item--next"),
				blurbCount: countAll(body, ".gui-getting-started-row-blurb"),
				tryPillCount: countAll(body, ".gui-getting-started-row-try"),
			};
		},
		expect: {
			rowCount: 4,
			// One next step, not four equal chores: a single blurb + pill.
			nextRowCount: 1,
			blurbCount: 1,
			tryPillCount: 1,
		},
	},

	"card-menu-flips-up": {
		capture: ".gs-probe-sidebar",
		async render(root: HTMLElement) {
			await mount(frame(true), root);
			root.querySelector<HTMLElement>(".gui-getting-started-more")?.click();
			await sleep(400);
		},
		async measure(body: ParentNode) {
			const sidebar = boxOf(body, ".gs-probe-sidebar");
			const trigger = boxOf(body, ".gui-getting-started-more");
			const menu = boxOf(body, ".gui-menu-popup.gui-getting-started-menu");
			return {
				elements: measure(body, { ...SELECTORS, menu: ".gui-menu-popup.gui-getting-started-menu" }),
				menuItemCount: countAll(body, '[role="menuitem"]'),
				// Flipped up: the menu's bottom edge sits at/above the trigger's top.
				menuFlippedUp: menu !== null && trigger !== null && menu.bottom <= trigger.top + 2,
				// And fully inside the sidebar box it used to be clipped by.
				menuInsideSidebar:
					menu !== null &&
					sidebar !== null &&
					menu.top >= sidebar.top &&
					menu.bottom <= sidebar.bottom &&
					menu.left >= sidebar.left &&
					menu.right <= sidebar.right,
			};
		},
		expect: {
			menuItemCount: 2,
			menuFlippedUp: true,
			menuInsideSidebar: true,
			// The shell paints the face; the card's own class must not re-add a
			// second surface (single-layer ownership of floating card faces).
			menu: { "box.h": { min: 40 } },
		},
	},
};

export default scenarios satisfies Record<string, GuiScenario>;
