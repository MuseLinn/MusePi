/** File resources contributed by active MusePi Cordis plugin packages. */
import * as path from "node:path";
import { loadCapability, registerProvider } from "../capability";
import { type ExtensionModule, extensionModuleCapability, PLUGIN_MODULE_KIND } from "../capability/extension-module";
import { type Skill, skillCapability } from "../capability/skill";
import { type SlashCommand, slashCommandCapability } from "../capability/slash-command";
import type { LoadContext, LoadResult } from "../capability/types";
import { readExtensionPluginPackage } from "../extensibility/extensions/plugin-manifest";
import { loadFilesFromDir, scanSkillsFromDir } from "./helpers";

const PROVIDER_ID = "musepi-plugins";

interface DiscoveredPluginPackage {
	name: string;
	root: string;
	level: ExtensionModule["level"];
}

async function collectPluginPackages(ctx: LoadContext): Promise<DiscoveredPluginPackage[]> {
	const modules = await loadCapability<ExtensionModule>(extensionModuleCapability.id, {
		cwd: ctx.cwd,
		includeDisabled: true,
	});
	const packages = new Map<string, DiscoveredPluginPackage>();
	for (const module of modules.all) {
		if (module.track !== PLUGIN_MODULE_KIND) continue;
		const pkg = await readExtensionPluginPackage(module.path);
		if (!pkg || packages.has(pkg.root)) continue;
		packages.set(pkg.root, { ...pkg, level: module.level });
	}
	return [...packages.values()];
}

/**
 * Discover package-local skills without copying them into the user's skill directory.
 * The capability's extension ID is the package name, so disabling the Cordis package
 * also removes every file skill it owns from agent discovery and management lists.
 */
async function loadSkills(ctx: LoadContext): Promise<LoadResult<Skill>> {
	const packages = await collectPluginPackages(ctx);

	const scans = await Promise.all(
		packages.map(async pkg => ({
			pkg,
			result: await scanSkillsFromDir(ctx, {
				dir: path.join(pkg.root, "skills"),
				providerId: PROVIDER_ID,
				level: pkg.level === "project" ? "project" : "user",
				requireDescription: true,
			}),
		})),
	);
	return {
		items: scans.flatMap(({ pkg, result }) =>
			result.items.map(skill => ({
				...skill,
				pluginId: pkg.name,
				containRoot: pkg.root,
				_source: { ...skill._source, level: pkg.level, pluginId: pkg.name },
			})),
		),
		warnings: scans.flatMap(({ result }) => result.warnings ?? []),
	};
}

/**
 * Discover package-local markdown slash commands (`commands/*.md`) inside Cordis
 * plugin packages. Setting `pluginId` ties command availability to the owning plugin.
 */
async function loadSlashCommands(ctx: LoadContext): Promise<LoadResult<SlashCommand>> {
	const packages = await collectPluginPackages(ctx);
	const scans = await Promise.all(
		packages.map(pkg =>
			loadFilesFromDir<SlashCommand>(
				ctx,
				path.join(pkg.root, "commands"),
				PROVIDER_ID,
				pkg.level === "project" ? "project" : "user",
				{
					extensions: ["md"],
					transform: (name, content, filePath, source) => ({
						name: name.replace(/\.md$/, ""),
						path: filePath,
						content,
						level: pkg.level,
						pluginId: pkg.name,
						_source: { ...source, level: pkg.level, pluginId: pkg.name },
					}),
				},
			),
		),
	);
	return {
		items: scans.flatMap(result => result.items),
		warnings: scans.flatMap(result => result.warnings ?? []),
	};
}

registerProvider<Skill>(skillCapability.id, {
	id: PROVIDER_ID,
	displayName: "MusePi Plugin Packages",
	description: "File skills and resources inside Cordis plugin packages",
	priority: 85,
	load: loadSkills,
});

registerProvider<SlashCommand>(slashCommandCapability.id, {
	id: PROVIDER_ID,
	displayName: "MusePi Plugin Packages",
	description: "File slash commands inside Cordis plugin packages",
	priority: 85,
	load: loadSlashCommands,
});
