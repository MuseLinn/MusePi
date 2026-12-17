import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { t } from "@musepi/client-core";
import type { RoomSettingsValue } from "@musepi/client-core/src/lib/room-settings";
import { GroupDetailPanel } from "@musepi/client-ui-agents/src/client/GroupDetailPanel";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * The group detail pane is a read surface: facts in sections, navigation
 * out (member rows open conversations, the gear and empty rows go to
 * settings), and no editors — the todo list in particular carries no
 * input, because bots own writes through their tools.
 */

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function mount(ui: React.ReactNode): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => root.render(ui));
	return container;
}

const bots = [
	{ id: "hagen", name: "Hagen" },
	{ id: "leo", name: "Leo" },
	{ id: "dan", name: "Dan" },
];

const group: RoomSettingsValue = {
	id: "design",
	name: "设计组",
	memberIds: ["hagen", "leo", "dan"],
	adminIds: ["leo"],
	members: bots,
	bulletin: "只在工作日回复，周末不打扰。",
	goal: { objective: "Q3 发布检查清单", status: "active", byBotId: "leo" },
	todos: [
		{ id: "t1", text: "核对发布清单", done: false, createdAt: 1 },
		{ id: "t2", text: "旧闻整理", done: true, createdAt: 2 },
	],
	tasks: [
		{ id: "k1", title: "写发布说明", botId: "dan", status: "doing", progress: "草稿中", createdAt: 1, updatedAt: 2 },
	],
	busyBotId: "dan",
};

describe("GroupDetailPanel (group room)", () => {
	it("shows notice, members with admin badge, goal, read-only todos and tasks", async () => {
		const opened: string[] = [];
		let settingsOpened = 0;
		const container = await mount(
			<GroupDetailPanel
				room={group}
				bots={bots}
				onClose={() => {}}
				onOpenSettings={() => settingsOpened++}
				onOpenBot={id => opened.push(id)}
			/>,
		);
		// ContextPanel already owns the right-pane card (`gui-pane-right--inner`).
		// Repeating it on this view nested a second rounded 288px card, shadow
		// and card padding inside the Agent pane; the detail must be a plain fill.
		const detail = container.querySelector<HTMLElement>(".gui-group-detail");
		expect(detail !== null).toBe(true);
		expect(detail!.className).not.toContain("gui-pane-right");
		expect(container.querySelectorAll(".gui-pane-right--inner").length).toBe(0);
		const text = container.textContent ?? "";
		expect(text).toContain("只在工作日回复，周末不打扰。");
		expect(text).toContain("Q3 发布检查清单");
		expect(text).toContain("核对发布清单");
		expect(text).toContain("写发布说明");
		// No todo editor: the list is read-only here.
		expect(container.querySelector("input") === null).toBe(true);
		expect(container.querySelector("textarea") === null).toBe(true);
		// Admin badge on Leo's row, member role on Hagen's.
		const rows = [...container.querySelectorAll<HTMLElement>("[data-group-detail-member]")];
		expect(rows).toHaveLength(3);
		expect(rows.find(r => r.dataset.groupDetailMember === "leo")?.textContent).toContain("Admin");
		expect(rows.find(r => r.dataset.groupDetailMember === "hagen")?.textContent).toContain("Member");
		// Busy member reads as working.
		expect(rows.find(r => r.dataset.groupDetailMember === "dan")?.textContent).toContain("Working");
		// Member row opens that bot's conversation.
		await act(async () =>
			rows
				.find(r => r.dataset.groupDetailMember === "leo")
				?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
		);
		expect(opened).toEqual(["leo"]);
		// Gear goes to settings.
		await act(async () =>
			container
				.querySelector<HTMLElement>("[data-group-detail-settings]")
				?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
		);
		expect(settingsOpened).toBe(1);
	});

	it("routes empty notice and goal rows to settings", async () => {
		let settingsOpened = 0;
		const container = await mount(
			<GroupDetailPanel
				room={{ ...group, bulletin: "", goal: undefined }}
				bots={bots}
				onClose={() => {}}
				onOpenSettings={() => settingsOpened++}
			/>,
		);
		const noticeEntry = container.querySelector<HTMLElement>("[data-group-detail-notice-entry]");
		const goalEntry = container.querySelector<HTMLElement>("[data-group-detail-goal-entry]");
		expect(noticeEntry?.textContent).toContain("Add a notice in group settings");
		expect(goalEntry?.textContent).toContain("Set a group goal");
		await act(async () => noticeEntry?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
		expect(settingsOpened).toBe(1);
	});
});

describe("GroupDetailPanel (DM room title flip)", () => {
	const dmRoom: RoomSettingsValue = {
		...group,
		id: "dm-hagen-leo",
		name: "我 ↔ Leo",
		dm: true,
		memberIds: ["hagen", "leo"],
	};

	function titleOf(container: HTMLElement): string {
		return container.querySelector(".gui-room-settings-name")?.textContent ?? "";
	}

	it("reads from the viewer's side, and joins member names with no viewer", async () => {
		const asHagen = await mount(
			<GroupDetailPanel
				room={dmRoom}
				bots={bots}
				viewerBotId="hagen"
				onClose={() => {}}
				onOpenSettings={() => {}}
			/>,
		);
		expect(titleOf(asHagen)).toBe(`${t("agents.directMessageSelf")} ↔ Leo`);
		const asLeo = await mount(
			<GroupDetailPanel room={dmRoom} bots={bots} viewerBotId="leo" onClose={() => {}} onOpenSettings={() => {}} />,
		);
		expect(titleOf(asLeo)).toBe(`${t("agents.directMessageSelf")} ↔ Hagen`);
		const cold = await mount(
			<GroupDetailPanel room={dmRoom} bots={bots} onClose={() => {}} onOpenSettings={() => {}} />,
		);
		expect(titleOf(cold)).toBe("Hagen、Leo");
	});

	it("leaves an ordinary group's name alone even with a viewer", async () => {
		const container = await mount(
			<GroupDetailPanel room={group} bots={bots} viewerBotId="hagen" onClose={() => {}} onOpenSettings={() => {}} />,
		);
		expect(titleOf(container)).toBe("设计组");
	});
});

describe("GroupDetailPanel (DM room)", () => {
	it("trims goal/todos/tasks sections a private chat does not have", async () => {
		const dm: RoomSettingsValue = {
			...group,
			id: "dm-hagen-leo",
			name: "",
			bulletin: "随叫随到",
			dm: true,
			memberIds: ["hagen", "leo"],
		};
		const container = await mount(
			<GroupDetailPanel room={dm} bots={bots} onClose={() => {}} onOpenSettings={() => {}} onOpenBot={() => {}} />,
		);
		const text = container.textContent ?? "";
		expect(text).toContain("随叫随到");
		expect(container.querySelector("[data-group-detail-goal-entry]") === null).toBe(true);
		expect(text).not.toContain("Q3 发布检查清单");
		expect(text).not.toContain("核对发布清单");
		expect(text).not.toContain("写发布说明");
		expect(container.querySelectorAll("[data-group-detail-member]").length).toBe(2);
	});
});
