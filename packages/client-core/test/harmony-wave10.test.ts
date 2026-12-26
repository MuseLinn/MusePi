import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const ENTRY_ETS = join(HARMONY, "entry/src/main/ets");
const INDEX = readFileSync(join(ENTRY_ETS, "pages/Index.ets"), "utf8");
const SETTINGS = readFileSync(join(ENTRY_ETS, "components/MuseSettings.ets"), "utf8");
const ONBOARDING = readFileSync(join(ENTRY_ETS, "components/MuseOnboarding.ets"), "utf8");
const ENTRY_ABILITY = readFileSync(join(ENTRY_ETS, "entryability/EntryAbility.ets"), "utf8");
const HAPTICS_SRC = readFileSync(join(ENTRY_ETS, "common/haptics.ets"), "utf8");
const SPEECH_SRC = readFileSync(join(ENTRY_ETS, "common/speech-engine.ets"), "utf8");
const LOCALE_SRC = readFileSync(join(ENTRY_ETS, "common/locale.ets"), "utf8");
const INTENT_EXECUTOR_SRC = readFileSync(join(ENTRY_ETS, "entryability/MuseInsightIntentExecutor.ets"), "utf8");
const INSIGHT_INTENT_JSON = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/base/profile/insight_intent.json"), "utf8"),
) as {
	insightIntents: Array<{
		domain: string;
		intentName: string;
		intentVersion: string;
		srcEntry: string;
		uiAbility?: { ability: string; executeMode: string[] };
	}>;
};
const BASE_STRINGS = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/base/element/string.json"), "utf8"),
) as { string: Array<{ name: string; value: string }> };
const EN_STRINGS = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/en_US/element/string.json"), "utf8"),
) as { string: Array<{ name: string; value: string }> };

function stripImportsAndExports(src: string): string {
	return src.replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, "").replace(/^export\s+(default\s+)?/gm, "");
}

function loadHapticsPure(): {
	resolveHapticPreset(kind: string): {
		kind: string;
		effectId: string;
		fallbackEffectId: string;
		intensity: number;
		fallbackMs: number;
		usage: string;
	};
	isKnownHapticKind(kind: string): boolean;
} {
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(stripImportsAndExports(HAPTICS_SRC));
	const factory = new Function("vibrator", `${js}\nreturn { resolveHapticPreset, isKnownHapticKind };`) as (
		vibrator: unknown,
	) => {
		resolveHapticPreset(kind: string): {
			kind: string;
			effectId: string;
			fallbackEffectId: string;
			intensity: number;
			fallbackMs: number;
			usage: string;
		};
		isKnownHapticKind(kind: string): boolean;
	};
	return factory({});
}

function loadSpeechPure(): {
	resolveSpeechVoiceParams(style: string): { style: string; speed: number; pitch: number; volume: number };
	resolveSpeechLanguage(voiceLocale: string, appLocale: string): string;
	resolveSpeechPerson(language: string): number;
	buildSpeechPreviewText(language: string, style: string): string;
} {
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(stripImportsAndExports(SPEECH_SRC));
	const factory = new Function(
		"speechRecognizer",
		"textToSpeech",
		"TextReader",
		"audio",
		"abilityAccessCtrl",
		"hilog",
		`${js}\nreturn { resolveSpeechVoiceParams, resolveSpeechLanguage, resolveSpeechPerson, buildSpeechPreviewText };`,
	) as (
		asr: unknown,
		tts: unknown,
		tr: unknown,
		aud: unknown,
		at: unknown,
		hilog: unknown,
	) => {
		resolveSpeechVoiceParams(style: string): { style: string; speed: number; pitch: number; volume: number };
		resolveSpeechLanguage(voiceLocale: string, appLocale: string): string;
		resolveSpeechPerson(language: string): number;
		buildSpeechPreviewText(language: string, style: string): string;
	};
	return factory({}, {}, {}, {}, {}, { warn: () => {} });
}

function loadLocalePure(): {
	normalizeHarmonyLanguage(code: string): string;
} {
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(stripImportsAndExports(LOCALE_SRC));
	const factory = new Function("i18n", "hilog", "PrefsStore", `${js}\nreturn { normalizeHarmonyLanguage };`) as (
		i18n: unknown,
		hilog: unknown,
		prefs: unknown,
	) => {
		normalizeHarmonyLanguage(code: string): string;
	};
	return factory({}, { warn: () => {} }, {});
}

function loadIntentPure(): {
	buildIntentDeepLink(name: string, param: Record<string, unknown>): string;
} {
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(stripImportsAndExports(INTENT_EXECUTOR_SRC));
	const factory = new Function(
		"InsightIntentExecutor",
		"hilog",
		"windowState",
		`${js}\nreturn { buildIntentDeepLink };`,
	) as (
		base: unknown,
		hilog: unknown,
		ws: unknown,
	) => {
		buildIntentDeepLink(name: string, param: Record<string, unknown>): string;
	};
	return factory(class {}, { info: () => {}, warn: () => {} }, () => ({ pendingDeepLink: "" }));
}

const hapticsPure = loadHapticsPure();
const speechPure = loadSpeechPure();
const localePure = loadLocalePure();
const intentPure = loadIntentPure();

describe("Wave-10 Stream 10A: Tab disappear-flash fix & same-tab feedback", () => {
	test("side rail removes ReplaceSymbolEffect and uses BounceSymbolEffect + springMotion(0.28, 0.68)", () => {
		expect(INDEX).not.toContain("ReplaceSymbolEffect");
		expect(INDEX).not.toContain("ReplaceEffectType.CROSS_FADE");
		expect(INDEX).toContain("new BounceSymbolEffect(EffectScope.WHOLE, EffectDirection.UP)");
		expect(INDEX).toContain("curves.springMotion(0.28, 0.68)");
	});

	test("tapping already-active tab fires bounce trigger, spring micro-nudge, and tick haptic", () => {
		expect(INDEX).toContain("private triggerSameTabFeedback(index: number): void");
		expect(INDEX).toContain("triggerHaptic('tick')");
		expect(INDEX).toContain("this.tabNudgeIndex = index");
		expect(INDEX).toContain("this.triggerSameTabFeedback(2)");
		expect(INDEX).toContain("this.triggerSameTabFeedback(index)");
		expect(INDEX).toContain(".onTabBarClick((index: number) =>");
	});
});

describe("Wave-10 Stream 10A: Native preset tactile haptics (common/haptics.ets)", () => {
	test("resolves all 9 semantic haptic kinds to HarmonyOS preset effect IDs", () => {
		const expected: Record<string, string> = {
			tap: "haptic.effect.soft",
			select: "haptic.effect.sharp",
			toggle: "haptic.effect.soft",
			tick: "haptic.clock.timer",
			confirm: "haptic.effect.hard",
			success: "haptic.notice.success",
			warning: "haptic.notice.warning",
			error: "haptic.notice.fail",
			impact: "haptic.effect.hard",
		};
		for (const [kind, effectId] of Object.entries(expected)) {
			expect(hapticsPure.isKnownHapticKind(kind)).toBe(true);
			const spec = hapticsPure.resolveHapticPreset(kind);
			expect(spec.kind).toBe(kind);
			expect(spec.effectId).toBe(effectId);
			expect(spec.fallbackMs).toBeGreaterThanOrEqual(8);
		}
		expect(hapticsPure.resolveHapticPreset("unknown-kind").kind).toBe("tap");
	});

	test("checks vibrator.isSupportEffect with safe timed fallback and exposes harmonyNative.haptic", () => {
		expect(HAPTICS_SRC).toContain("import { vibrator } from '@kit.SensorServiceKit';");
		expect(HAPTICS_SRC).toContain("vibrator.isSupportEffect(");
		expect(HAPTICS_SRC).toContain("type: 'preset'");
		expect(HAPTICS_SRC).toContain("type: 'time'");
		expect(INDEX).toContain("haptic: (kind: string) => void;");
		expect(INDEX).toContain("haptic: (kind: string): void => triggerHaptic(kind)");
		expect(INDEX).toContain("'haptic'");
	});
});

describe("Wave-10 Stream 10A: Real @kit.CoreSpeechKit voice wiring", () => {
	test("maps voiceStyle and voiceLocale to real speed/pitch/volume and TTS language/person", () => {
		const def = speechPure.resolveSpeechVoiceParams("default");
		const concise = speechPure.resolveSpeechVoiceParams("concise");
		const warm = speechPure.resolveSpeechVoiceParams("warm");
		expect(def.speed).toBe(1.0);
		expect(concise.speed).toBeGreaterThan(def.speed);
		expect(warm.speed).toBeLessThan(def.speed);
		expect(warm.pitch).toBeLessThan(def.pitch);

		expect(speechPure.resolveSpeechLanguage("system", "zh-CN")).toBe("zh-CN");
		expect(speechPure.resolveSpeechLanguage("system", "en-US")).toBe("en-US");
		expect(speechPure.resolveSpeechLanguage("en-US", "zh-CN")).toBe("en-US");
		expect(speechPure.resolveSpeechPerson("zh-CN")).toBe(13);
		expect(speechPure.resolveSpeechPerson("en-US")).toBe(8);
		expect(speechPure.buildSpeechPreviewText("en-US", "concise")).toContain("MusePi");
		expect(speechPure.buildSpeechPreviewText("zh-CN", "warm")).toContain("MusePi");
	});

	test("MuseSpeechEngine uses @kit.CoreSpeechKit and MuseSettings voicePage adds live status + preview button", () => {
		expect(SPEECH_SRC).toContain("import { speechRecognizer, textToSpeech } from '@kit.CoreSpeechKit';");
		expect(SPEECH_SRC).toContain("textToSpeech.createEngine(");
		expect(SPEECH_SRC).toContain("engine.speak(");
		expect(SPEECH_SRC).toContain("engine.stop()");
		expect(SPEECH_SRC).toContain("engine.shutdown()");
		expect(SETTINGS).toContain("new MuseSpeechEngine()");
		expect(SETTINGS).toContain("app.string.voice_engine_title");
		expect(SETTINGS).toContain("app.string.voice_preview_btn");
		expect(SETTINGS).toContain("toggleVoicePreview()");
	});
});

describe("Wave-10 Stream 10A: Instant language switch & unified font size slider", () => {
	test("normalizes locale and invokes ApplicationContext.setLanguage + i18n.System.setAppPreferredLanguage", () => {
		expect(localePure.normalizeHarmonyLanguage("zh-CN")).toBe("zh-Hans");
		expect(localePure.normalizeHarmonyLanguage("en-US")).toBe("en-US");
		expect(LOCALE_SRC).toContain("getApplicationContext().setLanguage(lang)");
		expect(LOCALE_SRC).toContain("i18n.System.setAppPreferredLanguage(lang)");
		expect(SETTINGS).toContain("applyAppLanguage(this.getUIContext().getHostContext(), opt.code)");
		expect(ENTRY_ABILITY).toContain("restorePersistedAppLanguage(this.context)");
	});

	test("appearancePage has ONE unified font-size Slider with tappable stop labels and NO duplicate CapsuleSegmentButtonV2", () => {
		const start = SETTINGS.indexOf("appearancePage() {");
		const end = SETTINGS.indexOf("languagePage() {", start);
		expect(start).toBeGreaterThan(-1);
		expect(end).toBeGreaterThan(start);
		const block = SETTINGS.slice(start, end);
		expect(block).toContain("Slider({");
		expect(block).toContain("triggerHaptic('tick')");
		expect(block).not.toContain("this.stops('fontScale'");
		expect(block).toContain("fontScaleLabelForIndex");
		expect(block).toContain("ForEach([0, 1, 2, 3, 4]");
	});
});

describe("Wave-10 Stream 10A: Native 3-slide MuseOnboarding + replay + geometryTransition", () => {
	test("MuseOnboarding is ArkUI V2, swipeable 3-slide with Particle starlight, ambient float, work mode choice, alerts toggle, and zero rAF loops", () => {
		expect(ONBOARDING).toContain("@ComponentV2");
		expect(ONBOARDING).toContain("Swiper(this.swiperController)");
		expect(ONBOARDING).toContain("Particle({");
		expect(ONBOARDING).toContain("ParticleType.POINT");
		expect(ONBOARDING).toContain(".systemMaterial(this.surfaceMaterial())");
		expect(ONBOARDING).toContain("playMode: PlayMode.Alternate");
		expect(ONBOARDING).toContain("slideOneVisual()");
		expect(ONBOARDING).toContain("slideTwoVisual()");
		expect(ONBOARDING).toContain("slideThreeInteractive()");
		expect(ONBOARDING).toContain("local-workbench");
		expect(ONBOARDING).toContain("Toggle({ type: ToggleType.Switch, isOn: this.alertsEnabled })");
		expect(ONBOARDING).toContain(".geometryTransition(this.heroGeometryId)");
		expect(ONBOARDING).not.toContain("requestAnimationFrame");
		expect(ONBOARDING).not.toContain("setInterval");
	});

	test("cold-start onboardingDone persistence and Settings replay wiring exist", () => {
		expect(INDEX).toContain("this.onboardingOpen = PrefsStore.get('onboardingDone', '0') !== '1'");
		expect(INDEX).toContain("PrefsStore.set('onboardingDone', '1')");
		expect(INDEX).toContain("onReplayOnboarding: (): void => this.replayOnboarding()");
		expect(INDEX).toContain("MuseOnboarding({");
		expect(SETTINGS).toContain("app.string.guide_entry_title");
		expect(SETTINGS).toContain("this.onReplayOnboarding()");
	});
});

describe("Wave-10 Stream 10A: Refactored Connect 3-card deck, light-sense & geometryTransition", () => {
	test("Connect screen uses elevated Scan QR tile + side-by-side Pair & Link glass tiles with geometryTransition", () => {
		const start = INDEX.indexOf("connectMethodGroup() {");
		const end = INDEX.indexOf("private connectSheetOptions", start);
		const block = INDEX.slice(start, end);
		expect(block).toContain("app.string.connect_scan_sub");
		expect(block).toContain("Row({ space: 10 })");
		expect(block).toContain("app.string.connect_pair_short");
		expect(block).toContain("app.string.connect_link_short");
		expect(block).toContain(".systemMaterial(this.surfaceMaterial())");
		expect(block).toContain(".geometryTransition(");
	});

	test("sideRail and Settings subpage hero drill-in carry immersive light-sense & geometryTransition", () => {
		const railStart = INDEX.indexOf("sideRail() {");
		const railEnd = INDEX.indexOf("\n\t@Builder\n\tsideRailItem(", railStart);
		expect(railEnd).toBeGreaterThan(railStart);
		expect(INDEX.slice(railStart, railEnd)).toContain(".systemMaterial(this.surfaceMaterial())");
		expect(SETTINGS).toContain(".geometryTransition(");
	});
});

describe("Wave-10 Stream 10A: HarmonyOS Intents Kit / Xiaoyi integration", () => {
	test("insight_intent.json registers AskMusePi, ContinueSession, and OpenCodeWorkbench", () => {
		expect(existsSync(join(ENTRY_ETS, "entryability/MuseInsightIntentExecutor.ets"))).toBe(true);
		const names = INSIGHT_INTENT_JSON.insightIntents.map(item => item.intentName);
		expect(names).toEqual(["AskMusePi", "ContinueSession", "OpenCodeWorkbench"]);
		for (const item of INSIGHT_INTENT_JSON.insightIntents) {
			expect(item.srcEntry).toBe("./ets/entryability/MuseInsightIntentExecutor.ets");
			expect(item.uiAbility?.ability).toBe("EntryAbility");
			expect(item.uiAbility?.executeMode).toContain("foreground");
		}
	});

	test("MuseInsightIntentExecutor maps all 3 intents to unified musepi://intent routes", () => {
		expect(intentPure.buildIntentDeepLink("OpenCodeWorkbench", {})).toBe("musepi://intent?action=workbench");
		expect(intentPure.buildIntentDeepLink("ContinueSession", { sessionId: "sess_42" })).toBe(
			"musepi://intent?action=continue&sessionId=sess_42",
		);
		expect(intentPure.buildIntentDeepLink("AskMusePi", { prompt: "fix tests" })).toBe(
			"musepi://intent?action=ask&prompt=fix%20tests",
		);
		expect(intentPure.buildIntentDeepLink("UnknownIntent", {})).toBe("");
		expect(INDEX).toContain("uri.startsWith('musepi://intent?action=workbench')");
	});
});

describe("Wave-10 Stream 10A: Bilingual string parity (base vs en_US)", () => {
	test("every Wave-10 key exists in both base and en_US string.json", () => {
		const baseKeys = new Set(BASE_STRINGS.string.map(s => s.name));
		const enKeys = new Set(EN_STRINGS.string.map(s => s.name));
		const baseOnlyAllow = new Set(["module_desc", "ability_desc"]);
		const missingInEn = [...baseKeys].filter(k => !enKeys.has(k) && !baseOnlyAllow.has(k));
		const missingInBase = [...enKeys].filter(k => !baseKeys.has(k));
		expect(missingInEn).toEqual([]);
		expect(missingInBase).toEqual([]);
	});
});
