import "./happy-dom-shim";
import { describe, expect, test } from "bun:test";
import { dockedPane, sidebarPanelPresent } from "../src/lib/sidebar-surface";

/** A keeper with one mounted child per slot class, in the order app.tsx mounts
 *  them: the home pane first, then scheduled, capability, and the plugin pane. */
function keeper(classes: readonly string[]): HTMLElement {
	const root = document.createElement("div");
	root.className = "gui-side-keeper";
	for (const cls of classes) {
		const pane = document.createElement("aside");
		pane.className = cls;
		root.append(pane);
	}
	return root;
}

const HOME = "gui-pane-side gui-pane-side--immersive";
const SCHEDULED = "gui-pane-side gui-pane-side--immersive gui-scheduled-slot";
const CAPABILITY = "gui-pane-side gui-pane-side--immersive gui-capability-slot";
const CONTRIBUTED = "gui-pane-side gui-pane-side--immersive gui-contributed-slot";

describe("sidebarPanelPresent", () => {
	const base = {
		panelId: "bot",
		hasScheduledPanel: false,
		hasCapabilityPanel: false,
		hasContributedPanel: (id: string) => id === "bot",
	};

	test("home is always present, plugin and plugin-owned panels only once contributed", () => {
		expect(sidebarPanelPresent({ ...base, panelId: "home" })).toBe(true);
		expect(sidebarPanelPresent({ ...base, panelId: null })).toBe(false);
		expect(sidebarPanelPresent({ ...base, panelId: "bot" })).toBe(true);
		// Nav metadata names the bot panel before its compiled bundle lands:
		// no contribution yet means the sidebar is not actually docked.
		expect(sidebarPanelPresent({ ...base, panelId: "bot", hasContributedPanel: () => false })).toBe(false);
		expect(sidebarPanelPresent({ ...base, panelId: "scheduled" })).toBe(false);
		expect(sidebarPanelPresent({ ...base, panelId: "scheduled", hasScheduledPanel: true })).toBe(true);
		expect(sidebarPanelPresent({ ...base, panelId: "capability" })).toBe(false);
		expect(sidebarPanelPresent({ ...base, panelId: "capability", hasCapabilityPanel: true })).toBe(true);
	});
});

describe("dockedPane", () => {
	test("picks the home pane for the home destination", () => {
		const root = keeper([HOME, SCHEDULED, CAPABILITY, CONTRIBUTED]);
		expect(dockedPane(root, "home")?.className).toBe(HOME);
	});

	test("picks the scheduled pane, not the home pane that mounts first", () => {
		const root = keeper([HOME, SCHEDULED, CAPABILITY]);
		expect(dockedPane(root, "scheduled")?.className).toBe(SCHEDULED);
	});

	test("picks the capability pane", () => {
		const root = keeper([HOME, SCHEDULED, CAPABILITY]);
		expect(dockedPane(root, "capability")?.className).toBe(CAPABILITY);
	});

	test("picks a plugin destination's own pane instead of the home pane", () => {
		// The regression: reading "the first pane that is not scheduled or
		// capability" resolved the zero-width home pane, so the bot lane's fold
		// animated a 2x2 box in the window corner.
		const root = keeper([HOME, SCHEDULED, CAPABILITY, CONTRIBUTED]);
		expect(dockedPane(root, "bot")?.className).toBe(CONTRIBUTED);
	});

	test("returns null when the docked pane is not mounted", () => {
		const root = keeper([HOME, SCHEDULED]);
		expect(dockedPane(root, "bot") === null).toBe(true);
		expect(dockedPane(root, "capability") === null).toBe(true);
	});

	test("returns null without a root", () => {
		expect(dockedPane(null, "home") === null).toBe(true);
		expect(dockedPane(undefined, "home") === null).toBe(true);
	});

	test("ignores a nested pane inside the docked one", () => {
		const root = keeper([SCHEDULED]);
		const nested = document.createElement("aside");
		nested.className = CONTRIBUTED;
		root.querySelector(".gui-scheduled-slot")?.append(nested);
		expect(dockedPane(root, "bot") === null).toBe(true);
		expect(dockedPane(root, "scheduled")?.className).toBe(SCHEDULED);
	});

	test("picks a resident contributed pane wrapped in [data-contributed-panel][data-promoted='true']", () => {
		const root = keeper([HOME, SCHEDULED]);
		const wrapper = document.createElement("div");
		wrapper.dataset.contributedPanel = "bot";
		wrapper.dataset.promoted = "true";
		const inner = document.createElement("aside");
		inner.className = "gui-pane-side";
		wrapper.append(inner);
		root.append(wrapper);
		expect(dockedPane(root, "bot")).toBe(inner);
	});
});
