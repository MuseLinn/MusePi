import { t } from "@musepi/client-core";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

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
	detail = false,
}: {
	open: boolean;
	closing: boolean;
	onClose(): void;
	children: ReactNode;
	label: string;
	/** A note is open: the sheet claims the extra column the detail needs, so
	 *  the list stays beside it instead of being pushed under it. */
	detail?: boolean;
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
			data-detail={detail ? "open" : undefined}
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
	const [phase, setPhase] = useState<"closed" | "open" | "closing">("closed");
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
		// Finish the phase when the exit TRANSITION ends, not after the backstop:
		// the panel is mounted for the whole `closing` phase, so waiting for the
		// 1s rescue left a dismissed sheet on screen four times too long — it
		// read as "the bell does not close".
		const timer = window.setTimeout(() => {
			phaseRef.current = "closed";
			setPhase("closed");
		}, EXIT_MS);
		// Still keep the rescue: a transition that never fires must not leave a
		// sheet that the bell can no longer toggle.
		const backstop = window.setTimeout(() => {
			phaseRef.current = "closed";
			setPhase("closed");
		}, CLOSE_BACKSTOP_MS);
		return () => {
			window.clearTimeout(timer);
			window.clearTimeout(backstop);
		};
	}, [phase]);
	return { open: phase === "open", closing: phase === "closing", toggle, close };
}

/** The sheet's head card: title row, search, and the inbox entry. */
export function NotificationSheetHead({ children }: { children: ReactNode }): ReactNode {
	return <header className="gui-notification-head gui-liquid-glass">{children}</header>;
}

/** The localized sheet label, so the caller does not import `t` twice. */
export function notificationSheetLabel(): string {
	return t("shell.notifications");
}
