/**
 * The right-hand management surface for a bot that is already open.
 *
 * The home is a glanceable details list (identity, model, folder, then Memory /
 * Knowledge / Routines as rows that push pages), matching the DS-Bot details
 * drawer and OpenMausBot's paged panel. Look is edited from the avatar, not
 * from settings. Settings stays the existing dialog for model, preset, folder,
 * persona and placement. This pane does not invent a thread-artifact library
 * or a runtime inspector.
 *
 * The identity head still uses `gui-agent-info-head` so the capsule morph finds
 * `.gui-agent-info-head > .gui-agent-avatar`.
 */

import { t } from "@musepi/client-core";
import {
	type BotManagePage,
	BotManagePages,
	type BotManageRpc,
	botManageTitle,
	parentManagePage,
} from "@musepi/client-core/src/components/bot-manage/BotManagePages";
import type { BotIdentity } from "@musepi/pi-coding-agent/bots/store";
import { ChevronLeft } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, type ReactNode, useMemo, useRef, useState } from "react";
import { pushActionToast } from "../lib/action-toast";
import { botFace } from "../lib/bot-face";
import { encodeBotAvatar, randomPreset, randomStyleFor, randomTint, tintFromText } from "../lib/bot-tints";
import type { RpcClient } from "../lib/rpc";
import { BotAppearancePicker } from "../plugins/bot-lane/appearance";
import { BotSettingsDialog } from "../plugins/bot-lane/settings";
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
	onOpenKnowledge,
}: {
	rpc: RpcClient;
	bot: BotIdentity;
	onSaved?(next: BotIdentity): void;
	/** Open the existing notes / knowledge tab in this column. */
	onOpenKnowledge?(): void;
}): ReactNode {
	const [editing, setEditing] = useState(false);
	const [appearOpen, setAppearOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const [page, setPage] = useState<BotManagePage>({ id: "home" });
	const snapshot = useRef<{ avatar: string; color: string }>({ avatar: bot.avatar ?? "", color: bot.color ?? "" });
	const face = useMemo(() => botFace(bot, FACE_IDS), [bot]);
	const tintColor = bot.color?.trim() || tintFromText(bot.name || bot.id);
	const tint = { "--bot-tint": tintColor } as CSSProperties;
	const badges = [
		bot.main === true ? t("agents.botsMain") : null,
		bot.pinned === true ? t("agents.botsPinned") : null,
		bot.hidden === true ? t("agents.botsHide") : null,
	].filter((item): item is string => item !== null);

	const call: BotManageRpc = {
		call: (method, params) => rpc.request(method, params),
	};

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
		setPage({ id: "home" });
	};

	const onHeadKey = (event: KeyboardEvent<HTMLElement>): void => {
		if (event.key !== "Enter" && event.key !== " ") return;
		event.preventDefault();
		if (appearOpen) setAppearOpen(false);
		else openAppear();
	};

	const pickPreset = (id: string): void => {
		void writeLook({
			avatar: encodeBotAvatar(id, face.seed, bot.id, id === face.preset ? face.style : undefined),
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
		const nextStyle = randomStyleFor(nextPreset, nextPreset === face.preset ? face.style : undefined);
		void writeLook({
			avatar: encodeBotAvatar(nextPreset, face.seed, bot.id, nextStyle),
			color: nextColor,
		});
	};

	const hero = (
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
	);

	return (
		<div
			className="gui-agent-info gui-bot-manage"
			data-bot-manage={bot.id}
			data-bot-appear-open={appearOpen ? "true" : "false"}
		>
			{page.id !== "home" && !appearOpen ? (
				<button
					type="button"
					className="gui-btn bm-pane-back"
					data-bot-manage-back=""
					onClick={() => setPage(parentManagePage(page))}
				>
					<ChevronLeft size={16} aria-hidden />
					{botManageTitle(page, bot.name)}
				</button>
			) : null}

			{appearOpen ? (
				<>
					{hero}
					<BotAppearancePicker
						preset={face.preset}
						style={face.style}
						seed={face.seed}
						color={tintColor}
						onPickPreset={pickPreset}
						onPickStyle={id =>
							void writeLook({ avatar: encodeBotAvatar(face.preset, face.seed, bot.id, id), color: tintColor })
						}
						onPickColor={pickColor}
						onRandom={shuffle}
						onReset={() => void writeLook(snapshot.current)}
						onDone={() => setAppearOpen(false)}
					/>
				</>
			) : (
				<BotManagePages
					bot={bot}
					rpc={call}
					page={page}
					onNavigate={setPage}
					onSaved={next => onSaved?.(next as BotIdentity)}
					onOpenKnowledge={onOpenKnowledge}
					onOpenSettings={() => setEditing(true)}
					hero={hero}
				/>
			)}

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
