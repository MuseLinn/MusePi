/**
 * The lane's three boolean writes: pin, main, hidden.
 *
 * One module rather than three helpers on the panel because the bot settings
 * dialog writes the same flag: importing it from `panel` would make the dialog
 * and the panel import each other. The surface is one route — `bot.flags` —
 * because all three marks are fields of the same `bot.json`, so a write must
 * carry only the field it changes and leave the other two alone. That is
 * exactly what `bot.upsert` cannot do: it replaces the record, and a rename
 * that resent the identity would drop every mark it did not resend.
 *
 * The rules live in the daemon's store (one main bot; a hidden bot cannot be
 * main), so nothing here re-derives them.
 */
import type { RpcClient } from "@musepi/client-core";

type BotRpc = RpcClient;

/** The daemon's route for a partial write of the boolean marks. */
export async function writeBotFlags(
	rpc: BotRpc,
	botId: string,
	flags: { pinned?: boolean; main?: boolean; hidden?: boolean; private?: boolean },
): Promise<void> {
	await rpc.request("bot.flags", { id: botId, ...flags });
}

export async function pinBot(rpc: BotRpc, botId: string, pinned: boolean): Promise<void> {
	await writeBotFlags(rpc, botId, { pinned });
}

/**
 * Rewrite the pinned zone's manual order (#W360 item 4): `orderedIds` must
 * name every pinned bot exactly once, front to back. The daemon refuses
 * partial lists rather than guessing at the unlisted.
 */
export async function setBotPinOrder(rpc: BotRpc, orderedIds: readonly string[]): Promise<void> {
	await rpc.request("bot.pinOrder", { orderedIds: [...orderedIds] });
}

export async function setMainBot(rpc: BotRpc, botId: string, main: boolean): Promise<void> {
	await writeBotFlags(rpc, botId, { main });
}

/**
 * Keep a bot out of the lane's list without deleting anything.
 *
 * Hidden is not deleted: the identity, its conversation and its workspace all
 * stay, and the search still finds it — the reference spells that rule out in
 * the switch's own hint.
 */
export async function hideBot(rpc: BotRpc, botId: string, hidden: boolean): Promise<void> {
	await writeBotFlags(rpc, botId, { hidden });
}

/**
 * Retire a bot without deleting it.
 *
 * Hidden and archived both leave the plain list, but they answer different
 * questions. Hidden says "not now, keep it handy"; archived says "this role is
 * finished". The record survives either way — that is the whole point of having
 * the state, since `bot.delete` takes the conversations with it.
 *
 * Its own route (`bot.archive`) rather than a fourth field of `bot.flags`:
 * `flags` writes booleans and this writes a timestamp, and the daemon refuses to
 * archive the main bot, which is a rule about this mark alone.
 */
export async function archiveBot(rpc: BotRpc, botId: string, archived: boolean): Promise<void> {
	await rpc.request("bot.archive", { id: botId, archived });
}
