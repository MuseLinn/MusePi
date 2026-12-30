import { IslandDeck, type IslandPodModel } from "@musepi/client-ui-agents/src/client/island-deck";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { Check, ChevronLeft, ChevronRight, Database, Info, MessagesSquare } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import { useAgentIdentity } from "../../lib/agent-identity";
import { ADVISOR_AGENT_ROLE, DEFAULT_AGENT_ROLE } from "../../lib/agent-role";
import type { AgentSignals } from "../../lib/agent-signals";
import { isHighRiskApproval } from "../../lib/approval-risk";
import { useBackLayer } from "../../lib/back-stack";
import { botFace, type BotFaceColor, type BotMaterial } from "../../lib/bot-face";
import { isPhotoAvatar, useBotPhoto } from "../../lib/bot-photo";
import { tintFromText } from "../../lib/bot-tints";
import type { ExtendedApprovalRequest, PendingAskRequest, SessionClient } from "../../lib/client";
import { hapticSemantic } from "../../lib/haptics";
import { useIslandNotice } from "../../lib/island-notice";
import type { LiveActivityPhase } from "../../lib/live-activity";
import type { RpcClient } from "../../lib/rpc";
import type { GuiSessionState } from "../../lib/session-store";
import { usePeerSelector } from "../../lib/use-peer";
import { HoldConfirmButton } from "./HoldConfirmButton";
import "../../styles/bot-manage-hub.css";

const KNOWN_AVATAR_PRESETS = AVATAR_PRESETS.map(preset => preset.id);

export interface MobileAgentIslandBot {
	id: string;
	name: string;
	avatar?: string;
	color?: string;
	mascotFaceColor?: BotFaceColor;
	material?: BotMaterial;
	online?: boolean;
	kind?: "bot" | "group";
}

interface MemoryActivityLike {
	seq: number;
	kind: string;
	backend: string;
	scope: string;
	count?: number;
}

interface PodTodoItem {
	id: string;
	text: string;
	done: boolean;
}

function readTodosFromProjections(projections?: ReadonlyMap<string, unknown>): PodTodoItem[] {
	if (!projections) return [];
	const raw = projections.get("todos") ?? projections.get("group.todos") ?? projections.get("todo");
	const list = Array.isArray(raw)
		? raw
		: raw && typeof raw === "object" && Array.isArray((raw as { items?: unknown }).items)
			? (raw as { items: unknown[] }).items
			: [];
	const out: PodTodoItem[] = [];
	for (let i = 0; i < list.length; i += 1) {
		const item = list[i];
		if (!item || typeof item !== "object") continue;
		const rec = item as Record<string, unknown>;
		const text =
			typeof rec.text === "string"
				? rec.text.trim()
				: typeof rec.title === "string"
					? rec.title.trim()
					: typeof rec.content === "string"
						? rec.content.trim()
						: "";
		if (!text) continue;
		out.push({
			id: typeof rec.id === "string" && rec.id ? rec.id : `todo-${i}`,
			text,
			done: rec.done === true || rec.completed === true || rec.status === "done" || rec.status === "completed",
		});
	}
	return out;
}

function readGroupGoalAndHold(projections?: ReadonlyMap<string, unknown>): { goal: string | null; held: boolean } {
	if (!projections) return { goal: null, held: false };
	const rawGoal = projections.get("group.goal");
	const rawState = projections.get("group.state");
	const stateObj = rawState && typeof rawState === "object" ? (rawState as Record<string, unknown>) : null;
	const goal =
		typeof rawGoal === "string" && rawGoal.trim()
			? rawGoal.trim()
			: rawGoal && typeof rawGoal === "object" && typeof (rawGoal as { text?: unknown }).text === "string"
				? String((rawGoal as { text: string }).text).trim() || null
				: typeof stateObj?.goal === "string" && stateObj.goal.trim()
					? stateObj.goal.trim()
					: null;
	const held = projections.get("group.hold") === true || stateObj?.held === true || stateObj?.hold === true;
	return { goal, held };
}

function readCountFromProjection(
	projections: ReadonlyMap<string, unknown> | undefined,
	keys: readonly string[],
): string[] {
	if (!projections) return [];
	for (const key of keys) {
		const val = projections.get(key);
		if (!Array.isArray(val) || val.length === 0) continue;
		return val.map((item, idx) => {
			if (typeof item === "string") return item;
			if (item && typeof item === "object") {
				const rec = item as Record<string, unknown>;
				return String(rec.title ?? rec.summary ?? rec.text ?? rec.name ?? rec.id ?? `#${idx + 1}`);
			}
			return String(item);
		});
	}
	return [];
}

export function MobileAgentIsland({
	client,
	sessionId,
	sessionTitle,
	readOnly = false,
	onOpenSessions,
	sessionsOpen = false,
	bot = null,
	onOpenBotManage,
}: {
	client: SessionClient;
	sessionId: string | null;
	/** The header's current title text (session title, or the draft label). */
	sessionTitle: string;
	readOnly?: boolean;
	/** Session switcher, rendered as the island capsule's trailing segment. */
	onOpenSessions?(): void;
	sessionsOpen?: boolean;
	/** Active bot or group room identity when the focused session belongs to one. */
	bot?: MobileAgentIslandBot | null;
	/** Direct Bot Hub / Room Settings trigger when a bot or group session is active. */
	onOpenBotManage?(): void;
}): ReactNode {
	const headerId = usePeerSelector(client, s => s.header?.id ?? null);
	const working = usePeerSelector(client, s => s.working);
	const streaming = usePeerSelector(client, s => s.stream !== null);
	const activeTools = usePeerSelector(client, s => s.activeTools);
	const approvalRequest = usePeerSelector(client, s => s.approvalRequest);
	const snapshotApprovals = usePeerSelector(client, s => s.approvals);
	const pendingAsks = usePeerSelector(client, s => s.pendingAsks);
	const uiRequest = usePeerSelector(client, s => s.uiRequest);
	const projections = usePeerSelector(client, s => s.projections);
	const memoryActivity = usePeerSelector(
		client,
		s => (s as unknown as { memoryActivity?: MemoryActivityLike | null }).memoryActivity ?? null,
	);

	const rpc = useMemo(
		() =>
			({
				request: (method: string, params?: unknown) =>
					client.rpc(method, params as Record<string, unknown> | undefined),
			}) as unknown as RpcClient,
		[client],
	);

	const approvalQueue = useMemo<readonly ExtendedApprovalRequest[]>(() => {
		if (snapshotApprovals && snapshotApprovals.length > 0) return snapshotApprovals;
		return approvalRequest ? [approvalRequest] : [];
	}, [snapshotApprovals, approvalRequest]);

	const [approvalIndex, setApprovalIndex] = useState(0);
	useEffect(() => {
		setApprovalIndex(idx => {
			if (approvalQueue.length === 0) return 0;
			return Math.min(idx, approvalQueue.length - 1);
		});
	}, [approvalQueue.length]);
	const currentApproval = approvalQueue[approvalIndex] ?? approvalQueue[0] ?? null;

	const waitingApproval =
		currentApproval ?? uiRequest ?? (pendingAsks && pendingAsks.length > 0 ? pendingAsks[0] : null);
	const toolList = useMemo(() => [...activeTools.values()], [activeTools]);
	const firstTool = toolList[0];
	const livePhase: LiveActivityPhase = waitingApproval
		? "approval"
		: toolList.length > 0
			? "tool"
			: working || streaming
				? "thinking"
				: "idle";

	// Tactile cues on phase transitions: alert once per new approval request,
	// confirm once when an active turn settles back to idle (skip first mount).
	const prevApprovalIdRef = useRef<string | null>(null);
	useEffect(() => {
		const currentId = approvalQueue[0]?.requestId ?? null;
		if (currentId !== null && currentId !== prevApprovalIdRef.current) {
			hapticSemantic("warning");
		}
		prevApprovalIdRef.current = currentId;
	}, [approvalQueue]);

	const prevActiveRef = useRef<boolean | null>(null);
	useEffect(() => {
		const isActive = livePhase === "thinking" || livePhase === "tool" || livePhase === "approval";
		if (prevActiveRef.current === true && !isActive) {
			hapticSemantic("success");
		}
		prevActiveRef.current = isActive;
	}, [livePhase]);

	const signals: AgentSignals = {
		working,
		streaming,
		toolName: firstTool?.toolName ?? null,
		approvals: approvalQueue.length > 0 ? approvalQueue.length : waitingApproval ? 1 : 0,
	};
	const snapLike = {
		approvals: approvalQueue.length > 0 ? approvalQueue : waitingApproval ? [waitingApproval] : [],
		working,
		streaming,
	} as unknown as Pick<GuiSessionState, "approvals" | "working" | "streaming">;

	const identity = useAgentIdentity(
		rpc,
		sessionId ?? headerId,
		snapLike,
		readOnly ? ADVISOR_AGENT_ROLE : DEFAULT_AGENT_ROLE,
		signals,
	);
	const { notice, post } = useIslandNotice();
	const botPhoto = useBotPhoto(
		rpc,
		bot?.kind === "group" ? null : (bot?.id ?? null),
		Boolean(bot && bot.kind !== "group" && isPhotoAvatar(bot.avatar)),
	);

	const memorySeq = useRef<number | null>(null);
	useEffect(() => {
		if (!memoryActivity || memoryActivity.seq === memorySeq.current) return;
		memorySeq.current = memoryActivity.seq;
		const label =
			memoryActivity.kind === "noted"
				? t("agents.islandNoticeNoted")
				: memoryActivity.kind === "consolidated"
					? t("agents.islandNoticeConsolidated")
					: memoryActivity.kind === "cleared"
						? t("agents.islandNoticeCleared")
						: t("agents.islandNoticeLearned");
		post({
			kind: "memory",
			text: label,
			title: t("agents.islandNoticeMemoryTitle", {
				backend: memoryActivity.backend,
				scope: memoryActivity.scope,
				count: memoryActivity.count ?? 0,
			}),
		});
	}, [memoryActivity, post]);

	const [expanded, setExpanded] = useState(false);
	const [openPodId, setOpenPodId] = useState<string | null>(null);
	const closeDeck = useCallback((): boolean => {
		setExpanded(false);
		return true;
	}, []);

	const todos = useMemo(() => readTodosFromProjections(projections), [projections]);
	const { goal: groupGoal, held: groupHeld } = useMemo(() => readGroupGoalAndHold(projections), [projections]);
	const pendingLearnings = useMemo(
		() => readCountFromProjection(projections, ["pendingLearnings", "bot.learnings", "learnings"]),
		[projections],
	);
	const delegatedWorks = useMemo(
		() => readCountFromProjection(projections, ["delegatedWorks", "bot.works", "works"]),
		[projections],
	);

	const pods = useMemo<IslandPodModel[]>(() => {
		const out: IslandPodModel[] = [];
		if (currentApproval) {
			const highRisk = isHighRiskApproval(currentApproval);
			const total = approvalQueue.length;
			out.push({
				id: "approval",
				tone: "warn",
				dotTone: "warn",
				label:
					total > 1
						? t("tools.islandPodApprovals", { count: String(total) })
						: currentApproval.tool || identity.status.label,
				panelLabel: `${currentApproval.tool || identity.status.label}${total > 1 ? ` (${approvalIndex + 1}/${total})` : ""}`,
				panel: (
					<div className="sh-mobile-island-pod-panel">
						{total > 1 && (
							<div className="sh-mobile-island-pod-pager" data-island-approval-pager="">
								<button
									type="button"
									className="sh-mobile-island-pod-pager-btn"
									aria-label={t("tools.islandPodPrev")}
									disabled={approvalIndex === 0}
									onClick={() => setApprovalIndex(i => Math.max(0, i - 1))}
								>
									<ChevronLeft size={14} aria-hidden="true" />
								</button>
								<span className="sh-mobile-island-pod-pager-count">
									{approvalIndex + 1}/{total}
								</span>
								<button
									type="button"
									className="sh-mobile-island-pod-pager-btn"
									aria-label={t("tools.islandPodNext")}
									disabled={approvalIndex >= total - 1}
									onClick={() => setApprovalIndex(i => Math.min(total - 1, i + 1))}
								>
									<ChevronRight size={14} aria-hidden="true" />
								</button>
							</div>
						)}
						<div className="sh-mobile-island-pod-prompt">{currentApproval.prompt || identity.status.label}</div>
						<div className="sh-mobile-island-pod-actions">
							<button
								type="button"
								className="sh-mobile-island-pod-btn sh-mobile-island-pod-btn--deny"
								onClick={() => {
									hapticSemantic("warning");
									client.respondApproval(currentApproval.requestId, false);
									if (total <= 1) {
										setOpenPodId(null);
										setExpanded(false);
									}
								}}
							>
								{t("shell.denyTool")}
							</button>
							<HoldConfirmButton
								requireHold={highRisk}
								className="sh-mobile-island-pod-btn sh-mobile-island-pod-btn--approve"
								label={t("shell.approveTool")}
								onConfirm={() => {
									client.respondApproval(currentApproval.requestId, true);
									if (total <= 1) {
										setOpenPodId(null);
										setExpanded(false);
									}
								}}
							/>
						</div>
					</div>
				),
			});
		}

		const activeAsk: PendingAskRequest | null = pendingAsks && pendingAsks.length > 0 ? pendingAsks[0]! : null;
		if (activeAsk) {
			const qCount = Array.isArray(activeAsk.questions) ? activeAsk.questions.length : 0;
			out.push({
				id: "ask",
				tone: "warn",
				dotTone: "warn",
				label: qCount > 1 ? t("tools.islandPodQuestionsCount", { count: String(qCount) }) : activeAsk.title,
				panelLabel: t("tools.islandPodQuestion"),
				panel: (
					<div className="sh-mobile-island-pod-panel">
						<div className="sh-mobile-island-pod-prompt">{activeAsk.title}</div>
						{activeAsk.options && activeAsk.options.length > 0 && uiRequest && (
							<div className="sh-mobile-island-pod-actions sh-mobile-island-pod-actions--stack">
								{activeAsk.options.slice(0, 4).map(opt => (
									<button
										key={opt}
										type="button"
										className="sh-mobile-island-pod-btn"
										onClick={() => {
											hapticSemantic("select");
											client.sendUiResponse(uiRequest.reqId, opt);
											setOpenPodId(null);
											setExpanded(false);
										}}
									>
										{opt}
									</button>
								))}
							</div>
						)}
					</div>
				),
			});
		} else if (!currentApproval && uiRequest) {
			out.push({
				id: "waiting",
				tone: "warn",
				dotTone: "warn",
				label: identity.status.label,
				panelLabel: identity.status.label,
				panel: <div className="sh-mobile-island-pod-panel">{identity.status.label}</div>,
			});
		}

		if (toolList.length > 0) {
			out.push({
				id: "tool",
				dotTone: "accent",
				label:
					toolList.length > 1
						? t("tools.islandPodTools", { count: String(toolList.length) })
						: t("general.agentIslandRunningTool", { tool: firstTool!.toolName }),
				panelLabel: toolList.map(item => item.toolName).join(", "),
				panel:
					toolList.length > 1 ? (
						<div className="sh-mobile-island-pod-panel">
							<ul className="sh-mobile-island-pod-list">
								{toolList.map(tool => (
									<li key={tool.toolCallId}>{tool.intent || tool.toolName}</li>
								))}
							</ul>
						</div>
					) : undefined,
			});
		}

		if (todos.length > 0) {
			const remaining = todos.filter(item => !item.done).length;
			out.push({
				id: "todos",
				dotTone: "accent",
				label: `${t("tools.islandPodTodos")} ${todos.length - remaining}/${todos.length}`,
				panelLabel: t("tools.islandPodTodos"),
				panel: (
					<div className="sh-mobile-island-pod-panel">
						<ul className="sh-mobile-island-pod-list">
							{todos.slice(0, 8).map(item => (
								<li key={item.id} className={item.done ? "is-done" : undefined}>
									{item.done ? "✓ " : "○ "}
									{item.text}
								</li>
							))}
						</ul>
					</div>
				),
			});
		}

		if (groupGoal || groupHeld) {
			out.push({
				id: "goal",
				tone: groupHeld ? "warn" : undefined,
				dotTone: groupHeld ? "warn" : "accent",
				label: groupHeld ? t("tools.islandPodHold") : t("tools.islandPodGoal"),
				panelLabel: groupHeld ? t("agents.groupsHeld") : t("agents.groupsGoal"),
				panel: (
					<div className="sh-mobile-island-pod-panel">
						<div className="sh-mobile-island-pod-prompt">{groupGoal || t("agents.groupsHeld")}</div>
					</div>
				),
			});
		}

		if (pendingLearnings.length > 0) {
			out.push({
				id: "learnings",
				dotTone: "accent",
				label: t("tools.islandPodLearnings", { count: String(pendingLearnings.length) }),
				panelLabel: t("tools.islandPodLearnings", { count: String(pendingLearnings.length) }),
				panel: (
					<div className="sh-mobile-island-pod-panel">
						<ul className="sh-mobile-island-pod-list">
							{pendingLearnings.slice(0, 6).map((item, idx) => (
								<li key={idx}>{item}</li>
							))}
						</ul>
					</div>
				),
			});
		}

		if (delegatedWorks.length > 0) {
			out.push({
				id: "works",
				dotTone: "accent",
				label: t("tools.islandPodWorks", { count: String(delegatedWorks.length) }),
				panelLabel: t("tools.islandPodWorks", { count: String(delegatedWorks.length) }),
				panel: (
					<div className="sh-mobile-island-pod-panel">
						<ul className="sh-mobile-island-pod-list">
							{delegatedWorks.slice(0, 6).map((item, idx) => (
								<li key={idx}>{item}</li>
							))}
						</ul>
					</div>
				),
			});
		}

		return out;
	}, [
		currentApproval,
		approvalQueue,
		approvalIndex,
		pendingAsks,
		uiRequest,
		toolList,
		firstTool,
		todos,
		groupGoal,
		groupHeld,
		pendingLearnings,
		delegatedWorks,
		identity.status.label,
		client,
	]);

	const botHubActive = Boolean(bot && onOpenBotManage);
	const botName = bot?.name.trim() || "";
	const displayName = (botHubActive ? botName : "") || sessionTitle.trim() || identity.displayName;
	const botOnline = bot?.online !== false;
	const botTint = bot?.color?.trim() || (bot ? tintFromText(bot.name) : undefined);
	const botFaceSpec = useMemo(() => (bot ? botFace(bot, KNOWN_AVATAR_PRESETS) : null), [bot]);
	const compactStatusText = currentApproval
		? currentApproval.tool
			? `${t("general.needsMeKindApproval")} · ${currentApproval.tool}`
			: t("general.needsMeKindApproval")
		: uiRequest || (pendingAsks && pendingAsks.length > 0)
			? identity.status.label
			: firstTool
				? t("general.agentIslandRunningTool", { tool: firstTool.toolName })
				: working || streaming
					? identity.status.label
					: botHubActive
						? botOnline
							? t("agents.botHubOnline")
							: t("agents.botHubOffline")
						: identity.status.label;
	const showDeck = expanded && pods.length > 0;
	useBackLayer(66, showDeck, closeDeck);

	const handleMainClick = (): void => {
		if (botHubActive && onOpenBotManage) {
			setExpanded(false);
			onOpenBotManage();
			return;
		}
		setExpanded(open => !open);
	};

	return (
		<span className="sh-mobile-island" data-bot-island={botHubActive && bot ? bot.id : undefined}>
			<span
				className={`gui-agent-island gui-agent-island--compact${botHubActive ? " gui-agent-island--bot" : ""}${identity.status.key === "working" ? " gui-agent-island--working" : ""}`}
				data-agent-status={identity.status.key}
				data-live-phase={livePhase}
				data-agent-role={identity.role.id}
				data-notice={notice ? notice.kind : undefined}
			>
				<button
					type="button"
					className={`gui-agent-island-main${botHubActive ? " bm-island-main" : ""}`}
					data-bot-island-trigger={botHubActive ? "" : undefined}
					aria-expanded={botHubActive ? undefined : showDeck}
					aria-label={
						botHubActive
							? `${displayName} — ${compactStatusText} — ${t("agents.botHubOpenAction")}`
							: `${displayName} — ${compactStatusText}`
					}
					onClick={handleMainClick}
				>
					{botHubActive && botFaceSpec ? (
						<span className="bm-island-avatar-wrap" aria-hidden="true">
							<AgentAvatar
								state={identity.orb}
								size={28}
								signals={signals}
								preset={botFaceSpec.preset}
								seed={botFaceSpec.seed}
								style={botFaceSpec.style}
								tint={botTint}
								ink={botFaceSpec.faceColor}
								material={botFaceSpec.material}
								photoSrc={botPhoto}
							/>
							<span
								className={`bm-island-online-dot${botOnline ? "" : " bm-island-online-dot--offline"}`}
								data-bot-online={botOnline ? "true" : "false"}
							/>
						</span>
					) : (
						<span className="gui-agent-island-avatar">
							<AgentAvatar
								state={identity.orb}
								size={28}
								signals={signals}
								seed={sessionId ?? headerId ?? "mobile"}
							/>
						</span>
					)}
					<span className="gui-agent-island-copy">
						<span className="gui-agent-island-line">
							<span className="gui-agent-island-name">{displayName}</span>
							{!botHubActive && identity.roleLabel !== displayName && (
								<span className="gui-agent-role-tag">{identity.roleLabel}</span>
							)}
						</span>
						<span className="gui-agent-island-meta">
							{notice ? (
								<span
									className="gui-agent-island-notice"
									data-kind={notice.kind}
									title={notice.title ?? notice.text}
								>
									<span className="gui-agent-island-notice-icon" aria-hidden="true">
										{notice.kind === "memory" ? (
											<Database size={12} />
										) : notice.kind === "error" ? (
											<Info size={12} />
										) : (
											<Check size={12} />
										)}
									</span>
									<span className="gui-agent-island-notice-text">{notice.text}</span>
								</span>
							) : (
								<>
									<span className="gui-agent-island-dot" aria-hidden="true" />
									<span className="gui-agent-island-status">{compactStatusText}</span>
								</>
							)}
						</span>
					</span>
					{!botHubActive && !expanded && waitingApproval && (
						<span className="gui-agent-island-badge" aria-hidden="true">
							{approvalQueue.length > 0 ? approvalQueue.length : 1}
						</span>
					)}
				</button>
				{botHubActive && pods.length > 0 && (
					<button
						type="button"
						className="bm-island-pods-btn"
						data-bot-island-pods=""
						aria-label={t("agents.botHubActivePods")}
						aria-expanded={showDeck}
						onClick={() => setExpanded(open => !open)}
					>
						<span>{pods.length}</span>
					</button>
				)}
				{onOpenSessions && (
					<button
						type="button"
						className={`gui-agent-island-switch${sessionsOpen ? " gui-agent-island-switch--on" : ""}`}
						aria-label={t("general.sessions")}
						aria-expanded={sessionsOpen}
						onClick={onOpenSessions}
					>
						<MessagesSquare size={16} aria-hidden />
					</button>
				)}
			</span>
			{showDeck && (
				<>
					<button
						type="button"
						className="sh-mobile-island-backdrop"
						aria-label={displayName}
						onClick={() => setExpanded(false)}
					/>
					<div className="sh-mobile-island-deckwrap">
						<IslandDeck
							pods={pods}
							hidden={false}
							openId={openPodId}
							onToggle={(id: string) => setOpenPodId(open => (open === id ? null : id))}
						/>
					</div>
				</>
			)}
		</span>
	);
}
