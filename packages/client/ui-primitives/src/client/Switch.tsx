import type { ReactNode, PointerEvent as ReactPointerEvent } from "react";
import { useRef, useState } from "react";

/**
 * The one settings switch (`gui-toggle`): a native `button[role="switch"]`
 * (Space/Enter toggle it for free) that also DRAGS like the ladders —
 * press and move, the knob follows the pointer fractionally with no
 * transition lag, and the release commits the side the knob rests on.
 * A press without travel is an ordinary click/toggle. Nothing is written
 * during the gesture; `onChange` fires once, on release or on click.
 *
 * Geometry comes from the DOM at drag start (track rect minus knob rect
 * minus the 2px insets the CSS owns), so the default (36×20/16) and small
 * (26×15/11) sizes share this one implementation. Styling lives with the
 * rest of the settings controls in `gui-settings.css` (.gui-toggle*),
 * which this component's classes preserve verbatim.
 */
export function Switch({
	checked,
	onChange,
	disabled = false,
	ariaLabel,
	size = "default",
	className,
	title,
	stopPropagation = false,
	dataAttrs,
}: {
	checked: boolean;
	onChange(next: boolean): void;
	disabled?: boolean;
	ariaLabel?: string;
	size?: "default" | "sm";
	className?: string;
	title?: string;
	/** For switches nested inside a clickable row: swallow the click so
	 *  the row's own select does not also fire. */
	stopPropagation?: boolean;
	/** data-* attributes for probes/tests that address the switch. */
	dataAttrs?: Record<string, string>;
}): ReactNode {
	const trackRef = useRef<HTMLButtonElement | null>(null);
	const knobRef = useRef<HTMLSpanElement | null>(null);
	const dragRef = useRef<{
		pointerId: number;
		startX: number;
		startFrac: number;
		travelPx: number;
		active: boolean;
	} | null>(null);
	const suppressClickRef = useRef(false);
	// Fractional knob position (0..1) while a drag is live; null = rest.
	// Travel rides along so the knob's inline offset never re-measures.
	const [dragState, setDragState] = useState<{ frac: number; travelPx: number } | null>(null);

	// The up handler recomputes from the event's own position rather than
	// the last rendered fraction, which can lag a fast final move.
	const onPointerUp = (event: ReactPointerEvent<HTMLButtonElement>): void => {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== event.pointerId) return;
		dragRef.current = null;
		setDragState(null);
		if (!drag.active) return;
		suppressClickRef.current = true;
		if (disabled) return;
		const frac = Math.min(1, Math.max(0, drag.startFrac + (event.clientX - drag.startX) / drag.travelPx));
		const next = frac >= 0.5;
		if (next !== checked) onChange(next);
	};

	const cancelDrag = (): void => {
		if (!dragRef.current) return;
		dragRef.current = null;
		setDragState(null);
	};

	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={ariaLabel}
			title={title}
			disabled={disabled}
			ref={trackRef}
			{...dataAttrs}
			className={`gui-toggle${size === "sm" ? " gui-toggle--sm" : ""}${checked ? " gui-toggle--on" : ""}${dragState !== null ? " gui-toggle--dragging" : ""}${className ? ` ${className}` : ""}`}
			onClick={event => {
				if (stopPropagation) event.stopPropagation();
				if (suppressClickRef.current) {
					suppressClickRef.current = false;
					return;
				}
				if (!disabled) onChange(!checked);
			}}
			onPointerDown={event => {
				if (disabled || event.button !== 0) return;
				const track = trackRef.current?.getBoundingClientRect();
				const knob = knobRef.current?.getBoundingClientRect();
				if (!track || !knob || track.width <= 0) return;
				const travelPx = track.width - knob.width - 4;
				if (travelPx <= 0) return;
				try {
					event.currentTarget.setPointerCapture?.(event.pointerId);
				} catch {
					/* capture is best-effort; a plain click still toggles */
				}
				dragRef.current = {
					pointerId: event.pointerId,
					startX: event.clientX,
					startFrac: checked ? 1 : 0,
					travelPx,
					active: false,
				};
			}}
			onPointerMove={event => {
				const drag = dragRef.current;
				if (!drag || drag.pointerId !== event.pointerId || disabled) return;
				if (!drag.active && Math.abs(event.clientX - drag.startX) <= 3) return;
				drag.active = true;
				setDragState({
					frac: Math.min(1, Math.max(0, drag.startFrac + (event.clientX - drag.startX) / drag.travelPx)),
					travelPx: drag.travelPx,
				});
			}}
			onPointerUp={onPointerUp}
			onPointerCancel={cancelDrag}
			onLostPointerCapture={cancelDrag}
		>
			<span
				className="gui-toggle-knob"
				ref={knobRef}
				style={
					dragState !== null ? { transform: `translateX(${dragState.frac * dragState.travelPx}px)` } : undefined
				}
			/>
		</button>
	);
}
