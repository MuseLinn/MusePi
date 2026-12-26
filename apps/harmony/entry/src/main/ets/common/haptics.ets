import { vibrator } from '@kit.SensorServiceKit';
import { BusinessError } from '@kit.BasicServicesKit';

/**
 * Semantic tactile haptic feedback for HarmonyOS native controls and the
 * `harmonyNative.haptic(kind)` WebView bridge.
 *
 * Maps semantic interaction kinds to HarmonyOS preset vibration waveforms
 * (`haptic.effect.soft`, `haptic.effect.sharp`, `haptic.effect.hard`,
 * `haptic.clock.timer`, `haptic.notice.*`), verified via
 * `vibrator.isSupportEffect` with a cached lookup and a safe short
 * `type: 'time'` fallback on devices whose motor does not expose a preset.
 */
export type HapticKind =
	| 'tap'
	| 'select'
	| 'toggle'
	| 'tick'
	| 'confirm'
	| 'success'
	| 'warning'
	| 'error'
	| 'impact';

export interface HapticPresetSpec {
	kind: HapticKind;
	effectId: string;
	fallbackEffectId: string;
	intensity: number;
	fallbackMs: number;
	usage: vibrator.Usage;
}

const VALID_KINDS: string[] = [
	'tap',
	'select',
	'toggle',
	'tick',
	'confirm',
	'success',
	'warning',
	'error',
	'impact',
];

/** Pure preset resolver — exported so Bun contract tests can verify every mapping. */
export function resolveHapticPreset(rawKind: string): HapticPresetSpec {
	const normalized = typeof rawKind === 'string' ? rawKind.trim().toLowerCase() : 'tap';
	switch (normalized) {
		case 'select':
			return {
				kind: 'select',
				effectId: 'haptic.effect.sharp',
				fallbackEffectId: 'haptic.effect.soft',
				intensity: 80,
				fallbackMs: 12,
				usage: 'touch',
			};
		case 'toggle':
			return {
				kind: 'toggle',
				effectId: 'haptic.effect.soft',
				fallbackEffectId: 'haptic.effect.sharp',
				intensity: 85,
				fallbackMs: 14,
				usage: 'touch',
			};
		case 'tick':
			return {
				kind: 'tick',
				effectId: 'haptic.clock.timer',
				fallbackEffectId: 'haptic.effect.soft',
				intensity: 75,
				fallbackMs: 8,
				usage: 'touch',
			};
		case 'confirm':
			return {
				kind: 'confirm',
				effectId: 'haptic.effect.hard',
				fallbackEffectId: 'haptic.effect.sharp',
				intensity: 90,
				fallbackMs: 18,
				usage: 'touch',
			};
		case 'success':
			return {
				kind: 'success',
				effectId: 'haptic.notice.success',
				fallbackEffectId: 'haptic.effect.sharp',
				intensity: 90,
				fallbackMs: 20,
				usage: 'notification',
			};
		case 'warning':
			return {
				kind: 'warning',
				effectId: 'haptic.notice.warning',
				fallbackEffectId: 'haptic.effect.hard',
				intensity: 95,
				fallbackMs: 28,
				usage: 'notification',
			};
		case 'error':
			return {
				kind: 'error',
				effectId: 'haptic.notice.fail',
				fallbackEffectId: 'haptic.effect.hard',
				intensity: 100,
				fallbackMs: 36,
				usage: 'notification',
			};
		case 'impact':
			return {
				kind: 'impact',
				effectId: 'haptic.effect.hard',
				fallbackEffectId: 'haptic.effect.sharp',
				intensity: 100,
				fallbackMs: 24,
				usage: 'physicalFeedback',
			};
		case 'tap':
		default:
			return {
				kind: 'tap',
				effectId: 'haptic.effect.soft',
				fallbackEffectId: 'haptic.effect.sharp',
				intensity: 70,
				fallbackMs: 10,
				usage: 'touch',
			};
	}
}

export function isKnownHapticKind(kind: string): boolean {
	return VALID_KINDS.indexOf(kind.trim().toLowerCase()) >= 0;
}

const effectSupportCache: Map<string, boolean> = new Map<string, boolean>();

function startTimedFallback(durationMs: number, usage: vibrator.Usage): void {
	const duration = Math.min(500, Math.max(1, Math.round(durationMs)));
	try {
		vibrator.startVibration({ type: 'time', duration: duration }, { usage: usage })
			.catch((_e: BusinessError) => {
				// Best-effort tactile pulse; silent on devices without a motor.
			});
	} catch (_e) {
		// Ignore synchronous capability errors on motorless hardware.
	}
}

function startPresetOrFallback(spec: HapticPresetSpec, effectId: string): void {
	try {
		vibrator.startVibration(
			{
				type: 'preset',
				effectId: effectId,
				count: 1,
				intensity: spec.intensity,
			},
			{ usage: spec.usage },
		).catch((_e: BusinessError) => {
			startTimedFallback(spec.fallbackMs, spec.usage);
		});
	} catch (_e) {
		startTimedFallback(spec.fallbackMs, spec.usage);
	}
}

/**
 * Trigger a semantic preset haptic pulse.
 *
 * Uses cached `vibrator.isSupportEffect` queries so repeated taps fire
 * immediately without waiting on an extra IPC round-trip; falls back cleanly
 * to secondary preset or short timed pulse when unsupported.
 */
export function triggerHaptic(kind: string): void {
	const spec: HapticPresetSpec = resolveHapticPreset(kind);
	const cachedPrimary: boolean | undefined = effectSupportCache.get(spec.effectId);
	if (cachedPrimary === true) {
		startPresetOrFallback(spec, spec.effectId);
		return;
	}
	if (cachedPrimary === false) {
		const cachedSecondary: boolean | undefined = effectSupportCache.get(spec.fallbackEffectId);
		if (cachedSecondary === true) {
			startPresetOrFallback(spec, spec.fallbackEffectId);
		} else {
			startTimedFallback(spec.fallbackMs, spec.usage);
		}
		return;
	}
	try {
		vibrator.isSupportEffect(spec.effectId).then((supported: boolean) => {
			effectSupportCache.set(spec.effectId, supported);
			if (supported) {
				startPresetOrFallback(spec, spec.effectId);
				return;
			}
			vibrator.isSupportEffect(spec.fallbackEffectId).then((secondaryOk: boolean) => {
				effectSupportCache.set(spec.fallbackEffectId, secondaryOk);
				if (secondaryOk) {
					startPresetOrFallback(spec, spec.fallbackEffectId);
				} else {
					startTimedFallback(spec.fallbackMs, spec.usage);
				}
			}).catch((_e: BusinessError) => {
				effectSupportCache.set(spec.fallbackEffectId, false);
				startTimedFallback(spec.fallbackMs, spec.usage);
			});
		}).catch((_e: BusinessError) => {
			effectSupportCache.set(spec.effectId, false);
			startTimedFallback(spec.fallbackMs, spec.usage);
		});
	} catch (_e) {
		effectSupportCache.set(spec.effectId, false);
		startTimedFallback(spec.fallbackMs, spec.usage);
	}
}
