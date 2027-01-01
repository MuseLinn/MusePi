import type { RpcClient } from "@musepi/client-core";
import {
	BlurText,
	type ComposerEditorHandle,
	composerPlaceholder,
	motionDisabled,
	springEasing,
	t,
	ThemeWallpaperLayer,
	useLocale,
} from "@musepi/client-core";
import { ANNOTATION_ATTACH_EVENT, type AnnotationAttachDetail } from "@musepi/client-core/src/annotation/index";
import { companionPlacementShowsComposer } from "@musepi/client-core/src/lib/companion";
import type { ComposerAttachRef } from "@musepi/client-core/src/lib/composer-attach";
import { ComposerFrame } from "@musepi/client-core/src/lib/composer-frame";
import { resolveSwitchActiveHost } from "@musepi/client-core/src/lib/connection/environment-switch";
import { stripToken } from "@musepi/client-core/src/lib/connection/targets";
import { isContextCommand } from "@musepi/client-core/src/lib/context-command";
import { templateTabForChip } from "@musepi/client-core/src/lib/creation";
import { syncImageAnnotations } from "@musepi/client-core/src/lib/image-annotations";
import {
	applyInterfaceLayoutToDocument,
	INTERFACE_LAYOUT_CHANGED_EVENT,
	INTERFACE_LAYOUT_KEY,
	type InterfaceLayout,
	readInterfaceLayout,
} from "@musepi/client-core/src/lib/interface-layout";
import { type ModeLabelEntry, resolveModeDescription, resolveModeLabel } from "@musepi/client-core/src/lib/mode-label";
import { projectLabels } from "@musepi/client-core/src/lib/project-label";
import type { RemoteHost } from "@musepi/client-core/src/lib/remote-hosts";
import { captureSendFlight } from "@musepi/client-core/src/lib/send-flight";
import { sfxFor } from "@musepi/client-core/src/lib/sfx";
import type { SketchScene } from "@musepi/client-core/src/lib/sketch-scene";
import {
	loadSuggestions,
	resolveSuggestion,
	type StoredSuggestion,
	SUGGESTIONS_CHANGED_EVENT,
	SUGGESTIONS_COLLAPSED_COUNT,
} from "@musepi/client-core/src/lib/suggestions";
import { clampThinkingChipLevel } from "@musepi/client-core/src/lib/thinking-chip";
import { isUsageCommand } from "@musepi/client-core/src/lib/usage-command";
import { STT_SUBMIT_TRIGGERS, type SttSubmitTrigger } from "@musepi/client-core/src/lib/voice";
import {
	readWelcomeGreeting,
	resolveWelcomeGreeting,
	WELCOME_GREETING_CHANGED_EVENT,
	WELCOME_GREETING_STORAGE_KEY,
} from "@musepi/client-core/src/lib/welcome-greeting";
import {
	composeDisplayContextPrompt,
	createChatQuoteContext,
	type DisplayContext,
	type MessageDisplayContext,
	messageDisplayContext,
} from "@musepi/client-core/src/messages/display-context";
import { BrandMark } from "@musepi/client-ui-brand/BrandMark";
import { WelcomeBackdrop } from "@musepi/client-ui-brand/welcome-backdrop";
import { COMPOSER_INPUT_DOCK_SLOT } from "@musepi/client-ui-composer/client";
import { FocusButton, VoiceButton } from "@musepi/client-ui-composer/src/composer/action-buttons";
import { ApprovalModeButton } from "@musepi/client-ui-composer/src/composer/approval-mode-button";
import { AttachMenu } from "@musepi/client-ui-composer/src/composer/AttachMenu";
import { attachmentChipActions } from "@musepi/client-ui-composer/src/composer/chip-actions";
import { CompanionArt, useCompanionArt } from "@musepi/client-ui-composer/src/composer/CompanionArt";
import { CompletionMenus } from "@musepi/client-ui-composer/src/composer/completion-menus";
import { autosize } from "@musepi/client-ui-composer/src/composer/composer-autosize";
import {
	ConnectorChip,
	ConnectorPanel,
	nextSelection,
	useConnectors,
} from "@musepi/client-ui-composer/src/composer/connector-panel";
import {
	type CreationMessage,
	CreationModeRow,
	type CreationRailHandle,
	type CreationRailState,
} from "@musepi/client-ui-composer/src/composer/CreationModeRow";
import { DesignStyleSelect } from "@musepi/client-ui-composer/src/composer/design-styles";
import { DesignSystemRail } from "@musepi/client-ui-composer/src/composer/design-system-rail";
import {
	registerDictationSurface,
	reportDictationSnapshot,
} from "@musepi/client-ui-composer/src/composer/dictation-surface";
import { insertComposerToken } from "@musepi/client-ui-composer/src/composer/insert-token";
import { LongPasteDialog } from "@musepi/client-ui-composer/src/composer/long-paste-dialog";
import { MemoryModeChip, type SessionMemoryMode } from "@musepi/client-ui-composer/src/composer/MemoryModePicker";
import {
	deleteMentionTokenAfter,
	deleteMentionTokenBefore,
	expandMentionTokens,
	resolveMentionChip,
} from "@musepi/client-ui-composer/src/composer/mention-token";
import { isDefaultAgentPreset, useAgentPresets } from "@musepi/client-ui-composer/src/composer/ModelSelector";
import { AgentPresetChip, ModelThinkingCapsule } from "@musepi/client-ui-composer/src/composer/ModelThinkingCapsule";
import { MultiPetStage, usePetStageConfig } from "@musepi/client-ui-composer/src/composer/MultiPetStage";
import { QuotaPillButton } from "@musepi/client-ui-composer/src/composer/QuotaDisplay";
import { QuoteCards } from "@musepi/client-ui-composer/src/composer/quote-cards";
import { type ReminderRow, RemindersPanel } from "@musepi/client-ui-composer/src/composer/RemindersPanel";
import { ScreenshotEditorDialog } from "@musepi/client-ui-composer/src/composer/ScreenshotEditorDialog";
import { withComposerReferences } from "@musepi/client-ui-composer/src/composer/session-references";
import {
	fmtQuotaDuration,
	type SlotHostProps,
	type UsageActiveAccountView,
	type UsageDisabledCredentialView,
	UsageGapLines,
	UsageProviderSection,
	type UsageReloginDeadlineView,
	type UsageReportsData,
	type UsageReportView,
	type UsageUnreportedAccountView,
} from "@musepi/client-ui-composer/src/composer/SessionComposer";
import { SharedComposerEditorSlot } from "@musepi/client-ui-composer/src/composer/shared-editor-host";
import { SketchPad } from "@musepi/client-ui-composer/src/composer/SketchPad";
import { StartFromPicker } from "@musepi/client-ui-composer/src/composer/start-from-picker";
import { type ComposerSendPayload, useComposerSurface } from "@musepi/client-ui-composer/src/composer/surface";
import { TemplateRail } from "@musepi/client-ui-composer/src/composer/template-rail";
import type { ThinkingLevel } from "@musepi/client-ui-composer/src/composer/ThinkingSelector";
import {
	attachmentFiles,
	attachmentImageParts,
	attachmentVideoSelection,
	type ComposerAttachment,
	dataUrlToFile,
	markSketchChip,
	nextSketchFileName,
	useAttachments,
} from "@musepi/client-ui-composer/src/composer/use-attachments";
import { useCompletion } from "@musepi/client-ui-composer/src/composer/use-completion";
import { useComposerIntake } from "@musepi/client-ui-composer/src/composer/use-composer-intake";
import {
	lookupPluginRef,
	lookupRuleRef,
	lookupSessionTitle,
	useComposerMarks,
} from "@musepi/client-ui-composer/src/composer/use-composer-marks";
import { useDesignSystems } from "@musepi/client-ui-composer/src/composer/use-design-systems";
import { useDictation } from "@musepi/client-ui-composer/src/composer/use-dictation";
import {
	attachPaste,
	isLongPastedText,
	saveEditedPaste,
	useLongTextPaste,
} from "@musepi/client-ui-composer/src/composer/use-long-text-paste";
import { resolveOrchestratorRoleDisplay } from "@musepi/client-ui-composer/src/composer/use-mode-toggles";
import { VoiceOverlays } from "@musepi/client-ui-composer/src/composer/voice-overlays";
import { useVoiceSetupGate } from "@musepi/client-ui-composer/src/composer/voice-setup";
import {
	readWelcomeDraft,
	stageWelcomeLaunch,
	subscribeWelcomeDraftRestore,
	writeWelcomeMeta,
} from "@musepi/client-ui-composer/src/composer/welcome-draft-store";
import { WelcomeStatsCard } from "@musepi/client-ui-composer/src/composer/WelcomeStatsCard";
import {
	HERO_AGENT_PRESET_SLOT,
	HERO_BRAND_MARK_SLOT,
	HERO_FRAME_SLOT,
	HERO_OPTIONS_SLOT,
	HERO_WORKSPACE_SLOT,
} from "@musepi/client-ui-conversation/client";
import { HeightMorph, Icon, modLabel, Reveal, useFloatingMenu } from "@musepi/client-ui-primitives";
import { onSettingsChanged } from "@musepi/client-ui-settings-form";
import {
	Braces as BracesIconData,
	Feather as FeatherIconData,
	Hammer as HammerIconData,
	Layers as LayersIconData,
	MessageSquare as MessageSquareIconData,
	Palette as PaletteIconData,
	Plus as PlusIcon,
	WandSparkles as WandSparklesIconData,
	X as XIcon,
} from "lucide";
import {
	Bug,
	CalendarClock,
	Compass,
	FileText,
	FlaskConical,
	Gauge,
	GitPullRequest,
	Globe,
	History,
	ImagePlus,
	Layers,
	LayoutGrid,
	ListChecks,
	type LucideIcon,
	PenLine,
	Scale,
	SlidersHorizontal,
	Sparkles,
	Target,
	Wand2,
	Workflow,
	Wrench,
} from "lucide-react";
import { MorphIcon } from "morphicons/react";
import type { ComponentType, CSSProperties, FormEvent, ReactNode } from "react";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ONBOARDING_PROVIDER_STEP } from "./OnboardingOverlay";

const SUGGESTION_ICON_MAP: Record<string, LucideIcon> = {
	"general.chipExploreCodebase": Compass,
	"general.chipCatchMeUp": History,
	"general.chipWeighOptions": Scale,
	"general.chipStartFeaturePlanning": Layers,
	"general.chipCreateGoal": Target,
	"general.chipScheduleTask": CalendarClock,
	"general.chipDebugIssue": Bug,
	"general.chipReviewChanges": GitPullRequest,
	"general.chipWriteTests": FlaskConical,
	"general.chipRefactor": Wrench,
	"general.chipPerformance": Gauge,
	"general.chipWebSearch": Globe,
	"general.chipGenerateImage": ImagePlus,
	"general.chipCreateBoard": LayoutGrid,
	"general.chipDrawDiagram": Workflow,
};

interface KnowledgeSuggestionSpec {
	id: string;
	icon: LucideIcon;
	labelZh: string;
	labelEn: string;
	promptZh: string;
	promptEn: string;
}

const KNOWLEDGE_COLLAPSED_COUNT = 6;

const KNOWLEDGE_SUGGESTIONS: readonly KnowledgeSuggestionSpec[] = [
	{
		id: "distill-notes",
		icon: FileText,
		labelZh: "整理资料要点",
		labelEn: "Distill key takeaways",
		promptZh: "请帮我整理「主题或资料」的核心要点，按结论、论据与待确认问题分组。",
		promptEn:
			"Summarize the key takeaways from [topic or source], grouped by conclusions, evidence, and open questions.",
	},
	{
		id: "structured-doc",
		icon: PenLine,
		labelZh: "撰写结构化文档",
		labelEn: "Draft structured doc",
		promptZh: "请围绕「主题」起草一份结构化文档，包含背景、核心方案、执行步骤与风险清单。",
		promptEn:
			"Draft a structured document on [topic] covering background, core proposal, execution steps, and risks.",
	},
	{
		id: "weigh-options",
		icon: Scale,
		labelZh: "权衡与对比方案",
		labelEn: "Compare & weigh options",
		promptZh: "请从收益、成本、风险和适用场景四个维度对比「方案 A」与「方案 B」，并给出建议。",
		promptEn:
			"Compare [Option A] and [Option B] across benefits, cost, risks, and best-fit scenarios, then recommend one.",
	},
	{
		id: "polish-rewrite",
		icon: Wand2,
		labelZh: "润色与改写",
		labelEn: "Polish & rewrite",
		promptZh: "请帮我润色下面这段文字，保持原意并让表达更清晰自然：「粘贴文字」",
		promptEn:
			"Polish and tighten the following draft for clarity and flow while preserving its meaning: [paste text]",
	},
	{
		id: "research-brief",
		icon: Globe,
		labelZh: "调研与检索脉络",
		labelEn: "Research & synthesize",
		promptZh: "请调研「主题」的最新进展，梳理关键事实、代表观点与信息来源。",
		promptEn: "Research the latest developments on [topic] and synthesize key facts, perspectives, and sources.",
	},
	{
		id: "meeting-minutes",
		icon: ListChecks,
		labelZh: "提炼会议纪要",
		labelEn: "Summarize meeting notes",
		promptZh: "请从这份记录中提炼决策事项、行动项、负责人与截止时间：「粘贴纪要」",
		promptEn: "Extract decisions, action items, owners, and deadlines from these notes: [paste notes]",
	},
	{
		id: "milestone-goal",
		icon: Target,
		labelZh: "制定推进目标",
		labelEn: "Plan a milestone goal",
		promptZh: "请帮我把「目标」拆解为阶段性里程碑、验收标准和推进节奏。",
		promptEn: "Break down [goal] into phased milestones, clear acceptance criteria, and a practical cadence.",
	},
	{
		id: "schedule-briefing",
		icon: CalendarClock,
		labelZh: "定时整理简报",
		labelEn: "Schedule a briefing",
		promptZh: "请帮我设计一个定期执行的「主题」简报任务，明确收集范围和输出格式。",
		promptEn: "Design a recurring briefing task for [topic] with clear scope and a concise output format.",
	},
	{
		id: "concept-diagram",
		icon: Workflow,
		labelZh: "绘制概念示意图",
		labelEn: "Sketch concept diagram",
		promptZh: "请用清晰的结构图或流程图展示「概念或流程」的上下游关系。",
		promptEn: "Create a clear structure or flow diagram showing the relationships across [concept or process].",
	},
	{
		id: "visual-concept",
		icon: ImagePlus,
		labelZh: "生成配图灵感",
		labelEn: "Generate visual concept",
		promptZh: "请为「主题」构思 3 个不同风格的配图视觉方向与画面说明。",
		promptEn: "Propose 3 distinct visual directions and art descriptions for [topic].",
	},
];

function findPlaceholderRange(prompt: string): [number, number] | null {
	const zhMatch = /「[^」]+」/.exec(prompt);
	if (zhMatch && zhMatch.index !== undefined) {
		return [zhMatch.index, zhMatch.index + zhMatch[0].length];
	}
	const enMatch = /\[[^\]]+\]/.exec(prompt);
	if (enMatch && enMatch.index !== undefined) {
		return [enMatch.index, enMatch.index + enMatch[0].length];
	}
	return null;
}

/** Time-aware greeting: seven brackets — 清晨 / 早上 / 中午 /
 * 下午 / 晚上 / 深夜. Each bracket carries its own tone so the welcome
 * reads less canned. */
function greeting(hour: number): string {
	if (hour < 5) return t("settings.lateTakeCare");
	if (hour < 8) return t("settings.earlyMorning");
	if (hour < 12) return t("settings.goodMorning");
	if (hour < 14) return t("settings.goodNoon");
	if (hour < 18) return t("settings.goodAfternoon");
	if (hour < 22) return t("settings.goodEvening");
	return t("settings.lateTakeCare");
}

/** Project name derived from a folder path (basename). */
function projectName(path: string): string {
	const parts = path.split(/[/\\]/).filter(Boolean);
	return parts.at(-1) ?? path;
}

const NO_SLOT_HOST: ComponentType<SlotHostProps> = ({ children, fallback }) => <>{fallback ?? children}</>;

/** Static tip shown under the composer. Keys are translated at render time
 * (t is locale-aware), so a locale switch updates the tip line without a reload. */
// English keys double as the en-US fallback (the i18n map only carries
// zh-CN); zh translations live in peer-client/src/i18n/zh-CN.ts.
const TIP_KEYS = [
	"settings.tryCommandsContext",
	"settings.pressNStartNewWithMod",
	"settings.askAgentExplainFile",
	"settings.approvalCardsAppearTool",
	"settings.dictateMicButtonComposer",
	"settings.annotateImagesBeforeSending",
	"settings.scheduleIdleWindowTasks",
	"settings.typeAutoresearchRunExperiments",
	"settings.favoriteModelsPinTop",
	"settings.planModeMakesAgent",
	"settings.goalModeTurnsYour",
	"settings.pausedSessionsSurviveDaemon",
	"settings.pickPresetModeNew",
	"settings.customizeScrollbarSkinAppearance",
] as const;

/** Empty-state chips ARE the session composer's chips: resizing, dedupe and
 *  paste/drop intake live in `useAttachments`. The draft path only differs in
 *  when file bytes leave the renderer — no session exists yet, so the raw
 *  handles ride in memory until the host writes them into the session this
 *  first prompt creates (`stageFiles: false`). */
type WelcomeAttachment = ComposerAttachment;

/**
 * Empty-state composer: large centered input with a
 * border-beam accent, a faint brand watermark, a time-aware greeting, and a
 * static tip line.
 *
 * ONE composer, two states: the attachment surface here is the session
 * composer's, verbatim — same chips, same attach menu (images / sketch /
 * files), same click-to-extend board. The empty state used to ship a
 * reduced copy (images only, no file entry, chips that could not be
 * reopened), which read as an unfinished feature rather than a state.
 */
/** Builtin preset glyphs: the picker rows carry them, and the chip
 *  morphs between them on switch (memory-mode chip parity). Unknown or
 *  user-created presets fall back to the stack glyph the chip always wore. */
const PRESET_MODE_ICONS: Record<string, typeof HammerIconData> = {
	work: HammerIconData,
	chat: MessageSquareIconData,
	creator: WandSparklesIconData,
	design: PaletteIconData,
	minimal: FeatherIconData,
	ptc: BracesIconData,
};

function presetModeIcon(modeId: string | null | undefined): typeof HammerIconData {
	return PRESET_MODE_ICONS[(modeId ?? "").trim()] ?? LayersIconData;
}
export function HeroComposer({
	onSubmit,
	busy,
	rpc,
	onAddProvider,
	project,
	onProject,
	focused,
	onToggleFocus,
	presetModelId,
	presetThinkingLevel,
	reminders,
	onSelectReminder,
	onMarkAllRead,
	/** 预设(mode)chip(项目行旁):欢迎页选择,新会话创建时应用。 */
	modes,
	agentPreset,
	onModeChange,
	memoryMode = "persistent",
	onMemoryModeChange,
	designSubmit,
	placeholder,
	attachApiRef,
	initialDraft,
	onDraftChange,
	attachmentsApi,
	slotHost,
	daemonUrl,
	remoteHosts,
	activeTargetId,
	switchingDeviceId,
	onSwitchDevice,
	onAddDevice,
	/** Whether pixel companion pets render above the composer (false in unfocused split panes). */
	showPets = true,
	externalEngine,
	externalModelSlot,
	registryRpc,
}: {
	/** First prompt; the model/thinking choices made in the composer are
	 *  carried along so the new session starts with them. planMode/goalMode
	 *  ride along when the corresponding mode chip is armed — the mode is
	 *  applied to the session this first prompt creates (goal: the prompt
	 *  text becomes the objective). */
	onSubmit(
		text: string,
		opts?: {
			thinkingLevel?: ThinkingLevel | null;
			modelId?: string | null;
			images?: { type: "image"; data: string; mimeType: string }[];
			displayContext?: MessageDisplayContext;
			/** Non-image chips picked in the empty state. The welcome surface
			 *  has no session (and therefore no workspace) yet, so the host
			 *  resolves the project — or reports that one is needed — when the
			 *  session it creates is ready. Without this the file entry would
			 *  have to be hidden, which is exactly the empty/session asymmetry
			 *  we are removing. */
			files?: File[];
			/** Path-backed video chips: native `video` parts for the first send. */
			videos?: { type: "video"; mimeType: string; url?: string; data?: string }[];
			planMode?: boolean;
			goalMode?: boolean;
			/** Selected custom agent preset id (null/omitted = default Main agent). */
			agentPreset?: string | null;
			/** Guided goal (TUI /guided-goal parity): the host creates the
			 *  session and fires `session.goal op:"guided"` instead of sending
			 *  the text as a first message; `text` is the rough objective. */
			guidedGoal?: boolean;
			/** Explicit orchestrator / prewalk handoff toggle chosen before the first send. */
			prewalk?: boolean;
		},
	): Promise<void> | void;
	busy?: boolean;
	/** Daemon client for the session-less model catalog (preselect). */
	rpc: RpcClient;
	/** 添加新提供商 menu action — opens the settings providers page. */
	onAddProvider?(): void;
	/** Current project (workspace folder), if any. */
	project?: string | null;
	/** 添加项目 / 远程连接 / 不在项目中 project actions. */
	/** 添加项目 / 远程连接 / 不在项目中 project actions, or an already
	 *  saved workspace path (picked from the saved-workspaces list). */
	onProject?(action: "add" | "remote" | "none" | string): void;
	/** Focus mode (⌘⇧E): the composer fills the surface. */
	focused?: boolean;
	onToggleFocus?(): void;
	/** Daemon-settings default model (modelRoles.default; refreshed live via
	 *  the musepi-gui-default-model-changed event) — preselects the model
	 *  button over the localStorage fallback. Resting state only: an
	 *  explicit pick (modelTouched) overrides it for the next new session. */
	presetModelId?: string | null;
	/** Daemon-settings thinking default (modelRoles.default suffix, else
	 *  settings.defaultThinkingLevel incl. auto) — boot snapshot replacing
	 *  the old localStorage mirror (musepi-gui-default-thinking removed). */
	presetThinkingLevel?: ThinkingLevel | null | undefined;
	/** Welcome-scene reminders (kimi 实时提醒 parity): background-working +
	 *  completed-unread sessions rendered below the composer. */
	reminders?: readonly ReminderRow[];
	onSelectReminder?(sessionId: string): void;
	onMarkAllRead?(): void;
	/** 预设(mode)chip 选项(项目行旁)。 */
	modes?: ModeLabelEntry[] | null;
	agentPreset?: string | null;
	onModeChange?(id: string | null): void;
	memoryMode?: SessionMemoryMode;
	onMemoryModeChange?(mode: SessionMemoryMode): void;
	/** M3.7a design 模式内联形态(v2 修订,§2.4):mode chip 选中「设计」时
	 *  类型 chip 排直接渲染在本 composer 上方一行,发送走
	 *  session.create + projectMetadata 管线;未传则不渲染模式页。 */
	designSubmit?(metadata: Record<string, unknown>, message?: CreationMessage): Promise<boolean>;
	/** placeholder 覆盖(模式页按选中的类型 chip 变化)。 */
	placeholder?: string;
	/** Chat drop-anchor handoff: the anchor stages OS files here. */
	attachApiRef?: ComposerAttachRef;
	/** Draft handed over by the entry (see `Composer`). */
	initialDraft?: string;
	onDraftChange?(text: string): void;
	/** Attachment intake owned by the entry (see `Composer`). A direct mount
	 *  without it keeps its own state, so the skin stays self-contained. */
	attachmentsApi?: ReturnType<typeof useAttachments>;
	/** Input-slot renderer injected by the host shell (see SlotHostProps). */
	slotHost?: ComponentType<SlotHostProps>;
	/** Active daemon endpoint & saved remote hosts for the Workbench device picker. */
	daemonUrl?: string;
	remoteHosts?: readonly RemoteHost[];
	activeTargetId?: string | null;
	switchingDeviceId?: string | null;
	onSwitchDevice?(host: RemoteHost | null): void;
	onAddDevice?(): void;
	/** Whether pixel companion pets render above the composer (default true). */
	showPets?: boolean;
	/** Non-native runtime route (`local:<id>[/<model>]`) selected in the empty
	 *  Workbench state. Hides MusePi's native model/thinking capsule so the UI
	 *  never misrepresents an ACP runtime as running the native default model. */
	externalEngine?: string | null;
	/** Optional host-provided model picker slot rendered when `externalEngine`
	 *  is non-native (e.g. `WorkbenchLocalModelCapsule`). */
	externalModelSlot?: ReactNode;
	/** Resident shell daemon RPC owning local UI/STT/display preferences. */
	registryRpc?: RpcClient | null;
}): ReactNode {
	const uiSettingsRpc = registryRpc ?? rpc;
	const SlotHost = slotHost ?? NO_SLOT_HOST;
	const pet = useCompanionArt();
	const petStageConfig = usePetStageConfig();
	// Declared at the top so dictation (which paints the live transcript into
	// the editor) and the completion hook share one handle.
	const taRef = useRef<ComposerEditorHandle | null>(null);
	const [text, setText] = useState(initialDraft ?? "");
	// Report every change up to the entry so a mode flip keeps the draft.
	useEffect(() => {
		onDraftChange?.(text);
	}, [text, onDraftChange]);
	// Hour-of-day clock: re-renders only when the greeting bracket flips
	// (早上好→下午好…), so the TextMorph greeting rolls over at the
	// boundary instead of freezing at mount time.
	const [hour, setHour] = useState(() => new Date().getHours());
	useEffect(() => {
		const id = window.setInterval(() => {
			const h = new Date().getHours();
			setHour(prev => (prev === h ? prev : h));
		}, 60_000);
		return () => window.clearInterval(id);
	}, []);
	// GUI-native /usage (empty state): no session yet, but /usage is NOT
	// model-bound (TUI parity) — the data is every account across every
	// provider, so the panel fetches the same global view the session
	// composer shows (usage.reports is session-optional on the daemon).
	// /context IS session-bound, so it stays a "start a conversation" note.
	const [usagePanel, setUsagePanel] = useState<{
		open: boolean;
		loading: boolean;
		data: UsageReportsData | null;
	}>({ open: false, loading: false, data: null });
	const [contextNote, setContextNote] = useState(false);
	// Floating card above the composer (query results near the input, not
	// a modal dialog — same direction as the session Composer).
	// No className on the floating shell — card styles live on the inner
	// .gui-quota-panel div (a className here double-draws the rounded card).
	const quotaOpen = usagePanel.open || contextNote;
	const { anchorRef: quotaAnchorRef, renderMenu: renderQuotaMenu } = useFloatingMenu(
		quotaOpen,
		open => {
			if (open) return;
			setUsagePanel(s => ({ ...s, open: false }));
			setContextNote(false);
		},
		{
			align: "right",
		},
	);

	// Connector picker (M4 P1): the welcome surface has NO session yet
	// (startNewTask 把 store 清空,会话在首条消息发送时才创建),所以走
	// daemon 的 cwd 回退拿服务器清单 + 健康态;勾选没有会话头可写,以
	// cwd 为键暂存 pending,会话创建后由 useConnectors 写回(与状态面板
	// 的连接器 section 同一条数据面,两种实现并存)。
	const [connectorsOpen, setConnectorsOpen] = useState(false);
	const { anchorRef: connectorsAnchorRef, renderMenu: renderConnectorsMenu } = useFloatingMenu(
		connectorsOpen,
		setConnectorsOpen,
		{ className: "gui-connector-popup" },
	);
	const {
		snapshot: connectorSnapshot,
		loadFailed: connectorsLoadFailed,
		setSelection: setConnectorSelection,
	} = useConnectors(rpc, null, project ?? null);
	const connectorServers = connectorSnapshot?.servers ?? [];
	const connectorChosen = connectorSnapshot
		? connectorServers.filter(s => connectorSnapshot.selected === null || connectorSnapshot.selected.includes(s.name))
				.length
		: 0;
	// Centered dialog + veil (same as the session Composer — a floating
	// layer over the composer card read as nested rounded cards).
	useEffect(() => {
		if (!quotaOpen) return;
		const onKey = (e: globalThis.KeyboardEvent): void => {
			if (e.key === "Escape") {
				setUsagePanel(s => ({ ...s, open: false }));
				setContextNote(false);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [quotaOpen]);
	// Global selection append (Cmd/Ctrl+L): any
	// non-composer selection lands here through the shared window event,
	// exactly like the session Composer's handler.
	useEffect(() => {
		const onInsert = (e: Event): void => {
			const detail = (e as CustomEvent<{ text?: string }>).detail;
			const insertion = detail?.text;
			if (!insertion) return;
			setText(prev => (prev.length === 0 ? insertion : `${prev}\n${insertion}`));
			requestAnimationFrame(() => autosize(taRef.current));
			requestAnimationFrame(() => taRef.current?.focus());
		};
		window.addEventListener("musepi-gui-insert-text", onInsert);
		return () => window.removeEventListener("musepi-gui-insert-text", onInsert);
	}, []);
	// Quoted selections and annotations share the session composer's context chips.
	const [quotes, setQuotes] = useState<DisplayContext[]>(() => readWelcomeDraft().quotes);
	useEffect(() => {
		syncImageAnnotations(quotes);
	}, [quotes]);
	useEffect(() => {
		const onQuoteAppend = (e: Event): void => {
			const detail = (e as CustomEvent<{ text?: string; messageId?: string; displayContext?: DisplayContext }>)
				.detail;
			if (detail?.displayContext) {
				setQuotes(current => [...current, detail.displayContext!]);
				requestAnimationFrame(() => autosize(taRef.current));
				requestAnimationFrame(() => taRef.current?.focus());
				return;
			}
			if (!detail?.text) return;
			const context = createChatQuoteContext({ messageId: detail.messageId, quote: detail.text });
			setQuotes(current =>
				current.some(item => item.kind === "chat-quote" && item.quote === detail.text)
					? current
					: [...current, context],
			);
			requestAnimationFrame(() => autosize(taRef.current));
			requestAnimationFrame(() => taRef.current?.focus());
		};
		const onQuoteUpdate = (e: Event): void => {
			const detail = (e as CustomEvent<{ imageAnnotationId?: string; comment?: string }>).detail;
			if (!detail?.imageAnnotationId) return;
			const nextComment = detail.comment?.trim() ?? "";
			setQuotes(current =>
				current.map(ctx =>
					ctx.kind === "file-quote" && ctx.image?.id === detail.imageAnnotationId
						? { ...ctx, comment: nextComment }
						: ctx,
				),
			);
		};
		const onQuoteRemove = (e: Event): void => {
			const detail = (e as CustomEvent<{ imageAnnotationId?: string }>).detail;
			if (!detail?.imageAnnotationId) return;
			setQuotes(current =>
				current.filter(ctx => !(ctx.kind === "file-quote" && ctx.image?.id === detail.imageAnnotationId)),
			);
		};
		window.addEventListener("musepi-gui-quote-append", onQuoteAppend);
		window.addEventListener("musepi-gui-quote-update", onQuoteUpdate);
		window.addEventListener("musepi-gui-quote-remove", onQuoteRemove);
		return () => {
			window.removeEventListener("musepi-gui-quote-append", onQuoteAppend);
			window.removeEventListener("musepi-gui-quote-update", onQuoteUpdate);
			window.removeEventListener("musepi-gui-quote-remove", onQuoteRemove);
		};
	}, []);
	const { requestPaste } = useLongTextPaste(text => {
		attachPaste({ text, addFiles, setAttachments });
	});
	const [editingPaste, setEditingPaste] = useState<{ id: number; text: string } | null>(null);
	const onEditPaste = (id: number): void => {
		const a = attachments.find(x => x.id === id);
		if (a?.editText !== undefined) setEditingPaste({ id, text: a.editText });
	};
	// The entry owns the intake in the app; a direct mount (tests, alternate
	// hosts) keeps its own so this component never requires the entry.
	const surface = useComposerSurface();
	// One send contract (ADR 0004): the entry dispatches to whichever variant's
	// handler is live; a direct mount keeps calling onSubmit itself.
	const send = (value: string, payload: ComposerSendPayload = {}) =>
		surface?.send ? surface.send(value, payload) : onSubmit(value, payload as never);
	const localIntake = useAttachments(rpc, { stageFiles: false });
	const { attachments, setAttachments, addFiles } = surface?.intake ?? attachmentsApi ?? localIntake;
	const { marks, resolveMention } = useComposerMarks(text, attachments, rpc);
	// Armed plan/goal: one tap arms the mode chip —
	// NO popup dialog and NO session creation, so the welcome input keeps
	// its shape. The first sent message applies the mode (goal: the
	// message text becomes the objective; plan: session opens in plan
	// mode). A second tap disarms.
	const [planArmed, setPlanArmed] = useState<boolean>(() => readWelcomeDraft().armed.planArmed);
	const [goalArmed, setGoalArmed] = useState<boolean>(
		() => memoryMode === "persistent" && readWelcomeDraft().armed.goalArmed,
	);
	const [guidedArmed, setGuidedArmed] = useState<boolean>(
		() => memoryMode === "persistent" && readWelcomeDraft().armed.guidedArmed,
	);
	useEffect(() => {
		writeWelcomeMeta(quotes, { planArmed, goalArmed, guidedArmed });
	}, [quotes, planArmed, goalArmed, guidedArmed]);
	useEffect(() => {
		return subscribeWelcomeDraftRestore(restored => {
			setText(restored.text);
			setQuotes(restored.quotes);
			setPlanArmed(restored.armed.planArmed);
			setGoalArmed(memoryMode === "persistent" && restored.armed.goalArmed);
			setGuidedArmed(memoryMode === "persistent" && restored.armed.guidedArmed);
			requestAnimationFrame(() => autosize(taRef.current));
		});
	}, [memoryMode]);
	const [prewalkArmed, setPrewalkArmed] = useState<boolean | null>(null);
	const [prewalkTargetLabel, setPrewalkTargetLabel] = useState<string | null>(null);
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		const load = (): void => {
			void rpc
				.request<{
					"prewalk.enabled"?: boolean;
					modelRoles?: Record<string, string>;
					resolvedRoleModels?: {
						executor?: { id?: string; name?: string } | null;
						smol?: { id?: string; name?: string } | null;
					};
				}>("settings.get", { keys: ["prewalk.enabled", "modelRoles", "resolvedRoleModels"] })
				.then(res => {
					if (!alive) return;
					setPrewalkArmed(prev => (prev === null ? Boolean(res?.["prewalk.enabled"]) : prev));
					setPrewalkTargetLabel(
						resolveOrchestratorRoleDisplay(res?.modelRoles, res?.resolvedRoleModels).targetLabel,
					);
				})
				.catch(() => {});
		};
		load();
		window.addEventListener("musepi-gui-model-roles-changed", load);
		return () => {
			alive = false;
			window.removeEventListener("musepi-gui-model-roles-changed", load);
		};
	}, [rpc]);
	const [pluginHomeWallpaperLoaded, setPluginHomeWallpaperLoaded] = useState(false);
	useEffect(() => {
		if (memoryMode === "persistent") return;
		setGoalArmed(false);
		setGuidedArmed(false);
	}, [memoryMode]);
	/** Attach chip clicked → open the same attach menu the paperclip opens
	 *  (the frame owns no picker of its own; the menu does). */
	const openAttachMenu = useRef<(() => void) | null>(null);
	// Sketch board (Codex 绘画 parity): welcome-side sketching rides the same
	// image-attachment pipeline (no workspace needed). `initial` mounts an
	// image from the lightbox edit action as the base layer; `editId` targets
	// an existing chip so finishing replaces it in place (session-composer
	// parity — an extended board must not pile up a second chip).
	const [sketch, setSketch] = useState<{
		open: boolean;
		editId: number | null;
		initial: string | null;
		scene: SketchScene | null;
	}>({
		open: false,
		editId: null,
		initial: null,
		scene: null,
	});
	const [shotSrc, setShotSrc] = useState<string | null>(null);

	// kimicode 截屏 parity ("+" 菜单 / ⇧⌘S): capture the primary display via
	// the main process, then open the annotate board ON the shot — capture →
	// markup → chip, same flow as the session composer (the PNG rides the
	// normal image-attachment pipeline, no workspace needed).
	const openCapture = useCallback((): void => {
		const api = (
			window as unknown as { electronAPI?: { captureScreen?: () => Promise<{ dataUrl?: string; error?: string }> } }
		).electronAPI;
		if (!api?.captureScreen) return;
		void api.captureScreen().then(res => {
			if (res.dataUrl) setShotSrc(res.dataUrl);
		});
	}, []);
	useEffect(() => {
		const onCapture = (): void => openCapture();
		window.addEventListener("musepi-gui-capture-screen", onCapture);
		return () => window.removeEventListener("musepi-gui-capture-screen", onCapture);
	}, [openCapture]);

	// Voice dictation (session-composer parity): the welcome composer's tips
	// advertise the mic button, so the empty state must actually ship one.
	// Local STT via the daemon — the shared use-dictation phase state, so the
	// transcription wait keeps its feedback here exactly like in-session.
	// Dictation submit trigger (settings.stt.submitTrigger, TUI parity): whether
	// finishing a dictation auto-sends the transcript instead of filling the draft.
	// Same load carries stt.enabled (TUI parity): settings.get omits it while
	// unconfigured (schema default false is TUI opt-in semantics), so the mic
	// stays enabled unless the user explicitly turned speech input off.
	const [sttSubmitTrigger, setSttSubmitTrigger] = useState<SttSubmitTrigger>("never");
	const [sttEnabled, setSttEnabled] = useState(true);
	// Dictation output pipeline settings (deterministic stages only here:
	// there is no session yet, so Auto-enhance has no model to run under).
	const [wordReplacements, setWordReplacements] = useState("");
	const [cleanupFillers, setCleanupFillers] = useState(true);
	const [sttModelKey, setSttModelKey] = useState("");
	useEffect(() => {
		if (!uiSettingsRpc) return;
		const load = (): void => {
			void uiSettingsRpc
				.request<Record<string, unknown> | null>("settings.get", {
					keys: [
						"stt.submitTrigger",
						"stt.enabled",
						"stt.wordReplacements",
						"stt.cleanupFillers",
						"stt.modelName",
					],
				})
				.then(v => {
					setSttEnabled(v?.["stt.enabled"] !== false);
					const t = v?.["stt.submitTrigger"];
					setSttSubmitTrigger(
						typeof t === "string" && (STT_SUBMIT_TRIGGERS as readonly string[]).includes(t)
							? (t as SttSubmitTrigger)
							: "never",
					);
					setWordReplacements(typeof v?.["stt.wordReplacements"] === "string" ? v["stt.wordReplacements"] : "");
					setCleanupFillers(v?.["stt.cleanupFillers"] !== false);
					setSttModelKey(typeof v?.["stt.modelName"] === "string" ? v["stt.modelName"] : "");
				})
				.catch(() => {});
		};
		load();
		return onSettingsChanged(load);
	}, [uiSettingsRpc]);
	const dictation = useDictation({
		rpc,
		sttSubmitTrigger,
		enabled: sttEnabled,
		editor: taRef,
		postprocess: {
			replacements: wordReplacements,
			cleanup: cleanupFillers,
			autoEnhance: false,
			modelKey: sttModelKey,
		},
		onRunComplete: info => {
			void rpc?.request("stt.historyAdd", { entry: { ...info, source: "hero" } }).catch(() => {});
		},
		onSubmit: text => {
			// Welcome parity: the auto-send path trims before firing (a
			// transcript that is only a "submit" tail sends nothing).
			const trimmed = text.trim();
			if (trimmed) sendText(trimmed);
		},
	});
	// First-use voice guide (session-composer parity): the welcome mic opens the
	// download-then-dictate dialog instead of firing a bare transcribe RPC.
	const voiceSetup = useVoiceSetupGate({ rpc, onProceed: dictation.toggle, enabled: sttEnabled });
	// The desktop pet's quick bar asks for dictation through this same gate, so
	// the welcome state answers the capsule exactly like an open session does.
	// Registration (not a window broadcast) keeps a pet click single-target:
	// the surface registry dispatches to the one active surface and forwards
	// its live phase to the pet button (composer/dictation-surface).
	const voiceToggleRef = useRef(voiceSetup.onToggle);
	voiceToggleRef.current = voiceSetup.onToggle;
	useEffect(
		() =>
			registerDictationSurface("hero", () => {
				void voiceToggleRef.current();
			}),
		[],
	);
	const voiceDialogOpen = voiceSetup.dialog !== null;
	useEffect(() => {
		reportDictationSnapshot("hero", {
			phase: dictation.phase,
			error: dictation.error,
			starting: voiceDialogOpen,
		});
	}, [dictation.phase, dictation.error, voiceDialogOpen]);
	// 上手就绪态（setup.status，欢迎页状态感知空态）：null = 未加载；
	// true = 模型未配置 → 渲染恢复引导卡。刷新源 = 挂载 + onboarding 内
	// 供应商动作广播（musepi-gui-providers-changed）+ onboarding 完成 +
	// settings 变更 + 窗口重新聚焦（OAuth 浏览器跳转回来）。RPC 不可达时
	// fail-open（不显示卡片，不拦输入）——就绪态是引导，不是门禁。
	const [modelMissing, setModelMissing] = useState<boolean | null>(null);
	const isNonLocalTarget = Boolean(activeTargetId && activeTargetId !== "local");
	useEffect(() => {
		// Local onboarding card applies only to the local daemon; remote/WSL hosts
		// surface their own key-sync banner without shifting the welcome composer.
		if (!rpc || isNonLocalTarget) {
			setModelMissing(false);
			return;
		}
		let cancelled = false;
		setModelMissing(null);
		const load = (): void => {
			void rpc
				.request<{ model?: "ready" | "none" } | null>("setup.status", {})
				.then(status => {
					if (!cancelled) setModelMissing(status?.model === "none");
				})
				.catch(() => {
					if (!cancelled) setModelMissing(false);
				});
		};
		load();
		const reload = (): void => load();
		window.addEventListener("musepi-gui-providers-changed", reload);
		window.addEventListener("musepi-onboarding-finished", reload);
		const offSettings = onSettingsChanged(reload);
		window.addEventListener("focus", reload);
		return () => {
			cancelled = true;
			window.removeEventListener("musepi-gui-providers-changed", reload);
			window.removeEventListener("musepi-onboarding-finished", reload);
			offSettings();
			window.removeEventListener("focus", reload);
		};
	}, [rpc, isNonLocalTarget]);
	// Thinking preselect: persist the user's welcome choice in localStorage so
	// returning to an empty workbench tab remembers their chosen effort instead
	// of snapping back to the model's default rung. Clamping to the active
	// model's supported ladder still runs below.
	const persistedThinking = (() => {
		try {
			const raw = localStorage.getItem("musepi-gui-welcome-thinking");
			return raw ? (raw as ThinkingLevel) : null;
		} catch {
			return null;
		}
	})();
	const thinkingTouched = useRef(persistedThinking !== null);
	// 占位起点:模型的真实 ladder 到达后由 reconcile effect 落到支持的档位,
	// 而不是把这个值直接当作「中」显示。
	const [thinking, setThinking] = useState<ThinkingLevel | null>(persistedThinking ?? "medium");
	useEffect(() => {
		if (presetThinkingLevel !== undefined && !thinkingTouched.current) setThinking(presetThinkingLevel);
	}, [presetThinkingLevel]);
	// Preselect the settings-configured default model when present; the user
	// can still switch freely before the first prompt.
	const [modelId, setModelId] = useState<string | null>(() => {
		try {
			return localStorage.getItem("musepi-gui-default-model");
		} catch {
			return null;
		}
	});
	// A real pick (onSelect) wins at create time: presetModelId (the app's
	// DEFAULT/memory snapshot) is non-null whenever a DEFAULT is configured
	// or any session was opened, so `presetModelId ?? modelId` would silently
	// drop an explicit welcome selection and the new session would run the
	// DEFAULT while the selector highlighted the picked model.
	const modelTouched = useRef(false);
	const lastTargetIdRef = useRef(activeTargetId ?? null);
	useEffect(() => {
		const nextId = activeTargetId ?? null;
		if (lastTargetIdRef.current !== nextId) {
			lastTargetIdRef.current = nextId;
			modelTouched.current = false;
			thinkingTouched.current = false;
			setModelId(null);
		}
	}, [activeTargetId]);
	// Current model's exact thinking ladder (models.detail → getSupported
	// efforts): the selector shows off/auto + the model's real rungs, and
	// re-queries when the selection changes.
	const [thinkingEfforts, setThinkingEfforts] = useState<string[] | null>(null);
	/** 选中模型自己的默认档位(catalog `thinking.defaultLevel`):模型声明了就用它,
	 *  没声明才回落到全局默认。切换模型必须重新取,否则胶囊挂着上一个模型的值。 */
	const [thinkingModelDefault, setThinkingModelDefault] = useState<ThinkingLevel | null>(null);
	const effectiveModelId = presetModelId ?? modelId;
	// The ladder must follow the model the session will actually run: a real
	// pick (modelTouched) beats the DEFAULT/session snapshot — the same
	// precedence as session.create's modelId below. The ref is set before
	// setModelId re-renders, so reading it here tracks the pick.
	const ladderModelId = modelTouched.current ? modelId : effectiveModelId;
	const prevLadderModelIdRef = useRef<string | null>(null);
	useEffect(() => {
		// 换模型 = 换 ladder + 换默认:仅当真正切换到不同模型时重置显式选择,
		// 首次挂载加载初始模型时保留用户在空态持久化的思考等级。
		setThinkingEfforts(null);
		setThinkingModelDefault(null);
		if (prevLadderModelIdRef.current !== null && prevLadderModelIdRef.current !== ladderModelId) {
			thinkingTouched.current = false;
		}
		if (ladderModelId) prevLadderModelIdRef.current = ladderModelId;
		if (!rpc || !ladderModelId) return;
		let cancelled = false;
		void rpc
			.request<{ efforts?: string[]; defaultLevel?: string | null } | null>("models.detail", { id: ladderModelId })
			.then(detail => {
				if (cancelled) return;
				// null = id not resolved (e.g. provider-qualified selector the
				// daemon couldn't match) → full ladder; a resolved model with
				// empty efforts genuinely has no controllable surface → off+auto.
				setThinkingEfforts(detail === null ? null : detail.efforts?.length ? detail.efforts : []);
				setThinkingModelDefault((detail?.defaultLevel ?? null) as ThinkingLevel | null);
			})
			.catch(() => {
				if (!cancelled) setThinkingEfforts(null);
			});
		return () => {
			cancelled = true;
		};
	}, [rpc, ladderModelId]);
	// 胶囊绝不该显示当前模型没有的档位;优先保留用户显式选择，其次落到全局
	// 角色默认(DEFAULT 思考强度) → 模型自身默认档位 → 第一档。
	useEffect(() => {
		if (thinkingEfforts === null) return;
		setThinking(prev => {
			const preferred = thinkingTouched.current
				? prev
				: ((presetThinkingLevel ?? thinkingModelDefault ?? prev) as ThinkingLevel | null);
			const next = clampThinkingChipLevel(preferred, thinkingEfforts) as ThinkingLevel | null;
			return next === prev ? prev : next;
		});
	}, [thinkingEfforts, thinkingModelDefault, presetThinkingLevel]);
	const [tipKey] = useState<(typeof TIP_KEYS)[number]>(() => TIP_KEYS[Math.floor(Math.random() * TIP_KEYS.length)]!);
	// Git branch & worktree selector: current branch + local branches +
	// linked worktrees for the active project; hidden outside a repo.
	const [branchInfo, setBranchInfo] = useState<{ current: string | null; branches: string[] } | null>(null);
	const [worktrees, setWorktrees] = useState<
		Array<{ name: string; branch: string; path: string; head: string; prunable?: boolean }>
	>([]);
	const [branchOpen, setBranchOpen] = useState(false);
	const [wtCreateOpen, setWtCreateOpen] = useState(false);
	const [wtBranchDraft, setWtBranchDraft] = useState("");
	const [creatingWorktree, setCreatingWorktree] = useState(false);
	const [wtError, setWtError] = useState<string | null>(null);

	useEffect(() => {
		if (!branchOpen) {
			setWtCreateOpen(false);
			setWtError(null);
		}
	}, [branchOpen]);

	const normalizeWtPath = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

	useEffect(() => {
		if (!rpc || !project) {
			setBranchInfo(null);
			setWorktrees([]);
			return;
		}
		let cancelled = false;
		const load = (): void => {
			void rpc
				.request<{ current: string | null; branches: string[] } | { error: string }>("git.branches", {
					cwd: project,
				})
				.then(res => {
					if (cancelled || !res || "error" in res) {
						if (!cancelled && (!res || "error" in res)) setBranchInfo(null);
						return;
					}
					setBranchInfo(res);
				})
				.catch(() => {
					if (!cancelled) setBranchInfo(null);
				});
			void rpc
				.request<{
					worktrees?: Array<{ name: string; branch: string; path: string; head: string; prunable?: boolean }>;
					error?: string;
				}>("git.worktrees", { cwd: project })
				.then(res => {
					if (cancelled) return;
					if (!res || "error" in res || !Array.isArray(res.worktrees)) {
						setWorktrees([]);
						return;
					}
					setWorktrees(res.worktrees.filter(entry => entry && typeof entry.path === "string" && !entry.prunable));
				})
				.catch(() => {
					if (!cancelled) setWorktrees([]);
				});
		};
		load();
		const onProjectChange = (): void => load();
		window.addEventListener("musepi-gui-project-added", onProjectChange);
		return () => {
			cancelled = true;
			window.removeEventListener("musepi-gui-project-added", onProjectChange);
		};
	}, [rpc, project]);
	const [switchingBranch, setSwitchingBranch] = useState(false);
	const switchBranch = useCallback(
		async (branch: string): Promise<void> => {
			if (!rpc || !project || switchingBranch) return;
			setSwitchingBranch(true);
			try {
				const res = (await rpc.request("git.checkout", { cwd: project, branch })) as
					{ ok: boolean; error?: string } | undefined;
				if (res && "error" in res && res.error) {
					window.dispatchEvent(new CustomEvent("musepi-gui-toast", { detail: res.error }));
				} else if (res?.ok) {
					setBranchInfo(prev => (prev ? { ...prev, current: branch } : prev));
					setBranchOpen(false);
				}
			} catch {
				// rpc error → silent (daemon offline)
			} finally {
				setSwitchingBranch(false);
			}
		},
		[rpc, project, switchingBranch],
	);
	const createWorktree = useCallback(async (): Promise<void> => {
		if (!rpc || !project || creatingWorktree) return;
		setCreatingWorktree(true);
		setWtError(null);
		const branchName = wtBranchDraft.trim();
		try {
			const res = (await rpc.request("worktree.create", {
				cwd: project,
				...(branchName ? { branch: branchName } : {}),
				createBranch: true,
			})) as { path?: string; branch?: string; error?: string } | undefined;
			if (!res || res.error || !res.path) {
				setWtError(res?.error ?? t("general.requestFailed"));
				return;
			}
			const createdPath = res.path;
			const createdLabel = res.branch || projectName(createdPath);
			setWtBranchDraft("");
			setWtCreateOpen(false);
			setBranchOpen(false);
			onProject?.(createdPath);
			window.dispatchEvent(new CustomEvent("musepi-gui-project-added", { detail: createdPath }));
			window.dispatchEvent(
				new CustomEvent("musepi-gui-toast", {
					detail: { text: t("general.gitWorktreeCreated", { name: createdLabel }), kind: "success" },
				}),
			);
		} catch (err) {
			setWtError(err instanceof Error ? err.message : t("general.requestFailed"));
		} finally {
			setCreatingWorktree(false);
		}
	}, [rpc, project, creatingWorktree, wtBranchDraft, onProject]);
	const currentWtIndex =
		project && worktrees.length > 0
			? worktrees.findIndex(w => normalizeWtPath(w.path) === normalizeWtPath(project))
			: -1;
	const inLinkedWorktree = worktrees.length > 1 && currentWtIndex > 0;
	const locale = useLocale();
	const isZhLocale = locale.toLowerCase().startsWith("zh");
	const [interfaceLayout, setInterfaceLayoutState] = useState<InterfaceLayout>(() => readInterfaceLayout());
	useEffect(() => {
		applyInterfaceLayoutToDocument(interfaceLayout);
	}, [interfaceLayout]);
	useEffect(() => {
		const syncLayout = (event?: Event): void => {
			if (event?.type === "storage" && (event as StorageEvent).key !== INTERFACE_LAYOUT_KEY) return;
			setInterfaceLayoutState(readInterfaceLayout());
		};
		window.addEventListener(INTERFACE_LAYOUT_CHANGED_EVENT, syncLayout);
		window.addEventListener("storage", syncLayout);
		return () => {
			window.removeEventListener(INTERFACE_LAYOUT_CHANGED_EVENT, syncLayout);
			window.removeEventListener("storage", syncLayout);
		};
	}, []);
	// Draft suggestions: user-curated
	// via 设置 → 预设提示词 (lib/suggestions — localStorage + change event);
	// builtins fall back to the i18n-keyed defaults. Collapsed shows the
	// first 8 chips in engineering mode (6 in knowledge mode); + expands with
	// a staggered blur-in and morphs into ✕; a 自定义补充 chip jumps to settings.
	const [suggestions, setSuggestions] = useState<StoredSuggestion[]>(() => loadSuggestions());
	// Active preset mode: track local selection so direct mounts work even
	// without a controlled `agentPreset` prop while still syncing to `app.tsx`
	// through `onModeChange`.
	const [localAgentPreset, setLocalAgentPreset] = useState<string | null>(agentPreset ?? null);
	useEffect(() => {
		if (agentPreset !== undefined) setLocalAgentPreset(agentPreset);
	}, [agentPreset]);
	const selectedAgentPreset = agentPreset !== undefined ? agentPreset : localAgentPreset;
	const handleAgentPresetChange = useCallback(
		(nextId: string | null): void => {
			setLocalAgentPreset(nextId);
			onModeChange?.(nextId);
		},
		[onModeChange],
	);
	const agentPresets = useAgentPresets(rpc, project ?? null, Boolean(rpc));
	const activeModeId = selectedAgentPreset ?? "work";
	useEffect(() => {
		const reload = (): void => setSuggestions(loadSuggestions());
		window.addEventListener(SUGGESTIONS_CHANGED_EVENT, reload);
		window.addEventListener("storage", reload);
		return () => {
			window.removeEventListener(SUGGESTIONS_CHANGED_EVENT, reload);
			window.removeEventListener("storage", reload);
		};
	}, []);
	const [showMore, setShowMore] = useState(false);
	// One commit per expand/collapse, not a staged re-reveal. Each prior stage
	// (one chip per 90ms) retargeted the height tween mid-flight, so the
	// container stopped, restarted and settled repeatedly — read as jitter.
	// Extras mount together and keep their per-chip CSS stagger; the container
	// morph runs once through HeightMorph. Collapse is one commit too: an exit
	// fade would hold the expanded row's height for its duration and paint
	// half-transparent chips over the row, and fading a glass pane stops its
	// backdrop sampling (see gui-chat.css `.gui-suggest-chip--expand`).
	const expandSuggestions = (): void => {
		setShowMore(true);
	};
	const collapseSuggestions = (): void => {
		setShowMore(false);
	};
	const isKnowledgeLayout = interfaceLayout === "knowledge";
	const activeSuggestions = useMemo<Array<{ key: string; label: string; prompt: string; icon: LucideIcon }>>(() => {
		if (isKnowledgeLayout) {
			const base = KNOWLEDGE_SUGGESTIONS.map(item => ({
				key: `k:${item.id}`,
				label: isZhLocale ? item.labelZh : item.labelEn,
				prompt: isZhLocale ? item.promptZh : item.promptEn,
				icon: item.icon,
			}));
			const custom = suggestions
				.filter((s): s is { label: string; prompt: string } => !("labelKey" in s))
				.map((s, idx) => ({
					key: `c:${idx}-${s.label}`,
					label: s.label,
					prompt: s.prompt,
					icon: Sparkles,
				}));
			return [...base, ...custom];
		}
		return suggestions.map((s, idx) => {
			const r = resolveSuggestion(s);
			return {
				key: `${idx}-${r.label}`,
				label: r.label,
				prompt: r.prompt,
				icon: ("labelKey" in s ? SUGGESTION_ICON_MAP[s.labelKey] : undefined) ?? Sparkles,
			};
		});
	}, [isKnowledgeLayout, isZhLocale, suggestions]);
	const collapsedCount = isKnowledgeLayout ? KNOWLEDGE_COLLAPSED_COUNT : SUGGESTIONS_COLLAPSED_COUNT;
	// Chips shown: base set always, extras only while expanded.
	const visibleSuggestions = showMore ? activeSuggestions : activeSuggestions.slice(0, collapsedCount);
	/** Stagger for a chip's rise, in row order. Carried as a custom property,
	 *  not `animationDelay`: the label's own animation must land on the same
	 *  beat as the pane's, and `animation-delay` does not inherit — a var does. */
	const chipDelay = (index: number): CSSProperties =>
		({
			"--gui-suggest-delay": `${Math.max(0, index - collapsedCount) * 40}ms`,
		}) as CSSProperties;
	const [hoveredSuggestion, setHoveredSuggestion] = useState<string | null>(null);
	const applySuggestion = (prompt: string, sendImmediately = false): void => {
		const trimmed = prompt.trim();
		if (sendImmediately && trimmed && !busy) {
			sendText(trimmed);
			return;
		}
		setText(prompt);
		requestAnimationFrame(() => autosize(taRef.current));
		requestAnimationFrame(() => {
			const editor = taRef.current;
			if (!editor) return;
			editor.focus();
			const range = findPlaceholderRange(prompt);
			if (range) {
				editor.setSelectionRange(range[0], range[1]);
			} else {
				editor.setSelectionRange(prompt.length, prompt.length);
			}
		});
	};
	const [welcomeGreeting, setWelcomeGreeting] = useState(readWelcomeGreeting);
	useEffect(() => {
		const onChanged = (event: Event): void => {
			if (event.type === "storage" && (event as StorageEvent).key !== WELCOME_GREETING_STORAGE_KEY) return;
			setWelcomeGreeting(readWelcomeGreeting());
		};
		window.addEventListener(WELCOME_GREETING_CHANGED_EVENT, onChanged);
		window.addEventListener("storage", onChanged);
		return () => {
			window.removeEventListener(WELCOME_GREETING_CHANGED_EVENT, onChanged);
			window.removeEventListener("storage", onChanged);
		};
	}, []);
	// / @ # completion (composer parity) — the same controller the session
	// composer uses (composer/use-completion). The empty state differs only in
	// what it can resolve: there is no session id yet, so the selected
	// project's remembered roots stand in for the session's directories.
	const [completionExtraRoots, setCompletionExtraRoots] = useState<string[]>([]);
	useEffect(() => {
		let cancelled = false;
		setCompletionExtraRoots([]);
		if (!rpc || !project) return;
		void rpc
			.request<{ workspaces?: Array<{ root: string; additionalDirs?: string[] }> }>("workspace.list", {})
			.then(list => {
				if (cancelled) return;
				setCompletionExtraRoots(list?.workspaces?.find(row => row.root === project)?.additionalDirs ?? []);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [rpc, project]);
	const {
		slashOpen,
		setSlashOpen,
		slashIdx,
		setSlashIdx,
		slashFilter,
		onSlashInput,
		insertSlash,
		atOpen,
		setAtOpen,
		atIdx,
		setAtIdx,
		atFilter,
		atQuery,
		onAtInput,
		insertAt,
	} = useCompletion({
		rpc,
		cwd: project ?? undefined,
		sessionId: null,
		extraRoots: completionExtraRoots,
		// The empty state lists the shallow tree only; a session's @ panel
		// reaches any depth.
		atMaxDepth: 2,
		setText,
		editorRef: taRef,
	});
	const [projOpen, setProjOpen] = useState(false);
	const [presetOpen, setPresetOpen] = useState(false);
	// Saved workspaces (sidebar 项目 tab parity): every folder the app
	// knows (musepi-gui-projects localStorage — seeded from session cwds and
	// grown by folder picks), so the workspace picker lists them for
	// one-tap switching instead of only offering 添加项目/远程连接.
	const [savedProjects, setSavedProjects] = useState<string[]>(() => {
		try {
			const raw = localStorage.getItem("musepi-gui-projects");
			const parsed: unknown = raw ? JSON.parse(raw) : [];
			return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === "string") : [];
		} catch {
			return [];
		}
	});
	// Issue #15: two saved workspaces can share a folder name — widen the
	// LABEL (`a/demo`) while the path stays the identity.
	const savedLabels = useMemo(() => projectLabels(savedProjects), [savedProjects]);
	// Keep the picker list in sync with the sidebar: folder picks dispatch
	// musepi-gui-project-added, and other windows (mini chat) write storage.
	useEffect(() => {
		const refresh = (): void => {
			try {
				const raw = localStorage.getItem("musepi-gui-projects");
				const parsed: unknown = raw ? JSON.parse(raw) : [];
				setSavedProjects(Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === "string") : []);
			} catch {
				setSavedProjects([]);
			}
		};
		window.addEventListener("musepi-gui-project-added", refresh);
		window.addEventListener("storage", refresh);
		return () => {
			window.removeEventListener("musepi-gui-project-added", refresh);
			window.removeEventListener("storage", refresh);
		};
	}, []);
	// The beam is a page-entrance accent, not a focus effect: it runs once for
	// three seconds when the welcome page mounts, then stops so the heavy conic
	// repaint ends. Focusing the input must not restart it. Focus
	// (distraction-free) mode never shows it — the input should be the only
	// thing on screen.
	const [beamOn, setBeamOn] = useState(false);
	useEffect(() => {
		if (focused) return;
		setBeamOn(true);
		const timer = window.setTimeout(() => setBeamOn(false), 3000);
		return () => window.clearTimeout(timer);
		// Mount only: re-running on focus-mode toggles would restart the sweep.
	}, []);
	useEffect(() => {
		if (focused) setBeamOn(false);
	}, [focused]);
	// Portaled workspace-picker popup (model/thinking selector parity): the
	// frosted glass samples real content behind it, and the exit animates.
	// Single-layer: className carries the visual (gui-proj-menu), the hook
	// provides portal + position + animation (Pop parity — no nested Pop).
	const [deviceOpen, setDeviceOpen] = useState(false);
	const { anchorRef: deviceAnchorRef, renderMenu: renderDeviceMenu } = useFloatingMenu(deviceOpen, setDeviceOpen, {
		className: "gui-proj-menu",
	});
	const { anchorRef: projAnchorRef, renderMenu: renderProjMenu } = useFloatingMenu(projOpen, setProjOpen, {
		className: "gui-proj-menu",
	});
	// 预设(mode)选择菜单:与项目选择同款浮层样式。
	const { anchorRef: presetAnchorRef, renderMenu: renderPresetMenu } = useFloatingMenu(presetOpen, setPresetOpen, {
		className: "gui-proj-menu",
	});
	const { anchorRef: branchAnchorRef, renderMenu: renderBranchMenu } = useFloatingMenu(branchOpen, setBranchOpen, {
		className: "gui-proj-menu",
	});
	// / @ # completion preview (composer parity): one floating menu for all
	// three triggers, portaled so the glass samples real content behind it.
	const compOpen = slashOpen || atOpen;
	const { anchorRef: compAnchorRef, renderMenu: renderCompMenu } = useFloatingMenu(compOpen, open => {
		if (open) return;
		setSlashOpen(false);
		setAtOpen(false);
	});
	// Only one completion menu is mounted at a time (conditional render), so
	// a single ref tracks whichever is open. The menu scrolls internally
	// (max-height 300px, overflow-y auto) — keep the active row in view
	// while arrow-navigating.
	const formRef = useRef<HTMLFormElement | null>(null);
	// Select-all + delete clears text AND attachments together (consumed
	// by onChange once the textarea reports the emptied value).
	const clearAllRef = useRef(false);
	const intake = useComposerIntake({
		editor: taRef,
		attachments,
		addFiles,
		setAttachments,
		setText,
		clearAllRef,
		autosize: () => autosize(taRef.current),
		onLongPaste: (pastedText, event) => {
			if (!isLongPastedText(pastedText)) return false;
			event.preventDefault();
			requestPaste(pastedText);
			return true;
		},
		onValueChange: value => {
			onSlashInput(value);
			onAtInput(value);
		},
		onMentionClick: start => {
			const ta = taRef.current;
			if (!ta) return;
			ta.focus();
			ta.setSelectionRange(start, start);
		},
	});
	// Value-driven autosize fallback (long-paste choose, quote append,
	// /retry edit…): programmatic setText bypasses onChange, so the box
	// re-measures after every draft commit — not just keystrokes.
	useEffect(() => {
		const raf = requestAnimationFrame(() => autosize(taRef.current));
		return () => cancelAnimationFrame(raf);
	}, [text]);

	// ── M3.7a design 模式内联形态(v2 修订,§2.2/§2.3)──────────────────────
	// mode chip 选中「设计」时类型 chip 排落在本 composer 上方一行:
	// CreationModeRow 拥有「类型选择 → projectMetadata」的编译与模板
	// rail,通过 onStateChange 上报 placeholder/template/busy,通过 onReady
	// 交出发送句柄——发送钩子改走 session.create + projectMetadata 管线。
	const designActive = activeModeId === "design" && designSubmit !== undefined;
	const [railState, setRailState] = useState<CreationRailState | null>(null);
	// The chosen shape. Mirrors the draft field CreationModeRow owns — this
	// copy is what the picker (rendered below, above the input) reads, so
	// picking does not need a round trip through the draft before the card
	// highlights.
	const [startFrom, setStartFrom] = useState<string | null>(null);
	const railRef = useRef<CreationRailHandle | null>(null);
	const designTemplate = designActive && railState?.template === true;
	// 模板 rail 自建会话期的 busy(TemplateRail 经 onBusyChange 上报),
	// 与 railState.busy 同一语义:发送期禁按。
	const [templateBusy, setTemplateBusy] = useState(false);
	const canSend = (text.trim().length > 0 || quotes.length > 0) && !busy && !railState?.busy && !templateBusy;
	// 素材策略行 + 「高级 ▸」折叠区的 portal 插槽(M3.7c §4):designActive 时
	// 挂在 composer 下方、设计体系 rail 之下(§2.2 信息架构最底行);callback
	// ref 喂 state——CreationModeRow 依元素存在与否渲染 portal,收起即卸载。
	const [assetSlot, setAssetSlot] = useState<HTMLElement | null>(null);

	// ── Design empty state (设计稿 08 → M3.7b §3): preset armed to "design" ──
	// The welcome composer mirrors the session composer's design select;
	// the pick lands in the creation draft instead of a composer sentence:
	// designSystemId rides session.create's projectMetadata (设计体系轴生效
	// 链路，选中才带键，null/跟随既有不覆盖 M3.1 占位)。预览 rail 与
	// 本胶囊同源 systems/selected（§3.3）。
	const isDesignArmed = activeModeId === "design";
	const designSystems = useDesignSystems(rpc);
	const [designStyle, setDesignStyle] = useState<string | null>(null);
	const pickDesignStyle = useCallback((id: string | null): void => {
		setDesignStyle(id);
	}, []);

	// Focus-mode size morph. CSS transitions don't play reliably here
	// (flex display change + the pin/reflow dance), so the morph runs on
	// the Web Animations API: from the current height AND width to the
	// inner column's size (open: fills the surface) or the content size
	// (closed: back to the 560px column). Inline styles are set to the
	// targets immediately; the running animation overrides them visually
	// (CSS animations beat normal declarations). Width is released on
	// finish (w-full matches both targets); height only when closing —
	// open must stay pinned to keep the fill.
	const morphed = useRef(false);
	const morphVer = useRef(0);
	// Size captured during render — the DOM still carries the PREVIOUS
	// layout at that point (React commits after the render phase), so the
	// morph can start from the pre-toggle size. Reading it in the effect
	// would already see the post-toggle layout (the inner column snaps to
	// max-width:none) and the width animation would never play.
	const prevSize = useRef<{ w: number; h: number; top: number } | null>(null);
	const formEl = formRef.current;
	if (formEl) {
		const r = formEl.getBoundingClientRect();
		prevSize.current = { w: r.width, h: r.height, top: r.top };
	}
	// Layout effect (not useEffect): the morph must pin the from-size and
	// start the WAAPI animation BEFORE the browser paints the commit state.
	// A passive effect runs after paint — for the expand direction the
	// commit already switched .gui-welcome-inner to max-width:none, so the
	// browser would paint one frame at full width (158×960 observed), then
	// the pin snaps back to 123×560 and the morph re-grows it — a flash →
	// snap-back → grow stutter that the collapse direction never shows
	// (there the pinned height survives the commit, so the first painted
	// frame is already the morph's from-frame).
	useLayoutEffect(() => {
		const form = formRef.current;
		if (!form) return;
		if (!morphed.current) {
			// First run: settle the textarea (still at the rows=3 markup
			// default — the autosize effect runs after this one) and release
			// any pinned sizes. No morph: the initial size IS the autosized
			// content size, and morphing from the rows=3 height would play a
			// shrink animation on mount.
			morphed.current = true;
			autosize(taRef.current);
			form.style.width = "";
			form.style.height = "";
			return;
		}
		const prev = prevSize.current;
		const fromW = prev ? prev.w : form.getBoundingClientRect().width;
		const fromH = prev ? prev.h : form.getBoundingClientRect().height;
		let targetW: number;
		let targetH: number;
		if (focused) {
			const inner = form.parentElement;
			targetW = inner?.getBoundingClientRect().width ?? fromW;
			targetH = inner?.getBoundingClientRect().height ?? fromH;
		} else {
			// Settle the textarea to its content height FIRST — the autosize
			// effect runs after this one (declaration order), and measuring
			// with the stale focused height (100% of a content-sized wrap
			// resolves back to rows=3) would mis-target the collapse.
			autosize(taRef.current);
			// Measure the unpinned content size (scrollHeight returns the
			// element's own size while the pinned inline styles are set;
			// same-frame restore, no visual flash).
			const prevH = form.style.height;
			const prevW = form.style.width;
			form.style.height = "";
			form.style.width = "";
			void form.offsetHeight;
			const c = form.getBoundingClientRect();
			targetH = c.height;
			targetW = c.width;
			form.style.height = prevH;
			form.style.width = prevW;
		}
		if (Math.abs(fromW - targetW) < 1 && Math.abs(fromH - targetH) < 1) {
			// No size change (e.g. the initial mount) — nothing to morph.
			form.style.width = "";
			form.style.height = "";
			return;
		}
		// When a View Transition owns the focus toggle (`.gui-welcome-form`
		// carries `view-transition-name: composer-surface` under `.gui-vt-focus`),
		// or when reduced motion is active, let CSS settle the final layout
		// directly without stacking a second WAAPI morph on top.
		if (
			(typeof document !== "undefined" && document.documentElement.classList.contains("gui-view-transition")) ||
			motionDisabled()
		) {
			form.style.width = "";
			form.style.height = "";
			return;
		}
		form.style.height = `${targetH}px`;
		form.style.width = `${targetW}px`;
		form.classList.add("gui-morphing");
		void form.offsetHeight;
		// The morph-window layout seats the form at its STEADY-STATE top
		// (focused: the inner column top; closed: below the re-shown brand
		// rows). A plain size animation would paint frame 1 there and read
		// as "the composer jumps first, then grows". translateY(eases to 0)
		// seats frame 1 at the true pre-toggle top (prevSize.top) — both
		// edges travel the curve, the bottom gutter included.
		const layoutTop = form.getBoundingClientRect().top;
		const preTop = prev ? prev.top : null;
		const dy = preTop !== null ? preTop - layoutTop : 0;
		const fromTx = Math.abs(dy) >= 1 ? `translateY(${dy}px)` : "none";
		const anim = form.animate(
			[
				{ height: `${fromH}px`, width: `${fromW}px`, transform: fromTx },
				{ height: `${targetH}px`, width: `${targetW}px`, transform: "none" },
			],
			{ duration: 280, easing: springEasing({ visualDuration: 0.28, bounce: 0 }, 280) },
		);
		// Release the pinned sizes once the morph settles. The finish event
		// is unreliable (headless Chromium never dispatches it, and a
		// cancelled animation won't fire it), so a versioned timer backs it
		// up — a newer morph bumps the version and supersedes the cleanup.
		// Both width (`w-full`) and height (`.gui-welcome[data-focused] .gui-welcome-form { flex: 1 1 auto }`)
		// are owned by CSS once settled so window resizes and right-panel
		// toggles reflow cleanly without a stale inline pixel height.
		const ver = ++morphVer.current;
		const release = (): void => {
			if (morphVer.current !== ver) return;
			form.classList.remove("gui-morphing");
			form.style.width = "";
			form.style.height = "";
		};
		anim.addEventListener("finish", release);
		setTimeout(release, 320);
	}, [focused]);

	// Autosize the textarea on mount (same behavior as the session
	// composer): the initial height IS the autosized content height, so
	// typing the first lines never resizes the card — only exceeding the
	// row cap grows it. Every keystroke autosizes synchronously in
	// onChange (mirroring Composer), and the focus morph settles it
	// explicitly when leaving focus mode.
	useEffect(() => {
		autosize(taRef.current);
	}, []);

	// Annotation screenshots use the ordinary attachment pipeline; their text
	// stays in display context until send.
	const addFilesForAnnotationRef = useRef(addFiles);
	addFilesForAnnotationRef.current = addFiles;
	// Publish the intake to the chat-level drop anchor (session composer
	// parity): a drop over the welcome card stages these same chips.
	useEffect(() => {
		if (!attachApiRef) return;
		const api = { addFiles: (files: File[]) => addFilesForAnnotationRef.current(files) };
		attachApiRef.current = api;
		return () => {
			if (attachApiRef.current === api) attachApiRef.current = null;
		};
	}, [attachApiRef]);
	useEffect(() => {
		const onAttach = (e: Event): void => {
			const detail = (e as CustomEvent<AnnotationAttachDetail>).detail;
			if (!detail?.displayContext) return;
			setQuotes(current => [...current, detail.displayContext]);
			if (detail.image) void addFilesForAnnotationRef.current([detail.image]);
			requestAnimationFrame(() => autosize(taRef.current));
			requestAnimationFrame(() => taRef.current?.focus());
		};
		window.addEventListener(ANNOTATION_ATTACH_EVENT, onAttach);
		return () => window.removeEventListener(ANNOTATION_ATTACH_EVENT, onAttach);
	}, []);

	// Board → chip, one path for every entry point (attach menu, chip click,
	// lightbox edit). `sketch.editId` decides whether this extends an existing
	// chip or mints one — the session composer's rule, so a board opened from a
	// chip never leaves a duplicate behind.
	const onSketchDone = (dataUrl: string, scene: SketchScene): void => {
		const editId = sketch.editId;
		setSketch({ open: false, editId: null, initial: null, scene: null });
		if (editId !== null) {
			setAttachments(prev =>
				prev.map(a =>
					a.id === editId
						? {
								...a,
								dataUrl,
								mimeType: dataUrl.slice(5, dataUrl.indexOf(";")) || a.mimeType,
								size: Math.round((dataUrl.length - dataUrl.indexOf(",")) * 0.75),
								sketch: true,
								// The board's current strokes: the next click
								// reopens the objects, not a raster of them.
								sketchScene: scene,
							}
						: a,
				),
			);
			return;
		}
		const fileName = nextSketchFileName();
		void (async () => {
			await addFiles([dataUrlToFile(dataUrl, fileName)]);
			// AFTER the add settles: addFiles awaits the settings read before
			// appending, so marking first would map the pre-add array and drop
			// the flag (the chip would then open the plain preview).
			setAttachments(prev => markSketchChip(prev, fileName, scene));
		})();
	};

	// Send a trimmed prompt (shared by form submit and voice-dictation
	// auto-submit): carries the welcome preselects (model/thinking) and armed
	// modes into the session this first prompt creates.
	const sendText = (trimmed: string): void => {
		// Attachment mentions (session-composer parity): expand before the
		// quote prefix so the references ride the first prompt too.
		const expanded = expandMentionTokens(trimmed, attachments);
		// Name any @-referenced conversations for the model; the reader's view
		// strips the block.
		const payload = withComposerReferences(composeDisplayContextPrompt(quotes, expanded), {
			sessionTitle: lookupSessionTitle,
			pluginMeta: lookupPluginRef,
			ruleMeta: lookupRuleRef,
		});
		// M3.7a 内联形态:design 模式发送改走 session.create + projectMetadata
		// 管线(§2.4)——快照草稿先行,clear 交给结果:失败回填输入,成功由
		// rail 收起模式页(mode chip 复位 work)。
		if (designActive && railRef.current && !designTemplate) {
			const prevText = text;
			const prevQuotes = quotes;
			const prevAttachments = attachments;
			setText("");
			setQuotes([]);
			setAttachments([]);
			requestAnimationFrame(() => autosize(taRef.current));
			sfxFor("first");
			// Same beam drop as the plain submit path — see the note there.
			setBeamOn(false);
			void railRef.current
				.submit(payload, {
					thinkingLevel: thinking,
					modelId: modelTouched.current ? modelId : effectiveModelId,
					// Chip order IS the send order (drag-reorder moves chips in
					// the state array; these projections follow it).
					images: attachmentImageParts(prevAttachments),
					files: attachmentFiles(prevAttachments),
					displayContext: messageDisplayContext(prevQuotes),
				})
				.then(ok => {
					if (!ok) {
						setText(prevText);
						setQuotes(prevQuotes);
						setAttachments(prevAttachments);
						requestAnimationFrame(() => autosize(taRef.current));
					}
				});
			return;
		}
		const imageParts = attachmentImageParts(attachments);
		const rawDraftText = text.trim() === trimmed ? text : trimmed;
		stageWelcomeLaunch({
			text: rawDraftText,
			attachments,
			quotes,
			armed: {
				planArmed,
				goalArmed: memoryMode === "persistent" && goalArmed,
				guidedArmed: memoryMode === "persistent" && guidedArmed,
			},
		});
		captureSendFlight(
			formRef.current ?? taRef.current?.dom?.closest(".gui-composer-shell, .gui-composer-frame"),
			trimmed,
			{
				scopeKey: null,
				images: imageParts.map(part => `data:${part.mimeType};base64,${part.data}`),
			},
		);
		setText("");
		setQuotes([]);
		setAttachments([]);
		// Re-measure after the programmatic clear (onChange doesn't fire).
		requestAnimationFrame(() => autosize(taRef.current));
		sfxFor("first");
		// End the entrance beam the moment the prompt leaves: it must not ride
		// the welcome→session FLIP morph spinning (the per-frame conic repaints
		// compete with the morph). The leaving-scene freeze in gui-chat.css
		// covers the overlap window; this makes the beam's display window end at
		// send, not at unmount.
		setBeamOn(false);
		// Armed modes apply to the session this first prompt creates; the
		// armed chips reset either way (goal needs text to be an objective).
		const applyGoal = memoryMode === "persistent" && goalArmed && trimmed.length > 0;
		// Guided goal rides on this first prompt instead of firing the
		// interview on the menu click: the user writes the objective, sends,
		// and the interview starts from that message.
		const applyGuided = memoryMode === "persistent" && guidedArmed && trimmed.length > 0;
		setGuidedArmed(false);
		setGoalArmed(false);
		setPlanArmed(false);
		const videos = attachmentVideoSelection(attachments);
		void send(payload, {
			thinkingLevel: thinking,
			// modelId is the provider/id composite after a pick (setModelId above);
			// session.create forwards it as modelPattern, which resolves exactly
			// via the daemon's provider reference match — no bare-id ambiguity.
			modelId: modelTouched.current ? modelId : effectiveModelId,
			// Chip order IS the send order (drag-reorder moves chips in the
			// state array; these projections follow it).
			images: imageParts,
			displayContext: messageDisplayContext(quotes),
			// Non-image chips (the attach menu's file entry). The host owns the
			// workspace decision: it writes these into the session it creates,
			// or asks for a project when there is none.
			files: attachmentFiles(attachments.filter(a => !videos.chipIds.has(a.id))),
			videos: videos.parts,
			planMode: planArmed,
			goalMode: applyGoal,
			guidedGoal: applyGuided,
			...(prewalkArmed !== null ? { prewalk: prewalkArmed } : {}),
			...(isDefaultAgentPreset(selectedAgentPreset) ? {} : { agentPreset: selectedAgentPreset }),
		} as ComposerSendPayload);
	};

	const submit = (e: FormEvent<HTMLFormElement>): void => {
		e.preventDefault();
		const trimmed = text.trim();
		if ((!trimmed && quotes.length === 0 && attachments.length === 0) || busy) return;
		// GUI-native /usage (empty state): no session, but /usage is NOT
		// model-bound — fetch the global quota view session-less instead of
		// submitting the command (the agent's reply would be TUI ANSI text).
		if (isUsageCommand(trimmed)) {
			if (!rpc) return;
			setText("");
			setContextNote(false);
			setUsagePanel({ open: true, loading: true, data: null });
			sfxFor("send");
			void rpc
				.request<{
					reports: UsageReportView[];
					activeAccount?: UsageActiveAccountView | null;
					unreportedAccounts?: UsageUnreportedAccountView[];
					disabledCredentials?: UsageDisabledCredentialView[];
					reloginDeadlines?: UsageReloginDeadlineView[];
				}>("usage.reports", {})
				.then(res => {
					setUsagePanel(s =>
						s.open
							? {
									open: true,
									loading: false,
									data: {
										reports: res?.reports ?? [],
										activeAccount: res?.activeAccount ?? null,
										unreportedAccounts: res?.unreportedAccounts ?? [],
										disabledCredentials: res?.disabledCredentials ?? [],
										reloginDeadlines: res?.reloginDeadlines ?? [],
										fetchedAt: Date.now(),
									},
								}
							: s,
					);
				})
				.catch(() => {
					setUsagePanel(s => (s.open ? { open: true, loading: false, data: null } : s));
				});
			return;
		}
		// /context IS session-bound — empty state shows a note, not data.
		if (isContextCommand(trimmed)) {
			setText("");
			setUsagePanel(s => ({ ...s, open: false }));
			setContextNote(true);
			sfxFor("send");
			return;
		}
		sendText(trimmed);
	};

	const activeDeviceHost = useMemo(
		() => resolveSwitchActiveHost(remoteHosts, activeTargetId, daemonUrl),
		[remoteHosts, activeTargetId, daemonUrl],
	);
	const deviceBusy = Boolean(switchingDeviceId);

	const projectChipsRow = onProject ? (
		<div className="gui-project-row flex w-full min-w-0 items-center gap-1.5">
			{onSwitchDevice && (
				<div className="relative z-20 flex-shrink-0" ref={deviceAnchorRef}>
					<button
						type="button"
						className="gui-project-chip"
						data-workbench-device-picker=""
						disabled={deviceBusy}
						aria-busy={deviceBusy || undefined}
						onClick={() => setDeviceOpen(v => !v)}
						aria-label={t("settings.runDevice")}
					>
						<Icon
							name={deviceBusy ? "loader-4" : activeDeviceHost ? "server" : "computer"}
							className={`h-3.5 w-3.5${deviceBusy ? " animate-spin" : ""}`}
						/>
						<span className="max-w-[140px] truncate">
							{activeDeviceHost ? activeDeviceHost.label : t("settings.thisComputer")}
						</span>
						<Icon name="arrow-down-s" className="h-3 w-3 opacity-60" />
					</button>
					{renderDeviceMenu(
						<>
							<button
								type="button"
								className={`gui-view-opt ${!activeDeviceHost ? "gui-view-opt--active" : ""}`}
								onClick={() => {
									setDeviceOpen(false);
									if (activeDeviceHost) onSwitchDevice(null);
								}}
							>
								<Icon name="computer" className="h-3.5 w-3.5" />
								<span className="min-w-0 flex-1 text-left">
									<span className="block truncate">{t("settings.thisComputer")}</span>
									<span className="block truncate text-[11px] opacity-60">
										{t("settings.runOnThisComputer")}
									</span>
								</span>
								{!activeDeviceHost && <Icon name="check" className="h-3 w-3 flex-shrink-0" />}
							</button>
							{remoteHosts && remoteHosts.length > 0 && (
								<>
									<div className="gui-proj-menu-label">{t("settings.pairedDevices")}</div>
									{remoteHosts.map(host => {
										const isActive = activeDeviceHost?.id === host.id;
										return (
											<button
												key={host.id}
												type="button"
												className={`gui-view-opt ${isActive ? "gui-view-opt--active" : ""}`}
												title={stripToken(host.url)}
												onClick={() => {
													setDeviceOpen(false);
													if (!isActive) onSwitchDevice(host);
												}}
											>
												<Icon name="server" className="h-3.5 w-3.5" />
												<span className="min-w-0 flex-1 truncate">{host.label}</span>
												{isActive && <Icon name="check" className="h-3 w-3 flex-shrink-0" />}
											</button>
										);
									})}
								</>
							)}
							{onAddDevice && (
								<>
									<div className="gui-proj-menu-sep" />
									<button
										type="button"
										className="gui-view-opt"
										onClick={() => {
											setDeviceOpen(false);
											onAddDevice();
										}}
									>
										<Icon name="add" className="h-3.5 w-3.5" />
										<span>{t("settings.connectNewDevice")}</span>
									</button>
								</>
							)}
						</>,
					)}
				</div>
			)}
			<SlotHost
				rpc={rpc}
				slot={HERO_WORKSPACE_SLOT}
				cwd={project ?? undefined}
				fallback={
					<div className="relative z-20" ref={projAnchorRef}>
						<button
							type="button"
							className="gui-project-chip"
							onClick={() => setProjOpen(v => !v)}
							aria-label={t("settings.currentProject")}
						>
							<Icon name="folder" className="h-3.5 w-3.5" />
							<span className="max-w-[200px] truncate">
								{project ? (savedLabels.get(project) ?? projectName(project)) : t("settings.notProject")}
							</span>
							<Icon name="arrow-down-s" className="h-3 w-3 opacity-60" />
						</button>
						{renderProjMenu(
							<>
								{project && (
									<button
										type="button"
										className="gui-view-opt gui-view-opt--active"
										onClick={() => setProjOpen(false)}
									>
										<Icon name="folder" className="h-3.5 w-3.5" />
										<span className="min-w-0 flex-1 truncate">
											{savedLabels.get(project) ?? projectName(project)}
										</span>
										<Icon name="check" className="h-3 w-3 flex-shrink-0" />
									</button>
								)}
								{savedProjects.filter(p => p !== project).length > 0 && (
									<>
										<div className="gui-proj-menu-label">{t("settings.savedWorkspaces")}</div>
										{savedProjects
											.filter(p => p !== project)
											.map(p => (
												<button
													key={p}
													type="button"
													className="gui-view-opt"
													title={p}
													onClick={() => {
														setProjOpen(false);
														onProject?.(p);
													}}
												>
													<Icon name="folder" className="h-3.5 w-3.5" />
													<span className="min-w-0 flex-1 truncate">
														{savedLabels.get(p) ?? projectName(p)}
													</span>
												</button>
											))}
										<div className="gui-proj-menu-sep" />
									</>
								)}
								<button
									type="button"
									className="gui-view-opt"
									onClick={() => {
										setProjOpen(false);
										onProject("add");
									}}
								>
									<Icon name="folder-add" className="h-3.5 w-3.5" />
									<span>{t("settings.addProject")}</span>
								</button>
								<button
									type="button"
									className="gui-view-opt"
									onClick={() => {
										setProjOpen(false);
										onProject("remote");
									}}
								>
									<Icon name="server" className="h-3.5 w-3.5" />
									<span>{t("settings.remoteConnection")}</span>
								</button>
								{project && (
									<button
										type="button"
										className="gui-view-opt"
										onClick={() => {
											setProjOpen(false);
											onProject("none");
										}}
									>
										<Icon name="folder" className="h-3.5 w-3.5" />
										<span>{t("settings.notProject")}</span>
									</button>
								)}
							</>,
						)}
					</div>
				}
			/>
			<SlotHost
				rpc={rpc}
				slot={HERO_AGENT_PRESET_SLOT}
				cwd={project ?? undefined}
				fallback={
					modes ? (
						<div className="relative z-20 flex-shrink-0" ref={presetAnchorRef}>
							<button
								type="button"
								className="gui-project-chip"
								onClick={() => setPresetOpen(v => !v)}
								aria-label={t("settings.modesTitle")}
							>
								<MorphIcon
									icon={presetModeIcon(activeModeId)}
									size={14}
									spring="snappy"
									reducedMotion="user"
									className="h-3.5 w-3.5"
								/>
								<span className="max-w-[160px] truncate">{resolveModeLabel(activeModeId, modes)}</span>
								<Icon name="arrow-down-s" className="h-3 w-3 opacity-60" />
							</button>
							{renderPresetMenu(
								modes.map(m => {
									const desc = resolveModeDescription(m.id);
									return (
										<button
											key={m.id}
											type="button"
											className={`gui-view-opt${activeModeId === m.id ? " gui-view-opt--active" : ""}${desc ? " gui-view-opt--desc" : ""}`}
											onClick={() => {
												handleAgentPresetChange(m.id);
												setPresetOpen(false);
											}}
										>
											<MorphIcon
												icon={presetModeIcon(m.id)}
												size={14}
												spring="snappy"
												className="h-3.5 w-3.5 flex-shrink-0"
											/>
											<span className="min-w-0 flex-1 truncate">{resolveModeLabel(m.id, modes)}</span>
											{activeModeId === m.id && <Icon name="check" className="h-3 w-3 flex-shrink-0" />}
											{desc && <span className="gui-view-opt-desc">{desc}</span>}
										</button>
									);
								}),
							)}
						</div>
					) : null
				}
			/>
			{branchInfo && (
				<div className="relative z-20" ref={branchAnchorRef}>
					<button
						type="button"
						className="gui-project-chip"
						onClick={() => setBranchOpen(v => !v)}
						aria-label={t("general.gitBranch")}
						title={
							inLinkedWorktree && project
								? t("general.gitWorktreeCurrentTooltip", { path: project })
								: t("general.gitBranch")
						}
					>
						<Icon name={inLinkedWorktree ? "git-fork" : "git-branch"} className="h-3.5 w-3.5" />
						<span className="max-w-[160px] truncate">{branchInfo.current ?? "—"}</span>
						<Icon name="arrow-down-s" className="h-3 w-3 opacity-60" />
					</button>
					{renderBranchMenu(
						<>
							{worktrees.length > 1 && (
								<>
									<div className="px-2.5 pt-1 pb-0.5 text-[10.5px] font-medium text-[var(--color-text-faint)]">
										{t("general.gitWorktreeSection")}
									</div>
									{worktrees.map((wt, idx) => {
										const active = project ? normalizeWtPath(wt.path) === normalizeWtPath(project) : false;
										const label = wt.branch || wt.name;
										const kind = idx === 0 ? t("general.gitWorktreeMain") : t("general.gitWorktreeLinked");
										return (
											<button
												key={wt.path}
												type="button"
												className={`gui-view-opt${active ? " gui-view-opt--active" : ""}`}
												title={wt.path}
												onClick={() => {
													setBranchOpen(false);
													if (!active) onProject?.(wt.path);
												}}
											>
												<Icon
													name={idx === 0 ? "folder" : "git-fork"}
													className="h-3.5 w-3.5 flex-shrink-0"
												/>
												<span className="min-w-0 flex-1 truncate">{label}</span>
												<span className="text-[10.5px] text-[var(--color-text-faint)]">{kind}</span>
												{active && <Icon name="check" className="h-3 w-3 flex-shrink-0" />}
											</button>
										);
									})}
									<div className="my-1 border-t border-[var(--color-border)]" />
								</>
							)}
							<button
								type="button"
								className="gui-view-opt"
								aria-expanded={wtCreateOpen}
								onClick={() => {
									setWtError(null);
									setWtCreateOpen(v => !v);
								}}
							>
								<Icon name="git-fork" className="h-3.5 w-3.5 flex-shrink-0" />
								<span className="min-w-0 flex-1 truncate">{t("general.gitWorktreeNew")}</span>
								<Icon name={wtCreateOpen ? "arrow-up-s" : "add"} className="h-3 w-3 opacity-60" />
							</button>
							<Reveal open={wtCreateOpen}>
								<div className="space-y-1.5 px-2.5 pb-2 pt-1">
									<input
										type="text"
										value={wtBranchDraft}
										disabled={creatingWorktree}
										placeholder={t("general.gitWorktreeBranchPlaceholder")}
										className="w-full border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-[12px] text-[var(--color-text)] outline-none focus:border-[var(--color-accent)]"
										style={{ borderRadius: "var(--radius-md)" }}
										onChange={e => {
											setWtBranchDraft(e.target.value);
											if (wtError) setWtError(null);
										}}
										onKeyDown={e => {
											if (e.key === "Enter") {
												e.preventDefault();
												void createWorktree();
											}
										}}
									/>
									{wtError && <div className="text-[11px] text-[var(--color-danger,#f87171)]">{wtError}</div>}
									<button
										type="button"
										disabled={creatingWorktree}
										className="w-full bg-[var(--color-accent)] px-2 py-1 text-[11.5px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
										style={{ borderRadius: "var(--radius-md)" }}
										onClick={() => void createWorktree()}
									>
										{creatingWorktree ? t("settings.loading") : t("general.gitWorktreeCreateAction")}
									</button>
								</div>
							</Reveal>
							<div className="my-1 border-t border-[var(--color-border)]" />
							<div className="px-2.5 pt-0.5 pb-0.5 text-[10.5px] font-medium text-[var(--color-text-faint)]">
								{t("general.gitWorktreeBranchesSection")}
							</div>
							{branchInfo.branches.map(b => (
								<button
									key={b}
									type="button"
									className={`gui-view-opt${b === branchInfo.current ? " gui-view-opt--active" : ""}`}
									disabled={switchingBranch}
									onClick={() => {
										if (b === branchInfo.current) {
											setBranchOpen(false);
											return;
										}
										void switchBranch(b);
									}}
								>
									<Icon name="git-branch" className="h-3.5 w-3.5" />
									<span className="min-w-0 flex-1 truncate">{b}</span>
									{b === branchInfo.current && <Icon name="check" className="h-3 w-3 flex-shrink-0" />}
								</button>
							))}
						</>,
					)}
				</div>
			)}
			{onMemoryModeChange && <MemoryModeChip value={memoryMode} onChange={onMemoryModeChange} />}
			{connectorServers.length > 0 && (
				<ConnectorChip
					open={connectorsOpen}
					onToggle={() => setConnectorsOpen(v => !v)}
					anchorRef={connectorsAnchorRef}
					serverCount={connectorServers.length}
					chosenCount={connectorChosen}
					menu={renderConnectorsMenu(
						<ConnectorPanel
							snapshot={connectorSnapshot}
							loadFailed={connectorsLoadFailed}
							onToggleServer={name =>
								connectorSnapshot && setConnectorSelection(nextSelection(connectorSnapshot, name))
							}
							onToggleServers={names =>
								setConnectorSelection(names.length === connectorSnapshot?.servers.length ? null : names)
							}
							onSelectAll={() => setConnectorSelection([])}
							onUseAll={() => setConnectorSelection(null)}
						/>,
					)}
				/>
			)}
		</div>
	) : null;

	const heroBody = (
		<>
			<div className="relative z-10 flex w-full max-w-[720px] flex-col items-center gui-welcome-inner">
				{/* Workspace picker: dropdown list attached
				 * right above the input — current project, open folder, remote. */}
				<div className="gui-brand mb-2 flex items-center gap-2">
					<SlotHost
						rpc={uiSettingsRpc}
						slot={HERO_BRAND_MARK_SLOT}
						cwd={project ?? undefined}
						fallback={<BrandMark size={22} />}
					/>
					<BlurText text={t("settings.musepi")} className="text-[22px] font-bold" />
				</div>
				<p className="gui-welcome-greet pointer-events-none mb-4">
					<BlurText text={resolveWelcomeGreeting(welcomeGreeting, greeting(hour))} stepMs={38} />
				</p>
				{!focused && <WelcomeStatsCard rpc={uiSettingsRpc} scene="workbench" />}
				<div className="gui-welcome-dock">
					{/* 恢复引导卡（就绪态 P0）：模型未配置时在输入框上方提示，
					 * 一键跳引导的服务商配置步（musepi-open-onboarding detail.step，
					 * OnboardingOverlay 支持可选定位）。ready 时零渲染——就绪态是
					 * 引导不是门禁，专注模式下也不显示（输入优先）。 */}
					{modelMissing && !focused && (
						<div className="gui-welcome-setup mb-3" role="status">
							<div className="gui-welcome-setup-text">
								<span className="gui-welcome-setup-title">{t("general.setUpModelStart")}</span>
								<span className="gui-welcome-setup-desc">{t("general.connectProviderAdd.info")}</span>
							</div>
							<button
								type="button"
								className="gui-btn gui-btn-primary gui-welcome-setup-btn"
								onClick={() =>
									window.dispatchEvent(
										new CustomEvent("musepi-open-onboarding", { detail: { step: ONBOARDING_PROVIDER_STEP } }),
									)
								}
							>
								{t("general.addModel")}
							</button>
						</div>
					)}
					{/* M3.7a design 模式内联形态(v2 修订):类型 chip 排直接落在
					 * 工作区 chip 排上方一行,无弹层/无第二输入框。opendesign 铁律:
					 * composer 是创建页永久锚点——template chip 选中时输入框常驻,
					 * 模板 rail 落在 composer 下方(见 form 之后的 TemplateRail)。
					 * 进出场走 Reveal(高度 240ms + 淡出 160ms + 内层位移,
					 * gui-creation-reveal),收起的退场动画播完前保持挂载,
					 * 草稿/句柄不因收起丢失。 */}
					<Reveal open={designActive} className="gui-creation-reveal w-full">
						<CreationModeRow
							rpc={rpc}
							active={designActive}
							project={project ?? null}
							assetSlot={assetSlot}
							// 发送只在 designActive 时可达(§2.4 发送钩子由 composer
							// 的 designActive 分支调用),designSubmit 缺省时兜底 false。
							// 设计体系轴(M3.7b §3):选中体系的 id 在这里落进
							// projectMetadata——只在选中时覆盖 designSystemId 键,
							// 未选中保持 buildProjectMetadata 的 M3.1 占位(null)。
							onSubmit={(metadata, message) => {
								const withDesign = designStyle ? { ...metadata, designSystemId: designStyle } : metadata;
								return designSubmit ? designSubmit(withDesign, message) : Promise.resolve(false);
							}}
							onClose={() => onModeChange?.("work")}
							onStartFromChange={id => {
								setStartFrom(id);
								railRef.current?.setStartFrom(id);
							}}
							onStateChange={setRailState}
							onReady={handle => {
								railRef.current = handle;
							}}
						/>
					</Reveal>
					{/* Project target chips live inside the outer composer shell above the
					 * inner card so they sit between the concentric double borders. */}
					{/* composer 是创建页的永久锚点(opendesign 铁律):任何 chip
					 * 选中态下输入框都保持可见可用——template chip 选中时模板 rail
					 * 在 composer 下方展开(见 form 之后的 TemplateRail),输入框
					 * 不再被替换/卸载,草稿跨 chip 切换存活。 */}
					{/* Start-from picker (open-design StartFromPicker): which shape
					 *  this creation begins from. Sits directly above the input —
					 *  it is a decision made before writing, so it belongs with the
					 *  input rather than up among the type chips, where it read as a
					 *  layer squeezed between two chip rows. Hidden unless the
					 *  design mode is armed; choosing nothing is a decision too, and
					 *  that is the blank option inside this radio group. */}
					{designActive && rpc && railState ? (
						<div className="w-full px-0.5 pb-2">
							<StartFromPicker
								rpc={rpc}
								value={startFrom}
								onChange={setStartFrom}
								tab={templateTabForChip(railState.chip)}
							/>
						</div>
					) : null}
					<form ref={formRef} className="gui-welcome-form relative w-full" onSubmit={submit}>
						<ComposerFrame
							className="gui-welcome-input"
							hero
							heroActive={beamOn}
							frameOnly
							chatInput
							textLength={text.length}
							onEditTextAttachment={onEditPaste}
							shellHeader={projectChipsRow}
							petStage={
								showPets &&
								pet.enabled &&
								petStageConfig.enabled &&
								companionPlacementShowsComposer(pet.mode) ? (
									<MultiPetStage working={beamOn} petSize={44} />
								) : null
							}
							pet={
								showPets && pet.enabled && !petStageConfig.enabled && companionPlacementShowsComposer(pet.mode)
									? ({ hovered, hopping, reaction }) => (
											<CompanionArt
												mood={hopping ? "dragging" : hovered ? "hover" : "rest"}
												art={pet.art}
												size={48}
												hovering={hovered}
												dragging={hopping}
												gloss={pet.decor.gloss}
												accessory={pet.decor.accessory}
												body={pet.decor.body}
												bead={pet.decor.bead}
												beadSize={pet.decor.beadSize}
												interaction={reaction}
											/>
										)
									: null
							}
							attachments={attachments}
							voiceActive={
								dictation.phase === "recording" || dictation.phase === "transcribing"
									? dictation.phase
									: undefined
							}
							onVoiceHoldStart={() => {
								if (dictation.phase === "idle") void voiceSetup.onToggle();
							}}
							voiceDock={
								<VoiceOverlays dictation={dictation} modelKey={sttModelKey} dialog={voiceSetup.dialog} />
							}
							aboveRow={
								<SlotHost rpc={uiSettingsRpc} slot={COMPOSER_INPUT_DOCK_SLOT} cwd={project ?? undefined} />
							}
							{...attachmentChipActions({
								attachments,
								setAttachments,
								setText,
								editorRef: taRef,
								setSketch,
								openAddMenu: () => openAttachMenu.current?.(),
							})}
							footerLeft={
								<>
									<AttachMenu
										onReady={open => {
											openAttachMenu.current = open;
										}}
										goalMode={goalArmed}
										planMode={planArmed}
										guidedMode={guidedArmed}
										// Welcome toggles ARM the mode chip only — no popup
										// dialog, no session creation (the input keeps its
										// shape). The first sent message applies the mode
										// to the session it creates.
										onToggleGoal={() => setGoalArmed(v => !v)}
										onTogglePlan={() => setPlanArmed(v => !v)}
										// Guided goal needs a live session (the interview runs
										// Guided goal is ARMED here, not started: the row used to create
										// a session and fire the hidden interview kickoff immediately,
										// which read as "click = a message I did not write". The user
										// writes the objective and sends; that first prompt carries
										// guidedGoal so the daemon opens the interview from it.
										onGuidedGoal={() => {
											sfxFor("first");
											setGuidedArmed(true);
											setGoalArmed(false);
											setPlanArmed(false);
											requestAnimationFrame(() => taRef.current?.focus());
										}}
										onPickImages={files => void addFiles(files)}
										// Same entry set as the session composer: the empty
										// state is not a reduced product. File chips wait in
										// state until the session this prompt creates exists.
										onPickFiles={files => void addFiles(files)}
										onSketch={() => setSketch({ open: true, editId: null, initial: null, scene: null })}
										onCaptureScreen={openCapture}
										// Welcome = no session workspace: without rpc/cwd the
										//「＋」sub-pickers stay hidden (M2-2.6 spec), so only
										// the focus hand-back is wired here.
										onFocusComposer={() => taRef.current?.focus()}
										onInsert={token => insertComposerToken(taRef.current, token, setText)}
									/>
									{/* Focus mode sits between the attach menu and the model
									 * selector — between the attach menu and the model selector. */}
									{onToggleFocus && <FocusButton focused={focused ?? false} onPress={onToggleFocus} />}
									{externalEngine && externalEngine !== "native" ? (
										(externalModelSlot ?? (
											<span
												className="gui-mode-chip"
												data-hero-external-engine-model={externalEngine}
												title={t("agents.workbenchEngineManagedModel")}
											>
												{t("agents.workbenchEngineManagedModel")}
											</span>
										))
									) : (
										<ModelThinkingCapsule
											rpc={rpc}
											sessionId={null}
											presetModelId={presetModelId ?? modelId}
											thinkingLevel={thinking}
											thinkingConfigLevel={thinking}
											thinkingEfforts={thinkingEfforts}
											allowSetDefault
											onAddProvider={onAddProvider}
											onModelSelect={pick => {
												modelTouched.current = true;
												setModelId(pick);
											}}
											onSetThinking={v => {
												thinkingTouched.current = true;
												setThinking(v);
												try {
													if (v) localStorage.setItem("musepi-gui-welcome-thinking", v);
													else localStorage.removeItem("musepi-gui-welcome-thinking");
												} catch {
													// storage unavailable
												}
											}}
											orchestratorDraft={{
												armed: Boolean(prewalkArmed),
												targetLabel: prewalkTargetLabel,
												onToggle: next => setPrewalkArmed(next),
											}}
											agentPicker={{
												value: selectedAgentPreset,
												options: agentPresets,
												cwd: project ?? null,
												onSelect: nextId => handleAgentPresetChange(nextId),
											}}
										/>
									)}
									<AgentPresetChip
										rpc={rpc}
										value={selectedAgentPreset}
										options={agentPresets}
										cwd={project ?? null}
										onSelect={nextId => handleAgentPresetChange(nextId)}
									/>
									{/* Design style select (M3.7b §3, WorkBuddy footer-pill
									 * parity): the pick lands in the creation draft
									 * (designSystemId → projectMetadata), same source as
									 * the preview rail below the composer. */}
									{isDesignArmed && (
										<DesignStyleSelect
											systems={designSystems}
											selected={designStyle}
											onPick={pickDesignStyle}
										/>
									)}
									{/* Armed mode chips (plan/goal): shown IN the button row
									 * right of the thinking selector so the armed state is
									 * visible without opening the attach menu. */}
									{goalArmed && (
										<button
											type="button"
											className="gui-mode-chip gui-mode-chip--armed"
											title={t("general.nextMessageBecomesGoal")}
											onClick={() => setGoalArmed(false)}
										>
											<Icon name="target" className="h-3 w-3" />
											<span>{t("general.goal")}</span>
										</button>
									)}
									{planArmed && (
										<button
											type="button"
											className="gui-mode-chip gui-mode-chip--armed"
											title={t("general.planMode")}
											onClick={() => setPlanArmed(false)}
										>
											<Icon name="compass-3" className="h-3 w-3" />
											<span>{t("tools.plan")}</span>
										</button>
									)}
									{guidedArmed && (
										<button
											type="button"
											className="gui-mode-chip gui-mode-chip--armed"
											title={t("general.guidedGoalModeHint")}
											onClick={() => setGuidedArmed(false)}
										>
											<Icon name="chat-1" className="h-3 w-3" />
											<span>{t("general.guidedGoalMode")}</span>
										</button>
									)}
								</>
							}
							footerRight={
								<>
									{/* Approval mode — a global setting, so it works session-less. */}
									<ApprovalModeButton rpc={rpc} />
									{/* Unified subscription quota pill — keeps /usage quota accessible on
									 * the empty home composer before a session starts. */}
									{rpc && <QuotaPillButton rpc={rpc} />}
									{/* Mic: a state icon only. The clock, the level and the phase
									 * all live in the in-input dictation strip. */}
									<VoiceButton
										state={dictation.phase}
										disabled={!sttEnabled}
										onToggle={() => void voiceSetup.onToggle()}
									/>
									<button
										type="submit"
										ref={quotaAnchorRef}
										className="gui-send-btn"
										disabled={!canSend}
										aria-label={t("settings.sendMessage")}
									>
										<Icon name="send-plane" className="h-3.5 w-3.5" />
									</button>
								</>
							}
						>
							<div className="gui-welcome-ta-wrap flex items-start gap-1.5">
								{quotes.length > 0 && (
									<div className="gui-welcome-quotes">
										<QuoteCards
											contexts={quotes}
											onRemove={index => setQuotes(current => current.filter((_, i) => i !== index))}
											onChange={(index, context) =>
												setQuotes(current => current.map((item, i) => (i === index ? context : item)))
											}
										/>
									</div>
								)}
								{renderCompMenu(
									<CompletionMenus
										slashOpen={slashOpen}
										slashItems={slashFilter}
										slashIdx={slashIdx}
										onPickSlash={insertSlash}
										atOpen={atOpen}
										atEntries={atFilter}
										atIdx={atIdx}
										atQuery={atQuery}
										onPickAt={insertAt}
									/>,
								)}

								{editingPaste && (
									<LongPasteDialog
										lineCount={editingPaste.text.split(String.fromCharCode(10)).length}
										charCount={editingPaste.text.length}
										text={editingPaste.text}
										onSave={text => {
											saveEditedPaste({ id: editingPaste.id, text, attachments, setAttachments, rpc });
											setEditingPaste(null);
										}}
										onDismiss={() => setEditingPaste(null)}
									/>
								)}
								<SharedComposerEditorSlot
									editorRef={el => {
										taRef.current = el;
										compAnchorRef(el?.dom ?? null);
									}}
									value={text}
									variant="welcome"
									className="gui-composer-editor gui-composer-editor--welcome"
									focused={focused}
									autoFocus
									onPaste={intake.onPaste}
									onDragOver={intake.onDragOver}
									onDrop={intake.onDrop}
									onChange={intake.onChange}
									onKeyDown={e => {
										// IME composition: the confirming Enter commits the
										// candidate text — never submit while composing.
										if (e.isComposing || e.keyCode === 229) return;
										// Attachment keyboard flow (WeChat parity): Backspace/
										// Delete on an empty input removes the last image chip;
										// a select-all delete empties attachments too.
										if (e.key === "Backspace" || e.key === "Delete") {
											const ta = taRef.current;
											if (ta) {
												// Mention tokens are atoms: one key removes the whole
												// `@图片N` (and its trailing space); unresolved
												// `@名字` stays prose.
												if (ta.selectionStart === ta.selectionEnd) {
													const live = (name: string): boolean =>
														resolveMentionChip(name, attachments) !== null;
													const edit =
														e.key === "Backspace"
															? deleteMentionTokenBefore(ta.value, ta.selectionStart, live)
															: deleteMentionTokenAfter(ta.value, ta.selectionStart, live);
													if (edit) {
														e.preventDefault();
														setText(edit.next);
														const caret = edit.caret;
														requestAnimationFrame(() => taRef.current?.setSelectionRange(caret, caret));
														return;
													}
												}
												if (ta.value.length === 0 && attachments.length > 0) {
													e.preventDefault();
													setAttachments(prev => prev.slice(0, -1));
													return;
												}
												if (
													ta.selectionStart === 0 &&
													ta.selectionEnd === ta.value.length &&
													ta.value.length > 0
												) {
													clearAllRef.current = true;
												}
											}
										}
										const menus: {
											open: boolean;
											list: unknown[];
											idx: number;
											setIdx: (n: number) => void;
											insert: () => void;
										}[] = [
											{
												open: slashOpen,
												list: slashFilter,
												idx: slashIdx,
												setIdx: setSlashIdx,
												insert: () => slashFilter[slashIdx] && insertSlash(slashFilter[slashIdx]!.name),
											},
											{
												open: atOpen,
												list: atFilter,
												idx: atIdx,
												setIdx: setAtIdx,
												insert: () => atFilter[atIdx] && insertAt(atFilter[atIdx]!),
											},
										];
										for (const m of menus) {
											if (!m.open || m.list.length === 0) continue;
											if (e.key === "ArrowDown") {
												e.preventDefault();
												m.setIdx((m.idx + 1) % m.list.length);
												return;
											}
											if (e.key === "ArrowUp") {
												e.preventDefault();
												m.setIdx((m.idx - 1 + m.list.length) % m.list.length);
												return;
											}
											if (e.key === "Enter" || e.key === "Tab") {
												e.preventDefault();
												m.insert();
												return;
											}
											if (e.key === "Escape") {
												e.preventDefault();
												setSlashOpen(false);
												setAtOpen(false);
												return;
											}
										}
										if (e.key === "Enter" && !e.shiftKey) {
											e.preventDefault();
											submit(e as unknown as FormEvent<HTMLFormElement>);
										}
									}}
									placeholder={
										// Dictating means "speak": the state line says so, and a
										// "what you could type" hint under it competes with it.
										dictation.phase !== "idle"
											? ""
											: (placeholder ??
												composerPlaceholder({
													surface: "welcome",
													working: busy === true,
													attachmentCount: attachments.length,
													designPlaceholder:
														designActive && railState?.placeholder
															? railState.placeholder
															: isDesignArmed
																? t("composer.designEmptyPlaceholder")
																: null,
												}))
									}
									spellCheck={(() => {
										try {
											return localStorage.getItem("musepi-gui-chat-spellcheck") === "1";
										} catch {
											return false;
										}
									})()}
									marks={marks}
									resolveMention={resolveMention}
									onMentionClick={intake.onMentionClick}
								/>
							</div>
						</ComposerFrame>
					</form>
					{/* 模板 rail（template chip 的内容区，§3.4 机制不变）：composer
					 * 下方、设计体系 rail 上方内联展开（与 DesignSystemRail 同层
					 * 同构）。opendesign 铁律——composer 是创建页永久锚点，选中
					 * template chip 只展开本 rail，输入框纹丝不动；展开把下方内容
					 * 下推，不做位移动画。进出场走 Reveal（高度 240ms + 淡出 160ms
					 * + 内层位移，gui-creation-reveal），gui-motion-off /
					 * prefers-reduced-motion 归零；节点常驻，草稿不因切换丢失。 */}
					<Reveal open={designTemplate} className="gui-creation-reveal w-full">
						<TemplateRail
							rpc={rpc}
							active={designTemplate}
							// 点模板行 = 带模板快照建会话（createFromTemplate 语义不变）；
							// 设计体系轴（M3.7b §3）与 chip 排发送同源：选中体系的 id 在这里
							// 落进 projectMetadata，未选中不覆盖快照里的键。
							onCreate={metadata => {
								const withDesign = designStyle ? { ...metadata, designSystemId: designStyle } : metadata;
								return designSubmit ? designSubmit(withDesign) : Promise.resolve(false);
							}}
							// 创建成功 → mode chip 复位 work（与原 createFromTemplate 的
							// onClose 收尾一致）。
							onCreated={() => onModeChange?.("work")}
							onBusyChange={setTemplateBusy}
							// 「空白起步」等价路径：聚焦 composer，直接输入发送即可建会话。
							onBlankStart={() => taRef.current?.focus()}
						/>
					</Reveal>
					{/* 设计体系预览 rail（M3.7b §3.3）：design armed 时落在 composer
					 * 下方——120×72 色卡+名称卡横排，选中与风格胶囊同源 state；
					 * 左右边缘羽化与入场 stagger 见 design-system-rail.tsx。 */}
					{isDesignArmed && (
						<DesignSystemRail systems={designSystems} selected={designStyle} onPick={pickDesignStyle} />
					)}
					{/* 素材策略行 + 「高级 ▸」折叠区（M3.7c §4）的 portal 插槽：composer
					 *  下方、设计体系 rail 之下（§2.2 信息架构最底行）。空容器，内容由
					 *  CreationModeRow 经 portal 渲染（草稿单一所有权在 chip 排侧）。 */}
					{designActive && (
						<div
							ref={setAssetSlot}
							className="gui-creation-assetslot w-full"
							data-testid="gui-creation-assetslot"
						/>
					)}
					{/* Static tip, or live prompt preview while hovering/focusing a suggestion chip. */}
					<p
						key={hoveredSuggestion ? "suggest-preview" : tipKey}
						className={`gui-tip mt-5 text-[13.5px] ${hoveredSuggestion ? "gui-tip--preview" : "text-[var(--color-text-faint)]"}`}
						title={hoveredSuggestion ?? undefined}
					>
						{hoveredSuggestion ?? t(tipKey).replace("{mod}", modLabel()).replace("⌘", modLabel())}
					</p>
					{/* Suggestion chips: click fills composer (auto-selecting any editable
					 * placeholder), Shift+Click / Cmd+Click sends immediately. */}
					<HeightMorph
						morphKey={`${interfaceLayout}:${showMore ? "open" : "closed"}:${activeSuggestions.length}`}
						className="gui-suggest-reveal mt-4"
						fade={false}
					>
						<div className="gui-suggest" data-suggestion-layout={interfaceLayout}>
							{visibleSuggestions.map((item, i) => {
								const extra = i >= collapsedCount;
								const chipCls = extra
									? "gui-suggest-chip gui-liquid-glass gui-suggest-chip--expand"
									: "gui-suggest-chip gui-liquid-glass";
								const ChipIcon = item.icon;
								const applied = text.trim() === item.prompt.trim();
								return (
									<button
										key={item.key}
										type="button"
										className={chipCls}
										style={extra ? chipDelay(i) : undefined}
										data-applied={applied ? "true" : undefined}
										data-suggestion-mode={interfaceLayout}
										title={`${item.prompt}\n${t("general.suggestionClickHint")}`}
										onPointerEnter={() => setHoveredSuggestion(item.prompt)}
										onPointerLeave={() => setHoveredSuggestion(cur => (cur === item.prompt ? null : cur))}
										onFocus={() => setHoveredSuggestion(item.prompt)}
										onBlur={() => setHoveredSuggestion(cur => (cur === item.prompt ? null : cur))}
										onClick={e => applySuggestion(item.prompt, e.shiftKey || e.metaKey || e.ctrlKey)}
									>
										<ChipIcon size={13} className="gui-suggest-chip-icon" aria-hidden="true" />
										{/* The blur-in rides the label: the pane must keep its
										 * backdrop sampling for the whole reveal. The label is
										 * named, never `> span`: the liquid-glass runtime
										 * inserts its warp layer as a <span> first child. */}
										<span className="gui-suggest-chip-label">{item.label}</span>
									</button>
								);
							})}
							{/* conversation.hero.options 座位槽：快捷选项行追加的 list 席位。 */}
							<SlotHost rpc={uiSettingsRpc} slot={HERO_OPTIONS_SLOT} cwd={project ?? undefined} />
							{showMore && (
								<button
									type="button"
									className="gui-suggest-chip gui-liquid-glass gui-suggest-chip--manage gui-suggest-chip--expand"
									style={chipDelay(visibleSuggestions.length)}
									onClick={() =>
										window.dispatchEvent(
											new CustomEvent("musepi-gui-open-settings-section", { detail: "suggestions" }),
										)
									}
								>
									<SlidersHorizontal size={13} className="gui-suggest-chip-icon" aria-hidden="true" />
									<span className="gui-suggest-chip-label">{t("general.customSupplement")}</span>
								</button>
							)}
							<button
								type="button"
								className="gui-suggest-chip gui-liquid-glass gui-suggest-chip--more"
								title={showMore ? t("general.collapseSuggestions") : t("general.moreSuggestions")}
								aria-label={showMore ? t("general.collapseSuggestions") : t("general.moreSuggestions")}
								aria-expanded={showMore}
								onClick={showMore ? collapseSuggestions : expandSuggestions}
							>
								<MorphIcon icon={showMore ? XIcon : PlusIcon} size={13} spring="snappy" />
							</button>
						</div>
					</HeightMorph>
					{/* Real-time reminders (kimi 实时提醒 parity): background-working
					 * sessions (进行中) + completed-but-unread ones below the empty
					 * composer; click opens the session, 一键已读 clears unread. */}
					{reminders && reminders.length > 0 && (
						<RemindersPanel
							reminders={reminders}
							onSelect={onSelectReminder ?? (() => {})}
							onMarkAllRead={onMarkAllRead ?? (() => {})}
						/>
					)}
				</div>
			</div>
		</>
	);
	return (
		/* Scene content only — the surrounding rounded surface belongs to
		 * ChatView, which renders both the welcome and in-session scenes
		 * inside one container. Focus mode (⌘⇧E) expands the composer to
		 * fill the surface: brand/greeting/tips hide
		 * and the input grows. */
		<>
			{renderQuotaMenu(
				<div className="gui-quota-panel" role="dialog" aria-label={t("general.subscriptionUsage")}>
					<button
						type="button"
						className="gui-quota-close"
						onClick={() => {
							setUsagePanel(s => ({ ...s, open: false }));
							setContextNote(false);
						}}
						aria-label={t("settings.close")}
					>
						<Icon name="close" className="h-3.5 w-3.5" />
					</button>
					{contextNote ? (
						<>
							<div className="gui-quota-title">{t("general.contextUsage")}</div>
							<div className="gui-quota-note">{t("general.contextUsageUnavailable")}</div>
						</>
					) : usagePanel.loading ? (
						<>
							<div className="gui-quota-title">{t("general.subscriptionUsage")}</div>
							<div className="gui-quota-note">…</div>
						</>
					) : usagePanel.data &&
					  (usagePanel.data.reports.length > 0 ||
							usagePanel.data.unreportedAccounts.length > 0 ||
							usagePanel.data.disabledCredentials.length > 0 ||
							usagePanel.data.reloginDeadlines.length > 0) ? (
						<>
							<div className="gui-quota-title">
								{t("general.subscriptionUsage")}
								{usagePanel.data.fetchedAt
									? ` · ${t("general.usageAgoWithTime", { time: fmtQuotaDuration(Date.now() - usagePanel.data.fetchedAt) })}`
									: null}
							</div>
							<div className="gui-usage-reports">
								{(() => {
									const data = usagePanel.data!;
									const providers = [
										...new Set([
											...data.reports.map(report => report.provider),
											...data.unreportedAccounts.map(account => account.provider),
											...data.disabledCredentials.map(credential => credential.provider),
											...data.reloginDeadlines.map(deadline => deadline.provider),
										]),
									];
									return providers.map(provider => {
										const reports = data.reports.filter(report => report.provider === provider);
										return (
											<Fragment key={provider}>
												{reports.length > 0 && (
													<UsageProviderSection reports={reports} activeAccount={data.activeAccount} />
												)}
												<UsageGapLines provider={provider} data={data} />
											</Fragment>
										);
									});
								})()}
							</div>
						</>
					) : (
						<>
							<div className="gui-quota-title">{t("general.subscriptionUsage")}</div>
							<div className="gui-quota-note">{t("general.noSubscriptionUsageReported")}</div>
						</>
					)}
				</div>,
			)}
			<div
				className="gui-welcome relative flex h-full flex-1 flex-col items-center justify-center overflow-hidden px-8"
				data-focused={focused ? "1" : undefined}
				data-home-wallpaper={pluginHomeWallpaperLoaded ? "1" : undefined}
				data-interface-layout={interfaceLayout}
			>
				<ThemeWallpaperLayer surface="home" onPluginHomeLoadedChange={setPluginHomeWallpaperLoaded} />
				<SlotHost
					rpc={rpc}
					slot={HERO_FRAME_SLOT}
					cwd={project ?? undefined}
					fallback={
						<>
							<WelcomeBackdrop />
							{heroBody}
						</>
					}
				>
					{heroBody}
				</SlotHost>
			</div>
			{sketch.open && (
				<SketchPad
					initialImage={sketch.initial}
					initialScene={sketch.scene}
					onClose={() => setSketch({ open: false, editId: null, initial: null, scene: null })}
					onDone={onSketchDone}
				/>
			)}
			<ScreenshotEditorDialog
				open={shotSrc !== null}
				src={shotSrc}
				onConfirm={dataUrl => {
					setShotSrc(null);
					void addFiles([dataUrlToFile(dataUrl, "screenshot.png")]);
				}}
				onCancel={() => setShotSrc(null)}
			/>
		</>
	);
}
