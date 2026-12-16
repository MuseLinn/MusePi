/**
 * Placing a room in the lane's list (pin + hide).
 *
 * A room has no flags route of its own — `group.upsert` is the only writer, and
 * it replaces the whole record. So these read the room first and change only
 * the requested boolean, exactly as the bot lane's rename path does with
 * `bot.upsert`: building `{ id, name, memberIds, pinned }` from scratch would
 * drop the responder, the bulletin, the room's to-do list, and its sibling flag
 * (`pinned` when hiding, `hidden` when pinning) on every write.
 */

import type { RpcClient } from "@musepi/client-core";
import type { GroupIdentity } from "@musepi/pi-coding-agent/groups/store";

type GroupRpc = RpcClient;

/** Read-modify-write one boolean flag over the whole room identity. */
async function writeRoomFlag(
	rpc: GroupRpc,
	groupId: string,
	flag: Partial<Pick<GroupIdentity, "pinned" | "hidden">>,
): Promise<void> {
	const current = await rpc.request<GroupIdentity | null>("group.get", { id: groupId });
	if (current === null || current === undefined) throw new Error(`group.get returned no room for "${groupId}"`);
	await rpc.request("group.upsert", { ...current, ...flag });
}

/**
 * Set (or clear) a room's pin.
 *
 * Reads the identity it is about to overwrite. A missing room is refused rather
 * than invented: `group.upsert` would happily create one from the fields this
 * sends, which would turn a stale click into a new room with no members.
 */
export async function pinRoom(rpc: GroupRpc, groupId: string, pinned: boolean): Promise<void> {
	await writeRoomFlag(rpc, groupId, { pinned });
}

/**
 * Hide a room from the plain lane list (or bring it back).
 *
 * Same shape as `pinRoom`, including the refusal for a room that is gone. The
 * read carries `pinned` forward, so hiding a pinned room never drops its pin —
 * and showing it again lands it back in its pinned-first place in 群聊. The
 * daemon's `group.upsert` writes an explicit `hidden: false` to clear the flag,
 * so passing the boolean through is what makes un-hiding work.
 */
export async function hideRoom(rpc: GroupRpc, groupId: string, hidden: boolean): Promise<void> {
	await writeRoomFlag(rpc, groupId, { hidden });
}
