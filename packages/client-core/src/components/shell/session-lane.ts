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

export type SessionLane = "project" | "bot";

/** The transcript's lane for a session lane. Two vocabularies exist because a
 *  session's lane is about OWNERSHIP (`project` | `bot`) while a transcript's
 *  is about which reading it wants (`workbench` | `bot`); this is the one place
 *  they are mapped, so no host writes the comparison itself. */
export function toolLaneOfLane(lane: SessionLane): "workbench" | "bot" {
	return lane === "bot" ? "bot" : "workbench";
}

/** The lane one card belongs to. */
export function laneOf(session: Pick<WorkspaceSessionInfo, "kind" | "owner">): SessionLane {
	if (session.kind === "bot") return "bot";
	return session.owner?.kind === "bot" ? "bot" : "project";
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
} {
	const project: WorkspaceSessionInfo[] = [];
	const bot: WorkspaceSessionInfo[] = [];
	for (const session of sessions) {
		if (laneOf(session) === "bot") bot.push(session);
		else project.push(session);
	}
	return { project, bot };
}
