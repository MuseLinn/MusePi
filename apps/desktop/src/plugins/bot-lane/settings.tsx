/**
 * A bot's settings — the identity fields the panel's menu can reach.
 *
 * The lane's list answers "which bot", so it carries only what that question
 * needs: a face, a name, what it last did. Everything an identity also holds —
 * the model it runs on, the preset that shapes it, the folder it works in — has
 * no place in a 260px column, and without this dialog those fields had no UI at
 * all: they were writable through `bot.upsert` and unreachable from the app.
 *
 * Writes go through the same whole-identity rule the rename path follows: read
 * `bot.get`, spread it, change one field. A partial upsert would clear every
 * field it omitted, which is why nothing here builds an object from scratch.
 */

import type { RpcClient } from "@musepi/client-core";
import { t, useLocale } from "@musepi/client-core";
import { WorkspacePicker } from "@musepi/client-core/src/components/bot-manage/WorkspacePicker";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { botFace } from "@musepi/client-core/src/lib/bot-face";
import { setCachedBotPhoto, useBotPhoto } from "@musepi/client-core/src/lib/bot-photo";
import {
	encodeBotAvatar,
	randomPreset,
	randomStyleFor,
	randomTint,
	tintFromText,
} from "@musepi/client-core/src/lib/bot-tints";
import { migrateBotBetweenNodes } from "@musepi/client-core/src/lib/connection/bot-migrate";
import {
	evaluateConnectedEnvironment,
	evaluateWslProbeOutcome,
	isTargetPortCollidingWithLocal,
	verifyWslDistroGuid,
} from "@musepi/client-core/src/lib/connection/environment-switch";
import { NodeConnectionPool } from "@musepi/client-core/src/lib/connection/node-pool";
import { shellBridge } from "@musepi/client-core/src/lib/connection/remote-lifecycle";
import {
	loadChosenTargetId,
	loadTargets,
	resolveActiveTargetId,
	storeTarget,
} from "@musepi/client-core/src/lib/connection/target-store";
import {
	daemonPortOf,
	DEFAULT_DAEMON_PORT,
	isLoopbackUrl,
	LOCAL_TARGET_ID,
	localTargetUrl,
	suggestForwardedPort,
	withReplacedPort,
} from "@musepi/client-core/src/lib/connection/targets";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { openScheduledTaskNewForBot } from "@musepi/client-core/src/lib/scheduled-task-nav";
import { BotAppearancePicker } from "@musepi/client-ui-agents/src/client/appearance";
import { BotEngineBadge } from "@musepi/client-ui-agents/src/client/bot-engine-badge";
import { BotLookTabs } from "@musepi/client-ui-agents/src/client/bot-look-tabs";
import {
	type BotThinkingSuffix,
	joinBotModel,
	splitBotModel,
} from "@musepi/client-ui-agents/src/client/bot-model-level";
import { BotAvatarLibrary } from "@musepi/client-ui-agents/src/client/BotAvatarLibrary";
import { useEngineSwitchDialog } from "@musepi/client-ui-agents/src/client/EngineSwitchDialog";
import {
	type BotChoiceOption,
	BotChoicePicker,
	botModelCategories,
	BotThinkingRow,
	BUILTIN_MODEL_CATEGORY,
	engineSwitchLocaleLabels,
	engineSwitchSummary,
	inheritLabel,
	LocalAgentSettingsFooter,
	localEngineEffortSelector,
	localEngineRouteParts,
	modelCategoryForRoute,
	openLocalAgentSettings,
	requiresBotEngineSwitch,
	resolvedDefaultOption,
	rollPartForEngineSwitch,
	useLocalEngineRows,
} from "@musepi/client-ui-agents/src/client/model-picker";
import { useModelLadder } from "@musepi/client-ui-agents/src/client/use-model-ladder";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { Button, DialogFrame, GuiSelect, Reveal } from "@musepi/client-ui-primitives";
import { StateIconN } from "@musepi/client-ui-primitives/src/client/StateIcon";
import { Switch, thinkingLabel } from "@musepi/client-ui-settings-form";
import type { BotChatBackground, BotChatBackgroundKind, BotIdentity } from "@musepi/pi-coding-agent/bots/store";
import type { BotTemplate } from "@musepi/pi-coding-agent/bots/templates";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	type LocalAgentProbeResult,
	ProbeResultStrip,
	runtimeKindLabel,
} from "../../components/composer/WorkbenchEngineSwitcher";
import { writeBotFlags } from "./flags";
import enUS from "./locale/en-US.json";
import zhCN from "./locale/zh-CN.json";
import { RoutineList, routinesFor, type RoutineView } from "./routines";

type AcpCopyKey = keyof typeof enUS.acp;

function acpCopy(locale: string, key: AcpCopyKey, vars?: Record<string, string | number>): string {
	const dict = locale.startsWith("zh") ? zhCN.acp : enUS.acp;
	let text: string = dict[key] ?? enUS.acp[key] ?? key;
	if (vars) {
		for (const [k, v] of Object.entries(vars)) text = text.replace(`{${k}}`, String(v));
	}
	return text;
}

type BotRpc = RpcClient;

/** One model as `models.listAvailable` reports it. */
interface ModelRow {
	/** The model's own id, without its provider. */
	id: string;
	name?: string;
	provider: string;
	/** Human name of the provider; falls back to the id. */
	providerLabel?: string;
	isDefault?: boolean;
}

/** One preset as `presets.list` reports it under `modes`. */
interface PresetRow {
	id: string;
	label?: string;
}

/** One memory file as `memory.workspace` reports it. */
interface BotMemoryFile {
	name: string;
	size: number;
	mtimeMs: number;
}

/** What this bot remembers. */
interface BotMemoryView {
	supported: boolean;
	root: string;
	slug: string;
	workspaces: string[];
	files: BotMemoryFile[];
}

/** The gauge's tone at a given share: calm, watch, or at the ceiling. */
function gaugeToneFor(percent: number): "calm" | "watch" | "full" {
	if (percent >= 100) return "full";
	if (percent >= 80) return "watch";
	return "calm";
}

/**
 * The number the gauge is a share of.
 *
 * It is the prompt budget, not a disk quota: what matters to a person is how
 * much of the memory block is being spent on every turn, and past this point
 * the reference's own rule starts moving entries out. Kept as one constant so
 * the bar and its label cannot disagree.
 */
const BOT_MEMORY_BUDGET_BYTES = 24 * 1024;

/** Human-readable byte count — the gauge's neighbour, same units as settings. */
function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The three persona notes as the daemon stores them. */
interface BotPersona {
	identity: string;
	soul: string;
	user: string;
}

type PersonaPart = keyof BotPersona;

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** The daemon's model list, as the picker's rows.
 *
 * `models.listAvailable` answers flat rows carrying `provider`, so the identity
 * string (`provider/id`, what `session-host` hands the resolver) and the label
 * are derived from the same row. Grouping is by provider name, not id, because
 * a catalog id like `mock` rarely reads as the product's name.
 */
function modelChoices(models: readonly ModelRow[]): BotChoiceOption[] {
	return models
		.filter(model => typeof model?.id === "string" && model.id !== "")
		.map(model => ({
			value: `${model.provider}/${model.id}`,
			label: model.name ?? model.id,
			group: model.providerLabel || model.provider,
			...(model.isDefault ? { isDefault: true } : {}),
		}));
}

/** The presets, as the picker's rows. A preset has no provider, so it is one
 *  flat group; the daemon's label falls back to the id. */
function presetChoices(presets: readonly PresetRow[]): BotChoiceOption[] {
	return presets
		.filter(preset => typeof preset?.id === "string" && preset.id !== "")
		.map(preset => ({ value: preset.id, label: preset.label ?? preset.id }));
}

/**
 * Commit one field's change over the current identity.
 *
 * The whole identity is read first. `bot.upsert` replaces the record, so
 * sending `{ id, model }` would drop the avatar, the color, the preset and the
 * workspace — a settings dialog that silently deletes the rest of the bot is
 * worse than one that cannot edit it at all. A failed or missing read THROWS
 * (the caller toasts and writes nothing): merging over an empty object after
 * a transient read failure is how a settings save quietly wipes a bot. Only
 * the create flow (`allowMissing`) may merge over a null: the draft does not
 * exist yet and this write is what brings it into being.
 */
/** The bot's five code-mode tiers, in picker order. `""` (no tier) is the
 *  picker's inherit row: the pin stays absent and the global decides. */
const CODE_MODE_TIERS = ["off", "hybrid", "script", "code-only"] as const;

/** Stored pin → picker value. Legacy booleans migrate with the store's rule
 *  (true → hybrid, false → off) so a pre-enum record echoes its tier instead
 *  of collapsing to on/off; anything unrecognized reads as following. */
/** Computer-control tiers, in picker order (`""` = unset; the effective tier
 *  then reads as background — see the picker's default row). */
const COMPUTER_LEVELS = ["off", "view", "background", "foreground", "full"] as const;
const WORK_SURFACES = ["auto", "browser", "local", "off"] as const;

function workSurfacePinOf(value: unknown): string {
	return (WORK_SURFACES as readonly string[]).includes(value as string) ? (value as string) : "";
}

function computerLevelPinOf(value: unknown): string {
	return (COMPUTER_LEVELS as readonly string[]).includes(value as string) ? (value as string) : "";
}

function codeModePinOf(value: unknown): string {
	if (value === true) return "hybrid";
	if (value === false) return "off";
	return (CODE_MODE_TIERS as readonly string[]).includes(value as string) ? (value as string) : "";
}

async function saveIdentity(
	rpc: BotRpc,
	botId: string,
	patch: Partial<BotIdentity>,
	allowMissing = false,
): Promise<BotIdentity> {
	const current = await rpc.request<BotIdentity | null>("bot.get", { id: botId });
	if (current === null && !allowMissing) throw new Error(`bot "${botId}" no longer exists`);
	const next = { ...(current ?? {}), ...patch, id: botId } as BotIdentity;
	// An explicit `undefined` in the patch DELETES the field: spreading it
	// leaves the key present with value undefined, and the store drops
	// undefined on write — but the merged object must not carry it either,
	// or a patch that means "unset" (title, model, codeMode pin) would
	// resurrect the stored value's key. Deleting here is what makes
	// "follow the global" a real absence, not a stale pin.
	for (const key of Object.keys(patch)) {
		if ((patch as Record<string, unknown>)[key] === undefined)
			delete (next as unknown as Record<string, unknown>)[key];
	}
	await rpc.request("bot.upsert", next);
	return next;
}

export interface BotSettingsDialogProps {
	rpc: BotRpc | null;
	bot: BotIdentity | null;
	/** The identity has not been written yet: this dialog IS the create step.
	 *  An explicit flag, because a draft and a stored identity are the same
	 *  shape — inferring it from a missing field would break on the first
	 *  optional field the store starts omitting. */
	draft?: boolean;
	/** Bots currently carrying the main mark, so the dialog can show the
	 *  only-main state (its switch disabled — the daemon floor refuses the
	 *  unset anyway). Absent = unknown: the switch stays live and a refusal
	 *  surfaces as a toast. */
	mainCount?: number;
	open: boolean;
	onClose(): void;
	/** The identity as written, so the list can show the change without a poll. */
	onSaved?(identity: BotIdentity): void;
	/** Open the freshly rolled part after an engine switch took effect. */
	onOpenSession?(sessionId: string): void;
}

export function BotSettingsDialog({
	rpc,
	bot,
	draft = false,
	mainCount,
	open,
	onClose,
	onSaved,
	onOpenSession,
}: BotSettingsDialogProps): ReactNode {
	// Snapshot the last open target and draft mode so DialogFrame's exit
	// transition keeps rendering the same layout (create vs. edit) instead of
	// flashing into edit mode the moment `draft` resets to `false` on close.
	const lastOpenRef = useRef<{ bot: BotIdentity | null; draft: boolean }>({ bot, draft });
	if (open) {
		lastOpenRef.current = { bot, draft };
	}
	const shownBot = open ? bot : lastOpenRef.current.bot;
	const isDraft = open ? draft : lastOpenRef.current.draft;
	const locale = useLocale();
	const copyAcp = useCallback(
		(key: AcpCopyKey, vars?: Record<string, string | number>) => acpCopy(locale, key, vars),
		[locale],
	);
	const [name, setName] = useState(bot?.name ?? "");
	// A role label and one line of what the bot is for. Both are identity
	// fields on the daemon side; the lane renders them, so they have to be
	// editable here or nobody can author what the lane shows.
	const [title, setTitle] = useState(bot?.title ?? "");
	const [description, setDescription] = useState(bot?.description ?? "");
	/** The identity's model selector, WITH the level suffix (`provider/id:level`)
	 *  — one stored value, so the ladder below edits a field rather than a
	 *  second copy of it. */
	const [model, setModel] = useState(bot?.model ?? "");
	const [preset, setPreset] = useState(bot?.preset ?? "");
	const [workspace, setWorkspace] = useState(bot?.workspace ?? "");
	const [extraWorkspaces, setExtraWorkspaces] = useState<string[]>(bot?.extraWorkspaces ?? []);
	/** The identity's code-mode pin as a picker value: `""` = follow the
	 *  global (field absent — absent ≠ off, off is its own tier), otherwise
	 *  one of {@link CODE_MODE_TIERS}. Seeded from the stored pin (legacy
	 *  booleans migrated) and written only by Confirm, like the other
	 *  identity fields; the placement switches below are the immediate-commit
	 *  exception, and this is not one of them — it rides `bot.upsert`. */
	const [codeMode, setCodeMode] = useState<string>(() => codeModePinOf(bot?.codeMode));
	/** The identity's computer-control pin as a picker value: `""` = unset
	 *  (effective tier background), otherwise one of {@link COMPUTER_LEVELS}.
	 *  Written only by Confirm via `bot.upsert`, like the code-mode pin. */
	const [computerLevel, setComputerLevel] = useState<string>(() => computerLevelPinOf(bot?.computer?.level));
	const [workSurface, setWorkSurface] = useState<string>(() => workSurfacePinOf(bot?.workSurface));
	/** Engine binding (creation + rebind share this dialog): "" = built-in
	 *  model (the model picker below), `local:<id>` = the local ACP agent
	 *  with that engine id. Seeded from the stored pin; written only by
	 *  Confirm via `bot.upsert` (the daemon refuses unknown/undetected
	 *  engines — no silent fall-back to the built-in model). */
	const [engineRoute, setEngineRoute] = useState<string>(() => (bot?.engine ? String(bot.engine) : ""));
	/** Local engine thinking effort (separate from the built-in selector's
	 *  `:level` suffix, matching bot.json `model` + `effort`). */
	const [effort, setEffort] = useState(bot?.effort ?? "");
	const { rows: localEngineRows } = useLocalEngineRows(rpc, open);
	const [modelCategory, setModelCategory] = useState<string>(() => modelCategoryForRoute(engineRoute));
	const engineTab: "model" | "local" = modelCategory === BUILTIN_MODEL_CATEGORY ? "model" : "local";
	const [acpProbe, setAcpProbe] = useState<LocalAgentProbeResult | null>(null);
	const [acpProbePhase, setAcpProbePhase] = useState<"idle" | "loading" | "success" | "error">("idle");
	const acpProbeResetRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const isLocalEngine = engineRoute.startsWith("local:");
	const localRouteParts = useMemo(
		() => (isLocalEngine ? localEngineRouteParts(engineRoute) : null),
		[isLocalEngine, engineRoute],
	);
	const activeLocalRow = useMemo(
		() => (localRouteParts ? localEngineRows.find(row => row.id === localRouteParts.engineId) : undefined),
		[localRouteParts, localEngineRows],
	);
	const activeBaseEngineId = localRouteParts?.engineId.split("@")[0] ?? "";
	const siblingProfileRows = useMemo(
		() =>
			activeBaseEngineId
				? localEngineRows.filter(
						row => row.id === activeBaseEngineId || row.id.startsWith(`${activeBaseEngineId}@`),
					)
				: [],
		[activeBaseEngineId, localEngineRows],
	);
	const activeLocalKind =
		activeLocalRow?.kind ??
		(activeBaseEngineId === "codex" ? "codex" : activeBaseEngineId === "claude" ? "claude" : "acp");
	const activeLocalIsAcp = activeLocalKind === "acp";
	const activeLocalSignedIn =
		activeLocalRow?.loginState !== undefined
			? activeLocalRow.loginState
			: ((activeLocalRow as { signedIn?: boolean | null } | undefined)?.signedIn ?? null);
	const activeLocalDetected = activeLocalRow ? activeLocalRow.detected !== false : true;
	const activeLocalDot: "ok" | "warn" | "off" = !activeLocalDetected
		? "off"
		: activeLocalSignedIn === false
			? "warn"
			: "ok";

	useEffect(() => {
		setAcpProbe(null);
		setAcpProbePhase("idle");
		if (acpProbeResetRef.current) clearTimeout(acpProbeResetRef.current);
	}, [engineRoute]);

	useEffect(() => {
		return () => {
			if (acpProbeResetRef.current) clearTimeout(acpProbeResetRef.current);
		};
	}, []);

	const runBotHandshake = useCallback(async (): Promise<void> => {
		if (!rpc || !localRouteParts || acpProbePhase === "loading") return;
		if (acpProbeResetRef.current) clearTimeout(acpProbeResetRef.current);
		setAcpProbePhase("loading");
		const started = Date.now();
		try {
			const res = await rpc.request<LocalAgentProbeResult>("localAgents.probe", {
				id: localRouteParts.engineId,
				...(activeLocalRow?.profileId ? { profileId: activeLocalRow.profileId } : {}),
			});
			const normalized: LocalAgentProbeResult = {
				...res,
				engineId: res?.engineId ?? localRouteParts.engineId,
				kind: res?.kind ?? (activeLocalKind === "codex" || activeLocalKind === "claude" ? activeLocalKind : "acp"),
				latencyMs: typeof res?.latencyMs === "number" ? res.latencyMs : Date.now() - started,
				ok: res?.ok === true,
			};
			setAcpProbe(normalized);
			setAcpProbePhase(normalized.ok ? "success" : "error");
		} catch (error) {
			const message = errorText(error);
			setAcpProbe({
				ok: false,
				engineId: localRouteParts.engineId,
				kind: activeLocalKind === "codex" || activeLocalKind === "claude" ? activeLocalKind : "acp",
				latencyMs: Date.now() - started,
				error: message,
			});
			setAcpProbePhase("error");
		}
		acpProbeResetRef.current = setTimeout(() => setAcpProbePhase("idle"), 2600);
	}, [rpc, localRouteParts, acpProbePhase, activeLocalRow?.profileId, activeLocalKind]);
	const { confirm } = useConfirm();
	const engineSwitch = useEngineSwitchDialog();
	/** The identity's face: a preset id, optionally followed by `:seed`.
	 *  {@link botFace} reads it, the same way the lane and the room island do,
	 *  so the preview here cannot disagree with what the list draws. */
	const [avatar, setAvatar] = useState(() => {
		// A new bot opens on a random look (shape + colour), like the reference
		// create form: the fixed first preset read as an unchosen default and
		// every created bot wore the same orb until changed by hand.
		if (bot?.avatar) return bot.avatar;
		if (!draft) return "";
		const presetId = randomPreset(AVATAR_PRESETS.map(option => option.id));
		return encodeBotAvatar(presetId, "", "bot", randomStyleFor(presetId));
	});
	const [color, setColor] = useState(() => {
		if (bot?.color) return bot.color;
		return draft ? randomTint() : "";
	});
	/** Once the person picks a tint (or shuffles), the colour no longer
	 *  follows the name. A stored colour starts already touched; a draft's
	 *  random opening colour counts as picked (it is on screen as chosen). */
	const [colorTouched, setColorTouched] = useState(() => Boolean(bot?.color?.trim()) || draft);
	/** The face the grid highlights and the seed field edits. Derived, not
	 *  stored: `avatar` is the one value written, and a second copy would drift
	 *  from it the moment either is cleared. */
	const face = useMemo(
		() =>
			botFace(
				{ id: bot?.id ?? "bot", avatar },
				AVATAR_PRESETS.map(option => option.id),
			),
		[avatar, bot?.id],
	);
	/** The creation templates on offer (draft only) and the one applied. A pick
	 *  is a starting bundle laid under the fields; picking another (or Blank)
	 *  withdraws exactly what the previous template set, where the person has
	 *  not since changed it by hand. */
	const [templates, setTemplates] = useState<BotTemplate[]>([]);
	const [templateId, setTemplateId] = useState("");
	const [appliedTemplate, setAppliedTemplate] = useState<BotTemplate | null>(null);
	/** A photo picked in this dialog, held until Confirm: the file write is
	 *  part of the save, so Cancel cannot leave a new picture behind a bot
	 *  that kept its old face. The preview shows it immediately. */
	const [pendingPhoto, setPendingPhoto] = useState<string | null>(null);
	/** Chat background （产品自选、无参考实现）: kind + its value in one state pair,
	 *  seeded from the identity like the other fields and written only by
	 *  Confirm. An image pick is held as a pending data URL until save, the
	 *  same hold-then-upload shape as the face photo. */
	const [backgroundKind, setBackgroundKind] = useState<BotChatBackgroundKind>(bot?.background?.kind ?? "none");
	const [backgroundValue, setBackgroundValue] = useState(bot?.background?.value ?? "");
	const [pendingBackgroundPhoto, setPendingBackgroundPhoto] = useState<string | null>(null);
	const [backgroundImageUrl, setBackgroundImageUrl] = useState<string | null>(null);
	const fetchedPhoto = useBotPhoto(rpc, bot?.id ?? null, face.preset === "photo" && pendingPhoto === null);
	const previewPhoto = pendingPhoto ?? fetchedPhoto;
	/** The routines that belong to this bot. Editing stays in the task center;
	 *  pausing and running are the two facts a person acts on from here, and
	 *  both ride the routes the task center already uses. */
	const [routines, setRoutines] = useState<RoutineView[]>([]);
	/** What this bot remembers: the memory root's files. `null` while loading,
	 *  and `supported: false` when the active backend keeps no browsable store. */
	const [memory, setMemory] = useState<BotMemoryView | null>(null);
	/** The memory file open in the inline preview; `text: null` while reading. */
	const [memoryPreview, setMemoryPreview] = useState<{ name: string; text: string | null } | null>(null);
	/** A routine write is in flight. Separate from `busy` (the identity's own
	 *  save): toggling a switch must not disable the whole dialog's Save. */
	const [routineBusy, setRoutineBusy] = useState(false);
	/** OpenMausBot-style environment placement (`LivesOn`): hidden when only one environment exists. */
	const envTargets = useMemo(() => (open ? loadTargets() : []), [open]);
	const currentEnvUrl = typeof window !== "undefined" ? (localStorage.getItem("musepi-gui-url") ?? "") : "";
	const activeEnvId = useMemo(
		() => resolveActiveTargetId(envTargets, currentEnvUrl, loadChosenTargetId()) ?? LOCAL_TARGET_ID,
		[envTargets, currentEnvUrl],
	);
	const activeEnvTarget = envTargets.find(row => row.id === activeEnvId) ?? null;
	const otherEnvTargets = useMemo(() => envTargets.filter(row => row.id !== activeEnvId), [envTargets, activeEnvId]);
	const [moveEnvTargetId, setMoveEnvTargetId] = useState<string>("");
	const [movingEnv, setMovingEnv] = useState(false);
	useEffect(() => {
		if (!open || otherEnvTargets.length === 0) {
			setMoveEnvTargetId("");
			return;
		}
		setMoveEnvTargetId(prev =>
			otherEnvTargets.some(row => row.id === prev) ? prev : (otherEnvTargets[0]?.id ?? ""),
		);
	}, [open, otherEnvTargets]);
	const moveBotToSelectedEnv = useCallback(async (): Promise<void> => {
		if (!rpc || !bot || !moveEnvTargetId || movingEnv) return;
		const destination = envTargets.find(row => row.id === moveEnvTargetId);
		if (!destination) return;
		setMovingEnv(true);
		const destPool = new NodeConnectionPool({ connectTimeoutMs: 6000 });
		try {
			let effectiveDest = destination;
			let wslToken: string | undefined;
			const bridge = shellBridge();
			if (destination.kind === "wsl") {
				let distro = destination.distro?.trim() ?? "";
				let wslMusepiPath: string | undefined;
				if (distro && bridge?.readWslDistroGuid) {
					const guidRes = await bridge
						.readWslDistroGuid({ distro, expectedGuid: destination.expectedWslDistroGuid })
						.catch(() => null);
					if (guidRes?.ok) {
						const guidVerdict = verifyWslDistroGuid(destination.expectedWslDistroGuid, guidRes.guid);
						if (guidVerdict.kind === "mismatch") {
							throw new Error(
								t("settings.wslDistroGuidMismatch", {
									distro,
									expected: guidVerdict.expectedGuid.slice(0, 8),
									actual: guidVerdict.actualGuid.slice(0, 8),
								}),
							);
						}
						if (guidVerdict.kind === "pin") {
							effectiveDest = { ...effectiveDest, expectedWslDistroGuid: guidVerdict.guid };
						}
						if (guidRes.renamedFrom && guidRes.distro && guidRes.distro !== distro) {
							distro = guidRes.distro;
							effectiveDest = { ...effectiveDest, distro };
						}
					}
				}
				if (distro && bridge?.probeWslMusepi) {
					const probe = await bridge.probeWslMusepi({ distro });
					const verdict = evaluateWslProbeOutcome(probe, distro);
					if (!verdict.ok) {
						throw new Error(
							verdict.installCommand
								? t("settings.wslMusepiMissing", { distro, cmd: verdict.installCommand })
								: t("settings.wslProbeFailed", { distro, error: verdict.detail }),
						);
					}
					wslMusepiPath = verdict.path;
				}
				const localRow = envTargets.find(row => row.id === LOCAL_TARGET_ID);
				const localPort = daemonPortOf(localRow?.url ?? localTargetUrl(DEFAULT_DAEMON_PORT));
				let port = daemonPortOf(effectiveDest.url);
				if (isTargetPortCollidingWithLocal(effectiveDest, localPort)) {
					const avoid = [
						localPort,
						...envTargets
							.filter(row => row.id !== destination.id && isLoopbackUrl(row.url))
							.map(row => daemonPortOf(row.url)),
					];
					const free = await bridge?.findFreeLoopbackPort?.(avoid).catch(() => null);
					port = typeof free === "number" && free > 0 ? free : suggestForwardedPort(envTargets, localPort);
					effectiveDest = { ...effectiveDest, url: withReplacedPort(effectiveDest.url, port) };
				}
				if (distro && bridge?.startWslDaemon) {
					const started = await bridge.startWslDaemon({
						id: destination.id,
						distro,
						port,
						...(wslMusepiPath ? { musepiPath: wslMusepiPath } : {}),
					});
					if (!started.ok && started.reason !== "already-running") {
						throw new Error(
							t("settings.wslStartFailed", {
								distro,
								error: started.status?.error || started.error || started.reason,
							}),
						);
					}
				}
				if (distro && !effectiveDest.token && bridge?.readWslDaemonToken) {
					const tokRes = await bridge.readWslDaemonToken({ distro }).catch(() => null);
					if (tokRes?.ok && tokRes.token) wslToken = tokRes.token;
				}
			}
			destPool.register(wslToken ? { ...effectiveDest, token: wslToken } : effectiveDest);
			const meta = await destPool
				.request<{ platform?: string | null; environmentId?: string | null }>(effectiveDest.id, "system.meta", {})
				.catch(() => null);
			if (meta) {
				const check = evaluateConnectedEnvironment({ target: effectiveDest, meta });
				if (!check.ok) {
					throw new Error(
						check.reason === "wrong-platform"
							? t("settings.wslConnectedToWindows", { label: effectiveDest.label })
							: t("settings.environmentIdMismatch", {
									label: effectiveDest.label,
									expected: check.expectedId.slice(0, 8),
									actual: check.actualId.slice(0, 8),
								}),
					);
				}
			}
			if (
				effectiveDest.url !== destination.url ||
				effectiveDest.expectedWslDistroGuid !== destination.expectedWslDistroGuid ||
				effectiveDest.distro !== destination.distro
			) {
				storeTarget(envTargets, effectiveDest);
			}
			const sourceWrapper = {
				request: async <T,>(nodeId: string, method: string, params?: unknown): Promise<T> =>
					nodeId === activeEnvId
						? rpc.request<T>(method, params)
						: destPool.request<T>(effectiveDest.id, method, params),
			};
			await migrateBotBetweenNodes(sourceWrapper as unknown as NodeConnectionPool, {
				botId: bot.id,
				sourceNodeId: activeEnvId,
				targetNodeId: effectiveDest.id,
			});
			pushActionToast({
				kind: "info",
				message: t("settings.botMoved", {
					name: bot.name || bot.id,
					target: effectiveDest.label,
				}),
			});
		} catch (error) {
			pushActionToast({
				kind: "error",
				message: t("settings.botMoveFailed", { error: errorText(error) }),
			});
		} finally {
			destPool.dispose();
			setMovingEnv(false);
		}
	}, [rpc, bot, moveEnvTargetId, movingEnv, envTargets, activeEnvId]);
	/** Not part of `dirty`: both write on their own. */
	const [hidden, setHidden] = useState(bot?.hidden === true);
	const [isPrivate, setPrivate] = useState(bot?.private === true);
	const [pinned, setPinned] = useState(bot?.pinned === true);
	const [main, setMainState] = useState(bot?.main === true);
	const [persona, setPersona] = useState<BotPersona>({ identity: "", soul: "", user: "" });
	/** What the persona held when loaded: save writes only parts that differ,
	 *  so an untouched note is never resent (and a cleared one still writes). */
	const [personaBase, setPersonaBase] = useState<BotPersona>({ identity: "", soul: "", user: "" });
	/** The persona read failed: the textarea shows empty placeholders over a
	 *  real persona, so it disables rather than inviting an overwrite. */
	const [personaFailed, setPersonaFailed] = useState(false);
	const [routinesFailed, setRoutinesFailed] = useState(false);
	const [memoryFailed, setMemoryFailed] = useState(false);
	const [personaPart, setPersonaPart] = useState<PersonaPart>("soul");
	const [models, setModels] = useState<BotChoiceOption[]>([]);
	const [defaultRole, setDefaultRole] = useState<string | null>(null);
	const resolvedDefault = resolvedDefaultOption(defaultRole, models);
	const [presets, setPresets] = useState<BotChoiceOption[]>([]);
	const [busy, setBusy] = useState(false);

	// Re-seed on identity switches (skip initial mount, which already seeded
	// via lazy useState initialisers, avoiding a wasted second render on open).
	const prevBotRef = useRef(bot);
	useEffect(() => {
		if (prevBotRef.current === bot) return;
		prevBotRef.current = bot;
		// Keep the rendered form intact while DialogFrame plays its closing
		// transition; the next open gets a non-null `bot` and re-seeds cleanly.
		if (!bot) return;
		setName(bot.name ?? "");
		setTitle(bot?.title ?? "");
		setDescription(bot?.description ?? "");
		setModel(bot?.model ?? "");
		setEngineRoute(bot?.engine ? String(bot.engine) : "");
		setEffort(bot?.effort ?? "");
		setPreset(bot?.preset ?? "");
		setWorkspace(bot?.workspace ?? "");
		setExtraWorkspaces(bot?.extraWorkspaces ?? []);
		setAvatar(bot?.avatar ?? "");
		if (isDraft && !bot?.avatar) {
			const presetId = randomPreset(AVATAR_PRESETS.map(option => option.id));
			setAvatar(encodeBotAvatar(presetId, "", "bot", randomStyleFor(presetId)));
			setColor(randomTint());
			setColorTouched(true);
		} else {
			setColor(bot?.color ?? "");
			setColorTouched(Boolean(bot?.color?.trim()));
		}
		setHidden(bot?.hidden === true);
		setPrivate(bot?.private === true);
		setPinned(bot?.pinned === true);
		setMainState(bot?.main === true);
		setPendingPhoto(null);
		setBackgroundKind(bot?.background?.kind ?? "none");
		setBackgroundValue(bot?.background?.value ?? "");
		setPendingBackgroundPhoto(null);
		setBackgroundImageUrl(null);
		setTemplateId("");
		setAppliedTemplate(null);
	}, [bot]);

	// The existing background asset's preview, fetched on demand like the
	// face photo: list polls never carry image bytes, so an image kind reads
	// its file here. A pending pick already previews itself.
	useEffect(() => {
		if (!rpc || !bot || isDraft || backgroundKind !== "image" || pendingBackgroundPhoto !== null) return;
		let alive = true;
		void rpc
			.request<{ dataUrl: string | null }>("bot.avatarRead", { id: bot.id, slot: "background" })
			.then(read => {
				if (alive) setBackgroundImageUrl(read?.dataUrl ?? null);
			})
			.catch(() => {
				if (alive) setBackgroundImageUrl(null);
			});
		return () => {
			alive = false;
		};
	}, [rpc, bot, backgroundKind, pendingBackgroundPhoto]);

	// The template catalog is global, read once per open (drafts only — a
	// template is a starting point, and an existing bot has its own answers).
	useEffect(() => {
		if (!open || !rpc || !isDraft) return;
		let alive = true;
		void rpc
			.request<BotTemplate[]>("bot.templates", {})
			.then(list => {
				if (alive) setTemplates(Array.isArray(list) ? list : []);
			})
			.catch(() => {
				// An older daemon without the route leaves a blank creation —
				// the same dialog minus one picker.
			});
		return () => {
			alive = false;
		};
	}, [open, rpc, isDraft]);

	// The persona is read per open, not folded into the identity: it lives in
	// markdown files beside `bot.json`, and a write to one part must not resend
	// the other two.
	useEffect(() => {
		if (!open || !rpc || !bot || isDraft) return;
		let alive = true;
		// Reset before the read lands: showing the previous bot's persona
		// under this bot's name invites writing one bot's voice into another.
		setPersona({ identity: "", soul: "", user: "" });
		setPersonaBase({ identity: "", soul: "", user: "" });
		setPersonaFailed(false);
		void rpc
			.request<BotPersona>("bot.persona", { id: bot.id })
			.then(read => {
				if (!alive) return;
				const loaded = { identity: read.identity ?? "", soul: read.soul ?? "", user: read.user ?? "" };
				setPersona(loaded);
				setPersonaBase(loaded);
			})
			.catch(() => {
				if (alive) setPersonaFailed(true);
			});
		return () => {
			alive = false;
		};
	}, [open, rpc, bot]);

	// The bot's routines, read once per open. Same store the task center edits;
	// this only answers "what does this bot do on a schedule".
	useEffect(() => {
		if (!open || !rpc || !bot || isDraft) return;
		let alive = true;
		setRoutinesFailed(false);
		void rpc
			.request("cron.list", {})
			.then(raw => {
				if (!alive) return;
				const tasks = ((raw as { tasks?: unknown } | null)?.tasks ?? []) as Array<Record<string, unknown>>;
				setRoutines(routinesFor(tasks, [bot.id]));
			})
			// A failed read says so in the empty hint instead of claiming the
			// bot has no routines.
			.catch(() => {
				if (alive) setRoutinesFailed(true);
			});
		return () => {
			alive = false;
		};
	}, [open, rpc, bot]);

	// What this bot remembers. Read by ID rather than by folder: the daemon
	// resolves it through the same rule the runtime writes with, so the panel
	// cannot show a different store from the one the bot fills.
	useEffect(() => {
		if (!open || !rpc || !bot || isDraft) return;
		let alive = true;
		setMemory(null);
		setMemoryFailed(false);
		void rpc
			.request<BotMemoryView>("memory.workspace", { botId: bot.id })
			.then(read => {
				if (alive) setMemory(read);
			})
			// A backend with no browsable store answers `supported: false`; a
			// failed read is flagged separately so it does not masquerade as
			// "unsupported" (or as remembering nothing).
			.catch(() => {
				if (alive) {
					setMemoryFailed(true);
					setMemory({ supported: false, root: "", slug: "", workspaces: [], files: [] });
				}
			});
		return () => {
			alive = false;
		};
	}, [open, rpc, bot]);

	// Both lists are read once per open, not per row: they are global catalogs
	// and a bot dialog never changes them, so a second read would be latency
	// with no information.
	//
	// `models.listAvailable` rather than `models.list`: the latter answers a
	// LIVE session's models and is keyed by `sessionId`, and the dialog has no
	// session — the registry catalog is what a bot's fixed identity should name.
	useEffect(() => {
		if (!open || !rpc) return;
		let alive = true;
		void rpc
			.request<ModelRow[]>("models.listAvailable", {})
			.then(list => {
				if (alive) setModels(modelChoices(Array.isArray(list) ? list : []));
			})
			.catch(() => {
				// A catalog that cannot be read leaves the stored value visible in
				// the trigger and the field unwritable — better than a picker that
				// offers an empty list and looks like "no models exist".
			});
		void rpc
			.request<{ modelRoles?: Record<string, string> }>("settings.get", { keys: ["modelRoles"] })
			.then(res => {
				if (alive) setDefaultRole(res?.modelRoles?.default ?? null);
			})
			.catch(() => {});
		void rpc
			.request<{ modes?: PresetRow[] } | PresetRow[] | null>("presets.list", {})
			.then(reply => {
				if (!alive) return;
				// The route answers `{ modes }`; the bare array is accepted so a
				// caller with an older daemon (or a test double) still populates.
				const list = Array.isArray(reply) ? reply : (reply?.modes ?? []);
				setPresets(presetChoices(list));
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [open, rpc]);

	const fallbackId = bot?.id ?? "bot";
	/** The bot's thinking level, carried inside the model selector as a
	 *  `:level` suffix — the daemon resolves that grammar when the bot's
	 *  conversation starts, so the picker edits the same one string the
	 *  identity stores. */
	const modelLevel = useMemo(() => splitBotModel(model), [model]);
	const ladderSelector = engineTab === "local" ? localEngineEffortSelector(engineRoute) : modelLevel.model;
	const ladder = useModelLadder(rpc, ladderSelector);
	/** A newly chosen model carries no level of its own: showing the old
	 *  model's suffix would claim a rung the new model may not have. */
	const pickModel = useCallback((next: string): void => {
		setModel(next);
	}, []);

	/** Apply a template under the current fields. What the previous template
	 *  set is withdrawn first — but only where it still stands: a field the
	 *  person changed by hand since is theirs and stays. */
	const pickTemplate = (nextId: string): void => {
		const prev = appliedTemplate;
		if (prev) {
			if (prev.preset && preset === prev.preset) setPreset("");
			if (prev.model && model === prev.model) setModel("");
			if (prev.title && title === prev.title) setTitle("");
			if (prev.description && description === prev.description) setDescription("");
			if (prev.persona) {
				setPersona(current => ({
					identity: prev.persona?.identity && current.identity === prev.persona.identity ? "" : current.identity,
					soul: prev.persona?.soul && current.soul === prev.persona.soul ? "" : current.soul,
					user: prev.persona?.user && current.user === prev.persona.user ? "" : current.user,
				}));
			}
			if (prev.avatar && avatar === prev.avatar) {
				setPendingPhoto(null);
				setAvatar(encodeBotAvatar(AVATAR_PRESETS[0]?.id, previewSeed, fallbackId));
			}
			if (prev.color && colorTouched && color.trim().toLowerCase() === prev.color.toLowerCase()) {
				setColor("");
				setColorTouched(false);
			}
		}
		const next = templates.find(template => template.id === nextId) ?? null;
		setTemplateId(nextId);
		setAppliedTemplate(next);
		if (!next) return;
		if (next.preset) setPreset(next.preset);
		if (next.model) setModel(next.model);
		if (next.title) setTitle(next.title);
		if (next.description) setDescription(next.description);
		if (next.persona) {
			setPersona(current => ({
				identity: next.persona?.identity ?? current.identity,
				soul: next.persona?.soul ?? current.soul,
				user: next.persona?.user ?? current.user,
			}));
		}
		if (next.avatar) {
			setPendingPhoto(null);
			setAvatar(next.avatar);
		}
		if (next.color) {
			setColorTouched(true);
			setColor(next.color);
		}
		if (!name.trim()) setName(next.name);
	};
	const templateChoices: BotChoiceOption[] = templates.map(template => ({
		value: template.id,
		label: template.name,
	}));
	const commitLevel = useCallback((level: BotThinkingSuffix | null): void => {
		setModel(current => joinBotModel(splitBotModel(current).model, level));
	}, []);
	// A draft's seed is the minted id, not the live name. Using the name as the
	// seed wrote it into `avatar` whenever no face had been picked yet (the
	// token became the name itself). Colour still follows the name until a
	// tint is chosen, which is what moves the preview as the person types.
	const previewSeed = isDraft ? fallbackId : face.seed || fallbackId;
	const resolvedColor = colorTouched ? color.trim() : tintFromText(name.trim() || fallbackId);
	const nextAvatar = encodeBotAvatar(
		face.preset || (isDraft ? AVATAR_PRESETS[0]?.id : undefined),
		previewSeed,
		fallbackId,
		face.style,
	);

	const backgroundDirty =
		backgroundKind !== (bot?.background?.kind ?? "none") ||
		pendingBackgroundPhoto !== null ||
		((backgroundKind === "color" || backgroundKind === "gradient") &&
			backgroundValue.trim() !== (bot?.background?.value ?? ""));

	const dirty = useMemo(() => {
		if (!bot) return false;
		// A draft has nothing to be "different from", so the diff below is empty
		// by construction and the commit button stayed disabled — the create form
		// could not be submitted at all. Its only requirement is a name.
		if (isDraft) return name.trim().length > 0;
		return (
			name.trim() !== bot.name ||
			title.trim() !== (bot.title ?? "") ||
			description.trim() !== (bot.description ?? "") ||
			(model.trim() || "") !== (bot.model ?? "") ||
			(preset.trim() || "") !== (bot.preset ?? "") ||
			(workspace.trim() || "") !== (bot.workspace ?? "") ||
			JSON.stringify(extraWorkspaces) !== JSON.stringify(bot.extraWorkspaces ?? []) ||
			codeMode !== codeModePinOf(bot.codeMode) ||
			computerLevel !== computerLevelPinOf(bot.computer?.level) ||
			workSurface !== workSurfacePinOf(bot.workSurface) ||
			engineRoute !== (bot.engine ?? "") ||
			(engineRoute ? effort : "") !== (bot.effort ?? "") ||
			(nextAvatar || "") !== (bot.avatar ?? "") ||
			(resolvedColor || "") !== (bot.color ?? "") ||
			backgroundDirty ||
			persona.identity !== personaBase.identity ||
			persona.soul !== personaBase.soul ||
			persona.user !== personaBase.user
		);
	}, [
		bot,
		isDraft,
		name,
		title,
		description,
		model,
		preset,
		workspace,
		extraWorkspaces,
		codeMode,
		computerLevel,
		workSurface,
		engineRoute,
		effort,
		nextAvatar,
		resolvedColor,
		backgroundDirty,
		persona,
		personaBase,
	]);

	/** How much of the memory budget is spent, and the gauge's tone at that
	 *  share. Derived once from the file sizes so the row cannot disagree with
	 *  the bar it draws. */
	const memoryBytes = useMemo(() => (memory?.files ?? []).reduce((sum, file) => sum + file.size, 0), [memory]);
	const gaugePercent = Math.min(100, Math.round((memoryBytes / BOT_MEMORY_BUDGET_BYTES) * 100));
	const gaugeTone = gaugeToneFor(gaugePercent);

	/** Open one memory file INLINE, read through the daemon's own bounded reader.
	 *  Read-only on purpose: the bot writes these files, and an editor here would
	 *  be a second writer racing it. */
	const revealMemoryFile = useCallback(
		async (fileName: string): Promise<void> => {
			if (!rpc || !bot) return;
			setMemoryPreview({ name: fileName, text: null });
			try {
				const read = await rpc.request<{ content: string | null }>("memory.workspaceRead", {
					botId: bot.id,
					name: fileName,
				});
				setMemoryPreview({ name: fileName, text: read?.content ?? "" });
			} catch (error) {
				setMemoryPreview(null);
				pushActionToast({ kind: "error", message: t("agents.botsMemoryFileFailed"), details: errorText(error) });
			}
		},
		[rpc, bot],
	);

	// Persona writes ride the dialog's Confirm, per changed part. They used
	// to save on blur — which also fired when the click meant Cancel, so a
	// cancelled dialog still persisted the note, silently.

	const save = useCallback(async (): Promise<void> => {
		if (!rpc || !bot || busy) return;
		const trimmed = name.trim();
		if (!trimmed) {
			pushActionToast({ kind: "error", message: t("agents.botsSettingsNameRequired") });
			return;
		}
		// Engine switch confirmation: only when the route actually changes on
		// an existing bot (a draft has nothing to switch). The card names the
		// target, the new-session effect, and the local caveats; cancelling
		// aborts the whole save.
		if (!isDraft && requiresBotEngineSwitch(bot.engine, engineRoute)) {
			const summary = engineSwitchSummary(
				engineSwitchLocaleLabels(),
				localEngineRows,
				engineRoute,
				engineRoute ? undefined : model.trim() || resolvedDefault?.value,
				engineRoute ? effort.trim() || undefined : undefined,
			);
			const ok = await engineSwitch.requestEngineSwitch(bot.name, summary);
			if (!ok) return;
		}
		setBusy(true);
		try {
			// Chat background validation mirrors the daemon's (store
			// validateBotBackground); refusing here keeps a bad value from
			// leaving an uploaded asset behind an unchanged identity.
			const backgroundTrimmed = backgroundValue.trim();
			const backgroundInvalid =
				(backgroundKind === "color" &&
					!/^(#[0-9a-f]{3,4}|#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\([\d\s.,%/-]+\)|hsla?\([\d\s.,%/-]+\)|[a-z]{1,24})$/i.test(
						backgroundTrimmed,
					)) ||
				(backgroundKind === "gradient" &&
					(backgroundTrimmed.length > 512 ||
						!/^((repeating-)?(linear|radial|conic)-gradient\()/i.test(backgroundTrimmed) ||
						!backgroundTrimmed.endsWith(")") ||
						/url\(|;|{|}/i.test(backgroundTrimmed))) ||
				(backgroundKind === "image" && !pendingBackgroundPhoto && !backgroundTrimmed);
			if (backgroundInvalid) {
				pushActionToast({ kind: "error", message: t("agents.botsBackgroundInvalid") });
				return;
			}
			// The photo file must exist before the upsert names it: the daemon
			// refuses a `photo` token with no image on disk.
			let uploadedPhoto: string | null = null;
			if (pendingPhoto) {
				const written = await rpc.request<{ dataUrl: string }>("bot.avatarWrite", {
					id: bot.id,
					dataUrl: pendingPhoto,
				});
				uploadedPhoto = written.dataUrl;
			}
			// The background asset lands before the upsert names it, through
			// the avatar upload surface's background slot (existing channel).
			let uploadedBackground: string | null = null;
			if (pendingBackgroundPhoto) {
				const written = await rpc.request<{ token: string }>("bot.avatarWrite", {
					id: bot.id,
					dataUrl: pendingBackgroundPhoto,
					slot: "background",
				});
				uploadedBackground = written.token;
			}
			const nextBackground: BotChatBackground =
				backgroundKind === "image"
					? { kind: "image", value: uploadedBackground ?? backgroundTrimmed }
					: backgroundKind === "none"
						? { kind: "none" }
						: { kind: backgroundKind, value: backgroundTrimmed };
			const next = await saveIdentity(
				rpc,
				bot.id,
				{
					name: trimmed,
					// Empty means "unset" here too: a bot with no role label is a
					// bot whose row shows only its name, and the store writes only
					// real values.
					title: title.trim() || undefined,
					description: description.trim() || undefined,
					// Switching engines lands on the engine's own default model
					// path: a stale `:level` suffix from the previous engine's
					// ladder must not ride along (the local CLI has no such
					// ladder; cleared here so the stored selector stays a plain
					// provider/id the new engine can parse).
					// A local binding carries its route in `engine`; it must not
					// inherit a stale built-in `provider/id` from before the switch
					// (or from the bot's previous engine). Local → built-in keeps
					// the chosen model (or unset = follow default).
					model:
						engineRoute !== (bot.engine ?? "")
							? engineRoute
								? undefined
								: splitBotModel(model).model || undefined
							: engineRoute
								? undefined
								: model.trim() || undefined,
					preset: preset.trim() || undefined,
					workspace: workspace.trim() || undefined,
					extraWorkspaces: extraWorkspaces.length > 0 ? extraWorkspaces : undefined,
					// Five tiers, same "empty means unset" rule: following the
					// global sends no pin (saveIdentity deletes the key), every
					// tier sends its explicit enum value — `off` included, as a
					// deliberate pin against a global non-off default.
					codeMode: codeMode === "" ? undefined : (codeMode as NonNullable<BotIdentity["codeMode"]>),
					// Same unset rule: no pin sends no computer object (the
					// background default applies); every tier sends its pin.
					computer:
						computerLevel === ""
							? undefined
							: { level: computerLevel as NonNullable<NonNullable<BotIdentity["computer"]>["level"]> },
					// Execution surface ("Works on"), orthogonal to daemon host ("Lives on").
					workSurface: workSurface === "" ? undefined : (workSurface as NonNullable<BotIdentity["workSurface"]>),
					// Engine binding: "" unbinds (built-in model); a local route
					// sends its pin — the daemon refuses unknown/undetected
					// engines instead of silently grounding out on built-in.
					engine: engineRoute || undefined,
					effort: engineRoute ? effort.trim() || undefined : undefined,
					avatar: nextAvatar || undefined,
					color: resolvedColor || undefined,
					background: nextBackground,
				},
				isDraft,
			);
			// Persona parts changed since load ride the same Confirm, each on
			// its own route (draft create included: the identity exists now).
			for (const part of ["soul", "identity", "user"] as const) {
				if (persona[part] !== personaBase[part]) {
					await rpc.request("bot.personaWrite", { id: bot.id, part, text: persona[part] });
				}
			}
			// Engine switch takes effect at the next part boundary: the
			// confirm card promised a fresh part on the new engine, so roll
			// one now (the archive stays whole and searchable; the handoff
			// pack seeds the new part). A busy/pending refusal leaves the
			// saved binding in place for the next boundary — reported, not
			// silent. Groups the bot belongs to keep their current part;
			// their next manual part picks the engine up (see the confirm
			// card's room sentence).
			let rolledSessionId: string | undefined;
			if (!isDraft && requiresBotEngineSwitch(bot.engine, engineRoute)) {
				const rolled = await rollPartForEngineSwitch(rpc, bot.id);
				if (!rolled.ok) {
					pushActionToast({
						kind: "warning",
						message: t("agents.botEnginePartPending"),
						details: rolled.reason ?? "",
					});
				} else {
					rolledSessionId = rolled.sessionId;
				}
			}
			if (uploadedPhoto) setCachedBotPhoto(bot.id, uploadedPhoto);
			setPendingPhoto(null);
			setPendingBackgroundPhoto(null);
			onSaved?.(next);
			if (rolledSessionId) onOpenSession?.(rolledSessionId);
			onClose();
		} catch (error) {
			pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
		} finally {
			setBusy(false);
		}
	}, [
		rpc,
		bot,
		busy,
		isDraft,
		name,
		title,
		description,
		model,
		preset,
		workspace,
		extraWorkspaces,
		codeMode,
		computerLevel,
		workSurface,
		engineRoute,
		effort,
		nextAvatar,
		resolvedColor,
		persona,
		personaBase,
		pendingPhoto,
		backgroundKind,
		backgroundValue,
		pendingBackgroundPhoto,
		localEngineRows,
		confirm,
		onSaved,
		onClose,
		onOpenSession,
	]);

	/**
	 * Flip one placement flag.
	 *
	 * A flag is not one of the form's fields, so it writes on its own: it must
	 * not wait for (or be lost with) a Save of the rest. The daemon owns the
	 * rules — one main bot, no hidden main — so a refusal comes back as a toast
	 * rather than being pre-empted here.
	 */
	const toggleFlag = useCallback(
		async (flag: "pinned" | "hidden" | "private" | "main", next: boolean): Promise<void> => {
			if (!rpc || !bot || busy) return;
			setBusy(true);
			try {
				await writeBotFlags(rpc, bot.id, { [flag]: next });
				if (flag === "hidden") setHidden(next);
				else if (flag === "private") setPrivate(next);
				else if (flag === "main") setMainState(next);
				else setPinned(next);
				onSaved?.({ ...bot, [flag]: next });
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, bot, busy, onSaved],
	);

	const heroTint = resolvedColor ? ({ "--bot-tint": resolvedColor } as CSSProperties) : undefined;
	const faceIds = AVATAR_PRESETS.map(option => option.id);
	/** The lane's only main bot: its switch rests (the daemon floor refuses
	 *  the unset regardless), and the hint says how to hand the role over. */
	const onlyMain = main && mainCount === 1;

	return (
		<DialogFrame
			open={open}
			onClose={onClose}
			label={isDraft ? t("agents.botsCreate") : t("agents.botsSettings")}
			className={`gui-dialog--bot-settings${isDraft ? " gui-dialog--bot-create" : ""}`}
		>
			<div className="gui-bot-settings">
				{/* The identity is a face before it is a form: the same 60px tile the
				 *  pinned row draws, so the dialog is recognisably about THAT bot
				 *  and not about "a bot". The preview follows the face and tint
				 *  fields, the way the reference create forms do — a static seed
				 *  left the hero disagreeing with the grid beneath it. */}
				{/* Two heads for two jobs. CREATE is an introduction: a big centred
				 * face with the name under it as one centred input — the bot is
				 * announced before it is configured. EDIT is a settings head:
				 * the smaller face beside name and role label, aligned with
				 * the rows below. */}
				<div className={`gui-bot-settings-hero${isDraft ? " gui-bot-settings-hero--create" : ""}`}>
					{/* Remount on every look change so the preview pops on pick;
					 * edit mode keeps a steady head. */}
					<span
						key={isDraft ? `${face.preset}:${face.style ?? ""}:${resolvedColor}` : undefined}
						className={`gui-bot-settings-face${isDraft ? " gui-bot-settings-face--pop" : ""}`}
						style={heroTint}
					>
						<AgentAvatar
							state="listening"
							pinnedMood={shownBot?.defaultMood}
							badge={shownBot?.main === true ? "crown" : undefined}
							size={isDraft ? 88 : 64}
							seed={previewSeed}
							preset={face.preset}
							style={face.style}
							tint={resolvedColor}
							photoSrc={previewPhoto}
						/>
					</span>
					<div className="gui-bot-settings-hero-text">
						<input
							className="gui-input gui-bot-settings-name-input"
							value={name}
							onChange={event => setName(event.target.value)}
							maxLength={40}
							placeholder={t("agents.botsNamePlaceholder")}
							aria-label={t("agents.botsFieldName")}
							aria-required={isDraft || undefined}
							autoFocus={isDraft}
							onKeyDown={event => {
								if (event.key === "Enter" && !event.nativeEvent.isComposing) {
									event.preventDefault();
									void save();
								}
							}}
						/>
						{isDraft && !name.trim() ? (
							<span className="gui-field-hint gui-bot-settings-hint">{t("agents.botsNameRequired")}</span>
						) : null}
						{/* The role label is settings copy, not creation copy: the
						 * lane row reads fine from the name until it is set. */}
						{!isDraft ? (
							<input
								className="gui-input gui-bot-settings-title-input"
								value={title}
								onChange={event => setTitle(event.target.value)}
								maxLength={24}
								placeholder={t("agents.botsTitlePlaceholder")}
								aria-label={t("agents.botsFieldTitle")}
							/>
						) : null}
						{!isDraft ? (
							<span className="gui-bot-settings-sub">
								{[
									bot?.main === true ? t("agents.botsMain") : null,
									bot?.pinned === true ? t("agents.botsPinned") : null,
								]
									.filter(Boolean)
									.join(" · ")}
							</span>
						) : null}
					</div>
				</div>

				{/* Only this column scrolls. The hero and the action row stay put,
				 *  so the dialog's scrollbar cannot sit over the title or the
				 *  commit button — the stacking the references get by pinning
				 *  the chrome and scrolling the body alone. */}
				<div className="gui-bot-settings-body">
					{/* The one-line description is the lane row's own sentence:
					 * `description` is what the list shows, and IDENTITY.md's
					 * first line is only the fallback for identities written
					 * before the field existed (bot-service `purpose`). */}
					{!isDraft ? (
						<div className="gui-field gui-bot-settings-field">
							<span className="gui-field-label gui-bot-settings-label">{t("agents.botsFieldDescription")}</span>
							<input
								className="gui-input"
								value={description}
								onChange={event => setDescription(event.target.value)}
								maxLength={80}
								placeholder={t("agents.botsDescriptionPlaceholder")}
							/>
							<span className="gui-field-hint gui-bot-settings-hint">{t("agents.botsDescriptionHint")}</span>
						</div>
					) : null}

					{/* Starting from a template is the first question of a creation:
					 * pick one and the look, model, preset and persona below arrive
					 * filled; pick Blank and only what the template set is withdrawn.
					 * Everything stays editable — a template is a default, and the
					 * description under the picker says what each one gives you. */}
					{isDraft && templates.length > 0 ? (
						<div className="gui-field gui-bot-settings-field">
							<span className="gui-field-label gui-bot-settings-label">{t("agents.botsTemplate")}</span>
							<BotChoicePicker
								field="template"
								value={templateId}
								options={templateChoices}
								onChange={pickTemplate}
								inheritLabel={t("agents.botsTemplateBlank")}
								placeholder={t("agents.botsTemplateBlank")}
								searchPlaceholder={t("agents.botsTemplateSearch")}
								emptyLabel={t("agents.botsTemplateEmpty")}
								ariaLabel={t("agents.botsTemplate")}
							/>
							{appliedTemplate?.description ? (
								<span className="gui-field-hint gui-bot-settings-hint">{appliedTemplate.description}</span>
							) : null}
						</div>
					) : null}

					{/* The look, in the open: creation's centrepiece, not an
					 * advanced section behind a toggle. What the bot is FOR is asked by
					 * its first conversation (the empty-chat intro writes
					 * IDENTITY) and editable in settings after — one purpose
					 * conversation, not three text fields racing it here. */}
					{isDraft ? (
						<div className="gui-field gui-bot-settings-field">
							<span className="gui-field-label gui-bot-settings-label">{t("agents.botsLookEdit")}</span>
							<BotLookTabs
								botTab={
									<BotAppearancePicker
										deferTiles={isDraft}
										preset={face.preset}
										style={face.style}
										seed={previewSeed}
										color={resolvedColor}
										onPickPreset={id => {
											if (id !== "photo") setPendingPhoto(null);
											setAvatar(
												encodeBotAvatar(
													id,
													previewSeed,
													fallbackId,
													id === face.preset ? face.style : undefined,
												),
											);
										}}
										// One-write look pick: the two-step preset→style write
										// raced (onPickStyle read the pre-click face.preset
										// from its closure and overwrote a cross-family pick
										// back to the old family), which made Aora shapes
										// unselectable from any other family.
										onPickLook={(presetId, styleId) => {
											setPendingPhoto(null);
											setAvatar(encodeBotAvatar(presetId, previewSeed, fallbackId, styleId));
										}}
										onPickStyle={id => setAvatar(encodeBotAvatar(face.preset, previewSeed, fallbackId, id))}
										onPickColor={hex => {
											setColorTouched(true);
											setColor(hex);
										}}
										onRandom={() => {
											setPendingPhoto(null);
											setColorTouched(true);
											const nextColor = randomTint(resolvedColor);
											const nextPreset = randomPreset(faceIds, face.preset);
											const nextStyle = randomStyleFor(
												nextPreset,
												nextPreset === face.preset ? face.style : undefined,
											);
											setColor(nextColor);
											setAvatar(encodeBotAvatar(nextPreset, previewSeed, fallbackId, nextStyle));
										}}
									/>
								}
								libraryTab={
									<BotAvatarLibrary
										rpc={rpc}
										botId={fallbackId}
										busy={busy}
										draft
										onApplyPhoto={dataUrl => {
											setPendingPhoto(dataUrl);
											setAvatar("photo");
										}}
										onError={message => pushActionToast({ kind: "error", message })}
									/>
								}
								photoSrc={previewPhoto}
								photoActive={face.preset === "photo"}
								onPickCurrentPhoto={() => setAvatar("photo")}
								onRemovePhoto={() => {
									setPendingPhoto(null);
									setAvatar(encodeBotAvatar(AVATAR_PRESETS[0]?.id, previewSeed, fallbackId));
								}}
								onUploadPhoto={dataUrl => {
									setPendingPhoto(dataUrl);
									setAvatar("photo");
								}}
							/>
						</div>
					) : null}

					{/* Chat background: compact 4-way segmented selector, live mini-chat
					    preview banner, and one-click curated color/gradient presets. */}
					<div className="gui-field gui-bot-settings-field">
						<span className="gui-field-label gui-bot-settings-label">{t("agents.botsChatBackground")}</span>
						<div className="gui-bot-background-card">
							<div
								className="gui-bot-background-grid"
								role="radiogroup"
								aria-label={t("agents.botsChatBackground")}
							>
								{(
									[
										["none", t("agents.botsBackgroundNone")],
										["color", t("agents.botsBackgroundColor")],
										["gradient", t("agents.botsBackgroundGradient")],
										["image", t("agents.botsBackgroundImage")],
									] as Array<[BotChatBackgroundKind, string]>
								).map(([kind, label]) => (
									<button
										key={kind}
										type="button"
										role="radio"
										aria-checked={backgroundKind === kind}
										className={`gui-bot-background-option${backgroundKind === kind ? " gui-bot-background-option--active" : ""}`}
										data-bot-background-kind={kind}
										onClick={() => setBackgroundKind(kind)}
									>
										{label}
									</button>
								))}
							</div>
							{backgroundKind !== "none" ? (
								<div
									className="gui-bot-background-preview"
									aria-hidden="true"
									style={{
										backgroundColor:
											backgroundKind === "color" && backgroundValue.trim()
												? backgroundValue.trim()
												: undefined,
										backgroundImage:
											backgroundKind === "gradient" && backgroundValue.trim()
												? backgroundValue.trim()
												: backgroundKind === "image" && backgroundImageUrl
													? `url(${backgroundImageUrl})`
													: undefined,
									}}
								>
									<span
										className="gui-bot-background-preview-bubble gui-bot-background-preview-bubble--bot"
										style={
											resolvedColor
												? { borderColor: `color-mix(in oklab, ${resolvedColor} 38%, transparent)` }
												: undefined
										}
									/>
									<span className="gui-bot-background-preview-bubble gui-bot-background-preview-bubble--user" />
								</div>
							) : null}
							{backgroundKind === "color" ? (
								<div className="gui-bot-background-controls">
									<div className="gui-bot-background-swatches">
										{(
											[
												"#141923",
												"#1c1d22",
												"#141f1c",
												"#211a16",
												"#1f1726",
												"#131b2c",
												"#24191d",
												"#1a2224",
											] as const
										).map(hex => (
											<button
												key={hex}
												type="button"
												className={`gui-bot-background-preset-dot${backgroundValue.trim().toLowerCase() === hex ? " gui-bot-background-preset-dot--active" : ""}`}
												style={{ backgroundColor: hex }}
												title={hex}
												aria-label={hex}
												onClick={() => setBackgroundValue(hex)}
											/>
										))}
									</div>
									<div className="gui-bot-settings-inline">
										<label
											className="gui-bot-background-color-picker"
											title={t("agents.botsBackgroundColor")}
										>
											<input
												type="color"
												value={
													/^#[0-9a-f]{6}$/i.test(backgroundValue.trim())
														? backgroundValue.trim()
														: "#141923"
												}
												onChange={event => setBackgroundValue(event.target.value)}
											/>
										</label>
										<input
											className="gui-input"
											data-bot-background-color=""
											value={backgroundValue}
											placeholder={t("agents.botsBackgroundColorPlaceholder")}
											onChange={event => setBackgroundValue(event.target.value)}
										/>
									</div>
								</div>
							) : backgroundKind === "gradient" ? (
								<div className="gui-bot-background-controls">
									<div className="gui-bot-background-gradients">
										{(
											[
												"linear-gradient(135deg, #161b2e 0%, #1e293b 50%, #162426 100%)",
												"linear-gradient(135deg, #21182c 0%, #1c1e33 50%, #13222b 100%)",
												"linear-gradient(135deg, #241918 0%, #261f1a 50%, #1b1d22 100%)",
												"linear-gradient(135deg, #122320 0%, #16262a 55%, #1a1f2e 100%)",
												"linear-gradient(135deg, #271825 0%, #201a2a 50%, #19212c 100%)",
												"linear-gradient(160deg, #1e1c1a 0%, #25211c 45%, #1b2226 100%)",
											] as const
										).map((grad, idx) => (
											<button
												key={idx}
												type="button"
												className={`gui-bot-background-gradient-tile${backgroundValue.trim() === grad ? " gui-bot-background-gradient-tile--active" : ""}`}
												style={{ backgroundImage: grad }}
												aria-label={`Gradient ${idx + 1}`}
												onClick={() => setBackgroundValue(grad)}
											/>
										))}
									</div>
									<input
										className="gui-input"
										data-bot-background-gradient=""
										value={backgroundValue}
										placeholder={t("agents.botsBackgroundGradientPlaceholder")}
										onChange={event => setBackgroundValue(event.target.value)}
									/>
								</div>
							) : backgroundKind === "image" ? (
								<div className="gui-bot-settings-inline">
									<label className="gui-btn gui-btn--small gui-bot-background-upload">
										{t("agents.botsBackgroundPickImage")}
										<input
											type="file"
											accept="image/png,image/jpeg,image/webp,image/gif"
											hidden
											data-bot-background-file=""
											onChange={event => {
												const file = event.target.files?.[0];
												event.target.value = "";
												if (!file) return;
												const reader = new FileReader();
												reader.onload = () => {
													if (typeof reader.result === "string") {
														setPendingBackgroundPhoto(reader.result);
														setBackgroundImageUrl(reader.result);
													}
												};
												reader.readAsDataURL(file);
											}}
										/>
									</label>
									{backgroundImageUrl ? (
										<img className="gui-bot-background-thumb" src={backgroundImageUrl} alt="" />
									) : backgroundValue ? (
										<span className="gui-field-hint gui-bot-settings-hint">{backgroundValue}</span>
									) : null}
								</div>
							) : null}
						</div>
					</div>

					{/* One field, one picker: the shared sliding tabs inside the
					 *  list choose the built-in model catalog or the local agent
					 *  engines (the same surface as the Bot manage pane). There is
					 *  no second "engine" dropdown beside a "model" field. */}
					<div className="gui-field gui-bot-settings-field">
						<span className="gui-field-label gui-bot-settings-label">{t("agents.botsFieldModel")}</span>
						<BotChoicePicker
							field="model"
							value={engineTab === "local" ? engineRoute : modelLevel.model}
							categories={botModelCategories(models, localEngineRows)}
							category={modelCategory}
							onCategoryChange={next => {
								setModelCategory(next);
								// The built-in category means the built-in model path:
								// unbind a local route so Confirm writes the engine
								// change through the same confirm/roll flow. A local
								// category only swaps the visible list until a pick.
								if (next === BUILTIN_MODEL_CATEGORY) {
									setEngineRoute("");
									setEffort("");
								}
							}}
							onChange={value => {
								if (engineTab === "model") pickModel(value);
								else {
									const nextRoute = value ? `local:${value.replace(/^local:/, "")}` : "";
									// A new engine/model needs its own effort ladder; never
									// carry the previous selection's opaque level over.
									if (nextRoute !== engineRoute) setEffort("");
									setEngineRoute(nextRoute);
								}
							}}
							inheritLabel={inheritLabel(t("agents.botsModelInherit"), resolvedDefault?.label ?? null)}
							placeholder={
								engineTab === "local"
									? t("agents.botEnginePick")
									: resolvedDefault
										? inheritLabel(t("agents.botsModelPlaceholder"), resolvedDefault.value)
										: models.length === 0
											? t("agents.botsModelNone")
											: t("agents.botsModelPlaceholder")
							}
							searchPlaceholder={t("agents.botsModelSearch")}
							emptyLabel={t("agents.botsModelEmpty")}
							ariaLabel={t("agents.botsFieldModel")}
							disabled={busy}
							trailing={
								engineTab === "model" && modelLevel.level ? (
									<span className="gui-bot-picker-level" data-bot-picker-level={modelLevel.level}>
										{thinkingLabel(modelLevel.level)}
									</span>
								) : engineTab === "local" && effort.trim() ? (
									<span className="gui-bot-picker-level" data-bot-picker-effort={effort}>
										{["minimal", "low", "medium", "high", "xhigh", "max", "auto"].includes(effort)
											? thinkingLabel(effort)
											: effort}
									</span>
								) : null
							}
							footer={
								engineTab === "local" ? (
									<LocalAgentSettingsFooter label={t("agents.botEngineManageLocal")} onNavigate={onClose} />
								) : null
							}
						/>
						{ladder ? (
							<BotThinkingRow
								level={engineTab === "local" ? effort || null : modelLevel.level}
								ladder={ladder}
								offLabel={engineTab === "local" ? t("agents.botEngineEffortDefault") : undefined}
								showAuto={engineTab !== "local"}
								onCommit={level => {
									if (engineTab === "local") setEffort(level ?? "");
									else commitLevel(level as BotThinkingSuffix | null);
								}}
							/>
						) : null}
						{engineTab === "local" && localEngineRows.length === 0 ? (
							<span className="gui-field-hint gui-bot-settings-hint">{t("agents.botEngineNone")}</span>
						) : null}
						<Reveal open={isLocalEngine}>
							{localRouteParts ? (
								<div className="gui-bot-acp-banner" data-bot-acp-banner={localRouteParts.engineId}>
									<div className="gui-bot-acp-banner-head">
										<div className="gui-bot-acp-banner-id">
											<BotEngineBadge engine={engineRoute} />
											<span className="gui-acp-status-dot" data-state={activeLocalDot} aria-hidden="true" />
											<span className="gui-bot-acp-banner-name">
												{activeLocalRow
													? activeLocalRow.profileId
														? `${activeLocalRow.name} (${activeLocalRow.profileName ?? activeLocalRow.profileId})`
														: activeLocalRow.name
													: localRouteParts.engineId}
											</span>
											<span className="gui-acp-trigger-kind">{runtimeKindLabel(activeLocalKind)}</span>
										</div>
										<div className="gui-bot-acp-banner-actions">
											<Button
												size="xs"
												variant="secondary"
												disabled={busy || !activeLocalDetected || acpProbePhase === "loading"}
												aria-busy={acpProbePhase === "loading"}
												data-bot-acp-probe={localRouteParts.engineId}
												leadingIcon={
													<StateIconN
														value={acpProbePhase}
														options={{
															idle: "plug-2",
															loading: "loader-4",
															success: "checkbox-circle",
															error: "error-warning",
														}}
														className={`h-3.5 w-3.5${acpProbePhase === "loading" ? " animate-spin" : ""}`}
													/>
												}
												onClick={() => void runBotHandshake()}
											>
												{acpProbePhase === "loading"
													? copyAcp("probeTesting")
													: acpProbePhase === "success"
														? copyAcp("probeOk")
														: acpProbePhase === "error"
															? copyAcp("probeFailed")
															: copyAcp("probeAction")}
											</Button>
										</div>
									</div>

									{siblingProfileRows.length > 1 ? (
										<div className="gui-bot-acp-profile-row" data-bot-acp-profile-row="">
											<span className="gui-bot-acp-cap-label">{copyAcp("profileLabel")}</span>
											<div data-bot-acp-profile-select="">
												<GuiSelect
													ariaLabel={copyAcp("profileLabel")}
													value={localRouteParts.engineId}
													disabled={busy}
													onChange={nextId => {
														setEngineRoute(`local:${nextId}`);
														setEffort("");
													}}
													options={siblingProfileRows.map(row => ({
														value: row.id,
														label: row.profileId
															? `${row.profileName ?? row.profileId}`
															: copyAcp("profileDefault"),
													}))}
												/>
											</div>
										</div>
									) : null}

									<div className="gui-bot-acp-cap-grid">
										<div className="gui-bot-acp-cap-group" data-bot-acp-delegated-caps="">
											<span className="gui-bot-acp-cap-label">{copyAcp("delegatedLabel")}</span>
											<span className="gui-acp-cap-chip" data-tone="active">
												{t("agents.acpCapTools")}
											</span>
											<span className="gui-acp-cap-chip" data-tone="active">
												{t("agents.acpCapStreaming")}
											</span>
											<span className="gui-acp-cap-chip" data-tone="active">
												{t("agents.acpCapModels")}
											</span>
											<span
												className="gui-acp-cap-chip"
												data-tone={activeLocalIsAcp ? "active" : "muted"}
												data-bot-acp-mcp-chip={activeLocalIsAcp ? "active" : "inactive"}
											>
												{t("agents.acpCapMcp")}
											</span>
										</div>
										<div className="gui-bot-acp-cap-group" data-bot-acp-native-caps="">
											<span className="gui-bot-acp-cap-label">{copyAcp("nativeKeptLabel")}</span>
											<span className="gui-acp-cap-chip" data-tone="accent">
												{copyAcp("keptPersona")}
											</span>
											<span className="gui-acp-cap-chip" data-tone="accent">
												{copyAcp("keptMemory")}
											</span>
											<span className="gui-acp-cap-chip" data-tone="accent">
												{copyAcp("keptWorkspace")}
											</span>
											{activeLocalIsAcp ? (
												<span className="gui-acp-cap-chip" data-tone="accent">
													{copyAcp("keptPermissions")}
												</span>
											) : null}
										</div>
									</div>

									<div className="gui-bot-acp-parity-lines">
										<span className="gui-bot-acp-parity-line" data-bot-acp-mcp-note="">
											<span
												className="gui-acp-status-dot"
												data-state={activeLocalIsAcp ? "ok" : "warn"}
												aria-hidden="true"
											/>
											{activeLocalIsAcp ? copyAcp("mcpBridgeActive") : copyAcp("mcpBridgeUnavailable")}
										</span>
										<span className="gui-bot-acp-parity-line" data-bot-acp-permission-note="">
											<span
												className="gui-acp-status-dot"
												data-state={activeLocalIsAcp ? "ok" : "off"}
												aria-hidden="true"
											/>
											{activeLocalIsAcp ? copyAcp("permissionsActive") : copyAcp("permissionsNativeDriver")}
										</span>
									</div>

									{!activeLocalDetected || activeLocalSignedIn === false ? (
										<div className="gui-acp-unavailable-bar" data-bot-acp-warning="">
											<span>
												{!activeLocalDetected
													? t("agents.workbenchEngineUnavailableNotInstalled")
													: t("agents.workbenchEngineUnavailableSignIn")}
											</span>
											<button
												type="button"
												className="gui-acp-settings-link"
												data-bot-acp-open-settings=""
												onClick={() => {
													onClose();
													openLocalAgentSettings();
												}}
											>
												{copyAcp("openLocalSettings")} →
											</button>
										</div>
									) : null}

									{acpProbe ? (
										<ProbeResultStrip probe={acpProbe} dataAttrId={localRouteParts.engineId} />
									) : null}
								</div>
							) : null}
						</Reveal>
						<span className="gui-field-hint gui-bot-settings-hint">
							{isLocalEngine && activeLocalIsAcp
								? copyAcp("liveSyncHint")
								: engineTab === "local"
									? t("agents.botEngineHint")
									: t("agents.botsModelHint")}
						</span>
					</div>

					<div className="gui-field gui-bot-settings-field">
						<span className="gui-field-label gui-bot-settings-label">{t("agents.botsFieldPreset")}</span>
						<BotChoicePicker
							field="preset"
							value={preset}
							options={presets}
							onChange={setPreset}
							inheritLabel={t("agents.botsPresetInherit")}
							placeholder={t("agents.botsPresetPlaceholder")}
							searchPlaceholder={t("agents.botsPresetSearch")}
							emptyLabel={t("agents.botsPresetEmpty")}
							ariaLabel={t("agents.botsFieldPreset")}
						/>
						<span
							className="gui-field-hint gui-bot-settings-hint"
							data-bot-acp-preset-note={isLocalEngine ? "true" : undefined}
						>
							{isLocalEngine ? copyAcp("presetDelegatedNote") : t("agents.botsPresetHint")}
						</span>
					</div>

					{!isDraft && (
						<>
							<div className="gui-field gui-bot-settings-field">
								<span className="gui-field-label gui-bot-settings-label">{t("agents.botsWorkspace")}</span>
								<WorkspacePicker
									primary={workspace}
									extra={extraWorkspaces}
									disabled={busy}
									onChange={next => {
										setWorkspace(next.workspace ?? "");
										setExtraWorkspaces(next.extraWorkspaces ?? []);
									}}
								/>
							</div>

							{envTargets.length > 1 && (
								<div className="gui-field gui-bot-settings-field" data-bot-lives-on="">
									<span className="gui-field-label gui-bot-settings-label">{t("settings.botLivesOn")}</span>
									<div className="flex flex-wrap items-center gap-2">
										<span className="gui-instance-current-badge">
											{activeEnvTarget && activeEnvTarget.id !== LOCAL_TARGET_ID
												? activeEnvTarget.label
												: t("settings.thisComputer")}
										</span>
										<select
											className="gui-input min-w-0 flex-1"
											aria-label={t("settings.botMoveTo")}
											value={moveEnvTargetId}
											disabled={movingEnv}
											onChange={event => setMoveEnvTargetId(event.target.value)}
										>
											{otherEnvTargets.map(row => (
												<option key={row.id} value={row.id}>
													{row.id === LOCAL_TARGET_ID ? t("settings.thisComputer") : row.label}
												</option>
											))}
										</select>
										<Button
											data-bot-move-env=""
											disabled={movingEnv || !moveEnvTargetId || !rpc}
											onClick={() => void moveBotToSelectedEnv()}
										>
											{movingEnv ? t("settings.botMoving") : t("settings.botMoveAction")}
										</Button>
									</div>
									<span className="gui-field-hint gui-bot-settings-hint">{t("settings.botLivesOnHint")}</span>
								</div>
							)}

							{/* Code mode's tiers, DS parity: one dropdown, each tier
							 *  carrying its one-line consequence in the menu itself —
							 *  the label alone ("code mode") says nothing about what
							 *  opens. The inherit row is the follow-global stop; the
							 *  hint underneath says the tier is call-shape only and the
							 *  lane restrictions apply at every tier. */}
							<div className="gui-field gui-bot-settings-field">
								<div className="gui-bot-acp-field-head">
									<span className="gui-field-label gui-bot-settings-label">
										{t("agents.botCodeModeSection")}
									</span>
									{isLocalEngine ? (
										<span className="gui-bot-acp-delegated-badge" data-bot-acp-codemode-delegated="">
											{copyAcp("codeModeDelegatedBadge")}
										</span>
									) : null}
								</div>
								<BotChoicePicker
									field="codeMode"
									value={codeMode}
									options={[
										{
											value: "off",
											label: t("agents.botCodeModeOff"),
											description: t("agents.botCodeModeOffDesc"),
										},
										{
											value: "hybrid",
											label: t("agents.botCodeModeHybrid"),
											description: t("agents.botCodeModeHybridDesc"),
										},
										{
											value: "script",
											label: t("agents.botCodeModeScript"),
											description: t("agents.botCodeModeScriptDesc"),
										},
										{
											value: "code-only",
											label: t("agents.botCodeModeCodeOnly"),
											description: t("agents.botCodeModeCodeOnlyDesc"),
										},
									]}
									onChange={setCodeMode}
									inheritLabel={t("agents.botCodeModeDefault")}
									inheritDescription={t("agents.botCodeModeDefaultDesc")}
									placeholder={t("agents.botCodeModeDefault")}
									searchPlaceholder={t("agents.botCodeModeSection")}
									emptyLabel={t("agents.botCodeModeSection")}
									ariaLabel={t("agents.botCodeModeSection")}
									disabled={busy || isLocalEngine}
								/>
								<span className="gui-field-hint gui-bot-settings-hint">
									{isLocalEngine ? copyAcp("codeModeDelegatedHint") : t("agents.botCodeModeDesc")}
								</span>
							</div>

							{/* Desktop-control tiers, five steps like the runtime gate:
							 *  the inherit row is "unset" (effective tier background —
							 *  unlike code mode there is no global tier to pin
							 *  against, so an explicit background pin is written just
							 *  like any other) and the hint carries the global-switch
							 *  relation: computer.enabled off makes every tier moot. */}
							<div className="gui-field gui-bot-settings-field" data-bot-work-surface="">
								<span className="gui-field-label gui-bot-settings-label">
									{t("agents.botWorkSurfaceSection")}
								</span>
								<BotChoicePicker
									field="workSurface"
									value={workSurface}
									options={[
										{
											value: "browser",
											label: t("agents.botWorkSurfaceBrowser"),
											description: t("agents.botWorkSurfaceBrowserDesc"),
										},
										{
											value: "local",
											label: t("agents.botWorkSurfaceLocal"),
											description: t("agents.botWorkSurfaceLocalDesc"),
										},
										{
											value: "off",
											label: t("agents.botWorkSurfaceOff"),
											description: t("agents.botWorkSurfaceOffDesc"),
										},
									]}
									onChange={setWorkSurface}
									inheritLabel={t("agents.botWorkSurfaceAuto")}
									inheritDescription={t("agents.botWorkSurfaceAutoDesc")}
									placeholder={t("agents.botWorkSurfaceAuto")}
									searchPlaceholder={t("agents.botWorkSurfaceSection")}
									emptyLabel={t("agents.botWorkSurfaceSection")}
									ariaLabel={t("agents.botWorkSurfaceSection")}
									disabled={busy}
								/>
								<span className="gui-field-hint gui-bot-settings-hint">{t("agents.botWorkSurfaceDesc")}</span>
							</div>

							<div className="gui-field gui-bot-settings-field">
								<div className="gui-bot-acp-field-head">
									<span className="gui-field-label gui-bot-settings-label">
										{t("agents.botControlSection")}
									</span>
									{isLocalEngine ? (
										<span className="gui-bot-acp-delegated-badge" data-bot-acp-control-disabled="">
											{copyAcp("controlNativeOnlyBadge")}
										</span>
									) : null}
								</div>
								<BotChoicePicker
									field="computerLevel"
									value={computerLevel}
									options={[
										{
											value: "off",
											label: t("agents.botControlOff"),
											description: t("agents.botControlOffDesc"),
										},
										{
											value: "view",
											label: t("agents.botControlView"),
											description: t("agents.botControlViewDesc"),
										},
										{
											value: "background",
											label: t("agents.botControlBackground"),
											description: t("agents.botControlBackgroundDesc"),
										},
										{
											value: "foreground",
											label: t("agents.botControlForeground"),
											description: t("agents.botControlForegroundDesc"),
										},
										{
											value: "full",
											label: t("agents.botControlFull"),
											description: t("agents.botControlFullDesc"),
										},
									]}
									onChange={setComputerLevel}
									inheritLabel={t("agents.botControlDefault")}
									inheritDescription={t("agents.botControlDefaultDesc")}
									placeholder={t("agents.botControlDefault")}
									searchPlaceholder={t("agents.botControlSection")}
									emptyLabel={t("agents.botControlSection")}
									ariaLabel={t("agents.botControlSection")}
									disabled={busy || isLocalEngine || workSurface === "browser" || workSurface === "off"}
								/>
								<span className="gui-field-hint gui-bot-settings-hint">
									{isLocalEngine ? copyAcp("controlNativeOnlyHint") : t("agents.botControlDesc")}
								</span>
							</div>

							{/* The persona is the bot's own voice, and it had no editor at all:
							 *  the three markdown files were read by the prompt and writable
							 *  by nothing. One textarea with a part switch keeps the dialog
							 *  one column; a tab per file would be three empty boxes until
							 *  someone filled them. */}
							<div className="gui-field gui-bot-settings-field">
								<span className="gui-field-label gui-bot-settings-label">{t("agents.botsPersona")}</span>
								<div className="gui-bot-settings-tabs" role="tablist" aria-label={t("agents.botsPersona")}>
									{(["soul", "identity", "user"] as const).map(part => (
										<button
											key={part}
											type="button"
											role="tab"
											aria-selected={personaPart === part}
											className={`gui-bot-settings-tab${personaPart === part ? " gui-bot-settings-tab--active" : ""}`}
											data-bot-persona-part={part}
											onClick={() => setPersonaPart(part)}
										>
											{part === "soul"
												? t("agents.botsPersonaSoul")
												: part === "identity"
													? t("agents.botsPersonaIdentity")
													: t("agents.botsPersonaUser")}
										</button>
									))}
								</div>
								<textarea
									className="gui-input gui-textarea"
									data-bot-persona={personaPart}
									value={persona[personaPart]}
									placeholder={
										personaPart === "soul"
											? t("agents.botsPersonaSoulHint")
											: personaPart === "identity"
												? t("agents.botsPersonaIdentityHint")
												: t("agents.botsPersonaUserHint")
									}
									onChange={event =>
										setPersona(previous => ({ ...previous, [personaPart]: event.target.value }))
									}
									disabled={personaFailed}
									rows={5}
								/>
								<span className="gui-field-hint gui-bot-settings-hint">
									{personaFailed ? t("agents.botsLoadFailed") : t("agents.botsPersonaHint")}
								</span>
							</div>

							{/* Memory, placement and routines belong to a bot that already
							 *  exists, as do the workspace and persona. Showing them on a
							 *  draft left empty cards in the create dialog. */}
							{/* What this bot remembers, the reference's Memory panel in the same
							 *  card language as everything else here. Read-only on purpose: the
							 *  bot writes these files itself, and an editor in this dialog would
							 *  be a second writer racing it. The gauge is the one number a person
							 *  acts on — it says how much of the budget is spent, and the list
							 *  below says which files are doing it. */}
							<div className="gui-field gui-bot-settings-field">
								<span className="gui-field-label gui-bot-settings-label">{t("agents.botsMemory")}</span>
								{memory === null ? (
									<span className="gui-field-hint gui-bot-settings-hint">{t("agents.botsMemoryLoading")}</span>
								) : memoryFailed ? (
									<span className="gui-field-hint gui-bot-settings-hint">{t("agents.botsLoadFailed")}</span>
								) : memory.supported === false ? (
									<span className="gui-field-hint gui-bot-settings-hint">
										{t("agents.botsMemoryUnsupported")}
									</span>
								) : (memory.files ?? []).length === 0 ? (
									<span className="gui-field-hint gui-bot-settings-hint">{t("agents.botsMemoryEmpty")}</span>
								) : (
									<>
										<div
											className="gui-bot-memory-gauge"
											data-bot-memory-gauge={gaugeTone}
											role="img"
											aria-label={t("agents.botsMemoryUsed", { percent: String(gaugePercent) })}
										>
											<span className="gui-bot-memory-gauge-fill" style={{ width: `${gaugePercent}%` }} />
										</div>
										<span className="gui-field-hint gui-bot-settings-hint">
											{t("agents.botsMemoryUsed", { percent: String(gaugePercent) })}
										</span>
										<div className="gui-bot-memory-files">
											{(memory.files ?? []).map(file => (
												<button
													key={file.name}
													type="button"
													className="gui-bot-memory-file"
													data-bot-memory-file={file.name}
													data-open={memoryPreview?.name === file.name ? "true" : undefined}
													aria-expanded={memoryPreview?.name === file.name}
													onClick={() => void revealMemoryFile(file.name)}
													disabled={busy}
												>
													<span className="gui-bot-memory-file-name">{file.name}</span>
													<span className="gui-bot-memory-file-size">{formatBytes(file.size)}</span>
												</button>
											))}
										</div>
										{memoryPreview ? (
											<div className="gui-bot-memory-preview" data-bot-memory-preview={memoryPreview.name}>
												<span className="gui-bot-memory-preview-name">{memoryPreview.name}</span>
												{memoryPreview.text === null ? (
													<span className="gui-field-hint gui-bot-settings-hint">
														{t("agents.botsMemoryLoading")}
													</span>
												) : (
													<pre className="gui-bot-memory-preview-body">
														{memoryPreview.text.trim() || t("agents.botsMemoryFileEmpty")}
													</pre>
												)}
											</div>
										) : null}
									</>
								)}
							</div>

							{/* The lane's placement facts, as one group: a pin and a hide are the
							 *  two switches that decide where this bot sits in the list, and the
							 *  reference keeps them under one "Sidebar" heading for exactly that
							 *  reason. Each commits on its own — neither is a field of the form,
							 *  so setting one never re-saves the model or the folder.
							 *
							 *  The main bot has no hide: it is how the lane opens, and the
							 *  daemon refuses it too. It keeps its pin, because a pin on the
							 *  main bot is still a real statement ("reach for this first"). */}
							<div className="gui-field gui-bot-settings-field">
								<span className="gui-field-label gui-bot-settings-label">{t("agents.botsPlacement")}</span>
								{!isDraft && (
									<div className="gui-bot-settings-switchrow">
										<span className="gui-bot-settings-switchcopy">
											<span className="gui-bot-settings-switchlabel">{t("agents.botsMain")}</span>
											<span className="gui-field-hint gui-bot-settings-hint">
												{onlyMain
													? t("agents.botsMainOnlyHint")
													: isPrivate
														? t("agents.botsMainPrivateHint")
														: t("agents.botsMainHint")}
											</span>
										</span>
										<Switch
											checked={main}
											ariaLabel={t("agents.botsMain")}
											dataAttrs={{ "data-bot-main": main ? "true" : "false" }}
											disabled={busy || onlyMain || isPrivate}
											onChange={next => void toggleFlag("main", next)}
										/>
									</div>
								)}
								<div className="gui-bot-settings-switchrow">
									<span className="gui-bot-settings-switchcopy">
										<span className="gui-bot-settings-switchlabel">{t("agents.botsPin")}</span>
										<span className="gui-field-hint gui-bot-settings-hint">{t("agents.botsPinHint")}</span>
									</span>
									<Switch
										checked={pinned}
										ariaLabel={t("agents.botsPin")}
										dataAttrs={{ "data-bot-pinned": pinned ? "true" : "false" }}
										disabled={busy}
										onChange={next => void toggleFlag("pinned", next)}
									/>
								</div>
								{bot?.main === true ? null : (
									<div className="gui-bot-settings-switchrow">
										<span className="gui-bot-settings-switchcopy">
											<span className="gui-bot-settings-switchlabel">{t("agents.botsHide")}</span>
											<span className="gui-field-hint gui-bot-settings-hint">
												{t("agents.botsHideHint")}
											</span>
										</span>
										<Switch
											checked={hidden}
											ariaLabel={t("agents.botsHide")}
											dataAttrs={{ "data-bot-hidden": hidden ? "true" : "false" }}
											disabled={busy}
											onChange={next => void toggleFlag("hidden", next)}
										/>
									</div>
								)}
								{bot?.main === true ? null : (
									<div className="gui-bot-settings-switchrow">
										<span className="gui-bot-settings-switchcopy">
											<span className="gui-bot-settings-switchlabel">{t("agents.botsPrivate")}</span>
											<span className="gui-field-hint gui-bot-settings-hint">
												{t("agents.botsPrivateHint")}
											</span>
										</span>
										<Switch
											checked={isPrivate}
											ariaLabel={t("agents.botsPrivate")}
											dataAttrs={{ "data-bot-private": isPrivate ? "true" : "false" }}
											disabled={busy}
											onChange={next => void toggleFlag("private", next)}
										/>
									</div>
								)}
							</div>

							{/* The bot's routines, the reference's ScheduleSummary: what it does
							 *  on a schedule, with the next run. Pausing and running happen
							 *  here; editing the task itself stays in the task center. */}
							<div className="gui-field gui-bot-settings-field">
								<span className="gui-field-label gui-bot-settings-label">{t("agents.groupRoutines")}</span>
								<RoutineList
									routines={routines}
									emptyHint={routinesFailed ? t("agents.botsLoadFailed") : t("agents.botRoutinesEmpty")}
									busy={routineBusy}
									onNew={bot ? () => openScheduledTaskNewForBot(bot.id) : undefined}
									onToggle={(routine, enabled) => {
										if (!rpc || !bot) return;
										setRoutineBusy(true);
										void rpc
											.request("cron.toggle", { id: routine.id, enabled })
											.then(raw => {
												const tasks = ((raw as { tasks?: unknown } | null)?.tasks ?? []) as Array<
													Record<string, unknown>
												>;
												setRoutines(routinesFor(tasks, [bot.id]));
											})
											.catch(error => {
												pushActionToast({
													kind: "error",
													message: t("agents.groupRoutinesToggleFailed"),
													details: errorText(error),
												});
											})
											.finally(() => setRoutineBusy(false));
									}}
									onRunNow={routine => {
										if (!rpc) return;
										void rpc.request("cron.runNow", { id: routine.id }).catch(error => {
											pushActionToast({
												kind: "error",
												message: t("agents.groupRoutinesRunFailed"),
												details: errorText(error),
											});
										});
									}}
								/>
								<span className="gui-field-hint gui-bot-settings-hint">{t("agents.groupRoutinesHint")}</span>
							</div>
						</>
					)}
				</div>

				<div className="gui-bot-settings-actions">
					<button type="button" className="gui-btn" onClick={onClose} disabled={busy}>
						{t("settings.cancel")}
					</button>
					<button
						type="button"
						className="gui-btn gui-btn-primary"
						onClick={() => void save()}
						disabled={busy || !dirty}
					>
						{isDraft ? t("agents.botsCreateConfirm") : t("settings.confirm")}
					</button>
				</div>
			</div>
			{engineSwitch.dialog}
		</DialogFrame>
	);
}
