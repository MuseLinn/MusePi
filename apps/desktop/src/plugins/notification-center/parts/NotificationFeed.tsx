import { t } from "@musepi/client-core";
import { type NotificationHistoryEntry, UNTITLED_NOTE_TITLE } from "@musepi/client-core/src/lib/notification-history";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { disintegrate } from "../../../lib/disintegrate";
import { notificationPreview, notificationRelativeTime, originIcon } from "../../../lib/notification-format";
import { groupNotificationHistory, type NotificationDayGroup } from "../../../lib/notification-grouping";
import { Icon, type IconName } from "../../../vendor/oc-icons";

/** Glyph per kind — the only element carrying the kind colour, as in the toast stack. */
const KIND_ICON: Record<NotificationHistoryEntry["severity"], IconName> = {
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

/** Matches `gui-notification-fold-out`; a folding group stays mounted this long. */
const FOLD_EXIT_MS = 140;

/** One rendered row: a note, plus its stack identity when the row heads one. */
interface FeedRow {
	entry: NotificationHistoryEntry;
	/** Per-day stack identity (`<day>:<source>`), when this row heads a stack. */
	stackKey?: string;
	/** How many notes the stack holds, head included. */
	stackCount: number;
	/** A member below its stack's head. */
	isChild: boolean;
	/** This row heads a stack that is currently open. */
	stackExpanded: boolean;
	/** Every note in the head's stack, so the header's Clear empties the group
	 *  in one action instead of deleting the head alone. */
	stackIds?: number[];
	/** The group is on its way out: rendered for its exit animation only. */
	stackFolding?: boolean;
}

/** Stable grouping identity: a producer's `group` when it set one, else the
 *  note's source, per day. A schedule groups its own runs even though every run
 *  is a distinct note with its own source; a note that names neither never
 *  stacks, because there is nothing to group it by. */
function stackKeyOf(group: NotificationDayGroup, entry: NotificationHistoryEntry): string | null {
	const identity = entry.group ?? entry.source;
	return identity ? `${group}:${identity}` : null;
}

/** Localized kind name, the stack's label when the source names no sender. */
function kindLabelOf(entry: NotificationHistoryEntry): string {
	switch (entry.severity) {
		case "success":
			return t("shell.notificationKindSuccess");
		case "warning":
			return t("shell.notificationKindWarning");
		case "error":
			return t("shell.notificationKindError");
		default:
			return t("shell.notificationKindInfo");
	}
}

/**
 * The name an expanded stack's header row shows, the way macOS puts the app's
 * name above a stack: who sent the notes, never the notes themselves.
 *
 * A source that is only a transport path (`session:notice:daemon`, which every
 * unkeyed notice shares) names no sender — showing its last segment literally
 * put the word "daemon" above a group of unrelated failures. Those fall back to
 * the note kind, which is what the reader can actually act on.
 */
/**
 * The name an expanded stack's header row shows, the way macOS puts the app's
 * name above a stack: who sent the notes, never the notes themselves.
 *
 * `source` is the toast's dedupe key, not a sender field, and it has three
 * shapes worth telling apart:
 *
 *  - `session:<feature>` names the daemon feature that raised the note
 *    (`retry`, `compaction`), so it IS an author and gets a readable name;
 *  - `notice:<key>` and `message:<text>` are IDENTITIES. A producer's key is
 *    opaque, and a message-only toast keys on its own words — reading either as
 *    an author put a whole sentence in the header, which then truncated to an
 *    ellipsis and made the row look like it was twitching;
 *  - anything else names nothing usable.
 *
 * The fallback is the note kind, which is what the reader can act on.
 */
function stackLabelOf(entry: NotificationHistoryEntry): string {
	const source = entry.source ?? "";
	const separator = source.indexOf(":");
	if (separator < 0) return kindLabelOf(entry);
	const head = source.slice(0, separator);
	const tail = source.slice(separator + 1);
	if (head === "session") {
		const feature = tail.split(":").filter(Boolean).pop() ?? "";
		if (feature === "retry") return t("shell.notificationSourceRetry");
		if (feature === "compaction") return t("shell.notificationSourceCompaction");
		return kindLabelOf(entry);
	}
	// A scheduled run's source is `cron:<task>:<run>`: the tail is an id, not a
	// name. The sender is the origin itself, which is what the reader calls it.
	if (head === "cron") return t("shell.notificationOriginCron");
	return kindLabelOf(entry);
}

/**
 * Flatten one day into rows, collapsing notes that share a grouping identity.
 *
 * A collapsed stack renders as its NEWEST note (the head) with a count; opening
 * it pushes the rest underneath as children. A note with neither a `group` nor
 * a source never stacks — there is nothing to group it by, and guessing would
 * merge unrelated notices.
 */
function stackRows(
	group: NotificationDayGroup,
	rows: readonly NotificationHistoryEntry[],
	expanded: ReadonlySet<string>,
	folding: string | null,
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
			out.push({ entry, stackCount: 1, isChild: false, stackExpanded: false });
			continue;
		}
		if (emitted.has(key)) continue;
		emitted.add(key);
		// A folding group stays open for its exit animation, then collapses.
		const isFolding = folding === key;
		const open = expanded.has(key) || isFolding;
		out.push({
			entry: stack[0] as NotificationHistoryEntry,
			stackKey: key,
			stackCount: stack.length,
			isChild: false,
			stackExpanded: open,
			stackIds: stack.map(item => item.id),
			stackFolding: isFolding,
		});
		if (open) {
			for (const child of stack.slice(1)) {
				out.push({
					entry: child,
					stackKey: key,
					stackCount: stack.length,
					isChild: true,
					stackExpanded: true,
					stackFolding: isFolding,
				});
			}
		}
	}
	return out;
}

/**
 * The open stack's own header: who sent these notes, and the two controls the
 * group owns — fold it back, or empty it.
 *
 * It sits ABOVE the head card, as macOS Notification Center does, and the head
 * stays the same element underneath, so expanding never swaps the card a reader
 * was looking at. Clear names its scope rather than showing a bare glyph beside
 * "Show fewer": two icons there cannot say which one hides the group and which
 * deletes it.
 */
function StackHeader({
	entry,
	stackKey,
	stackIds,
	onCollapse,
	onClear,
}: {
	entry: NotificationHistoryEntry;
	stackKey: string;
	stackIds: readonly number[];
	onCollapse(key: string): void;
	onClear(ids: readonly number[], key: string): void;
}): ReactNode {
	const label = stackLabelOf(entry);
	// Two-press clear, as the reference centre does it: the first press arms the
	// control, the second empties the group. One press deleting a whole group is
	// the wrong default for a control sitting next to "show fewer" — a mis-aimed
	// click there is unrecoverable, and there is no undo for a cleared note.
	const [armed, setArmed] = useState(false);
	return (
		<div className="gui-notification-stack-head">
			<span className="gui-notification-stack-label" title={label}>
				{label}
			</span>
			<button
				type="button"
				className="gui-notification-stack-action"
				aria-expanded="true"
				onClick={() => onCollapse(stackKey)}
			>
				{t("shell.notificationCollapseStack")}
			</button>
			<button
				type="button"
				className="gui-notification-stack-action gui-notification-stack-action--danger"
				data-armed={armed ? "true" : undefined}
				aria-label={armed ? t("shell.notificationClearStackConfirm") : undefined}
				onClick={() => {
					if (!armed) {
						setArmed(true);
						return;
					}
					onClear(stackIds, stackKey);
				}}
				// Leaving the control disarms it, so a stray press cannot be
				// completed by a later one that happens to land in the same spot.
				onBlur={() => setArmed(false)}
				onPointerLeave={() => setArmed(false)}
				onKeyDown={event => {
					if (event.key === "Escape" && armed) {
						event.stopPropagation();
						setArmed(false);
					}
				}}
			>
				{armed ? t("shell.notificationClearStackConfirm") : t("shell.notificationClearStack")}
			</button>
		</div>
	);
}

export interface NotificationFeedProps {
	entries: readonly NotificationHistoryEntry[];
	selectedId: number | null;
	onSelect(entry: NotificationHistoryEntry): void;
	onDismiss(entry: NotificationHistoryEntry): void;
	/** Empties a whole group in one action, from the open stack's header. Falls
	 *  back to dismissing each note in turn when a host does not own bulk
	 *  deletion — the bell and the inbox do, so the header always works. */
	onClearStack?(entries: readonly NotificationHistoryEntry[]): void;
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
	onClearStack,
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
	/** The group currently folding away, kept rendered for its exit animation. */
	const [closing, setClosing] = useState<string | null>(null);
	const listRef = useRef<HTMLUListElement | null>(null);
	const previousLength = useRef(entries.length);

	/**
	 * Animate a group's height across a fold.
	 *
	 * CSS alone could not do this here (both native routes were measured: a
	 * `grid-template-rows` transition did not interpolate against the implicit
	 * track, and a per-row `max-height` finished in one frame because the content
	 * clamps it). So the list is measured before and after: the old height is
	 * written, the flag that enables the transition is set, and the next frame
	 * writes the new height and drops the flag — leaving the row free to size
	 * itself for the rest of its life.
	 */
	const listRefs = useRef(new Map<string, HTMLUListElement>()).current;
	/** The height an exiting list is animating from, keyed by group. */
	const running = useRef(new Map<string, Animation>()).current;

	/**
	 * Animate a group's height across a fold with the Web Animations API.
	 *
	 * Two CSS routes were measured and neither held here: a
	 * `grid-template-rows: 0fr → 1fr` transition did not interpolate against the
	 * implicit track (the list snapped 75px → 106px in one frame), and a per-row
	 * `max-height` completed in a single frame because the content clamps it.
	 * Driving the height explicitly avoids both: the from/to values are real
	 * numbers, and the animation owns the property for its lifetime instead of
	 * racing a transition against React's commit.
	 *
	 * The element is measured NOW, before the state change, and the animation is
	 * started AFTER it — so the "to" height describes the new content.
	 */
	/** A stack key is `<day>:<source>`; the list that holds it is keyed by the
	 *  day alone. Both the measurement and the animation address the LIST, so
	 *  every lookup has to go through this. */
	const groupOf = (stackKey: string): string => stackKey.split(":", 1)[0] ?? stackKey;

	const measure = (stackKey: string): number | null => {
		const list = listRefs.get(groupOf(stackKey));
		return list ? list.getBoundingClientRect().height : null;
	};

	/**
	 * The height the list WILL have once its members are shown.
	 *
	 * The members are in the DOM only while the group is open, so their heights
	 * are read from the collapsed card's own siblings in the stack: every member
	 * is the same row shape, and the list's padding is zero. A group of N notes
	 * therefore opens to the head plus (N - 1) member rows and the gaps between
	 * them.
	 */
	const measureOpened = (stackKey: string): number | null => {
		const list = listRefs.get(groupOf(stackKey));
		if (!list) return null;
		const items = Array.from(list.children) as HTMLElement[];
		if (items.length === 0) return null;
		// The collapsed group renders ONE row; the others are the missing height.
		const count = list.dataset.stackCount ? Number(list.dataset.stackCount) : items.length;
		if (!Number.isFinite(count) || count <= 1) return list.getBoundingClientRect().height;
		const row = items[0] as HTMLElement;
		const rowBox = row.getBoundingClientRect();
		const gap = Number.parseFloat(getComputedStyle(row).marginBottom) || 0;
		return rowBox.height + (count - 1) * (rowBox.height + gap);
	};

	const animateHeight = (stackKey: string, from: number | null, to: number | null): void => {
		if (from === null || to === null) return;
		const key = groupOf(stackKey);
		const list = listRefs.get(key);
		if (!list) return;
		running.get(key)?.cancel();
		if (Math.abs(to - from) < 1) return;
		const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
		const still = reduce || document.documentElement.classList.contains("gui-motion-off");
		const animation = list.animate([{ height: `${from}px` }, { height: `${to}px` }], {
			duration: still ? 0 : 200,
			easing: "cubic-bezier(0.32, 0.72, 0, 1)",
		});
		running.set(key, animation);
		animation.onfinish = () => {
			// Release the property so the list can size itself afterwards.
			animation.cancel();
			if (running.get(key) === animation) running.delete(key);
		};
	};

	/** Open one group, keeping every other group's state. */
	const expand = (key: string): void => {
		// Both heights are known before the commit: the list is on screen at its
		// collapsed height, and the opened height is what it reports with the
		// members rendered. Measuring the "to" after the commit is what made every
		// earlier attempt a no-op — by then it already equaled "from".
		const from = measure(key);
		const to = measureOpened(key);
		setExpanded(previous => new Set(previous).add(key));
		requestAnimationFrame(() => animateHeight(key, from, to));
	};

	/** Fold one group back to its head. */
	/**
	 * Fold a group back. The closing group is marked first and removed a beat
	 * later, so the header and its members fade out instead of vanishing in the
	 * frame that also pulls the cards below up — that single-frame removal was
	 * the jump a reader saw as "the text twitches".
	 */
	const collapse = (key: string): void => {
		// Folding: the group is open now, and will be the head's height after.
		const from = measure(key);
		const head = measureOpened(key);
		const list = listRefs.get(key);
		const firstRow = list?.firstElementChild as HTMLElement | undefined;
		const to = firstRow ? firstRow.getBoundingClientRect().height : head;
		setClosing(previous => (previous === key ? previous : key));
		requestAnimationFrame(() => animateHeight(key, from, to));
		window.setTimeout(() => {
			setExpanded(previous => {
				const next = new Set(previous);
				next.delete(key);
				return next;
			});
			setClosing(previous => (previous === key ? null : previous));
		}, FOLD_EXIT_MS);
	};

	/**
	 * Remove one note, letting its card turn to dust first.
	 *
	 * The element is passed in because only the DOM knows which box is leaving: a
	 * stacked row's card and a plain row's card are the same node shape, while
	 * the header above it is not. The state mutation waits for the exit, so the
	 * card does not vanish from under the particles.
	 */
	const dismissWithExit = async (entry: NotificationHistoryEntry, element: HTMLElement | null): Promise<void> => {
		const card = element?.closest<HTMLElement>(".gui-notification-card");
		await disintegrate(card ?? element);
		onDismiss(entry);
	};

	/**
	 * Empty one group from its header, then fold it: the header it was pressed
	 * on is about to unmount with the notes.
	 */
	const clearStack = (ids: readonly number[], key: string): void => {
		const doomed = entries.filter(entry => ids.includes(entry.id));
		if (onClearStack) onClearStack(doomed);
		else for (const entry of doomed) onDismiss(entry);
		collapse(key);
	};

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
						<ul
							ref={node => {
								if (node) listRefs.set(group, node);
								else listRefs.delete(group);
							}}
							data-stack-count={rows.length > 1 ? rows.length : undefined}
							className="gui-notification-group-rows"
							data-folding={closing === group ? "true" : undefined}
						>
							{stackRows(group, rows, expanded, closing).map(row => {
								const { entry, stackKey, stackCount, isChild, stackExpanded, stackIds, stackFolding } = row;
								const unread = !entry.read;
								const active = entry.id === selectedId;
								const collapsedStack = !!stackKey && stackCount > 1 && !stackExpanded;
								return (
									<li
										key={entry.id}
										className="gui-notification-item"
										data-stack={stackKey ? "true" : undefined}
										data-folding={stackFolding ? "true" : undefined}
										data-member={isChild ? "true" : undefined}
									>
										{/* The open group's own header sits ABOVE its newest
										 *  card, the way macOS names the app a stack came from.
										 *  The head card stays the same element underneath, so
										 *  expanding never swaps out the card being read. */}
										{stackExpanded && stackKey && stackIds && (
											<StackHeader
												entry={entry}
												stackKey={stackKey}
												stackIds={stackIds}
												onCollapse={collapse}
												onClear={clearStack}
											/>
										)}
										{/* The card is its own box so the dismiss control and the
										 *  deck edges anchor to the CARD. Anchoring them to the
										 *  item put the dismiss button over an open stack's
										 *  header, because the header is also a child of it. */}
										<div className="gui-notification-card" data-stack={stackKey ? "true" : undefined}>
											<button
												type="button"
												className={`gui-notification-row-open gui-notification-face gui-liquid-glass${unread ? " gui-notification-row-open--unread" : ""}`}
												data-kind={entry.severity}
												data-origin={entry.origin}
												data-active={active ? "true" : undefined}
												data-child={isChild ? "true" : undefined}
												data-folding={stackFolding ? "true" : undefined}
												data-collapsed-stack={collapsedStack ? "true" : undefined}
												aria-current={active ? "true" : undefined}
												aria-expanded={stackCount > 1 ? !!stackKey && stackExpanded : undefined}
												aria-label={
													collapsedStack && stackKey
														? t("shell.notificationExpandStack", {
																count: stackCount,
																group: stackLabelOf(entry),
															})
														: undefined
												}
												onClick={() => {
													// A collapsed stack's head opens the stack; any other
													// row opens the note.
													if (collapsedStack && stackKey) {
														expand(stackKey);
														return;
													}
													onSelect(entry);
												}}
											>
												{/* The glyph carries the note's ORIGIN — what raised it — because
												 *  that is the question a reader has when scanning a list. The
												 *  severity is still visible as the glyph's tint, which is what
												 *  makes a failure stand out without hiding where it came from. */}
												<Icon name={originIcon(entry.origin)} className="gui-notification-kind" />
												<span className="gui-notification-copy">
													<span className="gui-notification-title">
														{entry.title === UNTITLED_NOTE_TITLE
															? t("shell.notificationUntitled")
															: entry.title}
														{entry.replaced && (
															<span className="gui-notification-edited">
																{t("shell.notificationEdited")}
															</span>
														)}
													</span>
													{/* The body is Markdown from whoever raised the note, so the
													 *  preview flattens it: markers in a two-line card read as
													 *  noise, and the detail still shows the original. */}
													<span className="gui-notification-message">
														{notificationPreview(entry.message)}
													</span>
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
											<button
												type="button"
												className="gui-notification-row-dismiss"
												onClick={event => void dismissWithExit(entry, event.currentTarget)}
												aria-label={t("shell.notificationDelete")}
												title={t("shell.notificationDelete")}
											>
												<Icon name="close" className="h-3 w-3" />
											</button>
											{/* A collapsed stack shows the two card edges tucked
											 *  under its head — the same "there is more" cue the
											 *  toast deck uses. They nest, each narrower and lower,
											 *  so the deck reads as depth rather than one stripe. */}
											{collapsedStack && (
												<span className="gui-notification-stack-edges" aria-hidden="true">
													<span />
													<span />
												</span>
											)}
										</div>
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
