/**
 * Tactile feedback for key interactions in mobile shells and browsers.
 *
 * Semantic feedback (`hapticSemantic`) prefers native OS waveforms:
 *   1. HarmonyOS `window.harmonyNative.haptic(kind)` (preset SensorServiceKit)
 *   2. Android Capacitor `MuseHaptics.trigger({ kind })` (HapticFeedbackConstants)
 *   3. Crisp per-kind `navigator.vibrate()` pulse/pattern fallback
 *
 * Reduced-motion users skip all tactile pulses silently. All calls are
 * best-effort — no permission prompt, no error surfaced.
 */

export type HapticKind = "tap" | "select" | "toggle" | "tick" | "confirm" | "success" | "warning" | "error" | "impact";

/** Distinct web fallback vibration pulses/patterns (ms) per semantic kind. */
export const SEMANTIC_HAPTIC_FALLBACKS: Readonly<Record<HapticKind, number | readonly number[]>> = {
	tick: 6,
	tap: 10,
	toggle: 10,
	select: 12,
	impact: 14,
	confirm: [10, 24, 14],
	success: [10, 22, 16],
	warning: [14, 28, 16],
	error: [18, 30, 24],
};

interface HarmonyHapticsBridge {
	haptic?: (kind: HapticKind) => void;
	vibrate?: (ms: number) => void;
}

interface CapacitorHapticsBridge {
	isNativePlatform?: () => boolean;
	nativePromise?: <T = unknown>(
		pluginName: string,
		methodName: string,
		options?: Record<string, unknown>,
	) => Promise<T>;
	Plugins?: {
		MuseHaptics?: {
			trigger?: (options: { kind: HapticKind }) => Promise<void> | void;
		};
	};
}

/** Reduced-motion opt-out (vibration is a physical sensation, not motion,
 *  but the conservative choice matches the mobile design doc principle of
 *  "skip all non-essential sensory feedback when prefers-reduced-motion"). */
function prefersReducedMotion(): boolean {
	try {
		return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	} catch {
		return false;
	}
}

function readHarmonyBridge(): HarmonyHapticsBridge | undefined {
	if (typeof window === "undefined") return undefined;
	return (window as unknown as { harmonyNative?: HarmonyHapticsBridge }).harmonyNative;
}

function readCapacitorBridge(): CapacitorHapticsBridge | undefined {
	if (typeof window === "undefined") return undefined;
	return (window as unknown as { Capacitor?: CapacitorHapticsBridge }).Capacitor;
}

/**
 * Trigger fine-grained semantic tactile feedback.
 * Priority: HarmonyOS native haptic -> Android Capacitor `MuseHaptics` ->
 * crisp `navigator.vibrate()` fallback. No-ops under `prefers-reduced-motion`.
 */
export function hapticSemantic(kind: HapticKind): void {
	if (prefersReducedMotion()) return;
	try {
		const harmony = readHarmonyBridge();
		if (typeof harmony?.haptic === "function") {
			harmony.haptic(kind);
			return;
		}

		const cap = readCapacitorBridge();
		const pluginTrigger = cap?.Plugins?.MuseHaptics?.trigger;
		if (typeof pluginTrigger === "function") {
			void Promise.resolve(pluginTrigger({ kind })).catch(() => {});
			return;
		}
		if (cap?.isNativePlatform?.() === true && typeof cap.nativePromise === "function") {
			void Promise.resolve(cap.nativePromise("MuseHaptics", "trigger", { kind })).catch(() => {});
			return;
		}

		if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
			const fallback = SEMANTIC_HAPTIC_FALLBACKS[kind] ?? SEMANTIC_HAPTIC_FALLBACKS.tap;
			navigator.vibrate(Array.isArray(fallback) ? [...fallback] : (fallback as number));
		}
	} catch {
		// API unavailable (iOS Safari, permission-blocked) — silent.
	}
}

/** Trigger a single vibration pulse or a pattern. Desktop web and
 *  reduced-motion no-op silently. Preserved for backward compatibility. */
export function haptic(pattern: number | readonly number[]): void {
	if (prefersReducedMotion()) return;
	try {
		// HarmonyOS shell rung first: ArkWeb exposes `navigator.vibrate`
		// but does not drive the system vibrator with it, while the native
		// bridge does. A pattern collapses to its ON segments' total.
		const harmony = readHarmonyBridge();
		if (typeof harmony?.vibrate === "function") {
			const ms: number = Array.isArray(pattern)
				? (pattern as readonly number[]).reduce((sum, v, i) => (i % 2 === 0 ? sum + v : sum), 0)
				: (pattern as number);
			harmony.vibrate(Math.min(500, Math.max(1, Math.round(ms))));
			return;
		}
		if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
			navigator.vibrate(pattern as number | number[]);
		}
	} catch {
		// API unavailable (iOS Safari, permission-blocked) — silent.
	}
}
