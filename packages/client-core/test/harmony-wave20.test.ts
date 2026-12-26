import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const ENTRY_ETS = join(HARMONY, "entry/src/main/ets");
const INDEX = readFileSync(join(ENTRY_ETS, "pages/Index.ets"), "utf8");
const SETTINGS = readFileSync(join(ENTRY_ETS, "components/MuseSettings.ets"), "utf8");
const SEARCH_SRC = readFileSync(join(ENTRY_ETS, "common/settings-search.ets"), "utf8");
const BASE_STRINGS = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/base/element/string.json"), "utf8"),
) as { string: Array<{ name: string; value: string }> };
const EN_STRINGS = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/en_US/element/string.json"), "utf8"),
) as { string: Array<{ name: string; value: string }> };

function stripImportsAndExports(src: string): string {
	return src.replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, "").replace(/^export\s+(default\s+)?/gm, "");
}

interface SettingsSearchWave20Pure {
	ACTIONABLE_SETTINGS_META: Array<{
		key: string;
		titleZh: string;
		titleEn: string;
		targetPage: string;
		options: Array<{ value: string; labelZh: string; labelEn: string }>;
	}>;
	isValidSettingsSection(section: string): boolean;
	getActionableSettingMeta(key: string): { key: string; options: Array<{ value: string }> } | null;
	validateProposalValue(key: string, value: string): string | null;
	formatSettingTitle(key: string, isZh: boolean): string;
	formatSettingOptionLabel(key: string, value: string, isZh: boolean): string;
	buildSettingsAgentPrompt(
		query: string,
		current: {
			theme: string;
			accent: string;
			locale: string;
			fontScale: string;
			requireAuth: string;
			notifyDnd: string;
		},
		isZh: boolean,
	): string;
	parseSettingsAgentResponse(
		raw: string,
		fallbackModel: string,
	): {
		kind: string;
		reply: string;
		proposals: Array<{ key: string; value: string; reason: string }>;
		section: string;
		model: string;
		errorCode: string;
	};
}

function loadSearchWave20(): SettingsSearchWave20Pure {
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(stripImportsAndExports(SEARCH_SRC));
	const factory = new Function(
		`${js}
return {
	ACTIONABLE_SETTINGS_META,
	isValidSettingsSection,
	getActionableSettingMeta,
	validateProposalValue,
	formatSettingTitle,
	formatSettingOptionLabel,
	buildSettingsAgentPrompt,
	parseSettingsAgentResponse,
};`,
	) as () => SettingsSearchWave20Pure;
	return factory();
}

const search = loadSearchWave20();

describe("Wave-20 Stream 20E: Settings Agent Pure Contract", () => {
	test("exposes all 6 actionable HarmonyOS settings and validates values canonically", () => {
		const keys = search.ACTIONABLE_SETTINGS_META.map(m => m.key);
		expect(keys).toEqual(["theme", "accent", "locale", "fontScale", "requireAuth", "notifyDnd"]);

		expect(search.validateProposalValue("theme", "DARK")).toBe("dark");
		expect(search.validateProposalValue("theme", "sepia")).toBeNull();
		expect(search.validateProposalValue("accent", "ocean")).toBe("ocean");
		expect(search.validateProposalValue("accent", "neon")).toBeNull();
		expect(search.validateProposalValue("locale", "zh")).toBe("zh-CN");
		expect(search.validateProposalValue("locale", "en")).toBe("en-US");
		expect(search.validateProposalValue("fontScale", "17")).toBe("17");
		expect(search.validateProposalValue("fontScale", "99")).toBeNull();
		expect(search.validateProposalValue("requireAuth", "true")).toBe("1");
		expect(search.validateProposalValue("requireAuth", "off")).toBe("0");
		expect(search.validateProposalValue("notifyDnd", "on")).toBe("1");
		expect(search.validateProposalValue("notifyDnd", "false")).toBe("0");

		expect(search.formatSettingTitle("theme", true)).toBe("外观主题");
		expect(search.formatSettingOptionLabel("accent", "ocean", true)).toBe("海洋蓝");
		expect(search.formatSettingOptionLabel("fontScale", "17", false)).toBe("17 L");
		expect(search.isValidSettingsSection("appearance")).toBe(true);
		expect(search.isValidSettingsSection("nonexistent")).toBe(false);
	});

	test("buildSettingsAgentPrompt embeds current state and strict JSON response contract", () => {
		const prompt = search.buildSettingsAgentPrompt(
			"护眼一点并放大字体",
			{
				theme: "light",
				accent: "theme",
				locale: "zh-CN",
				fontScale: "15",
				requireAuth: "0",
				notifyDnd: "0",
			},
			true,
		);
		expect(prompt).toContain("theme (current=light)");
		expect(prompt).toContain("fontScale (current=15)");
		expect(prompt).toContain("requireAuth (current=0)");
		expect(prompt).toContain("notifyDnd (current=0)");
		expect(prompt).toContain('"kind":"proposal"|"answer"|"navigate"');
		expect(prompt).toContain("Simplified Chinese");
		expect(prompt).toContain("护眼一点并放大字体");
	});

	test("parseSettingsAgentResponse handles proposal, double-encoded ArkWeb JSON, fenced JSON, navigate, answer, offline, and error safely", () => {
		const proposalRaw = JSON.stringify({
			kind: "proposal",
			reply: "已为你推荐深色与大字号",
			proposals: [
				{ key: "theme", value: "dark", reason: "降低眩光" },
				{ key: "fontScale", value: 17, reason: "阅读更清晰" },
				{ key: "theme", value: "light", reason: "duplicate ignored" },
				{ key: "unknownKey", value: "foo", reason: "invalid ignored" },
			],
			section: "appearance",
		});
		const parsed = search.parseSettingsAgentResponse(JSON.stringify(proposalRaw), "openai/gpt-4o-mini");
		expect(parsed.kind).toBe("proposal");
		expect(parsed.model).toBe("openai/gpt-4o-mini");
		expect(parsed.proposals).toHaveLength(2);
		expect(parsed.proposals[0]).toEqual({ key: "theme", value: "dark", reason: "降低眩光" });
		expect(parsed.proposals[1]).toEqual({ key: "fontScale", value: "17", reason: "阅读更清晰" });

		const fenced = search.parseSettingsAgentResponse(
			'```json\n{"kind":"navigate","reply":"前往模型设置","section":"models"}\n```',
			"fast",
		);
		expect(fenced.kind).toBe("navigate");
		expect(fenced.section).toBe("models");

		const invalidProposalFallback = search.parseSettingsAgentResponse(
			JSON.stringify({ kind: "proposal", reply: "暂时无需改动", proposals: [{ key: "bad", value: "x" }] }),
			"auto",
		);
		expect(invalidProposalFallback.kind).toBe("answer");
		expect(invalidProposalFallback.reply).toBe("暂时无需改动");

		const plainText = search.parseSettingsAgentResponse("你可以打开外观设置调整。", "balanced");
		expect(plainText.kind).toBe("answer");
		expect(plainText.reply).toBe("你可以打开外观设置调整。");

		const offline = search.parseSettingsAgentResponse(
			JSON.stringify({ kind: "offline", errorCode: "offline" }),
			"auto",
		);
		expect(offline.kind).toBe("offline");
		expect(offline.errorCode).toBe("offline");

		const empty = search.parseSettingsAgentResponse("null", "auto");
		expect(empty.kind).toBe("error");
		expect(empty.errorCode).toBe("empty_response");
	});
});

describe("Wave-20 Stream 20E: Strict Local vs Explicit AI UI & Bridge Separation", () => {
	test("MuseSettings separates typing (local filter only) from explicit ↑/Enter AI submission and renders all lifecycle cards", () => {
		const barStart = SETTINGS.indexOf("settingsSearchBar() {");
		const barEnd = SETTINGS.indexOf("private suggestionSymbol(", barStart);
		const barBlock = SETTINGS.slice(barStart, barEnd);

		expect(barBlock).toContain("sys.symbol.arrow_up");
		expect(barBlock).toContain("ButtonType.Circle");
		expect(barBlock).toContain("submitSettingsQueryToAgent()");
		expect(barBlock).not.toContain("matchLocalSettingIntent");
		expect(barBlock).not.toContain("executeLocalSettingIntent");

		expect(SETTINGS).toContain("app.string.settings_search_local_matches");
		expect(SETTINGS).toContain("this.aiState = 'thinking';");
		expect(SETTINGS).toContain("LoadingProgress()");
		expect(SETTINGS).toContain("app.string.settings_ai_cancel");
		expect(SETTINGS).toContain("aiProposalStateView()");
		expect(SETTINGS).toContain("aiAnswerStateView()");
		expect(SETTINGS).toContain("aiOfflineOrErrorStateView()");
		expect(SETTINGS).toContain("app.string.settings_ai_proposal_badge");
		expect(SETTINGS).toContain("app.string.settings_ai_reply_badge");
		expect(SETTINGS).toContain("app.string.settings_ai_apply_btn");
		expect(SETTINGS).toContain("app.string.settings_ai_offline_title");
		expect(SETTINGS).toContain("app.string.settings_ai_local_fallback_btn");
		expect(SETTINGS).toContain("this.applyAiProposals()");
		expect(SETTINGS).toContain("@Monitor('aiResultSeq')");
		expect(SETTINGS).toContain("onCancelSettingsAgent: () => void = () => {};");
		expect(SETTINGS).not.toContain("this.activeLocalSettingIntent() !== null");
	});

	test("Index.ets wires honest offline/error/bridge callback via reportSettingsAgentResult and never fakes an AI response", () => {
		expect(INDEX).toContain("reportSettingsAgentResult: (json: string, requestId: string) => void;");
		expect(INDEX).toContain("'reportSettingsAgentResult'");
		expect(INDEX).toContain("private askSettingsAgent(prompt: string, model: string): void");
		expect(INDEX).toContain("private cancelSettingsAgent(): void");
		expect(INDEX).toContain("errorCode: 'offline'");
		expect(INDEX).toContain("errorCode: 'bridge_unavailable'");
		expect(INDEX).toContain("errorCode: 'timeout'");
		expect(INDEX).toContain("window.__musepiSettingsAgent");
		expect(INDEX).toContain("window.harmonyNative.reportSettingsAgentResult");
		expect(INDEX).toContain("aiResultJson: this.settingsAgentResultJson");
		expect(INDEX).toContain("aiResultSeq: this.settingsAgentResultSeq");
		expect(INDEX).toContain("onCancelSettingsAgent: (): void => this.cancelSettingsAgent()");
		expect(INDEX).not.toContain("settings_ai_forwarded_toast");
	});

	test("all Wave-20 string keys exist in both base and en_US string.json with 1:1 parity", () => {
		const baseMap = new Map(BASE_STRINGS.string.map(s => [s.name, s.value]));
		const enMap = new Map(EN_STRINGS.string.map(s => [s.name, s.value]));
		const required = [
			"settings_search_local_matches",
			"settings_search_send_ai_a11y",
			"settings_ai_empty_hint",
			"settings_ai_thinking_suffix",
			"settings_ai_cancel",
			"settings_ai_proposal_badge",
			"settings_ai_reply_badge",
			"settings_ai_navigate_badge",
			"settings_ai_current_prefix",
			"settings_ai_apply_btn",
			"settings_ai_applied_badge",
			"settings_ai_open_section",
			"settings_ai_offline_title",
			"settings_ai_offline_desc",
			"settings_ai_error_title",
			"settings_ai_error_timeout",
			"settings_ai_error_generic",
			"settings_ai_retry",
			"settings_ai_local_fallback_badge",
			"settings_ai_local_fallback_btn",
			"settings_ai_dismiss",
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
