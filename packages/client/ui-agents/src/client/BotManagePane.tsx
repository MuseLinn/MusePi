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
 * The identity head still uses `gui-agent-info-head` so the island morph finds
 * `.gui-agent-info-head > .gui-agent-avatar`.
 */

import type { RpcClient } from "@musepi/client-core";
import { Segmented, t } from "@musepi/client-core";
import {
	type BotManagePage,
	BotManagePages,
	type BotManageRpc,
	botManageTitle,
	parentManagePage,
} from "@musepi/client-core/src/components/bot-manage/BotManagePages";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { type BotFaceColor, type BotMaterial, botFace } from "@musepi/client-core/src/lib/bot-face";
import { setCachedBotPhoto, useBotPhoto } from "@musepi/client-core/src/lib/bot-photo";
import { encodeBotAvatar, randomPreset, randomStyleFor, tintFromText } from "@musepi/client-core/src/lib/bot-tints";
import type { ComputerControl } from "@musepi/client-core/src/lib/computer-control";
import type { ComputerPlace } from "@musepi/client-core/src/lib/computer-place";
import { currentFrame, findComputerTool } from "@musepi/client-core/src/lib/computer-viewer";
import { useConfirm, usePrompt } from "@musepi/client-core/src/lib/prompt-dialog";
import { BotLibraryPane } from "@musepi/client-ui-agents/src/client/BotLibraryPane";
import { type ComputerTabId, ComputerWindow } from "@musepi/client-ui-agents/src/client/ComputerWindow";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { ThinkingSection } from "@musepi/client-ui-composer/src/composer/ThinkingSelector";
import {
	closeMemorySummaryDialog,
	MemoryDialog,
	openMemorySummaryDialog,
} from "@musepi/client-ui-conversation/src/client/MemoryDialog";
import { MenuPopup } from "@musepi/client-ui-primitives/client";
import { thinkingLabel } from "@musepi/client-ui-settings-form";
import type { BotIdentity } from "@musepi/pi-coding-agent/bots/store";
import { ChevronLeft, ChevronRight, Settings } from "lucide-react";
import {
	type CSSProperties,
	type KeyboardEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { BotAppearancePicker } from "./appearance";
import { BotAvatarLibrary } from "./BotAvatarLibrary";
import { BotComputerPane } from "./BotComputerPane";
import { BotPermissionPane } from "./BotPermissionPane";
import { BotLookTabs } from "./bot-look-tabs";
import { joinBotModel, splitBotModel } from "./bot-model-level";
import {
	addCustomLocalAgentViaPrompts,
	type BotChoiceOption,
	BotChoicePicker,
	EngineTabs,
	engineSwitchNotes,
	GuidedLoginPanel,
	inheritLabel,
	localEngineOptions,
	resolvedDefaultOption,
	rollPartForEngineSwitch,
	useLocalAgentLogin,
	useLocalEngineRows,
} from "./model-picker";
import { useModelLadder } from "./use-model-ladder";

const FACE_IDS: readonly string[] = AVATAR_PRESETS.map(preset => preset.id);

/**
 * Two tabs under the pinned hero (DS-Bot / OpenMausBot IA): avatar, name and
 * title on top, the strip below controlling the body.
 *
 * - **Details** is the first page: identity rows, then permission, memory,
 *   routines and the computer entry — the facts a person checks before
 *   trusting the bot with a task (DS puts permission and memory counts on
 *   this page; OMB puts the computer entry here too). Memory opens the
 *   summary dialog; the computer entry pushes the computer page.
 * - **Library** is what the bot produced in conversation: files and learned
 *   skills, searchable and sortable (OpenMausBot/GrokBot). It is NOT memory —
 *   the summary the prompt carries lives behind the details memory row.
 */
const TABS = [
	{ id: "details", labelKey: "agents.botManageTabDetails" },
	{ id: "library", labelKey: "agents.botManageTabLibrary" },
] as const;

type BotTab = (typeof TABS)[number]["id"];

/**
 * 从"现在有没有 computer 在跑"推出控制状态。
 *
 * 这是整套接管功能里唯一一处判断，所以它必须只有一个答案来源：运行中的
 * 工具表。`computerOn` 只表示工具在表里，不表示它正在动——一个开着的工具
 * 可以一整天不碰你的屏幕。
 *
 * `approvalWaiting` 优先于一切：一张待答的审批卡意味着 agent 停在那里等你，
 * 那时说"它在操作"是错的。
 */
function controlOf(
	activeTools: ReadonlyMap<string, { toolCallId: string; toolName: string; partialResult?: unknown }> | undefined,
	approvalWaiting: boolean,
): ComputerControl {
	if (approvalWaiting) return { state: "waiting", waitingFor: "approval" };
	if (findComputerTool(activeTools)) return { state: "agent" };
	// Nothing is running. Whether the tool is enabled does NOT change this: a
	// tool being available is not a claim that anything is happening, and
	// inventing a state for it would make the bar say "operating" on an idle
	// machine.
	return { state: "idle" };
}

interface ModelRow {
	id: string;
	name?: string;
	provider: string;
	providerLabel?: string;
	isDefault?: boolean;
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
			...(model.isDefault ? { isDefault: true } : {}),
		}));
}

function presetChoices(presets: readonly PresetRow[]): BotChoiceOption[] {
	return presets
		.filter(preset => typeof preset?.id === "string" && preset.id !== "")
		.map(preset => ({ value: preset.id, label: preset.label ?? preset.id }));
}

// A failed or missing read throws: merging over {} after a transient failure
// would write a whole-replace upsert carrying only the patch, silently
// wiping the bot's model/preset/workspace/avatar. Callers toast the error.
async function saveIdentity(rpc: RpcClient, botId: string, patch: Partial<BotIdentity>): Promise<BotIdentity> {
	const current = await rpc.request<BotIdentity | null>("bot.get", { id: botId });
	if (current === null) throw new Error(`bot "${botId}" no longer exists`);
	const next = { ...current, ...patch, id: botId } as BotIdentity;
	await rpc.request("bot.upsert", next);
	return next;
}

export function BotManagePane({
	rpc,
	bot,
	sessionId,
	computerEnabled,
	activeTools,
	approvalWaiting = false,
	onComputerChanged,
	onSaved,
	onOpenKnowledge,
}: {
	rpc: RpcClient;
	bot: BotIdentity;
	/** The bot's conversation — the permission history is read per session. */
	sessionId?: string;
	/** Whether this conversation offers the `computer` tool. Absent means the
	 *  caller has no computer surface, and the tab says so instead of
	 *  pretending it is off. */
	computerEnabled?: boolean;
	/** Running tool calls from the live session snapshot. The computer tab
	 *  reads its preview frames straight out of the running `computer` call —
	 *  they travel on the tool-update bypass and never reach a transcript, so
	 *  this is the only place they exist. */
	activeTools?: ReadonlyMap<string, { toolCallId: string; toolName: string; partialResult?: unknown }>;
	/** A decision is waiting on the person. When one is, the bar must not say
	 *  the agent is operating — it is parked, not working. */
	approvalWaiting?: boolean;
	/** The daemon accepted a new computer-tool state. */
	onComputerChanged?(enabled: boolean): void;
	onSaved?(next: BotIdentity): void;
	/** Open the existing notes / knowledge tab in this column. */
	onOpenKnowledge?(): void;
}): ReactNode {
	const [appearOpen, setAppearOpen] = useState(false);
	const heroRef = useRef<HTMLElement | null>(null);
	const [busy, setBusy] = useState(false);
	const [tab, setTab] = useState<BotTab>("details");
	const [memoryFileCount, setMemoryFileCount] = useState(0);
	const [computerOn, setComputerOn] = useState(computerEnabled === true);
	const [computerWindowOpen, setComputerWindowOpen] = useState(false);
	const [computerPlace, setComputerPlace] = useState<ComputerPlace>("auto");
	const [page, setPage] = useState<BotManagePage>({ id: "home" });
	const [memoryDialogOpen, setMemoryDialogOpen] = useState(false);
	/** Inline identity editing (name / short title) in the hero: which field
	 *  is being edited, its draft, and the row-local error. Saves merge over
	 *  a FRESH bot.get (saveIdentity), so a field changed elsewhere meanwhile
	 *  (model, persona…) is never overwritten by this pane's stale copy. */
	const [editingField, setEditingField] = useState<"name" | "title" | null>(null);
	const [inlineDraft, setInlineDraft] = useState("");
	const [inlineError, setInlineError] = useState<string | null>(null);
	const [inlineSaving, setInlineSaving] = useState(false);
	/** Blur-after-Escape and double-commit guards: Escape marks cancelled
	 *  before unmounting, so the blur that follows cannot resurrect the draft
	 *  as a save; the saving ref spans Enter-then-blur double entry. */
	const inlineCancelledRef = useRef(false);
	const inlineSavingRef = useRef(false);
	/** The memory row the dialog morphed from, for the morph back on close. */
	const memoryOriginRef = useRef<HTMLElement | null>(null);
	/** The computer page pushed over details (OMB: entry row on page one). */
	const [computerOpen, setComputerOpen] = useState(false);
	const [computerWindowTab, setComputerWindowTab] = useState<ComputerTabId>("home");
	/** MCP authorization (loopback bot MCP): this bot's bearer token + the
	 *  daemon endpoint, loaded per bot; rotation/revocation write through. */
	const [mcpToken, setMcpToken] = useState<string | null>(null);
	const [mcpEndpoint, setMcpEndpoint] = useState<string | null>(null);
	const [mcpBusy, setMcpBusy] = useState(false);
	/** Webhook inbound (loopback bot webhook): this bot's secret + inbound
	 *  paths, masked until revealed; rotate/revoke write through. */
	const [webhookSecret, setWebhookSecret] = useState<string | null>(null);
	const [webhookBase, setWebhookBase] = useState<string | null>(null);
	const [webhookBusy, setWebhookBusy] = useState(false);
	const [webhookRevealed, setWebhookRevealed] = useState(false);
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<{ token: string | null }>("bot.mcpToken", { id: bot.id })
			.then(res => {
				if (alive) setMcpToken(res.token);
			})
			.catch(() => {});
		void rpc
			.request<{ url: string | null }>("bot.mcpEndpoint", {})
			.then(res => {
				if (alive) setMcpEndpoint(res.url);
			})
			.catch(() => {});
		void rpc
			.request<{ secret: string | null }>("bot.webhookSecret", { id: bot.id })
			.then(res => {
				if (alive) setWebhookSecret(res.secret);
			})
			.catch(() => {});
		void rpc
			.request<{ url: string | null }>("bot.webhookEndpoint", {})
			.then(res => {
				if (alive) setWebhookBase(res.url);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc, bot.id]);

	// The preview frame, read from the running computer call. Shared between the
	// tab's stage and the full window so both show the same instant — two
	// readers would drift by a frame and look like two machines.
	const preview = useMemo(() => currentFrame(activeTools, undefined), [activeTools]);

	// Stays in step with the caller without fighting a local toggle: the prop
	// is the truth when it changes, and the local set keeps the switch
	// responsive between the request and the next snapshot.
	useEffect(() => {
		setComputerOn(computerEnabled === true);
	}, [computerEnabled]);
	const [models, setModels] = useState<BotChoiceOption[]>([]);
	const [presets, setPresets] = useState<BotChoiceOption[]>([]);
	const [defaultRole, setDefaultRole] = useState<string | null>(null);
	const resolvedDefault = resolvedDefaultOption(defaultRole, models);
	const defaultModelLabel = resolvedDefault?.label ?? null;
	const { rows: localEngineRows, reload: reloadLocalEngines } = useLocalEngineRows(rpc, true);
	const guidedLogin = useLocalAgentLogin(rpc);
	const [engineTab, setEngineTab] = useState<"model" | "local">(() => (bot.engine ? "local" : "model"));
	const { confirm } = useConfirm();
	const { prompt } = usePrompt();
	const snapshot = useRef<{ avatar: string; color: string }>({ avatar: bot.avatar ?? "", color: bot.color ?? "" });
	const face = useMemo(() => botFace(bot, FACE_IDS), [bot]);
	const photoSrc = useBotPhoto(rpc, bot.id, face.preset === "photo");
	const tintColor = bot.color?.trim() || tintFromText(bot.name || bot.id);
	const tint = { "--bot-tint": tintColor } as CSSProperties;
	// Batch look apply (#W204): other bots whose SHAPE (preset/style)
	// differs from this bot's current pick, fetched when the picker opens.
	// Applying reuses the same write face (saveIdentity per bot) with each
	// target's own seed, so individuals stay distinct faces of one shape.
	const [otherBots, setOtherBots] = useState<BotIdentity[]>([]);
	useEffect(() => {
		if (!appearOpen) return;
		let alive = true;
		void rpc
			.request<BotIdentity[]>("bot.list", {})
			.then(list => {
				if (alive) setOtherBots(Array.isArray(list) ? list : []);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [appearOpen, rpc]);
	const lookShapeKey = (candidate: BotIdentity): string => {
		const f = botFace(candidate, FACE_IDS);
		return `${f.preset ?? ""}/${f.style ?? ""}`;
	};
	const batchTargets = otherBots.filter(other => other.id !== bot.id && lookShapeKey(other) !== lookShapeKey(bot));
	const applyLookToOthers = async (): Promise<void> => {
		if (busy || batchTargets.length === 0) return;
		setBusy(true);
		try {
			for (const target of batchTargets) {
				const targetFace = botFace(target, FACE_IDS);
				await saveIdentity(rpc, target.id, {
					avatar: encodeBotAvatar(face.preset, targetFace.seed, target.id, face.style),
					color: tintColor,
					mascotFaceColor: face.faceColor,
					material: face.material,
				});
			}
			const list = await rpc.request<BotIdentity[]>("bot.list", {}).catch(() => null);
			if (Array.isArray(list)) setOtherBots(list);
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
	/** The identity's model selector, split into the model and its `:level`
	 *  suffix. The suffix is what the thinking ladder edits, and the bare model
	 *  is what the catalog rows match — one stored string, two readings. */
	const modelState = splitBotModel(bot.model);
	const modelLadder = useModelLadder(rpc, modelState.model);
	const badges = [
		bot.main === true ? t("agents.botsMain") : null,
		bot.pinned === true ? t("agents.botsPinned") : null,
		bot.hidden === true ? t("agents.botsHide") : null,
	].filter((item): item is string => item !== null);

	const call: BotManageRpc = {
		call: (method, params) => rpc.request(method, params),
	};

	// Per-bot connector switches (DS BotConnectors parity): the connector
	// state carries this bot's opt-outs (`offFor`); toggling writes the
	// opt-out and re-derives the live session's selection daemon-side.
	const [connectors, setConnectors] = useState<Array<{
		name: string;
		status: string;
		connectorId?: string;
		offForBots?: string[];
	}> | null>(null);
	const [connectorBusyId, setConnectorBusyId] = useState<string | null>(null);
	const loadConnectors = useCallback((): void => {
		if (!sessionId) {
			setConnectors(null);
			return;
		}
		void rpc
			.request<{ servers?: Array<{ name: string; status: string; connectorId?: string; offForBots?: string[] }> }>(
				"connectors.list",
				{ sessionId },
			)
			.then(res => setConnectors((res.servers ?? []).filter(s => s.connectorId)))
			.catch(() => setConnectors(null));
	}, [rpc, sessionId]);
	useEffect(() => {
		loadConnectors();
	}, [loadConnectors]);
	const toggleConnector = (connectorId: string, off: boolean): void => {
		setConnectorBusyId(connectorId);
		void rpc
			.request("connectors.setBotOff", { id: connectorId, botId: bot.id, off })
			.then(() => loadConnectors())
			.catch(() => loadConnectors())
			.finally(() => setConnectorBusyId(null));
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
				setDefaultRole(res?.modelRoles?.default ?? null);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc]);

	// The badge on the library tab: how many memory files this bot keeps. One
	// count, fetched once per bot — the tab itself reads the contents when it
	// is opened, so a pane nobody opens costs a single small request.
	useEffect(() => {
		let alive = true;
		void rpc
			.request<{ files?: unknown[]; supported?: boolean }>("memory.workspace", { botId: bot.id })
			.then(res => {
				if (!alive) return;
				setMemoryFileCount(res?.supported === false ? 0 : (res?.files?.length ?? 0));
			})
			.catch(() => {
				if (alive) setMemoryFileCount(0);
			});
		return () => {
			alive = false;
		};
	}, [rpc, bot.id]);

	const writeLook = async (next: {
		avatar?: string;
		color?: string;
		mascotFaceColor?: BotFaceColor | null;
		material?: BotMaterial | null;
	}): Promise<void> => {
		// A pick dropped by the busy guard must say so: the picker is live, and
		// a silent drop reads as "applied" until the next render reverts it.
		if (busy) {
			pushActionToast({ kind: "error", message: t("agents.botsBusySave") });
			return;
		}
		setBusy(true);
		try {
			const identity = await saveIdentity(rpc, bot.id, {
				avatar: next.avatar !== undefined ? next.avatar || undefined : bot.avatar,
				color: next.color !== undefined ? next.color || undefined : bot.color,
				// Face ink/material ride along only when the pick touched them:
				// absent key = keep the stored value (saveIdentity merges over
				// a fresh read), explicit null/undefined = clear the override.
				...("mascotFaceColor" in next ? { mascotFaceColor: next.mascotFaceColor ?? undefined } : {}),
				...("material" in next ? { material: next.material ?? undefined } : {}),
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
		if (busy) {
			pushActionToast({ kind: "error", message: t("agents.botsBusySave") });
			return;
		}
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

	/**
	 * Turn the `computer` tool on or off for this conversation.
	 *
	 * Per SESSION, not per bot: the tool's presence is a property of the live
	 * agent, and a bot may legitimately need it in one conversation and not
	 * another. The bot's identity keeps the durable half (its permission), so
	 * turning the tool on does not silently grant anything.
	 */
	const setComputer = async (next: boolean): Promise<void> => {
		if (!sessionId || busy) return;
		setBusy(true);
		try {
			await rpc.request("session.setComputerEnabled", { sessionId, enabled: next });
			setComputerOn(next);
			onComputerChanged?.(next);
		} catch (error) {
			pushActionToast({
				kind: "error",
				message: t("agents.botComputerToggleFailed"),
				details: errorText(error),
			});
		} finally {
			setBusy(false);
		}
	};

	/** The workplace and the tool's availability are one decision, not two:
	 *  `off` really turns the tool off, and any other choice needs it on.
	 *  Leaving them able to disagree is how a bar says "off" while the agent
	 *  keeps driving. Shared by the tiles here and in the full window. */
	const changeComputerPlace = (next: ComputerPlace): void => {
		setComputerPlace(next);
		void setComputer(next !== "off");
	};

	const openAppear = (): void => {
		snapshot.current = { avatar: bot.avatar ?? "", color: bot.color ?? "" };
		setAppearOpen(true);
		// Tab resets to 形象 on each open: BotLookTabs remounts with the popover.
		setComputerOpen(false);
		setPage({ id: "home" });
	};

	const onHeadKey = (event: KeyboardEvent<HTMLElement>): void => {
		// Typing in the inline editors (or tabbing through their buttons) must
		// never read as the head's own Enter/Space toggle.
		if ((event.target as HTMLElement).closest("input, textarea")) return;
		if (event.key !== "Enter" && event.key !== " ") return;
		event.preventDefault();
		if (appearOpen) setAppearOpen(false);
		else openAppear();
	};

	const startInlineEdit = (field: "name" | "title"): void => {
		inlineCancelledRef.current = false;
		setInlineDraft(field === "name" ? bot.name : (bot.title ?? ""));
		setInlineError(null);
		setEditingField(field);
	};

	const cancelInlineEdit = (): void => {
		inlineCancelledRef.current = true;
		setEditingField(null);
		setInlineError(null);
	};

	/** Commit on Enter or blur (the click-the-text form has no buttons):
	 *  unchanged text just exits, Escape already marked cancelled. */
	const commitInlineEdit = async (): Promise<void> => {
		if (!editingField || inlineCancelledRef.current || inlineSavingRef.current) return;
		const field = editingField;
		const trimmed = inlineDraft.trim();
		if (field === "name" && !trimmed) {
			setInlineError(t("agents.botsNameRequired"));
			return;
		}
		const current = field === "name" ? bot.name : (bot.title ?? "");
		if (trimmed === current) {
			setEditingField(null);
			setInlineError(null);
			return;
		}
		inlineSavingRef.current = true;
		setInlineSaving(true);
		setInlineError(null);
		try {
			// Fresh merge inside saveIdentity: only this field replaces, every
			// other field comes from the record as it stands NOW.
			const identity = await saveIdentity(rpc, bot.id, { [field]: trimmed || undefined });
			onSaved?.(identity);
			setEditingField(null);
		} catch (error) {
			// Stay in edit mode with the draft intact; the row says why.
			setInlineError(error instanceof Error && error.message ? error.message : t("agents.botsSaveFailed"));
		} finally {
			inlineSavingRef.current = false;
			setInlineSaving(false);
		}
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

	/** Upload a photo face: the file lands first (the upsert requires it on
	 *  disk), then the token switches to `photo` on the same immediate-write
	 *  path as every other look change. */
	const uploadPhoto = async (dataUrl: string): Promise<void> => {
		if (busy) {
			pushActionToast({ kind: "error", message: t("agents.botsBusySave") });
			return;
		}
		setBusy(true);
		try {
			const written = await rpc.request<{ dataUrl: string }>("bot.avatarWrite", { id: bot.id, dataUrl });
			setCachedBotPhoto(bot.id, written.dataUrl);
			const identity = await saveIdentity(rpc, bot.id, { avatar: "photo", color: tintColor });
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

	/** Apply a library/candidate photo (#W245): the slot file is already
	 *  written daemon-side (setCurrent), so this only switches the identity
	 *  token (the uploadPhoto order minus its avatarWrite). */
	const applyLibraryPhoto = async (dataUrl: string): Promise<void> => {
		if (busy) {
			pushActionToast({ kind: "error", message: t("agents.botsBusySave") });
			return;
		}
		setBusy(true);
		try {
			setCachedBotPhoto(bot.id, dataUrl);
			const identity = await saveIdentity(rpc, bot.id, { avatar: "photo", color: tintColor });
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

	/** Remove the photo: the face moves off `photo` first, so no identity is
	 *  left pointing at a deleted file, then the file goes. */
	const removePhoto = async (): Promise<void> => {
		if (busy) {
			pushActionToast({ kind: "error", message: t("agents.botsBusySave") });
			return;
		}
		setBusy(true);
		try {
			const fallback = AVATAR_PRESETS[0]?.id ?? "";
			const identity = await saveIdentity(rpc, bot.id, {
				avatar: encodeBotAvatar(fallback, face.seed, bot.id),
				color: tintColor,
			});
			await rpc.request("bot.avatarRemove", { id: bot.id }).catch(() => {});
			setCachedBotPhoto(bot.id, null);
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

	const shuffle = (): void => {
		// Random picks a new LOOK only — the colour the person chose stays.
		const nextPreset = randomPreset(FACE_IDS, face.preset);
		const nextStyle = randomStyleFor(nextPreset, nextPreset === face.preset ? face.style : undefined);
		void writeLook({
			avatar: encodeBotAvatar(nextPreset, face.seed, bot.id, nextStyle),
			color: tintColor,
		});
	};

	const hero = (
		<header
			ref={heroRef}
			className="gui-agent-info-head gui-bot-manage-head"
			data-agent-role="bot"
			data-bot-face={face.preset ?? ""}
			data-bot-appear-toggle=""
			style={tint}
			role="button"
			tabIndex={0}
			aria-label={t("agents.botsLookEdit")}
			title={t("agents.botsLookEdit")}
			aria-expanded={appearOpen}
			onClick={event => {
				// Only the avatar itself opens the look popover; name/title text
				// goes to inline editing and the rest of the head is inert.
				if (!(event.target as HTMLElement).closest(".gui-agent-avatar")) return;
				if (appearOpen) setAppearOpen(false);
				else openAppear();
			}}
			onKeyDown={onHeadKey}
		>
			{/* Remount on every look change so the preview pops on pick (the
			 * create dialog's hero does the same); steady until then. The face
			 * stays a DIRECT child of the head: the island morph anchors on
			 * `.gui-agent-info-head > .gui-agent-avatar`, so no wrapper may
			 * sit between them — the pop class rides the avatar root itself. */}
			<AgentAvatar
				key={`${face.preset}:${face.style ?? ""}:${tintColor}:${face.faceColor ?? ""}:${face.material ?? ""}:${face.preset === "photo" ? (photoSrc ?? "") : ""}`}
				className="gui-bot-settings-face--pop"
				state="listening"
				pinnedMood={bot.defaultMood}
				badge={bot.main === true ? "crown" : undefined}
				size={72}
				seed={face.seed}
				preset={face.preset}
				style={face.style}
				tint={tintColor}
				ink={face.faceColor}
				material={face.material}
				photoSrc={photoSrc}
			/>
			<div className="gui-agent-info-identity">
				{/* Click the text itself to edit in place (dsbot/OpenMausBot form):
				    the input takes the text's own box — no pencil, no button group.
				    Enter or blur commits, Escape cancels. */}
				{editingField === "name" ? (
					<span className="bm-inline-field" onClick={event => event.stopPropagation()}>
						<input
							className="bm-input bm-inline-input"
							data-bot-manage-name-input=""
							value={inlineDraft}
							maxLength={40}
							autoFocus
							disabled={inlineSaving}
							aria-label={t("agents.botsFieldName")}
							onChange={event => setInlineDraft(event.target.value)}
							onBlur={() => void commitInlineEdit()}
							onKeyDown={event => {
								if (event.key === "Escape") {
									event.stopPropagation();
									cancelInlineEdit();
								} else if (
									event.key === "Enter" &&
									!event.nativeEvent.isComposing &&
									event.nativeEvent.keyCode !== 229
								) {
									event.preventDefault();
									event.stopPropagation();
									void commitInlineEdit();
								}
							}}
						/>
					</span>
				) : (
					<span
						className="gui-agent-info-name bm-inline-text"
						data-bot-manage-name=""
						title={bot.name}
						onClick={event => {
							event.stopPropagation();
							if (!busy) startInlineEdit("name");
						}}
					>
						{bot.name}
					</span>
				)}
				{editingField === "title" ? (
					<span className="bm-inline-field" onClick={event => event.stopPropagation()}>
						<input
							className="bm-input bm-inline-input"
							data-bot-manage-title-input=""
							value={inlineDraft}
							maxLength={40}
							placeholder={t("agents.botsTitlePlaceholder")}
							autoFocus
							disabled={inlineSaving}
							aria-label={t("agents.botsFieldTitle")}
							onChange={event => setInlineDraft(event.target.value)}
							onBlur={() => void commitInlineEdit()}
							onKeyDown={event => {
								if (event.key === "Escape") {
									event.stopPropagation();
									cancelInlineEdit();
								} else if (
									event.key === "Enter" &&
									!event.nativeEvent.isComposing &&
									event.nativeEvent.keyCode !== 229
								) {
									event.preventDefault();
									event.stopPropagation();
									void commitInlineEdit();
								}
							}}
						/>
					</span>
				) : (
					<span
						className={`${bot.title?.trim() ? "bm-inline-title-text" : "bm-inline-placeholder"} bm-inline-text`}
						data-bot-manage-title=""
						onClick={event => {
							event.stopPropagation();
							if (!busy) startInlineEdit("title");
						}}
					>
						{bot.title?.trim() || t("agents.botsTitlePlaceholder")}
					</span>
				)}
				{badges.length > 0 ? <span className="gui-agent-role-tag">{badges.join(" · ")}</span> : null}
				{inlineError && editingField ? (
					<span role="alert" className="bm-inline-error">
						{inlineError}
					</span>
				) : null}
			</div>
			{/* Settings entry (DS parity): the gear at the pane's top corner,
			 * inside the sticky head so it stays while the body scrolls. Its
			 * click stops propagation — the head itself is the look toggle. */}
			<button
				type="button"
				className="gui-icon-btn bm-head-gear"
				data-bot-manage-settings-open=""
				aria-label={t("agents.botsSettings")}
				title={t("agents.botsSettings")}
				onClick={event => {
					event.stopPropagation();
					setTab("details");
					setAppearOpen(false);
					setComputerOpen(false);
					setPage({ id: "settings" });
				}}
			>
				<Settings size={17} aria-hidden />
			</button>
		</header>
	);

	/** Settings-page identity card with the real face (the shared pages fall
	 *  back to a tinted disc on hosts without the orb kit). */
	const settingsIdentity = (
		<div className="bm-settings-id">
			<AgentAvatar
				state="listening"
				pinnedMood={bot.defaultMood}
				badge={bot.main === true ? "crown" : undefined}
				size={44}
				seed={face.seed}
				preset={face.preset}
				style={face.style}
				tint={tintColor}
				ink={face.faceColor}
				material={face.material}
				photoSrc={photoSrc}
			/>
			<div className="bm-settings-id-copy">
				<div className="bm-settings-id-name">{bot.name}</div>
				<div className="bm-settings-id-sub">
					{[bot.title?.trim(), bot.main === true ? t("agents.botsMain") : null]
						.filter((part): part is string => Boolean(part))
						.join(" · ")}
				</div>
			</div>
		</div>
	);

	/** Permission on the first page (DS parity): the tiers and the decision
	 *  history ride the details home instead of owning a tab. */
	const permissionSection = (
		<BotPermissionPane
			rpc={rpc}
			botId={bot.id}
			value={bot.permission}
			sessionId={sessionId}
			busy={busy}
			onChange={next => void writeField({ permission: next })}
		/>
	);

	/** The computer entry (OMB parity): one row on the first page, status on
	 *  its face; clicking pushes the computer page. */
	const computerSection = (
		<section className="bm-section" data-bot-computer-entry="">
			<div className="bm-section-label">{t("agents.botComputerSection")}</div>
			<div className="bm-card">
				<button
					type="button"
					className="bm-row"
					data-bot-computer-open-entry=""
					onClick={() => setComputerOpen(true)}
				>
					<span className="bm-row-label">{t("agents.botComputerTitle", { name: bot.name })}</span>
					<span className="bm-row-value">
						{preview.live
							? t("agents.botComputerEntryRunning")
							: computerOn
								? t("agents.botComputerEntryIdle")
								: t("agents.botComputerEntryOff")}
					</span>
					<ChevronRight size={16} aria-hidden className="bm-row-go" />
				</button>
			</div>
		</section>
	);

	/** MCP authorization entry: endpoint + this bot's bearer token, with
	 *  rotate (转) and revoke (吊销) beside it. The token is shown because
	 *  the person must paste it into their MCP client; it never leaves this
	 *  machine by any other surface. */
	const mcpSection = (
		<section className="bm-section" data-bot-mcp="">
			<div className="bm-section-label">{t("agents.botMcpSection")}</div>
			<div className="bm-card">
				{mcpEndpoint ? (
					<div className="bm-row">
						<span className="bm-row-label">{t("agents.botMcpEndpoint")}</span>
						<span className="bm-row-value" data-bot-mcp-endpoint="">
							{mcpEndpoint}
						</span>
					</div>
				) : null}
				{mcpToken ? (
					<>
						<div className="bm-row">
							<span className="bm-row-label">{t("agents.botMcpToken")}</span>
							<code className="bm-row-value" data-bot-mcp-token="">
								{mcpToken}
							</code>
						</div>
						<div className="flex gap-2 px-2.5 py-1.5">
							<button
								type="button"
								className="gui-btn gui-btn--sm"
								disabled={mcpBusy}
								onClick={() => void navigator.clipboard?.writeText(mcpToken).catch(() => {})}
							>
								{t("agents.botMcpCopy")}
							</button>
							<button
								type="button"
								className="gui-btn gui-btn--sm"
								disabled={!rpc || mcpBusy}
								onClick={() => {
									setMcpBusy(true);
									void rpc
										.request<{ token: string }>("bot.mcpTokenRotate", { id: bot.id })
										.then(res => setMcpToken(res.token))
										.catch(() => {})
										.finally(() => setMcpBusy(false));
								}}
							>
								{t("agents.botMcpRotate")}
							</button>
							<button
								type="button"
								className="gui-btn gui-btn--sm"
								disabled={!rpc || mcpBusy}
								onClick={() => {
									setMcpBusy(true);
									void rpc
										.request("bot.mcpTokenRevoke", { id: bot.id })
										.then(() => setMcpToken(null))
										.catch(() => {})
										.finally(() => setMcpBusy(false));
								}}
							>
								{t("agents.botMcpRevoke")}
							</button>
						</div>
					</>
				) : (
					<div className="flex gap-2 px-2.5 py-1.5">
						<button
							type="button"
							className="gui-btn gui-btn--sm"
							data-bot-mcp-issue=""
							disabled={!rpc || mcpBusy}
							onClick={() => {
								setMcpBusy(true);
								void rpc
									.request<{ token: string }>("bot.mcpTokenRotate", { id: bot.id })
									.then(res => setMcpToken(res.token))
									.catch(() => {})
									.finally(() => setMcpBusy(false));
							}}
						>
							{t("agents.botMcpIssue")}
						</button>
					</div>
				)}
				<p className="px-2.5 py-1.5 text-[12px] text-[var(--color-text-faint)]">{t("agents.botMcpHint")}</p>
			</div>
		</section>
	);

	/** Webhook inbound entry: endpoint paths (webhook + GitHub) and this
	 *  bot's secret, masked until revealed (point then copy); generate /
	 *  rotate / revoke write through the same RPCs. */
	const webhookSection = (
		<section className="bm-section" data-bot-webhook="">
			<div className="bm-section-label">{t("agents.botWebhookSection")}</div>
			<div className="bm-card">
				{webhookBase ? (
					<>
						<div className="bm-row">
							<span className="bm-row-label">{t("agents.botWebhookEndpoint")}</span>
							<span className="bm-row-value" data-bot-webhook-endpoint="">
								{webhookBase}/api/v1/bots/{bot.id}/webhook
							</span>
						</div>
						<div className="bm-row">
							<span className="bm-row-label">{t("agents.botWebhookGithubEndpoint")}</span>
							<span className="bm-row-value" data-bot-webhook-github-endpoint="">
								{webhookBase}/api/v1/bots/{bot.id}/github
							</span>
						</div>
					</>
				) : null}
				{webhookSecret ? (
					<>
						<div className="bm-row">
							<span className="bm-row-label">{t("agents.botWebhookSecret")}</span>
							<code className="bm-row-value" data-bot-webhook-secret="">
								{webhookRevealed ? webhookSecret : "••••••••••••"}
							</code>
						</div>
						<div className="flex gap-2 px-2.5 py-1.5">
							<button
								type="button"
								className="gui-btn gui-btn--sm"
								data-bot-webhook-reveal=""
								onClick={() => setWebhookRevealed(v => !v)}
							>
								{webhookRevealed ? t("agents.botWebhookHide") : t("agents.botWebhookReveal")}
							</button>
							<button
								type="button"
								className="gui-btn gui-btn--sm"
								disabled={mcpBusy || webhookBusy}
								onClick={() => void navigator.clipboard?.writeText(webhookSecret).catch(() => {})}
							>
								{t("agents.botMcpCopy")}
							</button>
							<button
								type="button"
								className="gui-btn gui-btn--sm"
								disabled={!rpc || webhookBusy}
								onClick={() => {
									setWebhookBusy(true);
									void rpc
										.request<{ secret: string }>("bot.webhookSecretRotate", { id: bot.id })
										.then(res => {
											setWebhookSecret(res.secret);
											setWebhookRevealed(true);
										})
										.catch(() => {})
										.finally(() => setWebhookBusy(false));
								}}
							>
								{t("agents.botMcpRotate")}
							</button>
							<button
								type="button"
								className="gui-btn gui-btn--sm"
								disabled={!rpc || webhookBusy}
								onClick={() => {
									setWebhookBusy(true);
									void rpc
										.request("bot.webhookSecretRevoke", { id: bot.id })
										.then(() => {
											setWebhookSecret(null);
											setWebhookRevealed(false);
										})
										.catch(() => {})
										.finally(() => setWebhookBusy(false));
								}}
							>
								{t("agents.botMcpRevoke")}
							</button>
						</div>
					</>
				) : (
					<div className="flex gap-2 px-2.5 py-1.5">
						<button
							type="button"
							className="gui-btn gui-btn--sm"
							data-bot-webhook-issue=""
							disabled={!rpc || webhookBusy}
							onClick={() => {
								setWebhookBusy(true);
								void rpc
									.request<{ secret: string }>("bot.webhookSecretRotate", { id: bot.id })
									.then(res => {
										setWebhookSecret(res.secret);
										setWebhookRevealed(true);
									})
									.catch(() => {})
									.finally(() => setWebhookBusy(false));
							}}
						>
							{t("agents.botWebhookIssue")}
						</button>
					</div>
				)}
				<p className="px-2.5 py-1.5 text-[12px] text-[var(--color-text-faint)]">{t("agents.botWebhookHint")}</p>
			</div>
		</section>
	);

	/** Engine switch from the panel: same confirmation notes and part-roll
	 *  sequence as the settings dialog (shared helpers in model-picker);
	 *  the write itself rides this pane's existing whole-identity merge. */
	const applyEngineSwitch = async (nextRoute: string, nextModel: string | undefined): Promise<void> => {
		if (busy) return;
		const notes = engineSwitchNotes(
			{
				history: t("agents.botEngineConfirmHistory"),
				memory: t("agents.botEngineConfirmMemory"),
				rooms: t("agents.botEngineConfirmRooms"),
				localMcp: t("agents.botEngineConfirmLocalMcp"),
				signIn: t("agents.botEngineConfirmSignIn"),
				privateSide: t("agents.botEngineConfirmPrivate"),
				// Route model segment (`local:<engine>/<model>`; ids may
				// contain slashes) named in the confirmation (W339).
				model: nextRoute.includes("/")
					? t("agents.botEngineConfirmModel", {
							model: nextRoute
								.replace(/^local:/, "")
								.split("/")
								.slice(1)
								.join("/"),
						})
					: undefined,
			},
			localEngineRows,
			nextRoute,
		).join("\n");
		const ok = await confirm(
			`${t("agents.botEngineConfirmTitle", { name: bot.name })}\n\n${notes}`,
			t("agents.botEngineConfirmOk"),
		);
		if (!ok) return;
		setBusy(true);
		try {
			const identity = await saveIdentity(rpc, bot.id, {
				engine: nextRoute || undefined,
				model: nextModel,
			});
			onSaved?.(identity);
			const rolled = await rollPartForEngineSwitch(rpc, bot.id);
			if (!rolled.ok) {
				pushActionToast({
					kind: "warning",
					message: t("agents.botEnginePartPending"),
					details: rolled.reason ?? "",
				});
			}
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

	const addPanelCustomAgent = useCallback(async (): Promise<void> => {
		await addCustomLocalAgentViaPrompts({
			rpc,
			prompt: title => prompt({ title }),
			labels: {
				name: t("agents.botEngineAddName"),
				command: t("agents.botEngineAddCommand"),
				kind: t("agents.botEngineAddKind"),
			},
			onAdded: entryId => {
				reloadLocalEngines(true);
				pushActionToast({ kind: "success", message: t("agents.botEngineAdded"), details: entryId });
			},
			onBadKind: () => pushActionToast({ kind: "error", message: t("agents.botEngineAddBadKind") }),
			onFailed: message => pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: message }),
		});
	}, [rpc, prompt, reloadLocalEngines]);

	const modelField = (
		<div className="bm-field-block" data-bot-manage-model="">
			<BotChoicePicker
				field="model"
				value={engineTab === "local" ? (bot.engine ?? "") : modelState.model}
				options={
					engineTab === "local"
						? localEngineOptions(localEngineRows, {
								notDetected: t("agents.botEngineNotDetected"),
								signedIn: t("agents.botEngineSignedIn"),
								signInNeeded: t("agents.botEngineSignInNeeded"),
								loginUnknown: t("agents.botEngineLoginUnknown"),
								noDriver: t("agents.botEngineNoDriver"),
								defaultSource: t("agents.botEngineDefaultSource"),
							})
						: models
				}
				onChange={value => {
					if (engineTab === "local") {
						const route = value ? `local:${value.replace(/^local:/, "")}` : "";
						if (route !== (bot.engine ?? ""))
							void applyEngineSwitch(route, splitBotModel(bot.model).model || undefined);
						return;
					}
					if (bot.engine) {
						void applyEngineSwitch("", value || undefined);
						return;
					}
					void writeField({ model: value || undefined });
				}}
				inheritLabel={
					engineTab === "local"
						? t("agents.botEngineBuiltin")
						: inheritLabel(t("agents.botsModelInherit"), defaultModelLabel)
				}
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
				tabs={
					<EngineTabs
						tab={engineTab}
						onTab={setEngineTab}
						modelLabel={t("agents.botEngineTabModel")}
						localLabel={t("agents.botEngineTabLocal")}
						ariaLabel={t("agents.botEngineSection")}
					/>
				}
				footer={
					engineTab === "local" ? (
						<>
							<div className="gui-bot-picker-footer">
								<button
									type="button"
									className="gui-btn gui-btn--sm"
									disabled={busy}
									onClick={() => reloadLocalEngines(true)}
								>
									{t("agents.botEngineRefresh")}
								</button>
								<button
									type="button"
									className="gui-btn gui-btn--sm"
									data-bot-engine-add=""
									disabled={busy}
									onClick={() => void addPanelCustomAgent()}
								>
									{t("agents.botEngineAddLocal")}
								</button>
								{localEngineRows.some(row => row.detected && row.loginState !== true && row.loginFlow) ? (
									<button
										type="button"
										className="gui-btn gui-btn--sm"
										data-bot-engine-guided-signin=""
										disabled={busy}
										onClick={() => {
											const target = localEngineRows.find(
												row => row.detected && row.loginState !== true && row.loginFlow,
											);
											if (target) guidedLogin.begin(target.id);
										}}
									>
										{t("agents.localLoginGuided")}
									</button>
								) : null}
								{localEngineRows.some(row => row.detected && row.loginState === true && row.logoutGuided) ? (
									<button
										type="button"
										className="gui-btn gui-btn--sm"
										data-bot-engine-guided-logout=""
										disabled={busy}
										onClick={() => {
											const target = localEngineRows.find(
												row => row.detected && row.loginState === true && row.logoutGuided,
											);
											if (target)
												void guidedLogin.logout(target.id).then(ok => {
													if (ok) reloadLocalEngines(true);
												});
										}}
									>
										{t("agents.localLoginLogout")}
									</button>
								) : null}
								{localEngineRows.some(row => row.detected && row.loginState !== true && row.signIn) ? (
									<button
										type="button"
										className="gui-btn gui-btn--sm"
										disabled={busy}
										onClick={() => {
											const target = localEngineRows.find(
												row => row.detected && row.loginState !== true && row.signIn,
											);
											if (target?.signIn) void navigator.clipboard?.writeText(target.signIn).catch(() => {});
										}}
									>
										{t("agents.botEngineSignIn")}
									</button>
								) : null}
							</div>
							{guidedLogin.state ? (
								<GuidedLoginPanel
									state={guidedLogin.state}
									onSubmit={value => guidedLogin.submit(value)}
									onCancel={() => guidedLogin.cancel()}
									onRetry={id => guidedLogin.begin(id)}
									onDismiss={() => {
										const completed = guidedLogin.state?.phase === "complete";
										guidedLogin.dismiss();
										if (completed) reloadLocalEngines(true);
									}}
								/>
							) : null}
						</>
					) : null
				}
				trailing={
					modelState.level ? (
						<span className="gui-bot-picker-level" data-bot-picker-level={modelState.level}>
							{thinkingLabel(modelState.level)}
						</span>
					) : null
				}
				thinking={{
					level: modelState.level,
					ladder: modelLadder,
					onCommit: level => void writeField({ model: joinBotModel(modelState.model, level) || undefined }),
				}}
			/>
			{/* The thinking ladder also sits INLINE under the picker: the
			    picker popup closes on commit, and the level was otherwise
			    invisible in the panel (only a `:level` suffix chip inside
			    the trigger). Same shared slider, same write surface. */}
			{modelLadder ? (
				<div className="bm-thinking-row" data-bot-manage-thinking="">
					<span className="bm-thinking-label">{t("general.agentInfoThinking")}</span>
					<span className="bm-thinking-value" data-bot-manage-thinking-value="">
						{thinkingLabel(modelState.level ?? null)}
					</span>
					<ThinkingSection
						value={modelState.level}
						efforts={modelLadder.efforts}
						ceiling={modelLadder.ceiling}
						hideHead
						onCommit={level => void writeField({ model: joinBotModel(modelState.model, level) || undefined })}
					/>
				</div>
			) : null}
		</div>
	);

	const presetField = (
		<div className="bm-field-block" data-bot-manage-preset="">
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
	);

	const workspaceField = (
		<button
			type="button"
			className="bm-row"
			data-bot-manage-workspace=""
			title={bot.workspace?.trim() || undefined}
			onClick={() => setPage({ id: "settings" })}
		>
			<span className="bm-row-value bm-select-value">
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
			{/* Hero pinned on top, tabs below it (DS-Bot / OpenMausBot IA): the
			 * face, name and title never leave while the body swaps. The tab
			 * strip never unmounts either — opening the look picker swaps only
			 * the body, so changing the face does not transport the person out
			 * of the section they were in. */}
			{hero}
			{/* The look editor as a floating layer off the hero (dsbot parity):
			    the Bot tab carries the picker, Upload the photo path, Library
			    the per-bot saved faces + generation (#W245), and the foot
			    resets to the derived default. */}
			<MenuPopup
				open={appearOpen}
				onOpenChange={setAppearOpen}
				anchor={heroRef.current}
				align="left"
				flipMode="overflow"
				material={false}
				className="gui-bot-look-pop"
			>
				{/* Tab row: the Segmented tabs lead, the reset trails as a weak
				    text action on the same line (dsbot hierarchy) — it used to
				    sit in a footer band at full button weight, competing with
				    the tabs. */}
				<BotLookTabs
					botTab={
						<BotAppearancePicker
							preset={face.preset}
							style={face.style}
							seed={face.seed}
							color={tintColor}
							mood={bot.defaultMood}
							onPickMood={mood => void writeField({ defaultMood: mood })}
							onPickPreset={pickPreset}
							onPickLook={(presetId, styleId) =>
								void writeLook({
									avatar: encodeBotAvatar(presetId, face.seed, bot.id, styleId),
									color: tintColor,
								})
							}
							onPickStyle={id =>
								void writeLook({
									avatar: encodeBotAvatar(face.preset, face.seed, bot.id, id),
									color: tintColor,
								})
							}
							onPickColor={pickColor}
							faceColor={face.faceColor}
							material={face.material}
							batchCount={batchTargets.length}
							onPickFaceColor={value => void writeLook({ mascotFaceColor: value ?? null })}
							onPickMaterial={value => void writeLook({ material: value ?? null })}
							onApplyToOthers={() => void applyLookToOthers()}
							onRandom={shuffle}
						/>
					}
					libraryTab={
						<BotAvatarLibrary
							rpc={rpc}
							botId={bot.id}
							busy={busy}
							onApplyPhoto={dataUrl => void applyLibraryPhoto(dataUrl)}
							onError={message => pushActionToast({ kind: "error", message })}
						/>
					}
					photoSrc={photoSrc}
					photoActive={face.preset === "photo"}
					onPickCurrentPhoto={() => void writeLook({ avatar: "photo", color: tintColor })}
					onRemovePhoto={() => void removePhoto()}
					onUploadPhoto={dataUrl => void uploadPhoto(dataUrl)}
					reset={
						<button
							type="button"
							className="gui-btn gui-btn--small gui-bot-look-pop-reset"
							data-bot-look-reset-default=""
							onClick={() => void writeLook({ avatar: "", color: "" })}
						>
							{t("agents.botsLookReset")}
						</button>
					}
				/>
			</MenuPopup>
			<div className="gui-bot-manage-tabs">
				<Segmented<BotTab>
					value={tab}
					options={TABS.map(item => ({
						value: item.id,
						label: t(item.labelKey),
						title:
							item.id === "library" && memoryFileCount > 0
								? t("agents.botManageTabLibraryWithCount", { count: memoryFileCount })
								: t(item.labelKey),
					}))}
					onChange={next => {
						setTab(next);
						setAppearOpen(false);
						setComputerOpen(false);
					}}
					ariaLabel={t("agents.botManageTabs")}
					className="gui-seg--wide"
				/>
			</div>

			{tab === "details" ? (
				<div className="bm-tab-body" key={computerOpen && page.id === "home" ? "computer" : `details:${page.id}`}>
					{computerOpen && page.id === "home" ? (
						<>
							<button
								type="button"
								className="gui-btn bm-pane-back"
								data-bot-computer-back=""
								onClick={() => setComputerOpen(false)}
							>
								<ChevronLeft size={16} aria-hidden />
								{t("agents.botComputerTitle", { name: bot.name })}
							</button>
							<BotComputerPane
								rpc={rpc}
								botName={bot.name}
								sessionId={sessionId}
								enabled={computerOn}
								busy={busy}
								activeTools={activeTools}
								place={computerPlace}
								onPlaceChange={changeComputerPlace}
								onOpenWindow={tab => {
									setComputerWindowTab(tab ?? "home");
									setComputerWindowOpen(true);
								}}
								onToggle={next => void setComputer(next)}
							/>
						</>
					) : (
						<>
							{page.id !== "home" ? (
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
							<BotManagePages
								bot={bot}
								rpc={call}
								page={page}
								onNavigate={setPage}
								onSaved={next => onSaved?.(next as BotIdentity)}
								onOpenKnowledge={onOpenKnowledge}
								hideHero
								onOpenMemorySummary={origin => {
									memoryOriginRef.current = origin ?? null;
									openMemorySummaryDialog(origin, () => setMemoryDialogOpen(true));
								}}
								permissionSection={permissionSection}
								computerSection={computerSection}
								mcpSection={mcpSection}
								webhookSection={webhookSection}
								settingsIdentity={settingsIdentity}
								modelField={modelField}
								presetField={presetField}
								workspaceField={workspaceField}
							/>
						</>
					)}
					{page.id === "home" && !computerOpen && connectors && connectors.length > 0 && (
						<div className="mt-3 flex flex-col gap-1.5">
							<div className="gui-group-label px-2">{t("agents.botConnectorsTitle")}</div>
							{connectors.map(server => {
								const off = (server.offForBots ?? []).includes(bot.id);
								return (
									<div
										key={server.connectorId}
										className="gui-knowledge-card flex items-center gap-2 px-2.5 py-1.5"
									>
										<span className="min-w-0 flex-1 truncate text-[12.5px]">
											{server.name.replace(/^connector:/, "")}
										</span>
										<button
											type="button"
											className="gui-btn gui-btn--sm flex-shrink-0"
											aria-pressed={!off}
											disabled={connectorBusyId === server.connectorId}
											onClick={() => toggleConnector(server.connectorId!, !off)}
										>
											{off ? t("agents.botConnectorDisabled") : t("agents.botConnectorEnabled")}
										</button>
									</div>
								);
							})}
						</div>
					)}
				</div>
			) : tab === "library" ? (
				<div className="bm-tab-body" key="library">
					<BotLibraryPane
						rpc={rpc}
						botId={bot.id}
						onOpenFile={name => {
							setTab("details");
							setComputerOpen(false);
							setPage({ id: "memory-file", name });
						}}
					/>
				</div>
			) : null}

			{/* The full window rides OVER the panel rather than inside its tab
			 * body: it is a surface of its own, and mounting it in the scroller
			 * would give it the panel's width and the panel's scroll. It only
			 * exists while open, so a bot nobody inspects pays nothing. */}
			{computerWindowOpen ? (
				<div
					className="bm-computer-overlay"
					role="dialog"
					aria-modal="true"
					aria-label={t("tools.computerWindowTitle")}
				>
					<ComputerWindow
						initialTab={computerWindowTab}
						botName={bot.name}
						control={controlOf(activeTools, approvalWaiting)}
						frame={preview.frame}
						live={preview.live}
						cwd={bot.workspace ?? null}
						place={computerPlace}
						busy={busy}
						onPlaceChange={changeComputerPlace}
						onStop={() => void setComputer(false)}
						onClose={() => setComputerWindowOpen(false)}
					/>
				</div>
			) : null}

			{/* Memory summary dialog (DS parity): the details memory row opens
			 * it; the summary is derived text over the same entries. */}
			<MemoryDialog
				open={memoryDialogOpen}
				onClose={() => closeMemorySummaryDialog(memoryOriginRef.current, () => setMemoryDialogOpen(false))}
				rpc={rpc}
				botId={bot.id}
				sessionId={sessionId}
				name={bot.name}
			/>
		</div>
	);
}
