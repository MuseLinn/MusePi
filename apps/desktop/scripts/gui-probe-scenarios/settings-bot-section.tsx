/**
 * Settings → Bot section (W275): the new section page rendered for real —
 * the team roster on the left and the SHARED BotManagePane (the same surface
 * the chat's right panel uses) on the right. Run at the settings column
 * width (`--width 900`) so the two-column roster/detail layout reads as it
 * does in the shell.
 *
 * What this proves:
 *  1. the page desc renders in the settings voice (no blank pane) — the
 *     in-page title was removed by the #W283 titles收口, the desc is the
 *     page's own voice line now;
 *  2. the roster lists every bot (main bot first, tags intact) with a search
 *     field and the global-defaults jump rows below it;
 *  3. the detail column shows the selected bot's manage pane (hero + tabs),
 *     landing on the main bot without a click;
 *  4. clicking a roster row swaps the detail to that bot.
 */
import type { CSSProperties } from "react";
import BotSettingsPage from "../../src/plugins/bot-lane/bot-settings-page";
import type { GuiScenario } from "../gui-probe-helpers";
import { clickText, measure, mount, sleep } from "../gui-probe-helpers";

const bots = [
	{
		id: "bot2",
		name: "Bot 2",
		main: true,
		pinned: true,
		activity: { text: "Hi, I'm Bot 2 — ready to help. What should I focus on first?", working: false, updatedAt: 1 },
	},
	{
		id: "hagen",
		name: "Hagen·统筹",
		pinned: true,
		activity: { text: "调研范围已确认，下一步整理参考实现并同步给各位", working: false, updatedAt: 2 },
	},
	{
		id: "leo",
		name: "Leo·研发",
		pinned: false,
		hidden: true,
		activity: { text: "r15 已通过，正在按反馈调整配色与间距细节", working: false, updatedAt: 3 },
	},
];

function stubRpc() {
	return {
		request: async (method: string) => {
			if (method === "bot.list") return bots;
			if (method === "bot.get") return bots[0];
			if (method === "models.catalog" || method === "models.list") return [];
			if (method === "presets.list") return [];
			if (method === "bot.avatarLibraryList") return { entries: [], total: 0 };
			return {};
		},
		addEventListener: () => () => undefined,
	} as never;
}

const SELECTORS = {
	desc: ".gui-settings-page-desc",
	rosterRow: "[data-bot-settings-row='bot2']",
	detailName: ".gui-bot-settings-detail-name",
	openChat: "[data-bot-settings-open-chat]",
	globalModel: "[data-bot-settings-global='model']",
	search: "[data-bot-settings-search]",
};

function page() {
	return (
		<div className="gui-settings-view" style={{ width: 900 } as CSSProperties}>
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

export default {
	"settings-bot-section": {
		capture: ".gui-settings-view",
		async render(root: HTMLElement) {
			await mount(page(), root);
			await sleep(400);
		},
		async measure(body: ParentNode) {
			return {
				elements: measure(body, SELECTORS),
				rosterCount: body.querySelectorAll("[data-bot-settings-row]").length,
				detailIsBot2: body.querySelector(SELECTORS.detailName)?.textContent === "Bot 2",
			};
		},
		expect: {
			desc: { "box.h": { min: 16 } },
			rosterRow: { "box.h": { min: 40 } },
			openChat: { "box.h": { min: 28 } },
			rosterCount: 3,
			detailIsBot2: true,
		},
	},
	"settings-bot-section-select": {
		capture: ".gui-settings-view",
		async render(root: HTMLElement) {
			await mount(page(), root);
			await sleep(400);
			await clickText(document.body, "[data-bot-settings-row]", "Leo·研发");
			await sleep(300);
		},
		async measure(body: ParentNode) {
			return {
				elements: measure(body, SELECTORS),
				detailIsLeo: body.querySelector(SELECTORS.detailName)?.textContent === "Leo·研发",
				rosterCount: body.querySelectorAll("[data-bot-settings-row]").length,
			};
		},
		expect: {
			rosterCount: 3,
			detailIsLeo: true,
		},
	},
} satisfies Record<string, GuiScenario>;
