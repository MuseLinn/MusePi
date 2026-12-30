/**
 * Windows taskbar/window icon and AppUserModelID helpers.
 *
 * Passing a 1024x1024 PNG to `BrowserWindow({ icon })` on Windows produces
 * `WM_GETICON` handles that exceed the shell's 256px ceiling, causing Windows
 * 11 to fall back to the executable class icon (Electron's default atom in
 * dev). Using multi-frame `build/icon.ico` gives DPI-matched `ICON_BIG` and
 * `ICON_SMALL` handles. Setting `win.setAppDetails(...)` with a real disk
 * path (unpacked from `app.asar` when packaged) binds the window's shell
 * identity and relaunch icon to `com.musepi.gui`.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const APP_USER_MODEL_ID = "com.musepi.gui";
const APP_DISPLAY_NAME = "MusePi";

/**
 * Resolve the `BrowserWindow` icon path for the active platform.
 * Windows uses multi-frame `build/icon.ico`; macOS and Linux use `build/icon.png`.
 */
function resolveWindowIconPath({ baseDir, platform = process.platform, existsSync = fs.existsSync }) {
	const pngPath = path.resolve(baseDir, "build", "icon.png");
	if (platform === "win32") {
		const icoPath = path.resolve(baseDir, "build", "icon.ico");
		if (existsSync(icoPath)) return icoPath;
	}
	return pngPath;
}

/**
 * Resolve a real filesystem icon path readable by `explorer.exe` for
 * `win.setAppDetails({ appIconPath })`. Maps `app.asar` paths to
 * `app.asar.unpacked`; falls back to `execPath` when packaged if unpacked
 * assets are absent.
 */
function resolveWindowsShellIconPath({
	iconPath,
	isPackaged = false,
	execPath = process.execPath,
	existsSync = fs.existsSync,
}) {
	if (typeof iconPath === "string" && iconPath.length > 0) {
		const candidate = iconPath.replace(/([\\/])app\.asar(?=[\\/])/i, "$1app.asar.unpacked");
		const insideAsar = /(?:^|[\\/])app\.asar(?:[\\/]|$)/i.test(candidate);
		if (!insideAsar && existsSync(candidate)) {
			return candidate;
		}
	}
	if (isPackaged && typeof execPath === "string" && execPath.length > 0) {
		return execPath;
	}
	return undefined;
}

/**
 * Bind Windows taskbar identity and relaunch icon metadata to a taskbar-visible
 * `BrowserWindow`. Safe no-op on non-Windows platforms and destroyed windows.
 */
function applyWindowsTaskbarIdentity(
	win,
	{
		iconPath,
		isPackaged = false,
		execPath = process.execPath,
		appId = APP_USER_MODEL_ID,
		displayName = APP_DISPLAY_NAME,
		platform = process.platform,
		existsSync = fs.existsSync,
	} = {},
) {
	if (platform !== "win32" || !win || typeof win.setAppDetails !== "function" || win.isDestroyed?.()) {
		return false;
	}
	const appIconPath = resolveWindowsShellIconPath({ iconPath, isPackaged, execPath, existsSync });
	try {
		win.setAppDetails({
			appId,
			...(appIconPath ? { appIconPath, appIconIndex: 0 } : {}),
			relaunchDisplayName: displayName,
		});
		return true;
	} catch {
		return false;
	}
}

module.exports = {
	APP_DISPLAY_NAME,
	APP_USER_MODEL_ID,
	applyWindowsTaskbarIdentity,
	resolveWindowIconPath,
	resolveWindowsShellIconPath,
};
