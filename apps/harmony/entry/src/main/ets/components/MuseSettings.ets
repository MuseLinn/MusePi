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
import { fileIo as fs } from '@kit.CoreFileKit';
import { webview } from '@kit.ArkWeb';
import { notificationManager } from '@kit.NotificationKit';
import {
	hdsMaterial,
	HdsColorPicker,
	HdsListItem,
	HdsListItemCard,
	HdsNavigation,
	HdsNavigationTitleMode,
	ScrollEffectType,
	SuffixArrow,
	SuffixSwitch,
	SuffixText,
	PrefixCustomBuilder,
	TitleSize,
} from '@kit.UIDesignKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { PrefsStore } from '../common/prefs';
import { inkOn, readableOn } from '../common/contrast';
import { fontScaleStepOf, scaledFontSize } from '../common/font-scale';
import {
	DEFAULT_LOCAL_LINUX_PORTS,
	LocalLinuxProbeResult,
	buildLocalLinuxBootstrapCommand,
	buildLocalLinuxWsUrl,
	parseLocalLinuxPort,
	probeLocalLinuxDaemon,
	readSavedLocalLinuxPort,
	writeSavedLocalLinuxPort,
} from '../common/local-runtime';

const TAG: string = 'MuseSettings';
const DOMAIN: number = 0x0000;
/**
 * Clearance for the navigation title bar, in vp.
 *
 * The bar is an overlay, not a layout row: content that does not reserve this
 * rides under the title. Measured on the emulator — 56vp left the title
 * overlapping the first section header, and a 20vp attempt collided outright.
 * 96vp is the smallest value that stays clear in the FREE mode used here.
 */
const TITLE_BAR_SPACE: number = 96;

/** Stops of the two voice pickers; the labels live in string resources. */
const VOICE_STYLES: string[] = ['default', 'concise', 'warm'];
const VOICE_LOCALES: string[] = ['system', 'zh-CN', 'en-US'];

/** Entries the cache walk may visit in one pass. The walk runs on the UI thread
 *  when a section opens, and a warm cache can hold tens of thousands of
 *  shader/bundle fragments; the cut keeps the row responsive and the figure is
 *  still a measurement of what was counted. */
const WALK_LIMIT: number = 2000;

/**
 * One level of the settings stack entering.
 *
 * Shared with the shell page because the back KEY lives there: returning from
 * a section to the hub has to look like the in-page back button, which is this
 * motion — a bare state swap reads as two different apps.
 */
export function animateSettingsPush(ctx: UIContext, apply: () => void): void {
	ctx.animateTo({ duration: 220, curve: Curve.FastOutSlowIn }, apply);
}

/** One preset of the accent row, resolved by the page so the swatch IS the
 *  colour the tap applies (the token file derives a different lightness per
 *  scheme; the shell must not guess it). */
interface AccentSwatch {
	id: string;
	hex: string;
	label: Resource;
}

/** Shape of the diagnostics blob (ArkTS has no structural object literals). */
interface DiagnosticsPayload {
	app: string;
	version: string;
	api: string;
	device: string;
	theme: string;
	accent: string;
	fontScale: string;
	locale: string;
	tabBarMaterial: string;
	wide: string;
}

/**
 * Capsule stops for one setting.
 *
 * `CapsuleSegmentButtonV2` takes its styling as individual `@Param`s rather than
 * an options object, so this maps the page's already-resolved colours onto the
 * one place they are spelled.
 */
function capsuleItems(labels: Resource[]): SegmentButtonV2Items {
	const items: SegmentButtonV2ItemOptions[] = [];
	for (const label of labels) {
		items.push({ text: label });
	}
	return new SegmentButtonV2Items(items);
}

interface SettingRow {
	key: string;
	label: ResourceStr;
	value: ResourceStr;
}

/**
 * Section title token for `SubHeader`.
 *
 * `SubHeader` styles its own title from the system token; MusePi's section
 * headers are one step quieter than a card title, so the modifier carries the
 * scheme's secondary ink. A fresh instance is created per build (see
 * `MuseSettings.sectionTitleModifier`) so a theme flip is picked up instead of
 * freezing the colour the page booted with.
 */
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
 * Native settings.
 *
 * This replaces the WebView's settings tab on HarmonyOS: the old page was a web
 * document — it inherited web spacing, its controls were 40px HTML buttons, and
 * half of it was gated behind a live connection even though theme, language and
 * material are purely local.
 *
 * Structure follows the shell's own navigation: a hub with rows that carry their
 * current value on the right, and one sub-page per decision. The preference
 * values are local here — the shell persists them (PrefsStore) and mirrors them
 * into the page through `__musepiPref` — while the stack level is owned by the
 * shell, because the back key that walks it is a page lifecycle callback.
 */
@ComponentV2
export struct MuseSettings {
	/** Whether the overlay is up. Read-only here: closing is `onClose`, because
	 *  the state lives in the shell page (it also drives the back key). */
	@Param open: boolean = false;
	/** Resolved scheme, so the overlay matches the page behind it. */
	@Param themeDark: boolean = true;
	/** System insets in vp: the overlay is a page, so it pads rather than
	 *  painting under the status bar. */
	@Param insetTop: number = 0;
	/** Bottom strip owned by the floating bar: gesture inset + pill block.
	 *  The page background paints through it (no second band of the shell's
	 *  own colour), while content scrolls no further than its top edge —
	 *  the pill floats over the page, exactly like it floats over the WebView. */
	@Param bottomReserve: number = 0;
	/** Left gutter owned by the wide-window sidebar. Zero on phones: settings is
	 *  a full page there, and a page docked beside the sidebar otherwise. */
	@Param insetLeft: number = 0;
	/** Right-edge width (vp) occupied by the floating PC 3-button cluster when
	 *  the system titlebar decor is hidden. */
	@Param titleButtonsReserve: number = 0;
	/** `{ theme, brand, mono, ocean, jade }` → hex, pushed by the page. */
	@Param palette: string = '{}';
	/** True when the content column is wide enough for list + detail side by
	 *  side (the shell decides; a phone always drills in instead). */
	@Param wide: boolean = false;
	/** Persist + mirror one preference into the page. */
	@Event onPref: (key: string, value: string) => void = () => {};
	/**
	 * A custom accent colour chosen in the picker.
	 *
	 * A preset is one id, so `onPref('accent', id)` carries everything. A custom
	 * colour is an id PLUS the hex, and the page derives the whole family from
	 * that hex in OKLCH — the same derivation the web client runs — so the shell
	 * hands over the colour instead of pretending it can compute the family.
	 */
	@Event onCustomAccent: (hex: string) => void = () => {};
	/** Open the page's own session switcher (the list lives there). */
	@Event onOpenSessions: () => void = () => {};
	/** Close settings and switch the page to its connect destination. */
	@Event onGoConnect: () => void = () => {};
	/** Reload the WebView after its stored credentials were wiped. */
	@Event onClearWebData: () => void = () => {};
	/** Drop the live session and land back on the connect destination. The
	 *  page owns the socket, so this closes settings and lets the shell tell
	 *  it to leave — the native side cannot unsubscribe on its own. */
	@Event onLeaveSession: () => void = () => {};
	/** Publish a sample notification, so the switches above can be checked
	 *  against the real system rather than trusted. */
	@Event onTestNotify: () => void = () => {};
	/** One-click direct connect to a detected local Linux loopback daemon. */
	@Event onConnectLocalLinux: (wsUrl: string, port: number) => void = () => {};
	/** Number of sessions the page currently has, for the computers row. */
	@Param sessionCount: number = 0;
	/**
	 * Label of the computer this session is connected to, empty when nothing is
	 * live.
	 *
	 * A connection page that lists "open sessions / connect another computer"
	 * but never names the machine it is attached to answers the least
	 * interesting half of the question. The shell resolves it from the active
	 * session's host row.
	 */
	@Param currentHostLabel: string = '';
	/** Which page of the stack is showing: `hub` or one of the sub-pages.
	 *  Owned by the shell page: the hardware back key is handled there, and it
	 *  has to walk the same stack (section → hub → closed) this page slides.
	 *  Read-only here for the same reason — moving is `onNavigate`. */
	@Param page: string = 'hub';
	/** The stack moved (a section opened, or the docked page picked its first
	 *  one). The shell owns `page` because the back key walks the same stack. */
	@Event onNavigate: (page: string) => void = () => {};
	/** Close the overlay. Same ownership split as `page`. */
	@Event onClose: () => void = () => {};
	@Local theme: string = 'system';
	@Local accent: string = 'theme';
	/** The custom accent's hex. Kept beside `accent` because `accent` only says
	 *  WHICH axis is active; this is the colour that axis renders. */
	@Local customAccent: string = '#D9A441';
	@Local fontScale: string = '15';
	@Local locale: string = 'zh-CN';
	@Local material: string = '0';
	@Local version: string = '';
	/** The system's grant, not a stored flag: see `setNotificationsOn`. */
	@Local notificationsOn: boolean = false;
	@Local notifyOnFinish: boolean = true;
	@Local notifyDnd: boolean = false;
	@Local voiceStyle: string = 'default';
	@Local voiceLocale: string = 'system';
	/** Cache footprint in bytes; -1 until the first measurement lands. */
	@Local cacheBytes: number = -1;
	/** True while the footprint walk / origin query is running. */
	@Local measuring: boolean = false;
	/** Entries the current cache walk has visited (see WALK_LIMIT). */
	private walked: number = 0;
	/** Wide-mode level-one list width (0 = the 320vp default). Persisted like
	 *  the session column, so a user who widens the list keeps it. */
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
	private localProbeGen: number = 0;
	/** Localized "selected" hint, resolved once: `accessibilityDescription` has
	 *  separate string/Resource overloads, so a `Resource | ''` ternary matches
	 *  neither. */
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
		this.fontScale = PrefsStore.get('fontScale', '15');
		this.locale = PrefsStore.get('locale', 'zh-CN');
		this.material = PrefsStore.get('tabBarMaterial', '0');
		this.notificationsOn = this.readNotificationsOn();
		this.notifyOnFinish = PrefsStore.get('notifyOnFinish', '1') !== '0';
		this.notifyDnd = PrefsStore.get('notifyDnd', '0') === '1';
		this.voiceStyle = PrefsStore.get('voiceStyle', 'default');
		this.voiceLocale = PrefsStore.get('voiceLocale', 'system');
		this.localSavedPort = readSavedLocalLinuxPort();
		this.localPortDraft = this.localSavedPort !== null ? `${this.localSavedPort}` : '';
		this.refreshFootprint();
		void this.runLocalProbe();
		// A docked page opens on its first section unless a specific section
		// (e.g. 'workbench') was already requested before opening.
		if (this.wide && this.page === 'hub') {
			this.onNavigate('appearance');
		}
		this.paneW = Number(PrefsStore.get('settingsPaneWidth', '0')) || 0;
		try {
			this.version = bundleManager.getBundleInfoForSelfSync(0).versionName;
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'version unavailable: %{public}s', JSON.stringify(e));
		}
	}

	/** Resizing a narrow window across the 600vp tablet/PC threshold promotes
	 *  the hub straight to the first section so the split detail pane never
	 *  falls through to an unrelated page. */
	@Monitor('wide')
	onWideChanged(): void {
		if (this.wide && this.page === 'hub') {
			this.onNavigate('appearance');
		}
	}

	private commit(key: string, value: string): void {
		PrefsStore.set(key, value);
		this.onPref(key, value);
	}

	/** Navigate the stack with the slide the rest of the system uses. */
	private goTo(target: string): void {
		if (this.wide) {
			this.onNavigate(target);
		} else {
			animateSettingsPush(this.getUIContext(), () => {
				this.onNavigate(target);
			});
		}
		// The footprint is a measurement, not a stored value: re-take it every
		// time the section is entered instead of showing what it was at boot.
		if (target === 'storage') {
			this.refreshFootprint();
		}
		if (target === 'workbench') {
			void this.runLocalProbe();
		}
	}

	/* ---- local Linux runtime (127.0.0.1) -------------------------------- */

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

	private copyBootstrapCommand(): void {
		const cmd = buildLocalLinuxBootstrapCommand(this.localDistro, this.localActivePort());
		try {
			const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, cmd);
			pasteboard.getSystemPasteboard().setDataSync(data);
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

	/**
	 * Apply a choice, then persist it.
	 *
	 * `apply()` runs FIRST and synchronously. It used to be handed to
	 * `animateTo`, which looked right — the surfaces that read the value would
	 * cross-fade — but a V2 `@Local` write inside an `animateTo` closure does
	 * not land: the control's own `selectedIndex` kept the old value, so the
	 * highlight stayed on the previous stop while the page repainted from the
	 * preference the commit had just broadcast. The visible flip was real; the
	 * control just never agreed with it, so the next tap looked dead.
	 *
	 * The animation was never the requirement — a theme is a page-level
	 * repaint, not an animatable property — so correctness wins over the fade.
	 */
	private pick(key: string, value: string, apply: () => void): void {
		apply();
		this.commit(key, value);
	}

	/* ---- palette -------------------------------------------------------- */

	private swatches(): AccentSwatch[] {
		let map: Record<string, string> = {};
		try {
			map = JSON.parse(this.palette) as Record<string, string>;
		} catch (e) {
			map = {};
		}
		const pick = (id: string, fallback: string): string => {
			const value = map[id];
			return typeof value === 'string' && value.startsWith('#') ? value : fallback;
		};
		return [
			{ id: 'theme', hex: pick('theme', this.themeDark ? '#D9A441' : '#8A6A1F'), label: $r('app.string.accent_theme') },
			{ id: 'brand', hex: pick('brand', '#D9A441'), label: $r('app.string.accent_brand') },
			{ id: 'mono', hex: pick('mono', '#A6A6A6'), label: $r('app.string.accent_mono') },
			{ id: 'ocean', hex: pick('ocean', '#3E7BFA'), label: $r('app.string.accent_ocean') },
			{ id: 'jade', hex: pick('jade', '#2FA36B'), label: $r('app.string.accent_jade') },
		];
	}

	/** Ink that stays readable on an arbitrary swatch (the check mark). */
	private inkOn(hex: string): string {
		return inkOn(hex);
	}

	/* ---- colour + type tokens ------------------------------------------- */

	private apiLevel(): number {
		return deviceInfo.sdkApiVersion;
	}

	private textPrimary(): ResourceColor {
		return this.themeDark ? '#F2F1F3' : '#1B1A1D';
	}

	private textSecondary(): ResourceColor {
		return this.themeDark ? '#9C9AA1' : '#6E6B73';
	}

	private cardBg(): ResourceColor {
		return this.themeDark ? '#17181C' : '#FFFFFF';
	}

	private pageBg(): ResourceColor {
		return this.themeDark ? '#0E0F12' : '#F6F4F1';
	}

	/**
	 * Vertical gradient stops for the page background: a barely-there fall
	 * towards the bottom edge. The floating bar's immersive material samples
	 * whatever is behind the pill — a flat colour reads as an opaque slab, a
	 * gradient gives the glass depth and lets the light-sense actually show.
	 */
	private pageBgGradient(): Array<[ResourceColor, number]> {
		const stops: Array<[ResourceColor, number]> = [];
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
		return this.themeDark ? '#26FFFFFF' : '#14000000';
	}

	/**
	 * Per-destination tile colour, the way the desktop client distinguishes
	 * sections at a glance: a filled circle in a hue that belongs to the entry,
	 * not a tint of the single accent. Hues are fixed rather than derived so a
	 * user-chosen accent colour cannot turn two sections into the same shade.
	 */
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

	/** Locale-agnostic system vector symbol for each settings destination. */
	private tileSymbol(target: string): Resource {
		switch (target) {
			case 'appearance':
				return $r('sys.symbol.paintbrush_fill');
			case 'material':
			case 'tabbar':
				return $r('sys.symbol.sun_max_fill');
			case 'language':
				return $r('sys.symbol.compass_circle');
			case 'notifications':
				return $r('sys.symbol.bell_fill');
			case 'voice':
				return $r('sys.symbol.mic_fill');
			case 'workbench':
				return $r('sys.symbol.pc');
			case 'computers':
				return $r('sys.symbol.desktop');
			case 'storage':
				return $r('sys.symbol.archivebox');
			case 'diagnostics':
				return $r('sys.symbol.gauge_with_dots_needle_33percent');
			case 'about':
				return $r('sys.symbol.info_circle_fill');
			default:
				return $r('sys.symbol.gearshape_fill');
		}
	}

	/** Safe ColorMetrics conversion for V2 segmented buttons. */
	private colorMetric(color: ResourceColor): ColorMetrics {
		try {
			return ColorMetrics.resourceColor(color);
		} catch (e) {
			return ColorMetrics.rgba(128, 128, 128);
		}
	}

	/** Accent at low alpha for tinted surfaces (`#AARRGGBB`). */
	private tint(alpha: number): string {
		const rgb = this.accentColor().replace('#', '');
		const value = Math.round(Math.min(1, Math.max(0, alpha)) * 255);
		return `#${value.toString(16).padStart(2, '0')}${rgb}`;
	}

	/** The app-wide immersive surface: same ladder as the tab-bar material, so
	 *  the preference that says "richer to the left, lighter on battery to the
	 *  right" governs every card, not just the bar. API 26 gates it: below the
	 *  floor these return undefined and the call sites fall back to their
	 *  existing colours. */
	private surfaceMaterial(): SystemUiMaterial | undefined {
		if (deviceInfo.sdkApiVersion < 26) {
			return undefined;
		}
		// Four distinct rungs. The first two used to share THICK, so the first
		// half of the slider moved nothing — which reads as the control being
		// broken rather than as a taste choice.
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
			// No `materialColor`: it tints the material layer, and the layer is
			// translucent by design — a white card came out washed into the page
			// because the tint is mixed under the blur, not painted as a panel.
			// The card keeps its own opaque `backgroundColor` instead (see
			// `cardSurface`), and the material supplies the light and the press
			// behaviour on top of it. `applyShadow` stays: that shadow is what
			// lifts the panel off the page.
			// 交互形变 + 光感反馈: the platform's own press response — the
			// surface deforms under the finger and a light travels with the
			// touch. Both were off, which is exactly why the cards read as flat
			// rectangles painted with a blur instead of system material.
			interactive: true,
			lightEffect: {},
			applyShadow: true,
			colorInvert: false,
		});
	}

	/** Elevated, tinted material for the selected segment / primary control:
	 *  accent-tinted glass with the finger light, not a flat fill. */
	private accentMaterial(): SystemUiMaterial | undefined {
		if (deviceInfo.sdkApiVersion < 26) {
			return undefined;
		}
		return new uiMaterial.ImmersiveMaterial({
			style: uiMaterial.ImmersiveStyle.REGULAR,
			materialColor: this.tintHex(this.accentColor(), 0.18),
			interactive: true,
			applyShadow: true,
			colorInvert: false,
			lightEffect: { color: this.accentColor() },
		});
	}

	/** `#RRGGBB` with a leading alpha byte, for `materialColor`. */
	private tintHex(hex: string, alpha: number): string {
		const a = Math.round(Math.min(1, Math.max(0, alpha)) * 255).toString(16).padStart(2, '0');
		return `#${a}${hex.replace('#', '')}`;
	}

	private accentColor(): string {
		// A custom accent is not in the preset list, so it has to be answered
		// before the lookup: everything tinted by the accent reads this method.
		if (this.accent === 'custom') {
			return this.customAccent;
		}
		const wanted = this.swatches().find((item: AccentSwatch) => item.id === this.accent);
		return wanted !== undefined ? wanted.hex : (this.themeDark ? '#D9A441' : '#8A6A1F');
	}

	/** Destructive action ink: red enough to read as irreversible in both
	 *  schemes, lightened in dark mode so it keeps contrast on the card. */
	private dangerColor(): ResourceColor {
		return this.themeDark ? '#FF8A7A' : '#C0392B';
	}

	/* ---- notifications -------------------------------------------------- */

	/** Ability context for the system notification dialog. Null in preview,
	 *  where the page is built without an ability behind it. */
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

	/**
	 * The master switch.
	 *
	 * It reflects the SYSTEM grant, not a stored flag: a local boolean that
	 * disagreed with the permission would let the user "enable" something the
	 * system still blocks, and the mismatch would only surface when a
	 * notification silently failed to post. Turning it on asks the system;
	 * turning it off opens the system page, because an app cannot revoke its own
	 * grant. Either way the switch is re-read from the system afterwards.
	 */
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
		// Resolves immediately when the grant already exists.
		notificationManager.requestEnableNotification(ctx)
			.then(() => this.syncNotificationsOn())
			.catch((e: BusinessError) => {
				// 1600004 (denied earlier) and every other failure land here: once
				// the request dialog has been refused it cannot be shown again, so
				// the system page is the route left.
				this.syncNotificationsOn();
				this.openNotificationSettings(ctx);
			});
	}

	private openNotificationSettings(ctx: common.UIAbilityContext): void {
		if (this.apiLevel() < 13) {
			// The notification page arrived in API 13; below it the grant can only
			// be changed by the user opening system Settings themselves.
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

	/** Bytes under one directory, capped by WALK_LIMIT. */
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
				// A cache entry evicted mid-walk is not an error.
			}
		}
		return total;
	}

	/**
	 * Footprint of everything this page can clear.
	 *
	 * Two stores hold it: ArkWeb's web storage and the app cache dir. WebStorage
	 * has no total-size getter — it reports usage per origin — so the figure is
	 * the directory walk plus the summed origin usage. Both are measurements;
	 * when web storage is not queryable yet the directory figure still stands.
	 */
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
				// The directory figure is already a measurement of what the page
				// can clear; a failed origin query only drops the web-storage part.
				this.measuring = false;
				hilog.warn(DOMAIN, TAG, 'web storage usage unavailable: %{public}s', JSON.stringify(e));
			});
	}

	/** Immersive material for system dialogs — see Index.dialogMaterial:
	 *  the app-level switch defaults dialogs to ULTRA_THICK, and stating it
	 *  per call keeps them immersive independent of that switch. */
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
				action: () => {
				},
			},
			secondaryButton: {
				value: $r('app.string.storage_clear_confirm'),
				action: () => this.clearLocalData(),
			},
		});
	}

	/**
	 * One destructive action over three stores: ArkWeb's local storage, its
	 * cookies, and the app cache dir.
	 *
	 * The page is reloaded afterwards, not just re-rendered: the live document
	 * still holds the credentials that were just deleted, so leaving it running
	 * would show a connected UI over an empty store.
	 */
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
			// A toast is a confirmation, not the result: the wipe already happened.
			hilog.warn(DOMAIN, TAG, 'clear toast failed: %{public}s', JSON.stringify(e));
		}
		this.refreshFootprint();
	}

	/** Recursive delete: `rmdirSync` refuses a non-empty directory. */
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
			// Already gone, or held open by ArkWeb — the leftover is reported by
			// the next measurement rather than hidden.
		}
	}

	/* ---- builders ------------------------------------------------------- */

	/**
	 * The wide-window title: a plain row over the level-one list column.
	 *
	 * Narrow windows use the official `HdsNavigation` bar instead (see
	 * `titleBarConfig`), because only that container can link a title bar to a
	 * scrolling content area. A two-column layout has no single scroller to
	 * link, so it keeps the static row.
	 */
	@Builder
	header() {
		Row() {
			Text(this.page === 'hub' || this.wide ? $r('app.string.tab_settings') : this.pageTitle())
				.fontSize(this.page === 'hub' || this.wide ? 28 : 20)
				.fontWeight(FontWeight.Bold)
				.fontColor(this.textPrimary())
				.layoutWeight(1)
		}
		.width('100%')
		.height(64)
		.padding({ left: 16, right: 16 })
		.alignItems(VerticalAlign.Center)
	}

	/**
	 * The official immersive title bar.
	 *
	 * The system owns the scroll link. `IMMERSIVE_GRADIENT_BLUR` is the
	 * platform's immersive solution — the blur grows spatially instead of
	 * switching on — and `systemMaterialEffect` lets the bar take the real
	 * light-sense material rather than a painted approximation. Driving it by
	 * hand needed a scroll state, a threshold and an animation curve, and still
	 * could not match the system's spatial gradient.
	 *
	 * The options are passed inline rather than returned from a helper: the
	 * option interfaces are re-exported by `@kit.UIDesignKit` but their
	 * declarations are absent from this SDK, so no type name is available to
	 * write on a return value.
	 */
	@Builder
	titleBar() {
		HdsNavigation() {
			// One directional motion: pushing a sub-page slides it in from the
			// trailing edge. Without it the native page snapped between levels
			// while the WebView behind kept animating, which read as two apps.
			if (this.page === 'hub') {
				this.hubPage()
			} else {
				this.detailBody()
			}
		}
		// No `hideNavBar(true)`: the docs are explicit that it hides the nav
		// bar "including the title bar, the content area and the toolbar" — which
		// is why the page came up blank. The content area is what renders the
		// page here.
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
				// At rest the bar is the page: no plate, no line. The gradient
				// material appears only when content passes beneath.
				originalStyle: {
					backgroundStyle: {
						backgroundColor: Color.Transparent,
						blurRadius: 0,
					},
					// Title ink set explicitly. The documented default for an
					// immersive bar is `font_on_primary` — white — which is
					// invisible over a light page: the title was rendering, just
					// in the wrong colour.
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
				// Light-sense without naming a tier: the enum members for a
				// specific weight are not declared in this SDK, and the
				// documented default (adaptive) is the recommended choice — the
				// system picks the tier the device can carry.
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
		// Fill the page. `layoutWeight(1)` gave it no height: the navigation was
		// the only child of its Column, so there was no sibling to share space
		// with and the bar collapsed to nothing — the title simply was not there.
		.height('100%')
	}

	/** The title bar owns its own scroll link (`scrollEffectOpts`), so the page
	 *  no longer tracks scroll depth or drives a fade by hand. */
	private pageTitle(): Resource {
		if (this.page === 'appearance') {
			return $r('app.string.settings_appearance');
		}
		if (this.page === 'language') {
			return $r('app.string.settings_language');
		}
		if (this.page === 'notifications') {
			return $r('app.string.settings_notifications');
		}
		if (this.page === 'voice') {
			return $r('app.string.settings_voice');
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
		return $r('app.string.settings_material');
	}

	@Builder
	section(title: ResourceStr) {
		SubHeader({
			primaryTitle: title,
			primaryTitleModifier: this.sectionTitleModifier(),
			contentPadding: { start: LengthMetrics.vp(4), end: LengthMetrics.vp(0) },
		})
	}

	/** Secondary ink for a section header, rebound on every build (see
	 *  `SectionTitleModifier`). */
	private sectionTitleModifier(): SectionTitleModifier {
		const modifier = new SectionTitleModifier();
		modifier.ink = this.textSecondary();
		modifier.titleSize = this.fs(13);
		return modifier;
	}

	/** Row text follows the interface font step — the same source the shell's
	 *  native surfaces read (`font-scale.ets`), so the settings rows and the
	 *  preview agree. The page titles stay at their design size: they are
	 *  hierarchy, not row text. */
	private fs(base: number): number {
		return scaledFontSize(base, fontScaleStepOf(this.fontScale));
	}

	/**
	 * A row that opens a section: semantic rounded-square symbol badge,
	 * label + subtitle, current value, and trailing chevron on narrow screens.
	 * In wide 2-column split mode (`this.wide`) the active section wears a
	 * subtle accent-tinted rounded plate and omits the drill-in chevron.
	 */
	@Builder
	navRow(_tile: string, label: Resource, subtitle: ResourceStr, value: ResourceStr, target: string) {
		HdsListItem({
			customItemBuilder: () => {
				this.navRowContent(label, subtitle, value, target)
			},
		})
	}

	@Builder
	navRowContent(label: Resource, subtitle: ResourceStr, value: ResourceStr, target: string) {
		Row() {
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
			.margin({ right: 12 })

			Column({ space: 2 }) {
				Text(label)
					.fontSize(this.fs(16))
					.fontWeight(this.wide && this.page === target ? FontWeight.Bold : FontWeight.Medium)
					.fontColor(this.wide && this.page === target ? this.accentColor() : this.textPrimary())
					.maxLines(1)
				Text(subtitle)
					.fontSize(this.fs(12))
					.fontColor(this.textSecondary())
					.maxLines(1)
					.textOverflow({ overflow: TextOverflow.Ellipsis })
			}
			.alignItems(HorizontalAlign.Start)
			.layoutWeight(1)

			if (value !== '') {
				Text(value)
					.fontSize(this.fs(13))
					.fontColor(this.wide && this.page === target ? this.accentColor() : this.textSecondary())
					.maxLines(1)
					.textOverflow({ overflow: TextOverflow.Ellipsis })
					.margin({ right: this.wide ? 0 : 8 })
			}
			if (!this.wide) {
				SymbolGlyph($r('sys.symbol.chevron_right'))
					.fontSize(this.fs(16))
					.fontColor([this.textSecondary()])
			}
		}
		.width('100%')
		.height(this.wide ? 62 : 70)
		.padding({ left: 14, right: 14 })
		.borderRadius(this.wide ? 14 : 0)
		.alignItems(VerticalAlign.Center)
		.backgroundColor(this.wide
			? (this.page === target ? this.tint(this.themeDark ? 0.20 : 0.14) : Color.Transparent)
			: this.cardBg())
		.hoverEffect(HoverEffect.Highlight)
		.accessibilityDescription(this.wide && this.page === target ? this.selectedLabel : '')
		.onClick(() => this.goTo(target))
	}

	/**
	 * The Code Workbench row, resolving live loopback probe state INSIDE the
	 * builder so `@Local localProbing` / `localResult` updates re-render the
	 * trailing status badge immediately without staying frozen on "Probing…".
	 */
	@Builder
	workbenchNavRow(target: string) {
		HdsListItem({
			customItemBuilder: () => {
				this.workbenchRowContent(target)
			},
		})
	}

	@Builder
	workbenchRowContent(target: string) {
		Row() {
			Row() {
				SymbolGlyph(this.tileSymbol('workbench'))
					.fontSize(this.fs(18))
					.fontColor([Color.White])
			}
			.width(36)
			.height(36)
			.borderRadius(10)
			.backgroundColor(this.tileColor('workbench'))
			.justifyContent(FlexAlign.Center)
			.alignItems(VerticalAlign.Center)
			.margin({ right: 12 })

			Column({ space: 2 }) {
				Text($r('app.string.settings_workbench'))
					.fontSize(this.fs(16))
					.fontWeight(this.wide && this.page === target ? FontWeight.Bold : FontWeight.Medium)
					.fontColor(this.wide && this.page === target ? this.accentColor() : this.textPrimary())
					.maxLines(1)
				Text($r('app.string.settings_workbench_sub'))
					.fontSize(this.fs(12))
					.fontColor(this.textSecondary())
					.maxLines(1)
					.textOverflow({ overflow: TextOverflow.Ellipsis })
			}
			.alignItems(HorizontalAlign.Start)
			.layoutWeight(1)

			Text(this.workbenchValue())
				.fontSize(this.fs(12.5))
				.fontColor(this.localIsRunning()
					? '#10B981'
					: (this.wide && this.page === target ? this.accentColor() : this.textSecondary()))
				.maxLines(1)
				.margin({ right: this.wide ? 0 : 8 })
			if (!this.wide) {
				SymbolGlyph($r('sys.symbol.chevron_right'))
					.fontSize(this.fs(16))
					.fontColor([this.textSecondary()])
			}
		}
		.width('100%')
		.height(this.wide ? 62 : 70)
		.padding({ left: 14, right: 14 })
		.borderRadius(this.wide ? 14 : 0)
		.alignItems(VerticalAlign.Center)
		.backgroundColor(this.wide
			? (this.page === target ? this.tint(this.themeDark ? 0.20 : 0.14) : Color.Transparent)
			: this.cardBg())
		.hoverEffect(HoverEffect.Highlight)
		.accessibilityDescription(this.wide && this.page === target ? this.selectedLabel : '')
		.onClick(() => this.goTo(target))
	}

	/**
	 * The material row, with its value resolved INSIDE the builder so changes
	 * to `@Local material` immediately re-render the summary label.
	 */
	@Builder
	materialNavRow(target: string) {
		HdsListItem({
			customItemBuilder: () => {
				this.materialRowContent(target)
			},
		})
	}

	@Builder
	materialRowContent(target: string) {
		Row() {
			Row() {
				SymbolGlyph(this.tileSymbol('material'))
					.fontSize(this.fs(18))
					.fontColor([Color.White])
			}
			.width(36)
			.height(36)
			.borderRadius(10)
			.backgroundColor(this.tileColor('material'))
			.justifyContent(FlexAlign.Center)
			.alignItems(VerticalAlign.Center)
			.margin({ right: 12 })

			Column({ space: 2 }) {
				Text($r('app.string.settings_material'))
					.fontSize(this.fs(16))
					.fontWeight(this.wide && this.page === target ? FontWeight.Bold : FontWeight.Medium)
					.fontColor(this.wide && this.page === target ? this.accentColor() : this.textPrimary())
					.maxLines(1)
				Text($r('app.string.settings_material_sub'))
					.fontSize(this.fs(12))
					.fontColor(this.textSecondary())
					.maxLines(1)
					.textOverflow({ overflow: TextOverflow.Ellipsis })
			}
			.alignItems(HorizontalAlign.Start)
			.layoutWeight(1)

			Text(this.materialLabel())
				.fontSize(this.fs(13))
				.fontColor(this.wide && this.page === target ? this.accentColor() : this.textSecondary())
				.maxLines(1)
				.margin({ right: this.wide ? 0 : 8 })
			if (!this.wide) {
				SymbolGlyph($r('sys.symbol.chevron_right'))
					.fontSize(this.fs(16))
					.fontColor([this.textSecondary()])
			}
		}
		.width('100%')
		.height(this.wide ? 62 : 70)
		.padding({ left: 14, right: 14 })
		.borderRadius(this.wide ? 14 : 0)
		.alignItems(VerticalAlign.Center)
		.backgroundColor(this.wide
			? (this.page === target ? this.tint(this.themeDark ? 0.20 : 0.14) : Color.Transparent)
			: this.cardBg())
		.hoverEffect(HoverEffect.Highlight)
		.accessibilityDescription(this.wide && this.page === target ? this.selectedLabel : '')
		.onClick(() => this.goTo(target))
	}

	/**
	 * The material name for a stored index, read at call time.
	 *
	 * Same ladder as `materialValue()`: the stored value IS the shell's
	 * `ImmersiveStyle` index (0 精美, 1 均衡, 2 轻柔, 3 极薄).
	 */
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

	/**
	 * A row that only reports a value (version, system).
	 *
	 * The system's own list card, as everywhere else in settings: it brings the
	 * press/hover/focus states, the theme surface and the row geometry, none of
	 * which a hand-built Column can reproduce in any state but the resting one.
	 * `last` is gone — HdsListItemCard draws its own separators between cards,
	 * and a caller-supplied hairline would double them.
	 */
	@Builder
	infoRow(label: ResourceStr, value: string) {
		HdsListItemCard({
			cardId: `info-${label}-${value}`,
			textItem: {
				primaryText: { text: label },
			},
			suffixItem: new SuffixText({ text: value }),
		})
	}


	/**
	 * A row that destroys something.
	 *
	 * Same official card as every other row, with the label in the danger ink.
	 */
	@Builder
	dangerRow(label: Resource, hint: ResourceStr) {
		HdsListItemCard({
			cardId: 'storage-clear',
			textItem: {
				primaryText: { text: label },
				secondaryText: { text: hint },
			},
			suffixItem: new SuffixArrow(),
			onClick: (): void => this.confirmClear(),
		})
	}


	/**
	 * One capsule control wired to a preference.
	 *
	 * `values` is the persisted spelling of each stop and `labels` is what the
	 * stop shows; `current` is the stored value, so a value that is not in the
	 * list selects nothing instead of silently picking stop 0.
	 */
	/**
	 * The stored value behind a preference key, read at BUILD time.
	 *
	 * This is not `PrefsStore.get`: that is a plain read and would not be
	 * tracked. It reads the component's own `@Local`s, which are the reactive
	 * copy the page keeps, so a change re-renders whoever reads it.
	 */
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
		if (key === 'localDistro') {
			return this.localDistro;
		}
		return '';
	}

	@Builder
	stops(key: string, values: string[], labels: Resource[], apply: (next: string) => void) {
		// The selected stop is read from `this.prefValue(key)` INSIDE this body,
		// never passed in as an argument.
		//
		// A `@Builder` that receives a state value by argument is not re-executed
		// when that value changes — the argument is captured once. The theme did
		// flip (the page repaints from the preference broadcast), but the
		// highlight stayed on the old stop, so the control looked dead and the
		// next tap target was wrong. Reading the `@Local` in the builder body is
		// what puts the read inside the tracked render scope.
		CapsuleSegmentButtonV2({
			items: capsuleItems(labels),
			selectedIndex: values.indexOf(this.prefValue(key)),
			onItemClicked: (index: number) => {
				const next = values[index];
				if (next === undefined || next === this.prefValue(key)) {
					return;
				}
				this.pick(key, next, () => {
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

	/** Card title (+ optional hint) above a control. The control is built at the
	 *  call site: a `@Builder` cannot take a component lambda, so the shared
	 *  part is the surface and the type, not the body. */
	@Builder
	cardHead(title: ResourceStr, hint: ResourceStr, showTitle: boolean) {
		Column({ space: 4 }) {
			if (showTitle) {
				Text(title)
					.fontSize(this.fs(16))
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
				.width(44)
				.height(44)
				.borderRadius(22)
				.hoverEffect(HoverEffect.Scale)
				.accessibilityText(item.label)
				.accessibilityDescription(this.accent === item.id ? this.selectedLabel : '')
				.stateStyles({
					pressed: { .scale({ x: 0.9, y: 0.9 }) },
				})
				.onClick(() => this.pick('accent', item.id, () => {
					this.accent = item.id;
				}))
				.border(this.accent === item.id
					? { width: 2, color: this.textPrimary() }
					: { width: 2, color: Color.Transparent })
			}, (item: AccentSwatch) => item.id)

			// The custom swatch is the OFFICIAL picker, not a button of my own
			// that opens one: `HdsColorPicker` renders as exactly this — a
			// circular colour button that opens the system colour dialog (grid /
			// spectrum / sliders / opacity / hex / favourites). Wrapping it in a
			// centred 44×44 Stack keeps its 30vp circle optically aligned with
			// the preset swatches instead of top-left aligned inside the slot.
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
			.width(44)
			.height(44)
			.alignContent(Alignment.Center)
		}
		.width('100%')
		.alignItems(VerticalAlign.Center)
	}

	/** Stored favourites, parsed defensively: a corrupt record must not keep
	 *  the picker from opening. */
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

	/**
	 * Commit a custom accent.
	 *
	 * Two records, because the page needs both: `accent = custom` says which
	 * axis is active, `accentCustom` is the colour that axis renders. The page
	 * is handed the hex and derives the family itself (OKLCH, one colour →
	 * `--accent`, `--accent-hover`, `--accent-fg`…), so the shell never guesses
	 * a contrast it cannot compute.
	 */
	private applyCustomAccent(hex: string): void {
		// The system dialog reports ArkUI's `#AARRGGBB`, not `#RRGGBB` — the
		// opacity slider is part of the same value. Reading the FIRST six digits
		// took the alpha and red channels and turned every pick into a shade of
		// the alpha byte: picking red `#FFFA5053` applied `#FFFF50`, a yellow.
		// The colour is the last six digits, and the accent family is derived at
		// full opacity (the page has no translucent-accent token to apply it to).
		const match = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(hex);
		if (!match) {
			return;
		}
		const digits = match[1]!;
		const normalized = `#${(digits.length === 8 ? digits.slice(2) : digits).toUpperCase()}`;
		this.getUIContext().animateTo({ duration: 200, curve: Curve.FastOutSlowIn }, () => {
			this.accent = 'custom';
			this.customAccent = normalized;
		});
		PrefsStore.set('accent', 'custom');
		PrefsStore.set('accentCustom', normalized);
		// One call, not two: the page's `applyCustomAccent` records the colour
		// AND moves the accent axis to `custom` in one veiled swap, so pushing
		// `accent` separately would run the transition twice and briefly show
		// the new colour on the old preset.
		this.onCustomAccent(normalized);
	}

	/**
	 * A live preview of the current theme / accent / text size.
	 *
	 * The three controls below only mean something in combination, and a chip
	 * preview shows the result directly instead of asking the reader to imagine
	 * "follow system + medium + 15". Every colour comes from the same helpers
	 * the rest of the page uses, so the preview cannot drift from the real
	 * surface.
	 *
	 * The text scales with the chosen step: that is the one setting a still
	 * preview would otherwise hide.
	 */
	@Builder
	appearancePreview() {
		Column({ space: 10 }) {
			Row({ space: 8 }) {
				Row() {
					Text('M')
						.fontSize(this.previewFontSize() - 2)
						.fontWeight(FontWeight.Bold)
						.fontColor(Color.White)
				}
				.width(28)
				.height(28)
				.borderRadius(14)
				.backgroundColor(this.accentColor())
				.justifyContent(FlexAlign.Center)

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
					.fontColor(Color.White)
					.maxLines(2)
					.textOverflow({ overflow: TextOverflow.Ellipsis })
					.padding({ left: 10, right: 10, top: 6, bottom: 6 })
					.borderRadius(12)
					.backgroundColor(this.accentColor())
			}
			.width('100%')
			.justifyContent(FlexAlign.End)
		}
		.width('100%')
		.padding(14)
		.borderRadius(22)
		.clip(true)
		.backgroundColor(this.cardBg())
		.systemMaterial(this.surfaceMaterial())
	}

	/** The preview's type size for the chosen step. The page's own stops are
	 *  13 / 15 / 17, so the preview mirrors them rather than inventing a scale. */
	private previewFontSize(): number {
		const step = Number(this.fontScale);
		return step > 0 ? step : 15;
	}

	@Builder
	appearancePage() {
		Scroll() {
			Column({ space: 16 }) {
				// Preview first: the three controls below only mean something in
				// combination, and a chip preview beats reading "medium / 15 /
				// follow system" and imagining the result.
				this.appearancePreview()
				Column({ space: 12 }) {
					this.cardHead($r('app.string.theme_title'), '', true)
					this.stops('theme', ['system', 'light', 'dark'],
						[$r('app.string.theme_system'), $r('app.string.theme_light'), $r('app.string.theme_dark')],
						(next: string) => {
							this.theme = next;
						})
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())

				.systemMaterial(this.surfaceMaterial())

				Column({ space: 12 }) {
					this.cardHead($r('app.string.accent_title'), '', true)
					this.swatchRow()
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())

				.systemMaterial(this.surfaceMaterial())

				Column({ space: 12 }) {
					this.cardHead($r('app.string.font_scale_title'), '', true)
					this.stops('fontScale', ['13', '15', '17'],
						[$r('app.string.font_small'), $r('app.string.font_default'), $r('app.string.font_large')],
						(next: string) => {
							this.fontScale = next;
						})
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())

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

	/** The level-one list's current width, clamped to the content column. */
	private listW(): number {
		const fallback = 320;
		const w = this.paneW > 0 ? this.paneW : fallback;
		return Math.round(Math.min(Math.max(w, 220), 400));
	}

	/**
	 * Bottom padding for a scrolling page's own content.
	 *
	 * The root applies `bottomReserve` as container padding, but a `Scroll` child
	 * still scrolls its content to the padded edge — so the last row slid under
	 * the floating pill while every other surface in the app cleared it. The
	 * reserve therefore has to be INSIDE the scroll content, added to the page's
	 * own breathing room.
	 *
	 * `base` is the page's own bottom spacing; the result is that plus whatever
	 * the shell says the pill occupies.
	 */
	private scrollBottom(base: number): number {
		return base + Math.max(this.bottomReserve, 0);
	}

	/**
	 * Top padding for a scrolling page.
	 *
	 * The FREE navigation title is an overlay: without this the first row rides
	 * up under it. In a wide window the bar is MINI and the list column has its
	 * own static header, so the extra space is not needed there.
	 */
	private contentTop(): number {
		const base = 8;
		if (this.wide) {
			return base;
		}
		return base + TITLE_BAR_SPACE;
	}

	/**
	 * Bottom padding for a scrolling page.
	 *
	 * The floating pill hovers over the page, so the last row must be able to
	 * scroll clear of it. `bottomReserve` is the pill block the shell reports;
	 * the base keeps a little breathing room under the final card.
	 */
	private contentBottom(): number {
		return 24 + Math.max(this.bottomReserve, 0);
	}

	/** Drag the list/detail boundary; committed once on release. */
	private onPaneDrag(offsetX: number): void {
		const next = Math.round(Math.min(Math.max(this.paneDragFrom + offsetX, 220), 400));
		if (next !== this.paneW) {
			this.paneW = next;
		}
	}

	private commitPaneW(): void {
		PrefsStore.set('settingsPaneWidth', `${this.paneW}`);
	}

	/** Wide-mode level-one list: every section as a flat row, the chosen one
	 *  tinted. This is the "一级 tab" the platform settings language expects —
	 *  the grouped hub is only for the phone drill-in. */
	@Builder
	sectionList() {
		Scroll() {
			Column({ space: 4 }) {
				this.navRow('外', $r('app.string.settings_appearance'), $r('app.string.settings_appearance_sub'),
					this.themeValue(), 'appearance')
				this.navRow('语', $r('app.string.settings_language'), $r('app.string.settings_language_sub'),
					this.localeValue(), 'language')
				this.materialNavRow('tabbar')
				this.navRow('通', $r('app.string.settings_notifications'), $r('app.string.settings_notifications_sub'),
					this.notificationsValue(), 'notifications')
				this.navRow('声', $r('app.string.settings_voice'), $r('app.string.settings_voice_sub'),
					this.voiceValue(), 'voice')
				this.workbenchNavRow('workbench')
				this.navRow('电', $r('app.string.settings_computers'), $r('app.string.settings_computers_sub'),
					this.sessionsValue(), 'computers')
				this.navRow('帮', $r('app.string.settings_diagnostics'), $r('app.string.settings_copy_diagnostics'),
					'', 'diagnostics')
				this.navRow('关', $r('app.string.settings_about'), $r('app.string.settings_version'),
					this.version === '' ? '—' : `v${this.version}`, 'about')
				this.navRow('存', $r('app.string.settings_storage'), $r('app.string.settings_storage_sub'),
					this.formatBytes(this.cacheBytes), 'storage')
			}
			.width('100%')
			.padding({ left: 10, right: 10, top: this.contentTop(), bottom: this.contentBottom() })
		}
		.height('100%')
		.scrollBar(BarState.Off)
		.fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(72) })
		.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
		.align(Alignment.Top)
	}

	@Builder
	diagnosticsPage() {
		Scroll() {
			Column({ space: 16 }) {
				HdsListItemCard({
					cardId: 'diagnostics-copy',
					textItem: { primaryText: { text: $r('app.string.settings_copy_diagnostics') } },
					suffixItem: new SuffixArrow(),
					onClick: (): void => this.copyDiagnostics(),
				})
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

	@Builder
	aboutPage() {
		Scroll() {
			Column() {
				Column() {
					this.infoRow($r('app.string.settings_version'), this.version === '' ? '—' : `v${this.version}`)
					this.infoRow($r('app.string.settings_system_version'), `API ${deviceInfo.sdkApiVersion}`)
				}
				.width('100%')
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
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

	@Builder
	workbenchPage() {
		Scroll() {
			Column({ space: 16 }) {
				// Hero card: emerald terminal/PC badge + live loopback status & latency + re-probe action.
				Column({ space: 12 }) {
					Row({ space: 12 }) {
						Row() {
							SymbolGlyph($r('sys.symbol.pc'))
								.fontSize(this.fs(22))
								.fontColor([Color.White])
						}
						.width(44)
						.height(44)
						.borderRadius(12)
						.backgroundColor('#16A34A')
						.justifyContent(FlexAlign.Center)
						.alignItems(VerticalAlign.Center)

						Column({ space: 4 }) {
							Text($r('app.string.local_linux_title'))
								.fontSize(this.fs(17))
								.fontWeight(FontWeight.Bold)
								.fontColor(this.textPrimary())
								.maxLines(1)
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
										.fontSize(this.fs(12.5))
										.fontColor(this.textSecondary())
										.maxLines(1)
								} else if (this.localIsRunning()) {
									Text($r('app.string.local_linux_status_running'))
										.fontSize(this.fs(12.5))
										.fontWeight(FontWeight.Medium)
										.fontColor('#10B981')
										.maxLines(1)
									Text(`· ${this.localStatusSummary()}`)
										.fontSize(this.fs(12.5))
										.fontColor(this.textSecondary())
										.maxLines(1)
								} else {
									Text($r('app.string.local_linux_status_offline'))
										.fontSize(this.fs(12.5))
										.fontColor(this.textSecondary())
										.maxLines(1)
								}
							}
							.alignItems(VerticalAlign.Center)
						}
						.alignItems(HorizontalAlign.Start)
						.layoutWeight(1)

						Button({ type: ButtonType.Normal }) {
							Row({ space: 6 }) {
								if (this.localProbing) {
									LoadingProgress()
										.width(14)
										.height(14)
										.color(this.textPrimary())
								} else {
									SymbolGlyph($r('sys.symbol.arrow_clockwise'))
										.fontSize(this.fs(14))
										.fontColor([this.textPrimary()])
								}
								Text($r('app.string.local_linux_refresh'))
									.fontSize(this.fs(13))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.textPrimary())
							}
							.alignItems(VerticalAlign.Center)
						}
						.height(34)
						.padding({ left: 12, right: 12 })
						.borderRadius(17)
						.backgroundColor(this.themeDark ? '#24FFFFFF' : '#12000000')
						.hoverEffect(HoverEffect.Highlight)
						.enabled(!this.localProbing)
						.onClick(() => {
							void this.runLocalProbe();
						})
					}
					.width('100%')
					.alignItems(VerticalAlign.Center)

					Text($r('app.string.local_linux_hero_desc'))
						.fontSize(this.fs(13))
						.lineHeight(20)
						.fontColor(this.textSecondary())
						.width('100%')
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.localIsRunning() ? '#6616A34A' : this.hairline() })
				.systemMaterial(this.surfaceMaterial())

				// Direct connect + custom port card.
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
							: (this.themeDark ? '#18FFFFFF' : '#0E000000'))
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
							: (this.themeDark ? '#1AFFFFFF' : '#12000000'))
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
								.onChange((value: string) => {
									this.localPortDraft = value;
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
								.backgroundColor(this.themeDark ? '#1AFFFFFF' : '#0E000000')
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

				// Copyable bootstrap command card (Alpine HiShell / Termony & Debian / Ubuntu).
				Column({ space: 12 }) {
					this.cardHead($r('app.string.local_linux_bootstrap_title'), $r('app.string.local_linux_bootstrap_hint'), true)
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
							.backgroundColor(this.themeDark ? '#24FFFFFF' : '#14000000')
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
					.backgroundColor(this.themeDark ? '#FF101319' : '#FFF1EFEA')
					.border({ width: 0.5, color: this.hairline() })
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

	@Builder
	computersPage() {
		Scroll() {
			Column({ space: 16 }) {
				Column({ space: 16 }) {
					this.section($r('app.string.settings_connection'))
					// Which machine this session is attached to. Without it the
					// page lists activities but never answers the question the
					// page exists for.
					HdsListItemCard({
						cardId: 'connection-current',
						cardHeight: 64,
						textItem: {
							primaryText: {
								text: this.currentHostLabel === ''
									? $r('app.string.settings_no_connection')
									: this.currentHostLabel,
							},
							// Only when there is a host name to sit under. An empty
							// connection drew "未连接 / 未连接" — the same words twice,
							// which reads as a rendering fault rather than a state.
							secondaryText: this.currentHostLabel === ''
								? undefined
								: { text: this.sessionCount > 0
									? $r('app.string.settings_connection_live')
									: $r('app.string.settings_connection_idle') },
						},
					})
				}
				.width('100%')
				.alignItems(HorizontalAlign.Start)

				Column({ space: 16 }) {
					this.section($r('app.string.settings_computers'))
					HdsListItemCard({
						cardId: 'computers-sessions',
						cardHeight: 64,
						textItem: {
							primaryText: { text: $r('app.string.settings_sessions_open') },
							secondaryText: { text: this.sessionsValue() },
						},
						suffixItem: new SuffixArrow(),
						onClick: (): void => this.onOpenSessions(),
					})
					HdsListItemCard({
						cardId: 'computers-connect',
						cardHeight: 64,
						textItem: {
							primaryText: { text: $r('app.string.settings_connect_other') },
							secondaryText: { text: $r('app.string.settings_computers_sub') },
						},
						suffixItem: new SuffixArrow(),
						onClick: (): void => {
							this.onClose();
							this.onGoConnect();
						},
					})
				}
				.width('100%')
				.alignItems(HorizontalAlign.Start)

				// Leaving the session is a connection action, so it lives on the
				// connection page — not at the foot of preferences, where it would
				// file a page-level action among settings and offer a red button
				// next to version numbers. Shown only while something is live.
				if (this.sessionCount > 0) {
					Column({ space: 16 }) {
						this.section($r('app.string.settings_connection'))
						Button() {
							Text($r('app.string.settings_disconnect'))
								.fontSize(this.fs(16))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.dangerColor())
						}
						.width('100%')
						.height(52)
						.type(ButtonType.Normal)
						.borderRadius(22)
						.clip(true)
						.backgroundColor(this.cardBg())
						.systemMaterial(this.surfaceMaterial())
						.hoverEffect(HoverEffect.Highlight)
						.stateStyles({
							pressed: {
								.scale({ x: 0.98, y: 0.98 })
							},
						})
						.animation({ duration: 180, curve: Curve.FastOutSlowIn })
						.onClick(() => this.onLeaveSession())
						.accessibilityText($r('app.string.settings_disconnect'))
					}
					.width('100%')
					.alignItems(HorizontalAlign.Start)
				}

				Blank().height(this.contentBottom())
			}
			.width('100%')
			.constraintSize({ maxWidth: this.wide ? 680 : 1200 })
			.padding({ left: 16, right: 16, top: this.contentTop() })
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

	@Builder
	languagePage() {
		Scroll() {
			Column() {
				Column({ space: 12 }) {
					this.cardHead($r('app.string.settings_language'), '', true)
					this.stops('locale', ['zh-CN', 'en-US'],
						[$r('app.string.language_zh'), $r('app.string.language_en')],
						(next: string) => {
							this.locale = next;
						})
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())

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

	@Builder
	tabBarPage() {
		Scroll() {
			Column() {
				Column({ space: 12 }) {
					this.cardHead($r('app.string.settings_material'), $r('app.string.tabbar_hint'), true)
					Row() {
						// The slider runs 0 = REGULAR (精美) … 3 = ULTRA_THIN (极薄),
						// the same ladder the store keeps, so the ends are named for
						// the ends they sit on.
						Text($r('app.string.material_regular'))
							.fontSize(this.fs(12))
							.fontColor(this.textSecondary())
						Slider({
							value: this.materialStep(),
							min: 0,
							max: 3,
							step: 1,
							style: SliderStyle.OutSet,
						})
							.layoutWeight(1)
							.margin({ left: 12, right: 12 })
							.selectedColor(this.accentColor())
							.blockColor(this.accentColor())
							.trackColor(this.apiLevel() < 26 ? (this.themeDark ? '#33FFFFFF' : '#1F000000') : Color.Transparent)
							.showSteps(true)
							.onChange((value: number, mode: SliderChangeMode) => {
								// Only the two commit modes write: `Moving` fires per frame
								// and flushing preferences there would hit the store on
								// every frame of a drag. A tap on the TRACK reports
								// `Click` alone (no `End`), which is why both are here.
								if (mode !== SliderChangeMode.End && mode !== SliderChangeMode.Click) return;
								const next = `${Math.round(value)}`;
								if (next === this.material) return;
								// State first, store second. `material` is what
								// `materialStep()` binds the thumb to and what
								// `materialValue()` reads for both the caption here and
								// the row summary on the hub page, so a store-only write
								// left the control snapped back to the old step while the
								// preference had already changed underneath it.
								this.material = next;
								this.commit('tabBarMaterial', next);
							})
						Text($r('app.string.material_ultra'))
							.fontSize(this.fs(12))
							.fontColor(this.textSecondary())
					}
					.width('100%')
					Text(this.materialValue())
						.fontSize(this.fs(13))
						.fontColor(this.textSecondary())
						.width('100%')
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())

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

	/**
	 * Slider position of the current material.
	 *
	 * The slider runs on the SAME ladder the store keeps: the stored value IS
	 * the shell's `ImmersiveStyle` index (0 REGULAR / 1 THICK / 2 THIN /
	 * 3 ULTRA_THIN, see `Index.currentMaterial`), and the control reads left to
	 * right from the most detailed to the lightest — the ladder the hint
	 * describes. The two used to differ by one step, so moving the slider
	 * named a material the bar never showed.
	 */
	private materialStep(): number {
		const step = Number(this.material);
		return step >= 0 && step <= 3 ? step : 1;
	}

	@Builder
	notificationsPage() {
		Scroll() {
			Column({ space: 12 }) {
				// The system's own list item, not a hand-built row: HdsListItemCard
				// brings the HarmonyOS press/hover/focus states, the theme-aware
				// card surface and the 6.0(20) geometry in one component, which is
				// exactly what a settings list is supposed to look like. A locally
				// drawn row can approximate the metrics but never the states.
				HdsListItemCard({
					cardId: 'notify-allow',
					textItem: {
						primaryText: { text: $r('app.string.notify_allow') },
						secondaryText: { text: $r('app.string.notify_allow_sub') },
					},
					suffixItem: new SuffixSwitch({
						isCheck: this.notificationsOn,
						onChange: (isOn: boolean): void => this.setNotificationsOn(isOn),
					}),
				})
				HdsListItemCard({
					cardId: 'notify-turn-done',
					textItem: {
						primaryText: { text: $r('app.string.notify_turn_done') },
						secondaryText: { text: $r('app.string.notify_turn_done_sub') },
					},
					suffixItem: new SuffixSwitch({
						isCheck: this.notifyOnFinish,
						onChange: (isOn: boolean): void => this.setTurnDone(isOn),
					}),
				})
				HdsListItemCard({
					cardId: 'notify-dnd',
					textItem: {
						primaryText: { text: $r('app.string.notify_dnd') },
						secondaryText: { text: $r('app.string.notify_dnd_sub') },
					},
					suffixItem: new SuffixSwitch({
						isCheck: this.notifyDnd,
						onChange: (isOn: boolean): void => this.setDnd(isOn),
					}),
				})

				// The switches above are only a preference until the system
				// agrees: permission can be off, the slot can be muted, a device
				// can suppress banners. One real notification answers all of
				// that at once — reading the code cannot.
				HdsListItemCard({
					cardId: 'notify-test',
					textItem: {
						primaryText: { text: $r('app.string.notify_test') },
						secondaryText: { text: $r('app.string.notify_test_sub') },
					},
					suffixItem: new SuffixArrow(),
					onClick: (): void => {
						// Say why nothing arrives instead of sending into a closed
						// gate: with notifications off the publish is a no-op, and
						// a silently dead button reads as a broken app.
						if (!this.readNotificationsOn()) {
							this.getUIContext().getPromptAction().showToast({
								message: $r('app.string.notify_test_needs_allow'),
								duration: 2000,
							});
							return;
						}
						this.onTestNotify();
					},
				})
			}
			// Only vertical padding: HdsListItemCard owns its own screen-side
			// margins (cardPrefixMargin / cardSuffixMargin). Padding the column
			// as well would inset the cards twice, and a cardWidth in percent is
			// rejected — the component measures itself.
			.width('100%')
			.constraintSize({ maxWidth: this.wide ? 680 : 1200 })
			.padding({ top: this.contentTop(), bottom: this.contentBottom() })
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

	/**
	 * Voice preferences only — the page's `VoicePanel` owns speech synthesis and
	 * recognition, and reads these two values through the prefs bridge
	 * (`getPrefs` / `__musepiPref`). Nothing here speaks or listens.
	 */
	@Builder
	voicePage() {
		Scroll() {
			Column({ space: 16 }) {
				Column({ space: 12 }) {
					this.cardHead($r('app.string.voice_style_title'), '', true)
					this.stops('voiceStyle', VOICE_STYLES,
						[$r('app.string.voice_style_default'), $r('app.string.voice_style_concise'),
							$r('app.string.voice_style_warm')],
						(next: string) => {
							this.voiceStyle = next;
						})
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())

				.systemMaterial(this.surfaceMaterial())

				Column({ space: 12 }) {
					this.cardHead($r('app.string.voice_lang_title'), '', true)
					this.stops('voiceLocale', VOICE_LOCALES,
						[$r('app.string.voice_lang_system'), $r('app.string.language_zh'), $r('app.string.language_en')],
						(next: string) => {
							this.voiceLocale = next;
						})
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())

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

	@Builder
	storagePage() {
		Scroll() {
			Column({ space: 16 }) {
				Column() {
					if (this.measuring) {
						// The walk runs on the UI thread and can take a frame or
						// two on a warm cache: the row shows the system spinner
						// instead of the dash that means "nothing measured yet".
						Row() {
							Text($r('app.string.storage_footprint'))
								.fontSize(this.fs(16))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
								.layoutWeight(1)
							LoadingProgress()
								.width(22)
								.height(22)
								.color(this.accentColor())
						}
						.width('100%')
						.height(72)
						.padding({ left: 16, right: 16 })
						.alignItems(VerticalAlign.Center)
						.accessibilityText($r('app.string.storage_footprint'))
					} else {
						this.infoRow($r('app.string.storage_footprint'), this.formatBytes(this.cacheBytes))
					}
				}
				.width('100%')
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())

				.systemMaterial(this.surfaceMaterial())

				Column() {
					this.dangerRow($r('app.string.storage_clear'), $r('app.string.storage_clear_sub'))
				}
				.width('100%')
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())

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

	/**
	 * Copy the state a support reply needs.
	 *
	 * Everything here is local and non-sensitive (version, API level, the
	 * preference values); it is the first thing a bug report asks for and the
	 * one thing a phone cannot easily produce by hand.
	 */
	private copyDiagnostics(): void {
		const payload: DiagnosticsPayload = {
			app: 'MusePi',
			version: this.version,
			api: `${deviceInfo.sdkApiVersion}`,
			device: `${deviceInfo.productModel}`,
			theme: this.theme,
			accent: this.accent,
			fontScale: this.fontScale,
			locale: this.locale,
			tabBarMaterial: this.material,
			wide: this.wide ? 'true' : 'false',
		};
		try {
			const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, JSON.stringify(payload, null, 2));
			pasteboard.getSystemPasteboard().setDataSync(data);
			this.getUIContext().getPromptAction().showToast({ message: $r('app.string.settings_copied'), duration: 1500 });
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'copy diagnostics failed: %{public}s', JSON.stringify(e));
		}
	}

	@Builder
	hubPage() {
		Scroll() {
			Column({ space: 26 }) {
				Column() {
					this.section($r('app.string.settings_group_general'))
					Column() {
						this.navRow('外', $r('app.string.settings_appearance'), $r('app.string.settings_appearance_sub'), this.themeValue(), 'appearance')
						this.navRow('语', $r('app.string.settings_language'), $r('app.string.settings_language_sub'), this.localeValue(), 'language')
						this.materialNavRow('tabbar')
					}
					.width('100%')
					// The card's own surface: radius AND fill, not the material
					// alone. A material with no radius paints a square plate, and
					// a missing fill lets the page gradient through — both read
					// as "this group is a different kind of thing" next to the
					// groups below that kept theirs.
					.borderRadius(22)
					.clip(true)
					.backgroundColor(this.cardBg())
					.systemMaterial(this.surfaceMaterial())
				}
				.width('100%')

				Column() {
					this.section($r('app.string.settings_group_reach'))
					Column() {
						this.navRow('通', $r('app.string.settings_notifications'), $r('app.string.settings_notifications_sub'),
							this.notificationsValue(), 'notifications')
						this.navRow('声', $r('app.string.settings_voice'), $r('app.string.settings_voice_sub'),
							this.voiceValue(), 'voice')
					}
					.width('100%')
					.borderRadius(22)
					.clip(true)
					.backgroundColor(this.cardBg())
					.systemMaterial(this.surfaceMaterial())
				}
				.width('100%')

				Column() {
					this.section($r('app.string.settings_computers'))
					Column() {
						this.workbenchNavRow('workbench')
						this.navRow('电', $r('app.string.settings_computers'), $r('app.string.settings_computers_sub'),
							this.sessionsValue(), 'computers')
					}
					.width('100%')
					.borderRadius(22)
					.clip(true)
					.backgroundColor(this.cardBg())
					.systemMaterial(this.surfaceMaterial())
				}
				.width('100%')

				Column() {
					this.section($r('app.string.settings_diagnostics'))
					HdsListItemCard({
						cardId: 'diagnostics-copy-wide',
						textItem: { primaryText: { text: $r('app.string.settings_copy_diagnostics') } },
						suffixItem: new SuffixArrow(),
						onClick: (): void => this.copyDiagnostics(),
					})
				}
				.width('100%')

				Column() {
					this.section($r('app.string.settings_about'))
					Column() {
						this.infoRow($r('app.string.settings_version'), this.version === '' ? '—' : this.version)
						this.infoRow($r('app.string.settings_system_version'), `API ${deviceInfo.sdkApiVersion}`)
					}
					.width('100%')
					.borderRadius(22)
					.clip(true)
					.backgroundColor(this.cardBg())

					.systemMaterial(this.surfaceMaterial())
				}
				.width('100%')

				Column() {
					this.section($r('app.string.settings_storage'))
					Column() {
						this.navRow('存', $r('app.string.settings_storage'), $r('app.string.settings_storage_sub'),
							this.formatBytes(this.cacheBytes), 'storage')
					}
					.width('100%')
					.borderRadius(22)
					.clip(true)
					.backgroundColor(this.cardBg())

					.systemMaterial(this.surfaceMaterial())
				}
				.width('100%')

				// Clears the floating pill so the last row can scroll above it.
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
		return this.locale.startsWith('zh') ? $r('app.string.language_zh') : $r('app.string.language_en');
	}

	/**
	 * The material name for a stored index.
	 *
	 * The stored value IS the `uiMaterial.ImmersiveStyle` index the shell uses
	 * (0 REGULAR / 1 THICK / 2 THIN / 3 ULTRA_THIN — see `Index.currentMaterial`),
	 * so the names line up with that ladder directly: 0 精美, 1 均衡, 2 轻柔,
	 * 3 极薄. The mapping used to shift the whole ladder by one, which put the
	 * name one step away from the material the bar actually showed.
	 */
	private materialValue(): ResourceStr {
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

	/** The master switch is the system grant, so "off" here means the OS blocks
	 *  notifications — not that a local toggle was flipped. */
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

	/** The controls of the open section — the second column when docked. */
	@Builder
	detailBody() {
		if (this.page === 'appearance') {
			this.appearancePage()
		} else if (this.page === 'language') {
			this.languagePage()
		} else if (this.page === 'notifications') {
			this.notificationsPage()
		} else if (this.page === 'voice') {
			this.voicePage()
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
			this.tabBarPage()
		}
	}

	build() {
		Column() {
			if (this.wide) {
				// Two panes inside a Stack so the divider is a positioned overlay
				// (the session column's pattern, which is the one that demonstrably
				// drags): a flow child of the Row never received the pan on device,
				// while an absolute strip over the boundary does.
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

					// Divider strip: the same positioned-overlay drag the session
					// column uses — a thin grab target that grows while dragging.
					// Same geometry as the session divider (26 → 44 on drag) so
					// the two panes feel like one mechanism.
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
		// The shell decides how much width this page gets (full width on a phone,
		// the content column on a wide window) — the page itself only pads for
		// the system bars.
		//
		// No bottom padding on the root: the page must run under the floating
		// pill, not stop above it. Reserving the pill's height here used to lift
		// the whole page and leave a band of its own gradient below the pill —
		// an avoided region where an immersive page should show content. The
		// pill floats over the content, and each Scroll reserves the pill's
		// height inside its own bottom padding (see `scrollBottom`), so the last
		// row still ends up clear of it.
		.width('100%')
		.height('100%')
		.padding({ top: this.insetTop })		.linearGradient({ angle: 180, colors: this.pageBgGradient() })
		.transition(TransitionEffect.OPACITY.combine(TransitionEffect.translate({ x: 16 })))
	}
}
