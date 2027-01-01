/**
 * 房间轮次：一条人话触发的、一个或多个成员各自跑一轮。
 *
 * 关键约束来自 A 方案：**成员在自己的会话里跑**。房间时间线只记录「谁说了
 * 什么」，成员的人格、模型、工作目录、工具权限全都还是它自己的。所以这一层
 * 做的是三件事，顺序不能换：
 *
 * 1. 把人的话写进房间时间线（所有人当场可见）；
 * 2. 按路由决定谁回答，逐个让被选中的成员在自己的会话里跑一轮，把它说的话
 *    回写到房间时间线；
 * 3. 任何一步失败都不让房间卡住——一个成员跑了、另一个失败，房间仍然有内容。
 *
 * 为什么不让成员直接在房间会话里跑：那样每次切换成员都要换模型与人格，而
 * 人格是会话级的（注入 system prompt 一次），中途切换会把两个人的说明混在
 * 一条 transcript 里。成员在自己的会话里跑，房间只做汇总，两边都干净。
 */
import { logger } from "@musepi/pi-utils";
import type { ImageContent } from "@musepi/pi-wire";
import type { RouteResult } from "../groups/routing";

/** 一条要写进房间时间线的消息。 */
export interface RoomMessage {
	/** 谁说的：一个人，或一个成员 bot。 */
	speaker: { kind: "person" } | { kind: "bot"; botId: string };
	text: string;
	images?: ImageContent[];
}

/** 房间轮次要的宿主能力。结构化的，编排器本身可以单测。 */
export interface RoomTurnDeps {
	/** 房间的共享会话；没有就建一条。 */
	roomSession(groupId: string): Promise<string>;
	/** 让一个成员在自己的会话里跑一轮，返回它说的话。 */
	runMemberTurn(input: {
		botId: string;
		text: string;
		images?: ImageContent[];
		groupId: string;
		roomSessionId: string;
		/** Why this member: named, picked, everyone, or the room's default. */
		addressed?: "mentioned" | "picked" | "default" | "all";
	}): Promise<string | null>;
	/** 把一条消息写进房间时间线。 */
	appendRoomMessage(roomSessionId: string, message: RoomMessage): Promise<void>;
	/** 这条消息该由谁回答；`auto` 已在服务层解析完毕。 */
	route(groupId: string, text: string): Promise<RouteResult>;
	/** 房间当前的成员，顺序即发言顺序（与界面头像一致）。 */
	memberIds(groupId: string): Promise<string[]>;
	/** 成员现在的名字，用于失败时的提示。 */
	memberName(groupId: string, botId: string): string | null;
}

/** 一轮的结果：谁答了、谁失败了、为什么。 */
export interface RoomTurnResult {
	/** 成功的发言者，按发言顺序。 */
	spoke: Array<{ botId: string; text: string }>;
	failed: Array<{ botId: string; reason: string }>;
	/** 没人能回答时的原因（`mentions` 房间没被叫到、成员都不可用…）。 */
	skipped?: string;
}

/**
 * 跑一轮房间对话。
 *
 * 顺序执行而不是并发：房间是一条时间线，两条回复同时写会互相穿插，读起来像
 * 两个人在抢话。参考实现同样串行（`roomMemberLock` 一个成员一个锁）。
 *
 * 一个成员失败不中断其它成员：房间的价值在于「有人答了」，而不是「所有人都
 * 必须答」。失败原因收进结果，调用方决定要不要提示。
 */
export async function runRoomTurn(
	deps: RoomTurnDeps,
	input: {
		groupId: string;
		text: string;
		images?: readonly ImageContent[];
		picked?: readonly string[];
		/** A member bot posting into its own room, instead of the person speaking.
		 *  The line is attributed to that bot, and the poster is never routed back
		 *  onto its own message — answering yourself turns one post into a loop. */
		postedBy?: { kind: "bot"; botId: string };
	},
): Promise<RoomTurnResult> {
	const roomSessionId = await deps.roomSession(input.groupId);
	const images = input.images && input.images.length > 0 ? [...input.images] : undefined;
	// The triggering line lands first: the members should read the room as it now
	// stands, including the message that just arrived. Whoever triggered the turn
	// — the person, or a member bot posting through `post_to_group` — is its
	// speaker; attributing a bot's post to the person would put words in the
	// wrong mouth in the one timeline everyone reads.
	const speaker = input.postedBy ?? ({ kind: "person" } as const);
	await deps.appendRoomMessage(roomSessionId, { speaker, text: input.text, ...(images ? { images } : {}) });

	const routed = await deps.route(input.groupId, input.text);
	const routedTargets = routed.kind === "everyone" ? await deps.memberIds(input.groupId) : routeTargets(routed);
	const targets = input.postedBy ? routedTargets.filter(botId => botId !== input.postedBy!.botId) : routedTargets;
	if (targets.length === 0) {
		const skipped =
			routed.kind === "none"
				? routed.reason
				: input.postedBy && routedTargets.length > 0
					? "the routed answer was the posting bot itself"
					: undefined;
		return { spoke: [], failed: [], ...(skipped ? { skipped } : {}) };
	}

	// The reason travels with the turn: a member named by "@" answers a
	// different question from one the room's default rule reached, and its
	// prompt has to be able to say which.
	const addressed: "mentioned" | "picked" | "default" | "all" =
		routed.kind === "everyone"
			? "all"
			: routed.kind === "member" && input.picked?.includes(routed.botId)
				? "picked"
				: routed.kind === "member" && routed.reason === "mentioned"
					? "mentioned"
					: "default";
	const result: RoomTurnResult = { spoke: [], failed: [] };
	for (const botId of targets) {
		try {
			const text = await deps.runMemberTurn({
				botId,
				text: input.text,
				...(images ? { images } : {}),
				groupId: input.groupId,
				roomSessionId,
				addressed,
			});
			// A member that answered with nothing is not an error — some turns end
			// in a tool call with no prose — but it is also not a line in the room.
			const reply = text?.trim() ?? "";
			if (reply) {
				await deps.appendRoomMessage(roomSessionId, { speaker: { kind: "bot", botId }, text: reply });
				result.spoke.push({ botId, text: reply });
			}
		} catch (error) {
			// One member's failure must not cost the room the others' answers.
			const reason = error instanceof Error ? error.message : String(error);
			logger.warn("room member turn failed", { groupId: input.groupId, botId, reason });
			result.failed.push({ botId, reason });
		}
	}
	return result;
}

/** 路由结果展开成一串要触发的成员。 */
function routeTargets(routed: RouteResult): string[] {
	if (routed.kind === "member") return [routed.botId];
	if (routed.kind === "everyone") return [];
	return [];
}
