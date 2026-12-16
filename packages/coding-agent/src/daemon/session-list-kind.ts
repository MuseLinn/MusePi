/**
 * 项目通道只看项目会话。
 *
 * bot 与群会话的执行目录在自己车道的 `<agentDir>/workspace/<id>`，不是用户的项目；按 cwd 分组会让
 * 同一条会话同时出现在 bot 通道与某个项目里，或让一个不存在的目录变成
 * 隐式项目。
 */
export function projectOnlySessions<T extends { owner?: { kind: string } | null; kind?: string | null }>(
	rows: readonly T[],
): readonly T[] {
	return rows.filter(
		row => row.owner?.kind !== "bot" && row.owner?.kind !== "group" && row.kind !== "bot" && row.kind !== "group",
	);
}
