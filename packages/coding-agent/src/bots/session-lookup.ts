/**
 * 一个 bot 只有一条连续对话。
 *
 * 查找只认 owner，不认目录：bot 的会话目录是它自己的身份目录，而项目会话
 * 也可能恰好落在同名路径下，按路径猜会把项目的会话当成 bot 的。
 */
import type { SessionOwner } from "@musepi/pi-wire";

export function pickBotSession(
	rows: readonly { sessionId: string; owner: SessionOwner | null }[],
	botId: string,
): string | null {
	for (const row of rows) {
		if (row.owner?.kind === "bot" && row.owner.id === botId) return row.sessionId;
	}
	return null;
}
