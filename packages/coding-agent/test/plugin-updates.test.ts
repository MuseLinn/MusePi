import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	checkInstalledPluginUpdates,
	upgradeInstalledPlugin,
} from "../src/extensibility/plugins/management/plugin-updates";
import type { InstalledPlugin } from "../src/extensibility/plugins/runtime/types";

const tempDirs: string[] = [];

function makePluginsRoot(
	dependencies: Record<string, string>,
	packages: Record<string, { version: string; bunTag?: string }>,
	bunLock?: string,
): { pluginsDir: string; packageJsonPath: string; nodeModulesDir: string } {
	const pluginsDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-plugin-updates-"));
	tempDirs.push(pluginsDir);
	const packageJsonPath = path.join(pluginsDir, "package.json");
	const nodeModulesDir = path.join(pluginsDir, "node_modules");
	fs.mkdirSync(nodeModulesDir, { recursive: true });
	fs.writeFileSync(packageJsonPath, JSON.stringify({ name: "plugins", private: true, dependencies }, null, 2));
	if (bunLock) {
		fs.writeFileSync(path.join(pluginsDir, "bun.lock"), bunLock);
	}
	for (const [name, meta] of Object.entries(packages)) {
		const pkgDir = path.join(nodeModulesDir, name);
		fs.mkdirSync(pkgDir, { recursive: true });
		fs.writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name, version: meta.version }, null, 2));
		if (meta.bunTag) {
			fs.writeFileSync(path.join(pkgDir, ".bun-tag"), meta.bunTag);
		}
	}
	return { pluginsDir, packageJsonPath, nodeModulesDir };
}

function fakeInstalled(name: string, version: string): InstalledPlugin {
	return {
		name,
		version,
		path: `/fake/${name}`,
		manifest: { version },
		enabledFeatures: null,
		enabled: true,
	};
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("checkInstalledPluginUpdates", () => {
	test("detects npm update, marks exact pin, and skips marketplace/local/tarball", async () => {
		const env = makePluginsRoot(
			{
				"musepi-re-craft-studio": "^1.2.3",
				"@musepi/plugin-pinned": "2.0.0",
				"market-plugin": "^1.0.0",
				"local-dir": "file:../local-dir",
				"dev-link": "link:../dev-link",
				"ws-plugin": "workspace:*",
				"remote-tgz": "https://example.com/pkg-1.0.0.tgz",
			},
			{
				"musepi-re-craft-studio": { version: "1.2.3" },
				"@musepi/plugin-pinned": { version: "2.0.0" },
				"market-plugin": { version: "1.0.0" },
				"local-dir": { version: "0.1.0" },
				"dev-link": { version: "0.1.0" },
				"ws-plugin": { version: "0.1.0" },
				"remote-tgz": { version: "1.0.0" },
			},
		);

		const requestedUrls: string[] = [];
		const fetchImpl = (async (url: string | URL | Request) => {
			const href = String(url);
			requestedUrls.push(href);
			if (href.endsWith("/musepi-re-craft-studio/latest")) {
				return new Response(JSON.stringify({ version: "1.2.4" }), { status: 200 });
			}
			if (href.endsWith("/@musepi%2Fplugin-pinned/latest")) {
				return new Response(JSON.stringify({ version: "2.1.0" }), { status: 200 });
			}
			return new Response("not found", { status: 404 });
		}) as typeof fetch;

		const res = await checkInstalledPluginUpdates({
			...env,
			marketplaceNames: new Set(["market-plugin"]),
			registries: ["https://registry.npmjs.org/"],
			fetchImpl,
		});

		expect([...requestedUrls].sort()).toEqual([
			"https://registry.npmjs.org/@musepi%2Fplugin-pinned/latest",
			"https://registry.npmjs.org/musepi-re-craft-studio/latest",
		]);
		expect(res.updates).toHaveLength(2);

		const pinned = res.updates.find(u => u.name === "@musepi/plugin-pinned")!;
		expect(pinned.source).toBe("npm");
		expect(pinned.pinned).toBe(true);
		expect(pinned.updateAvailable).toBe(true);
		expect(pinned.installedVersion).toBe("2.0.0");
		expect(pinned.latestVersion).toBe("2.1.0");
		expect(pinned.targetSpec).toBe("@musepi/plugin-pinned@2.1.0");

		const craft = res.updates.find(u => u.name === "musepi-re-craft-studio")!;
		expect(craft.source).toBe("npm");
		expect(craft.pinned).toBeUndefined();
		expect(craft.updateAvailable).toBe(true);
		expect(craft.installedVersion).toBe("1.2.3");
		expect(craft.latestVersion).toBe("1.2.4");
		expect(craft.targetSpec).toBe("musepi-re-craft-studio@1.2.4");
	});

	test("Git plugin queries GitHub API / ls-remote and NEVER npm even when same name exists", async () => {
		const env = makePluginsRoot(
			{
				"dual-source-plugin": "github:MuseLinn/dual-source-plugin#main",
				"sha-pinned-plugin": "git+https://github.com/MuseLinn/sha-pinned-plugin.git#abcdef1234567890",
				"gitlab-plugin": "gitlab:group/gitlab-plugin#main",
			},
			{
				"dual-source-plugin": { version: "1.0.0", bunTag: "github:MuseLinn/dual-source-plugin#111111111111" },
				"sha-pinned-plugin": { version: "1.0.0", bunTag: "abcdef1234567890" },
				"gitlab-plugin": { version: "1.0.0" },
			},
			`{
  "packages": {
    "gitlab-plugin": ["gitlab-plugin@git+https://gitlab.com/group/gitlab-plugin.git#aaaaaaa", {}, ""]
  }
}`,
		);

		const requestedUrls: string[] = [];
		const lsRemoteCalls: Array<{ repo: string; ref?: string }> = [];
		const fetchImpl = (async (url: string | URL | Request) => {
			const href = String(url);
			requestedUrls.push(href);
			if (href === "https://api.github.com/repos/MuseLinn/dual-source-plugin/commits/main") {
				return new Response(JSON.stringify({ sha: "2222222222222222222222222222222222222222" }), {
					status: 200,
				});
			}
			throw new Error(`Unexpected HTTP request: ${href}`);
		}) as typeof fetch;

		const res = await checkInstalledPluginUpdates({
			...env,
			marketplaceNames: new Set(),
			registries: ["https://registry.npmjs.org/"],
			fetchImpl,
			gitLsRemote: async (repo, ref) => {
				lsRemoteCalls.push({ repo, ref });
				return "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
			},
		});

		expect(requestedUrls).toEqual(["https://api.github.com/repos/MuseLinn/dual-source-plugin/commits/main"]);
		expect(requestedUrls.some(u => u.includes("npmjs.org"))).toBe(false);
		expect(lsRemoteCalls).toEqual([{ repo: "https://gitlab.com/group/gitlab-plugin", ref: "main" }]);

		const github = res.updates.find(u => u.name === "dual-source-plugin")!;
		expect(github.source).toBe("git");
		expect(github.currentCommit).toBe("1111111");
		expect(github.latestCommit).toBe("2222222");
		expect(github.updateAvailable).toBe(true);
		expect(github.targetSpec).toBe("github:MuseLinn/dual-source-plugin#main");

		const pinnedSha = res.updates.find(u => u.name === "sha-pinned-plugin")!;
		expect(pinnedSha.source).toBe("git");
		expect(pinnedSha.pinned).toBe(true);
		expect(pinnedSha.updateAvailable).toBe(false);

		const gitlab = res.updates.find(u => u.name === "gitlab-plugin")!;
		expect(gitlab.source).toBe("git");
		expect(gitlab.currentCommit).toBe("aaaaaaa");
		expect(gitlab.latestCommit).toBe("bbbbbbb");
		expect(gitlab.updateAvailable).toBe(true);
	});

	test("reports up-to-date when npm version or git commit matches remote", async () => {
		const env = makePluginsRoot(
			{
				"same-npm": "^1.2.4",
				"same-git": "github:MuseLinn/same-git",
			},
			{
				"same-npm": { version: "1.2.4" },
				"same-git": { version: "1.0.0", bunTag: "deadbeef123456" },
			},
		);

		const res = await checkInstalledPluginUpdates({
			...env,
			marketplaceNames: new Set(),
			registries: ["https://registry.npmjs.org/"],
			fetchImpl: (async (url: string | URL | Request) => {
				const href = String(url);
				if (href.endsWith("/same-npm/latest")) {
					return new Response(JSON.stringify({ version: "1.2.4" }), { status: 200 });
				}
				return new Response(JSON.stringify({ sha: "deadbeef1234567890abcdef" }), { status: 200 });
			}) as typeof fetch,
		});

		expect(res.updates.every(u => !u.updateAvailable)).toBe(true);
	});
});

describe("upgradeInstalledPlugin", () => {
	test("upgrades npm and Git plugins strictly along their recorded source", async () => {
		const env = makePluginsRoot(
			{
				"npm-pkg": "^1.2.3",
				"git-pkg": "github:MuseLinn/git-pkg#main",
				"sha-pkg": "github:MuseLinn/sha-pkg#abcdef123456",
				"local-pkg": "file:../local-pkg",
			},
			{},
		);

		const installedSpecs: string[] = [];
		const manager = {
			install: async (spec: string) => {
				installedSpecs.push(spec);
				return fakeInstalled(spec.split("@")[0] ?? spec, "1.2.4");
			},
		};

		await upgradeInstalledPlugin(manager, "npm-pkg", {
			...env,
			targetVersion: "1.2.4",
			marketplaceNames: new Set(),
		});
		await upgradeInstalledPlugin(manager, "git-pkg", {
			...env,
			marketplaceNames: new Set(),
		});

		expect(installedSpecs).toEqual(["npm-pkg@1.2.4", "github:MuseLinn/git-pkg#main"]);

		await expect(upgradeInstalledPlugin(manager, "sha-pkg", { ...env, marketplaceNames: new Set() })).rejects.toThrow(
			"pinned to commit",
		);
		await expect(
			upgradeInstalledPlugin(manager, "local-pkg", { ...env, marketplaceNames: new Set() }),
		).rejects.toThrow("cannot be upgraded automatically");
		await expect(
			upgradeInstalledPlugin(manager, "unmanaged-pkg", { ...env, marketplaceNames: new Set() }),
		).rejects.toThrow("no remote npm/Git dependency entry");
	});
});
