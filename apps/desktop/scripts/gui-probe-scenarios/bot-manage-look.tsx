/**
 * Visual of the right-hand bot pane: default identity, then the inline
 * appearance editor after the avatar is clicked.
 */
import type { CSSProperties } from "react";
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
} satisfies Record<string, GuiScenario>;

export default scenarios;
