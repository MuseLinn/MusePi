/**
 * Visual of the create-bot dialog after the look redesign: live preview,
 * one name field, circular tint dots. Not a behaviour check — that lives
 * in bot-create.tsx.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";
import { BotSettingsDialog } from "../../src/plugins/bot-lane/settings";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";

const rpc = {
	request: async (method: string) => {
		if (method === "models.listAvailable")
			return [{ id: "mock-model", name: "Mock Model", provider: "mock", providerLabel: "Mock" }];
		if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
		if (method === "bot.avatarGenerate")
			return {
				candidates: ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII="],
				failures: [],
			};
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
			document.querySelector<HTMLElement>('[data-bot-face-id="pet"]')?.click();
			await sleep(150);
			document.querySelector<HTMLElement>('[data-bot-tint="#2563eb"]')?.click();
			document.querySelector<HTMLElement>('[data-bot-pet-body="heart"]')?.click();
			await sleep(250);
			return undefined;
		},
		measure(body) {
			const dialog = body.querySelector<HTMLElement>(".gui-bot-settings") ?? document.querySelector(".gui-bot-settings");
			const tools = dialog?.querySelector(".gui-bot-colors-tools");
			return {
				elements: {
					dialog: readElement(dialog),
					hero: readElement(dialog?.querySelector(".gui-bot-settings-hero") ?? null),
					name: readElement(dialog?.querySelector(".gui-bot-settings-name-input") ?? null),
					dots: dialog?.querySelectorAll("[data-bot-tint]").length ?? 0,
					randomInTools: tools?.querySelectorAll("[data-bot-look-random]").length ?? 0,
					paletteInTools: tools?.querySelectorAll("[data-bot-color-custom]").length ?? 0,
					randomRow: dialog?.querySelectorAll(".gui-bot-look-actions [data-bot-look-random]").length ?? 0,
					squareSwatch: dialog?.querySelectorAll("input[type='color']").length ?? 0,
				},
			};
		},
	},
	"create bot dialog palette": {
		capture: "viewport",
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
			document.querySelector<HTMLElement>('[data-bot-face-id="pet"]')?.click();
			await sleep(100);
			document.querySelector<HTMLElement>('[data-bot-tint="#2563eb"]')?.click();
			document.querySelector<HTMLElement>('[data-bot-pet-body="heart"]')?.click();
			await sleep(150);
			document.querySelector<HTMLElement>("[data-bot-color-custom]")?.click();
			for (let i = 0; i < 30; i++) {
				if (document.querySelector(".gui-menu-popup--entered")) break;
				await sleep(50);
			}
			// Native HEX value tracking does not update React state in this
			// probe; the shared panel's jade preset is a reliable onChange path
			// (same as the appearance unit test).
			document.querySelector<HTMLElement>('.gui-cp-preset[title="#44b782"]')?.click();
			await sleep(250);
			return undefined;
		},
		measure(body) {
			const picker = body.querySelector<HTMLElement>(".gui-color-picker") ?? document.querySelector(".gui-color-picker");
			const popup = body.querySelector<HTMLElement>(".gui-menu-popup") ?? document.querySelector(".gui-menu-popup");
			const dialog = body.querySelector<HTMLElement>(".gui-bot-settings") ?? document.querySelector(".gui-bot-settings");
			const heroFace = dialog?.querySelector<HTMLElement>(".gui-bot-settings-face") ?? null;
			const style = popup ? getComputedStyle(popup) : null;
			const a = picker?.getBoundingClientRect();
			const b = heroFace?.getBoundingClientRect();
			const overlapsHero = Boolean(
				a &&
					b &&
					a.width > 0 &&
					b.width > 0 &&
					a.left < b.right &&
					a.right > b.left &&
					a.top < b.bottom &&
					a.bottom > b.top,
			);
			return {
				elements: {
					picker: readElement(picker),
					popup: readElement(popup),
					hero: readElement(dialog?.querySelector(".gui-bot-settings-hero") ?? null),
					heroFace: readElement(heroFace),
					coversHero: overlapsHero,
					pickerBelowHero: Boolean(a && b && a.top >= b.bottom - 1),
					customPressed: dialog?.querySelector("[data-bot-color-custom]")?.getAttribute("aria-pressed") ?? "",
					popupClass: popup?.className ?? "",
					popupOpacity: style?.opacity ?? "",
					popupZ: style?.zIndex ?? "",
				},
			};
		},
	},
	"create bot dialog library tab generate": {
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
			await sleep(200);
			// Open the 头像库 tab (shared BotLookTabs shell).
			const tabBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find(b =>
				b.textContent?.includes("头像库"),
			);
			tabBtn?.click();
			await sleep(250);
			// Generate a candidate under the draft id, then 使用 it as the photo.
			const prompt = document.querySelector<HTMLInputElement>("[data-bot-avatar-generate-prompt]");
			if (prompt) {
				const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
				setter?.call(prompt, "一只橘猫头像");
				prompt.dispatchEvent(new Event("input", { bubbles: true }));
			}
			await sleep(120);
			document.querySelector<HTMLElement>("[data-bot-avatar-generate]")?.click();
			await sleep(400);
			document.querySelector<HTMLElement>("[data-bot-avatar-candidate-use]")?.click();
			await sleep(300);
			return undefined;
		},
		measure(body) {
			const dialog = body.querySelector<HTMLElement>(".gui-bot-settings") ?? document.querySelector(".gui-bot-settings");
			return {
				elements: {
					dialog: readElement(dialog),
					library: readElement(dialog?.querySelector("[data-bot-avatar-library]") ?? null),
				},
				generatePromptPresent:
					dialog?.querySelector("[data-bot-avatar-generate-prompt]") !== null &&
					dialog?.querySelector("[data-bot-avatar-generate-prompt]") !== undefined,
				candidatePresent: dialog?.querySelector("[data-bot-avatar-candidate-use]") !== null,
				heroPhotoImg:
					dialog?.querySelector(".gui-bot-settings-face img") !== null &&
					dialog?.querySelector(".gui-bot-settings-face img") !== undefined,
				tabCount: dialog?.querySelectorAll(".gui-bot-look-pop-tabs [role='radio']").length ?? 0,
			};
		},
		expect: {
			generatePromptPresent: true,
			candidatePresent: true,
			heroPhotoImg: true,
			tabCount: 3,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
