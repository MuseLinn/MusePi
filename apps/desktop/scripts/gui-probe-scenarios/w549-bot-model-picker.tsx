import { t } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
/**
 * W549: Bot runtime/model picker as a left agent rail + right model list,
 * aligned with the workbench ModelSelector rail.
 *
 * States: builtin open + inherit selected, local signed in with models,
 * signed out, undetected (disabled rows), engine with no models (CLI default),
 * CLI default selected, current-category search, long agent/model names,
 * stored value pinned, and the empty-local placeholder. Screenshots are
 * captured at wide + narrow widths in dark + light themes.
 */
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const baseBot = {
	id: "hagen",
	name: "Hagen",
	avatar: "pet/heart",
	color: "#2563eb",
	model: "mock/alpha:high",
	preset: "work",
	workspace: "/tmp/hagen",
	main: true as const,
};

type ProbeBot = Omit<typeof baseBot, "model"> & { model?: string; engine?: string; effort?: string };

const BUILTIN_MODELS = [
	{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" },
	{
		id: "magpie/deepseek-v4.1-flash-1214",
		name: "magpie / DeepSeek V4.1 Flash",
		provider: "magpie",
		providerLabel: "Magpie",
	},
];

const LOCAL_ROWS = [
	{
		id: "opencode",
		name: "OpenCode",
		kind: "acp",
		command: "/usr/bin/opencode",
		detected: true,
		loginState: true,
		drivable: true,
		models: [
			{ id: "big-pickle", label: "Big Pickle" },
			{ id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
		],
	},
	{
		id: "codex",
		name: "Codex",
		kind: "codex",
		command: "/usr/bin/codex",
		detected: true,
		loginState: false,
		drivable: true,
		models: ["gpt-5-codex", "gpt-4.1"],
	},
	{ id: "kimi", name: "Kimi Code", kind: "acp", detected: false, loginState: null, drivable: true },
	{
		id: "qwen",
		name: "Qwen Code",
		kind: "acp",
		command: "/usr/bin/qwen",
		detected: true,
		loginState: true,
		drivable: true,
	},
	{
		id: "long-agent",
		name: "Super Long Local Agent Engine Name With Extra Words",
		kind: "acp",
		command: "/usr/bin/long",
		detected: true,
		loginState: true,
		drivable: true,
		models: [
			{
				id: "very/long/model/id-with-many-segments-and-a-long-name",
				label: "A Very Long Model Name That Should Wrap Cleanly Inside The Narrow Picker",
			},
		],
	},
];

function probeRpc(bot: ProbeBot, rows: typeof LOCAL_ROWS) {
	return async (method: string, params?: unknown): Promise<unknown> => {
		if (method === "bot.get") return { ...bot };
		if (method === "bot.upsert") return { ...bot, ...(params as object) };
		if (method === "bot.persona") return { identity: "", soul: "", user: "" };
		if (method === "bot.list") return [bot];
		if (method === "models.listAvailable") return BUILTIN_MODELS;
		if (method === "models.detail") return { efforts: ["off", "low", "high", "max"] };
		if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
		if (method === "settings.get") return { modelRoles: { default: "mock/alpha" } };
		if (method === "localAgents.list" || method === "localAgents.refresh") return rows;
		if (method === "memory.workspace") return { supported: true, files: [] };
		if (method === "notes.list") return [];
		if (method === "group.list") return [];
		return { ok: true };
	};
}

function frame(child: ReactNode): ReactNode {
	const style: CSSProperties = {
		width: "100%",
		maxWidth: 440,
		height: "min(720px, 100vh)",
		margin: "0 auto",
		padding: 12,
		boxSizing: "border-box",
		background: "var(--color-background)",
		color: "var(--color-text)",
		position: "relative",
	};
	return <div style={style}>{child}</div>;
}

async function clickCategory(id: string): Promise<void> {
	for (let i = 0; i < 40 && document.querySelector(`[data-bot-picker-category="${id}"]`) === null; i++)
		await sleep(50);
	document.querySelector<HTMLElement>(`[data-bot-picker-category="${id}"]`)?.click();
	await sleep(250);
}

async function typeSearch(value: string): Promise<void> {
	const input = document.querySelector<HTMLInputElement>(".gui-bot-picker-input");
	if (!input) return;
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
	await sleep(250);
}

async function renderCase(
	root: HTMLElement,
	bot: ProbeBot,
	rows: typeof LOCAL_ROWS,
	action?: () => Promise<void>,
): Promise<void> {
	await mount(
		frame(
			<PromptProvider>
				<BotManagePane rpc={{ request: probeRpc(bot, rows) } as never} bot={bot as never} />
			</PromptProvider>,
		),
		root,
	);
	for (let i = 0; i < 60 && root.querySelector('[data-bot-picker="model"]') === null; i++) await sleep(50);
	await sleep(300);
	root.querySelector<HTMLElement>('[data-bot-picker="model"]')?.click();
	for (let i = 0; i < 60 && document.querySelector("[data-bot-picker-category]") === null; i++) await sleep(50);
	await sleep(300);
	if (action) await action();
	await sleep(250);
}

function pickerMetrics(): Record<string, unknown> {
	const panel = document.querySelector<HTMLElement>(".gui-bot-picker-panel");
	const body = document.querySelector<HTMLElement>(".gui-bot-picker-body");
	const rail = document.querySelector<HTMLElement>(".gui-bot-picker-rail");
	const list = document.querySelector<HTMLElement>(".gui-bot-picker-list");
	const head = document.querySelector<HTMLElement>("[data-bot-picker-category-head]");
	const heading = head?.querySelector<HTMLElement>(".gui-bot-picker-rail-heading");
	const options = [...document.querySelectorAll<HTMLElement>("[data-bot-picker-kind='option']")];
	const rows = [...document.querySelectorAll<HTMLElement>("[data-bot-picker-row]")];
	const inherit = document.querySelector<HTMLElement>("[data-bot-picker-kind='inherit']");
	const selected = [...document.querySelectorAll<HTMLElement>(".gui-bot-picker-option--selected")];
	const pinned = [...document.querySelectorAll<HTMLElement>("[data-bot-picker-kind='current']")];
	const footer = document.querySelector<HTMLElement>(".gui-bot-picker-footer--manage");
	const trigger = document.querySelector<HTMLElement>('[data-bot-picker="model"]');
	const rect = panel?.getBoundingClientRect();
	return {
		elements: { panel: readElement(panel) },
		viewportWidth: window.innerWidth,
		viewportHeight: window.innerHeight,
		panelRect: rect
			? {
					x: Math.round(rect.x),
					y: Math.round(rect.y),
					w: Math.round(rect.width),
					h: Math.round(rect.height),
				}
			: null,
		panelOverflowLeft: rect ? Math.max(0, Math.round(-rect.left)) : 0,
		panelOverflowRight: rect ? Math.max(0, Math.round(rect.right - window.innerWidth)) : 0,
		panelOverflowBottom: rect ? Math.max(0, Math.round(rect.bottom - window.innerHeight)) : 0,
		overflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
		bodyOverflowX: body ? Math.max(0, body.scrollWidth - body.clientWidth) : 0,
		listOverflowX: list ? Math.max(0, list.scrollWidth - list.clientWidth) : 0,
		railWidth: rail ? Math.round(rail.getBoundingClientRect().width) : 0,
		railCount: document.querySelectorAll("[data-bot-picker-category]").length,
		activeCategory: head?.dataset.botPickerCategoryHead ?? "",
		headText: heading?.textContent ?? "",
		descText: head?.querySelector<HTMLElement>(".gui-bot-picker-rail-desc")?.textContent ?? "",
		headingHeight: heading ? Math.round(heading.getBoundingClientRect().height) : 0,
		headingOverflowX: heading ? Math.max(0, heading.scrollWidth - heading.clientWidth) : 0,
		optionValues: options.map(row => row.dataset.botPickerValue ?? ""),
		optionCount: options.length,
		selectedValues: selected.map(row => row.dataset.botPickerValue ?? ""),
		pinnedValues: pinned.map(row => row.dataset.botPickerValue ?? ""),
		inheritCount: document.querySelectorAll("[data-bot-picker-kind='inherit']").length,
		inheritSelected: inherit?.classList.contains("gui-bot-picker-option--selected") ?? false,
		disabledCount: rows.filter(row => row.hasAttribute("disabled")).length,
		footerCount: footer ? footer.querySelectorAll("button").length : 0,
		triggerText: trigger?.textContent ?? "",
		emptyText: document.querySelector(".gui-bot-picker-empty")?.textContent ?? "",
		currentCategory:
			document.querySelector<HTMLElement>('[data-bot-picker-category][aria-selected="true"]')?.dataset
				.botPickerCategory ?? "",
		statusDots: [...document.querySelectorAll<HTMLElement>("[data-bot-picker-category]")].map(
			el => `${el.dataset.botPickerCategory}:${el.dataset.botPickerCategoryDot ?? "none"}`,
		),
	};
}

const fit = {
	overflowPx: 0,
	panelOverflowLeft: 0,
	panelOverflowRight: 0,
	panelOverflowBottom: 0,
	bodyOverflowX: 0,
	listOverflowX: 0,
};

export default {
	"w549-builtin-open": {
		capture: "viewport",
		async render(root) {
			await renderCase(root, { ...baseBot }, LOCAL_ROWS);
		},
		measure: pickerMetrics,
		expect: {
			...fit,
			activeCategory: "builtin",
			currentCategory: "builtin",
			inheritCount: 1,
			optionValues: ["mock/alpha", "magpie/magpie/deepseek-v4.1-flash-1214"],
			selectedValues: ["mock/alpha"],
			footerCount: 0,
			railWidth: 43,
			railCount: 6,
		},
	},
	"w549-builtin-inherit": {
		capture: "viewport",
		async render(root) {
			await renderCase(root, { ...baseBot, model: undefined }, LOCAL_ROWS);
		},
		measure: pickerMetrics,
		expect: {
			...fit,
			activeCategory: "builtin",
			inheritSelected: true,
			selectedValues: [""],
			footerCount: 0,
		},
	},
	"w549-local-signed-in": {
		capture: "viewport",
		async render(root) {
			await renderCase(root, { ...baseBot, engine: "local:opencode/big-pickle" }, LOCAL_ROWS);
		},
		measure: pickerMetrics,
		expect: {
			...fit,
			activeCategory: "local:opencode",
			headText: "OpenCode",
			descText: t("agents.botEngineSignedIn"),
			selectedValues: ["local:opencode/big-pickle"],
			optionValues: ["local:opencode", "local:opencode/big-pickle", "local:opencode/claude-sonnet-4-6"],
			inheritCount: 0,
			footerCount: 1,
			triggerText: "Big Pickle",
		},
	},
	"w549-local-signed-out": {
		capture: "viewport",
		async render(root) {
			await renderCase(root, { ...baseBot }, LOCAL_ROWS, () => clickCategory("local:codex"));
		},
		measure: pickerMetrics,
		expect: {
			...fit,
			activeCategory: "local:codex",
			headText: "Codex",
			descText: `${t("agents.botEngineSignInNeeded")} · ${t("agents.botEngineSignInNeededHint")}`,
			optionValues: ["local:codex", "local:codex/gpt-5-codex", "local:codex/gpt-4.1"],
			inheritCount: 0,
			footerCount: 1,
		},
	},
	"w549-local-undetected": {
		capture: "viewport",
		async render(root) {
			await renderCase(root, { ...baseBot }, LOCAL_ROWS, () => clickCategory("local:kimi"));
		},
		measure: pickerMetrics,
		expect: {
			...fit,
			activeCategory: "local:kimi",
			headText: "Kimi Code",
			descText: `${t("agents.botEngineNotDetected")} · ${t("agents.botEngineNotDetectedHint")}`,
			optionValues: ["local:kimi"],
			disabledCount: 1,
			footerCount: 1,
		},
	},
	"w549-local-no-models": {
		capture: "viewport",
		async render(root) {
			await renderCase(root, { ...baseBot, engine: "local:qwen" }, LOCAL_ROWS);
		},
		measure: pickerMetrics,
		expect: {
			...fit,
			activeCategory: "local:qwen",
			headText: "Qwen Code",
			descText: t("agents.botEngineSignedIn"),
			optionValues: ["local:qwen"],
			selectedValues: ["local:qwen"],
			footerCount: 1,
		},
	},
	"w549-cli-default-selected": {
		capture: "viewport",
		async render(root) {
			await renderCase(root, { ...baseBot, engine: "local:codex" }, LOCAL_ROWS);
		},
		measure: pickerMetrics,
		expect: {
			...fit,
			activeCategory: "local:codex",
			selectedValues: ["local:codex"],
			pinnedValues: [],
			triggerText: "Codex",
			footerCount: 1,
		},
	},
	"w549-search-scoped": {
		capture: "viewport",
		async render(root) {
			await renderCase(root, { ...baseBot }, LOCAL_ROWS, async () => {
				await clickCategory("local:codex");
				await typeSearch("gpt-4.1");
			});
		},
		measure: pickerMetrics,
		expect: {
			...fit,
			activeCategory: "local:codex",
			optionValues: ["local:codex/gpt-4.1"],
			optionCount: 1,
			footerCount: 1,
		},
	},
	"w549-long-names": {
		capture: "viewport",
		async render(root) {
			await renderCase(root, { ...baseBot }, LOCAL_ROWS, () => clickCategory("local:long-agent"));
		},
		measure: pickerMetrics,
		expect: {
			...fit,
			activeCategory: "local:long-agent",
			headText: "Super Long Local Agent Engine Name With Extra Words",
			optionValues: ["local:long-agent", "local:long-agent/very/long/model/id-with-many-segments-and-a-long-name"],
			headingOverflowX: 0,
			headingHeight: { min: 16 },
			footerCount: 1,
		},
	},
	"w549-stored-pinned": {
		capture: "viewport",
		async render(root) {
			await renderCase(root, { ...baseBot, model: "mock/removed-model" }, LOCAL_ROWS);
		},
		measure: pickerMetrics,
		expect: {
			...fit,
			activeCategory: "builtin",
			pinnedValues: ["mock/removed-model"],
			selectedValues: ["mock/removed-model"],
			inheritCount: 1,
			footerCount: 0,
		},
	},
	"w549-empty-local": {
		capture: "viewport",
		async render(root) {
			await renderCase(root, { ...baseBot }, [], () => clickCategory("local:__empty__"));
		},
		measure: pickerMetrics,
		expect: {
			...fit,
			activeCategory: "local:__empty__",
			railCount: 2,
			optionCount: 0,
			emptyText: t("agents.botEngineLocalEmpty"),
			descText: t("agents.botEngineNone"),
			footerCount: 1,
		},
	},
} satisfies Record<string, GuiScenario>;
