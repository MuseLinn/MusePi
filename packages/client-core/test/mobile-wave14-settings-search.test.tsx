import { afterAll, afterEach, describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	isValidProviderModelId,
	MOBILE_SEARCH_MODEL_KEY,
	MobileSettings,
	parseDeterministicSettingsIntent,
	readMobileSearchModel,
	writeMobileSearchModel,
} from "../src/components/shell/MobileSettings";
import { getLocaleSnapshot, setLocale } from "../src/i18n/index.js";
import { readRequireAuthPref } from "../src/lib/biometric-auth";
import type { SessionClient } from "../src/lib/client";
import {
	getNativeSpeechCapabilities,
	speakNativeText,
	startNativeDictation,
	stopNativeSpeaking,
} from "../src/lib/native-speech";
import { setAccentPreference, setThemePreference } from "../src/lib/theme";
import { setFieldValue } from "./input-driver";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let mountedRoot: Root | null = null;

type MutableViewTransitionDoc = {
	startViewTransition?: (cb: () => void) => { finished: Promise<void> };
};

async function mountNode(node: React.ReactElement): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mountedRoot = root;
	await act(async () => {
		root.render(node);
		await Bun.sleep(15);
	});
	return host;
}

afterEach(async () => {
	if (mountedRoot) await act(async () => mountedRoot?.unmount());
	mountedRoot = null;
	localStorage.clear();
	document.body.innerHTML = "";
	document.documentElement.classList.remove("gui-motion-off", "gui-theme-transitioning");
	delete document.documentElement.dataset.themeTransition;
	delete (document as unknown as MutableViewTransitionDoc).startViewTransition;
	setLocale("en-US");
	delete window.Capacitor;
	delete window.harmonyNative;
	delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
	delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
	Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });
	vi.restoreAllMocks();
});

afterAll(() => {
	GlobalRegistrator.unregister();
});

describe("Wave-14 Stream 14D: Android NativeSpeechPlugin & native-speech.ts routing", () => {
	it("ships NativeSpeechPlugin.java using Android Framework APIs only and registers it in MainActivity.java", () => {
		const androidJava = path.resolve(
			import.meta.dir,
			"../../../apps/mobile/android/app/src/main/java/com/musepi/mobile",
		);
		const pluginSrc = fs.readFileSync(path.join(androidJava, "NativeSpeechPlugin.java"), "utf8");
		const mainSrc = fs.readFileSync(path.join(androidJava, "MainActivity.java"), "utf8");

		expect(pluginSrc).toContain('@CapacitorPlugin(\n\tname = "MuseNativeSpeech"');
		expect(pluginSrc).toContain("SpeechRecognizer.isRecognitionAvailable");
		expect(pluginSrc).toContain("RecognizerIntent.ACTION_RECOGNIZE_SPEECH");
		expect(pluginSrc).toContain("RecognizerIntent.EXTRA_PARTIAL_RESULTS");
		expect(pluginSrc).toContain('notifyListeners("speechPartial"');
		expect(pluginSrc).toContain('notifyListeners("speechFinal"');
		expect(pluginSrc).toContain("android.speech.tts.TextToSpeech");
		expect(pluginSrc).toContain("public void getCapabilities(");
		expect(pluginSrc).toContain("public void startDictation(");
		expect(pluginSrc).toContain("public void stopDictation(");
		expect(pluginSrc).toContain("public void speak(");
		expect(pluginSrc).toContain("public void stopSpeaking(");
		expect(mainSrc).toContain("registerPlugin(NativeSpeechPlugin.class);");
	});

	it("routes HarmonyOS harmonyNative -> Android MuseNativeSpeech -> Web Speech API in strict priority order", async () => {
		// 1. HarmonyOS wins when both HarmonyOS and Android are present.
		const harmonySpoken: Array<{ text: string; locale?: string; rate?: number; pitch?: number }> = [];
		let harmonyStopped = 0;
		(window as unknown as { harmonyNative?: Record<string, unknown> }).harmonyNative = {
			getSpeechCapabilities: () =>
				JSON.stringify({
					recognitionAvailable: true,
					synthesisAvailable: true,
					ttsStatus: "ready",
					voices: [{ id: "hm-zh", name: "Harmony Zh", locale: "zh-CN" }],
					locales: ["zh-CN"],
				}),
			startDictation: () => {},
			stopDictation: () => {
				harmonyStopped += 1;
			},
			speakText: (text: string, locale?: string, rate?: number, pitch?: number) => {
				harmonySpoken.push({ text, locale, rate, pitch });
			},
			stopSpeaking: () => {
				harmonyStopped += 1;
			},
		};
		(window as unknown as { Capacitor?: Record<string, unknown> }).Capacitor = {
			isNativePlatform: () => true,
			Plugins: {
				MuseNativeSpeech: {
					getCapabilities: async () => ({ recognitionAvailable: true, synthesisAvailable: true }),
				},
			},
		};

		const harmonyCaps = await getNativeSpeechCapabilities();
		expect(harmonyCaps.backend).toBe("harmony");
		expect(harmonyCaps.recognitionAvailable).toBe(true);
		expect(harmonyCaps.synthesisAvailable).toBe(true);
		expect(harmonyCaps.voices.length).toBe(1);

		const partials: string[] = [];
		const finals: string[] = [];
		const harmonyHandle = await startNativeDictation({
			locale: "zh-CN",
			onPartial: text => partials.push(text),
			onFinal: text => finals.push(text),
		});
		expect(harmonyHandle?.backend).toBe("harmony");
		(window as unknown as { __harmonySpeechPartial?: (t: string) => void }).__harmonySpeechPartial?.("打开深色");
		(window as unknown as { __harmonySpeechFinal?: (t: string) => void }).__harmonySpeechFinal?.("打开深色模式");
		expect(partials).toEqual(["打开深色"]);
		expect(finals).toEqual(["打开深色模式"]);

		const harmonySpeak = await speakNativeText({ text: "你好", locale: "zh-CN", rate: 1.2, pitch: 1.0 });
		expect(harmonySpeak.backend).toBe("harmony");
		expect(harmonySpeak.started).toBe(true);
		expect(harmonySpoken[0]?.text).toBe("你好");
		await stopNativeSpeaking();
		expect(harmonyStopped).toBeGreaterThanOrEqual(1);

		// 2. Remove HarmonyOS -> Android MuseNativeSpeech takes over.
		delete window.harmonyNative;
		const androidListeners = new Map<string, (payload: Record<string, unknown>) => void>();
		const androidCalls: string[] = [];
		(window as unknown as { Capacitor?: Record<string, unknown> }).Capacitor = {
			isNativePlatform: () => true,
			Plugins: {
				MuseNativeSpeech: {
					getCapabilities: async () => ({
						recognitionAvailable: true,
						synthesisAvailable: true,
						ttsStatus: "ready",
						voices: [{ id: "en-us-x-sfg-local", name: "English US", locale: "en-US", networkRequired: false }],
						locales: ["en-US"],
					}),
					addListener: async (eventName: string, cb: (payload: Record<string, unknown>) => void) => {
						androidListeners.set(eventName, cb);
						return { remove: async () => androidListeners.delete(eventName) };
					},
					startDictation: async ({ locale }: { locale?: string }) => {
						androidCalls.push(`start:${locale ?? ""}`);
						return { started: true, locale };
					},
					stopDictation: async () => {
						androidCalls.push("stopDictation");
						return { stopped: true };
					},
					speak: async ({ text }: { text: string }) => {
						androidCalls.push(`speak:${text}`);
						return { started: true, utteranceId: "utt-1" };
					},
					stopSpeaking: async () => {
						androidCalls.push("stopSpeaking");
						return { stopped: true };
					},
				},
			},
		};

		const androidCaps = await getNativeSpeechCapabilities();
		expect(androidCaps.backend).toBe("android");
		expect(androidCaps.voices[0]?.id).toBe("en-us-x-sfg-local");

		const androidPartials: string[] = [];
		const androidFinals: string[] = [];
		const androidHandle = await startNativeDictation({
			locale: "en-US",
			onPartial: text => androidPartials.push(text),
			onFinal: text => androidFinals.push(text),
		});
		expect(androidHandle?.backend).toBe("android");
		androidListeners.get("speechPartial")?.({ text: "hello" });
		androidListeners.get("speechFinal")?.({ text: "hello musepi" });
		expect(androidPartials).toEqual(["hello"]);
		expect(androidFinals).toEqual(["hello musepi"]);

		let ttsDone = false;
		const androidSpeak = await speakNativeText({
			text: "Hello Android",
			locale: "en-US",
			onEnd: () => {
				ttsDone = true;
			},
		});
		expect(androidSpeak.backend).toBe("android");
		expect(androidSpeak.started).toBe(true);
		androidListeners.get("speechTtsState")?.({ state: "done", utteranceId: "utt-1" });
		expect(ttsDone).toBe(true);
		await stopNativeSpeaking();
		expect(androidCalls).toContain("speak:Hello Android");
		expect(androidCalls).toContain("stopSpeaking");

		// 3. Remove Android Capacitor -> Web Speech API fallback activates.
		delete window.Capacitor;
		class MockWebRecognition {
			lang = "";
			continuous = false;
			interimResults = false;
			onresult:
				| ((event: {
						resultIndex: number;
						results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
				  }) => void)
				| null = null;
			onerror: ((event: { error?: string }) => void) | null = null;
			onend: (() => void) | null = null;
			start(): void {
				this.onresult?.({
					resultIndex: 0,
					results: [{ isFinal: true, 0: { transcript: "web speech ok" } }],
				});
				this.onend?.();
			}
			stop(): void {}
			abort(): void {}
		}
		(window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition = MockWebRecognition;

		const webCaps = await getNativeSpeechCapabilities();
		expect(webCaps.backend).toBe("web");
		expect(webCaps.recognitionAvailable).toBe(true);

		const webFinals: string[] = [];
		const webHandle = await startNativeDictation({
			locale: "en-US",
			onFinal: text => webFinals.push(text),
		});
		expect(webHandle?.backend).toBe("web");
		expect(webFinals).toEqual(["web speech ok"]);
	});
});

describe("Wave-14 Stream 14D: Smooth Theme / Accent Transitions (zero rAF, reduced-motion instant)", () => {
	it("uses document.startViewTransition when available, CSS fallback when absent, and stays instant under .gui-motion-off", () => {
		const themeSrc = fs.readFileSync(path.resolve(import.meta.dir, "../src/lib/theme.ts"), "utf8");
		expect(themeSrc).not.toContain("requestAnimationFrame");

		// 1. View Transitions API path
		const vtDoc = document as unknown as MutableViewTransitionDoc;
		let vtCalls = 0;
		vtDoc.startViewTransition = cb => {
			vtCalls += 1;
			cb();
			return { finished: Promise.resolve() };
		};
		setThemePreference("dark");
		expect(vtCalls).toBe(1);
		expect(document.documentElement.dataset.theme).toBe("dark");

		setAccentPreference("ocean");
		expect(vtCalls).toBe(2);
		expect(document.documentElement.dataset.accent).toBe("ocean");

		// 2. Fallback CSS transition class when View Transitions API is unavailable
		delete vtDoc.startViewTransition;
		vi.useFakeTimers();
		try {
			setThemePreference("light");
			expect(document.documentElement.dataset.theme).toBe("light");
			expect(document.documentElement.classList.contains("gui-theme-transitioning")).toBe(true);
			vi.advanceTimersByTime(320);
			expect(document.documentElement.classList.contains("gui-theme-transitioning")).toBe(false);
		} finally {
			vi.useRealTimers();
		}

		// 3. Instant switch under .gui-motion-off (no startViewTransition, no .gui-theme-transitioning)
		let motionOffVtCalls = 0;
		vtDoc.startViewTransition = cb => {
			motionOffVtCalls += 1;
			cb();
			return { finished: Promise.resolve() };
		};
		document.documentElement.classList.add("gui-motion-off");
		setThemePreference("dark");
		expect(document.documentElement.dataset.theme).toBe("dark");
		expect(motionOffVtCalls).toBe(0);
		expect(document.documentElement.classList.contains("gui-theme-transitioning")).toBe(false);
	});
});

describe("Wave-14 Stream 14D: Categorized Settings Sidebar (Language Folded) + Search View + AI Config + Search Model", () => {
	it("groups MobileSettings into 4 rounded categories (including Models & Usage) and folds Language cleanly inside Appearance & Language", async () => {
		setLocale("zh-CN");
		Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 900 });
		const host = await mountNode(createElement(MobileSettings, {}));

		const categories = [...host.querySelectorAll("[data-settings-category]")].map(el =>
			el.getAttribute("data-settings-category"),
		);
		expect(categories).toEqual(["app-experience", "models-usage", "workbench-connections", "system-support"]);
		expect(host.querySelectorAll(".ms-settings-category-card").length).toBe(4);

		const text = host.textContent ?? "";
		expect(text).toContain("应用与体验");
		expect(text).toContain("模型与用量");
		expect(text).toContain("外观与语言");
		expect(text).toContain("语音输入与播报");
		expect(text).toContain("工作台与连接");
		expect(text).toContain("电脑与安全");
		expect(text).toContain("系统与支持");

		// Language is folded inside #mobile-settings-appearance, never a lonely top-level nav row.
		const appearanceSection = host.querySelector("#mobile-settings-appearance");
		expect(appearanceSection === null).toBe(false);
		expect(appearanceSection?.querySelectorAll('[data-language-folded="appearance"]').length).toBe(1);
		const navRows = [...host.querySelectorAll("button.sh-mobile-setting-row")].map(el => el.textContent ?? "");
		expect(navRows.some(row => row.trim() === "语言" || row.trim() === "Language")).toBe(false);

		// Voice Input & Output is always reachable even offline and surfaces Native Speech capabilities.
		const voiceRow = [...host.querySelectorAll<HTMLButtonElement>("button.sh-mobile-setting-row")].find(el =>
			el.textContent?.includes("语音输入与播报"),
		);
		expect(voiceRow === null || voiceRow === undefined).toBe(false);
		await act(async () => {
			voiceRow?.click();
			await Bun.sleep(15);
		});
		expect(host.querySelectorAll('[data-native-speech-card="true"]').length).toBe(1);
	});

	it("opens dedicated Search Settings view via top-right circular search button, shows 猜你想找 cards, bilingual hits, deterministic local AI config, and provider/id model selector", async () => {
		Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 900 });
		const rpcCalls: Array<{ method: string; params?: unknown }> = [];
		const sentPrompts: string[] = [];
		const stubClient = {
			hostModels: [{ id: "anthropic/claude-sonnet-4-5", name: "Claude Sonnet 4.5", provider: "Anthropic" }],
			rpc: async (method: string, params?: unknown) => {
				rpcCalls.push({ method, params });
				if (method === "settings.assist") return { ok: true };
				throw new Error("unsupported");
			},
			sendPrompt: async (text: string) => {
				sentPrompts.push(text);
			},
			onDaemonEvent: () => () => {},
		} as unknown as SessionClient;

		const host = await mountNode(createElement(MobileSettings, { client: stubClient }));

		// Zero raw <select> controls anywhere in MobileSettings.
		expect(host.querySelectorAll("select").length).toBe(0);

		const trigger = host.querySelector<HTMLButtonElement>('[data-settings-search-trigger="true"]');
		expect(trigger === null).toBe(false);
		await act(async () => {
			trigger?.click();
			await Bun.sleep(15);
		});

		expect(host.querySelector('[data-detail-page="search"]') === null).toBe(false);
		expect(host.querySelectorAll("[data-settings-suggestion]").length).toBe(6);

		// Model persistence & provider/id validation contract.
		expect(isValidProviderModelId("anthropic/claude-haiku-4-5")).toBe(true);
		expect(isValidProviderModelId("claude-haiku")).toBe(false);
		expect(writeMobileSearchModel("bare-model")).toBe(false);
		expect(writeMobileSearchModel("anthropic/claude-haiku-4-5")).toBe(true);
		expect(localStorage.getItem(MOBILE_SEARCH_MODEL_KEY)).toBe("anthropic/claude-haiku-4-5");
		expect(readMobileSearchModel()).toBe("anthropic/claude-haiku-4-5");

		// Bilingual query matches sections AND shows AI card with deterministic local apply.
		const searchInput = host.querySelector<HTMLInputElement>('[data-settings-search-input="true"]');
		expect(searchInput === null).toBe(false);
		await act(async () => {
			if (searchInput) setFieldValue(searchInput, "开启深色模式");
			await Bun.sleep(10);
		});
		expect(host.querySelectorAll('[data-settings-search-hit="appearance"]').length).toBe(1);
		expect(host.querySelectorAll('[data-settings-ai-card="true"]').length).toBe(1);
		expect(host.querySelectorAll('[data-settings-ai-preview="true"]').length).toBe(1);

		// Apply deterministic local dark theme action via AI card button.
		document.documentElement.classList.add("gui-motion-off");
		const applyBtn = host.querySelector<HTMLButtonElement>('[data-settings-ai-apply="true"]');
		await act(async () => {
			applyBtn?.click();
			await Bun.sleep(10);
		});
		expect(document.documentElement.dataset.theme).toBe("dark");
		expect(host.querySelectorAll('[data-settings-ai-feedback="true"]').length).toBe(1);

		// Deterministic local intent parser covers font size, language, biometric auth, and navigation.
		expect(parseDeterministicSettingsIntent("放大字体")).toEqual({ kind: "font-scale", value: "17" });
		expect(parseDeterministicSettingsIntent("switch to zh")).toEqual({ kind: "language", value: "zh-CN" });
		expect(parseDeterministicSettingsIntent("enable biometric lock")).toEqual({ kind: "require-auth", value: true });

		// Apply biometric auth toggle through search AI card -> persists preference.
		await act(async () => {
			if (searchInput) setFieldValue(searchInput, "enable biometric lock");
			await Bun.sleep(10);
		});
		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-settings-ai-apply="true"]')?.click();
			await Bun.sleep(10);
		});
		expect(readRequireAuthPref()).toBe(true);

		// Switch language through search AI card -> updates locale.
		await act(async () => {
			if (searchInput) setFieldValue(searchInput, "切换成中文");
			await Bun.sleep(10);
		});
		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-settings-ai-apply="true"]')?.click();
			await Bun.sleep(10);
		});
		expect(getLocaleSnapshot()).toBe("zh-CN");

		// Open-ended query dispatches to connected daemon RPC with configured provider/id search model.
		await act(async () => {
			if (searchInput) setFieldValue(searchInput, "help me tune agent sandbox policy");
			await Bun.sleep(10);
		});
		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-settings-ai-apply="true"]')?.click();
			await Bun.sleep(15);
		});
		expect(rpcCalls.some(c => c.method === "settings.assist")).toBe(true);
		expect(sentPrompts.length).toBe(0);

		// Clicking a quick suggestion jumps directly to the destination.
		await act(async () => {
			if (searchInput) setFieldValue(searchInput, "");
			await Bun.sleep(10);
		});
		const storageSuggestion = host.querySelector<HTMLButtonElement>('[data-settings-suggestion="storage"]');
		expect(storageSuggestion === null).toBe(false);
		await act(async () => {
			storageSuggestion?.click();
			await Bun.sleep(10);
		});
		expect(host.querySelector('[data-detail-page="storage"]') === null).toBe(false);
	});
});
