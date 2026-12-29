import { IslandDeck, type IslandPodModel } from "@musepi/client-ui-agents/src/client/island-deck";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { Check, Database, Info, MessagesSquare } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import { useAgentIdentity } from "../../lib/agent-identity";
import { ADVISOR_AGENT_ROLE, DEFAULT_AGENT_ROLE } from "../../lib/agent-role";
import type { AgentSignals } from "../../lib/agent-signals";
import { isHighRiskApproval } from "../../lib/approval-risk";
import { useBackLayer } from "../../lib/back-stack";
import { isPhotoAvatar, useBotPhoto } from "../../lib/bot-photo";
import type { SessionClient } from "../../lib/client";
import { hapticSemantic } from "../../lib/haptics";
import { useIslandNotice } from "../../lib/island-notice";
import type { LiveActivityPhase } from "../../lib/live-activity";
import type { RpcClient } from "../../lib/rpc";
import type { GuiSessionState } from "../../lib/session-store";
import { usePeerSelector } from "../../lib/use-peer";
import { HoldConfirmButton } from "./HoldConfirmButton";
import "../../styles/bot-manage-hub.css";

/**
 * The conversation's agent island on the phone header.
 *
 * This is the mobile seat of the SAME island ChatView floats over the
 * desktop transcript: same identity hook (`useAgentIdentity`), same notice
 * hook (`useIslandNotice` — one transient notice replaces the state line,
 * never a queue), same avatar and pod deck components. What differs is only
 * the mount: desktop reserves a band in the scroller and floats the island
 * in it; the phone header is chrome, so the capsule lives in the header row
 * and its deck opens as a panel under the header (never pushing the
 * transcript, never straddling a crease — the panel is full-width below
 * the header, so a hinge can only ever cut its backdrop, not its rows).
 *
 * When a bot session is active and `onOpenBotManage` is supplied, tapping
 * the floating avatar island opens the Bot Hub directly while keeping any
 * live approval/tool pods reachable via the trailing pod indicator.
 */

export interface MobileAgentIslandBot {
	id: string;
	name: string;
	avatar?: string;
	color?: string;
	online?: boolean;
}

// The peer snapshot does not carry the desktop store's memoryActivity yet
// (the daemon-side event exists on the desktop transport only). The notice
// path below is wired forward-compatibly: the day the field lands on the
// snapshot, the same effect that posts on desktop posts here, unchanged.
interface MemoryActivityLike {
	seq: number;
	kind: string;
	backend: string;
	scope: string;
	count?: number;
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
	/** Active bot identity when the focused session belongs to a bot. */
	bot?: MobileAgentIslandBot | null;
	/** Direct Bot Hub trigger when a bot session is active. */
	onOpenBotManage?(): void;
}): ReactNode {
	const headerId = usePeerSelector(client, s => s.header?.id ?? null);
	const working = usePeerSelector(client, s => s.working);
	const streaming = usePeerSelector(client, s => s.stream !== null);
	const activeTools = usePeerSelector(client, s => s.activeTools);
	const approvalRequest = usePeerSelector(client, s => s.approvalRequest);
	const uiRequest = usePeerSelector(client, s => s.uiRequest);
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

	const waitingApproval = approvalRequest ?? uiRequest;
	const firstTool = activeTools.size > 0 ? [...activeTools.values()][0] : undefined;
	const livePhase: LiveActivityPhase = waitingApproval
		? "approval"
		: activeTools.size > 0
			? "tool"
			: working || streaming
				? "thinking"
				: "idle";

	// Tactile cues on phase transitions: alert once per new approval request,
	// confirm once when an active turn settles back to idle (skip first mount).
	const prevApprovalIdRef = useRef<string | null>(null);
	useEffect(() => {
		const currentId = approvalRequest?.requestId ?? null;
		if (currentId !== null && currentId !== prevApprovalIdRef.current) {
			hapticSemantic("warning");
		}
		prevApprovalIdRef.current = currentId;
	}, [approvalRequest?.requestId]);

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
		approvals: waitingApproval ? 1 : 0,
	};
	// The identity hook reads approvals/working/streaming off the desktop
	// snapshot shape; the peer snapshot carries the same facts under its own
	// names (approvalRequest/uiRequest/activeTools), mapped here in one place.
	const snapLike = {
		approvals: waitingApproval ? [waitingApproval] : [],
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
	const botPhoto = useBotPhoto(rpc, bot?.id ?? null, Boolean(bot && isPhotoAvatar(bot.avatar)));

	// Memory notices, same posting rule as ChatView: a new seq posts once,
	// the hook's own timer owns the display window. Inert while the peer
	// snapshot has no memoryActivity field (see MemoryActivityLike above).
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

	const pods = useMemo<IslandPodModel[]>(() => {
		const out: IslandPodModel[] = [];
		if (approvalRequest) {
			const highRisk = isHighRiskApproval(approvalRequest);
			out.push({
				id: "approval",
				tone: "warn",
				dotTone: "warn",
				label: approvalRequest.tool || identity.status.label,
				panelLabel: identity.status.label,
				panel: (
					<div className="sh-mobile-island-pod-panel">
						<div className="sh-mobile-island-pod-prompt">{approvalRequest.prompt || identity.status.label}</div>
						<div className="sh-mobile-island-pod-actions">
							<button
								type="button"
								className="sh-mobile-island-pod-btn sh-mobile-island-pod-btn--deny"
								onClick={() => {
									hapticSemantic("warning");
									client.respondApproval(approvalRequest.requestId, false);
									setOpenPodId(null);
									setExpanded(false);
								}}
							>
								{t("shell.denyTool")}
							</button>
							<HoldConfirmButton
								requireHold={highRisk}
								className="sh-mobile-island-pod-btn sh-mobile-island-pod-btn--approve"
								label={t("shell.approveTool")}
								onConfirm={() => {
									client.respondApproval(approvalRequest.requestId, true);
									setOpenPodId(null);
									setExpanded(false);
								}}
							/>
						</div>
					</div>
				),
			});
		} else if (uiRequest) {
			out.push({
				id: "waiting",
				tone: "warn",
				dotTone: "warn",
				label: identity.status.label,
				panelLabel: identity.status.label,
				panel: <div className="sh-mobile-island-pod-panel">{identity.status.label}</div>,
			});
		}
		if (firstTool) {
			out.push({
				id: "tool",
				dotTone: "accent",
				label: t("general.agentIslandRunningTool", { tool: firstTool.toolName }),
				panelLabel: firstTool.toolName,
			});
		}
		return out;
	}, [approvalRequest, uiRequest, firstTool, identity.status.label, client]);

	const botHubActive = Boolean(bot && onOpenBotManage);
	const botName = bot?.name.trim() || "";
	const displayName = (botHubActive ? botName : "") || sessionTitle.trim() || identity.displayName;
	const botOnline = bot?.online !== false;
	const botTint = bot?.color?.trim() || undefined;
	const botInitial = [...displayName][0] ?? "?";
	const showDeck = expanded && pods.length > 0;
	// The back layer exists only while the deck it closes is actually on
	// screen: registering on `expanded` alone would swallow the Android
	// back press after an idle tap that rendered nothing.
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
							? `${displayName} — ${botOnline ? t("agents.botHubOnline") : t("agents.botHubOffline")} — ${t("agents.botHubOpenAction")}`
							: `${displayName} — ${identity.status.label}`
					}
					onClick={handleMainClick}
				>
					{botHubActive ? (
						<span className="bm-island-avatar-wrap" aria-hidden="true">
							{botPhoto ? (
								<img src={botPhoto} alt="" className="bm-island-avatar-img" />
							) : (
								<span className="bm-island-avatar-disc" style={botTint ? { background: botTint } : undefined}>
									{botInitial}
								</span>
							)}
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
							{/* A notice REPLACES the state line (same rule as desktop):
							 * the second line never grows, so the capsule's height
							 * never jumps when a notice expands it sideways. */}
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
									<span className="gui-agent-island-status">
										{botHubActive
											? botOnline
												? t("agents.botHubOnline")
												: t("agents.botHubOffline")
											: identity.status.label}
									</span>
								</>
							)}
						</span>
					</span>
					{!botHubActive && !expanded && waitingApproval && (
						<span className="gui-agent-island-badge" aria-hidden="true">
							1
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
