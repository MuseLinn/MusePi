/**
 * 一条连续对话：一个 bot 一个，一个房间一个。
 *
 * 查找只认 owner，不认目录：bot 的会话目录是它自己的身份目录，而项目会话
 * 也可能恰好落在同名路径下，按路径猜会把项目的会话当成 bot 的。
 *
 * bot 与房间共用这一个实现，因为两者问的是同一个问题——「哪条会话属于这个
 * 身份」——而这条规矩只能有一处：owner 标记是唯一判据。分成两份的话，一份
 * 改成「也看 kind」就会与另一份分叉。
 */
import type { SessionOwner } from "@musepi/pi-wire";

/** owner 的两种身份 kind，决定用哪个 id 去匹配。 */
type OwnedKind = "bot" | "group";

function pickOwnedSession(
	rows: readonly { sessionId: string; owner: SessionOwner | null }[],
	kind: OwnedKind,
	id: string,
): string | null {
	for (const row of rows) {
		if (row.owner?.kind === kind && row.owner.id === id) return row.sessionId;
	}
	return null;
}

/** Every session owned by one identity, in row order. Branches promoted from
 *  a bot's conversation carry the same owner, so "the bot's sessions" is a
 *  set, not a single row — deletion needs the whole set. */
export function pickOwnedSessions(
	rows: readonly { sessionId: string; owner: SessionOwner | null }[],
	kind: OwnedKind,
	id: string,
): string[] {
	return rows.filter(row => row.owner?.kind === kind && row.owner.id === id).map(row => row.sessionId);
}

export function pickBotSession(
	rows: readonly { sessionId: string; owner: SessionOwner | null }[],
	botId: string,
): string | null {
	return pickOwnedSession(rows, "bot", botId);
}

export function pickBotSessions(
	rows: readonly { sessionId: string; owner: SessionOwner | null }[],
	botId: string,
): string[] {
	return pickOwnedSessions(rows, "bot", botId);
}

export function pickGroupSession(
	rows: readonly { sessionId: string; owner: SessionOwner | null }[],
	groupId: string,
): string | null {
	return pickOwnedSession(rows, "group", groupId);
}

export function pickGroupSessions(
	rows: readonly { sessionId: string; owner: SessionOwner | null }[],
	groupId: string,
): string[] {
	return pickOwnedSessions(rows, "group", groupId);
}
