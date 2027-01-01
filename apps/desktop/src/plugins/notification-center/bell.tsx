import { playAttentionBounce, type RpcClient, SearchField, SlidingNumber, t, useLocale } from "@musepi/client-core";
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
	removeNotificationHistoryEntry,
	subscribeNotificationHistory,
	unreadNotificationHistoryCount,
} from "@musepi/client-core/src/lib/notification-history";
import {
	openNotificationChat,
	openNotificationInbox,
	openNotificationSession,
	publishNotificationSheetOpen,
	subscribeNotificationNoteRequest,
} from "@musepi/client-core/src/lib/notification-nav";
import { openScheduledTask } from "@musepi/client-core/src/lib/scheduled-task-nav";
import { observeResize } from "@musepi/client-ui-primitives/src/client/shared-resize";
import { CheckCheck as CheckCheckIcon, Trash2 as Trash2Icon } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { prefillComposer } from "../../lib/composer-prefill";
import { notificationPrompt } from "../../lib/notification-prompt";
import { flyToComposer } from "../../lib/quote-flight";
import { decideNotificationApproval } from "./parts/approval-decision";
import { answerNotificationAsk } from "./parts/ask-answer";
import { useMemberResolver } from "./parts/BotMemberFace";
import { NotificationDetailPanel } from "./parts/NotificationDetailPanel";
import { NotificationFeed } from "./parts/NotificationFeed";
import {
	NotificationSheet,
	NotificationSheetHead,
	notificationSheetLabel,
	useNotificationSheet,
} from "./parts/NotificationSheet";

/** Bell icon node (lucide `Bell`), kept local so the header does not import one. */
const BellIcon = [
	["path", { d: "M10.268 21a2 2 0 0 0 3.464 0", key: "bell-1" }],
	[
		"path",
		{
			d: "M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326",
			key: "bell-2",
		},
	],
] as const;

/**
 * The header bell: a right-edge sheet holding the notification feed.
 *
 * Two layouts inside one card column, exactly as the reference centre does it:
 * the list, and — when a row is opened — the detail PLUS the list, shifted left
 * so the detail sits in the space the shell gives up. Closing the detail puts
 * the list back under the bell.
 *
 * Nothing is marked read by opening the sheet; reading happens on selection,
 * and the head's check-check sweeps the whole list.
 */
function NotificationCenterBell({ rpc }: { rpc?: RpcClient | null } = {}): ReactNode {
	// Approval rows decide inline only when the shell handed over its daemon
	// bridge (the header seat does); without it the row offers no button it
	// cannot send — the feed enforces that by the prop's absence.
	const onDecideApproval = rpc
		? (entry: NotificationHistoryEntry, approved: boolean) => decideNotificationApproval(rpc, entry, approved)
		: undefined;
	const onAnswerAsk = rpc
		? (entry: NotificationHistoryEntry, answer: import("@musepi/client-core/src/components/AskCard").AskAnswer) =>
				answerNotificationAsk(rpc, entry, answer)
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
	const sheet = useNotificationSheet();
	const entries = useSyncExternalStore(subscribeNotificationHistory, listNotificationHistory);
	const unread = unreadNotificationHistoryCount();
	const [selectedId, setSelectedId] = useState<number | null>(null);
	const [query, setQuery] = useState("");
	const [clearingAll, setClearingAll] = useState(false);
	const [now, setNow] = useState(() => Date.now());
	const triggerRef = useRef<HTMLButtonElement | null>(null);
	const prevUnreadRef = useRef(unread);
	useEffect(() => {
		if (unread > prevUnreadRef.current && triggerRef.current) {
			playAttentionBounce(triggerRef.current, { heightPx: 10, hops: 2, durationMs: 360 });
		}
		prevUnreadRef.current = unread;
	}, [unread]);
	const label = unread > 0 ? t("shell.notificationsWithUnread", { count: unread }) : t("shell.notifications");
	const selected = selectedId === null ? null : (entries.find(entry => entry.id === selectedId) ?? null);

	useEffect(() => {
		if (!sheet.open) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 30_000);
		return () => window.clearInterval(timer);
	}, [sheet.open]);

	useEffect(() => {
		if (selectedId !== null && !entries.some(entry => entry.id === selectedId)) setSelectedId(null);
	}, [entries, selectedId]);

	// A live card is the same note as the row it becomes, so clicking the card
	// asks the bell to show THAT note — opening the sheet on it rather than a
	// second, card-local detail the bell knows nothing about.
	// A card and the row it becomes must never be on screen together: the live
	// deck retires while this sheet is open, exactly as the reference retires its
	// pending banner when the popover opens.
	useEffect(() => {
		publishNotificationSheetOpen(sheet.open);
		// Unmounting mid-sheet (the settings shell's own bell leaving with
		// settings) must publish closed: the deck reads this state to retire
		// itself, and a stale `true` would keep it hidden for good.
		return () => {
			if (sheet.open) publishNotificationSheetOpen(false);
		};
	}, [sheet.open]);

	useEffect(
		() =>
			subscribeNotificationNoteRequest(id => {
				setSelectedId(id);
				markNotificationHistoryRead(id);
				sheet.show();
			}),
		[sheet],
	);

	// Publish the bell's position for the deck's fly-to-bell exit vector. The
	// deck itself is positioned by CSS on the SHEET's card edge (17px from
	// the window's right — columns 8 + groups 4 + gutter 5), so a live card
	// and the history row it becomes share one column in every shell; the
	// bell's own inset differs from that by the titleBarOverlay carve on
	// Windows, which is exactly the mismatch this split removes. Only the
	// exit vector still needs the bell: it measures where a leaving card
	// travels TO.
	useEffect(() => {
		const trigger = triggerRef.current;
		if (!trigger || typeof window === "undefined") return;
		let lastRight = "";
		let lastY = "";
		let rafId = 0;
		const publish = (): void => {
			rafId = 0;
			const rect = trigger.getBoundingClientRect();
			// The settings shell owns the chat column and keeps the header mounted
			// with `display: none`, so this box reads 0x0 there and the derived
			// inset became the WHOLE viewport — a leaving card would fly to a
			// point off-screen. An unmeasurable bell says nothing new about
			// where it sits, so keep the last real numbers instead of dropping
			// them (the settings bell instance publishes its own while open).
			if (rect.width <= 0 || rect.height <= 0) return;
			const nextRight = `${Math.round(Math.max(0, window.innerWidth - rect.right))}px`;
			const nextY = `${Math.round(rect.top + rect.height / 2)}px`;
			if (nextRight !== lastRight) {
				lastRight = nextRight;
				document.documentElement.style.setProperty("--gui-notification-anchor-right", nextRight);
			}
			// The bell's centre, in viewport coordinates: a dismissing card flies
			// HERE. Both halves are published together and stay one source.
			if (nextY !== lastY) {
				lastY = nextY;
				document.documentElement.style.setProperty("--gui-notification-anchor-y", nextY);
			}
		};
		const schedule = (): void => {
			if (rafId) return;
			rafId = requestAnimationFrame(publish);
		};
		publish();
		window.addEventListener("resize", schedule, { passive: true });
		const unobserveResize = observeResize(trigger, schedule);
		return () => {
			if (rafId) cancelAnimationFrame(rafId);
			window.removeEventListener("resize", schedule);
			unobserveResize();
			document.documentElement.style.removeProperty("--gui-notification-anchor-right");
			document.documentElement.style.removeProperty("--gui-notification-anchor-y");
		};
	}, []);

	const select = (entry: NotificationHistoryEntry): void => {
		setSelectedId(entry.id);
		markNotificationHistoryRead(entry.id);
	};

	const toggleRead = (entry: NotificationHistoryEntry): void => {
		if (entry.read) markNotificationHistoryUnread(entry.id);
		else markNotificationHistoryRead(entry.id);
	};

	const dismiss = (entry: NotificationHistoryEntry): void => {
		removeNotificationHistoryEntry(entry.id);
	};

	/** Stage the note as a prompt and leave for the conversation it belongs in. */
	const fixWithAgent = (entry: NotificationHistoryEntry, source?: HTMLElement): void => {
		// The chip flies first, while both ends are on screen; then the shell
		// swap happens (the hand-off waits for the composer to mount, so the
		// text cannot land before the surface exists).
		if (source) flyToComposer(source);
		openNotificationChat();
		prefillComposer(notificationPrompt(entry, t("shell.notificationAskAgent")));
		sheet.close();
	};

	const visible = useMemo(() => {
		const needle = query.trim().toLowerCase();
		if (!needle) return entries;
		return entries.filter(entry =>
			`${entry.title ?? ""}\n${entry.message}\n${entry.details ?? ""}`.toLowerCase().includes(needle),
		);
	}, [entries, query]);

	return (
		<>
			<button
				type="button"
				ref={triggerRef}
				className="gui-tool-btn gui-tool-btn--p2 gui-notification-trigger"
				title={label}
				aria-label={label}
				aria-expanded={sheet.open}
				aria-controls="gui-notification-sheet"
				onClick={sheet.toggle}
			>
				<MorphIcon icon={BellIcon} size={16} spring="snappy" reducedMotion="user" className="h-4 w-4" />
				{unread > 0 && (
					<span className="gui-notification-badge" aria-hidden="true">
						<SlidingNumber value={unread} format={n => (n > 99 ? "99+" : String(n))} />
					</span>
				)}
			</button>
			<NotificationSheet
				open={sheet.open}
				closing={sheet.closing}
				onClose={sheet.close}
				label={notificationSheetLabel()}
				detail={selected !== null}
			>
				<div className="gui-notification-columns">
					<div className="gui-notification-columns-main" data-clearing={clearingAll ? "true" : undefined}>
						<NotificationSheetHead>
							<div className="gui-notification-head-row">
								<strong>{t("shell.notifications")}</strong>
								<div className="gui-notification-head-actions">
									<button
										type="button"
										className="gui-notification-icon-btn"
										onClick={markAllNotificationHistoryRead}
										disabled={unread === 0}
										title={t("shell.notificationMarkAllRead")}
										aria-label={t("shell.notificationMarkAllRead")}
									>
										<MorphIcon
											icon={CheckCheckIcon}
											size={15}
											spring="snappy"
											reducedMotion="user"
											className="h-[15px] w-[15px]"
										/>
									</button>
									<button
										type="button"
										className="gui-notification-icon-btn"
										onClick={() => {
											if (clearingAll || entries.length === 0) return;
											setClearingAll(true);
											// Clear-all dusts every visible card while list chrome fades out
											// in sync, then empties so the empty card enters cleanly.
											void disintegrateAllNotificationCards(document)
												.then(clearNotificationHistory)
												.finally(() => setClearingAll(false));
										}}
										disabled={entries.length === 0 || clearingAll}
										title={t("shell.clearAllNotifications")}
										aria-label={t("shell.clearAllNotifications")}
									>
										<MorphIcon
											icon={Trash2Icon}
											size={15}
											spring="snappy"
											reducedMotion="user"
											className="h-[15px] w-[15px]"
										/>
									</button>
								</div>
							</div>
							<SearchField
								size="compact"
								className="gui-notification-search"
								value={query}
								onChange={setQuery}
								placeholder={t("shell.notificationSearch")}
								ariaLabel={t("shell.notificationSearch")}
							/>
							<button
								type="button"
								className="gui-notification-inbox-link"
								onClick={() => {
									sheet.close();
									openNotificationInbox();
								}}
							>
								{t("shell.openNotificationInbox")}
							</button>
						</NotificationSheetHead>
						<NotificationFeed
							entries={visible}
							selectedId={selectedId}
							revealId={selectedId}
							onSelect={select}
							onDismiss={dismiss}
							onOpenSession={sessionId => {
								sheet.close();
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
							variant="popover"
							emptyMessage={query ? t("shell.notificationNoMatches") : undefined}
						/>
						{entries.length > 0 && (
							<div className="gui-notification-foot gui-liquid-glass">
								<span>{t("shell.notificationSummaryTotal")}</span>
								<strong>{entries.length}</strong>
								<span>{t("shell.notificationSummaryUnread")}</span>
								<strong data-unread={unread > 0 ? "true" : undefined}>{unread}</strong>
							</div>
						)}
					</div>
					{selected && (
						<div className="gui-notification-columns-detail" data-clearing={clearingAll ? "true" : undefined}>
							<NotificationDetailPanel
								entry={selected}
								locale={locale}
								onClose={() => {
									const id = selectedId;
									setSelectedId(null);
									// The close control unmounts itself; return focus to
									// the row it opened (by identity — the active mark
									// clears with the selection).
									if (id !== null) {
										window.requestAnimationFrame(() => {
											document
												.querySelector<HTMLElement>(`[data-flip-key="${id}"] .gui-notification-row-open`)
												?.focus();
										});
									}
								}}
								onToggleRead={toggleRead}
								onDelete={entry => {
									void disintegrateNotificationCards([entry.id]).then(() => dismiss(entry));
								}}
								onFixWithAgent={fixWithAgent}
								onOpenSession={sessionId => {
									sheet.close();
									openNotificationSession(sessionId);
								}}
								onOpenScheduledTask={taskId => {
									sheet.close();
									openScheduledTask(taskId);
								}}
								onDecideApproval={onDecideApproval}
								onAnswerAsk={onAnswerAsk}
								memberAvatar={memberAvatar}
							/>
						</div>
					)}
				</div>
			</NotificationSheet>
		</>
	);
}

/**
 * The slot host loads the module's DEFAULT export. The component keeps its
 * `NotificationCenter` name — that is what it is and what the tests call it —
 * while the module exports it as the bell this plugin registers.
 */
export default NotificationCenterBell;
