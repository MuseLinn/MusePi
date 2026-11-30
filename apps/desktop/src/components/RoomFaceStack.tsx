/**
 * A room's face stack, in the header capsule.
 *
 * A single avatar would claim the room is one identity, which is the one thing
 * a room is not. In a private chat the faces are also the way IN to either bot:
 * clicking one opens that bot's own conversation, the reference's behaviour. A
 * group's faces stay decorative — a group is not a shortcut to any one member.
 *
 * Extracted from ChatView's header JSX on purpose: the inline version nested a
 * conditional per face inside a capsule that is already a button, and getting
 * the nesting right in place kept breaking the surrounding tree.
 */
import { type ReactNode, useCallback } from "react";
import { PunkAvatar } from "./avatar-presets";

export interface RoomFace {
	id: string;
	name: string;
}

export function RoomFaceStack({
	members,
	direct,
	onOpenBot,
	max = 2,
	size = 24,
}: {
	members: readonly RoomFace[];
	/** A two-member room: its faces are links to those bots' own chats. */
	direct: boolean;
	/** Open a bot's own conversation. Only used when `direct` is true. */
	onOpenBot?(botId: string): void;
	/** How many faces fit the capsule before they stop being distinguishable. */
	max?: number;
	size?: number;
}): ReactNode {
	const open = useCallback(
		(botId: string) => {
			onOpenBot?.(botId);
		},
		[onOpenBot],
	);

	return (
		<span className="gui-room-faces" aria-hidden={direct ? undefined : "true"}>
			{members.slice(0, max).map(member =>
				direct ? (
					<button
						key={member.id}
						type="button"
						className="gui-room-face gui-room-face--link"
						data-dm-face={member.id}
						aria-label={member.name}
						title={member.name}
						onClick={event => {
							// The capsule is itself a button; this click must not also
							// toggle the agent panel behind it.
							event.stopPropagation();
							open(member.id);
						}}
					>
						<PunkAvatar size={size} seed={member.id} />
					</button>
				) : (
					<span key={member.id} className="gui-room-face">
						<PunkAvatar size={size} seed={member.id} />
					</span>
				),
			)}
		</span>
	);
}
