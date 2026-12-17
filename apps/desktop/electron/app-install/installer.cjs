/**
 * Installs a saved app as a launcher of its own on this computer:
 *   macOS   ~/Applications/MusePi Apps/<Name>.app
 *   Windows %APPDATA%\Microsoft\Windows\Start Menu\Programs\MusePi Apps\<Name>.lnk
 *   Linux   ${XDG_DATA_HOME:-~/.local/share}/applications/musepi-app-<id>.desktop
 * and, on request, a copy/shortcut of it on the Desktop. Each opens
 * musepi://app/<id>?window=1.
 *
 * Safety invariants: writes only go to those folders, the Desktop folder, and
 * <userData>/app-install; an existing file is replaced/removed only when it is
 * not a symlink and embeds the same app id marker inside it (plist key,
 * desktop-entry X-MusePi-AppId, shortcut args). All paths/effects are
 * injectable for cross-platform tests.
 */
"use strict";

const {
	FOLDER_NAME,
	appKey,
	firstFreeName,
	launcherLink,
	launcherName,
	nameKey,
	validAppId,
} = require("./names.cjs");
const {
	MAC_EXECUTABLE,
	desktopEntry,
	desktopEntryAppId,
	macInfoPlist,
	macLauncherScript,
	macPlistAppId,
	shortcutArgs,
	windowsShortcut,
} = require("./launchers.cjs");
const { parseAppLink } = require("../app-link.cjs");

const MANIFEST = "installed.json";

function createAppInstaller(options = {}) {
	const {
		platform,
		path,
		home,
		userData,
		fs,
		shell = {},
		log = () => {},
	} = options;
	const supported = platform === "darwin" || platform === "win32" || platform === "linux";
	const enabled =
		options.enabled !== false &&
		supported &&
		Boolean(path && fs && home && userData) &&
		(platform !== "win32" || (Boolean(options.appData) && typeof shell.writeShortcutLink === "function")) &&
		(platform === "darwin" || Boolean(options.executable));
	const stateDir = userData && path ? path.join(userData, "app-install") : "";
	const manifestFile = path ? path.join(stateDir, MANIFEST) : "";
	const dataHome = options.dataHome || (home ? path.join(home, ".local", "share") : "");
	const launcherRoot = !path
		? ""
		: platform === "darwin"
			? path.join(home || "", "Applications", FOLDER_NAME)
			: platform === "win32"
				? path.join(options.appData || "", "Microsoft", "Windows", "Start Menu", "Programs", FOLDER_NAME)
				: path.join(dataHome, "applications");
	const executable = options.executable;
	const defaultApp = options.defaultApp === true && Boolean(options.appPath);
	const appPath = defaultApp ? options.appPath : null;

	let desktopRoot = null;

	const childOf = (dir, file) => {
		if (!dir || !file || !path) return false;
		const rel = path.relative(dir, file);
		return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel) && !rel.includes(path.sep);
	};
	const allowed = file => childOf(launcherRoot, file) || childOf(desktopRoot, file);

	const lstat = async file => {
		try {
			return await fs.lstat(file);
		} catch {
			return null;
		}
	};
	const readText = async file => {
		try {
			return String(await fs.readFile(file, "utf8"));
		} catch {
			return null;
		}
	};
	const exists = async file => Boolean(await lstat(file));

	async function resolveDesktopFolder() {
		let dir = null;
		if (platform === "linux") {
			// Main injects no desktop path on Linux (so xdg-user-dir is asked);
			// tests/hosts may pass one explicitly.
			if (typeof options.desktop === "string" && options.desktop) dir = options.desktop;
			else {
				dir = await xdgDesktop();
				if (!dir && home) dir = path.join(home, "Desktop");
			}
		} else {
			dir = typeof options.desktop === "string" && options.desktop ? options.desktop : null;
		}
		if (!dir || !path.isAbsolute(dir)) return null;
		if (home && path.resolve(dir) === path.resolve(home)) return null;
		try {
			return (await fs.stat(dir)).isDirectory() ? path.resolve(dir) : null;
		} catch {
			return null;
		}
	}

	async function xdgDesktop() {
		if (typeof options.run !== "function") return null;
		try {
			const result = await options.run("xdg-user-dir", ["DESKTOP"]);
			const out = result?.code === 0 ? String(result.stdout ?? "").trim() : "";
			return out && !out.includes("\n") && path.isAbsolute(out) && path.resolve(out) !== path.resolve(home || "") ? out : null;
		} catch {
			return null;
		}
	}

	async function refreshDesktopRoot() {
		desktopRoot = await resolveDesktopFolder();
		return desktopRoot;
	}

	async function readManifest() {
		const text = await readText(manifestFile);
		if (text === null) return { version: 1, apps: {} };
		try {
			const parsed = JSON.parse(text);
			if (parsed?.version === 1 && parsed.apps && typeof parsed.apps === "object" && !Array.isArray(parsed.apps)) {
				return parsed;
			}
		} catch {
			// fall through
		}
		log("[app-install] installed.json was unreadable; starting again");
		return { version: 1, apps: {} };
	}

	async function writeManifest(manifest) {
		await fs.mkdir(stateDir, { recursive: true });
		const temp = `${manifestFile}.${process.pid}.${Date.now()}.tmp`;
		try {
			await fs.writeFile(temp, JSON.stringify(manifest, null, 2));
			await fs.rename(temp, manifestFile);
		} catch (error) {
			await fs.rm(temp, { force: true }).catch(() => {});
			throw error;
		}
	}

	function shortcutOwnedBy(id, result) {
		const args = String(result?.args ?? "").trim();
		if (!args) return false;
		const expected = shortcutArgs({ id, defaultApp, appPath }).trim();
		if (args === expected) return true;
		// An older dev/packaged launcher still names this app's link as its
		// final argument; refuse anything else.
		const links = args.match(/musepi:\/\/app\/[A-Za-z0-9_-]+(?:\?window=1)?/g) ?? [];
		const last = links.at(-1);
		return Boolean(last && parseAppLink(last)?.id === id);
	}

	async function ownedBy(id, file, kind) {
		const stat = await lstat(file);
		if (!stat || stat.isSymbolicLink()) return false;
		if (kind === "bundle") {
			return stat.isDirectory() && macPlistAppId(await readText(path.join(file, "Contents", "Info.plist"))) === id;
		}
		if (kind === "desktop-entry") {
			return stat.isFile() && desktopEntryAppId(await readText(file)) === id;
		}
		if (kind === "shortcut") {
			if (!stat.isFile()) return false;
			try {
				return shortcutOwnedBy(id, shell.readShortcutLink?.(file));
			} catch {
				return false;
			}
		}
		return false;
	}

	function chooseName(manifest, id, dir, base, ext, kind) {
		const others = new Set(
			Object.entries(manifest.apps)
				.filter(([other]) => other !== id)
				.flatMap(([, entry]) =>
					(entry.files ?? [])
						.filter(f => f.kind === kind && nameKey(path.dirname(f.path)) === nameKey(dir))
						.map(f => nameKey(path.basename(f.path))),
				),
		);
		return firstFreeName(base, async candidate => {
			const file = path.join(dir, `${candidate}${ext}`);
			if (others.has(nameKey(`${candidate}${ext}`))) return false;
			return !(await lstat(file)) || ownedBy(id, file, kind);
		});
	}

	async function removeOwnedFile(id, file) {
		if (!allowed(file.path)) {
			log(`[app-install] left ${file.path}: outside the launcher folders`);
			return false;
		}
		if (!(await lstat(file.path))) return true;
		if (!(await ownedBy(id, file.path, file.kind))) {
			log(`[app-install] left ${file.path}: not a launcher this app wrote for ${id}`);
			return false;
		}
		await fs.rm(file.path, { recursive: file.kind === "bundle", force: true });
		return true;
	}

	async function placeMacBundle(id, dir, chosen, name) {
		const bundle = path.join(dir, `${chosen}.app`);
		const staging = path.join(dir, `.musepi-${appKey(id)}.staging`);
		await fs.rm(staging, { recursive: true, force: true });
		try {
			await fs.mkdir(path.join(staging, "Contents", "MacOS"), { recursive: true });
			await fs.writeFile(path.join(staging, "Contents", "Info.plist"), macInfoPlist({ id, name: chosen, hostBundleId: options.hostBundleId }));
			await fs.writeFile(path.join(staging, "Contents", "PkgInfo"), "APPL????");
			await fs.writeFile(path.join(staging, "Contents", "MacOS", MAC_EXECUTABLE), macLauncherScript({ id, hostBundleId: options.hostBundleId }), { mode: 0o755 });
			await fs.chmod?.(path.join(staging, "Contents", "MacOS", MAC_EXECUTABLE), 0o755);
			if (await lstat(bundle)) {
				if (!(await ownedBy(id, bundle, "bundle"))) {
					await fs.rm(staging, { recursive: true, force: true });
					return null;
				}
				await fs.rm(bundle, { recursive: true, force: true });
			}
			await fs.rename(staging, bundle);
			return bundle;
		} catch (error) {
			await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
			throw error;
		}
	}

	async function writeShortcut(manifest, id, dir, chosenName, { create = true } = {}) {
		if (create) await fs.mkdir(dir, { recursive: true });
		const chosen = await chooseName(manifest, id, dir, chosenName, ".lnk", "shortcut");
		if (!chosen) return null;
		const file = path.join(dir, `${chosen}.lnk`);
		const existing = await lstat(file);
		const wrote = await shell.writeShortcutLink(
			file,
			existing ? "replace" : "create",
			windowsShortcut({ id, name: chosen, executable, defaultApp, appPath }),
		);
		if (wrote === false) throw new Error(`Windows did not write ${file}`);
		return { name: chosen, file: { path: file, kind: "shortcut" } };
	}

	async function installLauncher(manifest, id, cleaned) {
		if (platform === "darwin") {
			await fs.mkdir(launcherRoot, { recursive: true });
			const chosen = await chooseName(manifest, id, launcherRoot, cleaned, ".app", "bundle");
			if (!chosen) return { error: "taken" };
			const bundle = await placeMacBundle(id, launcherRoot, chosen, cleaned);
			if (!bundle) return { error: "taken" };
			return { name: chosen, files: [{ path: bundle, kind: "bundle" }] };
		}
		if (platform === "win32") {
			await fs.mkdir(launcherRoot, { recursive: true });
			const written = await writeShortcut(manifest, id, launcherRoot, cleaned);
			if (!written) return { error: "taken" };
			return { name: written.name, files: [written.file] };
		}
		await fs.mkdir(launcherRoot, { recursive: true });
		const file = path.join(launcherRoot, `musepi-app-${id}.desktop`);
		if ((await lstat(file)) && !(await ownedBy(id, file, "desktop-entry"))) return { error: "taken" };
		await fs.writeFile(file, desktopEntry({ id, name: cleaned, executable, defaultApp, appPath }), { mode: 0o755 });
		await fs.chmod?.(file, 0o755);
		return { name: cleaned, files: [{ path: file, kind: "desktop-entry" }] };
	}

	async function install({ id, name, iconPng } = {}) {
		if (!validAppId(id)) return { ok: false, error: "invalid-id" };
		if (!enabled) return { ok: false, error: "unavailable" };
		const cleaned = launcherName(name);
		await refreshDesktopRoot();
		const manifest = await readManifest();
		const previous = manifest.apps[id];
		const keptDesktop = [];
		for (const file of previous?.files ?? []) {
			if (!file?.desktop) continue;
			if (allowed(file.path) && (await ownedBy(id, file.path, file.kind))) keptDesktop.push(file);
		}
		const built = await installLauncher(manifest, id, cleaned);
		if (built.error) return { ok: false, error: built.error };
		if (previous) {
			for (const file of previous.files ?? []) {
				if (!file?.desktop && !built.files.some(next => next.path === file.path)) {
					await removeOwnedFile(id, file).catch(() => false);
				}
			}
		}
		const files = [...built.files, ...keptDesktop];
		manifest.apps[id] = {
			id,
			name: cleaned,
			installedAt: previous?.installedAt ?? Date.now(),
			updatedAt: Date.now(),
			files,
		};
		await writeManifest(manifest);
		return {
			ok: true,
			path: built.files[0].path,
			app: { id, name: cleaned, path: built.files[0].path, desktop: keptDesktop.length > 0 },
		};
	}

	function appSummary(entry) {
		const primary = (entry.files ?? []).find(file => !file.desktop);
		return {
			id: entry.id,
			name: entry.name,
			path: primary?.path ?? "",
			desktop: (entry.files ?? []).some(file => file.desktop === true),
		};
	}

	async function list() {
		if (!enabled) return [];
		const manifest = await readManifest();
		return Object.values(manifest.apps).map(appSummary);
	}

	async function canDesktop() {
		return Boolean(await resolveDesktopFolder());
	}

	async function addToDesktop(id) {
		if (!validAppId(id)) return { ok: false, error: "invalid-id" };
		if (!enabled) return { ok: false, error: "unavailable" };
		await refreshDesktopRoot();
		const manifest = await readManifest();
		const entry = manifest.apps[id];
		if (!entry) return { ok: false, error: "not-installed" };
		const primary = (entry.files ?? []).find(file => !file.desktop);
		if (!primary || !(await lstat(primary.path)) || !(await ownedBy(id, primary.path, primary.kind))) {
			return { ok: false, error: "not-installed" };
		}
		const existingDesktop = (entry.files ?? []).find(file => file.desktop && allowed(file.path) && file.path);
		if (existingDesktop) {
			if (await ownedBy(id, existingDesktop.path, existingDesktop.kind)) {
				return { ok: true, path: existingDesktop.path, already: true, app: appSummary(entry) };
			}
			entry.files = entry.files.filter(file => file !== existingDesktop);
		}
		const dir = desktopRoot;
		if (!dir) return { ok: false, error: "no-desktop" };
		let item = null;
		let chosenName = entry.name;
		if (platform === "darwin") {
			const chosen = await chooseName(manifest, id, dir, entry.name, ".app", "bundle");
			if (!chosen) return { ok: false, error: "taken" };
			const bundle = await placeMacBundle(id, dir, chosen, chosen);
			if (!bundle) return { ok: false, error: "taken" };
			chosenName = chosen;
			item = { path: bundle, kind: "bundle", desktop: true };
		} else if (platform === "win32") {
			const written = await writeShortcut(manifest, id, dir, entry.name, { create: false });
			if (!written) return { ok: false, error: "taken" };
			chosenName = written.name;
			item = { ...written.file, desktop: true };
		} else {
			const chosen = await chooseName(manifest, id, dir, entry.name, ".desktop", "desktop-entry");
			if (!chosen) return { ok: false, error: "taken" };
			chosenName = chosen;
			const file = path.join(dir, `${chosen}.desktop`);
			await fs.writeFile(file, desktopEntry({ id, name: entry.name, executable, defaultApp, appPath }), { mode: 0o755 });
			await fs.chmod?.(file, 0o755);
			item = { path: file, kind: "desktop-entry", desktop: true };
		}
		entry.files = [...(entry.files ?? []), item];
		entry.updatedAt = Date.now();
		manifest.apps[id] = entry;
		await writeManifest(manifest);
		return { ok: true, path: item.path, name: chosenName, app: appSummary(entry) };
	}

	async function removeFromDesktop(id) {
		if (!validAppId(id)) return { ok: false, error: "invalid-id" };
		if (!enabled) return { ok: false, error: "unavailable" };
		await refreshDesktopRoot();
		const manifest = await readManifest();
		const entry = manifest.apps[id];
		if (!entry) return { ok: true, removed: [] };
		const removed = [];
		const remaining = [];
		for (const file of entry.files ?? []) {
			if (file.desktop) {
				if (await removeOwnedFile(id, file)) removed.push(file.path);
			} else remaining.push(file);
		}
		entry.files = remaining;
		entry.updatedAt = Date.now();
		manifest.apps[id] = entry;
		await writeManifest(manifest);
		return { ok: true, removed, app: appSummary(entry) };
	}

	async function uninstall(id) {
		if (!validAppId(id)) return { ok: false, error: "invalid-id" };
		if (!enabled) return { ok: false, error: "unavailable" };
		await refreshDesktopRoot();
		const manifest = await readManifest();
		const entry = manifest.apps[id];
		if (!entry) return { ok: true, removed: [] };
		const removed = [];
		for (const file of entry.files ?? []) {
			if (await removeOwnedFile(id, file)) removed.push(file.path);
		}
		delete manifest.apps[id];
		await writeManifest(manifest);
		return { ok: true, removed };
	}

	/** Marker id of a launcher candidate in a scanned directory, or null. */
	async function markerIdOf(file, stat) {
		if (!stat || stat.isSymbolicLink()) return null;
		if (platform === "darwin" && stat.isDirectory() && file.toLowerCase().endsWith(".app")) {
			const id = macPlistAppId(await readText(path.join(file, "Contents", "Info.plist")));
			return validAppId(id) ? { id, kind: "bundle" } : null;
		}
		if (platform === "linux" && stat.isFile() && file.endsWith(".desktop")) {
			const id = desktopEntryAppId(await readText(file));
			return validAppId(id) ? { id, kind: "desktop-entry" } : null;
		}
		if (platform === "win32" && stat.isFile() && file.toLowerCase().endsWith(".lnk")) {
			try {
				const args = String(shell.readShortcutLink?.(file)?.args ?? "");
				const links = args.match(/musepi:\/\/app\/[A-Za-z0-9_-]+(?:\?window=1)?/g) ?? [];
				const parsed = parseAppLink(links.at(-1));
				return parsed && validAppId(parsed.id) ? { id: parsed.id, kind: "shortcut" } : null;
			} catch {
				return null;
			}
		}
		return null;
	}

	async function cleanup(ids) {
		if (!enabled) return { ok: true, removed: [] };
		await refreshDesktopRoot();
		const keep = new Set(Array.isArray(ids) ? ids.filter(id => typeof id === "string") : []);
		const manifest = await readManifest();
		const removed = [];
		for (const [id, entry] of Object.entries(manifest.apps)) {
			if (keep.has(id)) continue;
			for (const file of entry.files ?? []) {
				if (await removeOwnedFile(id, file)) removed.push(file.path);
			}
			delete manifest.apps[id];
		}
		// Also sweep orphan launchers whose app disappeared without uninstall.
		for (const dir of [launcherRoot, desktopRoot]) {
			if (!dir) continue;
			const names = await fs.readdir(dir).catch(() => []);
			for (const name of names) {
				if (name.startsWith(".")) continue;
				const file = path.join(dir, name);
				const stat = await lstat(file);
				const marker = await markerIdOf(file, stat);
				if (!marker || keep.has(marker.id)) continue;
				if (await ownedBy(marker.id, file, marker.kind)) {
					await fs.rm(file, { recursive: marker.kind === "bundle", force: true });
					removed.push(file);
				}
			}
		}
		await writeManifest(manifest);
		return { ok: true, removed };
	}

	return {
		available: () => enabled,
		canDesktop,
		cleanup,
		addToDesktop,
		install,
		list,
		removeFromDesktop,
		uninstall,
		_manifestFile: manifestFile,
		_launcherRoot: launcherRoot,
	};
}

module.exports = { createAppInstaller, MANIFEST };
