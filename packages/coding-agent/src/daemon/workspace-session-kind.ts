/**
 * 工作区卡片的通道与归属。
 *
 * 两者都是可选字段：旧 host 不下发,客户端见到缺失就按 `coding` / 目录归到
 * 项目,所以没有记录归属的行(UUID 反查不出的行)传 `undefined` 而不是 null
 * ——`null` 在 JSON 里会落地,读侧分不清「没有归属」和「字段缺失」。
 */
import type { SessionKind, SessionOwner } from "@musepi/pi-wire";

export function workspaceKindOf(
	row: { kind: SessionKind; owner: SessionOwner | null },
	directRoom: boolean,
): {
	kind: SessionKind;
	owner: SessionOwner | undefined;
	dm?: boolean;
} {
	return { kind: row.kind, owner: row.owner ?? undefined, ...(directRoom ? { dm: true } : {}) };
}

/**
 * 归属的可读名，随卡片一起下发。
 *
 * 手机和网页没有任何一条能查身份的 RPC：它们手里只有这张卡片，而一行 bot
 * 会话如果只显示自动标题，几个 bot 就只剩「新会话」这类看不出是谁的名字。
 * 名字由 host 读一次(true 的改名因此在下一次推送就能到达)，读不到就留空
 * ——客户端据此回退到标题，而不是显示一个空白的名字位。
 */
export function ownerDisplayName(
	owner: SessionOwner | null | undefined,
	lookup: {
		botName(botId: string): string | null;
		groupName(groupId: string): string | null;
	},
): string | undefined {
	if (!owner || owner.kind === "project") return undefined;
	const name = owner.kind === "bot" ? lookup.botName(owner.id) : lookup.groupName(owner.id);
	const trimmed = name?.trim();
	return trimmed ? trimmed : undefined;
}
