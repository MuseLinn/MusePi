/**
 * W467 Settings → Bot management: the team home (main chips, grouped list),
 * the group map, the member detail (shared BotManagePane) and its action
 * menu. Run in both themes and at `--width 900` / `--width 560`.
 *
 * Fixture: six members across 研究 / 运营 (empty) / 发布 and 未分组, with a
 * hidden member and a private one so the status badges and counts are real.
 */
import { t } from "@musepi/client-core";
import BotSettingsPage from "../../src/plugins/bot-lane/bot-settings-page";
import type { GuiScenario } from "../gui-probe-helpers";
import { clickText, measure, mount, sleep } from "../gui-probe-helpers";

const bots = [
	{
		id: "chief",
		name: "小研",
		main: true,
		pinned: true,
		title: "主理人",
		model: "openai/gpt-5.2",
		description: "统筹团队与需求，跟进每一件事的收尾",
	},
	{
		id: "hagen",
		name: "Hagen·统筹",
		title: "统筹",
		model: "anthropic/claude-sonnet",
		description: "调研范围已确认，下一步整理参考实现并同步给各位",
		activity: { text: "正在核对参考实现", working: true, updatedAt: 2 },
	},
	{
		id: "leo",
		name: "Leo·研发",
		title: "研发",
		model: "mock/alpha",
		pinned: true,
		description: "r15 已通过，正在按反馈调整配色与间距细节",
	},
	{
		id: "gina",
		name: "Gina·发布",
		title: "发布",
		model: "openai/gpt-5-mini",
		description: "发布节奏与变更记录",
	},
	{
		id: "mina",
		name: "Mina·测试",
		title: "测试",
		model: "mock/alpha",
		hidden: true,
		description: "回归与视觉走查",
	},
	{
		id: "ada",
		name: "Ada",
		private: true,
		description: "私密成员：只处理自己的会话",
	},
];

const sections = [
	{ id: "research", name: "研究", botIds: ["hagen", "leo"] },
	{ id: "ops", name: "运营", botIds: [] },
	{ id: "release", name: "发布", botIds: ["gina"] },
];

function stubRpc(list = bots) {
	return {
		request: async (method: string) => {
			if (method === "bot.list") return list;
			if (method === "bot.sections") return sections;
			if (method === "bot.get") return list[0];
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
	mainChip: "[data-bot-team-chip='chief']",
	newChip: "[data-bot-team-add-chip]",
	count: "[data-bot-team-count]",
	search: ".gui-bot-team-search input",
	viewToggle: "[data-bot-team-view-toggle]",
	newButton: ".gui-bot-team-new",
	row: "[data-bot-team-row='hagen']",
	emptyGroup: "[data-bot-team-empty-group='ops']",
	map: "[data-bot-team-map]",
	lane: "[data-bot-team-lane='research']",
	card: "[data-bot-team-card='hagen']",
	emptyLane: "[data-bot-team-lane='ops'] [data-bot-team-empty-group='ops']",
	detail: "[data-bot-team-detail='hagen']",
	back: "[data-bot-team-back]",
	openChat: "[data-bot-settings-open-chat]",
	more: "[data-bot-team-more]",
	hero: ".gui-bot-manage-head",
	tabs: ".gui-bot-manage-tabs",
	emptyState: "[data-bot-team-empty]",
	emptyNew: "[data-bot-team-empty] [data-bot-team-new]",
};

function page(list = bots) {
	return (
		<div className="gui-settings-view">
			<div className="gui-settings-main">
				<div className="gui-settings-surface">
					<div className="gui-settings-content">
						<BotSettingsPage rpc={stubRpc(list)} onOpenSession={() => undefined} />
					</div>
				</div>
			</div>
		</div>
	);
}

function overflowX(root: Element | null): number {
	return root ? Math.max(0, root.scrollWidth - root.clientWidth) : 0;
}

function viewOverflow(body: ParentNode): number {
	return overflowX(body.querySelector<HTMLElement>(".gui-settings-view"));
}

export default {
	"w467-team-home": {
		capture: ".gui-settings-view",
		async render(root: HTMLElement) {
			await mount(page(), root);
			await sleep(400);
		},
		measure(body: ParentNode) {
			const chips = [...body.querySelectorAll<HTMLElement>("[data-bot-team-chip]")].map(
				el => el.dataset.botTeamChip,
			);
			const groups = [...body.querySelectorAll<HTMLElement>("[data-bot-team-group]")].map(
				el => el.dataset.botTeamGroup,
			);
			const rows = [...body.querySelectorAll<HTMLElement>("[data-bot-team-row]")].map(el => el.dataset.botTeamRow);
			return {
				elements: measure(body, SELECTORS),
				chipCount: chips.length,
				chipOrder: chips.join(","),
				mainChipCount: body.querySelectorAll(".gui-bot-team-chip--main").length,
				chipAvatars: body.querySelectorAll("[data-bot-team-chip] .gui-agent-avatar").length,
				rowCount: rows.length,
				rowOrder: rows.join(","),
				rowAvatars: body.querySelectorAll("[data-bot-team-row] .gui-agent-avatar").length,
				groupOrder: groups.join(","),
				emptyGroupVisible: body.querySelector(SELECTORS.emptyGroup) !== null,
				countText: body.querySelector(SELECTORS.count)?.textContent?.trim() ?? "",
				countMatches:
					body.querySelector(SELECTORS.count)?.textContent === `${t("settings.botTeamAllBots")} · ${bots.length}`,
				overflowX: viewOverflow(body),
			};
		},
		expect: {
			desc: { "box.h": { min: 16 } },
			mainChip: { "box.h": { min: 32 } },
			newChip: { "box.h": { min: 32 } },
			row: { "box.h": { min: 44 } },
			search: { "box.h": { min: 24 } },
			chipCount: 6,
			chipOrder: "hagen,chief,leo,gina,mina,ada",
			mainChipCount: 1,
			chipAvatars: 6,
			rowCount: 6,
			rowAvatars: 6,
			groupOrder: "research,ops,release,ungrouped",
			emptyGroupVisible: true,
			countMatches: true,
			overflowX: 0,
		},
	},
	"w467-team-map": {
		capture: ".gui-settings-view",
		async render(root: HTMLElement) {
			await mount(page(), root);
			await sleep(300);
			await clickText(root, ".gui-bot-team-view-toggle .gui-seg-item", t("settings.botTeamViewMap"));
			await sleep(300);
		},
		measure(body: ParentNode) {
			const lanes = [...body.querySelectorAll<HTMLElement>("[data-bot-team-lane]")].map(
				el => el.dataset.botTeamLane,
			);
			const cards = [...body.querySelectorAll<HTMLElement>("[data-bot-team-card]")].map(
				el => el.dataset.botTeamCard,
			);
			return {
				elements: measure(body, SELECTORS),
				mapPresent: body.querySelector(SELECTORS.map) !== null,
				rowCount: body.querySelectorAll("[data-bot-team-row]").length,
				lanes: lanes.join(","),
				cardCount: cards.length,
				cardOrder: cards.join(","),
				cardAvatars: body.querySelectorAll("[data-bot-team-card] .gui-agent-avatar").length,
				emptyLaneVisible: body.querySelector(SELECTORS.emptyLane) !== null,
				overflowX: viewOverflow(body),
			};
		},
		expect: {
			mapPresent: true,
			rowCount: 0,
			lanes: "research,ops,release,ungrouped",
			cardCount: 6,
			cardOrder: "hagen,leo,gina,chief,mina,ada",
			cardAvatars: 6,
			emptyLaneVisible: true,
			card: { "box.h": { min: 64 } },
			overflowX: 0,
		},
	},
	"w467-team-detail": {
		capture: ".gui-settings-view",
		async render(root: HTMLElement) {
			await mount(page(), root);
			await sleep(300);
			await clickText(document.body, "[data-bot-team-row]", "Hagen·统筹");
			await sleep(550);
		},
		measure(body: ParentNode) {
			return {
				elements: measure(body, SELECTORS),
				detailPresent: body.querySelector(SELECTORS.detail) !== null,
				rosterRows: body.querySelectorAll("[data-bot-team-row]").length,
				chips: body.querySelectorAll("[data-bot-team-chip]").length,
				heroCount: body.querySelectorAll(SELECTORS.hero).length,
				tabsCount: body.querySelectorAll(SELECTORS.tabs).length,
				detailName: body.querySelector(".gui-agent-info-name")?.textContent ?? "",
				overflowX: viewOverflow(body),
			};
		},
		expect: {
			detailPresent: true,
			rosterRows: 0,
			chips: 0,
			heroCount: 1,
			tabsCount: 1,
			detailName: "Hagen·统筹",
			back: { "box.h": { min: 26 } },
			openChat: { "box.h": { min: 26 } },
			more: { "box.h": { min: 26 } },
			overflowX: 0,
		},
	},
	"w467-team-detail-menu": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(page(), root);
			await sleep(300);
			await clickText(document.body, "[data-bot-team-row]", "Hagen·统筹");
			await sleep(450);
			await clickText(document.body, "[data-bot-team-more]", "");
			await sleep(300);
		},
		measure(body: ParentNode) {
			const menu = body.querySelector<HTMLElement>(".gui-bot-team-menu");
			const rect = menu?.getBoundingClientRect();
			return {
				elements: measure(body, SELECTORS),
				menuPresent: menu !== null,
				menuItems: body.querySelectorAll(".gui-bot-team-menu .gui-menu-item").length,
				menuBox: rect ? { w: Math.round(rect.width), h: Math.round(rect.height) } : null,
				menuInsideViewport:
					rect !== null &&
					rect !== undefined &&
					rect.left >= 0 &&
					rect.right <= window.innerWidth &&
					rect.top >= 0 &&
					rect.bottom <= window.innerHeight,
			};
		},
		expect: {
			menuPresent: true,
			menuItems: 8,
			menuInsideViewport: true,
		},
	},
	"w467-team-empty": {
		capture: ".gui-settings-view",
		async render(root: HTMLElement) {
			await mount(page([]), root);
			await sleep(400);
		},
		measure(body: ParentNode) {
			return {
				elements: measure(body, SELECTORS),
				emptyVisible: body.querySelector(SELECTORS.emptyState) !== null,
				rowCount: body.querySelectorAll("[data-bot-team-row]").length,
				chipCount: body.querySelectorAll("[data-bot-team-chip]").length,
				overflowX: viewOverflow(body),
			};
		},
		expect: {
			emptyVisible: true,
			rowCount: 0,
			chipCount: 0,
			emptyNew: { "box.h": { min: 26 } },
			overflowX: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
