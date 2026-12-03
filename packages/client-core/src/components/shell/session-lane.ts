/**
 * Which lane a workspace card belongs to, decided once for every client.
 *
 * The desktop sidebar reads `session.list` and groups by project directory. The
 * phone and the browser read the `workspace` frame instead, and neither has a
 * project tree — so the same fact has to reach them on the card, or each client
 * invents its own answer.
 *
 * The answer is the OWNER, never the directory: a bot's workspace may be a real
 * project folder (its `bot.json` can name one), and grouping by `cwd` would put
 * that bot in the project list beside the lane it belongs to. A card with no
 * recorded owner is a project session — older hosts omit the field, and a
 * session predating the lanes has no lane.
 */
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";

export type SessionLane = "project" | "bot" | "group";

/** The transcript's lane for a session lane. Two vocabularies exist because a
 *  session's lane is about OWNERSHIP (`project` | `bot`) while a transcript's
 *  is about which reading it wants (`workbench` | `bot`); this is the one place
 *  they are mapped, so no host writes the comparison itself. */
export function toolLaneOfLane(lane: SessionLane): "workbench" | "bot" {
	// A room's transcript reads like a bot's: several identities talking, with
	// their tool work folded away. Only the project lane is a workbench.
	return lane === "project" ? "workbench" : "bot";
}

/** The lane one card belongs to.
 *
 * A room's shared timeline is its own lane, not a bot's: it belongs to several
 * identities at once, so filing it under one of them would hide it from the
 * others. Both markers are read for the same reason as before — a card from an
 * older host carries only one of them.
 */
export function laneOf(session: Pick<WorkspaceSessionInfo, "kind" | "owner">): SessionLane {
	if (session.kind === "group" || session.owner?.kind === "group") return "group";
	if (session.kind === "bot" || session.owner?.kind === "bot") return "bot";
	return "project";
}

/**
 * Split cards into the two lanes, each keeping the host's order.
 *
 * Returns both lists even when one is empty, so a caller renders the bot
 * heading only when it has rows.
 */
export function partitionByLane(sessions: readonly WorkspaceSessionInfo[]): {
	project: WorkspaceSessionInfo[];
	bot: WorkspaceSessionInfo[];
	group: WorkspaceSessionInfo[];
} {
	const project: WorkspaceSessionInfo[] = [];
	const bot: WorkspaceSessionInfo[] = [];
	const group: WorkspaceSessionInfo[] = [];
	for (const session of sessions) {
		const lane = laneOf(session);
		if (lane === "bot") bot.push(session);
		else if (lane === "group") group.push(session);
		else project.push(session);
	}
	return { project, bot, group };
}

/**
 * Whether a lane surfaces the compaction it performs.
 *
 * The workbench keeps its compaction marks: a coding run's context rewrite is
 * a fact the person may need to reason about. A bot conversation reads as one
 * continuous exchange, so a "compacting context" toast or a status line there
 * is process leaking into a chat — the reference implementation hides exactly
 * that mark. Compaction still *runs*; only the marks are withheld.
 */
export function showsCompactionMarks(lane: SessionLane): boolean {
	return lane === "project";
}

/**
 * The lane a session HEADER records, for callers that hold a header before any
 * session-list row exists (a freshly opened chat / a guest's snapshot).
 *
 * Same markers and same answer as {@link laneOf}: both the `kind` and the
 * `owner` are read because an older write may carry only one of them, and a
 * header with neither is a project session.
 */
export function laneOfHeader(
	header: { kind?: string; owner?: { kind?: string } | null } | null | undefined,
): SessionLane {
	if (header?.kind === "group" || header?.owner?.kind === "group") return "group";
	if (header?.kind === "bot" || header?.owner?.kind === "bot") return "bot";
	return "project";
}
