import { t, useLocale } from "@musepi/client-core";
import { originFromKey } from "@musepi/client-core/src/lib/notification-history";
import type { CSSProperties, ReactNode } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
	type ActionToast,
	dismissActionToast,
	getToasts,
	pauseActionToast,
	resumeActionToast,
	setActionToastTtl,
	subscribeActionToasts,
	ttlFor,
} from "../lib/action-toast";
import { notificationRelativeTime } from "../lib/notification-format";
import { openNotificationNote, subscribeNotificationSheetState } from "../lib/notification-nav";
import { NotificationFace } from "./NotificationFace";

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
	exitVector,
	cardRef,
	onDismiss,
	locale,
}: {
	toast: ActionToast;
	closing: boolean;
	paused: boolean;
	/** Distance from the deck's head; older rows collapse to a glass edge. */
	stackIndex: number;
	/** Where this card travels as it leaves: the bell, in viewport pixels. */
	exitVector?: { dx: number; dy: number };
	/** Register the card's box so the deck can FLIP it across a layout change. */
	cardRef?(element: HTMLDivElement | null): void;
	onDismiss(toast: ActionToast): void;
	/** Locale for the arrival stamp; the stack reads it once for every row. */
	locale: string;
}): ReactNode {
	const isError = toast.kind === "error";
	const className = [
		"gui-action-toast",
		"gui-liquid-glass",
		`gui-action-toast--${toast.kind}`,
		closing ? "gui-action-toast--closing" : "",
	]
		.filter(Boolean)
		.join(" ");
	// A live card is news by definition: the unread dot belongs to the history
	// row it becomes, and the headline is the toast's own title or its kind.
	const headline = toast.title ?? kindHeadline(toast.kind);
	const stamp = notificationRelativeTime(Date.now(), Date.now(), locale);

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
			{/* The card IS the note: pressing its face opens that note in the bell,
			 *  where it stays readable. The bell is the one place a note is read in
			 *  full, so "show me this one" must not open a second, card-local
			 *  detail the list knows nothing about. */}
			<button
				type="button"
				className="gui-notification-face gui-notification-face--live"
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
				/>
				{(toast.cancelLabel || toast.actionLabel) && (
					<span className="gui-action-toast-actions">
						{toast.cancelLabel && (
							<button
								type="button"
								className="gui-action-toast-cancel"
								onClick={() => {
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
								onClick={() => {
									toast.onAction?.();
									onDismiss(toast);
								}}
							>
								{toast.actionLabel}
							</button>
						)}
					</span>
				)}
			</button>
			<button
				type="button"
				className="gui-action-toast-close"
				onClick={() => onDismiss(toast)}
				title={t("settings.dismiss")}
				aria-label={t("settings.dismiss")}
			>
				{/* The ring states a deadline, so a card that never expires has none:
				 *  a critical note and an error both stay until dismissed, and a ring
				 *  counting down beside them would promise something untrue. */}
				{!isError && Number.isFinite(ttlFor(toast.kind, toast.priority)) && (
					<svg
						className="gui-toast-ring"
						viewBox="0 0 24 24"
						aria-hidden="true"
						style={{ animationDuration: `${ttlFor(toast.kind, toast.priority)}ms` }}
					>
						<circle
							cx="12"
							cy="12"
							r="10.5"
							pathLength="100"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
						/>
					</svg>
				)}
				<span aria-hidden="true">×</span>
			</button>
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
export function ActionToastStack(): ReactNode {
	const locale = useLocale();
	const toasts = useSyncExternalStore(subscribeActionToasts, getToasts);
	const [sheetOpen, setSheetOpen] = useState(false);
	useEffect(() => subscribeNotificationSheetState(setSheetOpen), []);
	const [hovered, setHovered] = useState(false);
	const [focused, setFocused] = useState(false);
	const [leaving, setLeaving] = useState<readonly ActionToast[]>([]);
	const exitTimers = useRef(new Set<number>());
	const paused = hovered || focused;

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

	const dismiss = useCallback(
		(toast: ActionToast): void => {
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
		};
	}, []);

	useEffect(() => {
		if (!paused) return;
		for (const toast of toasts) {
			if (Number.isFinite(toast.expiresAt)) pauseActionToast(toast.id);
		}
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
	/**
	 * FLIP for the deck.
	 *
	 * A collapsed deck pins its older cards with `position: absolute` (that is
	 * what lets two shells sit inside the head's own box). Expanding returns them
	 * to normal flow — and `position` is not interpolable, so the cards landed in
	 * one frame. Measured: every card was already at its final offset 90ms in.
	 *
	 * The fix is the one the reference gets from framer-motion's `layout`:
	 * capture every card's box before the change, then animate each one FROM
	 * where it was TO where it is now. The layout still jumps in one frame; the
	 * animation is what covers it, which is all `layout` does as well.
	 */
	const cardRefs = useRef(new Map<number, HTMLElement>());
	const lastRects = useRef(new Map<number, DOMRect>());
	const animateDeckChange = useCallback((from: Map<number, DOMRect>): void => {
		if (typeof window === "undefined") return;
		const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
		if (reduce || document.documentElement.classList.contains("gui-motion-off")) return;
		for (const [id, element] of cardRefs.current) {
			const before = from.get(id);
			if (!before) continue;
			const after = element.getBoundingClientRect();
			const dy = before.top - after.top;
			const scaleBy = before.width > 0 ? before.width / after.width : 1;
			if (Math.abs(dy) < 0.5 && Math.abs(scaleBy - 1) < 0.005) continue;
			element.animate(
				[
					{ transform: `translateY(${dy}px) scale(${scaleBy})`, transformOrigin: "50% 0" },
					{ transform: "none", transformOrigin: "50% 0" },
				],
				{ duration: 200, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
			);
		}
	}, []);
	// The deck folds NEWEST-first: `rows` is oldest-first, so the distance from
	// the head is measured off the end. A pointer or focus inside the stack
	// expands it, and a single row is never a deck.
	const deck = !paused && rows.length > 1;
	const stackIndex = (toast: ActionToast): number => Math.max(0, rows.length - 1 - rows.indexOf(toast));

	// The sheet is open, so the notes are on screen in the list: a card beside it
	// would be the same note twice. The reference retires its pending banners on
	// the same rule (popover open, or the inbox page). The rows are kept — they
	// are still live and get their timers back when the sheet closes — only the
	// rendering is withheld.
	// Declared BEFORE the capture below so it reads the previous commit's boxes:
	// effects run in declaration order, and the capture would otherwise have
	// overwritten them with the post-change rects.
	useLayoutEffect(() => {
		animateDeckChange(lastRects.current);
	}, [deck, rows.length, animateDeckChange]);

	useLayoutEffect(() => {
		const next = new Map<number, DOMRect>();
		for (const [id, element] of cardRefs.current) next.set(id, element.getBoundingClientRect());
		lastRects.current = next;
	});

	if (sheetOpen) return null;

	return (
		<div
			className="gui-action-toasts"
			data-deck={deck ? "true" : undefined}
			role="status"
			aria-live="polite"
			aria-atomic="false"
			onMouseEnter={() => setHovered(true)}
			onMouseLeave={() => setHovered(false)}
			onFocusCapture={() => setFocused(true)}
			onBlurCapture={event => {
				if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
				setFocused(false);
			}}
		>
			{rows.map(toast => (
				<ActionToastItem
					key={toast.id}
					toast={toast}
					closing={!activeIds.has(toast.id)}
					paused={paused}
					stackIndex={stackIndex(toast)}
					exitVector={exitVectors.current.get(toast.id)}
					cardRef={element => {
						if (element) cardRefs.current.set(toast.id, element);
						else cardRefs.current.delete(toast.id);
					}}
					onDismiss={dismiss}
					locale={locale}
				/>
			))}
		</div>
	);
}

/** i18n key for the archive confirmation body (shared by every archive site). */
export function archivedToastMessage(): string {
	return t("general.sessionArchived");
}
