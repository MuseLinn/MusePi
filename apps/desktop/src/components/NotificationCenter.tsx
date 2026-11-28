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
import { MenuPopup } from "./MenuPopup";
import { NotificationDetailPanel } from "./notifications/NotificationDetailPanel";
import { NotificationFeed } from "./notifications/NotificationFeed";

/**
 * The header bell: unread badge, the notification feed, and the detail of the
 * selected note beside it.
 *
 * Nothing is marked read when the popover opens — with a detail panel and a
 * per-row read state that would clear every unread dot on a glance at the bell.
 * Reading happens when a row is opened, the way a system notification centre
 * behaves, and the header carries its own "mark all read" for a bulk sweep.
 *
 * The panel itself paints nothing (see `.gui-notification-center`): it is a
 * transparent column, and the title, the rows and the footer are each a glass
 * card, so the page shows through between them.
 */
export function NotificationCenter(): ReactNode {
	const locale = useLocale();
	const entries = useSyncExternalStore(subscribeNotificationHistory, listNotificationHistory);
	const unread = unreadNotificationHistoryCount();
	const [open, setOpen] = useState(false);
	const [selectedId, setSelectedId] = useState<number | null>(null);
	const [now, setNow] = useState(() => Date.now());
	const anchorRef = useRef<HTMLButtonElement | null>(null);
	const label = unread > 0 ? t("shell.notificationsWithUnread", { count: unread }) : t("shell.notifications");
	const selected = selectedId === null ? null : (entries.find(entry => entry.id === selectedId) ?? null);

	useEffect(() => {
		if (!open) return;
		const timer = window.setInterval(() => setNow(Date.now()), 30_000);
		return () => window.clearInterval(timer);
	}, [open]);

	// A note removed while selected (dismissed from the list, cleared) closes the
	// detail instead of leaving the panel pointed at nothing.
	useEffect(() => {
		if (selectedId !== null && !entries.some(entry => entry.id === selectedId)) setSelectedId(null);
	}, [entries, selectedId]);

	// Publish where the bell sits, so the notice deck can align under it: the
	// header has controls to the bell's right, so anchoring to the window edge
	// would put the deck beneath those. Measured on mount, on window resize and
	// on the trigger's own box changes (a narrow header hides neighbours).
	useEffect(() => {
		const trigger = anchorRef.current;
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

	const toggleOpen = (): void => {
		if (!open) setNow(Date.now());
		setOpen(value => !value);
	};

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
				ref={anchorRef}
				className="gui-tool-btn gui-tool-btn--p2 gui-notification-trigger"
				title={label}
				aria-label={label}
				aria-expanded={open}
				aria-controls="gui-notification-center"
				onClick={toggleOpen}
			>
				<Icon name="notification-3" className="h-4 w-4" />
				{unread > 0 && (
					<span className="gui-notification-badge" aria-hidden="true">
						{unread > 99 ? "99+" : unread}
					</span>
				)}
			</button>
			<MenuPopup
				open={open}
				className="gui-notification-center"
				anchor={anchorRef.current}
				align="right"
				onOpenChange={setOpen}
			>
				<section id="gui-notification-center" aria-label={t("shell.notifications")}>
					<header className="gui-notification-head gui-liquid-glass">
						<strong>{t("shell.notifications")}</strong>
						<div className="gui-notification-head-actions">
							{entries.length > 0 && (
								<button
									type="button"
									className="gui-notification-clear"
									onClick={markAllNotificationHistoryRead}
									disabled={unread === 0}
								>
									{t("shell.notificationMarkAllRead")}
								</button>
							)}
							{entries.length > 0 && (
								<button type="button" className="gui-notification-clear" onClick={clearNotificationHistory}>
									{t("shell.clearAllNotifications")}
								</button>
							)}
						</div>
					</header>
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
					<footer className="gui-notification-foot gui-liquid-glass">
						<button
							type="button"
							className="gui-notification-inbox-link"
							onClick={() => {
								setOpen(false);
								openNotificationInbox();
							}}
						>
							{t("shell.openNotificationInbox")}
						</button>
					</footer>
				</section>
			</MenuPopup>
		</>
	);
}
