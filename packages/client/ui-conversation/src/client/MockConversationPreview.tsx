/*
 * MockConversationPreview — the simulated conversation view shared by
 * Settings → 外观 (the page's hero) and Settings → 语音 「语音测试」. Both
 * pages need a small mock chat that tracks the REAL transcript markup (the
 * same tr-* classes the chat surface renders), so a setting toggle reads in
 * the preview exactly as it lands in a conversation:
 *
 *  - one agent island (.gui-agent-island, the real control) over the
 *    rows: its orb follows the avatar toggle while the status text stays, so
 *    the toggle previews what it does in the chat (the user picture lives in
 *    the rail's account entry and is not part of this preview)
 *  - user messages: .tr-row--user right-side bubble (the transcript's user
 *    row) with an EMPTY gutter, like the real chat
 *  - assistant messages: .tr-row--assistant with an empty gutter + optional
 *    row actions (the voice test mounts its read-aloud button there, same
 *    .tr-action slot the transcript's speak button uses)
 *  - a 活动 fold row (.tr-round-fold, the real fold classes) between the
 *    sample turns; `activity` picks the resting (collapsed) or opened form
 *  - the composer card mock (.gui-effect-preview-composer, the frosted-glass
 *    look of the real input frame); voice overrides it with a live mic
 *
 * `framed` turns the whole scene into the session card itself (appearance
 * hero): the chat surface, the island floating over the head band and the
 * composer docked on the bottom edge. The default is the plain settings box.
 *
 * Message bodies render through the shared Markdown component — the same
 * renderer chat uses — so the preview shows real markdown (the voice TTS
 * sample leans on this for its code block).
 */
import {
	countGraphemes,
	graphemeSpans,
	Markdown,
	nextStep,
	type RpcClient,
	STREAMING_REVEAL_FRAME_MS,
	sliceGraphemes,
	TAIL_RENDERERS,
	ThemeWallpaperLayer,
	t,
} from "@musepi/client-core";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import "./preview";
import { ComposerFrostCorners, ComposerSnowCap } from "@musepi/client-core/src/components/ComposerSnowOverlay";
import { type LivePhrase, livePhraseFor } from "@musepi/client-core/src/components/transcript/live-phrase";
import { TailPresence } from "@musepi/client-core/src/components/transcript/TailPresence";
import { agentDisplayName, agentRoleLabel, DEFAULT_AGENT_ROLE } from "@musepi/client-core/src/lib/agent-role";
import type { ApprovalRequest } from "@musepi/client-core/src/lib/approval-request";
import type { ComposerInputStyle } from "@musepi/client-core/src/lib/composer-input-style";
import { useMorphWidth } from "@musepi/client-core/src/lib/scene-morph";
import { useComposerVoiceHold } from "@musepi/client-core/src/lib/use-composer-voice-hold";
import { IslandDeck, type IslandPodModel } from "@musepi/client-ui-agents/src/client/island-deck";
import {
	approvalsIslandPod,
	sessionGoalIslandPod,
	todoIslandPod,
} from "@musepi/client-ui-agents/src/client/island-pods";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import type { GoalDetail } from "@musepi/client-ui-composer/src/composer/goal-detail-card";
import type { TodoPhaseView } from "@musepi/client-ui-composer/src/composer/todo-panel";
import { Icon, useSeasonalTouches } from "@musepi/client-ui-primitives";
import { heroAudio } from "./hero-audio";

/**
 * Five-beat continuous showcase reel for Settings → Appearance Hero:
 * prompt → working (real TodoPanel pod) → goal (real GoalDetailCard pod) →
 * approval (real ApprovalCard pod with review warning) → reply (streaming).
 */
export type MockHeroScene = "prompt" | "working" | "goal" | "approval" | "reply";

const previewNoop = (): void => {};

function previewGoalDetail(): GoalDetail {
	return {
		enabled: true,
		objective: t("general.goalSurfacePreviewObjective"),
		status: "active",
		tokensUsed: 123_400,
		tokenBudget: 200_000,
		timeUsedSeconds: 754,
	};
}

const previewGoalRpc = {
	request: async (): Promise<unknown> => previewGoalDetail(),
} as unknown as RpcClient;

function previewTodoPhases(): TodoPhaseView[] {
	return [
		{
			name: t("general.heroSampleTodoPhase"),
			done: 2,
			total: 3,
			tasks: [
				{ content: t("general.heroSampleTodo1"), status: "completed" },
				{ content: t("general.heroSampleTodo2"), status: "completed" },
				{ content: t("general.heroSampleTodo3"), status: "in_progress" },
			],
		},
	];
}

function previewApprovalRequest(): ApprovalRequest {
	return {
		requestId: "hero-preview-approval",
		tool: "bash",
		prompt: `Allow bash\nCommand: rm -rf .tmp/preview-cache`,
		review: {
			decision: "reject",
			reasonCode: "policy-denied",
			reason: t("general.heroSampleApprovalReason"),
			riskLevel: "high",
			model: "magpie/decider",
		},
	};
}

/**
 * Agent island for the mock — the real `.gui-agent-island-body` + `.gui-agent-island`
 * + real `IslandDeck` + `useMorphWidth`, so width & height morphs and every
 * expanded pod card (`TodoPanel`, `GoalDetailCard`, `ApprovalCard`) are the exact
 * live components from the chat surface.
 */
function MockAgentIsland({
	showAvatar = true,
	heroScene,
	promptSubmitted = false,
	openPodId = null,
	approvalResolved = false,
}: {
	showAvatar?: boolean;
	heroScene?: MockHeroScene;
	promptSubmitted?: boolean;
	openPodId?: string | null;
	approvalResolved?: boolean;
}): ReactNode {
	const role = DEFAULT_AGENT_ROLE;
	const displayName = agentDisplayName(role);
	const roleLabel = agentRoleLabel(role);
	const bodyRef = useRef<HTMLDivElement | null>(null);

	const pods = useMemo<IslandPodModel[]>(() => {
		if (!heroScene || heroScene === "prompt" || heroScene === "reply") return [];
		if (heroScene === "working") {
			const pod = todoIslandPod({
				phases: previewTodoPhases(),
				total: 3,
				done: 2,
				hasActive: true,
				current: t("general.heroSampleTodo3"),
				appendText: "",
				onAppendChange: previewNoop,
				onOp: previewNoop,
			});
			return pod ? [pod] : [];
		}
		if (heroScene === "goal") {
			const pod = sessionGoalIslandPod({
				detail: previewGoalDetail(),
				rpc: previewGoalRpc,
				sessionId: "hero-preview",
				onChanged: previewNoop,
				onClose: previewNoop,
			});
			return pod ? [pod] : [];
		}
		if (approvalResolved) return [];
		const pod = approvalsIslandPod({
			count: 1,
			approvals: [previewApprovalRequest()],
			onJump: previewNoop,
			onDecide: previewNoop,
			onAllowForSession: previewNoop,
			onAlwaysAllow: previewNoop,
		});
		return pod ? [pod] : [];
	}, [heroScene, approvalResolved]);

	useMorphWidth(bodyRef, `hero:${heroScene ?? "static"}:${openPodId ?? ""}:${approvalResolved ? "1" : "0"}`, {
		maxWidth: 420,
	});

	const isIdlePrompt = !heroScene || (heroScene === "prompt" && !promptSubmitted);
	const waitingApproval = heroScene === "approval" && !approvalResolved;
	const statusAttr = isIdlePrompt
		? "idle"
		: waitingApproval
			? "waiting"
			: heroScene === "reply"
				? "streaming"
				: "working";
	const orbState = isIdlePrompt
		? "listening"
		: waitingApproval
			? "waiting"
			: heroScene === "reply"
				? "composing"
				: "working";
	const statusText = isIdlePrompt
		? t("general.agentIslandIdle")
		: heroScene === "prompt"
			? t("general.agentIslandWorking")
			: heroScene === "working"
				? t("general.agentIslandRunningTool", { tool: "bash" })
				: heroScene === "goal"
					? t("general.goalStatusActive")
					: waitingApproval
						? t("settings.approvalReviewSuggestedDeny")
						: t("general.agentIslandWorking");

	return (
		<div className="gui-effect-preview-identity">
			<div
				ref={bodyRef}
				className="gui-agent-island-body gui-liquid-glass gui-pane-regular"
				style={{ position: "relative", left: "auto", top: "auto", transform: "none" }}
			>
				<div
					className="gui-agent-island"
					data-agent-status={statusAttr}
					data-agent-role={role.id}
					title={displayName}
				>
					<span className="gui-agent-island-avatar">
						{showAvatar && <AgentAvatar state={orbState} size={28} />}
					</span>
					<span className="gui-agent-island-copy">
						<span className="gui-agent-island-line">
							<span className="gui-agent-island-name">{displayName}</span>
							{roleLabel !== displayName && <span className="gui-agent-role-tag">{roleLabel}</span>}
						</span>
						<span className="gui-agent-island-meta">
							<span className="gui-agent-island-dot" aria-hidden="true" />
							<span className="gui-agent-island-status">{statusText}</span>
							{isIdlePrompt && (
								<>
									<span className="gui-agent-island-sep" aria-hidden="true" />
									<span className="gui-agent-island-time">{t("transcript.justNow")}</span>
								</>
							)}
						</span>
					</span>
				</div>
				{heroScene && <IslandDeck pods={pods} openId={openPodId} onToggle={previewNoop} />}
			</div>
		</div>
	);
}

/** Mock user message — the transcript's user-row markup (right-aligned
 *  bubble); body goes through the shared Markdown renderer. The gutter is
 *  empty like the real chat, where the user picture lives in the rail's
 *  account entry. `showAvatar` is accepted for existing callers (the voice
 *  page) and no longer affects the row. */
export function MockUserRow({ markdown }: { markdown: string; showAvatar?: boolean }): ReactNode {
	return (
		<div className="tr-row tr-row--user">
			<div className="tr-gutter" />
			<div className="tr-body">
				<Markdown text={markdown} />
			</div>
		</div>
	);
}

/** Mock assistant message — the transcript's assistant-row markup with an
 *  empty gutter (the orb is the island above); `actions` mounts into the
 *  real .tr-actions slot (voice passes its read-aloud button there).
 *  `showAvatar` is accepted for existing callers and no longer affects the
 *  row. */
export function MockAssistantRow({
	markdown,
	actions,
}: {
	markdown: string;
	showAvatar?: boolean;
	actions?: ReactNode;
}): ReactNode {
	return (
		<div className="tr-row tr-row--assistant">
			<div className="tr-gutter" />
			<div className="tr-body">
				<Markdown text={markdown} />
			</div>
			{actions !== undefined && <div className="tr-actions">{actions}</div>}
		</div>
	);
}

/** Mock 活动 fold header — the real .tr-round-fold summary row (boxed
 *  chevron + 活动 label + what-happened segments) a completed round folds
 *  into, so the preview shows the current collapsed-round styling.
 *  `open` renders the OPENED form (rotated chevron + expanded class), so the
 *  preview shows both states of the control rather than only the collapsed
 *  one the user actually clicks on. */
export function MockActivityFoldRow({ open = false }: { open?: boolean }): ReactNode {
	return (
		<div className={`tr-round-fold${open ? " tr-round-fold--open" : ""}`} role="presentation">
			<span className="tr-round-fold-icon" aria-hidden>
				<ChevronRight size={12} />
			</span>
			<span className="tr-round-fold-label">{t("agents.activity")}</span>
			<span className="tr-round-fold-bar" aria-hidden />
			<span className="tr-round-fold-changes">
				<span className="tr-round-fold-changes-files">{t("transcript.roundChangedWithCount", { count: "3" })}</span>
				<span className="tr-round-fold-add">+24</span>
				<span className="tr-round-fold-remove">−7</span>
			</span>
			<span className="tr-round-fold-sep">·</span>
			<span>{t("transcript.roundCommandsWithCount", { count: "2" })}</span>
		</div>
	);
}

/** Mock 活动 block: the rounded summary header a completed round folds into,
 *  plus — when `open` — the process rows it reveals. The row stays a plain
 *  `.tr-row--assistant` (no `--railed`): the preview has no per-row orb rail,
 *  so reserving one indented the fold header 40px past the reply it belongs
 *  to (W525). All preview rows keep the same empty-gutter column. */
function MockActivity({
	open,
	visibleRows = 4,
	customRows,
}: {
	open: boolean;
	visibleRows?: number;
	customRows?: string[];
}): ReactNode {
	const rows = customRows ?? [
		t("general.previewActivityEdit"),
		t("general.previewActivityCommand"),
		t("general.previewActivityRead"),
	];
	const showMore = !customRows && visibleRows >= 4;
	return (
		<div className="tr-row tr-row--assistant">
			<div className="tr-gutter" />
			<div className="tr-body">
				<MockActivityFoldRow open={open} />
				{open && visibleRows > 0 && (
					<div className="tr-activity-preview-rows">
						{rows.slice(0, visibleRows).map((row, i) => (
							<div key={i} className="tr-activity-preview-row gui-hero-row-enter">
								{row}
							</div>
						))}
						{showMore && (
							<div className="tr-live-more gui-hero-row-enter">
								{t("tools.moreLinesWithCount", { count: "6" })}
							</div>
						)}
					</div>
				)}
			</div>
		</div>
	);
}

/** Mock composer card — the concentric outer shell + frosted inner card.
 *  Mirrors the real ComposerFrame geometry and live Seasonal Touches state. */
export function MockComposer({
	mic,
	input,
	overlays,
	inputStyle = "frame",
	voiceActive,
	onVoiceHoldStart,
	focused = false,
	sendPressed = false,
	suppressSeasonal = false,
}: {
	mic?: ReactNode;
	/** Input-area override; defaults to the localized placeholder. */
	input?: ReactNode;
	/** Live-state surfaces docked above the shell (the real composer's
	 *  VoiceOverlays slot), kept outside the inner frame so frost corners
	 *  and overflow clipping never interfere. */
	overlays?: ReactNode;
	/** Render the mock in the chosen composer form. */
	inputStyle?: ComposerInputStyle;
	/** Active voice phase driving the preview shell's luminous edge glow. */
	voiceActive?: "recording" | "transcribing";
	/** Callback fired after a stationary long-press inside the preview composer. */
	onVoiceHoldStart?: () => void;
	/** Highlight composer border when clicked by the Hero virtual pointer. */
	focused?: boolean;
	/** Momentary press highlight when the Hero virtual pointer clicks Send. */
	sendPressed?: boolean;
	/** Omit seasonal snow cap and corner frost when a caller explicitly disables them. */
	suppressSeasonal?: boolean;
}): ReactNode {
	const seasonal = useSeasonalTouches();
	const showSeasonal = seasonal.enabled && !suppressSeasonal;
	const pill = inputStyle === "pill";
	const voiceHold = useComposerVoiceHold({
		enabled: Boolean(onVoiceHoldStart) && !voiceActive,
		onTrigger: onVoiceHoldStart,
	});
	return (
		<div
			// The tray is the floating pane, exactly as in the real ComposerFrame:
			// the inner card is an opaque concentric hairline.
			className={`gui-composer-shell gui-liquid-glass gui-effect-preview-composer-shell${
				pill ? " gui-composer-shell--pill" : ""
			}`}
			data-snow={showSeasonal ? "true" : undefined}
			data-season={showSeasonal ? seasonal.activeSeason : undefined}
			data-voice-active={voiceActive || undefined}
			data-voice-hold={voiceHold.charging ? "charging" : undefined}
			{...voiceHold.handlers}
		>
			{overlays}
			{showSeasonal && <ComposerSnowCap season={seasonal.activeSeason} />}
			<div
				className={`gui-effect-preview-composer gui-composer-frame${pill ? " gui-composer-frame--pill" : ""}${
					focused ? " gui-effect-preview-composer--focused" : ""
				}`}
				data-composer-form={pill ? "pill" : "frame"}
			>
				{showSeasonal && <ComposerFrostCorners textLength={0} season={seasonal.activeSeason} />}
				{pill && (
					<span className="gui-effect-preview-plus" aria-hidden="true">
						+
					</span>
				)}
				<div className="gui-effect-preview-inputrow">
					<span className="gui-effect-preview-input">
						{input ?? (pill ? t("composer.placeholderSession") : t("composer.placeholderWelcome"))}
					</span>
				</div>
				<div className="gui-effect-preview-tools">
					{!pill && (
						<span className="gui-effect-preview-chip">
							<Icon name="sparkling" className="h-3 w-3" />
							{t("settings.agent")}
						</span>
					)}
					<span className="gui-effect-preview-chip">{t("preview statusbar model")}</span>
					{mic}
					{!pill && <span className="gui-effect-preview-spacer" />}
					<span
						className={`gui-effect-preview-send${sendPressed ? " gui-effect-preview-send--pressed" : ""}`}
						aria-hidden
					>
						<Icon name="send-plane" className="h-3.5 w-3.5" />
					</span>
				</div>
			</div>
		</div>
	);
}

/** Smoothly streams the hero's closing assistant reply using the exact same
 *  reveal engine + active typing-effect preset (`musepi-gui-chat-effect` +
 *  `TAIL_RENDERERS` + `gui-chat-no-smooth`) as the live transcript. */
function HeroStreamingReply({
	text,
	audioOn = false,
	onComplete,
}: {
	text: string;
	audioOn?: boolean;
	onComplete?: () => void;
}): ReactNode {
	const smoothOn = (() => {
		try {
			return !document.documentElement.classList.contains("gui-chat-no-smooth");
		} catch {
			return true;
		}
	})();
	const effect = (() => {
		try {
			const v = localStorage.getItem("musepi-gui-chat-effect");
			return v === "burst" || v === "shimmer" || v === "glitch" || v === "flip" || v === "ink" ? v : "typewriter";
		} catch {
			return "typewriter";
		}
	})();
	const total = countGraphemes(text);
	const [shown, setShown] = useState(0);
	const [done, setDone] = useState(false);
	const audioRef = useRef(audioOn);
	audioRef.current = audioOn;
	const onCompleteRef = useRef(onComplete);
	onCompleteRef.current = onComplete;

	useEffect(() => {
		const reduced =
			typeof window !== "undefined" &&
			typeof window.matchMedia === "function" &&
			window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		if (!smoothOn || reduced) {
			setShown(total);
			setDone(true);
			return;
		}
		setShown(0);
		setDone(false);
		let arrived = 0;
		let tickCount = 0;
		let completed = false;
		const arrival = window.setInterval(() => {
			arrived = Math.min(total, arrived + 2 + Math.floor(Math.random() * 2));
			tickCount += 1;
			if (audioRef.current && tickCount % 2 === 1) {
				heroAudio.playStreamTick();
			}
			if (arrived >= total) window.clearInterval(arrival);
		}, 95);
		const reveal = window.setInterval(() => {
			setShown(s => {
				if (s >= total) {
					window.clearInterval(reveal);
					setDone(true);
					if (!completed) {
						completed = true;
						if (audioRef.current) heroAudio.playReplySettle();
						onCompleteRef.current?.();
					}
					return total;
				}
				return Math.min(arrived, s + nextStep(arrived - s));
			});
		}, STREAMING_REVEAL_FRAME_MS);
		return () => {
			window.clearInterval(arrival);
			window.clearInterval(reveal);
		};
	}, [text, total, smoothOn, effect]);

	const display = smoothOn ? sliceGraphemes(text, shown) : text;
	const eff = done ? "typewriter" : effect;
	const effectCls = eff === "shimmer" ? " gui-chat-effect-shimmer" : "";
	const cfg = TAIL_RENDERERS[eff];

	return (
		<div className="tr-row tr-row--assistant gui-hero-row-enter">
			<div className="tr-gutter" />
			<div className="tr-body">
				<div className={`tr-md gui-typewriter${done ? "" : " gui-typewriter--live"}${effectCls}`}>
					<p>
						{!cfg || !smoothOn || done || countGraphemes(display) <= cfg.windowSize ? (
							display || "…"
						) : (
							<>
								{sliceGraphemes(display, countGraphemes(display) - cfg.windowSize)}
								{graphemeSpans(
									display.slice(sliceGraphemes(display, countGraphemes(display) - cfg.windowSize).length),
								).map(({ word }, i) => {
									const r = cfg.render(i, word);
									return r ? (
										<span key={i} className={r.cls} style={r.style}>
											{r.text}
										</span>
									) : (
										<span key={i}>{word}</span>
									);
								})}
							</>
						)}
					</p>
				</div>
			</div>
		</div>
	);
}

/** Assembled simulated conversation: agent island → sample user turn →
 *  活动 fold → sample assistant reply, over the mock composer. Setting
 *  toggles drive the chrome (island orb / info status bar);
 *  `extraMessages` appends rows before the composer (voice accumulates
 *  dictated user messages there); `composer` replaces the static mock input
 *  card with a live one. When `heroScene` is supplied (Settings → 外观 Hero),
 *  the island and transcript play a cohesive 5-beat session showcase using the
 *  real IslandDeck + pod cards. */
export function MockConversationPreview({
	showAvatars = true,
	userMarkdown,
	assistantMarkdown,
	assistantActions,
	extraMessages,
	composer,
	framed = false,
	activity = "expanded",
	inputStyle = "frame",
	heroScene,
	heroAudioOn = false,
}: {
	/** 显示头像 toggle — drives the island's orb (rows carry no avatars). */
	showAvatars?: boolean;
	/** Sample user message (defaults to the appearance sample). */
	userMarkdown?: string;
	/** Sample assistant reply (defaults to the appearance sample). */
	assistantMarkdown?: string;
	/** Extra row actions on the assistant reply (voice: read-aloud). */
	assistantActions?: ReactNode;
	/** Rows appended after the sample assistant reply (voice: dictated turns). */
	extraMessages?: ReactNode;
	/** Composer footer override (voice passes a live-mic composer). */
	composer?: ReactNode;
	/** Render as the session card itself (appearance hero): the surface the
	 *  chat paints, the island floating over the transcript's head band and
	 *  the composer docked at the bottom edge. Off keeps the plain settings
	 *  box the voice test mounts. */
	framed?: boolean;
	/** 活动 fold state. The resting chat shows the collapsed summary, so the
	 *  hero uses it; the opened form demonstrates the revealed process rows. */
	activity?: "collapsed" | "expanded";
	/** Composer form shown by the mock composer (appearance hero passes the
	 *  live input-style preference; voice-test's live-mic mock keeps frame). */
	inputStyle?: ComposerInputStyle;
	/** Choreographed 5-beat session showcase for the appearance hero. */
	heroScene?: MockHeroScene;
	/** Enable action-synchronized Foley sound effects for the Hero showcase. */
	heroAudioOn?: boolean;
}): ReactNode {
	const heroPromptText = t("general.heroSampleUserPrompt");
	const stageRef = useRef<HTMLDivElement | null>(null);
	const [typedLen, setTypedLen] = useState(0);
	const [promptSubmitted, setPromptSubmitted] = useState(false);
	const [composerFocused, setComposerFocused] = useState(false);
	const [sendPressed, setSendPressed] = useState(false);
	const [openPodId, setOpenPodId] = useState<string | null>(null);
	const [approvalResolved, setApprovalResolved] = useState(false);
	const [denyPressed, setDenyPressed] = useState(false);
	const [activityRows, setActivityRows] = useState(4);
	const [closingFlourish, setClosingFlourish] = useState(false);
	const [turnStartTs, setTurnStartTs] = useState<number>(() => Date.now());
	const [pointer, setPointer] = useState<{
		x: number;
		y: number;
		visible: boolean;
		clicking: boolean;
		rippleKey: number;
		label: string;
	}>({ x: 240, y: 210, visible: false, clicking: false, rippleKey: 0, label: "" });
	const audioOnRef = useRef(heroAudioOn);
	audioOnRef.current = heroAudioOn;

	// Unified 5-beat choreography with CUA/BUA-style DOM-measured virtual pointer,
	// story-adaptive BGM scoring, and authentic ChatView pod defaults (every pod
	// starts collapsed at null and expands/collapses only when clicked).
	useEffect(() => {
		if (!heroScene) {
			setOpenPodId(null);
			setClosingFlourish(false);
			setPointer(p => (p.visible ? { ...p, visible: false, clicking: false, label: "" } : p));
			return;
		}
		heroAudio.setScene(heroScene);
		setClosingFlourish(false);

		const reduced =
			typeof window !== "undefined" &&
			typeof window.matchMedia === "function" &&
			window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const isEn =
			typeof document !== "undefined" && (document.documentElement.lang || "").toLowerCase().startsWith("en");
		const lbl = (zh: string, en: string): string => (isEn ? en : zh);

		const timers: number[] = [];
		const intervals: number[] = [];
		const after = (ms: number, fn: () => void): void => {
			timers.push(window.setTimeout(fn, ms));
		};

		const moveTo = (
			selector: string,
			opts?: { rx?: number; ry?: number; dx?: number; dy?: number; label?: string },
		): void => {
			const measure = (): boolean => {
				const stage = stageRef.current;
				if (!stage) return false;
				const target = stage.querySelector<HTMLElement>(selector);
				if (!target) return false;
				const sr = stage.getBoundingClientRect();
				const tr = target.getBoundingClientRect();
				if (sr.width === 0 || tr.width === 0) return false;
				const x = tr.left - sr.left + tr.width * (opts?.rx ?? 0.5) + (opts?.dx ?? 0);
				const y = tr.top - sr.top + tr.height * (opts?.ry ?? 0.5) + (opts?.dy ?? 0);
				setPointer(p => ({ ...p, x, y, visible: true, label: opts?.label ?? p.label }));
				return true;
			};
			if (!measure()) {
				window.requestAnimationFrame(() => {
					measure();
				});
			}
		};

		const clickNow = (label: string, onClick?: () => void): void => {
			setPointer(p => ({ ...p, visible: true, clicking: true, rippleKey: p.rippleKey + 1, label }));
			if (audioOnRef.current) heroAudio.playPointerClick();
			onClick?.();
			after(190, () => setPointer(p => ({ ...p, clicking: false })));
		};

		// Reset per-beat transient UI flags
		setComposerFocused(false);
		setSendPressed(false);
		setApprovalResolved(false);
		setDenyPressed(false);

		if (reduced) {
			setTypedLen(0);
			setPromptSubmitted(true);
			setActivityRows(4);
			setOpenPodId(
				heroScene === "working"
					? "todo"
					: heroScene === "goal"
						? "session-goal"
						: heroScene === "approval"
							? "approvals"
							: null,
			);
			setPointer(p => ({ ...p, visible: false, clicking: false, label: "" }));
			return;
		}

		if (heroScene === "prompt") {
			const total = countGraphemes(heroPromptText);
			setOpenPodId(null);
			setTypedLen(0);
			setPromptSubmitted(false);
			setActivityRows(4);

			// Enter gently from lower-right, glide onto composer input and click to focus.
			const stage = stageRef.current;
			if (stage) {
				const sr = stage.getBoundingClientRect();
				if (sr.width > 0) {
					setPointer(p => ({
						...p,
						x: sr.width * 0.68,
						y: sr.height * 0.72,
						visible: true,
						clicking: false,
						label: "",
					}));
				}
			}
			after(120, () => moveTo(".gui-effect-preview-input", { rx: 0.24, ry: 0.52, label: lbl("点击", "Click") }));
			after(560, () => {
				clickNow(lbl("输入", "Type"), () => setComposerFocused(true));
			});
			after(720, () => {
				// Drift slightly aside while typing so text stays unobstructed.
				moveTo(".gui-effect-preview-input", { rx: 0.72, ry: 0.52, dy: 28, label: lbl("输入", "Type") });
				// Scale cadence to grapheme count so both Chinese (~27) and English (~81)
				// finish cleanly inside the ~1.48s typing window before Send is clicked.
				const stepChars = Math.max(1, Math.ceil(total / 20));
				const ticks = Math.max(1, Math.ceil(total / stepChars));
				const stepMs = Math.max(42, Math.min(78, Math.floor(1480 / ticks)));
				let n = 0;
				const typer = window.setInterval(() => {
					n = Math.min(total, n + stepChars);
					setTypedLen(n);
					if (audioOnRef.current) heroAudio.playKeystroke();
					if (n >= total) window.clearInterval(typer);
				}, stepMs);
				intervals.push(typer);
			});
			after(2420, () => moveTo(".gui-effect-preview-send", { rx: 0.5, ry: 0.5, label: lbl("发送", "Send") }));
			after(2880, () => {
				clickNow(lbl("发送", "Send"), () => {
					setSendPressed(true);
					setComposerFocused(false);
					setTypedLen(0);
					setTurnStartTs(Date.now());
					setPromptSubmitted(true);
					if (audioOnRef.current) heroAudio.playSendWhoosh();
				});
				after(180, () => setSendPressed(false));
			});
		} else if (heroScene === "working") {
			// Authentic ChatView default: todo pod starts collapsed (`openPodId = null`).
			setPromptSubmitted(true);
			setTypedLen(0);
			setOpenPodId(null);
			setActivityRows(1);
			if (audioOnRef.current) heroAudio.playStepTick(0);

			after(680, () => {
				setActivityRows(2);
				if (audioOnRef.current) heroAudio.playStepTick(1);
				moveTo('.gui-island-pod[data-pod="todo"]', { rx: 0.56, ry: 0.5, label: lbl("展开", "Expand") });
			});
			after(1220, () => {
				clickNow(lbl("展开", "Expand"), () => {
					setOpenPodId("todo");
					if (audioOnRef.current) heroAudio.playGlassMorph("working");
				});
			});
			after(1620, () => {
				setActivityRows(3);
				if (audioOnRef.current) heroAudio.playStepTick(2);
			});
			after(2320, () => {
				setActivityRows(4);
				if (audioOnRef.current) heroAudio.playStepTick(3);
			});
			after(3720, () =>
				moveTo('.gui-island-pod[data-pod="todo"]', { rx: 0.88, ry: 0.5, label: lbl("收起", "Collapse") }),
			);
			after(4220, () => {
				clickNow(lbl("收起", "Collapse"), () => {
					setOpenPodId(null);
					if (audioOnRef.current) heroAudio.playGlassMorph("reply");
				});
			});
		} else if (heroScene === "goal") {
			// Authentic ChatView default: session-goal pod starts collapsed.
			setPromptSubmitted(true);
			setTypedLen(0);
			setActivityRows(4);
			setOpenPodId(null);

			after(500, () =>
				moveTo('.gui-island-pod[data-pod="session-goal"]', { rx: 0.56, ry: 0.5, label: lbl("展开", "Expand") }),
			);
			after(1040, () => {
				clickNow(lbl("展开", "Expand"), () => {
					setOpenPodId("session-goal");
					if (audioOnRef.current) heroAudio.playGlassMorph("goal");
				});
			});
			after(3560, () =>
				moveTo('.gui-island-pod[data-pod="session-goal"]', { rx: 0.88, ry: 0.5, label: lbl("收起", "Collapse") }),
			);
			after(4060, () => {
				clickNow(lbl("收起", "Collapse"), () => {
					setOpenPodId(null);
					if (audioOnRef.current) heroAudio.playGlassMorph("reply");
				});
			});
		} else if (heroScene === "approval") {
			// Authentic ChatView default: approvals pod starts collapsed with warning pulse.
			setPromptSubmitted(true);
			setTypedLen(0);
			setActivityRows(4);
			setOpenPodId(null);
			if (audioOnRef.current) heroAudio.playGlassMorph("approval");

			after(520, () =>
				moveTo('.gui-island-pod[data-pod="approvals"]', { rx: 0.56, ry: 0.5, label: lbl("查看审批", "Review") }),
			);
			after(1060, () => {
				clickNow(lbl("查看审批", "Review"), () => setOpenPodId("approvals"));
			});
			// Glide to Deny button (matching policy recommendation) and click to resolve.
			after(3050, () =>
				moveTo(".gui-approval-actions .gui-btn-stop", { rx: 0.5, ry: 0.5, label: lbl("拒绝", "Deny") }),
			);
			after(3660, () => {
				clickNow(lbl("拒绝", "Deny"), () => setDenyPressed(true));
				after(180, () => {
					setDenyPressed(false);
					setOpenPodId(null);
					setApprovalResolved(true);
					if (audioOnRef.current) heroAudio.playGlassMorph("reply");
				});
			});
		} else {
			// Beat 5 (`reply`): fade virtual pointer away so focus stays on live streaming reply.
			setPromptSubmitted(true);
			setTypedLen(0);
			setActivityRows(4);
			setOpenPodId(null);
			setPointer(p => ({ ...p, visible: false, clicking: false, label: "" }));
		}

		return () => {
			for (const id of timers) window.clearTimeout(id);
			for (const id of intervals) window.clearInterval(id);
		};
	}, [heroScene, heroPromptText]);

	const inWelcome = heroScene === "prompt" && !promptSubmitted;
	const islandExpanded = openPodId !== null;
	const heroActivityRows = [
		t("general.heroSampleStep1"),
		t("general.heroSampleStep2"),
		t("general.heroSampleStep3"),
		t("general.heroSampleStep4"),
	];
	const tailWorking = Boolean(heroScene) && !inWelcome && heroScene !== "reply";
	const tailOrbState: "working" | "waiting" = heroScene === "approval" && !approvalResolved ? "waiting" : "working";
	const tailPhrase = useMemo<LivePhrase>(() => {
		if (heroScene === "approval" && approvalResolved) {
			return { phase: "hero-after-deny", phrases: [t("general.heroSampleTailAfterDeny")] };
		}
		return livePhraseFor({
			working: tailWorking,
			streaming: false,
			approvals: heroScene === "approval" && !approvalResolved ? 1 : 0,
			paused: false,
			toolName: heroScene === "working" ? "bash" : heroScene === "goal" ? "edit" : null,
		});
	}, [heroScene, approvalResolved, tailWorking]);
	const showProgressNote = heroScene === "goal" || (heroScene === "approval" && !approvalResolved);
	const showDecisionNote = (heroScene === "approval" && approvalResolved) || heroScene === "reply";

	const typingInput =
		inWelcome && (typedLen > 0 || composerFocused) ? (
			<span className="gui-hero-composer-typing">
				{typedLen > 0 ? sliceGraphemes(heroPromptText, typedLen) : null}
				<span className="gui-hero-composer-caret" aria-hidden="true" />
			</span>
		) : undefined;

	return (
		<div
			ref={stageRef}
			data-hero-framed={framed ? "true" : undefined}
			className={`gui-effect-preview${framed ? " gui-effect-preview--session" : ""}${
				inWelcome ? " gui-effect-preview--welcome" : ""
			}${islandExpanded ? " gui-effect-preview--island-open" : ""}${
				denyPressed ? " gui-effect-preview--deny-pressed" : ""
			}${closingFlourish ? " gui-effect-preview--finale" : ""}`}
		>
			<ThemeWallpaperLayer surface={inWelcome ? "home" : "chat"} />
			<MockAgentIsland
				showAvatar={showAvatars}
				heroScene={heroScene}
				promptSubmitted={promptSubmitted}
				openPodId={openPodId}
				approvalResolved={approvalResolved}
			/>
			{heroScene && (
				<div className={`gui-hero-welcome${inWelcome ? "" : " gui-hero-welcome--exit"}`} aria-hidden={!inWelcome}>
					{showAvatars && <AgentAvatar state="listening" size={38} />}
					<div className="gui-hero-welcome-title">{t("general.heroWelcomeTitle")}</div>
				</div>
			)}
			<div className="gui-effect-preview-body">
				{heroScene ? (
					<>
						{!inWelcome && (
							<div key="hero-user" className="gui-hero-row-enter">
								<MockUserRow markdown={heroPromptText} />
							</div>
						)}
						{heroScene !== "prompt" && (
							<div key="hero-activity" className="gui-hero-row-enter">
								<MockActivity
									open={heroScene === "working"}
									visibleRows={activityRows}
									customRows={heroActivityRows}
								/>
							</div>
						)}
						{showProgressNote && (
							<div key="hero-progress" className="gui-hero-row-enter">
								<MockAssistantRow markdown={t("general.heroSampleProgressNote")} />
							</div>
						)}
						{showDecisionNote && (
							<div key="hero-decision" className="tr-row tr-row--assistant gui-hero-row-enter">
								<div className="tr-gutter" />
								<div className="tr-body">
									<div className="gui-hero-decision-note">
										<span className="gui-hero-decision-dot" aria-hidden="true" />
										<span>{t("general.heroSampleApprovalDenied")}</span>
									</div>
								</div>
							</div>
						)}
						{heroScene === "reply" && (
							<HeroStreamingReply
								text={t("general.heroSampleReply")}
								audioOn={heroAudioOn}
								onComplete={() => setClosingFlourish(true)}
							/>
						)}
						<div className="tr-row tr-row--assistant">
							<div className="tr-gutter" />
							<div className="tr-body">
								<div className="tr-ghost-working">
									<TailPresence
										visible={tailWorking}
										phrase={tailPhrase}
										seed="hero-preview"
										since={turnStartTs}
										avatar={showAvatars ? <AgentAvatar state={tailOrbState} size={28} /> : undefined}
									/>
								</div>
							</div>
						</div>
					</>
				) : (
					<>
						<MockUserRow markdown={userMarkdown ?? t("general.previewUserMessage")} />
						{/* One block, both fold states: the collapsed header is the resting
						 * form a finished turn keeps; `open` shows the rows the toggle
						 * reveals. The hero uses the resting form, a live-turn demo the
						 * opened one. */}
						<MockActivity open={activity === "expanded"} />
						<MockAssistantRow
							markdown={assistantMarkdown ?? t("general.previewAgentMessage")}
							actions={assistantActions}
						/>
						{extraMessages}
					</>
				)}
			</div>
			{composer ?? (
				<MockComposer
					inputStyle={inputStyle}
					input={typingInput}
					focused={composerFocused}
					sendPressed={sendPressed}
					suppressSeasonal={false}
				/>
			)}
			{heroScene && closingFlourish && (
				<div className="gui-hero-finale" aria-hidden="true">
					<div className="gui-hero-finale-sweep" />
					{[18, 32, 46, 58, 72, 84].map((leftPct, i) => (
						<span
							key={leftPct}
							className="gui-hero-finale-mote"
							style={{ left: `${leftPct}%`, animationDelay: `${i * 90}ms` }}
						/>
					))}
				</div>
			)}
			{heroScene && (
				<div
					className={`gui-hero-pointer${pointer.visible ? " gui-hero-pointer--visible" : ""}${
						pointer.clicking ? " gui-hero-pointer--clicking" : ""
					}`}
					style={{ transform: `translate3d(${pointer.x}px, ${pointer.y}px, 0)` }}
					aria-hidden="true"
				>
					{pointer.rippleKey > 0 && <span key={pointer.rippleKey} className="gui-hero-pointer-ripple" />}
					<span className="gui-hero-pointer-arrow" />
					{pointer.label && <span className="gui-hero-pointer-label">{pointer.label}</span>}
				</div>
			)}
		</div>
	);
}

/**
 * Looping typewriter demo for the chat preview — driven by the SAME
 * reveal engine the transcript uses (proportional nextStep catch-up +
 * grapheme slicing), so the preview shows the real 逐字输出 motion: a token
 * burst drains over ~8 frames, a trickle advances 1 grapheme/frame. Follows
 * the 平滑流式渲染 toggle: off → the full text appears instantly.
 */
export function TypewriterPreview(): ReactNode {
	const text = useTypewriterSample();
	const smoothOn = (() => {
		// display.smoothStreaming is the single source of truth (the old
		// musepi-gui-chat-smooth localStorage key is dead — the toggle
		// merged into 外观). ChatView flips the html class from the daemon
		// setting; the preview follows the same class so the demo shows the
		// real behavior instead of a stale default.
		try {
			return !document.documentElement.classList.contains("gui-chat-no-smooth");
		} catch {
			return true;
		}
	})();
	const effect = (() => {
		try {
			const v = localStorage.getItem("musepi-gui-chat-effect");
			return v === "burst" || v === "shimmer" || v === "glitch" || v === "flip" || v === "ink" ? v : "typewriter";
		} catch {
			return "typewriter";
		}
	})();
	const total = countGraphemes(text);
	const [arrived, setArrived] = useState(0);
	const [shown, setShown] = useState(0);
	const [done, setDone] = useState(false);
	// Replay cycle: increments 1.8s after each demo settles; the arrival
	// effect below depends on it, so the demo restarts (the preview loops).
	const [cycle, setCycle] = useState(0);
	const arrivedRef = useRef(0);
	useEffect(() => {
		arrivedRef.current = arrived;
	}, [arrived]);
	useEffect(() => {
		if (!smoothOn) {
			setArrived(total);
			setShown(total);
			setDone(true);
			return;
		}
		setArrived(0);
		setShown(0);
		setDone(false);
		// Simulated model token stream: 2–3 graphemes arrive every 110ms
		// (~23 chars/s, like a real model), while the reveal eats the
		// backlog at the transcript's own cadence (3/frame floor, catch-up
		// on bursts) — so the preview shows the ACTUAL smooth-streaming
		// motion at a readable pace, not a one-shot dump.
		const arrival = setInterval(() => {
			setArrived(a => {
				if (a >= total) {
					clearInterval(arrival);
					return a;
				}
				return Math.min(total, a + 2 + Math.floor(Math.random() * 2));
			});
		}, 110);
		const reveal = setInterval(() => {
			setShown(s => {
				const target = arrivedRef.current;
				return Math.min(target, s + nextStep(target - s));
			});
		}, STREAMING_REVEAL_FRAME_MS);
		return () => {
			clearInterval(arrival);
			clearInterval(reveal);
		};
		// effect in deps: switching the typing-effect preset restarts the
		// demo immediately (the preview must track the engine's selection).
		// cycle: replay loop — each increment restarts the demo.
	}, [smoothOn, total, cycle]);
	useEffect(() => {
		if (!done || !smoothOn) return;
		const id = setTimeout(() => setCycle(c => c + 1), 1800);
		return () => clearTimeout(id);
	}, [done, smoothOn]);
	useEffect(() => {
		if (smoothOn && arrived >= total && shown >= total) setDone(true);
	}, [arrived, shown, total, smoothOn]);
	const display = smoothOn ? sliceGraphemes(text, shown) : text;
	// The effect only applies while the demo is "typing" — once done, the
	// full text shows plain (no gradient/spans/jitter), same contract as
	// the real transcript: finished output is never colored.
	const eff = done ? "typewriter" : effect;
	// shimmer applies via the CSS class on this .tr-md root (the only
	// preset with pure-CSS styling); the rest render per-grapheme spans
	// through TAIL_RENDERERS. typewriter carries no class.
	const effectCls = eff === "shimmer" ? " gui-chat-effect-shimmer" : "";
	return (
		<div className={`tr-md gui-typewriter${done ? "" : " gui-typewriter--live"}${effectCls}`}>
			<p>
				{(() => {
					const cfg = TAIL_RENDERERS[eff];
					if (!cfg || !smoothOn || done || countGraphemes(display) <= cfg.windowSize) return display;
					const n = countGraphemes(display);
					const head = sliceGraphemes(display, n - cfg.windowSize);
					const tail = graphemeSpans(display.slice(head.length));
					return (
						<>
							{head}
							{tail.map(({ word }, i) => {
								const r = cfg.render(i, word);
								return r ? (
									<span key={i} className={r.cls} style={r.style}>
										{r.text}
									</span>
								) : (
									<span key={i}>{word}</span>
								);
							})}
						</>
					);
				})()}
				{eff === "typewriter" && !done && <span className="gui-typewriter-caret" />}
			</p>
		</div>
	);
}

/** Sample sentence the typewriter demo types out (i18n, keeps it localized). */
export function useTypewriterSample(): string {
	return t("tools.previewParagraph");
}
