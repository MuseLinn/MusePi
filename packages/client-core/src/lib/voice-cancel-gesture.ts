import { createThresholdHaptic } from "./haptic-moments";

/** Upward touch drag distance (CSS px) required to arm voice recording cancel. */
export const VOICE_CANCEL_THRESHOLD_PX = 56;
/** Hysteresis band (CSS px) below threshold before cancel disarms. */
export const VOICE_CANCEL_HYSTERESIS_PX = 8;

export interface VoiceCancelState {
	readonly active: boolean;
	readonly armed: boolean;
	readonly progress: number;
	readonly crossed: boolean;
}

export interface VoiceCancelTracker {
	start(y: number): void;
	move(y: number): VoiceCancelState;
	end(): { readonly shouldCancel: boolean };
	cancel(): void;
}

/**
 * Map a vertical pointer delta (`dy = currentY - startY`) into `[0, 1]` cancel
 * progress. Downward drags clamp to `0`; upward drags at or beyond
 * `VOICE_CANCEL_THRESHOLD_PX` clamp to `1`.
 */
export function voiceCancelProgress(dy: number): number {
	const up = Math.max(0, -dy);
	return Math.min(1, up / VOICE_CANCEL_THRESHOLD_PX);
}

/**
 * Latching swipe-up-to-cancel gesture tracker for voice recording.
 *
 * Reuses `createThresholdHaptic` so the tactile detent fires once per upward
 * crossing of `VOICE_CANCEL_THRESHOLD_PX` and stays armed until the pointer
 * drops below `VOICE_CANCEL_THRESHOLD_PX - VOICE_CANCEL_HYSTERESIS_PX`.
 */
export function createVoiceCancelTracker(onDetent?: () => void): VoiceCancelTracker {
	const rearmAt = VOICE_CANCEL_THRESHOLD_PX - VOICE_CANCEL_HYSTERESIS_PX;
	const detent = createThresholdHaptic({
		threshold: VOICE_CANCEL_THRESHOLD_PX,
		hysteresis: VOICE_CANCEL_HYSTERESIS_PX,
		fire: onDetent,
	});
	let active = false;
	let startY = 0;
	let armed = false;

	const reset = (): void => {
		active = false;
		startY = 0;
		armed = false;
		detent.reset();
	};

	return {
		start(y: number): void {
			reset();
			active = true;
			startY = y;
		},
		move(y: number): VoiceCancelState {
			if (!active) {
				return { active: false, armed: false, progress: 0, crossed: false };
			}
			const dy = y - startY;
			const up = Math.max(0, -dy);
			const crossed = detent.update(up);
			if (crossed) {
				armed = true;
			} else if (armed && up <= rearmAt) {
				armed = false;
			}
			return {
				active: true,
				armed,
				progress: voiceCancelProgress(dy),
				crossed,
			};
		},
		end(): { readonly shouldCancel: boolean } {
			const shouldCancel = active && armed;
			reset();
			return { shouldCancel };
		},
		cancel(): void {
			reset();
		},
	};
}
