import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { t } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import BotLanePanel, { dropRoomHiddenChange, dropRoomPinChange } from "../src/plugins/bot-lane/panel";
import { hideRoom, pinRoom } from "../src/plugins/bot-lane/room-flags";

/**
 * Rooms share the bot lane's placement gestures (#W452).
 *
 * A room row is draggable like a bot row: the tile/pinned zone owns
 * `pinned = true`, the list zone owns `pinned = false`, and the hidden zone
 * owns `hidden = true`. The persistent write is a read-modify-write over
 * `group.upsert` (a room has no flags route), so every flag toggle must keep
 * the sibling flag and the rest of the room identity — responder, bulletin,
 * todos, goal. The menu mirrors the same verbs: pin/unpin and hide/unhide;
 * a hidden room leaves the plain list and the search still finds it, exactly
 * like a hidden bot.
 */

type Room = {
	id: string;
	name: string;
	memberIds: string[];
	members?: Array<{ id: string; name: string }>;
	pinned?: boolean;
	hidden?: boolean;
	responder?: { kind: "member"; botId: string } | { kind: "everyone" } | { kind: "mentions" };
	bulletin?: string;
	todos?: Array<{ id: string; text: string; done: boolean }>;
	goal?: { objective: string; status: "active" | "paused" | "done" };
	dm?: boolean;
	sessionId?: string | null;
	activity?: { text: string; working: boolean; updatedAt: number } | null;
};

const mounted = new Set<Root>();

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(10);
	});
}

async function click(element: HTMLElement): Promise<void> {
	await act(async () => element.click());
	await flush();
}

async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
	const propsKey = Object.keys(input).find(key => key.startsWith("__reactProps$"));
	if (!propsKey) throw new Error("input has no React props");
	const props = (input as unknown as Record<string, { onChange?: (e: { target: Element }) => void }>)[propsKey];
	if (!props?.onChange) throw new Error("input has no React onChange");
	Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(input, value);
	await act(async () => props.onChange!({ target: input }));
	await flush();
}

function clone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

/** In-memory daemon: `group.get` returns the full identity, `group.upsert`
 *  replaces the record (with explicit false clearing a boolean, like the
 *  daemon), and `group.list` projects members for the panel's row. */
function createDaemon(
	rooms: Room[],
	bots: Array<Record<string, unknown>> = [
		{ id: "a", name: "Alice" },
		{ id: "b", name: "Bob" },
	],
) {
	let stored = rooms.map(room => clone(room));
	const calls: Array<{ method: string; params: unknown }> = [];
	const rpc = {
		request: async (method: string, params: Record<string, unknown> = {}) => {
			calls.push({ method, params: clone(params) });
			if (method === "bot.list") return bots;
			if (method === "group.list") {
				return stored.map(room => ({
					...clone(room),
					members: room.memberIds.map(id => ({ id, name: bots.find(bot => bot.id === id)?.name ?? id })),
					sessionId: room.sessionId ?? null,
					activity: room.activity ?? null,
				}));
			}
			if (method === "group.get") return clone(stored.find(room => room.id === params.id) ?? null);
			if (method === "group.upsert") {
				const next = params as Room & { hidden?: boolean; pinned?: boolean };
				stored = stored.map(room => (room.id === next.id ? { ...room, ...clone(next) } : room));
				return { ok: true };
			}
			return { ok: true };
		},
	};
	return {
		rpc,
		calls,
		upserts: () =>
			calls.filter(call => call.method === "group.upsert").map(call => call.params as Record<string, unknown>),
		rooms: () => clone(stored),
	};
}

function room(id: string, name: string, overrides: Partial<Room> = {}): Room {
	return {
		id,
		name,
		memberIds: ["a", "b"],
		responder: { kind: "member", botId: "a" },
		bulletin: `${name} 的约定`,
		todos: [{ id: `${id}-todo`, text: `${name} 的待办`, done: false }],
		...overrides,
	};
}

async function mountPanel(rpc: unknown) {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => {
		root.render(<BotLanePanel rpc={rpc as never} />);
	});
	await flush();
	return { container, root };
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

/** A `DataTransfer` stand-in for happy-dom's DragEvent (see bot-lane-plugin). */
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

function drag(type: string, dataTransfer: DataTransfer): Event {
	const event = new Event(type, { bubbles: true, cancelable: true });
	Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
	return event;
}

const GROUP = ["application/x-musepi-group"];

describe("room placement helpers (W452)", () => {
	it("pins via the tile zone and unpins via the list zone only when the flag would change", () => {
		expect(dropRoomPinChange("tiles", { pinned: false })).toBe(true);
		expect(dropRoomPinChange("tiles", { pinned: undefined })).toBe(true);
		expect(dropRoomPinChange("tiles", { pinned: true })).toBeNull();
		expect(dropRoomPinChange("list", { pinned: true })).toBe(false);
		expect(dropRoomPinChange("list", { pinned: false })).toBeNull();
		expect(dropRoomPinChange("list", { pinned: undefined })).toBeNull();
	});

	it("hidden zone accepts a visible room and refuses an already hidden one", () => {
		expect(dropRoomHiddenChange({})).toBe(true);
		expect(dropRoomHiddenChange({ hidden: false })).toBe(true);
		expect(dropRoomHiddenChange({ hidden: true })).toBeNull();
	});

	it("hideRoom reads the whole room, toggles only hidden, and preserves pinned + the rest of the identity", async () => {
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const rpc = {
			request: async (method: string, params: Record<string, unknown>) => {
				calls.push({ method, params });
				if (method === "group.get") {
					return {
						id: "design",
						name: "Design Room",
						memberIds: ["a", "b"],
						pinned: true,
						responder: { kind: "member", botId: "a" },
						bulletin: "先对齐再动手",
						todos: [{ id: "t1", text: "画图标", done: false }],
						goal: { objective: "发布这周的版本", status: "active" },
					};
				}
				return { ok: true };
			},
		};
		await hideRoom(rpc as never, "design", true);
		expect(calls.map(call => call.method)).toEqual(["group.get", "group.upsert"]);
		const hide = calls[1]!.params;
		expect(hide.hidden).toBe(true);
		// The sibling flag and every identity field survive the whole-record write.
		expect(hide.pinned).toBe(true);
		expect(hide.responder).toEqual({ kind: "member", botId: "a" });
		expect(hide.bulletin).toBe("先对齐再动手");
		expect(hide.todos).toHaveLength(1);
		expect(hide.goal).toEqual({ objective: "发布这周的版本", status: "active" });

		// Un-hiding explicitly sends false — dropping it would leave the flag set.
		await hideRoom(rpc as never, "design", false);
		const show = calls[3]!.params;
		expect(show.hidden).toBe(false);
		expect(show.pinned).toBe(true);
	});

	it("pinRoom preserves hidden when pinning/unpinning a hidden room", async () => {
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const rpc = {
			request: async (method: string, params: Record<string, unknown>) => {
				calls.push({ method, params });
				if (method === "group.get") {
					return {
						id: "design",
						name: "Design Room",
						memberIds: ["a", "b"],
						pinned: true,
						hidden: true,
						bulletin: "约定",
					};
				}
				return { ok: true };
			},
		};
		await pinRoom(rpc as never, "design", false);
		const sent = calls[1]!.params;
		expect(sent.pinned).toBe(false);
		expect(sent.hidden).toBe(true);
		expect(sent.bulletin).toBe("约定");
	});

	it("hideRoom refuses a room that is gone instead of inventing one", async () => {
		const writes: string[] = [];
		const rpc = {
			request: async (method: string) => {
				writes.push(method);
				return method === "group.get" ? null : { ok: true };
			},
		};
		await expect(hideRoom(rpc as never, "gone", true)).rejects.toThrow();
		expect(writes).toEqual(["group.get"]);
	});
});

describe("room row drag placement (W452)", () => {
	it("drags an unpinned room to the pinned zone (armed, over, ghost), pins it, then drags it back to the list to unpin", async () => {
		const daemon = createDaemon([room("recent", "最近的组"), room("design", "Design Room")]);
		const { container } = await mountPanel(daemon.rpc);
		const tiles = container.querySelector<HTMLElement>("[data-bot-zone='tiles']")!;
		const listZone = container.querySelector<HTMLElement>("[data-bot-zone='list']")!;
		const row = container.querySelector<HTMLElement>("[data-group-id='design']")!;
		expect(row.getAttribute("draggable")).toBe("true");
		expect(row.getAttribute("data-group-face")).toBeNull();
		expect(container.querySelector("[data-group-face='design']") !== null).toBe(true);

		// Drag design up: the pinned zone arms, an over highlights, and the ghost
		// is a room preview (member faces + name) rather than a bot tile.
		const into = transfer(GROUP);
		await act(async () => row.dispatchEvent(drag("dragstart", into)));
		await flush(2);
		expect(row.classList.contains("gui-bot-row--dragging")).toBe(true);
		expect(tiles.classList.contains("gui-bot-tiles--armed")).toBe(true);
		expect(container.querySelector("[data-group-ghost='design']") !== null).toBe(true);
		expect(container.querySelector("[data-bot-ghost]") === null).toBe(true);
		await act(async () => tiles.dispatchEvent(drag("dragover", into)));
		await flush(2);
		expect(tiles.classList.contains("gui-bot-tiles--over")).toBe(true);
		await act(async () => tiles.dispatchEvent(drag("drop", into)));
		await flush(4);

		expect(daemon.upserts()).toHaveLength(1);
		expect(daemon.upserts()[0]).toMatchObject({ id: "design", pinned: true });
		// Read-modify-write: the room's responder, bulletin and todos survive.
		expect(daemon.upserts()[0]!.responder).toEqual({ kind: "member", botId: "a" });
		expect(daemon.upserts()[0]!.bulletin).toBe("Design Room 的约定");
		expect(daemon.upserts()[0]!.todos).toHaveLength(1);
		expect(daemon.calls.filter(call => call.method === "group.get")).toHaveLength(1);
		// The pinned room now lives in the top pinned tile zone (ahead of the unpinned list).
		const roomOrder = () =>
			[...container.querySelectorAll<HTMLElement>("[data-group-id]")].map(node => node.dataset.groupId);
		expect(roomOrder()).toEqual(["design", "recent"]);
		const pinnedTile = container.querySelector<HTMLElement>("[data-group-id='design'][data-group-tile='pinned']")!;
		expect(pinnedTile !== null).toBe(true);
		expect(container.querySelector("[data-group-ghost]") === null).toBe(true);

		// Drag the pinned room tile down to the list zone: it arms for an unpin and
		// dropping writes pinned: false, preserving the identity again.
		const out = transfer(GROUP);
		await act(async () => pinnedTile.dispatchEvent(drag("dragstart", out)));
		await flush(2);
		expect(listZone.classList.contains("gui-bot-list--armed")).toBe(true);
		expect(tiles.classList.contains("gui-bot-tiles--armed")).toBe(false);
		await act(async () => listZone.dispatchEvent(drag("drop", out)));
		await flush(4);
		expect(daemon.upserts()).toHaveLength(2);
		expect(daemon.upserts()[1]).toMatchObject({ id: "design", pinned: false, bulletin: "Design Room 的约定" });
		expect(daemon.rooms().find(entry => entry.id === "design")?.pinned).toBe(false);
		expect(roomOrder()).toEqual(["recent", "design"]);
	});

	it("pinned first in the daemon already: dragging it to the list unpins it without touching identity", async () => {
		const daemon = createDaemon([
			room("design", "Design Room", { pinned: true, hidden: true }),
			room("recent", "最近的组"),
		]);
		const { container } = await mountPanel(daemon.rpc);
		// Hidden room: not in the plain list until searched.
		expect(container.querySelector("[data-group-id='design']") === null).toBe(true);
		const search = container.querySelector<HTMLInputElement>(".gui-bot-lane-search input")!;
		await typeInto(search, "Design");
		const row = container.querySelector<HTMLElement>("[data-group-id='design']")!;
		expect(row !== null).toBe(true);
		const listZone = container.querySelector<HTMLElement>("[data-bot-zone='list']")!;
		const out = transfer(GROUP);
		await act(async () => row.dispatchEvent(drag("dragstart", out)));
		await flush(2);
		// An already hidden room cannot be hidden again: no hide zone appears.
		expect(container.querySelector("[data-bot-zone='hidden']") === null).toBe(true);
		await act(async () => listZone.dispatchEvent(drag("drop", out)));
		await flush(4);
		const sent = daemon.upserts()[0]!;
		expect(sent).toMatchObject({ id: "design", pinned: false, hidden: true });
		expect(sent.bulletin).toBe("Design Room 的约定");
	});

	it("dragging a room surfaces the hidden zone armed with the room label, hides the room, and search finds it again", async () => {
		const daemon = createDaemon([room("design", "Design Room"), room("other", "别的组")]);
		const { container } = await mountPanel(daemon.rpc);
		// At rest the zone is not rendered at all (#W492): the list runs to the
		// panel foot, with no hide bar or placeholder.
		expect(container.querySelector("[data-bot-zone='hidden']") === null).toBe(true);
		const row = container.querySelector<HTMLElement>("[data-group-id='design']")!;
		const into = transfer(GROUP);
		await act(async () => row.dispatchEvent(drag("dragstart", into)));
		await flush(2);
		// A hideable room is in flight: the zone appears armed with the room label.
		const hiddenZone = container.querySelector<HTMLElement>("[data-bot-zone='hidden']");
		expect(hiddenZone !== null).toBe(true);
		expect(hiddenZone!.classList.contains("gui-bot-drop-hidden--armed")).toBe(true);
		expect(hiddenZone!.closest(".gui-side-panel-scroll") === null).toBe(true);
		expect(hiddenZone!.textContent?.trim()).toBe(t("agents.groupsDropToHide"));
		// The list zone does not arm for an unpinned room drag (nothing to unpin).
		expect(container.querySelector("[data-bot-zone='list']")?.classList.contains("gui-bot-list--armed")).toBe(false);
		await act(async () => hiddenZone!.dispatchEvent(drag("dragover", into)));
		await flush(2);
		expect(hiddenZone!.classList.contains("gui-bot-drop-hidden--over")).toBe(true);
		await act(async () => hiddenZone!.dispatchEvent(drag("drop", into)));
		await flush(4);
		expect(daemon.upserts()).toHaveLength(1);
		expect(daemon.upserts()[0]).toMatchObject({ id: "design", hidden: true });
		expect(daemon.upserts()[0]!.bulletin).toBe("Design Room 的约定");
		expect(daemon.upserts()[0]!.todos).toHaveLength(1);
		// Left the plain list at once; the other room stays.
		expect(container.querySelector("[data-group-id='design']") === null).toBe(true);
		expect(container.querySelector("[data-group-id='other']") !== null).toBe(true);
		await act(async () => row.dispatchEvent(drag("dragend", into)));
		await flush(4);
		// The gesture ended: the hide zone is gone again.
		expect(container.querySelector("[data-bot-zone='hidden']") === null).toBe(true);

		// Search finds the hidden room (bot rule), and its menu offers the way
		// back: "在列表中显示".
		const search = container.querySelector<HTMLInputElement>(".gui-bot-lane-search input")!;
		await typeInto(search, "Design");
		const found = container.querySelector<HTMLElement>("[data-group-id='design']")!;
		expect(found !== null).toBe(true);
		await click(found.querySelector<HTMLElement>("[data-group-action='more']")!);
		await flush(4);
		const unhide = document.querySelector<HTMLElement>("[data-group-action='menu-hide']")!;
		expect(unhide !== null).toBe(true);
		expect(unhide.textContent?.trim()).toBe(t("agents.botsUnhide"));
		await click(unhide);
		await flush(4);
		expect(daemon.upserts()).toHaveLength(2);
		expect(daemon.upserts()[1]).toMatchObject({ id: "design", hidden: false });
		expect(daemon.upserts()[1]!.bulletin).toBe("Design Room 的约定");
		// Shown again even after the search is cleared.
		await typeInto(search, "");
		expect(container.querySelector("[data-group-id='design']") !== null).toBe(true);
	});
});

describe("room menu placement verbs (W452)", () => {
	it("offers pin/unpin and hide alongside open/settings/delete, and pins via the same whole-identity write", async () => {
		const daemon = createDaemon([room("design", "Design Room")]);
		const { container } = await mountPanel(daemon.rpc);
		await click(container.querySelector<HTMLElement>("[data-group-id='design'] [data-group-action='more']")!);
		await flush(4);
		const pin = document.querySelector<HTMLElement>("[data-group-action='menu-pin']")!;
		expect(pin.textContent?.trim()).toBe(t("agents.botsPin"));
		const hide = document.querySelector<HTMLElement>("[data-group-action='menu-hide']")!;
		expect(hide !== null).toBe(true);
		expect(hide.textContent?.trim()).toBe(t("agents.groupsHide"));
		expect(hide.getAttribute("title")).toBe(t("agents.groupsHideHint"));
		await click(pin);
		await flush(4);
		expect(daemon.upserts()[0]).toMatchObject({ id: "design", pinned: true, bulletin: "Design Room 的约定" });
		// Open menu again on the pinned tile (contextmenu): the pin verb flipped to 取消置顶, hide still there.
		const pinnedTile = container.querySelector<HTMLElement>("[data-group-id='design'][data-group-tile='pinned']")!;
		expect(pinnedTile !== null).toBe(true);
		await act(async () => {
			pinnedTile.dispatchEvent(
				new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }),
			);
		});
		await flush(4);
		expect(document.querySelector("[data-group-action='menu-pin']")?.textContent?.trim()).toBe(t("agents.botsUnpin"));
		expect(document.querySelector("[data-group-action='menu-hide']") !== null).toBe(true);
	});

	it("a hidden room is absent from the plain list, search finds it, and the menu shows 在列表中显示", async () => {
		const daemon = createDaemon([
			room("design", "Design Room", { hidden: true, pinned: true }),
			room("other", "别的组"),
		]);
		const { container } = await mountPanel(daemon.rpc);
		expect(container.querySelector("[data-group-id='design']") === null).toBe(true);
		expect(container.querySelector("[data-group-id='other']") !== null).toBe(true);
		// Green: a hidden bot is also absent at rest; the search box appears
		// because there is still a visible room.
		const search = container.querySelector<HTMLInputElement>(".gui-bot-lane-search input")!;
		await typeInto(search, "design");
		const tile = container.querySelector<HTMLElement>("[data-group-id='design'][data-group-tile='pinned']")!;
		expect(tile !== null).toBe(true);
		await act(async () => {
			tile.dispatchEvent(
				new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }),
			);
		});
		await flush(4);
		expect(document.querySelector("[data-group-action='menu-pin']")?.textContent?.trim()).toBe(t("agents.botsUnpin"));
		expect(document.querySelector("[data-group-action='menu-hide']")?.textContent?.trim()).toBe(
			t("agents.botsUnhide"),
		);
		await click(document.querySelector<HTMLElement>("[data-group-action='menu-hide']")!);
		await flush(4);
		expect(daemon.upserts()[0]).toMatchObject({ id: "design", hidden: false, pinned: true });
		await typeInto(search, "");
		expect(container.querySelector("[data-group-id='design']") !== null).toBe(true);
	});
});
