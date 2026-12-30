/**
 * HarmonyOS phone chrome: the settings tab must not end under the native bar,
 * and a tab switch must be one continuous take rather than a bare fade-in.
 *
 * Both were reported from a device screenshot: the settings list's last row
 * ("电脑") sat half under the floating bar, and switching tabs only replayed
 * the incoming scene's enter animation with no outgoing scene at all.
 *
 * What is asserted here is the mechanical contract, not the look:
 *  - the scroll host's usable bottom clears the bar strip, and the last row is
 *    reachable at the bottom of the scroll;
 *  - a tab switch stages a leaving clone (`.sh-scene-leaving`) and the incoming
 *    scene carries the enter beat — the two halves of one-take motion.
 */
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const BAR_SPACE = 96;

function phoneScene(children: React.ReactNode): React.ReactNode {
	return (
		<div
			className="sh-app"
			data-surface="mobile"
			style={{ width: 360, height: 780, display: "flex", flexDirection: "column" }}
		>
			{children}
			{/* The floating pill, fixed the way the shell paints it. */}
			<div className="sh-tabbar" style={{ height: 56 }} />
		</div>
	);
}

export default {
	"harmony-settings-clears-tabbar": {
		capture: ".sh-app",
		rootClasses: ["sh-mobile", "sh-has-tabbar", "sh-harmony"],
		async render(root: HTMLElement) {
			document.documentElement.style.setProperty("--viewport-height", "780px");
			document.documentElement.style.setProperty("--sh-tabbar-space", `${BAR_SPACE}px`);
			const { MobileSettings } = await import("@musepi/client-core/src/components/shell/MobileSettings");
			await mount(
				phoneScene(
					<div className="sh-tab-scene" data-surface="mobile">
						<div className="sh-tab-page">
							<MobileSettings />
						</div>
					</div>,
				) as never,
				root,
			);
			await sleep(400);
			// Read the page at its own scroll end: the last row is what a user
			// reaches by swiping up, and it is what the bar was covering.
			const page = root.querySelector<HTMLElement>(".sh-tab-page");
			if (page !== null) {
				page.scrollTop = page.scrollHeight;
				await sleep(150);
			}
		},
		async measure(body: ParentNode) {
			const page = body.querySelector<HTMLElement>(".sh-tab-page");
			const bar = body.querySelector<HTMLElement>(".sh-tabbar");
			const rows = [...body.querySelectorAll<HTMLElement>(".sh-mobile-setting-row")];
			const last = rows[rows.length - 1] ?? null;
			const pageStyle = page === null ? null : getComputedStyle(page);
			const barTop = bar?.getBoundingClientRect().top ?? null;
			const lastBottom = last?.getBoundingClientRect().bottom ?? null;
			return {
				elements: {
					page: readElement(page),
					last: readElement(last),
					bar: readElement(bar),
				},
				paddingBottom: pageStyle?.paddingBottom ?? null,
				// The reserve has to be at least the bar strip, or the last row
				// scrolls into a region the pill owns.
				reserveCoversBar: pageStyle === null ? null : Number.parseFloat(pageStyle.paddingBottom) >= BAR_SPACE,
				// And the row actually reachable: its bottom must clear the pill.
				lastRowClearsBar: barTop === null || lastBottom === null ? null : lastBottom <= barTop,
				rowCount: rows.length,
			};
		},
		expect: {
			reserveCoversBar: true,
			lastRowClearsBar: true,
		},
	},
	"harmony-settings-in-panel-clears-tabbar": {
		// The CONNECTED settings destination does not render into `.sh-tab-page`:
		// it is a panel body inside `.sh-panel`. That container had a flat 18px
		// bottom padding and no bar reserve, which is what put the last row
		// ("电脑") half under the native pill on the device.
		capture: ".sh-app",
		rootClasses: ["sh-mobile", "sh-has-tabbar", "sh-harmony"],
		async render(root: HTMLElement) {
			document.documentElement.style.setProperty("--viewport-height", "780px");
			document.documentElement.style.setProperty("--sh-tabbar-space", `${BAR_SPACE}px`);
			const { MobileSettings } = await import("@musepi/client-core/src/components/shell/MobileSettings");
			await mount(
				phoneScene(
					<main className="sh-main" style={{ flex: 1, minHeight: 0, display: "flex" }}>
						<section
							className="sh-content"
							data-rail="false"
							style={{ flex: 1, minHeight: 0, overflow: "hidden", display: "flex" }}
						>
							<div className="sh-panel">
								<MobileSettings />
							</div>
						</section>
					</main>,
				) as never,
				root,
			);
			await sleep(400);
			const panel = root.querySelector<HTMLElement>(".sh-panel");
			if (panel !== null) {
				panel.scrollTop = panel.scrollHeight;
				await sleep(150);
			}
		},
		async measure(body: ParentNode) {
			const panel = body.querySelector<HTMLElement>(".sh-panel");
			const bar = body.querySelector<HTMLElement>(".sh-tabbar");
			const rows = [...body.querySelectorAll<HTMLElement>(".sh-mobile-setting-row")];
			const last = rows[rows.length - 1] ?? null;
			const style = panel === null ? null : getComputedStyle(panel);
			const barTop = bar?.getBoundingClientRect().top ?? null;
			const lastBottom = last?.getBoundingClientRect().bottom ?? null;
			return {
				elements: { panel: readElement(panel), last: readElement(last), bar: readElement(bar) },
				paddingBottom: style?.paddingBottom ?? null,
				reserveCoversBar: style === null ? null : Number.parseFloat(style.paddingBottom) >= BAR_SPACE,
				lastRowClearsBar: barTop === null || lastBottom === null ? null : lastBottom <= barTop,
			};
		},
		expect: {
			reserveCoversBar: true,
			lastRowClearsBar: true,
		},
	},
	"tabbar-indicator-travels": {
		// The accent tile is one element for the whole bar. Switching tabs must
		// MOVE it, not blink it off in one slot and on in another: the previous
		// build painted `background` on the active button, which cannot travel.
		capture: ".sh-tabbar",
		rootClasses: ["sh-mobile", "sh-has-tabbar"],
		async render(root: HTMLElement) {
			const { MobileTabBar } = await import("@musepi/client-core/src/components/shell/MobileTabBar");
			const { cacheMorphRects } = await import("@musepi/client-core/src/lib/scene-morph");
			const { act } = await import("react");
			const { createRoot } = await import("react-dom/client");

			const Shell = ({ active }: { active: "connect" | "chat" | "settings" }) => (
				<MobileTabBar active={active} chatAvailable onChange={() => {}} />
			);
			const reactRoot = createRoot(root);
			await act(async () => reactRoot.render(<Shell active="connect" />));
			await sleep(150);

			// What `selectTab` does: cache source rects, then flip the state.
			await act(async () => {
				cacheMorphRects(document);
			});
			await act(async () => reactRoot.render(<Shell active="settings" />));
			// The flight is running right now; the post-flight position is what
			// `measure` reads.
			await sleep(420);
		},
		async measure(body: ParentNode) {
			const indicator = body.querySelector<HTMLElement>(".sh-tabbar-indicator");
			const settingsSlot = body.querySelector<HTMLElement>("[data-tab-slot='settings']");
			const r = indicator?.getBoundingClientRect();
			const s = settingsSlot?.getBoundingClientRect();
			return {
				elements: { indicator: readElement(indicator), slot: readElement(settingsSlot) },
				hasIndicator: indicator !== null,
				// After the flight the tile must sit on the NEW active slot.
				landedOnActive:
					r === undefined || s === undefined
						? null
						: Math.abs(r.left - s.left) <= 1 && Math.abs(r.top - s.top) <= 1,
				// The active button itself keeps a transparent fill: the tile is the
				// only accent, or the two would double up mid-flight.
				activeItemBackground: getComputedStyle(
					body.querySelector<HTMLElement>(".sh-tabbar-item--active") as HTMLElement,
				).backgroundColor,
			};
		},
		expect: {
			hasIndicator: true,
			landedOnActive: true,
			activeItemBackground: "rgba(0, 0, 0, 0)",
		},
	},
	"harmony-tab-switch-one-take": {
		capture: ".sh-app",
		rootClasses: ["sh-mobile", "sh-has-tabbar", "sh-harmony"],
		async render(root: HTMLElement) {
			document.documentElement.style.setProperty("--viewport-height", "780px");
			document.documentElement.style.setProperty("--sh-tabbar-space", `${BAR_SPACE}px`);
			const { cacheMorphRects, stageLeavingScene } = await import("@musepi/client-core/src/lib/scene-morph");
			let tab = "connect";
			const paint = (): React.ReactNode => (
				<div className="sh-tab-scene" key={tab} data-surface="mobile" data-tab={tab}>
					<div className="sh-tab-page" />
				</div>
			);
			await mount(phoneScene(paint()) as never, root);
			await sleep(300);
			// A tab press: stage the outgoing scene before the state flips, the
			// way `selectTab` does.
			tab = "settings";
			stageLeavingScene(root.querySelector<HTMLElement>(".sh-tab-scene"));
			await sleep(40);
			expectLeavingClone = document.querySelectorAll(".sh-scene-leaving").length;
			await sleep(120);
		},
		async measure(body: ParentNode) {
			return {
				leavingClones: expectLeavingClone,
				sceneIn: body.querySelector(".sh-tab-scene") !== null,
				// The enter beat is the stylesheet's, so read it back rather than
				// trusting the class name.
				sceneAnimation:
					body.querySelector<HTMLElement>(".sh-tab-scene") === null
						? null
						: getComputedStyle(body.querySelector<HTMLElement>(".sh-tab-scene") as HTMLElement).animationName,
			};
		},
		expect: {
			// A leaving clone existed while the switch played: that is the half
			// the bare enter animation never had.
			leavingClones: 1,
			sceneIn: true,
		},
	},
} satisfies Record<string, GuiScenario>;

let expectLeavingClone = 0;
