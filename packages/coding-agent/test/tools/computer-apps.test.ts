import { afterAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
	annotateRunning,
	type DesktopApp,
	desktopEntryName,
	launchCommand,
	listInstalledApps,
	resolveApp,
	resolveDirectLaunchTarget,
} from "../../src/tools/computer/apps";

const app = (name: string, id = `/apps/${name}`): DesktopApp => ({ name, id, path: id, kind: "shortcut" });

describe("installed app discovery", () => {
	it("reads Start Menu shortcuts and names them without the extension", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-apps-"));
		const programs = path.join(root, "Microsoft", "Windows", "Start Menu", "Programs");
		await fs.mkdir(programs, { recursive: true });
		await fs.writeFile(path.join(programs, "Notion.lnk"), "");
		await fs.writeFile(path.join(programs, "notes.txt"), "");
		await fs.mkdir(path.join(programs, "Tools"), { recursive: true });
		await fs.writeFile(path.join(programs, "Tools", "Terminal.exe"), "");

		const apps = await listInstalledApps({ platform: "win32", env: { ProgramData: root }, home: root });
		expect(apps.map(entry => entry.name)).toEqual(["Notion", "Terminal"]);
		expect(apps.every(entry => entry.kind === "shortcut")).toBe(true);

		const missing = await listInstalledApps({
			platform: "win32",
			env: { ProgramData: path.join(root, "nope") },
			home: root,
		});
		expect(missing).toEqual([]);
	});

	it("discovers WindowsApps execution aliases and system tools without duplicating names", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-apps-aliases-"));
		const local = path.join(root, "Local");
		const windowsApps = path.join(local, "Microsoft", "WindowsApps");
		const programs = path.join(root, "ProgramData", "Microsoft", "Windows", "Start Menu", "Programs");
		const systemRoot = path.join(root, "Windows");
		await fs.mkdir(path.join(windowsApps, "SomePackage_123", "Nested"), { recursive: true });
		await fs.mkdir(programs, { recursive: true });
		await fs.mkdir(path.join(systemRoot, "System32"), { recursive: true });
		await fs.writeFile(path.join(windowsApps, "notepad.exe"), "");
		await fs.writeFile(path.join(windowsApps, "paint.exe"), "");
		await fs.writeFile(path.join(systemRoot, "System32", "notepad.exe"), "");
		await fs.writeFile(path.join(systemRoot, "System32", "calc.exe"), "");
		await fs.writeFile(path.join(programs, "Notepad.lnk"), "");
		const apps = await listInstalledApps({
			platform: "win32",
			env: { LOCALAPPDATA: local, ProgramData: path.join(root, "ProgramData"), SystemRoot: systemRoot },
			home: root,
		});
		// Notepad.lnk keeps the name; aliases/system fallback must not create an ambiguity.
		expect(apps.filter(entry => entry.name.toLowerCase() === "notepad")).toHaveLength(1);
		expect(apps.some(entry => entry.path.toLowerCase().endsWith("paint.exe"))).toBe(true);
		// A system fallback appears when no alias or shortcut carries that name.
		expect(apps.some(entry => entry.name === "Calculator" && entry.path.endsWith("calc.exe"))).toBe(true);
	});

	it("resolves only existing whitelisted direct launch paths", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-apps-direct-"));
		const exe = path.join(root, "Notepad.exe");
		const bat = path.join(root, "script.bat");
		const txt = path.join(root, "note.txt");
		await fs.writeFile(exe, "");
		await fs.writeFile(bat, "");
		await fs.writeFile(txt, "");
		expect(await resolveDirectLaunchTarget(exe, "win32")).toBe(exe);
		expect(await resolveDirectLaunchTarget(bat, "win32")).toBeNull();
		expect(await resolveDirectLaunchTarget(txt, "win32")).toBeNull();
		expect(await resolveDirectLaunchTarget(path.join(root, "missing.exe"), "win32")).toBeNull();
		expect(await resolveDirectLaunchTarget("notepad", "win32")).toBeNull();
	});

	it("prefers the unlocalized Name= in a freedesktop entry", () => {
		expect(desktopEntryName("[Desktop Entry]\nName[zh_CN]=编辑器\nName=Editor\nExec=editor")).toBe("Editor");
		expect(desktopEntryName("[Desktop Entry]\nExec=editor")).toBeNull();
	});
});

describe("launch target resolution", () => {
	it("matches exact id, exact name, then unique case-insensitive name", () => {
		const apps = [app("Notion", "/a/notion.lnk"), app("Visual Studio Code", "/a/code.lnk")];
		expect(resolveApp(apps, "/a/notion.lnk").name).toBe("Notion");
		expect(resolveApp(apps, "Visual Studio Code").id).toBe("/a/code.lnk");
		expect(resolveApp(apps, "notion").id).toBe("/a/notion.lnk");
	});

	it("refuses ambiguity instead of guessing", () => {
		const apps = [app("Terminal", "/a/terminal.lnk"), app("Terminal", "/b/terminal.lnk")];
		expect(() => resolveApp(apps, "terminal")).toThrow(/multiple apps/i);
	});

	it("suggests prefixes when nothing matches", () => {
		expect(() => resolveApp([app("Notion")], "noti")).toThrow(/candidates: Notion/);
	});

	it("uses the platform handler for the resolved path", () => {
		expect(launchCommand("win32", "C:\\x y\\Notion.lnk")).toEqual([
			"cmd.exe",
			"/c",
			"start",
			"",
			"C:\\x y\\Notion.lnk",
		]);
		expect(launchCommand("darwin", "/Applications/Notion.app")).toEqual(["open", "/Applications/Notion.app"]);
		expect(launchCommand("linux", "/usr/share/applications/code.desktop")).toEqual([
			"xdg-open",
			"/usr/share/applications/code.desktop",
		]);
	});
});

afterAll(async () => {
	// Temp roots are small; leaving them to the OS keeps the test free of
	// ordering assumptions about which case created what.
});

describe("running-state annotation", () => {
	it("marks an app whose window is on screen and carries its pid", () => {
		const apps = [app("Visual Studio Code", "/a/code.lnk"), app("Notion", "/a/notion.lnk")];
		const marked = annotateRunning(apps, [{ app: "Visual Studio Code", pid: 4242 }]);
		expect(marked[0]).toMatchObject({ name: "Visual Studio Code", running: true, pid: 4242 });
		expect(marked[1]?.running).toBeUndefined();
	});

	it("folds punctuation and case so window names still match", () => {
		const marked = annotateRunning([app("7-Zip File Manager")], [{ app: "7-Zip File Manager" }]);
		expect(marked[0]?.running).toBe(true);
		expect(marked[0]?.pid).toBeUndefined();
	});

	it("ignores windows with no usable app name", () => {
		const marked = annotateRunning([app("Notion")], [{ app: "" }, { app: "  " }]);
		expect(marked[0]?.running).toBeUndefined();
	});
});
