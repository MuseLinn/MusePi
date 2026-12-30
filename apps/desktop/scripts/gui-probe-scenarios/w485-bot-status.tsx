/**
 * Bot-lane row status (#W485): the real BotLanePanel inside the real
 * side-panel receipt, with rows in every status bucket —
 * working, waiting-for-handback (single and multiple bots, with elapsed),
 * and idle (last reply / purpose) — so the list copy and markers can be
 * compared against DS Bot's sidebar status lines. The helper lives inside the
 * plugin directory (`plugins/bot-lane/status.ts`) because compiled plugins may
 * only import their own files and host-shared packages.
 *
 * Run at desktop and narrow widths, light and dark:
 *   bun apps/desktop/scripts/gui-probe.ts apps/desktop/scripts/gui-probe-scenarios/w485-bot-status.tsx --theme light,dark
 */
import type { CSSProperties } from "react";
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

const MINUTE = 60_000;

function bots() {
	const now = Date.now();
	return [
		{
			id: "waiting",
			name: "鲸娘·主理人",
			title: "主理人",
			activity: {
				text: "已经把发布检查交给方叙了",
				working: false,
				phase: "idle",
				tool: null,
				updatedAt: now - 5 * MINUTE,
				waitingFor: [{ botId: "fangxu", name: "方叙·编导", since: now - 4 * MINUTE - 20_000 }],
			},
		},
		{
			id: "waiting-multi",
			name: "小研·助理",
			title: "助理",
			activity: {
				text: "两份材料都在等回音",
				working: false,
				phase: "idle",
				tool: null,
				updatedAt: now - 70 * MINUTE,
				waitingFor: [
					{ botId: "fangxu", name: "方叙·编导", since: now - 65 * MINUTE },
					{ botId: "leo", name: "Leo·研发", since: now - 12 * MINUTE },
					{ botId: "fangxu-2", name: "方叙·编导", since: now - 70 * MINUTE },
				],
			},
		},
		{
			id: "busy",
			name: "Leo·研发",
			title: "全栈研发",
			activity: {
				text: "上一轮的回复",
				working: true,
				phase: "tool",
				tool: "bash",
				updatedAt: now - 20_000,
				waitingFor: [{ botId: "fangxu", name: "方叙·编导", since: now - 2 * MINUTE }],
			},
		},
		{
			id: "idle-reply",
			name: "蛋总·HR",
			title: "招聘",
			activity: {
				text: "招聘流程已经更新到第三版",
				working: false,
				phase: "idle",
				tool: null,
				updatedAt: now - 9 * MINUTE,
				waitingFor: [],
			},
		},
		{
			id: "idle-purpose",
			name: "安安·行政",
			title: "行政",
			activity: null,
			purpose: "安排日程与差旅",
		},
	];
}

const rpc = {
	request: async (method: string) => {
		if (method === "bot.list") return bots();
		if (method === "group.list" || method === "bot.sections" || method === "session.list") return [];
		return { ok: true };
	},
};

const shell = (
	<div className="gui-workspace-keeper" style={{ width: "100%", height: "100%", minHeight: 0 }}>
		<div className="gui-main relative flex min-h-0 flex-1" style={{ height: "100%" }}>
			<div
				className="gui-side-keeper"
				data-panel="bot"
				style={
					{
						"--gui-side-w": typeof window !== "undefined" && window.innerWidth < 1000 ? "180px" : "256px",
						height: "100%",
					} as CSSProperties
				}
			>
				<div data-contributed-panel="bot" data-promoted="true">
					<BotLanePanel rpc={rpc as never} />
				</div>
			</div>
			<div className="gui-chat-col flex min-w-0 flex-1 flex-col">
				<div className="gui-header flex h-12 flex-shrink-0 items-center px-4" />
				<div className="gui-chat-column flex-1" />
			</div>
		</div>
	</div>
);

function measure(body: ParentNode) {
	const rows = [...body.querySelectorAll<HTMLElement>(".gui-bot-row[data-bot-id]")].map(row => ({
		id: row.dataset.botId ?? "",
		status: row.dataset.botStatus ?? null,
		activity: row.querySelector<HTMLElement>(".gui-bot-row-activity")?.textContent?.trim() ?? "",
		activityClass: row.querySelector<HTMLElement>(".gui-bot-row-activity")?.className ?? "",
		name: row.querySelector(".gui-bot-row-name-text")?.textContent ?? "",
		height: Math.round(row.getBoundingClientRect().height),
		activityW: Math.round(
			row.querySelector<HTMLElement>(".gui-bot-row-activity")?.getBoundingClientRect().width ?? 0,
		),
		waitLabelW: Math.round(
			row.querySelector<HTMLElement>(".gui-bot-row-wait-label")?.getBoundingClientRect().width ?? 0,
		),
		waitTimeW: Math.round(
			row.querySelector<HTMLElement>(".gui-bot-row-wait-time")?.getBoundingClientRect().width ?? 0,
		),
		textW: Math.round(row.querySelector<HTMLElement>(".gui-bot-row-text")?.getBoundingClientRect().width ?? 0),
	}));
	return {
		elements: {
			first: readElement(body.querySelector(".gui-bot-row[data-bot-id='waiting']")),
			busy: readElement(body.querySelector(".gui-bot-row[data-bot-id='busy']")),
		},
		rows,
		statusCounts: {
			waiting: rows.filter(row => row.status === "waiting").length,
			working: rows.filter(row => row.status === "working").length,
			idle: rows.filter(row => row.status === "idle").length,
		},
		listText: [...body.querySelectorAll(".gui-bot-row-activity")].map(node => node.textContent?.trim() ?? ""),
		panelWidth: Math.round(body.querySelector<HTMLElement>(".gui-side-keeper")?.getBoundingClientRect().width ?? 0),
	};
}

export default {
	"w485-bot-status": {
		capture: ".gui-side-keeper",
		async render(root) {
			localStorage.clear();
			await mount(shell, root);
			await new Promise(resolve => setTimeout(resolve, 160));
		},
		async measure(body) {
			return measure(body);
		},
	},
} satisfies Record<string, GuiScenario>;
