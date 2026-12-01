/**
 * The bot panel as a LIST OF BOTS, which is what the reference clients show.
 *
 * The earlier version was a name-only column, so a rule about "the row must
 * look like the reference" could pass on markup while the screen still read as
 * a settings list. What matters visually, and is measured here:
 *
 *  1. a row is two lines — name over the last thing the bot said;
 *  2. it carries a face, so two bots with similar names are distinguishable;
 *  3. pinned bots and the main bot sit in the tile row above the list, the
 *     main one first and marked differently from a pin;
 *  4. search narrows the list without touching the rows it keeps;
 *  5. a drag in flight offers the dashed pin slot at the end of the tile row.
 */
import type { CSSProperties } from "react";
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

const bots = [
	{
		id: "hagen",
		name: "Hagen·统筹",
		main: true,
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
	// Never spoken, but it says what it is for: the row's second line is that
	// sentence, not "no messages yet".
	{ id: "dan", name: "蛋总·HR", pinned: false, activity: null, purpose: "招聘流程与入职材料" },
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
					request: async (method: string) =>
					method === "bot.list"
						? bots
						: method === "group.list"
							? [
									{
										id: "design",
										name: "设计组",
										memberIds: ["hagen", "ruanqing"],
										members: [
											{ id: "hagen", name: "Hagen·统筹" },
											{ id: "ruanqing", name: "阮青·画师" },
										],
										responder: { kind: "member", botId: "hagen" },
										sessionId: null,
										activity: { text: "已确认调研范围，下一步整理参考实现", working: false, updatedAt: 1 },
									},
									{
										id: "dm",
										name: "Hagen ↔ 阮青",
										memberIds: ["hagen", "ruanqing"],
										members: [
											{ id: "hagen", name: "Hagen·统筹" },
											{ id: "ruanqing", name: "阮青·画师" },
										],
										responder: { kind: "member", botId: "ruanqing" },
										dm: true,
										sessionId: null,
										activity: null,
									},
								]
							: null,
				} as never
			}
		/>
	</div>
);

/** The lane on a fresh profile: no bots, so the intro is the whole panel. */
const firstRun = (
	<div
		className="gui-side-keeper"
		data-panel="bot"
		style={{ "--gui-side-w": "280px", height: 420 } as CSSProperties}
	>
		<BotLanePanel
			rpc={
				{
					request: async (method: string) => (method === "bot.list" || method === "group.list" ? [] : null),
				} as never
			}
		/>
	</div>
);

/** Rooms found by either query, which is what "search finds a hidden room"
 *  has to mean: by the room's name and by a member's. */
function byMemoBoth(a: { rooms: string[] }, b: { rooms: string[] }): { rooms: string[] } {
	return { rooms: [...new Set([...a.rooms, ...b.rooms])] };
}

const scenarios = {
	"bot-panel-list": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			await mount(panel, root);
		},
		async measure(body: ParentNode) {
			// Bot rows only: the group row shares the two-line class but has no verbs.
			const rows = Array.from(body.querySelectorAll(".gui-bot-row[data-bot-id]"));
			const tiles = Array.from(body.querySelectorAll<HTMLElement>("[data-bot-tile]"));
			// Start a real drag on a row so the tile zone arms. Chromium has a
			// constructible `DataTransfer`; the fallback keeps the probe runnable
			// on a page where that constructor is withheld.
			const source = rows[0] ?? null;
			if (source) {
				const transfer =
					typeof DataTransfer === "function"
						? new DataTransfer()
						: ({
								types: [] as string[],
								effectAllowed: "none",
								dropEffect: "none",
								setData: () => {},
								getData: () => "",
							} as unknown as DataTransfer);
				source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
				await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
			}
			const slot = body.querySelector("[data-bot-ghost]");
			return {
				elements: {
					first: readElement(rows[0] ?? null),
					second: readElement(rows[1] ?? null),
					third: readElement(rows[2] ?? null),
					mainTile: readElement(tiles[0] ?? null),
				mainTileFace: readElement(tiles[0]?.querySelector("[data-bot-face]") ?? null),
				rowFace: readElement(rows.find(row => (row as HTMLElement).dataset.botId === "fangxu")?.querySelector("[data-bot-face]") ?? null),
					dropSlot: readElement(slot),
					groupRow: readElement(body.querySelector(".gui-bot-row[data-group-id]")),
					groupFaces: readElement(body.querySelector(".gui-group-faces")),
				},
				rowCount: rows.length,
				tileIds: tiles.map(tile => tile.dataset.botId ?? ""),
				// Tiles per row, from their own tops: three in a 280px pane means
				// the grid resolves to three columns and the second row starts
				// under the first, left-aligned.
				tilesPerRow: (() => {
					const tops = tiles.map(tile => Math.round(tile.getBoundingClientRect().top));
					const first = tops[0] ?? 0;
					return tops.filter(top => Math.abs(top - first) < 1).length;
				})(),
				tileLefts: tiles.map(tile => Math.round(tile.getBoundingClientRect().left)),
				mainTileIsMain: tiles[0]?.dataset.botTile === "main",
				// The crown is the row's only badge: being in this row already IS
				// the pin, so a star on every pinned tile would repeat the row.
				tilesWithBadge: tiles.filter(tile => tile.querySelector(".gui-bot-tile-badge") !== null).length,
				badgesOutsideMainTile: tiles
					.filter(tile => tile.dataset.botTile !== "main")
					.filter(tile => tile.querySelector(".gui-bot-tile-badge") !== null).length,
				// A move between the tile row and the list is a shared-element morph,
				// and it only morphs if BOTH snapshots carry the same name. Naming the
				// face at the moment of the gesture named the one about to unmount; the
				// new position had no element yet, so the browser had nothing to pair
				// and the gesture read as a fade. Every face therefore keeps its name.
				// Measured off `dataset` rather than computed style: Chromium does not
				// surface `view-transition-name` through `getComputedStyle`.
				facesWithTransition: [...body.querySelectorAll<HTMLElement>("[data-bot-face]")].filter(
					node => (node.style.viewTransitionName ?? "") !== "",
				).length,
				faceTransitionNames: [...body.querySelectorAll<HTMLElement>("[data-bot-face]")]
					.map(node => node.style.viewTransitionName)
					.filter(name => name !== ""),

				firstHasFace: rows[0]?.querySelector(".gui-bot-row-face") !== null,
				firstHasActivity: (rows[0]?.querySelector(".gui-bot-row-activity")?.textContent ?? "").length > 0,
				// A bot that never spoke shows its purpose, so the line is never a
				// placeholder when the person has described the bot.
				idleRowSubtitle:
					[...rows].find(row => row.getAttribute("data-bot-id") === "dan")?.querySelector(".gui-bot-row-activity")
						?.textContent ?? null,
				searchPresent: body.querySelector(".gui-side-panel-search") !== null,
				dropSlotText: slot?.textContent ?? "",
				// The two section headings' counts must describe what is DRAWN.
				// A stale total over an empty search result reads as a panel that
				// failed to load its rows.
				sectionCounts: [...body.querySelectorAll(".gui-side-panel-count")].map(node => node.textContent ?? ""),
				// The room row's own geometry. It shares the bot row's shape, so a
				// mismatch here means the face stack or the text column is not
				// aligned with the bots above/below it.
				groupRowHeight: Math.round(
					body.querySelector<HTMLElement>(".gui-bot-row[data-group-id]")?.getBoundingClientRect().height ?? 0,
				),
				// The bot rows next to it, so "same shape" is comparable rather
				// than asserted against a number chosen by hand.
				botRowHeight: Math.round(rows[1]?.getBoundingClientRect().height ?? 0),
				// Names must start on ONE x. A room whose name is 16px right of
				// every bot's reads as a different kind of row even when the
				// heights match, which is what the old 44px face slot caused.
				// One x is necessary but not sufficient: a bigger font also makes
				// a room read as a heading over the bots. Both are measured.
				nameFonts: [
					body.querySelector<HTMLElement>(".gui-bot-row[data-group-id] .gui-bot-row-name"),
					rows[0]?.querySelector<HTMLElement>(".gui-bot-row-name") ?? null,
				].map(node => (node ? getComputedStyle(node).fontSize : "")),
				nameLefts: [
					Math.round(
						body.querySelector<HTMLElement>(".gui-bot-row[data-group-id] .gui-bot-row-name")?.getBoundingClientRect()
							.left ?? 0,
					),
					...rows.map(row =>
						Math.round(row.querySelector<HTMLElement>(".gui-bot-row-name")?.getBoundingClientRect().left ?? 0),
					),
				],
			};
		},
		expect: {
			first: { "box.h": { min: 40 } },
			// The room row and the bot rows must be the same object to the eye:
			// a room that is visibly taller than the bots around it reads as a
			// different kind of thing. 52 leaves room for a two-line preview.
			// The same applies to where its name STARTS and how big it is — the
			// three together are what "one list" means; see `nameLefts` and
			// `nameFonts` in the measurements.
			groupRow: { "box.h": { min: 44, max: 52 } },
			// The same slot as a bot's single 32px face, so the two kinds of row
			// start their text on one line. Wider was the old 44px slot, which put
			// a room's name 16px right of every bot's.
			groupFaces: { "box.w": { min: 30, max: 34 } },
			// A tile fills its column, so its width follows the pane: three
			// columns in a 280px pane means ~77px, not the reference's 95.
			mainTile: { "box.w": { min: 70 }, "box.h": { min: 88 } },
			dropSlot: { "box.w": { min: 70 }, "box.h": { min: 88 } },
			// The morph contract, pinned on both halves: a tile face and a row face
			// each carry a name. Named only during the gesture, the unmounting face
			// was the one named and the move degraded to a fade.
			mainTileFace: { transitionName: "bot-face-hagen" },
			rowFace: { transitionName: "bot-face-fangxu" },
		},
	},
	"bot-panel-row-menu": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			await mount(panel, root);
		},
		async measure(body: ParentNode) {
			// A row carries ONE revealed trigger, not a bank of verbs. The probe
			// forces the hover state so the trigger is measurable, and checks
			// that nothing else on the row reads as a button.
			const rows = Array.from(body.querySelectorAll<HTMLElement>(".gui-bot-row[data-bot-id]"));
			for (const row of rows) {
				const more = row.querySelector<HTMLElement>(".gui-bot-row-more");
				if (more) more.style.opacity = "1";
			}
			await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
			const row = rows[0];
			const triggers = row ? Array.from(row.querySelectorAll("[data-bot-action]")) : [];
			return {
				elements: {
					row: readElement(row ?? null),
					trigger: readElement(triggers[0] ?? null),
				},
				actions: triggers.map(verb => (verb as HTMLElement).dataset.botAction ?? ""),
				rowText: row?.querySelector(".gui-bot-row-name")?.textContent ?? "",
				// The last 40px of the row: with one trigger, the name may use the
				// space three buttons used to take.
				nameWidth: Math.round(row?.querySelector<HTMLElement>(".gui-bot-row-name")?.getBoundingClientRect().width ?? 0),
			};
		},
		expect: {
			// A trigger must stay a target: 22px is the shared row-verb box.
			trigger: { "box.w": { min: 20 }, "box.h": { min: 20 } },
		},
	},
	"bot-panel-menu": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			await mount(panel, root);
		},
		async measure(body: ParentNode) {
			// Open the first row's menu the way a person does, then measure the
			// popup the host's floating helper portals into the root.
			// A BOT row, not the group row: both share `.gui-bot-row` for their
			// two-line shape, and only a bot carries the action trigger.
			const row = body.querySelector<HTMLElement>(".gui-bot-row[data-bot-id]")!;
			const trigger = row.querySelector<HTMLElement>("[data-bot-action='more']")!;
			trigger.click();
			await new Promise(resolve => setTimeout(resolve, 120));
			const menu = document.querySelector<HTMLElement>(".gui-bot-menu");
			const items = menu ? Array.from(menu.querySelectorAll<HTMLElement>("[data-bot-action]")) : [];
			return {
				elements: {
					trigger: readElement(trigger),
					menu: readElement(menu),
					first: readElement(items[0] ?? null),
					last: readElement(items.at(-1) ?? null),
				},
				items: items.map(item => item.dataset.botAction ?? ""),
				// The menu's own order, which is also its grouping: placement and
				// identity first, then the destructive action after a separator.
				// Duplicate sits with the identity actions, not next to delete.
				itemLabels: items.map(item => item.textContent ?? ""),
				labels: items.map(item => item.textContent ?? ""),
				hasSeparator: menu?.querySelector(".gui-bot-menu-sep") !== null,
				// The menu is portalled to `#root`, which the probe uses as the
				// capture container: inside it here is expected, and the real shell
				// puts it beside the pane so the pane's `overflow: hidden` cannot
				// clip it. What matters is that it is not a child of the ROW.
				insideRow: Boolean(row.contains(menu)),
			};
		},
		expect: {
			first: { "box.h": { min: 20 } },
		},
	},
	"bot-panel-grid": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			// Four tiles: three on the first row, the fourth under the first —
			// the grid contract, which a two-tile row cannot show.
			const many = [
				{ id: "chief", name: "Chief", main: true, activity: null },
				{ id: "a", name: "Alpha", pinned: true, activity: null },
				{ id: "b", name: "Beta", pinned: true, activity: null },
				{ id: "c", name: "Gamma", pinned: true, activity: null },
			];
			await mount(
				<div className="gui-side-keeper" data-panel="bot" style={{ "--gui-side-w": "280px", height: 560 } as CSSProperties}>
					<BotLanePanel
						rpc={
							{
								request: async (method: string) =>
									method === "bot.list" ? many : method === "group.list" ? [] : null,
							} as never
						}
					/>
				</div>,
				root,
			);
		},
		async measure(body: ParentNode) {
			const tiles = Array.from(body.querySelectorAll<HTMLElement>("[data-bot-tile]"));
			const boxes = tiles.map(tile => tile.getBoundingClientRect());
			const firstTop = boxes[0]?.top ?? 0;
			const firstRow = boxes.filter(box => Math.abs(box.top - firstTop) < 1);
			const secondRow = boxes.filter(box => box.top > firstTop + 1);
			return {
				elements: { first: readElement(tiles[0] ?? null), fourth: readElement(tiles[3] ?? null) },
				tiles: boxes.length,
				perRow: firstRow.length,
				// The second row starts on the FIRST column: a centred flex row
				// would start it at whatever offset balanced that line alone.
				secondRowStartsAtFirstColumn: Math.round(secondRow[0]?.left ?? -1) === Math.round(firstRow[0]?.left ?? -2),
				rowGap: secondRow[0] && firstRow[0] ? Math.round(secondRow[0].top - firstRow[0].bottom) : -1,
			};
		},
		expect: {
			first: { "box.w": { min: 70 }, "box.h": { min: 88 } },
			fourth: { "box.w": { min: 70 }, "box.h": { min: 88 } },
			// The two facts this scenario exists for, and neither is visible in a
			// screenshot without counting: at most three tiles share a row, and the
			// fourth starts under the FIRST column rather than wherever a
			// per-line centring would have put it.
			perRow: 3,
			secondRowStartsAtFirstColumn: true,
		},
	},
	// A hidden bot and a hidden room are out of the plain list and back in it
	// once a search is typed. Two states in one render: the first measurement
	// is the resting list, the second is after typing into the real input, so
	// this is the panel's own filter rather than a copy of its rule.
	"bot-panel-hidden": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			const rows = [
				{ id: "hagen", name: "Hagen·统筹", main: true, activity: null },
				{ id: "shy", name: "Shy", hidden: true, activity: { text: "收起来了", working: false, updatedAt: 2 } },
				{ id: "leo", name: "Leo·研发", activity: null },
			];
			const rooms = [
				{
					id: "design",
					name: "设计组",
					memberIds: ["hagen", "leo"],
					members: [
						{ id: "hagen", name: "Hagen·统筹" },
						{ id: "leo", name: "Leo·研发" },
					],
					responder: { kind: "member", botId: "hagen" },
					sessionId: null,
					hidden: true,
					activity: null,
				},
			];
			await mount(
				<div className="gui-side-keeper" data-panel="bot" style={{ "--gui-side-w": "280px", height: 520 } as CSSProperties}>
					<BotLanePanel
						rpc={
							{
								request: async (method: string) =>
									method === "bot.list" ? rows : method === "group.list" ? rooms : null,
							} as never
						}
					/>
				</div>,
				root,
			);
		},
		async measure(body: ParentNode) {
			const listed = () => ({
				bots: [...body.querySelectorAll<HTMLElement>(".gui-bot-row[data-bot-id]")].map(row => row.dataset.botId ?? ""),
				rooms: [...body.querySelectorAll<HTMLElement>("[data-group-id]")].map(row => row.dataset.groupId ?? ""),
			});
			const resting = listed();
			const input = body.querySelector<HTMLInputElement>(".gui-side-panel-search input");
			// A real input event, so React's own handler runs. Two queries, because
			// the two halves match different fields: a bot by its name, a room by
			// its name OR a member's — typing a member name is how a person finds
			// the room they are looking for.
			const type = async (value: string): Promise<void> => {
				if (!input) return;
				const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
				setter?.call(input, value);
				input.dispatchEvent(new Event("input", { bubbles: true }));
				await new Promise(resolve => setTimeout(resolve, 60));
			};
			await type("shy");
			const byBotName = listed();
			await type("Hagen");
			const byMemberName = listed();
			return {
				elements: { search: readElement(input) },
				restingBots: resting.bots,
				restingRooms: resting.rooms,
				searchedBots: byBotName.bots,
				searchedRooms: byMemoBoth(byBotName, byMemberName).rooms,
				memberSearchBots: byMemberName.bots,
				// Search needs something to search; with three bots the field is
				// present, and its absence would make the second half unmeasurable.
				searchPresent: input !== null,
				// Counts follow the DRAWN rows. A heading saying "3" over no rows
				// is the stale-total bug this measures for.
				searchedCounts: [...body.querySelectorAll(".gui-side-panel-count")].map(node => node.textContent ?? ""),
			};
		},
		expect: {
			// The shared search field's own height (21px in the current sheet); the
			// point is that it rendered and is tall enough to type into.
			search: { "box.h": { min: 18 } },
		},
	},
	// Unread is a fact about the reader: one bot was read after its reply, the
	// other was not, and a bot that never spoke carries no dot at all.
	"bot-panel-unread": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			const rows = [
				{ id: "read", name: "已读的", activity: { text: "刚说完", working: false, updatedAt: 1_000 } },
				{ id: "fresh", name: "有新消息的", activity: { text: "刚回了一条", working: false, updatedAt: 9_000 } },
				{ id: "quiet", name: "没说过话的", activity: null, purpose: "整理资料" },
				// Pinned AND unread: the dot has to survive being lifted out of the
				// list into a tile, which is where a row-only marker lost it.
				{ id: "pinned-fresh", name: "置顶且有新消息", pinned: true, activity: { text: "刚回", working: false, updatedAt: 9_500 } },
			];
			const rooms = [
				{
					// A member is answering: the row says who is speaking, so no dot.
					id: "speaking-room",
					name: "有人正在回答的群",
					memberIds: ["read", "fresh"],
					members: [
						{ id: "read", name: "已读的" },
						{ id: "fresh", name: "有新消息的" },
					],
					responder: { kind: "member", botId: "read" },
					sessionId: null,
					busyBotId: "fresh",
					activity: { text: "正在说", working: false, updatedAt: 7_500 },
				},
				{
					id: "fresh-room",
					name: "有新消息的群",
					memberIds: ["read", "fresh"],
					members: [
						{ id: "read", name: "已读的" },
						{ id: "fresh", name: "有新消息的" },
					],
					responder: { kind: "member", botId: "read" },
					sessionId: null,
					activity: { text: "刚讨论完", working: false, updatedAt: 7_000 },
				},
				{
					id: "read-room",
					name: "读过的群",
					memberIds: ["read", "fresh"],
					members: [
						{ id: "read", name: "已读的" },
						{ id: "fresh", name: "有新消息的" },
					],
					responder: { kind: "member", botId: "read" },
					sessionId: null,
					activity: { text: "群里刚有人说", working: false, updatedAt: 8_000 },
				},
			];
			localStorage.setItem("musepi-bot-seen:read", "2000");
			localStorage.setItem("musepi-room-seen:read-room", "9000");
			await mount(
				<div className="gui-side-keeper" data-panel="bot" style={{ "--gui-side-w": "280px", height: 480 } as CSSProperties}>
					<BotLanePanel
						rpc={{
							request: async (method: string) => (method === "bot.list" ? rows : method === "group.list" ? rooms : null),
						} as never}
					/>
				</div>,
				root,
			);
			// Let the pane's entrance settle before the capture.
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(body: ParentNode) {
			const rows = [...body.querySelectorAll<HTMLElement>(".gui-bot-row[data-bot-id]")];
			const dotted = (id: string): boolean =>
				rows.find(row => row.dataset.botId === id)?.querySelector(".gui-bot-row-unread") !== null;
			return {
				dotRead: dotted("read"),
				dotFresh: dotted("fresh"),
				dotQuiet: dotted("quiet"),
				dotCount: body.querySelectorAll(".gui-bot-row-unread").length,
				// The room was read after its line arrived, so it carries no dot;
				// its own key is separate from any bot's.
				dotRoomRead: body.querySelector("[data-group-id='read-room'] .gui-bot-row-unread") !== null,
				dotRoomFresh: body.querySelector("[data-group-id='fresh-room'] .gui-bot-row-unread") !== null,
				// A room with a member mid-turn carries no dot: the row already says
				// who is speaking.
				dotRoomSpeaking: body.querySelector("[data-group-id='speaking-room'] .gui-bot-row-unread") !== null,
				// The tile keeps the mark: pinning a bot with unread lines must not
				// hide them.
				pinnedTileHasFace: body.querySelector("[data-bot-tile] .gui-bot-tile-face") !== null,
				dotPinnedTile:
					body.querySelector("[data-bot-tile] [data-bot-face='pinned-fresh']") !== null &&
					body.querySelector("[data-bot-tile]")?.querySelector(".gui-bot-tile-unread") !== null,
			};
		},
	},
	"bot-panel-first-run": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			await mount(firstRun, root);
		},
		async measure(body: ParentNode) {
			const empty = body.querySelector(".gui-bot-first");
			const action = body.querySelector("[data-bot-action='create-first']");
			const mark = body.querySelector(".gui-bot-first-mark");
			const links = body.querySelectorAll(".gui-bot-first-link");
			const panel = body.querySelector(".gui-side-panel");
			// Centred means the block's own children sit on the panel's centre
			// line — a left-aligned notice inside this width is the failure.
			const panelBox = panel?.getBoundingClientRect();
			const titleBox = body.querySelector(".gui-bot-first-title")?.getBoundingClientRect();
			const centred = panelBox && titleBox ? Math.abs((titleBox.left + titleBox.right) / 2 - (panelBox.left + panelBox.right) / 2) < 6 : false;
			return {
				elements: { empty: readElement(empty), action: readElement(action) },
				title: body.querySelector(".gui-bot-first-title")?.textContent ?? "",
				hasMark: mark !== null,
				secondaryLinks: links.length,
				centred,
			};
		},
		expect: {
			// Both paragraphs and the action must be inside the pane, and the
			// action must be reachable — an intro that explains a bot but cannot
			// make one leaves the person where they started.
			action: { "box.h": { min: 20 }, "box.w": { min: 100 } },
			empty: { "box.h": { min: 240 } },
		},
	},
	// A pinned room sorts above the rest — the pin has to be visible on screen,
	// not only in the store, or the menu item is a mark that changes nothing.
	"bot-room-pinned": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			const bots = [
				{ id: "a", name: "Alpha", main: true, activity: null },
				{ id: "b", name: "Beta", activity: null },
			];
			const room = (id: string, name: string, pinned: boolean, updatedAt: number) => ({
				id,
				name,
				memberIds: ["a", "b"],
				members: [
					{ id: "a", name: "Alpha" },
					{ id: "b", name: "Beta" },
				],
				responder: { kind: "member", botId: "a" },
				sessionId: null,
				activity: { text: "刚讨论完", working: false, updatedAt },
				...(pinned ? { pinned: true } : {}),
			});
			// The pinned room is given the OLDER activity, so a list that merely
			// sorted by recency would put it second.
			await mount(
				<div className="gui-side-keeper" data-panel="bot" style={{ "--gui-side-w": "280px", height: 520 } as CSSProperties}>
					<BotLanePanel
						rpc={
							{
								request: async (method: string) =>
									method === "bot.list"
										? bots
										: method === "group.list"
											? [room("recent", "最近的组", false, 9_000), room("pinned", "置顶的组", true, 1_000)]
											: null,
							} as never
						}
					/>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(body: ParentNode) {
			const names = Array.from(body.querySelectorAll<HTMLElement>(".gui-bot-row-name")).map(
				node => node.textContent?.trim() ?? "",
			);
			return {
				rooms: body.querySelectorAll("[data-group-id]").length,
				first: names[0] ?? "",
				order: names,
			};
		},
		expect: {
			rooms: 2,
			// The pinned room leads even though the other one spoke later.
			first: "置顶的组",
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
