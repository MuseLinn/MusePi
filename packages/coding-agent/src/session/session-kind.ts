/**
 * 会话属于哪条通道、归谁所有。
 *
 * 两个答案都从会话头读，缺失即默认值，因此历史会话不需要迁移：读侧
 * 永远给得出答案，写侧只写真实值。
 */
import type { SessionHeader, SessionKind, SessionOwner } from "@musepi/pi-wire";
import { botNameForListing } from "../bots/store";
import { readGroup } from "../groups/store";

export function sessionKindOf(header: Pick<SessionHeader, "kind"> | null | undefined): SessionKind {
	// A bot or a group session is what the header says; anything else (including
	// a header predating the lanes) is a coding session. Listing the two kinds
	// that are NOT coding keeps a third from silently reading as `coding`.
	const kind = header?.kind;
	return kind === "bot" || kind === "group" ? kind : "coding";
}

/** The lane a header records, from either marker it can carry.
 *
 * `session.forkAt` copies a parent header verbatim, so a bot's marking would
 * ride onto a second session — and `findBotSession` keys on that marking
 * alone. A guard therefore reads both spellings: the lane itself, and the
 * owner (which older writes set without the kind).
 */
export function isBotHeader(
	header: { kind?: SessionHeader["kind"]; owner?: SessionOwner | null } | null | undefined,
): boolean {
	return header?.kind === "bot" || header?.owner?.kind === "bot";
}

export function sessionOwnerOf(header: { owner?: SessionOwner | null } | null | undefined, cwd: string): SessionOwner {
	return header?.owner ?? { kind: "project", id: cwd };
}

/**
 * 一次列举要的房间事实。
 *
 * 与 {@link botAgentFacts} 同形：`kind` 与 `owner` 都指向 `group` 时才算房间。
 * 房间名从 `groups/<id>/group.json` 读，读不到就只报车道——一条坏行不该让
 * 整份列举失败。
 */
export function groupAgentFacts(
	header: { kind?: SessionHeader["kind"]; owner?: SessionOwner | null } | null | undefined,
	agentDir?: string,
): { group: true; groupName?: string; ownerId?: string; groupDm?: boolean } | null {
	const owner = header?.owner;
	if (header?.kind !== "group" || owner?.kind !== "group") return null;
	const group = readGroup(owner.id, agentDir);
	return {
		group: true,
		...(group?.name ? { groupName: group.name } : {}),
		ownerId: owner.id,
		...(group?.dm === true ? { groupDm: true } : {}),
	};
}

/**
 * 一次列举要的 bot 事实：`kind` 与 `owner` 都指向 bot 时才算 bot 会话。
 *
 * 名字在这里读（daemon 侧），不交给客户端 —— 行上名字的归属见
 * `docs/bot-lane.md`。
 * `kind`/`owner` 互相印证：只有一半标记的旧行仍按普通会话处理，不猜。
 * 认不出 owner id 的坏行同样只丢名字：车道照样报出去，列举不会因此失败。
 */
export function botAgentFacts(
	header: { kind?: SessionHeader["kind"]; owner?: SessionOwner | null } | null | undefined,
	agentDir?: string,
): { bot: true; botName?: string; ownerId?: string } | null {
	const owner = header?.owner;
	if (sessionKindOf(header) !== "bot" || owner?.kind !== "bot") return null;
	const name = botNameForListing(owner.id, agentDir);
	// The id travels with the name: a surface that offers "message this bot"
	// needs the address, and a name is not one.
	return name ? { bot: true, botName: name, ownerId: owner.id } : { bot: true, ownerId: owner.id };
}
