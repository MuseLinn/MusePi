import { t } from "@musepi/client-core";
import type { NotificationHistoryEntry } from "@musepi/client-core/src/lib/notification-history";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef } from "react";
import { notificationRelativeTime } from "../../../lib/notification-format";
import { groupNotificationHistory, type NotificationDayGroup } from "../../../lib/notification-grouping";
import { Icon, type IconName } from "../../../vendor/oc-icons";

/** Glyph per kind — the only element carrying the kind colour, as in the toast stack. */
const KIND_ICON: Record<NotificationHistoryEntry["kind"], IconName> = {
	info: "information",
	success: "check",
	warning: "alert",
	error: "error-warning",
};

const GROUP_LABEL: Record<NotificationDayGroup, () => string> = {
	today: () => t("shell.notificationGroupToday"),
	yesterday: () => t("shell.notificationGroupYesterday"),
	week: () => t("shell.notificationGroupThisWeek"),
	earlier: () => t("shell.notificationGroupEarlier"),
};

export interface NotificationFeedProps {
	entries: readonly NotificationHistoryEntry[];
	selectedId: number | null;
	onSelect(entry: NotificationHistoryEntry): void;
	onDismiss(entry: NotificationHistoryEntry): void;
	/** Locale for the relative timestamp; the host reads it so the feed stays hook-free here. */
	locale: string;
	now: number;
	/** `popover` tightens spacing; `page` uses the wider inbox rhythm. */
	variant?: "popover" | "page";
	/** Shown instead of the list when there is nothing to render. */
	emptyMessage?: string;
	/** Shown under the empty message. */
	emptyHint?: string;
}

/**
 * The notification list, shared by the bell popover and the inbox.
 *
 * Presentational on purpose: the host owns the selection, the store owns the
 * entries. A row is one button plus its own dismiss control, and rows are
 * grouped by day so a long history reads as a diary rather than a wall.
 */
export function NotificationFeed({
	entries,
	selectedId,
	onSelect,
	onDismiss,
	locale,
	now,
	variant = "popover",
	emptyMessage,
	emptyHint,
}: NotificationFeedProps): ReactNode {
	const groups = useMemo(() => groupNotificationHistory(entries, now), [entries, now]);
	const listRef = useRef<HTMLUListElement | null>(null);
	const previousLength = useRef(entries.length);

	// A dismissal removes the row under the pointer; hand focus to the next
	// surviving row so a keyboard reader does not land on <body>.
	useEffect(() => {
		if (entries.length >= previousLength.current) {
			previousLength.current = entries.length;
			return;
		}
		previousLength.current = entries.length;
		if (document.activeElement && document.activeElement !== document.body) return;
		listRef.current?.querySelector<HTMLElement>(".gui-notification-row-open")?.focus();
	}, [entries.length]);

	if (entries.length === 0) {
		return (
			<div className="gui-notification-feed gui-notification-feed--empty" data-variant={variant}>
				<div className="gui-notification-empty">
					<Icon name="notification-3" className="gui-notification-empty-icon" />
					<div className="gui-notification-empty-title">{emptyMessage ?? t("shell.noNotifications")}</div>
					{emptyHint && <div className="gui-notification-empty-hint">{emptyHint}</div>}
				</div>
			</div>
		);
	}

	return (
		<div className="gui-notification-feed" data-variant={variant}>
			<ul ref={listRef} className="gui-notification-groups">
				{groups.map(({ group, entries: rows }) => (
					<li key={group} className="gui-notification-group">
						<div className="gui-notification-group-label">{GROUP_LABEL[group]()}</div>
						<ul className="gui-notification-group-rows">
							{rows.map(entry => {
								const unread = !entry.read;
								const active = entry.id === selectedId;
								return (
									<li key={entry.id} className="gui-notification-item">
										<button
											type="button"
											className={`gui-notification-row-open gui-liquid-glass${unread ? " gui-notification-row-open--unread" : ""}`}
											data-kind={entry.kind}
											data-active={active ? "true" : undefined}
											aria-current={active ? "true" : undefined}
											onClick={() => onSelect(entry)}
										>
											<Icon name={KIND_ICON[entry.kind]} className="gui-notification-kind" />
											<span className="gui-notification-copy">
												<span className="gui-notification-title">{entry.title || entry.message}</span>
												{entry.title && <span className="gui-notification-message">{entry.message}</span>}
											</span>
											<span className="gui-notification-trailing">
												<time
													className="gui-notification-time"
													dateTime={new Date(entry.createdAt).toISOString()}
												>
													{notificationRelativeTime(entry.createdAt, now, locale)}
												</time>
												{unread && <span className="gui-notification-unread-dot" aria-hidden="true" />}
											</span>
										</button>
										<button
											type="button"
											className="gui-notification-row-dismiss"
											onClick={() => onDismiss(entry)}
											aria-label={t("shell.notificationDelete")}
											title={t("shell.notificationDelete")}
										>
											<Icon name="close" className="h-3 w-3" />
										</button>
									</li>
								);
							})}
						</ul>
					</li>
				))}
			</ul>
		</div>
	);
}
