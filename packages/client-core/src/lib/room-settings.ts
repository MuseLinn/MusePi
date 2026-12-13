/**
 * Room settings value types shared by the room settings pane, the panel
 * shell contract (PanelShellProps) and the chat surface. Extracted from
 * RoomSettingsPane so the shell contract does not depend on the pane.
 */

/** The rule the daemon understands; mirrored here for the picker. */
export type Responder =
	| { kind: "member"; botId: string }
	| { kind: "everyone" }
	| { kind: "mentions" }
	| { kind: "auto"; fallbackBotId?: string };

export interface RoomSettingsValue {
	id: string;
	name: string;
	memberIds: string[];
	/** Member bots who can change this room's setup. Absent = the first member
	 *  administers (the daemon's own resolution, mirrored for display). */
	adminIds?: string[];
	members?: Array<{ id: string; name: string; avatar?: string; color?: string }>;
	bulletin?: string;
	goal?: { objective: string; status: "active" | "paused" | "done"; byBotId?: string; updatedAt?: number };
	goalRun?: {
		status: "working" | "paused" | "done" | "limit" | "failed";
		coordinatorBotId: string;
		turnCount: number;
		maxTurns: number;
	};
	hold?: boolean;
	responder?: Responder;
	pinned?: boolean;
	hidden?: boolean;
	/** A two-person room. Its responder rule is never consulted: a private chat
	 *  answers with the peer, so the pane explains that instead of offering a
	 *  segmented control whose value could never take effect. */
	dm?: boolean;
	/** Conversation parts (machine-managed by the daemon): current timeline
	 *  session and archived predecessors, oldest first. */
	currentSessionId?: string;
	parts?: string[];
	/** The room's shared list. Owned by the room, edited through `group.todo`. */
	todos?: RoomTodo[];
	/** The task board: assigned work with progress, maintained by members. */
	tasks?: Array<{
		id: string;
		title: string;
		botId?: string;
		status: "open" | "doing" | "done";
		progress?: string;
		byBotId?: string;
		createdAt: number;
		updatedAt: number;
	}>;
	/** The member talking right now, so the roster says who is busy rather
	 *  than only who is a member. */
	busyBotId?: string | null;
}

/** The admins as the daemon resolves them: stored ∩ members, first member when none survive. */
export function roomAdmins(room: Pick<RoomSettingsValue, "memberIds" | "adminIds">): string[] {
	const admins = (room.adminIds ?? []).filter(
		(id, index, all) => room.memberIds.includes(id) && all.indexOf(id) === index,
	);
	return admins.length > 0 ? admins : room.memberIds[0] ? [room.memberIds[0]] : [];
}

/** One item of the room's shared list. */
export interface RoomTodo {
	id: string;
	text: string;
	done?: boolean;
	createdAt: number;
}

/**
 * The whole identity with one field changed.
 *
 * `group.upsert` replaces the record, so sending only the edited field would
 * clear `memberIds` and everything else it omitted — a room that loses its
 * members cannot route at all.
 */
export function withRoomChange(room: RoomSettingsValue, patch: Partial<RoomSettingsValue>): RoomSettingsValue {
	return { ...room, ...patch };
}
