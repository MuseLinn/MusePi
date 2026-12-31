import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const ENTRY_ETS = join(HARMONY, "entry/src/main/ets");
const MODULE_JSON5 = readFileSync(join(HARMONY, "entry/src/main/module.json5"), "utf8");
const INDEX = readFileSync(join(ENTRY_ETS, "pages/Index.ets"), "utf8");
const SETTINGS = readFileSync(join(ENTRY_ETS, "components/MuseSettings.ets"), "utf8");
const ENTRY_ABILITY = readFileSync(join(ENTRY_ETS, "entryability/EntryAbility.ets"), "utf8");
const WINDOW_STATE = readFileSync(join(ENTRY_ETS, "common/window-state.ets"), "utf8");
const PREFS_SRC = readFileSync(join(ENTRY_ETS, "common/prefs.ets"), "utf8");
const USER_AUTH_SRC = readFileSync(join(ENTRY_ETS, "common/user-auth.ets"), "utf8");
const FONT_SCALE_SRC = readFileSync(join(ENTRY_ETS, "common/font-scale.ets"), "utf8");
const SPEECH_SRC = readFileSync(join(ENTRY_ETS, "common/speech-engine.ets"), "utf8");
const BASE_STRINGS = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/base/element/string.json"), "utf8"),
) as { string: Array<{ name: string; value: string }> };
const EN_STRINGS = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/en_US/element/string.json"), "utf8"),
) as { string: Array<{ name: string; value: string }> };

function stripImportsAndExports(src: string): string {
	return src.replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, "").replace(/^export\s+(default\s+)?/gm, "");
}

interface UserAuthPure {
	USER_AUTH_SUCCESS_CODE: number;
	USER_AUTH_NOT_ENROLLED_CODE: number;
	isAuthSuccessCode(code: number): boolean;
	resolveAuthPromptTitle(title?: string, isZh?: boolean, subtitle?: string): string;
	formatAuthMethodsSummary(types: string[], isZh: boolean): string;
}

function loadUserAuthPure(): UserAuthPure {
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(stripImportsAndExports(USER_AUTH_SRC));
	const factory = new Function(
		"userAuth",
		"cryptoFramework",
		"hilog",
		`${js}\nreturn { USER_AUTH_SUCCESS_CODE, USER_AUTH_NOT_ENROLLED_CODE, isAuthSuccessCode, resolveAuthPromptTitle, formatAuthMethodsSummary };`,
	) as (ua: unknown, cf: unknown, hl: unknown) => UserAuthPure;
	return factory({}, {}, { info: () => {}, warn: () => {} });
}

interface FontScaleWave12Pure {
	FONT_SCALE_STOPS: number[];
	FONT_SCALE_STOP_STRINGS: string[];
	FONT_SCALE_DEFAULT: number;
	fontScaleStepOf(value: string): number;
	resolveSystemFontStep(scale: number): number;
	effectiveFontScaleStep(stored: string, followSystem: boolean, systemScale: number): number;
	scaledFontSize(base: number, step: number): number;
}

function loadFontScaleWave12Pure(): FontScaleWave12Pure {
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(stripImportsAndExports(FONT_SCALE_SRC));
	const factory = new Function(
		`${js}\nreturn { FONT_SCALE_STOPS, FONT_SCALE_STOP_STRINGS, FONT_SCALE_DEFAULT, fontScaleStepOf, resolveSystemFontStep, effectiveFontScaleStep, scaledFontSize };`,
	) as () => FontScaleWave12Pure;
	return factory();
}

interface SpeechWave12Pure {
	SPEECH_SPEED_MIN: number;
	SPEECH_SPEED_MAX: number;
	SPEECH_PITCH_MIN: number;
	SPEECH_PITCH_MAX: number;
	clampSpeechSpeed(speed: number): number;
	clampSpeechPitch(pitch: number): number;
	parseSpeechRate(raw: string, fallback: number): number;
	resolveEffectiveSpeechParams(
		style: string,
		speed?: number,
		pitch?: number,
	): { style: string; speed: number; pitch: number; volume: number };
	formatSpeechSpeakerLabel(person: number, language: string, gender: string, description: string): string;
	normalizeDiscoveredVoices(
		rawList: Array<{
			person: number;
			language: string;
			gender: string;
			style: string;
			description: string;
			status?: string;
		}>,
	): Array<{ person: number; language: string; label: string; status: string }>;
}

function loadSpeechWave12Pure(): SpeechWave12Pure {
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(stripImportsAndExports(SPEECH_SRC));
	const factory = new Function(
		"speechRecognizer",
		"textToSpeech",
		"TextReader",
		"audio",
		"abilityAccessCtrl",
		"hilog",
		`${js}\nreturn { SPEECH_SPEED_MIN, SPEECH_SPEED_MAX, SPEECH_PITCH_MIN, SPEECH_PITCH_MAX, clampSpeechSpeed, clampSpeechPitch, parseSpeechRate, resolveEffectiveSpeechParams, formatSpeechSpeakerLabel, normalizeDiscoveredVoices };`,
	) as (...args: unknown[]) => SpeechWave12Pure;
	return factory({}, {}, {}, {}, {}, { info: () => {}, warn: () => {} });
}

const userAuthPure = loadUserAuthPure();
const fontScalePure = loadFontScaleWave12Pure();
const speechPure = loadSpeechWave12Pure();

describe("Wave-12 Stream 12D: Native @kit.UserAuthenticationKit Biometric Auth", () => {
	test("declares ohos.permission.ACCESS_BIOMETRIC in module.json5 and implements common/user-auth.ets", () => {
		expect(existsSync(join(ENTRY_ETS, "common/user-auth.ets"))).toBe(true);
		expect(MODULE_JSON5).toContain('"name": "ohos.permission.ACCESS_BIOMETRIC"');
		expect(MODULE_JSON5).toContain('"reason": "$string:perm_biometric_reason"');

		expect(USER_AUTH_SRC).toContain("import { userAuth } from '@kit.UserAuthenticationKit';");
		expect(USER_AUTH_SRC).toContain("userAuth.UserAuthType.FACE");
		expect(USER_AUTH_SRC).toContain("userAuth.UserAuthType.FINGERPRINT");
		expect(USER_AUTH_SRC).toContain("userAuth.UserAuthType.PIN");
		expect(USER_AUTH_SRC).toContain("userAuth.getAvailableStatus(");
		expect(USER_AUTH_SRC).toContain("userAuth.getUserAuthInstance(");
		expect(USER_AUTH_SRC).toContain("export function isSystemAuthAvailable(): boolean");
		expect(USER_AUTH_SRC).toContain("export async function authenticateUser(");
	});

	test("pure auth helpers validate success code, prompt titles, and enrolled method summaries", () => {
		expect(userAuthPure.isAuthSuccessCode(12500000)).toBe(true);
		expect(userAuthPure.isAuthSuccessCode(12500003)).toBe(false);
		expect(userAuthPure.isAuthSuccessCode(12500010)).toBe(false);

		expect(userAuthPure.resolveAuthPromptTitle(undefined, true)).toContain("验证身份");
		expect(userAuthPure.resolveAuthPromptTitle("   ", false)).toBe("Authenticate to connect");
		expect(userAuthPure.resolveAuthPromptTitle("Unlock MusePi", false)).toBe("Unlock MusePi");
		expect(userAuthPure.resolveAuthPromptTitle("Unlock MusePi", false, "Remote computer")).toBe(
			"Unlock MusePi — Remote computer",
		);

		expect(userAuthPure.formatAuthMethodsSummary(["face", "fingerprint", "pin"], true)).toBe(
			"人脸 / 指纹 / 锁屏密码",
		);
		expect(userAuthPure.formatAuthMethodsSummary(["fingerprint", "pin"], false)).toBe("Fingerprint / PIN");
		expect(userAuthPure.formatAuthMethodsSummary([], true)).toContain("未设置");
	});

	test("exposes authenticate() on harmonyNative bridge, adds Require Auth toggle in Computers, and guards remote connections", () => {
		expect(PREFS_SRC).toContain("'requireAuth'");
		expect(INDEX).toContain("authenticate: (title?: string, subtitle?: string) => Promise<boolean>;");
		expect(INDEX).toContain(
			"authenticate: (title?: string, subtitle?: string): Promise<boolean> => this.authenticateNative(title, subtitle)",
		);
		expect(INDEX).toContain("'authenticate'");
		expect(INDEX).toContain("private async verifyConnectionAuth(");
		expect(INDEX).toContain("if (!isSystemAuthAvailable())");
		expect(INDEX).toContain("private async connectHostGuarded(id: string): Promise<void>");

		// Verify remote pair, link, scan, and saved-host paths all invoke verifyConnectionAuth
		const pairBlock = INDEX.slice(
			INDEX.indexOf("private async submitPairSheet()"),
			INDEX.indexOf("private async submitLinkSheet()"),
		);
		expect(pairBlock).toContain("await this.verifyConnectionAuth()");

		const linkBlock = INDEX.slice(
			INDEX.indexOf("private async submitLinkSheet()"),
			INDEX.indexOf("sheetBody()", INDEX.indexOf("private async submitLinkSheet()")),
		);
		expect(linkBlock).toContain("await this.verifyConnectionAuth()");

		const compStart = SETTINGS.indexOf("computersPage() {");
		const compEnd = SETTINGS.indexOf("diagnosticsPage() {", compStart);
		const compBlock = SETTINGS.slice(compStart, compEnd);
		expect(compBlock).toContain("app.string.auth_require_title");
		expect(compBlock).toContain("Toggle({ type: ToggleType.Switch, isOn: this.requireAuth })");
		expect(compBlock).toContain("sys.symbol.lock_shield_fill");
	});
});

describe("Wave-12 Stream 12D: Merged Appearance + Interface Material & 5-Stop Font Size + Follow System", () => {
	test("5-stop font scale arithmetic, legacy '13' migration, and HarmonyOS system fontSizeScale mapping", () => {
		expect(fontScalePure.FONT_SCALE_STOPS).toEqual([12, 14, 15, 17, 19]);
		expect(fontScalePure.FONT_SCALE_STOP_STRINGS).toEqual(["12", "14", "15", "17", "19"]);
		expect(fontScalePure.fontScaleStepOf("12")).toBe(12);
		expect(fontScalePure.fontScaleStepOf("13")).toBe(14);
		expect(fontScalePure.fontScaleStepOf("14")).toBe(14);
		expect(fontScalePure.fontScaleStepOf("15")).toBe(15);
		expect(fontScalePure.fontScaleStepOf("17")).toBe(17);
		expect(fontScalePure.fontScaleStepOf("19")).toBe(19);
		expect(fontScalePure.fontScaleStepOf("99")).toBe(15);

		expect(fontScalePure.resolveSystemFontStep(0.85)).toBe(12);
		expect(fontScalePure.resolveSystemFontStep(0.92)).toBe(14);
		expect(fontScalePure.resolveSystemFontStep(1.0)).toBe(15);
		expect(fontScalePure.resolveSystemFontStep(1.15)).toBe(17);
		expect(fontScalePure.resolveSystemFontStep(1.3)).toBe(19);

		expect(fontScalePure.effectiveFontScaleStep("12", true, 1.3)).toBe(19);
		expect(fontScalePure.effectiveFontScaleStep("12", false, 1.3)).toBe(12);
		expect(fontScalePure.scaledFontSize(15, 19)).toBe(19);
		expect(fontScalePure.scaledFontSize(15, 12)).toBe(12);
	});

	test("EntryAbility & WindowState propagate HarmonyOS system Configuration.fontSizeScale", () => {
		expect(WINDOW_STATE).toContain("@Trace systemFontScale: number = 1.0;");
		expect(ENTRY_ABILITY).toContain("this.publishFontSizeScale(this.context.config.fontSizeScale);");
		expect(ENTRY_ABILITY).toContain("this.publishFontSizeScale(newConfig.fontSizeScale);");
		expect(INDEX).toContain("@Monitor('window.systemFontScale')");
		expect(INDEX).toContain("systemFontScale: this.window.systemFontScale");
		expect(PREFS_SRC).toContain("'fontFollowSystem'");
	});

	test("Interface Material is merged into appearancePage, sidebar has 9 clean rows, and tabbar redirects to appearance", () => {
		const appStart = SETTINGS.indexOf("appearancePage() {");
		const appEnd = SETTINGS.indexOf("languagePage() {", appStart);
		const appBlock = SETTINGS.slice(appStart, appEnd);

		expect(appBlock).toContain("app.string.font_follow_system");
		expect(appBlock).toContain("Toggle({ type: ToggleType.Switch, isOn: this.fontFollowSystem })");
		expect(appBlock).toContain("max: 4,");
		expect(appBlock).toContain("ForEach([0, 1, 2, 3, 4]");
		expect(appBlock).toContain("app.string.settings_material");
		expect(appBlock).toContain("ForEach(MATERIAL_OPTIONS,");
		expect(appBlock).toContain("this.stops('material'");

		// Sidebar sectionList has 15 categorized items (8 core + 3 Wave-15 Models & Usage + 4 Agent Capabilities & Sync; tabbar & language folded into appearance)
		const listStart = SETTINGS.indexOf("sectionList() {");
		const listEnd = SETTINGS.indexOf("private copyDiagnostics()", listStart);
		const listBlock = SETTINGS.slice(listStart, listEnd);
		expect(listBlock).not.toContain("'tabbar'");
		expect(listBlock).not.toContain("'language'");
		const rowCount = (listBlock.match(/this\.(navRow|workbenchNavRow)\(/g) ?? []).length;
		expect(rowCount).toBe(15);

		// Phone hubPage also has NO separate 'tabbar' or 'language' row
		const hubStart = SETTINGS.indexOf("hubPage() {");
		const hubEnd = SETTINGS.indexOf("private sessionsValue()", hubStart);
		const hubBlock = SETTINGS.slice(hubStart, hubEnd);
		expect(hubBlock).not.toContain("'tabbar'");
		expect(hubBlock).not.toContain("'language'");

		// Backward compatibility redirect for 'tabbar' and 'language'
		expect(SETTINGS).toContain(
			"if (this.page === 'appearance' || this.page === 'tabbar' || this.page === 'language')",
		);
		expect(SETTINGS).toContain(
			"const resolved = target === 'tabbar' || target === 'language' ? 'appearance' : target;",
		);
		expect(INDEX).toContain("this.settingsPage = (page === 'tabbar' || page === 'language') ? 'appearance' : page;");
	});
});

describe("Wave-12 Stream 12D: Friendly '使用指南 / How MusePi works' Entry", () => {
	test("aboutPage and diagnosticsPage render warm guideEntryCard with wand_and_stars sparkle symbol", () => {
		expect(SETTINGS).toContain("guideEntryCard()");
		expect(SETTINGS).toContain("sys.symbol.wand_and_stars");
		expect(SETTINGS).toContain("app.string.guide_entry_title");
		expect(SETTINGS).toContain("app.string.guide_entry_sub");
		expect(SETTINGS).toContain("this.onReplayOnboarding()");

		const diagStart = SETTINGS.indexOf("diagnosticsPage() {");
		const diagEnd = SETTINGS.indexOf("aboutPage() {", diagStart);
		expect(SETTINGS.slice(diagStart, diagEnd)).toContain("this.guideEntryCard()");

		const aboutStart = SETTINGS.indexOf("aboutPage() {");
		const aboutEnd = SETTINGS.indexOf("guideEntryCard() {", aboutStart);
		expect(SETTINGS.slice(aboutStart, aboutEnd)).toContain("this.guideEntryCard()");
	});
});

describe("Wave-12 Stream 12D: Rich CoreSpeechKit TTS, SpeechKit TextReader & SpeechRecognizer Voice Upgrade", () => {
	test("speed/pitch clamping and discovered speaker normalization work cleanly", () => {
		expect(speechPure.SPEECH_SPEED_MIN).toBe(0.5);
		expect(speechPure.SPEECH_SPEED_MAX).toBe(2.0);
		expect(speechPure.clampSpeechSpeed(0.1)).toBe(0.5);
		expect(speechPure.clampSpeechSpeed(3.2)).toBe(2.0);
		expect(speechPure.clampSpeechSpeed(1.35)).toBe(1.35);
		expect(speechPure.clampSpeechPitch(0.2)).toBe(0.5);
		expect(speechPure.clampSpeechPitch(2.5)).toBe(2.0);
		expect(speechPure.parseSpeechRate("1.4", 1.0)).toBe(1.4);
		expect(speechPure.parseSpeechRate("bad", 0.9)).toBe(0.9);

		const merged = speechPure.resolveEffectiveSpeechParams("warm", 1.4, 1.1);
		expect(merged.speed).toBe(1.4);
		expect(merged.pitch).toBe(1.1);

		const voices = speechPure.normalizeDiscoveredVoices([
			{
				person: 13,
				language: "zh-CN",
				gender: "Female",
				style: "interaction-broadcast",
				description: "",
				status: "INSTALLED",
			},
			{
				person: 13,
				language: "zh-CN",
				gender: "Female",
				style: "interaction-broadcast",
				description: "",
				status: "INSTALLED",
			},
			{
				person: 21,
				language: "zh-CN",
				gender: "Male",
				style: "interaction-broadcast",
				description: "",
				status: "GA",
			},
			{
				person: 8,
				language: "en-US",
				gender: "Female",
				style: "interaction-broadcast",
				description: "",
				status: "INSTALLED",
			},
			{
				person: 99,
				language: "zh-CN",
				gender: "Male",
				style: "interaction-broadcast",
				description: "Retired",
				status: "EOM",
			},
		]);
		expect(voices.length).toBe(3);
		expect(voices[0]?.label).toContain("聆小珊");
		expect(voices[1]?.label).toContain("聆飞哲");
		expect(voices[2]?.label).toContain("Laura");
	});

	test("speech-engine.ets wires @kit.CoreSpeechKit (TTS + speechRecognizer) and @kit.SpeechKit (TextReader)", () => {
		expect(SPEECH_SRC).toContain("import { speechRecognizer, textToSpeech } from '@kit.CoreSpeechKit';");
		expect(SPEECH_SRC).toContain("import { TextReader } from '@kit.SpeechKit';");
		expect(SPEECH_SRC).toContain("import { audio } from '@kit.AudioKit';");
		expect(SPEECH_SRC).toContain("export class MuseTextReaderController");
		expect(SPEECH_SRC).toContain("TextReader.init(");
		expect(SPEECH_SRC).toContain("TextReader.start(");
		expect(SPEECH_SRC).toContain("export class MuseSpeechRecognizer");
		expect(SPEECH_SRC).toContain("speechRecognizer.createEngine(");
		expect(SPEECH_SRC).toContain("listLanguages(");
		expect(SPEECH_SRC).toContain("startListening(");
		expect(SPEECH_SRC).toContain("audio.createAudioCapturer(");
		expect(ENTRY_ABILITY).toContain("WindowManager.setWindowStage(windowStage)");

		const voiceStart = SETTINGS.indexOf("voicePage() {");
		const voiceEnd = SETTINGS.indexOf("workbenchPage() {", voiceStart);
		const voiceBlock = SETTINGS.slice(voiceStart, voiceEnd);
		expect(voiceBlock).toContain("app.string.voice_speaker_title");
		expect(voiceBlock).toContain("app.string.voice_speed_title");
		expect(voiceBlock).toContain("app.string.voice_pitch_title");
		expect(voiceBlock).toContain("app.string.voice_textreader_btn");
		expect(voiceBlock).toContain("app.string.voice_input_title");
		expect(voiceBlock).toContain("app.string.voice_input_test_btn");
		expect(voiceBlock).toContain("toggleDictationTest()");
		expect(voiceBlock).toContain("launchTextReaderPreview()");
	});
});

describe("Wave-12 Stream 12D: Bilingual string parity (base vs en_US)", () => {
	test("every Wave-12 string key exists in both base and en_US string.json", () => {
		const baseMap = new Map(BASE_STRINGS.string.map(s => [s.name, s.value]));
		const enMap = new Map(EN_STRINGS.string.map(s => [s.name, s.value]));
		const required = [
			"perm_biometric_reason",
			"font_xs",
			"font_xl",
			"font_follow_system",
			"auth_section_title",
			"auth_require_title",
			"auth_require_sub",
			"auth_status_ready",
			"auth_status_not_enrolled",
			"guide_entry_title",
			"guide_entry_sub",
			"voice_speaker_title",
			"voice_speed_title",
			"voice_pitch_title",
			"voice_textreader_btn",
			"voice_input_title",
			"voice_input_test_btn",
		];
		for (const key of required) {
			expect(baseMap.get(key), `missing base ${key}`).toBeTruthy();
			expect(enMap.get(key), `missing en_US ${key}`).toBeTruthy();
		}
		expect(baseMap.get("auth_require_title")).toBe("连接前需要身份验证");
		expect(enMap.get("auth_require_title")).toBe("Require authentication");
		expect(baseMap.get("guide_entry_title")).toBe("使用指南");
		expect(enMap.get("guide_entry_title")).toBe("How MusePi works");
		expect(baseMap.get("font_follow_system")).toBe("跟随系统字号");
		expect(enMap.get("font_follow_system")).toBe("Follow system text size");

		const baseOnlyAllow = new Set(["module_desc", "ability_desc"]);
		const missingInEn = [...baseMap.keys()].filter(k => !enMap.has(k) && !baseOnlyAllow.has(k));
		const missingInBase = [...enMap.keys()].filter(k => !baseMap.has(k));
		expect(missingInEn).toEqual([]);
		expect(missingInBase).toEqual([]);
	});
});
