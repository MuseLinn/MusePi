/**
 * 群聊路由：一条人话该由谁回答。
 *
 * 三条确定性规则加一条可插拔规则，全部是纯函数 —— 路由决定「触发谁的轮次」，
 * 不发起轮次，所以它能在没有 daemon、没有网络的情况下被验证。
 *
 * 确定性优先于猜测：@ 到谁就答谁，没有任何 @ 才看房间的默认规则。`auto` 是
 * 唯一需要外部决策服务的分支，且它 **只在确定性规则没有答案时** 才会被问到，
 * 所以决策服务不可用时群聊退化成一个完全可用的房间，而不是一个坏掉的房间。
 */
import { type GroupIdentity, type GroupResponder, isDirectRoom, responderOf } from "./store";

/** 一个可选中的成员；名字是 @ 的匹配对象。 */
export interface RouteMember {
	id: string;
	name: string;
}

/** 路由的输入：房间、成员、这条消息、以及界面里已经选中的 @ 对象。 */
export interface RouteInput {
	group: Pick<GroupIdentity, "memberIds" | "responder" | "dm">;
	members: readonly RouteMember[];
	text: string;
	/** 界面里通过 @ 列表明确选中的人；优先于文本解析。 */
	picked?: readonly string[];
	/** 这条消息是以哪个成员的身份说的；私聊房间据此找到对方。 */
	speakingAs?: string;
}

/** 路由的结果：谁回答，以及为什么（界面上要说清原因）。 */
export type RouteResult =
	| { kind: "member"; botId: string; reason: "mentioned" | "default" | "fallback" }
	| { kind: "everyone"; reason: "mentioned-all" | "default" }
	| { kind: "none"; reason: "ambiguous" | "no-member" };

/**
 * 文本里的 @ 提及。
 *
 * 按名字从长到短匹配，这样 `@Hagen 统筹` 不会被较短的 `@Hagen` 抢走；匹配
 * 要求名字后面是空白、标点或结尾，避免 `@Leo` 命中 `@Leonie`。返回的 id 去重。
 */
export function mentionedBotIds(text: string, members: readonly RouteMember[]): string[] {
	// Longest first, and each hit is CONSUMED: `@Hagen 统筹` must claim the
	// mention before `@Hagen` can match its prefix and report a second bot.
	const byLength = [...members].sort((a, b) => b.name.length - a.name.length);
	const found: string[] = [];
	let remaining = text;
	for (const member of byLength) {
		if (!member.name) continue;
		const needle = `@${member.name}`;
		let from = 0;
		while (from <= remaining.length) {
			const at = remaining.indexOf(needle, from);
			if (at < 0) break;
			const after = remaining.slice(at + needle.length, at + needle.length + 1);
			// A name must end the word: `@Leo` is not a mention inside `@Leonie`.
			if (after === "" || /[\s,.!?;:，。！？；：、）)\]"']/.test(after)) {
				if (!found.includes(member.id)) found.push(member.id);
				// Blank the hit so a shorter name cannot re-claim this text.
				remaining = `${remaining.slice(0, at)}${" ".repeat(needle.length)}${remaining.slice(at + needle.length)}`;
				break;
			}
			from = at + 1;
		}
	}
	return found;
}

/** `@所有人` / `@everyone`：一条消息要整个房间回答。 */
export function tagsEveryone(text: string): boolean {
	return /@(所有人|全体|everyone|all)\b/i.test(text) || /@所有人/.test(text);
}

/**
 * 这条消息该由谁回答。
 *
 * 顺序：@ 全体 > @ 某人 > 房间的默认规则。默认规则里 `everyone` 与 `mentions`
 * 是确定的，`member` 是确定的，只有 `auto` 需要外部判断 —— 那种情况返回
 * `{ kind: "auto" }` 让调用方去问决策服务，而不是在这里假装知道答案。
 */
export function routeMessage(input: RouteInput): RouteResult | { kind: "auto"; fallbackBotId?: string } {
	const available = input.members.filter(member => input.group.memberIds.includes(member.id));
	if (available.length === 0) return { kind: "none", reason: "no-member" };

	// A direct room has exactly one answer: the member who is NOT the speaker.
	// Checked before any parsing, so naming the other side does not redirect a
	// two-person chat to whoever was addressed. `speakingAs` names the member
	// whose turn this is; without it (the person typing) the room's first
	// member answers, which is what a two-person room means anyway.
	if (isDirectRoom(input.group as GroupIdentity)) {
		const peer = input.speakingAs ? available.find(member => member.id !== input.speakingAs) : available[0];
		if (peer) return { kind: "member", botId: peer.id, reason: "default" };
	}

	// The survivor half of a DM whose peer was deleted (#W260): the room
	// stays for the survivor's history, but there is nobody left to answer
	// — the survivor's own posts must not round-trip into a self turn. A
	// person-typed line (no speakingAs) still gets the survivor.
	if (input.group.dm === true && available.length === 1) {
		const only = available[0]!;
		if (input.speakingAs === only.id) return { kind: "none", reason: "no-member" };
		return { kind: "member", botId: only.id, reason: "default" };
	}

	// Explicit picks from the @ list win: the person already named them.
	const picked = (input.picked ?? []).filter(id => available.some(member => member.id === id));
	if (picked.length === 1) return { kind: "member", botId: picked[0]!, reason: "mentioned" };
	if (picked.length > 1) return { kind: "everyone", reason: "mentioned-all" };

	if (tagsEveryone(input.text)) return { kind: "everyone", reason: "mentioned-all" };

	const mentioned = mentionedBotIds(input.text, available);
	if (mentioned.length === 1) return { kind: "member", botId: mentioned[0]!, reason: "mentioned" };
	// Several names in one line: each was asked, so all of them answer.
	if (mentioned.length > 1) return { kind: "everyone", reason: "mentioned-all" };

	const responder = responderOf(input.group as GroupIdentity);
	return routeByResponder(responder, available);
}

function routeByResponder(
	responder: GroupResponder,
	available: readonly RouteMember[],
): RouteResult | { kind: "auto"; fallbackBotId?: string } {
	if (responder.kind === "everyone") return { kind: "everyone", reason: "default" };
	if (responder.kind === "mentions") return { kind: "none", reason: "no-member" };
	if (responder.kind === "member") {
		const target = available.find(member => member.id === responder.botId) ?? available[0];
		if (!target) return { kind: "none", reason: "no-member" };
		return { kind: "member", botId: target.id, reason: "default" };
	}
	// `auto` is a question for the decision service, not an answer.
	return { kind: "auto", ...(responder.fallbackBotId ? { fallbackBotId: responder.fallbackBotId } : {}) };
}

/**
 * 决策服务给出的答案，收成同一个结果。
 *
 * 决策服务说的话只在一件事上可信：它挑的是不是房间里的成员。挑错了、超时了、
 * 没答，都回落到 `fallbackBotId`；再没有就是第一个成员。群聊不会因为决策服务
 * 而卡住 —— 这是「可选」的全部含义。
 */
export function resolveAutoChoice(
	choice: string | null | undefined,
	available: readonly RouteMember[],
	fallbackBotId?: string,
): RouteResult {
	if (choice && available.some(member => member.id === choice)) {
		return { kind: "member", botId: choice, reason: "mentioned" };
	}
	const fallback = fallbackBotId ? available.find(member => member.id === fallbackBotId) : undefined;
	const target = fallback ?? available[0];
	return target ? { kind: "member", botId: target.id, reason: "fallback" } : { kind: "none", reason: "no-member" };
}
