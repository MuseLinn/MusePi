/**
 * The right rail in the bot lane vs the workbench, fed the full shipped
 * panel-tab contribution set.
 *
 * Regression frame for the duplicate plug entries: git/jobs/review/
 * trajectory each rendered twice — once as their registry surface, once
 * as a generic plug launcher for the plugin tab that supplies the body.
 * In the bot lane the plug twin also bypassed the registry's
 * workbench-only gate, reopening git/review/trajectory there. The dedupe
 * lives in slot selection (HOST_OWNED_PANEL_SLOTS): these frames pin the
 * rendered result — no plug buttons in either lane, workbench-only faces
 * absent only in the bot lane.
 */
import type { ReactNode } from "react";
import { t, type TranslationKey } from "@musepi/client-core";
import type { SlotComponent } from "@musepi/client-core/src/lib/slot-registry";
import { surfaceById } from "@musepi/client-core/src/lib/surfaces/registry";
import { RightRail } from "@musepi/client-ui-layout/src/client/RightRail";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

/** The shipped panel.tab.* contributions, as extensions.list reports them. */
const extTabs: SlotComponent[] = [
	{ slot: "panel.tab.files", extensionId: "file-workspace", code: "c" },
	{ slot: "panel.tab.browser", extensionId: "browser-ui", code: "c" },
	{ slot: "panel.tab.notes", extensionId: "panel-notes", code: "c" },
	{ slot: "panel.tab.artifacts", extensionId: "panel-artifacts", code: "c" },
	{ slot: "panel.tab.jobs", extensionId: "panel-jobs", code: "c" },
	{ slot: "panel.tab.git", extensionId: "panel-git", code: "c" },
	{ slot: "panel.tab.review", extensionId: "panel-review", code: "c" },
	{ slot: "panel.tab.trajectory", extensionId: "panel-trajectory", code: "c" },
	{ slot: "panel.tab.compaction", extensionId: "compaction-summary", code: "c", availability: "on-demand" },
	{ slot: "panel.tab.android-emulator", extensionId: "android-emulator", code: "c", availability: "on-demand" },
];

const rail = (lane: "workbench" | "bot"): ReactNode => (
	<div style={{ display: "flex", justifyContent: "flex-end", height: 760 }}>
		<RightRail
			rpc={null}
			sessionId="session-1"
			cwd="C:\\proj"
			lane={lane}
			rightPanelOpen={false}
			terminalOpen={false}
			onToggleTerminal={() => {}}
			onSelect={() => {}}
			onToggleRightPanel={() => {}}
			extTabs={extTabs}
		/>
	</div>
);

function railFacts(body: ParentNode) {
	const labels = Array.from(
		body.querySelectorAll<HTMLButtonElement>(".gui-right-rail-group .gui-right-rail-btn"),
		button => button.getAttribute("aria-label") ?? "",
	);
	const surfaceLabel = (id: string): string => t((surfaceById(id)?.label ?? id) as TranslationKey);
	return {
		labels,
		plugCount: labels.filter(label => label.startsWith("panel.tab.")).length,
		git: labels.includes(surfaceLabel("git")),
		trajectory: labels.includes(surfaceLabel("trajectory")),
		review: labels.includes(surfaceLabel("review")),
		jobs: labels.includes(surfaceLabel("jobs")),
		context: labels.includes(surfaceLabel("context")),
		files: labels.includes(surfaceLabel("files")),
	};
}

const scenarios = {
	"bot-lane-right-rail": {
		capture: ".gui-right-rail",
		async render(root: HTMLElement) {
			await mount(rail("bot"), root);
		},
		async measure(body: ParentNode) {
			return { ...railFacts(body) };
		},
		expect: {
			plugCount: 0,
			git: false,
			trajectory: false,
			review: false,
			context: true,
			files: true,
		},
	},
	"workbench-right-rail": {
		capture: ".gui-right-rail",
		async render(root: HTMLElement) {
			await mount(rail("workbench"), root);
		},
		async measure(body: ParentNode) {
			return { ...railFacts(body) };
		},
		expect: {
			plugCount: 0,
			git: true,
			trajectory: true,
			review: true,
			context: true,
			files: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
