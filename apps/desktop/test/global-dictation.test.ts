import { describe, expect, test } from "bun:test";
import { DictationTriggerMachine } from "../electron/dictation-trigger.cjs";
import {
	GlobalDictation,
	hasSidedModifierAccelerator,
	isModifierOnlyAccelerator,
	MAX_SECONDS,
	MIN_SAMPLES,
	normalizeDictationAccelerator,
	quantizeSamples,
	requiresNativeMonitor,
	rms,
	SAMPLE_RATE,
} from "../electron/global-dictation.cjs";

describe("global dictation audio", () => {
	test("records in the format voice.frontendStreamAudio expects", () => {
		expect(SAMPLE_RATE).toBe(16_000);
		expect(MIN_SAMPLES).toBe(8_000);
		expect(MAX_SECONDS).toBe(600);
	});

	test("quantises float samples to three decimals for the wire", () => {
		const out = quantizeSamples(new Float32Array([0.123456, -0.98765, 1, 0]));
		expect(out).toEqual([0.123, -0.988, 1, 0]);
	});

	test("rms reports silence, a bounded level and a usable curve", () => {
		expect(rms(new Float32Array(0))).toBe(0);
		expect(rms(new Float32Array([0, 0, 0]))).toBe(0);
		const quiet = rms(new Float32Array([0.05, 0.05]));
		const loud = rms(new Float32Array([0.5, 0.5]));
		expect(quiet).toBeGreaterThan(0);
		expect(loud).toBeGreaterThan(quiet);
		expect(rms(new Float32Array([1, 1]))).toBeLessThanOrEqual(1);
	});
});

describe("global dictation shortcut classification and normalization", () => {
	test("repairs legacy trailing-space Spacebar accelerators and blanks", () => {
		expect(normalizeDictationAccelerator("CommandOrControl+Alt+ ")).toBe("CommandOrControl+Alt+Space");
		expect(normalizeDictationAccelerator("CommandOrControl+Alt+Space")).toBe("CommandOrControl+Alt+Space");
		expect(normalizeDictationAccelerator("Control+ +K")).toBe("Control+K");
		expect(normalizeDictationAccelerator("   ")).toBe("CommandOrControl+Alt+Space");
		expect(normalizeDictationAccelerator(undefined)).toBe("CommandOrControl+Alt+Space");
	});

	test("detects modifier-only and sided-modifier chords that require the native monitor", () => {
		expect(isModifierOnlyAccelerator("Alt")).toBe(true);
		expect(isModifierOnlyAccelerator("LeftAlt")).toBe(true);
		expect(isModifierOnlyAccelerator("Control+Alt")).toBe(true);
		expect(isModifierOnlyAccelerator("CommandOrControl+Alt+Space")).toBe(false);
		expect(isModifierOnlyAccelerator("F8")).toBe(false);

		expect(hasSidedModifierAccelerator("LeftAlt")).toBe(true);
		expect(hasSidedModifierAccelerator("RightControl+K")).toBe(true);
		expect(hasSidedModifierAccelerator("Alt")).toBe(false);
		expect(hasSidedModifierAccelerator("CommandOrControl+Alt+Space")).toBe(false);

		expect(requiresNativeMonitor("CommandOrControl+Alt+Space", "toggle")).toBe(false);
		expect(requiresNativeMonitor("CommandOrControl+Alt+Space", "hold")).toBe(true);
		expect(requiresNativeMonitor("Alt", "toggle")).toBe(true);
		expect(requiresNativeMonitor("LeftAlt", "toggle")).toBe(true);
		expect(requiresNativeMonitor("RightControl+K", "toggle")).toBe(true);
	});

	test("routes modifier-only toggle mode through native monitor and handles cancel silently", async () => {
		const registrations: string[] = [];
		const monitors: {
			accelerator: string;
			callback: (err: Error | null, event: "press" | "release" | "cancel") => void;
			close: () => void;
		}[] = [];
		const dictation = new GlobalDictation({
			app: {},
			BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
			globalShortcut: {
				register: (acc: string) => {
					registrations.push(acc);
					return true;
				},
				unregister: () => {},
			},
			screen: {},
			clipboard: {},
			shell: {},
			path: {},
			request: async (method: string) => {
				if (method === "settings.get") {
					return {
						"dictation.globalEnabled": true,
						"dictation.globalShortcut": "LeftAlt",
						"dictation.globalTrigger": "toggle",
					};
				}
				return {};
			},
			subscribe: () => {},
			ensureDaemon: async () => true,
			log: () => {},
			createKeyMonitor: (
				accelerator: string,
				callback: (err: Error | null, event: "press" | "release" | "cancel") => void,
			) => {
				const monitor = { accelerator, callback, close: () => {} };
				monitors.push(monitor);
				return monitor;
			},
		});
		let toggles = 0;
		let cancels = 0;
		dictation.toggle = async () => {
			toggles += 1;
		};
		dictation.cancel = () => {
			cancels += 1;
		};

		await dictation.syncSettings();
		expect(registrations).toHaveLength(0);
		expect(monitors).toHaveLength(1);
		expect(monitors[0]!.accelerator).toBe("LeftAlt");
		expect(dictation.registered).toBe(true);

		// Clean tap toggles once.
		monitors[0]!.callback(null, "press");
		monitors[0]!.callback(null, "release");
		await Bun.sleep(10);
		expect(toggles).toBe(1);

		// Cancelled tap (Alt+Tab) does not toggle.
		monitors[0]!.callback(null, "press");
		monitors[0]!.callback(null, "cancel");
		monitors[0]!.callback(null, "release");
		await Bun.sleep(10);
		expect(toggles).toBe(1);
		expect(cancels).toBe(0);

		// In hold mode, cancel aborts active hold silently.
		dictation.trigger = "hold";
		dictation.triggerMachine = new DictationTriggerMachine("hold");
		dictation.begin = async () => {};
		dictation.show = () => {};
		dictation.hideHud = () => {};
		monitors[0]!.callback(null, "press");
		await Bun.sleep(10);
		monitors[0]!.callback(null, "cancel");
		await Bun.sleep(10);
		expect(cancels).toBe(1);
		dictation.dispose();
	});
});
