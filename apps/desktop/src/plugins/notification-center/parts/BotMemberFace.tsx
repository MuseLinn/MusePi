import type { RpcClient } from "@musepi/client-core";
import { botFace } from "@musepi/client-core/src/lib/bot-face";
import { isPhotoAvatar, useBotPhotos } from "@musepi/client-core/src/lib/bot-photo";
import type { NotificationHistoryEntry } from "@musepi/client-core/src/lib/notification-history";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import type { ReactNode } from "react";
import { useMemo } from "react";
import { type BotRosterRow, useBotRoster } from "./bot-roster";

/** The face ids this build can draw — the same table the bot lane reads, so
 *  a bot's chosen face means the same thing on every surface. */
const FACE_IDS: readonly string[] = AVATAR_PRESETS.map(preset => preset.id);

/**
 * A sender's face for a notification row: the bot's own avatar (its chosen
 * preset/photo, seeded on its id) at feed size, drawn by the same
 * `AgentAvatar` the lane and the chat header use. Idle state — a note is
 * history speaking, not a live presence to animate against.
 *
 * Returns null for an unknown sender: the caller keeps the origin glyph,
 * so a note from a deleted bot (or a group sender this roster does not
 * carry) still reads cleanly.
 */
export function BotMemberFace({
	row,
	photoSrc,
	size = 20,
}: {
	row: BotRosterRow | undefined;
	/** Data URL for a photo face, fetched by the host (`bot.avatarRead`). */
	photoSrc?: string;
	size?: number;
}): ReactNode {
	if (!row) return null;
	const face = botFace(row, FACE_IDS);
	return (
		<span className="gui-notification-avatar" aria-hidden="true">
			<AgentAvatar
				state="listening"
				size={size}
				preset={face.preset}
				seed={face.seed}
				style={face.style}
				tint={row.color}
				photoSrc={photoSrc}
			/>
		</span>
	);
}

/**
 * A notification member's presentation (W445): the bot's own face avatar,
 * its display label and its configured tint. The tint lets the caller paint
 * the sender label in the bot's colour so two bots' notes read apart by name.
 */
export interface NotificationMember {
	avatar?: ReactNode;
	label?: string;
	color?: string;
}

/**
 * The member resolver the feed/detail props take: roster + photo faces for
 * the bots actually on the roster. Undefined without a bridge — the glyph
 * fallback is the honest render then.
 */
export function useMemberResolver(
	rpc: RpcClient | null | undefined,
): ((entry: NotificationHistoryEntry) => NotificationMember | undefined) | undefined {
	const roster = useBotRoster(rpc);
	const photoIds = useMemo(
		() => [...roster.values()].filter(row => isPhotoAvatar(row.avatar)).map(row => row.id),
		[roster],
	);
	const photos = useBotPhotos(rpc ?? null, photoIds);
	return useMemo(() => {
		if (!rpc) return undefined;
		return (entry: NotificationHistoryEntry): NotificationMember | undefined => {
			const member = entry.meta?.member;
			if (!member) return undefined;
			const row = roster.get(member);
			if (!row) return undefined;
			return {
				avatar: <BotMemberFace row={row} photoSrc={photos[member]} />,
				label: row.name ?? entry.meta?.memberLabel,
				color: row.color,
			};
		};
	}, [rpc, roster, photos]);
}
