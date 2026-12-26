/**
 * First-launch onboarding overlay (settings footer 引导 entry + auto-open
 * on first run). ZCode-style two-pane primer: the left pane holds step
 * content with a morphing icon (MorphIcon spring between step icons); the
 * right pane is an animated, purely-visual mini-demo of each feature
 * (CSS keyframes, replays on step switch).
 *
 * The main spine combines language and appearance, provider setup, session
 * tabs, voice setup, and optional completion branches. Provider setup uses
 * the same daemon RPCs as Settings. Session tabs use the same preference as
 * the header, with a recommended default only on the first run. Voice setup
 * recommends a recognition model by locale without downloading it eagerly.
 * A fresh install can therefore configure the essentials without opening Settings.
 *
 * Completing it stores musepi-gui-onboarding-done so it never auto-opens
 * again; the settings footer button reopens it on demand.
 */

import {
	DARK_THEME_PRESETS,
	isTopModal,
	LIGHT_THEME_PRESETS,
	Segmented,
	type SegmentedOption,
	setLocale,
	type ThemePreference,
	type TranslationKey,
	t,
	type UiThemeId,
	UNIFIED_THEME_PRESETS,
	useAccentPreference,
	useLocale,
	useModalFocus,
	useThemePreference,
	useUiThemePreferences,
} from "@musepi/client-core";
import {
	readSmoothCaretEnabled,
	setSmoothCaretEnabled,
} from "@musepi/client-core/src/components/composer/composer-smooth-caret";
import { ModelBrandIcon } from "@musepi/client-core/src/components/model-brand-icon";
import { PET_CHANGED_EVENT } from "@musepi/client-core/src/lib/companion-events";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import {
	applyInterfaceLayoutToDocument,
	type InterfaceLayout,
	readInterfaceLayout,
} from "@musepi/client-core/src/lib/interface-layout";
import { DONE_KEY, onboardingPending } from "@musepi/client-core/src/lib/onboarding";
import { usePrompt } from "@musepi/client-core/src/lib/prompt-dialog";
import { reportRequestFailure } from "@musepi/client-core/src/lib/report-request-failure";
import { addProviderModels, logoutProvider } from "@musepi/client-core/src/lib/rpc-commands";
import { readSessionTabsEnabled, setSessionTabsEnabled } from "@musepi/client-core/src/lib/session-tabs";
import { THEME_PRESET_LABEL } from "@musepi/client-core/src/lib/theme-preset-labels";
import {
	readWelcomeStatsMode,
	setWelcomeStatsMode,
	type WelcomeStatsMode,
} from "@musepi/client-core/src/lib/usage-insights";
import { useProviderLogin } from "@musepi/client-core/src/lib/use-provider-catalog";
import { ColorPickerPanel } from "@musepi/client-ui-composer/src/composer/ColorPicker";
import {
	type CustomProviderDraft,
	CustomProviderForm,
	type CustomProviderPayload,
	emptyCustomProviderDraft,
} from "@musepi/client-ui-composer/src/composer/CustomProviderForm";
import { InterfaceLayoutPicker } from "@musepi/client-ui-composer/src/composer/InterfaceLayoutPicker";
import { OnboardingVoiceSetup } from "@musepi/client-ui-composer/src/composer/OnboardingVoiceSetup";
import { PersonalizeSetup } from "@musepi/client-ui-composer/src/composer/PersonalizeSetup";
import { GuiSelect, Reveal, useFloatingMenu, useGuiModalOpen } from "@musepi/client-ui-primitives";
import { FadeScroll, MenuPopup } from "@musepi/client-ui-primitives/client";
import { Switch } from "@musepi/client-ui-settings-form";
import { KeyRound, Languages, Layers, Mic, Sparkles } from "lucide";
import {
	ArrowUp as ArrowUpIcon,
	AtSign as AtSignIcon,
	Check as CheckIcon,
	Command as CommandIcon,
	Cpu as CpuIcon,
	GitBranch as GitBranchIcon,
	Keyboard as KeyboardIcon,
	Laptop as LaptopIcon,
	LayoutGrid as LayoutGridIcon,
	Lock as LockIcon,
	Mic as MicIcon,
	Monitor as MonitorIcon,
	Moon as MoonIcon,
	ShieldCheck as ShieldCheckIcon,
	Smartphone as SmartphoneIcon,
	Sun as SunIcon,
	Tablet as TabletIcon,
	Terminal as TerminalIcon,
	Zap as ZapIcon,
} from "lucide-react";
import { MorphIcon } from "morphicons/react";
import type { ComponentType } from "react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ImportSessionsSetup } from "./ImportSessionsSetup";
import type { SlotHostProps } from "./SessionComposer";

/** Exit animation duration (mirrors gui-obo-card-out below). */
const ONBOARDING_EXIT_MS = 180;

import type { RpcClient, StreamEvent } from "@musepi/client-core";
import { type CompanionArtDescriptor, companionArtForId, companionArtId } from "@musepi/client-core/src/lib/companion";
import { useTwoPhaseEnter } from "@musepi/client-core/src/lib/use-two-phase-enter";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { CompanionArt, useCompanionDecor } from "@musepi/client-ui-composer/src/composer/CompanionArt";
import { DeviceCode } from "@musepi/client-ui-composer/src/composer/DeviceCode";
import { Icon } from "@musepi/client-ui-primitives";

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

/** Main-spine step → right-pane demo index (DemoContent still speaks the
 *  original 8-step vocabulary): 语言/外观 merged → appearance demo,
 *  model setup → provider demo, session tabs → sessions demo, voice → mic demo,
 *  done → chat demo. */
const DEMO_STEP: readonly number[] = [1, 5, 2, 7, 3];

/** Per-step title — each page carries its own heading, not "Welcome". */
const STEP_TITLES: Record<(typeof STEPS)[number]["key"], TranslationKey> = {
	"settings.onboardingStep1": "settings.onboardingTitleMain1",
	"settings.onboardingStep6": "settings.onboardingTitle6",
	"settings.onboardingStep3": "settings.onboardingTitle3",
	"settings.onboardingStepVoice": "settings.onboardingTitleVoice",
	"onboarding done": "settings.onboardingTitleDone",
};

/** Per-step body copy (the merged/done steps carry their own wording; the
 *  provider step reuses the original step6 copy). */
const STEP_BODIES: Record<(typeof STEPS)[number]["key"], TranslationKey> = {
	"settings.onboardingStep1": "settings.onboardingStepMain1",
	"settings.onboardingStep6": "settings.onboardingStep6",
	"settings.onboardingStep3": "settings.onboardingStep3",
	"settings.onboardingStepVoice": "settings.onboardingStepVoice",
	"onboarding done": "settings.onboardingStepDone",
};

/** Feature bullets per promo step (steps 3–5) — each page carries real
 *  product facts, not a single sentence. */
const PROMO_FEATURES = {
	"settings.onboardingStep3": [
		"settings.onboardingFeatS1",
		"settings.onboardingFeatS2",
		"settings.onboardingFeatS3",
		"settings.onboardingFeatS4",
		"settings.onboardingFeatS5",
	],
	"settings.onboardingStep4": [
		"settings.onboardingFeatC1",
		"settings.onboardingFeatC2",
		"settings.onboardingFeatC3",
		"settings.onboardingFeatC4",
		"settings.onboardingFeatC5",
		"settings.onboardingFeatC6",
	],
	"settings.onboardingStep5": [
		"settings.onboardingFeatT1",
		"settings.onboardingFeatT2",
		"settings.onboardingFeatT3",
		"settings.onboardingFeatT4",
		"settings.onboardingFeatT5",
	],
} as const;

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

/** Animated feature previews — pure CSS loops, no live data. The window
 *  mock is the same "software window" frame every step's visual uses
 *  (统一窗口尺寸演示), recolored by the live theme/accent vars. */
/**
 * Step demos: ONE morph window frame (traffic-light title bar + sidebar)
 * persists across every step — the sidebar's active item transfers
 * smoothly, and only the content pane remounts per step so each step's
 * entrance animations replay. The right preview container (rounded panel)
 * never remounts; the content morphs inside it.
 */
type OnboardingEngineId = "native" | "claude" | "codex" | "gemini";

interface OnboardingEnginePreset {
	id: OnboardingEngineId;
	labelKey?: TranslationKey;
	label?: string;
	toolKey: TranslationKey;
	postureKey: TranslationKey;
	diffAdd: string;
	diffDel: string;
}

const ONBOARDING_ENGINES: readonly OnboardingEnginePreset[] = [
	{
		id: "native",
		labelKey: "settings.onboardingEngineNative",
		toolKey: "settings.onboardingEngineToolNative",
		postureKey: "settings.onboardingEnginePostureApproval",
		diffAdd: "+18",
		diffDel: "-4",
	},
	{
		id: "claude",
		label: "Claude Code",
		toolKey: "settings.onboardingEngineToolClaude",
		postureKey: "settings.onboardingEnginePostureAcp",
		diffAdd: "+24",
		diffDel: "-6",
	},
	{
		id: "codex",
		label: "Codex CLI",
		toolKey: "settings.onboardingEngineToolCodex",
		postureKey: "settings.onboardingEnginePostureAcp",
		diffAdd: "42 ✓",
		diffDel: "0 ✕",
	},
	{
		id: "gemini",
		label: "Gemini CLI",
		toolKey: "settings.onboardingEngineToolGemini",
		postureKey: "settings.onboardingEnginePostureAcp",
		diffAdd: "+9",
		diffDel: "-2",
	},
] as const;

const ONBOARDING_SHORTCUTS = [
	{ keys: "⌘K / Ctrl+K", labelKey: "settings.onboardingShortcutPalette" },
	{ keys: "/", labelKey: "settings.onboardingShortcutSkills" },
	{ keys: "@", labelKey: "settings.onboardingShortcutRef" },
	{ keys: "Enter / ⇧Enter", labelKey: "settings.onboardingShortcutSend" },
] as const;

const ONBOARDING_PILLARS = [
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
	{
		id: "keys",
		icon: KeyboardIcon,
		titleKey: "settings.onboardingPillarKeysTitle",
		descKey: "settings.onboardingPillarKeysDesc",
	},
] as const;

const SHOWCASE_CAPTIONS: readonly TranslationKey[] = [
	"settings.onboardingShowcaseCaption0",
	"settings.onboardingShowcaseCaption1",
	"settings.onboardingShowcaseCaption2",
	"settings.onboardingShowcaseCaption3",
	"settings.onboardingShowcaseCaption4",
];

function StepDemo({
	step,
	stepIndex,
	companionPlacement,
	sessionTabsEnabled,
	demoProviders,
	selectedEngine,
	onSelectEngine,
}: {
	step: number;
	stepIndex: number;
	companionPlacement: "input" | "desktop";
	sessionTabsEnabled: boolean;
	demoProviders: DemoProviderRow[];
	selectedEngine: OnboardingEngineId;
	onSelectEngine(engine: OnboardingEngineId): void;
}): ReactNode {
	// Sidebar active row: steps 0-2 highlight their row, the rest use row 0.
	const sideActive = [0, 1, 2].includes(step) ? step : 0;
	const showAmbientCards = step !== 6;
	const captionKey = SHOWCASE_CAPTIONS[stepIndex] ?? SHOWCASE_CAPTIONS[0];
	const activeEngine = ONBOARDING_ENGINES.find(e => e.id === selectedEngine) ?? ONBOARDING_ENGINES[0];
	return (
		<div className="gui-obo-demo">
			<div className="gui-obo-showcase-stage" data-showcase-step={stepIndex}>
				{showAmbientCards && (
					<div
						className="pointer-events-none absolute inset-x-4 top-4 flex items-center justify-between gap-2"
						aria-hidden="true"
					>
						<span className="gui-obo-showcase-index">
							{String(stepIndex + 1).padStart(2, "0")} / {String(STEPS.length).padStart(2, "0")}
						</span>
						<span className="text-[11.5px] font-medium text-[var(--fg-muted)]">{t(captionKey)}</span>
					</div>
				)}
				<div className="gui-obo-showcase-canvas relative flex items-center justify-center px-3 py-7">
					<div className="gui-obo-morph-window">
						<div className="gui-obo-window-bar">
							<span className="gui-obo-window-light gui-obo-window-light--close" />
							<span className="gui-obo-window-light gui-obo-window-light--min" />
							<span className="gui-obo-window-light gui-obo-window-light--max" />
							{stepIndex === 0 && (
								<span className="gui-obo-window-posture">
									<ShieldCheckIcon size={10} />
									{t(activeEngine.postureKey)}
								</span>
							)}
						</div>
						<div className="gui-obo-morph-body">
							<div className="gui-obo-morph-side">
								{[0, 1, 2].map(i => (
									<div
										key={i}
										className={`gui-obo-morph-side-item${sideActive === i ? " gui-obo-morph-side-item--active" : ""}`}
									/>
								))}
							</div>
							<div className="gui-obo-morph-content" key={`morph-${step}`}>
								<DemoContent
									step={step}
									companionPlacement={companionPlacement}
									sessionTabsEnabled={sessionTabsEnabled}
									demoProviders={demoProviders}
									selectedEngine={selectedEngine}
									onSelectEngine={onSelectEngine}
								/>
							</div>
						</div>
					</div>

					{showAmbientCards && stepIndex === 0 && (
						<>
							<div className="gui-obo-float-card gui-obo-float-card--tl" aria-hidden="true">
								<span className="gui-obo-float-orb">π</span>
								<span className="truncate">{t("settings.mobile.onboardingPromptDemo")}</span>
								<span className="gui-obo-float-send">
									<ArrowUpIcon size={12} strokeWidth={2.5} />
								</span>
							</div>
							<div className="gui-obo-float-card gui-obo-float-card--br" aria-hidden="true">
								<span className="gui-obo-float-ico">
									<ZapIcon size={12} />
								</span>
								<span className="truncate">
									{activeEngine.labelKey ? t(activeEngine.labelKey) : activeEngine.label}
								</span>
								<span className="font-mono text-[10.5px] text-[var(--fg-muted)]">
									<span className="text-[var(--ok)]">{activeEngine.diffAdd}</span> {activeEngine.diffDel}
								</span>
							</div>
						</>
					)}

					{showAmbientCards && stepIndex === 1 && (
						<div className="gui-obo-float-card gui-obo-float-card--br" aria-hidden="true">
							<span className="gui-obo-float-ico">
								<LockIcon size={12} />
							</span>
							<span className="truncate">{t("settings.onboardingShowcaseVault")}</span>
						</div>
					)}

					{showAmbientCards && stepIndex === 2 && (
						<>
							<div className="gui-obo-float-card gui-obo-float-card--tl" aria-hidden="true">
								<span className="gui-obo-float-ico">
									<GitBranchIcon size={12} />
								</span>
								<span className="truncate">{t("settings.onboardingStageSwarmLead")} · 3×</span>
							</div>
							<div className="gui-obo-float-card gui-obo-float-card--br" aria-hidden="true">
								<span className="gui-obo-float-ico gui-obo-float-ico--ok">
									<CheckIcon size={12} strokeWidth={2.5} />
								</span>
								<span className="truncate">{t("settings.mobile.onboardingPassedTitle")}</span>
								<span className="gui-obo-float-badge">{t("settings.mobile.onboardingDoneBadge")}</span>
							</div>
						</>
					)}

					{showAmbientCards && stepIndex === 3 && (
						<>
							<div className="gui-obo-float-card gui-obo-float-card--tl" aria-hidden="true">
								<span className="gui-obo-float-ico">
									<CommandIcon size={12} />
								</span>
								<span className="truncate">{t("settings.onboardingShowcaseShortcuts")}</span>
							</div>
							<div className="gui-obo-float-card gui-obo-float-card--br" aria-hidden="true">
								<span className="gui-obo-float-ico">
									<MicIcon size={12} />
								</span>
								<span className="truncate">{t("settings.onboardingShowcaseOnDevice")}</span>
							</div>
						</>
					)}

					{showAmbientCards && stepIndex === 4 && (
						<>
							<div className="gui-obo-float-card gui-obo-float-card--tl" aria-hidden="true">
								<span className="gui-obo-float-orb">π</span>
								<span className="truncate">{t("settings.mobile.onboardingNotifPassed")}</span>
							</div>
							<div
								className="gui-obo-float-card gui-obo-float-card--br gui-obo-float-card--approval"
								aria-hidden="true"
							>
								<div className="flex items-center gap-1.5">
									<span className="gui-obo-float-ico">
										<ShieldCheckIcon size={12} />
									</span>
									<span className="truncate">{t("settings.mobile.onboardingApprovalTitle")}</span>
								</div>
								<div className="grid grid-cols-2 gap-1.5">
									<span className="gui-obo-float-pill gui-obo-float-pill--deny">
										{t("settings.mobile.onboardingDeny")}
									</span>
									<span className="gui-obo-float-pill gui-obo-float-pill--allow">
										{t("settings.mobile.onboardingAllow")}
									</span>
								</div>
							</div>
						</>
					)}
				</div>
			</div>
		</div>
	);
}

type PreviewPet = CompanionArtDescriptor;

/** One provider row as the demo pane draws it — the SAME merged list the
 *  setup step renders (configured first), so the preview can never drift
 *  from the real catalog again. */
export interface DemoProviderRow {
	id: string;
	name: string;
	kind: "configured" | "login" | "import";
}

function DemoContent({
	step,
	companionPlacement,
	sessionTabsEnabled,
	demoProviders,
	selectedEngine,
	onSelectEngine,
}: {
	step: number;
	companionPlacement: "input" | "desktop";
	sessionTabsEnabled: boolean;
	demoProviders: DemoProviderRow[];
	selectedEngine: OnboardingEngineId;
	onSelectEngine(engine: OnboardingEngineId): void;
}): ReactNode {
	// Hooks MUST run before every early return (React hook rules — the step
	// branches below bail out early). The pet state is only rendered at
	// step 6, but loading it unconditionally is cheap and keeps the hook
	// count stable across step changes.
	const [pet, setPet] = useState<PreviewPet>(() => companionArtForId(companionArtId()));
	const decor = useCompanionDecor();
	useEffect(() => {
		const on = (): void => setPet(companionArtForId(companionArtId()));
		window.addEventListener(PET_CHANGED_EVENT, on);
		return () => window.removeEventListener(PET_CHANGED_EVENT, on);
	}, []);
	if (step === 0) {
		// Language — bilingual speech bubbles.
		return (
			<div className="gui-obo-morph-fill">
				<div className="gui-obo-main-bar" />
				<div className="gui-obo-lang-row">
					<span className="gui-obo-lang-bubble">你好，MusePi</span>
				</div>
				<div className="gui-obo-lang-row gui-obo-lang-row--alt">
					<span className="gui-obo-lang-bubble">Hello, MusePi</span>
				</div>
			</div>
		);
	}
	if (step === 1) {
		// Multi-engine agent workbench + live theme/accent stage.
		const engine = ONBOARDING_ENGINES.find(e => e.id === selectedEngine) ?? ONBOARDING_ENGINES[0];
		return (
			<div className="gui-obo-morph-fill gui-obo-engine-stage">
				<div className="gui-obo-engine-pills" role="group" aria-label={t("settings.onboardingEngineLabel")}>
					{ONBOARDING_ENGINES.map(item => {
						const active = item.id === engine.id;
						const label = item.labelKey ? t(item.labelKey) : (item.label ?? item.id);
						return (
							<button
								key={item.id}
								type="button"
								className={`gui-obo-engine-pill${active ? " gui-obo-engine-pill--active" : ""}`}
								aria-pressed={active}
								onClick={() => {
									tapFeedback();
									onSelectEngine(item.id);
								}}
							>
								{label}
							</button>
						);
					})}
				</div>
				<div className="gui-obo-tool-card flex flex-col gap-1.5" key={engine.id}>
					<div className="flex items-center gap-1.5 font-mono text-[10px]">
						<span className="gui-obo-tool-ico">
							<TerminalIcon size={11} />
						</span>
						<span className="gui-obo-tool-name min-w-0 flex-1 truncate">{t(engine.toolKey)}</span>
						<span className="gui-obo-tool-diff shrink-0">{engine.diffAdd}</span>
					</div>
					<div className="gui-obo-tool-lines flex flex-col gap-1" aria-hidden="true">
						<span />
						<span />
					</div>
				</div>
				<div className="gui-obo-theme-accent" />
			</div>
		);
	}
	if (step === 2) {
		// Split workbench + Session tabs + Swarm multi-agent topology.
		return (
			<div className="gui-obo-morph-fill gui-obo-split-stage">
				{sessionTabsEnabled ? (
					<div className="gui-obo-session-tabs" aria-hidden="true">
						<span className="gui-obo-session-tab gui-obo-session-tab--active" />
						<span className="gui-obo-session-tab" />
						<span className="gui-obo-session-tab gui-obo-session-tab--short" />
					</div>
				) : (
					<div className="gui-obo-main-bar" />
				)}
				<div className="gui-obo-split-panes grid min-h-0 flex-1 gap-1.5" aria-hidden="true">
					<div className="gui-obo-split-pane flex flex-col gap-1">
						<span className="gui-obo-mention-chip">
							<AtSignIcon size={9} />
							auth.ts
						</span>
						<span className="gui-obo-mini-line w-[92%]" />
						<span className="gui-obo-mini-line w-[68%]" />
					</div>
					<div className="gui-obo-split-pane gui-obo-split-pane--dock flex flex-col gap-1">
						<div className="gui-obo-dock-tabs flex gap-0.5">
							<span className="gui-obo-dock-tab gui-obo-dock-tab--active">
								{t("settings.onboardingStageDockDiff")}
							</span>
							<span className="gui-obo-dock-tab">{t("settings.onboardingStageDockFiles")}</span>
							<span className="gui-obo-dock-tab">{t("settings.onboardingStageDockTerm")}</span>
						</div>
						<span className="gui-obo-mini-line gui-obo-mini-line--accent w-[82%]" />
						<span className="gui-obo-mini-line w-[54%]" />
					</div>
				</div>
				<div className="gui-obo-swarm-rail" aria-hidden="true">
					<span className="gui-obo-swarm-node gui-obo-swarm-node--lead">
						{t("settings.onboardingStageSwarmLead")}
					</span>
					<span className="gui-obo-swarm-link" />
					<span className="gui-obo-swarm-node">{t("settings.onboardingStageSwarmWorkerA")}</span>
					<span className="gui-obo-swarm-node">{t("settings.onboardingStageSwarmWorkerB")}</span>
					<span className="gui-obo-swarm-node">{t("settings.onboardingStageSwarmVerify")}</span>
				</div>
			</div>
		);
	}
	if (step === 3) {
		// Chat — conversation mock.
		return (
			<div className="gui-obo-morph-fill gui-obo-morph-fill--chat">
				<div className="gui-obo-bubble gui-obo-bubble--user" />
				<div className="gui-obo-bubble gui-obo-bubble--assistant" />
				<div className="gui-obo-typing">
					<span />
					<span />
					<span />
				</div>
			</div>
		);
	}
	if (step === 4) {
		// Settings — toggle rows mock.
		return (
			<div className="gui-obo-morph-fill">
				<div className="gui-obo-setting-row">
					<div className="gui-obo-setting-label" />
					<div className="gui-obo-toggle gui-obo-toggle--on" />
				</div>
				<div className="gui-obo-setting-row">
					<div className="gui-obo-setting-label" />
					<div className="gui-obo-toggle" />
				</div>
				<div className="gui-obo-setting-row gui-obo-setting-row--open">
					<div className="gui-obo-setting-label" />
					<div className="gui-obo-setting-expand" />
				</div>
			</div>
		);
	}
	if (step === 5) {
		// Provider — the FIRST THREE rows of the same merged list the step
		// itself renders (configured first, brand mark + name + the same
		// status/action word). The preview mirrors the real catalog instead
		// of an invented one; until providers.list lands it shows the
		// skeleton lines rather than claiming providers that may not exist.
		const demoRows = demoProviders.slice(0, 3);
		return (
			<div className="gui-obo-morph-fill gui-obo-providers">
				<div className="gui-obo-demo-search">
					<Icon name="search" className="h-3 w-3" />
					<span>{t("settings.searchProviders2")}</span>
				</div>
				{demoRows.length === 0 ? (
					<div className="gui-obo-main-lines" />
				) : (
					demoRows.map(row => (
						<div key={row.id} className="gui-obo-provider-row">
							<span className="gui-obo-provider-logo" aria-hidden="true">
								<ModelBrandIcon provider={row.id} modelId="" size={13} />
							</span>
							<span className="gui-obo-provider-name">{row.name}</span>
							{row.kind === "configured" ? (
								<span className="gui-obo-provider-status">
									<Icon name="check" className="h-3 w-3" />
									{t("settings.configured")}
								</span>
							) : row.kind === "login" ? (
								<span className="gui-obo-demo-login">{t("settings.login")}</span>
							) : (
								<span className="gui-obo-demo-login">{t("general.importApiKey")}</span>
							)}
						</div>
					))
				)}
			</div>
		);
	}
	if (step === 7) {
		// Voice + Cross-device continuity trio (Desktop ↔ Phone/Foldable ↔ MatePad Edge PC).
		return (
			<div className="gui-obo-morph-fill gui-obo-companion-stage" aria-hidden="true">
				<div className="gui-obo-voice-preview">
					<span className="gui-obo-voice-preview-orb">
						<Icon name="mic" />
					</span>
					<div className="gui-obo-voice-preview-wave">
						{Array.from({ length: 7 }, (_, index) => (
							<i key={index} />
						))}
					</div>
				</div>
				<div className="gui-obo-sync-trio">
					<span className="gui-obo-sync-node">
						<LaptopIcon size={12} />
						<span>{t("settings.onboardingCompanionDesktop")}</span>
					</span>
					<span className="gui-obo-sync-beam" />
					<span className="gui-obo-sync-node gui-obo-sync-node--active">
						<SmartphoneIcon size={12} />
						<span>{t("settings.onboardingCompanionPhone")}</span>
					</span>
					<span className="gui-obo-sync-beam" />
					<span className="gui-obo-sync-node">
						<TabletIcon size={12} />
						<span>{t("settings.onboardingCompanionEdge")}</span>
					</span>
				</div>
			</div>
		);
	}
	// Step 6 — personalization: both display locations render the REAL
	// selected pet and decoration. Desktop mode gets its own pet-and-bubble
	// scene instead of leaving an empty composer where the pet used to be.
	if (companionPlacement === "desktop") {
		return (
			<div className="gui-obo-morph-fill gui-obo-pers-desktop" role="img" aria-label={t("settings.petModeDesktop")}>
				<div className="gui-obo-pers-desktop-bubble" aria-hidden="true">
					<span className="gui-obo-pers-desktop-title">{t("settings.petBubbleKindCompleted")}</span>
					<span className="gui-obo-pers-desktop-status">{t("settings.petBubblesCount", { count: 1 })}</span>
				</div>
				<div className="gui-obo-pers-desktop-pet" aria-hidden="true">
					<CompanionArt
						mood="rest"
						art={pet}
						size={48}
						scale={0.56}
						frozen
						gloss={decor.gloss}
						accessory={decor.accessory}
						body={decor.body}
						bead={decor.bead}
						beadSize={decor.beadSize}
					/>
				</div>
			</div>
		);
	}
	return (
		<div className="gui-obo-morph-fill gui-obo-morph-fill--chat">
			<div className="gui-obo-pers-row gui-obo-pers-row--user">
				<div className="gui-obo-bubble gui-obo-bubble--user" />
			</div>
			<div className="gui-obo-pers-row">
				<AgentAvatar size={20} />
				<div className="gui-obo-bubble gui-obo-bubble--assistant" />
			</div>
			<div className="gui-obo-pers-row">
				<AgentAvatar size={20} />
				<div className="gui-obo-pers-typing">
					<span />
					<span />
					<span />
				</div>
			</div>
			<div className="gui-obo-pers-composer">
				<div className="gui-obo-pers-input" />
				<div className="gui-obo-pers-pet" aria-hidden="true">
					<CompanionArt
						mood="rest"
						art={pet}
						size={16}
						frozen
						gloss={decor.gloss}
						accessory={decor.accessory}
						body={decor.body}
						bead={decor.bead}
						beadSize={decor.beadSize}
					/>
				</div>
			</div>
		</div>
	);
}

/**
 * Memory setup for the done step: one choice between the recommended on-device
 * pipeline and no memory, and an optional idle pass that stays off until the
 * person opts in. Missing preferences are written only when the user changes
 * them, so a skipped branch leaves the profile's memory settings untouched.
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
			<div className="gui-obo-preference">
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
						// Turning memory on selects the recommended backend; off keeps
						// the stored choice so toggling back restores it.
						const backend = next ? "local" : "off";
						onMemoryBackend(backend);
						write("memory.backend", backend);
					}}
				/>
			</div>
			{enabled && (
				<div className="gui-obo-preference">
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
				</div>
			)}
		</div>
	);
}

/** Feature bullets shown under promo-step bodies (steps 3–5). */
function FeatureList({ keys }: { keys: readonly TranslationKey[] }): ReactNode {
	return (
		<div className="gui-obo-features">
			{keys.map(key => (
				<div key={key} className="gui-obo-feature">
					<span className="gui-obo-feature-check">
						<Icon name="check" className="h-3.5 w-3.5" />
					</span>
					<span>{t(key)}</span>
				</div>
			))}
		</div>
	);
}

function SessionTabsSetup({ enabled, onChange }: { enabled: boolean; onChange(enabled: boolean): void }): ReactNode {
	return (
		<>
			<div className="gui-obo-preference">
				<div className="gui-obo-preference-copy">
					<div className="gui-obo-preference-label">
						<span>{t("settings.sessionTabs")}</span>
						<span className="gui-obo-recommended">{t("settings.onboardingRecommended")}</span>
					</div>
					<div className="gui-obo-preference-description">{t("settings.onboardingSessionTabsDescription")}</div>
				</div>
				<Switch
					checked={enabled}
					ariaLabel={t("settings.sessionTabs")}
					onChange={next => {
						tapFeedback();
						onChange(next);
					}}
				/>
			</div>
			{/* No feature bullet rail here (#W341): the workbench-shaped promo
			    list misdescribed what the switch does in Bot mode, so this
			    row now carries only the label, one honest sentence, and the
			    switch. */}
		</>
	);
}

/** Step 4 — provider setup: builtin OAuth/API-key rows + custom
 *  OpenAI-compatible form with a live connection test. */
function ProviderSetup({
	rpc,
	onDemoRows,
}: {
	rpc: RpcClient | null;
	/** Publishes the merged row list (id+kind) so the demo pane mirrors the
	 *  real catalog — the preview used to invent OpenAI/Claude/DeepSeek rows
	 *  that had nothing to do with what the daemon actually offers. */
	onDemoRows?(rows: DemoProviderRow[]): void;
}): ReactNode {
	const [tab, setTab] = useState<"builtin" | "custom">("builtin");
	const [builtins, setBuiltins] = useState<BuiltinProviderInfo[] | null>(null);
	const [apiProviders, setApiProviders] = useState<ApiProviderInfo[]>([]);
	// Custom form: the same CustomProviderForm the settings dialog renders, so
	// the guide and the settings page cannot drift apart again.
	const [customDraft] = useState(() => emptyCustomProviderDraft());
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [added, setAdded] = useState<{ name: string } | null>(null);
	// Connection test.
	const [testing, setTesting] = useState(false);
	const [testOk, setTestOk] = useState(false);
	// Login state machine is the shared useProviderLogin (below, after
	// loadProviders): this surface previously carried its own copy that
	// drifted — it dropped url/instructions on progress events and never
	// learned the device-code field.
	const [promptValue, setPromptValue] = useState("");
	const [copied, setCopied] = useState(false);
	// API-key import inline editor.
	const [importTarget, setImportTarget] = useState<ApiProviderInfo | null>(null);
	const [importValue, setImportValue] = useState("");
	const [importBusy, setImportBusy] = useState(false);
	// Multi-account credential menus (settings provider-card parity): per-
	// provider account list + single-open dropdown + portal-rendered anchors.
	const [credsByProvider, setCredsByProvider] = useState<Record<string, CredentialInfo[]>>({});
	const [credsMenu, setCredsMenu] = useState<string | null>(null);
	// Builtin provider list search (declared with the other hooks — before
	// the renderCredsMenu closure, so useHookAtTopLevel stays satisfied).
	const [providerQuery, setProviderQuery] = useState("");
	const credsAnchors = useRef(new Map<string, HTMLElement>());
	const { prompt } = usePrompt();
	// Close the credential menus on outside click / Escape (settings parity).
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
				| BuiltinProviderInfo[]
				| { oauth?: BuiltinProviderInfo[]; api?: ApiProviderInfo[] }
				| null;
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
			// Multi-account menus: fetch per-provider credentials for
			// everything logged-in / configured.
			const ids = [...oauth.filter(p => p.loggedIn).map(p => p.id), ...api.filter(p => p.configured).map(p => p.id)];
			const entries = await Promise.all(
				ids.map(async id => {
					try {
						const creds = await rpc.request<CredentialInfo[]>("providers.credentials", { providerId: id });
						return [id, creds ?? []] as [string, CredentialInfo[]];
					} catch (err) {
						// An empty list here reads as "no accounts"; keep the reason.
						console.warn("[gui] providers.credentials failed", id, err);
						return [id, []] as [string, CredentialInfo[]];
					}
				}),
			);
			const next: Record<string, CredentialInfo[]> = {};
			for (const [id, list] of entries) next[id] = list;
			setCredsByProvider(next);
			// Provider state changed (login/logout/import/add) — notify the
			// welcome recovery card (and any other readiness listener) so it
			// re-evaluates setup.status without waiting for a window refocus.
			window.dispatchEvent(new Event("musepi-gui-providers-changed"));
		} catch (err) {
			// The list is empty either way — name the failure so a broken
			// providers.list is not read as "no providers configured".
			console.error("[gui] providers.list failed", err);
			setBuiltins([]);
		}
	}, [rpc]);

	useEffect(() => {
		void loadProviders();
	}, [loadProviders]);

	// Shared login state machine (settings parity): auth/prompt/progress
	// envelopes merge append-only, device code included.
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

	// Remove exactly one stored credential (providers.logout with
	// credentialId) — the provider stays logged in until the last one goes.
	const logoutCredential = async (providerId: string, credentialId: number): Promise<void> => {
		if (!rpc) return;
		setCredsMenu(null);
		try {
			await logoutProvider(rpc, { providerId, credentialId });
			await loadProviders();
		} catch (err) {
			// The row stays; report the reason instead of pretending it went. A
			// logout is not a login flow, so it must not raise the auth dialog.
			reportRequestFailure(t("settings.logout"), err);
		}
	};

	// Remove every stored credential for the provider.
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

	// Credential note editing (multi-account labeling, settings parity).
	const editCredentialNote = async (
		providerId: string,
		credentialId: number,
		current: string | null,
	): Promise<void> => {
		if (!rpc) return;
		const note = await prompt({ title: t("general.credentialNote"), defaultValue: current ?? "" });
		if (note === null) return; // cancelled
		try {
			await rpc.request("providers.setCredentialNote", { providerId, credentialId, note });
			await loadProviders();
		} catch (err) {
			// The note did not persist; report instead of leaving the old one shown.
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

	// Multi-account logout menu (settings provider-card parity): account
	// list with per-credential note/remove, add-another-credential, logout
	// all. `onAddAnother` differs per provider kind (OAuth → login flow,
	// API-key → inline import editor).
	const renderCredsMenu = (id: string, onAddAnother: () => void): ReactNode => (
		<div className="relative shrink-0">
			<button
				type="button"
				className="gui-btn gui-btn-stop"
				ref={el => {
					if (el) credsAnchors.current.set(id, el);
					else credsAnchors.current.delete(id);
				}}
				aria-expanded={credsMenu === id}
				onClick={() => setCredsMenu(menu => (menu === id ? null : id))}
			>
				{t("settings.logout")}
				<Icon name="arrow-down-s" className="h-3 w-3 opacity-60" />
			</button>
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
						<button
							type="button"
							className="gui-btn gui-btn--icon"
							title={t("general.editCredentialNote")}
							aria-label={t("general.editCredentialNote")}
							onClick={() => void editCredentialNote(id, c.id, c.note ?? null)}
						>
							<Icon name="pencil" className="h-3 w-3" />
						</button>
						<button
							type="button"
							className="gui-btn gui-btn--icon"
							title={t("general.removeCredential")}
							aria-label={t("general.removeCredential")}
							onClick={() => void logoutCredential(id, c.id)}
						>
							<Icon name="delete-bin" className="h-3 w-3" />
						</button>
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

	// Builtin list: all providers (no cap), logged-in first, local search.
	// API-key-import rows join the SAME list (one scroll, one filter, one row
	// shape) — they used to sit in a separate "API 密钥导入" group under the
	// subscription rows, which read as two disconnected features.
	const q = providerQuery.trim().toLowerCase();
	const matchQ = (name: string): boolean => !q || name.toLowerCase().includes(q);
	// One merged row list: OAuth logins + key imports + already-configured
	// key providers, deduped by id (a provider that supports both login and
	// import shows ONE row whose action prefers login). `managed` marks rows
	// whose credential menu adds another key (API-configured rows) vs another
	// login (OAuth rows) — the menu's onAddAnother differs by source.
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
			if (map.has(p.id)) continue; // login flow exists — import reachable via it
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

	// Mirror the merged rows into the demo pane (unfiltered: the preview
	// shows the catalog as configured-first, not the search narrowing).
	// Keyed by a serialized signature so re-renders with identical rows do
	// not re-notify the parent.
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
			{/* The shared sliding segmented control, not a hand-rolled pair of
			 * buttons: the thumb tracks the pointer before the click, arrow keys
			 * and Home/End move it, and it is the same control every binary
			 * setting in the app uses. */}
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
									<button
										type="button"
										className="gui-btn gui-obo-provider-login"
										disabled={loginPending.includes(p.id)}
										onClick={() => void login(p.id)}
									>
										{t("settings.login")}
									</button>
								) : (
									<button type="button" className="gui-btn gui-obo-provider-login" onClick={p.addAnother}>
										{t("general.importApiKey")}
									</button>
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
								<button
									type="button"
									className="gui-btn gui-btn-approve"
									disabled={importBusy || !importValue.trim()}
									onClick={() => void importKey()}
								>
									{importBusy ? `${t("settings.saving")}…` : t("general.importApiKey")}
								</button>
								<button type="button" className="gui-btn gui-btn-ghost" onClick={() => setImportTarget(null)}>
									{t("settings.cancel")}
								</button>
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
							<button
								type="button"
								className="gui-btn gui-obo-test"
								disabled={testing || busy}
								onClick={() => void testConnection(draft)}
							>
								{testing ? `${t("settings.testing")}…` : t("settings.testConnection")}
							</button>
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

			{/* Conditional block → Reveal: the inline login panel grows and
			 * collapses the card instead of jumping, and its inputs keep their
			 * state while it is closed. */}
			<Reveal open={Boolean(loginState)}>
				{loginState && (
					<div className="gui-obo-login" role="dialog">
						<div className="gui-obo-login-title">{t("settings.authorizeBrowser")}</div>
						{loginState.url && (
							<div className="gui-obo-login-row">
								<a href={loginState.url} target="_blank" rel="noreferrer" className="gui-obo-login-url">
									{loginState.url}
								</a>
								<button
									type="button"
									className="gui-obo-login-copy"
									onClick={() => {
										void navigator.clipboard.writeText(loginState.url ?? "").catch(() => {});
										setCopied(true);
										window.setTimeout(() => setCopied(false), 1500);
									}}
								>
									{copied ? t("settings.linkCopied") : t("settings.copyLink")}
								</button>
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
									<button
										type="button"
										className="gui-btn gui-btn-approve"
										disabled={!promptValue.trim()}
										onClick={() => void submitLoginInput()}
									>
										{t("settings.confirmLogin")}
									</button>
									<button type="button" className="gui-btn gui-btn-ghost" onClick={() => void cancelLogin()}>
										{t("settings.cancel")}
									</button>
								</div>
							</>
						) : (
							<div className="flex gap-2">
								<button
									type="button"
									className="gui-btn gui-btn-approve"
									onClick={() => {
										dismissLogin();
										void loadProviders();
									}}
								>
									{t("settings.authorizationDone")}
								</button>
								<button type="button" className="gui-btn gui-btn-ghost" onClick={() => void cancelLogin()}>
									{t("settings.cancel")}
								</button>
							</div>
						)}
					</div>
				)}
			</Reveal>
		</div>
	);
}

/** Step 1 — language (first page: welcome + language). */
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

/** Language is a binary choice, so it is the shared segmented control too. */
const LANGUAGE_SEGMENTS: SegmentedOption<"zh-CN" | "en-US">[] = [
	{ value: "zh-CN", label: "中文" },
	{ value: "en-US", label: "English" },
];

/** Follow-system / light / dark with the same icons the settings page uses —
 * the theme-flip overlay morphs between these glyphs. */
const TYPE_THEME_SEGMENTS: SegmentedOption<ThemePreference>[] = [
	{ value: "system", label: t("settings.followSystem"), icon: MonitorIcon },
	{ value: "light", label: t("settings.light"), icon: SunIcon },
	{ value: "dark", label: t("settings.dark"), icon: MoonIcon },
];

/** One palette for both schemes vs one per scheme (settings parity). */
const THEME_MODE_SEGMENTS: SegmentedOption<"separate" | "unified">[] = [
	{ value: "separate", label: t("settings.themeModeSeparate") },
	{ value: "unified", label: t("settings.themeModeUnified") },
];

// Six chips share one row, so the custom entry uses the short label: the
// full "自定义强调色" wrapped to two lines and made that chip taller than its
// neighbours, which read as a different weight for the same control.
const ACCENT_OPTIONS = [
	{ id: "theme", key: "settings.accentTheme" },
	{ id: "brand", key: "settings.accentBrand" },
	{ id: "mono", key: "settings.accentMono" },
	{ id: "ocean", key: "settings.accentOcean" },
	{ id: "jade", key: "settings.accentJade" },
	{ id: "custom", key: "settings.customAccentShort" },
] as const;

/** Step 2 — appearance: scheme (dark/light/system), palette mode (one theme
 *  for both schemes, or one per scheme), the palette itself, and accent
 *  (follow-theme / brand/mono/ocean/jade + custom). Applied live through
 *  peer-client's theme module so the data-theme × data-color-scheme ×
 *  data-ui-theme × data-accent axes all stay in sync (same path as the
 *  settings page). The right-pane window preview recolors through the same
 *  CSS vars.
 *
 *  Every choice here is the shared Segmented or GuiSelect the settings page
 *  uses, so the primer cannot drift into a second control vocabulary. */
function AppearanceSetup(): ReactNode {
	const { preference, resolved, setPreference } = useThemePreference();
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
	const { accent, setAccent, customAccent, applyCustomAccent } = useAccentPreference();
	// Custom-accent picker popover (same app-styled panel as the settings).
	// No className — the panel root owns the card surface (see SettingsView).
	// Preview-first: opening snapshots the preference; edits stay local;
	// 「应用」 applies (veil); closing discards.
	const [pickerOpen, setPickerOpen] = useState(false);
	const [pickerPreview, setPickerPreview] = useState<string | null>(null);
	const { anchorRef: customAccentRef, renderMenu: renderAccentMenu } = useFloatingMenu(pickerOpen, setPickerOpen);
	// The palette on screen right now — the resolved scheme's pick.
	const schemePalette = resolved === "light" ? lightThemeId : darkThemeId;
	// A scheme-only preset (midnight under light, warm under dark…) is not in
	// the unified list; it stays selectable so the trigger never renders a raw
	// id, and picking a unified preset replaces it.
	// `UiThemeId` is a closed union, so the extra entry is typed by widening the
	// element rather than by casting the array.
	const withCurrent = (
		list: ReadonlyArray<{ id: UiThemeId; label: string }>,
		id: string,
	): Array<{ id: string; label: string }> => (list.some(p => p.id === id) ? [...list] : [...list, { id, label: id }]);
	const paletteOptions = withCurrent(UNIFIED_THEME_PRESETS, schemePalette);

	return (
		<div className="gui-obo-appearance">
			<div className="gui-obo-appearance-group">
				<span className="gui-obo-quick-label">{t("settings.interfaceTheme")}</span>
				<Segmented
					ariaLabel={t("settings.interfaceTheme")}
					value={preference}
					options={TYPE_THEME_SEGMENTS}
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
					options={THEME_MODE_SEGMENTS}
					onChange={next => {
						tapFeedback();
						setUnifiedMode(next === "unified");
					}}
				/>
			</div>
			{/* Unified: one palette drives both schemes. Separate: each scheme
			 * picks its own, exactly like the settings page. */}
			{unifiedMode ? (
				<div className="gui-obo-appearance-group">
					<span className="gui-obo-quick-label">{t("settings.unifiedTheme")}</span>
					<GuiSelect
						className="gui-obo-palette-select"
						ariaLabel={t("settings.unifiedTheme")}
						value={unifiedThemeId}
						onChange={next => {
							tapFeedback();
							setUnifiedTheme(next as UiThemeId);
						}}
						options={UNIFIED_THEME_PRESETS.map(p => ({
							value: p.id,
							label: t(THEME_PRESET_LABEL[p.id]),
						}))}
					/>
				</div>
			) : (
				/* The two picks are children of the mode above, not peers: one
				 * rail and one row express that, where three equal rows made the
				 * dependency read as three separate settings. */
				<div className="gui-obo-appearance-dependent">
					<div className="gui-obo-appearance-group">
						<span className="gui-obo-quick-label">{t("settings.lightTheme")}</span>
						<GuiSelect
							className="gui-obo-palette-select"
							ariaLabel={t("settings.lightTheme")}
							value={lightThemeId}
							onChange={next => {
								tapFeedback();
								setLightTheme(next as UiThemeId);
							}}
							options={withCurrent(LIGHT_THEME_PRESETS, lightThemeId).map(p => ({
								value: p.id,
								label: THEME_PRESET_LABEL[p.id as UiThemeId]
									? t(THEME_PRESET_LABEL[p.id as UiThemeId])
									: p.label,
							}))}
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
								setDarkTheme(next as UiThemeId);
							}}
							options={withCurrent(DARK_THEME_PRESETS, darkThemeId).map(p => ({
								value: p.id,
								label: THEME_PRESET_LABEL[p.id as UiThemeId]
									? t(THEME_PRESET_LABEL[p.id as UiThemeId])
									: p.label,
							}))}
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
								className={`gui-obo-appearance-card${accent === opt.id ? " gui-obo-appearance-card--active" : ""}`}
								onClick={() => {
									tapFeedback();
									if (isCustom) {
										// Open only — no accent switch, no veil; the
										// card edits a local preview, apply happens via
										// the card buttons (settings parity).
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
									// The theme swatch must read the theme's own accent, not a
									// data-accent-scoped literal (which would self-influence).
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
	/** @deprecated Login envelopes are consumed by useProviderLogin's own subscription now. */
	providerEvent?: StreamEvent | null;
	/** Slot renderer passed through to the import branch (see SlotHostProps). */
	slotHost?: ComponentType<SlotHostProps>;
}): ReactNode {
	const _locale = useLocale();
	const [open, setOpen] = useState(onboardingPending);
	const [step, setStep] = useState(0);
	const [stepDir, setStepDir] = useState<"fwd" | "back">("fwd");
	const [selectedEngine, setSelectedEngine] = useState<OnboardingEngineId>("native");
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
	// First run recommends session tabs; a manual replay reads the current
	// preference instead of silently turning the feature on again.
	const [sessionTabsEnabled, setSessionTabsEnabledState] = useState(() =>
		readSessionTabsEnabled(open && onboardingPending()),
	);
	// Preserve the voice-model choice while the voice step is unmounted.
	const [voiceModelKey, setVoiceModelKey] = useState("");
	// The completion step opens on the feature tour so current workflows are
	// visible without hunting through the optional setup accordions. The Enter
	// spine still goes straight to finish; branch controls keep their own Enter.
	const [branch, setBranch] = useState<"import" | "personalize" | "features" | "design" | "memory" | null>("features");
	// Memory choices made in the done step's branch. They start from the daemon's
	// current values and are written on change only, so opening and closing the
	// branch never rewrites a profile the person did not touch.
	const [memoryBackend, setMemoryBackend] = useState("off");
	/** The provider step's merged row list, mirrored into the demo pane. */
	const [demoProviders, setDemoProviders] = useState<DemoProviderRow[]>([]);
	const [memoryIdleEnqueue, setMemoryIdleEnqueue] = useState(false);
	useEffect(() => {
		if (!open || !rpc) return;
		let alive = true;
		void rpc
			.request<Record<string, unknown>>("settings.get", {
				keys: ["memory.backend", "memory.idleEnqueueEnabled"],
			})
			.then(values => {
				if (!alive) return;
				const backend = values?.["memory.backend"];
				if (typeof backend === "string") setMemoryBackend(backend);
				if (typeof values?.["memory.idleEnqueueEnabled"] === "boolean") {
					setMemoryIdleEnqueue(values["memory.idleEnqueueEnabled"]);
				}
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [open, rpc]);
	// Pet display mode shared by the personalize step's controls (left) and
	// the chat preview (right): "desktop" hides the pet from the preview's
	// composer — it lives in its own desktop window there.
	const [persCompanionPlacement, setPersCompanionPlacement] = useState<"input" | "desktop">(() => {
		try {
			return localStorage.getItem("musepi-gui-pet-mode") === "desktop" ? "desktop" : "input";
		} catch {
			return "input";
		}
	});
	// Stay mounted through the exit (Pop/DialogFrame parity): closing plays
	// the fade-out before unmounting, so close animates instead of cutting.
	const [closing, setClosing] = useState(false);
	// Two-phase enter: the 24px frosted backdrop paints at opacity 0 first
	// so it composites before gui-fade-in (mount-frame animation on a
	// backdrop-filter element kills the frost — gui/implementation.md §6.5).
	const enteredCls = useTwoPhaseEnter(open);
	const overlayRef = useModalFocus<HTMLDivElement>(open);
	// Hand-rolled modal (not DialogFrame): mark the root so shell chrome
	// behind the scrim — the sidebar fold toggle and its tooltip — hides
	// instead of floating over the primer (#W306).
	useGuiModalOpen(open);

	const requestClose = useCallback((): void => {
		setClosing(true);
		setTimeout(() => {
			setOpen(false);
			setClosing(false);
		}, ONBOARDING_EXIT_MS);
	}, []);

	// Settings footer 引导 button reopens the primer on demand. Optional
	// `detail.step` (0-based) lands directly on one step — the welcome
	// recovery card uses it to jump straight to provider setup.
	useEffect(() => {
		const onOpen = (e: Event): void => {
			const raw = (e as CustomEvent<{ step?: number }>).detail?.step;
			const step = typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw < STEPS.length ? raw : 0;
			setStep(step);
			setSessionTabsEnabledState(readSessionTabsEnabled());
			setClosing(false);
			setOpen(true);
		};
		window.addEventListener("musepi-open-onboarding", onOpen);
		return () => window.removeEventListener("musepi-open-onboarding", onOpen);
	}, []);

	const finish = useCallback((): void => {
		// First-run detection BEFORE writing DONE_KEY: a brand-new user has
		// no "previous version" to compare — the what's-new announcement is
		// meaningless noise right after onboarding, so the event carries
		// firstRun and AnnouncementOverlay skips this session (it shows
		// normally from the next launch onward).
		let firstRun = false;
		try {
			firstRun = localStorage.getItem(DONE_KEY) === null;
		} catch {
			// ignore
		}
		setSessionTabsEnabled(sessionTabsEnabled);
		try {
			localStorage.setItem(DONE_KEY, "1");
		} catch {
			// ignore
		}
		requestClose();
		// First-run flow continues into the what's-new announcement when one
		// is pending (AnnouncementOverlay listens for this) — after the exit
		// animation, so the announcement fades in over the settled screen.
		setTimeout(
			() => window.dispatchEvent(new CustomEvent("musepi-onboarding-finished", { detail: { firstRun } })),
			ONBOARDING_EXIT_MS + 40,
		);
	}, [requestClose, sessionTabsEnabled]);

	// Keyboard priority: while the primer is up, Enter advances (next step /
	// finish) and Escape steps back / closes on the first step — the page
	// behind (composer) must not swallow them. Inputs keep their own Enter
	// (import key / login prompt), so the handler skips text fields. Nested
	// dialogs retain keyboard ownership until they close.
	useEffect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent): void => {
			const overlay = overlayRef.current;
			if (!overlay || !isTopModal(overlay)) return;
			const t = e.target as HTMLElement | null;
			const typing =
				t &&
				(t.tagName === "INPUT" ||
					t.tagName === "TEXTAREA" ||
					t.tagName === "SELECT" ||
					t.tagName === "BUTTON" ||
					t.isContentEditable);
			if (e.key === "Enter" && !typing) {
				e.preventDefault();
				e.stopPropagation();
				if (step === STEPS.length - 1) finish();
				else goToStep(step + 1);
			} else if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				if (step > 0) goToStep(step - 1);
				else requestClose();
			}
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [open, step, finish, requestClose, goToStep, overlayRef]);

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
		>
			<div className="gui-onboarding-aurora" aria-hidden="true" />
			<div className={`gui-onboarding-card gui-liquid-glass${closing ? " gui-onboarding-card--closing" : ""}`}>
				<div className="gui-onboarding-topbar">
					<span className="gui-onboarding-badge">{t("settings.onboardingBadge")}</span>
					<button
						type="button"
						className="gui-onboarding-close"
						aria-label={t("settings.close")}
						onClick={() => {
							tapFeedback();
							finish();
						}}
					>
						<Icon name="close" className="h-4 w-4" />
					</button>
				</div>
				<div className="gui-onboarding-grid">
					<div className="gui-onboarding-pane">
						{/* Icon and heading share one row: the icon is an anchor, not a
						 * masthead, so the vertical budget goes to the step content.
						 * NOTE: the pane itself must NOT remount on step change —
						 * key={step} would unmount MorphIcon and kill the morph
						 * transition (icon snaps). Children that need re-entry
						 * animations carry their own step keys. */}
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
						{/* Step content scrolls inside the pane (provider config is
						 * tall); dots + actions stay pinned. Main spine = 5 steps;
						 * the optional branches (import/personalize/feature tour)
						 * live in the done step's accordion and never block Enter. */}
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
										<div className="gui-obo-acp-note">
											<CpuIcon size={13} />
											<span>{t("settings.onboardingEngineAcpHint")}</span>
										</div>
									</>
								)}
								{step === 2 && (
									<>
										<SessionTabsSetup
											enabled={sessionTabsEnabled}
											onChange={enabled => {
												setSessionTabsEnabledState(enabled);
												setSessionTabsEnabled(enabled);
											}}
										/>
										<div className="gui-obo-cap-card mt-2.5 flex flex-col gap-2">
											<div className="gui-obo-section-lbl">{t("settings.onboardingWorkbenchTitle")}</div>
											<div className="flex flex-col gap-1.5">
												<span className="gui-obo-cap-item flex items-center gap-1.5 text-[12px]">
													<LayoutGridIcon size={12} />
													<span>{t("settings.onboardingWorkbenchSplit")}</span>
												</span>
												<span className="gui-obo-cap-item flex items-center gap-1.5 text-[12px]">
													<AtSignIcon size={12} />
													<span>{t("settings.onboardingWorkbenchMention")}</span>
												</span>
												<span className="gui-obo-cap-item flex items-center gap-1.5 text-[12px]">
													<GitBranchIcon size={12} />
													<span>{t("settings.onboardingWorkbenchSwarm")}</span>
												</span>
											</div>
										</div>
										<div className="mt-3 flex flex-col gap-2.5">
											<div className="gui-obo-section-lbl">{t("settings.onboardingInterfaceLayout")}</div>
											<InterfaceLayoutPicker compact onChange={setInterfaceLayoutState} />
											<div className="gui-obo-toggle-row">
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
											</div>
											<div className="gui-obo-toggle-row">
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
											</div>
										</div>
									</>
								)}
								{step === 3 && (
									<>
										<OnboardingVoiceSetup
											rpc={rpc}
											selectedKey={voiceModelKey}
											onSelectedKey={setVoiceModelKey}
										/>
										<div className="gui-obo-cap-card gui-obo-craft-card mt-2.5 flex flex-col gap-2">
											<div className="gui-obo-section-lbl">{t("settings.onboardingCompanionTitle")}</div>
											<p className="m-0 text-[11.5px] leading-relaxed text-[var(--color-text-muted)]">
												{t("settings.onboardingCompanionDesc")}
											</p>
											<div className="gui-obo-kbd-grid">
												{ONBOARDING_SHORTCUTS.map(item => (
													<div key={item.keys} className="flex items-center gap-1.5 text-[11.5px]">
														<kbd className="gui-obo-kbd">{item.keys}</kbd>
														<span>{t(item.labelKey)}</span>
													</div>
												))}
											</div>
										</div>
									</>
								)}
								{step === 4 && (
									<>
										<div
											className="mb-2.5 flex flex-wrap gap-1.5"
											aria-label={t("settings.onboardingSummaryLabel")}
										>
											<span className="gui-obo-summary-chip">
												{interfaceLayout === "knowledge"
													? t("settings.onboardingSummaryLayoutKnowledge")
													: t("settings.onboardingSummaryLayoutEngineering")}
											</span>
											<span className="gui-obo-summary-chip">
												{sessionTabsEnabled
													? t("settings.onboardingSummaryTabsOn")
													: t("settings.onboardingSummaryTabsOff")}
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
											{/* Design mode — the newest capability: tell people it exists and how
											 *  to reach it, before they conclude MusePi only writes code. */}
											<div className="gui-obo-branch">
												<button
													type="button"
													className="gui-obo-branch-head"
													aria-expanded={branch === "design"}
													onClick={() => {
														tapFeedback();
														setBranch(b => (b === "design" ? null : "design"));
													}}
												>
													<Icon name="sparkling" className="h-4 w-4" />
													<span className="flex-1 text-left">{t("settings.onboardingBranchDesign")}</span>
													<Icon
														name="arrow-down-s"
														className={`h-4 w-4 opacity-60${branch === "design" ? " rotate-180" : ""}`}
													/>
												</button>
												<Reveal open={branch === "design"}>
													<div className="flex flex-col gap-2">
														<p className="text-[13px] leading-5 text-[var(--color-text-muted)]">
															{t("settings.onboardingBranchDesignBody")}
														</p>
														<p className="text-[13px] leading-5 text-[var(--color-text-muted)]">
															{t("settings.onboardingBranchDesignEntries")}
														</p>
													</div>
												</Reveal>
											</div>
											{/* Memory — offered here rather than as its own spine step: most people
											 *  never need to look at it on day one, and the recommended default
											 *  is one toggle away. */}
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
											<div className="gui-obo-branch">
												<button
													type="button"
													className="gui-obo-branch-head"
													aria-expanded={branch === "features"}
													onClick={() => {
														tapFeedback();
														setBranch(b => (b === "features" ? null : "features"));
													}}
												>
													<Icon name="sparkling" className="h-4 w-4" />
													<span className="flex-1 text-left">
														{t("settings.onboardingBranchFeatures")}
													</span>
													<Icon
														name="arrow-down-s"
														className={`h-4 w-4 opacity-60${branch === "features" ? " rotate-180" : ""}`}
													/>
												</button>
												<Reveal open={branch === "features"}>
													<div className="flex flex-col gap-3">
														<div className="gui-obo-pillar-grid">
															{ONBOARDING_PILLARS.map(pillar => {
																const PillarIcon = pillar.icon;
																return (
																	<div
																		key={pillar.id}
																		className="gui-obo-pillar-card flex flex-col gap-1"
																	>
																		<div className="flex items-center gap-1.5">
																			<span className="gui-obo-pillar-ico" aria-hidden="true">
																				<PillarIcon size={13} />
																			</span>
																			<span className="text-[12px] font-semibold">
																				{t(pillar.titleKey)}
																			</span>
																		</div>
																		<p className="m-0 text-[11px] leading-snug text-[var(--color-text-muted)]">
																			{t(pillar.descKey)}
																		</p>
																	</div>
																);
															})}
														</div>
														{(["settings.onboardingTitle4", "settings.onboardingTitle5"] as const).map(
															k => (
																<div key={k}>
																	<div className="mb-1 text-[13px] font-medium">{t(k)}</div>
																	<FeatureList
																		keys={
																			PROMO_FEATURES[
																				k === "settings.onboardingTitle4"
																					? "settings.onboardingStep4"
																					: "settings.onboardingStep5"
																			]
																		}
																	/>
																</div>
															),
														)}
													</div>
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
								<button
									type="button"
									className="gui-btn gui-btn-ghost"
									onClick={() => {
										tapFeedback();
										goToStep(step - 1);
									}}
								>
									{t("settings.back")}
								</button>
							)}
							<button
								type="button"
								className="gui-btn gui-btn-primary gui-onboarding-next"
								onClick={() => {
									tapFeedback();
									if (!last) goToStep(step + 1);
									else finish();
								}}
							>
								<span>{last ? t("settings.getStarted") : t("settings.next")}</span>
								<Icon name="arrow-right" className="h-4 w-4" />
							</button>
						</div>
					</div>
					<div className="gui-onboarding-visual">
						{/* Demo index remap (DEMO_STEP): the demo vocabulary still
						 * speaks the original 8 steps — appearance for the merged
						 * first step, provider for model setup, session tabs for the preference
						 * step, and chat for done. Personalization switches to its live pet demo. */}
						<StepDemo
							step={branch === "personalize" && last ? 6 : (DEMO_STEP[step] ?? 0)}
							stepIndex={step}
							companionPlacement={persCompanionPlacement}
							sessionTabsEnabled={sessionTabsEnabled}
							demoProviders={demoProviders}
							selectedEngine={selectedEngine}
							onSelectEngine={setSelectedEngine}
						/>
					</div>
				</div>
			</div>
		</div>
	);
}
