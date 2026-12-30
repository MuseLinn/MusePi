import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
/**
 * Bot manage pane engine picker + model settings local-agents area:
 * the agent-rail picker opened on the bound local category with Codex's
 * enumerated models in the right list, the resolved-default trailing text on
 * an unset model, and the global Local Agents management rows.
 */
import type { CSSProperties, ReactNode } from "react";
import { LocalAgentsPane } from "../../src/plugins/ui-settings-models/local-agents";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const baseBot = {
	id: "hagen",
	name: "Hagen",
	avatar: "pet/heart",
	color: "#2563eb",
	model: "mock/alpha:max",
	preset: "work",
	workspace: "/tmp/hagen",
	main: true as const,
};

const localRows = [
	{
		id: "opencode",
		name: "OpenCode",
		kind: "acp",
		command: "/usr/bin/opencode",
		detected: true,
		loginState: true,
		drivable: true,
	},
	{
		id: "codex",
		name: "Codex",
		kind: "codex",
		command: "/usr/bin/codex",
		detected: true,
		loginState: false,
		drivable: true,
		models: ["gpt-5-codex", "gpt-5-mini"],
	},
	{ id: "kimi", name: "Kimi Code", kind: "acp", detected: false, loginState: null, drivable: true },
];

function paneRequest(bot: typeof baseBot & { engine?: string }) {
	return async (method: string, params?: unknown): Promise<unknown> => {
		if (method === "bot.get") return { ...bot };
		if (method === "bot.upsert") return { ...bot, ...(params as object) };
		if (method === "bot.persona") return { identity: "", soul: "", user: "" };
		if (method === "models.listAvailable")
			return [
				{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" },
				{ id: "beta", name: "Beta", provider: "mock", providerLabel: "Mock", isDefault: true },
			];
		if (method === "models.detail") return { efforts: ["off", "low", "high", "max"] };
		if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
		if (method === "settings.get") return { modelRoles: {} };
		if (method === "localAgents.list" || method === "localAgents.refresh") return localRows;
		if (method === "memory.workspace") return { supported: true, files: [] };
		if (method === "notes.list") return [];
		if (method === "group.list") return [];
		return { ok: true };
	};
}

function frame(child: ReactNode): ReactNode {
	return (
		<div
			style={
				{
					width: 360,
					height: 760,
					background: "var(--color-background)",
					color: "var(--color-text)",
					padding: 12,
					overflow: "hidden",
					boxSizing: "border-box",
				} as CSSProperties
			}
		>
			{child}
		</div>
	);
}

async function openEngineLocal(bot: typeof baseBot & { engine?: string }): Promise<void> {
	const host = document.body;
	host.querySelector<HTMLElement>('[data-bot-picker="model"]')?.click();
	for (let i = 0; i < 30 && host.querySelector('[data-bot-picker-category="local:codex"]') === null; i++)
		await sleep(50);
	host.querySelector<HTMLElement>("[data-bot-picker-category='local:codex']")?.click();
	await sleep(250);
}

export default {
	"bot manage engine local category": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const bound = { ...baseBot, engine: "local:opencode" };
			await mount(
				frame(
					<PromptProvider>
						<BotManagePane rpc={{ request: paneRequest(bound) } as never} bot={bound} />
					</PromptProvider>,
				),
				root,
			);
			for (let i = 0; i < 40; i++) {
				await sleep(100);
				if (root.querySelector('[data-bot-picker="model"]')) break;
			}
			await openEngineLocal(bound);
		},
		measure() {
			const panel = document.querySelector<HTMLElement>(".gui-bot-picker-panel");
			const options = [...document.querySelectorAll<HTMLElement>("[data-bot-picker-kind='option']")].map(
				row => row.dataset.botPickerValue ?? "",
			);
			const active = document.querySelector<HTMLElement>("[data-bot-picker-category][aria-selected='true']");
			const head = document.querySelector<HTMLElement>("[data-bot-picker-category-head]");
			return {
				elements: { panel: readElement(panel) },
				activeCategoryId: active?.dataset.botPickerCategory ?? "",
				headCategoryId: head?.dataset.botPickerCategoryHead ?? "",
				optionValues: options,
				panelText: panel?.textContent ?? "",
			};
		},
		expect: {
			activeCategoryId: "local:codex",
			headCategoryId: "local:codex",
			optionValues: ["local:codex", "local:codex/gpt-5-codex", "local:codex/gpt-5-mini"],
		},
	},
	"bot manage default model trailing": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const unset = { ...baseBot, model: undefined as unknown as string };
			await mount(
				frame(
					<PromptProvider>
						<BotManagePane rpc={{ request: paneRequest(unset) } as never} bot={unset} />
					</PromptProvider>,
				),
				root,
			);
			for (let i = 0; i < 40; i++) {
				await sleep(100);
				if (root.querySelector('[data-bot-picker="model"]')?.textContent?.includes("mock/beta")) break;
			}
			await sleep(200);
		},
		measure() {
			const trigger = document.querySelector<HTMLElement>('[data-bot-picker="model"]');
			return {
				elements: { trigger: readElement(trigger) },
				triggerText: trigger?.textContent ?? "",
				hasResolvedDefault: trigger?.textContent?.includes("mock/beta") ?? false,
			};
		},
		expect: {
			hasResolvedDefault: true,
		},
	},
	"model settings local agents area": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const rpc = {
				request: async (method: string) => {
					if (method === "localAgents.list" || method === "localAgents.refresh")
						return [
							{
								id: "claude",
								name: "Claude Code",
								kind: "claude",
								command: "/bin/claude",
								version: "2.1.340",
								signedIn: true,
								drivable: false,
							},
							{
								id: "codex",
								name: "Codex",
								kind: "codex",
								command: "/bin/codex",
								version: "0.42.0",
								signedIn: false,
								drivable: true,
							},
						];
					if (method === "localAgents.customList") return [];
					return { ok: true };
				},
			};
			await mount(frame(<LocalAgentsPane rpc={rpc as never} />), root);
			for (let i = 0; i < 40; i++) {
				await sleep(100);
				if (root.querySelector("[data-local-agent-row='codex']")) break;
			}
			await sleep(200);
		},
		measure() {
			const area = document.querySelector<HTMLElement>("[data-local-agents]");
			const text = area?.textContent ?? "";
			return {
				elements: { area: readElement(area) },
				hasCodex: text.includes("Codex"),
				hasDrivable: text.includes("驱动可用"),
				hasNoDriver: text.includes("暂无驱动"),
			};
		},
		expect: {
			hasCodex: true,
			hasDrivable: true,
			hasNoDriver: true,
		},
	},
} satisfies Record<string, GuiScenario>;
