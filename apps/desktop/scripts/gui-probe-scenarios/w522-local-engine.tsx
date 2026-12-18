/**
 * W522 local-engine probe: engine-switch confirmation (local model, local
 * default, back to built-in), OpenCode model listing after a cached empty
 * discovery, and the local thinking-effort row. Real BotManagePane + real CSS.
 */
import type { CSSProperties, ReactNode } from "react";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const BUILTIN_MODEL = "magpie/group/deepseek-v4.1-flash-1214";
const LOCAL_MODEL = "local:opencode/magpie/group/deepseek-v4.1-flash-1214";
let lastCalls: Array<{ method: string; params: unknown }> = [];
const baseBot = {
	id: "hagen",
	name: "Hagen",
	avatar: "pet/heart",
	color: "#2563eb",
	model: BUILTIN_MODEL as string | undefined,
	preset: "work",
	workspace: "/tmp/hagen",
	main: true as const,
};

interface RowLike {
	id: string;
	name: string;
	kind: string;
	command?: string;
	detected: boolean;
	loginState: boolean | null;
	drivable?: boolean;
	modelsCapable?: boolean;
	models?: Array<string | { id: string; label: string }>;
}

function opencodeRow(models: RowLike["models"], modelsCapable = true): RowLike {
	return {
		id: "opencode",
		name: "OpenCode",
		kind: "acp",
		command: "/usr/bin/opencode",
		detected: true,
		loginState: true,
		drivable: true,
		modelsCapable,
		models,
	};
}

function makeRpc(
	bot: typeof baseBot & { engine?: string; effort?: string },
	options: { listRows: RowLike[]; refreshRows?: RowLike[]; efforts?: string[] },
) {
	const calls: Array<{ method: string; params: unknown }> = [];
	const request = async (method: string, params?: unknown): Promise<unknown> => {
		calls.push({ method, params });
		if (method === "bot.get") return { ...bot };
		if (method === "bot.upsert") return { ...bot, ...(params as object) };
		if (method === "bot.newPart") return { ok: true };
		if (method === "bot.persona") return { identity: "", soul: "", user: "" };
		if (method === "models.listAvailable")
			return [
				{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock", isDefault: true },
				{ id: "beta", name: "Beta", provider: "mock", providerLabel: "Mock" },
			];
		if (method === "models.detail") return { efforts: options.efforts ?? [] };
		if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
		if (method === "settings.get") return { modelRoles: { default: "mock/alpha" } };
		if (method === "localAgents.list") return options.listRows;
		if (method === "localAgents.refresh") return options.refreshRows ?? options.listRows;
		if (method === "memory.workspace") return { supported: true, files: [] };
		return { ok: true };
	};
	return { rpc: { request } as never, calls };
}

function frame(child: ReactNode): ReactNode {
	return (
		<div
			style={
				{
					width: 390,
					height: 780,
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

async function waitFor(probe: () => boolean, ticks = 50): Promise<void> {
	for (let i = 0; i < ticks; i++) {
		if (probe()) return;
		await sleep(40);
	}
}

function confirmSummary() {
	const body = document.body.textContent ?? "";
	const dialog = document.querySelector<HTMLElement>(".gui-dialog, .gui-prompt-dialog, [role='alertdialog']");
	return {
		hasDialog: dialog !== null,
		dialogText: (dialog?.textContent ?? "").replace(/\s+/g, " ").trim(),
		hasModelLine: /模型：|Model:/.test(body),
		hasLocalMcp: body.includes("本地引擎够不到共享 MCP") || body.includes("Local engines can't reach shared MCP"),
		hasPrivate: body.includes("private 隐私不覆盖") || body.includes("Private-bot privacy"),
		hasBuiltinModel: body.includes("Model: mock/alpha") || body.includes("模型：mock/alpha"),
		hasLocalEngineName: body.includes("OpenCode · "),
	};
}

async function mountPane(
	root: HTMLElement,
	bot: typeof baseBot & { engine?: string; effort?: string },
	options: { listRows: RowLike[]; refreshRows?: RowLike[]; efforts?: string[] },
) {
	const { rpc, calls } = makeRpc(bot, options);
	lastCalls = calls;
	await mount(
		frame(
			<PromptProvider>
				<BotManagePane rpc={rpc} bot={bot as never} />
			</PromptProvider>,
		),
		root,
	);
	await waitFor(() => root.querySelector('[data-bot-picker="model"]') !== null);
	await sleep(150);
	return calls;
}

export default {
	"w522-confirm-local-model": {
		capture: "body",
		async render(root) {
			const bot = { ...baseBot };
			await mountPane(root, bot, {
				listRows: [opencodeRow([{ id: BUILTIN_MODEL, label: "DeepSeek V4.1 Flash" }])],
			});
			root.querySelector<HTMLElement>('[data-bot-picker="model"]')?.click();
			await waitFor(() => document.querySelector(".gui-bot-picker-tabs") !== null);
			const tabs = [...document.querySelectorAll<HTMLElement>(".gui-bot-picker-tabs .gui-seg-item")];
			tabs[1]?.click();
			await sleep(120);
			document
				.querySelector<HTMLElement>('[data-bot-picker-kind="group"][data-bot-picker-value="opencode"]')
				?.click();
			await sleep(120);
			document.querySelector<HTMLElement>(`[data-bot-picker-value="${LOCAL_MODEL}"]`)?.click();
			await waitFor(() => document.querySelector(".gui-dialog, [role='alertdialog']") !== null);
			await sleep(320);
		},
		measure() {
			return confirmSummary();
		},
	},
	"w522-confirm-local-default": {
		capture: "body",
		async render(root) {
			const bot = { ...baseBot };
			await mountPane(root, bot, { listRows: [opencodeRow(undefined)] });
			root.querySelector<HTMLElement>('[data-bot-picker="model"]')?.click();
			await waitFor(() => document.querySelector(".gui-bot-picker-tabs") !== null);
			const tabs = [...document.querySelectorAll<HTMLElement>(".gui-bot-picker-tabs .gui-seg-item")];
			tabs[1]?.click();
			await sleep(120);
			document
				.querySelector<HTMLElement>('[data-bot-picker-kind="group"][data-bot-picker-value="opencode"]')
				?.click();
			await sleep(120);
			document.querySelector<HTMLElement>('[data-bot-picker-value="local:opencode"]')?.click();
			await waitFor(() => document.querySelector(".gui-dialog, [role='alertdialog']") !== null);
			await sleep(320);
		},
		measure() {
			return confirmSummary();
		},
	},
	"w522-confirm-builtin": {
		capture: "body",
		async render(root) {
			const bot = { ...baseBot, model: undefined, engine: "local:opencode" };
			await mountPane(root, bot, { listRows: [opencodeRow(undefined)] });
			root.querySelector<HTMLElement>('[data-bot-picker="model"]')?.click();
			await waitFor(() => document.querySelector(".gui-bot-picker-tabs") !== null);
			const tabs = [...document.querySelectorAll<HTMLElement>(".gui-bot-picker-tabs .gui-seg-item")];
			tabs[0]?.click();
			await sleep(150);
			document.querySelector<HTMLElement>('[data-bot-picker-kind="option"][data-bot-picker-value="mock/alpha"]')?.click();
			await waitFor(() => document.querySelector(".gui-dialog, [role='alertdialog']") !== null);
			await sleep(320);
		},
		measure() {
			return confirmSummary();
		},
	},
	"w522-model-list": {
		capture: "viewport",
		async render(root) {
			const bot = { ...baseBot, engine: "local:opencode" };
			const calls = await mountPane(root, bot, {
				listRows: [opencodeRow([], true)],
				refreshRows: [
					opencodeRow(
						[
							{ id: "magpie/group/deepseek-v4.1-flash-1214", label: "DeepSeek V4.1 Flash" },
							{ id: "opencode/deepseek-v4.1-flash-free", label: "DeepSeek Flash Free" },
							{ id: "opencode/big-pickle", label: "Big Pickle" },
						],
						true,
					),
				],
			});
			root.querySelector<HTMLElement>('[data-bot-picker="model"]')?.click();
			await waitFor(() => document.querySelector(".gui-bot-picker-tabs") !== null);
			await sleep(700);
			document
				.querySelector<HTMLElement>('[data-bot-picker-kind="group"][data-bot-picker-value="opencode"]')
				?.click();
			await sleep(220);
			(root as HTMLElement & { __calls?: unknown }).__calls = calls;
		},
		measure() {
			const children = [...document.querySelectorAll<HTMLElement>("[data-bot-picker-kind='child']")].map(
				row => row.dataset.botPickerValue ?? "",
			);
			return {
				childValues: children,
				childCount: children.length,
				refreshCalls: lastCalls.filter(call => call.method === "localAgents.refresh").length,
			};
		},
	},
	"w522-local-effort": {
		capture: "viewport",
		async render(root) {
			const bot = { ...baseBot, model: undefined, engine: LOCAL_MODEL, effort: "high" };
			const calls = await mountPane(root, bot, {
				listRows: [opencodeRow([{ id: "magpie/group/deepseek-v4.1-flash-1214", label: "DeepSeek V4.1 Flash" }])],
				efforts: ["low", "medium", "high", "max"],
			});
			await waitFor(() => root.querySelector("[data-bot-thinking]") !== null, 20);
			await sleep(250);
			(root as HTMLElement & { __calls?: unknown }).__calls = calls;
		},
		measure() {
			const row = document.querySelector<HTMLElement>("[data-bot-thinking]");
			return {
				hasThinkingRow: row !== null,
				valueText: row?.querySelector("[data-bot-thinking-value]")?.textContent?.trim() ?? null,
				dots: row?.querySelectorAll(".gui-slider-dot").length ?? 0,
				hasAutoRung: (row?.textContent ?? "").includes("自动") || (row?.textContent ?? "").toLowerCase().includes("auto"),
				detailSelectors: lastCalls
					.filter(call => call.method === "models.detail")
					.map(call => (call.params as { id?: string } | undefined)?.id ?? ""),
			};
		},
	},
} satisfies Record<string, GuiScenario>;
