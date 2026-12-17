/**
 * W452: rooms share the bot lane's drag-to-place gestures.
 *
 *  - a room row is draggable (`draggable="true"`, its own payload type);
 *  - dragging an unpinned room up arms the pinned zone, shows the room ghost
 *    (member faces + name, not a bot tile), and dropping on it pins the room
 *    through the whole-identity `group.upsert` (responder/bulletin/todos kept),
 *    moving the row to lead 群聊;
 *  - dragging a pinned room back to the list unpins it, same write;
 *  - dragging a room to the hidden zone arms it with "拖到这里隐藏这个群聊", shows
 *    the over state, hides the room out of the plain list while the search still
 *    finds it;
 *  - dragging still lets the bot drag tests work — the bot tile row only arms
 *    for a bot drag (a room drag never draws a bot ghost).
 *
 * Drag events are synthesised with a DataTransfer stand-in (happy-dom drops the
 * `dataTransfer` init member on DragEvent, so it is attached afterwards, the
 * same shape the bot drag tests use).
 */
import type { CSSProperties } from "react";
import { act } from "react";
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

type Room = {
	id: string;
	name: string;
	memberIds: string[];
	members: Array<{ id: string; name: string }>;
	responder: { kind: "member"; botId: string };
	bulletin?: string;
	todos?: Array<{ id: string; text: string; done: boolean }>;
	pinned?: boolean;
	hidden?: boolean;
	sessionId: string | null;
	activity: { text: string; working: boolean; updatedAt: number } | null;
};

const bots = [
	{ id: "a", name: "Alice", activity: { text: "在改列表", working: false, updatedAt: 2 } },
	{ id: "b", name: "Bob", activity: null },
];

function room(id: string, name: string, extra: Partial<Room> = {}): Room {
	return {
		id,
		name,
		memberIds: ["a", "b"],
		members: [
			{ id: "a", name: "Alice" },
			{ id: "b", name: "Bob" },
		],
		responder: { kind: "member", botId: "a" },
		bulletin: `${name} 的约定`,
		todos: [{ id: `${id}-1`, text: "对齐发布说明", done: false }],
		sessionId: null,
		activity: { text: "刚讨论完", working: false, updatedAt: 1 },
		...extra,
	};
}

function makeFixture(initialRooms: Room[]) {
	let rooms = initialRooms.map(r => ({ ...r }));
	const upserts: Array<Record<string, unknown>> = [];
	const state: { drag?: { kind: "bot" | "group"; id: string } } = {};
	const rpc = {
		request: async (method: string, params: Record<string, unknown> = {}) => {
			if (method === "bot.list") return bots;
			if (method === "group.list") return rooms.map(r => ({ ...r, members: r.members.map(m => ({ ...m })) }));
			if (method === "group.get") return rooms.find(r => r.id === params.id) ?? null;
			if (method === "group.upsert") {
				upserts.push({ ...params });
				rooms = rooms.map(r => (r.id === params.id ? ({ ...r, ...params } as Room) : r));
				return { ok: true };
			}
			return { ok: true };
		},
		addEventListener: () => () => {},
	} as never;
	return { rpc, upserts, state, rooms: () => rooms };
}

function fixture(initialRooms: Room[]) {
	const ctx = makeFixture(initialRooms);
	const view = (
		<div className="gui-shell" style={{ display: "flex", width: 420, height: 660, background: "var(--color-background)" }}>
			<div
				className="gui-side-keeper"
				data-panel="bot"
				style={{ "--gui-side-w": "300px", height: 660 } as CSSProperties}
			>
				<div data-contributed-panel="" data-promoted="true" style={{ height: 660 }}>
					<BotLanePanel rpc={ctx.rpc} />
				</div>
			</div>
		</div>
	);
	return { ctx, view };
}

function transfer(types: string[]): DataTransfer {
	const data = new Map<string, string>();
	return {
		types,
		effectAllowed: "move",
		dropEffect: "move",
		setData: (type: string, value: string) => void data.set(type, value),
		getData: (type: string) => data.get(type) ?? "",
	} as unknown as DataTransfer;
}

function dragEvent(type: string, dataTransfer: DataTransfer): Event {
	const event = new Event(type, { bubbles: true, cancelable: true });
	Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
	return event;
}

async function dragDrop(source: HTMLElement, zone: HTMLElement, types: string[]): Promise<void> {
	const dt = transfer(types);
	await act(async () => {
		source.dispatchEvent(dragEvent("dragstart", dt));
	});
	await sleep(120);
	await act(async () => {
		zone.dispatchEvent(dragEvent("dragover", dt));
	});
	await sleep(120);
	await act(async () => {
		zone.dispatchEvent(dragEvent("drop", dt));
	});
	await sleep(160);
}

const GROUP_TYPE = "application/x-musepi-group";
const BOT_TYPE = "application/x-musepi-bot";

const SCENARIOS = {
	"w452-room-drag-pin-mid": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const { view } = fixture([room("recent", "最近的组"), room("design", "Design Room")]);
			await mount(view, root);
			await sleep(300);
			const row = root.querySelector<HTMLElement>("[data-group-id='design']")!;
			const dt = transfer([GROUP_TYPE]);
			await act(async () => {
				row.dispatchEvent(dragEvent("dragstart", dt));
			});
			await sleep(120);
			const zone = root.querySelector<HTMLElement>("[data-bot-zone='tiles']")!;
			await act(async () => {
				zone.dispatchEvent(dragEvent("dragover", dt));
			});
			await sleep(180);
		},
		measure(body: ParentNode) {
			return {
				roomDraggable: body.querySelector("[data-group-id='design']")?.getAttribute("draggable"),
				tilesArmed: body.querySelector("[data-bot-zone='tiles']")?.classList.contains("gui-bot-tiles--armed"),
				tilesOver: body.querySelector("[data-bot-zone='tiles']")?.classList.contains("gui-bot-tiles--over"),
				groupGhost: body.querySelector("[data-group-ghost='design']") !== null,
				groupGhostFaces: body.querySelectorAll("[data-group-ghost='design'] .gui-bot-room-ghost-face").length,
				groupGhostName: body.querySelector("[data-group-ghost='design'] .gui-bot-tile-name")?.textContent ?? "",
				botGhost: body.querySelector("[data-bot-ghost]") !== null,
				sourceDragging: body
					.querySelector("[data-group-id='design']")
					?.classList.contains("gui-bot-row--dragging"),
				hiddenArmed: body.querySelector("[data-bot-zone='hidden']")?.classList.contains("gui-bot-drop-hidden--armed"),
				listArmed: body.querySelector("[data-bot-zone='list']")?.classList.contains("gui-bot-list--armed"),
			};
		},
		expect: {
			roomDraggable: "true",
			tilesArmed: true,
			tilesOver: true,
			groupGhost: true,
			groupGhostFaces: 2,
			groupGhostName: "Design Room",
			botGhost: false,
			sourceDragging: true,
			hiddenArmed: true,
			listArmed: false,
		},
	},
	"w452-room-drag-pinned-mid": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const { view } = fixture([
				room("recent", "最近的组"),
				room("design", "Design Room", { pinned: true }),
			]);
			await mount(view, root);
			await sleep(300);
			const row = root.querySelector<HTMLElement>("[data-group-id='design']")!;
			const dt = transfer([GROUP_TYPE]);
			await act(async () => {
				row.dispatchEvent(dragEvent("dragstart", dt));
			});
			await sleep(120);
			const zone = root.querySelector<HTMLElement>("[data-bot-zone='list']")!;
			await act(async () => {
				zone.dispatchEvent(dragEvent("dragover", dt));
			});
			await sleep(180);
		},
		measure(body: ParentNode) {
			return {
				roomOrder: [...body.querySelectorAll<HTMLElement>("[data-group-id]")].map(n => n.dataset.groupId),
				listArmed: body.querySelector("[data-bot-zone='list']")?.classList.contains("gui-bot-list--armed"),
				listOver: body.querySelector("[data-bot-zone='list']")?.classList.contains("gui-bot-list--over"),
				tilesArmed: body.querySelector("[data-bot-zone='tiles']")?.classList.contains("gui-bot-tiles--armed"),
				tilesOver: body.querySelector("[data-bot-zone='tiles']")?.classList.contains("gui-bot-tiles--over"),
				hiddenArmed: body.querySelector("[data-bot-zone='hidden']")?.classList.contains("gui-bot-drop-hidden--armed"),
				sourceDragging: body
					.querySelector("[data-group-id='design']")
					?.classList.contains("gui-bot-row--dragging"),
			};
		},
		expect: {
			roomOrder: ["design", "recent"],
			listArmed: true,
			listOver: true,
			tilesArmed: false,
			tilesOver: false,
			hiddenArmed: true,
			sourceDragging: true,
		},
	},
	"w452-room-drag-hide-mid": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const { view } = fixture([room("recent", "最近的组"), room("design", "Design Room")]);
			await mount(view, root);
			await sleep(300);
			const row = root.querySelector<HTMLElement>("[data-group-id='design']")!;
			const dt = transfer([GROUP_TYPE]);
			await act(async () => {
				row.dispatchEvent(dragEvent("dragstart", dt));
			});
			await sleep(120);
			const zone = root.querySelector<HTMLElement>("[data-bot-zone='hidden']")!;
			await act(async () => {
				zone.dispatchEvent(dragEvent("dragover", dt));
			});
			await sleep(180);
		},
		measure(body: ParentNode) {
			const hiddenZone = body.querySelector<HTMLElement>("[data-bot-zone='hidden']");
			return {
				hiddenArmed: hiddenZone?.classList.contains("gui-bot-drop-hidden--armed"),
				hiddenOver: hiddenZone?.classList.contains("gui-bot-drop-hidden--over"),
				hiddenText: hiddenZone?.textContent?.trim() ?? "",
				tilesArmed: body.querySelector("[data-bot-zone='tiles']")?.classList.contains("gui-bot-tiles--armed"),
				listArmed: body.querySelector("[data-bot-zone='list']")?.classList.contains("gui-bot-list--armed"),
			};
		},
		expect: {
			hiddenArmed: true,
			hiddenOver: true,
			hiddenText: "拖到这里隐藏这个群聊",
			// An unpinned room could also be pinned, so the tile zone is armed
			// too — the same eligibility rule a bot row follows. It never arms
			// the list zone (that is only for an already-pinned row).
			tilesArmed: true,
			listArmed: false,
		},
	},
	"w452-room-pin-drop-result": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const { view, ctx } = fixture([room("recent", "最近的组"), room("design", "Design Room")]);
			(window as unknown as Record<string, unknown>).__w452 = ctx;
			await mount(view, root);
			await sleep(300);
			const row = root.querySelector<HTMLElement>("[data-group-id='design']")!;
			const zone = root.querySelector<HTMLElement>("[data-bot-zone='tiles']")!;
			await dragDrop(row, zone, [GROUP_TYPE]);
		},
		measure(body: ParentNode) {
			const ctx = (window as unknown as Record<string, { upserts: Array<Record<string, unknown>>; rooms: () => Room[] }>).__w452;
			return {
				roomOrder: [...body.querySelectorAll<HTMLElement>("[data-group-id]")].map(n => n.dataset.groupId),
				upsertCount: ctx.upserts.length,
				upsertPinned: ctx.upserts[0]?.pinned ?? null,
				upsertKeepsBulletin: ctx.upserts[0]?.bulletin ?? null,
				upsertKeepsTodos: Array.isArray(ctx.upserts[0]?.todos) ? (ctx.upserts[0]!.todos as unknown[]).length : 0,
				ghostGone: body.querySelector("[data-group-ghost]") === null,
				stillDraggable: body.querySelector("[data-group-id='design']")?.getAttribute("draggable"),
			};
		},
		expect: {
			roomOrder: ["design", "recent"],
			upsertCount: 1,
			upsertPinned: true,
			upsertKeepsBulletin: "Design Room 的约定",
			upsertKeepsTodos: 1,
			ghostGone: true,
			stillDraggable: "true",
		},
	},
	"w452-room-hidden-result": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const { view } = fixture([room("recent", "最近的组"), room("design", "Design Room")]);
			await mount(view, root);
			await sleep(300);
			const row = root.querySelector<HTMLElement>("[data-group-id='design']")!;
			const dt = transfer([GROUP_TYPE]);
			await act(async () => {
				row.dispatchEvent(dragEvent("dragstart", dt));
			});
			// W492: the hide zone appears only while the hideable drag is in flight.
			await sleep(120);
			const zone = root.querySelector<HTMLElement>("[data-bot-zone='hidden']")!;
			await act(async () => {
				zone.dispatchEvent(dragEvent("dragover", dt));
			});
			await sleep(120);
			await act(async () => {
				zone.dispatchEvent(dragEvent("drop", dt));
			});
			await sleep(80);
			await act(async () => {
				row.dispatchEvent(dragEvent("dragend", dt));
			});
			await sleep(160);
		},
		measure(body: ParentNode) {
			const hiddenZone = body.querySelector("[data-bot-zone='hidden']");
			return {
				roomsInList: [...body.querySelectorAll<HTMLElement>("[data-group-id]")].map(n => n.dataset.groupId),
				designGone: body.querySelector("[data-group-id='design']") === null,
				roomCount: body.querySelector(".gui-bot-rooms .gui-side-panel-count")?.textContent ?? "",
				// W492: the hide zone only exists during a hideable drag, so after
				// the drop ends the gesture it is gone rather than left unarmed.
				hiddenZoneGone: hiddenZone === null,
				hiddenZoneUnarmed: hiddenZone === null || !hiddenZone.classList.contains("gui-bot-drop-hidden--armed"),
			};
		},
		expect: {
			roomsInList: ["recent"],
			designGone: true,
			roomCount: "1",
			hiddenZoneGone: true,
			hiddenZoneUnarmed: true,
		},
	},
	"w452-room-menu-hide": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const { view } = fixture([room("design", "Design Room", { pinned: true }), room("recent", "最近的组")]);
			await mount(view, root);
			await sleep(300);
			const trigger = root.querySelector<HTMLElement>(
				"[data-group-id='design'] [data-group-action='more']",
			);
			if (trigger) {
				await act(async () => trigger.click());
				await sleep(300);
			}
		},
		measure(body: ParentNode) {
			return {
				menuOpen: body.querySelector("[data-group-action='menu-open']") !== null,
				pinText: body.querySelector("[data-group-action='menu-pin']")?.textContent ?? null,
				hideText: body.querySelector("[data-group-action='menu-hide']")?.textContent ?? null,
				hideTitle: body.querySelector("[data-group-action='menu-hide']")?.getAttribute("title") ?? null,
				hideAfterSeparator: (() => {
					const hide = body.querySelector("[data-group-action='menu-hide']");
					const del = body.querySelector("[data-group-action='menu-delete']");
					if (!hide || !del) return false;
					return (hide.compareDocumentPosition(del) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
				})(),
			};
		},
		expect: {
			menuOpen: true,
			pinText: "取消置顶",
			hideText: "从列表中隐藏",
			hideTitle: "搜索仍然能找到它。",
			hideAfterSeparator: true,
		},
	},
	"w452-bot-drag-regression": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const { view } = fixture([room("recent", "最近的组")]);
			await mount(view, root);
			await sleep(300);
			const row = root.querySelector<HTMLElement>("[data-bot-id='a']")!;
			const dt = transfer([BOT_TYPE]);
			await act(async () => {
				row.dispatchEvent(dragEvent("dragstart", dt));
			});
			await sleep(120);
			const zone = root.querySelector<HTMLElement>("[data-bot-zone='tiles']")!;
			await act(async () => {
				zone.dispatchEvent(dragEvent("dragover", dt));
			});
			await sleep(180);
		},
		measure(body: ParentNode) {
			return {
				botGhost: body.querySelector("[data-bot-ghost='a']") !== null,
				groupGhost: body.querySelector("[data-group-ghost]") !== null,
				tilesArmed: body.querySelector("[data-bot-zone='tiles']")?.classList.contains("gui-bot-tiles--armed"),
				tilesOver: body.querySelector("[data-bot-zone='tiles']")?.classList.contains("gui-bot-tiles--over"),
				hiddenArmed: body.querySelector("[data-bot-zone='hidden']")?.classList.contains("gui-bot-drop-hidden--armed"),
				roomSourceNotDragging: body
					.querySelector("[data-group-id='recent']")
					?.classList.contains("gui-bot-row--dragging") === false,
			};
		},
		expect: {
			botGhost: true,
			groupGhost: false,
			tilesArmed: true,
			tilesOver: true,
			hiddenArmed: true,
			roomSourceNotDragging: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default SCENARIOS;
