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
 *    lane chats never become header tabs.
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
 * The lane of the open conversation, from its `session.list` row.
 *
 * `unknown` until the row is known (no selection, or the list has not
 * published it yet): syncing on a guess would bounce the shell to the
 * wrong interface on every cold start and every cross-lane open.
 */
export function selectedSessionLaneKind(input: {
	selectedId: string | null;
	roleId: string | undefined;
	metaKnown: boolean;
}): SelectedLaneKind {
	if (input.selectedId === null || !input.metaKnown) return "unknown";
	return isLaneRoleId(input.roleId) ? "lane" : "coder";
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

/** A header tab is a coder-interface affordance; lane chats never tab. */
export function tabEligibleForRole(roleId: string | undefined): boolean {
	return !isLaneRoleId(roleId);
}

/** Row facts `latestCoderSessionId` needs (a `session.list` projection). */
export interface LatestCoderRow {
	id: string;
	roleId?: string;
	updatedAt?: string | number;
	timestamp?: string | number;
	subagent?: boolean;
	advisor?: boolean;
}

function rowTimeMs(value: string | number | undefined): number {
	if (value === undefined) return 0;
	const parsed = typeof value === "number" ? value : Date.parse(value);
	return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * The most recently active coder conversation — where "go home" lands when
 * the open chat is a lane chat. Switching interface switches the displayed
 * session with it; subagent/advisor rows are inspections, not places to
 * land. Null when the workbench has never held a coder chat.
 */
export function latestCoderSessionId(rows: Iterable<LatestCoderRow>, excludeId?: string): string | null {
	let best: LatestCoderRow | null = null;
	let bestAt = -1;
	for (const row of rows) {
		if (row.id === excludeId || isLaneRoleId(row.roleId) || row.subagent === true || row.advisor === true) {
			continue;
		}
		const at = Math.max(rowTimeMs(row.updatedAt), rowTimeMs(row.timestamp));
		if (at > bestAt) {
			best = row;
			bestAt = at;
		}
	}
	return best?.id ?? null;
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
