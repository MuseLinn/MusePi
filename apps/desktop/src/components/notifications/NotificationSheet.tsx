import { t } from "@musepi/client-core";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../vendor/oc-icons";

/** Enter/exit timing. The enter is the slower one: it is the motion the user
 *  waits on, and a reversal mid-flight continues from where it is because the
 *  transform is a CSS transition rather than a keyframe pair. */
const ENTER_MS = 420;
const EXIT_MS = 240;
/** How far past its own width the leaving sheet travels, so its shadow clears
 *  the edge instead of lingering as a sliver. */
const CLEARANCE_PX = 12;
/** Backstop: the transition cancels its own timer, but a sheet left in
 *  `closing` would keep the bell inert. */
const CLOSE_BACKSTOP_MS = 1000;

export type NotificationSheetPhase = "closed" | "open" | "closing";

/**
 * A right-edge sheet that slides in from the window edge, the way a desktop
 * notification centre arrives.
 *
 * Deliberately not `MenuPopup`: that one fades and scales a small popover, and
 * a notification sheet is a full-height panel travelling from the edge. The
 * transform lives on a CSS transition so a reversed open/close continues from
 * the pixel it is on instead of restarting.
 */
export function NotificationSheet({
	open,
	closing,
	onClose,
	children,
	label,
}: {
	open: boolean;
	closing: boolean;
	onClose(): void;
	children: ReactNode;
	label: string;
}): ReactNode {
	const [mounted, setMounted] = useState(open);
	const panelRef = useRef<HTMLDivElement | null>(null);
	// The first painted frame must be the parked one, so the slide starts from
	// the edge rather than flashing at rest first.
	const [slid, setSlid] = useState(false);

	useEffect(() => {
		if (open) {
			setMounted(true);
			setSlid(false);
			return;
		}
		setSlid(true);
	}, [open]);

	useEffect(() => {
		if (!open || !mounted) return;
		const frame = requestAnimationFrame(() => setSlid(true));
		return () => cancelAnimationFrame(frame);
	}, [open, mounted]);

	useEffect(() => {
		if (!open && mounted && !closing) setMounted(false);
	}, [open, mounted, closing]);

	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			// Claim it: the app's bare-Escape binding interrupts the running turn.
			event.preventDefault();
			onClose();
		};
		const onDown = (event: PointerEvent): void => {
			const target = event.target as Node | null;
			if (!target || panelRef.current?.contains(target)) return;
			// The bell toggles itself through its own click.
			if (target instanceof Element && target.closest(".gui-notification-trigger")) return;
			onClose();
		};
		document.addEventListener("keydown", onKey);
		document.addEventListener("pointerdown", onDown);
		return () => {
			document.removeEventListener("keydown", onKey);
			document.removeEventListener("pointerdown", onDown);
		};
	}, [open, onClose]);

	if (!mounted) return null;

	return createPortal(
		<div
			className="gui-notification-sheet-layer"
			data-phase={closing ? "closing" : "open"}
			aria-hidden={closing ? true : undefined}
		>
			{/* Column scrim: 2% dim plus a 2px blur, masked to nothing over 80px
			 * so the strip behind the cards separates from the page without
			 * drawing a hard edge. It travels WITH the sheet. */}
			<div className="gui-notification-sheet-scrim" aria-hidden="true" />
			<div
				ref={panelRef}
				className="gui-notification-sheet"
				role="dialog"
				aria-label={label}
				data-slid={slid ? "true" : "false"}
				style={{
					transitionDuration: `${open ? ENTER_MS : EXIT_MS}ms`,
					transform: slid ? "translate3d(0, 0, 0)" : `translate3d(calc(100% + ${CLEARANCE_PX}px), 0, 0)`,
				}}
			>
				{children}
			</div>
		</div>,
		document.getElementById("root") ?? document.body,
	);
}

/**
 * Open/closing state for the sheet.
 *
 * One phase value rather than an `open` + `closing` pair: the pair let a
 * dismissal set both at once and the bell's toggle read a tap as "still open,
 * open it again", which reopened a sheet the user had just dismissed.
 */
export function useNotificationSheet(): {
	open: boolean;
	closing: boolean;
	toggle(): void;
	close(): void;
} {
	const [phase, setPhase] = useState<NotificationSheetPhase>("closed");
	const phaseRef = useRef(phase);
	phaseRef.current = phase;
	const close = (): void => {
		if (phaseRef.current !== "open") return;
		phaseRef.current = "closing";
		setPhase("closing");
	};
	const toggle = (): void => {
		if (phaseRef.current === "closed") {
			phaseRef.current = "open";
			setPhase("open");
			return;
		}
		close();
	};
	useEffect(() => {
		if (phase !== "closing") return;
		const timer = window.setTimeout(() => {
			phaseRef.current = "closed";
			setPhase("closed");
		}, CLOSE_BACKSTOP_MS);
		return () => window.clearTimeout(timer);
	}, [phase]);
	return { open: phase === "open", closing: phase === "closing", toggle, close };
}

/** The sheet's title card, shared by the notification centre. */
export function NotificationSheetHead({ title, actions }: { title: string; actions?: ReactNode }): ReactNode {
	return (
		<header className="gui-notification-head gui-liquid-glass">
			<strong>{title}</strong>
			{actions && <div className="gui-notification-head-actions">{actions}</div>}
		</header>
	);
}

/** The sheet's footer card: one right-aligned link. */
export function NotificationSheetFoot({ label, onClick }: { label: string; onClick(): void }): ReactNode {
	return (
		<footer className="gui-notification-foot gui-liquid-glass">
			<button type="button" className="gui-notification-inbox-link" onClick={onClick}>
				{label}
				<Icon name="arrow-right-s" className="h-3 w-3" />
			</button>
		</footer>
	);
}

/** The localized sheet label, so the caller does not import `t` twice. */
export function notificationSheetLabel(): string {
	return t("shell.notifications");
}
