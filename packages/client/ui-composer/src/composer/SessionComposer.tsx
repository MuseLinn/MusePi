import type { RpcClient } from "@musepi/client-core";
import {
	composerPlaceholder,
	dismissActivePanelContext,
	getActivePanelChipInfo,
	getActivePanelContextSnapshot,
	restoreActivePanelContext,
	subscribeActivePanelFocus,
	tLoose,
} from "@musepi/client-core";
import { ANNOTATION_ATTACH_EVENT, type AnnotationAttachDetail } from "@musepi/client-core/src/annotation/index";
import { t } from "@musepi/client-core/src/i18n/index.js";
import { isPhotoAvatar, useBotPhotos } from "@musepi/client-core/src/lib/bot-photo";
import {
	formatSideQuestionRefsContext,
	SIDE_QUESTION_INSERT_REF_EVENT,
	type SideQuestionRefPayload,
} from "@musepi/client-core/src/lib/btw-store";
import {
	type CompanionMood,
	companionPlacementShowsComposer,
	type CompanionState,
} from "@musepi/client-core/src/lib/companion";
import type { ComposerAttachRef } from "@musepi/client-core/src/lib/composer-attach";
import { ComposerFrame } from "@musepi/client-core/src/lib/composer-frame";
import { isContextCommand } from "@musepi/client-core/src/lib/context-command";
import { type CorrectionSuggestion, suggestCorrection } from "@musepi/client-core/src/lib/dictation-postprocess";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import { normalizeQueueSnapshot, type QueueGroup, type QueueSnapshot } from "@musepi/client-core/src/lib/message-queue";
import { openFileInPanel } from "@musepi/client-core/src/lib/open-file-panel";
import {
	clearPromptSuggestion,
	getPromptSuggestion,
	subscribePromptSuggestions,
	visiblePromptSuggestion,
} from "@musepi/client-core/src/lib/prompt-suggestion";
import { captureSendFlight } from "@musepi/client-core/src/lib/send-flight";
import { createSendCorrelation } from "@musepi/client-core/src/lib/send-identity";
import type { SessionUsageSnapshot } from "@musepi/client-core/src/lib/session-usage-types";
import { sfxFor } from "@musepi/client-core/src/lib/sfx";
import type { SketchScene } from "@musepi/client-core/src/lib/sketch-scene";
import { useSlotComponents } from "@musepi/client-core/src/lib/slot-registry";
import { isAutoresearchCommand, isDebugCommand, isUsageCommand } from "@musepi/client-core/src/lib/usage-command";
import { STT_SUBMIT_TRIGGERS, type SttSubmitTrigger } from "@musepi/client-core/src/lib/voice";
import {
	composeDisplayContextPrompt,
	type DisplayContext,
	type MessageDisplayContext,
	messageDisplayContext,
	normalizeDisplayContexts,
} from "@musepi/client-core/src/messages/display-context";
import {
	COMPOSER_ACTIVITY_SLOT,
	COMPOSER_ATTACHMENTS_SLOT,
	COMPOSER_DOCK_SLOT,
	COMPOSER_FOR_SLOT,
	COMPOSER_INPUT_DOCK_SLOT,
	COMPOSER_LEFT_SLOT,
	COMPOSER_MODEL_SLOT,
	COMPOSER_OVERLAY_SLOT,
	COMPOSER_PERMISSION_SLOT,
	COMPOSER_PLAN_SLOT,
	COMPOSER_REQUEST_DRAFT_SLOT,
	COMPOSER_RIGHT_SLOT,
} from "@musepi/client-ui-composer/client";
import {
	EnhanceButton,
	type EnhanceState,
	FocusButton,
	RetryButton,
	SendOrStopButton,
	VoiceButton,
	VoiceCallBar,
} from "@musepi/client-ui-composer/src/composer/action-buttons";
import { CompactionStatusLine } from "@musepi/client-ui-composer/src/composer/agent-status-line";
import { ApprovalModeButton } from "@musepi/client-ui-composer/src/composer/approval-mode-button";
import { AttachMenu } from "@musepi/client-ui-composer/src/composer/AttachMenu";
import { AutoresearchPanel } from "@musepi/client-ui-composer/src/composer/AutoresearchPanel";
import { attachmentChipActions } from "@musepi/client-ui-composer/src/composer/chip-actions";
import { CompanionArt, SubagentMiniPets, useCompanionArt } from "@musepi/client-ui-composer/src/composer/CompanionArt";
import { CompletionMenus, SlashNotice } from "@musepi/client-ui-composer/src/composer/completion-menus";
import { autosize } from "@musepi/client-ui-composer/src/composer/composer-autosize";
import { ContextUsageCard } from "@musepi/client-ui-composer/src/composer/context-dialog";
import {
	ContextRing,
	fetchUsageQuotaView,
	type UsageQuotaView,
} from "@musepi/client-ui-composer/src/composer/ContextRing";
import { DebugToolsPanel } from "@musepi/client-ui-composer/src/composer/DebugToolsPanel";
import { DesignStyleSelect } from "@musepi/client-ui-composer/src/composer/design-styles";
import {
	type DictationSurfaceKind,
	registerDictationSurface,
	reportDictationSnapshot,
} from "@musepi/client-ui-composer/src/composer/dictation-surface";
import { insertComposerToken } from "@musepi/client-ui-composer/src/composer/insert-token";
import { LargeTextPasteGesture } from "@musepi/client-ui-composer/src/composer/large-text-paste";
import { LongPasteDialog } from "@musepi/client-ui-composer/src/composer/long-paste-dialog";
import { MagicKeywordTip } from "@musepi/client-ui-composer/src/composer/magic-keyword-tip";
import {
	deleteMentionTokenAfter,
	deleteMentionTokenBefore,
	expandMentionTokens,
	mentionReferenceContexts,
	resolveMentionChip,
} from "@musepi/client-ui-composer/src/composer/mention-token";
import { PlanChip } from "@musepi/client-ui-composer/src/composer/mode-chips";
import { useAgentPresets } from "@musepi/client-ui-composer/src/composer/ModelSelector";
import { AgentPresetChip, ModelThinkingCapsule } from "@musepi/client-ui-composer/src/composer/ModelThinkingCapsule";
import { MultiPetStage, usePetStageConfig } from "@musepi/client-ui-composer/src/composer/MultiPetStage";
import { PlanPanel } from "@musepi/client-ui-composer/src/composer/plan-panel";
import { QueuePanel } from "@musepi/client-ui-composer/src/composer/queue-panel";
import { QuotaPillButton } from "@musepi/client-ui-composer/src/composer/QuotaDisplay";
import { QuoteCards } from "@musepi/client-ui-composer/src/composer/quote-cards";
import { ScreenshotEditorDialog } from "@musepi/client-ui-composer/src/composer/ScreenshotEditorDialog";
import { withComposerReferences } from "@musepi/client-ui-composer/src/composer/session-references";
import { SharedComposerEditorSlot } from "@musepi/client-ui-composer/src/composer/shared-editor-host";
import { SketchPad } from "@musepi/client-ui-composer/src/composer/SketchPad";
import { SlashCommandTip } from "@musepi/client-ui-composer/src/composer/slash-command-tip";
import { SwarmChip } from "@musepi/client-ui-composer/src/composer/status-chips";
import { type ComposerSendPayload, useComposerSurface } from "@musepi/client-ui-composer/src/composer/surface";
import { SwarmCardPreview } from "@musepi/client-ui-composer/src/composer/swarm-card-preview";
import type {
	UsageActiveAccountView,
	UsageDisabledCredentialView,
	UsageReloginDeadlineView,
	UsageReportsData,
	UsageReportView,
	UsageUnreportedAccountView,
} from "@musepi/client-ui-composer/src/composer/usage-panel";
import { UsagePanelCard } from "@musepi/client-ui-composer/src/composer/usage-panel";
import {
	attachmentFileChips,
	attachmentImageParts,
	attachmentsFromWireImages,
	attachmentVideoSelection,
	dataUrlToFile,
	markSketchChip,
	nextSketchFileName,
	uploadAttachmentFiles,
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
import { useDraftPersistence } from "@musepi/client-ui-composer/src/composer/use-draft-persistence";
import { useInputHistory } from "@musepi/client-ui-composer/src/composer/use-input-history";
import {
	attachPaste,
	isLongPastedText,
	saveEditedPaste,
	useLongTextPaste,
} from "@musepi/client-ui-composer/src/composer/use-long-text-paste";
import { useModes } from "@musepi/client-ui-composer/src/composer/use-modes";
import { useSessionDesignSystem } from "@musepi/client-ui-composer/src/composer/use-session-design-system";
import { VoiceOverlays } from "@musepi/client-ui-composer/src/composer/voice-overlays";
import { useVoiceSetupGate } from "@musepi/client-ui-composer/src/composer/voice-setup";
import { VoiceCallPanel } from "@musepi/client-ui-composer/src/composer/VoiceCallPanel";
import { eventMatches, HeightMorph, Icon, useFloatingMenu } from "@musepi/client-ui-primitives";
import { onSettingsChanged } from "@musepi/client-ui-settings-form";
import type { ModelRef } from "@musepi/pi-catalog/identity/ref";
import type {
	ContextUsageProjection,
	SessionEntry,
	SessionModeProjection,
	VoiceCallStateSnapshot,
} from "@musepi/pi-wire";
import { GitBranch, X } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

// Design style chips (设计稿 08) live in composer/design-styles.tsx —
// shared with the welcome empty-state composer (same chips, same
// brief-update protocol).

export type {
	UsageActiveAccountView,
	UsageAmountView,
	UsageDisabledCredentialView,
	UsageLimitView,
	UsageReloginDeadlineView,
	UsageReportsData,
	UsageReportView,
	UsageUnreportedAccountView,
} from "@musepi/client-ui-composer/src/composer/usage-panel";
export {
	fmtQuotaDuration,
	UsageGapLines,
	UsageProviderSection,
} from "@musepi/client-ui-composer/src/composer/usage-panel";

/** Renderer for composer input slots, injected by the host shell (its
 *  SlotComponentHost). Absent = every input slot renders nothing. */
export interface SlotHostProps {
	rpc: RpcClient | null;
	/** Resident shell daemon RPC owning compiled plugin slots (when `rpc` is wrapped or remote). */
	registryRpc?: RpcClient | null;
	slot: string;
	sessionId?: string | null;
	cwd?: string;
	children?: ReactNode;
	fallback?: ReactNode;
}

const NO_SLOT_HOST: ComponentType<SlotHostProps> = ({ children, fallback }) => <>{fallback ?? children}</>;

function countRunningSubagents(partialResult: unknown): number {
	if (!partialResult || typeof partialResult !== "object") return 0;
	const details = (partialResult as { details?: unknown }).details;
	if (!details || typeof details !== "object") return 0;
	const rec = details as { progress?: unknown; results?: unknown };
	if (Array.isArray(rec.results) && rec.results.length > 0) return 0;
	if (!Array.isArray(rec.progress)) return 0;
	let running = 0;
	for (const p of rec.progress) {
		if (!p || typeof p !== "object") continue;
		const status = (p as { status?: unknown }).status;
		if (status !== "completed" && status !== "failed" && status !== "aborted") running++;
	}
	return running;
}

export interface SessionComposerProps {
	/** The conversation can address other bots (a bot session or a room). A
	 *  workbench session cannot, so its "@" menu offers no bot group. */
	canMentionBots?: boolean;
	working: boolean;
	/** Host-computed context/usage projection; pushed per committed event. */
	contextUsage?: ContextUsageProjection | null;
	/** Goal/plan switches, pushed by the daemon's `sessionMode` projection. */
	sessionMode?: SessionModeProjection | null;
	/** Agent companion mood (伙伴) — derived by ChatView from the session
	 *  snapshot; the pet renders only when enabled + input mode. */
	companionMood?: CompanionMood;
	/** The 31-state session reading (companion.ts CompanionState). Carried alongside
	 *  `companionMood` rather than replacing it: the mood still selects the
	 *  spritesheet row and the CSS material class, the state selects the
	 *  face, the body motion and the effects layer. */
	companionState?: CompanionState | null;
	onSend(
		text: string,
		images?: { type: "image"; data: string; mimeType: string }[],
		deliverAs?: "prompt" | "steer" | "followUp" | "continue",
		displayContext?: MessageDisplayContext,
		videos?: { type: "video"; mimeType: string; url?: string; data?: string }[],
		/** Send identity minted by the host before the send (see
		 *  `ComposerSendPayload.correlation`). */
		correlation?: { clientId: string; clientRequestId: string },
	): void;
	onStop(): void;
	/** Open the right-panel background-jobs surface (host-owned tab). */
	onOpenBackgroundJobs?(): void;
	rpc: RpcClient;
	/** Resident shell daemon RPC owning compiled plugin slots (when `rpc` is wrapped or remote). */
	registryRpc?: RpcClient | null;
	sessionId: string;
	/** Input-slot renderer injected by the host shell (see SlotHostProps). */
	slotHost?: ComponentType<SlotHostProps>;
	/** Session workspace root — feeds "@" file/folder completion. */
	cwd?: string;
	/** Visible chat window (snapshot entries) — feeds the §5w stats row's
	 *  visible-window fold. The array identity changes on stream deltas; the
	 *  fold re-derives cheaply and the memoized row only re-renders when the
	 *  derived figures move. */
	entries?: readonly SessionEntry[];
	/** Render the model selector in the input row. On by default: a session
	 *  host with no agent info tab (the right-panel side session) gets its model
	 *  switch back that way; the active chat passes false because its capsule
	 *  opens `session.agent` instead, and its composer stays free of the chip.
	 *  The thinking segment renders only when the host supplies
	 *  {@link onSetThinking} — the side session does not. */
	keepModelChip?: boolean;
	/** Optional initial/fallback agent preset id for the active session. */
	agentPreset?: string | null;
	/** Which dictation surface this instance registers as for external
	 *  dictate requests (the pet quick bar). The main session composer is
	 *  the default; the right-panel side session registers as "side" so one
	 *  pet click can never toggle two dictations at once (the surface
	 *  registry dispatches to the single highest-priority surface — see
	 *  composer/dictation-surface). */
	dictateSurfaceKind?: Extract<DictationSurfaceKind, "session" | "side">;
	/** Chip props — read only while {@link keepModelChip} is set. */
	thinkingLevel?: string | null;
	/** Configured selector state (auto vs pinned) — menu highlight; the chip
	 *  label shows the resolved effort. */
	thinkingConfigLevel?: string | null;
	/** Model's top supported effort — rendered rungs above it are capped. */
	thinkingCeiling?: string | null;
	/** Model's real efforts, lowest first. */
	thinkingEfforts?: readonly string[] | null;
	onSetThinking?(level: string | null): void;
	onModelChange?(pick: ModelRef): void;
	onAddProvider?(): void;
	presetModelId?: string | null;
	/** Whether this lane shows its compaction (the "compacting context" status
	 *  line). A bot conversation hides it — the rewrite stays unnoticeable —
	 *  while the workbench keeps the cancel affordance. Defaults to true. */
	showsCompactionMarks?: boolean;
	/** Staged quote and annotation contexts. Their model text is derived at send. */
	quotes: DisplayContext[];
	onQuotesChange(next: DisplayContext[]): void;
	/** User-message edit: load text into the composer. */
	/** Prompt restored for re-answer (Kimi undo parity): the text plus the
	 *  pictures that rode with it. */
	pendingEdit?: {
		text: string;
		images?: { type: "image"; data: string; mimeType: string }[];
		/** Explicit per-message intents (编辑并重发 / 重答 / 分叉) replace the
		 *  draft; tree-move backfills (撤回 / node switch) land only in an
		 *  empty draft — the TUI /tree rule. */
		replace?: boolean;
	} | null;
	onEditConsumed?(): void;
	/** welcome 空态(会话态不传)。 */
	welcome?: boolean;
	/** Focus mode (⌘⇧E): the composer fills the surface. */
	focused?: boolean;
	onToggleFocus?(): void;
	/** /btw 旁路提问 (TUI parity): intercept the slash command and hand the
	 *  question to the caller (ChatView shows BtwFloatingCard) instead of
	 *  sending it to the agent (whose btw is TUI-only). */
	onBtw?(question: string): void;
	/** Owning identity (bot or room) when this composer speaks in its current
	 *  part (drives the /new-part menu entry; null/absent = workbench). */
	botId?: string | null;
	/** /new-part (DS Bot parity): archive this part and continue in a fresh
	 *  one. Present only in a bot's current part; the caller owns the RPC
	 *  and the session switch. */
	onNewPart?(): void;
	/** Voice conversation mode (bot lane): present only where a voice surface
	 *  exists; the toggle renders beside the dictation mic. */
	voiceMode?: boolean;
	onToggleVoiceMode?(): void;
	/** Live voice-call state (bot lane): drives the call strip above the
	 *  composer so an open call never reads as silent dictation. */
	voiceCallState?: "listening" | "speaking";
	onEndVoiceCall?(): void;
	/** Live floating voice call snapshot (Workbench + Bot + Group). */
	voiceCall?: VoiceCallStateSnapshot | null;
	voiceCallCollapsed?: boolean;
	onToggleVoiceCallCollapse?(): void;
	onToggleVoiceCallMute?(): void;
	onToggleVoiceCallSpeakerMute?(): void;
	onOpenVoiceSettings?(): void;
	/** Live `task` tool running in this session (ChatView passes the last
	 *  active task tool's partialResult) — drives the temporary swarm status
	 *  chip above the input. Clicking the chip opens the frosted floating
	 *  member grid (avatar + progress). null → no chip. */
	activeTask?: { partialResult?: unknown } | null;
	/** Host for the floating member grid (agent trajectory drill-down). */
	swarmHost?: import("@musepi/client-core").ToolRenderHost;
	/** Chat drop-anchor handoff: the anchor stages OS files here. */
	attachApiRef?: ComposerAttachRef;
	/** Draft carried from the welcome skin (see `Composer`). */
	initialDraft?: string;
	carryDraft?: string;
	/** Chips staged on the welcome surface before the flip. */
	carryChips?: boolean;
	onDraftChange?(text: string): void;
	/** Attachment intake owned by the entry (see `Composer`). A direct mount
	 *  without it keeps its own state, so the skin stays self-contained. */
	attachmentsApi?: ReturnType<typeof useAttachments>;
	/** Suppress seasonal snow/frost overlays and the below-composer stats dock
	 *  (used in compact floating capsules / side panels). */
	hideDecorations?: boolean;
	/** Override pixel companion pet visibility independently of `hideDecorations`. */
	showPets?: boolean;
	/** Content rendered inside `.gui-composer-shell` right between the outer
	 *  capsule border and the inner `.gui-composer-frame` border. */
	shellHeader?: ReactNode;
}

type ComposerKeyEvent = globalThis.KeyboardEvent & { nativeEvent?: { isComposing?: boolean } };

function shouldSubmitOnEnter(e: ComposerKeyEvent, composing: boolean): boolean {
	if (e.key !== "Enter") return false;
	// IME composition: the confirming Enter must commit the candidate text,
	// not send the message. isComposing covers standard IMEs; keyCode 229 is
	// Safari's legacy marker (WebKit dispatches Enter after compositionend,
	// when isComposing is already false).
	if (composing || (e.nativeEvent?.isComposing ?? e.isComposing) || e.keyCode === 229) return false;
	if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return false;
	return true;
}

/**
 * Prompt-enhancement (aicss AI Agent Input parity): rewrites the draft
 * via the session's model through the ephemeral side channel (same
 * runEphemeralTurn path as selection→ask — no transcript/journal write).
 * Falls back to the original prompt when the daemon is unreachable or
 * the model returns empty, so the enhance button never destroys input.
 */
async function enhancePrompt(prompt: string, rpc: RpcClient | null, sessionId: string | null): Promise<string> {
	if (!rpc || !sessionId) return prompt;
	try {
		const res = await rpc.request<{ replyText?: string }>("session.ephemeralAsk", {
			sessionId,
			promptText: `你是一个提示词优化助手。请把下面的提示词改写得更清晰、具体、可执行，保留原意，只输出改写后的提示词本身，不要任何解释或前缀后缀：\n\n${prompt}`,
		});
		const out = res?.replyText?.trim();
		return out && out.length > 0 ? out : prompt;
	} catch {
		return prompt;
	}
}

export function SessionComposer({
	working,
	contextUsage = null,
	sessionMode = null,
	companionMood,
	companionState,
	onSend,
	onStop,
	rpc,
	sessionId,
	cwd,
	entries,
	quotes,
	onQuotesChange,
	pendingEdit,
	onEditConsumed,
	focused,
	onToggleFocus,
	onBtw,
	botId,
	onNewPart,
	activeTask,
	swarmHost,
	welcome,
	attachApiRef,
	initialDraft,
	carryDraft,
	carryChips,
	onDraftChange,
	attachmentsApi,
	keepModelChip = true,
	agentPreset,
	dictateSurfaceKind = "session",
	canMentionBots = false,
	thinkingLevel,
	thinkingConfigLevel,
	thinkingCeiling,
	thinkingEfforts,
	onSetThinking,
	onModelChange,
	onAddProvider,
	presetModelId,
	showsCompactionMarks = true,
	voiceMode,
	onToggleVoiceMode,
	voiceCallState,
	onEndVoiceCall,
	voiceCall,
	voiceCallCollapsed,
	onToggleVoiceCallCollapse,
	onToggleVoiceCallMute,
	onToggleVoiceCallSpeakerMute,
	onOpenVoiceSettings,
	registryRpc,
	slotHost,
	hideDecorations = false,
	showPets,
	shellHeader = null,
}: SessionComposerProps): ReactNode {
	const SlotHost = slotHost ?? NO_SLOT_HOST;
	const slotRegistryRpc = registryRpc ?? rpc;
	const petsAllowed = showPets ?? !hideDecorations;
	const pet = useCompanionArt();
	const petStageConfig = usePetStageConfig();
	// composer 座位槽(dock / left / right):
	// dock = 输入卡下方的整行(读数类内容,居中);left/right = 底部工具栏两端。
	// list 语义 —— 扩展声明 conversation.composer.dock/left/right 槽位即注入组件。
	const composerDockItems = useSlotComponents(slotRegistryRpc, COMPOSER_DOCK_SLOT);
	const composerLeftItems = useSlotComponents(slotRegistryRpc, COMPOSER_LEFT_SLOT);
	const [text, setText] = useState(initialDraft ?? "");
	// Report every change up to the entry so a mode flip keeps the draft.
	useEffect(() => {
		onDraftChange?.(text);
	}, [text, onDraftChange]);
	// Element picker (browser tool) inserts picked-page text into the draft.
	useEffect(() => {
		const onInsert = (e: Event): void => {
			const detail = (e as CustomEvent<{ text?: string }>).detail;
			const insertion = detail?.text;
			if (!insertion) return;
			setText(prev => (prev.length === 0 ? insertion : `${prev}\n${insertion}`));
		};
		window.addEventListener("musepi-gui-insert-text", onInsert);
		return () => window.removeEventListener("musepi-gui-insert-text", onInsert);
	}, []);
	// Side-question reply references inserted as removable structured chips.
	const [sideQuestionRefs, setSideQuestionRefs] = useState<Array<SideQuestionRefPayload & { key: string }>>([]);
	useEffect(() => {
		setSideQuestionRefs([]);
	}, [sessionId]);
	useEffect(() => {
		const onInsertSideRef = (e: Event): void => {
			const detail = (e as CustomEvent<SideQuestionRefPayload>).detail;
			if (!detail || typeof detail.fullAnswer !== "string" || !detail.fullAnswer.trim()) return;
			if (detail.sessionId && sessionId && detail.sessionId !== sessionId) return;
			setSideQuestionRefs(prev => {
				if (
					prev.some(
						item =>
							item.threadId === detail.threadId &&
							item.question === detail.question &&
							item.fullAnswer === detail.fullAnswer,
					)
				) {
					return prev;
				}
				return [...prev, { ...detail, key: `${detail.threadId}:${Date.now()}:${prev.length}` }];
			});
			taRef.current?.focus();
		};
		window.addEventListener(SIDE_QUESTION_INSERT_REF_EVENT, onInsertSideRef);
		return () => window.removeEventListener(SIDE_QUESTION_INSERT_REF_EVENT, onInsertSideRef);
	}, [sessionId]);
	const [enhance, setEnhance] = useState<EnhanceState>("idle");
	// Correction learning: where the last dictation landed in the draft.
	// On send, a single-span user edit inside that span becomes a
	// suggested word-replacement pair (see dictation-postprocess).
	const dictationAnchorRef = useRef<{ prefix: string; finalText: string } | null>(null);
	const [correctionSuggestion, setCorrectionSuggestion] = useState<CorrectionSuggestion | null>(null);
	// Image paste/drop attachments (extracted: composer/use-attachments).
	// The entry owns the intake in the app; a direct mount (tests, alternate
	// hosts) keeps its own so this component never requires the entry.
	const surface = useComposerSurface();
	// One send contract (ADR 0004). The positional handler stays for direct
	// mounts; through the entry the payload is mode-independent.
	const dispatchSend = (value: string, payload: ComposerSendPayload = {}) => {
		const anchor = dictationAnchorRef.current;
		dictationAnchorRef.current = null;
		if (anchor && value.startsWith(anchor.prefix)) {
			const suggestion = suggestCorrection(anchor.finalText, value.slice(anchor.prefix.length));
			if (suggestion) setCorrectionSuggestion(suggestion);
		}
		captureSendFlight(taRef.current?.dom?.closest(".gui-composer-shell, .gui-composer-frame"), value, {
			scopeKey: sessionId ?? null,
			images: payload.images?.map(part => `data:${part.mimeType};base64,${part.data}`),
		});
		return surface?.send
			? surface.send(value, payload)
			: onSend(
					value,
					payload.images,
					payload.deliverAs,
					payload.displayContext as never,
					payload.videos,
					payload.correlation,
				);
	};
	const addCorrectionPair = (): void => {
		if (!correctionSuggestion || !rpc) return;
		const pair = `${correctionSuggestion.from} => ${correctionSuggestion.to}`;
		const lines = wordReplacements
			.split(/\r?\n/)
			.map(line => line.trim())
			.filter(Boolean);
		if (!lines.includes(pair)) {
			const next = [...lines, pair].join("\n");
			setWordReplacements(next);
			void rpc.request("settings.set", { key: "stt.wordReplacements", value: next }).catch(() => {});
		}
		setCorrectionSuggestion(null);
	};
	const localIntake = useAttachments(rpc);
	const { attachments, setAttachments, addFiles, onPaste } = surface?.intake ?? attachmentsApi ?? localIntake;
	// Annotation screenshots use the ordinary attachment pipeline; their text
	// stays in display context until send.
	const addFilesRef = useRef(addFiles);
	addFilesRef.current = addFiles;
	const quotesRef = useRef(quotes);
	quotesRef.current = quotes;
	// Publish the intake to the chat-level drop anchor. The published object is
	// stable for the mount and always calls this composer's latest `addFiles`.
	useEffect(() => {
		if (!attachApiRef) return;
		const api = {
			addFiles: (files: File[]) => addFilesRef.current(files),
		};
		attachApiRef.current = api;
		return () => {
			if (attachApiRef.current === api) attachApiRef.current = null;
		};
	}, [attachApiRef]);
	useEffect(() => {
		const onAttach = (e: Event): void => {
			const detail = (e as CustomEvent<AnnotationAttachDetail>).detail;
			if (!detail?.displayContext) return;
			onQuotesChange([...quotesRef.current, detail.displayContext]);
			if (detail.image) void addFilesRef.current([detail.image]);
		};
		window.addEventListener(ANNOTATION_ATTACH_EVENT, onAttach);
		return () => window.removeEventListener(ANNOTATION_ATTACH_EVENT, onAttach);
	}, [onQuotesChange]);
	// SketchPad (Codex 绘画 parity): open from the attach menu, from clicking
	// a sketch chip (re-edit), or from an image lightbox's edit button
	// (musepi-gui-sketch-open, wired by ChatView). editId targets an existing
	// chip — finishing replaces it in place instead of adding a new one.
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
	useEffect(() => {
		const onOpen = (e: Event): void => {
			const detail = (e as CustomEvent<{ dataUrl?: string }>).detail;
			const dataUrl = detail?.dataUrl;
			if (typeof dataUrl !== "string" || dataUrl.length === 0) return;
			// A lightbox image carries no scene: the board mounts the picture
			// itself, and finishing mints a chip (with a scene of its own).
			setSketch({ open: true, editId: null, initial: dataUrl, scene: null });
		};
		window.addEventListener("musepi-gui-sketch-open", onOpen);
		return () => window.removeEventListener("musepi-gui-sketch-open", onOpen);
	}, []);
	const closeSketch = useCallback((): void => {
		setSketch(prev => ({ open: false, editId: null, initial: null, scene: null }));
	}, []);

	const [shotSrc, setShotSrc] = useState<string | null>(null);
	// 截屏 ("+" 菜单 / ⇧⌘S): grab the primary display through
	// the main process, then open the annotate board ON the shot — the flow
	// is capture → markup → chip, so a bare "paste my screen" never lands.
	// Both the menu item and the shortcut registry dispatch the same event.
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
	const onSketchDone = useCallback(
		(dataUrl: string, scene: SketchScene): void => {
			const editId = sketch.editId;
			closeSketch();
			if (editId !== null) {
				// Re-edit: swap the chip's pixels in place (position, size and
				// the rest of the draft survive). `sketch` must survive the
				// spread too, or the chip stops reopening the board after the
				// first re-edit — this branch is reached precisely because the
				// chip carries the flag. `sketchScene` is replaced with the
				// board's current strokes, so the NEXT click still reopens the
				// objects rather than a raster of everything drawn so far.
				setAttachments(prev =>
					prev.map(a =>
						a.id === editId
							? {
									...a,
									dataUrl,
									mimeType: dataUrl.slice(5, dataUrl.indexOf(";")) || a.mimeType,
									size: Math.round((dataUrl.length - dataUrl.indexOf(",")) * 0.75),
									sketch: true,
									sketchScene: scene,
								}
							: a,
					),
				);
				return;
			}
			// Board-drawn chips are identified by NAME (see nextSketchFileName):
			// the name has to be unique per finish, and `sketch-` alone is not.
			const fileName = nextSketchFileName();
			void (async () => {
				await addFiles([dataUrlToFile(dataUrl, fileName)]);
				// Mark the fresh chip so clicking it reopens the board, and
				// hang the scene on it — that is what turns the click into
				// "keep editing A0" instead of "paste A1 as a picture".
				// This must run AFTER addFiles settles: addFiles awaits the
				// daemon settings read before appending, and marking first
				// meant mapping the pre-add (empty) array — the flag was
				// dropped and the chip fell back to the plain image preview
				// ("clicking it just previews the picture").
				setAttachments(prev => markSketchChip(prev, fileName, scene));
			})();
		},
		[sketch.editId, closeSketch, setAttachments, addFiles],
	);
	const { requestPaste } = useLongTextPaste(text => {
		attachPaste({ text, addFiles, setAttachments });
	});
	const [editingPaste, setEditingPaste] = useState<{ id: number; text: string } | null>(null);
	const onEditPaste = (id: number): void => {
		const a = attachments.find(x => x.id === id);
		if (a?.editText !== undefined) setEditingPaste({ id, text: a.editText });
	};
	// The large-paste gesture: the first big paste lands inline, a second
	// identical one inside the window turns it into an attachment. It lives for
	// the composer's lifetime, and the pending long-paste dialog is the
	// explicit version of the same choice.
	const largePasteGesture = useRef(new LargeTextPasteGesture()).current;

	// Trailing "+" card in the attachment row (composer-frame): opens the
	// all-types picker directly, skipping the attach menu.
	const anyPickRef = useRef<HTMLInputElement | null>(null);

	// ── Completion machinery + draft persistence (extracted to
	// composer/use-completion + composer/use-draft-persistence): the
	// destructured names below match the inlined originals exactly, so
	// the rest of the body is untouched. ─────────────────────────────────
	const {
		taRef,
		slashOpen,
		setSlashOpen,
		slashIdx,
		setSlashIdx,
		slashFilter,
		slashCmds,
		onSlashInput,
		insertSlash,
		atOpen,
		setAtOpen,
		atIdx,
		setAtIdx,
		atFilter,
		atBots,
		atQuery,
		onAtInput,
		insertAt,
	} = useCompletion({ rpc, cwd, sessionId, setText, canMentionBots, botId });
	const photoBotIds = useMemo(() => atBots.filter(b => isPhotoAvatar(b.avatar)).map(b => b.id), [atBots]);
	const botPhotos = useBotPhotos(rpc, photoBotIds);
	const { marks, resolveMention } = useComposerMarks(text, attachments, rpc, atBots, botPhotos);
	useDraftPersistence({
		sessionId,
		rpc,
		text,
		setText,
		attachments,
		setAttachments,
		carryText: carryDraft,
		keepAttachments: carryChips,
	});
	const { history, historyIndex, browseHistory, setHistoryIndex, pushHistory } = useInputHistory(cwd);
	const [historyMotion, setHistoryMotion] = useState<{ dir: "up" | "down"; seq: number }>({ dir: "up", seq: 0 });
	const historyPreview =
		text.length === 0 && historyIndex !== null ? (history[history.length - 1 - historyIndex] ?? null) : null;
	const spellcheckEnabled = (): boolean => {
		try {
			return localStorage.getItem("musepi-gui-chat-spellcheck") === "1";
		} catch {
			return false;
		}
	};

	// ── Next-input candidate (`suggestion` envelope) ──────────────────────
	// The daemon predicts the user's next message after a turn completes; it
	// occupies this composer's placeholder only while the draft is empty. A
	// welcome composer is not a session's input, so it never shows one.
	const promptSuggestion = useSyncExternalStore(subscribePromptSuggestions, () =>
		sessionId ? getPromptSuggestion(sessionId) : null,
	);
	const panelContextSnapshot = useSyncExternalStore(
		subscribeActivePanelFocus,
		getActivePanelContextSnapshot,
		getActivePanelContextSnapshot,
	);
	const resolvedPanelChip = !welcome ? getActivePanelChipInfo(panelContextSnapshot.focus, sessionId) : null;
	const activePanelChip = !panelContextSnapshot.dismissed ? resolvedPanelChip : null;
	const dismissedPanelChip = panelContextSnapshot.dismissed ? resolvedPanelChip : null;
	const focusActivePanelTarget = useCallback((): void => {
		const focus = panelContextSnapshot.focus;
		if (!focus || typeof window === "undefined") return;
		if (focus.reviewPath) {
			window.dispatchEvent(new CustomEvent("musepi-open-review", { detail: { path: focus.reviewPath } }));
			return;
		}
		if (focus.filePath) {
			void openFileInPanel(focus.filePath, { line: focus.line });
			return;
		}
		if (focus.mcpAppKey) {
			window.dispatchEvent(new CustomEvent("musepi-open-mcp-app", { detail: { appKey: focus.mcpAppKey } }));
			return;
		}
		if (focus.url) {
			window.dispatchEvent(new CustomEvent("musepi-open-url", { detail: { url: focus.url } }));
		}
	}, [panelContextSnapshot.focus]);
	const shownSuggestion = visiblePromptSuggestion(promptSuggestion, {
		draftEmpty: text.length === 0,
		writable: !welcome,
		busy: working,
		blocked: false,
	});
	const acceptPromptSuggestion = useCallback(
		(value: string): void => {
			setText(value);
			requestAnimationFrame(() => {
				const ta = taRef.current;
				if (!ta) return;
				ta.focus();
				ta.setSelectionRange(value.length, value.length);
				autosize(ta);
			});
		},
		[taRef],
	);

	// ── Goal / plan mode + todo progress (TUI /goal /plan parity) ─────────
	// Extracted to composer/use-modes; destructured names match the
	// inlined originals exactly.
	const modeErrorRef = useRef<((mode: "plan" | "goal", err: unknown) => void) | null>(null);
	const { modes, setModes, goalArmed, setGoalArmed, toggleGoalMode, togglePlanMode, refreshModes } = useModes(
		rpc,
		sessionId,
		sessionMode,
		(mode, err) => modeErrorRef.current?.(mode, err),
	);
	const activeAgentPreset = modes?.agentPreset ?? agentPreset ?? null;
	const agentPresets = useAgentPresets(rpc, cwd ?? null, Boolean(rpc));
	// ── Design-session style select（M3.7b §3 生效链路）──────────────────
	// session.modes.agentPreset === "design" gates the row; the pick writes via
	// session.setDesignSystem RPC (null = 跟随既有/清除) and the initial
	// value hydrates from the session header's projectMetadata — the
	// brief-update-sentence path (设计稿 08) is retired: the daemon injects
	// the resolved system's promptSection on rebuild.
	const isDesignSession = activeAgentPreset === "design";
	const designSystems = useDesignSystems(rpc);
	const { designStyle, pickDesignStyle } = useSessionDesignSystem(rpc, sessionId, isDesignSession);

	// ── Context-window usage (usage ring) ─────────────────────────────────
	// Ring numbers come from the host `contextUsage` projection (pushed per
	// committed event). When a session opens or resumes before the projection
	// lands, a one-off `session.contextUsage` read seeds the ring so it never
	// disappears from the composer chrome; opening the popover refreshes the
	// full `/context` facets (thresholds, snapcompact, breakdown).
	const [usageDetails, setUsageDetails] = useState<SessionUsageSnapshot | null>(null);
	const loadUsageDetails = useCallback((): void => {
		if (!rpc || !sessionId) return;
		void rpc
			.request<SessionUsageSnapshot | null>("session.contextUsage", { sessionId })
			.then(usage => setUsageDetails(usage ?? null))
			.catch(() => {});
	}, [rpc, sessionId]);
	useEffect(() => {
		setUsageDetails(null);
		if (!rpc || !sessionId || contextUsage != null) return;
		loadUsageDetails();
	}, [rpc, sessionId, contextUsage == null, loadUsageDetails]);
	const handleRingOpen = useCallback(
		(open: boolean): void => {
			if (open) loadUsageDetails();
		},
		[loadUsageDetails],
	);
	const effectiveContextUsage = contextUsage ?? usageDetails;

	// ── Manual context compaction (TUI /compact parity) ────────────────────
	// The ring shows usage; this is the escape hatch when it fills up. The
	// engine gates preconditions itself (summarizer model present, context
	// big enough, not already compacting) and throws otherwise — surface
	// that via a transient error state instead of swallowing it.
	const [compactBusy, setCompactBusy] = useState(false);
	const [compactFailed, setCompactFailed] = useState(false);
	// Set by cancelCompaction: the in-flight session.compact RPC rejects
	// with CompactionCancelledError once the daemon aborts it — a
	// deliberate cancel must NOT flash the red "compaction failed" state.
	const compactCancelledRef = useRef(false);
	const compactContext = useCallback((): void => {
		if (!rpc || !sessionId) return;
		setCompactBusy(true);
		void rpc
			.request<{ summary: string; shortSummary: string | null; tokensBefore: number }>("session.compact", {
				sessionId,
			})
			.then(() => {
				refreshModes();
				loadUsageDetails();
			})
			.catch(() => {
				if (compactCancelledRef.current) return;
				setCompactFailed(true);
				window.setTimeout(() => setCompactFailed(false), 3000);
			})
			.finally(() => {
				compactCancelledRef.current = false;
				setCompactBusy(false);
			});
	}, [rpc, sessionId, refreshModes]);

	// ── Cancel compaction (TUI Esc parity) ────────────────────────────────
	// The daemon's session.abort routes into AgentSession.abort →
	// abortCompaction (the same path the TUI Esc uses), so the stop
	// button on the compaction status line cancels BOTH a manual
	// compactContext run and a daemon auto-compaction. No confirm —
	// aborting is cheap and the action can be re-triggered.
	const cancelCompaction = useCallback((): void => {
		if (!rpc || !sessionId) return;
		compactCancelledRef.current = true;
		void rpc.request("session.abort", { sessionId }).catch(() => {});
	}, [rpc, sessionId]);
	/** Compaction in flight: manual RPC pending OR daemon reports it (auto). */
	const compacting = compactBusy || modes?.isCompacting === true;

	// ── Auto-compaction threshold (percent of the context window) ─────────
	// The context popover writes the layer that actually governs this
	// session: its per-model percentage entry when one is in force,
	// otherwise the global percent. A fixed token trigger (`fN` /
	// compaction.thresholdTokens) is replaced explicitly, never silently.
	const [thresholdBusy, setThresholdBusy] = useState(false);
	const [thresholdError, setThresholdError] = useState<string | null>(null);
	const thresholdScope = usageDetails?.thresholdScope ?? null;
	const thresholdModelKey = usageDetails?.thresholdModelKey ?? null;

	const readModelThresholds = useCallback(async (): Promise<Record<string, number | string | null>> => {
		if (!rpc) return {};
		const values = await rpc.request<Record<string, unknown>>("settings.get", {
			keys: ["compaction.modelThresholds"],
		});
		const raw = values?.["compaction.modelThresholds"];
		return raw && typeof raw === "object" && !Array.isArray(raw)
			? (raw as Record<string, number | string | null>)
			: {};
	}, [rpc]);

	const runThresholdWrite = useCallback(
		(write: (rpc: RpcClient) => Promise<unknown>): void => {
			if (!rpc) return;
			setThresholdBusy(true);
			setThresholdError(null);
			void write(rpc)
				.catch((failure: unknown) => {
					setThresholdError(failure instanceof Error ? failure.message : String(failure));
				})
				.finally(() => {
					setThresholdBusy(false);
					loadUsageDetails();
				});
		},
		[loadUsageDetails, rpc],
	);

	const writeThresholdPercent = useCallback(
		(percent: number): void => {
			runThresholdWrite(async client => {
				if (thresholdScope === "model" && thresholdModelKey) {
					const current = await readModelThresholds();
					await client.request("settings.set", {
						key: "compaction.modelThresholds",
						value: { ...current, [thresholdModelKey]: `${percent}%` },
					});
					return;
				}
				await client.request("settings.set", { key: "compaction.thresholdPercent", value: percent });
			});
		},
		[readModelThresholds, runThresholdWrite, thresholdModelKey, thresholdScope],
	);

	const resetThresholdPercent = useCallback((): void => {
		runThresholdWrite(async client => {
			if (thresholdScope === "model" && thresholdModelKey) {
				const current = await readModelThresholds();
				await client.request("settings.set", {
					key: "compaction.modelThresholds",
					value: { ...current, [thresholdModelKey]: null },
				});
				return;
			}
			await client.request("settings.set", { key: "compaction.thresholdPercent", value: -1 });
		});
	}, [readModelThresholds, runThresholdWrite, thresholdModelKey, thresholdScope]);

	const switchThresholdToPercent = useCallback(
		(percent: number): void => {
			runThresholdWrite(async client => {
				if (thresholdScope === "model" && thresholdModelKey) {
					const current = await readModelThresholds();
					await client.request("settings.set", {
						key: "compaction.modelThresholds",
						value: { ...current, [thresholdModelKey]: `${percent}%` },
					});
					return;
				}
				await client.request("settings.set", { key: "compaction.thresholdTokens", value: -1 });
				await client.request("settings.set", { key: "compaction.thresholdPercent", value: percent });
			});
		},
		[readModelThresholds, runThresholdWrite, thresholdModelKey, thresholdScope],
	);

	// ── Provider subscription quota (TUI /usage parity) ───────────────────
	// Fetched lazily by the ContextRing popover (hover/click) via the shared
	// normalizer in ContextRing.tsx.
	const fetchUsageQuota = useCallback(async (): Promise<UsageQuotaView | null> => {
		return fetchUsageQuotaView(rpc, sessionId);
	}, [rpc, sessionId]);

	// GUI-native /usage: typing /usage in the composer shows this quota
	// panel (structured RPC data) instead of sending the command to the
	// agent (whose reply is TUI panel ANSI text). Panel is transient —
	// dismiss with the × button or Escape.
	const [usagePanel, setUsagePanel] = useState<{
		open: boolean;
		loading: boolean;
		data: UsageReportsData | null;
	}>({
		open: false,
		loading: false,
		data: null,
	});
	// Full report shape from usage.reports (daemon passes the raw
	// @musepi/pi-ai UsageReport[] through) — the panel renders TUI /usage
	// parity, while the ContextRing popover keeps its compact fetchUsageQuota.
	const fetchUsageReports = useCallback(async (): Promise<UsageReportsData | null> => {
		if (!rpc || !sessionId) return null;
		try {
			const res = await rpc.request<{
				reports: UsageReportView[];
				activeAccount?: UsageActiveAccountView | null;
				unreportedAccounts?: UsageUnreportedAccountView[];
				disabledCredentials?: UsageDisabledCredentialView[];
				reloginDeadlines?: UsageReloginDeadlineView[];
			}>("usage.reports", { sessionId });
			if (!res || !Array.isArray(res.reports)) return null;
			return {
				reports: res.reports,
				activeAccount: res.activeAccount ?? null,
				unreportedAccounts: res.unreportedAccounts ?? [],
				disabledCredentials: res.disabledCredentials ?? [],
				reloginDeadlines: res.reloginDeadlines ?? [],
				fetchedAt: Date.now(),
			};
		} catch {
			return null;
		}
	}, [rpc, sessionId]);
	const [arPanel, setArPanel] = useState(false);
	const openArPanel = useCallback((): void => {
		setContextPanel(null);
		setArPanel(true);
	}, []);
	const closeArPanel = useCallback((): void => setArPanel(false), []);
	// GUI-native /debug: TUI /debug is a TUI-only interactive menu
	// (session.slashCommand reports it "tui-only") — the GUI intercepts it
	// and shows the same diagnostics actions as a panel (TUI selector parity).
	const [debugPanel, setDebugPanel] = useState(false);
	const openDebugPanel = useCallback((): void => {
		setContextPanel(null);
		setDebugPanel(true);
	}, []);
	const closeDebugPanel = useCallback((): void => setDebugPanel(false), []);
	const openUsagePanel = useCallback((): void => {
		setContextPanel(null);
		setUsagePanel({ open: true, loading: true, data: null });
		void fetchUsageReports().then(data => {
			setUsagePanel(s => (s.open ? { open: true, loading: false, data } : s));
		});
	}, [fetchUsageReports]);
	// Quota panel: a floating card above the composer (user direction —
	// query results belong near the input, not in a modal dialog). Portaled
	// + fixed like the todo/queue panels so the chat surface can't clip it.
	const { anchorRef: quotaAnchorRef, renderMenu: renderQuotaMenu } = useFloatingMenu(
		usagePanel.open,
		v => setUsagePanel(s => ({ ...s, open: v })),
		// NOTE: no className here — the outer gui-menu-popup container must
		// NOT carry the card styles (that would double-draw the rounded card:
		// outer shell + inner .gui-quota-panel dialog). Card styles live on
		// the inner div only.
		{ align: "right" },
	);
	const closeUsagePanel = useCallback((): void => {
		setUsagePanel(s => ({ ...s, open: false }));
	}, []);
	// GUI-native /context: categorized context-window dialog (TUI /context
	// panel parity). Fetched from session.contextUsage with the full
	// breakdown the daemon now attaches; centered dialog like /usage.
	const [contextPanel, setContextPanel] = useState<{
		open: boolean;
		loading: boolean;
		data: SessionUsageSnapshot | null;
	} | null>(null);
	// The open card follows the live projection for window/percent while keeping
	// the wider facets (breakdown, threshold) from the one-off details read.
	useEffect(() => {
		setContextPanel(s => {
			if (!s?.open) return s;
			if (!contextUsage && !usageDetails) return s;
			const data: SessionUsageSnapshot | null = usageDetails
				? {
						...usageDetails,
						tokens: contextUsage?.tokens ?? usageDetails.tokens,
						contextWindow: contextUsage?.contextWindow ?? usageDetails.contextWindow,
						percent: contextUsage?.percent ?? usageDetails.percent,
						model: contextUsage?.model ?? usageDetails.model,
					}
				: (contextUsage as SessionUsageSnapshot);
			return { open: true, loading: false, data };
		});
	}, [contextUsage, usageDetails]);
	const openContextPanel = useCallback((): void => {
		if (!rpc || !sessionId) {
			setContextPanel({ open: true, loading: false, data: null });
			return;
		}
		setUsagePanel(s => ({ ...s, open: false }));
		// Paint the cached read at once and revalidate through the shared entry;
		// the effect above advances it (or reports the failure).
		setContextPanel({ open: true, loading: contextUsage === null, data: contextUsage });
		loadUsageDetails();
	}, [rpc, sessionId, contextUsage, loadUsageDetails]);

	// Context dialog: same floating card (mutually exclusive with quota —
	// opening one closes the other).
	const { anchorRef: contextAnchorRef, renderMenu: renderContextMenu } = useFloatingMenu(
		contextPanel?.open ?? false,
		v => setContextPanel(s => (s ? { ...s, open: v } : s)),
		// NOTE: no className here — the outer gui-menu-popup container must
		// NOT carry the card styles (that would double-draw the rounded card:
		// outer shell + inner .gui-quota-panel dialog). Card styles live on
		// the inner div only.
		{ align: "right" },
	);

	// Plan review panel (TUI plan-approval overlay parity): anchored under
	// the plan chip — approve/refine/exit, plan file read-only.
	const [planOpen, setPlanOpen] = useState(false);
	const planAnchorRef = useRef<HTMLDivElement | null>(null);
	const { renderMenu: renderPlanMenu } = useFloatingMenu(planOpen, v => setPlanOpen(v), { align: "right" });

	useEffect(() => {
		if (!usagePanel.open && !contextPanel?.open && !planOpen) return;
		const onKey = (e: globalThis.KeyboardEvent): void => {
			if (e.key !== "Escape") return;
			// Claim the key (lib/escape-stop): an open popover owns Escape,
			// and unclaimed Escape interrupts the running turn.
			e.preventDefault();
			setUsagePanel(s => ({ ...s, open: false }));
			setContextPanel(s => (s ? { ...s, open: false } : s));
			setPlanOpen(false);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [usagePanel.open, contextPanel?.open, planOpen]);

	// ── Retry last failed turn (TUI /retry parity) ─────────────────────────
	// The engine decides whether there is anything to retry (no failed turn
	// → false); the button only surfaces the outcome.
	const [retryBusy, setRetryBusy] = useState(false);
	const [retryNone, setRetryNone] = useState(false);
	const retryLastTurn = useCallback((): void => {
		if (!rpc || !sessionId) return;
		setRetryBusy(true);
		void rpc
			.request<{ ok: boolean }>("session.retry", { sessionId })
			.then(res => {
				if (!res.ok) {
					setRetryNone(true);
					window.setTimeout(() => setRetryNone(false), 3000);
				}
			})
			.catch(() => {})
			.finally(() => setRetryBusy(false));
	}, [rpc, sessionId]);

	// Durable pending input remains visible even when the session is idle.
	const [queued, setQueued] = useState<QueueSnapshot | null>(null);
	const [queueOpen, setQueueOpen] = useState(true);
	// Busy-state plain-Enter behavior (settings.busyEnter):
	// "steer" (TUI default — insert into the running turn now) or "queue"
	// (follow-up, delivered after the turn yields). Cmd/Ctrl+Enter flips it.
	const [busyEnter, setBusyEnter] = useState<"steer" | "queue">("steer");
	// Magic-keyword enable flags (settings.magicKeywords.*) — the composer
	// tip only advertises keywords the user has turned on.
	const [magicKeywords, setMagicKeywords] = useState<{
		enabled: boolean;
		ultrathink: boolean;
		orchestrate: boolean;
		workflow: boolean;
	}>({ enabled: true, ultrathink: true, orchestrate: true, workflow: true });
	useEffect(() => {
		if (!rpc) return;
		const load = (): void => {
			void rpc
				.request<Record<string, unknown> | null>("settings.get", { keys: ["busyEnter"] })
				.then(v => {
					const b = v?.busyEnter;
					if (b === "queue" || b === "steer") setBusyEnter(b);
				})
				.catch(() => {});
		};
		load();
		// Re-read when 设置 writes it, so an open composer follows the new
		// behavior without remounting.
		return onSettingsChanged(load);
	}, [rpc]);
	// Dictation submit trigger (settings.stt.submitTrigger, TUI parity):
	// whether finishing a dictation auto-sends the transcript instead of
	// leaving it in the draft box. Same load carries stt.enabled (TUI
	// parity): settings.get omits it while unconfigured (schema default
	// false is TUI opt-in semantics), so the mic stays enabled unless the
	// user explicitly turned speech input off.
	const [sttSubmitTrigger, setSttSubmitTrigger] = useState<SttSubmitTrigger>("never");
	const [sttEnabled, setSttEnabled] = useState(true);
	// Dictation output pipeline (stt.wordReplacements / stt.cleanupFillers /
	// stt.autoEnhance / stt.modelName): cleanup + replacements are
	// deterministic; Auto-enhance reuses the manual Enhance path below.
	const [wordReplacements, setWordReplacements] = useState("");
	const [cleanupFillers, setCleanupFillers] = useState(true);
	const [autoEnhance, setAutoEnhance] = useState(false);
	const [sttModelKey, setSttModelKey] = useState("");
	useEffect(() => {
		if (!rpc) return;
		const load = (): void => {
			void rpc
				.request<Record<string, unknown> | null>("settings.get", {
					keys: [
						"stt.submitTrigger",
						"stt.enabled",
						"stt.wordReplacements",
						"stt.cleanupFillers",
						"stt.autoEnhance",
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
					setAutoEnhance(v?.["stt.autoEnhance"] === true);
					setSttModelKey(typeof v?.["stt.modelName"] === "string" ? v["stt.modelName"] : "");
				})
				.catch(() => {});
		};
		load();
		return onSettingsChanged(load);
	}, [rpc]);
	// Voice dictation (extracted: composer/use-dictation): one phase state owns
	// recording → transcribing → insert/error. The transcription wait now keeps
	// its feedback (strip + spinner) until the text actually lands, mic press
	// during transcription cancels, and unmount drops the in-flight session.
	const dictation = useDictation({
		rpc,
		sttSubmitTrigger,
		enabled: sttEnabled,
		editor: taRef,
		onSubmit: onSend,
		postprocess: { replacements: wordReplacements, cleanup: cleanupFillers, autoEnhance, modelKey: sttModelKey },
		enhanceFinal: text => enhancePrompt(text, rpc, sessionId),
		onRunComplete: info => {
			void rpc?.request("stt.historyAdd", { entry: { ...info, source: "composer" } }).catch(() => {});
			const domText = taRef.current?.dom?.textContent ?? "";
			const idx = info.finalText ? domText.lastIndexOf(info.finalText) : -1;
			dictationAnchorRef.current = idx >= 0 ? { prefix: domText.slice(0, idx), finalText: info.finalText } : null;
		},
	});
	// First-use voice guide (快赢包 A3): mic clicks pass through this gate —
	// model cached ⇒ straight into dictation; missing ⇒ the liquid-glass setup
	// dialog owns download-then-dictate, so a first click never fires a bare
	// GB-scale transcribe RPC at the user.
	const voiceSetup = useVoiceSetupGate({ rpc, onProceed: dictation.toggle, enabled: sttEnabled });
	// The desktop pet's quick bar asks for dictation through the same gate, so
	// a first use still gets the download-then-dictate dialog instead of a
	// bare RPC. Registration (not a window broadcast) is what keeps one pet
	// click from toggling this composer AND the side-session composer at the
	// same time: the surface registry dispatches to the single active
	// surface, and this effect forwards the live phase to the pet button.
	const voiceToggleRef = useRef(voiceSetup.onToggle);
	voiceToggleRef.current = voiceSetup.onToggle;
	useEffect(
		() =>
			registerDictationSurface(dictateSurfaceKind, () => {
				void voiceToggleRef.current();
			}),
		[dictateSurfaceKind],
	);
	const voiceDialogOpen = voiceSetup.dialog !== null;
	useEffect(() => {
		reportDictationSnapshot(dictateSurfaceKind, {
			phase: dictation.phase,
			error: dictation.error,
			starting: voiceDialogOpen,
		});
	}, [dictateSurfaceKind, dictation.phase, dictation.error, voiceDialogOpen]);
	useEffect(() => {
		if (!rpc) return;
		const load = (): void => {
			void rpc
				.request<Record<string, unknown> | null>("settings.get", {
					keys: [
						"magicKeywords.enabled",
						"magicKeywords.ultrathink",
						"magicKeywords.orchestrate",
						"magicKeywords.workflow",
					],
				})
				.then(v => {
					setMagicKeywords(prev => ({
						enabled: v?.["magicKeywords.enabled"] !== false,
						ultrathink: (v?.["magicKeywords.ultrathink"] ?? prev.ultrathink) !== false,
						orchestrate: (v?.["magicKeywords.orchestrate"] ?? prev.orchestrate) !== false,
						workflow: (v?.["magicKeywords.workflow"] ?? prev.workflow) !== false,
					}));
				})
				.catch(() => {});
		};
		load();
		return onSettingsChanged(load);
	}, [rpc]);
	// One normalizer serves both current daemons and older text-only snapshots.
	const refreshQueued = useCallback((): Promise<void> => {
		if (!rpc || !sessionId) return Promise.resolve();
		return rpc
			.request<unknown>("session.queued", { sessionId })
			.then(res => setQueued(normalizeQueueSnapshot(res)))
			.catch(() => {});
	}, [rpc, sessionId]);
	// 取回/编辑 restores text, images and quote context before the next send.
	const popQueued = useCallback(
		(group?: QueueGroup, id?: string): Promise<void> => {
			if (!rpc || !sessionId) return Promise.resolve();
			return rpc
				.request<{
					text: string;
					images?: { type: string; data: string; mimeType: string }[];
					displayContext?: MessageDisplayContext;
				} | null>("session.queuedPop", { sessionId, group, id })
				.then(res => {
					if (res?.text) {
						setText(prev => {
							const merged = prev.trim() ? `${prev.trim()}\n${res.text}` : res.text;
							requestAnimationFrame(() => autosize(taRef.current));
							return merged;
						});
						taRef.current?.focus();
					}
					const restored = attachmentsFromWireImages(res?.images);
					if (restored.length > 0) setAttachments(prev => [...prev, ...restored]);
					if (res?.displayContext) {
						const restoredContexts = normalizeDisplayContexts(res.displayContext);
						onQuotesChange([...quotesRef.current, ...restoredContexts]);
					}
					if (group && id) {
						setQueued(prev =>
							prev
								? {
										...prev,
										count: Math.max(0, prev.count - 1),
										[group]: prev[group].filter(item => item.id !== id),
									}
								: prev,
						);
					}
					void refreshQueued();
				})
				.catch(() => {});
		},
		[rpc, sessionId, onQuotesChange, refreshQueued],
	);
	const clearQueued = useCallback((): Promise<void> => {
		if (!rpc || !sessionId) return Promise.resolve();
		return rpc
			.request("session.queuedClear", { sessionId })
			.then(() => {
				setQueueOpen(true);
				setQueued(prev => (prev ? { ...prev, count: 0, steering: [], followUp: [] } : prev));
			})
			.catch(() => {});
	}, [rpc, sessionId]);
	const toggleQueuePaused = useCallback((): void => {
		if (!rpc || !sessionId || !queued) return;
		void rpc
			.request("session.queuedPause", { sessionId, paused: !queued.paused })
			.then(() => refreshQueued())
			.catch(() => {});
	}, [rpc, sessionId, queued, refreshQueued]);
	const editQueued = useCallback(
		(group: QueueGroup, id: string): void => {
			void popQueued(group, id);
		},
		[popQueued],
	);
	const deleteQueued = useCallback(
		(group: QueueGroup, id: string): void => {
			if (!rpc || !sessionId) return;
			void rpc
				.request("session.queuedPop", { sessionId, group, id })
				.then(() => {
					setQueued(prev =>
						prev
							? {
									...prev,
									count: Math.max(0, prev.count - 1),
									[group]: prev[group].filter(item => item.id !== id),
								}
							: prev,
					);
				})
				.catch(() => {});
		},
		[rpc, sessionId],
	);
	// Sending creates a new queue id. Always refresh instead of reusing the old row id.
	const sendQueued = useCallback(
		(group: QueueGroup, id: string): Promise<void> => {
			if (!rpc || !sessionId) return Promise.resolve();
			return rpc
				.request("session.queuedSend", { sessionId, group, id })
				.then(() => refreshQueued())
				.catch(() => {});
		},
		[rpc, sessionId, refreshQueued],
	);
	const reorderQueued = useCallback(
		(group: QueueGroup, fromId: string, toId: string): Promise<void> => {
			if (!rpc || !sessionId || fromId === toId) return Promise.resolve();
			setQueued(prev =>
				prev
					? {
							...prev,
							[group]: (() => {
								const next = [...prev[group]];
								const from = next.findIndex(item => item.id === fromId);
								const to = next.findIndex(item => item.id === toId);
								if (from === -1 || to === -1) return next;
								const [moved] = next.splice(from, 1);
								next.splice(to, 0, moved);
								return next;
							})(),
						}
					: prev,
			);
			return rpc
				.request("session.queuedReorder", { sessionId, group, fromId, toId })
				.then(() => refreshQueued())
				.catch(() => refreshQueued());
		},
		[rpc, sessionId, refreshQueued],
	);
	useEffect(() => setQueued(null), [sessionId]);
	useEffect(() => {
		if (!rpc || !sessionId) return;
		let disposed = false;
		const tick = (): void => {
			void rpc
				.request<unknown>("session.queued", { sessionId })
				.then(res => {
					if (!disposed) setQueued(normalizeQueueSnapshot(res));
				})
				.catch(() => {});
		};
		tick();
		// An idle session can hold a persisted paused queue. Keep it live enough
		// to resume or edit; a truly empty idle session performs only the initial read.
		if (!working && !queued?.count) return;
		let id = setInterval(tick, 3000);
		const onVis = (): void => {
			clearInterval(id);
			if (document.visibilityState === "visible") {
				tick();
				id = setInterval(tick, 3000);
			}
		};
		document.addEventListener("visibilitychange", onVis);
		return () => {
			disposed = true;
			clearInterval(id);
			document.removeEventListener("visibilitychange", onVis);
		};
	}, [rpc, sessionId, working, queued?.count]);

	const composingRef = useRef(false);
	// Select-all + delete clears text AND attachments together (the flag
	// is consumed by onChange once the textarea reports the emptied value).
	const clearAllRef = useRef(false);
	const intake = useComposerIntake({
		editor: taRef,
		attachments,
		addFiles,
		setAttachments,
		setText,
		clearAllRef,
		autosize: () => autosize(taRef.current),
		onPasteFiles: onPaste,
		onLongPaste: (pastedText, event) => {
			if (!isLongPastedText(pastedText)) {
				largePasteGesture.invalidate();
				return false;
			}
			const ta = taRef.current;
			if (!ta) return false;
			const candidate = largePasteGesture.beginPaste(pastedText, {
				value: ta.value,
				selectionStart: ta.selectionStart,
				selectionEnd: ta.selectionEnd,
			});
			if (!candidate) return false;
			event.preventDefault();
			void largePasteGesture.convert(
				candidate,
				async () => {
					const file = new File([candidate.clipboardText], `paste-${Date.now()}.md`, {
						type: "text/markdown",
					});
					await addFiles([file]);
					return true;
				},
				() => {
					const el = taRef.current;
					return el
						? {
								value: el.value,
								selectionStart: el.selectionStart,
								selectionEnd: el.selectionEnd,
							}
						: null;
				},
				(from, to, citation) => taRef.current?.replaceRange(from, to, citation),
				"[附件]",
			);
			return true;
		},
		onValueChange: (value, selection) => {
			largePasteGesture.change({
				value,
				selectionStart: selection.start,
				selectionEnd: selection.end,
			});
			if (historyIndex !== null) setHistoryIndex(null);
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
	// The completion menus (@/ #//) share one portaled anchor: the textarea.
	// Portaling lets the frosted glass sample real content behind the menu
	// (in-place, the composer frame's own backdrop is all the blur sees).
	const { anchorRef: menuAnchorRef, renderMenu: renderFloatMenu } = useFloatingMenu(slashOpen || atOpen, open => {
		if (open) return;
		setSlashOpen(false);
		setAtOpen(false);
	});
	// Swarm status chip: while a `task` tool is running,
	// a temporary chip sits above the input; clicking opens the frosted
	// floating member grid (avatars + progress) — same portaled pattern.
	const [swarmOpen, setSwarmOpen] = useState(false);
	const { anchorRef: swarmAnchorRef, renderMenu: renderSwarmMenu } = useFloatingMenu(swarmOpen, setSwarmOpen, {
		className: "gui-swarm-popup",
	});

	// ── Slash commands (TUI parity) ──────────────────────────────────────
	// "/xxx" executes the daemon's builtin registry headlessly; "//xxx"
	// escapes to literal text (the doubled slash parses to no command, so
	// the daemon reports consumed:false and we fall through to a normal
	// send). Output lines surface as a transient note above the input.
	const [slashNotice, setSlashNotice] = useState<{ level: "info" | "error"; text: string; markdown?: boolean } | null>(
		null,
	);
	const slashNoticeTimerRef = useRef<Timer | null>(null);
	const showSlashNotice = useCallback((level: "info" | "error", text: string, markdown = false): void => {
		setSlashNotice({ level, text, markdown });
		if (slashNoticeTimerRef.current) clearTimeout(slashNoticeTimerRef.current);
		slashNoticeTimerRef.current = setTimeout(() => setSlashNotice(null), 6000);
	}, []);
	modeErrorRef.current = (mode, err): void => {
		const label = mode === "plan" ? t("general.planMode") : t("general.goalMode");
		const detail = err instanceof Error && err.message ? err.message : t("general.requestFailed");
		showSlashNotice("error", `${label}: ${detail}`);
	};
	const runSlash = useCallback(
		(command: string): void => {
			if (!rpc || !sessionId) return;
			void rpc
				.request<{ consumed: boolean; reason?: string; prompt?: string; outputs?: string[] }>(
					"session.slashCommand",
					{ sessionId, text: command },
				)
				.then(res => {
					if (!res) return;
					if (!res.consumed) {
						showSlashNotice(
							"error",
							res.reason === "tui-only"
								? t("composer.commandOnlyWorksTerminal")
								: res.reason === "skill-not-found"
									? t("composer.skillNotFound")
									: t("composer.unknownSlashCommand"),
						);
						return;
					}
					setText("");
					for (const line of res.outputs ?? []) {
						if (line) showSlashNotice("info", line, true);
					}
					if (res.prompt) {
						// Residual prompt (e.g. /force <tool> <prompt>): the
						// command kept the trailing text as a real message.
						dispatchSend(res.prompt, { images: [], deliverAs: undefined });
						sfxFor("send");
					}
				})
				.catch(() => showSlashNotice("error", t("composer.slashCommandFailed")));
		},
		[rpc, sessionId, onSend, showSlashNotice],
	);

	const runBash = useCallback(
		(command: string): void => {
			if (!rpc || !sessionId) return;
			void rpc
				.request<{
					command: string;
					excludeFromContext: boolean;
					exitCode: number | null;
					cancelled: boolean;
					totalLines: number;
					outputTruncated: boolean;
					output: string;
				}>("session.bashCommand", { sessionId, command })
				.then(res => {
					if (!res) return;
					setText("");
					if (res.cancelled) {
						showSlashNotice("info", t("composer.bashCommandCancelled"));
						return;
					}
					let summary = t("composer.bashExitedCodeWithCodeWithLines", {
						code: res.exitCode === null ? "?" : String(res.exitCode),
						lines: String(res.totalLines),
					});
					if (res.excludeFromContext) summary += ` · ${t("composer.bashOutputExcludedContext")}`;
					showSlashNotice(res.exitCode === 0 ? "info" : "error", summary);
				})
				.catch(() => showSlashNotice("error", t("composer.bashCommandFailed")));
		},
		[rpc, sessionId, showSlashNotice],
	);

	// Guided goal (TUI /guided-goal parity): one path for the typed
	// "/guided-goal [objective]" command AND the + menu entry. Assembles the
	// rough objective exactly like a normal send (quotes → "> " prefix, file
	// chips → uploaded workspace refs, images → wire parts) so nothing staged
	// in the composer is lost, then fires the guided RPC. The draft survives
	// a failed start — clearing happens only after the daemon accepts, and
	// the daemon's pre-check rejections (plan/vibe/goal states) surface with
	// their wording in the slash notice.
	const startGuidedGoal = useCallback(
		(objective: string): void => {
			if (!rpc || !sessionId) return;
			// Chip order IS the send order (drag-reorder moves chips in the
			// state array; these projections follow it).
			const imageParts = attachmentImageParts(attachments);
			const videos = attachmentVideoSelection(attachments);
			const fileChips = attachmentFileChips(attachments).filter(a => !videos.chipIds.has(a.id));
			const baseObjective = composeDisplayContextPrompt(quotes, expandMentionTokens(objective, attachments));
			void (async () => {
				let refs: string[] = [];
				if (fileChips.length > 0) {
					setAttachments(prev => prev.map(a => (a.kind === "file" ? { ...a, uploading: true } : a)));
					try {
						refs = await uploadAttachmentFiles(rpc, cwd, fileChips);
					} catch (err) {
						setAttachments(prev => prev.map(a => (a.kind === "file" ? { ...a, uploading: false } : a)));
						showSlashNotice(
							"error",
							`${t("composer.attachmentUploadFailed")}${err instanceof Error && err.message ? `: ${err.message}` : ""}`,
						);
						return;
					}
				}
				const fullObjective = refs.length > 0 ? `${refs.join("\n")}\n\n${baseObjective}`.trim() : baseObjective;
				try {
					await rpc.request("session.goal", {
						sessionId,
						op: "guided",
						objective: fullObjective || null,
						...(imageParts.length > 0 ? { images: imageParts } : {}),
						...(videos.parts.length > 0 ? { videos: videos.parts } : {}),
					});
				} catch (err) {
					showSlashNotice(
						"error",
						`${t("general.guidedGoalFailed")}${err instanceof Error && err.message ? `: ${err.message}` : ""}`,
					);
					return;
				}
				setGoalArmed(false);
				handledQuoteCountRef.current = 0;
				onQuotesChange([]);
				setText("");
				setAttachments([]);
				requestAnimationFrame(() => autosize(taRef.current));
				sfxFor("send");
				tapFeedback();
			})();
		},
		[rpc, sessionId, attachments, quotes, cwd, onQuotesChange, setGoalArmed, setText, showSlashNotice],
	);

	const send = useCallback(
		(accelerated = false, forceQueue = false): void => {
			const trimmed = text.trim();
			if (!trimmed && quotes.length === 0 && attachments.length === 0 && sideQuestionRefs.length === 0) return;
			// One send identity per send, minted HERE — before anything in the
			// send path changes the DOM. The host threads it to the optimistic
			// row and the RPC alike, so the daemon echoes the same identity the
			// row is already keyed by (see `entryViewKey`), and a send flight
			// can aim at a row that survives the ack.
			const sendCorrelation = createSendCorrelation();
			// GUI-native /usage: show the structured quota panel instead of
			// sending the command to the agent (whose reply is TUI panel
			// ANSI text that never parses cleanly).
			if (isUsageCommand(trimmed)) {
				openUsagePanel();
				setText("");
				sfxFor("send");
				return;
			}
			// GUI-native /autoresearch: bare command opens the experiment
			// dashboard panel (TUI parity for the dashboard view). Arguments
			// forward through session.slashCommand, which routes non-builtin
			// /-commands to the session's extension handlers — "/autoresearch
			// <goal>" arms the mode, "off"/"clear" disarm it, matching the
			// TUI with the same input.
			if (isAutoresearchCommand(trimmed)) {
				const args = trimmed.slice("/autoresearch".length).trim();
				setText("");
				if (args.length > 0) {
					runSlash(trimmed);
					return;
				}
				openArPanel();
				sfxFor("send");
				return;
			}
			// GUI-native /debug: diagnostics panel (TUI /debug selector
			// parity — the TUI command is TUI-only, so intercept like /usage).
			if (isDebugCommand(trimmed)) {
				openDebugPanel();
				setText("");
				sfxFor("send");
				return;
			}
			// GUI-native /context: categorized context-window dialog (same
			// reason — the agent's /context reply is ANSI panel text).
			if (isContextCommand(trimmed)) {
				openContextPanel();
				setText("");
				sfxFor("send");
				return;
			}
			// GUI-native /btw: side question in a floating card (TUI parity —
			// the TUI command is TUI-only, so intercept like /usage).
			const btwMatch = /^\/btw(?:\s+(.+))?$/s.exec(trimmed);
			if (btwMatch) {
				const question = (btwMatch[1] ?? "").trim();
				if (!question) {
					showSlashNotice("error", "Usage: /btw <question>");
					return;
				}
				onBtw?.(question);
				setText("");
				sfxFor("send");
				return;
			}
			// GUI-native /new-part (DS Bot parity): in a bot's current part, archive
			// it and continue in a fresh one. Aliases match the reference's 中文别名;
			// `/new-partner` stays ordinary text (token must end at whitespace/EOL).
			// Only offered while onNewPart is wired (bot current part); elsewhere the
			// line falls through to normal slash dispatch.
			if (onNewPart && /^\/(new-part|换段|新的一段|换到新的一段)(?:\s+.*)?$/s.test(trimmed)) {
				onNewPart();
				setText("");
				sfxFor("send");
				return;
			}
			// GUI-native /guided-goal (TUI parity): the typed command starts
			// the guided interview with the inline args as the rough
			// objective. Intercepted BEFORE the slash dispatch (which reports
			// it tui-only) and before the no-attachments guard, so staged
			// quotes/images/file chips ride along exactly like a send.
			const ggMatch = /^\/guided-goal(?:\s+([\s\S]+))?$/.exec(trimmed);
			if (ggMatch) {
				startGuidedGoal((ggMatch[1] ?? "").trim());
				return;
			}
			// Delivery semantics MUST match the TUI:
			//  - Enter while the agent works → the configured busy behavior
			//    (busyEnter: steer = insert into the running turn now, TUI
			//    default; queue = follow-up delivered after the turn yields).
			//    Cmd/Ctrl+Enter (accelerated) uses the OPPOSITE behavior
			//    ("Cmd/Ctrl+Enter 使用另一行为").
			//  - Plain Enter when idle is a normal prompt (streamingBehavior:
			//    steer covers the race).
			//  - "/queue <msg>" / "=> <msg>" → followUp explicitly.
			let payload = trimmed;
			// `forceQueue` is the explicit queue button: it queues the message for
			// after the current turn, whatever the busyEnter setting says. The
			// setting decides what a plain Enter does; the button states the
			// intent outright.
			const effectiveBusy = forceQueue
				? "queue"
				: accelerated
					? busyEnter === "queue"
						? "steer"
						: "queue"
					: busyEnter;
			let delivery: "steer" | "followUp" | undefined = working
				? effectiveBusy === "queue"
					? "followUp"
					: "steer"
				: undefined;
			const queueMatch = /^\/queue\s+(.+)$/s.exec(trimmed);
			const arrowMatch = /^=>\s+(.+)$/s.exec(trimmed);
			if (queueMatch) {
				payload = queueMatch[1].trim();
				delivery = "followUp";
			} else if (arrowMatch) {
				payload = arrowMatch[1].trim();
				delivery = "followUp";
			} else if (trimmed === "/queue") {
				setText("");
				return;
			} else if (
				trimmed.startsWith("/") &&
				!trimmed.startsWith("//") &&
				quotes.length === 0 &&
				attachments.length === 0
			) {
				// Slash command (TUI parity): execute via the daemon's builtin
				// registry. "//" escapes to literal text — the doubled slash
				// parses to no command, the daemon returns consumed:false and
				// we fall through to a normal send below. Close the completion
				// menu now — the RPC round-trip takes longer than the menu's
				// exit animation, and leaving it up reads as "Enter did nothing".
				setSlashOpen(false);
				runSlash(trimmed);
				return;
			} else if (
				trimmed.startsWith("!") &&
				(trimmed.startsWith("!!") ? trimmed.slice(2) : trimmed.slice(1)).trim().length > 0 &&
				quotes.length === 0 &&
				attachments.length === 0
			) {
				// Bash command (TUI !/!! parity): "!cmd" runs the shell command
				// with its output kept in the model context; "!!cmd" excludes
				// it. A bare "!" (or "!!") falls through to a normal send.
				setSlashOpen(false);
				runBash(trimmed);
				return;
			}
			if (!payload && attachments.length === 0 && sideQuestionRefs.length === 0) return;
			// Armed goal: the sent message becomes the
			// objective — no popup dialog. The daemon creates the goal from the
			// prompt text; the chip confirms via the modes poll.
			if (goalArmed && payload && rpc && sessionId) {
				void rpc
					.request("session.setGoal", { sessionId, objective: payload })
					.then(res => setModes(res as typeof modes))
					.catch(err => modeErrorRef.current?.("goal", err));
				setGoalArmed(false);
			}
			// Attachment mentions (Kimi parity): `@名` tokens become explicit
			// references — image chips → `[图片:名]` (pixels ride the wire
			// images channel as always), file chips → `[Attachment:名]`, whose
			// address is the `blob://` line the upload prepends; tokens whose
			// attachment is gone no longer resolve and stay verbatim.
			const expanded = expandMentionTokens(payload, attachments);
			// The same resolution also yields the records the bubble needs to paint
			// those pointers as chips; the text keeps the pointer the model reads.
			const referenceContexts = mentionReferenceContexts(payload, attachments);
			const composedBase = composeDisplayContextPrompt(quotes, expanded);
			const sideRefBlock = sideQuestionRefs.length > 0 ? formatSideQuestionRefsContext(sideQuestionRefs) : "";
			const finalMsg = sideRefBlock
				? composedBase.trim().length > 0
					? `${sideRefBlock}\n\n${composedBase}`
					: sideRefBlock
				: composedBase;
			// TUI "." / "c" continue-shortcut parity: a bare dot or c (no
			// quote/attachment) is the "continue working" signal — delivered
			// as a hidden synthetic directive, not a visible user message.
			const isContinueShortcut =
				(finalMsg === "." || finalMsg === "c") &&
				quotes.length === 0 &&
				attachments.length === 0 &&
				sideQuestionRefs.length === 0;
			// Record the submitted prompt in the recall ring (TUI history
			// parity): the exact message that lands on the wire, so ArrowUp
			// recovers it verbatim. Consecutive repeats are deduped.
			// Chip order IS the send order (drag-reorder moves chips in the
			// state array; these projections follow it).
			const imageParts = attachmentImageParts(attachments);
			// Path-backed video chips ride as native video parts; the rest of the
			// file chips keep the workspace-upload channel.
			const videos = attachmentVideoSelection(attachments);
			const fileChips = attachmentFileChips(attachments).filter(a => !videos.chipIds.has(a.id));
			// Shared send tail: everything after the wire send (quote cards
			// clear, queue chip refresh, composer reset) — both the plain
			// path and the file-upload path run this once.
			const finishSend = (): void => {
				if (quotes.length > 0) {
					handledQuoteCountRef.current = 0;
					onQuotesChange([]);
				}
				if (sideQuestionRefs.length > 0) {
					setSideQuestionRefs([]);
				}
				// Busy-time send just enqueued (steer/followUp) — surface it in the
				// queue chip/panel immediately instead of waiting for the next
				// poll tick; the delayed re-check settles daemon-side async.
				if (working || delivery) {
					refreshQueued();
					setTimeout(refreshQueued, 400);
				}
				setText("");
				setAttachments([]);
				setEnhance("idle");
				// The candidate described the turn that just ended, not the one
				// this message starts: keeping it would offer a reply to a context
				// the user has already moved past.
				if (sessionId) clearPromptSuggestion(sessionId);
				// Clear re-measures: the controlled value="", onChange never fires for
				// the programmatic clear, so the stretched inline height would stick
				// (send with a multi-line draft leaves the box tall). rAF runs after
				// React commits the empty value.
				requestAnimationFrame(() => autosize(taRef.current));
				sfxFor("send");
				tapFeedback();
			};
			if (fileChips.length > 0) {
				// File attachments (fs.write channel): write every non-image chip
				// into the session workspace (base64) BEFORE the message goes
				// out, then reference the workspace paths in the prompt so the
				// agent can open them with its file tools. Any failure aborts
				// the send (chips stay, a notice explains) — a message whose
				// attachments never landed would just confuse the agent.
				// (Same helper the empty-state composer uses post-create.)
				void (async () => {
					setAttachments(prev => prev.map(a => (a.kind === "file" ? { ...a, uploading: true } : a)));
					let refs: string[];
					try {
						refs = await uploadAttachmentFiles(rpc, cwd, fileChips);
					} catch (err) {
						setAttachments(prev => prev.map(a => (a.kind === "file" ? { ...a, uploading: false } : a)));
						showSlashNotice(
							"error",
							`${t("composer.attachmentUploadFailed")}${err instanceof Error && err.message ? `: ${err.message}` : ""}`,
						);
						return;
					}
					const baseText = refs.length > 0 ? `${refs.join("\n")}\n\n${finalMsg}`.trim() : finalMsg;
					// Name the @-referenced conversations for the model; the reader's
					// own view strips the block (see textWithoutDisplayContext).
					const wireText = withComposerReferences(baseText, {
						sessionTitle: lookupSessionTitle,
						pluginMeta: lookupPluginRef,
						ruleMeta: lookupRuleRef,
					});
					pushHistory(baseText);
					dispatchSend(wireText, {
						images: imageParts,
						deliverAs: delivery,
						displayContext: messageDisplayContext([...quotes, ...referenceContexts]),
						videos: videos.parts,
						correlation: sendCorrelation,
					});
					finishSend();
				})();
				return;
			}
			const wireText = withComposerReferences(finalMsg, {
				sessionTitle: lookupSessionTitle,
				pluginMeta: lookupPluginRef,
				ruleMeta: lookupRuleRef,
			});
			pushHistory(finalMsg);
			dispatchSend(wireText, {
				images: imageParts,
				// Working → steer (TUI Enter parity: processed immediately);
				// "/queue"/"=>" → followUp (after the current turn yields);
				// "." / "c" → continue (hidden synthetic resume, TUI parity).
				deliverAs: isContinueShortcut ? "continue" : delivery,
				displayContext: messageDisplayContext([...quotes, ...referenceContexts]),
				videos: videos.parts,
				correlation: sendCorrelation,
			});
			finishSend();
		},
		[
			text,
			onSend,
			attachments,
			working,
			goalArmed,
			rpc,
			sessionId,
			quotes,
			onQuotesChange,
			sideQuestionRefs,
			busyEnter,
			openUsagePanel,
			openArPanel,
			openDebugPanel,
			openContextPanel,
			onBtw,
			onNewPart,
			showSlashNotice,
			refreshQueued,
			pushHistory,
			startGuidedGoal,
		],
	);

	const onKeyDown = (e: ComposerKeyEvent): void => {
		// Self-healing composition latch (see the textarea's onBlur/onFocus):
		// Chromium tags every key INSIDE a live composition with keyCode 229,
		// so a keydown that is neither 229 nor marked composing means the latch
		// went stale — an aborted composition (window switch, IME cancel, Esc)
		// never fires compositionend and used to leave it true forever, which
		// returned early below for the rest of the app's lifetime: Enter sent
		// nothing while the mouse-only Send button kept working. Enter stays
		// exempt because WebKit dispatches the confirming Enter keyCode 13
		// AFTER compositionend, where the latch must still hold.
		if (
			composingRef.current &&
			!(e.nativeEvent?.isComposing ?? e.isComposing) &&
			e.keyCode !== 229 &&
			e.key !== "Enter"
		) {
			composingRef.current = false;
		}
		// IME composition: every key (including the confirming Enter) belongs
		// to the editor — never run completion or submit while composing.
		if (composingRef.current || (e.nativeEvent?.isComposing ?? e.isComposing) || e.keyCode === 229) {
			return;
		}
		// History ghost preview: Tab commits the previewed entry; Escape dismisses it.
		if (historyPreview !== null && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
			if (e.key === "Tab") {
				e.preventDefault();
				setHistoryIndex(null);
				acceptPromptSuggestion(historyPreview);
				return;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				setHistoryIndex(null);
				setHistoryMotion(m => ({ dir: "down", seq: m.seq + 1 }));
				return;
			}
		}
		// Accept the next-input candidate. Tab is the advertised key; ArrowRight
		// covers keyboards where Tab moves focus instead.
		if (
			historyPreview === null &&
			shownSuggestion !== null &&
			!e.shiftKey &&
			!e.ctrlKey &&
			!e.metaKey &&
			!e.altKey &&
			(e.key === "Tab" || e.key === "ArrowRight")
		) {
			e.preventDefault();
			acceptPromptSuggestion(shownSuggestion);
			return;
		}
		// Attachment keyboard flow (WeChat parity): Backspace/Delete on an
		// empty input removes the last image chip; a select-all delete marks
		// the input as being cleared so onChange empties attachments too.
		if (e.key === "Backspace" || e.key === "Delete") {
			const ta = taRef.current;
			if (ta) {
				// Mention tokens are atoms: one key removes the whole `@图片N`
				// (and its trailing space), matching the pill the user sees.
				// Only LIVE tokens qualify — an unresolved `@名字` is prose.
				if (ta.selectionStart === ta.selectionEnd) {
					const live = (name: string): boolean => resolveMentionChip(name, attachments) !== null;
					const edit =
						e.key === "Backspace"
							? deleteMentionTokenBefore(ta.value, ta.selectionStart ?? 0, live)
							: deleteMentionTokenAfter(ta.value, ta.selectionStart ?? 0, live);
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
				if (ta.selectionStart === 0 && ta.selectionEnd === ta.value.length && ta.value.length > 0) {
					clearAllRef.current = true;
				}
			}
		}
		if (slashOpen && slashFilter.length > 0) {
			if (e.key === "ArrowDown") {
				e.preventDefault();
				setSlashIdx(v => (v + 1) % slashFilter.length);
				return;
			}
			if (e.key === "ArrowUp") {
				e.preventDefault();
				setSlashIdx(v => (v - 1 + slashFilter.length) % slashFilter.length);
				return;
			}
			if (e.key === "Enter") {
				e.preventDefault();
				const pick = slashFilter[slashIdx];
				if (pick) insertSlash(pick.name);
				return;
			}
			if (e.key === "Escape") {
				setSlashOpen(false);
				return;
			}
		}
		if (atOpen && atFilter.length > 0) {
			if (e.key === "ArrowDown") {
				e.preventDefault();
				setAtIdx(v => (v + 1) % atFilter.length);
				return;
			}
			if (e.key === "ArrowUp") {
				e.preventDefault();
				setAtIdx(v => (v - 1 + atFilter.length) % atFilter.length);
				return;
			}
			if (e.key === "Enter" || e.key === "Tab") {
				e.preventDefault();
				const pick = atFilter[atIdx];
				if (pick) insertAt(pick);
				return;
			}
			if (e.key === "Escape") {
				setAtOpen(false);
				return;
			}
		}
		// Input-history ghost preview: only active when the composer is empty.
		// If the user has already typed content, ArrowUp/ArrowDown stay with the
		// editor for normal caret navigation. While empty, ArrowUp/ArrowDown cycle
		// a muted preview + `tab` badge without mutating the draft until Tab.
		if ((e.key === "ArrowUp" || e.key === "ArrowDown") && text.length === 0) {
			if (historyIndex !== null || e.key === "ArrowUp") {
				const dir = e.key === "ArrowUp" ? "older" : "newer";
				const next = browseHistory(dir, "");
				if (next !== null) {
					setHistoryMotion(m => ({ dir: dir === "older" ? "up" : "down", seq: m.seq + 1 }));
					e.preventDefault();
					return;
				}
			}
		}
		// Cmd/Ctrl+Enter: send with the OPPOSITE busy behavior
		// of the configured plain-Enter mode.
		if (e.key === "Enter" && eventMatches(e, "send") && !e.shiftKey && !e.altKey && !composingRef.current) {
			e.preventDefault();
			send(true);
			return;
		}
		if (shouldSubmitOnEnter(e, composingRef.current)) {
			e.preventDefault();
			send();
		}
	};

	const hasText = text.trim().length > 0;
	const canSend = hasText || quotes.length > 0 || attachments.length > 0 || sideQuestionRefs.length > 0;

	const enhanceSeqRef = useRef(0);
	const enhancedTextRef = useRef<string | null>(null);
	const latestSessionIdRef = useRef(sessionId);
	latestSessionIdRef.current = sessionId;

	const runEnhance = useCallback((): void => {
		if (!hasText || enhance === "enhancing") return;
		const seq = ++enhanceSeqRef.current;
		const originText = text;
		const originSession = sessionId;
		setEnhance("enhancing");
		void enhancePrompt(originText, rpc, originSession)
			.then(enhanced => {
				if (seq !== enhanceSeqRef.current) return;
				if (latestSessionIdRef.current !== originSession || textRef.current !== originText) {
					setEnhance("idle");
					return;
				}
				enhancedTextRef.current = enhanced;
				setText(enhanced);
				// The rewritten prompt is typically longer — re-measure (the
				// enhanced value lands via state, not onChange, so autosize
				// never ran).
				requestAnimationFrame(() => autosize(taRef.current));
				setEnhance("enhanced");
				sfxFor("first");
			})
			.catch((err: unknown) => {
				if (seq !== enhanceSeqRef.current) return;
				setEnhance("idle");
				const message = err instanceof Error ? err.message : String(err);
				if (message) showSlashNotice("error", message);
			});
	}, [hasText, enhance, text, rpc, sessionId, showSlashNotice]);

	// Enhanced state decays back to idle only after the user edits away from the enhanced text.
	useEffect(() => {
		if (enhance === "enhanced" && text !== enhancedTextRef.current) {
			enhancedTextRef.current = null;
			setEnhance("idle");
		}
	}, [enhance, text]);

	// 引用回复 / Cmd+L 追加引用: quoted texts render as cards above
	// the input (not raw `> ` text pasted into the box). The count guard
	// runs the focus effect exactly once per newly appended quote; cards
	// stay until the message is sent or closed individually.
	const handledQuoteCountRef = useRef(0);
	useEffect(() => {
		if (quotes.length === 0 || handledQuoteCountRef.current === quotes.length) return;
		handledQuoteCountRef.current = quotes.length;
		requestAnimationFrame(() => {
			taRef.current?.focus();
			autosize(taRef.current);
		});
	}, [quotes]);

	// Value-driven autosize fallback (long-paste choose, undo dock, /retry
	// edit, element-picker insert, queue pop…): programmatic setText calls
	// bypass the textarea onChange, so the box must re-measure after every
	// draft commit — not just keystrokes. Typing paths already autosize in
	// onChange; the duplicate call is a no-op at identical heights.
	useEffect(() => {
		const raf = requestAnimationFrame(() => autosize(taRef.current));
		return () => cancelAnimationFrame(raf);
	}, [text]);

	// User-message edit: replace composer text (TUI /retry-edit parity),
	// exactly once per incoming edit.
	//
	// The guard resets when the request clears (the parent nulls `pendingEdit`
	// on consume), so a SECOND edit of the SAME message still lands. Comparing
	// only by value made that a permanent no-op: the text was identical, so
	// `handledEditRef` kept matching and every later 编辑 on that message
	// silently did nothing — the draft stayed wherever it was.
	const handledEditRef = useRef<string | null>(null);
	// Latest draft for the backfill guard below (the effect must not re-run
	// on every keystroke just to re-read the current text).
	const textRef = useRef(text);
	textRef.current = text;
	useEffect(() => {
		if (pendingEdit == null) {
			handledEditRef.current = null;
			return;
		}
		// Identity covers pictures too: a second undo of the same text with a
		// different image count is a different edit and must land. The source
		// flag is part of it: 撤回-then-编辑 of the same message must re-apply
		// even though the text is identical.
		const editKey = `${pendingEdit.replace === true ? "edit" : "tree"} ${pendingEdit.text} ${pendingEdit.images?.length ?? 0}`;
		if (handledEditRef.current === editKey) return;
		handledEditRef.current = editKey;
		// TUI /tree parity: a tree-move backfill (撤回 / node switch) lands
		// only in an EMPTY draft — clobbering text the user already typed
		// made 撤回-then-send deliver the OLD prompt instead of theirs.
		// Explicit per-message intents (编辑并重发 / 重答 / 分叉, replace:true)
		// always land.
		const draftEmpty = textRef.current.trim().length === 0;
		if (pendingEdit.replace === true || draftEmpty) {
			setText(pendingEdit.text);
			const restoredImages = attachmentsFromWireImages(pendingEdit.images);
			if (restoredImages.length > 0) {
				setAttachments(prev => [...prev, ...restoredImages]);
			}
			requestAnimationFrame(() => {
				taRef.current?.focus();
				autosize(taRef.current);
			});
		}
		onEditConsumed?.();
	}, [pendingEdit, onEditConsumed]);

	// Dropped/aborted-send recovery (`musepi-gui-restore-prompt`): the daemon
	// hands back text that never reached the model — a prompt dropped before
	// dispatch (prompt_dropped event → store) or queued messages dequeued by
	// a stop (session.abort clearQueue → app stop). Modes: "prepend" puts the
	// recovered text BEFORE the current draft (TUI Esc: queued + current);
	// the default lands only in an empty draft (tree-move backfill parity).
	useEffect(() => {
		const onRestore = (event: Event): void => {
			const detail = (event as CustomEvent<{ text?: unknown; images?: unknown; mode?: unknown }>).detail;
			const restored = typeof detail?.text === "string" ? detail.text : "";
			const restoredImages = attachmentsFromWireImages(
				Array.isArray(detail?.images)
					? (detail.images as Array<{ type: "image"; data: string; mimeType: string }>)
					: undefined,
			);
			if (restored.length === 0 && restoredImages.length === 0) return;
			if (detail?.mode === "prepend") {
				setText(prev =>
					restored.length === 0 ? prev : prev.trim().length > 0 ? `${restored}\n\n${prev}` : restored,
				);
				if (restoredImages.length > 0) setAttachments(prev => [...restoredImages, ...prev]);
			} else if (textRef.current.trim().length === 0) {
				setText(restored);
				if (restoredImages.length > 0) setAttachments(prev => [...prev, ...restoredImages]);
			} else {
				return;
			}
			requestAnimationFrame(() => {
				taRef.current?.focus();
				autosize(taRef.current);
			});
		};
		window.addEventListener("musepi-gui-restore-prompt", onRestore);
		return () => window.removeEventListener("musepi-gui-restore-prompt", onRestore);
	}, []);

	// Keep the textarea aware of focus mode (autosize defers to flex fill).
	useEffect(() => {
		const ta = taRef.current;
		if (!ta) return;
		ta.setFocused(focused === true);
		autosize(ta);
	}, [focused]);

	return (
		<div
			className={`gui-composer${focused ? " gui-composer--focused" : ""}`}
			ref={el => {
				quotaAnchorRef(el);
				contextAnchorRef(el);
			}}
		>
			{/* GUI-native /usage result — floating card above the composer
			 * (user direction: query results belong near the input, not a
			 * modal dialog). Portaled + fixed so the surface can't clip it. */}
			{renderQuotaMenu(
				<UsagePanelCard
					data={usagePanel.data}
					loading={usagePanel.loading}
					onRefresh={() => {
						if (!rpc) return;
						setUsagePanel(s => ({ ...s, loading: true }));
						void fetchUsageReports().then(data =>
							setUsagePanel(s => (s.open ? { open: true, loading: false, data } : s)),
						);
					}}
					onClose={closeUsagePanel}
				/>,
			)}
			{/* GUI-native /context — categorized context-window card above
			 * the composer (TUI /context panel parity), floating like /usage. */}
			{contextPanel
				? renderContextMenu(
						<ContextUsageCard
							data={contextPanel.data}
							loading={contextPanel.loading}
							thresholdBusy={thresholdBusy}
							thresholdError={thresholdError}
							onThresholdChange={writeThresholdPercent}
							onThresholdReset={resetThresholdPercent}
							onThresholdSwitchToPercent={switchThresholdToPercent}
							onClose={() => setContextPanel(s => (s ? { ...s, open: false } : s))}
						/>,
					)
				: null}
			{/* TUI widget/selector parity panels (DialogFrame portals to
			 * document.body; mounted here, not conditionally, so the exit
			 * animation plays — open flags drive them). */}
			<AutoresearchPanel open={arPanel} onClose={closeArPanel} rpc={rpc} cwd={cwd} />
			<DebugToolsPanel open={debugPanel} onClose={closeDebugPanel} rpc={rpc} sessionId={sessionId} />
			{/* Plan review panel (TUI plan-approval overlay parity): plan file +
			 * approve/refine/exit, anchored under the plan chip. */}
			{planOpen
				? renderPlanMenu(
						<PlanPanel
							rpc={rpc}
							sessionId={sessionId}
							onClose={() => setPlanOpen(false)}
							onChanged={refreshModes}
						/>,
					)
				: null}
			{/* Agent status is carried by the send button itself (三合一). The separate
			 * status line is gone; only the compaction spinner remains while compacting. */}
			{compacting && showsCompactionMarks && <CompactionStatusLine onCancel={cancelCompaction} />}
			<ComposerFrame
				frameOnly={focused || quotes.length > 0}
				textLength={text.length}
				onEditTextAttachment={onEditPaste}
				voiceActive={
					dictation.phase === "recording" || dictation.phase === "transcribing" ? dictation.phase : undefined
				}
				onVoiceHoldStart={() => {
					if (dictation.phase === "idle") void voiceSetup.onToggle();
				}}
				voiceDock={
					<VoiceOverlays dictation={dictation} modelKey={sttModelKey} dialog={voiceSetup.dialog} showHint />
				}
				belowRow={
					hideDecorations ? null : (
						<>
							{/* conversation.composer.dock 座位槽：输入卡下方、整行居中的一条——读数类
							 * 插件（性能与用量）属于 composer 的页脚行，跟在输入卡之后，
							 * 不占用上方 dock 的状态行，也不会压在对话内容上。 */}
							{composerDockItems.length > 0 && (
								<div className="gui-composer-below-dock">
									<SlotHost
										rpc={rpc}
										registryRpc={slotRegistryRpc}
										slot={COMPOSER_DOCK_SLOT}
										sessionId={sessionId}
										cwd={cwd}
									/>
								</div>
							)}
							{/* conversation.input.overlay / conversation.input.requestDraft / conversation.input.for 座位槽。 */}
							<SlotHost
								rpc={rpc}
								registryRpc={slotRegistryRpc}
								slot={COMPOSER_OVERLAY_SLOT}
								sessionId={sessionId}
								cwd={cwd}
							/>
							<SlotHost
								rpc={rpc}
								registryRpc={slotRegistryRpc}
								slot={COMPOSER_REQUEST_DRAFT_SLOT}
								sessionId={sessionId}
								cwd={cwd}
							/>
							<SlotHost
								rpc={rpc}
								registryRpc={slotRegistryRpc}
								slot={COMPOSER_FOR_SLOT}
								sessionId={sessionId}
								cwd={cwd}
							/>
						</>
					)
				}
				onAnnotated={text => {
					setText(prev => (prev ? `${prev}\n${text}` : text));
					requestAnimationFrame(() => autosize(taRef.current));
				}}
				// The selection-capture module excludes
				// selections inside the composer (Cmd/Ctrl+L must not re-quote
				// what is being typed).
				chatInput
				shellHeader={shellHeader}
				snow={!hideDecorations}
				petStage={
					petsAllowed && pet.enabled && petStageConfig.enabled && companionPlacementShowsComposer(pet.mode) ? (
						<MultiPetStage working={working} petSize={44} />
					) : null
				}
				pet={
					petsAllowed && pet.enabled && !petStageConfig.enabled && companionPlacementShowsComposer(pet.mode)
						? ({ hovered, reaction }) => (
								// Poking the pet is a local, momentary override of the
								// agent-derived mood: it never touches the session state,
								// and it always falls back to the real mood on release.
								//
								// `size` is only the fallback box — the docked footprint
								// comes from `.gui-composer-pet`'s container clamp, so the
								// face never falls below legibility and the pet never
								// outgrows the input's edge. See CompanionArt: the call site
								// must NOT size the builtin SVG, because an inline style
								// outranks that clamp.
								//
								// Reactions: every poke plays a random pick from the FULL
								// interaction set, never the same one twice in a row (see
								// ComposerPetState.reaction). Hover stays a mood because
								// it is ambient, not a reaction.
								<CompanionArt
									mood={hovered ? "hover" : (companionMood ?? "rest")}
									// The state is dropped while hovered: hover is a
									// pointer state, and showing a session's thinking
									// lights under a hover lift reads as two things
									// happening at once.
									state={hovered ? null : (companionState ?? null)}
									// The docked pet is clamped to 34–46px
									// (.gui-composer-pet) — the bottom of the "full"
									// tier, where every effect still resolves (the
									// smallest ribbon is ~2.4px tall there).
									tier="full"
									art={pet.art}
									size={30}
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
				// Agent-working glow (user: welcome shows the beam on focus,
				// the session composer shows it while the agent works).
				hero
				heroActive={working}
				enhancing={enhance === "enhancing"}
				attachments={attachments}
				{...attachmentChipActions({
					attachments,
					setAttachments,
					setText,
					editorRef: taRef,
					setSketch,
					openAddMenu: () => anyPickRef.current?.click(),
				})}
				// Status row above the input: the message queue and the running
				// subagent swarm. Session todos and the background-job HUD moved
				// into the agent island (they are session status, not input state).
				aboveRow={
					<div className="gui-composer-above">
						{/* conversation.input.dock 座位槽：输入卡上方的整行条目。 */}
						<SlotHost
							rpc={rpc}
							registryRpc={slotRegistryRpc}
							slot={COMPOSER_INPUT_DOCK_SLOT}
							sessionId={sessionId}
							cwd={cwd}
						/>
						{composerLeftItems.length > 0 || activeTask ? (
							<div className="gui-composer-dock">
								{/* conversation.input.left chips share the status row with the
								 * queue/swarm chips. */}
								<SlotHost
									rpc={rpc}
									registryRpc={slotRegistryRpc}
									slot={COMPOSER_LEFT_SLOT}
									sessionId={sessionId}
									cwd={cwd}
								/>
								{/* conversation.input.activity 座位槽:
								 * 进行中的活动(子代理、后台任务)的扩展视图。 */}
								<SlotHost
									rpc={rpc}
									registryRpc={slotRegistryRpc}
									slot={COMPOSER_ACTIVITY_SLOT}
									sessionId={sessionId}
									cwd={cwd}
								/>
								{/* conversation.input.plan 座位槽:
								 * 计划模式旁的扩展控件。 */}
								<SlotHost
									rpc={rpc}
									registryRpc={slotRegistryRpc}
									slot={COMPOSER_PLAN_SLOT}
									sessionId={sessionId}
									cwd={cwd}
								/>
								{activeTask && (
									<div className="gui-mode-row gui-mode-row--status">
										<SwarmChip
											open={swarmOpen}
											onToggle={() => setSwarmOpen(v => !v)}
											anchorRef={swarmAnchorRef}
											menu={renderSwarmMenu(
												<div
													className="gui-swarm-popup-card"
													role="region"
													aria-label={t("tools.swarmMembers")}
												>
													<SwarmCardPreview
														details={
															(activeTask.partialResult as { details?: unknown } | null | undefined)
																?.details
														}
														host={swarmHost}
													/>
												</div>,
											)}
										/>
										<SubagentMiniPets count={countRunningSubagents(activeTask.partialResult)} size={22} />
									</div>
								)}
							</div>
						) : null}
						{/* Pending-message queue (TUI /queue parity): inline docked card
						 * above the input, expanded by default; collapsing morphs it into
						 * a compact summary pill. */}
						{queued && queued.count > 0 && (
							<QueuePanel
								inline
								expanded={queueOpen}
								onToggleExpanded={() => setQueueOpen(v => !v)}
								queued={queued}
								onSend={sendQueued}
								onPop={popQueued}
								onEdit={editQueued}
								onDelete={deleteQueued}
								onClear={clearQueued}
								onReorder={reorderQueued}
								onTogglePause={toggleQueuePaused}
							/>
						)}
					</div>
				}
				footerLeft={
					<>
						{/* conversation.input.attachments 座位槽:
						 * 附件区——待发附件的清单、扫描、批量操作。 */}
						<SlotHost
							rpc={rpc}
							registryRpc={slotRegistryRpc}
							slot={COMPOSER_ATTACHMENTS_SLOT}
							sessionId={sessionId}
							cwd={cwd}
						/>
						<AttachMenu
							goalMode={modes?.goalMode?.enabled === true || goalArmed}
							planMode={modes?.planMode === true}
							onToggleGoal={toggleGoalMode}
							onTogglePlan={togglePlanMode}
							onGuidedGoal={() => {
								// TUI /guided-goal parity: the agent interviews the
								// user in chat, then creates the goal. The current
								// draft — plus any staged quotes/attachments — rides
								// along as the rough objective via the shared
								// startGuidedGoal path (the typed /guided-goal
								// command lands there too); a failed start keeps
								// the draft and surfaces the daemon's wording.
								startGuidedGoal(text.trim());
							}}
							onPickImages={files => void addFiles(files)}
							onPickFiles={files => void addFiles(files)}
							onSketch={() => setSketch({ open: true, editId: null, initial: null, scene: null })}
							onCaptureScreen={openCapture}
							rpc={rpc}
							sessionId={!welcome ? sessionId : null}
							cwd={cwd}
							onFocusComposer={() => taRef.current?.focus()}
							onInsert={token =>
								insertComposerToken(taRef.current, token, setText, next => {
									onSlashInput(next);
									onAtInput(next);
								})
							}
						/>
						{/* (The interactive 队列 toggle chip lives in the status dock
						 * above — the old informational toolbar chip was a duplicate
						 * badge and is gone.) */}
						{/* Focus mode sits between the attach menu and the model
						 * slot. The active chat's model and thinking selectors
						 * moved to the agent info tab (the capsule opens it), so
						 * the input row keeps only what acts on the message being
						 * written. A surface with no capsule — the side session —
						 * asks for the chip to get its model selector back; the
						 * thinking segment appears only when the host supplies
						 * `onSetThinking`, which the side session does not. */}
						{onToggleFocus && <FocusButton focused={focused ?? false} onPress={onToggleFocus} />}
						{keepModelChip ? (
							<ModelThinkingCapsule
								rpc={rpc}
								sessionId={sessionId}
								presetModelId={presetModelId}
								currentModelId={contextUsage?.model ?? null}
								thinkingLevel={thinkingLevel}
								thinkingConfigLevel={thinkingConfigLevel}
								thinkingCeiling={thinkingCeiling}
								thinkingEfforts={thinkingEfforts}
								allowSetDefault
								onAddProvider={onAddProvider}
								onModelSelect={pick => {
									if (pick) onModelChange?.(pick);
									// The daemon publishes the new `contextUsage` projection on
									// `model_changed`; the full facets are re-read here
									// because a route switch can change the threshold
									// scope too.
									loadUsageDetails();
								}}
								onSetThinking={onSetThinking}
							/>
						) : null}
						<AgentPresetChip rpc={rpc} value={activeAgentPreset} options={agentPresets} cwd={cwd ?? null} />
						{/* conversation.input.model 座位槽:
						 * 模型选择器旁的事实位——积分余额、模型配额、该模型的
						 * 专属控件都挂这里,而不是挤进模型菜单里。 */}
						<SlotHost
							rpc={rpc}
							registryRpc={slotRegistryRpc}
							slot={COMPOSER_MODEL_SLOT}
							sessionId={sessionId}
							cwd={cwd}
						/>
						{/* Design-style select (M3.7b §3, WorkBuddy footer-pill
						 * parity): the pick writes via session.setDesignSystem;
						 * the daemon injects the resolved system's brief
						 * section — no sentence lands in the composer. */}
						{isDesignSession && (
							<DesignStyleSelect systems={designSystems} selected={designStyle} onPick={pickDesignStyle} />
						)}

						{/* Mode chips sit IN the button row, right of the thinking
						 * selector (not above the input): plan state is one
						 * of the composer's toggles (workbench goals live on the agent island). */}
						{modes?.planMode === true && (
							<div ref={planAnchorRef}>
								<PlanChip onOpen={() => setPlanOpen(true)} />
							</div>
						)}
						{hasText && (
							<EnhanceButton
								state={enhance}
								onToggle={() => {
									if (enhance === "enhancing") return;
									if (enhance === "enhanced") {
										setEnhance("idle");
										return;
									}
									runEnhance();
								}}
							/>
						)}
					</>
				}
				footerRight={
					<>
						{/* conversation.input.right 座位槽:
						 * 扩展声明 conversation.input.right 槽位即注入工具栏右端。 */}
						<SlotHost
							rpc={rpc}
							registryRpc={slotRegistryRpc}
							slot={COMPOSER_RIGHT_SLOT}
							sessionId={sessionId}
							cwd={cwd}
						/>
						{/* Approval mode (input permission-picker):
						 * the daemon re-reads tools.approvalMode on every tool call. */}
						<ApprovalModeButton rpc={rpc} />
						{/* conversation.input.permission 座位槽:
						 * 权限模式旁——与「本次调用允许什么」相关的扩展控件。 */}
						<SlotHost
							rpc={rpc}
							registryRpc={slotRegistryRpc}
							slot={COMPOSER_PERMISSION_SLOT}
							sessionId={sessionId}
							cwd={cwd}
						/>
						{(effectiveContextUsage != null || Boolean(sessionId && rpc)) && (
							<ContextRing
								percent={effectiveContextUsage?.percent ?? 0}
								tokens={effectiveContextUsage?.tokens ?? null}
								contextWindow={effectiveContextUsage?.contextWindow ?? null}
								threshold={usageDetails}
								thresholdBusy={thresholdBusy}
								thresholdError={thresholdError}
								onThresholdChange={writeThresholdPercent}
								onThresholdReset={resetThresholdPercent}
								onThresholdSwitchToPercent={switchThresholdToPercent}
								onCompact={effectiveContextUsage != null ? compactContext : undefined}
								compacting={compacting}
								compactFailed={compactFailed}
								snapcompact={usageDetails?.snapcompact ?? null}
								usage={usageDetails?.usage ?? contextUsage?.usage ?? null}
								anchored={usageDetails?.breakdown?.anchored ?? null}
								onOpenChange={handleRingOpen}
								fetchQuota={fetchUsageQuota}
							/>
						)}
						<QuotaPillButton rpc={rpc} sessionId={sessionId} />
						{/* Mic: a state icon only. The clock, the level and the phase
						 * all live in the in-input dictation strip. */}
						<VoiceButton
							state={dictation.phase}
							disabled={!sttEnabled}
							onToggle={() => void voiceSetup.onToggle()}
						/>
						{/* 四合一 send control:
						 * idle + empty + voice → live voice conversation button;
						 * idle + content → send; working → live agent state pill
						 * (dot-matrix + morphing label), hover reveals stop. */}
						{!working && <RetryButton busy={retryBusy} none={retryNone} onPress={retryLastTurn} />}
						<SendOrStopButton
							canSend={canSend}
							busy={enhance === "enhancing"}
							working={working}
							hasContent={
								text.trim().length > 0 ||
								quotes.length > 0 ||
								attachments.length > 0 ||
								sideQuestionRefs.length > 0
							}
							voiceMode={voiceMode}
							onToggleVoiceMode={onToggleVoiceMode}
							onPress={() => send()}
							onQueue={() => send(false, true)}
							onStop={() => {
								tapFeedback(2);
								onStop();
							}}
						/>
					</>
				}
			>
				{voiceCall && onEndVoiceCall ? (
					<VoiceCallPanel
						call={voiceCall}
						collapsed={voiceCallCollapsed === true}
						onToggleCollapse={onToggleVoiceCallCollapse ?? (() => {})}
						onToggleMute={onToggleVoiceCallMute ?? (() => {})}
						onToggleSpeakerMute={onToggleVoiceCallSpeakerMute ?? (() => {})}
						onOpenSettings={onOpenVoiceSettings}
						onEnd={onEndVoiceCall}
					/>
				) : voiceCallState && onEndVoiceCall ? (
					<VoiceCallBar state={voiceCallState} onEnd={onEndVoiceCall} />
				) : null}
				<HeightMorph
					morphKey={`${correctionSuggestion ? "correction" : ""}|${slashNotice ? slashNotice.level + slashNotice.text : ""}`}
					fade={false}
				>
					{correctionSuggestion && (
						<div className="gui-dictation-correction" role="status">
							<span className="gui-dictation-correction-text">
								{tLoose("Correction suggestion")}: “{correctionSuggestion.from}” → “{correctionSuggestion.to}”
							</span>
							<button type="button" className="gui-dictation-correction-btn" onClick={addCorrectionPair}>
								{tLoose("Add as replacement")}
							</button>
							<button
								type="button"
								className="gui-dictation-correction-btn"
								onClick={() => setCorrectionSuggestion(null)}
							>
								{tLoose("Dismiss")}
							</button>
						</div>
					)}
					{slashNotice && (
						<SlashNotice level={slashNotice.level} text={slashNotice.text} markdown={slashNotice.markdown} />
					)}
				</HeightMorph>
				<SlashCommandTip text={text} commands={slashCmds} />
				{magicKeywords.enabled && (
					<MagicKeywordTip
						text={text}
						enabled={{
							ultrathink: magicKeywords.ultrathink,
							orchestrate: magicKeywords.orchestrate,
							workflow: magicKeywords.workflow,
						}}
					/>
				)}
				{editingPaste && (
					<LongPasteDialog
						lineCount={editingPaste.text.split("\n").length}
						charCount={editingPaste.text.length}
						text={editingPaste.text}
						onSave={text => {
							saveEditedPaste({ id: editingPaste.id, text, attachments, setAttachments, rpc });
							setEditingPaste(null);
						}}
						onDismiss={() => setEditingPaste(null)}
					/>
				)}
				{(activePanelChip || dismissedPanelChip) && (
					<div className="gui-panel-context-row">
						{activePanelChip ? (
							<span className="gui-panel-context-chip" title={activePanelChip.detail}>
								<button type="button" className="gui-panel-context-chip-main" onClick={focusActivePanelTarget}>
									<Icon
										name={
											activePanelChip.kind === "browser"
												? "global"
												: activePanelChip.kind === "review"
													? "history"
													: activePanelChip.kind === "mcp-app"
														? "apps-2-ai"
														: "file-text"
										}
										className="h-3 w-3 shrink-0"
									/>
									<span className="gui-panel-context-chip-label">{activePanelChip.label}</span>
								</button>
								<button
									type="button"
									className="gui-panel-context-dismiss"
									onClick={() => dismissActivePanelContext()}
									aria-label={`${t("settings.close")}: ${activePanelChip.label}`}
								>
									<Icon name="close" className="h-2.5 w-2.5" />
								</button>
							</span>
						) : dismissedPanelChip ? (
							<button
								type="button"
								className="gui-panel-context-chip gui-panel-context-chip--dismissed"
								title={dismissedPanelChip.detail}
								aria-label={dismissedPanelChip.detail}
								onClick={() => restoreActivePanelContext()}
							>
								<Icon name="add" className="h-3 w-3 shrink-0" />
								<span className="gui-panel-context-chip-label">{dismissedPanelChip.label}</span>
							</button>
						) : null}
					</div>
				)}
				{sideQuestionRefs.length > 0 && (
					<div className="gui-btw-ref-chips" data-side-question-refs="">
						{sideQuestionRefs.map((refChip, idx) => (
							<span
								key={refChip.key}
								className="gui-btw-ref-chip"
								data-side-question-ref-chip=""
								title={`${refChip.title}\n${refChip.answerSnippet}`}
							>
								<GitBranch size={12} className="gui-btw-ref-chip-icon" aria-hidden="true" />
								<span className="gui-btw-ref-chip-title">{refChip.title}</span>
								<span className="gui-btw-ref-chip-snippet">“{refChip.answerSnippet}”</span>
								<button
									type="button"
									className="gui-btw-ref-chip-remove"
									aria-label={t("transcript.btwRefRemove")}
									title={t("transcript.btwRefRemove")}
									onClick={() => setSideQuestionRefs(prev => prev.filter((_, i) => i !== idx))}
								>
									<X size={11} />
								</button>
							</span>
						))}
					</div>
				)}
				{quotes.length > 0 && (
					<QuoteCards
						contexts={quotes}
						onRemove={i => {
							handledQuoteCountRef.current = 0;
							onQuotesChange(quotes.filter((_, j) => j !== i));
						}}
						onChange={(index, context) => onQuotesChange(quotes.map((item, i) => (i === index ? context : item)))}
					/>
				)}
				{/* Attachment-row "+" card target: all-types picker (no accept
				 *  restriction; files ride via fs.write). */}
				<input
					ref={anyPickRef}
					type="file"
					multiple
					hidden
					onChange={e => {
						const files = e.target.files ? [...e.target.files] : [];
						if (files.length > 0) void addFiles(files);
						e.target.value = "";
					}}
				/>
				<SharedComposerEditorSlot
					variant="session"
					dataComposerInput
					editorRef={el => {
						taRef.current = el;
						menuAnchorRef(el?.dom ?? null);
					}}
					value={text}
					focused={focused}
					className="gui-composer-editor gui-composer-editor--session"
					placeholder={
						// While dictating, the composer's job is "speak" — the state line
						// already says so, and a "what you could type" hint underneath it
						// is a second instruction competing with the first.
						dictation.phase !== "idle"
							? ""
							: (historyPreview ?? shownSuggestion) !== null
								? ""
								: composerPlaceholder({
										surface: "session",
										working,
										attachmentCount: attachments.length,
										hasConversation: (entries?.length ?? 0) > 0,
										designPlaceholder: isDesignSession ? t("composer.designEmptyPlaceholder") : null,
									})
					}
					spellCheck={spellcheckEnabled()}
					composingRef={composingRef}
					onChange={intake.onChange}
					onKeyDown={onKeyDown}
					onPaste={intake.onPaste}
					onDragOver={intake.onDragOver}
					onDrop={intake.onDrop}
					marks={marks}
					resolveMention={resolveMention}
					onMentionClick={intake.onMentionClick}
					suggestion={historyPreview ?? shownSuggestion}
					suggestionDirection={historyMotion.seq > 0 ? historyMotion.dir : null}
					suggestionKey={historyMotion.seq}
					acceptHint={historyPreview !== null ? "tab" : t("composer.promptSuggestionAccept")}
				/>
				{renderFloatMenu(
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
						botPhotos={botPhotos}
					/>,
				)}
			</ComposerFrame>
			{sketch.open && (
				<SketchPad
					initialImage={sketch.initial}
					initialScene={sketch.scene}
					onClose={closeSketch}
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
		</div>
	);
}
