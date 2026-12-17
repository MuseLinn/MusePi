/**
 * Which seat a session's agent runs in.
 *
 * The role is data, not a label: `id` is the stable contract the daemon
 * publishes (`session.list` rows) and clients read back, while the readable
 * name is localized by the client. A main workbench session is the `coder`;
 * a task subagent keeps its own definition name (`session_init.agent`) so it
 * is never read as the session's coder; an advisor transcript is the
 * `advisor`; a bot session is the `bot`. Sessions recorded before roles
 * existed, and rows with no identity facts at all, fall back to `coder` — the
 * lane the workbench runs.
 *
 * A later lane adds an id here. Consumers already fall back to the id when
 * they have no localized name for it, so an unknown id still renders instead
 * of disappearing.
 */

export type AgentRoleId = "coder" | "subagent" | "advisor" | "bot" | "group";

export interface AgentRole {
	/** Stable role id — a contract and a DOM attribute, never a display string. */
	id: AgentRoleId;
	/** The lane's own agent name: a subagent's definition name
	 *  (`session_init.agent`) or a bot's name. */
	name?: string;
	/** The bot's id, when this role is a bot. A name identifies it on screen;
	 *  an id is what a surface needs to address it (message it, open settings). */
	ownerId?: string;
	/** True on a group-lane role whose room is a two-bot direct message (`dm`):
	 *  the client filters those out of the bot-lane header tab strip (W447). */
	dm?: boolean;
}

/** The workbench lane's agent; also the fallback for a session with no role. */
export const DEFAULT_AGENT_ROLE: AgentRole = { id: "coder" };

/** The identity facts a listing row actually carries about its transcript. */
export interface AgentRoleFacts {
	/** Task subagent transcript (hierarchical child session). */
	subagent?: boolean;
	/** Advisor transcript (`__advisor[.<slug>].jsonl`) — checked first: an
	 *  advisor row is also a child transcript but is not a task subagent. */
	advisor?: boolean;
	/** Room session: a shared timeline over several bots. Checked before `bot`
	 *  because a room is not one identity. */
	group?: boolean;
	/** Bot session (its own lane, alongside subagents) — checked before
	 *  `subagent`: a bot is a top-level identity, and the daemon never marks a
	 *  bot row as a child transcript, so the order is defensive rather than a
	 *  fact the daemon relies on. */
	bot?: boolean;
	/** Bot name recorded by the bot lane. */
	botName?: string;
	/** Room name, when the row is a room's shared timeline. */
	groupName?: string;
	/** The room is a two-bot direct message (`dm` on the group identity). */
	groupDm?: boolean;
	/** The bot's id, when the row knows it: the address a surface needs to act
	 *  on this bot (message it, open its settings), as opposed to its name. */
	ownerId?: string;
	/** Agent definition name recorded in `session_init`. */
	agentName?: string;
}

export function agentRoleOf(facts?: AgentRoleFacts | null): AgentRole {
	if (facts?.advisor === true) return { id: "advisor" };
	if (facts?.group === true) {
		// A room's timeline is its own lane: it belongs to several bots at once,
		// so reading it as one of them would be wrong about all of them.
		return {
			id: "group",
			...(facts.groupName ? { name: facts.groupName } : {}),
			...(facts.ownerId ? { ownerId: facts.ownerId } : {}),
			...(facts.groupDm === true ? { dm: true } : {}),
		};
	}
	if (facts?.bot === true) {
		// `ownerId` is the bot's id, not its display name: a surface that offers
		// to message this bot needs an address, and the name is not one.
		return {
			id: "bot",
			...(facts.botName ? { name: facts.botName } : {}),
			...(facts.ownerId ? { ownerId: facts.ownerId } : {}),
		};
	}
	if (facts?.subagent === true) {
		return facts.agentName ? { id: "subagent", name: facts.agentName } : { id: "subagent" };
	}
	// A fresh object: callers own the result and must not mutate the default.
	return { id: "coder" };
}

/**
 * The label a listing row shows for its session.
 *
 * Order: the stored title (auto-generated or a user rename), the transcript's
 * first user message while auto-titling is on, then the LANE's own name. The
 * last step exists for a bot: its chat is filtered out of the sidebar tree and
 * has no title until it speaks, so without it every client displayed 未命名会话
 * for a bot that already has a name. A `coder`, `subagent` or `advisor` row
 * never borrows a name here — their lane label is the session's title, and a
 * lane name would rename real sessions.
 */
export function sessionRowTitle(input: {
	/** Persisted title slot, when the store has one. */
	title?: string | null;
	/** First user message, already gated on the session's auto-title setting. */
	firstUserMessage?: string | null;
	/** The row's lane. */
	role: AgentRole;
}): string | undefined {
	// A bot chat has no title surface: its row label is the bot's name even
	// when an old auto/user title is still stored on disk.
	if (input.role.id === "bot") {
		const laneName = input.role.name?.trim();
		return laneName ? laneName : undefined;
	}
	const stored = input.title?.trim();
	if (stored) return stored;
	const first = input.firstUserMessage?.trim();
	if (first) return first;
	return undefined;
}
