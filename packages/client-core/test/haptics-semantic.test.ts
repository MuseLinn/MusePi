import { afterAll, afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type HapticKind, haptic, hapticSemantic, SEMANTIC_HAPTIC_FALLBACKS } from "../src/lib/haptics";

GlobalRegistrator.register();

const originalMatchMedia = window.matchMedia;
const originalVibrate = navigator.vibrate;

function setReducedMotion(reduce: boolean): void {
	Object.defineProperty(window, "matchMedia", {
		configurable: true,
		writable: true,
		value: (query: string) => ({
			matches: query.includes("prefers-reduced-motion: reduce") ? reduce : false,
			media: query,
			onchange: null,
			addListener: () => {},
			removeListener: () => {},
			addEventListener: () => {},
			removeEventListener: () => {},
			dispatchEvent: () => false,
		}),
	});
}

function installVibrateSpy(calls: Array<number | number[]>): void {
	Object.defineProperty(navigator, "vibrate", {
		configurable: true,
		writable: true,
		value: (pattern: number | number[]) => {
			calls.push(Array.isArray(pattern) ? [...pattern] : pattern);
			return true;
		},
	});
}

afterEach(() => {
	Object.defineProperty(window, "matchMedia", {
		configurable: true,
		writable: true,
		value: originalMatchMedia,
	});
	Object.defineProperty(navigator, "vibrate", {
		configurable: true,
		writable: true,
		value: originalVibrate,
	});
	delete (window as unknown as { harmonyNative?: unknown }).harmonyNative;
	delete (window as unknown as { Capacitor?: unknown }).Capacitor;
});

afterAll(() => {
	GlobalRegistrator.unregister();
});

describe("hapticSemantic priority routing", () => {
	it("no-ops across all layers when prefers-reduced-motion is enabled", () => {
		setReducedMotion(true);
		const harmonyCalls: string[] = [];
		const capCalls: string[] = [];
		const vibrateCalls: Array<number | number[]> = [];
		installVibrateSpy(vibrateCalls);

		(window as unknown as { harmonyNative?: { haptic: (k: HapticKind) => void } }).harmonyNative = {
			haptic: kind => harmonyCalls.push(kind),
		};
		(
			window as unknown as {
				Capacitor?: { Plugins?: { MuseHaptics?: { trigger: (o: { kind: HapticKind }) => void } } };
			}
		).Capacitor = {
			Plugins: { MuseHaptics: { trigger: ({ kind }) => capCalls.push(kind) } },
		};

		hapticSemantic("confirm");
		haptic(12);

		expect(harmonyCalls).toEqual([]);
		expect(capCalls).toEqual([]);
		expect(vibrateCalls).toEqual([]);
	});

	it("prefers window.harmonyNative.haptic(kind) ahead of Capacitor and navigator.vibrate", () => {
		setReducedMotion(false);
		const harmonyCalls: string[] = [];
		const capCalls: string[] = [];
		const vibrateCalls: Array<number | number[]> = [];
		installVibrateSpy(vibrateCalls);

		(window as unknown as { harmonyNative?: { haptic: (k: HapticKind) => void } }).harmonyNative = {
			haptic: kind => harmonyCalls.push(kind),
		};
		(
			window as unknown as {
				Capacitor?: { Plugins?: { MuseHaptics?: { trigger: (o: { kind: HapticKind }) => void } } };
			}
		).Capacitor = {
			Plugins: { MuseHaptics: { trigger: ({ kind }) => capCalls.push(kind) } },
		};

		hapticSemantic("select");
		hapticSemantic("tick");

		expect(harmonyCalls).toEqual(["select", "tick"]);
		expect(capCalls).toEqual([]);
		expect(vibrateCalls).toEqual([]);
	});

	it("dispatches to Android Capacitor MuseHaptics plugin via Plugins registry or nativePromise", () => {
		setReducedMotion(false);
		const pluginCalls: Array<{ kind: HapticKind }> = [];
		const vibrateCalls: Array<number | number[]> = [];
		installVibrateSpy(vibrateCalls);

		(
			window as unknown as {
				Capacitor?: { Plugins?: { MuseHaptics?: { trigger: (o: { kind: HapticKind }) => Promise<void> } } };
			}
		).Capacitor = {
			Plugins: {
				MuseHaptics: {
					trigger: async options => {
						pluginCalls.push(options);
					},
				},
			},
		};

		hapticSemantic("tap");
		hapticSemantic("confirm");
		expect(pluginCalls).toEqual([{ kind: "tap" }, { kind: "confirm" }]);
		expect(vibrateCalls).toEqual([]);

		// Also verify the Android nativePromise path when Plugins proxy is absent.
		const nativePromiseCalls: Array<{ plugin: string; method: string; options?: Record<string, unknown> }> = [];
		(
			window as unknown as {
				Capacitor?: {
					isNativePlatform: () => boolean;
					nativePromise: (p: string, m: string, o?: Record<string, unknown>) => Promise<void>;
				};
			}
		).Capacitor = {
			isNativePlatform: () => true,
			nativePromise: async (plugin, method, options) => {
				nativePromiseCalls.push({ plugin, method, options });
			},
		};

		hapticSemantic("warning");
		hapticSemantic("error");
		expect(nativePromiseCalls).toEqual([
			{ plugin: "MuseHaptics", method: "trigger", options: { kind: "warning" } },
			{ plugin: "MuseHaptics", method: "trigger", options: { kind: "error" } },
		]);
		expect(vibrateCalls).toEqual([]);
	});

	it("falls back to distinct crisp navigator.vibrate patterns for every semantic kind", () => {
		setReducedMotion(false);
		const vibrateCalls: Array<number | number[]> = [];
		installVibrateSpy(vibrateCalls);

		const kinds: readonly HapticKind[] = [
			"tick",
			"tap",
			"select",
			"toggle",
			"impact",
			"confirm",
			"success",
			"warning",
			"error",
		];
		for (const kind of kinds) {
			hapticSemantic(kind);
		}

		expect(vibrateCalls).toEqual(
			kinds.map((kind): number | number[] => {
				const expected = SEMANTIC_HAPTIC_FALLBACKS[kind];
				return typeof expected === "number" ? expected : [...expected];
			}),
		);
		expect(SEMANTIC_HAPTIC_FALLBACKS.tick).toBe(6);
		expect(SEMANTIC_HAPTIC_FALLBACKS.tap).toBe(10);
		expect(SEMANTIC_HAPTIC_FALLBACKS.select).toBe(12);
		expect(SEMANTIC_HAPTIC_FALLBACKS.confirm).toEqual([10, 24, 14]);
		expect(SEMANTIC_HAPTIC_FALLBACKS.error).toEqual([18, 30, 24]);
	});

	it("keeps legacy haptic(pattern) backward compatible with HarmonyOS vibrate and navigator.vibrate", () => {
		setReducedMotion(false);
		const harmonyMs: number[] = [];
		const vibrateCalls: Array<number | number[]> = [];
		installVibrateSpy(vibrateCalls);

		(window as unknown as { harmonyNative?: { vibrate: (ms: number) => void } }).harmonyNative = {
			vibrate: ms => harmonyMs.push(ms),
		};
		haptic([12, 30, 18]);
		expect(harmonyMs).toEqual([30]);
		expect(vibrateCalls).toEqual([]);

		delete (window as unknown as { harmonyNative?: unknown }).harmonyNative;
		haptic(10);
		haptic([15, 25, 15]);
		expect(vibrateCalls).toEqual([10, [15, 25, 15]]);
	});
});

describe("Android HapticsPlugin native registration contract", () => {
	it("registers HapticsPlugin in MainActivity and maps semantic kinds to API-safe HapticFeedbackConstants", () => {
		const javaDir = path.resolve(import.meta.dir, "../../../apps/mobile/android/app/src/main/java/com/musepi/mobile");
		const pluginSrc = fs.readFileSync(path.join(javaDir, "HapticsPlugin.java"), "utf8");
		const mainSrc = fs.readFileSync(path.join(javaDir, "MainActivity.java"), "utf8");

		expect(mainSrc).toContain("registerPlugin(HapticsPlugin.class);");
		expect(pluginSrc).toContain('@CapacitorPlugin(name = "MuseHaptics")');
		expect(pluginSrc).toContain("public void trigger(PluginCall call)");
		expect(pluginSrc).toContain("runOnUiThread");
		expect(pluginSrc).toContain("performHapticFeedback(feedbackConstant)");
		expect(pluginSrc).toContain("HapticFeedbackConstants.CONTEXT_CLICK");
		expect(pluginSrc).toContain("HapticFeedbackConstants.SEGMENT_TICK");
		expect(pluginSrc).toContain("HapticFeedbackConstants.TOGGLE_ON");
		expect(pluginSrc).toContain("HapticFeedbackConstants.CONFIRM");
		expect(pluginSrc).toContain("HapticFeedbackConstants.REJECT");
		expect(pluginSrc).toContain("HapticFeedbackConstants.GESTURE_START");
	});
});
