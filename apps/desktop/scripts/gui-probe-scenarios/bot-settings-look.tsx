import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
/**
 * Visual of the bot settings dialog after the look pass: live-recolored
 * avatar, concrete Aora styles, circular tint dots, no outer colour box.
 */
import type { CSSProperties } from "react";
import { BotSettingsDialog } from "../../src/plugins/bot-lane/settings";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const bot = {
	id: "hagen",
	name: "Hagen·统筹",
	avatar: "aora/blob",
	color: "#2563eb",
	model: "mock/mock-model",
	preset: "work",
	workspace: "/tmp/hagen",
};

const rpc = {
	request: async (method: string) => {
		if (method === "models.listAvailable")
			return [{ id: "mock-model", name: "Mock Model", provider: "mock", providerLabel: "Mock" }];
		if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
		if (method === "bot.persona") return { identity: "统筹", soul: "先确认再动手。", user: "林，常驻上海。" };
		if (method === "cron.list") return { tasks: [], runs: [] };
		if (method === "bot.get") return { ...bot };
		return { ok: true };
	},
} as never;

const scenarios = {
	"bot settings dialog": {
		capture: ".gui-dialog--bot-settings, .gui-dialog",
		async render(root) {
			await mount(
				<div style={{ width: 900, height: 1100, background: "var(--color-background)" } as CSSProperties}>
					<PromptProvider>
						<BotSettingsDialog rpc={rpc} bot={bot} open onClose={() => {}} />
					</PromptProvider>
				</div>,
				root,
			);
			await sleep(300);
			return undefined;
		},
		measure(body) {
			const frame =
				body.querySelector<HTMLElement>(".gui-dialog--bot-settings") ??
				document.querySelector<HTMLElement>(".gui-dialog--bot-settings");
			const dialog =
				body.querySelector<HTMLElement>(".gui-bot-settings") ?? document.querySelector(".gui-bot-settings");
			const frameBox = frame?.getBoundingClientRect();
			const visible = (el: Element | null | undefined) => {
				if (!el || !frameBox) return false;
				const box = el.getBoundingClientRect();
				return box.height > 0 && box.top >= frameBox.top - 1 && box.bottom <= frameBox.bottom + 1;
			};
			const rows = dialog ? [...dialog.querySelectorAll(".gui-bot-settings-field")] : [];
			const persona = dialog?.querySelector<HTMLElement>("[data-bot-persona]") ?? null;
			const personaBox = persona?.getBoundingClientRect();
			let personaVisibleHeight = 0;
			if (personaBox && frameBox) {
				personaVisibleHeight = Math.max(
					0,
					Math.min(personaBox.bottom, frameBox.bottom) - Math.max(personaBox.top, frameBox.top),
				);
			}
			return {
				elements: {
					dialog: readElement(dialog),
					hero: readElement(dialog?.querySelector(".gui-bot-settings-hero") ?? null),
					lookPicker: dialog?.querySelector(".gui-bot-look") ? 1 : 0,
					dots: dialog?.querySelectorAll("[data-bot-tint]").length ?? 0,
					styles: dialog?.querySelectorAll("[data-bot-aora-shape]").length ?? 0,
					squareSwatch: dialog?.querySelectorAll("input[type='color']").length ?? 0,
					squareTintBox: getComputedStyle(dialog?.querySelector(".gui-bot-settings-face") ?? document.body)
						.boxShadow,
					modelVisible: visible(rows[0]),
					presetVisible: visible(rows[1]),
					folderVisible: visible(rows[2]),
					persona: readElement(persona),
					personaVisible: visible(persona),
					personaVisibleHeight: Math.round(personaVisibleHeight),
					personaClippedStrip: Boolean(
						personaBox && personaVisibleHeight > 0 && personaVisibleHeight < 40 && personaBox.height > 60,
					),
					usesSharedField: Boolean(
						dialog?.querySelector(".gui-field") && dialog?.querySelector("textarea.gui-input"),
					),
				},
			};
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
