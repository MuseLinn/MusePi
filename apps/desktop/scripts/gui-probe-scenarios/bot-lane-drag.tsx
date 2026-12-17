/**
 * Bot lane drag & list polish (#W478): the real BotLanePanel (and the right
 * BotManagePane hero) inside the real side-panel receipt, rendered with the
 * production stylesheets.
 *
 * The scenarios cover the states the acceptance list names:
 *  - plain pinned tiles + list rows (face size, model/role marks, long names);
 *  - custom sections (expanded, empty, collapsed) + unsectioned rows + rooms;
 *  - the main bot unpinned in the list (crown + model badge at list scale);
 *  - all-pinned (empty list) at rest — no hide bar at rest (W492);
 *  - drag in flight: list zone armed/over, the hide zone appears armed/over
 *    only while a hideable bot/room is dragged, section header armed/over,
 *    and the empty list filling the remaining height;
 *  - the right-hand manage pane hero (no crowns/model marks on the face).
 *
 * Every measurement is read from the composed DOM; the screen shots are
 * evidence beside them. Run at the desktop and narrow widths with --width.
 */
import type { CSSProperties } from "react";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const SEEN_PREFIX = "musepi-bot-seen:";
const COLLAPSED_KEY = "musepi-gui-bot-sections-collapsed";

type ProbeBot = Record<string, unknown> & { id: string; name: string };
type ProbeGroup = Record<string, unknown> & { id: string; name: string };
type ProbeSection = { id: string; name: string; botIds: string[] };

const mainTile: ProbeBot = {
	id: "jingniang",
	name: "鲸娘·主理人",
	title: "主理人",
	main: true,
	pinned: true,
	model: "anthropic/claude-sonnet-4-5",
	avatar: "aora:jingniang",
	activity: { text: "已确认这一轮改动范围，正在收尾验证", working: false, updatedAt: 5 },
};

const pinnedDesigner: ProbeBot = {
	id: "ruanqing",
	name: "阮青·画师",
	title: "视觉设计",
	pinned: true,
	model: "openai/gpt-5",
	avatar: "aora:ruanqing",
	activity: { text: "配色改完了，等你确认新版卡片", working: false, updatedAt: 6 },
};

const pinnedOps: ProbeBot = {
	id: "momo",
	name: "默默·运营",
	title: "社区运营",
	pinned: true,
	model: "deepseek/deepseek-chat",
	pinnedOrder: 2,
	activity: { text: "本周反馈已经归类完成", working: false, updatedAt: 7 },
};

const rowUnread: ProbeBot = {
	id: "fangxu",
	name: "方叙·编导",
	title: "视频编导",
	model: "openai/gpt-5",
	avatar: "aora:fangxu",
	activity: { text: "脚本第三版已经发给主理人，等反馈后开始分镜", working: false, updatedAt: 4 },
};

const rowWorking: ProbeBot = {
	id: "leo",
	name: "Leo·研发",
	title: "全栈研发",
	model: "anthropic/claude-sonnet-4-5",
	avatar: "aora:leo",
	activity: { text: "正在跑桌面端全量测试…", working: true, phase: "tool", tool: "bash", updatedAt: 3 },
};

const rowLong: ProbeBot = {
	id: "alexandria",
	name: "Alexandria-Cassandra·跨端集成工程师",
	title: "架构师",
	model: "anthropic/claude-sonnet-4-5",
	avatar: "aora:alexandria",
	purpose: "负责桌面与移动端的基础设施与发布流程",
	activity: null,
};

const rowHr: ProbeBot = {
	id: "dan",
	name: "蛋总·HR",
	title: "招聘",
	model: "deepseek/deepseek-chat",
	purpose: "招聘流程与入职材料",
	activity: null,
};

const rowArchived: ProbeBot = {
	id: "old",
	name: "旧项目助手",
	title: "已归档",
	model: "openai/gpt-5",
	purpose: "旧版本迁移记录",
	activity: null,
};

const roomDesign: ProbeGroup = {
	id: "design-room",
	name: "产品设计讨论",
	memberIds: ["ruanqing", "fangxu"],
	members: [
		{ id: "ruanqing", name: "阮青·画师", avatar: "aora:ruanqing" },
		{ id: "fangxu", name: "方叙·编导", avatar: "aora:fangxu" },
	],
	responder: { kind: "member", botId: "ruanqing" },
	sessionId: null,
	activity: { text: "方叙：脚本第三版已发，等主理人反馈", working: false, updatedAt: 8 },
};

const roomUnread: ProbeGroup = {
	id: "ops-room",
	name: "运营同步",
	memberIds: ["momo", "dan"],
	members: [
		{ id: "momo", name: "默默·运营" },
		{ id: "dan", name: "蛋总·HR" },
	],
	responder: { kind: "everyone" },
	sessionId: null,
	activity: null,
};

const dmRoom: ProbeGroup = {
	id: "dm-room",
	name: "鲸娘 ↔ 阮青",
	memberIds: ["jingniang", "ruanqing"],
	members: [
		{ id: "jingniang", name: "鲸娘·主理人" },
		{ id: "ruanqing", name: "阮青·画师" },
	],
	responder: { kind: "member", botId: "ruanqing" },
	dm: true,
	sessionId: null,
	activity: null,
};

const sections: ProbeSection[] = [
	{ id: "ship", name: "发布准备", botIds: ["leo", "alexandria"] },
	{ id: "growth", name: "市场增长", botIds: [] },
	{ id: "archive", name: "已归档", botIds: ["old"] },
];

/** Write the reader's seen marks and folded sections the lane reads on mount. */
function seedReader(options: { read: string[]; collapsed?: string[] }): void {
	localStorage.clear();
	for (const id of options.read) localStorage.setItem(`${SEEN_PREFIX}${id}`, "9999999999");
	localStorage.setItem(COLLAPSED_KEY, JSON.stringify(options.collapsed ?? []));
}

function laneRpc(bots: ProbeBot[], groups: ProbeGroup[], secs: ProbeSection[]) {
	const calls: string[] = [];
	return {
		calls,
		request: async (method: string) => {
			calls.push(method);
			if (method === "bot.list") return bots;
			if (method === "group.list") return groups;
			if (method === "bot.sections") return secs;
			if (method === "session.list") return [];
			return { ok: true };
		},
	} as never;
}

/** The receipt shape the desktop shell paints around a promoted plugin pane.
 *  The side width follows the window: the default 256px on a desktop window,
 *  the 180px minimum on the narrow run so the 860px pass stress-tests the
 *  smallest panel the app allows instead of painting the same crop twice. */
const shell = (rpc: unknown) => {
	const sideWidth = typeof window !== "undefined" && window.innerWidth < 1000 ? 180 : 256;
	return (
	<div className="gui-workspace-keeper" style={{ width: "100%", height: "100%", minHeight: 0 }}>
		<div className="gui-main relative flex min-h-0 flex-1" style={{ height: "100%" }}>
			<div
				className="gui-side-keeper"
				data-panel="bot"
				style={{ "--gui-side-w": `${sideWidth}px`, height: "100%" } as CSSProperties}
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
};

/** Plain list: main + pinned tiles above, rows below (no custom sections). */
const plainBots = [mainTile, pinnedDesigner, rowUnread, rowWorking, rowLong, rowHr];

/** Sections: expanded group, empty group, collapsed group, unsectioned rows, rooms. */
const sectionBots = [mainTile, pinnedDesigner, rowUnread, rowWorking, rowLong, rowHr, rowArchived];

/** Main bot UNPINNED: sits in the list with its crown + model badge. */
const mainRowBots = [
	{ ...mainTile, pinned: false },
	pinnedDesigner,
	pinnedOps,
	rowUnread,
	rowLong,
];

/** Every bot pinned: the list section has no rows. */
const allPinnedBots = [mainTile, pinnedDesigner, pinnedOps];

const plainRpc = () => laneRpc(plainBots, [], []);
const sectionRpc = () => laneRpc(sectionBots, [roomDesign, roomUnread, dmRoom], sections);
const mainRowRpc = () => laneRpc(mainRowBots, [], []);
const allPinnedRpc = () => laneRpc(allPinnedBots, [], []);

async function mountLane(root: HTMLElement, rpc: unknown, options: { read: string[]; collapsed?: string[] }) {
	seedReader(options);
	await mount(shell(rpc), root);
	await sleep(120);
}

/** Read geometry + computed styles for a node list against one face. */
async function dragSource(
	source: Element | null,
	targets: Array<{ el: Element | null; type: "dragenter" | "dragover" }>,
) {
	if (!source) return { started: false, targets: [] as string[] };
	const transfer = new DataTransfer();
	source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: transfer }));
	// Let the dragstart state commit: handlers only attach once the render sees
	// the dragged bot (the browser always leaves a frame between the events).
	await sleep(70);
	const fired: string[] = [];
	for (const target of targets) {
		if (!target.el) continue;
		target.el.dispatchEvent(new DragEvent(target.type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
		fired.push(target.type);
	}
	return { started: true, targets: fired };
}

const px = (value: string | null | undefined): number => Math.round(Number.parseFloat(value ?? "0") * 10) / 10;
const boxOf = (node: Element | null) => {
	if (!node) return null;
	const rect = node.getBoundingClientRect();
	return { w: Math.round(rect.width), h: Math.round(rect.height) };
};

function badgesOf(face: Element | null) {
	const crown = face?.querySelector<HTMLElement>(".gui-agent-avatar-badge:not(.gui-agent-avatar-model-badge)") ?? null;
	const model = face?.querySelector<HTMLElement>(".gui-agent-avatar-model-badge") ?? null;
	return {
		count: (face?.querySelectorAll(".gui-agent-avatar-badge").length ?? 0),
		crown: crown
			? {
					w: px(getComputedStyle(crown).width),
					h: px(getComputedStyle(crown).height),
					rect: boxOf(crown),
					transform: getComputedStyle(crown).transform,
				}
			: null,
		model: model
			? {
					w: px(getComputedStyle(model).width),
					h: px(getComputedStyle(model).height),
					rect: boxOf(model),
					transform: getComputedStyle(model).transform,
				}
			: null,
	};
}

/** Everything the reviewer needs to read off the rendered lane. */
function laneMeasurement(body: ParentNode) {
	const panel = body.querySelector<HTMLElement>(".gui-side-keeper > [data-contributed-panel] > aside");
	const scroller = body.querySelector<HTMLElement>(".gui-side-panel-scroll");
	const tilesZone = body.querySelector<HTMLElement>("[data-bot-zone='tiles']");
	const listZone = body.querySelector<HTMLElement>("[data-bot-zone='list']");
	const hiddenZone = body.querySelector<HTMLElement>("[data-bot-zone='hidden']");
	const rows = Array.from(body.querySelectorAll<HTMLElement>(".gui-bot-row[data-bot-id]"));
	const groupRows = Array.from(body.querySelectorAll<HTMLElement>(".gui-bot-row[data-group-id]"));
	const tiles = Array.from(body.querySelectorAll<HTMLElement>("[data-bot-tile]"));
	const firstRow = rows[0] ?? null;
	const firstRowFace = firstRow?.querySelector<HTMLElement>("[data-bot-face]") ?? null;
	const firstRowAvatar = firstRowFace?.querySelector<HTMLElement>(".gui-agent-avatar") ?? null;
	const mainRow = rows.find(row => row.dataset.botId === "jingniang") ?? null;
	const mainRowFace = mainRow?.querySelector<HTMLElement>("[data-bot-face]") ?? null;
	const mainTileEl = tiles.find(tile => tile.dataset.botTile === "main") ?? null;
	const mainTileFace = mainTileEl?.querySelector<HTMLElement>("[data-bot-face]") ?? null;
	const pinnedTileEl = tiles.find(tile => tile.dataset.botTile === "pinned") ?? null;
	const pinnedTileFace = pinnedTileEl?.querySelector<HTMLElement>("[data-bot-face]") ?? null;
	const groupRow = groupRows[0] ?? null;
	const groupRowFace = groupRow?.querySelector<HTMLElement>("[data-group-face]") ?? null;
	const names = rows.map(row => row.querySelector(".gui-bot-row-name-text")?.textContent ?? "");
	const sectionHeaders = Array.from(body.querySelectorAll<HTMLElement>(".gui-bot-section-title"));
	const hiddenStyle = hiddenZone ? getComputedStyle(hiddenZone) : null;
	const listStyle = listZone ? getComputedStyle(listZone) : null;
	const rowCrown = body.querySelector<HTMLElement>(
		".gui-bot-row[data-bot-id] .gui-agent-avatar-badge:not(.gui-agent-avatar-model-badge)",
	);
	const rowModel = body.querySelector<HTMLElement>(".gui-bot-row[data-bot-id] .gui-agent-avatar-model-badge");
	const rowUnreadDot = body.querySelector<HTMLElement>(".gui-bot-row .gui-bot-row-unread");
	const tileCrown = mainTileFace?.querySelector<HTMLElement>(
		".gui-agent-avatar-badge:not(.gui-agent-avatar-model-badge)",
	);
	const tileModel = mainTileFace?.querySelector<HTMLElement>(".gui-agent-avatar-model-badge");
	const scrollTop = scroller?.scrollTop ?? 0;
	const panelRect = panel?.getBoundingClientRect() ?? null;
	const offenders = panel && panelRect
		? [...panel.querySelectorAll<HTMLElement>("*")]
				.filter(node => {
					const rect = node.getBoundingClientRect();
					if (rect.width === 0 || rect.height === 0) return false;
					return rect.right > panelRect.right + 0.5 || rect.left < panelRect.left - 0.5;
				})
				.slice(0, 6)
				.map(node => ({
					cls: node.className.toString().slice(0, 80),
					left: Math.round(node.getBoundingClientRect().left - panelRect.left),
					right: Math.round(node.getBoundingClientRect().right - panelRect.left),
					w: Math.round(node.getBoundingClientRect().width),
				}))
		: [];
	const nameMetrics = (row: HTMLElement | null) => {
		const name = row?.querySelector<HTMLElement>(".gui-bot-row-name") ?? null;
		const nameText = name?.querySelector<HTMLElement>(".gui-bot-row-name-text") ?? null;
		const title = name?.querySelector<HTMLElement>(".gui-bot-row-title") ?? null;
		const pill =
			name?.querySelector<HTMLElement>(".gui-bot-row-main, .gui-bot-row-private") ?? null;
		return {
			text: nameText?.textContent ?? null,
			nameW: boxOf(name)?.w ?? 0,
			nameTextW: boxOf(nameText)?.w ?? 0,
			titleW: boxOf(title)?.w ?? 0,
			titleDisplay: title ? getComputedStyle(title).display : null,
			pillW: boxOf(pill)?.w ?? 0,
			rowTextW: boxOf(row?.querySelector(".gui-bot-row-text") ?? null)?.w ?? 0,
		};
	};
	const botNameLeft =
		firstRow && panelRect
			? Math.round(firstRow.querySelector(".gui-bot-row-name")!.getBoundingClientRect().left - panelRect.left)
			: -1;
	const groupNameLeft =
		groupRow && panelRect
			? Math.round(groupRow.querySelector(".gui-bot-row-name")!.getBoundingClientRect().left - panelRect.left)
			: -1;
	const mainTitleEl = mainRow?.querySelector<HTMLElement>(".gui-bot-row-title") ?? null;
	return {
		rowH: boxOf(firstRow)?.h ?? 0,
		rowFaceW: boxOf(firstRowFace)?.w ?? 0,
		rowAvatarW: boxOf(firstRowAvatar)?.w ?? 0,
		rowModelBadgeW: boxOf(rowModel)?.w ?? 0,
		rowCrownBadgeW: boxOf(rowCrown)?.w ?? 0,
		hiddenZoneExists: hiddenZone !== null,
		hiddenZoneH: boxOf(hiddenZone)?.h ?? 0,
		hiddenVisible: Boolean(hiddenZone && hiddenZone.getBoundingClientRect().height > 0),
		hiddenInScroll: hiddenZone ? Boolean(scroller?.contains(hiddenZone)) : false,
		hiddenArmed: hiddenZone?.classList.contains("gui-bot-drop-hidden--armed") ?? false,
		hiddenOver: hiddenZone?.classList.contains("gui-bot-drop-hidden--over") ?? false,
		listArmed: listZone?.classList.contains("gui-bot-list--armed") ?? false,
		listOver: listZone?.classList.contains("gui-bot-list--over") ?? false,
		listZoneH: boxOf(listZone)?.h ?? 0,
		groupRowH: boxOf(groupRow)?.h ?? 0,
		botNameLeft,
		groupNameLeft,
		nameLeftDelta: botNameLeft >= 0 && groupNameLeft >= 0 ? Math.abs(botNameLeft - groupNameLeft) : -1,
		mainTitleDisplay: mainTitleEl ? getComputedStyle(mainTitleEl).display : null,
		mainNameTextW: boxOf(mainRow?.querySelector(".gui-bot-row-name-text") ?? null)?.w ?? 0,
		sectionArmedCount: sectionHeaders.filter(header =>
			header.classList.contains("gui-bot-section-title--armed"),
		).length,
		sectionOverCount: sectionHeaders.filter(header =>
			header.classList.contains("gui-bot-section-title--over"),
		).length,
		unpinHint: listZone?.querySelector("[data-bot-unpin-hint]") !== null,
		panel: readElement(panel),
		panelBox: {
			clientWidth: panel?.clientWidth ?? 0,
			scrollWidth: panel?.scrollWidth ?? 0,
			clientHeight: panel?.clientHeight ?? 0,
			scrollHeight: panel?.scrollHeight ?? 0,
			offenders,
		},
		elements: {
			firstRow: readElement(firstRow),
			mainRow: readElement(mainRow),
			mainTile: readElement(mainTileEl),
			pinnedTile: readElement(pinnedTileEl),
			groupRow: readElement(groupRow),
			listZone: readElement(listZone),
			hiddenZone: readElement(hiddenZone),
			sectionHeader: readElement(sectionHeaders[0] ?? null),
		},
		counts: {
			tiles: tiles.length,
			rows: rows.length,
			groups: groupRows.length,
			sections: sectionHeaders.length,
		},
		alignment: {
			botNameLeft: firstRow && panelRect ? Math.round(firstRow.querySelector(".gui-bot-row-name")!.getBoundingClientRect().left - panelRect.left) : null,
			groupNameLeft: groupRow && panelRect ? Math.round(groupRow.querySelector(".gui-bot-row-name")!.getBoundingClientRect().left - panelRect.left) : null,
			botFaceLeft: firstRowFace && panelRect ? Math.round(firstRowFace.getBoundingClientRect().left - panelRect.left) : null,
			groupFacesLeft: groupRowFace && panelRect ? Math.round(groupRowFace.getBoundingClientRect().left - panelRect.left) : null,
			botFaceW: boxOf(firstRowFace)?.w ?? null,
			groupFacesW: boxOf(groupRowFace)?.w ?? null,
		},
		row: {
			height: boxOf(firstRow)?.h ?? 0,
			minHeight: firstRow ? getComputedStyle(firstRow).minHeight : null,
			padding: firstRow ? getComputedStyle(firstRow).padding : null,
			gap: firstRow ? getComputedStyle(firstRow).gap : null,
			faceBox: boxOf(firstRowFace),
			avatarBox: boxOf(firstRowAvatar),
			avatarRadius: firstRowAvatar ? getComputedStyle(firstRowAvatar).borderRadius : null,
		},
		rowMain: {
			present: mainRow !== null,
			height: boxOf(mainRow)?.h ?? 0,
			faceBox: boxOf(mainRowFace),
			badges: badgesOf(mainRowFace),
			name: nameMetrics(mainRow),
		},
		firstName: nameMetrics(firstRow),
		rowBadges: {
			crown: rowCrown
				? { w: px(getComputedStyle(rowCrown).width), rect: boxOf(rowCrown), transform: getComputedStyle(rowCrown).transform }
				: null,
			model: rowModel
				? { w: px(getComputedStyle(rowModel).width), rect: boxOf(rowModel), transform: getComputedStyle(rowModel).transform }
				: null,
			unread: rowUnreadDot
				? { w: px(getComputedStyle(rowUnreadDot).width), rect: boxOf(rowUnreadDot) }
				: null,
		},
		tile: {
			height: boxOf(mainTileEl)?.h ?? 0,
			faceBox: boxOf(mainTileFace),
			avatarBox: boxOf(mainTileFace?.querySelector<HTMLElement>(".gui-agent-avatar") ?? null),
			mainBadges: badgesOf(mainTileFace),
			pinnedBadges: badgesOf(pinnedTileFace),
			tileModel: tileModel ? { w: px(getComputedStyle(tileModel).width), rect: boxOf(tileModel) } : null,
			tileCrown: tileCrown ? { w: px(getComputedStyle(tileCrown).width), rect: boxOf(tileCrown) } : null,
		},
		groupRow: {
			height: boxOf(groupRow)?.h ?? 0,
			facesBox: boxOf(groupRowFace),
			faceSize: boxOf(groupRowFace?.querySelector(".gui-agent-avatar") ?? null),
			nameFont: groupRow ? getComputedStyle(groupRow.querySelector(".gui-bot-row-name") ?? groupRow).fontSize : null,
		},
		zones: {
			tiles: {
				box: boxOf(tilesZone),
				className: tilesZone?.className ?? null,
				display: tilesZone ? getComputedStyle(tilesZone).display : null,
			},
			list: {
				box: boxOf(listZone),
				className: listZone?.className ?? null,
				flex: listStyle?.flex ?? null,
				minHeight: listStyle?.minHeight ?? null,
				scrollHeight: listZone?.scrollHeight ?? 0,
				clientHeight: listZone?.clientHeight ?? 0,
				text: listZone?.querySelector("[data-bot-unpin-hint]")?.textContent ?? null,
			},
			hidden: {
				box: boxOf(hiddenZone),
				className: hiddenZone?.className ?? null,
				display: hiddenStyle?.display ?? null,
				visible: hiddenZone ? hiddenZone.getBoundingClientRect().height > 0 : false,
				text: hiddenZone?.textContent ?? null,
				inScroll: hiddenZone ? scroller?.contains(hiddenZone) ?? false : null,
			},
		},
		sections: sectionHeaders.map(header => ({
			key: header.dataset.botSection ?? header.dataset.botGroup ?? "",
			text: header.textContent ?? "",
			className: header.className,
			height: boxOf(header)?.h ?? 0,
			collapsed: header.dataset.collapsed === "true",
			rowsUnder: 0,
		})),
		overflow: {
			scrollerScrollHeight: scroller?.scrollHeight ?? 0,
			scrollerClientHeight: scroller?.clientHeight ?? 0,
			horizontalOverflow: panel ? panel.scrollWidth > panel.clientWidth + 1 : false,
			bodyHorizontalOverflow: body instanceof Document ? body.documentElement.scrollWidth > window.innerWidth + 1 : false,
			scrollTop,
			names,
		},
	};
}

async function settle(): Promise<void> {
	await sleep(80);
	await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
	await sleep(40);
}

const readAllExcept: string[] = plainBots.map(bot => bot.id).filter(id => id !== "fangxu" && id !== "ruanqing");
const readSectionExcept: string[] = sectionBots.map(bot => bot.id).filter(id => id !== "fangxu" && id !== "ruanqing");

/** The right-hand manage pane (hero carries the bot identity). */
const manageBot = {
	id: "jingniang",
	name: "鲸娘·主理人",
	title: "主理人",
	avatar: "aora:jingniang",
	color: "#2563eb",
	model: "anthropic/claude-sonnet-4-5",
	preset: "work",
	workspace: "D:\\Projects\\Agents\\MusePi",
	main: true as const,
};

const manageRpc = {
	request: async (method: string, params?: unknown) => {
		if (method === "bot.get") return { ...manageBot };
		if (method === "bot.upsert") return { ...manageBot, ...(params as object) };
		if (method === "models.listAvailable")
			return [
				{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", provider: "anthropic", providerLabel: "Anthropic" },
			];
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

const manageFrame = (
	<div
		className="gui-workspace-keeper"
		style={{ width: 380, height: 720, background: "var(--color-background)", padding: 12, boxSizing: "border-box" } as CSSProperties}
	>
		<div className="gui-side-panel" style={{ height: "100%" }}>
			<PromptProvider>
				<BotManagePane rpc={manageRpc} bot={manageBot} onOpenKnowledge={() => {}} />
			</PromptProvider>
		</div>
	</div>
);

function manageMeasurement(body: ParentNode) {
	const hero = body.querySelector<HTMLElement>(".gui-bot-manage-head");
	const heroAvatar = hero?.querySelector<HTMLElement>(".gui-agent-avatar") ?? null;
	const settingsId = body.querySelector<HTMLElement>(".bm-settings-id");
	const settingsAvatar = settingsId?.querySelector<HTMLElement>(".gui-agent-avatar") ?? null;
	const faces = Array.from(body.querySelectorAll<HTMLElement>(".gui-agent-avatar"));
	return {
		hero: readElement(hero),
		heroAvatar: boxOf(heroAvatar),
		heroBadges: hero ? badgesOf(hero) : null,
		heroBadgeCount: hero?.querySelectorAll(".gui-agent-avatar-badge").length ?? -1,
		settingsBadgeCount: settingsId?.querySelectorAll(".gui-agent-avatar-badge").length ?? -1,
		settingsAvatar: boxOf(settingsAvatar),
		allBadgeCount: body.querySelectorAll(".gui-agent-avatar-badge").length,
		avatarCount: faces.length,
		editAffordance: body.querySelector("[data-bot-look-edit]") !== null,
	};
}

export default {
	"w478-plain": {
		capture: ".gui-side-keeper",
		async render(root) {
			await mountLane(root, plainRpc(), { read: readAllExcept });
		},
		async measure(body) {
			return laneMeasurement(body);
		},
		expect: {
			firstRow: { "box.h": { min: 70, max: 76 } },
			rowFaceW: { min: 44, max: 48 },
			rowAvatarW: { min: 44, max: 48 },
			rowModelBadgeW: { min: 10, max: 14 },
			// W492: at rest the lane runs to the panel foot — no hide bar/placeholder.
			hiddenZoneExists: false,
			hiddenVisible: false,
			sectionArmedCount: 0,
		},
	},
	"w478-sections": {
		capture: ".gui-side-keeper",
		async render(root) {
			await mountLane(root, sectionRpc(), { read: readSectionExcept, collapsed: ["archive"] });
		},
		async measure(body) {
			return laneMeasurement(body);
		},
		expect: {
			firstRow: { "box.h": { min: 70, max: 76 } },
			rowFaceW: { min: 44, max: 48 },
			groupRowH: { min: 70, max: 76 },
			nameLeftDelta: 0,
			groupNameLeft: { min: 60 },
			hiddenZoneExists: false,
			sectionArmedCount: 0,
		},
	},
	"w478-main-row": {
		capture: ".gui-side-keeper",
		async render(root) {
			await mountLane(root, mainRowRpc(), { read: readAllExcept });
		},
		async measure(body) {
			return laneMeasurement(body);
		},
		expect: {
			firstRow: { "box.h": { min: 70, max: 76 } },
			rowCrownBadgeW: { min: 10, max: 14 },
			rowModelBadgeW: { min: 10, max: 14 },
			mainTitleDisplay: "none",
			mainNameTextW: { min: 28 },
			hiddenZoneExists: false,
		},
	},
	"w478-empty-pinned": {
		capture: ".gui-side-keeper",
		async render(root) {
			await mountLane(root, allPinnedRpc(), { read: ["jingniang", "ruanqing", "momo"] });
		},
		async measure(body) {
			return laneMeasurement(body);
		},
		expect: {
			hiddenZoneExists: false,
			hiddenVisible: false,
			listZoneH: { min: 200 },
		},
	},
	"w478-drag-list-over": {
		capture: ".gui-side-keeper",
		async render(root) {
			await mountLane(root, sectionRpc(), { read: readSectionExcept, collapsed: ["archive"] });
		},
		async measure(body) {
			const source = body.querySelector<HTMLElement>("[data-bot-tile][data-bot-id='ruanqing']");
			const list = body.querySelector<HTMLElement>("[data-bot-zone='list']");
			await dragSource(source, [
				{ el: list, type: "dragenter" },
				{ el: list, type: "dragover" },
			]);
			await settle();
			return laneMeasurement(body);
		},
		expect: {
			hiddenZoneExists: true,
			hiddenZone: { "box.h": { min: 30 } },
			listArmed: true,
			listOver: true,
			hiddenArmed: true,
			hiddenOver: false,
			hiddenZoneH: { min: 38, max: 42 },
			hiddenInScroll: false,
			sectionArmedCount: 0,
			sectionOverCount: 0,
			listZoneH: { min: 200 },
		},
	},
	"w478-drag-hidden-over": {
		capture: ".gui-side-keeper",
		async render(root) {
			await mountLane(root, sectionRpc(), { read: readSectionExcept, collapsed: ["archive"] });
		},
		async measure(body) {
			const source = body.querySelector<HTMLElement>(".gui-bot-row[data-bot-id='fangxu']");
			// W492: the hide zone only exists once the hideable drag is in
			// flight, so it is resolved after dragstart instead of at rest.
			const transfer = new DataTransfer();
			source?.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: transfer }));
			await sleep(70);
			const hidden = body.querySelector<HTMLElement>("[data-bot-zone='hidden']");
			if (hidden) {
				hidden.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: transfer }));
				hidden.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }));
			}
			await settle();
			return laneMeasurement(body);
		},
		expect: {
			hiddenZoneExists: true,
			hiddenZone: { "box.h": { min: 30 } },
			hiddenArmed: true,
			hiddenOver: true,
			hiddenZoneH: { min: 38, max: 42 },
			sectionArmedCount: 3,
			sectionOverCount: 0,
		},
	},
	"w478-drag-section-over": {
		capture: ".gui-side-keeper",
		async render(root) {
			await mountLane(root, sectionRpc(), { read: readSectionExcept, collapsed: ["archive"] });
		},
		async measure(body) {
			const source = body.querySelector<HTMLElement>(".gui-bot-row[data-bot-id='fangxu']");
			const header = body.querySelector<HTMLElement>("[data-bot-section='ship']");
			await dragSource(source, [{ el: header, type: "dragover" }]);
			await settle();
			return laneMeasurement(body);
		},
		expect: {
			hiddenZoneExists: true,
			hiddenZone: { "box.h": { min: 30 } },
			hiddenArmed: true,
			hiddenOver: false,
			hiddenZoneH: { min: 38, max: 42 },
			sectionArmedCount: 3,
			sectionOverCount: 1,
		},
	},
	"w478-empty-drag-list": {
		capture: ".gui-side-keeper",
		async render(root) {
			await mountLane(root, allPinnedRpc(), { read: ["jingniang", "ruanqing", "momo"] });
		},
		async measure(body) {
			const source = body.querySelector<HTMLElement>("[data-bot-tile][data-bot-id='ruanqing']");
			const list = body.querySelector<HTMLElement>("[data-bot-zone='list']");
			await dragSource(source, [
				{ el: list, type: "dragenter" },
				{ el: list, type: "dragover" },
			]);
			await settle();
			return laneMeasurement(body);
		},
		expect: {
			hiddenZoneExists: true,
			hiddenZone: { "box.h": { min: 30 } },
			listArmed: true,
			listOver: true,
			hiddenArmed: true,
			hiddenOver: false,
			hiddenZoneH: { min: 38, max: 42 },
			listZoneH: { min: 200 },
			unpinHint: true,
		},
	},
	"w478-manage-hero": {
		capture: ".gui-workspace-keeper",
		async render(root) {
			localStorage.clear();
			await mount(manageFrame, root);
			await sleep(200);
		},
		async measure(body) {
			return manageMeasurement(body);
		},
		expect: {
			heroBadgeCount: 0,
			allBadgeCount: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
