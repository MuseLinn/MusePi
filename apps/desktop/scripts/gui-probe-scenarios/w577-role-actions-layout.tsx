/**
 * W577: Settings → Models → Roles card toolbar layout at the widths the
 * Gemini audit recorded (role column ~840 → two columns ~255px; ~776 → one
 * column ~457px). Mounts the real ModelSettingsPage with four assigned roles
 * and their fallback chains, then measures every card's action toolbar and
 * the role rail scroller for horizontal overflow.
 */
import ModelSettingsPage from "../../src/plugins/ui-settings-models/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const MODELS = [
	{ id: "agnes-3.0-flash", name: "Agnes 3.0 Flash", provider: "agnes", contextWindow: 200_000, reasoning: true },
	{ id: "agnes-2.0-flash", name: "Agnes 2.0 Flash", provider: "agnes", contextWindow: 128_000, reasoning: true },
	{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", provider: "sapiens", contextWindow: 128_000 },
	{ id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", provider: "google", contextWindow: 1_000_000 },
];

const CATALOG = [
	{
		provider: "agnes",
		name: "Agnes",
		available: true,
		modelCount: 2,
		models: MODELS.filter(m => m.provider === "agnes"),
	},
	{
		provider: "sapiens",
		name: "Sapiens",
		available: true,
		modelCount: 1,
		models: MODELS.filter(m => m.provider === "sapiens"),
	},
	{
		provider: "google",
		name: "Google",
		available: true,
		modelCount: 1,
		models: MODELS.filter(m => m.provider === "google"),
	},
];

const BUILTINS = ["default", "smol", "slow", "vision"];
const CUSTOMS = ["reviewer", "translator"];
const ROLES = [...BUILTINS, ...CUSTOMS];

function settingsPayload() {
	const modelRoles: Record<string, string> = {
		default: "agnes/agnes-3.0-flash",
		smol: "agnes/agnes-3.0-flash:high",
		slow: "sapiens/deepseek-v4.1-flash",
		vision: "google/gemini-4-hydrogen",
		reviewer: "agnes/agnes-3.0-flash:high",
		translator: "sapiens/deepseek-v4.1-flash",
	};
	const resolvedRoleModels = {
		default: { id: "agnes-3.0-flash", name: "Agnes 3.0 Flash", efforts: ["low", "medium", "high"] },
		smol: { id: "agnes-3.0-flash", name: "Agnes 3.0 Flash", efforts: ["low", "medium", "high"] },
		slow: { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", efforts: ["low", "high"] },
		vision: { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", efforts: ["low", "high"] },
		reviewer: { id: "agnes-3.0-flash", name: "Agnes 3.0 Flash", efforts: ["low", "medium", "high"] },
		translator: { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", efforts: ["low", "high"] },
	};
	const retryFallbackChains: Record<string, string[]> = {
		default: ["agnes/agnes-3.0-flash", "sapiens/deepseek-v4.1-flash", "google/gemini-4-hydrogen"],
		smol: ["agnes/agnes-3.0-flash:high", "sapiens/deepseek-v4.1-flash"],
		slow: ["sapiens/deepseek-v4.1-flash", "agnes/agnes-2.0-flash"],
		vision: ["google/gemini-4-hydrogen", "agnes/agnes-3.0-flash"],
		reviewer: ["agnes/agnes-3.0-flash:high", "sapiens/deepseek-v4.1-flash"],
		translator: ["sapiens/deepseek-v4.1-flash", "google/gemini-4-hydrogen"],
	};
	return {
		modelRoles,
		cycleOrder: ["default", "smol", "reviewer"],
		knownRoleIds: ROLES,
		resolvedRoleModels,
		"retry.fallbackChains": retryFallbackChains,
		modelRoleStorage: "global",
		modelRoleSources: {},
		sideChannelModel: "",
	};
}

const rpc = {
	request: async (method: string) => {
		switch (method) {
			case "settings.get":
				return settingsPayload();
			case "settings.set":
				return { ok: true };
			case "settings.projectOverrides":
				return { overrides: [] };
			case "settings.schema":
				return { providers: [] };
			case "providers.list":
				return { oauth: [], api: [] };
			case "models.listCustom":
				return { providers: {} };
			case "models.list":
			case "models.listAvailable":
				return MODELS;
			case "models.catalog":
				return CATALOG;
			case "models.detail":
				return { efforts: ["low", "high"] };
			case "providers.credentials":
				return [];
			default:
				return null;
		}
	},
	addEventListener: () => () => {},
} as never;

function stageWidth(target: number): number {
	return Math.min(target, Math.max(300, window.innerWidth - 60));
}

interface SceneOptions {
	target: number;
	visibleRole: string;
}

function measure(role: string) {
	const body = document.querySelector<HTMLElement>(".gui-model-rail-body");
	const grid = document.querySelector<HTMLElement>(".gui-role-grid");
	const cards = [...document.querySelectorAll<HTMLElement>(".gui-role-card")];
	const content = document.querySelector<HTMLElement>(".gui-settings-content");
	const activeTab = document
		.querySelector<HTMLElement>(".gui-model-tabs .gui-seg-item[aria-checked=true]")
		?.textContent?.trim();
	const cardRows = cards.map(card => {
		const tag = card.querySelector<HTMLElement>(".gui-role-tag")?.textContent?.trim() ?? "";
		const actions = card.querySelector<HTMLElement>(".gui-role-actions");
		const buttons = actions
			? [...actions.children].map(el => {
					const he = el as HTMLElement;
					const cs = getComputedStyle(he);
					return {
						cls: he.className.slice(0, 48),
						w: Math.round(he.getBoundingClientRect().width),
						sw: he.scrollWidth,
						cw: he.clientWidth,
						minW: cs.minWidth,
						flex: cs.flex,
						text: (he.textContent ?? "").trim().slice(0, 24),
						after: getComputedStyle(he, "::after").content,
					};
				})
			: [];
		const cardRect = card.getBoundingClientRect();
		const cardStyle = getComputedStyle(card);
		const last = actions?.lastElementChild as HTMLElement | null;
		const lastRect = last?.getBoundingClientRect();
		return {
			tag,
			cardW: Math.round(cardRect.width),
			cardTop: Math.round(cardRect.top),
			cardH: Math.round(cardRect.height),
			cardVisibility: cardStyle.visibility,
			cardDisplay: cardStyle.display,
			cardScroll: card.scrollWidth,
			cardClient: card.clientWidth,
			hasActions: actions !== null,
			actionsClient: actions?.clientWidth ?? -1,
			actionsScroll: actions?.scrollWidth ?? -1,
			actionsWrap: actions ? getComputedStyle(actions).flexWrap : "",
			actionsOverflow: actions ? actions.scrollWidth - actions.clientWidth : -1,
			lastRightGap: lastRect ? Math.round(cardRect.right - lastRect.right) : -1,
			buttons,
		};
	});
	const thinking = [...document.querySelectorAll<HTMLElement>(".gui-role-thinking")].map(el => {
		const cs = getComputedStyle(el);
		return {
			w: Math.round(el.getBoundingClientRect().width),
			h: Math.round(el.getBoundingClientRect().height),
			minW: cs.minWidth,
			pad: cs.padding,
			fontSize: cs.fontSize,
			inRow: el.closest(".gui-role-fallback-row") !== null,
		};
	});
	const fallbackRows = [...document.querySelectorAll<HTMLElement>(".gui-role-fallback-row")];
	const fallbackRowOverflow = fallbackRows.map(row => row.scrollWidth - row.clientWidth);
	const rowOverflows = fallbackRowOverflow.filter(diff => diff > 1).length;
	return {
		thinking,
		fallbackRowCount: fallbackRows.length,
		fallbackRowOverflows: rowOverflows,
		maxFallbackRowOverflow: Math.max(0, ...fallbackRowOverflow),
		activeTab: activeTab ?? "",
		cardCount: cards.length,
		visibleRole: role,
		stageW: document.querySelector<HTMLElement>("[data-w577-role-stage]")?.getBoundingClientRect().width ?? -1,
		bodyW: body ? Math.round(body.getBoundingClientRect().width) : -1,
		railBodyClient: body?.clientWidth ?? -1,
		railBodyScroll: body?.scrollWidth ?? -1,
		railBodyOverflowX: body ? body.scrollWidth - body.clientWidth : -1,
		gridCols: grid ? getComputedStyle(grid).gridTemplateColumns : "",
		contentClient: content?.clientWidth ?? -1,
		contentScroll: content?.scrollWidth ?? -1,
		overflowingActions: cardRows.filter(r => r.actionsOverflow > 1).length,
		maxActionsOverflow: Math.max(0, ...cardRows.map(r => r.actionsOverflow)),
		overflowingCards: cardRows.filter(r => r.cardScroll > r.cardClient + 1).length,
		actionCards: cardRows.filter(r => r.hasActions).length,
		cardRows,
	};
}

async function render(root: HTMLElement, opts: SceneOptions): Promise<void> {
	localStorage.clear();
	await mount(
		<div
			data-w577-role-stage=""
			style={{
				width: stageWidth(opts.target),
				maxWidth: "100%",
				padding: "20px 24px",
				boxSizing: "border-box",
				background: "var(--color-background)",
				color: "var(--color-text)",
				margin: "0 auto",
			}}
		>
			<div className="gui-settings-content" style={{ maxWidth: 840, height: "auto", overflow: "visible" }}>
				<ModelSettingsPage rpc={rpc} sessionId={null} />
			</div>
		</div>,
		root,
	);
	await sleep(700);
}

function scenario(target: number, label: string): GuiScenario {
	return {
		capture: "[data-w577-role-stage]",
		async render(root) {
			await render(root, { target, visibleRole: label });
		},
		measure: () => measure(label),
		expect: {
			cardCount: 6,
			actionCards: 2,
			overflowingActions: 0,
			maxActionsOverflow: 0,
			overflowingCards: 0,
			railBodyOverflowX: { max: 0 },
		},
	};
}

export default {
	// Stage widths chosen so the role rail body lands at the audit's model1324
	// (~521px, two 255px columns) and model1100 (~457px, one column) widths.
	"w577-role-layout-521": scenario(889, "two-column"),
	"w577-role-layout-457": scenario(825, "one-column"),
} satisfies Record<string, GuiScenario>;
