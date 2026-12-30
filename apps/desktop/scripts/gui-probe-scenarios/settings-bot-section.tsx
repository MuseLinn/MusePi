/**
 * Settings → Bot management: the team section rendered for real in its
 * settings column (no inline width — `--width` drives the layout, so the
 * narrow run measures the real responsive rules).
 *
 * What this proves:
 *  1. the page desc renders in the settings voice, above the main-bot strip;
 *  2. every bot is a main chip and a grouped roster row with a real avatar,
 *     role tag and model/summary hint; empty sections and 未分组 stay visible;
 *  3. the 「全部 Bot · N」 readout agrees with the roster;
 *  4. clicking a member enters that bot's shared manage pane (one hero + one
 *     tab strip, never a nested team hero) with back and 打开会话 actions.
 */
import { t } from "@musepi/client-core";
import BotSettingsPage from "../../src/plugins/bot-lane/bot-settings-page";
import type { GuiScenario } from "../gui-probe-helpers";
import { clickText, measure, mount, sleep } from "../gui-probe-helpers";

const bots = [
	{
		id: "bot2",
		name: "小研",
		main: true,
		pinned: true,
		title: "主理人",
		model: "openai/gpt-5.2",
		activity: { text: "Hi, I'm Bot 2 — ready to help. What should I focus on first?", working: false, updatedAt: 1 },
	},
	{
		id: "hagen",
		name: "Hagen·统筹",
		pinned: true,
		title: "统筹",
		model: "anthropic/claude-sonnet",
		description: "调研范围已确认，下一步整理参考实现并同步给各位",
	},
	{
		id: "leo",
		name: "Leo·研发",
		title: "研发",
		model: "mock/alpha",
		hidden: true,
		description: "r15 已通过，正在按反馈调整配色与间距细节",
	},
	{
		id: "gina",
		name: "Gina",
		description: "还没有角色标签的新成员",
	},
];

const sections = [
	{ id: "research", name: "研究", botIds: ["hagen"] },
	{ id: "ops", name: "运营", botIds: [] },
];

function stubRpc() {
	return {
		request: async (method: string) => {
			if (method === "bot.list") return bots;
			if (method === "bot.sections") return sections;
			if (method === "bot.get") return bots[0];
			if (method === "bot.templates") return [];
			if (method === "cron.list") return [];
			if (method === "memory.workspace") return { files: [], supported: true };
			if (method === "models.listAvailable" || method === "models.catalog") return [];
			if (method === "presets.list") return { modes: [] };
			if (method === "settings.get") return { modelRoles: {} };
			if (method === "bot.persona") return { identity: "", soul: "", user: "" };
			if (method === "bot.avatarRead") return { dataUrl: null };
			if (method === "bot.avatarLibraryList") return { entries: [], total: 0 };
			if (method === "bot.mcpToken") return { token: null };
			if (method === "bot.mcpEndpoint") return { url: null };
			if (method === "bot.webhookSecret") return { secret: null };
			if (method === "bot.webhookEndpoint") return { url: null };
			if (method === "connectors.list") return { servers: [] };
			return {};
		},
		addEventListener: () => () => undefined,
	} as never;
}

const SELECTORS = {
	desc: ".gui-bot-team-desc",
	mainChip: "[data-bot-team-chip='bot2']",
	count: "[data-bot-team-count]",
	search: ".gui-bot-team-search input",
	row: "[data-bot-team-row='hagen']",
	emptyGroup: "[data-bot-team-empty-group='ops']",
	back: "[data-bot-team-back]",
	openChat: "[data-bot-settings-open-chat]",
	detail: "[data-bot-team-detail='leo']",
	hero: ".gui-bot-manage-head",
	tabs: ".gui-bot-manage-tabs",
};

function page() {
	return (
		<div className="gui-settings-view">
			<div className="gui-settings-main">
				<div className="gui-settings-surface">
					<div className="gui-settings-content">
						<BotSettingsPage rpc={stubRpc()} onOpenSession={() => undefined} />
					</div>
				</div>
			</div>
		</div>
	);
}

function overflowX(root: Element | null): number {
	return root ? Math.max(0, root.scrollWidth - root.clientWidth) : 0;
}

export default {
	"settings-bot-section": {
		capture: ".gui-settings-view",
		async render(root: HTMLElement) {
			await mount(page(), root);
			await sleep(400);
		},
		async measure(body: ParentNode) {
			const view = body.querySelector<HTMLElement>(".gui-settings-view");
			return {
				elements: measure(body, SELECTORS),
				rosterCount: body.querySelectorAll("[data-bot-team-row]").length,
				chipCount: body.querySelectorAll("[data-bot-team-chip]").length,
				groupCount: body.querySelectorAll("[data-bot-team-group]").length,
				emptyGroupVisible: body.querySelector(SELECTORS.emptyGroup) !== null,
				avatarCount: body.querySelectorAll("[data-bot-team-row] .gui-agent-avatar").length,
				countText: body.querySelector(SELECTORS.count)?.textContent?.trim() ?? "",
				countMatches:
					body.querySelector(SELECTORS.count)?.textContent === `${t("settings.botTeamAllBots")} · ${bots.length}`,
				overflowX: overflowX(view),
			};
		},
		expect: {
			desc: { "box.h": { min: 16 } },
			mainChip: { "box.h": { min: 32 } },
			row: { "box.h": { min: 44 } },
			search: { "box.h": { min: 24 } },
			rosterCount: 4,
			chipCount: 4,
			groupCount: 3,
			emptyGroupVisible: true,
			avatarCount: 4,
			countMatches: true,
			overflowX: 0,
		},
	},
	"settings-bot-section-select": {
		capture: ".gui-settings-view",
		async render(root: HTMLElement) {
			await mount(page(), root);
			await sleep(300);
			await clickText(document.body, "[data-bot-team-row]", "Leo·研发");
			await sleep(500);
		},
		async measure(body: ParentNode) {
			const view = body.querySelector<HTMLElement>(".gui-settings-view");
			return {
				elements: measure(body, SELECTORS),
				rosterCount: body.querySelectorAll("[data-bot-team-row]").length,
				detailIsLeo: body.querySelector(SELECTORS.detail) !== null,
				detailName: body.querySelector(".gui-agent-info-name")?.textContent ?? "",
				heroCount: body.querySelectorAll(SELECTORS.hero).length,
				tabsCount: body.querySelectorAll(SELECTORS.tabs).length,
				avatarCount: body.querySelectorAll("[data-bot-team-detail] .gui-agent-avatar").length,
				overflowX: overflowX(view),
			};
		},
		expect: {
			rosterCount: 0,
			detailIsLeo: true,
			detailName: "Leo·研发",
			heroCount: 1,
			tabsCount: 1,
			back: { "box.h": { min: 26 } },
			openChat: { "box.h": { min: 26 } },
			overflowX: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
