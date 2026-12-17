/**
 * W468: first-class destination pages own the whole surface and must not show
 * a "back to workspace" button in their page header. Their own nested views
 * (the board canvas inside the board destination) keep the back control.
 */
import type { ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readBox, sleep } from "../gui-probe-helpers";
import { BOARDS_KEY } from "../../src/lib/board-model";
import { CapabilityCenterPage } from "../../src/plugins/capability-center/page";
import { BoardPage } from "../../src/plugins/board-page/BoardPage";
import NotificationInbox from "../../src/plugins/notification-center/page";
import { ArtifactsPage } from "../../src/plugins/panel-artifacts/page";
import { PrBoardPage } from "../../src/plugins/pr-board/PrBoardPage";
import { ScheduledTasksPage } from "../../src/plugins/scheduled-tasks/ScheduledTasksPage";

const rpc = (handlers: Record<string, unknown>) =>
	({
		request: async (method: string) => handlers[method] ?? {},
		addEventListener: () => () => {},
	}) as never;

const page = (node: ReactNode) => (
	<div className="gui-main" style={{ width: 1180, height: 760 }}>
		<div className="gui-page-card flex min-h-0 flex-1 flex-col" style={{ width: 1180, height: 760 }}>
			{node}
		</div>
	</div>
);

const BOARD_FIXTURE = [
	{
		id: "board-1",
		title: "Board",
		widgets: [{ id: "widget-1", type: "block", title: "", data: {}, pos: { x: 0, y: 0, w: 340, h: 200 } }],
	},
];

function facts(body: ParentNode) {
	const header = body.querySelector<HTMLElement>(".gui-workspace-header");
	const title = readBox(body.querySelector(".gui-workspace-header-title"));
	const back = readBox(body.querySelector(".gui-workspace-header-back"));
	return {
		headerPresent: header !== null,
		titleText: header?.querySelector(".gui-workspace-header-title")?.textContent?.trim() ?? "",
		backCount: body.querySelectorAll(".gui-workspace-header-back").length,
		backBox: back,
		titleLeft: title?.left ?? null,
		titleTop: title?.top ?? null,
	};
}

const topLevelExpect = {
	headerPresent: true,
	backCount: 0,
	titleLeft: 83,
	titleTop: 46,
};

const scenarios = {
	"w468-task-center": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			await mount(
				page(<ScheduledTasksPage rpc={rpc({ "cron.list": { tasks: [], runs: [] } })} onBack={() => {}} />),
				root,
			);
			await sleep(120);
		},
		measure(body: ParentNode) {
			return facts(body);
		},
		expect: topLevelExpect,
	},
	"w468-board-home": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			localStorage.setItem(BOARDS_KEY, JSON.stringify(BOARD_FIXTURE));
			await mount(page(<BoardPage onBack={() => {}} />), root);
			await sleep(120);
		},
		measure(body: ParentNode) {
			return { ...facts(body), boardHomePresent: body.querySelector(".gui-board-home") !== null };
		},
		expect: { ...topLevelExpect, boardHomePresent: true },
	},
	"w468-pr-board": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			await mount(page(<PrBoardPage rpc={null} onBack={() => {}} />), root);
			await sleep(120);
		},
		measure(body: ParentNode) {
			return { ...facts(body), bodyPresent: body.querySelector(".gui-prboard-body") !== null };
		},
		expect: { ...topLevelExpect, bodyPresent: true },
	},
	"w468-artifacts": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			const artifactsRpc = rpc({
				"artifact.list": { rootPath: "/tmp/project", truncated: false, artifacts: [] },
			});
			await mount(page(<ArtifactsPage rpc={artifactsRpc} cwd="/tmp/project" onBack={() => {}} />), root);
			await sleep(120);
		},
		measure(body: ParentNode) {
			return { ...facts(body), bodyPresent: body.querySelector(".gui-art-page-body") !== null };
		},
		expect: { ...topLevelExpect, bodyPresent: true },
	},
	"w468-capability": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			await mount(
				page(
					<CapabilityCenterPage
						rpc={null}
						page={{ tab: "skills", onTabChange() {}, onBack() {} }}
					/>,
				),
				root,
			);
			await sleep(120);
		},
		measure(body: ParentNode) {
			return { ...facts(body), bodyPresent: body.querySelector(".gui-capability-scroll") !== null };
		},
		expect: { ...topLevelExpect, bodyPresent: true },
	},
	"w468-inbox": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			await mount(page(<NotificationInbox onBack={() => {}} />), root);
			await sleep(120);
		},
		measure(body: ParentNode) {
			return { ...facts(body), bodyPresent: body.querySelector(".gui-notification-page") !== null };
		},
		expect: { ...topLevelExpect, bodyPresent: true },
	},
	"w468-board-detail-keeps-nested-back": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			localStorage.setItem(BOARDS_KEY, JSON.stringify(BOARD_FIXTURE));
			await mount(page(<BoardPage onBack={() => {}} />), root);
			await sleep(120);
			root.querySelector<HTMLElement>(".gui-board-home-card")?.click();
			await sleep(260);
		},
		measure(body: ParentNode) {
			return {
				...facts(body),
				boardCanvasPresent: body.querySelector(".gui-board-grid") !== null || body.querySelector(".gui-board") !== null,
			};
		},
		expect: {
			headerPresent: true,
			backCount: 1,
			titleLeft: 121,
			titleTop: 45,
			boardCanvasPresent: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
