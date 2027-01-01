import { describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBot } from "../../bots/store";
import { GroupService, type GroupServiceDeps } from "./group-service";

/** A temp agent dir seeded with the bots a room needs. */
function seeded(): string {
	const agentDir = mkdtempSync(join(tmpdir(), "groupsvc-"));
	for (const [id, name] of [
		["hagen", "Hagen"],
		["leo", "Leo"],
		["dan", "蛋总"],
	] as const) {
		writeBot({ id, name }, agentDir);
	}
	return agentDir;
}

function fakeDeps(overrides: Partial<GroupServiceDeps> = {}): GroupServiceDeps {
	return {
		groupSession: () => null,
		deleteSession: async () => {},
		...overrides,
	};
}

describe("GroupService", () => {
	it("lists a room with its members, their current names and its session", () => {
		const agentDir = seeded();
		const service = new GroupService(agentDir, fakeDeps({ groupSession: () => "session-1" }));
		service.upsert({ id: "design", name: "Design", memberIds: ["hagen", "leo"] });

		const [room] = service.list();
		// Member names are resolved at listing time: a bot renamed after the room
		// was written shows its new name without rewriting `group.json`.
		expect(room?.members).toEqual([
			{ id: "hagen", name: "Hagen" },
			{ id: "leo", name: "Leo" },
		]);
		expect(room?.sessionId).toBe("session-1");
		expect(room?.responder).toEqual({ kind: "member", botId: "hagen" });
	});

	it("refuses a member that is not a bot, and a room with no members", () => {
		const service = new GroupService(seeded());
		expect(() => service.upsert({ id: "x", name: "X", memberIds: ["nobody"] })).toThrow(/unknown bot "nobody"/);
		expect(() => service.upsert({ id: "x", name: "X", memberIds: [] })).toThrow(/at least one member/);
	});

	it("refuses a responder pointing at a non-member", () => {
		const service = new GroupService(seeded());
		// The room would otherwise be ruled by someone who never speaks in it.
		expect(() =>
			service.upsert({ id: "x", name: "X", memberIds: ["hagen"], responder: { kind: "member", botId: "dan" } }),
		).toThrow(/not in the room/);
	});

	it("keeps member admins and refuses an admin outside the room", () => {
		const agentDir = seeded();
		const service = new GroupService(agentDir);
		service.upsert({ id: "x", name: "X", memberIds: ["hagen", "leo"], adminIds: ["leo", "leo"] });
		expect(service.get({ id: "x" })?.adminIds).toEqual(["leo"]);
		expect(() => service.upsert({ id: "y", name: "Y", memberIds: ["hagen"], adminIds: ["dan"] })).toThrow(
			/not in the room/,
		);
	});

	it("keeps a room goal and refuses a malformed one", () => {
		const agentDir = seeded();
		const service = new GroupService(agentDir);
		service.upsert({
			id: "x",
			name: "X",
			memberIds: ["hagen", "leo"],
			goal: { objective: "Ship it", status: "paused", byBotId: "hagen" },
		});
		expect(service.get({ id: "x" })?.goal).toMatchObject({
			objective: "Ship it",
			status: "paused",
			byBotId: "hagen",
		});
		expect(() => service.upsert({ id: "y", name: "Y", memberIds: ["hagen"], goal: { objective: "  " } })).toThrow(
			/goal objective/,
		);
		expect(() =>
			service.upsert({ id: "y", name: "Y", memberIds: ["hagen"], goal: { objective: "Ok", status: "bogus" } }),
		).toThrow(/goal status/);
		expect(() =>
			service.upsert({ id: "y", name: "Y", memberIds: ["hagen"], goal: { objective: "Ok", byBotId: "nobody" } }),
		).toThrow(/not a known bot/);
	});

	it("round-trips pinned and hidden flags, keeping the sibling flag through a read-modify-write", () => {
		const agentDir = seeded();
		const service = new GroupService(agentDir);
		service.upsert({
			id: "x",
			name: "X",
			memberIds: ["hagen", "leo"],
			pinned: true,
			hidden: true,
			bulletin: "约定",
		});
		// Both flags survive the whole-identity write on disk and in the list read.
		expect(service.get({ id: "x" })).toMatchObject({ pinned: true, hidden: true, bulletin: "约定" });
		expect(service.list()[0]).toMatchObject({ pinned: true, hidden: true });

		// Un-hiding a pinned room (the lane's hideRoom read-modify-write): the
		// whole record is sent back with hidden: false, so the explicit false must
		// clear hidden while pinned and the rest of the identity stay.
		const current = service.get({ id: "x" })!;
		service.upsert({ ...current, hidden: false });
		const shown = service.get({ id: "x" })!;
		expect(shown.pinned).toBe(true);
		expect(shown.hidden).toBeUndefined();
		expect(shown.bulletin).toBe("约定");
		expect(shown.memberIds).toEqual(["hagen", "leo"]);

		// Hiding again and un-pinning in one read-modify-write: the room stays
		// hidden while its pin clears, and the written JSON carries no pin key.
		service.upsert({ ...shown, hidden: true, pinned: false });
		const hiddenUnpinned = service.get({ id: "x" })!;
		expect(hiddenUnpinned.hidden).toBe(true);
		expect(hiddenUnpinned.pinned).toBeUndefined();
		expect(service.list()[0]?.hidden).toBe(true);

		// Whole-identity replace: omitting a flag clears it (a stale client never
		// keeps a flag it did not send).
		service.upsert({ id: "x", name: "X", memberIds: ["hagen", "leo"], pinned: true, hidden: true });
		service.upsert({ id: "x", name: "X", memberIds: ["hagen", "leo"] });
		expect(service.get({ id: "x" })?.pinned).toBeUndefined();
		expect(service.get({ id: "x" })?.hidden).toBeUndefined();
	});

	it("dedupes members so one bot cannot appear twice", () => {
		const agentDir = seeded();
		const service = new GroupService(agentDir);
		service.upsert({ id: "x", name: "X", memberIds: ["hagen", "hagen", "leo"] });
		expect(service.get({ id: "x" })?.memberIds).toEqual(["hagen", "leo"]);
	});

	it("routes deterministically without any decision service", async () => {
		const service = new GroupService(seeded());
		service.upsert({ id: "design", name: "Design", memberIds: ["hagen", "leo"] });
		expect(await service.route({ id: "design", text: "@Leo 看一下" })).toEqual({
			kind: "member",
			botId: "leo",
			reason: "mentioned",
		});
	});

	it("falls back when `auto` has no decider, and to the decider's pick when it has one", async () => {
		const agentDir = seeded();
		const silent = new GroupService(agentDir);
		silent.upsert({
			id: "auto",
			name: "Auto",
			memberIds: ["hagen", "leo"],
			responder: { kind: "auto", fallbackBotId: "leo" },
		});
		// No decider configured: the room still answers, via its fallback.
		expect(await silent.route({ id: "auto", text: "你怎么看" })).toEqual({
			kind: "member",
			botId: "leo",
			reason: "fallback",
		});

		const deciding = new GroupService(agentDir, fakeDeps({ decide: async () => "hagen" }));
		expect(await deciding.route({ id: "auto", text: "你怎么看" })).toEqual({
			kind: "member",
			botId: "hagen",
			reason: "mentioned",
		});
	});

	it("survives a decider that throws, and one that names a stranger", async () => {
		const agentDir = seeded();
		const room = {
			id: "auto",
			name: "Auto",
			memberIds: ["hagen", "leo"],
			responder: { kind: "auto" as const, fallbackBotId: "leo" },
		};
		for (const decide of [
			async () => {
				throw new Error("decider down");
			},
			async () => "stranger",
		]) {
			const service = new GroupService(agentDir, fakeDeps({ decide }));
			service.upsert(room);
			// Both are "no usable answer" to the room: fall back, do not stall.
			expect(await service.route({ id: "auto", text: "在吗" })).toEqual({
				kind: "member",
				botId: "leo",
				reason: "fallback",
			});
		}
	});

	it("tears down the room's session on delete, and reports an absent room", async () => {
		const agentDir = seeded();
		const deleted: string[] = [];
		const service = new GroupService(
			agentDir,
			fakeDeps({ groupSession: () => "session-9", deleteSession: async id => void deleted.push(id) }),
		);
		service.upsert({ id: "design", name: "Design", memberIds: ["hagen"] });

		expect(await service.delete({ id: "design" })).toEqual({ ok: true });
		expect(deleted).toEqual(["session-9"]);
		expect(service.get({ id: "design" })).toBeNull();
		// A row another window already removed is an answer, not an error.
		expect(await service.delete({ id: "design" })).toEqual({ ok: false });
	});
});

describe("GroupService direct rooms", () => {
	it("accepts a two-member room as a direct chat, and refuses any other size", () => {
		const service = new GroupService(seeded());
		service.upsert({ id: "dm", name: "Hagen ↔ Leo", memberIds: ["hagen", "leo"], dm: true });
		expect(service.get({ id: "dm" })?.dm).toBe(true);
		// A `dm` flag on three bots is a mislabelled group, not a two-person chat.
		expect(() => service.upsert({ id: "x", name: "X", memberIds: ["hagen", "leo", "dan"], dm: true })).toThrow(
			/exactly two members/,
		);
	});

	it("lists a direct room's resolved members so the UI can name the peer", () => {
		const service = new GroupService(seeded());
		service.upsert({ id: "dm", name: "Hagen ↔ Leo", memberIds: ["hagen", "leo"], dm: true });
		const [room] = service.list();
		expect(room?.dm).toBe(true);
		expect(room?.members.map(member => member.id)).toEqual(["hagen", "leo"]);
	});

	it("stores a direct room's members in one order whichever side starts it", () => {
		// The person's own message in a two-person room is answered by the room's
		// FIRST member, so the stored order is what decides the default responder.
		// Created from the other end, an initiator-ordered pair would answer with
		// "leo" here and "hagen" for the same chat started the other way round.
		const service = new GroupService(seeded());
		service.upsert({ id: "dm-rev", name: "Leo ↔ Hagen", memberIds: ["leo", "hagen"], dm: true });
		expect(service.get({ id: "dm-rev" })?.memberIds).toEqual(["hagen", "leo"]);
	});
});

describe("GroupService speaking state", () => {
	it("names the member currently answering, and clears it after the turn", async () => {
		const agentDir = seeded();
		// Assigned inside the turn below; TS cannot see through the closure, so
		// the type is declared with a no-op default rather than as possibly-null.
		let release: () => void = () => {};
		const service = new GroupService(agentDir, {
			groupSession: () => null,
			deleteSession: async () => {},
			roomSession: async () => "room-1",
			appendRoomMessage: async () => {},
			runMemberTurn: async ({ botId }) => {
				// Hold the turn open so the listing can observe the speaker.
				await new Promise<void>(resolve => {
					release = resolve;
				});
				return `${botId} spoke`;
			},
		});
		service.upsert({ id: "design", name: "Design", memberIds: ["hagen", "leo"] });

		const running = service.send({ id: "design", text: "@Leo 在吗" });
		// Give the turn a tick to start before reading the listing.
		await Bun.sleep(10);
		expect(service.list()[0]?.busyBotId).toBe("leo");

		release();
		await running;
		// Nobody is speaking once the round is over.
		expect(service.list()[0]?.busyBotId).toBeNull();
	});
});

describe("GroupService todos", () => {
	const seededRoom = () => {
		const agentDir = seeded();
		const service = new GroupService(agentDir, fakeDeps());
		service.upsert({ id: "design", name: "Design", memberIds: ["hagen", "leo"] });
		return { service, agentDir };
	};

	it("adds, checks, removes and clears the room's own list", () => {
		const { service } = seededRoom();
		const added = service.todo({ id: "design", action: "add", text: "  整理 r15  " });
		// Trimmed, and it is a room asset: the write lands in the room's own file.
		expect(added.todos).toHaveLength(1);
		expect(added.todos[0]?.text).toBe("整理 r15");
		const todoId = added.todos[0]!.id;
		expect(service.get({ id: "design" })?.todos?.[0]?.id).toBe(todoId);

		// Explicit `done`, not a toggle: two panels showing the same row must be
		// able to say what each of them saw.
		expect(service.todo({ id: "design", action: "check", todoId, done: true }).todos[0]?.done).toBe(true);
		expect(service.todo({ id: "design", action: "check", todoId, done: false }).todos[0]?.done).toBeUndefined();

		// Clearing drops completed items only: a bulk "delete everything" is not
		// a gesture a list this small needs.
		service.todo({ id: "design", action: "add", text: "second" });
		const second = service.get({ id: "design" })?.todos?.at(-1)?.id;
		service.todo({ id: "design", action: "check", todoId: second!, done: true });
		expect(service.todo({ id: "design", action: "clear" }).todos.map(t => t.text)).toEqual(["整理 r15"]);

		expect(service.todo({ id: "design", action: "remove", todoId }).todos).toEqual([]);
		// The members are untouched by any of it: the list is a sibling of the
		// room's identity, not a rewrite of it.
		expect(service.get({ id: "design" })?.memberIds).toEqual(["hagen", "leo"]);
	});

	it("refuses a blank item and an unknown action", () => {
		const { service } = seededRoom();
		expect(() => service.todo({ id: "design", action: "add", text: "   " })).toThrow(/text required/);
		expect(() => service.todo({ id: "design", action: "nope" })).toThrow(/action must be/);
		// Removing an item that is already gone is an answer, not an error: a
		// panel may act on a row another window removed first.
		expect(service.todo({ id: "design", action: "remove", todoId: "gone" }).todos).toEqual([]);
	});
});

describe("GroupService hold + goal runs", () => {
	it("an upsert round-trip keeps the room's to-dos (the settings pane writes whole)", () => {
		const agentDir = seeded();
		const service = new GroupService(agentDir, fakeDeps());
		service.upsert({ id: "design", name: "Design", memberIds: ["hagen", "leo"] });
		service.todo({ id: "design", action: "add", text: "整理 r15" });
		// The pane read-modify-writes the whole identity for a bulletin edit;
		// the list it read must survive the write intact.
		const current = service.get({ id: "design" })!;
		service.upsert({ ...current, bulletin: "只在工作日回" });
		expect(service.get({ id: "design" })?.todos?.map(todo => todo.text)).toEqual(["整理 r15"]);
		expect(service.get({ id: "design" })?.bulletin).toBe("只在工作日回");
	});

	it("a held room refuses send; resuming lets it through", async () => {
		const agentDir = seeded();
		const appended: string[] = [];
		const service = new GroupService(
			agentDir,
			fakeDeps({
				roomSession: async () => "room-session",
				runMemberTurn: async () => "收到",
				appendRoomMessage: async (_id, message) => {
					appended.push(message.text);
				},
			}),
		);
		service.upsert({ id: "design", name: "Design", memberIds: ["hagen", "leo"], hold: true });
		await expect(service.send({ id: "design", text: "在吗" })).rejects.toThrow(/held/);
		expect(appended).toEqual([]);
		const current = service.get({ id: "design" })!;
		service.upsert({ ...current, hold: false });
		const result = await service.send({ id: "design", text: "在吗" });
		expect(result.spoke).toHaveLength(1);
	});

	it("sanitizes images and allows image-only group.send", async () => {
		const agentDir = seeded();
		const appended: Array<{ text: string; images?: unknown[] }> = [];
		const turned: Array<{ text: string; images?: unknown[] }> = [];
		const service = new GroupService(
			agentDir,
			fakeDeps({
				roomSession: async () => "room-session",
				runMemberTurn: async input => {
					turned.push({ text: input.text, images: input.images });
					return "收到图";
				},
				appendRoomMessage: async (_id, message) => {
					appended.push({ text: message.text, images: message.images });
				},
			}),
		);
		service.upsert({ id: "design", name: "Design", memberIds: ["hagen", "leo"] });
		await expect(
			service.send({ id: "design", text: "  ", images: [{ type: "image", data: "", mimeType: "image/png" }] }),
		).rejects.toThrow(/text or images required/);
		const valid = { type: "image" as const, data: "aGVsbG8=", mimeType: "image/png" };
		const result = await service.send({
			id: "design",
			text: "",
			images: [valid, { type: "text", text: "skip" }, { type: "image", data: "x", mimeType: "" }],
		});
		expect(result.spoke).toHaveLength(1);
		expect(appended[0]).toEqual({ text: "", images: [valid] });
		expect(turned).toEqual([{ text: "", images: [valid] }]);
	});

	it("an active-goal upsert starts a run and kicks the loop; done closes it", () => {
		const kicks: string[] = [];
		const service = new GroupService(
			seeded(),
			fakeDeps({
				kickGoalRun: groupId => {
					kicks.push(groupId);
				},
			}),
		);
		service.upsert({
			id: "design",
			name: "Design",
			memberIds: ["hagen", "leo"],
			goal: { objective: "上线", status: "active" },
		});
		const room = service.get({ id: "design" });
		expect(room?.goalRun).toMatchObject({ status: "working", coordinatorBotId: "hagen", turnCount: 0 });
		expect(kicks).toEqual(["design"]);
		// The run record is daemon-owned: a stale client copy in the next
		// whole-record write must not rewind it — progress survives a rename.
		service.upsert({
			...service.get({ id: "design" })!,
			name: "Design2",
			goalRun: { ...room!.goalRun!, turnCount: 99 },
		});
		expect(service.get({ id: "design" })?.goalRun?.turnCount).toBe(0);
		// Done closes the run and stops kicking.
		kicks.length = 0;
		const current = service.get({ id: "design" })!;
		service.upsert({ ...current, goal: { ...current.goal!, status: "done" } });
		expect(service.get({ id: "design" })?.goalRun?.status).toBe("done");
		expect(kicks).toEqual([]);
	});

	it("delete delegates to the host whole-footprint scrub when supplied (#W270)", async () => {
		const agentDir = seeded();
		const scrubbed: string[] = [];
		const tornDown: string[] = [];
		const service = new GroupService(
			agentDir,
			fakeDeps({
				groupSession: () => "room-session-1",
				deleteSession: async sessionId => {
					tornDown.push(sessionId);
				},
				deleteGroupEverywhere: async groupId => {
					scrubbed.push(groupId);
					return { name: "Design" };
				},
			}),
		);
		service.upsert({ id: "design", name: "Design", memberIds: ["hagen", "leo"] });
		expect(await service.delete({ id: "design" })).toEqual({ ok: true });
		expect(scrubbed).toEqual(["design"]);
		// The host owns session teardown too: the fallback must not also run.
		expect(tornDown).toEqual([]);
	});

	it("delete falls back to single-session teardown and notifies (#W270)", async () => {
		const agentDir = seeded();
		const tornDown: string[] = [];
		let notified = 0;
		const service = new GroupService(
			agentDir,
			fakeDeps({
				groupSession: () => "room-session-1",
				deleteSession: async sessionId => {
					tornDown.push(sessionId);
				},
				onChanged: () => {
					notified += 1;
				},
			}),
		);
		service.upsert({ id: "design", name: "Design", memberIds: ["hagen", "leo"] });
		expect(await service.delete({ id: "design" })).toEqual({ ok: true });
		expect(tornDown).toEqual(["room-session-1"]);
		expect(notified).toBe(1);
		expect(service.get({ id: "design" })).toBeNull();
		expect(await service.delete({ id: "design" })).toEqual({ ok: false });
	});
});
