import { t, useLocale } from "@musepi/client-core";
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
import type { ReactNode } from "react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { openNotificationInbox } from "../lib/notification-nav";
import { Icon } from "../vendor/oc-icons";
import { NotificationDetailPanel } from "./notifications/NotificationDetailPanel";
import { NotificationFeed } from "./notifications/NotificationFeed";
import {
	NotificationSheet,
	NotificationSheetFoot,
	NotificationSheetHead,
	notificationSheetLabel,
	useNotificationSheet,
} from "./notifications/NotificationSheet";

/**
 * The header bell: unread badge, and a right-edge sheet holding the feed and
 * the detail of the selected note.
 *
 * Nothing is marked read when the sheet opens — with a detail panel and a
 * per-row read state that would clear every unread dot on a glance at the bell.
 * Reading happens when a row is opened, the way a system notification centre
 * behaves, and the sheet carries its own "mark all read".
 *
 * The sheet paints nothing (see `.gui-notification-sheet`): the title, the rows
 * and the footer are each a glass card, so the page shows through between them.
 */
export function NotificationCenter(): ReactNode {
	const locale = useLocale();
	const sheet = useNotificationSheet();
	const entries = useSyncExternalStore(subscribeNotificationHistory, listNotificationHistory);
	const unread = unreadNotificationHistoryCount();
	const [selectedId, setSelectedId] = useState<number | null>(null);
	const [now, setNow] = useState(() => Date.now());
	const triggerRef = useRef<HTMLButtonElement | null>(null);
	const label = unread > 0 ? t("shell.notificationsWithUnread", { count: unread }) : t("shell.notifications");
	const selected = selectedId === null ? null : (entries.find(entry => entry.id === selectedId) ?? null);

	useEffect(() => {
		if (!sheet.open) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 30_000);
		return () => window.clearInterval(timer);
	}, [sheet.open]);

	// A note removed while selected (dismissed from the list, cleared) closes the
	// detail instead of leaving the panel pointed at nothing.
	useEffect(() => {
		if (selectedId !== null && !entries.some(entry => entry.id === selectedId)) setSelectedId(null);
	}, [entries, selectedId]);

	// An open sheet is closed by Escape and by a press outside; both land here
	// through the sheet's own dismissal.
	useEffect(() => {
		if (!sheet.closing) return;
		setSelectedId(null);
	}, [sheet.closing]);

	// Publish the bell's own right inset. The bell is the header's last control,
	// so this equals the header's padding — but reading it from the trigger keeps
	// the notice deck in the bell's column even if a future control is added
	// after it, instead of aligning the deck to the window edge and drifting.
	useEffect(() => {
		const trigger = triggerRef.current;
		if (!trigger || typeof window === "undefined") return;
		const publish = (): void => {
			const rect = trigger.getBoundingClientRect();
			const inset = Math.max(0, window.innerWidth - rect.right);
			document.documentElement.style.setProperty("--gui-notification-anchor-right", `${inset}px`);
		};
		publish();
		window.addEventListener("resize", publish);
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publish);
		observer?.observe(trigger);
		return () => {
			window.removeEventListener("resize", publish);
			observer?.disconnect();
			document.documentElement.style.removeProperty("--gui-notification-anchor-right");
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
				<Icon name="notification-3" className="h-4 w-4" />
				{unread > 0 && (
					<span className="gui-notification-badge" aria-hidden="true">
						{unread > 99 ? "99+" : unread}
					</span>
				)}
			</button>
			<NotificationSheet
				open={sheet.open}
				closing={sheet.closing}
				onClose={sheet.close}
				label={notificationSheetLabel()}
			>
				<section id="gui-notification-sheet" className="gui-notification-sheet-body">
					<NotificationSheetHead
						title={t("shell.notifications")}
						actions={
							entries.length > 0 ? (
								<>
									<button
										type="button"
										className="gui-notification-clear"
										onClick={markAllNotificationHistoryRead}
										disabled={unread === 0}
									>
										{t("shell.notificationMarkAllRead")}
									</button>
									<button type="button" className="gui-notification-clear" onClick={clearNotificationHistory}>
										{t("shell.clearAllNotifications")}
									</button>
								</>
							) : null
						}
					/>
					<div className="gui-notification-split" data-detail={selected ? "open" : undefined}>
						<NotificationFeed
							entries={entries}
							selectedId={selectedId}
							onSelect={select}
							onDismiss={dismiss}
							locale={locale}
							now={now}
							variant="popover"
						/>
						{selected && (
							<NotificationDetailPanel
								entry={selected}
								locale={locale}
								onClose={() => setSelectedId(null)}
								onToggleRead={toggleRead}
								onDelete={dismiss}
							/>
						)}
					</div>
					<NotificationSheetFoot
						label={t("shell.openNotificationInbox")}
						onClick={() => {
							sheet.close();
							openNotificationInbox();
						}}
					/>
				</section>
			</NotificationSheet>
		</>
	);
}
