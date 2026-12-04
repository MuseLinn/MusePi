/**
 * The right-hand management surface for a bot that is already open.
 *
 * The home is a glanceable details list (identity, model, folder, then Memory /
 * Knowledge / Routines as rows that push pages). Look is edited from the avatar.
 * Model, preset, workspace and persona are configured IN this pane — not through
 * a centered dialog — so the person never leaves the chat to change how the bot
 * runs. The create flow still uses BotSettingsDialog elsewhere; this pane only
 * manages an identity that already exists.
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
import { ChevronLeft, ChevronRight, Folder, Sparkles } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { pushActionToast } from "../lib/action-toast";
import { botFace } from "../lib/bot-face";
import { encodeBotAvatar, randomPreset, randomStyleFor, randomTint, tintFromText } from "../lib/bot-tints";
import type { RpcClient } from "../lib/rpc";
import { BotAppearancePicker } from "../plugins/bot-lane/appearance";
import { type BotChoiceOption, BotChoicePicker } from "../plugins/bot-lane/model-picker";
import { AgentAvatar } from "./AgentAvatar";
import { AVATAR_PRESETS } from "./avatar-presets";

const FACE_IDS: readonly string[] = AVATAR_PRESETS.map(preset => preset.id);

interface ModelRow {
	id: string;
	name?: string;
	provider: string;
	providerLabel?: string;
}

interface PresetRow {
	id: string;
	label?: string;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function modelChoices(models: readonly ModelRow[]): BotChoiceOption[] {
	return models
		.filter(model => typeof model?.id === "string" && model.id !== "")
		.map(model => ({
			value: `${model.provider}/${model.id}`,
			label: model.name ?? model.id,
			group: model.providerLabel || model.provider,
		}));
}

function presetChoices(presets: readonly PresetRow[]): BotChoiceOption[] {
	return presets
		.filter(preset => typeof preset?.id === "string" && preset.id !== "")
		.map(preset => ({ value: preset.id, label: preset.label ?? preset.id }));
}

async function saveIdentity(rpc: RpcClient, botId: string, patch: Partial<BotIdentity>): Promise<BotIdentity> {
	const current = await rpc.request<BotIdentity | null>("bot.get", { id: botId }).catch(() => null);
	const next = { ...(current ?? {}), ...patch, id: botId } as BotIdentity;
	await rpc.request("bot.upsert", next);
	return next;
}

function inheritLabel(base: string, resolved: string | null): string {
	const name = resolved?.trim();
	return name ? `${base} · ${name}` : base;
}

function roleModelLabel(roleValue: string | null | undefined, options: readonly BotChoiceOption[]): string | null {
	const raw = roleValue?.trim();
	if (!raw) return null;
	const bare = raw.split(":")[0] ?? raw;
	return options.find(option => option.value === bare || option.value === raw)?.label ?? bare;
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
	const [appearOpen, setAppearOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const [page, setPage] = useState<BotManagePage>({ id: "home" });
	const [models, setModels] = useState<BotChoiceOption[]>([]);
	const [presets, setPresets] = useState<BotChoiceOption[]>([]);
	const [defaultModelLabel, setDefaultModelLabel] = useState<string | null>(null);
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

	useEffect(() => {
		let alive = true;
		void rpc
			.request<ModelRow[]>("models.listAvailable", {})
			.then(list => {
				if (!alive) return;
				setModels(modelChoices(Array.isArray(list) ? list : []));
			})
			.catch(() => {});
		void rpc
			.request<{ modes?: PresetRow[] } | PresetRow[] | null>("presets.list", {})
			.then(reply => {
				if (!alive) return;
				const list = Array.isArray(reply) ? reply : (reply?.modes ?? []);
				setPresets(presetChoices(list));
			})
			.catch(() => {});
		void rpc
			.request<{ modelRoles?: Record<string, string> }>("settings.get", { keys: ["modelRoles"] })
			.then(res => {
				if (!alive) return;
				setDefaultModelLabel(roleModelLabel(res?.modelRoles?.default, []));
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc]);

	useEffect(() => {
		if (models.length === 0) return;
		void rpc
			.request<{ modelRoles?: Record<string, string> }>("settings.get", { keys: ["modelRoles"] })
			.then(res => {
				setDefaultModelLabel(roleModelLabel(res?.modelRoles?.default, models));
			})
			.catch(() => {});
	}, [rpc, models]);

	const writeLook = async (next: { avatar?: string; color?: string }): Promise<void> => {
		if (busy) return;
		setBusy(true);
		try {
			const identity = await saveIdentity(rpc, bot.id, {
				avatar: next.avatar !== undefined ? next.avatar || undefined : bot.avatar,
				color: next.color !== undefined ? next.color || undefined : bot.color,
			});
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

	const writeField = async (patch: Partial<BotIdentity>): Promise<void> => {
		if (busy) return;
		setBusy(true);
		try {
			const identity = await saveIdentity(rpc, bot.id, patch);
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

	const modelField = (
		<div className="bm-row bm-row--field" data-bot-manage-model="">
			<Sparkles size={16} className="bm-row-icon" aria-hidden />
			<span className="bm-row-label">{t("agents.botsFieldModel")}</span>
			<div className="bm-row-control">
				<BotChoicePicker
					field="model"
					value={bot.model ?? ""}
					options={models}
					onChange={value => void writeField({ model: value || undefined })}
					inheritLabel={inheritLabel(t("agents.botsModelInherit"), defaultModelLabel)}
					placeholder={t("agents.botsModelPlaceholder")}
					searchPlaceholder={t("agents.botsModelSearch")}
					emptyLabel={t("agents.botsModelEmpty")}
					ariaLabel={t("agents.botsFieldModel")}
					disabled={busy}
				/>
			</div>
		</div>
	);

	const presetField = (
		<div className="bm-row bm-row--field" data-bot-manage-preset="">
			<Sparkles size={16} className="bm-row-icon" aria-hidden />
			<span className="bm-row-label">{t("agents.botsFieldPreset")}</span>
			<div className="bm-row-control">
				<BotChoicePicker
					field="preset"
					value={bot.preset ?? ""}
					options={presets}
					onChange={value => void writeField({ preset: value || undefined })}
					inheritLabel={t("agents.botsPresetInherit")}
					placeholder={t("agents.botsPresetPlaceholder")}
					searchPlaceholder={t("agents.botsPresetSearch")}
					emptyLabel={t("agents.botsPresetEmpty")}
					ariaLabel={t("agents.botsFieldPreset")}
					disabled={busy}
				/>
			</div>
		</div>
	);

	const workspaceField = (
		<button
			type="button"
			className="bm-row"
			data-bot-manage-workspace=""
			title={bot.workspace?.trim() || undefined}
			onClick={() => setPage({ id: "settings" })}
		>
			<Folder size={16} className="bm-row-icon" aria-hidden />
			<span className="bm-row-label">{t("agents.botsWorkspace")}</span>
			<span className="bm-row-value">
				{bot.workspace?.trim() ? bot.workspace : t("agents.botManageOwnFolder")}
			</span>
			<ChevronRight size={16} aria-hidden className="bm-row-go" />
		</button>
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
					hero={hero}
					modelField={modelField}
					presetField={presetField}
					workspaceField={workspaceField}
				/>
			)}
		</div>
	);
}
