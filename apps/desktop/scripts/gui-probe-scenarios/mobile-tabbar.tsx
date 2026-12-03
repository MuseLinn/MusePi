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
		rootClasses: ["sh-has-tabbar"],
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
			// With the soft keyboard up the bar is `bottom: 10px` inside a region
			// the IME now owns. Measured on a real device: 820..881 with the keys
			// starting at 623 — 258px of unreachable pill. Simulate that state and
			// require the bar to leave, rather than trusting the rule to read well.
			const root = document.documentElement;
			const before = root.classList.contains("sh-ime-open");
			root.classList.add("sh-ime-open");
			const barWhileTyping = bar ? getComputedStyle(bar).display : "";
			if (!before) root.classList.remove("sh-ime-open");
			const barAfterTyping = bar ? getComputedStyle(bar).display : "";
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
				// Hidden while typing, back afterwards: a permanently hidden bar
				// would strand the phone on the screen it was typing into.
				barLeavesForKeyboard: barWhileTyping === "none",
				barReturnsAfterKeyboard: barAfterTyping !== "none",
			};
		},
		expect: {
			tabs: 3,
			floatsInset: true,
			shortestTabOk: true,
			disabledTabs: 1,
			disabledIsDimmed: true,
			activeTab: "连接",
			// The bar is `position: fixed; bottom: 10px`, so a keyboard covers it
			// completely: measured on a real device it sat at 820..881 while the
			// keys began at 623. It must step out of the way, and come back.
			barLeavesForKeyboard: true,
			barReturnsAfterKeyboard: true,
		},
	},
} satisfies Record<string, GuiScenario>;
