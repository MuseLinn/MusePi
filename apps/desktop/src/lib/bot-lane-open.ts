/**
 * What "opening a bot" means to the shell, as pure decisions.
 *
 * Three facts used to be derived inline in `app.tsx`, and each one was wrong in
 * a way no component test could see:
 *
 *  - a lane that shows its own conversations (the bot lane) had its destination
 *    cleared whenever a bot was opened, so the rail, header, capsule and right
 *    pane all switched to the workbench;
 *  - the lane's first-run page was keyed on the open session instead of the
 *    bot list, so a populated lane with no chat open claimed "no bots yet";
 *  - a bot chat fell back to the tree label, which excludes bot rows, so a
 *    named bot read as 未命名会话.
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
