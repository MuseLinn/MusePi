import { t } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { BotEngineBadge } from "@musepi/client-ui-agents/src/client/bot-engine-badge";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
/**
 * W560: built-in provider filter strip in the Bot model picker + LobeHub
 * product icons for every mapped local agent engine.
 *
 * Scenarios: built-in list before filtering (All), after choosing Anthropic,
 * provider filter composed with search; the agent rail populated with all 24
 * built-in engines (21 LobeHub marks + 3 mono fallbacks); and a badge contact
 * sheet showing every engine mark at the real 19px disc geometry.
 */
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const baseBot = {
	id: "hagen",
	name: "Hagen",
	avatar: "pet/heart",
	color: "#2563eb",
	model: "openai/gpt-5:high",
	preset: "work",
	workspace: "/tmp/hagen",
	main: true as const,
};

type ProbeBot = Omit<typeof baseBot, "model"> & { model?: string; engine?: string; effort?: string };

const BUILTIN_MODELS = [
	{ id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", provider: "anthropic", providerLabel: "Anthropic" },
	{ id: "gpt-5", name: "GPT-5", provider: "openai", providerLabel: "OpenAI" },
	{ id: "claude-opus-4-1", name: "Claude Opus 4.1", provider: "anthropic", providerLabel: "Anthropic" },
	{ id: "gpt-5-mini", name: "GPT-5 mini", provider: "openai", providerLabel: "OpenAI" },
	{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", provider: "deepseek", providerLabel: "DeepSeek" },
	{ id: "kimi-k3", name: "Kimi K3", provider: "moonshot", providerLabel: "Moonshot" },
	{ id: "gemini-3-pro", name: "Gemini 3 Pro", provider: "google", providerLabel: "Google" },
	{ id: "deepseek-r2", name: "DeepSeek R2", provider: "deepseek", providerLabel: "DeepSeek" },
];

const SMALL_LOCAL_ROWS = [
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
	},
	{ id: "kimi", name: "Kimi Code", kind: "acp", detected: false, loginState: null, drivable: true },
];

/** All 24 built-in engines from the daemon's BUILTIN_LOCAL_AGENTS registry. */
const BUILTIN_ENGINES: ReadonlyArray<{ id: string; name: string }> = [
	{ id: "claude", name: "Claude Code" },
	{ id: "codex", name: "Codex" },
	{ id: "devin", name: "Devin CLI" },
	{ id: "cursor", name: "Cursor CLI" },
	{ id: "copilot", name: "Muse" },
	{ id: "gemini", name: "Gemini CLI" },
	{ id: "antigravity", name: "Antigravity" },
	{ id: "opencode", name: "OpenCode" },
	{ id: "cline", name: "Cline" },
	{ id: "kilo", name: "Kilo CLI" },
	{ id: "goose", name: "Goose" },
	{ id: "grok", name: "Grok CLI" },
	{ id: "kimi", name: "Kimi Code" },
	{ id: "qwen", name: "Qwen Code" },
	{ id: "codebuddy", name: "CodeBuddy" },
	{ id: "qoder", name: "Qoder CLI" },
	{ id: "minimax", name: "MiniMax Code" },
	{ id: "glm", name: "GLM Agent" },
	{ id: "kiro", name: "Kiro CLI" },
	{ id: "factory-droid", name: "Factory Droid" },
	{ id: "auggie", name: "Auggie CLI" },
	{ id: "mistral-vibe", name: "Mistral Vibe" },
	{ id: "junie", name: "Junie" },
	{ id: "iflow", name: "iFlow CLI" },
];

const ALL_ENGINE_ROWS = BUILTIN_ENGINES.map(engine => ({
	id: engine.id,
	name: engine.name,
	kind: "acp",
	command: `/usr/bin/${engine.id}`,
	detected: true,
	loginState: true,
	drivable: true,
}));

function probeRpc(bot: ProbeBot, rows: typeof SMALL_LOCAL_ROWS | typeof ALL_ENGINE_ROWS) {
	return async (method: string, params?: unknown): Promise<unknown> => {
		if (method === "bot.get") return { ...bot };
		if (method === "bot.upsert") return { ...bot, ...(params as object) };
		if (method === "bot.persona") return { identity: "", soul: "", user: "" };
		if (method === "bot.list") return [bot];
		if (method === "models.listAvailable") return BUILTIN_MODELS;
		if (method === "models.detail") return { efforts: ["off", "low", "high", "max"] };
		if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
		if (method === "settings.get") return { modelRoles: { default: "anthropic/claude-sonnet-4-6" } };
		if (method === "localAgents.list" || method === "localAgents.refresh") return rows;
		if (method === "memory.workspace") return { supported: true, files: [] };
		if (method === "notes.list") return [];
		if (method === "group.list") return [];
		return { ok: true };
	};
}

function frame(child: ReactNode, maxWidth = 440): ReactNode {
	const style: CSSProperties = {
		width: "100%",
		maxWidth,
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

async function openPicker(
	root: HTMLElement,
	bot: ProbeBot,
	rows: typeof SMALL_LOCAL_ROWS | typeof ALL_ENGINE_ROWS,
	waitFor: string,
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
	for (let i = 0; i < 60 && document.querySelector(waitFor) === null; i++) await sleep(50);
	await sleep(300);
	if (action) await action();
	await sleep(250);
}

async function clickProvider(id: string): Promise<void> {
	document.querySelector<HTMLElement>(`[data-bot-picker-provider="${id}"]`)?.click();
	await sleep(200);
}

async function typeSearch(value: string): Promise<void> {
	const input = document.querySelector<HTMLInputElement>(".gui-bot-picker-input");
	if (!input) return;
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
	await sleep(200);
}

function pickerMetrics(): Record<string, unknown> {
	const panel = document.querySelector<HTMLElement>(".gui-bot-picker-panel");
	const body = document.querySelector<HTMLElement>(".gui-bot-picker-body");
	const providers = document.querySelector<HTMLElement>("[data-bot-picker-providers]");
	const providerRect = providers?.getBoundingClientRect();
	const options = [...document.querySelectorAll<HTMLElement>("[data-bot-picker-kind='option']")];
	const selected = [...document.querySelectorAll<HTMLElement>(".gui-bot-picker-option--selected")];
	const pinned = [...document.querySelectorAll<HTMLElement>("[data-bot-picker-kind='current']")];
	const inherit = document.querySelector<HTMLElement>("[data-bot-picker-kind='inherit']");
	const chips = [...(providers?.querySelectorAll<HTMLElement>("[data-bot-picker-provider]") ?? [])];
	const panelRect = panel?.getBoundingClientRect();
	const rail = document.querySelector<HTMLElement>(".gui-bot-picker-rail");
	return {
		elements: { panel: readElement(panel), providers: readElement(providers ?? null) },
		viewportWidth: window.innerWidth,
		viewportHeight: window.innerHeight,
		panelRect: panelRect
			? {
					x: Math.round(panelRect.x),
					y: Math.round(panelRect.y),
					w: Math.round(panelRect.width),
					h: Math.round(panelRect.height),
				}
			: null,
		panelOverflowLeft: panelRect ? Math.max(0, Math.round(-panelRect.left)) : 0,
		panelOverflowRight: panelRect ? Math.max(0, Math.round(panelRect.right - window.innerWidth)) : 0,
		panelOverflowBottom: panelRect ? Math.max(0, Math.round(panelRect.bottom - window.innerHeight)) : 0,
		viewportOverflowX: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
		bodyOverflowX: body ? Math.max(0, body.scrollWidth - body.clientWidth) : 0,
		providerRowPresent: providers ? 1 : 0,
		providerRole: providers?.getAttribute("role") ?? "",
		providerAriaLabel: providers?.getAttribute("aria-label") ?? "",
		providerAriaControls: providers?.getAttribute("aria-controls") ?? "",
		providerOverflowX: providers ? getComputedStyle(providers).overflowX : null,
		providerOverflowY: providers ? getComputedStyle(providers).overflowY : null,
		providerScrollWidth: providers ? Math.round(providers.scrollWidth) : 0,
		providerClientWidth: providers ? Math.round(providers.clientWidth) : 0,
		providerScrollsX: providers && providers.scrollWidth > providers.clientWidth + 1 ? 1 : 0,
		providerRowRightOverflow:
			providerRect && panelRect ? Math.max(0, Math.round(providerRect.right - panelRect.right)) : 0,
		providerRowHeight: providerRect ? Math.round(providerRect.height) : 0,
		providerChipIds: chips.map(chip => chip.dataset.botPickerProvider ?? ""),
		providerChipLabels: chips.map(
			chip => chip.querySelector(".gui-bot-picker-provider-label")?.textContent?.trim() ?? "",
		),
		providerChipCounts: chips.map(chip => chip.dataset.botPickerProviderCount ?? ""),
		providerChecked: chips
			.filter(chip => chip.getAttribute("aria-checked") === "true")
			.map(chip => chip.dataset.botPickerProvider ?? ""),
		providerCheckedCount: chips.filter(chip => chip.getAttribute("aria-checked") === "true").length,
		providerChipTabStops: chips.filter(chip => chip.tabIndex === 0).map(chip => chip.dataset.botPickerProvider ?? ""),
		providerChipRoles: chips.map(chip => chip.getAttribute("role") ?? ""),
		providerIconSvgs: providers?.querySelectorAll(".gui-bot-picker-provider-icon svg").length ?? 0,
		providerIcons: providers?.querySelectorAll(".gui-bot-picker-provider-icon").length ?? 0,
		providerChipHeight: Math.max(0, ...chips.map(chip => Math.round(chip.getBoundingClientRect().height))),
		providerChipOnCount: providers?.querySelectorAll(".gui-bot-picker-provider-chip--on").length ?? 0,
		optionValues: options.map(row => row.dataset.botPickerValue ?? ""),
		optionCount: options.length,
		selectedValues: selected.map(row => row.dataset.botPickerValue ?? ""),
		pinnedValues: pinned.map(row => row.dataset.botPickerValue ?? ""),
		inheritCount: inherit ? 1 : 0,
		searchValue: document.querySelector<HTMLInputElement>(".gui-bot-picker-input")?.value ?? "",
		activeCategory:
			document.querySelector<HTMLElement>("[data-bot-picker-category-head]")?.dataset.botPickerCategoryHead ?? "",
		railCategories: document.querySelectorAll("[data-bot-picker-category]").length,
		railEngineBadges: rail?.querySelectorAll("[data-bot-engine-badge]").length ?? 0,
		railEngineBrandSvgs:
			rail?.querySelectorAll("[data-bot-engine-badge] .gui-bot-engine-badge-glyph svg").length ?? 0,
		railEngineMonograms: [
			...(rail?.querySelectorAll<HTMLElement>("[data-bot-picker-category] [data-bot-engine-badge]") ?? []),
		]
			.filter(badge => badge.querySelector(".gui-bot-engine-badge-mono") !== null)
			.map(badge => badge.dataset.botEngineBadge ?? ""),
		triggerText: document.querySelector<HTMLElement>('[data-bot-picker="model"]')?.textContent?.trim() ?? "",
	};
}

function stripMetrics(): Record<string, unknown> {
	const strip = document.querySelector<HTMLElement>("[data-w560-strip]");
	const items = [...(strip?.querySelectorAll<HTMLElement>("[data-w560-strip-item]") ?? [])];
	const badges = [...(strip?.querySelectorAll<HTMLElement>("[data-bot-engine-badge]") ?? [])];
	const rect = strip?.getBoundingClientRect();
	const badge = badges[0]?.getBoundingClientRect();
	const glyph = badges[0]?.querySelector("svg")?.getBoundingClientRect();
	return {
		elements: { strip: readElement(strip ?? null) },
		viewportWidth: window.innerWidth,
		viewportHeight: window.innerHeight,
		stripWidth: rect ? Math.round(rect.width) : 0,
		stripOverflowX: strip ? Math.max(0, strip.scrollWidth - strip.clientWidth) : 0,
		viewportOverflowX: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
		stripItemCount: items.length,
		stripBadgeCount: badges.length,
		stripBrandCount: badges.filter(node => node.querySelector(".gui-bot-engine-badge-glyph svg") !== null).length,
		stripMonogramCount: badges.filter(node => node.querySelector(".gui-bot-engine-badge-mono") !== null).length,
		stripMonogramIds: badges
			.filter(node => node.querySelector(".gui-bot-engine-badge-mono") !== null)
			.map(node => node.dataset.botEngineBadge ?? ""),
		badgeDiscW: badge ? Math.round(badge.width) : 0,
		badgeDiscH: badge ? Math.round(badge.height) : 0,
		badgeGlyphW: glyph ? Math.round(glyph.width) : 0,
		stripItemWidths: items.map(item => Math.round(item.getBoundingClientRect().width)),
		stripRowTops: [...new Set(items.map(item => Math.round(item.getBoundingClientRect().top)))].length,
	};
}

function EngineStrip(): ReactNode {
	const stripWidth = Math.min(600, window.innerWidth - 60);
	return (
		<div style={{ width: stripWidth, margin: "0 auto", padding: 18, boxSizing: "border-box" }}>
			<div
				data-w560-strip=""
				style={{
					display: "grid",
					gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))",
					gap: 6,
					padding: 10,
					borderRadius: 12,
					background: "var(--color-surface-raised)",
					boxShadow: "inset 0 0 0 1px var(--border)",
				}}
			>
				{BUILTIN_ENGINES.map(engine => (
					<div
						key={engine.id}
						data-w560-strip-item={engine.id}
						title={`${engine.name} · ${engine.id}`}
						style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, padding: "4px 2px" }}
					>
						<BotEngineBadge engine={`local:${engine.id}`} />
						<span
							style={{
								minWidth: 0,
								overflow: "hidden",
								textOverflow: "ellipsis",
								whiteSpace: "nowrap",
								fontSize: 11.5,
							}}
						>
							{engine.name}
						</span>
					</div>
				))}
			</div>
		</div>
	);
}

const fit = {
	panelOverflowLeft: 0,
	panelOverflowRight: 0,
	panelOverflowBottom: 0,
	viewportOverflowX: 0,
	bodyOverflowX: 0,
	providerRowRightOverflow: 0,
};

export default {
	"w560-builtin-all": {
		capture: "viewport",
		async render(root) {
			await openPicker(root, { ...baseBot }, SMALL_LOCAL_ROWS, "[data-bot-picker-providers]");
		},
		measure: pickerMetrics,
		expect: {
			...fit,
			activeCategory: "builtin",
			providerRowPresent: 1,
			providerRole: "radiogroup",
			providerAriaLabel: t("agents.botModelProviderFilter"),
			providerAriaControls: "gui-bot-picker-model-list",
			providerOverflowX: "auto",
			providerOverflowY: "hidden",
			providerScrollsX: 1,
			providerChipIds: ["__all__", "anthropic", "openai", "deepseek", "moonshot", "google"],
			providerChipLabels: [t("agents.botModelProviderAll"), "Anthropic", "OpenAI", "DeepSeek", "Moonshot", "Google"],
			providerChipCounts: ["8", "2", "2", "2", "1", "1"],
			providerChipRoles: ["radio", "radio", "radio", "radio", "radio", "radio"],
			providerChecked: ["__all__"],
			providerCheckedCount: 1,
			providerChipTabStops: ["__all__"],
			providerIconSvgs: 6,
			providerIcons: 6,
			providerChipHeight: 26,
			providerChipOnCount: 1,
			optionCount: 8,
			optionValues: [
				"anthropic/claude-sonnet-4-6",
				"openai/gpt-5",
				"anthropic/claude-opus-4-1",
				"openai/gpt-5-mini",
				"deepseek/deepseek-v4.1-flash",
				"moonshot/kimi-k3",
				"google/gemini-3-pro",
				"deepseek/deepseek-r2",
			],
			selectedValues: ["openai/gpt-5"],
			pinnedValues: [],
			inheritCount: 1,
			searchValue: "",
		},
	},
	"w560-builtin-anthropic": {
		capture: "viewport",
		async render(root) {
			await openPicker(root, { ...baseBot }, SMALL_LOCAL_ROWS, "[data-bot-picker-providers]", () =>
				clickProvider("anthropic"),
			);
		},
		measure: pickerMetrics,
		expect: {
			...fit,
			activeCategory: "builtin",
			providerChecked: ["anthropic"],
			providerCheckedCount: 1,
			providerChipTabStops: ["anthropic"],
			providerChipOnCount: 1,
			optionCount: 2,
			optionValues: ["anthropic/claude-sonnet-4-6", "anthropic/claude-opus-4-1"],
			selectedValues: [],
			pinnedValues: [],
			inheritCount: 1,
		},
	},
	"w560-filter-search": {
		capture: "viewport",
		async render(root) {
			await openPicker(root, { ...baseBot }, SMALL_LOCAL_ROWS, "[data-bot-picker-providers]", async () => {
				await clickProvider("openai");
				await typeSearch("mini");
			});
		},
		measure: pickerMetrics,
		expect: {
			...fit,
			activeCategory: "builtin",
			providerChecked: ["openai"],
			searchValue: "mini",
			optionCount: 1,
			optionValues: ["openai/gpt-5-mini"],
			selectedValues: [],
			inheritCount: 0,
		},
	},
	"w560-rail-all-engines": {
		capture: "viewport",
		async render(root) {
			await openPicker(
				root,
				{ ...baseBot, engine: "local:claude" },
				ALL_ENGINE_ROWS,
				'[data-bot-picker-category="local:iflow"]',
			);
		},
		measure: pickerMetrics,
		expect: {
			...fit,
			activeCategory: "local:claude",
			providerRowPresent: 0,
			railCategories: 25,
			railEngineBadges: 24,
			railEngineBrandSvgs: 21,
			railEngineMonograms: ["factory-droid", "auggie", "iflow"],
			triggerText: "Claude Code",
		},
	},
	"w560-engine-badge-strip": {
		capture: "viewport",
		async render(root) {
			await mount(<EngineStrip />, root);
			await sleep(220);
		},
		measure: stripMetrics,
		expect: {
			stripOverflowX: 0,
			viewportOverflowX: 0,
			stripItemCount: 24,
			stripBadgeCount: 24,
			stripBrandCount: 21,
			stripMonogramCount: 3,
			stripMonogramIds: ["factory-droid", "auggie", "iflow"],
			badgeDiscW: 19,
			badgeDiscH: 19,
			badgeGlyphW: 11,
		},
	},
} satisfies Record<string, GuiScenario>;
