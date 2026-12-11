import type { RpcClient } from "@musepi/client-core";
import { useEffect, useState } from "react";

/**
 * The bot roster a notification surface reads to face a sender.
 *
 * A note stamps WHO sent it (`meta.member` = the bot's id, `memberLabel` =
 * its name) at raise time; the FACE that identity wears lives in the bot's
 * own record, fetched here over the same daemon bridge the shell hands the
 * bell. The roster is read once per mount and refreshed on `bots.changed`
 * (the bot lane's own cadence, minus its poll: a stale face is cosmetic,
 * a stale list would be wrong data everywhere else).
 *
 * Every row is validated on the way in: the payload crosses a process
 * boundary and outlives builds, so a malformed row degrades to "no face"
 * (the origin glyph stays), never to a crash in the feed.
 */
export interface BotRosterRow {
	id: string;
	name?: string;
	avatar?: string;
	color?: string;
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

export function indexBotRoster(value: unknown): ReadonlyMap<string, BotRosterRow> {
	const out = new Map<string, BotRosterRow>();
	if (!Array.isArray(value)) return out;
	for (const raw of value) {
		if (typeof raw !== "object" || raw === null) continue;
		const row = raw as Record<string, unknown>;
		const id = text(row.id);
		if (!id || out.has(id)) continue;
		out.set(id, {
			id,
			name: text(row.name),
			avatar: text(row.avatar),
			color: text(row.color),
		});
	}
	return out;
}

/** The roster by bot id; empty until the first read lands (faces simply
 *  arrive a beat after the glyphs on a cold mount, as everywhere else). */
export function useBotRoster(rpc: RpcClient | null | undefined): ReadonlyMap<string, BotRosterRow> {
	const [roster, setRoster] = useState<ReadonlyMap<string, BotRosterRow>>(EMPTY_ROSTER);
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		const load = (): void => {
			void rpc
				.request("bot.list", {})
				.then(list => {
					if (alive) setRoster(indexBotRoster(list));
				})
				.catch(() => {
					// No roster, no faces: the glyph fallback carries the row.
				});
		};
		load();
		const off = rpc.addEventListener?.(event => {
			const payload = event.payload as { type?: string } | undefined;
			if (payload?.type === "bots.changed") load();
		});
		return () => {
			alive = false;
			off?.();
		};
	}, [rpc]);
	return roster;
}

const EMPTY_ROSTER: ReadonlyMap<string, BotRosterRow> = new Map();
