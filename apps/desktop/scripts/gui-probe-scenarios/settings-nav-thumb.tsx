/**
 * The settings nav's traveling thumb (shared useSlidingThumb mechanism):
 * switching sections slides ONE wash to the new row instead of repainting
 * a second row's background. The harness mirrors SettingsView's controlled
 * activeSection so a real click drives the slide; assertions read the
 * settled geometry (the wash's box on the active row's box) and the
 * declared transform transition — a snap or a mis-measure both fail.
 */
import { useState } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, measure, mount, sleep } from "../gui-probe-helpers";
import { SettingsNav } from "../../src/plugins/settings-shell/SettingsNav";

function Harness() {
	const [active, setActive] = useState<string>("appearance");
	return (
		<SettingsNav
			extTabs={[]}
			activeSection={active}
			onSelect={id => setActive(id as string)}
			onBack={() => {}}
			query=""
			onQueryChange={() => {}}
			contributionsKnown={false}
		/>
	);
}

const scenarios = {
	"settings-nav-thumb": {
		capture: ".settings-nav-thumb-probe",
		async render(root: HTMLElement) {
			await mount(
				<div className="settings-nav-thumb-probe" style={{ width: 300, height: 720 }}>
					<Harness />
				</div>,
				root,
			);
			await sleep(150);
			// Click a row well below the initial one (appearance), then let
			// the 220ms glide settle.
			const rows = [...root.querySelectorAll<HTMLButtonElement>(".gui-settings-nav-scroll .gui-settings-nav")];
			const target = rows.find(r => !r.classList.contains("gui-settings-nav--active") && r.offsetTop > 150);
			target?.click();
			// Sample mid-glide: the switch re-renders this nav, and the thumb
			// must still be traveling (a reset setRoot latch would snap it to
			// the final row before the first sample, #W456).
			await sleep(60);
			const thumb = root.querySelector<HTMLElement>(".gui-settings-nav-scroll .gui-slide-thumb");
			const mid = thumb ? getComputedStyle(thumb).transform : "";
			await sleep(420);
			const settled = thumb ? getComputedStyle(thumb).transform : "";
			root.dataset.probeJson = JSON.stringify({
				midTransform: mid,
				settledTransform: settled,
				glided: mid !== settled && mid.length > 0 && settled.length > 0,
			});
		},
		async measure(body: ParentNode) {
			const probe = JSON.parse(document.getElementById("root")!.dataset.probeJson ?? "{}");
			const thumb = body.querySelector<HTMLElement>(".gui-settings-nav-scroll .gui-slide-thumb");
			const active = body.querySelector<HTMLElement>("[data-thumb-active]");
			const t = thumb?.getBoundingClientRect();
			const a = active?.getBoundingClientRect();
			return {
				elements: measure(body, { thumb: ".gui-settings-nav-scroll .gui-slide-thumb" }),
				activeCount: countAll(body, "[data-thumb-active]"),
				thumbOpacity: thumb ? Number(getComputedStyle(thumb).opacity) : -1,
				thumbTransition: thumb ? getComputedStyle(thumb).transitionProperty : "",
				activeRowBg: active ? getComputedStyle(active).backgroundColor : "",
				// The glide really ran: mid-flight transform differs from settled.
				glided: probe.glided === true,
				// Settled alignment: thumb box on the active row's box (±2px).
				dy: t && a ? Math.round(Math.abs(t.top - a.top)) : -1,
				dx: t && a ? Math.round(Math.abs(t.left - a.left)) : -1,
				dh: t && a ? Math.round(Math.abs(t.height - a.height)) : -1,
			};
		},
		expect: {
			activeCount: 1,
			thumbOpacity: 1,
			activeRowBg: "rgba(0, 0, 0, 0)",
			glided: true,
			dy: { max: 2 },
			dx: { max: 2 },
			dh: { max: 2 },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
