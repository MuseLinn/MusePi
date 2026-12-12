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
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";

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
	onOpen?(sessionId: string): void;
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
				onOpen?.(sessionId);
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
