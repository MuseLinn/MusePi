import type { RpcClient } from "@musepi/client-core";
import type { AskAnswer, AskRequest } from "@musepi/client-core/src/components/AskCard";
import { DockedApprovalCard, DockedAskCard, DockedSecretCard } from "@musepi/client-core/src/components/DockCards";
import {
	ProxyApprovalCard,
	type SecretProxyApprovalDecision,
	type SecretProxyApprovalRequest,
	secretProxyApprovalFromPayload,
} from "@musepi/client-core/src/components/ProxyApprovalCard";
import type { SecretAnswer, SecretRequest } from "@musepi/client-core/src/components/SecretCard";
import { Transcript } from "@musepi/client-core/src/components/transcript/Transcript";
import { t } from "@musepi/client-core/src/i18n/index.js";
import { agentSignalsFromSnapshot, orbStateFromSignals } from "@musepi/client-core/src/lib/agent-signals";
import { useAvatarPreference } from "@musepi/client-core/src/lib/avatar-preference";
import { subscribeSideSessionEvents } from "@musepi/client-core/src/lib/side-session-stores";
import { detectClientSurface } from "@musepi/client-core/src/lib/surface";
import { useSideSessionStore } from "@musepi/client-core/src/lib/use-side-session-store";
import {
	type DisplayContext,
	type MessageDisplayContext,
	withClientSurfaceContext,
} from "@musepi/client-core/src/messages/display-context";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { SessionComposer, type SessionComposerProps } from "@musepi/client-ui-composer/src/composer/SessionComposer";
import { Icon } from "@musepi/client-ui-primitives";
import { useScrollShadow } from "@musepi/client-ui-primitives/client";
import { ScrollEdgeBlur } from "@musepi/client-ui-primitives/src/client/ScrollEdgeBlur";
import { onSettingsChanged } from "@musepi/client-ui-settings-form";
import type { SessionEntry } from "@musepi/pi-wire";
import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { activityRowsToNumber, resolveMessageLayout } from "./ChatView";
import { secretAnswerToParams, secretRequestFromPayload } from "./secret-wiring";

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
	rpc,
	activeSessionId,
	onOpenSession,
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
	rpc: RpcClient | null;
	activeSessionId: string | null;
	onOpenSession?(id: string): void;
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
			<div className="gui-side-session">
				{!hideHeader ? (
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
			rpc={rpc}
			onOpenSession={onOpenSession}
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
	rpc,
	onOpenSession,
	renderComposer,
}: {
	store: NonNullable<ReturnType<typeof useSideSessionStore>["store"]>;
	sessionId: string;
	label: string;
	readOnly: boolean;
	hideHeader: boolean;
	rpc: RpcClient | null;
	onOpenSession?(id: string): void;
	/** Host-composer renderer (see SideSessionViewProps.renderComposer). */
	renderComposer?(props: SessionComposerProps): ReactNode;
}): ReactNode {
	const subscribe = useMemo(() => (listener: () => void) => store.subscribe(listener), [store]);
	const getSnapshot = useMemo(() => () => store.getSnapshot(), [store]);
	const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
	const [asks, setAsks] = useState<readonly AskRequest[]>([]);
	const [secretRequests, setSecretRequests] = useState<readonly SecretRequest[]>([]);
	const [proxyApprovals, setProxyApprovals] = useState<readonly SecretProxyApprovalRequest[]>([]);
	// Requests this view already answered. The daemon's `secret-request-end`
	// broadcast comes back to the answering connection too; a local id keeps
	// its resolved line until SecretCard's linger calls onSettled, while a
	// foreign end (other device answered, or timeout) drops the card at once.
	const answeredSecretRequestsRef = useRef<Set<string>>(new Set());
	const [quotes, setQuotes] = useState<DisplayContext[]>([]);
	const bodyRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(bodyRef);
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
	const agentSignals = agentSignalsFromSnapshot(snap, { now: Date.now() });
	const orb = orbStateFromSignals(agentSignals);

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

	// Secret requests arrive on the same session-scoped stream, one card per
	// requestId. The card answers through secret.answer; the value never
	// leaves its own state.
	useEffect(() => {
		setSecretRequests([]);
		setProxyApprovals([]);
		answeredSecretRequestsRef.current.clear();
	}, [sessionId]);
	useEffect(() => {
		if (!rpc) return;
		return rpc.addEventListener(event => {
			if (event.sessionId !== sessionId) return;
			if (event.kind === "secret-proxy-approval") {
				const next = secretProxyApprovalFromPayload(event.payload);
				if (!next) return;
				setProxyApprovals(current =>
					current.some(item => item.requestId === next.requestId) ? current : [...current, next],
				);
				return;
			}
			if (event.kind === "secret-proxy-approval-end") {
				const requestId = (event.payload as { requestId?: unknown } | undefined)?.requestId;
				if (typeof requestId === "string") {
					setProxyApprovals(current => current.filter(item => item.requestId !== requestId));
				}
				return;
			}
			if (event.kind === "secret-request") {
				const next = secretRequestFromPayload(event.payload);
				if (!next) return;
				setSecretRequests(current =>
					current.some(item => item.requestId === next.requestId) ? current : [...current, next],
				);
				return;
			}
			// Another device answered, or the request timed out as cancel.
			if (event.kind === "secret-request-end") {
				const requestId = (event.payload as { requestId?: unknown } | undefined)?.requestId;
				// This view's own answer comes back as an end too — leave it
				// to the card's linger instead of flashing the line away.
				if (typeof requestId === "string" && !answeredSecretRequestsRef.current.has(requestId)) {
					setSecretRequests(current => current.filter(item => item.requestId !== requestId));
				}
			}
		});
	}, [rpc, sessionId]);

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
		if (!rpc) return Promise.reject(new Error(t("general.sideSessionError")));
		// Mark before the send: the end broadcast can arrive before the RPC
		// result resolves. Failure rolls the mark back.
		answeredSecretRequestsRef.current.add(value.requestId);
		return rpc
			.request("secret.answer", secretAnswerToParams(value))
			.then(() => undefined)
			.catch((err: unknown) => {
				answeredSecretRequestsRef.current.delete(value.requestId);
				throw err;
			});
	};

	const answerProxyApproval = (requestId: string, decision: SecretProxyApprovalDecision): void => {
		if (!rpc) return;
		void rpc
			.request("secret.proxyApprovalAnswer", { requestId, decision, sessionId })
			.then(() => setProxyApprovals(current => current.filter(item => item.requestId !== requestId)))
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

	return (
		<div className="gui-side-session">
			{!hideHeader ? (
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

			<div className="gui-scroll-frame gui-side-session-frame">
				<div ref={bodyRef} className="gui-side-session-body">
					<Transcript
						host={{
							restoreEntryPayload: (entryId: string) => {
								if (!rpc || !store?.requestEntryRestore(entryId)) return;
								void rpc
									.request<{ entry?: SessionEntry | null }>("session.entryPayload", { sessionId, entryId })
									.then(res => {
										if (res?.entry) store.applyRestoredEntry(res.entry);
										else store.forgetEntryRestore(entryId);
									})
									.catch(() => store.forgetEntryRestore(entryId));
							},
						}}
						compact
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
						agentGutter={
							showAvatars ? <AgentAvatar state={orb} size={32} signals={agentSignals} seed={sessionId} /> : ""
						}
					/>
				</div>
				<ScrollEdgeBlur edge="top" />
				<ScrollEdgeBlur edge="end" />
			</div>

			{snap.approvals.length > 0 || asks.length > 0 || secretRequests.length > 0 || proxyApprovals.length > 0 ? (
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
								answeredSecretRequestsRef.current.delete(requestId);
								setSecretRequests(current => current.filter(item => item.requestId !== requestId));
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
			) : null}

			{readOnly ? (
				<div className="gui-readonly-bar" role="note">
					<Icon name="sparkling" className="h-3.5 w-3.5" />
					<span>{t("general.advisorTranscriptReadonly")}</span>
				</div>
			) : rpc ? (
				renderComposer ? (
					renderComposer({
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
					})
				) : (
					<SessionComposer
						working={snap.working}
						onSend={send}
						onStop={stop}
						rpc={rpc}
						sessionId={sessionId}
						cwd={store.cwd}
						entries={snap.entries}
						thinkingLevel={snap.state?.thinkingLevel ?? null}
						quotes={quotes}
						onQuotesChange={setQuotes}
						dictateSurfaceKind="side"
					/>
				)
			) : null}
		</div>
	);
}
