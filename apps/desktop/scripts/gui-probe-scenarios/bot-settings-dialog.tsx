/**
 * A bot's settings dialog, rendered with the real stylesheets.
 *
 * The dialog exists because the lane's list has no room for the identity's
 * other fields, so what this must prove is that they are (a) all present, (b)
 * labelled, and (c) readable — a form whose hints collide with its inputs is
 * the failure mode of a two-column layout in a narrow dialog.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";
import { BotSettingsDialog } from "../../src/plugins/bot-lane/settings";
import { PromptProvider } from "../../src/lib/prompt-dialog";

const baseBot = {
	id: "hagen",
	name: "Hagen·统筹",
	main: true,
	model: "mock/mock-model",
	preset: "work",
	workspace: "D:\\projects\\hagen",
};

const paneFor = (bot: typeof baseBot) => (
	<div style={{ width: 900, height: 700, background: "var(--color-background)" } as CSSProperties}>
		<PromptProvider>
			<BotSettingsDialog
				rpc={
					{
						request: async (method: string) =>
							method === "cron.list"
								? {
										tasks: [
											{ id: "r1", name: "每日梳理配色", enabled: true, botId: "hagen", state: { nextRunAt: Date.now() + 5_400_000 } },
											// Another bot's routine: the dialog is about THIS bot.
											{ id: "r2", name: "别人的任务", enabled: true, botId: "leo", state: {} },
										],
										runs: [],
									}
								: method === "bot.persona"
								? { identity: "统筹", soul: "先确认再动手。", user: "林，常驻上海。" }
								: method === "models.list"
								? [{ provider: "mock", models: [{ id: "mock-model", label: "Mock Model" }] }]
								: method === "presets.list"
									? [{ id: "work", name: "Work" }]
									: { ok: true },
					} as never
				}
				bot={bot}
				open
				onClose={() => {}}
			/>
		</PromptProvider>
	</div>
);

/** The parts of the dialog every scenario reads: fields, labels, visibility. */
function measureDialog(body: ParentNode) {
	const dialog = body.querySelector<HTMLElement>(".gui-bot-settings");
	const rows = dialog ? Array.from(dialog.querySelectorAll<HTMLElement>(".gui-bot-settings-row")) : [];
	const inputs = dialog ? Array.from(dialog.querySelectorAll<HTMLInputElement>(".gui-bot-settings-input")) : [];
	const hints = dialog ? Array.from(dialog.querySelectorAll<HTMLElement>(".gui-bot-settings-hint")) : [];
	return {
		elements: {
			dialog: readElement(dialog),
			hero: readElement(dialog?.querySelector(".gui-bot-settings-hero") ?? null),
			firstRow: readElement(rows[0] ?? null),
			firstHint: readElement(hints[0] ?? null),
			// The placement group holds the pin (always) and the hide (not for
			// the main bot); both are measured so a missing group is visible.
			placement: readElement(dialog?.querySelectorAll(".gui-bot-settings-switchrow")?.[0] ?? null),
			hideRow: readElement(dialog?.querySelectorAll(".gui-bot-settings-switchrow")?.[1] ?? null),
			// The routines summary: only this bot's tasks. It adds no text field —
			// it is a list, not another identity field — but each row now carries
			// its own pause and run controls.
			routineIds: [...(dialog?.querySelectorAll<HTMLElement>("[data-routine-id]") ?? [])].map(
				node => node.dataset.routineId ?? "",
			),
			routineActions: [...(dialog?.querySelectorAll<HTMLElement>("[data-routine-action]") ?? [])].map(node => ({
				action: node.dataset.routineAction ?? "",
				checked: node.getAttribute("aria-checked"),
			})),
		},
		rows: rows.length,
		inputs: inputs.length,
		// Every field starts with the identity's own value, so opening the
		// dialog and pressing save is a no-op rather than a silent write.
		values: inputs.map(input => input.value),
		labels: dialog
			? Array.from(dialog.querySelectorAll<HTMLElement>(".gui-bot-settings-label")).map(l => l.textContent ?? "")
			: [],
		// Visibility is a switch and reports its own state; a missing control is
		// the bug this reads for, since the main bot legitimately has none.
		hideSwitch: dialog?.querySelector<HTMLElement>("[data-bot-hidden]")?.dataset.botHidden ?? null,
		// One lane, one shape: a settings block is a card, and the hero is a
		// header above them rather than a card of its own.
		firstRowHasBorder: rows[0] ? getComputedStyle(rows[0]).borderTopWidth !== "0px" : null,
		heroHasBorder: (() => {
			const hero = dialog?.querySelector<HTMLElement>(".gui-bot-settings-hero");
			return hero ? getComputedStyle(hero).borderTopWidth !== "0px" : null;
		})(),
		pinSwitch: dialog?.querySelector<HTMLElement>("[data-bot-pinned]")?.dataset.botPinned ?? null,
		// The dialog is in the modal band, not inside the pane.
		portalled: body.querySelector(".gui-dialog--bot-settings") !== null,
	};
}

const scenarios = {
	"bot-settings-dialog": {
		async render(root: HTMLElement) {
			await mount(paneFor({ ...baseBot, main: false }), root);
		},
		async measure(body: ParentNode) {
			return measureDialog(body);
		},
		expect: {
			// A hint must be smaller than its label, or each field reads as two
			// headings and the form loses its hierarchy.
			firstHint: { "box.h": { min: 14 } },
			firstRow: { "box.w": { min: 200 } },
			dialog: { "box.w": { min: 300 } },
			placement: { "box.w": { min: 200 } },
			hideRow: { "box.w": { min: 200 } },
		},
	},
	// The main bot has no switch: hiding the one the lane opens on would leave
	// it opening on nothing, and the daemon refuses it — so the dialog must not
	// offer it either.
	"bot-settings-dialog-main": {
		async render(root: HTMLElement) {
			await mount(paneFor({ ...baseBot, main: true }), root);
		},
		async measure(body: ParentNode) {
			return measureDialog(body);
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
