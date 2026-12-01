/**
 * The phone's floating tab bar — the only navigation a phone has.
 *
 * Three tabs, a pill that overlaps the content rather than occupying a row,
 * and 48px targets. What is measured is that it stays a pill at a phone's
 * width, that the inactive chat tab is visibly unavailable rather than
 * silently dead, and that every target is a finger.
 */
import { MobileTabBar, type MobileTab } from "@musepi/client-core/src/components/shell/MobileTabBar";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

export default {
	"mobile-tabbar": {
		// The bar is fixed to the viewport's bottom edge, so a capture of #root
		// misses it entirely and the page shot is 640px of empty space.
		capture: ".sh-tabbar",
		async render(root: HTMLElement) {
			await mount(
				<div style={{ height: "640px", display: "grid", alignContent: "end" }}>
					<MobileTabBar active={"connect" as MobileTab} chatAvailable={false} onChange={() => {}} />
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 250));
		},
		async measure(body: ParentNode) {
			const bar = body.querySelector<HTMLElement>(".sh-tabbar");
			const items = [...body.querySelectorAll<HTMLElement>(".sh-tabbar-item")];
			const disabled = items.filter(item => (item as HTMLButtonElement).disabled);
			const heights = items.map(item => Math.round(item.getBoundingClientRect().height));
			const rect = bar?.getBoundingClientRect();
			const viewport = window.innerWidth;
			const active = items.find(item => item.matches(".sh-tabbar-item--active"));
			const disabledStyle = disabled[0] ? getComputedStyle(disabled[0]) : null;
			return {
				elements: { bar: readElement(bar), firstItem: readElement(items[0] ?? null) },
				tabs: items.length,
				// Floating, not full-bleed: a bar that touches both edges is a
				// layout row and costs the transcript height it must not cost.
				floatsInset: (rect?.left ?? 0) > 8 && viewport - (rect?.right ?? viewport) > 8,
				// Every target is a finger, not a link.
				shortestTab: Math.min(...heights),
				shortestTabOk: Math.min(...heights) >= 44,
				// The chat tab with no session must read as unavailable, and must
				// not vanish — a missing tab makes the remaining two shift.
				disabledTabs: disabled.length,
				// Unavailable has to look unavailable: same geometry, dimmer ink.
				disabledIsDimmed: disabledStyle ? Number(disabledStyle.opacity) < 0.8 : false,
				activeTab: active?.textContent?.trim() ?? "",
			};
		},
		expect: {
			tabs: 3,
			floatsInset: true,
			shortestTabOk: true,
			disabledTabs: 1,
			disabledIsDimmed: true,
			activeTab: "连接",
		},
	},
} satisfies Record<string, GuiScenario>;
