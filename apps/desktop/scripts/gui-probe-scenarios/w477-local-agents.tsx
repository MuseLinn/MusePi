/**
 * W477 probes: Local agents settings pane (compact status rows, model counts,
 * no retired detection-only copy) and a bot bound to a local CLI showing the
 * engine badge, engine name in the picker trigger, and the CLI-default row
 * beside enumerated models.
 */
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
import type { CSSProperties, ReactNode } from "react";
import { LocalAgentsPane } from "../../src/plugins/ui-settings-models/local-agents";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

function Frame({ children }: { children: ReactNode }): ReactNode {
	return (
		<div
			style={
				{
					width: "min(920px, calc(100vw - 64px))",
					padding: "24px 28px",
					boxSizing: "border-box",
					background: "var(--color-background)",
					color: "var(--color-text)",
				} as CSSProperties
			}
		>
			{children}
		</div>
	);
}

const agentRows = [
	{
		id: "claude",
		name: "Claude Code",
		kind: "claude",
		command: "/bin/claude",
		version: "2.1.340",
		signedIn: true,
		loginFlow: "browser",
		logoutGuided: true,
		drivable: true,
	},
	{
		id: "codex",
		name: "Codex",
		kind: "codex",
		command: "/bin/codex",
		version: "0.174.0",
		signedIn: true,
		loginFlow: "device",
		logoutGuided: true,
		accountLabel: "2316171020@qq.com · Free",
		drivable: true,
		models: ["gpt-5-codex", "gpt-5-mini"],
	},
	{
		id: "copilot",
		name: "Muse",
		kind: "acp",
		command: "/bin/copilot",
		signedIn: null,
		signIn: "copilot",
		drivable: true,
	},
	{
		id: "opencode",
		name: "OpenCode",
		kind: "acp",
		command: "/bin/opencode.cmd",
		version: "2.4.6",
		signedIn: true,
		drivable: true,
		models: [
			{ id: "opencode/claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
			{ id: "opencode/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash" },
			{ id: "magpie/auto/auto", label: "Auto" },
		],
	},
	{
		id: "kimi",
		name: "Kimi Code",
		kind: "acp",
		signedIn: null,
		drivable: true,
	},
];

const paneRpc = {
	request: async (method: string) => {
		if (method === "localAgents.list" || method === "localAgents.refresh") return agentRows;
		if (method === "localAgents.customList") return [];
		return {};
	},
	addEventListener: () => () => {},
} as never;

const bot = {
	id: "hagen",
	name: "Hagen",
	title: "统筹",
	avatar: "punk:notes",
	color: "#4f7cff",
	preset: "helpful",
	workspace: "/tmp/hagen",
	main: true,
	engine: "local:opencode",
	model: undefined,
};

const pickerRpc = {
	request: async (method: string) => {
		if (method === "localAgents.list")
			return [
				{
					id: "opencode",
					name: "OpenCode",
					kind: "acp",
					command: "/usr/bin/opencode",
					detected: true,
					loginState: true,
					drivable: true,
					models: [
						{ id: "opencode/claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
						{ id: "opencode/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash" },
						{ id: "magpie/auto/auto", label: "Auto" },
					],
				},
			];
		if (method === "models.listAvailable") return [];
		if (method === "presets.list") return { modes: [] };
		if (method === "connectors.list") return { servers: [] };
		if (method === "bot.get") return bot;
		return {};
	},
	addEventListener: () => () => {},
} as never;

export default {
	"w477-local-agents-pane": {
		capture: "viewport" as const,
		async render(root: HTMLElement) {
			await mount(
				<Frame>
					<LocalAgentsPane rpc={paneRpc} />
				</Frame>,
				root,
			);
			await sleep(500);
			return undefined;
		},
		measure: () => {
			const text = document.body.textContent ?? "";
			const rows = [...document.querySelectorAll<HTMLElement>("[data-local-agent-row]")];
			const styles = rows.map(row => getComputedStyle(row));
			return {
				rowCount: rows.length,
				stateOk: rows.filter(row => row.dataset.state === "ok").length,
				stateWarn: rows.filter(row => row.dataset.state === "warn").length,
				stateOff: rows.filter(row => row.dataset.state === "off").length,
				hasSubtitle: text.includes("2316171020@qq.com · Free") ? 1 : 0,
				reloginButtons: document.querySelectorAll("[data-local-agent-guided-relogin]").length,
				logoutButtons: document.querySelectorAll("[data-local-agent-guided-logout]").length,
				copyButtons: document.querySelectorAll("[data-local-agent-signin-copy]").length,
				modelCountCopy: /(2|3) (models|个模型)/u.test(text) ? 1 : 0,
				retiredCopy: /只做检测|Detection only|驱动能力后续/u.test(text) ? 1 : 0,
				firstRowHeight: Math.round(rows[0]?.getBoundingClientRect().height ?? 0),
				rowDisplay: styles[0]?.display ?? null,
			};
		},
		expect: {
			rowCount: 5,
			stateOk: 3,
			stateOff: 2,
			hasSubtitle: 1,
			reloginButtons: 2,
			logoutButtons: 2,
			copyButtons: 1,
			modelCountCopy: 1,
			retiredCopy: 0,
			firstRowHeight: { max: 72 },
		},
	},
	"w477-local-bot-picker": {
		capture: "viewport" as const,
		async render(root: HTMLElement) {
			await mount(
				<Frame>
					<PromptProvider>
						<BotManagePane rpc={pickerRpc} bot={bot as never} />
					</PromptProvider>
				</Frame>,
				root,
			);
			for (let index = 0; index < 60; index++) {
				if (document.querySelector('[data-bot-picker="model"]')) break;
				await sleep(50);
			}
			const trigger = document.querySelector<HTMLElement>('[data-bot-picker="model"]');
			trigger?.click();
			await sleep(300);
			const group = [...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="group"]')].find(
				row => row.dataset.botPickerValue === "opencode",
			);
			group?.click();
			await sleep(300);
			return undefined;
		},
		measure: () => {
			const trigger = document.querySelector<HTMLElement>('[data-bot-picker="model"]');
			const triggerText = trigger?.textContent ?? "";
			const heroBadge = document
				.querySelector(".gui-agent-info-head [data-bot-engine-badge]")
				?.getAttribute("data-bot-engine-badge");
			const children = [...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="child"]')];
			const group = [...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="group"]')].find(
				row => row.dataset.botPickerValue === "opencode",
			);
			const defaultChild = children.find(row => row.dataset.botPickerValue === "local:opencode");
			return {
				heroBadge: heroBadge ?? null,
				triggerText,
				rawRouteShown: triggerText.includes("local:opencode") ? 1 : 0,
				engineLabelShown: triggerText.includes("OpenCode") ? 1 : 0,
				groupSelected: group?.className.includes("gui-bot-picker-option--selected") ? 1 : 0,
				childCount: children.filter(row => row.dataset.botPickerValue?.startsWith("local:opencode")).length,
				hasCliDefault: defaultChild !== undefined ? 1 : 0,
				defaultLabel: defaultChild?.textContent ?? "",
				defaultSelected: defaultChild?.className.includes("gui-bot-picker-option--selected") ? 1 : 0,
			};
		},
		expect: {
			heroBadge: "opencode",
			rawRouteShown: 0,
			engineLabelShown: 1,
			groupSelected: 1,
			childCount: 4,
			hasCliDefault: 1,
			defaultSelected: 1,
		},
	},
} satisfies Record<string, GuiScenario>;
