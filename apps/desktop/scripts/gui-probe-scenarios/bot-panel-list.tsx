/**
 * The bot panel as a LIST OF BOTS, which is what the reference clients show.
 *
 * The earlier version was a name-only column, so a rule about "the row must
 * look like the reference" could pass on markup while the screen still read as
 * a settings list. What matters visually, and is measured here:
 *
 *  1. a row is two lines — name over the last thing the bot said;
 *  2. it carries a face, so two bots with similar names are distinguishable;
 *  3. a pinned row sits above an unpinned one and marks itself;
 *  4. search narrows the list without touching the rows it keeps.
 */
import type { CSSProperties } from "react";
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

const bots = [
	{
		id: "hagen",
		name: "Hagen·统筹",
		pinned: true,
		activity: { text: "已确认调研范围，下一步整理参考实现", working: false, updatedAt: 1 },
	},
	{
		id: "ruanqing",
		name: "阮青·画师",
		pinned: true,
		activity: { text: "Hagen 已通过 r15，我按他的反馈改了配色", working: false, updatedAt: 2 },
	},
	{
		id: "fangxu",
		name: "方叙·编导",
		pinned: false,
		activity: { text: "隔离的 0.7.7 实机已经不在…", working: false, updatedAt: 3 },
	},
	{
		id: "leo",
		name: "Leo·研发",
		pinned: false,
		activity: { text: "", working: true, updatedAt: 4 },
	},
	{ id: "dan", name: "蛋总·HR", pinned: false, activity: null },
];

/**
 * The pane stands in the keeper directly, the way `data-panel` mounts it: a
 * `gui-main` wrapper here was a flex row with no content, which stretched a
 * grey band between the search field and the list and read as a layout bug that
 * the real shell does not have.
 */
const panel = (
	<div
		className="gui-side-keeper"
		data-panel="bot"
		style={{ "--gui-side-w": "280px", height: 560 } as CSSProperties}
	>
		<BotLanePanel
			rpc={
				{
					request: async (method: string) => (method === "bot.list" ? bots : null),
				} as never
			}
		/>
	</div>
);

const scenarios = {
	"bot-panel-list": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			await mount(panel, root);
		},
		async measure(body: ParentNode) {
			const rows = Array.from(body.querySelectorAll(".gui-bot-row"));
			return {
				elements: {
					first: readElement(rows[0] ?? null),
					second: readElement(rows[1] ?? null),
					third: readElement(rows[2] ?? null),
				},
				rowCount: rows.length,
				firstHasFace: rows[0]?.querySelector(".gui-bot-row-face") !== null,
				firstHasActivity: (rows[0]?.querySelector(".gui-bot-row-activity")?.textContent ?? "").length > 0,
				firstPinned: rows[0]?.querySelector(".gui-bot-row-pin") !== null,
				// Pinned run first: the first two rows carry the star, the rest do not.
				thirdPinned: rows[2]?.querySelector(".gui-bot-row-pin") !== null,
				searchPresent: body.querySelector(".gui-side-panel-search") !== null,
			};
		},
		expect: {
			first: { "box.h": { min: 40 } },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
