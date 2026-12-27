import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const ENTRY_ETS = join(HARMONY, "entry/src/main/ets");
const INDEX = readFileSync(join(ENTRY_ETS, "pages/Index.ets"), "utf8");
const SETTINGS = readFileSync(join(ENTRY_ETS, "components/MuseSettings.ets"), "utf8");
const SPEECH_SRC = readFileSync(join(ENTRY_ETS, "common/speech-engine.ets"), "utf8");
const SEARCH_SRC = readFileSync(join(ENTRY_ETS, "common/settings-search.ets"), "utf8");
const PREFS_SRC = readFileSync(join(ENTRY_ETS, "common/prefs.ets"), "utf8");
const BASE_STRINGS = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/base/element/string.json"), "utf8"),
) as { string: Array<{ name: string; value: string }> };
const EN_STRINGS = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/en_US/element/string.json"), "utf8"),
) as { string: Array<{ name: string; value: string }> };

function stripImportsAndExports(src: string): string {
	return src.replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, "").replace(/^export\s+(default\s+)?/gm, "");
}

interface SpeechWave14Pure {
	resolveRecognizerLanguage(voiceLocale: string, appLocale: string, supportedLanguages?: string[]): string;
	isSpeechRecognizerRetryableError(code: number): boolean;
	classifyRecognizerError(code: number, message: string): "mic_denied" | "busy" | "unavailable" | "runtime";
	MuseSpeechRecognizer: new () => {
		probeAvailability(
			onUpdate?: (snap: { state: string; supportedLanguages: string[]; lastError: string }) => void,
			voiceLocale?: string,
			appLocale?: string,
		): Promise<{ state: string; supportedLanguages: string[]; lastError: string }>;
		startDictation(
			ctx: { applicationInfo: { accessTokenId: number } },
			onUpdate?: (snap: { state: string; supportedLanguages: string[]; lastError: string }) => void,
			voiceLocale?: string,
			appLocale?: string,
		): Promise<boolean>;
		stopDictation(): void;
		shutdown(): void;
		getSnapshot(): { state: string; supportedLanguages: string[]; lastError: string };
	};
}

function loadSpeechWave14(mocks?: {
	createEngine?: (params: Record<string, unknown>) => Promise<Record<string, unknown>>;
	canIUse?: (cap: string) => boolean;
}): SpeechWave14Pure {
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(stripImportsAndExports(SPEECH_SRC));
	const factory = new Function(
		"speechRecognizer",
		"textToSpeech",
		"TextReader",
		"audio",
		"abilityAccessCtrl",
		"hilog",
		"canIUse",
		`${js}\nreturn { resolveRecognizerLanguage, isSpeechRecognizerRetryableError, classifyRecognizerError, MuseSpeechRecognizer };`,
	) as (...args: unknown[]) => SpeechWave14Pure;
	return factory(
		{
			createEngine:
				mocks?.createEngine ??
				(async () => ({
					setListener: () => {},
					listLanguages: async () => ["zh-CN"],
					startListening: () => {},
					writeAudio: () => {},
					finish: () => {},
					cancel: () => {},
					isBusy: () => false,
					shutdown: () => {},
				})),
		},
		{},
		{},
		{
			AudioSamplingRate: { SAMPLE_RATE_16000: 16000 },
			AudioChannel: { CHANNEL_1: 1 },
			AudioSampleFormat: { SAMPLE_FORMAT_S16LE: 1 },
			AudioEncodingType: { ENCODING_TYPE_RAW: 0 },
			SourceType: { SOURCE_TYPE_VOICE_RECOGNITION: 1 },
			createAudioCapturer: async () => ({
				on: () => {},
				off: () => {},
				start: async () => {},
				stop: async () => {},
				release: async () => {},
			}),
		},
		{
			GrantStatus: { PERMISSION_GRANTED: 0 },
			createAtManager: () => ({
				checkAccessTokenSync: () => 0,
				requestPermissionsFromUser: async () => ({ authResults: [0] }),
			}),
		},
		{ warn: () => {} },
		mocks?.canIUse ?? (() => true),
	);
}

interface SearchWave14Pure {
	DEFAULT_SEARCH_AGENT_MODEL: string;
	SEARCH_AGENT_MODEL_PRESETS: Array<{ id: string; labelZh: string; labelEn: string }>;
	SETTINGS_SEARCH_INDEX: Array<{ id: string; category: string; keywords: string[] }>;
	SETTINGS_QUICK_SUGGESTIONS: Array<{ id: string; targetPage: string; titleZh: string; titleEn: string }>;
	searchSettingsCatalog(query: string): Array<{ id: string; category: string }>;
	settingsEntriesForCategory(
		entries: Array<{ id: string; category: string }>,
		category: string,
	): Array<{ id: string }>;
	matchLocalSettingIntent(query: string): {
		id: string;
		action: string;
		prefKey: string;
		prefValue: string;
		targetPage: string;
	} | null;
	normalizeSearchAgentModel(raw: string): string;
	formatSearchAgentModelLabel(model: string, isZh: boolean): string;
}

function loadSearchWave14(): SearchWave14Pure {
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(stripImportsAndExports(SEARCH_SRC));
	const factory = new Function(
		`${js}\nreturn { DEFAULT_SEARCH_AGENT_MODEL, SEARCH_AGENT_MODEL_PRESETS, SETTINGS_SEARCH_INDEX, SETTINGS_QUICK_SUGGESTIONS, searchSettingsCatalog, settingsEntriesForCategory, matchLocalSettingIntent, normalizeSearchAgentModel, formatSearchAgentModelLabel };`,
	) as () => SearchWave14Pure;
	return factory();
}

const speechPure = loadSpeechWave14();
const searchPure = loadSearchWave14();

describe("Wave-14 Stream 14E: HarmonyOS System SpeechRecognizer Conflict Fix", () => {
	test("resolveRecognizerLanguage falls back cleanly to zh-CN without passing unsupported locales", () => {
		expect(speechPure.resolveRecognizerLanguage("system", "en-US")).toBe("zh-CN");
		expect(speechPure.resolveRecognizerLanguage("en-US", "en-US")).toBe("zh-CN");
		expect(speechPure.resolveRecognizerLanguage("en-US", "en-US", ["zh-CN"])).toBe("zh-CN");
		expect(speechPure.resolveRecognizerLanguage("en-US", "en-US", ["zh-CN", "en-US"])).toBe("en-US");
		expect(speechPure.resolveRecognizerLanguage("zh-CN", "zh-CN", ["zh-CN"])).toBe("zh-CN");
	});

	test("classifies busy/teardown conflicts separately from true missing offline models", () => {
		expect(speechPure.isSpeechRecognizerRetryableError(1002200006)).toBe(true);
		expect(speechPure.isSpeechRecognizerRetryableError(1002200007)).toBe(true);
		expect(speechPure.isSpeechRecognizerRetryableError(1002200008)).toBe(true);
		expect(speechPure.isSpeechRecognizerRetryableError(1002200002)).toBe(true);
		expect(speechPure.isSpeechRecognizerRetryableError(1002200001)).toBe(false);

		expect(speechPure.classifyRecognizerError(1002200006, "busy")).toBe("busy");
		expect(speechPure.classifyRecognizerError(1002200008, "destroying")).toBe("busy");
		expect(speechPure.classifyRecognizerError(0, "mic_denied")).toBe("mic_denied");
		expect(speechPure.classifyRecognizerError(1002200001, "create failed")).toBe("unavailable");
	});

	test("serializes concurrent probeAvailability and startDictation calls and recovers cleanly from 1002200006 busy error", async () => {
		let createCount = 0;
		let shutdownCount = 0;
		let startCount = 0;
		const mod = loadSpeechWave14({
			createEngine: async (params: Record<string, unknown>) => {
				expect(params.online).toBe(1);
				expect(params.language).toBe("zh-CN");
				createCount++;
				if (createCount === 1) {
					const err = new Error("Engine busy") as Error & { code: number };
					err.code = 1002200006;
					throw err;
				}
				return {
					setListener: () => {},
					listLanguages: async () => ["zh-CN"],
					startListening: () => {
						startCount++;
					},
					writeAudio: () => {},
					finish: () => {},
					cancel: () => {},
					isBusy: () => false,
					shutdown: () => {
						shutdownCount++;
					},
				};
			},
		});

		const rec = new mod.MuseSpeechRecognizer();
		const [probeSnap, started] = await Promise.all([
			rec.probeAvailability(undefined, "en-US", "en-US"),
			rec.startDictation({ applicationInfo: { accessTokenId: 1 } }, undefined, "en-US", "en-US"),
		]);

		expect(probeSnap.state).toBe("ready");
		expect(probeSnap.supportedLanguages).toEqual(["zh-CN"]);
		expect(started).toBe(true);
		expect(createCount).toBe(2);
		expect(startCount).toBe(1);
		rec.stopDictation();
		rec.shutdown();
		await new Promise(resolve => setTimeout(resolve, 200));
		expect(shutdownCount).toBeGreaterThanOrEqual(1);
	});

	test("speech-engine.ets uses serialized lifecycle lock, generation counter, online: 1, and MuseSettings shows system CoreSpeechKit badge", () => {
		expect(SPEECH_SRC).toContain("private lifecycleChain: Promise<void> = Promise.resolve();");
		expect(SPEECH_SRC).toContain("private lifecycleGen: number = 0;");
		expect(SPEECH_SRC).toContain("enqueueLifecycle<T>");
		expect(SPEECH_SRC).toContain("releaseEngineLocked()");
		expect(SPEECH_SRC).toContain("online: 1");
		expect(SETTINGS).toContain("app.string.voice_input_system_badge");
		expect(SETTINGS).toContain("app.string.voice_input_busy_toast");
	});
});

describe("Wave-14 Stream 14E: Smooth Animated Theme & Accent Transitions", () => {
	test("MuseSettings and Index animate Dark<->Light and accent changes with animateTo(280, EaseInOut), reduced-motion guard, and non-blocking cross-fade veil", () => {
		expect(SETTINGS).toContain("triggerColorTransitionVeil(");
		expect(SETTINGS).toContain("animateColorChange(");
		expect(SETTINGS).toContain("accessibility.isAnimationReduceEnabledSync()");
		expect(SETTINGS).toContain("this.getUIContext().animateTo({ duration: 280, curve: Curve.EaseInOut }");
		expect(SETTINGS).toContain(".animation({ duration: 260, curve: Curve.EaseInOut })");
		expect(SETTINGS).toContain("if (this.themeFadeOpacity > 0.001)");
		expect(SETTINGS).toContain(".hitTestBehavior(HitTestMode.None)");

		expect(INDEX).toContain("private isReducedMotionEnabled(): boolean");
		expect(INDEX).toContain("accessibility.isAnimationReduceEnabledSync()");
		expect(INDEX).toContain("private animateThemeDarkFlip(nextDark: boolean): void");
		expect(INDEX).toContain("this.getUIContext().animateTo({ duration: 280, curve: Curve.EaseInOut }");
		expect(INDEX).toContain("this.getUIContext().animateTo({ duration: 260, curve: Curve.EaseInOut }");
		expect(INDEX).toContain("if (this.themeVeilOpacity > 0.001)");
		expect(INDEX).toContain(".hitTestBehavior(HitTestMode.None)");
	});
});

describe("Wave-14 Stream 14E: Categorized Sidebar Cards + Fold Language into Appearance", () => {
	test("sectionList and hubPage use 3 categorized rounded groups with 8 items and fold Language into Appearance", () => {
		const listStart = SETTINGS.indexOf("sectionList() {");
		const listEnd = SETTINGS.indexOf("private copyDiagnostics()", listStart);
		const listBlock = SETTINGS.slice(listStart, listEnd);

		expect(listBlock).toContain("app.string.settings_cat_experience");
		expect(listBlock).toContain("app.string.settings_cat_workspace");
		expect(listBlock).toContain("app.string.settings_cat_system");
		expect(listBlock).toContain(".borderRadius(20)");
		expect(listBlock).toContain("Wave-15");
		expect(listBlock).not.toContain("'language'");
		expect(listBlock).not.toContain("'tabbar'");

		const appStart = SETTINGS.indexOf("appearancePage() {");
		const appEnd = SETTINGS.indexOf("languagePage() {", appStart);
		const appBlock = SETTINGS.slice(appStart, appEnd);
		expect(appBlock).toContain("ForEach(LANGUAGE_OPTIONS,");
		expect(appBlock).toContain("this.selectAppLocale(opt.code)");
		expect(appBlock).toContain("this.searchAgentModelCard()");

		// Backward-compatible 'language' alias redirects to 'appearance'
		expect(SETTINGS).toContain("if (this.page === 'tabbar' || this.page === 'language')");
		expect(SETTINGS).toContain("target === 'tabbar' || target === 'language' ? 'appearance' : target");
	});
});

describe("Wave-14 Stream 14E: Top-Right Search Button, Dedicated Search Page, AI Settings Assistant & Configurable Search Model", () => {
	test("bilingual settings index covers all 15 sections and local intent matcher handles common commands deterministically", () => {
		expect(searchPure.SETTINGS_SEARCH_INDEX).toHaveLength(15);
		expect(searchPure.SETTINGS_QUICK_SUGGESTIONS).toHaveLength(6);

		expect(searchPure.searchSettingsCatalog("主题")[0]?.id).toBe("appearance");
		expect(searchPure.searchSettingsCatalog("英文")[0]?.id).toBe("appearance");
		expect(searchPure.searchSettingsCatalog("听写")[0]?.id).toBe("voice");
		expect(searchPure.searchSettingsCatalog("linux 端口")[0]?.id).toBe("workbench");
		expect(searchPure.searchSettingsCatalog("生物认证")[0]?.id).toBe("computers");
		expect(searchPure.searchSettingsCatalog("清理缓存")[0]?.id).toBe("storage");
		expect(searchPure.searchSettingsCatalog("权限")[0]?.id).toBe("permissions");
		expect(searchPure.searchSettingsCatalog("记忆")[0]?.id).toBe("presets");
		expect(searchPure.searchSettingsCatalog("mcp")[0]?.id).toBe("extensions");
		expect(searchPure.searchSettingsCatalog("同步")[0]?.id).toBe("sync");
		expect(searchPure.searchSettingsCatalog("引导").map(e => e.id)).toContain("diagnostics");

		expect(searchPure.matchLocalSettingIntent("深色模式")).toMatchObject({
			action: "pref",
			prefKey: "theme",
			prefValue: "dark",
		});
		expect(searchPure.matchLocalSettingIntent("浅色模式")).toMatchObject({
			action: "pref",
			prefKey: "theme",
			prefValue: "light",
		});
		expect(searchPure.matchLocalSettingIntent("切换英文")).toMatchObject({
			action: "pref",
			prefKey: "locale",
			prefValue: "en-US",
		});
		expect(searchPure.matchLocalSettingIntent("字体调大")).toMatchObject({
			action: "pref",
			prefKey: "fontScale",
			prefValue: "17",
		});
		expect(searchPure.matchLocalSettingIntent("开启身份验证")).toMatchObject({
			action: "pref",
			prefKey: "requireAuth",
			prefValue: "1",
		});
		expect(searchPure.matchLocalSettingIntent("清理缓存")).toMatchObject({
			action: "clear_cache",
			targetPage: "storage",
		});

		expect(searchPure.normalizeSearchAgentModel("")).toBe("auto");
		expect(searchPure.normalizeSearchAgentModel(" openai/gpt-4o-mini ")).toBe("openai/gpt-4o-mini");
		expect(searchPure.formatSearchAgentModelLabel("fast", true)).toBe("轻量极速");
		expect(searchPure.formatSearchAgentModelLabel("fast", false)).toBe("Fast helper");
	});

	test("MuseSettings wires top-right circular Search button, dedicated searchPage with 2-col quick cards, AI card, and PrefsStore searchAgentModel", () => {
		expect(PREFS_SRC).toContain("'searchAgentModel'");
		expect(SETTINGS).toContain("sys.symbol.magnifyingglass");
		expect(SETTINGS).toContain("this.goTo('search')");
		expect(SETTINGS).toContain("searchPage() {");
		expect(SETTINGS).toContain("app.string.settings_search_suggestions");
		expect(SETTINGS).toContain("ForEach(SETTINGS_QUICK_SUGGESTIONS,");
		expect(SETTINGS).toContain("aiSettingsAssistantCard()");
		expect(SETTINGS).toContain("app.string.settings_ai_title");
		expect(SETTINGS).toContain("executeLocalSettingIntent(");
		expect(SETTINGS).toContain("this.onAskSettingsAgent(trimmed, this.searchAgentModel)");
		expect(SETTINGS).toContain("this.commit('searchAgentModel', normalized)");

		expect(INDEX).toContain("private askSettingsAgent(prompt: string, model: string): void");
		expect(INDEX).toContain("window.__musepiSettingsAgent");
		expect(INDEX).toContain(
			"onAskSettingsAgent: (prompt: string, model: string): void => this.askSettingsAgent(prompt, model)",
		);
	});
});

describe("Wave-14 Stream 14E: Bilingual String Resource Parity", () => {
	test("every Wave-14 string key exists in both base and en_US string.json with zero drift", () => {
		const baseMap = new Map(BASE_STRINGS.string.map(s => [s.name, s.value]));
		const enMap = new Map(EN_STRINGS.string.map(s => [s.name, s.value]));
		const required = [
			"settings_cat_experience",
			"settings_cat_workspace",
			"settings_cat_system",
			"settings_search_placeholder",
			"settings_search_title",
			"settings_search_suggestions",
			"settings_search_matches",
			"settings_search_button_a11y",
			"settings_search_empty",
			"settings_ai_title",
			"settings_ai_subtitle",
			"settings_ai_apply_now",
			"settings_ai_ask_agent",
			"settings_ai_applied_toast",
			"settings_ai_forwarded_toast",
			"settings_ai_offline_toast",
			"settings_ai_model_title",
			"settings_ai_model_sub",
			"settings_ai_model_custom_hint",
			"settings_ai_model_save",
			"settings_ai_model_saved",
			"voice_input_busy_toast",
			"voice_input_runtime_error",
			"voice_input_system_badge",
		];
		for (const key of required) {
			expect(baseMap.get(key), `missing base ${key}`).toBeTruthy();
			expect(enMap.get(key), `missing en_US ${key}`).toBeTruthy();
		}
		const baseOnlyAllow = new Set(["module_desc", "ability_desc"]);
		const missingInEn = [...baseMap.keys()].filter(k => !enMap.has(k) && !baseOnlyAllow.has(k));
		const missingInBase = [...enMap.keys()].filter(k => !baseMap.has(k));
		expect(missingInEn).toEqual([]);
		expect(missingInBase).toEqual([]);
	});
});
