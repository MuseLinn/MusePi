/**
 * A brand-new bot's first screen, inside its own conversation.
 *
 * The reference clients put a "set me up" step under a new bot's greeting: one
 * sentence saying what the bot is for, which becomes part of its identity. A
 * bot created here opened onto an empty transcript with nothing to click, so a
 * person who had just named a bot had no way to say what it should DO except to
 * discover the persona editor in settings — and a bot whose identity is empty
 * answers as a generic assistant, which makes the whole lane feel hollow.
 *
 * Two constraints shape this:
 *
 *  - It appears ONLY in the bot lane (`agentRole.id === "bot"`), because a
 *    project session's empty state is a different thing (the hero composer's
 *    start-a-session screen).
 *  - It disappears the moment the person types. The empty transcript is the
 *    only moment this is useful; left hanging over a conversation it would be
 *    the "notice nobody dismissed" shape the design rules forbid.
 *
 * The write goes to `IDENTITY` rather than a new field: a bot's identity IS its
 * persona, it is already folded into the system prompt when the session starts,
 * and it is editable afterwards in Bot settings. A separate "job" field would be
 * a second place that says who the bot is, and the two would drift.
 */

import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { botFace } from "@musepi/client-core/src/lib/bot-face";
import { useBotPhoto } from "@musepi/client-core/src/lib/bot-photo";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { type CSSProperties, type ReactNode, useCallback, useMemo, useState } from "react";

/** The face ids this build can draw — the same list the lane and the settings
 *  dialog already share, so a picked face cannot render three ways. */
const FACE_IDS: readonly string[] = AVATAR_PRESETS.map(preset => preset.id);

/** What this component needs of a bot identity; structural so a test mounts
 *  it without the store. */
export interface BotIntroTarget {
	botId: string;
	/** Shown on the face and in the heading. */
	name: string;
	/** The identity's face token (`preset` or `preset:seed`). Absent means the
	 *  app-wide shape, seeded on the id — the same fallback every older bot
	 *  already has. */
	avatar?: string;
	/** Ring colour around the face, when the identity chose one. */
	color?: string;
	/** Face ink / material, validated by `botFace` at read time. */
	mascotFaceColor?: unknown;
	material?: unknown;
}

/**
 * Save "what this bot is for" as its identity note.
 *
 * `bot.personaWrite` writes ONE part and leaves the other two alone — the same
 * reason the settings dialog edits them separately. The text is stored as-is:
 * the persona is prompt material, not a form field with a format.
 */
export async function saveBotPurpose(rpc: RpcClient, botId: string, purpose: string): Promise<void> {
	const text = purpose.trim();
	if (!text) throw new Error("A bot's purpose cannot be empty.");
	await rpc.request("bot.personaWrite", { id: botId, part: "identity", text });
}

export function BotIntro({
	rpc,
	bot,
	hasMessages,
}: {
	rpc: RpcClient | null;
	/** Null outside the bot lane (a project session) or before the identity
	 *  resolves — both mean "draw nothing". */
	bot: BotIntroTarget | null;
	/** A bot session that already has entries is not new: the intro is a
	 *  first-run screen, not a permanent header. */
	hasMessages: boolean;
}): ReactNode {
	const [purpose, setPurpose] = useState("");
	const [busy, setBusy] = useState(false);
	/** Set after a save so the block can say what happened instead of closing
	 *  silently — the text goes into a prompt, so nothing visible changes. */
	const [saved, setSaved] = useState(false);
	const face = useMemo(
		() =>
			bot
				? botFace(
						{ id: bot.botId, avatar: bot.avatar, mascotFaceColor: bot.mascotFaceColor, material: bot.material },
						FACE_IDS,
					)
				: null,
		[bot],
	);
	const photoSrc = useBotPhoto(rpc, bot?.botId ?? null, face?.preset === "photo");
	const tint = bot?.color ? ({ "--bot-tint": bot.color } as CSSProperties) : undefined;

	const submit = useCallback(async (): Promise<void> => {
		if (!rpc || !bot || busy) return;
		const text = purpose.trim();
		if (!text) return;
		setBusy(true);
		try {
			await saveBotPurpose(rpc, bot.botId, text);
			setSaved(true);
			setPurpose("");
		} catch (error) {
			pushActionToast({
				kind: "error",
				message: t("agents.botsSaveFailed"),
				details: error instanceof Error ? error.message : String(error),
			});
		} finally {
			setBusy(false);
		}
	}, [rpc, bot, busy, purpose]);

	const ready = purpose.trim().length > 0;
	if (!bot || hasMessages || !face) return null;

	return (
		<div className="gui-bot-intro" data-bot-intro={bot.botId}>
			<span className="gui-bot-intro-face" aria-hidden="true" data-bot-face={face.preset ?? ""} style={tint}>
				{/* 64 is one of the engine's two tuned presets (20 and 64); 56 fell
				 *  through to the 32 design and read as a smaller, denser orb than
				 *  the surface around it. The face follows the identity, not just
				 *  the id-as-seed, so a look chosen in the create dialog is the
				 *  same look that greets the first message. */}
				<AgentAvatar
					state="listening"
					size={64}
					seed={face.seed}
					preset={face.preset}
					style={face.style}
					tint={bot.color}
					ink={face.faceColor}
					material={face.material}
					photoSrc={photoSrc}
				/>
			</span>
			<div className="gui-bot-intro-title">{t("agents.botIntroTitle", { name: bot.name })}</div>
			<div className="gui-bot-intro-body">{saved ? t("agents.botIntroSaved") : t("agents.botIntroBody")}</div>
			{/* One line, one button: the reference asks the same question in the
			 *  same shape, and a multi-field form here would be the settings
			 *  dialog in the wrong room. Enter submits — this is one sentence,
			 *  not a paragraph. */}
			<div className="gui-bot-intro-form">
				<input
					className="gui-bot-intro-input"
					value={purpose}
					onChange={event => setPurpose(event.target.value)}
					onKeyDown={event => {
						if (event.key !== "Enter") return;
						event.preventDefault();
						void submit();
					}}
					placeholder={t("agents.botIntroPlaceholder")}
					aria-label={t("agents.botIntroPlaceholder")}
					disabled={busy}
				/>
				{/* Quiet until there is something to save: a primary button that
				 *  cannot be pressed invites the click that does nothing, and the
				 *  accent is the screen's one signal for "this is the action". */}
				<button
					type="button"
					className={`gui-btn gui-btn--small${ready ? " gui-btn-primary" : ""}`}
					disabled={busy || !ready}
					onClick={() => void submit()}
				>
					{t("agents.botIntroSave")}
				</button>
			</div>
			<div className="gui-bot-intro-hint">{t("agents.botIntroHint")}</div>
		</div>
	);
}
