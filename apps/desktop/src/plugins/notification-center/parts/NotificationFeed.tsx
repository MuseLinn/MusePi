import { t } from "@musepi/client-core";
import { NotificationFace } from "@musepi/client-core/src/components/NotificationFace";
import { disintegrate, disintegrateNotificationCards } from "@musepi/client-core/src/lib/disintegrate";
import { safeInternalUrl } from "@musepi/client-core/src/lib/notification-format";
import { type NotificationHistoryEntry, UNTITLED_NOTE_TITLE } from "@musepi/client-core/src/lib/notification-history";
import { notificationPreview, notificationRelativeTime } from "@musepi/client-core/src/lib/notification-text";
import { useScrollShadow } from "@musepi/client-core/src/lib/use-scroll-shadow";
import { Icon, type IconName } from "@musepi/client-ui-primitives";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { noteCopy } from "../../../lib/note-copy";
import {
	groupNotificationHistory,
	type NotificationDayGroup,
	notificationDayGroup,
} from "../../../lib/notification-grouping";
import { revealScrollbarOnScroll } from "../../../lib/scroll-reveal";
import { approvalRequestOf, type NotificationApprovalHandler } from "./approval-decision";

/** Collapse phase-1 length: members fold back into the head card over this long, then unmount. */
const FOLD_MS = 220;
/** Initial number of child rows shown when expanding a large stack; the rest load progressively on demand. */
const STACK_INITIAL_VISIBLE = 8;
/** Extra child rows revealed per "Show more" click. */
const STACK_PAGE_STEP = 16;
/** Cap WAAPI-animated members and total stagger so large stacks never pile up at headTop or stall GPU compositing. */
const MAX_ANIMATED_MEMBERS = 6;
const MAX_STAGGER_MS = 84;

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
	/** Remaining hidden member count in an expanded stack, stamped on its last visible child. */
	stackHiddenCount?: number;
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
export function stackLabelOf(entry: NotificationHistoryEntry): string {
	if (entry.meta?.pluginName) return entry.meta.pluginName;
	const source = entry.source ?? "";
	const separator = source.indexOf(":");
	if (separator < 0) return kindLabelOf(entry);
	const head = source.slice(0, separator);
	const tail = source.slice(separator + 1);
	if (
		head === "plugin-error" ||
		head === "plugin-load-error" ||
		head === "slot-load-error" ||
		head === "plugin-failure"
	) {
		return tail.split(":")[0] || kindLabelOf(entry);
	}
	if (head === "session") {
		const feature = tail.split(":").filter(Boolean)[0] ?? "";
		if (feature === "retry") return t("shell.notificationSourceRetry");
		if (feature === "compaction") return t("shell.notificationSourceCompaction");
		return kindLabelOf(entry);
	}
	if (head === "conn") return t("shell.notificationSourceConnection");
	// A scheduled run's source is `cron:<task>:<run>`: the tail is an id, not a
	// name. The sender is the origin itself, which is what the reader calls it.
	if (head === "cron") return t("shell.notificationOriginCron");
	return kindLabelOf(entry);
}

/** Resolve a scannable card/detail title: when the note only carries the generic
 *  placeholder ("通知" / "Notification") but has a named source (retry,
 *  compaction, connection, plugin, scheduled task), promote that source label. */
export function cardTitleOf(entry: NotificationHistoryEntry, rawTitle: string): string {
	const trimmed = rawTitle.trim();
	const genericUntitled = t("shell.notificationUntitled");
	const isGeneric =
		!trimmed ||
		trimmed === UNTITLED_NOTE_TITLE ||
		trimmed === genericUntitled ||
		trimmed === "Notification" ||
		trimmed === "通知";
	if (!isGeneric) return trimmed;
	const sourceLabel = stackLabelOf(entry);
	if (sourceLabel && sourceLabel !== kindLabelOf(entry)) return sourceLabel;
	return genericUntitled;
}

/** Human-readable source label for the detail panel, hiding raw internal keys
 *  such as `conn:high-latency` or `message:...` when a semantic name exists. */
export function sourceDisplayLabelOf(entry: NotificationHistoryEntry): string | null {
	const source = entry.source?.trim();
	if (!source) return null;
	if (source.startsWith("message:")) return null;
	const label = stackLabelOf(entry);
	if (label && label !== kindLabelOf(entry)) return label;
	return source;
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
	stackLimits: Readonly<Record<string, number>>,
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
		const open = expanded.has(key);
		out.push({
			entry: stack[0] as NotificationHistoryEntry,
			stackKey: key,
			stackCount: stack.length,
			isChild: false,
			stackExpanded: open,
			stackIds: stack.map(item => item.id),
		});
		if (open) {
			const children = stack.slice(1);
			const limit = stackLimits[key] ?? STACK_INITIAL_VISIBLE;
			const visibleChildren = children.slice(0, limit);
			const hiddenCount = Math.max(0, children.length - visibleChildren.length);
			visibleChildren.forEach((child, index) => {
				out.push({
					entry: child,
					stackKey: key,
					stackCount: stack.length,
					isChild: true,
					stackExpanded: true,
					stackHiddenCount: index === visibleChildren.length - 1 && hiddenCount > 0 ? hiddenCount : undefined,
				});
			});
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
	stackCount,
	expandedNow,
	onCollapse,
	onClear,
}: {
	entry: NotificationHistoryEntry;
	stackKey: string;
	stackIds: readonly number[];
	stackCount: number;
	expandedNow: boolean;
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
			{/* The header is PERMANENT (both fold states): appearing only on
			 * expand pushed the head card down by its height in the expand
			 * commit — the jump readers saw. Collapsed it carries the count;
			 * expanded it carries the fold/clear controls, at the same height. */}
			{expandedNow ? (
				<>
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
				</>
			) : (
				<span className="gui-notification-stack-count" aria-hidden="true">
					{stackCount}
				</span>
			)}
		</div>
	);
}

/**
 * A day group's own clear, on its header — the day's notes are one destructive
 * act right under the label that names them. Two presses like the stack
 * clear: the first arms the capsule, the second empties the day.
 */
function DayClearButton({ group, onClearDay }: { group: NotificationDayGroup; onClearDay(): void }): ReactNode {
	const [armed, setArmed] = useState(false);
	const label = GROUP_LABEL[group]();
	return (
		<button
			type="button"
			className="gui-notification-stack-action gui-notification-day-clear"
			data-armed={armed ? "true" : undefined}
			aria-label={
				armed ? t("shell.notificationClearStackConfirm") : t("shell.notificationClearDayAria", { group: label })
			}
			onClick={() => {
				if (!armed) {
					setArmed(true);
					return;
				}
				setArmed(false);
				onClearDay();
			}}
			onBlur={() => setArmed(false)}
			onPointerLeave={() => setArmed(false)}
			onKeyDown={event => {
				if (event.key === "Escape" && armed) {
					event.stopPropagation();
					setArmed(false);
				}
			}}
		>
			{armed ? t("shell.notificationClearStackConfirm") : t("shell.notificationClearDay")}
		</button>
	);
}

export interface NotificationFeedProps {
	entries: readonly NotificationHistoryEntry[];
	selectedId: number | null;
	/** A note to bring into view (host-driven: a live card opened the bell on
	 *  it): expands its collapsed stack and scrolls its row into place. */
	revealId?: number | null;
	onSelect(entry: NotificationHistoryEntry): void;
	onDismiss(entry: NotificationHistoryEntry): void;
	/** Empties a whole group in one action, from the open stack's header. Falls
	 *  back to dismissing each note in turn when a host does not own bulk
	 *  deletion — the bell and the inbox do, so the header always works. */
	onClearStack?(entries: readonly NotificationHistoryEntry[]): void;
	/** Jump to the conversation a note came from (row action). Absent → no jump button. */
	onOpenSession?(sessionId: string): void;
	/** Decide a live approval stamped on a note (row action). Absent → an
	 *  approval row offers no decision controls: a button that cannot send is
	 *  worse than none, so the host only wires this when it holds the RPC. */
	onDecideApproval?: NotificationApprovalHandler;
	/** The sender's face for a note that names one (a bot's avatar). Absent or
	 *  unresolved → the origin glyph, as before. */
	memberAvatar?(entry: NotificationHistoryEntry): ReactNode;
	/** The sender's own colour (a bot's tint): the sender eyebrow wears it so
	 *  the name matches the avatar. Absent → the muted sender label. */
	memberColor?(entry: NotificationHistoryEntry): string | undefined;
	/** The sender's current display name, resolved from the live roster, so a
	 *  note stamped before a bot was renamed shows the bot's latest name.
	 *  Absent or unresolved → the note's stamped `meta.memberLabel`. */
	memberLabel?(entry: NotificationHistoryEntry): string | undefined;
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
	revealId,
	onSelect,
	onDismiss,
	onClearStack,
	onOpenSession,
	onDecideApproval,
	memberAvatar,
	memberColor,
	memberLabel,
	locale,
	now,
	variant = "popover",
	emptyMessage,
	emptyHint,
}: NotificationFeedProps): ReactNode {
	// Silenced (muted-channel) notes are readable on demand, not part of the
	// default list — and never badged (the store's unread count excludes them).
	const [showSilenced, setShowSilenced] = useState(false);
	/** Approval decisions in flight / failed, keyed by entry id. A failure
	 *  keeps its row and shows its reason there, so the press can be retried
	 *  or taken to the chat instead of vanishing into a toast elsewhere. */
	const [approvalBusy, setApprovalBusy] = useState<ReadonlySet<number>>(() => new Set());
	const [approvalErrors, setApprovalErrors] = useState<Readonly<Record<number, string>>>({});

	const decideApproval = (entry: NotificationHistoryEntry, approved: boolean): void => {
		if (!onDecideApproval || approvalBusy.has(entry.id)) return;
		setApprovalBusy(previous => new Set(previous).add(entry.id));
		setApprovalErrors(previous => {
			const next = { ...previous };
			delete next[entry.id];
			return next;
		});
		void onDecideApproval(entry, approved)
			.then(result => {
				if (!result.ok) {
					setApprovalErrors(previous => ({ ...previous, [entry.id]: result.reason }));
				}
				// Landed: the host removed the entry; the removal FLIP carries
				// the survivors. Nothing else to settle here.
			})
			.catch(() => {
				// The handler contract resolves its failures; a throw is the
				// same retryable failure, shown the same way.
				setApprovalErrors(previous => ({
					...previous,
					[entry.id]: t("shell.notificationApprovalFailed"),
				}));
			})
			.finally(() => {
				setApprovalBusy(previous => {
					const next = new Set(previous);
					next.delete(entry.id);
					return next;
				});
			});
	};
	const silencedCount = useMemo(() => entries.filter(entry => entry.silenced).length, [entries]);
	const visibleEntries = useMemo(
		() => (showSilenced ? entries : entries.filter(entry => !entry.silenced)),
		[entries, showSilenced],
	);
	const groups = useMemo(() => groupNotificationHistory(visibleEntries, now), [visibleEntries, now]);
	// Stacks are per day, keyed by the note's source. A collapsed stack shows
	// its newest note plus a count; opening it lists the rest under it.
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
	/** Per-stack visible member cap when expanded, so a 90-item retry stack
	 *  mounts a small first page instead of choking layout and GPU layers. */
	const [stackLimits, setStackLimits] = useState<Readonly<Record<string, number>>>({});
	const groupedRows = useMemo(
		() =>
			groups.map(({ group, entries: rows }) => ({
				group,
				rows: stackRows(group, rows, expanded, stackLimits),
			})),
		[groups, expanded, stackLimits],
	);
	/** The stack currently folding back into its head (phase 1 of a collapse):
	 *  its members stay mounted while they travel, then unmount on landing. */
	const [foldingKey, setFoldingKey] = useState<string | null>(null);
	const listRef = useRef<HTMLUListElement | null>(null);
	const feedRef = useRef<HTMLDivElement | null>(null);
	// Scroll-edge feather (the shared gui-fade-scroll mask): the list fades at
	// whichever edge content hides beyond, exactly like settings/transcript.
	useScrollShadow(feedRef);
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
	/** The height animation running on a list, keyed by day group. */
	const running = useRef(new Map<string, Animation>()).current;
	/**
	 * A fold decided in an event handler but not yet animated: where every row
	 * and the list stood BEFORE the state change moves them. Consumed by the
	 * layout effect below, which measures the list's new natural height after
	 * the commit and animates from the captured one — both heights are real
	 * measurements of this list, never a prediction from a sibling row's shape
	 * (the month a stack sits in a day with unrelated notes, that prediction
	 * targeted the day's total height and the fold overshot, then snapped).
	 */
	interface PendingFold {
		day: string;
		/** `flip`: one commit — measure the natural height after it and animate
		 *  (expand, or an immediate collapse). `fold`: collapse phase 1 — the
		 *  members are still mounted and travel into the head while the height
		 *  closes to the pre-measured `to`; unmount follows on landing. */
		mode: "flip" | "fold";
		stackKey: string;
		from: number;
		to?: number;
		before: Map<string, DOMRect>;
		/** The head card's top at capture: where members start from / return to. */
		headTop: number;
	}
	const pendingFold = useRef<PendingFold | null>(null);
	/** Day whose fold just landed: its pinned transforms release in the same
	 *  commit that unmounts the members, so nothing jumps. */
	const finalizingDay = useRef<string | null>(null);
	const foldTimer = useRef<number | null>(null);

	const motionStill = (): boolean =>
		window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true ||
		document.documentElement.classList.contains("gui-motion-off");

	const clearFoldTimer = (): void => {
		if (foldTimer.current !== null) {
			window.clearTimeout(foldTimer.current);
			foldTimer.current = null;
		}
	};

	/** A stack key is `<day>:<source>`; the list that holds it is keyed by the
	 *  day alone. Every lookup addresses the LIST, so it goes through this. */
	const groupOf = (stackKey: string): string => stackKey.split(":", 1)[0] ?? stackKey;

	/**
	 * Record where the rows are NOW, before a state change moves them.
	 *
	 * A fold's members mount in the same commit, so by the time an effect runs the
	 * rows have already been laid out at their final offsets. The capture has to
	 * happen at the moment the reader decides, on the frame they are still
	 * looking at — which is the same reason the reference measures its vector
	 * before a card leaves rather than after. EVERY row carries a flip key —
	 * a plain note below a folding group moves just as far as a member does.
	 */
	const captureFold = (stackKey: string): PendingFold | null => {
		const day = groupOf(stackKey);
		const list = listRefs.get(day);
		if (!list) return null;
		const before = new Map<string, DOMRect>();
		for (const row of list.querySelectorAll<HTMLElement>("[data-flip-key]")) {
			const key = row.dataset.flipKey;
			if (key) before.set(key, row.getBoundingClientRect());
		}
		const head = list.querySelector<HTMLElement>(`[data-stack-key="${CSS.escape(stackKey)}"]`);
		// Members travel from the CARD's top, not the item's: the permanent
		// stack header stands above the card in both fold states.
		const headCard = head?.querySelector<HTMLElement>(".gui-notification-card");
		return {
			day,
			mode: "flip",
			stackKey,
			from: list.getBoundingClientRect().height,
			before,
			headTop: headCard?.getBoundingClientRect().top ?? head?.getBoundingClientRect().top ?? 0,
		};
	};

	/**
	 * The list's height with this stack folded, measured on the live DOM by
	 * hiding the members and the stack header for one synchronous read. No
	 * prediction from row shapes: whatever the rows actually cost is what the
	 * height animation spends. Everything is restored before paint.
	 */
	const measureCollapsed = (list: HTMLElement, stackKey: string): number => {
		// Only the members hide: the stack header is permanent now (it stands
		// in both fold states), so the collapsed height includes it.
		const stackRows = list.querySelectorAll<HTMLElement>(`[data-stack-key="${CSS.escape(stackKey)}"]`);
		const hidden: Array<[HTMLElement, string]> = [];
		stackRows.forEach((row, index) => {
			if (index === 0) return;
			hidden.push([row, row.style.display]);
			row.style.display = "none";
		});
		const height = list.getBoundingClientRect().height;
		for (const [element, display] of hidden) element.style.display = display;
		return height;
	};

	/**
	 * Removal displacement, normalized with the deck's FLIP: capture every
	 * row's box after every commit (skipping rows mid-animation, whose rects
	 * are animated positions), and whenever the visible entry set changes —
	 * a row dismissed, deleted from the detail, a day cleared, a filter
	 * applied — animate each survivor FROM where it was. One path for every
	 * deletion route; the fold machinery handles stacks' own travel.
	 */
	const flipRects = useRef(new Map<string, DOMRect>());
	const prevVisibleIds = useRef(visibleEntries.map(entry => entry.id).join(","));
	useLayoutEffect(() => {
		const ids = visibleEntries.map(entry => entry.id).join(",");
		const previous = prevVisibleIds.current;
		prevVisibleIds.current = ids;
		if (ids === previous || motionStill()) return;
		const root = feedRef.current;
		if (!root) return;
		for (const [key, before] of flipRects.current) {
			const element = root.querySelector<HTMLElement>(`[data-flip-key="${CSS.escape(key)}"]`);
			if (!element) continue;
			const dy = before.top - element.getBoundingClientRect().top;
			if (Math.abs(dy) < 0.5) continue;
			element.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], {
				duration: 200,
				easing: "cubic-bezier(0.32, 0.72, 0, 1)",
			});
		}
	}, [visibleEntries]);
	useLayoutEffect(() => {
		const root = feedRef.current;
		if (!root) return;
		const next = new Map<string, DOMRect>();
		for (const element of root.querySelectorAll<HTMLElement>("[data-flip-key]")) {
			const key = element.dataset.flipKey;
			if (!key) continue;
			const running =
				typeof element.getAnimations === "function" &&
				element.getAnimations().some(animation => animation.playState === "running");
			if (running) {
				const prev = flipRects.current.get(key);
				if (prev) next.set(key, prev);
				continue;
			}
			next.set(key, element.getBoundingClientRect());
		}
		flipRects.current = next;
	}, [visibleEntries, expanded, foldingKey, stackLimits]);

	/** Cancel WAAPI transforms a previous fold left on this list's rows, so a
	 *  filled-forwards fold-in cannot outlive the fold that replaces it. */
	const cancelRowAnimations = (list: HTMLElement): void => {
		for (const row of list.querySelectorAll<HTMLElement>("[data-flip-key]")) {
			if (typeof row.getAnimations === "function") {
				for (const animation of row.getAnimations()) animation.cancel();
			}
		}
	};

	/**
	 * Animate a fold's height, and carry everything BELOW it along.
	 *
	 * Two CSS routes were measured and neither held here: a
	 * `grid-template-rows: 0fr → 1fr` transition did not interpolate against the
	 * implicit track (the list snapped 75px → 106px in one frame), and a per-row
	 * `max-height` completed in a single frame because the content clamps it.
	 * Driving the height explicitly with the Web Animations API avoids both:
	 * the from/to values are numbers measured off this list (before the commit
	 * and after it), and the animation owns the property for its lifetime
	 * instead of racing a transition against React's commit.
	 *
	 * The height animation alone does not carry the rows below a folding group:
	 * the members mount in the same commit, so those rows are already laid out
	 * at their final offsets before the animation starts — measured, the card
	 * under the group was at its end position 90ms in, which is the snap a
	 * reader sees. So this is a FLIP over the list: every surviving row is
	 * animated FROM where it was, on the same clock as the height. Rows in
	 * LATER day groups need no FLIP — they ride the animated list height as
	 * ordinary layout, which is exactly the motion the height gives them.
	 *
	 * Runs in a layout effect, so the animations start before the first paint
	 * of the new layout: there is no frame where the members sit at full
	 * height unsqueezed. A running fold on the same list is cancelled FIRST —
	 * until it is, the list's box still reports the animated height, and the
	 * "new" height measured here would be the old animation's, not nature's.
	 */
	useLayoutEffect(() => {
		// A fold just landed: release the pinned height and the rows' fold-in
		// transforms in the same commit that unmounted the members, so the
		// list's natural collapsed height takes over with no intervening frame.
		if (finalizingDay.current) {
			const day = finalizingDay.current;
			finalizingDay.current = null;
			const list = listRefs.get(day);
			if (list) {
				running.get(day)?.cancel();
				running.delete(day);
				delete list.dataset.animating;
				cancelRowAnimations(list);
			}
			return;
		}
		const pending = pendingFold.current;
		if (!pending) return;
		pendingFold.current = null;
		const list = listRefs.get(pending.day);
		if (!list) return;
		running.get(pending.day)?.cancel();
		running.delete(pending.day);
		cancelRowAnimations(list);
		if (motionStill()) return;
		const easing = "cubic-bezier(0.32, 0.72, 0, 1)";
		const stackRows = list.querySelectorAll<HTMLElement>(`[data-stack-key="${CSS.escape(pending.stackKey)}"]`);
		const members = [...stackRows].slice(1);

		if (pending.mode === "fold") {
			// Collapse phase 1: members still mounted. They travel back into
			// the head card (staggered from the bottom up) while the list
			// height closes to the measured collapsed height and the rows
			// below ride the removed height up. The height pin fills forwards
			// until the unmount commit releases it (finalize branch above).
			const from = pending.from;
			const to = pending.to ?? from;
			if (Math.abs(to - from) < 1) {
				finalizingDay.current = pending.day;
				setExpanded(previous => {
					const next = new Set(previous);
					next.delete(pending.stackKey);
					return next;
				});
				setFoldingKey(previous => (previous === pending.stackKey ? null : previous));
				return;
			}
			const stackIds = new Set([...stackRows].map(row => row.dataset.flipKey ?? ""));
			for (const [rowKey, rect] of pending.before) {
				if (stackIds.has(rowKey) || rect.top <= pending.headTop) continue;
				const element = list.querySelector<HTMLElement>(`[data-flip-key="${CSS.escape(rowKey)}"]`);
				if (!element) continue;
				element.animate([{ transform: "none" }, { transform: `translateY(${-(from - to)}px)` }], {
					duration: FOLD_MS,
					easing,
					fill: "forwards",
				});
			}
			const animatedMembers = members.slice(0, MAX_ANIMATED_MEMBERS);
			const collapseStep = Math.min(18, Math.floor(60 / Math.max(1, animatedMembers.length)));
			animatedMembers.forEach((member, index) => {
				const dy = pending.headTop - member.getBoundingClientRect().top;
				const delay = (animatedMembers.length - 1 - index) * collapseStep;
				// Transform only: an opacity keyframe on the row makes its glass
				// card a backdrop root for the whole fold (nothing to sample),
				// so the members — and anything watching them — lost their
				// frost mid-travel. The slide into the head slot carries it.
				member.animate([{ transform: "none" }, { transform: `translateY(${dy}px) scale(0.99)` }], {
					duration: Math.max(120, FOLD_MS - delay),
					delay,
					easing,
					fill: "forwards",
				});
			});
			list.dataset.animating = "true";
			const animation = list.animate([{ height: `${from}px` }, { height: `${to}px` }], {
				duration: FOLD_MS,
				easing,
				fill: "forwards",
			});
			running.set(pending.day, animation);
			clearFoldTimer();
			foldTimer.current = window.setTimeout(() => {
				foldTimer.current = null;
				finalizingDay.current = pending.day;
				setExpanded(previous => {
					const next = new Set(previous);
					next.delete(pending.stackKey);
					return next;
				});
				setFoldingKey(previous => (previous === pending.stackKey ? null : previous));
			}, FOLD_MS);
			return;
		}

		// `flip` mode: one commit. The new natural height is measured now that
		// the members (or their absence) are laid out.
		const to = list.getBoundingClientRect().height;
		const { from, before } = pending;
		if (Math.abs(to - from) < 1) return;
		const duration = 200;
		for (const [rowKey, rect] of before) {
			const element = list.querySelector<HTMLElement>(`[data-flip-key="${CSS.escape(rowKey)}"]`);
			if (!element) continue;
			const dy = rect.top - element.getBoundingClientRect().top;
			if (Math.abs(dy) < 0.5) continue;
			element.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration, easing });
		}
		// The members themselves unfold from the head card's slot: cap both
		// count and stagger so large stacks never pin dozens of cards on top
		// of headTop (which compounds backdrop-filter saturation and stalls
		// compositing).
		if (expanded.has(pending.stackKey)) {
			const animatedMembers = members.slice(0, MAX_ANIMATED_MEMBERS);
			const expandStep = Math.min(18, Math.floor(MAX_STAGGER_MS / Math.max(1, animatedMembers.length)));
			animatedMembers.forEach((member, index) => {
				const dy = pending.headTop - member.getBoundingClientRect().top;
				if (Math.abs(dy) < 0.5) return;
				// Transform only (see the fold-out twin above): the member
				// starts tucked at the head slot and slides home.
				member.animate(
					[
						{ transform: `translateY(${dy}px) scale(0.99)`, transformOrigin: "50% 0" },
						{ transform: "none", transformOrigin: "50% 0" },
					],
					{ duration: 220, delay: index * expandStep, easing, fill: "backwards" },
				);
			});
		}
		list.dataset.animating = "true";
		const animation = list.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration, easing });
		running.set(pending.day, animation);
		animation.onfinish = () => {
			// Release the property so the list can size itself afterwards.
			animation.cancel();
			if (running.get(pending.day) === animation) running.delete(pending.day);
			delete list.dataset.animating;
		};
	}, [expanded, foldingKey]);

	// A fold in flight when the feed unmounts must not outlive it.
	useEffect(
		() => () => {
			for (const animation of running.values()) animation.cancel();
			running.clear();
			clearFoldTimer();
		},
		[running],
	);

	/** Open one group, keeping every other group's state. The fold is captured
	 *  now, while the reader is still looking at the collapsed list; the layout
	 *  effect above animates it once the members have committed — height, rows
	 *  below, and the members sliding out of the head card (the deck shells
	 *  unmount with the collapsed state, masked by the members' travel). */
	const expand = (key: string): void => {
		clearFoldTimer();
		setFoldingKey(previous => (previous === key ? null : previous));
		pendingFold.current = captureFold(key);
		setExpanded(previous => new Set(previous).add(key));
	};

	/** Fold one group back to its head. Two phases in the animated path: the
	 *  members fold back INTO the head card while the list height closes to the
	 *  measured collapsed height, then unmount on landing. `immediate` (a clear
	 *  whose notes are already gone) skips the travel — there is nothing left
	 *  to fold, and the FLIP carries the rows in one commit. */
	const collapse = (key: string, immediate = false): void => {
		clearFoldTimer();
		const pending = captureFold(key);
		const foldNow = (): void => {
			setExpanded(previous => {
				const next = new Set(previous);
				next.delete(key);
				return next;
			});
			setStackLimits(previous => {
				if (!(key in previous)) return previous;
				const next = { ...previous };
				delete next[key];
				return next;
			});
			setFoldingKey(previous => (previous === key ? null : previous));
		};
		if (!pending || immediate || motionStill()) {
			pendingFold.current = pending;
			foldNow();
			return;
		}
		const list = listRefs.get(pending.day);
		if (!list) {
			foldNow();
			return;
		}
		pending.mode = "fold";
		pending.to = measureCollapsed(list, key);
		pendingFold.current = pending;
		setFoldingKey(key);
	};

	/**
	 * Remove one note, letting its card turn to dust first.
	 *
	 * The element is passed in because only the DOM knows which box is leaving: a
	 * stacked row's card and a plain row's card are the same node shape, while
	 * the header above it is not. The state mutation waits for the exit, so the
	 * card does not vanish from under the particles.
	 */
	const dismissWithExit = async (
		entry: NotificationHistoryEntry,
		element: HTMLElement | null,
		groupIds?: readonly number[],
	): Promise<void> => {
		const card = element?.closest<HTMLElement>(".gui-notification-card");
		await disintegrate(card ?? element);
		if (groupIds) {
			// A collapsed stack's × clears the GROUP: the head represents every
			// member, so deleting only it would strand the rest of the deck
			// invisibly (the reader threw away what they could see).
			const doomed = entries.filter(item => groupIds.includes(item.id));
			if (onClearStack) onClearStack(doomed);
			else for (const item of doomed) onDismiss(item);
			return;
		}
		onDismiss(entry);
	};

	/**
	 * Empty one group from its header, then fold it: the header it was pressed
	 * on is about to unmount with the notes.
	 */
	/** Empty one day group: its visible cards dust away, then every note that
	 *  day (silenced included) leaves through the host's dismiss. */
	const clearDay = (group: NotificationDayGroup): void => {
		const dayEntries = entries.filter(entry => notificationDayGroup(entry.createdAt, now) === group);
		void (async () => {
			await disintegrateNotificationCards(dayEntries.map(entry => entry.id));
			for (const entry of dayEntries) onDismiss(entry);
		})();
	};

	const clearStack = (ids: readonly number[], key: string): void => {
		void (async () => {
			// The group's cards dust away first — the same exit a single row's
			// dismiss plays — then the notes go and the head folds in the
			// one-commit FLIP path (nothing left to travel back).
			await disintegrateNotificationCards(ids);
			const doomed = entries.filter(entry => ids.includes(entry.id));
			if (onClearStack) onClearStack(doomed);
			else for (const entry of doomed) onDismiss(entry);
			collapse(key, true);
		})();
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

	// Reveal (host-driven: a live card opened the bell on this note): expand
	// its collapsed stack, then bring its row into view. Once per target —
	// a later entry-list change must not yank the scroll back.
	const revealedId = useRef<number | null>(null);
	useEffect(() => {
		if (revealId == null || revealedId.current === revealId) return;
		const entry = entries.find(item => item.id === revealId);
		if (!entry) return;
		revealedId.current = revealId;
		const day = notificationDayGroup(entry.createdAt, now);
		const key = stackKeyOf(day, entry);
		if (key) {
			const stackItems = entries.filter(
				item => notificationDayGroup(item.createdAt, now) === day && stackKeyOf(day, item) === key,
			);
			if (stackItems.length > 1) {
				setExpanded(previous => (previous.has(key) ? previous : new Set(previous).add(key)));
				const memberIndex = stackItems.findIndex(item => item.id === revealId);
				if (memberIndex > STACK_INITIAL_VISIBLE) {
					setStackLimits(previous => ({
						...previous,
						[key]: Math.max(previous[key] ?? STACK_INITIAL_VISIBLE, memberIndex),
					}));
				}
			}
		}
		if (entry.silenced) setShowSilenced(true);
		const frame = requestAnimationFrame(() =>
			requestAnimationFrame(() => {
				feedRef.current
					?.querySelector<HTMLElement>(`[data-flip-key="${CSS.escape(String(revealId))}"]`)
					?.scrollIntoView({ block: "nearest" });
			}),
		);
		return () => cancelAnimationFrame(frame);
	}, [entries, now, revealId]);

	// Up/Down on a row's open control presses the neighbouring row (a collapsed
	// stack is one stop, and pressing it expands rather than opens its head —
	// exactly what a click there does), then moves focus to it.
	const onFeedKeyDown = (event: ReactKeyboardEvent): void => {
		if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
		if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		const open =
			event.target instanceof HTMLElement
				? event.target.closest<HTMLButtonElement>(".gui-notification-row-open")
				: null;
		if (!open || event.target !== open) return;
		const rowsEls = [...(feedRef.current?.querySelectorAll<HTMLButtonElement>(".gui-notification-row-open") ?? [])];
		const next = rowsEls[rowsEls.indexOf(open) + (event.key === "ArrowDown" ? 1 : -1)];
		if (!next) return;
		event.preventDefault();
		next.click();
		next.focus();
	};

	const silencedDisclosure = silencedCount > 0 && (
		<button
			type="button"
			className="gui-notification-stack-action gui-notification-silenced-toggle"
			aria-expanded={showSilenced}
			onClick={() => setShowSilenced(previous => !previous)}
		>
			{showSilenced
				? t("shell.notificationHideMuted", { count: silencedCount })
				: t("shell.notificationShowMuted", { count: silencedCount })}
		</button>
	);

	if (visibleEntries.length === 0) {
		return (
			<div className="gui-notification-feed gui-notification-feed--empty" data-variant={variant}>
				<div className="gui-notification-empty">
					{silencedDisclosure}
					<Icon name="notification-3" className="gui-notification-empty-icon" />
					<div className="gui-notification-empty-title">{emptyMessage ?? t("shell.noNotifications")}</div>
					{emptyHint && <div className="gui-notification-empty-hint">{emptyHint}</div>}
				</div>
			</div>
		);
	}

	return (
		// The shell hosts top/bottom progressive-blur fade bands outside the scroller
		// so cards dissolve smoothly into the header and footer without clipping.
		<div className="gui-notification-feed-shell" data-variant={variant}>
			<div
				className="gui-notification-feed gui-fade-scroll"
				data-variant={variant}
				data-top-scroll="false"
				data-bottom-scroll="false"
				onKeyDown={onFeedKeyDown}
				ref={node => {
					feedRef.current = node;
					// Returning the reveal helper's teardown keeps its scroll
					// listener scoped to this mount (React 19 ref cleanup).
					return revealScrollbarOnScroll(node);
				}}
			>
				{silencedDisclosure}
				<ul ref={listRef} className="gui-notification-groups">
					{groupedRows.map(({ group, rows }) => (
						<li key={group} className="gui-notification-group">
							<div className="gui-notification-group-head">
								<div className="gui-notification-group-label">{GROUP_LABEL[group]()}</div>
								<DayClearButton group={group} onClearDay={() => clearDay(group)} />
							</div>
							<ul
								ref={node => {
									if (node) listRefs.set(group, node);
									else listRefs.delete(group);
								}}
								className="gui-notification-group-rows"
							>
								{rows.map(row => {
									const { entry, stackKey, stackCount, isChild, stackExpanded, stackIds, stackHiddenCount } =
										row;
									const unread = !entry.read;
									const active = entry.id === selectedId;
									const copy = noteCopy(entry);
									const collapsedStack = !!stackKey && stackCount > 1 && !stackExpanded;
									// Inline actions the producer attached (in-app routes
									// only, validated at render) plus the conversation jump.
									const urlActions = (entry.actions ?? []).flatMap(action => {
										const safeUrl = action.url ? safeInternalUrl(action.url) : null;
										return safeUrl ? [{ ...action, safeUrl }] : [];
									});
									const approval = onDecideApproval ? approvalRequestOf(entry) : null;
									const hasRowActions =
										!!approval || urlActions.length > 0 || (!!entry.sessionId && !!onOpenSession);
									return (
										<li
											key={entry.id}
											// Every row is a FLIP subject, stack member or not: a
											// plain note below a folding group travels just as far
											// as a member does, and without a key it teleported.
											data-flip-key={entry.id}
											data-stack-key={stackKey ?? undefined}
											data-folding={foldingKey !== null && foldingKey === stackKey ? "true" : undefined}
											className="gui-notification-item"
											data-stack={collapsedStack ? "true" : undefined}
											data-member={isChild ? "true" : undefined}
										>
											{/* The open group's own header sits ABOVE its newest
											 *  card, the way macOS names the app a stack came from.
											 *  The head card stays the same element underneath, so
											 *  expanding never swaps out the card being read. */}
											{stackKey && stackCount > 1 && stackIds && (
												<StackHeader
													entry={entry}
													stackKey={stackKey}
													stackIds={stackIds}
													stackCount={stackCount}
													expandedNow={stackExpanded}
													onCollapse={collapse}
													onClear={clearStack}
												/>
											)}
											{/* The card is its own box so the dismiss control and the
											 *  deck edges anchor to the CARD. Anchoring them to the
											 *  item put the dismiss button over an open stack's
											 *  header, because the header is also a child of it. */}
											<div
												className="gui-notification-card"
												data-stack={collapsedStack ? "true" : undefined}
											>
												{/* The collapsed deck's shells: two blank glass cards
												 *  scaled behind the head — the SAME geometry as the
												 *  live deck under the bell (6/12px peeks, .97/.94),
												 *  so a note folds the same way live and in history.
												 *  They are the card's own shells pinned to its box,
												 *  never stripes below it. */}
												{collapsedStack && (
													<>
														<span
															className="gui-notification-stack-shell gui-liquid-glass"
															data-depth="1"
															aria-hidden="true"
														/>
														<span
															className="gui-notification-stack-shell gui-liquid-glass"
															data-depth="2"
															aria-hidden="true"
														/>
													</>
												)}
												<button
													type="button"
													className={`gui-notification-row-open gui-notification-face gui-liquid-glass${unread ? " gui-notification-row-open--unread" : ""}`}
													data-kind={entry.severity}
													data-origin={entry.origin}
													data-active={active ? "true" : undefined}
													data-child={isChild ? "true" : undefined}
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
													{/* The shared face — the same component a live card under
													 *  the bell renders. `unread`/`count` move here so the two
													 *  surfaces cannot disagree about what a note looks like. */}
													<NotificationFace
														origin={entry.origin}
														kind={entry.severity}
														// The copy in the reader's language when the producer sent an
														// id this build knows; promote a semantic title over generic "通知".
														title={cardTitleOf(entry, copy.title)}
														message={notificationPreview(copy.message)}
														time={notificationRelativeTime(entry.createdAt, now, locale)}
														unread={unread}
														trailing={
															entry.replaced ? (
																<span className="gui-notification-edited">
																	{t("shell.notificationEdited")}
																</span>
															) : undefined
														}
														senderLabel={memberLabel?.(entry) ?? entry.meta?.memberLabel}
														senderColor={memberColor?.(entry)}
														avatar={memberAvatar?.(entry)}
													/>
												</button>
												<button
													type="button"
													className="gui-notification-row-dismiss"
													onClick={event =>
														void dismissWithExit(
															entry,
															event.currentTarget,
															collapsedStack && stackIds ? stackIds : undefined,
														)
													}
													aria-label={
														collapsedStack && stackIds
															? t("shell.notificationDeleteStack")
															: t("shell.notificationDelete")
													}
													title={
														collapsedStack && stackIds
															? t("shell.notificationDeleteStack")
															: t("shell.notificationDelete")
													}
												>
													<Icon name="close" className="h-3 w-3" />
												</button>
											</div>
											{hasRowActions && (
												<div className="gui-notification-row-actions">
													{approval && (
														<>
															<button
																type="button"
																className="gui-notification-stack-action gui-notification-row-action gui-notification-approval-btn"
																disabled={approvalBusy.has(entry.id)}
																onClick={() => decideApproval(entry, true)}
															>
																{t("shell.approveTool")}
															</button>
															<button
																type="button"
																className="gui-notification-stack-action gui-notification-row-action gui-notification-approval-btn gui-notification-approval-deny"
																disabled={approvalBusy.has(entry.id)}
																onClick={() => decideApproval(entry, false)}
															>
																{t("shell.denyTool")}
															</button>
														</>
													)}
													{entry.sessionId && onOpenSession && (
														<button
															type="button"
															className="gui-notification-stack-action gui-notification-row-action"
															onClick={() => onOpenSession(entry.sessionId!)}
														>
															<Icon name="chat-3" className="h-3 w-3" />
															{t("shell.notificationGoToChat")}
														</button>
													)}
													{urlActions.map(action => (
														<a
															key={action.id}
															className="gui-notification-stack-action gui-notification-row-action"
															href={action.safeUrl}
														>
															{action.label}
														</a>
													))}
													{approvalErrors[entry.id] && (
														<span className="gui-notification-approval-error" role="alert">
															{approvalErrors[entry.id]}
														</span>
													)}
												</div>
											)}
											{stackKey && stackHiddenCount && stackHiddenCount > 0 && (
												<button
													type="button"
													className="gui-notification-stack-more"
													onClick={() =>
														setStackLimits(previous => ({
															...previous,
															[stackKey]:
																(previous[stackKey] ?? STACK_INITIAL_VISIBLE) + STACK_PAGE_STEP,
														}))
													}
												>
													{t("shell.notificationShowMoreStack", { count: stackHiddenCount })}
												</button>
											)}
										</li>
									);
								})}
							</ul>
						</li>
					))}
				</ul>
			</div>
			<div className="gui-notification-feed-fade gui-notification-feed-fade--top" aria-hidden="true">
				<div className="gui-notification-feed-fade-layer" />
			</div>
			<div className="gui-notification-feed-fade gui-notification-feed-fade--bottom" aria-hidden="true">
				<div className="gui-notification-feed-fade-layer" />
			</div>
		</div>
	);
}
