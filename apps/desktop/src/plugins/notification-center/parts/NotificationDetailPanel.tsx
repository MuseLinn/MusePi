import { t } from "@musepi/client-core";
import type { NotificationHistoryEntry } from "@musepi/client-core/src/lib/notification-history";
import type { ReactNode } from "react";
import { useEffect, useRef } from "react";
import { fullNotificationStamp } from "../../../lib/notification-format";
import { Icon, type IconName } from "../../../vendor/oc-icons";

const KIND_ICON: Record<NotificationHistoryEntry["kind"], IconName> = {
	info: "information",
	success: "check",
	warning: "alert",
	error: "error-warning",
};

const KIND_LABEL: Record<NotificationHistoryEntry["kind"], () => string> = {
	info: () => t("shell.notificationKindInfo"),
	success: () => t("shell.notificationKindSuccess"),
	warning: () => t("shell.notificationKindWarning"),
	error: () => t("shell.notificationKindError"),
};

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
	closeRef,
}: {
	entry: NotificationHistoryEntry;
	locale: string;
	onClose(): void;
	onToggleRead(entry: NotificationHistoryEntry): void;
	onDelete(entry: NotificationHistoryEntry): void;
	onFixWithAgent(entry: NotificationHistoryEntry): void;
	closeRef?: React.RefObject<HTMLButtonElement | null>;
}): ReactNode {
	const bodyRef = useRef<HTMLDivElement | null>(null);
	// A different note is a different page: start at the top instead of keeping
	// the previous note's scroll offset.
	useEffect(() => {
		bodyRef.current?.scrollTo({ top: 0 });
	}, [entry.id]);

	return (
		<section className="gui-notification-detail" aria-label={t("shell.notificationDetail")}>
			<header className="gui-notification-detail-head">
				<Icon name={KIND_ICON[entry.kind]} className="gui-notification-kind" data-kind={entry.kind} />
				<div className="gui-notification-detail-title">{entry.title || entry.message}</div>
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
				<span className="gui-notification-detail-kind">{KIND_LABEL[entry.kind]()}</span>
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
				<div className="gui-notification-detail-message">{entry.message}</div>
				{entry.details && (
					<div className="gui-notification-detail-details">
						<div className="gui-notification-detail-details-label">{t("shell.notificationDetails")}</div>
						<pre>{entry.details}</pre>
					</div>
				)}
				{entry.source && (
					<div className="gui-notification-detail-source">
						<span>{t("shell.notificationSource")}</span>
						<code>{entry.source}</code>
					</div>
				)}
			</div>
			<footer className="gui-notification-detail-foot">
				{/* The note as a prompt: title, body, technical details and where it
				 *  came from, so the reader does not retype a stack trace into a
				 *  chat the tool cannot see. */}
				<button type="button" className="gui-notification-detail-fix" onClick={() => onFixWithAgent(entry)}>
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
