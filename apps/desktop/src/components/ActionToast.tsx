import { t, useLocale } from "@musepi/client-core";
import { originFromKey } from "@musepi/client-core/src/lib/notification-history";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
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
import { notificationRelativeTime, originIcon } from "../lib/notification-format";
import { openNotificationNote } from "../lib/notification-nav";
import { Icon } from "../vendor/oc-icons";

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
const EXIT_MS = 180;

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
	onDismiss,
	locale,
}: {
	toast: ActionToast;
	closing: boolean;
	paused: boolean;
	/** Distance from the deck's head; older rows collapse to a glass edge. */
	stackIndex: number;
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
			className={className}
			role={isError ? "alert" : undefined}
			aria-live={isError ? "assertive" : undefined}
			aria-atomic={isError ? "true" : undefined}
			data-paused={paused ? "true" : undefined}
			data-stack-index={stackIndex}
			// The card and the history row it becomes are one note: this is the id
			// that says which. A card without it could only be dismissed.
			data-toast-id={toast.id}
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
				{/* The glyph names the ORIGIN, the tint carries the severity — the
				 *  same split the bell's rows use, so a note reads identically live
				 *  and an hour later. */}
				<Icon
					name={originIcon(originFromKey(toast.dedupeKey, "app"))}
					className="gui-notification-kind"
					data-kind={toast.kind}
					data-origin={originFromKey(toast.dedupeKey, "app")}
				/>
				<span className="gui-notification-copy">
					<span className="gui-notification-title">{headline}</span>
					<span className="gui-notification-message">{toast.message}</span>
					{toast.details && <span className="gui-action-toast-details">{toast.details}</span>}
				</span>
				{/* The same trailing column the bell's rows carry. A live card is
				 *  the newest note there is, so its stamp reads "now" — the point
				 *  is that the column exists, so the glyph, the copy and the stamp
				 *  land at identical offsets on both surfaces. */}
				<span className="gui-notification-trailing">
					<span className="gui-notification-time">{stamp}</span>
				</span>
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
				{!isError && (
					<svg
						className="gui-toast-ring"
						viewBox="0 0 24 24"
						aria-hidden="true"
						style={{ animationDuration: `${ttlFor(toast.kind)}ms` }}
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
	const [hovered, setHovered] = useState(false);
	const [focused, setFocused] = useState(false);
	const [leaving, setLeaving] = useState<readonly ActionToast[]>([]);
	const exitTimers = useRef(new Set<number>());
	const paused = hovered || focused;

	const dismiss = useCallback((toast: ActionToast): void => {
		setLeaving(previous => (previous.some(item => item.id === toast.id) ? previous : [...previous, toast]));
		dismissActionToast(toast.id);
		const timer = window.setTimeout(() => {
			exitTimers.current.delete(timer);
			setLeaving(previous => previous.filter(item => item.id !== toast.id));
		}, EXIT_MS);
		exitTimers.current.add(timer);
	}, []);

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
	// The deck folds NEWEST-first: `rows` is oldest-first, so the distance from
	// the head is measured off the end. A pointer or focus inside the stack
	// expands it, and a single row is never a deck.
	const deck = !paused && rows.length > 1;
	const stackIndex = (toast: ActionToast): number => Math.max(0, rows.length - 1 - rows.indexOf(toast));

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
