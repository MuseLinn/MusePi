/**
 * First-launch onboarding overlay (settings footer 引导 entry + auto-open
 * on first run). Two-pane primer built on real `@musepi/client-ui-primitives`
 * and `@musepi/client-core` components (`Button`, `Segmented`, `Switch`,
 * `GuiSelect`, `SpotlightCard`, `VoiceOrb`, `CompanionArt`):
 * - Left pane holds interactive step controls with a morphing step icon.
 * - Right pane renders a focused, complete real-UI slice for the active step
 *   with pointer-tracking spotlight glow (never a cramped miniature window).
 *
 * Completing stores `musepi-gui-onboarding-done` so it never auto-opens
 * again; the settings footer button reopens it on demand.
 */

import {
	type ActiveUiThemeId,
	isTopModal,
	playConfetti,
	type RpcClient,
	Segmented,
	type SegmentedOption,
	setLocale,
	SpotlightCard,
	t,
	type ThemeCatalogItem,
	type ThemePreference,
	type TranslationKey,
	type UiThemeId,
	useAccentPreference,
	useLocale,
	useModalFocus,
	useThemeCatalog,
	useThemePreference,
	useUiThemePreferences,
} from "@musepi/client-core";
import {
	readSmoothCaretEnabled,
	setSmoothCaretEnabled,
} from "@musepi/client-core/src/components/composer/composer-smooth-caret";
import { ModelBrandIcon } from "@musepi/client-core/src/components/model-brand-icon";
import { type CompanionArtDescriptor, companionArtForId, companionArtId } from "@musepi/client-core/src/lib/companion";
import { PET_CHANGED_EVENT } from "@musepi/client-core/src/lib/companion-events";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import {
	applyInterfaceLayoutToDocument,
	type InterfaceLayout,
	readInterfaceLayout,
} from "@musepi/client-core/src/lib/interface-layout";
import { ensureDeferredDesktopCss } from "@musepi/client-core/src/lib/lazy-css";
import { DONE_KEY, onboardingPending } from "@musepi/client-core/src/lib/onboarding";
import { usePrompt } from "@musepi/client-core/src/lib/prompt-dialog";
import { reportRequestFailure } from "@musepi/client-core/src/lib/report-request-failure";
import { addProviderModels, logoutProvider } from "@musepi/client-core/src/lib/rpc-commands";
import { resolveThemePresetLabel, THEME_PRESET_LABEL } from "@musepi/client-core/src/lib/theme-preset-labels";
import {
	readWelcomeStatsMode,
	setWelcomeStatsMode,
	type WelcomeStatsMode,
} from "@musepi/client-core/src/lib/usage-insights";
import { usePointerLight } from "@musepi/client-core/src/lib/use-pointer-light";
import { useProviderLogin } from "@musepi/client-core/src/lib/use-provider-catalog";
import { useTwoPhaseEnter } from "@musepi/client-core/src/lib/use-two-phase-enter";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { ColorPickerPanel } from "@musepi/client-ui-composer/src/composer/ColorPicker";
import { CompanionArt, useCompanionDecor } from "@musepi/client-ui-composer/src/composer/CompanionArt";
import {
	type CustomProviderDraft,
	CustomProviderForm,
	type CustomProviderPayload,
	emptyCustomProviderDraft,
} from "@musepi/client-ui-composer/src/composer/CustomProviderForm";
import { DeviceCode } from "@musepi/client-ui-composer/src/composer/DeviceCode";
import { InterfaceLayoutPicker } from "@musepi/client-ui-composer/src/composer/InterfaceLayoutPicker";
import {
	OnboardingVoiceSetup,
	voiceOrbPhaseForMode,
	type VoiceShowcaseMode,
} from "@musepi/client-ui-composer/src/composer/OnboardingVoiceSetup";
import { PersonalizeSetup } from "@musepi/client-ui-composer/src/composer/PersonalizeSetup";
import { VoiceOrb } from "@musepi/client-ui-composer/src/composer/VoiceOrb";
import {
	Button,
	getFloatingMenuOpen,
	GuiSelect,
	Icon,
	Reveal,
	useFloatingMenu,
	useGuiModalOpen,
} from "@musepi/client-ui-primitives";
import { FadeScroll, MenuPopup, useBackdropDismiss } from "@musepi/client-ui-primitives/client";
import { Switch } from "@musepi/client-ui-settings-form";
import { KeyRound, Languages, Layers, Mic, Sparkles } from "lucide";
import {
	AtSign as AtSignIcon,
	BookOpen as BookOpenIcon,
	Check as CheckIcon,
	Cpu as CpuIcon,
	GitBranch as GitBranchIcon,
	Languages as LanguagesIcon,
	LayoutGrid as LayoutGridIcon,
	Lock as LockIcon,
	Mic as MicIcon,
	Monitor as MonitorIcon,
	Moon as MoonIcon,
	Palette as PaletteIcon,
	ShieldCheck as ShieldCheckIcon,
	Smartphone as SmartphoneIcon,
	Sun as SunIcon,
	UserRound as UserRoundIcon,
	Volume2 as Volume2Icon,
} from "lucide-react";
import { MorphIcon } from "morphicons/react";
import type { ComponentType, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ImportSessionsSetup } from "./ImportSessionsSetup";
import type { SlotHostProps } from "./SessionComposer";

/** Exit animation duration (mirrors gui-obo-card-out). */
const ONBOARDING_EXIT_MS = 180;

let onboardingStylesLoaded = false;

/**
 * Packaged desktop builds strip `gui-layout-onboarding.css` out of the
 * cold-boot `index.html` stylesheet and emit `dist/onboarding/onboarding.css`.
 * Inject it once when the overlay actually opens; Vite dev (`port === "5173"`)
 * and gui-probe keep the sheet inline via `gui.css`.
 */
function ensureOnboardingStyles(): void {
	ensureDeferredDesktopCss();
	if (onboardingStylesLoaded || typeof document === "undefined" || typeof window === "undefined") return;
	if (window.location?.port === "5173") {
		onboardingStylesLoaded = true;
		return;
	}
	const href = "./onboarding/onboarding.css";
	let resolvedHref = href;
	try {
		if (window.location?.href) resolvedHref = new URL("onboarding/onboarding.css", window.location.href).href;
	} catch {
		// Happy-DOM / opaque origin fallback: compare the relative href directly.
	}
	const existing = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')).some(
		link => link.getAttribute("href") === href || link.href === resolvedHref,
	);
	if (!existing && document.head) {
		const link = document.createElement("link");
		link.rel = "stylesheet";
		link.href = href;
		link.dataset.musepiOnboardingCss = "1";
		document.head.appendChild(link);
	}
	onboardingStylesLoaded = true;
}

const STEPS = [
	{ icon: Languages, key: "settings.onboardingStep1" },
	{ icon: KeyRound, key: "settings.onboardingStep6" },
	{ icon: Layers, key: "settings.onboardingStep3" },
	{ icon: Mic, key: "settings.onboardingStepVoice" },
	{ icon: Sparkles, key: "onboarding done" },
] as const;

/** Provider setup step (0-based index into STEPS — the one rendering
 *  `<ProviderSetup>`). The welcome recovery card jumps here via the
 *  `musepi-open-onboarding` event's `detail.step`. */
export const ONBOARDING_PROVIDER_STEP = 1;

/** Per-step title — each page carries its own heading, not "Welcome". */
const STEP_TITLES: Record<(typeof STEPS)[number]["key"], TranslationKey> = {
	"settings.onboardingStep1": "settings.onboardingTitleMain1",
	"settings.onboardingStep6": "settings.onboardingTitle6",
	"settings.onboardingStep3": "settings.onboardingTitle3",
	"settings.onboardingStepVoice": "settings.onboardingTitleVoice",
	"onboarding done": "settings.onboardingTitleDone",
};

/** Per-step body copy. */
const STEP_BODIES: Record<(typeof STEPS)[number]["key"], TranslationKey> = {
	"settings.onboardingStep1": "settings.onboardingStepMain1",
	"settings.onboardingStep6": "settings.onboardingStep6",
	"settings.onboardingStep3": "settings.onboardingStep3",
	"settings.onboardingStepVoice": "settings.onboardingStepVoice",
	"onboarding done": "settings.onboardingStepDone",
};

/** Wire shapes from daemon providers.list (SettingsView parity). */
interface BuiltinProviderInfo {
	id: string;
	name: string;
	loggedIn: boolean;
	available: boolean;
	loginKind?: "oauth" | "api-key";
}
interface ApiProviderInfo {
	id: string;
	name: string;
	configured?: boolean;
}

/** One stored credential row (providers.credentials — settings provider-card
 *  parity for multi-account logout). */
interface CredentialInfo {
	id: number;
	accountLabel: string;
	note?: string | null;
}

const ONBOARDING_PILLARS = [
	{
		id: "voice",
		icon: MicIcon,
		titleKey: "settings.onboardingPillarVoiceTitle",
		descKey: "settings.onboardingPillarVoiceDesc",
	},
	{
		id: "engines",
		icon: CpuIcon,
		titleKey: "settings.onboardingPillarEnginesTitle",
		descKey: "settings.onboardingPillarEnginesDesc",
	},
	{
		id: "split",
		icon: LayoutGridIcon,
		titleKey: "settings.onboardingPillarSplitTitle",
		descKey: "settings.onboardingPillarSplitDesc",
	},
	{
		id: "sync",
		icon: SmartphoneIcon,
		titleKey: "settings.onboardingPillarSyncTitle",
		descKey: "settings.onboardingPillarSyncDesc",
	},
] as const;

function humanizeThemeId(id: string): string {
	if (id.startsWith("pair:")) return id.slice("pair:".length);
	const lastColon = id.lastIndexOf(":");
	if (lastColon >= 0 && lastColon < id.length - 1) return id.slice(lastColon + 1);
	return id;
}

function formatThemeCatalogLabel(item: Pick<ThemeCatalogItem, "id" | "label">): string {
	return THEME_PRESET_LABEL[item.id as UiThemeId]
		? t(THEME_PRESET_LABEL[item.id as UiThemeId])
		: resolveThemePresetLabel(item.id, t, item.label);
}

function themeSelectOptions(
	items: readonly ThemeCatalogItem[],
	activeId: string,
): Array<{ value: string; label: string }> {
	const options = items.map(item => ({
		value: item.id,
		label: formatThemeCatalogLabel(item),
	}));
	if (!options.some(option => option.value === activeId)) {
		options.push({
			value: activeId,
			label: resolveThemePresetLabel(activeId, t, humanizeThemeId(activeId)),
		});
	}
	return options;
}

function hasOpenFloatingMenu(): boolean {
	if (getFloatingMenuOpen()) return true;
	const openMenus = document.querySelectorAll('.gui-menu-popup, .gui-menu-pop, .gui-select-menu, [role="listbox"]');
	for (const el of openMenus) {
		if (!el.closest(".gui-menu-popup--closing")) return true;
	}
	return false;
}

const SHOWCASE_CAPTIONS: readonly TranslationKey[] = [
	"settings.onboardingShowcaseCaption0",
	"settings.onboardingShowcaseCaption1",
	"settings.onboardingShowcaseCaption2",
	"settings.onboardingShowcaseCaption3",
	"settings.onboardingShowcaseCaption4",
];

const FALLBACK_DEMO_PROVIDERS: readonly DemoProviderRow[] = [
	{ id: "anthropic", name: "Anthropic", kind: "configured" },
	{ id: "openai", name: "OpenAI", kind: "login" },
	{ id: "deepseek", name: "DeepSeek", kind: "import" },
];

type PreviewPet = CompanionArtDescriptor;

/** One provider row as the demo pane draws it — mirrors the real catalog
 *  (configured first) when connected. */
export interface DemoProviderRow {
	id: string;
	name: string;
	kind: "configured" | "login" | "import";
}

function updateSpotlightVars(e: ReactPointerEvent<HTMLElement>): void {
	const el = e.currentTarget;
	const rect = el.getBoundingClientRect();
	if (rect.width <= 0 || rect.height <= 0) return;
	el.style.setProperty("--spot-x", `${Math.round(e.clientX - rect.left)}px`);
	el.style.setProperty("--spot-y", `${Math.round(e.clientY - rect.top)}px`);
}

function resetSpotlightVars(e: ReactPointerEvent<HTMLElement>): void {
	e.currentTarget.style.removeProperty("--spot-x");
	e.currentTarget.style.removeProperty("--spot-y");
}

/**
 * Right-pane focused real-UI slice stage: renders ONLY the focused, complete
 * UI component slice for the active step (never a cramped miniature window),
 * tracked by live pointer spotlight (`--spot-x`/`--spot-y` + shared
 * `pointer-light-bus`).
 */
function StepDemo({
	stepIndex,
	showPersonalize,
	companionPlacement,
	interfaceLayout,
	welcomeStatsMode,
	smoothCaret,
	demoProviders,
	voiceMode,
	onFinish,
}: {
	stepIndex: number;
	showPersonalize: boolean;
	companionPlacement: "input" | "desktop";
	interfaceLayout: InterfaceLayout;
	welcomeStatsMode: WelcomeStatsMode;
	smoothCaret: boolean;
	demoProviders: DemoProviderRow[];
	voiceMode: VoiceShowcaseMode;
	onFinish(): void;
}): ReactNode {
	const stageRef = useRef<HTMLDivElement | null>(null);
	usePointerLight(stageRef, { glowSize: 280, nearDistance: 160, restingOpacity: 0 });

	const locale = useLocale();
	const { preference: themePreference, resolved: resolvedTheme } = useThemePreference();
	const { lightThemeId, darkThemeId, unifiedMode, unifiedThemeId } = useUiThemePreferences();
	const themeCatalog = useThemeCatalog();
	const { accent } = useAccentPreference();

	const [pet, setPet] = useState<PreviewPet>(() => companionArtForId(companionArtId()));
	const decor = useCompanionDecor();
	useEffect(() => {
		const on = (): void => setPet(companionArtForId(companionArtId()));
		window.addEventListener(PET_CHANGED_EVENT, on);
		return () => window.removeEventListener(PET_CHANGED_EVENT, on);
	}, []);

	const captionKey = SHOWCASE_CAPTIONS[stepIndex] ?? SHOWCASE_CAPTIONS[0];
	const providerRows = (demoProviders.length > 0 ? demoProviders : FALLBACK_DEMO_PROVIDERS).slice(0, 3);
	const orbPhase = voiceOrbPhaseForMode(voiceMode);

	// Live Step 0 appearance readout chips (always cleanly resolved, never raw pair:/plugin: ids).
	const activeLanguageLabel = locale.toLowerCase().startsWith("zh") ? "中文" : "English";
	const activeSchemeLabel =
		themePreference === "system"
			? `${t("settings.followSystem")} · ${resolvedTheme === "light" ? t("settings.light") : t("settings.dark")}`
			: themePreference === "light"
				? t("settings.light")
				: t("settings.dark");
	const SchemeIcon = themePreference === "system" ? MonitorIcon : resolvedTheme === "light" ? SunIcon : MoonIcon;
	const activeThemeId = unifiedMode ? unifiedThemeId : resolvedTheme === "light" ? lightThemeId : darkThemeId;
	const activeThemeList = unifiedMode
		? themeCatalog.unifiedPresets
		: resolvedTheme === "light"
			? themeCatalog.lightPresets
			: themeCatalog.darkPresets;
	const activeThemeItem = activeThemeList.find(item => item.id === activeThemeId);
	const activeThemeLabel = activeThemeItem
		? formatThemeCatalogLabel(activeThemeItem)
		: resolveThemePresetLabel(activeThemeId, t, humanizeThemeId(activeThemeId));
	const activeAccentOpt = ACCENT_OPTIONS.find(opt => opt.id === accent) ?? ACCENT_OPTIONS[0];
	const activeAccentLabel = t(activeAccentOpt.key);

	const voiceTranscript =
		voiceMode === "orb"
			? {
					primary: t("settings.onboardingVoiceDemoOrb"),
					secondary: t("settings.onboardingVoiceDemoOrbStatus"),
				}
			: voiceMode === "read-aloud"
				? {
						primary: t("settings.onboardingVoiceDemoReadAloud"),
						secondary: t("settings.onboardingVoiceDemoReadAloudStatus"),
					}
				: {
						primary: t("settings.onboardingVoiceDemoCaption"),
						secondary: t("settings.onboardingVoiceDemoReply"),
					};

	return (
		<div className="gui-obo-demo">
			<div
				ref={stageRef}
				className="gui-obo-showcase-stage gui-obo-stage-frame gui-edge-glow"
				data-showcase-step={stepIndex}
				onPointerMove={updateSpotlightVars}
				onPointerLeave={resetSpotlightVars}
			>
				<div className="gui-obo-stage-head">
					<span className="gui-obo-showcase-index">
						{String(stepIndex + 1).padStart(2, "0")} / {String(STEPS.length).padStart(2, "0")}
					</span>
					<span className="gui-obo-stage-caption">{t(captionKey)}</span>
				</div>

				<div className="gui-obo-slice-viewport" key={`slice-${showPersonalize ? "pet" : stepIndex}`}>
					{/* Step 0: Live Language + Light/Dark Theme + Palette + Accent preview */}
					{stepIndex === 0 && (
						<div
							className="gui-obo-slice-stack"
							data-slice="appearance-live"
							data-preview-scheme={resolvedTheme}
							data-preview-accent={accent}
						>
							<SpotlightCard
								className="gui-obo-slice-card gui-obo-chat-slice gui-obo-appearance-preview-card"
								glowSize={240}
								restingOpacity={0}
							>
								<div className="gui-obo-slice-row-head">
									<span className="gui-obo-slice-tag">
										<PaletteIcon size={12} />
										<span>{t("settings.onboardingAppearancePreviewGreeting")}</span>
									</span>
									<span className="gui-obo-window-posture">
										<SchemeIcon size={11} />
										{activeSchemeLabel}
									</span>
								</div>
								<div className="gui-obo-chat-user-bubble">{t("settings.onboardingAppearancePreviewUser")}</div>
								<div className="gui-obo-chat-assistant-row">
									<AgentAvatar size={24} />
									<div className="gui-obo-chat-assistant-body">
										<p className="gui-obo-chat-reply">{t("settings.onboardingAppearancePreviewAssistant")}</p>
										<div className="gui-obo-appearance-sample-row">
											<span className="gui-obo-appearance-accent-pill">
												<span className="gui-obo-appearance-chip-dot" aria-hidden="true" />
												{t("settings.onboardingAppearancePreviewSampleTag")}
											</span>
											<span className="gui-obo-slice-meta">{activeThemeLabel}</span>
										</div>
									</div>
								</div>
							</SpotlightCard>

							<SpotlightCard
								className="gui-obo-slice-card gui-obo-appearance-meta-card"
								glowSize={220}
								restingOpacity={0}
							>
								<div className="gui-obo-appearance-chips">
									<span className="gui-obo-slice-pill" data-preview-chip="language">
										<LanguagesIcon size={11} />
										{activeLanguageLabel}
									</span>
									<span className="gui-obo-slice-pill" data-preview-chip="scheme">
										<SchemeIcon size={11} />
										{activeSchemeLabel}
									</span>
									<span className="gui-obo-slice-pill" data-preview-chip="palette">
										<PaletteIcon size={11} />
										{activeThemeLabel}
									</span>
									<span className="gui-obo-slice-pill" data-preview-chip="accent">
										<span className="gui-obo-appearance-chip-dot" aria-hidden="true" />
										{activeAccentLabel}
									</span>
								</div>
							</SpotlightCard>
						</div>
					)}

					{/* Step 1: Focused provider credential card + vault lock badge slice */}
					{stepIndex === 1 && (
						<div className="gui-obo-slice-stack" data-slice="providers-vault">
							<SpotlightCard className="gui-obo-slice-card" glowSize={240} restingOpacity={0}>
								<div className="gui-obo-slice-row-head">
									<span className="gui-obo-slice-tag">
										<Icon name="key" className="h-3.5 w-3.5" />
										<span>{t("settings.onboardingBuiltin")}</span>
									</span>
									<span className="gui-obo-slice-meta">{providerRows.length}</span>
								</div>
								<div className="gui-obo-provider-slice-list">
									{providerRows.map(row => (
										<div key={row.id} className="gui-obo-provider-slice-row">
											<span className="gui-obo-provider-logo" aria-hidden="true">
												<ModelBrandIcon provider={row.id} modelId="" size={16} />
											</span>
											<span className="gui-obo-provider-name">{row.name}</span>
											{row.kind === "configured" ? (
												<span className="gui-obo-provider-status">
													<CheckIcon size={12} />
													{t("settings.configured")}
												</span>
											) : (
												<span className="gui-obo-demo-login">
													{row.kind === "login" ? t("settings.login") : t("general.importApiKey")}
												</span>
											)}
										</div>
									))}
								</div>
								<p className="gui-obo-slice-hint">{t("settings.onboardingSliceProviderHint")}</p>
							</SpotlightCard>

							<SpotlightCard
								className="gui-obo-slice-card gui-obo-vault-slice"
								glowSize={200}
								restingOpacity={0}
							>
								<span className="gui-obo-vault-icon" aria-hidden="true">
									<LockIcon size={15} />
								</span>
								<div className="min-w-0 flex-1">
									<div className="gui-obo-vault-title">{t("settings.onboardingShowcaseVault")}</div>
									<div className="gui-obo-vault-desc">{t("settings.onboardingSliceVaultDesc")}</div>
								</div>
								<span className="gui-obo-vault-badge">
									<ShieldCheckIcon size={12} />
								</span>
							</SpotlightCard>
						</div>
					)}

					{/* Step 2: Live Knowledge Work vs Software Engineering preview */}
					{stepIndex === 2 &&
						(interfaceLayout === "knowledge" ? (
							<div
								className="gui-obo-slice-stack"
								data-slice="workbench-knowledge"
								data-layout-preview="knowledge"
							>
								<SpotlightCard
									className="gui-obo-slice-card gui-obo-knowledge-card"
									glowSize={230}
									restingOpacity={0}
								>
									<div className="gui-obo-split-header-slice">
										<span className="gui-obo-slice-tag">
											<BookOpenIcon size={12} />
											<span>{t("settings.onboardingKnowledgeTitle")}</span>
										</span>
										<span className="gui-obo-window-posture">{t("settings.onboardingKnowledgeBadge")}</span>
									</div>
									<div className="gui-obo-knowledge-prompt">{t("settings.onboardingKnowledgePrompt")}</div>
									<div className="gui-obo-knowledge-reader">
										<p className="gui-obo-chat-reply">{t("settings.onboardingKnowledgeSummary")}</p>
									</div>
									<div className="gui-obo-pref-meta-row" data-smooth-caret={smoothCaret ? "on" : "off"}>
										<span
											className={`gui-obo-caret-indicator${smoothCaret ? " gui-obo-caret-indicator--smooth" : ""}`}
											aria-hidden="true"
										/>
										<span className="gui-obo-slice-meta">
											{smoothCaret
												? t("settings.onboardingSummaryCaretOn")
												: t("settings.onboardingSummaryCaretOff")}
										</span>
									</div>
								</SpotlightCard>

								<SpotlightCard
									className="gui-obo-slice-card gui-obo-knowledge-stats"
									data-stats-preview={welcomeStatsMode}
									glowSize={220}
									restingOpacity={0}
								>
									<div className="gui-obo-slice-row-head">
										<span className="gui-obo-slice-tag">
											<BookOpenIcon size={12} />
											<span>{t("settings.onboardingWelcomeStats")}</span>
										</span>
										<span className="gui-obo-slice-meta">
											{welcomeStatsMode === "hidden"
												? t("settings.onboardingWelcomeStatsHidden")
												: welcomeStatsMode === "expanded"
													? t("settings.onboardingWelcomeStatsExpanded")
													: t("settings.onboardingWelcomeStatsCompact")}
										</span>
									</div>
									<p className="gui-obo-slice-hint">
										{welcomeStatsMode === "hidden"
											? t("settings.onboardingKnowledgeQuietCanvas")
											: welcomeStatsMode === "expanded"
												? t("settings.onboardingKnowledgeStatsExpanded")
												: t("settings.onboardingKnowledgeStatsCompact")}
									</p>
								</SpotlightCard>
							</div>
						) : (
							<div
								className="gui-obo-slice-stack"
								data-slice="workbench-swarm"
								data-layout-preview="engineering"
							>
								<SpotlightCard className="gui-obo-slice-card" glowSize={230} restingOpacity={0}>
									<div className="gui-obo-split-header-slice">
										<div
											className="gui-obo-breadcrumb"
											data-breadcrumb-preview="1"
											aria-label="MusePi / auth-refactor"
										>
											<span className="gui-obo-breadcrumb-project">MusePi</span>
											<span className="gui-obo-breadcrumb-sep" aria-hidden="true">
												/
											</span>
											<span className="gui-obo-breadcrumb-session">auth-refactor</span>
										</div>
										<div className="gui-obo-dock-tabs">
											<span className="gui-obo-dock-tab gui-obo-dock-tab--active">
												{t("settings.onboardingStageDockDiff")}
											</span>
											<span className="gui-obo-dock-tab">{t("settings.onboardingStageDockFiles")}</span>
											<span className="gui-obo-dock-tab">{t("settings.onboardingStageDockTerm")}</span>
										</div>
									</div>
									<div className="gui-obo-split-mention-bar">
										<span className="gui-obo-mention-chip">
											<AtSignIcon size={10} />
											auth.ts
										</span>
										<span className="gui-obo-slice-meta">{t("settings.onboardingWorkbenchSplit")}</span>
									</div>
									<div
										className="gui-obo-pref-meta-row"
										data-stats-preview={welcomeStatsMode}
										data-smooth-caret={smoothCaret ? "on" : "off"}
									>
										<span className="gui-obo-slice-meta">
											{welcomeStatsMode === "hidden"
												? t("settings.onboardingSummaryStatsOff")
												: welcomeStatsMode === "expanded"
													? t("settings.onboardingSummaryStatsExpanded")
													: t("settings.onboardingSummaryStatsCompact")}
										</span>
										<span className="gui-obo-slice-meta">·</span>
										<span className="gui-obo-slice-meta">
											{smoothCaret
												? t("settings.onboardingSummaryCaretOn")
												: t("settings.onboardingSummaryCaretOff")}
										</span>
									</div>
								</SpotlightCard>

								<SpotlightCard
									className="gui-obo-slice-card gui-obo-swarm-slice"
									glowSize={240}
									restingOpacity={0}
								>
									<div className="gui-obo-slice-row-head">
										<span className="gui-obo-slice-tag">
											<GitBranchIcon size={12} />
											<span>{t("settings.onboardingStageSwarmLead")}</span>
										</span>
										<span className="gui-obo-swarm-status">
											<i aria-hidden="true" />
											{t("settings.onboardingSliceSwarmActive")}
										</span>
									</div>
									<div className="gui-obo-swarm-rail">
										<span className="gui-obo-swarm-node gui-obo-swarm-node--lead">
											{t("settings.onboardingStageSwarmLead")}
										</span>
										<span className="gui-obo-swarm-link" />
										<span className="gui-obo-swarm-node">{t("settings.onboardingStageSwarmWorkerA")}</span>
										<span className="gui-obo-swarm-node">{t("settings.onboardingStageSwarmWorkerB")}</span>
										<span className="gui-obo-swarm-node">{t("settings.onboardingStageSwarmVerify")}</span>
									</div>
								</SpotlightCard>
							</div>
						))}

					{/* Step 3: Real Voice Orb + truthful dictation / orb / read-aloud slice */}
					{stepIndex === 3 && (
						<div className="gui-obo-slice-stack" data-slice="voice-orb" data-voice-mode={voiceMode}>
							<SpotlightCard
								className="gui-obo-slice-card gui-obo-voice-slice"
								glowSize={260}
								restingOpacity={0}
							>
								<div className="gui-obo-voice-slice-orb">
									<VoiceOrb phase={orbPhase} size={78} />
								</div>
								<div className="gui-obo-voice-preview-wave gui-obo-voice-slice-wave" aria-hidden="true">
									{Array.from({ length: 7 }, (_, index) => (
										<i key={index} />
									))}
								</div>
								<div className="gui-obo-voice-slice-transcript">
									<span className="gui-obo-voice-caption">{voiceTranscript.primary}</span>
									<span className="gui-obo-voice-caption gui-obo-voice-caption--reply">
										{voiceTranscript.secondary}
									</span>
								</div>
								<div className="gui-obo-voice-slice-pills">
									<span className="gui-obo-slice-pill">
										<MicIcon size={11} />
										{t("settings.onboardingShowcaseOnDevice")}
									</span>
									<span className="gui-obo-slice-pill">
										<UserRoundIcon size={11} />
										{t("settings.onboardingShowcaseVoiceprint")}
									</span>
									<span className="gui-obo-slice-pill">
										<Volume2Icon size={11} />
										{t("settings.onboardingShowcaseReadAloud")}
									</span>
								</div>
							</SpotlightCard>
						</div>
					)}

					{/* Step 4: Live Personalize pet slice OR focused pointer-spotlight launchpad action cards */}
					{stepIndex === 4 &&
						(showPersonalize ? (
							<SpotlightCard className="gui-obo-slice-card gui-obo-pet-slice" glowSize={240} restingOpacity={0}>
								{companionPlacement === "desktop" ? (
									<div className="gui-obo-pers-desktop" role="img" aria-label={t("settings.petModeDesktop")}>
										<div className="gui-obo-pers-desktop-bubble" aria-hidden="true">
											<span className="gui-obo-pers-desktop-title">
												{t("settings.petBubbleKindCompleted")}
											</span>
											<span className="gui-obo-pers-desktop-status">
												{t("settings.petBubblesCount", { count: 1 })}
											</span>
										</div>
										<div className="gui-obo-pers-desktop-pet" aria-hidden="true">
											<CompanionArt
												mood="rest"
												art={pet}
												size={52}
												scale={0.6}
												frozen
												gloss={decor.gloss}
												accessory={decor.accessory}
												body={decor.body}
												bead={decor.bead}
												beadSize={decor.beadSize}
											/>
										</div>
									</div>
								) : (
									<div className="gui-obo-pet-inline-preview">
										<div className="gui-obo-chat-assistant-row">
											<AgentAvatar size={22} />
											<div className="gui-obo-chat-reply">{t("settings.onboardingSliceReply")}</div>
										</div>
										<div className="gui-obo-pet-composer-bar">
											<span className="gui-obo-slice-meta">{t("settings.onboardingLaunchActionChat")}</span>
											<CompanionArt
												mood="rest"
												art={pet}
												size={22}
												frozen
												gloss={decor.gloss}
												accessory={decor.accessory}
												body={decor.body}
												bead={decor.bead}
												beadSize={decor.beadSize}
											/>
										</div>
									</div>
								)}
							</SpotlightCard>
						) : (
							<div className="gui-obo-slice-stack" data-slice="ready-launchpad">
								<div className="gui-obo-launchpad-stage-grid">
									{ONBOARDING_PILLARS.map(pillar => {
										const PillarIcon = pillar.icon;
										return (
											<SpotlightCard
												key={pillar.id}
												className="gui-obo-slice-card gui-obo-stage-action-card"
												data-stage-action={pillar.id}
												glowSize={180}
												restingOpacity={0}
											>
												<span className="gui-obo-pillar-ico" aria-hidden="true">
													<PillarIcon size={14} />
												</span>
												<div className="gui-obo-stage-action-title">{t(pillar.titleKey)}</div>
												<div className="gui-obo-stage-action-desc">{t(pillar.descKey)}</div>
											</SpotlightCard>
										);
									})}
								</div>
								<SpotlightCard
									className="gui-obo-slice-card gui-obo-ready-cta-slice"
									glowSize={200}
									restingOpacity={0}
								>
									<span className="gui-obo-ready-cta-copy">{t("settings.onboardingSliceLaunchReady")}</span>
									<Button
										variant="primary"
										size="sm"
										trailingIcon="arrow-right"
										onClick={event => {
											tapFeedback();
											playConfetti(event.currentTarget, { count: 18, durationMs: 560 });
											onFinish();
										}}
									>
										{t("settings.onboardingLaunchActionChat")}
									</Button>
								</SpotlightCard>
							</div>
						))}
				</div>
			</div>
		</div>
	);
}

export type OnboardingRuntimeEngine = "musepi" | "dsh";

/**
 * Runtime engine switcher on the provider/engine onboarding step: lets the
 * user choose between MusePi's native in-process runtime and DeepSeek Harness
 * (`dsh --profile acp`), writing `runtime.defaultEngine` immediately.
 */
export function RuntimeEngineSetup({
	rpc,
	defaultEngine,
	dshDetected,
	onDefaultEngine,
}: {
	rpc: RpcClient | null;
	defaultEngine: OnboardingRuntimeEngine;
	dshDetected: boolean | null;
	onDefaultEngine(engine: OnboardingRuntimeEngine): void;
}): ReactNode {
	const options: SegmentedOption<OnboardingRuntimeEngine>[] = [
		{ value: "musepi", label: t("settings.onboardingRuntimeEngineMusePi") },
		{ value: "dsh", label: t("settings.onboardingRuntimeEngineDsh") },
	];
	return (
		<SpotlightCard
			className="gui-obo-toggle-row mt-2.5 flex-col items-stretch gap-2"
			glowSize={190}
			restingOpacity={0}
		>
			<div className="flex items-center justify-between gap-3">
				<div>
					<div className="text-[12.5px] font-medium">{t("settings.onboardingRuntimeEngine")}</div>
					<div className="text-[11.5px] text-[var(--color-text-muted)]">
						{t("settings.onboardingRuntimeEngineDesc")}
					</div>
				</div>
				<Segmented<OnboardingRuntimeEngine>
					className="gui-seg--compact shrink-0"
					ariaLabel={t("settings.onboardingRuntimeEngine")}
					value={defaultEngine}
					options={options}
					onChange={next => {
						tapFeedback();
						onDefaultEngine(next);
						if (rpc) {
							void rpc.request("settings.set", { key: "runtime.defaultEngine", value: next }).catch(() => {});
						}
					}}
				/>
			</div>
			{defaultEngine === "dsh" && dshDetected !== null && (
				<div className="text-[11.5px] text-[var(--color-text-muted)]">
					{dshDetected
						? t("settings.onboardingRuntimeEngineDshReady")
						: t("settings.onboardingRuntimeEngineDshMissing")}
				</div>
			)}
		</SpotlightCard>
	);
}

/**
 * Memory setup for the done step: one choice between the recommended on-device
 * pipeline and no memory, and an optional idle pass that stays off until the
 * person opts in.
 */
export function MemorySetup({
	rpc,
	memoryBackend,
	onMemoryBackend,
	idleEnqueue,
	onIdleEnqueue,
}: {
	rpc: RpcClient | null;
	memoryBackend: string;
	onMemoryBackend(backend: string): void;
	idleEnqueue: boolean;
	onIdleEnqueue(enabled: boolean): void;
}): ReactNode {
	const write = (key: string, value: unknown): void => {
		if (!rpc) return;
		void rpc.request("settings.set", { key, value }).catch(() => {});
	};
	const enabled = memoryBackend !== "off";
	return (
		<div className="flex flex-col gap-2">
			<SpotlightCard className="gui-obo-preference" glowSize={190} restingOpacity={0}>
				<div className="gui-obo-preference-copy">
					<div className="gui-obo-preference-label">
						<span>{t("settings.onboardingMemoryBackend")}</span>
						<span className="gui-obo-recommended">{t("settings.onboardingRecommended")}</span>
					</div>
					<div className="gui-obo-preference-description">{t("settings.onboardingMemoryBackendDescription")}</div>
				</div>
				<Switch
					checked={enabled}
					ariaLabel={t("settings.onboardingMemoryBackend")}
					onChange={next => {
						tapFeedback();
						const backend = next ? "local" : "off";
						onMemoryBackend(backend);
						write("memory.backend", backend);
					}}
				/>
			</SpotlightCard>
			<Reveal open={enabled}>
				<SpotlightCard className="gui-obo-preference" glowSize={190} restingOpacity={0}>
					<div className="gui-obo-preference-copy">
						<div className="gui-obo-preference-label">
							<span>{t("settings.onboardingMemoryIdle")}</span>
						</div>
						<div className="gui-obo-preference-description">{t("settings.onboardingMemoryIdleDescription")}</div>
					</div>
					<Switch
						checked={idleEnqueue}
						ariaLabel={t("settings.onboardingMemoryIdle")}
						onChange={next => {
							tapFeedback();
							onIdleEnqueue(next);
							write("memory.idleEnqueueEnabled", next);
						}}
					/>
				</SpotlightCard>
			</Reveal>
		</div>
	);
}

/** Step 1 — provider setup: builtin OAuth/API-key rows + custom
 *  OpenAI-compatible form with a live connection test. */
function ProviderSetup({
	rpc,
	onDemoRows,
}: {
	rpc: RpcClient | null;
	onDemoRows?(rows: DemoProviderRow[]): void;
}): ReactNode {
	const [tab, setTab] = useState<"builtin" | "custom">("builtin");
	const [builtins, setBuiltins] = useState<BuiltinProviderInfo[] | null>(null);
	const [apiProviders, setApiProviders] = useState<ApiProviderInfo[]>([]);
	const [customDraft] = useState(() => emptyCustomProviderDraft());
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [added, setAdded] = useState<{ name: string } | null>(null);
	const [testing, setTesting] = useState(false);
	const [testOk, setTestOk] = useState(false);
	const [promptValue, setPromptValue] = useState("");
	const [copied, setCopied] = useState(false);
	const [importTarget, setImportTarget] = useState<ApiProviderInfo | null>(null);
	const [importValue, setImportValue] = useState("");
	const [importBusy, setImportBusy] = useState(false);
	const [credsByProvider, setCredsByProvider] = useState<Record<string, CredentialInfo[]>>({});
	const [credsMenu, setCredsMenu] = useState<string | null>(null);
	const [providerQuery, setProviderQuery] = useState("");
	const credsAnchors = useRef(new Map<string, HTMLElement>());
	const { prompt } = usePrompt();

	useEffect(() => {
		if (!credsMenu) return;
		const onDown = (e: MouseEvent | KeyboardEvent): void => {
			if (e.type === "keydown" && (e as KeyboardEvent).key !== "Escape") return;
			const target = e.target as Node | null;
			if (target instanceof Node && (target as Element | null)?.closest?.("[data-header-menu]")) return;
			setCredsMenu(null);
		};
		document.addEventListener("mousedown", onDown);
		document.addEventListener("keydown", onDown);
		return () => {
			document.removeEventListener("mousedown", onDown);
			document.removeEventListener("keydown", onDown);
		};
	}, [credsMenu]);

	const loadProviders = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		try {
			const raw = (await rpc.request<unknown>("providers.list", {})) as
				BuiltinProviderInfo[] | { oauth?: BuiltinProviderInfo[]; api?: ApiProviderInfo[] } | null;
			let oauth: BuiltinProviderInfo[] = [];
			let api: ApiProviderInfo[] = [];
			if (Array.isArray(raw)) {
				oauth = raw;
			} else {
				oauth = Array.isArray(raw?.oauth) ? raw.oauth : [];
				api = Array.isArray(raw?.api) ? raw.api : [];
			}
			setBuiltins(oauth);
			setApiProviders(api);
			const ids = [...oauth.filter(p => p.loggedIn).map(p => p.id), ...api.filter(p => p.configured).map(p => p.id)];
			const entries = await Promise.all(
				ids.map(async id => {
					try {
						const creds = await rpc.request<CredentialInfo[]>("providers.credentials", { providerId: id });
						return [id, creds ?? []] as [string, CredentialInfo[]];
					} catch (err) {
						console.warn("[gui] providers.credentials failed", id, err);
						return [id, []] as [string, CredentialInfo[]];
					}
				}),
			);
			const next: Record<string, CredentialInfo[]> = {};
			for (const [id, list] of entries) next[id] = list;
			setCredsByProvider(next);
			window.dispatchEvent(new Event("musepi-gui-providers-changed"));
		} catch (err) {
			console.error("[gui] providers.list failed", err);
			setBuiltins([]);
		}
	}, [rpc]);

	useEffect(() => {
		void loadProviders();
	}, [loadProviders]);

	const {
		loginState,
		pendingLogins: loginPending,
		login: catalogLogin,
		submitLoginInput: catalogSubmitLoginInput,
		cancelLogin,
		dismissLogin,
	} = useProviderLogin({ rpc, onLoginSuccess: loadProviders });

	const login = async (providerId: string): Promise<void> => {
		if (!rpc) {
			setError(t("settings.notConnected"));
			return;
		}
		setError(null);
		await catalogLogin(providerId);
	};

	const submitLoginInput = async (): Promise<void> => {
		await catalogSubmitLoginInput(promptValue);
		setPromptValue("");
	};

	const logoutCredential = async (providerId: string, credentialId: number): Promise<void> => {
		if (!rpc) return;
		setCredsMenu(null);
		try {
			await logoutProvider(rpc, { providerId, credentialId });
			await loadProviders();
		} catch (err) {
			reportRequestFailure(t("settings.logout"), err);
		}
	};

	const logoutAll = async (providerId: string): Promise<void> => {
		if (!rpc) return;
		setCredsMenu(null);
		try {
			await logoutProvider(rpc, { providerId });
			await loadProviders();
		} catch (err) {
			reportRequestFailure(t("settings.logout"), err);
		}
	};

	const editCredentialNote = async (
		providerId: string,
		credentialId: number,
		current: string | null,
	): Promise<void> => {
		if (!rpc) return;
		const note = await prompt({ title: t("general.credentialNote"), defaultValue: current ?? "" });
		if (note === null) return;
		try {
			await rpc.request("providers.setCredentialNote", { providerId, credentialId, note });
			await loadProviders();
		} catch (err) {
			reportRequestFailure(t("general.credentialNote"), err);
		}
	};

	const importKey = async (): Promise<void> => {
		if (!rpc || !importTarget) return;
		if (!importValue.trim()) return;
		setImportBusy(true);
		setError(null);
		try {
			await rpc.request("providers.importApiKey", {
				providerId: importTarget.id,
				apiKey: importValue.trim(),
			});
			setImportTarget(null);
			setImportValue("");
			await loadProviders();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setImportBusy(false);
		}
	};

	const submit = async (provider: CustomProviderPayload): Promise<void> => {
		setError(null);
		if (!rpc) {
			setError(t("settings.notConnected"));
			return;
		}
		setBusy(true);
		try {
			await addProviderModels(rpc, provider);
			setAdded({ name: provider.label ?? provider.name });
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const testConnection = async (draft: CustomProviderDraft): Promise<void> => {
		setError(null);
		setTestOk(false);
		if (!rpc) {
			setError(t("settings.notConnected"));
			return;
		}
		const modelId = draft.models.find(model => model.id.trim())?.id.trim() ?? "";
		if (!draft.baseUrl.trim() || !modelId) {
			setError(t("settings.providerNameBase.info"));
			return;
		}
		if (!draft.apiKey.trim()) {
			setError(t("settings.apiKeyRequiredTest"));
			return;
		}
		setTesting(true);
		try {
			await rpc.request("providers.testConnection", {
				baseUrl: draft.baseUrl.trim(),
				apiKey: draft.apiKey.trim(),
				api: draft.api,
				modelId,
			});
			setTestOk(true);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setTesting(false);
		}
	};

	const importable = apiProviders.filter(p => !p.configured);
	const configuredApi = apiProviders.filter(p => p.configured);

	const renderCredsMenu = (id: string, onAddAnother: () => void): ReactNode => (
		<div className="relative shrink-0">
			<Button
				variant="danger"
				size="xs"
				trailingIcon="arrow-down-s"
				ref={el => {
					if (el) credsAnchors.current.set(id, el);
					else credsAnchors.current.delete(id);
				}}
				aria-expanded={credsMenu === id}
				onClick={() => setCredsMenu(menu => (menu === id ? null : id))}
			>
				{t("settings.logout")}
			</Button>
			<MenuPopup
				open={credsMenu === id}
				className="gui-creds-menu"
				anchor={credsAnchors.current.get(id) ?? null}
				portal
				align="right"
				onOpenChange={open => {
					if (!open && credsMenu === id) setCredsMenu(null);
				}}
			>
				<div className="gui-creds-menu-label">{t("general.accounts")}</div>
				{(credsByProvider[id] ?? []).map(c => (
					<div key={c.id} className="gui-creds-row">
						<div className="min-w-0 flex-1">
							<div className="truncate text-[13px] text-[var(--color-text)]">{c.accountLabel}</div>
							{c.note && <div className="truncate text-[12px] text-[var(--color-text-faint)]">{c.note}</div>}
						</div>
						<Button
							variant="ghost"
							size="icon"
							leadingIcon="pencil"
							title={t("general.editCredentialNote")}
							aria-label={t("general.editCredentialNote")}
							onClick={() => void editCredentialNote(id, c.id, c.note ?? null)}
						/>
						<Button
							variant="ghost"
							size="icon"
							leadingIcon="delete-bin"
							title={t("general.removeCredential")}
							aria-label={t("general.removeCredential")}
							onClick={() => void logoutCredential(id, c.id)}
						/>
					</div>
				))}
				<div className="gui-creds-menu-sep" />
				<button
					type="button"
					className="gui-view-opt"
					onClick={() => {
						setCredsMenu(null);
						onAddAnother();
					}}
				>
					<Icon name="add-circle" className="h-3.5 w-3.5" />
					<span className="min-w-0 flex-1">{t("general.addAnotherCredential")}</span>
				</button>
				<button type="button" className="gui-view-opt gui-view-opt--danger" onClick={() => void logoutAll(id)}>
					<span className="min-w-0 flex-1">{t("general.logoutAll")}</span>
				</button>
			</MenuPopup>
		</div>
	);

	const q = providerQuery.trim().toLowerCase();
	const matchQ = (name: string): boolean => !q || name.toLowerCase().includes(q);
	type OboRow = {
		id: string;
		name: string;
		kind: "login" | "import" | "configured";
		addAnother: () => void;
	};
	const oboRows: OboRow[] = (() => {
		const map = new Map<string, OboRow>();
		for (const p of builtins ?? []) {
			const oauth = p.loginKind !== "api-key";
			map.set(p.id, {
				id: p.id,
				name: p.name,
				kind: p.loggedIn ? "configured" : oauth ? "login" : "import",
				addAnother: oauth
					? () => void login(p.id)
					: () => {
							setError(null);
							setImportTarget(p);
						},
			});
		}
		for (const p of importable) {
			if (map.has(p.id)) continue;
			map.set(p.id, {
				id: p.id,
				name: p.name,
				kind: "import",
				addAnother: () => {
					setError(null);
					setImportTarget(p);
				},
			});
		}
		for (const p of configuredApi) {
			if (map.has(p.id)) continue;
			map.set(p.id, {
				id: p.id,
				name: p.name,
				kind: "configured",
				addAnother: () => {
					setError(null);
					setImportTarget(p);
				},
			});
		}
		return [...map.values()]
			.filter(p => matchQ(p.name))
			.sort(
				(a, b) =>
					Number(b.kind === "configured") - Number(a.kind === "configured") || a.name.localeCompare(b.name, "zh"),
			);
	})();

	const demoRowsRef = useRef("");
	useEffect(() => {
		if (!onDemoRows) return;
		const signature = oboRows.map(r => `${r.id}|${r.kind}`).join(",");
		if (signature === demoRowsRef.current) return;
		demoRowsRef.current = signature;
		onDemoRows(oboRows.map(r => ({ id: r.id, name: r.name, kind: r.kind })));
	}, [oboRows, onDemoRows]);

	if (added) {
		return (
			<div className="gui-obo-provider-added" role="status">
				<div className="gui-obo-provider-added-icon">
					<Icon name="check" className="h-5 w-5" />
				</div>
				<div className="gui-obo-provider-added-title">{t("settings.providerAdded")}</div>
				<div className="gui-obo-provider-added-body">{t("settings.providerAddedBody", { name: added.name })}</div>
			</div>
		);
	}

	return (
		<div className="gui-obo-provider-form">
			<Segmented
				ariaLabel={t("settings.onboardingProviderTabs")}
				value={tab}
				options={[
					{ value: "builtin", label: t("settings.onboardingBuiltin") },
					{ value: "custom", label: t("settings.onboardingCustom") },
				]}
				onChange={next => {
					tapFeedback();
					setTab(next);
				}}
			/>

			{tab === "builtin" ? (
				<div className="gui-obo-builtin">
					<div className="gui-obo-search">
						<Icon name="search" className="h-3.5 w-3.5" />
						<input
							className="gui-input"
							placeholder={t("settings.searchProviders2")}
							value={providerQuery}
							onChange={e => setProviderQuery(e.target.value)}
						/>
					</div>
					<div className="gui-obo-provider-scroll">
						{oboRows.map(p => (
							<div key={p.id} className="gui-obo-provider-row">
								<span className="gui-obo-provider-logo" aria-hidden="true">
									<ModelBrandIcon provider={p.id} modelId="" size={15} />
								</span>
								<span className="gui-obo-provider-name">{p.name}</span>
								{p.kind === "configured" ? (
									<div className="flex shrink-0 items-center gap-2">
										<span className="gui-obo-provider-status">
											<Icon name="check" className="h-3.5 w-3.5" />
											{t("settings.configured")}
										</span>
										{renderCredsMenu(p.id, p.addAnother)}
									</div>
								) : p.kind === "login" ? (
									<Button
										variant="secondary"
										size="xs"
										className="gui-obo-provider-login"
										disabled={loginPending.includes(p.id)}
										onClick={() => void login(p.id)}
									>
										{t("settings.login")}
									</Button>
								) : (
									<Button
										variant="secondary"
										size="xs"
										className="gui-obo-provider-login"
										onClick={p.addAnother}
									>
										{t("general.importApiKey")}
									</Button>
								)}
							</div>
						))}
						{oboRows.length === 0 && (
							<div className="gui-obo-provider-empty">
								{q ? t("settings.noMatchingProviders") : t("settings.noModelsAvailable")}
							</div>
						)}
					</div>
					{importTarget && (
						<div className="gui-obo-inline-edit">
							<input
								className="gui-input"
								placeholder="sk-…"
								type="password"
								value={importValue}
								onChange={e => setImportValue(e.target.value)}
								onKeyDown={e => {
									if (e.key === "Enter" && importValue.trim() && !importBusy) void importKey();
								}}
								autoFocus
							/>
							<div className="flex gap-2">
								<Button
									variant="primary"
									size="sm"
									disabled={importBusy || !importValue.trim()}
									onClick={() => void importKey()}
								>
									{importBusy ? `${t("settings.saving")}…` : t("general.importApiKey")}
								</Button>
								<Button variant="ghost" size="sm" onClick={() => setImportTarget(null)}>
									{t("settings.cancel")}
								</Button>
							</div>
						</div>
					)}
				</div>
			) : (
				<CustomProviderForm
					rpc={rpc}
					mode="create"
					initial={customDraft}
					busy={busy}
					error={error}
					submitLabel={t("settings.addProvider")}
					onSubmit={submit}
					renderActions={draft => (
						<>
							<Button
								variant="secondary"
								size="sm"
								className="gui-obo-test"
								disabled={testing || busy}
								onClick={() => void testConnection(draft)}
							>
								{testing ? `${t("settings.testing")}…` : t("settings.testConnection")}
							</Button>
							{testOk && (
								<span className="gui-obo-test-ok">
									<Icon name="check" className="h-3.5 w-3.5" />
									{t("settings.connectionOk")}
								</span>
							)}
						</>
					)}
				/>
			)}

			<Reveal open={Boolean(loginState)}>
				{loginState && (
					<div className="gui-obo-login" role="dialog">
						<div className="gui-obo-login-title">{t("settings.authorizeBrowser")}</div>
						{loginState.url && (
							<div className="gui-obo-login-row">
								<a href={loginState.url} target="_blank" rel="noreferrer" className="gui-obo-login-url">
									{loginState.url}
								</a>
								<Button
									variant="ghost"
									size="xs"
									className="gui-obo-login-copy"
									onClick={() => {
										void navigator.clipboard.writeText(loginState.url ?? "").catch(() => {});
										setCopied(true);
										window.setTimeout(() => setCopied(false), 1500);
									}}
								>
									{copied ? t("settings.linkCopied") : t("settings.copyLink")}
								</Button>
							</div>
						)}
						{loginState.userCode && (
							<div className="gui-obo-login-row">
								<DeviceCode code={loginState.userCode} />
							</div>
						)}
						{!loginState.waitingInput && !loginState.url && (
							<div className="gui-github-flow-waiting">
								<span className="gui-flow-spinner" aria-hidden="true" />
								{t("transcript.waitingLogin")}
							</div>
						)}
						{loginState.instructions && <div className="gui-obo-login-msg">{loginState.instructions}</div>}
						{loginState.message && <div className="gui-obo-login-msg">{loginState.message}</div>}
						{loginState.waitingInput ? (
							<>
								<input
									className="gui-input"
									placeholder={t("settings.pasteVerificationCode")}
									value={promptValue}
									onChange={e => setPromptValue(e.target.value)}
									onKeyDown={e => {
										if (e.key === "Enter" && promptValue.trim()) void submitLoginInput();
									}}
									autoFocus
								/>
								<div className="flex gap-2">
									<Button
										variant="primary"
										size="sm"
										disabled={!promptValue.trim()}
										onClick={() => void submitLoginInput()}
									>
										{t("settings.confirmLogin")}
									</Button>
									<Button variant="ghost" size="sm" onClick={() => void cancelLogin()}>
										{t("settings.cancel")}
									</Button>
								</div>
							</>
						) : (
							<div className="flex gap-2">
								<Button
									variant="primary"
									size="sm"
									onClick={() => {
										dismissLogin();
										void loadProviders();
									}}
								>
									{t("settings.authorizationDone")}
								</Button>
								<Button variant="ghost" size="sm" onClick={() => void cancelLogin()}>
									{t("settings.cancel")}
								</Button>
							</div>
						)}
					</div>
				)}
			</Reveal>
		</div>
	);
}

/** Step 0 — language picker (real Segmented). */
function LanguageSetup(): ReactNode {
	const [locale, setLocaleState] = useState<string | null>(null);

	useEffect(() => {
		try {
			setLocaleState(localStorage.getItem("omp.collab.locale"));
		} catch {
			// ignore
		}
	}, []);

	const applyLocale = (next: string): void => {
		setLocaleState(next);
		try {
			localStorage.setItem("omp.collab.locale", next);
		} catch {
			// ignore
		}
		setLocale(next);
	};

	return (
		<div className="gui-obo-appearance">
			<div className="gui-obo-appearance-group">
				<span className="gui-obo-quick-label">{t("settings.language")}</span>
				<Segmented
					ariaLabel={t("settings.language")}
					value={locale === "en-US" ? "en-US" : "zh-CN"}
					options={LANGUAGE_SEGMENTS}
					onChange={next => {
						tapFeedback();
						applyLocale(next);
					}}
				/>
			</div>
		</div>
	);
}

const LANGUAGE_SEGMENTS: SegmentedOption<"zh-CN" | "en-US">[] = [
	{ value: "zh-CN", label: "中文" },
	{ value: "en-US", label: "English" },
];

const ACCENT_OPTIONS = [
	{ id: "theme", key: "settings.accentTheme" },
	{ id: "brand", key: "settings.accentBrand" },
	{ id: "mono", key: "settings.accentMono" },
	{ id: "ocean", key: "settings.accentOcean" },
	{ id: "jade", key: "settings.accentJade" },
	{ id: "custom", key: "settings.customAccentShort" },
] as const;

/** Step 0 — appearance setup using shared Segmented, GuiSelect & ColorPickerPanel. */
function AppearanceSetup(): ReactNode {
	const { preference, setPreference } = useThemePreference();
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
	const { accent, setAccent, customAccent, applyCustomAccent } = useAccentPreference();
	const [pickerOpen, setPickerOpen] = useState(false);
	const [pickerPreview, setPickerPreview] = useState<string | null>(null);
	const { anchorRef: customAccentRef, renderMenu: renderAccentMenu } = useFloatingMenu(pickerOpen, setPickerOpen);

	// Evaluate locale labels per render so switching language updates immediately.
	const themeSegments: SegmentedOption<ThemePreference>[] = [
		{ value: "system", label: t("settings.followSystem"), icon: MonitorIcon },
		{ value: "light", label: t("settings.light"), icon: SunIcon },
		{ value: "dark", label: t("settings.dark"), icon: MoonIcon },
	];
	const themeModeSegments: SegmentedOption<"separate" | "unified">[] = [
		{ value: "separate", label: t("settings.themeModeSeparate") },
		{ value: "unified", label: t("settings.themeModeUnified") },
	];

	return (
		<div className="gui-obo-appearance">
			<div className="gui-obo-appearance-group">
				<span className="gui-obo-quick-label">{t("settings.interfaceTheme")}</span>
				<Segmented
					ariaLabel={t("settings.interfaceTheme")}
					value={preference}
					options={themeSegments}
					onChange={next => {
						tapFeedback();
						setPreference(next);
					}}
				/>
			</div>
			<div className="gui-obo-appearance-group">
				<span className="gui-obo-quick-label">{t("settings.themeMode")}</span>
				<Segmented
					ariaLabel={t("settings.themeMode")}
					value={unifiedMode ? "unified" : "separate"}
					options={themeModeSegments}
					onChange={next => {
						tapFeedback();
						setUnifiedMode(next === "unified");
					}}
				/>
			</div>
			{unifiedMode ? (
				<div className="gui-obo-appearance-group">
					<span className="gui-obo-quick-label">{t("settings.unifiedTheme")}</span>
					<GuiSelect
						className="gui-obo-palette-select"
						ariaLabel={t("settings.unifiedTheme")}
						value={unifiedThemeId}
						onChange={next => {
							tapFeedback();
							setUnifiedTheme(next as ActiveUiThemeId);
						}}
						options={themeSelectOptions(themeCatalog.unifiedPresets, unifiedThemeId)}
					/>
				</div>
			) : (
				<div className="gui-obo-appearance-dependent">
					<div className="gui-obo-appearance-group">
						<span className="gui-obo-quick-label">{t("settings.lightTheme")}</span>
						<GuiSelect
							className="gui-obo-palette-select"
							ariaLabel={t("settings.lightTheme")}
							value={lightThemeId}
							onChange={next => {
								tapFeedback();
								setLightTheme(next as ActiveUiThemeId);
							}}
							options={themeSelectOptions(themeCatalog.lightPresets, lightThemeId)}
						/>
					</div>
					<div className="gui-obo-appearance-group">
						<span className="gui-obo-quick-label">{t("settings.darkTheme")}</span>
						<GuiSelect
							className="gui-obo-palette-select"
							ariaLabel={t("settings.darkTheme")}
							value={darkThemeId}
							onChange={next => {
								tapFeedback();
								setDarkTheme(next as ActiveUiThemeId);
							}}
							options={themeSelectOptions(themeCatalog.darkPresets, darkThemeId)}
						/>
					</div>
				</div>
			)}
			<div className="gui-obo-appearance-group">
				<span className="gui-obo-quick-label">{t("settings.accentColor")}</span>
				<div className="gui-obo-appearance-options">
					{ACCENT_OPTIONS.map(opt => {
						const isCustom = opt.id === "custom";
						const isTheme = opt.id === "theme";
						return (
							<button
								type="button"
								key={opt.id}
								ref={isCustom ? customAccentRef : undefined}
								className={`gui-obo-appearance-card gui-edge-glow${accent === opt.id ? " gui-obo-appearance-card--active" : ""}`}
								onClick={() => {
									tapFeedback();
									if (isCustom) {
										setPickerPreview(customAccent);
										setPickerOpen(true);
									} else {
										setAccent(opt.id);
									}
								}}
							>
								{isCustom ? (
									<span className="gui-obo-accent-swatch" style={{ background: customAccent }} />
								) : isTheme ? (
									<span className="gui-obo-accent-swatch" style={{ background: "var(--theme-accent)" }} />
								) : (
									<span className="gui-obo-accent-swatch" data-accent={opt.id} />
								)}
								<span>{t(opt.key)}</span>
							</button>
						);
					})}
				</div>
			</div>
			{renderAccentMenu(
				<ColorPickerPanel
					value={pickerPreview ?? customAccent}
					onChange={setPickerPreview}
					onApply={applyCustomAccent}
				/>,
			)}
		</div>
	);
}

export function OnboardingOverlay({
	rpc,
	slotHost,
}: {
	rpc: RpcClient | null;
	/** Slot renderer passed through to the import branch (see SlotHostProps). */
	slotHost?: ComponentType<SlotHostProps>;
}): ReactNode {
	const _locale = useLocale();
	const [open, setOpen] = useState(onboardingPending);
	const [step, setStep] = useState(0);
	const [stepDir, setStepDir] = useState<"fwd" | "back">("fwd");
	const [voiceMode, setVoiceMode] = useState<VoiceShowcaseMode>("dictation");
	const [interfaceLayout, setInterfaceLayoutState] = useState<InterfaceLayout>(readInterfaceLayout);
	const [welcomeStatsMode, setWelcomeStatsModeState] = useState<WelcomeStatsMode>(readWelcomeStatsMode);
	const [smoothCaret, setSmoothCaretState] = useState<boolean>(readSmoothCaretEnabled);
	void _locale;

	const goToStep = useCallback((next: number): void => {
		const clamped = Math.max(0, Math.min(STEPS.length - 1, next));
		setStep(prev => {
			if (clamped !== prev) setStepDir(clamped > prev ? "fwd" : "back");
			return clamped;
		});
	}, []);
	useEffect(() => {
		applyInterfaceLayoutToDocument(interfaceLayout);
	}, [interfaceLayout]);
	useEffect(() => {
		if (open) ensureOnboardingStyles();
	}, [open]);

	const [voiceModelKey, setVoiceModelKey] = useState("");
	const [branch, setBranch] = useState<"import" | "personalize" | "memory" | null>(null);
	const [memoryBackend, setMemoryBackend] = useState("off");
	const [demoProviders, setDemoProviders] = useState<DemoProviderRow[]>([]);
	const [memoryIdleEnqueue, setMemoryIdleEnqueue] = useState(false);
	const [defaultEngine, setDefaultEngine] = useState<OnboardingRuntimeEngine>("musepi");
	const [dshDetected, setDshDetected] = useState<boolean | null>(null);

	useEffect(() => {
		if (!open || !rpc) return;
		let alive = true;
		void rpc
			.request<Record<string, unknown>>("settings.get", {
				keys: ["memory.backend", "memory.idleEnqueueEnabled", "runtime.defaultEngine"],
			})
			.then(values => {
				if (!alive) return;
				const backend = values?.["memory.backend"];
				if (typeof backend === "string") setMemoryBackend(backend);
				if (typeof values?.["memory.idleEnqueueEnabled"] === "boolean") {
					setMemoryIdleEnqueue(values["memory.idleEnqueueEnabled"]);
				}
				const configuredEngine = values?.["runtime.defaultEngine"];
				if (configuredEngine === "dsh" || configuredEngine === "musepi") {
					setDefaultEngine(configuredEngine);
				}
			})
			.catch(() => {});
		void rpc
			.request<Array<{ id?: string; detected?: boolean }>>("localAgents.list", {})
			.then(rows => {
				if (!alive || !Array.isArray(rows)) return;
				const dshRow = rows.find(row => row?.id === "dsh");
				if (dshRow) setDshDetected(Boolean(dshRow.detected));
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [open, rpc]);

	const [persCompanionPlacement, setPersCompanionPlacement] = useState<"input" | "desktop">(() => {
		try {
			return localStorage.getItem("musepi-gui-pet-mode") === "desktop" ? "desktop" : "input";
		} catch {
			return "input";
		}
	});

	const [closing, setClosing] = useState(false);
	const enteredCls = useTwoPhaseEnter(open);
	const overlayRef = useModalFocus<HTMLDivElement>(open);
	useGuiModalOpen(open);

	const requestClose = useCallback((): void => {
		setClosing(true);
		setTimeout(() => {
			setOpen(false);
			setClosing(false);
		}, ONBOARDING_EXIT_MS);
	}, []);

	useEffect(() => {
		const onOpen = (e: Event): void => {
			const raw = (e as CustomEvent<{ step?: number }>).detail?.step;
			const targetStep =
				typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw < STEPS.length ? raw : 0;
			setStep(targetStep);
			setClosing(false);
			setOpen(true);
		};
		window.addEventListener("musepi-open-onboarding", onOpen);
		return () => window.removeEventListener("musepi-open-onboarding", onOpen);
	}, []);

	const finish = useCallback((): void => {
		let firstRun = false;
		try {
			firstRun = localStorage.getItem(DONE_KEY) === null;
		} catch {
			// ignore
		}
		try {
			localStorage.setItem(DONE_KEY, "1");
		} catch {
			// ignore
		}
		requestClose();
		setTimeout(
			() => window.dispatchEvent(new CustomEvent("musepi-onboarding-finished", { detail: { firstRun } })),
			ONBOARDING_EXIT_MS + 40,
		);
	}, [requestClose]);

	useEffect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent): void => {
			const overlay = overlayRef.current;
			if (!overlay || !isTopModal(overlay)) return;
			const target = e.target as HTMLElement | null;
			const typing =
				target &&
				(target.tagName === "INPUT" ||
					target.tagName === "TEXTAREA" ||
					target.tagName === "SELECT" ||
					target.tagName === "BUTTON" ||
					target.isContentEditable);
			if (e.key === "Enter" && !typing) {
				e.preventDefault();
				e.stopPropagation();
				if (step === STEPS.length - 1) finish();
				else goToStep(step + 1);
			} else if (e.key === "Escape") {
				if (e.defaultPrevented || hasOpenFloatingMenu()) return;
				e.preventDefault();
				e.stopPropagation();
				if (step > 0) goToStep(step - 1);
				else requestClose();
			}
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [open, step, finish, requestClose, goToStep, overlayRef]);

	const backdropDismiss = useBackdropDismiss(() => {
		tapFeedback();
		finish();
	});

	if (!open) return null;
	const current = STEPS[step];
	const last = step === STEPS.length - 1;
	return (
		<div
			ref={overlayRef}
			role="dialog"
			aria-modal="true"
			aria-label={t("settings.onboardingBadge")}
			data-step={step}
			className={`gui-onboarding-backdrop${enteredCls ? " gui-onboarding-backdrop--entered" : ""}${
				closing ? " gui-onboarding-backdrop--closing" : ""
			}`}
			{...backdropDismiss}
		>
			<div className="gui-onboarding-aurora" aria-hidden="true" />
			<div className={`gui-onboarding-card gui-liquid-glass${closing ? " gui-onboarding-card--closing" : ""}`}>
				<div className="gui-onboarding-topbar">
					<span className="gui-onboarding-badge">{t("settings.onboardingBadge")}</span>
					<Button
						variant="ghost"
						size="icon"
						leadingIcon="close"
						className="gui-onboarding-close"
						aria-label={t("settings.close")}
						onClick={() => {
							tapFeedback();
							finish();
						}}
					/>
				</div>
				<div className="gui-onboarding-grid">
					<div className="gui-onboarding-pane">
						<div className="gui-onboarding-head">
							<div className="gui-onboarding-icon">
								<MorphIcon icon={current.icon} size={26} spring="snappy" />
							</div>
							<div className="gui-onboarding-head-copy">
								<div className="gui-onboarding-title" key={`title-${step}`}>
									{t(STEP_TITLES[current.key])}
								</div>
								<div className="gui-onboarding-body" key={`body-${step}`}>
									{t(STEP_BODIES[current.key])}
								</div>
							</div>
						</div>
						<FadeScroll className="gui-obo-step-body">
							<div className="gui-obo-step-motion" key={`step-pane-${step}`} data-step-dir={stepDir}>
								{step === 0 && (
									<>
										<LanguageSetup />
										<AppearanceSetup />
									</>
								)}
								{step === 1 && (
									<>
										<ProviderSetup rpc={rpc} onDemoRows={setDemoProviders} />
										<RuntimeEngineSetup
											rpc={rpc}
											defaultEngine={defaultEngine}
											dshDetected={dshDetected}
											onDefaultEngine={setDefaultEngine}
										/>
										<div className="gui-obo-acp-note">
											<CpuIcon size={13} />
											<span>{t("settings.onboardingEngineAcpHint")}</span>
										</div>
									</>
								)}
								{step === 2 && (
									<div className="mt-3 flex flex-col gap-2.5">
										<div className="gui-obo-section-lbl">{t("settings.onboardingInterfaceLayout")}</div>
										<InterfaceLayoutPicker compact onChange={setInterfaceLayoutState} />
										<SpotlightCard className="gui-obo-toggle-row" glowSize={190} restingOpacity={0}>
											<div>
												<div className="text-[12.5px] font-medium">
													{t("settings.onboardingWelcomeStats")}
												</div>
												<div className="text-[11.5px] text-[var(--color-text-muted)]">
													{t("settings.onboardingWelcomeStatsDesc")}
												</div>
											</div>
											<Segmented<WelcomeStatsMode>
												className="gui-seg--compact"
												ariaLabel={t("settings.onboardingWelcomeStats")}
												value={welcomeStatsMode}
												options={[
													{ value: "compact", label: t("settings.onboardingWelcomeStatsCompact") },
													{ value: "expanded", label: t("settings.onboardingWelcomeStatsExpanded") },
													{ value: "hidden", label: t("settings.onboardingWelcomeStatsHidden") },
												]}
												onChange={next => {
													setWelcomeStatsModeState(next);
													setWelcomeStatsMode(next);
												}}
											/>
										</SpotlightCard>
										<SpotlightCard className="gui-obo-toggle-row" glowSize={190} restingOpacity={0}>
											<div>
												<div className="text-[12.5px] font-medium">
													{t("settings.onboardingSmoothCaret")}
												</div>
												<div className="text-[11.5px] text-[var(--color-text-muted)]">
													{t("settings.onboardingSmoothCaretDesc")}
												</div>
											</div>
											<Switch
												checked={smoothCaret}
												ariaLabel={t("settings.onboardingSmoothCaret")}
												onChange={next => {
													setSmoothCaretState(next);
													setSmoothCaretEnabled(next);
												}}
											/>
										</SpotlightCard>
									</div>
								)}
								{step === 3 && (
									<OnboardingVoiceSetup
										rpc={rpc}
										selectedKey={voiceModelKey}
										onSelectedKey={setVoiceModelKey}
										voiceMode={voiceMode}
										onVoiceModeChange={setVoiceMode}
									/>
								)}
								{step === 4 && (
									<>
										<section
											className="gui-obo-summary-section"
											aria-label={t("settings.onboardingSummaryLabel")}
										>
											<div className="gui-obo-section-lbl">{t("settings.onboardingSummaryLabel")}</div>
											<div className="flex flex-wrap gap-1.5">
												<span className="gui-obo-summary-chip">
													{interfaceLayout === "knowledge"
														? t("settings.onboardingSummaryLayoutKnowledge")
														: t("settings.onboardingSummaryLayoutEngineering")}
												</span>
												<span className="gui-obo-summary-chip">
													{smoothCaret
														? t("settings.onboardingSummaryCaretOn")
														: t("settings.onboardingSummaryCaretOff")}
												</span>
												<span className="gui-obo-summary-chip">
													{welcomeStatsMode === "hidden"
														? t("settings.onboardingSummaryStatsOff")
														: welcomeStatsMode === "expanded"
															? t("settings.onboardingSummaryStatsExpanded")
															: t("settings.onboardingSummaryStatsCompact")}
												</span>
											</div>
										</section>

										<div className="gui-obo-optional-head">{t("settings.onboardingOptionalTitle")}</div>
										<div className="gui-obo-branches">
											<div className="gui-obo-branch">
												<button
													type="button"
													className="gui-obo-branch-head"
													aria-expanded={branch === "import"}
													onClick={() => {
														tapFeedback();
														setBranch(b => (b === "import" ? null : "import"));
													}}
												>
													<Icon name="download" className="h-4 w-4" />
													<span className="flex-1 text-left">{t("settings.onboardingBranchImport")}</span>
													<Icon
														name="arrow-down-s"
														className={`h-4 w-4 opacity-60${branch === "import" ? " rotate-180" : ""}`}
													/>
												</button>
												<Reveal open={branch === "import"}>
													<ImportSessionsSetup rpc={rpc} embedded slotHost={slotHost} />
												</Reveal>
											</div>
											<div className="gui-obo-branch">
												<button
													type="button"
													className="gui-obo-branch-head"
													aria-expanded={branch === "personalize"}
													onClick={() => {
														tapFeedback();
														setBranch(b => (b === "personalize" ? null : "personalize"));
													}}
												>
													<Icon name="robot-2" className="h-4 w-4" />
													<span className="flex-1 text-left">
														{t("settings.onboardingBranchPersonalize")}
													</span>
													<Icon
														name="arrow-down-s"
														className={`h-4 w-4 opacity-60${branch === "personalize" ? " rotate-180" : ""}`}
													/>
												</button>
												<Reveal open={branch === "personalize"}>
													<PersonalizeSetup
														rpc={rpc}
														companionPlacement={persCompanionPlacement}
														onPlacementChange={setPersCompanionPlacement}
													/>
												</Reveal>
											</div>
											<div className="gui-obo-branch">
												<button
													type="button"
													className="gui-obo-branch-head"
													aria-expanded={branch === "memory"}
													onClick={() => {
														tapFeedback();
														setBranch(b => (b === "memory" ? null : "memory"));
													}}
												>
													<Icon name="brain" className="h-4 w-4" />
													<span className="flex-1 text-left">{t("settings.onboardingBranchMemory")}</span>
													<Icon
														name="arrow-down-s"
														className={`h-4 w-4 opacity-60${branch === "memory" ? " rotate-180" : ""}`}
													/>
												</button>
												<Reveal open={branch === "memory"}>
													<MemorySetup
														rpc={rpc}
														memoryBackend={memoryBackend}
														onMemoryBackend={setMemoryBackend}
														idleEnqueue={memoryIdleEnqueue}
														onIdleEnqueue={setMemoryIdleEnqueue}
													/>
												</Reveal>
											</div>
										</div>
									</>
								)}
							</div>
						</FadeScroll>
						<div className="gui-onboarding-dots" role="tablist" aria-label={t("settings.onboardingStepsLabel")}>
							{STEPS.map((s, i) => (
								<button
									key={s.key}
									type="button"
									role="tab"
									aria-selected={i === step}
									aria-label={`${i + 1} / ${STEPS.length}`}
									className={`gui-onboarding-dot${i === step ? " gui-onboarding-dot--active" : ""}`}
									onClick={() => {
										tapFeedback();
										goToStep(i);
									}}
								/>
							))}
						</div>
						<div className="gui-onboarding-actions">
							{step > 0 && (
								<Button
									variant="ghost"
									onClick={() => {
										tapFeedback();
										goToStep(step - 1);
									}}
								>
									{t("settings.back")}
								</Button>
							)}
							{!last && (
								<Button
									variant="ghost"
									className="gui-onboarding-skip"
									onClick={() => {
										tapFeedback();
										finish();
									}}
								>
									{t("settings.onboardingSkipToChat")}
								</Button>
							)}
							<Button
								variant="primary"
								trailingIcon="arrow-right"
								className="gui-onboarding-next"
								onClick={() => {
									tapFeedback();
									if (!last) goToStep(step + 1);
									else finish();
								}}
							>
								{last ? t("settings.getStarted") : t("settings.next")}
							</Button>
						</div>
					</div>
					<div className="gui-onboarding-visual">
						<StepDemo
							stepIndex={step}
							showPersonalize={branch === "personalize" && last}
							companionPlacement={persCompanionPlacement}
							interfaceLayout={interfaceLayout}
							welcomeStatsMode={welcomeStatsMode}
							smoothCaret={smoothCaret}
							demoProviders={demoProviders}
							voiceMode={voiceMode}
							onFinish={finish}
						/>
					</div>
				</div>
			</div>
		</div>
	);
}
