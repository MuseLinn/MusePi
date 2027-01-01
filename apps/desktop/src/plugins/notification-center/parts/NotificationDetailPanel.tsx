import { Markdown, t } from "@musepi/client-core";
import { AskCard } from "@musepi/client-core/src/components/AskCard";
import { dispatchDeepLink } from "@musepi/client-core/src/lib/deep-link/registry";
import { safeInternalUrl } from "@musepi/client-core/src/lib/notification-format";
import type { NotificationHistoryEntry } from "@musepi/client-core/src/lib/notification-history";
import {
	computerHandoffs,
	connectorRequests,
	mailConnectRequests,
	mailSendRequests,
	mcpAuthRequests,
	secretRequests,
} from "@musepi/client-core/src/lib/notification-requests";
import {
	fullNotificationStamp,
	originIcon,
	originLabel,
	severityLabel,
} from "@musepi/client-core/src/lib/notification-text";
import { Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { noteCopy } from "../../../lib/note-copy";
import { subscribePendingAsks } from "../../../lib/notification-asks";
import { subscribeGroupSnapshots } from "../../../lib/notification-groups";
import { subscribePendingLearnings } from "../../../lib/notification-learnings";
import { subscribeWorkViews } from "../../../lib/notification-works";
import { approvalRequestOf, type NotificationApprovalHandler } from "./approval-decision";
import { askRequestOf, type NotificationAskHandler } from "./ask-answer";
import { computerHandoffOf, type NotificationComputerHandoffHandler } from "./computer-handoff-decision";
import { groupOf, type NotificationGroupAction, type NotificationGroupHandler } from "./group-action";
import { learningOf, type NotificationLearningHandler } from "./learning-decision";
import {
	mailConnectOf,
	type NotificationMailConnectAction,
	type NotificationMailConnectHandler,
} from "./mail-connect-decision";
import { mailSendOf, type NotificationMailSendHandler } from "./mail-send-decision";
import { mcpAuthOf, type NotificationMcpAuthAction, type NotificationMcpAuthHandler } from "./mcp-auth-action";
import { cardTitleOf, sourceDisplayLabelOf } from "./NotificationFeed";
import { type NotificationWorkAction, type NotificationWorkHandler, workOf } from "./work-action";

function workStatusText(status: string): string {
	switch (status) {
		case "running":
			return t("agents.workStatusRunning");
		case "done":
			return t("agents.workStatusDone");
		case "failed":
			return t("agents.workStatusFailed");
		case "cancelled":
			return t("agents.workStatusCancelled");
		case "abandoned":
			return t("agents.workStatusAbandoned");
		default:
			return status;
	}
}

/**
 * One note, in full: what it said, the technical context the toast could not
 * carry, where it came from, and when.
 *
 * `onClose` returns focus to the list by way of the host: the panel does not
 * own the selection, so the host decides what to focus next.
 */
export function NotificationDetailPanel({
	entry,
	locale,
	onClose,
	onToggleRead,
	onDelete,
	onFixWithAgent,
	onOpenSession,
	onOpenScheduledTask,
	onDecideApproval,
	onAnswerAsk,
	onDecideLearning,
	onActWork,
	onActGroup,
	onActMcpAuth,
	onActMailSend,
	onActComputerHandoff,
	onActMailConnect,
	memberAvatar,
	closeRef,
}: {
	entry: NotificationHistoryEntry;
	locale: string;
	onClose(): void;
	onToggleRead(entry: NotificationHistoryEntry): void;
	onDelete(entry: NotificationHistoryEntry): void;
	/** Stage the note as a prompt; `source` is the pressed control, for the
	 *  hand-off flight onto the composer. */
	onFixWithAgent(entry: NotificationHistoryEntry, source?: HTMLElement): void;
	/** Open the conversation that raised this note. */
	onOpenSession(sessionId: string): void;
	/** Open the task center on the routine that raised this note. */
	onOpenScheduledTask(taskId: string): void;
	/** Decide a live approval stamped on this note. Absent → no decision
	 *  controls (the host holds no RPC to send one with). */
	onDecideApproval?: NotificationApprovalHandler;
	/** Answer a live questionnaire ask stamped on this note, in place.
	 *  Absent → the ask card does not render (no RPC to answer with). */
	onAnswerAsk?: NotificationAskHandler;
	/** Decide a pending per-bot learning proposal stamped on this note
	 *  (approve lands the skill in that bot's own dir; reject drops it).
	 *  Absent → no decision controls. */
	onDecideLearning?: NotificationLearningHandler;
	/** Act on the delegation a work note names (nudge a blocked worker,
	 *  cancel/resume/abandon). Absent → the work renders read-only. */
	onActWork?: NotificationWorkHandler;
	/** Act on the room a group note names (goal pause/resume/done, release
	 *  a hold). Absent → the room renders read-only. */
	onActGroup?: NotificationGroupHandler;
	/** Authorize or abandon the MCP browser grant a note names. Absent →
	 *  the grant renders read-only (the chat card still acts). */
	onActMcpAuth?: NotificationMcpAuthHandler;
	/** Confirm or decline the parked mail send a note names. Absent → the
	 *  draft renders read-only (the chat card still decides). */
	onActMailSend?: NotificationMailSendHandler;
	/** Drive a parked conversational mail connect (browser sign-in or
	 *  password form) from the detail. Absent → read-only. */
	onActMailConnect?: NotificationMailConnectHandler;
	/** Hand control back (done) or pass the step back (decline) for a
	 *  parked computer hand-off a note names. Absent → read-only. */
	onActComputerHandoff?: NotificationComputerHandoffHandler;
	/** The sender's face for this note, when the host resolved one. */
	memberAvatar?(entry: NotificationHistoryEntry): ReactNode;
	closeRef?: React.RefObject<HTMLButtonElement | null>;
}): ReactNode {
	const bodyRef = useRef<HTMLDivElement | null>(null);
	const [approvalBusy, setApprovalBusy] = useState(false);
	const [approvalError, setApprovalError] = useState<string | null>(null);
	const [askError, setAskError] = useState<string | null>(null);
	const [learningBusy, setLearningBusy] = useState(false);
	const [learningError, setLearningError] = useState<string | null>(null);
	const [workBusy, setWorkBusy] = useState(false);
	const [workError, setWorkError] = useState<string | null>(null);
	const [workNudge, setWorkNudge] = useState("");
	const [groupBusy, setGroupBusy] = useState(false);
	const [groupError, setGroupError] = useState<string | null>(null);
	const [mcpBusy, setMcpBusy] = useState(false);
	const [mcpError, setMcpError] = useState<string | null>(null);
	const [mailBusy, setMailBusy] = useState(false);
	const [mailError, setMailError] = useState<string | null>(null);
	const [connectBusy, setConnectBusy] = useState(false);
	const [connectError, setConnectError] = useState<string | null>(null);
	const [connectKind, setConnectKind] = useState<"user" | "bot">("user");
	const [connectAddress, setConnectAddress] = useState("");
	const [connectPassword, setConnectPassword] = useState("");
	const [connectSmtpPassword, setConnectSmtpPassword] = useState("");
	const [handoffBusy, setHandoffBusy] = useState(false);
	const [handoffError, setHandoffError] = useState<string | null>(null);
	// One note's failed press must not print on the next note opened.
	useEffect(() => {
		setApprovalError(null);
		setApprovalBusy(false);
		setAskError(null);
		setLearningError(null);
		setLearningBusy(false);
		setWorkError(null);
		setWorkBusy(false);
		setWorkNudge("");
		setGroupError(null);
		setGroupBusy(false);
		setMcpError(null);
		setMcpBusy(false);
		setMailError(null);
		setMailBusy(false);
		setHandoffError(null);
		setHandoffBusy(false);
		setConnectError(null);
		setConnectBusy(false);
		setConnectAddress("");
		setConnectPassword("");
		setConnectSmtpPassword("");
		setConnectKind(mailConnectOf(entry)?.kind ?? "user");
	}, [entry.id]);
	// The ask payload lives in the shell's pending registry; re-render as
	// asks land and settle so an answered-elsewhere card folds away here too.
	const [, setAskTick] = useState(0);
	useEffect(() => subscribePendingAsks(() => setAskTick(n => n + 1)), []);
	// Learning/work payloads ride the same pattern (team watcher registry):
	// a decision made on the island folds the controls away here too.
	const [, setActivityTick] = useState(0);
	useEffect(() => subscribePendingLearnings(() => setActivityTick(n => n + 1)), []);
	useEffect(() => subscribeWorkViews(() => setActivityTick(n => n + 1)), []);
	useEffect(() => subscribeGroupSnapshots(() => setActivityTick(n => n + 1)), []);
	useEffect(() => mcpAuthRequests.subscribe(() => setActivityTick(n => n + 1)), []);
	useEffect(() => secretRequests.subscribe(() => setActivityTick(n => n + 1)), []);
	useEffect(() => connectorRequests.subscribe(() => setActivityTick(n => n + 1)), []);
	useEffect(() => mailSendRequests.subscribe(() => setActivityTick(n => n + 1)), []);
	useEffect(() => mailConnectRequests.subscribe(() => setActivityTick(n => n + 1)), []);
	useEffect(() => computerHandoffs.subscribe(() => setActivityTick(n => n + 1)), []);
	const pendingAsk = onAnswerAsk ? askRequestOf(entry) : null;
	const answerAsk = (answer: Parameters<NotificationAskHandler>[1]): void => {
		if (!onAnswerAsk) return;
		setAskError(null);
		void onAnswerAsk(entry, answer)
			.then(result => {
				if (!result.ok) setAskError(result.reason);
			})
			.catch(() => setAskError(t("shell.notificationApprovalFailed")));
	};
	const approval = onDecideApproval ? approvalRequestOf(entry) : null;
	const decideApproval = (approved: boolean): void => {
		if (!onDecideApproval || approvalBusy) return;
		setApprovalBusy(true);
		setApprovalError(null);
		void onDecideApproval(entry, approved)
			.then(result => {
				if (!result.ok) setApprovalError(result.reason);
				// Landed: the host removed the entry; the host closes this
				// detail on the missing entry, as it does for a deleted note.
			})
			.catch(() => setApprovalError(t("shell.notificationApprovalFailed")))
			.finally(() => setApprovalBusy(false));
	};
	const learning = onDecideLearning ? learningOf(entry) : null;
	const decideLearning = (approve: boolean): void => {
		if (!onDecideLearning || learningBusy) return;
		setLearningBusy(true);
		setLearningError(null);
		void onDecideLearning(entry, approve)
			.then(result => {
				if (!result.ok) setLearningError(result.reason);
			})
			.catch(() => setLearningError(t("shell.notificationApprovalFailed")))
			.finally(() => setLearningBusy(false));
	};
	const work = onActWork ? workOf(entry) : null;
	const actOnWork = (action: NotificationWorkAction): void => {
		if (!onActWork || workBusy) return;
		setWorkBusy(true);
		setWorkError(null);
		void onActWork(entry, action)
			.then(result => {
				if (!result.ok) {
					setWorkError(result.reason);
				} else if (action.type === "nudge") {
					setWorkNudge("");
				}
			})
			.catch(() => setWorkError(t("shell.notificationApprovalFailed")))
			.finally(() => setWorkBusy(false));
	};
	const group = onActGroup ? groupOf(entry) : null;
	const actOnGroup = (action: NotificationGroupAction): void => {
		if (!onActGroup || groupBusy) return;
		setGroupBusy(true);
		setGroupError(null);
		void onActGroup(entry, action)
			.then(result => {
				if (!result.ok) setGroupError(result.reason);
			})
			.catch(() => setGroupError(t("shell.notificationApprovalFailed")))
			.finally(() => setGroupBusy(false));
	};
	const mcpAuth = onActMcpAuth ? mcpAuthOf(entry) : null;
	const actOnMcpAuth = (action: NotificationMcpAuthAction): void => {
		if (!onActMcpAuth || mcpBusy) return;
		setMcpBusy(true);
		setMcpError(null);
		void onActMcpAuth(entry, action)
			.then(result => {
				if (!result.ok) setMcpError(result.reason);
			})
			.catch(() => setMcpError(t("shell.notificationApprovalFailed")))
			.finally(() => setMcpBusy(false));
	};
	const mailSend = onActMailSend ? mailSendOf(entry) : null;
	const actOnMailSend = (decision: "send" | "decline"): void => {
		if (!onActMailSend || mailBusy) return;
		setMailBusy(true);
		setMailError(null);
		void onActMailSend(entry, decision)
			.then(result => {
				if (!result.ok) setMailError(result.reason);
			})
			.catch(() => setMailError(t("shell.notificationApprovalFailed")))
			.finally(() => setMailBusy(false));
	};
	const mailConnect = onActMailConnect ? mailConnectOf(entry) : null;
	const actOnMailConnect = (action: NotificationMailConnectAction): void => {
		if (!onActMailConnect || connectBusy) return;
		setConnectBusy(true);
		setConnectError(null);
		void onActMailConnect(entry, action)
			.then(result => {
				if (!result.ok) setConnectError(result.reason);
			})
			.catch(() => setConnectError(t("shell.notificationApprovalFailed")))
			.finally(() => setConnectBusy(false));
	};
	const computerHandoff = onActComputerHandoff ? computerHandoffOf(entry) : null;
	const actOnComputerHandoff = (decision: "done" | "decline"): void => {
		if (!onActComputerHandoff || handoffBusy) return;
		setHandoffBusy(true);
		setHandoffError(null);
		void onActComputerHandoff(entry, decision)
			.then(result => {
				if (!result.ok) setHandoffError(result.reason);
			})
			.catch(() => setHandoffError(t("shell.notificationApprovalFailed")))
			.finally(() => setHandoffBusy(false));
	};
	const secretRequest = entry.meta?.secretRequestId ? secretRequests.forKey(entry.meta.secretRequestId) : undefined;
	const connectorRequest = entry.meta?.connectorRequestId
		? connectorRequests.forKey(entry.meta.connectorRequestId)
		: undefined;
	// The reader's language, resolved once per note: a producer that sent an id
	// gets its catalog copy here, and everything else keeps its own text.
	const copy = noteCopy(entry);
	// A different note is a different page: start at the top instead of keeping
	// the previous note's scroll offset.
	useEffect(() => {
		bodyRef.current?.scrollTo({ top: 0 });
	}, [entry.id]);

	return (
		<section className="gui-notification-detail" aria-label={t("shell.notificationDetail")}>
			<header className="gui-notification-detail-head">
				{/* The glyph names the origin; the severity is the tint and the pill
				 *  below, so the header answers "what raised this" and "how bad". */}
				{memberAvatar?.(entry) ?? (
					<Icon
						name={originIcon(entry.origin)}
						className="gui-notification-kind"
						data-kind={entry.severity}
						data-origin={entry.origin}
					/>
				)}
				<div className="gui-notification-detail-title">{cardTitleOf(entry, copy.title || copy.message)}</div>
				<button
					ref={closeRef}
					type="button"
					className="gui-notification-detail-close"
					onClick={onClose}
					title={t("settings.back")}
					aria-label={t("settings.back")}
				>
					<Icon name="close" className="h-3.5 w-3.5" />
				</button>
			</header>
			<div className="gui-notification-detail-meta">
				<span className="gui-notification-detail-origin" data-origin={entry.origin}>
					{originLabel(entry.origin)}
				</span>
				<span className="gui-notification-detail-kind" data-kind={entry.severity}>
					{severityLabel(entry.severity)}
				</span>
				{entry.priority !== "default" && (
					<span className="gui-notification-detail-priority" data-priority={entry.priority}>
						{entry.priority === "critical"
							? t("shell.notificationPriorityCritical")
							: t("shell.notificationPriorityPassive")}
					</span>
				)}
				{entry.replaced && <span className="gui-notification-detail-edited">{t("shell.notificationEdited")}</span>}
				<time dateTime={new Date(entry.createdAt).toISOString()}>
					{fullNotificationStamp(entry.createdAt, locale)}
				</time>
				<span
					className={`gui-notification-detail-read${entry.read ? "" : " gui-notification-detail-read--unread"}`}
				>
					{entry.read ? t("shell.notificationRead") : t("shell.notificationUnread")}
				</span>
				<button type="button" className="gui-notification-detail-toggle" onClick={() => onToggleRead(entry)}>
					{entry.read ? t("shell.notificationMarkUnread") : t("shell.notificationMarkRead")}
				</button>
			</div>
			<div ref={bodyRef} className="gui-notification-detail-body">
				<div className="gui-notification-detail-message">
					<Markdown text={copy.message} />
				</div>
				{/* A live questionnaire answered here, on the note that carries
				 *  it — the same card the chat dock shows, over the same RPC.
				 *  The payload comes from the shell's pending registry; when
				 *  it settles elsewhere the card unmounts with the registry. */}
				{pendingAsk && (
					<div className="gui-notification-detail-ask">
						<AskCard ask={pendingAsk} onAnswer={answerAsk} />
						{askError && (
							<span className="gui-notification-approval-error" role="alert">
								{askError}
							</span>
						)}
					</div>
				)}
				{/* A pending per-bot learning: the proposal itself (name, kind,
				 * description) — the decision buttons live in the footer
				 * beside the approval pair, over the same gate RPC. */}
				{learning && (
					<div className="gui-notification-detail-ask">
						<div className="gui-island-work-head">
							<span className="gui-island-work-route">{learning.name}</span>
							<span className="gui-island-work-status">
								{learning.action === "create" ? t("agents.learningNew") : t("agents.learningUpdate")}
							</span>
						</div>
						<div className="gui-island-work-task">{learning.description}</div>
					</div>
				)}
				{/* A delegation: who handed what to whom, where it stands, and
				 * the blocking question or the reply — the same record the
				 * island works pod shows, acted on from the footer. */}
				{work && (
					<div className="gui-notification-detail-ask">
						<div className="gui-island-work-head">
							<span className="gui-island-work-route">
								{work.fromName ?? work.fromBotId} → {work.toName ?? work.toBotId}
							</span>
							<span className="gui-island-work-status">{workStatusText(work.status)}</span>
						</div>
						<div className="gui-island-work-task">{work.task}</div>
						{work.question && (
							<div className="gui-island-work-task">
								{t("agents.worksWaitingAnswer")}: {work.question}
							</div>
						)}
						{work.reply && <div className="gui-island-work-task">{work.reply}</div>}
					</div>
				)}
				{/* A room: its goal, the autonomous run's turns, and a hold —
				 * the same record the island goal/hold pods show, acted on
				 * from the footer. */}
				{group && (
					<div className="gui-notification-detail-ask">
						<div className="gui-island-work-head">
							<span className="gui-island-work-route">{group.name}</span>
							<span className="gui-island-work-status">
								{group.hold
									? t("agents.groupsHeld")
									: group.goal
										? group.goal.status === "paused"
											? t("general.goalStatusPaused")
											: group.goal.status === "done"
												? t("general.goalStatusComplete")
												: t("general.goalStatusActive")
										: null}
							</span>
						</div>
						{group.goal && <div className="gui-island-work-task">{group.goal.objective}</div>}
						{group.goalRun && (
							<div className="gui-island-work-task">
								{t("agents.goalRunProgress", {
									status:
										group.goalRun.status === "working"
											? t("agents.workStatusRunning")
											: group.goalRun.status === "done"
												? t("agents.workStatusDone")
												: group.goalRun.status === "failed"
													? t("agents.workStatusFailed")
													: group.goalRun.status === "limit"
														? t("agents.goalRunLimit")
														: t("general.goalStatusPaused"),
									turn: String(group.goalRun.turnCount),
									max: String(group.goalRun.maxTurns),
								})}
							</div>
						)}
						{group.hold && <div className="gui-island-work-task">{t("agents.groupsHoldHint")}</div>}
					</div>
				)}
				{/* Parked request cards mirrored from their sessions: the grant
				 * a tool call waits on. MCP acts from the footer below;
				 * secret/connector are answered in their chat (the jump in
				 * the footer) — a secret value is never typed into a note. */}
				{mcpAuth && (
					<div className="gui-notification-detail-ask">
						<div className="gui-island-work-head">
							<span className="gui-island-work-route">{mcpAuth.serverName}</span>
							<span className="gui-island-work-status">{t("mcpAuth.serverLabel")}</span>
						</div>
						<div className="gui-island-work-task">{t("mcpAuth.requiresAuth")}</div>
					</div>
				)}
				{secretRequest && (
					<div className="gui-notification-detail-ask">
						<div className="gui-island-work-head">
							<span className="gui-island-work-route">{secretRequest.name}</span>
						</div>
						<div className="gui-island-work-task">{secretRequest.purpose}</div>
					</div>
				)}
				{connectorRequest && (
					<div className="gui-notification-detail-ask">
						<div className="gui-island-work-head">
							<span className="gui-island-work-route">{connectorRequest.name}</span>
						</div>
						<div className="gui-island-work-task">{connectorRequest.purpose}</div>
					</div>
				)}
				{/* A parked draft awaiting confirmation: the exact text that
				 * would leave. The decision buttons live in the footer; the
				 * send itself happens daemon-side only after "send". */}
				{mailSend && (
					<div className="gui-notification-detail-ask">
						<div className="gui-island-work-head">
							<span className="gui-island-work-route">{mailSend.subject}</span>
							<span className="gui-island-work-status">{mailSend.from}</span>
						</div>
						<div className="gui-island-work-task">
							→ {mailSend.to.join(", ")}
							{mailSend.attachmentNames.length > 0
								? ` · ${t("mailSend.attachments", { count: String(mailSend.attachmentNames.length) })}`
								: ""}
						</div>
						<div className="gui-island-work-task" style={{ whiteSpace: "pre-wrap" }}>
							{mailSend.text.slice(0, 600)}
							{mailSend.text.length > 600 ? "…" : ""}
						</div>
					</div>
				)}
				{computerHandoff && (
					<div className="gui-notification-detail-ask">
						<div className="gui-island-work-head">
							<span className="gui-island-work-route">{t("computerHandoff.title")}</span>
						</div>
						<div className="gui-island-work-task">{computerHandoff.reason}</div>
					</div>
				)}
				{/* A conversational mailbox connect parked on the person:
				 * OAuth finishes in the browser (footer drives begin/finish),
				 * password mode collects here — credentials go straight to
				 * the daemon, never through the parked tool call. */}
				{mailConnect && (
					<div className="gui-notification-detail-ask">
						<div className="gui-island-work-head">
							<span className="gui-island-work-route">{t("mailConnect.title")}</span>
							<span className="gui-island-work-status">
								{mailConnect.mode === "oauth"
									? (mailConnect.provider ?? "google")
									: t("settings.mailAuthPassword")}
							</span>
						</div>
						<div className="flex items-center gap-1.5" role="radiogroup" aria-label={t("mailConnect.title")}>
							{(
								[
									{ value: "user", labelKey: "settings.mailKindUser" },
									{ value: "bot", labelKey: "settings.mailKindBot" },
								] as const
							).map(option => (
								<button
									key={option.value}
									type="button"
									role="radio"
									aria-checked={connectKind === option.value}
									className={`gui-skill-market-chip${connectKind === option.value ? " gui-skill-market-chip--on" : ""}`}
									onClick={() => setConnectKind(option.value)}
								>
									{t(option.labelKey)}
								</button>
							))}
						</div>
						{mailConnect.mode === "password" && (
							<div className="flex flex-col gap-2">
								<input
									className="gui-input w-full"
									type="text"
									value={connectAddress}
									placeholder="you@example.com"
									aria-label={t("settings.mailAddress")}
									onChange={event => setConnectAddress(event.target.value)}
								/>
								<input
									className="gui-input w-full"
									type="password"
									value={connectPassword}
									placeholder={t("settings.mailPassword")}
									aria-label={t("settings.mailPassword")}
									autoComplete="current-password"
									onChange={event => setConnectPassword(event.target.value)}
								/>
								<input
									className="gui-input w-full"
									type="password"
									value={connectSmtpPassword}
									placeholder={t("settings.mailSmtpPassword")}
									aria-label={t("settings.mailSmtpPassword")}
									autoComplete="current-password"
									onChange={event => setConnectSmtpPassword(event.target.value)}
								/>
							</div>
						)}
						{mailConnect.mode === "oauth" && mailConnect.address && (
							<div className="gui-island-work-task">
								{t("mailConnect.signedIn", { address: mailConnect.address })}
							</div>
						)}
					</div>
				)}
				{(safeInternalUrl(entry.url) || entry.actions?.length) && (
					<div className="gui-notification-detail-actions">
						{safeInternalUrl(entry.url) &&
							(() => {
								const url = safeInternalUrl(entry.url)!;
								return (
									<a
										className="gui-notification-detail-link"
										href={url}
										onClick={event => {
											if (url.startsWith("/capability")) {
												event.preventDefault();
												const parsed = new URL(url, "https://musepi.local");
												const plugin = parsed.searchParams.get("plugin");
												dispatchDeepLink(plugin ? `app://plugin/${plugin}` : "app://view/capability");
											}
										}}
									>
										<Icon name="external-link" className="h-3.5 w-3.5" />
										{t("shell.notificationOpenLink")}
									</a>
								);
							})()}
						{entry.actions?.map(action => {
							const safeUrl = action.url ? safeInternalUrl(action.url) : null;
							return safeUrl ? (
								<a
									key={action.id}
									className="gui-notification-detail-link"
									href={safeUrl}
									onClick={event => {
										if (safeUrl.startsWith("/capability")) {
											event.preventDefault();
											const parsed = new URL(safeUrl, "https://musepi.local");
											const plugin = parsed.searchParams.get("plugin");
											dispatchDeepLink(plugin ? `app://plugin/${plugin}` : "app://view/capability");
										}
									}}
								>
									{action.label}
								</a>
							) : (
								<span key={action.id} className="gui-notification-detail-action-label">
									{action.label}
								</span>
							);
						})}
					</div>
				)}
				{entry.details && (
					<div className="gui-notification-detail-details">
						<div className="gui-notification-detail-details-label">{t("shell.notificationDetails")}</div>
						<pre>{entry.details}</pre>
					</div>
				)}
				{(() => {
					const sourceLabel = sourceDisplayLabelOf(entry);
					if (!sourceLabel) return null;
					return (
						<div className="gui-notification-detail-source">
							<span>{t("shell.notificationSource")}</span>
							<code>{sourceLabel}</code>
						</div>
					);
				})()}
			</div>
			<footer className="gui-notification-detail-foot">
				{/* A live approval is decided here, on the note that carries it —
				 *  the same press the feed row offers, with the full prompt
				 *  above to judge by. A landed decision removes the entry and
				 *  the host closes this panel on it. */}
				{approval && (
					<>
						<button
							type="button"
							className="gui-notification-detail-jump gui-notification-approval-btn"
							disabled={approvalBusy}
							onClick={() => decideApproval(true)}
						>
							{t("shell.approveTool")}
						</button>
						<button
							type="button"
							className="gui-notification-detail-jump gui-notification-approval-btn gui-notification-approval-deny"
							disabled={approvalBusy}
							onClick={() => decideApproval(false)}
						>
							{t("shell.denyTool")}
						</button>
						{approvalError && (
							<span className="gui-notification-approval-error" role="alert">
								{approvalError}
							</span>
						)}
					</>
				)}
				{/* A pending learning decided here, on the note that carries it —
				 * the same queue the island pod gates, approved into the
				 * bot's own skills dir or dropped. */}
				{learning && (
					<>
						<button
							type="button"
							className="gui-notification-detail-jump gui-notification-approval-btn"
							disabled={learningBusy}
							onClick={() => decideLearning(true)}
						>
							{t("agents.learningApprove")}
						</button>
						<button
							type="button"
							className="gui-notification-detail-jump gui-notification-approval-btn gui-notification-approval-deny"
							disabled={learningBusy}
							onClick={() => decideLearning(false)}
						>
							{t("agents.learningReject")}
						</button>
						{learningError && (
							<span className="gui-notification-approval-error" role="alert">
								{learningError}
							</span>
						)}
					</>
				)}
				{/* The delegation's closing moves, mirroring the island works
				 * pod: answer a blocking question by nudge, or settle the
				 * work. The note itself stays as the record. */}
				{work && work.status === "running" && (
					<>
						{work.question && (
							<>
								<input
									type="text"
									value={workNudge}
									placeholder={t("agents.worksNudgePlaceholder")}
									aria-label={t("agents.worksNudgePlaceholder")}
									disabled={workBusy}
									onChange={event => setWorkNudge(event.target.value)}
									onKeyDown={event => {
										if (event.key === "Enter" && workNudge.trim()) {
											actOnWork({ type: "nudge", text: workNudge.trim() });
										}
									}}
								/>
								<button
									type="button"
									className="gui-notification-detail-jump gui-notification-approval-btn"
									disabled={workBusy || !workNudge.trim()}
									onClick={() => actOnWork({ type: "nudge", text: workNudge.trim() })}
								>
									{t("agents.worksNudgeSend")}
								</button>
							</>
						)}
						<button
							type="button"
							className="gui-notification-detail-jump gui-notification-approval-btn gui-notification-approval-deny"
							disabled={workBusy}
							onClick={() => actOnWork({ type: "cancel" })}
						>
							{t("agents.worksCancel")}
						</button>
					</>
				)}
				{work && work.status === "abandoned" && (
					<>
						<button
							type="button"
							className="gui-notification-detail-jump gui-notification-approval-btn"
							disabled={workBusy}
							onClick={() => actOnWork({ type: "resume" })}
						>
							{t("agents.worksResume")}
						</button>
						<button
							type="button"
							className="gui-notification-detail-jump gui-notification-approval-btn gui-notification-approval-deny"
							disabled={workBusy}
							onClick={() => actOnWork({ type: "abandon" })}
						>
							{t("agents.worksAbandon")}
						</button>
					</>
				)}
				{work && workError && (
					<span className="gui-notification-approval-error" role="alert">
						{workError}
					</span>
				)}
				{/* The room's goal lifecycle and hold release, mirroring the
				 * island pods' presses over the whole-identity upsert. */}
				{group?.goal && group.goal.status === "active" && (
					<button
						type="button"
						className="gui-notification-detail-jump gui-notification-approval-btn"
						disabled={groupBusy}
						onClick={() => actOnGroup({ type: "goalStatus", status: "paused" })}
					>
						{t("general.goalPause")}
					</button>
				)}
				{group?.goal && group.goal.status === "paused" && (
					<button
						type="button"
						className="gui-notification-detail-jump gui-notification-approval-btn"
						disabled={groupBusy}
						onClick={() => actOnGroup({ type: "goalStatus", status: "active" })}
					>
						{t("general.goalResume")}
					</button>
				)}
				{group?.goal && group.goal.status !== "done" && (
					<button
						type="button"
						className="gui-notification-detail-jump gui-notification-approval-btn"
						disabled={groupBusy}
						onClick={() => actOnGroup({ type: "goalStatus", status: "done" })}
					>
						{t("general.goalStatusComplete")}
					</button>
				)}
				{group?.hold && (
					<button
						type="button"
						className="gui-notification-detail-jump gui-notification-approval-btn"
						disabled={groupBusy}
						onClick={() => actOnGroup({ type: "hold", held: false })}
					>
						{t("agents.groupsResume")}
					</button>
				)}
				{group && groupError && (
					<span className="gui-notification-approval-error" role="alert">
						{groupError}
					</span>
				)}
				{mcpAuth && (
					<>
						<button
							type="button"
							className="gui-notification-detail-jump gui-notification-approval-btn"
							disabled={mcpBusy}
							onClick={() => actOnMcpAuth({ type: "authorize" })}
						>
							{t("mcpAuth.authorize")}
						</button>
						<button
							type="button"
							className="gui-notification-detail-jump gui-notification-approval-btn gui-notification-approval-deny"
							disabled={mcpBusy}
							onClick={() => actOnMcpAuth({ type: "cancel" })}
						>
							{t("mcpAuth.cancel")}
						</button>
						{mcpError && (
							<span className="gui-notification-approval-error" role="alert">
								{mcpError}
							</span>
						)}
					</>
				)}
				{mailSend && (
					<>
						<button
							type="button"
							className="gui-notification-detail-jump gui-notification-approval-btn"
							disabled={mailBusy}
							onClick={() => actOnMailSend("send")}
						>
							{t("mailSend.send")}
						</button>
						<button
							type="button"
							className="gui-notification-detail-jump gui-notification-approval-btn gui-notification-approval-deny"
							disabled={mailBusy}
							onClick={() => actOnMailSend("decline")}
						>
							{t("mailSend.decline")}
						</button>
						{mailError && (
							<span className="gui-notification-approval-error" role="alert">
								{mailError}
							</span>
						)}
					</>
				)}
				{computerHandoff && (
					<>
						<button
							type="button"
							className="gui-notification-detail-jump gui-notification-approval-btn"
							disabled={handoffBusy}
							onClick={() => actOnComputerHandoff("done")}
						>
							{t("computerHandoff.done")}
						</button>
						<button
							type="button"
							className="gui-notification-detail-jump gui-notification-approval-btn gui-notification-approval-deny"
							disabled={handoffBusy}
							onClick={() => actOnComputerHandoff("decline")}
						>
							{t("computerHandoff.decline")}
						</button>
						{handoffError && (
							<span className="gui-notification-approval-error" role="alert">
								{handoffError}
							</span>
						)}
					</>
				)}
				{mailConnect?.mode === "oauth" && (
					<>
						<button
							type="button"
							className="gui-notification-detail-jump gui-notification-approval-btn"
							disabled={connectBusy}
							onClick={() => actOnMailConnect({ type: "begin" })}
						>
							{t("mailConnect.begin")}
						</button>
						<button
							type="button"
							className="gui-notification-detail-jump gui-notification-approval-btn"
							disabled={connectBusy || !mailConnect.flowId}
							onClick={() => actOnMailConnect({ type: "finish", kind: connectKind })}
						>
							{t("mailConnect.finish")}
						</button>
					</>
				)}
				{mailConnect?.mode === "password" && (
					<button
						type="button"
						className="gui-notification-detail-jump gui-notification-approval-btn"
						disabled={connectBusy || !connectAddress.trim() || !connectPassword}
						onClick={() =>
							actOnMailConnect({
								type: "password",
								kind: connectKind,
								address: connectAddress.trim(),
								password: connectPassword,
								...(connectSmtpPassword.trim() ? { smtpPassword: connectSmtpPassword.trim() } : {}),
							})
						}
					>
						{t("mailConnect.connect")}
					</button>
				)}
				{mailConnect && (
					<>
						<button
							type="button"
							className="gui-notification-detail-jump gui-notification-approval-btn gui-notification-approval-deny"
							disabled={connectBusy}
							onClick={() => actOnMailConnect({ type: "cancel" })}
						>
							{t("mailConnect.cancel")}
						</button>
						{connectError && (
							<span className="gui-notification-approval-error" role="alert">
								{connectError}
							</span>
						)}
					</>
				)}
				{/* The task, when the note names one: the schedule, its next run and
				 *  its history live there, and the conversation is only where one
				 *  occurrence happened to run. */}
				{entry.meta?.taskId && (
					<button
						type="button"
						className="gui-notification-detail-jump"
						onClick={() => onOpenScheduledTask(entry.meta?.taskId as string)}
					>
						<Icon name="timer" className="h-3.5 w-3.5" />
						{t("shell.notificationOpenTask")}
					</button>
				)}
				{/* The jump is offered ONLY when the note names a conversation: a
				 *  button that lands on whichever chat happens to be open is worse
				 *  than no button, because it looks like it worked. */}
				{entry.sessionId && (
					<button
						type="button"
						className="gui-notification-detail-jump"
						onClick={() => onOpenSession(entry.sessionId as string)}
					>
						<Icon name="chat-3" className="h-3.5 w-3.5" />
						{t("shell.notificationGoToChat")}
					</button>
				)}
				{/* The note as a prompt: title, body, technical details and where it
				 *  came from, so the reader does not retype a stack trace into a
				 *  chat the tool cannot see. */}
				<button
					type="button"
					className="gui-notification-detail-fix"
					onClick={event => onFixWithAgent(entry, event.currentTarget)}
				>
					<Icon name="ai-generate-2" className="h-3.5 w-3.5" />
					{t("shell.notificationFixWithAgent")}
				</button>
				<button type="button" className="gui-notification-detail-delete" onClick={() => onDelete(entry)}>
					<Icon name="delete-bin" className="h-3.5 w-3.5" />
					{t("shell.notificationDelete")}
				</button>
			</footer>
		</section>
	);
}
