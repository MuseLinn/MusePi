import { GuiSelect, ScrollEdgeBlur, type SelectOption, useScrollShadow } from "@musepi/client-ui-primitives";
import type { LucideIcon } from "lucide-react";
import {
	AlertCircle,
	ArrowUp,
	AudioLines,
	BarChart3,
	Bell,
	Check,
	ChevronLeft,
	ChevronRight,
	Cloud,
	Cpu,
	Database,
	Info,
	Languages,
	Loader2,
	LogOut,
	Mic,
	Monitor,
	Palette,
	Pencil,
	Plug,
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
	Wand2,
	WifiOff,
	X,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getLocaleSnapshot, setLocale, t, type TranslationKey } from "../../i18n/index.js";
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
	removeHost,
	renameHost,
	type ResolvedHost,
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
import { stageLeavingScene } from "../../lib/scene-morph";
import { TextSearchIndex } from "../../lib/text-search";
import { resolveThemePresetLabel } from "../../lib/theme-preset-labels";
import {
	ACCENT_PRESETS,
	type AccentPreference,
	applyPairedPluginTheme,
	resolveActiveThemeId,
	setAccentPreference,
	setFollowDesktopTheme,
	setThemePreference,
	type ThemePreference,
	useAccentPreference,
	useFollowDesktopTheme,
	useSystemTheme,
	useThemeCatalog,
	useUiThemePreferences,
	useWallpapersEnabled,
} from "../../lib/theme.js";
import { formatCompactCount } from "../../lib/usage-insights";
import { VoicePanel } from "../panels/VoicePanel";
import { LocalRuntimePanel } from "./LocalRuntimePanel";
import { MobileCapabilitiesPanel } from "./MobileCapabilitiesPanel";
import { MobileModelsUsagePanel, useMobileModelsSummary } from "./MobileModelsUsagePanel";
import { MOBILE_ONBOARDING_OPEN_EVENT, MobileOnboarding } from "./MobileOnboarding";
import { MobileViewportEdgeBlur } from "./MobileViewportEdgeBlur";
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

/** Follow-desktop sync, color theme selector, and wallpaper toggle. */
function MobileColorThemeControls(): ReactNode {
	const locale = useLocale();
	const [followDesktop, setFollow] = useFollowDesktopTheme();
	const [wallpapersOn, setWallpapers] = useWallpapersEnabled();
	const resolved = useSystemTheme();
	const catalog = useThemeCatalog();
	const { unifiedMode, setUnifiedMode, setUnifiedTheme, setLightTheme, setDarkTheme } = useUiThemePreferences();

	const { options, itemById, pairedByMemberId } = useMemo(() => {
		const builtinGroup = t("settings.themeGroupBuiltin");
		const pluginGroup = t("settings.themeGroupPlugin");
		const byId = new Map<string, (typeof catalog.unifiedPresets)[number]>();
		const memberToPair = new Map<string, string>();
		const opts: SelectOption<string>[] = [];

		for (const item of catalog.unifiedPresets) {
			byId.set(item.id, item);
			if (item.lightId) memberToPair.set(item.lightId, item.id);
			if (item.darkId) memberToPair.set(item.darkId, item.id);
			opts.push({
				value: item.id,
				label: resolveThemePresetLabel(item.id, t, item.label),
				group: item.source === "builtin" ? builtinGroup : pluginGroup,
			});
		}

		const schemeItems = resolved === "light" ? catalog.lightPresets : catalog.darkPresets;
		for (const item of schemeItems) {
			if (item.source === "builtin" || memberToPair.has(item.id)) continue;
			byId.set(item.id, item);
			opts.push({
				value: item.id,
				label: resolveThemePresetLabel(item.id, t, item.label),
				group: pluginGroup,
			});
		}

		return { options: opts, itemById: byId, pairedByMemberId: memberToPair };
	}, [catalog, resolved, locale]);

	const rawActiveId = resolveActiveThemeId(resolved);
	const activeValue = pairedByMemberId.get(rawActiveId) ?? (itemById.has(rawActiveId) ? rawActiveId : "default");
	const activeItem = itemById.get(activeValue);
	const activeLabel = resolveThemePresetLabel(activeValue, t, activeItem?.label);

	const handleSelectTheme = (next: string): void => {
		setFollowDesktopTheme(false);
		const item = itemById.get(next);
		if (next.startsWith("pair:") && item?.lightId && item.darkId) {
			if (unifiedMode) {
				setUnifiedTheme(next);
			} else {
				applyPairedPluginTheme(item.lightId, item.darkId, next.slice("pair:".length));
			}
			return;
		}
		if (item && item.source !== "builtin") {
			if (unifiedMode) setUnifiedMode(false);
			if (resolved === "light") setLightTheme(next);
			else setDarkTheme(next);
			return;
		}
		if (!unifiedMode) setUnifiedMode(true);
		setUnifiedTheme(next);
	};

	return (
		<>
			<SettingSwitch
				label={t("settings.followDesktopTheme")}
				hint={
					followDesktop
						? t("settings.followDesktopThemeHint", { theme: activeLabel })
						: t("settings.followDesktopThemeHintOff")
				}
				icon={Monitor}
				tile="theme"
				checked={followDesktop}
				onChange={next => {
					hapticSemantic("toggle");
					setFollow(next);
				}}
			/>
			<div className="sh-mobile-setting-row sh-mobile-setting-row--stack" data-mobile-theme-select="">
				<SettingLabel label={t("settings.unifiedTheme")} icon={Palette} tile="theme" />
				<GuiSelect
					className="ms-search-model-select"
					ariaLabel={t("settings.unifiedTheme")}
					value={activeValue}
					options={options}
					onChange={handleSelectTheme}
				/>
			</div>
			<SettingSwitch
				label={t("settings.themeWallpapers")}
				icon={Sparkles}
				tile="accent"
				checked={wallpapersOn}
				onChange={next => {
					hapticSemantic("toggle");
					setWallpapers(next);
				}}
			/>
		</>
	);
}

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
	| "permissions"
	| "presets"
	| "extensions"
	| "sync"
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
		id: "permissions",
		categoryKey: "shell.settingsCatAgentCapabilities",
		labelKey: "shell.capPermissionsTitle",
		icon: ShieldCheck,
		tile: "permissions",
		bilingualKeywords: [
			"Permissions & Approvals",
			"权限与审批",
			"approval mode yolo always-ask write review allow deny tool rules 权限 审批 自动审查 完全权限 规则",
		],
	},
	{
		id: "presets",
		categoryKey: "shell.settingsCatAgentCapabilities",
		labelKey: "shell.capPresetsTitle",
		icon: Wand2,
		tile: "presets",
		bilingualKeywords: [
			"Presets & Memory",
			"预设与记忆",
			"agent preset default memory pin forget clear 预设 记忆 长期记忆 置顶 清空",
		],
	},
	{
		id: "extensions",
		categoryKey: "shell.settingsCatAgentCapabilities",
		labelKey: "shell.capExtensionsTitle",
		icon: Plug,
		tile: "extensions",
		bilingualKeywords: [
			"Extensions & Connectors",
			"扩展与连接器",
			"plugins connectors mcp server probe readonly 扩展 插件 连接器 只读 探测",
		],
	},
	{
		id: "sync",
		categoryKey: "shell.settingsCatWorkbenchConnections",
		labelKey: "shell.capSyncTitle",
		icon: Cloud,
		tile: "sync",
		bilingualKeywords: [
			"Encrypted Sync",
			"跨端加密同步",
			"sync github webdav drive passphrase backup preview undo 同步 加密 口令 备份 撤销",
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
type SettingsPage =
	| "providers"
	| "role-models"
	| "usage"
	| "permissions"
	| "presets"
	| "extensions"
	| "sync"
	| "local-linux"
	| "voice"
	| "storage"
	| "about"
	| "search";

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
	const subPageRef = useRef<HTMLDivElement | null>(null);
	return (
		<div ref={subPageRef} className="sh-settings-subpage">
			<MobileViewportEdgeBlur anchorRef={subPageRef} selector=".sh-tab-page, .sh-panel" />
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
			{...pressableProps({ disabled })}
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

export type MobileActionableSettingKey =
	"theme" | "accent" | "fontScale" | "language" | "requireAuth" | "notifications";

export type MobileActionableControlKind = "segmented" | "select" | "toggle";
export type MobileActionableValue = string | boolean;

export interface MobileActionableOption {
	value: MobileActionableValue;
	label: () => string;
}

export interface MobileSettingApplyDeps {
	onSetRequireAuth(enabled: boolean): void;
}

export interface MobileActionableSettingDef {
	key: MobileActionableSettingKey;
	section: SettingsDestinationId;
	control: MobileActionableControlKind;
	label: () => string;
	description: string;
	options: readonly MobileActionableOption[];
	readCurrent(): MobileActionableValue;
	applyValue(value: MobileActionableValue, deps: MobileSettingApplyDeps): void;
	formatValue(value: MobileActionableValue): string;
}

type ExtendedFontScale = "13" | "14" | "15" | "16" | "17";

function readMobileThemePref(): ThemePreference {
	try {
		const raw = localStorage.getItem("musepi.theme.preference.v1") ?? localStorage.getItem("omp-collab-theme");
		if (raw === "light" || raw === "dark" || raw === "system") return raw;
	} catch {
		// storage unavailable
	}
	return "system";
}

function readMobileAccentPref(): Exclude<AccentPreference, "custom"> {
	try {
		const raw = localStorage.getItem("musepi.theme.accent.v1") ?? localStorage.getItem("omp-collab-accent");
		if (raw === "theme" || raw === "brand" || raw === "mono" || raw === "ocean" || raw === "jade") return raw;
	} catch {
		// storage unavailable
	}
	return "theme";
}

function readMobileFontScalePref(): ExtendedFontScale {
	try {
		const raw = localStorage.getItem(INTERFACE_FONT_SCALE_KEY);
		if (raw === "13" || raw === "14" || raw === "15" || raw === "16" || raw === "17") return raw;
	} catch {
		// storage unavailable
	}
	return "15";
}

function applyMobileFontScalePref(value: ExtendedFontScale): void {
	if (typeof document !== "undefined") {
		document.documentElement.style.setProperty("--gui-font-scale", `${value}px`);
	}
	try {
		localStorage.setItem(INTERFACE_FONT_SCALE_KEY, value);
	} catch {
		// storage unavailable
	}
	publishFontScalePref(value);
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent(MOBILE_FONT_SCALE_EVENT, { detail: value }));
	}
}

function formatMobileOptionLabel(options: readonly MobileActionableOption[], value: MobileActionableValue): string {
	const match = options.find(opt => opt.value === value);
	return match ? match.label() : String(value);
}

/** Canonical catalog of mobile settings executable directly from an AI Proposal Card. */
export const MOBILE_ACTIONABLE_SETTINGS: readonly MobileActionableSettingDef[] = [
	{
		key: "theme",
		section: "appearance",
		control: "segmented",
		label: () => t("shell.settingsAiOptTheme"),
		description: "Color scheme: light, dark, or system",
		options: [
			{ value: "light", label: () => t("shell.settingsAiOptThemeLight") },
			{ value: "dark", label: () => t("shell.settingsAiOptThemeDark") },
			{ value: "system", label: () => t("shell.settingsAiOptThemeSystem") },
		],
		readCurrent: readMobileThemePref,
		applyValue: value => {
			if (value === "light" || value === "dark" || value === "system") setThemePreference(value);
		},
		formatValue(value) {
			return formatMobileOptionLabel(this.options, value);
		},
	},
	{
		key: "accent",
		section: "appearance",
		control: "select",
		label: () => t("shell.settingsAiOptAccent"),
		description: "Accent palette preset: theme, brand, mono, ocean, jade",
		options: [
			{ value: "theme", label: () => t(ACCENT_LABEL.theme) },
			{ value: "brand", label: () => t(ACCENT_LABEL.brand) },
			{ value: "mono", label: () => t(ACCENT_LABEL.mono) },
			{ value: "ocean", label: () => t(ACCENT_LABEL.ocean) },
			{ value: "jade", label: () => t(ACCENT_LABEL.jade) },
		],
		readCurrent: readMobileAccentPref,
		applyValue: value => {
			if (value === "theme" || value === "brand" || value === "mono" || value === "ocean" || value === "jade") {
				setAccentPreference(value);
			}
		},
		formatValue(value) {
			return formatMobileOptionLabel(this.options, value);
		},
	},
	{
		key: "fontScale",
		section: "appearance",
		control: "select",
		label: () => t("shell.settingsAiOptFontScale"),
		description: "Interface font size in px: 13, 14, 15, 16, or 17",
		options: [
			{ value: "13", label: () => "13px" },
			{ value: "14", label: () => "14px" },
			{ value: "15", label: () => "15px" },
			{ value: "16", label: () => "16px" },
			{ value: "17", label: () => "17px" },
		],
		readCurrent: readMobileFontScalePref,
		applyValue: value => {
			if (value === "13" || value === "14" || value === "15" || value === "16" || value === "17") {
				applyMobileFontScalePref(value);
			}
		},
		formatValue(value) {
			return formatMobileOptionLabel(this.options, value);
		},
	},
	{
		key: "language",
		section: "appearance",
		control: "segmented",
		label: () => t("shell.settingsAiOptLanguage"),
		description: "Display language: zh-CN or en-US",
		options: [
			{ value: "zh-CN", label: () => t("settings.languageNameZh") },
			{ value: "en-US", label: () => t("settings.languageNameEn") },
		],
		readCurrent: () => (getLocaleSnapshot().toLowerCase().startsWith("zh") ? "zh-CN" : "en-US"),
		applyValue: value => {
			setLocale(value === "zh-CN" ? "zh-CN" : "en-US");
		},
		formatValue(value) {
			return formatMobileOptionLabel(this.options, value);
		},
	},
	{
		key: "requireAuth",
		section: "computers",
		control: "toggle",
		label: () => t("shell.settingsAiOptRequireAuth"),
		description: "Require biometric or screen-lock auth before connecting",
		options: [
			{ value: true, label: () => t("shell.settingsAiOptOn") },
			{ value: false, label: () => t("shell.settingsAiOptOff") },
		],
		readCurrent: readRequireAuthPref,
		applyValue: (value, deps) => {
			deps.onSetRequireAuth(value === true);
		},
		formatValue(value) {
			return formatMobileOptionLabel(this.options, value);
		},
	},
	{
		key: "notifications",
		section: "notifications",
		control: "toggle",
		label: () => t("shell.settingsAiOptNotifications"),
		description: "Live notifications on turn finish and approval prompts",
		options: [
			{ value: true, label: () => t("shell.settingsAiOptOn") },
			{ value: false, label: () => t("shell.settingsAiOptOff") },
		],
		readCurrent: () => readMobilePref("notifyOnFinish", true) || readMobilePref("notifyOnAsk", true),
		applyValue: value => {
			const enabled = value === true;
			writeMobilePref("notifyOnFinish", enabled);
			writeMobilePref("notifyOnAsk", enabled);
			if (typeof window !== "undefined") window.dispatchEvent(new Event(MOBILE_NOTIFY_SYNC_EVENT));
		},
		formatValue(value) {
			return formatMobileOptionLabel(this.options, value);
		},
	},
];

export function getMobileActionableSetting(key: string): MobileActionableSettingDef | undefined {
	return MOBILE_ACTIONABLE_SETTINGS.find(item => item.key === key);
}

export interface MobileAgentProposalItem {
	key: MobileActionableSettingKey;
	value: MobileActionableValue;
	reason?: string;
}

export type MobileSettingsAgentState =
	| { status: "idle" }
	| { status: "thinking"; query: string; model: string }
	| {
			status: "proposal";
			query: string;
			model: string;
			reply: string;
			proposals: MobileAgentProposalItem[];
			section?: SettingsDestinationId;
			applied?: boolean;
	  }
	| {
			status: "answer";
			query: string;
			model: string;
			reply: string;
	  }
	| {
			status: "navigate";
			query: string;
			model: string;
			reply: string;
			section: SettingsDestinationId;
	  }
	| {
			status: "offline" | "error";
			query: string;
			model: string;
			message: string;
			localFallback?: DeterministicSettingsAction;
	  };

export type MobileSettingsAgentResult = Exclude<MobileSettingsAgentState, { status: "idle" | "thinking" }>;

export interface ParsedMobileAgentPayload {
	kind: "proposal" | "answer" | "navigate";
	reply: string;
	proposals: MobileAgentProposalItem[];
	section?: SettingsDestinationId;
}

const VALID_MOBILE_SECTIONS = new Set<string>(SETTINGS_SEARCH_ENTRIES.map(entry => entry.id));

function coerceMobileOptionValue(def: MobileActionableSettingDef, raw: unknown): MobileActionableValue | null {
	for (const opt of def.options) {
		if (opt.value === raw) return opt.value;
		if (typeof opt.value === "boolean") {
			if (typeof raw === "boolean" && raw === opt.value) return opt.value;
			if (typeof raw === "string") {
				const lower = raw.trim().toLowerCase();
				if ((lower === "true" || lower === "on" || lower === "1") && opt.value) return true;
				if ((lower === "false" || lower === "off" || lower === "0") && !opt.value) return false;
			}
			continue;
		}
		if (typeof raw === "number" && String(raw) === opt.value) return opt.value;
		if (typeof raw === "string" && raw.trim().toLowerCase() === opt.value.toLowerCase()) return opt.value;
	}
	return null;
}

function extractFirstJsonObject(raw: string): string | null {
	const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
	if (fenced?.[1]) {
		const inner = fenced[1].trim();
		if (inner.startsWith("{")) return inner;
	}
	const start = raw.indexOf("{");
	if (start < 0) return null;
	let depth = 0;
	let inString = false;
	let escaped = false;
	for (let i = start; i < raw.length; i++) {
		const ch = raw[i];
		if (inString) {
			if (escaped) escaped = false;
			else if (ch === "\\") escaped = true;
			else if (ch === '"') inString = false;
			continue;
		}
		if (ch === '"') inString = true;
		else if (ch === "{") depth++;
		else if (ch === "}") {
			depth--;
			if (depth === 0) return raw.slice(start, i + 1);
		}
	}
	return null;
}

/** Parse strict JSON `{ kind: "proposal" | "answer" | "navigate", reply, proposals, section }`.
 *  Plain text degrades gracefully to `{ kind: "answer" }`. */
export function parseMobileSettingsAgentJson(raw: string): ParsedMobileAgentPayload | null {
	const trimmed = raw.trim();
	if (trimmed === "") return null;

	const candidate = extractFirstJsonObject(trimmed);
	if (candidate) {
		try {
			const parsed = JSON.parse(candidate) as Record<string, unknown>;
			if (parsed && typeof parsed === "object") {
				const reply = typeof parsed.reply === "string" ? parsed.reply.trim() : "";
				const rawSection = typeof parsed.section === "string" ? parsed.section.trim() : "";
				const section = VALID_MOBILE_SECTIONS.has(rawSection) ? (rawSection as SettingsDestinationId) : undefined;
				const proposals: MobileAgentProposalItem[] = [];
				if (Array.isArray(parsed.proposals)) {
					for (const row of parsed.proposals) {
						if (!row || typeof row !== "object") continue;
						const item = row as Record<string, unknown>;
						const key = typeof item.key === "string" ? item.key.trim() : "";
						const def = getMobileActionableSetting(key);
						if (!def) continue;
						const value = coerceMobileOptionValue(def, item.value);
						if (value === null) continue;
						if (proposals.some(existing => existing.key === def.key)) continue;
						const reason =
							typeof item.reason === "string" && item.reason.trim() !== "" ? item.reason.trim() : undefined;
						proposals.push({ key: def.key, value, ...(reason ? { reason } : {}) });
					}
				}
				const kind = parsed.kind;
				if (kind === "proposal" && proposals.length > 0) {
					return { kind: "proposal", reply, proposals, ...(section ? { section } : {}) };
				}
				if (kind === "navigate" && section) {
					return { kind: "navigate", reply, proposals: [], section };
				}
				if (proposals.length > 0) {
					return { kind: "proposal", reply, proposals, ...(section ? { section } : {}) };
				}
				if (kind === "answer" && reply !== "") {
					return { kind: "answer", reply, proposals: [] };
				}
				if (section) {
					return { kind: "navigate", reply, proposals: [], section };
				}
				if (reply !== "") {
					return { kind: "answer", reply, proposals: [] };
				}
			}
		} catch {
			// Fall through to plain-text answer degradation.
		}
	}

	return { kind: "answer", reply: trimmed, proposals: [] };
}

/** Build structured JSON prompt carrying the live catalog values for the helper model. */
export function buildMobileSettingsAgentPrompt(query: string, locale = getLocaleSnapshot()): string {
	const catalogLines = MOBILE_ACTIONABLE_SETTINGS.map(item => {
		const opts = item.options.map(opt => JSON.stringify(opt.value)).join(" | ");
		const current = JSON.stringify(item.readCurrent());
		return `- ${item.key} (${item.label()}): options=[${opts}], current=${current}`;
	}).join("\n");
	const sections = [...VALID_MOBILE_SECTIONS].join(", ");
	const langHint = locale.toLowerCase().startsWith("zh") ? "简体中文" : "English";
	return [
		"You are MusePi's mobile settings assistant. Do NOT call tools.",
		`Respond ONLY with a single JSON object (no prose outside JSON), replying in ${langHint}:`,
		'{"kind":"proposal"|"answer"|"navigate","reply":"short helpful text","proposals":[{"key":"<key>","value":<option>,"reason":"short reason"}],"section":"<optional section id>"}',
		"Rules:",
		"- Use kind='proposal' when the user wants to change one or more catalog settings below. Include only exact catalog keys and option values.",
		"- Use kind='navigate' when the user wants to open a settings section not directly toggled below.",
		"- Use kind='answer' for questions or explanations.",
		"Actionable settings:",
		catalogLines,
		`Sections: ${sections}`,
		`User request: ${query.trim()}`,
	].join("\n");
}

function extractMobileAssistantText(content: unknown): string {
	if (typeof content === "string") {
		const trimmed = content.trim();
		if (trimmed.startsWith("[")) {
			try {
				const parsed = JSON.parse(trimmed) as unknown;
				if (Array.isArray(parsed)) return extractMobileAssistantText(parsed);
			} catch {
				// Return raw string below.
			}
		}
		return trimmed;
	}
	if (Array.isArray(content)) {
		const parts: string[] = [];
		for (const item of content) {
			if (typeof item === "string") parts.push(item);
			else if (item && typeof item === "object") {
				const block = item as { type?: unknown; text?: unknown };
				if ((block.type === "text" || block.type === undefined) && typeof block.text === "string") {
					parts.push(block.text);
				}
			}
		}
		return parts.join("").trim();
	}
	return "";
}

function isMobileDisconnectError(err: unknown): boolean {
	const msg = err instanceof Error ? err.message.toLowerCase() : String(err ?? "").toLowerCase();
	return (
		msg.includes("not connected") ||
		msg.includes("connection closed") ||
		msg.includes("cannot connect") ||
		msg.includes("econnrefused") ||
		msg.includes("websocket") ||
		msg.includes("socket") ||
		msg.includes("unknown method")
	);
}

const MOBILE_AGENT_TIMEOUT_MS = 25_000;
const MOBILE_AGENT_POLL_MS = 1_500;

/** Invoke the connected daemon with an ephemeral session, wait via event/poll,
 *  always clean up fail-soft (`session.abort` / `session.close` / `session.delete`),
 *  and return an honest structured result (never disguising local regex as AI). */
export async function runMobileSettingsAgent({
	query,
	client,
	model,
	signal,
	timeoutMs = MOBILE_AGENT_TIMEOUT_MS,
	pollMs = MOBILE_AGENT_POLL_MS,
}: {
	query: string;
	client?: SessionClient | null;
	model?: string | null;
	signal?: AbortSignal;
	timeoutMs?: number;
	pollMs?: number;
}): Promise<MobileSettingsAgentResult | null> {
	const trimmed = query.trim();
	const modelUsed = model && isValidProviderModelId(model) ? model.trim() : "";
	const modelLabel = modelUsed !== "" ? modelUsed : t("shell.settingsAiModelAuto");
	const localFallback = parseDeterministicSettingsIntent(trimmed) ?? undefined;

	if (!client) {
		return {
			status: "offline",
			query: trimmed,
			model: modelLabel,
			message: t("shell.settingsAiOfflineDesc"),
			...(localFallback ? { localFallback } : {}),
		};
	}

	if (signal?.aborted) return null;

	const prompt = buildMobileSettingsAgentPrompt(trimmed);
	let sessionId: string | null = null;
	let finished = false;
	let removeListener: (() => void) | null = null;

	const cleanupSession = async (): Promise<void> => {
		removeListener?.();
		removeListener = null;
		if (!sessionId) return;
		const sid = sessionId;
		sessionId = null;
		if (!finished) {
			await client.rpc("session.abort", { sessionId: sid }).catch(() => {});
		}
		await client.rpc("session.close", { sessionId: sid }).catch(() => {});
		await client.rpc("session.delete", { sessionId: sid }).catch(() => {});
	};

	try {
		const createParams: Record<string, unknown> = {};
		if (modelUsed !== "") createParams.modelPattern = modelUsed;
		const created = await client.rpc<{ sessionId?: string; id?: string }>("session.create", createParams, {
			timeoutMs: Math.min(timeoutMs, 20_000),
		});
		if (signal?.aborted) {
			sessionId = created?.sessionId ?? created?.id ?? null;
			return null;
		}
		sessionId = created?.sessionId ?? created?.id ?? null;
		if (!sessionId) {
			return {
				status: "error",
				query: trimmed,
				model: modelLabel,
				message: t("shell.settingsAiErrorTitle"),
				...(localFallback ? { localFallback } : {}),
			};
		}
		const sid = sessionId;

		const replyText = await new Promise<string>((resolve, reject) => {
			let settled = false;
			let lastStreamText = "";
			let pollTimer: ReturnType<typeof setTimeout> | null = null;

			const done = (fn: () => void): void => {
				if (settled) return;
				settled = true;
				clearTimeout(timeoutHandle);
				if (pollTimer) clearTimeout(pollTimer);
				signal?.removeEventListener("abort", onAbort);
				removeListener?.();
				removeListener = null;
				fn();
			};

			const onAbort = (): void => {
				done(() => reject(new DOMException("Aborted", "AbortError")));
			};

			const timeoutHandle = setTimeout(() => {
				done(() => reject(new Error(t("shell.settingsAiErrorTitle"))));
			}, timeoutMs);

			signal?.addEventListener("abort", onAbort, { once: true });

			if (typeof client.onDaemonEvent === "function") {
				removeListener = client.onDaemonEvent(event => {
					const evSession = typeof event.sessionId === "string" ? event.sessionId : undefined;
					if (evSession && evSession !== sid) return;
					const payload = (event.payload ?? event) as {
						type?: string;
						message?: { role?: string; content?: unknown };
						messages?: Array<{ role?: string; content?: unknown }>;
					};
					if (payload.type === "message_update" && payload.message?.role === "assistant") {
						const text = extractMobileAssistantText(payload.message.content);
						if (text !== "") lastStreamText = text;
					} else if (payload.type === "message_end" && payload.message?.role === "assistant") {
						const text = extractMobileAssistantText(payload.message.content) || lastStreamText;
						if (text !== "") {
							finished = true;
							done(() => resolve(text));
						}
					} else if (payload.type === "agent_end") {
						const tail = [...(payload.messages ?? [])].reverse().find(m => m?.role === "assistant");
						const text = extractMobileAssistantText(tail?.content) || lastStreamText;
						finished = true;
						if (text !== "") done(() => resolve(text));
						else done(() => reject(new Error(t("shell.settingsAiErrorTitle"))));
					}
				});
			}

			const schedulePoll = (): void => {
				if (settled) return;
				pollTimer = setTimeout(() => {
					if (settled) return;
					void client
						.rpc<Array<{ role?: string; content?: unknown }>>("history.messages", {
							sessionId: sid,
							limit: 10,
							tail: true,
						})
						.then(rows => {
							if (settled || !Array.isArray(rows)) return;
							const assistant = [...rows].reverse().find(row => row?.role === "assistant");
							const text = extractMobileAssistantText(assistant?.content);
							if (text !== "") {
								finished = true;
								done(() => resolve(text));
								return;
							}
							schedulePoll();
						})
						.catch(() => {
							if (!settled) schedulePoll();
						});
				}, pollMs);
			};

			void (async () => {
				await client.rpc("session.subscribe", { sessionId: sid }).catch(() => {});
				if (settled) return;
				await client.rpc("session.send", { sessionId: sid, text: prompt });
				schedulePoll();
			})().catch(err => {
				done(() => reject(err));
			});
		});

		const parsed = parseMobileSettingsAgentJson(replyText);
		if (!parsed) {
			return {
				status: "error",
				query: trimmed,
				model: modelLabel,
				message: t("shell.settingsAiErrorTitle"),
				...(localFallback ? { localFallback } : {}),
			};
		}
		if (parsed.kind === "proposal") {
			return {
				status: "proposal",
				query: trimmed,
				model: modelLabel,
				reply: parsed.reply,
				proposals: parsed.proposals,
				...(parsed.section ? { section: parsed.section } : {}),
			};
		}
		if (parsed.kind === "navigate" && parsed.section) {
			return {
				status: "navigate",
				query: trimmed,
				model: modelLabel,
				reply: parsed.reply,
				section: parsed.section,
			};
		}
		return {
			status: "answer",
			query: trimmed,
			model: modelLabel,
			reply: parsed.reply,
		};
	} catch (err) {
		if (signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) {
			return null;
		}
		if (isMobileDisconnectError(err)) {
			return {
				status: "offline",
				query: trimmed,
				model: modelLabel,
				message: t("shell.settingsAiOfflineDesc"),
				...(localFallback ? { localFallback } : {}),
			};
		}
		const msg =
			err instanceof Error && err.message.trim() !== "" ? err.message.trim() : t("shell.settingsAiErrorTitle");
		return {
			status: "error",
			query: trimmed,
			model: modelLabel,
			message: msg,
			...(localFallback ? { localFallback } : {}),
		};
	} finally {
		await cleanupSession();
	}
}

/** Dedicated Search Settings view (right detail pane on wide screens, pushed sub-page on phones):
 *  - Typing filters ONLY clearly labeled local section matches (or "猜你想找" when empty).
 *  - Pressing Enter or tapping the circular ↑ button explicitly invokes the live daemon agent
 *    and renders Proposal / Answer / Navigate / honest Offline or Error cards. */
export function MobileSettingsSearchView({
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
	const [aiState, setAiState] = useState<MobileSettingsAgentState>({ status: "idle" });
	const [proposalDrafts, setProposalDrafts] = useState<Record<string, MobileActionableValue>>({});
	const [applyVersion, setApplyVersion] = useState<number>(0);
	const [applyFeedback, setApplyFeedback] = useState<string>("");
	const abortRef = useRef<AbortController | null>(null);
	const reqSeqRef = useRef<number>(0);

	useEffect(() => {
		return () => {
			abortRef.current?.abort();
			abortRef.current = null;
		};
	}, []);

	const cancelInFlight = useCallback((): void => {
		reqSeqRef.current += 1;
		abortRef.current?.abort();
		abortRef.current = null;
		setAiState({ status: "idle" });
		setApplyFeedback("");
	}, []);

	const searchIndex = useMemo(() => {
		void locale;
		return new TextSearchIndex(SETTINGS_SEARCH_ENTRIES, entry => ({
			fuzzy: [t(entry.labelKey), t(entry.categoryKey), ...entry.bilingualKeywords],
			substring: [entry.id, ...entry.bilingualKeywords],
		}));
	}, [locale]);

	const trimmedQuery = query.trim();
	const matchedEntries = useMemo(() => {
		if (trimmedQuery === "") return [];
		const direct = [...searchIndex.search(trimmedQuery)];
		const hint = parseDeterministicSettingsIntent(trimmedQuery);
		if (hint) {
			const targetId = targetSectionForAction(hint);
			if (!direct.some(entry => entry.id === targetId)) {
				const resolved = SETTINGS_SEARCH_ENTRIES.find(entry => entry.id === targetId);
				if (resolved) direct.unshift(resolved);
			}
		}
		return direct;
	}, [searchIndex, trimmedQuery]);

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
		setApplyVersion(v => v + 1);
		setApplyFeedback(t("shell.settingsAiApplied", { summary: describeDeterministicAction(action) }));
	};

	const submitToAi = async (explicitQuery?: string): Promise<void> => {
		const text = (explicitQuery ?? query).trim();
		if (text === "") return;
		abortRef.current?.abort();
		const controller = new AbortController();
		abortRef.current = controller;
		const reqSeq = reqSeqRef.current + 1;
		reqSeqRef.current = reqSeq;
		const modelLabel = searchModel !== "" ? searchModel : t("shell.settingsAiModelAuto");
		setApplyFeedback("");
		setProposalDrafts({});
		setAiState({ status: "thinking", query: text, model: modelLabel });

		const result = await runMobileSettingsAgent({
			query: text,
			client,
			model: searchModel !== "" ? searchModel : null,
			signal: controller.signal,
		});
		if (reqSeqRef.current !== reqSeq || result === null) return;
		if (result.status === "proposal") {
			const nextDrafts: Record<string, MobileActionableValue> = {};
			for (const item of result.proposals) {
				nextDrafts[item.key] = item.value;
			}
			setProposalDrafts(nextDrafts);
		}
		setAiState(result);
	};

	const applyProposals = (): void => {
		if (aiState.status !== "proposal") return;
		const summaries: string[] = [];
		const deps: MobileSettingApplyDeps = { onSetRequireAuth };
		for (const item of aiState.proposals) {
			const def = getMobileActionableSetting(item.key);
			if (!def) continue;
			const chosen = proposalDrafts[item.key] ?? item.value;
			def.applyValue(chosen, deps);
			summaries.push(`${def.label()} → ${def.formatValue(chosen)}`);
		}
		hapticSemantic("confirm");
		setApplyVersion(v => v + 1);
		setAiState({ ...aiState, applied: true });
		setApplyFeedback(t("shell.settingsAiApplied", { summary: summaries.join(" · ") }));
	};

	const sectionLabel = (id: SettingsDestinationId): string => {
		const entry = SETTINGS_SEARCH_ENTRIES.find(item => item.id === id);
		return entry ? t(entry.labelKey) : id;
	};

	// Depend on applyVersion so current readouts refresh immediately after Apply.
	void applyVersion;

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
						if (aiState.status !== "idle") cancelInFlight();
						else setApplyFeedback("");
						onQueryChange(event.target.value);
					}}
					onKeyDown={event => {
						if (event.key === "Enter" && trimmedQuery !== "") {
							event.preventDefault();
							void submitToAi();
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
							cancelInFlight();
							onQueryChange("");
						}}
					>
						<X size={14} aria-hidden="true" />
					</button>
				)}
				<button
					type="button"
					className="ms-search-send-btn"
					data-settings-ai-send="true"
					disabled={trimmedQuery === "" || aiState.status === "thinking"}
					aria-label={t("shell.settingsAiSendAria")}
					title={t("shell.settingsAiSendAria")}
					onClick={() => void submitToAi()}
				>
					<ArrowUp size={15} strokeWidth={2.4} aria-hidden="true" />
				</button>
			</div>

			<div className="ms-search-model-pill-row" data-settings-search-model="true">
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

			{aiState.status === "thinking" && (
				<section
					className="ms-ai-card ms-ai-card--thinking"
					data-settings-ai-card="true"
					data-settings-ai-status="thinking"
					aria-live="polite"
				>
					<div className="ms-ai-thinking-row">
						<Loader2 size={16} className="ms-ai-spinner" aria-hidden="true" />
						<span className="ms-ai-thinking-text">{t("shell.settingsAiThinking", { model: aiState.model })}</span>
						<button
							type="button"
							className="ms-ai-ghost-btn"
							data-settings-ai-cancel="true"
							onClick={cancelInFlight}
						>
							{t("shell.settingsAiCancel")}
						</button>
					</div>
				</section>
			)}

			{aiState.status === "proposal" && (
				<section
					className="ms-ai-card ms-ai-card--proposal"
					data-settings-ai-card="true"
					data-settings-ai-status="proposal"
					aria-live="polite"
				>
					<div className="ms-ai-card-head">
						<span className="ms-ai-card-title">
							<Sparkles size={14} aria-hidden="true" />
							<span>{t("shell.settingsAiProposalTitle", { model: aiState.model })}</span>
						</span>
						{aiState.applied && (
							<span className="ms-ai-status-badge ms-ai-status-badge--ok">
								<Check size={12} aria-hidden="true" />
								<span>{t("shell.settingsAiAppliedBadge")}</span>
							</span>
						)}
					</div>
					{aiState.reply !== "" && <p className="ms-ai-card-desc">{aiState.reply}</p>}
					<div className="ms-ai-proposal-list">
						{aiState.proposals.map(proposal => {
							const def = getMobileActionableSetting(proposal.key);
							if (!def) return null;
							const currentVal = def.readCurrent();
							const draftVal = proposalDrafts[proposal.key] ?? proposal.value;
							return (
								<div key={proposal.key} className="ms-ai-proposal-row" data-settings-ai-proposal={proposal.key}>
									<div className="ms-ai-proposal-meta">
										<span className="ms-ai-proposal-label">{def.label()}</span>
										<span className="ms-ai-proposal-current">
											{t("shell.settingsAiCurrentValue", { value: def.formatValue(currentVal) })}
										</span>
									</div>
									<div className="ms-ai-proposal-control">
										{def.control === "segmented" ? (
											<Segmented
												ariaLabel={def.label()}
												value={String(draftVal)}
												options={def.options.map(opt => ({
													value: String(opt.value),
													label: opt.label(),
												}))}
												onChange={next => setProposalDrafts(prev => ({ ...prev, [proposal.key]: next }))}
											/>
										) : def.control === "select" ? (
											<GuiSelect
												className="ms-search-model-select"
												ariaLabel={def.label()}
												value={String(draftVal)}
												options={def.options.map(opt => ({
													value: String(opt.value),
													label: opt.label(),
												}))}
												onChange={next => setProposalDrafts(prev => ({ ...prev, [proposal.key]: next }))}
											/>
										) : (
											<button
												type="button"
												role="switch"
												aria-checked={draftVal === true}
												aria-label={def.label()}
												className="ms-ai-toggle-btn"
												onClick={() =>
													setProposalDrafts(prev => ({
														...prev,
														[proposal.key]: draftVal !== true,
													}))
												}
											>
												<span
													className={`sh-switch${draftVal === true ? " sh-switch--on" : ""}`}
													aria-hidden="true"
												>
													<span className="sh-switch-knob" />
												</span>
											</button>
										)}
									</div>
								</div>
							);
						})}
					</div>
					<div className="ms-ai-card-actions">
						<button
							type="button"
							className="ms-ai-apply-btn"
							data-settings-ai-apply="true"
							onClick={applyProposals}
						>
							<Check size={14} aria-hidden="true" />
							<span>{t("shell.settingsAiApplyBtn")}</span>
						</button>
						{aiState.section && (
							<button
								type="button"
								className="ms-ai-ghost-btn"
								data-settings-ai-navigate={aiState.section}
								onClick={() => onNavigate(aiState.section!)}
							>
								{t("shell.settingsAiOpenSection", { section: sectionLabel(aiState.section) })}
							</button>
						)}
						<button type="button" className="ms-ai-ghost-btn" onClick={() => setAiState({ status: "idle" })}>
							{t("shell.settingsAiDismiss")}
						</button>
					</div>
					{applyFeedback !== "" && (
						<p className="ms-ai-feedback" data-settings-ai-feedback="true" role="status">
							{applyFeedback}
						</p>
					)}
				</section>
			)}

			{aiState.status === "answer" && (
				<section
					className="ms-ai-card ms-ai-card--answer"
					data-settings-ai-card="true"
					data-settings-ai-status="answer"
					aria-live="polite"
				>
					<div className="ms-ai-card-head">
						<span className="ms-ai-card-title">
							<Sparkles size={14} aria-hidden="true" />
							<span>{t("shell.settingsAiAnswerTitle", { model: aiState.model })}</span>
						</span>
						<button type="button" className="ms-ai-ghost-btn" onClick={() => setAiState({ status: "idle" })}>
							{t("shell.settingsAiDismiss")}
						</button>
					</div>
					<p className="ms-ai-answer-body">{aiState.reply}</p>
				</section>
			)}

			{aiState.status === "navigate" && (
				<section
					className="ms-ai-card ms-ai-card--navigate"
					data-settings-ai-card="true"
					data-settings-ai-status="navigate"
					aria-live="polite"
				>
					<div className="ms-ai-card-head">
						<span className="ms-ai-card-title">
							<Sparkles size={14} aria-hidden="true" />
							<span>{t("shell.settingsAiProposalTitle", { model: aiState.model })}</span>
						</span>
						<button type="button" className="ms-ai-ghost-btn" onClick={() => setAiState({ status: "idle" })}>
							{t("shell.settingsAiDismiss")}
						</button>
					</div>
					{aiState.reply !== "" && <p className="ms-ai-card-desc">{aiState.reply}</p>}
					<div className="ms-ai-card-actions">
						<button
							type="button"
							className="ms-ai-apply-btn"
							data-settings-ai-navigate={aiState.section}
							onClick={() => onNavigate(aiState.section)}
						>
							<span>{t("shell.settingsAiOpenSection", { section: sectionLabel(aiState.section) })}</span>
							<ChevronRight size={14} aria-hidden="true" />
						</button>
					</div>
				</section>
			)}

			{(aiState.status === "offline" || aiState.status === "error") && (
				<section
					className={`ms-ai-card ms-ai-card--${aiState.status}`}
					data-settings-ai-card="true"
					data-settings-ai-status={aiState.status}
					aria-live="polite"
				>
					<div className="ms-ai-card-head">
						<span className="ms-ai-card-title">
							{aiState.status === "offline" ? (
								<WifiOff size={14} aria-hidden="true" />
							) : (
								<AlertCircle size={14} aria-hidden="true" />
							)}
							<span>
								{aiState.status === "offline"
									? t("shell.settingsAiOfflineTitle")
									: t("shell.settingsAiErrorTitle")}
							</span>
						</span>
						<button type="button" className="ms-ai-ghost-btn" onClick={() => setAiState({ status: "idle" })}>
							{t("shell.settingsAiDismiss")}
						</button>
					</div>
					<p className="ms-ai-card-desc">{aiState.message}</p>
					<div className="ms-ai-card-actions">
						<button
							type="button"
							className="ms-ai-ghost-btn"
							data-settings-ai-retry="true"
							onClick={() => void submitToAi(aiState.query)}
						>
							<RefreshCw size={13} aria-hidden="true" />
							<span>{t("shell.settingsAiRetry")}</span>
						</button>
						{aiState.localFallback && (
							<button
								type="button"
								className="ms-ai-fallback-btn"
								data-settings-ai-fallback="true"
								onClick={() => applyLocalAction(aiState.localFallback!)}
							>
								<span className="ms-ai-fallback-badge">{t("shell.settingsAiLocalFallbackBadge")}</span>
								<span>{describeDeterministicAction(aiState.localFallback)}</span>
							</button>
						)}
					</div>
					{applyFeedback !== "" && (
						<p className="ms-ai-feedback" data-settings-ai-feedback="true" role="status">
							{applyFeedback}
						</p>
					)}
				</section>
			)}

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
					<section className="ms-search-matches" data-settings-local-matches="true">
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
				</div>
			)}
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
						: activePage === "permissions"
							? t("shell.capPermissionsTitle")
							: activePage === "presets"
								? t("shell.capPresetsTitle")
								: activePage === "extensions"
									? t("shell.capExtensionsTitle")
									: activePage === "sync"
										? t("shell.capSyncTitle")
										: activePage === "voice"
											? t("shell.settingsVoiceIo")
											: activePage === "storage"
												? t("settings.mobile.storage")
												: activePage === "about"
													? t("settings.mobile.about")
													: t("settings.localLinux.title");
	const isCapPage =
		activePage === "permissions" || activePage === "presets" || activePage === "extensions" || activePage === "sync";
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

	const detailScrollRef = useRef<HTMLElement | null>(null);
	useScrollShadow(detailScrollRef);
	return (
		<div className="ms-settings-detail-frame gui-scroll-frame">
			<aside ref={detailScrollRef} className="ms-settings-detail" aria-label={title} data-detail-page={activePage}>
				<div className="ms-settings-detail-inner" key={activePage}>
					<header className="ms-settings-detail-head">
						<h2>{title}</h2>
					</header>
					{activePage !== "search" && !isCapPage && <SettingsHeroCard variant={activePage} badge={heroBadge} />}
					<div className="ms-settings-detail-body">
						{activePage === "search" ? (
							<MobileSettingsSearchView
								client={client}
								query={searchQuery}
								onQueryChange={onSearchQueryChange}
								onNavigate={onNavigateFromSearch}
								onSetRequireAuth={onSetRequireAuth}
							/>
						) : isCapPage ? (
							<MobileCapabilitiesPanel
								mode={activePage}
								client={client}
								onOpenLocalLinux={onOpenLocalLinux}
								onOpenComputers={onOpenComputers}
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
			<ScrollEdgeBlur edge="top" />
			<ScrollEdgeBlur edge="end" />
		</div>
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
	const isWide = useIsWideSettingsViewport();
	const settingsRootRef = useRef<HTMLDivElement | null>(null);
	const masterScrollRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(masterScrollRef);
	const [page, setPageState] = useState<SettingsPage | null>(null);
	const setPage = useCallback(
		(next: SettingsPage | null): void => {
			if (!isWide && next !== page) {
				const currentView = document.querySelector<HTMLElement>(".sh-settings-subpage, .sh-mobile-settings");
				const container = currentView?.closest<HTMLElement>(".sh-tab-page, .sh-panel") ?? currentView;
				if (container) {
					stageLeavingScene(container, { direction: next !== null ? "forward" : "backward" });
					if (next !== null) container.scrollTop = 0;
				}
			}
			setPageState(next);
		},
		[isWide, page],
	);
	const prevPageRef = useRef<SettingsPage | null>(null);
	const isPoppingToHub = prevPageRef.current !== null && page === null;
	useEffect(() => {
		prevPageRef.current = page;
	}, [page]);
	const [searchQuery, setSearchQuery] = useState<string>("");
	const [onboardingOpen, setOnboardingOpen] = useState(false);
	const [requireAuth, setRequireAuth] = useState<boolean>(readRequireAuthPref);
	const [authAvailable, setAuthAvailable] = useState<boolean>(false);
	const openGuide = useCallback((): void => setOnboardingOpen(true), []);
	const closePage = useCallback((): boolean => {
		setPage(null);
		return true;
	}, [setPage]);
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
	}, [setPage]);

	const openComputers = useCallback((): void => {
		if (!isWide) setPage(null);
		const sectionEl = document.getElementById("mobile-settings-computers");
		sectionEl?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
	}, [isWide, setPage]);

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
				target === "permissions" ||
				target === "presets" ||
				target === "extensions" ||
				target === "sync" ||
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
		[isWide, setPage],
	);

	if (!isWide) {
		if (page === "permissions" || page === "presets" || page === "extensions" || page === "sync") {
			const capTitle =
				page === "permissions"
					? t("shell.capPermissionsTitle")
					: page === "presets"
						? t("shell.capPresetsTitle")
						: page === "extensions"
							? t("shell.capExtensionsTitle")
							: t("shell.capSyncTitle");
			return (
				<SettingsSubPage key={page} title={capTitle} onBack={() => setPage(null)}>
					<MobileCapabilitiesPanel
						mode={page}
						client={client}
						onOpenLocalLinux={openLocalLinux}
						onOpenComputers={openComputers}
					/>
				</SettingsSubPage>
			);
		}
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
				<SettingsSubPage key={page} title={subTitle} onBack={() => setPage(null)}>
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
					<SettingsSubPage key={page} title={t("shell.settingsSearchTitle")} onBack={() => setPage(null)}>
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
				<SettingsSubPage key={page} title={t("shell.settingsVoiceIo")} onBack={() => setPage(null)}>
					<SettingsHeroCard variant="voice" badge={voiceEngine} />
					<MobileNativeSpeechCard offline={!client} />
					{client && <VoicePanel client={client} />}
				</SettingsSubPage>
			);
		}
		if (page === "local-linux") {
			return (
				<SettingsSubPage key={page} title={t("settings.localLinux.title")} onBack={() => setPage(null)}>
					<SettingsHeroCard variant="local-linux" badge={localRuntimeLabel} />
					<LocalRuntimePanel currentLink={currentLink} onConnect={connectHandler} bare />
				</SettingsSubPage>
			);
		}
		if (page === "storage") {
			return (
				<SettingsSubPage key={page} title={t("settings.mobile.storage")} onBack={() => setPage(null)}>
					<SettingsHeroCard variant="storage" badge={cacheLabel} />
					<MobileStorageSettings onCleared={() => {}} bare />
				</SettingsSubPage>
			);
		}
		if (page === "about") {
			return (
				<>
					<SettingsSubPage key={page} title={t("settings.mobile.about")} onBack={() => setPage(null)}>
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
			ref={settingsRootRef}
			className="sh-mobile-settings"
			data-layout={isWide ? "split" : "single"}
			data-nav-dir={isPoppingToHub ? "pop" : undefined}
			role="region"
			aria-label={t("settings.settings")}
		>
			<MobileViewportEdgeBlur anchorRef={settingsRootRef} selector=".sh-tab-page, .sh-panel" enabled={!isWide} />
			<div className="ms-settings-master-frame gui-scroll-frame">
				<div ref={masterScrollRef} className="ms-settings-master">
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
									<MobileColorThemeControls />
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

					{/* Category 3: Agent & Capabilities (Permissions, Presets & Memory, Extensions & Connectors). */}
					<div className="ms-settings-category" data-settings-category="agent-capabilities">
						<div className="ms-settings-category-label">{t("shell.settingsCatAgentCapabilities")}</div>
						<div className="ms-settings-category-card">
							<section
								className="sh-mobile-settings-section"
								data-tile="capabilities"
								aria-label={t("shell.settingsCatAgentCapabilities")}
							>
								<div className="sh-setting-group">
									<SettingsNavRow
										icon={ShieldCheck}
										tile="permissions"
										label={t("shell.capPermissionsTitle")}
										hint={t("shell.capPermissionsSub")}
										active={isWide && activeDetailPage === "permissions"}
										onOpen={() => setPage("permissions")}
									/>
									<SettingsNavRow
										icon={Wand2}
										tile="presets"
										label={t("shell.capPresetsTitle")}
										hint={t("shell.capPresetsSub")}
										active={isWide && activeDetailPage === "presets"}
										onOpen={() => setPage("presets")}
									/>
									<SettingsNavRow
										icon={Plug}
										tile="extensions"
										label={t("shell.capExtensionsTitle")}
										hint={t("shell.capExtensionsSub")}
										active={isWide && activeDetailPage === "extensions"}
										onOpen={() => setPage("extensions")}
									/>
								</div>
							</section>
						</div>
					</div>

					{/* Category 4: Workbench & Connections (Code Workbench + Computers & Security + Encrypted Sync). */}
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
									<SettingsNavRow
										icon={Cloud}
										tile="sync"
										label={t("shell.capSyncTitle")}
										hint={t("shell.capSyncSub")}
										active={isWide && activeDetailPage === "sync"}
										onOpen={() => setPage("sync")}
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
						<button type="button" className="sh-mobile-disconnect" onClick={onLeave} {...pressableProps()}>
							<LogOut size={17} aria-hidden />
							<span>{t("settings.disconnect2")}</span>
						</button>
					)}
				</div>
				{isWide && <ScrollEdgeBlur edge="top" />}
				{isWide && <ScrollEdgeBlur edge="end" />}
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
