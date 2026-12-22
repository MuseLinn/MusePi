/**
 * Routing tests for `omp plugin install <local-path>` (#1945).
 *
 * Local directory installs default to copy (`PluginManager.installLocal`),
 * while `omp plugin link <local-path>` keeps the explicit symlink dev path.
 *
 * `flags.json` is set everywhere so the renderer takes the JSON branch and
 * avoids the theme (`runPluginCommand` does not initialize the theme on its
 * own — `commands/plugin.ts` does).
 */
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { runPluginCommand } from "@musepi/pi-coding-agent/cli/plugin-cli";
import { PluginManager } from "@musepi/pi-coding-agent/extensibility/plugins/management/manager";
import { MarketplaceManager } from "@musepi/pi-coding-agent/extensibility/plugins/marketplace";
import type { InstalledPlugin } from "@musepi/pi-coding-agent/extensibility/plugins/runtime/types";
import * as piUtils from "@musepi/pi-utils";
import { removeWithRetries } from "@musepi/pi-utils";
import { initThemeSync } from "../src/render/theme/theme";

const FAKE_INSTALLED: InstalledPlugin = {
	name: "kimi-datasource",
	version: "1.0.0",
	path: "/tmp/fake/plugins/node_modules/kimi-datasource",
	manifest: { version: "1.0.0" },
	enabledFeatures: null,
	enabled: true,
};

async function createLocalPlugin(root: string): Promise<string> {
	const localPlugin = path.join(root, "kimi-datasource");
	await fs.mkdir(localPlugin, { recursive: true });
	await Bun.write(
		path.join(localPlugin, "package.json"),
		JSON.stringify({
			name: "kimi-datasource",
			version: "1.0.0",
			omp: { extensions: ["./src/extension.ts"] },
		}),
	);
	return localPlugin;
}

describe("runPluginCommand({ action: 'install', args: [<local>] })", () => {
	let tmpRoot: string;

	beforeEach(async () => {
		tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "omp-plugin-install-local-"));
		const pluginsDir = path.join(tmpRoot, "plugins");
		await fs.mkdir(path.join(pluginsDir, "node_modules"), { recursive: true });

		spyOn(piUtils, "getPluginsDir").mockReturnValue(pluginsDir);
		spyOn(piUtils, "getPluginsNodeModules").mockReturnValue(path.join(pluginsDir, "node_modules"));
		spyOn(piUtils, "getPluginsPackageJson").mockReturnValue(path.join(pluginsDir, "package.json"));
		spyOn(piUtils, "getPluginsLockfile").mockReturnValue(path.join(tmpRoot, "musepi-plugins.lock.json"));
		spyOn(piUtils, "getProjectDir").mockReturnValue(tmpRoot);
		spyOn(piUtils, "getProjectPluginOverridesPath").mockReturnValue(path.join(tmpRoot, "plugin-overrides.json"));
		// runPluginCommand always builds a MarketplaceManager to enumerate
		// registered marketplaces. Stub the registry list so classification has
		// no marketplace candidates to confuse local paths with.
		spyOn(MarketplaceManager.prototype, "listMarketplaces").mockResolvedValue([]);

		// Swallow CLI output so test logs stay clean.
		spyOn(console, "log").mockImplementation(() => undefined);
		spyOn(console, "error").mockImplementation(() => undefined);
		// The non-JSON branches print through the theme, and `runPluginCommand`
		// does not initialize it (the command wrapper does). Do it here so one
		// test can exercise the human-readable path the terminal user sees.
		initThemeSync();
	});
	afterEach(async () => {
		// Restore every spy installed in beforeEach plus the per-test
		// linkSpy/installSpy/console spies. Without this, the piUtils.*
		// stubs leak into sibling test files (e.g. marketplace/manager.test.ts
		// breaks because listMarketplaces() still returns []).
		mock.restore();
		await removeWithRetries(tmpRoot);
	});

	for (const spec of [".", "./pkg", "../pkg", "/abs/pkg", "~/pkg"]) {
		test(`dispatches ${JSON.stringify(spec)} to installLocal() instead of link() or install()`, async () => {
			const installLocalSpy = spyOn(PluginManager.prototype, "installLocal").mockResolvedValue(FAKE_INSTALLED);
			const linkSpy = spyOn(PluginManager.prototype, "link").mockResolvedValue(FAKE_INSTALLED);
			const installSpy = spyOn(PluginManager.prototype, "install").mockResolvedValue(FAKE_INSTALLED);
			try {
				await runPluginCommand({ action: "install", args: [spec], flags: { json: true } });
				expect(installLocalSpy).toHaveBeenCalledTimes(1);
				expect(installLocalSpy.mock.calls[0]?.[0]).toBe(spec);
				expect(linkSpy).not.toHaveBeenCalled();
				expect(installSpy).not.toHaveBeenCalled();
			} finally {
				installLocalSpy.mockRestore();
				linkSpy.mockRestore();
				installSpy.mockRestore();
			}
		});
	}

	test("npm-style spec still dispatches to install(), not link()", async () => {
		// Guard against an overly-eager local detector: a bare package name with
		// no path-like prefix must continue down the npm path.
		const linkSpy = spyOn(PluginManager.prototype, "link").mockResolvedValue(FAKE_INSTALLED);
		const installSpy = spyOn(PluginManager.prototype, "install").mockResolvedValue(FAKE_INSTALLED);
		try {
			await runPluginCommand({ action: "install", args: ["some-pkg"], flags: { json: true } });
			expect(installSpy).toHaveBeenCalledTimes(1);
			expect(installSpy.mock.calls[0]?.[0]).toBe("some-pkg");
			expect(linkSpy).not.toHaveBeenCalled();
		} finally {
			linkSpy.mockRestore();
			installSpy.mockRestore();
		}
	});

	test("absolute tarball dispatches to install() instead of linking it as a directory", async () => {
		const tarball = path.join(tmpRoot, "cordis-distribution-1.2.3.tgz");
		const linkSpy = spyOn(PluginManager.prototype, "link").mockResolvedValue(FAKE_INSTALLED);
		const installSpy = spyOn(PluginManager.prototype, "install").mockResolvedValue(FAKE_INSTALLED);
		try {
			await runPluginCommand({ action: "install", args: [tarball], flags: { json: true } });
			expect(installSpy).toHaveBeenCalledTimes(1);
			expect(installSpy.mock.calls[0]?.[0]).toBe(tarball);
			expect(linkSpy).not.toHaveBeenCalled();
		} finally {
			linkSpy.mockRestore();
			installSpy.mockRestore();
		}
	});

	test("--dry-run on a local path neither links, copies, nor installs", async () => {
		const installLocalSpy = spyOn(PluginManager.prototype, "installLocal").mockResolvedValue(FAKE_INSTALLED);
		const linkSpy = spyOn(PluginManager.prototype, "link").mockResolvedValue(FAKE_INSTALLED);
		const installSpy = spyOn(PluginManager.prototype, "install").mockResolvedValue(FAKE_INSTALLED);
		try {
			await runPluginCommand({ action: "install", args: ["."], flags: { dryRun: true, json: true } });
			expect(installLocalSpy).not.toHaveBeenCalled();
			expect(linkSpy).not.toHaveBeenCalled();
			expect(installSpy).not.toHaveBeenCalled();
		} finally {
			installLocalSpy.mockRestore();
			linkSpy.mockRestore();
			installSpy.mockRestore();
		}
	});

	test("real local plugin directory: install copies it into managed node_modules", async () => {
		// End-to-end: stage a real plugin folder, route through plugin-cli
		// (no spies on PluginManager.installLocal), and verify a managed copy
		// + lockfile entry (use `plugin link` for symlinks).
		const localPlugin = await createLocalPlugin(tmpRoot);

		await runPluginCommand({ action: "install", args: [localPlugin], flags: { json: true } });

		const targetDir = path.join(tmpRoot, "plugins", "node_modules", "kimi-datasource");
		const stat = await fs.lstat(targetDir);
		expect(stat.isSymbolicLink()).toBe(false);
		expect(stat.isDirectory()).toBe(true);

		const lock = await Bun.file(path.join(tmpRoot, "musepi-plugins.lock.json")).json();
		expect(lock.plugins["kimi-datasource"]).toEqual({
			version: "1.0.0",
			enabledFeatures: null,
			enabled: true,
		});
	});
	test("list --json includes linked local plugin without package dependencies", async () => {
		const localPlugin = await createLocalPlugin(tmpRoot);
		const output: string[] = [];
		spyOn(console, "log").mockImplementation(message => {
			output.push(String(message));
		});
		spyOn(MarketplaceManager.prototype, "listInstalledPlugins").mockResolvedValue([]);

		await runPluginCommand({ action: "link", args: [localPlugin], flags: { json: true } });
		output.length = 0;
		await runPluginCommand({ action: "list", args: [], flags: { json: true } });

		const listed = JSON.parse(output.join("\n")) as { npm: InstalledPlugin[] };
		expect(listed.npm.map(plugin => plugin.name)).toContain("kimi-datasource");
	});

	test("doctor --fix preserves linked local plugin state without package dependencies", async () => {
		await Bun.write(
			path.join(tmpRoot, "plugins", "package.json"),
			JSON.stringify({ name: "omp-plugins", private: true, dependencies: {} }),
		);
		const localPlugin = await createLocalPlugin(tmpRoot);
		const manager = new PluginManager(tmpRoot);

		await manager.link(localPlugin);
		const checks = await manager.doctor({ fix: true });

		expect(checks.find(check => check.name === "orphan:kimi-datasource")).toBeUndefined();
		const lock = await Bun.file(path.join(tmpRoot, "musepi-plugins.lock.json")).json();
		expect(lock.plugins["kimi-datasource"]).toEqual({
			version: "1.0.0",
			enabledFeatures: null,
			enabled: true,
		});
		expect((await manager.list()).map(plugin => plugin.name)).toContain("kimi-datasource");
	});

	test("prints the capability report -- formats included -- after a link", async () => {
		// The CLI is the second install surface: without this line a terminal
		// user learns nothing about what the package brought, while the desktop
		// dialog already says it. The fixture declares an omp extension, so the
		// report has both a verdict and a format to speak about.
		const localPlugin = await createLocalPlugin(tmpRoot);
		const output: string[] = [];
		spyOn(console, "log").mockImplementation(message => {
			output.push(String(message));
		});

		await runPluginCommand({ action: "link", args: [localPlugin], flags: {} });

		const text = output.join("\n");
		expect(text).toContain("安装完成");
		expect(text).toContain("pi/omp");
	});
});
