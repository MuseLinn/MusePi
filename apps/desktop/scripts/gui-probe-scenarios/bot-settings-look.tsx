/**
 * Visual of the bot settings dialog after the look pass: live-recolored
 * avatar, concrete Aora styles, circular tint dots, no outer colour box.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";
import { PromptProvider } from "../../src/lib/prompt-dialog";
import { BotSettingsDialog } from "../../src/plugins/bot-lane/settings";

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
				<div style={{ width: 900, height: 920, background: "var(--color-background)" } as CSSProperties}>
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
			const dialog = body.querySelector<HTMLElement>(".gui-bot-settings") ?? document.querySelector(".gui-bot-settings");
			return {
				elements: {
					dialog: readElement(dialog),
					hero: readElement(dialog?.querySelector(".gui-bot-settings-hero") ?? null),
					dots: dialog?.querySelectorAll("[data-bot-tint]").length ?? 0,
					styles: dialog?.querySelectorAll("[data-bot-aora-shape]").length ?? 0,
					squareSwatch: dialog?.querySelectorAll("input[type='color']").length ?? 0,
					squareTintBox: getComputedStyle(dialog?.querySelector(".gui-bot-settings-face") ?? document.body)
						.boxShadow,
				},
			};
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
