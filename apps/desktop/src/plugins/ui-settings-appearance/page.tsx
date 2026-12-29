import {
	applyPairedPluginTheme,
	buildExportableThemeJson,
	countThemeWallpapers,
	DARK_THEME_PRESETS,
	getBuiltinThemeProfile,
	getLocaleSnapshot,
	highlightToCodeHtml,
	LIGHT_THEME_PRESETS,
	type ResolvedPluginTheme,
	Segmented,
	type SegmentedOption,
	setLocale,
	setPluginThemes,
	subscribeLocale,
	type ThemeCatalogItem,
	type ThemeLoadError,
	type ThemePreference,
	type TranslationKey,
	t,
	type UiThemeId,
	UNIFIED_THEME_PRESETS,
	useAccentPreference,
	useStrongContrast,
	useThemeCatalog,
	useThemePreference,
	useUiThemePreferences,
	useWallpapersEnabled,
	useWallpaperVeil,
	type WallpaperVeilMode,
} from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import {
	applyCodeSize,
	applyCodeThemes,
	applyDensity,
	applyMonoFont,
	applyTerminalFont,
	applyTranscriptFont,
	applyUiFont,
	CODE_FONT_OPTIONS,
	CODE_LINES_KEY,
	CODE_THEME_DARK_KEY,
	CODE_THEME_LIGHT_KEY,
	CODE_WRAP_KEY,
	type CodeTheme,
	DARK_CODE_THEMES,
	DEFAULT_CODE_FONT,
	DEFAULT_DARK_CODE_THEME,
	DEFAULT_LIGHT_CODE_THEME,
	DEFAULT_TERMINAL_FONT,
	DEFAULT_TRANSCRIPT_FONT,
	DEFAULT_UI_FONT,
	DENSITY_KEY,
	EDITOR_FONT_KEY,
	LIGHT_CODE_THEMES,
	MONO_FONT_KEY,
	readTimeFormat,
	readWeekStart,
	resolveCodeThemeSurface,
	TERMINAL_FONT_KEY,
	TERMINAL_FONT_OPTIONS,
	TIME_FMT_KEY,
	type TimeFormatPref,
	TRANSCRIPT_FONT_KEY,
	TRANSCRIPT_FONT_OPTIONS,
	UI_FONT_KEY,
	UI_FONT_OPTIONS,
	WEEK_START_KEY,
	type WeekStartPref,
} from "@musepi/client-core/src/lib/appearance";
import { useAvatarPreference, writeAvatarPreference } from "@musepi/client-core/src/lib/avatar-preference";
import { useBrandIconStyle, writeBrandIconStyle } from "@musepi/client-core/src/lib/brand-icon-style";
import { activeCompanionArt, BUILTIN_VECTOR_ART_ID } from "@musepi/client-core/src/lib/companion";
import {
	COMPANION_ACCESSORIES,
	COMPANION_DECOR_FLAGS,
	type CompanionAccessory,
	type CompanionDecor,
	companionDecor,
	setCompanionAccessory,
	setCompanionDecorFlag,
} from "@musepi/client-core/src/lib/companion-decor";
import { PET_CHANGED_EVENT } from "@musepi/client-core/src/lib/companion-events";
import {
	type ComposerInputStyle,
	useComposerInputStyle,
	writeComposerInputStyle,
} from "@musepi/client-core/src/lib/composer-input-style";
import { nativeHighlight, resolveCodeTokenPalette } from "@musepi/client-core/src/lib/highlight";
import {
	PET_STAGE_CHANGED_EVENT,
	type PetStageConfig,
	type PrismSpectrumId,
	readPetStageConfig,
	writePetStageConfig,
} from "@musepi/client-core/src/lib/pet-stage";
import { resolveThemePresetLabel, THEME_PRESET_LABEL } from "@musepi/client-core/src/lib/theme-preset-labels";
import { useScrollShadow } from "@musepi/client-core/src/lib/use-scroll-shadow";
import { dispatchUserAvatarChanged } from "@musepi/client-core/src/lib/user-avatar";
import {
	attachMagneticSheen,
	createFlightTimeline,
	type EffectHandle,
	getSendFlightCurve,
	getSendFlightCurves,
	getSendLandingEffects,
	MOTION_PRESETS_CHANGED_EVENT,
	type MotionEffectSpec,
	playSendLandingEffect,
	readSendFlightCurve,
	readSendFlightEffect,
	SEND_FLIGHT_PREFS_CHANGED_EVENT,
	type SendFlightCurveSpec,
	writeSendFlightCurve,
	writeSendFlightEffect,
} from "@musepi/client-motion";
import {
	AVATAR_PRESETS,
	avatarPresetId,
	PunkAvatar,
	randomPunkSeed,
	setPunkSeed,
	userPunkSeed,
} from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { ColorPickerPanel } from "@musepi/client-ui-composer/src/composer/ColorPicker";
import { claimFirstVisitHeroAudio, heroAudio } from "@musepi/client-ui-conversation/src/client/hero-audio";
import {
	MockConversationPreview,
	type MockHeroScene,
} from "@musepi/client-ui-conversation/src/client/MockConversationPreview";
import {
	readTurnNavPref,
	TURN_NAV_CHANGED_EVENT,
	type TurnNavigatorSide,
	type TurnNavigatorStyle,
	writeTurnNavPref,
} from "@musepi/client-ui-conversation/src/client/TurnNavigator";
import { AppRail, type RailItem } from "@musepi/client-ui-layout/src/client/AppRail";
import { RightRail } from "@musepi/client-ui-layout/src/client/RightRail";
import { Button, GuiSelect, Icon, Reveal, useFloatingMenu, useSeasonalTouches } from "@musepi/client-ui-primitives";
import { SchemaTabSection, Switch } from "@musepi/client-ui-settings-form";
import { ChatSection } from "@musepi/client-ui-settings-form/src/client/chat";
import { NumberStepper } from "@musepi/client-ui-settings-form/src/client/shared";
import {
	ArrowUp,
	Check,
	ChevronDown,
	ChevronUp,
	Download,
	Eye,
	Monitor as MonitorIcon,
	Moon as MoonIcon,
	Pause,
	Play,
	RefreshCw,
	Sun as SunIcon,
	Upload,
	Volume2,
	VolumeX,
} from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { applyGlassMaterial, readGlassTint, writeGlassTint } from "../../lib/glass";
import { applyMotionPreference } from "../../lib/motion-pref";
import { SlotComponentHost, type SlotComponentProps } from "../../lib/slot-host";
import { readVisualEffectsPrefs, type VisualEffectsPrefs, writeVisualEffectPref } from "../../lib/visual-effects";
import { isRemoteWebBrowser } from "../../lib/web-gateway";

const ACCENT_SWATCH: Record<string, string> = {
	// The "follow theme" swatch paints the ACTIVE theme's own accent, so the
	// control shows what it does rather than a fixed color chip.
	theme: "var(--theme-accent)",
	brand: "#d9a441",
	mono: "#8a8a93",
	ocean: "#38bdf8",
	jade: "#44b782",
};

/** Accent preset → localized name (swatch tooltip/aria). */
const ACCENT_NAMES: Record<string, TranslationKey> = {
	theme: "settings.accentTheme",
	brand: "settings.accentBrand",
	mono: "settings.accentMono",
	ocean: "settings.accentOcean",
	jade: "settings.accentJade",
};

/** Motion budget: full springs / reduced / off (the `gui-motion-off` class
 * on <html> is what the CSS degrades on). */
const MOTION_SEGMENTS: SegmentedOption<"full" | "reduced" | "off">[] = [
	{ value: "full", label: t("settings.full") },
	{ value: "reduced", label: t("settings.reduced") },
	{ value: "off", label: t("settings.off") },
];

const PRISM_SPECTRUM_OPTIONS = (): SegmentedOption<PrismSpectrumId>[] => [
	{ value: "accent", label: t("settings.prismSpectrumAccent") },
	{ value: "warm", label: t("settings.prismSpectrumWarm") },
	{ value: "cobalt", label: t("settings.prismSpectrumCobalt") },
	{ value: "iris", label: t("settings.prismSpectrumIris") },
	{ value: "amber", label: t("settings.prismSpectrumAmber") },
	{ value: "mono", label: t("settings.prismSpectrumMono") },
];

/** Separate light/dark presets vs one unified preset — Segmented keys on a
 * string, so the boolean rides on these two ids. */
const THEME_MODE_SEGMENTS: SegmentedOption<"separate" | "unified">[] = [
	{ value: "separate", label: t("settings.themeModeSeparate") },
	{ value: "unified", label: t("settings.themeModeUnified") },
];

/** Unified 5-stop interface font scale (matches HarmonyOS `font-scale.ets`:
 *  极小 12 / 小 14 / 标准 15 / 大 17 / 特大 19). All desktop UI regions derive
 *  proportionally from `--gui-font-scale` via tokens.css. */
export const DESKTOP_FONT_SCALE_STOPS = [12, 14, 15, 17, 19] as const;
export type DesktopFontScaleStop = (typeof DESKTOP_FONT_SCALE_STOPS)[number];

/** Snap any stored/legacy pixel size (e.g. 13, 16, 18) onto the nearest 5-stop value. */
export function normalizeDesktopFontScale(value: number): DesktopFontScaleStop {
	if (!Number.isFinite(value)) return 15;
	if (value <= 12) return 12;
	if (value <= 14) return 14;
	if (value <= 15) return 15;
	if (value <= 17) return 17;
	return 19;
}

const MAX_THEME_BUNDLE_BYTES = 16 * 1024 * 1024;

export interface ThemePluginGroup {
	key: string;
	label: string;
	labelKey: string;
	source: "plugin" | "user";
	pluginId: string;
	pluginName: string;
	light?: ResolvedPluginTheme;
	dark?: ResolvedPluginTheme;
}

export function groupPluginThemes(themes: readonly ResolvedPluginTheme[]): ThemePluginGroup[] {
	const groups = new Map<string, ThemePluginGroup>();
	for (const item of themes) {
		const labelKey = item.label.toLowerCase();
		const key = `${item.source}::${item.pluginId}::${labelKey}`;
		let group = groups.get(key);
		if (!group) {
			group = {
				key,
				label: item.label,
				labelKey,
				source: item.source,
				pluginId: item.pluginId,
				pluginName: item.pluginName,
			};
			groups.set(key, group);
		}
		if (item.mode === "light") group.light = item;
		else group.dark = item;
	}
	return [...groups.values()];
}

export function themeGroupHasInteraction(group: ThemePluginGroup): boolean {
	for (const variant of [group.light, group.dark]) {
		const wp = variant?.wallpapers;
		if (wp?.home?.interaction || wp?.chat?.interaction || wp?.chatColumn?.interaction) return true;
	}
	return false;
}

export function isThemeGroupActive(
	group: ThemePluginGroup,
	state: { unifiedMode: boolean; unifiedThemeId: string; lightThemeId: string; darkThemeId: string },
): boolean {
	if (group.light && group.dark) {
		return (
			(state.unifiedMode && state.unifiedThemeId === `pair:${group.labelKey}`) ||
			(!state.unifiedMode && state.lightThemeId === group.light.id && state.darkThemeId === group.dark.id)
		);
	}
	if (group.light) return !state.unifiedMode && state.lightThemeId === group.light.id;
	if (group.dark) return !state.unifiedMode && state.darkThemeId === group.dark.id;
	return false;
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	const chunkSize = 0x8000;
	let binary = "";
	for (let i = 0; i < bytes.length; i += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
	}
	return btoa(binary);
}

function sendFlightCurveLabel(curve: SendFlightCurveSpec): string {
	switch (curve.id) {
		case "fluid":
			return t("settings.sendCurveFluid");
		case "crisp":
			return t("settings.sendCurveCrisp");
		case "arc":
			return t("settings.sendCurveArc");
		case "slingshot":
			return t("settings.sendCurveSlingshot");
		case "pillow":
			return t("settings.sendCurvePillow");
		default:
			return curve.displayName;
	}
}

function sendFlightEffectLabel(effect: MotionEffectSpec): string {
	switch (effect.id) {
		case "poof-random":
			return t("settings.sendEffectPoofRandom");
		case "comic-puff":
			return t("settings.sendEffectComicPuff");
		case "ripple":
			return t("settings.sendEffectRipple");
		case "spark":
			return t("settings.sendEffectSpark");
		case "speedline":
			return t("settings.sendEffectSpeedline");
		case "none":
			return t("settings.sendEffectNone");
		default:
			return effect.displayName;
	}
}

function SendFlightSettingsRows(): ReactNode {
	const [curveId, setCurveId] = useState<string>(readSendFlightCurve);
	const [effectId, setEffectId] = useState<string>(readSendFlightEffect);
	const [curves, setCurves] = useState<SendFlightCurveSpec[]>(() => getSendFlightCurves());
	const [effects, setEffects] = useState<MotionEffectSpec[]>(() => getSendLandingEffects());
	const bubbleRef = useRef<HTMLDivElement | null>(null);
	const previewCleanupRef = useRef<(() => void) | null>(null);

	useEffect(() => {
		const syncPrefs = (): void => {
			setCurveId(readSendFlightCurve());
			setEffectId(readSendFlightEffect());
		};
		const syncCatalog = (): void => {
			setCurves(getSendFlightCurves());
			setEffects(getSendLandingEffects());
		};
		window.addEventListener(SEND_FLIGHT_PREFS_CHANGED_EVENT, syncPrefs);
		window.addEventListener(MOTION_PRESETS_CHANGED_EVENT, syncCatalog);
		return () => {
			previewCleanupRef.current?.();
			window.removeEventListener(SEND_FLIGHT_PREFS_CHANGED_EVENT, syncPrefs);
			window.removeEventListener(MOTION_PRESETS_CHANGED_EVENT, syncCatalog);
		};
	}, []);

	const playPreview = (nextCurveId = curveId, nextEffectId = effectId): void => {
		previewCleanupRef.current?.();
		const bubble = bubbleRef.current;
		if (!bubble || typeof bubble.animate !== "function") return;
		const curve = getSendFlightCurve(nextCurveId);
		const timeline = createFlightTimeline(curve, 68);
		const frames: Keyframe[] = timeline.frames.map((frame, idx) => {
			if (idx === timeline.frames.length - 1) return { transform: "translate3d(0px, 0px, 0) scale(1)", offset: 1 };
			const x = -46 * (1 - frame.position) + frame.arcX * 0.55;
			const y = 32 * (1 - frame.position) + frame.arcY * 0.55;
			const scale = (0.9 + 0.1 * frame.scale) * frame.surfaceScale;
			return {
				transform: `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`,
				offset: frame.offset,
			};
		});
		const prevPos = bubble.style.position;
		const prevZ = bubble.style.zIndex;
		bubble.style.position = "relative";
		bubble.style.zIndex = "1200";
		const anim = bubble.animate(frames, { duration: timeline.durationMs, easing: "linear", fill: "none" });
		let effectHandle: EffectHandle | null = null;
		const timer = window.setTimeout(
			() => {
				if (nextEffectId === "none") return;
				effectHandle = playSendLandingEffect(nextEffectId, bubble, { borderRadiusPx: 16, zIndex: 1199 });
			},
			Math.max(0, timeline.landingMs),
		);
		previewCleanupRef.current = () => {
			window.clearTimeout(timer);
			try {
				anim.cancel();
			} catch {
				// already finished
			}
			effectHandle?.cancel();
			bubble.style.position = prevPos;
			bubble.style.zIndex = prevZ;
		};
	};

	return (
		<>
			<div className="gui-settings-row">
				<div className="min-w-0 flex-1">
					<div className="gui-settings-row-label">{t("settings.sendFlightCurve")}</div>
					<div className="gui-settings-row-desc">{t("settings.sendFlightCurveDescription")}</div>
				</div>
				<GuiSelect
					className="gui-settings-select"
					value={curveId}
					options={curves.map(curve => ({ value: curve.id, label: sendFlightCurveLabel(curve) }))}
					onChange={next => {
						setCurveId(next);
						writeSendFlightCurve(next);
						playPreview(next, effectId);
					}}
				/>
			</div>
			<div className="gui-settings-row">
				<div className="min-w-0 flex-1">
					<div className="gui-settings-row-label">{t("settings.sendFlightEffect")}</div>
					<div className="gui-settings-row-desc">{t("settings.sendFlightEffectDescription")}</div>
				</div>
				<GuiSelect
					className="gui-settings-select"
					value={effectId}
					options={effects.map(effect => ({ value: effect.id, label: sendFlightEffectLabel(effect) }))}
					onChange={next => {
						setEffectId(next);
						writeSendFlightEffect(next);
						playPreview(curveId, next);
					}}
				/>
			</div>
			<div className="gui-settings-row gui-settings-row--stack">
				<div className="gui-send-flight-preview">
					<Button variant="secondary" size="sm" onClick={() => playPreview()}>
						<Play size={12} aria-hidden="true" />
						{t("settings.sendFlightPreview")}
					</Button>
					<div className="gui-send-flight-preview-lane">
						<div ref={bubbleRef} className="gui-send-flight-preview-bubble">
							{t("settings.sendFlightPreviewSample")}
						</div>
					</div>
				</div>
			</div>
		</>
	);
}

/** Build the 5-stop segmented labels in the active locale without editing shared locale barrels. */
export function desktopFontScaleSegments(activeLocale: string): SegmentedOption<string>[] {
	const zh = activeLocale.toLowerCase().startsWith("zh");
	return [
		{ value: "12", label: zh ? "极小" : "XS" },
		{ value: "14", label: t("settings.fontSizeSmall") },
		{ value: "15", label: t("settings.fontSizeDefault") },
		{ value: "17", label: t("settings.fontSizeLarge") },
		{ value: "19", label: zh ? "特大" : "XL" },
	];
}

/** Apply a unified desktop font stop to `--gui-font-scale` and keep derived
 *  transcript/code scales synchronized unless explicitly overridden by the user. */
export function applyDesktopFontScale(stop: DesktopFontScaleStop, root: HTMLElement = document.documentElement): void {
	root.style.setProperty("--gui-font-scale", `${stop}px`);
	try {
		if (!localStorage.getItem("musepi-gui-chat-font-size")) {
			root.style.removeProperty("--tr-font-size");
		}
		if (!localStorage.getItem(EDITOR_FONT_KEY)) {
			root.style.removeProperty("--gui-code-size");
		}
	} catch {
		// storage unavailable
	}
}

/** Read at render time (not module init) so a language switch re-labels the
 *  control immediately — module-level t() freezes the import-time locale. */
function composerInputStyleSegments(): SegmentedOption<ComposerInputStyle>[] {
	return [
		{ value: "frame", label: t("settings.composerInputStyleFrame") },
		{ value: "pill", label: t("settings.composerInputStylePill") },
	];
}

/** Follow-system / light / dark with per-mode icons (monitor / sun / moon) —
 * the theme flip overlay morphs between these same icons. */
const TYPE_THEME_SEGMENTS: SegmentedOption<ThemePreference>[] = [
	{ value: "system", label: t("settings.followSystem"), icon: MonitorIcon },
	{ value: "light", label: t("settings.light"), icon: SunIcon },
	{ value: "dark", label: t("settings.dark"), icon: MoonIcon },
];

/** MusePi's own detail (球面光泽 / 配饰), rendered only while the pet
 *  preset owns the conversation avatar. The decoration set lives in
 *  lib/companion-decor.ts as a flag record; mapping over
 *  COMPANION_DECOR_FLAGS keeps "add an accessory" a one-line change there plus
 *  two i18n keys — never a new hand-written row here.
 *
 *  Self-contained on purpose: it resolves its own decor state and re-resolves
 *  on the shared `omp-pet-changed` broadcast (the companion page's pick,
 *  import and size sliders all fire it), so it works wherever it mounts.
 *
 *  An imported petdex spritesheet is a baked bitmap, so none of these layers
 *  exist to toggle; the rows disable and the description says why. */
function CompanionDecorSection(): ReactNode {
	const [decor, setDecor] = useState<CompanionDecor>(() => companionDecor());
	const [activeArtId, setActivePetId] = useState<string>(() => {
		const pet = activeCompanionArt();
		return pet.kind === "builtin" ? pet.id : "";
	});
	const builtinSelected = activeArtId === BUILTIN_VECTOR_ART_ID;
	const decorDescription = builtinSelected
		? t("settings.petDecorDescription")
		: t("settings.petDecorDescriptionImported");
	useEffect(() => {
		const refresh = (): void => {
			setDecor(companionDecor());
			const pet = activeCompanionArt();
			setActivePetId(pet.kind === "builtin" ? pet.id : "");
		};
		window.addEventListener(PET_CHANGED_EVENT, refresh);
		window.addEventListener("storage", refresh);
		return () => {
			window.removeEventListener(PET_CHANGED_EVENT, refresh);
			window.removeEventListener("storage", refresh);
		};
	}, []);
	return (
		<div className="gui-settings-section">
			<div className="gui-settings-section-title">{t("settings.petDecor")}</div>
			<div className="gui-settings-section-desc">{decorDescription}</div>
			{COMPANION_DECOR_FLAGS.map(flag => (
				<div className="gui-settings-row" key={flag.key}>
					<div>
						<div className="gui-settings-row-label">{t(flag.labelKey as TranslationKey)}</div>
						<div className="gui-settings-row-desc">{t(flag.descKey as TranslationKey)}</div>
					</div>
					<Switch
						checked={decor[flag.key]}
						disabled={!builtinSelected}
						title={builtinSelected ? undefined : decorDescription}
						ariaLabel={t(flag.labelKey as TranslationKey)}
						onChange={next => {
							setDecor({ ...decor, [flag.key]: next });
							setCompanionDecorFlag(flag.key, next);
						}}
					/>
				</div>
			))}
			<div className="gui-settings-row">
				<div>
					<div className="gui-settings-row-label">{t("settings.petAccessory")}</div>
					<div className="gui-settings-row-desc">{t("settings.petAccessoryDescription")}</div>
				</div>
				<div className="gui-pet-accessory-picker" role="radiogroup" aria-label={t("settings.petAccessory")}>
					{COMPANION_ACCESSORIES.map((value: CompanionAccessory) => (
						<button
							key={value}
							type="button"
							role="radio"
							aria-checked={decor.accessory === value}
							className={`gui-pet-accessory-option${decor.accessory === value ? " gui-pet-accessory-option--on" : ""}`}
							disabled={!builtinSelected}
							title={builtinSelected ? undefined : decorDescription}
							onClick={() => {
								setDecor({ ...decor, accessory: value });
								setCompanionAccessory(value);
							}}
						>
							{t(`pet accessory ${value}` as TranslationKey)}
						</button>
					))}
				</div>
			</div>
		</div>
	);
}

/** Preview-only destinations for the hero's left rail: the real AppRail, with
 *  sample entries so the shell reads as the app (首页 active) without asking
 *  the settings page for the app's live navigation state. Clicks never fire —
 *  the shell is inert. */
const noop = (): void => {};
const HERO_RAIL: readonly RailItem[] = [
	{ id: "home", label: "general.home", icon: "home", panelId: "home", active: true, onSelect: noop },
	{
		id: "scheduled",
		label: "settings.scheduledTasks",
		icon: "calendar-schedule",
		panelId: "scheduled",
		onSelect: noop,
	},
	{ id: "board", label: "settings.board", icon: "layout-column", onSelect: noop },
];

const HERO_SCENES: ReadonlyArray<{ id: MockHeroScene; labelKey: TranslationKey; durationMs: number }> = [
	{ id: "prompt", labelKey: "general.heroScenePrompt", durationMs: 4800 },
	{ id: "working", labelKey: "general.heroSceneWorking", durationMs: 5400 },
	{ id: "goal", labelKey: "general.heroSceneGoal", durationMs: 4800 },
	{ id: "approval", labelKey: "general.heroSceneApproval", durationMs: 5400 },
	{ id: "reply", labelKey: "general.heroSceneReply", durationMs: 5200 },
];

export default function AppearanceSettingsPage({ rpc }: SlotComponentProps): ReactNode {
	// Both preferences are the page's own: it reads the live values and writes
	// them through the shared modules, so every other surface updates without
	// the host plumbing callbacks into this page.
	const showAvatars = useAvatarPreference();
	const brandIconStyle = useBrandIconStyle();
	const seasonalTouches = useSeasonalTouches();
	// Picking the already-active theme (theme.ts setThemePreference) emits
	// musepi-theme-toggle-shake — jiggle the active segmented button instead
	// of running another overlay. The class is removed on animationend (no
	// timer: background-window timers throttle and would leave it stuck).
	const [themeShake, setThemeShake] = useState(false);
	useEffect(() => {
		const on = (): void => {
			setThemeShake(false);
			requestAnimationFrame(() => setThemeShake(true));
		};
		window.addEventListener("musepi-theme-toggle-shake", on);
		return () => window.removeEventListener("musepi-theme-toggle-shake", on);
	}, []);
	const { preference, resolved, setPreference } = useThemePreference();
	const { accent, setAccent, customAccent, applyCustomAccent } = useAccentPreference();
	// Custom-accent picker popover (app-styled ColorPickerPanel, replaces the
	// native <input type="color"> — portaled via useFloatingMenu). NOTE: no
	// className here — ColorPickerPanel's root carries the card surface;
	// passing one double-draws the rounded card (HeroComposer lesson).
	// Interaction: opening snapshots the current preference into a LOCAL
	// preview; edits touch only the preview (no veil/apply); 「应用」 applies
	// it (veil + morphicon); closing discards the preview.
	const [pickerOpen, setPickerOpen] = useState(false);
	const [pickerPreview, setPickerPreview] = useState<string | null>(null);
	const { anchorRef: accentPickerRef, renderMenu: renderAccentPicker } = useFloatingMenu(pickerOpen, setPickerOpen);
	const {
		lightThemeId,
		darkThemeId,
		setLightTheme,
		setDarkTheme,
		unifiedMode,
		unifiedThemeId,
		setUnifiedMode,
		setUnifiedTheme,
	} = useUiThemePreferences();
	const themeCatalog = useThemeCatalog();
	const [strongContrast, setStrongContrast] = useStrongContrast();
	const [wallpapersEnabled, setWallpapersEnabled] = useWallpapersEnabled();
	const [wallpaperVeilMode, setWallpaperVeilMode] = useWallpaperVeil();
	const [themeBusy, setThemeBusy] = useState(false);
	const importFileRef = useRef<HTMLInputElement | null>(null);
	const refreshPluginThemes = async (): Promise<void> => {
		if (!rpc) return;
		setThemeBusy(true);
		try {
			const res = await rpc.request<{ themes?: ResolvedPluginTheme[]; errors?: ThemeLoadError[] }>("themes.list", {
				force: true,
			});
			if (Array.isArray(res?.themes)) {
				setPluginThemes(res.themes, Array.isArray(res.errors) ? res.errors : []);
			}
		} catch (err) {
			pushActionToast({
				kind: "error",
				message: t("settings.themePluginsTitle"),
				details: err instanceof Error ? err.message : String(err),
			});
		} finally {
			setThemeBusy(false);
		}
	};
	const handleImportThemeFile = async (file: File | undefined): Promise<void> => {
		if (!file || !rpc) return;
		setThemeBusy(true);
		try {
			if (file.name.toLowerCase().endsWith(".zip")) {
				if (file.size > MAX_THEME_BUNDLE_BYTES) {
					pushActionToast({ kind: "error", message: "ZIP bundle exceeds 16 MiB limit" });
					return;
				}
				const zipBase64 = arrayBufferToBase64(await file.arrayBuffer());
				const res = await rpc.request<{
					ok?: boolean;
					bundleId?: string;
					themes?: ResolvedPluginTheme[];
					warnings?: string[];
					error?: string;
				}>("themes.importBundle", {
					filename: file.name,
					zipBase64,
					overwrite: true,
				});
				if (!res?.ok) {
					pushActionToast({
						kind: "error",
						message: res?.error ?? "Import failed",
						details: res?.warnings?.length ? res.warnings.join("\n") : undefined,
					});
					return;
				}
				const count = Array.isArray(res.themes) ? res.themes.length : 0;
				pushActionToast({
					kind: "success",
					message: `${t("settings.themeBundleImported")} (${count})`,
					details: res.warnings?.length ? res.warnings.join("\n") : undefined,
				});
				await refreshPluginThemes();
				return;
			}
			const content = await file.text();
			const res = await rpc.request<{
				ok?: boolean;
				theme?: ResolvedPluginTheme;
				warning?: string;
				error?: string;
			}>("themes.import", {
				filename: file.name,
				content,
				overwrite: true,
			});
			if (!res?.ok) {
				pushActionToast({
					kind: "error",
					message: res?.error ?? "Import failed",
				});
				return;
			}
			pushActionToast({
				kind: "success",
				message: `${t("settings.themePluginImported")}: ${res.theme?.label ?? file.name}`,
				details: res.warning,
			});
			await refreshPluginThemes();
		} catch (err) {
			pushActionToast({
				kind: "error",
				message: err instanceof Error ? err.message : String(err),
			});
		} finally {
			setThemeBusy(false);
			if (importFileRef.current) importFileRef.current.value = "";
		}
	};
	const handleRemoveUserTheme = async (ids: string[]): Promise<void> => {
		if (!rpc || ids.length === 0) return;
		setThemeBusy(true);
		try {
			const res = await rpc.request<{ ok?: boolean; error?: string }>("themes.remove", { ids });
			if (!res?.ok) {
				pushActionToast({ kind: "error", message: res?.error ?? "Remove failed" });
				return;
			}
			await refreshPluginThemes();
		} finally {
			setThemeBusy(false);
		}
	};
	const handleExportCurrentTheme = (): void => {
		const activeId = unifiedMode ? unifiedThemeId : resolved === "light" ? lightThemeId : darkThemeId;
		const pluginMatch = themeCatalog.pluginThemes.find(
			item =>
				item.id === activeId ||
				(activeId.startsWith("pair:") &&
					item.mode === resolved &&
					item.label.toLowerCase() === activeId.slice("pair:".length)),
		);
		const content = pluginMatch
			? buildExportableThemeJson({
					id: pluginMatch.rawId,
					label: pluginMatch.label,
					mode: pluginMatch.mode,
					seeds: pluginMatch.seeds,
					syntax: pluginMatch.syntax,
					description: pluginMatch.description,
				})
			: (() => {
					const builtinId = (activeId.includes(":") ? "default" : activeId) as UiThemeId;
					const profile = getBuiltinThemeProfile(builtinId, resolved);
					return buildExportableThemeJson({
						id: `custom-${builtinId}-${resolved}`,
						label: `${resolveThemePresetLabel(builtinId, t)} Custom`,
						mode: resolved,
						seeds: {
							background: profile.swatches.bg,
							foreground: profile.swatches.fg,
							primary: profile.swatches.accent,
							card: profile.swatches.card,
							homeGlow: profile.homeGlow,
							link: profile.link,
							codeForeground: profile.codeForeground,
						},
						syntax: profile.syntax,
					});
				})();
		const blob = new Blob([content], { type: "application/json" });
		const url = URL.createObjectURL(blob);
		const link = document.createElement("a");
		link.href = url;
		link.download = `${activeId.replace(/[^a-z0-9_-]+/gi, "-")}-${resolved}.theme.json`;
		link.click();
		URL.revokeObjectURL(url);
		pushActionToast({ kind: "success", message: t("settings.themePluginExported") });
	};
	const formatThemeLabel = (item: ThemeCatalogItem): string =>
		THEME_PRESET_LABEL[item.id as UiThemeId]
			? t(THEME_PRESET_LABEL[item.id as UiThemeId])
			: resolveThemePresetLabel(item.id, t, item.label);
	// Locale: subscribe so the dropdown reflects the current language.
	const locale = useSyncExternalStore(subscribeLocale, getLocaleSnapshot);
	// Custom appearance (persisted, applied on the root element).

	const [motion, setMotion] = useState<"full" | "reduced" | "off">(
		() => (localStorage.getItem("musepi-gui-motion") as "full" | "reduced" | "off") ?? "full",
	);
	const [inlineImages, setInlineImages] = useState<boolean>(() => localStorage.getItem("musepi-gui-images") !== "0");
	const [fontScale, setFontScale] = useState<DesktopFontScaleStop>(() =>
		normalizeDesktopFontScale(Number(localStorage.getItem("musepi-gui-font-scale") ?? 15)),
	);
	const [termFont, setTermFont] = useState<number>(() =>
		Number(localStorage.getItem("musepi-gui-terminal-font") ?? 13),
	);
	const [codeFont, setCodeFont] = useState<number>(() => Number(localStorage.getItem(EDITOR_FONT_KEY) ?? 13));
	const [density, setDensity] = useState<number>(() => Number(localStorage.getItem(DENSITY_KEY) ?? 100));
	// Preference state holds the option id ("auto" | "12h" | "24h"), never the
	// i18n key: the dropdown matches on id and falls back to the raw value
	// when nothing matches, so a key in state rendered as "general.auto".
	const [timeFmt, setTimeFmt] = useState<TimeFormatPref>(() => readTimeFormat() ?? "auto");
	const [weekStart, setWeekStart] = useState<WeekStartPref>(() => readWeekStart() ?? "auto");
	const [uiFont, setUiFont] = useState<string>(() => localStorage.getItem(UI_FONT_KEY) ?? DEFAULT_UI_FONT.id);
	const [monoFont, setMonoFont] = useState<string>(() => localStorage.getItem(MONO_FONT_KEY) ?? DEFAULT_CODE_FONT.id);
	const [termFontFamily, setTermFontFamily] = useState<string>(
		() => localStorage.getItem(TERMINAL_FONT_KEY) ?? DEFAULT_TERMINAL_FONT.id,
	);
	const [terminalPlacement, setTerminalPlacement] = useState<"bottom" | "right">(() =>
		localStorage.getItem("musepi-gui-terminal-placement") === "right" ? "right" : "bottom",
	);
	const [transcriptFont, setTranscriptFont] = useState<string>(
		() => localStorage.getItem(TRANSCRIPT_FONT_KEY) ?? DEFAULT_TRANSCRIPT_FONT.id,
	);
	const composerInputStyle = useComposerInputStyle();
	const [turnRailSide, setTurnRailSide] = useState<TurnNavigatorSide>(() => readTurnNavPref().side);
	const [turnRailStyle, setTurnRailStyle] = useState<TurnNavigatorStyle>(() => readTurnNavPref().style);
	const [glassEnabled, setGlassEnabled] = useState<boolean>(
		() => localStorage.getItem("musepi-gui-glass-enabled") !== "0",
	);
	// Glass tint for every pane (settings → 外观 → 玻璃底色): ON lays the shared
	// neutral tint, OFF leaves only the frost, edge and lift.
	const [glassTint, setGlassTint] = useState<boolean>(readGlassTint);
	const [visualEffects, setVisualEffects] = useState<VisualEffectsPrefs>(readVisualEffectsPrefs);
	const [stageConfig, setStageConfig] = useState<PetStageConfig>(() => readPetStageConfig());
	useEffect(() => {
		const syncStage = (): void => setStageConfig(readPetStageConfig());
		window.addEventListener(PET_STAGE_CHANGED_EVENT, syncStage);
		return () => window.removeEventListener(PET_STAGE_CHANGED_EVENT, syncStage);
	}, []);
	const updateStage = (patch: Partial<PetStageConfig>): void => {
		setStageConfig(writePetStageConfig(patch));
	};
	const [avatarId, setAvatarId] = useState<string>(avatarPresetId);
	const [punkSeedInput, setPunkSeedInput] = useState<string>(userPunkSeed() ?? "");
	const [lightCodeTheme, setLightCodeTheme] = useState<string>(
		() => localStorage.getItem(CODE_THEME_LIGHT_KEY) ?? DEFAULT_LIGHT_CODE_THEME.id,
	);
	const [darkCodeTheme, setDarkCodeTheme] = useState<string>(
		() => localStorage.getItem(CODE_THEME_DARK_KEY) ?? DEFAULT_DARK_CODE_THEME.id,
	);
	const [codeLines, setCodeLines] = useState<boolean>(() => localStorage.getItem(CODE_LINES_KEY) !== "0");
	const [codeWrap, setCodeWrap] = useState<boolean>(() => localStorage.getItem(CODE_WRAP_KEY) !== "0");
	const lightTheme: CodeTheme = LIGHT_CODE_THEMES.find(o => o.id === lightCodeTheme) ?? DEFAULT_LIGHT_CODE_THEME;
	const darkTheme: CodeTheme = DARK_CODE_THEMES.find(o => o.id === darkCodeTheme) ?? DEFAULT_DARK_CODE_THEME;
	const setPref = (key: string, value: string | number): void => {
		try {
			localStorage.setItem(key, String(value));
		} catch {
			// storage unavailable
		}
	};
	const heroRef = useRef<HTMLDivElement | null>(null);
	const [heroScene, setHeroScene] = useState<MockHeroScene>("prompt");
	const [heroPaused, setHeroPaused] = useState(false);
	const [heroHovered, setHeroHovered] = useState(false);
	const [heroOutOfView, setHeroOutOfView] = useState(false);
	const [docHidden, setDocHidden] = useState<boolean>(
		() => typeof document !== "undefined" && document.visibilityState === "hidden",
	);
	useEffect(() => {
		if (typeof document === "undefined") return;
		const onVis = (): void => setDocHidden(document.visibilityState === "hidden");
		document.addEventListener("visibilitychange", onVis);
		return () => document.removeEventListener("visibilitychange", onVis);
	}, []);
	// Only enable BGM + foley automatically on the user's first-ever visit;
	// every subsequent visit or restart starts muted by default (toggleable anytime).
	const [heroAudioOn, setHeroAudioOn] = useState<boolean>(() => claimFirstVisitHeroAudio());
	const heroAudioActive = heroAudioOn && !heroPaused && !heroOutOfView && !docHidden;
	const heroPlaying = !heroPaused && !heroHovered && !heroOutOfView && !docHidden;
	const activeHeroBeat = HERO_SCENES.find(s => s.id === heroScene) ?? HERO_SCENES[0]!;
	useEffect(() => {
		const reduced =
			typeof window !== "undefined" &&
			typeof window.matchMedia === "function" &&
			window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		if (reduced || !heroPlaying) return;
		const timer = window.setTimeout(() => {
			setHeroScene(prev => {
				const idx = HERO_SCENES.findIndex(s => s.id === prev);
				return HERO_SCENES[(idx + 1) % HERO_SCENES.length]!.id;
			});
		}, activeHeroBeat.durationMs);
		return () => window.clearTimeout(timer);
	}, [heroScene, heroPlaying, activeHeroBeat.durationMs]);
	useEffect(() => {
		if (heroAudioActive) heroAudio.startBgm();
		else heroAudio.stopBgm();
		return () => {
			heroAudio.stopBgm();
		};
	}, [heroAudioActive]);
	// Default collapsed when scrolling down so it never blocks settings; auto-peeks
	// briefly whenever an appearance-relevant setting changes, and stays open if pinned.
	const [stickyCollapsed, setStickyCollapsed] = useState(true);
	const [stickyPinned, setStickyPinned] = useState(false);
	const [stickyPeeking, setStickyPeeking] = useState(false);
	const stickyHoverRef = useRef(false);
	const stickyPeekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const appearanceSignatureRef = useRef<string | null>(null);

	const clearStickyPeekTimer = (): void => {
		if (stickyPeekTimerRef.current) {
			clearTimeout(stickyPeekTimerRef.current);
			stickyPeekTimerRef.current = null;
		}
	};

	const scheduleStickyAutoCollapse = (delayMs: number): void => {
		clearStickyPeekTimer();
		stickyPeekTimerRef.current = setTimeout(() => {
			stickyPeekTimerRef.current = null;
			if (!stickyHoverRef.current) {
				setStickyCollapsed(true);
				setStickyPeeking(false);
			}
		}, delayMs);
	};

	useEffect(() => {
		const el = heroRef.current;
		if (!el || typeof IntersectionObserver === "undefined") return;
		const io = new IntersectionObserver(
			entries => {
				const entry = entries[0];
				if (!entry) return;
				const out = !entry.isIntersecting && entry.boundingClientRect.bottom < 80;
				setHeroOutOfView(out);
				if (!out) {
					clearStickyPeekTimer();
					setStickyPeeking(false);
				}
			},
			{ threshold: 0.08 },
		);
		io.observe(el);
		return () => {
			io.disconnect();
			clearStickyPeekTimer();
		};
	}, []);

	// Auto-peek the floating preview for 2.6s when visual settings change while scrolled down.
	const appearancePreviewSignature = JSON.stringify([
		preference,
		resolved,
		accent,
		lightThemeId,
		darkThemeId,
		unifiedMode,
		unifiedThemeId,
		strongContrast,
		wallpapersEnabled,
		wallpaperVeilMode,
		glassEnabled,
		glassTint,
		motion,
		showAvatars,
		seasonalTouches.enabled,
		seasonalTouches.activeSeason,
		composerInputStyle,
		stageConfig.prismRim,
		stageConfig.prismSpectrum,
		visualEffects.ambientReceding,
		visualEffects.microOptical,
		visualEffects.circadianTone,
		fontScale,
		density,
		uiFont,
		monoFont,
		transcriptFont,
	]);
	useEffect(() => {
		if (appearanceSignatureRef.current === null) {
			appearanceSignatureRef.current = appearancePreviewSignature;
			return;
		}
		if (appearanceSignatureRef.current === appearancePreviewSignature) return;
		appearanceSignatureRef.current = appearancePreviewSignature;
		if (!heroOutOfView || stickyPinned) return;
		setStickyCollapsed(false);
		setStickyPeeking(true);
		scheduleStickyAutoCollapse(2600);
	}, [appearancePreviewSignature, heroOutOfView, stickyPinned]);

	return (
		<>
			{/* ── 头图预览 — the app scene itself, not a swatch. Theme, accent,
			 * fonts, spacing, transparency and the avatar switches reach it through
			 * the same components and tokens the app uses, so it answers every row
			 * below instead of illustrating one of them. ── */}
			<div
				ref={heroRef}
				className="gui-appearance-hero"
				role="region"
				aria-label={t("settings.appearancePreview")}
				onMouseEnter={() => setHeroHovered(true)}
				onMouseLeave={() => setHeroHovered(false)}
			>
				{/* The app shell around the session: the real left rail and right
				 * rail, with the chat card between them — its side panel folded,
				 * which is a real state of the app. `inert` keeps a preview from
				 * being clicked or tabbed into. */}
				<div className="gui-appearance-hero-window" data-hero-bezel="true" inert>
					<AppRail destinations={HERO_RAIL} panelAvailable onTogglePanel={noop} />
					<MockConversationPreview
						showAvatars={showAvatars}
						framed
						inputStyle={composerInputStyle}
						heroScene={heroScene}
						heroAudioOn={heroAudioActive}
					/>
					<RightRail rpc={null} rightPanelOpen={false} terminalOpen={false} onSelect={noop} />
				</div>
				<div className="gui-appearance-hero-reel" data-hero-reel="pill-strip">
					<button
						type="button"
						className="gui-appearance-hero-play"
						onClick={() => setHeroPaused(p => !p)}
						aria-label={heroPaused ? t("general.heroReelPlay") : t("general.heroReelPause")}
						title={heroPaused ? t("general.heroReelPlay") : t("general.heroReelPause")}
					>
						{heroPaused ? <Play size={11} aria-hidden="true" /> : <Pause size={11} aria-hidden="true" />}
					</button>
					<button
						type="button"
						className="gui-appearance-hero-play"
						onClick={() => setHeroAudioOn(on => !on)}
						aria-label={heroAudioOn ? t("general.heroReelMute") : t("general.heroReelUnmute")}
						title={heroAudioOn ? t("general.heroReelMute") : t("general.heroReelUnmute")}
						aria-pressed={heroAudioOn}
					>
						{heroAudioOn ? <Volume2 size={12} aria-hidden="true" /> : <VolumeX size={12} aria-hidden="true" />}
					</button>
					<div className="gui-appearance-hero-scenes" role="tablist" aria-label={t("settings.appearancePreview")}>
						{HERO_SCENES.map(item => {
							const active = heroScene === item.id;
							return (
								<button
									key={item.id}
									type="button"
									role="tab"
									aria-selected={active}
									className={`gui-appearance-hero-scene-btn${active ? " gui-appearance-hero-scene-btn--active" : ""}`}
									onClick={() => setHeroScene(item.id)}
								>
									<span className="gui-appearance-hero-scene-label">{t(item.labelKey)}</span>
								</button>
							);
						})}
					</div>
				</div>
			</div>

			{/* Zero-height sticky overlay dock: keeps scrollHeight invariant across
			 * appear/disappear and expand/collapse while Reveal drives the body. */}
			<div
				className={`gui-appearance-sticky-dock${heroOutOfView ? " gui-appearance-sticky-dock--visible" : ""}`}
				data-visible={heroOutOfView ? "true" : "false"}
				aria-hidden={!heroOutOfView}
				inert={!heroOutOfView}
			>
				<div
					className={`gui-appearance-sticky-preview gui-liquid-glass gui-pane-thick${stickyCollapsed ? " gui-appearance-sticky-preview--collapsed" : ""}${stickyPeeking ? " gui-appearance-sticky-preview--peeking" : ""}`}
					onMouseEnter={() => {
						stickyHoverRef.current = true;
						clearStickyPeekTimer();
					}}
					onMouseLeave={() => {
						stickyHoverRef.current = false;
						if (!stickyCollapsed && !stickyPinned) {
							scheduleStickyAutoCollapse(1100);
						}
					}}
				>
					<div className="gui-appearance-sticky-bar">
						<span className="gui-appearance-sticky-title">
							<Eye size={13} aria-hidden="true" />
							{t("settings.appearancePreview")}
						</span>
						<div className="gui-appearance-sticky-actions">
							<button
								type="button"
								className="gui-appearance-sticky-btn"
								onClick={() => heroRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
								title="回到顶部预览"
							>
								<ArrowUp size={12} aria-hidden="true" />
								<span>顶部</span>
							</button>
							<button
								type="button"
								className="gui-appearance-sticky-btn"
								onClick={() => {
									clearStickyPeekTimer();
									setStickyPeeking(false);
									if (stickyCollapsed) {
										setStickyCollapsed(false);
										setStickyPinned(true);
									} else {
										setStickyCollapsed(true);
										setStickyPinned(false);
									}
								}}
								aria-expanded={!stickyCollapsed}
							>
								{stickyCollapsed ? (
									<ChevronDown size={13} aria-hidden="true" />
								) : (
									<ChevronUp size={13} aria-hidden="true" />
								)}
								<span>{stickyCollapsed ? "展开" : "收起"}</span>
							</button>
						</div>
					</div>
					<Reveal open={!stickyCollapsed} className="gui-appearance-sticky-reveal">
						<div className="gui-appearance-sticky-canvas" inert>
							<MockConversationPreview
								showAvatars={showAvatars}
								framed
								activity="collapsed"
								inputStyle={composerInputStyle}
							/>
						</div>
					</Reveal>
				</div>
			</div>

			{/* ── 主题 — the palette first: scheme, preset and accent. ── */}
			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("settings.theme")}</div>
				<div className="gui-settings-group-card">
					<div className="gui-settings-field">
						<div className="gui-settings-field-label">{t("settings.interfaceTheme")}</div>
						<div className="gui-settings-field-hint">{t("settings.chooseLightDark.info")}</div>
						<div className="gui-settings-field-control">
							<Segmented
								ariaLabel={t("settings.interfaceTheme")}
								value={preference}
								options={TYPE_THEME_SEGMENTS}
								onChange={setPreference}
								shake={themeShake}
								onShakeEnd={() => setThemeShake(false)}
							/>
						</div>
					</div>
					<div className="gui-settings-field">
						<div className="gui-settings-field-label">{t("settings.themeMode")}</div>
						<div className="gui-settings-field-hint">{t("settings.themeModeDescription")}</div>
						<div className="gui-settings-field-control">
							<Segmented
								ariaLabel={t("settings.themeMode")}
								value={unifiedMode ? "unified" : "separate"}
								options={THEME_MODE_SEGMENTS}
								onChange={v => setUnifiedMode(v === "unified")}
							/>
						</div>
					</div>
					<Reveal open={unifiedMode}>
						<div className="gui-settings-field">
							<div className="gui-settings-field-label">{t("settings.unifiedTheme")}</div>
							<div className="gui-settings-field-hint">{t("settings.unifiedThemeDescription")}</div>
							<div className="gui-settings-field-control">
								<GuiSelect
									className="gui-settings-select"
									value={unifiedThemeId}
									onChange={v => setUnifiedTheme(v)}
									options={themeCatalog.unifiedPresets.map(p => ({
										value: p.id,
										label: formatThemeLabel(p),
									}))}
								/>
							</div>
						</div>
						<ThemeCardGrid
							label={t("settings.unifiedTheme")}
							items={themeCatalog.unifiedPresets}
							selectedId={unifiedThemeId}
							onSelect={setUnifiedTheme}
							formatLabel={formatThemeLabel}
						/>
					</Reveal>
					<Reveal open={!unifiedMode}>
						<div className="gui-settings-field">
							<div className="gui-settings-field-label">{t("settings.lightTheme")}</div>
							<div className="gui-settings-field-hint">{t("settings.lightThemeDescription")}</div>
							<div className="gui-settings-field-control">
								<GuiSelect
									className="gui-settings-select"
									value={lightThemeId}
									onChange={v => setLightTheme(v)}
									options={themeCatalog.lightPresets.map(p => ({
										value: p.id,
										label: formatThemeLabel(p),
									}))}
								/>
							</div>
						</div>
						<ThemeCardGrid
							label={t("settings.lightTheme")}
							items={themeCatalog.lightPresets}
							selectedId={lightThemeId}
							onSelect={setLightTheme}
							formatLabel={formatThemeLabel}
						/>
						<div className="gui-settings-field">
							<div className="gui-settings-field-label">{t("settings.darkTheme")}</div>
							<div className="gui-settings-field-hint">{t("settings.darkThemeDescription")}</div>
							<div className="gui-settings-field-control">
								<GuiSelect
									className="gui-settings-select"
									value={darkThemeId}
									onChange={v => setDarkTheme(v)}
									options={themeCatalog.darkPresets.map(p => ({
										value: p.id,
										label: formatThemeLabel(p),
									}))}
								/>
							</div>
						</div>
						<ThemeCardGrid
							label={t("settings.darkTheme")}
							items={themeCatalog.darkPresets}
							selectedId={darkThemeId}
							onSelect={setDarkTheme}
							formatLabel={formatThemeLabel}
						/>
					</Reveal>
					<div className="gui-settings-row">
						<div>
							<div className="gui-settings-row-label">{t("settings.strongContrast")}</div>
							<div className="gui-settings-row-desc">{t("settings.strongContrastDescription")}</div>
						</div>
						<Switch
							checked={strongContrast}
							ariaLabel={t("settings.strongContrast")}
							onChange={setStrongContrast}
						/>
					</div>
					<div className="gui-settings-row">
						<div>
							<div className="gui-settings-row-label">{t("settings.themeWallpapers")}</div>
							<div className="gui-settings-row-desc">{t("settings.themeWallpapersDescription")}</div>
						</div>
						<Switch
							checked={wallpapersEnabled}
							ariaLabel={t("settings.themeWallpapers")}
							onChange={setWallpapersEnabled}
						/>
					</div>
					<Reveal open={wallpapersEnabled}>
						<div className="gui-settings-field">
							<div className="gui-settings-field-label">{t("settings.wallpaperVeil")}</div>
							<div className="gui-settings-field-hint">{t("settings.wallpaperVeilDescription")}</div>
							<div className="gui-settings-field-control">
								<Segmented<WallpaperVeilMode>
									ariaLabel={t("settings.wallpaperVeil")}
									value={wallpaperVeilMode}
									options={[
										{ value: "auto", label: t("settings.wallpaperVeilAuto") },
										{ value: "subtle", label: t("settings.wallpaperVeilSubtle") },
										{ value: "strong", label: t("settings.wallpaperVeilStrong") },
									]}
									onChange={setWallpaperVeilMode}
								/>
							</div>
						</div>
					</Reveal>
					<div className="gui-theme-plugin-panel">
						<div className="gui-theme-plugin-header">
							<div className="gui-theme-plugin-copy">
								<div className="gui-settings-row-label">{t("settings.themePluginsTitle")}</div>
								<div className="gui-settings-row-desc">{t("settings.themePluginsDescription")}</div>
							</div>
							<div className="gui-theme-plugin-actions">
								<input
									ref={importFileRef}
									type="file"
									accept=".zip,.json,.jsonc"
									className="hidden"
									onChange={e => void handleImportThemeFile(e.target.files?.[0])}
								/>
								<Button
									size="sm"
									className="gui-theme-plugin-btn"
									disabled={!rpc || themeBusy}
									leadingIcon={<Upload size={13} />}
									onClick={() => importFileRef.current?.click()}
								>
									{t("settings.themePluginImport")}
								</Button>
								<Button
									size="sm"
									className="gui-theme-plugin-btn"
									leadingIcon={<Download size={13} />}
									onClick={handleExportCurrentTheme}
								>
									{t("settings.themePluginExport")}
								</Button>
								<Button
									size="sm"
									className="gui-theme-plugin-btn"
									disabled={!rpc || themeBusy}
									leadingIcon={<RefreshCw size={13} className={themeBusy ? "animate-spin" : undefined} />}
									onClick={() => void refreshPluginThemes()}
								>
									{t("settings.themePluginRefresh")}
								</Button>
							</div>
						</div>
						{themeCatalog.pluginThemes.length === 0 ? (
							<button
								type="button"
								className="gui-theme-plugin-empty gui-theme-plugin-empty--interactive"
								disabled={!rpc || themeBusy}
								onClick={() => importFileRef.current?.click()}
							>
								<Upload size={14} aria-hidden="true" />
								<span>{t("settings.themePluginsEmpty")}</span>
							</button>
						) : (
							<div className="gui-theme-plugin-list">
								{groupPluginThemes(themeCatalog.pluginThemes).map(group => {
									const paired = Boolean(group.light && group.dark);
									const primary = group.light ?? group.dark!;
									const wpCount = Math.max(
										countThemeWallpapers(group.light?.wallpapers),
										countThemeWallpapers(group.dark?.wallpapers),
									);
									const interactive = themeGroupHasInteraction(group);
									const active = isThemeGroupActive(group, {
										unifiedMode,
										unifiedThemeId,
										lightThemeId,
										darkThemeId,
									});
									const removeIds = [group.light?.id, group.dark?.id].filter((id): id is string =>
										Boolean(id),
									);
									const handleApplyGroup = (): void => {
										if (group.light && group.dark) {
											applyPairedPluginTheme(group.light.id, group.dark.id, group.labelKey);
											return;
										}
										if (unifiedMode) setUnifiedMode(false);
										if (group.light) setLightTheme(group.light.id);
										else if (group.dark) setDarkTheme(group.dark.id);
									};
									return (
										<div
											className={`gui-theme-plugin-row${active ? " gui-theme-plugin-row--active" : ""}`}
											key={group.key}
										>
											{paired && group.light && group.dark ? (
												<span className="gui-theme-card-swatches gui-theme-card-swatches--compact gui-theme-card-swatches--pair">
													<span style={{ background: group.light.swatches.bg }} />
													<span style={{ background: group.light.swatches.accent }} />
													<span style={{ background: group.dark.swatches.bg }} />
													<span style={{ background: group.dark.swatches.accent }} />
												</span>
											) : (
												<span className="gui-theme-card-swatches gui-theme-card-swatches--compact">
													<span style={{ background: primary.swatches.bg }} />
													<span style={{ background: primary.swatches.card }} />
													<span style={{ background: primary.swatches.accent }} />
													<span style={{ background: primary.swatches.fg }} />
												</span>
											)}
											<div className="gui-theme-plugin-meta">
												<div className="gui-theme-plugin-name">{group.label}</div>
												<div className="gui-theme-plugin-sub">
													{group.source === "user" ? t("settings.themeSourceUser") : group.pluginName}
													{" · "}
													{paired
														? t("settings.themeModePairedBadge")
														: primary.mode === "light"
															? t("settings.themeModeLightBadge")
															: t("settings.themeModeDarkBadge")}
													{wpCount > 0 ? ` · ${t("settings.themeHasWallpaper")} (${wpCount})` : ""}
													{interactive ? ` · ${t("settings.themeHasInteraction")}` : ""}
												</div>
											</div>
											<div className="gui-theme-plugin-row-actions">
												<Button
													size="sm"
													variant={active ? "secondary" : "primary"}
													disabled={active || themeBusy}
													onClick={handleApplyGroup}
												>
													{active ? t("settings.themePluginApplied") : t("settings.themePluginApply")}
												</Button>
												{group.source === "user" && (
													<Button
														size="sm"
														disabled={!rpc || themeBusy}
														onClick={() => void handleRemoveUserTheme(removeIds)}
													>
														{t("settings.themePluginRemove")}
													</Button>
												)}
											</div>
										</div>
									);
								})}
							</div>
						)}
						{themeCatalog.errors.length > 0 && (
							<div className="gui-theme-plugin-errors" role="alert">
								<div className="gui-theme-plugin-errors-title">{t("settings.themePluginErrorsTitle")}</div>
								{themeCatalog.errors.slice(0, 6).map((err, idx) => (
									<div key={`${err.source}-${err.file ?? idx}`} className="gui-theme-plugin-error-line">
										{err.source}
										{err.file ? ` (${err.file})` : ""}: {err.error}
									</div>
								))}
							</div>
						)}
					</div>
					<div className="gui-settings-field">
						<div className="gui-settings-field-label">{t("settings.accent")}</div>
						<div className="gui-settings-field-hint">{t("settings.accentThemeHint")}</div>
						<div className="gui-settings-field-control">
							<div className="flex items-center gap-2">
								{Object.entries(ACCENT_SWATCH).map(([id, color]) => (
									<button
										key={id}
										type="button"
										className={`gui-accent-swatch${accent === id ? " gui-accent-swatch--active" : ""}`}
										style={{ background: color }}
										aria-label={t(ACCENT_NAMES[id] ?? "settings.accentBrand")}
										title={t(ACCENT_NAMES[id] ?? "settings.accentBrand")}
										onClick={() => setAccent(id as "theme" | "brand" | "mono" | "ocean" | "jade")}
									/>
								))}
								<button
									ref={accentPickerRef}
									type="button"
									className={`gui-accent-swatch gui-accent-swatch--custom${accent === "custom" ? " gui-accent-swatch--active" : ""}`}
									style={{ background: customAccent }}
									title={t("settings.customAccent")}
									aria-label={t("settings.customAccent")}
									aria-haspopup="dialog"
									onClick={() => {
										// Open only — no accent switch, no veil. Snapshot
										// the current preference as the starting preview;
										// apply happens exclusively via the card buttons.
										setPickerPreview(customAccent);
										setPickerOpen(o => !o);
									}}
								/>
							</div>
							{renderAccentPicker(
								<ColorPickerPanel
									value={pickerPreview ?? customAccent}
									onChange={setPickerPreview}
									onApply={applyCustomAccent}
								/>,
							)}
						</div>
					</div>
				</div>
			</div>

			{/* ── 界面设置 — type, spacing and window chrome. ── */}
			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("settings.interfaceSettings")}</div>
				<div className="gui-settings-section-desc">{t("settings.interfaceSettingsDescription")}</div>
				<div className="gui-settings-group-card">
					<div className="gui-settings-field" data-settings-key="interfaceFontSize">
						<div className="gui-settings-field-label">
							{t("settings.interfaceFontSize")}
							<span
								className="gui-settings-row-desc"
								style={{ marginLeft: 8, fontVariantNumeric: "tabular-nums" }}
							>
								{fontScale}px
							</span>
						</div>
						<div className="gui-settings-field-control">
							<Segmented
								ariaLabel={t("settings.interfaceFontSize")}
								className="gui-seg--wide"
								value={String(fontScale)}
								options={desktopFontScaleSegments(locale)}
								onChange={v => {
									const stop = normalizeDesktopFontScale(Number(v));
									setFontScale(stop);
									setPref("musepi-gui-font-scale", stop);
									applyDesktopFontScale(stop);
								}}
							/>
						</div>
					</div>
					<div className="gui-settings-field">
						<div className="gui-settings-field-label">{t("general.interfaceFont")}</div>
						<div className="gui-settings-field-control">
							<GuiSelect
								className="gui-settings-select"
								value={uiFont}
								onChange={nv => {
									const v = nv;
									setUiFont(v);
									setPref(UI_FONT_KEY, v);
									applyUiFont(v);
								}}
								options={UI_FONT_OPTIONS.map(o => ({ value: o.id, label: o.label }))}
							/>
							<button
								type="button"
								className="gui-settings-reset"
								title={t("general.reset")}
								aria-label={t("general.reset")}
								disabled={uiFont === DEFAULT_UI_FONT.id}
								onClick={() => {
									setUiFont(DEFAULT_UI_FONT.id);
									setPref(UI_FONT_KEY, DEFAULT_UI_FONT.id);
									applyUiFont(DEFAULT_UI_FONT.id);
								}}
							>
								<Icon name="restart" className="h-3.5 w-3.5" />
							</button>
						</div>
					</div>
					<div className="gui-settings-field" data-settings-key="composerInputStyle">
						<div className="gui-settings-field-label">{t("settings.composerInputStyle")}</div>
						<div className="gui-settings-field-control">
							<Segmented
								value={composerInputStyle}
								options={composerInputStyleSegments()}
								onChange={writeComposerInputStyle}
								ariaLabel={t("settings.composerInputStyle")}
							/>
						</div>
						<div className="gui-settings-field-hint">{t("settings.composerInputStyleDesc")}</div>
					</div>
					<div className="gui-settings-field">
						<div className="gui-settings-field-label">{t("general.transcriptFont")}</div>
						<div className="gui-settings-field-control">
							<GuiSelect
								className="gui-settings-select"
								value={transcriptFont}
								onChange={nv => {
									setTranscriptFont(nv);
									setPref(TRANSCRIPT_FONT_KEY, nv);
									applyTranscriptFont(nv);
								}}
								options={TRANSCRIPT_FONT_OPTIONS.map(o => ({ value: o.id, label: o.label }))}
							/>
							<button
								type="button"
								className="gui-settings-reset"
								title={t("general.reset")}
								aria-label={t("general.reset")}
								disabled={transcriptFont === DEFAULT_TRANSCRIPT_FONT.id}
								onClick={() => {
									setTranscriptFont(DEFAULT_TRANSCRIPT_FONT.id);
									setPref(TRANSCRIPT_FONT_KEY, DEFAULT_TRANSCRIPT_FONT.id);
									applyTranscriptFont(DEFAULT_TRANSCRIPT_FONT.id);
								}}
							>
								<Icon name="restart" className="h-3.5 w-3.5" />
							</button>
						</div>
					</div>
					<div className="gui-settings-field">
						<div className="gui-settings-field-label">{t("general.spacingDensity")}</div>
						<NumberStepper
							label={t("general.spacingDensity")}
							value={density}
							min={50}
							max={200}
							step={5}
							unit="%"
							defaultValue={100}
							onChange={v => {
								setDensity(v);
								setPref(DENSITY_KEY, v);
								applyDensity(v);
							}}
						/>
					</div>
					<div className="gui-settings-field">
						<div className="gui-settings-field-label">{t("settings.turnRailPosition")}</div>
						<div className="gui-settings-field-hint">{t("settings.turnRailPositionHint")}</div>
						<div className="gui-settings-field-control">
							<GuiSelect
								className="gui-settings-select"
								value={turnRailSide}
								onChange={nv => {
									const v = nv as "right" | "left";
									setTurnRailSide(v);
									writeTurnNavPref({ side: v });
									window.dispatchEvent(new Event(TURN_NAV_CHANGED_EVENT));
								}}
								options={[
									{ value: "right", label: t("settings.rightSide") },
									{ value: "left", label: t("settings.leftSide") },
								]}
							/>
						</div>
					</div>
					<div className="gui-settings-field">
						<div className="gui-settings-field-label">{t("settings.turnRailStyle")}</div>
						<div className="gui-settings-field-control">
							<GuiSelect
								className="gui-settings-select"
								value={turnRailStyle}
								onChange={nv => {
									const v = nv as "burger" | "pacman";
									setTurnRailStyle(v);
									writeTurnNavPref({ style: v });
									window.dispatchEvent(new Event(TURN_NAV_CHANGED_EVENT));
								}}
								options={[
									{ value: "burger", label: t("settings.burgerLayers") },
									{ value: "pacman", label: t("settings.pacman") },
								]}
							/>
						</div>
					</div>
					{!isRemoteWebBrowser() && (
						<div className="gui-settings-row">
							<div>
								<div className="gui-settings-row-label">{t("settings.windowTransparency")}</div>
								<div className="gui-settings-row-desc">{t("settings.windowTransparencyDescription")}</div>
							</div>
							<Switch
								checked={glassEnabled}
								ariaLabel={t("settings.windowTransparency")}
								onChange={next => {
									setGlassEnabled(next);
									setPref("musepi-gui-glass-enabled", next ? "1" : "0");
									// OFF = opaque panes: a global 100% overlay beats every
									// per-rule translucency; ON restores the slider level.
									if (next) {
										document.documentElement.style.removeProperty("--gui-glass-overlay");
									} else {
										document.documentElement.style.setProperty("--gui-glass-overlay", "100%");
										document.documentElement.classList.remove("gui-glass-adaptive");
									}
									// Desktop shell: mirror onto the native window material.
									applyGlassMaterial(next);
								}}
							/>
						</div>
					)}
					<div className="gui-settings-row">
						<div>
							<div className="gui-settings-row-label">{t("settings.glassTint")}</div>
							<div className="gui-settings-row-desc">{t("settings.glassTintDescription")}</div>
						</div>
						<Switch
							checked={glassTint}
							ariaLabel={t("settings.glassTint")}
							onChange={next => {
								setGlassTint(next);
								writeGlassTint(next);
							}}
						/>
					</div>
				</div>
			</div>

			{/* ── 效果 — motion / info status bar / avatars (session chrome the
			 * hero above reflects live). ── */}
			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("settings.effects")}</div>
				<div className="gui-settings-group-card">
					<div className="gui-settings-row">
						<div>
							<div className="gui-settings-row-label">{t("settings.motionEffects")}</div>
							<div className="gui-settings-row-desc">{t("settings.menuPopupsOrb.info")}</div>
						</div>
						<Segmented
							ariaLabel={t("settings.motionEffects")}
							value={motion}
							options={MOTION_SEGMENTS}
							onChange={m => {
								setMotion(m);
								localStorage.setItem("musepi-gui-motion", m);
								// One rule for the preference (`lib/motion-pref.ts`): only `full`
								// counts as on, so `reduced` stops decorative loops the way its
								// own copy promises.
								applyMotionPreference(m);
							}}
						/>
					</div>
					<Reveal open={motion === "full"}>
						<SendFlightSettingsRows />
					</Reveal>
					<div className="gui-settings-row">
						<div className="min-w-0 flex-1">
							<div className="gui-settings-row-label">{t("settings.prismRim")}</div>
							<div className="gui-settings-row-desc">{t("settings.prismRimDescription")}</div>
						</div>
						<Switch
							checked={stageConfig.prismRim}
							ariaLabel={t("settings.prismRim")}
							onChange={prismRim => updateStage({ prismRim })}
						/>
					</div>
					<Reveal open={stageConfig.prismRim}>
						<div className="gui-settings-row gui-settings-row--stack">
							<div>
								<div className="gui-settings-row-label">{t("settings.prismSpectrum")}</div>
								<div className="gui-settings-row-desc">{t("settings.prismSpectrumDescription")}</div>
							</div>
							<Segmented<PrismSpectrumId>
								ariaLabel={t("settings.prismSpectrum")}
								className="gui-seg--wide"
								value={stageConfig.prismSpectrum}
								options={PRISM_SPECTRUM_OPTIONS()}
								onChange={prismSpectrum => updateStage({ prismSpectrum })}
							/>
						</div>
					</Reveal>
					<div className="gui-settings-row">
						<div className="min-w-0 flex-1">
							<div className="gui-settings-row-label">{t("settings.ambientReceding")}</div>
							<div className="gui-settings-row-desc">{t("settings.ambientRecedingDescription")}</div>
						</div>
						<Switch
							checked={visualEffects.ambientReceding}
							ariaLabel={t("settings.ambientRecedingShort")}
							onChange={next => {
								setVisualEffects(prev => ({ ...prev, ambientReceding: next }));
								writeVisualEffectPref("ambientReceding", next);
							}}
						/>
					</div>
					<div className="gui-settings-row">
						<div className="min-w-0 flex-1">
							<div className="gui-settings-row-label">{t("settings.microOptical")}</div>
							<div className="gui-settings-row-desc">{t("settings.microOpticalDescription")}</div>
						</div>
						<Switch
							checked={visualEffects.microOptical}
							ariaLabel={t("settings.microOptical")}
							onChange={next => {
								setVisualEffects(prev => ({ ...prev, microOptical: next }));
								writeVisualEffectPref("microOptical", next);
							}}
						/>
					</div>
					<div className="gui-settings-row">
						<div className="min-w-0 flex-1">
							<div className="gui-settings-row-label">{t("settings.circadianTone")}</div>
							<div className="gui-settings-row-desc">{t("settings.circadianToneDescription")}</div>
						</div>
						<Switch
							checked={visualEffects.circadianTone}
							ariaLabel={t("settings.circadianTone")}
							onChange={next => {
								setVisualEffects(prev => ({ ...prev, circadianTone: next }));
								writeVisualEffectPref("circadianTone", next);
							}}
						/>
					</div>
					<div className="gui-settings-row">
						<div className="min-w-0 flex-1">
							<div className="gui-settings-row-label">{t("settings.sensoryFeedback")}</div>
							<div className="gui-settings-row-desc">{t("settings.sensoryFeedbackDescription")}</div>
						</div>
						<Switch
							checked={visualEffects.sensoryFeedback}
							ariaLabel={t("settings.sensoryFeedback")}
							onChange={next => {
								setVisualEffects(prev => ({ ...prev, sensoryFeedback: next }));
								writeVisualEffectPref("sensoryFeedback", next);
							}}
						/>
					</div>
					<div className="gui-settings-row">
						<div className="min-w-0 flex-1">
							<div className="gui-settings-row-label">{t("settings.spatialContinuity")}</div>
							<div className="gui-settings-row-desc">{t("settings.spatialContinuityDescription")}</div>
						</div>
						<Switch
							checked={visualEffects.spatialContinuity}
							ariaLabel={t("settings.spatialContinuity")}
							onChange={next => {
								setVisualEffects(prev => ({ ...prev, spatialContinuity: next }));
								writeVisualEffectPref("spatialContinuity", next);
							}}
						/>
					</div>
					<div className="gui-settings-row">
						<div className="flex-1">
							<div className="gui-settings-row-label">{t("settings.showAvatars")}</div>
							<div className="gui-settings-row-desc">{t("settings.agentOrbAvatar.info")}</div>
						</div>
						<Switch
							checked={showAvatars}
							onChange={() => writeAvatarPreference(!showAvatars)}
							ariaLabel={t("settings.showAvatars")}
						/>
					</div>
					<div className="gui-settings-row">
						<div className="flex-1">
							<div className="gui-settings-row-label">{t("settings.brandIconsColor")}</div>
							<div className="gui-settings-row-desc">{t("settings.brandIconsColorHint")}</div>
						</div>
						<Switch
							checked={brandIconStyle === "color"}
							onChange={() => writeBrandIconStyle(brandIconStyle === "color" ? "mono" : "color")}
							ariaLabel={t("settings.brandIconsColor")}
						/>
					</div>
					<SlotComponentHost rpc={rpc ?? null} slot="settings.item.appearance.seasonal" />
				</div>
			</div>

			{/* ── Agent 头像 — the conversation avatar's animation style. The
			 * 效果 section above owns whether avatars show at all; this owns
			 * which one, and the ball-only detail rides under its preset. ── */}
			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("settings.agentAvatarStyle")}</div>
				<div className="gui-settings-section-desc">{t("settings.agentAvatarStyleDescription")}</div>
				{/* Preset picker as a labelled card grid: each card carries a live
				 * preview at a size the preset can actually be judged at, its name,
				 * and the selected state. The pet card previews through
				 * BuiltinCompanionArt directly, so a gloss / accessory change reads
				 * back instantly in the card. */}
				<div className="gui-avatar-grid" role="radiogroup" aria-label={t("settings.agentAvatarStyle")}>
					{AVATAR_PRESETS.map(p => {
						const selected = avatarId === p.id;
						return (
							<button
								key={p.id}
								type="button"
								role="radio"
								aria-checked={selected}
								className={`gui-avatar-card${selected ? " gui-avatar-card--active" : ""}`}
								onClick={() => {
									setAvatarId(p.id);
									localStorage.setItem("musepi-gui-avatar", p.id);
									dispatchUserAvatarChanged();
								}}
							>
								<span className="gui-avatar-card__stage">{p.render("working", 32)}</span>
								<span className="gui-avatar-card__name">
									{t(p.labelKey as TranslationKey)}
									{selected && <Icon name="check" className="gui-avatar-card__check" />}
								</span>
							</button>
						);
					})}
				</div>
				{avatarId === "pet" && <CompanionDecorSection />}
				{avatarId === "punk" && (
					<div className="gui-settings-row">
						<div>
							<div className="gui-settings-row-label">{t("settings.pixelFace")}</div>
							<div className="gui-settings-row-desc">{t("settings.pixelFaceDescription")}</div>
						</div>
						<div className="flex items-center gap-2">
							<PunkAvatar size={40} />
							<Button
								onClick={() => {
									setPunkSeedInput("");
									setPunkSeed(randomPunkSeed());
								}}
							>
								{t("settings.changeFace")}
							</Button>
							<input
								className="gui-input w-[150px]"
								value={punkSeedInput}
								placeholder={t("settings.faceSeed")}
								aria-label={t("settings.faceSeed")}
								onChange={e => setPunkSeedInput(e.target.value)}
								onKeyDown={e => {
									if (e.key === "Enter" && punkSeedInput.trim()) setPunkSeed(punkSeedInput.trim());
								}}
							/>
							<Button disabled={!punkSeedInput.trim()} onClick={() => setPunkSeed(punkSeedInput.trim())}>
								{t("tools.apply")}
							</Button>
						</div>
					</div>
				)}
			</div>

			{/* ── 图片 — the GUI inline-images toggle + the daemon schema's
			 * Images group (auto-resize / block images) in one place. ── */}
			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("settings.images")}</div>
				<div className="gui-settings-group-card">
					<div className="gui-settings-row">
						<div>
							<div className="gui-settings-row-label">{t("settings.inlineImages")}</div>
							<div className="gui-settings-row-desc">{t("settings.showImagesInsideTranscript")}</div>
						</div>
						<Switch
							checked={inlineImages}
							ariaLabel={t("settings.inlineImages")}
							onChange={next => {
								setInlineImages(next);
								localStorage.setItem("musepi-gui-images", next ? "1" : "0");
								document.documentElement.classList.toggle("gui-no-images", !next);
							}}
						/>
					</div>
				</div>
				<SchemaTabSection rpc={rpc ?? null} tabs={["appearance"]} groups={["Images"]} groupLabels={false} />
			</div>
			{/* ── 本地化 — language / time format / week start. ── */}
			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("general.localization")}</div>
				<div className="gui-settings-field">
					<div className="gui-settings-field-label">{t("settings.language")}</div>
					<GuiSelect
						className="gui-settings-select"
						value={locale}
						onChange={v => {
							const next = v;
							// Renderer mirror updates immediately; the daemon key
							// (settings.locale, config.yml) is the single source the
							// TUI and the GUI boot sync both read (F1 audit fix).
							setLocale(next);
							if (rpc) void rpc.request("settings.set", { key: "settings.locale", value: next }).catch(() => {});
						}}
						options={[
							{ value: "zh-CN", label: t("settings.languageNameZh") },
							{ value: "en-US", label: t("settings.languageNameEn") },
						]}
					/>
				</div>
				<div className="gui-settings-field">
					<div className="gui-settings-field-label">{t("general.timeFormat")}</div>
					<GuiSelect
						className="gui-settings-select"
						value={timeFmt}
						onChange={v => {
							setTimeFmt(v);
							setPref(TIME_FMT_KEY, v);
						}}
						options={[
							{ value: "auto", label: t("general.auto") },
							{ value: "12h", label: t("general.12Hour") },
							{ value: "24h", label: t("general.24Hour") },
						]}
					/>
				</div>
				<div className="gui-settings-field">
					<div className="gui-settings-field-label">{t("general.weekStarts")}</div>
					<GuiSelect
						className="gui-settings-select"
						value={weekStart}
						onChange={v => {
							setWeekStart(v);
							setPref(WEEK_START_KEY, v);
						}}
						options={[
							{ value: "auto", label: t("general.auto") },
							{ value: "monday", label: t("general.monday") },
							{ value: "sunday", label: t("general.sunday") },
						]}
					/>
				</div>
			</div>

			{/* ── 代码设置 — code themes / line numbers / wrap / sizes. ── */}
			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("settings.codeSettings")}</div>
				<div className="gui-settings-section-desc">{t("settings.codeSettingsDescription")}</div>
				<div className="gui-settings-field">
					<div className="gui-settings-field-label">{t("settings.lightCodeTheme")}</div>
					<div className="gui-settings-field-hint">{t("settings.lightCodeThemeDescription")}</div>
					<div className="gui-settings-field-control">
						<GuiSelect
							className="gui-settings-select"
							value={lightCodeTheme}
							onChange={nv => {
								const v = nv;
								setLightCodeTheme(v);
								setPref(CODE_THEME_LIGHT_KEY, v);
								applyCodeThemes(v, darkCodeTheme);
							}}
							options={LIGHT_CODE_THEMES.map(o => ({
								value: o.id,
								label: o.id === "theme" ? t("settings.codeThemeFollowTheme") : o.label,
							}))}
						/>
					</div>
				</div>
				<div className="gui-settings-field">
					<div className="gui-settings-field-label">{t("settings.darkCodeTheme")}</div>
					<div className="gui-settings-field-hint">{t("settings.darkCodeThemeDescription")}</div>
					<div className="gui-settings-field-control">
						<GuiSelect
							className="gui-settings-select"
							value={darkCodeTheme}
							onChange={nv => {
								const v = nv;
								setDarkCodeTheme(v);
								setPref(CODE_THEME_DARK_KEY, v);
								applyCodeThemes(lightCodeTheme, v);
							}}
							options={DARK_CODE_THEMES.map(o => ({
								value: o.id,
								label: o.id === "theme" ? t("settings.codeThemeFollowTheme") : o.label,
							}))}
						/>
					</div>
				</div>
				<div className="gui-settings-row">
					<div>
						<div className="gui-settings-row-label">{t("settings.showLineNumbers")}</div>
						<div className="gui-settings-row-desc">{t("settings.showLineNumbersDescription")}</div>
					</div>
					<Switch
						checked={codeLines}
						ariaLabel={t("settings.showLineNumbers")}
						onChange={next => {
							setCodeLines(next);
							setPref(CODE_LINES_KEY, next ? "1" : "0");
							document.documentElement.classList.toggle("gui-code-lines", next);
						}}
					/>
				</div>
				<div className="gui-settings-row">
					<div>
						<div className="gui-settings-row-label">{t("settings.wrapLongLines")}</div>
						<div className="gui-settings-row-desc">{t("settings.wrapLongLinesDescription")}</div>
					</div>
					<Switch
						checked={codeWrap}
						ariaLabel={t("settings.wrapLongLines")}
						onChange={next => {
							setCodeWrap(next);
							setPref(CODE_WRAP_KEY, next ? "1" : "0");
							document.documentElement.classList.toggle("gui-code-wrap", next);
						}}
					/>
				</div>
				<div className="gui-settings-field">
					<div className="gui-settings-field-label">{t("settings.codeFontSize")}</div>
					<div className="gui-settings-field-hint">{t("settings.codeFontSizeDescription")}</div>
					<NumberStepper
						label={t("settings.codeFontSize")}
						value={codeFont}
						min={9}
						max={32}
						unit="px"
						defaultValue={13}
						onChange={v => {
							setCodeFont(v);
							setPref(EDITOR_FONT_KEY, v);
							applyCodeSize(v);
						}}
					/>
				</div>
				<div className="gui-settings-field">
					<div className="gui-settings-field-label">{t("general.codeFont")}</div>
					<div className="gui-settings-field-control">
						<GuiSelect
							className="gui-settings-select"
							value={monoFont}
							onChange={nv => {
								const v = nv;
								setMonoFont(v);
								setPref(MONO_FONT_KEY, v);
								applyMonoFont(v);
							}}
							options={CODE_FONT_OPTIONS.map(o => ({ value: o.id, label: o.label }))}
						/>
						<button
							type="button"
							className="gui-settings-reset"
							title={t("general.reset")}
							aria-label={t("general.reset")}
							disabled={monoFont === DEFAULT_CODE_FONT.id}
							onClick={() => {
								setMonoFont(DEFAULT_CODE_FONT.id);
								setPref(MONO_FONT_KEY, DEFAULT_CODE_FONT.id);
								applyMonoFont(DEFAULT_CODE_FONT.id);
							}}
						>
							<Icon name="restart" className="h-3.5 w-3.5" />
						</button>
					</div>
				</div>
				<div className="gui-settings-field">
					<div className="gui-settings-field-label">{t("general.terminalFontSize")}</div>
					<NumberStepper
						label={t("general.terminalFontSize")}
						value={termFont}
						min={9}
						max={32}
						unit="px"
						defaultValue={13}
						onChange={v => {
							setTermFont(v);
							setPref("musepi-gui-terminal-font", v);
						}}
					/>
				</div>
				<div className="gui-settings-field">
					<div className="gui-settings-field-label">{t("general.terminalFont")}</div>
					<div className="gui-settings-field-control">
						<GuiSelect
							className="gui-settings-select"
							value={termFontFamily}
							onChange={nv => {
								setTermFontFamily(nv);
								setPref(TERMINAL_FONT_KEY, nv);
								applyTerminalFont(nv);
							}}
							options={TERMINAL_FONT_OPTIONS.map(o => ({ value: o.id, label: o.label }))}
						/>
						<button
							type="button"
							className="gui-settings-reset"
							title={t("general.reset")}
							aria-label={t("general.reset")}
							disabled={termFontFamily === DEFAULT_TERMINAL_FONT.id}
							onClick={() => {
								setTermFontFamily(DEFAULT_TERMINAL_FONT.id);
								setPref(TERMINAL_FONT_KEY, DEFAULT_TERMINAL_FONT.id);
								applyTerminalFont(DEFAULT_TERMINAL_FONT.id);
							}}
						>
							<Icon name="restart" className="h-3.5 w-3.5" />
						</button>
					</div>
				</div>
				<div className="gui-settings-field">
					<div className="gui-settings-field-label">{t("settings.terminalPlacement")}</div>
					<GuiSelect
						className="gui-settings-select"
						value={terminalPlacement}
						onChange={nv => {
							const v = nv as "bottom" | "right";
							setTerminalPlacement(v);
							setPref("musepi-gui-terminal-placement", v);
							window.dispatchEvent(new CustomEvent("musepi-gui-terminal-placement-changed", { detail: v }));
						}}
						options={[
							{ value: "bottom", label: t("settings.terminalPlacementBottom") },
							{ value: "right", label: t("settings.terminalPlacementRight") },
						]}
					/>
				</div>
			</div>

			{/* ── 代码预览 — light/dark preview cards; the active main
			 * theme's card carries the "settings.currentlyActive" tag. ── */}
			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("settings.codePreview")}</div>
				<div className="gui-settings-section-desc">{t("settings.codePreviewDescription")}</div>
				<div className="grid grid-cols-2 gap-3">
					<CodePreviewCard
						title={t("settings.lightPreview")}
						theme={lightTheme}
						active={resolved === "light"}
						scheme="light"
					/>
					<CodePreviewCard
						title={t("settings.darkPreview")}
						theme={darkTheme}
						active={resolved === "dark"}
						scheme="dark"
					/>
				</div>
			</div>

			{/* ── 终端行为 — the daemon schema's appearance leftovers (Theme /
			 * Composer / Status Line / Display groups): TUI-only rows are
			 * split into the collapsed 仅终端 block by SchemaSettings, so
			 * desktop-irrelevant options (Resize Scrollback, Mermaid, …)
			 * never mix with the desktop behavior above. ── */}
			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("terminal behavior")}</div>
				<div className="gui-settings-section-desc">
					{t("Affects the terminal (TUI) interface only; desktop settings live above")}
				</div>
				<SchemaTabSection rpc={rpc ?? null} tabs={["appearance"]} excludeGroups={["Images", "Goal Display"]} />
			</div>
			{/* Chat display settings (previously the 聊天设置 tab): transcript
			 * rendering prefs are appearance — merged into one 外观 page. */}
			<ChatSection />
			{/* Declared child seat (dsh `children`): the scrollbar skin card is
			 * rendered by this page, its declaring parent — the settings shell
			 * no longer tail-renders `settings.item.<page>.*` behind the page. */}
			<SlotComponentHost rpc={rpc ?? null} slot="settings.item.appearance.rail" />
		</>
	);
}

/** Keep built-in preset constants referenced cleanly (reused by tests & pickers). */
const _BUILTIN_PRESET_COUNT = LIGHT_THEME_PRESETS.length + DARK_THEME_PRESETS.length + UNIFIED_THEME_PRESETS.length;
void _BUILTIN_PRESET_COUNT;

function ThemePresetCard({
	item,
	active,
	label,
	onSelect,
}: {
	item: ThemeCatalogItem;
	active: boolean;
	label: string;
	onSelect: (id: string) => void;
}): ReactNode {
	const ref = useRef<HTMLButtonElement | null>(null);
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		return attachMagneticSheen(el, { strengthPx: 2.5 });
	}, []);
	return (
		<button
			ref={ref}
			type="button"
			role="radio"
			aria-checked={active}
			className={`gui-theme-card gui-edge-glow${active ? " gui-theme-card--active" : ""}`}
			title={item.description ?? label}
			onClick={() => onSelect(item.id)}
		>
			<span className="gui-theme-card-swatches" aria-hidden="true">
				<span style={{ background: item.swatches.bg }} />
				<span style={{ background: item.swatches.card }} />
				<span style={{ background: item.swatches.accent }} />
				<span style={{ background: item.swatches.fg }} />
			</span>
			<span className="gui-theme-card-label">
				<span className="gui-theme-card-name">{label}</span>
				<span className="gui-theme-card-badges">
					{item.hasWallpapers && <span className="gui-theme-card-dot" title={t("settings.themeHasWallpaper")} />}
					{active && <Check size={12} className="gui-theme-card-check" aria-hidden="true" />}
				</span>
			</span>
		</button>
	);
}

function ThemeCardGrid({
	label,
	items,
	selectedId,
	onSelect,
	formatLabel,
}: {
	label: string;
	items: readonly ThemeCatalogItem[];
	selectedId: string;
	onSelect: (id: string) => void;
	formatLabel: (item: ThemeCatalogItem) => string;
}): ReactNode {
	const builtins = items.filter(item => item.source === "builtin");
	const plugins = items.filter(item => item.source !== "builtin");
	const renderCards = (group: readonly ThemeCatalogItem[]) => (
		<div className="gui-theme-card-grid" role="radiogroup" aria-label={label}>
			{group.map(item => (
				<ThemePresetCard
					key={item.id}
					item={item}
					active={selectedId === item.id}
					label={formatLabel(item)}
					onSelect={onSelect}
				/>
			))}
		</div>
	);
	return (
		<div className="gui-theme-card-groups">
			<div className="gui-theme-card-group-label">{t("settings.themeGroupBuiltin")}</div>
			{renderCards(builtins)}
			{plugins.length > 0 && (
				<>
					<div className="gui-theme-card-group-label">{t("settings.themeGroupPlugin")}</div>
					{renderCards(plugins)}
				</>
			)}
		</div>
	);
}

/** Code-preview card: the selected theme's real colors + syntax palette over a
 *  sample snippet; the card matching the active main scheme gets the tag. */
const PREVIEW_SNIPPET = ["const greet = (name: string) => {", "  return `hello, ${name}!`;", "};"].join("\n");

/** Cache keyed by scheme + resolved theme/code palette signature. */
const previewHighlightCache = new Map<string, string | null>();

export function CodePreviewCard({
	title,
	theme,
	active,
	scheme,
}: {
	title: string;
	theme: CodeTheme;
	active: boolean;
	scheme: "light" | "dark";
}): ReactNode {
	const { lightThemeId, darkThemeId, unifiedMode, unifiedThemeId } = useUiThemePreferences();
	const themeCatalog = useThemeCatalog();
	const activeThemeKey = unifiedMode ? unifiedThemeId : scheme === "light" ? lightThemeId : darkThemeId;
	const surface = resolveCodeThemeSurface(scheme, theme.id);
	const palette = resolveCodeTokenPalette(scheme, theme.id);
	const cacheKey = `${scheme}:${activeThemeKey}:${theme.id}:${Object.values(palette).join("|")}:${themeCatalog.pluginThemes.length}`;
	const [html, setHtml] = useState<string | null>(() => previewHighlightCache.get(cacheKey) ?? null);
	useEffect(() => {
		const cached = previewHighlightCache.get(cacheKey);
		if (cached !== undefined) {
			setHtml(cached);
			return;
		}
		let alive = true;
		void nativeHighlight(PREVIEW_SNIPPET, "typescript", scheme, palette).then(out => {
			if (!alive) return;
			const next = out ? highlightToCodeHtml(out) : null;
			previewHighlightCache.set(cacheKey, next);
			setHtml(next);
		});
		return () => {
			alive = false;
		};
	}, [cacheKey, scheme, palette]);
	// 横向边缘羽化:主题代码预览块横向滚动时左右羽化。
	const previewRef = useRef<HTMLPreElement | null>(null);
	useScrollShadow(previewRef);
	const themeLabel = theme.id === "theme" ? t("settings.codeThemeFollowTheme") : surface.label;
	return (
		<div className="gui-code-preview-card">
			<div className="gui-code-preview-head">
				<span className="text-[13px] font-medium">{title}</span>
				<span className="gui-settings-row-desc">{themeLabel}</span>
				{active && <span className="gui-code-preview-tag">{t("settings.currentlyActive")}</span>}
			</div>
			<pre ref={previewRef} className="gui-code-preview-body" style={{ background: surface.bg, color: surface.fg }}>
				{html !== null ? (
					<code dangerouslySetInnerHTML={{ __html: html }} />
				) : (
					<span className="tr-code-line">{PREVIEW_SNIPPET}</span>
				)}
			</pre>
		</div>
	);
}
