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
import type { ReactNode } from "react";
import { t } from "../../i18n/index.js";
import { botFace } from "../../lib/bot-face";
import { tintFromText } from "../../lib/bot-tints";
import { morphSurfaceFrom } from "../../lib/view-transition.js";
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

export function BotMessageMarker({
	peerId,
	peerName,
	host,
	direction = "sent",
}: {
	peerId: string;
	peerName: string;
	host?: ToolRenderHost;
	/** `received` exists so an incoming-event surface can reuse the same pill
	 *  with the received wording; the sent tool call is the only wired
	 *  surface today (incoming bot messages are full messages in MusePi,
	 *  not events). */
	direction?: "sent" | "received";
}): ReactNode {
	const selfId = host?.selfBotId;
	const info = host?.botFaceInfo?.(peerId);
	const face = botFace({ id: peerId, avatar: info?.avatar }, botFaceIds());
	const tint = info?.color ?? tintFromText(info?.name ?? peerName);
	const received = direction === "received";
	const canOpen = host?.openBotDm !== undefined && selfId !== undefined && selfId.length > 0 && peerId.length > 0;

	const open = (el: HTMLElement): void => {
		if (!canOpen || !selfId) return;
		// Prefer the shared-element morph into the DM head; the helper falls
		// back to a plain update where view transitions are unavailable, so
		// navigation lands either way. The update stays pending until the
		// DM session is on screen (plus two frames for its head to mount),
		// so the transition's new snapshot actually has the capsule.
		morphSurfaceFrom(
			el,
			BOT_MARKER_TRANSITION,
			async () => {
				await host!.openBotDm!(selfId, peerId);
				await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
			},
			{ surfaceOnly: true, extraClass: "gui-vt-bot-marker" },
		);
	};
	// Also stamp the name so CSS can scope capsule styles per scene class.
	const inner = (
		<>
			{received ? (
				<span className="bot-marker-prefix">{t("tools.botReceivedPrefix")}</span>
			) : (
				<span className="bot-marker-prefix">{t("tools.botMessagedPrefix")}</span>
			)}
			<AgentAvatar
				state="listening"
				size={16}
				preset={face.preset}
				seed={face.seed}
				style={face.style}
				tint={tint}
			/>
			<span className="bot-marker-name" style={{ color: tint }}>
				{peerName}
			</span>
			{received ? <span className="bot-marker-suffix">{t("tools.botReceivedSuffix")}</span> : null}
		</>
	);
	return (
		<div className="bot-marker-row">
			{canOpen ? (
				<button
					type="button"
					className="bot-marker bot-marker--button"
					data-bot-marker=""
					data-bot-marker-peer={peerId}
					title={peerName}
					onClick={e => open(e.currentTarget)}
				>
					{inner}
				</button>
			) : (
				<span className="bot-marker" data-bot-marker="" data-bot-marker-peer={peerId} title={peerName}>
					{inner}
				</span>
			)}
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
