"use strict";

/**
 * Main-process controller for GrokBot-style "Point and Chat" (Alt+Space / pet click).
 *
 * Pure geometry and preset validation helpers are exported directly so unit
 * tests exercise them without Electron. The controller reuses one hidden
 * transparent fullscreen BrowserWindow for snappy reopening, snapshots the
 * active display before showing the overlay, enumerates visible OS windows via
 * win32Native (Z-ordered), crops selected windows/regions on demand, and
 * forwards the composed message straight into the main window's `pet:command`
 * channel.
 */
const fs = require("node:fs");
const path = require("node:path");

const POINT_SHORTCUT_PRESETS = Object.freeze(["Alt+Space", "Control+Alt+Space", "Alt+Shift+Space"]);
const DEFAULT_POINT_SHORTCUT = "Alt+Space";
const MAX_CROP_WIDTH_PX = 1440;
const JPEG_QUALITY = 88;
const MAX_ATTACHMENTS = 4;

function isPointShortcutPreset(value) {
	return typeof value === "string" && POINT_SHORTCUT_PRESETS.includes(value);
}

function normalizePointShortcutConfig(raw) {
	const enabled = typeof raw?.enabled === "boolean" ? raw.enabled : true;
	const accelerator = isPointShortcutPreset(raw?.accelerator) ? raw.accelerator : DEFAULT_POINT_SHORTCUT;
	return { enabled, accelerator };
}

/** Hit-test Z-ordered (topmost first) window rects at a display-local point. */
function hitTestPointWindow(windows, x, y) {
	if (!Array.isArray(windows) || !Number.isFinite(x) || !Number.isFinite(y)) return null;
	for (const win of windows) {
		const r = win?.rect;
		if (!r) continue;
		if (x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) {
			return win;
		}
	}
	return null;
}

/** Intersect an absolute DIP rect with displayBounds and translate to local DIP coordinates. */
function clipWindowToDisplayLocal(rect, displayBounds) {
	if (!rect || !displayBounds) return null;
	const left = Math.max(rect.x, displayBounds.x);
	const top = Math.max(rect.y, displayBounds.y);
	const right = Math.min(rect.x + rect.width, displayBounds.x + displayBounds.width);
	const bottom = Math.min(rect.y + rect.height, displayBounds.y + displayBounds.height);
	const width = Math.round(right - left);
	const height = Math.round(bottom - top);
	if (width < 24 || height < 24) return null;
	return {
		x: Math.round(left - displayBounds.x),
		y: Math.round(top - displayBounds.y),
		width,
		height,
	};
}

/** Convert a display-local DIP selection rect into clamped physical snapshot pixels. */
function computeCropPhysicalRect(localRect, displaySize, snapshotSize) {
	if (!localRect || !displaySize || !snapshotSize) return null;
	if (!(displaySize.width > 0) || !(displaySize.height > 0)) return null;
	if (!(snapshotSize.width > 0) || !(snapshotSize.height > 0)) return null;
	const sx = snapshotSize.width / displaySize.width;
	const sy = snapshotSize.height / displaySize.height;
	const x = Math.max(0, Math.min(snapshotSize.width - 1, Math.floor(localRect.x * sx)));
	const y = Math.max(0, Math.min(snapshotSize.height - 1, Math.floor(localRect.y * sy)));
	const right = Math.max(x + 1, Math.min(snapshotSize.width, Math.ceil((localRect.x + localRect.width) * sx)));
	const bottom = Math.max(y + 1, Math.min(snapshotSize.height, Math.ceil((localRect.y + localRect.height) * sy)));
	return { x, y, width: right - x, height: bottom - y };
}

/** Clamp a floating command pill rect inside display-local workArea bounds. */
function clampPointPillAnchor(pos, pillSize, workAreaLocal, margin = 12) {
	const maxX = Math.max(workAreaLocal.x + margin, workAreaLocal.x + workAreaLocal.width - pillSize.width - margin);
	const maxY = Math.max(workAreaLocal.y + margin, workAreaLocal.y + workAreaLocal.height - pillSize.height - margin);
	return {
		x: Math.round(Math.min(Math.max(pos.x, workAreaLocal.x + margin), maxX)),
		y: Math.round(Math.min(Math.max(pos.y, workAreaLocal.y + margin), maxY)),
	};
}

function createPointChatController(deps) {
	const {
		app,
		BrowserWindow,
		desktopCapturer,
		globalShortcut,
		screen,
		win32Native,
		distDir,
		preloadPath,
		getMainWindow,
		getExcludedWindows = () => [],
		log = () => {},
	} = deps;

	const prefsFile = () => path.join(app.getPath("userData"), "point-chat-prefs.json");
	let config = { enabled: true, accelerator: DEFAULT_POINT_SHORTCUT };
	let registeredAccelerator = null;
	let conflict = false;

	let pointWindow = null;
	let pointWindowLoaded = false;
	let pointOpen = false;
	let openSeq = 0;
	let cropSeq = 0;
	let snapshot = null; // { image, displayBounds, displaySize, snapshotSize }
	let syncedState = {
		bots: [],
		activeBotId: null,
		theme: "dark",
		accent: null,
		locale: "zh-CN",
	};

	function loadConfig() {
		try {
			const raw = JSON.parse(fs.readFileSync(prefsFile(), "utf8"));
			config = normalizePointShortcutConfig(raw);
		} catch {
			config = { enabled: true, accelerator: DEFAULT_POINT_SHORTCUT };
		}
		return config;
	}

	function saveConfig() {
		try {
			fs.mkdirSync(path.dirname(prefsFile()), { recursive: true });
			fs.writeFileSync(prefsFile(), JSON.stringify(config, null, 2));
		} catch (err) {
			log(`point-chat saveConfig failed: ${err && err.message}`);
		}
	}

	function unregisterShortcut() {
		if (!registeredAccelerator) return;
		try {
			globalShortcut.unregister(registeredAccelerator);
		} catch {
			/* ignore */
		}
		registeredAccelerator = null;
	}

	function syncShortcut() {
		unregisterShortcut();
		conflict = false;
		if (!config.enabled) return getShortcutState();
		try {
			const ok = globalShortcut.register(config.accelerator, () => {
				void toggle("shortcut");
			});
			if (ok) {
				registeredAccelerator = config.accelerator;
			} else {
				conflict = true;
				log(`point-chat shortcut conflict: ${config.accelerator}`);
			}
		} catch (err) {
			conflict = true;
			log(`point-chat shortcut register failed: ${err && err.message}`);
		}
		return getShortcutState();
	}

	function getShortcutState() {
		return {
			enabled: config.enabled,
			accelerator: config.accelerator,
			presets: [...POINT_SHORTCUT_PRESETS],
			registered: registeredAccelerator !== null,
			conflict,
		};
	}

	function setShortcutConfig(patch) {
		const next = normalizePointShortcutConfig({ ...config, ...(patch && typeof patch === "object" ? patch : {}) });
		config = next;
		saveConfig();
		return syncShortcut();
	}

	function updateSyncedState(patch) {
		if (!patch || typeof patch !== "object") return;
		if (Array.isArray(patch.bots)) {
			syncedState.bots = patch.bots
				.filter(b => b && typeof b.id === "string" && typeof b.name === "string")
				.slice(0, 40)
				.map(b => ({
					id: b.id,
					name: b.name,
					...(typeof b.avatar === "string" && b.avatar ? { avatar: b.avatar } : {}),
					...(typeof b.color === "string" && b.color ? { color: b.color } : {}),
					...(typeof b.photoSrc === "string" && b.photoSrc ? { photoSrc: b.photoSrc } : {}),
				}));
		}
		if ("activeBotId" in patch) {
			syncedState.activeBotId = typeof patch.activeBotId === "string" ? patch.activeBotId : null;
		} else if (patch.bot && typeof patch.bot.id === "string") {
			syncedState.activeBotId = patch.bot.id;
		}
		if (patch.theme === "light" || patch.theme === "dark") {
			syncedState.theme = patch.theme;
		}
		if (typeof patch.accent === "string" && patch.accent.trim()) {
			syncedState.accent = patch.accent.trim();
		}
		if (typeof patch.locale === "string" && patch.locale.trim()) {
			syncedState.locale = patch.locale.trim();
		}
		if (pointWindow && !pointWindow.isDestroyed() && pointWindowLoaded) {
			pointWindow.webContents.send("point:state-update", {
				bots: syncedState.bots,
				activeBotId: syncedState.activeBotId,
				theme: syncedState.theme,
				accent: syncedState.accent,
				locale: syncedState.locale,
			});
		}
	}

	function ensureWindow(bounds) {
		if (pointWindow && !pointWindow.isDestroyed()) return pointWindow;
		pointWindowLoaded = false;
		const win = new BrowserWindow({
			x: bounds.x,
			y: bounds.y,
			width: bounds.width,
			height: bounds.height,
			title: "MusePi Point and Chat",
			frame: false,
			transparent: true,
			backgroundColor: "#00000000",
			alwaysOnTop: true,
			skipTaskbar: true,
			resizable: false,
			movable: false,
			minimizable: false,
			maximizable: false,
			fullscreenable: false,
			hasShadow: false,
			show: false,
			webPreferences: {
				preload: preloadPath,
				contextIsolation: true,
				nodeIntegration: false,
				sandbox: true,
				backgroundThrottling: false,
			},
		});
		win.setAlwaysOnTop(true, "screen-saver");
		if (process.platform === "darwin" && typeof win.setVisibleOnAllWorkspaces === "function") {
			win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
		}
		win.webContents.on("did-finish-load", () => {
			if (pointWindow !== win) return;
			pointWindowLoaded = true;
		});
		win.on("closed", () => {
			if (pointWindow === win) {
				pointWindow = null;
				pointWindowLoaded = false;
				pointOpen = false;
				snapshot = null;
			}
		});
		win.loadFile(path.join(distDir, "point.html"));
		pointWindow = win;
		return win;
	}

	async function waitForLoad(win) {
		if (pointWindowLoaded) return;
		await new Promise(resolve => {
			const done = () => {
				clearTimeout(timer);
				resolve();
			};
			const timer = setTimeout(done, 1500);
			win.webContents.once("did-finish-load", done);
		});
	}

	function enumerateLocalWindows(display) {
		if (!win32Native || typeof win32Native.listVisibleWindows !== "function") return [];
		const excludeHwnds = [];
		if (typeof win32Native.hwndKeyForWindow === "function") {
			for (const w of [pointWindow, ...getExcludedWindows()]) {
				const key = win32Native.hwndKeyForWindow(w);
				if (key) excludeHwnds.push(key);
			}
		}
		const raw = win32Native.listVisibleWindows(excludeHwnds);
		const out = [];
		for (const item of raw) {
			let dipRect = item.rect;
			if (process.platform === "win32" && typeof screen.screenToDipRect === "function") {
				try {
					dipRect = screen.screenToDipRect(null, item.rect);
				} catch {
					dipRect = item.rect;
				}
			}
			const localRect = clipWindowToDisplayLocal(dipRect, display.bounds);
			if (!localRect) continue;
			out.push({
				id: item.hwnd,
				title: item.title,
				className: item.className,
				pid: item.pid,
				rect: localRect,
			});
		}
		return out;
	}

	async function captureDisplay(display) {
		const scale = Number.isFinite(display.scaleFactor) && display.scaleFactor > 0 ? display.scaleFactor : 1;
		const thumbnailSize = {
			width: Math.max(1, Math.round(display.size.width * scale)),
			height: Math.max(1, Math.round(display.size.height * scale)),
		};
		try {
			const sources = await desktopCapturer.getSources({
				types: ["screen"],
				thumbnailSize,
			});
			const src = sources.find(s => s.display_id === String(display.id)) ?? sources[0];
			if (!src || src.thumbnail.isEmpty()) return null;
			const size = src.thumbnail.getSize();
			return {
				image: src.thumbnail,
				displayBounds: display.bounds,
				displaySize: { width: display.bounds.width, height: display.bounds.height },
				snapshotSize: size,
			};
		} catch (err) {
			log(`point-chat captureDisplay failed: ${err && err.message}`);
			return null;
		}
	}

	async function open(source = "shortcut") {
		const seq = ++openSeq;
		const cursor = screen.getCursorScreenPoint();
		const display = screen.getDisplayNearestPoint(cursor);
		// Ensure overlay is hidden while capturing so it never captures itself.
		if (pointWindow && !pointWindow.isDestroyed() && pointWindow.isVisible()) {
			pointWindow.hide();
		}
		const [captured] = await Promise.all([captureDisplay(display)]);
		if (seq !== openSeq) return { ok: false, stale: true };
		snapshot = captured;
		const windows = enumerateLocalWindows(display);
		const win = ensureWindow(display.bounds);
		win.setBounds(display.bounds);
		await waitForLoad(win);
		if (seq !== openSeq || win.isDestroyed()) return { ok: false, stale: true };
		const workAreaLocal = {
			x: display.workArea.x - display.bounds.x,
			y: display.workArea.y - display.bounds.y,
			width: display.workArea.width,
			height: display.workArea.height,
		};
		const cursorLocal = {
			x: Math.round(cursor.x - display.bounds.x),
			y: Math.round(cursor.y - display.bounds.y),
		};
		pointOpen = true;
		win.webContents.send("point:open", {
			source,
			displayBounds: display.bounds,
			workAreaLocal,
			cursorLocal,
			windows,
			hasSnapshot: Boolean(snapshot),
			bots: syncedState.bots,
			activeBotId: syncedState.activeBotId,
			theme: syncedState.theme,
			accent: syncedState.accent,
			locale: syncedState.locale,
		});
		win.setAlwaysOnTop(true, "screen-saver");
		win.show();
		win.focus();
		return { ok: true, windows: windows.length };
	}

	function close() {
		openSeq++;
		pointOpen = false;
		snapshot = null;
		if (pointWindow && !pointWindow.isDestroyed()) {
			if (pointWindowLoaded) pointWindow.webContents.send("point:reset");
			if (pointWindow.isVisible()) pointWindow.hide();
		}
		return { ok: true };
	}

	async function toggle(source = "shortcut") {
		if (pointOpen && pointWindow && !pointWindow.isDestroyed() && pointWindow.isVisible()) {
			return close();
		}
		return open(source);
	}

	function cropSelection(req) {
		if (!snapshot || !req || typeof req !== "object" || !req.rect) {
			return { ok: false, error: "no-snapshot" };
		}
		const cropRect = computeCropPhysicalRect(req.rect, snapshot.displaySize, snapshot.snapshotSize);
		if (!cropRect) return { ok: false, error: "invalid-rect" };
		try {
			let img = snapshot.image.crop(cropRect);
			const sz = img.getSize();
			if (sz.width > MAX_CROP_WIDTH_PX) {
				img = img.resize({ width: MAX_CROP_WIDTH_PX, quality: "good" });
			}
			const jpeg = img.toJPEG(JPEG_QUALITY);
			const dataUrl = `data:image/jpeg;base64,${jpeg.toString("base64")}`;
			const outSize = img.getSize();
			return {
				ok: true,
				id: `pt-${++cropSeq}`,
				kind: req.kind === "region" ? "region" : "window",
				title: typeof req.title === "string" ? req.title : "",
				className: typeof req.className === "string" ? req.className : "",
				rect: req.rect,
				width: outSize.width,
				height: outSize.height,
				mimeType: "image/jpeg",
				dataUrl,
			};
		} catch (err) {
			return { ok: false, error: err && err.message ? err.message : String(err) };
		}
	}

	function send(payload) {
		const text = typeof payload?.text === "string" ? payload.text.trim() : "";
		const botId = typeof payload?.botId === "string" && payload.botId ? payload.botId : null;
		const openInApp = payload?.openInApp === true;
		const targets = Array.isArray(payload?.targets)
			? payload.targets
					.filter(t => t && (t.kind === "window" || t.kind === "region"))
					.slice(0, MAX_ATTACHMENTS)
					.map(t => ({
						kind: t.kind,
						title: typeof t.title === "string" ? t.title.slice(0, 120) : "",
						width: Number.isFinite(t.width) ? Math.round(t.width) : 0,
						height: Number.isFinite(t.height) ? Math.round(t.height) : 0,
					}))
			: [];
		const images = Array.isArray(payload?.images)
			? payload.images
					.filter(
						img =>
							img &&
							typeof img.data === "string" &&
							img.data.length > 0 &&
							typeof img.mimeType === "string" &&
							img.mimeType.startsWith("image/"),
					)
					.slice(0, MAX_ATTACHMENTS)
					.map(img => ({ type: "image", data: img.data, mimeType: img.mimeType }))
			: [];
		if (!text && images.length === 0) {
			close();
			return { ok: false, error: "empty" };
		}
		close();
		const mainWin = getMainWindow();
		if (!mainWin || mainWin.isDestroyed()) return { ok: false, error: "no-main-window" };
		mainWin.webContents.send("pet:command", {
			type: "point-send",
			botId,
			text,
			images,
			targets,
			openInApp,
		});
		if (openInApp) {
			if (mainWin.isMinimized()) mainWin.restore();
			mainWin.show();
			mainWin.focus();
		}
		return { ok: true };
	}

	function init() {
		loadConfig();
		return syncShortcut();
	}

	function dispose() {
		unregisterShortcut();
		snapshot = null;
		if (pointWindow && !pointWindow.isDestroyed()) {
			pointWindow.destroy();
			pointWindow = null;
		}
	}

	return {
		init,
		dispose,
		open,
		close,
		toggle,
		cropSelection,
		send,
		updateSyncedState,
		getShortcutState,
		setShortcutConfig,
		isOpen: () => pointOpen,
		getWindow: () => pointWindow,
	};
}

module.exports = {
	POINT_SHORTCUT_PRESETS,
	DEFAULT_POINT_SHORTCUT,
	isPointShortcutPreset,
	normalizePointShortcutConfig,
	hitTestPointWindow,
	clipWindowToDisplayLocal,
	computeCropPhysicalRect,
	clampPointPillAnchor,
	createPointChatController,
};
