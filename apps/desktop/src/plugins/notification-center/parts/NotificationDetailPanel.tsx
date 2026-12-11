import { Markdown, t } from "@musepi/client-core";
import { safeInternalUrl } from "@musepi/client-core/src/lib/notification-format";
import type { NotificationHistoryEntry } from "@musepi/client-core/src/lib/notification-history";
import { Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useEffect, useRef } from "react";
import { noteCopy } from "../../../lib/note-copy";
import { fullNotificationStamp, originIcon, originLabel, severityLabel } from "../../../lib/notification-format";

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
	closeRef,
}: {
	entry: NotificationHistoryEntry;
	locale: string;
	onClose(): void;
	onToggleRead(entry: NotificationHistoryEntry): void;
	onDelete(entry: NotificationHistoryEntry): void;
	onFixWithAgent(entry: NotificationHistoryEntry): void;
	/** Open the conversation that raised this note. */
	onOpenSession(sessionId: string): void;
	/** Open the task center on the routine that raised this note. */
	onOpenScheduledTask(taskId: string): void;
	closeRef?: React.RefObject<HTMLButtonElement | null>;
}): ReactNode {
	const bodyRef = useRef<HTMLDivElement | null>(null);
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
				<Icon
					name={originIcon(entry.origin)}
					className="gui-notification-kind"
					data-kind={entry.severity}
					data-origin={entry.origin}
				/>
				<div className="gui-notification-detail-title">{copy.title || copy.message}</div>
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
				{(safeInternalUrl(entry.url) || entry.actions?.length) && (
					<div className="gui-notification-detail-actions">
						{safeInternalUrl(entry.url) && (
							<a className="gui-notification-detail-link" href={safeInternalUrl(entry.url) ?? undefined}>
								<Icon name="external-link" className="h-3.5 w-3.5" />
								{t("shell.notificationOpenLink")}
							</a>
						)}
						{entry.actions?.map(action => {
							const safeUrl = action.url ? safeInternalUrl(action.url) : null;
							return safeUrl ? (
								<a key={action.id} className="gui-notification-detail-link" href={safeUrl}>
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
				{entry.source && (
					<div className="gui-notification-detail-source">
						<span>{t("shell.notificationSource")}</span>
						<code>{entry.source}</code>
					</div>
				)}
			</div>
			<footer className="gui-notification-detail-foot">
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
