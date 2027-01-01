/**
 * Electron shell bridge (thin, typed) for the renderer: native directory
 * picker for the 添加项目 flow. The daemon bridge lives in
 * app.tsx (boot chain); this is only the dialog.
 */

import { t } from "../i18n/index.js";

/** Release channel the desktop updater follows (mirrors `update.channel`). */
export type UpdateChannel = "stable" | "beta";

/** One listening port, as main reports it. `directory` is the process's working
 *  directory when the platform can report it (lsof only); `command` is its
 *  process name. */
export interface DevServerListener {
	port: number;
	url: string;
	pid: number | null;
	command: string;
	directory?: string;
	/** Main's judgement that the process image is a dev runtime (node, bun,
	 *  python, a static server…). Windows has no cwd signal, so this is what
	 *  keeps a machine-wide port list behind the disclosure. */
	likelyDev?: boolean;
}

/** `ok: false` means the platform scan itself was unavailable — distinct from
 *  "scanned and found nothing", which must not be shown as a failure. */
export type DevServerScanResult = { ok: true; servers: DevServerListener[] } | { ok: false; reason: string };

export interface ElectronAPI {
	/** Node platform of the desktop shell ("" outside Electron). */
	platform?: string;
	probeDaemonPort(): Promise<number | null>;
	startDaemon(port: number): Promise<void>;
	restartDaemon(port: number): Promise<number>;
	/** Boot takeover gate: is the connected daemon an orphan we spawned
	 *  whose owning GUI is gone? (见 app.tsx tryUrl 所有权门) */
	daemonOrphaned?(): Promise<boolean>;
	/** Claim an orphaned daemon for this GUI so a graceful quit tears it
	 *  down; resolves true when adopted. */
	adoptDaemon?(): Promise<boolean>;
	openDirectory(): Promise<string | null>;
	/** Native folder picker with multi-select; absolute paths, [] when dismissed.
	 *  Optional because older shells only expose {@link openDirectory}. */
	openDirectories?(): Promise<string[]>;
	/** Open a directory in the OS file manager (Explorer/Finder/…). */
	openPath(path: string): Promise<{ ok: boolean; error?: string }>;
	copyText(text: string): Promise<boolean>;
	/** Picture-in-picture mini chat window (openchamber mini chat);
	 *  sessionId deep-links the window to that session. */
	openMiniChat(sessionId?: string): Promise<boolean>;
	openWith(app: string, path: string): Promise<boolean>;
	listOpenInApps(): Promise<{ apps: OpenInApp[] }>;
	openExternal(url: string): Promise<boolean>;
	readFileDataUrl(filePath: string): Promise<{ dataUrl?: string; error?: string }>;
	/** Full-screen capture (composer 截屏); { dataUrl } or { error }. */
	captureScreen(): Promise<{ dataUrl?: string; error?: string }>;
	/** Version of the running Electron shell, independent of the daemon. */
	getAppVersion(): Promise<string>;
	/** OTA check (electron-updater); null result = disabled. */
	checkUpdates(): Promise<UpdateCheckResult | null>;
	/** Mirror of the `update.channel` setting; resolves the channel in effect. */
	setUpdateChannel?(channel: UpdateChannel): Promise<{ channel: UpdateChannel }>;
	/** Mirror of the `update.autoRestart` setting (idle handoff policy). */
	setUpdateAutoRestart?(enabled: boolean): Promise<{ autoRestart: boolean }>;
	/** Current updater state (idle/checking/preparing/downloading/downloaded/error). */
	getUpdateState(): Promise<UpdaterState | null>;
	/** Download the detected update (progress via onUpdateState). */
	downloadUpdate(): Promise<boolean>;
	/** Manual install fallback: download + open the release installer. */
	downloadInstaller(url: string): Promise<UpdateInstallerResult>;
	/** Whether this build can install through electron-updater at all. */
	updaterOtaCapable(): Promise<boolean>;
	/** Release notes from update-manifest.json (main-process fetch, cached). */
	getUpdateNotes(): Promise<string | null>;
	/** Kill daemon + quitAndInstall (restart into the new version).
	 *  `confirmed` is the user's force-confirmation over live work. */
	installUpdate(confirmed?: boolean): Promise<UpdateInstallResult>;
	/** Flash the taskbar icon once (download ready while unfocused). */
	flashUpdateAttention(): Promise<void>;
	/** Startup auto-check notice; returns the unsubscribe function. */
	onUpdateAvailable(cb: (result: UpdateCheckResult) => void): () => void;
	/** Live updater state pushes; returns the unsubscribe function. */
	onUpdateState(cb: (state: UpdaterState) => void): () => void;
	/** Close behavior: true = close hides to tray; false/absent = close quits
	 *  and stops the owned daemon (default). 设置 → 常规「关闭窗口时最小化到托盘」。 */
	getCloseToTray?(): Promise<boolean>;
	/** App-menu actions main owns: reload the window, or quit (which tears the
	 *  daemon down through the normal before-quit path). */
	appMenuAction?(action: "reload" | "quit"): Promise<boolean>;
	/** Listening ports on this machine — see {@link listDevServers}. */
	listDevServers?(options?: { fresh?: boolean }): Promise<DevServerScanResult>;
	/** Liveness of one candidate URL — see {@link probeDevServer}. */
	probeDevServer?(url: string): Promise<{ status: number | null }>;
	setCloseToTray?(value: boolean): Promise<boolean>;
	/** Native file picker for a page's own purpose; absolute paths, empty when
	 *  dismissed. Not the browser upload handshake — that one refuses unless a
	 *  card is waiting for it. */
	openFiles?(input: { accept?: string[]; multiple?: boolean }): Promise<string[]>;
	/** Write text to a person-chosen path (bot export). */
	saveText?(input: { text: string; defaultName: string; accept?: string[] }): Promise<{
		ok: boolean;
		path?: string;
		error?: string;
	}>;
	/** Runtime managed-browser preferences: applied to open tabs and to tabs
	 *  created later (default zoom, UA, search engine, download policy). */
	managedBrowserSetPreferences?(input: ManagedBrowserPreferences): Promise<{ ok: boolean }>;
	/** In-app upload card: OS picker filtered by the page's accept list. */
	managedBrowserPickUploadFiles?(input: {
		accept?: string[];
		multiple?: boolean;
	}): Promise<{ paths: string[]; error?: string }>;
	/** In-app upload card decision (accept + picked paths / cancel). */
	managedBrowserUploadResult?(input: {
		requestId: string;
		accepted: boolean;
		paths?: string[];
		reason?: string;
	}): Promise<{ ok: boolean }>;
	/** Renderer listeners are registered; main may send create-tab now. */
	managedBrowserHostReady?(): Promise<unknown>;
	/** Peer lifecycle → main: the CDP bridge binds `webContents.fromId`. */
	managedBrowserGuestReady?(input: { tabId: string; webContentsId: number }): Promise<unknown>;
	managedBrowserGuestGone?(tabId: string): Promise<unknown>;
	managedBrowserActiveTab?(tabId: string): Promise<unknown>;
	managedBrowserVisibility?(visible: boolean): Promise<unknown>;
	/** Whole visible page capture (null when unsynthesized/destroyed). */
	managedBrowserCapturePage?(input: {
		webContentsId: number;
	}): Promise<{ mime: string; base64: string; width: number; height: number } | null>;
	managedBrowserSetLifecycle?(input: {
		tabId: string;
		state: "frozen" | "active";
	}): Promise<{ ok: boolean; error?: string }>;
	managedBrowserConfirmResult?(input: { requestId: string; allow: boolean }): Promise<{ ok: boolean }>;
	managedBrowserNavigate?(input: {
		url: string;
		tabId?: string;
	}): Promise<{ ok: boolean; url?: string; error?: string }>;
	managedBrowserClearData?(mode: "cookies" | "all"): Promise<{ ok: boolean; error?: string }>;
	managedBrowserPrint?(input: { tabId: string }): Promise<{ ok: boolean; error?: string }>;
	managedBrowserShowDownloads?(): Promise<{ ok: boolean; error?: string }>;
	managedBrowserSaveScreenshot?(input: {
		tabId: string;
	}): Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>;
	/** Interrupt the agent's in-flight operation on a tab (optional tabId). */
	managedBrowserStop?(tabId?: string): Promise<unknown>;
	/** Stop automation without closing the agent tab or changing its page. */
	managedBrowserTakeover?(tabId?: string): Promise<unknown>;
	/** Give an agent-controlled tab back (the user had taken it over). */
	managedBrowserHandBack?(tabId: string): Promise<unknown>;
	managedBrowserGetState(): Promise<ManagedBrowserState>;
	onManagedBrowserState(cb: (state: ManagedBrowserState) => void): () => void;
	onManagedBrowserConfirm(cb: (input: ManagedBrowserConfirmRequest) => void): () => void;
	/** Site opened a picker, or the agent called tab.uploadFile. */
	onManagedBrowserUploadRequest?(cb: (input: ManagedBrowserUploadRequest) => void): () => void;
	/** The shell's 60s decision window elapsed; close the card. */
	onManagedBrowserUploadDismiss?(cb: (input: { requestId: string }) => void): () => void;
	/** Agent-created tab (CDP `Target.createTarget`): mount a `<webview>`. */
	onManagedBrowserCreateTab(
		cb: (input: { tabId: string; url: string; agentId?: string; agentName?: string }) => void,
	): () => void;
	onManagedBrowserSelectTab(cb: (input: { tabId: string }) => void): () => void;
	onManagedBrowserCloseTab(cb: (input: { tabId: string }) => void): () => void;
	/** Absolute path of a dropped `File` ("" when it has none — synthetic/pasted). */
	getDroppedFilePath?(file: File): string;
	/** Global-dictation target reporting for the shell's toggle shortcut. */
	dictationTarget?: {
		setState(state: { focused: boolean; active: boolean }): Promise<void>;
		onToggle(cb: () => void): () => void;
	};
	dictationStatus?: () => Promise<{ enabled: boolean; accelerator: string; registered: boolean | null }>;
	dictationSetCapturing?: (capturing: boolean) => Promise<void>;
	dictationSync?: () => Promise<void>;
}

/** One agent activity ledger entry (main-owned), as pushed to the renderer. */
export interface ManagedBrowserActivity {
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

/** One in-app download/upload confirmation request from main. */
export interface ManagedBrowserConfirmRequest {
	requestId: string;
	url: string;
}

/** One in-app upload confirmation request from main. */
export interface ManagedBrowserUploadRequest {
	requestId: string;
	mode: "site" | "agent";
	site: { host: string; url: string; title?: string };
	accept: string[];
	multiple: boolean;
	/** File names (agent mode) — the card never receives full paths. */
	names: string[];
}

/** Everything main still owns about the panel: the CDP port, the running agent
 *  operation, and whether that operation should surface the panel. */
export interface ManagedBrowserState {
	port: number | null;
	activity: ManagedBrowserActivity | null;
	busyTabIds: string[];
	/** Tabs the user took over; the agent's commands on them are refused. */
	userOwnedTabIds?: string[];
	/** Tabs currently emitting audio (HTML5 media or Web Audio). */
	audibleTabIds?: string[];
	agentActivity?: boolean;
}

/** Managed-browser runtime preferences (设置 → 浏览器). Every field is
 *  optional: main keeps its previous value for an omitted field. */
export interface ManagedBrowserPreferences {
	/** Default page zoom (0.25–3) for tabs without a per-tab override. */
	zoom?: number;
	/** Custom user agent; "" restores the engine default. */
	userAgent?: string;
	/** Address-bar search engine: google, bing, duckduckgo or baidu. */
	searchEngine?: string;
	download?: {
		/** Prompt for a destination on user downloads. */
		askWhereToSave?: boolean;
		/** Download folder; "" uses the system Downloads folder. */
		dir?: string;
		/** Agent download size cap in bytes (agent tabs only). */
		maxBytes?: number;
	};
}

/** Classified updater failure (main process update-logic.cjs → renderer).
 *  `kind` is the stable {check|download|install}×{network|other} enum the
 *  UI maps to localized copy; `message` is the raw error text and
 *  `technicalDetails` the stack — both fold into the 技术详情 section. */
export interface UpdateErrorInfo {
	kind: "check" | "check-network" | "download" | "download-network" | "install" | "install-network";
	message: string;
	technicalDetails?: string;
}

/** Why the idle restart is holding (work kinds) or refused (handoff failures). */
type UpdateRestartBlocker =
	| "active-sessions"
	| "queued-messages"
	| "running-jobs"
	| "pending-approvals"
	| "scheduled-reminders"
	| "unknown"
	| "busy"
	| "tasks-unavailable"
	| "tasks-changed"
	| "stop-failed"
	| "handoff-failed"
	| "attempts-exhausted";

/** Idle-restart progress for a downloaded package (main-process watchdog). */
export interface UpdateRestartProgress {
	/** An idle watchdog is armed and hands off on its own. */
	auto: boolean;
	status: "idle" | "waiting" | "installing" | "blocked";
	/** Sessions, background jobs and approvals still running. */
	inFlight: number;
	/** Armed scheduled reminders the restart would drop. */
	scheduled?: number;
	blockers: UpdateRestartBlocker[];
}

/** Live updater state (main process electron-updater → renderer contract).
 *  `preparing` covers the click → first-byte gap (feed resolve + TTFB) where
 *  electron-updater emits no download-progress yet; `available` is an
 *  explicit phase (update detected, not yet downloading); `verifying`
 *  covers download-progress ≥100% → update-downloaded. */
export interface UpdaterState {
	status: "idle" | "available" | "checking" | "preparing" | "downloading" | "verifying" | "downloaded" | "error";
	/** "ota" = Squirrel/electron-updater; "installer" = manual dmg/exe download. */
	mode?: "ota" | "installer";
	version?: string | null;
	progress?: { percent: number; transferred: number; total: number; bytesPerSecond: number };
	/** Structured failure (UpdateErrorInfo); null when no failure is recorded. */
	error?: UpdateErrorInfo | null;
	/** Absolute path of a downloaded manual installer (mode "installer"). */
	installerPath?: string | null;
	/** Idle handoff progress; absent on shells that predate the watchdog. */
	restart?: UpdateRestartProgress;
}

/** An app the current folder can be opened with (openchamber open-in). */
export interface OpenInApp {
	id: string;
	label: string;
	appName: string;
	/** base64 PNG data URL of the app's real icon (empty when unavailable). */
	iconDataUrl: string;
}

/** Result of an update check (updater.cjs → renderer contract). */
export interface UpdateCheckResult {
	enabled?: boolean;
	newer?: boolean;
	current?: string;
	latest?: string;
	/** Direct download URL from the release manifest (may be empty). */
	url?: string;
	/**
	 * false ⇒ this build cannot install an update through electron-updater
	 * (macOS ad-hoc signature: Squirrel's cdhash requirement never matches a
	 * freshly built update). The UI must offer the manual installer instead.
	 */
	otaCapable?: boolean;
	notes?: string | null;
	/** Raw failure message (folded into the 技术详情 section, never naked). */
	error?: string;
	/** Classified failure kind → localized copy via UPDATE_ERROR_BODY_KEYS. */
	errorKind?: UpdateErrorInfo["kind"];
	/** True when the release ships no update metadata for this platform/channel
	 *  (404 on latest.yml) — "nothing to update to", not a network failure. */
	missingFeed?: boolean;
	reason?: string;
}

/** Result of the manual installer download. */
export interface UpdateInstallerResult {
	ok: boolean;
	/** Absolute path of the downloaded installer (when ok). */
	path?: string;
	error?: string;
}

/** Result of updater-install: ok=true → app is restarting into the new
 *  version; ok=false + needsConfirmation → live work is running and the
 *  user must force-confirm stopping it; ok=false + error → the installer
 *  rejected the update (signature failure, disabled Squirrel session) and
 *  the app is still running. */
export interface UpdateInstallResult {
	ok: boolean;
	error?: string;
	/** Host refused because work is in flight and no confirmation was given. */
	needsConfirmation?: boolean;
	/** In-flight work count at refusal time (force-confirm body copy). */
	inFlight?: number;
}

export function isElectron(): boolean {
	return typeof window !== "undefined" && "electronAPI" in window;
}

/** Desktop shell platform ("darwin" | "win32" | "linux"), or "" when
 *  running outside Electron (plain browser / web build). */
export function shellPlatform(): string {
	if (!isElectron()) return "";
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	return (electronAPI?.platform ?? "").toLowerCase();
}

/** Close behavior (设置 → 常规「关闭窗口时最小化到托盘」): true = close
 *  hides to tray; false = close quits and stops the owned daemon. Resolves
 *  false outside Electron or when the bridge predates the API. */
export async function getCloseToTray(): Promise<boolean> {
	if (!isElectron()) return false;
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		return (await electronAPI.getCloseToTray?.()) === true;
	} catch {
		return false;
	}
}

/** Persist the close behavior (see getCloseToTray). No-op outside Electron. */
export async function setCloseToTray(value: boolean): Promise<void> {
	if (!isElectron()) return;
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		await electronAPI.setCloseToTray?.(value);
	} catch {
		// Best-effort — the toggle already shows the new state.
	}
}

/** Listening ports on this machine. Outside Electron, or with a bridge that
 *  predates the API, this reports `ok: false` so the caller can say port
 *  discovery is unavailable instead of "no dev servers". */
export async function listDevServers(options?: { fresh?: boolean }): Promise<DevServerScanResult> {
	if (!isElectron()) return { ok: false, reason: "not-electron" };
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		return (await electronAPI.listDevServers?.(options)) ?? { ok: false, reason: "bridge-unavailable" };
	} catch {
		return { ok: false, reason: "scan-failed" };
	}
}

/** Liveness of one candidate. A 4xx still means something is serving there, so
 *  only `null` (no answer) counts as down. */
export async function probeDevServer(url: string): Promise<number | null> {
	if (!isElectron()) return null;
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		return (await electronAPI.probeDevServer?.(url))?.status ?? null;
	} catch {
		return null;
	}
}

/** Push managed-browser runtime preferences to main (see
 *  ManagedBrowserPreferences). No-op outside Electron or on an older shell. */
export async function setManagedBrowserPreferences(preferences: ManagedBrowserPreferences): Promise<void> {
	if (!isElectron()) return;
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		await electronAPI.managedBrowserSetPreferences?.(preferences);
	} catch {
		// Best-effort — the pane keeps working with main's defaults.
	}
}

/** True when this document is an HTTP(S) page without the Electron preload. */
function isHostedBrowser(): boolean {
	if (typeof window === "undefined" || isElectron()) return false;
	const protocol = window.location?.protocol;
	return protocol === "http:" || protocol === "https:";
}

/** Ask for an absolute path on the daemon host. A native picker would list
 *  the laptop's files, which the remote daemon cannot open. */
function promptHostPath(kind: "directory" | "file"): string | null {
	if (!isHostedBrowser() || typeof window.prompt !== "function") return null;
	const typed = window
		.prompt(kind === "directory" ? t("shell.webHostDirectoryPrompt") : t("shell.webHostFilePrompt"), "")
		?.trim();
	return typed ? typed : null;
}

/** Native folder picker; in a hosted browser, prompt for a host path. */
export async function pickDirectory(): Promise<string | null> {
	if (!isElectron()) return promptHostPath("directory");
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		return await electronAPI.openDirectory();
	} catch {
		return null;
	}
}

/**
 * Native multi-folder picker; [] when canceled, running outside Electron, or
 * on an older shell that only exposes the single-folder bridge. Absolute
 * paths only, deduped in order.
 */
export async function pickDirectories(): Promise<string[]> {
	if (!isElectron()) {
		const one = promptHostPath("directory");
		return one ? [one] : [];
	}
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		if (typeof electronAPI.openDirectories === "function") {
			const picked = await electronAPI.openDirectories();
			return Array.isArray(picked)
				? [...new Set(picked.filter((path): path is string => typeof path === "string" && path.trim().length > 0))]
				: [];
		}
		const one = await electronAPI.openDirectory();
		return typeof one === "string" && one.trim() ? [one] : [];
	} catch {
		return [];
	}
}

/**
 * Native file picker for a PAGE's own purpose (the bot import).
 *
 * Not `pickUploadFiles`: that one belongs to the managed browser's upload
 * handshake and refuses unless a card is already waiting. Returns absolute
 * paths, or an empty list when dismissed or when running outside Electron.
 */
export async function pickFile(input: { accept?: string[]; multiple?: boolean }): Promise<string[]> {
	if (!isElectron()) {
		const one = promptHostPath("file");
		return one ? [one] : [];
	}
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		const result = await electronAPI.openFiles?.(input);
		return Array.isArray(result) ? result : [];
	} catch {
		return [];
	}
}

/**
 * Write text to a path the person picks (bot export). The mirror of
 * {@link pickFile}: both are the page's own purpose, not the browser's upload
 * handshake. `ok: false` covers a dismissed dialog as well as a write failure,
 * so a caller that only cares "did it land" needs one check.
 */
export async function saveText(input: {
	text: string;
	defaultName: string;
	accept?: string[];
}): Promise<{ ok: boolean; path?: string; error?: string }> {
	if (!isElectron()) {
		if (!isHostedBrowser()) return { ok: false };
		try {
			const blob = new Blob([input.text], { type: "text/plain;charset=utf-8" });
			const url = URL.createObjectURL(blob);
			const anchor = document.createElement("a");
			anchor.href = url;
			anchor.download = input.defaultName || "download.txt";
			anchor.rel = "noopener";
			document.body.appendChild(anchor);
			anchor.click();
			anchor.remove();
			URL.revokeObjectURL(url);
			return { ok: true, path: input.defaultName };
		} catch (error) {
			return { ok: false, error: error instanceof Error ? error.message : String(error) };
		}
	}
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		return (await electronAPI.saveText?.(input)) ?? { ok: false };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

/**
 * Native file picker for the in-app upload card. `accept` comes from the
 * page's input so the OS dialog filters the same types; the returned paths are
 * absolute (empty when canceled or running in a browser).
 */
export async function pickUploadFiles(input: { accept?: string[]; multiple?: boolean }): Promise<string[]> {
	if (!isElectron()) return [];
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		const result = await electronAPI.managedBrowserPickUploadFiles?.(input);
		return result?.paths ?? [];
	} catch {
		return [];
	}
}

/** Answer a waiting upload card; no-op outside Electron or on an older shell. */
export async function answerUploadRequest(input: {
	requestId: string;
	accepted: boolean;
	paths?: string[];
	reason?: string;
}): Promise<void> {
	if (!isElectron()) return;
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		await electronAPI.managedBrowserUploadResult?.(input);
	} catch {
		// Best-effort — main times the request out on its own.
	}
}

/**
 * Restart the daemon (instance menu 重启 daemon): the Electron main kills
 * the current listener and spawns a fresh `musepi serve` from the CURRENT
 * code. Resolves the new port once the listener is up. A GUI relaunch
 * alone never refreshes the daemon (it is detached and reused by design).
 */
export async function restartDaemon(port: number): Promise<number | null> {
	if (!isElectron()) return null;
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		return await electronAPI.restartDaemon(port);
	} catch {
		return null;
	}
}

/** Project name derived from a folder path (basename). */
export function projectName(path: string): string {
	const parts = path.split(/[/\\]/).filter(Boolean);
	return parts.at(-1) ?? path;
}

/** Open a folder in the OS file manager. Uses `shell.openPath`, which opens
 *  the directory itself (Explorer/Finder/file manager) on every platform.
 *  Returns false when the bridge is unavailable or the OS refused the path. */
export async function openPathInFileManager(target: string): Promise<boolean> {
	if (!isElectron()) return copyToClipboard(target);
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		const result = await electronAPI.openPath(target);
		return result?.ok !== false;
	} catch {
		return false;
	}
}

/** Clipboard write (openchamber copy-path): Electron IPC, then the
 *  HarmonyOS shell's native pasteboard (ArkWeb's Clipboard API is
 *  gesture/permission-bound there and refuses copy buttons), then the
 *  async Clipboard API (web hosts and tests), then the legacy
 *  execCommand fallback. */
export async function copyToClipboard(text: string): Promise<boolean> {
	if (isElectron()) {
		const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
		try {
			return await electronAPI.copyText(text);
		} catch {
			// fall through to the DOM path
		}
	}
	const harmony = (window as unknown as { harmonyNative?: { setClipboard?: (t: string) => Promise<boolean> } })
		.harmonyNative;
	if (typeof harmony?.setClipboard === "function") {
		try {
			if (await harmony.setClipboard(text)) return true;
			// false resolves (never rejects) — fall through to the DOM path
		} catch {
			// fall through to the DOM path
		}
	}
	const clipboard = (navigator as Navigator & { clipboard?: Clipboard }).clipboard;
	if (clipboard?.writeText) {
		try {
			await clipboard.writeText(text);
			return true;
		} catch {
			// permission/gesture refused — try the DOM path
		}
	}
	try {
		const ta = document.createElement("textarea");
		ta.value = text;
		ta.style.position = "fixed";
		ta.style.opacity = "0";
		document.body.appendChild(ta);
		ta.select();
		const ok = document.execCommand("copy");
		ta.remove();
		return ok;
	} catch {
		return false;
	}
}

/** Picture-in-picture mini chat window (openchamber mini chat);
 *  sessionId deep-links the window to that session. A hosted browser opens
 *  the same `?mini=1` surface in a new tab. */
export async function openMiniChat(sessionId?: string): Promise<boolean> {
	if (!isElectron()) {
		if (!isHostedBrowser() || typeof window.open !== "function") return false;
		try {
			const url = new URL(window.location.href);
			url.searchParams.set("mini", "1");
			if (sessionId) url.searchParams.set("session", sessionId);
			else url.searchParams.delete("session");
			return window.open(url.toString(), "_blank", "noopener") !== null;
		} catch {
			return false;
		}
	}
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		return await electronAPI.openMiniChat(sessionId);
	} catch {
		return false;
	}
}

/**
 * Open a URL in the default browser (project-actions preview parity).
 * Electron: shell.openExternal; browser fallback: window.open.
 */
export async function openExternalUrl(url: string): Promise<boolean> {
	if (isElectron()) {
		const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
		try {
			return await electronAPI.openExternal(url);
		} catch {
			// fall through to window.open
		}
	}
	window.open(url, "_blank", "noopener");
	return true;
}
/** Running shell version; null in the browser or when the bridge is unavailable. */
export async function getShellVersion(): Promise<string | null> {
	if (!isElectron()) return null;
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		return (await electronAPI.getAppVersion()) || null;
	} catch {
		return null;
	}
}

/** Manual check from settings (GeneralSection 检查更新). */
export function checkAppUpdates(): Promise<UpdateCheckResult | null> {
	if (!isElectron()) return Promise.resolve(null);
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	return electronAPI.checkUpdates();
}

/**
 * Point the desktop updater at a release channel (mirror of the daemon-side
 * `update.channel` setting). Resolves the channel actually in effect: a beta
 * build stays on beta even when asked for stable, because its version is
 * already newer than the stable line. Absent on older shells → no-op.
 */
export async function setUpdateChannel(channel: UpdateChannel): Promise<UpdateChannel> {
	if (!isElectron()) return channel;
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		const result = await electronAPI.setUpdateChannel?.(channel);
		return result?.channel === "beta" ? "beta" : "stable";
	} catch {
		return channel;
	}
}

/**
 * Mirror the daemon-side `update.autoRestart` setting into the shell's idle
 * watchdog. A downloaded package arms or disarms immediately.
 */
export async function setUpdateAutoRestart(enabled: boolean): Promise<boolean> {
	if (!isElectron()) return enabled;
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		const result = await electronAPI.setUpdateAutoRestart?.(enabled === true);
		return result?.autoRestart === true;
	} catch {
		return enabled;
	}
}

/**
 * Subscribe to the launch auto-check notice (main.cjs pushes
 * "update-available" ~12s after boot). Outside Electron this is a no-op
 * subscription so useEffect can return it directly.
 */
export function onUpdateAvailable(cb: (result: UpdateCheckResult) => void): () => void {
	if (!isElectron()) return () => {};
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	return electronAPI.onUpdateAvailable?.(cb) ?? (() => {});
}

/** Live updater state pushes (idle/checking/preparing/downloading/downloaded/error). */
export function onUpdateState(cb: (state: UpdaterState) => void): () => void {
	if (!isElectron()) return () => {};
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	return electronAPI.onUpdateState?.(cb) ?? (() => {});
}

/** Current updater state snapshot (idle/available/checking/preparing/
 *  downloading/verifying/downloaded/error). */
export async function getUpdateState(): Promise<UpdaterState | null> {
	if (!isElectron()) return null;
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		return await electronAPI.getUpdateState();
	} catch {
		return null;
	}
}

/** Download the detected update (progress via onUpdateState). */
export function downloadUpdate(): Promise<boolean> {
	if (!isElectron()) return Promise.resolve(false);
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	return electronAPI.downloadUpdate();
}

/**
 * Manual install fallback: download the release installer (dmg on macOS) into
 * the Downloads folder and open it. Used when the running build cannot OTA —
 * an ad-hoc signed macOS app's designated requirement is a cdhash that no
 * freshly built update matches, so Squirrel always refuses to install.
 */
export function downloadInstaller(url: string): Promise<UpdateInstallerResult> {
	if (!isElectron() || !url) return Promise.resolve({ ok: false, error: "not in electron" });
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	return electronAPI.downloadInstaller(url);
}

/** Whether this build can install updates through electron-updater at all. */
export async function updaterOtaCapable(): Promise<boolean> {
	if (!isElectron()) return false;
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		return (await electronAPI.updaterOtaCapable()) === true;
	} catch {
		// Unknown ⇒ keep the OTA path (never remove a working button on a probe failure).
		return true;
	}
}

/** Release notes from update-manifest.json (cached main-process fetch; null
 *  when the asset is missing, offline, or the manifest ships no notes). */
export async function getUpdateNotes(): Promise<string | null> {
	if (!isElectron()) return null;
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		return (await electronAPI.getUpdateNotes()) ?? null;
	} catch {
		return null;
	}
}

/** Kill daemon + quitAndInstall (restart into the new version). */
export function installUpdate(confirmed?: boolean): Promise<UpdateInstallResult> {
	if (!isElectron()) return Promise.resolve({ ok: false, error: "not in electron" });
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	return electronAPI.installUpdate(confirmed === true);
}

/** Flash the taskbar icon once (download ready while the window is
 *  unfocused; no-op outside Electron). */
export async function flashUpdateAttention(): Promise<void> {
	if (!isElectron()) return;
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		await electronAPI.flashUpdateAttention();
	} catch {
		// attention is best-effort
	}
}

/** Open a directory with a specific app (Finder, VS Code, …). A hosted
 *  browser cannot launch host apps, so it copies the path instead. */
export async function openWith(app: string, dir: string): Promise<boolean> {
	if (!isElectron()) return dir ? copyToClipboard(dir) : false;
	if (!dir) return false;
	const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
	try {
		return await electronAPI.openWith(app, dir);
	} catch {
		return false;
	}
}

/**
 * Installed apps for the open-in capsule (openchamber openInAppsStore
 * parity). Electron: real icons via app.getFileIcon. Browser fallback: the
 * known list without icons, so the capsule still renders.
 */
export async function listOpenInApps(): Promise<OpenInApp[]> {
	if (isElectron()) {
		const { electronAPI } = window as unknown as { electronAPI: ElectronAPI };
		try {
			return (await electronAPI.listOpenInApps()).apps;
		} catch {
			// fall through to the static list
		}
	}
	return [
		{ id: "finder", label: "Finder", appName: "Finder", iconDataUrl: "" },
		{ id: "terminal", label: "Terminal", appName: "Terminal", iconDataUrl: "" },
		{ id: "vscode", label: "Visual Studio Code", appName: "Visual Studio Code", iconDataUrl: "" },
		{ id: "cursor", label: "Cursor", appName: "Cursor", iconDataUrl: "" },
		{ id: "iterm", label: "iTerm", appName: "iTerm", iconDataUrl: "" },
	];
}
