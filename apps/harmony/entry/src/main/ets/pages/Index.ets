import { webview } from '@kit.ArkWeb';
import { fileIo as fs, picker } from '@kit.CoreFileKit';
import {
	CapsuleSegmentButtonV2,
	ColorMetrics,
	LengthMetrics,
	SegmentButtonV2ItemOptions,
	SegmentButtonV2Items,
	SymbolGlyphModifier,
	display,
	promptAction,
	uiMaterial,
	window,
} from '@kit.ArkUI';
import { HdsSceneController, HdsSceneType, HdsVisualComponent } from '@kit.UIDesignKit';
import { notificationManager } from '@kit.NotificationKit';
import { abilityAccessCtrl, bundleManager, common, ConfigurationConstant, Permissions, wantAgent, WantAgent } from '@kit.AbilityKit';
import { accessibility } from '@kit.AccessibilityKit';
import { BusinessError, pasteboard } from '@kit.BasicServicesKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { KeyCode } from '@kit.InputKit';
import { vibrator } from '@kit.SensorServiceKit';
import { liveViewManager } from '@kit.LiveViewKit';
import { scanBarcode, scanCore } from '@kit.ScanKit';
import BuildProfile from 'BuildProfile';
import {
	ChromeLayout,
	CreaseRect,
	DesktopCapability,
	Insets,
	WindowMetrics,
	clampPaneWidth,
	desktopCapabilityOf,
	isFreeformWindowStatus,
	listPaneWidthOf,
	metricsOf,
	parseCrease,
	parseInsets,
} from '../common/window-model';
import { PREF_KEYS, PrefsStore } from '../common/prefs';
import {
	HarmonyThemeSurfacePalette,
	THEME_PALETTE_PREF_KEY,
	activeThemePalette,
	isSameThemePalette,
	isValidThemeHex,
	parseThemeSurfacePalette,
	shiftThemeHex,
	themeHexWithAlpha,
} from '../common/theme-palette';
import { effectiveFontScaleStep, fontScaleStepOf, scaledFontSize } from '../common/font-scale';
import { authenticateUser, isSystemAuthAvailable } from '../common/user-auth';
import { inkOn } from '../common/contrast';
import { deleteCredential, getCredential, putCredential } from '../common/credential-store';
import { DAEMON_DIRECT_CRED_KEY, resolveDaemonTargetFromDirectLink } from '../common/daemon-client';
import {
	LanDiscoveryScanner,
	NearbyLanHost,
	formatLanHostEndpoint,
	pruneStaleLanHosts,
	upsertLanHost,
} from '../common/lan-discovery';
import {
	LocalLinuxProbeResult,
	buildLocalLinuxWsUrl,
	getBuiltinVmInfo,
	probeLocalLinuxDaemon,
	readBuiltinVmDaemonToken,
	readSavedLocalLinuxPort,
} from '../common/local-runtime';
import {
	PairError,
	PairPushPendingInfo,
	PairPushSession,
	normalizePairHost,
	resolvePairCode,
	startPushPairRequest,
} from '../common/pair-code';
import { WebBridgeController } from '../common/web-bridge-controller';
import { WindowState, windowState } from '../common/window-state';
import {
	drainShareQueue,
	enqueueApprovalJson,
	parseApprovalDeepLink,
	shiftApprovalJson,
} from '../common/share-inbox';
import { triggerHaptic } from '../common/haptics';
import { motionSpatialDefault, motionSpatialFast, motionSpatialRelease, motionSpatialSlow } from '../common/motion-tokens';
import { applyAppLanguage } from '../common/locale';
import { MuseSpeechEngine, MuseSpeechRecognizer, SpeechRecognizerSnapshot } from '../common/speech-engine';
import { imageSrService } from '../common/image-sr';
import { publishCardData } from '../form/EntryFormAbility';
import { MuseSettings, animateSettingsPush } from '../components/MuseSettings';
import { MuseOnboarding } from '../components/MuseOnboarding';

/**
 * MusePi WebView shell — loads the client-core mobile bundle from rawfile and
 * exposes the `harmonyNative` javaScriptProxy bridge (same surface the page
 * expects; see packages/client-core/src/lib/capacitor.ts).
 *
 * Bridge contract (all methods synchronous, JSON-string returns):
 * - getSystemBars(): '{"top":<vp>,"bottom":<vp>,"left":<vp>,"right":<vp>}'
 * - getColorMode(): '"dark"' | '"light"' — authoritative OS colour mode
 * - setThemeColor(dark) — page scheme → window background + system bar icons
 * - setThemePalette(json) — surface palette (dark/bg/sidebar/card/fg/muted/accent/border)
 * - getBadge(): '{"count":<n>}' — launcher badge number
 * - setBadgeCount(n) / clearBadge() — badge updates
 * - consumeDeepLink(): pending `musepi://` URI or '' (drained once)
 * - setBackDepth(n) — page's back-layer depth, mirrored for `onBackPress`
 * - getChromeLayout(): '"bottom"' | '"rail"'
 * - getWindowForm(): '{"width":"md","height":"flat","fold":"expanded","rail":84}'
 *
 * Native → page pushes (via runJavaScript):
 * - window.__harmonyDeepLink("<uri>")  — warm-start deep links
 * - window.__harmonyKeyboard(<vp>)     — IME height changes
 * - window.__harmonyColorMode("<mode>")— system light/dark flips
 * - window.__harmonyChrome(layout, railWidth, bottomReserve)
 * - window.__harmonyWindow(formJson)   — breakpoint / fold form changes
 *
 * Window state (insets, IME height, colour mode, size, fold form) is published
 * by EntryAbility into AppStorage: all of them are window/config events, and
 * this bridge must answer synchronously, so the page mirrors the last value
 * instead of querying.
 *
 * Back key: `onBackPress()` below walks the native settings stack, then the
 * IME, then the page's layer stack (`window.__harmonyBack()`), then falls
 * through to the system.
 */
/**
 * Live View scenario id. HarmonyOS only renders a Live View whose `event`
 * matches a scenario approved in AppGallery Connect, so this is a placeholder
 * MusePi would register; an unapproved value just resolves to "disabled".
 */
const MUSEPI_LIVE_VIEW_EVENT: string = 'MUSEPI_AGENT_SESSION';

/** Bar content height, per the HarmonyOS floating tab bar spec. */
const BAR_HEIGHT: number = 56;
/**
 * Tab-switch beat.
 *
 * HarmonyOS destination changes are short and eased, not instant: the platform's
 * own transitions run 200–300 ms on `FastOutSlowIn`. This is the shell's half of
 * that beat (the page's own scene animation runs in the WebView, on the same
 * duration so the two cannot disagree).
 */
const TAB_SWITCH_MS: number = 240;
/** Breathing room above the bar and between the bar and the gesture area. */
const BAR_GAP: number = 8;
/** Launcher-bar height (`BAR_HEIGHT`) plus both gaps — never the raw bar. */
const BAR_BLOCK: number = BAR_HEIGHT + BAR_GAP * 2;
/** Rail row rhythm; 72vp keeps a 44vp-plus touch target with label. */
const RAIL_ROW_MIN: number = 64;
/**
 * Side-rail width (`lg` and up): icon over a two-character label, capsule
 * inset 8vp each side. Sized from a reference capture (≈80vp column, ≈21vp
 * icons, ≈12vp labels, selected fill a light warm tint) — the wide enough
 * answer for the widest label here (连接/会话/设置 at 11vp).
 */
const SIDE_RAIL_WIDTH: number = 80;
/** Hit strip for the session-column divider (the visible grip is 3vp). */
const PANE_HANDLE: number = 14;
/** Largest single file the attach push carries (base64 inflates ~4/3). */
const ATTACH_MAX_BYTES: number = 20 * 1024 * 1024;

/**
 * One row of the native session sheet. Every string arrives already localized
 * by the page (title, shortened path, message count, relative time), so the
 * sheet renders text and reports the chosen id — it owns no session state and
 * no translations.
 */
interface HarmonySessionRow {
	id: string;
	title: string;
	cwd: string;
	meta: string;
	when: string;
	current: boolean;
	working: boolean;
	/** Which lane the row belongs to: "bot" or absent for an ordinary project
	 *  session. Optional because an older host omits it, and a row predating
	 *  the lanes is a project session by definition. */
	lane?: string;
	/** Owning bot/group id for lane rows (delete names the identity, not the
	 *  session). Empty/absent on project rows and older payloads. */
	ownerId?: string;
	/** True for session-less identity rows built shell-side: picking one
	 *  opens the identity (bot.open/group.open), never a session id. */
	orphan?: boolean;
	/** Optional avatar slug / persona hint pushed from HeaderBar. */
	avatar?: string;
	/** Optional hex accent tint (e.g. `#8B5CF6`) pushed from HeaderBar. */
	color?: string;
	/** Optional safe photo URL (`data:image/...`, `file://`, `resource://`). */
	photoUrl?: string;
	/** Optional host/device label owning this session (for Device Filter Pill). */
	hostLabel?: string;
	/** Optional display name of owning bot or group (used as primary title in bot/group rows). */
	ownerName?: string;
	/** Optional pinned flag pushed by host or mirrored from shell prefs. */
	pinned?: boolean;
	/** Host-authoritative unread / failed flags pushed from `sessionStatus.list`. */
	unread?: boolean;
	failed?: boolean;
	/** Epoch ms of last activity (for Today / Yesterday / This week / Earlier grouping). */
	updatedAt?: number;
}

const HARMONY_WORKBENCH_AVATAR_HEX: string = '#D9A441';
const HARMONY_BOT_AVATAR_PALETTE: string[] = [
	'#8B5CF6',
	'#14B8A6',
	'#F97316',
	'#6366F1',
	'#EC4899',
	'#10B981',
];
const HARMONY_LANE_FILTERS: string[] = ['all', 'workbench', 'bot'];

function buildSessionLaneItems(labels: Resource[]): SegmentButtonV2Items {
	const items: SegmentButtonV2ItemOptions[] = [];
	for (const label of labels) {
		items.push({ text: label });
	}
	return new SegmentButtonV2Items(items);
}

function isSafeAvatarPhotoUrl(url?: string): boolean {
	if (url === undefined) {
		return false;
	}
	const trimmed = url.trim();
	if (trimmed === '') {
		return false;
	}
	return trimmed.startsWith('data:image/') ||
		trimmed.startsWith('file://') ||
		trimmed.startsWith('resource://');
}

function normalizeAvatarHexColor(raw?: string): string {
	if (raw === undefined) {
		return '';
	}
	const trimmed = raw.trim();
	if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
		return trimmed.toUpperCase();
	}
	if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
		const r = trimmed.charAt(1);
		const g = trimmed.charAt(2);
		const b = trimmed.charAt(3);
		return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
	}
	return '';
}

function hashAvatarSeed(seed: string): number {
	let hash = 5381;
	for (let i = 0; i < seed.length; i++) {
		hash = ((hash * 33) + seed.charCodeAt(i)) % 2147483647;
	}
	return hash < 0 ? -hash : hash;
}

function resolveAvatarAccentHex(row: HarmonySessionRow): string {
	const explicit = normalizeAvatarHexColor(row.color);
	if (explicit !== '') {
		return explicit;
	}
	if (row.lane === 'bot' || row.lane === 'group') {
		const seed = (row.ownerId !== undefined && row.ownerId !== '') ? row.ownerId : (row.id !== '' ? row.id : row.title);
		const idx = hashAvatarSeed(seed) % HARMONY_BOT_AVATAR_PALETTE.length;
		return HARMONY_BOT_AVATAR_PALETTE[idx] ?? '#8B5CF6';
	}
	return HARMONY_WORKBENCH_AVATAR_HEX;
}

function applyHexAlpha(hex: string, alpha: number): string {
	const normalized = normalizeAvatarHexColor(hex);
	const rgb = (normalized !== '' ? normalized : HARMONY_WORKBENCH_AVATAR_HEX).slice(1);
	const value = Math.round(Math.min(1, Math.max(0, alpha)) * 255);
	const aa = value.toString(16).padStart(2, '0');
	return `#${aa}${rgb}`;
}

function resolveAvatarSymbolKey(row: HarmonySessionRow): string {
	const hint = (row.avatar ?? '').toLowerCase();
	if (row.lane === 'group') {
		return 'person_2_fill';
	}
	if (row.lane === 'bot') {
		if (hint.includes('spark') || hint.includes('star') || hint.includes('magic') || hint.includes('muse')) {
			return 'wand_and_stars';
		}
		if (hint.includes('bot') || hint.includes('robot') || hint.includes('mech') || hint.includes('code')) {
			return 'robot';
		}
		if (hint.includes('person') || hint.includes('face') || hint.includes('human')) {
			return 'person_crop_circle_fill';
		}
		const seed = (row.ownerId !== undefined && row.ownerId !== '') ? row.ownerId : (row.id !== '' ? row.id : row.title);
		const symbols: string[] = ['person_crop_circle_fill', 'wand_and_stars', 'robot'];
		return symbols[hashAvatarSeed(seed) % symbols.length] ?? 'person_crop_circle_fill';
	}
	if (hint.includes('tool') || hint.includes('wrench') || hint.includes('build')) {
		return 'wrench_and_screwdriver_fill';
	}
	return 'pc_fill';
}

function matchesLaneFilter(lane: string | undefined, filter: string): boolean {
	if (filter === 'workbench') {
		return lane !== 'bot' && lane !== 'group';
	}
	if (filter === 'bot') {
		return lane === 'bot' || lane === 'group';
	}
	return true;
}

/** One destination in the side rail shown on tablet / unfolded / landscape. */
interface MuseSideTab {
	index: number;
	idleSymbol: Resource;
	activeSymbol: Resource;
	label: Resource;
}

/** Parse a JSON-encoded string array of pinned/forgotten IDs safely. */
function parseIdListPref(raw: string): string[] {
	if (raw.trim() === '') {
		return [];
	}
	try {
		const parsed = JSON.parse(raw) as string[];
		if (!Array.isArray(parsed)) {
			return [];
		}
		const out: string[] = [];
		for (const item of parsed) {
			if (typeof item === 'string' && item !== '' && out.indexOf(item) < 0) {
				out.push(item);
			}
		}
		return out;
	} catch (_e) {
		return [];
	}
}

/** Toggle an ID in an immutable string array (prepends when adding). */
function toggleIdInList(list: string[], id: string): string[] {
	if (id === '') {
		return list;
	}
	const exists = list.indexOf(id) >= 0;
	if (exists) {
		return list.filter((item: string): boolean => item !== id);
	}
	return [id, ...list];
}

/** Parse a JSON-encoded string->string alias dictionary safely. */
function parseAliasMapPref(raw: string): Record<string, string> {
	const out: Record<string, string> = {};
	if (raw.trim() === '') {
		return out;
	}
	try {
		const parsed = JSON.parse(raw) as Record<string, string>;
		if (parsed === null || typeof parsed !== 'object') {
			return out;
		}
		for (const key of Object.keys(parsed)) {
			const val = parsed[key];
			if (typeof val === 'string' && val.trim() !== '') {
				out[key] = val.trim();
			}
		}
	} catch (_e) {
		// ignore malformed preference
	}
	return out;
}

/** Match a session row against the active Device/Host filter pill. */
function matchesHostFilter(rowHost: string | undefined, activeHost: string, filter: string): boolean {
	if (filter === '' || filter === 'all') {
		return true;
	}
	const effective = (rowHost !== undefined && rowHost.trim() !== '') ? rowHost.trim() : activeHost.trim();
	if (effective === '') {
		return true;
	}
	return effective.toLowerCase() === filter.trim().toLowerCase();
}

/** Compute bounded Live View step progress (12..94 while running, 100 when stopped). */
function computeLiveViewProgress(stepCount: number, stopped: boolean): number {
	if (stopped) {
		return 100;
	}
	const safeSteps = Math.max(0, Math.floor(stepCount));
	return Math.min(94, 18 + safeSteps * 14);
}

/** Format compact Live View elapsed duration string (e.g. `12s`, `2m 05s`). */
function formatLiveViewElapsed(elapsedMs: number): string {
	const totalSec = Math.max(0, Math.floor(elapsedMs / 1000));
	if (totalSec < 60) {
		return `${totalSec}s`;
	}
	const mins = Math.floor(totalSec / 60);
	const secs = totalSec % 60;
	return `${mins}m ${secs.toString().padStart(2, '0')}s`;
}

/** Trim and clamp a Live View display string cleanly within capsule/card budgets. */
function truncateLiveViewText(text: string, maxLen: number): string {
	const cleaned = text.trim();
	if (cleaned.length <= maxLen) {
		return cleaned;
	}
	return `${cleaned.slice(0, Math.max(1, maxLen - 1))}…`;
}

/** Visual and notification semantics for one HarmonyOS Live View phase. */
interface LiveViewPhaseVisual {
	phase: string;
	progressColor: string;
	capsuleBg: string;
	isMute: boolean;
	deepLinkUri: string;
}

/** Map a live-activity phase string into Live View visual/alert semantics. */
function resolveLiveViewPhaseVisual(phase: string, stopped: boolean): LiveViewPhaseVisual {
	if (stopped || phase === 'done') {
		return {
			phase: 'done',
			progressColor: '#FF3DBE8A',
			capsuleBg: '#FF142820',
			isMute: true,
			deepLinkUri: 'musepi://sessions',
		};
	}
	if (phase === 'approval') {
		return {
			phase: 'approval',
			progressColor: '#FFE05A4F',
			capsuleBg: '#FF3B1A18',
			isMute: false,
			deepLinkUri: 'musepi://sessions?focus=approval',
		};
	}
	if (phase === 'tool') {
		return {
			phase: 'tool',
			progressColor: '#FFD9A441',
			capsuleBg: '#FF1B191F',
			isMute: true,
			deepLinkUri: 'musepi://sessions',
		};
	}
	return {
		phase: 'thinking',
		progressColor: '#FF9EA3B0',
		capsuleBg: '#FF1B191F',
		isMute: true,
		deepLinkUri: 'musepi://sessions',
	};
}

/** Serialize a tapped native session row rect into WebView viewport coords JSON. */
function formatMorphRectJson(gx: number, gy: number, w: number, h: number, webOffsetX: number): string {
	if (
		!Number.isFinite(gx) ||
		!Number.isFinite(gy) ||
		!Number.isFinite(w) ||
		!Number.isFinite(h) ||
		!Number.isFinite(webOffsetX) ||
		w <= 0 ||
		h <= 0
	) {
		return '';
	}
	const left = Math.round((gx - webOffsetX) * 10) / 10;
	const top = Math.round(gy * 10) / 10;
	const width = Math.round(w * 10) / 10;
	const height = Math.round(h * 10) / 10;
	return JSON.stringify({ left, top, width, height });
}

/**
 * One section of the session list.
 *
 * Rows split by whether a turn is running right now, which is the only state
 * the payload carries that changes what a user wants to reach first. An empty
 * `header` means "the only visible group" — a lone heading over a lone list
 * would just repeat the sheet title.
 */
interface HarmonySessionGroup {
	header: ResourceStr;
	rows: HarmonySessionRow[];
	/** Stable identity for the sheet's ForEach: a ResourceStr in a template
	 *  key stringifies identically for every heading, so filtered updates
	 *  reused the wrong group slot (W362). Lane+split names, not display text. */
	key: string;
}

/** Payload of `openSessionsSheet` / `setSessions`. */
interface HarmonySessionPayload {
	current: string;
	sessions: HarmonySessionRow[];
	/** Lane identities with no session row yet (bots/groups never spoken
	 *  to). Absent on older payloads; the sheet then lists none. */
	orphans?: HarmonyOrphanRow[];
	/** Whether a room can be built (two bots exist). Absent → no entry. */
	canCreateGroup?: boolean;
}

/** One session-less lane identity in the switcher (see HarmonySessionPayload). */
interface HarmonyOrphanRow {
	id: string;
	name: string;
	lane: string;
	avatar?: string;
	color?: string;
	photoUrl?: string;
}

/**
 * One saved computer of the native connect page. The page pushes public
 * metadata only — the collab link (with its E2E key and write token) never
 * leaves the page; tapping a row reports the id back and the page resolves
 * the credential and connects.
 */
interface ConnectHostRow {
	id: string;
	label: string;
	/** Relay hint or the computer's own name — the distinguishing subtitle. */
	subtitle: string;
}

/** Mirror of the page's connect guide state, pushed via `setConnectInfo`. */
interface ConnectInfoPayload {
	skipped: boolean;
	offline: boolean;
	error: string;
	phase?: string;
	target?: string;
}

/** Window size in vp as seeded by EntryAbility before the first layout pass. */
interface MuseWindowSizeVp {
	width?: number;
	height?: number;
}

/** Form pushed to the page so its CSS can pick its own reading column. */
interface MuseWindowForm {
	width: string;
	height: string;
	fold: string;
	rail: number;
	/**
	 * Hinge band in vp, or null when the platform reports no crease.
	 *
	 * `fold` alone cannot tell a laptop half-fold from a book half-fold; the
	 * band's shape can (`vertical` = hinge runs top-to-bottom, panes side by
	 * side). The page decides what to do with it — the shell only reports where
	 * the fold physically is.
	 */
	crease: CreaseRect | null;
	/**
	 * Desktop-window capability, reported as a combination because one boolean
	 * cannot express it.
	 *
	 * An unfolded foldable is about 940 CSS px — past the page's 840px cut — with
	 * a finger as its only input. Width alone therefore cannot separate "desktop
	 * window" from "big phone", and the page must not guess: a WebView cannot see
	 * a hardware keyboard attach reliably (the event lags the dock event, and a
	 * soft keyboard reports nothing). The shell knows both facts, so it states
	 * them and the page applies `desktopMode && pointer === "fine"`.
	 */
	desktopMode: boolean;
	pointer: string;
	hasHardwareKeyboard: boolean;
	titleButtonsReserve?: number;
}

/** One switchable model entry pushed from the session host. */
interface ComposerModelOption {
	id: string;
	name: string;
	provider: string;
}

/** What the page pushes to paint the native composer bar. */
interface ComposerStatePayload {
	live?: boolean;
	draft?: string;
	placeholder?: string;
	canSend?: boolean;
	streaming?: boolean;
	attachCount?: number;
	modelId?: string;
	modelLabel?: string;
	modelProvider?: string;
	contextWindow?: number;
	thinkingLevel?: string;
	models?: Array<ComposerModelOption>;
	/** Voice capture kind: idle / recording / transcribing / setup / error. */
	voice?: string;
	/** True while an interactive WebView Ask card is open (native composer yields). */
	askActive?: boolean;
	/** True while an interactive WebView Approval card is open (native composer yields). */
	approvalActive?: boolean;
}

/** One panel menu item pushed from HeaderBar so labels and visibility stay single-sourced. */
interface HeaderPanelEntry {
	id: string;
	label: string;
	group: number;
	active: boolean;
}

/** Mirror of the active session header pushed to the native HarmonyOS glass bar. */
interface HeaderStatePayload {
	active?: boolean;
	title?: string;
	phase?: string;
	lane?: string;
	readOnly?: boolean;
	activePanel?: string;
	canBack?: boolean;
	isBackToChat?: boolean;
	isSidebarToggle?: boolean;
	sidebarOpen?: boolean;
	canSwitch?: boolean;
	hasSessions?: boolean;
	hasBot?: boolean;
	hasFind?: boolean;
	hasNewSession?: boolean;
	avatar?: string;
	color?: string;
	photoUrl?: string;
	ownerName?: string;
	statusText?: string;
	livePhase?: string;
	panels?: Array<HeaderPanelEntry>;
}

/** One header intent reported back to HeaderBar. */
interface HeaderIntentPayload {
	type: string;
	id: string;
}

/** One composer intent the bar reports back to the page. */
interface ComposerIntentPayload {
	type: string;
	text: string;
}

/**
 * One picked file, pushed to the page as base64. The page rebuilds a
 * File and runs its normal addFiles chain, so previews and uploads
 * behave exactly as a web-side pick.
 */
interface AttachPayloadItem {
	name: string;
	type: string;
	data: string;
}

/** Shape of the javaScriptProxy bridge the page calls. */
interface MuseBridgeObject {	getSystemBars: () => string;
	getColorMode: () => string;
	setThemeColor: (dark: boolean) => void;
	setThemePalette: (json: string) => void;
	setAccentColor: (hex: string) => void;
	getPrefs: () => string;
	setPref: (key: string, value: string) => void;
	setAccentPalette: (json: string) => void;
	getBadge: () => string;
	setBadgeCount: (count: number) => void;
	clearBadge: () => void;
	consumeDeepLink: () => string;
	setBackDepth: (depth: number) => void;
	setActiveTab: (index: number) => void;
	getChromeLayout: () => string;
	getWindowForm: () => string;
	setTabBarVisible: (visible: boolean) => void;
	openCameraSettings: () => void;
	getCameraDiagnostics: () => string;
	setTabBarMaterial: (style: number) => void;
	setComposerState: (json: string) => void;
	setHeaderState: (json: string) => void;
	openPairSheet: () => void;
	openLinkSheet: () => void;
	closeConnectSheet: () => void;
	openSessionsSheet: (payload: string) => void;
	setSessions: (payload: string) => void;
	setConnectInfo: (payload: string) => void;
	setHosts: (payload: string) => void;
	setLiveView: (active: boolean, title: string, detail: string, phase?: string, approvalJson?: string) => void;
	/**
	 * System notification, for what has to reach the user while the app is
	 * away. The websocket does not survive the background (the platform cuts
	 * TCP for an app without a working long task), so this is the channel that
	 * reports a finished turn or a waiting prompt outside the app.
	 * Optional `uri` is attached as the tap Want; optional `notifyId` lets
	 * different events coexist instead of replacing one shared card.
	 */
	notify: (title: string, text: string, uri?: string, notifyId?: number) => void;
	/**
	 * One tactile pulse of `ms` milliseconds (clamped shell-side). The
	 * page's `haptic()` calls land here; shell-owned presses (tab taps,
	 * send) use the same method directly.
	 */
	vibrate: (ms: number) => void;
	/** Semantic preset tactile feedback (`tap` | `select` | `toggle` | `tick` | `confirm` | `success` | `warning` | `error` | `impact`). */
	haptic: (kind: string) => void;
	/**
	 * Write plain text to the system clipboard. ArkWeb's async Clipboard
	 * API is gesture/permission-bound and unreliable from copy buttons, so
	 * the page's copy path prefers this rung when the shell offers it.
	 * Resolves false instead of rejecting, like the credential surface.
	 */
	setClipboard: (text: string) => Promise<boolean>;
	/**
	 * Credential storage, backed by the system Asset Store.
	 *
	 * These are the async half of the bridge: `secure-store.ts` prefers them
	 * when `harmonyNative` exposes them, which is what stops room links (and
	 * the E2E key they carry) from being written to the WebView's localStorage
	 * in plaintext. Resolve to null / false rather than rejecting — the page
	 * treats a miss as "not saved" and stops mirroring the link.
	 */
	putCredential: (key: string, secret: string) => Promise<boolean>;
	getCredential: (key: string) => Promise<string | null>;
	deleteCredential: (key: string) => Promise<boolean>;
	/**
	 * Native HarmonyOS biometric / screen-lock authentication
	 * (`@kit.UserAuthenticationKit`: Face / Fingerprint / PIN).
	 */
	authenticate: (title?: string, subtitle?: string) => Promise<boolean>;
	/** Synchronous probe for enrolled biometric or screen-lock credentials. */
	isAuthAvailable: () => boolean;
	/** Query CoreSpeechKit dictation/TTS capabilities as a JSON string. */
	getSpeechCapabilities: () => string;
	/** Start CoreSpeechKit dictation, streaming callbacks to `window.__harmonySpeech*`. */
	startDictation: (locale?: string) => Promise<boolean>;
	/** Stop active CoreSpeechKit dictation session. */
	stopDictation: () => void;
	/** Speak text via CoreSpeechKit TTS, emitting `window.__harmonySpeechTts*`. */
	speakText: (text: string, locale?: string, rate?: number, pitch?: number) => Promise<boolean>;
	/** Stop active CoreSpeechKit TTS playback. */
	stopSpeaking: () => void;
	/** Settings Agent async callback returning structured JSON back to MuseSettings. */
	reportSettingsAgentResult: (json: string, requestId: string) => void;
	/** Drain queued system-share payloads as a JSON array. */
	consumePendingShare: () => string;
	/** Drain one queued Approve / Deny action as JSON, or '' when empty. */
	consumePendingApprovalAction: () => string;
	/**
	 * `{available, api, reason}` for API 26 ImageSRAnalyzer. Unavailable on
	 * older HarmonyOS so the page hides the enhance control.
	 */
	getImageSrCapability: () => Promise<string>;
	/** Super-resolve one encoded image; returns JSON with the 4× result or an error. */
	superResolveImage: (dataUrl: string) => Promise<string>;
	/** Drop an in-flight super-resolution so a closed preview cannot leak PixelMaps. */
	cancelImageSr: () => void;
}

interface ApprovalSnapshot {
	requestId: string;
	approveLabel: string;
	denyLabel: string;
}

@Entry
@ComponentV2
struct Index {
	controller: webview.WebviewController = new webview.WebviewController();
	private webBridge: WebBridgeController | null = null;
	/**
	 * Window/config events from the ability, as ONE V2 singleton.
	 *
	 * These were `@StorageLink` bindings; V2 has no such decorator, so the
	 * values live on an `@ObservedV2` object and the reactions moved into
	 * `@Monitor`s (see `onWindowStateChanged`). A monitor on `'window.x'`
	 * observes the nested field, so the page reads the live value instead of a
	 * copy — and there is only one copy to go stale.
	 */
	private window: WindowState = windowState();
	private badgeCount: number = 0;
	/**
	 * Small process-local values that do NOT drive rendering.
	 *
	 * These were `AppStorage` keys, which was never the right home: none of them
	 * crosses an ability, none is observed by the UI, and `AppStorage` is the V1
	 * store — a `@ComponentV2` reading it would be mixing the two systems. Plain
	 * fields keep them where their only reader is.
	 */
	private lastPairHost: string = '';
	private pendingDirectLinkUrl: string = '';
	private cameraOrigin: string = '';
	private cameraAuthResult: string = '';
	/** API level of the running device — gates symbols newer than the floor. */
	private readonly apiLevel: number = deviceInfo.sdkApiVersion;
	/** HarmonyOS Live View（实况窗）session capsule lifecycle state. */
	private liveViewId: number = 20261110;
	private liveViewRunning: boolean = false;
	private liveViewStarted: boolean = false;
	private liveViewSequence: number = 0;
	private liveViewStartedAtMs: number = 0;
	private liveViewStepCount: number = 0;
	private liveViewLastTitle: string = '';
	private liveViewLastDetail: string = '';
	private liveViewPhase: string = 'idle';
	/**
	 * Default notification id for a finished turn. Per-event ids from the
	 * page replace the previous card from the same source; a waiting
	 * approval uses `approvalNotifyId` so a completion cannot overwrite it.
	 */
	private readonly notifyId: number = 20261111;
	private readonly approvalNotifyId: number = 20261112;
	private lastApprovalRequestId: string = '';
	/** Layer depth mirrored from the page (`harmonyNative.setBackDepth`). */
	private backDepth: number = 0;
	/** The Web component has finished its first load. `runJavaScript` before
	 *  that throws 17100001 (controller not associated) and kills the process,
	 *  so every push checks this first. */
	private webReady: boolean = false;
	/** Main window, used for the system-bar style after a theme flip. */
	private hostWindow: window.Window | null = null;
	/**
	 * Bottom tab bar destination (0 connect / 1 chat / 2 settings). The page is
	 * the source of truth — it owns the connect/session state — so this mirrors
	 * `window.__musepiTab` pushes and reports user taps back through
	 * `harmonyNative.setActiveTab`.
	 */
	@Local activeTab: number = 0;
	/** Per-tab SymbolEffect triggers (-1 prevents spurious motion on initial mount). */
	@Local tabTriggerConnect: number = -1;
	@Local tabTriggerChat: number = -1;
	@Local tabTriggerSettings: number = -1;
	/** Transient same-tab spring micro-nudge index (-1 when idle). */
	@Local tabNudgeIndex: number = -1;
	private tabNudgeGen: number = 0;
	/** First-launch 3-slide native onboarding overlay + geometryTransition hero id. */
	@Local onboardingOpen: boolean = false;
	@Local onboardingHeroGeoId: string = 'muse_onboarding_hero';
	/** Smooth cross-fade veil for Dark↔Light & accent color switches. */
	@Local themeVeilOpacity: number = 0;
	@Local themeVeilColor: ResourceColor = '#FF0E0F12';
	private themeVeilGen: number = 0;
	/** Shared-element geometryTransition id bridging Connect tiles to Pair/Link sheet. */
	@Local connectSheetGeoId: string = '';
	/**
	 * The destination the WebView is actually showing.
	 *
	 * Settings is a native overlay now, so tapping 设置 highlights the bar
	 * without moving the page — and closing the overlay has to restore the
	 * highlight to whatever the page still displays. Two numbers, because one
	 * would leave the bar pointing at a page that is not on screen.
	 */
	@Local webTab: number = 0;
	/** Native settings overlay (HarmonyOS owns settings; the page does not). */
		@Local settingsOpen: boolean = false;
	/**
	 * Which level of the settings stack is showing (`hub` or one of its
	 * sections). Owned here rather than inside the overlay because the back KEY
	 * is handled by this page: closing the whole overlay from a section would
	 * skip the level the user expects to land on first.
	 */
	@Local settingsPage: string = 'hub';
	/** `{theme,brand,mono,ocean,jade}` → hex, pushed by the page so the accent
	 *  swatches show the colour they will actually apply. */
	@Local accentPalette: string = '{}';
	/** Full surface palette pushed via `setThemePalette`, persisted for cold launch. */
	@Local themePalette: HarmonyThemeSurfacePalette | null = null;
	/** Structured response JSON + monotonic sequence pushed from askSettingsAgent back to MuseSettings. */
	@Local settingsAgentResultJson: string = '';
	@Local settingsAgentResultSeq: number = 0;
	private settingsAgentReqGen: number = 0;
	private settingsAgentReqId: string = '';
	private settingsAgentTimer: number = -1;
	/** Full-screen overlays (QR scanner) hide the chrome; page pushes this. */
	@Local tabBarVisible: boolean = true;
	/**
	 * Current window form. Width and aspect ratio only — no device list: fold
	 * state, orientation, split screen and a resized free window all arrive as
	 * the same area change, and every one of them deserves the same answer.
	 */
	@Local metrics: WindowMetrics = metricsOf(360, 780);
	/**
	 * Input facts behind the desktop-capability answer.
	 *
	 * Initialised from the platform's device class, which is the signal that is
	 * available before any input arrives: PC-class hardware is driven by a mouse
	 * or trackpad. Everything else starts at the honest default — `coarse`, no
	 * keyboard — so a tablet that has not yet seen a pointing device keeps the
	 * phone layout instead of flashing a desktop rail.
	 *
	 * The PAGE must not derive either fact itself: inside a WebView a hardware
	 * keyboard attach event lags the dock event, and a soft keyboard reports
	 * nothing. The shell holds the state and states the conclusion.
	 */
	@Local pointerFine: boolean = false;
	@Local hardwareKeyboardAttached: boolean = false;
	/**
	 * The window is currently resizable (computer mode's freeform window).
	 *
	 * The second signal for computer mode; `deviceType` is the first. See
	 * `desktopCapabilityOf` for why two are read and why neither is an inference
	 * from input hardware.
	 */
		@Local freeformWindow: boolean = false;	/** Bar material thickness (0 REGULAR / 1 THICK / 2 THIN / 3 ULTRA_THIN). */
	@Local materialStyle: number = 0;

	/* ---- native composer ---------------------------------------------------
	 * The composer lives here, not in the WebView: it shares a row with the
	 * native tab bar, and two renderers cannot agree on one row's geometry.
	 * The session stays in JS (the collab client lives there); this is the view.
	 * `setComposerState` fills these, `__musepiComposer` carries intents back.
	 *
	 * There is no enable switch. The shell either has a native composer or it
	 * does not, and this one does. */
	@Local cLive: boolean = false;
	@Local cDraft: string = '';
	@Local cCanSend: boolean = false;
	@Local cStreaming: boolean = false;
	@Local cPlaceholder: string = '';
	@Local cAttach: number = 0;
	@Local cModel: string = '';
	@Local cModelId: string = '';
	@Local cModelProvider: string = '';
	@Local cContextWindow: number = 0;
	@Local cThinking: string = 'auto';
	@Local cModels: Array<ComposerModelOption> = [];
	@Local modelSheetOpen: boolean = false;
	@Local modelSearchQuery: string = '';
	@Local sendEffectTick: number = 0;
	/** Active session header mirrored for the native HarmonyOS floating glass header. */
	@Local hActive: boolean = false;
	@Local hTitle: string = '';
	@Local hPhase: string = 'idle';
	@Local hLane: string = '';
	@Local hReadOnly: boolean = false;
	@Local hActivePanel: string = '';
	@Local hCanBack: boolean = false;
	@Local hIsBackToChat: boolean = false;
	@Local hIsSidebarToggle: boolean = false;
	@Local hSidebarOpen: boolean = false;
	@Local hCanSwitch: boolean = false;
	@Local hHasSessions: boolean = false;
	@Local hHasBot: boolean = false;
	@Local hHasFind: boolean = false;
	@Local hHasNewSession: boolean = false;
	@Local hAvatar: string = '';
	@Local hColor: string = '';
	@Local hPhotoUrl: string = '';
	@Local hOwnerName: string = '';
	@Local hStatusText: string = '';
	@Local hLivePhase: string = '';
	@Local hPanels: Array<HeaderPanelEntry> = [];
	@Local hPanelTick: number = 0;
	/** Elastic drag deformation offsets (rubber-band spring return on release). */
	@Local hLeftDragX: number = 0;
	@Local hLeftDragY: number = 0;
	@Local hLeftDragging: boolean = false;
	@Local hRightDragX: number = 0;
	@Local hRightDragY: number = 0;
	@Local hRightDragging: boolean = false;
	@Local composerDragY: number = 0;
	@Local composerDragging: boolean = false;
	/** Voice capture kind mirrored for the mic button ('' until first push). */
	@Local cVoice: string = '';
	@Local cAskActive: boolean = false;
	@Local cApprovalActive: boolean = false;
	@Local nativeVoiceActive: boolean = false;
	private composerAsr: MuseSpeechRecognizer = new MuseSpeechRecognizer();
	private bridgeTts: MuseSpeechEngine = new MuseSpeechEngine();
	private bridgeDictationActive: boolean = false;
	private composerAsrBaseDraft: string = '';
	/** Which of the two states the shared bottom row is in: false = tabs
	 *  collapsed to a chip beside the input, true = tab bar out and the input
	 *  collapsed to a chip. Only one of them owns the row at a time. */
	@Local tabRowOpen: boolean = false;
	/**
	 * Remembered session-column width in vp. 0 means "whatever the breakpoint
	 * prescribes" — a drag is a deliberate act, so it sticks across launches,
	 * while a window that never dragged keeps adapting to its width.
	 */
	@Local paneWidthPref: number = 0;
	/** Width at drag start: the pan delta is absolute, so it needs an origin. */
	private paneDragFrom: number = 0;
	/** True while the divider is being dragged (grip grows, tints). */
	@Local paneDragging: boolean = false;
	/** "What's new" card, shown once per version (see `maybeShowWhatsNew`). */
	@Local whatsNewOpen: boolean = false;
	private appVersion: string = '';
	/** Connect-form sheet: '' closed, 'pair' pair code, 'link' remote link.
	 * A modal sheet replaces the web accordion — expanding a card in place made
	 * the whole guide jump between one and two rows. */
	@Local sheetKind: string = '';
	@Local sheetVisible: boolean = false;
	@Local pairCode: string = '';
	@Local pairHost: string = '';
	@Local nearbyHosts: NearbyLanHost[] = [];
	@Local lanScanning: boolean = false;
	@Local lanPulse: boolean = false;
	@Local lanPulseRingB: boolean = false;
	@Local pushPairPhase: string = 'idle';
	@Local pushPairHost: NearbyLanHost | null = null;
	@Local pushPairCode: string = '';
	@Local pushPairExpiresAt: number = 0;
	@Local pushPairRemainingSec: number = 60;
	@Local pushPairError: string = '';
	private pushPairSession: PairPushSession | null = null;
	private pushPairTimer: number = -1;
	private pushPairApproveTimer: number = -1;
	private lanPulseGen: number = 0;
	private lanScanner: LanDiscoveryScanner = new LanDiscoveryScanner();
	/** On-device Local Linux Runtime (127.0.0.1) loopback status for Connect & Sessions. */
	@Local localRuntimeProbing: boolean = false;
	@Local localRuntimeResult: LocalLinuxProbeResult | null = null;
	@Local localRuntimeToken: string = '';
	private localRuntimeGen: number = 0;
	@Local linkUrl: string = '';
	@Local linkName: string = '';
	/** Native session switcher: rows fed by the page, one intent sent back. */
	@Local sessionSheetOpen: boolean = false;
	@Local sessionRows: HarmonySessionRow[] = [];
	/** Session-less lane identities, fed with the rows (see payload). */
	@Local sessionOrphans: HarmonyOrphanRow[] = [];
	/** Whether the create-group entry shows (two bots exist). */
	@Local sessionCanCreateGroup: boolean = false;
	@Local sessionQuery: string = '';
	/** Filter typed into the wide-window list column (not the sheet's). */
	@Local paneQuery: string = '';
	/** Active lane filter shared by sessionPane() and sessionsSheetBody(): 'all' | 'workbench' | 'bot'. */
	@Local sessionLaneFilter: string = 'all';
	/** Active status filter chip: 'all' | 'working' | 'unread'. */
	@Local sessionStatusFilter: string = 'all';
	/** Active device/host filter pill: 'all' or host label. */
	@Local sessionHostFilter: string = 'all';
	/** Shell-persisted pinned session IDs, custom session titles, host aliases & forgotten hosts. */
	@Local pinnedSessionIds: string[] = [];
	@Local sessionAliases: Record<string, string> = {};
	@Local hostAliases: Record<string, string> = {};
	@Local forgottenHostIds: string[] = [];
	/** Native inline rename modal state (shared by session rename & host rename). */
	@Local renameModalOpen: boolean = false;
	@Local renameModalKind: string = '';
	@Local renameModalTargetId: string = '';
	@Local renameModalDraft: string = '';
	/** Connect guide mirror (skipped / offline / error), pushed by the page. */
	@Local connectSkipped: boolean = false;
	@Local connectOffline: boolean = false;
	@Local connectError: string = '';
	@Local connectPhase: string = '';
	@Local connectTarget: string = '';
	/**
	 * This device has bound a computer at least once (the `everBound`
	 * preference, mirrored reactively so the disconnected overlay can follow
	 * it). Seeded in `aboutToAppear` and set wherever the preference is
	 * written (`setHosts` / `setComposerState`); never cleared.
	 */
	@Local everBound: boolean = false;
	/**
	 * The page has had its boot beat (load + restore + welcome handshake).
	 * Armed 1.2s after every page load; until it settles the shell must not
	 * call a still-connecting device disconnected — the page's own
	 * "connecting" empty state covers that beat.
	 */
	@Local connectSettled: boolean = false;
	/**
	 * Generation of the settle timer above. Every page load increments it;
	 * a timer callback may settle only its own generation. Without the
	 * guard, a reload inside the 1.2s beat leaves the previous load's
	 * timer alive to settle the NEW page early — the disconnected layer
	 * then covers a still-connecting boot.
	 */
	private connectSettleGen: number = 0;
	/** Pair resolution in flight — the button shows its disabled state and a
	 *  second tap cannot open a second socket. */
	@Local pairBusy: boolean = false;
	/** Scheme the open sheet was built under. A sheet resolves its material
	 *  once, on creation, so a theme flip while it is up leaves a light panel
	 *  over a dark page; comparing against this lets the watcher close it. */
	private sheetSchemeDark: boolean = true;
	/** Saved computers of the native connect page, pushed by the page. */
	@Local connectHosts: ConnectHostRow[] = [];
	private tabsController: TabsController = new TabsController();
	/** True while the page itself is moving the bar, so onChange is not echoed back. */
	private tabFromPage: boolean = false;
	/**
	 * Localized "selected" announcement, resolved once.
	 *
	 * `accessibilityDescription` has separate `string` and `Resource`
	 * overloads, so a `Resource | ''` ternary matches neither; resolving to a
	 * plain string here keeps the hand-built rail semantically selectable for
	 * a screen reader instead of silent.
	 */
	private selectedLabel: string = '';

	aboutToAppear(): void {
		this.loadAccessibilityLabels();
		// Seed the window form before the first frame. `onAreaChange` only fires
		// after layout, so without this an unfolded foldable or a tablet paints
		// one frame of phone chrome and then jumps to the rail.
		this.seedWindowSize();
		this.freeformWindow = isFreeformWindowStatus(this.window.windowStatus);
		// No pointer seed: computer mode is a SYSTEM mode, and
		// `desktopCapabilityOf` reports the fine pointer that mode implies. Guessing
		// one here from the device class is what made the old derivation look
		// plausible while keeping a tablet in computer mode off the desktop layout.
		// Settings live here now: open the preference store before the first
		// overlay build, otherwise the first open would show defaults and the
		// user's choice would appear to reset.
		const prefsCtx = this.getUIContext().getHostContext();
		if (prefsCtx) {
			PrefsStore.init(prefsCtx);
			const storedTheme = PrefsStore.get('theme', 'system');
			this.window.themeDark = storedTheme === 'dark' ||
				(storedTheme === 'system' && this.window.systemColorMode === 'dark');
			const storedPalette = parseThemeSurfacePalette(PrefsStore.get(THEME_PALETTE_PREF_KEY, ''));
			this.themePalette = storedPalette;
			const activeBootPalette = activeThemePalette(storedPalette, this.window.themeDark);
			if (activeBootPalette !== null) {
				this.accentHex = activeBootPalette.accent;
			}
			// Keep app colorMode aligned with the preference: follow system uses
			// COLOR_MODE_NOT_SET so live OS light/dark flips keep reaching the app.
			this.applyAppColorModeForPref(storedTheme, this.window.themeDark);
			this.materialStyle = Number(PrefsStore.get('tabBarMaterial', '0'));
			this.fontFollowSystem = PrefsStore.get('fontFollowSystem', '0') === '1';
			this.nativeFontScaleStep = effectiveFontScaleStep(
				PrefsStore.get('fontScale', '15'),
				this.fontFollowSystem,
				this.window.systemFontScale,
			);
			this.paneWidthPref = Number(PrefsStore.get('paneWidth', '0')) || 0;
			this.lastPairHost = PrefsStore.get('lastPairHost', '');
			this.pinnedSessionIds = parseIdListPref(PrefsStore.get('pinnedSessions', ''));
			this.sessionAliases = parseAliasMapPref(PrefsStore.get('sessionAliases', ''));
			this.hostAliases = parseAliasMapPref(PrefsStore.get('hostAliases', ''));
			this.forgottenHostIds = parseIdListPref(PrefsStore.get('forgottenHosts', ''));
			// Launch destination. The connect guide is a first-run wall, not the
			// front door: a device that has ever bound a computer lands on the
			// session page and lets the page reconnect behind it. Decided HERE,
			// before the first frame paints the guide — `activeTab` defaults to
			// Connect, and the page's mirror push arrives a beat later, which
			// flashed the whole wizard on every cold start of a bound device.
			// A pending deep link names its own destination the same way.
			this.everBound = PrefsStore.get('everBound', '0') === '1';
			this.onboardingOpen = PrefsStore.get('onboardingDone', '0') !== '1';
			if (this.everBound || this.window.pendingDeepLink !== '') {
				this.activeTab = 1;
				this.webTab = 1;
			}
			try {
				this.appVersion = bundleManager.getBundleInfoForSelfSync(0).versionName;
			} catch (e) {
				this.appVersion = '';
			}
			if (!this.onboardingOpen) {
				this.maybeShowWhatsNew();
			}
			void this.refreshLocalRuntime();
			this.startConnectLanScan();
			this.syncLanPulse();
		}
		// Debug builds expose the WebView to the Chrome DevTools Protocol so an
		// attached inspector can read the DOM and console that ArkUI's layout
		// dump cannot show. Release builds keep the surface closed.
		if (BuildProfile.DEBUG) {
			webview.WebviewController.setWebDebuggingAccess(true);
		}
		webview.WebviewController.initializeWebEngine();
		const ctx = this.getUIContext().getHostContext();
		if (!ctx) {
			console.warn('[musepi] host context unavailable — bar style keeps its boot value');
			return;
		}
		window.getLastWindow(ctx).then((win: window.Window) => {
			this.hostWindow = win;
			this.applySystemBarStyle(this.window.themeDark);
			this.refreshFreeformWindow();
		}).catch((e: BusinessError) => {
			console.warn(`[musepi] main window unavailable: ${JSON.stringify(e)}`);
		});
	}

	private seedWindowSize(): void {
		try {
			const parsed: MuseWindowSizeVp = JSON.parse(this.window.windowSizeVp) as MuseWindowSizeVp;
			const width = typeof parsed.width === 'number' ? parsed.width : 0;
			const height = typeof parsed.height === 'number' ? parsed.height : 0;
			if (width > 0 && height > 0) {
				this.metrics = metricsOf(width, height);
			}
		} catch (e) {
			// No seed (documented zero) — onAreaChange supplies the real value.
		}
	}

	private loadAccessibilityLabels(): void {
		try {
			const res = this.getUIContext().getHostContext()?.resourceManager;
			if (res) {
				this.selectedLabel = res.getStringSync($r('app.string.a11y_selected').id);
			}
		} catch (e) {
			// Resource manager unavailable — the state simply goes unannounced.
			this.selectedLabel = '';
		}
	}

	/**
	 * Warm-start deep link landed while the page is live — push it in.
	 *
	 * One `@Monitor` per event, because each reacts to a different field and a
	 * shared callback would have to re-derive which one moved. `@Monitor` takes
	 * the field path from the component root, hence the `window.` prefix.
	 */
	@Monitor('window.pendingDeepLink')
	onDeepLinkChanged(): void {
		const uri = this.window.pendingDeepLink;
		if (uri === '' || uri === undefined) {
			return;
		}
		this.pushDeepLink(uri);
	}

	@Monitor('window.pendingShareSeq')
	onShareQueued(): void {
		this.pushShareAvailable();
	}

	@Monitor('window.pendingApprovalSeq')
	onApprovalQueued(): void {
		this.pushApprovalAvailable();
	}

	/**
	 * The page's resolved scheme changed.
	 *
	 * A sheet resolves its material and background once, when it is created:
	 * an open sheet keeps the colours it was born with. Rather than leave a
	 * light panel over a dark page, close it — the values the user typed are
	 * kept in state, so reopening is not a loss, and the sheet they reopen
	 * takes the new scheme.
	 */
	@Monitor('window.themeDark')
	onThemeDarkChanged(): void {
		if (this.sheetVisible && this.sheetSchemeDark !== this.window.themeDark) {
			this.sheetVisible = false;
		}
		this.sheetSchemeDark = this.window.themeDark;
	}

	/**
	 * OS scheme changed while the app was running — let the page follow it.
	 *
	 * This fires during boot too (EntryAbility publishes the mode before the
	 * page exists), and touching the controller before its Web component is
	 * associated throws `17100001` and takes the process down. `webReady` is
	 * set by `onPageEnd`; before that there is nothing to tell.
	 */
	@Monitor('window.systemColorMode')
	onSystemColorModeChanged(): void {
		const mode = this.window.systemColorMode === 'light' ? 'light' : 'dark';
		if (PrefsStore.get('theme', 'system') === 'system') {
			const nextDark = mode === 'dark';
			if (this.window.themeDark !== nextDark) {
				this.animateThemeDarkFlip(nextDark);
			}
			this.applySystemBarStyle(nextDark);
		}
		if (!this.webReady) {
			return;
		}
		this.controller.runJavaScript(`window.__harmonyColorMode && window.__harmonyColorMode("${mode}")`)
			.catch(() => {});
	}

	/** Respect HarmonyOS system reduced-motion accessibility setting (API 23+). */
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

	/** Smoothly animate Dark↔Light surface flips with a brief non-blocking cross-fade veil. */
	private animateThemeDarkFlip(nextDark: boolean): void {
		if (this.window.themeDark === nextDark) {
			return;
		}
		if (this.isReducedMotionEnabled()) {
			this.themeVeilOpacity = 0;
			this.window.themeDark = nextDark;
			return;
		}
		const gen = ++this.themeVeilGen;
		const targetPalette = activeThemePalette(this.themePalette, nextDark);
		this.themeVeilColor = targetPalette !== null
			? `#FF${targetPalette.bg.slice(1)}`
			: (nextDark ? '#FF0E0F12' : '#FFF6F4F1');
		this.themeVeilOpacity = 0.22;
		try {
			this.getUIContext().animateTo({ duration: 280, curve: Curve.EaseInOut }, (): void => {
				this.window.themeDark = nextDark;
			});
		} catch (_e) {
			this.window.themeDark = nextDark;
		}
		setTimeout((): void => {
			if (gen !== this.themeVeilGen) {
				return;
			}
			try {
				this.getUIContext().animateTo({ duration: 280, curve: Curve.EaseInOut }, (): void => {
					this.themeVeilOpacity = 0;
				});
			} catch (_e) {
				this.themeVeilOpacity = 0;
			}
		}, 16);
	}

	/**
	 * Insets changed (rotation, cutout, fold, split screen).
	 *
	 * The chrome geometry is inset-aware (bar clearance, rail padding) and the
	 * page reserves a different bottom strip, so both have to be re-pushed —
	 * `systemInsets` is the only thing that changes when a phone rotates
	 * without the window resizing.
	 */
	@Monitor('window.systemInsets')
	onInsetsChanged(): void {
		this.pushChromeLayout();
	}

	/**
	 * Fold form changed.
	 *
	 * The chrome itself is width-driven on purpose, but a hinge turning without
	 * a size change (some products report it late) still has to reach the page:
	 * it decides whether a modal may straddle the crease.
	 */
	@Monitor('window.foldForm')
	onFoldFormChanged(): void {
		this.pushWindowForm();
	}

	/**
	 * Hinge band changed (a rotation can flip the hinge direction without the
	 * fold form changing). Same push as the form monitor — one form, re-sent.
	 */
	@Monitor('window.foldCrease')
	onFoldCreaseChanged(): void {
		this.pushWindowForm();
	}

	/**
	 * IME height changed (window event, forwarded through AppStorage).
	 *
	 * The page sizes the composer from `--mp-keyboard-inset` — the shell keeps
	 * the WebView at full height, exactly like the Android shell's
	 * `Keyboard resize: 'none'`.
	 */
	@Monitor('window.imeHeightPx')
	onImeChanged(): void {
		if (!this.webReady) {
			return;
		}
		const vp = this.pxToVp(this.window.imeHeightPx);
		this.runPageJs(`window.__harmonyKeyboard && window.__harmonyKeyboard(${vp})`, 'keyboard');
	}

	/**
	 * Window mode changed (full-screen / maximized / floating / split-screen),
	 * published by EntryAbility's `windowStatusChange` listener.
	 */
	@Monitor('window.windowStatus')
	onWindowStatusChanged(): void {
		const next = isFreeformWindowStatus(this.window.windowStatus);
		if (next !== this.freeformWindow) {
			this.freeformWindow = next;
		}
	}

	/** System font-size scale changed — mirror into native & web when Follow System is enabled. */
	@Monitor('window.systemFontScale')
	onSystemFontScaleChanged(): void {
		if (!this.fontFollowSystem) {
			return;
		}
		const resolved = effectiveFontScaleStep(
			PrefsStore.get('fontScale', '15'),
			true,
			this.window.systemFontScale,
		);
		this.nativeFontScaleStep = resolved;
		this.runPageJs(
			`window.__musepiPref && window.__musepiPref("fontScale", ${JSON.stringify(`${resolved}`)})`,
			'system font scale',
		);
	}

	/**
	 * Hardware/gesture back.
	 *
	 * Same idea as the Android shell's `setupAndroidBackHandler` — the app's own
	 * layers first, the system last — with the native settings overlay ahead of
	 * both: it is a destination painted over the page, so nothing in the page
	 * can be the topmost layer while it is open. HarmonyOS gives this callback
	 * only a synchronous answer, while `runJavaScript` is async — so both facts
	 * it needs are already mirrored natively: the IME height from the window
	 * event, and the layer depth from `harmonyNative.setBackDepth` (pushed on
	 * every register/unregister).
	 *
	 * Returning `false` hands the press back to the system (background the
	 * ability), which is what "back on the root screen" should do.
	 */
	onBackPress(): boolean {
		if (this.renameModalOpen) {
			this.renameModalOpen = false;
			return true;
		}
		if (this.whatsNewOpen) {
			this.dismissWhatsNew();
			return true;
		}
		if (this.modelSheetOpen) {
			this.modelSheetOpen = false;
			this.modelSearchQuery = '';
			return true;
		}
		if (this.sessionSheetOpen) {
			this.sessionSheetOpen = false;
			this.pushSessionAction('closed', '');
			return true;
		}
		if (this.sheetVisible) {
			this.closeConnectSheet();
			return true;
		}
		if (this.onboardingOpen) {
			this.skipOnboarding();
			return true;
		}
		// The native settings overlay is the topmost layer: back walks its own
		// stack before the page sees the key, exactly like a system app. A
		// section goes back to the hub; the hub closes settings. A docked page
		// has no hub of its own (the list is always beside the section), so
		// there back closes the overlay directly.
		if (this.settingsOpen) {
			if (!this.settingsWide() && this.settingsPage !== 'hub') {
				animateSettingsPush(this.getUIContext(), () => {
					this.settingsPage = 'hub';
				});
				return true;
			}
			this.settingsOpen = false;
			return true;
		}
		if (this.window.imeHeightPx > 0) {
			// Blurring inside the page dismisses the IME without an IMEKit
			// dependency — same primitive the Android shell uses.
			this.runPageJs('(function(){var e=document.activeElement;if(e&&e.blur){e.blur();}return "1";})()', 'blur');
			return true;
		}
		if (this.backDepth > 0) {
			this.runPageJs('window.__harmonyBack && window.__harmonyBack()', 'back');
			return true;
		}
		return false;
	}

	/** Page-side mirror of the back-layer depth (see capacitor.ts). */
	private setBackDepth(depth: number): void {
		this.backDepth = depth;
	}

	/**
	 * ArkWeb refuses CORS requests from `resource://rawfile/` (opaque origin),
	 * which is exactly what Vite's `crossorigin` module script and stylesheet
	 * emit — the page opens, every asset is blocked, and #root stays empty.
	 * Serve the same rawfile assets from a private https origin instead: the
	 * requests are same-origin, and the shell still decides what is reachable.
	 * See Huawei guide "解决Web组件本地资源跨域问题", method one.
	 *
	 * The host name is `localhost` on purpose: the collab relay admits browser
	 * upgrades only from its own origin, `https://localhost`, or Capacitor's
	 * app origins. An invented name (`musepi.local`, which this used to be)
	 * drew `403 origin not allowed` on every peer socket — the page loaded
	 * fine, connected to nothing, and sat on "正在重连…" forever. Measured on
	 * the real phone with a raw upgrade probe, not inferred from the symptom.
	 */
	private readonly origin: string = 'https://localhost';

	/** MIME type for a hashed Vite asset (or any other rawfile). */
	private mimeFor(path: string): string {
		const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
		switch (ext) {
			case 'html': return 'text/html';
			case 'js':
			case 'mjs': return 'text/javascript';
			case 'css': return 'text/css';
			case 'json':
			case 'map': return 'application/json';
			case 'webmanifest': return 'application/manifest+json';
			case 'woff2': return 'font/woff2';
			case 'woff': return 'font/woff';
			case 'ttf': return 'font/ttf';
			case 'png': return 'image/png';
			case 'jpg':
			case 'jpeg': return 'image/jpeg';
			case 'svg': return 'image/svg+xml';
			case 'ico': return 'image/x-icon';
			case 'txt': return 'text/plain';
			default: return 'application/octet-stream';
		}
	}

	private pushDeepLink(uri: string): void {
		let target = uri;
		// Handle native Intents Kit workbench route immediately, even before WebView settles.
		if (uri.startsWith('musepi://intent?action=workbench')) {
			if (this.window.pendingDeepLink === uri) {
				this.window.pendingDeepLink = '';
			}
			this.onboardingOpen = false;
			this.openWorkbenchSettings();
			return;
		}
		if (uri.startsWith('musepi://intent?action=ask') || uri.startsWith('musepi://intent?action=continue')) {
			this.onboardingOpen = false;
			this.settingsOpen = false;
			this.activateTab(1);
			// Fall through to forward the full URI (prompt / sessionId) once webReady.
		} else if (uri === 'musepi://new' || uri.startsWith('musepi://new?')) {
			this.onboardingOpen = false;
			this.settingsOpen = false;
			this.activateTab(1);
			if (!this.webReady) {
				return;
			}
			if (this.window.pendingDeepLink === uri) {
				this.window.pendingDeepLink = '';
			}
			this.pushSessionAction('new', '');
			return;
		} else if (uri === 'musepi://sessions' || uri.startsWith('musepi://sessions?')) {
			this.onboardingOpen = false;
			this.settingsOpen = false;
			this.activateTab(1);
			const focusApproval = uri.includes('focus=approval');
			if (!this.webReady) {
				return;
			}
			if (!focusApproval && !this.sideRailOn()) {
				if (this.window.pendingDeepLink === uri) {
					this.window.pendingDeepLink = '';
				}
				this.openSessionsFromChrome();
				return;
			}
			// Forward approval-focus and wide-mode sessions links to WebView via __harmonyDeepLink.
		} else if (uri.startsWith('musepi://approval')) {
			this.onboardingOpen = false;
			this.settingsOpen = false;
			this.activateTab(1);
			const approval = parseApprovalDeepLink(target);
			if (approval !== null) {
				this.window.pendingApprovalJson = enqueueApprovalJson(this.window.pendingApprovalJson, approval);
				this.window.pendingApprovalSeq += 1;
			}
			target = 'musepi://sessions?focus=approval';
		} else if (target.startsWith('musepi://session/') || target.startsWith('musepi://pair')) {
			this.onboardingOpen = false;
			this.settingsOpen = false;
			if (target.startsWith('musepi://session/')) {
				this.activateTab(1);
			}
		}
		if (!this.webReady) {
			return;
		}
		try {
			this.controller.runJavaScript(`window.__harmonyDeepLink && window.__harmonyDeepLink(${JSON.stringify(target)})`)
				.then(() => {
					if (this.window.pendingDeepLink === uri) {
						this.window.pendingDeepLink = '';
					}
				})
				.catch(() => {
					// page not ready — leave stashed; onPageEnd/consumeDeepLink() retries
				});
		} catch (e) {
			// controller not yet associated — leave stashed for onPageEnd
		}
	}

	/** px → vp (vp == CSS px in ArkWeb, matching the Android shell's dp). */
	private pxToVp(px: number): number {
		try {
			const d = display.getDefaultDisplaySync();
			const density = d.densityPixels > 0 ? d.densityPixels : 1;
			return Math.round(px / density);
		} catch (e) {
			// Display unreachable — 1:1 is the documented ArkWeb default.
			return Math.round(px);
		}
	}

	private systemBars(): string {
		return this.window.systemInsets;
	}

	private getColorMode(): string {
		return this.window.systemColorMode === 'light' ? 'light' : 'dark';
	}

	/** Page flipped its theme: keep the window background and bar icons in sync. */
	private setThemeColor(dark: boolean): void {
		this.animateThemeDarkFlip(dark);
		this.applySystemBarStyle(dark);
		this.applyAppColorModeForPref(PrefsStore.get('theme', 'system'), dark);
		this.publishCard();
	}

	/** Apply app-level colour mode while preserving live OS tracking on `system`. */
	private applyAppColorModeForPref(pref: string, dark: boolean): void {
		const ctx = this.getUIContext().getHostContext();
		if (!ctx) {
			return;
		}
		try {
			const mode = pref === 'system'
				? ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET
				: (dark
					? ConfigurationConstant.ColorMode.COLOR_MODE_DARK
					: ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT);
			ctx.getApplicationContext().setColorMode(mode);
		} catch (e) {
			console.warn(`[musepi] setColorMode failed: ${JSON.stringify(e)}`);
		}
	}

	/** Pin the app-level colour mode to the page's resolved scheme. */
	private applyAppColorMode(dark: boolean): void {
		this.applyAppColorModeForPref(PrefsStore.get('theme', 'system'), dark);
	}

	aboutToDisappear(): void {
		this.webBridge?.detach();
		imageSrService.cancel();
		this.composerAsr.shutdown();
		this.bridgeTts.shutdown();
		this.clearSettingsAgentTimer();
		this.stopLanPulse();
		this.cancelPushPair();
		void this.lanScanner.stop();
		if (this.liveViewRunning || this.liveViewStarted) {
			this.syncLiveView(false, this.liveViewLastTitle || 'MusePi', this.liveViewLastDetail || '');
		}
	}

	@Monitor('activeTab', 'settingsOpen')
	private onConnectSurfaceVisibilityChanged(): void {
		this.syncLanPulse();
	}

	private stopLanPulse(): void {
		this.lanPulseGen++;
		try {
			this.getUIContext().animateTo({ duration: 0 }, () => {
				this.lanPulse = false;
				this.lanPulseRingB = false;
			});
		} catch (_e) {
			this.lanPulse = false;
			this.lanPulseRingB = false;
		}
	}

	private syncLanPulse(): void {
		this.stopLanPulse();
		if (this.activeTab !== 0 || this.settingsOpen || this.isReducedMotionEnabled()) {
			return;
		}
		const gen = this.lanPulseGen;
		setTimeout(() => {
			if (gen !== this.lanPulseGen || this.activeTab !== 0 || this.settingsOpen) {
				return;
			}
			try {
				this.getUIContext().animateTo({
					duration: 1900,
					curve: Curve.EaseOut,
					iterations: -1,
					playMode: PlayMode.Normal,
				}, () => {
					this.lanPulse = true;
				});
			} catch (_e) {
				// Ignore when page is tearing down
			}
		}, 60);
		setTimeout(() => {
			if (gen !== this.lanPulseGen || this.activeTab !== 0 || this.settingsOpen) {
				return;
			}
			try {
				this.getUIContext().animateTo({
					duration: 1900,
					curve: Curve.EaseOut,
					iterations: -1,
					playMode: PlayMode.Normal,
				}, () => {
					this.lanPulseRingB = true;
				});
			} catch (_e) {
				// Ignore when page is tearing down
			}
		}, 980);
	}

	/** Probe `127.0.0.1` for a local Linux MusePi daemon without blocking UI paint. */
	private async refreshLocalRuntime(): Promise<void> {
		const gen = ++this.localRuntimeGen;
		this.localRuntimeProbing = true;
		const res = await probeLocalLinuxDaemon(readSavedLocalLinuxPort(), 900);
		if (gen !== this.localRuntimeGen) {
			return;
		}
		this.localRuntimeResult = res;
		if (res.status === 'running' && res.service === 'musepi-daemon' && getBuiltinVmInfo().running) {
			const token = await readBuiltinVmDaemonToken();
			if (gen === this.localRuntimeGen && token !== '') {
				this.localRuntimeToken = token;
			}
		} else if (res.status !== 'running') {
			this.localRuntimeToken = '';
		}
		this.localRuntimeProbing = false;
	}

	private localRuntimeRunning(): boolean {
		return this.localRuntimeResult !== null
			&& this.localRuntimeResult.status === 'running'
			&& this.localRuntimeResult.port !== null;
	}

	private localRuntimeStatusLine(): string {
		if (this.localRuntimeRunning() && this.localRuntimeResult !== null && this.localRuntimeResult.port !== null) {
			const ms = this.localRuntimeResult.latencyMs !== null ? this.localRuntimeResult.latencyMs : 1;
			return `127.0.0.1:${this.localRuntimeResult.port} · ${ms}ms`;
		}
		return '127.0.0.1';
	}

	/** Start background LAN discovery so nearby computers appear directly on Connect. */
	private startConnectLanScan(): void {
		this.lanScanning = true;
		void this.lanScanner.start((host: NearbyLanHost) => {
			this.nearbyHosts = upsertLanHost(pruneStaleLanHosts(this.nearbyHosts), host);
		});
	}

	/** Manual refresh button on the Near-Field LAN Discovery card: prunes stale hosts and restarts UDP listener. */
	private async refreshConnectLanScan(): Promise<void> {
		triggerHaptic('tick');
		this.lanScanning = true;
		this.nearbyHosts = pruneStaleLanHosts(this.nearbyHosts);
		await this.lanScanner.restart((host: NearbyLanHost) => {
			this.nearbyHosts = upsertLanHost(pruneStaleLanHosts(this.nearbyHosts), host);
		});
	}

	private rememberLastPairHost(host: string): void {
		const trimmed = host.trim();
		this.lastPairHost = trimmed;
		if (trimmed !== '') {
			PrefsStore.set('lastPairHost', trimmed);
		}
	}

	private flushVerifiedDirectCredential(): void {
		if (this.pendingDirectLinkUrl === '') {
			return;
		}
		const verifiedUrl = this.pendingDirectLinkUrl;
		this.pendingDirectLinkUrl = '';
		void putCredential(DAEMON_DIRECT_CRED_KEY, verifiedUrl);
	}

	/** Open the Pair sheet pre-populated with a discovered LAN host. */
	private openPairSheetForHost(host: NearbyLanHost): void {
		this.rememberLastPairHost(formatLanHostEndpoint(host));
		this.openPairSheet();
	}

	private stopPushPairTimers(): void {
		if (this.pushPairTimer >= 0) {
			clearInterval(this.pushPairTimer);
			this.pushPairTimer = -1;
		}
		if (this.pushPairApproveTimer >= 0) {
			clearTimeout(this.pushPairApproveTimer);
			this.pushPairApproveTimer = -1;
		}
	}

	private cancelPushPair(): void {
		if (this.pushPairSession !== null) {
			const active = this.pushPairSession;
			this.pushPairSession = null;
			active.cancel();
		}
		this.stopPushPairTimers();
		this.pushPairPhase = 'idle';
		this.pushPairHost = null;
		this.pushPairCode = '';
		this.pushPairExpiresAt = 0;
		this.pushPairRemainingSec = 60;
		this.pushPairError = '';
	}

	private fallbackPushPairToCode(host: NearbyLanHost, notice: string = ''): void {
		this.cancelPushPair();
		if (notice !== '') {
			try {
				this.getUIContext().getPromptAction().showToast({ message: notice });
			} catch (_e) {
				// Ignore toast failure when page is detaching
			}
		}
		this.openPairSheetForHost(host);
	}

	private formatPushPairCode(code: string): string {
		if (code.length === 6) {
			return `${code.slice(0, 3)} ${code.slice(3)}`;
		}
		return code;
	}

	private startPushPairForHost(host: NearbyLanHost): void {
		this.cancelPushPair();
		const endpoint = formatLanHostEndpoint(host);
		this.rememberLastPairHost(endpoint);
		this.pushPairHost = host;
		this.pushPairPhase = 'requesting';
		this.pushPairCode = '';
		this.pushPairError = '';
		const isZh = PrefsStore.get('locale', 'zh-CN').startsWith('zh');
		const deviceLabel = deviceInfo.marketName !== ''
			? deviceInfo.marketName
			: this.localizedText($r('app.string.pair_device_fallback'), 'HarmonyOS 设备', 'HarmonyOS device');
		this.pushPairSession = startPushPairRequest(endpoint, deviceLabel, {
			onPending: (info: PairPushPendingInfo): void => {
				this.pushPairCode = info.verifyCode;
				this.pushPairExpiresAt = info.expiresAt;
				this.pushPairRemainingSec = Math.max(0, Math.ceil((info.expiresAt - Date.now()) / 1000));
				this.pushPairPhase = 'pending';
				this.stopPushPairTimers();
				this.pushPairTimer = setInterval(() => {
					const rem = Math.max(0, Math.ceil((this.pushPairExpiresAt - Date.now()) / 1000));
					this.pushPairRemainingSec = rem;
					if (rem <= 0) {
						this.stopPushPairTimers();
					}
				}, 1000);
			},
			onApproved: (webLink: string): void => {
				this.pushPairSession = null;
				this.stopPushPairTimers();
				triggerHaptic('confirm');
				this.pushPairPhase = 'approved';
				void (async (): Promise<void> => {
					const authOk = await this.verifyConnectionAuth();
					if (!authOk) {
						this.cancelPushPair();
						return;
					}
					this.pushPairApproveTimer = setTimeout(() => {
						this.pushPairApproveTimer = -1;
						this.pushPairPhase = 'idle';
						this.pushPairHost = null;
						const js = `window.__musepiConnectLink && window.__musepiConnectLink(${JSON.stringify(webLink)}, "")`;
						this.runPageJs(js, 'push pair link');
					}, 380);
				})();
			},
			onRejected: (reason: string): void => {
				this.pushPairSession = null;
				this.stopPushPairTimers();
				triggerHaptic('error');
				this.pushPairError = reason;
				this.pushPairPhase = 'rejected';
			},
			onExpired: (): void => {
				this.pushPairSession = null;
				this.stopPushPairTimers();
				triggerHaptic('error');
				this.pushPairPhase = 'expired';
			},
			onUnsupported: (): void => {
				this.pushPairSession = null;
				this.stopPushPairTimers();
				const msg = this.localizedText(
					$r('app.string.pair_push_unsupported'),
					'该电脑版本暂不支持一键弹窗，已切回 6 位配对码',
					'This computer requires a 6-digit pair code',
				);
				this.fallbackPushPairToCode(host, msg);
			},
			onError: (message: string): void => {
				this.pushPairSession = null;
				this.stopPushPairTimers();
				triggerHaptic('error');
				this.pushPairError = message;
				this.pushPairPhase = 'error';
			},
		}, isZh);
	}

	/**
	 * Connect directly to a running local Linux loopback daemon without any
	 * pairing code or E2E key. Delivered via `window.__harmonyDeepLink` so
	 * client-core's top-level `App` handles it regardless of active tab.
	 */
	private connectLocalLinux(wsUrl: string, port: number): void {
		this.rememberLastPairHost(`127.0.0.1:${port}`);
		this.pendingDirectLinkUrl = '';
		void deleteCredential(DAEMON_DIRECT_CRED_KEY);
		if (PrefsStore.get('everBound', '0') !== '1') {
			PrefsStore.set('everBound', '1');
			this.everBound = true;
		}
		this.settingsOpen = false;
		this.activateTab(1);
		const deepLink = `musepi://connect?link=${encodeURIComponent(wsUrl)}`;
		this.runPageJs(`window.__harmonyDeepLink && window.__harmonyDeepLink(${JSON.stringify(deepLink)})`,
			'local linux connect');
	}

	/** Jump straight to Native Settings → Code Workbench / Local Linux Runtime. */
	private openWorkbenchSettings(): void {
		this.settingsPage = 'workbench';
		this.activateTab(2);
	}

	/** Right-edge width (vp) reserved for the floating PC 3-button cluster. */
	private titleButtonsReserve(): number {
		if (!this.window.decorHidden || !this.freeformWindow) {
			return 0;
		}
		return Math.max(this.window.titleButtonWidthVp, 128);
	}

	private applySystemBarStyle(dark: boolean): void {
		const win = this.hostWindow;
		if (!win) return;
		const palette = activeThemePalette(this.themePalette, dark);
		try {
			win.setWindowBackgroundColor(palette !== null ? palette.bg : (dark ? '#0B0E14' : '#FAF7FC'));
		} catch (e) {
			console.warn(`[musepi] window background color failed: ${JSON.stringify(e)}`);
		}
		try {
			win.setDecorButtonStyle({
				colorMode: dark
					? ConfigurationConstant.ColorMode.COLOR_MODE_DARK
					: ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT,
				buttonBackgroundSize: 28,
				buttonIconSize: 20,
				spacingBetweenButtons: 10,
				closeButtonRightMargin: 16,
			});
		} catch (e) {
			console.warn(`[musepi] decor button style failed: ${JSON.stringify(e)}`);
		}
		win.setWindowSystemBarProperties({
			statusBarColor: '#00000000',
			statusBarContentColor: dark ? '#E5FFFFFF' : '#FF1A1A1A',
			navigationBarColor: '#00000000',
			navigationBarContentColor: dark ? '#E5FFFFFF' : '#FF1A1A1A',
		}).catch((e: BusinessError) => {
			console.warn(`[musepi] system bar style failed: ${JSON.stringify(e)}`);
		});
	}

	/**
	 * App-level grant for one device permission.
	 *
	 * The system dialog carries the reason declared for the permission in
	 * `module.json5`, so the caller has to name the permission it actually
	 * needs: a voice-only capture request that asked for CAMERA made the
	 * microphone dialog explain QR scanning.
	 *
	 * An existing grant is checked first: `requestPermissionsFromUser()`
	 * returns -1 without a dialog once the user has denied it, which surfaced
	 * as a silent NotAllowedError on the page.
	 */
	private async ensurePermission(permission: Permissions): Promise<boolean> {
		try {
			const ctx = this.getUIContext().getHostContext();
			if (!ctx) return false;
			const atManager = abilityAccessCtrl.createAtManager();
			try {
				const status = atManager.checkAccessTokenSync(ctx.applicationInfo.accessTokenId, permission);
				if (status === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED) {
					return true;
				}
			} catch {
				// checkAccessTokenSync unavailable — fall through to the request
			}
			const result = await atManager.requestPermissionsFromUser(ctx, [permission]);
			return result.authResults.length > 0 && result.authResults[0] === 0;
		} catch (e) {
			console.warn(`[musepi] ${permission} request failed: ${JSON.stringify(e)}`);
			return false;
		}
	}

	/**
	 * Camera grant for the QR scanner.
	 *
	 * ArkWeb needs BOTH the app-level CAMERA user grant and the web
	 * PermissionRequest grant before getUserMedia can feed the scanner; only
	 * our private bundled origin is ever granted, so a remote page cannot
	 * reach device resources through this shell.
	 */
	private async ensureCameraPermission(): Promise<boolean> {
		const granted = await this.ensurePermission('ohos.permission.CAMERA');
		this.cameraAuthResult = granted ? '[0]' : '[-1]';
		return granted;
	}

	/** Microphone grant for voice input. Same two-gate rule as the camera: this
	 *  is the user's decision, `onPermissionRequest` is the page's. */
	private ensureMicrophonePermission(): Promise<boolean> {
		return this.ensurePermission('ohos.permission.MICROPHONE');
	}

	/**
	 * Resolve one web capture request against the app-level grants.
	 *
	 * `getAccessibleResource()` returns every device the page asked for in one
	 * list, but each entry is a separate HarmonyOS permission with its own
	 * dialog: the request is answered per resource, and a resource the user
	 * refused denies the whole request (ArkWeb has no per-resource deny, and
	 * `getUserMedia` treats a partial grant as a failed stream).
	 */
	private async grantWebCapture(request: PermissionRequest, resources: string[],
		needsCamera: boolean, needsMic: boolean): Promise<void> {
		try {
			const cameraGranted = !needsCamera || await this.ensureCameraPermission();
			const micGranted = !needsMic || await this.ensureMicrophonePermission();
			if (!cameraGranted || !micGranted) {
				request.deny();
				return;
			}
			request.grant(resources);
		} catch (e) {
			console.warn(`[musepi] capture grant failed: ${JSON.stringify(e)}`);
			request.deny();
		}
	}

	/**
	 * Opens the system permission page for the camera. Used when the user has
	 * already denied the dialog: from then on HarmonyOS returns -1 without
	 * showing it again, so the page needs an explicit way back in.
	 */
	openCameraSettings(): void {
		const ctx = this.getUIContext().getHostContext();
		if (!ctx) return;
		abilityAccessCtrl.createAtManager()
			.requestPermissionOnSetting(ctx, ['ohos.permission.CAMERA'])
			.catch((e: BusinessError) => {
				console.warn(`[musepi] open camera settings failed: ${JSON.stringify(e)}`);
			});
	}

	/** Diagnostic readout: what origin asked for the camera, and the shell's
	 *  last camera decision (`[0]` granted, `[-1]` not). Empty strings when
	 *  nothing has asked yet. */
	getCameraDiagnostics(): string {
		return JSON.stringify({
			origin: this.cameraOrigin,
			auth: this.cameraAuthResult,
		});
	}

	private getBadge(): string {
		return JSON.stringify({ count: this.badgeCount });
	}

	private setBadgeCount(count: number): void {
		this.badgeCount = count;
		// Launcher badge support varies by device; a rejected promise just
		// leaves the number web-side, which is where it is displayed.
		notificationManager.setBadgeNumber(count).catch((e: BusinessError) => {
			console.warn(`[musepi] badge update failed: ${JSON.stringify(e)}`);
		});
	}

	private clearBadge(): void {
		this.setBadgeCount(0);
	}

	/**
	 * System notification — the only channel that reaches the user while the app
	 * is away.
	 *
	 * The backgrounded websocket does not survive: the platform cuts TCP for an
	 * app without a working long task (measured on device, see
	 * EntryAbility.startContinuousTask), so "the agent finished" cannot be
	 * delivered through the session socket. It is delivered here instead.
	 *
	 * Authorization follows the documented order — check, then ask once via
	 * `requestEnableNotification`, and stop asking if the user declines; the
	 * second attempt belongs to the notification settings dialog the UI opens.
	 */
	private notify(title: string, text: string, uri?: string, notifyId?: number): void {
		const heading = title.trim() || 'MusePi';
		const body = text.trim();
		if (body === '') {
			return;
		}
		const id = typeof notifyId === 'number' && Number.isFinite(notifyId) && notifyId > 0 ? Math.floor(notifyId) : this.notifyId;
		const tapUri = (uri ?? '').trim() !== '' ? (uri ?? '').trim() : 'musepi://chat';
		void this.publishNotification(id, heading, body, tapUri, []);
	}

	private async publishNotification(
		id: number,
		heading: string,
		body: string,
		tapUri: string,
		actionButtons: Array<notificationManager.NotificationActionButton>,
	): Promise<void> {
		const request: notificationManager.NotificationRequest = {
			id: id,
			notificationSlotType: notificationManager.SlotType.SOCIAL_COMMUNICATION,
			content: {
				notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
				normal: { title: heading, text: body },
			},
		};
		const tapAgent = await this.buildWantAgent(tapUri, id);
		if (tapAgent !== undefined) {
			request.wantAgent = tapAgent;
		}
		if (actionButtons.length > 0) {
			request.actionButtons = actionButtons;
		}
		const publish = (): void => {
			notificationManager.publish(request).catch((e: BusinessError) => {
				console.warn(`[musepi] notify failed: ${JSON.stringify(e)}`);
			});
		};
		// The authorization belongs to the settings switch, not to this call.
		// Asking here made "allow notifications" meaningless: with the switch
		// off, publishing still raised the system prompt and a notification
		// appeared. Whoever wants the grant asks for it, once, from the switch.
		notificationManager.isNotificationEnabled()
			.then((enabled: boolean) => {
				if (enabled) {
					publish();
				}
			})
			.catch((e: BusinessError) => {
				console.warn(`[musepi] notify state unknown: ${JSON.stringify(e)}`);
			});
	}

	private async buildWantAgent(deepLinkUri: string, requestCode: number): Promise<WantAgent | undefined> {
		const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
		if (ctx === undefined) {
			return undefined;
		}
		try {
			const info: wantAgent.WantAgentInfo = {
				wants: [
					{
						bundleName: ctx.abilityInfo.bundleName,
						abilityName: ctx.abilityInfo.name,
						uri: deepLinkUri,
					},
				],
				actionType: wantAgent.OperationType.START_ABILITY,
				requestCode: requestCode,
				wantAgentFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG],
			};
			return await wantAgent.getWantAgent(info);
		} catch (_e) {
			return undefined;
		}
	}

	/**
	 * Page → native: one tactile pulse. Clamped to a short tap so a wild
	 * pattern from the page can never buzz for seconds; failure is logged,
	 * never thrown back into the page.
	 */
	vibrate(ms: number): void {
		const duration = Math.min(500, Math.max(1, Math.round(ms)));
		// `startVibration` is the current API; the duration overloads of
		// `vibrate()` are deprecated since API 9.
		vibrator.startVibration({ type: 'time', duration: duration }, { usage: 'touch' })
			.catch((e: BusinessError) => {
				console.warn(`[musepi] vibrate failed: ${JSON.stringify(e)}`);
			});
	}

	/** The standard shell tap: tab switches, send, mic — native preset haptic. */
	private tapHaptic(): void {
		triggerHaptic('tap');
	}

	/** Complete onboarding with chosen work mode and notification preference. */
	private completeOnboarding(workMode: string, notificationsEnabled: boolean): void {
		PrefsStore.set('onboardingDone', '1');
		PrefsStore.set('workMode', workMode);
		PrefsStore.set('notifyOnFinish', notificationsEnabled ? '1' : '0');
		if (notificationsEnabled) {
			const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
			if (ctx !== undefined) {
				notificationManager.requestEnableNotification(ctx).catch(() => {});
			}
		}
		this.onboardingHeroGeoId = 'muse_onboarding_hero';
		this.getUIContext().animateTo({
			curve: motionSpatialDefault(),
			onFinish: () => {
				this.onboardingHeroGeoId = '';
			},
		}, () => {
			this.onboardingOpen = false;
			if (workMode === 'local-workbench') {
				this.settingsPage = 'workbench';
				this.settingsOpen = true;
				this.activeTab = 2;
			} else {
				this.settingsOpen = false;
				this.activeTab = 0;
			}
		});
		this.tabsController.changeIndex(workMode === 'local-workbench' ? 2 : 0);
	}

	/** Skip onboarding and transition smoothly to the Connect screen. */
	private skipOnboarding(): void {
		PrefsStore.set('onboardingDone', '1');
		this.onboardingHeroGeoId = 'muse_onboarding_hero';
		this.getUIContext().animateTo({
			curve: motionSpatialDefault(),
			onFinish: () => {
				this.onboardingHeroGeoId = '';
			},
		}, () => {
			this.onboardingOpen = false;
		});
	}

	/** Re-open the 3-slide native onboarding walkthrough from Settings. */
	private replayOnboarding(): void {
		this.onboardingHeroGeoId = 'muse_onboarding_hero';
		this.getUIContext().animateTo({
			curve: motionSpatialDefault(),
		}, () => {
			this.settingsOpen = false;
			this.onboardingOpen = true;
		});
	}

	/** Alive feedback when the user taps the already-active tab: bounce trigger,
	 *  brief spring micro-nudge, and crisp `'tick'` preset haptic. */
	private triggerSameTabFeedback(index: number): void {
		triggerHaptic('tick');
		const gen = ++this.tabNudgeGen;
		this.getUIContext().animateTo({ curve: motionSpatialFast() }, () => {
			this.bumpTabEffect(index);
			this.tabNudgeIndex = index;
		});
		setTimeout(() => {
			if (gen === this.tabNudgeGen) {
				this.getUIContext().animateTo({ curve: motionSpatialFast() }, () => {
					this.tabNudgeIndex = -1;
				});
			}
		}, 140);
	}

	/**
	 * Page → native: write plain text to the system clipboard. Resolves
	 * false on failure (the page falls through to its DOM copy path);
	 * rejecting into the WebView would surface as an unhandled bridge error.
	 */
	async setClipboard(text: string): Promise<boolean> {
		try {
			const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
			await pasteboard.getSystemPasteboard().setData(data);
			return true;
		} catch (e) {
			console.warn(`[musepi] clipboard write failed: ${JSON.stringify(e)}`);
			return false;
		}
	}

	async getImageSrCapability(): Promise<string> {
		return await imageSrService.capabilityJson();
	}

	async superResolveImage(dataUrl: string): Promise<string> {
		return await imageSrService.superResolve(dataUrl);
	}

	cancelImageSr(): void {
		imageSrService.cancel();
	}

	/**
	 * Live View（实况窗）— the status-bar capsule and lock-screen/notification card
	 * that keeps a running agent session visible while the app is in the background.
	 *
	 * Honest platform note: HarmonyOS gates public system Live View display behind
	 * AppGallery Connect scenario approval for `MUSEPI_AGENT_SESSION` plus the
	 * user's Live View permission (`liveViewManager.isLiveViewEnabled()`). When
	 * either gate is closed, calls settle cleanly as no-ops while keeping the full
	 * start / update / stop lifecycle and payload contract ready.
	 */
	private localizedText(res: Resource, fallbackZh: string, fallbackEn: string): string {
		const isZh = PrefsStore.get('locale', 'zh-CN').startsWith('zh');
		try {
			const mgr = this.getUIContext().getHostContext()?.resourceManager;
			if (mgr !== undefined) {
				const text = mgr.getStringSync(res.id);
				if (text !== '') {
					return text;
				}
			}
		} catch (_e) {
			// Fall back to explicit bilingual copy if resource manager is unavailable.
		}
		return isZh ? fallbackZh : fallbackEn;
	}

	private syncLiveView(
		active: boolean,
		title: string,
		detail: string,
		phase: string = 'thinking',
		approvalJson: string = '',
	): void {
		const safeTitle = title.trim() !== '' ? title.trim() : (this.activeHostLabel() !== '' ? this.activeHostLabel() : 'MusePi');
		const workingText = this.localizedText($r('app.string.live_view_working'), '智能体正在处理任务…', 'Agent is working…');
		const doneText = this.localizedText($r('app.string.live_view_done'), '已完成', 'Done');
		const safeDetail = detail.trim() !== '' ? detail.trim() : (active ? workingText : doneText);
		const nextPhase = active ? (phase.trim() !== '' ? phase.trim() : 'thinking') : 'done';
		const prevPhase = this.liveViewPhase;
		const wasRunning = this.liveViewRunning;
		this.liveViewLastTitle = safeTitle;
		this.liveViewLastDetail = safeDetail;
		this.liveViewPhase = nextPhase;
		if (active) {
			if (nextPhase === 'approval' && prevPhase !== 'approval') {
				triggerHaptic('warning');
				void this.publishApprovalNotification(safeTitle, safeDetail, approvalJson);
			} else if (nextPhase !== 'approval' && prevPhase === 'approval') {
				this.cancelApprovalNotification();
			}
			if (!this.liveViewRunning) {
				this.liveViewRunning = true;
				this.liveViewStartedAtMs = Date.now();
				this.liveViewStepCount = 1;
				void this.pushLiveView(safeTitle, safeDetail, false, nextPhase);
			} else {
				this.liveViewStepCount += 1;
				void this.pushLiveView(safeTitle, safeDetail, false, nextPhase);
			}
			return;
		}
		if (!wasRunning && !this.liveViewStarted) {
			return;
		}
		this.liveViewRunning = false;
		this.cancelApprovalNotification();
		if (wasRunning && nextPhase === 'done') {
			triggerHaptic('success');
		}
		void this.pushLiveView(safeTitle, safeDetail, true, nextPhase);
	}

	private parseApprovalSnapshot(raw: string): ApprovalSnapshot | null {
		const trimmed = raw.trim();
		if (trimmed === '') {
			return null;
		}
		try {
			const parsed = JSON.parse(trimmed) as Record<string, Object>;
			const requestId = typeof parsed['requestId'] === 'string' ? (parsed['requestId'] as string).trim() : '';
			if (requestId === '') {
				return null;
			}
			const approveLabel = typeof parsed['approveLabel'] === 'string' ? (parsed['approveLabel'] as string).trim() : '';
			const denyLabel = typeof parsed['denyLabel'] === 'string' ? (parsed['denyLabel'] as string).trim() : '';
			return { requestId: requestId, approveLabel: approveLabel, denyLabel: denyLabel };
		} catch (_e) {
			return null;
		}
	}

	private async publishApprovalNotification(title: string, detail: string, approvalJson: string): Promise<void> {
		const snap = this.parseApprovalSnapshot(approvalJson);
		if (snap === null) {
			return;
		}
		this.lastApprovalRequestId = snap.requestId;
		const approveTitle = snap.approveLabel !== ''
			? snap.approveLabel
			: this.localizedText($r('app.string.approval_approve'), '批准', 'Approve');
		const denyTitle = snap.denyLabel !== ''
			? snap.denyLabel
			: this.localizedText($r('app.string.approval_deny'), '拒绝', 'Deny');
		const approveUri = `musepi://approval?requestId=${encodeURIComponent(snap.requestId)}&approve=1`;
		const denyUri = `musepi://approval?requestId=${encodeURIComponent(snap.requestId)}&approve=0`;
		const approveAgent = await this.buildWantAgent(approveUri, this.approvalNotifyId + 1);
		const denyAgent = await this.buildWantAgent(denyUri, this.approvalNotifyId + 2);
		const buttons: Array<notificationManager.NotificationActionButton> = [];
		if (approveAgent !== undefined) {
			const approveBtn: notificationManager.NotificationActionButton = {
				title: approveTitle,
				wantAgent: approveAgent,
			};
			buttons.push(approveBtn);
		}
		if (denyAgent !== undefined) {
			const denyBtn: notificationManager.NotificationActionButton = {
				title: denyTitle,
				wantAgent: denyAgent,
			};
			buttons.push(denyBtn);
		}
		const heading = title.trim() !== '' ? title.trim() : 'MusePi';
		const body = detail.trim() !== ''
			? detail.trim()
			: this.localizedText($r('app.string.header_phase_approval'), '待审批', 'Approval required');
		await this.publishNotification(
			this.approvalNotifyId,
			heading,
			body,
			'musepi://sessions?focus=approval',
			buttons,
		);
	}

	private cancelApprovalNotification(): void {
		if (this.lastApprovalRequestId === '') {
			return;
		}
		this.lastApprovalRequestId = '';
		notificationManager.cancel(this.approvalNotifyId).catch((e: BusinessError) => {
			console.warn(`[musepi] approval notify cancel failed: ${JSON.stringify(e)}`);
		});
	}

	private async buildLiveViewWantAgent(deepLinkUri: string = 'musepi://sessions'): Promise<WantAgent | undefined> {
		const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
		if (ctx === undefined) {
			return undefined;
		}
		try {
			const info: wantAgent.WantAgentInfo = {
				wants: [
					{
						bundleName: ctx.abilityInfo.bundleName,
						abilityName: ctx.abilityInfo.name,
						uri: deepLinkUri,
					},
				],
				actionType: wantAgent.OperationType.START_ABILITY,
				requestCode: this.liveViewId,
				wantAgentFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG],
			};
			return await wantAgent.getWantAgent(info);
		} catch (_e) {
			return undefined;
		}
	}

	private async pushLiveView(title: string, detail: string, stop: boolean, phase: string = 'thinking'): Promise<void> {
		const elapsedMs = this.liveViewStartedAtMs > 0 ? Math.max(0, Date.now() - this.liveViewStartedAtMs) : 0;
		const elapsedLabel = formatLiveViewElapsed(elapsedMs);
		const progress = computeLiveViewProgress(this.liveViewStepCount, stop);
		const visual = resolveLiveViewPhaseVisual(phase, stop);
		const clickAgent = await this.buildLiveViewWantAgent(visual.deepLinkUri);
		const nextSeq = ++this.liveViewSequence;
		const statusLine = stop
			? `${truncateLiveViewText(detail, 48)} · ${elapsedLabel}`
			: `${truncateLiveViewText(detail, 48)} · ${elapsedLabel}`;

		const progressLayout: liveViewManager.ProgressLayout = {
			layoutType: liveViewManager.LayoutType.LAYOUT_TYPE_PROGRESS,
			progress: progress,
			color: visual.progressColor,
			backgroundColor: '#26FFFFFF',
			lineType: liveViewManager.LineType.LINE_TYPE_NORMAL_SOLID_LINE,
		};
		const doneLabel = this.localizedText($r('app.string.live_view_done'), '已完成', 'Done');
		const capsule: liveViewManager.TextCapsule = {
			type: liveViewManager.CapsuleType.CAPSULE_TYPE_TEXT,
			status: stop ? -1 : 1,
			backgroundColor: visual.capsuleBg,
			title: truncateLiveViewText(title, 20),
			content: stop ? doneLabel : truncateLiveViewText(detail, 18),
			isContentDisplayed: true,
		};
		const view: liveViewManager.LiveView = {
			id: this.liveViewId,
			event: MUSEPI_LIVE_VIEW_EVENT,
			sequence: nextSeq,
			isMute: visual.isMute,
			timer: {
				time: elapsedMs,
				isCountdown: false,
				isPaused: stop,
			},
			liveViewData: {
				primary: {
					title: truncateLiveViewText(title, 44),
					content: [{ text: statusLine }],
					keepTime: stop ? 0 : 15,
					clickAction: clickAgent,
					extensionData: {
						type: liveViewManager.ExtensionType.EXTENSION_TYPE_CAPSULE_TEXT,
						text: stop ? doneLabel : `${progress}%`,
					},
					layoutData: progressLayout,
				},
				capsule: capsule,
			},
		};
		if (this.apiLevel >= 26) {
			view.lifeCycleMode = liveViewManager.LifeCycleMode.AUTO_STOP_WHEN_APP_TERMINATE;
		}
		try {
			const enabled = await liveViewManager.isLiveViewEnabled();
			if (!enabled) {
				if (stop) {
					this.liveViewStarted = false;
					this.liveViewStartedAtMs = 0;
					this.liveViewStepCount = 0;
				}
				return;
			}
			if (stop) {
				await liveViewManager.stopLiveView(view);
				this.liveViewStarted = false;
				this.liveViewStartedAtMs = 0;
				this.liveViewStepCount = 0;
			} else if (this.liveViewStarted) {
				await liveViewManager.updateLiveView(view);
			} else {
				await liveViewManager.startLiveView(view);
				this.liveViewStarted = true;
			}
		} catch (e) {
			if (stop) {
				this.liveViewStarted = false;
				this.liveViewStartedAtMs = 0;
				this.liveViewStepCount = 0;
			}
			// Missing AppGallery Connect scenario entitlement (`MUSEPI_AGENT_SESSION`) or unsupported device.
			console.warn(`[musepi] live view skipped: ${JSON.stringify(e)}`);
		}
	}

	private consumeDeepLink(): string {
		const uri = this.window.pendingDeepLink;
		if (uri !== '') {
			this.window.pendingDeepLink = '';
		}
		return uri;
	}

	private consumePendingShare(): string {
		const drained = drainShareQueue(this.window.pendingShareJson);
		try {
			const parsed = JSON.parse(drained) as Record<string, Object>;
			this.window.pendingShareJson = typeof parsed['remaining'] === 'string' ? parsed['remaining'] as string : '[]';
			return JSON.stringify(parsed['items'] ?? []);
		} catch (_e) {
			this.window.pendingShareJson = '[]';
			return '[]';
		}
	}

	private consumePendingApprovalAction(): string {
		const shifted = shiftApprovalJson(this.window.pendingApprovalJson);
		try {
			const parsed = JSON.parse(shifted) as Record<string, Object>;
			this.window.pendingApprovalJson = typeof parsed['remaining'] === 'string' ? parsed['remaining'] as string : '[]';
			const action = parsed['action'];
			if (action === '' || action === undefined || action === null) {
				return '';
			}
			return JSON.stringify(action);
		} catch (_e) {
			this.window.pendingApprovalJson = '[]';
			return '';
		}
	}

	private pushShareAvailable(): void {
		if (!this.webReady) {
			return;
		}
		try {
			this.controller.runJavaScript('window.dispatchEvent(new Event("musepi:share-available"))');
		} catch (_e) {
			// Page not ready; consumePendingShare still drains on the next setup.
		}
	}

	private pushApprovalAvailable(): void {
		if (!this.webReady) {
			return;
		}
		try {
			this.controller.runJavaScript('window.dispatchEvent(new Event("musepi:approval-action"))');
		} catch (_e) {
			// Page not ready; consumePendingApprovalAction still drains on mount.
		}
	}

	/**
	 * Page → native: mirror the page's destination in the bottom tab bar.
	 * The page owns connect/session state, so it decides which destination is
	 * active; the bar only reflects it (and stays silent about the echo).
	 */
	setActiveTab(index: number): void {
		if (index < 0 || index > 2) {
			return;
		}
		this.webTab = index;
		if (this.settingsOpen) {
			// The overlay owns the screen; the bar keeps pointing at it.
			return;
		}
		if (index === this.activeTab) {
			return;
		}
		this.tabFromPage = true;
		this.activeTab = index;
		this.bumpTabEffect(index);
		this.tabsController.changeIndex(index);
	}

	private bumpTabEffect(index: number): void {
		if (index === 0) {
			this.tabTriggerConnect = this.tabTriggerConnect < 0 ? 1 : this.tabTriggerConnect + 1;
		} else if (index === 1) {
			this.tabTriggerChat = this.tabTriggerChat < 0 ? 1 : this.tabTriggerChat + 1;
		} else if (index === 2) {
			this.tabTriggerSettings = this.tabTriggerSettings < 0 ? 1 : this.tabTriggerSettings + 1;
		}
	}

	private tabEffectTrigger(index: number): number {
		if (index === 0) {
			return this.tabTriggerConnect;
		}
		if (index === 1) {
			return this.tabTriggerChat;
		}
		return this.tabTriggerSettings;
	}

	private tabSymbolFor(index: number, active: boolean): Resource {
		if (index === 0) {
			return active ? $r('sys.symbol.desktop_fill') : $r('sys.symbol.desktop');
		}
		if (index === 1) {
			return active ? $r('sys.symbol.message_fill') : $r('sys.symbol.message');
		}
		return active ? $r('sys.symbol.gearshape_fill') : $r('sys.symbol.gearshape');
	}

	/**
	 * One destination switch from the chrome (rail or bottom bar).
	 *
	 * Settings is a native overlay: it never moves the WebView, so the bar keeps
	 * highlighting 设置 while the page stays on whatever it was showing. Every
	 * other destination restores the highlight to the page's real tab.
	 */
	private activateTab(index: number): void {
		if (index < 0 || index > 2) {
			return;
		}
		if (index === 2) {
			if (this.settingsOpen && this.activeTab === 2) {
				this.triggerSameTabFeedback(2);
				return;
			}
			// The settings overlay gets the same beat as a tab switch: it is a
			// destination, not a modal, so it arrives rather than appearing. The
			// panel's own `transition` runs on mount; `animateTo` is what makes the
			// state change and that transition land in one frame.
			this.getUIContext().animateTo({ duration: TAB_SWITCH_MS, curve: Curve.FastOutSlowIn }, () => {
				this.settingsOpen = true;
				this.activeTab = 2;
				this.bumpTabEffect(2);
			});
			this.tabsController.changeIndex(2);
			return;
		}
		const wasSettings = this.settingsOpen;
		if (!wasSettings && index === this.activeTab) {
			this.triggerSameTabFeedback(index);
			return;
		}
		// A tab switch is a page change, so it gets the platform's own beat:
		// opacity plus the small horizontal travel HarmonyOS uses between
		// destinations. Without the wrapper the two screens swapped on one frame,
		// which reads as a redraw rather than a move.
		this.getUIContext().animateTo({ duration: TAB_SWITCH_MS, curve: Curve.FastOutSlowIn }, () => {
			this.settingsOpen = false;
			this.activeTab = index;
			this.webTab = index;
			this.bumpTabEffect(index);
		});
		this.tabsController.changeIndex(index);
		this.pushTab(index);
	}

	/** Closing the overlay returns the bar to the page's own destination, and
	 *  the next open starts on the hub again (the state used to reset by
	 *  unmounting with the overlay). */
	@Monitor('settingsOpen')
	onSettingsOpenChanged(): void {
		if (this.settingsOpen) {
			return;
		}
		this.settingsPage = 'hub';
		if (this.activeTab !== this.webTab) {
			this.activeTab = this.webTab;
			this.tabsController.changeIndex(this.webTab);
		}
	}

	/* ---- preferences ---------------------------------------------------- */

	/** Every stored preference, for the page to adopt on mount. */
	getPrefs(): string {
		return PrefsStore.snapshot(PREF_KEYS);
	}

	/**
	 * Page → native mirror of one preference.
	 *
	 * Android still writes these from the WebView; HarmonyOS writes them here.
	 * Keeping the write path in one place means the store never disagrees with
	 * what the page is rendering.
	 */
	setPref(key: string, value: string): void {
		if (PREF_KEYS.indexOf(key) < 0) {
			return;
		}
		PrefsStore.set(key, value);
		if (key === 'tabBarMaterial') {
			this.materialStyle = Number(value);
		}
		if (key === 'fontScale') {
			this.nativeFontScaleStep = effectiveFontScaleStep(value, this.fontFollowSystem, this.window.systemFontScale);
		}
		if (key === 'fontFollowSystem') {
			this.fontFollowSystem = value === '1';
			this.nativeFontScaleStep = effectiveFontScaleStep(
				PrefsStore.get('fontScale', '15'),
				this.fontFollowSystem,
				this.window.systemFontScale,
			);
		}
		if (key === 'locale') {
			applyAppLanguage(this.getUIContext().getHostContext(), value);
			this.loadAccessibilityLabels();
		}
	}

	/**
	 * Native → page: apply one preference.
	 *
	 * The theme flips the shell's own surfaces too, and it must not wait for
	 * the page to re-emit `setThemeColor` — a light settings page over a dark
	 * rail is exactly the mismatch that looks like a bug. The page remains the
	 * renderer; the shell only takes the value it just wrote.
	 *
	 * The bar material is the same rule in the other direction: the bar is
	 * native, so the settings page's own choice has to reach `currentMaterial`
	 * immediately. Only the page echoes `setTabBarMaterial`, which is the
	 * WebView's path — waiting for it left the pill on the old thickness until
	 * the next launch.
	 */
	private applyPref(key: string, value: string): void {
		if (key === 'theme') {
			const nextDark = value === 'dark' || (value === 'system' && this.window.systemColorMode === 'dark');
			this.animateThemeDarkFlip(nextDark);
			this.applyAppColorModeForPref(value, nextDark);
			this.applySystemBarStyle(nextDark);
		}
		if (key === 'tabBarMaterial') {
			const style = Number(value);
			if (style >= 0 && style <= 3) {
				this.materialStyle = style;
			}
		}
		if (key === 'fontScale') {
			// Same rule as the bar material above: the choice was made on a
			// native surface, so the native type follows it now, not on the
			// next launch. The page still gets the push below.
			this.nativeFontScaleStep = effectiveFontScaleStep(value, this.fontFollowSystem, this.window.systemFontScale);
		}
		if (key === 'fontFollowSystem') {
			this.fontFollowSystem = value === '1';
			const resolved = effectiveFontScaleStep(
				PrefsStore.get('fontScale', '15'),
				this.fontFollowSystem,
				this.window.systemFontScale,
			);
			this.nativeFontScaleStep = resolved;
			this.runPageJs(
				`window.__musepiPref && window.__musepiPref("fontScale", ${JSON.stringify(`${resolved}`)})`,
				'font follow system',
			);
		}
		if (key === 'locale') {
			applyAppLanguage(this.getUIContext().getHostContext(), value);
			this.loadAccessibilityLabels();
		}
		const js = `window.__musepiPref && window.__musepiPref(${JSON.stringify(key)}, ${JSON.stringify(value)})`;
		this.runPageJs(js, 'pref');
	}

	/** Page → native: the resolved colour of each accent preset. */
	setAccentPalette(json: string): void {
		this.accentPalette = json;
	}

	/** Page → native: full surface palette for native shell fusion & cold-launch match. */
	setThemePalette(json: string): void {
		const parsed = parseThemeSurfacePalette(json);
		if (parsed === null) {
			if (this.themePalette === null) {
				PrefsStore.set(THEME_PALETTE_PREF_KEY, '');
				return;
			}
			this.themePalette = null;
			PrefsStore.set(THEME_PALETTE_PREF_KEY, '');
			this.applySystemBarStyle(this.window.themeDark);
			return;
		}
		if (isSameThemePalette(this.themePalette, parsed)) {
			return;
		}
		if (this.isReducedMotionEnabled()) {
			this.themePalette = parsed;
		} else {
			try {
				this.getUIContext().animateTo({ duration: 260, curve: Curve.EaseInOut }, (): void => {
					this.themePalette = parsed;
				});
			} catch (_e) {
				this.themePalette = parsed;
			}
		}
		PrefsStore.set(THEME_PALETTE_PREF_KEY, JSON.stringify(parsed));
		if (parsed.dark === this.window.themeDark) {
			this.accentHex = parsed.accent;
			this.applySystemBarStyle(this.window.themeDark);
		}
	}

	private activePalette(): HarmonyThemeSurfacePalette | null {
		return activeThemePalette(this.themePalette, this.window.themeDark);
	}

	private activeAccentHex(): string {
		const palette = this.activePalette();
		return palette !== null ? palette.accent : this.accentHex;
	}

	private windowRootBg(): ResourceColor {
		const palette = this.activePalette();
		return palette !== null ? palette.bg : (this.window.themeDark ? '#0B0E14' : '#FAF7FC');
	}

	private sidebarSurfaceBg(): ResourceColor {
		const palette = this.activePalette();
		if (palette !== null) {
			return themeHexWithAlpha(palette.sidebar, this.window.themeDark ? 0.42 : 0.36);
		}
		return this.window.themeDark ? '#2E0C0E12' : '#26F5F2EC';
	}

	/**
	 * Native settings → page: a custom accent colour.
	 *
	 * Not a preference push: `accent = custom` says nothing about WHICH colour,
	 * and the page derives the whole family from that colour (OKLCH). The page
	 * owns the derivation, so it gets the hex and runs its own picker's apply
	 * path — one code path, one veil, one store write.
	 */
	private applyCustomAccent(hex: string): void {
		this.setAccentColor(hex);
		const js = `window.__musepiCustomAccent && window.__musepiCustomAccent(${JSON.stringify(hex)})`;
		this.runPageJs(js, 'custom accent');
	}

	private clearSettingsAgentTimer(): void {
		if (this.settingsAgentTimer !== -1) {
			clearTimeout(this.settingsAgentTimer);
			this.settingsAgentTimer = -1;
		}
	}

	private emitSettingsAgentResult(json: string): void {
		this.clearSettingsAgentTimer();
		this.settingsAgentResultJson = json;
		this.settingsAgentResultSeq += 1;
	}

	private cancelSettingsAgent(): void {
		this.settingsAgentReqGen += 1;
		this.settingsAgentReqId = '';
		this.clearSettingsAgentTimer();
	}

	private reportSettingsAgentResult(json: string, requestId: string): void {
		if (requestId === '' || requestId !== this.settingsAgentReqId) {
			return;
		}
		this.settingsAgentReqId = '';
		this.emitSettingsAgentResult(json);
	}

	/** Route an explicit settings-search prompt to the connected daemon WebView bridge with real JSON/status callback. */
	private askSettingsAgent(prompt: string, model: string): void {
		const trimmed = prompt.trim();
		if (trimmed === '') {
			return;
		}
		const safeModel = model.trim() !== '' ? model.trim() : 'auto';
		const reqGen = ++this.settingsAgentReqGen;
		const reqId = `sa_${Date.now()}_${reqGen}`;
		this.settingsAgentReqId = reqId;
		this.clearSettingsAgentTimer();

		if (!this.webReady || !this.cLive) {
			this.settingsAgentReqId = '';
			this.emitSettingsAgentResult(JSON.stringify({
				kind: 'offline',
				reply: '',
				proposals: [],
				section: '',
				model: safeModel,
				errorCode: 'offline',
			}));
			return;
		}

		this.settingsAgentTimer = setTimeout((): void => {
			if (reqGen !== this.settingsAgentReqGen) {
				return;
			}
			this.settingsAgentReqId = '';
			this.emitSettingsAgentResult(JSON.stringify({
				kind: 'error',
				reply: '',
				proposals: [],
				section: '',
				model: safeModel,
				errorCode: 'timeout',
			}));
		}, 25000);

		const promptLit = JSON.stringify(trimmed);
		const modelLit = JSON.stringify(safeModel);
		const reqIdLit = JSON.stringify(reqId);
		const js = `(function(){try{if(typeof window.__musepiSettingsAgent!=='function'){return 'NO_BRIDGE';}var r=window.__musepiSettingsAgent(${promptLit},${modelLit},${reqIdLit});Promise.resolve(r).then(function(res){var out=typeof res==='string'?res:JSON.stringify(res);if(window.harmonyNative&&window.harmonyNative.reportSettingsAgentResult){window.harmonyNative.reportSettingsAgentResult(out,${reqIdLit});}}).catch(function(err){var msg=(err&&err.message)?String(err.message):String(err||'error');if(window.harmonyNative&&window.harmonyNative.reportSettingsAgentResult){window.harmonyNative.reportSettingsAgentResult(JSON.stringify({kind:'error',reply:msg,proposals:[],section:'',model:${modelLit},errorCode:'bridge_error'}),${reqIdLit});}});return 'PENDING';}catch(e){return JSON.stringify({kind:'error',reply:String(e&&e.message?e.message:e),proposals:[],section:'',model:${modelLit},errorCode:'js_exception'});}})()`;
		try {
			this.controller.runJavaScript(js)
				.then((raw: string): void => {
					if (reqGen !== this.settingsAgentReqGen) {
						return;
					}
					const cleaned = raw.trim();
					if (cleaned === '"NO_BRIDGE"' || cleaned === 'NO_BRIDGE') {
						this.settingsAgentReqId = '';
						this.emitSettingsAgentResult(JSON.stringify({
							kind: 'offline',
							reply: '',
							proposals: [],
							section: '',
							model: safeModel,
							errorCode: 'bridge_unavailable',
						}));
						return;
					}
					if (cleaned !== '"PENDING"' && cleaned !== 'PENDING' && cleaned !== '' && cleaned !== 'null') {
						this.settingsAgentReqId = '';
						this.emitSettingsAgentResult(cleaned);
					}
				})
				.catch((_e: BusinessError): void => {
					if (reqGen !== this.settingsAgentReqGen) {
						return;
					}
					this.settingsAgentReqId = '';
					this.emitSettingsAgentResult(JSON.stringify({
						kind: 'offline',
						reply: '',
						proposals: [],
						section: '',
						model: safeModel,
						errorCode: 'offline',
					}));
				});
		} catch (_e) {
			if (reqGen !== this.settingsAgentReqGen) {
				return;
			}
			this.settingsAgentReqId = '';
			this.emitSettingsAgentResult(JSON.stringify({
				kind: 'offline',
				reply: '',
				proposals: [],
				section: '',
				model: safeModel,
				errorCode: 'offline',
			}));
		}
	}

	private pushTab(index: number): void {
		const name = index === 0 ? 'connect' : index === 1 ? 'chat' : 'settings';
		this.runPageJs(`window.__musepiTab && window.__musepiTab("${name}")`, 'tab');
	}

	/**
	 * Reload the page after settings wiped its stored credentials.
	 *
	 * A reload, not a re-render: the live document still holds the session that
	 * the cleared store no longer has, so the page has to run its boot checks
	 * again and land on the connect screen.
	 */
	private reloadPage(): void {
		try {
			this.controller.refresh();
		} catch (e) {
			console.warn(`[musepi] page reload failed: ${JSON.stringify(e)}`);
		}
	}

	/* ---- window form ---------------------------------------------------- */

	/** Insets in vp, re-parsed on read: they change on rotation and folding. */
	private insets(): Insets {
		return parseInsets(this.window.systemInsets);
	}

	/**
	 * The navigation chrome the page must reserve for, named by what the
	 * shell actually paints: from `lg` up the painted side rail owns
	 * navigation (the page reserves no bottom strip), below that the
	 * floating pill rides at the bottom. One predicate (`sideRailOn()`)
	 * drives the builders, this answer and the pushed layout, so the
	 * three can never disagree for a frame. `metrics.layout` is an older
	 * window-model answer (rail from `md` up) and must not leak into the
	 * page-facing answer now that the painted rail starts at `lg`.
	 */
	private chromeLayout(): ChromeLayout {
		return this.sideRailOn() ? 'rail' : 'bottom';
	}

	/**
	 * Bottom strip the bar occupies: gesture inset + gap + bar + gap.
	 *
	 * This is the number the page reserves for its composer, and it is
	 * computed here rather than hard-coded in CSS so the strip the bar paints
	 * and the strip the composer leaves are the same strip.
	 */
	private bottomChromeHeight(): number {
		return this.insets().bottom + BAR_BLOCK;
	}

	/**
	 * Name of the computer the live session is attached to, empty when nothing
	 * is connected.
	 *
	 * The connect sheet records the host it last paired with in
	 * `lastPairHost`; matching that against the saved-host list turns the
	 * identifier into the label the user saw when they connected. Anything the
	 * shell cannot resolve falls back to the raw host string rather than
	 * showing nothing — a connection page that cannot name its connection is
	 * the one thing it must not do.
	 */
	private activeHostLabel(): string {
		if (this.sessionRows.length === 0 && !this.connectLive()) {
			return '';
		}
		const host = this.lastPairHost;
		if (host === '') {
			return '';
		}
		const match = this.connectHosts.find((row: ConnectHostRow): boolean => row.id === host);
		return match !== undefined ? match.label : host;
	}

	/** Whether a session is actually attached, as opposed to a list of rows the
	 *  page happens to hold from a previous connection. */
	private connectLive(): boolean {
		return !this.connectSkipped && !this.connectOffline && this.connectError === '';
	}

	/**
	 * Whether the native disconnected layer owns the Chat destination.
	 *
	 * App-level state is the shell's: on a bound device the Chat tab's
	 * disconnected moment is painted here, full-window, instead of leaving
	 * the page's `.sh-not-connected` block floating in the middle of the
	 * WebView rectangle (the wide-window defect this replaces). The page
	 * block stays as the fallback for every case this predicate excludes —
	 * never-bound devices (the first-run guide owns them), the Connect and
	 * Settings destinations, and the boot beat before `connectSettled`.
	 * While this layer is up it covers that block, so the two never show
	 * together.
	 *
	 * Liveness is `cLive` — the `setComposerState` half of the existing
	 * chain: the page pushes it true only with a focused or welcome session
	 * to type into. `connectLive()` alone cannot gate this: it mirrors the
	 * connect guide (skip / offline / error) and simply stays true while
	 * the page sits on the Chat empty state, which would hide the layer
	 * exactly when it is needed. `cLive` is kept honest at both ends of a
	 * session's life: the page pushes `live: false` when its composer
	 * unmounts, and the shell clears it on every page load (a reload runs
	 * no unmount cleanup).
	 */
	/**
	 * Wide-window native welcome stage inside the right workspace pane when no
	 * live session is active yet — replaces the sparse 1-line WebView fallback
	 * while keeping the 3-column rail + session pane + draggable divider intact.
	 */
	private workspaceWelcomeVisible(): boolean {
		return this.listPaneWidth() > 0 && this.connectSettled && this.activeTab === 1 &&
			!this.settingsOpen && this.tabBarVisible && !this.cLive;
	}

	private disconnectedOverlayVisible(): boolean {
		return this.listPaneWidth() === 0 && this.everBound && this.connectSettled && this.activeTab === 1 &&
			!this.settingsOpen && this.tabBarVisible && !this.cLive;
	}

	/**
	 * The layer's reconnect entry: reload the page so its boot restore runs
	 * again against the last saved computer. The direct saved-host intent
	 * (`__musepiConnectHost`) is registered by the connect screen, which is
	 * not mounted on the Chat destination — reloading is the path that
	 * works from here; managing computers stays one tab away.
	 */
	private reconnectFromOverlay(): void {
		this.reloadPage();
	}

	/** Root area change — the only signal fold, rotation, split and resize share. */
	private applyWindowArea(width: Length, height: Length): void {
		const w = parseFloat(`${width}`);
		const h = parseFloat(`${height}`);
		if (!(w > 0) || !(h > 0)) {
			return;
		}
		const next = metricsOf(w, h);
		if (next.layout === this.metrics.layout && next.width === this.metrics.width &&
			next.height === this.metrics.height && next.railWidth === this.metrics.railWidth) {
			// Same metrics, but the window status can still have changed (a mode
			// switch that kept the size), and that is the second computer-mode
			// signal — so it is re-read before returning.
			this.refreshFreeformWindow();
			return;
		}
		this.metrics = next;
		// A window change is the moment a mode switch surfaces, so the freeform
		// signal is re-read here rather than polled.
		this.refreshFreeformWindow();
		this.pushWindowForm();
		this.pushChromeLayout();
	}

	/**
	 * Mirror the connection state onto the desktop card.
	 *
	 * A card lives in the card service's process and cannot read anything of
	 * ours, so every value it shows has to be pushed. Called from the three
	 * places that can change those values: a session list arriving, a host list
	 * arriving, and the connect guide changing state.
	 *
	 * Cheap enough to call unconditionally — with no card on the desktop
	 * `publishCardData` returns immediately.
	 */
	private publishCard(): void {
		const host = this.activeHostLabel();
		const live = this.connectLive() && (this.sessionRows.length > 0 || host !== '');
		const activeRow = this.sessionRows.find((item: HarmonySessionRow): boolean => item.current)
			?? this.sessionRows.find((item: HarmonySessionRow): boolean => item.working);
		const running = this.cStreaming || this.sessionRows.some((item: HarmonySessionRow): boolean => item.working);
		const offlineLabel = this.localizedText($r('app.string.live_view_offline'), '离线', 'Offline');
		publishCardData({
			hostLabel: host,
			sessionCount: `${this.sessionRows.length}`,
			statusText: this.connectError !== '' ? this.connectError : (this.connectOffline ? offlineLabel : ''),
			status: live ? 'live' : 'offline',
			activeSessionTitle: activeRow !== undefined ? this.displaySessionTitle(activeRow) : '',
			runningTurn: running ? '1' : '0',
			themeMode: this.window.themeDark ? 'dark' : 'light',
			locale: PrefsStore.get('locale', 'zh-CN'),
		});
	}

	private pushChromeLayout(): void {
		if (!this.webReady) {
			return;
		}
		const layout = this.chromeLayout();
		// The shell owns all insets (the Row beside the session column), so the
		// page never self-pads for a rail — it only reads windowForm.rail for
		// its reading column. Rail mode therefore reports a 0 page-side
		// gutter and a 0 bottom reserve: the painted rail is the shell's
		// strip, and the WebView already starts past it.
		const rail = 0;
		const reserve = layout === 'rail' ? 0 : this.bottomChromeHeight();
		this.runPageJs(`window.__harmonyChrome && window.__harmonyChrome("${layout}", ${rail}, ${reserve})`, 'chrome');
	}

	/** The page's CSS needs the form (reading column, wide-sheet placement). */
	private pushWindowForm(): void {
		if (!this.webReady) {
			return;
		}
		const json = this.windowFormJson().replace(/\\/g, '\\\\').replace(/"/g, '\\"');
		this.runPageJs(`window.__harmonyWindow && window.__harmonyWindow("${json}")`, 'windowForm');
	}

	getWindowForm(): string {
		return this.windowFormJson();
	}

	/**
	 * The form both the push and the synchronous read answer with.
	 *
	 * One builder because the two paths must never disagree: the pull is what
	 * recovers a push that landed before the page registered, so a field missing
	 * from one of them is invisible until the next window change.
	 */
	private windowFormJson(): string {
		const desktop: DesktopCapability = this.desktopCapability();
		const form: MuseWindowForm = {
			width: this.metrics.width,
			height: this.metrics.height,
			fold: this.window.foldForm,
			// The session column's width (the reading column sits beside
			// it); a window fact, not a page-side gutter — see pushChromeLayout.
			rail: this.listPaneWidth(),
			crease: parseCrease(this.window.foldCrease),
			desktopMode: desktop.desktopMode,
			pointer: desktop.pointer,
			hasHardwareKeyboard: desktop.hasHardwareKeyboard,
			titleButtonsReserve: this.titleButtonsReserve(),
		};
		return JSON.stringify(form);
	}

	/**
	 * Desktop-window capability as the shell sees it.
	 *
	 * The platform's device class is the answer: a tablet switching to computer
	 * mode makes the system report `2in1`, and that switch is the only signal the
	 * layout needs. Keyboard and pointer are reported alongside it and never decide
	 * it — a WebView cannot see a keyboard attach reliably, so inferring from one
	 * is how computer mode used to stay unreachable.
	 */
	private desktopCapability(): DesktopCapability {
		return desktopCapabilityOf(
			deviceInfo.deviceType,
			this.metrics.widthVp,
			this.pointerFine,
			this.hardwareKeyboardAttached,
			this.freeformWindow,
		);
	}

	/**
	 * The freeform signal moved: the page's form now describes a different mode,
	 * so it is pushed again. Without this the Web side would keep the previous
	 * `data-surface` until some other window change re-sent the form.
	 */
	@Monitor('freeformWindow')
	private onFreeformChanged(): void {
		this.pushWindowForm();
	}

	/**
	 * Whether this window is in freeform/PC windowing (`FLOATING` or `MAXIMIZE`).
	 *
	 * The second signal for computer mode, and the one that does not depend on
	 * `deviceType` changing when the user switches modes: in computer mode the app
	 * runs as a floating or maximized freeform window, while tablet mode uses
	 * `FULL_SCREEN`. Uses `hostWindow` synchronously when cached, falling back to
	 * `UIContext.getHostContext()` (avoiding deprecated global `getContext`).
	 */
	private refreshFreeformWindow(): void {
		const cached = this.hostWindow;
		if (cached !== null) {
			try {
				const next = isFreeformWindowStatus(cached.getWindowStatus());
				if (next !== this.freeformWindow) {
					this.freeformWindow = next;
				}
			} catch (e) {
				// Window status unavailable — device class alone decides the mode.
			}
			return;
		}
		const ctx = this.getUIContext().getHostContext();
		if (!ctx) {
			return;
		}
		window
			.getLastWindow(ctx)
			.then((win: window.Window) => {
				this.hostWindow = win;
				try {
					const next = isFreeformWindowStatus(win.getWindowStatus());
					if (next !== this.freeformWindow) {
						this.freeformWindow = next;
					}
				} catch (e) {
					// Window status unavailable — device class alone decides the mode.
				}
			})
			.catch(() => {
				// No window handle: the device class alone decides the mode.
			});
	}

	/**
	 * Hardware keyboard observer and desktop shortcuts for MatePad Edge / PC mode.
	 *
	 * Records hardware keyboard presence honestly on first key input and handles
	 * shell-owned navigation shortcuts (`Esc` closes overlays/settings, `Ctrl+,`
	 * toggles settings, `Ctrl+1/2/3` switches top-level destinations).
	 */
	private handleKeyEvent(event: KeyEvent): void {
		if (!this.hardwareKeyboardAttached) {
			this.hardwareKeyboardAttached = true;
			this.pushWindowForm();
		}
		if (event.type !== KeyType.Down) {
			return;
		}
		if (event.keyCode === KeyCode.KEYCODE_ESCAPE) {
			if (this.renameModalOpen) {
				this.renameModalOpen = false;
				event.stopPropagation();
				return;
			}
			if (this.whatsNewOpen) {
				this.dismissWhatsNew();
				event.stopPropagation();
				return;
			}
			if (this.modelSheetOpen) {
				this.modelSheetOpen = false;
				this.modelSearchQuery = '';
				event.stopPropagation();
				return;
			}
			if (this.sheetVisible) {
				this.closeConnectSheet();
				event.stopPropagation();
				return;
			}
			if (this.sessionSheetOpen) {
				this.sessionSheetOpen = false;
				this.pushSessionAction('closed', '');
				event.stopPropagation();
				return;
			}
			if (this.settingsOpen) {
				if (!this.settingsWide() && this.settingsPage !== 'hub') {
					animateSettingsPush(this.getUIContext(), () => {
						this.settingsPage = 'hub';
					});
				} else {
					this.settingsOpen = false;
				}
				event.stopPropagation();
			}
			return;
		}
		let ctrlDown = false;
		try {
			ctrlDown = event.getModifierKeyState ? event.getModifierKeyState(['Ctrl']) : false;
		} catch (e) {
			ctrlDown = false;
		}
		if (!ctrlDown) {
			return;
		}
		if (event.keyCode === KeyCode.KEYCODE_COMMA) {
			if (this.settingsOpen) {
				this.settingsOpen = false;
			} else {
				this.activateTab(2);
			}
			event.stopPropagation();
			return;
		}
		if (event.keyCode === KeyCode.KEYCODE_1) {
			this.activateTab(0);
			event.stopPropagation();
		} else if (event.keyCode === KeyCode.KEYCODE_2) {
			this.activateTab(1);
			event.stopPropagation();
		} else if (event.keyCode === KeyCode.KEYCODE_3) {
			this.activateTab(2);
			event.stopPropagation();
		}
	}

	/** Rail → page: the page owns the session rows, so the rail only asks its
	 *  header to run the same "open sessions" path the title uses. */
	private openSessionsFromChrome(): void {
		this.controller
			.runJavaScript('window.dispatchEvent(new Event("musepi:open-sessions"))')
			.catch((e: BusinessError) => {
				console.warn(`[musepi] open sessions failed: ${JSON.stringify(e)}`);
			});
	}

	private sideTabs(): MuseSideTab[] {
		return [
			{
				index: 0,
				idleSymbol: $r('sys.symbol.desktop'),
				activeSymbol: $r('sys.symbol.desktop_fill'),
				label: $r('app.string.tab_connect'),
			},
			{
				index: 1,
				idleSymbol: $r('sys.symbol.message'),
				activeSymbol: $r('sys.symbol.message_fill'),
				label: $r('app.string.tab_chat'),
			},
			{
				index: 2,
				idleSymbol: $r('sys.symbol.gearshape'),
				activeSymbol: $r('sys.symbol.gearshape_fill'),
				label: $r('app.string.tab_settings'),
			},
		];
	}

	/**
	 * One row of the wide-window column.
	 *
	 * Denser than the sheet's row on purpose: the column is a persistent nav
	 * list beside the transcript, so it trades the cwd line and the time for
	 * more rows in the same height.
	 */
	private avatarSymbolOf(row: HarmonySessionRow): Resource {
		const key = resolveAvatarSymbolKey(row);
		if (key === 'person_2_fill') {
			return $r('sys.symbol.person_2_fill');
		}
		if (key === 'wand_and_stars') {
			return $r('sys.symbol.wand_and_stars');
		}
		if (key === 'robot') {
			return $r('sys.symbol.robot');
		}
		if (key === 'person_crop_circle_fill') {
			return $r('sys.symbol.person_crop_circle_fill');
		}
		if (key === 'wrench_and_screwdriver_fill') {
			return $r('sys.symbol.wrench_and_screwdriver_fill');
		}
		return $r('sys.symbol.pc_fill');
	}

	private colorMetric(color: ResourceColor): ColorMetrics {
		try {
			return ColorMetrics.resourceColor(color);
		} catch (e) {
			return ColorMetrics.rgba(128, 128, 128);
		}
	}

	private laneFilterIndex(): number {
		const idx = HARMONY_LANE_FILTERS.indexOf(this.sessionLaneFilter);
		return idx >= 0 ? idx : 0;
	}

	private selectLaneFilter(index: number): void {
		const next = HARMONY_LANE_FILTERS[index] ?? 'all';
		triggerHaptic('tick');
		if (next !== this.sessionLaneFilter) {
			this.sessionLaneFilter = next;
		}
	}

	private totalSessionIdentityCount(): number {
		return this.sessionRows.length + this.sessionOrphans.length;
	}

	private emptyLaneMessage(query: string): Resource {
		if (query.trim() !== '') {
			return $r('app.string.sessions_empty');
		}
		if (this.sessionLaneFilter === 'workbench') {
			return $r('app.string.sessions_lane_empty_workbench');
		}
		if (this.sessionLaneFilter === 'bot') {
			return $r('app.string.sessions_lane_empty_bot');
		}
		return $r('app.string.sessions_none');
	}

	/**
	 * Native Workbench & Bot avatar badge (`32vp × 32vp`, `borderRadius(10)`).
	 * Renders a crisp image with subtle ring when `photoUrl` is a safe data/local
	 * URL; otherwise renders a color-tinted squircle with an SDK-verified
	 * `SymbolGlyph`. Overlays a live green dot when `row.working` is true.
	 */
	@Builder
	sessionAvatarBadge(row: HarmonySessionRow) {
		Stack({ alignContent: Alignment.BottomEnd }) {
			if (isSafeAvatarPhotoUrl(row.photoUrl)) {
				Image(row.photoUrl ?? '')
					.width(32)
					.height(32)
					.objectFit(ImageFit.Cover)
					.borderRadius(10)
					.border({
						width: 1,
						color: applyHexAlpha(resolveAvatarAccentHex(row), this.window.themeDark ? 0.55 : 0.42),
					})
			} else {
				Row() {
					SymbolGlyph(this.avatarSymbolOf(row))
						.fontSize(this.nativeFontSize(16))
						.fontColor([resolveAvatarAccentHex(row)])
						.renderingStrategy(SymbolRenderingStrategy.SINGLE)
				}
				.width(32)
				.height(32)
				.borderRadius(10)
				.backgroundColor(applyHexAlpha(resolveAvatarAccentHex(row), this.window.themeDark ? 0.22 : 0.14))
				.border({
					width: 0.8,
					color: applyHexAlpha(resolveAvatarAccentHex(row), this.window.themeDark ? 0.40 : 0.28),
				})
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)
			}
			if (row.working) {
				Row()
					.width(9)
					.height(9)
					.borderRadius(5)
					.backgroundColor('#22C55E')
					.border({
						width: 1.5,
						color: this.window.themeDark ? '#18181C' : '#FFFFFF',
					})
					.translate({ x: 2, y: 2 })
			} else if (row.failed === true) {
				Row()
					.width(9)
					.height(9)
					.borderRadius(5)
					.backgroundColor('#EF4444')
					.border({
						width: 1.5,
						color: this.window.themeDark ? '#18181C' : '#FFFFFF',
					})
					.translate({ x: 2, y: 2 })
			} else if (row.unread === true) {
				Row()
					.width(9)
					.height(9)
					.borderRadius(5)
					.backgroundColor(this.tabSelectedColor())
					.border({
						width: 1.5,
						color: this.window.themeDark ? '#18181C' : '#FFFFFF',
					})
					.translate({ x: 2, y: 2 })
			}
		}
		.width(32)
		.height(32)
		.flexShrink(0)
	}

	/** Native avatar badge wrapper for session-less Bot / Group orphan rows. */
	@Builder
	orphanAvatarBadge(orphan: HarmonyOrphanRow) {
		this.sessionAvatarBadge({
			id: orphan.id,
			title: orphan.name,
			cwd: '',
			meta: '',
			when: '',
			current: false,
			working: false,
			lane: orphan.lane,
			ownerId: orphan.id,
			orphan: true,
			avatar: orphan.avatar,
			color: orphan.color,
			photoUrl: orphan.photoUrl,
		})
	}

	/** Native 3-stop All | Workbench | Bot lane filter pill switcher (API 26 `backgroundSystemMaterial` finger-drag liquid glass). */
	@Builder
	sessionLaneSwitcher() {
		CapsuleSegmentButtonV2({
			items: buildSessionLaneItems([
				$r('app.string.sessions_lane_all'),
				$r('app.string.sessions_lane_workbench'),
				$r('app.string.sessions_lane_bot'),
			]),
			selectedIndex: this.laneFilterIndex(),
			onItemClicked: (index: number) => {
				this.selectLaneFilter(index);
			},
			itemFontColor: this.colorMetric(this.secondaryTextColor()),
			itemSelectedFontColor: this.colorMetric(this.inkOnAccent()),
			itemSelectedBackgroundColor: this.colorMetric(this.tabSelectedColor()),
			itemFontSize: LengthMetrics.vp(this.nativeFontSize(12)),
			itemSelectedFontSize: LengthMetrics.vp(this.nativeFontSize(12)),
			itemFontWeight: FontWeight.Medium,
			itemSelectedFontWeight: FontWeight.Medium,
			itemBorderRadius: LengthMetrics.vp(16),
			backgroundSystemMaterial: this.chromeGlassMaterial(),
		})
			.backgroundColor(this.apiLevel < 26 ? (this.window.themeDark ? '#1FFFFFFF' : '#0A000000') : Color.Transparent)
			.width('100%')
	}

	private isSessionPinned(row: HarmonySessionRow): boolean {
		return row.pinned === true || this.pinnedSessionIds.indexOf(row.id) >= 0;
	}

	private displaySessionTitle(row: HarmonySessionRow): string {
		const alias = this.sessionAliases[row.id];
		if (alias !== undefined && alias !== '') {
			return alias;
		}
		if ((row.lane === 'bot' || row.lane === 'group') && row.ownerName !== undefined && row.ownerName.trim() !== '') {
			return row.ownerName.trim();
		}
		return row.title;
	}

	private sessionSubtitle(row: HarmonySessionRow): string {
		if ((row.lane === 'bot' || row.lane === 'group') && row.ownerName !== undefined && row.ownerName.trim() !== '') {
			const trimmedTitle = row.title.trim();
			if (trimmedTitle !== '' && trimmedTitle !== row.ownerName.trim()) {
				return trimmedTitle;
			}
			return '';
		}
		return row.cwd;
	}

	private displayHostLabel(row: ConnectHostRow): string {
		const alias = this.hostAliases[row.id];
		return alias !== undefined && alias !== '' ? alias : row.label;
	}

	private visibleConnectHosts(): ConnectHostRow[] {
		return this.connectHosts.filter((row: ConnectHostRow): boolean =>
			this.forgottenHostIds.indexOf(row.id) < 0);
	}

	private isHostOnline(row: ConnectHostRow, _index: number): boolean {
		const connected = this.connectLive() || this.sessionRows.length > 0;
		const connectedId = this.lastPairHost.trim();
		if (connected && connectedId !== '') {
			if (row.id === connectedId || row.subtitle.includes(connectedId)) {
				return true;
			}
		}
		const active = this.activeHostLabel();
		if (connected && active !== '' && (active === row.label || active === this.displayHostLabel(row))) {
			return true;
		}
		return this.nearbyHosts.some((lan: NearbyLanHost): boolean =>
			row.subtitle.includes(lan.address) || (lan.name !== null && lan.name !== '' && row.label === lan.name));
	}

	private savedHostsJsonForSettings(): string {
		const rows = this.visibleConnectHosts();
		const out: Array<Record<string, string>> = [];
		for (let i = 0; i < rows.length; i++) {
			const row = rows[i]!;
			const rec: Record<string, string> = {};
			rec['id'] = row.id;
			rec['label'] = this.displayHostLabel(row);
			rec['subtitle'] = row.subtitle;
			rec['online'] = this.isHostOnline(row, i) ? '1' : '0';
			out.push(rec);
		}
		return JSON.stringify(out);
	}

	private togglePinSession(row: HarmonySessionRow): void {
		triggerHaptic('tick');
		const wasPinned = this.isSessionPinned(row);
		this.pinnedSessionIds = toggleIdInList(this.pinnedSessionIds, row.id);
		PrefsStore.set('pinnedSessions', JSON.stringify(this.pinnedSessionIds));
		this.pushSessionAction(wasPinned ? 'unpin' : 'pin', row.id);
	}

	private forkSession(row: HarmonySessionRow): void {
		triggerHaptic('select');
		this.sessionSheetOpen = false;
		if (row.orphan) {
			this.pushSessionAction(row.lane === 'group' ? 'openGroup' : 'openBot', row.id);
		} else {
			this.pushSessionAction('fork', row.id);
		}
	}

	private openRenameSessionModal(row: HarmonySessionRow): void {
		triggerHaptic('select');
		this.renameModalKind = 'session';
		this.renameModalTargetId = row.id;
		this.renameModalDraft = this.displaySessionTitle(row);
		this.renameModalOpen = true;
	}

	private openRenameHostModalById(hostId: string): void {
		const found = this.connectHosts.find((item: ConnectHostRow): boolean => item.id === hostId);
		if (found === undefined) {
			return;
		}
		triggerHaptic('select');
		this.renameModalKind = 'host';
		this.renameModalTargetId = found.id;
		this.renameModalDraft = this.displayHostLabel(found);
		this.renameModalOpen = true;
	}

	private commitRenameModal(): void {
		const nextName = this.renameModalDraft.trim();
		const targetId = this.renameModalTargetId;
		const kind = this.renameModalKind;
		this.renameModalOpen = false;
		if (nextName === '' || targetId === '') {
			return;
		}
		triggerHaptic('confirm');
		if (kind === 'session') {
			const updated: Record<string, string> = {};
			for (const k of Object.keys(this.sessionAliases)) {
				updated[k] = this.sessionAliases[k]!;
			}
			updated[targetId] = nextName;
			this.sessionAliases = updated;
			PrefsStore.set('sessionAliases', JSON.stringify(updated));
			this.pushSessionAction('rename', `${targetId}|${nextName}`);
			this.publishCard();
		} else if (kind === 'host') {
			const updated: Record<string, string> = {};
			for (const k of Object.keys(this.hostAliases)) {
				updated[k] = this.hostAliases[k]!;
			}
			updated[targetId] = nextName;
			this.hostAliases = updated;
			PrefsStore.set('hostAliases', JSON.stringify(updated));
			this.pushToPage(`window.__musepiRenameHost && window.__musepiRenameHost(${JSON.stringify(targetId)}, ${JSON.stringify(nextName)})`);
			this.publishCard();
		}
	}

	private confirmForgetHostById(hostId: string): void {
		const found = this.connectHosts.find((item: ConnectHostRow): boolean => item.id === hostId);
		if (found === undefined) {
			return;
		}
		const name = this.displayHostLabel(found);
		this.getUIContext().getPromptAction().showDialog({
			title: $r('app.string.connect_hosts_forget_title'),
			message: name,
			systemMaterial: this.dialogMaterial(),
			buttons: [
				{ text: $r('app.string.action_cancel'), color: '#666666' },
				{ text: $r('app.string.connect_hosts_forget'), color: '#D64541' },
			],
		}).then((res: promptAction.ShowDialogSuccessResponse) => {
			if (res.index === 1) {
				triggerHaptic('warning');
				if (this.forgottenHostIds.indexOf(hostId) < 0) {
					this.forgottenHostIds = [...this.forgottenHostIds, hostId];
					PrefsStore.set('forgottenHosts', JSON.stringify(this.forgottenHostIds));
				}
				this.pushToPage(`window.__musepiForgetHost && window.__musepiForgetHost(${JSON.stringify(hostId)})`);
			}
		}).catch((e: BusinessError) => {
			console.warn(`[musepi] forget host confirm failed: ${JSON.stringify(e)}`);
		});
	}

	/** Active device filter pill label (`全部设备` or active host label). */
	private deviceFilterLabel(): ResourceStr {
		if (this.sessionHostFilter === 'all') {
			return $r('app.string.sessions_filter_all_devices');
		}
		return this.sessionHostFilter;
	}

	/** Native Menu dropdown for switching/filtering connected instances or opening Multi-Instance Manager. */
	@Builder
	deviceFilterMenu() {
		Menu() {
			MenuItem({
				content: $r('app.string.sessions_filter_all_devices'),
				symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.desktop'))
					.fontColor([this.sessionHostFilter === 'all' ? this.tabSelectedColor() : this.secondaryTextColor()]),
			})
				.selected(this.sessionHostFilter === 'all')
				.selectIcon(true)
				.onClick(() => {
					triggerHaptic('tick');
					this.sessionHostFilter = 'all';
				})

			if (this.activeHostLabel() !== '') {
				MenuItem({
					content: this.activeHostLabel(),
					symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.desktop_fill'))
						.fontColor(['#10B981']),
				})
					.selected(this.sessionHostFilter === this.activeHostLabel())
					.selectIcon(true)
					.onClick(() => {
						triggerHaptic('tick');
						this.sessionHostFilter = this.activeHostLabel();
					})
			}

			ForEach(this.visibleConnectHosts(), (host: ConnectHostRow) => {
				if (this.displayHostLabel(host) !== this.activeHostLabel()) {
					MenuItem({
						content: this.displayHostLabel(host),
						symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.desktop'))
							.fontColor([this.secondaryTextColor()]),
					})
						.selected(this.sessionHostFilter === this.displayHostLabel(host))
						.selectIcon(true)
						.onClick(() => {
							triggerHaptic('select');
							this.sessionHostFilter = this.displayHostLabel(host);
							this.connectHost(host.id);
						})
				}
			}, (host: ConnectHostRow) => `df_${host.id}`)

			if (this.localRuntimeRunning()) {
				MenuItem({
					content: this.localRuntimeStatusLine(),
					symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.pc_fill'))
						.fontColor(['#16A34A']),
				})
					.selected(this.sessionHostFilter === '127.0.0.1')
					.selectIcon(true)
					.onClick(() => {
						triggerHaptic('select');
						this.sessionHostFilter = '127.0.0.1';
						if (this.localRuntimeResult !== null && this.localRuntimeResult.port !== null) {
							this.connectLocalLinux(buildLocalLinuxWsUrl(this.localRuntimeResult, this.localRuntimeToken),
								this.localRuntimeResult.port);
						}
					})
			}

			MenuItem({
				content: $r('app.string.sessions_manage_hosts'),
				symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.wifi_router_fill'))
					.fontColor([this.tabSelectedColor()]),
			})
				.onClick(() => {
					triggerHaptic('select');
					this.sessionSheetOpen = false;
					this.activateTab(0);
				})
		}
	}

	/** Compact Device / Host Filter Pill (`全部设备 / <currentHost>`) for Session header. */
	@Builder
	sessionDeviceFilterPill() {
		Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL }) {
			Row({ space: 5 }) {
				SymbolGlyph($r('sys.symbol.desktop_fill'))
					.fontSize(this.nativeFontSize(12))
					.fontColor([this.sessionHostFilter === 'all' ? this.tabSelectedColor() : '#10B981'])
				Text(this.deviceFilterLabel())
					.fontSize(this.nativeFontSize(11.5))
					.fontWeight(FontWeight.Medium)
					.fontColor(this.primaryTextColor())
					.maxLines(1)
					.textOverflow({ overflow: TextOverflow.Ellipsis })
					.constraintSize({ maxWidth: 112 })
				SymbolGlyph($r('sys.symbol.chevron_down'))
					.fontSize(this.nativeFontSize(10))
					.fontColor([this.secondaryTextColor()])
			}
			.alignItems(VerticalAlign.Center)
		}
		.height(32)
		.padding({ left: 10, right: 9 })
		.backgroundColor(this.sessionHostFilter === 'all'
			? this.chromeFrostBg()
			: this.accentTint(this.window.themeDark ? 0.24 : 0.16))
		.systemMaterial(this.chromeGlassMaterial())
		.border({
			width: 0.5,
			color: this.sessionHostFilter === 'all'
				? this.dividerColor()
				: this.accentTint(0.45),
		})
		.hoverEffect(HoverEffect.Highlight)
		.stateStyles({
			pressed: { .scale({ x: 0.95, y: 0.95 }).opacity(0.86) },
		})
		.animation({ curve: motionSpatialDefault() })
		.bindMenu(this.deviceFilterMenu())
	}

	/** Right-swipe start action badge: warm gold Pin / Unpin with `'tick'` haptic. */
	@Builder
	sessionSwipeStart(row: HarmonySessionRow) {
		Row({ space: 4 }) {
			SymbolGlyph(this.isSessionPinned(row) ? $r('sys.symbol.pin_slash') : $r('sys.symbol.pin_fill'))
				.fontSize(this.nativeFontSize(15))
				.fontColor(['#141318'])
			Text(this.isSessionPinned(row)
				? $r('app.string.sessions_action_unpin')
				: $r('app.string.sessions_action_pin'))
				.fontSize(this.nativeFontSize(12))
				.fontWeight(FontWeight.Medium)
				.fontColor('#141318')
				.maxLines(1)
		}
		.height('100%')
		.constraintSize({ minWidth: 74 })
		.padding({ left: 12, right: 12 })
		.borderRadius(12)
		.backgroundColor('#D9A441')
		.justifyContent(FlexAlign.Center)
		.alignItems(VerticalAlign.Center)
		.onClick(() => {
			this.togglePinSession(row);
		})
	}

	/** Left-swipe end action badge: coral Delete / Archive with `'warning'` haptic. */
	@Builder
	sessionSwipeEnd(row: HarmonySessionRow) {
		Row({ space: 4 }) {
			SymbolGlyph($r('sys.symbol.trash_fill'))
				.fontSize(this.nativeFontSize(15))
				.fontColor([Color.White])
			Text($r('app.string.sessions_delete'))
				.fontSize(this.nativeFontSize(12))
				.fontWeight(FontWeight.Medium)
				.fontColor(Color.White)
				.maxLines(1)
		}
		.height('100%')
		.constraintSize({ minWidth: 74 })
		.padding({ left: 12, right: 12 })
		.borderRadius(12)
		.backgroundColor('#E05252')
		.justifyContent(FlexAlign.Center)
		.alignItems(VerticalAlign.Center)
		.onClick(() => {
			triggerHaptic('warning');
			this.confirmRowAction(row);
		})
	}

	private sessionStatusCounts(): number[] {
		let running = 0;
		let unread = 0;
		let failed = 0;
		for (const row of this.sessionRows) {
			if (row.working) {
				running++;
			}
			if (row.unread === true) {
				unread++;
			}
			if (row.failed === true) {
				failed++;
			}
		}
		return [running, unread, failed];
	}

	private matchesStatusFilter(row: HarmonySessionRow): boolean {
		if (this.sessionStatusFilter === 'working') {
			return row.working;
		}
		if (this.sessionStatusFilter === 'unread') {
			return row.unread === true;
		}
		if (this.sessionStatusFilter === 'failed') {
			return row.failed === true;
		}
		return true;
	}

	/** Resolve the latest version of a row from `this.sessionRows` so cached
	 *  `@Builder` closures (such as `bindContextMenu`) always read live flags. */
	private liveSessionRow(row: HarmonySessionRow): HarmonySessionRow {
		if (row.orphan) {
			return row;
		}
		const live = this.sessionRows.find((item: HarmonySessionRow): boolean => item.id === row.id);
		return live !== undefined ? live : row;
	}

	private toggleSessionRead(row: HarmonySessionRow): void {
		const current = this.liveSessionRow(row);
		if (current.orphan) {
			return;
		}
		const nextRead = current.unread === true;
		triggerHaptic('tick');
		this.sessionRows = this.sessionRows.map((item: HarmonySessionRow): HarmonySessionRow => {
			if (item.id !== row.id) {
				return item;
			}
			return {
				id: item.id,
				title: item.title,
				cwd: item.cwd,
				meta: item.meta,
				when: item.when,
				current: item.current,
				working: item.working,
				lane: item.lane,
				ownerId: item.ownerId,
				orphan: item.orphan,
				avatar: item.avatar,
				color: item.color,
				photoUrl: item.photoUrl,
				hostLabel: item.hostLabel,
				ownerName: item.ownerName,
				pinned: item.pinned,
				unread: !nextRead,
				failed: false,
				updatedAt: item.updatedAt,
			};
		});
		this.pushSessionAction(nextRead ? 'markRead' : 'markUnread', row.id);
	}

	private markAllSessionsRead(): void {
		triggerHaptic('confirm');
		this.sessionRows = this.sessionRows.map((item: HarmonySessionRow): HarmonySessionRow => ({
			id: item.id,
			title: item.title,
			cwd: item.cwd,
			meta: item.meta,
			when: item.when,
			current: item.current,
			working: item.working,
			lane: item.lane,
			ownerId: item.ownerId,
			orphan: item.orphan,
			avatar: item.avatar,
			color: item.color,
			photoUrl: item.photoUrl,
			hostLabel: item.hostLabel,
			ownerName: item.ownerName,
			pinned: item.pinned,
			unread: false,
			failed: false,
			updatedAt: item.updatedAt,
		}));
		if (this.sessionStatusFilter === 'unread') {
			this.sessionStatusFilter = 'all';
		}
		this.pushSessionAction('markAllRead', '');
	}

	private timeBucketKey(ts?: number): string {
		if (ts === undefined || ts <= 0) {
			return 'earlier';
		}
		const now = new Date();
		const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
		const dayMs = 24 * 60 * 60 * 1000;
		if (ts >= startOfToday) {
			return 'today';
		}
		if (ts >= startOfToday - dayMs) {
			return 'yesterday';
		}
		if (ts >= startOfToday - 6 * dayMs) {
			return 'week';
		}
		return 'earlier';
	}

	private timeBucketHeader(bucket: string): Resource {
		if (bucket === 'today') {
			return $r('app.string.sessions_group_today');
		}
		if (bucket === 'yesterday') {
			return $r('app.string.sessions_group_yesterday');
		}
		if (bucket === 'week') {
			return $r('app.string.sessions_group_week');
		}
		return $r('app.string.sessions_group_earlier');
	}

	private sessionStatusCountFor(key: string): number {
		const counts = this.sessionStatusCounts();
		if (key === 'working') {
			return counts[0];
		}
		if (key === 'unread') {
			return counts[1];
		}
		if (key === 'failed') {
			return counts[2];
		}
		return 0;
	}

	@Builder
	sessionStatusFilterBar() {
		// Read counts directly here (never pass primitive counts into a multi-arg
		// @Builder, which ArkUI passes by value and skips updating when
		// `sessionRows` changes — leaving stale chip badges while `全部已读` updates).
		Row({ space: 6 }) {
			Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL }) {
				Row({ space: 4 }) {
					Text($r('app.string.sessions_status_all'))
						.fontSize(this.nativeFontSize(11))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.sessionStatusFilter === 'all' ? this.primaryTextColor() : this.secondaryTextColor())
				}
				.alignItems(VerticalAlign.Center)
			}
			.height(26)
			.padding({ left: 9, right: 9 })
			.backgroundColor(this.sessionStatusFilter === 'all'
				? this.accentTint(this.window.themeDark ? 0.26 : 0.16)
				: (this.window.themeDark ? '#18FFFFFF' : '#0A000000'))
			.border({
				width: 0.5,
				color: this.sessionStatusFilter === 'all' ? this.accentTint(0.45) : this.dividerColor(),
			})
			.hoverEffect(HoverEffect.Highlight)
			.onClick(() => {
				triggerHaptic('tick');
				this.sessionStatusFilter = 'all';
			})

			Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL }) {
				Row({ space: 4 }) {
					Text($r('app.string.sessions_status_running'))
						.fontSize(this.nativeFontSize(11))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.sessionStatusFilter === 'working' ? this.primaryTextColor() : this.secondaryTextColor())
					if (this.sessionStatusCountFor('working') > 0) {
						Text(`${this.sessionStatusCountFor('working')}`)
							.fontSize(this.nativeFontSize(10.5))
							.fontFamily('monospace')
							.fontColor(this.sessionStatusFilter === 'working' ? this.tabSelectedColor() : this.secondaryTextColor())
					}
				}
				.alignItems(VerticalAlign.Center)
			}
			.height(26)
			.padding({ left: 9, right: 9 })
			.backgroundColor(this.sessionStatusFilter === 'working'
				? this.accentTint(this.window.themeDark ? 0.26 : 0.16)
				: (this.window.themeDark ? '#18FFFFFF' : '#0A000000'))
			.border({
				width: 0.5,
				color: this.sessionStatusFilter === 'working' ? this.accentTint(0.45) : this.dividerColor(),
			})
			.hoverEffect(HoverEffect.Highlight)
			.onClick(() => {
				triggerHaptic('tick');
				this.sessionStatusFilter = this.sessionStatusFilter === 'working' ? 'all' : 'working';
			})

			Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL }) {
				Row({ space: 4 }) {
					Text($r('app.string.sessions_status_unread'))
						.fontSize(this.nativeFontSize(11))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.sessionStatusFilter === 'unread' ? this.primaryTextColor() : this.secondaryTextColor())
					if (this.sessionStatusCountFor('unread') > 0) {
						Text(`${this.sessionStatusCountFor('unread')}`)
							.fontSize(this.nativeFontSize(10.5))
							.fontFamily('monospace')
							.fontColor(this.sessionStatusFilter === 'unread' ? this.tabSelectedColor() : this.secondaryTextColor())
					}
				}
				.alignItems(VerticalAlign.Center)
			}
			.height(26)
			.padding({ left: 9, right: 9 })
			.backgroundColor(this.sessionStatusFilter === 'unread'
				? this.accentTint(this.window.themeDark ? 0.26 : 0.16)
				: (this.window.themeDark ? '#18FFFFFF' : '#0A000000'))
			.border({
				width: 0.5,
				color: this.sessionStatusFilter === 'unread' ? this.accentTint(0.45) : this.dividerColor(),
			})
			.hoverEffect(HoverEffect.Highlight)
			.onClick(() => {
				triggerHaptic('tick');
				this.sessionStatusFilter = this.sessionStatusFilter === 'unread' ? 'all' : 'unread';
			})

			Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL }) {
				Row({ space: 4 }) {
					Text($r('app.string.sessions_status_failed'))
						.fontSize(this.nativeFontSize(11))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.sessionStatusFilter === 'failed' ? '#EF4444' : this.secondaryTextColor())
					if (this.sessionStatusCountFor('failed') > 0) {
						Text(`${this.sessionStatusCountFor('failed')}`)
							.fontSize(this.nativeFontSize(10.5))
							.fontFamily('monospace')
							.fontColor('#EF4444')
					}
				}
				.alignItems(VerticalAlign.Center)
			}
			.height(26)
			.padding({ left: 9, right: 9 })
			.backgroundColor(this.sessionStatusFilter === 'failed'
				? (this.window.themeDark ? '#2BEF4444' : '#18EF4444')
				: (this.window.themeDark ? '#18FFFFFF' : '#0A000000'))
			.border({
				width: 0.5,
				color: this.sessionStatusFilter === 'failed' ? '#80EF4444' : this.dividerColor(),
			})
			.hoverEffect(HoverEffect.Highlight)
			.onClick(() => {
				triggerHaptic('tick');
				this.sessionStatusFilter = this.sessionStatusFilter === 'failed' ? 'all' : 'failed';
			})

			Blank()
			if (this.sessionStatusCountFor('unread') > 0) {
				Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.TEXTUAL }) {
					Text($r('app.string.sessions_mark_all_read'))
						.fontSize(this.nativeFontSize(11))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.tabSelectedColor())
				}
				.height(26)
				.padding({ left: 8, right: 8 })
				.backgroundColor(Color.Transparent)
				.onClick(() => {
					this.markAllSessionsRead();
				})
			}
		}
		.width('100%')
		.alignItems(VerticalAlign.Center)
	}

	/** Native Long-Press Context Menu for session rows (Pin/Unpin, Read/Unread, Rename, Fork, Delete). */
	@Builder
	sessionContextMenu(row: HarmonySessionRow) {
		Menu() {
			MenuItem({
				content: this.isSessionPinned(row)
					? $r('app.string.sessions_action_unpin')
					: $r('app.string.sessions_action_pin'),
				symbolStartIcon: new SymbolGlyphModifier(
					this.isSessionPinned(row) ? $r('sys.symbol.pin_slash') : $r('sys.symbol.pin_fill'),
				).fontColor(['#D9A441']),
			})
				.onClick(() => {
					this.togglePinSession(row);
				})

			if (!row.orphan) {
				MenuItem({
					content: this.liveSessionRow(row).unread === true
						? $r('app.string.sessions_action_mark_read')
						: $r('app.string.sessions_action_mark_unread'),
					symbolStartIcon: new SymbolGlyphModifier(
						this.liveSessionRow(row).unread === true ? $r('sys.symbol.envelope_open') : $r('sys.symbol.envelope'),
					).fontColor([this.tabSelectedColor()]),
				})
					.onClick(() => {
						this.toggleSessionRead(this.liveSessionRow(row));
					})
			}

			MenuItem({
				content: $r('app.string.sessions_action_rename'),
				symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.square_and_pencil'))
					.fontColor([this.primaryTextColor()]),
			})
				.onClick(() => {
					this.openRenameSessionModal(row);
				})

			MenuItem({
				content: $r('app.string.sessions_action_fork'),
				symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.doc_text_on_doc_text'))
					.fontColor([this.tabSelectedColor()]),
			})
				.onClick(() => {
					this.forkSession(row);
				})

			MenuItem({
				content: $r('app.string.sessions_delete'),
				symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.trash_fill'))
					.fontColor(['#E05252']),
			})
				.contentFontColor('#E05252')
				.onClick(() => {
					triggerHaptic('warning');
					this.confirmRowAction(row);
				})
		}
	}

	/** Native inline Rename Modal overlay (shared by Session Rename & Host Rename). */
	@Builder
	renameModalOverlay() {
		Stack({ alignContent: Alignment.Center }) {
			Column()
				.width('100%')
				.height('100%')
				.backgroundColor('#80000000')
				.onClick(() => {
					this.renameModalOpen = false;
				})

			Column({ space: 14 }) {
				Text(this.renameModalKind === 'host'
					? $r('app.string.connect_hosts_rename_title')
					: $r('app.string.sessions_rename_title'))
					.fontSize(this.nativeFontSize(17))
					.fontWeight(FontWeight.Bold)
					.fontColor(this.primaryTextColor())
					.width('100%')

				TextInput({
					text: this.renameModalDraft,
					placeholder: this.renameModalKind === 'host'
						? $r('app.string.connect_hosts_rename_hint')
						: $r('app.string.sessions_rename_hint'),
				})
					.width('100%')
					.height(48)
					.maxLength(48)
					.enterKeyType(EnterKeyType.Done)
					.onChange((val: string) => {
						this.renameModalDraft = val;
					})
					.onSubmit(() => {
						this.commitRenameModal();
					})

				Row({ space: 10 }) {
					Button($r('app.string.action_cancel'), { type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL })
						.layoutWeight(1)
						.height(44)
						.fontSize(this.nativeFontSize(14))
						.backgroundColor(this.chromeFrostBg())
						.systemMaterial(this.chromeGlassMaterial())
						.fontColor(this.primaryTextColor())
						.onClick(() => {
							this.renameModalOpen = false;
						})

					Button($r('app.string.action_save'), { type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.EMPHASIZED })
						.layoutWeight(1)
						.height(44)
						.fontSize(this.nativeFontSize(14))
						.backgroundColor(this.tabSelectedColor())
						.systemMaterial(this.accentButtonMaterial())
						.fontColor(this.inkOnAccent())
						.enabled(this.renameModalDraft.trim() !== '')
						.onClick(() => {
							this.commitRenameModal();
						})
				}
				.width('100%')
			}
			.width(Math.min(360, Math.max(280, this.metrics.widthVp - 48)))
			.padding(20)
			.borderRadius(22)
			.clip(true)
			.backgroundColor(this.cardBg())
			.systemMaterial(this.dialogMaterial())
			.border({ width: 0.5, color: this.dividerColor() })
		}
		.width('100%')
		.height('100%')
		.zIndex(35)
	}

	private sessionGroupKey(group: HarmonySessionGroup): string {
		const sig = group.rows.map((row: HarmonySessionRow): string =>
			`${row.id}:${this.isSessionPinned(row) ? 'p' : ''}${row.unread === true ? 'u' : ''}${row.failed === true ? 'f' : ''}${row.current ? 'c' : ''}${row.working ? 'w' : ''}${row.title}`).join(',');
		return `${group.key}|${sig}`;
	}

	@Builder
	paneRowBody(row: HarmonySessionRow) {
		Row({ space: 10 }) {
			this.sessionAvatarBadge(this.liveSessionRow(row))
			Column({ space: 2 }) {
				Row({ space: 5 }) {
					if (this.isSessionPinned(this.liveSessionRow(row))) {
						SymbolGlyph($r('sys.symbol.pin_fill'))
							.fontSize(this.nativeFontSize(11))
							.fontColor(['#D9A441'])
					}
					if (this.liveSessionRow(row).failed === true) {
						Row()
							.width(7)
							.height(7)
							.borderRadius(4)
							.backgroundColor('#EF4444')
					} else if (this.liveSessionRow(row).unread === true) {
						Row()
							.width(7)
							.height(7)
							.borderRadius(4)
							.backgroundColor(this.tabSelectedColor())
					}
					Text(this.displaySessionTitle(this.liveSessionRow(row)))
						.fontSize(this.nativeFontSize(13.5))
						.fontWeight((this.liveSessionRow(row).current || this.liveSessionRow(row).unread === true) ? FontWeight.Medium : FontWeight.Normal)
						.fontColor((this.liveSessionRow(row).current || this.liveSessionRow(row).unread === true) ? this.primaryTextColor() : this.secondaryTextColor())
						.maxLines(1)
						.textOverflow({ overflow: TextOverflow.Ellipsis })
						.layoutWeight(1)
					if (this.liveSessionRow(row).when !== '') {
						Text(this.liveSessionRow(row).when)
							.fontSize(this.nativeFontSize(10.5))
							.fontColor(this.secondaryTextColor())
							.maxLines(1)
					}
				}
				.width('100%')
				.alignItems(VerticalAlign.Center)
				if (row.meta !== '') {
					Text(row.meta)
						.fontSize(this.nativeFontSize(11))
						.fontColor(this.secondaryTextColor())
						.maxLines(1)
						.textOverflow({ overflow: TextOverflow.Ellipsis })
						.width('100%')
				} else if (row.orphan) {
					Text($r('app.string.sessions_orphan_hint'))
						.fontSize(this.nativeFontSize(11))
						.fontColor(this.secondaryTextColor())
						.maxLines(1)
						.textOverflow({ overflow: TextOverflow.Ellipsis })
						.width('100%')
				} else if (this.sessionSubtitle(row) !== '') {
					Text(this.sessionSubtitle(row))
						.fontSize(this.nativeFontSize(11))
						.fontColor(this.secondaryTextColor())
						.maxLines(1)
						.textOverflow({ overflow: TextOverflow.Ellipsis })
						.width('100%')
				}
			}
			.layoutWeight(1)
			.alignItems(HorizontalAlign.Start)
		}
		.width('100%')
		.padding({ left: 8, right: 8, top: 8, bottom: 8 })
		.borderRadius(12)
		.backgroundColor(row.current ? this.accentTint(this.window.themeDark ? 0.20 : 0.16) : Color.Transparent)
		.alignItems(VerticalAlign.Center)
		.hoverEffect(HoverEffect.Highlight)
		.accessibilityText(`${this.displaySessionTitle(row)} ${row.meta}`)
		.accessibilityDescription(row.current ? this.selectedLabel : '')
	}

	/**
	 * Session list column (wide windows only).
	 *
	 * Owns no state: the rows arrive from the page (`setSessions`) and a tap
	 * reports one intent back, exactly like the native sheet. What it adds over
	 * the sheet is persistence — on an unfolded screen the list stays on screen
	 * next to the transcript instead of covering it.
	 */
	@Builder
	sessionPane() {
		Column() {
			// Sticky header: bare bold title + API 26 frosted device filter pill (zero blur).
			Row({ space: 8 }) {
				Text($r('app.string.sessions_title'))
					.fontSize(this.nativeFontSize(22))
					.fontWeight(FontWeight.Bold)
					.fontColor(this.primaryTextColor())
					.maxLines(1)
				if (this.totalSessionIdentityCount() > 0) {
					Text(`${this.totalSessionIdentityCount()}`)
						.fontSize(this.nativeFontSize(11))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.secondaryTextColor())
						.padding({ left: 7, right: 7, top: 2, bottom: 2 })
						.borderRadius(999)
						.backgroundColor(this.chipBg())
				}
				Blank()
				this.sessionDeviceFilterPill()
			}
			.width('100%')
			.height(48)
			.padding({ left: this.insets().left + 14 + this.paneShift(), right: 10 })
			.margin({ top: this.insets().top })
			.alignItems(VerticalAlign.Center)

			// Sticky API 26 liquid-glass lane switcher pinned OUTSIDE the blurred scroller.
			Row() {
				this.sessionLaneSwitcher()
			}
			.width('100%')
			.padding({
				left: this.insets().left + 12 + this.paneShift(),
				right: 10,
				top: 2,
				bottom: 6,
			})

			if (this.sessionRows.length > 0) {
				Row() {
					this.sessionStatusFilterBar()
				}
				.width('100%')
				.padding({
					left: this.insets().left + 12 + this.paneShift(),
					right: 10,
					bottom: 8,
				})
			}

			if (this.totalSessionIdentityCount() > 0) {
				Search({ value: this.paneQuery, placeholder: $r('app.string.sessions_search') })
					.height(36)
					.textFont({ size: this.nativeFontSize(13) })
					.placeholderFont({ size: this.nativeFontSize(13) })
					.placeholderColor(this.secondaryTextColor())
					.fontColor(this.primaryTextColor())
					.backgroundColor(this.window.themeDark ? '#1FFFFFFF' : '#0D000000')
					.margin({ left: this.insets().left + 12 + this.paneShift(), right: 10, bottom: 8 })
					.onChange((value: string) => {
						this.paneQuery = value;
					})
			}

			// Scrolling list region starts BELOW sticky switcher; tight top blur softens
			// ONLY rows passing under the switcher (100% razor-sharp at rest).
			Stack({ alignContent: Alignment.TopStart }) {
				Column() {
					if (this.totalSessionIdentityCount() === 0) {
						Scroll() {
							Column({ space: 12 }) {
								Row() {
									Image($r('app.media.brand_32'))
										.width(26)
										.height(26)
								}
								.width(48)
								.height(48)
								.borderRadius(16)
								.backgroundColor(this.accentTint(this.window.themeDark ? 0.16 : 0.12))
								.border({ width: 0.5, color: this.accentTint(this.window.themeDark ? 0.32 : 0.24) })
								.justifyContent(FlexAlign.Center)
								.alignItems(VerticalAlign.Center)
								Text($r('app.string.sessions_none'))
									.fontSize(this.nativeFontSize(14))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.primaryTextColor())
								Text($r('app.string.sessions_empty_modes_hint'))
									.fontSize(this.nativeFontSize(12))
									.fontColor(this.secondaryTextColor())
									.textAlign(TextAlign.Center)
								Column({ space: 8 }) {
									Button({ type: ButtonType.Capsule, buttonStyle: this.localRuntimeRunning() ? ButtonStyleMode.EMPHASIZED : ButtonStyleMode.NORMAL }) {
										Row({ space: 6 }) {
											SymbolGlyph($r('sys.symbol.pc'))
												.fontSize(this.nativeFontSize(14))
												.fontColor([this.localRuntimeRunning() ? Color.White : '#16A34A'])
											Text(this.localRuntimeRunning()
												? $r('app.string.connect_local_connect_now')
												: $r('app.string.connect_local_title'))
												.fontSize(this.nativeFontSize(12.5))
												.fontWeight(FontWeight.Medium)
												.fontColor(this.localRuntimeRunning() ? Color.White : this.primaryTextColor())
												.maxLines(1)
										}
										.alignItems(VerticalAlign.Center)
									}
									.width('100%')
									.height(38)
									.backgroundColor(this.localRuntimeRunning() ? '#16A34A' : this.chromeFrostBg())
									.systemMaterial(this.chromeGlassMaterial())
									.hoverEffect(HoverEffect.Highlight)
									.onClick(() => {
										if (this.localRuntimeRunning() && this.localRuntimeResult !== null
											&& this.localRuntimeResult.port !== null) {
											this.connectLocalLinux(buildLocalLinuxWsUrl(this.localRuntimeResult, this.localRuntimeToken),
												this.localRuntimeResult.port);
										} else {
											this.openWorkbenchSettings();
										}
									})
									Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL }) {
										Text($r('app.string.sessions_connect_action'))
											.fontSize(this.nativeFontSize(12.5))
											.fontWeight(FontWeight.Medium)
											.fontColor(this.primaryTextColor())
									}
									.width('100%')
									.height(38)
									.backgroundColor(this.chromeFrostBg())
									.systemMaterial(this.chromeGlassMaterial())
									.hoverEffect(HoverEffect.Highlight)
									.onClick(() => {
										this.activateTab(0);
									})
								}
								.width('100%')
								.padding({ top: 4 })
							}
							.width('100%')
							.padding({
								left: this.insets().left + 24 + this.paneShift(),
								right: 22,
								top: 26,
								bottom: this.insets().bottom + 72,
							})
							.justifyContent(FlexAlign.Center)
							.alignItems(HorizontalAlign.Center)
						}
						.width('100%')
						.height('100%')
						.scrollBar(BarState.Off)
						.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
						.align(Alignment.Top)
					} else if (this.sessionGroups(this.paneQuery, this.sessionLaneFilter).length === 0) {
						Column({ space: 10 }) {
							Text(this.emptyLaneMessage(this.paneQuery))
								.fontSize(this.nativeFontSize(13))
								.fontColor(this.secondaryTextColor())
								.width('100%')
								.textAlign(TextAlign.Center)
							if (this.sessionLaneFilter === 'bot' && this.paneQuery.trim() === '') {
								Button($r('app.string.sessions_create_bot'), { type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL })
									.height(36)
									.fontSize(this.nativeFontSize(12.5))
									.backgroundColor(this.chromeFrostBg())
									.systemMaterial(this.chromeGlassMaterial())
									.fontColor(this.primaryTextColor())
									.padding({ left: 16, right: 16 })
									.onClick(() => {
										triggerHaptic('select');
										this.pushSessionAction('createBot', '');
									})
							}
						}
						.width('100%')
						.padding({
							left: this.insets().left + 24 + this.paneShift(),
							right: 22,
							top: 28,
							bottom: 28,
						})
						.alignItems(HorizontalAlign.Center)
					} else {
						List({ space: 8 }) {
							ForEach(this.sessionGroups(this.paneQuery, this.sessionLaneFilter), (group: HarmonySessionGroup) => {
								ListItemGroup({
									header: group.header === '' ? undefined : () => {
										this.sessionGroupHeader(group.header);
									},
									space: 2,
								}) {
									ForEach(group.rows, (row: HarmonySessionRow) => {
										ListItem() {
											Row() {
												this.paneRowBody(row)
											}
											.width('100%')
											.borderRadius(14)
											.backgroundColor(this.cardBg())
											.border({ width: 0.5, color: this.dividerColor() })
											.bindContextMenu(this.sessionContextMenu(row), ResponseType.LongPress, {
												borderRadius: 16,
												aboutToAppear: () => {
													triggerHaptic('impact');
												},
											})
											.stateStyles({
												pressed: { .backgroundColor(this.accentTint(this.window.themeDark ? 0.26 : 0.20)) },
											})
											.onClick((event: ClickEvent) => {
												triggerHaptic('select');
												if (row.orphan) {
													this.pushSessionAction(row.lane === 'group' ? 'openGroup' : 'openBot', row.id);
												} else {
													this.pushSessionAction('pick', row.id, this.clickAreaRectJson(event));
												}
											})
										}
										.swipeAction({
											start: {
												builder: () => {
													this.sessionSwipeStart(row);
												},
												actionAreaDistance: 64,
												onAction: () => {
													this.togglePinSession(row);
												},
											},
											end: {
												builder: () => {
													this.sessionSwipeEnd(row);
												},
												actionAreaDistance: 64,
												onAction: () => {
													triggerHaptic('warning');
													this.confirmRowAction(row);
												},
											},
											edgeEffect: SwipeEdgeEffect.Spring,
										})
									}, (row: HarmonySessionRow) =>
										`${row.id}|${this.isSessionPinned(row)}|${row.unread === true ? 'u' : ''}|${row.failed === true ? 'f' : ''}|${row.ownerName ?? ''}|${this.displaySessionTitle(row)}|${row.current}|${row.working}|${row.lane ?? ''}|${row.color ?? ''}|${row.avatar ?? ''}|${row.photoUrl ? '1' : '0'}|${row.meta}|${row.when}`)
								}
							}, (group: HarmonySessionGroup) => this.sessionGroupKey(group))
						}
						.width('100%')
						.height('100%')
						.cachedCount(6)
						.scrollBar(BarState.Off)
						.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
						.contentStartOffset(6)
						.contentEndOffset(this.insets().bottom + 72)
						.padding({
							left: this.insets().left + 12 + this.paneShift(),
							right: 10,
						})
					}
				}
				.width('100%')
				.height('100%')
				.linearGradientBlur(22, {
					fractionStops: [[1, 0], [0.55, 0.015], [0, 0.045]],
					direction: GradientDirection.Bottom,
				})

				// Bottom soft scrim + API 26 emphasized floating capsule CTA (`+ 新会话`).
				Column() {
					Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.EMPHASIZED }) {
						Row({ space: 7 }) {
							Stack({ alignContent: Alignment.Center }) {
								Row().width(12).height(1.8).borderRadius(1).backgroundColor(this.inkOnAccent())
								Row().width(1.8).height(12).borderRadius(1).backgroundColor(this.inkOnAccent())
							}
							.width(14)
							.height(14)
							Text(this.sessionLaneFilter === 'bot'
								? $r('app.string.sessions_create_bot')
								: $r('app.string.sessions_new'))
								.fontSize(this.nativeFontSize(14))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.inkOnAccent())
						}
						.alignItems(VerticalAlign.Center)
					}
					.width('100%')
					.height(44)
					.backgroundColor(this.tabSelectedColor())
					.systemMaterial(this.accentButtonMaterial())
					.hoverEffect(HoverEffect.Highlight)
					.shadow({
						radius: 16,
						color: this.accentTint(0.32),
						offsetY: 4,
					})
					.stateStyles({
						pressed: { .scale({ x: 0.97, y: 0.97 }).opacity(0.92) },
					})
					.animation({ curve: motionSpatialFast() })
					.onClick(() => {
						triggerHaptic('select');
						this.pushSessionAction(this.sessionLaneFilter === 'bot' ? 'createBot' : 'new', '');
					})
				}
				.width('100%')
				.padding({
					left: this.insets().left + 12 + this.paneShift(),
					right: 10,
					top: 14,
					bottom: this.insets().bottom + 10,
				})
				.linearGradient({ angle: 180, colors: this.bottomScrimStops() })
				.position({ x: 0, y: '100%' })
				.markAnchor({ x: 0, y: '100%' })
				.hitTestBehavior(HitTestMode.Transparent)
			}
			.width('100%')
			.layoutWeight(1)
		}
		.width(this.listPaneWidth() + this.insets().left + this.paneShift())
		.height('100%')
		.backgroundColor(this.sidebarSurfaceBg())
		.systemMaterial(this.surfaceMaterial())
		.border({ width: 0 })
	}

	/**
	 * Session-column width: the breakpoint default, or whatever the user dragged
	 * it to, clamped to this window.
	 *
	 * Clamping happens on every read rather than once at load because the same
	 * remembered 320vp must not crush the list when the foldable closes (a
	 * preference is a wish, the window is the fact).
	 */
	private listPaneWidth(): number {
		const fallback = listPaneWidthOf(this.metrics.width, this.metrics.height);
		if (fallback === 0) {
			return 0;
		}
		if (this.paneWidthPref <= 0) {
			return fallback;
		}
		const insets = this.insets();
		return clampPaneWidth(this.paneWidthPref, this.metrics.widthVp,
			this.metrics.railWidth + this.paneShift(), insets.left, insets.right);
	}

	/** Drag the divider. The value is committed once, on release, so a drag
	 *  does not write Preferences sixty times a second. */
	private onDividerDrag(offsetX: number): void {
		const insets = this.insets();
		const next = clampPaneWidth(this.paneDragFrom + offsetX, this.metrics.widthVp,
			this.metrics.railWidth + this.paneShift(), insets.left, insets.right);
		if (next !== this.paneWidthPref) {
			this.paneWidthPref = next;
		}
	}

	private commitPaneWidth(): void {
		PrefsStore.set('paneWidth', `${this.paneWidthPref}`);
	}

	/** Back to the breakpoint default (double-tap on the handle). */
	private resetPaneWidth(): void {
		this.getUIContext().animateTo({ duration: 220, curve: Curve.FastOutSlowIn }, () => {
			this.paneWidthPref = 0;
		});
		PrefsStore.set('paneWidth', '0');
	}

	/** Accent at an alpha byte, for translucent fills built from `accentHex`. */
	private accentAt(alpha: string): string {
		const accent = this.activeAccentHex();
		return accent.startsWith('#') ? alpha + accent.slice(1) : accent;
	}

	/** Grip fill: translucent ink at rest (the desktop `--gui-grip-rest`), accent while dragging. */
	private gripFillColor(): string {
		if (this.paneDragging) {
			return this.accentAt('#C8');
		}
		return this.window.themeDark ? '#33FFFFFF' : '#26000000';
	}

	/** Grip shadow: a whisper at rest, an accent glow while dragging. */
	private gripShadowColor(): string {
		if (this.paneDragging) {
			return this.accentAt('#59');
		}
		return '#29000000';
	}

	/**
	 * The divider: a 14vp hit strip straddling the column edge, carrying a
	 * liquid-glass capsule at its centre.
	 *
	 * Same language as the desktop splitter grip (`--gui-grip-*`): a translucent
	 * capsule (6×44vp, growing to 8×58 while dragging) over a blurred backdrop,
	 * with a pale 1vp edge so it reads as glass floating on the seam in both
	 * themes. At rest it is quiet ink; dragging swaps it to the accent with a
	 * glow shadow — the only affordance telling the user the column moves.
	 * The hit strip itself is unchanged, and the double-tap reset below stays.
	 */
	@Builder
	paneDivider() {
		Column() {
			Row()
				.width(this.paneDragging ? 8 : 6)
				.height(this.paneDragging ? 64 : 44)
				.borderRadius(this.paneDragging ? 4 : 3)
				.backgroundColor(this.paneDragging ? this.gripFillColor() : (this.apiLevel >= 26 ? Color.Transparent : this.gripFillColor()))
				.systemMaterial(this.chromeGlassMaterial())
				.border({ width: 1, color: this.window.themeDark ? '#42FFFFFF' : '#42000000' })
				.shadow(this.apiLevel >= 26 && !this.paneDragging ? undefined : {
					radius: this.paneDragging ? 14 : 5,
					color: this.gripShadowColor(),
					offsetY: this.paneDragging ? 2 : 1,
				})
				.animation({ curve: motionSpatialRelease() })
		}
		.width(PANE_HANDLE)
		.height('100%')
		.justifyContent(FlexAlign.Center)
		.alignItems(HorizontalAlign.Center)
		.backgroundColor(Color.Transparent)
		// Straddle the edge: half of the strip sits over the list, half over the
		// content, so the grab target is where the user's eye says the border is.
		// The list column carries the left cutout inset as extra width, and the
		// handle has to sit on that wider edge or it drifts off the border.
		.position({
			x: this.listPaneWidth() + this.insets().left + this.paneShift() - PANE_HANDLE / 2,
			y: 0,
		})
		.zIndex(11)
		.hoverEffect(HoverEffect.Highlight)
		.accessibilityText($r('app.string.settings_pane_width'))
		.accessibilityLevel('yes')
		.gesture(
			GestureGroup(GestureMode.Exclusive,
				PanGesture({ direction: PanDirection.Horizontal, distance: 1 })
					.onActionStart(() => {
						this.paneDragging = true;
						this.paneDragFrom = this.listPaneWidth();
					})
					.onActionUpdate((event: GestureEvent) => this.onDividerDrag(event.offsetX))
					.onActionEnd(() => {
						this.paneDragging = false;
						this.commitPaneWidth();
					})
					.onActionCancel(() => {
						this.paneDragging = false;
					}),
				TapGesture({ count: 2 }).onAction(() => this.resetPaneWidth()),
			),
		)
	}

	/** One-time "what's new" card, shown after the first frame of a new version. */
	private maybeShowWhatsNew(): void {
		if (this.appVersion === '' || PrefsStore.get('seenVersion', '') === this.appVersion) {
			return;
		}
		// After the first frame: a card over a half-painted page is worse than
		// no card at all, and the WebView needs its own moment to load.
		setTimeout(() => {
			this.getUIContext().animateTo({ duration: 260, curve: Curve.FastOutSlowIn }, () => {
				this.whatsNewOpen = true;
			});
		}, 1200);
	}

	private dismissWhatsNew(): void {
		this.getUIContext().animateTo({ duration: 200, curve: Curve.FastOutSlowIn }, () => {
			this.whatsNewOpen = false;
		});
		PrefsStore.set('seenVersion', this.appVersion);
	}

	@Builder
	whatsNew() {
		Stack() {
			// Scrim as its own node: tapping the card must not dismiss it, and a
			// click on a parent of the card would fire for both.
			Row()
				.width('100%')
				.height('100%')
				.backgroundColor(this.whatsNewOpen ? '#66000000' : '#00000000')
				.animation({ duration: 220, curve: Curve.FastOutSlowIn })
				// Tap the scrim to dismiss: a card whose only exit is its own
				// button traps the user while they are reading that button.
				.onClick(() => this.dismissWhatsNew())

			Column({ space: 14 }) {
				Row({ space: 8 }) {
					Text(`v${this.appVersion}`)
						.fontSize(this.nativeFontSize(12))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.tabSelectedColor())
						.padding({ left: 10, right: 10, top: 4, bottom: 4 })
						.borderRadius(999)
						.backgroundColor(this.accentTint(this.window.themeDark ? 0.22 : 0.16))
					Text($r('app.string.whats_new'))
						.fontSize(this.nativeFontSize(12))
						.fontColor(this.secondaryTextColor())
						.layoutWeight(1)
				}
				.width('100%')

				Text($r('app.string.whats_new_title'))
					.fontSize(this.nativeFontSize(24))
					.fontWeight(FontWeight.Bold)
					.fontColor(this.primaryTextColor())
					.width('100%')

				Column({ space: 12 }) {
					ForEach(this.whatsNewItems(), (item: ResourceStr) => {
						Row({ space: 10 }) {
							Row()
								.width(6)
								.height(6)
								.borderRadius(3)
								// Optically centred on the first line of text, not
								// aligned to its box top.
								.margin({ top: 7 })
								.backgroundColor(this.tabSelectedColor())
							Text(item)
								.fontSize(this.nativeFontSize(14))
								.lineHeight(20)
								.fontColor(this.secondaryTextColor())
								.layoutWeight(1)
						}
						.width('100%')
						.alignItems(VerticalAlign.Top)
					}, (item: ResourceStr, index: number) => `whats-${index}`)
				}
				.width('100%')

				Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.EMPHASIZED }) {
					Text($r('app.string.whats_new_ok'))
						.fontSize(this.nativeFontSize(15))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.inkOnAccent())
				}
				.width('100%')
				.height(46)
				.backgroundColor(this.tabSelectedColor())
				.systemMaterial(this.accentButtonMaterial())
				.hoverEffect(HoverEffect.Highlight)
				.margin({ top: 4 })
				.stateStyles({ pressed: { .scale({ x: 0.98, y: 0.98 }).opacity(0.92) } })
				.animation({ duration: 180, curve: Curve.FastOutSlowIn })
				.onClick(() => this.dismissWhatsNew())
			}
			// A number, not `calc(100% - 48vp)`: a percentage-width child of a
			// Stack is centred from its own box, and with `maxWidth` clamping it
			// afterwards the card landed 46vp off-centre on the foldable.
			.width(Math.min(420, Math.max(300, this.metrics.widthVp - 48)))
			.padding(22)
			.borderRadius(26)
			// The card is glass over the page, like the sheets: same material
			// ladder, one step thicker because it carries text.
			.backgroundBlurStyle(BlurStyle.COMPONENT_THICK, { colorMode: this.blurMode() })
			.backgroundColor(this.window.themeDark ? '#B3101319' : '#C7FBF8F2')
			.border({ width: 0.5, color: this.dividerColor() })
			.shadow({ radius: 40, color: '#59000000', offsetY: 12 })
			.scale({ x: this.whatsNewOpen ? 1 : 0.94, y: this.whatsNewOpen ? 1 : 0.94 })
			.opacity(this.whatsNewOpen ? 1 : 0)
			.animation({ curve: motionSpatialSlow() })
		}
		.width('100%')
		.height('100%')
		.zIndex(40)
	}

	private whatsNewItems(): ResourceStr[] {
		return [
			$r('app.string.whats_new_item_1'),
			$r('app.string.whats_new_item_2'),
			$r('app.string.whats_new_item_3'),
		];
	}

	private inkOnAccent(): ResourceColor {
		return inkOn(this.activeAccentHex());
	}

	/** The material mask follows the PAGE's scheme, not the system's: an app
	 *  forced to light inside a dark system must not draw dark glass. */
	/**
	 * Sync rendering follows the system canvas — required on the retail build of
	 * this device, where the independent surface stops presenting after the
	 * first frame. Emulator images present only the surface variant, so the page
	 * stays blank under sync there; `arch` is the cheapest way to tell them
	 * apart without a device list.
	 */
	private renderMode(): RenderMode {
		return deviceInfo.productModel.toLowerCase().includes('emulator')
			? RenderMode.ASYNC_RENDER
			: RenderMode.SYNC_RENDER;
	}

	/** Accent-tinted immersive glass for the app's primary controls, the same
	 *  material family as the tab bar: a translucent accent layer, the finger
	 *  light, and the press deformation — never a flat brand fill.
	 *  Undefined below API 26 keeps the opaque accent background. */
	private accentMaterial(interactive: boolean): uiMaterial.ImmersiveMaterial | undefined {
		if (this.apiLevel < 26) {
			return undefined;
		}
		return new uiMaterial.ImmersiveMaterial({
			style: uiMaterial.ImmersiveStyle.REGULAR,
			materialColor: this.accentTint(this.window.themeDark ? 0.26 : 0.22),
			interactive: interactive,
			applyShadow: true,
			colorInvert: false,
			lightEffect: { color: this.tabSelectedColor() },
		});
	}

	/**
	 * Stronger accent glass for the connect page's single primary button: the
	 * default 26% tint reads as a flat shadow on a dark page (verified on
	 * device — the button was nearly invisible next to the background), so the
	 * main way in gets a heavier accent layer, closer to how the platform's
	 * own filled primary buttons read.
	 */
	private accentMaterialStrong(): uiMaterial.ImmersiveMaterial | undefined {
		if (this.apiLevel < 26) {
			return undefined;
		}
		return new uiMaterial.ImmersiveMaterial({
			style: uiMaterial.ImmersiveStyle.REGULAR,
			materialColor: this.accentTint(this.window.themeDark ? 0.55 : 0.45),
			interactive: true,
			applyShadow: true,
			colorInvert: false,
			lightEffect: { color: this.tabSelectedColor() },
		});
	}

	/** The material mask follows the PAGE's scheme, not the system's: an app
	 *  forced to light inside a dark system must not draw dark glass. */
	private blurMode(): ThemeColorMode {
		return this.window.themeDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT;
	}

	/**
	 * The page's resolved accent, pushed as `#RRGGBB` (see
	 * mobile.tsx → harmonyNative.setAccentColor).
	 *
	 * The native bar and rail paint themselves, so they cannot read the page's
	 * CSS variables: a hard-coded brand gold stayed gold while the user picked
	 * jade in settings, and one screen then showed two accents (the page's
	 * green CTA above a gold tab bar). This mirrors whatever the page resolved.
	 */
	@Local accentHex: string = '#D9A441';

	/**
	 * The interface font-size stop (13 / 15 / 17), mirrored from the
	 * `fontScale` preference. The native surfaces paint themselves, so
	 * they cannot read the page's `--gui-font-scale`: without this mirror
	 * the composer, connect guide and disconnected layer kept their
	 * designed sizes while the web surface honoured the setting — one
	 * screen, two type scales. Seeded from the store in `aboutToAppear`
	 * and moved by `setPref` / `applyPref`, the same two writers the tab
	 * bar material has.
	 */
	@Local nativeFontScaleStep: number = 15;
	@Local fontFollowSystem: boolean = false;

	/** Page → native: mirror the accent. Shape-checked, not trusted. */
	setAccentColor(hex: string): void {
		if (!isValidThemeHex(hex)) {
			return;
		}
		const normalized = hex.trim().toUpperCase();
		if (normalized === this.activeAccentHex().toUpperCase() && normalized === this.accentHex.toUpperCase()) {
			return;
		}
		const applyAccent = (): void => {
			this.accentHex = normalized;
			if (this.themePalette !== null && this.themePalette.dark === this.window.themeDark) {
				this.themePalette = {
					dark: this.themePalette.dark,
					bg: this.themePalette.bg,
					sidebar: this.themePalette.sidebar,
					card: this.themePalette.card,
					fg: this.themePalette.fg,
					muted: this.themePalette.muted,
					accent: normalized,
					border: this.themePalette.border,
				};
			}
		};
		if (this.isReducedMotionEnabled()) {
			applyAccent();
			return;
		}
		try {
			this.getUIContext().animateTo({ duration: 260, curve: Curve.EaseInOut }, applyAccent);
		} catch (_e) {
			applyAccent();
		}
	}

	/** Selected tab / action colour: the page's accent. */
	private tabSelectedColor(): ResourceColor {
		return this.activeAccentHex();
	}

	/** Accent at low alpha — the selected rail row's tint. ArkUI takes
	 *  `#AARRGGBB`, so the alpha is prepended to the page's rgb. */
	private accentTint(alpha: number): string {
		return themeHexWithAlpha(this.activeAccentHex(), alpha);
	}

	private tabIdleColor(): ResourceColor {
		const palette = this.activePalette();
		return palette !== null ? palette.muted : (this.window.themeDark ? '#8E8A93' : '#7A7480');
	}

	private dividerColor(): ResourceColor {
		const palette = this.activePalette();
		return palette !== null ? palette.border : (this.window.themeDark ? '#2A3140' : '#E2D9CB');
	}

	/** Ink on the accent-coloured action button, chosen by measured contrast so
	 *  a light preset (jade, gold) keeps dark text and a dark one keeps white —
	 *  hard-coding it by scheme inverted the label whenever the user changed
	 *  accent without changing the theme. */
	private sheetActionFg(): ResourceColor {
		return inkOn(this.activeAccentHex());
	}

	/** A designed font size at the mirrored `fontScale` stop. Read inside
	 *  builders so the `@Local` read lands in the tracked render scope and
	 *  a stop change repaints every surface that calls this. */
	private nativeFontSize(base: number): number {
		return scaledFontSize(base, this.nativeFontScaleStep);
	}

	/* ---- connect-page palette (same tokens as the settings page) ------- */

	private pageBg(): ResourceColor {
		const palette = this.activePalette();
		return palette !== null ? palette.bg : (this.window.themeDark ? '#0E0F12' : '#F6F4F1');
	}

	/**
	 * Vertical gradient stops for page backgrounds (connect page, and the same
	 * language the settings page uses): a slight fall towards the bottom edge.
	 * The floating pill's material blurs what is behind it — a flat colour
	 * reads as an opaque slab, a gradient gives the glass something to sample.
	 */
	private pageBgGradient(): Array<[ResourceColor, number]> {
		const stops: Array<[ResourceColor, number]> = [];
		const palette = this.activePalette();
		if (palette !== null) {
			stops.push([palette.bg, 0]);
			stops.push([shiftThemeHex(palette.bg, palette.sidebar, 0.45), 1]);
			return stops;
		}
		if (this.window.themeDark) {
			stops.push(['#0E0F12', 0]);
			stops.push(['#17121A', 1]);
		} else {
			stops.push(['#F6F4F1', 0]);
			stops.push(['#EDE8E1', 1]);
		}
		return stops;
	}

	private cardBg(): ResourceColor {
		const palette = this.activePalette();
		if (this.apiLevel >= 26) {
			if (palette !== null) {
				return themeHexWithAlpha(palette.card, this.window.themeDark ? 0.44 : 0.56);
			}
			return this.window.themeDark ? '#5C17181C' : '#7AFFFFFF';
		}
		return palette !== null ? palette.card : (this.window.themeDark ? '#17181C' : '#FFFFFF');
	}

	private topScrimStops(): Array<[ResourceColor, number]> {
		const palette = this.activePalette();
		const base = palette !== null ? palette.bg : (this.window.themeDark ? '#0E0F12' : '#F6F4F1');
		return [
			[themeHexWithAlpha(base, 0.86), 0],
			[themeHexWithAlpha(base, 0.52), 0.52],
			[themeHexWithAlpha(base, 0), 1],
		];
	}

	private bottomScrimStops(): Array<[ResourceColor, number]> {
		const palette = this.activePalette();
		const base = palette !== null ? palette.bg : (this.window.themeDark ? '#0E0F12' : '#F6F4F1');
		return [
			[themeHexWithAlpha(base, 0), 0],
			[themeHexWithAlpha(base, 0.48), 0.5],
			[themeHexWithAlpha(base, 0.88), 1],
		];
	}

	/** Base for the small chips that sit directly on the page (offline notice,
	 *  the header's round affordance). A shadowless THIN material renders
	 *  nothing over a flat page colour on the device this was measured on, so
	 *  these surfaces carry their own tint and let the material add the rest. */
	private chipBg(): ResourceColor {
		const palette = this.activePalette();
		if (palette !== null) {
			return shiftThemeHex(palette.card, palette.fg, this.window.themeDark ? 0.08 : 0.06);
		}
		return this.window.themeDark ? '#1C1D22' : '#EFEBE6';
	}

	private hairline(): ResourceColor {
		const palette = this.activePalette();
		return palette !== null ? palette.border : (this.window.themeDark ? '#26FFFFFF' : '#14000000');
	}

	private errorColor(): ResourceColor {
		return this.window.themeDark ? '#F38BA0' : '#C53A4A';
	}

	private blurStyleForTier(): BlurStyle {
		const styles: BlurStyle[] = [
			BlurStyle.COMPONENT_THICK,
			BlurStyle.COMPONENT_REGULAR,
			BlurStyle.COMPONENT_THIN,
			BlurStyle.COMPONENT_ULTRA_THIN,
		];
		const index = this.materialStyle >= 0 && this.materialStyle < styles.length ? this.materialStyle : 0;
		return styles[index];
	}

	private chromeFrostBg(): ResourceColor {
		const darkFills: string[] = ['#A61B1A20', '#941B1A20', '#731B1A20', '#521B1A20'];
		const lightFills: string[] = ['#CFFFFFFF', '#BDFFFFFF', '#99FFFFFF', '#73FFFFFF'];
		const index = this.materialStyle >= 0 && this.materialStyle < 4 ? this.materialStyle : 0;
		return this.window.themeDark ? darkFills[index] : lightFills[index];
	}

	/** Resolve the user's selected material tier (0..3) consistently across all HarmonyOS chrome. */
	private immersiveStyleForTier(): uiMaterial.ImmersiveStyle {
		const styles: uiMaterial.ImmersiveStyle[] = [
			uiMaterial.ImmersiveStyle.REGULAR,
			uiMaterial.ImmersiveStyle.THICK,
			uiMaterial.ImmersiveStyle.THIN,
			uiMaterial.ImmersiveStyle.ULTRA_THIN,
		];
		const index = this.materialStyle >= 0 && this.materialStyle < styles.length ? this.materialStyle : 0;
		return styles[index];
	}

	/** Emphasized API 26 interactive glass material for primary accent CTA buttons. */
	private accentButtonMaterial(): uiMaterial.ImmersiveMaterial | undefined {
		if (this.apiLevel < 26) {
			return undefined;
		}
		return new uiMaterial.ImmersiveMaterial({
			style: uiMaterial.ImmersiveStyle.REGULAR,
			materialColor: this.activeAccentHex(),
			interactive: true,
			lightEffect: { color: '#FFFFFF' },
			applyShadow: true,
		});
	}

	/** Accent-linked light-sense immersive glass for panels, side rail, and connect tiles. */
	private surfaceMaterial(): uiMaterial.ImmersiveMaterial | undefined {
		if (this.apiLevel < 26) {
			return undefined;
		}
		return new uiMaterial.ImmersiveMaterial({
			style: this.immersiveStyleForTier(),
			materialColor: this.window.themeDark ? '#1AFFFFFF' : '#0DFFFFFF',
			interactive: true,
			lightEffect: { color: this.activeAccentHex() },
			colorInvert: this.materialStyle >= 2,
			applyShadow: false,
		});
	}

	/**
	 * Native bottom tab with HarmonyOS `TabBarSymbol` + `SymbolGlyphModifier`.
	 * Keeps `BottomTabBarStyle` so the system TabBar applies immersive press
	 * deformation (`interactive`) and finger light (`lightEffect`), while
	 * upgrading static SVGs to outlined/filled native vector symbols with
	 * `BounceSymbolEffect` selection motion.
	 */
	private tabBarStyle(idleSymbol: Resource, activeSymbol: Resource, text: Resource): BottomTabBarStyle {
		const selected = this.tabSelectedColor();
		const idle = this.tabIdleColor();
		const normalMod = new SymbolGlyphModifier(idleSymbol)
			.fontSize(this.nativeFontSize(22))
			.fontColor([idle])
			.renderingStrategy(SymbolRenderingStrategy.SINGLE);
		const selectedMod = new SymbolGlyphModifier(activeSymbol)
			.fontSize(this.nativeFontSize(22))
			.fontColor([selected])
			.renderingStrategy(SymbolRenderingStrategy.SINGLE)
			.symbolEffect(new BounceSymbolEffect(EffectScope.WHOLE, EffectDirection.UP), true);
		const tabSymbol: TabBarSymbol = {
			normal: normalMod,
			selected: selectedMod,
		};
		return BottomTabBarStyle.of(tabSymbol, text)
			.labelStyle({
				selectedColor: selected,
				unselectedColor: idle,
				font: { size: this.nativeFontSize(11), weight: FontWeight.Medium },
			});
	}

	/** Page → native: hide the chrome under full-screen overlays. */
	setTabBarVisible(visible: boolean): void {
		this.tabBarVisible = visible;
	}

	/** Page → native: pick the bar's material thickness.
	 *  0 balanced / 1 rich / 2 light / 3 ultra-light */
	setTabBarMaterial(style: number): void {
		if (style < 0 || style > 3 || style === this.materialStyle) {
			return;
		}
		this.materialStyle = style;
	}

	/**
	 * Page → native: the composer view's inputs.
	 *
	 * The page owns the session (draft, streaming, attachments — it is the
	 * collab client); this only mirrors what the native bar paints. Parsed
	 * defensively: a malformed payload leaves the previous state rather than
	 * blanking a live composer.
	 */
	setComposerState(json: string): void {
		try {
			const s = JSON.parse(json) as ComposerStatePayload;
			this.cLive = s.live === true;
			this.cAskActive = s.askActive === true;
			this.cApprovalActive = s.approvalActive === true;
			if (this.cLive) {
				this.flushVerifiedDirectCredential();
			}
			// A live session is proof of a past successful connect — the second
			// source for `everBound`, covering devices upgraded from a build
			// that never recorded it via the hosts list.
			if (this.cLive && PrefsStore.get('everBound', '0') !== '1') {
				PrefsStore.set('everBound', '1');
				this.everBound = true;
			}
			this.cDraft = typeof s.draft === 'string' ? s.draft as string : this.cDraft;
			this.cPlaceholder = typeof s.placeholder === 'string' ? s.placeholder as string : this.cPlaceholder;
			this.cCanSend = s.canSend === true;
			this.cStreaming = s.streaming === true;
			this.cAttach = typeof s.attachCount === 'number' ? s.attachCount as number : 0;
			this.cModel = typeof s.modelLabel === 'string' ? s.modelLabel as string : '';
			this.cModelId = typeof s.modelId === 'string' ? s.modelId as string : '';
			this.cModelProvider = typeof s.modelProvider === 'string' ? s.modelProvider as string : '';
			this.cContextWindow = typeof s.contextWindow === 'number' ? s.contextWindow as number : 0;
			this.cThinking = typeof s.thinkingLevel === 'string' && s.thinkingLevel !== '' ? s.thinkingLevel as string : 'auto';
			if (Array.isArray(s.models)) {
				const parsedModels: Array<ComposerModelOption> = [];
				for (const item of s.models) {
					if (item && typeof item.id === 'string' && item.id !== '') {
						parsedModels.push({
							id: item.id,
							name: typeof item.name === 'string' && item.name !== '' ? item.name : item.id,
							provider: typeof item.provider === 'string' ? item.provider : '',
						});
					}
				}
				this.cModels = parsedModels;
			}
			const voice = typeof s.voice === 'string' ? s.voice as string : '';
			// First-use setup lives in the web composer's voice card, which
			// this shell replaces — a mic tap there would otherwise fail
			// silently. Say so once, on the transition into `setup`.
			if (voice === 'setup' && this.cVoice !== 'setup') {
				try {
					this.getUIContext().getPromptAction().showToast({
						message: $r('app.string.composer_voice_setup_needed'),
						duration: 2500,
					});
				} catch (e) {
					console.warn(`[musepi] voice setup toast failed: ${JSON.stringify(e)}`);
				}
			}
			this.cVoice = voice;
		} catch (e) {
			console.warn(`[musepi] bad composer state: ${JSON.stringify(e)}`);
		}
	}

	private applyComposerAsrSnapshot(snap: SpeechRecognizerSnapshot): void {
		if (snap.state === 'listening') {
			this.nativeVoiceActive = true;
			this.cVoice = 'recording';
		} else if (snap.state === 'ready' || snap.state === 'idle') {
			if (this.nativeVoiceActive) {
				this.nativeVoiceActive = false;
				this.cVoice = 'idle';
			}
		} else if (snap.state === 'error' || snap.state === 'unavailable') {
			const wasActive = this.nativeVoiceActive;
			this.nativeVoiceActive = false;
			this.cVoice = 'idle';
			if (wasActive || snap.lastError !== '') {
				if (snap.lastError === 'syscap_unavailable') {
					this.composerIntent('voice', '');
					return;
				}
				triggerHaptic('warning');
				let toastMsg: Resource = $r('app.string.voice_input_runtime_error');
				if (snap.lastError === 'mic_denied') {
					toastMsg = $r('app.string.voice_input_mic_denied');
				} else if (snap.lastError.startsWith('busy:')) {
					toastMsg = $r('app.string.voice_input_busy_toast');
				} else if (snap.state === 'unavailable') {
					toastMsg = $r('app.string.voice_input_unavailable');
				}
				try {
					this.getUIContext().getPromptAction().showToast({ message: toastMsg, duration: 2200 });
				} catch (_e) {
					// ignore toast failure
				}
			}
		}
		if (snap.transcript !== '') {
			const prefix = this.composerAsrBaseDraft.trim() !== '' ? `${this.composerAsrBaseDraft.trim()} ` : '';
			const combined = `${prefix}${snap.transcript}`;
			this.cDraft = combined;
			this.cCanSend = combined.trim() !== '';
			this.composerIntent('draft', combined);
		}
		if (snap.isFinal && this.nativeVoiceActive) {
			this.nativeVoiceActive = false;
			this.cVoice = 'idle';
		}
	}

	private async toggleComposerVoice(): Promise<void> {
		if (this.nativeVoiceActive) {
			this.composerAsr.stopDictation();
			this.nativeVoiceActive = false;
			this.cVoice = 'idle';
			return;
		}
		if (!this.composerAsr.isCapabilityAvailable()) {
			this.composerIntent('voice', '');
			return;
		}
		const ctx = this.getUIContext().getHostContext();
		if (ctx === undefined) {
			this.composerIntent('voice', '');
			return;
		}
		this.composerAsrBaseDraft = this.cDraft;
		const voiceLocale = PrefsStore.get('voiceLocale', 'system');
		const appLocale = PrefsStore.get('locale', 'zh-CN');
		const started: boolean = await this.composerAsr.startDictation(
			ctx,
			(next: SpeechRecognizerSnapshot): void => {
				this.applyComposerAsrSnapshot(next);
			},
			voiceLocale,
			appLocale,
		);
		if (!started) {
			this.nativeVoiceActive = false;
			if (this.cVoice === 'recording') {
				this.cVoice = 'idle';
			}
		}
	}

	/** Page → native: mirror active session header chrome for the native glass header bar. */
	setHeaderState(json: string): void {
		try {
			const h = JSON.parse(json) as HeaderStatePayload;
			this.hActive = h.active === true;
			if (!this.hActive) {
				return;
			}
			this.hTitle = typeof h.title === 'string' ? h.title : '';
			this.hPhase = typeof h.phase === 'string' ? h.phase : 'idle';
			this.hLane = typeof h.lane === 'string' ? h.lane : '';
			this.hReadOnly = h.readOnly === true;
			this.hActivePanel = typeof h.activePanel === 'string' ? h.activePanel : '';
			this.hCanBack = h.canBack === true;
			this.hIsBackToChat = h.isBackToChat === true;
			this.hIsSidebarToggle = h.isSidebarToggle === true;
			this.hSidebarOpen = h.sidebarOpen === true;
			this.hCanSwitch = h.canSwitch === true;
			this.hHasSessions = h.hasSessions === true;
			this.hHasBot = h.hasBot === true;
			this.hHasFind = h.hasFind === true;
			this.hHasNewSession = h.hasNewSession === true;
			this.hAvatar = typeof h.avatar === 'string' ? h.avatar : '';
			this.hColor = typeof h.color === 'string' ? h.color : '';
			this.hPhotoUrl = typeof h.photoUrl === 'string' ? h.photoUrl : '';
			this.hOwnerName = typeof h.ownerName === 'string' ? h.ownerName : '';
			this.hStatusText = typeof h.statusText === 'string' ? h.statusText : '';
			this.hLivePhase = typeof h.livePhase === 'string' ? h.livePhase : '';
			if (Array.isArray(h.panels)) {
				const rows: Array<HeaderPanelEntry> = [];
				for (const entry of h.panels) {
					if (entry && typeof entry.id === 'string' && entry.id !== '') {
						rows.push({
							id: entry.id,
							label: typeof entry.label === 'string' && entry.label !== '' ? entry.label : entry.id,
							group: typeof entry.group === 'number' ? entry.group : 0,
							active: entry.active === true,
						});
					}
				}
				this.hPanels = rows;
			}
		} catch (e) {
			console.warn(`[musepi] bad header state: ${JSON.stringify(e)}`);
		}
	}

	/** Native → page: dispatch a native header capsule or Menu action to HeaderBar. */
	private headerIntent(kind: string, id: string): void {
		const payload: HeaderIntentPayload = { type: kind, id: id };
		try {
			this.controller
				.runJavaScript(`window.__musepiHeader && window.__musepiHeader(${JSON.stringify(payload)})`)
				.catch(() => {});
		} catch (e) {
			console.warn(`[musepi] header intent failed: ${JSON.stringify(e)}`);
		}
	}

	/** Native → page: one composer intent. The page decides what it means;
	 *  the bar only reports what the user did. */
	private composerIntent(kind: string, text: string): void {
		const payload: ComposerIntentPayload = { type: kind, text: text };
		try {
			this.controller
				.runJavaScript(`window.__musepiComposer && window.__musepiComposer(${JSON.stringify(payload)})`)
				.catch(() => {});
		} catch (e) {
			console.warn(`[musepi] composer intent failed: ${JSON.stringify(e)}`);
		}
	}

	/**
	 * Attach: the shell presents the system document picker itself, reads
	 * the picks, and pushes them to the page as base64 files.
	 *
	 * The picker cannot ride on the page's <input type="file">: ArkWeb
	 * only surfaces its file selector for a trusted (real-tap) click on
	 * the input, and a JS click() dispatched from a native intent does
	 * not count — verified on device (W312), where the synthetic click
	 * silently opened nothing. Presenting from the native button (itself
	 * a real tap) sidesteps the activation rule entirely.
	 */
	private async presentAttachPicker(): Promise<void> {
		const ctx = this.getUIContext().getHostContext();
		if (!ctx) {
			console.warn('[musepi] attach pick skipped: host context unavailable');
			return;
		}
		const docPicker = new picker.DocumentViewPicker(ctx);
		const options = new picker.DocumentSelectOptions();
		options.maxSelectNumber = 500;
		let uris: Array<string> = [];
		try {
			uris = await docPicker.select(options);
		} catch (e) {
			console.warn(`[musepi] document pick failed: ${JSON.stringify(e)}`);
			return;
		}
		if (uris.length === 0) {
			return;
		}
		const items: Array<AttachPayloadItem> = [];
		for (const uri of uris) {
			const item = await this.readAttachFile(uri);
			if (item) {
				items.push(item);
			}
		}
		if (items.length === 0) {
			return;
		}
		const json = JSON.stringify(items);
		this.controller
			.runJavaScript(`window.__musepiAttachFiles && window.__musepiAttachFiles(${json})`)
			.catch((e: BusinessError) => {
				console.warn(`[musepi] attach push failed: ${JSON.stringify(e)}`);
			});
	}

	/**
	 * Read one picked file into a base64 payload item. Files over the
	 * push cap are skipped with a log line (the page would ingest them
	 * whole either way; the cap keeps one pick from wedging the
	 * runJavaScript channel), as are unreadable and empty picks.
	 */
	private async readAttachFile(uri: string): Promise<AttachPayloadItem | null> {
		const name = this.attachFileName(uri);
		try {
			const stat = await fs.stat(uri);
			if (stat.size <= 0 || stat.size > ATTACH_MAX_BYTES) {
				console.warn(`[musepi] attach skipped "${name}": ${stat.size} bytes (cap ${ATTACH_MAX_BYTES})`);
				return null;
			}
			const file = await fs.open(uri, fs.OpenMode.READ_ONLY);
			const buffer = new ArrayBuffer(stat.size);
			const read = await fs.read(file.fd, buffer);
			await fs.close(file);
			if (read !== stat.size) {
				console.warn(`[musepi] attach short read "${name}": ${read}/${stat.size}`);
				return null;
			}
			return { name: name, type: this.attachMimeOf(name), data: this.toBase64(buffer) };
		} catch (e) {
			console.warn(`[musepi] attach read failed "${name}": ${JSON.stringify(e)}`);
			return null;
		}
	}

	private attachFileName(uri: string): string {
		const slash = uri.lastIndexOf('/');
		const raw = slash >= 0 ? uri.substring(slash + 1) : uri;
		try {
			return decodeURIComponent(raw);
		} catch (e) {
			return raw;
		}
	}

	/** MIME by extension, for the File the page rebuilds; unknown → octet-stream. */
	private attachMimeOf(name: string): string {
		const dot = name.lastIndexOf('.');
		const ext = dot >= 0 ? name.substring(dot + 1).toLowerCase() : '';
		switch (ext) {
			case 'jpg':
			case 'jpeg':
				return 'image/jpeg';
			case 'png':
				return 'image/png';
			case 'gif':
				return 'image/gif';
			case 'webp':
				return 'image/webp';
			case 'bmp':
				return 'image/bmp';
			case 'txt':
				return 'text/plain';
			case 'pdf':
				return 'application/pdf';
			case 'json':
				return 'application/json';
			default:
				return 'application/octet-stream';
		}
	}

	/** Base64 of a whole buffer (ArkTS has no Buffer/atob). */
	private toBase64(buffer: ArrayBuffer): string {
		const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
		const bytes = new Uint8Array(buffer);
		const parts: Array<string> = [];
		for (let i = 0; i < bytes.length; i += 3) {
			const b0 = bytes[i];
			const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
			const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
			parts.push(alphabet.charAt(b0 >> 2));
			parts.push(alphabet.charAt(((b0 & 3) << 4) | (b1 >> 4)));
			parts.push(i + 1 < bytes.length ? alphabet.charAt(((b1 & 15) << 2) | (b2 >> 6)) : '=');
			parts.push(i + 2 < bytes.length ? alphabet.charAt(b2 & 63) : '=');
		}
		return parts.join('');
	}

	/** Immersive light-sense glass material shared by the floating header capsules and composer.
	 *  Follows `this.materialStyle` (0=REGULAR, 1=THICK, 2=THIN, 3=ULTRA_THIN) with true
	 *  translucent tint so background refraction, optical deformation, and finger-tracking
	 *  light remain unmistakably visible. */
	private chromeGlassMaterial(): uiMaterial.ImmersiveMaterial | undefined {
		if (this.apiLevel < 26) {
			return undefined;
		}
		const tintsDark: string[] = ['#24FFFFFF', '#38FFFFFF', '#18FFFFFF', '#0DFFFFFF'];
		const tintsLight: string[] = ['#26FFFFFF', '#4DFFFFFF', '#14FFFFFF', '#08FFFFFF'];
		const idx = this.materialStyle >= 0 && this.materialStyle < 4 ? this.materialStyle : 0;
		return new uiMaterial.ImmersiveMaterial({
			style: this.immersiveStyleForTier(),
			materialColor: this.window.themeDark ? tintsDark[idx] : tintsLight[idx],
			interactive: true,
			lightEffect: { color: this.activeAccentHex() },
			colorInvert: idx >= 2,
			applyShadow: true,
		});
	}

	private clampRubber(value: number, limit: number): number {
		return Math.max(-limit, Math.min(limit, value * 0.2));
	}

	/** Edge flow light controller shared by the active composer capsule (streaming / voice). */
	private composerSceneController: HdsSceneController = new HdsSceneController()
		.setSceneParams({
			backgroundMaskColors: [Color.Transparent, Color.Transparent],
			firstEdgeFlowLight: {
				startPos: 0,
				endPos: 0.48,
				color: '#E8C070',
			},
			secondEdgeFlowLight: {
				startPos: 0.52,
				endPos: 1.0,
				color: '#7EA6E8',
			},
		});

	private thinkingLabelRes(level: string): Resource {
		switch (level) {
			case 'off': return $r('app.string.composer_thinking_off');
			case 'minimal': return $r('app.string.composer_thinking_minimal');
			case 'low': return $r('app.string.composer_thinking_low');
			case 'medium': return $r('app.string.composer_thinking_medium');
			case 'high': return $r('app.string.composer_thinking_high');
			case 'xhigh': return $r('app.string.composer_thinking_xhigh');
			case 'max': return $r('app.string.composer_thinking_max');
			default: return $r('app.string.composer_thinking_auto');
		}
	}

	private thinkingEnergyPercent(level: string): string {
		switch (level) {
			case 'off': return '8%';
			case 'minimal': return '22%';
			case 'low': return '36%';
			case 'medium': return '52%';
			case 'high': return '68%';
			case 'xhigh': return '84%';
			case 'max': return '100%';
			default: return '60%';
		}
	}

	private thinkingRungs(): Array<string> {
		return ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'auto'];
	}

	private filteredModels(): Array<ComposerModelOption> {
		const q = this.modelSearchQuery.trim().toLowerCase();
		if (q === '') {
			return this.cModels;
		}
		return this.cModels.filter((option: ComposerModelOption): boolean =>
			option.name.toLowerCase().includes(q) ||
			option.id.toLowerCase().includes(q) ||
			option.provider.toLowerCase().includes(q));
	}

	private panelSymbolFor(panelId: string): Resource {
		switch (panelId) {
			case 'board': return $r('sys.symbol.square_stack_3d_fill');
			case 'scheduled': return $r('sys.symbol.bell_fill');
			case 'files': return $r('sys.symbol.doc_text_fill');
			case 'changes': return $r('sys.symbol.doc_text_on_doc_text');
			case 'agents': return $r('sys.symbol.robot');
			case 'utilities': return $r('sys.symbol.wrench_and_screwdriver_fill');
			case 'marketplace': return $r('sys.symbol.wand_and_stars');
			case 'voice': return $r('sys.symbol.waveform');
			case 'settings': return $r('sys.symbol.gearshape');
			default: return $r('sys.symbol.circle');
		}
	}

	private laneBadgeRes(lane: string): Resource | undefined {
		if (lane === 'code' || lane === 'project') return $r('app.string.header_lane_code');
		if (lane === 'bot') return $r('app.string.header_lane_bot');
		if (lane === 'group') return $r('app.string.header_lane_group');
		return undefined;
	}

	private headerStatusColor(): string {
		if (this.hLivePhase === 'approval') return '#EF4444';
		if (this.hLivePhase === 'tool') return '#D9A441';
		if (this.hPhase === 'live') return '#16A34A';
		if (this.hPhase === 'connecting' || this.hPhase === 'reconnecting') return '#D9A441';
		return this.window.themeDark ? '#706C76' : '#A19CA6';
	}

	@Builder
	headerIdentityAvatar() {
		this.sessionAvatarBadge({
			id: 'header',
			title: this.hOwnerName !== '' ? this.hOwnerName : this.hTitle,
			cwd: '',
			meta: '',
			when: '',
			current: false,
			working: this.hLivePhase === 'thinking' || this.hLivePhase === 'tool',
			lane: this.hLane,
			avatar: this.hAvatar,
			color: this.hColor,
			photoUrl: this.hPhotoUrl,
		})
	}

	private modelSheetOptions(): SheetOptions {
		const centred = this.sheetCentred();
		const options: SheetOptions = {
			preferType: centred ? SheetType.CENTER : SheetType.BOTTOM,
			height: centred ? 560 : SheetSize.MEDIUM,
			width: centred ? 520 : undefined,
			title: { title: $r('app.string.composer_model_picker_title') },
			dragBar: !centred,
			showClose: true,
			maskColor: '#66000000',
			backgroundColor: this.apiLevel >= 26 ? Color.Transparent : (this.window.themeDark ? '#1C1A20' : '#FFFFFF'),
			systemMaterial: this.sheetMaterial(),
			onDisappear: () => {
				this.modelSheetOpen = false;
				this.modelSearchQuery = '';
			},
		};
		if (this.apiLevel >= 14) {
			options.enableHoverMode = true;
			options.hoverModeArea = HoverModeAreaType.BOTTOM_SCREEN;
		}
		options.keyboardAvoidMode = SheetKeyboardAvoidMode.TRANSLATE_AND_RESIZE;
		return options;
	}

	private panelGroupIds(): Array<number> {
		const groups: Array<number> = [];
		for (const item of this.hPanels) {
			if (groups.indexOf(item.group) < 0) {
				groups.push(item.group);
			}
		}
		return groups;
	}

	private panelsInGroup(groupId: number): Array<HeaderPanelEntry> {
		return this.hPanels.filter((item: HeaderPanelEntry): boolean => item.group === groupId);
	}

	@Builder
	headerPanelsMenu() {
		Menu() {
			ForEach(this.panelGroupIds(), (groupId: number) => {
				MenuItemGroup() {
					ForEach(this.panelsInGroup(groupId), (entry: HeaderPanelEntry) => {
						MenuItem({
							content: entry.label,
							symbolStartIcon: new SymbolGlyphModifier(this.panelSymbolFor(entry.id))
								.fontColor([entry.active ? this.activeAccentHex() : this.primaryTextColor()]),
							symbolEndIcon: entry.active
								? new SymbolGlyphModifier($r('sys.symbol.checkmark')).fontColor([this.activeAccentHex()])
								: undefined,
						})
							.onClick(() => {
								triggerHaptic('select');
								this.headerIntent('panel', entry.id);
							})
					}, (entry: HeaderPanelEntry) => `${entry.id}|${entry.active ? '1' : '0'}|${entry.label}`)
				}
			}, (groupId: number) => `g-${groupId}`)
		}
		.radius(20)
	}

	@Builder
	headerMoreMenu() {
		Menu() {
			if (this.hHasNewSession) {
				MenuItem({
					content: $r('app.string.sessions_new'),
					symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.square_and_pencil'))
						.fontColor([this.primaryTextColor()]),
				})
					.onClick(() => {
						triggerHaptic('select');
						this.headerIntent('newSession', '');
					})
			}
			if (this.hHasBot) {
				MenuItem({
					content: $r('app.string.header_bot_manage'),
					symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.person_crop_circle_fill'))
						.fontColor([this.primaryTextColor()]),
				})
					.onClick(() => {
						triggerHaptic('select');
						this.headerIntent('botManage', '');
					})
			}
			if (this.hHasFind) {
				MenuItem({
					content: $r('app.string.header_find_in_chat'),
					symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.magnifyingglass'))
						.fontColor([this.primaryTextColor()]),
				})
					.onClick(() => {
						triggerHaptic('select');
						this.headerIntent('find', '');
					})
			}
			MenuItem({
				content: $r('app.string.sessions_settings'),
				symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.gearshape'))
					.fontColor([this.primaryTextColor()]),
			})
				.onClick(() => {
					triggerHaptic('select');
					this.headerIntent('settings', '');
				})
			MenuItem({
				content: $r('app.string.header_leave_session'),
				symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.xmark'))
					.fontColor([this.errorColor()]),
			})
				.onClick(() => {
					triggerHaptic('warning');
					this.headerIntent('leave', '');
				})
		}
		.radius(20)
	}

	/** Floating HarmonyOS-native glass session header replacing WebView `.sh-header`.
	 *  Clears PC/freeform window buttons (`titleButtonsReserve`), uses zero horizontal
	 *  scrim strips or inner vertical borders, and hosts native ArkUI Menus. */
	@Builder
	nativeSessionHeader() {
		Row({ space: 10 }) {
			// Bare bold session title floating over the top progressive Gaussian blur
			// (matching Settings `mp95.jpeg` — zero heavy box, zero wasted chrome).
			Row({ space: 6 }) {
				if (this.hCanBack) {
					Button({ type: ButtonType.Circle }) {
						SymbolGlyph(this.hIsBackToChat
							? $r('sys.symbol.message_fill')
							: (this.hIsSidebarToggle ? $r('sys.symbol.desktop') : $r('sys.symbol.chevron_right')))
							.fontSize(this.nativeFontSize(15))
							.fontColor([this.hIsSidebarToggle && this.hSidebarOpen ? this.activeAccentHex() : this.primaryTextColor()])
							.renderingStrategy(SymbolRenderingStrategy.SINGLE)
							.rotate({ angle: (!this.hIsBackToChat && !this.hIsSidebarToggle) ? 180 : 0 })
					}
					.width(34)
					.height(34)
					.backgroundBlurStyle(this.blurStyleForTier(), { colorMode: this.blurMode() })
					.backgroundColor(this.chromeFrostBg())
					.systemMaterial(this.chromeGlassMaterial())
					.border({ width: 0.5, color: this.window.themeDark ? '#2EFFFFFF' : '#14000000' })
					.shadow({
						radius: 10,
						color: this.window.themeDark ? '#40000000' : '#12000000',
						offsetY: 2,
					})
					.accessibilityText(this.hIsBackToChat ? $r('app.string.header_back_chat') : $r('app.string.settings_back'))
					.stateStyles({ pressed: { .scale({ x: 0.92, y: 0.92 }).opacity(0.75) } })
					.animation({ curve: motionSpatialDefault() })
					.onClick(() => {
						triggerHaptic('select');
						this.headerIntent('back', '');
					})
				}

				if ((this.hLane === 'bot' || this.hLane === 'group') && this.hHasBot) {
					Row() {
						this.headerIdentityAvatar()
					}
					.accessibilityText($r('app.string.header_bot_manage'))
					.stateStyles({ pressed: { .scale({ x: 0.92, y: 0.92 }).opacity(0.8) } })
					.animation({ curve: motionSpatialDefault() })
					.onClick(() => {
						triggerHaptic('select');
						this.headerIntent('botManage', '');
					})
				} else if (this.hLane === 'bot' || this.hLane === 'group') {
					this.headerIdentityAvatar()
				}

				Row({ space: 7 }) {
					if (this.hLane !== 'bot' && this.hLane !== 'group') {
						Row()
							.width(8)
							.height(8)
							.borderRadius(4)
							.backgroundColor(this.headerStatusColor())
					}
					Column({ space: 1 }) {
						Row({ space: 6 }) {
							Text(this.hTitle !== '' ? this.hTitle : $r('app.string.sessions_title'))
								.fontSize(this.nativeFontSize(17))
								.fontWeight(FontWeight.Bold)
								.fontColor(this.primaryTextColor())
								.maxLines(1)
								.textOverflow({ overflow: TextOverflow.Ellipsis })
								.constraintSize({ maxWidth: 200 })
							if (this.laneBadgeRes(this.hLane) !== undefined) {
								Text(this.laneBadgeRes(this.hLane)!)
									.fontSize(this.nativeFontSize(10.5))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.activeAccentHex())
									.padding({ left: 7, right: 7, top: 2, bottom: 2 })
									.borderRadius(999)
									.backgroundColor(this.accentTint(this.window.themeDark ? 0.22 : 0.14))
							}
							if (this.hReadOnly) {
								Text($r('app.string.header_readonly'))
									.fontSize(this.nativeFontSize(10.5))
									.fontColor(this.secondaryTextColor())
									.padding({ left: 7, right: 7, top: 2, bottom: 2 })
									.borderRadius(999)
									.backgroundColor(this.chipBg())
							}
							if (this.hCanSwitch) {
								SymbolGlyph($r('sys.symbol.chevron_down'))
									.fontSize(this.nativeFontSize(12))
									.fontColor([this.secondaryTextColor()])
							}
						}
						.alignItems(VerticalAlign.Center)
						if (this.hStatusText !== '' || this.hLivePhase === 'approval' || this.hLivePhase === 'tool') {
							Row({ space: 4 }) {
								Row()
									.width(6)
									.height(6)
									.borderRadius(3)
									.backgroundColor(this.headerStatusColor())
								Text(this.hStatusText !== ''
									? this.hStatusText
									: (this.hLivePhase === 'approval'
										? $r('app.string.header_phase_approval')
										: $r('app.string.header_phase_tool')))
									.fontSize(this.nativeFontSize(10.5))
									.fontColor(this.hLivePhase === 'approval' ? '#EF4444' : this.secondaryTextColor())
									.maxLines(1)
									.textOverflow({ overflow: TextOverflow.Ellipsis })
									.constraintSize({ maxWidth: 200 })
							}
							.alignItems(VerticalAlign.Center)
						}
					}
					.alignItems(HorizontalAlign.Start)
				}
				.height(36)
				.padding({ left: this.hCanBack ? 4 : 2, right: 6 })
				.alignItems(VerticalAlign.Center)
				.stateStyles({ pressed: { .scale({ x: 0.97, y: 0.97 }).opacity(0.78) } })
				.animation({ curve: motionSpatialDefault() })
				.onClick(() => {
					if (this.hCanSwitch) {
						triggerHaptic('select');
						this.headerIntent('sessions', '');
					}
				})
			}
			.translate({ x: this.hLeftDragX, y: this.hLeftDragY })
			.scale(this.hLeftDragging ? { x: 1.03, y: 0.97 } : { x: 1, y: 1 })
			.animation({ curve: motionSpatialRelease() })
			.gesture(
				PanGesture({ distance: 6 })
					.onActionStart(() => {
						this.hLeftDragging = true;
					})
					.onActionUpdate((event: GestureEvent) => {
						this.hLeftDragX = this.clampRubber(event.offsetX, 8);
						this.hLeftDragY = this.clampRubber(event.offsetY, 6);
					})
					.onActionEnd(() => {
						this.hLeftDragging = false;
						this.hLeftDragX = 0;
						this.hLeftDragY = 0;
					})
					.onActionCancel(() => {
						this.hLeftDragging = false;
						this.hLeftDragX = 0;
						this.hLeftDragY = 0;
					}),
			)
			.hitTestBehavior(HitTestMode.Default)

			Blank()
				.hitTestBehavior(HitTestMode.None)

			// Twin standalone circular frosted glass action buttons matching Settings Search circle.
			Row({ space: 8 }) {
				Button({ type: ButtonType.Circle }) {
					SymbolGlyph($r('sys.symbol.square_stack_3d_fill'))
						.fontSize(this.nativeFontSize(17))
						.fontColor([this.hActivePanel !== '' ? this.activeAccentHex() : this.primaryTextColor()])
						.renderingStrategy(SymbolRenderingStrategy.SINGLE)
						.symbolEffect(
							new BounceSymbolEffect(EffectScope.WHOLE, EffectDirection.UP),
							this.hPanelTick,
						)
				}
				.width(38)
				.height(38)
				.backgroundBlurStyle(this.blurStyleForTier(), { colorMode: this.blurMode() })
				.backgroundColor(this.hActivePanel !== '' ? this.accentTint(0.22) : this.chromeFrostBg())
				.systemMaterial(this.chromeGlassMaterial())
				.border({
					width: 0.5,
					color: this.hActivePanel !== '' ? this.activeAccentHex() : (this.window.themeDark ? '#33FFFFFF' : '#16000000'),
				})
				.shadow({
					radius: 10,
					color: this.window.themeDark ? '#40000000' : '#12000000',
					offsetY: 2,
				})
				.accessibilityText($r('app.string.header_panels_menu'))
				.stateStyles({ pressed: { .scale({ x: 0.92, y: 0.92 }).opacity(0.75) } })
				.animation({ curve: motionSpatialDefault() })
				.bindMenu(this.headerPanelsMenu())
				.onClick(() => {
					this.hPanelTick++;
					triggerHaptic('select');
				})

				Button({ type: ButtonType.Circle }) {
					Row({ space: 3 }) {
						Row()
							.width(3.5)
							.height(3.5)
							.borderRadius(2)
							.backgroundColor(this.primaryTextColor())
						Row()
							.width(3.5)
							.height(3.5)
							.borderRadius(2)
							.backgroundColor(this.primaryTextColor())
						Row()
							.width(3.5)
							.height(3.5)
							.borderRadius(2)
							.backgroundColor(this.primaryTextColor())
					}
					.alignItems(VerticalAlign.Center)
					.justifyContent(FlexAlign.Center)
				}
				.width(38)
				.height(38)
				.backgroundBlurStyle(this.blurStyleForTier(), { colorMode: this.blurMode() })
				.backgroundColor(this.chromeFrostBg())
				.systemMaterial(this.chromeGlassMaterial())
				.border({
					width: 0.5,
					color: this.window.themeDark ? '#33FFFFFF' : '#16000000',
				})
				.shadow({
					radius: 10,
					color: this.window.themeDark ? '#40000000' : '#12000000',
					offsetY: 2,
				})
				.accessibilityText($r('app.string.header_more_menu'))
				.stateStyles({ pressed: { .scale({ x: 0.92, y: 0.92 }).opacity(0.75) } })
				.animation({ curve: motionSpatialDefault() })
				.bindMenu(this.headerMoreMenu())
				.onClick(() => {
					triggerHaptic('select');
				})
			}
			.translate({ x: this.hRightDragX, y: this.hRightDragY })
			.scale(this.hRightDragging ? { x: 1.04, y: 0.97 } : { x: 1, y: 1 })
			.animation({ curve: motionSpatialRelease() })
			.gesture(
				PanGesture({ distance: 6 })
					.onActionStart(() => {
						this.hRightDragging = true;
					})
					.onActionUpdate((event: GestureEvent) => {
						this.hRightDragX = this.clampRubber(event.offsetX, 8);
						this.hRightDragY = this.clampRubber(event.offsetY, 6);
					})
					.onActionEnd(() => {
						this.hRightDragging = false;
						this.hRightDragX = 0;
						this.hRightDragY = 0;
					})
					.onActionCancel(() => {
						this.hRightDragging = false;
						this.hRightDragX = 0;
						this.hRightDragY = 0;
					}),
			)
			.hitTestBehavior(HitTestMode.Default)
		}
		.width('100%')
		.padding({
			left: 16,
			right: 16 + this.titleButtonsReserve(),
			top: this.insets().top + 8,
			bottom: 6,
		})
		.alignItems(VerticalAlign.Center)
		.position({ x: 0, y: 0 })
		.zIndex(8)
		.hitTestBehavior(HitTestMode.Transparent)
	}

	/** Native HarmonyOS Model & Thinking Picker Sheet (immersive glass `bindSheet`). */
	@Builder
	modelThinkingSheetBody() {
		Column({ space: 14 }) {
			if (this.cModel !== '' || this.cModelId !== '') {
				Row({ space: 12 }) {
					Row() {
						SymbolGlyph($r('sys.symbol.wand_and_stars'))
							.fontSize(this.nativeFontSize(18))
							.fontColor([this.activeAccentHex()])
					}
					.width(40)
					.height(40)
					.borderRadius(12)
					.backgroundColor(this.accentTint(this.window.themeDark ? 0.2 : 0.14))
					.justifyContent(FlexAlign.Center)
					.alignItems(VerticalAlign.Center)

					Column({ space: 2 }) {
						Text(this.cModel !== '' ? this.cModel : this.cModelId)
							.fontSize(this.nativeFontSize(15))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.primaryTextColor())
							.maxLines(1)
							.textOverflow({ overflow: TextOverflow.Ellipsis })
						Text(this.cContextWindow > 0
							? `${this.cModelProvider} · ${Math.round(this.cContextWindow / 1000)}K`
							: this.cModelProvider)
							.fontSize(this.nativeFontSize(12))
							.fontColor(this.secondaryTextColor())
							.maxLines(1)
					}
					.layoutWeight(1)
					.alignItems(HorizontalAlign.Start)
				}
				.width('100%')
				.padding(12)
				.borderRadius(16)
				.backgroundColor(this.chipBg())
			}

			// Thinking ladder with smooth animated energy bar
			Column({ space: 8 }) {
				Row() {
					Text($r('app.string.composer_thinking_section'))
						.fontSize(this.nativeFontSize(12.5))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.secondaryTextColor())
					Blank()
					Text(this.thinkingLabelRes(this.cThinking))
						.fontSize(this.nativeFontSize(12))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.activeAccentHex())
				}
				.width('100%')

				Stack({ alignContent: Alignment.Start }) {
					Row()
						.width('100%')
						.height(5)
						.borderRadius(3)
						.backgroundColor(this.window.themeDark ? '#24FFFFFF' : '#14000000')
					Row()
						.width(this.thinkingEnergyPercent(this.cThinking))
						.height(5)
						.borderRadius(3)
						.backgroundColor(this.activeAccentHex())
						.animation({ curve: motionSpatialSlow() })
				}
				.width('100%')

				Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Start }) {
					ForEach(this.thinkingRungs(), (level: string) => {
						Button({ type: ButtonType.Capsule }) {
							Text(this.thinkingLabelRes(level))
								.fontSize(this.nativeFontSize(12.5))
								.fontWeight(this.cThinking === level ? FontWeight.Medium : FontWeight.Normal)
								.fontColor(this.cThinking === level ? this.inkOnAccent() : this.primaryTextColor())
						}
						.height(32)
						.padding({ left: 12, right: 12 })
						.margin({ right: 6, bottom: 6 })
						.backgroundColor(this.cThinking === level ? this.activeAccentHex() : this.chipBg())
						.stateStyles({ pressed: { .scale({ x: 0.94, y: 0.94 }) } })
						.animation({ curve: motionSpatialDefault() })
						.onClick(() => {
							triggerHaptic('select');
							this.getUIContext().animateTo({ curve: motionSpatialDefault() }, () => {
								this.cThinking = level;
							});
							this.composerIntent('thinking', level);
							this.modelSheetOpen = false;
						})
					}, (level: string) => level)
				}
				.width('100%')
			}
			.width('100%')

			// Model list
			Text($r('app.string.composer_model_switch_section'))
				.fontSize(this.nativeFontSize(12.5))
				.fontWeight(FontWeight.Medium)
				.fontColor(this.secondaryTextColor())
				.width('100%')

			if (this.cModels.length > 6) {
				TextInput({ text: this.modelSearchQuery, placeholder: $r('app.string.composer_model_search') })
					.width('100%')
					.height(38)
					.borderRadius(12)
					.padding({ left: 12, right: 12 })
					.fontSize(this.nativeFontSize(13.5))
					.fontColor(this.primaryTextColor())
					.placeholderColor(this.secondaryTextColor())
					.backgroundColor(this.chipBg())
					.onChange((val: string) => {
						this.modelSearchQuery = val;
					})
			}

			if (this.cModels.length === 0) {
				Text($r('app.string.composer_model_empty'))
					.fontSize(this.nativeFontSize(13))
					.fontColor(this.secondaryTextColor())
					.width('100%')
					.padding({ top: 18, bottom: 18 })
					.textAlign(TextAlign.Center)
			} else {
				List({ space: 4 }) {
					ForEach(this.filteredModels(), (option: ComposerModelOption) => {
						ListItem() {
							Row({ space: 10 }) {
								Column({ space: 2 }) {
									Text(option.name)
										.fontSize(this.nativeFontSize(14))
										.fontWeight(this.cModelId === option.id ? FontWeight.Medium : FontWeight.Normal)
										.fontColor(this.primaryTextColor())
										.maxLines(1)
										.textOverflow({ overflow: TextOverflow.Ellipsis })
									Text(option.provider)
										.fontSize(this.nativeFontSize(11.5))
										.fontColor(this.secondaryTextColor())
										.maxLines(1)
								}
								.layoutWeight(1)
								.alignItems(HorizontalAlign.Start)

								if (this.cModelId === option.id) {
									SymbolGlyph($r('sys.symbol.checkmark'))
										.fontSize(this.nativeFontSize(16))
										.fontColor([this.activeAccentHex()])
								}
							}
							.width('100%')
							.padding({ left: 12, right: 12, top: 10, bottom: 10 })
							.borderRadius(14)
							.backgroundColor(this.cModelId === option.id ? this.accentTint(this.window.themeDark ? 0.18 : 0.11) : Color.Transparent)
							.stateStyles({ pressed: { .scale({ x: 0.98, y: 0.98 }).opacity(0.85) } })
							.animation({ curve: motionSpatialSlow() })
							.onClick(() => {
								triggerHaptic('select');
								this.cModelId = option.id;
								this.cModel = option.name;
								this.cModelProvider = option.provider;
								this.composerIntent('model', option.id);
								this.modelSheetOpen = false;
							})
						}
					}, (option: ComposerModelOption) => option.id)
				}
				.width('100%')
				.layoutWeight(1)
				.scrollBar(BarState.Off)
			}
		}
		.width('100%')
		.height('100%')
		.padding({ left: 16, right: 16, top: 6, bottom: 16 })
		.alignItems(HorizontalAlign.Start)
	}

	/**
	 * Native immersive light-sense composer bar (`ImmersiveMaterial` + active
	 * `HdsVisualComponent` edge flow light + model/thinking picker + CoreSpeechKit
	 * mic + spring-animated send/stop).
	 */
	@Builder
	composerBar() {
		if (!this.tabRowOpen && !this.sideRailOn()) {
			Row({ space: 8 }) {
				Button() {
					SymbolGlyph(this.tabSymbolFor(this.activeTab, true))
						.fontSize(this.nativeFontSize(20))
						.fontColor([this.activeAccentHex()])
						.renderingStrategy(SymbolRenderingStrategy.SINGLE)
						.symbolEffect(
							new BounceSymbolEffect(EffectScope.WHOLE, EffectDirection.UP),
							this.tabEffectTrigger(this.activeTab),
						)
				}
				.width(44)
				.height(44)
				.borderRadius(22)
				.backgroundColor(this.apiLevel >= 26 ? Color.Transparent : this.sidebarSurfaceBg())
				.systemMaterial(this.chromeGlassMaterial())
				.accessibilityText($r('app.string.tab_chat'))
				.onClick(() => {
					this.getUIContext().animateTo({ curve: motionSpatialDefault() }, () => {
						this.tabRowOpen = true;
					});
				})

				this.composerGlassCard()
			}
			.width('100%')
			.padding({ left: 12, right: 12, bottom: 6 })
			.alignItems(VerticalAlign.Bottom)
		} else if (this.tabRowOpen && !this.sideRailOn()) {
			Row({ space: 8 }) {
				Button() {
					Text(this.cDraft !== '' ? this.cDraft : this.cPlaceholder)
						.fontSize(this.nativeFontSize(14.5))
						.fontColor(this.cDraft !== '' ? this.primaryTextColor() : this.tabIdleColor())
						.maxLines(1)
						.textOverflow({ overflow: TextOverflow.Ellipsis })
						.layoutWeight(1)
						.textAlign(TextAlign.Start)
				}
				.layoutWeight(1)
				.height(42)
				.borderRadius(21)
				.padding({ left: 14, right: 14 })
				.backgroundColor(this.apiLevel >= 26 ? Color.Transparent : this.sidebarSurfaceBg())
				.systemMaterial(this.chromeGlassMaterial())
				.onClick(() => {
					this.getUIContext().animateTo({ curve: motionSpatialDefault() }, () => {
						this.tabRowOpen = false;
					});
				})
			}
			.width('100%')
			.padding({ left: 12, right: 12, bottom: 6 })
		} else {
			Row() {
				this.composerGlassCard()
			}
			.width('100%')
			.constraintSize({ maxWidth: 860 })
			.padding({ left: 14, right: 14, bottom: 6 })
		}
	}

	@Builder
	composerGlassCard() {
		Stack({ alignContent: Alignment.Center }) {
			// Active edge flow light communicates live streaming or voice capture state.
			if (this.apiLevel >= 20 && (this.cStreaming || this.nativeVoiceActive)) {
				HdsVisualComponent()
					.scene(HdsSceneType.DUAL_EDGE_FLOW_LIGHT_WITH_BACKGROUND_MASK, this.composerSceneController)
					.width('100%')
					.height('100%')
					.borderRadius(24)
					.clip(true)
					.hitTestBehavior(HitTestMode.None)
			}

			Column({ space: 4 }) {
				// Top control strip: Model + Thinking chip, attachments, live voice indicator
				Row({ space: 6 }) {
					Button({ type: ButtonType.Capsule }) {
						Row({ space: 4 }) {
							SymbolGlyph($r('sys.symbol.wand_and_stars'))
								.fontSize(this.nativeFontSize(12))
								.fontColor([this.activeAccentHex()])
							Text(this.cModel !== '' ? this.cModel : $r('app.string.composer_model_select'))
								.fontSize(this.nativeFontSize(12))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.primaryTextColor())
								.maxLines(1)
								.textOverflow({ overflow: TextOverflow.Ellipsis })
								.constraintSize({ maxWidth: 168 })
							Text('·')
								.fontSize(this.nativeFontSize(12))
								.fontColor(this.secondaryTextColor())
							Text(this.thinkingLabelRes(this.cThinking))
								.fontSize(this.nativeFontSize(11.5))
								.fontColor(this.secondaryTextColor())
								.maxLines(1)
							SymbolGlyph($r('sys.symbol.chevron_down'))
								.fontSize(this.nativeFontSize(10))
								.fontColor([this.secondaryTextColor()])
						}
						.alignItems(VerticalAlign.Center)
					}
					.height(26)
					.padding({ left: 9, right: 8 })
					.responseRegion({ x: 0, y: -9, width: '100%', height: 44 })
					.backgroundColor(this.window.themeDark ? '#1AFFFFFF' : '#0B000000')
					.stateStyles({ pressed: { .scale({ x: 0.96, y: 0.96 }).opacity(0.8) } })
					.animation({ curve: motionSpatialDefault() })
					.onClick(() => {
						triggerHaptic('select');
						this.modelSearchQuery = '';
						this.modelSheetOpen = true;
					})

					if (this.cAttach > 0) {
						Text(`+${this.cAttach}`)
							.fontSize(this.nativeFontSize(11.5))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.activeAccentHex())
							.padding({ left: 8, right: 8, top: 3, bottom: 3 })
							.borderRadius(999)
							.backgroundColor(this.accentTint(this.window.themeDark ? 0.2 : 0.12))
					}

					if (this.nativeVoiceActive || this.cVoice === 'recording') {
						Row({ space: 4 }) {
							SymbolGlyph($r('sys.symbol.waveform'))
								.fontSize(this.nativeFontSize(12))
								.fontColor([this.errorColor()])
							Text($r('app.string.composer_voice_listening'))
								.fontSize(this.nativeFontSize(11.5))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.errorColor())
						}
						.padding({ left: 8, right: 8, top: 3, bottom: 3 })
						.borderRadius(999)
						.backgroundColor(this.window.themeDark ? '#2AF38BA0' : '#18C53A4A')
					}

					Blank()

					// Quick mention (@) and slash command (/) triggers forwarding to WebView sheets.
					Button({ type: ButtonType.Capsule }) {
						Text('@')
							.fontSize(this.nativeFontSize(13))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.secondaryTextColor())
					}
					.height(26)
					.width(28)
					.padding(0)
					.responseRegion({ x: -3, y: -9, width: 34, height: 44 })
					.backgroundColor(this.window.themeDark ? '#1AFFFFFF' : '#0B000000')
					.accessibilityText($r('app.string.composer_mention_a11y'))
					.onClick(() => {
						triggerHaptic('tick');
						this.composerIntent('mention', '@');
					})

					Button({ type: ButtonType.Capsule }) {
						Text('/')
							.fontSize(this.nativeFontSize(13))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.secondaryTextColor())
					}
					.height(26)
					.width(28)
					.padding(0)
					.responseRegion({ x: -3, y: -9, width: 34, height: 44 })
					.backgroundColor(this.window.themeDark ? '#1AFFFFFF' : '#0B000000')
					.accessibilityText($r('app.string.composer_slash_a11y'))
					.onClick(() => {
						triggerHaptic('tick');
						this.composerIntent('slash', '/');
					})
				}
				.width('100%')
				.padding({ left: 6, right: 6, top: 2 })

				// Input row
				Row({ space: 6 }) {
					Button({ type: ButtonType.Circle }) {
						Image($r('app.media.composer_attach'))
							.width(19)
							.height(19)
							.fillColor(this.tabIdleColor())
					}
					.width(36)
					.height(36)
					.responseRegion({ x: -4, y: -4, width: 44, height: 44 })
					.backgroundColor(Color.Transparent)
					.accessibilityText($r('app.string.composer_attach_a11y'))
					.stateStyles({ pressed: { .scale({ x: 0.9, y: 0.9 }).opacity(0.75) } })
					.animation({ curve: motionSpatialDefault() })
					.onClick(() => {
						this.tapHaptic();
						void this.presentAttachPicker();
					})

					TextArea({ text: this.cDraft, placeholder: this.cPlaceholder })
						.layoutWeight(1)
						.fontSize(this.nativeFontSize(15))
						.fontColor(this.primaryTextColor())
						.placeholderColor(this.window.themeDark ? '#8E8A93' : '#95919B')
						.placeholderFont({ size: this.nativeFontSize(15) })
						.backgroundColor(Color.Transparent)
						.constraintSize({ minHeight: 38, maxHeight: 112 })
						.barState(BarState.Auto)
						.padding({ left: 4, right: 4, top: 8, bottom: 8 })
						.enterKeyType(EnterKeyType.Send)
						.onChange((value: string) => {
							this.cDraft = value;
							this.composerIntent('draft', value);
						})
						.onSubmit(() => {
							if (this.cCanSend) {
								this.sendEffectTick++;
								this.tapHaptic();
								this.composerIntent('send', this.cDraft);
							}
						})

					Button({ type: ButtonType.Circle }) {
						SymbolGlyph((this.nativeVoiceActive || this.cVoice === 'recording')
							? $r('sys.symbol.waveform')
							: $r('sys.symbol.mic_fill'))
							.fontSize(this.nativeFontSize(18))
							.fontColor([(this.nativeVoiceActive || this.cVoice === 'recording') ? Color.White : this.tabIdleColor()])
							.renderingStrategy(SymbolRenderingStrategy.SINGLE)
					}
					.width(36)
					.height(36)
					.responseRegion({ x: -4, y: -4, width: 44, height: 44 })
					.backgroundColor((this.nativeVoiceActive || this.cVoice === 'recording')
						? this.errorColor()
						: Color.Transparent)
					.enabled(this.nativeVoiceActive || this.composerAsr.isCapabilityAvailable() || this.cVoice === 'idle' || this.cVoice === 'recording')
					.opacity((this.nativeVoiceActive || this.composerAsr.isCapabilityAvailable() || this.cVoice === 'idle' || this.cVoice === 'recording') ? 1 : 0.4)
					.accessibilityText($r('app.string.composer_voice_a11y'))
					.stateStyles({ pressed: { .scale({ x: 0.9, y: 0.9 }) } })
					.animation({ curve: motionSpatialFast() })
					.onClick(() => {
						this.tapHaptic();
						void this.toggleComposerVoice();
					})

					if (this.cStreaming) {
						Button({ type: ButtonType.Circle }) {
							SymbolGlyph($r('sys.symbol.stop_circle_fill'))
								.fontSize(this.nativeFontSize(18))
								.fontColor([this.errorColor()])
								.renderingStrategy(SymbolRenderingStrategy.SINGLE)
						}
						.width(34)
						.height(34)
						.responseRegion({ x: -5, y: -5, width: 44, height: 44 })
						.backgroundColor(this.window.themeDark ? '#2AF38BA0' : '#18C53A4A')
						.accessibilityText($r('app.string.composer_stop_a11y'))
						.stateStyles({ pressed: { .scale({ x: 0.88, y: 0.88 }) } })
						.animation({ curve: motionSpatialFast() })
						.onClick(() => {
							triggerHaptic('warning');
							this.composerIntent('stop', '');
						})
					}

					Button({ type: ButtonType.Circle }) {
						SymbolGlyph($r('sys.symbol.arrow_up'))
							.fontSize(this.nativeFontSize(18))
							.fontColor([this.inkOnAccent()])
							.renderingStrategy(SymbolRenderingStrategy.SINGLE)
							.symbolEffect(
								new BounceSymbolEffect(EffectScope.WHOLE, EffectDirection.UP),
								this.sendEffectTick,
							)
					}
					.width(36)
					.height(36)
					.responseRegion({ x: -4, y: -4, width: 44, height: 44 })
					.backgroundColor(this.activeAccentHex())
					.enabled(this.cCanSend)
					.opacity(this.cCanSend ? 1 : 0.36)
					.accessibilityText($r('app.string.composer_send_a11y'))
					.stateStyles({ pressed: { .scale({ x: 0.88, y: 0.88 }) } })
					.animation({ curve: motionSpatialFast() })
					.onClick(() => {
						this.sendEffectTick++;
						this.tapHaptic();
						this.composerIntent('send', this.cDraft);
					})
				}
				.width('100%')
				.alignItems(VerticalAlign.Bottom)
			}
			.width('100%')
			.padding({ left: 8, right: 8, top: 8, bottom: 7 })
		}
		.layoutWeight(1)
		.borderRadius(24)
		.backgroundBlurStyle(this.blurStyleForTier(), { colorMode: this.blurMode() })
		.backgroundColor(this.chromeFrostBg())
		.systemMaterial(this.chromeGlassMaterial())
		.border({
			width: 0.5,
			color: (this.cStreaming || this.nativeVoiceActive)
				? this.accentTint(0.36)
				: (this.window.themeDark ? '#33FFFFFF' : '#16000000'),
		})
		.shadow({
			radius: 22,
			color: this.window.themeDark ? '#59000000' : '#16000000',
			offsetY: 6,
		})
		.translate({ y: this.composerDragY })
		.scale(this.composerDragging ? { x: 1.015, y: 0.985 } : { x: 1, y: 1 })
		.animation({ curve: motionSpatialRelease() })
		.gesture(
			PanGesture({ direction: PanDirection.Vertical, distance: 10 })
				.onActionStart(() => {
					this.composerDragging = true;
				})
				.onActionUpdate((event: GestureEvent) => {
					this.composerDragY = this.clampRubber(event.offsetY, 10);
				})
				.onActionEnd(() => {
					this.composerDragging = false;
					this.composerDragY = 0;
				})
				.onActionCancel(() => {
					this.composerDragging = false;
					this.composerDragY = 0;
				}),
		)
	}

	/**
	 * Immersive material for the floating bar. `interactive` gives the press
	 * deformation, `lightEffect` is the light that follows the finger; both are
	 * the reason this bar must stay a native TabBar.
	 */
	private currentMaterial(): uiMaterial.ImmersiveMaterial | undefined {
		// ImmersiveMaterial shipped in API 26 while the install floor stays at
		// API 12: touching the symbol on an older device would abort the bar.
		// Undefined keeps `barFloatingStyle` on its plain material.
		if (this.apiLevel < 26) {
			return undefined;
		}
		const styles: uiMaterial.ImmersiveStyle[] = [
			uiMaterial.ImmersiveStyle.REGULAR,
			uiMaterial.ImmersiveStyle.THICK,
			uiMaterial.ImmersiveStyle.THIN,
			uiMaterial.ImmersiveStyle.ULTRA_THIN,
		];
		const index = this.materialStyle >= 0 && this.materialStyle < styles.length ? this.materialStyle : 0;
		return new uiMaterial.ImmersiveMaterial({
			style: styles[index],
			// A translucent tint keeps the pill reading as glass over flat
			// page backgrounds: without it the deep REGULAR material against a
			// solid page colour looks like an opaque slab instead of a capsule
			// floating over the surface. White is stronger on dark (the pill
			// lifts off the page), near-neutral on light (the glass is already
			// bright there).
			materialColor: this.window.themeDark ? '#26FFFFFF' : '#0DFFFFFF',
			interactive: true,
			// Warm gold to match the brand accent; pure white reads as a flash.
			lightEffect: { color: this.window.themeDark ? '#F0C860' : '#B8860B' },
			// Thin materials need the system's auto-inverted labels to stay
			// readable over bright content.
			colorInvert: index >= 2,
			applyShadow: true,
		});
	}

	/**
	 * Two slow lights travelling along the pill's long edges.
	 *
	 * The platform ships this as a ready-made visual component
	 * (`HdsVisualComponent` + a scene controller), not as a set of shader
	 * parameters to assemble by hand, and it names capsules as the scenario.
	 * It reads as the bar having a physical rim rather than being a blurred
	 * rectangle, and it costs no content area — the light stays on the edge.
	 *
	 * The controller lives for the page's lifetime: the scene is stateful, and a
	 * fresh controller per build would restart the animation on every scroll
	 * tick that happens to rebuild the bar.
	 */
	private pillSceneController: HdsSceneController = new HdsSceneController()
		.setSceneParams({
			// The mask is the layer the light is drawn on; transparent keeps the
			// capsule itself invisible so only the moving rim shows through.
			backgroundMaskColors: [Color.Transparent, Color.Transparent],
			firstEdgeFlowLight: {
				// The two edges drift out of phase, so the rim never flashes as
				// one whole outline at the same instant. Gold matches the brand
				// accent the pill's material already uses.
				startPos: 0,
				endPos: 0.55,
				color: '#E8C070',
			},
			secondEdgeFlowLight: {
				startPos: 0.5,
				endPos: 1.05,
				color: '#8FA8D8',
			},
		});

	/**
	 * The pill's edge light, drawn as a capsule matching the bar's geometry.
	 *
	 * Sits behind the bar (lower zIndex) so the light shows only where it
	 * escapes the pill's own outline; the content of the bar stays untouched.
	 * Gated at the API where the scene exists, and skipped while the bar is
	 * hidden so the scene is not left animating off-screen.
	 */
	@Builder
	pillEdgeLight() {
		if (this.apiLevel >= 20 && this.activeTab !== 0 && this.bottomChromeVisible() === Visibility.Visible) {
			// The scene lights the component's own outline, so it has to be the
			// pill's size and shape — a full-width strip drew a line across the
			// whole screen instead of a rim around the capsule.
			//
			// Wrapped in a clipped Stack: the scene is a shader drawn across its
			// node, and on its own it painted outside the capsule too — those
			// streaks landed on the settings icons above the bar.
			Stack() {
				HdsVisualComponent()
					.scene(HdsSceneType.DUAL_EDGE_FLOW_LIGHT_WITH_BACKGROUND_MASK, this.pillSceneController)
					.width('100%')
					.height('100%')
			}
			.width(this.pillWidth())
			.height(BAR_HEIGHT)
			.borderRadius(BAR_HEIGHT / 2)
			.clip(true)
			.margin({ bottom: this.insets().bottom + BAR_GAP })
			.zIndex(4)
			.hitTestBehavior(HitTestMode.None)
		}
	}

	/**
	 * The pill's own width, following the same three tiers the bar is given in
	 * `barFloatingStyle`. Kept in one place so the light and the capsule cannot
	 * drift apart when a breakpoint moves.
	 */
	private pillWidth(): number {
		const w = this.metrics.widthVp;
		if (w >= 600) {
			return 320;
		}
		if (w >= 400) {
			return 280;
		}
		return 228;
	}

	/**
	 * Immersive material for a sheet. Dialogs sit above content and take the
	 * thick end of the ladder (the guide's recommendation for popups), so the
	 * form stays legible while the page shows through. No `interactive` press
	 * deformation: a sheet is dragged and tapped, not pressed as a surface, and
	 * the light effect would read on the backdrop rather than on a control.
	 * Undefined below API 26 keeps the opaque sheet background.
	 */
	private sheetMaterial(): uiMaterial.ImmersiveMaterial | undefined {
		if (this.apiLevel < 26) {
			return undefined;
		}
		return new uiMaterial.ImmersiveMaterial({
			style: uiMaterial.ImmersiveStyle.THICK,
			// Without a tint the material takes the SYSTEM surface colour, and
			// the app pins that to the page scheme — but a sheet created before
			// a theme flip keeps the colour it was born with, which is how a
			// white sheet ended up over a dark page. The tint is derived from
			// `themeDark` so the sheet is right the moment it opens.
			materialColor: this.window.themeDark ? '#26FFFFFF' : '#0DFFFFFF',
			interactive: false,
			applyShadow: true,
		});
	}

	/** Page → native: open the pair-code sheet and listen for nearby LAN beacons. */
	openPairSheet(): void {
		triggerHaptic('select');
		this.sheetSchemeDark = this.window.themeDark;
		this.pairCode = '';
		this.pairHost = this.lastPairHost;
		this.nearbyHosts = pruneStaleLanHosts(this.nearbyHosts);
		this.sheetKind = 'pair';
		this.connectSheetGeoId = 'connect_sheet_pair';
		this.getUIContext().animateTo({
			curve: motionSpatialDefault(),
			onFinish: () => {
				this.connectSheetGeoId = '';
			},
		}, () => {
			this.sheetVisible = true;
		});
		void this.lanScanner.start((host: NearbyLanHost) => {
			this.nearbyHosts = upsertLanHost(pruneStaleLanHosts(this.nearbyHosts), host);
			if (this.pairHost.trim() === '') {
				this.pairHost = formatLanHostEndpoint(host);
			}
		});
	}

	/** Page → native: open the remote-link sheet, empty.
	 *  The form is a one-shot hand-off: reusing the previous link would look
	 *  like a pre-filled suggestion and made a mistyped link reappear. */
	openLinkSheet(): void {
		triggerHaptic('select');
		this.lanScanner.stop();
		this.sheetSchemeDark = this.window.themeDark;
		this.linkUrl = '';
		this.linkName = '';
		this.sheetKind = 'link';
		this.connectSheetGeoId = 'connect_sheet_link';
		this.getUIContext().animateTo({
			curve: motionSpatialDefault(),
			onFinish: () => {
				this.connectSheetGeoId = '';
			},
		}, () => {
			this.sheetVisible = true;
		});
	}

	/** Page → native: the pair/link submission was accepted — close the sheet.
	 *  The native side never closes it on submit: a rejected pair code or an
	 *  unreachable host is reported back by the page, and the values have to
	 *  stay visible to be corrected. */
	closeConnectSheet(): void {
		this.sheetVisible = false;
		this.startConnectLanScan();
	}

	/** Page → native: open the session switcher with its rows. */
	openSessionsSheet(payload: string): void {
		const parsed = this.parseSessions(payload);
		if (parsed === undefined) {
			return;
		}
		this.sessionRows = parsed.sessions;
		this.sessionOrphans = parsed.orphans ?? [];
		this.sessionCanCreateGroup = parsed.canCreateGroup === true;
		this.sessionQuery = '';
		this.sessionSheetOpen = true;
	}

	/** Page → native: refresh the live session mirror for both the wide pane,
	 *  desktop card, and open phone sheet. */
	setSessions(payload: string): void {
		const parsed = this.parseSessions(payload);
		if (parsed === undefined) {
			return;
		}
		this.sessionRows = parsed.sessions;
		this.sessionOrphans = parsed.orphans ?? [];
		this.sessionCanCreateGroup = parsed.canCreateGroup === true;
		if (this.connectLive() && this.sessionRows.length > 0) {
			this.flushVerifiedDirectCredential();
		}
		this.publishCard();
	}

	/** Page → native: mirror the connect guide (skipped / offline / error). */
	setConnectInfo(payload: string): void {
		try {
			const parsed: ConnectInfoPayload = JSON.parse(payload) as ConnectInfoPayload;
			if (parsed === null || parsed === undefined) {
				return;
			}
			this.connectSkipped = parsed.skipped === true;
			this.connectOffline = parsed.offline === true;
			this.connectError = typeof parsed.error === 'string' ? parsed.error : '';
			this.connectPhase = typeof parsed.phase === 'string' ? parsed.phase : '';
			this.connectTarget = typeof parsed.target === 'string' ? parsed.target : '';
			if (this.connectError !== '') {
				this.pendingDirectLinkUrl = '';
			}
			this.publishCard();
		} catch (e) {
			console.warn(`[musepi] connect info parse failed: ${JSON.stringify(e)}`);
		}
	}

	private connectInFlight(): boolean {
		return this.connectPhase === 'connecting' || this.connectPhase === 'waiting' || this.connectPhase === 'reconnecting';
	}

	private connectPhaseLabel(): string {
		if (this.connectPhase === 'waiting') {
			return this.localizedText($r('app.string.connect_phase_waiting'), '正在等待主机握手…', 'Waiting for host handshake…');
		}
		if (this.connectPhase === 'reconnecting') {
			return this.localizedText($r('app.string.connect_phase_reconnecting'), '正在重新连接主机…', 'Reconnecting to host…');
		}
		return this.localizedText($r('app.string.connect_phase_connecting'), '正在连接…', 'Connecting…');
	}

	private cancelConnect(): void {
		this.pushToPage('window.__musepiCancelConnect && window.__musepiCancelConnect()');
	}

	/** Page → native: saved computers for the native connect page. */
	setHosts(payload: string): void {
		try {
			const parsed: ConnectHostRow[] = JSON.parse(payload) as ConnectHostRow[];
			if (!Array.isArray(parsed)) {
				return;
			}
			this.connectHosts = parsed.filter((row: ConnectHostRow): boolean =>
				typeof row === 'object' && row !== null && typeof row.id === 'string' && typeof row.label === 'string');
			// "Ever bound" is judged by whether a host was ever saved, and the
			// shell records it separately because at cold start it must decide
			// the landing tab before the page pushes anything. Never cleared:
			// deleting every saved computer still leaves a device that knows
			// how to connect, and the guide remains one tap away on its tab.
			if (this.connectHosts.length > 0 && PrefsStore.get('everBound', '0') !== '1') {
				PrefsStore.set('everBound', '1');
				this.everBound = true;
			}
			this.publishCard();
		} catch (e) {
			console.warn(`[musepi] hosts parse failed: ${JSON.stringify(e)}`);
		}
	}

	/**
	 * A refused camera grant is otherwise invisible: the scanner simply never
	 * opens. Say why, then offer the permission page — once HarmonyOS stops
	 * showing the dialog, that page is the only way back in.
	 */
	private promptCameraDenied(): void {
		try {
			this.getUIContext().getPromptAction().showToast({
				message: $r('app.string.camera_permission_needed'),
				duration: 2500,
			});
		} catch (e) {
			console.warn(`[musepi] camera toast failed: ${JSON.stringify(e)}`);
		}
		this.openCameraSettings();
	}

	/** Native connect page → scan with the system Scan Kit — the platform's
	 *  own barcode UI, not the WebView's getUserMedia overlay (which stays the
	 *  Android path). The raw result is pushed to the page, which resolves the
	 *  credential and connects; the E2E link never lands in ArkTS beyond the
	 *  moment of handoff. */
	/** Native biometric / screen-lock prompt exposed to both bridge and remote-connect flows. */
	private async authenticateNative(title?: string, subtitle?: string): Promise<boolean> {
		const isZh = PrefsStore.get('locale', 'zh-CN').startsWith('zh');
		return authenticateUser(title, isZh, subtitle);
	}

	private markNativeAuthVerifiedInPage(): void {
		this.runPageJs(
			'window.__musepiMarkNativeAuthVerified ? window.__musepiMarkNativeAuthVerified() : (window.__musepiNativeAuthVerified = Date.now())',
			'native auth verified',
		);
	}

	private getSpeechCapabilitiesJson(): string {
		const recAvail = this.composerAsr.isCapabilityAvailable();
		const ttsSnap = this.bridgeTts.getSnapshot();
		const asrSnap = this.composerAsr.getSnapshot();
		const voices: Array<Record<string, string>> = [];
		for (const voice of ttsSnap.voices) {
			const rec: Record<string, string> = {};
			rec['id'] = `${voice.person}`;
			rec['name'] = voice.label;
			rec['locale'] = voice.language;
			voices.push(rec);
		}
		const out: Record<string, Object> = {};
		out['backend'] = 'harmony';
		out['recognitionAvailable'] = recAvail;
		out['synthesisAvailable'] = ttsSnap.state !== 'unavailable';
		out['ttsStatus'] = ttsSnap.state === 'initializing'
			? 'initializing'
			: (ttsSnap.state === 'unavailable' ? 'unavailable' : 'ready');
		out['voices'] = voices;
		out['locales'] = asrSnap.supportedLanguages.length > 0 ? asrSnap.supportedLanguages : ['zh-CN', 'en-US'];
		return JSON.stringify(out);
	}

	private async bridgeStartDictation(locale?: string): Promise<boolean> {
		if (!this.composerAsr.isCapabilityAvailable()) {
			this.runPageJs(
				'window.__harmonySpeechError && window.__harmonySpeechError("syscap_unavailable")',
				'speech unavailable',
			);
			return false;
		}
		const ctx = this.getUIContext().getHostContext();
		if (ctx === undefined) {
			this.runPageJs(
				'window.__harmonySpeechError && window.__harmonySpeechError("context_unavailable")',
				'speech ctx error',
			);
			return false;
		}
		this.bridgeDictationActive = true;
		const appLocale = PrefsStore.get('locale', 'zh-CN');
		const voiceLocale = (locale !== undefined && locale.trim() !== '')
			? locale.trim()
			: PrefsStore.get('voiceLocale', 'system');
		const started = await this.composerAsr.startDictation(
			ctx,
			(snap: SpeechRecognizerSnapshot): void => {
				if (!this.bridgeDictationActive) {
					return;
				}
				if (snap.state === 'listening') {
					this.runPageJs('window.__harmonySpeechState && window.__harmonySpeechState("listening")', 'speech state');
				} else if (snap.state === 'error' || snap.state === 'unavailable') {
					this.bridgeDictationActive = false;
					const errText = snap.lastError !== '' ? snap.lastError : snap.state;
					this.runPageJs(`window.__harmonySpeechError && window.__harmonySpeechError(${JSON.stringify(errText)})`, 'speech error');
					return;
				}
				if (snap.transcript !== '') {
					if (snap.isFinal) {
						this.bridgeDictationActive = false;
						this.runPageJs(`window.__harmonySpeechFinal && window.__harmonySpeechFinal(${JSON.stringify(snap.transcript)})`, 'speech final');
					} else {
						this.runPageJs(`window.__harmonySpeechPartial && window.__harmonySpeechPartial(${JSON.stringify(snap.transcript)})`, 'speech partial');
					}
				} else if (snap.state === 'ready' || snap.state === 'idle') {
					this.bridgeDictationActive = false;
					this.runPageJs('window.__harmonySpeechState && window.__harmonySpeechState("idle")', 'speech idle');
				}
			},
			voiceLocale,
			appLocale,
		);
		if (!started) {
			this.bridgeDictationActive = false;
		}
		return started;
	}

	private bridgeStopDictation(): void {
		this.bridgeDictationActive = false;
		this.composerAsr.stopDictation();
	}

	private async bridgeSpeakText(text: string, locale?: string, rate?: number, pitch?: number): Promise<boolean> {
		const appLocale = PrefsStore.get('locale', 'zh-CN');
		const voiceLocale = (locale !== undefined && locale.trim() !== '')
			? locale.trim()
			: PrefsStore.get('voiceLocale', 'system');
		return this.bridgeTts.speakText(
			text,
			voiceLocale,
			appLocale,
			rate,
			pitch,
			undefined,
			(ok: boolean, error: string): void => {
				if (ok) {
					this.runPageJs('window.__harmonySpeechTtsDone && window.__harmonySpeechTtsDone()', 'tts done');
				} else {
					this.runPageJs(`window.__harmonySpeechTtsError && window.__harmonySpeechTtsError(${JSON.stringify(error)})`, 'tts error');
				}
			},
		);
	}

	private bridgeStopSpeaking(): void {
		this.bridgeTts.stop();
	}

	/**
	 * Guard remote computer connections when `requireAuth` is enabled in Settings.
	 * Gracefully continues with a notice if the device has no lock screen enrolled.
	 */
	private async verifyConnectionAuth(title?: string): Promise<boolean> {
		if (PrefsStore.get('requireAuth', '0') !== '1') {
			return true;
		}
		if (!isSystemAuthAvailable()) {
			try {
				this.getUIContext().getPromptAction().showToast({
					message: $r('app.string.auth_not_enrolled_toast'),
					duration: 2200,
				});
			} catch (_e) {
				// ignore toast error
			}
			return true;
		}
		const ok = await this.authenticateNative(title);
		if (ok) {
			this.markNativeAuthVerifiedInPage();
		} else {
			triggerHaptic('warning');
			try {
				this.getUIContext().getPromptAction().showToast({
					message: $r('app.string.auth_cancelled_toast'),
					duration: 2000,
				});
			} catch (_e) {
				// ignore toast error
			}
		}
		return ok;
	}

	private async openScanner(): Promise<void> {
		const context = this.getUIContext().getHostContext();
		if (context === undefined) {
			return;
		}
		const authOk = await this.verifyConnectionAuth();
		if (!authOk) {
			return;
		}
		// Camera is a runtime permission. Scan Kit's page would ask anyway, but
		// resolving it up front makes a denial visible before the scanner opens.
		const granted = await this.ensureCameraPermission();
		if (!granted) {
			this.promptCameraDenied();
			return;
		}
		try {
			const result = await scanBarcode.startScanForResult(context, {
				scanTypes: [scanCore.ScanType.ALL],
				enableMultiMode: false,
				enableAlbum: false,
			});
			if (result && result.originalValue !== '') {
				this.pushToPage(`window.__musepiScanResult && window.__musepiScanResult(${JSON.stringify(result.originalValue)})`);
			}
		} catch (e) {
			console.warn(`[musepi] scan failed or cancelled: ${JSON.stringify(e)}`);
		}
	}

	/** Native connect page → page: connect to a saved computer by id — the
	 *  page resolves the credential (never mirrored to native) and connects. */
	connectHost(id: string): void {
		void this.connectHostGuarded(id);
	}

	private async connectHostGuarded(id: string): Promise<void> {
		const authOk = await this.verifyConnectionAuth();
		if (!authOk) {
			return;
		}
		this.pushToPage(`window.__musepiConnectHost && window.__musepiConnectHost(${JSON.stringify(id)})`);
	}

	/** Native connect page → page: dismiss the guide ("skip for now"). */
	skipConnect(): void {
		this.pushToPage('window.__musepiSkipConnect && window.__musepiSkipConnect()');
	}

	/** Native connect page → page: return from the skipped guide to the full
	 *  connect screen. */
	returnToConnect(): void {
		this.pushToPage('window.__musepiReturnToConnect && window.__musepiReturnToConnect()');
	}

	/**
	 * Safely evaluate JS on the WebView controller.
	 *
	 * `WebviewController.runJavaScript` throws synchronously with error
	 * `17100001` when called before the Web component associates the controller
	 * (e.g. `@Monitor('freeformWindow')` firing during cold start in PC mode).
	 * Guarding on `webReady` plus `try/catch` prevents cold-start crashes while
	 * `onPageEnd` pushes the initial window form and chrome layout once ready.
	 */
	private runPageJs(js: string, label: string): void {
		if (!this.webReady) {
			return;
		}
		try {
			this.controller.runJavaScript(js).catch((e: BusinessError) => {
				console.warn(`[musepi] ${label} push failed: ${JSON.stringify(e)}`);
			});
		} catch (e) {
			console.warn(`[musepi] ${label} push threw: ${JSON.stringify(e)}`);
		}
	}

	private pushToPage(js: string): void {
		this.runPageJs(js, 'page');
	}

	private parseSessions(payload: string): HarmonySessionPayload | undefined {
		try {
			const parsed: HarmonySessionPayload = JSON.parse(payload) as HarmonySessionPayload;
			if (parsed === null || parsed.sessions === undefined) {
				return undefined;
			}
			return parsed;
		} catch (e) {
			console.warn(`[musepi] session payload rejected (${payload.length} bytes)`);
			return undefined;
		}
	}

	private filteredSessions(): HarmonySessionRow[] {
		return this.filterRows(this.sessionQuery, this.sessionRows);
	}

	/** Rows the pane's own filter keeps; same predicate as the sheet's. */
	private paneSessions(): HarmonySessionRow[] {
		return this.filterRows(this.paneQuery, this.sessionRows);
	}

	private filterRows(query: string, rows: HarmonySessionRow[]): HarmonySessionRow[] {
		const needle = query.trim().toLowerCase();
		if (needle === '') {
			return rows;
		}
		return rows.filter((row: HarmonySessionRow): boolean =>
			row.title.toLowerCase().includes(needle)
			|| row.cwd.toLowerCase().includes(needle)
			|| (row.ownerName !== undefined && row.ownerName.toLowerCase().includes(needle)));
	}

	/**
	 * Split into the two groups the list shows, keeping the page's order.
	 *
	 * The payload arrives already ordered (the page sorts by recency), so the
	 * groups are a stable partition rather than a re-sort: running sessions
	 * first, everything else exactly as delivered.
	 */
	private sessionGroups(query: string, laneFilter: string = this.sessionLaneFilter): HarmonySessionGroup[] {
		const activeHost = this.activeHostLabel();
		const hostFiltered = this.sessionRows.filter((row: HarmonySessionRow): boolean =>
			matchesHostFilter(row.hostLabel, activeHost, this.sessionHostFilter));
		const rows = this.filterRows(query, hostFiltered);
		// The lane splits first: a bot is its own kind of session, so it cannot
		// sit under "running" beside a project folder. Inside each lane the
		// pinned + running/recent split applies cleanly.
		const pinnedRows: HarmonySessionRow[] = [];
		const botRows: HarmonySessionRow[] = [];
		const groupRows: HarmonySessionRow[] = [];
		const projectRows: HarmonySessionRow[] = [];
		for (const row of rows) {
			if (!matchesLaneFilter(row.lane, laneFilter) || !this.matchesStatusFilter(row)) {
				continue;
			}
			if (this.isSessionPinned(row)) {
				pinnedRows.push(row);
				continue;
			}
			if (row.lane === 'bot') {
				botRows.push(row);
			} else if (row.lane === 'group') {
				groupRows.push(row);
			} else {
				projectRows.push(row);
			}
		}
		// Session-less identities join their own lane's tail (a bot that has
		// never spoken is still a bot, an unopened room is still a room):
		// same heading, same rows, delete names the identity itself.
		if (laneFilter !== 'workbench' && this.sessionStatusFilter === 'all') {
			for (const row of this.filteredOrphans(query)) {
				if (this.isSessionPinned(row)) {
					pinnedRows.push(row);
				} else if (row.lane === 'group') {
					groupRows.push(row);
				} else {
					botRows.push(row);
				}
			}
		}
		const groups: HarmonySessionGroup[] = [];
		if (pinnedRows.length > 0) {
			groups.push({ header: $r('app.string.sessions_group_pinned'), rows: pinnedRows, key: 'pinned' });
		}
		if (laneFilter !== 'bot') {
			this.pushWorkingSplit(groups, projectRows, 'project');
		}
		// The bot lane names itself before its first row in All mode: without it
		// a bot row reads as another project folder in the same list. In Bot-only
		// mode the active pill already names the lane.
		if (laneFilter === 'all' && botRows.length > 0) {
			groups.push({ header: $r('app.string.sessions_group_bot'), rows: [], key: 'bot-head' });
		}
		this.pushWorkingSplit(groups, botRows, 'bot');
		// A room's timeline belongs to several bots at once, so it cannot sit
		// under one of them: it carries its own heading after the bot lane.
		if (groupRows.length > 0) {
			groups.push({ header: $r('app.string.sessions_group_group'), rows: [], key: 'group-head' });
		}
		this.pushWorkingSplit(groups, groupRows, 'group');
		return groups;
	}

	/** Orphan rows in sheet-row shape, name-matched against the query. */
	private filteredOrphans(query: string): HarmonySessionRow[] {
		const needle = query.trim().toLowerCase();
		const kept = needle === ''
			? this.sessionOrphans
			: this.sessionOrphans.filter((row: HarmonyOrphanRow): boolean =>
				row.name.toLowerCase().includes(needle));
		return kept.map((row: HarmonyOrphanRow): HarmonySessionRow => ({
			id: row.id,
			title: row.name,
			cwd: '',
			meta: '',
			when: '',
			current: false,
			working: false,
			lane: row.lane,
			ownerId: row.id,
			orphan: true,
			avatar: row.avatar,
			color: row.color,
			photoUrl: row.photoUrl,
		}));
	}

	/**
	 * Confirm a destructive row action, then report it like any other pick.
	 * The confirm copy is the web sheet's (删除「name」?), spelled once in the
	 * dialog message from the row's own title — no second wording to drift.
	 */
	/**
	 * Immersive material for system dialogs. The app-level switch
	 * (module.json5 `ohos.arkui.UIMaterial.state=enable`) already defaults
	 * dialogs to ULTRA_THICK; stating it per call keeps the confirm boxes
	 * immersive even if that switch is ever turned down for performance,
	 * and matches the sheets' tint rule (theme-derived, so a dialog opened
	 * right at a theme flip is born in the right scheme).
	 */
	private dialogMaterial(): uiMaterial.ImmersiveMaterial | undefined {
		if (this.apiLevel < 26) {
			return undefined;
		}
		return new uiMaterial.ImmersiveMaterial({
			style: uiMaterial.ImmersiveStyle.ULTRA_THICK,
			materialColor: this.window.themeDark ? '#26FFFFFF' : '#0DFFFFFF',
			interactive: false,
			applyShadow: true,
		});
	}

	private confirmRowAction(row: HarmonySessionRow): void {
		const lane = row.lane ?? '';
		const type = lane === 'bot'
			? 'deleteBot'
			: (lane === 'group' ? 'deleteGroup' : 'deleteSession');
		const target = (lane === 'bot' || lane === 'group') && row.ownerId !== undefined && row.ownerId !== ''
			? row.ownerId
			: row.id;
		const name = this.displaySessionTitle(row);
		this.getUIContext().getPromptAction().showDialog({
			title: $r('app.string.sessions_delete_confirm_title'),
			message: name,
			systemMaterial: this.dialogMaterial(),
			buttons: [
				{ text: $r('app.string.action_cancel'), color: '#666666' },
				{ text: $r('app.string.sessions_delete'), color: '#D64541' },
			],
		}).then((res: promptAction.ShowDialogSuccessResponse) => {
			if (res.index === 1) {
				this.sessionSheetOpen = false;
				this.pushSessionAction(type, target);
			}
		}).catch((e: BusinessError) => {
			console.warn(`[musepi] delete confirm failed: ${JSON.stringify(e)}`);
		});
	}

	/**
	 * One lane's running/recent split, appended to `groups`.
	 *
	 * A lone heading over a lone list repeats the sheet title instead of
	 * grouping anything, so a lane whose rows all share one state carries no
	 * sub-heading. The bot lane leads with its own heading (the caller has
	 * already guaranteed it is non-empty) because its rows are otherwise
	 * indistinguishable from a project folder.
	 */
	private pushWorkingSplit(groups: HarmonySessionGroup[], rows: HarmonySessionRow[], keyPrefix: string): void {
		if (rows.length === 0) {
			return;
		}
		const running: HarmonySessionRow[] = [];
		const rest: HarmonySessionRow[] = [];
		for (const row of rows) {
			if (row.working) {
				running.push(row);
			} else {
				rest.push(row);
			}
		}
		const split = running.length > 0 && rest.length > 0;
		if (running.length > 0) {
			groups.push({
				header: split ? $r('app.string.sessions_group_running') : '',
				rows: running,
				key: `${keyPrefix}-running`,
			});
		}
		if (rest.length > 0) {
			const hasTimestamps = keyPrefix === 'project'
				&& this.sessionStatusFilter === 'all'
				&& rest.some((r: HarmonySessionRow): boolean => r.updatedAt !== undefined && r.updatedAt > 0);
			if (hasTimestamps) {
				const todayRows: HarmonySessionRow[] = [];
				const yesterdayRows: HarmonySessionRow[] = [];
				const weekRows: HarmonySessionRow[] = [];
				const earlierRows: HarmonySessionRow[] = [];
				for (const item of rest) {
					const b = this.timeBucketKey(item.updatedAt);
					if (b === 'today') {
						todayRows.push(item);
					} else if (b === 'yesterday') {
						yesterdayRows.push(item);
					} else if (b === 'week') {
						weekRows.push(item);
					} else {
						earlierRows.push(item);
					}
				}
				const bucketList: HarmonySessionRow[][] = [todayRows, yesterdayRows, weekRows, earlierRows];
				const bucketKeys: string[] = ['today', 'yesterday', 'week', 'earlier'];
				let nonEmptyCount = 0;
				for (const arr of bucketList) {
					if (arr.length > 0) {
						nonEmptyCount++;
					}
				}
				for (let i = 0; i < bucketKeys.length; i++) {
					const rowsForBucket = bucketList[i]!;
					if (rowsForBucket.length === 0) {
						continue;
					}
					const bKey = bucketKeys[i]!;
					groups.push({
						header: (split || nonEmptyCount > 1 || running.length > 0)
							? this.timeBucketHeader(bKey)
							: '',
						rows: rowsForBucket,
						key: `${keyPrefix}-${bKey}`,
					});
				}
			} else {
				groups.push({
					header: split ? $r('app.string.sessions_group_recent') : '',
					rows: rest,
					key: `${keyPrefix}-recent`,
				});
			}
		}
	}

	private clickAreaRectJson(event: ClickEvent): string {
		const area = event.target?.area;
		if (area === undefined) {
			return '';
		}
		const gx = area.globalPosition.x;
		const gy = area.globalPosition.y;
		const w = area.width;
		const h = area.height;
		if (typeof gx !== 'number' || typeof gy !== 'number' || typeof w !== 'number' || typeof h !== 'number') {
			return '';
		}
		return formatMorphRectJson(gx, gy, w, h, this.paneShift());
	}

	@Monitor('sessionSheetOpen', 'sheetVisible', 'modelSheetOpen')
	onNativeModalStateChanged(): void {
		this.syncNativeModalBackdrop();
	}

	private syncNativeModalBackdrop(): void {
		const open = this.sessionSheetOpen || this.sheetVisible || this.modelSheetOpen;
		this.controller
			.runJavaScript(`window.__musepiNativeModal && window.__musepiNativeModal(${open ? 'true' : 'false'})`)
			.catch(() => {
				// Page not ready yet — onPageEnd re-syncs once loaded.
			});
	}

	private sessionAction(type: string, id: string, rectJson: string = ''): void {
		this.sessionSheetOpen = false;
		this.pushSessionAction(type, id, rectJson);
	}

	/** Native → page: one intent, never a row snapshot. */
	private pushSessionAction(type: string, id: string, rectJson: string = ''): void {
		// Preserve camelCase action names (`markRead`, `markUnread`, `markAllRead`,
		// `openBot`, `deleteSession`, etc.); stripping uppercase silently dropped them.
		const safeType = type.replace(/[^a-zA-Z]/g, '');
		const safeId = id.replace(/["\\]/g, '');
		const args = rectJson !== '' ? `"${safeType}", "${safeId}", ${JSON.stringify(rectJson)}` : `"${safeType}", "${safeId}"`;
		this.controller
			.runJavaScript(`window.__musepiSessionAction && window.__musepiSessionAction(${args})`)
			.catch((e: BusinessError) => {
				console.warn(`[musepi] session action failed: ${JSON.stringify(e)}`);
			});
	}

	/**
	 * Group heading inside the sheet list.
	 *
	 * A plain row rather than `SubHeader`: this list sits in a system sheet that
	 * already pads its content, and the heading groups the rows below it rather
	 * than introducing a section with its own actions.
	 */
	@Builder
	sessionGroupHeader(title: ResourceStr) {
		Text(title)
			.fontSize(this.nativeFontSize(12))
			.fontWeight(FontWeight.Medium)
			.fontColor(this.secondaryTextColor())
			.width('100%')
			.padding({ left: 4, top: 10, bottom: 6 })
	}

	/** One session row: native avatar badge, title + cwd/hint, delete, meta + time, current mark. */
	@Builder
	sessionRowBody(row: HarmonySessionRow) {
		Row({ space: 12 }) {
			this.sessionAvatarBadge(row)
			Column({ space: 2 }) {
				Row({ space: 5 }) {
					if (this.isSessionPinned(row)) {
						SymbolGlyph($r('sys.symbol.pin_fill'))
							.fontSize(this.nativeFontSize(12))
							.fontColor(['#D9A441'])
					}
					if (row.failed === true) {
						Row()
							.width(7)
							.height(7)
							.borderRadius(4)
							.backgroundColor('#EF4444')
					} else if (row.unread === true) {
						Row()
							.width(7)
							.height(7)
							.borderRadius(4)
							.backgroundColor(this.tabSelectedColor())
					}
					Text(this.displaySessionTitle(row))
						.fontSize(this.nativeFontSize(16))
						.fontWeight((row.current || row.unread === true) ? FontWeight.Bold : FontWeight.Medium)
						.maxLines(1)
						.textOverflow({ overflow: TextOverflow.Ellipsis })
						.layoutWeight(1)
				}
				.width('100%')
				.alignItems(VerticalAlign.Center)
				if (this.sessionSubtitle(row) !== '') {
					Text(this.sessionSubtitle(row))
						.fontSize(this.nativeFontSize(12))
						.fontColor(this.secondaryTextColor())
						.maxLines(1)
						.textOverflow({ overflow: TextOverflow.Ellipsis })
				} else if (row.orphan) {
					Text($r('app.string.sessions_orphan_hint'))
						.fontSize(this.nativeFontSize(12))
						.fontColor(this.secondaryTextColor())
						.maxLines(1)
						.textOverflow({ overflow: TextOverflow.Ellipsis })
				}
			}
			.alignItems(HorizontalAlign.Start)
			.layoutWeight(1)
			// Row-tail delete (the web sheet's ✕ seat): confirm first, then the
			// identity/session deletion the page already owns. Its own tap
			// target so the row's pick never fires from it.
			Text('✕')
				.fontSize(this.nativeFontSize(14))
				.fontColor(this.secondaryTextColor())
				.width(36)
				.height(36)
				.textAlign(TextAlign.Center)
				.accessibilityText($r('app.string.sessions_delete'))
				.onClick(() => {
					this.confirmRowAction(row);
				})
			Column({ space: 2 }) {
				Text(row.meta)
					.fontSize(this.nativeFontSize(12))
					.fontColor(this.secondaryTextColor())
					.maxLines(1)
				if (row.when !== '') {
					Text(row.when)
						.fontSize(this.nativeFontSize(12))
						.fontColor(this.secondaryTextColor())
						.maxLines(1)
				}
			}
			.alignItems(HorizontalAlign.End)
			if (row.working) {
				LoadingProgress()
					.width(16)
					.height(16)
					.color(this.tabSelectedColor())
			} else if (row.current) {
				Text('✓')
					.fontSize(this.nativeFontSize(14))
					.fontColor(this.tabSelectedColor())
			}
		}
		.width('100%')
		.constraintSize({ minHeight: 64 })
		.padding({ left: 4, right: 4 })
		.alignItems(VerticalAlign.Center)
		.accessibilityText(`${this.displaySessionTitle(row)} ${row.meta}`)
		.accessibilityDescription(row.current ? this.selectedLabel : '')
	}

	@Builder
	sessionsSheetBody() {
		Column({ space: 10 }) {
			Row({ space: 8 }) {
				Row() {
					this.sessionLaneSwitcher()
				}
				.layoutWeight(1)

				this.sessionDeviceFilterPill()
			}
			.width('100%')
			.alignItems(VerticalAlign.Center)

			Search({ value: this.sessionQuery, placeholder: $r('app.string.sessions_search') })
				.width('100%')
				.height(44)
				.backgroundColor('#0D000000')
				.onChange((value: string) => {
					this.sessionQuery = value;
				})
			if (this.sessionRows.length > 0) {
				this.sessionStatusFilterBar()
			}
			if (this.sessionGroups(this.sessionQuery, this.sessionLaneFilter).length === 0) {
				Text(this.emptyLaneMessage(this.sessionQuery))
					.fontSize(this.nativeFontSize(14))
					.fontColor(this.secondaryTextColor())
					.width('100%')
					.textAlign(TextAlign.Center)
					.padding({ top: 32, bottom: 32 })
				Blank()
			} else {
				List({ space: 0 }) {
					ForEach(this.sessionGroups(this.sessionQuery, this.sessionLaneFilter), (group: HarmonySessionGroup) => {
						ListItemGroup({
							header: group.header === '' ? undefined : () => {
								this.sessionGroupHeader(group.header);
							},
						}) {
							ForEach(group.rows, (row: HarmonySessionRow) => {
								ListItem() {
									this.sessionRowBody(row)
								}
								.swipeAction({
									start: {
										builder: () => {
											this.sessionSwipeStart(row);
										},
										actionAreaDistance: 64,
										onAction: () => {
											this.togglePinSession(row);
										},
									},
									end: {
										builder: () => {
											this.sessionSwipeEnd(row);
										},
										actionAreaDistance: 64,
										onAction: () => {
											triggerHaptic('warning');
											this.confirmRowAction(row);
										},
									},
									edgeEffect: SwipeEdgeEffect.Spring,
								})
								.bindContextMenu(this.sessionContextMenu(row), ResponseType.LongPress, {
									borderRadius: 16,
									aboutToAppear: () => {
										triggerHaptic('impact');
									},
								})
								.onClick((event: ClickEvent) => {
									triggerHaptic('select');
									if (row.orphan) {
										this.sessionAction(row.lane === 'group' ? 'openGroup' : 'openBot', row.id);
									} else {
										this.sessionAction('pick', row.id, this.clickAreaRectJson(event));
									}
								})
							}, (row: HarmonySessionRow) =>
								`${row.id}|${this.isSessionPinned(row)}|${row.unread === true ? 'u' : ''}|${row.failed === true ? 'f' : ''}|${row.ownerName ?? ''}|${this.displaySessionTitle(row)}|${row.current}|${row.working}|${row.lane ?? ''}|${row.color ?? ''}|${row.avatar ?? ''}|${row.photoUrl ? '1' : '0'}|${row.meta}|${row.when}`)
						}
					}, (group: HarmonySessionGroup) => this.sessionGroupKey(group))
				}
				.width('100%')
				.layoutWeight(1)
				.divider({ strokeWidth: 0.5, color: this.dividerColor() })
				.scrollBar(BarState.Off)
			}
			// Lane creation entries (the web sheet's heading "+" seats): the
			// flows themselves stay page-side — createBot mints+opens with a
			// suggested name like the web button, createGroup arms the web
			// sheet's member picker. Group entry hides below two bots.
			Row({ space: 8 }) {
				Button($r('app.string.sessions_create_bot'), { type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL })
					.layoutWeight(1)
					.height(46)
					.fontSize(this.nativeFontSize(14))
					.backgroundColor(this.chromeFrostBg())
					.systemMaterial(this.chromeGlassMaterial())
					.fontColor(this.primaryTextColor())
					.onClick(() => {
						this.sessionAction('createBot', '');
					})
				if (this.sessionCanCreateGroup) {
					Button($r('app.string.sessions_create_group'), { type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL })
						.layoutWeight(1)
						.height(46)
						.fontSize(this.nativeFontSize(14))
						.backgroundColor(this.chromeFrostBg())
						.systemMaterial(this.chromeGlassMaterial())
						.fontColor(this.primaryTextColor())
						.onClick(() => {
							this.sessionAction('createGroup', '');
						})
				}
			}
			Row({ space: 8 }) {
				Button($r('app.string.sessions_new'), { type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.EMPHASIZED })
					.layoutWeight(1)
					.height(46)
					.fontSize(this.nativeFontSize(14))
					.backgroundColor(this.tabSelectedColor())
					.systemMaterial(this.accentButtonMaterial())
					.fontColor(this.inkOnAccent())
					.onClick(() => {
						this.sessionAction('new', '');
					})
				Button($r('app.string.sessions_hosts'), { type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL })
					.layoutWeight(1)
					.height(46)
					.fontSize(this.nativeFontSize(14))
					.backgroundColor(this.chromeFrostBg())
					.systemMaterial(this.chromeGlassMaterial())
					.fontColor(this.primaryTextColor())
					.onClick(() => {
						this.sessionAction('hosts', '');
					})
				Button($r('app.string.sessions_settings'), { type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL })
					.layoutWeight(1)
					.height(46)
					.fontSize(this.nativeFontSize(14))
					.backgroundColor(this.chromeFrostBg())
					.systemMaterial(this.chromeGlassMaterial())
					.fontColor(this.primaryTextColor())
					.onClick(() => {
						this.sessionAction('settings', '');
					})
			}
			.width('100%')
		}
		.width('100%')
		.height('100%')
		.padding({ left: 16, right: 16, top: 4, bottom: 20 })
	}

	private primaryTextColor(): ResourceColor {
		const palette = this.activePalette();
		return palette !== null ? palette.fg : (this.window.themeDark ? '#F5F5F5' : '#1F1F1F');
	}

	private secondaryTextColor(): ResourceColor {
		const palette = this.activePalette();
		return palette !== null ? palette.muted : (this.window.themeDark ? '#9A9AA2' : '#767676');
	}

	/**
	 * Resolve the pair code here, then hand only the resulting LINK to the page.
	 *
	 * Pairing is one WebSocket round trip, so running it natively removes a
	 * WebView hop and a JSON hand-off for what is a single socket call. The
	 * page still owns the session: it receives the link the same way a pasted
	 * one arrives (`__musepiConnectLink`), which keeps one connect path.
	 */
	private async submitPairSheet(): Promise<void> {
		const code = this.pairCode.trim();
		const host = this.pairHost.trim();
		if (code === '' || host === '' || this.pairBusy) {
			return;
		}
		const authOk = await this.verifyConnectionAuth();
		if (!authOk) {
			return;
		}
		triggerHaptic('confirm');
		this.rememberLastPairHost(host);
		this.pairBusy = true;
		this.connectError = '';
		const isZh = PrefsStore.get('locale', 'zh-CN').startsWith('zh');
		try {
			const link = await resolvePairCode(code, host, isZh);
			this.pairBusy = false;
			const js = `window.__musepiConnectLink && window.__musepiConnectLink(${JSON.stringify(link)}, "")`;
			this.runPageJs(js, 'pair link');
		} catch (e) {
			this.pairBusy = false;
			// The native resolver preserves server error messages (e.g. rate limits)
			// and localizes known socket failures; anything else falls through to the page.
			const message = e instanceof PairError ? e.message : '';
			if (message !== '') {
				this.connectError = message;
			} else {
				const js = `window.__musepiPair && window.__musepiPair(${JSON.stringify(code)}, ${JSON.stringify(host)})`;
				this.runPageJs(js, 'pair');
			}
		}
	}

	private async submitLinkSheet(): Promise<void> {
		const url = this.linkUrl.trim();
		if (url === '') {
			return;
		}
		const authOk = await this.verifyConnectionAuth();
		if (!authOk) {
			return;
		}
		triggerHaptic('confirm');
		const name = this.linkName.trim();
		const target = resolveDaemonTargetFromDirectLink(url, name !== '' ? name : 'Remote Host');
		if (target !== null) {
			this.rememberLastPairHost(name !== '' ? name : target.label);
			// Persist DAEMON_DIRECT_CRED_KEY only after the connection is verified
			// (see flushVerifiedDirectCredential in setSessions / setComposerState).
			this.pendingDirectLinkUrl = url;
		} else {
			this.pendingDirectLinkUrl = '';
		}
		const js = `window.__musepiConnectLink && window.__musepiConnectLink(${JSON.stringify(url)}, ${JSON.stringify(name)})`;
		this.runPageJs(js, 'link');
		// Same one-shot contract as the pair form: closed by the page on success.
	}

	/**
	 * Connect form sheet.
	 *
	 * Placement follows the window, not the device: a phone gets a bottom sheet
	 * that continues the guide, while a tablet or an unfolded foldable gets a
	 * centred, width-capped panel — a 1280vp-wide bottom sheet reads as a
	 * stretched phone form, and the form itself never needs more than ~560vp.
	 */
	@Builder
	sheetBody() {
		Column({ space: 14 }) {
			if (this.sheetKind === 'pair') {
				Row({ space: 8 }) {
					TextInput({ placeholder: $r('app.string.sheet_pair_hint'), text: this.pairCode })
						.type(InputType.Number)
						.maxLength(6)
						.height(52)
						.layoutWeight(1)
						.enterKeyType(EnterKeyType.Next)
						.onChange((v: string) => {
							this.pairCode = v;
						})
					PasteButton({
						icon: PasteIconStyle.LINES,
						text: PasteDescription.PASTE,
						buttonType: ButtonType.Capsule,
					})
						.height(40)
						.padding({ left: 12, right: 12 })
						.fontSize(this.nativeFontSize(13))
						.iconSize(14)
						.fontColor(this.sheetSchemeDark ? '#F5F5F5' : '#1F1F1F')
						.iconColor(this.sheetSchemeDark ? '#F5F5F5' : '#1F1F1F')
						.backgroundColor(this.sheetSchemeDark ? '#33FFFFFF' : '#1A000000')
						.onClick(async (_event: ClickEvent, result: PasteButtonOnClickResult) => {
							if (result !== PasteButtonOnClickResult.SUCCESS) {
								this.getUIContext().getPromptAction().showToast({ message: $r('app.string.connect_paste_denied') });
								return;
							}
							try {
								const data = await pasteboard.getSystemPasteboard().getData();
								const pasted = data.getPrimaryText().trim();
								if (pasted === '') {
									this.getUIContext().getPromptAction().showToast({ message: $r('app.string.connect_paste_empty') });
									return;
								}
								if (/^\d{6}$/.test(pasted)) {
									this.pairCode = pasted;
								} else {
									const normalized = normalizePairHost(pasted);
									this.pairHost = normalized !== null ? normalized : pasted;
								}
							} catch (_e) {
								this.getUIContext().getPromptAction().showToast({ message: $r('app.string.connect_paste_denied') });
							}
						})
				}
				.width('100%')
				.alignItems(VerticalAlign.Center)
				if (this.nearbyHosts.length > 0) {
					Flex({ wrap: FlexWrap.Wrap }) {
						ForEach(this.nearbyHosts, (host: NearbyLanHost) => {
							Row({ space: 6 }) {
								Circle({ width: 6, height: 6 })
									.fill('#34D399')
								Text(host.name !== null && host.name !== ''
									? `${host.name} · ${host.address}`
									: host.address)
									.fontSize(this.nativeFontSize(12))
									.fontColor(this.sheetSchemeDark ? '#E5E7EB' : '#1F2937')
							}
							.padding({ left: 10, right: 10, top: 6, bottom: 6 })
							.margin({ right: 8, bottom: 6 })
							.borderRadius(999)
							.backgroundColor(this.sheetSchemeDark ? '#1F2937' : '#ECFDF5')
							.onClick(() => {
								this.pairHost = formatLanHostEndpoint(host);
							})
						}, (host: NearbyLanHost): string => host.address)
					}
					.width('100%')
				}
				TextInput({ placeholder: $r('app.string.sheet_host_hint'), text: this.pairHost })
					.height(52)
					.enterKeyType(EnterKeyType.Done)
					.onSubmit(() => {
						this.submitPairSheet();
					})
					.onChange((v: string) => {
						this.pairHost = v;
					})
				// Drawn, not a Button: a Button inside a material-backed sheet has
				// its fill composited through that material, and the accent
				// arrived at 122,100,61 instead of 217,164,65 (label 2.68:1).
				// A Stack paints the fill as its own layer, so the sheet's
				// surface stops reaching it.
				Stack() {
					Text($r('app.string.action_pair'))
						.fontSize(this.nativeFontSize(16))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.sheetActionFg())
				}
				.width('100%')
				.height(50)
				.borderRadius(25)
				.backgroundColor(this.tabSelectedColor())
					.stateStyles({
						pressed: {
							.scale({ x: 0.97, y: 0.97 })
							.opacity(0.9)
						},
					})
					.animation({ curve: motionSpatialSlow() })
					.enabled(this.pairCode.trim().length === 6 && this.pairHost.trim() !== '' && !this.pairBusy)
					.onClick(() => {
						void this.submitPairSheet();
					})
			} else {
				Row({ space: 8 }) {
					TextInput({ placeholder: $r('app.string.sheet_link_hint'), text: this.linkUrl })
						.height(52)
						.layoutWeight(1)
						.enterKeyType(EnterKeyType.Next)
						.onChange((v: string) => {
							this.linkUrl = v;
						})
					PasteButton({
						icon: PasteIconStyle.LINES,
						text: PasteDescription.PASTE,
						buttonType: ButtonType.Capsule,
					})
						.height(40)
						.padding({ left: 12, right: 12 })
						.fontSize(this.nativeFontSize(13))
						.iconSize(14)
						.fontColor(this.sheetSchemeDark ? '#F5F5F5' : '#1F1F1F')
						.iconColor(this.sheetSchemeDark ? '#F5F5F5' : '#1F1F1F')
						.backgroundColor(this.sheetSchemeDark ? '#33FFFFFF' : '#1A000000')
						.onClick(async (_event: ClickEvent, result: PasteButtonOnClickResult) => {
							if (result !== PasteButtonOnClickResult.SUCCESS) {
								this.getUIContext().getPromptAction().showToast({ message: $r('app.string.connect_paste_denied') });
								return;
							}
							try {
								const data = await pasteboard.getSystemPasteboard().getData();
								const pasted = data.getPrimaryText().trim();
								if (pasted === '') {
									this.getUIContext().getPromptAction().showToast({ message: $r('app.string.connect_paste_empty') });
									return;
								}
								this.linkUrl = pasted;
							} catch (_e) {
								this.getUIContext().getPromptAction().showToast({ message: $r('app.string.connect_paste_denied') });
							}
						})
				}
				.width('100%')
				.alignItems(VerticalAlign.Center)
				TextInput({ placeholder: $r('app.string.sheet_name_hint'), text: this.linkName })
					.height(52)
					.maxLength(32)
					.enterKeyType(EnterKeyType.Done)
					.onSubmit(() => {
						void this.submitLinkSheet();
					})
					.onChange((v: string) => {
						this.linkName = v;
					})
				Stack() {
					Text($r('app.string.action_connect'))
						.fontSize(this.nativeFontSize(16))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.sheetActionFg())
				}
				.width('100%')
				.height(50)
				.borderRadius(25)
				.backgroundColor(this.tabSelectedColor())
					.stateStyles({
						pressed: {
							.scale({ x: 0.97, y: 0.97 })
							.opacity(0.9)
						},
					})
					.animation({ curve: motionSpatialSlow() })
					.enabled(this.linkUrl.trim() !== '')
					.onClick(() => {
						void this.submitLinkSheet();
					})
			}
			// Rejections stay on the form and are reported back by the page
			// (`setConnectInfo.error`): closing the sheet on submit would hide
			// both the reason and the values that need correcting.
			if (this.connectError !== '') {
				Text(this.connectError)
					.fontSize(this.nativeFontSize(12.5))
					.fontColor(this.window.themeDark ? '#FF7B72' : '#C62828')
					.padding({ left: 2, top: -4 })
					.maxLines(2)
					.textOverflow({ overflow: TextOverflow.Ellipsis })
			}
		}
		.width('100%')
		.padding({ left: 20, right: 20, top: 8, bottom: 24 })
		.geometryTransition(this.connectSheetGeoId)
		.transition(TransitionEffect.OPACITY)
	}

	/** True when the window is wide enough for a centred panel instead of a
	 *  full-width bottom sheet (`md` and up). */
	private sheetCentred(): boolean {
		return this.metrics.width === 'md' || this.metrics.width === 'lg' || this.metrics.width === 'xl';
	}

	/**
	 * Native connect guide — tab 0 becomes an ArkTS page instead of the Web
	 * connect screen (the WebView is a single surface, so the page keeps
	 * rendering behind; this overlay simply paints over it). The guide owns no
	 * business state: strings are static i18n or pushed by the page
	 * (`setConnectInfo` / `setHosts`), and every action pushes back (scan /
	 * pair / link / host / skip) so credentials never land in ArkTS.
	 */
	@Builder
	connectRow() {
		Stack({ alignContent: Alignment.TopStart }) {
			// Full-height Connect cards glide cleanly behind the bare bold header
			// via progressive Gaussian blur and translucent light scrim.
			Column() {
				Scroll() {
					Column({ space: 14 }) {
					// Atmospheric hero card — streamlined on narrow phones for breathable hierarchy.
					Column({ space: this.sideRailOn() ? 12 : 10 }) {
						Row({ space: 12 }) {
							Row() {
								Image($r('app.media.brand_42'))
									.width(this.sideRailOn() ? 38 : 32)
									.height(this.sideRailOn() ? 38 : 32)
							}
							.width(this.sideRailOn() ? 54 : 46)
							.height(this.sideRailOn() ? 54 : 46)
							.borderRadius(this.sideRailOn() ? 16 : 14)
							.backgroundColor(this.accentTint(this.window.themeDark ? 0.18 : 0.14))
							.border({ width: 0.5, color: this.accentTint(this.window.themeDark ? 0.34 : 0.24) })
							.justifyContent(FlexAlign.Center)
							.alignItems(VerticalAlign.Center)
							.geometryTransition(this.onboardingHeroGeoId)

							Column({ space: 3 }) {
								Text($r('app.string.connect_title'))
									.fontSize(this.nativeFontSize(this.sideRailOn() ? 26 : 21))
									.fontWeight(FontWeight.Bold)
									.fontColor(this.primaryTextColor())
									.maxLines(2)
								Text($r('app.string.connect_sub'))
									.fontSize(this.nativeFontSize(12.5))
									.fontColor(this.secondaryTextColor())
									.maxLines(1)
									.textOverflow({ overflow: TextOverflow.Ellipsis })
							}
							.alignItems(HorizontalAlign.Start)
							.layoutWeight(1)
						}
						.width('100%')
						.alignItems(VerticalAlign.Center)

						if (this.sideRailOn() || this.localRuntimeRunning() || this.nearbyHosts.length > 0) {
							Row({ space: 8 }) {
								Row({ space: 6 }) {
									Row()
										.width(7)
										.height(7)
										.borderRadius(4)
										.backgroundColor(this.localRuntimeProbing
											? '#F59E0B'
											: (this.localRuntimeRunning() ? '#10B981' : this.secondaryTextColor()))
									Text(this.localRuntimeRunning()
										? `${this.localRuntimeStatusLine()}`
										: $r('app.string.connect_local_title'))
										.fontSize(this.nativeFontSize(12))
										.fontWeight(FontWeight.Medium)
										.fontColor(this.localRuntimeRunning() ? '#10B981' : this.secondaryTextColor())
										.maxLines(1)
								}
								.padding({ left: 10, right: 10, top: 5, bottom: 5 })
								.borderRadius(999)
								.backgroundColor(this.localRuntimeRunning()
									? (this.window.themeDark ? '#2610B981' : '#1A10B981')
									: this.chipBg())
								.onClick(() => {
									this.openWorkbenchSettings();
								})

								if (this.nearbyHosts.length > 0) {
									Row({ space: 6 }) {
										SymbolGlyph($r('sys.symbol.wifi_router_fill'))
											.fontSize(this.nativeFontSize(12))
											.fontColor([this.tabSelectedColor()])
										Text(`${this.nearbyHosts.length}`)
											.fontSize(this.nativeFontSize(12))
											.fontWeight(FontWeight.Medium)
											.fontColor(this.primaryTextColor())
									}
									.padding({ left: 10, right: 10, top: 5, bottom: 5 })
									.borderRadius(999)
									.backgroundColor(this.accentTint(this.window.themeDark ? 0.18 : 0.14))
								}
							}
							.width('100%')
							.alignItems(VerticalAlign.Center)
						}
					}
					.width('100%')
					.padding(this.sideRailOn() ? 18 : 15)
					.borderRadius(24)
					.clip(true)
					.linearGradient({
						angle: 145,
						colors: this.window.themeDark
							? [[this.accentTint(0.20), 0], ['#9917181C', 0.65], ['#8C141519', 1]]
							: [[this.accentTint(0.14), 0], ['#B8FFFFFF', 0.65], ['#ADFAF7F2', 1]],
					})
					.border({ width: 0.5, color: this.accentTint(this.window.themeDark ? 0.30 : 0.22) })
					.systemMaterial(this.surfaceMaterial())

					if (this.connectSkipped) {
						this.connectNearbyLanCard()
						this.connectComputers()
						this.connectLocalRuntimeCard()
					Button($r('app.string.connect_connect'), { type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.EMPHASIZED })
						.width('100%')
						.height(50)
						.backgroundColor(this.tabSelectedColor())
						.systemMaterial(this.accentButtonMaterial())
							.hoverEffect(HoverEffect.Highlight)
							.fontColor(this.sheetActionFg())
							.fontSize(this.nativeFontSize(16))
							.stateStyles({
								pressed: {
									.scale({ x: 0.97, y: 0.97 })
									.opacity(0.9)
								},
							})
							.animation({ curve: motionSpatialSlow() })
							.onClick(() => {
								this.returnToConnect();
							})
					} else {
						if (this.connectInFlight() && !this.connectOffline && this.connectError === '') {
							this.connectStatusCard()
						}
						if (this.connectOffline || this.connectError !== '') {
							this.connectStatusCard()
						}
						// Always-visible Near-Field LAN Auto-Discovery card (even with 0 hosts discovered yet).
						this.connectNearbyLanCard()
						// Always-visible Multi-Instance & Saved Host Manager section.
						this.connectComputers()
						// Balanced 3-card tactile remote connection deck.
						this.connectMethodGroup()
						// Live on-device Local Linux Runtime (127.0.0.1) quick-connect card.
						this.connectLocalRuntimeCard()
						Row() {
							Text($r('app.string.connect_skip'))
								.fontSize(this.nativeFontSize(13.5))
								.fontColor(this.secondaryTextColor())
								.padding({ left: 16, right: 16, top: 8, bottom: 8 })
								.borderRadius(999)
								.backgroundBlurStyle(this.blurStyleForTier(), { colorMode: this.blurMode() })
								.backgroundColor(this.chromeFrostBg())
								.border({ width: 0.5, color: this.dividerColor() })
								.stateStyles({
									pressed: { .opacity(0.6) },
								})
								.animation({ curve: motionSpatialFast() })
								.onClick(() => {
									this.skipConnect();
								})
						}
						.width('100%')
						.justifyContent(FlexAlign.Center)
						.margin({ top: 4 })
					}
				}
				.width('100%')
				.constraintSize({ maxWidth: 640 })
				.padding({
					left: 20,
					right: 20,
					top: this.insets().top + 62,
					bottom: (this.sideRailOn() ? this.insets().bottom : this.bottomChromeHeight()) + 28,
				})
			}
			.width('100%')
			.height('100%')
			.padding({ left: this.paneShift() })
			.scrollBar(BarState.Off)
			.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
			.align(Alignment.Top)
			}
			.width('100%')
			.height('100%')
			.linearGradientBlur(34, {
				fractionStops: [[1, 0], [0.85, 0.035], [0, 0.095]],
				direction: GradientDirection.Bottom,
			})

			// Top progressive light scrim + bare bold `连接` title (no duplicate logo on wide rail).
			Row()
				.width('100%')
				.height(this.insets().top + 70)
				.linearGradient({ angle: 180, colors: this.topScrimStops() })
				.hitTestBehavior(HitTestMode.None)

			Row({ space: 10 }) {
				if (!this.sideRailOn()) {
					Image($r('app.media.brand_42'))
						.width(30)
						.height(30)
				}
				Text($r('app.string.tab_connect'))
					.fontSize(this.nativeFontSize(22))
					.fontWeight(FontWeight.Bold)
					.fontColor(this.primaryTextColor())
				Text($r('app.string.connect_workbench_badge'))
					.fontSize(this.nativeFontSize(11))
					.fontWeight(FontWeight.Medium)
					.fontColor(this.tabSelectedColor())
					.padding({ left: 8, right: 8, top: 3, bottom: 3 })
					.borderRadius(999)
					.backgroundColor(this.accentTint(this.window.themeDark ? 0.18 : 0.14))
				Blank()
				if (!this.sideRailOn()) {
					Button() {
						SymbolGlyph($r('sys.symbol.gearshape_fill'))
							.fontSize(this.nativeFontSize(18))
							.fontColor([this.primaryTextColor()])
					}
					.width(38)
					.height(38)
					.type(ButtonType.Circle)
					.backgroundBlurStyle(this.blurStyleForTier(), { colorMode: this.blurMode() })
					.backgroundColor(this.chromeFrostBg())
					.systemMaterial(this.chromeGlassMaterial())
					.border({ width: 0.5, color: this.window.themeDark ? '#33FFFFFF' : '#16000000' })
					.shadow({
						radius: 10,
						color: this.window.themeDark ? '#40000000' : '#12000000',
						offsetY: 2,
					})
					.hoverEffect(HoverEffect.Highlight)
					.accessibilityText($r('app.string.connect_settings_a11y'))
					.onClick(() => {
						this.activateTab(2);
					})
				}
			}
			.width('100%')
			.height(50)
			.padding({ left: 20 + this.paneShift(), right: 20 + this.titleButtonsReserve() })
			.margin({ top: this.insets().top })
			.alignItems(VerticalAlign.Center)
			.hitTestBehavior(HitTestMode.Transparent)
		}
		.width('100%')
		.height('100%')
		.linearGradient({ angle: 180, colors: this.pageBgGradient() })
		.zIndex(5)
	}

	/** On-device Local Linux Runtime (127.0.0.1) quick-connect card on Connect tab. */
	@Builder
	connectLocalRuntimeCard() {
		Column({ space: 12 }) {
			Row({ space: 12 }) {
				Row() {
					SymbolGlyph($r('sys.symbol.pc'))
						.fontSize(this.nativeFontSize(20))
						.fontColor([Color.White])
				}
				.width(42)
				.height(42)
				.borderRadius(12)
				.backgroundColor('#16A34A')
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)

				Column({ space: 4 }) {
					Row({ space: 8 }) {
						Text($r('app.string.connect_local_title'))
							.fontSize(this.nativeFontSize(16))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.primaryTextColor())
							.maxLines(1)
						Row({ space: 5 }) {
							Row()
								.width(6)
								.height(6)
								.borderRadius(3)
								.backgroundColor(this.localRuntimeProbing
									? '#F59E0B'
									: (this.localRuntimeRunning() ? '#10B981' : this.secondaryTextColor()))
							Text(this.localRuntimeProbing
								? $r('app.string.local_linux_probing_short')
								: (this.localRuntimeRunning()
									? $r('app.string.local_linux_status_running')
									: $r('app.string.local_linux_pill_offline')))
								.fontSize(this.nativeFontSize(11))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.localRuntimeRunning() ? '#10B981' : this.secondaryTextColor())
						}
						.padding({ left: 8, right: 8, top: 2, bottom: 2 })
						.borderRadius(999)
						.backgroundColor(this.localRuntimeRunning()
							? (this.window.themeDark ? '#2610B981' : '#1A10B981')
							: this.chipBg())
					}
					.alignItems(VerticalAlign.Center)

					if (this.localRuntimeRunning()) {
						Text(`${this.localRuntimeStatusLine()}`)
							.fontSize(this.nativeFontSize(12))
							.fontColor('#10B981')
							.maxLines(1)
					} else {
						Text($r('app.string.connect_local_sub_offline'))
							.fontSize(this.nativeFontSize(12))
							.fontColor(this.secondaryTextColor())
							.maxLines(2)
					}
				}
				.alignItems(HorizontalAlign.Start)
				.layoutWeight(1)

				Button({ type: ButtonType.Circle }) {
					if (this.localRuntimeProbing) {
						LoadingProgress()
							.width(16)
							.height(16)
							.color(this.primaryTextColor())
					} else {
						SymbolGlyph($r('sys.symbol.arrow_clockwise'))
							.fontSize(this.nativeFontSize(16))
							.fontColor([this.primaryTextColor()])
					}
				}
				.width(36)
				.height(36)
				.backgroundColor(this.chipBg())
				.hoverEffect(HoverEffect.Highlight)
				.enabled(!this.localRuntimeProbing)
				.accessibilityText($r('app.string.local_linux_refresh'))
				.onClick(() => {
					void this.refreshLocalRuntime();
				})
			}
			.width('100%')
			.alignItems(VerticalAlign.Center)

			Row({ space: 10 }) {
				if (this.localRuntimeRunning()) {
					Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.EMPHASIZED }) {
						Row({ space: 6 }) {
							SymbolGlyph($r('sys.symbol.bolt_1'))
								.fontSize(this.nativeFontSize(15))
								.fontColor([Color.White])
							Text($r('app.string.connect_local_connect_now'))
								.fontSize(this.nativeFontSize(14))
								.fontWeight(FontWeight.Medium)
								.fontColor(Color.White)
						}
						.alignItems(VerticalAlign.Center)
					}
					.layoutWeight(1)
					.height(42)
					.backgroundColor('#16A34A')
					.systemMaterial(this.apiLevel >= 26 ? new uiMaterial.ImmersiveMaterial({
						style: uiMaterial.ImmersiveStyle.REGULAR,
						materialColor: '#16A34A',
						interactive: true,
						lightEffect: { color: '#FFFFFF' },
						applyShadow: true,
					}) : undefined)
					.hoverEffect(HoverEffect.Highlight)
					.onClick(() => {
						if (this.localRuntimeResult !== null && this.localRuntimeResult.port !== null) {
							this.connectLocalLinux(buildLocalLinuxWsUrl(this.localRuntimeResult, this.localRuntimeToken),
								this.localRuntimeResult.port);
						}
					})
				}
				Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL }) {
					Row({ space: 6 }) {
						Text($r('app.string.connect_local_setup'))
							.fontSize(this.nativeFontSize(14))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.primaryTextColor())
						SymbolGlyph($r('sys.symbol.chevron_right'))
							.fontSize(this.nativeFontSize(14))
							.fontColor([this.secondaryTextColor()])
					}
					.alignItems(VerticalAlign.Center)
				}
				.layoutWeight(this.localRuntimeRunning() ? 0 : 1)
				.height(42)
				.padding({ left: 16, right: 16 })
				.backgroundColor(this.chromeFrostBg())
				.systemMaterial(this.chromeGlassMaterial())
				.border({ width: 0.5, color: this.dividerColor() })
				.hoverEffect(HoverEffect.Highlight)
				.onClick(() => {
					this.openWorkbenchSettings();
				})
			}
			.width('100%')
		}
		.width('100%')
		.padding(16)
		.borderRadius(22)
		.clip(true)
		.backgroundColor(this.cardBg())
		.systemMaterial(this.surfaceMaterial())
		.border({ width: 0.5, color: this.localRuntimeRunning() ? '#6616A34A' : this.dividerColor() })
	}

	/**
	 * Always-visible Near-Field LAN Auto-Discovery card on Connect.
	 * Shows live `LanDiscoveryScanner` UDP 47653 scanning pulse even when 0 LAN
	 * hosts are discovered yet, plus 1-tap Connect rows and a touch-friendly
	 * `>=48vp` manual Refresh button.
	 */
	@Builder
	connectNearbyLanCard() {
		Column({ space: 0 }) {
			Row({ space: 10 }) {
				// Multi-ring animated near-field radar beacon
				Stack({ alignContent: Alignment.Center }) {
					Row()
						.width(42)
						.height(42)
						.borderRadius(21)
						.border({
							width: 1,
							color: this.nearbyHosts.length > 0 || this.pushPairPhase === 'approved'
								? '#7010B981'
								: this.accentTint(0.45),
						})
						.backgroundColor(this.nearbyHosts.length > 0 || this.pushPairPhase === 'approved'
							? (this.window.themeDark ? '#2010B981' : '#1410B981')
							: this.accentTint(0.10))
						.scale(this.lanPulse ? { x: 1.38, y: 1.38 } : { x: 0.78, y: 0.78 })
						.opacity(this.lanPulse ? 0 : 0.65)

					Row()
						.width(42)
						.height(42)
						.borderRadius(21)
						.border({
							width: 1,
							color: this.nearbyHosts.length > 0 || this.pushPairPhase === 'approved'
								? '#5510B981'
								: this.accentTint(0.36),
						})
						.scale(this.lanPulseRingB ? { x: 1.38, y: 1.38 } : { x: 0.78, y: 0.78 })
						.opacity(this.lanPulseRingB ? 0 : 0.55)

					Row() {
						SymbolGlyph(this.nearbyHosts.length > 0 || this.pushPairPhase === 'approved'
							? $r('sys.symbol.desktop_fill')
							: $r('sys.symbol.wifi_router_fill'))
							.fontSize(this.nativeFontSize(16))
							.fontColor([this.nearbyHosts.length > 0 || this.pushPairPhase === 'approved'
								? '#10B981'
								: this.tabSelectedColor()])
					}
					.width(34)
					.height(34)
					.borderRadius(17)
					.backgroundColor(this.nearbyHosts.length > 0 || this.pushPairPhase === 'approved'
						? (this.window.themeDark ? '#2810B981' : '#1A10B981')
						: this.accentTint(this.window.themeDark ? 0.22 : 0.14))
					.justifyContent(FlexAlign.Center)
					.alignItems(VerticalAlign.Center)
				}
				.width(44)
				.height(44)

				Column({ space: 3 }) {
					Text($r('app.string.connect_lan_title'))
						.fontSize(this.nativeFontSize(14.5))
						.fontWeight(FontWeight.Bold)
						.fontColor(this.primaryTextColor())
						.maxLines(1)
						.textOverflow({ overflow: TextOverflow.Ellipsis })
					Row({ space: 6 }) {
						Row()
							.width(6)
							.height(6)
							.borderRadius(3)
							.backgroundColor(this.nearbyHosts.length > 0 || this.pushPairPhase === 'approved'
								? '#10B981'
								: this.tabSelectedColor())
							.opacity(this.lanPulse ? 0.95 : 0.55)
						Text(this.pushPairPhase === 'requesting'
							? $r('app.string.connect_lan_pair_requesting')
							: this.pushPairPhase === 'pending'
								? $r('app.string.connect_lan_pair_awaiting')
								: this.pushPairPhase === 'approved'
									? $r('app.string.connect_lan_pair_approved')
									: this.pushPairPhase === 'rejected'
										? $r('app.string.connect_lan_pair_rejected')
										: this.pushPairPhase === 'expired'
											? $r('app.string.connect_lan_pair_expired')
											: this.nearbyHosts.length > 0
												? $r('app.string.connect_lan_found_count', this.nearbyHosts.length)
												: $r('app.string.connect_lan_scanning'))
							.fontSize(this.nativeFontSize(11.5))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.pushPairPhase === 'approved' || (this.pushPairPhase === 'idle' && this.nearbyHosts.length > 0)
								? '#10B981'
								: (this.pushPairPhase === 'rejected' || this.pushPairPhase === 'expired' || this.pushPairPhase === 'error'
									? '#EF4444'
									: this.secondaryTextColor()))
							.maxLines(1)
							.textOverflow({ overflow: TextOverflow.Ellipsis })
					}
					.alignItems(VerticalAlign.Center)
				}
				.alignItems(HorizontalAlign.Start)
				.layoutWeight(1)

				Button({ type: ButtonType.Circle }) {
					SymbolGlyph($r('sys.symbol.arrow_clockwise'))
						.fontSize(this.nativeFontSize(16))
						.fontColor([this.primaryTextColor()])
				}
				.width(48)
				.height(48)
				.backgroundColor(this.chipBg())
				.hoverEffect(HoverEffect.Highlight)
				.accessibilityText($r('app.string.connect_lan_refresh'))
				.onClick(() => {
					void this.refreshConnectLanScan();
				})
			}
			.width('100%')
			.padding({ left: 14, right: 12, top: 10, bottom: 10 })
			.alignItems(VerticalAlign.Center)

			if (this.pushPairPhase !== 'idle' && this.pushPairHost !== null) {
				Divider().color(this.hairline()).margin({ left: 14, right: 14 })
				Column({ space: 10 }) {
					// Visual phone ↔ desktop pairing bridge
					Row({ space: 10 }) {
						Row() {
							SymbolGlyph($r('sys.symbol.wifi_router_fill'))
								.fontSize(this.nativeFontSize(14))
								.fontColor([this.tabSelectedColor()])
						}
						.width(28)
						.height(28)
						.borderRadius(14)
						.backgroundColor(this.accentTint(0.16))
						.justifyContent(FlexAlign.Center)
						.alignItems(VerticalAlign.Center)

						Row({ space: 5 }) {
							Circle({ width: 5, height: 5 })
								.fill(this.tabSelectedColor())
								.opacity(this.lanPulse ? 1 : 0.3)
							Circle({ width: 5, height: 5 })
								.fill(this.tabSelectedColor())
								.opacity(this.lanPulseRingB ? 1 : 0.3)
							Circle({ width: 5, height: 5 })
								.fill(this.tabSelectedColor())
								.opacity(this.lanPulse ? 0.85 : 0.35)
						}

						Row() {
							SymbolGlyph($r('sys.symbol.desktop_fill'))
								.fontSize(this.nativeFontSize(14))
								.fontColor(['#10B981'])
						}
						.width(28)
						.height(28)
						.borderRadius(14)
						.backgroundColor(this.window.themeDark ? '#2610B981' : '#1810B981')
						.justifyContent(FlexAlign.Center)
						.alignItems(VerticalAlign.Center)
					}
					.padding({ left: 12, right: 12, top: 6, bottom: 6 })
					.borderRadius(999)
					.backgroundColor(this.chipBg())

					if (this.pushPairPhase === 'pending' && this.pushPairCode !== '') {
						Column({ space: 6 }) {
							Text(this.formatPushPairCode(this.pushPairCode))
								.fontSize(this.nativeFontSize(28))
								.fontWeight(FontWeight.Bold)
								.fontFamily('monospace')
								.letterSpacing(4)
								.fontColor(this.primaryTextColor())
							Text($r('app.string.connect_lan_pair_verify_hint'))
								.fontSize(this.nativeFontSize(12))
								.lineHeight(17)
								.textAlign(TextAlign.Center)
								.fontColor(this.secondaryTextColor())
							Row({ space: 8 }) {
								Progress({ value: this.pushPairRemainingSec, total: 60, type: ProgressType.Linear })
									.layoutWeight(1)
									.color(this.pushPairRemainingSec <= 12 ? '#F59E0B' : this.tabSelectedColor())
									.height(4)
								Text($r('app.string.connect_lan_pair_countdown', this.pushPairRemainingSec))
									.fontSize(this.nativeFontSize(11))
									.fontColor(this.secondaryTextColor())
							}
							.width('100%')
							.alignItems(VerticalAlign.Center)
						}
						.width('100%')
						.padding({ left: 14, right: 14, top: 12, bottom: 12 })
						.borderRadius(16)
						.backgroundColor(this.chipBg())
						.border({ width: 0.5, color: this.accentTint(0.32) })
					} else if (this.pushPairPhase === 'approved') {
						Row({ space: 6 }) {
							SymbolGlyph($r('sys.symbol.checkmark'))
								.fontSize(this.nativeFontSize(15))
								.fontColor(['#10B981'])
							Text($r('app.string.connect_lan_pair_approved'))
								.fontSize(this.nativeFontSize(13))
								.fontWeight(FontWeight.Medium)
								.fontColor('#10B981')
						}
					} else if (this.pushPairPhase === 'requesting') {
						Text($r('app.string.connect_lan_pair_requesting'))
							.fontSize(this.nativeFontSize(12.5))
							.fontColor(this.secondaryTextColor())
					} else {
						Text(this.pushPairPhase === 'rejected'
							? $r('app.string.connect_lan_pair_rejected')
							: this.pushPairPhase === 'expired'
								? $r('app.string.connect_lan_pair_expired')
								: (this.pushPairError !== '' ? this.pushPairError : $r('app.string.connect_lan_pair_expired')))
							.fontSize(this.nativeFontSize(12.5))
							.fontColor('#EF4444')
							.textAlign(TextAlign.Center)
					}

					if (this.pushPairPhase !== 'approved') {
						Row({ space: 10 }) {
							if (this.pushPairPhase === 'requesting' || this.pushPairPhase === 'pending') {
								Button({ type: ButtonType.Capsule }) {
									Text($r('app.string.connect_lan_pair_cancel'))
										.fontSize(this.nativeFontSize(12.5))
										.fontWeight(FontWeight.Medium)
										.fontColor(this.primaryTextColor())
								}
								.height(40)
								.padding({ left: 16, right: 16 })
								.backgroundColor(this.chipBg())
								.onClick(() => {
									triggerHaptic('tap');
									this.cancelPushPair();
								})
							} else {
								Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.EMPHASIZED }) {
									Text($r('app.string.connect_lan_pair_retry'))
										.fontSize(this.nativeFontSize(12.5))
										.fontWeight(FontWeight.Medium)
										.fontColor(this.sheetActionFg())
								}
								.height(40)
								.padding({ left: 16, right: 16 })
								.backgroundColor(this.tabSelectedColor())
								.onClick(() => {
									if (this.pushPairHost !== null) {
										triggerHaptic('select');
										this.startPushPairForHost(this.pushPairHost);
									}
								})
							}
							Button({ type: ButtonType.Capsule }) {
								Text($r('app.string.connect_lan_pair_use_code'))
									.fontSize(this.nativeFontSize(12))
									.fontColor(this.secondaryTextColor())
							}
							.height(40)
							.padding({ left: 12, right: 12 })
							.backgroundColor(Color.Transparent)
							.onClick(() => {
								if (this.pushPairHost !== null) {
									triggerHaptic('tap');
									this.fallbackPushPairToCode(this.pushPairHost);
								}
							})
						}
						.justifyContent(FlexAlign.Center)
						.width('100%')
					}
				}
				.width('100%')
				.padding({ left: 14, right: 14, top: 12, bottom: 14 })
				.alignItems(HorizontalAlign.Center)
			} else if (this.nearbyHosts.length === 0) {
				Text($r('app.string.connect_lan_empty_hint'))
					.fontSize(this.nativeFontSize(12))
					.lineHeight(18)
					.fontColor(this.secondaryTextColor())
					.width('100%')
					.padding({ left: 14, right: 14, bottom: 12 })
			} else {
				Divider().color(this.hairline()).margin({ left: 14, right: 14 })
				ForEach(this.nearbyHosts, (host: NearbyLanHost, idx: number) => {
					Column({ space: 0 }) {
						Row({ space: 12 }) {
							Row() {
								SymbolGlyph($r('sys.symbol.desktop_fill'))
									.fontSize(this.nativeFontSize(18))
									.fontColor(['#10B981'])
							}
							.width(38)
							.height(38)
							.borderRadius(12)
							.backgroundColor(this.window.themeDark ? '#2610B981' : '#1810B981')
							.justifyContent(FlexAlign.Center)
							.alignItems(VerticalAlign.Center)

							Column({ space: 2 }) {
								Text(host.name ?? host.address)
									.fontSize(this.nativeFontSize(15))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.primaryTextColor())
									.maxLines(1)
									.textOverflow({ overflow: TextOverflow.Ellipsis })
								Text(formatLanHostEndpoint(host))
									.fontSize(this.nativeFontSize(12))
									.fontFamily('monospace')
									.fontColor(this.secondaryTextColor())
									.maxLines(1)
							}
							.alignItems(HorizontalAlign.Start)
							.layoutWeight(1)

							Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.EMPHASIZED }) {
								Text($r('app.string.connect_lan_pair_btn'))
									.fontSize(this.nativeFontSize(13))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.sheetActionFg())
							}
							.height(40)
							.padding({ left: 18, right: 18 })
							.backgroundColor(this.tabSelectedColor())
							.systemMaterial(this.accentButtonMaterial())
							.hoverEffect(HoverEffect.Highlight)
							.onClick(() => {
								triggerHaptic('select');
								this.startPushPairForHost(host);
							})
						}
						.width('100%')
						.constraintSize({ minHeight: 62 })
						.padding({ left: 14, right: 12, top: 6, bottom: 6 })
						.alignItems(VerticalAlign.Center)
						.hoverEffect(HoverEffect.Highlight)
						.onClick(() => {
							triggerHaptic('select');
							this.startPushPairForHost(host);
						})
						if (idx < this.nearbyHosts.length - 1) {
							Divider().color(this.hairline()).margin({ left: 64, right: 14 })
						}
					}
					.width('100%')
				}, (host: NearbyLanHost): string => `${host.address}|${host.pairPort}|${host.name ?? ''}`)
			}
		}
		.width('100%')
		.padding({ bottom: 6 })
		.borderRadius(22)
		.clip(true)
		.backgroundColor(this.cardBg())
		.systemMaterial(this.surfaceMaterial())
		.border({
			width: 0.5,
			color: this.pushPairPhase !== 'idle'
				? this.accentTint(0.5)
				: (this.nearbyHosts.length > 0 ? '#6610B981' : this.dividerColor()),
		})
	}

	/**
	 * Native disconnected layer — the Chat destination on a bound device
	 * with no live session.
	 *
	 * Full-window (it paints over the session column and the WebView alike,
	 * where the page's own block could only ever fill its rectangle), in the
	 * connect page's card language: centred hero copy, then one immersed
	 * card holding the accent action and hairline rows. The bottom tab bar
	 * keeps floating above it (this layer's zIndex stays under the bar's),
	 * so leaving for Connect or Settings never needs the layer's leave.
	 *
	 * While this layer is up it IS the disconnected screen; the page's
	 * `.sh-not-connected` block behind it is the fallback for the cases
	 * `disconnectedOverlayVisible()` excludes, not a second copy to
	 * reconcile.
	 */
	@Builder
	disconnectedRow() {
		Column({ space: 18 }) {
			Column({ space: 10 }) {
				Row() {
					SymbolGlyph($r('sys.symbol.desktop'))
						.fontSize(this.nativeFontSize(28))
						.fontColor([this.accentTint(this.window.themeDark ? 0.92 : 0.85)])
				}
				.width(64)
				.height(64)
				.borderRadius(32)
				.backgroundColor(this.accentTint(this.window.themeDark ? 0.16 : 0.12))
				.border({ width: 0.5, color: this.accentTint(this.window.themeDark ? 0.3 : 0.24) })
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)
				Text($r('app.string.disconnected_title'))
					.fontSize(this.nativeFontSize(22))
					.fontWeight(FontWeight.Bold)
					.fontColor(this.primaryTextColor())
					.textAlign(TextAlign.Center)
				Text($r('app.string.disconnected_sub'))
					.fontSize(this.nativeFontSize(14))
					.fontColor(this.secondaryTextColor())
					.textAlign(TextAlign.Center)
				if (this.connectHosts.length > 0) {
					Text(this.connectHosts[0]!.label)
						.fontSize(this.nativeFontSize(13))
						.fontColor(this.secondaryTextColor())
						.maxLines(1)
						.textOverflow({ overflow: TextOverflow.Ellipsis })
				}
			}
			.width('100%')
			.alignItems(HorizontalAlign.Center)

			Column({ space: 0 }) {
				// Solid accent, not glass: inside the white card the material's
				// alpha tint over cardBg measured as plain text (no button
				// edge at all), so the fill is the surface here — the scan
				// button's rule, one language for primaries.
				Button($r('app.string.disconnected_reconnect'), { type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.EMPHASIZED })
					.width('100%')
					.height(50)
					.backgroundColor(this.tabSelectedColor())
					.systemMaterial(this.accentButtonMaterial())
					.fontColor(this.sheetActionFg())
					.fontSize(this.nativeFontSize(16))
					.fontWeight(FontWeight.Medium)
					.stateStyles({
						pressed: {
							.scale({ x: 0.97, y: 0.97 })
							.opacity(0.9)
						},
					})
					.animation({ curve: motionSpatialSlow() })
					.onClick(() => {
						this.reconnectFromOverlay();
					})
				Divider().color(this.hairline()).margin({ top: 10 })
				Row({ space: 12 }) {
					Row() {
						SymbolGlyph($r('sys.symbol.pc'))
							.fontSize(this.nativeFontSize(18))
							.fontColor([Color.White])
					}
					.width(34)
					.height(34)
					.borderRadius(10)
					.backgroundColor('#16A34A')
					.justifyContent(FlexAlign.Center)
					.alignItems(VerticalAlign.Center)
					Column({ space: 2 }) {
						Text($r('app.string.connect_local_title'))
							.fontSize(this.nativeFontSize(15))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.primaryTextColor())
						Text(this.localRuntimeRunning()
							? this.localRuntimeStatusLine()
							: $r('app.string.connect_local_setup'))
							.fontSize(this.nativeFontSize(12))
							.fontColor(this.localRuntimeRunning() ? '#10B981' : this.secondaryTextColor())
					}
					.alignItems(HorizontalAlign.Start)
					.layoutWeight(1)
					SymbolGlyph($r('sys.symbol.chevron_right'))
						.fontSize(this.nativeFontSize(16))
						.fontColor([this.secondaryTextColor()])
				}
				.width('100%')
				.constraintSize({ minHeight: 56 })
				.padding({ left: 4, right: 4 })
				.alignItems(VerticalAlign.Center)
				.hoverEffect(HoverEffect.Highlight)
				.onClick(() => {
					if (this.localRuntimeRunning() && this.localRuntimeResult !== null
						&& this.localRuntimeResult.port !== null) {
						this.connectLocalLinux(buildLocalLinuxWsUrl(this.localRuntimeResult, this.localRuntimeToken),
							this.localRuntimeResult.port);
					} else {
						this.openWorkbenchSettings();
					}
				})
				if (this.connectHosts.length > 0) {
					Divider().color(this.hairline())
					Row({ space: 12 }) {
						Column({ space: 2 }) {
							Text($r('app.string.sessions_hosts'))
								.fontSize(this.nativeFontSize(16))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.primaryTextColor())
						}
						.alignItems(HorizontalAlign.Start)
						.layoutWeight(1)
						Text('›')
							.fontSize(this.nativeFontSize(18))
							.fontColor(this.secondaryTextColor())
					}
					.width('100%')
					.constraintSize({ minHeight: 56 })
					.padding({ left: 4, right: 4 })
					.alignItems(VerticalAlign.Center)
					.stateStyles({
						pressed: { .backgroundColor(this.accentTint(this.window.themeDark ? 0.20 : 0.16)) },
					})
					.onClick(() => {
						this.activateTab(0);
					})
					.accessibilityText($r('app.string.sessions_hosts'))
				}
				if (this.connectError !== '') {
					Text(this.connectError)
						.fontSize(this.nativeFontSize(13))
						.fontColor(this.errorColor())
						.width('100%')
						.padding({ top: 12 })
				} else if (this.connectOffline) {
					Text($r('app.string.connect_offline'))
						.fontSize(this.nativeFontSize(13))
						.fontColor(this.secondaryTextColor())
						.width('100%')
						.padding({ top: 12 })
				}
			}
			.width('100%')
			.padding({ left: 12, right: 12, top: 12, bottom: 12 })
			.borderRadius(22)
			.clip(true)
			.backgroundColor(this.cardBg())
			.systemMaterial(this.surfaceMaterial())
			.border({ width: 0.5, color: this.dividerColor() })
		}
		.width(Math.min(460, Math.max(300, this.metrics.widthVp - 40)))
		.alignItems(HorizontalAlign.Center)
		.justifyContent(FlexAlign.Center)
		.height('100%')
		.padding({ left: 20, right: 20, top: this.insets().top, bottom: this.bottomChromeHeight() })
		.linearGradient({ angle: 180, colors: this.pageBgGradient() })
		.zIndex(4)
	}

	/**
	 * Connection-state card: the offline notice and/or the last error, in
	 * the same immersed card language as the computer and method cards
	 * below. Rendered only when there is state to report — a healthy,
	 * empty guide shows no fabricated status line.
	 */
	@Builder
	connectStatusCard() {
		Column({ space: 6 }) {
			if (this.connectInFlight()) {
				Row({ space: 10 }) {
					Text(this.connectTarget !== '' ? `${this.connectPhaseLabel()} · ${this.connectTarget}` : this.connectPhaseLabel())
						.fontSize(this.nativeFontSize(13))
						.fontColor(this.primaryTextColor())
						.layoutWeight(1)
						.maxLines(2)
						.textOverflow({ overflow: TextOverflow.Ellipsis })
					Text($r('app.string.action_cancel'))
						.fontSize(this.nativeFontSize(13))
						.fontColor(this.tabSelectedColor())
						.padding({ left: 10, right: 10, top: 6, bottom: 6 })
						.borderRadius(999)
						.backgroundColor(this.accentTint(this.window.themeDark ? 0.18 : 0.12))
						.onClick(() => {
							this.cancelConnect();
						})
				}
				.width('100%')
				.alignItems(VerticalAlign.Center)
			}
			if (this.connectError !== '') {
				Text(this.connectError)
					.fontSize(this.nativeFontSize(13))
					.fontColor(this.errorColor())
					.width('100%')
			}
			if (this.connectOffline) {
				Text($r('app.string.connect_offline'))
					.fontSize(this.nativeFontSize(13))
					.fontColor(this.secondaryTextColor())
					.width('100%')
			}
		}
		.width('100%')
		.alignItems(HorizontalAlign.Start)
		.padding(14)
		.borderRadius(22)
		.clip(true)
		.backgroundColor(this.cardBg())
		.systemMaterial(this.surfaceMaterial())
		.border({ width: 0.5, color: this.dividerColor() })
	}

	/**
	 * Multi-Instance & Saved Host Manager card: shows saved instances with live
	 * online badges, 1-tap switch, rename, and forget — all with touch-friendly
	 * `>=48vp` hit targets inside the unified 22vp immersed card language.
	 */
	@Builder
	connectComputers() {
		Column({ space: 0 }) {
			Row({ space: 8 }) {
				SymbolGlyph($r('sys.symbol.desktop_fill'))
					.fontSize(this.nativeFontSize(14))
					.fontColor([this.tabSelectedColor()])
				Text($r('app.string.connect_hosts_manager_title'))
					.fontSize(this.nativeFontSize(13.5))
					.fontWeight(FontWeight.Medium)
					.fontColor(this.primaryTextColor())
					.accessibilityText($r('app.string.connect_computers'))
					.layoutWeight(1)
				Text(`${this.visibleConnectHosts().length}`)
					.fontSize(this.nativeFontSize(12.5))
					.fontWeight(FontWeight.Medium)
					.fontColor(this.secondaryTextColor())
					.padding({ left: 8, right: 8, top: 2, bottom: 2 })
					.borderRadius(999)
					.backgroundColor(this.chipBg())
			}
			.width('100%')
			.padding({ left: 16, right: 14, top: 14, bottom: 10 })
			.alignItems(VerticalAlign.Center)

			if (this.visibleConnectHosts().length === 0) {
				Column({ space: 4 }) {
					Text($r('app.string.connect_empty'))
						.fontSize(this.nativeFontSize(13))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.primaryTextColor())
					Text($r('app.string.connect_hosts_empty_sub'))
						.fontSize(this.nativeFontSize(12))
						.lineHeight(18)
						.fontColor(this.secondaryTextColor())
				}
				.width('100%')
				.alignItems(HorizontalAlign.Start)
				.padding({ left: 16, right: 16, bottom: 12 })
			}

			// Full-width multi-instance host rows with online badge + 1-tap switch + Rename/Forget (>=48vp targets).
			Column({ space: 0 }) {
				ForEach(this.visibleConnectHosts(), (row: ConnectHostRow, index: number) => {
					Column({ space: 0 }) {
						Row({ space: 10 }) {
							Row() {
								SymbolGlyph(this.isHostOnline(row, index) ? $r('sys.symbol.desktop_fill') : $r('sys.symbol.desktop'))
									.fontSize(this.nativeFontSize(19))
									.fontColor([this.isHostOnline(row, index) ? '#10B981' : this.secondaryTextColor()])
							}
							.width(38)
							.height(38)
							.borderRadius(12)
							.backgroundColor(this.isHostOnline(row, index)
								? (this.window.themeDark ? '#2610B981' : '#1810B981')
								: this.chipBg())
							.justifyContent(FlexAlign.Center)
							.alignItems(VerticalAlign.Center)

							Column({ space: 3 }) {
								Row({ space: 6 }) {
									Text(this.displayHostLabel(row))
										.fontSize(this.nativeFontSize(15))
										.fontWeight(FontWeight.Medium)
										.fontColor(this.primaryTextColor())
										.maxLines(1)
										.textOverflow({ overflow: TextOverflow.Ellipsis })
									Row({ space: 4 }) {
										Row()
											.width(6)
											.height(6)
											.borderRadius(3)
											.backgroundColor(this.isHostOnline(row, index) ? '#10B981' : this.secondaryTextColor())
										Text(this.isHostOnline(row, index)
											? $r('app.string.connect_hosts_online')
											: $r('app.string.connect_hosts_saved'))
											.fontSize(this.nativeFontSize(10.5))
											.fontWeight(FontWeight.Medium)
											.fontColor(this.isHostOnline(row, index) ? '#10B981' : this.secondaryTextColor())
									}
									.padding({ left: 6, right: 6, top: 2, bottom: 2 })
									.borderRadius(999)
									.backgroundColor(this.isHostOnline(row, index)
										? (this.window.themeDark ? '#2410B981' : '#1610B981')
										: this.chipBg())
								}
								.alignItems(VerticalAlign.Center)

								if (row.subtitle !== '') {
									Text(row.subtitle)
										.fontSize(this.nativeFontSize(12))
										.fontColor(this.secondaryTextColor())
										.maxLines(1)
										.textOverflow({ overflow: TextOverflow.Ellipsis })
								}
							}
							.alignItems(HorizontalAlign.Start)
							.layoutWeight(1)

							Button({ type: ButtonType.Circle }) {
								SymbolGlyph($r('sys.symbol.square_and_pencil'))
									.fontSize(this.nativeFontSize(15))
									.fontColor([this.primaryTextColor()])
							}
							.width(48)
							.height(48)
							.backgroundColor(this.chipBg())
							.hoverEffect(HoverEffect.Highlight)
							.accessibilityText($r('app.string.connect_hosts_rename'))
							.onClick(() => {
								this.openRenameHostModalById(row.id);
							})

							Button({ type: ButtonType.Circle }) {
								SymbolGlyph($r('sys.symbol.trash'))
									.fontSize(this.nativeFontSize(15))
									.fontColor([this.errorColor()])
							}
							.width(48)
							.height(48)
							.backgroundColor(this.chipBg())
							.hoverEffect(HoverEffect.Highlight)
							.accessibilityText($r('app.string.connect_hosts_forget'))
							.onClick(() => {
								this.confirmForgetHostById(row.id);
							})
						}
						.width('100%')
						.constraintSize({ minHeight: 64 })
						.padding({ left: 14, right: 10, top: 6, bottom: 6 })
						.alignItems(VerticalAlign.Center)
						.hoverEffect(HoverEffect.Highlight)
						.stateStyles({
							pressed: {
								.backgroundColor(this.accentTint(this.window.themeDark ? 0.20 : 0.16))
								.scale({ x: 0.99, y: 0.99 })
							},
						})
						.animation({ duration: 150, curve: Curve.FastOutSlowIn })
						.onClick(() => {
							triggerHaptic('select');
							this.connectHost(row.id);
						})
						.accessibilityText(`${this.displayHostLabel(row)} ${row.subtitle}`)
						if (index < this.visibleConnectHosts().length - 1) {
							Divider().color(this.hairline()).margin({ left: 62, right: 14 })
						}
					}
					.width('100%')
				}, (row: ConnectHostRow): string => `${row.id}|${this.displayHostLabel(row)}`)
			}
			.width('100%')
		}
		.width('100%')
		.padding({ bottom: 8 })
		.borderRadius(22)
		.clip(true)
		.backgroundColor(this.cardBg())
		.systemMaterial(this.surfaceMaterial())
		.border({ width: 0.5, color: this.dividerColor() })
	}

	/**
	 * Refactored 3-card tactile remote connection deck:
	 *  - Elevated primary Scan QR tile on top (accent fill + crisp subtitle + chevron)
	 *  - Balanced side-by-side glass tiles underneath (`6 位配对码` & `远程访问链接`)
	 *    carrying immersive light-sense `systemMaterial`, spring press feedback,
	 *    preset haptics, and `geometryTransition` handoff into the modal sheet.
	 */
	@Builder
	connectMethodGroup() {
		Column({ space: 12 }) {
			Row({ space: 8 }) {
				Text($r('app.string.connect_remote_methods'))
					.fontSize(this.nativeFontSize(13))
					.fontWeight(FontWeight.Medium)
					.fontColor(this.secondaryTextColor())
					.layoutWeight(1)
				SymbolGlyph($r('sys.symbol.wifi_router_fill'))
					.fontSize(this.nativeFontSize(14))
					.fontColor([this.tabSelectedColor()])
			}
			.width('100%')
			.padding({ left: 4, right: 4 })

			// Elevated Primary Scan QR Tile (API 26 ROUNDED_RECTANGLE emphasized glass button)
			Button({ type: ButtonType.ROUNDED_RECTANGLE, buttonStyle: ButtonStyleMode.EMPHASIZED }) {
				Row({ space: 14 }) {
					Row() {
						Image($r('app.media.shortcut_scan'))
							.width(22)
							.height(22)
							.fillColor(this.sheetActionFg())
					}
					.width(44)
					.height(44)
					.borderRadius(14)
					.backgroundColor(this.window.themeDark ? '#26000000' : '#24FFFFFF')
					.justifyContent(FlexAlign.Center)
					.alignItems(VerticalAlign.Center)

					Column({ space: 3 }) {
						Text($r('app.string.connect_scan'))
							.fontSize(this.nativeFontSize(16))
							.fontWeight(FontWeight.Bold)
							.fontColor(this.sheetActionFg())
							.maxLines(1)
						Text($r('app.string.connect_scan_sub'))
							.fontSize(this.nativeFontSize(12))
							.fontColor(this.sheetActionFg())
							.opacity(0.84)
							.maxLines(1)
							.textOverflow({ overflow: TextOverflow.Ellipsis })
					}
					.alignItems(HorizontalAlign.Start)
					.layoutWeight(1)

					SymbolGlyph($r('sys.symbol.chevron_right'))
						.fontSize(this.nativeFontSize(16))
						.fontColor([this.sheetActionFg()])
						.opacity(0.85)
				}
				.width('100%')
				.padding({ left: 14, right: 14, top: 12, bottom: 12 })
				.alignItems(VerticalAlign.Center)
			}
			.width('100%')
			.constraintSize({ minHeight: 70 })
			.borderRadius(18)
			.backgroundColor(this.tabSelectedColor())
			.hoverEffect(HoverEffect.Highlight)
			.stateStyles({
				pressed: {
					.scale({ x: 0.97, y: 0.97 })
					.opacity(0.92)
				},
			})
			.animation({ curve: motionSpatialDefault() })
			.onClick(() => {
				triggerHaptic('confirm');
				this.openScanner();
			})

			// Balanced side-by-side glass tiles for Pair Code & Remote Link.
			Row({ space: 10 }) {
				this.connectMethodRow($r('app.media.connect_pair'), $r('app.string.connect_pair_short'),
					$r('app.string.connect_pair_sub'), 1)
				this.connectMethodRow($r('app.media.connect_link'), $r('app.string.connect_link_short'),
					$r('app.string.sheet_link_hint'), 2)
			}
			.width('100%')
		}
		.width('100%')
		.padding(14)
		.borderRadius(22)
		.clip(true)
		.backgroundColor(this.cardBg())
		.systemMaterial(this.surfaceMaterial())
		.border({ width: 0.5, color: this.dividerColor() })
	}

	/** One tactile glass method tile in the 2-column remote connect grid.
	 *  `kind` selects the action (1 pair / 2 link) and binds `geometryTransition`
	 *  for smooth tile → sheet continuity. */
	@Builder
	connectMethodRow(icon: Resource, title: Resource, subtitle: Resource, kind: number) {
		Column({ space: 10 }) {
			Row() {
				Row() {
					Image(icon)
						.width(20)
						.height(20)
						.fillColor(this.tabSelectedColor())
				}
				.width(40)
				.height(40)
				.borderRadius(12)
				.backgroundColor(this.accentTint(this.window.themeDark ? 0.20 : 0.14))
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)

				Blank()

				SymbolGlyph($r('sys.symbol.chevron_right'))
					.fontSize(this.nativeFontSize(14))
					.fontColor([this.secondaryTextColor()])
			}
			.width('100%')
			.alignItems(VerticalAlign.Center)

			Column({ space: 3 }) {
				Text(title)
					.fontSize(this.nativeFontSize(15))
					.fontWeight(FontWeight.Bold)
					.fontColor(this.primaryTextColor())
					.maxLines(1)
					.textOverflow({ overflow: TextOverflow.Ellipsis })
				Text(subtitle)
					.fontSize(this.nativeFontSize(12))
					.fontColor(this.secondaryTextColor())
					.maxLines(1)
					.textOverflow({ overflow: TextOverflow.Ellipsis })
			}
			.width('100%')
			.alignItems(HorizontalAlign.Start)
		}
		.layoutWeight(1)
		.constraintSize({ minHeight: 108 })
		.padding(14)
		.borderRadius(18)
		.clip(true)
		.backgroundColor(this.window.themeDark ? '#661D1F25' : '#99F7F4EE')
		.systemMaterial(this.surfaceMaterial())
		.border({ width: 0.5, color: this.dividerColor() })
		.geometryTransition(this.connectSheetGeoId === (kind === 1 ? 'connect_sheet_pair' : 'connect_sheet_link')
			? this.connectSheetGeoId : '')
		.hoverEffect(HoverEffect.Highlight)
		.stateStyles({
			pressed: {
				.backgroundColor(this.accentTint(this.window.themeDark ? 0.22 : 0.16))
				.scale({ x: 0.96, y: 0.96 })
			},
		})
		.animation({ curve: motionSpatialDefault() })
		.onClick(() => {
			if (kind === 1) {
				this.openPairSheet();
			} else {
				this.openLinkSheet();
			}
		})
		.accessibilityText(title)
	}

	/**
	 * Sheet options for the connect form.
	 *
	 * `enableHoverMode` / `hoverModeArea` are API 14 and place the sheet in the
	 * lower half of a half-folded screen, so it stops straddling the crease.
	 * Below that the fields are not set at all: assigning them would be an
	 * unknown property on an older runtime.
	 */
	private connectSheetOptions(): SheetOptions {
		const centred = this.sheetCentred();
		const options: SheetOptions = {
			preferType: centred ? SheetType.CENTER : SheetType.BOTTOM,
			// Bottom sheets hug their content; a centred panel needs a height to
			// centre against, and the form is two fields plus an action.
			height: SheetSize.FIT_CONTENT,
			width: centred ? 560 : undefined,
			title: {
				title: this.sheetKind === 'pair' ? $r('app.string.sheet_pair_title') : $r('app.string.sheet_link_title'),
			},
			dragBar: !centred,
			showClose: true,
			maskColor: '#66000000',
			// The sheet background must be left to the material: setting an
			// opaque colour overrides it, and some materials paint nothing of
			// their own without a transparent backing (docs, example 10).
			backgroundColor: this.apiLevel >= 26 ? Color.Transparent : (this.window.themeDark ? '#1C1A20' : '#FFFFFF'),
			systemMaterial: this.sheetMaterial(),
			onDisappear: () => {
				this.sheetVisible = false;
				this.startConnectLanScan();
			},
		};
		if (this.apiLevel >= 14) {
			options.enableHoverMode = true;
			options.hoverModeArea = HoverModeAreaType.BOTTOM_SCREEN;
		}
		// The form has two text fields and a button. Without this the bottom
		// sheet stays at its resting height and the keyboard covers the fields
		// themselves — the user types into an input they cannot see.
		options.keyboardAvoidMode = SheetKeyboardAvoidMode.TRANSLATE_AND_RESIZE;
		return options;
	}

	/** Sheet options for the session switcher — same placement rules, but the
	 *  list needs a height of its own instead of hugging its content. */
	private sessionsSheetOptions(): SheetOptions {
		const centred = this.sheetCentred();
		const options: SheetOptions = {
			preferType: centred ? SheetType.CENTER : SheetType.BOTTOM,
			height: centred ? 560 : SheetSize.MEDIUM,
			width: centred ? 640 : undefined,
			title: { title: $r('app.string.sessions_title') },
			dragBar: !centred,
			showClose: true,
			maskColor: '#66000000',
			backgroundColor: this.apiLevel >= 26 ? Color.Transparent : (this.window.themeDark ? '#1C1A20' : '#FFFFFF'),
			systemMaterial: this.sheetMaterial(),
			onDisappear: () => {
				this.sessionSheetOpen = false;
				this.pushSessionAction('closed', '');
			},
		};
		if (this.apiLevel >= 14) {
			options.enableHoverMode = true;
			options.hoverModeArea = HoverModeAreaType.BOTTOM_SCREEN;
		}
		return options;
	}

	/**
	 * Bottom chrome, one geometry for both runtimes.
	 *
	 * Height is `BAR_BLOCK` plus the gesture inset, so the strip the bar paints
	 * and the strip `pushChromeLayout()` tells the page to reserve are the same
	 * number. `barFloatingStyle` is API 26: below it the bar is a plain TabBar
	 * lifted by padding, and the API-26 attribute is never evaluated on a
	 * device that cannot resolve it.
	 */
	@Builder
	bottomChrome() {
		if (this.apiLevel >= 26) {
			Tabs({
				barPosition: BarPosition.End,
				index: this.activeTab,
				controller: this.tabsController,
			}) {
				this.tabItems()
			}
			.width('100%')
			.height(this.bottomChromeHeight())
			.barMode(BarMode.Fixed)
			.barHeight(BAR_HEIGHT)
			.barOverlap(true)
			// The Tabs box must stay fully transparent: every pixel outside the
			// floating pill has to show the page behind it, or the shell reads as
			// a docked bar sitting on a band of its own background — an opaque
			// box here hid the WebView's bottom strip and left the pill's blur
			// nothing but that band to sample.
			.backgroundColor(Color.Transparent)
			// Deliberately no barBackgroundColor: a transparent bar background
			// suppresses the material's own tint and refraction. The system
			// paints the bar from systemMaterial.
			.barFloatingStyle({
				// 智感握姿: the pill hugs the holding hand and keeps a
				// consistent capsule width per breakpoint — narrow on a phone,
				// wider on tablets — instead of stretching across the window.
				adaptToHandedness: true,
				barSideMargin: 12,
				barWidth: {
					smallBarWidth: 228,
					mediumBarWidth: 280,
					largeBarWidth: 320,
				},
				maskHeight: 0,
				// Clear the gesture indicator by the system inset, not a guess:
				// a fixed 26vp left the pill over the indicator on devices with
				// a taller navigation bar.
				barBottomMargin: this.insets().bottom + BAR_GAP,
				systemMaterial: this.currentMaterial(),
			})
			// The bar stays above the settings page (which is a destination, not
			// a modal): settings never hides the navigation on any form factor.
			.zIndex(this.settingsOpen ? 30 : 5)
			.visibility(this.bottomChromeVisible())
			.onTabBarClick((index: number) => {
				if (index === this.activeTab) {
					this.triggerSameTabFeedback(index);
				}
			})
			.onChange((index: number) => this.onTabChanged(index))
		} else {
			Tabs({
				barPosition: BarPosition.End,
				index: this.activeTab,
				controller: this.tabsController,
			}) {
				this.tabItems()
			}
			.width('100%')
			.height(this.bottomChromeHeight())
			.barMode(BarMode.Fixed)
			.barHeight(BAR_HEIGHT)
			.barOverlap(true)
			// Same full transparency as the API 26 branch: below the floating
			// pill the bar box is invisible chrome, never a painted band.
			.backgroundColor(Color.Transparent)
			// No floating material before API 26: lift the plain bar off the
			// gesture area with padding instead.
			.padding({ bottom: this.insets().bottom + BAR_GAP })
			.zIndex(this.settingsOpen ? 30 : 5)
			.visibility(this.bottomChromeVisible())
			.onTabBarClick((index: number) => {
				if (index === this.activeTab) {
					this.triggerSameTabFeedback(index);
				}
			})
			.onChange((index: number) => this.onTabChanged(index))
		}
	}

	@Builder
	tabItems() {
		TabContent().tabBar(this.tabBarStyle(
			$r('sys.symbol.desktop'),
			$r('sys.symbol.desktop_fill'),
			$r('app.string.tab_connect'),
		))
		TabContent().tabBar(this.tabBarStyle(
			$r('sys.symbol.message'),
			$r('sys.symbol.message_fill'),
			$r('app.string.tab_chat'),
		))
		TabContent().tabBar(this.tabBarStyle(
			$r('sys.symbol.gearshape'),
			$r('sys.symbol.gearshape_fill'),
			$r('app.string.tab_settings'),
		))
	}

	/**
	 * Left side rail — the navigation from `lg` up, in place of the
	 * floating pill. Same destinations, same order, same `activateTab`
	 * path (`onTabChanged`); only the geometry changes: icon over label,
	 * selected item on a light tinted capsule. The surface is the session
	 * column's own material (thin blur over a translucent tint, hairline
	 * edge), so rail and pane read as one left chrome family.
	 *
	 * It overlays rather than taking layout space, like the pill: the
	 * surfaces it would cover (session column, connect guide, settings)
	 * shift right by `paneShift()`, and it stacks above the disconnected
	 * layer (zIndex 4) exactly as the pill does — navigation never
	 * disappears behind an app-level state. On a half-folded book
	 * posture the hinge sits mid-window; this strip lives in the left
	 * pane and never straddles the crease.
	 */
	@Builder
	sideRail() {
		Column({ space: 8 }) {
			if (this.window.decorHidden && this.freeformWindow) {
				Row() {
					Image($r('app.media.brand_32'))
						.width(28)
						.height(28)
				}
				.width(44)
				.height(44)
				.borderRadius(12)
				.margin({ bottom: 4 })
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)
			}
			this.sideRailItem($r('sys.symbol.desktop'), $r('sys.symbol.desktop_fill'), $r('app.string.tab_connect'), 0)
			this.sideRailItem($r('sys.symbol.message'), $r('sys.symbol.message_fill'), $r('app.string.tab_chat'), 1)
			Blank()
			this.sideRailItem($r('sys.symbol.gearshape'), $r('sys.symbol.gearshape_fill'), $r('app.string.tab_settings'), 2)
		}
		.width(SIDE_RAIL_WIDTH + this.insets().left)
		.height('100%')
		.padding({
			left: this.insets().left,
			top: this.insets().top + 12,
			bottom: this.insets().bottom + 12,
		})
		.alignItems(HorizontalAlign.Center)
		.backgroundBlurStyle(BlurStyle.COMPONENT_THIN, { colorMode: this.blurMode() })
		.backgroundColor(this.sidebarSurfaceBg())
		.systemMaterial(this.surfaceMaterial())
		.border({ width: { right: 0.5 }, color: this.dividerColor() })
	}

	/** One rail destination: native vector `SymbolGlyph` with `BounceSymbolEffect`
	 *  and `motionSpatialFast()` scale feedback so glyphs NEVER fade
	 *  to invisible on switch and same-tab taps bounce crisply. */
	@Builder
	sideRailItem(idleSymbol: Resource, activeSymbol: Resource, label: Resource, index: number) {
		Column({ space: 4 }) {
			SymbolGlyph(this.activeTab === index ? activeSymbol : idleSymbol)
				.fontSize(this.nativeFontSize(22))
				.fontColor([this.activeTab === index ? this.activeAccentHex() : this.tabIdleColor()])
				.renderingStrategy(SymbolRenderingStrategy.SINGLE)
				.symbolEffect(
					new BounceSymbolEffect(EffectScope.WHOLE, EffectDirection.UP),
					this.tabEffectTrigger(index),
				)
				.scale(this.tabNudgeIndex === index
					? { x: 1.16, y: 1.16 }
					: (this.activeTab === index ? { x: 1.08, y: 1.08 } : { x: 1.0, y: 1.0 }))
				.animation({ curve: motionSpatialFast() })
			Text(label)
				.fontSize(this.nativeFontSize(11))
				.fontWeight(this.activeTab === index ? FontWeight.Bold : FontWeight.Medium)
				.fontColor(this.activeTab === index ? this.activeAccentHex() : this.tabIdleColor())
		}
		.width(SIDE_RAIL_WIDTH - 16)
		.constraintSize({ minHeight: RAIL_ROW_MIN })
		.padding({ top: 8, bottom: 8 })
		.borderRadius(16)
		.backgroundColor(this.activeTab === index
			? this.accentTint(this.window.themeDark ? 0.22 : 0.16) : Color.Transparent)
		.scale(this.tabNudgeIndex === index ? { x: 0.94, y: 0.94 } : { x: 1.0, y: 1.0 })
		.animation({ curve: motionSpatialFast() })
		.alignItems(HorizontalAlign.Center)
		.justifyContent(FlexAlign.Center)
		.hoverEffect(HoverEffect.Highlight)
		.stateStyles({
			pressed: {
				.backgroundColor(this.activeTab === index
					? this.accentTint(this.window.themeDark ? 0.30 : 0.24)
					: this.accentTint(this.window.themeDark ? 0.14 : 0.10))
				.scale({ x: 0.93, y: 0.93 })
			},
		})
		.onClick(() => {
			this.onTabChanged(index);
		})
		.accessibilityText(label)
		.accessibilityDescription(this.activeTab === index ? this.selectedLabel : '')
	}

	/**
	 * Navigation chrome by window width, one predicate driving both
	 * builders in the same build pass so the swap never shows both bars
	 * (or neither) for a frame: below `lg` the floating bottom pill,
	 * from `lg` (840vp, the existing `metricsOf` cut) up the left side
	 * rail. The threshold is the shell's own breakpoint, not a new
	 * device list — a resized free window crosses it the same way.
	 */
	private sideRailOn(): boolean {
		return this.metrics.width === 'lg' || this.metrics.width === 'xl';
	}

	/** The rail follows the same full-screen-overlay gate as the pill
	 *  (`tabBarVisible`, pushed by the page for the scanner etc.). */
	private sideRailVisible(): boolean {
		return this.sideRailOn() && this.tabBarVisible;
	}

	/**
	 * Width the left-edge surfaces (session column, connect guide) shift
	 * right by when the rail is up, so the rail overlays chrome the shell
	 * owns instead of covering it. The WebView column needs no shift: on
	 * the destinations where it is visible the session column already
	 * puts it past this strip.
	 */
	private paneShift(): number {
		return this.sideRailOn() ? SIDE_RAIL_WIDTH : 0;
	}

	/** The bar is hidden under full-screen overlays and on rail layouts; the
	 *  Tabs stays mounted so returning to phone width keeps its index. */
	private bottomChromeVisible(): Visibility {
		// The side rail IS the navigation from `lg` up; the pill never
		// shows alongside it.
		if (this.sideRailOn()) {
			return Visibility.None;
		}
		// While the native composer owns the chat tab's bottom row, the bar and
		// the input take turns in that one row: hidden here means "collapsed to
		// the chip in the composer row", not "no navigation".
		if (this.cLive && this.activeTab === 1 && !this.tabRowOpen) {
			return Visibility.None;
		}
		return this.tabBarVisible ? Visibility.Visible : Visibility.None;
	}

	private onTabChanged(index: number): void {
		if (this.tabFromPage) {
			this.tabFromPage = false;
			this.activeTab = index;
			return;
		}
		// A tap on the bar goes through the same interception as the rail, so
		// 设置 opens the native overlay from either chrome.
		this.tapHaptic();
		this.activateTab(index);
	}

	/**
	 * One-shot layout/theme readout after the first page finishes loading.
	 * Emitted as an ARKWEB-CONSOLE line (`hilog | grep musepi-viewport`) so
	 * immersive/fold regressions stay observable without adding runtime UI.
	 */
	private logViewport(): void {
		const script = `(function(){` +
			`var d=document.documentElement,c=d.querySelector('.sh-connect'),k=d.querySelector('.sh-connect-card');` +
			`var p=document.createElement('div');` +
			`p.style.cssText='position:absolute;visibility:hidden;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)';` +
			`document.body.appendChild(p);var s=getComputedStyle(p);` +
			`var et=parseFloat(s.paddingTop)||0,eb=parseFloat(s.paddingBottom)||0;p.remove();` +
			`var g=getComputedStyle(d);` +
			`console.warn('[musepi-viewport] '+JSON.stringify({theme:d.dataset.theme||'',` +
			`nativeMode:window.harmonyNative?window.harmonyNative.getColorMode():'',` +
			`storedTheme:(function(){try{return localStorage.getItem('omp-collab-theme')||''}catch(e){return ''}})(),` +
			`mqDark:matchMedia('(prefers-color-scheme: dark)').matches,` +
			`innerW:innerWidth,innerH:innerHeight,vvH:visualViewport?visualViewport.height:0,` +
			`clientH:d.clientHeight,vh:g.getPropertyValue('--viewport-height').trim(),` +
			`safeTop:g.getPropertyValue('--safe-top').trim(),safeBottom:g.getPropertyValue('--safe-bottom').trim(),` +
			`safeLeft:g.getPropertyValue('--safe-left').trim(),safeRight:g.getPropertyValue('--safe-right').trim(),` +
			`chrome:d.dataset.harmonyChrome||'',form:d.dataset.harmonyWindow||'',` +
			`formHeight:d.dataset.harmonyHeight||'',fold:d.dataset.harmonyFold||'',` +
			`envTop:et,envBottom:eb,` +
			`connectClient:c?c.clientHeight:0,connectScroll:c?c.scrollHeight:0,` +
			`cardClient:k?k.clientHeight:0,cardScroll:k?k.scrollHeight:0,` +
			`docScroll:d.scrollHeight,bodyScroll:document.body.scrollHeight}));return 'ok';})()`;
		// The page's console goes to ARKWEB-CONSOLE; ArkTS-side hilog with
		// domain 0x0000 is filtered out by the device's default log rules.
		this.controller.runJavaScript(script).catch((e: BusinessError) => {
			console.warn(`[musepi-viewport] probe failed: ${JSON.stringify(e)}`);
		});
	}

	/** The page-facing bridge. Built by a plain method, not inline in the
	 *  builder: ArkTS rejects `this` inside arrow functions that live in a
	 *  @Builder body (arkts-no-standalone-this). */
	private bridgeObject(): MuseBridgeObject {
		return {
			getSystemBars: (): string => this.systemBars(),
			getColorMode: (): string => this.getColorMode(),
			setThemeColor: (dark: boolean): void => this.setThemeColor(dark),
			setThemePalette: (json: string): void => this.setThemePalette(json),
			setAccentColor: (hex: string): void => this.setAccentColor(hex),
			getPrefs: (): string => this.getPrefs(),
			setPref: (key: string, value: string): void => this.setPref(key, value),
			setAccentPalette: (json: string): void => this.setAccentPalette(json),
			getBadge: (): string => this.getBadge(),
			setBadgeCount: (count: number): void => this.setBadgeCount(count),
			clearBadge: (): void => this.clearBadge(),
			consumeDeepLink: (): string => this.consumeDeepLink(),
			setBackDepth: (depth: number): void => this.setBackDepth(depth),
			setActiveTab: (index: number): void => this.setActiveTab(index),
			getChromeLayout: (): string => this.chromeLayout(),
			getWindowForm: (): string => this.getWindowForm(),
			setTabBarVisible: (visible: boolean): void => this.setTabBarVisible(visible),
			openCameraSettings: (): void => this.openCameraSettings(),
			getCameraDiagnostics: (): string => this.getCameraDiagnostics(),
			setTabBarMaterial: (style: number): void => this.setTabBarMaterial(style),
			setComposerState: (json: string): void => this.setComposerState(json),
			setHeaderState: (json: string): void => this.setHeaderState(json),
			openPairSheet: (): void => this.openPairSheet(),
			openLinkSheet: (): void => this.openLinkSheet(),
			closeConnectSheet: (): void => this.closeConnectSheet(),
			openSessionsSheet: (payload: string): void => this.openSessionsSheet(payload),
			setSessions: (payload: string): void => this.setSessions(payload),
			setConnectInfo: (payload: string): void => this.setConnectInfo(payload),
			setHosts: (payload: string): void => this.setHosts(payload),
			setLiveView: (active: boolean, title: string, detail: string, phase?: string, approvalJson?: string): void =>
				this.syncLiveView(active, title, detail, phase, approvalJson ?? ''),
			notify: (title: string, text: string, uri?: string, notifyId?: number): void => this.notify(title, text, uri, notifyId),
			vibrate: (ms: number): void => this.vibrate(ms),
			haptic: (kind: string): void => triggerHaptic(kind),
			setClipboard: (text: string): Promise<boolean> => this.setClipboard(text),
			// Credentials live in the Asset Store, not in the WebView's origin
			// storage. `javaScriptProxy` passes async results back through a
			// Promise, which is what `secure-store.ts` awaits.
			putCredential: (key: string, secret: string): Promise<boolean> => putCredential(key, secret),
			getCredential: (key: string): Promise<string | null> => getCredential(key),
			deleteCredential: (key: string): Promise<boolean> => deleteCredential(key),
			authenticate: (title?: string, subtitle?: string): Promise<boolean> => this.authenticateNative(title, subtitle),
			isAuthAvailable: (): boolean => isSystemAuthAvailable(),
			getSpeechCapabilities: (): string => this.getSpeechCapabilitiesJson(),
			startDictation: (locale?: string): Promise<boolean> => this.bridgeStartDictation(locale),
			stopDictation: (): void => this.bridgeStopDictation(),
			speakText: (text: string, locale?: string, rate?: number, pitch?: number): Promise<boolean> =>
				this.bridgeSpeakText(text, locale, rate, pitch),
			stopSpeaking: (): void => this.bridgeStopSpeaking(),
			reportSettingsAgentResult: (json: string, requestId: string): void => this.reportSettingsAgentResult(json, requestId),
			consumePendingShare: (): string => this.consumePendingShare(),
			consumePendingApprovalAction: (): string => this.consumePendingApprovalAction(),
			getImageSrCapability: (): Promise<string> => this.getImageSrCapability(),
			superResolveImage: (dataUrl: string): Promise<string> => this.superResolveImage(dataUrl),
			cancelImageSr: (): void => this.cancelImageSr(),
		};
	}

	/**
	 * Rich empty-workspace stage for the right column in wide/PC 3-column mode
	 * whenever no live session is active yet.
	 */
	@Builder
	workspaceWelcomeStage() {
		Column() {
			Scroll() {
				Column({ space: 16 }) {
					Column({ space: 10 }) {
						Row() {
							Image($r('app.media.brand_42'))
								.width(42)
								.height(42)
						}
						.width(64)
						.height(64)
						.borderRadius(20)
						.backgroundColor(this.accentTint(this.window.themeDark ? 0.18 : 0.14))
						.border({ width: 0.5, color: this.accentTint(this.window.themeDark ? 0.34 : 0.24) })
						.justifyContent(FlexAlign.Center)
						.alignItems(VerticalAlign.Center)

						Text($r('app.string.workspace_welcome_title'))
							.fontSize(this.nativeFontSize(24))
							.fontWeight(FontWeight.Bold)
							.fontColor(this.primaryTextColor())
							.textAlign(TextAlign.Center)
						Text($r('app.string.workspace_welcome_sub'))
							.fontSize(this.nativeFontSize(13.5))
							.fontColor(this.secondaryTextColor())
							.textAlign(TextAlign.Center)
					}
					.width('100%')
					.padding({ top: 12, bottom: 4 })
					.alignItems(HorizontalAlign.Center)

					this.connectLocalRuntimeCard()
					this.connectMethodGroup()
				}
				.width('100%')
				.constraintSize({ maxWidth: 580 })
				.padding({ left: 24, right: 24, top: this.insets().top + 56, bottom: this.insets().bottom + 40 })
			}
			.width('100%')
			.height('100%')
			.scrollBar(BarState.Off)
			.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
			.align(Alignment.Center)
		}
		.width('100%')
		.height('100%')
		.linearGradientBlur(34, {
			fractionStops: [[1, 0], [0.8, 0.05], [0, 0.13]],
			direction: GradientDirection.Bottom,
		})
		.linearGradient({ angle: 180, colors: this.pageBgGradient() })
	}

	@Builder
	webViewNode() {
			Column() {
				Web({
					src: `${this.origin}/index.html`,
					controller: this.controller,
					// Async (surface) rendering draws nothing on this ArkWeb build —
					// the DOM is live and CDP screenshots it, but the surface stops
					// reaching the window (first paint, and again after the native
					// tab switch). Sync rendering follows the system canvas and
					// presents every frame. The page is one full-screen WebView, so
					// the DSS-merge cost of sync is the acceptable side of that trade.
					renderMode: this.renderMode(),
				})
					// The shell owns the columns: the page gets the content box, so
					// its own centring and max-widths work against the real width
					// instead of against the window minus a CSS variable. Padding
					// the page from outside was one rounding error away from
					// content sliding under the sidebar.
					.height('100%')
					.javaScriptAccess(true)
					.domStorageAccess(true)
					.fileAccess(true)
					// ArkWeb dark mode defaults to Off, which freezes
					// prefers-color-scheme at "light" regardless of the OS. Auto
					// makes the web engine follow the system; force-dark stays off
					// because client-core ships its own full light/dark palettes.
					.darkMode(WebDarkMode.Auto)
					.forceDarkAccess(false)
					// Sync render follows the system canvas, so the page can own the
					// system strips: expanding into them keeps one continuous surface
					// and stops the window colour from showing as a band when the app
					// theme (not the OS) decides what "dark" looks like. All four
					// edges, because in landscape the cutout is on the side and the
					// page pads with --safe-left/--safe-right.
					.expandSafeArea([SafeAreaType.SYSTEM],
						[SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM, SafeAreaEdge.START, SafeAreaEdge.END])
					.backgroundColor(this.windowRootBg())
					.overScrollMode(OverScrollMode.NEVER)
					.verticalScrollBarAccess(false)
					// This is an app surface, not a web page: pinch / double-tap
					// zoom scales the whole shell and makes the viewport pannable.
					// The viewport meta alone is not enough on ArkWeb — the engine
					// gesture must be disabled here too (管理网页缩放 / zoomAccess).
					.zoomAccess(false)
					// The page is served from the private https origin (see the CORS
					// note above), so every LAN collab link — always ws:// — is a
					// mixed-content request and ArkWeb blocks it outright:
					// "An insecure WebSocket connection may not be initiated from a
					// page loaded over HTTPS". The content is our own rawfile bundle
					// and the socket target is the user's own computer on the LAN,
					// so loose mode is the intended trade (Android's equivalent is
					// MIXED_CONTENT_ALWAYS_ALLOW).
					.mixedMode(MixedMode.All)
					.javaScriptProxy({
						object: this.bridgeObject(),
						name: 'harmonyNative',
						// This list is the page's view of `MuseBridgeObject`: a method
						// present on the object but absent here is not exposed to JS at
						// all, and capability checks in the bundle read that as "shell
						// lacks the feature" rather than as an error. Keep it in lockstep
						// with the interface above.
						methodList: ['getSystemBars', 'getColorMode', 'setThemeColor', 'setThemePalette', 'setAccentColor', 'getPrefs',
							'setPref', 'setAccentPalette', 'getBadge', 'setBadgeCount', 'clearBadge', 'consumeDeepLink',
							'setBackDepth', 'setActiveTab', 'getChromeLayout', 'getWindowForm', 'setTabBarVisible',
							'openCameraSettings', 'getCameraDiagnostics', 'setTabBarMaterial', 'setComposerState', 'setHeaderState', 'openPairSheet',
							'openLinkSheet', 'closeConnectSheet', 'openSessionsSheet', 'setSessions', 'setConnectInfo', 'setHosts',
							'setLiveView', 'notify', 'vibrate', 'haptic', 'setClipboard',
							// Async credential, biometric & speech surface.
							'putCredential', 'getCredential', 'deleteCredential', 'authenticate', 'isAuthAvailable',
							'getSpeechCapabilities', 'startDictation', 'stopDictation', 'speakText', 'stopSpeaking',
							'reportSettingsAgentResult', 'consumePendingShare', 'consumePendingApprovalAction',
							'getImageSrCapability', 'superResolveImage', 'cancelImageSr'],
						controller: this.controller,
					})
					.onPermissionRequest((event) => {
						if (!event || !event.request) {
							return;
						}
						const request = event.request;
						const reqOrigin = request.getOrigin();
						this.cameraOrigin = reqOrigin;
						// ArkWeb may report the origin with a trailing slash: a strict
						// equality check denied the bundled page itself, and
						// getUserMedia failed with a silent NotAllowedError.
						if (!reqOrigin.startsWith(this.origin)) {
							request.deny();
							return;
						}
						// One list, several permissions: each capture device has its
						// own HarmonyOS grant and its own dialog copy, so the request
						// is answered per resource instead of asking for the camera on
						// behalf of a microphone. Devices this shell does not expose
						// (MIDI, sensors) are refused outright.
						const resources: string[] = request.getAccessibleResource();
						const needsCamera = resources.indexOf(ProtectedResourceType.VIDEO_CAPTURE) >= 0;
						const needsMic = resources.indexOf(ProtectedResourceType.AUDIO_CAPTURE) >= 0;
						if (!needsCamera && !needsMic) {
							request.deny();
							return;
						}
						this.grantWebCapture(request, resources, needsCamera, needsMic);
					})
					.onPageBegin(() => {
						this.webBridge?.detach();
					})
					.onPageEnd(() => {
						this.webReady = true;
						if (!this.webBridge) {
							this.webBridge = new WebBridgeController(this.controller, {
								setClipboard: (text: string): Promise<boolean> => this.setClipboard(text),
								putCredential: (key: string, secret: string): Promise<boolean> => putCredential(key, secret),
								getCredential: (key: string): Promise<string | null> => getCredential(key),
								deleteCredential: (key: string): Promise<boolean> => deleteCredential(key),
								authenticate: (title?: string, subtitle?: string): Promise<boolean> => this.authenticateNative(title, subtitle),
								reportSettingsAgentResult: (json: string, requestId: string): void => this.reportSettingsAgentResult(json, requestId),
							});
						}
						this.webBridge.attach(this.origin);
						this.syncNativeModalBackdrop();
						// Arm the disconnected layer's settle beat: boot restore
						// and the welcome handshake get this long before the
						// shell may call the device disconnected (the page's
						// own connecting state covers the beat). Re-armed on
						// every load, including the layer's own reload — the
						// generation guard stops the PREVIOUS load's timer
						// from settling this one early.
						const settleGen = ++this.connectSettleGen;
						this.connectSettled = false;
						// A reload destroys the page without its unmount
						// cleanup running, so a `cLive` from the old document
						// would outlive it. Until the new page's first push
						// the honest answer is "no session to type into".
						this.cLive = false;
						this.cAskActive = false;
						this.cApprovalActive = false;
						this.hActive = false;
						setTimeout(() => {
							if (settleGen === this.connectSettleGen) {
								this.connectSettled = true;
							}
						}, 1200);
						// Cold-start link stashed before the page mounted its handler.
						// Leave it stashed until pushDeepLink actually delivers it so
						// deferred or failed pushes are never dropped.
						const stashed = this.window.pendingDeepLink;
						if (stashed !== '') {
							this.pushDeepLink(stashed);
						}
						this.pushShareAvailable();
						this.pushApprovalAvailable();
						// The page seeds its own layout from these two on mount, so
						// both must be pushed after every (re)load, not only on change.
						this.pushWindowForm();
						this.pushChromeLayout();
						this.logViewport();
					})
					// No onShowFileSelector: ArkWeb only fires it for a
					// trusted tap on the page's file input, which the native
					// bar cannot produce (see presentAttachPicker). The
					// shell presents its own picker instead.
					.onLoadIntercept((event) => {
						if (!event || !event.data) {
							return false;
						}
						const reqUrl = event.data.getRequestUrl();
						if (
							reqUrl === '' ||
							reqUrl === this.origin ||
							reqUrl.startsWith(`${this.origin}/`) ||
							reqUrl.startsWith('about:') ||
							reqUrl.startsWith('data:') ||
							reqUrl.startsWith('blob:')
						) {
							return false;
						}
						if (reqUrl.startsWith('http://') || reqUrl.startsWith('https://')) {
							try {
								const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
								if (ctx !== undefined) {
									void ctx.startAbility({ action: 'ohos.want.action.viewData', uri: reqUrl });
								}
							} catch (e) {
								console.warn(`[musepi] external link open failed: ${JSON.stringify(e)}`);
							}
							return true;
						}
						return true;
					})
					.onInterceptRequest((event) => {
						if (!event) {
							return null;
						}
						const url = event.request.getRequestUrl();
						const prefix = `${this.origin}/`;
						if (!url.startsWith(prefix)) {
							return null; // real network traffic is not ours to rewrite
						}
						const path = decodeURIComponent(url.slice(prefix.length).split('?')[0].split('#')[0]);
						if (path === '') {
							return null;
						}
						const response = new WebResourceResponse();
						response.setResponseData($rawfile(path));
						response.setResponseMimeType(this.mimeFor(path));
						response.setResponseCode(200);
						response.setReasonMessage('OK');
						response.setResponseIsReady(true);
						return response;
					})
			}
			.width('100%')
			.height('100%')
			// The wrapper must expand with the Stack: a child of an expanded
			// container is still laid out inside the safe area, so the WebView
			// started below the status bar (y=107 on a Pura X Max) and lost that
			// strip from its own viewport — the page then reported no top inset
			// and the rail's content offset disagreed with the real window.
			.expandSafeArea([SafeAreaType.SYSTEM],
				[SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM, SafeAreaEdge.START, SafeAreaEdge.END])
			// Session switcher: a native system sheet over the content, with its
			// own scroll, search and typography. Attached here rather than to the
			// Stack because that node already carries the connect sheet — ArkUI
			// allows one bindSheet per component.
			.bindSheet($$this.sessionSheetOpen, this.sessionsSheetBody(), this.sessionsSheetOptions())

	}

	build() {
		// One shell for every form factor: below `lg` the floating bottom
		// bar is the navigation (official `barFloatingStyle` with
		// per-breakpoint width + 智感握姿); from `lg` up a left side rail
		// takes that job (`sideRailOn`). A wide window also gains the
		// draggable session column beside the content.
		Stack({ alignContent: Alignment.Bottom }) {
			Row() {
				if (!this.settingsOpen && this.activeTab !== 0 && this.listPaneWidth() > 0) {
					this.sessionPane()
				}
				Stack({ alignContent: Alignment.Bottom }) {
					Column() {
						this.webViewNode()
					}
					.width('100%')
					.height('100%')
					.linearGradientBlur(28, {
						fractionStops: [[1, 0], [0.75, 0.035], [0, 0.10]],
						direction: GradientDirection.Bottom,
					})
					if (this.workspaceWelcomeVisible()) {
						this.workspaceWelcomeStage()
					}
					if (this.hActive && this.activeTab === 1 && !this.settingsOpen && !this.workspaceWelcomeVisible()) {
						Row()
							.width('100%')
							.height(this.insets().top + 64)
							.linearGradient({ angle: 180, colors: this.topScrimStops() })
							.position({ x: 0, y: 0 })
							.zIndex(7)
							.hitTestBehavior(HitTestMode.None)
						this.nativeSessionHeader()
					}
					// Mount the native composer inside the chat pane so it can
					// never overlap or absorb hit-tests over the wide-mode side
					// rail (Settings), draggable session column (+New Session),
					// or active interactive WebView Ask / Approval cards.
					if (this.cLive && !this.cAskActive && !this.cApprovalActive && this.activeTab === 1 && !this.settingsOpen) {
						Row()
							.width('100%')
							.height(this.insets().bottom + ((this.tabRowOpen && !this.sideRailOn()) ? BAR_HEIGHT : 8) + 94)
							.linearGradient({ angle: 180, colors: this.bottomScrimStops() })
							.position({ x: 0, y: '100%' })
							.markAnchor({ x: 0, y: '100%' })
							.zIndex(5)
							.hitTestBehavior(HitTestMode.None)
						Column() {
							this.composerBar()
						}
						.width('100%')
						.alignItems(HorizontalAlign.Center)
						.padding({
							left: this.listPaneWidth() > 0 ? 0 : (this.paneShift() + this.insets().left),
							bottom: this.insets().bottom + ((this.tabRowOpen && !this.sideRailOn()) ? BAR_HEIGHT : 8),
						})
						.zIndex(6)
						.bindSheet($$this.modelSheetOpen, this.modelThinkingSheetBody(), this.modelSheetOptions())
					}
				}
				.layoutWeight(1)
				.height('100%')
			}
			.width('100%')
			.height('100%')

			if (!this.settingsOpen && this.activeTab !== 0 && this.listPaneWidth() > 0) {
				this.paneDivider()
			}

			// The connect page is native on tab 0 (its own ArkTS page, painted
			// over the Web connect screen), so the wide window's session column
			// and divider stay hidden while it is up. `tabBarVisible` (boolean)
			// gates full-screen overlays — `bottomChromeVisible()` returns the
			// Visibility enum whose Visible member is 0, which would read as
			// false in a condition.
			if (this.activeTab === 0 && !this.settingsOpen && this.tabBarVisible) {
				this.connectRow()
			}

			// Bound device, Chat destination, no live session: the native
			// disconnected layer owns the window (see
			// `disconnectedOverlayVisible()`). It sits under the tab bar
			// (zIndex 4 < the bar's 5) and mutually exclusive with the
			// connect guide above (different tab).
			if (this.disconnectedOverlayVisible()) {
				this.disconnectedRow()
			}

			this.bottomChrome()

			// 双边边缘流光: the light rides on the pill's own outline, so it is
			// drawn as a matching capsule directly under the bar rather than as
			// a filter on the Tabs node (the effect is a scene, not an
			// attribute, and a Tabs node cannot host one).
			this.pillEdgeLight()

			// From `lg` up the side rail is the navigation and the pill is
			// hidden (`bottomChromeVisible`), driven by the same metrics
			// value in this one build pass — never both, never neither.
			if (this.sideRailVisible()) {
				Row() {
					this.sideRail()
				}
				.position({ x: 0, y: 0 })
				.height('100%')
				// Keep the wrapper tightly sized to the rail at (0, 0) instead
				// of width('100%'): a full-width wrapper at zIndex 5/30 absorbs
				// pointer/touch hit-tests across the entire window, blocking
				// clicks on Connect, Chat, and the 2-column Settings overlay.
				.zIndex(this.settingsOpen ? 30 : 5)
			}

			if (this.settingsOpen) {
				this.settingsRow()
			}

			if (this.renameModalOpen) {
				this.renameModalOverlay()
			}

			if (this.whatsNewOpen && !this.onboardingOpen) {
				this.whatsNew()
			}

			if (this.onboardingOpen) {
				MuseOnboarding({
					themeDark: this.window.themeDark,
					accentHex: this.activeAccentHex(),
					insetTop: this.insets().top,
					insetBottom: this.insets().bottom,
					titleButtonsReserve: this.titleButtonsReserve(),
					fontScaleStep: this.nativeFontScaleStep,
					wide: this.settingsWide(),
					materialStyle: this.materialStyle,
					heroGeometryId: this.onboardingHeroGeoId,
					onComplete: (workMode: string, notificationsEnabled: boolean): void => {
						this.completeOnboarding(workMode, notificationsEnabled);
					},
					onSkip: (): void => {
						this.skipOnboarding();
					},
				})
					.zIndex(40)
			}

			if (this.themeVeilOpacity > 0.001) {
				Row()
					.width('100%')
					.height('100%')
					.backgroundColor(this.themeVeilColor)
					.opacity(this.themeVeilOpacity)
					.hitTestBehavior(HitTestMode.None)
					.zIndex(45)
			}
		}
		.width('100%')
		.height('100%')
		.expandSafeArea([SafeAreaType.SYSTEM],
			[SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM, SafeAreaEdge.START, SafeAreaEdge.END])
		.backgroundColor(this.windowRootBg())
		.animation({ duration: 260, curve: Curve.EaseInOut })
		.onHover((isHover: boolean): void => {
			if (isHover && !this.pointerFine) {
				this.pointerFine = true;
				this.pushWindowForm();
			}
		})
		.onKeyEvent((event: KeyEvent): void => {
			this.handleKeyEvent(event);
		})
		.onAreaChange((_old: Area, area: Area) => {
			this.applyWindowArea(area.width, area.height);
		})
		.bindSheet(this.sheetVisible, this.sheetBody(), this.connectSheetOptions())
	}


	/** True when the settings overlay docks its section beside the level-one
	 *  list (`md` and up); a phone drills in and owns a hub to return to. */
	private settingsWide(): boolean {
		return this.metrics.width === 'md' || this.metrics.width === 'lg' || this.metrics.width === 'xl';
	}

	@Builder
	settingsRow() {
		Row() {
			MuseSettings({
				open: this.settingsOpen,
				themeDark: this.window.themeDark,
				insetTop: this.insets().top,
				bottomReserve: this.sideRailOn() ? this.insets().bottom : this.bottomChromeHeight(),
				titleButtonsReserve: this.titleButtonsReserve(),
				palette: this.accentPalette,
				themePalette: this.themePalette,
				systemFontScale: this.window.systemFontScale,
				wide: this.settingsWide(),
				page: this.settingsPage,
				// V2: the stack level and the overlay's open flag stay HERE —
				// the back key walks the same stack — so the page reports moves
				// instead of writing them.
				onNavigate: (page: string): void => {
					this.settingsPage = (page === 'tabbar' || page === 'language') ? 'appearance' : page;
				},
				onClose: (): void => {
					this.settingsOpen = false;
				},
				onPref: (key: string, value: string): void => this.applyPref(key, value),
				onCustomAccent: (hex: string): void => this.applyCustomAccent(hex),
				onAskSettingsAgent: (prompt: string, model: string): void => this.askSettingsAgent(prompt, model),
				onCancelSettingsAgent: (): void => this.cancelSettingsAgent(),
				aiResultJson: this.settingsAgentResultJson,
				aiResultSeq: this.settingsAgentResultSeq,
				onOpenSessions: (): void => this.openSessionsFromChrome(),
				onGoConnect: (): void => {
					this.settingsOpen = false;
					this.activateTab(0);
				},
				// Disconnecting is the page's call: it owns the socket. Asking
				// for the connect destination is enough — the page treats a move
				// to "connect" on a live session as leaving it (App.selectTab).
				onLeaveSession: (): void => {
					this.settingsOpen = false;
					this.activateTab(0);
				},
				onTestNotify: (): void => {
					const ctx = this.getUIContext();
					this.notify(
						ctx.getHostContext()!.resourceManager.getStringSync($r('app.string.notify_test_title').id),
						ctx.getHostContext()!.resourceManager.getStringSync($r('app.string.notify_test_body').id),
					);
				},
				onClearWebData: (): void => this.reloadPage(),
				onConnectLocalLinux: (wsUrl: string, port: number): void => this.connectLocalLinux(wsUrl, port),
				onReplayOnboarding: (): void => this.replayOnboarding(),
				sessionCount: this.sessionRows.length,
				currentHostLabel: this.activeHostLabel(),
				savedHostsJson: this.savedHostsJsonForSettings(),
				nearbyLanCount: this.nearbyHosts.length,
				onSwitchHost: (id: string): void => {
					this.settingsOpen = false;
					this.connectHost(id);
				},
				onRenameHost: (id: string): void => {
					this.openRenameHostModalById(id);
				},
				onForgetHost: (id: string): void => {
					this.confirmForgetHostById(id);
				},
			})
				.layoutWeight(1)
				.height('100%')
		}
		.width('100%')
		.height('100%')
		.alignItems(VerticalAlign.Top)
		// Settings is a destination like any tab: the page background runs all
		// the way to the bottom edge and the floating pill hovers over it (no
		// bottom padding here — that would expose the shell's own colour as
		// a second band under the pill). Content clears the pill through the
		// page's own `bottomReserve` instead. The left edge DOES shift: from
		// `lg` up the side rail owns that strip above this overlay.
		.padding({ left: this.paneShift() })
		.zIndex(20)
	}

}
