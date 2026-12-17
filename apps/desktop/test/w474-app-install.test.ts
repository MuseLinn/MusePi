import { afterEach, describe, expect, it } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import * as fsPromises from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const names = require("../electron/app-install/names.cjs");
const launchers = require("../electron/app-install/launchers.cjs");
const runtime = require("../electron/app-install/runtime.cjs");
const { createAppInstaller } = require("../electron/app-install/installer.cjs");
const { appLinkFromCommandLine, launcherLink, parseAppLink, validAppId } = require("../electron/app-link.cjs");
const { createAppOpenQueue } = require("../electron/app-open-queue.cjs");
const { createAppWindowManager, normalizeOpenWindowInput } = require("../electron/app-window.cjs");

const ID_A = "la_0123456789abcdef";
const ID_B = "la_fedcba9876543210";
const ID_C = "la_1111222233334444";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup(platform: "darwin" | "win32" | "linux", overrides: Record<string, unknown> = {}) {
	const root = mkdtempSync(join(tmpdir(), `w474-${platform}-`));
	roots.push(root);
	const home = join(root, "home");
	const userData = join(root, "userData");
	const appData = join(root, "AppData/Roaming");
	const desktop = join(root, "Desktop");
	const dataHome = join(root, "xdg-data");
	mkdirSync(home, { recursive: true });
	mkdirSync(desktop, { recursive: true });
	const executable =
		platform === "win32"
			? "C:\\Program Files\\MusePi\\MusePi.exe"
			: platform === "darwin"
				? "/Applications/MusePi.app/Contents/MacOS/MusePi"
				: "/opt/MusePi/musepi";
	const shortcuts = new Map<string, Record<string, unknown>>();
	const shell =
		platform === "win32"
			? {
					writeShortcutLink(file: string, operation: string, options: Record<string, unknown>) {
						shortcuts.set(file, { ...options });
						mkdirSync(dirname(file), { recursive: true });
						writeFileSync(file, JSON.stringify({ operation, ...options }), "utf8");
						return true;
					},
					readShortcutLink(file: string) {
						const known = shortcuts.get(file);
						if (known) return { ...known };
						try {
							return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
						} catch {
							return {};
						}
					},
				}
			: {};
	const options: Record<string, unknown> = {
		platform,
		path,
		home,
		userData,
		appData: platform === "win32" ? appData : null,
		desktop: platform === "linux" ? desktop : desktop,
		dataHome,
		executable,
		fs: fsPromises,
		shell,
		...overrides,
	};
	const installer = createAppInstaller(options);
	return { root, home, userData, appData, desktop, dataHome, executable, shortcuts, shell, options, installer };
}

describe("app id, names and link contracts", () => {
	it("accepts only la_ + 16 URL-safe chars", () => {
		expect(validAppId(ID_A)).toBe(true);
		for (const bad of [
			"",
			"la_short",
			"la_0123456789abcde",
			"la_0123456789abcdefg",
			"la_0123/456789abcd",
			null,
			42,
		]) {
			expect(validAppId(bad)).toBe(false);
		}
	});

	it("sanitizes launcher names (controls, separators, reserved names, length)", () => {
		expect(names.launcherName("  Hello\nWorld\u0000/\t: ")).toBe("Hello World");
		expect(names.launcherName("  ")).toBe("App");
		expect(names.launcherName("CON")).toBe("CON_");
		expect(names.launcherName("com1.txt")).toBe("com1_.txt");
		expect(names.launcherName("   .hidden ")).toBe("hidden");
		const long = names.launcherName("A".repeat(200));
		expect([...long].length).toBeLessThanOrEqual(64);
		expect(Buffer.byteLength(long)).toBeLessThanOrEqual(180);
		expect(names.launcherName('a\\b/c:d*e?f"g<h>i|j')).not.toMatch(/[\\/:*?"<>|]/);
	});

	it("renders the platform launcher contents with the id marker", () => {
		const plist = launchers.macInfoPlist({ id: ID_A, name: "Notes" });
		expect(plist).toContain("<key>MusePiLocalAppId</key>");
		expect(plist).toContain(`<string>${ID_A}</string>`);
		expect(plist).toContain("<key>LSUIElement</key>\n  <true/>");
		expect(plist).toContain("com.musepi.gui.localapp.");
		expect(launchers.macPlistAppId(plist)).toBe(ID_A);
		const script = launchers.macLauncherScript({ id: ID_A, hostBundleId: "com.musepi.gui" });
		expect(script).toContain("/usr/bin/open -b 'com.musepi.gui' 'musepi://app/");
		expect(script).toContain("?window=1'");
		const shortcut = launchers.windowsShortcut({
			id: ID_A,
			name: "Notes",
			executable: "C:\\MusePi\\MusePi.exe",
		});
		expect(shortcut.args).toBe(launcherLink(ID_A));
		expect(shortcut.target).toBe("C:\\MusePi\\MusePi.exe");
		expect(String(shortcut.appUserModelId)).toStartWith("com.musepi.gui.localapp.");
		const dev = launchers.windowsShortcut({
			id: ID_A,
			name: "Notes",
			executable: "C:\\Electron\\electron.exe",
			defaultApp: true,
			appPath: "C:\\Dev\\apps\\desktop",
		});
		expect(dev.args).toBe(`"C:\\Dev\\apps\\desktop" ${launcherLink(ID_A)}`);
		const desktop = launchers.desktopEntry({
			id: ID_A,
			name: "Notes 50%",
			executable: "/opt/My App/musepi",
			defaultApp: true,
			appPath: "/dev/My Apps",
		});
		expect(desktop).toContain(`X-MusePi-AppId=${ID_A}`);
		expect(desktop).toContain('Exec="/opt/My App/musepi" "/dev/My Apps" "musepi://app/');
		expect(desktop).toContain("Name=Notes 50%");
		expect(launchers.desktopEntryAppId(desktop)).toBe(ID_A);
	});
});

describe("createAppInstaller — macOS", () => {
	it("installs an .app bundle with plist/launcher, replaces its own launcher, and keeps installed.json atomic", async () => {
		const env = setup("darwin");
		expect(env.installer.available()).toBe(true);
		expect(await env.installer.list()).toEqual([]);
		const first = await env.installer.install({ id: ID_A, name: "My Notes" });
		expect(first.ok).toBe(true);
		const bundle = join(env.home, "Applications", "MusePi Apps", "My Notes.app");
		expect(first.path).toBe(bundle);
		expect(readFileSync(join(bundle, "Contents", "Info.plist"), "utf8")).toContain(ID_A);
		expect(readFileSync(join(bundle, "Contents", "PkgInfo"), "utf8")).toBe("APPL????");
		const script = join(bundle, "Contents", "MacOS", "launcher");
		if (process.platform !== "win32") expect(statSync(script).mode & 0o111).toBeGreaterThan(0);
		expect(readFileSync(script, "utf8")).toContain("musepi://app/");
		const manifestFile = join(env.userData, "app-install", "installed.json");
		expect(JSON.parse(readFileSync(manifestFile, "utf8")).apps[ID_A].files[0].path).toBe(bundle);
		expect(readdirSync(dirname(manifestFile)).filter(name => name.endsWith(".tmp"))).toEqual([]);

		// idempotent reinstall replaces the same launcher
		const again = await env.installer.install({ id: ID_A, name: "My Notes" });
		expect(again.ok).toBe(true);
		expect((await env.installer.list()).length).toBe(1);
		expect((await env.installer.list())[0]).toMatchObject({ id: ID_A, path: bundle, desktop: false });
	});

	it("avoids name collisions (another app and a user-owned bundle) and only removes its own", async () => {
		const env = setup("darwin");
		const dir = join(env.home, "Applications", "MusePi Apps");
		await env.installer.install({ id: ID_A, name: "Notes" });
		const b = await env.installer.install({ id: ID_B, name: "Notes" });
		expect(b.path).toBe(join(dir, "Notes 2.app"));
		// A user-placed bundle with the candidate name is never overwritten.
		mkdirSync(join(dir, "Mine.app", "Contents"), { recursive: true });
		writeFileSync(join(dir, "Mine.app", "Contents", "Info.plist"), "user bundle", "utf8");
		const c = await env.installer.install({ id: ID_C, name: "Mine" });
		expect(c.path).toBe(join(dir, "Mine 2.app"));
		expect(readFileSync(join(dir, "Mine.app", "Contents", "Info.plist"), "utf8")).toBe("user bundle");
		// Uninstalling does not touch the user bundle or another app's launcher.
		expect((await env.installer.uninstall(ID_C)).ok).toBe(true);
		expect(existsSync(join(dir, "Mine.app"))).toBe(true);
		expect(existsSync(join(dir, "Mine 2.app"))).toBe(false);
		expect(existsSync(join(dir, "Notes.app"))).toBe(true);
	});

	it("addToDesktop requires install, keeps launcher on remove, and uninstall removes both", async () => {
		const env = setup("darwin");
		expect(await env.installer.addToDesktop(ID_A)).toEqual({ ok: false, error: "not-installed" });
		await env.installer.install({ id: ID_A, name: "Notes" });
		const added = await env.installer.addToDesktop(ID_A);
		expect(added.ok).toBe(true);
		expect(added.path).toBe(join(env.desktop, "Notes.app"));
		expect(existsSync(join(env.home, "Applications", "MusePi Apps", "Notes.app"))).toBe(true);
		expect((await env.installer.list())[0].desktop).toBe(true);
		const removed = await env.installer.removeFromDesktop(ID_A);
		expect(removed.ok).toBe(true);
		expect(existsSync(join(env.desktop, "Notes.app"))).toBe(false);
		expect(existsSync(join(env.home, "Applications", "MusePi Apps", "Notes.app"))).toBe(true);
		expect((await env.installer.list())[0].desktop).toBe(false);
		await env.installer.addToDesktop(ID_A);
		const un = await env.installer.uninstall(ID_A);
		expect(un.ok).toBe(true);
		expect(existsSync(join(env.desktop, "Notes.app"))).toBe(false);
		expect(existsSync(join(env.home, "Applications", "MusePi Apps", "Notes.app"))).toBe(false);
		expect(await env.installer.list()).toEqual([]);
	});
});

describe("createAppInstaller — Windows", () => {
	it("writes Start Menu .lnk shortcuts with target/args and supports dev app-path args", async () => {
		const env = setup("win32");
		const res = await env.installer.install({ id: ID_A, name: "My Notes" });
		expect(res.ok).toBe(true);
		const launcher = join(
			env.appData,
			"Microsoft",
			"Windows",
			"Start Menu",
			"Programs",
			"MusePi Apps",
			"My Notes.lnk",
		);
		expect(res.path).toBe(launcher);
		expect(env.shortcuts.get(launcher)).toMatchObject({
			target: env.executable,
			args: launcherLink(ID_A),
			description: "My Notes",
		});
		expect(String(env.shortcuts.get(launcher)?.appUserModelId)).toContain("com.musepi.gui.localapp.");

		const dev = setup("win32", {
			executable: "C:\\Electron\\electron.exe",
			defaultApp: true,
			appPath: "C:\\Dev\\MusePi\\apps\\desktop",
		});
		await dev.installer.install({ id: ID_B, name: "Dev App" });
		const devLauncher = join(
			dev.appData,
			"Microsoft",
			"Windows",
			"Start Menu",
			"Programs",
			"MusePi Apps",
			"Dev App.lnk",
		);
		expect(dev.shortcuts.get(devLauncher)?.args).toBe(`"C:\\Dev\\MusePi\\apps\\desktop" ${launcherLink(ID_B)}`);
	});

	it("collisions, Desktop lifecycle, ownership and cleanup respect user shortcuts", async () => {
		const env = setup("win32");
		const dir = join(env.appData, "Microsoft", "Windows", "Start Menu", "Programs", "MusePi Apps");
		await env.installer.install({ id: ID_A, name: "Notes" });
		const b = await env.installer.install({ id: ID_B, name: "Notes" });
		expect(b.path).toBe(join(dir, "Notes 2.lnk"));

		// User-owned .lnk/Own file is untouched: install avoids, uninstall only own.
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "User.lnk"), "user shortcut", "utf8");
		const c = await env.installer.install({ id: ID_C, name: "User" });
		expect(c.path).toBe(join(dir, "User 2.lnk"));
		expect(readFileSync(join(dir, "User.lnk"), "utf8")).toBe("user shortcut");
		expect(await env.installer.removeFromDesktop(ID_A)).toEqual({ ok: true, removed: [], app: expect.any(Object) });
		expect(await env.installer.addToDesktop(ID_A)).toMatchObject({ ok: true, path: join(env.desktop, "Notes.lnk") });
		expect(await env.installer.removeFromDesktop(ID_A)).toMatchObject({ ok: true });
		expect(existsSync(join(dir, "Notes.lnk"))).toBe(true);
		expect((await env.installer.list()).find(app => app.id === ID_A)?.desktop).toBe(false);

		// cleanup removes removed apps' launchers but keeps listed ids.
		await env.installer.cleanup([ID_A]);
		expect(await env.installer.list()).toEqual([expect.objectContaining({ id: ID_A })]);
		expect(existsSync(join(dir, "Notes 2.lnk"))).toBe(false);
		expect(existsSync(join(dir, "Notes.lnk"))).toBe(true);
		expect(existsSync(join(dir, "User.lnk"))).toBe(true);
		// A launcher whose marker no longer names an app is left alone.
		rmSync(join(dir, "Notes.lnk"));
		await env.installer.cleanup([ID_A]);
		expect(existsSync(join(dir, "User.lnk"))).toBe(true);
		// User-modified marker = not owned: uninstall leaves it behind.
		const userOwnedLnk = join(dir, "Notes 3.lnk");
		await env.installer.install({ id: ID_B, name: "Notes 3" });
		env.shortcuts.set(userOwnedLnk, { args: "not-ours" });
		await env.installer.uninstall(ID_B);
		expect(existsSync(userOwnedLnk)).toBe(true);
	});
});

describe("createAppInstaller — Linux", () => {
	it("writes .desktop entries with escaped Exec, marker and fixed app filename", async () => {
		const env = setup("linux");
		expect(await env.installer.canDesktop()).toBe(true);
		const res = await env.installer.install({ id: ID_A, name: "Notes 50%" });
		expect(res.ok).toBe(true);
		const file = join(env.dataHome, "applications", `musepi-app-${ID_A}.desktop`);
		expect(res.path).toBe(file);
		const text = readFileSync(file, "utf8");
		expect(text).toContain("[Desktop Entry]");
		expect(text).toContain(`X-MusePi-AppId=${ID_A}`);
		expect(text).toContain('Exec="/opt/MusePi/musepi" "musepi://app/');
		if (process.platform !== "win32") expect(statSync(file).mode & 0o111).toBeGreaterThan(0);
		// User file at the fixed launcher path is never overwritten.
		writeFileSync(file, "user desktop entry", "utf8");
		const refused = await env.installer.install({ id: ID_A, name: "Notes" });
		expect(refused).toEqual({ ok: false, error: "taken" });
		expect(readFileSync(file, "utf8")).toBe("user desktop entry");
	});

	it("uses XDG desktop folder / collisions for desktop items and dev Exec args", async () => {
		const env = setup("linux", {
			executable: "/opt/electron/electron",
			defaultApp: true,
			appPath: "/home/dev/My Apps",
		});
		await env.installer.install({ id: ID_A, name: "Notes" });
		const launcherText = readFileSync(join(env.dataHome, "applications", `musepi-app-${ID_A}.desktop`), "utf8");
		expect(launcherText).toContain('Exec="/opt/electron/electron" "/home/dev/My Apps" "musepi://app/');
		writeFileSync(join(env.desktop, "Notes.desktop"), "user file", "utf8");
		const added = await env.installer.addToDesktop(ID_A);
		expect(added.ok).toBe(true);
		expect(added.path).toBe(join(env.desktop, "Notes 2.desktop"));
		expect(readFileSync(join(env.desktop, "Notes.desktop"), "utf8")).toBe("user file");
		expect(readFileSync(String(added.path), "utf8")).toContain(`X-MusePi-AppId=${ID_A}`);
		expect((await env.installer.removeFromDesktop(ID_A)).ok).toBe(true);
		expect(existsSync(join(env.desktop, "Notes.desktop"))).toBe(true);
		expect(existsSync(join(env.desktop, "Notes 2.desktop"))).toBe(false);
		const un = await env.installer.uninstall(ID_A);
		expect(un.ok).toBe(true);
		expect(existsSync(join(env.dataHome, "applications", `musepi-app-${ID_A}.desktop`))).toBe(false);
	});

	it("resolves the desktop folder from xdg-user-dir with ~/Desktop fallback", async () => {
		const xdg = join(mkdtempSync(join(tmpdir(), "w474-xdg-")), "XDG-Desktop");
		roots.push(dirname(xdg));
		mkdirSync(xdg, { recursive: true });
		const env = setup("linux", {
			desktop: null,
			run: async (file: string, args: string[]) => {
				expect(file).toBe("xdg-user-dir");
				expect(args).toEqual(["DESKTOP"]);
				return { code: 0, stdout: `${xdg}\n` };
			},
		});
		await env.installer.install({ id: ID_A, name: "Notes" });
		const added = await env.installer.addToDesktop(ID_A);
		expect(added.path).toBe(join(xdg, "Notes.desktop"));

		const env2 = setup("linux", {
			desktop: null,
			run: async () => ({ code: 1, stdout: "" }),
		});
		mkdirSync(join(env2.home, "Desktop"), { recursive: true });
		await env2.installer.install({ id: ID_B, name: "Fallback" });
		const added2 = await env2.installer.addToDesktop(ID_B);
		expect(added2.path).toBe(join(env2.home, "Desktop", "Fallback.desktop"));
	});
});

describe("createAppInstaller — shared security/idempotency", () => {
	it("rejects invalid ids and reports unavailable when required paths are missing", async () => {
		const env = setup("darwin");
		for (const id of ["bad", "la_short", "la_0123456789abcdefZ", ""]) {
			expect(await env.installer.install({ id, name: "X" })).toEqual({ ok: false, error: "invalid-id" });
			expect(await env.installer.uninstall(id)).toEqual({ ok: false, error: "invalid-id" });
			expect(await env.installer.addToDesktop(id)).toEqual({ ok: false, error: "invalid-id" });
			expect(await env.installer.removeFromDesktop(id)).toEqual({ ok: false, error: "invalid-id" });
		}
		expect(existsSync(join(env.home, "Applications", "MusePi Apps"))).toBe(false);
		const unavailable = createAppInstaller({ ...env.options, platform: "linux", executable: "" });
		expect(unavailable.available()).toBe(false);
		expect(await unavailable.install({ id: ID_A, name: "X" })).toEqual({ ok: false, error: "unavailable" });
	});

	it("cleanup sweeps orphan launchers and corrupt manifests reset cleanly", async () => {
		const env = setup("linux");
		const dir = join(env.dataHome, "applications");
		await env.installer.install({ id: ID_A, name: "Keep" });
		await env.installer.install({ id: ID_B, name: "Gone" });
		// orphan .desktop carrying a marker for an app not in the keep list
		writeFileSync(
			join(dir, `musepi-app-${ID_C}.desktop`),
			`[Desktop Entry]\nType=Application\nExec=x\nX-MusePi-AppId=${ID_C}\n`,
			"utf8",
		);
		const cleaned = await env.installer.cleanup([ID_A]);
		expect(cleaned.ok).toBe(true);
		expect(existsSync(join(dir, `musepi-app-${ID_A}.desktop`))).toBe(true);
		expect(existsSync(join(dir, `musepi-app-${ID_B}.desktop`))).toBe(false);
		expect(existsSync(join(dir, `musepi-app-${ID_C}.desktop`))).toBe(false);

		// corrupt installed.json is ignored and rewritten atomically on the next install
		writeFileSync(join(env.userData, "app-install", "installed.json"), "{broken", "utf8");
		expect(await env.installer.list()).toEqual([]);
		const res = await env.installer.install({ id: ID_A, name: "Keep" });
		expect(res.ok).toBe(true);
		expect(
			JSON.parse(readFileSync(join(env.userData, "app-install", "installed.json"), "utf8")).apps[ID_A],
		).toBeTruthy();
	});
});

describe("deep links, open queue, app window manager and runtime IPC", () => {
	it("parses only musepi://app/<id> links and leaves OAuth untouched", () => {
		expect(parseAppLink(`${launcherLink(ID_A)}`)).toEqual({ id: ID_A, window: true });
		expect(parseAppLink(`musepi://app/${ID_A}`)).toEqual({ id: ID_A, window: false });
		expect(parseAppLink(`musepi://app/${ID_A}/?window=1`)).toEqual({ id: ID_A, window: true });
		for (const bad of [
			`musepi://app/${ID_A}?window=0`,
			`musepi://app/${ID_A}?window=1&x=1`,
			"musepi://app/bad",
			"musepi://oauth/callback?code=abc",
			"https://example.com",
		]) {
			expect(parseAppLink(bad)).toBeNull();
		}
		expect(appLinkFromCommandLine(["--flag", `musepi://app/${ID_A}?window=1`])).toEqual({ id: ID_A, window: true });
	});

	it("queues app links until ready, dedupes and leaves non-app links to OAuth", () => {
		let ready = false;
		const sent: unknown[] = [];
		const queue = createAppOpenQueue({ send: p => sent.push(p), isReady: () => ready });
		expect(queue.deliver("musepi://oauth/callback?code=x")).toBe(false);
		expect(queue.deliver(`${launcherLink(ID_A)}`)).toBe(true);
		expect(queue.deliver(`${launcherLink(ID_A)}`)).toBe(true);
		expect(queue.pending()).toEqual([{ id: ID_A, window: true }]);
		expect(sent).toEqual([]);
		ready = true;
		expect(queue.flush()).toBe(true);
		expect(sent).toEqual([{ id: ID_A, window: true }]);
		expect(queue.pending()).toEqual([]);
		queue.deliver(`musepi://app/${ID_B}`);
		expect(sent).toEqual([
			{ id: ID_A, window: true },
			{ id: ID_B, window: false },
		]);
	});

	it("normalizes and opens/updates one independent native-frame app window per app id", () => {
		expect(normalizeOpenWindowInput({ appId: "bad", name: "x", renderer: "html", content: "" })).toBeNull();
		expect(normalizeOpenWindowInput({ appId: ID_A, name: "x", renderer: "html", content: 42 })).toBeNull();
		expect(
			normalizeOpenWindowInput({
				appId: ID_A,
				name: "  My App  ",
				renderer: "html",
				content: "<h1>hi</h1>",
				rev: 2.9,
				versionCount: 4,
				title: "Doc",
			}),
		).toMatchObject({ appId: ID_A, name: "My App", renderer: "html", rev: 2, versionCount: 4, title: "Doc" });

		const created: MockWindow[] = [];
		class MockWebContents {
			id: number;
			handlers = new Map<string, (...args: any[]) => any>();
			windowOpenHandler?: (details: { url: string }) => unknown;
			sent: Array<{ channel: string; payload: unknown }> = [];
			constructor(id: number) {
				this.id = id;
			}
			setWindowOpenHandler(fn: (details: { url: string }) => unknown) {
				this.windowOpenHandler = fn;
			}
			on(name: string, fn: (...args: any[]) => any) {
				this.handlers.set(name, fn);
			}
			send(channel: string, payload: unknown) {
				this.sent.push({ channel, payload });
			}
			isLoading() {
				return false;
			}
		}
		class MockWindow {
			static nextId = 1;
			id = MockWindow.nextId++;
			webContents = new MockWebContents(this.id * 100);
			shown = false;
			focused = false;
			destroyed = false;
			loaded?: string;
			options: Record<string, unknown>;
			events = new Map<string, () => void>();
			constructor(options: Record<string, unknown>) {
				this.options = options;
				created.push(this);
			}
			once(name: string, fn: () => void) {
				this.events.set(name, fn);
			}
			on(name: string, fn: () => void) {
				this.events.set(name, fn);
			}
			loadFile(file: string) {
				this.loaded = file;
				return Promise.resolve();
			}
			loadURL(url: string) {
				this.loaded = url;
				return Promise.resolve();
			}
			show() {
				this.shown = true;
			}
			focus() {
				this.focused = true;
			}
			isDestroyed() {
				return this.destroyed;
			}
			isMinimized() {
				return false;
			}
		}
		const openedExternal: string[] = [];
		const manager = createAppWindowManager({
			BrowserWindow: MockWindow as never,
			distDir: "/dist",
			preloadPath: "/electron/preload.cjs",
			shell: { openExternal: async (url: string) => openedExternal.push(url) },
			path: { join: join as never, resolve: ((...parts: string[]) => join(...parts)) as never },
			log: () => {},
		});
		const input = { appId: ID_A, name: "My App", renderer: "html", content: "<h1>v1</h1>", rev: 0, versionCount: 2 };
		const first = manager.openWindow(input);
		expect(first.ok).toBe(true);
		expect(created.length).toBe(1);
		const win = created[0]!;
		expect(win.options.title).toBe("MusePi · My App");
		expect(win.options.width).toBe(1100);
		expect(win.options.height).toBe(760);
		expect(win.options.minWidth).toBe(520);
		expect(win.options.minHeight).toBe(400);
		expect(win.options.frame).not.toBe(false);
		expect(win.options.titleBarStyle).toBeUndefined();
		expect(win.options.webPreferences).toMatchObject({
			preload: "/electron/preload.cjs",
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
		});
		expect(String(win.loaded)).toContain("app-window.html");
		win.webContents.windowOpenHandler?.({ url: "https://example.com/x" });
		expect(openedExternal).toEqual(["https://example.com/x"]);
		expect(win.webContents.windowOpenHandler?.({ url: "https://example.com/x" })).toEqual({ action: "deny" });
		expect(manager.payloadFor(win.webContents)).toMatchObject({ appId: ID_A, content: "<h1>v1</h1>" });
		win.events.get("ready-to-show")?.();
		expect(win.shown && win.focused).toBe(true);

		const second = manager.openWindow({ ...input, content: "<h1>v2</h1>", rev: 1 });
		expect(second).toMatchObject({ ok: true, updated: true, windowId: win.id });
		expect(created.length).toBe(1);
		expect(win.webContents.sent.at(-1)).toEqual({
			channel: "app-window:payload",
			payload: expect.objectContaining({ content: "<h1>v2</h1>", rev: 1 }),
		});
		expect(manager.payloadFor(win.webContents)).toMatchObject({ content: "<h1>v2</h1>" });
		expect(manager.openWindow({ ...input, appId: "bad" })).toEqual({ ok: false, error: "invalid-request" });
		win.events.get("closed")?.();
		win.destroyed = true;
		expect(manager.payloadFor(win.webContents)).toBeNull();
		expect(manager.listWindows()).toEqual([]);
	});

	it("registers app-install IPC handlers and the preload/main bridge channels", async () => {
		const env = setup("linux");
		const handlers = new Map<string, (event: unknown, arg?: unknown) => unknown>();
		const ipcMain = {
			handle(channel: string, fn: (event: unknown, arg?: unknown) => unknown) {
				handlers.set(channel, fn);
			},
		};
		const windows = {
			openWindow: (input: { appId: string }) => ({ ok: true, appId: input.appId }),
			payloadFor: () => ({ appId: ID_A, content: "x" }),
		};
		const registered = runtime.registerAppInstallIpc({ ipcMain, installer: env.installer, windows });
		expect(registered).toContain("app-install:list");
		expect(registered).toContain("app-install:open-window");
		expect(
			await handlers.get("app-install:install")?.({}, { id: ID_A, name: "Notes", iconPng: new Uint8Array([1]) }),
		).toMatchObject({
			ok: true,
		});
		const listed = await handlers.get("app-install:list")?.({});
		expect(listed).toMatchObject({
			available: true,
			canDesktop: true,
			apps: [expect.objectContaining({ id: ID_A, name: "Notes", desktop: false })],
		});
		expect(await handlers.get("app-install:add-to-desktop")?.({}, ID_A)).toMatchObject({ ok: true });
		expect(await handlers.get("app-install:window-payload")?.({ sender: {} })).toEqual({ appId: ID_A, content: "x" });
		expect(await handlers.get("app-install:open-window")?.({}, { appId: "bad" })).toEqual({
			ok: false,
			error: "invalid-request",
		});

		const mainSource = readFileSync(new URL("../electron/main.cjs", import.meta.url), "utf8");
		expect(mainSource).toContain("registerAppInstallIpc");
		expect(mainSource).toContain("appLinks.flush()");
		expect(mainSource).toContain("deliverDeepLink");
		expect(mainSource).toContain('mainWindow.webContents.send("app:open"');
		const preloadSource = readFileSync(new URL("../electron/preload.cjs", import.meta.url), "utf8");
		for (const channel of [
			"app-install:list",
			"app-install:install",
			"app-install:uninstall",
			"app-install:add-to-desktop",
			"app-install:remove-from-desktop",
			"app-install:cleanup",
			"app-install:open-window",
			"app-install:window-payload",
			"app:open",
			"app-window:payload",
		]) {
			expect(preloadSource).toContain(channel);
		}
	});
});
