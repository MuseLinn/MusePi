/**
 * The bot manage pane's inline thinking ladder: a real BotManagePane whose
 * model carries a four-rung ladder (models.detail stubbed), showing the
 * restored standalone slider row under the model picker. Dark and light.
 */
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";

const bot = {
	id: "hagen",
	name: "Hagen",
	avatar: "pet/heart",
	color: "#2563eb",
	model: "mock/alpha:max",
	preset: "work",
	workspace: "/tmp/hagen",
	main: true as const,
};

async function request(method: string, params?: unknown): Promise<unknown> {
	if (method === "bot.get") return { ...bot };
	if (method === "bot.upsert") return { ...bot, ...(params as object) };
	if (method === "bot.persona") return { identity: "", soul: "", user: "" };
	if (method === "models.listAvailable")
		return [{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" }];
	if (method === "models.detail") return { efforts: ["off", "low", "high", "max"] };
	if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
	if (method === "settings.get") return { modelRoles: { default: "mock/alpha" } };
	if (method === "memory.workspace") return { supported: true, files: [] };
	if (method === "notes.list") return [];
	if (method === "group.list") return [];
	return { ok: true };
}

const rpc = { request } as never;

function scene(dark: boolean): ReactNode {
	return (
		<div
			data-theme={dark ? "dark" : "light"}
			style={
				{
					width: 360,
					height: 640,
					background: "var(--color-background)",
					color: "var(--color-text)",
					padding: 12,
					overflow: "hidden",
					boxSizing: "border-box",
				} as CSSProperties
			}
		>
			<PromptProvider>
				<BotManagePane rpc={rpc} bot={bot} />
			</PromptProvider>
		</div>
	);
}

async function renderAndSettle(root: HTMLElement, dark: boolean): Promise<void> {
	await mount(scene(dark), root);
	for (let i = 0; i < 40; i++) {
		await sleep(100);
		if (root.querySelector("[data-bot-manage-thinking]")) break;
	}
	document.documentElement.dataset.theme = dark ? "dark" : "light";
	await sleep(300);
}

function measureThinking() {
	const row = document.querySelector("[data-bot-manage-thinking]");
	const value = document.querySelector("[data-bot-manage-thinking-value]");
	return {
		elements: {
			thinkingRow: readElement(row instanceof HTMLElement ? row : null),
			thinkingValue: readElement(value instanceof HTMLElement ? value : null),
			slider: readElement(document.querySelector("[data-bot-manage-thinking] [role='slider']")),
		},
	};
}

export default {
	"bot manage thinking dark": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await renderAndSettle(root, true);
			return undefined;
		},
		measure: measureThinking,
		expect: {
			thinkingRow: { "box.h": { min: 20 } },
		},
	},
	"bot manage thinking light": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await renderAndSettle(root, false);
			return undefined;
		},
		measure: measureThinking,
		expect: {
			thinkingRow: { "box.h": { min: 20 } },
		},
	},
} satisfies Record<string, GuiScenario>;
