/**
 * Destination state committed when a delayed shell view swap lands.
 *
 * A swap blurs the outgoing surface for 150 ms before the target mounts. The
 * destination latches stay on the outgoing surface for that whole window so
 * the user keeps seeing the lane they are leaving (blurring out) instead of
 * the workbench, which owns the shell whenever no page flag and no lane id is
 * set. The latch is therefore cleared at COMMIT time, never at swap start.
 */

/**
 * Which contributed destination id survives a swap commit.
 *
 * - An explicit `targetId` is a contributed destination that owns a
 *   whole-column page and marks its rail row active through the latch
 *   (PR board). It is set together with the target's page flag.
 * - Otherwise the latch is cleared only if it still holds the destination
 *   the swap started from. A lane picked while the 150 ms leave was in flight
 *   is newer than the swap and must survive instead of being clobbered.
 */
export function committedContributedDestination(state: {
	startedWith: string | null;
	current: string | null;
	targetId?: string;
}): string | null {
	if (state.targetId !== undefined) return state.targetId;
	return state.startedWith !== null && state.current === state.startedWith ? null : state.current;
}

/**
 * The destination Settings returns to when its own Back button closes the
 * shell. While settings is open the rail latch is cleared so the settings nav
 * can own the sidebar slot; without saving the lane that was active before
 * opening, Back landed on the workbench (会话) instead of the bot lane. An
 * explicit navigation that already set a destination wins over the saved one.
 */
export function settingsReturnDestination(state: { saved: string | null; current: string | null }): string | null {
	return state.current ?? state.saved;
}
