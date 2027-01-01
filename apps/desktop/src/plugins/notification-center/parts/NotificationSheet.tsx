import { t } from "@musepi/client-core";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/** Enter/exit timing. The enter is the slower one: it is the motion the user
 *  waits on, and a reversal mid-flight continues from where it is because the
 *  transform is a CSS transition rather than a keyframe pair. */
const ENTER_MS = 340;
const EXIT_MS = 220;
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
		// Park it again: `slid` is the only thing that moves the sheet, so leaving
		// it true kept a dismissing sheet at rest while the phase counted down —
		// the close had no motion at all.
		setSlid(false);
	}, [open]);

	useEffect(() => {
		if (!open || !mounted) return;
		// Commit the parked off-edge frame before starting the entrance transition.
		void panelRef.current?.offsetWidth;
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
		/**
		 * A press on the sheet's own background dismisses, exactly as KiroCrew
		 * does it, but ONLY when the gesture both began and ended there.
		 *
		 * The panel paints nothing — every readable element is its own card — so
		 * its box says nothing about what was pressed. The judgement is made on
		 * what the press landed on: a card, a control or the detail pane keeps
		 * the sheet; anything else inside it is background.
		 *
		 * Judged at `click` rather than `pointerdown` for three reasons that each
		 * showed up as a defect: at pointerdown the leaving sheet becomes
		 * pointer-transparent and the same tap's click lands on whatever sat
		 * beneath; a touch drag that starts between two cards to scroll produces
		 * no click at all; and a text selection drag across a card edges ends on
		 * the common ancestor, which is background.
		 */
		let pressedBackground = false;
		let releasedBackground = false;
		const isBackground = (target: Element): boolean =>
			!target.closest(
				'.gui-notification-item, .gui-notification-head, .gui-notification-foot, .gui-notification-detail, button, a, input, textarea, select, [role="button"]',
			);
		const backgroundOf = (target: Node | null): boolean => {
			if (!(target instanceof Element)) return false;
			if (!panelRef.current?.contains(target)) return false;
			return isBackground(target);
		};
		const onPointerDown = (event: PointerEvent): void => {
			const target = event.target as Node | null;
			if (!target) return;
			pressedBackground = backgroundOf(target);
			releasedBackground = false;
			if (panelRef.current?.contains(target)) return;
			// The bell toggles itself through its own click.
			if (target instanceof Element && target.closest(".gui-notification-trigger")) return;
			onClose();
		};
		const onPointerUp = (event: PointerEvent): void => {
			releasedBackground = backgroundOf(event.target as Node | null);
		};
		const onClick = (event: MouseEvent): void => {
			const gesture = pressedBackground && releasedBackground;
			pressedBackground = false;
			releasedBackground = false;
			if (!gesture) return;
			// A drag that swept up a text selection is intent, not a dismissal.
			if (!(window.getSelection()?.isCollapsed ?? true)) return;
			onClose();
		};
		document.addEventListener("keydown", onKey);
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("pointerup", onPointerUp);
		document.addEventListener("click", onClick);
		return () => {
			document.removeEventListener("keydown", onKey);
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("pointerup", onPointerUp);
			document.removeEventListener("click", onClick);
		};
	}, [open, onClose]);

	if (!mounted) return null;

	return createPortal(
		<div
			className="gui-notification-sheet-layer"
			data-phase={closing ? "closing" : "open"}
			data-entered={slid ? "true" : "false"}
			data-detail={detail ? "open" : undefined}
			aria-hidden={closing ? true : undefined}
		>
			{" "}
			{/* Column scrim: 2% dim plus a 2px blur, masked to nothing over the
			 * left 80px so the strip behind the cards separates from the page
			 * without drawing a hard edge.
			 *
			 * It is the PANEL'S SIBLING, not its child. A `backdrop-filter` layer
			 * samples what is painted behind it, and inside the panel the cards and
			 * the detail column are painted behind it — so making it a child blurred
			 * the very content it was meant to sit under (measured: the detail pane
			 * and every card went soft while the sheet was open). As a sibling it
			 * samples only the page, and it still fades on the panel's clock so the
			 * blur arrives and leaves with the cards rather than snapping on. */}
			<div
				className="gui-notification-sheet-scrim"
				aria-hidden="true"
				style={{ "--gui-sheet-ms": `${open ? ENTER_MS : EXIT_MS}ms` } as CSSProperties}
			>
				<div className="gui-notification-sheet-scrim-blur" />
			</div>
			<div
				ref={panelRef}
				className="gui-notification-sheet"
				role="dialog"
				aria-label={label}
				data-slid={slid ? "true" : "false"}
				style={
					{
						"--gui-sheet-ms": `${open ? ENTER_MS : EXIT_MS}ms`,
						"--gui-sheet-clearance": `${CLEARANCE_PX}px`,
					} as CSSProperties
				}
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
	/** Open it, whether it is closed or mid-close. A request to show a note is
	 *  not a toggle: pressing it twice must not hide the note it named. */
	show(): void;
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
	const show = (): void => {
		if (phaseRef.current === "open") return;
		phaseRef.current = "open";
		setPhase("open");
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
	return { open: phase === "open", closing: phase === "closing", toggle, show, close };
}

/** The sheet's head card: title row, search, and the inbox entry. */
export function NotificationSheetHead({ children }: { children: ReactNode }): ReactNode {
	return <header className="gui-notification-head gui-liquid-glass">{children}</header>;
}

/** The localized sheet label, so the caller does not import `t` twice. */
export function notificationSheetLabel(): string {
	return t("shell.notifications");
}
