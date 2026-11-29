import { t, useLocale } from "@musepi/client-core";
import {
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
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { prefillComposer } from "../../lib/composer-prefill";
import { filterNotificationHistory } from "../../lib/notification-format";
import { groupNotificationHistory } from "../../lib/notification-grouping";
import { notificationPrompt } from "../../lib/notification-prompt";
import { Icon } from "../../vendor/oc-icons";
import { NotificationDetailPanel } from "./parts/NotificationDetailPanel";
import { NotificationFeed } from "./parts/NotificationFeed";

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
export function NotificationInbox({ onBack }: { onBack(): void }): ReactNode {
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

	const counts = useMemo(() => {
		const byKind = { info: 0, success: 0, warning: 0, error: 0 };
		for (const entry of entries) byKind[entry.kind] += 1;
		return byKind;
	}, [entries]);

	const visible = useMemo(() => filterNotificationHistory(entries, query), [entries, query]);
	const selected = selectedId === null ? null : (entries.find(entry => entry.id === selectedId) ?? null);
	const grouped = useMemo(() => groupNotificationHistory(visible, now), [visible, now]);

	const select = (entry: NotificationHistoryEntry): void => {
		setSelectedId(entry.id);
		markNotificationHistoryRead(entry.id);
	};

	/** Stage the note as a prompt in the composer, then go to the chat. */
	const fixWithAgent = (entry: NotificationHistoryEntry): void => {
		prefillComposer(notificationPrompt(entry, t("shell.notificationAskAgent")));
		onBack();
	};

	const closeDetail = (): void => {
		setSelectedId(null);
		// The close control unmounts itself; return focus to the row it opened.
		window.requestAnimationFrame(() => {
			rootRef.current?.querySelector<HTMLElement>(".gui-notification-row-open[data-active='true']")?.focus();
		});
	};

	const kindLabel = (kind: NotificationHistoryEntry["kind"]): string =>
		kind === "error"
			? t("shell.notificationKindError")
			: kind === "warning"
				? t("shell.notificationKindWarning")
				: kind === "success"
					? t("shell.notificationKindSuccess")
					: t("shell.notificationKindInfo");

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
				{(["error", "warning", "success", "info"] as const)
					.filter(kind => counts[kind] > 0)
					.map(kind => (
						<div key={kind} className="gui-notification-stat" data-kind={kind}>
							<span className="gui-notification-stat-label">{kindLabel(kind)}</span>
							<span className="gui-notification-stat-value">{counts[kind]}</span>
						</div>
					))}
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
				<button
					type="button"
					className="gui-notification-clear"
					onClick={markAllNotificationHistoryRead}
					disabled={unread === 0}
				>
					{t("shell.notificationMarkAllRead")}
				</button>
			</div>

			<div className="gui-notification-page-body" data-detail={selected ? "open" : undefined}>
				{/* On a narrow column the detail replaces the list rather than
				 * squeezing it; Back on the detail is the way out, as in KiroCrew. */}
				{(!stacked || !selected) && (
					<div className="gui-notification-page-list" aria-label={t("shell.notificationInbox")}>
						<NotificationFeed
							entries={visible}
							selectedId={selectedId}
							onSelect={select}
							onDismiss={entry => removeNotificationHistoryEntry(entry.id)}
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
							onDelete={entry => removeNotificationHistoryEntry(entry.id)}
							onFixWithAgent={fixWithAgent}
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
