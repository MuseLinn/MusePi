import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
/**
 * #W435 picker polish (W549 agent rail): the local engine categories' single
 * settings door, the thinking ladder moved out of the model list onto the
 * panel, and the popup never scrolling its whole body (rail/search/footer)
 * when a category's list grows.
 *
 * Measures with real stylesheets: footer buttons, outer `.gui-menu-scroll`
 * overflow, list-as-only-scroller, rail clipping, thinking-row seat.
 */
import type { CSSProperties, ReactNode } from "react";
import { BotSettingsDialog } from "../../src/plugins/bot-lane/settings";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const baseBot = {
	id: "hagen",
	name: "Hagen·统筹",
	main: true as const,
	model: "mock/alpha:high",
	preset: "work",
	workspace: "D:\\projects\\hagen",
};

const MODEL_ROWS = [
	{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" },
	{ id: "beta", name: "Beta", provider: "mock", providerLabel: "Mock", isDefault: true },
	{ id: "gamma", name: "Gamma", provider: "mock", providerLabel: "Mock" },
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
	},
	{
		id: "codex",
		name: "Codex",
		kind: "codex",
		command: "/usr/bin/codex",
		detected: true,
		loginState: false,
		drivable: true,
		models: [
			"gpt-5-codex",
			"gpt-5-mini",
			"gpt-5-nano",
			"gpt-5",
			"gpt-5-pro",
			"gpt-5.1-codex",
			"o3",
			"o4-mini",
			"codex-mini-latest",
			"gpt-4.1",
			"gpt-4.1-mini",
		],
	},
	{
		id: "kimi",
		name: "Kimi Code",
		kind: "acp",
		command: "/usr/bin/kimi",
		detected: true,
		loginState: true,
		drivable: true,
	},
	{
		id: "claude",
		name: "Claude Code",
		kind: "claude",
		command: "/usr/bin/claude",
		detected: true,
		loginState: true,
		drivable: true,
		models: ["sonnet", "opus"],
	},
	{
		id: "gemini",
		name: "Gemini CLI",
		kind: "acp",
		command: "/usr/bin/gemini",
		detected: true,
		loginState: false,
		drivable: true,
	},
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
		id: "cursor",
		name: "Cursor Agent",
		kind: "acp",
		command: "/usr/bin/cursor-agent",
		detected: true,
		loginState: true,
		drivable: true,
	},
];

function settingsRpc(bot: Record<string, unknown>) {
	return {
		request: async (method: string) => {
			if (method === "bot.get") return { ...bot };
			if (method === "bot.persona") return { identity: "统筹", soul: "先确认再动手。", user: "林，常驻上海。" };
			if (method === "cron.list") return { tasks: [], runs: [] };
			if (method === "models.listAvailable") return MODEL_ROWS;
			if (method === "models.detail") return { efforts: ["off", "low", "medium", "high", "max"] };
			if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
			if (method === "localAgents.list" || method === "localAgents.refresh") return LOCAL_ROWS;
			if (method === "settings.get") return { modelRoles: { default: "mock/beta" } };
			if (method === "memory.workspace") return { supported: true, files: [] };
			if (method === "notes.list") return [];
			if (method === "group.list") return [];
			return { ok: true };
		},
	};
}

function dialogFrame(bot: Record<string, unknown>): ReactNode {
	return (
		<div style={{ width: 900, height: 700, background: "var(--color-background)" } as CSSProperties}>
			<PromptProvider>
				<BotSettingsDialog rpc={settingsRpc(bot) as never} bot={bot as never} open onClose={() => {}} />
			</PromptProvider>
		</div>
	);
}

function paneFrame(bot: Record<string, unknown>): ReactNode {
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
			<PromptProvider>
				<BotManagePane rpc={settingsRpc(bot) as never} bot={bot as never} />
			</PromptProvider>
		</div>
	);
}

async function waitFor(selector: string, tries = 40): Promise<HTMLElement | null> {
	for (let i = 0; i < tries; i++) {
		const el = document.querySelector<HTMLElement>(selector);
		if (el) return el;
		await sleep(50);
	}
	return null;
}

function pickerMetrics(): Record<string, unknown> {
	const panel = document.querySelector<HTMLElement>(".gui-bot-picker-panel");
	const outer = document.querySelector<HTMLElement>(".gui-bot-picker-panel > .gui-menu-scroll");
	const body = document.querySelector<HTMLElement>(".gui-bot-picker-body");
	const list = document.querySelector<HTMLElement>(".gui-bot-picker-list");
	const rail = document.querySelector<HTMLElement>(".gui-bot-picker-rail");
	const footer = document.querySelector<HTMLElement>(".gui-bot-picker-footer--manage");
	const buttons = footer ? [...footer.querySelectorAll<HTMLButtonElement>("button")] : [];
	const panelRect = panel?.getBoundingClientRect();
	return {
		panelRect: panelRect
			? {
					x: Math.round(panelRect.x),
					y: Math.round(panelRect.y),
					w: Math.round(panelRect.width),
					h: Math.round(panelRect.height),
					bottomInViewport: Math.round(panelRect.bottom) <= window.innerHeight,
				}
			: null,
		outerOverflow: outer ? getComputedStyle(outer).overflow : null,
		outerScrolls: outer ? outer.scrollHeight > outer.clientHeight + 1 : null,
		outerDelta: outer ? outer.scrollHeight - outer.clientHeight : null,
		bodyHeight: body ? Math.round(body.getBoundingClientRect().height) : null,
		listClientHeight: list?.clientHeight ?? null,
		listScrollHeight: list?.scrollHeight ?? null,
		listScrolls: list ? list.scrollHeight > list.clientHeight + 1 : null,
		listWidth: list ? list.clientWidth : null,
		listGutter: list ? getComputedStyle(list).scrollbarGutter : null,
		railOverflowX: rail ? getComputedStyle(rail).overflowX : null,
		railOverflowY: rail ? getComputedStyle(rail).overflowY : null,
		railWidth: rail ? Math.round(rail.getBoundingClientRect().width) : null,
		footerButtons: buttons.map(button => button.textContent?.trim() ?? ""),
		footerCount: buttons.length,
		thinkingInsideList: panel?.querySelector(".gui-model-think") !== null,
		activeCategory:
			document.querySelector<HTMLElement>('[data-bot-picker-category][aria-selected="true"]')?.dataset
				.botPickerCategory ?? "",
		headCategory:
			document.querySelector<HTMLElement>("[data-bot-picker-category-head]")?.dataset.botPickerCategoryHead ?? "",
		panelText: panel?.textContent ?? "",
	};
}

function thinkingMetrics(root: ParentNode = document): Record<string, unknown> {
	const row = root.querySelector<HTMLElement>("[data-bot-thinking]");
	const trigger = root.querySelector<HTMLElement>('[data-bot-picker="model"]');
	const rowRect = row?.getBoundingClientRect();
	const triggerRect = trigger?.getBoundingClientRect();
	return {
		thinkingFound: row !== null,
		thinkingLabel: row?.querySelector(".bm-thinking-label")?.textContent ?? "",
		thinkingValue: row?.querySelector("[data-bot-thinking-value]")?.textContent ?? "",
		thinkingSlider: row?.querySelector(".gui-slider") !== null,
		thinkingInsideField: row?.closest(".gui-bot-settings-field") !== null,
		gapBelowTrigger: rowRect && triggerRect ? Math.round(rowRect.top - triggerRect.bottom) : null,
		thinkingCount: root.querySelectorAll("[data-bot-thinking]").length,
		triggerText: trigger?.textContent ?? "",
	};
}

async function openPicker(trigger: HTMLElement | null): Promise<void> {
	// In a normal-height window the dialog body scrolls; bring the model field
	// up so the popup has realistic room below it.
	const body = document.querySelector<HTMLElement>(".gui-bot-settings-body");
	const field = trigger?.closest<HTMLElement>(".gui-bot-settings-field");
	if (body && field) {
		const offset = field.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
		body.scrollTop = Math.max(0, offset - 96);
		await sleep(120);
	}
	trigger?.click();
	await waitFor(".gui-bot-picker-panel");
	await sleep(300);
}

export default {
	"settings model thinking panel": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(dialogFrame({ ...baseBot, engine: "" }), root);
			await waitFor('[data-bot-picker="model"]');
			await sleep(500);
		},
		measure(body: ParentNode) {
			return {
				...thinkingMetrics(document),
				elements: {
					thinking: readElement(document.querySelector<HTMLElement>("[data-bot-thinking]")),
					trigger: readElement(document.querySelector<HTMLElement>('[data-bot-picker="model"]')),
				},
			};
		},
		expect: {
			thinkingFound: true,
			thinkingSlider: true,
			thinkingInsideField: true,
			thinkingCount: 1,
		},
	},
	"settings picker model open": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(dialogFrame({ ...baseBot, engine: "" }), root);
			const trigger = await waitFor('[data-bot-picker="model"]');
			await sleep(400);
			await openPicker(trigger);
		},
		measure() {
			return {
				...pickerMetrics(),
				...thinkingMetrics(document),
			};
		},
		expect: {
			activeCategory: "builtin",
			thinkingInsideList: false,
			outerScrolls: false,
			thinkingCount: 1,
		},
	},
	"settings local category picker": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(dialogFrame({ ...baseBot, engine: "local:opencode" }), root);
			const trigger = await waitFor('[data-bot-picker="model"]');
			await sleep(400);
			// Open on the bound local category, then switch to the Codex rail
			// category (its model rows push the list past its budget so the list
			// — not the popup — scrolls).
			await openPicker(trigger);
			await waitFor('[data-bot-picker-category="local:codex"]');
			document.querySelector<HTMLElement>('[data-bot-picker-category="local:codex"]')?.click();
			await sleep(400);
		},
		measure() {
			return {
				...pickerMetrics(),
				...thinkingMetrics(document),
			};
		},
		expect: {
			activeCategory: "local:codex",
			footerCount: 1,
			thinkingInsideList: false,
			// A local engine binding still shows the effort ladder under the
			// field when models.detail reports efforts (unchanged W522 logic).
			thinkingCount: 1,
			outerScrolls: false,
			outerOverflow: "hidden",
			listScrolls: true,
			railOverflowX: "hidden",
			railOverflowY: "auto",
		},
	},
	"settings category width stable": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(dialogFrame({ ...baseBot, engine: "local:opencode" }), root);
			const trigger = await waitFor('[data-bot-picker="model"]');
			await sleep(400);
			await openPicker(trigger);
			await waitFor('[data-bot-picker-category="builtin"]');
			// Switch to builtin first, then to local Codex (overflows its list).
			document.querySelector<HTMLElement>('[data-bot-picker-category="builtin"]')?.click();
			await sleep(300);
			document.body.dataset.modelListWidth = String(
				document.querySelector<HTMLElement>(".gui-bot-picker-list")?.clientWidth ?? "",
			);
			document.querySelector<HTMLElement>('[data-bot-picker-category="local:codex"]')?.click();
			await sleep(300);
			document.body.dataset.localListWidth = String(
				document.querySelector<HTMLElement>(".gui-bot-picker-list")?.clientWidth ?? "",
			);
		},
		measure() {
			const metrics = pickerMetrics();
			const model = document.body.dataset.modelListWidth ?? "";
			const local = document.body.dataset.localListWidth ?? "";
			return {
				...metrics,
				modelListWidth: model,
				localListWidth: local,
				listWidthStable: model !== "" && model === local,
			};
		},
		expect: {
			activeCategory: "local:codex",
			outerScrolls: false,
			listScrolls: true,
			listWidthStable: true,
			listGutter: "stable",
		},
	},
	"manage local category picker": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(paneFrame({ ...baseBot, engine: "local:opencode" }), root);
			const trigger = await waitFor('[data-bot-picker="model"]');
			await sleep(400);
			await openPicker(trigger);
			await waitFor('[data-bot-picker-category="local:codex"]');
			document.querySelector<HTMLElement>('[data-bot-picker-category="local:codex"]')?.click();
			await sleep(400);
		},
		measure() {
			return {
				...pickerMetrics(),
				...thinkingMetrics(document),
			};
		},
		expect: {
			activeCategory: "local:codex",
			footerCount: 1,
			outerScrolls: false,
			railOverflowX: "hidden",
			railOverflowY: "auto",
		},
	},
} satisfies Record<string, GuiScenario>;
