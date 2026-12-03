/**
 * The right-hand management surface for a bot that is already open.
 *
 * A bot chat used to keep the coding-session inspector in this column, because
 * `panel.shell` always mounted ContextPanel and only rooms had a dedicated
 * pane. This is that missing surface: the bot's face, its name, the model and
 * preset it runs with, and a way into the settings dialog that already edits
 * the identity. It is not a second editor and it does not grow Skills, Access
 * or Voice tabs — those stay out of this column on purpose.
 *
 * Clicking the avatar opens an inline appearance editor in this column (the
 * same face grid and circular colour dots the create dialog uses) and writes
 * through `bot.upsert` of the whole identity, live. The identity head still
 * uses `gui-agent-info-head` so the capsule morph finds
 * `.gui-agent-info-head > .gui-agent-avatar`.
 */

import { t } from "@musepi/client-core";
import type { BotIdentity } from "@musepi/pi-coding-agent/bots/store";
import { type CSSProperties, type KeyboardEvent, type ReactNode, useMemo, useRef, useState } from "react";
import { pushActionToast } from "../lib/action-toast";
import { AORA_BODY_IDS } from "../lib/aora-bodies";
import { botFace } from "../lib/bot-face";
import { encodeBotAvatar, randomPreset, randomTint, tintFromText } from "../lib/bot-tints";
import type { RpcClient } from "../lib/rpc";
import { BotAppearancePicker } from "../plugins/bot-lane/appearance";
import { BotSettingsDialog } from "../plugins/bot-lane/settings";
import { Icon } from "../vendor/oc-icons";
import { AgentAvatar } from "./AgentAvatar";
import { AVATAR_PRESETS } from "./avatar-presets";

const FACE_IDS: readonly string[] = AVATAR_PRESETS.map(preset => preset.id);

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function BotManagePane({
	rpc,
	bot,
	onSaved,
}: {
	rpc: RpcClient;
	bot: BotIdentity;
	onSaved?(next: BotIdentity): void;
}): ReactNode {
	const [editing, setEditing] = useState(false);
	const [appearOpen, setAppearOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const snapshot = useRef<{ avatar: string; color: string }>({ avatar: bot.avatar ?? "", color: bot.color ?? "" });
	const face = useMemo(() => botFace(bot, FACE_IDS), [bot]);
	const tintColor = bot.color?.trim() || tintFromText(bot.name || bot.id);
	const tint = { "--bot-tint": tintColor } as CSSProperties;
	const model = bot.model?.trim() ? bot.model : t("agents.botsModelInherit");
	const preset = bot.preset?.trim() ? bot.preset : t("agents.botsPresetInherit");
	const folder = bot.workspace?.trim() ? bot.workspace : t("agents.botManageOwnFolder");
	const badges = [
		bot.main === true ? t("agents.botsMain") : null,
		bot.pinned === true ? t("agents.botsPinned") : null,
		bot.hidden === true ? t("agents.botsHide") : null,
	].filter((item): item is string => item !== null);

	const writeLook = async (next: { avatar?: string; color?: string }): Promise<void> => {
		if (busy) return;
		setBusy(true);
		try {
			const current = (await rpc.request<BotIdentity | null>("bot.get", { id: bot.id })) ?? bot;
			const identity: BotIdentity = {
				...current,
				avatar: next.avatar !== undefined ? next.avatar || undefined : current.avatar,
				color: next.color !== undefined ? next.color || undefined : current.color,
			};
			await rpc.request("bot.upsert", identity);
			onSaved?.(identity);
		} catch (error) {
			pushActionToast({
				kind: "error",
				message: t("agents.botsSaveFailed"),
				details: errorText(error),
			});
		} finally {
			setBusy(false);
		}
	};

	const openAppear = (): void => {
		snapshot.current = { avatar: bot.avatar ?? "", color: bot.color ?? "" };
		setAppearOpen(true);
	};

	const onHeadKey = (event: KeyboardEvent<HTMLElement>): void => {
		if (event.key !== "Enter" && event.key !== " ") return;
		event.preventDefault();
		if (appearOpen) setAppearOpen(false);
		else openAppear();
	};

	const pickPreset = (id: string): void => {
		void writeLook({
			avatar: encodeBotAvatar(id, face.seed, bot.id, id === "aora" ? face.style : undefined),
			color: tintColor,
		});
	};

	const pickColor = (hex: string): void => {
		void writeLook({
			avatar: encodeBotAvatar(face.preset, face.seed, bot.id, face.style),
			color: hex,
		});
	};

	const shuffle = (): void => {
		const nextPreset = randomPreset(FACE_IDS, face.preset);
		const nextColor = randomTint(tintColor);
		const nextStyle = nextPreset === "aora" ? randomPreset(AORA_BODY_IDS, face.style) : undefined;
		void writeLook({
			avatar: encodeBotAvatar(nextPreset, face.seed, bot.id, nextStyle),
			color: nextColor,
		});
	};

	return (
		<div
			className="gui-agent-info gui-bot-manage"
			data-bot-manage={bot.id}
			data-bot-appear-open={appearOpen ? "true" : "false"}
		>
			<header
				className="gui-agent-info-head gui-bot-manage-head"
				data-agent-role="bot"
				data-bot-face={face.preset ?? ""}
				data-bot-appear-toggle=""
				style={tint}
				role="button"
				tabIndex={0}
				aria-label={t("agents.botsLookEdit")}
				aria-expanded={appearOpen}
				onClick={() => {
					if (appearOpen) setAppearOpen(false);
					else openAppear();
				}}
				onKeyDown={onHeadKey}
			>
				<AgentAvatar
					state="listening"
					size={72}
					seed={face.seed}
					preset={face.preset}
					style={face.style}
					tint={tintColor}
				/>
				<div className="gui-agent-info-identity">
					<span className="gui-agent-info-name" title={bot.name}>
						{bot.name}
					</span>
					{badges.length > 0 ? <span className="gui-agent-role-tag">{badges.join(" · ")}</span> : null}
				</div>
			</header>

			{appearOpen ? (
				<BotAppearancePicker
					preset={face.preset}
					style={face.style}
					seed={face.seed}
					color={tintColor}
					onPickPreset={pickPreset}
					onPickStyle={id =>
						void writeLook({ avatar: encodeBotAvatar("aora", face.seed, bot.id, id), color: tintColor })
					}
					onPickColor={pickColor}
					onRandom={shuffle}
					onReset={() => void writeLook(snapshot.current)}
					onDone={() => setAppearOpen(false)}
				/>
			) : (
				<section className="gui-agent-info-section">
					<div className="gui-agent-info-row" title={model}>
						<Icon name="ai-agent" className="gui-agent-info-row-icon" />
						<span className="gui-agent-info-row-label">{t("agents.botsFieldModel")}</span>
						<span className="gui-agent-info-row-value">{model}</span>
					</div>
					<div className="gui-agent-info-row" title={preset}>
						<Icon name="sparkling" className="gui-agent-info-row-icon" />
						<span className="gui-agent-info-row-label">{t("agents.botsFieldPreset")}</span>
						<span className="gui-agent-info-row-value">{preset}</span>
					</div>
					<div className="gui-agent-info-row" title={folder}>
						<Icon name="folder" className="gui-agent-info-row-icon" />
						<span className="gui-agent-info-row-label">{t("agents.botsWorkspace")}</span>
						<span className="gui-agent-info-row-value">{folder}</span>
					</div>
				</section>
			)}

			<div className="gui-bot-manage-actions">
				<button type="button" className="gui-btn" data-bot-manage-edit="" onClick={() => setEditing(true)}>
					{t("agents.botsSettings")}
				</button>
			</div>

			<BotSettingsDialog
				rpc={rpc}
				bot={bot}
				open={editing}
				onClose={() => setEditing(false)}
				onSaved={next => {
					onSaved?.(next);
					setEditing(false);
				}}
			/>
		</div>
	);
}
