/**
 * GroupService — 群聊房间的身份 CRUD 与路由，作为 L2 daemon 服务。
 *
 * 能力缝：
 * - 输入：`group.list` (`{}`)、`group.get` / `group.delete` (`{ id }`)、
 *   `group.upsert`（一个 `GroupIdentity` 形状的对象）、`group.route`
 *   (`{ id, text, picked? }`，返回这条消息该由谁回答）。
 * - 输出：`GroupListView[]`（身份 + 会话与活动）、`GroupIdentity | null`、
 *   `{ ok: true }` / `{ ok: boolean }`、`RouteResult`。
 * - 生命周期：无状态。`agentDir` 是宿主在调用时求值的 getter，服务自己什么都不缓存。
 *
 * `group.upsert` **整份替换**，与 `bot.upsert` 同一条规矩：调用方要改一个字段
 * 就先 `group.get` 读回整份再写。区别在于这里的 `memberIds` 是房间的实质——
 * 一个没有成员的房间没有意义，所以在校验处拒绝，而不是让它变成一个空壳。
 *
 * 成员必须**都是真实存在的 bot**：房间是「一组 bot 的共享时间线」，指向不存在的
 * bot 会让路由选中一个永远不会发言的人。校验在这里做，因为这里是唯一知道
 * `bots/` 目录的地方。
 */
import { getAgentDir } from "@musepi/pi-utils";
import type { ImageContent } from "@musepi/pi-wire";
import { type BotIdentity, listBots, readBot } from "../../bots/store";
import { type RoomTurnResult, runRoomTurn } from "../../groups/room-turn";
import { resolveAutoChoice, type RouteMember, routeMessage, type RouteResult } from "../../groups/routing";
import {
	deleteGroup,
	goalRunAfterWrite,
	type GroupGoalStatus,
	type GroupIdentity,
	type GroupTodo,
	invalidGroupIdMessage,
	isValidGroupId,
	listGroups,
	mutateGroupTodos,
	readGroup,
	responderOf,
	tasksFrom,
	todosFrom,
	writeGroup,
} from "../../groups/store";
import type { DaemonService } from "./types";

/** 宿主表面：房间活动与一轮触发。结构化的，服务因此可以单测。 */
export interface GroupServiceDeps {
	/** 这个房间的共享会话 id，没有就是 null。 */
	groupSession(groupId: string): string | null;
	/** 房间会话最后的活动，用于列表排序与预览。 */
	groupActivity?(groupId: string): { text: string; working: boolean; updatedAt: number } | null;
	/** 房间被删除时拆掉它的会话（journal、物化行、transcript）。 */
	deleteSession(sessionId: string): Promise<void>;
	/** Clear the room's scoped memory (`group:<id>`) on delete, best-effort.
	 *  Absent leaves the memory store behind like the identity-only fallback. */
	scrubGroupMemory?(groupId: string): Promise<void>;
	/** Whole-footprint group delete on the host (#W270): every part session,
	 *  routines delivering into them disabled, memory cleared, then the
	 *  record. Absent = identity-only fallback below (single-session
	 *  teardown), mirroring bot.delete's two shapes. */
	deleteGroupEverywhere?(groupId: string): Promise<{ name: string }>;
	/** Fired after a successful delete so other windows refresh their room
	 *  lists (the bots-changed ride reloads groups with the roster). */
	onChanged?(): void;
	/**
	 * 决策服务的答案：`auto` 规则问它「该谁答」。
	 *
	 * 缺席 = 没有决策服务，`auto` 直接走回落。返回值只被当作「成员 id 候选」，
	 * 不是成员就会被 {@link resolveAutoChoice} 换掉，所以实现方不需要自己校验。
	 */
	decide?(input: { group: GroupIdentity; members: RouteMember[]; text: string }): Promise<string | null>;
	/** 房间的共享会话；没有就建一条。 */
	roomSession?(groupId: string): Promise<string>;
	/** 让一个成员在自己的会话里跑一轮，返回它说的话。 */
	runMemberTurn?(input: {
		botId: string;
		groupId: string;
		roomSessionId: string;
		text: string;
		images?: ImageContent[];
		addressed?: "mentioned" | "picked" | "default" | "all";
	}): Promise<string | null>;
	/** 把一条消息写进房间时间线。 */
	appendRoomMessage?(
		roomSessionId: string,
		message: {
			speaker: { kind: "person" } | { kind: "bot"; botId: string };
			text: string;
			images?: ImageContent[];
		},
	): Promise<void>;
	/** Kick the autonomous goal loop after a write that left an active goal
	 *  with a working run (upsert, send). Absent = identity-only mode. */
	kickGoalRun?(groupId: string): void;
	/** Begin the room timeline's next part (archive current, mint a fresh one
	 *  under the same room, seed it with a handoff pack). Absent =
	 *  identity-only mode refuses `group.newPart`. */
	startGroupPart?(
		groupId: string,
	): Promise<{ ok: true; sessionId: string; archivedSessionId: string | null } | { ok: false; reason: string }>;
}

const IDENTITY_ONLY: GroupServiceDeps = {
	groupSession: () => null,
	deleteSession: async () => {},
};

function sanitizeGroupImages(raw: unknown): ImageContent[] {
	if (!Array.isArray(raw)) return [];
	const out: ImageContent[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const candidate = item as { type?: unknown; data?: unknown; mimeType?: unknown };
		if (candidate.type !== "image") continue;
		if (typeof candidate.data !== "string" || !candidate.data) continue;
		if (typeof candidate.mimeType !== "string" || !candidate.mimeType) continue;
		out.push({ type: "image", data: candidate.data, mimeType: candidate.mimeType });
	}
	return out;
}

/** 面板的一行：房间身份加上它现在的状态。 */
export interface GroupListView extends GroupIdentity {
	members: Array<Pick<BotIdentity, "id" | "name" | "avatar" | "color">>;
	sessionId: string | null;
	activity: { text: string; working: boolean; updatedAt: number } | null;
	/** 解析后的应答规则，界面上直接用它说「谁回答」，不用再算一遍。 */
	responder: ReturnType<typeof responderOf>;
	/** 此刻正在这个房间里发言的成员；`null` 表示没有人正在跑。 */
	busyBotId: string | null;
}

function assertGroupId(route: string, id: unknown): string {
	if (typeof id !== "string" || !isValidGroupId(id)) {
		throw new Error(`${route}: ${invalidGroupIdMessage(String(id))}`);
	}
	return id;
}

/** 把请求体整成房间身份，并拒绝任何会让房间不可用的形状。 */
function toUpsertIdentity(route: string, params: Record<string, unknown>, bots: readonly BotIdentity[]): GroupIdentity {
	const id = assertGroupId(route, params.id);
	if (typeof params.name !== "string" || !params.name.trim()) throw new Error(`${route}: name required`);
	if (!Array.isArray(params.memberIds)) throw new Error(`${route}: memberIds must be an array`);
	const memberIds: string[] = [];
	for (const raw of params.memberIds) {
		if (typeof raw !== "string") throw new Error(`${route}: every member id must be a string`);
		if (!bots.some(bot => bot.id === raw)) throw new Error(`${route}: unknown bot "${raw}"`);
		if (!memberIds.includes(raw)) memberIds.push(raw);
	}
	if (memberIds.length === 0) throw new Error(`${route}: a room needs at least one member`);
	const identity: GroupIdentity = { id, name: params.name.trim(), memberIds };
	if (params.adminIds !== undefined) {
		if (!Array.isArray(params.adminIds)) throw new Error(`${route}: adminIds must be an array`);
		const adminIds: string[] = [];
		for (const raw of params.adminIds) {
			if (typeof raw !== "string") throw new Error(`${route}: every admin id must be a string`);
			if (!memberIds.includes(raw)) throw new Error(`${route}: admin "${raw}" is not in the room`);
			if (!adminIds.includes(raw)) adminIds.push(raw);
		}
		if (adminIds.length > 0) identity.adminIds = adminIds;
	}
	if (params.responder !== undefined) {
		const responder = params.responder as GroupIdentity["responder"];
		if (!responder || typeof responder !== "object") throw new Error(`${route}: responder must be an object`);
		if (responder.kind === "member" && !memberIds.includes(responder.botId)) {
			throw new Error(`${route}: responder member "${responder.botId}" is not in the room`);
		}
		if (responder.kind === "auto" && responder.fallbackBotId && !memberIds.includes(responder.fallbackBotId)) {
			throw new Error(`${route}: fallback "${responder.fallbackBotId}" is not in the room`);
		}
		identity.responder = responder;
	}
	if (params.bulletin !== undefined) {
		if (typeof params.bulletin !== "string") throw new Error(`${route}: bulletin must be a string`);
		identity.bulletin = params.bulletin;
	}
	if (params.goal !== undefined && params.goal !== null) {
		const goal = params.goal as { objective?: unknown; status?: unknown; byBotId?: unknown; updatedAt?: unknown };
		if (typeof goal !== "object" || Array.isArray(goal)) throw new Error(`${route}: goal must be an object`);
		if (typeof goal.objective !== "string" || !goal.objective.trim()) {
			throw new Error(`${route}: goal objective must be a non-empty string`);
		}
		if (goal.status !== undefined && goal.status !== "active" && goal.status !== "paused" && goal.status !== "done") {
			throw new Error(`${route}: goal status must be active, paused or done`);
		}
		if (
			goal.byBotId !== undefined &&
			(typeof goal.byBotId !== "string" || !bots.some(bot => bot.id === goal.byBotId))
		) {
			throw new Error(`${route}: goal byBotId "${String(goal.byBotId)}" is not a known bot`);
		}
		identity.goal = {
			objective: goal.objective.trim().slice(0, 500),
			status: (goal.status as GroupGoalStatus | undefined) ?? "active",
			...(typeof goal.byBotId === "string" ? { byBotId: goal.byBotId } : {}),
			updatedAt: typeof goal.updatedAt === "number" && Number.isFinite(goal.updatedAt) ? goal.updatedAt : Date.now(),
		};
	}
	if (params.workspace !== undefined) {
		if (typeof params.workspace !== "string") throw new Error(`${route}: workspace must be a string`);
		identity.workspace = params.workspace;
	}
	// The shared to-do list round-trips through upsert: the settings pane
	// read-modify-writes the whole identity and expects the list it read to
	// survive a bulletin edit (dropping it here wiped the room's list on any
	// settings save). Parsed with the store's own reader — bad rows drop,
	// the list never refuses the write.
	if (params.todos !== undefined) {
		const todos = todosFrom(params.todos);
		if (todos.length > 0) identity.todos = todos;
	}
	// The task board round-trips the same way (the pane read-modify-writes
	// the whole identity; dropping it here would erase the board on save).
	if (params.tasks !== undefined) {
		const tasks = tasksFrom(params.tasks);
		if (tasks.length > 0) identity.tasks = tasks;
	}
	if (typeof params.hold === "boolean") identity.hold = params.hold;
	// goalRun is deliberately NOT taken from params: it is daemon-owned
	// loop state, and a stale client copy would rewind the turn count.
	// upsert() preserves the stored run and reconciles it with the goal.
	// Booleans are a whole-identity replace, so an explicit `false` must clear
	// them: the settings pane sends the identity it read, and a `hidden: false`
	// that got dropped would make un-hiding a room impossible.
	if (typeof params.pinned === "boolean") identity.pinned = params.pinned;
	if (typeof params.hidden === "boolean") identity.hidden = params.hidden;
	if (params.dm === true) {
		// A direct room is a room of exactly two; anything else would be a
		// mislabelled group, and the UI files it under a different heading.
		if (memberIds.length !== 2) throw new Error(`${route}: a direct room needs exactly two members`);
		identity.dm = true;
		// Sorted, and sorted HERE rather than at each caller: a two-person room
		// answers the person's own message with its FIRST member, so a room
		// created from the other end would otherwise name a different default
		// responder for the same conversation. The room id is already derived
		// from the sorted pair, so the order is the same fact as the id.
		identity.memberIds = [...memberIds].sort();
	}
	return identity;
}

export class GroupService implements DaemonService {
	readonly key = "groups";
	readonly routes = {
		"group.list": "list",
		"group.get": "get",
		"group.open": "open",
		"group.upsert": "upsert",
		"group.delete": "delete",
		"group.route": "route",
		"group.send": "send",
		"group.todo": "todo",
		"group.newPart": "newPart",
	} as const;

	readonly #agentDir: string | (() => string);
	readonly #deps: GroupServiceDeps;
	/** 每个房间此刻在发言的成员。进程内状态，与参考实现的 `groupSpeakers` 同形：
	 *  它描述的是「现在」，重启后自然归零，不该落盘。 */
	readonly #speakers = new Map<string, string>();

	constructor(agentDir: string | (() => string) = getAgentDir, deps: GroupServiceDeps = IDENTITY_ONLY) {
		this.#agentDir = agentDir;
		this.#deps = deps;
	}

	#dir(): string {
		return typeof this.#agentDir === "function" ? this.#agentDir() : this.#agentDir;
	}

	/** 房间 + 成员 + 活动，界面一行读得完。 */
	list(): GroupListView[] {
		const agentDir = this.#dir();
		const bots = listBots(agentDir);
		return listGroups(agentDir).map(group => ({
			...group,
			// Members are resolved at listing time: a bot renamed after the room
			// was made shows its new name without rewriting `group.json`.
			members: group.memberIds.flatMap(id => {
				const bot = bots.find(candidate => candidate.id === id);
				return bot
					? [
							{
								id: bot.id,
								name: bot.name,
								...(bot.avatar !== undefined ? { avatar: bot.avatar } : {}),
								...(bot.color !== undefined ? { color: bot.color } : {}),
							},
						]
					: [];
			}),
			responder: responderOf(group),
			sessionId: this.#deps.groupSession(group.id),
			activity: this.#deps.groupActivity?.(group.id) ?? null,
			busyBotId: this.#speakers.get(group.id) ?? null,
		}));
	}

	get(params: { id?: unknown } = {}): GroupIdentity | null {
		return readGroup(assertGroupId("group.get", params.id), this.#dir());
	}

	/** Open (or resume) the room's shared conversation idempotently (`group.open`). */
	async open(params: { groupId?: unknown; id?: unknown } = {}): Promise<{ sessionId: string }> {
		const groupId = assertGroupId("group.open", params.groupId ?? params.id);
		if (!this.#deps.roomSession) {
			throw new Error("group.open: session host unavailable");
		}
		return { sessionId: await this.#deps.roomSession(groupId) };
	}

	upsert(params: Record<string, unknown> = {}): { ok: true } {
		const agentDir = this.#dir();
		const identity = toUpsertIdentity("group.upsert", params, listBots(agentDir));
		// The goal run is daemon-owned loop state: carry the stored record
		// over (a stale client copy must never rewind it), then reconcile
		// it with the goal this write just set — start, pause, resume or
		// close, through the store's one transition table.
		const stored = readGroup(identity.id, agentDir);
		if (stored?.goalRun) identity.goalRun = stored.goalRun;
		// Conversation parts are machine-managed like the goal run: an upsert
		// that never mentioned them must not reset the room's current part.
		if (stored?.currentSessionId !== undefined) identity.currentSessionId = stored.currentSessionId;
		if (stored?.parts !== undefined) identity.parts = stored.parts;
		const adjusted = goalRunAfterWrite(identity);
		writeGroup(adjusted, agentDir);
		if (adjusted.goal?.status === "active" && adjusted.goalRun?.status === "working") {
			this.#deps.kickGoalRun?.(adjusted.id);
		}
		return { ok: true };
	}

	/** Begin the room timeline's next part (`group.newPart`): archive the
	 *  current room session whole, mint a fresh one under the same room and
	 *  seed it with a handoff pack. Refuses while the room is streaming or
	 *  has pending approvals. */
	async newPart(
		params: { id?: unknown } = {},
	): Promise<{ ok: true; sessionId: string; archivedSessionId: string | null } | { ok: false; reason: string }> {
		const groupId = assertGroupId("group.newPart", params.id);
		const start = this.#deps.startGroupPart;
		if (!start) return { ok: false, reason: "unavailable" };
		return start(groupId);
	}

	async delete(params: { id?: unknown } = {}): Promise<{ ok: boolean }> {
		const groupId = assertGroupId("group.delete", params.id);
		const agentDir = this.#dir();
		// Nothing to delete is an answer: the panel may remove a row another
		// window already deleted.
		if (!readGroup(groupId, agentDir)) return { ok: false };
		// Permission (#W270): this RPC is the human surface (the local GUI
		// user, same trust as bot.delete — there is no bot identity to check
		// here). The bot-identity admin/main check lives on the tool face
		// (session-host deleteGroup), where `self` exists. Both faces land
		// in the same whole-footprint scrub below.
		if (this.#deps.deleteGroupEverywhere) {
			await this.#deps.deleteGroupEverywhere(groupId);
			return { ok: true };
		}
		// Identity-only fallback (embedded/test hosts): current-part teardown.
		const sessionId = this.#deps.groupSession(groupId);
		if (sessionId) await this.#deps.deleteSession(sessionId);
		await this.#deps.scrubGroupMemory?.(groupId).catch(() => {});
		deleteGroup(groupId, agentDir);
		this.#deps.onChanged?.();
		return { ok: true };
	}

	/**
	 * The room's shared to-do list: one route, four actions.
	 *
	 * One route rather than one per verb because every action writes the SAME
	 * record — the room's own `group.json` — and splitting them would have each
	 * write read the list before the previous one landed, dropping items under
	 * two fast clicks. `group.upsert` is a whole-record replace, so a per-item
	 * route would also have to resend `memberIds` and the responder every time.
	 *
	 * The list belongs to the room, not to a member: members work in their own
	 * sessions, and only the room's timeline is shared. Members add and check
	 * items through their `group_todo` tool, which lands on this same
	 * `mutateGroupTodos` mutation the panel's RPC uses.
	 */
	todo(params: { id?: unknown; action?: unknown; text?: unknown; todoId?: unknown; done?: unknown } = {}): {
		ok: true;
		todos: GroupTodo[];
	} {
		const groupId = assertGroupId("group.todo", params.id);
		const agentDir = this.#dir();
		const group = readGroup(groupId, agentDir);
		if (!group) throw new Error(`group.todo: unknown group "${groupId}"`);
		// One mutation behind both writers of this list (this RPC and the
		// members' group_todo tool) — see mutateGroupTodos in the store.
		const todos = mutateGroupTodos(group.todos ?? [], typeof params.action === "string" ? params.action : "", params);
		writeGroup({ ...group, todos }, agentDir);
		return { ok: true, todos };
	}

	/**
	 * 人说了一句话：写进房间时间线，再让路由选中的成员各自跑一轮。
	 *
	 * 编排本身在 `groups/room-turn.ts`（纯编排、可单测），这里只把宿主的三个
	 * 能力接上。没有接线时明确报错而不是静默返回空——一个「什么都没发生」的
	 * 房间比一个报错的房间更难查。
	 */
	async send(
		params: { id?: unknown; text?: unknown; picked?: unknown; images?: unknown } = {},
	): Promise<RoomTurnResult> {
		const groupId = assertGroupId("group.send", params.id);
		const text = typeof params.text === "string" ? params.text : "";
		const images = sanitizeGroupImages(params.images);
		if (!text.trim() && images.length === 0) throw new Error("group.send: text or images required");
		const { roomSession, runMemberTurn, appendRoomMessage } = this.#deps;
		if (!roomSession || !runMemberTurn || !appendRoomMessage) {
			throw new Error("group.send: this host cannot run room turns");
		}
		const agentDir = this.#dir();
		const group = readGroup(groupId, agentDir);
		if (!group) throw new Error(`group.send: unknown group "${groupId}"`);
		if (group.hold === true) {
			throw new Error(
				`group.send: room "${group.name}" is held; resume it in the room settings (or with update_group hold=false) before sending`,
			);
		}
		const result = await runRoomTurn(
			{
				roomSession,
				runMemberTurn: async input => {
					// The lane reads this to say who is talking right now, the same
					// fact the reference publishes as `busyBotId`.
					this.#speakers.set(groupId, input.botId);
					try {
						return await runMemberTurn(input);
					} finally {
						this.#speakers.delete(groupId);
					}
				},
				appendRoomMessage,
				route: (id, routeText) => this.route({ id, text: routeText, picked: params.picked }),
				memberIds: async id => readGroup(id, agentDir)?.memberIds ?? [],
				memberName: (id, botId) => readBot(botId, agentDir)?.name ?? null,
			},
			{
				groupId,
				text,
				...(images.length > 0 ? { images } : {}),
				...(Array.isArray(params.picked)
					? { picked: params.picked.filter((e): e is string => typeof e === "string") }
					: {}),
			},
		);
		// A human turn is also a goal-run beat: with an active goal the
		// coordinator keeps advancing after the room falls quiet.
		this.#deps.kickGoalRun?.(groupId);
		return result;
	}

	/**
	 * 这条消息该由谁回答。
	 *
	 * 确定性规则在这里就答完了；只有 `auto` 会去问 `decide`，而它的失败、超时、
	 * 答错一律回落到房间的 fallback —— 群聊不因为决策服务不可用而停摆。
	 */
	async route(params: { id?: unknown; text?: unknown; picked?: unknown } = {}): Promise<RouteResult> {
		const groupId = assertGroupId("group.route", params.id);
		if (typeof params.text !== "string") throw new Error("group.route: text must be a string");
		const agentDir = this.#dir();
		const group = readGroup(groupId, agentDir);
		if (!group) throw new Error(`group.route: unknown group "${groupId}"`);
		const bots = listBots(agentDir);
		const members: RouteMember[] = group.memberIds.flatMap(id => {
			const bot = bots.find(candidate => candidate.id === id);
			return bot ? [{ id: bot.id, name: bot.name }] : [];
		});
		const picked = Array.isArray(params.picked)
			? params.picked.filter((entry): entry is string => typeof entry === "string")
			: [];
		const routed = routeMessage({ group, members, text: params.text, picked });
		if (routed.kind !== "auto") return routed;
		if (!this.#deps.decide) return resolveAutoChoice(null, members, routed.fallbackBotId);
		let choice: string | null = null;
		try {
			choice = await this.#deps.decide({ group, members, text: params.text });
		} catch {
			// A decision service that throws is the same as one that abstains.
			choice = null;
		}
		return resolveAutoChoice(choice, members, routed.fallbackBotId);
	}
}
