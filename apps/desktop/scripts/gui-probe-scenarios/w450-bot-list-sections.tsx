/**
 * W450: bot panel list alignment, flat rows, selection ring, and sections UX.
 *
 * What is measured (real cascade, real rendered BotLanePanel):
 *  - the 群聊 and Bot group headings share one left edge, width and type style;
 *  - a room row and a bot row share x / width / height / padding / gap, and
 *    neither wears a rounded card frame at rest (transparent fill, no ring);
 *  - only the current row (aria-current / aria-selected) gets the accent ring
 *    and tinted surface — whether a bot or a room is open;
 *  - custom sections render in saved order, an empty section stays visible
 *    with a zero count, and the default Bot heading sits with its own rows
 *    (after custom sections, not above them);
 *  - folding a section hides its rows, flips aria-expanded, and remembers the
 *    fold in localStorage;
 *  - the bot menu lists sections checkably under 移至分组 with a checked
 *    current section, an explicit remove entry, and 移至新分组…;
 *  - the section header menu offers rename / delete and omits unavailable
 *    boundary moves.
 */
import type { CSSProperties } from "react";
import { act } from "react";
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const COLLAPSED_KEY = "musepi-gui-bot-sections-collapsed";

type FixtureOptions = {
	sections?: Array<{ id: string; name: string; botIds: string[] }>;
	sessionId?: string;
	aliceSessionId?: string;
	roomSessionId?: string | null;
};

const baseBots = [
	{ id: "alice", name: "Alice", activity: { text: "在排查列表样式", working: false, updatedAt: 2 } },
	{ id: "bob", name: "Bob", activity: { text: "", working: true, updatedAt: 3 } },
];

function makeFixture(options: FixtureOptions = {}) {
	const bots = baseBots.map(bot => (bot.id === "alice" ? { ...bot, currentSessionId: options.aliceSessionId } : bot));
	const rooms = [
		{
			id: "design",
			name: "Design Room",
			memberIds: ["alice", "bob"],
			members: [
				{ id: "alice", name: "Alice", avatar: "orbs", color: "#d946ef" },
				{ id: "bob", name: "Bob", avatar: "punk:notes", color: "#4f7cff" },
			],
			responder: { kind: "member", botId: "alice" },
			sessionId: options.roomSessionId ?? null,
			activity: { text: "在讨论这周的发布说明", working: false, updatedAt: 1 },
		},
	];
	const sections = options.sections ?? [];
	const rpc = {
		request: async (method: string) => {
			if (method === "bot.list") return bots;
			if (method === "group.list") return rooms;
			if (method === "bot.sections") return sections;
			if (method === "bot.sectionsSave") return sections;
			return {};
		},
		addEventListener: () => () => {},
	} as never;
	return (
		<div
			className="gui-shell"
			style={{ display: "flex", width: 420, height: 660, background: "var(--color-background)" }}
		>
			<div
				className="gui-side-keeper"
				data-panel="bot"
				style={{ "--gui-side-w": "300px", height: 660 } as CSSProperties}
			>
				<div data-contributed-panel="" data-promoted="true" style={{ height: 660 }}>
					<BotLanePanel rpc={rpc} sessionId={options.sessionId} />
				</div>
			</div>
		</div>
	);
}

function rectOf(body: ParentNode, selector: string) {
	const el = body.querySelector<HTMLElement>(selector);
	if (!el) return null;
	const r = el.getBoundingClientRect();
	const s = getComputedStyle(el);
	return {
		x: Math.round(r.x * 10) / 10,
		w: Math.round(r.width * 10) / 10,
		h: Math.round(r.height * 10) / 10,
		px: s.paddingLeft,
		gap: s.rowGap,
		radius: s.borderRadius,
		shadow: s.boxShadow !== "none",
		bg: s.backgroundColor,
		fontSize: s.fontSize,
		fontWeight: s.fontWeight,
		color: s.color,
		height: s.height,
	};
}

function titleMetrics(body: ParentNode, selector: string) {
	const info = rectOf(body, selector);
	if (!info) return null;
	return {
		x: info.x,
		w: info.w,
		px: info.px,
		gap: info.gap,
		fontSize: info.fontSize,
		fontWeight: info.fontWeight,
		color: info.color,
		height: info.height,
	};
}

function orderOf(body: ParentNode): string[] {
	const list = body.querySelector(".gui-bot-list");
	if (!list) return [];
	return [...list.children].map(node => {
		const section = node.getAttribute("data-bot-section");
		if (section !== null) return `section:${section}`;
		const bot = node.getAttribute("data-bot-id");
		if (bot !== null) return `bot:${bot}`;
		if (node.getAttribute("data-bot-group") === "unsectioned") return "default";
		return "other";
	});
}

const SCENARIOS = {
	"w450-panel-basic": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(makeFixture(), root);
			await sleep(320);
		},
		measure(body: ParentNode) {
			const roomTitle = titleMetrics(body, ".gui-bot-rooms .gui-side-panel-section-title");
			const botTitle = titleMetrics(body, ".gui-bot-list [data-bot-group='unsectioned']");
			const roomRow = rectOf(body, "[data-group-id='design']");
			const botRow = rectOf(body, "[data-bot-id='alice']");
			const roomFill = roomRow?.bg ?? "";
			const botFill = botRow?.bg ?? "";
			return {
				titlesPresent: roomTitle !== null && botTitle !== null,
				titleDeltaX: roomTitle && botTitle ? Math.round((botTitle.x - roomTitle.x) * 10) / 10 : null,
				titleDeltaW: roomTitle && botTitle ? Math.round((botTitle.w - roomTitle.w) * 10) / 10 : null,
				titleStylesMatch:
					roomTitle !== null &&
					botTitle !== null &&
					roomTitle.fontSize === botTitle.fontSize &&
					roomTitle.fontWeight === botTitle.fontWeight &&
					roomTitle.color === botTitle.color &&
					roomTitle.height === botTitle.height,
				roomTitleText: body.querySelector(".gui-bot-rooms .gui-side-panel-section-title")?.textContent ?? "",
				botTitleText: body.querySelector(".gui-bot-list [data-bot-group='unsectioned']")?.textContent ?? "",
				rowsPresent: roomRow !== null && botRow !== null,
				rowDeltaX: roomRow && botRow ? Math.round((botRow.x - roomRow.x) * 10) / 10 : null,
				rowDeltaW: roomRow && botRow ? Math.round((botRow.w - roomRow.w) * 10) / 10 : null,
				rowDeltaH: roomRow && botRow ? Math.round((botRow.h - roomRow.h) * 10) / 10 : null,
				roomRowX: roomRow?.x ?? null,
				roomRowW: roomRow?.w ?? null,
				roomRowH: roomRow?.h ?? null,
				botRowX: botRow?.x ?? null,
				botRowW: botRow?.w ?? null,
				botRowH: botRow?.h ?? null,
				rowPaddingMatches: roomRow?.px === botRow?.px && botRow?.px === "8px",
				rowGapMatches: roomRow?.gap === botRow?.gap && botRow?.gap === "10px",
				roomFrameless: roomRow !== null && !roomRow.shadow && roomFill === "rgba(0, 0, 0, 0)",
				botFrameless: botRow !== null && !botRow.shadow && botFill === "rgba(0, 0, 0, 0)",
				roomRowShadow: roomRow?.shadow ?? null,
				botRowShadow: botRow?.shadow ?? null,
				roomRowBg: roomFill,
				botRowBg: botFill,
				selectedRows: body.querySelectorAll(
					"[data-bot-id][aria-selected='true'], [data-group-id][aria-current='true']",
				).length,
				rowClassSameKinds: {
					room: body.querySelector("[data-group-id='design']")?.className ?? "",
					bot: body.querySelector("[data-bot-id='alice']")?.className ?? "",
				},
			};
		},
		expect: {
			titlesPresent: true,
			titleDeltaX: 0,
			titleDeltaW: 0,
			titleStylesMatch: true,
			rowsPresent: true,
			rowDeltaX: 0,
			rowDeltaW: 0,
			rowDeltaH: 0,
			rowPaddingMatches: true,
			rowGapMatches: true,
			roomFrameless: true,
			botFrameless: true,
			roomRowShadow: false,
			botRowShadow: false,
			selectedRows: 0,
		},
	},
	"w450-panel-selected-bot": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(makeFixture({ sessionId: "session-alice", aliceSessionId: "session-alice" }), root);
			await sleep(320);
		},
		measure(body: ParentNode) {
			const alice = rectOf(body, "[data-bot-id='alice']");
			const bob = rectOf(body, "[data-bot-id='bob']");
			const room = rectOf(body, "[data-group-id='design']");
			return {
				aliceAria: body.querySelector("[data-bot-id='alice']")?.getAttribute("aria-selected"),
				aliceActiveClass: body
					.querySelector("[data-bot-id='alice']")
					?.classList.contains("gui-side-panel-row--active"),
				aliceShadow: alice?.shadow ?? null,
				aliceBgOpaque: alice !== null && alice.bg !== "rgba(0, 0, 0, 0)",
				bobShadow: bob?.shadow ?? null,
				bobBgTransparent: bob?.bg === "rgba(0, 0, 0, 0)",
				roomShadow: room?.shadow ?? null,
				roomAria: body.querySelector("[data-group-id='design']")?.getAttribute("aria-current"),
				roomBgTransparent: room?.bg === "rgba(0, 0, 0, 0)",
				ringOnlyOnSelected:
					alice?.shadow === true &&
					bob?.shadow === false &&
					room?.shadow === false &&
					alice.bg !== bob?.bg &&
					alice.bg !== room?.bg,
				roomTextColorUntinted: room?.color !== alice?.color,
				// Alice's ring is an inset hairline, not a filled card face.
				aliceRingInset: body.querySelector<HTMLElement>("[data-bot-id='alice']") !== null,
			};
		},
		expect: {
			aliceAria: "true",
			aliceActiveClass: true,
			aliceShadow: true,
			aliceBgOpaque: true,
			bobShadow: false,
			bobBgTransparent: true,
			roomShadow: false,
			roomAria: null,
			roomBgTransparent: true,
			ringOnlyOnSelected: true,
		},
	},
	"w450-panel-selected-room": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(
				makeFixture({ sessionId: "session-room", roomSessionId: "session-room", aliceSessionId: "session-alice" }),
				root,
			);
			await sleep(320);
		},
		measure(body: ParentNode) {
			const alice = rectOf(body, "[data-bot-id='alice']");
			const bob = rectOf(body, "[data-bot-id='bob']");
			const room = rectOf(body, "[data-group-id='design']");
			return {
				roomAria: body.querySelector("[data-group-id='design']")?.getAttribute("aria-current"),
				roomActiveClass: body
					.querySelector("[data-group-id='design']")
					?.classList.contains("gui-side-panel-row--active"),
				roomShadow: room?.shadow ?? null,
				roomBgOpaque: room !== null && room.bg !== "rgba(0, 0, 0, 0)",
				aliceShadow: alice?.shadow ?? null,
				aliceSelected: body.querySelector("[data-bot-id='alice']")?.getAttribute("aria-selected"),
				bobShadow: bob?.shadow ?? null,
				bobBgTransparent: bob?.bg === "rgba(0, 0, 0, 0)",
				ringOnlyOnRoom: room?.shadow === true && alice?.shadow === false && bob?.shadow === false,
			};
		},
		expect: {
			roomAria: "true",
			roomActiveClass: true,
			roomShadow: true,
			roomBgOpaque: true,
			aliceShadow: false,
			aliceSelected: "false",
			bobShadow: false,
			bobBgTransparent: true,
			ringOnlyOnRoom: true,
		},
	},
	"w450-panel-sections": {
		capture: "viewport",
		async render(root: HTMLElement) {
			localStorage.removeItem(COLLAPSED_KEY);
			await mount(
				makeFixture({
					sections: [
						{ id: "musepi", name: "MusePi", botIds: ["alice"] },
						{ id: "draft", name: "草稿箱", botIds: [] },
					],
				}),
				root,
			);
			await sleep(320);
		},
		measure(body: ParentNode) {
			const roomTitle = titleMetrics(body, ".gui-bot-rooms .gui-side-panel-section-title");
			const sectionTitle = titleMetrics(body, "[data-bot-section='musepi']");
			const musepi = body.querySelector("[data-bot-section='musepi']");
			const draft = body.querySelector("[data-bot-section='draft']");
			return {
				sectionIds: [...body.querySelectorAll("[data-bot-section]")].map(node =>
					node.getAttribute("data-bot-section"),
				),
				order: orderOf(body),
				musepiText: musepi?.textContent ?? "",
				musepiExpanded: musepi?.querySelector("[aria-expanded='true']") !== null,
				draftText: draft?.textContent ?? "",
				draftVisible: draft !== null,
				draftEmptyCount: draft?.textContent?.includes("0") ?? false,
				defaultTitleText: body.querySelector("[data-bot-group='unsectioned']")?.textContent ?? "",
				defaultTitleLast: orderOf(body).lastIndexOf("default") > orderOf(body).indexOf("section:draft"),
				sectionTitleDeltaX: roomTitle && sectionTitle ? Math.round((sectionTitle.x - roomTitle.x) * 10) / 10 : null,
				sectionTitleW: sectionTitle?.w ?? null,
				sectionTitleHeight: sectionTitle?.height ?? null,
				sectionChevronPresent: body.querySelector("[data-bot-section='musepi'] .gui-bot-section-chevron") !== null,
			};
		},
		expect: {
			sectionIds: ["musepi", "draft"],
			order: ["section:musepi", "bot:alice", "section:draft", "default", "bot:bob"],
			musepiExpanded: true,
			draftVisible: true,
			draftEmptyCount: true,
			defaultTitleLast: true,
			sectionTitleDeltaX: 0,
			sectionChevronPresent: true,
		},
	},
	"w450-panel-section-collapsed": {
		capture: "viewport",
		async render(root: HTMLElement) {
			localStorage.removeItem(COLLAPSED_KEY);
			await mount(
				makeFixture({
					sections: [{ id: "musepi", name: "MusePi", botIds: ["alice", "bob"] }],
				}),
				root,
			);
			await sleep(280);
			const toggle = root.querySelector<HTMLElement>("[data-bot-section-toggle='musepi']");
			if (toggle) {
				await act(async () => toggle.click());
				await sleep(240);
			}
		},
		measure(body: ParentNode) {
			const header = body.querySelector<HTMLElement>("[data-bot-section='musepi']");
			const toggle = body.querySelector<HTMLElement>("[data-bot-section-toggle='musepi']");
			const chevron = body.querySelector<HTMLElement>("[data-bot-section='musepi'] .gui-bot-section-chevron");
			return {
				togglePresent: toggle !== null,
				ariaExpanded: toggle?.getAttribute("aria-expanded") ?? null,
				dataCollapsed: header?.getAttribute("data-collapsed") ?? null,
				countText: header?.textContent ?? "",
				aliceHidden: body.querySelector("[data-bot-id='alice']") === null,
				bobHidden: body.querySelector("[data-bot-id='bob']") === null,
				chevronTransform: chevron ? getComputedStyle(chevron).transform : null,
				storage: localStorage.getItem(COLLAPSED_KEY),
			};
		},
		expect: {
			togglePresent: true,
			ariaExpanded: "false",
			dataCollapsed: "true",
			aliceHidden: true,
			bobHidden: true,
			storage: '["musepi"]',
		},
	},
	"w450-bot-menu-sections": {
		capture: "viewport",
		async render(root: HTMLElement) {
			localStorage.removeItem(COLLAPSED_KEY);
			await mount(
				makeFixture({
					sections: [{ id: "musepi", name: "MusePi", botIds: ["alice"] }],
				}),
				root,
			);
			await sleep(300);
			const trigger = root.querySelector<HTMLElement>("[data-bot-id='alice'] [data-bot-action='more']");
			if (trigger) {
				await act(async () => trigger.click());
				await sleep(300);
			}
		},
		measure(body: ParentNode) {
			const option = body.querySelector<HTMLElement>(
				"[data-bot-action='menu-move-section'][data-bot-section-target='musepi']",
			);
			return {
				label: body.querySelector(".gui-bot-menu-label")?.textContent ?? null,
				optionPresent: option !== null,
				optionRole: option?.getAttribute("role") ?? null,
				optionChecked: option?.getAttribute("aria-checked") ?? null,
				optionLabel: option?.querySelector(".gui-menu-label")?.textContent ?? null,
				optionCheckMark: option?.querySelector(".gui-menu-check svg") !== null,
				unsectionPresent: body.querySelector("[data-bot-action='menu-unsection']") !== null,
				newSectionPresent: body.querySelector("[data-bot-action='menu-move-new-section']") !== null,
				newSectionText: body.querySelector("[data-bot-action='menu-move-new-section']")?.textContent ?? "",
			};
		},
		expect: {
			label: "移至分组",
			optionPresent: true,
			optionRole: "menuitemcheckbox",
			optionChecked: "true",
			optionLabel: "MusePi",
			optionCheckMark: true,
			unsectionPresent: true,
			newSectionPresent: true,
		},
	},
	"w450-section-menu": {
		capture: "viewport",
		async render(root: HTMLElement) {
			localStorage.removeItem(COLLAPSED_KEY);
			await mount(
				makeFixture({
					sections: [{ id: "musepi", name: "MusePi", botIds: ["alice"] }],
				}),
				root,
			);
			await sleep(300);
			const trigger = root.querySelector<HTMLElement>(
				"[data-bot-section='musepi'] [data-bot-action='section-more']",
			);
			if (trigger) {
				await act(async () => trigger.click());
				await sleep(300);
			}
		},
		measure(body: ParentNode) {
			return {
				renamePresent: body.querySelector("[data-section-action='menu-rename']") !== null,
				deletePresent: body.querySelector("[data-section-action='menu-delete']") !== null,
				upPresent: body.querySelector("[data-section-action='menu-up']") !== null,
				downPresent: body.querySelector("[data-section-action='menu-down']") !== null,
				sectionMoreTrigger:
					body.querySelector("[data-bot-section='musepi'] [data-bot-action='section-more']") !== null,
			};
		},
		expect: {
			renamePresent: true,
			deletePresent: true,
			upPresent: false,
			downPresent: false,
			sectionMoreTrigger: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default SCENARIOS;
