/**
 * Platform launcher text/options. Every launcher embeds the app id (plist
 * key, desktop-entry marker, shortcut args), which is how the installer
 * recognises its own files and never overwrites/removes a user's file.
 */
"use strict";

const {
	HOST_BUNDLE_ID,
	launcherBundleId,
	launcherLink,
	validAppId,
	validBundleId,
	windowsAppUserModelId,
} = require("./names.cjs");

const MAC_ID_KEY = "MusePiLocalAppId";
const LINUX_ID_KEY = "X-MusePi-AppId";
const MAC_EXECUTABLE = "launcher";

const xml = value =>
	String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);

/** Minimal .app bundle metadata. LSUIElement keeps the shell launcher out of the Dock. */
function macInfoPlist({ id, name, hostBundleId = HOST_BUNDLE_ID }) {
	if (!validAppId(id)) throw new Error("invalid app id");
	const entries = [
		["CFBundleDevelopmentRegion", "en"],
		["CFBundleDisplayName", name],
		["CFBundleExecutable", MAC_EXECUTABLE],
		["CFBundleIdentifier", launcherBundleId(id, hostBundleId)],
		["CFBundleInfoDictionaryVersion", "6.0"],
		["CFBundleName", name],
		["CFBundlePackageType", "APPL"],
		["CFBundleShortVersionString", "1.0"],
		["CFBundleVersion", "1"],
		[MAC_ID_KEY, id],
	];
	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
		'<plist version="1.0">',
		"<dict>",
		...entries.map(([key, value]) => `  <key>${key}</key>\n  <string>${xml(value)}</string>`),
		"  <key>LSUIElement</key>\n  <true/>",
		"  <key>NSHighResolutionCapable</key>\n  <true/>",
		"</dict>",
		"</plist>",
		"",
	].join("\n");
}

function macPlistAppId(text) {
	const match = new RegExp(`<key>${MAC_ID_KEY}</key>\\s*<string>([A-Za-z0-9_-]+)</string>`).exec(String(text));
	return match ? match[1] : null;
}

const shellQuote = value => `'${String(value).replaceAll("'", "'\\''")}'`;

/** Hands the link to MusePi by bundle id (starts it when needed), then falls back to LaunchServices. */
function macLauncherScript({ id, hostBundleId = HOST_BUNDLE_ID }) {
	const link = shellQuote(launcherLink(id));
	const host = shellQuote(validBundleId(hostBundleId) ? hostBundleId : HOST_BUNDLE_ID);
	return `#!/bin/sh\n/usr/bin/open -b ${host} ${link} 2>/dev/null || exec /usr/bin/open ${link}\n`;
}

const desktopString = value =>
	String(value).replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\t/g, "\\t").replace(/\r/g, "\\r");
/** Desktop Entry Exec quoting: quote each argument, escape " ` $ \\ and double %. */
const execArgument = value => `"${String(value).replace(/["`$\\]/g, c => `\\${c}`)}"`.replace(/%/g, "%%");

/** Exec argv: packaged shells pass the link directly; dev electron adds the app path first. */
function launcherArgv({ id, executable, defaultApp = false, appPath = null }) {
	if (typeof executable !== "string" || !executable) throw new Error("no executable");
	const link = launcherLink(id);
	if (defaultApp && typeof appPath === "string" && appPath) return [executable, appPath, link];
	return [executable, link];
}

function desktopEntry({ id, name, executable, defaultApp = false, appPath = null }) {
	if (!validAppId(id)) throw new Error("invalid app id");
	const argv = launcherArgv({ id, executable, defaultApp, appPath });
	return [
		"[Desktop Entry]",
		"Type=Application",
		"Version=1.0",
		`Name=${desktopString(name)}`,
		`Exec=${desktopString(argv.map(execArgument).join(" "))}`,
		"Terminal=false",
		"Categories=Utility;",
		`${LINUX_ID_KEY}=${id}`,
		"",
	].join("\n");
}

function desktopEntryAppId(text) {
	const match = new RegExp(`^${LINUX_ID_KEY}=([A-Za-z0-9_-]+)$`, "m").exec(String(text));
	return match ? match[1] : null;
}

/** Windows shortcut args: packaged = just the link, dev = quoted app path + link. */
function shortcutArgs({ id, defaultApp = false, appPath = null }) {
	const link = launcherLink(id);
	if (defaultApp && typeof appPath === "string" && appPath) return `"${appPath}" ${link}`;
	return link;
}

function windowsShortcut({ id, name, executable, defaultApp = false, appPath = null }) {
	if (!validAppId(id)) throw new Error("invalid app id");
	if (typeof executable !== "string" || !executable) throw new Error("no executable");
	return {
		target: executable,
		args: shortcutArgs({ id, defaultApp, appPath }),
		description: name,
		appUserModelId: windowsAppUserModelId(id),
	};
}

function windowsWindowDetails({ id, name, executable, defaultApp = false, appPath = null }) {
	const args = shortcutArgs({ id, defaultApp, appPath });
	return {
		appId: windowsAppUserModelId(id),
		relaunchCommand: `"${executable}" ${args}`,
		relaunchDisplayName: name,
	};
}

module.exports = {
	LINUX_ID_KEY,
	MAC_EXECUTABLE,
	MAC_ID_KEY,
	desktopEntry,
	desktopEntryAppId,
	execArgument,
	launcherArgv,
	macInfoPlist,
	macLauncherScript,
	macPlistAppId,
	shellQuote,
	shortcutArgs,
	windowsShortcut,
	windowsWindowDetails,
};
