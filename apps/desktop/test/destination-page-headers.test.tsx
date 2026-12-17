import "./happy-dom-shim";
import { afterEach, describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BOARDS_KEY } from "../src/lib/board-model";
import { BoardPage } from "../src/plugins/board-page/BoardPage";
import { CapabilityCenterPage } from "../src/plugins/capability-center/page";
import NotificationInbox from "../src/plugins/notification-center/page";
import { ArtifactsPage } from "../src/plugins/panel-artifacts/page";
import { PrBoardPage } from "../src/plugins/pr-board/PrBoardPage";
import { ScheduledTasksPage } from "../src/plugins/scheduled-tasks/ScheduledTasksPage";

/**
 * First-class destinations own the whole surface, so their page header never
 * carries a "back to workspace" button: the rail is the way out. Nested
 * drill-downs inside a page (the board detail's back to the collection home)
 * keep their own back control.
 */
const roots: Root[] = [];
const hosts: HTMLElement[] = [];

async function settle(ms = 0): Promise<void> {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, ms));
	});
}

async function mount(node: ReactNode, ms = 0): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	hosts.push(host);
	const root = createRoot(host);
	roots.push(root);
	await act(async () => root.render(node));
	if (ms > 0) await settle(ms);
	return host;
}

function headerFacts(host: HTMLElement) {
	const header = host.querySelector<HTMLElement>(".gui-workspace-header");
	const title = header?.querySelector<HTMLElement>(".gui-workspace-header-title");
	return {
		headerPresent: header !== null,
		backCount: header?.querySelectorAll(".gui-workspace-header-back").length ?? 0,
		title: title?.textContent?.trim() ?? "",
	};
}

const taskRpc = {
	request: async (method: string) => {
		if (method === "cron.list") return { tasks: [], runs: [] };
		if (method === "cron.runs") return { runs: [] };
		return {};
	},
	addEventListener: () => () => {},
};

const artifactRpc = {
	request: async (method: string) => {
		if (method === "artifact.list") return { rootPath: "/tmp/project", truncated: false, artifacts: [] };
		return {};
	},
	addEventListener: () => () => {},
};

const capabilityPage = { tab: "skills" as const, onTabChange() {}, onBack() {} };

const topLevelPages: Array<{
	name: string;
	rootSelector: string;
	mount: () => Promise<HTMLElement>;
}> = [
	{
		name: "task center",
		rootSelector: ".gui-scheduled",
		mount: () => mount(<ScheduledTasksPage rpc={taskRpc as never} onBack={() => {}} />, 20),
	},
	{
		name: "board home",
		rootSelector: ".gui-board",
		mount: () => mount(<BoardPage onBack={() => {}} />, 20),
	},
	{
		name: "issues and pull requests",
		rootSelector: ".gui-prboard-body",
		mount: () => mount(<PrBoardPage rpc={null} onBack={() => {}} />, 20),
	},
	{
		name: "artifacts library",
		rootSelector: ".gui-art-page-body",
		mount: () => mount(<ArtifactsPage rpc={artifactRpc as never} cwd="/tmp/project" onBack={() => {}} />, 20),
	},
	{
		name: "capability center",
		rootSelector: ".gui-capability-page",
		mount: () => mount(<CapabilityCenterPage rpc={null} page={capabilityPage} />, 20),
	},
	{
		name: "notification inbox",
		rootSelector: ".gui-notification-page",
		mount: () => mount(<NotificationInbox onBack={() => {}} />, 20),
	},
];

afterEach(() => {
	while (roots.length > 0) {
		const root = roots.pop();
		if (root) act(() => root.unmount());
	}
	while (hosts.length > 0) hosts.pop()?.remove();
	document.body.innerHTML = "";
	localStorage.removeItem(BOARDS_KEY);
});

describe("top-level destination headers", () => {
	for (const page of topLevelPages) {
		test(`${page.name}: page header has a title and no back button`, async () => {
			const host = await page.mount();
			expect(host.querySelector(page.rootSelector) === null).toBe(false);
			const facts = headerFacts(host);
			expect(facts.headerPresent).toBe(true);
			expect(facts.title.length).toBeGreaterThan(0);
			// The defect: a complete destination page carried a back-to-workspace
			// control in its title row. The rail owns destination switching.
			expect(facts.backCount).toBe(0);
			expect(host.querySelectorAll(".gui-workspace-header-main > .gui-workspace-header-back").length).toBe(0);
		});
	}

	test("board detail keeps its nested back-to-collection control", async () => {
		localStorage.setItem(
			BOARDS_KEY,
			JSON.stringify([
				{
					id: "board-1",
					title: "Board",
					widgets: [{ id: "widget-1", type: "block", title: "", data: {}, pos: { x: 0, y: 0, w: 340, h: 200 } }],
				},
			]),
		);
		const host = await mount(<BoardPage onBack={() => {}} />, 120);
		const card = host.querySelector<HTMLButtonElement>(".gui-board-home-card");
		expect(card === null).toBe(false);
		await act(async () => card!.click());
		await settle(180);
		// The board canvas is a nested view inside the destination — its back
		// control returns to the collection home, not to the workspace, and stays.
		const nestedBack = host.querySelector<HTMLButtonElement>(".gui-workspace-header-back");
		expect(nestedBack === null).toBe(false);
		await act(async () => nestedBack!.click());
		await settle(180);
		expect(host.querySelector(".gui-board-home-card") === null).toBe(false);
		expect(host.querySelector(".gui-workspace-header-back") === null).toBe(true);
	});
});
