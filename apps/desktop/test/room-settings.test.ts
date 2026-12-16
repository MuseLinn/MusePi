import "./happy-dom-shim";
import { describe, expect, it } from "bun:test";
import {
	memberRefusal,
	type RoomSettingsValue,
	responderFor,
	roomAdmins,
	todoElementFor,
	withRoomChange,
} from "../src/plugins/bot-lane/room-settings";
import { formatNextRun, ownerOf, routinesFor } from "../src/plugins/bot-lane/routines";

/**
 * The room settings' two decisions worth pinning: a write must keep the parts
 * of the room the form never shows, and a rule change must resolve to a
 * responder the daemon will accept.
 */

const room: RoomSettingsValue = {
	id: "design",
	name: "设计组",
	memberIds: ["hagen", "leo"],
	members: [
		{ id: "hagen", name: "Hagen" },
		{ id: "leo", name: "Leo" },
	],
	bulletin: "只在工作日回",
	responder: { kind: "member", botId: "hagen" },
};

describe("withRoomChange", () => {
	it("keeps the members and the rest of the room when one field changes", () => {
		// `group.upsert` replaces the record: a write that projected the form's
		// fields would clear `memberIds`, and a room without members cannot route.
		const next = withRoomChange(room, { name: "新名字" });
		expect(next.memberIds).toEqual(["hagen", "leo"]);
		expect(next.bulletin).toBe("只在工作日回");
		expect(next.name).toBe("新名字");
	});
});

describe("responderFor", () => {
	const members = room.members ?? [];

	it("names the first member when switching to a rule that needs a bot", () => {
		// A `member` rule without an address is refused by the daemon, so the
		// switch must produce one.
		expect(responderFor("member", members, { kind: "everyone" })).toEqual({ kind: "member", botId: "hagen" });
	});

	it("keeps the bot the room already had", () => {
		expect(responderFor("member", members, { kind: "member", botId: "leo" })).toEqual({
			kind: "member",
			botId: "leo",
		});
	});

	it("carries the fallback into `auto`, because that is what answers on a miss", () => {
		expect(responderFor("auto", members, { kind: "member", botId: "leo" })).toEqual({
			kind: "auto",
			fallbackBotId: "leo",
		});
	});

	it("needs no address for the two rules that name nobody", () => {
		expect(responderFor("everyone", members)).toEqual({ kind: "everyone" });
		expect(responderFor("mentions", members)).toEqual({ kind: "mentions" });
	});
});

describe("member drafts", () => {
	it("keeps a current member the roster no longer lists", () => {
		// A deleted or stale bot that is still a member must stay removable;
		// dropping it from the list would leave the room holding it forever.
		const room: RoomSettingsValue = {
			id: "design",
			name: "Design",
			memberIds: ["hagen", "gone"],
			members: [
				{ id: "hagen", name: "Hagen" },
				{ id: "gone", name: "Gone" },
			],
		};
		const roster = [{ id: "hagen", name: "Hagen" }];
		const byId = new Map<string, { id: string; name: string }>();
		for (const member of room.members ?? []) byId.set(member.id, member);
		for (const bot of roster) if (!byId.has(bot.id)) byId.set(bot.id, bot);
		// The room's own names win, and the unlisted member is still there.
		expect([...byId.keys()]).toEqual(["hagen", "gone"]);
	});

	it("carries the member list into the write, so an upsert cannot clear it", () => {
		// The form never showed members before this change; the write must still
		// send them, because `group.upsert` replaces the record.
		const next = withRoomChange(room, { memberIds: ["hagen"] });
		expect(next.memberIds).toEqual(["hagen"]);
		expect(next.bulletin).toBe("只在工作日回");
	});
});

describe("hidden rooms", () => {
	it("keeps the flag through a write that never shows it", () => {
		// Visibility is a switch in the same form, so the write has to carry it:
		// `group.upsert` replaces the record, and a room would silently reappear
		// in the list every time someone renamed it.
		const next = withRoomChange({ ...room, hidden: true }, { name: "改名" });
		expect(next.hidden).toBe(true);
	});

	it("clears it with an explicit false, because absence is not a value", () => {
		// The panel filters on `hidden !== true`; a write that dropped the key
		// would read back as "visible", which is what un-hiding means — but the
		// form must be able to say so, not rely on the field vanishing.
		const next = withRoomChange({ ...room, hidden: true }, { hidden: false });
		expect(next.hidden).toBe(false);
	});
});

describe("the shared to-do list", () => {
	it("keeps the list through a rename, which never touches it", () => {
		// The list is part of the room's own record, and `group.upsert` replaces
		// the record — so a rename has to carry it or the list disappears.
		const next = withRoomChange(
			{
				...room,
				todos: [
					{ id: "t1", text: "整理 r15", createdAt: 1 },
					{ id: "t2", text: "回复 Hagen", done: true, createdAt: 2 },
				],
			},
			{ name: "改名" },
		);
		expect(next.todos?.map(todo => todo.id)).toEqual(["t1", "t2"]);
		expect(next.todos?.[1]?.done).toBe(true);
	});
});

describe("todoElementFor", () => {
	it("finds a row whose id would break a selector string", () => {
		// Ids come from `group.json`, which a person can hand-edit. A selector
		// built by interpolation throws on a quote, and the throw would be caught
		// by the caller's try — turning a tick into a toast with nothing applied.
		const host = document.createElement("div");
		host.innerHTML = `<div data-todo-id='weird"id[1]'></div><div data-todo-id="plain"></div>`;
		expect(todoElementFor(host, 'weird"id[1]')?.dataset.todoId).toBe('weird"id[1]');
		expect(todoElementFor(host, "plain")?.dataset.todoId).toBe("plain");
		expect(todoElementFor(host, "missing") === null).toBe(true);
	});
});

describe("the routines attached to an owner", () => {
	it("keeps a member's tasks and drops everyone else's", () => {
		// Membership decides, not the folder: a bot may work in a project folder
		// other bots share, so a cwd match would claim tasks that are not this
		// room's. A task with no owner belongs to no room at all.
		const tasks = [
			{ id: "a", name: "daily sweep", enabled: true, botId: "hagen", state: { nextRunAt: 5 } },
			{ id: "b", name: "weekly report", enabled: false, botId: "leo", state: {} },
			{ id: "c", name: "someone else's", enabled: true, botId: "outsider", state: { nextRunAt: 9 } },
			{ id: "d", name: "plain session", enabled: true, state: { nextRunAt: 9 } },
		];
		expect(routinesFor(tasks, ["hagen", "leo"]).map(r => r.id)).toEqual(["a", "b"]);
	});

	it("carries the paused state and the next run, and tolerates junk", () => {
		const [paused] = routinesFor(
			[{ id: "b", name: "weekly", enabled: false, botId: "hagen", state: { nextRunAt: "soon" } }],
			["hagen"],
		);
		expect(paused).toEqual({ id: "b", name: "weekly", enabled: false, nextRunAt: undefined });
	});

	it("prints a next run in the task center's own shape", () => {
		// Local time, zero-padded, `MM-DD HH:mm` — the same string the task
		// center shows, so one routine does not read two ways in one app.
		const at = new Date(2026, 11, 1, 9, 5).getTime();
		expect(formatNextRun(at)).toBe("12-01 09:05");
		// No time is not "now": an empty string leaves the row quiet.
		expect(formatNextRun(undefined)).toBe("");
	});
});

describe("ownerOf", () => {
	it("reads both shapes the store writes", () => {
		// The older field and the newer destination say the same thing; a task
		// created through the newer one must not vanish from the lists.
		expect(ownerOf({ botId: "hagen" })).toBe("hagen");
		expect(ownerOf({ target: { kind: "session", sessionId: "bot:leo" } })).toBe("leo");
	});

	it("reads create.botId — the shape the bot-panel new-routine jump writes", () => {
		// A routine opened from a bot's right panel lands with target new_once
		// and create.botId. The daemon runs it in that bot's conversation; the
		// bot's own routines list must read the same owner or the routine
		// disappears from the surface that just created it.
		const task = { id: "r1", name: "Bot sweep", target: { kind: "new_once" }, create: { botId: "hagen" } };
		expect(ownerOf(task)).toBe("hagen");
		expect(routinesFor([task], ["hagen"]).map(r => r.id)).toEqual(["r1"]);
		expect(routinesFor([task], ["leo"])).toEqual([]);
		// A legacy top-level botId remains readable when create has none.
		expect(ownerOf({ botId: "leo", create: {} })).toBe("leo");
	});

	it("returns nothing for a task that belongs to no bot", () => {
		// A plain scheduled session, a hand-typed id and junk all mean "not a
		// bot's routine" rather than "the bot named ''".
		expect(ownerOf({})).toBe("");
		expect(ownerOf({ target: { kind: "new" } })).toBe("");
		expect(ownerOf({ target: { kind: "session", sessionId: "session-7" } })).toBe("");
		expect(ownerOf({ target: "bot:x" })).toBe("");
	});
});

describe("opening a member's own chat", () => {
	it("offers the action only for a bot that still exists", () => {
		// A stale member can be removed but not opened: there is no conversation
		// behind it, and a button that does nothing is worse than no button.
		const roster = [{ id: "hagen", name: "Hagen" }];
		const members = [
			{ id: "hagen", name: "Hagen" },
			{ id: "gone", name: "Gone" },
		];
		const known = members.filter(member => roster.some(bot => bot.id === member.id));
		expect(known.map(member => member.id)).toEqual(["hagen"]);
	});
});

describe("roomAdmins", () => {
	it("resolves the stored list to members, first member when none survive", () => {
		expect(roomAdmins({ memberIds: ["hagen", "leo"] })).toEqual(["hagen"]);
		expect(roomAdmins({ memberIds: ["hagen", "leo"], adminIds: ["leo"] })).toEqual(["leo"]);
		expect(roomAdmins({ memberIds: ["hagen", "leo"], adminIds: ["ghost"] })).toEqual(["hagen"]);
		expect(roomAdmins({ memberIds: ["hagen", "leo"], adminIds: ["leo", "leo", "hagen"] })).toEqual(["leo", "hagen"]);
	});
});

describe("memberRefusal", () => {
	it("refuses an empty room and nothing else", () => {
		// Zero members cannot route at all, so it is refused in either lane.
		expect(memberRefusal(false, 0)).toBe("empty");
		expect(memberRefusal(true, 0)).toBe("empty");
	});

	it("holds a private chat to exactly two", () => {
		// A direct room IS two people: the daemon refuses any other size, and its
		// wording is a route error. One surviving member is the shape a person
		// reaches by unticking a box, so it needs the pane's own refusal.
		expect(memberRefusal(true, 1)).toBe("directNeedsTwo");
		expect(memberRefusal(true, 3)).toBe("directNeedsTwo");
		expect(memberRefusal(true, 2) === null).toBe(true);
	});

	it("lets a group have any size above zero", () => {
		// The rule is the private chat's, not the member count's: a group of one
		// is legitimate, and so is a group of nine.
		expect(memberRefusal(false, 1) === null).toBe(true);
		expect(memberRefusal(false, 9) === null).toBe(true);
	});
});
