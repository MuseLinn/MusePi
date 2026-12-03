/**
 * Visual of the create-bot dialog after the look redesign: live preview,
 * one name field, circular tint dots. Not a behaviour check — that lives
 * in bot-create.tsx.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";
import { BotSettingsDialog } from "../../src/plugins/bot-lane/settings";
import { PromptProvider } from "../../src/lib/prompt-dialog";

const rpc = {
	request: async (method: string) => {
		if (method === "models.listAvailable")
			return [{ id: "mock-model", name: "Mock Model", provider: "mock", providerLabel: "Mock" }];
		if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
		return { ok: true };
	},
} as never;

const scenarios = {
	"create bot dialog": {
		capture: ".gui-dialog--bot-create, .gui-dialog--bot-settings, .gui-dialog",
		async render(root) {
			await mount(
				<div style={{ width: 900, height: 920, background: "var(--color-background)" } as CSSProperties}>
					<PromptProvider>
						<BotSettingsDialog
							rpc={rpc}
							bot={{ id: "draft-bot", name: "" }}
							draft
							open
							onClose={() => {}}
						/>
					</PromptProvider>
				</div>,
				root,
			);
			const input = document.querySelector<HTMLInputElement>(".gui-bot-settings-name-input");
			if (input) {
				const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
				setter?.call(input, "Hagen");
				input.dispatchEvent(new Event("input", { bubbles: true }));
			}
			await sleep(150);
			document.querySelector<HTMLElement>('[data-bot-face-id="aora"]')?.click();
			await sleep(150);
			document.querySelector<HTMLElement>('[data-bot-tint="#2563eb"]')?.click();
			document.querySelector<HTMLElement>('[data-bot-aora-shape="blob"]')?.click();
			await sleep(250);
			return undefined;
		},
		measure(body) {
			const dialog = body.querySelector<HTMLElement>(".gui-bot-settings") ?? document.querySelector(".gui-bot-settings");
			return {
				elements: {
					dialog: readElement(dialog),
					hero: readElement(dialog?.querySelector(".gui-bot-settings-hero") ?? null),
					name: readElement(dialog?.querySelector(".gui-bot-settings-name-input") ?? null),
					dots: dialog?.querySelectorAll("[data-bot-tint]").length ?? 0,
					squareSwatch: dialog?.querySelectorAll("input[type='color']").length ?? 0,
				},
			};
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
