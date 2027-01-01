/**
 * Electron preload — exposes the daemon lifecycle bridge to the sandboxed
 * renderer as `window.electronAPI` (the renderer checks for it to decide
 * it is running inside the desktop shell, replacing the old isTauri()).
 */
"use strict";

const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
	/** Node platform of the desktop shell ("darwin" | "win32" | "linux") —
	 *  gates macOS-only features (haptics, native window glass). */
	platform: process.platform,
	/** Opt-in startup tracing; read-only in the sandboxed renderer. */
	startupPerf: process.env.MUSEPI_STARTUP_PERF === "1",
	startupMark: (phase) => ipcRenderer.send("startup-mark", phase),
	daemonPort: (() => {
		const value = Number(process.env.MUSEPI_GUI_DAEMON_PORT);
		return Number.isInteger(value) && value > 0 && value <= 65535 ? value : null;
	})(),
	/**
	 * Absolute path of a dropped `File`, or "" when it has none.
	 *
	 * Electron 32 removed `File.path` from the renderer, so a drag-and-drop
	 * consumer has no way to learn where an item came from. `webUtils` lives in
	 * the preload because it is the only context that can read the path off a
	 * `File` object built in the renderer.
	 *
	 * The empty-string answer is for a `File` that has no filesystem path — a
	 * blob from a paste or a synthetic item from a test — which a caller must
	 * handle rather than treat as a path to install from.
	 */
	getDroppedFilePath: (file) => {
		try {
			return webUtils.getPathForFile(file);
		} catch {
			return "";
		}
	},
	/** Port of a running daemon (ws.port file), or null. */
	probeDaemonPort: () => ipcRenderer.invoke("daemon-probe"),
	/** Per-boot loopback daemon WebSocket token (ws.token), or null. */
	probeDaemonToken: () => ipcRenderer.invoke("daemon-ws-token"),
	/** Cheap TCP check before attempting a WebSocket handshake: a closed port
	 *  makes the handshake wait for its timeout, which sits on the boot path. */
	daemonPortOpen: (port) => ipcRenderer.invoke("daemon-port-open", port),
	/** GUI package version (OTA/发布一致性比对,见 app.tsx boot)。 */
	getAppVersion: () => ipcRenderer.invoke("app-version"),
	/** Restart the whole app (splash / connect-failure recovery). The shell
	 *  relaunches only after the normal before-quit daemon teardown. */
	appRestart: () => ipcRenderer.invoke("app-restart"),
	/** Bundle shell logs + system info + the renderer error ring into one
	 *  report file; resolves { ok:true, path } | { ok:false, error }. Works
	 *  with the daemon unreachable (that is when it is needed). */
	diagnosticsExport: (input) => ipcRenderer.invoke("diagnostics-export", input),
	/** Close behavior (设置 → 常规): true = close hides to tray, app keeps
	 *  running; false/absent = close quits and the before-quit path stops the
	 *  owned daemon. Default false. */
	getCloseToTray: () => ipcRenderer.invoke("window-behavior:get"),
	/** App-menu actions: reload the window, or quit (main owns daemon teardown). */
	appMenuAction: (action) => ipcRenderer.invoke("window-behavior:app-action", action),
	/** Dev-server discovery: listening ports on this machine, and a liveness
	 *  probe for one URL. Both read-only; main owns the OS commands and the
	 *  request the renderer's CSP would otherwise block. */
	listDevServers: (options) => ipcRenderer.invoke("dev-servers:list", options),
	probeDevServer: (url) => ipcRenderer.invoke("dev-servers:probe", url),
	/** Visual-audit only (main refuses unless MUSEPI_VISUAL_AUDIT=1). */
	setWindowSize: (width, height) => ipcRenderer.invoke("window-behavior:set-size", { width, height }),
	setCloseToTray: (value) => ipcRenderer.invoke("window-behavior:set-close-to-tray", value === true),
	/** Spawn `musepi serve --port` and resolve once the listener is up. */
	startDaemon: (port) => ipcRenderer.invoke("daemon-start", port),
	/** Restart the daemon: kill the current listener, spawn fresh code,
	 *  resolve once the new listener is up (instance menu 重启 daemon). */
	restartDaemon: (port) => ipcRenderer.invoke("daemon-restart", port),
	/** Is the connected daemon an orphan we spawned (owner GUI gone)?
	 *  Boot takeover gate — see app.tsx tryUrl. */
	daemonOrphaned: () => ipcRenderer.invoke("daemon-orphaned"),
	/** Claim an orphaned daemon for this GUI so a graceful quit tears it
	 *  down (working sessions keep running; ownership moves, the daemon
	 *  does not restart). Resolves true when adopted. */
	adoptDaemon: () => ipcRenderer.invoke("daemon-adopt"),
	/** Lid-closed sleep prevention (daemon setting power.preventLidSleep).
	 *  The shell owns the machine-side effect so it survives daemon restarts;
	 *  `set` resolves { enabled, supported, error? } with the state that
	 *  actually holds. */
	lidSleepState: () => ipcRenderer.invoke("desktop-lid-sleep:state"),
	setLidSleep: enabled => ipcRenderer.invoke("desktop-lid-sleep:set", enabled === true),
	/** Relocate the app data root (设置 → 常规 → 数据存储路径): picks a
	 *  parent folder, copies the current root into `<picked>/.musepi`,
	 *  persists the override, respawns the daemon with PI_CONFIG_DIR.
	 *  Resolves { ok:true, root } or { ok:false, error }. */
	dataRootApply: (picked) => ipcRenderer.invoke("data-root-apply", picked),
	/** Native folder picker (ZCode "打开文件夹"); resolves the path or null. */
	openDirectory: () => ipcRenderer.invoke("dialog-open-directory"),
	/** Native multi-folder picker (bot workspaces); resolves absolute paths, [] when dismissed. */
	openDirectories: () => ipcRenderer.invoke("dialog-open-directories"),
	/** Native FILE picker for a page's own purpose (bot import): filtered by
	 *  `accept`, absolute paths, empty when dismissed. Not the browser upload
	 *  handshake — that one refuses unless a card is waiting for it. */
	openFiles: (input) => ipcRenderer.invoke("dialog-open-files", input),
	/** Write text to a path the person picks (bot export). Resolves
	 *  `{ ok, path?, error? }`; `ok: false` also covers a dismissed dialog. */
	saveText: (input) => ipcRenderer.invoke("dialog-save-text", input),
	/** Reveal a directory in the OS file manager (路径来自 daemon 报告)。 */
	openPath: (dirPath) => ipcRenderer.invoke("shell-open-path", dirPath),
	/** Clipboard write (openchamber copy-path action). */
	copyText: (text) => ipcRenderer.invoke("clipboard-write", text),
	/** Open a picture-in-picture mini chat window; optional session id
	 *  deep-links the window to that session (?mini=1&session=<id>). */
	openMiniChat: (sessionId) => ipcRenderer.invoke("mini-chat-open", sessionId),
	/** Open a directory in a specific app (openchamber open-in). */
	openWith: (app, path) => ipcRenderer.invoke("open-with", { app, path }),
	/** Installed apps for the open-in capsule, with real icons. */
	listOpenInApps: () => ipcRenderer.invoke("open-in-apps"),
	/** Open a URL in the default browser (project-actions preview). */
	openExternal: (url) => ipcRenderer.invoke("open-external", url),
	/** Tree-sitter syntax highlight (main-process natives); ANSI lines or null. */
	highlightCode: (code, lang, colors) => ipcRenderer.invoke("gui-highlight", code, lang, colors),
	/** Local image file → data URL (markdown ![](/abs/path)); { dataUrl } or { error }. */
	readFileDataUrl: (filePath) => ipcRenderer.invoke("gui-read-file-data-url", filePath),
	/** Full-screen capture (composer 截屏): primary display as a PNG data
	 *  URL; { dataUrl } or { error }. The annotate board opens on the shot. */
	captureScreen: () => ipcRenderer.invoke("screen-capture"),
	/** System notification (main-process Notification — the renderer HTML5
	 *  API does not surface on macOS). Resolves { ok } or { ok:false }. */
	showNotification: (title, body, options) =>
		ipcRenderer.invoke("notification-show", {
			title,
			body,
			silent: options?.silent === true,
			tag: typeof options?.tag === "string" ? options.tag : undefined,
			sessionId: typeof options?.sessionId === "string" ? options.sessionId : undefined,
		}),
	/** Main-process delivery failure (macOS unsigned apps). { reason } */
	onNotificationFailed: (cb) => {
		const listener = (_e, detail) => cb(detail);
		ipcRenderer.on("notification-failed", listener);
		return () => ipcRenderer.removeListener("notification-failed", listener);
	},
	/** Click on a session-scoped OS notification. { sessionId } */
	onNotificationActivated: (cb) => {
		const listener = (_e, detail) => cb(detail);
		ipcRenderer.on("notification-activated", listener);
		return () => ipcRenderer.removeListener("notification-activated", listener);
	},
	/** Window glass on/off (true = native vibrancy, false = opaque); style is
	 *  "light" | "dark" and selects the bright/dim material + opaque base;
	 *  optional overlay carries theme-derived titleBarOverlay hex colors. */
	setWindowGlass: (enabled, style, overlay) => ipcRenderer.invoke("gui-vibrancy", enabled, style, overlay),
	/** Haptic tap (macOS Taptic Engine) — pattern 0 generic / 1 alignment /
	 *  2 level-change; no-op on platforms without a haptic device. */
	haptic: (pattern) => ipcRenderer.invoke("haptic", pattern),
	/** Spatial continuity: unified global light angle broadcast from main process (~30Hz, 0 IPC at idle). */
	onSpatialLight: cb => {
		const listener = (_e, payload) => cb(payload);
		ipcRenderer.on("spatial:light", listener);
		return () => ipcRenderer.removeListener("spatial:light", listener);
	},
	/** Spatial continuity: cross-window photon handoff arrival into this window. */
	onSpatialHandoff: cb => {
		const listener = (_e, payload) => cb(payload);
		ipcRenderer.on("spatial:handoff", listener);
		return () => ipcRenderer.removeListener("spatial:handoff", listener);
	},
	/** Spatial continuity: emit a photon handoff from the calling companion window to the main window. */
	emitSpatialHandoff: payload => ipcRenderer.send("spatial:handoff", payload),
	/** OTA: check for updates (electron-updater; null result = disabled). */
	checkUpdates: () => ipcRenderer.invoke("updater-check"),
	/** OTA: follow the stable or beta channel (mirror of `update.channel`). */
	setUpdateChannel: channel => ipcRenderer.invoke("updater-set-channel", channel),
	/** OTA: restart automatically once live work settles (mirror of `update.autoRestart`). */
	setUpdateAutoRestart: enabled => ipcRenderer.invoke("updater-set-auto-restart", enabled),
	/** OTA: current updater state (idle/checking/preparing/downloading/downloaded/error). */
	getUpdateState: () => ipcRenderer.invoke("updater-state"),
	/** OTA: download the detected update (progress via onUpdateState). */
	downloadUpdate: () => ipcRenderer.invoke("updater-download"),
	/**
	 * Manual install fallback: download the release installer (dmg on macOS,
	 * exe on Windows) into Downloads and open it. Used when the running build
	 * cannot OTA (ad-hoc signed macOS app).
	 */
	downloadInstaller: (url) => ipcRenderer.invoke("updater-download-installer", url),
	/** Whether this build can install an update through electron-updater at all. */
	updaterOtaCapable: () => ipcRenderer.invoke("updater-ota-capable"),
	/** OTA: release notes from update-manifest.json (main-process fetch, cached). */
	getUpdateNotes: () => ipcRenderer.invoke("updater-notes"),
	/** OTA: kill daemon + quitAndInstall (restart into the new version). */
	installUpdate: confirmed => ipcRenderer.invoke("updater-install", confirmed === true),
	/** OTA: flash the taskbar icon once (download ready while unfocused). */
	flashUpdateAttention: () => ipcRenderer.invoke("updater-flash-frame"),
	/** OTA: listen for an auto-checked update notice. */
	onUpdateAvailable: (cb) => {
		const listener = (_e, result) => cb(result);
		ipcRenderer.on("update-available", listener);
		return () => ipcRenderer.removeListener("update-available", listener);
	},
	/** OTA: live updater state pushes (checking/downloading/downloaded/error). */
	onUpdateState: (cb) => {
		const listener = (_e, state) => cb(state);
		ipcRenderer.on("updater-state", listener);
		return () => ipcRenderer.removeListener("updater-state", listener);
	},
	/** Agent companion pet window (伙伴): show/hide the floating pet. */
	setPetVisible: (visible) => ipcRenderer.invoke("pet-toggle", visible),
	/** Pet window: the shell is showing it — replay the entrance. */
	onPetShowing: (cb) => {
		const listener = () => cb();
		ipcRenderer.on("pet:showing", listener);
		return () => ipcRenderer.removeListener("pet:showing", listener);
	},
	/** Pet window: the shell is about to hide it — dissolve the pet. */
	onPetAnimatingOut: (cb) => {
		const listener = () => cb();
		ipcRenderer.on("pet:animating-out", listener);
		return () => ipcRenderer.removeListener("pet:animating-out", listener);
	},
	/** Pet window: report `prefers-reduced-motion` so the shell skips the
	 *  dissolve delay and hides instantly. */
	setPetReducedMotion: (reduced) => ipcRenderer.invoke("pet-reduced-motion", Boolean(reduced)),
	/** Pet window drag: window-relative client coords + the window's
	 *  on-screen position (screenX/Y — the renderer is the DIP ground
	 *  truth the main process calibrates the drag spaces against). */
	movePetWindowByClient: (clientX, clientY, screenX, screenY) =>
		ipcRenderer.invoke("pet-drag-client", { clientX, clientY, screenX, screenY }),
	/** Pointer down on the pet: keep the window interactive until the drag
	 *  ends (click-through poll must not flip ignore mid-gesture). */
	petDragArm: () => ipcRenderer.invoke("pet-drag-arm"),
	/** Drag finished (resets the main-process delta tracker). */
	petDragEnd: () => ipcRenderer.invoke("pet-drag-end"),
	/** Pet window click → focus the main window. */
	focusMainWindow: () => ipcRenderer.invoke("pet-click"),
	/** Point and Chat (GrokBot-style global Alt+Space / pet single-click). */
	openPointAndChat: (source) => ipcRenderer.invoke("point-open", source),
	closePointAndChat: () => ipcRenderer.invoke("point-close"),
	cropPointSelection: (req) => ipcRenderer.invoke("point-crop", req),
	sendPointAndChat: (payload) => ipcRenderer.invoke("point-send", payload),
	getPointShortcutState: () => ipcRenderer.invoke("point-shortcut-state"),
	setPointShortcutConfig: (cfg) => ipcRenderer.invoke("point-shortcut-config", cfg),
	onPointOpen: (cb) => {
		const listener = (_e, payload) => cb(payload);
		ipcRenderer.on("point:open", listener);
		return () => ipcRenderer.removeListener("point:open", listener);
	},
	onPointReset: (cb) => {
		const listener = () => cb();
		ipcRenderer.on("point:reset", listener);
		return () => ipcRenderer.removeListener("point:reset", listener);
	},
	onPointStateUpdate: (cb) => {
		const listener = (_e, payload) => cb(payload);
		ipcRenderer.on("point:state-update", listener);
		return () => ipcRenderer.removeListener("point:state-update", listener);
	},
	/** Pet right-click → native context menu (main process). */
	petContextMenu: () => ipcRenderer.invoke("pet-context-menu"),
	/** Pet window: sprite-only rect (dock alignment uses the character
	 *  edge, not the larger window). */
	setPetRect: (rect) => ipcRenderer.invoke("pet-set-rect", rect),
	/** Pet window: capsule-mode shrink-wrap size in CSS px, or null for the
	 *  classic 320×290 window. */
	setPetWindowSize: (size) => ipcRenderer.invoke("pet-set-window-size", size),
	/** Computer-use overlay glow: ring the displays while the agent
	 *  drives the desktop (`computer` tool running). */
	computerGlow: (on, accent) => ipcRenderer.invoke("computer-glow", Boolean(on), accent ?? null),
	/** Computer-use identity bar (#W326): push holder snapshots to main. */
	computerHolders: (entries, labels) => ipcRenderer.invoke("cua:holders", entries ?? [], labels ?? {}),
	/** Main window: indicator Stop click → abort via the existing session face. */
	onCuaStopRequest: (cb) => {
		const listener = (_e, request) => cb(request);
		ipcRenderer.on("cua:stop-request", listener);
		return () => ipcRenderer.removeListener("cua:stop-request", listener);
	},
	/** Computer-use overlay target: highlight one desktop input action
	 *  (window/element frame + action point) on the glow overlay. */
	glowTarget: (event) => ipcRenderer.invoke("glow-target", event),
	/** Pet panel recent-session click → open the session in the main window. */
	petOpenSession: (sessionId) => ipcRenderer.invoke("pet-open-session", sessionId),
	/** Finished pet card ✓ → mark that session read in the main window.
	 *  The separate × dismiss action leaves unread state unchanged. */
	petMarkRead: (sessionId) => ipcRenderer.invoke("pet-mark-read", sessionId),
	/** Pet badge click → mark every session read (badge + pet bubbles). */
	petMarkAllRead: () => ipcRenderer.invoke("pet-mark-all-read"),
	/** Pet bubble ■ → abort that (background) working session. */
	petStopSession: (sessionId) => ipcRenderer.invoke("pet-stop-session", sessionId),
	/** Main window: pet asked to open a session. */
	onPetOpenSession: (cb) => {
		const listener = (_e, sessionId) => cb(sessionId);
		ipcRenderer.on("pet:open-session", listener);
		return () => ipcRenderer.removeListener("pet:open-session", listener);
	},
	/** Main window: menu-bar tray session click → open that session. */
	onTrayOpenSession: (cb) => {
		const listener = (_e, sessionId) => cb(sessionId);
		ipcRenderer.on("tray:open-session", listener);
		return () => ipcRenderer.removeListener("tray:open-session", listener);
	},
	/** Main window: menu-bar tray "New Session" → create one. */
	onTrayNewSession: (cb) => {
		const listener = () => cb();
		ipcRenderer.on("tray:new-session", listener);
		return () => ipcRenderer.removeListener("tray:new-session", listener);
	},
	/** Main window: menu-bar tray "Settings…" → open the settings view. */
	onTrayOpenSettings: (cb) => {
		const listener = () => cb();
		ipcRenderer.on("tray:open-settings", listener);
		return () => ipcRenderer.removeListener("tray:open-settings", listener);
	},
	/** Report the interactive rect (pet + bubble, window-relative) that
	 *  drives the main-process click-through cursor poll. */
	setPetHitbox: (rect) => ipcRenderer.invoke("pet-set-hitbox", rect),
	/** Main-window renderer → pet window activity (mood/bubble). */
	petActivity: (payload) => ipcRenderer.invoke("pet-activity", payload),
	/** Pet window: subscribe to activity pushed from the main window. */
	onPetActivity: (cb) => {
		const listener = (_e, payload) => cb(payload);
		ipcRenderer.on("pet:activity", listener);
		return () => ipcRenderer.removeListener("pet:activity", listener);
	},
	/** Pet window: ask the main window for a fresh state snapshot. */
	requestPetState: () => ipcRenderer.invoke("pet-request-state"),
	/** Pet window: main-window state snapshot requested. */
	onPetStateRequest: (cb) => {
		const listener = () => cb();
		ipcRenderer.on("pet:request-state", listener);
		return () => ipcRenderer.removeListener("pet:request-state", listener);
	},
	/** Pet window: main-process hover state (cursor inside the interactive
	 *  hitbox) — drives the petdex hover mood row. */
	onPetHover: (cb) => {
		const listener = (_e, hovering) => cb(hovering === true);
		ipcRenderer.on("pet:hover", listener);
		return () => ipcRenderer.removeListener("pet:hover", listener);
	},
	/** Pet window: cursor is within reach of the sprite (40px in / 56px out,
	 *  measured from the sprite rect, not the window). Drives the quick bar;
	 *  separate from hover because the bar appears before the cursor reaches
	 *  the sprite. */
	onPetProximity: (cb) => {
		const listener = (_e, near) => cb(near === true);
		ipcRenderer.on("pet:proximity", listener);
		return () => ipcRenderer.removeListener("pet:proximity", listener);
	},
	/** Pet quick-bar action → main window (new chat / dictation / open app). */
	petQuickCommand: (type) => ipcRenderer.invoke("pet-quick-command", { type }),
	/** The quick bar became a text field: the pet window has to be focusable
	 *  for the caret to land in it, and non-focusable again afterwards. */
	petComposerFocus: (focusable) => ipcRenderer.invoke("pet-composer-focus", focusable === true),
	/** Send the quick-bar composer's text (and its image attachments) as a new chat. */
	petQuickSend: (text, images, files) =>
	ipcRenderer.invoke("pet-quick-send", {
		text,
		images: Array.isArray(images) ? images : [],
		files: Array.isArray(files) ? files : [],
	}),
	/** Global-dictation HUD: state pushes from main + its three actions. */
dictationHud: {
	onState: (cb) => {
		const listener = (_e, state) => cb(state);
		ipcRenderer.on("dictation:state", listener);
		return () => ipcRenderer.removeListener("dictation:state", listener);
	},
	action: (type) => ipcRenderer.invoke("dictation:action", { type }),
},
dictationTarget: {
	setState: (state) => ipcRenderer.invoke("dictation:target", state),
	onToggle: (cb) => {
		const listener = () => cb();
		ipcRenderer.on("dictation:toggle", listener);
		return () => ipcRenderer.removeListener("dictation:toggle", listener);
	},
},
/** Global-dictation registration state, so Settings can explain a taken shortcut. */
dictationStatus: () => ipcRenderer.invoke("dictation:status"),
dictationSetCapturing: (capturing) => ipcRenderer.invoke("dictation:setCapturing", { capturing: Boolean(capturing) }),
dictationSync: () => ipcRenderer.invoke("dictation:sync"),
/** Pet window: normalized gaze vector (cursor offset from the window
	 *  centre, clamped to ±1) — drives eye tracking on the builtin sprite. */
	onPetGaze: (cb) => {
		const listener = (_e, gaze) => cb(gaze);
		ipcRenderer.on("pet:gaze", listener);
		return () => ipcRenderer.removeListener("pet:gaze", listener);
	},
	/** Main window → main process: dock-to-edge preference. */
	setPetDock: (enabled) => ipcRenderer.invoke("pet-dock-set", enabled),
	/** Pet window: dock side after an edge snap ("left" | "right" | null). */
	onPetDock: (cb) => {
		const listener = (_e, payload) => cb(payload?.side ?? null);
		ipcRenderer.on("pet:dock", listener);
		return () => ipcRenderer.removeListener("pet:dock", listener);
	},
	/** Pet window: quick reply — forwards the text to the session (given id,
	 *  or the main window's active session when omitted). */
	petReply: (text, sessionId) => ipcRenderer.invoke("pet-reply", { text, sessionId }),
	/** Pet window: request a session transcript from the main window's
	 *  renderer (it owns the daemon RPC connection); the answer arrives on
	 *  onPetSessionContent. */
	petGetSessionContent: (sessionId) => ipcRenderer.invoke("pet-get-session-content", sessionId),
	/** Pet window: transcript for the requested session. */
	onPetSessionContent: (cb) => {
		const listener = (_e, payload) => cb(payload);
		ipcRenderer.on("pet:session-content", listener);
		return () => ipcRenderer.removeListener("pet:session-content", listener);
	},
	/** Main-window renderer: pet asked for a session transcript. */
	onPetGetSessionContent: (cb) => {
		const listener = (_e, sessionId) => cb(sessionId);
		ipcRenderer.on("pet:get-session-content", listener);
		return () => ipcRenderer.removeListener("pet:get-session-content", listener);
	},
	/** Main-window renderer: answer with the session transcript. */
	petSessionContent: (payload) => ipcRenderer.invoke("pet-session-content", payload),
	/** Pet window: answer a tool approval (bubble hover 批准/拒绝). */
	petApprove: (requestId, approved) => ipcRenderer.invoke("pet-approve", { requestId, approved }),
	/** Pet window: answer or cancel a pending AskCard request. */
	petAskAnswer: (requestId, answer) => ipcRenderer.invoke("pet-ask-answer", { requestId, answer }),
	/** Pet window: report the height it needs (bubbles grow the
	 *  window upward, bottom edge fixed). LEGACY after the 2026-09-21
	 *  bubbles-window split — nothing calls it anymore; the bubbles
	 *  window reports via setBubblesContentSize. */
	setPetContentSize: (size) => ipcRenderer.invoke("pet-set-content-size", size),
	/** Bubbles window: report its content size — the main process sizes
	 *  the window to exactly this and pins it above the sprite. */
	setBubblesContentSize: (size) => ipcRenderer.invoke("bubbles-set-content-size", size),
	/** Bubbles window: report whether any bubble is showing (empty stack
	 *  → the main process hides the window). */
	setBubblesVisible: (visible) => ipcRenderer.invoke("bubbles-set-visible", visible),
	/** Bubbles window: report the interactive card union (window-relative)
	 *  — the transparent padding ring and the gaps stay click-through. */
	setBubblesHitbox: (rect) => ipcRenderer.invoke("bubbles-set-hitbox", rect),
	/** Bubbles window: report the collapse mode + live item count — the
	 *  main process mirrors it to the pet window's three-state control. */
	bubblesSetMode: (mode, count) => ipcRenderer.invoke("bubbles-set-mode", { mode, count }),
	/** Pet window control → advance expanded → stacked → count → stacked. */
	bubblesAdvanceMode: () => ipcRenderer.invoke("bubbles-advance-mode"),
	/** Bubbles window: the pet-window control requested the next mode. */
	onBubblesAdvance: (cb) => {
		const listener = () => cb();
		ipcRenderer.on("bubbles:advance", listener);
		return () => ipcRenderer.removeListener("bubbles:advance", listener);
	},
	/** Pet window: a global hotkey (Ctrl/Cmd+Shift+Y / N) decided a tool
	 *  approval — drop the card without an activity round-trip. */
	onPetApprovalResolved: (cb) => {
		const listener = (_e, payload) => cb(payload);
		ipcRenderer.on("pet:approval-resolved", listener);
		return () => ipcRenderer.removeListener("pet:approval-resolved", listener);
	},
	/** Board card 固定至桌面: opens a small always-on-top window with the
	 *  card payload (kimi parity, M5 skeleton). */
	pinWidget: (payload) => ipcRenderer.invoke("widget-pin", payload),
	pinTopToggle: () => ipcRenderer.invoke("widget-pin-top"),
	/** Pin window: dismiss (close button) — removes the persisted record
	 *  before closing so it is not recreated on next launch. */
	pinDismiss: () => ipcRenderer.invoke("widget-pin-dismiss"),
	/** Main-window renderer: commands forwarded from the pet window
	 *  ({type:"reply", text} | {type:"approve", requestId, approved}). */
	onPetCommand: (cb) => {
		const listener = (_e, cmd) => cb(cmd);
		ipcRenderer.on("pet:command", listener);
		return () => ipcRenderer.removeListener("pet:command", listener);
	},
	/** System sleep/wake: main-process powerMonitor "resume" push. The
	 *  renderer recovers the daemon connection on wake (Electron tears the
	 *  renderer's WebSocket down on sleep — electron#19993). */
	onPowerResume: (cb) => {
		const listener = () => cb();
		ipcRenderer.on("app-power-resume", listener);
		return () => ipcRenderer.removeListener("app-power-resume", listener);
	},
	/** Desktop custom-protocol OAuth callback (deep link). */
	onOAuthCallback: (cb) => {
		const listener = (_e, url) => cb(url);
		ipcRenderer.on("oauth:callback", listener);
		return () => ipcRenderer.removeListener("oauth:callback", listener);
	},
	/** Installed saved-app launchers and the independent app window. */
	appInstall: {
		list: () => ipcRenderer.invoke("app-install:list"),
		install: (input) => ipcRenderer.invoke("app-install:install", input),
		uninstall: (id) => ipcRenderer.invoke("app-install:uninstall", id),
		addToDesktop: (id) => ipcRenderer.invoke("app-install:add-to-desktop", id),
		removeFromDesktop: (id) => ipcRenderer.invoke("app-install:remove-from-desktop", id),
		cleanup: (ids) => ipcRenderer.invoke("app-install:cleanup", ids),
		openWindow: (input) => ipcRenderer.invoke("app-install:open-window", input),
		onOpenApp: (cb) => {
			const listener = (_e, payload) => cb(payload);
			ipcRenderer.on("app:open", listener);
			return () => ipcRenderer.removeListener("app:open", listener);
		},
	},
	/** Independent app window: the payload main keeps for this webContents. */
	appWindowPayload: () => ipcRenderer.invoke("app-install:window-payload"),
	onAppWindowPayload: (cb) => {
		const listener = (_e, payload) => cb(payload);
		ipcRenderer.on("app-window:payload", listener);
		return () => ipcRenderer.removeListener("app-window:payload", listener);
	},
	/** Pick one ZIP file; returns its path or null when cancelled. */
	pickZipFile: () => ipcRenderer.invoke("dialog:openZipFile"),
	/** Import a Petdex zip (dialog + unpack); null when cancelled. */
	importPetdex: () => ipcRenderer.invoke("pet-import"),
	/** Import a Codex hatch-pet sprite directory (dialog + pet.json); null when cancelled. */
	importCodexPet: () => ipcRenderer.invoke("pet-import-codex"),
	/** Search the petdex.dev catalog (main-process fetch — no CORS). */
	searchPetdex: (query) => ipcRenderer.invoke("pet-search", query),
	/** Download + install a petdex zip by URL (same unpack path as import). */
	installPetdexUrl: (zipUrl) => ipcRenderer.invoke("pet-install-url", zipUrl),
	/** Import a scrollbar skin zip (dialog + unpack); null when cancelled.
	 *  Shape: { id, displayName, base, colors?, size?, pacGlyph? } or
	 *  { error }. */
	importScrollbarSkin: () => ipcRenderer.invoke("scrollbar-skin-import"),
	/** Scrollbar skin market (reserved skeleton — empty until a site exists). */
	searchScrollbarSkins: () => ipcRenderer.invoke("scrollbar-skin-search"),
	/** Scrollbar skin market install (reserved skeleton). */
	installScrollbarSkinUrl: (zipUrl) => ipcRenderer.invoke("scrollbar-skin-install-url", zipUrl),
	/** Managed in-app browser (right-pane tool): the page is a DOM <webview>
	 *  owned by the renderer (menus/tooltips/handles layer normally); main owns
	 *  the persistent partition + the loopback CDP bridge the agent drives. */
	managedBrowserGetState: () => ipcRenderer.invoke("managed-browser:get-state"),
	/** Address-bar navigation (main normalizes the address + applies policy). */
	managedBrowserNavigate: (input) => ipcRenderer.invoke("managed-browser:navigate", input),
	/** Clear managed-browser cookies ("cookies") or all data ("all"). */
	managedBrowserClearData: (mode) => ipcRenderer.invoke("managed-browser:clear-data", { mode }),
	/** Open the guest's native print dialog. */
	managedBrowserPrint: (input) => ipcRenderer.invoke("managed-browser:print", input),
	/** Reveal the configured managed-browser download folder in the OS. */
	managedBrowserShowDownloads: () => ipcRenderer.invoke("managed-browser:show-downloads"),
	managedBrowserExtensionsList: () => ipcRenderer.invoke("managed-browser:extensions-list"),
	managedBrowserExtensionsChoose: () => ipcRenderer.invoke("managed-browser:extensions-choose"),
	managedBrowserExtensionsInstall: (input) => ipcRenderer.invoke("managed-browser:extensions-install", input),
	managedBrowserExtensionsRemove: (input) => ipcRenderer.invoke("managed-browser:extensions-remove", input),
	/** Capture and save a PNG without navigating the renderer to a data URL. */
	managedBrowserSaveScreenshot: (input) => ipcRenderer.invoke("managed-browser:save-screenshot", input),
	/** Interrupt the agent's in-flight operation on a tab (optional tabId). */
	managedBrowserStop: (tabId) => ipcRenderer.invoke("managed-browser:stop", tabId),
	/** Stop the current turn's automation but keep the page for the user. */
	managedBrowserTakeover: (tabId) => ipcRenderer.invoke("managed-browser:takeover", tabId),
	/** Give an agent-controlled tab back after the user took it over. */
	managedBrowserHandBack: (tabId) => ipcRenderer.invoke("managed-browser:handback", tabId),
	/** Device preset + emulated viewport for the active tab
	 *  ("fit" clears the identity and the metrics override). */
	managedBrowserSetDevice: (input) => ipcRenderer.invoke("managed-browser:set-device", input),
	/** Per-tab page zoom factor (0.25–3), independent of device presets. */
	managedBrowserSetZoom: (input) => ipcRenderer.invoke("managed-browser:set-zoom", input),
	/** Runtime preferences (default zoom, user agent, search engine, download
	 *  policy). Main applies them to open tabs and to tabs created later. */
	managedBrowserSetPreferences: (input) => ipcRenderer.invoke("managed-browser:set-preferences", input),
	/** Page freeze/thaw for tab residency: "frozen" pauses the page via CDP
	 *  (no reload cost on thaw), "active" resumes it. */
	managedBrowserSetLifecycle: (input) => ipcRenderer.invoke("managed-browser:set-lifecycle", input),
	/** Renderer answer to a risky-navigation consent request. */
	managedBrowserConfirmResult: (input) => ipcRenderer.invoke("managed-browser:confirm-result", input),
	/** In-app upload card: open the OS picker with the page's accept filters
	 *  (absolute paths; empty when canceled). */
	managedBrowserPickUploadFiles: (input) => ipcRenderer.invoke("managed-browser:pick-upload-files", input),
	/** In-app upload card decision (accept + picked paths / cancel). */
	managedBrowserUploadResult: (input) => ipcRenderer.invoke("managed-browser:upload-result", input),
	/** Renderer listeners are registered; main may send create-tab now. */
	managedBrowserHostReady: () => ipcRenderer.invoke("managed-browser:host-ready"),
	/** Guest lifecycle → main: the CDP bridge binds `webContents.fromId(id)`. */
	managedBrowserGuestReady: (input) => ipcRenderer.invoke("managed-browser:guest-ready", input),
	managedBrowserGuestGone: (tabId) => ipcRenderer.invoke("managed-browser:guest-gone", tabId),
	managedBrowserActiveTab: (tabId) => ipcRenderer.invoke("managed-browser:active-tab", tabId),
	managedBrowserVisibility: (visible) => ipcRenderer.invoke("managed-browser:visibility", { visible }),
	/** 标注截图:整页可见区捕获(未合成/已销毁返回 null)。 */
	managedBrowserCapturePage: (input) => ipcRenderer.invoke("managed-browser:capture-page", input),
	/** Managed browser state pushed on any change (port/activity/agentActivity). */
	onManagedBrowserState: (cb) => {
		const listener = (_e, state) => cb(state);
		ipcRenderer.on("managed-browser:state", listener);
		return () => ipcRenderer.removeListener("managed-browser:state", listener);
	},
	/** Risky-navigation consent request from the bridge. */
	onManagedBrowserConfirm: (cb) => {
		const listener = (_e, payload) => cb(payload);
		ipcRenderer.on("managed-browser:confirm", listener);
		return () => ipcRenderer.removeListener("managed-browser:confirm", listener);
	},
	/** In-app upload confirmation request (site opened a file picker, or the
	 *  agent called tab.uploadFile). */
	onManagedBrowserUploadRequest: (cb) => {
		const listener = (_e, payload) => cb(payload);
		ipcRenderer.on("managed-browser:upload-request", listener);
		return () => ipcRenderer.removeListener("managed-browser:upload-request", listener);
	},
	/** The shell gave up waiting for a decision (60s); drop the card. */
	onManagedBrowserUploadDismiss: (cb) => {
		const listener = (_e, payload) => cb(payload);
		ipcRenderer.on("managed-browser:upload-dismiss", listener);
		return () => ipcRenderer.removeListener("managed-browser:upload-dismiss", listener);
	},
	/** Agent-created tab (CDP Target.createTarget / popup): mount a <webview>.
	 *  `agentId`/`agentName` name the operator when the create request carried
	 *  one; user and app tabs leave both absent. */
	onManagedBrowserCreateTab: (cb) => {
		const listener = (_e, payload) => cb(payload);
		ipcRenderer.on("managed-browser:create-tab", listener);
		return () => ipcRenderer.removeListener("managed-browser:create-tab", listener);
	},
	onManagedBrowserSelectTab: (cb) => {
		const listener = (_e, payload) => cb(payload);
		ipcRenderer.on("managed-browser:select-tab", listener);
		return () => ipcRenderer.removeListener("managed-browser:select-tab", listener);
	},
	onManagedBrowserCloseTab: (cb) => {
		const listener = (_e, payload) => cb(payload);
		ipcRenderer.on("managed-browser:close-tab", listener);
		return () => ipcRenderer.removeListener("managed-browser:close-tab", listener);
	},
	/** Self-drawn frosted tray menu (tray-menu.html) bridge. */
	trayMenu: {
		onSnapshot: (cb) => {
			const listener = (_e, snapshot) => cb(snapshot);
			ipcRenderer.on("tray-menu:snapshot", listener);
			return () => ipcRenderer.removeListener("tray-menu:snapshot", listener);
		},
		action: (type, params) => ipcRenderer.send("tray-menu:action", { type, ...params }),
	},
});

/**
 * Managed remote targets — the shell half of `lib/connection/wsl.ts` and
 * `lib/connection/remote-lifecycle.ts`.
 *
 * The renderer is sandboxed and exposes no command runner, so every probe and
 * every spawn goes through this namespace. Each call returns the supervisor's
 * own result (`{ ok, status }` / `{ ok, reason, error }`) rather than throwing,
 * so a row can show ssh's stderr instead of a generic failure; only a genuinely
 * broken bridge rejects.
 *
 * `listWslDistributions` keeps the documented contract of the seam it was
 * written for: stdout of `wsl.exe -l -q`, `null` when this host cannot run it,
 * rejection when it ran and failed.
 */
contextBridge.exposeInMainWorld("musepiShell", {
	platform: process.platform,
	listWslDistributions: () => ipcRenderer.invoke("remote-wsl-distros"),
	sshConfig: () => ipcRenderer.invoke("remote-ssh-config"),
	startSshTunnel: input => ipcRenderer.invoke("remote-target-start", input),
	startRemoteMusepiDaemon: input => ipcRenderer.invoke("remote-ssh-start-daemon", input),
	installRemoteMusepi: input => ipcRenderer.invoke("remote-ssh-install-musepi", input),
	startWslDaemon: input => ipcRenderer.invoke("remote-wsl-start", input),
	probeWslMusepi: input => ipcRenderer.invoke("remote-wsl-probe-musepi", input),
	readWslDistroGuid: input => ipcRenderer.invoke("remote-wsl-distro-guid", input),
	readWslDaemonToken: input => ipcRenderer.invoke("remote-wsl-daemon-token", input),
	installWslMusepi: input => ipcRenderer.invoke("remote-wsl-install-musepi", input),
	getWslArtifactStatus: input => ipcRenderer.invoke("remote-wsl-artifact-status", input),
	deployWslArtifact: input => ipcRenderer.invoke("remote-wsl-deploy-artifact", input),
	findFreeLoopbackPort: avoid => ipcRenderer.invoke("remote-free-port", { avoid }),
	stopTarget: targetId => ipcRenderer.invoke("remote-target-stop", targetId),
	listTargets: () => ipcRenderer.invoke("remote-target-list"),
	detectDocker: input => ipcRenderer.invoke("remote-docker-detect", input),
	probeRemoteCapabilities: input => ipcRenderer.invoke("remote-capabilities-probe", input),
	dockerContainers: input => ipcRenderer.invoke("remote-docker-containers", input),
	dockerRun: input => ipcRenderer.invoke("remote-docker-run", input),
	dockerExec: input => ipcRenderer.invoke("remote-docker-exec", input),
	onTargetStatus: cb => {
		const listener = (_e, status) => cb(status);
		ipcRenderer.on("remote-target-status", listener);
		return () => ipcRenderer.removeListener("remote-target-status", listener);
	},
});
