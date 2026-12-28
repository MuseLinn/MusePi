/**
 * A room's faces, in the header island and anywhere a room needs a face.
 *
 * HOW MANY is the design question, and the reference answers it per count
 * rather than by clipping a fixed stack:
 *
 * - **1** — one face at full size; there is nothing to stack.
 * - **2** — two faces side by side, touching by a quarter. A pair reads as a
 *   conversation; more overlap reads as one smudged picture.
 * - **3** — three in a fan, the middle one raised. A fan is what makes three
 *   read as a group rather than a queue.
 * - **4+** — the first three plus a `+N` badge. The badge is the honest answer:
 *   four 22px faces in a 40px slot are three pixels each.
 *
 * In a private chat every face is also a way IN to that bot's own
 * conversation; in a group the faces are decoration, because a group is not a
 * shortcut to any one member.
 *
 * Faces render through the same `botFace` preset path as the DM capsule
 * (BotDmCapsule): a bot that picked a face shows that face here too, instead
 * of every room member collapsing to a seeded generic orb.
 */
import { t } from "@musepi/client-core";
import { botFace } from "@musepi/client-core/src/lib/bot-face";
import { tintFromText } from "@musepi/client-core/src/lib/bot-tints";
import { viewerFirstMembers } from "@musepi/client-core/src/lib/room-settings";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { type CSSProperties, type ReactNode, useCallback } from "react";

export interface RoomFace {
	id: string;
	name: string;
	/** The bot's chosen face (`preset` / `preset:seed` / `family/style`), when
	 *  the caller has the full identity — absent keeps the seeded orb. */
	avatar?: string;
	/** The bot's tint colour, when known; the name-derived tint is the fallback. */
	color?: string;
	/** Face ink / material, validated by `botFace` at read time. */
	mascotFaceColor?: unknown;
	material?: unknown;
}

let botFaceIdsCache: readonly string[] | undefined;

/** Derived on first use, not at module init: this module sits in an import
 *  cycle through the composer barrels, and reading AVATAR_PRESETS at init
 *  time throws a TDZ ReferenceError from entry orders that reach here before
 *  avatar-presets has initialized (the bot-marker failure mode). */
function botFaceIds(): readonly string[] {
	botFaceIdsCache ??= AVATAR_PRESETS.map(preset => preset.id);
	return botFaceIdsCache;
}

export function faceForRoomMember(member: RoomFace): {
	preset?: string;
	seed: string;
	style?: string;
	tint: string;
	faceColor?: "white" | "black";
	material?: "fluffy" | "matte" | "metallic" | "bead";
} {
	const face = botFace(
		{ id: member.id, avatar: member.avatar, mascotFaceColor: member.mascotFaceColor, material: member.material },
		botFaceIds(),
	);
	return { ...face, tint: member.color ?? tintFromText(member.name) };
}

/** How many faces the island draws, and whether the rest are counted. */
export type FaceLayout =
	| { kind: "single" }
	| { kind: "pair" }
	| { kind: "fan" }
	| { kind: "overflow"; shown: number; rest: number };

/**
 * The layout for a member count.
 *
 * Exported because the rule is the design decision, and it should be testable
 * without a DOM: `4+` collapsing to `3 + N` is a fact about the room, not
 * about CSS.
 */
export function faceLayoutFor(count: number): FaceLayout {
	if (count <= 1) return { kind: "single" };
	if (count === 2) return { kind: "pair" };
	if (count === 3) return { kind: "fan" };
	return { kind: "overflow", shown: 3, rest: count - 3 };
}

/** Per-slot geometry: a fan needs each face nudged up or down. */
function faceOffset(index: number, total: number, fan: boolean): CSSProperties | undefined {
	if (!fan) return undefined;
	// The middle face rides highest; the outer two sit lower. Three levels, not
	// a slope, so the trio reads as a group standing together.
	if (total === 3) return { transform: `translateY(${index === 1 ? -2 : 1}px)` };
	return undefined;
}

export function RoomFaceStack({
	members,
	direct,
	onOpenBot,
	viewerId,
	/** 20, not 22: the orb engine tunes 20/32/64 as separate designs, and a 22
	 *  box would render the 20 design into a slightly larger canvas. The CSS
	 *  slot stays 22px, so the face centres inside it. */
	size = 20,
}: {
	members: readonly RoomFace[];
	/** A two-member room: its faces are links to those bots' own chats. */
	direct: boolean;
	/** Open a bot's own conversation. Only used when `direct` is true. */
	onOpenBot?(botId: string): void;
	/** The viewing bot in a DM (#W219): leads the pair, same comparator as
	 *  the DM capsule head. Absent (cold restore) or a group: stored order. */
	viewerId?: string;
	size?: number;
}): ReactNode {
	const open = useCallback((botId: string) => onOpenBot?.(botId), [onOpenBot]);
	// DM pairs lead with the viewer; groups and viewer-less stacks keep
	// the stored order (viewerFirstMembers itself guards the pair case).
	const ordered = direct ? viewerFirstMembers(members, viewerId) : members;
	const layout = faceLayoutFor(ordered.length);
	const shown = layout.kind === "overflow" ? ordered.slice(0, layout.shown) : ordered;
	const fan = layout.kind === "fan";

	return (
		<span className={`gui-room-faces gui-room-faces--${layout.kind}`} aria-hidden={direct ? undefined : "true"}>
			{shown.map((member, index) => {
				const face = faceForRoomMember(member);
				const avatar = (
					<AgentAvatar
						state="listening"
						size={size}
						preset={face.preset}
						seed={face.seed}
						style={face.style}
						tint={face.tint}
						ink={face.faceColor}
						material={face.material}
					/>
				);
				return direct ? (
					<button
						key={member.id}
						type="button"
						className="gui-room-face gui-room-face--link"
						style={faceOffset(index, shown.length, fan)}
						data-dm-face={member.id}
						// The face is a way IN, not decoration: naming only the bot
						// leaves the gesture undiscoverable — a face that does nothing
						// when pressed is indistinguishable from one that opens the bot.
						aria-label={t("agents.botDirectOpen", { name: member.name })}
						title={t("agents.botDirectOpen", { name: member.name })}
						onClick={event => {
							// The island is itself a button; this click must not also
							// toggle the agent panel behind it.
							event.stopPropagation();
							open(member.id);
						}}
					>
						{avatar}
					</button>
				) : (
					<span
						key={member.id}
						className="gui-room-face"
						style={faceOffset(index, shown.length, fan)}
						title={member.name}
					>
						{avatar}
					</span>
				);
			})}
			{/* The count, not a fourth six-pixel face: at this size a face carries
			 *  no identity, and "+5" is information where a sliver is noise. */}
			{layout.kind === "overflow" ? (
				<span className="gui-room-face gui-room-face--count" title={ordered.map(m => m.name).join("、")}>
					{`+${layout.rest}`}
				</span>
			) : null}
		</span>
	);
}
