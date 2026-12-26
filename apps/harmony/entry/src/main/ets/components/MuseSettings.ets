import { BusinessError, deviceInfo, pasteboard } from '@kit.BasicServicesKit';
import {
	ColorMetrics,
	LengthMetrics,
	SubHeader,
	TextModifier,
	UIContext,
	uiMaterial,
	CapsuleSegmentButtonV2,
	SegmentButtonV2ItemOptions,
	SegmentButtonV2Items,
} from '@kit.ArkUI';
import { bundleManager, common } from '@kit.AbilityKit';
import { accessibility } from '@kit.AccessibilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { webview } from '@kit.ArkWeb';
import { notificationManager } from '@kit.NotificationKit';
import {
	HdsColorPicker,
	HdsNavigation,
	HdsNavigationTitleMode,
	ScrollEffectType,
} from '@kit.UIDesignKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { PrefsStore } from '../common/prefs';
import {
	HarmonyThemeSurfacePalette,
	activeThemePalette,
	shiftThemeHex,
	themeHexWithAlpha,
} from '../common/theme-palette';
import { inkOn } from '../common/contrast';
import {
	FONT_SCALE_STOP_STRINGS,
	effectiveFontScaleStep,
	fontScaleStepOf,
	resolveSystemFontStep,
	scaledFontSize,
} from '../common/font-scale';
import { triggerHaptic } from '../common/haptics';
import { applyAppLanguage, getBuiltinVmStrings, BuiltinVmUiStrings } from '../common/locale';
import {
	MuseSpeechEngine,
	MuseSpeechRecognizer,
	MuseTextReaderController,
	SpeechEngineSnapshot,
	SpeechRecognizerSnapshot,
	SpeechVoiceOption,
	clampSpeechPitch,
	clampSpeechSpeed,
	parseSpeechRate,
	resolveEffectiveSpeechParams,
	resolveSpeechLanguage,
	resolveSpeechVoiceParams,
} from '../common/speech-engine';
import {
	AI_SETTINGS_QUICK_PROMPTS_EN,
	AI_SETTINGS_QUICK_PROMPTS_ZH,
	DEFAULT_SEARCH_AGENT_MODEL,
	LocalSettingIntent,
	SEARCH_AGENT_MODEL_PRESETS,
	SETTINGS_QUICK_SUGGESTIONS,
	SearchAgentModelPreset,
	SettingsActionableMeta,
	SettingsAgentProposal,
	SettingsAgentResponse,
	SettingsCategoryId,
	SettingsProposalOptionMeta,
	SettingsQuickSuggestion,
	SettingsSearchEntry,
	formatSearchAgentModelLabel,
	formatSettingOptionLabel,
	formatSettingTitle,
	getActionableSettingMeta,
	matchLocalSettingIntent,
	normalizeSearchAgentModel,
	parseSettingsAgentResponse,
	searchSettingsCatalog,
	settingsEntriesForCategory,
} from '../common/settings-search';
import {
	formatAuthMethodsSummary,
	probeSystemAuthAvailability,
} from '../common/user-auth';
import { MuseModelsUsage } from './MuseModelsUsage';
import {
	BuiltinVmEngineInfo,
	BuiltinVmMeta,
	DEFAULT_LOCAL_LINUX_PORTS,
	DEFAULT_MIRROR_PROBE_TIMEOUT_MS,
	LOCAL_RUNTIME_CONTAINER_ARCH,
	LOCAL_RUNTIME_CONTAINER_DISTRO,
	LOCAL_RUNTIME_MIRRORS,
	LOCAL_RUNTIME_VM_APPROX_BYTES,
	LOCAL_RUNTIME_VM_DEFAULT_MEMORY_MB,
	LOCAL_RUNTIME_VM_DEFAULT_PORT,
	LOCAL_RUNTIME_VM_SHA256,
	LocalLinuxProbeResult,
	LocalRuntimeDownloadHandle,
	LocalRuntimeDownloadProgress,
	LocalRuntimeMirrorPreset,
	LocalRuntimeMirrorProbe,
	LocalRuntimeMirrorRaceResult,
	LocalRuntimeStorageInfo,
	RuntimeFormFactorInfo,
	bootstrapBuiltinVmGuest,
	buildLocalLinuxBootstrapCommand,
	buildLocalLinuxWsUrl,
	buildOpenEulerBootstrapCommand,
	clearLocalRuntimeImage,
	downloadAndExtractBuiltinVmImage,
	downloadLocalRuntimeImage,
	execInBuiltinVm,
	expectedSha256ForMirror,
	formatSha256Prefix,
	getBuiltinVmInfo,
	getLocalRuntimeStorageInfo,
	parseCustomMirrorUrl,
	parseLocalLinuxPort,
	probeLocalLinuxDaemon,
	probeLocalRuntimeMirrors,
	readBuiltinVmLogs,
	readBuiltinVmMeta,
	readSavedCustomMirrorUrl,
	readSavedLocalLinuxPort,
	readSavedLocalRuntimeMirrorId,
	removeBuiltinVm,
	resolveLocalRuntimeImageUrl,
	resolveMirrorPresets,
	resolveRuntimeFormFactor,
	startBuiltinVm,
	stopBuiltinVm,
	writeSavedCustomMirrorUrl,
	writeSavedLocalLinuxPort,
	writeSavedLocalRuntimeMirrorId,
} from '../common/local-runtime';
import { isFreeformWindowStatus } from '../common/window-model';
import { WindowState, windowState } from '../common/window-state';

const TAG: string = 'MuseSettings';
const DOMAIN: number = 0x0000;
/**
 * Clearance for the navigation title bar, in vp.
 *
 * The bar is an overlay, not a layout row: content that does not reserve this
 * rides under the title. 96vp stays clear in FREE title mode on phones.
 */
const TITLE_BAR_SPACE: number = 96;

/** Stops of the voice pickers and 5-stop font-scale slider. */
const VOICE_STYLES: string[] = ['default', 'concise', 'warm'];
const VOICE_LOCALES: string[] = ['system', 'zh-CN', 'en-US'];
const FONT_SCALE_STOPS: string[] = FONT_SCALE_STOP_STRINGS;

/** Entries the cache walk may visit in one pass to keep UI responsive. */
const WALK_LIMIT: number = 2000;

/** One level of the settings stack entering. Shared with Index for back key. */
export function animateSettingsPush(ctx: UIContext, apply: () => void): void {
	ctx.animateTo({ duration: 220, curve: Curve.FastOutSlowIn }, apply);
}

/** One preset of the accent row, resolved by the page. */
interface AccentSwatch {
	id: string;
	hex: string;
	label: Resource;
}

/** One immersive material tier option. */
interface MaterialOptionItem {
	id: string;
	label: Resource;
	desc: Resource;
	bars: number;
}

/** One language selection row with native endonym. */
interface LanguageOptionItem {
	code: string;
	nativeLabel: Resource;
	subLabel: Resource;
}

/** Shape of the diagnostics blob. */
interface DiagnosticsPayload {
	app: string;
	version: string;
	api: string;
	device: string;
	deviceType: string;
	theme: string;
	accent: string;
	fontScale: string;
	locale: string;
	tabBarMaterial: string;
	wide: string;
	localRuntime: string;
}

function capsuleItems(labels: Resource[]): SegmentButtonV2Items {
	const items: SegmentButtonV2ItemOptions[] = [];
	for (const label of labels) {
		items.push({ text: label });
	}
	return new SegmentButtonV2Items(items);
}

const MATERIAL_OPTIONS: MaterialOptionItem[] = [
	{ id: '0', label: $r('app.string.material_regular'), desc: $r('app.string.material_regular_desc'), bars: 4 },
	{ id: '1', label: $r('app.string.material_balanced'), desc: $r('app.string.material_balanced_desc'), bars: 3 },
	{ id: '2', label: $r('app.string.material_thin'), desc: $r('app.string.material_thin_desc'), bars: 2 },
	{ id: '3', label: $r('app.string.material_ultra'), desc: $r('app.string.material_ultra_desc'), bars: 1 },
];

const LANGUAGE_OPTIONS: LanguageOptionItem[] = [
	{ code: 'zh-CN', nativeLabel: $r('app.string.language_zh_native'), subLabel: $r('app.string.language_zh_sub') },
	{ code: 'en-US', nativeLabel: $r('app.string.language_en'), subLabel: $r('app.string.language_en_sub') },
];

class SectionTitleModifier extends TextModifier {
	ink: ResourceColor = '#9C9AA1';
	titleSize: number = 13;

	applyNormalAttribute(instance: TextAttribute): void {
		instance
			.fontSize(this.titleSize)
			.fontWeight(FontWeight.Medium)
			.fontColor(this.ink);
	}
}

/**
 * Native HarmonyOS Settings overlay (ArkUI V2).
 *
 * Every subpage follows the unified "Code Workbench" native grammar:
 * colored squircle `SymbolGlyph` badges, elevated `22vp` immersive cards with
 * `0.5vp` hairline borders, Hero header cards with live status pills, and
 * native HarmonyOS controls (`CapsuleSegmentButtonV2`, `Toggle`, `Slider`,
 * `HdsColorPicker`, `Progress`).
 */
@ComponentV2
export struct MuseSettings {
	@Param open: boolean = false;
	@Param themeDark: boolean = true;
	@Param insetTop: number = 0;
	@Param bottomReserve: number = 0;
	@Param insetLeft: number = 0;
	@Param titleButtonsReserve: number = 0;
	@Param palette: string = '{}';
	@Param themePalette: HarmonyThemeSurfacePalette | null = null;
	@Param systemFontScale: number = 1.0;
	@Param wide: boolean = false;
	@Event onPref: (key: string, value: string) => void = () => {};
	@Event onCustomAccent: (hex: string) => void = () => {};
	@Event onOpenSessions: () => void = () => {};
	@Event onGoConnect: () => void = () => {};
	@Event onClearWebData: () => void = () => {};
	@Event onLeaveSession: () => void = () => {};
	@Event onTestNotify: () => void = () => {};
	@Event onConnectLocalLinux: (wsUrl: string, port: number) => void = () => {};
	@Event onReplayOnboarding: () => void = () => {};
	@Event onAskSettingsAgent: (prompt: string, model: string) => void = () => {};
	@Event onCancelSettingsAgent: () => void = () => {};
	@Param aiResultJson: string = '';
	@Param aiResultSeq: number = 0;
	@Param sessionCount: number = 0;
	@Param currentHostLabel: string = '';
	@Param savedHostsJson: string = '[]';
	@Param nearbyLanCount: number = 0;
	@Event onSwitchHost: (id: string) => void = () => {};
	@Event onRenameHost: (id: string) => void = () => {};
	@Event onForgetHost: (id: string) => void = () => {};
	@Param page: string = 'hub';
	@Event onNavigate: (page: string) => void = () => {};
	@Event onClose: () => void = () => {};

	@Local theme: string = 'system';
	@Local accent: string = 'theme';
	@Local customAccent: string = '#D9A441';
	@Local fontScale: string = '15';
	@Local fontFollowSystem: boolean = false;
	@Local locale: string = 'zh-CN';
	@Local material: string = '0';
	@Local requireAuth: boolean = false;
	@Local authAvailable: boolean = false;
	@Local authMethods: string[] = [];
	@Local version: string = '';
	@Local notificationsOn: boolean = false;
	@Local notifyOnFinish: boolean = true;
	@Local notifyDnd: boolean = false;
	@Local voiceStyle: string = 'default';
	@Local voiceLocale: string = 'system';
	@Local cacheBytes: number = -1;
	@Local measuring: boolean = false;
	private walked: number = 0;
	@Local paneW: number = 0;
	private paneDragFrom: number = 0;
	@Local paneDragging: boolean = false;

	/** Local Linux Runtime (127.0.0.1) loopback probe state. */
	@Local localProbing: boolean = false;
	@Local localResult: LocalLinuxProbeResult | null = null;
	@Local localSavedPort: number | null = null;
	@Local localPortDraft: string = '';
	@Local localPortInvalid: boolean = false;
	@Local localDistro: string = 'alpine';
	@Local localCopied: boolean = false;
	@Local openEulerCopied: boolean = false;
	private localProbeGen: number = 0;
	private winState: WindowState = windowState();

	/** Smart Mirror selector & on-demand image manager state. */
	@Local mirrorSelectedId: string = 'auto';
	@Local mirrorCustomUrl: string = '';
	@Local mirrorCustomDraft: string = '';
	@Local mirrorCustomInvalid: boolean = false;
	@Local mirrorRacing: boolean = false;
	@Local mirrorRaceResult: LocalRuntimeMirrorRaceResult | null = null;
	private mirrorRaceGen: number = 0;

	/** On-demand sandbox image storage & download progress. */
	@Local runtimeStorage: LocalRuntimeStorageInfo | null = null;
	@Local runtimeDownloading: boolean = false;
	@Local runtimeDownloadPercent: number = 0;
	@Local runtimeDownloadReceived: number = 0;
	@Local runtimeDownloadTotal: number = 0;
	@Local runtimeDownloadStage: string = '';
	@Local runtimeDownloadError: string = '';
	private runtimeDownloadHandle: LocalRuntimeDownloadHandle | null = null;

	/** Built-in TinyEMU RISC-V 64 Linux VM state & visible-only log polling. */
	@Local vmInfo: BuiltinVmEngineInfo = {
		available: false,
		engine: 'TinyEMU',
		arch: 'riscv64',
		abi: '',
		running: false,
		booted: false,
		forwardPort: 0,
		logCount: 0,
	};
	@Local vmMeta: BuiltinVmMeta | null = null;
	@Local vmLogs: string[] = [];
	@Local vmDownloading: boolean = false;
	@Local vmDownloadPercent: number = 0;
	@Local vmDownloadReceived: number = 0;
	@Local vmDownloadTotal: number = LOCAL_RUNTIME_VM_APPROX_BYTES;
	@Local vmDownloadStage: string = '';
	@Local vmDownloadError: string = '';
	@Local vmStarting: boolean = false;
	@Local vmStopping: boolean = false;
	@Local vmChecking: boolean = false;
	@Local vmCheckOutput: string = '';
	@Local vmCheckOk: boolean = false;
	private vmDownloadHandle: LocalRuntimeDownloadHandle | null = null;
	private vmPollTimer: number = -1;
	private vmBootstrapAttempted: boolean = false;
	private vmLogScroller: Scroller = new Scroller();

	/** Diagnostics copy button confirmation state. */
	@Local diagCopied: boolean = false;

	/** CoreSpeechKit TTS engine live status, speaker discovery & preview state. */
	@Local speechState: string = 'idle';
	@Local speechLanguage: string = 'zh-CN';
	@Local speechVoiceCount: number = 0;
	@Local speechVoices: SpeechVoiceOption[] = [];
	@Local speechSpeed: number = 1.0;
	@Local speechPitch: number = 1.0;
	@Local speechPerson: number = -1;
	@Local speechLastError: string = '';
	private speechEngine: MuseSpeechEngine = new MuseSpeechEngine();

	/** SpeechKit TextReader native read-aloud controller state. */
	@Local textReaderAvailable: boolean = false;
	@Local textReaderState: string = 'idle';
	private textReaderController: MuseTextReaderController = new MuseTextReaderController();

	/** CoreSpeechKit speechRecognizer voice input probe & live dictation test state. */
	@Local asrState: string = 'idle';
	@Local asrLanguages: string[] = [];
	@Local asrTranscript: string = '';
	@Local asrLastError: string = '';
	private speechRecognizerEngine: MuseSpeechRecognizer = new MuseSpeechRecognizer();

	/** Shared-element geometryTransition id for phone hub -> subpage hero drill-in. */
	@Local drillHeroGeoId: string = '';

	/** GPU-compositor breathing/wave/pulse driver active ONLY while a detail section is open. */
	@Local heroStagePulse: boolean = false;
	private heroStageGen: number = 0;

	/** Settings search query, AI assistant helper model, and inline model picker state. */
	@Local settingsQuery: string = '';
	@Local searchAgentModel: string = DEFAULT_SEARCH_AGENT_MODEL;
	@Local searchModelPickerOpen: boolean = false;
	@Local searchModelDraft: string = '';

	/** Explicit Agent-First lifecycle state: idle | thinking | proposal | answer | navigate | offline | error. */
	@Local aiState: string = 'idle';
	@Local aiSubmittedQuery: string = '';
	@Local aiReply: string = '';
	@Local aiModelUsed: string = '';
	@Local aiErrorCode: string = '';
	@Local aiNavSection: string = '';
	@Local aiProposals: SettingsAgentProposal[] = [];
	@Local aiDraftValues: Record<string, string> = {};
	@Local aiApplied: boolean = false;
	@Local aiFallbackAvailable: boolean = false;

	/** Smooth theme & accent cross-fade transition veil state. */
	@Local themeFadeOpacity: number = 0;
	@Local themeFadeColor: ResourceColor = '#FF0E0F12';
	private themeFadeGen: number = 0;

	/** Live trailing badge readouts pushed back from MuseModelsUsage. */
	@Local providersBadge: string = '';
	@Local defaultModelBadge: string = '';
	@Local usageBadge: string = '';

	private selectedLabel: string = '';

	aboutToAppear(): void {
		try {
			const res = this.getUIContext().getHostContext()?.resourceManager;
			if (res) {
				this.selectedLabel = res.getStringSync($r('app.string.a11y_selected').id);
			}
		} catch (e) {
			this.selectedLabel = '';
		}
		this.theme = PrefsStore.get('theme', 'system');
		this.accent = PrefsStore.get('accent', 'theme');
		const storedCustom = PrefsStore.get('accentCustom', '');
		if (/^#[0-9a-fA-F]{6}$/.test(storedCustom)) {
			this.customAccent = storedCustom;
		}
		this.fontScale = `${fontScaleStepOf(PrefsStore.get('fontScale', '15'))}`;
		this.fontFollowSystem = PrefsStore.get('fontFollowSystem', '0') === '1';
		this.locale = PrefsStore.get('locale', 'zh-CN');
		this.material = PrefsStore.get('tabBarMaterial', '0');
		this.requireAuth = PrefsStore.get('requireAuth', '0') === '1';
		this.notificationsOn = this.readNotificationsOn();
		this.notifyOnFinish = PrefsStore.get('notifyOnFinish', '1') !== '0';
		this.notifyDnd = PrefsStore.get('notifyDnd', '0') === '1';
		this.voiceStyle = PrefsStore.get('voiceStyle', 'default');
		this.voiceLocale = PrefsStore.get('voiceLocale', 'system');
		const styleDefaults = resolveSpeechVoiceParams(this.voiceStyle);
		this.speechSpeed = parseSpeechRate(PrefsStore.get('voiceSpeed', ''), styleDefaults.speed);
		this.speechPitch = parseSpeechRate(PrefsStore.get('voicePitch', ''), styleDefaults.pitch);
		const storedPerson = PrefsStore.get('voicePerson', '');
		const parsedPerson = storedPerson !== '' ? Number(storedPerson) : -1;
		this.speechPerson = Number.isInteger(parsedPerson) && parsedPerson >= 0 ? parsedPerson : -1;
		this.searchAgentModel = normalizeSearchAgentModel(PrefsStore.get('searchAgentModel', DEFAULT_SEARCH_AGENT_MODEL));
		this.searchModelDraft = this.isPresetSearchModel(this.searchAgentModel) ? '' : this.searchAgentModel;
		this.textReaderAvailable = this.textReaderController.isCapabilityAvailable();
		this.refreshAuthAvailability();
		this.localSavedPort = readSavedLocalLinuxPort();
		this.localPortDraft = this.localSavedPort !== null ? `${this.localSavedPort}` : '';
		this.mirrorSelectedId = readSavedLocalRuntimeMirrorId();
		const savedCustomMirror = readSavedCustomMirrorUrl();
		this.mirrorCustomUrl = savedCustomMirror !== null ? savedCustomMirror : '';
		this.mirrorCustomDraft = this.mirrorCustomUrl;
		this.refreshFootprint();
		this.refreshRuntimeStorage();
		this.refreshBuiltinVmState();
		void this.runLocalProbe();
		if (this.page === 'workbench' && this.open && this.vmInfo.running) {
			this.startVmLogPolling();
		}
		if (this.page === 'tabbar' || this.page === 'language') {
			this.onNavigate('appearance');
		} else if (this.wide && this.page === 'hub') {
			this.onNavigate('appearance');
		}
		this.paneW = Number(PrefsStore.get('settingsPaneWidth', '0')) || 0;
		try {
			this.version = bundleManager.getBundleInfoForSelfSync(0).versionName;
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'version unavailable: %{public}s', JSON.stringify(e));
		}
		this.syncHeroStageMotion();
	}

	aboutToDisappear(): void {
		this.stopHeroStageMotion();
		this.stopVmLogPolling();
		if (this.runtimeDownloadHandle !== null) {
			this.runtimeDownloadHandle.cancel();
			this.runtimeDownloadHandle = null;
		}
		if (this.vmDownloadHandle !== null) {
			this.vmDownloadHandle.cancel();
			this.vmDownloadHandle = null;
		}
		this.speechEngine.shutdown();
		this.speechRecognizerEngine.shutdown();
		void this.textReaderController.release();
	}

	@Monitor('wide')
	onWideChanged(): void {
		if (this.wide && this.page === 'hub') {
			this.onNavigate('appearance');
		}
	}

	@Monitor('open', 'page')
	onHeroStageScopeChanged(): void {
		this.syncHeroStageMotion();
		if (this.open && this.page === 'workbench') {
			this.refreshBuiltinVmState();
			if (this.vmInfo.running) {
				this.startVmLogPolling();
			}
		} else {
			this.stopVmLogPolling();
		}
	}

	@Monitor('themeDark')
	onThemeDarkPropChanged(): void {
		if (this.open) {
			this.triggerColorTransitionVeil(this.themeDark);
		}
	}

	@Monitor('aiResultSeq')
	onAiResultSeqChanged(): void {
		if (this.aiResultSeq <= 0 || this.aiState !== 'thinking') {
			return;
		}
		const parsed: SettingsAgentResponse = parseSettingsAgentResponse(this.aiResultJson, this.searchAgentModel);
		this.aiModelUsed = parsed.model;
		this.aiReply = parsed.reply;
		this.aiErrorCode = parsed.errorCode;
		this.aiNavSection = parsed.section;
		this.aiProposals = parsed.proposals;
		this.aiApplied = false;
		const nextDraft: Record<string, string> = {};
		for (const item of parsed.proposals) {
			nextDraft[item.key] = item.value;
		}
		this.aiDraftValues = nextDraft;
		this.aiFallbackAvailable = (parsed.kind === 'offline' || parsed.kind === 'error')
			&& matchLocalSettingIntent(this.aiSubmittedQuery) !== null;
		this.aiState = parsed.kind;
		if (parsed.kind === 'proposal' || parsed.kind === 'answer' || parsed.kind === 'navigate') {
			triggerHaptic('success');
		} else {
			triggerHaptic('warning');
		}
	}

	private isReducedMotionEnabled(): boolean {
		try {
			if (deviceInfo.sdkApiVersion >= 23) {
				return accessibility.isAnimationReduceEnabledSync();
			}
		} catch (_e) {
			// Default to normal motion on older HarmonyOS APIs.
		}
		return false;
	}

	private animateColorChange(apply: () => void): void {
		if (this.isReducedMotionEnabled()) {
			apply();
			return;
		}
		try {
			this.getUIContext().animateTo({ duration: 280, curve: Curve.EaseInOut }, apply);
		} catch (_e) {
			apply();
		}
	}

	private triggerColorTransitionVeil(toDark: boolean, accentHex?: string): void {
		if (this.isReducedMotionEnabled()) {
			this.themeFadeOpacity = 0;
			return;
		}
		const gen = ++this.themeFadeGen;
		const targetPalette = activeThemePalette(this.themePalette, toDark);
		this.themeFadeColor = accentHex !== undefined
			? this.tintColor(accentHex, 0.16)
			: (targetPalette !== null
				? `#FF${targetPalette.bg.slice(1)}`
				: (toDark ? '#FF0E0F12' : '#FFF6F4F1'));
		this.themeFadeOpacity = accentHex !== undefined ? 0.14 : 0.18;
		setTimeout((): void => {
			if (gen !== this.themeFadeGen) {
				return;
			}
			try {
				this.getUIContext().animateTo({ duration: 280, curve: Curve.EaseInOut }, (): void => {
					this.themeFadeOpacity = 0;
				});
			} catch (_e) {
				this.themeFadeOpacity = 0;
			}
		}, 16);
	}

	private stopHeroStageMotion(): void {
		this.heroStageGen++;
		try {
			this.getUIContext().animateTo({ duration: 0 }, () => {
				this.heroStagePulse = false;
			});
		} catch (_e) {
			this.heroStagePulse = false;
		}
	}

	private syncHeroStageMotion(): void {
		this.stopHeroStageMotion();
		if (!this.open || this.page === 'hub') {
			return;
		}
		const gen = this.heroStageGen;
		setTimeout(() => {
			if (gen !== this.heroStageGen || !this.open || this.page === 'hub') {
				return;
			}
			try {
				this.getUIContext().animateTo({
					duration: 1850,
					curve: Curve.EaseInOut,
					iterations: -1,
					playMode: PlayMode.Alternate,
				}, () => {
					this.heroStagePulse = true;
				});
			} catch (_e) {
				// Ignore if view already detached
			}
		}, 48);
	}

	private heroAnimActive(target: string): boolean {
		if (!this.open || !this.heroStagePulse) {
			return false;
		}
		if (target === 'appearance') {
			return this.page === 'appearance' || this.page === 'tabbar' || this.page === 'language';
		}
		return this.page === target;
	}

	private heroStageHue(target: string): string {
		switch (target) {
			case 'appearance':
			case 'tabbar':
				return this.accentColor();
			case 'voice':
				return '#F59E0B';
			case 'providers':
				return '#4F46E5';
			case 'models':
				return '#D97706';
			case 'usage':
				return '#0891B2';
			case 'workbench':
				return '#10B981';
			case 'computers':
				return '#2563EB';
			case 'language':
				return '#6366F1';
			case 'notifications':
				return '#F43F5E';
			case 'diagnostics':
				return '#06B6D4';
			case 'about':
				return '#D9A441';
			case 'storage':
				return '#8B5CF6';
			default:
				return this.accentColor();
		}
	}

	private heroStageGradient(target: string): Array<[ResourceColor, number]> {
		const hue = this.heroStageHue(target);
		const palette = this.activePalette();
		if (this.themeDark) {
			return [
				[this.tintColor(hue, 0.25), 0],
				[this.tintColor(hue, 0.09), 0.50],
				[palette !== null ? `#FF${palette.card.slice(1)}` : '#FF15171D', 1],
			];
		}
		return [
			[this.tintColor(hue, 0.17), 0],
			[this.tintColor(hue, 0.06), 0.52],
			[palette !== null ? `#FF${palette.card.slice(1)}` : '#FFFFFFFF', 1],
		];
	}

	private heroStageBorder(target: string): ResourceColor {
		const hue = this.heroStageHue(target);
		return this.tintColor(hue, this.themeDark ? 0.42 : 0.28);
	}

	private storageRingPercent(): number {
		const runtimeBytes = this.runtimeStorage !== null && this.runtimeStorage.installed
			? this.runtimeStorage.bytes : 0;
		const totalBytes = Math.max(0, this.cacheBytes) + runtimeBytes;
		if (totalBytes <= 0) {
			return 18;
		}
		const mb = totalBytes / (1024 * 1024);
		return Math.min(96, Math.max(16, Math.round(16 + Math.min(80, mb * 0.45))));
	}

	private voiceBarHeight(index: number, active: boolean): number {
		const rest: number[] = [14, 24, 34, 22, 16];
		const peak: number[] = [28, 44, 18, 42, 26];
		const arr = active ? peak : rest;
		return arr[index] ?? 20;
	}

	private diagBarHeight(index: number, active: boolean): number {
		const rest: number[] = [16, 28, 22, 34];
		const peak: number[] = [30, 18, 38, 24];
		const arr = active ? peak : rest;
		return arr[index] ?? 22;
	}

	private parsedSavedHosts(): Array<Record<string, string>> {
		try {
			const raw = JSON.parse(this.savedHostsJson) as Array<Record<string, string>>;
			return Array.isArray(raw) ? raw : [];
		} catch (_e) {
			return [];
		}
	}

	private commit(key: string, value: string): void {
		PrefsStore.set(key, value);
		this.onPref(key, value);
	}

	private goTo(target: string): void {
		const resolved = target === 'tabbar' || target === 'language' ? 'appearance' : target;
		triggerHaptic('select');
		if (this.wide) {
			this.onNavigate(resolved);
		} else {
			this.drillHeroGeoId = `settings_hero_${resolved}`;
			animateSettingsPush(this.getUIContext(), () => {
				this.onNavigate(resolved);
			});
		}
		if (resolved === 'storage') {
			this.refreshFootprint();
			this.refreshRuntimeStorage();
		}
		if (resolved === 'notifications') {
			this.syncNotificationsOn();
		}
		if (resolved === 'computers') {
			this.refreshAuthAvailability();
		}
		if (resolved === 'voice') {
			void this.probeSpeechEngine();
			void this.probeSpeechRecognizer();
		}
		if (resolved === 'workbench') {
			this.refreshRuntimeStorage();
			this.refreshBuiltinVmState();
			if (this.vmInfo.running) {
				this.startVmLogPolling();
			}
			void this.runLocalProbe();
			if (this.mirrorRaceResult === null && !this.mirrorRacing) {
				void this.runMirrorRace();
			}
		}
	}

	private refreshAuthAvailability(): void {
		const avail = probeSystemAuthAvailability();
		this.authAvailable = avail.available;
		this.authMethods = avail.types;
	}

	private setRequireAuth(next: boolean): void {
		this.refreshAuthAvailability();
		this.requireAuth = next;
		this.commit('requireAuth', next ? '1' : '0');
		if (next && !this.authAvailable) {
			try {
				this.getUIContext().getPromptAction().showToast({
					message: $r('app.string.auth_not_enrolled_toast'),
					duration: 2200,
				});
			} catch (_e) {
				// ignore toast error
			}
		}
	}

	private authMethodsSummary(): string {
		return formatAuthMethodsSummary(this.authMethods, this.locale.startsWith('zh'));
	}

	private applySpeechSnapshot(snap: SpeechEngineSnapshot): void {
		this.speechState = snap.state;
		this.speechLanguage = snap.language;
		this.speechVoiceCount = snap.voiceCount;
		this.speechVoices = snap.voices;
		this.speechLastError = snap.lastError;
	}

	private applyAsrSnapshot(snap: SpeechRecognizerSnapshot): void {
		this.asrState = snap.state;
		this.asrLanguages = snap.supportedLanguages;
		this.asrTranscript = snap.transcript;
		this.asrLastError = snap.lastError;
	}

	private async probeSpeechEngine(): Promise<void> {
		const snap = await this.speechEngine.probeAvailability(
			this.voiceLocale,
			this.locale,
			(next: SpeechEngineSnapshot): void => {
				this.applySpeechSnapshot(next);
			},
			this.speechPerson >= 0 ? this.speechPerson : undefined,
		);
		this.applySpeechSnapshot(snap);
	}

	private async probeSpeechRecognizer(): Promise<void> {
		const snap = await this.speechRecognizerEngine.probeAvailability(
			(next: SpeechRecognizerSnapshot): void => {
				this.applyAsrSnapshot(next);
			},
			this.voiceLocale,
			this.locale,
		);
		this.applyAsrSnapshot(snap);
	}

	private async toggleVoicePreview(): Promise<void> {
		if (this.speechState === 'speaking') {
			triggerHaptic('tap');
			this.speechEngine.stop();
			return;
		}
		triggerHaptic('confirm');
		const ok = await this.speechEngine.speakPreview(
			this.voiceStyle,
			this.voiceLocale,
			this.locale,
			(next: SpeechEngineSnapshot): void => {
				this.applySpeechSnapshot(next);
			},
			this.speechSpeed,
			this.speechPitch,
			this.speechPerson >= 0 ? this.speechPerson : undefined,
		);
		if (!ok) {
			triggerHaptic('warning');
			try {
				this.getUIContext().getPromptAction().showToast({
					message: $r('app.string.voice_preview_unavailable_toast'),
					duration: 2200,
				});
			} catch (_e) {
				// ignore toast error
			}
		}
	}

	private async launchTextReaderPreview(): Promise<void> {
		const ctx = this.getUIContext().getHostContext();
		if (ctx === undefined) {
			return;
		}
		triggerHaptic('confirm');
		const lang = resolveSpeechLanguage(this.voiceLocale, this.locale);
		const snap = await this.textReaderController.launchPreview(ctx, lang, this.voiceStyle);
		this.textReaderAvailable = snap.available;
		this.textReaderState = snap.state;
		if (snap.state !== 'playing') {
			triggerHaptic('warning');
			try {
				this.getUIContext().getPromptAction().showToast({
					message: $r('app.string.voice_textreader_unavailable'),
					duration: 2200,
				});
			} catch (_e) {
				// ignore toast error
			}
		}
	}

	private async toggleDictationTest(): Promise<void> {
		if (this.asrState === 'listening') {
			triggerHaptic('tap');
			this.speechRecognizerEngine.stopDictation();
			return;
		}
		const ctx = this.getUIContext().getHostContext();
		if (ctx === undefined) {
			return;
		}
		triggerHaptic('confirm');
		const ok = await this.speechRecognizerEngine.startDictation(
			ctx,
			(next: SpeechRecognizerSnapshot): void => {
				this.applyAsrSnapshot(next);
			},
			this.voiceLocale,
			this.locale,
		);
		if (!ok) {
			triggerHaptic('warning');
			let toastMsg: Resource = $r('app.string.voice_input_runtime_error');
			if (this.asrLastError === 'mic_denied') {
				toastMsg = $r('app.string.voice_input_mic_denied');
			} else if (this.asrLastError.startsWith('busy:')) {
				toastMsg = $r('app.string.voice_input_busy_toast');
			} else if (this.asrState === 'unavailable') {
				toastMsg = $r('app.string.voice_input_unavailable');
			}
			try {
				this.getUIContext().getPromptAction().showToast({
					message: toastMsg,
					duration: 2200,
				});
			} catch (_e) {
				// ignore toast error
			}
		}
	}

	private speechStatusLabel(): Resource {
		if (this.speechState === 'speaking') {
			return $r('app.string.voice_engine_speaking');
		}
		if (this.speechState === 'initializing') {
			return $r('app.string.voice_engine_initializing');
		}
		if (this.speechState === 'ready') {
			return $r('app.string.voice_engine_ready');
		}
		if (this.speechState === 'unavailable' || this.speechState === 'error') {
			return $r('app.string.voice_engine_unavailable');
		}
		return $r('app.string.voice_engine_idle');
	}

	private speechStatusColor(): ResourceColor {
		if (this.speechState === 'speaking') {
			return this.accentColor();
		}
		if (this.speechState === 'ready') {
			return '#10B981';
		}
		if (this.speechState === 'initializing') {
			return '#F59E0B';
		}
		return this.textSecondary();
	}

	private asrStatusLabel(): Resource {
		if (this.asrState === 'listening') {
			return $r('app.string.voice_input_listening');
		}
		if (this.asrState === 'probing') {
			return $r('app.string.voice_input_probing');
		}
		if (this.asrState === 'ready') {
			return $r('app.string.voice_input_ready');
		}
		if (this.asrState === 'unavailable') {
			return $r('app.string.voice_input_unavailable');
		}
		if (this.asrState === 'error') {
			if (this.asrLastError === 'mic_denied') {
				return $r('app.string.voice_input_mic_denied');
			}
			if (this.asrLastError.startsWith('busy:')) {
				return $r('app.string.voice_input_busy_toast');
			}
			return $r('app.string.voice_input_runtime_error');
		}
		return $r('app.string.voice_engine_idle');
	}

	private asrStatusColor(): ResourceColor {
		if (this.asrState === 'listening') {
			return this.accentColor();
		}
		if (this.asrState === 'ready') {
			return '#10B981';
		}
		if (this.asrState === 'probing') {
			return '#F59E0B';
		}
		return this.textSecondary();
	}

	private speechParamsReadout(): string {
		const params = resolveEffectiveSpeechParams(this.voiceStyle, this.speechSpeed, this.speechPitch);
		const lang = resolveSpeechLanguage(this.voiceLocale, this.locale);
		const countSuffix = this.speechVoiceCount > 0 ? ` · ${this.speechVoiceCount} voices` : '';
		return `${lang} · ${params.speed.toFixed(2)}x · pitch ${params.pitch.toFixed(2)}${countSuffix}`;
	}

	/* ---- local Linux runtime (127.0.0.1) + mirrors + image manager ------ */

	private filesDir(): string {
		const ctx = this.getUIContext().getHostContext();
		return ctx ? ctx.filesDir : '';
	}

	private refreshRuntimeStorage(): void {
		const dir = this.filesDir();
		if (dir === '') {
			this.runtimeStorage = null;
			return;
		}
		this.runtimeStorage = getLocalRuntimeStorageInfo(dir);
	}

	/* ---- Built-in TinyEMU RISC-V 64 Linux VM lifecycle ----------------- */

	private vmStrings(): BuiltinVmUiStrings {
		return getBuiltinVmStrings(this.locale);
	}

	private refreshBuiltinVmState(): void {
		this.vmInfo = getBuiltinVmInfo();
		const dir = this.filesDir();
		this.vmMeta = dir !== '' ? readBuiltinVmMeta(dir) : null;
		if (this.vmInfo.running || this.vmInfo.logCount > 0) {
			this.vmLogs = readBuiltinVmLogs(160);
		}
	}

	private startVmLogPolling(): void {
		if (this.vmPollTimer >= 0 || !this.open || this.page !== 'workbench') {
			return;
		}
		this.vmPollTimer = setInterval((): void => {
			if (!this.open || this.page !== 'workbench') {
				this.stopVmLogPolling();
				return;
			}
			const nextInfo = getBuiltinVmInfo();
			this.vmInfo = nextInfo;
			const nextLogs = readBuiltinVmLogs(160);
			const grew = nextLogs.length !== this.vmLogs.length
				|| (nextLogs.length > 0 && nextLogs[nextLogs.length - 1] !== this.vmLogs[this.vmLogs.length - 1]);
			if (grew) {
				this.vmLogs = nextLogs;
				try {
					this.vmLogScroller.scrollEdge(Edge.Bottom);
				} catch (e) {
					// Scroller not yet attached
				}
			}
			if (nextInfo.running && nextInfo.booted && !this.vmBootstrapAttempted) {
				this.vmBootstrapAttempted = true;
				const port = nextInfo.forwardPort > 0 ? nextInfo.forwardPort : LOCAL_RUNTIME_VM_DEFAULT_PORT;
				void this.bootstrapVmGuestAndProbe(port);
			}
			if (!nextInfo.running) {
				this.stopVmLogPolling();
			}
		}, 1200);
	}

	private stopVmLogPolling(): void {
		if (this.vmPollTimer >= 0) {
			clearInterval(this.vmPollTimer);
			this.vmPollTimer = -1;
		}
	}

	private async bootstrapVmGuestAndProbe(port: number): Promise<void> {
		const ok = await bootstrapBuiltinVmGuest(port);
		if (ok) {
			await this.runLocalProbe();
		}
	}

	private vmSandboxPathText(): string {
		const dir = this.filesDir();
		if (dir !== '') {
			return `${dir.replace(/\/+$/, '')}/linux-runtime/vm`;
		}
		return 'filesDir/linux-runtime/vm';
	}

	private vmImageSizeText(): string {
		if (this.vmMeta !== null && this.vmMeta.archiveBytes > 0) {
			return this.formatBytes(this.vmMeta.archiveBytes);
		}
		return `~${this.formatBytes(LOCAL_RUNTIME_VM_APPROX_BYTES)}`;
	}

	private vmLoopbackText(): string {
		const ui = this.vmStrings();
		const targetPort = this.vmInfo.forwardPort > 0 ? this.vmInfo.forwardPort : LOCAL_RUNTIME_VM_DEFAULT_PORT;
		if (this.localIsRunning()) {
			return `127.0.0.1:${this.localActivePort()} · OK`;
		}
		if (this.vmInfo.running) {
			return `127.0.0.1:${targetPort} · ${ui.statusBooting}`;
		}
		return ui.loopbackOffline;
	}

	private vmStageText(): string {
		const ui = this.vmStrings();
		if (this.vmDownloadStage === 'verifying') {
			return ui.stageVerifying;
		}
		if (this.vmDownloadStage === 'extracting') {
			return ui.stageExtracting;
		}
		if (this.vmDownloadStage === 'ready') {
			return ui.stageReady;
		}
		if (this.vmDownloadStage === 'cancelled') {
			return ui.stageCancelled;
		}
		return ui.stageDownloading;
	}

	private async startBuiltinVmDownload(): Promise<void> {
		if (this.vmDownloading) {
			return;
		}
		const dir = this.filesDir();
		if (dir === '') {
			return;
		}
		const handle = new LocalRuntimeDownloadHandle();
		this.vmDownloadHandle = handle;
		this.vmDownloading = true;
		this.vmDownloadPercent = 0;
		this.vmDownloadReceived = 0;
		this.vmDownloadTotal = LOCAL_RUNTIME_VM_APPROX_BYTES;
		this.vmDownloadStage = 'downloading';
		this.vmDownloadError = '';

		const result = await downloadAndExtractBuiltinVmImage(
			dir,
			(progress: LocalRuntimeDownloadProgress): void => {
				this.vmDownloadReceived = progress.receivedBytes;
				this.vmDownloadTotal = progress.totalBytes;
				this.vmDownloadPercent = progress.percent;
				this.vmDownloadStage = progress.stage;
			},
			handle,
		);

		this.vmDownloadHandle = null;
		this.vmDownloading = false;
		if (result.ok) {
			this.vmDownloadStage = 'ready';
			this.vmDownloadError = '';
			this.refreshBuiltinVmState();
			triggerHaptic('success');
			try {
				this.getUIContext().getPromptAction().showToast({
					message: this.vmStrings().toastReady,
					duration: 1800,
				});
			} catch (e) {
				// ignore toast error
			}
		} else if (result.cancelled) {
			this.vmDownloadStage = 'cancelled';
			this.vmDownloadError = '';
		} else {
			this.vmDownloadStage = 'error';
			this.vmDownloadError = result.error;
			triggerHaptic('warning');
		}
	}

	private cancelBuiltinVmDownload(): void {
		if (this.vmDownloadHandle !== null) {
			this.vmDownloadHandle.cancel();
		}
	}

	private handleStartBuiltinVm(): void {
		if (this.vmStarting || this.vmInfo.running) {
			return;
		}
		const dir = this.filesDir();
		if (dir === '') {
			return;
		}
		this.vmStarting = true;
		this.vmDownloadError = '';
		this.vmBootstrapAttempted = false;
		const port = this.localSavedPort !== null ? this.localSavedPort : LOCAL_RUNTIME_VM_DEFAULT_PORT;
		const res = startBuiltinVm(dir, port, LOCAL_RUNTIME_VM_DEFAULT_MEMORY_MB);
		this.vmStarting = false;
		this.refreshBuiltinVmState();
		if (res.ok && res.running) {
			triggerHaptic('confirm');
			this.startVmLogPolling();
			try {
				this.getUIContext().getPromptAction().showToast({
					message: this.vmStrings().toastStarted,
					duration: 1600,
				});
			} catch (e) {
				// ignore toast error
			}
		} else {
			this.vmDownloadError = res.error;
			triggerHaptic('warning');
		}
	}

	private async handleStopBuiltinVm(): Promise<void> {
		if (this.vmStopping) {
			return;
		}
		this.vmStopping = true;
		this.stopVmLogPolling();
		this.vmBootstrapAttempted = false;
		const stopped = await stopBuiltinVm();
		this.vmStopping = false;
		this.refreshBuiltinVmState();
		if (stopped) {
			triggerHaptic('tap');
			try {
				this.getUIContext().getPromptAction().showToast({
					message: this.vmStrings().toastStopped,
					duration: 1500,
				});
			} catch (e) {
				// ignore toast error
			}
		}
		void this.runLocalProbe();
	}

	private async handleBuiltinVmSelfCheck(): Promise<void> {
		if (this.vmChecking || !this.vmInfo.running) {
			return;
		}
		this.vmChecking = true;
		const res = await execInBuiltinVm('uname -a && id', 15000);
		this.vmChecking = false;
		this.vmCheckOk = res.ok && !res.timedOut;
		this.vmCheckOutput = res.output !== '' ? res.output.trim() : (res.error !== '' ? res.error : '—');
		this.vmLogs = readBuiltinVmLogs(160);
		try {
			this.getUIContext().getPromptAction().showToast({
				message: this.vmCheckOk ? this.vmStrings().toastCheckOk : this.vmStrings().toastCheckFail,
				duration: 1800,
			});
		} catch (e) {
			// ignore toast error
		}
		void this.runLocalProbe();
	}

	private confirmUninstallBuiltinVm(): void {
		const ui = this.vmStrings();
		triggerHaptic('warning');
		this.getUIContext().showAlertDialog({
			title: ui.uninstallTitle,
			message: ui.uninstallMsg,
			systemMaterial: this.dialogMaterial(),
			primaryButton: {
				value: $r('app.string.action_cancel'),
				action: (): void => {
				},
			},
			secondaryButton: {
				value: ui.btnUninstall,
				action: (): void => {
					void this.performUninstallBuiltinVm();
				},
			},
		});
	}

	private async performUninstallBuiltinVm(): Promise<void> {
		this.stopVmLogPolling();
		this.vmBootstrapAttempted = false;
		await removeBuiltinVm(this.filesDir());
		this.vmLogs = [];
		this.vmCheckOutput = '';
		this.vmCheckOk = false;
		this.vmDownloadError = '';
		this.vmDownloadStage = '';
		this.refreshBuiltinVmState();
		try {
			this.getUIContext().getPromptAction().showToast({
				message: this.vmStrings().toastRemoved,
				duration: 1600,
			});
		} catch (e) {
			// ignore toast error
		}
		void this.runLocalProbe();
	}

	private async runLocalProbe(): Promise<void> {
		const gen = ++this.localProbeGen;
		this.localProbing = true;
		const res = await probeLocalLinuxDaemon(this.localSavedPort, 900);
		if (gen !== this.localProbeGen) {
			return;
		}
		this.localResult = res;
		this.localProbing = false;
	}

	private async runMirrorRace(): Promise<void> {
		const gen = ++this.mirrorRaceGen;
		this.mirrorRacing = true;
		const customUrl = this.mirrorCustomUrl !== '' ? this.mirrorCustomUrl : null;
		const res = await probeLocalRuntimeMirrors(customUrl, DEFAULT_MIRROR_PROBE_TIMEOUT_MS);
		if (gen !== this.mirrorRaceGen) {
			return;
		}
		this.mirrorRaceResult = res;
		this.mirrorRacing = false;
	}

	private selectMirror(mirrorId: string): void {
		triggerHaptic('select');
		this.mirrorSelectedId = mirrorId;
		writeSavedLocalRuntimeMirrorId(mirrorId);
	}

	private applyCustomMirror(): void {
		const trimmed = this.mirrorCustomDraft.trim();
		if (trimmed === '') {
			this.mirrorCustomUrl = '';
			this.mirrorCustomInvalid = false;
			writeSavedCustomMirrorUrl(null);
			if (this.mirrorSelectedId === 'custom') {
				this.selectMirror('auto');
			}
			void this.runMirrorRace();
			return;
		}
		const parsed = parseCustomMirrorUrl(trimmed);
		if (parsed === null) {
			this.mirrorCustomInvalid = true;
			return;
		}
		this.mirrorCustomUrl = parsed;
		this.mirrorCustomDraft = parsed;
		this.mirrorCustomInvalid = false;
		writeSavedCustomMirrorUrl(parsed);
		this.selectMirror('custom');
		void this.runMirrorRace();
	}

	private activeMirrorPreset(): LocalRuntimeMirrorPreset {
		const presets = resolveMirrorPresets(this.mirrorCustomUrl !== '' ? this.mirrorCustomUrl : null);
		const fallbackId = LOCAL_RUNTIME_MIRRORS.length > 2
			? LOCAL_RUNTIME_MIRRORS[2].id
			: LOCAL_RUNTIME_MIRRORS[0].id;
		const targetId = this.mirrorSelectedId === 'auto'
			? (this.mirrorRaceResult !== null && this.mirrorRaceResult.fastestId !== null
				? this.mirrorRaceResult.fastestId
				: fallbackId)
			: this.mirrorSelectedId;
		for (const item of presets) {
			if (item.id === targetId) {
				return item;
			}
		}
		return LOCAL_RUNTIME_MIRRORS.length > 2 ? LOCAL_RUNTIME_MIRRORS[2] : LOCAL_RUNTIME_MIRRORS[0];
	}

	private mirrorProbeFor(mirrorId: string): LocalRuntimeMirrorProbe | null {
		if (this.mirrorRaceResult === null) {
			return null;
		}
		for (const item of this.mirrorRaceResult.probes) {
			if (item.id === mirrorId) {
				return item;
			}
		}
		return null;
	}

	private mirrorPresetsList(): LocalRuntimeMirrorPreset[] {
		return resolveMirrorPresets(this.mirrorCustomUrl !== '' ? this.mirrorCustomUrl : null);
	}

	private mirrorRegionLabel(region: string): Resource {
		if (region === 'cn') {
			return $r('app.string.local_mirror_region_cn');
		}
		if (region === 'custom') {
			return $r('app.string.local_mirror_region_custom');
		}
		return $r('app.string.local_mirror_region_global');
	}

	private mirrorLatencyColor(probe: LocalRuntimeMirrorProbe | null): ResourceColor {
		if (probe === null) {
			return this.textSecondary();
		}
		if (!probe.reachable || probe.latencyMs === null) {
			return this.textSecondary();
		}
		if (probe.latencyMs <= 250) {
			return '#10B981';
		}
		if (probe.latencyMs <= 700) {
			return '#F59E0B';
		}
		return this.dangerColor();
	}

	private runtimeFormFactor(): RuntimeFormFactorInfo {
		const rawDeviceType = typeof deviceInfo.deviceType === 'string' ? deviceInfo.deviceType : '';
		return resolveRuntimeFormFactor(rawDeviceType, isFreeformWindowStatus(this.winState.windowStatus));
	}

	private isPcFormFactor(): boolean {
		return this.runtimeFormFactor().isPcMode;
	}

	private runtimeInstalledVersionLabel(): string {
		if (this.runtimeStorage !== null && this.runtimeStorage.installed) {
			return `${this.runtimeStorage.distroVersion} · ${this.runtimeStorage.arch}`;
		}
		return `${LOCAL_RUNTIME_CONTAINER_DISTRO} · ${LOCAL_RUNTIME_CONTAINER_ARCH}`;
	}

	private runtimeInstalledSha256Label(): string {
		if (this.runtimeStorage === null || !this.runtimeStorage.installed || this.runtimeStorage.sha256 === '') {
			return '—';
		}
		const prefix = formatSha256Prefix(this.runtimeStorage.sha256, 16);
		return prefix !== '' ? `sha256:${prefix}` : '—';
	}

	private runtimeInstalledPathLabel(): string {
		if (this.runtimeStorage !== null && this.runtimeStorage.imagePath !== '') {
			return this.runtimeStorage.imagePath;
		}
		return 'filesDir/linux-runtime/rootfs.ext4';
	}

	private async startRuntimeImageDownload(): Promise<void> {
		if (this.runtimeDownloading) {
			return;
		}
		const dir = this.filesDir();
		if (dir === '') {
			return;
		}
		if (this.mirrorSelectedId === 'auto'
			&& (this.mirrorRaceResult === null || this.mirrorRaceResult.fastestId === null)) {
			await this.runMirrorRace();
		}
		const activeMirror = this.activeMirrorPreset();
		const imageUrl = resolveLocalRuntimeImageUrl(activeMirror.imageBaseUrl);
		const expectedSha = expectedSha256ForMirror(activeMirror.id, imageUrl);
		const handle = new LocalRuntimeDownloadHandle();
		this.runtimeDownloadHandle = handle;
		this.runtimeDownloading = true;
		this.runtimeDownloadPercent = 0;
		this.runtimeDownloadReceived = 0;
		this.runtimeDownloadTotal = 0;
		this.runtimeDownloadStage = 'downloading';
		this.runtimeDownloadError = '';

		const result = await downloadLocalRuntimeImage(
			dir,
			imageUrl,
			activeMirror.id,
			expectedSha,
			(progress: LocalRuntimeDownloadProgress): void => {
				this.runtimeDownloadReceived = progress.receivedBytes;
				this.runtimeDownloadTotal = progress.totalBytes;
				this.runtimeDownloadPercent = progress.percent;
				this.runtimeDownloadStage = progress.stage;
			},
			handle,
		);

		this.runtimeDownloadHandle = null;
		this.runtimeDownloading = false;
		if (result.ok) {
			this.runtimeDownloadStage = 'ready';
			this.runtimeDownloadError = '';
			this.refreshRuntimeStorage();
			try {
				this.getUIContext().getPromptAction().showToast({
					message: $r('app.string.local_image_stage_ready'),
					duration: 1800,
				});
			} catch (e) {
				// ignore toast error
			}
		} else if (result.cancelled) {
			this.runtimeDownloadStage = 'cancelled';
			this.runtimeDownloadError = '';
		} else {
			this.runtimeDownloadStage = 'error';
			this.runtimeDownloadError = result.error;
		}
	}

	private cancelRuntimeImageDownload(): void {
		if (this.runtimeDownloadHandle !== null) {
			this.runtimeDownloadHandle.cancel();
		}
	}

	private confirmClearRuntimeImage(): void {
		triggerHaptic('warning');
		this.getUIContext().showAlertDialog({
			title: $r('app.string.local_image_clear_title'),
			message: $r('app.string.local_image_clear_msg'),
			systemMaterial: this.dialogMaterial(),
			primaryButton: {
				value: $r('app.string.action_cancel'),
				action: (): void => {
				},
			},
			secondaryButton: {
				value: $r('app.string.local_image_clear'),
				action: (): void => {
					clearLocalRuntimeImage(this.filesDir());
					this.refreshRuntimeStorage();
					try {
						this.getUIContext().getPromptAction().showToast({
							message: $r('app.string.local_image_cleared'),
							duration: 1500,
						});
					} catch (e) {
						// ignore toast error
					}
				},
			},
		});
	}

	private localIsRunning(): boolean {
		return this.localResult !== null && this.localResult.status === 'running' && this.localResult.port !== null;
	}

	private localActivePort(): number {
		if (this.localResult !== null && this.localResult.port !== null) {
			return this.localResult.port;
		}
		if (this.localSavedPort !== null) {
			return this.localSavedPort;
		}
		return DEFAULT_LOCAL_LINUX_PORTS[0];
	}

	private saveCustomLocalPort(): void {
		const trimmed = this.localPortDraft.trim();
		if (trimmed === '') {
			this.localSavedPort = null;
			this.localPortInvalid = false;
			writeSavedLocalLinuxPort(null);
			void this.runLocalProbe();
			return;
		}
		const parsed = parseLocalLinuxPort(trimmed);
		if (parsed === null) {
			this.localPortInvalid = true;
			return;
		}
		this.localSavedPort = parsed;
		this.localPortDraft = `${parsed}`;
		this.localPortInvalid = false;
		writeSavedLocalLinuxPort(parsed);
		void this.runLocalProbe();
	}

	private resetCustomLocalPort(): void {
		this.localSavedPort = null;
		this.localPortDraft = '';
		this.localPortInvalid = false;
		writeSavedLocalLinuxPort(null);
		void this.runLocalProbe();
	}

	private copyOpenEulerCommand(): void {
		const cmd = buildOpenEulerBootstrapCommand(this.localActivePort());
		try {
			const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, cmd);
			pasteboard.getSystemPasteboard().setDataSync(data);
			triggerHaptic('confirm');
			this.openEulerCopied = true;
			this.getUIContext().getPromptAction().showToast({
				message: $r('app.string.local_linux_copied'),
				duration: 1500,
			});
			setTimeout(() => {
				this.openEulerCopied = false;
			}, 1800);
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'copy openEuler command failed: %{public}s', JSON.stringify(e));
		}
	}

	private copyBootstrapCommand(): void {
		const cmd = buildLocalLinuxBootstrapCommand(this.localDistro, this.localActivePort());
		try {
			const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, cmd);
			pasteboard.getSystemPasteboard().setDataSync(data);
			triggerHaptic('confirm');
			this.localCopied = true;
			this.getUIContext().getPromptAction().showToast({
				message: $r('app.string.local_linux_copied'),
				duration: 1500,
			});
			setTimeout(() => {
				this.localCopied = false;
			}, 1800);
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'copy bootstrap command failed: %{public}s', JSON.stringify(e));
		}
	}

	private workbenchValue(): ResourceStr {
		if (this.localProbing && this.localResult === null) {
			return $r('app.string.local_linux_probing_short');
		}
		if (this.localIsRunning() && this.localResult !== null && this.localResult.port !== null) {
			return `:${this.localResult.port} · ${this.localResult.latencyMs ?? 1}ms`;
		}
		return $r('app.string.local_linux_pill_offline');
	}

	private localStatusSummary(): string {
		if (this.localIsRunning() && this.localResult !== null && this.localResult.port !== null) {
			const ms = this.localResult.latencyMs !== null ? this.localResult.latencyMs : 1;
			return `127.0.0.1:${this.localResult.port} · ${ms}ms`;
		}
		return '127.0.0.1';
	}

	private probedPortsLabel(): string {
		const ports = this.localResult !== null && this.localResult.attemptedPorts.length > 0
			? this.localResult.attemptedPorts
			: DEFAULT_LOCAL_LINUX_PORTS;
		return ports.map((p: number): string => `${p}`).join(' · ');
	}

	private pick(key: string, value: string, apply: () => void): void {
		apply();
		this.commit(key, value);
	}

	/* ---- palette & tokens ----------------------------------------------- */

	private swatches(): AccentSwatch[] {
		let map: Record<string, string> = {};
		try {
			map = JSON.parse(this.palette) as Record<string, string>;
		} catch (e) {
			map = {};
		}
		const pickHex = (id: string, fallback: string): string => {
			const val = map[id];
			return typeof val === 'string' && val.startsWith('#') ? val : fallback;
		};
		return [
			{ id: 'theme', hex: pickHex('theme', this.themeDark ? '#D9A441' : '#8A6A1F'), label: $r('app.string.accent_theme') },
			{ id: 'brand', hex: pickHex('brand', '#D9A441'), label: $r('app.string.accent_brand') },
			{ id: 'mono', hex: pickHex('mono', '#A6A6A6'), label: $r('app.string.accent_mono') },
			{ id: 'ocean', hex: pickHex('ocean', '#3E7BFA'), label: $r('app.string.accent_ocean') },
			{ id: 'jade', hex: pickHex('jade', '#2FA36B'), label: $r('app.string.accent_jade') },
		];
	}

	private inkOn(hex: string): string {
		return inkOn(hex);
	}

	private apiLevel(): number {
		return deviceInfo.sdkApiVersion;
	}

	private activePalette(): HarmonyThemeSurfacePalette | null {
		return activeThemePalette(this.themePalette, this.themeDark);
	}

	private textPrimary(): ResourceColor {
		const palette = this.activePalette();
		return palette !== null ? palette.fg : (this.themeDark ? '#F2F1F3' : '#1B1A1D');
	}

	private textSecondary(): ResourceColor {
		const palette = this.activePalette();
		return palette !== null ? palette.muted : (this.themeDark ? '#9C9AA1' : '#6E6B73');
	}

	private cardBg(): ResourceColor {
		const palette = this.activePalette();
		return palette !== null ? palette.card : (this.themeDark ? '#17181C' : '#FFFFFF');
	}

	private chipBg(): ResourceColor {
		const palette = this.activePalette();
		if (palette !== null) {
			return themeHexWithAlpha(palette.fg, this.themeDark ? 0.12 : 0.06);
		}
		return this.themeDark ? '#20FFFFFF' : '#10000000';
	}

	private subtlePanelBg(): ResourceColor {
		const palette = this.activePalette();
		if (palette !== null) {
			return shiftThemeHex(palette.card, palette.bg, 0.55);
		}
		return this.themeDark ? '#FF101319' : '#FFF4F2ED';
	}

	private pageBgGradient(): Array<[ResourceColor, number]> {
		const stops: Array<[ResourceColor, number]> = [];
		const palette = this.activePalette();
		if (palette !== null) {
			stops.push([palette.bg, 0]);
			stops.push([shiftThemeHex(palette.bg, palette.sidebar, 0.45), 1]);
			return stops;
		}
		if (this.themeDark) {
			stops.push(['#0E0F12', 0]);
			stops.push(['#17121A', 1]);
		} else {
			stops.push(['#F6F4F1', 0]);
			stops.push(['#EDE8E1', 1]);
		}
		return stops;
	}

	private hairline(): ResourceColor {
		const palette = this.activePalette();
		return palette !== null ? palette.border : (this.themeDark ? '#26FFFFFF' : '#14000000');
	}

	/** Per-destination semantic badge hue matching Code Workbench's emerald tile. */
	private tileColor(target: string): string {
		switch (target) {
			case 'appearance':
				return '#F0574B';
			case 'material':
			case 'tabbar':
				return '#E8883C';
			case 'language':
				return '#3B7CF6';
			case 'notifications':
				return '#F0A020';
			case 'voice':
				return '#8B5CF6';
			case 'providers':
				return '#4F46E5';
			case 'models':
				return '#D97706';
			case 'usage':
				return '#0891B2';
			case 'workbench':
				return '#16A34A';
			case 'computers':
				return '#2FA36B';
			case 'storage':
				return '#0E9DA8';
			case 'diagnostics':
				return '#6B7280';
			case 'about':
				return '#C2569E';
			default:
				return this.accentColor();
		}
	}

	/** SDK-verified HarmonyOS system vector symbols for every settings destination. */
	private tileSymbol(target: string): Resource {
		switch (target) {
			case 'appearance':
				return $r('sys.symbol.paintbrush_fill');
			case 'material':
			case 'tabbar':
				return $r('sys.symbol.square_stack_3d_fill');
			case 'language':
				return $r('sys.symbol.translate');
			case 'notifications':
				return $r('sys.symbol.bell_fill');
			case 'voice':
				return $r('sys.symbol.mic_fill');
			case 'providers':
				return $r('sys.symbol.network_acceleration');
			case 'models':
				return $r('sys.symbol.wand_and_stars');
			case 'usage':
				return $r('sys.symbol.waveform');
			case 'workbench':
				return $r('sys.symbol.pc_fill');
			case 'computers':
				return $r('sys.symbol.desktop_fill');
			case 'storage':
				return $r('sys.symbol.externaldrive_fill');
			case 'diagnostics':
				return $r('sys.symbol.wrench_and_screwdriver_fill');
			case 'about':
				return $r('sys.symbol.info_circle_fill');
			default:
				return $r('sys.symbol.gearshape_fill');
		}
	}

	private colorMetric(color: ResourceColor): ColorMetrics {
		try {
			return ColorMetrics.resourceColor(color);
		} catch (e) {
			return ColorMetrics.rgba(128, 128, 128);
		}
	}

	private tint(alpha: number): string {
		const rgb = this.accentColor().replace('#', '');
		const val = Math.round(Math.min(1, Math.max(0, alpha)) * 255);
		return `#${val.toString(16).padStart(2, '0')}${rgb}`;
	}

	private tintColor(hex: string, alpha: number): string {
		const rgb = hex.replace('#', '');
		const val = Math.round(Math.min(1, Math.max(0, alpha)) * 255);
		return `#${val.toString(16).padStart(2, '0')}${rgb}`;
	}

	private surfaceMaterial(): SystemUiMaterial | undefined {
		if (deviceInfo.sdkApiVersion < 26) {
			return undefined;
		}
		const styles: uiMaterial.ImmersiveStyle[] = [
			uiMaterial.ImmersiveStyle.ULTRA_THICK,
			uiMaterial.ImmersiveStyle.THICK,
			uiMaterial.ImmersiveStyle.REGULAR,
			uiMaterial.ImmersiveStyle.ULTRA_THIN,
		];
		const index = Number(this.material);
		const style = styles[index >= 0 && index < styles.length ? index : 0];
		return new uiMaterial.ImmersiveMaterial({
			style: style,
			interactive: true,
			lightEffect: {},
			applyShadow: true,
			colorInvert: false,
		});
	}

	private accentColor(): string {
		if (this.accent === 'custom') {
			return this.customAccent;
		}
		const palette = this.activePalette();
		if (palette !== null && this.accent === 'theme') {
			return palette.accent;
		}
		const wanted = this.swatches().find((item: AccentSwatch): boolean => item.id === this.accent);
		if (wanted !== undefined) {
			return wanted.hex;
		}
		return palette !== null ? palette.accent : (this.themeDark ? '#D9A441' : '#8A6A1F');
	}

	private dangerColor(): ResourceColor {
		return this.themeDark ? '#FF8A7A' : '#C0392B';
	}

	/* ---- notifications -------------------------------------------------- */

	private abilityContext(): common.UIAbilityContext | null {
		const ctx = this.getUIContext().getHostContext();
		return ctx ? ctx as common.UIAbilityContext : null;
	}

	private readNotificationsOn(): boolean {
		try {
			return notificationManager.isNotificationEnabledSync();
		} catch (e) {
			return false;
		}
	}

	private syncNotificationsOn(): void {
		this.notificationsOn = this.readNotificationsOn();
	}

	private setNotificationsOn(next: boolean): void {
		const ctx = this.abilityContext();
		if (ctx === null) {
			this.syncNotificationsOn();
			return;
		}
		if (!next) {
			this.openNotificationSettings(ctx);
			return;
		}
		notificationManager.requestEnableNotification(ctx)
			.then(() => this.syncNotificationsOn())
			.catch((_e: BusinessError) => {
				this.syncNotificationsOn();
				this.openNotificationSettings(ctx);
			});
	}

	private openNotificationSettings(ctx: common.UIAbilityContext): void {
		if (this.apiLevel() < 13) {
			this.syncNotificationsOn();
			return;
		}
		notificationManager.openNotificationSettings(ctx)
			.then(() => this.syncNotificationsOn())
			.catch((e: BusinessError) => {
				hilog.warn(DOMAIN, TAG, 'notification settings unavailable: %{public}s', JSON.stringify(e));
				this.syncNotificationsOn();
			});
	}

	private setTurnDone(next: boolean): void {
		this.notifyOnFinish = next;
		this.commit('notifyOnFinish', next ? '1' : '0');
	}

	private setDnd(next: boolean): void {
		this.notifyDnd = next;
		this.commit('notifyDnd', next ? '1' : '0');
	}

	/* ---- storage -------------------------------------------------------- */

	private cacheDir(): string {
		const ctx = this.getUIContext().getHostContext();
		return ctx ? ctx.cacheDir : '';
	}

	private formatBytes(bytes: number): string {
		if (bytes < 0) {
			return '—';
		}
		if (bytes < 1024) {
			return `${bytes} B`;
		}
		const kb = bytes / 1024;
		if (kb < 1024) {
			return `${kb.toFixed(1)} KB`;
		}
		const mb = kb / 1024;
		if (mb < 1024) {
			return `${mb.toFixed(1)} MB`;
		}
		return `${(mb / 1024).toFixed(2)} GB`;
	}

	private dirBytes(path: string): number {
		if (path === '' || this.walked >= WALK_LIMIT) {
			return 0;
		}
		let names: string[] = [];
		try {
			names = fs.listFileSync(path);
		} catch (e) {
			return 0;
		}
		let total = 0;
		for (const name of names) {
			if (this.walked >= WALK_LIMIT) {
				break;
			}
			this.walked += 1;
			const child = `${path}/${name}`;
			try {
				const stat = fs.statSync(child);
				total += stat.isDirectory() ? this.dirBytes(child) : stat.size;
			} catch (e) {
				// Evicted mid-walk
			}
		}
		return total;
	}

	private refreshFootprint(): void {
		this.walked = 0;
		this.measuring = true;
		const dirBytes = this.dirBytes(this.cacheDir());
		this.cacheBytes = dirBytes;
		webview.WebStorage.getOrigins()
			.then((origins: webview.WebStorageOrigin[]) => {
				let web = 0;
				for (const origin of origins) {
					web += origin.usage;
				}
				this.cacheBytes = dirBytes + web;
				this.measuring = false;
			})
			.catch((e: BusinessError) => {
				this.measuring = false;
				hilog.warn(DOMAIN, TAG, 'web storage usage unavailable: %{public}s', JSON.stringify(e));
			});
	}

	private dialogMaterial(): uiMaterial.ImmersiveMaterial | undefined {
		if (this.apiLevel() < 26) {
			return undefined;
		}
		return new uiMaterial.ImmersiveMaterial({
			style: uiMaterial.ImmersiveStyle.ULTRA_THICK,
			materialColor: this.themeDark ? '#26FFFFFF' : '#0DFFFFFF',
			interactive: false,
			applyShadow: true,
		});
	}

	private confirmClear(): void {
		this.getUIContext().showAlertDialog({
			title: $r('app.string.storage_clear_title'),
			message: $r('app.string.storage_clear_message'),
			systemMaterial: this.dialogMaterial(),
			primaryButton: {
				value: $r('app.string.action_cancel'),
				action: (): void => {
				},
			},
			secondaryButton: {
				value: $r('app.string.storage_clear_confirm'),
				action: (): void => this.clearLocalData(),
			},
		});
	}

	private clearLocalData(): void {
		try {
			webview.WebStorage.deleteAllData();
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'web storage clear failed: %{public}s', JSON.stringify(e));
		}
		try {
			webview.WebCookieManager.clearAllCookiesSync();
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'cookie clear failed: %{public}s', JSON.stringify(e));
		}
		const dir = this.cacheDir();
		let names: string[] = [];
		try {
			names = fs.listFileSync(dir);
		} catch (e) {
			names = [];
		}
		for (const name of names) {
			this.removeTree(`${dir}/${name}`);
		}
		this.cacheBytes = 0;
		this.onClearWebData();
		try {
			this.getUIContext().getPromptAction().showToast({
				message: $r('app.string.storage_cleared'),
				duration: 1500,
			});
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'clear toast failed: %{public}s', JSON.stringify(e));
		}
		this.refreshFootprint();
	}

	private removeTree(path: string): void {
		try {
			const stat = fs.statSync(path);
			if (!stat.isDirectory()) {
				fs.unlinkSync(path);
				return;
			}
			const children = fs.listFileSync(path);
			for (const child of children) {
				this.removeTree(`${path}/${child}`);
			}
			fs.rmdirSync(path);
		} catch (e) {
			// Already gone or locked
		}
	}

	/* ---- shared UI primitives ------------------------------------------- */

	@Builder
	header() {
		Row({ space: 10 }) {
			Text(this.page === 'hub' || this.wide ? $r('app.string.tab_settings') : this.pageTitle())
				.fontSize(this.page === 'hub' || this.wide ? this.fs(24) : this.fs(20))
				.fontWeight(FontWeight.Bold)
				.fontColor(this.textPrimary())
				.layoutWeight(1)

			if (this.wide) {
				Button({ type: ButtonType.Circle }) {
					SymbolGlyph($r('sys.symbol.magnifyingglass'))
						.fontSize(this.fs(17))
						.fontColor([this.page === 'search' ? this.inkOn(this.accentColor()) : this.textPrimary()])
				}
				.width(38)
				.height(38)
				.backgroundColor(this.page === 'search' ? this.accentColor() : this.chipBg())
				.border({
					width: 0.5,
					color: this.page === 'search' ? this.accentColor() : this.hairline(),
				})
				.hoverEffect(HoverEffect.Highlight)
				.accessibilityText($r('app.string.settings_search_button_a11y'))
				.onClick(() => {
					triggerHaptic('select');
					this.goTo('search');
				})
			}
		}
		.width('100%')
		.height(64)
		.padding({ left: 16, right: 14 })
		.alignItems(VerticalAlign.Center)
	}

	@Builder
	titleBar() {
		HdsNavigation() {
			if (this.page === 'hub') {
				this.hubPage()
			} else {
				this.detailBody()
			}
		}
		.titleBar({
			style: {
				scrollEffectOpts: {
					enableScrollEffect: true,
					scrollEffectType: this.apiLevel() >= 23
						? ScrollEffectType.IMMERSIVE_GRADIENT_BLUR
						: ScrollEffectType.COMMON_BLUR,
					blurEffectiveStartOffset: LengthMetrics.vp(0),
					blurEffectiveEndOffset: LengthMetrics.vp(56),
				},
				originalStyle: {
					backgroundStyle: {
						backgroundColor: Color.Transparent,
						blurRadius: 0,
					},
					contentStyle: {
						titleStyle: {
							mainTitleColor: this.textPrimary(),
						},
					},
				},
				scrollEffectStyle: {
					backgroundStyle: {
						blurRadius: 16,
					},
					contentStyle: {
						titleStyle: {
							mainTitleColor: this.textPrimary(),
						},
					},
				},
				systemMaterialEffect: this.apiLevel() >= 23 ? {} : undefined,
			},
			content: {
				title: {
					mainTitle: this.page === 'hub' || this.wide
						? $r('app.string.tab_settings')
						: this.pageTitle(),
				},
			},
		})
		.titleMode(this.wide ? HdsNavigationTitleMode.MINI : HdsNavigationTitleMode.FREE)
		.width('100%')
		.height('100%')
	}

	private pageTitle(): Resource {
		if (this.page === 'search') {
			return $r('app.string.settings_search_title');
		}
		if (this.page === 'appearance' || this.page === 'tabbar' || this.page === 'language') {
			return $r('app.string.settings_appearance');
		}
		if (this.page === 'notifications') {
			return $r('app.string.settings_notifications');
		}
		if (this.page === 'voice') {
			return $r('app.string.settings_voice');
		}
		if (this.page === 'providers') {
			return $r('app.string.settings_providers');
		}
		if (this.page === 'models') {
			return $r('app.string.settings_models');
		}
		if (this.page === 'usage') {
			return $r('app.string.settings_usage');
		}
		if (this.page === 'workbench') {
			return $r('app.string.settings_workbench');
		}
		if (this.page === 'computers') {
			return $r('app.string.settings_computers');
		}
		if (this.page === 'diagnostics') {
			return $r('app.string.settings_diagnostics');
		}
		if (this.page === 'about') {
			return $r('app.string.settings_about');
		}
		if (this.page === 'storage') {
			return $r('app.string.settings_storage');
		}
		return $r('app.string.settings_appearance');
	}

	@Builder
	section(title: ResourceStr) {
		SubHeader({
			primaryTitle: title,
			primaryTitleModifier: this.sectionTitleModifier(),
			contentPadding: { start: LengthMetrics.vp(4), end: LengthMetrics.vp(0) },
		})
	}

	private sectionTitleModifier(): SectionTitleModifier {
		const modifier = new SectionTitleModifier();
		modifier.ink = this.textSecondary();
		modifier.titleSize = this.fs(13);
		return modifier;
	}

	private fs(base: number): number {
		return scaledFontSize(base, effectiveFontScaleStep(this.fontScale, this.fontFollowSystem, this.systemFontScale));
	}

	private isNavSelected(target: string): boolean {
		if (!this.wide) {
			return false;
		}
		if (target === 'appearance' && (this.page === 'tabbar' || this.page === 'language')) {
			return true;
		}
		return this.page === target;
	}

	/** Reactive Hero status readout resolved inside `subpageHero` so ArkUI V2
	 *  tracks `@Local` mutations (language switch, CoreSpeechKit readiness, material tier). */
	private heroStatusText(target: string): ResourceStr {
		if (target === 'language') {
			return this.localeValue();
		}
		if (target === 'tabbar') {
			return this.materialLabel();
		}
		if (target === 'voice') {
			return this.speechStatusLabel();
		}
		return '';
	}

	private heroStatusColor(target: string): ResourceColor {
		if (target === 'voice') {
			return this.speechStatusColor();
		}
		return this.tileColor(target);
	}

	/** Bespoke animated visual showcase stage rendered on the right of each Settings detail hero. */
	@Builder
	heroVisualMotif(target: string) {
		Stack({ alignContent: Alignment.Center }) {
			if (target === 'appearance' || target === 'tabbar') {
				// Layered translucent refractive glass cards + floating accent orb + live preview chip
				Row()
					.width(68)
					.height(50)
					.borderRadius(14)
					.backgroundColor(this.tintColor(this.accentColor(), this.themeDark ? 0.24 : 0.18))
					.border({ width: 0.8, color: this.tintColor(this.accentColor(), 0.48) })
					.rotate({ angle: this.heroAnimActive('appearance') ? -11 : -5 })
					.translate({ x: -10, y: this.heroAnimActive('appearance') ? -6 : 2 })

				Column({ space: 5 }) {
					Row({ space: 4 }) {
						Row().width(14).height(6).borderRadius(3).backgroundColor(this.accentColor())
						Row().width(24).height(6).borderRadius(3)
							.backgroundColor(this.themeDark ? '#40FFFFFF' : '#26000000')
					}
					Row().width(42).height(6).borderRadius(3)
						.backgroundColor(this.themeDark ? '#2EFFFFFF' : '#1A000000')
					Text($r('app.string.hero_stage_live_preview'))
						.fontSize(this.fs(9))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.accentColor())
						.maxLines(1)
				}
				.width(74)
				.height(56)
				.padding(8)
				.borderRadius(15)
				.alignItems(HorizontalAlign.Start)
				.justifyContent(FlexAlign.Center)
				.backgroundColor(this.themeDark ? '#CC1D1F28' : '#E6FFFFFF')
				.border({ width: 0.8, color: this.themeDark ? '#38FFFFFF' : '#22000000' })
				.rotate({ angle: this.heroAnimActive('appearance') ? 5 : 1 })
				.translate({ x: 8, y: this.heroAnimActive('appearance') ? 5 : -2 })

				Row()
					.width(24)
					.height(24)
					.borderRadius(12)
					.backgroundColor(this.accentColor())
					.shadow({ radius: 14, color: this.tintColor(this.accentColor(), 0.65), offsetX: 0, offsetY: 2 })
					.scale(this.heroAnimActive('appearance') ? { x: 1.14, y: 1.14 } : { x: 0.94, y: 0.94 })
					.translate({ x: 34, y: this.heroAnimActive('appearance') ? -30 : -22 })
			} else if (target === 'voice') {
				// Glowing golden voice orb + animated 5-bar live acoustic waveform
				Row()
					.width(78)
					.height(78)
					.borderRadius(39)
					.backgroundColor(this.tintColor('#F59E0B', this.themeDark ? 0.16 : 0.12))
					.scale(this.heroAnimActive('voice') ? { x: 1.16, y: 1.16 } : { x: 0.92, y: 0.92 })
					.opacity(this.heroAnimActive('voice') ? 0.85 : 0.45)

				Column({ space: 6 }) {
					Row({ space: 5 }) {
						ForEach([0, 1, 2, 3, 4], (idx: number) => {
							Row()
								.width(6)
								.height(this.voiceBarHeight(idx, this.heroAnimActive('voice')))
								.borderRadius(3)
								.backgroundColor(idx === 2 ? '#F59E0B' : this.tintColor('#F59E0B', 0.78))
						}, (idx: number) => `vb_${idx}`)
					}
					.height(46)
					.alignItems(VerticalAlign.Center)
					.justifyContent(FlexAlign.Center)

					Row({ space: 4 }) {
						SymbolGlyph($r('sys.symbol.waveform'))
							.fontSize(this.fs(11))
							.fontColor(['#F59E0B'])
						Text($r('app.string.hero_stage_acoustic'))
							.fontSize(this.fs(9.5))
							.fontWeight(FontWeight.Medium)
							.fontColor('#F59E0B')
							.maxLines(1)
					}
					.padding({ left: 7, right: 7, top: 2, bottom: 2 })
					.borderRadius(999)
					.backgroundColor(this.tintColor('#F59E0B', this.themeDark ? 0.22 : 0.15))
				}
				.alignItems(HorizontalAlign.Center)
			} else if (target === 'workbench') {
				// Pulsing emerald 127.0.0.1 loopback radar ring + glowing terminal badge
				Row()
					.width(86)
					.height(86)
					.borderRadius(43)
					.border({ width: 1.2, color: this.tintColor('#10B981', 0.55) })
					.scale(this.heroAnimActive('workbench') ? { x: 1.18, y: 1.18 } : { x: 0.84, y: 0.84 })
					.opacity(this.heroAnimActive('workbench') ? 0.18 : 0.72)

				Row()
					.width(62)
					.height(62)
					.borderRadius(31)
					.border({ width: 1.2, color: this.tintColor('#10B981', 0.72) })
					.scale(this.heroAnimActive('workbench') ? { x: 1.08, y: 1.08 } : { x: 0.90, y: 0.90 })
					.opacity(this.heroAnimActive('workbench') ? 0.45 : 0.90)

				Column({ space: 5 }) {
					Row() {
						SymbolGlyph($r('sys.symbol.pc_fill'))
							.fontSize(this.fs(20))
							.fontColor([Color.White])
					}
					.width(42)
					.height(42)
					.borderRadius(13)
					.backgroundColor('#16A34A')
					.shadow({ radius: 14, color: '#6610B981', offsetX: 0, offsetY: 2 })
					.justifyContent(FlexAlign.Center)
					.alignItems(VerticalAlign.Center)

					Text('127.0.0.1')
						.fontSize(this.fs(9.5))
						.fontFamily('monospace')
						.fontWeight(FontWeight.Bold)
						.fontColor('#10B981')
						.padding({ left: 6, right: 6, top: 2, bottom: 2 })
						.borderRadius(999)
						.backgroundColor(this.tintColor('#10B981', this.themeDark ? 0.22 : 0.15))
				}
				.alignItems(HorizontalAlign.Center)
			} else if (target === 'computers') {
				// Orbiting device nodes + glowing biometric shield badge
				Stack({ alignContent: Alignment.Center }) {
					Row()
						.width(80)
						.height(80)
						.borderRadius(40)
						.border({ width: 1, color: this.tintColor('#2563EB', 0.45), style: BorderStyle.Dashed })

					Row()
						.width(10)
						.height(10)
						.borderRadius(5)
						.backgroundColor('#10B981')
						.shadow({ radius: 8, color: '#8810B981', offsetX: 0, offsetY: 0 })
						.translate({ x: 38, y: -12 })

					Row()
						.width(9)
						.height(9)
						.borderRadius(5)
						.backgroundColor('#60A5FA')
						.shadow({ radius: 8, color: '#8860A5FA', offsetX: 0, offsetY: 0 })
						.translate({ x: -36, y: 16 })
				}
				.width(88)
				.height(88)
				.rotate({ angle: this.heroAnimActive('computers') ? 18 : -12 })

				Column({ space: 5 }) {
					Row() {
						SymbolGlyph($r('sys.symbol.lock_shield_fill'))
							.fontSize(this.fs(21))
							.fontColor([Color.White])
					}
					.width(44)
					.height(44)
					.borderRadius(14)
					.backgroundColor('#2563EB')
					.shadow({ radius: 14, color: '#662563EB', offsetX: 0, offsetY: 2 })
					.scale(this.heroAnimActive('computers') ? { x: 1.06, y: 1.06 } : { x: 0.96, y: 0.96 })
					.justifyContent(FlexAlign.Center)
					.alignItems(VerticalAlign.Center)
				}
			} else if (target === 'language') {
				// Floating 中 / En translucent glass tiles
				Row() {
					Text('中')
						.fontSize(this.fs(19))
						.fontWeight(FontWeight.Bold)
						.fontColor(Color.White)
				}
				.width(46)
				.height(46)
				.borderRadius(14)
				.backgroundColor('#6366F1')
				.shadow({ radius: 12, color: '#556366F1', offsetX: 0, offsetY: 2 })
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)
				.rotate({ angle: this.heroAnimActive('language') ? -10 : -4 })
				.translate({ x: -16, y: this.heroAnimActive('language') ? -12 : -4 })

				Row() {
					Text('En')
						.fontSize(this.fs(16))
						.fontWeight(FontWeight.Bold)
						.fontColor('#6366F1')
				}
				.width(44)
				.height(44)
				.borderRadius(14)
				.backgroundColor(this.themeDark ? '#CC1D2030' : '#EEFFFFFF')
				.border({ width: 1, color: this.tintColor('#6366F1', 0.50) })
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)
				.rotate({ angle: this.heroAnimActive('language') ? 10 : 4 })
				.translate({ x: 18, y: this.heroAnimActive('language') ? 14 : 6 })
			} else if (target === 'notifications') {
				// Gently swaying notification bell + pulsing badge dot
				Row()
					.width(74)
					.height(74)
					.borderRadius(37)
					.backgroundColor(this.tintColor('#F43F5E', this.themeDark ? 0.16 : 0.12))
					.scale(this.heroAnimActive('notifications') ? { x: 1.15, y: 1.15 } : { x: 0.90, y: 0.90 })
					.opacity(this.heroAnimActive('notifications') ? 0.35 : 0.75)

				Stack({ alignContent: Alignment.TopEnd }) {
					Row() {
						SymbolGlyph(this.notificationsOn ? $r('sys.symbol.bell_fill') : $r('sys.symbol.bell_slash_fill'))
							.fontSize(this.fs(24))
							.fontColor([Color.White])
					}
					.width(50)
					.height(50)
					.borderRadius(16)
					.backgroundColor('#F43F5E')
					.shadow({ radius: 14, color: '#66F43F5E', offsetX: 0, offsetY: 2 })
					.justifyContent(FlexAlign.Center)
					.alignItems(VerticalAlign.Center)
					.rotate({ angle: this.heroAnimActive('notifications') ? 12 : -12 })

					Row()
						.width(12)
						.height(12)
						.borderRadius(6)
						.backgroundColor(this.notificationsOn ? '#22C55E' : '#F59E0B')
						.border({ width: 2, color: this.cardBg() })
						.scale(this.heroAnimActive('notifications') ? { x: 1.2, y: 1.2 } : { x: 0.92, y: 0.92 })
						.translate({ x: 3, y: -3 })
				}
				.width(52)
				.height(52)
			} else if (target === 'diagnostics') {
				// Live system telemetry bars + API chip
				Column({ space: 6 }) {
					Row({ space: 6 }) {
						ForEach([0, 1, 2, 3], (idx: number) => {
							Row()
								.width(9)
								.height(this.diagBarHeight(idx, this.heroAnimActive('diagnostics')))
								.borderRadius(5)
								.backgroundColor(idx % 2 === 0 ? '#06B6D4' : '#14B8A6')
						}, (idx: number) => `db_${idx}`)
					}
					.height(42)
					.alignItems(VerticalAlign.Bottom)
					.justifyContent(FlexAlign.Center)

					Text(`API ${deviceInfo.sdkApiVersion}`)
						.fontSize(this.fs(10))
						.fontFamily('monospace')
						.fontWeight(FontWeight.Bold)
						.fontColor('#06B6D4')
						.padding({ left: 8, right: 8, top: 2, bottom: 2 })
						.borderRadius(999)
						.backgroundColor(this.tintColor('#06B6D4', this.themeDark ? 0.22 : 0.14))
				}
				.alignItems(HorizontalAlign.Center)
			} else if (target === 'about') {
				// Radiant MusePi mascot orb inside softly breathing aura rings
				Row()
					.width(86)
					.height(86)
					.borderRadius(43)
					.backgroundColor(this.tintColor('#D9A441', this.themeDark ? 0.16 : 0.12))
					.scale(this.heroAnimActive('about') ? { x: 1.14, y: 1.14 } : { x: 0.92, y: 0.92 })
					.opacity(this.heroAnimActive('about') ? 0.85 : 0.45)

				Row() {
					Image($r('app.media.brand_42'))
						.width(42)
						.height(42)
				}
				.width(58)
				.height(58)
				.borderRadius(29)
				.backgroundColor(this.themeDark ? '#FF1F1D24' : '#FFFBF3')
				.border({ width: 1.2, color: this.tintColor('#D9A441', 0.58) })
				.shadow({ radius: 16, color: '#66D9A441', offsetX: 0, offsetY: 2 })
				.scale(this.heroAnimActive('about') ? { x: 1.05, y: 1.05 } : { x: 0.97, y: 0.97 })
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)

				SymbolGlyph($r('sys.symbol.wand_and_stars'))
					.fontSize(this.fs(14))
					.fontColor(['#D9A441'])
					.translate({ x: 30, y: this.heroAnimActive('about') ? -26 : -18 })
					.opacity(this.heroAnimActive('about') ? 1 : 0.55)
			} else {
				// Storage: circular storage ring arc + breathing drive core
				Progress({ value: this.storageRingPercent(), total: 100, type: ProgressType.Ring })
					.width(74)
					.height(74)
					.color('#8B5CF6')
					.backgroundColor(this.tintColor('#8B5CF6', this.themeDark ? 0.22 : 0.14))
					.style({ strokeWidth: 7 })
					.scale(this.heroAnimActive('storage') ? { x: 1.05, y: 1.05 } : { x: 0.97, y: 0.97 })

				Column({ space: 2 }) {
					SymbolGlyph($r('sys.symbol.externaldrive_fill'))
						.fontSize(this.fs(18))
						.fontColor(['#8B5CF6'])
					Text(`${this.storageRingPercent()}%`)
						.fontSize(this.fs(9.5))
						.fontFamily('monospace')
						.fontWeight(FontWeight.Bold)
						.fontColor(this.textPrimary())
				}
				.alignItems(HorizontalAlign.Center)
			}
		}
		.width(106)
		.height(98)
		.flexShrink(0)
	}

	/** Vivid Animated Atmospheric Hero Showcase Stage (`136-156vp`, `24vp` rounded glass card). */
	@Builder
	subpageHero(target: string, title: ResourceStr, desc: ResourceStr) {
		Row({ space: 14 }) {
			Column({ space: 10 }) {
				Row({ space: 10 }) {
					Row() {
						SymbolGlyph(this.tileSymbol(target))
							.fontSize(this.fs(20))
							.fontColor([Color.White])
					}
					.width(40)
					.height(40)
					.borderRadius(12)
					.backgroundColor(this.heroStageHue(target))
					.justifyContent(FlexAlign.Center)
					.alignItems(VerticalAlign.Center)
					.geometryTransition(!this.wide && this.drillHeroGeoId === `settings_hero_${target}`
						? `settings_hero_${target}` : '')

					Column({ space: 3 }) {
						Text(title)
							.fontSize(this.fs(18))
							.fontWeight(FontWeight.Bold)
							.fontColor(this.textPrimary())
							.maxLines(1)
						if (this.heroStatusText(target) !== '') {
							Row({ space: 5 }) {
								Row()
									.width(7)
									.height(7)
									.borderRadius(4)
									.backgroundColor(this.heroStatusColor(target))
								Text(this.heroStatusText(target))
									.fontSize(this.fs(12))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.heroStatusColor(target))
									.maxLines(1)
							}
							.alignItems(VerticalAlign.Center)
						}
					}
					.alignItems(HorizontalAlign.Start)
					.layoutWeight(1)
				}
				.width('100%')
				.alignItems(VerticalAlign.Center)

				if (desc !== '') {
					Text(desc)
						.fontSize(this.fs(12.5))
						.lineHeight(19)
						.fontColor(this.textSecondary())
						.maxLines(3)
						.textOverflow({ overflow: TextOverflow.Ellipsis })
						.width('100%')
				}
			}
			.layoutWeight(1)
			.alignItems(HorizontalAlign.Start)

			this.heroVisualMotif(target)
		}
		.width('100%')
		.constraintSize({ minHeight: 138 })
		.padding(18)
		.borderRadius(24)
		.clip(true)
		.linearGradient({ angle: 135, colors: this.heroStageGradient(target) })
		.border({ width: 0.75, color: this.heroStageBorder(target) })
		.systemMaterial(this.surfaceMaterial())
		.alignItems(VerticalAlign.Center)
	}

	/** Consistent key-value readout row inside a grouped `22vp` elevated card. */
	@Builder
	kvRow(label: ResourceStr, val: ResourceStr, monospace: boolean = false) {
		Row({ space: 12 }) {
			Text(label)
				.fontSize(this.fs(14.5))
				.fontWeight(FontWeight.Medium)
				.fontColor(this.textPrimary())
				.layoutWeight(1)
			Text(val)
				.fontSize(this.fs(13.5))
				.fontFamily(monospace ? 'monospace' : '')
				.fontColor(this.textSecondary())
				.maxLines(1)
				.textOverflow({ overflow: TextOverflow.Ellipsis })
		}
		.width('100%')
		.constraintSize({ minHeight: 48 })
		.padding({ left: 16, right: 16, top: 10, bottom: 10 })
		.alignItems(VerticalAlign.Center)
	}

	/** Reactive trailing pill text resolved inside `navRow` so ArkUI V2
	 *  tracks `@Local`/`@Param` mutations instead of freezing `@Builder` args. */
	private navRowTrailing(target: string): ResourceStr {
		switch (target) {
			case 'appearance':
				return this.themeValue();
			case 'language':
				return this.localeValue();
			case 'tabbar':
				return this.materialLabel();
			case 'notifications':
				return this.notificationsValue();
			case 'voice':
				return this.voiceValue();
			case 'providers':
				return this.providersBadge;
			case 'models':
				return this.defaultModelBadge;
			case 'usage':
				return this.usageBadge;
			case 'workbench':
				return this.workbenchValue();
			case 'computers':
				return this.sessionsValue();
			case 'about':
				return this.version === '' ? '—' : `v${this.version}`;
			case 'storage':
				return this.formatBytes(this.cacheBytes);
			default:
				return '';
		}
	}

	/** Reactive green status indicator resolved inside `navRow`. */
	private navRowGreen(target: string): boolean {
		if (target === 'workbench') {
			return this.localIsRunning();
		}
		if (target === 'notifications') {
			return this.notificationsOn && !this.notifyDnd;
		}
		if (target === 'computers') {
			return this.sessionCount > 0;
		}
		if (target === 'providers') {
			return this.providersBadge !== '';
		}
		return false;
	}

	/** Consistent squircle-badge navigation row for both wide rail and phone hub. */
	@Builder
	navRow(label: Resource, subtitle: ResourceStr, target: string) {
		Row({ space: 12 }) {
			Row() {
				SymbolGlyph(this.tileSymbol(target))
					.fontSize(this.fs(18))
					.fontColor([Color.White])
			}
			.width(36)
			.height(36)
			.borderRadius(10)
			.backgroundColor(this.tileColor(target))
			.justifyContent(FlexAlign.Center)
			.alignItems(VerticalAlign.Center)
			.geometryTransition(!this.wide && this.drillHeroGeoId === `settings_hero_${target}`
				? `settings_hero_${target}` : '')

			Column({ space: 2 }) {
				Text(label)
					.fontSize(this.fs(15.5))
					.fontWeight(this.isNavSelected(target) ? FontWeight.Bold : FontWeight.Medium)
					.fontColor(this.isNavSelected(target) ? this.accentColor() : this.textPrimary())
					.maxLines(1)
				Text(subtitle)
					.fontSize(this.fs(12))
					.fontColor(this.textSecondary())
					.maxLines(1)
					.textOverflow({ overflow: TextOverflow.Ellipsis })
			}
			.alignItems(HorizontalAlign.Start)
			.layoutWeight(1)

			if (this.navRowTrailing(target) !== '') {
				Text(this.navRowTrailing(target))
					.fontSize(this.fs(12))
					.fontWeight(FontWeight.Medium)
					.fontColor(this.navRowGreen(target)
						? '#10B981'
						: (this.isNavSelected(target) ? this.accentColor() : this.textSecondary()))
					.padding({ left: 8, right: 8, top: 3, bottom: 3 })
					.borderRadius(999)
					.backgroundColor(this.navRowGreen(target)
						? (this.themeDark ? '#2610B981' : '#1A10B981')
						: (this.isNavSelected(target) ? this.tint(this.themeDark ? 0.22 : 0.14) : this.chipBg()))
					.maxLines(1)
			}
			if (!this.wide) {
				SymbolGlyph($r('sys.symbol.chevron_right'))
					.fontSize(this.fs(15))
					.fontColor([this.textSecondary()])
			}
		}
		.width('100%')
		.constraintSize({ minHeight: this.wide ? 58 : 66 })
		.padding({ left: 12, right: 12, top: 8, bottom: 8 })
		.borderRadius(0)
		.alignItems(VerticalAlign.Center)
		.backgroundColor(this.wide
			? (this.isNavSelected(target) ? this.tint(this.themeDark ? 0.18 : 0.12) : Color.Transparent)
			: this.cardBg())
		.animation({ duration: 220, curve: Curve.EaseInOut })
		.hoverEffect(HoverEffect.Highlight)
		.accessibilityDescription(this.isNavSelected(target) ? this.selectedLabel : '')
		.onClick(() => this.goTo(target))
	}

	/** Reactive Code Workbench nav row so live loopback probe state updates inline. */
	@Builder
	workbenchNavRow(target: string) {
		this.navRow(
			$r('app.string.settings_workbench'),
			$r('app.string.settings_workbench_sub'),
			target,
		)
	}

	/** Reactive Interface Material nav row so live tier label updates inline. */
	@Builder
	materialNavRow(target: string) {
		this.navRow(
			$r('app.string.settings_material'),
			$r('app.string.settings_material_sub'),
			target,
		)
	}

	private materialLabel(): ResourceStr {
		if (this.material === '0') {
			return $r('app.string.material_regular');
		}
		if (this.material === '1') {
			return $r('app.string.material_balanced');
		}
		if (this.material === '2') {
			return $r('app.string.material_thin');
		}
		if (this.material === '3') {
			return $r('app.string.material_ultra');
		}
		return $r('app.string.material_balanced');
	}

	private materialDescription(): Resource {
		if (this.material === '0') {
			return $r('app.string.material_regular_desc');
		}
		if (this.material === '2') {
			return $r('app.string.material_thin_desc');
		}
		if (this.material === '3') {
			return $r('app.string.material_ultra_desc');
		}
		return $r('app.string.material_balanced_desc');
	}

	private prefValue(key: string): string {
		if (key === 'theme') {
			return this.theme;
		}
		if (key === 'fontScale') {
			return this.fontScale;
		}
		if (key === 'locale') {
			return this.locale;
		}
		if (key === 'voiceStyle') {
			return this.voiceStyle;
		}
		if (key === 'voiceLocale') {
			return this.voiceLocale;
		}
		if (key === 'material') {
			return this.material;
		}
		if (key === 'localDistro') {
			return this.localDistro;
		}
		return '';
	}

	@Builder
	stops(key: string, values: string[], labels: Resource[], apply: (next: string) => void) {
		CapsuleSegmentButtonV2({
			items: capsuleItems(labels),
			selectedIndex: values.indexOf(this.prefValue(key)),
			onItemClicked: (index: number) => {
				const next = values[index];
				if (next === undefined || next === this.prefValue(key)) {
					triggerHaptic('tick');
					return;
				}
				triggerHaptic('select');
				if (key === 'theme') {
					const toDark = next === 'dark' || (next === 'system' && this.themeDark);
					this.triggerColorTransitionVeil(toDark);
					this.animateColorChange((): void => {
						this.pick('theme', next, () => {
							apply(next);
						});
					});
					return;
				}
				this.pick(key === 'material' ? 'tabBarMaterial' : key, next, () => {
					apply(next);
				});
			},
			itemFontColor: this.colorMetric(this.textSecondary()),
			itemSelectedFontColor: this.colorMetric(this.inkOn(this.accentColor())),
			itemSelectedBackgroundColor: this.colorMetric(this.accentColor()),
			itemFontSize: LengthMetrics.vp(this.fs(13)),
			itemSelectedFontSize: LengthMetrics.vp(this.fs(13)),
			itemFontWeight: FontWeight.Medium,
			itemSelectedFontWeight: FontWeight.Medium,
			itemBorderRadius: LengthMetrics.vp(16),
		})
			.backgroundColor(this.apiLevel() < 26 ? (this.themeDark ? '#1FFFFFFF' : '#0A000000') : Color.Transparent)
			.width('100%')
	}

	@Builder
	cardHead(title: ResourceStr, hint: ResourceStr, showTitle: boolean) {
		Column({ space: 4 }) {
			if (showTitle) {
				Text(title)
					.fontSize(this.fs(15.5))
					.fontWeight(FontWeight.Medium)
					.fontColor(this.textPrimary())
					.width('100%')
			}
			if (hint !== '') {
				Text(hint)
					.fontSize(this.fs(12))
					.fontColor(this.textSecondary())
					.width('100%')
			}
		}
		.width('100%')
	}

	@Builder
	swatchRow() {
		Row({ space: 8 }) {
			ForEach(this.swatches(), (item: AccentSwatch) => {
				Stack() {
					Row()
						.width(30)
						.height(30)
						.borderRadius(15)
						.backgroundColor(item.hex)
					if (this.accent === item.id) {
						SymbolGlyph($r('sys.symbol.checkmark'))
							.fontSize(this.fs(14))
							.fontWeight(FontWeight.Bold)
							.fontColor([this.inkOn(item.hex)])
					}
				}
				.width(42)
				.height(42)
				.borderRadius(21)
				.hoverEffect(HoverEffect.Scale)
				.accessibilityText(item.label)
				.accessibilityDescription(this.accent === item.id ? this.selectedLabel : '')
				.stateStyles({
					pressed: { .scale({ x: 0.9, y: 0.9 }) },
				})
				.onClick(() => {
					triggerHaptic('select');
					this.triggerColorTransitionVeil(this.themeDark, item.hex);
					this.animateColorChange((): void => {
						this.pick('accent', item.id, () => {
							this.accent = item.id;
						});
					});
				})
				.border(this.accent === item.id
					? { width: 2, color: this.textPrimary() }
					: { width: 2, color: Color.Transparent })
			}, (item: AccentSwatch) => item.id)

			Stack() {
				HdsColorPicker({
					initialColor: this.customAccent,
					initialFavoriteColors: this.favorites(),
					options: { circleRadius: 15 },
					onColorSelected: (color: string): void => {
						this.applyCustomAccent(color);
					},
					onFavoriteColorsUpdate: (list: string[]): void => {
						this.commit('accentFavorites', JSON.stringify(list));
					},
				})
			}
			.width(42)
			.height(42)
			.borderRadius(21)
			.alignContent(Alignment.Center)
			.border(this.accent === 'custom'
				? { width: 2, color: this.textPrimary() }
				: { width: 2, color: Color.Transparent })

			Blank()

			Text(this.accentColor().toUpperCase())
				.fontSize(this.fs(11.5))
				.fontFamily('monospace')
				.fontWeight(FontWeight.Medium)
				.fontColor(this.accentColor())
				.padding({ left: 8, right: 8, top: 4, bottom: 4 })
				.borderRadius(999)
				.backgroundColor(this.tint(this.themeDark ? 0.20 : 0.14))
		}
		.width('100%')
		.alignItems(VerticalAlign.Center)
	}

	private favorites(): string[] {
		const raw = PrefsStore.get('accentFavorites', '');
		if (raw === '') {
			return [];
		}
		try {
			const parsed = JSON.parse(raw) as string[];
			return Array.isArray(parsed) ? parsed : [];
		} catch (e) {
			return [];
		}
	}

	private applyCustomAccent(hex: string): void {
		const match = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(hex);
		if (!match) {
			return;
		}
		const digits = match[1]!;
		const normalized = `#${(digits.length === 8 ? digits.slice(2) : digits).toUpperCase()}`;
		this.triggerColorTransitionVeil(this.themeDark, normalized);
		this.animateColorChange((): void => {
			this.accent = 'custom';
			this.customAccent = normalized;
		});
		PrefsStore.set('accent', 'custom');
		PrefsStore.set('accentCustom', normalized);
		this.onCustomAccent(normalized);
	}

	private previewFontSize(): number {
		return effectiveFontScaleStep(this.fontScale, this.fontFollowSystem, this.systemFontScale);
	}

	private fontScaleSliderIndex(): number {
		const effective = `${this.previewFontSize()}`;
		const idx = FONT_SCALE_STOPS.indexOf(effective);
		return idx >= 0 ? idx : 2;
	}

	private fontScaleLabelForIndex(idx: number): Resource {
		if (idx === 0) {
			return $r('app.string.font_xs');
		}
		if (idx === 1) {
			return $r('app.string.font_small');
		}
		if (idx === 3) {
			return $r('app.string.font_large');
		}
		if (idx === 4) {
			return $r('app.string.font_xl');
		}
		return $r('app.string.font_default');
	}

	private fontScaleLabel(): Resource {
		return this.fontScaleLabelForIndex(this.fontScaleSliderIndex());
	}

	private setFontFollowSystem(next: boolean): void {
		this.fontFollowSystem = next;
		this.commit('fontFollowSystem', next ? '1' : '0');
		if (next) {
			const sysStep = `${resolveSystemFontStep(this.systemFontScale)}`;
			this.fontScale = sysStep;
			this.commit('fontScale', sysStep);
		}
	}

	/* ---- 1. Appearance subpage (Theme + Accent + 5-Stop Font + Material) - */

	@Builder
	appearancePage() {
		Scroll() {
			Column({ space: 16 }) {
				// Vivid Animated Atmospheric Hero Showcase Stage + live chat theme/accent/font preview.
				Column({ space: 14 }) {
					Row({ space: 14 }) {
						Column({ space: 8 }) {
							Row({ space: 10 }) {
								Row() {
									SymbolGlyph(this.tileSymbol('appearance'))
										.fontSize(this.fs(20))
										.fontColor([Color.White])
								}
								.width(40)
								.height(40)
								.borderRadius(12)
								.backgroundColor(this.heroStageHue('appearance'))
								.justifyContent(FlexAlign.Center)
								.alignItems(VerticalAlign.Center)
								.geometryTransition(!this.wide && this.drillHeroGeoId === 'settings_hero_appearance'
									? 'settings_hero_appearance' : '')

								Column({ space: 3 }) {
									Text($r('app.string.settings_appearance'))
										.fontSize(this.fs(18))
										.fontWeight(FontWeight.Bold)
										.fontColor(this.textPrimary())
									Text(this.themeValue())
										.fontSize(this.fs(12))
										.fontWeight(FontWeight.Medium)
										.fontColor(this.accentColor())
								}
								.alignItems(HorizontalAlign.Start)
								.layoutWeight(1)
							}
							.width('100%')
							.alignItems(VerticalAlign.Center)

							Text($r('app.string.settings_appearance_sub'))
								.fontSize(this.fs(12.5))
								.lineHeight(18)
								.fontColor(this.textSecondary())
								.maxLines(2)
						}
						.layoutWeight(1)
						.alignItems(HorizontalAlign.Start)

						this.heroVisualMotif('appearance')
					}
					.width('100%')
					.alignItems(VerticalAlign.Center)

					// Embedded live theme & font preview stage.
					Column({ space: 10 }) {
						Row({ space: 8 }) {
							Row() {
								Text('M')
									.fontSize(this.fs(12))
									.fontWeight(FontWeight.Bold)
									.fontColor(this.inkOn(this.accentColor()))
							}
							.width(28)
							.height(28)
							.borderRadius(14)
							.backgroundColor(this.accentColor())
							.justifyContent(FlexAlign.Center)
							.alignItems(VerticalAlign.Center)

							Text($r('app.string.appearance_preview_message'))
								.fontSize(this.previewFontSize())
								.fontColor(this.textPrimary())
								.maxLines(2)
								.textOverflow({ overflow: TextOverflow.Ellipsis })
								.layoutWeight(1)
						}
						.width('100%')
						.alignItems(VerticalAlign.Center)

						Row() {
							Text($r('app.string.appearance_preview_reply'))
								.fontSize(this.previewFontSize())
								.fontColor(this.inkOn(this.accentColor()))
								.maxLines(2)
								.textOverflow({ overflow: TextOverflow.Ellipsis })
								.padding({ left: 12, right: 12, top: 6, bottom: 6 })
								.borderRadius(14)
								.backgroundColor(this.accentColor())
						}
						.width('100%')
						.justifyContent(FlexAlign.End)
					}
					.width('100%')
					.padding(14)
					.borderRadius(16)
					.backgroundColor(this.subtlePanelBg())
					.border({ width: 0.5, color: this.hairline() })
					.animation({ duration: 260, curve: Curve.EaseInOut })
				}
				.width('100%')
				.constraintSize({ minHeight: 152 })
				.padding(18)
				.borderRadius(24)
				.clip(true)
				.linearGradient({ angle: 135, colors: this.heroStageGradient('appearance') })
				.border({ width: 0.75, color: this.heroStageBorder('appearance') })
				.systemMaterial(this.surfaceMaterial())
				.animation({ duration: 260, curve: Curve.EaseInOut })

				// Grouped Theme + Accent Card.
				Column({ space: 14 }) {
					this.cardHead($r('app.string.theme_title'), '', true)
					this.stops('theme', ['system', 'light', 'dark'],
						[$r('app.string.theme_system'), $r('app.string.theme_light'), $r('app.string.theme_dark')],
						(next: string) => {
							this.theme = next;
						})

					Divider().color(this.hairline())

					this.cardHead($r('app.string.accent_title'), '', true)
					this.swatchRow()
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())
				.animation({ duration: 260, curve: Curve.EaseInOut })

				// Folded Display Language Card (instant live language switching without app restart).
				Column({ space: 10 }) {
					Row({ space: 10 }) {
						Row() {
							SymbolGlyph(this.tileSymbol('language'))
								.fontSize(this.fs(18))
								.fontColor([Color.White])
						}
						.width(36)
						.height(36)
						.borderRadius(10)
						.backgroundColor(this.tileColor('language'))
						.justifyContent(FlexAlign.Center)
						.alignItems(VerticalAlign.Center)

						Column({ space: 2 }) {
							Text($r('app.string.settings_language'))
								.fontSize(this.fs(15.5))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
							Text($r('app.string.settings_language_sub'))
								.fontSize(this.fs(12))
								.fontColor(this.textSecondary())
						}
						.alignItems(HorizontalAlign.Start)
						.layoutWeight(1)

						Text(this.localeValue())
							.fontSize(this.fs(12))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.accentColor())
							.padding({ left: 8, right: 8, top: 3, bottom: 3 })
							.borderRadius(999)
							.backgroundColor(this.tint(this.themeDark ? 0.20 : 0.14))
					}
					.width('100%')
					.alignItems(VerticalAlign.Center)

					Column({ space: 6 }) {
						ForEach(LANGUAGE_OPTIONS, (opt: LanguageOptionItem) => {
							Row({ space: 12 }) {
								Column({ space: 2 }) {
									Text(opt.nativeLabel)
										.fontSize(this.fs(14.5))
										.fontWeight(this.isLocaleActive(opt.code) ? FontWeight.Bold : FontWeight.Medium)
										.fontColor(this.isLocaleActive(opt.code) ? this.accentColor() : this.textPrimary())
									Text(opt.subLabel)
										.fontSize(this.fs(12))
										.fontColor(this.textSecondary())
								}
								.alignItems(HorizontalAlign.Start)
								.layoutWeight(1)

								if (this.isLocaleActive(opt.code)) {
									SymbolGlyph($r('sys.symbol.checkmark_circle_fill'))
										.fontSize(this.fs(19))
										.fontColor([this.accentColor()])
								}
							}
							.width('100%')
							.constraintSize({ minHeight: 54 })
							.padding({ left: 12, right: 12, top: 8, bottom: 8 })
							.borderRadius(14)
							.alignItems(VerticalAlign.Center)
							.backgroundColor(this.isLocaleActive(opt.code)
								? this.tint(this.themeDark ? 0.16 : 0.10)
								: this.subtlePanelBg())
							.border(this.isLocaleActive(opt.code)
								? { width: 1.2, color: this.accentColor() }
								: { width: 0.5, color: this.hairline() })
							.hoverEffect(HoverEffect.Highlight)
							.accessibilityDescription(this.isLocaleActive(opt.code) ? this.selectedLabel : '')
							.onClick(() => {
								this.selectAppLocale(opt.code);
							})
						}, (opt: LanguageOptionItem) => `inline_lang_${opt.code}`)
					}
					.width('100%')
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())
				.animation({ duration: 260, curve: Curve.EaseInOut })

				// 5-Stop Font Scale Slider + Follow System Text Size Toggle Card.
				Column({ space: 12 }) {
					Row({ space: 8 }) {
						Text($r('app.string.font_scale_title'))
							.fontSize(this.fs(15.5))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.textPrimary())
							.layoutWeight(1)
						Text(`${this.previewFontSize()}vp`)
							.fontSize(this.fs(11.5))
							.fontFamily('monospace')
							.fontWeight(FontWeight.Medium)
							.fontColor(this.textSecondary())
							.padding({ left: 7, right: 7, top: 3, bottom: 3 })
							.borderRadius(999)
							.backgroundColor(this.chipBg())
						Text(this.fontScaleLabel())
							.fontSize(this.fs(12))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.accentColor())
							.padding({ left: 8, right: 8, top: 3, bottom: 3 })
							.borderRadius(999)
							.backgroundColor(this.tint(this.themeDark ? 0.20 : 0.14))
					}
					.width('100%')
					.alignItems(VerticalAlign.Center)

					// Native Follow System Text Size Toggle reading HarmonyOS system fontSizeScale.
					Row({ space: 12 }) {
						Column({ space: 2 }) {
							Text($r('app.string.font_follow_system'))
								.fontSize(this.fs(14.5))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
							Text(`${Math.round(this.systemFontScale * 100)}%`)
								.fontSize(this.fs(12))
								.fontFamily('monospace')
								.fontColor(this.textSecondary())
						}
						.alignItems(HorizontalAlign.Start)
						.layoutWeight(1)

						Toggle({ type: ToggleType.Switch, isOn: this.fontFollowSystem })
							.selectedColor(this.accentColor())
							.onChange((isOn: boolean) => {
								if (isOn !== this.fontFollowSystem) {
									triggerHaptic('toggle');
									this.setFontFollowSystem(isOn);
								}
							})
					}
					.width('100%')
					.padding({ left: 12, right: 12, top: 8, bottom: 8 })
					.borderRadius(14)
					.backgroundColor(this.subtlePanelBg())
					.alignItems(VerticalAlign.Center)

					Row({ space: 10 }) {
						Text('A')
							.fontSize(this.fs(11.5))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.textSecondary())
						Slider({
							value: this.fontScaleSliderIndex(),
							min: 0,
							max: 4,
							step: 1,
							style: SliderStyle.OutSet,
						})
							.layoutWeight(1)
							.selectedColor(this.accentColor())
							.blockColor(this.accentColor())
							.trackColor(this.themeDark ? '#33FFFFFF' : '#1F000000')
							.showSteps(true)
							.enabled(!this.fontFollowSystem)
							.onChange((val: number, mode: SliderChangeMode) => {
								if (this.fontFollowSystem) {
									return;
								}
								if (mode !== SliderChangeMode.End && mode !== SliderChangeMode.Click && mode !== SliderChangeMode.Moving) {
									return;
								}
								const stop = FONT_SCALE_STOPS[Math.round(val)];
								if (stop === undefined || stop === this.fontScale) {
									return;
								}
								triggerHaptic('tick');
								this.pick('fontScale', stop, () => {
									this.fontScale = stop;
								});
							})
						Text('A')
							.fontSize(this.fs(19))
							.fontWeight(FontWeight.Bold)
							.fontColor(this.textPrimary())
					}
					.width('100%')
					.opacity(this.fontFollowSystem ? 0.52 : 1)
					.alignItems(VerticalAlign.Center)

					// Tappable 5-stop labels directly under the unified Slider (极小 / 小 / 标准 / 大 / 特大).
					Row() {
						ForEach([0, 1, 2, 3, 4], (idx: number) => {
							Text(this.fontScaleLabelForIndex(idx))
								.fontSize(this.fs(12))
								.fontWeight(this.fontScaleSliderIndex() === idx ? FontWeight.Bold : FontWeight.Medium)
								.fontColor(this.fontScaleSliderIndex() === idx
									? this.accentColor() : this.textSecondary())
								.textAlign(idx === 0
									? TextAlign.Start
									: (idx === 4 ? TextAlign.End : TextAlign.Center))
								.layoutWeight(1)
								.padding({ top: 4, bottom: 4 })
								.onClick(() => {
									const stop = FONT_SCALE_STOPS[idx];
									if (stop === undefined) {
										return;
									}
									triggerHaptic('tick');
									if (this.fontFollowSystem) {
										this.fontFollowSystem = false;
										this.commit('fontFollowSystem', '0');
									}
									if (stop !== this.fontScale) {
										this.pick('fontScale', stop, () => {
											this.fontScale = stop;
										});
									}
								})
						}, (idx: number): string => `font-stop-${idx}`)
					}
					.width('100%')
					.padding({ left: 10, right: 10 })

					Text($r('app.string.font_scale_sample'))
						.fontSize(this.previewFontSize())
						.lineHeight(Math.round(this.previewFontSize() * 1.45))
						.fontColor(this.textSecondary())
						.width('100%')
						.padding({ left: 12, right: 12, top: 10, bottom: 10 })
						.borderRadius(12)
						.backgroundColor(this.subtlePanelBg())
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())

				// Merged 4-Tier Immersive Light-Sense Interface Material Card.
				Column({ space: 14 }) {
					Row({ space: 12 }) {
						Row() {
							SymbolGlyph(this.tileSymbol('tabbar'))
								.fontSize(this.fs(19))
								.fontColor([Color.White])
						}
						.width(38)
						.height(38)
						.borderRadius(11)
						.backgroundColor(this.tileColor('tabbar'))
						.justifyContent(FlexAlign.Center)
						.alignItems(VerticalAlign.Center)

						Column({ space: 2 }) {
							Text($r('app.string.settings_material'))
								.fontSize(this.fs(15.5))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
							Text($r('app.string.tabbar_hint'))
								.fontSize(this.fs(12))
								.fontColor(this.textSecondary())
						}
						.alignItems(HorizontalAlign.Start)
						.layoutWeight(1)

						Text(this.materialLabel())
							.fontSize(this.fs(12))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.tileColor('tabbar'))
							.padding({ left: 8, right: 8, top: 3, bottom: 3 })
							.borderRadius(999)
							.backgroundColor(this.tintColor(this.tileColor('tabbar'), this.themeDark ? 0.22 : 0.14))
					}
					.width('100%')
					.alignItems(VerticalAlign.Center)

					this.stops('material', ['0', '1', '2', '3'],
						[
							$r('app.string.material_regular'),
							$r('app.string.material_balanced'),
							$r('app.string.material_thin'),
							$r('app.string.material_ultra'),
						],
						(next: string) => {
							this.material = next;
						})

					Column({ space: 8 }) {
						ForEach(MATERIAL_OPTIONS, (opt: MaterialOptionItem) => {
							Row({ space: 12 }) {
								Row({ space: 3 }) {
									ForEach([1, 2, 3, 4], (step: number) => {
										Row()
											.width(4)
											.height(5 + step * 3)
											.borderRadius(2)
											.backgroundColor(step <= opt.bars
												? (this.material === opt.id ? this.accentColor() : this.tileColor('tabbar'))
												: this.hairline())
									}, (step: number) => `${opt.id}-bar-${step}`)
								}
								.width(34)
								.height(34)
								.borderRadius(10)
								.backgroundColor(this.material === opt.id
									? this.tint(this.themeDark ? 0.22 : 0.14)
									: this.chipBg())
								.justifyContent(FlexAlign.Center)
								.alignItems(VerticalAlign.Bottom)
								.padding({ bottom: 7 })

								Column({ space: 2 }) {
									Text(opt.label)
										.fontSize(this.fs(14.5))
										.fontWeight(this.material === opt.id ? FontWeight.Bold : FontWeight.Medium)
										.fontColor(this.material === opt.id ? this.accentColor() : this.textPrimary())
									Text(opt.desc)
										.fontSize(this.fs(12))
										.fontColor(this.textSecondary())
										.maxLines(1)
										.textOverflow({ overflow: TextOverflow.Ellipsis })
								}
								.alignItems(HorizontalAlign.Start)
								.layoutWeight(1)

								if (this.material === opt.id) {
									SymbolGlyph($r('sys.symbol.checkmark_circle_fill'))
										.fontSize(this.fs(19))
										.fontColor([this.accentColor()])
								}
							}
							.width('100%')
							.padding(12)
							.borderRadius(16)
							.backgroundColor(this.subtlePanelBg())
							.border(this.material === opt.id
								? { width: 1.5, color: this.accentColor() }
								: { width: 0.5, color: this.hairline() })
							.hoverEffect(HoverEffect.Highlight)
							.accessibilityDescription(this.material === opt.id ? this.selectedLabel : '')
							.onClick(() => {
								if (this.material !== opt.id) {
									triggerHaptic('select');
									this.material = opt.id;
									this.commit('tabBarMaterial', opt.id);
								} else {
									triggerHaptic('tick');
								}
							})
						}, (opt: MaterialOptionItem) => opt.id)
					}
					.width('100%')
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())
				.animation({ duration: 260, curve: Curve.EaseInOut })

				// Configurable AI Settings Search Helper Model Card.
				this.searchAgentModelCard()
			}
			.width('100%')
			.constraintSize({ maxWidth: this.wide ? 680 : 1200 })
			.padding({ left: 16, right: 16, top: this.contentTop(), bottom: this.contentBottom() })
		}
		.height('100%')
		.scrollBar(BarState.Off)
		.fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(72) })
		.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
		.align(Alignment.TopStart)
		.transition(TransitionEffect.OPACITY
			.combine(TransitionEffect.translate({ x: 28 }))
			.animation({ duration: 240, curve: Curve.FastOutSlowIn }))
	}

	private selectAppLocale(code: string): void {
		if (!this.isLocaleActive(code)) {
			triggerHaptic('confirm');
			applyAppLanguage(this.getUIContext().getHostContext(), code);
			this.pick('locale', code, () => {
				this.locale = code;
			});
			try {
				const res = this.getUIContext().getHostContext()?.resourceManager;
				if (res) {
					this.selectedLabel = res.getStringSync($r('app.string.a11y_selected').id);
				}
			} catch (_e) {
				// ignore resource refresh failure
			}
		} else {
			triggerHaptic('tick');
		}
	}

	/* ---- 2. Language subpage -------------------------------------------- */

	@Builder
	languagePage() {
		Scroll() {
			Column({ space: 16 }) {
				this.subpageHero(
					'language',
					$r('app.string.settings_language'),
					$r('app.string.settings_language_sub'),
				)

				Column({ space: 0 }) {
					ForEach(LANGUAGE_OPTIONS, (opt: LanguageOptionItem, idx: number) => {
						Column({ space: 0 }) {
							if (idx > 0) {
								Divider().color(this.hairline()).margin({ left: 16, right: 16 })
							}
							Row({ space: 12 }) {
								Column({ space: 2 }) {
									Text(opt.nativeLabel)
										.fontSize(this.fs(15.5))
										.fontWeight(this.isLocaleActive(opt.code) ? FontWeight.Bold : FontWeight.Medium)
										.fontColor(this.isLocaleActive(opt.code) ? this.accentColor() : this.textPrimary())
									Text(opt.subLabel)
										.fontSize(this.fs(12))
										.fontColor(this.textSecondary())
								}
								.alignItems(HorizontalAlign.Start)
								.layoutWeight(1)

								if (this.isLocaleActive(opt.code)) {
									SymbolGlyph($r('sys.symbol.checkmark_circle_fill'))
										.fontSize(this.fs(20))
										.fontColor([this.accentColor()])
								}
							}
							.width('100%')
							.constraintSize({ minHeight: 62 })
							.padding({ left: 16, right: 16, top: 10, bottom: 10 })
							.alignItems(VerticalAlign.Center)
							.backgroundColor(this.isLocaleActive(opt.code)
								? this.tint(this.themeDark ? 0.14 : 0.09)
								: Color.Transparent)
							.hoverEffect(HoverEffect.Highlight)
							.accessibilityDescription(this.isLocaleActive(opt.code) ? this.selectedLabel : '')
							.onClick(() => {
								if (!this.isLocaleActive(opt.code)) {
									triggerHaptic('confirm');
									applyAppLanguage(this.getUIContext().getHostContext(), opt.code);
									this.pick('locale', opt.code, () => {
										this.locale = opt.code;
									});
									try {
										const res = this.getUIContext().getHostContext()?.resourceManager;
										if (res) {
											this.selectedLabel = res.getStringSync($r('app.string.a11y_selected').id);
										}
									} catch (_e) {
										// ignore resource refresh failure
									}
								} else {
									triggerHaptic('tick');
								}
							})
						}
						.width('100%')
					}, (opt: LanguageOptionItem) => opt.code)
				}
				.width('100%')
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())
			}
			.width('100%')
			.constraintSize({ maxWidth: this.wide ? 680 : 1200 })
			.padding({ left: 16, right: 16, top: this.contentTop(), bottom: this.contentBottom() })
		}
		.height('100%')
		.scrollBar(BarState.Off)
		.fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(72) })
		.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
		.align(Alignment.TopStart)
		.transition(TransitionEffect.OPACITY
			.combine(TransitionEffect.translate({ x: 28 }))
			.animation({ duration: 240, curve: Curve.FastOutSlowIn }))
	}

	private isLocaleActive(code: string): boolean {
		return code.startsWith('zh') ? this.locale.startsWith('zh') : !this.locale.startsWith('zh');
	}

	/* ---- 3. Notifications subpage --------------------------------------- */

	@Builder
	notificationsPage() {
		Scroll() {
			Column({ space: 16 }) {
				// Vivid Animated Atmospheric Hero Showcase Stage for Notifications.
				Row({ space: 14 }) {
					Column({ space: 10 }) {
						Row({ space: 10 }) {
							Column({ space: 3 }) {
								Text($r('app.string.settings_notifications'))
									.fontSize(this.fs(18))
									.fontWeight(FontWeight.Bold)
									.fontColor(this.textPrimary())
								Row({ space: 6 }) {
									Row()
										.width(7)
										.height(7)
										.borderRadius(4)
										.backgroundColor(this.notificationsOn ? '#10B981' : this.textSecondary())
									Text(this.notificationsValue())
										.fontSize(this.fs(12))
										.fontWeight(FontWeight.Medium)
										.fontColor(this.notificationsOn ? '#10B981' : this.textSecondary())
								}
								.alignItems(VerticalAlign.Center)
							}
							.alignItems(HorizontalAlign.Start)
							.layoutWeight(1)
						}
						.width('100%')

						Text($r('app.string.notify_hero_desc'))
							.fontSize(this.fs(12.5))
							.lineHeight(18)
							.fontColor(this.textSecondary())
							.maxLines(2)
							.width('100%')

						Button({ type: ButtonType.Normal }) {
							Text($r('app.string.notify_open_system'))
								.fontSize(this.fs(12))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
						}
						.height(32)
						.padding({ left: 12, right: 12 })
						.borderRadius(16)
						.backgroundColor(this.chipBg())
						.hoverEffect(HoverEffect.Highlight)
						.onClick(() => {
							const ctx = this.abilityContext();
							if (ctx !== null) {
								this.openNotificationSettings(ctx);
							}
						})
					}
					.layoutWeight(1)
					.alignItems(HorizontalAlign.Start)

					this.heroVisualMotif('notifications')
				}
				.width('100%')
				.constraintSize({ minHeight: 142 })
				.padding(18)
				.borderRadius(24)
				.clip(true)
				.linearGradient({ angle: 135, colors: this.heroStageGradient('notifications') })
				.border({ width: 0.75, color: this.notificationsOn ? '#6610B981' : this.heroStageBorder('notifications') })
				.systemMaterial(this.surfaceMaterial())
				.alignItems(VerticalAlign.Center)

				// Grouped native Toggle card.
				Column({ space: 0 }) {
					Row({ space: 12 }) {
						Column({ space: 2 }) {
							Text($r('app.string.notify_allow'))
								.fontSize(this.fs(15))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
							Text($r('app.string.notify_allow_sub'))
								.fontSize(this.fs(12))
								.fontColor(this.textSecondary())
						}
						.alignItems(HorizontalAlign.Start)
						.layoutWeight(1)
						Toggle({ type: ToggleType.Switch, isOn: this.notificationsOn })
							.selectedColor(this.accentColor())
							.onChange((isOn: boolean) => {
								if (isOn !== this.notificationsOn) {
									triggerHaptic('toggle');
									this.setNotificationsOn(isOn);
								}
							})
					}
					.width('100%')
					.padding(16)
					.alignItems(VerticalAlign.Center)

					Divider().color(this.hairline()).margin({ left: 16, right: 16 })

					Row({ space: 12 }) {
						Column({ space: 2 }) {
							Text($r('app.string.notify_turn_done'))
								.fontSize(this.fs(15))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
							Text($r('app.string.notify_turn_done_sub'))
								.fontSize(this.fs(12))
								.fontColor(this.textSecondary())
						}
						.alignItems(HorizontalAlign.Start)
						.layoutWeight(1)
						Toggle({ type: ToggleType.Switch, isOn: this.notifyOnFinish })
							.selectedColor(this.accentColor())
							.onChange((isOn: boolean) => {
								if (isOn !== this.notifyOnFinish) {
									triggerHaptic('toggle');
									this.setTurnDone(isOn);
								}
							})
					}
					.width('100%')
					.padding(16)
					.alignItems(VerticalAlign.Center)

					Divider().color(this.hairline()).margin({ left: 16, right: 16 })

					Row({ space: 12 }) {
						Column({ space: 2 }) {
							Text($r('app.string.notify_dnd'))
								.fontSize(this.fs(15))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
							Text($r('app.string.notify_dnd_sub'))
								.fontSize(this.fs(12))
								.fontColor(this.textSecondary())
						}
						.alignItems(HorizontalAlign.Start)
						.layoutWeight(1)
						Toggle({ type: ToggleType.Switch, isOn: this.notifyDnd })
							.selectedColor(this.accentColor())
							.onChange((isOn: boolean) => {
								if (isOn !== this.notifyDnd) {
									triggerHaptic('toggle');
									this.setDnd(isOn);
								}
							})
					}
					.width('100%')
					.padding(16)
					.alignItems(VerticalAlign.Center)
				}
				.width('100%')
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())

				// Test Notification Card.
				Row({ space: 12 }) {
					Column({ space: 2 }) {
						Text($r('app.string.notify_test'))
							.fontSize(this.fs(15))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.textPrimary())
						Text($r('app.string.notify_test_sub'))
							.fontSize(this.fs(12))
							.fontColor(this.textSecondary())
					}
					.alignItems(HorizontalAlign.Start)
					.layoutWeight(1)

					Button({ type: ButtonType.Normal }) {
						Row({ space: 6 }) {
							SymbolGlyph($r('sys.symbol.bell_fill'))
								.fontSize(this.fs(14))
								.fontColor([this.inkOn(this.accentColor())])
							Text($r('app.string.notify_test'))
								.fontSize(this.fs(13))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.inkOn(this.accentColor()))
						}
						.alignItems(VerticalAlign.Center)
					}
					.height(38)
					.padding({ left: 14, right: 14 })
					.borderRadius(19)
					.backgroundColor(this.accentColor())
					.hoverEffect(HoverEffect.Highlight)
					.onClick(() => {
						if (!this.readNotificationsOn()) {
							this.getUIContext().getPromptAction().showToast({
								message: $r('app.string.notify_test_needs_allow'),
								duration: 2000,
							});
							return;
						}
						this.onTestNotify();
					})
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())
				.alignItems(VerticalAlign.Center)
			}
			.width('100%')
			.constraintSize({ maxWidth: this.wide ? 680 : 1200 })
			.padding({ left: 16, right: 16, top: this.contentTop(), bottom: this.contentBottom() })
		}
		.height('100%')
		.scrollBar(BarState.Off)
		.fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(72) })
		.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
		.align(Alignment.TopStart)
		.transition(TransitionEffect.OPACITY
			.combine(TransitionEffect.translate({ x: 28 }))
			.animation({ duration: 240, curve: Curve.FastOutSlowIn }))
	}

	/* ---- 4. Voice subpage (CoreSpeechKit TTS + TextReader + ASR) -------- */

	@Builder
	voicePage() {
		Scroll() {
			Column({ space: 16 }) {
				this.subpageHero(
					'voice',
					$r('app.string.settings_voice'),
					$r('app.string.voice_hero_desc'),
				)

				// Voice Output Card: CoreSpeechKit TTS speakers, style, speed/pitch sliders, live Preview & TextReader.
				Column({ space: 14 }) {
					Row({ space: 12 }) {
						Row() {
							SymbolGlyph($r('sys.symbol.speaker_wave_2_fill'))
								.fontSize(this.fs(19))
								.fontColor([this.speechState === 'speaking' ? this.inkOn(this.accentColor()) : this.tileColor('voice')])
						}
						.width(40)
						.height(40)
						.borderRadius(12)
						.backgroundColor(this.speechState === 'speaking'
							? this.accentColor()
							: this.tintColor(this.tileColor('voice'), this.themeDark ? 0.22 : 0.14))
						.justifyContent(FlexAlign.Center)
						.alignItems(VerticalAlign.Center)

						Column({ space: 3 }) {
							Text($r('app.string.voice_engine_title'))
								.fontSize(this.fs(14.5))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
							Text(this.speechParamsReadout())
								.fontSize(this.fs(12))
								.fontFamily('monospace')
								.fontColor(this.textSecondary())
								.maxLines(1)
								.textOverflow({ overflow: TextOverflow.Ellipsis })
						}
						.alignItems(HorizontalAlign.Start)
						.layoutWeight(1)
					}
					.width('100%')
					.alignItems(VerticalAlign.Center)

					// Discovered speakers from CoreSpeechKit listVoices().
					if (this.speechVoices.length > 0) {
						Column({ space: 8 }) {
							Text($r('app.string.voice_speaker_title'))
								.fontSize(this.fs(13))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textSecondary())
								.width('100%')
							Flex({ wrap: FlexWrap.Wrap }) {
								Row({ space: 5 }) {
									if (this.speechPerson < 0) {
										SymbolGlyph($r('sys.symbol.checkmark'))
											.fontSize(this.fs(12))
											.fontColor([this.inkOn(this.accentColor())])
									}
									Text($r('app.string.voice_speaker_auto'))
										.fontSize(this.fs(12))
										.fontWeight(FontWeight.Medium)
										.fontColor(this.speechPerson < 0 ? this.inkOn(this.accentColor()) : this.textPrimary())
								}
								.padding({ left: 10, right: 10, top: 6, bottom: 6 })
								.margin({ right: 8, bottom: 8 })
								.borderRadius(999)
								.backgroundColor(this.speechPerson < 0 ? this.accentColor() : this.chipBg())
								.onClick(() => {
									triggerHaptic('select');
									this.speechPerson = -1;
									this.commit('voicePerson', '');
									void this.probeSpeechEngine();
								})

								ForEach(this.speechVoices, (voice: SpeechVoiceOption) => {
									Row({ space: 5 }) {
										if (this.speechPerson === voice.person) {
											SymbolGlyph($r('sys.symbol.checkmark'))
												.fontSize(this.fs(12))
												.fontColor([this.inkOn(this.accentColor())])
										}
										Text(voice.label)
											.fontSize(this.fs(12))
											.fontWeight(FontWeight.Medium)
											.fontColor(this.speechPerson === voice.person
												? this.inkOn(this.accentColor()) : this.textPrimary())
											.maxLines(1)
									}
									.padding({ left: 10, right: 10, top: 6, bottom: 6 })
									.margin({ right: 8, bottom: 8 })
									.borderRadius(999)
									.backgroundColor(this.speechPerson === voice.person ? this.accentColor() : this.chipBg())
									.onClick(() => {
										triggerHaptic('select');
										this.speechPerson = voice.person;
										this.commit('voicePerson', `${voice.person}`);
										void this.probeSpeechEngine();
									})
								}, (voice: SpeechVoiceOption): string => `${voice.language}:${voice.person}`)
							}
							.width('100%')
						}
						.width('100%')
					}

					// Voice style preset stops (syncs speed & pitch sliders to preset).
					this.cardHead($r('app.string.voice_style_title'), '', true)
					this.stops('voiceStyle', VOICE_STYLES,
						[
							$r('app.string.voice_style_default'),
							$r('app.string.voice_style_concise'),
							$r('app.string.voice_style_warm'),
						],
						(next: string) => {
							this.voiceStyle = next;
							const preset = resolveSpeechVoiceParams(next);
							this.speechSpeed = preset.speed;
							this.speechPitch = preset.pitch;
							this.commit('voiceSpeed', preset.speed.toFixed(2));
							this.commit('voicePitch', preset.pitch.toFixed(2));
						})

					Divider().color(this.hairline())

					// Interactive Speed slider (0.5x – 2.0x) with tick haptic.
					Column({ space: 6 }) {
						Row() {
							Text($r('app.string.voice_speed_title'))
								.fontSize(this.fs(14))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
								.layoutWeight(1)
							Text(`${this.speechSpeed.toFixed(2)}x`)
								.fontSize(this.fs(12))
								.fontFamily('monospace')
								.fontWeight(FontWeight.Medium)
								.fontColor(this.accentColor())
								.padding({ left: 8, right: 8, top: 2, bottom: 2 })
								.borderRadius(999)
								.backgroundColor(this.tint(this.themeDark ? 0.20 : 0.14))
						}
						.width('100%')
						.alignItems(VerticalAlign.Center)

						Row({ space: 8 }) {
							Text('0.5x')
								.fontSize(this.fs(11.5))
								.fontFamily('monospace')
								.fontColor(this.textSecondary())
							Slider({
								value: Math.round(this.speechSpeed * 10),
								min: 5,
								max: 20,
								step: 1,
								style: SliderStyle.OutSet,
							})
								.layoutWeight(1)
								.selectedColor(this.accentColor())
								.blockColor(this.accentColor())
								.trackColor(this.themeDark ? '#33FFFFFF' : '#1F000000')
								.showSteps(false)
								.onChange((val: number, mode: SliderChangeMode) => {
									if (mode !== SliderChangeMode.End && mode !== SliderChangeMode.Click && mode !== SliderChangeMode.Moving) {
										return;
									}
									const next = clampSpeechSpeed(Math.round(val) / 10);
									if (next !== this.speechSpeed) {
										triggerHaptic('tick');
										this.speechSpeed = next;
										this.commit('voiceSpeed', next.toFixed(2));
									}
								})
							Text('2.0x')
								.fontSize(this.fs(11.5))
								.fontFamily('monospace')
								.fontColor(this.textSecondary())
						}
						.width('100%')
						.alignItems(VerticalAlign.Center)
					}
					.width('100%')

					// Interactive Pitch slider (0.5x – 2.0x) with tick haptic.
					Column({ space: 6 }) {
						Row() {
							Text($r('app.string.voice_pitch_title'))
								.fontSize(this.fs(14))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
								.layoutWeight(1)
							Text(`${this.speechPitch.toFixed(2)}x`)
								.fontSize(this.fs(12))
								.fontFamily('monospace')
								.fontWeight(FontWeight.Medium)
								.fontColor(this.accentColor())
								.padding({ left: 8, right: 8, top: 2, bottom: 2 })
								.borderRadius(999)
								.backgroundColor(this.tint(this.themeDark ? 0.20 : 0.14))
						}
						.width('100%')
						.alignItems(VerticalAlign.Center)

						Row({ space: 8 }) {
							Text('0.5x')
								.fontSize(this.fs(11.5))
								.fontFamily('monospace')
								.fontColor(this.textSecondary())
							Slider({
								value: Math.round(this.speechPitch * 10),
								min: 5,
								max: 20,
								step: 1,
								style: SliderStyle.OutSet,
							})
								.layoutWeight(1)
								.selectedColor(this.accentColor())
								.blockColor(this.accentColor())
								.trackColor(this.themeDark ? '#33FFFFFF' : '#1F000000')
								.showSteps(false)
								.onChange((val: number, mode: SliderChangeMode) => {
									if (mode !== SliderChangeMode.End && mode !== SliderChangeMode.Click && mode !== SliderChangeMode.Moving) {
										return;
									}
									const next = clampSpeechPitch(Math.round(val) / 10);
									if (next !== this.speechPitch) {
										triggerHaptic('tick');
										this.speechPitch = next;
										this.commit('voicePitch', next.toFixed(2));
									}
								})
							Text('2.0x')
								.fontSize(this.fs(11.5))
								.fontFamily('monospace')
								.fontColor(this.textSecondary())
						}
						.width('100%')
						.alignItems(VerticalAlign.Center)
					}
					.width('100%')

					Text($r('app.string.voice_preview_sub'))
						.fontSize(this.fs(12.5))
						.fontColor(this.textSecondary())
						.width('100%')

					// Live CoreSpeechKit Preview + Stop & @kit.SpeechKit TextReader native panel launch.
					Row({ space: 10 }) {
						Button({ type: ButtonType.Normal }) {
							Row({ space: 8 }) {
								SymbolGlyph(this.speechState === 'speaking'
									? $r('sys.symbol.stop_circle_fill')
									: $r('sys.symbol.play_fill'))
									.fontSize(this.fs(15))
									.fontColor([this.inkOn(this.accentColor())])
								Text(this.speechState === 'speaking'
									? $r('app.string.voice_preview_stop')
									: $r('app.string.voice_preview_btn'))
									.fontSize(this.fs(14))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.inkOn(this.accentColor()))
							}
							.alignItems(VerticalAlign.Center)
						}
						.layoutWeight(1)
						.height(44)
						.borderRadius(14)
						.backgroundColor(this.accentColor())
						.hoverEffect(HoverEffect.Highlight)
						.onClick(() => {
							void this.toggleVoicePreview();
						})

						Button({ type: ButtonType.Normal }) {
							Row({ space: 6 }) {
								SymbolGlyph($r('sys.symbol.headphones'))
									.fontSize(this.fs(15))
									.fontColor([this.textPrimary()])
								Text($r('app.string.voice_textreader_btn'))
									.fontSize(this.fs(13.5))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.textPrimary())
							}
							.alignItems(VerticalAlign.Center)
						}
						.height(44)
						.padding({ left: 14, right: 14 })
						.borderRadius(14)
						.backgroundColor(this.chipBg())
						.hoverEffect(HoverEffect.Highlight)
						.onClick(() => {
							void this.launchTextReaderPreview();
						})
					}
					.width('100%')

					Row({ space: 6 }) {
						Row()
							.width(6)
							.height(6)
							.borderRadius(3)
							.backgroundColor(this.textReaderAvailable ? '#10B981' : this.textSecondary())
						Text(this.textReaderAvailable
							? $r('app.string.voice_textreader_ready')
							: $r('app.string.voice_textreader_unavailable'))
							.fontSize(this.fs(11.5))
							.fontColor(this.textSecondary())
					}
					.width('100%')
					.alignItems(VerticalAlign.Center)
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.speechState === 'ready' || this.speechState === 'speaking'
					? this.tint(0.36) : this.hairline() })
				.systemMaterial(this.surfaceMaterial())

				// Voice Input Card: @kit.CoreSpeechKit speechRecognizer probe + locale + live Test Dictation.
				Column({ space: 14 }) {
					Row({ space: 12 }) {
						Row() {
							SymbolGlyph($r('sys.symbol.waveform'))
								.fontSize(this.fs(19))
								.fontColor([this.asrState === 'listening' ? this.inkOn(this.accentColor()) : '#0EA5E9'])
						}
						.width(40)
						.height(40)
						.borderRadius(12)
						.backgroundColor(this.asrState === 'listening'
							? this.accentColor()
							: this.tintColor('#0EA5E9', this.themeDark ? 0.22 : 0.14))
						.justifyContent(FlexAlign.Center)
						.alignItems(VerticalAlign.Center)

						Column({ space: 3 }) {
							Row({ space: 6 }) {
								Text($r('app.string.voice_input_title'))
									.fontSize(this.fs(14.5))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.textPrimary())
									.layoutWeight(1)
									.maxLines(1)
									.textOverflow({ overflow: TextOverflow.Ellipsis })
								Text($r('app.string.voice_input_system_badge'))
									.fontSize(this.fs(10.5))
									.fontWeight(FontWeight.Medium)
									.fontColor('#0EA5E9')
									.padding({ left: 7, right: 7, top: 2, bottom: 2 })
									.borderRadius(999)
									.backgroundColor(this.tintColor('#0EA5E9', this.themeDark ? 0.22 : 0.14))
							}
							.width('100%')
							.alignItems(VerticalAlign.Center)
							Row({ space: 6 }) {
								Row()
									.width(7)
									.height(7)
									.borderRadius(4)
									.backgroundColor(this.asrStatusColor())
								Text(this.asrStatusLabel())
									.fontSize(this.fs(12))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.asrStatusColor())
								if (this.asrLanguages.length > 0) {
									Text(`· ${this.asrLanguages.join(', ')}`)
										.fontSize(this.fs(11.5))
										.fontFamily('monospace')
										.fontColor(this.textSecondary())
								}
							}
							.alignItems(VerticalAlign.Center)
						}
						.alignItems(HorizontalAlign.Start)
						.layoutWeight(1)
					}
					.width('100%')
					.alignItems(VerticalAlign.Center)

					this.cardHead($r('app.string.voice_lang_title'), '', true)
					this.stops('voiceLocale', VOICE_LOCALES,
						[
							$r('app.string.voice_lang_system'),
							$r('app.string.language_zh'),
							$r('app.string.language_en'),
						],
						(next: string) => {
							this.voiceLocale = next;
							void this.probeSpeechEngine();
						})

					Button({ type: ButtonType.Normal }) {
						Row({ space: 8 }) {
							SymbolGlyph(this.asrState === 'listening'
								? $r('sys.symbol.stop_circle_fill')
								: $r('sys.symbol.mic_fill'))
								.fontSize(this.fs(15))
								.fontColor([this.asrState === 'listening' ? Color.White : this.textPrimary()])
							Text(this.asrState === 'listening'
								? $r('app.string.voice_input_stop_btn')
								: $r('app.string.voice_input_test_btn'))
								.fontSize(this.fs(14))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.asrState === 'listening' ? Color.White : this.textPrimary())
						}
						.alignItems(VerticalAlign.Center)
					}
					.width('100%')
					.height(42)
					.borderRadius(14)
					.backgroundColor(this.asrState === 'listening' ? '#EF4444' : this.chipBg())
					.hoverEffect(HoverEffect.Highlight)
					.onClick(() => {
						void this.toggleDictationTest();
					})

					Text(this.asrTranscript !== '' ? this.asrTranscript : $r('app.string.voice_input_placeholder'))
						.fontSize(this.fs(13))
						.lineHeight(20)
						.fontColor(this.asrTranscript !== '' ? this.textPrimary() : this.textSecondary())
						.width('100%')
						.padding({ left: 12, right: 12, top: 10, bottom: 10 })
						.borderRadius(12)
						.backgroundColor(this.subtlePanelBg())
						.border({ width: 0.5, color: this.hairline() })
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.asrState === 'listening' ? this.tint(0.42) : this.hairline() })
				.systemMaterial(this.surfaceMaterial())

				// Configurable AI Settings Search Helper Model Card (mirrored from General/Search).
				this.searchAgentModelCard()
			}
			.width('100%')
			.constraintSize({ maxWidth: this.wide ? 680 : 1200 })
			.padding({ left: 16, right: 16, top: this.contentTop(), bottom: this.contentBottom() })
		}
		.height('100%')
		.scrollBar(BarState.Off)
		.fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(72) })
		.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
		.align(Alignment.TopStart)
		.transition(TransitionEffect.OPACITY
			.combine(TransitionEffect.translate({ x: 28 }))
			.animation({ duration: 240, curve: Curve.FastOutSlowIn }))
	}

	/* ---- 6. Code Workbench subpage (Dual-Edition Linux Runtime) --------- */

	@Builder
	workbenchOpenEulerCard() {
		Column({ space: 12 }) {
			Row({ space: 12 }) {
				Row() {
					SymbolGlyph($r('sys.symbol.pc_fill'))
						.fontSize(this.fs(19))
						.fontColor([Color.White])
				}
				.width(40)
				.height(40)
				.borderRadius(12)
				.backgroundColor(this.isPcFormFactor() ? '#0F766E' : '#475569')
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)

				Column({ space: 3 }) {
					Text($r('app.string.runtime_ed1_overline'))
						.fontSize(this.fs(11))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.isPcFormFactor() ? '#10B981' : this.textSecondary())
						.maxLines(1)
					Text($r('app.string.runtime_ed1_title'))
						.fontSize(this.fs(15.5))
						.fontWeight(FontWeight.Bold)
						.fontColor(this.textPrimary())
						.maxLines(2)
				}
				.alignItems(HorizontalAlign.Start)
				.layoutWeight(1)
			}
			.width('100%')
			.alignItems(VerticalAlign.Center)

			Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(6), cross: LengthMetrics.vp(6) } }) {
				Text(this.isPcFormFactor()
					? $r('app.string.runtime_ed1_badge_pc')
					: $r('app.string.runtime_ed1_badge_pc_only'))
					.fontSize(this.fs(11))
					.fontWeight(FontWeight.Medium)
					.fontColor(this.isPcFormFactor() ? '#10B981' : '#D97706')
					.padding({ left: 9, right: 9, top: 3, bottom: 3 })
					.borderRadius(999)
					.backgroundColor(this.isPcFormFactor()
						? (this.themeDark ? '#2610B981' : '#1A10B981')
						: (this.themeDark ? '#29D97706' : '#1CD97706'))
				Text($r('app.string.runtime_ed1_badge_tech'))
					.fontSize(this.fs(11))
					.fontFamily('monospace')
					.fontColor(this.textSecondary())
					.padding({ left: 9, right: 9, top: 3, bottom: 3 })
					.borderRadius(999)
					.backgroundColor(this.chipBg())
			}
			.width('100%')

			Text($r('app.string.runtime_ed1_desc'))
				.fontSize(this.fs(12.5))
				.lineHeight(18.5)
				.fontColor(this.textSecondary())
				.width('100%')

			Column({ space: 10 }) {
				Text($r('app.string.runtime_ed1_cmd_label'))
					.fontSize(this.fs(12))
					.fontWeight(FontWeight.Medium)
					.fontColor(this.textPrimary())
					.width('100%')
				Text(buildOpenEulerBootstrapCommand(this.localActivePort()))
					.fontSize(this.fs(12))
					.lineHeight(18)
					.fontFamily('monospace')
					.fontColor(this.themeDark ? '#D8E3F0' : '#26303D')
					.copyOption(CopyOptions.LocalDevice)
					.width('100%')
				Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
					Button({ type: ButtonType.Normal }) {
						Row({ space: 6 }) {
							SymbolGlyph(this.openEulerCopied
								? $r('sys.symbol.checkmark')
								: $r('sys.symbol.doc_text_on_doc_text'))
								.fontSize(this.fs(13.5))
								.fontColor([this.openEulerCopied
									? '#10B981'
									: (this.isPcFormFactor() ? this.inkOn(this.accentColor()) : this.textPrimary())])
							Text(this.openEulerCopied
								? $r('app.string.local_linux_copied')
								: $r('app.string.runtime_ed1_copy_btn'))
								.fontSize(this.fs(12.5))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.openEulerCopied
									? '#10B981'
									: (this.isPcFormFactor() ? this.inkOn(this.accentColor()) : this.textPrimary()))
						}
						.alignItems(VerticalAlign.Center)
					}
					.height(36)
					.padding({ left: 14, right: 14 })
					.borderRadius(18)
					.backgroundColor(this.isPcFormFactor() ? this.accentColor() : this.chipBg())
					.hoverEffect(HoverEffect.Highlight)
					.onClick(() => {
						this.copyOpenEulerCommand();
					})

					Button({ type: ButtonType.Normal }) {
						Row({ space: 6 }) {
							if (this.localProbing) {
								LoadingProgress()
									.width(13)
									.height(13)
									.color(this.textPrimary())
							} else {
								SymbolGlyph($r('sys.symbol.arrow_clockwise'))
									.fontSize(this.fs(13))
									.fontColor([this.textPrimary()])
							}
							Text($r('app.string.runtime_probe_loopback_btn'))
								.fontSize(this.fs(12.5))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
						}
						.alignItems(VerticalAlign.Center)
					}
					.height(36)
					.padding({ left: 14, right: 14 })
					.borderRadius(18)
					.backgroundColor(this.chipBg())
					.hoverEffect(HoverEffect.Highlight)
					.enabled(!this.localProbing)
					.onClick(() => {
						void this.runLocalProbe();
					})
				}
				.width('100%')
			}
			.width('100%')
			.padding(12)
			.borderRadius(14)
			.backgroundColor(this.subtlePanelBg())
			.border({ width: 0.5, color: this.hairline() })
		}
		.width('100%')
		.padding(16)
		.borderRadius(22)
		.clip(true)
		.backgroundColor(this.cardBg())
		.border({
			width: this.isPcFormFactor() ? 1 : 0.5,
			color: this.isPcFormFactor() ? '#6610B981' : this.hairline(),
		})
		.systemMaterial(this.surfaceMaterial())
	}

	@Builder
	workbenchBuiltinVmCard() {
		Column({ space: 13 }) {
			Row({ space: 10 }) {
				Row() {
					SymbolGlyph($r('sys.symbol.square_stack_3d_fill'))
						.fontSize(this.fs(19))
						.fontColor([Color.White])
				}
				.width(40)
				.height(40)
				.borderRadius(12)
				.backgroundColor(this.vmInfo.running ? '#10B981' : '#0284C7')
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)

				Column({ space: 3 }) {
					Text(this.isPcFormFactor() ? this.vmStrings().overlinePc : this.vmStrings().overlineMobile)
						.fontSize(this.fs(11))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.isPcFormFactor() ? this.textSecondary() : '#0EA5E9')
						.maxLines(1)
					Text(this.vmStrings().title)
						.fontSize(this.fs(15.5))
						.fontWeight(FontWeight.Bold)
						.fontColor(this.textPrimary())
						.maxLines(2)
				}
				.alignItems(HorizontalAlign.Start)
				.layoutWeight(1)

				Row({ space: 5 }) {
					Row()
						.width(7)
						.height(7)
						.borderRadius(4)
						.backgroundColor(this.vmInfo.running
							? '#10B981'
							: (this.vmMeta !== null ? '#0EA5E9' : this.textSecondary()))
					Text(this.vmInfo.running
						? (this.vmInfo.booted ? this.vmStrings().statusRunning : this.vmStrings().statusBooting)
						: (this.vmMeta !== null ? this.vmStrings().statusInstalled : this.vmStrings().statusNotInstalled))
						.fontSize(this.fs(11))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.vmInfo.running
							? '#10B981'
							: (this.vmMeta !== null ? '#0EA5E9' : this.textSecondary()))
						.maxLines(1)
				}
				.padding({ left: 8, right: 9, top: 4, bottom: 4 })
				.borderRadius(999)
				.backgroundColor(this.vmInfo.running
					? (this.themeDark ? '#2610B981' : '#1A10B981')
					: this.chipBg())
				.alignItems(VerticalAlign.Center)
			}
			.width('100%')
			.alignItems(VerticalAlign.Center)

			// Engine readiness & W^X sandbox pills.
			Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(6), cross: LengthMetrics.vp(6) } }) {
				Row({ space: 5 }) {
					SymbolGlyph(this.vmInfo.available
						? $r('sys.symbol.checkmark_circle_fill')
						: $r('sys.symbol.info_circle_fill'))
						.fontSize(this.fs(11.5))
						.fontColor([this.vmInfo.available ? '#10B981' : '#D97706'])
					Text(this.vmInfo.available ? this.vmStrings().badgeReady : this.vmStrings().badgeUnavailable)
						.fontSize(this.fs(11))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.vmInfo.available ? '#10B981' : '#D97706')
				}
				.padding({ left: 8, right: 9, top: 3, bottom: 3 })
				.borderRadius(999)
				.backgroundColor(this.vmInfo.available
					? (this.themeDark ? '#2610B981' : '#1A10B981')
					: (this.themeDark ? '#26D97706' : '#1AD97706'))
				.alignItems(VerticalAlign.Center)

				Text(this.isPcFormFactor() ? this.vmStrings().badgeSecondary : this.vmStrings().badgePrimary)
					.fontSize(this.fs(11))
					.fontWeight(FontWeight.Medium)
					.fontColor('#0EA5E9')
					.padding({ left: 9, right: 9, top: 3, bottom: 3 })
					.borderRadius(999)
					.backgroundColor(this.themeDark ? '#260EA5E9' : '#1A0EA5E9')

				Text(this.vmStrings().badgeWx)
					.fontSize(this.fs(11))
					.fontFamily('monospace')
					.fontColor(this.textSecondary())
					.padding({ left: 9, right: 9, top: 3, bottom: 3 })
					.borderRadius(999)
					.backgroundColor(this.chipBg())
			}
			.width('100%')

			Text(this.isPcFormFactor() ? this.vmStrings().pcEngineNote : this.vmStrings().desc)
				.fontSize(this.fs(12.5))
				.lineHeight(18.5)
				.fontColor(this.textSecondary())
				.width('100%')

			if (!this.vmInfo.available) {
				Text(this.vmStrings().engineOfflineHint)
					.fontSize(this.fs(12))
					.lineHeight(17)
					.fontColor('#D97706')
					.width('100%')
					.padding(10)
					.borderRadius(12)
					.backgroundColor(this.themeDark ? '#1FD97706' : '#14D97706')
			}

			// 4-cell facts grid: sandbox path, image size (~7.6 MB), SHA-256 badge, 127.0.0.1:3113 loopback status.
			Column({ space: 8 }) {
				Row({ space: 8 }) {
					Column({ space: 3 }) {
						Text(this.vmStrings().factSandboxPath)
							.fontSize(this.fs(11))
							.fontColor(this.textSecondary())
						Text(this.vmSandboxPathText())
							.fontSize(this.fs(11))
							.fontFamily('monospace')
							.fontColor(this.textPrimary())
							.maxLines(1)
							.textOverflow({ overflow: TextOverflow.Ellipsis })
					}
					.alignItems(HorizontalAlign.Start)
					.layoutWeight(1)
					.padding(10)
					.borderRadius(12)
					.backgroundColor(this.subtlePanelBg())
					.border({ width: 0.5, color: this.hairline() })

					Column({ space: 3 }) {
						Text(this.vmStrings().factImageSize)
							.fontSize(this.fs(11))
							.fontColor(this.textSecondary())
						Text(this.vmImageSizeText())
							.fontSize(this.fs(12))
							.fontFamily('monospace')
							.fontWeight(FontWeight.Medium)
							.fontColor(this.vmMeta !== null ? '#10B981' : this.textPrimary())
							.maxLines(1)
					}
					.alignItems(HorizontalAlign.Start)
					.layoutWeight(1)
					.padding(10)
					.borderRadius(12)
					.backgroundColor(this.subtlePanelBg())
					.border({ width: 0.5, color: this.hairline() })
				}
				.width('100%')

				Row({ space: 8 }) {
					Column({ space: 3 }) {
						Text(this.vmStrings().factSha256)
							.fontSize(this.fs(11))
							.fontColor(this.textSecondary())
						Row({ space: 4 }) {
							if (this.vmMeta !== null && this.vmMeta.sha256Verified) {
								SymbolGlyph($r('sys.symbol.checkmark_circle_fill'))
									.fontSize(this.fs(11.5))
									.fontColor(['#10B981'])
							}
							Text(this.vmMeta !== null && this.vmMeta.sha256Verified
								? `${this.vmStrings().shaVerified} · ${formatSha256Prefix(LOCAL_RUNTIME_VM_SHA256, 8)}`
								: `${this.vmStrings().shaPending} · ${formatSha256Prefix(LOCAL_RUNTIME_VM_SHA256, 8)}`)
								.fontSize(this.fs(11))
								.fontFamily('monospace')
								.fontColor(this.vmMeta !== null && this.vmMeta.sha256Verified ? '#10B981' : this.textSecondary())
								.maxLines(1)
								.textOverflow({ overflow: TextOverflow.Ellipsis })
						}
						.alignItems(VerticalAlign.Center)
					}
					.alignItems(HorizontalAlign.Start)
					.layoutWeight(1)
					.padding(10)
					.borderRadius(12)
					.backgroundColor(this.subtlePanelBg())
					.border({ width: 0.5, color: this.hairline() })

					Column({ space: 3 }) {
						Text(this.vmStrings().factLoopback)
							.fontSize(this.fs(11))
							.fontColor(this.textSecondary())
						Text(this.vmLoopbackText())
							.fontSize(this.fs(11.5))
							.fontFamily('monospace')
							.fontWeight(FontWeight.Medium)
							.fontColor(this.localIsRunning()
								? '#10B981'
								: (this.vmInfo.running ? '#F59E0B' : this.textSecondary()))
							.maxLines(1)
							.textOverflow({ overflow: TextOverflow.Ellipsis })
					}
					.alignItems(HorizontalAlign.Start)
					.layoutWeight(1)
					.padding(10)
					.borderRadius(12)
					.backgroundColor(this.subtlePanelBg())
					.border({ width: 0.5, color: this.hairline() })
				}
				.width('100%')
			}
			.width('100%')

			// Streaming download / verify / extract progress bar.
			if (this.vmDownloading) {
				Column({ space: 6 }) {
					Progress({
						value: this.vmDownloadPercent,
						total: 100,
						type: ProgressType.Linear,
					})
						.width('100%')
						.color(this.accentColor())
						.backgroundColor(this.hairline())
					Row() {
						Text(this.vmStageText())
							.fontSize(this.fs(12))
							.fontColor(this.textSecondary())
							.layoutWeight(1)
						Text(`${this.formatBytes(this.vmDownloadReceived)} / ${this.formatBytes(Math.max(this.vmDownloadTotal, this.vmDownloadReceived))} (${this.vmDownloadPercent}%)`)
							.fontSize(this.fs(11.5))
							.fontFamily('monospace')
							.fontColor(this.textPrimary())
					}
					.width('100%')
				}
				.width('100%')
				.padding(10)
				.borderRadius(12)
				.backgroundColor(this.subtlePanelBg())
			}

			if (this.vmDownloadError !== '') {
				Text(this.vmDownloadError)
					.fontSize(this.fs(12))
					.fontColor(this.dangerColor())
					.width('100%')
			}

			// Action buttons: Download / Cancel, Start / Stop, Self-check, Uninstall.
			Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
				if (this.vmDownloading) {
					Button({ type: ButtonType.Normal }) {
						Row({ space: 6 }) {
							SymbolGlyph($r('sys.symbol.xmark'))
								.fontSize(this.fs(13.5))
								.fontColor([this.dangerColor()])
							Text(this.vmStrings().btnCancel)
								.fontSize(this.fs(13))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.dangerColor())
						}
						.alignItems(VerticalAlign.Center)
					}
					.height(38)
					.padding({ left: 14, right: 14 })
					.borderRadius(19)
					.backgroundColor(this.chipBg())
					.hoverEffect(HoverEffect.Highlight)
					.onClick(() => this.cancelBuiltinVmDownload())
				} else if (this.vmMeta === null) {
					Button({ type: ButtonType.Normal }) {
						Row({ space: 6 }) {
							SymbolGlyph($r('sys.symbol.arrow_down_to_line'))
								.fontSize(this.fs(14))
								.fontColor([this.inkOn(this.accentColor())])
							Text(this.vmStrings().btnDownload)
								.fontSize(this.fs(13))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.inkOn(this.accentColor()))
						}
						.alignItems(VerticalAlign.Center)
					}
					.height(38)
					.padding({ left: 16, right: 16 })
					.borderRadius(19)
					.backgroundColor(this.accentColor())
					.hoverEffect(HoverEffect.Highlight)
					.enabled(this.vmInfo.available)
					.onClick(() => {
						void this.startBuiltinVmDownload();
					})
				} else {
					if (this.vmInfo.running) {
						Button({ type: ButtonType.Normal }) {
							Row({ space: 6 }) {
								if (this.vmStopping) {
									LoadingProgress()
										.width(13)
										.height(13)
										.color(Color.White)
								} else {
									SymbolGlyph($r('sys.symbol.stop_circle_fill'))
										.fontSize(this.fs(13))
										.fontColor([Color.White])
								}
								Text(this.vmStopping ? this.vmStrings().btnStopping : this.vmStrings().btnStop)
									.fontSize(this.fs(13))
									.fontWeight(FontWeight.Medium)
									.fontColor(Color.White)
							}
							.alignItems(VerticalAlign.Center)
						}
						.height(38)
						.padding({ left: 16, right: 16 })
						.borderRadius(19)
						.backgroundColor('#DC2626')
						.hoverEffect(HoverEffect.Highlight)
						.enabled(!this.vmStopping)
						.onClick(() => {
							void this.handleStopBuiltinVm();
						})
					} else {
						Button({ type: ButtonType.Normal }) {
							Row({ space: 6 }) {
								if (this.vmStarting) {
									LoadingProgress()
										.width(13)
										.height(13)
										.color(Color.White)
								} else {
									SymbolGlyph($r('sys.symbol.play_fill'))
										.fontSize(this.fs(13))
										.fontColor([Color.White])
								}
								Text(this.vmStarting ? this.vmStrings().btnStarting : this.vmStrings().btnStart)
									.fontSize(this.fs(13))
									.fontWeight(FontWeight.Medium)
									.fontColor(Color.White)
							}
							.alignItems(VerticalAlign.Center)
						}
						.height(38)
						.padding({ left: 16, right: 16 })
						.borderRadius(19)
						.backgroundColor('#10B981')
						.hoverEffect(HoverEffect.Highlight)
						.enabled(this.vmInfo.available && !this.vmStarting)
						.onClick(() => this.handleStartBuiltinVm())
					}

					Button({ type: ButtonType.Normal }) {
						Row({ space: 6 }) {
							if (this.vmChecking) {
								LoadingProgress()
									.width(13)
									.height(13)
									.color(this.textPrimary())
							} else {
								SymbolGlyph($r('sys.symbol.checkmark_shield_fill'))
									.fontSize(this.fs(13))
									.fontColor([this.vmInfo.running ? this.textPrimary() : this.textSecondary()])
							}
							Text(this.vmChecking ? this.vmStrings().btnChecking : this.vmStrings().btnSelfCheck)
								.fontSize(this.fs(12.5))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.vmInfo.running ? this.textPrimary() : this.textSecondary())
						}
						.alignItems(VerticalAlign.Center)
					}
					.height(38)
					.padding({ left: 14, right: 14 })
					.borderRadius(19)
					.backgroundColor(this.chipBg())
					.hoverEffect(HoverEffect.Highlight)
					.enabled(this.vmInfo.running && !this.vmChecking)
					.onClick(() => {
						void this.handleBuiltinVmSelfCheck();
					})

					Button({ type: ButtonType.Normal }) {
						Row({ space: 6 }) {
							SymbolGlyph($r('sys.symbol.trash_fill'))
								.fontSize(this.fs(13))
								.fontColor([this.dangerColor()])
							Text(this.vmStrings().btnUninstall)
								.fontSize(this.fs(12.5))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.dangerColor())
						}
						.alignItems(VerticalAlign.Center)
					}
					.height(38)
					.padding({ left: 14, right: 14 })
					.borderRadius(19)
					.backgroundColor(this.chipBg())
					.hoverEffect(HoverEffect.Highlight)
					.enabled(!this.vmStopping)
					.onClick(() => this.confirmUninstallBuiltinVm())
				}
			}
			.width('100%')

			// Self-check output banner (uname -a && id).
			if (this.vmCheckOutput !== '') {
				Column({ space: 4 }) {
					Text(this.vmStrings().selfCheckLabel)
						.fontSize(this.fs(11))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.vmCheckOk ? '#10B981' : this.dangerColor())
					Text(this.vmCheckOutput)
						.fontSize(this.fs(11.5))
						.lineHeight(17)
						.fontFamily('monospace')
						.fontColor(this.themeDark ? '#E2E8F0' : '#1E293B')
						.copyOption(CopyOptions.LocalDevice)
						.width('100%')
				}
				.width('100%')
				.padding(10)
				.borderRadius(12)
				.backgroundColor(this.subtlePanelBg())
				.border({ width: 0.5, color: this.vmCheckOk ? '#6610B981' : this.hairline() })
			}

			// Scrollable monospace live console log viewer (polled only while running & visible).
			Column({ space: 6 }) {
				Row({ space: 8 }) {
					Text(this.vmStrings().logsTitle)
						.fontSize(this.fs(12))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.textPrimary())
						.layoutWeight(1)
					Text(`${this.vmLogs.length} ${this.vmStrings().logsLinesSuffix}`)
						.fontSize(this.fs(11))
						.fontFamily('monospace')
						.fontColor(this.textSecondary())
				}
				.width('100%')

				Scroll(this.vmLogScroller) {
					Text(this.vmLogs.length > 0 ? this.vmLogs.join('\n') : this.vmStrings().logsEmpty)
						.fontSize(this.fs(11))
						.lineHeight(16)
						.fontFamily('monospace')
						.fontColor(this.vmLogs.length > 0 ? '#D1FAE5' : '#94A3B8')
						.copyOption(CopyOptions.LocalDevice)
						.width('100%')
						.textAlign(TextAlign.Start)
				}
				.width('100%')
				.height(this.vmInfo.running || this.vmLogs.length > 0 ? 180 : 68)
				.padding(10)
				.borderRadius(12)
				.backgroundColor('#0F172A')
				.border({ width: 0.5, color: this.vmInfo.running ? '#6610B981' : '#334155' })
				.scrollBar(BarState.Auto)
				.align(Alignment.TopStart)
			}
			.width('100%')
		}
		.width('100%')
		.padding(14)
		.borderRadius(16)
		.backgroundColor(this.subtlePanelBg())
		.border({
			width: this.vmInfo.running ? 1 : 0.75,
			color: this.vmInfo.running ? '#6610B981' : (this.isPcFormFactor() ? this.hairline() : '#660EA5E9'),
		})
	}

	@Builder
	workbenchAlpineContainerCard() {
		Column({ space: 14 }) {
			this.workbenchBuiltinVmCard()

			Divider().color(this.hairline())

			Row({ space: 10 }) {
				Row() {
					SymbolGlyph($r('sys.symbol.cloud_and_arrow_down'))
						.fontSize(this.fs(18))
						.fontColor([Color.White])
				}
				.width(40)
				.height(40)
				.borderRadius(12)
				.backgroundColor('#0EA5E9')
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)

				Column({ space: 3 }) {
					Text($r('app.string.runtime_ed2_overline'))
						.fontSize(this.fs(11))
						.fontWeight(FontWeight.Medium)
						.fontColor('#0EA5E9')
						.maxLines(1)
					Text($r('app.string.runtime_ed2_title'))
						.fontSize(this.fs(15.5))
						.fontWeight(FontWeight.Bold)
						.fontColor(this.textPrimary())
						.maxLines(2)
				}
				.alignItems(HorizontalAlign.Start)
				.layoutWeight(1)

				Button({ type: ButtonType.Normal }) {
					Row({ space: 6 }) {
						if (this.mirrorRacing) {
							LoadingProgress()
								.width(13)
								.height(13)
								.color(this.textPrimary())
						} else {
							SymbolGlyph($r('sys.symbol.network_acceleration'))
								.fontSize(this.fs(14))
								.fontColor([this.textPrimary()])
						}
						Text(this.mirrorRacing
							? $r('app.string.local_mirror_racing')
							: $r('app.string.local_mirror_race_btn'))
							.fontSize(this.fs(12.5))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.textPrimary())
					}
					.alignItems(VerticalAlign.Center)
				}
				.height(34)
				.padding({ left: 12, right: 12 })
				.borderRadius(17)
				.backgroundColor(this.chipBg())
				.hoverEffect(HoverEffect.Highlight)
				.enabled(!this.mirrorRacing)
				.onClick(() => {
					void this.runMirrorRace();
				})
			}
			.width('100%')
			.alignItems(VerticalAlign.Center)

			Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(6), cross: LengthMetrics.vp(6) } }) {
				Text($r('app.string.runtime_ed2_badge_mobile'))
					.fontSize(this.fs(11))
					.fontWeight(FontWeight.Medium)
					.fontColor('#0EA5E9')
					.padding({ left: 9, right: 9, top: 3, bottom: 3 })
					.borderRadius(999)
					.backgroundColor(this.themeDark ? '#260EA5E9' : '#1A0EA5E9')
				Text($r('app.string.runtime_ed2_badge_tech'))
					.fontSize(this.fs(11))
					.fontFamily('monospace')
					.fontColor(this.textSecondary())
					.padding({ left: 9, right: 9, top: 3, bottom: 3 })
					.borderRadius(999)
					.backgroundColor(this.chipBg())
				if (this.runtimeStorage !== null && this.runtimeStorage.installed && this.runtimeStorage.sha256Verified) {
					Row({ space: 4 }) {
						SymbolGlyph($r('sys.symbol.checkmark_circle_fill'))
							.fontSize(this.fs(11.5))
							.fontColor(['#10B981'])
						Text($r('app.string.runtime_ed2_sha_verified'))
							.fontSize(this.fs(11))
							.fontWeight(FontWeight.Medium)
							.fontColor('#10B981')
					}
					.padding({ left: 8, right: 9, top: 3, bottom: 3 })
					.borderRadius(999)
					.backgroundColor(this.themeDark ? '#2610B981' : '#1A10B981')
					.alignItems(VerticalAlign.Center)
				}
			}
			.width('100%')

			Text($r('app.string.runtime_ed2_desc'))
				.fontSize(this.fs(12.5))
				.lineHeight(18.5)
				.fontColor(this.textSecondary())
				.width('100%')

			// Auto-fastest option + built-in Global / China / Custom mirrors.
			Column({ space: 6 }) {
				Row({ space: 10 }) {
					SymbolGlyph(this.mirrorSelectedId === 'auto'
						? $r('sys.symbol.checkmark_circle_fill')
						: $r('sys.symbol.network_acceleration'))
						.fontSize(this.fs(16))
						.fontColor([this.mirrorSelectedId === 'auto' ? this.accentColor() : this.textSecondary()])
					Text($r('app.string.local_mirror_auto'))
						.fontSize(this.fs(13.5))
						.fontWeight(this.mirrorSelectedId === 'auto' ? FontWeight.Bold : FontWeight.Medium)
						.fontColor(this.textPrimary())
						.layoutWeight(1)
					if (this.mirrorRaceResult !== null && this.mirrorRaceResult.fastestId !== null) {
						Text(this.activeMirrorPreset().label)
							.fontSize(this.fs(11.5))
							.fontColor('#10B981')
							.padding({ left: 8, right: 8, top: 2, bottom: 2 })
							.borderRadius(999)
							.backgroundColor(this.themeDark ? '#2610B981' : '#1A10B981')
					}
				}
				.width('100%')
				.padding({ left: 12, right: 12, top: 10, bottom: 10 })
				.borderRadius(12)
				.backgroundColor(this.mirrorSelectedId === 'auto'
					? this.tint(this.themeDark ? 0.16 : 0.10)
					: this.subtlePanelBg())
				.border(this.mirrorSelectedId === 'auto'
					? { width: 1, color: this.accentColor() }
					: { width: 0.5, color: this.hairline() })
				.hoverEffect(HoverEffect.Highlight)
				.onClick(() => this.selectMirror('auto'))

				ForEach(this.mirrorPresetsList(), (preset: LocalRuntimeMirrorPreset) => {
					Row({ space: 8 }) {
						SymbolGlyph(this.mirrorSelectedId === preset.id
							? $r('sys.symbol.checkmark_circle_fill')
							: $r('sys.symbol.cloud_and_arrow_down'))
							.fontSize(this.fs(15))
							.fontColor([this.mirrorSelectedId === preset.id ? this.accentColor() : this.textSecondary()])

						Text(preset.label)
							.fontSize(this.fs(13.5))
							.fontWeight(this.mirrorSelectedId === preset.id ? FontWeight.Bold : FontWeight.Medium)
							.fontColor(this.textPrimary())
							.maxLines(1)
							.layoutWeight(1)

						Text(this.mirrorRegionLabel(preset.region))
							.fontSize(this.fs(11))
							.fontColor(this.textSecondary())
							.padding({ left: 7, right: 7, top: 2, bottom: 2 })
							.borderRadius(999)
							.backgroundColor(this.chipBg())

						if (this.mirrorRaceResult !== null && this.mirrorRaceResult.fastestId === preset.id) {
							Text($r('app.string.local_mirror_fastest'))
								.fontSize(this.fs(11))
								.fontWeight(FontWeight.Medium)
								.fontColor('#10B981')
								.padding({ left: 7, right: 7, top: 2, bottom: 2 })
								.borderRadius(999)
								.backgroundColor(this.themeDark ? '#2610B981' : '#1A10B981')
						}

						if (this.mirrorProbeFor(preset.id) !== null) {
							Text(this.mirrorProbeFor(preset.id)!.reachable && this.mirrorProbeFor(preset.id)!.latencyMs !== null
								? `${this.mirrorProbeFor(preset.id)!.latencyMs}ms`
								: $r('app.string.local_mirror_timeout'))
								.fontSize(this.fs(11.5))
								.fontFamily('monospace')
								.fontColor(this.mirrorLatencyColor(this.mirrorProbeFor(preset.id)))
						}
					}
					.width('100%')
					.padding({ left: 12, right: 12, top: 9, bottom: 9 })
					.borderRadius(12)
					.backgroundColor(this.mirrorSelectedId === preset.id
						? this.tint(this.themeDark ? 0.16 : 0.10)
						: this.subtlePanelBg())
					.border(this.mirrorSelectedId === preset.id
						? { width: 1, color: this.accentColor() }
						: { width: 0.5, color: this.hairline() })
					.hoverEffect(HoverEffect.Highlight)
					.onClick(() => this.selectMirror(preset.id))
				}, (preset: LocalRuntimeMirrorPreset): string => preset.id)
			}
			.width('100%')

			// Persisted custom mirror URL input.
			Row({ space: 8 }) {
				TextInput({
					text: this.mirrorCustomDraft,
					placeholder: $r('app.string.local_mirror_custom_placeholder'),
				})
					.height(40)
					.layoutWeight(1)
					.fontSize(this.fs(13))
					.fontColor(this.textPrimary())
					.placeholderColor(this.textSecondary())
					.backgroundColor(this.themeDark ? '#1FFFFFFF' : '#0D000000')
					.borderRadius(12)
					.padding({ left: 12, right: 12 })
					.onChange((val: string) => {
						this.mirrorCustomDraft = val;
						if (this.mirrorCustomInvalid) {
							this.mirrorCustomInvalid = false;
						}
					})
					.onSubmit(() => this.applyCustomMirror())
				Button({ type: ButtonType.Normal }) {
					Text($r('app.string.local_mirror_custom_apply'))
						.fontSize(this.fs(13))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.textPrimary())
				}
				.height(40)
				.padding({ left: 14, right: 14 })
				.borderRadius(12)
				.backgroundColor(this.chipBg())
				.hoverEffect(HoverEffect.Highlight)
				.onClick(() => this.applyCustomMirror())
			}
			.width('100%')

			if (this.mirrorCustomInvalid) {
				Text($r('app.string.local_mirror_custom_invalid'))
					.fontSize(this.fs(12))
					.fontColor(this.dangerColor())
					.width('100%')
			}

			Divider().color(this.hairline())

			// Sandbox storage status: exact version, arch, on-disk size, SHA-256 prefix & path.
			Column({ space: 10 }) {
				Row({ space: 10 }) {
					Text($r('app.string.local_image_title'))
						.fontSize(this.fs(14.5))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.textPrimary())
						.layoutWeight(1)

					Text(this.runtimeStorage !== null && this.runtimeStorage.installed
						? $r('app.string.local_image_installed')
						: $r('app.string.local_image_missing'))
						.fontSize(this.fs(11.5))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.runtimeStorage !== null && this.runtimeStorage.installed
							? '#10B981'
							: this.textSecondary())
						.padding({ left: 8, right: 8, top: 3, bottom: 3 })
						.borderRadius(999)
						.backgroundColor(this.runtimeStorage !== null && this.runtimeStorage.installed
							? (this.themeDark ? '#2610B981' : '#1A10B981')
							: this.chipBg())
				}
				.width('100%')
				.alignItems(VerticalAlign.Center)

				Column({ space: 6 }) {
					Row({ space: 8 }) {
						Text($r('app.string.runtime_ed2_meta_version'))
							.fontSize(this.fs(12))
							.fontColor(this.textSecondary())
						Blank()
						Text(this.runtimeInstalledVersionLabel())
							.fontSize(this.fs(12))
							.fontFamily('monospace')
							.fontWeight(FontWeight.Medium)
							.fontColor(this.textPrimary())
					}
					.width('100%')

					Row({ space: 8 }) {
						Text($r('app.string.runtime_ed2_meta_size'))
							.fontSize(this.fs(12))
							.fontColor(this.textSecondary())
						Blank()
						Text(this.runtimeStorage !== null && this.runtimeStorage.installed
							? this.formatBytes(this.runtimeStorage.bytes)
							: $r('app.string.local_image_missing'))
							.fontSize(this.fs(12))
							.fontFamily('monospace')
							.fontWeight(FontWeight.Medium)
							.fontColor(this.runtimeStorage !== null && this.runtimeStorage.installed
								? '#10B981'
								: this.textSecondary())
					}
					.width('100%')

					Row({ space: 8 }) {
						Text($r('app.string.runtime_ed2_meta_sha256'))
							.fontSize(this.fs(12))
							.fontColor(this.textSecondary())
						Blank()
						Text(this.runtimeInstalledSha256Label())
							.fontSize(this.fs(11.5))
							.fontFamily('monospace')
							.fontColor(this.runtimeStorage !== null && this.runtimeStorage.installed
								? this.textPrimary()
								: this.textSecondary())
							.maxLines(1)
							.textOverflow({ overflow: TextOverflow.Ellipsis })
					}
					.width('100%')

					Row({ space: 8 }) {
						Text($r('app.string.runtime_ed2_meta_path'))
							.fontSize(this.fs(12))
							.fontColor(this.textSecondary())
						Text(this.runtimeInstalledPathLabel())
							.fontSize(this.fs(11))
							.fontFamily('monospace')
							.fontColor(this.textSecondary())
							.textAlign(TextAlign.End)
							.layoutWeight(1)
							.maxLines(1)
							.textOverflow({ overflow: TextOverflow.Ellipsis })
					}
					.width('100%')
				}
				.width('100%')
				.padding(11)
				.borderRadius(12)
				.backgroundColor(this.subtlePanelBg())
				.border({ width: 0.5, color: this.hairline() })

				if (this.runtimeDownloading) {
					Column({ space: 6 }) {
						Progress({
							value: this.runtimeDownloadPercent,
							total: 100,
							type: ProgressType.Linear,
						})
							.width('100%')
							.color(this.accentColor())
							.backgroundColor(this.hairline())
						Row() {
							Text(this.runtimeDownloadStage === 'verifying'
								? $r('app.string.local_image_stage_verifying')
								: $r('app.string.local_image_stage_downloading'))
								.fontSize(this.fs(12))
								.fontColor(this.textSecondary())
								.layoutWeight(1)
							Text(this.runtimeDownloadTotal > 0
								? `${this.formatBytes(this.runtimeDownloadReceived)} / ${this.formatBytes(this.runtimeDownloadTotal)} (${this.runtimeDownloadPercent}%)`
								: this.formatBytes(this.runtimeDownloadReceived))
								.fontSize(this.fs(12))
								.fontFamily('monospace')
								.fontColor(this.textPrimary())
						}
						.width('100%')
					}
					.width('100%')
					.padding(10)
					.borderRadius(12)
					.backgroundColor(this.subtlePanelBg())
				}

				if (this.runtimeDownloadError !== '') {
					Text(this.runtimeDownloadError)
						.fontSize(this.fs(12))
						.fontColor(this.dangerColor())
						.width('100%')
				}

				Row({ space: 10 }) {
					if (this.runtimeDownloading) {
						Button({ type: ButtonType.Normal }) {
							Row({ space: 6 }) {
								SymbolGlyph($r('sys.symbol.xmark'))
									.fontSize(this.fs(14))
									.fontColor([this.dangerColor()])
								Text($r('app.string.local_image_cancel'))
									.fontSize(this.fs(13.5))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.dangerColor())
							}
							.alignItems(VerticalAlign.Center)
						}
						.height(38)
						.padding({ left: 14, right: 14 })
						.borderRadius(19)
						.backgroundColor(this.chipBg())
						.hoverEffect(HoverEffect.Highlight)
						.onClick(() => this.cancelRuntimeImageDownload())
					} else {
						Button({ type: ButtonType.Normal }) {
							Row({ space: 6 }) {
								SymbolGlyph($r('sys.symbol.arrow_down_to_line'))
									.fontSize(this.fs(14))
									.fontColor([this.inkOn(this.accentColor())])
								Text(this.runtimeStorage !== null && this.runtimeStorage.installed
									? $r('app.string.local_image_redownload')
									: $r('app.string.local_image_download'))
									.fontSize(this.fs(13.5))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.inkOn(this.accentColor()))
							}
							.alignItems(VerticalAlign.Center)
						}
						.height(38)
						.padding({ left: 16, right: 16 })
						.borderRadius(19)
						.backgroundColor(this.accentColor())
						.hoverEffect(HoverEffect.Highlight)
						.onClick(() => {
							void this.startRuntimeImageDownload();
						})
					}

					if (!this.runtimeDownloading && this.runtimeStorage !== null && this.runtimeStorage.installed) {
						Button({ type: ButtonType.Normal }) {
							Row({ space: 6 }) {
								SymbolGlyph($r('sys.symbol.trash_fill'))
									.fontSize(this.fs(14))
									.fontColor([this.dangerColor()])
								Text($r('app.string.local_image_clear'))
									.fontSize(this.fs(13))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.dangerColor())
							}
							.alignItems(VerticalAlign.Center)
						}
						.height(38)
						.padding({ left: 14, right: 14 })
						.borderRadius(19)
						.backgroundColor(this.chipBg())
						.hoverEffect(HoverEffect.Highlight)
						.onClick(() => this.confirmClearRuntimeImage())
					}
				}
				.width('100%')
			}
			.width('100%')

			Divider().color(this.hairline())

			// HiShell / Termony terminal fallback commands inside Edition 2.
			Column({ space: 10 }) {
				this.cardHead($r('app.string.runtime_ed2_fallback_title'), $r('app.string.local_linux_bootstrap_hint'), true)
				CapsuleSegmentButtonV2({
					items: capsuleItems([
						$r('app.string.local_linux_distro_alpine'),
						$r('app.string.local_linux_distro_debian'),
					]),
					selectedIndex: this.localDistro === 'debian' ? 1 : 0,
					onItemClicked: (index: number) => {
						this.localDistro = index === 1 ? 'debian' : 'alpine';
						this.localCopied = false;
					},
					itemFontColor: this.colorMetric(this.textSecondary()),
					itemSelectedFontColor: this.colorMetric(this.inkOn(this.accentColor())),
					itemSelectedBackgroundColor: this.colorMetric(this.accentColor()),
					itemFontSize: LengthMetrics.vp(this.fs(13)),
					itemSelectedFontSize: LengthMetrics.vp(this.fs(13)),
					itemFontWeight: FontWeight.Medium,
					itemSelectedFontWeight: FontWeight.Medium,
					itemBorderRadius: LengthMetrics.vp(16),
				})
					.backgroundColor(this.apiLevel() < 26 ? (this.themeDark ? '#1FFFFFFF' : '#0A000000') : Color.Transparent)
					.width('100%')

				Column({ space: 10 }) {
					Text(buildLocalLinuxBootstrapCommand(this.localDistro, this.localActivePort()))
						.fontSize(this.fs(12))
						.lineHeight(18)
						.fontFamily('monospace')
						.fontColor(this.themeDark ? '#D8E3F0' : '#26303D')
						.copyOption(CopyOptions.LocalDevice)
						.width('100%')
					Row() {
						Blank()
						Button({ type: ButtonType.Normal }) {
							Row({ space: 6 }) {
								SymbolGlyph(this.localCopied
									? $r('sys.symbol.checkmark')
									: $r('sys.symbol.doc_text_on_doc_text'))
									.fontSize(this.fs(14))
									.fontColor([this.localCopied ? '#10B981' : this.textPrimary()])
								Text(this.localCopied
									? $r('app.string.local_linux_copied')
									: $r('app.string.local_linux_copy_cmd'))
									.fontSize(this.fs(13))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.localCopied ? '#10B981' : this.textPrimary())
							}
							.alignItems(VerticalAlign.Center)
						}
						.height(34)
						.padding({ left: 12, right: 12 })
						.borderRadius(10)
						.backgroundColor(this.chipBg())
						.hoverEffect(HoverEffect.Highlight)
						.onClick(() => {
							this.copyBootstrapCommand();
						})
					}
					.width('100%')
				}
				.width('100%')
				.padding(12)
				.borderRadius(14)
				.backgroundColor(this.subtlePanelBg())
				.border({ width: 0.5, color: this.hairline() })
			}
			.width('100%')
		}
		.width('100%')
		.padding(16)
		.borderRadius(22)
		.clip(true)
		.backgroundColor(this.cardBg())
		.border({
			width: !this.isPcFormFactor() ? 1 : 0.5,
			color: !this.isPcFormFactor() ? '#660EA5E9' : this.hairline(),
		})
		.systemMaterial(this.surfaceMaterial())
	}

	@Builder
	workbenchPage() {
		Scroll() {
			Column({ space: 16 }) {
				// Vivid Animated Atmospheric Hero Showcase Stage: detected form factor + 127.0.0.1 loopback radar.
				Row({ space: 14 }) {
					Column({ space: 10 }) {
						Column({ space: 6 }) {
							Text($r('app.string.local_linux_title'))
								.fontSize(this.fs(18))
								.fontWeight(FontWeight.Bold)
								.fontColor(this.textPrimary())
								.maxLines(1)

							// Current detected HarmonyOS form factor badge.
							Row({ space: 6 }) {
								SymbolGlyph(this.isPcFormFactor()
									? $r('sys.symbol.pc_fill')
									: $r('sys.symbol.desktop_fill'))
									.fontSize(this.fs(12.5))
									.fontColor([this.isPcFormFactor() ? '#10B981' : '#0EA5E9'])
								Text(this.isPcFormFactor()
									? $r('app.string.runtime_form_pc')
									: $r('app.string.runtime_form_tablet_phone'))
									.fontSize(this.fs(11.5))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.isPcFormFactor() ? '#10B981' : '#0EA5E9')
									.maxLines(1)
									.textOverflow({ overflow: TextOverflow.Ellipsis })
							}
							.padding({ left: 9, right: 10, top: 4, bottom: 4 })
							.borderRadius(999)
							.backgroundColor(this.isPcFormFactor()
								? (this.themeDark ? '#2610B981' : '#1A10B981')
								: (this.themeDark ? '#260EA5E9' : '#1A0EA5E9'))
							.alignItems(VerticalAlign.Center)

							Row({ space: 6 }) {
								Row()
									.width(8)
									.height(8)
									.borderRadius(4)
									.backgroundColor(this.localProbing
										? '#F59E0B'
										: (this.localIsRunning() ? '#10B981' : this.textSecondary()))
								if (this.localProbing) {
									Text($r('app.string.local_linux_status_probing'))
										.fontSize(this.fs(12))
										.fontColor(this.textSecondary())
										.maxLines(1)
								} else if (this.localIsRunning()) {
									Text($r('app.string.local_linux_status_running'))
										.fontSize(this.fs(12))
										.fontWeight(FontWeight.Medium)
										.fontColor('#10B981')
										.maxLines(1)
									Text(`· ${this.localStatusSummary()}`)
										.fontSize(this.fs(12))
										.fontColor(this.textSecondary())
										.maxLines(1)
								} else {
									Text($r('app.string.local_linux_status_offline'))
										.fontSize(this.fs(12))
										.fontColor(this.textSecondary())
										.maxLines(1)
								}
							}
							.alignItems(VerticalAlign.Center)
						}
						.alignItems(HorizontalAlign.Start)
						.width('100%')

						Text($r('app.string.local_linux_hero_desc'))
							.fontSize(this.fs(12.5))
							.lineHeight(18)
							.fontColor(this.textSecondary())
							.maxLines(2)
							.width('100%')

						Button({ type: ButtonType.Normal }) {
							Row({ space: 6 }) {
								if (this.localProbing) {
									LoadingProgress()
										.width(13)
										.height(13)
										.color(this.textPrimary())
								} else {
									SymbolGlyph($r('sys.symbol.arrow_clockwise'))
										.fontSize(this.fs(13))
										.fontColor([this.textPrimary()])
								}
								Text($r('app.string.runtime_probe_loopback_btn'))
									.fontSize(this.fs(12))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.textPrimary())
							}
							.alignItems(VerticalAlign.Center)
						}
						.height(32)
						.padding({ left: 12, right: 12 })
						.borderRadius(16)
						.backgroundColor(this.chipBg())
						.hoverEffect(HoverEffect.Highlight)
						.enabled(!this.localProbing)
						.onClick(() => {
							void this.runLocalProbe();
						})
					}
					.layoutWeight(1)
					.alignItems(HorizontalAlign.Start)

					this.heroVisualMotif('workbench')
				}
				.width('100%')
				.constraintSize({ minHeight: 162 })
				.padding(18)
				.borderRadius(24)
				.clip(true)
				.linearGradient({ angle: 135, colors: this.heroStageGradient('workbench') })
				.border({ width: 0.75, color: this.localIsRunning() ? '#8810B981' : this.heroStageBorder('workbench') })
				.systemMaterial(this.surfaceMaterial())
				.alignItems(VerticalAlign.Center)

				// Form-factor-prioritized Dual-Edition Linux Runtime cards:
				// - PC / MatePad Edge Computer Mode: Edition 1 (openEuler Fusion Dev Engine) first, Edition 2 (Alpine 3.21.3) second
				// - Phone / Tablet Touch Mode: Edition 2 (Alpine 3.21.3) first, Edition 1 (openEuler, badged PC-mode-only) second
				if (this.isPcFormFactor()) {
					this.workbenchOpenEulerCard()
					this.workbenchAlpineContainerCard()
				} else {
					this.workbenchAlpineContainerCard()
					this.workbenchOpenEulerCard()
				}

				// Direct connect + custom loopback port card.
				Column({ space: 14 }) {
					Row({ space: 12 }) {
						Row() {
							SymbolGlyph($r('sys.symbol.bolt_1'))
								.fontSize(this.fs(18))
								.fontColor([this.localIsRunning() ? '#16A34A' : this.textSecondary()])
						}
						.width(38)
						.height(38)
						.borderRadius(11)
						.backgroundColor(this.localIsRunning()
							? (this.themeDark ? '#2E16A34A' : '#1E16A34A')
							: this.chipBg())
						.justifyContent(FlexAlign.Center)
						.alignItems(VerticalAlign.Center)

						Column({ space: 3 }) {
							Text($r('app.string.local_linux_one_click_title'))
								.fontSize(this.fs(15))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
							Text(this.localIsRunning()
								? $r('app.string.local_linux_one_click_ready')
								: $r('app.string.local_linux_one_click_offline'))
								.fontSize(this.fs(12))
								.fontColor(this.textSecondary())
								.maxLines(2)
						}
						.alignItems(HorizontalAlign.Start)
						.layoutWeight(1)

						Button({ type: ButtonType.Normal }) {
							Text($r('app.string.local_linux_connect_btn'))
								.fontSize(this.fs(14))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.localIsRunning() ? Color.White : this.textSecondary())
						}
						.height(38)
						.padding({ left: 16, right: 16 })
						.borderRadius(19)
						.backgroundColor(this.localIsRunning()
							? '#16A34A'
							: this.chipBg())
						.hoverEffect(HoverEffect.Highlight)
						.enabled(this.localIsRunning())
						.onClick(() => {
							if (this.localResult !== null && this.localResult.port !== null) {
								this.onConnectLocalLinux(buildLocalLinuxWsUrl(this.localResult), this.localResult.port);
							}
						})
					}
					.width('100%')
					.alignItems(VerticalAlign.Center)

					Divider().color(this.hairline())

					Column({ space: 10 }) {
						this.cardHead($r('app.string.local_linux_port_title'), $r('app.string.local_linux_port_hint'), true)
						Row({ space: 8 }) {
							TextInput({
								text: this.localPortDraft,
								placeholder: $r('app.string.local_linux_port_placeholder'),
							})
								.type(InputType.Number)
								.maxLength(5)
								.height(42)
								.layoutWeight(1)
								.fontSize(this.fs(14))
								.fontColor(this.textPrimary())
								.placeholderColor(this.textSecondary())
								.backgroundColor(this.themeDark ? '#1FFFFFFF' : '#0D000000')
								.borderRadius(12)
								.padding({ left: 12, right: 12 })
								.onChange((val: string) => {
									this.localPortDraft = val;
									if (this.localPortInvalid) {
										this.localPortInvalid = false;
									}
								})
								.onSubmit(() => {
									this.saveCustomLocalPort();
								})
							Button({ type: ButtonType.Normal }) {
								Text($r('app.string.local_linux_port_apply'))
									.fontSize(this.fs(13))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.inkOn(this.accentColor()))
							}
							.height(42)
							.padding({ left: 14, right: 14 })
							.borderRadius(12)
							.backgroundColor(this.accentColor())
							.hoverEffect(HoverEffect.Highlight)
							.onClick(() => {
								this.saveCustomLocalPort();
							})
							if (this.localSavedPort !== null) {
								Button({ type: ButtonType.Normal }) {
									Text($r('app.string.local_linux_port_reset'))
										.fontSize(this.fs(13))
										.fontColor(this.textSecondary())
								}
								.height(42)
								.padding({ left: 12, right: 12 })
								.borderRadius(12)
								.backgroundColor(this.chipBg())
								.hoverEffect(HoverEffect.Highlight)
								.onClick(() => {
									this.resetCustomLocalPort();
								})
							}
						}
						.width('100%')
						.alignItems(VerticalAlign.Center)
						if (this.localPortInvalid) {
							Text($r('app.string.local_linux_port_invalid'))
								.fontSize(this.fs(12))
								.fontColor(this.dangerColor())
								.width('100%')
						}
					}
					.width('100%')
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())

				// HarmonyOS container guidance & probed ports summary.
				Column({ space: 8 }) {
					Text($r('app.string.local_linux_guide_title'))
						.fontSize(this.fs(14))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.textPrimary())
						.width('100%')
					Text($r('app.string.local_linux_guide_body'))
						.fontSize(this.fs(12.5))
						.lineHeight(19)
						.fontColor(this.textSecondary())
						.width('100%')
					Row({ space: 6 }) {
						Text($r('app.string.local_linux_probed_ports'))
							.fontSize(this.fs(12))
							.fontColor(this.textSecondary())
						Text(this.probedPortsLabel())
							.fontSize(this.fs(12))
							.fontFamily('monospace')
							.fontColor(this.textPrimary())
					}
					.width('100%')
					.padding({ top: 4 })
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())
				.animation({ duration: 260, curve: Curve.EaseInOut })
			}
			.width('100%')
			.constraintSize({ maxWidth: this.wide ? 680 : 1200 })
			.padding({ left: 16, right: 16, top: this.contentTop(), bottom: this.contentBottom() })
		}
		.height('100%')
		.scrollBar(BarState.Off)
		.fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(72) })
		.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
		.align(Alignment.TopStart)
		.transition(TransitionEffect.OPACITY
			.combine(TransitionEffect.translate({ x: 28 }))
			.animation({ duration: 240, curve: Curve.FastOutSlowIn }))
	}

	/* ---- 7. Computers subpage ------------------------------------------- */

	@Builder
	computersPage() {
		Scroll() {
			Column({ space: 16 }) {
				// Vivid Animated Atmospheric Hero Showcase Stage: orbiting device nodes + biometric shield.
				Row({ space: 14 }) {
					Column({ space: 10 }) {
						Column({ space: 4 }) {
							Text(this.currentHostLabel === ''
								? $r('app.string.settings_no_connection')
								: this.currentHostLabel)
								.fontSize(this.fs(18))
								.fontWeight(FontWeight.Bold)
								.fontColor(this.textPrimary())
								.maxLines(1)
							Row({ space: 6 }) {
								Row()
									.width(7)
									.height(7)
									.borderRadius(4)
									.backgroundColor(this.sessionCount > 0 ? '#10B981' : this.textSecondary())
								Text(this.sessionCount > 0
									? $r('app.string.settings_connection_live')
									: $r('app.string.settings_connection_idle'))
									.fontSize(this.fs(12))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.sessionCount > 0 ? '#10B981' : this.textSecondary())
								if (this.nearbyLanCount > 0) {
									Text(`· LAN ${this.nearbyLanCount}`)
										.fontSize(this.fs(11.5))
										.fontColor('#60A5FA')
								}
							}
							.alignItems(VerticalAlign.Center)
						}
						.alignItems(HorizontalAlign.Start)
						.width('100%')

						Text($r('app.string.computers_hero_desc'))
							.fontSize(this.fs(12.5))
							.lineHeight(18)
							.fontColor(this.textSecondary())
							.maxLines(2)
							.width('100%')

						if (this.sessionCount > 0) {
							Button({ type: ButtonType.Normal }) {
								Text($r('app.string.settings_disconnect'))
									.fontSize(this.fs(12))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.dangerColor())
							}
							.height(32)
							.padding({ left: 12, right: 12 })
							.borderRadius(16)
							.backgroundColor(this.chipBg())
							.hoverEffect(HoverEffect.Highlight)
							.accessibilityText($r('app.string.settings_disconnect'))
							.onClick(() => this.onLeaveSession())
						}
					}
					.layoutWeight(1)
					.alignItems(HorizontalAlign.Start)

					this.heroVisualMotif('computers')
				}
				.width('100%')
				.constraintSize({ minHeight: 142 })
				.padding(18)
				.borderRadius(24)
				.clip(true)
				.linearGradient({ angle: 135, colors: this.heroStageGradient('computers') })
				.border({ width: 0.75, color: this.sessionCount > 0 ? '#662FA36B' : this.heroStageBorder('computers') })
				.systemMaterial(this.surfaceMaterial())
				.alignItems(VerticalAlign.Center)

				// Synced Multi-Instance & Saved Hosts Manager Card (mirrors Connect tab manager).
				if (this.parsedSavedHosts().length > 0) {
					Column({ space: 0 }) {
						Row({ space: 8 }) {
							Text($r('app.string.connect_hosts_manager_title'))
								.fontSize(this.fs(13))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textSecondary())
								.layoutWeight(1)
							Text(`${this.parsedSavedHosts().length}`)
								.fontSize(this.fs(12))
								.fontColor(this.textSecondary())
						}
						.width('100%')
						.padding({ left: 16, right: 16, top: 14, bottom: 8 })

						ForEach(this.parsedSavedHosts(), (host: Record<string, string>, idx: number) => {
							Column({ space: 0 }) {
								if (idx > 0) {
									Divider().color(this.hairline()).margin({ left: 60, right: 16 })
								}
								Row({ space: 10 }) {
									Row() {
										SymbolGlyph($r('sys.symbol.desktop_fill'))
											.fontSize(this.fs(17))
											.fontColor([host['online'] === '1' ? '#10B981' : this.accentColor()])
									}
									.width(36)
									.height(36)
									.borderRadius(10)
									.backgroundColor(host['online'] === '1'
										? this.tintColor('#10B981', this.themeDark ? 0.22 : 0.14)
										: this.chipBg())
									.justifyContent(FlexAlign.Center)
									.alignItems(VerticalAlign.Center)

									Column({ space: 2 }) {
										Row({ space: 6 }) {
											Text(host['label'] ?? '')
												.fontSize(this.fs(14.5))
												.fontWeight(FontWeight.Medium)
												.fontColor(this.textPrimary())
												.maxLines(1)
												.textOverflow({ overflow: TextOverflow.Ellipsis })
											Text(host['online'] === '1'
												? $r('app.string.connect_hosts_online')
												: $r('app.string.connect_hosts_saved'))
												.fontSize(this.fs(10.5))
												.fontWeight(FontWeight.Medium)
												.fontColor(host['online'] === '1' ? '#10B981' : this.textSecondary())
												.padding({ left: 6, right: 6, top: 2, bottom: 2 })
												.borderRadius(999)
												.backgroundColor(host['online'] === '1'
													? this.tintColor('#10B981', this.themeDark ? 0.22 : 0.14)
													: this.chipBg())
										}
										if ((host['subtitle'] ?? '') !== '') {
											Text(host['subtitle'] ?? '')
												.fontSize(this.fs(11.5))
												.fontColor(this.textSecondary())
												.maxLines(1)
												.textOverflow({ overflow: TextOverflow.Ellipsis })
										}
									}
									.alignItems(HorizontalAlign.Start)
									.layoutWeight(1)

									Button({ type: ButtonType.Circle }) {
										SymbolGlyph($r('sys.symbol.square_and_pencil'))
											.fontSize(this.fs(14))
											.fontColor([this.textPrimary()])
									}
									.width(40)
									.height(40)
									.backgroundColor(this.chipBg())
									.accessibilityText($r('app.string.connect_hosts_rename'))
									.onClick(() => {
										triggerHaptic('select');
										this.onRenameHost(host['id'] ?? '');
									})

									Button({ type: ButtonType.Circle }) {
										SymbolGlyph($r('sys.symbol.trash'))
											.fontSize(this.fs(14))
											.fontColor([this.dangerColor()])
									}
									.width(40)
									.height(40)
									.backgroundColor(this.chipBg())
									.accessibilityText($r('app.string.connect_hosts_forget'))
									.onClick(() => {
										triggerHaptic('warning');
										this.onForgetHost(host['id'] ?? '');
									})
								}
								.width('100%')
								.constraintSize({ minHeight: 58 })
								.padding({ left: 14, right: 12, top: 8, bottom: 8 })
								.alignItems(VerticalAlign.Center)
								.hoverEffect(HoverEffect.Highlight)
								.onClick(() => {
									triggerHaptic('select');
									this.onSwitchHost(host['id'] ?? '');
								})
							}
							.width('100%')
						}, (host: Record<string, string>) => `${host['id'] ?? ''}|${host['label'] ?? ''}|${host['online'] ?? ''}`)
					}
					.width('100%')
					.padding({ bottom: 6 })
					.borderRadius(22)
					.clip(true)
					.backgroundColor(this.cardBg())
					.border({ width: 0.5, color: this.hairline() })
					.systemMaterial(this.surfaceMaterial())
				}

				// Quick Actions Card: Switch Sessions, Connect Another Computer, Local Linux Workbench.
				Column({ space: 0 }) {
					Row({ space: 12 }) {
						Row() {
							SymbolGlyph($r('sys.symbol.message_fill'))
								.fontSize(this.fs(17))
								.fontColor([this.accentColor()])
						}
						.width(36)
						.height(36)
						.borderRadius(10)
						.backgroundColor(this.tint(this.themeDark ? 0.20 : 0.14))
						.justifyContent(FlexAlign.Center)
						.alignItems(VerticalAlign.Center)

						Column({ space: 2 }) {
							Text($r('app.string.settings_sessions_open'))
								.fontSize(this.fs(15))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
							Text(this.sessionsValue())
								.fontSize(this.fs(12))
								.fontColor(this.textSecondary())
						}
						.alignItems(HorizontalAlign.Start)
						.layoutWeight(1)

						SymbolGlyph($r('sys.symbol.chevron_right'))
							.fontSize(this.fs(15))
							.fontColor([this.textSecondary()])
					}
					.width('100%')
					.padding(16)
					.alignItems(VerticalAlign.Center)
					.hoverEffect(HoverEffect.Highlight)
					.onClick(() => this.onOpenSessions())

					Divider().color(this.hairline()).margin({ left: 64, right: 16 })

					Row({ space: 12 }) {
						Row() {
							SymbolGlyph($r('sys.symbol.desktop_fill'))
								.fontSize(this.fs(17))
								.fontColor([this.tileColor('computers')])
						}
						.width(36)
						.height(36)
						.borderRadius(10)
						.backgroundColor(this.tintColor(this.tileColor('computers'), this.themeDark ? 0.22 : 0.14))
						.justifyContent(FlexAlign.Center)
						.alignItems(VerticalAlign.Center)

						Column({ space: 2 }) {
							Text($r('app.string.settings_connect_other'))
								.fontSize(this.fs(15))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
							Text($r('app.string.settings_computers_sub'))
								.fontSize(this.fs(12))
								.fontColor(this.textSecondary())
						}
						.alignItems(HorizontalAlign.Start)
						.layoutWeight(1)

						SymbolGlyph($r('sys.symbol.chevron_right'))
							.fontSize(this.fs(15))
							.fontColor([this.textSecondary()])
					}
					.width('100%')
					.padding(16)
					.alignItems(VerticalAlign.Center)
					.hoverEffect(HoverEffect.Highlight)
					.onClick(() => {
						this.onClose();
						this.onGoConnect();
					})

					Divider().color(this.hairline()).margin({ left: 64, right: 16 })

					Row({ space: 12 }) {
						Row() {
							SymbolGlyph(this.tileSymbol('workbench'))
								.fontSize(this.fs(17))
								.fontColor([this.tileColor('workbench')])
						}
						.width(36)
						.height(36)
						.borderRadius(10)
						.backgroundColor(this.tintColor(this.tileColor('workbench'), this.themeDark ? 0.22 : 0.14))
						.justifyContent(FlexAlign.Center)
						.alignItems(VerticalAlign.Center)

						Column({ space: 2 }) {
							Text($r('app.string.computers_workbench_entry'))
								.fontSize(this.fs(15))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
							Text(this.workbenchValue())
								.fontSize(this.fs(12))
								.fontColor(this.localIsRunning() ? '#10B981' : this.textSecondary())
						}
						.alignItems(HorizontalAlign.Start)
						.layoutWeight(1)

						SymbolGlyph($r('sys.symbol.chevron_right'))
							.fontSize(this.fs(15))
							.fontColor([this.textSecondary()])
					}
					.width('100%')
					.padding(16)
					.alignItems(VerticalAlign.Center)
					.hoverEffect(HoverEffect.Highlight)
					.onClick(() => this.goTo('workbench'))
				}
				.width('100%')
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())

				// Biometric / Screen-Lock Connection Security Card (@kit.UserAuthenticationKit).
				Column({ space: 12 }) {
					Row({ space: 12 }) {
						Row() {
							SymbolGlyph($r('sys.symbol.lock_shield_fill'))
								.fontSize(this.fs(18))
								.fontColor([Color.White])
						}
						.width(38)
						.height(38)
						.borderRadius(11)
						.backgroundColor(this.authAvailable ? '#2563EB' : '#6B7280')
						.justifyContent(FlexAlign.Center)
						.alignItems(VerticalAlign.Center)

						Column({ space: 3 }) {
							Text($r('app.string.auth_section_title'))
								.fontSize(this.fs(15))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
							Row({ space: 6 }) {
								Row()
									.width(7)
									.height(7)
									.borderRadius(4)
									.backgroundColor(this.authAvailable ? '#10B981' : this.textSecondary())
								Text(this.authAvailable
									? this.authMethodsSummary()
									: $r('app.string.auth_status_not_enrolled'))
									.fontSize(this.fs(12))
									.fontColor(this.authAvailable ? '#10B981' : this.textSecondary())
									.maxLines(1)
									.textOverflow({ overflow: TextOverflow.Ellipsis })
							}
							.alignItems(VerticalAlign.Center)
						}
						.alignItems(HorizontalAlign.Start)
						.layoutWeight(1)
					}
					.width('100%')
					.alignItems(VerticalAlign.Center)

					Divider().color(this.hairline())

					Row({ space: 12 }) {
						Column({ space: 2 }) {
							Text($r('app.string.auth_require_title'))
								.fontSize(this.fs(15))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
							Text($r('app.string.auth_require_sub'))
								.fontSize(this.fs(12))
								.fontColor(this.textSecondary())
								.maxLines(2)
						}
						.alignItems(HorizontalAlign.Start)
						.layoutWeight(1)

						Toggle({ type: ToggleType.Switch, isOn: this.requireAuth })
							.selectedColor(this.accentColor())
							.onChange((isOn: boolean) => {
								if (isOn !== this.requireAuth) {
									triggerHaptic('toggle');
									this.setRequireAuth(isOn);
								}
							})
					}
					.width('100%')
					.alignItems(VerticalAlign.Center)
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.requireAuth ? this.tint(0.38) : this.hairline() })
				.systemMaterial(this.surfaceMaterial())
			}
			.width('100%')
			.constraintSize({ maxWidth: this.wide ? 680 : 1200 })
			.padding({ left: 16, right: 16, top: this.contentTop(), bottom: this.contentBottom() })
		}
		.height('100%')
		.scrollBar(BarState.Off)
		.fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(72) })
		.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
		.align(Alignment.TopStart)
		.transition(TransitionEffect.OPACITY
			.combine(TransitionEffect.translate({ x: 28 }))
			.animation({ duration: 240, curve: Curve.FastOutSlowIn }))
	}

	/* ---- 8. Help & Diagnostics subpage ---------------------------------- */

	@Builder
	diagnosticsPage() {
		Scroll() {
			Column({ space: 16 }) {
				// Vivid Animated Atmospheric Hero Showcase Stage: live telemetry bars + Copy Diagnostics.
				Row({ space: 14 }) {
					Column({ space: 10 }) {
						Column({ space: 3 }) {
							Text($r('app.string.settings_diagnostics'))
								.fontSize(this.fs(18))
								.fontWeight(FontWeight.Bold)
								.fontColor(this.textPrimary())
							Text(`HarmonyOS API ${deviceInfo.sdkApiVersion}`)
								.fontSize(this.fs(12))
								.fontColor('#06B6D4')
						}
						.alignItems(HorizontalAlign.Start)
						.width('100%')

						Text($r('app.string.diagnostics_hero_desc'))
							.fontSize(this.fs(12.5))
							.lineHeight(18)
							.fontColor(this.textSecondary())
							.maxLines(2)
							.width('100%')

						Button({ type: ButtonType.Normal }) {
							Row({ space: 6 }) {
								SymbolGlyph(this.diagCopied
									? $r('sys.symbol.checkmark')
									: $r('sys.symbol.doc_text_on_doc_text'))
									.fontSize(this.fs(13))
									.fontColor([this.diagCopied ? '#10B981' : this.inkOn(this.accentColor())])
								Text(this.diagCopied
									? $r('app.string.settings_copied')
									: $r('app.string.settings_copy_diagnostics'))
									.fontSize(this.fs(12))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.diagCopied ? '#10B981' : this.inkOn(this.accentColor()))
							}
							.alignItems(VerticalAlign.Center)
						}
						.height(34)
						.padding({ left: 14, right: 14 })
						.borderRadius(17)
						.backgroundColor(this.diagCopied ? this.chipBg() : this.accentColor())
						.hoverEffect(HoverEffect.Highlight)
						.onClick(() => this.copyDiagnostics())
					}
					.layoutWeight(1)
					.alignItems(HorizontalAlign.Start)

					this.heroVisualMotif('diagnostics')
				}
				.width('100%')
				.constraintSize({ minHeight: 142 })
				.padding(18)
				.borderRadius(24)
				.clip(true)
				.linearGradient({ angle: 135, colors: this.heroStageGradient('diagnostics') })
				.border({ width: 0.75, color: this.heroStageBorder('diagnostics') })
				.systemMaterial(this.surfaceMaterial())
				.alignItems(VerticalAlign.Center)

				// Live diagnostic telemetry summary card.
				Column({ space: 0 }) {
					this.kvRow($r('app.string.settings_version'), this.version === '' ? '—' : `v${this.version}`, true)
					Divider().color(this.hairline()).margin({ left: 16, right: 16 })
					this.kvRow($r('app.string.settings_system_version'), `API ${deviceInfo.sdkApiVersion}`, true)
					Divider().color(this.hairline()).margin({ left: 16, right: 16 })
					this.kvRow($r('app.string.diagnostics_device'), deviceInfo.productModel || '—', true)
					Divider().color(this.hairline()).margin({ left: 16, right: 16 })
					this.kvRow($r('app.string.diagnostics_device_type'), deviceInfo.deviceType || '—', true)
					Divider().color(this.hairline()).margin({ left: 16, right: 16 })
					this.kvRow($r('app.string.theme_title'), this.themeValue())
					Divider().color(this.hairline()).margin({ left: 16, right: 16 })
					this.kvRow($r('app.string.settings_language'), this.localeValue())
					Divider().color(this.hairline()).margin({ left: 16, right: 16 })
					this.kvRow(
						$r('app.string.diagnostics_window_mode'),
						this.wide ? $r('app.string.diagnostics_mode_wide') : $r('app.string.diagnostics_mode_compact'),
					)
				}
				.width('100%')
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())

				// Friendly "使用指南 / How MusePi works" guide entry card.
				this.guideEntryCard()
			}
			.width('100%')
			.constraintSize({ maxWidth: this.wide ? 680 : 1200 })
			.padding({ left: 16, right: 16, top: this.contentTop(), bottom: this.contentBottom() })
		}
		.height('100%')
		.scrollBar(BarState.Off)
		.fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(72) })
		.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
		.align(Alignment.TopStart)
		.transition(TransitionEffect.OPACITY
			.combine(TransitionEffect.translate({ x: 28 }))
			.animation({ duration: 240, curve: Curve.FastOutSlowIn }))
	}

	/* ---- 9. About subpage ----------------------------------------------- */

	@Builder
	aboutPage() {
		Scroll() {
			Column({ space: 16 }) {
				// Vivid Animated Atmospheric Hero Showcase Stage: radiant MusePi mascot orb + multi-form badge.
				Row({ space: 14 }) {
					Column({ space: 8 }) {
						Row({ space: 8 }) {
							Text($r('app.string.app_name'))
								.fontSize(this.fs(20))
								.fontWeight(FontWeight.Bold)
								.fontColor(this.textPrimary())
							Text(this.version === '' ? '—' : `v${this.version}`)
								.fontSize(this.fs(11.5))
								.fontFamily('monospace')
								.fontWeight(FontWeight.Medium)
								.fontColor('#D9A441')
								.padding({ left: 8, right: 8, top: 2, bottom: 2 })
								.borderRadius(999)
								.backgroundColor(this.tintColor('#D9A441', this.themeDark ? 0.22 : 0.14))
						}
						.alignItems(VerticalAlign.Center)

						Text($r('app.string.about_multiform_badge'))
							.fontSize(this.fs(12))
							.fontWeight(FontWeight.Medium)
							.fontColor('#10B981')

						Text($r('app.string.about_tagline'))
							.fontSize(this.fs(12.5))
							.lineHeight(18)
							.fontColor(this.textSecondary())
							.maxLines(3)
							.width('100%')
					}
					.layoutWeight(1)
					.alignItems(HorizontalAlign.Start)

					this.heroVisualMotif('about')
				}
				.width('100%')
				.constraintSize({ minHeight: 140 })
				.padding(18)
				.borderRadius(24)
				.clip(true)
				.linearGradient({ angle: 135, colors: this.heroStageGradient('about') })
				.border({ width: 0.75, color: this.heroStageBorder('about') })
				.systemMaterial(this.surfaceMaterial())
				.alignItems(VerticalAlign.Center)

				// Grouped version / API / engine info card.
				Column({ space: 0 }) {
					this.kvRow($r('app.string.settings_version'), this.version === '' ? '—' : `v${this.version}`, true)
					Divider().color(this.hairline()).margin({ left: 16, right: 16 })
					this.kvRow($r('app.string.settings_system_version'), `HarmonyOS API ${deviceInfo.sdkApiVersion}`, true)
					Divider().color(this.hairline()).margin({ left: 16, right: 16 })
					this.kvRow($r('app.string.diagnostics_device_type'), deviceInfo.deviceType || 'tablet', true)
					Divider().color(this.hairline()).margin({ left: 16, right: 16 })
					this.kvRow($r('app.string.about_ui_engine'), $r('app.string.about_ui_engine_value'))
				}
				.width('100%')
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())

				// Friendly "使用指南 / How MusePi works" card with warm sparkle icon.
				this.guideEntryCard()
			}
			.width('100%')
			.constraintSize({ maxWidth: this.wide ? 680 : 1200 })
			.padding({ left: 16, right: 16, top: this.contentTop(), bottom: this.contentBottom() })
		}
		.height('100%')
		.scrollBar(BarState.Off)
		.fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(72) })
		.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
		.align(Alignment.TopStart)
		.transition(TransitionEffect.OPACITY
			.combine(TransitionEffect.translate({ x: 28 }))
			.animation({ duration: 240, curve: Curve.FastOutSlowIn }))
	}

	/** Warm, approachable "使用指南 / How MusePi works" card shared by About & Help/Diagnostics. */
	@Builder
	guideEntryCard() {
		Row({ space: 12 }) {
			Row() {
				SymbolGlyph($r('sys.symbol.wand_and_stars'))
					.fontSize(this.fs(19))
					.fontColor([Color.White])
			}
			.width(40)
			.height(40)
			.borderRadius(12)
			.backgroundColor('#F59E0B')
			.justifyContent(FlexAlign.Center)
			.alignItems(VerticalAlign.Center)

			Column({ space: 2 }) {
				Text($r('app.string.guide_entry_title'))
					.fontSize(this.fs(15.5))
					.fontWeight(FontWeight.Medium)
					.fontColor(this.textPrimary())
				Text($r('app.string.guide_entry_sub'))
					.fontSize(this.fs(12))
					.fontColor(this.textSecondary())
					.maxLines(2)
			}
			.alignItems(HorizontalAlign.Start)
			.layoutWeight(1)

			SymbolGlyph($r('sys.symbol.chevron_right'))
				.fontSize(this.fs(15))
				.fontColor([this.textSecondary()])
		}
		.width('100%')
		.padding(16)
		.borderRadius(22)
		.clip(true)
		.backgroundColor(this.cardBg())
		.border({ width: 0.5, color: this.hairline() })
		.systemMaterial(this.surfaceMaterial())
		.hoverEffect(HoverEffect.Highlight)
		.onClick(() => {
			triggerHaptic('confirm');
			this.onReplayOnboarding();
		})
	}

	/* ---- 10. Storage & Privacy subpage ---------------------------------- */

	@Builder
	storagePage() {
		Scroll() {
			Column({ space: 16 }) {
				// Vivid Animated Atmospheric Hero Showcase Stage: circular storage ring arc + Recalculate.
				Row({ space: 14 }) {
					Column({ space: 10 }) {
						Column({ space: 3 }) {
							Text($r('app.string.settings_storage'))
								.fontSize(this.fs(18))
								.fontWeight(FontWeight.Bold)
								.fontColor(this.textPrimary())
							if (this.measuring) {
								Row({ space: 6 }) {
									LoadingProgress()
										.width(14)
										.height(14)
										.color('#8B5CF6')
									Text($r('app.string.storage_footprint'))
										.fontSize(this.fs(12))
										.fontColor(this.textSecondary())
								}
								.alignItems(VerticalAlign.Center)
							} else {
								Text(this.formatBytes(this.cacheBytes))
									.fontSize(this.fs(14.5))
									.fontFamily('monospace')
									.fontWeight(FontWeight.Bold)
									.fontColor('#8B5CF6')
							}
						}
						.alignItems(HorizontalAlign.Start)
						.width('100%')

						Text($r('app.string.storage_hero_desc'))
							.fontSize(this.fs(12.5))
							.lineHeight(18)
							.fontColor(this.textSecondary())
							.maxLines(2)
							.width('100%')

						Button({ type: ButtonType.Normal }) {
							Row({ space: 6 }) {
								SymbolGlyph($r('sys.symbol.arrow_clockwise'))
									.fontSize(this.fs(13))
									.fontColor([this.textPrimary()])
								Text($r('app.string.storage_recalculate'))
									.fontSize(this.fs(12))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.textPrimary())
							}
							.alignItems(VerticalAlign.Center)
						}
						.height(32)
						.padding({ left: 12, right: 12 })
						.borderRadius(16)
						.backgroundColor(this.chipBg())
						.hoverEffect(HoverEffect.Highlight)
						.enabled(!this.measuring)
						.onClick(() => {
							this.refreshFootprint();
							this.refreshRuntimeStorage();
						})
					}
					.layoutWeight(1)
					.alignItems(HorizontalAlign.Start)

					this.heroVisualMotif('storage')
				}
				.width('100%')
				.constraintSize({ minHeight: 144 })
				.padding(18)
				.borderRadius(24)
				.clip(true)
				.linearGradient({ angle: 135, colors: this.heroStageGradient('storage') })
				.border({ width: 0.75, color: this.heroStageBorder('storage') })
				.systemMaterial(this.surfaceMaterial())
				.alignItems(VerticalAlign.Center)

				// Breakdown & destructive cleanup actions (with safe confirmation dialog).
				Column({ space: 0 }) {
					this.kvRow(
						$r('app.string.storage_footprint'),
						this.cacheBytes < 0 && this.measuring ? '…' : this.formatBytes(this.cacheBytes),
						true,
					)
					Divider().color(this.hairline()).margin({ left: 16, right: 16 })
					Row({ space: 12 }) {
						Text($r('app.string.storage_runtime_image'))
							.fontSize(this.fs(14.5))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.textPrimary())
							.layoutWeight(1)
						Text(this.runtimeStorage !== null && this.runtimeStorage.installed
							? this.formatBytes(this.runtimeStorage.bytes)
							: $r('app.string.storage_not_installed'))
							.fontSize(this.fs(13))
							.fontFamily('monospace')
							.fontColor(this.textSecondary())
						SymbolGlyph($r('sys.symbol.chevron_right'))
							.fontSize(this.fs(14))
							.fontColor([this.textSecondary()])
					}
					.width('100%')
					.constraintSize({ minHeight: 48 })
					.padding({ left: 16, right: 16, top: 10, bottom: 10 })
					.alignItems(VerticalAlign.Center)
					.hoverEffect(HoverEffect.Highlight)
					.onClick(() => this.goTo('workbench'))

					Divider().color(this.hairline()).margin({ left: 16, right: 16 })

					Row({ space: 12 }) {
						Row() {
							SymbolGlyph($r('sys.symbol.trash_fill'))
								.fontSize(this.fs(17))
								.fontColor([this.dangerColor()])
						}
						.width(36)
						.height(36)
						.borderRadius(10)
						.backgroundColor(this.themeDark ? '#28FF8A7A' : '#18C0392B')
						.justifyContent(FlexAlign.Center)
						.alignItems(VerticalAlign.Center)

						Column({ space: 2 }) {
							Text($r('app.string.storage_clear'))
								.fontSize(this.fs(15))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.dangerColor())
							Text($r('app.string.storage_clear_sub'))
								.fontSize(this.fs(12))
								.fontColor(this.textSecondary())
						}
						.alignItems(HorizontalAlign.Start)
						.layoutWeight(1)

						SymbolGlyph($r('sys.symbol.chevron_right'))
							.fontSize(this.fs(15))
							.fontColor([this.dangerColor()])
					}
					.width('100%')
					.padding(16)
					.alignItems(VerticalAlign.Center)
					.hoverEffect(HoverEffect.Highlight)
					.onClick(() => {
						triggerHaptic('warning');
						this.confirmClear();
					})
				}
				.width('100%')
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())
			}
			.width('100%')
			.constraintSize({ maxWidth: this.wide ? 680 : 1200 })
			.padding({ left: 16, right: 16, top: this.contentTop(), bottom: this.contentBottom() })
		}
		.height('100%')
		.scrollBar(BarState.Off)
		.fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(72) })
		.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
		.align(Alignment.TopStart)
		.transition(TransitionEffect.OPACITY
			.combine(TransitionEffect.translate({ x: 28 }))
			.animation({ duration: 240, curve: Curve.FastOutSlowIn }))
	}

	/* ---- layout helpers & lists ----------------------------------------- */

	private listW(): number {
		const fallback = 320;
		const w = this.paneW > 0 ? this.paneW : fallback;
		return Math.round(Math.min(Math.max(w, 220), 400));
	}

	private contentTop(): number {
		const base = 8;
		if (this.wide) {
			return base;
		}
		return base + TITLE_BAR_SPACE;
	}

	private contentBottom(): number {
		return 24 + Math.max(this.bottomReserve, 0);
	}

	private onPaneDrag(offsetX: number): void {
		const next = Math.round(Math.min(Math.max(this.paneDragFrom + offsetX, 220), 400));
		if (next !== this.paneW) {
			this.paneW = next;
		}
	}

	private commitPaneW(): void {
		PrefsStore.set('settingsPaneWidth', `${this.paneW}`);
	}

	/* ---- settings search, AI config assistant & model picker ------------ */

	private isPresetSearchModel(model: string): boolean {
		for (const preset of SEARCH_AGENT_MODEL_PRESETS) {
			if (preset.id === model) {
				return true;
			}
		}
		return false;
	}

	private searchModelDisplayLabel(): string {
		return formatSearchAgentModelLabel(this.searchAgentModel, this.locale.startsWith('zh'));
	}

	private selectSearchAgentModel(model: string): void {
		const normalized = normalizeSearchAgentModel(model);
		triggerHaptic('select');
		this.searchAgentModel = normalized;
		if (this.isPresetSearchModel(normalized)) {
			this.searchModelDraft = '';
		} else {
			this.searchModelDraft = normalized;
		}
		this.commit('searchAgentModel', normalized);
		try {
			this.getUIContext().getPromptAction().showToast({
				message: $r('app.string.settings_ai_model_saved'),
				duration: 1500,
			});
		} catch (_e) {
			// ignore toast error
		}
	}

	private applyCustomSearchAgentModel(): void {
		const trimmed = this.searchModelDraft.trim();
		if (trimmed === '') {
			this.selectSearchAgentModel(DEFAULT_SEARCH_AGENT_MODEL);
			return;
		}
		this.selectSearchAgentModel(trimmed);
	}

	private filteredSearchEntries(): SettingsSearchEntry[] {
		return searchSettingsCatalog(this.settingsQuery);
	}

	private activeLocalSettingIntent(): LocalSettingIntent | null {
		return matchLocalSettingIntent(this.settingsQuery);
	}

	private executeLocalSettingIntent(intent: LocalSettingIntent): void {
		triggerHaptic('confirm');
		const title = this.locale.startsWith('zh') ? intent.titleZh : intent.titleEn;
		if (intent.action === 'pref') {
			if (intent.prefKey === 'theme') {
				const toDark = intent.prefValue === 'dark' || (intent.prefValue === 'system' && this.themeDark);
				this.triggerColorTransitionVeil(toDark);
				this.animateColorChange((): void => {
					this.theme = intent.prefValue;
					this.commit('theme', intent.prefValue);
				});
			} else if (intent.prefKey === 'accent') {
				const swatch = this.swatches().find((item: AccentSwatch): boolean => item.id === intent.prefValue);
				this.triggerColorTransitionVeil(this.themeDark, swatch !== undefined ? swatch.hex : this.accentColor());
				this.animateColorChange((): void => {
					this.accent = intent.prefValue;
					this.commit('accent', intent.prefValue);
				});
			} else if (intent.prefKey === 'locale') {
				this.selectAppLocale(intent.prefValue);
			} else if (intent.prefKey === 'fontScale') {
				if (this.fontFollowSystem) {
					this.fontFollowSystem = false;
					this.commit('fontFollowSystem', '0');
				}
				this.fontScale = intent.prefValue;
				this.commit('fontScale', intent.prefValue);
			} else if (intent.prefKey === 'requireAuth') {
				this.setRequireAuth(intent.prefValue === '1');
			} else if (intent.prefKey === 'notifyDnd') {
				this.setDnd(intent.prefValue === '1');
			} else {
				this.commit(intent.prefKey, intent.prefValue);
			}
			if (intent.targetPage !== '') {
				this.goTo(intent.targetPage);
			}
		} else if (intent.action === 'replay_onboarding') {
			this.onReplayOnboarding();
		} else if (intent.action === 'clear_cache') {
			this.goTo('storage');
			this.confirmClear();
		} else if (intent.targetPage !== '') {
			this.goTo(intent.targetPage);
		}
		try {
			const res = this.getUIContext().getHostContext()?.resourceManager;
			const msg = res
				? res.getStringSync($r('app.string.settings_ai_applied_toast').id, title)
				: title;
			this.getUIContext().getPromptAction().showToast({ message: msg, duration: 1800 });
		} catch (_e) {
			// ignore toast error
		}
	}

	private submitSettingsQueryToAgent(): void {
		const trimmed = this.settingsQuery.trim();
		if (trimmed === '') {
			return;
		}
		triggerHaptic('confirm');
		this.aiSubmittedQuery = trimmed;
		this.aiModelUsed = this.searchAgentModel;
		this.aiReply = '';
		this.aiErrorCode = '';
		this.aiNavSection = '';
		this.aiProposals = [];
		this.aiDraftValues = {};
		this.aiApplied = false;
		this.aiFallbackAvailable = false;
		this.aiState = 'thinking';
		this.onAskSettingsAgent(trimmed, this.searchAgentModel);
	}

	private cancelSettingsAgentQuery(): void {
		triggerHaptic('tap');
		this.onCancelSettingsAgent();
		this.aiState = 'idle';
		this.aiErrorCode = '';
	}

	private dismissAiResponseCard(): void {
		triggerHaptic('tap');
		this.aiState = 'idle';
		this.aiReply = '';
		this.aiProposals = [];
		this.aiDraftValues = {};
		this.aiNavSection = '';
		this.aiErrorCode = '';
		this.aiApplied = false;
		this.aiFallbackAvailable = false;
	}

	private currentSettingRawValue(key: string): string {
		switch (key) {
			case 'theme':
				return this.theme;
			case 'accent':
				return this.accent;
			case 'locale':
				return this.locale;
			case 'fontScale':
				return this.fontScale;
			case 'requireAuth':
				return this.requireAuth ? '1' : '0';
			case 'notifyDnd':
				return this.notifyDnd ? '1' : '0';
			default:
				return '';
		}
	}

	private currentSettingSubtitle(key: string): string {
		const isZh = this.locale.startsWith('zh');
		const label = formatSettingOptionLabel(key, this.currentSettingRawValue(key), isZh);
		try {
			const res = this.getUIContext().getHostContext()?.resourceManager;
			if (res) {
				return res.getStringSync($r('app.string.settings_ai_current_prefix').id, label);
			}
		} catch (_e) {
			// fallback
		}
		return isZh ? `现在：${label}` : `Current: ${label}`;
	}

	private draftProposalValue(key: string, fallback: string): string {
		const chosen = this.aiDraftValues[key];
		return chosen !== undefined && chosen !== '' ? chosen : fallback;
	}

	private setDraftProposalValue(key: string, val: string): void {
		triggerHaptic('tick');
		const next: Record<string, string> = {};
		const keys = Object.keys(this.aiDraftValues);
		for (const k of keys) {
			next[k] = this.aiDraftValues[k]!;
		}
		next[key] = val;
		this.aiDraftValues = next;
		this.aiApplied = false;
	}

	private proposalOptionsFor(key: string): SettingsProposalOptionMeta[] {
		const meta: SettingsActionableMeta | null = getActionableSettingMeta(key);
		return meta !== null ? meta.options : [];
	}

	private applySinglePrefChange(key: string, val: string): void {
		if (key === 'theme') {
			const toDark = val === 'dark' || (val === 'system' && this.themeDark);
			this.triggerColorTransitionVeil(toDark);
			this.animateColorChange((): void => {
				this.theme = val;
				this.commit('theme', val);
			});
		} else if (key === 'accent') {
			const swatch = this.swatches().find((item: AccentSwatch): boolean => item.id === val);
			this.triggerColorTransitionVeil(this.themeDark, swatch !== undefined ? swatch.hex : this.accentColor());
			this.animateColorChange((): void => {
				this.accent = val;
				this.commit('accent', val);
			});
		} else if (key === 'locale') {
			this.selectAppLocale(val);
		} else if (key === 'fontScale') {
			if (this.fontFollowSystem) {
				this.fontFollowSystem = false;
				this.commit('fontFollowSystem', '0');
			}
			this.fontScale = val;
			this.commit('fontScale', val);
		} else if (key === 'requireAuth') {
			this.setRequireAuth(val === '1');
		} else if (key === 'notifyDnd') {
			this.setDnd(val === '1');
		} else {
			this.commit(key, val);
		}
	}

	private applyAiProposals(): void {
		if (this.aiProposals.length === 0) {
			return;
		}
		triggerHaptic('confirm');
		const isZh = this.locale.startsWith('zh');
		const summaries: string[] = [];
		for (const proposal of this.aiProposals) {
			const chosen = this.draftProposalValue(proposal.key, proposal.value);
			this.applySinglePrefChange(proposal.key, chosen);
			summaries.push(`${formatSettingTitle(proposal.key, isZh)} → ${formatSettingOptionLabel(proposal.key, chosen, isZh)}`);
		}
		this.aiApplied = true;
		try {
			const res = this.getUIContext().getHostContext()?.resourceManager;
			const summaryText = summaries.join(' · ');
			const msg = res
				? res.getStringSync($r('app.string.settings_ai_applied_toast').id, summaryText)
				: summaryText;
			this.getUIContext().getPromptAction().showToast({ message: msg, duration: 2000 });
		} catch (_e) {
			// ignore toast error
		}
	}

	private aiModelBadgeText(): string {
		const target = this.aiModelUsed !== '' ? this.aiModelUsed : this.searchAgentModel;
		return formatSearchAgentModelLabel(target, this.locale.startsWith('zh'));
	}

	private aiHeaderText(prefixRes: Resource, fallbackZh: string, fallbackEn: string): string {
		const modelLabel = this.aiModelBadgeText();
		let prefix = this.locale.startsWith('zh') ? fallbackZh : fallbackEn;
		try {
			const res = this.getUIContext().getHostContext()?.resourceManager;
			if (res) {
				prefix = res.getStringSync(prefixRes.id);
			}
		} catch (_e) {
			// keep fallback
		}
		return `${prefix} · ${modelLabel}`;
	}

	private aiThinkingText(): string {
		const modelLabel = this.aiModelBadgeText();
		let suffix = this.locale.startsWith('zh') ? '正在理解你的需求…' : 'Understanding your request…';
		try {
			const res = this.getUIContext().getHostContext()?.resourceManager;
			if (res) {
				suffix = res.getStringSync($r('app.string.settings_ai_thinking_suffix').id);
			}
		} catch (_e) {
			// keep fallback
		}
		return `${modelLabel} · ${suffix}`;
	}

	private aiErrorDescResource(): Resource {
		if (this.aiErrorCode === 'timeout') {
			return $r('app.string.settings_ai_error_timeout');
		}
		return $r('app.string.settings_ai_error_generic');
	}

	private offlineFallbackIntent(): LocalSettingIntent | null {
		return matchLocalSettingIntent(this.aiSubmittedQuery);
	}

	private canSendToAi(): boolean {
		return this.settingsQuery.trim() !== '' && this.aiState !== 'thinking';
	}

	private navEntryLabel(id: string): Resource {
		switch (id) {
			case 'appearance':
				return $r('app.string.settings_appearance');
			case 'notifications':
				return $r('app.string.settings_notifications');
			case 'voice':
				return $r('app.string.settings_voice');
			case 'providers':
				return $r('app.string.settings_providers');
			case 'models':
				return $r('app.string.settings_models');
			case 'usage':
				return $r('app.string.settings_usage');
			case 'workbench':
				return $r('app.string.settings_workbench');
			case 'computers':
				return $r('app.string.settings_computers');
			case 'storage':
				return $r('app.string.settings_storage');
			case 'diagnostics':
				return $r('app.string.settings_diagnostics');
			case 'about':
				return $r('app.string.settings_about');
			default:
				return $r('app.string.settings_appearance');
		}
	}

	private navEntrySub(id: string): Resource {
		switch (id) {
			case 'appearance':
				return $r('app.string.settings_appearance_sub');
			case 'notifications':
				return $r('app.string.settings_notifications_sub');
			case 'voice':
				return $r('app.string.settings_voice_sub');
			case 'providers':
				return $r('app.string.settings_providers_sub');
			case 'models':
				return $r('app.string.settings_models_sub');
			case 'usage':
				return $r('app.string.settings_usage_sub');
			case 'workbench':
				return $r('app.string.settings_workbench_sub');
			case 'computers':
				return $r('app.string.settings_computers_sub');
			case 'storage':
				return $r('app.string.settings_storage_sub');
			case 'diagnostics':
				return $r('app.string.settings_copy_diagnostics');
			case 'about':
				return $r('app.string.settings_version');
			default:
				return $r('app.string.settings_appearance_sub');
		}
	}

	@Builder
	settingsSearchBar() {
		Row({ space: 8 }) {
			Search({
				value: this.settingsQuery,
				placeholder: $r('app.string.settings_search_placeholder'),
			})
				.layoutWeight(1)
				.height(44)
				.textFont({ size: this.fs(14) })
				.placeholderFont({ size: this.fs(13.5) })
				.placeholderColor(this.textSecondary())
				.fontColor(this.textPrimary())
				.backgroundColor(this.cardBg())
				.border({ width: 0.75, color: this.settingsQuery.trim() !== '' ? this.accentColor() : this.hairline() })
				.borderRadius(22)
				.onChange((val: string): void => {
					this.settingsQuery = val;
					if (val.trim() === '' && this.aiState !== 'thinking') {
						this.aiState = 'idle';
					}
				})
				.onSubmit((val: string): void => {
					this.settingsQuery = val;
					if (val.trim() !== '') {
						this.submitSettingsQueryToAgent();
					}
				})

			Button({ type: ButtonType.Circle }) {
				SymbolGlyph($r('sys.symbol.arrow_up'))
					.fontSize(this.fs(17))
					.fontWeight(FontWeight.Bold)
					.fontColor([this.canSendToAi() ? this.inkOn(this.accentColor()) : this.textSecondary()])
			}
			.width(42)
			.height(42)
			.backgroundColor(this.canSendToAi() ? this.accentColor() : this.chipBg())
			.border({ width: 0.5, color: this.canSendToAi() ? this.accentColor() : this.hairline() })
			.enabled(this.canSendToAi())
			.accessibilityText($r('app.string.settings_search_send_ai_a11y'))
			.hoverEffect(HoverEffect.Highlight)
			.onClick((): void => {
				this.submitSettingsQueryToAgent();
			})
		}
		.width('100%')
		.alignItems(VerticalAlign.Center)
	}

	private suggestionSymbol(iconKey: string): Resource {
		if (iconKey === 'font') {
			return $r('sys.symbol.textformat_size_square_fill');
		}
		return this.tileSymbol(iconKey);
	}

	private quickPromptChips(): string[] {
		return this.locale.startsWith('zh') ? AI_SETTINGS_QUICK_PROMPTS_ZH : AI_SETTINGS_QUICK_PROMPTS_EN;
	}

	/**
	 * Dedicated "搜索设置 / Search Settings" right-pane (and phone drill-in) page
	 * matching Cube Agent's spacious HarmonyOS tablet pattern:
	 * capsule Search input -> 2-column "猜你想找" quick cards -> live filtered
	 * matches + interactive AI Settings Assistant & configurable helper model.
	 */
	@Builder
	searchPage() {
		Scroll() {
			Column({ space: 18 }) {
				this.settingsSearchBar()

				if (this.settingsQuery.trim() === '') {
					// 2-column "猜你想找 / Quick Suggestions" cards
					Column({ space: 10 }) {
						Text($r('app.string.settings_search_suggestions'))
							.fontSize(this.fs(13))
							.fontWeight(FontWeight.Bold)
							.fontColor(this.textSecondary())
							.width('100%')
							.padding({ left: 4 })

						Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween }) {
							ForEach(SETTINGS_QUICK_SUGGESTIONS, (item: SettingsQuickSuggestion) => {
								Row({ space: 10 }) {
									Row() {
										SymbolGlyph(this.suggestionSymbol(item.iconKey))
											.fontSize(this.fs(18))
											.fontColor([Color.White])
									}
									.width(38)
									.height(38)
									.borderRadius(11)
									.backgroundColor(item.color)
									.justifyContent(FlexAlign.Center)
									.alignItems(VerticalAlign.Center)

									Column({ space: 2 }) {
										Text(this.locale.startsWith('zh') ? item.titleZh : item.titleEn)
											.fontSize(this.fs(14.5))
											.fontWeight(FontWeight.Medium)
											.fontColor(this.textPrimary())
											.maxLines(1)
										Text(this.locale.startsWith('zh') ? item.subZh : item.subEn)
											.fontSize(this.fs(11.5))
											.fontColor(this.textSecondary())
											.maxLines(1)
											.textOverflow({ overflow: TextOverflow.Ellipsis })
									}
									.alignItems(HorizontalAlign.Start)
									.layoutWeight(1)
								}
								.width('48.6%')
								.constraintSize({ minHeight: 68 })
								.padding({ left: 12, right: 12, top: 12, bottom: 12 })
								.margin({ bottom: 10 })
								.borderRadius(18)
								.backgroundColor(this.cardBg())
								.border({ width: 0.5, color: this.hairline() })
								.systemMaterial(this.surfaceMaterial())
								.hoverEffect(HoverEffect.Highlight)
								.alignItems(VerticalAlign.Center)
								.onClick(() => {
									this.goTo(item.targetPage);
								})
							}, (item: SettingsQuickSuggestion): string => `sug_${item.id}`)
						}
						.width('100%')
					}
					.width('100%')

					// Interactive AI Settings Assistant card + quick command chips
					this.aiSettingsAssistantCard()
				} else {
					// Explicit Agent-First response card (shown only after explicit AI submit)
					if (this.aiState !== 'idle') {
						this.aiSettingsAssistantCard()
					}

					// Clearly labeled local deterministic matches
					Column({ space: 8 }) {
						Row({ space: 6 }) {
							Text($r('app.string.settings_search_local_matches'))
								.fontSize(this.fs(13))
								.fontWeight(FontWeight.Bold)
								.fontColor(this.textSecondary())
							Text(`${this.filteredSearchEntries().length}`)
								.fontSize(this.fs(11))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textSecondary())
								.padding({ left: 6, right: 6, top: 1, bottom: 1 })
								.borderRadius(999)
								.backgroundColor(this.chipBg())
						}
						.width('100%')
						.padding({ left: 4 })
						.alignItems(VerticalAlign.Center)

						if (this.filteredSearchEntries().length === 0) {
							Text($r('app.string.settings_search_empty'))
								.fontSize(this.fs(13))
								.fontColor(this.textSecondary())
								.textAlign(TextAlign.Center)
								.width('100%')
								.padding({ top: 22, bottom: 22, left: 16, right: 16 })
								.borderRadius(20)
								.backgroundColor(this.cardBg())
								.border({ width: 0.5, color: this.hairline() })
						} else {
							Column() {
								ForEach(
									this.filteredSearchEntries(),
									(entry: SettingsSearchEntry, idx: number) => {
										Column() {
											if (idx > 0) {
												Divider().color(this.hairline()).margin({ left: 60, right: 14 })
											}
											this.categoryNavEntry(entry.id)
										}
										.width('100%')
									},
									(entry: SettingsSearchEntry): string => `search_hit_${entry.id}`,
								)
							}
							.width('100%')
							.borderRadius(20)
							.clip(true)
							.backgroundColor(this.cardBg())
							.border({ width: 0.5, color: this.hairline() })
							.systemMaterial(this.surfaceMaterial())
						}
					}
					.width('100%')
				}
			}
			.width('100%')
			.constraintSize({ maxWidth: this.wide ? 680 : 1200 })
			.padding({ left: 16, right: 16, top: this.contentTop(), bottom: this.contentBottom() })
		}
		.height('100%')
		.scrollBar(BarState.Off)
		.fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(72) })
		.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
		.align(Alignment.TopStart)
		.transition(TransitionEffect.OPACITY
			.combine(TransitionEffect.translate({ x: 24 }))
			.animation({ duration: 220, curve: Curve.FastOutSlowIn }))
	}

	@Builder
	aiThinkingStateView() {
		Row({ space: 10 }) {
			LoadingProgress()
				.width(20)
				.height(20)
				.color(this.accentColor())
			Text(this.aiThinkingText())
				.fontSize(this.fs(13))
				.fontWeight(FontWeight.Medium)
				.fontColor(this.textPrimary())
				.layoutWeight(1)
				.maxLines(2)
			Button({ type: ButtonType.Normal }) {
				Text($r('app.string.settings_ai_cancel'))
					.fontSize(this.fs(12))
					.fontWeight(FontWeight.Medium)
					.fontColor(this.textSecondary())
			}
			.height(30)
			.padding({ left: 10, right: 10 })
			.borderRadius(15)
			.backgroundColor(this.chipBg())
			.onClick((): void => {
				this.cancelSettingsAgentQuery();
			})
		}
		.width('100%')
		.padding(12)
		.borderRadius(14)
		.backgroundColor(this.tint(this.themeDark ? 0.14 : 0.08))
		.alignItems(VerticalAlign.Center)
	}

	@Builder
	aiProposalStateView() {
		Column({ space: 10 }) {
			Row({ space: 8 }) {
				Text(this.aiHeaderText($r('app.string.settings_ai_proposal_badge'), 'AI 建议', 'AI Suggestion'))
					.fontSize(this.fs(12))
					.fontWeight(FontWeight.Bold)
					.fontColor(this.accentColor())
					.padding({ left: 8, right: 8, top: 3, bottom: 3 })
					.borderRadius(999)
					.backgroundColor(this.tint(this.themeDark ? 0.22 : 0.14))
				Blank()
				Button({ type: ButtonType.Circle }) {
					SymbolGlyph($r('sys.symbol.xmark'))
						.fontSize(this.fs(12))
						.fontColor([this.textSecondary()])
				}
				.width(26)
				.height(26)
				.backgroundColor(this.chipBg())
				.onClick((): void => {
					this.dismissAiResponseCard();
				})
			}
			.width('100%')
			.alignItems(VerticalAlign.Center)

			if (this.aiReply !== '') {
				Text(this.aiReply)
					.fontSize(this.fs(12.5))
					.lineHeight(18)
					.fontColor(this.textPrimary())
					.width('100%')
			}

			ForEach(this.aiProposals, (prop: SettingsAgentProposal) => {
				Column({ space: 8 }) {
					Row({ space: 8 }) {
						Text(formatSettingTitle(prop.key, this.locale.startsWith('zh')))
							.fontSize(this.fs(13.5))
							.fontWeight(FontWeight.Bold)
							.fontColor(this.textPrimary())
						Text(this.currentSettingSubtitle(prop.key))
							.fontSize(this.fs(11.5))
							.fontColor(this.textSecondary())
							.layoutWeight(1)
							.maxLines(1)
							.textOverflow({ overflow: TextOverflow.Ellipsis })
					}
					.width('100%')
					.alignItems(VerticalAlign.Center)

					if (prop.reason !== '') {
						Text(prop.reason)
							.fontSize(this.fs(11.5))
							.fontColor(this.textSecondary())
							.width('100%')
					}

					Flex({ wrap: FlexWrap.Wrap }) {
						ForEach(
							this.proposalOptionsFor(prop.key),
							(opt: SettingsProposalOptionMeta) => {
								Text(this.locale.startsWith('zh') ? opt.labelZh : opt.labelEn)
									.fontSize(this.fs(12))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.draftProposalValue(prop.key, prop.value) === opt.value
										? this.inkOn(this.accentColor()) : this.textPrimary())
									.padding({ left: 12, right: 12, top: 6, bottom: 6 })
									.margin({ right: 6, bottom: 6 })
									.borderRadius(999)
									.backgroundColor(this.draftProposalValue(prop.key, prop.value) === opt.value
										? this.accentColor() : this.chipBg())
									.hoverEffect(HoverEffect.Highlight)
									.onClick((): void => {
										this.setDraftProposalValue(prop.key, opt.value);
									})
							},
							(opt: SettingsProposalOptionMeta): string => `prop_opt_${prop.key}_${opt.value}`,
						)
					}
					.width('100%')
				}
				.width('100%')
				.padding(10)
				.borderRadius(14)
				.backgroundColor(this.subtlePanelBg())
			}, (prop: SettingsAgentProposal): string => `ai_prop_${prop.key}`)

			Button({ type: ButtonType.Normal }) {
				Row({ space: 6 }) {
					SymbolGlyph(this.aiApplied ? $r('sys.symbol.checkmark_circle_fill') : $r('sys.symbol.checkmark'))
						.fontSize(this.fs(14))
						.fontColor([this.aiApplied ? '#10B981' : this.inkOn(this.accentColor())])
					Text(this.aiApplied ? $r('app.string.settings_ai_applied_badge') : $r('app.string.settings_ai_apply_btn'))
						.fontSize(this.fs(13.5))
						.fontWeight(FontWeight.Bold)
						.fontColor(this.aiApplied ? '#10B981' : this.inkOn(this.accentColor()))
				}
				.alignItems(VerticalAlign.Center)
			}
			.width('100%')
			.height(38)
			.borderRadius(19)
			.backgroundColor(this.aiApplied ? this.tintColor('#10B981', this.themeDark ? 0.22 : 0.14) : this.accentColor())
			.hoverEffect(HoverEffect.Highlight)
			.onClick((): void => {
				this.applyAiProposals();
			})
		}
		.width('100%')
	}

	@Builder
	aiAnswerStateView() {
		Column({ space: 8 }) {
			Row({ space: 8 }) {
				Text(this.aiHeaderText(
					this.aiState === 'navigate' ? $r('app.string.settings_ai_navigate_badge') : $r('app.string.settings_ai_reply_badge'),
					this.aiState === 'navigate' ? 'AI 导航' : 'AI 回复',
					this.aiState === 'navigate' ? 'AI Navigation' : 'AI Reply',
				))
					.fontSize(this.fs(12))
					.fontWeight(FontWeight.Bold)
					.fontColor(this.accentColor())
					.padding({ left: 8, right: 8, top: 3, bottom: 3 })
					.borderRadius(999)
					.backgroundColor(this.tint(this.themeDark ? 0.22 : 0.14))
				Blank()
				Button({ type: ButtonType.Circle }) {
					SymbolGlyph($r('sys.symbol.xmark'))
						.fontSize(this.fs(12))
						.fontColor([this.textSecondary()])
				}
				.width(26)
				.height(26)
				.backgroundColor(this.chipBg())
				.onClick((): void => {
					this.dismissAiResponseCard();
				})
			}
			.width('100%')
			.alignItems(VerticalAlign.Center)

			if (this.aiReply !== '') {
				Text(this.aiReply)
					.fontSize(this.fs(13))
					.lineHeight(19)
					.fontColor(this.textPrimary())
					.width('100%')
			}

			if (this.aiNavSection !== '') {
				Button({ type: ButtonType.Normal }) {
					Row({ space: 6 }) {
						Text($r('app.string.settings_ai_open_section'))
							.fontSize(this.fs(12.5))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.inkOn(this.accentColor()))
						Text(this.navEntryLabel(this.aiNavSection))
							.fontSize(this.fs(12.5))
							.fontWeight(FontWeight.Bold)
							.fontColor(this.inkOn(this.accentColor()))
						SymbolGlyph($r('sys.symbol.chevron_right'))
							.fontSize(this.fs(12))
							.fontColor([this.inkOn(this.accentColor())])
					}
					.alignItems(VerticalAlign.Center)
				}
				.width('100%')
				.height(36)
				.borderRadius(18)
				.backgroundColor(this.accentColor())
				.onClick((): void => {
					this.goTo(this.aiNavSection);
				})
			}
		}
		.width('100%')
	}

	@Builder
	aiOfflineOrErrorStateView() {
		Column({ space: 10 }) {
			Row({ space: 8 }) {
				Row() {
					SymbolGlyph(this.aiState === 'offline' ? $r('sys.symbol.wifi_router_fill') : $r('sys.symbol.info_circle_fill'))
						.fontSize(this.fs(14))
						.fontColor([this.aiState === 'offline' ? '#F59E0B' : this.dangerColor()])
				}
				.width(26)
				.height(26)
				.borderRadius(8)
				.backgroundColor(this.tintColor(this.aiState === 'offline' ? '#F59E0B' : '#EF4444', this.themeDark ? 0.22 : 0.14))
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)

				Text(this.aiState === 'offline'
					? $r('app.string.settings_ai_offline_title')
					: $r('app.string.settings_ai_error_title'))
					.fontSize(this.fs(13.5))
					.fontWeight(FontWeight.Bold)
					.fontColor(this.textPrimary())
					.layoutWeight(1)

				Button({ type: ButtonType.Normal }) {
					Row({ space: 4 }) {
						SymbolGlyph($r('sys.symbol.arrow_clockwise'))
							.fontSize(this.fs(12))
							.fontColor([this.textPrimary()])
						Text($r('app.string.settings_ai_retry'))
							.fontSize(this.fs(12))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.textPrimary())
					}
					.alignItems(VerticalAlign.Center)
				}
				.height(30)
				.padding({ left: 10, right: 10 })
				.borderRadius(15)
				.backgroundColor(this.chipBg())
				.onClick((): void => {
					this.settingsQuery = this.aiSubmittedQuery !== '' ? this.aiSubmittedQuery : this.settingsQuery;
					this.submitSettingsQueryToAgent();
				})
			}
			.width('100%')
			.alignItems(VerticalAlign.Center)

			Text(this.aiState === 'offline'
				? $r('app.string.settings_ai_offline_desc')
				: this.aiErrorDescResource())
				.fontSize(this.fs(12))
				.lineHeight(18)
				.fontColor(this.textSecondary())
				.width('100%')

			if (this.aiFallbackAvailable && this.offlineFallbackIntent() !== null) {
				Row({ space: 10 }) {
					Column({ space: 3 }) {
						Text($r('app.string.settings_ai_local_fallback_badge'))
							.fontSize(this.fs(10.5))
							.fontWeight(FontWeight.Bold)
							.fontColor(this.textSecondary())
							.padding({ left: 6, right: 6, top: 2, bottom: 2 })
							.borderRadius(999)
							.backgroundColor(this.chipBg())
						Text(this.locale.startsWith('zh')
							? this.offlineFallbackIntent()!.titleZh
							: this.offlineFallbackIntent()!.titleEn)
							.fontSize(this.fs(13))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.textPrimary())
							.maxLines(1)
					}
					.alignItems(HorizontalAlign.Start)
					.layoutWeight(1)

					Button({ type: ButtonType.Normal }) {
						Text($r('app.string.settings_ai_local_fallback_btn'))
							.fontSize(this.fs(12))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.textPrimary())
					}
					.height(32)
					.padding({ left: 12, right: 12 })
					.borderRadius(16)
					.backgroundColor(this.chipBg())
					.border({ width: 0.5, color: this.hairline() })
					.onClick((): void => {
						const fallback = this.offlineFallbackIntent();
						if (fallback !== null) {
							this.executeLocalSettingIntent(fallback);
						}
					})
				}
				.width('100%')
				.padding(10)
				.borderRadius(14)
				.backgroundColor(this.subtlePanelBg())
				.border({ width: 0.5, color: this.hairline() })
				.alignItems(VerticalAlign.Center)
			}
		}
		.width('100%')
	}

	@Builder
	aiSettingsAssistantCard() {
		Column({ space: 10 }) {
			Row({ space: 8 }) {
				Row() {
					SymbolGlyph($r('sys.symbol.wand_and_stars'))
						.fontSize(this.fs(14))
						.fontColor([this.inkOn(this.accentColor())])
				}
				.width(26)
				.height(26)
				.borderRadius(8)
				.backgroundColor(this.accentColor())
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)

				Text($r('app.string.settings_ai_title'))
					.fontSize(this.fs(13.5))
					.fontWeight(FontWeight.Bold)
					.fontColor(this.textPrimary())
					.layoutWeight(1)
					.maxLines(1)

				Row({ space: 4 }) {
					Text(this.searchModelDisplayLabel())
						.fontSize(this.fs(11))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.accentColor())
						.maxLines(1)
					SymbolGlyph(this.searchModelPickerOpen
						? $r('sys.symbol.chevron_up')
						: $r('sys.symbol.chevron_down'))
						.fontSize(this.fs(11))
						.fontColor([this.accentColor()])
				}
				.padding({ left: 8, right: 8, top: 4, bottom: 4 })
				.borderRadius(999)
				.backgroundColor(this.tint(this.themeDark ? 0.22 : 0.14))
				.onClick(() => {
					triggerHaptic('tick');
					this.getUIContext().animateTo({ duration: 200, curve: Curve.EaseInOut }, (): void => {
						this.searchModelPickerOpen = !this.searchModelPickerOpen;
					});
				})
			}
			.width('100%')
			.alignItems(VerticalAlign.Center)

			if (this.searchModelPickerOpen) {
				Column({ space: 8 }) {
					Flex({ wrap: FlexWrap.Wrap }) {
						ForEach(SEARCH_AGENT_MODEL_PRESETS, (preset: SearchAgentModelPreset) => {
							Row({ space: 4 }) {
								if (this.searchAgentModel === preset.id) {
									SymbolGlyph($r('sys.symbol.checkmark'))
										.fontSize(this.fs(11))
										.fontColor([this.inkOn(this.accentColor())])
								}
								Text(this.locale.startsWith('zh') ? preset.labelZh : preset.labelEn)
									.fontSize(this.fs(11.5))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.searchAgentModel === preset.id
										? this.inkOn(this.accentColor()) : this.textPrimary())
							}
							.padding({ left: 9, right: 9, top: 5, bottom: 5 })
							.margin({ right: 6, bottom: 6 })
							.borderRadius(999)
							.backgroundColor(this.searchAgentModel === preset.id ? this.accentColor() : this.chipBg())
							.onClick(() => this.selectSearchAgentModel(preset.id))
						}, (preset: SearchAgentModelPreset) => `ai_model_${preset.id}`)
					}
					.width('100%')

					Row({ space: 6 }) {
						TextInput({
							text: this.searchModelDraft,
							placeholder: $r('app.string.settings_ai_model_custom_hint'),
						})
							.height(34)
							.layoutWeight(1)
							.fontSize(this.fs(12))
							.fontColor(this.textPrimary())
							.placeholderColor(this.textSecondary())
							.backgroundColor(this.themeDark ? '#1FFFFFFF' : '#0D000000')
							.borderRadius(10)
							.padding({ left: 10, right: 10 })
							.onChange((val: string): void => {
								this.searchModelDraft = val;
							})
							.onSubmit(() => this.applyCustomSearchAgentModel())
						Button({ type: ButtonType.Normal }) {
							Text($r('app.string.settings_ai_model_save'))
								.fontSize(this.fs(11.5))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
						}
						.height(34)
						.padding({ left: 10, right: 10 })
						.borderRadius(10)
						.backgroundColor(this.chipBg())
						.onClick(() => this.applyCustomSearchAgentModel())
					}
					.width('100%')
				}
				.width('100%')
				.padding(10)
				.borderRadius(12)
				.backgroundColor(this.subtlePanelBg())
			}

			if (this.aiState === 'thinking') {
				this.aiThinkingStateView()
			} else if (this.aiState === 'proposal') {
				this.aiProposalStateView()
			} else if (this.aiState === 'answer' || this.aiState === 'navigate') {
				this.aiAnswerStateView()
			} else if (this.aiState === 'offline' || this.aiState === 'error') {
				this.aiOfflineOrErrorStateView()
			} else {
				Text($r('app.string.settings_ai_empty_hint'))
					.fontSize(this.fs(11.5))
					.lineHeight(17)
					.fontColor(this.textSecondary())
					.width('100%')
			}

			if (this.settingsQuery.trim() === '' && this.aiState === 'idle') {
				Flex({ wrap: FlexWrap.Wrap }) {
					ForEach(this.quickPromptChips(), (chip: string) => {
						Text(chip)
							.fontSize(this.fs(11.5))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.textPrimary())
							.padding({ left: 10, right: 10, top: 5, bottom: 5 })
							.margin({ right: 6, bottom: 6 })
							.borderRadius(999)
							.backgroundColor(this.chipBg())
							.hoverEffect(HoverEffect.Highlight)
							.onClick(() => {
								triggerHaptic('tick');
								this.settingsQuery = chip;
							})
					}, (chip: string): string => `ai_chip_${chip}`)
				}
				.width('100%')
			}
		}
		.width('100%')
		.padding(12)
		.borderRadius(18)
		.backgroundColor(this.cardBg())
		.border({ width: 0.75, color: this.aiState === 'offline' || this.aiState === 'error' ? this.hairline() : this.tint(0.36) })
		.animation({ duration: 260, curve: Curve.EaseInOut })
	}

	/** Standalone Search Helper Model card surfaced inside Appearance/General & Voice subpages. */
	@Builder
	searchAgentModelCard() {
		Column({ space: 12 }) {
			Row({ space: 10 }) {
				Row() {
					SymbolGlyph($r('sys.symbol.wand_and_stars'))
						.fontSize(this.fs(18))
						.fontColor([Color.White])
				}
				.width(36)
				.height(36)
				.borderRadius(10)
				.backgroundColor(this.accentColor())
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)

				Column({ space: 2 }) {
					Text($r('app.string.settings_ai_model_title'))
						.fontSize(this.fs(15))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.textPrimary())
					Text($r('app.string.settings_ai_model_sub'))
						.fontSize(this.fs(12))
						.fontColor(this.textSecondary())
				}
				.alignItems(HorizontalAlign.Start)
				.layoutWeight(1)

				Text(this.searchModelDisplayLabel())
					.fontSize(this.fs(11.5))
					.fontWeight(FontWeight.Medium)
					.fontColor(this.accentColor())
					.padding({ left: 8, right: 8, top: 3, bottom: 3 })
					.borderRadius(999)
					.backgroundColor(this.tint(this.themeDark ? 0.20 : 0.14))
			}
			.width('100%')
			.alignItems(VerticalAlign.Center)

			Flex({ wrap: FlexWrap.Wrap }) {
				ForEach(SEARCH_AGENT_MODEL_PRESETS, (preset: SearchAgentModelPreset) => {
					Row({ space: 5 }) {
						if (this.searchAgentModel === preset.id) {
							SymbolGlyph($r('sys.symbol.checkmark'))
								.fontSize(this.fs(12))
								.fontColor([this.inkOn(this.accentColor())])
						}
						Text(this.locale.startsWith('zh') ? preset.labelZh : preset.labelEn)
							.fontSize(this.fs(12.5))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.searchAgentModel === preset.id
								? this.inkOn(this.accentColor()) : this.textPrimary())
					}
					.padding({ left: 10, right: 10, top: 6, bottom: 6 })
					.margin({ right: 8, bottom: 8 })
					.borderRadius(999)
					.backgroundColor(this.searchAgentModel === preset.id ? this.accentColor() : this.chipBg())
					.onClick(() => this.selectSearchAgentModel(preset.id))
				}, (preset: SearchAgentModelPreset) => `card_model_${preset.id}`)
			}
			.width('100%')

			Row({ space: 8 }) {
				TextInput({
					text: this.searchModelDraft,
					placeholder: $r('app.string.settings_ai_model_custom_hint'),
				})
					.height(40)
					.layoutWeight(1)
					.fontSize(this.fs(13))
					.fontColor(this.textPrimary())
					.placeholderColor(this.textSecondary())
					.backgroundColor(this.themeDark ? '#1FFFFFFF' : '#0D000000')
					.borderRadius(12)
					.padding({ left: 12, right: 12 })
					.onChange((val: string): void => {
						this.searchModelDraft = val;
					})
					.onSubmit(() => this.applyCustomSearchAgentModel())

				Button({ type: ButtonType.Normal }) {
					Text($r('app.string.settings_ai_model_save'))
						.fontSize(this.fs(13))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.textPrimary())
				}
				.height(40)
				.padding({ left: 14, right: 14 })
				.borderRadius(12)
				.backgroundColor(this.chipBg())
				.onClick(() => this.applyCustomSearchAgentModel())
			}
			.width('100%')
		}
		.width('100%')
		.padding(16)
		.borderRadius(22)
		.clip(true)
		.backgroundColor(this.cardBg())
		.border({ width: 0.5, color: this.hairline() })
		.systemMaterial(this.surfaceMaterial())
		.animation({ duration: 260, curve: Curve.EaseInOut })
	}

	@Builder
	sectionCategoryHeader(title: Resource) {
		Text(title)
			.fontSize(this.fs(11.5))
			.fontWeight(FontWeight.Bold)
			.fontColor(this.textSecondary())
			.letterSpacing(0.4)
			.width('100%')
			.padding({ left: 12, right: 12, top: 10, bottom: 4 })
	}

	@Builder
	categoryNavEntry(entryId: string) {
		if (entryId === 'workbench') {
			this.workbenchNavRow('workbench')
		} else {
			this.navRow(this.navEntryLabel(entryId), this.navEntrySub(entryId), entryId)
		}
	}

	@Builder
	sectionList() {
		Scroll() {
			Column({ space: 14 }) {
				// Group 1: 应用与体验 (Language folded into Appearance & Language)
				Column({ space: 4 }) {
					this.sectionCategoryHeader($r('app.string.settings_cat_experience'))
					Column() {
						this.navRow($r('app.string.settings_appearance'), $r('app.string.settings_appearance_sub'), 'appearance')
						Divider().color(this.hairline()).margin({ left: 56, right: 12 })
						this.navRow($r('app.string.settings_notifications'), $r('app.string.settings_notifications_sub'), 'notifications')
						Divider().color(this.hairline()).margin({ left: 56, right: 12 })
						this.navRow($r('app.string.settings_voice'), $r('app.string.settings_voice_sub'), 'voice')
					}
					.width('100%')
					.borderRadius(20)
					.clip(true)
					.backgroundColor(this.cardBg())
					.border({ width: 0.5, color: this.hairline() })
					.systemMaterial(this.surfaceMaterial())
					.animation({ duration: 260, curve: Curve.EaseInOut })
				}
				.width('100%')

				// Group 2 (Wave-15): 模型与用量 (`providers.*` / `models.*` / `usage.*` daemon RPCs)
				Column({ space: 4 }) {
					this.sectionCategoryHeader($r('app.string.settings_cat_models_usage'))
					Column() {
						this.navRow($r('app.string.settings_providers'), $r('app.string.settings_providers_sub'), 'providers')
						Divider().color(this.hairline()).margin({ left: 56, right: 12 })
						this.navRow($r('app.string.settings_models'), $r('app.string.settings_models_sub'), 'models')
						Divider().color(this.hairline()).margin({ left: 56, right: 12 })
						this.navRow($r('app.string.settings_usage'), $r('app.string.settings_usage_sub'), 'usage')
					}
					.width('100%')
					.borderRadius(20)
					.clip(true)
					.backgroundColor(this.cardBg())
					.border({ width: 0.5, color: this.hairline() })
					.systemMaterial(this.surfaceMaterial())
					.animation({ duration: 260, curve: Curve.EaseInOut })
				}
				.width('100%')

				// Group 2: 工作台与连接
				Column({ space: 4 }) {
					this.sectionCategoryHeader($r('app.string.settings_cat_workspace'))
					Column() {
						this.workbenchNavRow('workbench')
						Divider().color(this.hairline()).margin({ left: 56, right: 12 })
						this.navRow($r('app.string.settings_computers'), $r('app.string.settings_computers_sub'), 'computers')
					}
					.width('100%')
					.borderRadius(20)
					.clip(true)
					.backgroundColor(this.cardBg())
					.border({ width: 0.5, color: this.hairline() })
					.systemMaterial(this.surfaceMaterial())
					.animation({ duration: 260, curve: Curve.EaseInOut })
				}
				.width('100%')

				// Group 3: 系统与支持
				Column({ space: 4 }) {
					this.sectionCategoryHeader($r('app.string.settings_cat_system'))
					Column() {
						this.navRow($r('app.string.settings_storage'), $r('app.string.settings_storage_sub'), 'storage')
						Divider().color(this.hairline()).margin({ left: 56, right: 12 })
						this.navRow($r('app.string.settings_diagnostics'), $r('app.string.settings_copy_diagnostics'), 'diagnostics')
						Divider().color(this.hairline()).margin({ left: 56, right: 12 })
						this.navRow($r('app.string.settings_about'), $r('app.string.settings_version'), 'about')
					}
					.width('100%')
					.borderRadius(20)
					.clip(true)
					.backgroundColor(this.cardBg())
					.border({ width: 0.5, color: this.hairline() })
					.systemMaterial(this.surfaceMaterial())
					.animation({ duration: 260, curve: Curve.EaseInOut })
				}
				.width('100%')
			}
			.width('100%')
			.padding({ left: 12, right: 12, top: 4, bottom: this.contentBottom() })
		}
		.layoutWeight(1)
		.scrollBar(BarState.Off)
		.fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(56) })
		.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
		.align(Alignment.Top)
	}

	private copyDiagnostics(): void {
		const payload: DiagnosticsPayload = {
			app: 'MusePi',
			version: this.version,
			api: `${deviceInfo.sdkApiVersion}`,
			device: `${deviceInfo.productModel}`,
			deviceType: `${deviceInfo.deviceType}`,
			theme: this.theme,
			accent: this.accent,
			fontScale: this.fontScale,
			locale: this.locale,
			tabBarMaterial: this.material,
			wide: this.wide ? 'true' : 'false',
			localRuntime: this.localStatusSummary(),
		};
		try {
			const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, JSON.stringify(payload, null, 2));
			pasteboard.getSystemPasteboard().setDataSync(data);
			triggerHaptic('confirm');
			this.diagCopied = true;
			this.getUIContext().getPromptAction().showToast({ message: $r('app.string.settings_copied'), duration: 1500 });
			setTimeout(() => {
				this.diagCopied = false;
			}, 1800);
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'copy diagnostics failed: %{public}s', JSON.stringify(e));
		}
	}

	@Builder
	hubPage() {
		Scroll() {
			Column({ space: 18 }) {
				this.settingsSearchBar()

				if (this.settingsQuery.trim() !== '' && this.aiState !== 'idle') {
					this.aiSettingsAssistantCard()
				}

				if (this.settingsQuery.trim() === '') {
					Column() {
						this.section($r('app.string.settings_cat_experience'))
						Column() {
							this.navRow($r('app.string.settings_appearance'), $r('app.string.settings_appearance_sub'), 'appearance')
							Divider().color(this.hairline()).margin({ left: 60, right: 14 })
							this.navRow($r('app.string.settings_notifications'), $r('app.string.settings_notifications_sub'), 'notifications')
							Divider().color(this.hairline()).margin({ left: 60, right: 14 })
							this.navRow($r('app.string.settings_voice'), $r('app.string.settings_voice_sub'), 'voice')
						}
						.width('100%')
						.borderRadius(22)
						.clip(true)
						.backgroundColor(this.cardBg())
						.border({ width: 0.5, color: this.hairline() })
						.systemMaterial(this.surfaceMaterial())
					}
					.width('100%')

					Column() {
						this.section($r('app.string.settings_cat_models_usage'))
						Column() {
							this.navRow($r('app.string.settings_providers'), $r('app.string.settings_providers_sub'), 'providers')
							Divider().color(this.hairline()).margin({ left: 60, right: 14 })
							this.navRow($r('app.string.settings_models'), $r('app.string.settings_models_sub'), 'models')
							Divider().color(this.hairline()).margin({ left: 60, right: 14 })
							this.navRow($r('app.string.settings_usage'), $r('app.string.settings_usage_sub'), 'usage')
						}
						.width('100%')
						.borderRadius(22)
						.clip(true)
						.backgroundColor(this.cardBg())
						.border({ width: 0.5, color: this.hairline() })
						.systemMaterial(this.surfaceMaterial())
					}
					.width('100%')

					Column() {
						this.section($r('app.string.settings_cat_workspace'))
						Column() {
							this.workbenchNavRow('workbench')
							Divider().color(this.hairline()).margin({ left: 60, right: 14 })
							this.navRow($r('app.string.settings_computers'), $r('app.string.settings_computers_sub'), 'computers')
						}
						.width('100%')
						.borderRadius(22)
						.clip(true)
						.backgroundColor(this.cardBg())
						.border({ width: 0.5, color: this.hairline() })
						.systemMaterial(this.surfaceMaterial())
					}
					.width('100%')

					Column() {
						this.section($r('app.string.settings_cat_system'))
						Column() {
							this.navRow($r('app.string.settings_storage'), $r('app.string.settings_storage_sub'), 'storage')
							Divider().color(this.hairline()).margin({ left: 60, right: 14 })
							this.navRow($r('app.string.settings_diagnostics'), $r('app.string.settings_copy_diagnostics'), 'diagnostics')
							Divider().color(this.hairline()).margin({ left: 60, right: 14 })
							this.navRow($r('app.string.settings_about'), $r('app.string.settings_version'), 'about')
						}
						.width('100%')
						.borderRadius(22)
						.clip(true)
						.backgroundColor(this.cardBg())
						.border({ width: 0.5, color: this.hairline() })
						.systemMaterial(this.surfaceMaterial())
					}
					.width('100%')
				} else if (this.filteredSearchEntries().length === 0) {
					Text($r('app.string.settings_search_empty'))
						.fontSize(this.fs(13))
						.fontColor(this.textSecondary())
						.textAlign(TextAlign.Center)
						.width('100%')
						.padding({ top: 20, bottom: 20 })
				} else {
					if (settingsEntriesForCategory(this.filteredSearchEntries(), 'experience').length > 0) {
						Column() {
							this.section($r('app.string.settings_cat_experience'))
							Column() {
								ForEach(
									settingsEntriesForCategory(this.filteredSearchEntries(), 'experience'),
									(entry: SettingsSearchEntry, idx: number) => {
										Column() {
											if (idx > 0) {
												Divider().color(this.hairline()).margin({ left: 60, right: 14 })
											}
											this.categoryNavEntry(entry.id)
										}
										.width('100%')
									},
									(entry: SettingsSearchEntry): string => `hub_exp_${entry.id}`,
								)
							}
							.width('100%')
							.borderRadius(22)
							.clip(true)
							.backgroundColor(this.cardBg())
							.border({ width: 0.5, color: this.hairline() })
							.systemMaterial(this.surfaceMaterial())
						}
						.width('100%')
					}
					if (settingsEntriesForCategory(this.filteredSearchEntries(), 'models_usage').length > 0) {
						Column() {
							this.section($r('app.string.settings_cat_models_usage'))
							Column() {
								ForEach(
									settingsEntriesForCategory(this.filteredSearchEntries(), 'models_usage'),
									(entry: SettingsSearchEntry, idx: number) => {
										Column() {
											if (idx > 0) {
												Divider().color(this.hairline()).margin({ left: 60, right: 14 })
											}
											this.categoryNavEntry(entry.id)
										}
										.width('100%')
									},
									(entry: SettingsSearchEntry): string => `hub_mu_${entry.id}`,
								)
							}
							.width('100%')
							.borderRadius(22)
							.clip(true)
							.backgroundColor(this.cardBg())
							.border({ width: 0.5, color: this.hairline() })
							.systemMaterial(this.surfaceMaterial())
						}
						.width('100%')
					}
					if (settingsEntriesForCategory(this.filteredSearchEntries(), 'workspace').length > 0) {
						Column() {
							this.section($r('app.string.settings_cat_workspace'))
							Column() {
								ForEach(
									settingsEntriesForCategory(this.filteredSearchEntries(), 'workspace'),
									(entry: SettingsSearchEntry, idx: number) => {
										Column() {
											if (idx > 0) {
												Divider().color(this.hairline()).margin({ left: 60, right: 14 })
											}
											this.categoryNavEntry(entry.id)
										}
										.width('100%')
									},
									(entry: SettingsSearchEntry): string => `hub_ws_${entry.id}`,
								)
							}
							.width('100%')
							.borderRadius(22)
							.clip(true)
							.backgroundColor(this.cardBg())
							.border({ width: 0.5, color: this.hairline() })
							.systemMaterial(this.surfaceMaterial())
						}
						.width('100%')
					}
					if (settingsEntriesForCategory(this.filteredSearchEntries(), 'system').length > 0) {
						Column() {
							this.section($r('app.string.settings_cat_system'))
							Column() {
								ForEach(
									settingsEntriesForCategory(this.filteredSearchEntries(), 'system'),
									(entry: SettingsSearchEntry, idx: number) => {
										Column() {
											if (idx > 0) {
												Divider().color(this.hairline()).margin({ left: 60, right: 14 })
											}
											this.categoryNavEntry(entry.id)
										}
										.width('100%')
									},
									(entry: SettingsSearchEntry): string => `hub_sys_${entry.id}`,
								)
							}
							.width('100%')
							.borderRadius(22)
							.clip(true)
							.backgroundColor(this.cardBg())
							.border({ width: 0.5, color: this.hairline() })
							.systemMaterial(this.surfaceMaterial())
						}
						.width('100%')
					}
				}

				Blank().height(this.contentBottom())
			}
			.padding({ left: 16, right: 16, top: this.contentTop() })
		}
		.height('100%')
		.scrollBar(BarState.Off)
		.fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(72) })
		.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
		.align(Alignment.Top)
		.transition(TransitionEffect.OPACITY
			.combine(TransitionEffect.translate({ x: 28 }))
			.animation({ duration: 240, curve: Curve.FastOutSlowIn }))
	}

	private sessionsValue(): ResourceStr {
		return this.sessionCount > 0
			? $r('app.string.settings_sessions_count', this.sessionCount)
			: $r('app.string.settings_not_connected');
	}

	private themeValue(): ResourceStr {
		if (this.theme === 'light') {
			return $r('app.string.theme_light');
		}
		if (this.theme === 'dark') {
			return $r('app.string.theme_dark');
		}
		return $r('app.string.theme_system');
	}

	private localeValue(): ResourceStr {
		return this.locale.startsWith('zh') ? $r('app.string.language_zh_native') : $r('app.string.language_en');
	}

	private notificationsValue(): ResourceStr {
		if (!this.notificationsOn) {
			return $r('app.string.notify_state_off');
		}
		return this.notifyDnd ? $r('app.string.notify_state_dnd') : $r('app.string.notify_state_on');
	}

	private voiceValue(): ResourceStr {
		if (this.voiceStyle === 'concise') {
			return $r('app.string.voice_style_concise');
		}
		if (this.voiceStyle === 'warm') {
			return $r('app.string.voice_style_warm');
		}
		return $r('app.string.voice_style_default');
	}

	@Builder
	detailBody() {
		if (this.page === 'search') {
			this.searchPage()
		} else if (this.page === 'appearance' || this.page === 'tabbar' || this.page === 'language') {
			this.appearancePage()
		} else if (this.page === 'notifications') {
			this.notificationsPage()
		} else if (this.page === 'voice') {
			this.voicePage()
		} else if (this.page === 'providers' || this.page === 'models' || this.page === 'usage') {
			MuseModelsUsage({
				mode: this.page,
				themeDark: this.themeDark,
				themePalette: this.themePalette,
				accentHex: this.accentColor(),
				fontScale: this.fontScale,
				fontFollowSystem: this.fontFollowSystem,
				systemFontScale: this.systemFontScale,
				locale: this.locale,
				materialTier: this.material,
				wide: this.wide,
				topReserve: this.contentTop(),
				bottomReserve: this.contentBottom(),
				localRunning: this.localIsRunning(),
				localWsUrl: this.localResult !== null ? buildLocalLinuxWsUrl(this.localResult) : '',
				currentHostLabel: this.currentHostLabel,
				savedHostsJson: this.savedHostsJson,
				sessionCount: this.sessionCount,
				onGoWorkbench: (): void => this.goTo('workbench'),
				onGoConnect: (): void => this.onGoConnect(),
				onSummaryChange: (providerBadge: string, modelBadge: string, usageBadge: string): void => {
					this.providersBadge = providerBadge;
					this.defaultModelBadge = modelBadge;
					this.usageBadge = usageBadge;
				},
			})
		} else if (this.page === 'workbench') {
			this.workbenchPage()
		} else if (this.page === 'computers') {
			this.computersPage()
		} else if (this.page === 'diagnostics') {
			this.diagnosticsPage()
		} else if (this.page === 'about') {
			this.aboutPage()
		} else if (this.page === 'storage') {
			this.storagePage()
		} else {
			this.appearancePage()
		}
	}

	build() {
		Stack({ alignContent: Alignment.TopStart }) {
			Column() {
				if (this.wide) {
					Stack({ alignContent: Alignment.TopStart }) {
						Row() {
							Column() {
								this.header()
								this.sectionList()
							}
							.width(this.listW())
							.height('100%')
							.border({ width: { right: 0.5 }, color: this.hairline() })

							Column() {
								Row() {
									Text(this.pageTitle())
										.fontSize(22)
										.fontWeight(FontWeight.Bold)
										.fontColor(this.textPrimary())
										.layoutWeight(1)
								}
								.width('100%')
								.height(64)
								.padding({ left: 20, right: 20 + this.titleButtonsReserve })
								.alignItems(VerticalAlign.Center)
								this.detailBody()
							}
							.layoutWeight(1)
							.height('100%')
						}
						.width('100%')
						.height('100%')

						Column() {
							Row()
								.width(3)
								.height(this.paneDragging ? 44 : 26)
								.borderRadius(2)
								.backgroundColor(this.paneDragging
									? this.accentColor()
									: this.hairline())
								.animation({ duration: 180, curve: Curve.FastOutSlowIn })
						}
						.width(22)
						.height('100%')
						.justifyContent(FlexAlign.Center)
						.alignItems(HorizontalAlign.Center)
						.position({ x: this.listW() - 11, y: 0 })
						.backgroundColor(Color.Transparent)
						.hoverEffect(HoverEffect.Highlight)
						.accessibilityText($r('app.string.settings_pane_width'))
						.gesture(
							GestureGroup(GestureMode.Exclusive,
								PanGesture({ direction: PanDirection.Horizontal, distance: 1 })
									.onActionStart(() => {
										this.paneDragging = true;
										this.paneDragFrom = this.listW();
									})
									.onActionUpdate((event: GestureEvent) => this.onPaneDrag(event.offsetX))
									.onActionEnd(() => {
										this.paneDragging = false;
										this.commitPaneW();
									})
									.onActionCancel(() => {
										this.paneDragging = false;
									}),
								TapGesture({ count: 2 }).onAction(() => {
									this.paneW = 0;
									this.commitPaneW();
								}),
							),
						)
					}
					.width('100%')
					.layoutWeight(1)
					.height('100%')
				} else {
					this.titleBar()
				}
			}
			.width('100%')
			.height('100%')
			.padding({ top: this.insetTop })
			.linearGradient({ angle: 180, colors: this.pageBgGradient() })
			.animation({ duration: 260, curve: Curve.EaseInOut })

			if (this.themeFadeOpacity > 0.001) {
				Row()
					.width('100%')
					.height('100%')
					.backgroundColor(this.themeFadeColor)
					.opacity(this.themeFadeOpacity)
					.hitTestBehavior(HitTestMode.None)
			}
		}
		.width('100%')
		.height('100%')
		.transition(TransitionEffect.OPACITY.combine(TransitionEffect.translate({ x: 16 })))
	}
}
