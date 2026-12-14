/**
 * 群聊（room）的身份与成员：`<agentDir>/groups/<id>/group.json`。
 *
 * 群聊与 DM 是同一机制：房间对应**一条共享时间线**——发言记录落进群
 * Session（`session.create {groupId}`，会话头带
 * `owner: { kind: "group", id }`，记录走 `sendCustomMessage`、
 * `triggerTurn: false`），供界面呈现；成员的模型轮次跑在**成员自己的
 * 会话**里（`createSession({ botId })`），谁回答由 `groups/routing.ts`
 * 的 `routeMessage` 按规则定（DM 恰两人时由非发言方回答），每轮注入
 * 房间头快照（名/公告/目标/待办/任务板）+ 触发文本，对方历史与工具
 * 轨迹不进上下文。各成员的人格、模型与工作目录是 bot 身份自身的事，
 * 不随房间共享。
 *
 * 与 bot 身份同一种落盘形状（一个目录、一份 json、id 即目录名），因为两者
 * 都是用户资产：手改、备份、跨机复制都要能直接搬。会话内容不在这里，
 * 正文归会话存储。
 */
import { type Dirent, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, isEisdir, isEnoent, isEnotdir, removeSyncWithRetries } from "@musepi/pi-utils";

/**
 * 一条消息该由谁回答。
 *
 * 三种确定性规则和一种可插拔规则。`auto` 是唯一需要决策模型的分支：它问一个
 * 外部决策服务「这条消息该由谁答」，拿不到答案时回落到 `fallbackBotId`
 *（缺省是第一个成员）。其余三种不需要任何外部服务，因此在没有决策模型密钥
 * 时群聊依然完整可用 —— 这是让 `auto` 可选的前提。
 */
export type GroupResponder =
	| { kind: "member"; botId: string }
	| { kind: "everyone" }
	| { kind: "mentions" }
	| { kind: "auto"; fallbackBotId?: string };

/**
 * 房间的目标：管理员立下的一句共同目的，机器人每轮都带着它回答，
 * 界面岛上常驻显示（DS Bot 的 room goal 同款语义）。
 *
 * `done` 是归档态而非删除：立新目标即替换。`byBotId` 是立目标的 bot
 * （人从设置里立的目标没有）。
 */
export type GroupGoalStatus = "active" | "paused" | "done";

export interface GroupGoal {
	objective: string;
	status: GroupGoalStatus;
	byBotId?: string;
	updatedAt: number;
}

/**
 * An active goal's autonomous run (OpenMausBot's goal-run shape, trimmed):
 * a coordinator member advances the objective in bounded turns until the
 * goal is marked done, the turn budget runs out, or the room is paused /
 * held. `objective` snapshots the goal this run belongs to — a new
 * objective replaces the run wholesale (see {@link goalRunAfterWrite}).
 */
export type GroupGoalRunStatus = "working" | "paused" | "done" | "limit" | "failed";

export interface GroupGoalRun {
	status: GroupGoalRunStatus;
	coordinatorBotId: string;
	objective: string;
	turnCount: number;
	maxTurns: number;
	updatedAt: number;
}

/** Default turn budget for one goal run. */
export const GROUP_GOAL_RUN_MAX_TURNS = 20;

/**
 * 房间任务板的一条：带负责人和进度的正式任务（与共享待办的分工——待办是
 * 环境要做的事，这块是派到具体成员头上的活）。状态三态，progress 是负责人
 * 最近一次的进展交代，追加在每轮上下文里让全员可见。
 */
export type GroupTaskStatus = "open" | "doing" | "done";

export interface GroupTask {
	id: string;
	title: string;
	/** 负责人 bot id；缺席 = 还没派人。 */
	botId?: string;
	status: GroupTaskStatus;
	progress?: string;
	/** 立这条任务的 bot（人从设置里建的没有）。 */
	byBotId?: string;
	createdAt: number;
	updatedAt: number;
}

/** 房间共享待办的一条。 */
export interface GroupTodo {
	id: string;
	text: string;
	done?: boolean;
	/** 写入时刻，界面用它排序与显示。 */
	createdAt: number;
}

export interface GroupIdentity {
	id: string;
	name: string;
	/** 成员 bot id，顺序即界面上头像的顺序。至少一个。 */
	memberIds: string[];
	/**
	 * 能改这个房间的管理员 bot id（改名、成员、应答规则、管理员名单本身）。
	 *
	 * 缺席 = 第一个成员是管理员（创建者总在成员表第一位），这样先于
	 * 管理员概念建的房间不必迁移就有一个明确的负责人。离群的人自动失去
	 * 管理员资格：{@link adminsOf} 只认 memberIds 里的 id。主 bot 不必在
	 * 名单里也能改——它是整支队伍的负责人，房间管理员管的是房间内部。
	 */
	adminIds?: string[];
	/** 缺席 = `{ kind: "member" }` 指向第一个成员，由 {@link responderOf} 解析。 */
	responder?: GroupResponder;
	/** 房间的共享说明：所有成员在房间里都能看到。 */
	bulletin?: string;
	/** 房间的目标：共同目的，岛上常驻、每轮注入成员上下文。 */
	goal?: GroupGoal;
	/** 目标的自主推进轮次（协调者逐轮推进）；由 {@link goalRunAfterWrite} 维护。 */
	goalRun?: GroupGoalRun;
	/**
	 * 房间被按住：没人能再往里发消息（人或 bot），直到有人解除。
	 * 目标推进循环在按住期间也停摆。解除走 `update_group` 的 `hold` 或房间设置。
	 */
	hold?: boolean;
	/** 房间自己的工作目录；缺席 = 不设，成员各用自己的。 */
	workspace?: string;
	/**
	 * 房间的共享待办。
	 *
	 * 一段房间里的待办属于**这个房间**，不属于某个成员：成员各自在自己会话里
	 * 干活，只有房间的时间线是大家共用的。所以它跟着房间身份落盘（与 `bulletin`
	 * 同一份文件、同一种整份替换写入），而不是塞进某个成员的工作目录。
	 *
	 * 顺序即写入顺序；把已完成的排到后面是界面的事，存下来的顺序不动，这样勾选
	 * 一项不会把它挪到无法预期的位置。
	 */
	todos?: GroupTodo[];
	/** 房间任务板：派到成员头上、带进度的任务（`group_task` 工具维护）。 */
	tasks?: GroupTask[];
	pinned?: boolean;
	/**
	 * 从侧栏隐藏。
	 *
	 * 与 bot 的同名标记是同一条规则：身份与会话照旧保留，`group.list` 照常
	 * 返回，搜索照常找得到（参考实现的原话是 “Search still finds it.”）。房间
	 * 不设「主房间」，所以这里没有 bot 那条「主 bot 不能隐藏」的例外。
	 */
	hidden?: boolean;
	/**
	 * 两个 bot 之间的一对一私聊。
	 *
	 * 私聊不是一个新实体：它就是成员恰好两个的房间，只是路由固定、界面上单独
	 * 归组。参考实现同样如此（`dm: true` 的房间），因为「两个人说话」和「几个
	 * 人说话」在数据上是同一件事，分成两套会让任务、未读、归档各写一遍。
	 */
	dm?: boolean;
	/**
	 * 房间当前时间线段（会话 id）与已归档段（最旧在前，不含当前段）。
	 * 与 bot 的同名字段同一条规矩：机器维护（专用写路由
	 * `setGroupCurrentPart`），`group.upsert` 整份替换时原样承接；
	 * 缺席 = 旧房间，查找回退 owner 扫描首行。
	 */
	currentSessionId?: string;
	parts?: string[];
}

const GROUP_FILE = "group.json";

/** 与 bot id 同一套目录名字符集：两者都可能被手改，判据不该有两份。 */
const GROUP_ID_PATTERN = /^[A-Za-z0-9._-]+$/;

export function isValidGroupId(id: string): boolean {
	return GROUP_ID_PATTERN.test(id) && !id.startsWith(".");
}

export function invalidGroupIdMessage(id: string): string {
	return `Invalid group id "${id}": use letters, digits, dot, dash and underscore, and do not start with a dot.`;
}

function assertGroupId(id: string): void {
	if (!isValidGroupId(id)) throw new Error(invalidGroupIdMessage(id));
}

export function groupsDir(agentDir: string = getAgentDir()): string {
	return join(agentDir, "groups");
}

function groupDir(id: string, agentDir: string): string {
	assertGroupId(id);
	return join(groupsDir(agentDir), id);
}

/**
 * 房间实际使用的应答规则。
 *
 * 存下来的 `responder` 可能指向一个已经不在成员里的 bot（成员被删了），那种
 * 值不能原样用 —— 它会变成一个永远没人回答的房间。解析在这里收口：指向房间
 * 外的人就退回第一个成员，`auto` 的回落目标同理。
 */
/**
 * 两个 bot 之间的私聊房间。
 *
 * 私聊里没有「谁回答」的问题：房间里只有对方，所以答案永远是它。这也意味着
 * 私聊不需要任何路由规则、不需要决策服务，`responder` 存了也不会被用到。
 */
export function isDirectRoom(group: Pick<GroupIdentity, "dm" | "memberIds">): boolean {
	return group.dm === true && group.memberIds.length === 2;
}

export function responderOf(group: GroupIdentity): GroupResponder {
	const members = group.memberIds;
	const stored = group.responder;
	if (!stored) return members[0] ? { kind: "member", botId: members[0] } : { kind: "mentions" };
	if (stored.kind === "everyone" || stored.kind === "mentions") return stored;
	if (stored.kind === "member") {
		return members.includes(stored.botId)
			? stored
			: members[0]
				? { kind: "member", botId: members[0] }
				: { kind: "mentions" };
	}
	// `auto`: the fallback must be a member, or it is the same broken pointer.
	const fallback = stored.fallbackBotId;
	return fallback && members.includes(fallback)
		? stored
		: members[0]
			? { kind: "auto", fallbackBotId: members[0] }
			: { kind: "mentions" };
}

/**
 * 房间实际的管理员名单。
 *
 * 存下来的 adminIds 可能混着已离群的人（成员被删了），那种值不能原样用
 * ——它会让一个不在房间里的人继续说了算。解析在这里收口：只留成员、
 * 去重；名单空了（或没存过）就退回第一个成员，保证房间永远有一个负责
 * 订正配置的人，而不是一间没人能改的房间。
 */
export function adminsOf(group: Pick<GroupIdentity, "memberIds" | "adminIds">): string[] {
	const members = new Set(group.memberIds);
	const admins: string[] = [];
	for (const id of group.adminIds ?? []) {
		if (members.has(id) && !admins.includes(id)) admins.push(id);
	}
	if (admins.length === 0 && group.memberIds[0]) admins.push(group.memberIds[0]);
	return admins;
}

/** 只保留已知字段并丢掉 `undefined`，让盘上文件与接口一一对应。 */
function pickGroup(group: GroupIdentity): GroupIdentity {
	const picked: GroupIdentity = {
		id: group.id,
		name: group.name,
		memberIds: [...group.memberIds],
	};
	// 管理员名单只存成员子集；空名单不落盘（缺席的语义就是"首个成员"，
	// 落盘一份 [首个成员] 只会多一处能和事实分叉的地方）。
	const storedAdmins = (group.adminIds ?? []).filter(
		(id, index, all) => group.memberIds.includes(id) && all.indexOf(id) === index,
	);
	if (storedAdmins.length > 0) picked.adminIds = storedAdmins;
	if (group.responder) picked.responder = group.responder;
	if (group.bulletin !== undefined) picked.bulletin = group.bulletin;
	if (group.goal) picked.goal = { ...group.goal };
	if (group.goalRun) picked.goalRun = { ...group.goalRun };
	if (group.hold === true) picked.hold = true;
	if (group.workspace !== undefined) picked.workspace = group.workspace;
	if (group.todos !== undefined) picked.todos = group.todos.map(todo => ({ ...todo }));
	if (group.tasks !== undefined) picked.tasks = group.tasks.map(task => ({ ...task }));
	if (group.pinned === true) picked.pinned = true;
	if (group.hidden === true) picked.hidden = true;
	if (group.dm === true) picked.dm = true;
	if (typeof group.currentSessionId === "string" && group.currentSessionId.trim().length > 0) {
		picked.currentSessionId = group.currentSessionId;
	}
	if (Array.isArray(group.parts)) {
		const parts = group.parts.filter((p): p is string => typeof p === "string" && p.trim().length > 0);
		if (parts.length > 0) picked.parts = parts;
	}
	return picked;
}

function readJsonObject(file: string): Record<string, unknown> | null {
	let raw: string;
	try {
		raw = readFileSync(file, "utf8");
	} catch (err) {
		if (isEnoent(err) || isEisdir(err) || isEnotdir(err)) return null;
		throw err;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
		? (parsed as Record<string, unknown>)
		: null;
}

function responderFrom(value: unknown): GroupResponder | undefined {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
	const raw = value as { kind?: unknown; botId?: unknown; fallbackBotId?: unknown };
	if (raw.kind === "everyone") return { kind: "everyone" };
	if (raw.kind === "mentions") return { kind: "mentions" };
	if (raw.kind === "member" && typeof raw.botId === "string") return { kind: "member", botId: raw.botId };
	if (raw.kind === "auto") {
		return typeof raw.fallbackBotId === "string"
			? { kind: "auto", fallbackBotId: raw.fallbackBotId }
			: { kind: "auto" };
	}
	return undefined;
}

/**
 * 待办列表的解析。
 *
 * 一条坏记录不该让整份房间读不出来 —— 那会把房间从列表里抹掉，比丢一条待办
 * 严重得多。所以逐条校验、只留形状对的：没有 id 或没有正文的不是一条待办。
 */
export function todosFrom(value: unknown): GroupTodo[] {
	if (!Array.isArray(value)) return [];
	const todos: GroupTodo[] = [];
	for (const raw of value) {
		if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
		const entry = raw as { id?: unknown; text?: unknown; done?: unknown; createdAt?: unknown };
		if (typeof entry.id !== "string" || !entry.id) continue;
		if (typeof entry.text !== "string" || !entry.text) continue;
		todos.push({
			id: entry.id,
			text: entry.text,
			...(entry.done === true ? { done: true } : {}),
			createdAt: typeof entry.createdAt === "number" ? entry.createdAt : 0,
		});
	}
	return todos;
}

/**
 * Apply one shared-todo action and return the next list. The single mutation
 * behind both writes of the list: the person's `group.todo` RPC and the
 * members' `group_todo` tool — same bounds, same refusals, one place. Throws
 * with a `group.todo: …` message the caller surfaces as-is. `list` changes
 * nothing and hands the current list back.
 */
export function mutateGroupTodos(
	current: readonly GroupTodo[],
	action: string,
	opts: { text?: unknown; todoId?: unknown; done?: unknown },
): GroupTodo[] {
	const todos = [...current];
	if (action === "list") return todos;
	if (action === "add") {
		if (typeof opts.text !== "string" || !opts.text.trim()) {
			throw new Error("group.todo: text required to add an item");
		}
		const trimmed = opts.text.trim();
		// Bounded: this list is a shared scratchpad, not a document store. A
		// cap keeps it from growing without a way to read it.
		if (trimmed.length > 500) throw new Error("group.todo: an item is at most 500 characters");
		if (todos.length >= 200) throw new Error("group.todo: the shared list is full");
		todos.push({ id: `todo-${Date.now().toString(36)}-${todos.length}`, text: trimmed, createdAt: Date.now() });
		return todos;
	}
	if (action === "check") {
		const todoId = typeof opts.todoId === "string" ? opts.todoId : "";
		const index = todos.findIndex(todo => todo.id === todoId);
		if (index < 0) throw new Error(`group.todo: no item "${todoId}"`);
		// Explicit value, not a toggle: two clients showing the same item must
		// be able to say what they each saw, and a toggle would flip twice.
		if (typeof opts.done !== "boolean") throw new Error("group.todo: done must be a boolean");
		const entry = todos[index]!;
		todos[index] = opts.done
			? { ...entry, done: true }
			: { id: entry.id, text: entry.text, createdAt: entry.createdAt };
		return todos;
	}
	if (action === "remove") {
		const todoId = typeof opts.todoId === "string" ? opts.todoId : "";
		const index = todos.findIndex(todo => todo.id === todoId);
		// Removing what is already gone is an answer, not an error: a panel may
		// remove a row another window removed first.
		if (index >= 0) todos.splice(index, 1);
		return todos;
	}
	if (action === "clear") {
		// Completed only, matching the reference's "clear completed": a bulk
		// "delete everything" is not a gesture a list this small needs.
		return todos.filter(todo => todo.done !== true);
	}
	throw new Error('group.todo: action must be "add", "check", "remove", "clear" or "list"');
}

/** 任务板的解析：逐条校验（同待办的规矩——坏一条不抹一屋）。 */
export function tasksFrom(value: unknown): GroupTask[] {
	if (!Array.isArray(value)) return [];
	const tasks: GroupTask[] = [];
	for (const raw of value) {
		if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
		const entry = raw as {
			id?: unknown;
			title?: unknown;
			botId?: unknown;
			status?: unknown;
			progress?: unknown;
			byBotId?: unknown;
			createdAt?: unknown;
			updatedAt?: unknown;
		};
		if (typeof entry.id !== "string" || !entry.id) continue;
		if (typeof entry.title !== "string" || !entry.title.trim()) continue;
		const status: GroupTaskStatus = entry.status === "doing" || entry.status === "done" ? entry.status : "open";
		tasks.push({
			id: entry.id,
			title: entry.title.trim(),
			...(typeof entry.botId === "string" && entry.botId ? { botId: entry.botId } : {}),
			status,
			...(typeof entry.progress === "string" && entry.progress ? { progress: entry.progress } : {}),
			...(typeof entry.byBotId === "string" && entry.byBotId ? { byBotId: entry.byBotId } : {}),
			createdAt: typeof entry.createdAt === "number" ? entry.createdAt : 0,
			updatedAt: typeof entry.updatedAt === "number" ? entry.updatedAt : 0,
		});
	}
	return tasks;
}

/**
 * Apply one task-board action and return the next board. The single
 * mutation behind the members' `group_task` tool (and the pane's read-back
 * round-trip through upsert). Membership/assignee gates live at the tool
 * layer; this is shape and bounds only.
 */
export function mutateGroupTasks(
	current: readonly GroupTask[],
	action: string,
	opts: { title?: unknown; taskId?: unknown; botId?: unknown; status?: unknown; progress?: unknown; byBotId?: string },
	now: number = Date.now(),
): GroupTask[] {
	const tasks = current.map(task => ({ ...task }));
	if (action === "list") return tasks;
	if (action !== "add" && action !== "update" && action !== "remove") {
		throw new Error('group.task: action must be "add", "update", "remove" or "list"');
	}
	if (action === "add") {
		if (typeof opts.title !== "string" || !opts.title.trim()) {
			throw new Error("group.task: title required to add a task");
		}
		const title = opts.title.trim();
		if (title.length > 500) throw new Error("group.task: a task title is at most 500 characters");
		if (tasks.length >= 200) throw new Error("group.task: the task board is full");
		const botId = typeof opts.botId === "string" && opts.botId ? opts.botId : undefined;
		tasks.push({
			id: `task-${now.toString(36)}-${tasks.length}`,
			title,
			...(botId ? { botId } : {}),
			status: "open",
			...(opts.byBotId ? { byBotId: opts.byBotId } : {}),
			createdAt: now,
			updatedAt: now,
		});
		return tasks;
	}
	const taskId = typeof opts.taskId === "string" ? opts.taskId : "";
	const index = tasks.findIndex(task => task.id === taskId);
	if (index < 0) throw new Error(`group.task: no task "${taskId}"`);
	const entry = tasks[index]!;
	if (action === "update") {
		const next: GroupTask = { ...entry, updatedAt: now };
		if (opts.status !== undefined) {
			if (opts.status !== "open" && opts.status !== "doing" && opts.status !== "done") {
				throw new Error('group.task: status must be "open", "doing" or "done"');
			}
			next.status = opts.status;
		}
		if (opts.progress !== undefined) {
			if (typeof opts.progress !== "string") throw new Error("group.task: progress must be a string");
			const progress = opts.progress.trim().slice(0, 500);
			if (progress) next.progress = progress;
			else delete next.progress;
		}
		if (opts.botId !== undefined) {
			if (typeof opts.botId !== "string") throw new Error("group.task: botId must be a string");
			if (opts.botId) next.botId = opts.botId;
			else delete next.botId;
		}
		tasks[index] = next;
		return tasks;
	}
	if (action === "remove") {
		tasks.splice(index, 1);
		return tasks;
	}
	throw new Error('group.task: action must be "add", "update", "remove" or "list"');
}

/** 目标的解析：形状对的留、其余丢（如同待办list——坏目标不该让房间读不出来）。 */
function goalFrom(value: unknown): GroupGoal | undefined {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
	const goal = value as { objective?: unknown; status?: unknown; byBotId?: unknown; updatedAt?: unknown };
	if (typeof goal.objective !== "string" || !goal.objective.trim()) return undefined;
	const status = goal.status === "paused" || goal.status === "done" ? goal.status : "active";
	return {
		objective: goal.objective.trim(),
		status,
		...(typeof goal.byBotId === "string" && goal.byBotId ? { byBotId: goal.byBotId } : {}),
		updatedAt: typeof goal.updatedAt === "number" && Number.isFinite(goal.updatedAt) ? goal.updatedAt : 0,
	};
}

/** goalRun 的解析：形状对的留、其余丢（坏 run 不该让房间读不出来，循环靠缺席自愈）。 */
function goalRunFrom(value: unknown): GroupGoalRun | undefined {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
	const run = value as {
		status?: unknown;
		coordinatorBotId?: unknown;
		objective?: unknown;
		turnCount?: unknown;
		maxTurns?: unknown;
		updatedAt?: unknown;
	};
	if (typeof run.objective !== "string" || !run.objective.trim()) return undefined;
	if (typeof run.coordinatorBotId !== "string" || !run.coordinatorBotId) return undefined;
	const status =
		run.status === "paused" || run.status === "done" || run.status === "limit" || run.status === "failed"
			? run.status
			: "working";
	const num = (v: unknown, fallback: number): number =>
		typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;
	return {
		status,
		coordinatorBotId: run.coordinatorBotId,
		objective: run.objective.trim(),
		turnCount: num(run.turnCount, 0),
		maxTurns: Math.max(1, num(run.maxTurns, GROUP_GOAL_RUN_MAX_TURNS)),
		updatedAt: num(run.updatedAt, 0),
	};
}

/**
 * Reconcile the autonomous goal run after any whole-record write that may
 * have changed the goal (upsert, update_group): the ONE transition table
 * both writers share, so the run can never disagree with the goal it
 * belongs to.
 *
 * - goal done/absent → a live run closes as done;
 * - goal paused → a working run pauses with it;
 * - goal active → no run / stale objective / finished run starts fresh
 *   (coordinator = first admin, else first member); a paused run resumes.
 *
 * Returns the same record when nothing changes (callers skip the rewrite).
 */
export function goalRunAfterWrite(group: GroupIdentity, now: number = Date.now()): GroupIdentity {
	const run = group.goalRun;
	const goal = group.goal;
	if (!goal || goal.status === "done") {
		if (run && run.status !== "done") return { ...group, goalRun: { ...run, status: "done", updatedAt: now } };
		return group;
	}
	if (goal.status === "paused") {
		if (run?.status === "working") return { ...group, goalRun: { ...run, status: "paused", updatedAt: now } };
		return group;
	}
	// goal active
	if (run?.objective === goal.objective && run.status !== "done") {
		if (run.status === "paused") return { ...group, goalRun: { ...run, status: "working", updatedAt: now } };
		return group;
	}
	const coordinatorBotId = adminsOf(group)[0] ?? group.memberIds[0] ?? "";
	if (!coordinatorBotId) return group;
	return {
		...group,
		goalRun: {
			status: "working",
			coordinatorBotId,
			objective: goal.objective,
			turnCount: 0,
			maxTurns: GROUP_GOAL_RUN_MAX_TURNS,
			updatedAt: now,
		},
	};
}

/** 解析出来的对象转成房间；缺 id/name，或成员列表不是字符串数组的 JSON 不是房间。 */
function toGroup(value: Record<string, unknown>): GroupIdentity | null {
	const { id, name, memberIds } = value;
	if (typeof id !== "string" || typeof name !== "string") return null;
	if (!Array.isArray(memberIds)) return null;
	const members = memberIds.filter((entry): entry is string => typeof entry === "string");
	if (members.length === 0) return null;
	const group: GroupIdentity = { id, name, memberIds: members };
	if (Array.isArray(value.adminIds)) {
		const admins = value.adminIds.filter(
			(entry, index, all): entry is string =>
				typeof entry === "string" && members.includes(entry) && all.indexOf(entry) === index,
		);
		if (admins.length > 0) group.adminIds = admins;
	}
	const responder = responderFrom(value.responder);
	if (responder) group.responder = responder;
	if (typeof value.bulletin === "string") group.bulletin = value.bulletin;
	const goal = goalFrom(value.goal);
	if (goal) group.goal = goal;
	const goalRun = goalRunFrom(value.goalRun);
	if (goalRun) group.goalRun = goalRun;
	if (value.hold === true) group.hold = true;
	if (typeof value.workspace === "string") group.workspace = value.workspace;
	const todos = todosFrom(value.todos);
	if (todos.length > 0) group.todos = todos;
	const tasks = tasksFrom(value.tasks);
	if (tasks.length > 0) group.tasks = tasks;
	if (value.pinned === true) group.pinned = true;
	if (value.hidden === true) group.hidden = true;
	if (value.dm === true) group.dm = true;
	// 段指针是机器事实：坏掉的值读作"没有段记录"，不让整个房间读失败。
	if (typeof value.currentSessionId === "string" && value.currentSessionId.trim().length > 0) {
		group.currentSessionId = value.currentSessionId;
	}
	if (Array.isArray(value.parts)) {
		const parts = value.parts.filter((p): p is string => typeof p === "string" && p.trim().length > 0);
		if (parts.length > 0) group.parts = parts;
	}
	return group;
}

export function readGroup(id: string, agentDir: string = getAgentDir()): GroupIdentity | null {
	const parsed = readJsonObject(join(groupDir(id, agentDir), GROUP_FILE));
	if (!parsed) return null;
	const group = toGroup(parsed);
	return group ? { ...group, id } : null;
}

/**
 * 列出全部房间，按 id 排序。
 *
 * 只看目录、只收能读出来的身份：`groups/` 下混进的文件或半成品目录不该让列举失败。
 * id 排序是稳定的，界面上的顺序由 `pinned` 与最近的会话活动决定，不靠目录顺序。
 */
export function listGroups(agentDir: string = getAgentDir()): GroupIdentity[] {
	let entries: Dirent[];
	try {
		entries = readdirSync(groupsDir(agentDir), { withFileTypes: true });
	} catch (err) {
		if (isEnoent(err)) return [];
		throw err;
	}
	const groups: GroupIdentity[] = [];
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		if (!isValidGroupId(entry.name)) continue;
		const group = readGroup(entry.name, agentDir);
		if (group) groups.push(group);
	}
	return groups.sort((a, b) => a.id.localeCompare(b.id));
}

/** 写一个房间的身份。与 {@link writeBot} 一样是**整份替换**。 */
export function writeGroup(group: GroupIdentity, agentDir: string = getAgentDir()): void {
	const dir = groupDir(group.id, agentDir);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, GROUP_FILE), `${JSON.stringify(pickGroup(group), null, 2)}\n`, "utf8");
}

/**
 * 把房间的当前时间线段指向新会话、归档旧段。与 bot 的
 * `setBotCurrentPart` 同一纪律：专用写路由读改写，`group.upsert` 不得
 * 冲掉段指针；归档只追加一次（最旧在前），当前段从归档列表中摘除。
 */
export function setGroupCurrentPart(
	id: string,
	archivedSessionId: string | null,
	newCurrentSessionId: string,
	agentDir: string = getAgentDir(),
): GroupIdentity {
	const target = readGroup(id, agentDir);
	if (!target) throw new Error(`unknown group "${id}"`);
	if (!newCurrentSessionId.trim()) throw new Error(`group ${id} needs a current session id`);
	const parts = [...(target.parts ?? [])].filter(p => p !== newCurrentSessionId);
	if (archivedSessionId && archivedSessionId !== newCurrentSessionId && !parts.includes(archivedSessionId)) {
		parts.push(archivedSessionId);
	}
	const next: GroupIdentity = { ...target, currentSessionId: newCurrentSessionId };
	if (parts.length > 0) next.parts = parts;
	else delete next.parts;
	writeGroup(next, agentDir);
	const stored = readGroup(id, agentDir);
	if (!stored) throw new Error(`group ${id} vanished while switching parts`);
	return stored;
}

/** 删掉房间身份目录。房间本身的会话由 daemon 的删除路径负责。 */
export function deleteGroup(id: string, agentDir: string = getAgentDir()): void {
	removeSyncWithRetries(groupDir(id, agentDir));
}

/** 房间的默认工作目录：`<agentDir>/workspace/<groupId>`。
 *
 *  与 bot 的工作目录同一条规矩：共享时间线不能落在某个成员的身份目录里。 */
export function groupWorkspaceDir(id: string, agentDir: string = getAgentDir()): string {
	assertGroupId(id);
	return join(agentDir, "workspace", id);
}

/** 房间是否存在，且它自己的目录可写。 */
export function groupExists(id: string, agentDir: string = getAgentDir()): boolean {
	return existsSync(groupDir(id, agentDir));
}
