/**
 * Main-process wiring for app-install IPC: the real Electron folders/shell
 * fed into the pure installer, plus the app-window IPC handlers.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { createAppInstaller } = require("./installer.cjs");
const { validAppId } = require("../app-link.cjs");

function safePath(app, name) {
	try {
		return app.getPath(name);
	} catch {
		return null;
	}
}

function hostBundleId(platform) {
	if (platform !== "darwin") return undefined;
	try {
		const plist = fs.readFileSync(path.resolve(process.execPath, "..", "..", "Info.plist"), "utf8");
		return /<key>CFBundleIdentifier<\/key>\s*<string>([A-Za-z0-9.-]+)<\/string>/.exec(plist)?.[1];
	} catch {
		return undefined;
	}
}

function createDesktopAppInstaller({ app, shell, env = process.env, platform = process.platform, log = () => {}, executable, defaultApp, appPath } = {}) {
	const userData = app?.getPath?.("userData");
	const home = app?.getPath?.("home");
	const executablePath = executable ?? (platform === "linux" ? env.APPIMAGE || process.execPath : process.execPath);
	const isDefaultApp = defaultApp ?? Boolean(process.defaultApp && process.argv?.[1]);
	const devAppPath = appPath ?? (isDefaultApp && process.argv?.[1] ? path.resolve(process.argv[1]) : null);
	const dataHome = env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : null;
	const installer = createAppInstaller({
		platform,
		path,
		home,
		userData,
		appData: platform === "win32" ? safePath(app, "appData") : null,
		desktop: platform === "linux" ? null : safePath(app, "desktop"),
		dataHome,
		executable: executablePath,
		defaultApp: isDefaultApp,
		appPath: devAppPath,
		hostBundleId: hostBundleId(platform),
		// We do not need icon conversion for the core launchers; installing works
		// in packaged AND dev builds (dev shortcuts pass the app path explicitly).
		enabled: true,
		fs: fs.promises,
		shell: shell || {},
		run: (file, args) =>
			new Promise(resolve => {
				execFile(file, args, { timeout: 20_000, windowsHide: true }, (error, stdout) => {
					resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout: String(stdout ?? "") });
				});
			}),
		log,
	});
	return installer;
}

function cleanError(error) {
	return error instanceof Error ? error.message : String(error);
}

/** Register the `app-install:*` IPC surface. Returns the registered handlers' names. */
function registerAppInstallIpc({ ipcMain, installer, windows, log = () => {} }) {
	const guard = (channel, fn) => async (event, arg) => {
		try {
			return await fn(event, arg);
		} catch (error) {
			log(`[app-install] ${channel} failed: ${cleanError(error)}`);
			return { ok: false, error: cleanError(error) };
		}
	};
	ipcMain.handle(
		"app-install:list",
		guard("app-install:list", async () => ({
			available: installer.available(),
			canDesktop: await installer.canDesktop(),
			apps: await installer.list(),
		})),
	);
	ipcMain.handle(
		"app-install:install",
		guard("app-install:install", (_event, input) => {
			const id = typeof input?.id === "string" ? input.id : "";
			const name = typeof input?.name === "string" ? input.name.slice(0, 512) : "";
			const iconPng = input?.iconPng instanceof Uint8Array ? input.iconPng : undefined;
			return installer.install({ id, name, iconPng });
		}),
	);
	ipcMain.handle(
		"app-install:uninstall",
		guard("app-install:uninstall", (_event, id) => installer.uninstall(typeof id === "string" ? id : "")),
	);
	ipcMain.handle(
		"app-install:add-to-desktop",
		guard("app-install:add-to-desktop", (_event, id) => installer.addToDesktop(typeof id === "string" ? id : "")),
	);
	ipcMain.handle(
		"app-install:remove-from-desktop",
		guard("app-install:remove-from-desktop", (_event, id) => installer.removeFromDesktop(typeof id === "string" ? id : "")),
	);
	ipcMain.handle(
		"app-install:cleanup",
		guard("app-install:cleanup", (_event, ids) =>
			installer.cleanup(Array.isArray(ids) && ids.length <= 10_000 && ids.every(id => typeof id === "string") ? ids : []),
		),
	);
	ipcMain.handle(
		"app-install:open-window",
		guard("app-install:open-window", (_event, input) => {
			if (!input || typeof input !== "object" || !validAppId(input.appId)) return { ok: false, error: "invalid-request" };
			return windows.openWindow(input);
		}),
	);
	ipcMain.handle(
		"app-install:window-payload",
		guard("app-install:window-payload", event => windows.payloadFor(event?.sender)),
	);
	return [
		"app-install:list",
		"app-install:install",
		"app-install:uninstall",
		"app-install:add-to-desktop",
		"app-install:remove-from-desktop",
		"app-install:cleanup",
		"app-install:open-window",
		"app-install:window-payload",
	];
}

module.exports = { createDesktopAppInstaller, hostBundleId, registerAppInstallIpc, safePath };
