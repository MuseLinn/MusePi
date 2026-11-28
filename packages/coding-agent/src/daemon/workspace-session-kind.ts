/**
 * 工作区卡片的通道与归属。
 *
 * 两者都是可选字段：旧 host 不下发,客户端见到缺失就按 `coding` / 目录归到
 * 项目,所以没有记录归属的行(UUID 反查不出的行)传 `undefined` 而不是 null
 * ——`null` 在 JSON 里会落地,读侧分不清「没有归属」和「字段缺失」。
 */
import type { SessionKind, SessionOwner } from "@musepi/pi-wire";

export function workspaceKindOf(row: { kind: SessionKind; owner: SessionOwner | null }): {
	kind: SessionKind;
	owner: SessionOwner | undefined;
} {
	return { kind: row.kind, owner: row.owner ?? undefined };
}
