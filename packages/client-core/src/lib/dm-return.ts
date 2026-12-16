/**
 * The return target for a two-bot DM room's close capsule.
 *
 * A DM room is a detour, not a destination: leaving it returns to the last
 * conversation the person was on before opening the room (the bot lane, a
 * group, any non-DM session). The tracker must not let the DM session itself
 * become that target while the room list is still resolving — `roomIsDirect`
 * is false for a render or two after the switch, so the old effect recorded
 * the DM session id as "last non-DM"; the close button then compared it with
 * the current session, found them equal, and did nothing.
 */

export interface DmSessionSnapshot {
	sessionId: string | null;
	/** Room id of the current session (agentRole group owner), null otherwise. */
	roomId: string | null;
	/** The resolved room record, only when it is for this roomId. */
	room: { id: string; dm?: boolean } | null;
}

/**
 * Fold one session snapshot into the remembered last non-DM session.
 *
 * - A non-room session is immediately a valid return target.
 * - A room session is recorded only once its own record has loaded and it is
 *   NOT a direct room; while loading (or when it IS a DM) the previous target
 *   is kept.
 */
export function trackLastNonDmSession(previous: string | null, current: DmSessionSnapshot): string | null {
	const sessionId = current.sessionId;
	if (!sessionId) return previous;
	if (current.roomId === null) return sessionId;
	if (current.room?.id === current.roomId && current.room.dm !== true) return sessionId;
	return previous;
}

/** The session a DM close should open, or null when there is nowhere to go. */
export function dmReturnTarget(lastNonDm: string | null, currentSessionId: string | null): string | null {
	if (!lastNonDm || lastNonDm === currentSessionId) return null;
	return lastNonDm;
}

// The remembered target lives at module scope, not in a ChatView ref: the chat
// surface is remounted per opened session (RegionBoundary resetKey), so a ref
// inside it starts null every time the DM opens and the close capsule had no
// target to return to. One renderer has one active chat surface, so one
// remembered session is the whole state.
let rememberedLastNonDm: string | null = null;

/** Fold one snapshot into the renderer-wide last non-DM memory. */
export function rememberLastNonDm(snapshot: DmSessionSnapshot): string | null {
	rememberedLastNonDm = trackLastNonDmSession(rememberedLastNonDm, snapshot);
	return rememberedLastNonDm;
}

/** The remembered target for the DM close capsule, relative to the current session. */
export function dmReturnTargetFromMemory(currentSessionId: string | null): string | null {
	return dmReturnTarget(rememberedLastNonDm, currentSessionId);
}

/** Test helper: forget the memory (simulates a fresh renderer). */
export function resetDmReturnMemory(): void {
	rememberedLastNonDm = null;
}
