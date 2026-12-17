/**
 * 「和另一个 bot 私聊」的入口，挂在 bot 自己的聊天里。
 *
 * 参考实现把它放在消息旁而不是左侧栏：私聊属于「这两个人的对话」，不是一个
 * 舰队成员。放在这里，人是在跟 A 说话时顺手叫上 B，而不是先去列表里找一条
 * 私聊行。
 *
 * 行为：选一个对方 bot → 找到（或新建）这两个人的私聊房间 → 打开它的共享
 * 时间线。房间本身是普通房间，只是成员恰好两个并标了 `dm`（见
 * `groups/store.ts` 的 `isDirectRoom`），所以这里不需要另一套会话机制。
 */

import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { botFace } from "@musepi/client-core/src/lib/bot-face";
import { tintFromText } from "@musepi/client-core/src/lib/bot-tints";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type RoomFace, RoomFaceStack } from "./RoomFaceStack";

/** 一个可选作私聊对象的 bot。 */
interface PeerBot {
	id: string;
	name: string;
}

/** 一个房间行，只要这里用到的字段。 */
interface DirectRoomRow {
	id: string;
	memberIds: string[];
	dm?: boolean;
}

/**
 * 两个 bot 之间私聊房间的 id。
 *
 * 由两个 id 排序拼成，所以同一对人无论从谁的聊天里发起都落在同一个房间上 ——
 * 否则 `A→B` 与 `B→A` 会开出两条时间线，而「私聊」的意义就是那一条。
 * 字符集落在 bot id 允许的范围内（字母、数字、点、横线、下划线）。
 */
export function directRoomId(a: string, b: string): string {
	const [first, second] = [a, b].sort();
	return `dm-${first}-${second}`;
}

/**
 * 找到或建立这两个人的私聊。
 *
 * 先查已有的房间再建：同一个房间被两个入口同时创建时，`group.upsert` 是整份
 * 覆盖，后写的那次会把先写的成员写回来（成员相同，结果一样），但先查能避免
 * 无谓的写。
 */
export async function ensureDirectRoom(
	rpc: RpcClient,
	fromBotId: string,
	toBotId: string,
	names: { from: string; to: string },
	existing: readonly DirectRoomRow[],
): Promise<string> {
	const id = directRoomId(fromBotId, toBotId);
	const known = existing.some(room => room.id === id && room.dm === true);
	if (!known) {
		await rpc.request("group.upsert", {
			id,
			name: `${names.from} ↔ ${names.to}`,
			// The daemon sorts a direct room's members itself, so the room answers
			// the same way whichever side started it. Sending them here unsorted is
			// honest about who initiated; the invariant belongs in one place.
			memberIds: [fromBotId, toBotId],
			dm: true,
		});
	}
	const { sessionId } = await rpc.request<{ sessionId: string }>("session.create", { groupId: id });
	return sessionId;
}

export function BotDirectMessageButton({
	rpc,
	fromBotId,
	others,
	onOpen,
}: {
	rpc: RpcClient | null;
	fromBotId: string;
	others: readonly PeerBot[];
	onOpen?(sessionId: string, roomId: string): void;
}): ReactNode {
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const anchorRef = useRef<HTMLDivElement | null>(null);
	const label = t("agents.directMessage");

	// Close on outside click and Escape: a picker over a conversation must not
	// trap the person in it.
	useEffect(() => {
		if (!open) return;
		const onDown = (event: MouseEvent): void => {
			if (anchorRef.current?.contains(event.target as Node)) return;
			setOpen(false);
		};
		const onKey = (event: KeyboardEvent): void => {
			if (event.key === "Escape") setOpen(false);
		};
		document.addEventListener("mousedown", onDown);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onDown);
			document.removeEventListener("keydown", onKey);
		};
	}, [open]);

	const pick = useCallback(
		async (peer: PeerBot): Promise<void> => {
			if (!rpc || busy) return;
			setBusy(true);
			try {
				const fromName = t("agents.directMessageSelf");
				// Read the room list first: an existing pair must land on the same
				// timeline, and `group.list` is the only authority on that.
				const rooms = await rpc.request<DirectRoomRow[]>("group.list", {});
				const sessionId = await ensureDirectRoom(
					rpc,
					fromBotId,
					peer.id,
					{ from: fromName, to: peer.name },
					Array.isArray(rooms) ? rooms : [],
				);
				setOpen(false);
				onOpen?.(sessionId, directRoomId(fromBotId, peer.id));
			} catch {
				// A failed open leaves the picker where it was; there is nothing
				// useful to say beyond that the room did not open.
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy, fromBotId, onOpen],
	);

	const peers = useMemo(() => others.filter(peer => peer.id !== fromBotId), [others, fromBotId]);
	if (peers.length === 0) return null;

	return (
		<div className="gui-dm-anchor" ref={anchorRef}>
			<button
				type="button"
				className="gui-chat-info-toggle"
				data-bot-action="direct-message"
				aria-haspopup="menu"
				aria-expanded={open}
				aria-label={label}
				title={label}
				disabled={rpc === null || busy}
				onClick={() => setOpen(value => !value)}
			>
				{/* Two overlapping faces: the gesture is "bring another bot in",
				 *  and a pair reads as that faster than a chat glyph does. */}
				<svg viewBox="0 0 24 24" className="h-3.5 w-3.5" aria-hidden="true">
					<circle cx="9" cy="9" r="4" fill="none" stroke="currentColor" strokeWidth="1.6" />
					<path
						d="M3 19c0-3 2.7-5 6-5s6 2 6 5"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.6"
						strokeLinecap="round"
					/>
					<circle cx="17" cy="8" r="3" fill="none" stroke="currentColor" strokeWidth="1.4" opacity="0.7" />
				</svg>
			</button>
			{open && (
				<div className="gui-dm-menu" role="menu" aria-label={label}>
					{peers.map(peer => (
						<button
							key={peer.id}
							type="button"
							role="menuitem"
							className="gui-menu-item gui-dm-item"
							data-dm-peer={peer.id}
							disabled={busy}
							onClick={() => void pick(peer)}
						>
							<span className="gui-dm-face" aria-hidden="true">
								<AgentAvatar state="listening" size={20} seed={peer.id} />
							</span>
							<span>{peer.name}</span>
						</button>
					))}
				</div>
			)}
		</div>
	);
}

const BOT_FACE_IDS: readonly string[] = AVATAR_PRESETS.map(preset => preset.id);

/** The DM head capsule: both bots' faces and tinted names with the swap
 *  glyph between them — the destination rectangle of the message-marker
 *  morph (its CSS carries the shared view-transition-name only under the
 *  morph's scene class). There is no close button on the capsule itself:
 *  leaving the DM room hangs off the island head (#W229, DmIslandCloseButton)
 *  and the bottom-center capsule (DmCloseCapsule). */
export function BotDmCapsule({
	bots,
	onOpenBot,
}: {
	bots: readonly {
		id: string;
		name: string;
		avatar?: string;
		color?: string;
		mascotFaceColor?: unknown;
		material?: unknown;
	}[];
	/** Open one side's own 1v1 chat: each face+name segment becomes a
	 *  button; the ⇄ glyph between them stays inert. Absent = inert
	 *  segments (the pre-existing shape). */
	onOpenBot?(botId: string): void;
}): ReactNode {
	return (
		<span className="gui-bot-dm-capsule" data-bot-dm-capsule="">
			{bots.map((bot, i) => {
				const face = botFace(
					{ id: bot.id, avatar: bot.avatar, mascotFaceColor: bot.mascotFaceColor, material: bot.material },
					BOT_FACE_IDS,
				);
				const tint = bot.color ?? tintFromText(bot.name);
				const segment = (
					<>
						<AgentAvatar
							state="listening"
							size={20}
							preset={face.preset}
							seed={face.seed}
							style={face.style}
							tint={tint}
							ink={face.faceColor}
							material={face.material}
						/>
						<span className="gui-bot-dm-capsule-name" style={{ color: tint }} title={bot.name}>
							{bot.name}
						</span>
					</>
				);
				return (
					<span key={bot.id} className="gui-bot-dm-capsule-bot">
						{i > 0 ? (
							<span className="gui-bot-dm-capsule-swap" aria-hidden="true">
								⇄
							</span>
						) : null}
						{onOpenBot ? (
							<button
								type="button"
								className="gui-bot-dm-capsule-seg"
								data-bot-dm-seg={bot.id}
								aria-label={t("agents.botDirectOpen", { name: bot.name })}
								title={t("agents.botDirectOpen", { name: bot.name })}
								onClick={event => {
									event.stopPropagation();
									onOpenBot(bot.id);
								}}
							>
								{segment}
							</button>
						) : (
							segment
						)}
					</span>
				);
			})}
		</span>
	);
}

/**
 * A group room's centered identity capsule (W447): the room's members as the
 * shared face stack (1 / 2 / 3 fan / 3+N — see RoomFaceStack) beside the room
 * name, in the same single-row capsule geometry as the DM head. Both
 * references show a room as its member faces + room name in one centered
 * header pill (DS Bot's RoomAvatar + room name, Rakazo's GroupAvatar + name);
 * MusePi's old island pill added a status line and a role tag on top, which
 * made the DM and group rooms read as two different headers.
 *
 * The whole capsule is the control into the room's details (the island's old
 * click target: `toggleAgentInfo`); a live goal objective swaps into the name
 * line with the room name kept in the tooltip, as the island did. The pending
 * count badge rides the same corner seat while the pod deck rests folded.
 */
export function BotRoomCapsule({
	members,
	roomName,
	label,
	pendingCount = 0,
	expanded,
	onOpen,
}: {
	members: readonly RoomFace[];
	roomName: string;
	/** Visible name line: a live goal objective swaps in; title stays the room. */
	label?: string;
	pendingCount?: number;
	expanded?: boolean;
	onOpen?(): void;
}): ReactNode {
	const shown = label?.trim() || roomName;
	return (
		<button
			type="button"
			className="gui-bot-dm-capsule gui-room-capsule"
			data-bot-room-capsule=""
			// Stable lane hook (geometry/role tests read [data-agent-role]): the
			// room capsule replaced the group island pill, so it carries the same
			// role mark the pill used to.
			data-agent-role="group"
			aria-expanded={expanded}
			title={roomName}
			onClick={onOpen}
		>
			<span className="gui-room-capsule-faces" aria-hidden="true">
				<RoomFaceStack members={members} direct={false} />
			</span>
			<span className="gui-bot-dm-capsule-name gui-room-capsule-name">{shown}</span>
			<span className="gui-room-capsule-go" aria-hidden="true">
				<svg viewBox="0 0 24 24" className="h-3 w-3">
					<path
						d="M9 6l6 6-6 6"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.8"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
				</svg>
			</span>
			{pendingCount > 0 ? (
				<span className="gui-agent-island-badge" aria-hidden="true">
					{pendingCount}
				</span>
			) : null}
		</button>
	);
}

/**
 * The DM room's bottom-center close capsule (ds-bot parity): a floating
 * pill labeled with the existing back-to-previous-chat copy — clicking
 * runs the same close logic as the island hover button. The row itself is
 * pointer-transparent; only the pill takes clicks. The host renders it as
 * an overlay child of the (relative) chat wrap, outside the scroller, so
 * it stays pinned to the viewport bottom at any scroll depth or content
 * height (#W236; gui-side-panel.css `.gui-dm-close-row`).
 */
export function DmCloseCapsule({ onClose }: { onClose(): void }): ReactNode {
	return (
		<div className="gui-dm-close-row">
			<button
				type="button"
				className="gui-dm-close-capsule"
				data-bot-dm-close-bottom=""
				aria-label={t("agents.directMessageClose")}
				title={t("agents.directMessageClose")}
				onClick={onClose}
			>
				{t("agents.directMessageClose")}
			</button>
		</div>
	);
}

/**
 * The DM island's hover close button (#W229): a small liquid-glass × hung
 * on the island body's top-right edge, revealed while the island or the DM
 * capsule beside it is hovered (CSS in gui-side-panel.css; keyboard reaches
 * it through its own :focus-visible). Clicking runs the same
 * back-to-previous-session logic as the bottom capsule. The host renders
 * this inside `.gui-agent-island-body`, as a sibling of the island pill —
 * never inside the pill button itself.
 */
export function DmIslandCloseButton({ onClose }: { onClose(): void }): ReactNode {
	return (
		<button
			type="button"
			className="gui-dm-island-close"
			data-bot-dm-close-island=""
			aria-label={t("agents.directMessageClose")}
			title={t("agents.directMessageClose")}
			onClick={onClose}
		>
			<svg viewBox="0 0 24 24" className="h-3 w-3" aria-hidden="true">
				<path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
			</svg>
		</button>
	);
}
