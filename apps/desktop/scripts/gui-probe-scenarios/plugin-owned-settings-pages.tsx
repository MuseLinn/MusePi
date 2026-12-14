/**
 * Settings pages that became plugin-owned, rendered from real component code.
 *
 * These two moved out of the host during the settings-plugin migration. A unit
 * test can show the registration payload; only a real render shows whether the
 * page still has the shape it had before the move — a title above its body and
 * no leftover wrapper from the old host shell.
 *
 * Run at the settings column's own width (`--width 900`): the rows are
 * `justify-between`, so a wider mount pushes the trailing control away from the
 * label and reads as a layout bug that is not there.
 */
import { t } from "@musepi/client-core";
import AgentPresetPage from "../../src/plugins/ui-agent-preset/page";
import NotificationsSettingsPage from "../../src/plugins/ui-account-notifications/page";
import SubagentsSettingsPage from "../../src/plugins/ui-settings-subagent/page";
import { act } from "react";
import { type GuiScenario, measure, mount, sleep } from "../gui-probe-helpers";

/** Daemon stand-in carrying enough schema to render these pages' bodies: both
 *  render `SchemaTabSection`, which reads `settings.schema` then `settings.get`,
 *  so an empty answer would show an empty page and prove nothing. */
function stubRpc(): never {
	const rows = [
		{
			key: "subagent.maxConcurrent",
			type: "number",
			default: 4,
			ui: { tab: "tasks", group: "Limits", label: "Max concurrent subagents" },
		},
		{
			key: "subagent.isolation",
			type: "enum",
			values: ["none", "worktree"],
			default: "none",
			ui: { tab: "tasks", group: "Isolation", label: "Isolation" },
		},
	] as const;
	return {
		request: async (method: string) => {
			if (method === "settings.schema") return { tasks: rows, modes: rows };
			if (method === "settings.get") return { "subagent.maxConcurrent": 4, "subagent.isolation": "none" };
			if (method === "models.catalog" || method === "models.list") return [];
			if (method === "presets.list") return [];
			return {};
		},
		addEventListener: () => () => {},
	} as never;
}

const SELECTORS = {
	title: ".gui-settings-page-title",
	desc: ".gui-settings-page-desc",
	row: ".gui-settings-row",
	schemaCard: ".gui-schema-card",
	select: "select",
};

export default {
	"settings-subagents": {
		async render(root) {
			await mount(<SubagentsSettingsPage rpc={stubRpc()} />, root);
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				titleText: body.querySelector(SELECTORS.title)?.textContent ?? null,
				// Title convergence (#W283): no in-page big title — the resident
				// header slot names the section; the first group label opens.
				pageTitleCount: body.querySelectorAll(SELECTORS.title).length,
				firstGroupLabel: body.querySelector(".gui-settings-group-label")?.textContent?.trim() ?? null,
			};
		},
		expect: {
			pageTitleCount: 0,
			row: { display: "flex" },
		},
	},

	"ui-agent-preset": {
		async render(root) {
			await mount(<AgentPresetPage rpc={stubRpc()} onCreateChat={() => {}} />, root);
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				titleText: body.querySelector(SELECTORS.title)?.textContent ?? null,
				pageTitleCount: body.querySelectorAll(SELECTORS.title).length,
			};
		},
		expect: {
			// No in-page big title (#W283); the informative desc line remains
			// as the weak pre-group note (asserted via the desc element box).
			pageTitleCount: 0,
			desc: { display: "block", "box.w": { min: 200 } },
		},
	},
	"notifications-test-button": {
		// Pressing 发送测试通知 used to append a result paragraph beside the
		// control, so the row widened and the button slid ~70px left the moment
		// the answer arrived (`left` 706 → 635 at 900px). The outcome is the
		// button's own glyph morphing plus the card that lands; nothing beside it
		// may move. The button is measured across the press, not just after it.
		async render(root) {
			localStorage.setItem("musepi-gui-notify", "1");
			localStorage.setItem("musepi-gui-notify-toast", "1");
			await mount(<NotificationsSettingsPage rpc={stubRpc()} />, root);
			await sleep(120);
			const button = testButton(root);
			const before = button?.getBoundingClientRect();
			await clickButton(button);
			await sleep(420);
			const after = button?.getBoundingClientRect();
			document.getElementById("root")!.dataset.probeJson = JSON.stringify({
				before: before ? { left: Math.round(before.left), width: Math.round(before.width) } : null,
				after: after ? { left: Math.round(after.left), width: Math.round(after.width) } : null,
			});
		},
		async measure(body) {
			const probe = JSON.parse(document.getElementById("root")!.dataset.probeJson ?? "{}");
			const button = testButton(body);
			const row = button?.closest(".gui-settings-row");
			return {
				elements: {
					button: button
						? {
								box: {
									w: Math.round(button.getBoundingClientRect().width),
									left: Math.round(button.getBoundingClientRect().left),
								},
							}
						: null,
				},
				movedBy: probe.before && probe.after ? probe.after.left - probe.before.left : null,
				widthDelta: probe.before && probe.after ? probe.after.width - probe.before.width : null,
				// The row keeps its label column and the control — a third child is
				// the result paragraph that used to push the button.
				rowChildren: row ? row.children.length : null,
				// #W283: the in-page big title is gone (header slot names the page).
				hasHeading: body.querySelector(".gui-settings-page-title") !== null,
			};
		},
		expect: {
			button: { "box.w": { min: 100 }, "box.left": { min: 400 } },
			// Zero: the press reports inside the button and in its label column.
			movedBy: 0,
			widthDelta: 0,
			rowChildren: 2,
			hasHeading: false,
		},
	},
} satisfies Record<string, GuiScenario>;

/** The test-notification control, found by its own visible label. */
function testButton(root: ParentNode): HTMLButtonElement | null {
	return (
		Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(node =>
			(node.textContent ?? "").includes("发送测试通知"),
		) ?? null
	);
}

async function clickButton(button: HTMLButtonElement | null): Promise<void> {
	await act(async () => {
		button?.click();
		await sleep(40);
	});
}
