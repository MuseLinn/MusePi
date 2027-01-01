/**
 * Room settings value types shared by the room settings pane, the panel
 * shell contract (PanelShellProps) and the chat surface. Extracted from
 * RoomSettingsPane so the shell contract does not depend on the pane.
 */
import { t } from "@musepi/client-core";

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
	/** Optional explicit workspace folder returned by the daemon. */
	workspace?: string;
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

/**
 * A room's rendered title, computed at the render layer (the stored name is
 * never rewritten). A direct room's stored name was written from the
 * INITIATOR's side ("我 ↔ 对方"), so viewing the same room from the other
 * bot's chat must flip it: with a known viewer who is one of the two
 * members the title reads "我 ↔ other" from whichever side opened it.
 * Without a viewer context (cold restore, search/sidebar entry with no bot
 * lane behind it) there is no "我" to claim, so the title falls back to the
 * neutral member-name join and never flips. An ordinary group's title is
 * untouched: stored name, or the member join when it has none — the same
 * rule the detail pane always used.
 */
export function roomDisplayName(
	room: Pick<RoomSettingsValue, "name" | "dm" | "memberIds">,
	members: ReadonlyArray<{ id: string; name: string }>,
	viewerBotId?: string | null,
): string {
	const nameOf = (id: string): string => members.find(member => member.id === id)?.name ?? id;
	const memberIds = room.memberIds ?? [];
	const joined = memberIds.map(nameOf).join("、");
	if (room.dm === true && memberIds.length === 2) {
		if (viewerBotId && memberIds.includes(viewerBotId)) {
			const other = memberIds.find(id => id !== viewerBotId)!;
			return `${t("agents.directMessageSelf")} ↔ ${nameOf(other)}`;
		}
		return joined || (room.name ?? "").trim();
	}
	// The survivor half of a DM whose peer was deleted (#W260): the stored
	// name still says "我 ↔ <gone>", so name the situation instead.
	if (room.dm === true && memberIds.length === 1) return t("agents.dmDeletedPeerTitle");
	return (room.name ?? "").trim() || joined;
}

/**
 * Viewer-first member order for a DM pair's faces (#W219): the viewing
 * bot leads, matching the flipped title above. Only a two-member room
 * with a known viewer who is one of the two reorders — no viewer (cold
 * restore) and every larger room keep the stored order untouched. The
 * DM capsule head and the island face stack share this one comparator
 * so the two surfaces can never disagree about who leads.
 */
export function viewerFirstMembers<T extends { id: string }>(members: readonly T[], viewerBotId?: string | null): T[] {
	if (!viewerBotId || members.length !== 2) return [...members];
	const viewerAt = members.findIndex(member => member.id === viewerBotId);
	if (viewerAt <= 0) return [...members];
	return [members[viewerAt]!, ...members.filter((_, index) => index !== viewerAt)];
}
