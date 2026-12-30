import { SessionSidebar } from "@musepi/client-ui-sidebar/src/client/SessionSidebar";
/**
 * The keeper with all panes mounted, as `app.tsx` renders it.
 *
 * Two regressions this guards, both invisible to box-only assertions:
 *
 * 1. Blank active pane. The inactive-pane rule hides subtrees with
 *    `content-visibility: hidden` (086dd33ab); the active promotion restored
 *    size/opacity/visibility but not `content-visibility`, so the card
 *    painted its frame with every content skipped while DOM text and boxes
 *    measured perfectly. The `contentVisibility` assertion is the paint
 *    contract box measurements cannot see.
 * 2. Escaped slot error. A failed `sidebar.panel.*` mount rendered its
 *    InlineError bare in the keeper's flow — below the active card, over the
 *    window's bottom edge. The error surface must wear the pane classes so
 *    keeper visibility rules govern it like any pane.
 */
import type { CSSProperties, ReactNode } from "react";
import { SlotComponentMount } from "../../src/lib/slot-host";
import { CapabilitySidePanel } from "../../src/plugins/capability-panel/CapabilitySidePanel";
import { ScheduledTasksPanel } from "../../src/plugins/scheduled-panel/ScheduledTasksPanel";
import type { GuiScenario } from "../gui-probe-helpers";
import { measure, mount } from "../gui-probe-helpers";

const PANE_W = 300;
const noop = () => {};
const HOME_PANE =
	".gui-side-keeper > .gui-pane-side:not(.gui-scheduled-slot):not(.gui-capability-slot):not(.gui-contributed-slot)";

/** A keeper as `app.tsx` mounts it: every pane stays mounted, `data-panel`
 *  alone decides which one the stylesheet promotes. */
const keeper = (panel: string, children: ReactNode) => (
	<div className="gui-main" style={{ width: 1200, height: 900 }}>
		<div className="gui-side-keeper" data-panel={panel} style={{ "--gui-side-w": `${PANE_W}px` } as CSSProperties}>
			{children}
		</div>
	</div>
);

const sessionPane = (
	// @ts-expect-error probe fixture: the callbacks are never invoked
	<SessionSidebar
		nodes={[]}
		sessionMeta={new Map()}
		selectedId={null}
		onSelect={noop}
		onNewSession={noop}
		collapsed={false}
	/>
);

/** A daemon-side compile failure for the scheduled panel, as the registry
 *  reports it (`item.error` set, no code). */
const failedScheduled = {
	slot: "sidebar.panel.scheduled",
	label: "例行任务",
	error: "Could not resolve: @musepi/client-ui-settings-form",
	code: "",
} as never;

/** `content-visibility` is not one of the properties `measure()` collects;
 *  flatten it onto the pane row the way side-panel-fold does for transitions. */
function withContentVisibility(root: ParentNode, selector: string) {
	const elements = measure(root, { pane: selector });
	const node = root.querySelector<HTMLElement>(selector);
	const row = elements.pane;
	if (row && node) {
		Object.assign(row, { contentVisibility: getComputedStyle(node).contentVisibility });
	}
	return elements;
}

const scenarios = {
	"home-content-visible": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(
				keeper(
					"home",
					<>
						{sessionPane}
						<ScheduledTasksPanel collapsed={false} />
						<CapabilitySidePanel collapsed={false} />
					</>,
				),
				root,
			);
		},
		async measure(body: ParentNode) {
			return { elements: withContentVisibility(body, HOME_PANE) };
		},
		expect: {
			pane: { contentVisibility: "visible", opacity: "1", "box.w": PANE_W },
		},
	},
	"home-slot-error-hidden": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(
				keeper(
					"home",
					<>
						{sessionPane}
						<SlotComponentMount item={failedScheduled} rpc={null} collapsed={false} width={PANE_W} />
						<CapabilitySidePanel collapsed={false} />
					</>,
				),
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 80));
		},
		async measure(body: ParentNode) {
			return { elements: measure(body, { pane: HOME_PANE, wrap: ".gui-scheduled-slot" }) };
		},
		expect: {
			// The home card stands at full width while the failed scheduled
			// surface collapses with its pane — nothing paints below the card.
			pane: { "box.w": PANE_W },
			wrap: { opacity: "0", "box.h": { max: 4 } },
		},
	},
	"scheduled-slot-error-visible": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(
				keeper(
					"scheduled",
					<>
						{sessionPane}
						<SlotComponentMount item={failedScheduled} rpc={null} collapsed={false} width={PANE_W} />
						<CapabilitySidePanel collapsed={false} />
					</>,
				),
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 80));
		},
		async measure(body: ParentNode) {
			return { elements: measure(body, { wrap: ".gui-scheduled-slot", error: ".gui-slot-error" }) };
		},
		expect: {
			// On its own panel the failure surface takes the card's place and
			// the error text stays readable inside it.
			wrap: { opacity: "1", "box.w": PANE_W },
			error: { "box.h": { min: 30 } },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
