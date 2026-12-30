import { AppRail, type RailItem } from "@musepi/client-ui-layout/src/client/AppRail";
/**
 * The app rail's traveling thumb (shared useSlidingThumb mechanism):
 * switching destinations slides one wash between rail rows instead of
 * repainting a second row's background. The harness mirrors app.tsx's
 * controlled active destination, so a real click drives the slide;
 * assertions read the settled geometry against the active row's box.
 * Collapsed 52px strip only — the wide rail re-measures through the same
 * hook via its container ResizeObserver (covered by the hook's contract,
 * not re-probed here).
 */
import { useState } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, measure, mount, sleep } from "../gui-probe-helpers";

function Harness() {
	const [active, setActive] = useState("home");
	const destinations: RailItem[] = [
		{ id: "home", label: "Home", icon: "home", active: active === "home", onSelect: () => setActive("home") },
		{
			id: "scheduled",
			label: "Tasks",
			icon: "calendar-schedule",
			active: active === "scheduled",
			onSelect: () => setActive("scheduled"),
		},
		{
			id: "board",
			label: "Board",
			icon: "layout-column",
			active: active === "board",
			onSelect: () => setActive("board"),
		},
		{
			id: "prboard",
			label: "PRs",
			icon: "git-pull-request",
			active: active === "prboard",
			onSelect: () => setActive("prboard"),
		},
	];
	return <AppRail destinations={destinations} panelAvailable={false} onTogglePanel={() => {}} />;
}

const scenarios = {
	"app-rail-thumb": {
		capture: ".app-rail-thumb-probe",
		async render(root: HTMLElement) {
			await mount(
				<div className="app-rail-thumb-probe" style={{ width: 60, height: 420 }}>
					<Harness />
				</div>,
				root,
			);
			await sleep(150);
			root.querySelector<HTMLButtonElement>('[data-rail-destination="board"]')?.click();
			await sleep(420);
		},
		async measure(body: ParentNode) {
			const thumb = body.querySelector<HTMLElement>(".gui-rail-scroll .gui-slide-thumb");
			const active = body.querySelector<HTMLElement>("[data-thumb-active]");
			const t = thumb?.getBoundingClientRect();
			const a = active?.getBoundingClientRect();
			return {
				elements: measure(body, { thumb: ".gui-rail-scroll .gui-slide-thumb" }),
				activeCount: countAll(body, "[data-thumb-active]"),
				thumbOpacity: thumb ? Number(getComputedStyle(thumb).opacity) : -1,
				thumbTransition: thumb ? getComputedStyle(thumb).transitionProperty : "",
				dy: t && a ? Math.round(Math.abs(t.top - a.top)) : -1,
				dx: t && a ? Math.round(Math.abs(t.left - a.left)) : -1,
				dh: t && a ? Math.round(Math.abs(t.height - a.height)) : -1,
			};
		},
		expect: {
			activeCount: 1,
			thumbOpacity: 1,
			thumbTransition: "transform, opacity",
			dy: { max: 2 },
			dx: { max: 2 },
			dh: { max: 2 },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
