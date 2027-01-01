import { isTopModal, useModalFocus } from "@musepi/client-core";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HeightMorph } from "./HeightMorph";
import { useBackdropDismiss } from "./use-backdrop-dismiss";

/** Live DialogFrame count: while any modal is mounted the root carries
 *  `data-gui-modal-open`, and shell chrome that lives outside the modal
 *  layering (splitter grip pills, the sidebar fold toggle) hides under it
 *  instead of painting over the backdrop. Refcounted because stacked
 *  dialogs (a confirm over a dialog) share the one root attribute. */
let modalOpenCount = 0;

/**
 * Mark the root while a hand-rolled modal surface (onboarding primer,
 * global-pause scrim, announcement overlay — surfaces not built on
 * DialogFrame) is up, so the shared chrome-hiding rule applies to them
 * exactly as to DialogFrame modals: `[data-gui-modal-open]` hides the
 * sidebar fold toggle, splitter grips, and any already-shown tooltip.
 * Refcounted with DialogFrame's own marks on the same counter.
 */
export function useGuiModalOpen(active: boolean): void {
	useEffect(() => {
		if (!active) return;
		modalOpenCount++;
		document.documentElement.dataset.guiModalOpen = "true";
		return () => {
			modalOpenCount--;
			if (modalOpenCount <= 0) {
				modalOpenCount = 0;
				delete document.documentElement.dataset.guiModalOpen;
			}
		};
	}, [active]);
}

/**
 * Modal dialog shell with the same two-phase enter / closing exit the
 * floating menus use (Pop.tsx): the first frame paints at opacity 0 with no
 * animation class so the frosted backdrop composites before the fade starts
 * (no transparent→glassy flash), then `--entered` runs the scale/fade-in;
 * flipping `open` false keeps the dialog mounted through the exit animation
 * before unmounting.
 *
 * Host renders this unconditionally and drives it with `open` — do NOT
 * conditionally mount the dialog yourself or the exit animation is lost.
 */
export function DialogFrame({
	open,
	onClose,
	children,
	className,
	label,
	labelledBy,
	describedBy,
	morphKey,
}: {
	open: boolean;
	onClose(): void;
	children: ReactNode;
	className?: string;
	label: string;
	/** Optional id of the visible heading; when set it names the dialog
	 *  instead of aria-label (same text, tied to the on-screen title). */
	labelledBy?: string;
	/** Optional id of the description paragraph(s) under the heading. */
	describedBy?: string;
	/**
	 * Content identity for the size morph: when it changes, the dialog springs
	 * from its old height to the new one instead of jumping. Pass something
	 * that names the state being shown (a step, a connector id + its open
	 * panels). Omit when the dialog's height is fixed.
	 */
	morphKey?: unknown;
}): ReactNode {
	const [mounted, setMounted] = useState(open);
	const [phase, setPhase] = useState<"enter" | "open" | "closing">(open ? "enter" : "open");
	// Mount synchronously with the open flip (render-phase adjustment), not
	// in the effect below: a shared-surface transition captures its new
	// snapshot right after the update flushes, and a dialog that only
	// appears once passive effects run is absent from that snapshot — no
	// named destination, no pair, and the morph degrades to a plain
	// crossfade the eye reads as the dialog suddenly appearing.
	if (open && !mounted) {
		setMounted(true);
		setPhase("enter");
	}
	const rafRef = useRef<number | null>(null);
	const timerRef = useRef<Timer | null>(null);
	const dialogRef = useModalFocus<HTMLDivElement>(mounted);
	/**
	 * Opened by a shared-surface view transition: the browser already animated
	 * the geometry, so the dialog's own entrance must never start afterwards —
	 * a second animation on the same open would read as a flash.
	 *
	 * Initialised from the marker at MOUNT as well: a dialog that mounts
	 * already-open (a conditionally rendered panel) never hits the
	 * `open && !mounted` branch, ran its `pending → entered` phases inside the
	 * transition, and then replayed `--entered`'s entrance the moment the
	 * marker class left — the measured "appears, then flashes once" report.
	 */
	const entranceSuppressed = useRef(
		open && typeof document !== "undefined" && document.documentElement.classList.contains("gui-view-transition"),
	);
	// Re-arm on every render while open, not only when `mounted` flips: a
	// reopen inside the 180ms exit window is still `mounted` (phase still
	// "closing"), so the old `!mounted` gate missed it — the new snapshot
	// then captured the closing animation's transparent end frame and the
	// morph read as the dialog suddenly appearing.
	if (!open) {
		entranceSuppressed.current = false;
	} else if (typeof document !== "undefined" && document.documentElement.classList.contains("gui-view-transition")) {
		entranceSuppressed.current = true;
	}
	const onCloseRef = useRef(onClose);
	const phaseRef = useRef(phase);
	onCloseRef.current = onClose;
	phaseRef.current = phase;

	useGuiModalOpen(mounted);

	useEffect(() => {
		if (!mounted) return;
		const onKey = (e: KeyboardEvent): void => {
			const dialog = dialogRef.current;
			if (!dialog || !isTopModal(dialog) || e.key !== "Escape" || phaseRef.current === "closing") return;
			e.preventDefault();
			e.stopPropagation();
			onCloseRef.current();
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [mounted, dialogRef]);

	useEffect(() => {
		if (open) {
			setMounted(true);
			setPhase("enter");
			// Two rAF hops: first paints the transparent frame, second adds
			// the animation class — same pattern as useFloatingMenu. A timer
			// fallback covers throttled rAF (hidden/background tabs).
			const advance = (): void => {
				rafRef.current = requestAnimationFrame(() => {
					rafRef.current = requestAnimationFrame(() => setPhase("open"));
				});
			};
			advance();
			timerRef.current = setTimeout(() => {
				if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
				setPhase("open");
			}, 80);
			return () => {
				if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
				if (timerRef.current !== null) clearTimeout(timerRef.current);
			};
		}
		setPhase("closing");
		// Handed off to another surface inside a one-take: the browser already
		// owns the leaving snapshot. Running our own 180ms exit as well leaves a
		// fading copy of this dialog in the NEW snapshot, which reads as a flash
		// under the incoming one (detail → device sign-in).
		if (document.documentElement.classList.contains("gui-view-transition")) {
			setMounted(false);
			return;
		}
		const t = setTimeout(() => setMounted(false), 180);
		return () => clearTimeout(t);
	}, [open]);

	const backdropDismiss = useBackdropDismiss(onClose);
	if (!mounted) return null;

	const suppressed = entranceSuppressed.current;
	// Suppression outranks the phase classes: during a view transition the
	// snapshot must paint the dialog in full even if a stale "closing"
	// phase from a just-reopened exit is still on it.
	const backdropCls = `gui-dialog-backdrop${
		suppressed
			? " gui-dialog-backdrop--static"
			: phase === "closing"
				? " gui-dialog-backdrop--closing"
				: phase === "enter"
					? " gui-dialog-backdrop--pending"
					: " gui-dialog-backdrop--entered"
	}`;
	const dialogCls = `gui-dialog${className ? ` ${className}` : ""}${
		suppressed
			? " gui-dialog--static"
			: phase === "closing"
				? " gui-dialog--closing"
				: phase === "enter"
					? " gui-dialog--pending"
					: " gui-dialog--entered"
	}`;

	// Portal to document.body: a backdrop-filter ancestor (e.g. the
	// settings view) creates a containing block that hijacks position:fixed
	// — the dialog would be clipped/misplaced inside the panel instead of
	// covering the viewport (observed: API-key import dialog cut off).
	return createPortal(
		<div className={backdropCls} {...backdropDismiss}>
			<div
				ref={dialogRef}
				className={dialogCls}
				role="dialog"
				aria-modal="true"
				{...(labelledBy ? { "aria-labelledby": labelledBy } : { "aria-label": label })}
				{...(describedBy ? { "aria-describedby": describedBy } : {})}
				onClick={e => e.stopPropagation()}
			>
				<HeightMorph morphKey={morphKey ?? null} className="gui-dialog-morph" fade={!suppressed}>
					{children}
				</HeightMorph>
			</div>
		</div>,
		document.body,
	);
}
