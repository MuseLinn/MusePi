import { hapticSemantic } from "./haptics";

export interface ThresholdHapticOptions {
	/** Value at which the upward crossing fires the haptic cue. */
	readonly threshold: number;
	/** Distance below `threshold` required to re-arm after firing. Defaults to 8. */
	readonly hysteresis?: number;
	/** Tactile callback invoked once per upward crossing. Defaults to `hapticSemantic("tick")`. */
	readonly fire?: () => void;
}

export interface ThresholdHaptic {
	/** Feed the latest gesture value; returns `true` only on the upward crossing frame. */
	update(value: number): boolean;
	/** Disarm / reset crossing state (call on gesture start, end, or cancel). */
	reset(): void;
}

/**
 * Latching threshold haptic with hysteresis.
 *
 * Fires once when `value` rises to `>= threshold`. Jitter between
 * `threshold - hysteresis` and `threshold` stays latched so the motor never
 * buzzes repeatedly on a finger hovering near the detent.
 */
export function createThresholdHaptic(options: ThresholdHapticOptions): ThresholdHaptic {
	const { threshold, hysteresis = 8, fire = () => hapticSemantic("tick") } = options;
	const rearmAt = threshold - Math.max(0, hysteresis);
	let crossed = false;
	return {
		update(value: number): boolean {
			if (!crossed && value >= threshold) {
				crossed = true;
				fire();
				return true;
			}
			if (crossed && value <= rearmAt) {
				crossed = false;
			}
			return false;
		},
		reset(): void {
			crossed = false;
		},
	};
}
