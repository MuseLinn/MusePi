/**
 * The bot lane's first run, in the main column.
 *
 * The reference's first-run screen is a PAGE — a mark, one sentence about what
 * a bot is, the primary action, then quieter routes — not a block squeezed into
 * a 260px panel. The panel keeps a one-line hint that points here; this is the
 * door itself.
 *
 * It lives in the column so it disappears the moment a conversation opens: the
 * same `selectedId === null` test that owns the surface owns the intro.
 */

import type { RpcClient } from "@musepi/client-core";
import { t, ThemeWallpaperLayer } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { seedAgentRole } from "@musepi/client-core/src/lib/agent-role";
import { applyBotPackage, freeBotId, parseBotPackage } from "@musepi/client-core/src/lib/bot-identity";
import { pickFile } from "@musepi/client-core/src/lib/electron";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import type { BotIdentity } from "@musepi/pi-coding-agent/bots/store";
import { type ReactNode, useCallback, useState } from "react";
import { BotSettingsDialog } from "./settings";

/** A free default name, so making the first bot is one press. */
function freeName(taken: readonly string[]): string {
	const base = t("agents.botsDefaultName");
	const lower = new Set(taken.map(name => name.trim().toLowerCase()));
	if (!lower.has(base.toLowerCase())) return base;
	for (let index = 2; index < 100; index += 1) {
		const candidate = `${base} ${index}`;
		if (!lower.has(candidate.toLowerCase())) return candidate;
	}
	return `${base} ${Date.now()}`;
}

export function BotLaneFirstRun({
	rpc,
	onCreated,
}: {
	rpc: RpcClient | null;
	/** Open the new bot's conversation — the reference announces it that way. */
	onCreated(sessionId: string): void;
}): ReactNode {
	const [busy, setBusy] = useState(false);
	const [homeWallpaperLoaded, setHomeWallpaperLoaded] = useState(false);

	/**
	 * New bot opens the identity form — the same one the lane's panel opens.
	 *
	 * It used to create a bot under a free default name and jump straight into
	 * its conversation, while the panel asked first. Two doors to one action
	 * behaved differently, and the one on the main page skipped the only moment
	 * a person decides what the bot IS. One form, one behaviour.
	 */
	const [draft, setDraft] = useState<{ id: string; name: string } | null>(null);
	const openDraft = useCallback(async (): Promise<void> => {
		if (!rpc || busy) return;
		setBusy(true);
		try {
			const existing = await rpc.request<BotIdentity[]>("bot.list", {});
			const takenNames = (existing ?? []).map(bot => bot.name);
			const name = freeName(takenNames);
			const id = freeBotId(
				name,
				(existing ?? []).map(bot => bot.id),
			);
			setDraft({ id, name });
		} catch (error) {
			pushActionToast({
				kind: "error",
				message: t("agents.botsSaveFailed"),
				details: error instanceof Error ? error.message : String(error),
			});
		} finally {
			setBusy(false);
		}
	}, [rpc, busy]);

	const importBot = useCallback(async (): Promise<void> => {
		if (!rpc || busy) return;
		const picked = await pickFile({ accept: ["json"], multiple: false });
		const file = picked[0];
		if (!file) return;
		setBusy(true);
		try {
			const read = await rpc.request<{ content: string | null }>("fs.read", { path: file });
			if (!read?.content) throw new Error(t("agents.botsImportUnreadable"));
			let parsed: unknown;
			try {
				parsed = JSON.parse(read.content);
			} catch {
				throw new Error(t("agents.botsImportNotJson"));
			}
			const existing = await rpc.request<BotIdentity[]>("bot.list", {});
			// Same conservative package apply as the panel door: secret-shaped
			// keys refuse the file whole, skills park for review, routines
			// land paused.
			const pack = parseBotPackage(
				parsed,
				(existing ?? []).map(bot => bot.id),
			);
			const id = pack.id;
			await applyBotPackage(rpc, pack);
			const { sessionId } = await rpc.request<{ sessionId: string }>("session.create", { botId: id });
			// Seed before the shell switches: first frame must be the bot lane.
			seedAgentRole(sessionId, { id: "bot", ownerId: id });
			onCreated(sessionId);
		} catch (error) {
			pushActionToast({
				kind: "error",
				message: t("agents.botsImportFailed"),
				details: error instanceof Error ? error.message : String(error),
			});
		} finally {
			setBusy(false);
		}
	}, [rpc, busy, onCreated]);

	return (
		<div className="gui-bot-firstrun" role="status" data-home-wallpaper={homeWallpaperLoaded ? "1" : undefined}>
			<ThemeWallpaperLayer surface="home" onPluginHomeLoadedChange={setHomeWallpaperLoaded} />
			<span className="gui-bot-firstrun-mark" aria-hidden="true">
				{/* A bot face, not a generic sparkle: the thing being created is an
				 *  identity with a face, and this is the only screen that has one
				 *  to show before any exists. */}
				<AgentAvatar state="listening" size={64} seed="bot-first-run" />
			</span>
			<h2 className="gui-bot-firstrun-title">{t("agents.botsFirstTitle")}</h2>
			<p className="gui-bot-firstrun-body">{t("agents.botsFirstBody")}</p>
			<button
				type="button"
				className="gui-btn gui-btn-primary gui-bot-firstrun-action"
				data-bot-firstrun-action="create"
				disabled={rpc === null || busy}
				onClick={() => void openDraft()}
			>
				<span aria-hidden="true">＋</span>
				{t("agents.botsCreate")}
			</button>
			<div className="gui-bot-firstrun-links">
				<button
					type="button"
					className="gui-bot-firstrun-link"
					data-bot-firstrun-action="import"
					disabled={rpc === null || busy}
					onClick={() => void importBot()}
				>
					{t("agents.botsImport")}
				</button>
			</div>
			<p className="gui-bot-firstrun-hint">{t("agents.botsFirstMain")}</p>
			<BotSettingsDialog
				rpc={rpc}
				bot={draft as never}
				draft={draft !== null}
				open={draft !== null}
				onClose={() => setDraft(null)}
				onSaved={identity => {
					setDraft(null);
					// Opening the conversation is the form's own outcome: the bot
					// exists now, and "created" means ready to talk to. A refused
					// create must be SAID: the identity is already written, so
					// swallowing this left the page claiming no bot exists while
					// the list beside it had one. The page stays (the lane now
					// keys on the list, not on this outcome), so the person can
					// press the row that does exist.
					if (!identity?.id) return;
					const client = rpc;
					if (!client) return;
					void client
						.request<{ sessionId: string }>("session.create", { botId: identity.id })
						.then(result => {
							seedAgentRole(result.sessionId, { id: "bot", ownerId: identity.id });
							onCreated(result.sessionId);
						})
						.catch(error => {
							pushActionToast({
								kind: "error",
								message: t("agents.botsStartFailed"),
								details: error instanceof Error ? error.message : String(error),
							});
						});
				}}
			/>
		</div>
	);
}
