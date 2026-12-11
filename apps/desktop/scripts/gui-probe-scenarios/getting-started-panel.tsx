/**
 * The getting-started second-tier panel, as the shell renders it.
 *
 * The panel replaced the bottom-of-sidebar mini card, whose narrow dock
 * clipped its own overflow menu and could not hold blurbs or groups. These
 * scenarios pin the panel's content hierarchy instead of trusting a picture:
 * exactly one hero (the next step) with one primary action, every step row
 * carrying its blurb, and marking the hero step advancing the ask to the
 * following step. Geometry assertions stay relational (counts, titles), so
 * copy changes do not turn them red.
 */
import { t } from "@musepi/client-core";
import { GettingStartedPanel } from "../../src/components/GettingStartedPanel";
import { countAll, type GuiScenario, measure, mount, sleep } from "../gui-probe-helpers";

/** A stand-in sidebar column the panel fills, viewport-tall like the shell. */
const frame = () => (
	<div style={{ height: "100vh", width: 300 }}>
		<GettingStartedPanel />
	</div>
);

const SELECTORS = {
	panel: ".gui-getting-started-panel",
	hero: ".gui-getting-started-hero",
	firstRow: ".gui-getting-started-row",
};

const scenarios = {
	"panel-next-step": {
		capture: ".gui-getting-started-panel",
		async render(root: HTMLElement) {
			// The probe reuses one storage across themes/scenarios; the panel's
			// done set must start empty in every run or counts drift.
			window.localStorage.clear();
			await mount(frame(), root);
		},
		async measure(body: ParentNode) {
			return {
				elements: measure(body, SELECTORS),
				rowCount: countAll(body, ".gui-getting-started-row"),
				nextRowCount: countAll(body, ".gui-getting-started-item--next"),
				blurbCount: countAll(body, ".gui-getting-started-row-blurb"),
				heroCount: countAll(body, ".gui-getting-started-hero-try"),
				heroTitle: body.querySelector(".gui-getting-started-hero-title")?.textContent ?? "",
			};
		},
		expect: {
			// One next step, not eight equal chores: a single hero action, a
			// single tinted list row, and a blurb on every row.
			nextRowCount: 1,
			blurbCount: 8,
			heroCount: 1,
			rowCount: 8,
			heroTitle: t("settings.gettingStartedProvider"),
			// The panel column itself must not overflow its 300px frame.
			panel: { "box.w": { max: 320 } },
		},
	},

	"panel-hero-advances": {
		capture: ".gui-getting-started-panel",
		async render(root: HTMLElement) {
			window.localStorage.clear();
			await mount(frame(), root);
			// Claim the hero step through its mark button (no navigation), then
			// let the panel settle on the following step.
			root.querySelector<HTMLElement>(".gui-getting-started-hero-mark")?.click();
			await sleep(200);
		},
		async measure(body: ParentNode) {
			return {
				elements: measure(body, SELECTORS),
				heroTitle: body.querySelector(".gui-getting-started-hero-title")?.textContent ?? "",
				doneRowCount: countAll(body, ".gui-getting-started-row--done"),
			};
		},
		expect: {
			doneRowCount: 1,
			heroTitle: t("settings.gettingStartedAppearance"),
		},
	},
};

export default scenarios satisfies Record<string, GuiScenario>;
