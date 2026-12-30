/**
 * The bot lane's landing when no bot conversation is open.
 *
 * Entering the lane used to auto-open the main bot's conversation (or the
 * first row's), which cold-loaded a transcript the person never asked for —
 * the stall behind "switching back always opens the first session". The lane
 * now remembers its scene like the workbench does: a bot chat that was open
 * reopens; when none was, this landing shows instead — the bots as faces to
 * pick from, opening one only on the person's own click. The zero-bots case
 * is `BotLaneFirstRun`'s page; this one is only for a populated lane.
 */

import type { RpcClient } from "@musepi/client-core";
import { t, ThemeWallpaperLayer } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { seedAgentRole } from "@musepi/client-core/src/lib/agent-role";
import { botFace } from "@musepi/client-core/src/lib/bot-face";
import { isPhotoAvatar, useBotPhotos } from "@musepi/client-core/src/lib/bot-photo";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { WelcomeStatsCard } from "@musepi/client-ui-composer/src/composer/WelcomeStatsCard";
import type { BotIdentity } from "@musepi/pi-coding-agent/bots/store";
import { type ReactNode, useEffect, useMemo, useState } from "react";

const FACE_IDS: readonly string[] = AVATAR_PRESETS.map(preset => preset.id);

export function BotLaneLanding({
	rpc,
	onOpenBot,
}: {
	rpc: RpcClient | null;
	/** Open the picked bot's conversation (the shell's one open path). */
	onOpenBot(sessionId: string): void;
}): ReactNode {
	const [bots, setBots] = useState<BotIdentity[] | null>(null);
	const [busyId, setBusyId] = useState<string | null>(null);
	const [homeWallpaperLoaded, setHomeWallpaperLoaded] = useState(false);

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<BotIdentity[]>("bot.list", {})
			.then(list => {
				if (alive) setBots(Array.isArray(list) ? list : []);
			})
			.catch(() => {
				if (alive) setBots([]);
			});
		return () => {
			alive = false;
		};
	}, [rpc]);

	const ordered = useMemo(() => {
		if (!bots) return [];
		return [...bots.filter(bot => bot.main === true), ...bots.filter(bot => bot.main !== true)];
	}, [bots]);
	const photoIds = useMemo(() => ordered.filter(bot => isPhotoAvatar(bot.avatar)).map(bot => bot.id), [ordered]);
	const photos = useBotPhotos(rpc, photoIds);

	const open = async (botId: string): Promise<void> => {
		if (!rpc || busyId !== null) return;
		setBusyId(botId);
		try {
			const { sessionId } = await rpc.request<{ sessionId: string }>("session.create", { botId });
			// First frame must be the bot lane, not the coder fallback (see
			// seedAgentRole): seed before the shell switches sessions.
			seedAgentRole(sessionId, { id: "bot", ownerId: botId });
			onOpenBot(sessionId);
		} catch (error) {
			pushActionToast({
				kind: "error",
				message: t("agents.botsStartFailed"),
				details: error instanceof Error ? error.message : String(error),
			});
		} finally {
			setBusyId(null);
		}
	};

	return (
		<div className="gui-bot-firstrun" role="status" data-home-wallpaper={homeWallpaperLoaded ? "1" : undefined}>
			<ThemeWallpaperLayer surface="home" onPluginHomeLoadedChange={setHomeWallpaperLoaded} />
			{/* No decorative mascot/face above this copy (#W457): the empty
			 *  state used to frame a generic, non-customisable bot avatar in a
			 *  ring, which read as a bot you could edit. The pickable faces
			 *  below are the real bots; the page itself stays a short heading,
			 *  a sentence and those choices. */}
			<h2 className="gui-bot-firstrun-title">{t("agents.botsLandingTitle")}</h2>
			<p className="gui-bot-firstrun-body">{t("agents.botsLandingBody")}</p>
			{ordered.length > 0 ? (
				<div className="gui-bot-landing-faces">
					{ordered.map(bot => {
						const face = botFace(bot, FACE_IDS);
						return (
							<button
								key={bot.id}
								type="button"
								className="gui-bot-landing-face"
								data-bot-landing-face={bot.id}
								disabled={rpc === null || busyId !== null}
								onClick={() => void open(bot.id)}
							>
								<AgentAvatar
									state="listening"
									size={64}
									preset={face.preset}
									seed={face.seed}
									style={face.style}
									tint={bot.color}
									ink={face.faceColor}
									material={face.material}
									photoSrc={photos[bot.id]}
								/>
								<span className="gui-bot-landing-face-name">{bot.name}</span>
							</button>
						);
					})}
				</div>
			) : null}
			<WelcomeStatsCard rpc={rpc} scene="bot" bots={ordered} />
		</div>
	);
}
