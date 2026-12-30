import { ensureLiquidGlass } from "@musepi/client-core";
import { MobileTabBar } from "@musepi/client-core/src/components/shell/MobileTabBar";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

export default {
	"mobile-liquid-glass": {
		capture: ".sh-tabbar",
		rootClasses: ["sh-has-tabbar"],
		async render(root: HTMLElement) {
			ensureLiquidGlass();
			await mount(
				<div
					style={{
						width: "100%",
						height: 260,
						background: "repeating-linear-gradient(90deg, #345 0 24px, #cda 24px 48px)",
					}}
				>
					<MobileTabBar active="connect" chatAvailable onChange={() => {}} />
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(body: ParentNode) {
			const bar = body.querySelector<HTMLElement>(".sh-tabbar");
			if (!bar) throw new Error("mobile tab bar missing");
			const frost = bar.querySelector<HTMLElement>(".gui-liquid-glass-frost");
			const items = [...bar.querySelectorAll<HTMLElement>("button")];
			return {
				elements: {
					bar: {
						box: {
							w: Math.round(bar.getBoundingClientRect().width),
							h: Math.round(bar.getBoundingClientRect().height),
						},
					},
				},
				material:
					getComputedStyle(bar).backgroundColor !== "rgba(0, 0, 0, 0)" &&
					getComputedStyle(bar).isolation === "isolate",
				edge: getComputedStyle(bar, "::after").boxShadow.includes("inset"),
				warpCount: bar.querySelectorAll(".gui-liquid-glass-warp").length,
				frostBlur: frost ? getComputedStyle(frost).backdropFilter : "none",
				frostBlurOk: frost ? getComputedStyle(frost).backdropFilter.includes("blur") : false,
				touchTargets: items.length,
				touchTargetsOk: items.length === 3 && items.every(item => item.getBoundingClientRect().height >= 48),
				fitsViewport:
					bar.getBoundingClientRect().left >= 0 && bar.getBoundingClientRect().right <= window.innerWidth,
			};
		},
		expect: {
			material: true,
			edge: true,
			warpCount: 1,
			frostBlurOk: true,
			touchTargets: 3,
			touchTargetsOk: true,
			fitsViewport: true,
		},
	},
} satisfies Record<string, GuiScenario>;
