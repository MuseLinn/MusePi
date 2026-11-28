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
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { filterNotificationHistory } from "../../lib/notification-format";
import { Icon } from "../../vendor/oc-icons";
import { DialogFrame } from "../DialogFrame";
import { NotificationDetailPanel } from "./NotificationDetailPanel";
import { NotificationFeed } from "./NotificationFeed";

/**
 * The full inbox: a summary of what arrived, a search field, and the same feed
 * the bell shows, at page scale.
 *
 * Rendered as a full-size dialog rather than a sixth shell view: the feed, the
 * detail panel and the store are identical either way, so promoting this to a
 * rail destination later is a host change, not a rewrite.
 */
export function NotificationInbox({ open, onClose }: { open: boolean; onClose(): void }): ReactNode {
	const locale = useLocale();
	const entries = useSyncExternalStore(subscribeNotificationHistory, listNotificationHistory);
	const unread = unreadNotificationHistoryCount();
	const [query, setQuery] = useState("");
	const [selectedId, setSelectedId] = useState<number | null>(null);
	const [now, setNow] = useState(() => Date.now());
	const closeRef = useRef<HTMLButtonElement | null>(null);

	useEffect(() => {
		if (!open) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 30_000);
		return () => window.clearInterval(timer);
	}, [open]);

	// Opening the inbox once marks everything read, as the bell used to on open.
	useEffect(() => {
		if (open) markAllNotificationHistoryRead();
	}, [open]);

	useEffect(() => {
		if (selectedId !== null && !entries.some(entry => entry.id === selectedId)) setSelectedId(null);
	}, [entries, selectedId]);

	const counts = useMemo(() => {
		const byKind = { info: 0, success: 0, warning: 0, error: 0 };
		for (const entry of entries) byKind[entry.kind] += 1;
		return byKind;
	}, [entries]);

	const visible = useMemo(() => filterNotificationHistory(entries, query), [entries, query]);
	const selected = selectedId === null ? null : (entries.find(entry => entry.id === selectedId) ?? null);

	const select = (entry: NotificationHistoryEntry): void => {
		setSelectedId(entry.id);
		markNotificationHistoryRead(entry.id);
	};

	const closeDetail = (): void => {
		setSelectedId(null);
		// This panel's close is the one control that unmounts itself; return focus
		// to the row it was opened from on the next paint.
		window.requestAnimationFrame(() => {
			document
				.querySelector<HTMLElement>(".gui-notification-inbox [data-active='true'] .gui-notification-row-open")
				?.focus();
		});
	};

	return (
		<DialogFrame
			open={open}
			onClose={onClose}
			className="gui-notification-inbox-dialog"
			label={t("shell.notificationInbox")}
		>
			<div className="gui-notification-inbox">
				<header className="gui-notification-inbox-head">
					<h2>{t("shell.notificationInbox")}</h2>
					<button
						type="button"
						className="gui-notification-inbox-close"
						onClick={onClose}
						aria-label={t("settings.back")}
						title={t("settings.back")}
					>
						<Icon name="close" className="h-4 w-4" />
					</button>
				</header>

				<div className="gui-notification-summary" role="group" aria-label={t("shell.notificationInbox")}>
					<div className="gui-notification-stat">
						<span className="gui-notification-stat-label">{t("shell.notificationSummaryTotal")}</span>
						<span className="gui-notification-stat-value">{entries.length}</span>
					</div>
					<div className="gui-notification-stat">
						<span className="gui-notification-stat-label">{t("shell.notificationSummaryUnread")}</span>
						<span className="gui-notification-stat-value">{unread}</span>
					</div>
					{(["error", "warning", "success", "info"] as const)
						.filter(kind => counts[kind] > 0)
						.map(kind => (
							<div key={kind} className="gui-notification-stat" data-kind={kind}>
								<span className="gui-notification-stat-label">
									{kind === "error"
										? t("shell.notificationKindError")
										: kind === "warning"
											? t("shell.notificationKindWarning")
											: kind === "success"
												? t("shell.notificationKindSuccess")
												: t("shell.notificationKindInfo")}
								</span>
								<span className="gui-notification-stat-value">{counts[kind]}</span>
							</div>
						))}
				</div>

				<div className="gui-notification-inbox-toolbar">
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
						onClick={clearNotificationHistory}
						disabled={entries.length === 0}
					>
						{t("shell.clearAllNotifications")}
					</button>
				</div>

				<div
					className="gui-notification-split gui-notification-split--page"
					data-detail={selected ? "open" : undefined}
				>
					<NotificationFeed
						entries={visible}
						selectedId={selectedId}
						onSelect={select}
						onDismiss={entry => removeNotificationHistoryEntry(entry.id)}
						locale={locale}
						now={now}
						variant="page"
						emptyMessage={query ? t("shell.notificationNoMatches") : undefined}
						emptyHint={query ? undefined : t("shell.notificationEmptyHint")}
					/>
					{selected && (
						<NotificationDetailPanel
							entry={selected}
							locale={locale}
							onClose={closeDetail}
							onToggleRead={entry =>
								entry.read ? markNotificationHistoryUnread(entry.id) : markNotificationHistoryRead(entry.id)
							}
							onDelete={entry => removeNotificationHistoryEntry(entry.id)}
						/>
					)}
				</div>
			</div>
		</DialogFrame>
	);
}
