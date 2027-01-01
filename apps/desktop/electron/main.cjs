/**
 * Electron main process — the MusePi GUI shell (replaces the Tauri shell).
 *
 * Window: macOS hiddenInset title bar keeps the native traffic lights and
 * the window full-bleed, matching the previous Tauri Overlay layout. The
 * renderer's toolbar already drags via -webkit-app-region (Electron honors
 * the same CSS as Tauri did), and its left padding clears the traffic
 * lights (88px), so no window chrome work is needed in here.
 *
 * Loads the built SPA (apps/desktop/dist) over file:// — no dev static
 * server required. The daemon (musepi serve) is probed/spawned over IPC
 * from the renderer, identical semantics to the removed Tauri commands.
 */
"use strict";

const { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeTheme, net, Notification, powerMonitor, screen, session, shell } = require("electron");
// Host guard: if a broken/raced launcher shim executes this file under plain
// Node, every destructured API above is undefined and the failure surfaces
// somewhere deep and cryptic. Fail fast with a one-line diagnosis instead.
if (!app) {
	process.stderr.write(
		"[main] electron app object unavailable — main.cjs must run under the Electron binary, not plain Node. Check the launcher shim (concurrent bun install can rewrite node_modules/.bin mid-run).\n",
	);
	process.exit(1);
}
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
// win32 desktop integration (foreground-fullscreen probe, per-monitor DPI,
// DWM cloak recovery) over koffi FFI. Instantiates to a fail-open stub off
// Windows or when koffi is unavailable — every caller can use it unguarded.
const { createWindowsNative, CLOAK_APP } = require("./win32-native.cjs");
const win32Native = createWindowsNative({ log: msg => console.log(`[pet] ${msg}`) });
const { createPointChatController } = require("./point-chat.cjs");
let pointChat = null;
// GUI verification harness: set MUSEPI_CDP_PORT to expose a CDP endpoint so
// external tooling can screenshot/inspect the renderer (visual regression
// work). Off by default — no switch, no port.
if (process.env.MUSEPI_CDP_PORT) {
	app.commandLine.appendSwitch("remote-debugging-port", process.env.MUSEPI_CDP_PORT);
}
const { probe, probeToken, probeWeb, restart, start, kill, portOpen, reapOrphanedDaemons, findOrphanedDaemon, adoptDaemon } = require("./daemon.cjs");
const { rememberPickedPath, readFileDataUrl } = require("./read-file-data-url.cjs");
const { createTrayController } = require("./tray.cjs");
const { GlobalDictation } = require("./global-dictation.cjs");
const { createSpatialContinuity } = require("./spatial-continuity.cjs");
const { trayMenuPosition } = require("./tray-position.cjs");
const { anchoredPetFrame, createPetFrameAnchor, placeBubblesStackY } = require("./pet-frame.cjs");
const {
	checkForUpdates,
	downloadUpdate,
	downloadInstaller,
	installUpdate,
	quitAndInstall,
	fetchManifestNotes,
	wireRenderer,
	wireRestartHandoff,
	otaCapable,
	setChannel: setUpdateChannel,
	setAutoRestart: setUpdateAutoRestart,
	snapshot: updaterSnapshot,
	log: logUpdater,
} = require("./updater.cjs");
const { createRestartHandoff } = require("./update-restart.cjs");
const { ManagedBrowserController } = require("./managed-browser.cjs");
const { createLidPower } = require("./lid-power.cjs");
const { createComputerIndicator } = require("./computer-indicator.cjs");
// Lid-closed sleep prevention lives here, not in the daemon: the macOS
// assertion has to survive daemon restarts, and the Windows/Linux mechanisms
// change machine state the shell must restore on quit.
const lidPower = createLidPower({ log: msg => console.log(`[lid-power] ${msg}`) });
/** cliSignals for the daemon this shell owns: it cannot apply lid-closed
 *  prevention itself, so it only shows that row when the shell says so. */
function daemonCliSignals() {
	const supported = lidPower.supported();
	return {
		lidPower: supported,
		...(supported && lidPower.enabled ? { capabilitiesOverride: { lidPower: true } } : {}),
	};
}

// ── Main-process log + crash guard ───────────────────────────────────────
// Electron main's console writes go to the parent's stdio pipe. When the GUI
// is launched from a launcher/Finder/Dock (no attached terminal), that pipe
// closes and ANY console.error throws EPIPE ("broken pipe") — an uncaught
// exception that surfaces Electron's "A JavaScript error occurred in the
// main process" modal and wedges the whole app (daemon stays busy, GUI shows
// "working" forever, messages stop sending). Two fixes:
//  1. Redirect console to a rotating file so writes never touch the pipe.
//  2. Swallow EPIPE-style uncaught exceptions so a stale pipe can never
//     turn a log line into a fatal modal; record everything else to the log.
const HOME_LOG_DIR = path.join(os.homedir(), ".musepi", "logs");
function mainLogPath() {
	try {
		fs.mkdirSync(HOME_LOG_DIR, { recursive: true });
	} catch {}
	const day = new Date().toISOString().slice(0, 10);
	return path.join(HOME_LOG_DIR, `gui-main.${day}.log`);
}
const mainLogStream = fs.createWriteStream(mainLogPath(), { flags: "a" });
// Recent lines stay in memory too: an exported diagnostics report must show
// what just happened even when the file stream has not flushed yet.
const MAIN_LOG_RING_LIMIT = 200;
const mainLogRing = [];
function writeMainLog(level, args) {
	const line = `${new Date().toISOString()} [${level}] ${args.map(a => (typeof a === "string" ? a : safeStringify(a))).join(" ")}\n`;
	mainLogStream.write(line);
	mainLogRing.push(line.trimEnd());
	if (mainLogRing.length > MAIN_LOG_RING_LIMIT) mainLogRing.splice(0, mainLogRing.length - MAIN_LOG_RING_LIMIT);
}
function safeStringify(value) {
	try {
		return typeof value === "string" ? value : JSON.stringify(value);
	} catch {
		return String(value);
	}
}
console.log = (...args) => writeMainLog("info", args);
console.warn = (...args) => writeMainLog("warn", args);
console.error = (...args) => writeMainLog("error", args);

process.on("uncaughtException", err => {
	writeMainLog("fatal", [err && err.stack ? err.stack : String(err)]);
	// Any uncaught exception in main would surface Electron's "A JavaScript
	// error occurred in the main process" modal and wedge the app. Swallow
	// everything (recorded above); an EPIPE specifically means the launcher
	// closed our console pipe, so stop writing to it entirely.
	if (err && err.code === "EPIPE") {
		console.log = () => {};
		console.warn = () => {};
		console.error = () => {};
		return;
	}
	// Non-EPIPE: keep the app alive; the console is already redirected to the
	// file sink, so no further writes can reach the pipe.
});
process.on("unhandledRejection", reason => {
	writeMainLog("fatal", ["unhandledRejection:", reason instanceof Error ? reason.stack || reason.message : String(reason)]);
	if (reason && reason.code === "EPIPE") {
		console.log = () => {};
		console.warn = () => {};
		console.error = () => {};
	}
});

// ── Data-root override ────────────────────────────────────────────────────
// The GUI can relocate the app data root (~/.musepi by default): the picked
// parent folder gets a fixed ".musepi" child (same convention as the home
// default), existing data is copied over, the choice is persisted here, and
// the daemon is respawned with PI_CONFIG_DIR set. The daemon itself is
// never told the path — pi-utils re-resolves every dir from that env var.

const DATA_ROOT_OVERRIDE_FILE = "data-root.json";

/** Persisted override { root } from the Electron userData dir, or null. */
function dataRootOverride() {
	try {
		const raw = fs.readFileSync(path.join(app.getPath("userData"), DATA_ROOT_OVERRIDE_FILE), "utf8");
		const parsed = JSON.parse(raw);
		return typeof parsed?.root === "string" && parsed.root !== "" ? { root: parsed.root } : null;
	} catch {
		return null;
	}
}

/** Effective data root: inherited env (shell-started daemons) → override → default. */
function currentDataRoot() {
	return process.env.PI_CONFIG_DIR || dataRootOverride()?.root || path.join(os.homedir(), ".musepi");
}

/** Env for daemon spawns: carry the override so the daemon resolves dirs there. */
function daemonEnv() {
	const override = dataRootOverride();
	return override ? { PI_CONFIG_DIR: override.root } : {};
}

/** Same default the renderer resolves from `electronAPI.daemonPort`
 *  (app.tsx DEFAULT_PORT). The pre-spawn below must target that port or the
 *  renderer would spawn a second daemon elsewhere. */
const PREWARM_DAEMON_PORT = (() => {
	const value = Number(process.env.MUSEPI_GUI_DAEMON_PORT);
	return Number.isInteger(value) && value > 0 && value <= 65535 ? value : 8300;
})();

// Explicit GPU acceleration (Electron defaults to on; force the flag so the
// heavy frosted-glass compositing — 24px backdrop blurs, menu overlays —
// stays GPU-backed). MUSEPI_SOFTWARE_GL=1 opts out for remote/virtualized
// displays where the GPU compositor misbehaves.
// NOTE: Windows used to disable GPU compositing here because transparent
// windows flicker per-element there. That is fixed by the PLATFORM-NATIVE
// window material instead (Windows 11 backgroundMaterial via the DWM
// compositor, opaque window — see createWindow): software rendering made
// the 119 CSS backdrop-filter surfaces CPU-composited every frame, which
// is the visible lag vs macOS. GPU stays on everywhere now.
if (process.env.MUSEPI_SOFTWARE_GL === "1") {
	app.disableHardwareAcceleration();
} else {
	app.commandLine.appendSwitch("enable-gpu");
	app.commandLine.appendSwitch("ignore-gpu-blocklist");
}
// Cap Chromium BackForwardCache to 1 page per tab (rakazo #11873) so tab navigation
// keeps single-step back instant without retaining ~200 MB+ of idle renderer pages.
{
	const existingFeatures = (app.commandLine.getSwitchValue("enable-features") || "")
		.split(",")
		.map(entry => entry.trim())
		.filter(Boolean);
	const bfcacheFeature = "BackForwardCacheSize:cache_size/1/foreground_cache_size/1";
	if (!existingFeatures.includes(bfcacheFeature)) {
		existingFeatures.push(bfcacheFeature);
		app.commandLine.appendSwitch("enable-features", existingFeatures.join(","));
	}
}

const DEV = !app.isPackaged;

// Opt-in startup phase recorder. Main-process marks use one process clock;
// renderer marks arrive through the preload IPC bridge with their own clock.
const STARTUP_PERF = process.env.MUSEPI_STARTUP_PERF === "1";
const startupT0 = process.hrtime.bigint();
function markStartup(phase, details) {
	if (!STARTUP_PERF) return;
	const ms = Number(process.hrtime.bigint() - startupT0) / 1e6;
	process.stdout.write(`[startup-performance] ${phase} +${ms.toFixed(0)}ms${details ? ` ${JSON.stringify(details)}` : ""}\n`);
}
ipcMain.on("startup-mark", (_event, phase) => {
	if (!STARTUP_PERF || typeof phase !== "string") return;
	process.stdout.write(`[renderer-startup] ${phase}\n`);
});
const { APP_USER_MODEL_ID, applyWindowsTaskbarIdentity, resolveWindowIconPath } = require("./windows-icon.cjs");
const DIST_DIR = path.resolve(__dirname, "..", "dist");
// Window/taskbar icon. Windows uses multi-frame build/icon.ico (unpacked
// alongside app.asar so explorer.exe can read it for relaunch/taskbar
// identity; a 1024px PNG exceeds Windows's 256px ceiling and falls back to
// Electron's default icon). macOS/Linux use build/icon.png. Only
// taskbar-visible windows pass it — pet/bubbles/tray-menu/pin/glow set
// skipTaskbar, so they never get a taskbar button to put an icon on.
const ICON_PATH = resolveWindowIconPath({ baseDir: path.resolve(__dirname, "..") });
if (!fs.existsSync(ICON_PATH)) {
	console.error(
		`[main] window icon missing at ${ICON_PATH} — taskbar and window icons fall back to Electron's default icon`,
	);
}

function applyTaskbarIdentity(win) {
	applyWindowsTaskbarIdentity(win, {
		iconPath: ICON_PATH,
		isPackaged: app.isPackaged,
		execPath: process.execPath,
	});
}

// Dev data isolation (dsh-desktop parity; set by dev-desktop.mjs): point
// userData at .desktop-build/development/ BEFORE anything resolves it —
// requestSingleInstanceLock's lock file lives there, so this also gives the
// dev instance its own lock and lets it run beside the user's real install.
if (process.env.MUSEPI_GUI_USER_DATA) {
	try {
		fs.mkdirSync(process.env.MUSEPI_GUI_USER_DATA, { recursive: true });
		app.setPath("userData", process.env.MUSEPI_GUI_USER_DATA);
	} catch (err) {
		console.error("[dev] failed to isolate userData:", err?.message ?? err);
	}
}

/**
 * Windows 11 (build 10.0.22000+): native Mica/Acrylic window materials are
 * available via backgroundMaterial (DWM compositor). Windows 10 falls back
 * to an opaque frame with a painted background.
 */
const IS_WIN11 =
	process.platform === "win32" &&
	(() => {
		try {
			const v = process.getSystemVersion?.() ?? "";
			const m = /10\.0\.(\d+)/.exec(v);
			return m ? Number(m[1]) >= 22000 : false;
		} catch {
			return false;
		}
	})();

// Single instance: a second `electron .` (dev:hot relaunch race, double
// launch) focuses the running window instead of stacking another. The
// `desktop` flow still works — relaunch-gui.mjs kills the stale instance
// first, so its lock is released before the fresh one requests it.
if (!app.requestSingleInstanceLock()) {
	app.quit();
	return; // CJS top-level: skip the rest of the module, no window flash
}
// `--quit-request` helper (relaunch-gui.mjs / dev-desktop.mjs): reaching
// here means NO instance was running, so there is nothing to ask — exit
// immediately without creating a window. When an instance IS running, the
// helper never gets this far: the lock fails and the running instance
// receives the flag through its `second-instance` event (handler below).
if (process.argv.includes("--quit-request")) {
	app.quit();
	return;
}
// Normal exit tears the daemon down WITH the GUI. Only the daemon this GUI
// instance SPAWNED is killed — a daemon we merely connected to (another GUI
// instance, autostart, terminal `musepi serve`) must survive. A crash never
// reaches this handler, so the detached daemon stays alive through crashes
// by design. The updater-install path kills the daemon explicitly earlier.
let daemonQuitHandled = false;
	// Keep a flag so the real quit path (tray "quit" → before-quit) can
	// close the window when we're exiting. User close on non-darwin hides
	// to tray instead.
	let quitting = false;
	// dsh's `quit-inspection`: ask the daemon at quit time whether stopping it
	// would interrupt work (running agents, queued messages, live jobs) or lose
	// armed scheduled reminders. Asked on demand, so a turn that started after
	// the tray's last poll still counts.
	let quittingConfirmed = false;
	let sessionEnding = false;
	if (process.platform !== "win32") powerMonitor.on("shutdown", () => { sessionEnding = true; });
	app.on("before-quit", event => {
		console.error("[main] before-quit");
		// Give the machine its own lid policy back; runs once because the
		// module clears its state before the async restore.
		lidPower.restoreBeforeQuit();
		// Second pass (fired by our own app.quit()): teardown already ran.
		if (daemonQuitHandled) return;
		// Electron does not await async quit handlers: hold this quit open while
		// the inspection and the owned daemon's teardown run.
		event.preventDefault();
		void (async () => {
			if (!quittingConfirmed && !sessionEnding) {
				const inspection = await inspectQuitTasks();
				const unknown = inspection === "unknown";
				const active = unknown || inspection?.activeTasks === true;
				const scheduled = !unknown && inspection?.scheduledTasks === true;
				if (active || scheduled) {
					const choice = dialog.showMessageBoxSync({
						type: "warning",
						buttons: ["仍然退出", "留在这里"],
						defaultId: 1,
						cancelId: 1,
						// Main-process labels are Chinese-first (the pet menu precedent):
						// the main process has no locale state.
						message:
							active && scheduled
								? "还有会话或任务正在运行，且有定时任务等待触发——现在退出会中断运行并取消定时任务。确定要退出 MusePi 吗？"
								: active
									? "还有会话或任务正在运行——现在退出会中断它们。确定要退出 MusePi 吗？"
									: "有定时任务正在等待触发——现在退出会取消它们。确定要退出 MusePi 吗？",
					});
					// Cancel: the quit was prevented above, so the app keeps running.
					if (choice !== 0) return;
				}
			}
			quittingConfirmed = true;
			quitting = true;
			if (daemonQuitHandled) return;
			daemonQuitHandled = true;
			// No timers may outlive the quit — a pending pet dissolve is moot.
			clearPetHideTimer();
			const { killOwnedDaemon } = require("./daemon.cjs");
			// Managed tunnels/containers die with the app that started them: a
			// surviving `ssh -N` would hold the local port and make the next
			// launch report it as somebody else's. `stopAll` only signals the
			// handles this run recorded, so a tunnel the user started is untouched.
			const tunnels = require("./remote-targets.cjs");
			tunnels
				.stopAll()
				.then(ids => {
					if (ids.length > 0) console.error(`[main] remote target teardown: ${ids.length} stopped`);
				})
				.catch(err => {
					console.error("[main] remote target teardown failed:", err?.message ?? err);
				})
				.finally(() => killOwnedDaemon())
				.then(killed => {
					console.error(`[main] daemon teardown on quit: ${killed ? "killed" : "not owned"}`);
				})
				.catch(err => {
					console.error("[main] daemon teardown on quit failed:", err?.message ?? err);
				})
				.finally(() => app.quit());
		})();
	});
app.on("open-url", (event, url) => {
	event.preventDefault();
	deliverDeepLink(url);
});
app.on("second-instance", (_event, argv) => {
	// Route every protocol URL in the argument list: app links open their own
	// window, OAuth links keep reaching the OAuth callback path.
	for (const arg of Array.isArray(argv) ? argv : []) {
		if (typeof arg === "string" && arg.startsWith(`${DEEP_LINK_PROTOCOL}://`)) deliverDeepLink(arg);
	}
	// `--quit-request` (relaunch-gui.mjs / dev-desktop.mjs): a dev relaunch
	// asks the running instance to exit gracefully. Windows cannot deliver a
	// catchable SIGTERM to a GUI process (Node maps it to TerminateProcess,
	// so before-quit — and with it the owned-daemon teardown — never ran on
	// dev relaunches, orphaning the daemon every time); routing through the
	// single-instance lock lands INSIDE the app, where the normal quit path
	// runs: active-session guard is skipped (a programmatic relaunch is an
	// explicit restart intent, and the old fallback force-killed with no
	// dialog at all), killOwnedDaemon still tears the owned daemon down.
	if (Array.isArray(argv) && argv.includes("--quit-request")) {
		quittingConfirmed = true;
		app.quit();
		return;
	}
	if (mainWindow && !mainWindow.isDestroyed()) {
		if (mainWindow.isMinimized()) mainWindow.restore();
		mainWindow.show();
		mainWindow.focus();
	}
});
// Dev-mode Dock icon: app.dock.setIcon() pastes the image raw into the
// NSDockTile — it does NOT go through LaunchServices, so macOS never applies
// the system squircle mask. The full-bleed build/icon.png would therefore
// show as a square. icon-dock.png is the same dot-matrix π pre-rounded
// (superellipse n=5 + transparent margins) so dev matches the packaged look.
const ICON_DOCK_PATH = path.resolve(__dirname, "..", "build", "icon-dock.png");

// Windows toast notifications REQUIRE a stable AppUserModelID — without it
// the OS cannot attribute the toast to this app (Electron shows it under a
// generic/blank source or drops it). Set once at startup; the packaged
// installer (electron-builder) also sets it, so this covers dev mode too.
// Must stay above every window creation: Windows binds each taskbar button's
// grouping identity when the window is created.
app.setAppUserModelId(APP_USER_MODEL_ID);

/** Cached window handle (single-window app). */
let mainWindow = null;
const { DEEP_LINK_PROTOCOL, createOAuthCallbackForwarder, findDeepLink } = require("./oauth-deep-link.cjs");
const { createAppOpenQueue } = require("./app-open-queue.cjs");
const { createAppWindowManager } = require("./app-window.cjs");
const { createDesktopAppInstaller, registerAppInstallIpc } = require("./app-install/runtime.cjs");
const oauthCallbacks = createOAuthCallbackForwarder({
	send: url => mainWindow.webContents.send("oauth:callback", url),
	isReady: () => Boolean(mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()),
	onReceived: () => console.info("[oauth] deep-link callback received"),
});
const appLinks = createAppOpenQueue({
	send: payload => mainWindow.webContents.send("app:open", payload),
	isReady: () => Boolean(mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()),
	onReceived: link => console.info("[app-link] request received", link.id),
});
let appInstaller = null;
let appWindowManager = null;
function deliverOAuthCallback(url) {
	oauthCallbacks.deliver(url);
}
/** Route one `musepi://` link: installed-app links own `app/`, OAuth keeps the rest. */
function deliverDeepLink(url) {
	if (appLinks.deliver(url)) {
		if (app.isReady() && (!mainWindow || mainWindow.isDestroyed())) void createWindow();
		else if (mainWindow && !mainWindow.isDestroyed()) {
			if (mainWindow.isMinimized()) mainWindow.restore();
			mainWindow.show();
			mainWindow.focus();
		}
		return true;
	}
	deliverOAuthCallback(url);
	return false;
}
// Windows/Linux register the executable; macOS uses the bundle identifier. In
// `electron .` dev mode the protocol must point at the app path explicitly.
if (process.defaultApp && process.argv[1]) {
	app.setAsDefaultProtocolClient(DEEP_LINK_PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
} else {
	app.setAsDefaultProtocolClient(DEEP_LINK_PROTOCOL);
}
{
	const startupLink = findDeepLink(process.argv);
	if (startupLink) deliverDeepLink(startupLink);
}
/** Debounce timer for main-window bounds persistence. */
let mainBoundsTimer = null;
/** Managed in-app browser (right-pane tool): WebContentsView + CDP bridge. */
const managedBrowser = new ManagedBrowserController();

// ── Agent companion pet window (伙伴, BitFun parity) ────────────────────
// A frameless, transparent, always-on-top companion window hosting pet.html.
// Created lazily on first show; the renderer drives it via IPC:
//   pet-toggle {visible}        show/hide (create on first show)
//   pet-drag-client {clientX}   anchor drag (renderer pointer drag)
//   pet-click                    focus the main window
//   pet-activity {mood, bubble}  main-window store → pet window
//   pet-import                   pick a Petdex zip, unpack, return package
// The activity BUBBLES live in a separate window (bubbles.html) since the
// 2026-09-21 split — the 2026-09-16 single-window merge clipped the stack
// at screen edges and overlapped the main window. This window is a fixed
// 320×290 box; the bubbles window is sized to its content and pinned above
// the sprite (layoutBubblesWindow follows every pet move through the
// setPetBounds choke point).
// Height 290: the pet anchors at bottom:52px in pet-window.css with 52px of
// transparent room below — rest shadow (0 6px 16px ≈ 22px) and hover shadow
// (0 10px 22px ≈ 32px, + bump ≈ 2px) all fade inside the window instead of
// being hard-cut at the bottom edge.
const PET_WINDOW_SIZE = { width: 320, height: 290 };

// ── win32 topmost upkeep: level (2026-09-19) ────────────────────────────
// setAlwaysOnTop(true, "floating") is a one-shot z-order assertion. On win32
// the band is not sticky: the window manager demotes the window when another
// topmost window claims the band, when the pet is dragged against or snapped
// to a work-area edge, and across sleep/wake -- after which the pet silently
// sinks behind normal windows for the rest of the session.
//
// "pop-up-menu" sits above taskbar-level UI (clawd-on-desk uses the same level
// for the same reason); "floating" only clears ordinary windows.
//
// Declared HERE, next to PET_WINDOW_SIZE and above its first use in
// createPetWindow: a `const` read before its declaration is a TDZ throw, and
// the call chain that reaches it is long enough that the ordering would
// otherwise be an invisible trap.
const PET_TOPMOST_LEVEL = process.platform === "win32" ? "pop-up-menu" : "floating";

let petWindow = null;
/** Floating bottom-centre anchor (W550): reused across capsule shrink-wrap /
 *  expand resizes so odd/even width rounding cannot accumulate drift; reset
 *  only on real window moves, display reconciliation and window recreation.
 *  A clamped resize does not overwrite it. */
const petFrameAnchor = createPetFrameAnchor();
/** Desired pet window size: the fixed classic box, or the capsule content
 *  size reported by the renderer (W526 shrink-wraps the transparent window to
 *  the pill so no panel-sized blank hangs above it). */
let petWindowDesiredSize = { ...PET_WINDOW_SIZE };
/** Last capsule content size reported by the renderer (null = classic). */
let petCapsuleContentSize = null;
let petVisible = false;
/** Last pet:activity payload — replayed to the pet window when it loads
 *  (the first bubble can arrive before the window's renderer subscribed;
 *  without the replay it is silently dropped). One-shot fields are stripped
 *  so a reload does not re-raise a bubble, approval, or ask. */
let lastPetActivity = null;
const PET_ACTIVITY_ONESHOT = ["bubble", "approval", "ask", "dismissAsk", "dismissSessions"];

function rememberPetActivity(payload) {
	if (!payload || typeof payload !== "object") return;
	const next = { ...(lastPetActivity && typeof lastPetActivity === "object" ? lastPetActivity : {}), ...payload };
	for (const key of PET_ACTIVITY_ONESHOT) delete next[key];
	lastPetActivity = next;
}
/** Dissolve before hiding: setPetVisible(false) tells the renderer first and
 *  hides the window only after the exit animation has played. */
const PET_HIDE_DELAY_MS = 280;
/** Pending hide from that dissolve — a show inside the delay cancels it. */
let petHideTimer = null;
/** Renderer-reported `prefers-reduced-motion`: the dissolve is skipped so
 *  hiding stays instant for those users. */
let petReducedMotion = false;

function petPosFile() {
	return path.join(app.getPath("userData"), "pet-pos.json");
}

function loadPetPosition() {
	try {
		const raw = fs.readFileSync(petPosFile(), "utf8");
		const pos = JSON.parse(raw);
		if (pos.dock === true || pos.dock === false) petDockEnabled = pos.dock;
		// Restore the measured spaces so restore/clamp/poll are consistent
		// with what was saved (before the window exists — no re-measure).
		petPosPhysical = pos.posPhysical === true;
		petCursorPhysical = pos.cursorPhysical === true;
		petPosScaleF = Number.isFinite(pos.scale) && pos.scale > 0 ? pos.scale : 1;
		if (Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
			// Coordinates are stored in DIP (converted at persist time when
			// the environment speaks physical). The stored rect must be fully
			// inside some display's DIP work area — macOS clamps out-of-bounds
			// frames at show time, which desyncs the stored position from the
			// real one (and makes the window jump back to the stale frame
			// when the click-through toggles). Fall back to the default
			// otherwise.
			//
			// The anchor is the pet's BOTTOM edge (see persistPetPos): the
			// window is recreated at BASE height, so a top-left `y` captured
			// while the overlay had grown the window would drop the pet by
			// the grown amount on next launch — and a bottom-near-edge rect
			// failed this visibility check outright, falling back to the
			// default corner (「拖拽的位置偏移」). `bottom` wins when present;
			// legacy files derive it from y+h — identical math whether the
			// stored h was base or grown.
			const storedBottom =
				Number.isFinite(pos.bottom) && pos.bottom > 0 ? pos.bottom : pos.y + (Number.isFinite(pos.h) ? pos.h : 0);
			const w = Number.isFinite(pos.w) && pos.w > 0 ? pos.w : PET_WINDOW_SIZE.width;
			const h = Number.isFinite(pos.h) && pos.h > 0 ? pos.h : PET_WINDOW_SIZE.height;
			const y = storedBottom - h;
			const visible = screen.getAllDisplays().some(d => {
				const b = d.workArea;
				return (
					pos.x >= b.x &&
					pos.x + w <= b.x + b.width &&
					y >= b.y &&
					y + h <= b.y + b.height
				);
			});
			if (visible) return { x: pos.x, y };
		}
	} catch {
		// first run — default below
	}
	// Default: bottom-right of the primary display's work area (DIP).
	const work = screen.getPrimaryDisplay().workArea;
	return { x: work.x + work.width - PET_WINDOW_SIZE.width - 16, y: work.y + work.height - PET_WINDOW_SIZE.height - 16 };
}

function loadPetWindowSize() {
	try {
		const pos = JSON.parse(fs.readFileSync(petPosFile(), "utf8"));
		if (Number.isFinite(pos.w) && pos.w > 0 && Number.isFinite(pos.h) && pos.h > 0) {
			return { width: Math.round(pos.w), height: Math.round(pos.h) };
		}
	} catch {
		// first run — classic box below
	}
	return { ...PET_WINDOW_SIZE };
}

function attachVisibilityThrottling(win, throttleAfterInitialLoad = false) {
	if (!win || win.isDestroyed()) return;
	win.on("show", () => {
		if (!win.isDestroyed()) win.webContents.setBackgroundThrottling(false);
	});
	win.on("hide", () => {
		if (!win.isDestroyed()) win.webContents.setBackgroundThrottling(true);
	});
	if (throttleAfterInitialLoad) {
		win.webContents.once("did-finish-load", () => {
			if (!win.isDestroyed() && !win.isVisible()) {
				win.webContents.setBackgroundThrottling(true);
			}
		});
	}
}

function createPetWindow() {
	if (petWindow && !petWindow.isDestroyed()) return petWindow;
	const pos = loadPetPosition();
	const restoredSize = loadPetWindowSize();
	petWindowDesiredSize = { ...restoredSize };
	if (restoredSize.width !== PET_WINDOW_SIZE.width || restoredSize.height !== PET_WINDOW_SIZE.height) {
		petCapsuleContentSize = { ...restoredSize };
	}
	// Stored coordinates are DIP; convert into the environment's position
	// space (measured at the last drag / restored from pet-pos.json).
	const dipToPos = petPosPhysical ? petPosScaleF : 1;
	petWindow = new BrowserWindow({
		...restoredSize,
		x: Math.round(pos.x * dipToPos),
		y: Math.round(pos.y * dipToPos),
		title: "MusePi Pet",
		frame: false,
		// Pure transparent (no vibrancy): vibrancy + transparent:true
		// renders the WHOLE window as an opaque glass panel (verified —
		// the desktop pet became a solid dark rectangle). The bubbles fake
		// the glass with a translucent surface + highlight edge instead.
		transparent: true,
		// Explicit transparent background: on Windows a transparent window
		// without backgroundColor can composite with an opaque default
		// (white/black block around the pet). No-op on macOS.
		backgroundColor: "#00000000",
		alwaysOnTop: true,
		skipTaskbar: true,
		resizable: false,
		fullscreenable: false,
		hasShadow: false,
		webPreferences: {
			preload: path.join(__dirname, "preload.cjs"),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			backgroundThrottling: false,
		},
	});
	petFrameAnchor.capture(petWindow.getBounds());
	attachVisibilityThrottling(petWindow, false);
	petWindow.setAlwaysOnTop(true, PET_TOPMOST_LEVEL);
	petWindow.loadFile(path.join(DIST_DIR, "pet.html"));
	// Any renderer navigation (reload, crash-reload) resets the drag
	// anchor — the fresh renderer starts with no pressed state, so a
	// stale petDragLast would make its first hover move drag the window
	// (openpets' resetForNavigation pattern). Also replay the last
	// activity: the merged window consumes bubbles/approvals/state too,
	// and a first bubble can arrive before this window is ever created.
	petWindow.webContents.on("did-finish-load", () => {
		petDragLast = null;
		if (lastPetActivity) {
			setTimeout(() => {
				if (petWindow && !petWindow.isDestroyed()) petWindow.webContents.send("pet:activity", lastPetActivity);
			}, 150);
		}
		// The badge state is main-owned (bubblesSetMode) — replay it even
		// when no activity push has landed yet (fresh boot).
		setTimeout(() => {
			if (petWindow && !petWindow.isDestroyed()) {
				petWindow.webContents.send("pet:activity", { bubbles: bubblesModeState });
			}
		}, 180);
		// Proximity is an edge-triggered channel: a fresh renderer starts with
		// the bar collapsed, and if the state it would be told about is already
		// `true` (the window was re-shown, or reloaded, while the cursor was
		// still near) no later crossing would arrive and the bar would stay
		// hidden under a hovering cursor. Replay the main-owned state so the
		// consumer never starts out of sync.
		setTimeout(() => {
			if (petWindow && !petWindow.isDestroyed() && petProximityState) {
				petWindow.webContents.send("pet:proximity", true);
			}
		}, 240);
	});
	// Click-through by default (transparent widget pattern): the 320×290
	// window must not block the desktop — the pet occupies only the bottom.
	// Ignore/hover is driven by a MAIN-PROCESS cursor poll (BitFun's
	// cursorPosition + hitbox approach): the renderer reports the
	// interactive rect (pet + bubble) via pet-set-hitbox, and a 120ms
	// timer compares screen.getCursorScreenPoint() against the window
	// bounds + hitbox, flipping setIgnoreMouseEvents accordingly. No
	// reliance on the macOS-only `forward` option (verified unreliable on
	// macOS 26) — the poll works on Windows identically (same coordinate
	// math, no event forwarding needed).
	if (process.platform === "darwin" || process.platform === "win32") {
		petWindow.setIgnoreMouseEvents(true);
	}
	petWindow.on("closed", () => {
		petWindow = null;
		petFrameAnchor.clear();
		petVisible = false;
		petDragLast = null;
		petDragArmed = false;
		// The window owned the state the renderer was showing: a composer left
		// open would keep the next window permanently interactive (a transparent
		// always-on-top window that swallows every click), and a stranded
		// proximity state would suppress the next window's first crossing.
		petComposerOpen = false;
		petProximityState = false;
		petHoverState = null;
		clearPetHideTimer();
		stopPetClickThroughPoll();
		stopPetTopmostWatchdog();
		petSyncApprovalHotkeys(); // pet gone → unregister the approval hotkeys
		// The bubbles window rides on the pet — pet gone, bubbles gone.
		if (bubblesWindow && !bubblesWindow.isDestroyed()) bubblesWindow.destroy();
		bubblesWindow = null;
		bubblesVisible = false;
		bubblesHasSized = false;
	});
	return petWindow;
}

// ── Bubbles window (pet message bubbles, split 2026-09-21) ──────────────
// The bubbles live in their OWN window again (user: 气泡应该和桌宠分开窗口 —
// the merged single-window absolute positioning clipped the stack at the
// screen edge and overlapped the main window). The renderer reports its
// content size (bubbles-set-content-size), its occupancy (bubbles-set-
// visible) and its interactive card union (bubbles-set-hitbox); THIS
// process owns the geometry: the window is sized to the content and its
// bottom edge is pinned ~20px above the sprite's visual top, horizontally
// centred on the character, clamped to the work area.
let bubblesWindow = null;
/** The renderer says at least one bubble exists (empty stack → hidden). */
let bubblesVisible = false;
/** The first content-size report has landed — the window must not show at
 *  a stale 0×0 before the renderer measured its first layout. */
let bubblesHasSized = false;
let bubblesContentSize = { width: 0, height: 0 };
/** Interactive card union (window-relative CSS px) reported by the
 *  renderer — the transparent padding ring and the gaps between cards
 *  stay click-through (the same poll the pet window uses). */
let bubblesHitbox = null;
let bubblesIgnoreState = null;
/** Collapse mode + live item count reported by the bubbles window — the
 *  pet window owns the single three-state control. Main-owned so a
 *  late-loading pet window can be brought up to date on did-finish-load. */
let bubblesModeState = { mode: "stacked", count: 0 };
/** Visual gap between the lowest bubble edge and the sprite's top. */
const BUBBLES_GAP_ABOVE_PET = 8;

function createBubblesWindow() {
	if (bubblesWindow && !bubblesWindow.isDestroyed()) return bubblesWindow;
	bubblesWindow = new BrowserWindow({
		// Placeholder rect — layoutBubblesWindow sizes/positions the window
		// to the reported content before it is ever shown.
		width: 360,
		height: 160,
		title: "MusePi Pet Bubbles",
		frame: false,
		transparent: true,
		backgroundColor: "#00000000",
		alwaysOnTop: true,
		skipTaskbar: true,
		resizable: false,
		fullscreenable: false,
		hasShadow: false,
		show: false,
		webPreferences: {
			preload: path.join(__dirname, "preload.cjs"),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			backgroundThrottling: false,
		},
	});
	bubblesWindow.setAlwaysOnTop(true, PET_TOPMOST_LEVEL);
	attachVisibilityThrottling(bubblesWindow, true);
	bubblesWindow.loadFile(path.join(DIST_DIR, "bubbles.html"));
	// Replay the last activity on (re)load — a bubble can arrive before
	// this window's renderer subscribed (same pattern as the pet window).
	bubblesWindow.webContents.on("did-finish-load", () => {
		if (lastPetActivity) {
			setTimeout(() => {
				if (bubblesWindow && !bubblesWindow.isDestroyed()) {
					bubblesWindow.webContents.send("pet:activity", lastPetActivity);
				}
			}, 150);
		}
	});
	// Click-through by default; the poll re-enables interaction over the
	// card union (bubblesHitbox), exactly like the pet window.
	if (process.platform === "darwin" || process.platform === "win32") {
		bubblesWindow.setIgnoreMouseEvents(true);
	}
	bubblesWindow.on("closed", () => {
		bubblesWindow = null;
		bubblesVisible = false;
		bubblesHasSized = false;
	});
	return bubblesWindow;
}

/** Pin the bubbles window above the sprite. Called on: content-size
 *  reports, visible toggles, sprite-rect updates and every pet-window
 *  move (via the setPetBounds choke point), so the stack tracks the pet
 *  through drags, settle bounces, dock snaps and display changes. */
function layoutBubblesWindow() {
	if (!bubblesWindow || bubblesWindow.isDestroyed()) return;
	const petShowing = petWindow && !petWindow.isDestroyed() && petWindow.isVisible();
	if (!petShowing || !bubblesVisible || !bubblesHasSized) {
		if (bubblesWindow.isVisible()) bubblesWindow.hide();
		return;
	}
	const pb = petWindow.getBounds();
	// The pet window's position space may be physical (measured at the last
	// drag); the sprite rect is renderer CSS px. Work in the pet's position
	// space, then convert to DIP (this window is a plain DIP window).
	const cssK = petPosPhysical ? petPosScaleF : 1;
	const posToDip = petPosPhysical ? 1 / petPosScaleF : 1;
	const dipToPos = petPosPhysical ? petPosScaleF : 1;
	const charCx = pb.x + (petRect ? (petRect.x + petRect.width / 2) * cssK : (pb.width / 2) * cssK);
	const petTop = pb.y + (petRect ? petRect.y * cssK : 0);
	const w = Math.max(40, Math.ceil(bubblesContentSize.width));
	const h = Math.max(24, Math.ceil(bubblesContentSize.height));
	// Centre on the CHARACTER, not the window — the sprite sits centred in
	// the 320px window; a window-centre anchor drifts ~90px off on dock.
	// Work-area values arrive in DIP; clamp in the pet's position space so
	// a physical-pixel drag does not park the stack against the wrong edge.
	const stackW = w * dipToPos;
	const stackH = h * dipToPos;
	const gap = BUBBLES_GAP_ABOVE_PET * dipToPos;
	let x = charCx - stackW / 2;
	const wa = screen.getDisplayMatching({ x: charCx * posToDip, y: petTop * posToDip, width: 1, height: 1 }).workArea;
	const waX = wa.x * dipToPos;
	const waY = wa.y * dipToPos;
	const waRight = (wa.x + wa.width) * dipToPos;
	const waBottom = (wa.y + wa.height) * dipToPos;
	x = Math.min(Math.max(x, waX), Math.max(waX, waRight - stackW));
	const y = placeBubblesStackY({
		petTop,
		petBottom: pb.y + pb.height,
		stackHeight: stackH,
		workAreaY: waY,
		workAreaBottom: waBottom,
		gap,
	});
	setPetBounds(bubblesWindow, { x: Math.round(x * posToDip), y: Math.round(y * posToDip), width: w, height: h });
	if (!bubblesWindow.isVisible()) bubblesWindow.showInactive();
}

/** Bubbles-window arm of the click-through poll: interactive only over the
 *  card union; the transparent padding ring passes clicks to the desktop.
 *  Uses a DIP cursor directly (this window is always DIP, independent of
 *  the pet's measured position space). `cursorScreenPoint` is the tick's
 *  shared read — the poll samples the pointer once for both windows. */
function updateBubblesClickThrough(cursorScreenPoint = null) {
	if (!bubblesWindow || bubblesWindow.isDestroyed() || !bubblesWindow.isVisible()) return;
	if (process.platform !== "darwin" && process.platform !== "win32") return;
	let ignore = true;
	if (bubblesHitbox) {
		const raw = cursorScreenPoint ?? screen.getCursorScreenPoint();
		const curDip = petCursorPhysical ? { x: raw.x / petPosScaleF, y: raw.y / petPosScaleF } : raw;
		const [wx, wy] = bubblesWindow.getPosition();
		ignore = !(
			curDip.x >= wx + bubblesHitbox.x &&
			curDip.x <= wx + bubblesHitbox.x + bubblesHitbox.width &&
			curDip.y >= wy + bubblesHitbox.y &&
			curDip.y <= wy + bubblesHitbox.y + bubblesHitbox.height
		);
	}
	if (ignore !== bubblesIgnoreState) {
		bubblesIgnoreState = ignore;
		bubblesWindow.setIgnoreMouseEvents(ignore);
	}
}

/** Interactive rect (window-relative) reported by the pet renderer —
 *  null = nothing interactive. */
let petHitbox = null;
/** Sprite-only rect (window coords, CSS px). The dock snap aligns the
 *  CHARACTER flush to the screen edge — the window is ~320px wide while
 *  the sprite is centered, so window-edge alignment leaves the pet
 *  visibly ~90px off the edge. */
let petRect = null;
/** Sprite left edge in window coords (fallback: hitbox, then window). */
function petCharLeft() {
	return petRect ? petRect.x : petHitbox ? petHitbox.x : 0;
}
/** Sprite right edge in window coords. */
function petCharRight() {
	if (petRect) return petRect.x + petRect.width;
	if (petHitbox) return petHitbox.x + petHitbox.width;
	return PET_WINDOW_SIZE.width;
}
/** Last ignore state, so the poll only calls setIgnoreMouseEvents on change. */
let petIgnoreState = null;
/** Last hover state pushed to the pet window (drives the hover mood row). */
let petHoverState = null;
/** Cursor is within reach of the sprite — drives the quick bar. Sticky:
 *  entering uses 40px, leaving 56px, so a cursor parked on the boundary
 *  cannot flicker the whole bar on and off. */
let petProximityState = false;
/** The quick bar is a text field right now. The window stays interactive for
 *  as long as this is true — otherwise the click-through poll drops the caret
 *  the moment the cursor moves off the bar. */
let petComposerOpen = false;
const PET_PROXIMITY_ENTER_CSS = 40;
const PET_PROXIMITY_EXIT_CSS = 56;
/**
 * Renderer pointer is DOWN on the pet but no move has been sent yet
 * (dragRef.pressed, before DRAG_THRESHOLD travel). The click-through poll
 * must not flip the window ignore state between down and the first
 * pet-drag-client — the renderer arms on pointerdown and disarms via
 * pet-drag-end (same channel as petDragLast's drag teardown).
 */
let petDragArmed = false;

// Drag anchor for pet-drag-client: the renderer sends window-relative
// client coords; main converts to screen space with the window position
// and diffs against this anchor. Window moves cancel out (position delta
// shifts clientX the other way), so the window tracks the pointer 1:1
// without the macOS Retina screenX logical/physical split. Non-null while
// a drag is in flight — also gates the click-through poll (F1).
let petDragLast = null;

// ── Drag-space calibration (renderer as ground truth, 2026-09-16) ───────
// Electron's DIP contract does NOT hold on every Windows environment
// (RDP / virtualized sessions / per-monitor DPI setups: the cursor API
// and/or the window APIs report physical px) — the old startup probes
// tried to detect this per machine, and the pure-DIP rewrite assumed the
// contract; both guess, and a wrong guess accumulates: the pet lags the
// cursor by (1 − 1/scale) per unit of travel, so "the farther you drag,
// the farther it falls behind". This measures instead.
//
// The pet renderer reports window.screenX/screenY alongside clientX/Y —
// Chromium's own on-screen position, DIP-true by construction and immune
// to whatever the OS window APIs do. While the window is stationary at
// drag start, one comparison each pins both spaces exactly:
//   cursorDIP = screenX + clientX           (window DIP + pointer-in-window DIP)
//   |raw − cursorDIP| small   → cursor API speaks DIP
//   |raw − cursorDIP×F| small → cursor API speaks physical (F = display scale)
//   getPosition vs screenX    → same test for the window position APIs
// The ratio (cursor-space units per position-space unit) then converts
// cursor travel into position space for the anchored drag; settle and the
// click-through poll convert CSS-px offsets the same way; persistence
// stores DIP so restore is space-consistent. No startup probes — the
// measurement happens at drag start, when the window is stationary and
// all three readings are mutually consistent.
let petCursorPhysical = false;
let petPosPhysical = false;
/** Display scale captured at the last calibration (persisted for restore). */
let petPosScaleF = 1;

/** CSS px (renderer DIP) → window-position space. */
function cssToPos(css) {
	return petPosPhysical ? css * petPosScaleF : css;
}

/** Cursor-space point → window-position space. */
function cursorToPos(point) {
	const k = (petCursorPhysical ? petPosScaleF : 1) / (petPosPhysical ? petPosScaleF : 1);
	return { x: point.x * k, y: point.y * k };
}

function calibrateDragSpace(clientX, clientY, screenX, screenY) {
	if (!petWindow || petWindow.isDestroyed()) return;
	if (!Number.isFinite(screenX) || !Number.isFinite(screenY) || !Number.isFinite(clientX) || !Number.isFinite(clientY)) {
		return;
	}
	// Scale precedence: the window's MEASURED DPI (win32, GetDpiForWindow)
	// beats Electron's display-matching guess. The guess has to pick a display
	// from the window rect and can land on a neighbour when the pet straddles
	// a boundary; the measured value is the factor Windows actually applies to
	// this window. Probing DPI *inside* an event (rather than on a timer) keeps
	// it on the same turn as the reading it will be compared against, so a
	// mid-drag DPI change cannot pair a stale factor with a fresh pointer.
	let scale = 0;
	let scaleRung = "measured";
	try {
		const dpi = win32Native.dpiForWindow(petWindow);
		if (Number.isFinite(dpi) && dpi > 0) scale = dpi / 96;
	} catch {
		// fall through to the display guess
	}
	if (!(scale > 0)) {
		const disp = screen.getDisplayMatching(petWindow.getBounds());
		scale = disp && disp.scaleFactor > 0 ? disp.scaleFactor : 1;
		scaleRung = "display-guess";
	}
	const raw = screen.getCursorScreenPoint();
	// The pointer has travelled the 8px drag threshold since pointerdown,
	// so the DIP estimate carries a small (~≤15px) baseline offset — orders
	// of magnitude below the ×F error a wrong hypothesis produces at any
	// real screen coordinate (e.g. ×1.25 at x=600 → 150px).
	const curDipX = screenX + clientX;
	const curDipY = screenY + clientY;
	const errCurDip = Math.abs(raw.x - curDipX) + Math.abs(raw.y - curDipY);
	const errCurPhys = Math.abs(raw.x - curDipX * scale) + Math.abs(raw.y - curDipY * scale);
	petCursorPhysical = errCurPhys < errCurDip;
	const [wx, wy] = petWindow.getPosition();
	const errPosDip = Math.abs(wx - screenX) + Math.abs(wy - screenY);
	const errPosPhys = Math.abs(wx - screenX * scale) + Math.abs(wy - screenY * scale);
	petPosPhysical = errPosPhys < errPosDip;
	petPosScaleF = scale;
	console.log(
		"[pet] drag-space calibrated:",
		JSON.stringify({
			scale,
			scaleSource: scaleRung,
			cursorPhysical: petCursorPhysical,
			posPhysical: petPosPhysical,
		}),
	);
}

// Dock-to-edge preference (settings → 宠物 → 挂靠左右侧): when enabled,
// dropping the pet within a margin of a screen edge snaps it flush to the
// work-area edge (with a visual dock indicator); when disabled, an
// out-of-bounds drop bounces back inside the work area.
let petDockEnabled = false;
/** Current dock side pushed to the pet renderer ("left" | "right" | null). */
let petDockSide = null;
/** Do-not-disturb: hide the pet for a fixed span, then bring it back.
 *  petDndUntil is the epoch ms the DND ends (null when inactive). */
let petDndTimer = null;
let petDndUntil = null;
/** 8-frame settle animation handle — cancelled if a drag starts mid-bounce. */
let petSettleTimer = null;

function cancelPetSettle() {
	if (petSettleTimer !== null) {
		clearInterval(petSettleTimer);
		petSettleTimer = null;
	}
}

/** Round a coordinate for setPosition. Math.round can yield -0 from
 *  fractional inputs (e.g. -0.335 → -0), and gin's int converter rejects
 *  -0 — and any fraction — with the "conversion failure from" TypeError. */
function intCoord(v) {
	const r = Math.round(v);
	return r === 0 ? 0 : r;
}

/** The single choke point for pet-window moves. gin only accepts int32:
 *  NaN, ±Infinity, fractions (Retina .5 DIP positions, e.g. -279.5), -0
 *  and beyond-±2^31 values (garbage from macOS multi-display coordinate
 *  flips) all throw the main-process "conversion failure from" dialog.
 *  Round + normalize here, drop the call when still not int32-safe.
 *
 *  COORDINATE CONTRACT (DIP everywhere, no runtime probes — 2026-09-16):
 *  Electron's documented contract on Windows is DIP for getPosition /
 *  setPosition / getCursorScreenPoint / workArea alike. The old code ran
 *  startup probes guessing DIP vs physical and multiplied by scaleFactor
 *  when a probe "detected" physical — a wrong guess (RDP, virtualized
 *  sessions, per-monitor DPI) scaled the whole drag loop and produced the
 *  non-100%-scaling drift. There are no probes anymore: every coordinate
 *  in this file is DIP, and the drag loop never reads the position back
 *  mid-drag (the old same-value guard read getPosition on every frame,
 *  feeding the async-setPosition feedback loop behind "keeps drifting
 *  while I hold the mouse still").
 *
 *  Update 2026-09-19: the contract above is still the point of departure, but
 *  the POSITION WRITE now reconciles (see setPetBounds). The contract tells us
 *  which units to speak; reconciliation handles the rounding the compositor
 *  applies when it converts DIP to physical pixels — the two are complementary,
 *  not alternatives. That subtlety is why setPetBounds is the ONLY position
 *  writer left: it reads the live rect before deciding to write, so an OS-side
 *  correction is never silently overwritten from a stale anchor.
 *
 *  int32-only: gin accepts nothing else. NaN, ±Infinity, fractions (Retina
 *  .5 DIP positions, e.g. -279.5), -0 and beyond-±2^31 values (garbage from
 *  macOS multi-display coordinate flips) all throw the main-process
 *  "conversion failure from" dialog. intCoord() rounds + normalizes;
 *  setPetBounds drops the write when the result is still not int32-safe. */

// ── Write choke point with read-back reconciliation (2026-09-19) ────────
// win32's SetWindowPos converts DIP → physical pixels per-monitor and rounds;
// the desktop window manager may additionally snap or clamp near edges. Writing
// the position alone leaves every one of those corrections UNAPPLIED to the
// anchor the drag loop works from — the delta is re-derived from a stale
// assumption on the next frame, so the error accumulates and the pet ends up
// permanently offset from the cursor by the time the user releases.
//
// setPetBounds() therefore reads the live rect first and only writes when it
// actually differs (clawd-on-desk's applyPetWindowBounds pattern) — a no-op
// frame costs one getBounds() and no native write, and a frame that DID get
// corrected by the OS is immediately visible to the next delta.
//
// setBounds() (not setPosition()) so width/height travel with the write: the
// content-driven height path changes the rect's height and y together, and
// splitting that into setPosition + setSize gives the compositor an
// intermediate frame at the wrong size.
//
// Every coordinate here is DIP (see the contract note above). This function
// does NOT convert spaces — it only normalizes to int32-safe values.
function setPetBounds(win, rect) {
	if (!win || win.isDestroyed()) return false;
	const x = intCoord(rect.x);
	const y = intCoord(rect.y);
	const w = intCoord(rect.width);
	const h = intCoord(rect.height);
	if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) {
		console.error("[pet] dropped invalid setBounds:", rect);
		return false;
	}
	if (Math.abs(x) > 1e7 || Math.abs(y) > 1e7 || w <= 0 || h <= 0 || w > 1e5 || h > 1e5) {
		console.error("[pet] dropped out-of-range setBounds:", rect);
		return false;
	}
	const cur = win.getBounds();
	if (cur.x === x && cur.y === y && cur.width === w && cur.height === h) return false;
	win.setBounds({ x, y, width: w, height: h });
	// Every pet-window move (drag, settle bounce, dock snap, reconcile)
	// lands here — the bubbles window rides on the sprite, so re-pin it.
	if (win === petWindow) layoutBubblesWindow();
	return true;
}

/** Move the pet window. The size is pinned to PET_WINDOW_SIZE rather than
 *  read back from the live rect: the pet window has been a fixed 320×290
 *  box since the bubbles split, and on machines where the read side
 *  (getBounds) and the write side (setBounds) disagree on the coordinate
 *  space (the RDP/per-monitor-DPI cases calibrateDragSpace measures for
 *  positions), echoing the read-back size into the next write ratchets the
 *  window bigger every drag frame — the sprite, anchored to the window
 *  bottom, then drifts off the cursor. Writing the canonical size each
 *  frame makes the drag self-healing instead. */
function setPetPosition(x, y) {
	if (!petWindow || petWindow.isDestroyed()) return false;
	const moved = setPetBounds(petWindow, {
		x,
		y,
		width: petWindowDesiredSize.width,
		height: petWindowDesiredSize.height,
	});
	// A real move (drag, settle, dock) re-anchors the capsule's bottom-centre
	// from the live rect; resize-only changes keep the existing anchor.
	if (moved || petFrameAnchor.current() === null) {
		if (petWindow && !petWindow.isDestroyed()) petFrameAnchor.capture(petWindow.getBounds());
	}
	return moved;
}

/** Resize the live pet window to `size`, keeping its bottom-center anchored
 *  and clamping the result into the work area of the display it sits on. */
function resizePetWindowTo(size) {
	if (!petWindow || petWindow.isDestroyed()) return false;
	let workArea;
	try {
		workArea = screen.getDisplayMatching(petWindow.getBounds()).workArea;
	} catch {
		try {
			workArea = screen.getPrimaryDisplay().workArea;
		} catch {
			return false;
		}
	}
	if (!workArea) return false;
	const frame = petFrameAnchor.resize({ current: petWindow.getBounds(), size, workArea });
	return setPetBounds(petWindow, frame);
}

// ── win32 topmost upkeep: watchdog (2026-09-19) ─────────────────────────
// 5s watchdog: cheap (one setAlwaysOnTop call), and the z-order loss it
// repairs is otherwise permanent. Runs only while the pet is visible.
const PET_TOPMOST_WATCHDOG_MS = 5000;
let petTopmostWatchdog = null;

/** True when `b` touches (or crosses) an edge of the work area containing its
 *  center. Tolerance 2 covers the rounding of a flush dock. Displays can be
 *  unavailable mid-topology-change, so a failure reads as "not near an edge"
 *  — the watchdog is the backstop for that case. */
function isNearWorkAreaEdge(b) {
	if (!b) return false;
	try {
		const wa = screen.getDisplayMatching(b).workArea;
		const T = 2;
		return (
			b.x <= wa.x + T ||
			b.y <= wa.y + T ||
			b.x + b.width >= wa.x + wa.width - T ||
			b.y + b.height >= wa.y + wa.height - T
		);
	} catch {
		return false;
	}
}

/**
 * Whether to stand down from the topmost band this tick.
 *
 * The foreground probe is a native call (win32-native.cjs, koffi → user32):
 * Electron's BrowserWindow.isFullScreen() only reports OUR OWN windows, so it
 * cannot see a fullscreen game. Without the probe the 5s watchdog claws the
 * z-order band back over a fullscreen app on every tick — the classic
 * desktop-pet annoyance.
 *
 * The probe fails open to "not fullscreen", i.e. the pet keeps its pre-FFI
 * behaviour if koffi or a DLL is unavailable.
 */
function shouldStandDownForFullscreen() {
	// Ours first: cheap, and always authoritative for our own windows.
	const ours = [mainWindow, miniWindow];
	if (ours.some(w => w && !w.isDestroyed() && w.isFullScreen && w.isFullScreen())) return true;
	return win32Native.isForegroundFullscreen();
}

function reassertPetTopmost() {
	if (process.platform !== "win32") return;
	if (!petWindow || petWindow.isDestroyed()) return;
	petWindow.setAlwaysOnTop(true, PET_TOPMOST_LEVEL);
}

function startPetTopmostWatchdog() {
	if (process.platform !== "win32") return;
	if (petTopmostWatchdog !== null) return;
	petTopmostWatchdog = setInterval(() => {
		if (!petVisible || !petWindow || petWindow.isDestroyed()) return;
		// DWM cloak runs FIRST and independently of the stand-down: a cloaked
		// pet is invisible while every JS-visible signal (isVisible,
		// WS_VISIBLE) stays green, so this is the only place it can be caught.
		// Sleep/wake and RDP reconnects are the prime cloak moments.
		recoverCloakedPet();
		// Never fight a fullscreen app for the z-order band.
		if (shouldStandDownForFullscreen()) return;
		reassertPetTopmost();
	}, PET_TOPMOST_WATCHDOG_MS);
}

/** Self-heal state for the cloak probe. */
let petCloakFailStreak = 0;
const PET_CLOAK_BACKOFF_BASE_MS = 10000;
const PET_CLOAK_BACKOFF_MAX_MS = 120000;

/**
 * Repair a DWM-cloaked pet window.
 *
 * Only APP (self-inflicted) cloaks are cleared. A SHELL cloak is frequently
 * legitimate — the user parked the window on another virtual desktop — and
 * un-cloaking it would drag the pet onto the desktop the user is looking at,
 * which is not our call. Without the IVirtualDesktopManager COM query that
 * distinguishes the two (clawd-on-desk does this via manual vtable dispatch)
 * we cannot tell them apart, so we recover conservatively: APP and
 * APP|INHERITED only.
 *
 * Backs off exponentially after a failure so a persistently-cloaked window
 * does not get hammered every tick.
 */
function recoverCloakedPet() {
	if (!petWindow || petWindow.isDestroyed()) return;
	if (petCloakCooldownUntil > Date.now()) return;
	const flag = win32Native.readCloakState(petWindow);
	if (flag === 0) {
		petCloakFailStreak = 0;
		return;
	}
	if ((flag & CLOAK_APP) === 0) return; // SHELL-only: likely another desktop
	console.log(`[pet] DWM cloak detected (flag=${flag}); attempting un-cloak`);
	if (!win32Native.uncloak(petWindow)) {
		petCloakFailStreak += 1;
		petCloakCooldownUntil =
			Date.now() + Math.min(PET_CLOAK_BACKOFF_BASE_MS * 2 ** petCloakFailStreak, PET_CLOAK_BACKOFF_MAX_MS);
		return;
	}
	// DWM accepted it; re-show and re-top. showInactive so we never steal focus.
	petWindow.showInactive();
	reassertPetTopmost();
	if (win32Native.readCloakState(petWindow) === 0) {
		petCloakFailStreak = 0;
		petCloakCooldownUntil = 0;
		console.log("[pet] DWM cloak cleared");
	} else {
		petCloakFailStreak += 1;
		petCloakCooldownUntil =
			Date.now() + Math.min(PET_CLOAK_BACKOFF_BASE_MS * 2 ** petCloakFailStreak, PET_CLOAK_BACKOFF_MAX_MS);
	}
}
let petCloakCooldownUntil = 0;

function stopPetTopmostWatchdog() {
	if (petTopmostWatchdog !== null) {
		clearInterval(petTopmostWatchdog);
		petTopmostWatchdog = null;
	}
}

/** Dock or clamp the pet window inside the work area after a drag. */
function settlePetWindow() {
	if (!petWindow || petWindow.isDestroyed()) return;
	cancelPetSettle();
	const waRaw = screen.getDisplayMatching(petWindow.getBounds()).workArea;
	const [wx, wy] = petWindow.getPosition();
	// Use the ACTUAL window size — a stale 320×290 assumption would let a
	// 340-wide (panel-open) window hang 20px past the right edge.
	const { width: w, height: h } = petWindow.getBounds();
	// Work-area space detection: window APIs should share one space, but
	// virtualized environments disagree. If the position sits outside the
	// unscaled work area yet inside the ×F one, scale the area to match —
	// otherwise the clamp would shove the pet to a wrong edge.
	const insideArea = a => wx >= a.x && wy >= a.y && wx <= a.x + a.width && wy <= a.y + a.height;
	let wa = waRaw;
	if (!insideArea(wa) && petPosScaleF !== 1) {
		const scaled = {
			x: waRaw.x * petPosScaleF,
			y: waRaw.y * petPosScaleF,
			width: waRaw.width * petPosScaleF,
			height: waRaw.height * petPosScaleF,
		};
		if (insideArea(scaled)) wa = scaled;
	}
	// Sprite offsets are renderer CSS px — convert to position space so the
	// dock alignment aligns the CHARACTER flush to the edge on every
	// environment (the sprite is centered, so window-edge alignment would
	// leave the pet visibly ~90px off the edge).
	const cssK = petPosPhysical ? petPosScaleF : 1;
	const charL = petCharLeft() * cssK;
	const charR = petCharRight() * cssK;
	let x = wx;
	let y = wy;
	let side = null;
	if (petDockEnabled) {
		const MARGIN = 32 * cssK;
		if (wx + charL <= wa.x + MARGIN) {
			x = wa.x - charL;
			side = "left";
		} else if (wx + charR >= wa.x + wa.width - MARGIN) {
			x = wa.x + wa.width - charR;
			side = "right";
		}
		y = Math.min(Math.max(wy, wa.y), wa.y + wa.height - h);
	} else {
		x = Math.min(Math.max(wx, wa.x), wa.x + wa.width - w);
		y = Math.min(Math.max(wy, wa.y), wa.y + wa.height - h);
	}
	if (x !== wx || y !== wy) {
		// Short ease-out bounce to the settle position (180ms, 8 frames).
		// setPetPosition drops any frame whose value is not int32-safe
		// (coordinate-flip garbage) instead of crashing the main process,
		// and skips the native write when the rect already matches.
		// Windows: no glide — the release slide reads as "keeps moving
		// after I stopped" (the OS window move is less tight than macOS's,
		// so the bounce is far more visible); snap to the settle position.
		if (process.platform === "win32") {
			setPetPosition(x, y);
			// The snapped rect may straddle a work-area edge, which is
			// exactly where win32 drops the topmost band.
			reassertPetTopmost();
		} else {
			const fromX = wx;
			const fromY = wy;
			let frame = 0;
			petSettleTimer = setInterval(() => {
				frame += 1;
				const t = frame / 8;
				const ease = 1 - Math.pow(1 - t, 3);
				setPetPosition(fromX + (x - fromX) * ease, fromY + (y - fromY) * ease);
				if (frame >= 8) {
					clearInterval(petSettleTimer);
					petSettleTimer = null;
				}
			}, 20);
		}
	}
	if (side !== petDockSide && !petWindow.isDestroyed()) {
		petDockSide = side;
		petWindow.webContents.send("pet:dock", { side });
	}
}

// ── Topology / wake self-heal (2026-09-19) ──────────────────────────────
// Three ways the pet strands itself off-screen or at the wrong size, none of
// which any single event covers:
//
//  1. display-removed — the saved/window rect lives in a coordinate space that
//     no longer exists (the monitor is unplugged; on win32 its origin can be
//     negative, or overlap another display's). The pet is simply unreachable
//     until restart, because loadPetPosition() rejects the stale rect next
//     launch and silently falls back to the default corner.
//  2. display-metrics-changed — DPI change / RDP reconnect. Arrives in BURSTS;
//     clamping on every event makes the pet visibly jitter mid-transition, so
//     the geometry work is debounced to the settled state (clawd-on-desk does
//     exactly this, and it is why removed/added stay immediate below).
//  3. sleep/wake — the DPI flux on resume can leave the HWND with a stale size
//     (repeatedly re-writing the drifted size "ratchets" it larger each cycle:
//     clawd's #408, "the longer it sleeps, the bigger it gets"). We pin the
//     size back to PET_WINDOW_SIZE instead of trusting the current one.
//
// Everything here is best-effort and must never throw into an event handler.
const PET_METRICS_DEBOUNCE_MS = 400;
let petMetricsTimer = null;

/** Nearest work area to a point, with a primary-display fallback. Displays can
 *  be momentarily empty during a topology change (clawd #93: reading
 *  displays[0] on an empty array crashes), so this never assumes an array. */
function petNearestWorkArea(x, y) {
	try {
		return screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) }).workArea;
	} catch {
		// fall through
	}
	try {
		return screen.getPrimaryDisplay().workArea;
	} catch {
		return null;
	}
}

/**
 * Pull the pet back into a real work area and restore its expected size.
 *
 * Deliberately positional-only when the rect is still valid: a user who
 * parked the pet in a specific spot must not be moved to the center by a
 * routine DPI event. Only a rect that is genuinely unreachable (its center
 * falls outside EVERY display) gets relocated.
 */
function reconcilePetWindow(reason) {
	if (!petWindow || petWindow.isDestroyed()) return;
	let b;
	try {
		b = petWindow.getBounds();
	} catch {
		return;
	}
	// Is the window reachable at all? Test the CENTER: a window half-off a
	// screen is still findable by the user, a center outside every work area
	// means truly gone.
	let displays = [];
	try {
		displays = screen.getAllDisplays();
	} catch {
		// leave empty — treated as "unknown", never as "gone"
	}
	const cx = b.x + b.width / 2;
	const cy = b.y + b.height / 2;
	const reachable =
		displays.length === 0 ||
		displays.some(d => {
			const wa = d.workArea;
			return cx >= wa.x && cx < wa.x + wa.width && cy >= wa.y && cy < wa.y + wa.height;
		});

	// Size is ALWAYS restored: the wake DPI flux is what ratchets it, and the
	// current desired size (classic box or capsule content) is the single
	// source of truth for the window size.
	const desired = petWindowDesiredSize;
	const needsSize = b.width !== desired.width || b.height !== desired.height;
	if (petFrameAnchor.current() === null) petFrameAnchor.capture(b);

	if (!reachable) {
		const wa = petNearestWorkArea(
			Number.isFinite(cx) ? cx : 0,
			Number.isFinite(cy) ? cy : 0,
		);
		if (wa) {
			const x = wa.x + Math.max(0, Math.round((wa.width - desired.width) / 2));
			const y = wa.y + Math.max(0, Math.round((wa.height - desired.height) / 2));
			console.log(`[pet] reconcile (${reason}): rect unreachable, recentering`);
			setPetBounds(petWindow, { x, y, width: desired.width, height: desired.height });
			petFrameAnchor.capture(petWindow.getBounds());
			petPosDirty = true;
		}
	} else if (needsSize) {
		// Keep the bottom edge fixed: the sprite is anchored to the window
		// bottom, so growing upward never moves the pet on screen.
		const y = b.y + b.height - desired.height;
		console.log(`[pet] reconcile (${reason}): size ${b.width}x${b.height} → ${desired.width}x${desired.height}`);
		setPetBounds(petWindow, { x: b.x, y, width: desired.width, height: desired.height });
		petFrameAnchor.capture(petWindow.getBounds());
		petPosDirty = true;
	} else {
		// Display topology / DPI settled without a resize: resync the saved
		// anchor with the rect the OS actually reports.
		petFrameAnchor.capture(b);
	}
	reassertPetTopmost();
}

function scheduleReconcileAfterMetrics() {
	if (petMetricsTimer !== null) clearTimeout(petMetricsTimer);
	petMetricsTimer = setTimeout(() => {
		petMetricsTimer = null;
		reconcilePetWindow("display-metrics-changed");
	}, PET_METRICS_DEBOUNCE_MS);
}

function installPetDisplayListeners() {
	if (petDisplayListenersInstalled) return;
	petDisplayListenersInstalled = true;
	// Immediate: these rescue the pet off a display that just vanished or
	// appeared, and must not wait out the metrics debounce.
	screen.on("display-removed", () => reconcilePetWindow("display-removed"));
	screen.on("display-added", () => reconcilePetWindow("display-added"));
	// Debounced: DPI changes and RDP reconnects fire in bursts, and clamping
	// on each event jitters the pet through the whole transition.
	screen.on("display-metrics-changed", scheduleReconcileAfterMetrics);
}
let petDisplayListenersInstalled = false;

/** One poll pass over the pet window's interactive surface, proximity halo,
 *  gaze vector and bubbles. `cursorScreenPoint` is the tick's shared cursor
 *  read; omitting it reads the OS cursor here, which is what the one-shot
 *  geometry handlers need (they run off a renderer report, not the timer). */
function updatePetClickThrough(cursorScreenPoint = null) {
	if (!petWindow || petWindow.isDestroyed() || !petVisible) return;
	const cursorRaw = cursorScreenPoint ?? screen.getCursorScreenPoint();
	// darwin + win32: transparent pet window must not block the desktop.
	// (Linux stays fully interactive — click-through via setIgnoreMouseEvents
	// is unverified on the same poll path, so that arm stays gated.) Proximity
	// and gaze do not depend on click-through — they only read the OS cursor —
	// and run everywhere; without them Linux never received pet:proximity and
	// the quick bar could not expand.
	if (process.platform === "darwin" || process.platform === "win32") {
		let ignore = true;
		// Never click-through mid-drag: pointer capture depends on the window
		// receiving events. petDragArmed covers pointerdown-before-first-move
		// (the renderer arms on down, disarms via pet-drag-end); petDragLast
		// covers an in-flight drag (armed on the first pet-drag-client).
		if (petDragArmed || petDragLast !== null) {
			ignore = false;
		} else if (petComposerOpen) {
			// The quick bar became a text field: the window must keep receiving
			// mouse and keyboard, or the caret is dropped the moment the cursor
			// steps off the (now invisible) bar. The composer is dismissed by
			// Escape or by submitting, not by the cursor leaving.
			ignore = false;
		} else if (petHitbox) {
			// All three spaces (cursor / window position / renderer CSS px) are
			// converted into window-position space before comparing — on a
			// contract-holding machine every factor is 1 (zero cost).
			const cursor = cursorToPos(cursorRaw);
			const [wx, wy] = petWindow.getPosition();
			const hx = wx + cssToPos(petHitbox.x);
			const hy = wy + cssToPos(petHitbox.y);
			ignore = !(
				cursor.x >= hx &&
				cursor.x <= hx + cssToPos(petHitbox.width) &&
				cursor.y >= hy &&
				cursor.y <= hy + cssToPos(petHitbox.height)
			);
		}
		if (ignore !== petIgnoreState) {
			petIgnoreState = ignore;
			petWindow.setIgnoreMouseEvents(ignore);
		}
		// Hover is the cursor-vs-hitbox test, not the inverse of click-through.
		// Composer focus keeps the window interactive while the cursor is
		// elsewhere, and that must not pin the hover face.
		let hovering = false;
		if (petHitbox) {
			const cursor = cursorToPos(cursorRaw);
			const [wx, wy] = petWindow.getPosition();
			const hx = wx + cssToPos(petHitbox.x);
			const hy = wy + cssToPos(petHitbox.y);
			hovering =
				cursor.x >= hx &&
				cursor.x <= hx + cssToPos(petHitbox.width) &&
				cursor.y >= hy &&
				cursor.y <= hy + cssToPos(petHitbox.height);
		} else if (!ignore && !petComposerOpen) {
			hovering = true;
		}
		if (hovering !== petHoverState && !petWindow.isDestroyed()) {
			petHoverState = hovering;
			petWindow.webContents.send("pet:hover", hovering);
		}
	}
	// Proximity drives the quick bar, and it is deliberately NOT `hovering`:
	// `hovering` is a strict hitbox test, while the bar has to appear as the
	// cursor approaches the pet — reaching for a control that only exists
	// once you are already on the sprite means the first attempt hits the
	// desktop. Enter 40px / leave 56px is the hysteresis that keeps a cursor
	// resting on the boundary from flickering the whole bar.
	if (!petWindow.isDestroyed()) {
		const cursor = cursorToPos(cursorRaw);
		const [wx, wy] = petWindow.getPosition();
		// Distance to the sprite rect (the interaction target), not to the
		// window: the 320×290 window is mostly transparent padding, so a
		// window-rect test would pop the bar ~100px early on every side.
		const rect = petRect ?? petHitbox;
		// No rect means the renderer has not reported the sprite yet (or
		// reported it gone). Proximity is measured FROM the sprite, so there is
		// nothing to be near: holding the previous value here kept an open bar
		// expanded for as long as the report stayed missing.
		let near = false;
		if (rect) {
			const left = wx + cssToPos(rect.x);
			const top = wy + cssToPos(rect.y);
			const dx = Math.max(left - cursor.x, 0, cursor.x - (left + cssToPos(rect.width)));
			const dy = Math.max(top - cursor.y, 0, cursor.y - (top + cssToPos(rect.height)));
			const threshold = cssToPos(petProximityState ? PET_PROXIMITY_EXIT_CSS : PET_PROXIMITY_ENTER_CSS);
			near = dx * dx + dy * dy <= threshold * threshold;
		}
		if (near !== petProximityState) {
			petProximityState = near;
			petWindow.webContents.send("pet:proximity", near);
		}
	}
	// Gaze piggybacks on this same poll: the cursor is already in hand, so
	// eye-following costs one subtraction and a bounded send. The vector is
	// the cursor offset from the window centre, normalized by GAZE_RANGE
	// CSS px (full deflection well before the screen edge) and clamped —
	// the renderer eases the eyes toward it, so the poll cadence reads smooth.
	if (!petWindow.isDestroyed()) {
		const cursor = cursorToPos(cursorRaw);
		const bounds = petWindow.getBounds();
		const cx = petWindow.getPosition()[0] + cssToPos(bounds.width / 2);
		const cy = petWindow.getPosition()[1] + cssToPos(bounds.height / 2);
		const range = Math.max(1, cssToPos(PET_GAZE_RANGE_CSS));
		let gx = (cursor.x - cx) / range;
		let gy = (cursor.y - cy) / range;
		const len = Math.hypot(gx, gy);
		if (len > 1) {
			gx /= len;
			gy /= len;
		}
		if (
			!petGazeState ||
			Math.abs(gx - petGazeState.x) > PET_GAZE_EPSILON ||
			Math.abs(gy - petGazeState.y) > PET_GAZE_EPSILON
		) {
			petGazeState = { x: gx, y: gy };
			petWindow.webContents.send("pet:gaze", petGazeState);
		}
	}
}

/** Gaze-following tuning: full eye deflection at this many CSS px from
 *  the window centre, and the minimum vector change worth an IPC send.
 *
 *  RANGE was 420 — too wide: the useful deflection band (where the eyes are
 *  actually chasing the cursor) collapsed into the first ~1/3 of the travel
 *  and the rest of the screen produced identical full deflection, so the
 *  tracking read as sluggish and weak (user report 2026-09-20). 260px puts
 *  a normal desktop working distance inside the range, so moving the mouse
 *  across the pet's own neighbourhood sweeps the eyes across their full
 *  arc. Combined with the raised GAZE_TRAVEL (pet-face.ts) the follow is
 *  both larger and more responsive. */
const PET_GAZE_RANGE_CSS = 260;
const PET_GAZE_EPSILON = 0.01;
/** Last pushed gaze vector — also the "window hidden" reset handle. */
let petGazeState = null;

// Pointer poll interval. Runs ONLY while the pet is visible — an always-on
// interval would wake the main process (and hit screen.getCursorScreenPoint)
// even on machines that never enable the pet. Started by setPetVisible(true),
// stopped on hide/close.
//
// 60ms, not BitFun's 120ms, because the leave is a sampled edge: the bar
// fades out over --duration-quick (150ms), so a cursor that crosses the 56px
// exit radius costs one tick plus the fade before the bar is invisible. At
// 120ms that is 270ms worst case — under a second of a loaded CI runner's
// software rendering the user could still see the bar while the pointer is
// long gone. Halving the period takes the worst case to ~210ms. It is not a
// CPU regression: the tick samples the pointer ONCE and shares it with both
// windows (three reads per pass before), so the OS round-trip rate drops from
// ~33/s to ~17/s on win/mac and stays ~17/s on Linux.
const PET_CURSOR_POLL_MS = 60;
let petClickThroughTimer = null;
let petPollDirty = true;
let lastPolledCursor = null;

function startPetClickThroughPoll() {
	if (petClickThroughTimer !== null) return;
	petPollDirty = true;
	lastPolledCursor = null;
	petClickThroughTimer = setInterval(() => {
		const cursor = screen.getCursorScreenPoint();
		if (
			!petPollDirty &&
			!petDragLast &&
			!petDragArmed &&
			!petComposerOpen &&
			lastPolledCursor !== null &&
			cursor.x === lastPolledCursor.x &&
			cursor.y === lastPolledCursor.y
		) {
			return;
		}
		petPollDirty = false;
		lastPolledCursor = cursor;
		updatePetClickThrough(cursor);
		updateBubblesClickThrough(cursor);
	}, PET_CURSOR_POLL_MS);
}

function stopPetClickThroughPoll() {
	if (petClickThroughTimer !== null) {
		clearInterval(petClickThroughTimer);
		petClickThroughTimer = null;
	}
}

/** Clear a pending DND without touching visibility. */
function clearPetDnd() {
	if (petDndTimer !== null) {
		clearTimeout(petDndTimer);
		petDndTimer = null;
	}
	petDndUntil = null;
}

/** Hide the pet for `minutes`, then restore it automatically. */
function startPetDnd(minutes) {
	const ms = Math.max(1, Math.floor(Number(minutes) || 30)) * 60000;
	clearPetDnd();
	setPetVisible(false);
	petDndUntil = Date.now() + ms;
	petDndTimer = setTimeout(() => {
		petDndTimer = null;
		petDndUntil = null;
		if (!petVisible) setPetVisible(true);
	}, ms);
}

/** Cancel an active DND and show the pet again. */
function cancelPetDnd() {
	if (petDndTimer === null && petDndUntil === null) return;
	clearPetDnd();
	setPetVisible(true);
}

function clearPetHideTimer() {
	if (petHideTimer !== null) {
		clearTimeout(petHideTimer);
		petHideTimer = null;
	}
}

/** The actual hide (and the teardown that belongs to it). Deferred behind the
 *  dissolve by setPetVisible(false). */
function hidePetWindow() {
	if (!petWindow || petWindow.isDestroyed()) return;
	petWindow.hide();
	stopPetClickThroughPoll();
	stopPetTopmostWatchdog();
	// layoutBubblesWindow keys off the live pet window, so the stack stays
	// through the dissolve and only hides once the pet window is gone.
	layoutBubblesWindow();
}

function setPetVisible(visible) {
	if (visible) {
		// A show inside the dissolve keeps the window it was about to hide.
		clearPetHideTimer();
		// A manual show (settings toggle, context menu) also exits DND.
		clearPetDnd();
		const win = createPetWindow();
		win.showInactive();
		petVisible = true;
		installPetDisplayListeners();
		startPetClickThroughPoll();
		startPetTopmostWatchdog();
		// Replay the entrance on a live renderer — a freshly created window
		// still loading plays it on mount instead.
		if (!win.webContents.isLoading()) win.webContents.send("pet:showing");
	} else if (petWindow && !petWindow.isDestroyed()) {
		petVisible = false;
		// A hide mid-drag can drop the pointerup; a stale anchor would
		// jump the window on the first move of the next drag.
		petDragLast = null;
		if (petReducedMotion) {
			clearPetHideTimer();
			hidePetWindow();
		} else if (petHideTimer === null) {
			// The renderer dissolves the sphere into particles first; the
			// window must stay on screen for that. A second hide request
			// neither restarts the animation nor extends the wait.
			petWindow.webContents.send("pet:animating-out");
			petHideTimer = setTimeout(() => {
				petHideTimer = null;
				hidePetWindow();
			}, PET_HIDE_DELAY_MS);
		}
	}
	// The bubbles window rides on the pet's visibility.
	layoutBubblesWindow();
	// Approval hotkeys follow the pet's visibility (registered only while
	// the pet window is showing AND an approval is pending).
	petSyncApprovalHotkeys();
}

// Position persistence is throttled: a sync fs write per pointermove
// (~60-125Hz during a drag) would jank the main process. At most one
// write per 150ms while dragging; the final position is flushed by
// pet-drag-end (and pet-drag-client's anchor lives in petDragLast).
let petLastPosWrite = 0;
/** Set when a throttled write was skipped, so drag-end can flush it. Resolved
 *  lazily at use sites (`let` hoisting would otherwise TDZ-reject an early
 *  reconcile during startup display events). */
let petPosDirty = false;

function persistPetPos() {
	if (!petWindow || petWindow.isDestroyed()) return;
	try {
		// Persist the FULL rect, converted to DIP (position space → DIP via
		// the measured environment factor) plus the space flags — the
		// restore validates in DIP and converts back on placement, so the
		// stored file is space-consistent across environments.
		const dip = petPosPhysical ? petPosScaleF : 1;
		const [x, y] = petWindow.getPosition();
		const [w, h] = petWindow.getSize();
		fs.writeFileSync(
			petPosFile(),
			JSON.stringify({
				x: x / dip,
				y: y / dip,
				w: w / dip,
				h: h / dip,
				// The pet's BOTTOM edge, in DIP. The restore recreates the
				// window at BASE height (bubbles/panel grow the window upward
				// at runtime), so the top-left `y` alone is the wrong anchor:
				// saved while the panel was open it restored the pet h−290px
				// higher than where the user left it — and a bottom-near
				// work-area-edge rect failed the visibility check outright,
				// falling back to the default corner (「拖拽的位置偏移」).
				// The bottom edge is the invariant the sprite hangs from
				// (reconcile keeps it fixed too).
				bottom: (y + h) / dip,
				dock: petDockEnabled,
				posPhysical: petPosPhysical,
				cursorPhysical: petCursorPhysical,
				scale: petPosScaleF,
			}),
		);
	} catch {
		// position persistence is best-effort
	}
}

function flushPetPos() {
	if (!petPosDirty) return;
	petPosDirty = false;
	persistPetPos();
}

function focusMainFromPet() {
	if (mainWindow && !mainWindow.isDestroyed()) {
		if (process.platform === "darwin") app.focus({ steal: true });
		if (mainWindow.isMinimized()) mainWindow.restore();
		mainWindow.show();
		mainWindow.focus();
	}
}

// (The 2026-09-16 single-window merge killed the old bubble-window section
// that used to live here — bubbles/panel are DOM in the pet window now; see
// pet-set-content-size for the only geometry they still negotiate.)
// Tray diag — file log (stdout is buffered/unreliable under start /b).
const TRAY_DIAG = path.join(os.tmpdir(), "musepi-tray-diag.log");
function trayLog(msg) {
	try { fs.appendFileSync(TRAY_DIAG, `${new Date().toISOString()} ${msg}\n`); } catch {}
}

// ── Self-drawn frosted tray menu (win32) ─────────────────────────────────
// The native Electron Menu renders as a classic Win32 menu on Windows —
// no acrylic. Windows 11 gets a real BrowserWindow with DWM Acrylic that
// pops above the tray icon (the same material the main window uses);
// macOS/Linux keep the native Menu (system vibrancy / theme glass).
let trayMenuWindow = null;
// Fixed-size tray menu: the renderer lays out internally and scrolls when
// content overflows (sessions + provider usage can outgrow the window), so
// the main process never resizes it dynamically.
const TRAY_MENU_HEIGHT = 440;
let trayMenuLastShow = 0;

function createTrayMenuWindow() {
	if (trayMenuWindow && !trayMenuWindow.isDestroyed()) return trayMenuWindow;
	trayMenuWindow = new BrowserWindow({
		width: 316,
		height: TRAY_MENU_HEIGHT,
		title: "MusePi",
		frame: false,
		// Self-drawn frosted menu surface (tray.cjs routes BOTH win32 and
		// darwin here — macOS switched off the native Menu on 2026-08-17):
		// Native-material platforms run an opaque window (macOS popover
		// vibrancy / Win11 acrylic brushes) and the renderer paints the
		// solid ultrathick pane over it. A transparent window does let
		// frameless acrylic sample the desktop (electron#38532), but the
		// DWM frame insets then nest visibly inside the pane rim on real
		// windows — several nested rectangles instead of one clean panel
		// (verified on Win11 26H2 / Electron 45.3.4). The solid surface
		// reads cleaner, so transparency stays off on those branches.
		// Windows 10 / Linux: transparent per-pixel window; the renderer
		// self-draws the same ultrathick surface.
		transparent: !(process.platform === "darwin" || (process.platform === "win32" && IS_WIN11)),
		...(process.platform === "darwin" ? { vibrancy: "popover" } : {}),
		...(process.platform === "win32" && IS_WIN11 ? { backgroundMaterial: "acrylic" } : {}),
		backgroundColor: "#00000000",
		alwaysOnTop: true,
		skipTaskbar: true,
		resizable: false,
		fullscreenable: false,
		show: false,
		webPreferences: {
			preload: path.join(__dirname, "preload.cjs"),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			backgroundThrottling: false,
		},
	});
	trayMenuWindow.setAlwaysOnTop(true, "pop-up-menu");
	attachVisibilityThrottling(trayMenuWindow, true);
	trayMenuWindow.loadFile(path.join(DIST_DIR, "tray-menu.html"));
	// Diag: is the preload bridge actually exposed to this window?
	trayMenuWindow.webContents.on("did-finish-load", () => {
		trayMenuWindow?.webContents
			.executeJavaScript("JSON.stringify({ api: typeof window.electronAPI, tray: typeof window.electronAPI?.trayMenu })")
			.then(t => trayLog(`bridges ${t}`))
			.catch(err => trayLog(`bridge check err: ${err?.message}`));
	});
	trayMenuWindow.webContents.on("preload-error", (_e, preloadPath, error) => {
		trayLog(`preload-error ${preloadPath}: ${error?.message}`);
	});
	trayMenuWindow.webContents.on("console-message", (event) => {
		trayLog(`renderer: ${event.message}`);
	});
	// Click-away closes the menu — but DEBOUNCED: a blur can fire while
	// the click that should activate a menu button is in flight (window
	// activation races the pointer-down), and hiding immediately would
	// eat the click. Only hide if still unfocused 150ms later.
	let blurTimer = null;
	trayMenuWindow.on("blur", () => {
		if (Date.now() - trayMenuLastShow < 200) return; // focus race after show
		if (blurTimer) clearTimeout(blurTimer);
		blurTimer = setTimeout(() => {
			if (trayMenuWindow && !trayMenuWindow.isDestroyed() && !trayMenuWindow.isFocused()) {
				trayLog("menu hide (blur, still unfocused)");
				trayMenuWindow.hide();
			}
		}, 150);
	});
	trayMenuWindow.on("focus", () => {
		if (blurTimer) {
			clearTimeout(blurTimer);
			blurTimer = null;
		}
	});
	return trayMenuWindow;
}

function positionTrayMenu(win, bounds, clickPoint) {
	const [width, height] = win.getSize();
	const trayBounds = bounds && Number.isFinite(bounds.x) && Number.isFinite(bounds.y) ? bounds : null;
	// macOS click positions are window-relative; Windows reports screen
	// coordinates. Read the cursor on macOS so the point is comparable to the
	// display rectangles. A missing point leaves the icon (or the primary work
	// area) to pick the display.
	let point = null;
	try {
		if (process.platform === "win32" && clickPoint && Number.isFinite(clickPoint.x) && Number.isFinite(clickPoint.y)) {
			point = { x: clickPoint.x, y: clickPoint.y };
		} else {
			const cursor = screen.getCursorScreenPoint();
			if (cursor && Number.isFinite(cursor.x) && Number.isFinite(cursor.y)) point = cursor;
		}
	} catch {
		point = null;
	}
	const icon =
		trayBounds && trayBounds.width > 0
			? { x: trayBounds.x + trayBounds.width / 2, y: trayBounds.y }
			: null;
	const displayPoint = point ?? icon ?? screen.getPrimaryDisplay().workArea;
	const display = screen.getDisplayNearestPoint(displayPoint);
	const { x, y } = trayMenuPosition({
		width,
		height,
		trayBounds,
		point,
		display,
		platform: process.platform,
	});
	win.setPosition(x, y);
}

function toggleTrayMenu(bounds, clickPoint) {
	const win = createTrayMenuWindow();
	if (win.isVisible()) {
		trayLog("menu hide (was visible)");
		win.hide();
		return;
	}
	positionTrayMenu(win, bounds, clickPoint);
	trayMenuLastShow = Date.now();
	if (win.webContents.isLoading()) {
		// First open: the window was just created and tray-menu.html is
		// still loading — showing now paints a blank/frosted rectangle
		// (the "delayed menu" on Windows). Position first, reveal once the
		// renderer finished, so the first click opens a fully-rendered menu.
		trayLog("menu show (waiting for load)");
		win.webContents.once("did-finish-load", () => {
			if (trayMenuWindow === win && !win.isDestroyed()) {
				win.show();
				win.focus();
			}
		});
		return;
	}
	win.show();
	win.focus();
	// Windows focus races the pointer click that opened the menu — the
	// window can blur immediately after show() even though it is about to
	// receive the click. Ignore blurs in the 200ms after showing.
	trayLog(`menu show at ${JSON.stringify(win.getBounds())} focused=${win.isFocused()}`);
}

function hideTrayMenu() {
	if (trayMenuWindow && !trayMenuWindow.isDestroyed() && trayMenuWindow.isVisible()) {
		trayLog("menu hide (action)");
		trayMenuWindow.hide();
	}
}

// Tray menu window IPC — actions reuse the shared tray action router.
ipcMain.on("tray-menu:action", (_event, payload) => {
	trayLog(`ipc action ${JSON.stringify(payload)}`);
	const { type, ...params } = payload ?? {};
	handleTrayAction({ type, ...params });
	// Click intents dismiss the menu; geometry reports must not. set-size
	// lands ~20ms after show (renderer observers) — hiding on it flashed
	// the menu open and shut on every warm right-click.
	if (type !== "quit" && type !== "set-size") hideTrayMenu();
});

// ── Single-window content sizing (merged 2026-09-16) ────────────────────
// Bubbles and the interaction panel used to live in their own window that
// chased the pet window on every move (syncBubbleWindow) — the source of
// the relative-drift bug family. They now render INSIDE the pet window;
// the only main-process job left is growing/shrinking the window upward
// (bottom edge fixed → the sprite never moves on screen) via pet-set-
// content-size, handled next to the other pet IPC handlers below.

// ── Menu-bar tray (openchamber tray parity) ─────────────────────────────
// Sessions are polled from the daemon (session.list over the daemon
// WebSocket, same port file the renderer's RPC client uses) so the menu
// stays live even when the main window is closed. Clicking a row routes
// through the same pet:open-session bridge the pet panel uses.
let trayController = null;
let trayWs = null;
let trayPollTimer = null;
let trayClosed = false;

function traySend(method, params) {
	if (!trayWs || trayWs.readyState !== 1 /* OPEN */) return;
	trayWs.send(JSON.stringify({ jsonrpc: "2.0", id: "tray", method, params }));
}

function trayFetchState() {
	traySend("tray.state", {});
}

// Request/reply on the same tray socket. `traySend` above is fire-and-forget
// under the shared "tray" id (state pushes use it); the "always allow" write
// below needs the answer (read-modify-write of the approval policy record), so
// it takes a unique id and settles through this map. The onmessage handler
// resolves pending ids first and only then treats "tray" frames as state.
let trayRequestSeq = 0;
const trayPending = new Map();
/** Daemon event envelopes ride the same socket: { kind, seq, payload }. */
const trayEventListeners = new Set();
function onTrayEvent(cb) {
	trayEventListeners.add(cb);
	return () => trayEventListeners.delete(cb);
}
function notifyTrayEvent(event) {
	for (const cb of trayEventListeners) {
		try {
			cb(event);
		} catch {
			// a broken listener must not stop the socket
		}
	}
}

function trayRequest(method, params, timeoutMs = 4000) {
	if (!trayWs || trayWs.readyState !== 1 /* OPEN */) return Promise.resolve(null);
	const id = `tray-r${++trayRequestSeq}`;
	return new Promise((resolve) => {
		const timer = setTimeout(() => {
			trayPending.delete(id);
			resolve(null);
		}, timeoutMs);
		trayPending.set(id, (result) => {
			clearTimeout(timer);
			resolve(result);
		});
		try {
			trayWs.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
		} catch {
			clearTimeout(timer);
			trayPending.delete(id);
			resolve(null);
		}
	});
}

/** Wait for the tray socket (created by ensureTray's tick) to open. */
async function ensureDaemonSocket() {
	if (trayWs && trayWs.readyState === 1) return true;
	try {
		ensureTray();
	} catch {
		return false;
	}
	await connectTraySocket();
	const deadline = Date.now() + 3000;
	while (Date.now() < deadline) {
		if (trayWs && trayWs.readyState === 1) return true;
		await new Promise(resolve => setTimeout(resolve, 100));
	}
	return false;
}

/**
 * Ask the daemon what quitting would interrupt (dsh's `quit-inspection`).
 * `null` = no daemon is running, so nothing can be interrupted; `"unknown"` =
 * a daemon is there but did not answer in time, treated as active work so the
 * user is warned instead of losing a turn silently.
 */
async function inspectQuitTasks() {
	if (trayWs && trayWs.readyState === 1 /* OPEN */) {
		const result = await trayRequest("system.quitInspection", {}, 1500);
		return result !== null && typeof result === "object" ? result : "unknown";
	}
	const port = probe();
	if (port && (await portOpen(port))) return "unknown";
	return null;
}

/**
 * Ask the daemon what an update handoff would interrupt (dsh `updateTasks`
 * parity). Same answer shape as quit inspection plus per-kind counts, so the
 * banner can say how many requests are still running. `null` = no daemon, so
 * nothing can be interrupted; `"unknown"` = a daemon is there but did not
 * answer in time and is never treated as idle.
 */
async function inspectUpdateTasks() {
	if (trayWs && trayWs.readyState === 1 /* OPEN */) {
		const result = await trayRequest("system.updateTasks", { mode: "inspect" }, 1500);
		return result !== null && typeof result === "object" ? result : "unknown";
	}
	const port = probe();
	if (port && (await portOpen(port))) return "unknown";
	return null;
}

/** Lock daemon admission for the handoff; null when the daemon did not answer. */
function lockUpdateAdmission() {
	return trayRequest("system.updateTasks", { mode: "lock" }, 3000);
}

/** Release admission after a failed handoff, for the lock generation the
 *  handoff engaged (a stale generation is a daemon-side no-op). */
function unlockUpdateAdmission(generation) {
	const params = { mode: "unlock" };
	if (typeof generation === "number") params.generation = generation;
	return trayRequest("system.updateTasks", params, 1500);
}

/**
 * Stop the owned daemon before the installer replaces this build, and mark the
 * quit as handled so `before-quit` does not run the quit-inspection dialog
 * again — electron-updater registers its install action on `quit`, and
 * swallowing that quit would race the handoff.
 */
async function stopOwnedDaemonForUpdate() {
	try {
		const { killOwnedDaemon, kill, probe: probeDaemon } = require("./daemon.cjs");
		if (killOwnedDaemon) {
			await killOwnedDaemon().catch(() => {});
		} else {
			const port = probeDaemon();
			if (port) await kill(port);
		}
	} catch (err) {
		// A daemon that refused to stop must not strand the install: the
		// installer owns the restart from here.
		console.error("[updater] daemon kill failed:", err?.message ?? err);
	}
	daemonQuitHandled = true;
	return true;
}

/**
 * Tray "always allow": persist `tools.approval.<tool> = "allow"` so the next
 * call of the same tool skips the prompt. The approval wrapper reads the
 * record live on every call (`wrapper.ts` `settings.get("tools.approval")`),
 * so no relaunch is needed. Read-modify-write: `settings.set` replaces the
 * whole record, so the other tools' policies must survive.
 *
 * Best-effort by design — a failure leaves the one-off approval that was
 * already sent, which is strictly better than silently dropping the click.
 */
async function rememberToolApproval(tool) {
	try {
		const current = await trayRequest("settings.get", { keys: ["tools.approval"] });
		const existing = current?.["tools.approval"];
		const record = existing && typeof existing === "object" && !Array.isArray(existing) ? { ...existing } : {};
		if (record[tool] === "allow") return;
		record[tool] = "allow";
		const res = await trayRequest("settings.set", { key: "tools.approval", value: record });
		if (!res || res.error) {
			console.error(`[tray] remember approval for ${tool} failed:`, res?.error ?? "no response");
		}
	} catch (err) {
		console.error(`[tray] remember approval for ${tool} failed:`, err?.message ?? err);
	}
}

// Shared action router for tray + self-drawn tray menu (win32): the
// tray click, the native menu (mac/linux) and the frosted menu window
// all land here so the two surfaces cannot drift apart.
function handleTrayAction(action) {
	trayLog(`action ${JSON.stringify(action)}`);
	switch (action.type) {
		case "toggle-tray-menu":
			toggleTrayMenu(action.bounds, action.point);
			break;
		case "focus-session":
			if (typeof action.sessionId === "string" && mainWindow && !mainWindow.isDestroyed()) {
				focusMainFromPet();
				mainWindow.webContents.send("tray:open-session", action.sessionId);
			}
			break;
		case "respond-approval":
			// Inline Allow/Deny from the tray menu → the same RPCs the
			// renderer's approval card uses.
			if (typeof action.id === "string" && typeof action.sessionId === "string") {
				traySend(action.approved === true ? "tool.approve" : "tool.deny", {
					sessionId: action.sessionId,
					requestId: action.id,
				});
				// "Always allow" additionally remembers the policy. Both tray
				// surfaces ("始终允许" in tray.cjs, "always allow" in
				// tray-menu-main.tsx) set `remember`; they must also send the
				// tool name for the policy key. Previously the flag was
				// silently dropped and the button behaved as "allow once".
				if (action.approved === true && action.remember === true && typeof action.tool === "string" && action.tool) {
					void rememberToolApproval(action.tool);
				}
			}
			break;
		case "new-session":
			if (mainWindow && !mainWindow.isDestroyed()) {
				focusMainFromPet();
				mainWindow.webContents.send("tray:new-session");
			}
			break;
		case "mini-chat":
			openMiniChatWindow();
			break;
		case "focus-bot": {
			// Recent-Bot row click (DS tray parity): open the bot's current
			// conversation. A bot that has never spoken has no session to
			// open — create its lane session over the tray socket first,
			// then land in it like a session row.
			const openBotSession = (sessionId) => {
				if (typeof sessionId === "string" && sessionId && mainWindow && !mainWindow.isDestroyed()) {
					focusMainFromPet();
					mainWindow.webContents.send("tray:open-session", sessionId);
				}
			};
			if (typeof action.sessionId === "string" && action.sessionId) {
				openBotSession(action.sessionId);
			} else if (typeof action.botId === "string" && action.botId) {
				void trayRequest("session.create", { botId: action.botId }).then((created) => {
					openBotSession(created?.sessionId);
				});
			}
			break;
		}
		case "reload-main-window":
			// DS Bot's "reload team view" tray entry, for the main window:
			// reload the renderer page only — the daemon, live sessions and
			// turns are untouched (a reload loses renderer state, never
			// work). No window yet → build one, which loads the same page.
			if (!mainWindow || mainWindow.isDestroyed()) void createWindow();
			else {
				focusMainFromPet();
				mainWindow.reload();
			}
			break;
		case "open-settings":
			if (!mainWindow || mainWindow.isDestroyed()) void createWindow();
			else focusMainFromPet();
			if (mainWindow && !mainWindow.isDestroyed()) {
				mainWindow.webContents.send("tray:open-settings");
			}
			break;
		case "show-main-window":
			if (!mainWindow || mainWindow.isDestroyed()) void createWindow();
			focusMainFromPet();
			break;
		case "quit":
			app.quit();
			break;
		case "set-size": {
			// Content-sized tray height (renderer reports natural content
			// height): clamp to the same band the fixed window used, keep
			// the BOTTOM edge anchored above the tray icon, skip no-ops.
			// Resize via the CONTENT-bounds pair only: the outer-window
			// read and the bounds write disagree by the frame insets on
			// frameless windows, so feeding one into the other ratcheted
			// the width up ~1-3 DIP per report (335->755 DIP wide while
			// reports arrived every ~1s, even while hidden). The content
			// pair is one unit both ways — verified stable over repeated
			// same-target calls on Win11 / Electron 45.
			const win = trayMenuWindow;
			if (win && !win.isDestroyed() && Number.isFinite(action.height)) {
				const h = Math.max(180, Math.min(TRAY_MENU_HEIGHT, Math.round(action.height)));
				const cb = win.getContentBounds();
				if (h !== cb.height) {
					win.setContentBounds({ x: cb.x, y: cb.y + cb.height - h, width: cb.width, height: h });
				}
			}
			break;
		}
		default:
			break;
	}
}

async function connectTraySocket() {
	let port = probe();
	// ws.port can be STALE — a previous daemon's port that no longer
	// listens (a daemon that fails its writeFile leaves the old value;
	// observed: ws.port said 8741 while the daemon bound 8300). A dead
	// port must count as "no daemon": otherwise the tray WS never opens,
	// update() never runs, and the tray icon is never created.
	if (port && !(await portOpen(port))) port = null;
	// Match the renderer's explicit isolation port when a smoke launch sets one.
	const configuredPort = Number(process.env.MUSEPI_GUI_DAEMON_PORT);
	const defaultPort = Number.isInteger(configuredPort) && configuredPort > 0 && configuredPort <= 65535 ? configuredPort : 8300;
	if (!port && (await portOpen(defaultPort))) port = defaultPort;
	if (!port) {
		trayController.update([]);
		closeTrayWs();
		return;
	}
	if (!trayWs || trayWs.readyState === 3 /* CLOSED */) {
		try {
			const token = probeToken();
			const trayUrl = token
				? `ws://127.0.0.1:${port}?token=${encodeURIComponent(token)}`
				: `ws://127.0.0.1:${port}`;
			trayWs = new WebSocket(trayUrl);
		} catch {
			trayWs = null;
		}
		if (!trayWs) return false;
		trayWs.onopen = () => {
			void trayRequest("events.subscribe", {}, 4000);
			trayFetchState();
		};
		trayWs.onmessage = (event) => {
			try {
				const frame = JSON.parse(event.data);
				const settle = frame && frame.id ? trayPending.get(frame.id) : undefined;
				if (settle) {
					trayPending.delete(frame.id);
					settle(frame.error ? null : (frame.result ?? null));
					return;
				}
				if (frame && frame.id === "tray" && frame.result && typeof frame.result === "object") {
					trayController.update(frame.result);
					return;
				}
				if (frame && typeof frame.kind === "string") {
					if (frame.kind === "batch" && Array.isArray(frame.events)) {
						for (const inner of frame.events) notifyTrayEvent(inner);
					} else {
						notifyTrayEvent(frame);
					}
				}
			} catch {
				// transient parse noise; next poll refreshes
			}
		};
		trayWs.onclose = () => {
			trayWs = null;
		};
	} else if (trayWs.readyState === 1) {
		trayFetchState();
	}

	return Boolean(trayWs && trayWs.readyState !== 3);
	}

function ensureTray() {
	if (trayController) return;
	try {
	trayController = createTrayController({
		onAction: (action) => handleTrayAction(action),
		onSnapshot: (snapshot) => {
			// win32 self-drawn tray menu: forward the polled snapshot so
			// the frosted window renders live sessions/approvals/usage.
			if (trayMenuWindow && !trayMenuWindow.isDestroyed()) {
				trayMenuWindow.webContents.send("tray-menu:snapshot", snapshot);
			}
		},
	});
	const tick = async () => {
		if (trayClosed) return;
		// WS already open = the daemon is alive; skip the TCP probes and
		// just refresh state (the probes are only a reconnection concern).
		if (trayWs && trayWs.readyState === 1) {
			trayFetchState();
			return;
		}
		const connected = await connectTraySocket();
		if (!connected) {
			trayController.update([]);
			closeTrayWs();
			return;
		}
		trayFetchState();
	};


	tick();
	trayPollTimer = setInterval(tick, 5000);
	} catch (err) {
		console.error("[tray] ensureTray failed:", err?.stack ?? err);
	}
}

function closeTrayWs() {
	if (trayWs) {
		try {
			trayWs.close();
		} catch {
			// already closed
		}
		trayWs = null;
	}
}

function destroyTray() {
	trayClosed = true;
	if (trayPollTimer) clearInterval(trayPollTimer);
	trayPollTimer = null;
	closeTrayWs();
	if (trayController) trayController.destroy();
	trayController = null;
}

ipcMain.handle("pet-toggle", (_event, visible) => {
	setPetVisible(visible === true);
	return { ok: true };
});
// Renderer pointerdown: keep the window interactive (no click-through
// flip) until the drag ends — the 120ms poll would otherwise drop the
// pointer stream between down and the first move, or after a click.
ipcMain.handle("pet-drag-arm", () => {
	petDragArmed = true;
	return { ok: true };
});
// The pet renderer reports `prefers-reduced-motion` so the shell can skip
// the dissolve delay — those users get the old instant hide.
ipcMain.handle("pet-reduced-motion", (_event, reduced) => {
	petReducedMotion = reduced === true;
	return { ok: true };
});
// Drag via window-relative client coords + the renderer's screenX/Y
// ground truth (anchor declared above with the click-through state).
//
// ANCHORED DRAG + MEASURED SPACES: the anchor {cursor, window} is pinned
// ONCE per drag; every frame sets the window to anchor-window + cursor-
// travel × (measured cursor→position ratio). No getPosition() readback
// mid-drag (async setPosition feedback loop — the old "keeps moving after
// the mouse stops"), no guessed scale — the spaces are measured at drag
// start via calibrateDragSpace. The 500px coordinate-flip guard re-anchors
// AND re-calibrates (a monitor change mid-drag can change the spaces).
ipcMain.handle("pet-drag-client", (_event, { clientX, clientY, screenX, screenY }) => {
	if (!petWindow || petWindow.isDestroyed() || !petVisible) return { ok: true };
	cancelPetSettle();
	const cursor = screen.getCursorScreenPoint();
	if (petDragLast === null) {
		calibrateDragSpace(clientX, clientY, screenX, screenY);
		petDragLast = {
			cx: cursor.x,
			cy: cursor.y,
			wx: petWindow.getPosition()[0],
			wy: petWindow.getPosition()[1],
		};
		return { ok: true };
	}
	const deltaX = cursor.x - petDragLast.cx;
	const deltaY = cursor.y - petDragLast.cy;
	if (
		!Number.isFinite(deltaX) ||
		!Number.isFinite(deltaY) ||
		!Number.isFinite(petDragLast.wx) ||
		!Number.isFinite(petDragLast.wy)
	) {
		// Coordinate-space glitch (multi-display flip) — drop this frame;
		// the next move re-anchors on a consistent read.
		petDragLast = null;
		return { ok: true };
	}
	if (Math.abs(deltaX) > 500 || Math.abs(deltaY) > 500) {
		// Space flip mid-drag: re-anchor AND re-measure (the display under
		// the window — and its scaleFactor — may have changed).
		calibrateDragSpace(clientX, clientY, screenX, screenY);
		petDragLast = {
			cx: cursor.x,
			cy: cursor.y,
			wx: petWindow.getPosition()[0],
			wy: petWindow.getPosition()[1],
		};
		return { ok: true };
	}
	// Cursor travel → position space, applied to the ANCHOR (never chained
	// to a fresh read — the anchor makes any residual calibration error a
	// constant offset the next re-anchor corrects, not a cumulative drift).
	const k = (petCursorPhysical ? petPosScaleF : 1) / (petPosPhysical ? petPosScaleF : 1);
	// setPetPosition reads the live rect and skips a redundant native write.
	// That read-back is what keeps an OS-side correction (DIP→physical
	// rounding, edge snap) from silently accumulating across frames: a frame
	// the OS nudged is visible to the next comparison instead of being
	// overwritten from the anchor's stale assumption.
	setPetPosition(petDragLast.wx + deltaX * k, petDragLast.wy + deltaY * k);
	// win32 drops the topmost band when a drag runs up against a work-area
	// edge (the window manager reshuffles z-order on the snap); re-assert
	// while the pointer is still down so the pet does not sink mid-gesture.
	if (process.platform === "win32") {
		const b = petWindow.getBounds();
		if (isNearWorkAreaEdge(b)) reassertPetTopmost();
	}
	// Persist (throttled) — at most one write per 150ms during a drag.
	const now = Date.now();
	if (now - petLastPosWrite >= 150) {
		petLastPosWrite = now;
		petPosDirty = false;
		persistPetPos();
	} else {
		petPosDirty = true;
	}
	return { ok: true };
});
ipcMain.handle("pet-drag-end", () => {
	petDragArmed = false;
	petDragLast = null;
	flushPetPos(); // final position of a throttled drag
	settlePetWindow();
	return { ok: true };
});
ipcMain.handle("pet-click", () => {
	focusMainFromPet();
	return { ok: true };
});
// Pet panel "recent session" click → open that session in the main window.
ipcMain.handle("pet-open-session", (_event, sessionId) => {
	if (mainWindow && !mainWindow.isDestroyed() && typeof sessionId === "string") {
		focusMainFromPet();
		mainWindow.webContents.send("pet:open-session", sessionId);
	}
	return { ok: true };
});
// Interactive rect (window-relative) for the click-through poll: the pet
// renderer reports the union of pet + bubble bounds whenever they change.
ipcMain.handle("pet-set-hitbox", (_event, rect) => {
	if (rect && Number.isFinite(rect.x) && Number.isFinite(rect.y) && Number.isFinite(rect.width) && Number.isFinite(rect.height)) {
		petHitbox = rect;
	} else {
		petHitbox = null;
	}
	petPollDirty = true;
	petIgnoreState = null; // force a refresh on the next poll
	updatePetClickThrough();
	return { ok: true };
});
// Quick-bar actions. The pet window owns the pill; every action it offers is
// really a main-window command (new chat, dictation, open the app), so the
// handlers forward over the same pet:command channel the reply path uses.
ipcMain.handle("pet-quick-command", (_event, command) => {
	const type = command?.type;
	if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
	if (type === "new-chat") {
		mainWindow.webContents.send("pet:command", { type: "new-chat" });
		focusMainFromPet();
	} else if (type === "dictate") {
		// No focus here: the main-window renderer decides per dispatch
		// whether this click STARTS dictation (raise the window so the user
		// sees the transcript land) or stops/cancels it (stay put). The
		// registry's pre-toggle phase is the authority — see
		// dispatchDictateToggle in the composer dictation-surface module;
		// its focusMainWindow() call round-trips through "pet-click".
		mainWindow.webContents.send("pet:command", { type: "dictate" });
	} else if (type === "open-app") {
		focusMainFromPet();
	} else if (type === "hide-pet") {
		// Capsule styles' circular X: the main window owns the preference, so
		// forward the request there; it persists the switch off and dispatches
		// pet-changed, which hides this window through the normal path.
		if (mainWindow && !mainWindow.isDestroyed()) {
			mainWindow.webContents.send("pet:command", { type: "hide-pet" });
		}
	} else {
		return { ok: false };
	}
	return { ok: true };
});
// The quick bar turns into a text field, so the pet window needs the
// keyboard. It is created non-focusable on purpose (a companion must never
// steal focus from the app the user is working in), so the composer opts the
// window in and out again.
ipcMain.handle("pet-composer-focus", (_event, focusable) => {
	if (!petWindow || petWindow.isDestroyed()) return { ok: false };
	petComposerOpen = focusable === true;
	petWindow.setFocusable(petComposerOpen);
	if (petComposerOpen) petWindow.focus();
	petPollDirty = true;
	petIgnoreState = null; // force a refresh on the next poll
	updatePetClickThrough();
	return { ok: true };
});
// Quick-bar composer text → a NEW chat in the main window. This is not the
// bubble reply path: a reply lands in the session that is currently open,
// while the quick bar opens a fresh conversation. The main window owns the
// daemon connection, so it creates the session and sends the prompt.
ipcMain.handle("pet-quick-send", (_event, payload) => {
	// Older renderers sent a bare string; the composer now sends
	// { text, images } so photos and screenshots travel with the prompt.
	const text = typeof payload === "string" ? payload : payload?.text;
	const rawImages = typeof payload === "object" && payload ? payload.images : null;
	const rawFiles = typeof payload === "object" && payload ? payload.files : null;
	const files = Array.isArray(rawFiles)
		? rawFiles
				.filter(
					file =>
						file &&
						typeof file.name === "string" &&
						typeof file.mimeType === "string" &&
						((typeof file.path === "string" && file.path.length > 0) ||
							(typeof file.data === "string" && file.data.length > 0)),
				)
				.slice(0, 4)
				.map(file => ({
					name: file.name,
					mimeType: file.mimeType,
					...(typeof file.path === "string" && file.path ? { path: file.path } : {}),
					...(typeof file.data === "string" && file.data ? { data: file.data } : {}),
				}))
		: [];
	const images = Array.isArray(rawImages)
		? rawImages
				.filter(
					image =>
						image &&
						typeof image.data === "string" &&
						image.data.length > 0 &&
						typeof image.mimeType === "string" &&
						image.mimeType.startsWith("image/"),
				)
				.slice(0, 4)
				.map(image => ({ type: "image", data: image.data, mimeType: image.mimeType }))
		: [];
	if (mainWindow && !mainWindow.isDestroyed() && typeof text === "string" && text.trim()) {
		mainWindow.webContents.send("pet:command", {
			type: "new-chat-send",
			text: text.trim(),
			...(images.length > 0 ? { images } : {}),
			...(files.length > 0 ? { files } : {}),
		});
		focusMainFromPet();
	}
	return { ok: true };
});
// Capsule-mode window shrink-wrap (W526): the renderer reports the desired
// window size (pill + expanded controls + small shadow padding, CSS px) or
// null when the classic pet returns. The window keeps its bottom-center
// anchored, so shrinking from classic 320×290 to the pill leaves no blank
// panel above it and expanding grows upward without moving the pill.
ipcMain.handle("pet-set-window-size", (_event, size) => {
	if (!petWindow || petWindow.isDestroyed()) return { ok: false };
	const next =
		size && Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0
			? { width: Math.round(size.width), height: Math.round(size.height) }
			: null;
	petCapsuleContentSize = next;
	petWindowDesiredSize = next ?? { ...PET_WINDOW_SIZE };
	resizePetWindowTo(petWindowDesiredSize);
	return { ok: true };
});
// Sprite-only rect (no badge) — drives dock alignment so the CHARACTER
// lands flush on the screen edge.
ipcMain.handle("pet-set-rect", (_event, rect) => {
	if (rect && Number.isFinite(rect.x) && Number.isFinite(rect.y) && Number.isFinite(rect.width) && Number.isFinite(rect.height)) {
		petRect = rect;
	} else {
		petRect = null;
	}
	// The sprite rect anchors the bubbles window (character centre + top).
	layoutBubblesWindow();
	return { ok: true };
});
ipcMain.handle("pet-activity", (_event, payload) => {
	// Cache for replay when the pet/bubbles window loads after this push.
	rememberPetActivity(payload);
	// Switching back to the classic style restores the fixed 320×290 box even
	// before the renderer's next size report lands.
	if (payload && payload.capsuleStyle === "classic" && petCapsuleContentSize !== null) {
		petCapsuleContentSize = null;
		petWindowDesiredSize = { ...PET_WINDOW_SIZE };
		resizePetWindowTo(petWindowDesiredSize);
	}
	// Two windows consume the push since the 2026-09-21 split: the pet
	// window takes mood/scale/unread/theme, the bubbles window takes
	// bubbles/approvals/state. Track pending approvals for the global
	// Allow/Deny hotkeys.
	if (payload && typeof payload === "object" && payload.approval?.requestId) {
		const id = payload.approval.requestId;
		if (!petPendingApprovals.includes(id)) petPendingApprovals.push(id);
		petSyncApprovalHotkeys();
	}
	// Eager-create the bubbles window the moment content FOR IT arrives.
	// It is otherwise created only when its own renderer reports
	// bubbles-set-visible — a chicken-and-egg deadlock: no payload ever
	// reaches a window that doesn't exist, and the window never exists
	// because its renderer (inside the window) is never asked to render.
	// Observed live 2026-09-23: session cards pushed every second, zero
	// bubbles window from boot. Creating here makes the did-finish-load
	// replay + the forward below actually deliver.
	const hasBubblesContent =
		(Array.isArray(payload.sessions) && payload.sessions.length > 0) ||
		!!payload.bubble?.text ||
		!!payload.approval?.requestId ||
		!!payload.ask?.requestId;
	if (hasBubblesContent && petVisible) createBubblesWindow();
	if (petWindow && !petWindow.isDestroyed() && petVisible) {
		petWindow.webContents.send("pet:activity", payload);
	}
	if (bubblesWindow && !bubblesWindow.isDestroyed()) {
		bubblesWindow.webContents.send("pet:activity", payload);
	}
	if (pointChat && payload && typeof payload === "object") {
		pointChat.updateSyncedState(payload);
	}
	return { ok: true };
});

// ── Point and Chat IPC (GrokBot-style global Alt+Space / pet click) ─────
ipcMain.handle("point-open", (_event, source) => {
	if (!pointChat) return { ok: false, error: "unavailable" };
	return pointChat.open(typeof source === "string" ? source : "ipc");
});
ipcMain.handle("point-close", () => {
	if (!pointChat) return { ok: true };
	return pointChat.close();
});
ipcMain.handle("point-crop", (_event, req) => {
	if (!pointChat) return { ok: false, error: "unavailable" };
	return pointChat.cropSelection(req);
});
ipcMain.handle("point-send", (_event, payload) => {
	if (!pointChat) return { ok: false, error: "unavailable" };
	return pointChat.send(payload);
});
ipcMain.handle("point-shortcut-state", () => {
	if (!pointChat) return { enabled: false, accelerator: "Alt+Space", presets: ["Alt+Space"], registered: false, conflict: false };
	return pointChat.getShortcutState();
});
ipcMain.handle("point-shortcut-config", (_event, patch) => {
	if (!pointChat) return { enabled: false, accelerator: "Alt+Space", presets: ["Alt+Space"], registered: false, conflict: false };
	return pointChat.setShortcutConfig(patch);
});
// Pet dock-to-edge preference (settings → 宠物 → 挂靠左右侧). The main
// window renderer owns the setting (localStorage); the main process needs
// it for settlePetWindow, so it's mirrored here and persisted with the
// pet position.
ipcMain.handle("pet-dock-set", (_event, enabled) => {
	petDockEnabled = enabled === true;
	try {
		const f = petPosFile();
		const raw = JSON.parse(fs.readFileSync(f, "utf8"));
		fs.writeFileSync(f, JSON.stringify({ ...raw, dock: petDockEnabled }));
	} catch {
		// best-effort persistence
	}
	return { ok: true };
});

// Pet right-click context menu. Menu labels are Chinese — the main process
// has no locale state (the renderer does), and musepi's UI is Chinese-first.
ipcMain.handle("pet-context-menu", () => {
	if (!petWindow || petWindow.isDestroyed()) return { ok: true };
	const template = [
		{
			label: `指向对话 (${pointChat ? pointChat.getShortcutState().accelerator : "Alt+Space"})`,
			click: () => {
				if (pointChat) void pointChat.open("menu");
			},
		},
		{ type: "separator" },
		{
			label: "打开主窗口",
			click: () => focusMainFromPet(),
		},
		{
			label: "打开迷你聊天",
			click: () => {
				if (mainWindow && !mainWindow.isDestroyed()) {
					mainWindow.webContents.send("pet:command", { type: "mini-chat" });
				}
			},
		},
		{ type: "separator" },
		{
			label: "挂靠屏幕边缘",
			type: "checkbox",
			checked: petDockEnabled,
			click: (item) => {
				const enabled = item.checked === true;
				petDockEnabled = enabled;
				try {
					const f = petPosFile();
					const raw = JSON.parse(fs.readFileSync(f, "utf8"));
					fs.writeFileSync(f, JSON.stringify({ ...raw, dock: petDockEnabled }));
				} catch {
					// best-effort persistence
				}
				if (enabled) {
					// A toggle must visibly do something: snap straight to
					// the nearer horizontal edge. Align the CHARACTER flush
					// to the edge (the window is bigger than the sprite);
					// subsequent drops near an edge keep snapping. Sprite
					// offsets are CSS px — convert to position space.
					const wa = screen.getDisplayMatching(petWindow.getBounds()).workArea;
					const [wx, wy] = petWindow.getPosition();
					const { width: w } = petWindow.getBounds();
					const cssK = petPosPhysical ? petPosScaleF : 1;
					const charL = petCharLeft() * cssK;
					const charR = petCharRight() * cssK;
					const leftDist = wx + charL - wa.x;
					const rightDist = wa.x + wa.width - (wx + charR);
					const toLeft = leftDist <= rightDist;
					const x = toLeft ? wa.x - charL : wa.x + wa.width - charR;
					setPetPosition(x, wy);
					// Docking parks the window flush on a work-area edge — the
					// exact position where win32 demotes the topmost band.
					if (process.platform === "win32") reassertPetTopmost();
					const side = toLeft ? "left" : "right";
					if (side !== petDockSide && !petWindow.isDestroyed()) {
						petDockSide = side;
						petWindow.webContents.send("pet:dock", { side });
					}
					try {
						persistPetPos(); // docked position, space-consistent (DIP + flags)
					} catch {
						// best-effort persistence
					}
				} else if (!petWindow.isDestroyed()) {
					// Disable clears the edge highlight; the position stays
					// put and the next drop bounces back into the work area.
					petDockSide = null;
					petWindow.webContents.send("pet:dock", { side: null });
				}
			},
		},
		{ type: "separator" },
		{
			label: "免打扰",
			submenu: [
				{
					label: "暂时隐藏 30 分钟",
					click: () => startPetDnd(30),
				},
				{
					label: "暂时隐藏 1 小时",
					click: () => startPetDnd(60),
				},
				{
					label: "暂时隐藏 2 小时",
					click: () => startPetDnd(120),
				},
				{
					label: "暂时隐藏 4 小时",
					click: () => startPetDnd(240),
				},
				{ type: "separator" },
				{
					label: "取消免打扰",
					enabled: petDndUntil !== null,
					click: () => cancelPetDnd(),
				},
			],
		},
		{ type: "separator" },
		{
			label: "隐藏桌宠",
			click: () => setPetVisible(false),
		},
	];
	Menu.buildFromTemplate(template).popup({ window: petWindow });
	return { ok: true };
});

// Computer-use glow overlay: while the agent drives the desktop via the
// `computer` tool, a transparent click-through overlay rings every
// display so the user can see the AI is operating the screen. Pure
// visual layer — mouse events are forwarded to the windows below, so
// the agent's own background input keeps working.
// Transparent overlay windows are created lazily once and reused across
// computer runs. Ends fade out and hide the windows; a new input hides the
// fade timer and restarts the same windows instead of creating/destroying
// Electron windows (which also kept changing the OS window list).
let glowWindows = [];
let glowActive = false;
/** Pending hide timer while the ending fade (1000ms) plays. */
let glowDestroyTimer = null;
/** Accent passed by the renderer / holder bot color; the overlay falls back to its own green. */
let glowAccent = null;

function sendGlowTheme(win) {
	if (!glowAccent || win.isDestroyed()) return;
	win.webContents.send("glow:theme", { accent: glowAccent });
}

function createGlowWindow(display) {
	const { x, y, width, height } = display.bounds;
	const w = new BrowserWindow({
		x,
		y,
		width,
		height,
		frame: false,
		transparent: true,
		backgroundColor: "#00000000",
		alwaysOnTop: true,
		skipTaskbar: true,
		focusable: false,
		resizable: false,
		movable: false,
		minimizable: false,
		maximizable: false,
		closable: false,
		fullscreenable: false,
		hasShadow: false,
		show: false,
		webPreferences: {
			preload: path.join(__dirname, "glow-preload.cjs"),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
		},
	});
	w.setAlwaysOnTop(true, "screen-saver");
	w.setIgnoreMouseEvents(true, { forward: true });
	// Keep the overlay out of every screen capture. The agent screenshots
	// the desktop with the same OS path a recorder uses, so an
	// unprotected overlay would paint frames, labels and the virtual
	// cursor into the model's own observations. Windows maps this to
	// WDA_EXCLUDEFROMCAPTURE, macOS to NSWindowSharingNone.
	w.setContentProtection(true);
	w.loadFile(path.join(__dirname, "glow.html"));
	w.webContents.once("did-finish-load", () => sendGlowTheme(w));
	w.on("closed", () => {
		glowWindows = glowWindows.filter(item => item !== w);
	});
	glowWindows.push(w);
	return w;
}

function setComputerGlow(on, accent) {
	if (typeof accent === "string" && accent.trim()) glowAccent = accent;
	if (on) {
		if (glowDestroyTimer) {
			// Re-enabled inside the fade window: reuse the same overlay windows
			// and abort their hide instead of creating a second set.
			clearTimeout(glowDestroyTimer);
			glowDestroyTimer = null;
			glowActive = true;
			for (const w of glowWindows) {
				if (w.isDestroyed()) continue;
				w.showInactive();
				w.webContents.send("glow:restart");
				sendGlowTheme(w);
			}
			return;
		}
		if (glowActive) {
			for (const w of glowWindows) sendGlowTheme(w);
			return;
		}
		glowActive = true;
		for (const display of screen.getAllDisplays()) {
			const { x, y, width, height } = display.bounds;
			const reusable = glowWindows.find(
				w =>
					!w.isDestroyed() &&
					w.getBounds().x === x &&
					w.getBounds().y === y &&
					w.getBounds().width === width &&
					w.getBounds().height === height,
			);
			const w = reusable ?? createGlowWindow(display);
			if (reusable) {
				reusable.setBounds(display.bounds);
				reusable.showInactive();
				reusable.webContents.send("glow:restart");
			} else {
				w.showInactive();
			}
			sendGlowTheme(w);
		}
		return;
	}
	// Off: fade the outline and pointer out over 1000ms (dsh Presence FadeMs)
	// before hiding the windows; the next run reuses them after showInactive.
	// A re-enable inside the window aborts via the restart path above.
	if (!glowActive) return;
	glowActive = false;
	if (glowWindows.length === 0) return;
	for (const w of glowWindows) {
		if (!w.isDestroyed()) w.webContents.send("glow:ending");
	}
	glowDestroyTimer = setTimeout(() => {
		glowDestroyTimer = null;
		for (const w of glowWindows) if (!w.isDestroyed()) w.hide();
	}, 1050);
	glowDestroyTimer.unref?.();
}

// Computer-use identity indicator (#W326): the renderer pushes holder
// snapshots (daemon holders RPC, sanitized in the module); Stop clicks
// come back here and forward to the renderer, which owns the session
// abort face. The capsule is the one OS-level identity/status surface
// (#W546): the glow overlay is pure visual feedback and carries no
// duplicate badge or bot label. Holder bot colors still feed its accent.
const computerIndicator = createComputerIndicator({
	BrowserWindow,
	screen,
	platform: process.platform,
	ipcMain,
	preload: path.join(__dirname, "computer-indicator-preload.cjs"),
	onAction: (action, botId) => {
		if (mainWindow && !mainWindow.isDestroyed()) {
			mainWindow.webContents.send("cua:stop-request", { action, botId });
		}
	},
	log: console,
});
ipcMain.handle("cua:holders", (_event, entries, labels) => {
	computerIndicator.update(entries, labels);
	const first = Array.isArray(entries?.rows) ? entries.rows[0] : Array.isArray(entries) ? entries[0] : null;
	// Holder bot color feeds the glow accent (W337): daemon rows carry the
	// bot's configured color (cobalt default daemon-side); a missing color
	// keeps the renderer's resolved app accent.
	const nextAccent = typeof first?.color === "string" && first.color.trim() ? first.color.trim() : null;
	if (nextAccent && nextAccent !== glowAccent) {
		glowAccent = nextAccent;
		if (glowActive) for (const w of glowWindows) sendGlowTheme(w);
	}
	return { ok: true };
});

// Main-window renderer toggles the glow when real computer input starts/ends.
ipcMain.handle("computer-glow", async (event, on, accent) => {
	// The renderer owns the theme; read its resolved accent when it was not
	// passed explicitly, so the overlay matches the app without another channel.
	let resolved = typeof accent === "string" && accent.trim() ? accent : null;
	if (!resolved && on === true) {
		try {
			const value = await event.sender.executeJavaScript(
				`getComputedStyle(document.documentElement).getPropertyValue("--accent").trim()`,
			);
			if (typeof value === "string" && value.length > 0) resolved = value;
		} catch {
			// Keep the overlay's fallback accent.
		}
	}
	setComputerGlow(on === true, resolved);
	return { ok: true };
});
// Computer input action → the overlay window covering the target display,
// with coordinates rebased from global screen space to that window's viewport.
ipcMain.handle("glow-target", (_event, input) => {
	if (!input || glowWindows.length === 0) return { ok: true };
	// Route by the action anchor: the rect center for framed actions, else
	// the action point — a pointer-only event (click with no resolved
	// element frame) must still reach the overlay so the virtual pointer
	// can follow it.
	const rect = input.rect && typeof input.rect.x === "number" ? input.rect : null;
	const anchor = rect
		? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
		: input.point && typeof input.point.x === "number"
			? input.point
			: null;
	if (!anchor) {
		// A `follow` event without a rect means the framed window is gone:
		// broadcast so every overlay drops its frame (only the showing one
		// reacts), instead of leaving it stranded until the hide timer.
		if (input.kind === "follow") {
			for (const w of glowWindows) {
				if (!w.isDestroyed()) w.webContents.send("glow:target", { kind: "follow", windowId: input.windowId });
			}
		}
		return { ok: true };
	}
	for (const w of glowWindows) {
		const b = w.getBounds();
		if (anchor.x < b.x || anchor.x >= b.x + b.width || anchor.y < b.y || anchor.y >= b.y + b.height) continue;
		const local = {
			...input,
			...(rect ? { rect: { x: rect.x - b.x, y: rect.y - b.y, width: rect.width, height: rect.height } } : {}),
			point: input.point ? { x: input.point.x - b.x, y: input.point.y - b.y } : undefined,
		};
		w.webContents.send("glow:target", local);
		break;
	}
	return { ok: true };
});

// Pet panel actions → main-window renderer (it owns the session + approvals).
ipcMain.handle("pet-reply", (_event, { text, sessionId }) => {
	if (mainWindow && !mainWindow.isDestroyed() && typeof text === "string" && text.trim()) {
		mainWindow.webContents.send("pet:command", { type: "reply", text, sessionId });
	}
	return { ok: true };
});
// Pet panel "recent session" click → ask the main window's renderer (the
// only party with a daemon RPC connection) for that session's transcript;
// it answers via pet-session-content below.
ipcMain.handle("pet-get-session-content", (_event, sessionId) => {
	if (mainWindow && !mainWindow.isDestroyed() && typeof sessionId === "string") {
		mainWindow.webContents.send("pet:get-session-content", sessionId);
	}
	return { ok: true };
});
// Main-window renderer → pet window: transcript for the requested
// session (the panel lives in the pet window since the single-window
// merge).
ipcMain.handle("pet-session-content", (_event, payload) => {
	if (petWindow && !petWindow.isDestroyed() && payload && typeof payload.sessionId === "string") {
		petWindow.webContents.send("pet:session-content", payload);
	}
	return { ok: true };
});
ipcMain.handle("pet-ask-answer", (_event, payload) => {
	const requestId = payload && typeof payload.requestId === "string" ? payload.requestId : null;
	if (mainWindow && !mainWindow.isDestroyed() && requestId) {
		mainWindow.webContents.send("pet:command", {
			type: "ask-answer",
			requestId,
			text: typeof payload.answer === "string" ? payload.answer : null,
		});
	}
	return { ok: true };
});
ipcMain.handle("pet-approve", (_event, { requestId, approved }) => {
	if (mainWindow && !mainWindow.isDestroyed() && typeof requestId === "string") {
		mainWindow.webContents.send("pet:command", { type: "approve", requestId, approved: approved === true });
	}
	// The approval is decided — drop it from the hotkey queue.
	petPendingApprovals = petPendingApprovals.filter(id => id !== requestId);
	petSyncApprovalHotkeys();
	return { ok: true };
});
// Pet bubble ×: the user acknowledged that notification — clear the
// session's unread badge in the main window (it owns the unread set; the
// bubble itself is already removed by the pet window's renderer).
ipcMain.handle("pet-mark-read", (_event, sessionId) => {
	if (mainWindow && !mainWindow.isDestroyed() && typeof sessionId === "string") {
		mainWindow.webContents.send("pet:command", { type: "mark-read", sessionId });
	}
	return { ok: true };
});
// Pet badge click: mark every session read (badge + completion/error
// bubbles — the main window pushes dismissSessions back to the pet).
ipcMain.handle("pet-mark-all-read", () => {
	if (mainWindow && !mainWindow.isDestroyed()) {
		mainWindow.webContents.send("pet:command", { type: "mark-all-read" });
	}
	return { ok: true };
});
// Pet bubble ■: abort a (background) working session — the main window
// owns the RPC connection, same pet:command channel as mark-read.
ipcMain.handle("pet-stop-session", (_event, sessionId) => {
	if (mainWindow && !mainWindow.isDestroyed() && typeof sessionId === "string") {
		mainWindow.webContents.send("pet:command", { type: "stop-session", sessionId });
	}
	return { ok: true };
});
// Pin a board card to the desktop (kimi 固定至桌面 parity): a small
// always-on-top frameless transparent window rendering the widget itself
// (pin.html — immersive rounded card, drag strip with hover pin-top /
// close buttons). Sized from the card's board position, clamped.
// Pinned windows persist across app restarts: the pin payload (board-space
// w/h + widget data snapshot) is stored in pinned-widgets.json and recreated
// on launch; closing a pin window removes its record.
const PIN_WINS = new Set();
const PIN_STORE_FILE = () => path.join(app.getPath("userData"), "pinned-widgets.json");
let pinStoreSeq = 0;

function readPinStore() {
	try {
		const raw = fs.readFileSync(PIN_STORE_FILE(), "utf8");
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

function writePinStore(records) {
	try {
		fs.mkdirSync(path.dirname(PIN_STORE_FILE()), { recursive: true });
		fs.writeFileSync(PIN_STORE_FILE(), JSON.stringify(records, null, "\t"));
	} catch {
		// Pin persistence is best-effort; a failed write only loses
		// restore-on-launch, never the live window.
	}
}

const PIN_PAD_X = 24; // 12px left + 12px right shadow margin (.gui-pin inset)
const PIN_PAD_Y = 26; // 10px top + 16px bottom shadow margin (.gui-pin inset)

/** Create one pinned-widget window from a stored payload. */
function createPinWindow(payload) {
	const title = (payload && typeof payload.title === "string" ? payload.title : "Widget").slice(0, 60);
	const type = payload && typeof payload.type === "string" ? payload.type : "widget";
	// Desktop-card sizing: add outer transparent shadow padding so the inner
	// .gui-pin-card preserves the board card's exact aspect & readable height.
	const pw = Number(payload && payload.w) || 340;
	const ph = Number(payload && payload.h) || 240;
	const scale = Math.min(1, 680 / Math.max(pw, 1), 540 / Math.max(ph, 1));
	const cardW = Math.max(240, Math.min(960, Math.round(pw * scale)));
	const cardH = Math.max(168, Math.min(720, Math.round(ph * scale)));
	const w = cardW + PIN_PAD_X;
	const h = cardH + PIN_PAD_Y;
	const data = payload && typeof payload.data === "object" && payload.data !== null ? JSON.stringify(payload.data) : "";
	const initialPinned = payload?.pinned !== false;
	const widget =
		payload &&
		typeof payload.widget === "object" &&
		payload.widget !== null &&
		typeof payload.widget.code === "string" &&
		payload.widget.code.length > 0
			? JSON.stringify(payload.widget)
			: "";
	const win = new BrowserWindow({
		width: w,
		height: h,
		minWidth: 220 + PIN_PAD_X,
		minHeight: 152 + PIN_PAD_Y,
		maxWidth: 960 + PIN_PAD_X,
		maxHeight: 780 + PIN_PAD_Y,
		frame: false,
		transparent: true,
		backgroundColor: "#00000000",
		hasShadow: false,
		resizable: true,
		maximizable: false,
		fullscreenable: false,
		title: `MusePi · ${title}`,
		alwaysOnTop: initialPinned,
		skipTaskbar: true,
		webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(__dirname, "preload.cjs") },
	});
	win.setAlwaysOnTop(initialPinned, "floating");
	win._pinKey = payload.key;
	PIN_WINS.add(win);
	if (Number.isFinite(payload?.x) && Number.isFinite(payload?.y)) {
		const wa = screen.getDisplayMatching({ x: payload.x, y: payload.y, width: w, height: h }).workArea;
		const px = Math.min(Math.max(payload.x, wa.x - w + 80), wa.x + wa.width - 80);
		const py = Math.min(Math.max(payload.y, wa.y), wa.y + wa.height - 60);
		win.setPosition(Math.round(px), Math.round(py));
	}
	let pinPosTimer = null;
	const persistBounds = () => {
		if (pinPosTimer) return;
		pinPosTimer = setTimeout(() => {
			pinPosTimer = null;
			if (win.isDestroyed()) return;
			const [wx, wy] = win.getPosition();
			const [ww, wh] = win.getSize();
			const records = readPinStore();
			const rec = records.find(r => r.key === win._pinKey);
			if (rec) {
				rec.x = wx;
				rec.y = wy;
				rec.w = Math.max(220, ww - PIN_PAD_X);
				rec.h = Math.max(152, wh - PIN_PAD_Y);
				writePinStore(records);
			}
		}, 150);
	};
	win.on("move", persistBounds);
	win.on("resize", persistBounds);
	win.on("closed", () => {
		PIN_WINS.delete(win);
		if (pinPosTimer) {
			clearTimeout(pinPosTimer);
			pinPosTimer = null;
		}
	});
	win.loadFile(path.join(DIST_DIR, "pin.html"), {
		query: { type, title, data, pinned: initialPinned ? "1" : "0", ...(widget ? { widget } : {}) },
	});
	return win;
}

/** Recreate every persisted pin window (called after app ready). */
function restorePinWindows() {
	for (const record of readPinStore()) {
		try {
			createPinWindow(record);
		} catch (error) {
			console.error("[main] failed to restore pinned widget:", error);
		}
	}
}

ipcMain.handle("widget-pin", (_event, payload) => {
	const record = {
		key: `pin-${Date.now().toString(36)}-${(pinStoreSeq += 1)}`,
		title: payload && typeof payload.title === "string" ? payload.title : "Widget",
		type: payload && typeof payload.type === "string" ? payload.type : "widget",
		data: payload && typeof payload.data === "object" && payload.data !== null ? payload.data : {},
		w: Number(payload && payload.w) || 300,
		h: Number(payload && payload.h) || 240,
		...(payload &&
		typeof payload.widget === "object" &&
		payload.widget !== null &&
		typeof payload.widget.code === "string" &&
		payload.widget.code.length > 0
			? { widget: payload.widget }
			: {}),
	};
	createPinWindow(record);
	writePinStore([...readPinStore(), record]);
	return { ok: true };
});

// User dismissed a pin window (its close button): drop the persisted record
// so it is not recreated on next launch. Plain window.close() from the pin
// renderer also works, but would not clear the record — the pin renderer
// must invoke this instead of closing itself.
ipcMain.handle("widget-pin-dismiss", (event) => {
	const win = BrowserWindow.fromWebContents(event.sender);
	if (!win || win.isDestroyed()) return { ok: false };
	const key = win._pinKey;
	if (key) {
		const records = readPinStore().filter(r => r.key !== key);
		writePinStore(records);
	}
	win.close();
	return { ok: true };
});

// Toggle always-on-top on the sending pin window (置顶 button); the choice
// is persisted so it survives restarts.
ipcMain.handle("widget-pin-top", (event) => {
	const win = BrowserWindow.fromWebContents(event.sender);
	if (win && !win.isDestroyed()) {
		const next = !win.isAlwaysOnTop();
		win.setAlwaysOnTop(next, "floating");
		const records = readPinStore();
		const rec = records.find(r => r.key === win._pinKey);
		if (rec) {
			rec.pinned = next;
			writePinStore(records);
		}
		return { ok: true, pinned: next };
	}
	return { ok: false };
});
// ── Global approval hotkeys (clawd-on-desk parity, 2026-09-16) ──────────
// While the pet window shows a pending tool approval, Ctrl/Cmd+Shift+Y
// allows and Ctrl/Cmd+Shift+N denies the OLDEST pending request — the
// pet panel no longer requires focusing a window to answer. Registered
// only while an approval is actually pending and the pet is visible.
let petPendingApprovals = [];
function resolvePetApprovalHotkey(approved) {
	const requestId = petPendingApprovals.shift();
	if (!requestId) return;
	if (mainWindow && !mainWindow.isDestroyed()) {
		mainWindow.webContents.send("pet:command", { type: "approve", requestId, approved });
	}
	// The pet renderer owns the approval card list — tell it the request
	// was decided so the card is removed without an activity round-trip.
	if (petWindow && !petWindow.isDestroyed()) {
		petWindow.webContents.send("pet:approval-resolved", { requestId, approved });
	}
	petSyncApprovalHotkeys();
}
function petSyncApprovalHotkeys() {
	const want = petVisible && petPendingApprovals.length > 0 && petWindow !== null && !petWindow.isDestroyed();
	for (const [accel, handler] of [
		["CmdOrCtrl+Shift+Y", () => resolvePetApprovalHotkey(true)],
		["CmdOrCtrl+Shift+N", () => resolvePetApprovalHotkey(false)],
	]) {
		try {
			if (want) {
				globalShortcut.register(accel, handler);
			} else {
				globalShortcut.unregister(accel);
			}
		} catch {
			// accelerator owned by another app — the panel buttons still work
		}
	}
}

// Pet window asks the main window's renderer for a fresh activity snapshot
// when it (re)appears — the renderer answers via pet-activity on mount.
ipcMain.handle("pet-request-state", () => {
	if (mainWindow && !mainWindow.isDestroyed()) {
		mainWindow.webContents.send("pet:request-state");
	}
	return { ok: true };
});
// (the single-click interaction panel was removed 2026-09-21 — single click
// now greets the pet and raises the main window via pet-click/focusMainFromPet;
// bubbles carry their own hover actions. The pet-toggle-panel handler and the
// context-menu 显示/隐藏面板 item went with it.)
// The merged pet window reported the height it needs (bubbles grow upward).
// LEGACY since the 2026-09-21 bubbles-window split — the pet window is a
// fixed 320×290 box again; the bubbles window reports via
// bubbles-set-content-size below. Kept as a no-op-compatible handler in
// case a stale renderer still calls it.
ipcMain.handle("pet-set-content-size", (_event, size) => {
	if (!petWindow || petWindow.isDestroyed()) return { ok: true };
	const requested = size && Number.isFinite(size.height) ? Math.round(size.height) : PET_WINDOW_SIZE.height;
	const nextH = Math.min(1200, Math.max(PET_WINDOW_SIZE.height, requested));
	const [wx, wy] = petWindow.getPosition();
	const [, curH] = petWindow.getSize();
	if (curH === nextH) return { ok: true };
	let y = wy + curH - nextH;
	let h = nextH;
	// Growing must not poke past the top of the work area: clamp the top
	// edge and shrink the height instead (content clips at the top — the
	// pet stays visible, the bubble stack may lose its head).
	const wa = screen.getDisplayMatching(petWindow.getBounds()).workArea;
	if (y < wa.y) {
		h = Math.max(PET_WINDOW_SIZE.height, wy + curH - wa.y);
		y = wa.y;
	}
	petWindow.setBounds({ x: wx, y, width: PET_WINDOW_SIZE.width, height: h });
	petFrameAnchor.capture(petWindow.getBounds());
	return { ok: true };
});

// ── Bubbles window IPC (split 2026-09-21) ───────────────────────────────
// The renderer reports its content size; this process owns the geometry
// (layoutBubblesWindow). The window is created lazily on the first report
// that needs it.
ipcMain.handle("bubbles-set-content-size", (_event, size) => {
	if (size && Number.isFinite(size.width) && Number.isFinite(size.height)) {
		bubblesContentSize = { width: Math.max(0, size.width), height: Math.max(0, size.height) };
		bubblesHasSized = true;
	}
	layoutBubblesWindow();
	return { ok: true };
});
ipcMain.handle("bubbles-set-visible", (_event, visible) => {
	const next = visible === true;
	if (next !== bubblesVisible) {
		bubblesVisible = next;
		petPollDirty = true;
		// Reset the click-through latch so a re-shown window starts from
		// the fresh hitbox state instead of a stale ignore flag.
		bubblesIgnoreState = null;
	}
	if (bubblesVisible) createBubblesWindow();
	layoutBubblesWindow();
	return { ok: true };
});
// Interactive card union (window-relative CSS px) for the click-through
// poll — the transparent padding ring must not block the desktop.
ipcMain.handle("bubbles-set-hitbox", (_event, rect) => {
	if (rect && Number.isFinite(rect.x) && Number.isFinite(rect.y) && Number.isFinite(rect.width) && Number.isFinite(rect.height)) {
		bubblesHitbox = rect;
	} else {
		bubblesHitbox = null;
	}
	petPollDirty = true;
	bubblesIgnoreState = null; // force a refresh on the next poll
	updateBubblesClickThrough();
	return { ok: true };
});
// Mirror collapse mode + item count to the pet-side three-state control.
ipcMain.handle("bubbles-set-mode", (_event, state) => {
	if (state && typeof state.mode === "string") {
		bubblesModeState = {
			mode: state.mode === "hidden" || state.mode === "expanded" ? state.mode : "stacked",
			count: Number.isFinite(state.count) ? Math.max(0, Math.floor(state.count)) : 0,
		};
		if (petWindow && !petWindow.isDestroyed() && petVisible) {
			petWindow.webContents.send("pet:activity", { bubbles: bubblesModeState });
		}
	}
	return { ok: true };
});
// One pet-side control advances expanded → stacked → count → stacked.
ipcMain.handle("bubbles-advance-mode", () => {
	if (bubblesWindow && !bubblesWindow.isDestroyed()) {
		bubblesWindow.webContents.send("bubbles:advance");
	}
	return { ok: true };
});

// ── Pet package import (zip → unpack → pet.json + spritesheet) ──────────
// Unpacks with the system bsdtar (`tar -xf`) which handles zip on macOS,
// Linux and Windows alike. Returns the package without image dimensions —
// the renderer decodes the data URL to fill width/height.
const { execFile, execFileSync, spawn } = require("node:child_process");
const { readPetPackage } = require("./pet-package.cjs");
const { isAppLocalNavigation, isExternalHttpUrl } = require("./navigation-policy.cjs");
const { containedPath, extractZip } = require("./zip-extract.cjs");

async function importPetdexFromZip(zipPath) {
	const dest = path.join(app.getPath("userData"), "pets", `pet-${Date.now()}`);
	await extractZip(zipPath, dest);
	return readPetPackage(dest, "Petdex pet");
}

// Sleep/wake (合盖待机): Electron tears down the renderer's WebSocket on
// system sleep (electron#19993 — localhost included). On resume, wake the
// renderer's recovery immediately — visibilitychange/online may not fire
// on macOS wake, so the renderer would otherwise sit on a dead socket until
// its keepalive notices (≤45s). The renderer runs the same clean-boot
// recovery the 重新连接 button uses; pause state lives in the daemon and is
// re-fetched during that boot, so global/session pauses survive intact.
app.whenReady().then(() => {
	powerMonitor.on("resume", () => {
		for (const win of BrowserWindow.getAllWindows()) {
			if (!win.isDestroyed()) win.webContents.send("app-power-resume");
		}
		// Sleep is the classic ssh-tunnel killer: half-open forwards survive
		// the wake looking owned while nothing flows through them. Re-assert
		// the tunnels the user asked us to hold (bounded restart, above).
		require("./remote-targets.cjs")
			.resumeDesiredTargets?.()
			.catch(() => {});
		// Wake is the single worst moment for the pet's geometry: the DPI flux
		// around resume is what ratchets the window size on Windows, and a
		// display that was detached while asleep comes back at its old
		// coordinates. Re-assert BOTH the size and the topmost rung — the
		// watchdog alone would take up to 5s to notice the latter.
		// Deferred one tick: the metrics-changed burst lands right after the
		// event, and reconciling into the middle of it re-clamps repeatedly.
		setTimeout(() => {
			reconcilePetWindow("resume");
		}, PET_METRICS_DEBOUNCE_MS);
	});
});
// Pick one ZIP file and return its path (the daemon reads it locally, the
// same namespace import.* already uses); null when cancelled.
ipcMain.handle("dialog:openZipFile", async () => {
	const picked = await dialog.showOpenDialog(mainWindow ?? undefined, {
		title: "Select DeepSeek chat export ZIP",
		filters: [{ name: "ZIP archive", extensions: ["zip"] }],
		properties: ["openFile"],
	});
	return picked.filePaths?.[0] ?? null;
});

ipcMain.handle("pet-import", async () => {
	const picked = await dialog.showOpenDialog(mainWindow ?? undefined, {
		title: "Import Petdex package",
		filters: [{ name: "Petdex", extensions: ["zip"] }],
		properties: ["openFile"],
	});
	const zipPath = picked.filePaths?.[0];
	if (!zipPath) return null;
	return importPetdexFromZip(zipPath);
});

// Import a Codex hatch-pet sprite: read `pet.json` + `spritesheet.webp` from a
// Codex pets directory (`~/.codex/pets/<name>/`), mirroring open-design's
// Settings → General → Pets → Import Codex sprite flow. Shares the manifest
// contract (id/displayName/description/spritesheetPath) with the petdex zip
// import, so the same PetdexPackage shape is returned for the renderer.
ipcMain.handle("pet-import-codex", async () => {
	const picked = await dialog.showOpenDialog(mainWindow ?? undefined, {
		title: "Import Codex sprite",
		properties: ["openDirectory"],
	});
	const dir = picked.filePaths?.[0];
	if (!dir) return null;
	return readPetPackage(dir, "Codex pet");
});

// ── Petdex market (内嵌搜索/预览/安装) ───────────────────────────────────
// The renderer cannot fetch petdex.dev directly (no CORS headers), so the
// search API and zip downloads go through the main process. net.fetch is
// used instead of global fetch so the app's proxy settings apply.
const PETDEX_API = "https://petdex.dev/api/pets/search";

async function petdexFetch(url) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 15_000);
	try {
		return await net.fetch(url, { signal: controller.signal });
	} finally {
		clearTimeout(timer);
	}
}

/** Search the petdex.dev catalog; returns a trimmed pet list. */
ipcMain.handle("pet-search", async (_event, query) => {
	try {
		const params = new URLSearchParams({ limit: "24", includeMeta: "0" });
		if (typeof query === "string" && query.trim()) params.set("q", query.trim());
		const resp = await petdexFetch(`${PETDEX_API}?${params}`);
		if (!resp.ok) return { error: `search failed (${resp.status})` };
		const body = await resp.json();
		const pets = Array.isArray(body?.pets) ? body.pets : [];
		return {
			pets: pets
				.filter(
					(p) =>
						p &&
						typeof p === "object" &&
						typeof p.slug === "string" &&
						typeof p.spritesheetPath === "string",
				)
				.map((p) => ({
					slug: p.slug,
					displayName: typeof p.displayName === "string" ? p.displayName : p.slug,
					description: typeof p.description === "string" ? p.description : null,
					spritesheetPath: p.spritesheetPath,
					zipUrl: typeof p.zipUrl === "string" ? p.zipUrl : null,
					soundUrl: typeof p.soundUrl === "string" ? p.soundUrl : null,
					featured: Boolean(p.featured),
					kind: typeof p.kind === "string" ? p.kind : null,
					vibes: Array.isArray(p.vibes) ? p.vibes.map(String) : [],
				})),
		};
	} catch (err) {
		return { error: err instanceof Error ? err.message : String(err) };
	}
});

/** Download + unpack a petdex zip (same path as the local import). */
ipcMain.handle("pet-install-url", async (_event, zipUrl) => {
	if (typeof zipUrl !== "string" || !/^https:\/\/assets\.petdex\.dev\//.test(zipUrl)) {
		return { error: "invalid petdex zip url" };
	}
	const tmpDir = path.join(app.getPath("temp"), "musepi-petdex");
	fs.mkdirSync(tmpDir, { recursive: true });
	const zipPath = path.join(tmpDir, `pet-${Date.now()}.zip`);
	try {
		const resp = await petdexFetch(zipUrl);
		if (!resp.ok) return { error: `download failed (${resp.status})` };
		const buf = Buffer.from(await resp.arrayBuffer());
		fs.writeFileSync(zipPath, buf);
		const pkg = await importPetdexFromZip(zipPath);
		if (pkg && "error" in pkg) return { error: pkg.error };
		return pkg;
	} catch (err) {
		return { error: err instanceof Error ? err.message : String(err) };
	} finally {
		try {
			fs.unlinkSync(zipPath);
		} catch {
			// already gone
		}
	}
});

// ── Scrollbar skin import (zip → scrollbar.json + optional pac.svg) ────
// Same unpack path as petdex: bsdtar handles zip on every platform. A
// skin zip carries scrollbar.json (id/displayName/base/colors/size +
// optional pacGlyphPath) — the renderer validates the shape and persists
// it to the skin registry (lib/scrollbar-skins.ts). The market slots
// below are skeletons (interface aligned with petdex) until a skin
// ecosystem exists.
async function importScrollbarSkinFromZip(zipPath) {
	const dest = path.join(app.getPath("userData"), "scrollbar-skins", `skin-${Date.now()}`);
	try {
		await extractZip(zipPath, dest);
	} catch (err) {
		return { error: err instanceof Error ? err.message : String(err) };
	}
	const jsonPath = containedPath(dest, "scrollbar.json");
	let meta;
	try {
		if (!jsonPath) return { error: "invalid-scrollbar-skin" };
		meta = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
	} catch {
		return { error: "invalid-scrollbar-skin" };
	}
	let pacGlyph = null;
	const glyphRel = typeof meta.pacGlyphPath === "string" ? meta.pacGlyphPath : null;
	if (glyphRel) {
		const glyphPath = containedPath(dest, glyphRel);
		if (!glyphPath || !fs.statSync(glyphPath).isFile()) return { error: "missing-pac-glyph" };
		pacGlyph = `data:image/svg+xml;base64,${fs.readFileSync(glyphPath).toString("base64")}`;
	}
	return {
		id: typeof meta.id === "string" && meta.id ? meta.id : `skin-${Date.now()}`,
		displayName: typeof meta.displayName === "string" && meta.displayName ? meta.displayName : "Custom skin",
		base: meta.base === "gummy" || meta.base === "pacman" ? meta.base : "pacman",
		colors: {
			...(typeof meta.colors?.accent === "string" ? { accent: meta.colors.accent } : {}),
			...(typeof meta.colors?.track === "string" ? { track: meta.colors.track } : {}),
			...(typeof meta.colors?.eaten === "string" ? { eaten: meta.colors.eaten } : {}),
		},
		...(Number.isFinite(meta.size) ? { size: meta.size } : {}),
		pacGlyph,
	};
}

ipcMain.handle("scrollbar-skin-import", async () => {
	const picked = await dialog.showOpenDialog(mainWindow ?? undefined, {
		title: "Import scrollbar skin",
		filters: [{ name: "Scrollbar skin", extensions: ["zip"] }],
		properties: ["openFile"],
	});
	const zipPath = picked.filePaths?.[0];
	if (!zipPath) return null;
	return importScrollbarSkinFromZip(zipPath);
});

// ── Scrollbar skin market (预留骨架:接口对齐 petdex,生态就绪后接站点) ──
ipcMain.handle("scrollbar-skin-search", async () => ({ skins: [] }));
ipcMain.handle("scrollbar-skin-install-url", async () => ({ error: "not-implemented" }));


function mainWindowBoundsFile() {
	return path.join(app.getPath("userData"), "main-window.json");
}

/** Persisted main-window bounds — restore the user's layout on relaunch
 *  (same pattern as pet-pos.json / pin positions). Clamped to a display
 *  work area so an unplugged monitor can't strand the window off-screen. */
function loadMainWindowBounds() {
	try {
		const raw = fs.readFileSync(mainWindowBoundsFile(), "utf8");
		const b = JSON.parse(raw);
		if (!Number.isFinite(b?.width) || !Number.isFinite(b?.height)) return null;
		const wa = screen.getDisplayMatching({ x: b.x || 0, y: b.y || 0, width: b.width, height: b.height }).workArea;
		const width = Math.max(720, Math.min(b.width, wa.width));
		const height = Math.max(480, Math.min(b.height, wa.height));
		const x = Number.isFinite(b.x) ? Math.min(Math.max(b.x, wa.x - width + 80), wa.x + wa.width - 80) : undefined;
		const y = Number.isFinite(b.y) ? Math.min(Math.max(b.y, wa.y), wa.y + wa.height - 60) : undefined;
		return { width, height, ...(x !== undefined ? { x } : {}), ...(y !== undefined ? { y } : {}) };
	} catch {
		return null; // first run — defaults
	}
}

/**
 * Resolve the compat-shell renderer origin (dsh-desktop parity).
 * Explicit MUSEPI_GUI_COMPAT_URL wins; otherwise read web.port but ONLY
 * accept it when the port actually listens — a stale web.port (daemon died
 * without unlinking: taskkill / crash / SIGKILL) must resolve null so the
 * shell loads its local bundle instead of white-screening on a dead origin
 * (same liveness gate the tray's probe uses).
 */
async function resolveCompatUrl() {
	const explicit = process.env.MUSEPI_GUI_COMPAT_URL;
	if (explicit) return explicit;
	// The daemon writes web.port once its socket is listening, which can land a
	// beat after the GUI's own daemon probe succeeds — wait for it instead of
	// racing the file and silently loading the local bundle.
	//
	// The wait is bounded as a whole: `portOpen` costs up to 500 ms per attempt,
	// so a stale discovery file used to hold window creation for seconds
	// (measured 7.5 s) before falling back to the local bundle. A stale file is
	// the common case — shell mode is off by default — so it must resolve fast.
	// Short on purpose: with shell mode off (the default) the daemon never
	// writes an origin at all, so the common case is "no file" and waiting the
	// full window is pure delay. A daemon that is starting writes the file right
	// after its socket binds, which is well inside this budget.
	const deadline = Date.now() + 400;
	for (;;) {
		const url = probeWeb();
		if (url) {
			const port = Number.parseInt(new URL(url).port, 10);
			if (port > 0 && (await portOpen(port))) return url;
			// A recorded origin whose port is closed is stale: no amount of
			// waiting makes a dead daemon listen, and a live one would have
			// answered. Only a missing file can still become an origin.
			return null;
		}
		if (Date.now() >= deadline) return null;
		await new Promise(resolve => setTimeout(resolve, 100));
	}
}

async function createWindow() {
	const saved = loadMainWindowBounds();
	mainWindow = new BrowserWindow({
		title: "MusePi",
		width: saved?.width ?? 1280,
		height: saved?.height ?? 800,
		...(saved?.x !== undefined ? { x: saved.x } : {}),
		...(saved?.y !== undefined ? { y: saved.y } : {}),
		minWidth: 720,
		minHeight: 480,
		// Native app icon (macOS Dock uses the bundle/Dock icon; this covers
		// Linux/Windows chrome and packaged macOS resources).
		icon: ICON_PATH,
		// #6: without a backgroundColor the DWM window surface starts white,
		// and the Windows taskbar thumbnail (Aero peek) renders that white
		// initial surface instead of the page. Match the OS scheme backdrop
		// until the renderer reports the exact active theme palette.
		backgroundColor: nativeTheme.shouldUseDarkColors ? "#1e1c1a" : "#f6f6f4",
		// macOS native traffic lights, full-bleed content. Plain 'hidden'
		// (NOT hiddenInset — that adds its own inset and leaves the controls
		// visibly lower than the app header), traffic lights vertically
		// centred in the 38px header row (`(38 - 14) / 2 = 12`).
		titleBarStyle: "hidden",
		trafficLightPosition: { x: 16, y: 12 },
		// Windows/Linux: titleBarStyle "hidden" draws NO window controls on
		// its own (traffic lights are macOS-only) — without an overlay the
		// user cannot minimize/maximize/close (Alt+F4 only). titleBarOverlay
		// puts native min/max/close buttons at the top-right; transparent
		// color lets the page's glass header show through, height matches
		// the .gui-header row (--gui-header-h = 38px). Renderer updates
		// color/symbolColor dynamically via gui-vibrancy as themes change.
		...(process.platform === "win32" || process.platform === "linux"
			? {
					titleBarOverlay: resolveTitleBarOverlay(
						nativeTheme.shouldUseDarkColors ? "dark" : "light",
						null,
						MAIN_TITLEBAR_HEIGHT,
					),
				}
			: {}),
		webPreferences: {
			preload: path.join(__dirname, "preload.cjs"),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			// Embedded browser (right-pane tool): <webview> tags drive a
			// real Chromium view with cross-origin executeJavaScript —
			// the iframe fallback cannot read external pages.
			webviewTag: true,
		},
		// Window background, per platform:
		// - macOS: transparent + under-window vibrancy. The system
		//   material paints the shell and the page's translucent scrims
		//   sit over it; the renderer toggles it off via `gui-vibrancy`.
		//   macOS is the one platform where this works end to end.
		// - Windows and Linux: an opaque frame the page paints itself.
		//   This used to be DWM backgroundMaterial on Windows 11, which
		//   is the nicest-looking option and the wrong one: the material
		//   is composited by the OS behind the window, and Chromium does
		//   not sample it. A backdrop-filter could then frost the opaque
		//   chat card and nothing else — the same menu came out frosted
		//   over the transcript and plainly see-through over the sidebar
		//   and header, because those panes are translucent down to a
		//   layer no page filter can reach. With the page owning its own
		//   backdrop, every floating surface has in-window content to
		//   sample and the glass is uniform (openchamber's model).
		//   The trade: the desktop no longer shows through the
		//   workspace, so the 磨砂玻璃透明度 slider now moves tint depth
		//   rather than true see-through.
		...(process.platform === "darwin"
			? { backgroundColor: "#00000000", vibrancy: "under-window" }
			: { backgroundColor: nativeTheme.shouldUseDarkColors ? "#1e1c1a" : "#f6f6f4" }),
	});
	applyTaskbarIdentity(mainWindow);
	titleBarHeights.set(mainWindow, MAIN_TITLEBAR_HEIGHT);

	// Dev hot-reload renderer: with MUSEPI_GUI_DEV=1 (bun run desktop:dev)
	// load the Vite dev server so component edits HMR in place; otherwise
	// serve the built dist bundle.
	//
	// Musepi compat shell (dsh-desktop-compat): with MUSEPI_GUI_COMPAT_URL
	// set (the daemon's webPort serves the peer-client dist at loopback),
	// load the daemon-served renderer — the runtime owns the content, the
	// Electron shell is the frame wrapper. A frame overlay (titlebar
	// reservation below) is a presentational follow-up; the loadURL swap is
	// the "shell wraps runtime content" chain.
	const devServer = DEV && process.env.MUSEPI_GUI_DEV === "1" ? "http://127.0.0.1:5173/" : null;
	// Compat shell: MUSEPI_GUI_COMPAT_URL (explicit override) wins, else the
	// daemon's web.port discovery file — but only while that port actually
	// listens (resolveCompatUrl); a stale file falls through to the local
	// bundle, whose renderer boot re-discovers/spawns the daemon via ws.port.
	const compatUrl = await resolveCompatUrl();
	// `?shell=1` signals the served renderer to reserve the titlebar
	// region (titleBarOverlay.height, 38px) so the OS window controls
	// never sit on content — the desktopWindow frame-overlay contract.
	const loadLocal = () => mainWindow.loadFile(path.join(DIST_DIR, "index.html"));
	mainWindow.webContents.once("dom-ready", () => markStartup("renderer.dom-ready"));
	mainWindow.webContents.once("did-finish-load", () => {
		markStartup("renderer.loaded");
		oauthCallbacks.flush();
		appLinks.flush();
	});
	if (compatUrl) {
		// Defense-in-depth: a listener can die between the liveness probe and
		// loadURL (or serve a broken page) — never white-screen on it.
		mainWindow.loadURL(`${compatUrl}?shell=1`).catch(() => {
			console.error(`[main] compat renderer unreachable (${compatUrl}), loading local bundle`);
			loadLocal();
		});
	} else if (devServer) mainWindow.loadURL(devServer);
	else loadLocal();

	// Renderer crash (OOM / fatal page error): the WebSocket to the daemon
	// dies with the renderer, leaving the window dead and the session turn
	// orphaned ("前后端掉线"). Auto-reload — the app's boot/reconnect path
	// re-attaches and reopens the active session (rpc onStatus open →
	// openSession), so a crash recovers without a manual relaunch.
	// OTA updater: forward electron-updater events to the renderer (UpdateToast).
	wireRenderer((channel, data) => {
		if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, data);
	});

	// External-link policy (openchamber parity): renderer <a target=_blank>
	// must NOT spawn orphan Electron windows, and in-window navigation must
	// not replace the whole app. http(s) targets open in the system browser
	// (shell.openExternal) — the managed in-app browser (WebContentsView)
	// is driven separately via managed-browser IPC, not window navigation.
	mainWindow.webContents.setWindowOpenHandler(({ url }) => {
		if (isExternalHttpUrl(url)) void shell.openExternal(url);
		return { action: "deny" };
	});
	mainWindow.webContents.on("will-navigate", (event, url) => {
		// Allow the app's own routes; everything else leaves via the
		// system browser (defense-in-depth for links that bypass target=_blank).
		if (isAppLocalNavigation(url)) return;
		event.preventDefault();
		if (isExternalHttpUrl(url)) void shell.openExternal(url);
	});

	// Renderer crash → reload, but a crash LOOP must not spin a fresh renderer
	// every second forever (an OOM from one bad page would churn processes and
	// pin the CPU). After 3 crashes within 60s, give up reloading and take the
	// whole app down the graceful quit path (active-session guard + owned-daemon
	// teardown) — a GUI that cannot render anything is not worth keeping alive,
	// and the daemon teardown matters more than a white window.
	const rendererCrashTimes = [];
	const RENDERER_CRASH_WINDOW_MS = 60_000;
	const RENDERER_CRASH_MAX_RELOADS = 3;
	mainWindow.webContents.on("render-process-gone", (_event, details) => {
		if (details.reason === "clean-exit") return;
		console.error("[main] renderer process gone:", details.reason, "exitCode:", details.exitCode);
		if (mainWindow.isDestroyed()) return;
		const now = Date.now();
		rendererCrashTimes.push(now);
		while (rendererCrashTimes.length > 0 && now - rendererCrashTimes[0] > RENDERER_CRASH_WINDOW_MS) {
			rendererCrashTimes.shift();
		}
		if (rendererCrashTimes.length > RENDERER_CRASH_MAX_RELOADS) {
			console.error("[main] renderer crash loop — giving up and quitting gracefully");
			app.quit();
			return;
		}
		mainWindow.webContents.reload();
	});

	// Close-to-tray on non-darwin is OPT-IN (settings → 常规 → 关闭窗口时最小化
	// to托盘, openchamber desktopMinimizeToTrayEnabled parity): when enabled, the
	// close button hides the window so the tray icon keeps the app alive and
	// "show-main-window" / tray-click can bring it back. The default (off)
	// makes close QUIT the app — the window-all-closed path runs before-quit,
	// which warns on active sessions and tears the owned daemon down, so a
	// "closed" window never leaves the backend running behind the user's back.
	// The preference lives in <userData>/window-behavior.json (not the daemon
	// settings): the close gate must decide synchronously, before any daemon
	// round-trip is possible. If the tray was never created (ensureTray
	// failure), allow the close so the existing window-all-closed path quits
	// instead of leaving a zombie.
	mainWindow.on("close", (event) => {
		if (quitting) return;
		if (
			process.platform !== "darwin" &&
			trayController &&
			!trayClosed &&
			readWindowBehavior().closeToTray === true
		) {
			event.preventDefault();
			mainWindow.hide();
		}
	});

	mainWindow.on("closed", () => {
		mainWindow = null;
		// The glow is driven by this window's session store; with the
		// main window gone there is no one to turn it off.
		setComputerGlow(false);
		if (mainBoundsTimer) {
			clearTimeout(mainBoundsTimer);
			mainBoundsTimer = null;
		}
	});

	// The managed browser owner wiring, bounds persistence, and webview
	// popup handling moved back inside createWindow — at module top level
	// mainWindow is still null and `mainWindow.on(...)` throws during load,
	// killing the main process before any window can open (v0.4.18 startup
	// regression).
	managedBrowser.setOwner(mainWindow);

	// Persist main-window bounds (debounced — drags/resizes fire move/resize
	// continuously) so a relaunch restores the user's layout.
	let saveBounds = () => {
		if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMaximized() || mainWindow.isFullScreen()) return;
		try {
			fs.writeFileSync(mainWindowBoundsFile(), JSON.stringify(mainWindow.getBounds()));
		} catch {
			// non-fatal — bounds restore is best-effort
		}
	};
	if (mainBoundsTimer) clearTimeout(mainBoundsTimer);
	mainBoundsTimer = setTimeout(() => {
		mainBoundsTimer = null;
		saveBounds();
	}, 300);
	mainWindow.on("move", () => {
		if (mainBoundsTimer) return;
		mainBoundsTimer = setTimeout(() => {
			mainBoundsTimer = null;
			saveBounds();
		}, 300);
	});
	mainWindow.on("resize", () => {
		if (mainBoundsTimer) return;
		mainBoundsTimer = setTimeout(() => {
			mainBoundsTimer = null;
			saveBounds();
		}, 300);
	});
}

// Webview popups (embedded browser): openchamber-style in-place
// navigation — deny new windows, load http/https targets inside the
// same webview so target=_blank links don't spawn orphan windows.
// Registered once at module top level: createWindow can run again on the
// show-main-window rebuild path, and a duplicate handler would stack
// setWindowOpenHandlers over destroyed webContents.
app.on("web-contents-created", (_event, contents) => {
	if (contents.getType() !== "webview") return;
	// The managed in-app browser runs its own popup policy on this same
	// `webview` type: control-click / target=_blank becomes a new managed tab
	// (managed-browser.cjs binds the handler when the peer is reported).
	// Loading the target in place here would swallow that and hijack the tab.
	if (contents.session === session.fromPartition("persist:musepi-managed-browser")) return;
	contents.setWindowOpenHandler(({ url }) => {
		if (/^https?:/i.test(url)) contents.loadURL(url);
		return { action: "deny" };
	});
});

// ── IPC: system notifications ───────────────────────────────────────────
// The renderer's HTML5 Notification API is NOT wired to macOS system
// notifications in Electron (long-standing platform gap), so the renderer
// routes every notification through the main-process Notification here —
// the same architecture openchamber uses (web server → onDesktopNotification
// → main-process Notification).
//
// Platform behavior (all through this same main-process path):
//  - Windows: toast via the AppUserModelID set in main() — works in dev.
//  - Linux: org.freedesktop.Notifications (DBus) — works when a notification
//    daemon is running, no authorization concept.
//  - macOS: UNUserNotificationCenter. macOS 26 only grants authorization to
//    apps the user actually opened (Finder/Dock launch); terminal-spawned
//    dev instances get silently denied — no prompt, no delivery. A packaged,
//    signed MusePi.app launched by double-click prompts on first send and
//    then works. (Verified 2026-08: ad-hoc signing + `open` launch still
//    denied; scripteditor2/osascript delivery proves the DB path is fine.)
const activeNotifications = new Set();
const notificationsByTag = new Map();
ipcMain.handle("notification-show", (_event, { title, body, silent, tag, sessionId }) => {
	if (!Notification.isSupported()) return { ok: false, reason: "unsupported" };
	try {
		const replaceTag = typeof tag === "string" && tag.length > 0 ? tag : undefined;
		if (replaceTag) {
			const previous = notificationsByTag.get(replaceTag);
			if (previous) {
				try {
					previous.close();
				} catch {
					// already closed
				}
				activeNotifications.delete(previous);
				notificationsByTag.delete(replaceTag);
			}
		}
		const notification = new Notification({ title, body, silent: silent === true });
		// macOS: losing the JS reference makes click events stop firing
		// after ~1 min (openchamber main.mjs keeps the same Set for the
		// same reason — https://blog.bloomca.me/2025/02/22/electron-mac-notifications).
		activeNotifications.add(notification);
		if (replaceTag) notificationsByTag.set(replaceTag, notification);
		const release = () => {
			activeNotifications.delete(notification);
			if (replaceTag && notificationsByTag.get(replaceTag) === notification) {
				notificationsByTag.delete(replaceTag);
			}
		};
		notification.on("click", () => {
			if (mainWindow && !mainWindow.isDestroyed()) {
				// macOS: bring the app to foreground first, or restore/
				// focus calls won't pull the window forward.
				app.focus({ steal: true });
				if (mainWindow.isMinimized()) mainWindow.restore();
				mainWindow.show();
				mainWindow.focus();
				if (typeof sessionId === "string" && sessionId.length > 0) {
					mainWindow.webContents.send("notification-activated", { sessionId });
				}
			}
			release();
		});
		notification.on("close", release);
		notification.on("failed", (event, error) => {
			// macOS: unsigned/terminal-launched binaries get silently denied
			// (UNNotification requires code signing) — surface the reason to
			// the renderer (Settings → 测试通知) instead of swallowing it.
			const reason = error?.message ?? String(error);
			console.error("[notification] failed:", reason);
			if (mainWindow && !mainWindow.isDestroyed()) {
				mainWindow.webContents.send("notification-failed", { title, body, reason });
			}
			release();
		});
		notification.show();
		return { ok: true };
	} catch (err) {
		return { ok: false, reason: err instanceof Error ? err.message : String(err) };
	}
});

// ── Update handoff wiring ─────────────────────────────────────────────────
// The idle watchdog decides *when* to restart (updater.cjs); this supplies the
// two capabilities the shell owns — daemon inspection/admission and the
// owned-daemon stop — plus the installer handoff.
wireRestartHandoff(
	createRestartHandoff({
		log: logUpdater,
		inspectTasks: inspectUpdateTasks,
		lockTasks: lockUpdateAdmission,
		unlockTasks: unlockUpdateAdmission,
		stopDaemon: stopOwnedDaemonForUpdate,
		handoff: () => quitAndInstall(),
	}),
);

// ── IPC: OTA update check (manifest-driven) ───────────────────────────────

ipcMain.handle("updater-check", () => checkForUpdates());
ipcMain.handle("updater-set-channel", (_event, channel) => setUpdateChannel(channel));
/** Idle-restart policy (main-process owned: the watchdog must decide without
 *  a daemon round-trip). Persisted beside the channel. */
ipcMain.handle("updater-set-auto-restart", (_event, enabled) => setUpdateAutoRestart(enabled === true));
ipcMain.handle("updater-state", () => updaterSnapshot());
ipcMain.handle("updater-download", () => downloadUpdate());
ipcMain.handle("updater-notes", () => fetchManifestNotes());
/** Manual install fallback: download the release installer (dmg/exe) to
 *  Downloads and open it. Used when the running build cannot OTA (ad-hoc
 *  signed macOS app — Squirrel's cdhash requirement never matches). */
ipcMain.handle("updater-download-installer", (_event, url) => downloadInstaller(url));
/** Whether electron-updater/Squirrel can install on this build at all. */
ipcMain.handle("updater-ota-capable", () => otaCapable());
/** Taskbar attention flash: the renderer calls this once when a download
 *  lands while the window is unfocused (design §3.3-2; no system
 *  notification — decision ④). Clicking the taskbar restores focus. */
ipcMain.handle("updater-flash-frame", () => {
	if (mainWindow && !mainWindow.isDestroyed()) {
		try {
			mainWindow.flashFrame(true);
		} catch (err) {
			logUpdater("flashFrame failed:", err?.message ?? err);
		}
	}
});
/**
 * Manual install entry (立即重启). The actual handoff — admission lock, owned
 * daemon stop, installer handoff — lives in update-restart.cjs, shared with
 * the idle watchdog.
 */
ipcMain.handle("updater-install", (_event, confirmed) => installUpdate("manual", { confirmed: confirmed === true }));
// OTA/发布一致性:renderer 拿 GUI 版本,与 daemon 的 system.meta
// musepiVersion 比对 —— 不一致说明运行中的 daemon 是旧进程,走
// daemon-restart 刷新(见 app.tsx boot)。
ipcMain.handle("app-version", () => app.getVersion());

// ── Startup recovery: diagnostics export + app restart ────────────────────
// The /debug panel fetches logs over the daemon RPC — exactly the connection
// that is missing when the splash is stuck or the connect page is up. This
// path is shell-local instead: it bundles the GUI log sink, the daemon's
// dated logs, the Electron updater log, the renderer's uncaught-error ring
// (passed in — localStorage lives in the renderer), and system facts into one
// text report. Downloads first (the folder a user actually opens), temp when
// it is missing or not writable.
const DIAGNOSTICS_MAX_LOG_FILES = 8;
const DIAGNOSTICS_TAIL_BYTES = 64 * 1024;
const DIAGNOSTICS_MAX_ERROR_LINES = 200;

/** Every directory the shell may have written `.log` files to. */
function diagnosticsLogDirs() {
	const dirs = [path.dirname(mainLogPath()), path.join(currentDataRoot(), "logs")];
	try {
		dirs.push(app.getPath("logs"), app.getPath("userData"));
	} catch {}
	return [...new Set(dirs.filter(Boolean))];
}

/** Newest `.log` files across those directories, each capped to its tail. */
function diagnosticsLogSections() {
	const candidates = [];
	for (const dir of diagnosticsLogDirs()) {
		let entries;
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			continue; // missing/unreadable dir: the report names the dirs it read
		}
		for (const entry of entries) {
			if (!entry.isFile() || !entry.name.endsWith(".log")) continue;
			const file = path.join(dir, entry.name);
			try {
				candidates.push({ file, mtime: fs.statSync(file).mtimeMs });
			} catch {}
		}
	}
	candidates.sort((a, b) => b.mtime - a.mtime);
	const sections = [];
	for (const candidate of candidates.slice(0, DIAGNOSTICS_MAX_LOG_FILES)) {
		try {
			const stat = fs.statSync(candidate.file);
			const start = Math.max(0, stat.size - DIAGNOSTICS_TAIL_BYTES);
			const buffer = Buffer.alloc(stat.size - start);
			let bytesRead = 0;
			const fd = fs.openSync(candidate.file, "r");
			try {
				bytesRead = fs.readSync(fd, buffer, 0, buffer.length, start);
			} finally {
				fs.closeSync(fd);
			}
			sections.push({
				file: candidate.file,
				size: stat.size,
				mtime: new Date(stat.mtimeMs).toISOString(),
				truncated: start > 0,
				text: buffer.subarray(0, bytesRead).toString("utf8"),
			});
		} catch {}
	}
	return sections;
}

/** The report consumed by support: plain text so it opens anywhere. */
function diagnosticsReport(rendererErrors) {
	const lines = [];
	const port = probe();
	lines.push("MusePi diagnostics", `generated: ${new Date().toISOString()}`, "", "[system]");
	lines.push(`app: ${app.getName()} ${app.getVersion()}${app.isPackaged ? "" : " (dev)"}`);
	lines.push(`platform: ${process.platform} ${process.arch} ${os.type()} ${os.release()}`);
	lines.push(
		`runtime: electron ${process.versions.electron ?? "-"}, chrome ${process.versions.chrome ?? "-"}, node ${process.versions.node ?? "-"}`,
	);
	lines.push(`locale: ${app.getLocale?.() ?? "-"}  timezone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`);
	lines.push(
		`cpu: ${os.cpus().length} cores  memory: ${Math.round(os.totalmem() / 1048576)}MB total / ${Math.round(os.freemem() / 1048576)}MB free`,
	);
	try {
		lines.push(`userData: ${app.getPath("userData")}`);
	} catch {}
	lines.push(`dataRoot: ${currentDataRoot()}`);
	lines.push(`logDirs: ${diagnosticsLogDirs().join("; ")}`);
	lines.push(`daemon: ${port ? `ws://127.0.0.1:${port}` : "not running"}`);
	lines.push("", `[renderer errors]${rendererErrors.length === 0 ? " none" : ""}`);
	for (const line of rendererErrors) lines.push(line);
	lines.push("");
	const logs = diagnosticsLogSections();
	lines.push(`[logs] ${logs.length} file(s)`);
	for (const log of logs) {
		lines.push("", `--- ${log.file} (${log.size} bytes, ${log.mtime})${log.truncated ? " [tail]" : ""} ---`);
		lines.push(log.text.replace(/\s+$/, ""));
	}
	lines.push("", `[gui log (memory)] ${mainLogRing.length} line(s)`);
	for (const line of mainLogRing) lines.push(line);
	return `${lines.join("\n")}\n`;
}

function diagnosticsWriteDir() {
	const candidates = [];
	try {
		candidates.push(app.getPath("downloads"));
	} catch {}
	try {
		candidates.push(app.getPath("temp"));
	} catch {}
	for (const dir of candidates) {
		try {
			fs.mkdirSync(dir, { recursive: true });
			fs.accessSync(dir, fs.constants.W_OK);
			return dir;
		} catch {}
	}
	return os.tmpdir();
}

ipcMain.handle("diagnostics-export", (_event, payload) => {
	try {
		writeMainLog("info", ["[diagnostics] export requested"]);
		const errors = Array.isArray(payload?.errors)
			? payload.errors
					.filter(entry => typeof entry === "string")
					.slice(-DIAGNOSTICS_MAX_ERROR_LINES)
					.map(entry => entry.slice(0, 4000))
			: [];
		const stamp = new Date().toISOString().replace(/[:.]/g, "-");
		const file = path.join(diagnosticsWriteDir(), `musepi-diagnostics-${stamp}.txt`);
		fs.writeFileSync(file, diagnosticsReport(errors), "utf8");
		console.error(`[diagnostics] exported ${file}`);
		return { ok: true, path: file };
	} catch (err) {
		console.error("[diagnostics] export failed:", err?.message ?? err);
		return { ok: false, error: err instanceof Error ? err.message : String(err) };
	}
});

ipcMain.handle("app-restart", () => {
	// app.relaunch() only takes effect when this process exits, so hand the
	// exit to the normal quit path: before-quit tears the OWNED daemon down
	// (and leaves a daemon this shell merely connected to alone) before the
	// relaunched instance starts. app.exit()/process.exit() would skip that
	// teardown and orphan the daemon.
	// A restart is an explicit intent (the same rule as the --quit-request
	// relaunch), so the active-session warning does not hold it up.
	writeMainLog("info", ["[app] restart requested"]);
	quittingConfirmed = true;
	app.relaunch();
	app.quit();
	return { ok: true };
});


// ── Window behavior (close → quit vs close → tray) ────────────────────────
// The close gate inside createWindow must decide synchronously, so the
// preference is a tiny JSON file in userData that this process owns — the
// daemon settings store is unavailable at quit time (the daemon may already
// be tearing down) and renderer localStorage is not readable from here.
// Default (file absent / unparsable): closeToTray=false — closing the window
// quits the app and the before-quit path stops the owned daemon. The
// settings toggle (设置 → 常规) flips it for users who want the tray to hold
// the app in the background.
const windowBehaviorFile = () => path.join(app.getPath("userData"), "window-behavior.json");
let windowBehaviorCache = null;
function readWindowBehavior() {
	if (windowBehaviorCache) return windowBehaviorCache;
	try {
		const raw = JSON.parse(fs.readFileSync(windowBehaviorFile(), "utf8"));
		windowBehaviorCache = { closeToTray: raw?.closeToTray === true };
	} catch {
		// Missing or corrupt file — default to close-quits.
		windowBehaviorCache = { closeToTray: false };
	}
	return windowBehaviorCache;
}
ipcMain.handle("window-behavior:get", () => readWindowBehavior().closeToTray);
// Application-menu actions the renderer cannot perform itself. Kept as one
// narrow channel (not a general "run anything") so the menu maps to exactly
// these three effects.
ipcMain.handle("window-behavior:app-action", (_event, action) => {
	if (!mainWindow || mainWindow.isDestroyed()) return false;
	switch (action) {
		case "reload":
			mainWindow.reload();
			return true;
		case "quit":
			app.quit();
			return true;
		default:
			return false;
	}
});
// Visual verification only: the audit drives the real window through several
// widths, and an emulated viewport does not fire `resize`, which is what the
// shell's narrow-window logic listens to. Gated on the audit's own switch so a
// shipped build cannot be resized by a page.
ipcMain.handle("window-behavior:set-size", (_event, { width, height }) => {
	if (process.env.MUSEPI_VISUAL_AUDIT !== "1") return false;
	if (!mainWindow || mainWindow.isDestroyed()) return false;
	if (!Number.isFinite(width) || !Number.isFinite(height)) return false;
	mainWindow.setSize(Math.round(width), Math.round(height));
	return true;
});
ipcMain.handle("window-behavior:set-close-to-tray", (_event, value) => {
	const next = { ...readWindowBehavior(), closeToTray: value === true };
	windowBehaviorCache = next;
	try {
		fs.writeFileSync(windowBehaviorFile(), JSON.stringify(next));
	} catch (err) {
		console.error("[window-behavior] persist failed:", err?.message ?? err);
	}
	return next.closeToTray;
});

// ── IPC: dev-server discovery (ports already listening on this machine) ───
// The renderer cannot read the OS listener table, and a page-level fetch to a
// guessed port is blocked by CSP and CORS anyway. Main scans ports and probes
// a candidate URL; both surfaces are read-only.
const { createDevServerScanner } = require("./dev-servers.cjs");
const devServerScanner = createDevServerScanner({
	spawn: require("node:child_process").spawn,
	platform: process.platform,
	readFile: require("node:fs/promises").readFile,
	log: message => console.log(`[dev-servers] ${message}`),
});
// This app's own listeners, so the shell never advertises itself as a project's
// dev server: the renderer's debugging port, the daemon's renderer port (if the
// web shell is enabled) and the managed-browser controller's port.
function ownListeningPorts() {
	const ports = [];
	const cdp = Number.parseInt(process.env.MUSEPI_CDP_PORT ?? "", 10);
	if (Number.isInteger(cdp) && cdp > 0) ports.push(cdp);
	const web = probeWeb();
	if (web) {
		const parsed = Number.parseInt(new URL(web).port, 10);
		if (Number.isInteger(parsed) && parsed > 0) ports.push(parsed);
	}
	try {
		if (Number.isInteger(managedBrowser?.port) && managedBrowser.port > 0) ports.push(managedBrowser.port);
	} catch {
		// Controller not started yet — nothing to exclude.
	}
	return ports;
}
/** Shortest answer that tells the UI "something is serving here". A 4xx still
 *  means a server (the page may need a path), so only a transport failure or a
 *  gateway error counts as down — the same split the reference makes. */
ipcMain.handle("dev-servers:probe", async (_event, url) => {
	if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return { status: null };
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 2000);
	try {
		const response = await net.fetch(url, { method: "GET", signal: controller.signal, cache: "no-store" });
		return { status: response.status };
	} catch {
		return { status: null };
	} finally {
		clearTimeout(timer);
	}
});
ipcMain.handle("dev-servers:list", async (_event, options) => {
	const result = await devServerScanner.discover({
		ownPorts: ownListeningPorts(),
		fresh: options?.fresh === true,
	});
	return result;
});

// ── IPC: window glass (window-transparency toggle in settings) ────────────
// OFF restores an opaque base (theme-matched) so the desktop never shows
// through; ON re-applies the native under-window material. NOTE: Electron
// 43 exposes no bright vibrancy variant (`light` was removed; `window` etc.
// follow the SYSTEM appearance, which is dark on this machine) — the light
// scheme's clean white glass is achieved in CSS with a heavier white scrim
// (see --gui-glass-overlay derivation in gui.css), not the native layer.
// Haptic feedback (macOS Taptic Engine): NSHapticFeedbackManager through a
// tiny compiled helper (electron/haptic-helper, clang-built from
// haptic-helper.m — `bun run build` compiles it; dev lazily compiles on
// first use). NOT osascript/JXA: the JXA ObjC bridge does not expose
// NSTrackpadHapticFeedbackPerformer's instance methods, so the old
// performOutputPattern call threw and was silently swallowed — haptics
// never fired. A compiled binary also starts ~10× faster (~5ms vs
// ~100ms+), keeping the tap within perception. Patterns: 0 generic,
// 1 alignment, 2 level-change. Throttled (~80ms) so rapid clicks don't
// spawn a process per event.
let hapticHelperPath = null;
let hapticHelperResolved = false;
function resolveHapticHelper() {
	if (hapticHelperResolved) return hapticHelperPath;
	hapticHelperResolved = true;
	const dir = __dirname; // electron/
	const bin = path.join(dir, "haptic-helper");
	const src = path.join(dir, "haptic-helper.m");
	try {
		if (fs.existsSync(bin) && (!fs.existsSync(src) || fs.statSync(bin).mtimeMs >= fs.statSync(src).mtimeMs)) {
			hapticHelperPath = bin;
			return bin;
		}
		if (fs.existsSync(src)) {
			execFileSync(
				"clang",
				["-fobjc-arc", "-framework", "AppKit", "-framework", "Foundation", "-O2", "-o", bin, src],
				{ timeout: 20000, stdio: "ignore" },
			);
			hapticHelperPath = bin;
			return bin;
		}
	} catch (err) {
		console.warn("[haptic] helper unavailable:", err?.message || err);
	}
	return null;
}
let hapticProc = null;
/** Persistent helper process (stdin daemon): spawn once, keep for the
 *  session — per-tap is a stdin write. Respawns on exit/error; the stdin
 *  pipe closing on parent quit exits the child (fgets → EOF). */
function hapticProcess() {
	if (hapticProc && hapticProc.exitCode === null) return hapticProc;
	const helper = resolveHapticHelper();
	if (!helper) return null;
	const proc = spawn(helper, [], { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
	proc.on("error", () => {
		hapticProc = null;
	});
	proc.on("exit", () => {
		hapticProc = null;
	});
	hapticProc = proc;
	return proc;
}
let lastHapticAt = 0;
ipcMain.handle("haptic", (_event, pattern = 0) => {
	// macOS Taptic Engine only — no helper on other platforms (build:haptic
	// skips them); short-circuit so we don't run the resolve dance or log.
	if (process.platform !== "darwin") return { ok: false, reason: "unsupported" };
	const now = Date.now();
	if (now - lastHapticAt < 80) return { ok: true, skipped: true };
	lastHapticAt = now;
	const proc = hapticProcess();
	if (!proc) return { ok: false };
	const p = Number.isInteger(pattern) ? Math.min(Math.max(pattern, 0), 2) : 0;
	try {
		proc.stdin.write(`${p}\n`);
	} catch {
		// process just died — next tap respawns it
	}
	return { ok: true };
});
const MAIN_TITLEBAR_HEIGHT = 38;
const MINI_TITLEBAR_HEIGHT = 28;
const OVERLAY_SYMBOL_DEFAULT = { dark: "#c8c4bc", light: "#5c574f" };
const OVERLAY_SURFACE_DEFAULT = { dark: "#0d0d0f", light: "#f6f6f4" };
const titleBarHeights = new WeakMap();
const titleBarOverlayCache = new WeakMap();

function normalizeOverlayHex(raw, allowAlpha) {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	const pattern = allowAlpha ? /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/ : /^#[0-9a-fA-F]{6}$/;
	return pattern.test(trimmed) ? trimmed.toLowerCase() : null;
}

function resolveTitleBarOverlay(style, overlay, height) {
	const scheme = style === "light" ? "light" : "dark";
	const color = normalizeOverlayHex(overlay?.color, true) ?? "#00000000";
	const symbolColor = normalizeOverlayHex(overlay?.symbolColor, false) ?? OVERLAY_SYMBOL_DEFAULT[scheme];
	return { color, symbolColor, height };
}

function applyTitleBarOverlay(win, style, overlay) {
	if (process.platform !== "win32" && process.platform !== "linux") return;
	if (!win || win.isDestroyed() || typeof win.setTitleBarOverlay !== "function") return;
	const height = titleBarHeights.get(win);
	if (!height) return;
	const next = resolveTitleBarOverlay(style, overlay, height);
	const key = `${next.color}|${next.symbolColor}|${next.height}`;
	if (titleBarOverlayCache.get(win) === key) return;
	try {
		win.setTitleBarOverlay(next);
		titleBarOverlayCache.set(win, key);
	} catch {
		// Linux WMs / older Electron builds without dynamic overlay support.
	}
}

ipcMain.handle("gui-vibrancy", (event, enabled, style, overlay) => {
	const win = BrowserWindow.fromWebContents(event.sender);
	if (!win) return;
	const scheme = style === "light" ? "light" : "dark";
	const opaqueBase = normalizeOverlayHex(overlay?.surfaceColor, false) ?? OVERLAY_SURFACE_DEFAULT[scheme];
	if (process.platform === "win32") {
		// Windows: glass is DWM-provided (backgroundMaterial) — the whole
		// window becomes real frosted glass over the desktop. Toggling
		// swaps the material and the base color: ON restores the acrylic
		// + transparent base (the page scrims show the frost through),
		// OFF removes the material and paints an opaque theme base (the
		// renderer also forces --gui-glass-overlay:100%, so no trace of
		// the glass remains). Windows 10 has no material API — the
		// transparent frame stands in and the renderer's opaque overlay
		// covers the toggle-off side.
		try {
			win.setBackgroundMaterial(enabled ? "acrylic" : "none");
			if (enabled) win.setBackgroundColor("#00000000");
			else win.setBackgroundColor(opaqueBase);
		} catch {
			// Windows 10 / unsupported: material API absent — nothing to
			// toggle (the renderer's CSS overlay handles the opaque side).
		}
		applyTitleBarOverlay(win, scheme, overlay);
		return;
	}
	if (process.platform === "linux") {
		win.setBackgroundColor(enabled ? "#00000000" : opaqueBase);
		applyTitleBarOverlay(win, scheme, overlay);
		return;
	}
	if (enabled) {
		// Light theme on macOS needs a bright vibrancy material (e.g. "light")
		// — under-window dims the backdrop, turning a light translucent
		// scrim into dirty grey, which forced the CSS overlay to 58–76%
		// (almost opaque). Using the theme-appropriate material lets the
		// scrim stay thin and the glass look transparent.
		win.setVibrancy(scheme === "light" ? "light" : "under-window");
		win.setBackgroundColor("#00000000");
	} else {
		win.setVibrancy(null);
		win.setBackgroundColor(opaqueBase);
	}
});

// ── IPC: syntax highlighting (tree-sitter via @musepi/pi-natives) ─────────
// The renderer is sandboxed and cannot load native modules. Highlighting
// runs in a dedicated child_process (highlight-worker.cjs): calling the
// native addon synchronously in main froze the whole main event loop for
// large blocks. Returns ANSI-colored lines, or null when the addon is
// unavailable / the worker fails.
const { fork } = require("child_process");
let hlWorker = null;
let hlSeq = 0;
const hlPending = new Map();

function getHlWorker() {
	if (hlWorker) return hlWorker;
	hlWorker = fork(path.join(__dirname, "highlight-worker.cjs"), [], {
		stdio: ["ignore", "inherit", "inherit", "ipc"],
		windowsHide: true,
	});
	hlWorker.on("message", msg => {
		if (!msg || typeof msg.id !== "number") return;
		const pending = hlPending.get(msg.id);
		hlPending.delete(msg.id);
		if (!pending) return;
		if (msg.error) {
			console.error("[highlight-worker] failed:", msg.error);
			pending.resolve(null);
		} else {
			pending.resolve(msg.result);
		}
	});
	hlWorker.on("error", err => {
		console.error("[highlight-worker] spawn error:", err);
	});
	hlWorker.on("exit", () => {
		// Worker died (crash/OOM): fail in-flight requests so the renderer
		// falls back to plain text, and respawn on the next call.
		for (const [, pending] of hlPending) pending.resolve(null);
		hlPending.clear();
		hlWorker = null;
	});
	return hlWorker;
}

ipcMain.handle("gui-highlight", async (_event, code, lang, colors) => {
	try {
		const worker = getHlWorker();
		const id = ++hlSeq;
		const reply = new Promise(resolve => hlPending.set(id, { resolve }));
		worker.send({ id, code, lang, colors });
		// Huge blocks can take seconds to tokenize; don't let the renderer
		// hang on the IPC indefinitely.
		const timer = setTimeout(() => {
			hlPending.delete(id);
		}, 5000);
		const result = await reply;
		clearTimeout(timer);
		return result;
	} catch {
		return null;
	}
});

// Silent auto-check shortly after launch, then on a failure-backoff schedule
// (openchamber parity: periodic re-checks so a release published while the
// app idles still surfaces — a single launch-time check misses it until the
// next app restart). Base interval 1h; each consecutive failed check doubles
// the delay up to a 6h cap, with ±20% jitter (dsh update-schedule parity) —
// a flapping connection must not hammer the feed every hour forever.
// Silence entirely with MUSEPI_NO_AUTO_UPDATE. The renderer owns
// dismissal/skip (UpdateToast), so a repeated push for an already-seen or
// skipped version is a no-op there.
const {
	UPDATE_POLL_BASE_MS,
	UPDATE_POLL_MAX_MS,
	nextPollDelayMs,
} = require("./update-logic.cjs");
let pollFailures = 0;
if (process.env.MUSEPI_NO_AUTO_UPDATE !== "1") {
	app.whenReady().then(() => {
		// One line per launch is enough to answer "did the check even run, and
		// can this build install an update?" without attaching a debugger.
		logUpdater("startup: version", app.getVersion(), "otaCapable", otaCapable(), "signing", require("./updater.cjs").detectSigning());
		const poll = () => {
			checkForUpdates()
				.then(result => {
					if (result.enabled && result.newer && mainWindow && !mainWindow.isDestroyed()) {
						mainWindow.webContents.send("update-available", result);
					}
					// checkForUpdates() swallows feed failures into
					// `result.error` (string) — that still counts as a failed
					// check for the backoff schedule.
					pollFailures = result?.error ? pollFailures + 1 : 0;
				})
				.catch(() => {
					pollFailures += 1;
				})
				.finally(() => {
					const delay = nextPollDelayMs(pollFailures);
					if (pollFailures > 0) {
						logUpdater("poll: backoff after", pollFailures, "failure(s), next check in", Math.round(delay / 60000), "min");
					}
					setTimeout(poll, delay);
				});
		};
		setTimeout(poll, 12000);
	});
}

// ── IPC: daemon lifecycle (daemon_probe / daemon_start equivalents) ──────

ipcMain.handle("daemon-probe", () => probe());
ipcMain.handle("daemon-ws-token", () => probeToken());
ipcMain.handle("daemon-port-open", (_event, port) => portOpen(Number(port)));
// A stale listener on the port (an orphaned daemon from a previous GUI
// that wasn't torn down) makes the fresh spawn exit immediately with
// EADDRINUSE — the GUI's daemon-start then reports "daemon exited during
// startup" and the app shows 无法连接本地守护进程. Clear the port first
// (kill has SIGTERM→SIGKILL escalation, so it cannot wedge on a stuck
// process), then spawn.
//
// The clear is scoped to daemons WE spawned whose owner is gone: a bare
// `kill(port)` here SIGTERMed whatever listened, with no ownership check —
// which is how a dev instance whose package version differed from a daemon
// started by the installed app took down `:8300` (docs/gui/implementation.md
// §8 hazards). `reapOrphanedDaemons` never records a foreign daemon, so a
// terminal-launched or launch-at-login daemon is now left alone; if one still
// holds the port, the spawn reports EADDRINUSE instead of killing it.
ipcMain.handle("daemon-start", async (_event, port) => {
	await reapOrphanedDaemons();
	return start(Number(port), daemonEnv(), { cliSignals: daemonCliSignals() });
});
// Boot takeover gate (renderer app.tsx tryUrl): after a successful connect,
// is the daemon we landed on an orphan WE spawned whose owning GUI is gone?
// The probe-connect boot path never runs the reaper (that only happens on
// daemon-start), so without this query an orphaned daemon is connected to
// indefinitely and every later quit finds client.pid naming a dead process
// and leaves it running. Foreign daemons (terminal serve, launch-at-login)
// are never reported — same evidence discipline as the reaper.
ipcMain.handle("daemon-orphaned", async () => (await findOrphanedDaemon()) !== null);
// Claim an orphaned daemon for this GUI: rewrite the ownership marker and
// the registry ownerPid so a graceful quit tears it down. Used when the
// orphan still has working sessions and must not be restarted mid-turn.
ipcMain.handle("daemon-adopt", async () => adoptDaemon());

// ── IPC: lid-closed sleep prevention (settings key power.preventLidSleep) ──
//
// The renderer mirrors the daemon setting into this handler; the shell keeps
// the machine-side effect so it outlives every daemon restart.
ipcMain.handle("desktop-lid-sleep:state", () => ({
	enabled: lidPower.enabled,
	supported: lidPower.supported(),
}));
ipcMain.handle("desktop-lid-sleep:set", async (_event, next) => {
	if (typeof next !== "boolean") return { enabled: lidPower.enabled, supported: lidPower.supported() };
	try {
		const state = next ? await lidPower.acquire() : await lidPower.release();
		return { ...state, supported: true };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(`[lid-power] ${next ? "enable" : "disable"} failed: ${message}`);
		return { enabled: lidPower.enabled, supported: true, error: message };
	}
});
/**
 * Managed remote targets — the tunnels and daemons this shell spawns.
 *
 * The renderer owns no process: every spawn, every signal and every read of a
 * remote tool happens here, and `remote-targets.cjs` keeps the ownership
 * records. Two facts are deliberately *not* derived from a port being busy:
 * whether a process is ours (only a record we created says so) and whether a
 * container may be removed (only `docker run` by this shell records one).
 *
 * `ssh-config` answers the other half of the question — the hosts the user
 * already configured for ssh(1). It reads, never writes, and a missing or
 * malformed file is an empty catalog rather than an error.
 */
const remoteTargets = require("./remote-targets.cjs");
const { readSshConfig } = require("./ssh-config-read.cjs");

// Status pushes: a tunnel that dies after its connect resolved still has to
// reach the row, so the supervisor's own events are forwarded rather than
// polled. The renderer may also ask for the current set (a reload loses the
// listener but not the processes).
remoteTargets.onStatus(status => {
	if (!mainWindow || mainWindow.isDestroyed()) return;
	mainWindow.webContents.send("remote-target-status", status);
});

/**
 * A container or image name is passed to `docker` as an argv element, so a value
 * beginning with "-" would be read as an option rather than a name. This is the
 * same refusal `targetInput` and the WSL handler already apply to a destination
 * and a distribution; docker's commands were the inconsistent pair.
 */
function cliName(value, max = 256) {
	const name = typeof value === "string" ? value.trim() : "";
	if (!name || name.startsWith("-") || name.length > max) return null;
	return name;
}

/** Validate the renderer's target payload before any process sees it. */
function targetInput(raw) {
	const input = raw && typeof raw === "object" ? raw : {};
	const id = typeof input.id === "string" ? input.id.trim() : "";
	if (!id) return null;
	const port = Number(input.localPort);
	const remotePort = Number(input.remotePort);
	if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
	if (!Number.isInteger(remotePort) || remotePort <= 0 || remotePort > 65535) return null;
	const destination = typeof input.destination === "string" ? input.destination.trim() : "";
	// An ssh destination starting with "-" would be read as an option by ssh
	// itself (`-oProxyCommand=…`), so it never reaches argv.
	if (!destination || destination.startsWith("-")) return null;
	let reverseForwards;
	if (input.reverseForwards !== undefined) {
		try {
			reverseForwards = remoteTargets.normalizeReverseForwards(input.reverseForwards);
		} catch {
			return null;
		}
	}
	return {
		id,
		localPort: port,
		remotePort,
		destination,
		sshPort: Number.isInteger(Number(input.sshPort)) ? Number(input.sshPort) : undefined,
		proxyJump: typeof input.proxyJump === "string" && input.proxyJump.trim() ? input.proxyJump.trim() : undefined,
		keyPath: typeof input.keyPath === "string" && input.keyPath.trim() ? input.keyPath.trim() : undefined,
		...(reverseForwards && reverseForwards.length > 0 ? { reverseForwards } : {}),
	};
}

/**
 * The ssh hop to a docker CLI on another machine, validated like every other
 * destination that becomes argv.
 *
 * Absent means "this machine": the local docker commands keep the shape they
 * have always had, so nothing changes for a user who never adds a remote host.
 */
function transportInput(raw) {
	const input = raw && typeof raw === "object" ? raw : {};
	const destination = typeof input.destination === "string" ? input.destination.trim() : "";
	if (!destination) return undefined;
	if (destination.startsWith("-")) return null;
	const sshPort = Number(input.sshPort);
	return {
		destination,
		sshPort: Number.isInteger(sshPort) && sshPort > 0 && sshPort <= 65535 ? sshPort : undefined,
		proxyJump: typeof input.proxyJump === "string" && input.proxyJump.trim() ? input.proxyJump.trim() : undefined,
		keyPath: typeof input.keyPath === "string" && input.keyPath.trim() ? input.keyPath.trim() : undefined,
	};
}

ipcMain.handle("remote-target-start", async (_event, raw) => {
	const input = targetInput(raw);
	if (!input) return { ok: false, reason: "invalid-input" };
	return remoteTargets.startSshTunnel(input);
});

ipcMain.handle("remote-ssh-start-daemon", async (_event, raw) => {
	const input = raw && typeof raw === "object" ? raw : {};
	return remoteTargets.startRemoteMusepiDaemon(input);
});

ipcMain.handle("remote-ssh-install-musepi", async (_event, raw) => {
	const input = raw && typeof raw === "object" ? raw : {};
	const destination = typeof input.destination === "string" ? input.destination.trim() : "";
	if (!destination || destination.startsWith("-")) return { ok: false, reason: "invalid-destination" };
	return remoteTargets.installRemoteMusepi(input);
});

ipcMain.handle("remote-target-stop", async (_event, targetId) =>
	remoteTargets.stopTarget(typeof targetId === "string" ? targetId : ""),
);

ipcMain.handle("remote-target-list", () => remoteTargets.listTargets());

ipcMain.handle("remote-capabilities-probe", async (_event, input) => remoteTargets.probeRemoteCapabilities(input));

ipcMain.handle("remote-docker-containers", async (_event, raw) => {
	// Two call shapes reach here: the legacy bare port, and `{ daemonPort, transport }`
	// for a host reached over ssh. Accepting both keeps the old renderer working.
	const input = raw && typeof raw === "object" ? raw : { daemonPort: raw };
	const transport = transportInput(input.transport);
	if (transport === null) return { ok: false, reason: "invalid-input" };
	const list = await remoteTargets.listContainers({ transport });
	if (!list.ok) return list;
	const port = Number.isInteger(Number(input.daemonPort)) ? Number(input.daemonPort) : 8300;
	return { ok: true, containers: remoteTargets.containersPublishing(list.containers, port), all: list.containers };
});

ipcMain.handle("remote-docker-detect", async (_event, raw) => {
	const input = raw && typeof raw === "object" ? raw : {};
	const transport = transportInput(input.transport);
	if (transport === null) return { available: false, reason: "invalid-input" };
	return remoteTargets.detectDocker({ transport });
});

ipcMain.handle("remote-docker-run", async (_event, raw) => {
	const input = raw && typeof raw === "object" ? raw : {};
	const name = cliName(input.name);
	const port = Number(input.port);
	const image = input.image === undefined ? undefined : cliName(input.image);
	const transport = transportInput(input.transport);
	if (!name || (input.image !== undefined && !image)) return { ok: false, reason: "invalid-input" };
	if (transport === null) return { ok: false, reason: "invalid-input" };
	if (!Number.isInteger(port) || port <= 0 || port > 65535) return { ok: false, reason: "invalid-input" };
	return remoteTargets.runContainer({ name, port, image, transport });
});

ipcMain.handle("remote-docker-exec", async (_event, raw) => {
	const input = raw && typeof raw === "object" ? raw : {};
	const container = cliName(input.container);
	const targetId = typeof input.id === "string" ? input.id.trim() : "";
	// Two ports: the daemon binds the container-side port, and the container
	// publishes it on the host. `port` is the host side (what the endpoint dials).
	const port = Number(input.port);
	const containerPort = input.containerPort === undefined ? port : Number(input.containerPort);
	const transport = transportInput(input.transport);
	if (!container || !targetId) return { ok: false, reason: "invalid-input" };
	if (transport === null) return { ok: false, reason: "invalid-input" };
	for (const value of [port, containerPort]) {
		if (!Number.isInteger(value) || value <= 0 || value > 65535) return { ok: false, reason: "invalid-input" };
	}
	let reverseForwards;
	if (input.reverseForwards !== undefined) {
		try {
			reverseForwards = remoteTargets.normalizeReverseForwards(input.reverseForwards);
		} catch {
			return { ok: false, reason: "invalid-input" };
		}
	}
	return remoteTargets.execContainer({
		targetId,
		container,
		hostPort: port,
		containerPort,
		transport,
		...(reverseForwards && reverseForwards.length > 0 ? { reverseForwards } : {}),
	});
});

ipcMain.handle("remote-free-port", async (_event, raw) => {
	const input = raw && typeof raw === "object" ? raw : {};
	const avoid = Array.isArray(input.avoid) ? input.avoid : [];
	try {
		return await remoteTargets.findFreeLoopbackPort(avoid);
	} catch {
		return null;
	}
});

ipcMain.handle("remote-wsl-probe-musepi", async (_event, raw) => {
	const input = raw && typeof raw === "object" ? raw : {};
	return remoteTargets.probeWslMusepi({ distro: typeof input.distro === "string" ? input.distro : "" });
});

ipcMain.handle("remote-wsl-distro-guid", async (_event, raw) => {
	const input = raw && typeof raw === "object" ? raw : {};
	const distro = typeof input.distro === "string" ? input.distro.trim() : "";
	if (!distro || distro.startsWith("-")) return { ok: false, reason: "invalid-distro" };
	const expectedGuid =
		typeof input.expectedGuid === "string" && input.expectedGuid.trim() ? input.expectedGuid.trim() : undefined;
	return remoteTargets.readWslDistroRegistryId({ distro, expectedGuid });
});

ipcMain.handle("remote-wsl-daemon-token", async (_event, raw) => {
	const input = raw && typeof raw === "object" ? raw : {};
	const distro = typeof input.distro === "string" ? input.distro.trim() : "";
	if (!distro || distro.startsWith("-")) return { ok: false, reason: "invalid-distro" };
	return remoteTargets.readWslDaemonToken({ distro });
});

ipcMain.handle("remote-wsl-install-musepi", async (_event, raw) => {
	const input = raw && typeof raw === "object" ? raw : {};
	const distro = typeof input.distro === "string" ? input.distro.trim() : "";
	if (!distro || distro.startsWith("-")) return { ok: false, reason: "invalid-distro" };
	const version = typeof input.version === "string" && input.version.trim() ? input.version.trim() : undefined;
	return remoteTargets.installWslMusepi({ distro, version });
});

ipcMain.handle("remote-wsl-artifact-status", async (_event, raw) => {
	const input = raw && typeof raw === "object" ? raw : {};
	const distro = typeof input.distro === "string" ? input.distro.trim() : "";
	let arch = "x64";
	if (distro && !distro.startsWith("-")) {
		const probed = await remoteTargets.probeWslArch({ distro });
		if (probed.ok) arch = probed.arch;
	}
	const staged = remoteTargets.readStagedWslArtifact({ arch });
	if (!staged.available) return { available: false, reason: staged.reason, arch };
	return {
		available: true,
		arch: staged.arch,
		version: staged.version,
		filename: staged.filename,
		size: staged.size,
		sha256: staged.sha256,
	};
});

ipcMain.handle("remote-wsl-deploy-artifact", async (_event, raw) => {
	const input = raw && typeof raw === "object" ? raw : {};
	const distro = typeof input.distro === "string" ? input.distro.trim() : "";
	if (!distro || distro.startsWith("-")) return { ok: false, reason: "invalid-distro" };
	return remoteTargets.deployWslArtifact({ distro });
});

function wslDaemonEnv() {
	const toWslPath = p => remoteTargets.windowsPathToWslPosix(p);
	const env = {};
	try {
		const ver = require("../package.json").version;
		if (ver) env.MUSEPI_VERSION = String(ver);
	} catch {}
	const prebuiltPlugins = path.join(__dirname, "..", "dist", "plugins");
	if (!__dirname.includes("app.asar") && fs.existsSync(path.join(prebuiltPlugins, "manifest.json"))) {
		try {
			const wslArtifacts = remoteTargets.prepareWslPluginArtifacts(
				prebuiltPlugins,
				path.join(app.getPath("userData"), "wsl-plugins"),
			);
			if (wslArtifacts) env.MUSEPI_PLUGIN_ARTIFACTS = wslArtifacts;
		} catch (err) {
			console.warn("[wsl] failed to prepare remapped plugin artifacts:", err?.message ?? err);
		}
	}
	const devPlugins = path.join(__dirname, "..", "src", "plugins");
	const rootCandidates = !__dirname.includes("app.asar") && fs.existsSync(devPlugins)
		? [devPlugins]
		: [
				...(process.resourcesPath
					? [
							path.join(process.resourcesPath, "app.asar.unpacked", "vendor", "daemon", "plugins"),
							path.join(process.resourcesPath, "app.asar.unpacked", "vendor", "daemon", "desktop-plugins"),
						]
					: []),
				path.join(__dirname, "..", "vendor", "daemon", "plugins"),
				path.join(__dirname, "..", "vendor", "daemon", "desktop-plugins"),
			];
	const roots = [...new Set(rootCandidates.filter(r => fs.existsSync(r)).map(toWslPath).filter(Boolean))];
	if (roots.length > 0) env.MUSEPI_BUNDLED_PLUGIN_ROOTS = roots.join(":");
	return env;
}

ipcMain.handle("remote-wsl-start", async (_event, raw) => {
	const input = raw && typeof raw === "object" ? raw : {};
	const distro = typeof input.distro === "string" ? input.distro.trim() : "";
	const targetId = typeof input.id === "string" ? input.id.trim() : "";
	const port = Number(input.port);
	const remotePort = input.remotePort !== undefined ? Number(input.remotePort) : undefined;
	const musepiPath = typeof input.musepiPath === "string" ? input.musepiPath : undefined;
	const stdioBridge = process.platform === "win32" && input.stdioBridge !== false;
	// A distribution name is passed to wsl.exe as an argv element, so an empty
	// or option-looking value is refused rather than forwarded.
	if (!distro || distro.startsWith("-") || !targetId) return { ok: false, reason: "invalid-input" };
	if (!Number.isInteger(port) || port <= 0 || port > 65535) return { ok: false, reason: "invalid-input" };
	if (remotePort !== undefined && (!Number.isInteger(remotePort) || remotePort <= 0 || remotePort > 65535)) {
		return { ok: false, reason: "invalid-input" };
	}
	return remoteTargets.startWslDaemon({
		targetId,
		distro,
		port,
		remotePort,
		musepiPath,
		stdioBridge,
		env: wslDaemonEnv(),
	});
});

/**
 * `window.musepiShell.listWslDistributions` — the bridge `lib/connection/wsl.ts`
 * has documented since the connection manager landed, and which did not exist,
 * so detection answered `unsupported` forever in a packaged build.
 *
 * The three answers stay distinct: stdout for a successful probe (an empty
 * string is a real "no distributions"), `null` when this host cannot run
 * wsl.exe at all, and a rejection when the command ran and failed.
 */
ipcMain.handle("remote-wsl-distros", async () => {
	if (process.platform !== "win32") return null;
	const result = await remoteTargets.listWslDistros();
	if (!result.ok) {
		if (result.reason === "wsl-not-found") return null;
		throw new Error(result.error);
	}
	return result.output;
});

/** The user's `~/.ssh/config`, expanded in ssh(1)'s order, read-only. */
ipcMain.handle("remote-ssh-config", () => {
	try {
		return { ok: true, documents: readSshConfig(), musepi: readMusepiSshHosts() };
	} catch (err) {
		// Unreadable home directory: the catalog is the MusePi one, not a crash.
		return { ok: false, documents: [], musepi: [], error: err instanceof Error ? err.message : String(err) };
	}
});

/**
 * MusePi's own host catalog — the file the daemon's `remote.hosts` and
 * `remote.hostAdd` read.
 *
 * The path is the daemon's, not a sibling: `getSSHConfigPath("user")` resolves
 * to `<agentDir>/ssh.json`, i.e. `~/.musepi/agent/ssh.json`, and `agentDir`
 * follows `PI_CONFIG_DIR` (which `currentDataRoot()` also honours). Reading the
 * data root's own `ssh.json` instead — as this first did — named a file nothing
 * ever writes, so the two halves would have disagreed about which hosts exist.
 *
 * Read here as well because the connection manager is shown precisely when the
 * daemon is *not* reachable: the ssh-config half of the catalog is a local file
 * too, so both halves stay available while the wizard's RPC does not. Same
 * file, not a second store; a malformed file is an empty list so one bad edit
 * cannot take the form away.
 */
function readMusepiSshHosts() {
	try {
		const file = path.join(currentDataRoot(), "agent", "ssh.json");
		const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
		const hosts = parsed && typeof parsed === "object" ? parsed.hosts : null;
		if (!hosts || typeof hosts !== "object") return [];
		const rows = [];
		for (const [name, raw] of Object.entries(hosts)) {
			if (!name.trim() || !raw || typeof raw !== "object") continue;
			if (typeof raw.host !== "string" || !raw.host) continue;
			const row = { name, host: raw.host };
			if (typeof raw.username === "string" && raw.username) row.username = raw.username;
			if (Number.isInteger(raw.port) && raw.port > 0) row.port = raw.port;
			if (typeof raw.keyPath === "string" && raw.keyPath) row.keyPath = raw.keyPath;
			// `remote.hostAdd` writes this field, so a reader that skipped it made
			// a MusePi-registered bastion-only host dial its destination directly.
			if (typeof raw.proxyJump === "string" && raw.proxyJump) row.proxyJump = raw.proxyJump;
			rows.push(row);
		}
		return rows;
	} catch {
		return [];
	}
}

ipcMain.handle("daemon-restart", async (_event, port) => {
	// Explicit user action (instance menu / boot version gate): replacing the
	// listener IS the request, so reap our own orphans and then kill the
	// listener on the port. This path intentionally keeps the hard kill —
	// `restart` is only reachable when the user or the boot gate asked for a
	// refresh of THIS machine's daemon.
	await reapOrphanedDaemons();
	return restart(Number(port), daemonEnv());
});

/**
 * Relocate the app data root (设置 → 常规 → 数据存储路径).
 * `picked` is the parent folder chosen in the dialog; the actual root is
 * `<picked>/.musepi` (fixed suffix, mirrors the home default so the
 * override always points at a dedicated directory). The daemon is stopped,
 * the current root is copied to the target (logs/ and run/ excluded), the
 * override is persisted, and the daemon is respawned with PI_CONFIG_DIR.
 * Resolves { ok:true, root } or { ok:false, error }.
 */
ipcMain.handle("data-root-apply", async (_event, picked) => {
	try {
		if (typeof picked !== "string" || picked === "") return { ok: false, error: "empty path" };
		const base = path.resolve(picked.trim());
		const target = path.join(base, ".musepi");
		const current = currentDataRoot();
		if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) {
			return { ok: false, error: `folder does not exist: ${base}` };
		}
		if (target === current) return { ok: false, error: `already the data root: ${target}` };
		if (pathIsInside(target, current) || pathIsInside(current, target)) {
			return { ok: false, error: "cannot nest the data root inside itself" };
		}
		if (fs.existsSync(target)) {
			return { ok: false, error: `target already exists: ${target}` };
		}
		const port = probe();
		if (port !== null) await kill(port);
		// Copy the current root (skip ephemeral logs + daemon runtime dir).
		fs.cpSync(current, target, {
			recursive: true,
			filter: src => {
				const baseName = path.basename(src);
				return baseName !== "logs" && baseName !== "run";
			},
		});
		fs.writeFileSync(path.join(app.getPath("userData"), DATA_ROOT_OVERRIDE_FILE), JSON.stringify({ root: target }, null, 2));
		if (port !== null) await start(port, daemonEnv());
		return { ok: true, root: target };
	} catch (err) {
		return { ok: false, error: err instanceof Error ? err.message : String(err) };
	}
});

function pathIsInside(candidate, root) {
	const rel = path.relative(path.resolve(root), path.resolve(candidate));
	return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

// ── IPC: read a local image file as a data URL (markdown ![](/abs/path)
//    parity with bitfun's local-image support). Extension whitelist + size
//    cap stay; the canonical path must also sit inside a workspace, the
//    data root, or a native-dialog pick. Returns { dataUrl } or { error }.

ipcMain.handle("gui-read-file-data-url", async (_event, filePath) => {
	return readFileDataUrl(filePath, {
		configRoot: currentDataRoot(),
		userDataDir: app.getPath("userData"),
	});
});

// ── IPC: full-screen capture for the composer 截屏 flow (kimicode parity:
//  输入框 "+" → 截屏 grabs the primary display, then the annotate board
//  (SketchPad) opens on the shot so the user can mark it up before it lands
//  as an attachment chip). desktopCapturer only runs in the main process. ──

ipcMain.handle("screen-capture", async () => {
	try {
		const { desktopCapturer, screen } = require("electron");
		const primary = screen.getPrimaryDisplay();
		// Physical pixels: logical size × scaleFactor. MUST be integers —
		// Electron's C++ arg conversion rejects floats ("conversion failure"),
		// and fractional scaleFactors (1.25/1.75) otherwise produce
		// 3120.25-style values that wedge the capture.
		const thumbnailSize = {
			width: Math.round(primary.size.width * primary.scaleFactor),
			height: Math.round(primary.size.height * primary.scaleFactor),
		};
		const sources = await desktopCapturer.getSources({
			types: ["screen"],
			thumbnailSize,
		});
		const src = sources.find(s => s.display_id === String(primary.id)) ?? sources[0];
		if (!src || src.thumbnail.isEmpty()) return { error: "no source" };
		return { dataUrl: src.thumbnail.toDataURL() };
	} catch (err) {
		return { error: err instanceof Error ? err.message : String(err) };
	}
});

// ── IPC: open a directory in a specific app (openchamber OpenInApp) ─────

ipcMain.handle("open-with", async (_event, payload) => {
	const data = payload ?? {};
	const app = typeof data.app === "string" ? data.app : "";
	const dirPath = typeof data.path === "string" ? data.path : "";
	if (!dirPath || !path.isAbsolute(dirPath) || dirPath.startsWith("-")) return false;
	if (app.startsWith("-")) return false;
	if (app && process.platform !== "darwin" && (!path.isAbsolute(app) || !fs.existsSync(app))) return false;
	// Isolated Electron verification: exercise the real preload and IPC route
	// without launching an external application. Unset in normal builds.
	if (process.env.MUSEPI_TEST_OPEN_WITH_CAPTURE) {
		fs.appendFileSync(process.env.MUSEPI_TEST_OPEN_WITH_CAPTURE, `${JSON.stringify({ app, path: dirPath })}\n`);
		return true;
	}
	const { execFile } = require("node:child_process");
	try {
		await new Promise((resolve, reject) => {
			if (process.platform === "darwin") {
				// macOS `open` resolves both app display names and .app
				// paths, and the default handler when no app is given.
				execFile("open", app ? ["-a", app, dirPath] : [dirPath], err => (err ? reject(err) : resolve(null)));
			} else if (app) {
				// win32/linux: `app` is an absolute exe/binary path (see
				// open-in-apps discovery) — spawn it with the folder.
				execFile(app, [dirPath], err => (err ? reject(err) : resolve(null)));
			} else if (process.platform === "win32") {
				execFile("explorer.exe", [dirPath], err => (err ? reject(err) : resolve(null)));
			} else {
				execFile("xdg-open", [dirPath], err => (err ? reject(err) : resolve(null)));
			}
		});
		return true;
	} catch {
		return false;
	}
});

// ── IPC: discover apps the folder can be opened with (openchamber
//    OpenInAppButton parity). Per-platform:
//      darwin — scan standard /Applications locations for .app bundles
//               (real icons via app.getFileIcon).
//      win32  — probe common install dirs for editor/terminal EXEs.
//      linux  — probe PATH (`which`) for common file managers/editors.
//    The returned appName is an ABSOLUTE path on every platform (macOS
//    `open -a` accepts both display names and paths), so open-with can
//    spawn it directly. Empty list → the renderer shows its "no apps"
//    empty state (graceful on exotic setups).

const OPEN_IN_APP_MACOS = [
	{ id: "finder", appName: "Finder", file: "Finder.app", roots: ["/System/Library/CoreServices"] },
	{ id: "terminal", appName: "Terminal", file: "Terminal.app", roots: ["/System/Applications", "/Applications"] },
	{ id: "ghostty", appName: "Ghostty", file: "Ghostty.app", roots: ["/Applications", "/System/Applications", "~/Applications"] },
	{ id: "iterm", appName: "iTerm", file: "iTerm.app", roots: ["/Applications"] },
	{ id: "warp", appName: "Warp", file: "Warp.app", roots: ["/Applications"] },
	{ id: "vscode", appName: "Visual Studio Code", file: "Visual Studio Code.app", roots: ["/Applications"] },
	{ id: "cursor", appName: "Cursor", file: "Cursor.app", roots: ["/Applications"] },
	{ id: "zed", appName: "Zed", file: "Zed.app", roots: ["/Applications"] },
	{ id: "sublime", appName: "Sublime Text", file: "Sublime Text.app", roots: ["/Applications"] },
	{ id: "kate", appName: "Kate", file: "Kate.app", roots: ["/Applications", "~/Applications"] },
	{ id: "bbedit", appName: "BBEdit", file: "BBEdit.app", roots: ["/Applications", "~/Applications"] },
	{ id: "intellij", appName: "IntelliJ IDEA", file: "IntelliJ IDEA.app", roots: ["/Applications", "~/Applications"] },
	{ id: "pycharm", appName: "PyCharm", file: "PyCharm.app", roots: ["/Applications", "~/Applications"] },
	{ id: "goland", appName: "GoLand", file: "GoLand.app", roots: ["/Applications", "~/Applications"] },
	{ id: "rider", appName: "Rider", file: "Rider.app", roots: ["/Applications", "~/Applications"] },
	{ id: "clion", appName: "CLion", file: "CLion.app", roots: ["/Applications", "~/Applications"] },
];

const OPEN_IN_APP_WINDOWS = [
	// explorer needs no path — open-with special-cases it.
	{ id: "explorer", appName: "File Explorer", exe: "explorer.exe", absolute: false },
	{ id: "terminal", appName: "Windows Terminal", exe: "wt.exe", absolute: false },
	{ id: "vscode", appName: "Visual Studio Code", exe: path.join(process.env.LOCALAPPDATA ?? "C:\\Users\\", "Programs\\Microsoft VS Code\\Code.exe"), absolute: true },
	{ id: "cursor", appName: "Cursor", exe: path.join(process.env.LOCALAPPDATA ?? "C:\\Users\\", "Programs\\cursor\\Cursor.exe"), absolute: true },
	{ id: "zed", appName: "Zed", exe: path.join(process.env.LOCALAPPDATA ?? "C:\\Users\\", "Programs\\Zed\\zed.exe"), absolute: true },
	{ id: "intellij", appName: "IntelliJ IDEA", exe: path.join(process.env.PROGRAMFILES ?? "C:\\Program Files", "JetBrains\\IntelliJ IDEA\\bin\\idea64.exe"), absolute: true },
	{ id: "pycharm", appName: "PyCharm", exe: path.join(process.env.PROGRAMFILES ?? "C:\\Program Files", "JetBrains\\PyCharm\\bin\\pycharm64.exe"), absolute: true },
	{ id: "notepad", appName: "Notepad", exe: path.join(process.env.WINDIR ?? "C:\\Windows", "notepad.exe"), absolute: true },
];

const OPEN_IN_APP_LINUX_BINS = [
	{ id: "nautilus", appName: "Files (Nautilus)", bin: "nautilus" },
	{ id: "dolphin", appName: "Dolphin", bin: "dolphin" },
	{ id: "gnome-terminal", appName: "GNOME Terminal", bin: "gnome-terminal" },
	{ id: "konsole", appName: "Konsole", bin: "konsole" },
	{ id: "vscode", appName: "Visual Studio Code", bin: "code" },
	{ id: "cursor", appName: "Cursor", bin: "cursor" },
	{ id: "zed", appName: "Zed", bin: "zed" },
	{ id: "kate", appName: "Kate", bin: "kate" },
	{ id: "gedit", appName: "gedit", bin: "gedit" },
];

ipcMain.handle("open-in-apps", async () => {
	if (process.env.MUSEPI_TEST_OPEN_WITH_CAPTURE) {
		return { apps: [{ id: "test-editor", label: "Test Editor", appName: "Test Editor", iconDataUrl: "" }] };
	}
	const home = os.homedir();
	const found = [];
	if (process.platform === "darwin") {
		for (const cand of OPEN_IN_APP_MACOS) {
			let appPath = null;
			for (const root of cand.roots) {
				const p = path.join(root.replace(/^~/, home), cand.file);
				if (fs.existsSync(p)) {
					appPath = p;
					break;
				}
			}
			if (appPath) found.push({ id: cand.id, appName: cand.appName, path: appPath });
		}
	} else if (process.platform === "win32") {
		const { execFileSync } = require("node:child_process");
		for (const cand of OPEN_IN_APP_WINDOWS) {
			if (!cand.absolute) {
				// explorer.exe / wt.exe live on the system PATH — resolve
				// to a real path so app.getFileIcon() below can extract an
				// actual icon (a bare exe name makes getFileIcon fail and
				// the renderer falls back to a letter chip).
				let resolved = cand.exe;
				try {
					const hit = execFileSync("where.exe", [cand.exe], { encoding: "utf8", windowsHide: true }).split(/\r?\n/)[0].trim();
					if (hit) resolved = hit;
				} catch {
					// not on PATH — open-with will still fail later; keep bare name
				}
				found.push({ id: cand.id, appName: cand.appName, path: resolved });
				continue;
			}
			if (fs.existsSync(cand.exe)) found.push({ id: cand.id, appName: cand.appName, path: cand.exe });
		}
	} else {
		const { execFileSync } = require("node:child_process");
		for (const cand of OPEN_IN_APP_LINUX_BINS) {
			try {
				// Resolve to an absolute path once (open-with spawns it
				// directly — avoids any PATH lookup ambiguity).
				const bin = execFileSync("which", [cand.bin], { encoding: "utf8" }).trim();
				if (bin) found.push({ id: cand.id, appName: cand.appName, path: bin });
			} catch {
				// not installed — skip
			}
		}
	}
	const apps = [];
	for (const cand of found) {
		let iconDataUrl = "";
		try {
			iconDataUrl = (await app.getFileIcon(cand.path, { size: "small" })).toDataURL();
		} catch {
			// icon unavailable — renderer falls back to a letter chip
		}
		apps.push({ id: cand.id, label: cand.appName, appName: cand.path, iconDataUrl });
	}
	return { apps };
});

// ── IPC: open a URL in the default browser (project-actions preview) ────

ipcMain.handle("open-external", async (_event, url) => {
	// https/http 外网 + macOS 系统设置深链(权限面板授权跳转)。
	if (typeof url !== "string" || !(isExternalHttpUrl(url) || /^x-apple\.systempreferences:/i.test(url))) return false;
	try {
		await shell.openExternal(url);
		return true;
	} catch {
		return false;
	}
});

// ── IPC: reveal a directory in the OS file manager (预设设置"打开目录"等)。
// 路径来自 daemon 报告(modeDir/project 等),非任意输入。
ipcMain.handle("shell-open-path", async (_event, dirPath) => {
	if (typeof dirPath !== "string" || dirPath === "" || !path.isAbsolute(dirPath)) {
		return { ok: false, error: "invalid path" };
	}
	try {
		const error = await shell.openPath(path.normalize(dirPath));
		return error ? { ok: false, error } : { ok: true };
	} catch (err) {
		return { ok: false, error: err instanceof Error ? err.message : String(err) };
	}
});

// ── IPC: clipboard (openchamber copy-path) ─────────────────────────────

ipcMain.handle("clipboard-write", (_event, text) => {
	clipboard.writeText(String(text ?? ""));
	return true;
});

// ── IPC: mini chat window (openchamber picture-in-picture) ─────────────

let miniWindow = null;

/** Open (or focus) the picture-in-picture mini chat window — shared by the
 *  header button and the tray's 迷你对话 entry. */
function openMiniChatWindow(sessionId) {
	if (miniWindow && !miniWindow.isDestroyed()) {
		// Already open — a session deep-link reloads the page with the new
		// target (the renderer opens it once connected); otherwise just focus.
		if (sessionId) {
			const devServer = DEV && process.env.MUSEPI_GUI_DEV === "1" ? "http://127.0.0.1:5173/" : null;
			if (devServer) void miniWindow.loadURL(`${devServer}?mini=1&session=${encodeURIComponent(sessionId)}`);
			else void miniWindow.loadFile(DIST_DIR + "/index.html", { query: { mini: "1", session: sessionId } });
		}
		miniWindow.focus();
		return true;
	}
	miniWindow = new BrowserWindow({
		width: 520,
		height: 640,
		resizable: true,
		titleBarStyle: "hidden",
		trafficLightPosition: { x: 16, y: 17 },
		// Mini chat is the second taskbar-visible window, so it carries the
		// same brand icon as the main window.
		icon: ICON_PATH,
		// Windows/Linux: titleBarStyle "hidden" draws no window controls on
		// its own (traffic lights are macOS-only) — the same problem as the
		// main window. titleBarOverlay puts native min/max/close at the
		// top-right; transparent color lets the page's glass show through,
		// height matches the .gui-mini-drag strip (28px). Ignored on macOS
		// (traffic lights) and on Linux distros that keep the system bar.
		...(process.platform === "win32" || process.platform === "linux"
			? {
					titleBarOverlay: resolveTitleBarOverlay(
						nativeTheme.shouldUseDarkColors ? "dark" : "light",
						null,
						MINI_TITLEBAR_HEIGHT,
					),
				}
			: {}),
		// Native window glass, same as the main window: transparent
		// background + under-window vibrancy, otherwise the rounded chat
		// container corners paint black against an opaque background.
		backgroundColor: "#00000000",
		vibrancy: "under-window",
		webPreferences: {
			preload: path.resolve(__dirname, "preload.cjs"),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
		},
	});
	applyTaskbarIdentity(miniWindow);
	titleBarHeights.set(miniWindow, MINI_TITLEBAR_HEIGHT);
	const devServer = DEV && process.env.MUSEPI_GUI_DEV === "1" ? "http://127.0.0.1:5173/" : null;
	if (devServer)
		void miniWindow.loadURL(`${devServer}?mini=1${sessionId ? `&session=${encodeURIComponent(sessionId)}` : ""}`);
	else
		void miniWindow.loadFile(DIST_DIR + "/index.html", {
			query: sessionId ? { mini: "1", session: sessionId } : { mini: "1" },
		});
	miniWindow.on("closed", () => {
		miniWindow = null;
	});
	return true;
}

ipcMain.handle("mini-chat-open", (_event, sessionId) => openMiniChatWindow(sessionId));

// ── IPC: native directory picker (ZCode "打开文件夹" project add) ─────────

ipcMain.handle("dialog-open-directory", async () => {
	const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
	if (!win) return null;
	const result = await dialog.showOpenDialog(win, {
		properties: ["openDirectory", "createDirectory"],
		message: "选择项目文件夹",
	});
	const picked = result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
	if (picked) rememberPickedPath(picked);
	return picked;
});

// Multi-folder variant for a bot's workspaces: one dialog can pick several
// existing folders; returns absolute paths in picked order, [] on cancel.
ipcMain.handle("dialog-open-directories", async () => {
	const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
	if (!win) return [];
	const result = await dialog.showOpenDialog(win, {
		properties: ["openDirectory", "multiSelections", "createDirectory"],
		message: "选择工作目录（可多选）",
	});
	if (result.canceled) return [];
	const picked = result.filePaths.filter(filePath => typeof filePath === "string" && path.isAbsolute(filePath));
	for (const filePath of picked) rememberPickedPath(filePath);
	return picked;
});

// A general file picker for the renderer (bot import today).
//
// `managed-browser:pick-upload-files` cannot serve this: it refuses unless a
// browser upload card is already waiting for an answer, which is the browser's
// own handshake. A page that wants a file for its OWN purpose passes the
// filters it needs and gets absolute paths, or an empty list when dismissed.
ipcMain.handle("dialog-open-files", async (_event, input) => {
	const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
	if (!win) return [];
	const spec = input && typeof input === "object" ? input : {};
	const accept = Array.isArray(spec.accept) ? spec.accept.filter(name => typeof name === "string") : [];
	const multiple = spec.multiple === true;
	const result = await dialog.showOpenDialog(win, {
		properties: multiple ? ["openFile", "multiSelections"] : ["openFile"],
		...(accept.length > 0 ? { filters: [{ name: "Files", extensions: accept }] } : {}),
	});
	if (result.canceled) return [];
	const picked = result.filePaths.filter(filePath => path.isAbsolute(filePath));
	for (const filePath of picked) rememberPickedPath(filePath);
	return picked;
});

// The mirror of `dialog-open-files`: save text the renderer produced.
//
// A bot's import had no counterpart, so a bot could be brought in and never
// taken out — the asymmetry that makes an import feel half-built. The text is
// written by the main process because the renderer has no filesystem, and the
// save path comes from the OS dialog so nothing is written without the person
// choosing where.
ipcMain.handle("dialog-save-text", async (_event, input) => {
	const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
	if (!win) return { ok: false };
	const spec = input && typeof input === "object" ? input : {};
	if (typeof spec.text !== "string" || typeof spec.defaultName !== "string") return { ok: false };
	const accept = Array.isArray(spec.accept) ? spec.accept.filter(name => typeof name === "string") : [];
	const result = await dialog.showSaveDialog(win, {
		defaultPath: spec.defaultName,
		...(accept.length > 0 ? { filters: [{ name: "Files", extensions: accept }] } : {}),
	});
	if (result.canceled || !result.filePath) return { ok: false };
	try {
		fs.writeFileSync(result.filePath, spec.text, "utf8");
		return { ok: true, path: result.filePath };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
});

// ── Startup ───────────────────────────────────────────────────────────────

app.whenReady().then(async () => {
	// Development runs from the stock Electron.app bundle, so the Dock shows
	// the default Atom icon — override it at runtime with our own (packaged
	// builds get the icon from the bundle instead).
	if (process.platform === "darwin" && DEV) {
		try {
			app.dock.setIcon(ICON_DOCK_PATH);
		} catch {
			// Dock icon override is cosmetic; ignore failures.
		}
	}
	markStartup("app.ready");
	// Installed-app launchers and independent app windows: register the IPC
	// surface before the main renderer loads so its first calls resolve.
	appInstaller = createDesktopAppInstaller({
		app,
		shell,
		platform: process.platform,
		env: process.env,
		log: msg => console.log(msg),
	});
	appWindowManager = createAppWindowManager({
		BrowserWindow,
		distDir: DIST_DIR,
		preloadPath: path.join(__dirname, "preload.cjs"),
		shell,
		devServer: DEV && process.env.MUSEPI_GUI_DEV === "1" ? "http://127.0.0.1:5173/" : null,
		path,
		icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
		onWindowCreated: applyTaskbarIdentity,
		log: msg => console.log(msg),
	});
	registerAppInstallIpc({
		ipcMain,
		installer: appInstaller,
		windows: appWindowManager,
		log: msg => console.log(msg),
	});
	// Warm the daemon while the window loads. On a cold start the daemon spawn
	// is the long pole (Electron + renderer boot finish long before it binds),
	// so starting it here runs that wait in parallel. `start()` adopts a live
	// listener, joins a start already in flight, and never kills a foreign
	// daemon; the renderer's later `daemon-start` joins this same promise.
	void (async () => {
		await reapOrphanedDaemons().catch(() => {});
		await start(PREWARM_DAEMON_PORT, daemonEnv());
	})().catch(() => {});
	// The dist/ build is regenerated frequently in dev — never serve stale
	// file:// resources (the old Tauri webview cached them and confused us).
	// DEV-ONLY: a packaged launch has immutable content-hashed asset names,
	// so wiping the cache there cost every launch a full re-download for
	// nothing, and it delayed the first navigation behind an I/O wait.
	if (DEV) await session.defaultSession.clearCache();
	await createWindow();
	markStartup("window.created");
	// Managed in-app browser (right-pane tool): the renderer mounts the
	// `<webview>` peers; main holds the partition policy and the loopback CDP
	// bridge the browser tool attaches to (browser.gui). The controller needs
	// the main window as its owner. Async: the CDP server binds with a
	// port-retry (managed-browser.cjs) — fire and forget, the renderer learns
	// the bound port from pushed state.
	void managedBrowser.start(mainWindow);
	// Menu-bar tray: session quick-switcher (openchamber parity). Lives
	// past window close on macOS, so create it once at boot.
	ensureTray();
	// Global dictation lives behind the schema switch; it reuses the tray
	// socket for settings/transcription and never focuses a window.
	const spatialContinuity = createSpatialContinuity({
		BrowserWindow,
		ipcMain,
		screen,
		getMainWindow: () => mainWindow,
	});
	spatialContinuity.start();
	app.once("before-quit", () => spatialContinuity.stop());
	pointChat = createPointChatController({
		app,
		BrowserWindow,
		desktopCapturer: require("electron").desktopCapturer,
		globalShortcut,
		screen,
		win32Native,
		distDir: DIST_DIR,
		preloadPath: path.join(__dirname, "preload.cjs"),
		getMainWindow: () => mainWindow,
		getExcludedWindows: () => [petWindow, bubblesWindow].filter(Boolean),
		log: message => console.log(`[point-chat] ${message}`),
	});
	pointChat.init();
	app.once("before-quit", () => pointChat?.dispose());
	const globalDictation = new GlobalDictation({
		app,
		BrowserWindow,
		globalShortcut,
		screen,
		clipboard,
		shell,
		path,
		distDir: DIST_DIR,
		preloadPath: path.join(__dirname, "preload.cjs"),
		request: (method, params, timeoutMs) => trayRequest(method, params, timeoutMs),
		subscribe: cb => onTrayEvent(cb),
		ensureDaemon: () => ensureDaemonSocket(),
		onHandoff: win => spatialContinuity.emitHandoffFromWindow(win, "dictation"),
		log: message => trayLog(`[dictation] ${message}`),
	});
	void globalDictation.start();
	// Warm the tray menu window at boot (hidden): loadFile is async, so a
	// lazy first-open would show a blank rectangle while tray-menu.html
	// loads — the "delayed menu" on Windows. Pre-created + hidden, the
	// first click reveals an already-rendered menu.
	createTrayMenuWindow();

	// Dev hot-reload: `bun run dev:reload` rebuilds dist/ and touches
	// .dev-reload-trigger (deliberately outside dist/ — the build's
	// `rm -rf dist` would otherwise delete the watched directory and
	// invalidate the fs.watch handle). Every window reloads in place, so
	// renderer edits land without relaunching Electron or losing
	// main-process state. Production builds skip the watcher entirely.
	if (DEV) {
		const trigger = path.join(__dirname, "..", ".dev-reload-trigger");
		try {
			fs.watch(path.join(__dirname, ".."), () => {
				if (!fs.existsSync(trigger)) return;
				fs.rmSync(trigger, { force: true });
				for (const win of BrowserWindow.getAllWindows()) win.webContents.reload();
			});
		} catch {
			// Trigger file unreadable on first run; hot-reload just won't fire.
		}
	}

	// Restore pinned desktop widgets (independent windows; recreate after
	// the main window so launch ordering is stable).
	restorePinWindows();

	app.on("activate", () => {
		// Glow overlays are transparent chrome, not app windows — they
		// must not count toward "a window is open" on re-activate.
		const real = BrowserWindow.getAllWindows().filter(w => !glowWindows.includes(w));
		if (real.length === 0) void createWindow();
	});
});


app.on("window-all-closed", () => {
	if (process.platform !== "darwin") app.quit();
});
