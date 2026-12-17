import { describe, expect, it } from "bun:test";
import {
	ACTIVE_SESSION_KEY,
	ACTIVE_SESSION_LANE_KEY,
	clearPersistedActiveSession,
	driveBootRestore,
	initialDestinationForPersistedLane,
	parsePersistedLaneRole,
	readPersistedActiveLane,
	serializePersistedLaneRole,
	writePersistedLaneRole,
} from "../src/lib/boot-restore";

function memoryStorage(initial: Record<string, string> = {}): Storage {
	const data = new Map(Object.entries(initial));
	return {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => void data.set(key, String(value)),
		removeItem: (key: string) => void data.delete(key),
		clear: () => data.clear(),
		key: (index: number) => [...data.keys()][index] ?? null,
		get length() {
			return data.size;
		},
	} as Storage;
}

describe("persisted lane route beside the active session (W485)", () => {
	it("a stored bot/group role makes the cold-start destination the lane", () => {
		const bot = memoryStorage({
			[ACTIVE_SESSION_KEY]: "sess-bot",
			[ACTIVE_SESSION_LANE_KEY]: JSON.stringify({ id: "bot", name: "小研 copy", ownerId: "xiaoyan-copy" }),
		});
		expect(initialDestinationForPersistedLane(bot)).toBe("bot");
		expect(readPersistedActiveLane(bot)).toEqual({
			sessionId: "sess-bot",
			role: { id: "bot", name: "小研 copy", ownerId: "xiaoyan-copy" },
		});
		const room = memoryStorage({
			[ACTIVE_SESSION_KEY]: "sess-room",
			[ACTIVE_SESSION_LANE_KEY]: JSON.stringify({ id: "group", ownerId: "room-1", dm: true }),
		});
		expect(initialDestinationForPersistedLane(room)).toBe("bot");
		expect(readPersistedActiveLane(room)?.role).toEqual({ id: "group", ownerId: "room-1", dm: true });
	});

	it("no lane hint, a coder role, or a mismatched id keeps the sessions destination", () => {
		expect(initialDestinationForPersistedLane(null)).toBeNull();
		expect(initialDestinationForPersistedLane(memoryStorage())).toBeNull();
		expect(initialDestinationForPersistedLane(memoryStorage({ [ACTIVE_SESSION_KEY]: "sess-coder" }))).toBeNull();
		expect(
			initialDestinationForPersistedLane(
				memoryStorage({
					[ACTIVE_SESSION_KEY]: "sess-coder",
					[ACTIVE_SESSION_LANE_KEY]: JSON.stringify({ id: "coder" }),
				}),
			),
		).toBeNull();
		expect(
			initialDestinationForPersistedLane(
				memoryStorage({ [ACTIVE_SESSION_LANE_KEY]: JSON.stringify({ id: "bot", ownerId: "b" }) }),
			),
		).toBeNull();
		expect(
			initialDestinationForPersistedLane(
				memoryStorage({
					[ACTIVE_SESSION_KEY]: "sess-bot",
					[ACTIVE_SESSION_LANE_KEY]: "{not json",
				}),
			),
		).toBeNull();
	});

	it("serializes lane roles only and clears the hint for a coder selection", () => {
		expect(parsePersistedLaneRole("nonsense")).toBeNull();
		expect(parsePersistedLaneRole(JSON.stringify({ id: "coder" }))).toBeNull();
		expect(parsePersistedLaneRole(JSON.stringify({ id: "bot", name: "  " }))).toEqual({ id: "bot" });
		expect(serializePersistedLaneRole({ id: "coder" })).toBeNull();
		expect(serializePersistedLaneRole({ id: "bot", ownerId: "b", dm: false })).toBe(
			JSON.stringify({ id: "bot", ownerId: "b" }),
		);

		const storage = memoryStorage({
			[ACTIVE_SESSION_KEY]: "sess-bot",
			[ACTIVE_SESSION_LANE_KEY]: JSON.stringify({ id: "bot", ownerId: "b" }),
		});
		writePersistedLaneRole({ id: "coder" }, storage);
		expect(storage.getItem(ACTIVE_SESSION_LANE_KEY)).toBeNull();
		expect(initialDestinationForPersistedLane(storage)).toBeNull();
		writePersistedLaneRole({ id: "bot", name: "Alpha", ownerId: "a" }, storage);
		expect(initialDestinationForPersistedLane(storage)).toBe("bot");
		clearPersistedActiveSession(storage);
		expect(storage.getItem(ACTIVE_SESSION_KEY)).toBeNull();
		expect(storage.getItem(ACTIVE_SESSION_LANE_KEY)).toBeNull();
	});
});

describe("driveBootRestore (W485)", () => {
	it("starts both roster reads immediately and restores the lane once meta lands, without a 500ms tick", async () => {
		const calls: string[] = [];
		let metaLoaded = false;
		const requestedBeforeMeta: boolean[] = [];
		const actions: Array<[string, string | null]> = [];
		const rpc = {
			request: async (method: string) => {
				calls.push(method);
				requestedBeforeMeta.push(!metaLoaded);
				if (method === "bot.list") return [{ id: "xiaoyan", currentSessionId: "sess-bot" }];
				if (method === "group.list") return [];
				throw new Error(`unexpected ${method}`);
			},
		};
		let polls = 0;
		await driveBootRestore({
			rpc: rpc as never,
			persisted: "sess-bot",
			meta: () => ({ rows: new Map(), loaded: metaLoaded }),
			onAction: (action, ownerId) => actions.push([action, ownerId]),
			// Each wait represents one poll; meta "arrives" after the first wait,
			// so the whole decision must take 2 polls, never a 500ms sleep.
			sleep: async () => {
				polls += 1;
				for (let i = 0; i < 6; i++) await Promise.resolve();
				metaLoaded = true;
			},
			now: () => polls * 25,
			pollMs: 25,
			timeoutMs: 5_000,
		});
		expect(calls.sort()).toEqual(["bot.list", "group.list"]);
		// Both reads were issued before the meta table had loaded at all.
		expect(requestedBeforeMeta).toEqual([true, true]);
		expect(actions).toEqual([["restore-bot", "xiaoyan"]]);
		expect(polls).toBe(1);
	});

	it("restores a lane session even when the loaded meta table is empty", async () => {
		const actions: Array<[string, string | null]> = [];
		const rpc = {
			request: async (method: string) =>
				method === "bot.list" ? [{ id: "xiaoyan", parts: ["old-part", "sess-archived"] }] : [],
		};
		await driveBootRestore({
			rpc: rpc as never,
			persisted: "sess-archived",
			meta: () => ({ rows: new Map(), loaded: true }),
			onAction: (action, ownerId) => actions.push([action, ownerId]),
			sleep: async () => {
				for (let i = 0; i < 6; i++) await Promise.resolve();
			},
		});
		expect(actions).toEqual([["restore-bot", "xiaoyan"]]);
	});

	it("restores a coder session from meta and a room from the group roster", async () => {
		const coder: Array<[string, string | null]> = [];
		await driveBootRestore({
			rpc: { request: async () => [] } as never,
			persisted: "sess-coder",
			meta: () => ({ rows: new Map([["sess-coder", {}]]), loaded: true }),
			onAction: (action, ownerId) => coder.push([action, ownerId]),
		});
		expect(coder).toEqual([["restore", null]]);

		const room: Array<[string, string | null]> = [];
		await driveBootRestore({
			rpc: {
				request: async (method: string) =>
					method === "bot.list" ? [] : [{ id: "design", sessionId: "sess-room" }],
			} as never,
			persisted: "sess-room",
			meta: () => ({ rows: new Map(), loaded: true }),
			onAction: (action, ownerId) => room.push([action, ownerId]),
		});
		expect(room).toEqual([["restore-group", "design"]]);
	});

	it("waits for every source to answer before clearing a stale id", async () => {
		const actions: Array<[string, string | null]> = [];
		let releaseGroup: ((value: unknown[]) => void) | undefined;
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.list") return [];
				if (method === "group.list") {
					return new Promise<unknown[]>(resolve => {
						releaseGroup = resolve;
					});
				}
				return [];
			},
		};
		let polls = 0;
		const run = driveBootRestore({
			rpc: rpc as never,
			persisted: "sess-gone",
			meta: () => ({ rows: new Map(), loaded: true }),
			onAction: (action, ownerId) => actions.push([action, ownerId]),
			sleep: async () => {
				polls += 1;
				for (let i = 0; i < 6; i++) await Promise.resolve();
			},
			now: () => polls * 25,
			timeoutMs: 5_000,
		});
		for (let i = 0; i < 6; i++) await Promise.resolve();
		// The bot roster already answered "absent", but the group roster has not:
		// a slow (or failed) read must never erase a live room id.
		expect(actions).toEqual([]);
		releaseGroup?.([]);
		await run;
		expect(actions).toEqual([["clear", null]]);
	});

	it("retries a failed roster read instead of treating it as absent", async () => {
		let botAttempts = 0;
		const actions: Array<[string, string | null]> = [];
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.list") {
					botAttempts += 1;
					if (botAttempts === 1) throw new Error("transient");
					return [{ id: "xiaoyan", currentSessionId: "sess-bot" }];
				}
				return [];
			},
		};
		let polls = 0;
		await driveBootRestore({
			rpc: rpc as never,
			persisted: "sess-bot",
			meta: () => ({ rows: new Map(), loaded: true }),
			onAction: (action, ownerId) => actions.push([action, ownerId]),
			sleep: async () => {
				polls += 1;
				for (let i = 0; i < 8; i++) await Promise.resolve();
			},
			now: () => polls * 500,
			retryMs: 500,
			timeoutMs: 5_000,
		});
		expect(botAttempts).toBe(2);
		expect(actions).toEqual([["restore-bot", "xiaoyan"]]);
	});

	it("stops without acting when a selection or cancellation supersedes the restore", async () => {
		const actions: Array<[string, string | null]> = [];
		let cancelled = false;
		await driveBootRestore({
			rpc: { request: async () => [] } as never,
			persisted: "sess-bot",
			meta: () => ({ rows: new Map(), loaded: false }),
			onAction: (action, ownerId) => actions.push([action, ownerId]),
			isCancelled: () => cancelled,
			sleep: async () => {
				cancelled = true;
			},
			now: () => 0,
			timeoutMs: 5_000,
		});
		expect(actions).toEqual([]);
	});
});
