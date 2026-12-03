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
 * The identity head reuses `gui-agent-info-head` so the capsule morph still
 * finds `.gui-agent-info-head > .gui-agent-avatar` when the panel opens or
 * folds, the same way the workbench inspector does.
 */
import { t } from "@musepi/client-core";
import type { BotIdentity } from "@musepi/pi-coding-agent/bots/store";
import { type CSSProperties, type ReactNode, useMemo, useState } from "react";
import { botFace } from "../lib/bot-face";
import type { RpcClient } from "../lib/rpc";
import { BotSettingsDialog } from "../plugins/bot-lane/settings";
import { Icon } from "../vendor/oc-icons";
import { AgentAvatar } from "./AgentAvatar";
import { AVATAR_PRESETS } from "./avatar-presets";

/** The face ids this build can draw — the same list the lane and the settings
 *  dialog already share, so a picked face cannot render three ways. */
const FACE_IDS: readonly string[] = AVATAR_PRESETS.map(preset => preset.id);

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
	const face = useMemo(() => botFace(bot, FACE_IDS), [bot]);
	const tint = bot.color ? ({ "--bot-tint": bot.color } as CSSProperties) : undefined;
	const model = bot.model?.trim() ? bot.model : t("agents.botsModelInherit");
	const preset = bot.preset?.trim() ? bot.preset : t("agents.botsPresetInherit");
	const folder = bot.workspace?.trim() ? bot.workspace : t("agents.botManageOwnFolder");
	const badges = [
		bot.main === true ? t("agents.botsMain") : null,
		bot.pinned === true ? t("agents.botsPinned") : null,
		bot.hidden === true ? t("agents.botsHide") : null,
	].filter((item): item is string => item !== null);

	return (
		<div className="gui-agent-info gui-bot-manage" data-bot-manage={bot.id}>
			<header className="gui-agent-info-head" data-agent-role="bot" data-bot-face={face.preset ?? ""} style={tint}>
				<AgentAvatar state="listening" size={64} seed={face.seed} preset={face.preset} />
				<div className="gui-agent-info-identity">
					<span className="gui-agent-info-name" title={bot.name}>
						{bot.name}
					</span>
					{badges.length > 0 ? <span className="gui-agent-role-tag">{badges.join(" · ")}</span> : null}
					<span className="gui-agent-info-status">{t("agents.botsSettingsSub")}</span>
				</div>
			</header>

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

			<div className="gui-bot-manage-actions">
				<button
					type="button"
					className="gui-btn gui-btn-primary"
					data-bot-manage-edit=""
					onClick={() => setEditing(true)}
				>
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
