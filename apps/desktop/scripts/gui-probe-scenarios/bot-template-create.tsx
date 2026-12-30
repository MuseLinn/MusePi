import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
/**
 * Creating a bot from a template.
 *
 * The template row is the first question of the create dialog, and picking one
 * must visibly fill the form: the name starts from the template's, the hint
 * under the picker says what the template gives you. A picker that opens but
 * writes nothing — or a dialog where the template list never arrives — reads
 * fine in a screenshot and fails the person at the only moment it matters.
 */
import type { CSSProperties } from "react";
import { BotSettingsDialog } from "../../src/plugins/bot-lane/settings";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

const scenarios = {
	"bot-template-create": {
		async render(root: HTMLElement) {
			const host = (
				<div style={{ width: 900, height: 760, background: "var(--color-background)" } as CSSProperties}>
					<PromptProvider>
						<BotSettingsDialog
							rpc={
								{
									request: async (method: string) => {
										if (method === "bot.templates")
											return [
												{
													id: "researcher",
													name: "Researcher",
													description: "Reads sources, checks claims.",
													title: "Researcher",
													color: "#0ea5e9",
													persona: {
														identity: "You are a research assistant.",
														soul: "Prefer primary sources.",
													},
												},
												{ id: "coder", name: "Coder", description: "Implements changes." },
											];
										if (method === "bot.persona") throw new Error('unknown bot "draft-vault"');
										if (method === "models.listAvailable") return [];
										if (method === "presets.list") return { modes: [] };
										if (method === "cron.list") return { tasks: [], runs: [] };
										if (method === "memory.workspace")
											return { supported: false, root: "", slug: "", workspaces: [], files: [] };
										if (method === "bot.get") return null;
										return { ok: true };
									},
								} as never
							}
							bot={{ id: "draft-vault", name: "" }}
							draft
							open
							onClose={() => {}}
						/>
					</PromptProvider>
				</div>
			);
			await mount(host, root);
			await new Promise(resolve => setTimeout(resolve, 200));
			const body = document.body;
			body.querySelector<HTMLElement>("[data-bot-picker='template']")?.click();
			await new Promise(resolve => setTimeout(resolve, 400));
			body.querySelector<HTMLElement>("[data-bot-picker-value='researcher']")?.click();
			await new Promise(resolve => setTimeout(resolve, 200));
		},
		async measure(body: ParentNode) {
			const trigger = body.querySelector<HTMLElement>("[data-bot-picker='template']");
			const nameInput = body.querySelector<HTMLInputElement>(".gui-bot-settings-name-input");
			const hints = [...body.querySelectorAll<HTMLElement>(".gui-bot-settings-hint")].map(
				node => node.textContent ?? "",
			);
			return {
				elements: {
					trigger: readElement(trigger),
				},
				// The pick landed: the trigger carries the template id, the name
				// field starts from the template's name, and its description is
				// the hint under the picker.
				triggerValue: trigger?.dataset.botPickerValue ?? null,
				nameValue: nameInput?.value ?? null,
				hintShown: hints.some(text => text.includes("Reads sources")),
			};
		},
		expect: {
			trigger: { "box.w": { min: 200 }, "box.h": { min: 28 } },
			triggerValue: "researcher",
			nameValue: "Researcher",
			hintShown: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
