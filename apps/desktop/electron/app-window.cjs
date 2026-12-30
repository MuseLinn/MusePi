/**
 * Independent windows for installed saved apps. Each app id owns at most one
 * window; `open-window` with a newer revision updates the payload and focuses
 * the existing window instead of opening a duplicate.
 *
 * The window is a plain native-frame BrowserWindow with the shared preload in
 * contextIsolation + sandbox mode (nodeIntegration off). Its renderer loads
 * app-window.html and fetches the payload by webContents through IPC; the
 * payload itself is never put in a URL or filesystem.
 */
"use strict";

const { validAppId } = require("./app-link.cjs");

const DEFAULT_SIZE = { width: 1100, height: 760 };
const MIN_SIZE = { width: 520, height: 400 };

function text(value, max) {
	return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** Validate/normalize the IPC input; null when malformed. */
function normalizeOpenWindowInput(input) {
	if (!input || typeof input !== "object" || Array.isArray(input)) return null;
	if (!validAppId(input.appId)) return null;
	if (typeof input.content !== "string") return null;
	const renderer = text(input.renderer, 64);
	if (!renderer) return null;
	const name = text(input.name, 80) || "App";
	const payload = {
		appId: input.appId,
		name,
		renderer,
		content: input.content,
		...(text(input.title, 200) ? { title: text(input.title, 200) } : {}),
		...(text(input.artifactKind, 64) ? { artifactKind: text(input.artifactKind, 64) } : {}),
		...(Number.isFinite(input.rev) ? { rev: Math.trunc(input.rev) } : {}),
		...(Number.isFinite(input.versionCount) ? { versionCount: Math.max(0, Math.trunc(input.versionCount)) } : {}),
	};
	return payload;
}

/**
 * @param {object} options
 * @param {typeof import("electron").BrowserWindow} options.BrowserWindow
 * @param {string} options.distDir
 * @param {string} options.preloadPath
 * @param {{openExternal(url: string): Promise<unknown>}} options.shell
 * @param {string | null} [options.devServer]
 * @param {{width:number,height:number}} [options.size]
 */
function createAppWindowManager({
	BrowserWindow,
	distDir,
	preloadPath,
	shell,
	devServer = null,
	path,
	icon = undefined,
	onWindowCreated = undefined,
	log = () => {},
	windows = new Map(),
	payloads = new Map(),
}) {
	function payloadFor(webContents) {
		if (!webContents || typeof webContents !== "object") return null;
		const payload = payloads.get(webContents.id ?? webContents);
		return payload ? { ...payload } : null;
	}

	function openWindow(input) {
		const payload = normalizeOpenWindowInput(input);
		if (!payload) return { ok: false, error: "invalid-request" };
		const existing = windows.get(payload.appId);
		if (existing && existing.win && !existing.win.isDestroyed()) {
			const win = existing.win;
			existing.payload = payload;
			payloads.set(win.webContents.id, payload);
			if (win.isMinimized?.()) win.restore?.();
			win.show?.();
			win.focus?.();
			try {
				win.webContents.send("app-window:payload", payload);
			} catch {
				// The page will fetch the latest payload on its own reload.
			}
			return { ok: true, windowId: win.id, updated: true, appId: payload.appId };
		}
		const win = new BrowserWindow({
			width: DEFAULT_SIZE.width,
			height: DEFAULT_SIZE.height,
			minWidth: MIN_SIZE.width,
			minHeight: MIN_SIZE.height,
			title: `MusePi · ${payload.name}`,
			show: false,
			autoHideMenuBar: true,
			backgroundColor: "#1e1c1a",
			...(icon ? { icon } : {}),
			webPreferences: {
				preload: preloadPath,
				contextIsolation: true,
				nodeIntegration: false,
				sandbox: true,
			},
		});
		onWindowCreated?.(win);
		windows.set(payload.appId, { win, payload, webContentsId: win.webContents.id });
		payloads.set(win.webContents.id, payload);
		win.once?.("ready-to-show", () => {
			if (!win.isDestroyed()) {
				win.show();
				win.focus();
			}
		});
		win.webContents.setWindowOpenHandler(({ url }) => {
			if (/^https?:\/\//i.test(url)) void Promise.resolve(shell.openExternal(url)).catch(() => {});
			return { action: "deny" };
		});
		win.webContents.on("will-navigate", (event, url) => {
			const localUrl = devServer ? `${devServer}app-window.html` : `file://${String(path?.resolve(distDir, "app-window.html") ?? "").replace(/\\/g, "/")}`;
			if (devServer && url.startsWith(devServer)) return;
			if (!devServer && url.startsWith("file://") && url.includes("app-window.html")) return;
			event.preventDefault();
			if (/^https?:\/\//i.test(url) && url !== localUrl) void Promise.resolve(shell.openExternal(url)).catch(() => {});
		});
		win.on("closed", () => {
			const current = windows.get(payload.appId);
			if (current?.win === win) windows.delete(payload.appId);
			payloads.delete(win.webContents.id);
		});
		if (devServer) void win.loadURL(`${devServer}app-window.html`).catch(error => log(`[app-window] load failed: ${error?.message ?? error}`));
		else if (path) void win.loadFile(path.join(distDir, "app-window.html")).catch(error => log(`[app-window] load failed: ${error?.message ?? error}`));
		return { ok: true, windowId: win.id, updated: false, appId: payload.appId };
	}

	return {
		openWindow,
		payloadFor,
		listWindows: () => [...windows.values()].filter(entry => !entry.win.isDestroyed()).map(entry => entry.win),
		windows,
		payloads,
	};
}

module.exports = {
	DEFAULT_SIZE,
	MIN_SIZE,
	createAppWindowManager,
	normalizeOpenWindowInput,
};
