import type { PointerEvent as ReactPointerEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";

const HOLD_CHARGE_DELAY_MS = 120;
const HOLD_TRIGGER_MS = 460;
const HOLD_MOVE_TOLERANCE_PX = 6;

const INTERACTIVE_SELECTOR =
	'button, a, [role="button"], input[type="checkbox"], input[type="radio"], select, .gui-composer-ico, .gui-composer-chip, .gui-effect-preview-chip, .gui-effect-preview-send, kbd';

export interface ComposerVoiceHoldResult {
	/** True between charge delay (~120ms) and trigger (~520ms) while pointer stays still. */
	charging: boolean;
	handlers: {
		onPointerDown(event: ReactPointerEvent<HTMLElement>): void;
		onPointerMove(event: ReactPointerEvent<HTMLElement>): void;
		onPointerUp(): void;
		onPointerCancel(): void;
		onPointerLeave(): void;
	};
}

/**
 * Stationary long-press on a composer shell triggers voice input without
 * interfering with normal clicks, focus, or drag-to-select text.
 */
export function useComposerVoiceHold({
	enabled,
	onTrigger,
}: {
	enabled: boolean;
	onTrigger?: () => void;
}): ComposerVoiceHoldResult {
	const [charging, setCharging] = useState(false);
	const originRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);
	const chargeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const triggerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const onTriggerRef = useRef(onTrigger);
	onTriggerRef.current = onTrigger;

	const cancel = useCallback(() => {
		originRef.current = null;
		if (chargeTimerRef.current !== null) {
			clearTimeout(chargeTimerRef.current);
			chargeTimerRef.current = null;
		}
		if (triggerTimerRef.current !== null) {
			clearTimeout(triggerTimerRef.current);
			triggerTimerRef.current = null;
		}
		setCharging(false);
	}, []);

	useEffect(() => {
		if (!enabled) cancel();
	}, [enabled, cancel]);

	useEffect(() => {
		const onBlur = (): void => cancel();
		window.addEventListener("blur", onBlur);
		return () => {
			window.removeEventListener("blur", onBlur);
			cancel();
		};
	}, [cancel]);

	const onPointerDown = useCallback(
		(event: ReactPointerEvent<HTMLElement>) => {
			if (!enabled || !onTriggerRef.current) return;
			if (event.pointerType === "mouse" && event.button !== 0) return;
			const target = event.target as HTMLElement | null;
			if (target?.closest(INTERACTIVE_SELECTOR)) return;

			cancel();
			originRef.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };

			chargeTimerRef.current = setTimeout(() => {
				chargeTimerRef.current = null;
				if (originRef.current) setCharging(true);
			}, HOLD_CHARGE_DELAY_MS);

			triggerTimerRef.current = setTimeout(() => {
				triggerTimerRef.current = null;
				if (!originRef.current) return;
				originRef.current = null;
				setCharging(false);
				onTriggerRef.current?.();
			}, HOLD_TRIGGER_MS);
		},
		[enabled, cancel],
	);

	const onPointerMove = useCallback(
		(event: ReactPointerEvent<HTMLElement>) => {
			const origin = originRef.current;
			if (!origin || origin.pointerId !== event.pointerId) return;
			const dx = event.clientX - origin.x;
			const dy = event.clientY - origin.y;
			if (dx * dx + dy * dy > HOLD_MOVE_TOLERANCE_PX * HOLD_MOVE_TOLERANCE_PX) {
				cancel();
			}
		},
		[cancel],
	);

	return {
		charging,
		handlers: {
			onPointerDown,
			onPointerMove,
			onPointerUp: cancel,
			onPointerCancel: cancel,
			onPointerLeave: cancel,
		},
	};
}
