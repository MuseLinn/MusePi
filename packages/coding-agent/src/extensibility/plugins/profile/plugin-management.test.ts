import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	listPluginManagementPackages,
	mergePluginTrackRows,
	type PluginManagementPackage,
	resolvePluginIcon,
	uninstallIdentityOf,
} from "./plugin-management";

let home: string;
let cwd: string;
let profileDir: string;

/** One inventory row, with every field a real listing would carry. */
function pkg(overrides: Partial<PluginManagementPackage> & { name: string }): PluginManagementPackage {
	return {
		version: "1.0.0",
		path: `/plugins/${overrides.name}`,
		scope: "user",
		enabled: true,
		description: null,
		icon: null,
		tools: 0,
		commands: 0,
		handlers: 0,
		management: "package",
		track: "extension",
		removable: true,
		...overrides,
	};
}

beforeEach(() => {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-plugin-management-home-"));
	cwd = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-plugin-management-cwd-"));
	profileDir = path.join(home, ".musepi", "profiles", "desktop");
});

afterEach(() => {
	fs.rmSync(home, { recursive: true, force: true });
	fs.rmSync(cwd, { recursive: true, force: true });
});

function write(file: string, content: string): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, content, "utf8");
}

function packageJson(name: string, bundle = false, experimental?: unknown): string {
	return JSON.stringify({
		name,
		version: "1.0.0",
		musepi: { extensions: ["./index.ts"], ...(experimental !== undefined ? { experimental } : {}) },
		...(bundle ? { dsh: { bundle: { patch: "./cordis.patch.yml" } } } : {}),
	});
}

describe("plugin management inventory", () => {
	it("merges ordinary packages and bundle selection without losing missing bundles", async () => {
		const pluginsRoot = path.join(home, ".musepi", "plugins");
		write(path.join(pluginsRoot, "node_modules", "@demo", "plain", "package.json"), packageJson("@demo/plain"));
		write(
			path.join(pluginsRoot, "musepi-plugins.lock.json"),
			JSON.stringify({ plugins: { "@demo/plain": { version: "1.0.0", enabled: true, enabledFeatures: null } } }),
		);
		for (const name of ["selected", "optional"]) {
			const fullName = `@demo/${name}`;
			write(path.join(profileDir, "node_modules", "@demo", name, "package.json"), packageJson(fullName, true));
			write(path.join(profileDir, "node_modules", "@demo", name, "cordis.patch.yml"), "[]\n");
		}
		write(
			path.join(profileDir, "package.json"),
			JSON.stringify({ musepi: { profile: { bundles: ["@demo/selected", "@demo/missing"] } } }),
		);

		const rows = await listPluginManagementPackages(cwd, home, "desktop");
		expect(rows.map(row => [row.name, row.management, row.track, row.enabled, row.readable])).toEqual([
			["@demo/plain", "package", "extension", true, undefined],
			["@demo/selected", "bundle", "cordis", true, true],
			["@demo/missing", "bundle", "cordis", true, false],
			["@demo/optional", "bundle", "cordis", false, true],
		]);
		// Every row has a removal path: an ordinary user package, a selected
		// bundle (deselect), a missing selected bundle (deselect), or an installed
		// but unselected bundle (uninstall). None is a dead trash button.
		expect(rows.map(row => row.removable)).toEqual([true, true, true, true]);
	});

	it("propagates only literal experimental true for packages and bundles", async () => {
		const pluginsRoot = path.join(home, ".musepi", "plugins");
		const lock: Record<string, { version: string; enabled: boolean; enabledFeatures: null }> = {};
		for (const [suffix, experimental] of [
			["package-true", true],
			["package-false", false],
			["package-string", "true"],
		] as const) {
			const name = `@demo/${suffix}`;
			write(
				path.join(pluginsRoot, "node_modules", "@demo", suffix, "package.json"),
				packageJson(name, false, experimental),
			);
			lock[name] = { version: "1.0.0", enabled: true, enabledFeatures: null };
		}
		write(path.join(pluginsRoot, "musepi-plugins.lock.json"), JSON.stringify({ plugins: lock }));
		for (const [suffix, experimental] of [
			["bundle-true", true],
			["bundle-false", false],
			["bundle-string", "true"],
		] as const) {
			const name = `@demo/${suffix}`;
			write(
				path.join(profileDir, "node_modules", "@demo", suffix, "package.json"),
				packageJson(name, true, experimental),
			);
			write(path.join(profileDir, "node_modules", "@demo", suffix, "cordis.patch.yml"), "[]\n");
		}
		write(
			path.join(profileDir, "package.json"),
			JSON.stringify({
				musepi: { profile: { bundles: ["@demo/bundle-true", "@demo/bundle-false", "@demo/bundle-string"] } },
			}),
		);

		const rows = await listPluginManagementPackages(cwd, home, "desktop");
		expect(rows.map(row => [row.name, row.experimental])).toEqual([
			["@demo/package-true", true],
			["@demo/package-false", undefined],
			["@demo/package-string", undefined],
			["@demo/bundle-true", true],
			["@demo/bundle-false", undefined],
			["@demo/bundle-string", undefined],
		]);
	});

	it("preserves static declared inventory on Cordis bundle rows", async () => {
		const bundleDir = path.join(profileDir, "node_modules", "@demo", "rich-bundle");
		write(path.join(bundleDir, "package.json"), packageJson("@demo/rich-bundle", true));
		write(path.join(bundleDir, "cordis.patch.yml"), "[]\n");
		write(
			path.join(bundleDir, "skills", "inspect", "SKILL.md"),
			"---\nname: inspect\ndescription: Inspect bundle skill\n---\n\n# Inspect\n",
		);
		write(
			path.join(profileDir, "package.json"),
			JSON.stringify({ musepi: { profile: { bundles: ["@demo/rich-bundle"] } } }),
		);

		const rows = await listPluginManagementPackages(cwd, home, "desktop");
		const row = rows.find(r => r.name === "@demo/rich-bundle");
		expect(row?.management).toBe("bundle");
		expect(row?.declared?.items.skills).toEqual(["inspect"]);
		expect(row?.declared?.skillDetails?.[0]?.description).toBe("Inspect bundle skill");
	});
});

describe("merged two-track plugin list", () => {
	const composed = [
		{
			id: "persona",
			name: "@demo/persona",
			state: "enabled" as const,
			group: false,
			layers: ["profile"],
			pluginPath: "/plugins/persona",
			mountable: true,
		},
		{
			id: "shared",
			name: "shared-pkg",
			state: "conditional" as const,
			group: true,
			layers: ["bundle-a"],
			pluginPath: null,
			mountable: false,
		},
	];

	it("appends extension packages the composition does not cover", () => {
		const rows = mergePluginTrackRows(composed, [pkg({ name: "superpowers" })]);
		expect(rows.map(row => [row.name, row.track, row.state])).toEqual([
			["@demo/persona", "cordis", "enabled"],
			["shared-pkg", "cordis", "conditional"],
			["superpowers", "extension", "enabled"],
		]);
	});

	it("keeps one row per package name and lets the composed row win", () => {
		const rows = mergePluginTrackRows(composed, [pkg({ name: "shared-pkg", enabled: false })]);
		expect(rows).toHaveLength(2);
		const shared = rows.find(row => row.name === "shared-pkg");
		// Bundle selection is the narrower fact: the package can be selected and
		// still have its entries disabled in the lockfile, so the composed row
		// (including its conditional state) is what the row reports.
		expect(shared?.track).toBe("cordis");
		expect(shared?.state).toBe("conditional");
	});

	it("carries a disabled extension package as a disabled row", () => {
		const rows = mergePluginTrackRows([], [pkg({ name: "superpowers", enabled: false })]);
		expect(rows.map(row => [row.id, row.name, row.track, row.state, row.mountable])).toEqual([
			["superpowers", "superpowers", "extension", "disabled", false],
		]);
	});
});

describe("uninstall identity", () => {
	it("carries the marketplace id and scope for a marketplace install", () => {
		const identity = uninstallIdentityOf(
			pkg({ name: "superpowers", marketplace: "superpowers-dev", scope: "user" }),
			"superpowers",
		);
		// Without the marketplace id `plugins.uninstall` removes the npm entry and
		// leaves the registry row pointing at a cache directory that is gone.
		expect(identity).toEqual({
			name: "superpowers",
			marketplace: "superpowers-dev",
			scope: "user",
			management: "package",
		});
	});

	it("names no marketplace for an ordinary package", () => {
		expect(uninstallIdentityOf(pkg({ name: "@demo/plain" }), "@demo/plain")).toEqual({
			name: "@demo/plain",
			management: "package",
		});
	});

	it("falls back to the bare name for a package with no row", () => {
		expect(uninstallIdentityOf(undefined, "@demo/gone")).toEqual({ name: "@demo/gone" });
	});
});

describe("resolvePluginIcon", () => {
	it("resolves contained relative icon files to file URLs and blocks traversal or missing paths", () => {
		const pluginDir = path.join(home, "demo-plugin");
		const iconFile = path.join(pluginDir, "assets", "logo.svg");
		write(iconFile, "<svg xmlns='http://www.w3.org/2000/svg'></svg>");
		const outsideFile = path.join(home, "outside.svg");
		write(outsideFile, "<svg xmlns='http://www.w3.org/2000/svg'></svg>");

		const resolved = resolvePluginIcon(pluginDir, "assets/logo.svg");
		expect(resolved).toMatch(/^file:\/\/\//);
		expect(resolved).toContain("assets/logo.svg");
		expect(resolvePluginIcon(pluginDir, "../outside.svg")).toBeNull();
		expect(resolvePluginIcon(pluginDir, "assets/missing.svg")).toBeNull();
	});

	it("preserves URIs and emoji/short glyphs verbatim", () => {
		const pluginDir = path.join(home, "demo-plugin");
		expect(resolvePluginIcon(pluginDir, "https://example.com/icon.png")).toBe("https://example.com/icon.png");
		expect(resolvePluginIcon(pluginDir, "file:///tmp/icon.png")).toBe("file:///tmp/icon.png");
		expect(resolvePluginIcon(pluginDir, "data:image/svg+xml;utf8,<svg/>")).toBe("data:image/svg+xml;utf8,<svg/>");
		expect(resolvePluginIcon(pluginDir, "🧩")).toBe("🧩");
		expect(resolvePluginIcon(pluginDir, "  ")).toBeNull();
		expect(resolvePluginIcon(pluginDir, undefined)).toBeNull();
	});
});
