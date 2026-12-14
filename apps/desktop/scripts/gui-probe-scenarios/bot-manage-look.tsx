/**
 * Visual of the right-hand bot pane: default identity, then the inline
 * appearance editor after the avatar is clicked.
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
	model: "mock/alpha",
	preset: "work",
	workspace: "/tmp/hagen",
	main: true as const,
};

const rpc = {
	request: async (method: string, params?: unknown) => {
		if (method === "bot.get") return { ...bot };
		if (method === "bot.upsert") return { ...bot, ...(params as object) };
		if (method === "models.listAvailable")
			return [{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" }];
		if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
		if (method === "bot.persona") return { identity: "", soul: "", user: "" };
		if (method === "cron.list") return { tasks: [], runs: [] };
		if (method === "memory.workspace")
			return { supported: true, files: [{ name: "MEMORY.md", size: 240 }] };
		if (method === "notes.list")
			return { notes: [{ id: "brief", body: "Keep the weekly brief short.\nNext: ship 0.8." }] };
		return { ok: true };
	},
} as never;

const pane = (
	<div style={{ width: 380, height: 900, background: "var(--color-background)", padding: 12 } as CSSProperties}>
		<PromptProvider>
			<BotManagePane rpc={rpc} bot={bot} onOpenKnowledge={() => {}} />
		</PromptProvider>
	</div>
);

/** Right-edge panel geometry: the pane hugs the window's right edge (the
 *  reported clip: popover flipped above the hero into a sliver at the
 *  window top), at normal and minimum panel widths. The popover is a
 *  380px card — wider than the narrow panel — so both the vertical flip
 *  guard and the window-room fallback in useFloatingMenu are exercised. */
function edgeScene(panelW: number): ReactNode {
	return (
		<div
			style={
				{
					width: "100%",
					height: 720,
					display: "flex",
					justifyContent: "flex-end",
					alignItems: "flex-start",
					background: "var(--color-background)",
					padding: 12,
					boxSizing: "border-box",
				} as CSSProperties
			}
		>
			<div style={{ width: panelW, height: 700 }}>
				<PromptProvider>
					<BotManagePane rpc={rpc} bot={bot} onOpenKnowledge={() => {}} />
				</PromptProvider>
			</div>
		</div>
	);
}

async function renderEdgePop(root: HTMLElement, panelW: number): Promise<void> {
	await mount(edgeScene(panelW), root);
	await sleep(200);
	root.querySelector<HTMLElement>("[data-bot-appear-toggle] .gui-agent-avatar")?.click();
	for (let i = 0; i < 40; i++) {
		await sleep(100);
		const pop = document.querySelector<HTMLElement>(".gui-bot-look-pop");
		if (pop && pop.getBoundingClientRect().height > 50) break;
	}
	await sleep(300);
}

function measureEdgePop() {
	const pop = document.querySelector<HTMLElement>(".gui-bot-look-pop");
	const hero = document.querySelector<HTMLElement>("[data-bot-appear-toggle]");
	const avatar = hero?.querySelector<HTMLElement>(".gui-agent-avatar");
	const p = pop?.getBoundingClientRect();
	const h = hero?.getBoundingClientRect();
	const a = avatar?.getBoundingClientRect();
	return {
		elements: {
			popover: readElement(pop),
		},
		popLeftGap: p ? Math.round(p.left) : -1,
		popRightGap: p ? Math.round(window.innerWidth - p.right) : -1,
		popTopGap: p ? Math.round(p.top) : -1,
		popBottomGap: p ? Math.round(window.innerHeight - p.bottom) : -1,
		popH: p ? Math.round(p.height) : -1,
		heroGap: p && h ? Math.round(p.top - h.bottom) : -999,
		avatarLeftVsPopLeft: a && p ? Math.round(a.left - p.left) : -999,
	};
}

const edgeExpect = {
	popLeftGap: { min: 0 },
	popRightGap: { min: 0 },
	popTopGap: { min: 0 },
	popBottomGap: { min: 0 },
	popH: { min: 200 },
	heroGap: { min: 0, max: 16 },
};

/** Compact-popover geometry over the right-edge pane above: measures the
 *  popover box, the first shape cell + stage, the first colour dot, and
 *  the tab row's selected-segment treatment. */
function measureCompactPop() {
	const pop = document.querySelector<HTMLElement>(".gui-bot-look-pop");
	const p = pop?.getBoundingClientRect();
	const cell = pop?.querySelector<HTMLElement>(".gui-bot-look-family")?.getBoundingClientRect();
	const stage = pop?.querySelector<HTMLElement>(".gui-bot-look-family-stage")?.getBoundingClientRect();
	const dot = pop?.querySelector<HTMLElement>(".gui-bot-color")?.getBoundingClientRect();
	const tabs = pop?.querySelector<HTMLElement>(".gui-bot-look-pop-tabs");
	const segItems = tabs ? [...tabs.querySelectorAll<HTMLElement>("[role='radio'], [data-segmented-item], button")] : [];
	const activeSeg = segItems.find(el => el.getAttribute("aria-checked") === "true" || el.dataset.selected === "true");
	const idleSeg = segItems.find(el => el !== activeSeg);
	const reset = pop?.querySelector<HTMLElement>("[data-bot-look-reset-default]");
	return {
		elements: { popover: readElement(pop) },
		popW: p ? Math.round(p.width) : -1,
		popH: p ? Math.round(p.height) : -1,
		cellW: cell ? Math.round(cell.width) : -1,
		cellH: cell ? Math.round(cell.height) : -1,
		stageW: stage ? Math.round(stage.width) : -1,
		dotW: dot ? Math.round(dot.width) : -1,
		// Reset sits in the tab row (dsbot hierarchy), not in a footer band.
		resetSameRow: Boolean(
			reset && tabs && Math.abs(reset.getBoundingClientRect().top - tabs.getBoundingClientRect().top) < 12,
		),
		resetBgTransparent: reset ? getComputedStyle(reset).backgroundColor : "",
		// Segmented's selected fill rides the sliding thumb behind the
		// active item (the item itself stays transparent).
		activeSegBg: tabs?.querySelector<HTMLElement>(".gui-seg-thumb")
			? getComputedStyle(tabs.querySelector<HTMLElement>(".gui-seg-thumb")!).backgroundColor
			: "",
		idleSegBg: idleSeg ? getComputedStyle(idleSeg).backgroundColor : "",
		// The popover still opens below the hero and inside the viewport.
		popRightGap: p ? Math.round(window.innerWidth - p.right) : -1,
		popBottomGap: p ? Math.round(window.innerHeight - p.bottom) : -1,
	};
}

const scenarios = {
	"bot manage pane": {
		capture: ".gui-bot-manage",
		async render(root) {
			await mount(pane, root);
			await sleep(200);
			return undefined;
		},
		measure(body) {
			const rootNode = body.querySelector<HTMLElement>(".gui-bot-manage");
			const avatar = rootNode?.querySelector<HTMLElement>(".gui-bot-manage-head .gui-agent-avatar");
			const badge = avatar?.querySelector<HTMLElement>(".gui-agent-avatar-badge");
			const a = avatar?.getBoundingClientRect();
			const b = badge?.getBoundingClientRect();
			return {
				elements: {
					pane: readElement(rootNode),
					head: readElement(rootNode?.querySelector(".gui-bot-manage-head") ?? null),
					editor: rootNode?.querySelectorAll("[data-bot-look]").length ?? 0,
				},
				// Hero crown (main bot, 72px face): fixed 17px disc straddling
				// the avatar's top-left, whole inside the sticky head.
				heroBadgeW: b ? Math.round(b.width) : -1,
				heroBadgeOverhangLeft: a && b ? Math.round(a.left - b.left) : -1,
				heroBadgeOverhangTop: a && b ? Math.round(a.top - b.top) : -1,
			};
		},
		expect: {
			heroBadgeW: { min: 16, max: 18 },
			heroBadgeOverhangLeft: { min: 3, max: 7 },
			heroBadgeOverhangTop: { min: 3, max: 7 },
		},
	},
	"bot manage appearance editor": {
		capture: ".gui-bot-manage",
		async render(root) {
			await mount(pane, root);
			await sleep(150);
			document.querySelector<HTMLElement>("[data-bot-appear-toggle]")?.click();
			await sleep(250);
			return undefined;
		},
		measure(body) {
			const rootNode = body.querySelector<HTMLElement>(".gui-bot-manage");
			return {
				elements: {
					pane: readElement(rootNode),
					editor: readElement(rootNode?.querySelector("[data-bot-look]") ?? null),
					dots: rootNode?.querySelectorAll("[data-bot-tint]").length ?? 0,
					squareSwatch: rootNode?.querySelectorAll("input[type='color']").length ?? 0,
				},
			};
		},
	},
	"bot look popover right edge": {
		capture: "viewport",
		async render(root) {
			await renderEdgePop(root, 300);
			return undefined;
		},
		measure: measureEdgePop,
		expect: edgeExpect,
	},
	"bot look popover narrow panel": {
		capture: "viewport",
		async render(root) {
			await renderEdgePop(root, 240);
			return undefined;
		},
		measure: measureEdgePop,
		expect: edgeExpect,
	},
	"bot manage settings identity badge": {
		capture: ".gui-bot-manage",
		async render(root) {
			await mount(pane, root);
			await sleep(150);
			root.querySelector<HTMLElement>("[data-bot-manage-settings-open]")?.click();
			for (let i = 0; i < 30; i++) {
				await sleep(100);
				if (root.querySelector(".bm-settings-id")) break;
			}
			await sleep(200);
			return undefined;
		},
		measure(body) {
			const card = body.querySelector<HTMLElement>(".bm-settings-id");
			const avatar = card?.querySelector<HTMLElement>(".gui-agent-avatar");
			const badge = avatar?.querySelector<HTMLElement>(".gui-agent-avatar-badge");
			const a = avatar?.getBoundingClientRect();
			const b = badge?.getBoundingClientRect();
			return {
				elements: { card: readElement(card) },
				// Settings identity card (44px face): same fixed straddle,
				// whole inside the card (its 12px inline padding absorbs the
				// 5px overhang + 2px ring).
				idBadgeW: b ? Math.round(b.width) : -1,
				idBadgeOverhangLeft: a && b ? Math.round(a.left - b.left) : -1,
				idBadgeInsideCard: Boolean(a && b && card && b.left >= card.getBoundingClientRect().left - 1),
			};
		},
		expect: {
			idBadgeW: { min: 16, max: 18 },
			idBadgeOverhangLeft: { min: 3, max: 7 },
			idBadgeInsideCard: true,
		},
	},
	"bot look popover compact": {
		capture: "viewport",
		async render(root) {
			await renderEdgePop(root, 300);
			return undefined;
		},
		measure: measureCompactPop,
		// Baseline-only expect (the geometry contract): the popover opens
		// below the hero, inside the viewport, at the compact width.
		expect: {
			// Compact width band (baseline was 380): 332px nominal.
			popW: { min: 320, max: 344 },
			cellH: { min: 36, max: 40 },
			stageW: { min: 22, max: 26 },
			dotW: { min: 17, max: 19 },
			popRightGap: { min: 0 },
			popBottomGap: { min: 0 },
			resetSameRow: true,
			resetBgTransparent: "rgba(0, 0, 0, 0)",
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
