import { type RpcClient, t, useLocale } from "@musepi/client-core";
import {
	disintegrateAllNotificationCards,
	disintegrateNotificationCards,
} from "@musepi/client-core/src/lib/disintegrate";
import {
	clearNotificationHistory,
	listNotificationHistory,
	markAllNotificationHistoryRead,
	markNotificationHistoryRead,
	markNotificationHistoryUnread,
	type NotificationHistoryEntry,
	type NotificationOrigin,
	removeNotificationHistoryEntry,
	subscribeNotificationHistory,
	unreadNotificationHistoryCount,
} from "@musepi/client-core/src/lib/notification-history";
import { openNotificationSession } from "@musepi/client-core/src/lib/notification-nav";
import {
	computerHandoffs,
	connectorRequests,
	mailSendRequests,
	mcpAuthRequests,
	secretRequests,
} from "@musepi/client-core/src/lib/notification-requests";
import { filterNotificationHistory, originLabel } from "@musepi/client-core/src/lib/notification-text";
import { openScheduledTask } from "@musepi/client-core/src/lib/scheduled-task-nav";
import { WorkspacePageHeader } from "@musepi/client-ui-layout/src/client/WorkspacePageHeader";
import { Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { prefillComposer } from "../../lib/composer-prefill";
import { subscribePendingAsks } from "../../lib/notification-asks";
import { groupNotificationHistory } from "../../lib/notification-grouping";
import { subscribeGroupSnapshots } from "../../lib/notification-groups";
import { subscribePendingLearnings } from "../../lib/notification-learnings";
import { isWaitingEntry } from "../../lib/notification-pending";
import { notificationPrompt } from "../../lib/notification-prompt";
import { subscribeWorkViews } from "../../lib/notification-works";
import { flyToComposer } from "../../lib/quote-flight";
import { decideNotificationApproval } from "./parts/approval-decision";
import { answerNotificationAsk } from "./parts/ask-answer";
import { useMemberResolver } from "./parts/BotMemberFace";
import { actOnNotificationComputerHandoff } from "./parts/computer-handoff-decision";
import { actOnNotificationGroup } from "./parts/group-action";
import { decideNotificationLearning } from "./parts/learning-decision";
import { actOnNotificationMailSend } from "./parts/mail-send-decision";
import { actOnNotificationMcpAuth } from "./parts/mcp-auth-action";
import { NotificationDetailPanel } from "./parts/NotificationDetailPanel";
import { NotificationFeed } from "./parts/NotificationFeed";
import { actOnNotificationWork } from "./parts/work-action";

/** `popover` stacks the detail over the list; `page` keeps them side by side
 *  until the column is too narrow for both. Kept as one observer so the two
 *  surfaces cannot disagree about where the breakpoint is. */
const STACK_BELOW = 720;

/**
 * The notifications page: a summary of what arrived, a search field, and the
 * same feed the bell shows, at page scale with the detail beside it.
 *
 * A shell destination rather than a modal, because a note is something a reader
 * wants to keep open while acting on it elsewhere (switch to the session that
 * failed, then come back), and a modal forbids exactly that.
 */
function NotificationInbox({
	rpc,
	page,
	onBack: onBackProp,
}: {
	rpc?: RpcClient | null;
	/** Slot navigation contract (keyed `main`, notifications key): the shell owns the
	 *  destination, the page only needs the way back. The test harness and
	 *  older mounts pass `onBack` flat; accept both shapes. */
	page?: { onBack(): void };
	onBack?(): void;
}): ReactNode {
	const onBack = onBackProp ?? page?.onBack ?? (() => {});
	// Approval rows decide inline only with the daemon bridge in hand (the
	// page seat receives it); without it, no button that cannot send.
	const onDecideApproval = rpc
		? (entry: NotificationHistoryEntry, approved: boolean) => decideNotificationApproval(rpc, entry, approved)
		: undefined;
	const onAnswerAsk = rpc
		? (entry: NotificationHistoryEntry, answer: import("@musepi/client-core/src/components/AskCard").AskAnswer) =>
				answerNotificationAsk(rpc, entry, answer)
		: undefined;
	const onDecideLearning = rpc
		? (entry: NotificationHistoryEntry, approve: boolean) => decideNotificationLearning(rpc, entry, approve)
		: undefined;
	const onActWork = rpc
		? (entry: NotificationHistoryEntry, action: Parameters<typeof actOnNotificationWork>[2]) =>
				actOnNotificationWork(rpc, entry, action)
		: undefined;
	const onActGroup = rpc
		? (entry: NotificationHistoryEntry, action: Parameters<typeof actOnNotificationGroup>[2]) =>
				actOnNotificationGroup(rpc, entry, action)
		: undefined;
	const onActMcpAuth = rpc
		? (entry: NotificationHistoryEntry, action: Parameters<typeof actOnNotificationMcpAuth>[2]) =>
				actOnNotificationMcpAuth(rpc, entry, action)
		: undefined;
	const onActMailSend = rpc
		? (entry: NotificationHistoryEntry, decision: Parameters<typeof actOnNotificationMailSend>[2]) =>
				actOnNotificationMailSend(rpc, entry, decision)
		: undefined;
	const onActComputerHandoff = rpc
		? (entry: NotificationHistoryEntry, decision: Parameters<typeof actOnNotificationComputerHandoff>[2]) =>
				actOnNotificationComputerHandoff(rpc, entry, decision)
		: undefined;
	const member = useMemberResolver(rpc);
	const memberAvatar = useMemo(
		() => (member ? (entry: NotificationHistoryEntry) => member(entry)?.avatar : undefined),
		[member],
	);
	const memberColor = useMemo(
		() => (member ? (entry: NotificationHistoryEntry) => member(entry)?.color : undefined),
		[member],
	);
	const memberLabel = useMemo(
		() => (member ? (entry: NotificationHistoryEntry) => member(entry)?.label : undefined),
		[member],
	);
	const locale = useLocale();
	const entries = useSyncExternalStore(subscribeNotificationHistory, listNotificationHistory);
	const unread = unreadNotificationHistoryCount();
	const [query, setQuery] = useState("");
	const [selectedId, setSelectedId] = useState<number | null>(null);
	const [now, setNow] = useState(() => Date.now());
	const rootRef = useRef<HTMLDivElement | null>(null);
	const [stacked, setStacked] = useState(false);

	useEffect(() => {
		const timer = window.setInterval(() => setNow(Date.now()), 30_000);
		return () => window.clearInterval(timer);
	}, []);

	useEffect(() => {
		const root = rootRef.current;
		if (!root || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(entries_ => {
			const width = entries_[0]?.contentRect.width ?? root.clientWidth;
			setStacked(width < STACK_BELOW);
		});
		observer.observe(root);
		return () => observer.disconnect();
	}, []);

	// A note removed while selected closes the detail instead of pointing at
	// nothing.
	useEffect(() => {
		if (selectedId !== null && !entries.some(entry => entry.id === selectedId)) setSelectedId(null);
	}, [entries, selectedId]);

	/** Volume per origin and per severity: the two axes a reader sorts by. */
	const counts = useMemo(() => {
		const byOrigin = new Map<NotificationOrigin, number>();
		const bySeverity = new Map<NotificationHistoryEntry["severity"], number>();
		for (const entry of entries) {
			byOrigin.set(entry.origin, (byOrigin.get(entry.origin) ?? 0) + 1);
			bySeverity.set(entry.severity, (bySeverity.get(entry.severity) ?? 0) + 1);
		}
		return { byOrigin, bySeverity };
	}, [entries]);

	const visible = useMemo(() => filterNotificationHistory(entries, query), [entries, query]);
	/** Origin filter, `null` meaning every origin. A reader drops the cron
	 *  chatter without inventing a search term; the counts beside it come from
	 *  the same pass that builds the summary. */
	const [originFilter, setOriginFilter] = useState<NotificationOrigin | null>(null);
	/** Sender filter, `null` meaning every sender. Chips exist only when notes
	 *  actually carry a sender (a bot's member identity in `meta`); with none
	 *  present the row never renders. */
	const [memberFilter, setMemberFilter] = useState<string | null>(null);
	const memberChips = useMemo(() => {
		const byMember = new Map<string, string>();
		for (const entry of entries) {
			const id = entry.meta?.member;
			if (id && !byMember.has(id)) {
				// Resolve through the same live roster as the face / sender label:
				// a renamed bot's older notes regroup under its current name, and
				// an unresolved member keeps the label stamped on the note.
				byMember.set(id, member?.(entry)?.label ?? entry.meta?.memberLabel ?? id);
			}
		}
		return [...byMember.entries()];
	}, [entries, member]);
	/** Waiting tab: a derived view over every actionable stamp (approvals,
	 *  asks, learnings, works, groups, mail sends, parked cards, hand-offs).
	 *  Liveness lives in the payload registries, so the tab re-derives on
	 *  registry ticks as well as on history changes — settling anywhere
	 *  (island, chat card, centre) drops the row out of Waiting. */
	const [tab, setTab] = useState<"all" | "waiting">("all");
	const [pendingTick, setPendingTick] = useState(0);
	useEffect(() => {
		const bump = (): void => setPendingTick(n => n + 1);
		const offs = [
			subscribePendingAsks(bump),
			subscribePendingLearnings(bump),
			subscribeWorkViews(bump),
			subscribeGroupSnapshots(bump),
			mailSendRequests.subscribe(bump),
			mcpAuthRequests.subscribe(bump),
			secretRequests.subscribe(bump),
			connectorRequests.subscribe(bump),
			computerHandoffs.subscribe(bump),
		];
		return () => {
			for (const off of offs) off();
		};
	}, []);
	const waitingCount = useMemo(
		() => entries.filter(isWaitingEntry).length,
		// pendingTick re-derives liveness when registry payloads settle.
		[entries, pendingTick],
	);
	const filtered = useMemo(() => {
		let out = visible;
		if (tab === "waiting") out = out.filter(isWaitingEntry);
		if (originFilter !== null) out = out.filter(entry => entry.origin === originFilter);
		if (memberFilter !== null) out = out.filter(entry => entry.meta?.member === memberFilter);
		return out;
	}, [visible, tab, originFilter, memberFilter, pendingTick]);
	const selected = selectedId === null ? null : (entries.find(entry => entry.id === selectedId) ?? null);
	const grouped = useMemo(() => groupNotificationHistory(filtered, now), [filtered, now]);

	const select = (entry: NotificationHistoryEntry): void => {
		setSelectedId(entry.id);
		markNotificationHistoryRead(entry.id);
	};

	/** Stage the note as a prompt in the composer, then go to the chat. */
	const fixWithAgent = (entry: NotificationHistoryEntry, source?: HTMLElement): void => {
		// No composer is mounted on this page, so the flight finds no target
		// and skips itself; the staged prefill below still carries it.
		if (source) flyToComposer(source);
		// Back to the chat first: the hand-off waits for the composer to mount,
		// so the text cannot be dropped while this page still owns the surface.
		onBack();
		prefillComposer(notificationPrompt(entry, t("shell.notificationAskAgent")));
	};

	const closeDetail = (): void => {
		const id = selectedId;
		setSelectedId(null);
		// The close control unmounts itself; return focus to the row it opened
		// (by identity — the active mark clears with the selection).
		window.requestAnimationFrame(() => {
			if (id !== null) {
				rootRef.current?.querySelector<HTMLElement>(`[data-flip-key="${id}"] .gui-notification-row-open`)?.focus();
			}
		});
	};

	/** Origins present, most frequent first, so the busiest source leads. */
	const originChips = useMemo(
		() => [...counts.byOrigin.entries()].sort((left, right) => right[1] - left[1]),
		[counts],
	);

	return (
		<div ref={rootRef} className="gui-notification-page">
			<WorkspacePageHeader
				icon="notification-3"
				title={t("shell.notificationInbox")}
				description={t("shell.notificationInboxSubtitle")}
				onBack={onBack}
				backLabel={t("settings.back")}
			/>

			<div className="gui-notification-summary">
				<div className="gui-notification-stat">
					<span className="gui-notification-stat-label">{t("shell.notificationSummaryTotal")}</span>
					<span className="gui-notification-stat-value">{entries.length}</span>
				</div>
				<div className="gui-notification-stat" data-kind="unread">
					<span className="gui-notification-stat-label">{t("shell.notificationSummaryUnread")}</span>
					<span className="gui-notification-stat-value">{unread}</span>
				</div>
				{/* One card per origin present, busiest first: the summary answers
				 *  "what has been talking to me", which is the question a reader has
				 *  looking at a hundred notes. */}
				{originChips.map(([origin, count]) => (
					<div key={origin} className="gui-notification-stat" data-origin={origin}>
						<span className="gui-notification-stat-label">{originLabel(origin)}</span>
						<span className="gui-notification-stat-value">{count}</span>
					</div>
				))}
			</div>

			{/* The two inbox questions, as the reference inboxes split them:
			 *  everything that arrived, and what is still waiting on you. */}
			<div className="gui-notification-tabs" role="group" aria-label={t("shell.notificationInbox")}>
				<button
					type="button"
					className="gui-notification-tab"
					aria-pressed={tab === "all"}
					onClick={() => setTab("all")}
				>
					{t("shell.notificationFilterAll")}
				</button>
				<button
					type="button"
					className="gui-notification-tab"
					aria-pressed={tab === "waiting"}
					onClick={() => setTab("waiting")}
				>
					{t("shell.notificationWaitingTab")}
					{waitingCount > 0 && <span className="gui-notification-tab-count">{waitingCount}</span>}
				</button>
			</div>

			<div className="gui-notification-page-toolbar">
				<label className="gui-notification-search">
					<Icon name="search" className="h-3.5 w-3.5" />
					<input
						type="search"
						value={query}
						placeholder={t("shell.notificationSearch")}
						aria-label={t("shell.notificationSearch")}
						onChange={event => setQuery(event.target.value)}
					/>
				</label>
				{/* Origin filter: the inbox is where a long history piles up, so it
				 *  needs a way to drop one source without inventing a search term. */}
				<div className="gui-notification-filter" role="group" aria-label={t("shell.notificationFilterAll")}>
					<button
						type="button"
						className="gui-notification-filter-chip"
						aria-pressed={originFilter === null}
						onClick={() => setOriginFilter(null)}
					>
						{t("shell.notificationFilterAll")}
					</button>
					{originChips.map(([origin]) => (
						<button
							key={origin}
							type="button"
							className="gui-notification-filter-chip"
							data-origin={origin}
							aria-pressed={originFilter === origin}
							onClick={() => setOriginFilter(current => (current === origin ? null : origin))}
						>
							{originLabel(origin)}
						</button>
					))}
					{memberChips.map(([member, label]) => (
						<button
							key={member}
							type="button"
							className="gui-notification-filter-chip"
							data-member={member}
							aria-pressed={memberFilter === member}
							onClick={() => setMemberFilter(current => (current === member ? null : member))}
						>
							{label}
						</button>
					))}
				</div>
				<button
					type="button"
					className="gui-notification-clear"
					onClick={markAllNotificationHistoryRead}
					disabled={unread === 0}
				>
					{t("shell.notificationMarkAllRead")}
				</button>
				<button
					type="button"
					className="gui-notification-clear"
					onClick={() => {
						// Same dust exit as a single row's dismiss: every visible
						// card erodes, then the store empties.
						void disintegrateAllNotificationCards(document).then(clearNotificationHistory);
					}}
					disabled={entries.length === 0}
				>
					{t("shell.clearAllNotifications")}
				</button>
			</div>

			<div className="gui-notification-page-body" data-detail={selected ? "open" : undefined}>
				{/* On a narrow column the detail replaces the list rather than
				 * squeezing it; Back on the detail is the way out, as in KiroCrew. */}
				{(!stacked || !selected) && (
					<div className="gui-notification-page-list" aria-label={t("shell.notificationInbox")}>
						<NotificationFeed
							entries={filtered}
							selectedId={selectedId}
							onSelect={select}
							onDismiss={entry => removeNotificationHistoryEntry(entry.id)}
							onOpenSession={sessionId => {
								onBack();
								openNotificationSession(sessionId);
							}}
							onDecideApproval={onDecideApproval}
							memberAvatar={memberAvatar}
							memberColor={memberColor}
							memberLabel={memberLabel}
							onClearStack={doomed => {
								for (const entry of doomed) removeNotificationHistoryEntry(entry.id);
							}}
							locale={locale}
							now={now}
							variant="page"
							emptyMessage={query ? t("shell.notificationNoMatches") : undefined}
							emptyHint={query ? undefined : t("shell.notificationEmptyHint")}
						/>
					</div>
				)}
				{selected ? (
					<div className="gui-notification-page-detail">
						{stacked && (
							<button type="button" className="gui-notification-detail-back" onClick={closeDetail}>
								<Icon name="arrow-left" className="h-3.5 w-3.5" />
								{t("settings.back")}
							</button>
						)}
						<NotificationDetailPanel
							entry={selected}
							locale={locale}
							onClose={closeDetail}
							onToggleRead={entry =>
								entry.read ? markNotificationHistoryUnread(entry.id) : markNotificationHistoryRead(entry.id)
							}
							onDelete={entry => {
								void disintegrateNotificationCards([entry.id]).then(() =>
									removeNotificationHistoryEntry(entry.id),
								);
							}}
							onFixWithAgent={fixWithAgent}
							onOpenSession={sessionId => {
								onBack();
								openNotificationSession(sessionId);
							}}
							onOpenScheduledTask={taskId => {
								onBack();
								openScheduledTask(taskId);
							}}
							onDecideApproval={onDecideApproval}
							onAnswerAsk={onAnswerAsk}
							onDecideLearning={onDecideLearning}
							onActWork={onActWork}
							onActGroup={onActGroup}
							onActMcpAuth={onActMcpAuth}
							onActMailSend={onActMailSend}
							onActComputerHandoff={onActComputerHandoff}
							memberAvatar={memberAvatar}
						/>
					</div>
				) : (
					!stacked && (
						<div className="gui-notification-page-detail gui-notification-page-detail--empty">
							<div className="gui-notification-empty">
								<Icon name="notification-3" className="gui-notification-empty-icon" />
								<div className="gui-notification-empty-title">{t("shell.notificationSelectHint")}</div>
								<div className="gui-notification-empty-hint">
									{grouped.length > 0
										? t("shell.notificationSelectHintDetail")
										: t("shell.notificationEmptyHint")}
								</div>
							</div>
						</div>
					)
				)}
			</div>
		</div>
	);
}

/** The slot host loads the module's DEFAULT export; the named one stays for the
 *  tests, which import the component directly. */
export default NotificationInbox;
