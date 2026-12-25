import type { SessionKind, SessionOwner } from "@musepi/pi-wire";

const BOT_OR_GROUP_WORKSPACE_RE = /(?:^|[\\/])\.musepi[\\/]agent[\\/]workspace[\\/](bot|group)-([^\\/]+)(?:[\\/]|$)/i;

function normalizeMatchPath(p: string): string {
	const replaced = p.replace(/\\/g, "/").replace(/\/+$/, "");
	return /^[A-Za-z]:/.test(replaced) ? replaced.toLowerCase() : replaced;
}

/** True when `cwd` points inside `<agentDir>/workspace/(bot|group)-*`. */
export function isImplicitBotOrGroupWorkspace(cwd: string | null | undefined): boolean {
	if (!cwd) return false;
	return BOT_OR_GROUP_WORKSPACE_RE.test(cwd);
}

/** Extract `{ kind, owner }` from a default `<agentDir>/workspace/(bot|group)-<id>` path. */
export function ownerFromLaneWorkspacePath(
	cwd: string | null | undefined,
): { kind: "bot" | "group"; owner: { kind: "bot" | "group"; id: string } } | null {
	if (!cwd) return null;
	const match = BOT_OR_GROUP_WORKSPACE_RE.exec(cwd);
	if (!match) return null;
	const kind = match[1]!.toLowerCase() as "bot" | "group";
	const id = `${match[1]!.toLowerCase()}-${match[2]!}`;
	return { kind, owner: { kind, id } };
}

export interface OwnershipBotRef {
	id: string;
	currentSessionId?: string;
	parts?: readonly string[];
	workspace?: string;
	defaultWorkspace: string;
}

export interface OwnershipGroupRef {
	id: string;
	currentSessionId?: string;
	parts?: readonly string[];
	workspace?: string;
	defaultWorkspace: string;
}

/**
 * Determine a disk session's durable `{ kind, owner }`.
 * Priority: explicit header owner -> bot/group identity pointers or workspaces -> lane workspace path regex.
 */
export function inferSessionOwnership(
	input: {
		id: string;
		cwd?: string | null;
		kind?: SessionKind;
		owner?: SessionOwner | null;
	},
	context: {
		bots: readonly OwnershipBotRef[];
		groups: readonly OwnershipGroupRef[];
	},
): { kind: SessionKind; owner: SessionOwner | null } {
	if (input.owner?.kind === "bot" || input.owner?.kind === "group") {
		return { kind: input.kind ?? input.owner.kind, owner: input.owner };
	}
	if (input.owner?.kind === "project") {
		return { kind: input.kind ?? "coding", owner: input.owner };
	}

	const normalizedCwd = input.cwd ? normalizeMatchPath(input.cwd) : "";

	for (const bot of context.bots) {
		if (bot.currentSessionId === input.id || bot.parts?.includes(input.id)) {
			return { kind: "bot", owner: { kind: "bot", id: bot.id } };
		}
		if (normalizedCwd) {
			const explicit = bot.workspace?.trim() ? normalizeMatchPath(bot.workspace.trim()) : "";
			const fallback = normalizeMatchPath(bot.defaultWorkspace);
			if (normalizedCwd === explicit || normalizedCwd === fallback) {
				return { kind: "bot", owner: { kind: "bot", id: bot.id } };
			}
		}
	}

	for (const group of context.groups) {
		if (group.currentSessionId === input.id || group.parts?.includes(input.id)) {
			return { kind: "group", owner: { kind: "group", id: group.id } };
		}
		if (normalizedCwd) {
			const explicit = group.workspace?.trim() ? normalizeMatchPath(group.workspace.trim()) : "";
			const fallback = normalizeMatchPath(group.defaultWorkspace);
			if (normalizedCwd === explicit || normalizedCwd === fallback) {
				return { kind: "group", owner: { kind: "group", id: group.id } };
			}
		}
	}

	const fromPath = ownerFromLaneWorkspacePath(input.cwd);
	if (fromPath) return fromPath;

	return { kind: input.kind ?? "coding", owner: null };
}

/**
 * 项目通道只看项目会话。
 *
 * bot 与群会话的执行目录在自己车道的 `<agentDir>/workspace/<id>`，不是用户的项目；按 cwd 分组会让
 * 同一条会话同时出现在 bot 通道与某个项目里，或让一个不存在的目录变成
 * 隐式项目。
 */
export function projectOnlySessions<
	T extends { owner?: { kind: string } | null; kind?: string | null; cwd?: string | null },
>(rows: readonly T[]): readonly T[] {
	return rows.filter(
		row =>
			row.owner?.kind !== "bot" &&
			row.owner?.kind !== "group" &&
			row.kind !== "bot" &&
			row.kind !== "group" &&
			(row.owner?.kind === "project" || !isImplicitBotOrGroupWorkspace(row.cwd)),
	);
}
