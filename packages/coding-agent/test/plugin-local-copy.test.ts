import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { PluginManager } from "../src/extensibility/plugins/management/manager";

let tempHome = "";
let restoreHome: (() => Promise<void>) | undefined;
const extraDirs: string[] = [];

beforeEach(async () => {
	tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-local-copy-home-"));
	const prev = process.env.HOME;
	const prevUser = process.env.USERPROFILE;
	const prevCfg = process.env.PI_CODING_AGENT_DIR;
	process.env.HOME = tempHome;
	process.env.USERPROFILE = tempHome;
	process.env.PI_CODING_AGENT_DIR = path.join(tempHome, ".musepi", "agent");
	restoreHome = async () => {
		if (prev === undefined) delete process.env.HOME;
		else process.env.HOME = prev;
		if (prevUser === undefined) delete process.env.USERPROFILE;
		else process.env.USERPROFILE = prevUser;
		if (prevCfg === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = prevCfg;
		await fs.rm(tempHome, { recursive: true, force: true });
	};
});

afterEach(async () => {
	await Promise.all(extraDirs.splice(0).map(d => fs.rm(d, { recursive: true, force: true })));
	if (restoreHome) await restoreHome();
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
});
