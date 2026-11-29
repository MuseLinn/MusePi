/**
 * 项目通道只看项目会话。
 *
 * bot 会话的执行目录是它自己的身份目录，不是用户的项目；按 cwd 分组会让
 * 同一条会话同时出现在 bot 通道与某个项目里，或让一个不存在的目录变成
 * 隐式项目。
 */
export function projectOnlySessions<T extends { owner?: { kind: string } | null }>(rows: readonly T[]): readonly T[] {
	return rows.filter(row => row.owner?.kind !== "bot");
}
