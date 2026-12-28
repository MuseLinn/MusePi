import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as nodeFs from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as piUtils from "@musepi/pi-utils";
import { PluginManager } from "../src/extensibility/plugins/management/manager";

let tempHome = "";
let pluginsDir = "";
let spies: Array<{ mockRestore(): void }> = [];
const extraDirs: string[] = [];

beforeEach(async () => {
	tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-local-copy-home-"));
	pluginsDir = path.join(tempHome, ".musepi", "plugins");
	spies = [
		spyOn(piUtils, "getPluginsDir").mockReturnValue(pluginsDir),
		spyOn(piUtils, "getPluginsNodeModules").mockReturnValue(path.join(pluginsDir, "node_modules")),
		spyOn(piUtils, "getPluginsPackageJson").mockReturnValue(path.join(pluginsDir, "package.json")),
		spyOn(piUtils, "getPluginsLockfile").mockReturnValue(path.join(pluginsDir, "musepi-plugins.lock.json")),
	];
});

afterEach(async () => {
	for (const spy of spies.splice(0)) spy.mockRestore();
	await Promise.all(extraDirs.splice(0).map(d => fs.rm(d, { recursive: true, force: true })));
	await fs.rm(tempHome, { recursive: true, force: true });
});

describe("PluginManager local copy install", () => {
	it("copies a local plugin excluding node_modules/.git and survives source deletion", async () => {
		const sourceDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-local-plugin-src-"));
		extraDirs.push(sourceDir);
		await Bun.write(
			path.join(sourceDir, "package.json"),
			JSON.stringify({ name: "demo-copied-plugin", version: "1.0.0", description: "Local copy test" }),
		);
		await Bun.write(path.join(sourceDir, "index.js"), "export default () => {};\n");
		await fs.mkdir(path.join(sourceDir, "node_modules", "ignored-pkg"), { recursive: true });
		await Bun.write(path.join(sourceDir, "node_modules", "ignored-pkg", "index.js"), "ignored\n");
		await fs.mkdir(path.join(sourceDir, ".git"), { recursive: true });
		await Bun.write(path.join(sourceDir, ".git", "HEAD"), "ref: refs/heads/main\n");

		const manager = new PluginManager(sourceDir);
		const installed = await manager.installLocal(sourceDir);

		const stat = await fs.lstat(installed.path);
		expect(stat.isSymbolicLink()).toBe(false);
		expect(stat.isDirectory()).toBe(true);
		expect(await Bun.file(path.join(installed.path, "index.js")).exists()).toBe(true);
		expect(await Bun.file(path.join(installed.path, "node_modules", "ignored-pkg", "index.js")).exists()).toBe(false);
		expect(await Bun.file(path.join(installed.path, ".git", "HEAD")).exists()).toBe(false);

		// Deleting the source directory leaves the managed copy working.
		await fs.rm(sourceDir, { recursive: true, force: true });
		const listed = await manager.list();
		expect(listed.some(p => p.name === "demo-copied-plugin" && p.enabled)).toBe(true);

		// Uninstalling deletes only the managed copy.
		await manager.uninstall("demo-copied-plugin");
		expect(
			await fs.lstat(installed.path).then(
				() => true,
				() => false,
			),
		).toBe(false);
		expect((await manager.list()).some(p => p.name === "demo-copied-plugin")).toBe(false);
	});

	it("uninstalling a linked plugin unlinks the symlink without deleting the source directory", async () => {
		const sourceDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-local-plugin-link-"));
		extraDirs.push(sourceDir);
		await Bun.write(
			path.join(sourceDir, "package.json"),
			JSON.stringify({ name: "demo-linked-plugin", version: "1.0.0" }),
		);
		await Bun.write(path.join(sourceDir, "index.js"), "export default () => {};\n");

		const manager = new PluginManager(sourceDir);
		await manager.link(sourceDir);
		await manager.uninstall("demo-linked-plugin");

		expect(await Bun.file(path.join(sourceDir, "index.js")).exists()).toBe(true);
		expect((await manager.list()).some(p => p.name === "demo-linked-plugin")).toBe(false);
	});

	it("replaces an existing copy or symlink cleanly without touching symlink target", async () => {
		const targetDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-local-symlink-src-"));
		const v2Dir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-local-v2-src-"));
		extraDirs.push(targetDir, v2Dir);
		await Bun.write(
			path.join(targetDir, "package.json"),
			JSON.stringify({ name: "demo-swap-plugin", version: "1.0.0" }),
		);
		await Bun.write(path.join(targetDir, "old.txt"), "keep-me");
		await Bun.write(path.join(v2Dir, "package.json"), JSON.stringify({ name: "demo-swap-plugin", version: "2.0.0" }));
		await Bun.write(path.join(v2Dir, "new.txt"), "v2");

		const manager = new PluginManager(v2Dir);
		await manager.link(targetDir);
		const installed = await manager.installLocal(v2Dir);

		expect((await fs.lstat(installed.path)).isSymbolicLink()).toBe(false);
		expect(await Bun.file(path.join(installed.path, "new.txt")).exists()).toBe(true);
		expect(await Bun.file(path.join(targetDir, "old.txt")).exists()).toBe(true);

		await Bun.write(path.join(v2Dir, "package.json"), JSON.stringify({ name: "demo-swap-plugin", version: "2.0.1" }));
		await Bun.write(path.join(v2Dir, "newer.txt"), "v2.0.1");
		const upgraded = await manager.installLocal(v2Dir);
		expect(upgraded.version).toBe("2.0.1");
		expect(await Bun.file(path.join(upgraded.path, "newer.txt")).exists()).toBe(true);
		const leftovers = (await fs.readdir(path.dirname(upgraded.path))).filter(n => n.startsWith(".musepi-"));
		expect(leftovers).toEqual([]);
	});

	it("preserves existing files and cleans up staging dir when rename throws EBUSY", async () => {
		const sourceDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-local-busy-src-"));
		extraDirs.push(sourceDir);
		await Bun.write(
			path.join(sourceDir, "package.json"),
			JSON.stringify({ name: "demo-busy-plugin", version: "1.0.0" }),
		);
		await Bun.write(path.join(sourceDir, "keep.txt"), "intact");

		const manager = new PluginManager(sourceDir);
		const initial = await manager.installLocal(sourceDir);
		await Bun.write(
			path.join(sourceDir, "package.json"),
			JSON.stringify({ name: "demo-busy-plugin", version: "1.1.0" }),
		);

		const busyErr = Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
		const renameSpy = spyOn(nodeFs.promises, "rename").mockRejectedValueOnce(busyErr);
		try {
			await expect(manager.installLocal(sourceDir)).rejects.toThrow(/EBUSY/);
		} finally {
			renameSpy.mockRestore();
		}

		expect(await Bun.file(path.join(initial.path, "keep.txt")).text()).toBe("intact");
		const pkg = (await Bun.file(path.join(initial.path, "package.json")).json()) as { version: string };
		expect(pkg.version).toBe("1.0.0");
		const leftovers = (await fs.readdir(path.dirname(initial.path))).filter(n => n.startsWith(".musepi-"));
		expect(leftovers).toEqual([]);
	});

	it("rolls back backup when moving staged directory into place fails", async () => {
		const sourceDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-local-rollback-src-"));
		extraDirs.push(sourceDir);
		await Bun.write(
			path.join(sourceDir, "package.json"),
			JSON.stringify({ name: "demo-rollback-plugin", version: "1.0.0" }),
		);
		await Bun.write(path.join(sourceDir, "orig.txt"), "original");

		const manager = new PluginManager(sourceDir);
		const initial = await manager.installLocal(sourceDir);
		await Bun.write(
			path.join(sourceDir, "package.json"),
			JSON.stringify({ name: "demo-rollback-plugin", version: "2.0.0" }),
		);

		const realRename = nodeFs.promises.rename.bind(nodeFs.promises);
		let calls = 0;
		const renameSpy = spyOn(nodeFs.promises, "rename").mockImplementation(async (oldPath, newPath) => {
			calls += 1;
			if (calls === 2) throw Object.assign(new Error("EXDEV: cross-device link"), { code: "EXDEV" });
			return realRename(oldPath, newPath);
		});
		try {
			await expect(manager.installLocal(sourceDir)).rejects.toThrow(/EXDEV/);
		} finally {
			renameSpy.mockRestore();
		}

		expect(await Bun.file(path.join(initial.path, "orig.txt")).text()).toBe("original");
		const leftovers = (await fs.readdir(path.dirname(initial.path))).filter(n => n.startsWith(".musepi-"));
		expect(leftovers).toEqual([]);
	});
});
