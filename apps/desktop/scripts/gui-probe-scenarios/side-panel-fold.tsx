/**
 * The three left-panel destinations, folded and expanded.
 *
 * All three share `gui-side-panel.css` as one surface language, but only the
 * session sidebar used to carry the region cascade; the scheduled and
 * capability panels were cut by `overflow: hidden` alone. Reading the JSX cannot
 * tell the difference — both shapes produce identical markup — so the check is
 * the computed transition on each region plus the layout the narrowing pane
 * leaves behind.
 *
 * The assertions are the contract: expanded panes take the full sidebar
 * width; folded panes stay mounted as the capsule strip at the shared
 * capsule width (the pane renders its icon column there), never vanishing.
 */
import type { CSSProperties, ReactNode } from "react";
import { CapabilitySidePanel } from "../../src/plugins/capability-panel/CapabilitySidePanel";
import { ScheduledTasksPanel } from "../../src/plugins/scheduled-panel/ScheduledTasksPanel";
import type { GuiScenario } from "../gui-probe-helpers";
import { measure, mount } from "../gui-probe-helpers";

const PANE_W = 256;

const REGIONS = {
	pane: ".gui-pane-side",
	head: ".gui-side-panel-head",
	scroll: ".gui-side-panel-scroll",
};

/** A keeper as `app.tsx` mounts it: one visible pane, the others out of flow.
 *  Folded keeps `data-panel` and gains `data-capsule` (the pane renders its
 *  capsule branch at the shared capsule width). */
const keeper = (panel: string, collapsed: boolean, pane: ReactNode) => (
	<div className="gui-main" style={{ width: 1000, height: 600 }}>
		<div
			className="gui-side-keeper"
			data-panel={panel}
			data-capsule={collapsed ? "true" : undefined}
			style={{ "--gui-side-w": `${PANE_W}px` } as CSSProperties}
		>
			{pane}
		</div>
	</div>
);

/**
 * The fold facts `measure()` does not collect: each region's declared transition.
 * They are flattened onto the same row `measure()` produces, because `expect`
 * addresses `elements.<key>.<property>` and nothing else.
 */
function withFoldStyles(root: ParentNode) {
	const elements = measure(root, REGIONS);
	for (const [key, row] of Object.entries(elements)) {
		const node = root.querySelector<HTMLElement>(REGIONS[key as keyof typeof REGIONS]);
		if (!row || !node) continue;
		const style = getComputedStyle(node);
		Object.assign(row, {
			transitionProperty: style.transitionProperty,
			transitionDelay: style.transitionDelay,
		});
	}
	return elements;
}

const scenarios = {
	"scheduled-expanded": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			await mount(keeper("scheduled", false, <ScheduledTasksPanel width={PANE_W} collapsed={false} />), root);
		},
		async measure(body: ParentNode) {
			return { elements: withFoldStyles(body) };
		},
		expect: {
			pane: { "box.w": PANE_W },
		},
	},
	"scheduled-folded": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(keeper("scheduled", true, <ScheduledTasksPanel width={PANE_W} collapsed={true} />), root);
		},
		async measure(body: ParentNode) {
			return { elements: withFoldStyles(body) };
		},
		expect: {
			// The capsule form: pane visible at the shared capsule width, its
			// icon column inside (no head/scroll regions in this branch).
			pane: { "box.w": 56, opacity: "1" },
		},
	},
	"capability-expanded": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			await mount(keeper("capability", false, <CapabilitySidePanel width={PANE_W} collapsed={false} />), root);
		},
		async measure(body: ParentNode) {
			return { elements: withFoldStyles(body) };
		},
		expect: {
			pane: { "box.w": PANE_W },
		},
	},
	"capability-folded": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(keeper("capability", true, <CapabilitySidePanel width={PANE_W} collapsed={true} />), root);
		},
		async measure(body: ParentNode) {
			return { elements: withFoldStyles(body) };
		},
		expect: {
			pane: { "box.w": 56, opacity: "1" },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
