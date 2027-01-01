/**
 * The `message_bot` centered marker: one pill in the message flow naming
 * who messaged whom, clickable into the two bots' private chat.
 *
 * A tool card buried this fact — folds hid it inside completed rounds and
 * nothing about it was clickable. The marker is a transcript event, not
 * process: it renders outside any card chrome (ds-bot EventLine / rakazo
 * CollaborationMarker parity), with the peer's face beside its name. The
 * click runs through the host (`openBotDm` reuses the existing DM-room
 * resolution); hosts without that capability get the same pill, inert.
 *
 * Direction: `sent` when this conversation's bot is the sender, `received`
 * when the pill's named peer is the sender. The host tells us which end is
 * "self" via `selfBotId`; without it we cannot tell, and the sent wording
 * (the sender-side history this card lives in) is the honest default.
 *
 * Morph: the click hands the pill element to the host through
 * `data-bot-marker-open` — the host runs the shared-element morph and the
 * navigation inside it (ChatView owns both ends). A host that cannot morph
 * still navigates; the marker never swallows the click.
 */

import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import type { CSSProperties, ReactNode } from "react";
import { t } from "../../i18n/index.js";
import { botFace } from "../../lib/bot-face";
import { tintFromText } from "../../lib/bot-tints";
import type { ToolRenderHost } from "../types";
import { isRecord, str } from "../util";

let botFaceIdsCache: readonly string[] | undefined;

/**
 * Derived on first use, not at module init: this module sits in an import
 * cycle through the composer barrels, and reading AVATAR_PRESETS at init
 * time throws a TDZ ReferenceError from entry orders that reach this module
 * before avatar-presets has initialized.
 */
function botFaceIds(): readonly string[] {
	botFaceIdsCache ??= AVATAR_PRESETS.map(preset => preset.id);
	return botFaceIdsCache;
}

/** Shared-element name for the marker → DM-head morph (ChatView's scene). */
export const BOT_MARKER_TRANSITION = "bot-marker-capsule";

/** Neutral muted tint used when a peer bot has been deleted from the roster. */
const DELETED_BOT_TINT = "var(--tv-faint, var(--fg-faint))";

export function BotMessageMarker({
	peerId,
	peerName,
	host,
	direction = "sent",
}: {
	peerId: string;
	peerName: string;
	host?: ToolRenderHost;
	/** `received` is the receiver lane's centered capsule (an incoming bot
	 *  message renders as that event pill only, its body living in the DM
	 *  transcript); `sent` is the marker on the sender's own tool call. */
	direction?: "sent" | "received";
}): ReactNode {
	const selfId = host?.selfBotId;
	const info = host?.botFaceInfo?.(peerId);
	const selfKnown = selfId !== undefined && selfId.length > 0 && host?.botFaceInfo?.(selfId) !== undefined;
	const isDeleted = selfKnown && peerId.length > 0 && info === undefined;
	const face = botFace({ id: peerId, avatar: info?.avatar }, botFaceIds());
	const tint = isDeleted ? DELETED_BOT_TINT : (info?.color ?? tintFromText(info?.name ?? peerName));
	const received = direction === "received";
	const canOpen =
		!isDeleted && host?.openBotDm !== undefined && selfId !== undefined && selfId.length > 0 && peerId.length > 0;
	const displayName = info?.name ?? peerName;

	const open = (): void => {
		if (!canOpen || !selfId) return;
		// Open the two-bot DM directly as a floating overlay on the host;
		// the top avatar island stays mounted and springs smoothly from the
		// current bot island into the two-bot DM island via useMorphWidth.
		void host!.openBotDm!(selfId, peerId);
	};
	// Also stamp the name so CSS can scope capsule styles per scene class.
	const inner = (
		<>
			{received ? (
				<span className="tv-bot-marker-prefix">{t("tools.botReceivedPrefix")}</span>
			) : (
				<span className="tv-bot-marker-prefix">{t("tools.botMessagedPrefix")}</span>
			)}
			<AgentAvatar
				state="listening"
				size={16}
				preset={face.preset}
				seed={face.seed}
				style={face.style}
				tint={tint}
			/>
			<span className="tv-bot-marker-name" style={{ ["--tv-bot-tint" as string]: tint } as CSSProperties}>
				{displayName}
			</span>
			{isDeleted ? <span className="tv-bot-marker-deleted">({t("tools.botDeletedMark")})</span> : null}
			{received ? <span className="tv-bot-marker-suffix">{t("tools.botReceivedSuffix")}</span> : null}
		</>
	);
	const deletedClass = isDeleted ? " tv-bot-marker--deleted" : "";
	const titleText = isDeleted ? `${displayName} (${t("tools.botDeletedMark")})` : displayName;
	return (
		<div className="tv-bot-marker-row">
			{canOpen ? (
				<button
					type="button"
					className="tv-bot-marker tv-bot-marker--button"
					data-bot-marker=""
					data-bot-marker-peer={peerId}
					title={titleText}
					onClick={() => open()}
				>
					{inner}
				</button>
			) : (
				<span
					className={`tv-bot-marker${deletedClass}`}
					data-bot-marker=""
					data-bot-marker-peer={peerId}
					data-bot-marker-deleted={isDeleted ? "" : undefined}
					title={titleText}
				>
					{inner}
				</span>
			)}
		</div>
	);
}

/**
 * Consolidated centered marker for a consecutive run of bot-to-bot private
 * exchanges (ds-bot `commRunOf` + `EventLine` / rakazo `CollaborationMarker`
 * parity). Each alive peer remains clickable into its own two-bot DM overlay;
 * deleted peers degrade to muted gray with a deleted badge and stay inert.
 */
export function BotExchangeGroupMarker({
	peers,
	count,
	host,
}: {
	peers: readonly { id: string; name: string }[];
	count: number;
	host?: ToolRenderHost;
}): ReactNode {
	if (count <= 1 && peers.length === 1) {
		const only = peers[0]!;
		return <BotMessageMarker direction="received" peerId={only.id} peerName={only.name} host={host} />;
	}
	const selfId = host?.selfBotId;
	const selfKnown = selfId !== undefined && selfId.length > 0 && host?.botFaceInfo?.(selfId) !== undefined;
	const prefix = t("tools.botExchangesPrefix");
	const suffix = t("tools.botExchangesCount", { count: String(count) });
	const joiner = t("tools.botExchangesJoiner");
	return (
		<div className="tv-bot-marker-row">
			<span className="tv-bot-marker tv-bot-marker--group" data-bot-marker="" data-bot-marker-count={String(count)}>
				{prefix ? <span className="tv-bot-marker-prefix">{prefix}</span> : null}
				{peers.map((peer, idx) => {
					const info = host?.botFaceInfo?.(peer.id);
					const isDeleted = selfKnown && peer.id.length > 0 && info === undefined;
					const face = botFace({ id: peer.id, avatar: info?.avatar }, botFaceIds());
					const tint = isDeleted ? DELETED_BOT_TINT : (info?.color ?? tintFromText(info?.name ?? peer.name));
					const displayName = info?.name ?? peer.name;
					const canOpen =
						!isDeleted &&
						host?.openBotDm !== undefined &&
						selfId !== undefined &&
						selfId.length > 0 &&
						peer.id.length > 0;
					const titleText = isDeleted ? `${displayName} (${t("tools.botDeletedMark")})` : displayName;
					const chipInner = (
						<>
							<AgentAvatar
								state="listening"
								size={16}
								preset={face.preset}
								seed={face.seed}
								style={face.style}
								tint={tint}
							/>
							<span
								className="tv-bot-marker-name"
								style={{ ["--tv-bot-tint" as string]: tint } as CSSProperties}
							>
								{displayName}
							</span>
							{isDeleted ? <span className="tv-bot-marker-deleted">({t("tools.botDeletedMark")})</span> : null}
						</>
					);
					return (
						<span key={peer.id || `${peer.name}-${idx}`} className="tv-bot-marker-peer-wrap">
							{idx > 0 ? <span className="tv-bot-marker-joiner">{joiner}</span> : null}
							{canOpen ? (
								<button
									type="button"
									className="tv-bot-marker-peer tv-bot-marker-peer--button"
									data-bot-marker-peer={peer.id}
									title={titleText}
									onClick={() => void host!.openBotDm!(selfId!, peer.id)}
								>
									{chipInner}
								</button>
							) : (
								<span
									className={`tv-bot-marker-peer${isDeleted ? " tv-bot-marker--deleted" : ""}`}
									data-bot-marker-peer={peer.id}
									data-bot-marker-deleted={isDeleted ? "" : undefined}
									title={titleText}
								>
									{chipInner}
								</span>
							)}
						</span>
					);
				})}
				{suffix ? <span className="tv-bot-marker-suffix">{suffix}</span> : null}
			</span>
		</div>
	);
}

/** The peer a message_bot call names, from args first (known before any
 *  result) and the parsed result second — mirrors the old card's sources. */
export function messageBotPeer(
	args: unknown,
	parsed: Record<string, unknown> | null,
): { id: string; name: string } | null {
	const toArg = isRecord(args) ? str(args.to) : undefined;
	const toRes = isRecord(parsed?.to) ? parsed.to : null;
	const resId = str(toRes?.id) ?? str((parsed?.to as { botId?: unknown } | null)?.botId);
	const resName = str(toRes?.name);
	const id = resId ?? toArg ?? "";
	const name = resName ?? toArg ?? "";
	if (!id && !name) return null;
	return { id: id || name, name: name || id };
}
