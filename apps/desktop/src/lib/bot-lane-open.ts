/**
 * What "opening a bot" means to the shell, as pure decisions.
 *
 * Several facts used to be derived inline in `app.tsx`, and each one was wrong in
 * a way no component test could see:
 *
 *  - a lane that shows its own conversations (the bot lane) had its destination
 *    cleared whenever a bot was opened, so the rail, header, island and right
 *    pane all switched to the workbench;
 *  - the lane's first-run page was keyed on the open session instead of the
 *    bot list, so a populated lane with no chat open claimed "no bots yet";
 *  - a bot chat fell back to the tree label, which excludes bot rows, so a
 *    named bot read as 未命名会话;
 *  - the interface was whatever destination happened to be latched, so a bot
 *    chat opened from the palette sat in the workbench (coder list left,
 *    header tab on top) and switching destination left the displayed
 *    conversation behind — the interface now follows the conversation, and
 *    lane chats never become header tabs;
 *  - switching interface opened the OTHER lane's first/latest conversation,
 *    so returning to the workbench from the lane landed on the newest coder
 *    chat (cold-opening a session nobody had activated — a visible stall),
 *    and the lane opened the main bot the same way. Each interface now
 *    remembers its own scene — empty (welcome / lane landing) or the exact
 *    conversation it last showed — and a switch restores that scene instead
 *    of inventing one.
 *
 * Keeping the three answers here means each one is a named, testable rule
 * instead of a lambda buried in a 6k-line component.
 */

/** The part of a contributed destination this module needs. */
export interface LaneDestination {
	id: string;
	/** Declared by a lane whose column shows conversations (see
	 *  `ExtensionDestination.keepsLane`). */
	keepsLane?: boolean;
}

/**
 * Whether opening a conversation from the active destination leaves it.
 *
 * A `keepsLane` destination keeps the rail on itself and shows the chat in its
 * own column — that is the bot lane's whole shape. Anything else (a page that
 * merely lists sessions, or no destination at all) hands the conversation to
 * the workbench, which is the sidebar's own path.
 */
export function laneOpenLeavesLane(
	destinations: readonly LaneDestination[],
	activeDestinationId: string | null,
): boolean {
	if (activeDestinationId === null) return true;
	return destinations.find(destination => destination.id === activeDestinationId)?.keepsLane !== true;
}

/**
 * Whether the bot lane's column shows its first-run page.
 *
 * It is a claim about the LIST: with zero bots there is nothing to open, and
 * the page is the door. With bots present the column belongs to a conversation
 * (or, while that conversation opens, to the mount placeholder) — never to a
 * page saying no bot exists. `botCount === null` means the list has not been
 * read yet, which is not evidence of an empty lane.
 */
export function botFirstRunVisible(input: {
	destinationId: string | null;
	/** The open session id, or null. */
	selectedId: string | null;
	/** `bot.list` length, or null before the first read. */
	botCount: number | null;
}): boolean {
	if (input.destinationId !== "bot" || input.selectedId !== null) return false;
	return input.botCount === 0;
}

/** The label facts a `session.list` row exposes for this decision. */
export interface LaneLabelRow {
	title?: string;
	agentRole?: { id: string; name?: string };
}

/** The daemon role ids that make a session a lane (bot) conversation. */
export function isLaneRoleId(roleId: string | undefined): boolean {
	return roleId === "bot" || roleId === "group";
}

/** Which interface the selected conversation belongs to. */
export type SelectedLaneKind = "lane" | "coder" | "unknown";

/**
 * Whether a `sessionMeta` entry is the shell's published `session.list` row
 * for the lane decision.
 *
 * Other writers touch `sessionMeta` for live decorations (paused, unread…)
 * and used to synthesize a row for a session the list had not published yet.
 * Such a row has no `agentRole`; treating it as a published row reads the
 * lane as `coder` and bounces a just-created bot chat out of its interface
 * until the next list poll. A row without a role is not the published row:
 * the caller falls back to the opener's seed (or `unknown`) instead.
 */
export function hasPublishedSessionMeta(row: { agentRole?: unknown } | null | undefined): boolean {
	return row?.agentRole !== undefined && row?.agentRole !== null;
}

/**
 * The lane of the open conversation, from its `session.list` row.
 *
 * `unknown` until the row is known (no selection, or the list has not
 * published it yet): syncing on a guess would bounce the shell to the
 * wrong interface on every cold start and every cross-lane open. The one
 * exception is a synchronous seed (`seedRoleId`, minted by the opener that
 * already knows the lane): a lane seed settles the question before the row
 * lands, so the shell follows the conversation on the first frame instead
 * of flashing the workbench until the next poll. The published row still
 * wins once known.
 */
export function selectedSessionLaneKind(input: {
	selectedId: string | null;
	roleId: string | undefined;
	metaKnown: boolean;
	seedRoleId?: string;
}): SelectedLaneKind {
	if (input.selectedId === null) return "unknown";
	if (input.metaKnown) return isLaneRoleId(input.roleId) ? "lane" : "coder";
	return isLaneRoleId(input.seedRoleId) ? "lane" : "unknown";
}

/**
 * The interface follows the conversation, whichever door opened it.
 *
 * A bot/group chat opened from the palette, a notification or a restore
 * used to land in the workbench: coder session list on the left, a header
 * tab on top, bot transcript in the middle — three surfaces describing
 * three different places. The references keep ONE interface per
 * conversation kind: the lane's panel and column for lane chats (and no
 * header tabs there), the session list and tabs for coder chats. So the
 * selected session's lane picks the destination: lane → `bot`, coder →
 * home (`null`).
 *
 * Returns the destination to apply, or `undefined` for "leave it". The
 * sync is blocked while settings or a page destination owns the shell —
 * it resumes when they close, because those flags are effect deps.
 * Unregistered lane (plugin off): there is no bot interface to sync to,
 * and the chat stays a plain workbench session.
 */
export function destinationForSelectedSession(input: {
	kind: SelectedLaneKind;
	destinationId: string | null;
	laneRegistered: boolean;
	blocked: boolean;
}): string | null | undefined {
	if (input.blocked || input.kind === "unknown") return undefined;
	if (input.kind === "lane") {
		return input.laneRegistered && input.destinationId !== "bot" ? "bot" : undefined;
	}
	return input.destinationId === "bot" ? null : undefined;
}

/** The role facts a selection carries synchronously (see {@link AgentRole}). */
export interface SelectionLaneRole {
	id: string;
	name?: string;
	ownerId?: string;
}

/**
 * The synchronous half of "the interface follows the conversation", taken
 * at the moment of the pick instead of in the effect that follows the
 * paint (W301).
 *
 * Two facts are already known at click time wherever they can be: an
 * opener that minted the session seeded its lane (`seedRoleId`), and the
 * shell's published `session.list` row carries the role for every session
 * it has listed (`metaRole`, authoritative over the seed). Folding both
 * into the selection batch — seed the chat's role from the row when the
 * row knows a lane and no opener seeded, and move the destination in the
 * same commit — makes the FIRST painted frame the destination's own,
 * instead of one workbench frame (coder chrome, home panel) that the
 * post-paint effect then corrects. Anything still unknown stays
 * `unknown`: the effect-side sync above remains the backstop for rows
 * that publish late, and `blocked` defers only the destination move —
 * the seed is still taken, because the chat surface reads it whatever
 * owns the frame around it.
 */
export function selectionLaneSync(input: {
	/** Whether the shell's published row for this session exists. */
	metaKnown: boolean;
	/** That row's `agentRole`, when it carries one. */
	metaRole?: SelectionLaneRole;
	/** The synchronous seed an opener minted for this session, if any. */
	seedRoleId?: string;
	destinationId: string | null;
	laneRegistered: boolean;
	blocked: boolean;
}): { seedRole?: SelectionLaneRole; destination?: string | null } {
	const kind: SelectedLaneKind = input.metaKnown
		? isLaneRoleId(input.metaRole?.id)
			? "lane"
			: "coder"
		: isLaneRoleId(input.seedRoleId)
			? "lane"
			: "unknown";
	return {
		...(input.metaKnown && isLaneRoleId(input.metaRole?.id) && input.metaRole ? { seedRole: input.metaRole } : {}),
		destination: destinationForSelectedSession({
			kind,
			destinationId: input.destinationId,
			laneRegistered: input.laneRegistered,
			blocked: input.blocked,
		}),
	};
}

/** The bot identity facts boot restore needs: which sessions a bot owns. */
export interface BotSessionOwnerRow {
	id: string;
	/** The bot's current conversation part, when parts are recorded. */
	currentSessionId?: string;
	/** Archived conversation parts, oldest first, excluding the current. */
	parts?: readonly string[];
}

/**
 * Which bot owns a session id, per the roster's own bookkeeping.
 *
 * A bot's open chat can be any of its parts: the current part, or one since
 * archived into `parts` by a part switch. Both `bot.list` reads carry the
 * two fields (identities as stored), so this is the bot-side existence
 * proof boot restore needs for a session the workbench list cannot prove.
 */
export function botOwnerOfSession(bots: readonly BotSessionOwnerRow[], sessionId: string): string | null {
	if (!sessionId) return null;
	for (const bot of bots) {
		if (bot.currentSessionId === sessionId || (bot.parts ?? []).includes(sessionId)) return bot.id;
	}
	return null;
}

/** The group facts boot restore needs: which room timeline a session is. */
export interface GroupSessionOwnerRow {
	id: string;
	/** The room's resolved timeline session (`group.list`'s `sessionId` —
	 *  the daemon's owner-scan pick, present even for pre-parts rooms). */
	sessionId?: string | null;
	/** The room's recorded current part, when parts are recorded. */
	currentSessionId?: string;
	/** Archived timeline parts, oldest first, excluding the current. */
	parts?: readonly string[];
}

/**
 * Which room owns a session id, per the `group.list` rows.
 *
 * A room has one shared timeline session; the open chat can be its current
 * part or one since archived into `parts`. The resolved `sessionId` pointer
 * (the daemon's `findGroupSession` pick over the owner scan) covers rooms
 * written before parts existed, whose identity records no pointer yet.
 */
export function groupOwnerOfSession(groups: readonly GroupSessionOwnerRow[], sessionId: string): string | null {
	if (!sessionId) return null;
	for (const group of groups) {
		if (
			group.sessionId === sessionId ||
			group.currentSessionId === sessionId ||
			(group.parts ?? []).includes(sessionId)
		) {
			return group.id;
		}
	}
	return null;
}

/** What one boot-restore tick should do with the persisted session id. */
export type BootRestoreAction = "restore" | "restore-bot" | "restore-group" | "clear" | "wait";

/**
 * Boot restore's per-tick decision (W285, three sources since W286).
 *
 * The persisted id was last opened in whichever interface; the workbench
 * meta table proves coder sessions but a bot chat quit from the lane is not
 * in it, and the old two-way check read that absence as "deleted": it
 * landed on the welcome page and erased the id, so the chat could never
 * come back. Now absence from the meta table only clears the id once BOTH
 * lane rosters have also been read and no source owns it — a deleted bot's
 * or room's session clears exactly as before. `restore-bot`/`restore-group`
 * additionally carry the owner so the caller can seed the lane role before
 * opening: the interface-follows-conversation sync then lands the shell on
 * the Bot destination instead of flashing the workbench. Group fields are
 * optional so older callers keep the two-source reading; the boot tick
 * always passes them.
 */
export function bootRestoreAction(input: {
	/** The session list already proves the persisted id. */
	inMeta: boolean;
	/** The session list has loaded at all (non-empty, as before). */
	metaLoaded: boolean;
	/** Bot roster owner of the persisted id, or null when none/not read yet. */
	botOwnerId: string | null;
	/** A `bot.list` read has completed (successfully) at least once. */
	botListLoaded: boolean;
	/** Room owner of the persisted id, or null when none/not read yet. */
	groupOwnerId?: string | null;
	/** A `group.list` read has completed (successfully) at least once. */
	groupListLoaded?: boolean;
}): BootRestoreAction {
	if (input.inMeta) return "restore";
	if (!input.metaLoaded) return "wait";
	if (input.botOwnerId !== null) return "restore-bot";
	if ((input.groupOwnerId ?? null) !== null) return "restore-group";
	return input.botListLoaded && (input.groupListLoaded ?? false) ? "clear" : "wait";
}

/** A header tab is a coder-interface affordance; lane chats never tab. */
export function tabEligibleForRole(roleId: string | undefined): boolean {
	return !isLaneRoleId(roleId);
}

/**
 * A session row whose lane is a group lane but whose room is a two-bot direct
 * message (`agentRole.dm`). The bot-lane header tab strip lists bots and group
 * rooms only — a DM room is a private side chat with no composer, so it never
 * earns a tab (W447).
 */
export function isDirectRoomSessionRole(role: { id?: string; dm?: boolean } | null | undefined): boolean {
	return role?.id === "group" && role.dm === true;
}

/**
 * One interface's remembered scene: the welcome/landing page (`empty`) or the
 * exact conversation it last showed. Switching to an interface restores its
 * scene — it never opens whatever happens to be first or newest in the other
 * lane, which cold-opens a session nobody asked for (the stall this replaced:
 * "go home" landed on the latest coder chat by timestamp even when the
 * workbench had been left on the welcome page).
 */
export type InterfaceScene = { kind: "empty" } | { kind: "session"; id: string };

/** Both interfaces' scenes. `coder` is the workbench, `lane` the bot lane. */
export interface InterfaceScenes {
	coder: InterfaceScene;
	lane: InterfaceScene;
}

export const EMPTY_SCENES: InterfaceScenes = { coder: { kind: "empty" }, lane: { kind: "empty" } };

/**
 * Fold one selection change into the scenes. A coder selection rewrites only
 * the coder scene, a lane selection only the lane scene — the other
 * interface keeps what it showed. No selection (`null`) empties the scene of
 * the interface the shell is currently in: starting a new task empties the
 * workbench without forgetting the lane's chat, and a lane-local clear
 * (entering the lane on its landing) empties the lane without forgetting the
 * workbench's. `unknown` (row not published yet) records nothing; the effect
 * re-runs when the row lands.
 */
export function recordInterfaceScene(
	scenes: InterfaceScenes,
	input: { kind: SelectedLaneKind; selectedId: string | null; destinationId: string | null },
): InterfaceScenes {
	if (input.selectedId === null) {
		return input.destinationId === "bot"
			? scenes.lane.kind === "empty"
				? scenes
				: { ...scenes, lane: { kind: "empty" } }
			: scenes.coder.kind === "empty"
				? scenes
				: { ...scenes, coder: { kind: "empty" } };
	}
	if (input.kind === "coder") {
		return scenes.coder.kind === "session" && scenes.coder.id === input.selectedId
			? scenes
			: { ...scenes, coder: { kind: "session", id: input.selectedId } };
	}
	if (input.kind === "lane") {
		return scenes.lane.kind === "session" && scenes.lane.id === input.selectedId
			? scenes
			: { ...scenes, lane: { kind: "session", id: input.selectedId } };
	}
	return scenes;
}

/**
 * The scene a switch should land on: the remembered one, unless its session
 * no longer exists (deleted elsewhere while the other interface was shown) —
 * then the interface's empty scene, never a substitute picked from the list.
 * `exists` answers false only when the list is known not to hold the id.
 */
export function resolveLandingScene(scene: InterfaceScene, exists: (id: string) => boolean): InterfaceScene {
	return scene.kind === "session" && !exists(scene.id) ? { kind: "empty" } : scene;
}

/**
 * One session's lane name, used when nothing else names it.
 *
 * The sidebar tree excludes bot rows by design (a bot working in a project
 * folder must not appear inside that project), so the tree cannot label a bot
 * chat. The daemon publishes the bot's own name on the row's `agentRole`, and
 * that is the label: a rename lands with the next poll, and a named bot never
 * falls back to 未命名会话.
 */
export function laneNameOf(row: LaneLabelRow | undefined): string | null {
	if (row?.agentRole?.id !== "bot") return null;
	const name = row.agentRole.name?.trim();
	return name ? name : null;
}

/**
 * Which missing lane sessions are CONFIRMED gone after a `bots.changed`
 * refresh.
 *
 * `bots.changed` fires for every identity edit — avatar, name, settings — not
 * only for deletes. A `session.list` read racing another refresh (or a failed
 * read) can omit a live session for one tick; treating that omission as a
 * delete closes the bot chat the person is editing. Only a missing session
 * whose owning bot/group is also absent from a freshly read roster is gone;
 * when a roster read failed (`null`) nothing is confirmed and the chat stays.
 */
export function confirmedDeletedLaneSessions(input: {
	missing: ReadonlyArray<readonly [string, { agentRole?: { id?: string; ownerId?: string } }]>;
	botIds: ReadonlySet<string> | null;
	groupIds: ReadonlySet<string> | null;
}): string[] {
	const deleted: string[] = [];
	for (const [sessionId, row] of input.missing) {
		const role = row.agentRole;
		if (!role?.ownerId) continue;
		if (role.id === "bot") {
			if (input.botIds !== null && !input.botIds.has(role.ownerId)) deleted.push(sessionId);
			continue;
		}
		if (role.id === "group") {
			if (input.groupIds !== null && !input.groupIds.has(role.ownerId)) deleted.push(sessionId);
		}
	}
	return deleted;
}
