/**
 * 会话属于哪条通道、归谁所有。
 *
 * 两个答案都从会话头读，缺失即默认值，因此历史会话不需要迁移：读侧
 * 永远给得出答案，写侧只写真实值。
 */
import type { SessionHeader, SessionKind, SessionOwner } from "@musepi/pi-wire";

export function sessionKindOf(header: Pick<SessionHeader, "kind"> | null | undefined): SessionKind {
	return header?.kind === "bot" ? "bot" : "coding";
}

export function sessionOwnerOf(header: { owner?: SessionOwner | null } | null | undefined, cwd: string): SessionOwner {
	return header?.owner ?? { kind: "project", id: cwd };
}
