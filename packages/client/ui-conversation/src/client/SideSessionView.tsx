import type { RpcClient } from "@musepi/client-core";
import type { AskAnswer, AskRequest } from "@musepi/client-core/src/components/AskCard";
import { DockedApprovalCard, DockedAskCard, DockedSecretCard } from "@musepi/client-core/src/components/DockCards";
import {
	ProxyApprovalCard,
	type SecretProxyApprovalDecision,
} from "@musepi/client-core/src/components/ProxyApprovalCard";
import type { SecretAnswer } from "@musepi/client-core/src/components/SecretCard";
import { Transcript } from "@musepi/client-core/src/components/transcript/Transcript";
import { t } from "@musepi/client-core/src/i18n/index.js";
import { formatAgentLastActivity, useAgentIdentity } from "@musepi/client-core/src/lib/agent-identity";
import { ADVISOR_AGENT_ROLE, DEFAULT_AGENT_ROLE, toolLaneOf } from "@musepi/client-core/src/lib/agent-role";
import { agentSignalsFromSnapshot, orbStateFromSignals } from "@musepi/client-core/src/lib/agent-signals";
import { useAvatarPreference } from "@musepi/client-core/src/lib/avatar-preference";
import { botFace } from "@musepi/client-core/src/lib/bot-face";
import { useBotPhoto } from "@musepi/client-core/src/lib/bot-photo";
import { companionMoodFromSession, companionStateFromSignals } from "@musepi/client-core/src/lib/companion";
import { onDaemonEvent } from "@musepi/client-core/src/lib/daemon-events-hub";
import type { PanelTab } from "@musepi/client-core/src/lib/panel-tabs";
import { subscribeSideSessionEvents } from "@musepi/client-core/src/lib/side-session-stores";
import { detectClientSurface } from "@musepi/client-core/src/lib/surface";
import { transcriptPathIds } from "@musepi/client-core/src/lib/turn-map-path";
import { useSideSessionStore } from "@musepi/client-core/src/lib/use-side-session-store";
import {
	type DisplayContext,
	type MessageDisplayContext,
	withClientSurfaceContext,
} from "@musepi/client-core/src/messages/display-context";
import { BotEngineBadge } from "@musepi/client-ui-agents/src/client/bot-engine-badge";
import type { IslandPodModel } from "@musepi/client-ui-agents/src/client/island-deck";
import { approvalsIslandPod, asksIslandPod, todoIslandPod } from "@musepi/client-ui-agents/src/client/island-pods";
import { useSessionTodos } from "@musepi/client-ui-agents/src/client/use-session-todos";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { SessionComposer, type SessionComposerProps } from "@musepi/client-ui-composer/src/composer/SessionComposer";
import { Icon } from "@musepi/client-ui-primitives";
import { useScrollShadow } from "@musepi/client-ui-primitives/client";
import { ScrollEdgeBlur } from "@musepi/client-ui-primitives/src/client/ScrollEdgeBlur";
import { observeResize } from "@musepi/client-ui-primitives/src/client/shared-resize";
import { onSettingsChanged } from "@musepi/client-ui-settings-form";
import type { BotIdentity, ContextUsageProjection, SessionEntry, SessionModeProjection } from "@musepi/pi-wire";
import { Info as InfoIconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AgentIsland } from "./AgentIsland";
import { activityRowsToNumber, resolveMessageLayout } from "./ChatView";
import { MessageTreeButton } from "./MessageTree";
import { focusPaneComposerOnBlankClick } from "./pane-composer-focus";
import { secretAnswerToParams } from "./secret-wiring";
import { SessionInfoCard } from "./session-info-card";
import { TurnMapCanvas } from "./TurnMapCanvas";
import { useSessionRequests } from "./use-session-requests";

const EMPTY_ENTRIES: readonly SessionEntry[] = [];
const EMPTY_PANEL_TABS: readonly PanelTab[] = [];
const AVATAR_PRESET_IDS = AVATAR_PRESETS.map(preset => preset.id);
const PEER_DEFAULT_COMPOSER_INSET_PX = 120;

function clientId(): string {
	let id = localStorage.getItem("musepi-gui-client-id");
	if (!id) {
		id = crypto.randomUUID();
		localStorage.setItem("musepi-gui-client-id", id);
	}
	return id;
}

/**
 * A normal session rendered beside the active chat.
 *
 * The tab is an address (session id), not a copy of the main chat: the view
 * creates its own store, the app's event pump routes that session's
 * envelopes to it, and the composer/approval/ask actions call the same
 * daemon RPCs the main chat uses. A side session therefore remains fully
 * steerable instead of becoming a read-only transcript.
 */
export function SideSessionView({
	sessionId,
	label,
	readOnly = false,
	hideHeader = false,
	peerChrome = false,
	rpc,
	registryRpc,
	slotHost,
	showPets,
	activeSessionId,
	onOpenSession,
	onOpenAgentInfo,
	onOpenBackgroundJobs,
	onAddProvider,
	onToggleSessionInfo,
	sessionInfoOpen = false,
	renderComposer,
}: {
	sessionId: string | null;
	label: string;
	/** Advisor transcripts are documentation, not a conversation: the main
	 *  chat replaces its composer with the same read-only note. */
	readOnly?: boolean;
	/** Suppress the internal `.gui-side-session-head` when an external split-pane
	 *  header renders outside the rounded card container. */
	hideHeader?: boolean;
	/** Peer split-pane mode: render the full floating `.gui-chat-head` (agent
	 *  island, Chat|Map toggle, message tree), full-density transcript, and
	 *  floating `.gui-composer-wrap` with slot dock matching `ChatView`. */
	peerChrome?: boolean;
	rpc: RpcClient | null;
	/** Resident shell daemon RPC owning compiled plugin slots (when `rpc` is
	 *  wrapped or points at a remote host). */
	registryRpc?: RpcClient | null;
	/** Host slot renderer forwarded to the composer so `stats-pills` and
	 *  `conversation.input.*` seats mount identically in peer split panes. */
	slotHost?: SessionComposerProps["slotHost"];
	/** Override companion pet visibility in split mode (focused pane only). */
	showPets?: boolean;
	activeSessionId: string | null;
	onOpenSession?(id: string): void;
	onOpenAgentInfo?(): void;
	onOpenBackgroundJobs?(): void;
	onAddProvider?(): void;
	onToggleSessionInfo?(): void;
	sessionInfoOpen?: boolean;
	/** Host-composer renderer injected by the desktop shell (the draft /
	 *  attach handoff lives in the desktop wrapper). Absent renders the
	 *  package SessionComposer directly. */
	renderComposer?(props: SessionComposerProps): ReactNode;
}): ReactNode {
	const { store, loading, error, retry } = useSideSessionStore(sessionId, rpc, activeSessionId);
	const [showSkeleton, setShowSkeleton] = useState(false);

	useEffect(() => {
		if (!loading) {
			setShowSkeleton(false);
			return;
		}
		setShowSkeleton(false);
		const timer = setTimeout(() => setShowSkeleton(true), 200);
		return () => clearTimeout(timer);
	}, [loading, sessionId]);

	if (!sessionId) {
		return <div className="gui-side-session-empty">{t("general.sideSessionMissing")}</div>;
	}
	if (sessionId === activeSessionId) {
		return (
			<div className="gui-side-session-empty">
				<span>{t("general.sideSessionActive")}</span>
				{onOpenSession ? (
					<button type="button" className="gui-btn" onClick={() => onOpenSession(sessionId)}>
						{t("general.openInMain")}
					</button>
				) : null}
			</div>
		);
	}
	if (loading) {
		return (
			<div className={`gui-side-session${peerChrome ? " gui-side-session--peer" : ""}`}>
				{!hideHeader && !peerChrome ? (
					<header className="gui-side-session-head">
						<span className="gui-side-session-title" title={label}>
							{label}
						</span>
					</header>
				) : null}
				<div className="gui-scroll-frame gui-side-session-frame">
					<div
						className="gui-session-hairline"
						role="progressbar"
						aria-label={t("sessions.loadingConversation")}
						aria-busy="true"
					/>
					{showSkeleton ? (
						<div
							className="gui-session-skeleton gui-session-skeleton--compact"
							role="status"
							aria-label={t("sessions.loadingConversation")}
						>
							<div className="gui-session-skeleton-inner" aria-hidden="true">
								<div className="gui-skel-row gui-skel-row--user">
									<span className="gui-skel-pill" style={{ width: "48%" }} />
								</div>
								<div className="gui-skel-row gui-skel-row--assistant">
									<span className="gui-skel-line" style={{ width: "84%" }} />
									<span className="gui-skel-line" style={{ width: "68%" }} />
									<span className="gui-skel-line" style={{ width: "52%" }} />
								</div>
								<div className="gui-skel-row gui-skel-row--user">
									<span className="gui-skel-pill" style={{ width: "38%" }} />
								</div>
								<div className="gui-skel-row gui-skel-row--assistant">
									<span className="gui-skel-line" style={{ width: "76%" }} />
									<span className="gui-skel-line" style={{ width: "58%" }} />
								</div>
							</div>
						</div>
					) : null}
				</div>
			</div>
		);
	}
	if (error || !store) {
		return (
			<div className="gui-side-session-empty">
				<span>{t("general.sideSessionError")}</span>
				{error ? <span className="gui-side-session-error">{error}</span> : null}
				<button type="button" className="gui-btn" onClick={retry}>
					{t("general.retry")}
				</button>
			</div>
		);
	}
	return (
		<SideSessionBody
			store={store}
			sessionId={sessionId}
			label={label}
			readOnly={readOnly}
			hideHeader={hideHeader}
			peerChrome={peerChrome}
			rpc={rpc}
			registryRpc={registryRpc}
			slotHost={slotHost}
			showPets={showPets}
			onOpenSession={onOpenSession}
			onOpenAgentInfo={onOpenAgentInfo}
			onOpenBackgroundJobs={onOpenBackgroundJobs}
			onAddProvider={onAddProvider}
			onToggleSessionInfo={onToggleSessionInfo}
			sessionInfoOpen={sessionInfoOpen}
			renderComposer={renderComposer}
		/>
	);
}

function SideSessionBody({
	store,
	sessionId,
	label,
	readOnly,
	hideHeader,
	peerChrome,
	rpc,
	registryRpc,
	slotHost,
	showPets,
	onOpenSession,
	onOpenAgentInfo,
	onOpenBackgroundJobs,
	onAddProvider,
	onToggleSessionInfo,
	sessionInfoOpen,
	renderComposer,
}: {
	store: NonNullable<ReturnType<typeof useSideSessionStore>["store"]>;
	sessionId: string;
	label: string;
	readOnly: boolean;
	hideHeader: boolean;
	peerChrome: boolean;
	rpc: RpcClient | null;
	registryRpc?: RpcClient | null;
	slotHost?: SessionComposerProps["slotHost"];
	showPets?: boolean;
	onOpenSession?(id: string): void;
	onOpenAgentInfo?(): void;
	onOpenBackgroundJobs?(): void;
	onAddProvider?(): void;
	onToggleSessionInfo?(): void;
	sessionInfoOpen: boolean;
	/** Host-composer renderer (see SideSessionViewProps.renderComposer). */
	renderComposer?(props: SessionComposerProps): ReactNode;
}): ReactNode {
	const subscribe = useMemo(() => (listener: () => void) => store.subscribe(listener), [store]);
	const getSnapshot = useMemo(() => () => store.getSnapshot(), [store]);
	const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
	const [asks, setAsks] = useState<readonly AskRequest[]>([]);
	const { requests: sessionRequests, controller: requestsController } = useSessionRequests(rpc, sessionId);
	const { secretRequests, proxyApprovals } = sessionRequests;
	const [quotes, setQuotes] = useState<DisplayContext[]>([]);
	const [viewMode, setViewMode] = useState<"chat" | "canvas">("chat");
	const [jumpRequest, setJumpRequest] = useState<{ entryId: string; nonce: number } | null>(null);
	const jumpSeqRef = useRef(0);
	const [nowMs, setNowMs] = useState(() => Date.now());
	const [islandHover, setIslandHover] = useState(false);
	const [openIslandPod, setOpenIslandPod] = useState<string | null>(null);
	const [islandDeckRestH, setIslandDeckRestH] = useState(0);
	const [composerInset, setComposerInset] = useState(PEER_DEFAULT_COMPOSER_INSET_PX);
	const islandDeckRef = useRef<HTMLDivElement | null>(null);
	const composerWrapRef = useRef<HTMLDivElement | null>(null);
	const bodyRef = useRef<HTMLDivElement | null>(null);
	const sideRootRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(bodyRef);
	useEffect(() => {
		if (!peerChrome || !sessionInfoOpen || !onToggleSessionInfo) return;
		const onPointerDown = (event: PointerEvent): void => {
			const target = event.target instanceof Element ? event.target : null;
			const card = sideRootRef.current?.querySelector(".gui-session-info--float");
			if (card?.contains(target)) return;
			if (
				target?.closest(
					".gui-chat-info-toggle, [data-split-pane-session-info], [data-header-trigger='session-info']",
				)
			)
				return;
			onToggleSessionInfo();
		};
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			onToggleSessionInfo();
		};
		document.addEventListener("pointerdown", onPointerDown, true);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown, true);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [peerChrome, sessionInfoOpen, onToggleSessionInfo]);
	useEffect(() => {
		if (!peerChrome) return;
		const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
		return () => window.clearInterval(timer);
	}, [peerChrome]);
	useEffect(() => {
		setViewMode("chat");
		setOpenIslandPod(null);
		setJumpRequest(null);
	}, [sessionId]);
	// Same avatar contract as the main chat: one orb per turn, state from the
	// side store (Sessions and Subagents read one transcript shape).
	const showAvatars = useAvatarPreference();
	// Inherit the exact same chat layout & display preferences as ChatView so
	// every split pane renders with matching bubble/flat mode, widths, and flags.
	const [messageLayout, setMessageLayout] = useState<"bubble" | "flat">("flat");
	const [bubbleWidth, setBubbleWidth] = useState(78);
	const [flatWidth, setFlatWidth] = useState(88);
	const [showThinking, setShowThinking] = useState(true);
	const [displaySettings, setDisplaySettings] = useState<Record<string, unknown>>({});
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		const load = (): void => {
			void rpc
				.request<Record<string, unknown>>("settings.get", {
					keys: [
						"chat.messageLayout",
						"chat.botMessageLayout",
						"chat.bubbleWidth",
						"chat.flatWidth",
						"chat.showThinking",
						"colorBlindMode",
						"display.showTokenUsage",
						"display.collapseCompacted",
						"display.liveActivityRows",
						"display.taskCardStyle",
					],
				})
				.then(read => {
					if (!alive) return;
					const values = read ?? {};
					setDisplaySettings(values);
					setMessageLayout(
						resolveMessageLayout({
							botConfigured: values["chat.botMessageLayout"],
							configured: values["chat.messageLayout"],
							isBotLane: false,
						}),
					);
					const bubble = Number(values["chat.bubbleWidth"]);
					if (Number.isFinite(bubble)) setBubbleWidth(Math.min(100, Math.max(40, bubble)));
					const flat = Number(values["chat.flatWidth"]);
					if (Number.isFinite(flat)) setFlatWidth(Math.min(100, Math.max(40, flat)));
					const thinking = values["chat.showThinking"];
					setShowThinking(typeof thinking === "boolean" ? thinking : true);
				})
				.catch(() => {});
		};
		load();
		const off = onSettingsChanged(load);
		return () => {
			alive = false;
			off();
		};
	}, [rpc]);
	const agentSignals = agentSignalsFromSnapshot(snap, {
		now: peerChrome ? nowMs : Date.now(),
		awaitingInput: asks.length > 0,
	});
	const orb = orbStateFromSignals(agentSignals);
	const agentIdentity = useAgentIdentity(
		peerChrome ? rpc : null,
		peerChrome ? sessionId : null,
		snap,
		readOnly ? ADVISOR_AGENT_ROLE : DEFAULT_AGENT_ROLE,
		agentSignals,
	);
	const agentRole = agentIdentity.role;
	const sessionBotId = peerChrome && agentRole.id === "bot" ? (agentRole.ownerId ?? null) : null;
	const [sessionBot, setSessionBot] = useState<BotIdentity | null>(null);
	useEffect(() => {
		if (!sessionBotId || !rpc) {
			setSessionBot(null);
			return;
		}
		let alive = true;
		const load = (): void => {
			void rpc
				.request<BotIdentity | null>("bot.get", { id: sessionBotId })
				.then(found => {
					if (alive) setSessionBot(found ?? null);
				})
				.catch(() => {
					if (alive) setSessionBot(null);
				});
		};
		load();
		const off = onDaemonEvent(rpc, "bots.changed", load);
		return () => {
			alive = false;
			off?.();
		};
	}, [sessionBotId, rpc]);
	const sessionFace = useMemo(
		() =>
			sessionBot
				? botFace(
						{
							id: sessionBot.id,
							avatar: sessionBot.avatar,
							mascotFaceColor: sessionBot.mascotFaceColor,
							material: sessionBot.material,
						},
						AVATAR_PRESET_IDS,
					)
				: null,
		[sessionBot],
	);
	const sessionPhoto = useBotPhoto(
		rpc,
		sessionFace?.preset === "photo" ? (sessionBot?.id ?? null) : null,
		peerChrome && sessionFace?.preset === "photo",
	);
	const agentLastActivity = useMemo(
		() => (peerChrome ? formatAgentLastActivity(snap.entries, nowMs) : null),
		[peerChrome, snap.entries, nowMs],
	);
	const todoBoard = useSessionTodos(
		peerChrome ? rpc : null,
		peerChrome ? sessionId : null,
		peerChrome ? snap.entries : EMPTY_ENTRIES,
	);
	const onPathIds = useMemo(
		() => (peerChrome ? transcriptPathIds(snap.entries, snap.entries) : undefined),
		[peerChrome, snap.entries],
	);
	const requestJump = useCallback((entryId: string): void => {
		jumpSeqRef.current += 1;
		setJumpRequest({ entryId, nonce: jumpSeqRef.current });
	}, []);
	const handleIslandDeckSettled = useCallback((): void => {
		const deck = islandDeckRef.current;
		if (!deck || openIslandPod !== null) return;
		const next = Math.ceil(deck.getBoundingClientRect().height);
		setIslandDeckRestH(prev => (prev === next ? prev : next));
	}, [openIslandPod]);
	useEffect(() => {
		if (!peerChrome) return;
		const deck = islandDeckRef.current;
		const write = (): void => {
			if (openIslandPod !== null) return;
			const next = deck ? Math.ceil(deck.getBoundingClientRect().height) : 0;
			setIslandDeckRestH(prev => (prev === next ? prev : next));
		};
		write();
		if (!deck) return;
		return observeResize(deck, write);
	}, [peerChrome, openIslandPod, viewMode]);
	useEffect(() => {
		const scroller = bodyRef.current;
		if (!scroller) return;
		if (!peerChrome) {
			scroller.style.removeProperty("--gui-island-deck-h");
			return;
		}
		scroller.style.setProperty("--gui-island-deck-h", `${islandDeckRestH}px`);
	}, [peerChrome, islandDeckRestH, viewMode]);
	useEffect(() => {
		if (!peerChrome) return;
		const wrap = composerWrapRef.current;
		if (!wrap) return;
		const publish = (): void => {
			const h = Math.ceil(wrap.getBoundingClientRect().height);
			if (h <= 0) return;
			setComposerInset(prev => (prev === h ? prev : h));
			bodyRef.current?.style.setProperty("--chat-composer-inset", `${h}px`);
		};
		publish();
		return observeResize(wrap, publish);
	}, [peerChrome, readOnly, viewMode]);
	const focusDockCard = useCallback((selector: string): void => {
		const card = composerWrapRef.current?.querySelector<HTMLElement>(selector);
		if (!card) return;
		card.scrollIntoView({ behavior: "smooth", block: "nearest" });
		card.focus?.();
	}, []);

	useEffect(
		() =>
			subscribeSideSessionEvents(sessionId, event => {
				if (event.kind === "ask-request") {
					const ask = event.payload as AskRequest;
					setAsks(previous =>
						previous.some(item => item.requestId === ask.requestId) ? previous : [...previous, ask],
					);
					return;
				}
				if (event.kind === "ask-request-end") {
					const requestId = (event.payload as { requestId?: unknown } | undefined)?.requestId;
					if (typeof requestId === "string") {
						setAsks(previous => previous.filter(item => item.requestId !== requestId));
					}
				}
			}),
		[sessionId],
	);

	const decide = (requestId: string, approved: boolean, note?: string): void => {
		if (!rpc) return;
		const trimmed = note?.trim();
		void rpc
			.request(approved ? "tool.approve" : "tool.deny", {
				sessionId,
				requestId,
				...(trimmed ? { note: trimmed } : {}),
			})
			.then(() => store.dismissApproval(requestId))
			.catch(() => {});
	};

	/** Same scope as the main chat: this session, this tool, until reload. */
	const allowForSession = (requestId: string, tool: string, note?: string): void => {
		if (!rpc) return;
		const trimmed = note?.trim();
		void rpc
			.request("tool.allowForSession", {
				sessionId,
				requestId,
				tool,
				...(trimmed ? { note: trimmed } : {}),
			})
			.then(() => store.dismissApproval(requestId))
			.catch(() => {});
	};

	const answer = (ask: AskRequest, value: AskAnswer): void => {
		if (!rpc) return;
		setAsks(previous => previous.filter(item => item.requestId !== ask.requestId));
		void rpc
			.request("session.askAnswer", {
				sessionId,
				requestId: ask.requestId,
				answer: value,
			})
			.catch(() => {});
	};

	const answerSecret = (value: SecretAnswer): Promise<void> => {
		if (!rpc || !requestsController) return Promise.reject(new Error(t("general.sideSessionError")));
		return requestsController.settle("secret", value.requestId, () =>
			rpc.request("secret.answer", secretAnswerToParams(value)).then(() => undefined),
		);
	};

	const answerProxyApproval = (requestId: string, decision: SecretProxyApprovalDecision): void => {
		if (!rpc || !requestsController) return;
		void requestsController
			.settle(
				"proxyApproval",
				requestId,
				() => rpc.request("secret.proxyApprovalAnswer", { requestId, decision, sessionId }),
				{ removeOnSuccess: true },
			)
			.catch(() => {});
	};

	const send = (
		text: string,
		images?: { type: "image"; data: string; mimeType: string }[],
		deliverAs?: "prompt" | "steer" | "followUp" | "continue",
		displayContext?: MessageDisplayContext,
		videos?: { type: "video"; mimeType: string; url?: string; data?: string }[],
		correlation?: { clientId: string; clientRequestId: string },
	): void => {
		if (!text.trim() || !rpc) return;
		// The side session does not fly, but its row is keyed by the same
		// identity, so the ack must not remount that row either.
		const clientRequestId = correlation?.clientRequestId ?? crypto.randomUUID();
		const resolvedClientId = correlation?.clientId ?? clientId();
		const resolvedDisplayContext =
			deliverAs === "continue" ? displayContext : withClientSurfaceContext(displayContext, detectClientSurface());
		store.optimisticEcho(text, images, resolvedDisplayContext, null, `msg:${resolvedClientId}:${clientRequestId}`);
		void rpc
			.request("session.send", {
				sessionId,
				text,
				clientId: resolvedClientId,
				clientRequestId,
				...(resolvedDisplayContext ? { displayContext: resolvedDisplayContext } : {}),
				...(images && images.length > 0 ? { images } : {}),
				...(videos && videos.length > 0 ? { videos } : {}),
			})
			.catch(() => store.discardOptimisticEcho(text, images));
	};

	const stop = (): void => {
		if (!rpc) return;
		void rpc.request("session.abort", { sessionId }).catch(() => {});
	};

	const islandPods: IslandPodModel[] = peerChrome
		? [
				approvalsIslandPod({
					count: snap.approvals.length,
					approvals: snap.approvals,
					onJump: () => focusDockCard(".gui-approval-wrap, .gui-side-session-approvals"),
					onDecide: decide,
					onAllowForSession: allowForSession,
				}),
				asksIslandPod({
					count: asks.length,
					preview: asks[0]?.title,
					onJump: () => focusDockCard(".gui-ask-float, .gui-side-session-approvals"),
				}),
				todoIslandPod({
					phases: todoBoard.phases,
					total: todoBoard.total,
					done: todoBoard.done,
					hasActive: todoBoard.hasActive,
					current: todoBoard.current,
					onOp: todoBoard.op,
				}),
			].filter((pod): pod is IslandPodModel => pod !== null)
		: [];
	const islandPendingCount = snap.approvals.length + asks.length + (todoBoard.hasActive ? 1 : 0);
	const islandDeckHidden =
		agentIdentity.status.key === "idle" &&
		snap.approvals.length === 0 &&
		openIslandPod === null &&
		!islandHover &&
		islandPods.length > 0;

	const approvalsDock =
		snap.approvals.length > 0 || asks.length > 0 || secretRequests.length > 0 || proxyApprovals.length > 0 ? (
			<div className="gui-side-session-approvals">
				{snap.approvals.map((approval, index) => (
					<DockedApprovalCard
						key={approval.requestId}
						approval={approval}
						index={index}
						count={snap.approvals.length}
						onDecide={decide}
						onAllowForSession={allowForSession}
					/>
				))}
				{asks.map((ask, index) => (
					<DockedAskCard
						key={ask.requestId}
						ask={ask}
						index={index}
						count={asks.length}
						onAnswer={value => answer(ask, value)}
					/>
				))}
				{secretRequests.map((request, index) => (
					<DockedSecretCard
						key={request.requestId}
						request={request}
						index={index}
						count={secretRequests.length}
						onAnswer={answerSecret}
						onSettled={requestId => {
							requestsController?.dismiss("secret", requestId);
						}}
					/>
				))}
				{proxyApprovals.map(request => (
					<ProxyApprovalCard
						key={request.requestId}
						request={request}
						onAnswer={decision => answerProxyApproval(request.requestId, decision)}
					/>
				))}
			</div>
		) : null;

	const composerProps: SessionComposerProps | null = rpc
		? {
				working: snap.working,
				onSend: send,
				onStop: stop,
				rpc,
				sessionId,
				cwd: store.cwd,
				entries: snap.entries,
				thinkingLevel: snap.state?.thinkingLevel ?? null,
				quotes,
				onQuotesChange: setQuotes,
				...(registryRpc !== undefined ? { registryRpc } : {}),
				...(slotHost !== undefined ? { slotHost } : {}),
				...(showPets !== undefined ? { showPets } : {}),
				...(peerChrome
					? {
							contextUsage:
								(snap.projections?.get("contextUsage") as ContextUsageProjection | undefined) ?? null,
							sessionMode: (snap.projections?.get("sessionMode") as SessionModeProjection | undefined) ?? null,
							companionMood: companionMoodFromSession({
								working: snap.working,
								streaming: snap.streaming,
								hasApprovals: snap.approvals.length > 0,
							}),
							companionState: companionStateFromSignals(agentSignals),
							keepModelChip: false,
							showsCompactionMarks: toolLaneOf(agentRole) !== "bot",
							onOpenBackgroundJobs,
							onAddProvider,
						}
					: {}),
			}
		: null;

	const composerNode = readOnly ? (
		<div className="gui-readonly-bar" role="note">
			<Icon name="sparkling" className="h-3.5 w-3.5" />
			<span>{t("general.advisorTranscriptReadonly")}</span>
		</div>
	) : composerProps ? (
		renderComposer ? (
			renderComposer(composerProps)
		) : (
			<SessionComposer {...composerProps} dictateSurfaceKind="side" />
		)
	) : null;

	return (
		<div
			ref={sideRootRef}
			className={`gui-side-session${peerChrome ? " gui-side-session--peer" : ""}`}
			onClick={e => {
				if (peerChrome && !readOnly) focusPaneComposerOnBlankClick(e, sideRootRef.current);
			}}
		>
			{peerChrome ? (
				<div className="gui-chat-head">
					<div className="gui-chat-head-left" />
					{viewMode === "chat" ? (
						<AgentIsland
							deckRef={islandDeckRef}
							onMouseEnter={() => setIslandHover(true)}
							onMouseLeave={() => setIslandHover(false)}
							onFocus={() => setIslandHover(true)}
							working={snap.working}
							status={snap.approvals.length > 0 ? "waiting" : snap.working ? "working" : "idle"}
							roleId={agentRole.id}
							expanded={false}
							onClick={() => onOpenAgentInfo?.()}
							avatar={
								showAvatars ? (
									<span
										data-bot-face={sessionFace?.preset ?? ""}
										data-bot-face-style={sessionFace?.style ?? ""}
									>
										{agentRole.id === "bot" && !sessionFace ? (
											<span className="gui-agent-avatar gui-agent-avatar--pending" aria-hidden="true" />
										) : (
											<AgentAvatar
												key={sessionBot ? `${sessionBot.id}:${sessionBot.avatar ?? ""}` : sessionId}
												state={orb}
												pinnedMood={sessionBot?.defaultMood}
												size={28}
												signals={agentSignals}
												seed={
													sessionFace?.seed ??
													(agentRole.id === "bot" ? (sessionBotId ?? undefined) : sessionId)
												}
												preset={sessionFace?.preset}
												style={sessionFace?.style}
												tint={sessionBot?.color}
												ink={sessionFace?.faceColor}
												material={sessionFace?.material}
												photoSrc={sessionPhoto}
											/>
										)}
									</span>
								) : null
							}
							name={agentIdentity.displayName}
							nameSuffix={<BotEngineBadge engine={sessionBot?.engine} />}
							roleTag={agentIdentity.roleLabel !== agentIdentity.displayName ? agentIdentity.roleLabel : null}
							statusLabel={agentIdentity.status.label}
							lastActivity={agentLastActivity}
							pendingCount={islandPendingCount}
							deckHidden={islandDeckHidden}
							pods={islandPods}
							openPodId={openIslandPod}
							onTogglePod={id => setOpenIslandPod(open => (open === id ? null : id))}
							onDeckSettled={handleIslandDeckSettled}
						/>
					) : null}
					<div className="gui-chat-head-right">
						{toolLaneOf(agentRole) === "bot" ? null : (
							<div className="gui-surface-mode" role="tablist">
								<button
									type="button"
									role="tab"
									aria-selected={viewMode === "chat"}
									className={`gui-surface-mode-btn${viewMode === "chat" ? " gui-surface-mode-btn--on" : ""}`}
									onClick={() => setViewMode("chat")}
								>
									<Icon name="chat-history" className="h-3 w-3" />
									{t("transcript.surfaceChat")}
								</button>
								<button
									type="button"
									role="tab"
									aria-selected={viewMode === "canvas"}
									className={`gui-surface-mode-btn${viewMode === "canvas" ? " gui-surface-mode-btn--on" : ""}`}
									onClick={() => setViewMode("canvas")}
								>
									<Icon name="apps-2-ai" className="h-3 w-3" />
									{t("transcript.surfaceCanvas")}
								</button>
							</div>
						)}
						<MessageTreeButton
							entries={snap.entries}
							onJump={requestJump}
							activePathIds={onPathIds ?? undefined}
						/>
						{!peerChrome && onToggleSessionInfo && toolLaneOf(agentRole) !== "bot" ? (
							<button
								type="button"
								className="gui-chat-info-toggle"
								aria-pressed={sessionInfoOpen}
								title={sessionInfoOpen ? t("general.sessionInfoHide") : t("general.sessionInfoShow")}
								aria-label={sessionInfoOpen ? t("general.sessionInfoHide") : t("general.sessionInfoShow")}
								onClick={onToggleSessionInfo}
							>
								<MorphIcon icon={InfoIconData} size={14} spring="snappy" reducedMotion="user" aria-hidden />
							</button>
						) : null}
					</div>
				</div>
			) : !hideHeader ? (
				<header className="gui-side-session-head">
					<span className="gui-side-session-title" title={label}>
						{label}
					</span>
					<span className={`gui-side-session-status${snap.working ? " gui-side-session-status--working" : ""}`}>
						{snap.working ? t("settings.inProgress") : t("general.sideSessionIdle")}
					</span>
					{snap.approvals.length > 0 ? (
						<span className="gui-side-session-count">{snap.approvals.length}</span>
					) : null}
					{onOpenSession ? (
						<button
							type="button"
							className="gui-btn gui-btn--icon"
							title={t("general.openInMain")}
							aria-label={t("general.openInMain")}
							onClick={() => onOpenSession(sessionId)}
						>
							↗
						</button>
					) : null}
				</header>
			) : null}

			<div className="gui-scroll-frame gui-scroll-frame--dissolve gui-side-session-frame">
				{peerChrome && viewMode === "canvas" ? (
					<TurnMapCanvas
						entries={snap.entries}
						roundDurations={snap.roundDurations}
						pathIds={onPathIds}
						onJumpToEntry={entryId => {
							setViewMode("chat");
							requestJump(entryId);
						}}
						composerInset={composerInset}
					/>
				) : (
					<>
						<div ref={bodyRef} className="gui-side-session-body" data-scroll-dissolve-target="both">
							<Transcript
								host={{
									restoreEntryPayload: (entryId: string) => {
										if (!rpc || !store?.requestEntryRestore(entryId)) return;
										void rpc
											.request<{ entry?: SessionEntry | null }>("session.entryPayload", {
												sessionId,
												entryId,
											})
											.then(res => {
												if (res?.entry) store.applyRestoredEntry(res.entry);
												else store.forgetEntryRestore(entryId);
											})
											.catch(() => store.forgetEntryRestore(entryId));
									},
								}}
								compact={!peerChrome}
								/* A side session is opened from the workbench today, so it renders
								 * the workbench lane; a bot-side session would need its own lane
								 * here. */
								lane="workbench"
								messageLayout={messageLayout}
								messageWidth={messageLayout === "bubble" ? bubbleWidth : flatWidth}
								showThinking={showThinking}
								showTokenUsage={displaySettings["display.showTokenUsage"] === true}
								collapseCompacted={displaySettings["display.collapseCompacted"] === true}
								liveActivityRows={activityRowsToNumber(displaySettings["display.liveActivityRows"])}
								taskCardStyle={displaySettings["display.taskCardStyle"] === "classic" ? "classic" : "swarm"}
								colorBlind={displaySettings.colorBlindMode === true}
								entries={snap.entries}
								stream={null}
								streamDone={false}
								activeTools={snap.activeTools}
								working={snap.working}
								roundDurations={peerChrome ? snap.roundDurations : undefined}
								jumpRequest={peerChrome ? jumpRequest : undefined}
								userGutter={peerChrome ? "" : undefined}
								agentGutter={
									peerChrome ? (
										""
									) : showAvatars ? (
										<AgentAvatar state={orb} size={32} signals={agentSignals} seed={sessionId} />
									) : (
										""
									)
								}
							/>
						</div>
						<ScrollEdgeBlur edge="top" />
						<ScrollEdgeBlur edge="end" />
					</>
				)}
				{peerChrome && sessionInfoOpen && toolLaneOf(agentRole) !== "bot" ? (
					<SessionInfoCard
						sessionId={sessionId}
						rpc={rpc}
						cwd={store.cwd}
						title={label}
						contextUsage={(snap.projections?.get("contextUsage") as ContextUsageProjection | undefined) ?? null}
						tabs={EMPTY_PANEL_TABS}
						progress={snap.progress}
						entries={snap.entries}
						working={snap.working}
						mode="float"
						bottomInset={composerInset}
					/>
				) : null}
			</div>

			{peerChrome ? (
				<div
					ref={composerWrapRef}
					className="gui-composer-wrap gui-composer-wrap--floating flex flex-col px-5 pb-1"
				>
					{approvalsDock ? <div className="gui-composer-dock-layer">{approvalsDock}</div> : null}
					{composerNode}
				</div>
			) : (
				<>
					{approvalsDock}
					{composerNode}
				</>
			)}
		</div>
	);
}
