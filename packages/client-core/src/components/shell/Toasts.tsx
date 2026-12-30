import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { t } from "../../i18n/index.js";
import {
	type ActionToast,
	dismissActionToast,
	getToasts,
	pauseActionToast,
	resumeActionToast,
	setActionToastTtl,
	subscribeActionToasts,
	ttlFor,
} from "../../lib/action-toast";
import { removeNotificationHistoryEntry } from "../../lib/notification-history";
import { useDeckFlip } from "../../lib/use-deck-flip";
import { useToastCountdown } from "../../lib/use-toast-countdown";

/** Status glyph per kind — the only colour cue on an otherwise neutral card. */
const TOAST_ICON = {
	info: Info,
	success: CheckCircle2,
	warning: AlertTriangle,
	error: XCircle,
} as const;

/** Matches the exit keyframe (`sh-toast-out`); the card stays mounted this long. */
const EXIT_MS = 240;

/**
 * Touch swipe-to-dismiss thresholds (the reference banner's gesture): past
 * the slop the axis locks, past the distance the release dismisses. A mouse
 * never starts a gesture — the × is the pointer path.
 */
const SWIPE_SLOP = 10;
const SWIPE_SCROLL_SLOP = 8;
const SWIPE_DISMISS_DISTANCE = 80;
const SWIPE_CLICK_SWALLOW_MS = 350;
/** Hover-intent window for the fold (see ActionToastStack): timers resume at
 *  once on leave, the deck fold waits this long so a FLIP sliding a card back
 *  under the pointer cannot re-trigger expansion. */
const HOVER_LEAVE_MS = 300;

function ToastItem({
	toast,
	closing,
	paused,
	stackIndex,
	activeCount,
	collapsed,
	cardRef,
	onDismiss,
	onClose,
	onToggleDeck,
}: {
	toast: ActionToast;
	closing: boolean;
	paused: boolean;
	/** Distance from the deck's head; older rows collapse to a glass edge. */
	stackIndex: number;
	/** Active toasts in the strip — the deck exists only above one. */
	activeCount: number;
	/** Whether the strip currently presents as a collapsed deck. */
	collapsed: boolean;
	/** Register the card's box so the deck can FLIP it across a layout change. */
	cardRef(element: HTMLElement | null): void;
	onDismiss(toast: ActionToast): void;
	/** × pressed: clear the notification outright (history entry included). */
	onClose(toast: ActionToast): void;
	/** Toggle the collapsed deck open or shut (the head card's count pill). */
	onToggleDeck(): void;
}): ReactNode {
	const isError = toast.kind === "error";
	const Glyph = TOAST_ICON[toast.kind];
	const ttl = ttlFor(toast.kind, toast.priority);
	const hasCountdown = !isError && Number.isFinite(ttl);
	const countdown = useToastCountdown(toast.expiresAt, hasCountdown ? ttl : 0, paused);

	// Touch swipe (sideways or up) dismisses the card INTO the centre — the
	// note stays readable there, unlike × which deletes it. The offset rides
	// an inline transform on the card itself; the deck FLIP's WAAPI transform
	// overrides it while running, and snap-back animates through WAAPI too,
	// so the two never fight over a CSS transition.
	const [swipeOffset, setSwipeOffset] = useState(0);
	const [swipeAxis, setSwipeAxis] = useState<"x" | "y">("x");
	const [swiping, setSwiping] = useState(false);
	const gesture = useRef<{ pointerId: number; startX: number; startY: number; engaged: "x" | "y" | null } | null>(
		null,
	);
	const swallowUntil = useRef(0);
	const swipeDismiss = (): void => {
		gesture.current = null;
		setSwiping(false);
		onDismiss(toast);
	};
	const snapBack = (element: HTMLElement): void => {
		gesture.current = null;
		setSwiping(false);
		const from = swipeAxis === "x" ? `translateX(${swipeOffset}px)` : `translateY(${swipeOffset}px)`;
		setSwipeOffset(0);
		const reducedNow = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
		element.animate([{ transform: from }, { transform: "none" }], {
			duration: reducedNow ? 0 : 200,
			easing: "ease-out",
		});
	};

	return (
		<div
			ref={cardRef}
			className={`sh-toast sh-toast-${toast.kind}${closing ? " sh-toast--closing" : ""}`}
			data-stack-index={stackIndex}
			data-toast-id={toast.id}
			data-paused={paused ? "true" : undefined}
			data-swiping={swiping ? "true" : undefined}
			style={
				swipeOffset !== 0
					? { transform: `${swipeAxis === "x" ? "translateX" : "translateY"}(${swipeOffset}px)` }
					: undefined
			}
			onPointerDown={event => {
				swallowUntil.current = 0;
				if (event.pointerType === "mouse" || gesture.current) return;
				gesture.current = {
					pointerId: event.pointerId,
					startX: event.clientX,
					startY: event.clientY,
					engaged: null,
				};
			}}
			onPointerMove={event => {
				const g = gesture.current;
				if (!g || event.pointerId !== g.pointerId) return;
				const dx = event.clientX - g.startX;
				const dy = event.clientY - g.startY;
				if (!g.engaged) {
					if (dy > SWIPE_SCROLL_SLOP) {
						gesture.current = null;
						return;
					}
					if (Math.abs(dx) >= SWIPE_SLOP && Math.abs(dx) >= -dy) g.engaged = "x";
					else if (-dy >= SWIPE_SLOP) g.engaged = "y";
					else return;
					setSwiping(true);
					setSwipeAxis(g.engaged);
					try {
						event.currentTarget.setPointerCapture(event.pointerId);
					} catch {
						/* uncaptured drag still follows while over the card */
					}
				}
				setSwipeOffset(g.engaged === "x" ? dx : Math.min(dy, 0));
			}}
			onPointerUp={event => {
				const g = gesture.current;
				if (!g || event.pointerId !== g.pointerId) return;
				if (!g.engaged) {
					gesture.current = null;
					return;
				}
				swallowUntil.current = Date.now() + SWIPE_CLICK_SWALLOW_MS;
				const travel = g.engaged === "x" ? Math.abs(event.clientX - g.startX) : g.startY - event.clientY;
				if (travel >= SWIPE_DISMISS_DISTANCE) swipeDismiss();
				else snapBack(event.currentTarget);
			}}
			onPointerCancel={event => {
				const g = gesture.current;
				if (!g || event.pointerId !== g.pointerId) return;
				if (g.engaged) snapBack(event.currentTarget);
				else gesture.current = null;
			}}
			onClickCapture={event => {
				if (Date.now() >= swallowUntil.current) return;
				swallowUntil.current = 0;
				event.preventDefault();
				event.stopPropagation();
			}}
			role={isError ? "alert" : undefined}
			aria-live={isError ? "assertive" : undefined}
			aria-atomic={isError ? "true" : undefined}
		>
			{/* Wrapper/pane split, as on desktop: the outer box takes every
			 * motion (FLIP, swipe, exit); the pane inside carries the
			 * backdrop-filter paint. Animating the frosted box itself made
			 * its blur vanish for the whole motion. */}
			<div className="sh-toast-pane">
				<Glyph size={14} className="sh-toast-icon" aria-hidden />
				<span className="sh-toast-copy">
					{toast.title && <span className="sh-toast-title">{toast.title}</span>}
					<span className="sh-toast-msg">{toast.message}</span>
					{(toast.cancelLabel || toast.actionLabel) && (
						<span className="sh-toast-actions">
							{toast.cancelLabel ? (
								<button
									type="button"
									className="sh-btn"
									onClick={event => {
										event.stopPropagation();
										toast.onCancel?.();
										onDismiss(toast);
									}}
								>
									{toast.cancelLabel}
								</button>
							) : null}
							{toast.actionLabel ? (
								<button
									type="button"
									className="sh-btn sh-btn-primary"
									onClick={event => {
										event.stopPropagation();
										toast.onAction?.();
										onDismiss(toast);
									}}
								>
									{toast.actionLabel}
								</button>
							) : null}
						</span>
					)}
				</span>
				{/* The deck's count on the head card, as on desktop: the peeking edges
				 * say "there is more", the pill says how much, and pressed it toggles
				 * the deck — the touch-sized expand control a hover cannot be. */}
				{stackIndex === 0 && activeCount > 1 && (
					<button
						type="button"
						className="sh-toast-deck-count"
						aria-expanded={!collapsed}
						aria-label={
							collapsed
								? t("shell.notificationDeckExpand", { count: activeCount })
								: t("shell.notificationCollapseStack")
						}
						onClick={onToggleDeck}
					>
						{activeCount}
					</button>
				)}
				<button
					type="button"
					className="sh-toast-close"
					onClick={event => {
						event.stopPropagation();
						onClose(toast);
					}}
					title={t("shell.notificationDelete")}
					aria-label={t("shell.notificationDelete")}
				>
					{/* Track + draining progress arc (desktop parity), driven from
					 * the store deadline so pause/reset/expiry all land on it. */}
					{hasCountdown && (
						<svg className="sh-toast-ring" viewBox="0 0 24 24" aria-hidden="true">
							<circle className="sh-toast-ring-track" cx="12" cy="12" r="10.5" pathLength="100" fill="none" />
							<circle
								className="sh-toast-ring-progress"
								cx="12"
								cy="12"
								r="10.5"
								pathLength="100"
								fill="none"
								style={{ strokeDashoffset: (1 - countdown) * 100 }}
							/>
						</svg>
					)}
					<X size={12} />
				</button>
			</div>
		</div>
	);
}

/** Stable empty snapshot for the server render (and the first hydration pass). */
const EMPTY_TOASTS = [] as const;

/** Bottom-strip presentation of the shared in-app toast store (peer/mobile shell). */
export function Toasts(): ReactNode {
	const toasts = useSyncExternalStore(subscribeActionToasts, getToasts, () => EMPTY_TOASTS);
	const [hovered, setHovered] = useState(false);
	/** Hover with intent applied (see HOVER_LEAVE_MS): holds the deck open. */
	const [hoverSettled, setHoverSettled] = useState(false);
	const leaveTimer = useRef<number | null>(null);
	const [focused, setFocused] = useState(false);
	const paused = hovered || focused;
	const deckHeld = hoverSettled || focused;
	const wasPaused = useRef(false);
	const stripRef = useRef<HTMLDivElement | null>(null);

	// Same stranded-focus recovery as the desktop deck: a focused card that
	// unmounts sends no blur, which would hold the strip open forever.
	useLayoutEffect(() => {
		if (!focused) return;
		const active = document.activeElement;
		if (!active || active === document.body || !stripRef.current?.contains(active)) setFocused(false);
	});
	const [expanded, setExpanded] = useState(false);
	const [leaving, setLeaving] = useState<readonly ActionToast[]>([]);
	const exitTimers = useRef(new Set<number>());

	const dismiss = useCallback((toast: ActionToast): void => {
		setLeaving(previous => (previous.some(item => item.id === toast.id) ? previous : [...previous, toast]));
		dismissActionToast(toast.id);
		const timer = window.setTimeout(() => {
			exitTimers.current.delete(timer);
			setLeaving(previous => previous.filter(item => item.id !== toast.id));
		}, EXIT_MS);
		exitTimers.current.add(timer);
	}, []);

	/** × pressed: delete the note (history included), then retire its card. */
	const close = useCallback(
		(toast: ActionToast): void => {
			removeNotificationHistoryEntry(toast.id);
			dismiss(toast);
		},
		[dismiss],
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
			// Entering the held state resets each countdown to full before
			// freezing it (desktop parity): leaving resumes a full lifetime.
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

	// A deck expanded by hand folds itself back once there is nothing behind
	// its head left to show.
	useEffect(() => {
		if (toasts.length <= 1) setExpanded(false);
	}, [toasts.length]);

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

	// The strip folds like every other notification surface: the newest card
	// full at the corner, older cards behind it as edges, expanding on hover,
	// focus, or the head card's count pill (the touch path). Deck slots count
	// ACTIVE cards, so a dismissed head's follower is the head in the same
	// commit — the reference banner's `popLayout` — while the leaving card
	// keeps the slot it is exiting from.
	const collapsed = !expanded && !deckHeld && toasts.length > 1;
	const activeSorted = [...toasts].sort((a, b) => a.id - b.id);
	const activeIndexById = new Map(activeSorted.map((toast, index) => [toast.id, activeSorted.length - 1 - index]));
	const stackIndex = (toast: ActionToast): number =>
		activeIndexById.get(toast.id) ?? Math.max(0, rows.length - 1 - rows.indexOf(toast));

	const registerCard = useDeckFlip({
		signature: `${toasts.map(toast => toast.id).join(",")}|${rows.map(toast => toast.id).join(",")}`,
		collapsed,
		transformOrigin: "50% 100%",
		enterFrom: "translateY(12px)",
	});

	return (
		<div
			ref={stripRef}
			className="sh-toasts"
			data-deck={collapsed ? "true" : undefined}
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
			{/* W456: rounded inset shelves above the head are the collapsed deck's
			 *  depth cue; the real follower cards stay mounted (visibility hidden)
			 *  for the FLIP rather than painting clipped square strips behind it. */}
			{collapsed && toasts.length > 2 && (
				<span className="sh-toast-stack-shelf gui-liquid-glass" data-depth="2" aria-hidden="true" />
			)}
			{collapsed && toasts.length > 1 && (
				<span className="sh-toast-stack-shelf gui-liquid-glass" data-depth="1" aria-hidden="true" />
			)}
			{rows.map(toast => (
				<ToastItem
					key={toast.id}
					toast={toast}
					closing={!activeIds.has(toast.id)}
					paused={paused}
					stackIndex={stackIndex(toast)}
					activeCount={toasts.length}
					collapsed={collapsed}
					cardRef={element => registerCard(toast.id, element)}
					onDismiss={dismiss}
					onClose={close}
					onToggleDeck={() => setExpanded(previous => !previous)}
				/>
			))}
		</div>
	);
}
