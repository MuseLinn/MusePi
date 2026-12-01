/**
 * Placing a room in the lane's list.
 *
 * A room has no flags route of its own — `group.upsert` is the only writer, and
 * it replaces the whole record. So this reads the room first and changes the
 * one field, exactly as the bot lane's rename path does with `bot.upsert`:
 * building `{ id, name, memberIds, pinned }` from scratch would drop the
 * responder, the bulletin and the room's to-do list on every pin.
 */
import type { GroupIdentity } from "@musepi/pi-coding-agent/groups/store";
import type { SlotComponentProps } from "../../lib/slot-host";

type GroupRpc = NonNullable<SlotComponentProps["rpc"]>;

/**
 * Set (or clear) a room's pin.
 *
 * Reads the identity it is about to overwrite. A missing room is refused rather
 * than invented: `group.upsert` would happily create one from the fields this
 * sends, which would turn a stale click into a new room with no members.
 */
export async function pinRoom(rpc: GroupRpc, groupId: string, pinned: boolean): Promise<void> {
	const current = await rpc.request<GroupIdentity | null>("group.get", { id: groupId });
	if (current === null || current === undefined) throw new Error(`group.get returned no room for "${groupId}"`);
	await rpc.request("group.upsert", { ...current, pinned });
}
