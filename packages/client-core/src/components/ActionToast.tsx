import { t, useLocale } from "@musepi/client-core";
import { NotificationFace } from "@musepi/client-core/src/components/NotificationFace";
import {
	type ActionToast,
	dismissActionToast,
	getToasts,
	pauseActionToast,
	resumeActionToast,
	setActionToastTtl,
	subscribeActionToasts,
	ttlFor,
} from "@musepi/client-core/src/lib/action-toast";
import { disintegrate } from "@musepi/client-core/src/lib/disintegrate";
import { originFromKey, removeNotificationHistoryEntry } from "@musepi/client-core/src/lib/notification-history";
import { openNotificationNote, subscribeNotificationSheetState } from "@musepi/client-core/src/lib/notification-nav";
import { notificationRelativeTime } from "@musepi/client-core/src/lib/notification-text";
import { useDeckFlip } from "@musepi/client-core/src/lib/use-deck-flip";
import { useToastCountdown } from "@musepi/client-core/src/lib/use-toast-countdown";
import type { CSSProperties, ReactNode } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

/** The headline a toast wears when its producer supplied none: the kind, spelled
 *  once here so a message-only toast still reads as a two-line card. */
function kindHeadline(kind: ActionToast["kind"]): string {
	switch (kind) {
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

/** Matches the exit keyframe; the row stays mounted for this long. */
/** The exit keyframe's duration, matched to `gui-action-toast-out`. */
const EXIT_MS = 240;

/** How a live card's bot sender is presented: display name, the bot's own
 *  tint, and its avatar node. Resolved by the host from the bot roster —
 *  `NotificationFace` takes a ReactNode so the toast deck stays free of
 *  RPC/roster reads. */
export interface ActionToastBotSender {
	label?: string;
	color?: string;
	avatar?: ReactNode;
}
/**
 * How long the deck stays unfolded after the pointer leaves. The FLIP moves
 * cards under a stationary pointer, so an instant fold on mouseleave sends
 * the card under the cursor sliding back out, re-enters hover, folds again —
 * the flicker readers saw on every card below the head. The timers resume
 * the instant the pointer leaves (hover intent only delays the FOLD), and
 * re-entry within the window cancels the fold outright.
 */
const HOVER_LEAVE_MS = 300;

/**
 * One live card: the same note face the sheet's rows wear — kind glyph,
 * headline over body, time and unread mark down the trailing edge — inside one
 * liquid-glass pane.
 *
 * The face is shared with the history row on purpose. These used to be two
 * look-alikes: the stack carried a bare `message` and a `×` with a countdown
 * ring, while every note in the bell had a headline and a body. A note that is
 * live and the same note an hour later are one thing, so they render as one;
 * what differs is only what the host adds (this card's actions and its
 * countdown ring, the row's selection and dismiss affordance).
 */
function ActionToastItem({
	toast,
	closing,
	paused,
	stackIndex,
	deckCount,
	exitVector,
	cardRef,
	onDismiss,
	onClose,
	onExpandDeck,
	locale,
	sender,
}: {
	toast: ActionToast;
	closing: boolean;
	paused: boolean;
	/** Distance from the deck's head; older rows collapse to a glass edge. */
	stackIndex: number;
	/** Active cards in the collapsed deck (0 when expanded or single). */
	deckCount: number;
	/** Where this card travels as it leaves: the bell, in viewport pixels. */
	exitVector?: { dx: number; dy: number };
	/** Register the card's box so the deck can FLIP it across a layout change. */
	cardRef?(element: HTMLDivElement | null): void;
	onDismiss(toast: ActionToast): void;
	/** × pressed: clear the notification outright (dust exit + history removal). */
	onClose(toast: ActionToast): void;
	/** Expand the collapsed deck (its count pill was pressed). */
	onExpandDeck(): void;
	/** Locale for the arrival stamp; the stack reads it once for every row. */
	locale: string;
	/** The note's bot sender (meta.member) resolved to its face, name and
	 *  tint by the host. The sender's name is the eyebrow's copy; absent →
	 *  the toast's own memberLabel only. */
	sender?: ActionToastBotSender;
}): ReactNode {
	const isError = toast.kind === "error";
	const className = ["gui-action-toast", `gui-action-toast--${toast.kind}`, closing ? "gui-action-toast--closing" : ""]
		.filter(Boolean)
		.join(" ");
	// A live card is news by definition: the unread dot belongs to the history
	// row it becomes, and the headline is the toast's own title or its kind.
	const headline = toast.title ?? kindHeadline(toast.kind);
	const stamp = notificationRelativeTime(Date.now(), Date.now(), locale);
	// The ring's deadline: a card that never expires (error, critical) has
	// none, and a ring promising one would lie. Fraction drives the arc
	// directly (see useToastCountdown) so pause/reset/expiry all land on it.
	const ttl = ttlFor(toast.kind, toast.priority);
	const hasCountdown = !isError && Number.isFinite(ttl);
	const countdown = useToastCountdown(toast.expiresAt, hasCountdown ? ttl : 0, paused);

	return (
		<div
			ref={cardRef}
			className={className}
			role={isError ? "alert" : undefined}
			aria-live={isError ? "assertive" : undefined}
			aria-atomic={isError ? "true" : undefined}
			data-paused={paused ? "true" : undefined}
			data-stack-index={stackIndex}
			// The card and the history row it becomes are one note: this is the id
			// that says which. A card without it could only be dismissed.
			data-toast-id={toast.id}
			// Urgency is a separate axis from severity: a `passive` note is one
			// that needs no attention, and it recedes; `critical` pins.
			data-priority={toast.priority ?? "default"}
			// The exit keyframe reads these: a card flies to the bell, which is why
			// a dismissal reads as "this went where it lives" rather than "it faded".
			style={
				closing && exitVector
					? ({
							"--gui-toast-exit-x": `${exitVector.dx}px`,
							"--gui-toast-exit-y": `${exitVector.dy}px`,
						} as CSSProperties)
					: undefined
			}
		>
			{/* Two boxes, one card: this wrapper is what deck motion moves
			 * (FLIP, fold slots, the exit flight), the pane inside is the
			 * liquid-glass surface. Animating the frosted element itself —
			 * transform or opacity — makes the real compositor skip its
			 * backdrop sampling, so its glass vanished for the whole motion
			 * and snapped back at rest; the reference stack keeps the same
			 * split (a motion box places, the glass inside only paints). */}
			<div className="gui-action-toast-pane gui-liquid-glass">
				{/* The card IS the note: pressing its face opens that note in the bell,
				 *  where it stays readable. The bell is the one place a note is read in
				 *  full, so "show me this one" must not open a second, card-local
				 *  detail the list knows nothing about. */}
				<div className="gui-notification-face gui-notification-face--live">
					<button
						type="button"
						className="gui-notification-face-open"
						onClick={() => {
							openNotificationNote(toast.id);
							onDismiss(toast);
						}}
					>
						{/* The shared face: the same component the bell's rows render, so a
						 *  live card and the row it becomes cannot drift apart. */}
						<NotificationFace
							origin={originFromKey(toast.dedupeKey, "app")}
							kind={toast.kind}
							title={headline}
							message={toast.message}
							details={toast.details}
							time={stamp}
							unread
							senderLabel={sender?.label ?? toast.meta?.memberLabel}
							senderColor={sender?.color}
							avatar={sender?.avatar}
						/>
					</button>
					{(toast.cancelLabel || toast.actionLabel) && (
						<span className="gui-action-toast-actions">
							{toast.cancelLabel && (
								<button
									type="button"
									className="gui-action-toast-cancel"
									onClick={event => {
										event.stopPropagation();
										toast.onCancel?.();
										onDismiss(toast);
									}}
								>
									{toast.cancelLabel}
								</button>
							)}
							{toast.actionLabel && (
								<button
									type="button"
									className="gui-action-toast-btn"
									onClick={event => {
										event.stopPropagation();
										toast.onAction?.();
										onDismiss(toast);
									}}
								>
									{toast.actionLabel}
								</button>
							)}
						</span>
					)}
				</div>
				<button
					type="button"
					className="gui-action-toast-close"
					onClick={async event => {
						// × CLEARS the note — the dust exit the feed's row dismiss
						// plays, then the history entry goes. Expiry and actions
						// only retire the card (into the centre); × is the reader
						// throwing the note away, so it must not survive anywhere.
						await disintegrate(event.currentTarget.closest<HTMLElement>(".gui-action-toast"));
						onClose(toast);
					}}
					title={t("shell.notificationDelete")}
					aria-label={t("shell.notificationDelete")}
				>
					{/* Track + progress arc draining from full: `countdown` is the
					 * remaining fraction straight from the store deadline. */}
					{hasCountdown && (
						<svg className="gui-toast-ring" viewBox="0 0 24 24" aria-hidden="true">
							<circle className="gui-toast-ring-track" cx="12" cy="12" r="10.5" pathLength="100" fill="none" />
							<circle
								className="gui-toast-ring-progress"
								cx="12"
								cy="12"
								r="10.5"
								pathLength="100"
								fill="none"
								style={{ strokeDashoffset: (1 - countdown) * 100 }}
							/>
						</svg>
					)}
					<span aria-hidden="true">×</span>
				</button>
			</div>
			{/* The deck's count, on the head card's corner — the reference banner's
			 * "+N" pill, and the only trace of cards deeper than the deck's two
			 * peeking edges. Pointer-only (`tabIndex` −1): the keyboard path into
			 * the deck is focusing the card itself, which expands it without the
			 * pill unmounting under the focus it just took. Rendered on the
			 * WRAPPER, outside the pane: the pane clips its frost to the rounded
			 * outline (overflow hidden, #W307) and would crop this pill, which
			 * deliberately overhangs the corner. */}
			{stackIndex === 0 && deckCount > 1 && (
				<button
					type="button"
					tabIndex={-1}
					className="gui-action-toast-deck-count"
					aria-label={t("shell.notificationDeckExpand", { count: deckCount })}
					onClick={onExpandDeck}
				>
					{deckCount}
				</button>
			)}
		</div>
	);
}

/**
 * The live notice deck: cards under the bell, right-aligned with it.
 *
 * It is the same note the bell lists — one store, one face — and it is the same
 * deck the bell renders: a collapsed stack is the cards themselves shrunk about
 * their top centre (`data-stack-index`), so expanding grows a card back into
 * place instead of fading two stripes out. A pointer or keyboard focus inside
 * expands it; the timers freeze while it is held, so a toast cannot expire
 * under the pointer.
 */
export function ActionToastStack({
	botSender,
}: {
	/** Resolve a note's stamped bot (`meta.member`) to its face, display name
	 *  and tint. Host-injected: the bot roster and photo reads belong to the
	 *  shell, while the toast deck lives in the shared client and takes a
	 *  presentational node. Absent → the note's own memberLabel, no avatar. */
	botSender?: (botId: string) => ActionToastBotSender | null | undefined;
} = {}): ReactNode {
	const locale = useLocale();
	const toasts = useSyncExternalStore(subscribeActionToasts, getToasts);
	const [sheetOpen, setSheetOpen] = useState(false);
	const sheetOpenRef = useRef(false);
	sheetOpenRef.current = sheetOpen;
	useEffect(() => subscribeNotificationSheetState(setSheetOpen), []);
	const [hovered, setHovered] = useState(false);
	/** Hover with intent applied: stays true for HOVER_LEAVE_MS after the
	 *  pointer leaves, so the fold doesn't chase the FLIP under the cursor. */
	const [hoverSettled, setHoverSettled] = useState(false);
	const leaveTimer = useRef<number | null>(null);
	const [focused, setFocused] = useState(false);
	const [leaving, setLeaving] = useState<readonly ActionToast[]>([]);
	const exitTimers = useRef(new Set<number>());
	const paused = hovered || focused;
	const deckHeld = hoverSettled || focused;
	const wasPaused = useRef(false);
	const stackRef = useRef<HTMLDivElement | null>(null);

	// A focused card that leaves the deck (dismissed by click/expiry) unmounts
	// WITHOUT a blur event, which stranded `focused` true forever: the deck
	// stayed expanded and the timers stayed frozen after the pointer left.
	// Re-derive the hold from the DOM after every commit, like the reference.
	useLayoutEffect(() => {
		if (!focused) return;
		const active = document.activeElement;
		if (!active || active === document.body || !stackRef.current?.contains(active)) setFocused(false);
	});

	/**
	 * Where a leaving card travels: the viewport vector from the deck's own right
	 * edge to the bell's centre.
	 *
	 * The reference measures the same delta off the card and the bell and shrinks
	 * the card into the bell, so a dismissal reads as "this note went where it
	 * lives" rather than "it faded". Read from the published anchor rather than
	 * the DOM so the deck does not need a handle on the bell — and the fallback
	 * keeps a card sane before the first measurement.
	 */
	const exitVectors = useRef(new Map<number, { dx: number; dy: number }>());
	const measureExitVector = useCallback((): { dx: number; dy: number } => {
		if (typeof document === "undefined") return { dx: 0, dy: 0 };
		const root = document.documentElement;
		const inset = Number.parseFloat(getComputedStyle(root).getPropertyValue("--gui-notification-anchor-right")) || 0;
		const anchorY = Number.parseFloat(getComputedStyle(root).getPropertyValue("--gui-notification-anchor-y")) || 0;
		const deck = document.querySelector<HTMLElement>(".gui-action-toasts");
		const box = deck?.getBoundingClientRect();
		if (!box) return { dx: 0, dy: 0 };
		return {
			dx: window.innerWidth - inset - box.right,
			dy: anchorY - box.top,
		};
	}, []);

	/** × pressed (after its dust exit): the note is deleted, not retired.
	 *  No fly-to-bell exit — the card already eroded; removing it from the
	 *  store directly lets the FLIP carry the followers into its slot. */
	const close = useCallback((toast: ActionToast): void => {
		removeNotificationHistoryEntry(toast.id);
		dismissActionToast(toast.id);
	}, []);

	// Opening the sheet retires the live deck immediately: clear any in-flight
	// exit animations so closing the sheet never replays stale leaving cards.
	useEffect(() => {
		if (!sheetOpen) return;
		for (const timer of exitTimers.current) window.clearTimeout(timer);
		exitTimers.current.clear();
		exitVectors.current.clear();
		setLeaving(previous => (previous.length === 0 ? previous : []));
	}, [sheetOpen]);

	const dismiss = useCallback(
		(toast: ActionToast): void => {
			// While the notification sheet owns the screen the live deck is unmounted;
			// retire directly without measuring DOM geometry or queueing exit frames.
			if (sheetOpenRef.current) {
				dismissActionToast(toast.id);
				return;
			}
			// The vector is measured NOW, while the card is still on screen: after
			// the state change the deck has already started moving, and the
			// reference makes the same point for the same reason.
			exitVectors.current.set(toast.id, measureExitVector());
			setLeaving(previous => (previous.some(item => item.id === toast.id) ? previous : [...previous, toast]));
			dismissActionToast(toast.id);
			const timer = window.setTimeout(() => {
				exitTimers.current.delete(timer);
				exitVectors.current.delete(toast.id);
				setLeaving(previous => previous.filter(item => item.id !== toast.id));
			}, EXIT_MS);
			exitTimers.current.add(timer);
		},
		[measureExitVector],
	);

	useEffect(() => {
		return () => {
			for (const timer of exitTimers.current) window.clearTimeout(timer);
			exitTimers.current.clear();
			if (leaveTimer.current !== null) window.clearTimeout(leaveTimer.current);
		};
	}, []);

	useEffect(() => {
		if (!paused) {
			wasPaused.current = false;
			return;
		}
		for (const toast of toasts) {
			if (!Number.isFinite(toast.expiresAt)) continue;
			// Entering the held state RESETS each countdown to its full
			// lifetime before freezing it: the reader is looking, so leaving
			// resumes a full countdown (ring refills on hover), not whatever
			// remainder happened to be left. A toast arriving WHILE held is
			// born full anyway and skips the reset via `wasPaused`.
			if (!wasPaused.current) {
				const ttl = ttlFor(toast.kind, toast.priority);
				if (Number.isFinite(ttl)) setActionToastTtl(toast.id, ttl);
			}
			pauseActionToast(toast.id);
		}
		wasPaused.current = true;
	}, [paused, toasts]);

	useEffect(() => {
		if (paused) return;
		for (const toast of toasts) resumeActionToast(toast.id);
	}, [paused, toasts]);

	useEffect(() => {
		if (paused) return;
		const timers = toasts
			.filter(toast => Number.isFinite(toast.expiresAt))
			.map(toast => window.setTimeout(() => dismiss(toast), Math.max(0, toast.expiresAt - Date.now())));
		return () => {
			for (const timer of timers) window.clearTimeout(timer);
		};
	}, [dismiss, paused, toasts]);

	// A toast created while unfocused stays until the user returns, then gets
	// a short dismissal window instead of expiring before it is ever seen.
	useEffect(() => {
		const onFocus = (): void => {
			for (const toast of getToasts()) {
				if (toast.dedupeKey?.startsWith("notify:") && toast.expiresAt === Number.POSITIVE_INFINITY) {
					setActionToastTtl(toast.id, 8000);
				}
			}
		};
		window.addEventListener("focus", onFocus);
		return () => window.removeEventListener("focus", onFocus);
	}, [toasts]);

	const activeIds = new Set(toasts.map(toast => toast.id));
	const keyOf = (toast: ActionToast): string => toast.dedupeKey ?? `message:${toast.message}`;
	const activeKeys = new Set(toasts.map(keyOf));
	const closingByKey = new Map<string, ActionToast>();
	for (const toast of leaving) {
		const key = keyOf(toast);
		if (activeKeys.has(key)) continue;
		const previous = closingByKey.get(key);
		if (!previous || previous.id < toast.id) closingByKey.set(key, toast);
	}
	const rows = [...toasts, ...closingByKey.values()].sort((a, b) => a.id - b.id);
	// The deck folds NEWEST-first: distance from the head is measured off the
	// end. A pointer or focus inside the stack expands it, and a single row is
	// never a deck.
	const deck = !deckHeld && rows.length > 1;
	/** Active cards behind the head, capped at the two shelves the deck draws.
	 *  A leaving card keeps its own slot, but a deck whose only companion is
	 *  flying out draws no extra shelf: the head alone is what remains. */
	const shelfCount = deck ? Math.min(2, Math.max(0, toasts.length - 1)) : 0;
	/**
	 * A card's deck slot. ACTIVE cards count from the newest active card —
	 * a head on its way out keeps the slot it is leaving (its card is still
	 * flying from there), but the follower behind it is already the head:
	 * the reference's `popLayout`, where the leaving card exits flow at once
	 * and the next card slides into its slot instead of waiting out the exit
	 * before anything moves. Counting the leaving card in (the old rule) froze
	 * the deck for the exit's full 240ms, then FLIP-jumped it.
	 */
	const activeSorted = [...toasts].sort((a, b) => a.id - b.id);
	const activeIndexById = new Map(activeSorted.map((toast, index) => [toast.id, activeSorted.length - 1 - index]));
	const stackIndex = (toast: ActionToast): number =>
		activeIndexById.get(toast.id) ?? Math.max(0, rows.length - 1 - rows.indexOf(toast));
	const deckCount = deck ? activeSorted.length : 0;

	// Escape dismisses the whole deck into the centre (the reference banner's
	// rule): one press clears every card, so a stack never stands between the
	// reader and the page under it. Inert while the sheet owns the screen
	// (its own Escape closes it) and when another layer already claimed the
	// press (`defaultPrevented`).
	useEffect(() => {
		if (sheetOpen || toasts.length === 0) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			for (const toast of toasts) dismiss(toast);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [dismiss, sheetOpen, toasts]);

	// FLIP + arrival motion for the deck (shared with the mobile strip): the
	// signature covers membership in BOTH sets, so a dismissal — which changes
	// the active set a beat before the leaving card unmounts — animates the
	// follower into the head's slot on the dismissal commit itself.
	const registerCard = useDeckFlip({
		signature: `${toasts.map(toast => toast.id).join(",")}|${rows.map(toast => toast.id).join(",")}`,
		collapsed: deck,
	});

	// The sheet is open, so the notes are on screen in the list: a card beside it
	// would be the same note twice. The reference retires its pending banners on
	// the same rule (popover open, or the inbox page). The rows are kept — they
	// are still live and get their timers back when the sheet closes — only the
	// rendering is withheld.
	if (sheetOpen) return null;

	return (
		<div
			ref={stackRef}
			className="gui-action-toasts"
			data-deck={deck ? "true" : undefined}
			role="status"
			aria-live="polite"
			aria-atomic="false"
			onMouseEnter={() => {
				if (leaveTimer.current !== null) {
					window.clearTimeout(leaveTimer.current);
					leaveTimer.current = null;
				}
				setHovered(true);
				setHoverSettled(true);
			}}
			onMouseLeave={() => {
				// Timers resume at once; the FOLD waits out the hover intent
				// window so a FLIP sliding a card back under the pointer does
				// not re-trigger expansion (the flicker on cards below the head).
				setHovered(false);
				if (leaveTimer.current !== null) window.clearTimeout(leaveTimer.current);
				leaveTimer.current = window.setTimeout(() => {
					leaveTimer.current = null;
					setHoverSettled(false);
				}, HOVER_LEAVE_MS);
			}}
			onFocusCapture={() => setFocused(true)}
			onBlurCapture={event => {
				if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
				setFocused(false);
			}}
		>
			{/* W456: stacked depth is drawn as dedicated rounded shelves below the
			 *  head, never by leaving clipped real cards behind it. Clipped card
			 *  strips painted their square clip box + outer pane glow through the
			 *  head's rounded bottom corners and read as a severed extra card
			 *  edge; the real follower cards stay mounted (visibility hidden) for
			 *  the deck FLIP, while these two inset trays are the only peek. */}
			{shelfCount >= 2 && (
				<span className="gui-action-toast-stack-shelf gui-liquid-glass" data-depth="2" aria-hidden="true" />
			)}
			{shelfCount >= 1 && (
				<span className="gui-action-toast-stack-shelf gui-liquid-glass" data-depth="1" aria-hidden="true" />
			)}
			{rows.map(toast => {
				const member = toast.meta?.member;
				const resolved = member ? botSender?.(member) : undefined;
				const sender = resolved ?? (toast.meta?.memberLabel ? { label: toast.meta.memberLabel } : undefined);
				return (
					<ActionToastItem
						key={toast.id}
						toast={toast}
						closing={!activeIds.has(toast.id)}
						paused={paused}
						stackIndex={stackIndex(toast)}
						deckCount={deckCount}
						exitVector={exitVectors.current.get(toast.id)}
						cardRef={element => registerCard(toast.id, element)}
						onDismiss={dismiss}
						onClose={close}
						onExpandDeck={() => {
							setHovered(true);
							setHoverSettled(true);
						}}
						locale={locale}
						sender={sender}
					/>
				);
			})}
		</div>
	);
}

/** i18n key for the archive confirmation body (shared by every archive site). */
export function archivedToastMessage(): string {
	return t("general.sessionArchived");
}
