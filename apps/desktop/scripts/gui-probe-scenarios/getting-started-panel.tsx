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
import { GettingStartedCapsule } from "@musepi/client-ui-conversation/src/client/GettingStartedCapsule";
import {
	GETTING_STARTED_STEPS,
	GettingStartedPanel,
} from "@musepi/client-ui-conversation/src/client/GettingStartedPanel";
import { useState } from "react";
import { countAll, type GuiScenario, measure, mount, sleep } from "../gui-probe-helpers";

/** Controlled capsule for the popover scenario (the shell owns this state). */
function CapsuleDemo() {
	const [open, setOpen] = useState(false);
	return (
		<GettingStartedCapsule
			done={0}
			total={GETTING_STARTED_STEPS.length}
			streakCurrent={0}
			pending
			open={open}
			onOpenChange={setOpen}
		>
			<GettingStartedPanel />
		</GettingStartedCapsule>
	);
}

/** A stand-in surface the floating panel sizes against (384px popover). */
const frame = () => (
	<div style={{ height: "100vh", width: 412 }}>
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
			// One next step, not ten equal chores: a single hero action, a
			// single tinted list row, and a blurb on every row.
			nextRowCount: 1,
			blurbCount: GETTING_STARTED_STEPS.length,
			heroCount: 1,
			rowCount: GETTING_STARTED_STEPS.length,
			heroTitle: t("settings.gettingStartedProvider"),
			// The floating panel itself must not overflow its frame.
			panel: { "box.w": { max: 400 } },
		},
	},

	"capsule-popover-flips-up": {
		capture: ".gs-probe-stage",
		async render(root: HTMLElement) {
			window.localStorage.clear();
			await mount(
				<div
					className="gs-probe-stage"
					style={{
						height: "100vh",
						display: "flex",
						flexDirection: "column",
						justifyContent: "flex-end",
						alignItems: "flex-start",
						paddingLeft: 8,
						paddingBottom: 16,
					}}
				>
					<CapsuleDemo />
				</div>,
				root,
			);
			root.querySelector<HTMLElement>(".gui-getting-started-capsule")?.click();
			await sleep(1200);
		},
		async measure(body: ParentNode) {
			const capsule =
				body.querySelector<HTMLElement>(".gui-getting-started-capsule")?.getBoundingClientRect() ?? null;
			const popover =
				body.querySelector<HTMLElement>(".gui-getting-started-popover")?.getBoundingClientRect() ?? null;
			return {
				elements: measure(body, {
					capsule: ".gui-getting-started-capsule",
					popover: ".gui-getting-started-popover",
				}),
				rowCount: countAll(body, ".gui-getting-started-row"),
				// Anchored at the bottom edge, the popover flips UP: its bottom
				// edge sits at/above the capsule's top, fully inside the viewport.
				popoverFlippedUp: popover !== null && capsule !== null && popover.bottom <= capsule.top + 2,
				popoverInViewport:
					popover !== null &&
					popover.top >= 0 &&
					popover.left >= 0 &&
					popover.right <= window.innerWidth &&
					popover.bottom <= window.innerHeight,
			};
		},
		expect: {
			rowCount: GETTING_STARTED_STEPS.length,
			popoverFlippedUp: true,
			popoverInViewport: true,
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
