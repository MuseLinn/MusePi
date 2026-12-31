declare module "*.css";
declare module "*?url";

interface ManagedExtensionCandidate {
	path: string;
	name: string;
	version: string;
	permissions: string[];
	id?: string;
	alreadyInstalled?: boolean;
}

interface ManagedExtensionInfo extends ManagedExtensionCandidate {
	id: string;
}

/** Electron shell bridge (electron/preload.cjs → contextBridge). */
interface Window {
	electronAPI?: {
		/** Node platform of the desktop shell. */
		platform: string;
		/**
		 * Absolute path of a dropped `File`, or "" when it has none (a pasted
		 * blob, a synthetic test item). Electron 32 removed `File.path`, so this
		 * is the only way a drag-and-drop consumer learns where an item came
		 * from; the empty answer must be handled, not installed from.
		 */
		getDroppedFilePath(file: File): string;
		/** App-menu actions main owns: reload the window, or quit (which tears the
		 *  daemon down through the normal before-quit path). */
		appMenuAction?(action: "reload" | "quit"): Promise<boolean>;
		/** Listening ports on this machine (each with url / pid / command /
		 *  directory) — the "a server is already running" half of dev-server
		 *  discovery. `ok: false` means the platform scan itself was unavailable,
		 *  which must not read as "no servers". */
		listDevServers?(options?: { fresh?: boolean }): Promise<
			| {
					ok: true;
					servers: {
						port: number;
						url: string;
						pid: number | null;
						command: string;
						directory?: string;
						likelyDev?: boolean;
					}[];
			  }
			| { ok: false; reason: string }
		>;
		/** Liveness of one candidate URL, resolved in main (the renderer's CSP
		 *  blocks a page-level fetch). `status: null` = no answer at all. */
		probeDevServer?(url: string): Promise<{ status: number | null }>;
		probeDaemonPort(): Promise<number | null>;
		probeDaemonToken(): Promise<string | null>;
		showNotification?(
			title: string,
			body: string,
			options?: { silent?: boolean; tag?: string; sessionId?: string },
		): Promise<{ ok?: boolean; reason?: string } | undefined>;
		onNotificationFailed?(cb: (detail: { title: string; body: string; reason: string }) => void): () => void;
		onNotificationActivated?(cb: (detail: { sessionId?: string }) => void): () => void;
		startDaemon(port: number): Promise<number>;
		restartDaemon(port: number): Promise<number>;
		/**
		 * Restart the whole app (splash / connect-failure recovery). The shell
		 * relaunches only after the normal before-quit teardown, so an owned
		 * daemon is never orphaned by the restart.
		 */
		appRestart(): Promise<{ ok: boolean }>;
		/**
		 * Bundle shell-side logs, system facts, and the renderer's uncaught
		 * error ring into one report file and return its absolute path. Works
		 * while the daemon is unreachable — that is the point.
		 */
		diagnosticsExport(input: {
			errors: string[];
		}): Promise<{ ok: true; path: string } | { ok: false; error: string }>;
		openDirectory(): Promise<string | null>;
		/** Native multi-folder picker; absolute paths, [] when dismissed. */
		openDirectories?(): Promise<string[]>;
		/** Native file picker for a page's own purpose; absolute paths, empty
		 *  when dismissed. */
		openFiles?(input: { accept?: string[]; multiple?: boolean }): Promise<string[]>;
		/** Write text to a person-chosen path; `ok:false` covers a dismissal. */
		saveText?(input: { text: string; defaultName: string; accept?: string[] }): Promise<{
			ok: boolean;
			path?: string;
			error?: string;
		}>;
		/** Relocate the app data root; resolves { ok:true, root } | { ok:false, error }. */
		dataRootApply(picked: string): Promise<{ ok: true; root: string } | { ok: false; error: string }>;
		copyText(text: string): Promise<boolean>;
		readFileDataUrl(filePath: string): Promise<{ dataUrl?: string; error?: string }>;
		openWith(app: string, path: string): Promise<boolean>;
		listOpenInApps(): Promise<{ apps: OpenInApp[] }>;
		openExternal(url: string): Promise<void>;
		/** Computer-use overlay glow: ring the displays while the agent
		 *  drives the desktop (`computer` tool running). */
		computerGlow(on: boolean, accent?: string | null, label?: string | null): Promise<unknown>;
		/** Computer-use identity bar (#W326): holder snapshots for main. */
		computerHolders(entries: Array<Record<string, unknown>>, labels?: Record<string, string>): Promise<unknown>;
		/** Indicator Stop click forwarded from main: {action, botId}. */
		onCuaStopRequest(cb: (request: { action: string; botId: string | null }) => void): () => void;
		/** Computer-use overlay target: highlight one desktop input action
		 *  (window/element frame + action point) on the glow overlay. */
		glowTarget(event: unknown): Promise<unknown>;
		/** Managed in-app browser (right-pane tool): the page is a DOM
		 *  `<webview>` owned by the renderer (so menus/tooltips/handles layer
		 *  normally); main keeps the persistent partition and the loopback CDP
		 *  bridge the agent drives via `browser.gui`. */
		managedBrowserGetState(): Promise<ManagedBrowserState>;
		/** Address-bar navigation: main normalizes the address and applies the
		 *  risk policy, then loads it in the target peer. */
		managedBrowserNavigate(input: { url: string }): Promise<{ ok: boolean; url?: string; error?: string }>;
		managedBrowserClearData(mode: "cookies" | "all"): Promise<{ ok: boolean; error?: string }>;
		managedBrowserPrint(input: { tabId: string }): Promise<{ ok: boolean; error?: string }>;
		managedBrowserShowDownloads(): Promise<{ ok: boolean; error?: string }>;
		managedBrowserExtensionsList(): Promise<{ extensions: ManagedExtensionInfo[]; errors: string[] }>;
		managedBrowserExtensionsChoose(): Promise<{ candidate: ManagedExtensionCandidate | null }>;
		managedBrowserExtensionsInstall(input: { confirmed: boolean }): Promise<{
			ok: boolean;
			canceled?: boolean;
			alreadyInstalled?: boolean;
			extension?: ManagedExtensionCandidate;
		}>;
		managedBrowserExtensionsRemove(input: { id: string }): Promise<{ ok: boolean; error?: string }>;
		managedBrowserSaveScreenshot(input: {
			tabId: string;
		}): Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>;
		/** Interrupt the agent's in-flight operation on a tab (optional tabId). */
		managedBrowserStop(tabId?: string): Promise<unknown>;
		/** Stop automation without closing the agent tab or changing its page. */
		managedBrowserTakeover(tabId?: string): Promise<unknown>;
		/** Give an agent-controlled tab back (the user had taken it over). */
		managedBrowserHandBack(tabId: string): Promise<unknown>;
		/** Device preset for a tab: "phone"/"tablet" set a device UA (plus
		 *  client hints and touch) so the SITE serves its mobile document;
		 *  "fit"/"desktop" clear the identity. `viewport` emulates the layout
		 *  size (the host is transform-scaled, so the element's own size never
		 *  reaches the peer); `reload` re-requests the page so it re-serves. */
		managedBrowserSetDevice(input: {
			tabId: string;
			preset: string;
			reload?: boolean;
			viewport?: { width: number; height: number };
		}): Promise<{ ok: boolean; error?: string }>;
		/** Per-tab page zoom factor (0.25–3), independent of the device-preset
		 *  Emulation overrides (zcode zoom-control parity, shell design §3.2.1). */
		managedBrowserSetZoom(input: { tabId: string; zoom: number }): Promise<{ ok: boolean; error?: string }>;
		/** Tab residency: "frozen" pauses the page via CDP `Page.setWebLifecycleState`
		 *  (DOM + in-page state survive, no reload cost on thaw); "active" resumes. */
		managedBrowserSetLifecycle(input: {
			tabId: string;
			state: "frozen" | "active";
		}): Promise<{ ok: boolean; error?: string }>;
		managedBrowserConfirmResult(input: { requestId: string; allow: boolean }): Promise<{ ok: boolean }>;
		/** In-app upload card: open the OS picker with the page's accept filters. */
		managedBrowserPickUploadFiles(input: {
			accept?: string[];
			multiple?: boolean;
		}): Promise<{ paths: string[]; error?: string }>;
		/** In-app upload card decision (accept + picked paths / cancel). */
		managedBrowserUploadResult(input: {
			requestId: string;
			accepted: boolean;
			paths?: string[];
			reason?: string;
		}): Promise<{ ok: boolean }>;
		/** Renderer listeners are registered; main may send create-tab now. */
		managedBrowserHostReady(): Promise<unknown>;
		/** Peer lifecycle → main: the CDP bridge binds `webContents.fromId`. */
		managedBrowserGuestReady(input: { tabId: string; webContentsId: number }): Promise<unknown>;
		managedBrowserGuestGone(tabId: string): Promise<unknown>;
		managedBrowserActiveTab(tabId: string): Promise<unknown>;
		managedBrowserVisibility(visible: boolean): Promise<unknown>;
		/** 标注截图:整页可见区捕获(未合成/已销毁返回 null)。 */
		managedBrowserCapturePage(input: {
			webContentsId: number;
		}): Promise<{ mime: string; base64: string; width: number; height: number } | null>;
		onManagedBrowserState(cb: (state: ManagedBrowserState) => void): () => void;
		onManagedBrowserConfirm(cb: (input: ManagedBrowserConfirmRequest) => void): () => void;
		/** Site opened a picker, or the agent called tab.uploadFile. */
		onManagedBrowserUploadRequest(cb: (input: ManagedBrowserUploadRequest) => void): () => void;
		/** The shell's 60s decision window elapsed; close the card. */
		onManagedBrowserUploadDismiss(cb: (input: { requestId: string }) => void): () => void;
		/** Agent-created tab (CDP `Target.createTarget`): mount a `<webview>`.
		 *  The creating agent rides along when known; user/app tabs omit both. */
		onManagedBrowserCreateTab(
			cb: (input: { tabId: string; url: string; agentId?: string; agentName?: string }) => void,
		): () => void;
		onManagedBrowserSelectTab(cb: (input: { tabId: string }) => void): () => void;
		onManagedBrowserCloseTab(cb: (input: { tabId: string }) => void): () => void;
		/** Main-process powerMonitor "resume" (system sleep/wake): fires reliably
		 *  on wake where renderer visibilitychange/online may not. The renderer
		 *  uses it to recover the daemon connection proactively. */
		onPowerResume(cb: () => void): () => void;
		/** Lid-closed sleep prevention (daemon setting power.preventLidSleep):
		 *  the shell applies it to the machine so it survives daemon restarts.
		 *  `set` resolves the state that actually holds, plus `error` when the
		 *  platform refused. */
		lidSleepState(): Promise<{ enabled: boolean; supported: boolean }>;
		setLidSleep(enabled: boolean): Promise<{ enabled: boolean; supported: boolean; error?: string }>;
		/** Desktop custom-protocol OAuth callback URL (musepi://oauth/callback). */
		onOAuthCallback?(cb: (url: string) => void): () => void;
		/** Installed saved-app launchers (system/desktop) and app windows. */
		appInstall?: {
			list(): Promise<{
				available: boolean;
				canDesktop: boolean;
				apps: Array<{ id: string; name: string; path: string; desktop: boolean }>;
			}>;
			install(input: { id: string; name: string; iconPng?: Uint8Array }): Promise<{
				ok: boolean;
				error?: string;
				path?: string;
				app?: { id: string; name: string; path: string; desktop: boolean };
			}>;
			uninstall(id: string): Promise<{ ok: boolean; error?: string; removed?: string[] }>;
			addToDesktop(id: string): Promise<{ ok: boolean; error?: string; path?: string; already?: boolean }>;
			removeFromDesktop(id: string): Promise<{ ok: boolean; error?: string; removed?: string[] }>;
			cleanup(ids: string[]): Promise<{ ok: boolean; error?: string; removed?: string[] }>;
			openWindow(input: {
				appId: string;
				name: string;
				title?: string;
				renderer: string;
				artifactKind?: string;
				content: string;
				rev?: number;
				versionCount?: number;
			}): Promise<{ ok: boolean; error?: string; windowId?: number; updated?: boolean; appId?: string }>;
			onOpenApp?(cb: (payload: { id: string; window?: boolean }) => void): () => void;
		};
		/** Independent app window: payload main holds for this webContents. */
		appWindowPayload?(): Promise<unknown>;
		onAppWindowPayload?(cb: (payload: unknown) => void): () => void;
		dictationTarget: {
			setState(state: { focused: boolean; active: boolean }): Promise<void>;
			onToggle(cb: () => void): () => void;
		};
		dictationStatus?: () => Promise<{ enabled: boolean; accelerator: string; registered: boolean | null }>;
		dictationSetCapturing?: (capturing: boolean) => Promise<void>;
		dictationSync?: () => Promise<void>;
	};
}

interface ManagedBrowserConfirmRequest {
	requestId: string;
	url: string;
}

/** One in-app upload confirmation request from main. */
interface ManagedBrowserUploadRequest {
	requestId: string;
	mode: "site" | "agent";
	site: { host: string; url: string; title?: string };
	accept: string[];
	multiple: boolean;
	/** File names (agent mode) — the card never receives full paths. */
	names: string[];
}

interface ManagedBrowserActivity {
	id: string;
	action: string;
	summary: string;
	domain: string | null;
	status: string;
	tabId: string;
	at: number;
	/** Operator of the tab, when the create request named one. */
	agentId?: string;
	agentName?: string;
}

/** Everything main still owns about the panel: the CDP port, the running agent
 *  operation, and whether that operation should surface the panel. */
interface ManagedBrowserState {
	port: number | null;
	activity: ManagedBrowserActivity | null;
	busyTabIds: string[];
	/** Tabs the user took over; the agent's commands on them are refused. */
	userOwnedTabIds?: string[];
	agentActivity?: boolean;
}
