import { AbilityConstant, Configuration, ConfigurationConstant, UIAbility, Want, wantAgent, WantAgent } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { display, window } from '@kit.ArkUI';
// `BusinessError` is a type, not a global: every AsyncCallback below needs it.
import { BusinessError } from '@kit.BasicServicesKit';
import { backgroundTaskManager } from '@kit.BackgroundTasksKit';
import { WindowManager } from '@kit.SpeechKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { creaseRectOf, foldFormOf, Insets, FoldForm } from '../common/window-model';
import { windowState } from '../common/window-state';
import { restorePersistedAppLanguage } from '../common/locale';
import { PrefsStore } from '../common/prefs';
import { THEME_PALETTE_PREF_KEY, activeThemePalette, parseThemeSurfacePalette } from '../common/theme-palette';
import {
	buildSharePayloadJson,
	enqueueApprovalJson,
	enqueueShareJson,
	isShareWantAction,
	parseApprovalDeepLink,
	sharePayloadHasContent,
} from '../common/share-inbox';

const SHARE_MAX_BYTES: number = 20 * 1024 * 1024;
const SHARE_MAX_IMAGES: number = 9;

interface SharedUriResult {
	text: string;
	image: Record<string, string> | null;
}

const TAG: string = 'MusePiEntry';
const DOMAIN: number = 0x0000;

/**
 * MusePi WebView shell entry ability.
 *
 * Deep links (`musepi://connect?link=<collab link>`) arrive as Want URIs:
 * - Cold start: onCreate stores the URI in AppStorage; the page's JS drains
 *   it via harmonyNative.consumeDeepLink() once the bridge is up.
 * - Warm start: onNewWant updates the same AppStorage key; the Index page
 *   watches it (@StorageLink + @Watch) and pushes into the page via
 *   runJavaScript('window.__harmonyDeepLink("...")').
 *
 * Window state lives here, not in the page: avoid areas, IME height, the
 * system colour mode, the window size and the fold form are window/config
 * events, and the page's `harmonyNative` bridge must answer synchronously — so
 * all of them are published into AppStorage and the page reads the last value.
 *
 * Immersive layout follows Huawei's "窗口全屏布局方案": full-screen must be
 * requested AFTER loadContent has attached the page, otherwise the component
 * tree can still be laid out inside the safe area and the window background
 * shows through as white strips above/below the WebView.
 */
export default class EntryAbility extends UIAbility {
	private win: window.Window | null = null;
	private onAvoidAreaChange: ((options: window.AvoidAreaOptions) => void) | null = null;
	private onKeyboardHeightChange: ((height: number) => void) | null = null;
	private onWindowSizeChange: ((size: window.Size) => void) | null = null;
	private onWindowStatusChange: ((status: window.WindowStatusType) => void) | null = null;
	private onTitleButtonRectChange: ((rect: window.TitleButtonRect) => void) | null = null;
	private onFreeWindowModeChange: ((isFree: boolean) => void) | null = null;
	private onFoldStatusChange: ((status: display.FoldStatus) => void) | null = null;
	/** Whether the background long task is currently requested. */
	private continuousTaskActive: boolean = false;

	onCreate(want: Want, _launchParam: AbilityConstant.LaunchParam): void {
		hilog.info(DOMAIN, TAG, 'onCreate');
		this.publishColorMode(this.context.config.colorMode);
		this.publishFontSizeScale(this.context.config.fontSizeScale);
		this.captureLaunchIntent(want);
	}

	/** System light/dark or font-size flip — page mirrors both live. */
	onConfigurationUpdate(newConfig: Configuration): void {
		this.publishColorMode(newConfig.colorMode);
		this.publishFontSizeScale(newConfig.fontSizeScale);
	}

	private publishFontSizeScale(scale: number | undefined): void {
		const valid = typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : 1.0;
		windowState().systemFontScale = valid;
	}

	private publishColorMode(mode: number | undefined): void {
		const dark = mode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
		const state = windowState();
		state.systemColorMode = dark ? 'dark' : 'light';
		// Boot value only; afterwards the page's own resolved scheme wins
		// (the user may override the system inside the app).
		if (state.themeDarkBooted !== true) {
			state.themeDark = dark;
			state.themeDarkBooted = true;
		}
	}

	onNewWant(want: Want, _launchParam: AbilityConstant.LaunchParam): void {
		hilog.info(DOMAIN, TAG, 'onNewWant');
		this.captureLaunchIntent(want);
	}

	/**
	 * Turn a launch Want into the one thing the page acts on.
	 *
	 * Two shapes arrive here: a `musepi://` deep link (from a QR code or a
	 * shared link) and a launcher shortcut, which carries its destination in
	 * `parameters.musepiShortcut`. Both are resolved to the same
	 * `pendingDeepLink` key, so the page has a single entry point rather than
	 * two paths that could drift.
	 *
	 * A shortcut with no value is left alone: a plain icon tap must not look
	 * like an instruction.
	 */
	private captureLaunchIntent(want: Want): void {
		this.captureShareWant(want);
		const uri = want?.uri ?? '';
		if (uri.startsWith('musepi://approval')) {
			const action = parseApprovalDeepLink(uri);
			if (action !== null) {
				const state = windowState();
				state.pendingApprovalJson = enqueueApprovalJson(state.pendingApprovalJson, action);
				state.pendingApprovalSeq += 1;
			}
			windowState().pendingDeepLink = 'musepi://sessions?focus=approval';
			return;
		}
		if (uri.startsWith('musepi://')) {
			windowState().pendingDeepLink = uri;
			return;
		}
		const params = want?.parameters as Record<string, Object> | undefined;
		const cardDeepLink = params?.['musepiDeepLink'];
		if (typeof cardDeepLink === 'string' && cardDeepLink.startsWith('musepi://')) {
			windowState().pendingDeepLink = cardDeepLink;
			hilog.info(DOMAIN, TAG, 'card deep link launch: %{public}s', cardDeepLink);
			return;
		}
		const shortcut = params?.['musepiShortcut'];
		if (typeof shortcut !== 'string' || shortcut === '') {
			return;
		}
		// The page drains this through the same channel a deep link uses.
		windowState().pendingDeepLink = `musepi://shortcut?action=${shortcut}`;
		hilog.info(DOMAIN, TAG, 'shortcut launch: %{public}s', shortcut);
	}

	/**
	 * Queue a system share (`ohos.want.action.sendData`) for the WebView.
	 *
	 * Temporary URI grants live only while this callback runs, so bytes are
	 * copied here. The page later drains `consumePendingShare`.
	 */
	private captureShareWant(want: Want): void {
		const action = want?.action ?? '';
		const uri = want?.uri ?? '';
		if (!isShareWantAction(action) && !uri.startsWith('file://')) {
			return;
		}
		const params = want?.parameters as Record<string, Object> | undefined;
		const uris: string[] = [];
		if (uri.startsWith('file://') || uri.startsWith('datashare://')) {
			uris.push(uri);
		}
		const stream = params?.['ability.params.stream'];
		if (typeof stream === 'string' && stream !== '') {
			uris.push(stream);
		} else if (Array.isArray(stream)) {
			const list = stream as Array<Object>;
			for (let i = 0; i < list.length; i++) {
				const item = list[i];
				if (typeof item === 'string' && item !== '') {
					uris.push(item);
				}
			}
		}
		let subject = '';
		let text = '';
		const subjectRaw = params?.['ability.params.sharedSubject'] ?? params?.['subject'];
		if (typeof subjectRaw === 'string') {
			subject = subjectRaw;
		}
		const textRaw = params?.['text'] ?? params?.['ability.params.sharedText'];
		if (typeof textRaw === 'string') {
			text = textRaw;
		}
		const images: Array<Record<string, string>> = [];
		const mime = want?.type ?? '';
		for (let i = 0; i < uris.length; i++) {
			const fileUri = uris[i];
			const extracted = this.readSharedUri(fileUri, mime);
			if (extracted.image !== null && images.length < SHARE_MAX_IMAGES) {
				images.push(extracted.image);
			} else if (extracted.text !== '' && text === '') {
				text = extracted.text;
			}
		}
		const payloadJson = buildSharePayloadJson(subject, text, JSON.stringify(images));
		if (!sharePayloadHasContent(payloadJson)) {
			return;
		}
		const state = windowState();
		state.pendingShareJson = enqueueShareJson(state.pendingShareJson, payloadJson);
		state.pendingShareSeq += 1;
		if (state.pendingDeepLink === '') {
			state.pendingDeepLink = 'musepi://chat';
		}
		hilog.info(DOMAIN, TAG, 'share queued');
	}

	private readSharedUri(uri: string, mimeHint: string): SharedUriResult {
		const empty: SharedUriResult = { text: '', image: null };
		let file: fs.File | null = null;
		try {
			file = fs.openSync(uri, fs.OpenMode.READ_ONLY);
			const stat = fs.statSync(file.fd);
			if (stat.size <= 0 || stat.size > SHARE_MAX_BYTES) {
				return empty;
			}
			const buf = new ArrayBuffer(stat.size);
			fs.readSync(file.fd, buf);
			const bytes = new Uint8Array(buf);
			const lower = uri.toLowerCase();
			const mime = mimeHint !== '' ? mimeHint : this.mimeFromName(lower);
			if (mime.startsWith('image/') || lower.endsWith('.png') || lower.endsWith('.jpg') ||
				lower.endsWith('.jpeg') || lower.endsWith('.webp') || lower.endsWith('.gif')) {
				const helper = new util.Base64Helper();
				const image: Record<string, string> = {};
				image['name'] = this.fileNameFromUri(uri);
				image['mimeType'] = mime.startsWith('image/') ? mime : 'image/png';
				image['data'] = helper.encodeToStringSync(bytes);
				return { text: '', image: image };
			}
			const decoder = util.TextDecoder.create('utf-8');
			return { text: decoder.decodeWithStream(bytes).trim(), image: null };
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'share uri read failed: %{public}s', JSON.stringify(e));
			return empty;
		} finally {
			if (file !== null) {
				try {
					fs.closeSync(file);
				} catch (_e) {
					// Already closed or never opened.
				}
			}
		}
	}

	private mimeFromName(lowerUri: string): string {
		if (lowerUri.endsWith('.png')) return 'image/png';
		if (lowerUri.endsWith('.jpg') || lowerUri.endsWith('.jpeg')) return 'image/jpeg';
		if (lowerUri.endsWith('.webp')) return 'image/webp';
		if (lowerUri.endsWith('.gif')) return 'image/gif';
		if (lowerUri.endsWith('.txt') || lowerUri.endsWith('.md')) return 'text/plain';
		return 'application/octet-stream';
	}

	private fileNameFromUri(uri: string): string {
		const slash = uri.lastIndexOf('/');
		const name = slash >= 0 ? uri.slice(slash + 1) : uri;
		return name !== '' ? name : 'shared-image';
	}

	/*
	 * Continuous task — requested, and cut by the platform's own consistency
	 * check.
	 *
	 * The shell's background work is the websocket to the desktop daemon, and a
	 * backgrounded process cannot read its socket, so messages that arrive while
	 * the app is away are lost. `multiDeviceConnection` is the type that
	 * describes this business (a distributed connection between devices), so the
	 * request is made on the way out and released on the way back in.
	 *
	 * Measured on HUAWEI Pura X Max, 2026-12-08: the request succeeds and the
	 * system then cancels it ~61 s later, because the platform verifies that the
	 * app actually uses the Distributed Service Bus for that type and a plain
	 * LAN websocket is not that:
	 *
	 *   CheckIsDisSchedScene: multi device detect fail. uid: ... not use MultiDevice
	 *   NotifySuspendOrStopTask: check failed again, cancel continuous task
	 *
	 * So this call does not keep the process alive. It is kept because the
	 * decision is the platform's, per device and per release — the same call is
	 * correct on a device where this business does go through the bus, and
	 * nothing here should have to change then. Do not read it as working:
	 * delivery in the background is unproven, and the foreground return path
	 * (`connection-health.ts`, which probes and reconnects on visibilitychange)
	 * is what actually recovers the session today.
	 */
	onBackground(): void {
		hilog.info(DOMAIN, TAG, 'onBackground');
		this.startContinuousTask();
	}

	onForeground(): void {
		hilog.info(DOMAIN, TAG, 'onForeground');
		this.stopContinuousTask();
	}

	private startContinuousTask(): void {
		if (this.continuousTaskActive) {
			return;
		}
		this.continuousTaskActive = true;
		const context = this.context;
		try {
			const info: wantAgent.WantAgentInfo = {
				wants: [
					{
						bundleName: context.abilityInfo.bundleName,
						abilityName: context.abilityInfo.name,
					},
				],
				actionType: wantAgent.OperationType.START_ABILITY,
				requestCode: 0,
				wantAgentFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG],
			};
			wantAgent.getWantAgent(info).then((agent: WantAgent) => {
				const modes: Array<string> = ['multiDeviceConnection'];
				backgroundTaskManager.startBackgroundRunning(context, modes, agent)
					.then((_: backgroundTaskManager.ContinuousTaskNotification) => {
						hilog.info(DOMAIN, TAG, 'continuous task started');
					})
					.catch((e: BusinessError) => {
						this.continuousTaskActive = false;
						hilog.warn(DOMAIN, TAG, 'continuous task failed: %{public}s', JSON.stringify(e));
					});
			}).catch((e: BusinessError) => {
				this.continuousTaskActive = false;
				hilog.warn(DOMAIN, TAG, 'wantAgent failed: %{public}s', JSON.stringify(e));
			});
		} catch (e) {
			this.continuousTaskActive = false;
			hilog.warn(DOMAIN, TAG, 'continuous task request threw: %{public}s', JSON.stringify(e));
		}
	}

	private stopContinuousTask(): void {
		if (!this.continuousTaskActive) {
			return;
		}
		this.continuousTaskActive = false;
		try {
			backgroundTaskManager.stopBackgroundRunning(this.context)
				.then(() => {
					hilog.info(DOMAIN, TAG, 'continuous task stopped');
				})
				.catch((e: BusinessError) => {
					hilog.warn(DOMAIN, TAG, 'continuous task stop failed: %{public}s', JSON.stringify(e));
				});
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'continuous task stop threw: %{public}s', JSON.stringify(e));
		}
	}

	onWindowStageCreate(windowStage: window.WindowStage): void {
		hilog.info(DOMAIN, TAG, 'onWindowStageCreate');
		try {
			WindowManager.setWindowStage(windowStage);
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'TextReader WindowManager setup skipped: %{public}s', JSON.stringify(e));
		}
		windowStage.loadContent('pages/Index', (err) => {
			if (err.code) {
				hilog.error(DOMAIN, TAG, 'loadContent failed: %{public}s', JSON.stringify(err));
				return;
			}
			try {
				const win = windowStage.getMainWindowSync();
				this.win = win;
				// 0. Restore persisted app-scoped language immediately after loadContent
				//    so cold boot renders in the user's chosen language without flash.
				restorePersistedAppLanguage(this.context);
				PrefsStore.init(this.context);
				// 1. Window-level immersive layout (after content is attached).
				win.setWindowLayoutFullScreen(true).catch((e: BusinessError) => {
					hilog.warn(DOMAIN, TAG, 'layoutFullScreen failed: %{public}s', JSON.stringify(e));
				});
				// 1b. Immersive PC/freeform titlebar: hide the detached gray
				//     system titlebar strip while keeping the native top-right
				//     minimize/maximize/close cluster and top drag region intact.
				this.configureImmersiveTitlebar(win);
				// 2. Transparent status bar + readable system icons, matching
				//    the page's scheme (see Index.setThemeColor).
				this.applySystemBarStyle(win);
				// 3. Avoid areas, window size, window status and the fold form.
				this.publishInsets(win);
				this.publishMetrics(win);
				this.publishWindowStatus(win);
				this.publishTitleButtonRect(win);
				this.publishFoldForm();
				this.subscribeWindowEvents(win);
			} catch (e) {
				hilog.warn(DOMAIN, TAG, 'main window setup failed: %{public}s', JSON.stringify(e));
			}
		});
	}

	/**
	 * Hide the detached system window titlebar in freeform/PC mode while
	 * preserving the floating 3-button cluster (minimize / maximize / close)
	 * and top-edge drag/double-click window management.
	 */
	private configureImmersiveTitlebar(win: window.Window): void {
		const state = windowState();
		try {
			win.setWindowDecorVisible(false);
			state.decorHidden = true;
		} catch (e) {
			state.decorHidden = false;
			hilog.warn(DOMAIN, TAG, 'setWindowDecorVisible failed: %{public}s', JSON.stringify(e));
		}
		try {
			win.setWindowDecorHeight(48);
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'setWindowDecorHeight failed: %{public}s', JSON.stringify(e));
		}
		try {
			win.setWindowTitleMoveEnabled(true);
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'setWindowTitleMoveEnabled failed: %{public}s', JSON.stringify(e));
		}
		this.applyDecorButtonStyle(win, state.themeDark);
	}

	/** Keep the floating top-right 3-button cluster matched to MusePi's scheme. */
	private applyDecorButtonStyle(win: window.Window, dark: boolean): void {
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
			hilog.warn(DOMAIN, TAG, 'setDecorButtonStyle failed: %{public}s', JSON.stringify(e));
		}
	}

	/** Publish the floating top-right 3-button reserve (in vp) for header avoidance. */
	private publishTitleButtonRect(win: window.Window): void {
		const state = windowState();
		try {
			const rect: window.TitleButtonRect = win.getTitleButtonRect();
			const reserveW = Math.max(0, Math.round((rect.width ?? 0) + (rect.right ?? 0)));
			const reserveH = Math.max(0, Math.round(rect.height ?? 0));
			state.titleButtonWidthVp = reserveW;
			state.titleButtonHeightVp = reserveH > 0 ? reserveH : (state.decorHidden ? 48 : 0);
		} catch (e) {
			state.titleButtonWidthVp = 0;
			state.titleButtonHeightVp = state.decorHidden ? 48 : 0;
		}
	}

	/** Keep the status bar transparent, window backing matched, and icons readable on both schemes. */
	private applySystemBarStyle(win: window.Window): void {
		const dark = windowState().themeDark;
		const palette = activeThemePalette(
			parseThemeSurfacePalette(PrefsStore.get(THEME_PALETTE_PREF_KEY, '')),
			dark,
		);
		try {
			win.setWindowBackgroundColor(palette !== null ? palette.bg : (dark ? '#0B0E14' : '#FAF7FC'));
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'windowBackgroundColor failed: %{public}s', JSON.stringify(e));
		}
		this.applyDecorButtonStyle(win, dark);
		win.setWindowSystemBarProperties({
			statusBarColor: '#00000000',
			statusBarContentColor: dark ? '#E5FFFFFF' : '#FF1A1A1A',
			navigationBarColor: '#00000000',
			navigationBarContentColor: dark ? '#E5FFFFFF' : '#FF1A1A1A',
		}).catch((e: BusinessError) => {
			hilog.warn(DOMAIN, TAG, 'systemBarProperties failed: %{public}s', JSON.stringify(e));
		});
	}

	onWindowStageDestroy(): void {
		const win = this.win;
		if (win) {
			try {
				if (this.onAvoidAreaChange) win.off('avoidAreaChange', this.onAvoidAreaChange);
				if (this.onKeyboardHeightChange) win.off('keyboardHeightChange', this.onKeyboardHeightChange);
				if (this.onWindowSizeChange) win.off('windowSizeChange', this.onWindowSizeChange);
				if (this.onWindowStatusChange) win.off('windowStatusChange', this.onWindowStatusChange);
				if (this.onTitleButtonRectChange) win.off('windowTitleButtonRectChange', this.onTitleButtonRectChange);
				if (this.onFreeWindowModeChange) win.off('freeWindowModeChange', this.onFreeWindowModeChange);
			} catch (e) {
				hilog.warn(DOMAIN, TAG, 'off window events failed: %{public}s', JSON.stringify(e));
			}
		}
		// The fold listener is display-scoped, not window-scoped: it must be
		// removed with the same function reference that registered it.
		if (this.onFoldStatusChange) {
			try {
				if (display.isFoldable()) {
					display.off('foldStatusChange', this.onFoldStatusChange);
				}
			} catch (e) {
				hilog.warn(DOMAIN, TAG, 'off fold status failed: %{public}s', JSON.stringify(e));
			}
		}
		this.onAvoidAreaChange = null;
		this.onKeyboardHeightChange = null;
		this.onWindowSizeChange = null;
		this.onWindowStatusChange = null;
		this.onTitleButtonRectChange = null;
		this.onFreeWindowModeChange = null;
		this.onFoldStatusChange = null;
		this.win = null;
	}

	/**
	 * Publish the four avoid-area edges in vp as a JSON string the page's
	 * `getSystemBars()` can return without awaiting anything.
	 *
	 * All four edges matter, not just the vertical pair: in landscape a
	 * punch-hole sits on the *side*, and an unfolded foldable can grow these
	 * areas on any edge. The page consumes them as `--safe-left` /
	 * `--safe-right`, which were previously always 0 from this shell.
	 *
	 * TYPE_SYSTEM carries the status bar, the gesture bar lives in
	 * TYPE_NAVIGATION_INDICATOR (not TYPE_SYSTEM.bottomRect) and the camera
	 * cutout in TYPE_CUTOUT — so each edge takes the largest of the three.
	 */
	private publishInsets(win: window.Window): void {
		try {
			const system = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM);
			const nav = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR);
			const cutout = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_CUTOUT);
			const density = display.getDefaultDisplaySync().densityPixels;
			const scale = density > 0 ? density : 1;
			const toVp = (px: number): number => (px > 0 ? Math.round(px / scale) : 0);
			const insets: Insets = {
				top: toVp(Math.max(system.topRect.height, cutout.topRect.height, 0)),
				bottom: toVp(Math.max(nav.bottomRect.height, system.bottomRect.height, 0)),
				left: toVp(Math.max(cutout.leftRect.width, system.leftRect.width, 0)),
				right: toVp(Math.max(cutout.rightRect.width, system.rightRect.width, 0)),
			};
			windowState().systemInsets = JSON.stringify(insets);
		} catch (e) {
			// avoid areas unreachable — the page's env() fallback stands
			hilog.warn(DOMAIN, TAG, 'avoid area failed: %{public}s', JSON.stringify(e));
		}
	}

	/**
	 * Publish the window size in vp for the *first* layout pass.
	 *
	 * The page derives everything from `onAreaChange`, but that fires after the
	 * first frame: without a seeded value an unfolded foldable or a tablet
	 * paints one frame of phone chrome (bottom bar) before switching to the
	 * rail, which reads as a jump on every cold start.
	 */
	private publishMetrics(win: window.Window): void {
		try {
			const rect = win.getWindowProperties().windowRect;
			const density = display.getDefaultDisplaySync().densityPixels;
			const scale = density > 0 ? density : 1;
			windowState().windowSizeVp = JSON.stringify({
				width: Math.round(rect.width / scale),
				height: Math.round(rect.height / scale),
			});
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'window metrics failed: %{public}s', JSON.stringify(e));
		}
	}

	/**
	 * Publish the fold form and keep it current.
	 *
	 * Width alone already covers folded ↔ expanded (they differ in vp), so this
	 * is not what drives the chrome. It exists for the states width cannot
	 * describe: hover mode (half folded) has almost the width of the expanded
	 * screen, and the sheets must land in the lower pane instead of straddling
	 * the crease — see Index.sheetOptions().
	 */
	private publishFoldForm(): void {
		let form: FoldForm = 'unknown';
		try {
			if (display.isFoldable()) {
				form = foldFormOf(display.getFoldStatus());
			}
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'fold status failed: %{public}s', JSON.stringify(e));
		}
		windowState().foldForm = form;
		this.publishFoldCrease();
	}

	/**
	 * Publish the hinge band beside the fold form.
	 *
	 * The form cannot distinguish a laptop half-fold (hinge across the window)
	 * from a book half-fold (hinge down the middle) — both are `half`. The
	 * crease rectangle can: its long axis is the hinge's direction, and the page
	 * gets the band in vp so it can keep content off the fold without guessing.
	 * Empty string is the honest answer on a flat device or when the platform
	 * has no crease to report in this posture.
	 */
	private publishFoldCrease(): void {
		try {
			if (!display.isFoldable()) {
				windowState().foldCrease = '';
				return;
			}
			const region = display.getCurrentFoldCreaseRegion();
			const rects = region.creaseRects;
			if (!rects || rects.length === 0) {
				windowState().foldCrease = '';
				return;
			}
			const rect = rects[0];
			if (rect === undefined) {
				windowState().foldCrease = '';
				return;
			}
			const density = display.getDefaultDisplaySync().densityPixels;
			const scale = density > 0 ? density : 1;
			// The region is reported in portrait display space; a landscape
			// window needs it transposed (see creaseRectOf). A metrics read
			// failing must not sink the crease publish, so it defaults to
			// portrait rather than empty.
			let landscape = false;
			try {
				const win = this.win;
				if (win !== null) {
					const size = win.getWindowProperties().windowRect;
					landscape = size.width > size.height;
				}
			} catch (e) {
				hilog.warn(DOMAIN, TAG, 'window size for crease failed: %{public}s', JSON.stringify(e));
			}
			windowState().foldCrease = JSON.stringify(
				creaseRectOf(rect.left, rect.top, rect.width, rect.height, scale, landscape));
		} catch (e) {
			windowState().foldCrease = '';
			hilog.warn(DOMAIN, TAG, 'fold crease failed: %{public}s', JSON.stringify(e));
		}
	}

	/** Publish the current window status (full-screen, maximized, floating, split). */
	private publishWindowStatus(win: window.Window): void {
		try {
			windowState().windowStatus = win.getWindowStatus();
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'window status failed: %{public}s', JSON.stringify(e));
		}
	}

	/**
	 * Window events the page cannot subscribe to itself: rotation/cutout/fold
	 * changes, window mode switches, the soft keyboard and window resizing.
	 * The IME height also drives "back dismisses the keyboard first" in
	 * `Index.onBackPress()`.
	 */
	private subscribeWindowEvents(win: window.Window): void {
		this.onAvoidAreaChange = (_options: window.AvoidAreaOptions): void => {
			this.publishInsets(win);
		};
		this.onKeyboardHeightChange = (height: number): void => {
			windowState().imeHeightPx = height;
		};
		this.onWindowSizeChange = (_size: window.Size): void => {
			this.publishInsets(win);
			this.publishMetrics(win);
			this.publishWindowStatus(win);
			// Split screen, a free window and an unfolded foldable all arrive
			// here; the fold form can flip without moving the avoid areas.
			this.publishFoldForm();
		};
		this.onWindowStatusChange = (status: window.WindowStatusType): void => {
			windowState().windowStatus = status;
			this.configureImmersiveTitlebar(win);
			this.publishTitleButtonRect(win);
			this.publishInsets(win);
			this.publishMetrics(win);
			this.applySystemBarStyle(win);
		};
		this.onTitleButtonRectChange = (rect: window.TitleButtonRect): void => {
			const state = windowState();
			state.titleButtonWidthVp = Math.max(0, Math.round((rect.width ?? 0) + (rect.right ?? 0)));
			state.titleButtonHeightVp = Math.max(0, Math.round(rect.height ?? 0));
		};
		this.onFreeWindowModeChange = (_isFree: boolean): void => {
			this.configureImmersiveTitlebar(win);
			this.publishTitleButtonRect(win);
			this.publishWindowStatus(win);
			this.publishInsets(win);
			this.publishMetrics(win);
		};
		try {
			win.on('avoidAreaChange', this.onAvoidAreaChange);
			win.on('keyboardHeightChange', this.onKeyboardHeightChange);
			win.on('windowSizeChange', this.onWindowSizeChange);
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'window events failed: %{public}s', JSON.stringify(e));
		}
		try {
			win.on('windowStatusChange', this.onWindowStatusChange);
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'windowStatusChange listener failed: %{public}s', JSON.stringify(e));
		}
		try {
			win.on('windowTitleButtonRectChange', this.onTitleButtonRectChange);
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'windowTitleButtonRectChange listener failed: %{public}s', JSON.stringify(e));
		}
		try {
			win.on('freeWindowModeChange', this.onFreeWindowModeChange);
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'freeWindowModeChange listener failed: %{public}s', JSON.stringify(e));
		}
		try {
			if (display.isFoldable()) {
				this.onFoldStatusChange = (status: display.FoldStatus): void => {
					windowState().foldForm = foldFormOf(status);
					this.publishFoldCrease();
					// A hinge turning moves the avoid areas on some products.
					this.publishInsets(win);
				};
				display.on('foldStatusChange', this.onFoldStatusChange);
			}
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'fold listener failed: %{public}s', JSON.stringify(e));
		}
	}
}
