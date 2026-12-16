import { IslandDeck, type IslandPodModel } from "@musepi/client-ui-agents/src/client/island-deck";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { Check, Database, Info, MessagesSquare } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import { useAgentIdentity } from "../../lib/agent-identity";
import { ADVISOR_AGENT_ROLE, DEFAULT_AGENT_ROLE } from "../../lib/agent-role";
import type { AgentSignals } from "../../lib/agent-signals";
import { useBackLayer } from "../../lib/back-stack";
import type { SessionClient } from "../../lib/client";
import { useIslandNotice } from "../../lib/island-notice";
import type { RpcClient } from "../../lib/rpc";
import type { GuiSessionState } from "../../lib/session-store";
import { usePeerSelector } from "../../lib/use-peer";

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
 * The name line carries the SESSION title when there is one: the desktop
 * island can show the agent's name because session tabs carry the titles,
 * and a phone has no tabs — the capsule is the only place the conversation
 * names itself. The agent's role rides beside it as a tag, exactly like the
 * desktop pill.
 */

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
}: {
	client: SessionClient;
	sessionId: string | null;
	/** The header's current title text (session title, or the draft label). */
	sessionTitle: string;
	readOnly?: boolean;
	/** Session switcher, rendered as the island capsule's trailing segment. */
	onOpenSessions?(): void;
	sessionsOpen?: boolean;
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
			out.push({
				id: "approval",
				tone: "warn",
				dotTone: "warn",
				label: approvalRequest.tool || identity.status.label,
				panelLabel: identity.status.label,
				panel: <div className="sh-mobile-island-pod-panel">{approvalRequest.prompt || identity.status.label}</div>,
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
	}, [approvalRequest, uiRequest, firstTool, identity.status.label]);

	const displayName = sessionTitle.trim() || identity.displayName;
	const showDeck = expanded && pods.length > 0;
	// The back layer exists only while the deck it closes is actually on
	// screen: registering on `expanded` alone would swallow the Android
	// back press after an idle tap that rendered nothing.
	useBackLayer(66, showDeck, closeDeck);

	return (
		<span className="sh-mobile-island">
			<span
				className={`gui-agent-island gui-agent-island--compact${identity.status.key === "working" ? " gui-agent-island--working" : ""}`}
				data-agent-status={identity.status.key}
				data-agent-role={identity.role.id}
				data-notice={notice ? notice.kind : undefined}
			>
				<button
					type="button"
					className="gui-agent-island-main"
					aria-expanded={showDeck}
					aria-label={`${displayName} — ${identity.status.label}`}
					onClick={() => setExpanded(open => !open)}
				>
					<span className="gui-agent-island-avatar">
						<AgentAvatar
							state={identity.orb}
							size={28}
							signals={signals}
							seed={sessionId ?? headerId ?? "mobile"}
						/>
					</span>
					<span className="gui-agent-island-copy">
						<span className="gui-agent-island-line">
							<span className="gui-agent-island-name">{displayName}</span>
							{identity.roleLabel !== displayName && (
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
									<span className="gui-agent-island-status">{identity.status.label}</span>
								</>
							)}
						</span>
					</span>
					{!expanded && waitingApproval && (
						<span className="gui-agent-island-badge" aria-hidden="true">
							1
						</span>
					)}
				</button>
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
