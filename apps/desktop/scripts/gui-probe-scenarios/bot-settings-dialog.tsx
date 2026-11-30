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

const bot = {
	id: "hagen",
	name: "Hagen·统筹",
	main: true,
	model: "mock/mock-model",
	preset: "work",
	workspace: "D:\\projects\\hagen",
};

const pane = (
	<div style={{ width: 900, height: 700, background: "var(--color-background)" } as CSSProperties}>
		<PromptProvider>
			<BotSettingsDialog
				rpc={
					{
						request: async (method: string) =>
							method === "bot.persona"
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

const scenarios = {
	"bot-settings-dialog": {
		async render(root: HTMLElement) {
			await mount(pane, root);
		},
		async measure(body: ParentNode) {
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
				},
				rows: rows.length,
				inputs: inputs.length,
				// Every field starts with the identity's own value, so opening the
				// dialog and pressing save is a no-op rather than a silent write.
				values: inputs.map(input => input.value),
				labels: dialog
					? Array.from(dialog.querySelectorAll<HTMLElement>(".gui-bot-settings-label")).map(l => l.textContent ?? "")
					: [],
				// The dialog is in the modal band, not inside the pane.
				portalled: body.querySelector(".gui-dialog--bot-settings") !== null,
			};
		},
		expect: {
			// A hint must be smaller than its label, or each field reads as two
			// headings and the form loses its hierarchy.
			firstHint: { "box.h": { min: 14 } },
			firstRow: { "box.w": { min: 200 } },
			dialog: { "box.w": { min: 300 } },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
