/**
 * W447: bot-lane header/menu and room vouches.
 *
 * 1. The main bot's menu carries ONE "Replace main bot" row that opens a
 *    dialog of candidate bots (DS Bot parity) — not a flat fan of
 *    "Replace main with X" rows. Picking a candidate writes the promotion.
 * 2. A plain group room shows the same single-row centered member capsule as
 *    the DM head (member faces + room name), with the room pods deck still
 *    under the same island body; DM rooms keep their two-face capsule + close ×
 *    + bottom return capsule.
 */
import type { CSSProperties } from "react";
import { act } from "react";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import type { RpcClient } from "@musepi/client-core";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import type { SessionEntry } from "@musepi/pi-wire";
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const bots = [
	{
		id: "hagen",
		name: "Hagen·统筹",
		main: true,
		pinned: true,
		avatar: "hex",
		color: "#0ea371",
		activity: { text: "已确认调研范围", working: false, updatedAt: 1 },
	},
	{
		id: "ruanqing",
		name: "阮青·画师",
		pinned: true,
		avatar: "orbs",
		color: "#d946ef",
		title: "视觉设计",
		activity: { text: "按反馈改了配色", working: false, updatedAt: 2 },
	},
	{
		id: "fangxu",
		name: "方叙·编导",
		pinned: false,
		avatar: "punk:notes",
		color: "#4f7cff",
		activity: { text: "整理这周的发布说明", working: false, updatedAt: 3 },
	},
];

const laneRpc = {
	request: async (method: string) => {
		if (method === "bot.list") return bots;
		if (method === "group.list") return [];
		if (method === "settings.get") return {};
		return {};
	},
} as unknown as RpcClient;

function panelFixture(): React.ReactNode {
	return (
		<div
			className="gui-side-keeper"
			data-panel="bot"
			style={{ "--gui-side-w": "280px", height: 560 } as CSSProperties}
		>
			<BotLanePanel rpc={laneRpc} />
		</div>
	);
}

async function openMainMenu(root: HTMLElement): Promise<void> {
	const tile = root.querySelector<HTMLElement>('[data-bot-id="hagen"]');
	if (!tile) throw new Error("main bot tile missing");
	const box = tile.getBoundingClientRect();
	await act(async () => {
		tile.dispatchEvent(
			new MouseEvent("contextmenu", {
				bubbles: true,
				cancelable: true,
				clientX: box.left + box.width / 2,
				clientY: box.bottom - 4,
			}),
		);
	});
	await sleep(260);
}

/** Room timeline lines: room-message customs with speaker identity. */
const roomEntries = [
	{
		type: "custom_message",
		id: "rm-p1",
		parentId: null,
		timestamp: "2026-01-15T10:00:00.000Z",
		customType: "room-message",
		content: "大家看一下这周的发布说明。",
		details: { speakerKind: "person", name: "" },
		display: true,
	},
	{
		type: "custom_message",
		id: "rm-b1",
		parentId: "rm-p1",
		timestamp: "2026-01-15T10:01:00.000Z",
		customType: "room-message",
		content: "已经按模块分组，缺的两条我补上了。",
		details: { speakerKind: "bot", botId: "hagen", name: "Hagen·统筹" },
		display: true,
	},
	{
		type: "custom_message",
		id: "rm-b2",
		parentId: "rm-b1",
		timestamp: "2026-01-15T10:02:00.000Z",
		customType: "room-message",
		content: "图标那套我也对齐了。",
		details: { speakerKind: "bot", botId: "leo", name: "Leo" },
		display: true,
	},
] as unknown as SessionEntry[];

const roomBots = [
	{ id: "hagen", name: "Hagen·统筹", avatar: "hex", color: "#0ea371" },
	{ id: "leo", name: "Leo", avatar: "punk:notes", color: "#4f7cff" },
	{ id: "ruan", name: "阮青", avatar: "orbs", color: "#d946ef" },
];

function roomView(dm: boolean): React.ReactNode {
	const roomId = dm ? "dm-hagen-leo" : "room-1";
	const room = dm
		? {
				id: roomId,
				name: "我 ↔ Leo",
				dm: true,
				members: [
					{ id: "hagen", name: "Hagen·统筹" },
					{ id: "leo", name: "Leo" },
				],
			}
		: {
				id: roomId,
				name: "设计组",
				members: [
					{ id: "hagen", name: "Hagen·统筹" },
					{ id: "leo", name: "Leo" },
					{ id: "ruan", name: "阮青" },
				],
			};
	const rpc = {
		request: async (method: string) => {
			if (method.startsWith("models.list")) return [];
			if (method === "session.list")
				return [{ id: "session-1", agentRole: { id: "group", name: room.name, ownerId: roomId } }];
			if (method === "group.list" || method === "group.get") return [room];
			if (method === "bot.list") return roomBots;
			if (method === "bot.works") return [];
			if (method === "settings.get") return {};
			if (method === "git.status") return { error: "not a repository" };
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
	const store = new GuiSessionStore("session-1", { entries: roomEntries, cursor: 0 }, "C:/workspace");
	return (
		<div
			className="gui-dm-probe-chat"
			style={{ width: 900, height: 640, display: "flex", background: "var(--color-background)" } as CSSProperties}
		>
			<ChatView
				store={store}
				rpc={rpc}
				onSend={() => {}}
				onStop={() => {}}
				onDecideApproval={() => {}}
				busy={false}
				project="C:/workspace"
				onProject={() => {}}
				onSubmitNewSession={() => {}}
				rightPanelOpen={false}
				terminalOpen={false}
				focusMode={false}
				onToggleFocus={() => {}}
				sessionInfoOpen={false}
				onToggleSessionInfo={() => {}}
			/>
		</div>
	);
}

function measureRoom(body: ParentNode) {
	const capsule = body.querySelector<HTMLElement>("[data-bot-room-capsule]");
	return {
		islandBody: body.querySelector(".gui-agent-island-body") !== null,
		islandPill: body.querySelector(".gui-agent-island") !== null,
		roomCapsule: capsule !== null,
		roomCapsuleName: capsule?.querySelector(".gui-room-capsule-name")?.textContent ?? null,
		roomCapsuleFaces: capsule?.querySelectorAll(".gui-room-face").length ?? 0,
		roomRoleTag: body.querySelector(".gui-agent-role-tag") !== null,
		roomStatusLine: body.querySelector(".gui-agent-island-status") !== null,
		dmCapsule: body.querySelector("[data-bot-dm-capsule]") !== null,
		dmCapsuleFaces: body.querySelectorAll("[data-bot-dm-capsule] .gui-agent-avatar").length,
		dmCapsuleNames: [...body.querySelectorAll(".gui-bot-dm-capsule-name")].map(node => node.textContent ?? ""),
		islandClose: body.querySelector("[data-bot-dm-close-island]") !== null,
		bottomClose: body.querySelector("[data-bot-dm-close-bottom]") !== null,
		composer: body.querySelector(".gui-composer") !== null,
	};
}

const scenarios = {
	"w447-main-bot-menu": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(panelFixture(), root);
			await sleep(220);
			await openMainMenu(root);
		},
		measure(body: ParentNode) {
			const items = [...body.querySelectorAll<HTMLElement>("[data-bot-action='menu-replace-main']")];
			return {
				replaceItems: items.length,
				replaceLabels: items.map(node => (node.textContent ?? "").trim()),
				flatTargets: body.querySelectorAll("[data-bot-replace-target]").length,
				pinItemPresent: body.querySelector("[data-bot-action='menu-pin']") !== null,
				readItemPresent: body.querySelector("[data-bot-action='menu-read'], [data-bot-action='menu-unread']") !== null,
				dialogPresent: body.querySelector(".gui-dialog--replace-main") !== null,
			};
		},
		expect: {
			replaceItems: 1,
			flatTargets: 0,
			pinItemPresent: true,
			readItemPresent: true,
			dialogPresent: false,
		},
	},
	"w447-replace-main-dialog": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(panelFixture(), root);
			await sleep(220);
			await openMainMenu(root);
			const item = document.querySelector<HTMLElement>("[data-bot-action='menu-replace-main']");
			await act(async () => {
				item?.click();
			});
			await sleep(420);
		},
		measure(body: ParentNode) {
			const dialog = body.querySelector<HTMLElement>(".gui-dialog--replace-main");
			const options = [...(dialog?.querySelectorAll<HTMLElement>("[data-replace-candidate]") ?? [])];
			return {
				dialogPresent: dialog !== null,
				candidateIds: options.map(node => node.getAttribute("data-replace-candidate")),
				candidateNames: options.map(
					node => node.querySelector(".gui-replace-main-name")?.textContent ?? "",
				),
				candidateFaces: options.filter(
					node => node.querySelector(".gui-replace-main-face .gui-agent-avatar") !== null,
				).length,
				currentMainOffered: options.some(node => node.getAttribute("data-replace-candidate") === "hagen"),
				candidates: readElement(options[0] ?? null),
				cancelPresent: dialog?.querySelector(".gui-replace-main-actions .gui-btn") !== null,
			};
		},
		expect: {
			dialogPresent: true,
			candidateIds: ["ruanqing", "fangxu"],
			candidateNames: ["阮青·画师", "方叙·编导"],
			candidateFaces: 2,
			currentMainOffered: false,
			cancelPresent: true,
		},
	},
	"w447-group-room-capsule": {
		capture: ".gui-dm-probe-chat",
		async render(root: HTMLElement) {
			await mount(roomView(false), root);
			await sleep(800);
		},
		measure: measureRoom,
		expect: {
			islandBody: true,
			islandPill: false,
			roomCapsule: true,
			roomCapsuleName: "设计组",
			roomCapsuleFaces: 3,
			roomRoleTag: false,
			roomStatusLine: false,
			dmCapsule: false,
			islandClose: false,
			bottomClose: false,
			composer: true,
		},
	},
	"w447-dm-room-capsule": {
		capture: ".gui-dm-probe-chat",
		async render(root: HTMLElement) {
			await mount(roomView(true), root);
			await sleep(800);
		},
		measure: measureRoom,
		expect: {
			islandBody: true,
			islandPill: false,
			roomCapsule: false,
			dmCapsule: true,
			dmCapsuleFaces: 2,
			dmCapsuleNames: ["Hagen·统筹", "Leo"],
			islandClose: true,
			bottomClose: true,
			composer: false,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
