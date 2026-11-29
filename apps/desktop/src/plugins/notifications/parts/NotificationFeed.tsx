import { t } from "@musepi/client-core";
import type { NotificationHistoryEntry } from "@musepi/client-core/src/lib/notification-history";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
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

const KIND_LABEL: Record<NotificationHistoryEntry["kind"], () => string> = {
	info: () => t("shell.notificationKindInfo"),
	success: () => t("shell.notificationKindSuccess"),
	warning: () => t("shell.notificationKindWarning"),
	error: () => t("shell.notificationKindError"),
};

const GROUP_LABEL: Record<NotificationDayGroup, () => string> = {
	today: () => t("shell.notificationGroupToday"),
	yesterday: () => t("shell.notificationGroupYesterday"),
	week: () => t("shell.notificationGroupThisWeek"),
	earlier: () => t("shell.notificationGroupEarlier"),
};

/** One rendered row: a note, plus its stack identity when the row heads one. */
interface FeedRow {
	entry: NotificationHistoryEntry;
	/** Per-day stack identity (`<day>:<source>`), when this row heads a stack. */
	stackKey?: string;
	/** How many notes the stack holds, head included. */
	stackCount: number;
	/** A member below its stack's head. */
	isChild: boolean;
}

/** Stable grouping identity: a note's source, per day. */
function stackKeyOf(group: NotificationDayGroup, entry: NotificationHistoryEntry): string | null {
	return entry.source ? `${group}:${entry.source}` : null;
}

/**
 * Flatten one day into rows, collapsing notes that share a source.
 *
 * A collapsed stack renders as its NEWEST note (the head) with a count; opening
 * it pushes the rest underneath as children. A note without a source never
 * stacks — there is nothing to group it by, and guessing would merge unrelated
 * notices.
 */
function stackRows(
	group: NotificationDayGroup,
	rows: readonly NotificationHistoryEntry[],
	expanded: ReadonlySet<string>,
): FeedRow[] {
	const stacks = new Map<string, NotificationHistoryEntry[]>();
	for (const entry of rows) {
		const key = stackKeyOf(group, entry);
		if (!key) continue;
		const bucket = stacks.get(key);
		if (bucket) bucket.push(entry);
		else stacks.set(key, [entry]);
	}
	const out: FeedRow[] = [];
	const emitted = new Set<string>();
	for (const entry of rows) {
		const key = stackKeyOf(group, entry);
		const stack = key ? (stacks.get(key) ?? []) : [];
		if (!key || stack.length < 2) {
			out.push({ entry, stackCount: 1, isChild: false });
			continue;
		}
		if (emitted.has(key)) continue;
		emitted.add(key);
		const open = expanded.has(key);
		out.push({
			entry: stack[0] as NotificationHistoryEntry,
			stackKey: key,
			stackCount: stack.length,
			isChild: false,
		});
		if (open) {
			for (const child of stack.slice(1)) {
				out.push({ entry: child, stackKey: key, stackCount: stack.length, isChild: true });
			}
		}
	}
	return out;
}

/** The one control an expanded stack carries: fold it back to its head. */
function StackFold({
	group,
	head,
	expanded,
	onCollapse,
}: {
	group: NotificationDayGroup;
	/** The stack's head; its key is what folds the stack back. */
	head: NotificationHistoryEntry;
	expanded: ReadonlySet<string>;
	onCollapse(key: string): void;
}): ReactNode {
	const key = stackKeyOf(group, head);
	if (!key || !expanded.has(key)) return null;
	return (
		<li className="gui-notification-stack-fold">
			<button type="button" className="gui-notification-stack-fold-btn" onClick={() => onCollapse(key)}>
				{t("shell.notificationCollapseStack")}
			</button>
		</li>
	);
}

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
	// Stacks are per day, keyed by the note's source. A collapsed stack shows
	// its newest note plus a count; opening it lists the rest under it.
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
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
							{stackRows(group, rows, expanded).map(({ entry, stackKey, stackCount, isChild }) => {
								const unread = !entry.read;
								const active = entry.id === selectedId;
								return (
									<li key={entry.id} className="gui-notification-item">
										<button
											type="button"
											className={`gui-notification-row-open gui-liquid-glass${unread ? " gui-notification-row-open--unread" : ""}`}
											data-kind={entry.kind}
											data-active={active ? "true" : undefined}
											data-child={isChild ? "true" : undefined}
											aria-current={active ? "true" : undefined}
											aria-expanded={stackCount > 1 ? !!stackKey && expanded.has(stackKey) : undefined}
											onClick={() => {
												// A collapsed stack's head opens the stack; any other
												// row opens the note.
												if (stackKey && stackCount > 1 && !expanded.has(stackKey)) {
													setExpanded(previous => new Set(previous).add(stackKey));
													return;
												}
												onSelect(entry);
											}}
										>
											<Icon name={KIND_ICON[entry.kind]} className="gui-notification-kind" />
											<span className="gui-notification-copy">
												{/* Every card is a headline plus a line of body, the way the
												 *  reference centre renders each note. A message-only note
												 *  takes its KIND as the headline instead of repeating the
												 *  message above itself. */}
												<span className="gui-notification-title">
													{entry.title || KIND_LABEL[entry.kind]()}
												</span>
												<span className="gui-notification-message">{entry.message}</span>
											</span>
											<span className="gui-notification-trailing">
												{/* Only the head carries the count: a pill on every child
												 *  repeats the same number down the stack. */}
												{stackKey && stackCount > 1 && !isChild && (
													<span className="gui-notification-stack-count" aria-hidden="true">
														{stackCount}
													</span>
												)}
												<time
													className="gui-notification-time"
													dateTime={new Date(entry.createdAt).toISOString()}
												>
													{notificationRelativeTime(entry.createdAt, now, locale)}
												</time>
												{unread && <span className="gui-notification-unread-dot" aria-hidden="true" />}
											</span>
										</button>
										{stackKey && stackCount > 1 && !expanded.has(stackKey) && (
											<span className="gui-notification-stack-edges" aria-hidden="true">
												<span />
												<span />
											</span>
										)}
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
							{rows.length > 1 && (
								<StackFold
									group={group}
									head={rows[0] as NotificationHistoryEntry}
									expanded={expanded}
									onCollapse={key =>
										setExpanded(previous => {
											const next = new Set(previous);
											next.delete(key);
											return next;
										})
									}
								/>
							)}
						</ul>
					</li>
				))}
			</ul>
		</div>
	);
}
