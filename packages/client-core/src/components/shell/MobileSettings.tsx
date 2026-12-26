import { GuiSelect, type SelectOption } from "@musepi/client-ui-primitives";
import type { LucideIcon } from "lucide-react";
import {
	AlertCircle,
	AudioLines,
	BarChart3,
	Bell,
	Check,
	ChevronLeft,
	ChevronRight,
	Cpu,
	Database,
	Info,
	Languages,
	LogOut,
	Mic,
	Monitor,
	Palette,
	Pencil,
	RefreshCw,
	Search,
	Server,
	ShieldCheck,
	Sparkles,
	Square,
	SunMoon,
	Terminal,
	Trash2,
	Type,
	Volume2,
	X,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { setLocale, type TranslationKey, t } from "../../i18n/index.js";
import { useLocale } from "../../i18n/use-locale.js";
import { useBackLayer } from "../../lib/back-stack";
import {
	isSystemAuthAvailable,
	readRequireAuthPref,
	requireSystemAuthIfEnabled,
	writeRequireAuthPref,
} from "../../lib/biometric-auth";
import { isHarmonyShell, isNativeShell } from "../../lib/capacitor";
import type { ConnectionPhase, SessionClient } from "../../lib/client";
import { hapticSemantic } from "../../lib/haptics";
import {
	hostIdForLink,
	hostSubtitle,
	loadResolvedHosts,
	type ResolvedHost,
	removeHost,
	renameHost,
} from "../../lib/hosts.js";
import {
	DEFAULT_LOCAL_RUNTIME_PORTS,
	LOCAL_RUNTIME_STATUS_EVENT,
	type LocalRuntimeProbeResult,
	readSavedLocalRuntimePort,
} from "../../lib/local-runtime";
import { readMobilePref, writeMobilePref } from "../../lib/mobile-prefs.js";
import { publishFontScalePref } from "../../lib/native-prefs";
import {
	getNativeSpeechCapabilities,
	type NativeDictationHandle,
	type NativeDictationState,
	type NativeSpeechCapabilities,
	speakNativeText,
	startNativeDictation,
	stopNativeDictation,
	stopNativeSpeaking,
} from "../../lib/native-speech";
import { TextSearchIndex } from "../../lib/text-search";
import {
	ACCENT_PRESETS,
	type AccentPreference,
	setAccentPreference,
	setThemePreference,
	type ThemePreference,
	useAccentPreference,
} from "../../lib/theme.js";
import { formatCompactCount } from "../../lib/usage-insights";
import { VoicePanel } from "../panels/VoicePanel";
import { LocalRuntimePanel } from "./LocalRuntimePanel";
import { MobileModelsUsagePanel, useMobileModelsSummary } from "./MobileModelsUsagePanel";
import { MOBILE_ONBOARDING_OPEN_EVENT, MobileOnboarding } from "./MobileOnboarding";
import { MuseBrandMark } from "./MuseBrandMark";
import { pressableProps } from "./Pressable";
import { Segmented } from "./Segmented";
import { ThemeToggle } from "./ThemeToggle";
import "../../styles/mobile-settings-split.css";

export type SettingsHeroVariant =
	| "appearance"
	| "providers"
	| "role-models"
	| "usage"
	| "local-linux"
	| "computers"
	| "notifications"
	| "voice"
	| "storage"
	| "about";

/** Bespoke pure-CSS animated atmospheric Hero Showcase card for MobileSettings
 *  sections and detail panes. Zero JS rAF; pauses cleanly under `.gui-motion-off`
 *  and `prefers-reduced-motion: reduce`. */
function SettingsHeroCard({
	variant,
	badge,
	compact = false,
}: {
	variant: SettingsHeroVariant;
	badge?: string;
	compact?: boolean;
}): ReactNode {
	const copy: Record<SettingsHeroVariant, { title: TranslationKey; desc: TranslationKey }> = {
		appearance: {
			title: "shell.settingsHeroAppearanceTitle",
			desc: "shell.settingsHeroAppearanceDesc",
		},
		providers: {
			title: "shell.settingsHeroProvidersTitle",
			desc: "shell.settingsHeroProvidersDesc",
		},
		"role-models": {
			title: "shell.settingsHeroRoleModelsTitle",
			desc: "shell.settingsHeroRoleModelsDesc",
		},
		usage: {
			title: "shell.settingsHeroUsageTitle",
			desc: "shell.settingsHeroUsageDesc",
		},
		"local-linux": {
			title: "shell.settingsHeroLocalTitle",
			desc: "shell.settingsHeroLocalDesc",
		},
		computers: {
			title: "shell.settingsHeroComputersTitle",
			desc: "shell.settingsHeroComputersDesc",
		},
		notifications: {
			title: "shell.settingsHeroNotificationsTitle",
			desc: "shell.settingsHeroNotificationsDesc",
		},
		voice: {
			title: "shell.settingsHeroVoiceTitle",
			desc: "shell.settingsHeroVoiceDesc",
		},
		storage: {
			title: "shell.settingsHeroStorageTitle",
			desc: "shell.settingsHeroStorageDesc",
		},
		about: {
			title: "shell.settingsHeroAboutTitle",
			desc: "shell.settingsHeroAboutDesc",
		},
	};
	const { title, desc } = copy[variant];

	return (
		<div
			className={`ms-hero-card ms-hero-card--${variant}${compact ? " ms-hero-card--compact" : ""}`}
			data-settings-hero={variant}
		>
			<div className="ms-hero-visual" aria-hidden="true">
				{variant === "appearance" && (
					<div className="ms-hero-appearance-stage">
						<span className="ms-hero-accent-orb" />
						<span className="ms-hero-glass-card ms-hero-glass-card--back" />
						<span className="ms-hero-glass-card ms-hero-glass-card--front">
							<Palette size={17} />
						</span>
					</div>
				)}
				{variant === "providers" && (
					<div className="ms-hero-providers-stage">
						<span className="ms-hero-provider-ring" />
						<span className="ms-hero-provider-core">
							<Server size={18} />
						</span>
						<span className="ms-hero-live-dot" />
					</div>
				)}
				{variant === "role-models" && (
					<div className="ms-hero-roles-stage">
						<span className="ms-hero-orbit-track">
							<span className="ms-hero-orbit-node" />
						</span>
						<span className="ms-hero-role-core">
							<Cpu size={18} />
						</span>
					</div>
				)}
				{variant === "usage" && (
					<div className="ms-hero-usage-stage">
						<span className="ms-hero-usage-glow" />
						<span className="ms-hero-usage-bar ms-hero-usage-bar--1" />
						<span className="ms-hero-usage-bar ms-hero-usage-bar--2" />
						<span className="ms-hero-usage-bar ms-hero-usage-bar--3" />
						<span className="ms-hero-usage-bar ms-hero-usage-bar--4" />
					</div>
				)}
				{variant === "local-linux" && (
					<div className="ms-hero-local-stage">
						<span className="ms-hero-beacon-ring ms-hero-beacon-ring--outer" />
						<span className="ms-hero-beacon-ring ms-hero-beacon-ring--inner" />
						<span className="ms-hero-beacon-core">
							<Terminal size={18} />
						</span>
					</div>
				)}
				{variant === "computers" && (
					<div className="ms-hero-computers-stage">
						<span className="ms-hero-orbit-track">
							<span className="ms-hero-orbit-node" />
						</span>
						<span className="ms-hero-shield-halo">
							<ShieldCheck size={18} />
						</span>
					</div>
				)}
				{variant === "notifications" && (
					<div className="ms-hero-notify-stage">
						<span className="ms-hero-notify-glow" />
						<span className="ms-hero-bell">
							<Bell size={19} />
						</span>
						<span className="ms-hero-live-dot" />
					</div>
				)}
				{variant === "voice" && (
					<div className="ms-hero-voice-stage">
						<span className="ms-hero-wave-bar ms-hero-wave-bar--1" />
						<span className="ms-hero-wave-bar ms-hero-wave-bar--2" />
						<span className="ms-hero-wave-bar ms-hero-wave-bar--3" />
						<span className="ms-hero-wave-bar ms-hero-wave-bar--4" />
					</div>
				)}
				{variant === "storage" && (
					<div className="ms-hero-storage-stage">
						<svg className="ms-hero-storage-svg" viewBox="0 0 48 48" width="48" height="48">
							<circle className="ms-hero-storage-track" cx="24" cy="24" r="18" />
							<circle className="ms-hero-storage-arc" cx="24" cy="24" r="18" />
						</svg>
						<span className="ms-hero-storage-ico">
							<Database size={16} />
						</span>
					</div>
				)}
				{variant === "about" && (
					<div className="ms-hero-about-stage">
						<span className="ms-hero-brand-halo" />
						<MuseBrandMark size={38} variant="orb" className="ms-hero-brand-orb" />
					</div>
				)}
			</div>
			<div className="ms-hero-copy">
				<div className="ms-hero-head">
					<span className="ms-hero-title">{t(title)}</span>
					{badge !== undefined && badge !== "" && <span className="ms-hero-pill">{badge}</span>}
				</div>
				<p className="ms-hero-desc">{t(desc)}</p>
			</div>
		</div>
	);
}

const INTERFACE_FONT_SCALE_KEY = "musepi-gui-font-scale";
const MOBILE_FONT_SCALE_EVENT = "musepi:mobile-font-scale";
const MOBILE_NOTIFY_SYNC_EVENT = "musepi:mobile-notify-sync";
type InterfaceFontScale = "13" | "15" | "17";

function storedInterfaceFontScale(): InterfaceFontScale {
	const stored = localStorage.getItem(INTERFACE_FONT_SCALE_KEY);
	return stored === "13" || stored === "17" ? stored : "15";
}

function applyInterfaceFontScale(value: InterfaceFontScale): void {
	document.documentElement.style.setProperty("--gui-font-scale", `${value}px`);
	localStorage.setItem(INTERFACE_FONT_SCALE_KEY, value);
	publishFontScalePref(value);
	window.dispatchEvent(new CustomEvent<InterfaceFontScale>(MOBILE_FONT_SCALE_EVENT, { detail: value }));
}

/** Mobile uses three readable stops but shares the desktop preference key and
 * CSS variable, so remote and desktop typography cannot drift apart. */
export function InterfaceFontSizeControl(): ReactNode {
	const [value, setValue] = useState<InterfaceFontScale>(storedInterfaceFontScale);
	useEffect(() => {
		document.documentElement.style.setProperty("--gui-font-scale", `${value}px`);
		localStorage.setItem(INTERFACE_FONT_SCALE_KEY, value);
		// Sync emission only (the application above is unchanged): on
		// HarmonyOS the shell mirrors this stop for its native surfaces.
		publishFontScalePref(value);
	}, [value]);

	useEffect(() => {
		const onSync = (event: Event): void => {
			const next = (event as CustomEvent<InterfaceFontScale>).detail;
			if (next === "13" || next === "15" || next === "17") setValue(next);
		};
		window.addEventListener(MOBILE_FONT_SCALE_EVENT, onSync);
		return () => window.removeEventListener(MOBILE_FONT_SCALE_EVENT, onSync);
	}, []);

	return (
		<Segmented
			className="sh-mobile-font-size"
			ariaLabel={t("settings.interfaceFontSize")}
			value={value}
			options={[
				{ value: "13", label: t("settings.fontSizeSmall") },
				{ value: "15", label: t("settings.fontSizeDefault") },
				{ value: "17", label: t("settings.fontSizeLarge") },
			]}
			onChange={next => setValue(next as InterfaceFontScale)}
		/>
	);
}

const TABBAR_MATERIAL_KEY = "musepi-tabbar-material";
type TabBarMaterial = "0" | "1" | "2" | "3";

/** HarmonyOS 7 immersive light-sense lets the user trade material thickness
 *  for battery. Four stops, mirroring the system settings language. */
export function TabBarMaterialControl(): ReactNode {
	const [value, setValue] = useState<TabBarMaterial>(() => {
		const stored = localStorage.getItem(TABBAR_MATERIAL_KEY);
		return stored === "1" || stored === "2" || stored === "3" ? stored : "0";
	});
	useEffect(() => {
		localStorage.setItem(TABBAR_MATERIAL_KEY, value);
		try {
			window.harmonyNative?.setTabBarMaterial?.(Number(value));
		} catch {
			// bridge absent — desktop web has no native bar
		}
	}, [value]);

	return (
		<Segmented
			className="sh-mobile-material"
			ariaLabel={t("settings.tabBarMaterial")}
			value={value}
			// Ordered by thickness, richest → lightest, so the stops read as a
			// gradient instead of an arbitrary list.
			options={[
				{ value: "1", label: t("settings.materialRegular") },
				{ value: "0", label: t("settings.materialBalanced") },
				{ value: "2", label: t("settings.materialThin") },
				{ value: "3", label: t("settings.materialUltraThin") },
			]}
			onChange={next => setValue(next as TabBarMaterial)}
		/>
	);
}

const ACCENT_LABEL: Record<Exclude<AccentPreference, "custom">, TranslationKey> = {
	theme: "settings.accentTheme",
	brand: "settings.accentBrand",
	mono: "settings.accentMono",
	ocean: "settings.accentOcean",
	jade: "settings.accentJade",
};

/**
 * Accent as a row of real swatches instead of a cycle button.
 *
 * Each swatch renders inside its own `data-accent` scope, so the preview IS
 * the colour the tap will apply — including the light-scheme variant the token
 * file derives separately.
 */
function AccentSwatches(): ReactNode {
	const { accent, setAccent } = useAccentPreference();
	return (
		<div className="sh-accent-swatches" role="radiogroup" aria-label={t("settings.accent")}>
			{ACCENT_PRESETS.map(preset => {
				const label = t(ACCENT_LABEL[preset.id as Exclude<AccentPreference, "custom">]);
				const selected = accent === preset.id;
				const isTheme = preset.id === "theme";
				return (
					<button
						key={preset.id}
						type="button"
						role="radio"
						aria-checked={selected}
						aria-label={label}
						title={label}
						className="sh-accent-swatch-btn"
						data-accent={preset.id}
						data-preset={preset.id}
						onClick={() => setAccent(preset.id)}
					>
						<span className="sh-accent-swatch" aria-hidden="true">
							{selected ? (
								<Check size={14} strokeWidth={3} className="sh-accent-swatch-check" />
							) : isTheme ? (
								<Sparkles size={12} strokeWidth={2.4} className="sh-accent-swatch-glyph" />
							) : null}
						</span>
					</button>
				);
			})}
		</div>
	);
}

/**
 * Language as a two-stop segmented control folded cleanly inside Appearance &
 * Language (never a lonely top-level settings row).
 */
function MobileLanguageControl(): ReactNode {
	const locale = useLocale();
	const current = locale.toLowerCase().startsWith("zh") ? "zh" : "en";
	return (
		<Segmented
			className="sh-mobile-language"
			ariaLabel={t("settings.language")}
			value={current}
			options={[
				{ value: "zh", label: t("settings.languageNameZh") },
				{ value: "en", label: t("settings.languageNameEn") },
			]}
			onChange={next => setLocale(next === "zh" ? "zh-CN" : "en-US")}
		/>
	);
}

/** Storage key for the configurable settings search helper model (`provider/id`). */
export const MOBILE_SEARCH_MODEL_KEY = "musepi.mobile.search-model.v1";

const PROVIDER_MODEL_ID_RE = /^[a-z0-9][a-z0-9._-]*\/[^\s/]+$/i;
const CUSTOM_MODEL_SENTINEL = "__custom__";

const CURATED_SEARCH_MODELS: ReadonlyArray<{ id: string; label: string; group: string }> = [
	{ id: "anthropic/claude-haiku-4-5", label: "Claude Haiku 4.5 (anthropic/claude-haiku-4-5)", group: "Anthropic" },
	{ id: "openai/gpt-4o-mini", label: "GPT-4o mini (openai/gpt-4o-mini)", group: "OpenAI" },
	{ id: "google/gemini-2.5-flash", label: "Gemini 2.5 Flash (google/gemini-2.5-flash)", group: "Google" },
	{ id: "deepseek/deepseek-chat", label: "DeepSeek Chat (deepseek/deepseek-chat)", group: "DeepSeek" },
];

/** Validate that a model identifier follows `provider/id` format (never a bare id). */
export function isValidProviderModelId(raw: string): boolean {
	return PROVIDER_MODEL_ID_RE.test(raw.trim());
}

/** Read the persisted search helper model (`provider/id` or empty string for Auto). */
export function readMobileSearchModel(): string {
	try {
		const raw = localStorage.getItem(MOBILE_SEARCH_MODEL_KEY)?.trim() ?? "";
		return raw !== "" && isValidProviderModelId(raw) ? raw : "";
	} catch {
		return "";
	}
}

/** Persist the search helper model (`provider/id` or empty string to reset to Auto). */
export function writeMobileSearchModel(model: string): boolean {
	const trimmed = model.trim();
	if (trimmed === "") {
		try {
			localStorage.removeItem(MOBILE_SEARCH_MODEL_KEY);
		} catch {
			// Ignore unavailable storage.
		}
		return true;
	}
	if (!isValidProviderModelId(trimmed)) return false;
	try {
		localStorage.setItem(MOBILE_SEARCH_MODEL_KEY, trimmed);
	} catch {
		// Ignore unavailable storage.
	}
	return true;
}

export type SettingsDestinationId =
	| "appearance"
	| "notifications"
	| "voice"
	| "providers"
	| "role-models"
	| "usage"
	| "local-linux"
	| "computers"
	| "storage"
	| "guide"
	| "about";

export type DeterministicSettingsAction =
	| { kind: "theme"; value: ThemePreference }
	| { kind: "accent"; value: Exclude<AccentPreference, "custom"> }
	| { kind: "font-scale"; value: InterfaceFontScale }
	| { kind: "language"; value: "zh-CN" | "en-US" }
	| { kind: "require-auth"; value: boolean }
	| { kind: "notifications"; value: boolean }
	| { kind: "navigate"; target: SettingsDestinationId };

/**
 * Deterministically resolve common bilingual natural-language settings queries
 * into local actions so users get instant one-tap results even when offline.
 */
export function parseDeterministicSettingsIntent(rawQuery: string): DeterministicSettingsAction | null {
	const query = rawQuery.trim().toLowerCase();
	if (query === "") return null;

	const wantsOff =
		/\b(off|disable|turn off|mute|pause|stop|false)\b/.test(query) ||
		/(关闭|关掉|停用|禁用|取消|静音|暂停)/.test(query);
	const wantsOn = /\b(on|enable|turn on|allow|activate|true)\b/.test(query) || /(开启|打开|启用|允许)/.test(query);

	// Theme mode
	if (/\b(dark|night)\b/.test(query) || /(深色|暗色|暗黑|夜间|黑夜)/.test(query)) {
		return { kind: "theme", value: "dark" };
	}
	if (/\b(light|daylight|bright)\b/.test(query) || /(浅色|亮色|白天|明亮|日间)/.test(query)) {
		return { kind: "theme", value: "light" };
	}
	if (/\b(system theme|follow system|auto theme)\b/.test(query) || /(跟随系统|自动主题|系统主题)/.test(query)) {
		return { kind: "theme", value: "system" };
	}

	// Accent presets
	if (/\b(ocean|blue)\b/.test(query) || /(海洋蓝|蓝色强调|蓝色主题)/.test(query)) {
		return { kind: "accent", value: "ocean" };
	}
	if (/\b(jade|emerald|green)\b/.test(query) || /(翡翠绿|绿色强调|绿色主题)/.test(query)) {
		return { kind: "accent", value: "jade" };
	}
	if (/\b(brand gold|gold)\b/.test(query) || /(品牌金|金色)/.test(query)) {
		return { kind: "accent", value: "brand" };
	}
	if (/\b(monochrome|mono)\b/.test(query) || /(单色|黑白强调)/.test(query)) {
		return { kind: "accent", value: "mono" };
	}

	// Language (folded inside Appearance & Language)
	if (/\b(english|en-us|switch to en)\b/.test(query) || /(英文|英语|切换成英|改为英)/.test(query)) {
		return { kind: "language", value: "en-US" };
	}
	if (/\b(chinese|zh-cn|mandarin|switch to zh)\b/.test(query) || /(中文|简体中文|汉语|切换成中|改为中)/.test(query)) {
		return { kind: "language", value: "zh-CN" };
	}

	// Interface font size
	if (/\b(font|text|size)\b/.test(query) || /(字号|字体|文字)/.test(query)) {
		if (/\b(large|big|bigger|larger|increase)\b/.test(query) || /(大|放大|调大|偏大)/.test(query)) {
			return { kind: "font-scale", value: "17" };
		}
		if (/\b(small|smaller|compact|decrease)\b/.test(query) || /(小|缩小|调小|偏小)/.test(query)) {
			return { kind: "font-scale", value: "13" };
		}
		if (/\b(default|normal|medium|reset)\b/.test(query) || /(默认|标准|正常|中等)/.test(query)) {
			return { kind: "font-scale", value: "15" };
		}
		return { kind: "navigate", target: "appearance" };
	}

	// Biometric / Screen-lock security
	if (
		/\b(biometric|fingerprint|face ?id|screen ?lock|auth|authentication|security lock)\b/.test(query) ||
		/(生物识别|指纹|面容|锁屏验证|身份验证|安全锁)/.test(query)
	) {
		if (wantsOff) return { kind: "require-auth", value: false };
		if (wantsOn) return { kind: "require-auth", value: true };
		return { kind: "navigate", target: "computers" };
	}

	// Notifications
	if (/\b(notif|notification|alert|alerts|bell)\b/.test(query) || /(通知|提醒|推送)/.test(query)) {
		if (wantsOff) return { kind: "notifications", value: false };
		if (wantsOn) return { kind: "notifications", value: true };
		return { kind: "navigate", target: "notifications" };
	}

	// Models & Usage sections
	if (
		/\b(provider|providers|api ?key|base ?url|catalog|refresh catalog|endpoint)\b/.test(query) ||
		/(服务商|供应商|密钥|更新模型库|自定义端点|接口地址)/.test(query)
	) {
		return { kind: "navigate", target: "providers" };
	}
	if (
		/\b(default model|role model|role models|smol|slow|thinking effort|reasoning effort)\b/.test(query) ||
		/(默认模型|角色模型|轻量模型|规划模型|思考强度|推理强度)/.test(query)
	) {
		return { kind: "navigate", target: "role-models" };
	}
	if (
		/\b(usage|quota|tokens|cache hit|cost|billing|stats|statistics)\b/.test(query) ||
		/(使用统计|用量|配额|额度|费用|缓存命中|消耗)/.test(query)
	) {
		return { kind: "navigate", target: "usage" };
	}

	// Section navigation
	if (/\b(voice|speech|tts|stt|dictation|speak|audio)\b/.test(query) || /(语音|播报|朗读|听写|音色)/.test(query)) {
		return { kind: "navigate", target: "voice" };
	}
	if (
		/\b(linux|local runtime|workbench|loopback|mirror|port|alpine|avf)\b/.test(query) ||
		/(本机|工作台|环回|镜像|端口|容器)/.test(query)
	) {
		return { kind: "navigate", target: "local-linux" };
	}
	if (/\b(storage|cache|privacy|clear data|reset)\b/.test(query) || /(存储|缓存|隐私|清理|清除)/.test(query)) {
		return { kind: "navigate", target: "storage" };
	}
	if (/\b(guide|onboarding|tutorial|how musepi works)\b/.test(query) || /(指南|引导|教程|上手)/.test(query)) {
		return { kind: "navigate", target: "guide" };
	}
	if (/\b(about|version|diagnostics|platform)\b/.test(query) || /(关于|版本|诊断|平台)/.test(query)) {
		return { kind: "navigate", target: "about" };
	}
	if (/\b(computer|computers|host|hosts|pair|device)\b/.test(query) || /(电脑|主机|设备|安全)/.test(query)) {
		return { kind: "navigate", target: "computers" };
	}
	if (/\b(appearance|theme|accent|color|language)\b/.test(query) || /(外观|主题|强调色|语言)/.test(query)) {
		return { kind: "navigate", target: "appearance" };
	}

	return null;
}

interface SettingsSearchEntry {
	id: SettingsDestinationId;
	categoryKey: TranslationKey;
	labelKey: TranslationKey;
	icon: LucideIcon;
	tile: string;
	bilingualKeywords: readonly string[];
}

const SETTINGS_SEARCH_ENTRIES: readonly SettingsSearchEntry[] = [
	{
		id: "appearance",
		categoryKey: "shell.settingsCatAppExperience",
		labelKey: "shell.settingsAppearanceLanguage",
		icon: SunMoon,
		tile: "theme",
		bilingualKeywords: [
			"Appearance & Language",
			"外观与语言",
			"display mode theme dark light system 显示模式 主题 深色 浅色 跟随系统",
			"accent color brand gold mono ocean jade 强调色 配色",
			"font size text scale 字号 字体大小 放大 缩小",
			"language locale english chinese 语言 中文 英文 切换语言",
			"liquid glass material 液态玻璃 材质",
		],
	},
	{
		id: "notifications",
		categoryKey: "shell.settingsCatAppExperience",
		labelKey: "settings.mobile.notifications",
		icon: Bell,
		tile: "notifications",
		bilingualKeywords: [
			"Notifications",
			"通知",
			"alerts push reply approval finish ask 提醒 推送 完成 回复 审批 确认",
		],
	},
	{
		id: "voice",
		categoryKey: "shell.settingsCatAppExperience",
		labelKey: "shell.settingsVoiceIo",
		icon: AudioLines,
		tile: "voice",
		bilingualKeywords: [
			"Voice Input & Output",
			"语音输入与播报",
			"speech tts stt dictation read aloud microphone kokoro android harmony 语音 播报 朗读 听写 麦克风 音色 语速",
		],
	},
	{
		id: "providers",
		categoryKey: "shell.settingsCatModelsUsage",
		labelKey: "shell.modelsUsage.providersTitle",
		icon: Server,
		tile: "providers",
		bilingualKeywords: [
			"Providers",
			"服务商管理",
			"Models & Usage 模型与用量",
			"api key secret base url custom endpoint oauth anthropic openai google deepseek openrouter refresh catalog 服务商 供应商 密钥 接口 更新模型库",
		],
	},
	{
		id: "role-models",
		categoryKey: "shell.settingsCatModelsUsage",
		labelKey: "shell.modelsUsage.roleModelsTitle",
		icon: Cpu,
		tile: "role-models",
		bilingualKeywords: [
			"Default & Role Models",
			"默认与角色模型",
			"default model smol slow fast planning thinking effort reasoning provider/id 默认模型 角色模型 轻量模型 规划模型 思考强度 切换模型",
		],
	},
	{
		id: "usage",
		categoryKey: "shell.settingsCatModelsUsage",
		labelKey: "shell.modelsUsage.usageTitle",
		icon: BarChart3,
		tile: "usage",
		bilingualKeywords: [
			"Usage & Quota",
			"使用统计",
			"tokens cache hit cost subscription quota 7d 30d all stats 用量 统计 额度 配额 费用 缓存命中",
		],
	},
	{
		id: "local-linux",
		categoryKey: "shell.settingsCatWorkbenchConnections",
		labelKey: "settings.localLinux.navTitle",
		icon: Terminal,
		tile: "local-linux",
		bilingualKeywords: [
			"Code Workbench",
			"代码工作台",
			"Local Linux Runtime loopback 127.0.0.1 mirror alpine avf termux port 本机 Linux 运行环境 环回 端口 镜像 下载",
		],
	},
	{
		id: "computers",
		categoryKey: "shell.settingsCatWorkbenchConnections",
		labelKey: "shell.settingsComputersSecurity",
		icon: ShieldCheck,
		tile: "computers",
		bilingualKeywords: [
			"Computers & Security",
			"电脑与安全",
			"saved computers hosts pair device biometric fingerprint screen lock authentication 电脑 主机 生物识别 指纹 锁屏 身份验证 安全",
		],
	},
	{
		id: "storage",
		categoryKey: "shell.settingsCatSystemSupport",
		labelKey: "settings.mobile.storage",
		icon: Database,
		tile: "storage",
		bilingualKeywords: [
			"Storage & privacy",
			"存储与隐私",
			"cache clear data footprint reset offline 存储管理 缓存 清理 数据 隐私 重置",
		],
	},
	{
		id: "guide",
		categoryKey: "shell.settingsCatSystemSupport",
		labelKey: "shell.guide.howMusepiWorks",
		icon: Sparkles,
		tile: "accent",
		bilingualKeywords: [
			"How MusePi works",
			"使用指南",
			"onboarding guide tutorial walkthrough tips 新手引导 教程 快速上手",
		],
	},
	{
		id: "about",
		categoryKey: "shell.settingsCatSystemSupport",
		labelKey: "settings.mobile.about",
		icon: Info,
		tile: "about",
		bilingualKeywords: ["About", "关于", "version platform diagnostics copy support build 版本 平台 诊断信息"],
	},
];

interface QuickSuggestionItem {
	id: string;
	labelKey: TranslationKey;
	subtitleKey: TranslationKey;
	target: SettingsDestinationId;
	icon: LucideIcon;
	tile: string;
}

const QUICK_SUGGESTIONS: readonly QuickSuggestionItem[] = [
	{
		id: "role-models",
		labelKey: "shell.settingsSuggestDefaultModel",
		subtitleKey: "shell.settingsCatModelsUsage",
		target: "role-models",
		icon: Cpu,
		tile: "role-models",
	},
	{
		id: "providers",
		labelKey: "shell.settingsSuggestProviders",
		subtitleKey: "shell.settingsCatModelsUsage",
		target: "providers",
		icon: Server,
		tile: "providers",
	},
	{
		id: "usage",
		labelKey: "shell.settingsSuggestUsage",
		subtitleKey: "shell.settingsCatModelsUsage",
		target: "usage",
		icon: BarChart3,
		tile: "usage",
	},
	{
		id: "display-mode",
		labelKey: "shell.settingsSuggestDisplayMode",
		subtitleKey: "shell.settingsAppearanceLanguage",
		target: "appearance",
		icon: SunMoon,
		tile: "theme",
	},
	{
		id: "local-linux",
		labelKey: "shell.settingsSuggestLocalLinux",
		subtitleKey: "shell.settingsCatWorkbenchConnections",
		target: "local-linux",
		icon: Terminal,
		tile: "local-linux",
	},
	{
		id: "storage",
		labelKey: "shell.settingsSuggestStorage",
		subtitleKey: "shell.settingsCatSystemSupport",
		target: "storage",
		icon: Database,
		tile: "storage",
	},
];

/**
 * Saved computers, as an inline list.
 *
 * Everything here comes from the local host store, so the list works offline,
 * and connecting is just a callback.
 */
function MobileComputers({
	currentLink,
	onConnect,
	onLeave,
}: {
	currentLink: string;
	onConnect?(link: string, name: string): void;
	onLeave?(): void;
}): ReactNode {
	const [hosts, setHosts] = useState<ResolvedHost[] | null>(null);
	const [editing, setEditing] = useState<string | null>(null);
	const [draft, setDraft] = useState("");
	const [busy, setBusy] = useState<string | null>(null);
	const currentId = currentLink ? hostIdForLink(currentLink) : null;

	useEffect(() => {
		let alive = true;
		void loadResolvedHosts().then(next => {
			if (alive) setHosts(next);
		});
		return () => {
			alive = false;
		};
	}, []);

	const commit = async (host: ResolvedHost): Promise<void> => {
		const label = draft.trim();
		if (label !== "" && label !== host.label) {
			await renameHost(host.id, label);
			setHosts(current => current?.map(item => (item.id === host.id ? { ...item, label } : item)) ?? null);
		}
		setEditing(null);
	};

	const remove = async (host: ResolvedHost): Promise<void> => {
		setBusy(host.id);
		try {
			await removeHost(host.id);
			setHosts(current => current?.filter(item => item.id !== host.id) ?? null);
			if (host.id === currentId) onLeave?.();
		} finally {
			setBusy(null);
		}
	};

	return (
		<div className="sh-mobile-computers">
			{hosts === null && <div className="sh-mobile-computers-empty">{t("settings.savedHostsLoading")}</div>}
			{hosts?.length === 0 && (
				<div className="sh-mobile-computers-empty">
					<span className="sh-mobile-computers-empty-ico" aria-hidden="true">
						<Monitor size={18} />
					</span>
					<span>{t("settings.noSavedHostsYet")}</span>
				</div>
			)}
			{hosts?.map(host => {
				const isCurrent = host.id === currentId;
				const address = host.candidates[0]?.address ?? "";
				if (editing === host.id) {
					return (
						<form
							key={host.id}
							className="sh-mobile-computer sh-mobile-computer--edit"
							onSubmit={event => {
								event.preventDefault();
								void commit(host);
							}}
						>
							<input
								// Focus lands in the field because the row just became one.
								autoFocus
								className="sh-input"
								value={draft}
								onChange={event => setDraft(event.target.value)}
								onBlur={() => void commit(host)}
								maxLength={40}
								aria-label={t("settings.hostName")}
							/>
						</form>
					);
				}
				return (
					<div key={host.id} className="sh-mobile-computer">
						<button
							type="button"
							className="sh-mobile-computer-main"
							disabled={isCurrent || !onConnect}
							onClick={() => onConnect?.(host.link, host.deviceName)}
						>
							<span className="sh-mobile-computer-icon" aria-hidden="true">
								<Monitor size={17} />
							</span>
							<span className="sh-mobile-computer-copy">
								<span className="sh-mobile-computer-name">
									<span className="sh-mobile-computer-label">{host.label}</span>
									{isCurrent && <span className="sh-mobile-computer-cur">{t("settings.current")}</span>}
								</span>
								{address !== "" && <span className="sh-mobile-computer-addr">{hostSubtitle(host)}</span>}
							</span>
						</button>
						<button
							type="button"
							className="sh-btn sh-btn-icon sh-mobile-computer-act"
							title={t("settings.rename")}
							aria-label={`${t("settings.rename")} ${host.label}`}
							onClick={() => {
								setDraft(host.label);
								setEditing(host.id);
							}}
						>
							<Pencil size={14} />
						</button>
						<button
							type="button"
							className="sh-btn sh-btn-icon sh-mobile-computer-act sh-mobile-computer-rm"
							title={t("settings.removeHost")}
							aria-label={`${t("settings.removeHost")} ${host.label}`}
							disabled={busy === host.id}
							onClick={() => void remove(host)}
						>
							<Trash2 size={14} />
						</button>
					</div>
				);
			})}
		</div>
	);
}

/** A row's label, with the destination disc that makes a long list scannable. */
function SettingLabel({
	label,
	hint,
	icon: Icon,
	tile,
}: {
	label: string;
	hint?: string;
	icon?: LucideIcon;
	tile?: string;
}): ReactNode {
	return (
		<span className="sh-setting-label-row">
			{Icon && (
				<span className="sh-setting-tile" data-tile={tile} aria-hidden="true">
					<Icon />
				</span>
			)}
			<span className="sh-setting-label">
				{label}
				{hint !== undefined && <small className="sh-setting-hint">{hint}</small>}
			</span>
		</span>
	);
}

/** A settings sub-page / right-pane destination id. */
type SettingsPage = "providers" | "role-models" | "usage" | "local-linux" | "voice" | "storage" | "about" | "search";

const SETTINGS_SPLIT_MIN_WIDTH_PX = 720;

function readIsWideSettingsViewport(): boolean {
	if (typeof window === "undefined") return false;
	if (typeof window.innerWidth === "number" && window.innerWidth > 0) {
		return window.innerWidth >= SETTINGS_SPLIT_MIN_WIDTH_PX;
	}
	return typeof window.matchMedia === "function"
		? window.matchMedia(`(min-width: ${SETTINGS_SPLIT_MIN_WIDTH_PX}px)`).matches
		: false;
}

/** Reactive 2-column breakpoint hook for tablet / foldable / HarmonyOS PC widths (`>= 720px`). */
function useIsWideSettingsViewport(): boolean {
	const [wide, setWide] = useState<boolean>(readIsWideSettingsViewport);
	useEffect(() => {
		const sync = (): void => setWide(readIsWideSettingsViewport());
		sync();
		window.addEventListener("resize", sync);
		const media =
			typeof window.matchMedia === "function"
				? window.matchMedia(`(min-width: ${SETTINGS_SPLIT_MIN_WIDTH_PX}px)`)
				: null;
		media?.addEventListener?.("change", sync);
		return () => {
			window.removeEventListener("resize", sync);
			media?.removeEventListener?.("change", sync);
		};
	}, []);
	return wide;
}

/** Trailing readout for the Local Linux Runtime row, synchronized with live probe events. */
function useLocalRuntimeRowLabel(): string {
	const [status, setStatus] = useState<LocalRuntimeProbeResult | null>(null);
	useEffect(() => {
		const onStatus = (event: Event): void => {
			const detail = (event as CustomEvent<LocalRuntimeProbeResult>).detail;
			if (detail) setStatus(detail);
		};
		window.addEventListener(LOCAL_RUNTIME_STATUS_EVENT, onStatus);
		return () => window.removeEventListener(LOCAL_RUNTIME_STATUS_EVENT, onStatus);
	}, []);
	if (status?.status === "running" && status.port !== null) {
		return t("settings.localLinux.navStatusRunning", { port: String(status.port) });
	}
	if (status?.status === "unreachable") {
		return t("settings.localLinux.navStatusOffline");
	}
	const port = readSavedLocalRuntimePort() ?? DEFAULT_LOCAL_RUNTIME_PORTS[0];
	return `127.0.0.1:${port}`;
}

/** Approximate on-disk size of what the page cached, per origin. */
async function cacheFootprint(): Promise<number> {
	if (typeof caches === "undefined") return 0;
	let bytes = 0;
	try {
		const names = await caches.keys();
		for (const name of names) {
			const cache = await caches.open(name);
			const requests = await cache.keys();
			for (const request of requests) {
				const response = await cache.match(request);
				if (!response) continue;
				const buffer = await response.clone().arrayBuffer();
				bytes += buffer.byteLength;
			}
		}
	} catch {
		return 0;
	}
	return bytes;
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	const units = ["KB", "MB", "GB"];
	let value = bytes / 1024;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

/** The hub row's trailing readout for the voice destination. */
function useVoiceEngineLabel(): string {
	const read = (): string => {
		try {
			const engine = localStorage.getItem("omp.collab.tts.engine");
			if (engine === "daemon") return t("settings.voiceEngineDaemon");
			if (engine === "native") return t("settings.voiceEngineNative");
		} catch {
			// storage unavailable
		}
		return t("settings.voiceEngineAuto");
	};
	const [label, setLabel] = useState(read);
	useEffect(() => {
		const sync = (): void => setLabel(read());
		window.addEventListener("storage", sync);
		return () => window.removeEventListener("storage", sync);
	}, []);
	return label;
}

/** The cache size the storage sub-page will open on. */
function useCacheFootprintLabel(): string {
	const [label, setLabel] = useState("—");
	useEffect(() => {
		let alive = true;
		void cacheFootprint().then(bytes => {
			if (alive) setLabel(formatBytes(bytes));
		});
		return () => {
			alive = false;
		};
	}, []);
	return label;
}

/** The installed app version, from the native package when there is one. */
function useAppVersion(): string {
	const [version, setVersion] = useState(import.meta.env?.VITE_APP_VERSION ?? "");
	useEffect(() => {
		if (!isNativeShell()) return;
		let alive = true;
		void (async () => {
			try {
				const { App } = await import("@capacitor/app");
				const info = await App.getInfo();
				if (alive && info.version) setVersion(info.version);
			} catch {
				// bridge absent or denied — the build-time value stands
			}
		})();
		return () => {
			alive = false;
		};
	}, []);
	return version;
}

/** A hub row that opens a sub-page or detail pane, showing its current value on the right. */
function SettingsNavRow({
	icon,
	tile,
	label,
	hint,
	value,
	active,
	onOpen,
}: {
	icon: LucideIcon;
	tile: string;
	label: string;
	hint?: string;
	value?: string;
	active?: boolean;
	onOpen(): void;
}): ReactNode {
	return (
		<button
			type="button"
			className={`sh-mobile-setting-row${active ? " sh-mobile-setting-row--active" : ""}`}
			aria-current={active ? "page" : undefined}
			onClick={onOpen}
			{...pressableProps()}
		>
			<SettingLabel label={label} hint={hint} icon={icon} tile={tile} />
			<span className="sh-mobile-setting-value">
				{value !== undefined && <span className="sh-setting-row-value">{value}</span>}
				<ChevronRight size={15} aria-hidden="true" />
			</span>
		</button>
	);
}

/** A sub-page: one leading back action, the title, then the real controls. */
function SettingsSubPage({
	title,
	onBack,
	children,
}: {
	title: string;
	onBack(): void;
	children: ReactNode;
}): ReactNode {
	return (
		<div className="sh-settings-subpage">
			<header className="sh-settings-subpage-head">
				<button
					type="button"
					className="sh-settings-subpage-back"
					onClick={onBack}
					aria-label={t("agents.botManageBack")}
					{...pressableProps()}
				>
					<ChevronLeft size={20} aria-hidden="true" />
				</button>
				<h2>{title}</h2>
			</header>
			{children}
		</div>
	);
}

/** A switch row: label, optional one-line hint, and an accessible toggle. */
function SettingSwitch({
	label,
	hint,
	checked,
	disabled,
	onChange,
	icon,
	tile,
}: {
	label: string;
	hint?: string;
	checked: boolean;
	disabled?: boolean;
	onChange(next: boolean): void;
	icon?: LucideIcon;
	tile?: string;
}): ReactNode {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={label}
			className="sh-mobile-setting-row sh-mobile-switch"
			disabled={disabled}
			onClick={() => onChange(!checked)}
		>
			<SettingLabel label={label} hint={hint} icon={icon} tile={tile} />
			<span className={`sh-switch${checked ? " sh-switch--on" : ""}`} aria-hidden="true">
				<span className="sh-switch-knob" />
			</span>
		</button>
	);
}

/** Notification preferences. */
function MobileNotificationSettings(): ReactNode {
	const [onFinish, setOnFinish] = useState(() => readMobilePref("notifyOnFinish", true));
	const [onAsk, setOnAsk] = useState(() => readMobilePref("notifyOnAsk", true));
	const [permission, setPermission] = useState<"unknown" | "granted" | "denied" | "unsupported">("unknown");

	useEffect(() => {
		const onSync = (): void => {
			setOnFinish(readMobilePref("notifyOnFinish", true));
			setOnAsk(readMobilePref("notifyOnAsk", true));
		};
		window.addEventListener(MOBILE_NOTIFY_SYNC_EVENT, onSync);
		return () => window.removeEventListener(MOBILE_NOTIFY_SYNC_EVENT, onSync);
	}, []);

	useEffect(() => {
		if (!isNativeShell()) {
			setPermission("unsupported");
			return;
		}
		let alive = true;
		void (async () => {
			try {
				const { LocalNotifications } = await import("@capacitor/local-notifications");
				const status = await LocalNotifications.checkPermissions();
				if (alive) setPermission(status.display === "granted" ? "granted" : "denied");
			} catch {
				if (alive) setPermission("unsupported");
			}
		})();
		return () => {
			alive = false;
		};
	}, []);

	const requestPermission = (): void => {
		void (async () => {
			try {
				const { LocalNotifications } = await import("@capacitor/local-notifications");
				const status = await LocalNotifications.requestPermissions();
				setPermission(status.display === "granted" ? "granted" : "denied");
			} catch {
				setPermission("unsupported");
			}
		})();
	};

	const blocked = permission === "denied" || permission === "unsupported";
	const statusBadge =
		permission === "granted"
			? t("shell.devicesOnline")
			: permission === "denied"
				? t("shell.notificationPriorityCritical")
				: undefined;

	return (
		<section
			id="mobile-settings-notifications"
			className="sh-mobile-settings-section"
			data-tile="notifications"
			aria-labelledby="mobile-notifications-title"
		>
			<h3 id="mobile-notifications-title">{t("settings.mobile.notifications")}</h3>
			<SettingsHeroCard variant="notifications" badge={statusBadge} compact />
			<div className="sh-setting-group">
				{permission === "denied" && (
					<button
						type="button"
						className="sh-mobile-setting-row sh-mobile-setting-row--warn"
						onClick={requestPermission}
					>
						<span className="sh-setting-label">{t("settings.mobile.notifyDenied")}</span>
						<span className="sh-mobile-setting-action">{t("settings.mobile.notifyDeniedAction")}</span>
						<ChevronRight size={16} aria-hidden="true" />
					</button>
				)}
				{permission === "unsupported" && (
					<div className="sh-mobile-setting-row sh-mobile-setting-row--muted">
						<span className="sh-setting-label">{t("settings.mobile.notifyUnsupported")}</span>
					</div>
				)}
				<SettingSwitch
					label={t("settings.mobile.notifyOnFinish")}
					hint={t("settings.mobile.notifyOnFinishHint")}
					icon={Bell}
					checked={onFinish}
					disabled={blocked}
					onChange={next => {
						setOnFinish(next);
						writeMobilePref("notifyOnFinish", next);
					}}
				/>
				<SettingSwitch
					label={t("settings.mobile.notifyOnAsk")}
					hint={t("settings.mobile.notifyOnAskHint")}
					icon={Bell}
					checked={onAsk}
					disabled={blocked}
					onChange={next => {
						setOnAsk(next);
						writeMobilePref("notifyOnAsk", next);
					}}
				/>
			</div>
		</section>
	);
}

/** On-device native speech status & live test card (HarmonyOS → Android MuseNativeSpeech → Web Speech). */
function MobileNativeSpeechCard({ offline }: { offline: boolean }): ReactNode {
	const locale = useLocale();
	const [caps, setCaps] = useState<NativeSpeechCapabilities | null>(null);
	const [speaking, setSpeaking] = useState(false);
	const [dictationState, setDictationState] = useState<NativeDictationState>("idle");
	const [transcript, setTranscript] = useState("");
	const [speechError, setSpeechError] = useState("");
	const dictationRef = useRef<NativeDictationHandle | null>(null);

	useEffect(() => {
		let alive = true;
		void getNativeSpeechCapabilities().then(next => {
			if (alive) setCaps(next);
		});
		return () => {
			alive = false;
			void dictationRef.current?.abort();
			dictationRef.current = null;
			void stopNativeSpeaking();
		};
	}, []);

	const backendLabel =
		caps?.backend === "harmony"
			? t("shell.nativeSpeechBackendHarmony")
			: caps?.backend === "android"
				? t("shell.nativeSpeechBackendAndroid")
				: caps?.backend === "web"
					? t("shell.nativeSpeechBackendWeb")
					: t("shell.nativeSpeechBackendNone");

	const toggleSpeak = (): void => {
		if (speaking) {
			setSpeaking(false);
			void stopNativeSpeaking();
			return;
		}
		setSpeechError("");
		setSpeaking(true);
		void speakNativeText({
			text: t("shell.nativeSpeechSample"),
			locale,
			onEnd: () => setSpeaking(false),
			onError: message => {
				setSpeaking(false);
				setSpeechError(message);
			},
		}).then(res => {
			if (!res.started) {
				setSpeaking(false);
				if (res.error) setSpeechError(res.error);
			}
		});
	};

	const toggleDictation = (): void => {
		if (dictationState !== "idle") {
			void (dictationRef.current ? dictationRef.current.stop() : stopNativeDictation());
			dictationRef.current = null;
			setDictationState("idle");
			return;
		}
		setSpeechError("");
		setTranscript("");
		void startNativeDictation({
			locale,
			onPartial: text => setTranscript(text),
			onFinal: text => {
				dictationRef.current = null;
				setTranscript(text);
				setDictationState("idle");
			},
			onError: message => {
				dictationRef.current = null;
				setSpeechError(message);
				setDictationState("idle");
			},
			onStateChange: state => setDictationState(state),
		}).then(handle => {
			dictationRef.current = handle;
			if (!handle) setDictationState("idle");
		});
	};

	return (
		<section className="ms-native-speech-card" data-native-speech-card="true">
			<div className="ms-native-speech-head">
				<span className="ms-native-speech-title">{t("shell.nativeSpeechTitle")}</span>
				<span className="ms-native-speech-badge" data-speech-backend={caps?.backend ?? "none"}>
					{backendLabel}
				</span>
			</div>
			<div className="ms-native-speech-stats">
				<div className="ms-native-speech-stat">
					<span>{t("shell.nativeSpeechRecognition")}</span>
					<span
						className={`ms-native-speech-pill${caps?.recognitionAvailable ? " ms-native-speech-pill--ok" : ""}`}
					>
						{caps?.recognitionAvailable ? t("settings.voiceNativeStatusOk") : t("settings.voiceNativeStatusNo")}
					</span>
				</div>
				<div className="ms-native-speech-stat">
					<span>{t("shell.nativeSpeechSynthesis")}</span>
					<span className={`ms-native-speech-pill${caps?.synthesisAvailable ? " ms-native-speech-pill--ok" : ""}`}>
						{caps?.synthesisAvailable ? t("settings.voiceNativeStatusOk") : t("settings.voiceNativeStatusNo")}
					</span>
				</div>
				{caps && caps.voices.length > 0 && (
					<div className="ms-native-speech-meta">
						{t("shell.nativeSpeechVoicesCount", { count: caps.voices.length })}
					</div>
				)}
			</div>
			<div className="ms-native-speech-actions">
				<button type="button" className="ms-action-pill" disabled={!caps?.synthesisAvailable} onClick={toggleSpeak}>
					{speaking ? <Square size={13} aria-hidden="true" /> : <Volume2 size={14} aria-hidden="true" />}
					<span>{speaking ? t("shell.nativeSpeechStopSpeak") : t("shell.nativeSpeechTestSpeak")}</span>
				</button>
				<button
					type="button"
					className="ms-action-pill"
					disabled={!caps?.recognitionAvailable}
					onClick={toggleDictation}
				>
					{dictationState !== "idle" ? (
						<Square size={13} aria-hidden="true" />
					) : (
						<Mic size={14} aria-hidden="true" />
					)}
					<span>
						{dictationState !== "idle" ? t("shell.nativeSpeechStopDictate") : t("shell.nativeSpeechTestDictate")}
					</span>
				</button>
			</div>
			{dictationState === "listening" && <p className="ms-native-speech-note">{t("shell.nativeSpeechListening")}</p>}
			{transcript !== "" && <p className="ms-native-speech-transcript">“{transcript}”</p>}
			{speechError !== "" && <p className="ms-native-speech-error">{speechError}</p>}
			{offline && <p className="ms-native-speech-hint">{t("shell.nativeSpeechOfflineHint")}</p>}
		</section>
	);
}

/** Storage and privacy. */
function MobileStorageSettings({ onCleared, bare }: { onCleared(): void; bare?: boolean }): ReactNode {
	const [bytes, setBytes] = useState<number | null>(null);
	const [confirmOpen, setConfirmOpen] = useState(false);
	const [done, setDone] = useState(false);

	useEffect(() => {
		void cacheFootprint().then(setBytes);
	}, []);

	const clearCache = (): void => {
		void (async () => {
			try {
				if (typeof caches !== "undefined") {
					const names = await caches.keys();
					await Promise.all(names.map(name => caches.delete(name)));
				}
			} catch {
				// best effort
			}
			setBytes(0);
			setDone(true);
			onCleared();
		})();
	};

	const clearAll = (): void => {
		setConfirmOpen(false);
		void (async () => {
			await clearCache();
			try {
				const keys = Object.keys(localStorage);
				for (const key of keys) {
					if (key.startsWith("musepi") || key.startsWith("omp")) localStorage.removeItem(key);
				}
			} catch {
				// storage unavailable
			}
			setDone(true);
			onCleared();
		})();
	};

	return (
		<section
			className="sh-mobile-settings-section"
			data-tile="storage"
			aria-labelledby={bare === true ? undefined : "mobile-storage-title"}
		>
			{bare !== true && <h3 id="mobile-storage-title">{t("settings.mobile.storage")}</h3>}
			<div className="sh-setting-group">
				<div className="sh-mobile-setting-row">
					<span className="sh-setting-label">{t("settings.mobile.cacheUsed")}</span>
					<span className="sh-mobile-setting-value">{bytes === null ? "—" : formatBytes(bytes)}</span>
				</div>
				<button type="button" className="sh-mobile-setting-row" onClick={clearCache}>
					<span className="sh-setting-label">
						{t("settings.mobile.clearCache")}
						<small className="sh-setting-hint">{t("settings.mobile.clearCacheHint")}</small>
					</span>
					{done && <span className="sh-mobile-setting-value">{t("settings.mobile.cleared")}</span>}
				</button>
				<button
					type="button"
					className="sh-mobile-setting-row sh-mobile-setting-row--danger"
					onClick={() => setConfirmOpen(true)}
				>
					<span className="sh-setting-label">
						{t("settings.mobile.clearAll")}
						<small className="sh-setting-hint">{t("settings.mobile.clearAllHint")}</small>
					</span>
				</button>
			</div>
			{confirmOpen && (
				<div className="sh-mobile-confirm" role="alertdialog" aria-labelledby="mobile-clear-title">
					<p id="mobile-clear-title" className="sh-mobile-confirm-title">
						{t("settings.mobile.clearConfirmTitle")}
					</p>
					<p className="sh-mobile-confirm-body">{t("settings.mobile.clearConfirmBody")}</p>
					<div className="sh-mobile-confirm-actions">
						<button type="button" className="sh-btn" onClick={() => setConfirmOpen(false)}>
							{t("settings.cancel")}
						</button>
						<button type="button" className="sh-btn sh-btn-danger" onClick={clearAll}>
							{t("settings.mobile.clearConfirmAction")}
						</button>
					</div>
				</div>
			)}
		</section>
	);
}

/** Version, platform and a diagnostics copy. */
function MobileAboutSettings({
	link,
	onOpenGuide,
	bare,
}: {
	link: string;
	onOpenGuide?(): void;
	bare?: boolean;
}): ReactNode {
	const [copied, setCopied] = useState(false);
	const version = useAppVersion();
	const platform = isHarmonyShell()
		? t("settings.mobile.platformHarmony")
		: isNativeShell()
			? t("settings.mobile.platformAndroid")
			: t("settings.mobile.platformWeb");

	const copyDiagnostics = (): void => {
		const lines = [
			`version: ${version !== "" ? version : "dev"}`,
			`platform: ${platform}`,
			`userAgent: ${navigator.userAgent}`,
			`link: ${link ? `${link.split(".")[0]}…` : "none"}`,
			`secure: ${window.isSecureContext === true}`,
			`storage: ${(() => {
				try {
					return localStorage.length;
				} catch {
					return "unavailable";
				}
			})()}`,
		];
		void navigator.clipboard?.writeText(lines.join("\n")).then(() => {
			setCopied(true);
			setTimeout(() => setCopied(false), 1600);
		});
	};

	return (
		<section
			className="sh-mobile-settings-section"
			data-tile="about"
			aria-labelledby={bare === true ? undefined : "mobile-about-title"}
		>
			{bare !== true && <h3 id="mobile-about-title">{t("settings.mobile.about")}</h3>}
			<div className="sh-setting-group">
				{onOpenGuide && (
					<SettingsNavRow
						icon={Sparkles}
						tile="accent"
						label={t("shell.guide.howMusepiWorks")}
						hint={t("shell.guide.howMusepiWorksHint")}
						onOpen={onOpenGuide}
					/>
				)}
				<div className="sh-mobile-setting-row">
					<span className="sh-setting-label">{t("settings.mobile.version")}</span>
					<span className="sh-mobile-setting-value">{version !== "" ? version : "—"}</span>
				</div>
				<div className="sh-mobile-setting-row">
					<span className="sh-setting-label">{t("settings.mobile.platform")}</span>
					<span className="sh-mobile-setting-value">{platform}</span>
				</div>
				<button type="button" className="sh-mobile-setting-row" onClick={copyDiagnostics}>
					<span className="sh-setting-label">{t("settings.mobile.copyDiagnostics")}</span>
					{copied && <span className="sh-mobile-setting-value">{t("settings.mobile.diagnosticsCopied")}</span>}
				</button>
			</div>
		</section>
	);
}

function targetSectionForAction(action: DeterministicSettingsAction): SettingsDestinationId {
	switch (action.kind) {
		case "theme":
		case "accent":
		case "font-scale":
		case "language":
			return "appearance";
		case "require-auth":
			return "computers";
		case "notifications":
			return "notifications";
		case "navigate":
			return action.target;
	}
}

function describeDeterministicAction(action: DeterministicSettingsAction): string {
	switch (action.kind) {
		case "theme":
			if (action.value === "dark") return t("shell.settingsAiPreviewThemeDark");
			if (action.value === "light") return t("shell.settingsAiPreviewThemeLight");
			return t("shell.settingsAiPreviewThemeSystem");
		case "accent":
			return t("shell.settingsAiPreviewAccent", { accent: t(ACCENT_LABEL[action.value]) });
		case "font-scale": {
			const size =
				action.value === "13"
					? t("settings.fontSizeSmall")
					: action.value === "17"
						? t("settings.fontSizeLarge")
						: t("settings.fontSizeDefault");
			return t("shell.settingsAiPreviewFont", { size });
		}
		case "language":
			return t("shell.settingsAiPreviewLanguage", {
				lang: action.value === "zh-CN" ? t("settings.languageNameZh") : t("settings.languageNameEn"),
			});
		case "require-auth":
			return action.value ? t("shell.settingsAiPreviewAuthOn") : t("shell.settingsAiPreviewAuthOff");
		case "notifications":
			return action.value ? t("shell.settingsAiPreviewNotifyOn") : t("shell.settingsAiPreviewNotifyOff");
		case "navigate": {
			const entry = SETTINGS_SEARCH_ENTRIES.find(item => item.id === action.target);
			return t("shell.settingsAiPreviewNavigate", { section: entry ? t(entry.labelKey) : action.target });
		}
	}
}

/** Dedicated Search Settings view (right detail pane on wide screens, pushed sub-page on phones):
 *  capsule search bar, 2-column "猜你想找" quick suggestions, live bilingual section matches,
 *  and the "✨ 让 AI 助手配置 / 定位" card with configurable `provider/id` search helper model. */
function MobileSettingsSearchView({
	client,
	query,
	onQueryChange,
	onNavigate,
	onSetRequireAuth,
}: {
	client?: SessionClient | null;
	query: string;
	onQueryChange(next: string): void;
	onNavigate(target: SettingsDestinationId): void;
	onSetRequireAuth(enabled: boolean): void;
}): ReactNode {
	const locale = useLocale();
	const [searchModel, setSearchModel] = useState<string>(readMobileSearchModel);
	const [customMode, setCustomMode] = useState<boolean>(false);
	const [customDraft, setCustomDraft] = useState<string>("");
	const [customError, setCustomError] = useState<string>("");
	const [aiBusy, setAiBusy] = useState<boolean>(false);
	const [aiFeedback, setAiFeedback] = useState<string>("");

	const searchIndex = useMemo(() => {
		void locale;
		return new TextSearchIndex(SETTINGS_SEARCH_ENTRIES, entry => ({
			fuzzy: [t(entry.labelKey), t(entry.categoryKey), ...entry.bilingualKeywords],
			substring: [entry.id, ...entry.bilingualKeywords],
		}));
	}, [locale]);

	const trimmedQuery = query.trim();
	const deterministicAction = useMemo(
		() => (trimmedQuery === "" ? null : parseDeterministicSettingsIntent(trimmedQuery)),
		[trimmedQuery],
	);
	const matchedEntries = useMemo(() => {
		if (trimmedQuery === "") return [];
		const direct = [...searchIndex.search(trimmedQuery)];
		if (deterministicAction) {
			const targetId = targetSectionForAction(deterministicAction);
			if (!direct.some(entry => entry.id === targetId)) {
				const resolved = SETTINGS_SEARCH_ENTRIES.find(entry => entry.id === targetId);
				if (resolved) direct.unshift(resolved);
			}
		}
		return direct;
	}, [searchIndex, trimmedQuery, deterministicAction]);

	const modelOptions = useMemo<SelectOption<string>[]>(() => {
		const seen = new Set<string>();
		const list: SelectOption<string>[] = [{ value: "", label: t("shell.settingsAiModelAuto") }];
		for (const hostModel of client?.hostModels ?? []) {
			if (!isValidProviderModelId(hostModel.id) || seen.has(hostModel.id)) continue;
			seen.add(hostModel.id);
			list.push({
				value: hostModel.id,
				label: `${hostModel.name} (${hostModel.id})`,
				group: hostModel.provider,
			});
		}
		for (const preset of CURATED_SEARCH_MODELS) {
			if (seen.has(preset.id)) continue;
			seen.add(preset.id);
			list.push({ value: preset.id, label: preset.label, group: preset.group });
		}
		if (searchModel !== "" && !seen.has(searchModel)) {
			seen.add(searchModel);
			list.push({ value: searchModel, label: searchModel, group: "Custom" });
		}
		list.push({ value: CUSTOM_MODEL_SENTINEL, label: t("shell.settingsAiModelCustom") });
		return list;
	}, [client, searchModel]);

	const handleSelectModel = (next: string): void => {
		setCustomError("");
		if (next === CUSTOM_MODEL_SENTINEL) {
			setCustomMode(true);
			setCustomDraft(searchModel);
			return;
		}
		setCustomMode(false);
		writeMobileSearchModel(next);
		setSearchModel(next);
	};

	const saveCustomModel = (): void => {
		const trimmed = customDraft.trim();
		if (trimmed === "") {
			writeMobileSearchModel("");
			setSearchModel("");
			setCustomMode(false);
			setCustomError("");
			return;
		}
		if (!isValidProviderModelId(trimmed)) {
			setCustomError(t("shell.settingsAiModelInvalid"));
			return;
		}
		writeMobileSearchModel(trimmed);
		setSearchModel(trimmed);
		setCustomMode(false);
		setCustomError("");
	};

	const applyLocalAction = (action: DeterministicSettingsAction): void => {
		hapticSemantic("confirm");
		switch (action.kind) {
			case "theme":
				setThemePreference(action.value);
				break;
			case "accent":
				setAccentPreference(action.value);
				break;
			case "font-scale":
				applyInterfaceFontScale(action.value);
				break;
			case "language":
				setLocale(action.value);
				break;
			case "require-auth":
				onSetRequireAuth(action.value);
				break;
			case "notifications":
				writeMobilePref("notifyOnFinish", action.value);
				writeMobilePref("notifyOnAsk", action.value);
				window.dispatchEvent(new Event(MOBILE_NOTIFY_SYNC_EVENT));
				break;
			case "navigate":
				onNavigate(action.target);
				break;
		}
		setAiFeedback(t("shell.settingsAiApplied", { summary: describeDeterministicAction(action) }));
	};

	const runAiAssist = async (): Promise<void> => {
		if (trimmedQuery === "" || aiBusy) return;
		setAiFeedback("");
		if (deterministicAction) {
			applyLocalAction(deterministicAction);
			return;
		}
		if (!client) {
			if (matchedEntries[0]) {
				onNavigate(matchedEntries[0].id);
				return;
			}
			setAiFeedback(t("shell.settingsAiOfflineHint"));
			return;
		}
		setAiBusy(true);
		const modelLabel = searchModel || t("shell.settingsAiModelAuto");
		try {
			try {
				await client.rpc("settings.assist", {
					query: trimmedQuery,
					...(searchModel !== "" ? { model: searchModel } : {}),
				});
			} catch {
				const prefix = searchModel !== "" ? `[settings-assistant model=${searchModel}] ` : "[settings-assistant] ";
				await client.sendPrompt(`${prefix}${trimmedQuery}`);
			}
			hapticSemantic("confirm");
			setAiFeedback(t("shell.settingsAiDispatched", { model: modelLabel }));
		} catch (err) {
			setAiFeedback(err instanceof Error ? err.message : String(err));
		} finally {
			setAiBusy(false);
		}
	};

	return (
		<div className="ms-search-view" data-settings-search-view="true">
			<div className="ms-search-capsule" data-settings-search="true">
				<Search size={16} className="ms-search-capsule-icon" aria-hidden="true" />
				<input
					type="search"
					className="ms-search-capsule-input"
					data-settings-search-input="true"
					value={query}
					onChange={event => {
						setAiFeedback("");
						onQueryChange(event.target.value);
					}}
					onKeyDown={event => {
						if (event.key === "Enter" && trimmedQuery !== "") {
							event.preventDefault();
							void runAiAssist();
						}
					}}
					placeholder={t("shell.settingsSearchPlaceholder")}
					aria-label={t("shell.settingsSearchAria")}
					autoFocus
				/>
				{query !== "" && (
					<button
						type="button"
						className="ms-search-clear-btn"
						aria-label={t("shell.settingsSearchClear")}
						onClick={() => {
							setAiFeedback("");
							onQueryChange("");
						}}
					>
						<X size={14} aria-hidden="true" />
					</button>
				)}
			</div>

			{trimmedQuery === "" ? (
				<section className="ms-suggestions-section" data-settings-suggestions="true">
					<h3 className="ms-suggestions-title">{t("shell.settingsSearchSuggestionsTitle")}</h3>
					<div className="ms-suggestions-grid">
						{QUICK_SUGGESTIONS.map(item => {
							const Icon = item.icon;
							return (
								<button
									key={item.id}
									type="button"
									className="ms-suggestion-card"
									data-settings-suggestion={item.id}
									onClick={() => onNavigate(item.target)}
									{...pressableProps()}
								>
									<span
										className="sh-setting-tile ms-suggestion-tile"
										data-tile={item.tile}
										aria-hidden="true"
									>
										<Icon size={16} />
									</span>
									<span className="ms-suggestion-copy">
										<span className="ms-suggestion-label">{t(item.labelKey)}</span>
										<span className="ms-suggestion-sub">{t(item.subtitleKey)}</span>
									</span>
								</button>
							);
						})}
					</div>
				</section>
			) : (
				<div className="ms-search-results" data-settings-search-results="true">
					<section className="ms-search-matches">
						<h3 className="ms-suggestions-title">{t("shell.settingsSearchMatchesTitle")}</h3>
						{matchedEntries.length === 0 ? (
							<p className="ms-search-empty">{t("shell.settingsSearchNoMatches")}</p>
						) : (
							<div className="ms-search-hit-list">
								{matchedEntries.map(entry => {
									const Icon = entry.icon;
									return (
										<button
											key={entry.id}
											type="button"
											className="ms-search-hit"
											data-settings-search-hit={entry.id}
											onClick={() => onNavigate(entry.id)}
											{...pressableProps()}
										>
											<span className="sh-setting-tile" data-tile={entry.tile} aria-hidden="true">
												<Icon size={15} />
											</span>
											<span className="ms-search-hit-copy">
												<span className="ms-search-hit-label">{t(entry.labelKey)}</span>
												<span className="ms-search-hit-cat">{t(entry.categoryKey)}</span>
											</span>
											<ChevronRight size={15} className="ms-search-hit-arrow" aria-hidden="true" />
										</button>
									);
								})}
							</div>
						)}
					</section>

					<section className="ms-ai-card" data-settings-ai-card="true">
						<div className="ms-ai-card-head">
							<span className="ms-ai-card-title">{t("shell.settingsAiCardTitle")}</span>
							<span className="ms-ai-model-chip" data-active-search-model={searchModel || "auto"}>
								{searchModel || t("shell.settingsAiModelAuto")}
							</span>
						</div>
						<p className="ms-ai-card-desc">{t("shell.settingsAiCardHint")}</p>
						{deterministicAction && (
							<div className="ms-ai-preview-chip" data-settings-ai-preview="true">
								<Sparkles size={13} aria-hidden="true" />
								<span>{describeDeterministicAction(deterministicAction)}</span>
							</div>
						)}
						<div className="ms-ai-card-actions">
							<button
								type="button"
								className="ms-ai-apply-btn"
								data-settings-ai-apply="true"
								disabled={aiBusy}
								onClick={() => void runAiAssist()}
							>
								<Sparkles size={14} aria-hidden="true" />
								<span>
									{aiBusy
										? t("shell.settingsAiActionBusy")
										: deterministicAction
											? t("shell.settingsAiActionApply")
											: t("shell.settingsAiActionDispatch")}
								</span>
							</button>
						</div>
						{aiFeedback !== "" && (
							<p className="ms-ai-feedback" data-settings-ai-feedback="true" role="status">
								{aiFeedback}
							</p>
						)}
					</section>
				</div>
			)}

			<section className="ms-search-model-card" data-settings-search-model="true">
				<div className="ms-search-model-row">
					<span className="ms-search-model-label">{t("shell.settingsAiModelLabel")}</span>
					<GuiSelect
						className="ms-search-model-select"
						ariaLabel={t("shell.settingsAiModelLabel")}
						value={customMode ? CUSTOM_MODEL_SENTINEL : searchModel}
						options={modelOptions}
						onChange={handleSelectModel}
					/>
				</div>
				{customMode && (
					<form
						className="ms-search-model-custom"
						onSubmit={event => {
							event.preventDefault();
							saveCustomModel();
						}}
					>
						<input
							type="text"
							className="ms-search-model-input"
							data-settings-custom-model-input="true"
							value={customDraft}
							onChange={event => {
								setCustomError("");
								setCustomDraft(event.target.value);
							}}
							placeholder={t("shell.settingsAiModelCustomPlaceholder")}
							aria-label={t("shell.settingsAiModelCustom")}
						/>
						<button type="submit" className="ms-action-pill" data-settings-custom-model-save="true">
							{t("shell.settingsAiModelSave")}
						</button>
					</form>
				)}
				{customError !== "" && (
					<p className="ms-native-speech-error" data-settings-custom-model-error="true">
						{customError}
					</p>
				)}
			</section>
		</div>
	);
}

/** Detail pane for the 2-column tablet / foldable / PC settings layout. */
function SettingsDetailPane({
	activePage,
	client,
	currentLink,
	localRuntimeLabel,
	providersBadge,
	defaultModelBadge,
	usageBadge,
	voiceEngine,
	cacheLabel,
	version,
	searchQuery,
	onSearchQueryChange,
	onConnect,
	onOpenGuide,
	onNavigateFromSearch,
	onSetRequireAuth,
	onOpenLocalLinux,
	onOpenComputers,
	onModelsDataChanged,
}: {
	activePage: SettingsPage;
	client?: SessionClient | null;
	currentLink: string;
	localRuntimeLabel: string;
	providersBadge: string;
	defaultModelBadge: string;
	usageBadge: string;
	voiceEngine: string;
	cacheLabel: string;
	version: string;
	searchQuery: string;
	onSearchQueryChange(next: string): void;
	onConnect?(link: string, name: string): void;
	onOpenGuide(): void;
	onNavigateFromSearch(target: SettingsDestinationId): void;
	onSetRequireAuth(enabled: boolean): void;
	onOpenLocalLinux(): void;
	onOpenComputers(): void;
	onModelsDataChanged(): void;
}): ReactNode {
	const title =
		activePage === "search"
			? t("shell.settingsSearchTitle")
			: activePage === "providers"
				? t("shell.modelsUsage.providersTitle")
				: activePage === "role-models"
					? t("shell.modelsUsage.roleModelsTitle")
					: activePage === "usage"
						? t("shell.modelsUsage.usageTitle")
						: activePage === "voice"
							? t("shell.settingsVoiceIo")
							: activePage === "storage"
								? t("settings.mobile.storage")
								: activePage === "about"
									? t("settings.mobile.about")
									: t("settings.localLinux.title");
	const heroBadge =
		activePage === "providers"
			? providersBadge
			: activePage === "role-models"
				? defaultModelBadge
				: activePage === "usage"
					? usageBadge
					: activePage === "voice"
						? voiceEngine
						: activePage === "storage"
							? cacheLabel
							: activePage === "about"
								? version || undefined
								: localRuntimeLabel;

	return (
		<aside className="ms-settings-detail" aria-label={title} data-detail-page={activePage}>
			<div className="ms-settings-detail-inner">
				<header className="ms-settings-detail-head">
					<h2>{title}</h2>
				</header>
				{activePage !== "search" && <SettingsHeroCard variant={activePage} badge={heroBadge} />}
				<div className="ms-settings-detail-body">
					{activePage === "search" ? (
						<MobileSettingsSearchView
							client={client}
							query={searchQuery}
							onQueryChange={onSearchQueryChange}
							onNavigate={onNavigateFromSearch}
							onSetRequireAuth={onSetRequireAuth}
						/>
					) : activePage === "providers" || activePage === "role-models" || activePage === "usage" ? (
						<MobileModelsUsagePanel
							section={activePage}
							client={client}
							onOpenLocalLinux={onOpenLocalLinux}
							onOpenComputers={onOpenComputers}
							onDataChanged={onModelsDataChanged}
						/>
					) : activePage === "voice" ? (
						<div className="sh-settings-subpage ms-settings-detail-subpage">
							<MobileNativeSpeechCard offline={!client} />
							{client && <VoicePanel client={client} />}
						</div>
					) : activePage === "storage" ? (
						<MobileStorageSettings onCleared={() => {}} bare />
					) : activePage === "about" ? (
						<MobileAboutSettings link={currentLink} onOpenGuide={onOpenGuide} bare />
					) : (
						<LocalRuntimePanel currentLink={currentLink} onConnect={onConnect} bare />
					)}
				</div>
			</div>
		</aside>
	);
}

/** Full-screen mobile settings. Controls reuse the same preferences and host
 *  store as the connect screen and desktop header. */
export function MobileSettings({
	client,
	currentLink = "",
	phase,
	onSwitchTo,
	onConnectHost,
	onLeave,
}: {
	client?: SessionClient | null;
	currentLink?: string;
	phase?: ConnectionPhase;
	onSwitchTo?(link: string, name: string): void;
	onConnectHost?(link: string, name: string): void;
	onLeave?(): void;
}): ReactNode {
	const [page, setPage] = useState<SettingsPage | null>(null);
	const [searchQuery, setSearchQuery] = useState<string>("");
	const [onboardingOpen, setOnboardingOpen] = useState(false);
	const [requireAuth, setRequireAuth] = useState<boolean>(readRequireAuthPref);
	const [authAvailable, setAuthAvailable] = useState<boolean>(false);
	const openGuide = useCallback((): void => setOnboardingOpen(true), []);
	const closePage = useCallback((): boolean => {
		setPage(null);
		return true;
	}, []);
	const closeOnboarding = useCallback((): boolean => {
		setOnboardingOpen(false);
		return true;
	}, []);
	useBackLayer(65, page !== null, closePage);
	useBackLayer(75, onboardingOpen, closeOnboarding);

	useEffect(() => {
		const onOpenOnboarding = (): void => setOnboardingOpen(true);
		window.addEventListener(MOBILE_ONBOARDING_OPEN_EVENT, onOpenOnboarding);
		return () => window.removeEventListener(MOBILE_ONBOARDING_OPEN_EVENT, onOpenOnboarding);
	}, []);

	useEffect(() => {
		let alive = true;
		void isSystemAuthAvailable().then(available => {
			if (alive) setAuthAvailable(available);
		});
		return () => {
			alive = false;
		};
	}, []);

	const voiceEngine = useVoiceEngineLabel();
	const cacheLabel = useCacheFootprintLabel();
	const version = useAppVersion();
	const localRuntimeLabel = useLocalRuntimeRowLabel();
	const modelsSummary = useMobileModelsSummary(client);
	const isWide = useIsWideSettingsViewport();
	const providersBadge = !modelsSummary.connected
		? t("shell.modelsUsage.offlineBadge")
		: modelsSummary.configuredProviders !== null
			? t("shell.modelsUsage.configuredCount", { count: modelsSummary.configuredProviders })
			: undefined;
	const defaultModelBadge = !modelsSummary.connected
		? t("shell.modelsUsage.offlineBadge")
		: modelsSummary.defaultModel || t("shell.modelsUsage.autoLabel");
	const usageBadge = !modelsSummary.connected
		? t("shell.modelsUsage.offlineBadge")
		: modelsSummary.usageTokens30d !== null
			? formatCompactCount(modelsSummary.usageTokens30d)
			: undefined;
	const connectHandler = client && onSwitchTo ? onSwitchTo : onConnectHost;
	const guardedConnectHandler = useCallback(
		(link: string, name: string): void => {
			if (!connectHandler) return;
			if (!readRequireAuthPref()) {
				connectHandler(link, name);
				return;
			}
			void requireSystemAuthIfEnabled({
				title: t("shell.security.authPromptTitle"),
				subtitle: t("shell.security.authPromptSubtitle"),
			}).then(result => {
				if (result.authenticated) {
					connectHandler(link, name);
				} else {
					hapticSemantic("error");
				}
			});
		},
		[connectHandler],
	);
	const computerConnectHandler = connectHandler ? guardedConnectHandler : undefined;
	const activeDetailPage: SettingsPage = page ?? "local-linux";

	const handleSetRequireAuth = useCallback((next: boolean): void => {
		setRequireAuth(next);
		writeRequireAuthPref(next);
	}, []);

	const openLocalLinux = useCallback((): void => {
		setPage("local-linux");
	}, []);

	const openComputers = useCallback((): void => {
		if (!isWide) setPage(null);
		const sectionEl = document.getElementById("mobile-settings-computers");
		sectionEl?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
	}, [isWide]);

	const navigateFromSearch = useCallback(
		(target: SettingsDestinationId): void => {
			if (target === "guide") {
				setOnboardingOpen(true);
				return;
			}
			if (
				target === "providers" ||
				target === "role-models" ||
				target === "usage" ||
				target === "local-linux" ||
				target === "voice" ||
				target === "storage" ||
				target === "about"
			) {
				setPage(target);
				return;
			}
			// Inline master sections (appearance, computers, notifications): close phone search sheet and scroll into view.
			if (!isWide) setPage(null);
			const elementId =
				target === "appearance"
					? "mobile-settings-appearance"
					: target === "computers"
						? "mobile-settings-computers"
						: "mobile-settings-notifications";
			const sectionEl = document.getElementById(elementId);
			sectionEl?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
		},
		[isWide],
	);

	if (!isWide) {
		if (page === "providers" || page === "role-models" || page === "usage") {
			const subTitle =
				page === "providers"
					? t("shell.modelsUsage.providersTitle")
					: page === "role-models"
						? t("shell.modelsUsage.roleModelsTitle")
						: t("shell.modelsUsage.usageTitle");
			const subBadge =
				page === "providers" ? providersBadge : page === "role-models" ? defaultModelBadge : usageBadge;
			return (
				<SettingsSubPage title={subTitle} onBack={() => setPage(null)}>
					<SettingsHeroCard variant={page} badge={subBadge} />
					<MobileModelsUsagePanel
						section={page}
						client={client}
						onOpenLocalLinux={openLocalLinux}
						onOpenComputers={openComputers}
						onDataChanged={() => void modelsSummary.reloadSummary()}
					/>
				</SettingsSubPage>
			);
		}
		if (page === "search") {
			return (
				<>
					<SettingsSubPage title={t("shell.settingsSearchTitle")} onBack={() => setPage(null)}>
						<MobileSettingsSearchView
							client={client}
							query={searchQuery}
							onQueryChange={setSearchQuery}
							onNavigate={navigateFromSearch}
							onSetRequireAuth={handleSetRequireAuth}
						/>
					</SettingsSubPage>
					{onboardingOpen && <MobileOnboarding onComplete={() => setOnboardingOpen(false)} />}
				</>
			);
		}
		if (page === "voice") {
			return (
				<SettingsSubPage title={t("shell.settingsVoiceIo")} onBack={() => setPage(null)}>
					<SettingsHeroCard variant="voice" badge={voiceEngine} />
					<MobileNativeSpeechCard offline={!client} />
					{client && <VoicePanel client={client} />}
				</SettingsSubPage>
			);
		}
		if (page === "local-linux") {
			return (
				<SettingsSubPage title={t("settings.localLinux.title")} onBack={() => setPage(null)}>
					<SettingsHeroCard variant="local-linux" badge={localRuntimeLabel} />
					<LocalRuntimePanel currentLink={currentLink} onConnect={connectHandler} bare />
				</SettingsSubPage>
			);
		}
		if (page === "storage") {
			return (
				<SettingsSubPage title={t("settings.mobile.storage")} onBack={() => setPage(null)}>
					<SettingsHeroCard variant="storage" badge={cacheLabel} />
					<MobileStorageSettings onCleared={() => {}} bare />
				</SettingsSubPage>
			);
		}
		if (page === "about") {
			return (
				<>
					<SettingsSubPage title={t("settings.mobile.about")} onBack={() => setPage(null)}>
						<SettingsHeroCard variant="about" badge={version || undefined} />
						<MobileAboutSettings link={currentLink} onOpenGuide={openGuide} bare />
					</SettingsSubPage>
					{onboardingOpen && <MobileOnboarding onComplete={() => setOnboardingOpen(false)} />}
				</>
			);
		}
	}

	return (
		<div
			className="sh-mobile-settings"
			data-layout={isWide ? "split" : "single"}
			role="region"
			aria-label={t("settings.settings")}
		>
			<div className="ms-settings-master">
				<header className="ms-settings-master-head">
					<h1>{t("settings.settings")}</h1>
					<button
						type="button"
						className={`ms-search-trigger-btn${isWide && activeDetailPage === "search" ? " ms-search-trigger-btn--active" : ""}`}
						data-settings-search-trigger="true"
						aria-label={t("shell.settingsSearchAria")}
						title={t("shell.settingsSearchTitle")}
						aria-pressed={isWide && activeDetailPage === "search"}
						onClick={() => setPage("search")}
						{...pressableProps()}
					>
						<Search size={18} aria-hidden="true" />
					</button>
				</header>

				{/* Category 1: App & Experience (Appearance & Language — with Language
				 * folded inside — Notifications, and Voice Input & Output). */}
				<div className="ms-settings-category" data-settings-category="app-experience">
					<div className="ms-settings-category-label">{t("shell.settingsCatAppExperience")}</div>
					<div className="ms-settings-category-card">
						<section
							id="mobile-settings-appearance"
							className="sh-mobile-settings-section"
							data-tile="appearance"
							aria-labelledby="mobile-appearance-title"
						>
							<h3 id="mobile-appearance-title">{t("shell.settingsAppearanceLanguage")}</h3>
							<SettingsHeroCard variant="appearance" compact />
							<div className="sh-setting-group">
								<div className="sh-mobile-setting-row sh-mobile-setting-row--stack">
									<SettingLabel label={t("settings.theme")} icon={SunMoon} tile="theme" />
									<ThemeToggle />
								</div>
								<div className="sh-mobile-setting-row sh-mobile-setting-row--stack">
									<SettingLabel label={t("settings.accent")} icon={Palette} tile="accent" />
									<AccentSwatches />
								</div>
								<div className="sh-mobile-setting-row sh-mobile-setting-row--stack">
									<SettingLabel label={t("settings.interfaceFontSize")} icon={Type} tile="font" />
									<InterfaceFontSizeControl />
								</div>
								<div
									className="sh-mobile-setting-row sh-mobile-setting-row--stack"
									data-language-folded="appearance"
								>
									<SettingLabel label={t("settings.language")} icon={Languages} tile="language" />
									<MobileLanguageControl />
								</div>
								{isHarmonyShell() && (
									<div className="sh-mobile-setting-row sh-mobile-setting-row--stack">
										<span className="sh-setting-label">
											{t("settings.tabBarMaterial")}
											<small className="sh-setting-hint">{t("settings.materialHint")}</small>
										</span>
										<TabBarMaterialControl />
									</div>
								)}
							</div>
						</section>

						<MobileNotificationSettings />

						<section
							className="sh-mobile-settings-section"
							data-tile="voice"
							aria-label={t("shell.settingsVoiceIo")}
						>
							<div className="sh-setting-group">
								<SettingsNavRow
									icon={AudioLines}
									tile="voice"
									label={t("shell.settingsVoiceIo")}
									value={voiceEngine}
									active={isWide && activeDetailPage === "voice"}
									onOpen={() => setPage("voice")}
								/>
							</div>
						</section>
					</div>
				</div>

				{/* Category 2: Models & Usage (Providers, Default & Role Models, Usage & Quota + 1-tap catalog refresh). */}
				<div className="ms-settings-category" data-settings-category="models-usage">
					<div className="ms-settings-category-head">
						<div className="ms-settings-category-label">{t("shell.settingsCatModelsUsage")}</div>
						<button
							type="button"
							className="ms-category-sync-btn"
							data-models-catalog-sync="true"
							data-sync-state={modelsSummary.refreshState}
							disabled={!modelsSummary.connected || modelsSummary.refreshState === "loading"}
							onClick={() => void modelsSummary.refreshCatalog()}
							{...pressableProps()}
						>
							{modelsSummary.refreshState === "success" ? (
								<Check size={12} aria-hidden="true" />
							) : modelsSummary.refreshState === "error" ? (
								<AlertCircle size={12} aria-hidden="true" />
							) : (
								<RefreshCw
									size={12}
									className={modelsSummary.refreshState === "loading" ? "lr-spin" : ""}
									aria-hidden="true"
								/>
							)}
							<span>
								{modelsSummary.refreshState === "loading"
									? t("shell.modelsUsage.refreshingCatalog")
									: modelsSummary.refreshState === "success"
										? t("shell.modelsUsage.catalogRefreshed")
										: modelsSummary.refreshState === "error"
											? t("shell.modelsUsage.catalogRefreshFailed")
											: t("shell.modelsUsage.refreshCatalog")}
							</span>
						</button>
					</div>
					<div className="ms-settings-category-card">
						<section
							className="sh-mobile-settings-section"
							data-tile="models-usage"
							aria-label={t("shell.settingsCatModelsUsage")}
						>
							<div className="sh-setting-group">
								<SettingsNavRow
									icon={Server}
									tile="providers"
									label={t("shell.modelsUsage.providersTitle")}
									hint={t("shell.modelsUsage.providersHint")}
									value={providersBadge}
									active={isWide && activeDetailPage === "providers"}
									onOpen={() => setPage("providers")}
								/>
								<SettingsNavRow
									icon={Cpu}
									tile="role-models"
									label={t("shell.modelsUsage.roleModelsTitle")}
									hint={t("shell.modelsUsage.roleModelsHint")}
									value={defaultModelBadge}
									active={isWide && activeDetailPage === "role-models"}
									onOpen={() => setPage("role-models")}
								/>
								<SettingsNavRow
									icon={BarChart3}
									tile="usage"
									label={t("shell.modelsUsage.usageTitle")}
									hint={t("shell.modelsUsage.usageHint")}
									value={usageBadge}
									active={isWide && activeDetailPage === "usage"}
									onOpen={() => setPage("usage")}
								/>
							</div>
						</section>
					</div>
				</div>

				{/* Category 3: Workbench & Connections (Code Workbench + Computers & Security). */}
				<div className="ms-settings-category" data-settings-category="workbench-connections">
					<div className="ms-settings-category-label">{t("shell.settingsCatWorkbenchConnections")}</div>
					<div className="ms-settings-category-card">
						<section
							className="sh-mobile-settings-section"
							data-tile="local-linux"
							aria-label={t("settings.localLinux.navTitle")}
						>
							<div className="sh-setting-group">
								<SettingsNavRow
									icon={Terminal}
									tile="local-linux"
									label={t("settings.localLinux.navTitle")}
									hint={t("settings.localLinux.navHint")}
									value={localRuntimeLabel}
									active={isWide && activeDetailPage === "local-linux"}
									onOpen={() => setPage("local-linux")}
								/>
							</div>
						</section>

						<section
							id="mobile-settings-computers"
							className="sh-mobile-settings-section"
							data-tile="computers"
							aria-labelledby="mobile-hosts-title"
						>
							<h3 id="mobile-hosts-title">
								{t("shell.settingsComputersSecurity")}
								{phase === "live" || phase === "workspace" ? (
									<span className="sh-setting-section-note">{t("transcript.connected")}</span>
								) : null}
							</h3>
							<SettingsHeroCard
								variant="computers"
								badge={phase === "live" || phase === "workspace" ? t("transcript.connected") : undefined}
								compact
							/>
							<div className="sh-setting-group">
								<MobileComputers
									currentLink={currentLink}
									onConnect={computerConnectHandler}
									onLeave={onLeave}
								/>
								{(authAvailable || requireAuth) && (
									<SettingSwitch
										label={t("shell.security.requireAuth")}
										hint={t("shell.security.requireAuthHint")}
										icon={ShieldCheck}
										tile="computers"
										checked={requireAuth}
										onChange={next => {
											hapticSemantic("toggle");
											handleSetRequireAuth(next);
										}}
									/>
								)}
							</div>
						</section>
					</div>
				</div>

				{/* Category 3: System & Support (Storage & Privacy, Guide, About). */}
				<div className="ms-settings-category" data-settings-category="system-support">
					<div className="ms-settings-category-label">{t("shell.settingsCatSystemSupport")}</div>
					<div className="ms-settings-category-card">
						<section
							className="sh-mobile-settings-section"
							data-tile="general"
							aria-label={t("shell.settingsCatSystemSupport")}
						>
							<div className="sh-setting-group">
								<SettingsNavRow
									icon={Database}
									tile="storage"
									label={t("settings.mobile.storage")}
									value={cacheLabel}
									active={isWide && activeDetailPage === "storage"}
									onOpen={() => setPage("storage")}
								/>
								<SettingsNavRow
									icon={Sparkles}
									tile="accent"
									label={t("shell.guide.howMusepiWorks")}
									hint={t("shell.guide.howMusepiWorksHint")}
									onOpen={openGuide}
								/>
								<SettingsNavRow
									icon={Info}
									tile="about"
									label={t("settings.mobile.about")}
									value={version !== "" ? version : undefined}
									active={isWide && activeDetailPage === "about"}
									onOpen={() => setPage("about")}
								/>
							</div>
						</section>
					</div>
				</div>

				{onLeave && (
					<button type="button" className="sh-mobile-disconnect" onClick={onLeave}>
						<LogOut size={17} aria-hidden />
						<span>{t("settings.disconnect2")}</span>
					</button>
				)}
			</div>

			{isWide && (
				<>
					<div className="ms-settings-divider" aria-hidden="true">
						<span className="ms-settings-divider-grip" />
					</div>
					<SettingsDetailPane
						activePage={activeDetailPage}
						client={client}
						currentLink={currentLink}
						localRuntimeLabel={localRuntimeLabel}
						providersBadge={providersBadge ?? ""}
						defaultModelBadge={defaultModelBadge ?? ""}
						usageBadge={usageBadge ?? ""}
						voiceEngine={voiceEngine}
						cacheLabel={cacheLabel}
						version={version}
						searchQuery={searchQuery}
						onSearchQueryChange={setSearchQuery}
						onConnect={connectHandler}
						onOpenGuide={openGuide}
						onNavigateFromSearch={navigateFromSearch}
						onSetRequireAuth={handleSetRequireAuth}
						onOpenLocalLinux={openLocalLinux}
						onOpenComputers={openComputers}
						onModelsDataChanged={() => void modelsSummary.reloadSummary()}
					/>
				</>
			)}
			{onboardingOpen && <MobileOnboarding onComplete={() => setOnboardingOpen(false)} />}
		</div>
	);
}
