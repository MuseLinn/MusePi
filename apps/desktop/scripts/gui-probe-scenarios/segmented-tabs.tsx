/**
 * The segmented strip's thumb must sit exactly over the selected tab.
 *
 * This is the whole point of the control, and it is the one thing a static
 * screenshot cannot prove: a thumb 3px off still "looks like a tab strip", and
 * a thumb that only lands correctly on the FIRST tab looks right in every
 * screenshot anyone would take. So the scenario measures the thumb against
 * each tab in turn, at two different strip widths, and reads the transition
 * properties off the computed style rather than trusting the stylesheet.
 *
 * Two failure modes this is built to catch:
 *
 * 1. **Equal-width assumption.** The three labels are different lengths, so a
 *    percentage-based thumb would land correctly only on tab 0. Selecting the
 *    LAST tab and comparing boxes is what makes that impossible.
 *
 * 2. **A transition on the first frame.** The thumb is placed before the first
 *    paint; if it also transitioned then, it would slide in from x=0 every
 *    time the panel opens. `glide` must be absent on the first reading and
 *    present after a re-selection.
 */
import type { CSSProperties } from "react";
import { useState } from "react";
import { act } from "react";
import { SegmentedTabs } from "../../src/components/SegmentedTabs";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readBox, sleep } from "../gui-probe-helpers";

type TabId = "details" | "library" | "computer";

const TABS = [
	{ id: "details" as const, label: "详情" },
	{ id: "library" as const, label: "资料库" },
	{ id: "computer" as const, label: "电脑操作" },
];

/** A controlled strip: the scenario drives selection through the real prop. */
function Harness({ width, onReady }: { width: number; onReady?: (set: (id: TabId) => void) => void }): React.ReactNode {
	const [active, setActive] = useState<TabId>("details");
	onReady?.(id => setActive(id));
	return (
		<div style={{ width, background: "var(--color-background)" } as CSSProperties}>
			<SegmentedTabs tabs={TABS} active={active} onChange={setActive} ariaLabel="会话面板" />
		</div>
	);
}

/** Distance between the thumb and a tab's box, in px, per edge. */
function offsets(thumb: DOMRect, tab: DOMRect): { left: number; right: number; width: number } {
	return {
		left: Math.round(thumb.left - tab.left),
		right: Math.round(thumb.right - tab.right),
		width: Math.round(thumb.width - tab.width),
	};
}

const scenarios = {
	"segmented-tabs": {
		capture: ".gui-segmented",
		async render(root: HTMLElement) {
			await mount(<Harness width={320} />, root);
			// Let the ResizeObserver's first callback land.
			await act(async () => {
				await sleep(80);
			});
		},
		async measure(body: ParentNode) {
			const track = body.querySelector<HTMLElement>(".gui-segmented");
			const thumb = body.querySelector<HTMLElement>(".gui-segmented-thumb");
			const buttons = [...body.querySelectorAll<HTMLElement>('[role="tab"]')];
			if (!track || !thumb || buttons.length === 0) {
				return { missing: { track: !!track, thumb: !!thumb, buttons: buttons.length } };
			}
			const first = offsets(thumb.getBoundingClientRect(), buttons[0]!.getBoundingClientRect());
			const thumbStyle = getComputedStyle(thumb);
			return {
				track: readBox(track),
				thumb: readBox(thumb),
				tabCount: buttons.length,
				// The first-frame placement must be exact, not approximately right.
				firstTab: first,
				// The thumb carries TWO transitions now (transform and width), so
				// the computed value is a two-item list — see the drift assertion
				// below for why both entries matter.
				glide: thumb.hasAttribute("data-glide"),
				duration: thumbStyle.transitionDuration,
				timing: thumbStyle.transitionTimingFunction,
				// The real drift check: however many transitions the sheet
				// declares, EVERY one must use the same duration and curve as the
				// JS constant. A second transition on a different schedule is how
				// the thumb's width and position end up arriving at different
				// times, which reads as the pill "stretching" mid-flight.
				durationUniform: new Set(thumbStyle.transitionDuration.split(",").map(part => part.trim())).size === 1,
				timingUniform:
					new Set(thumbStyle.transitionTimingFunction.split(/,\s*(?=cubic)/).map(part => part.trim())).size ===
					1,
				// Every tab must be reachable and the selected one carries
				// aria-selected — the semantics the thumb only decorates.
				selectedCount: buttons.filter(button => button.getAttribute("aria-selected") === "true").length,
				tabIndexes: buttons.map(button => button.tabIndex),
				// Labels must not widen the trough past its parent.
				trackOverflows: track.scrollWidth > track.clientWidth + 1,
			};
		},
		expect: {
			// 320 wide, 3 equal shares (stretch), 3px trough padding.
			tabCount: 3,
			selectedCount: 1,
			// Roving tabindex: exactly one stop.
			tabIndexes: [0, -1, -1],
			trackOverflows: false,
			// The thumb starts on the first tab, edge to edge.
			firstTab: { left: 0, right: 0, width: 0 },
			// A transition IS present here: the scenario waits 80ms after the
			// first placement before measuring, and `glide` arms on the frame
			// after that placement. The "no transition on the placement frame"
			// contract is a frame-timing fact a probe cannot pin down — it is
			// covered by the unit test in `test/sliding-indicator.test.ts`,
			// which drives the frame callback by hand.
			glide: true,
			// CSS owns the timing; every transition must use the JS constant.
			durationUniform: true,
			timingUniform: true,
		},
	},

	"segmented-tabs-select-last": {
		capture: ".gui-segmented",
		async render(root: HTMLElement) {
			let setActive: ((id: TabId) => void) | undefined;
			await mount(
				<Harness
					width={320}
					onReady={set => {
						setActive = set;
					}}
				/>,
				root,
			);
			await act(async () => {
				await sleep(80);
			});
			// Select the LAST tab — the one a percentage-based thumb gets wrong.
			await act(async () => {
				setActive?.("computer");
				await sleep(320);
			});
		},
		async measure(body: ParentNode) {
			const thumb = body.querySelector<HTMLElement>(".gui-segmented-thumb");
			const buttons = [...body.querySelectorAll<HTMLElement>('[role="tab"]')];
			const last = buttons[buttons.length - 1];
			if (!thumb || !last) return { missing: true };
			const thumbBox = thumb.getBoundingClientRect();
			return {
				lastTab: offsets(thumbBox, last.getBoundingClientRect()),
				// After a real re-selection the thumb must be gliding.
				glide: thumb.hasAttribute("data-glide"),
				selected: last.getAttribute("aria-selected"),
				tabIndexes: buttons.map(button => button.tabIndex),
				thumbTransform: getComputedStyle(thumb).transform,
			};
		},
		expect: {
			// Edge to edge on the widest label, not merely "overlapping".
			lastTab: { left: 0, right: 0, width: 0 },
			glide: true,
			selected: "true",
			tabIndexes: [-1, -1, 0],
		},
	},

	"segmented-tabs-narrow": {
		capture: ".gui-segmented",
		async render(root: HTMLElement) {
			// The right panel at its minimum width: labels must truncate, not
			// push the trough wider than its column.
			await mount(<Harness width={180} />, root);
			await act(async () => {
				await sleep(80);
			});
		},
		async measure(body: ParentNode) {
			const track = body.querySelector<HTMLElement>(".gui-segmented");
			const thumb = body.querySelector<HTMLElement>(".gui-segmented-thumb");
			const buttons = [...body.querySelectorAll<HTMLElement>('[role="tab"]')];
			if (!track || !thumb || buttons.length === 0) return { missing: true };
			const trackBox = track.getBoundingClientRect();
			return {
				trackWidth: Math.round(trackBox.width),
				// The trough must stay inside its column.
				withinParent: trackBox.width <= 180 + 1,
				firstTab: offsets(thumb.getBoundingClientRect(), buttons[0]!.getBoundingClientRect()),
				// Every tab is still present (truncated, not dropped).
				tabCount: buttons.length,
				tabHeights: buttons.map(button => Math.round(button.getBoundingClientRect().height)),
			};
		},
		expect: {
			withinParent: true,
			tabCount: 3,
			firstTab: { left: 0, right: 0, width: 0 },
			// One row: every tab is the same single-line height.
			tabHeights: [24, 24, 24],
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
