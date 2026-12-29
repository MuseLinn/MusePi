/**
 * Builtin Provider (.omp)
 *
 * Primary provider for OMP native configs. Supports all capabilities.
 */
import * as path from "node:path";
import { getAgentDir, logger, parseFrontmatter, tryParseJson } from "@musepi/pi-utils";
import { YAML } from "bun";
import { getManagedSkillsDir, MANAGED_SKILLS_PROVIDER_ID } from "../autolearn/managed-skills";
import { registerProvider } from "../capability";
import { type ContextFile, contextFileCapability } from "../capability/context-file";
import { type Extension, type ExtensionManifest, extensionCapability } from "../capability/extension";
import {
	type ExtensionModule,
	extensionModuleCapability,
	LEGACY_EXTENSION_MODULE_KIND,
	PLUGIN_MODULE_KIND,
} from "../capability/extension-module";
import { readDirEntries, readFile } from "../capability/fs";
import { type Hook, hookCapability } from "../capability/hook";
import { hostPluginCapability } from "../capability/host-plugin";
import { type Instruction, instructionCapability } from "../capability/instruction";
import { type MCPServer, mcpCapability } from "../capability/mcp";
import { type Prompt, promptCapability } from "../capability/prompt";
import { type Rule, ruleCapability } from "../capability/rule";
import { type Settings, settingsCapability } from "../capability/settings";
import { type Skill, skillCapability } from "../capability/skill";
import { type SlashCommand, slashCommandCapability } from "../capability/slash-command";
import { type SystemPrompt, systemPromptCapability } from "../capability/system-prompt";
import { type CustomTool, toolCapability } from "../capability/tool";
import type { LoadContext, LoadResult } from "../capability/types";
import { FIRST_PARTY_PLUGIN_ROOTS } from "../extensions/plugin-roots";
import { expandTilde } from "../render/path-utils";
import {
	buildRuleFromMarkdown,
	createSourceMeta,
	discoverExtensionModulePaths,
	expandEnvVarsDeep,
	getExtensionNameFromPath,
	loadFilesFromDir,
	parseRequestIdFormat,
	SOURCE_PATHS,
	scanSkillsFromDir,
} from "./helpers";

const PROVIDER_ID = "native";
const DISPLAY_NAME = "MusePi";
const DESCRIPTION = "Native MusePi configuration from ~/.musepi/agent and .musepi/";
const PRIORITY = 100;

// Modes/插件化:MusePi 自有扩展系统(TS 扩展模块 + manifest)独立
// provider —— 与 OMP Extension Packages(omp-plugins)并存,扩展中心独立 tab。
const MUSEPI_EXTENSIONS_PROVIDER_ID = "musepi-extensions";
const MUSEPI_EXTENSIONS_DISPLAY_NAME = "MusePi Plugins";
const MUSEPI_EXTENSIONS_DESCRIPTION =
	"MusePi 自有扩展(TS 模块 + manifest):~/.musepi/agent/extensions 与 <cwd>/.musepi/extensions";

const PATHS = SOURCE_PATHS.native;

async function ifNonEmptyDir(...seg: string[]): Promise<string | null> {
	let dir = path.join(...seg);
	const entries = await readDirEntries(dir);
	if (entries.length > 0) {
		if (!path.isAbsolute(dir)) {
			dir = path.resolve(dir);
		}
		return dir;
	}
	return null;
}

async function getConfigDirs(ctx: LoadContext): Promise<Array<{ dir: string; level: "user" | "project" }>> {
	const result: Array<{ dir: string; level: "user" | "project" }> = [];

	const projectDir = await ifNonEmptyDir(ctx.cwd, PATHS.projectDir);
	if (projectDir) {
		result.push({ dir: projectDir, level: "project" });
	}
	// Native user config is profile-scoped: getAgentDir() points at the active
	// profile's agent dir (~/.musepi/profiles/<name>/agent), like sessions and MCP.
	const userDir = await ifNonEmptyDir(getAgentDir());
	if (userDir) {
		result.push({ dir: userDir, level: "user" });
	}

	return result;
}

function getAncestorDirs(cwd: string, stopAt?: string | null): Array<{ dir: string; depth: number }> {
	const ancestors: Array<{ dir: string; depth: number }> = [];
	let current = cwd;
	let depth = 0;
	while (true) {
		ancestors.push({ dir: current, depth });
		if (stopAt && current === stopAt) break;
		const parent = path.dirname(current);
		if (parent === current) break;
		current = parent;
		depth++;
	}
	return ancestors;
}

async function findNearestProjectConfigDir(
	cwd: string,
	repoRoot?: string | null,
): Promise<{ dir: string; depth: number } | null> {
	for (const ancestor of getAncestorDirs(cwd, repoRoot)) {
		const configDir = await ifNonEmptyDir(ancestor.dir, PATHS.projectDir);
		if (configDir) return { dir: configDir, depth: ancestor.depth };
	}
	return null;
}

// MCP
async function loadMCPServers(ctx: LoadContext): Promise<LoadResult<MCPServer>> {
	const items: MCPServer[] = [];
	const warnings: string[] = [];

	const parseMcpServers = (content: string, path: string, level: "user" | "project"): MCPServer[] => {
		const result: MCPServer[] = [];
		const data = tryParseJson<{ mcpServers?: Record<string, unknown> }>(content);
		if (!data?.mcpServers) return result;

		const expanded = expandEnvVarsDeep(data.mcpServers);
		for (const [serverName, config] of Object.entries(expanded)) {
			const serverConfig = config as Record<string, unknown>;

			// Validate enabled: coerce string "true"/"false", warn on other types
			let enabled: boolean | undefined;
			if (serverConfig.enabled === undefined || serverConfig.enabled === null) {
				enabled = undefined;
			} else if (typeof serverConfig.enabled === "boolean") {
				enabled = serverConfig.enabled;
			} else if (typeof serverConfig.enabled === "string") {
				const lower = serverConfig.enabled.toLowerCase();
				if (lower === "false" || lower === "0") enabled = false;
				else if (lower === "true" || lower === "1") enabled = true;
				else {
					logger.warn(`MCP server "${serverName}": invalid enabled value "${serverConfig.enabled}", ignoring`);
					enabled = undefined;
				}
			} else {
				logger.warn(`MCP server "${serverName}": invalid enabled type ${typeof serverConfig.enabled}, ignoring`);
				enabled = undefined;
			}

			// Validate timeout: coerce numeric strings, warn on invalid
			let timeout: number | undefined;
			if (serverConfig.timeout === undefined || serverConfig.timeout === null) {
				timeout = undefined;
			} else if (typeof serverConfig.timeout === "number") {
				if (Number.isFinite(serverConfig.timeout) && serverConfig.timeout >= 0) {
					timeout = serverConfig.timeout;
				} else {
					logger.warn(`MCP server "${serverName}": invalid timeout ${serverConfig.timeout}, ignoring`);
					timeout = undefined;
				}
			} else if (typeof serverConfig.timeout === "string") {
				const parsed = Number(serverConfig.timeout);
				if (Number.isFinite(parsed) && parsed >= 0) {
					timeout = parsed;
				} else {
					logger.warn(`MCP server "${serverName}": invalid timeout "${serverConfig.timeout}", ignoring`);
					timeout = undefined;
				}
			} else {
				logger.warn(`MCP server "${serverName}": invalid timeout type ${typeof serverConfig.timeout}, ignoring`);
				timeout = undefined;
			}

			// Validate requestIdFormat: only the two documented encodings
			const requestIdFormat = parseRequestIdFormat(serverConfig.requestIdFormat);
			if (requestIdFormat === undefined && serverConfig.requestIdFormat != null) {
				logger.warn(
					`MCP server "${serverName}": invalid requestIdFormat ${JSON.stringify(serverConfig.requestIdFormat)}, ignoring`,
				);
			}

			result.push({
				name: serverName,
				enabled,
				timeout,
				requestIdFormat,
				command: serverConfig.command as string | undefined,
				args: serverConfig.args as string[] | undefined,
				env: serverConfig.env as Record<string, string> | undefined,
				cwd: serverConfig.cwd as string | undefined,
				url: serverConfig.url as string | undefined,
				headers: serverConfig.headers as Record<string, string> | undefined,
				auth: serverConfig.auth as
					| {
							type: "oauth" | "apikey";
							credentialId?: string;
							tokenUrl?: string;
							clientId?: string;
							clientSecret?: string;
					  }
					| undefined,
				oauth: serverConfig.oauth as
					| {
							clientId?: string;
							clientSecret?: string;
							redirectUri?: string;
							callbackPort?: number;
							callbackPath?: string;
							prompt?: string;
					  }
					| undefined,
				transport: serverConfig.type as "stdio" | "sse" | "http" | undefined,
				_source: createSourceMeta(MUSEPI_EXTENSIONS_PROVIDER_ID, path, level),
			});
		}
		return result;
	};

	// User scope tracks the active profile via getAgentDir() (not ctx.home), so it
	// stays in sync with getMCPConfigPath("user") and the /mcp config writer.
	const userAgentDir = getAgentDir();
	const paths = [
		{ path: path.join(ctx.cwd, PATHS.projectDir, "mcp.json"), level: "project" as const },
		{ path: path.join(ctx.cwd, PATHS.projectDir, ".mcp.json"), level: "project" as const },
		{ path: path.join(userAgentDir, "mcp.json"), level: "user" as const },
		{ path: path.join(userAgentDir, ".mcp.json"), level: "user" as const },
	];

	const contents = await Promise.allSettled(
		paths.map(async p => {
			const content = await readFile(p.path);
			if (content) {
				return { path: p.path, content, level: p.level };
			}
			return null;
		}),
	);

	for (const result of contents) {
		if (result.status === "fulfilled" && result.value) {
			const { path, content, level } = result.value;
			items.push(...parseMcpServers(content, path, level));
		}
	}

	return { items, warnings };
}

registerProvider<MCPServer>(mcpCapability.id, {
	id: PROVIDER_ID,
	displayName: DISPLAY_NAME,
	description: DESCRIPTION,
	priority: PRIORITY,
	load: loadMCPServers,
});

// System Prompt (SYSTEM.md)
async function loadSystemPrompt(ctx: LoadContext): Promise<LoadResult<SystemPrompt>> {
	const items: SystemPrompt[] = [];

	const userPath = path.join(getAgentDir(), "SYSTEM.md");
	const userContent = await readFile(userPath);
	if (userContent) {
		items.push({
			path: userPath,
			content: userContent,
			level: "user",
			_source: createSourceMeta(PROVIDER_ID, userPath, "user"),
		});
	}

	const nearestProjectConfigDir = await findNearestProjectConfigDir(ctx.cwd, ctx.repoRoot);
	if (nearestProjectConfigDir) {
		const projectPath = path.join(nearestProjectConfigDir.dir, "SYSTEM.md");
		const projectContent = await readFile(projectPath);
		if (projectContent) {
			items.push({
				path: projectPath,
				content: projectContent,
				level: "project",
				_source: createSourceMeta(PROVIDER_ID, projectPath, "project"),
			});
		}
	}

	return { items, warnings: [] };
}

registerProvider<SystemPrompt>(systemPromptCapability.id, {
	id: PROVIDER_ID,
	displayName: DISPLAY_NAME,
	description: "Custom system prompt from SYSTEM.md",
	priority: PRIORITY,
	load: loadSystemPrompt,
});

// Skills
async function loadSkills(ctx: LoadContext): Promise<LoadResult<Skill>> {
	// Walk up from cwd finding .omp/skills/ in ancestors (closest first)
	const ancestors = getAncestorDirs(ctx.cwd, ctx.repoRoot ?? ctx.home);
	const projectScans = ancestors.map(({ dir }) =>
		scanSkillsFromDir(ctx, {
			dir: path.join(dir, PATHS.projectDir, "skills"),
			providerId: PROVIDER_ID,
			level: "project",
			requireDescription: true,
		}),
	);

	// User-level scan from ~/.musepi/agent/skills/
	const userScan = scanSkillsFromDir(ctx, {
		dir: path.join(getAgentDir(), "skills"),
		providerId: PROVIDER_ID,
		level: "user",
		requireDescription: true,
	});

	const results = await Promise.all([...projectScans, userScan]);
	return {
		items: results.flatMap(r => r.items),
		warnings: results.flatMap(r => r.warnings ?? []),
	};
}

// Managed skills (auto-learn) are a SEPARATE provider at the lowest skill
// priority, so an authored skill of the same name from ANY other provider wins
// the capability-level priority dedup. Discovery is unconditional (an empty
// managed dir is a no-op); only writing/nudging is gated by `autolearn.enabled`.
const MANAGED_SKILLS_PRIORITY = 5;
async function loadManagedSkills(ctx: LoadContext): Promise<LoadResult<Skill>> {
	return scanSkillsFromDir(ctx, {
		dir: getManagedSkillsDir(),
		providerId: MANAGED_SKILLS_PROVIDER_ID,
		level: "user",
		requireDescription: true,
	});
}

registerProvider<Skill>(skillCapability.id, {
	id: PROVIDER_ID,
	displayName: DISPLAY_NAME,
	description: DESCRIPTION,
	priority: PRIORITY,
	load: loadSkills,
});

registerProvider<Skill>(skillCapability.id, {
	id: MANAGED_SKILLS_PROVIDER_ID,
	displayName: "Managed Skills (auto-learn)",
	description: "Auto-generated managed skills from ~/.musepi/agent/managed-skills",
	priority: MANAGED_SKILLS_PRIORITY,
	load: loadManagedSkills,
});

// Slash Commands
async function loadSlashCommands(ctx: LoadContext): Promise<LoadResult<SlashCommand>> {
	const items: SlashCommand[] = [];
	const warnings: string[] = [];

	for (const { dir, level } of await getConfigDirs(ctx)) {
		const commandsDir = path.join(dir, "commands");
		const result = await loadFilesFromDir<SlashCommand>(ctx, commandsDir, PROVIDER_ID, level, {
			extensions: ["md"],
			transform: (name, content, path, source) => ({
				name: name.replace(/\.md$/, ""),
				path,
				content,
				level,
				_source: source,
			}),
		});
		items.push(...result.items);
		if (result.warnings) warnings.push(...result.warnings);
	}

	return { items, warnings };
}

registerProvider<SlashCommand>(slashCommandCapability.id, {
	id: PROVIDER_ID,
	displayName: DISPLAY_NAME,
	description: DESCRIPTION,
	priority: PRIORITY,
	load: loadSlashCommands,
});

// Rules
async function loadRules(ctx: LoadContext): Promise<LoadResult<Rule>> {
	const items: Rule[] = [];
	const warnings: string[] = [];

	for (const { dir, level } of await getConfigDirs(ctx)) {
		const rulesDir = path.join(dir, "rules");
		const result = await loadFilesFromDir<Rule>(ctx, rulesDir, PROVIDER_ID, level, {
			extensions: ["md", "mdc"],
			transform: (name, content, path, source) =>
				buildRuleFromMarkdown(name, content, path, source, { stripNamePattern: /\.(md|mdc)$/ }),
		});
		items.push(...result.items);
		if (result.warnings) warnings.push(...result.warnings);
	}

	// Top-level RULES.md is a sticky always-apply rule. Documented in
	// https://omp.sh/docs/context-files as the file that gets "re-injected near
	// the current turn so they keep hold across long conversations".
	// User scope:    ~/.musepi/agent/RULES.md
	// Project scope: nearest .omp/RULES.md walking up from cwd to repoRoot
	const userRulesFile = path.join(getAgentDir(), "RULES.md");
	const userRule = await loadStickyRulesFile(userRulesFile, "user");
	if (userRule) items.push(userRule);

	const nearestProjectConfigDir = await findNearestProjectConfigDir(ctx.cwd, ctx.repoRoot);
	if (nearestProjectConfigDir) {
		const projectRulesFile = path.join(nearestProjectConfigDir.dir, "RULES.md");
		const projectRule = await loadStickyRulesFile(projectRulesFile, "project");
		if (projectRule) items.push(projectRule);
	}

	return { items, warnings };
}

/**
 * Read a top-level `RULES.md` and synthesize an always-apply rule.
 * Returns null when the file is absent or empty so callers can short-circuit.
 */
async function loadStickyRulesFile(filePath: string, level: "user" | "project"): Promise<Rule | null> {
	const content = await readFile(filePath);
	if (!content) return null;
	const source = createSourceMeta(PROVIDER_ID, filePath, level);
	const ruleName = level === "project" ? "RULES@project" : "RULES";
	const rule = buildRuleFromMarkdown("RULES.md", content, filePath, source, { ruleName });
	// Force alwaysApply regardless of frontmatter — the whole point of RULES.md
	// is to be reattached every turn.
	return { ...rule, alwaysApply: true };
}

registerProvider<Rule>(ruleCapability.id, {
	id: PROVIDER_ID,
	displayName: DISPLAY_NAME,
	description: DESCRIPTION,
	priority: PRIORITY,
	load: loadRules,
});

// Prompts
async function loadPrompts(ctx: LoadContext): Promise<LoadResult<Prompt>> {
	const items: Prompt[] = [];
	const warnings: string[] = [];

	for (const { dir, level } of await getConfigDirs(ctx)) {
		const promptsDir = path.join(dir, "prompts");
		const result = await loadFilesFromDir<Prompt>(ctx, promptsDir, PROVIDER_ID, level, {
			extensions: ["md"],
			transform: (name, content, path, source) => ({
				name: name.replace(/\.md$/, ""),
				path,
				content,
				_source: source,
			}),
		});
		items.push(...result.items);
		if (result.warnings) warnings.push(...result.warnings);
	}

	return { items, warnings };
}

registerProvider<Prompt>(promptCapability.id, {
	id: PROVIDER_ID,
	displayName: DISPLAY_NAME,
	description: DESCRIPTION,
	priority: PRIORITY,
	load: loadPrompts,
});

/**
 * One module-list row.
 *
 * `track` records which loader loaded the entry — the cordis plugin track
 * (`plugin-module`) or the legacy extension track (`extension-module`).
 * The management face uses it to show which system a row belongs to
 * without following the path; the enable/disable key is shared by both
 * tracks (moduleEntryId) and is NOT affected.
 */
function createExtensionModule(
	extPath: string,
	level: ExtensionModule["level"],
	track: ExtensionModule["track"] = LEGACY_EXTENSION_MODULE_KIND,
): ExtensionModule {
	return {
		name: getExtensionNameFromPath(extPath),
		path: extPath,
		level,
		track,
		_source: createSourceMeta(MUSEPI_EXTENSIONS_PROVIDER_ID, extPath, level),
	};
}

// Extension Modules
async function loadExtensionModules(ctx: LoadContext): Promise<LoadResult<ExtensionModule>> {
	const items: ExtensionModule[] = [];
	const warnings: string[] = [];

	const resolveExtensionPath = (rawPath: string): string => {
		const expanded = expandTilde(rawPath, ctx.home);
		if (path.isAbsolute(expanded)) {
			return expanded;
		}
		return path.resolve(ctx.cwd, expanded);
	};

	const configDirs = await getConfigDirs(ctx);

	const [discoveredResults, settingsResults] = await Promise.all([
		Promise.all(configDirs.map(({ dir }) => discoverExtensionModulePaths(ctx, path.join(dir, "extensions")))),
		Promise.all(configDirs.map(({ dir }) => readFile(path.join(dir, "settings.json")))),
	]);

	for (let i = 0; i < configDirs.length; i++) {
		const { level } = configDirs[i];
		for (const extPath of discoveredResults[i]) {
			items.push(createExtensionModule(extPath, level));
		}
	}

	const settingsExtensions: Array<{
		resolvedPath: string;
		settingsPath: string;
		level: "user" | "project";
	}> = [];

	for (let i = 0; i < configDirs.length; i++) {
		const { dir, level } = configDirs[i];
		const settingsContent = settingsResults[i];
		if (!settingsContent) continue;

		const settingsPath = path.join(dir, "settings.json");
		const settingsData = tryParseJson<{ extensions?: unknown }>(settingsContent);
		const extensions = settingsData?.extensions;
		if (!Array.isArray(extensions)) continue;

		for (const entry of extensions) {
			if (typeof entry !== "string") {
				warnings.push(`Invalid extension path in ${settingsPath}: ${String(entry)}`);
				continue;
			}
			settingsExtensions.push({
				resolvedPath: resolveExtensionPath(entry),
				settingsPath,
				level,
			});
		}
	}

	const [entriesResults, fileContents] = await Promise.all([
		Promise.all(settingsExtensions.map(({ resolvedPath }) => readDirEntries(resolvedPath))),
		Promise.all(settingsExtensions.map(({ resolvedPath }) => readFile(resolvedPath))),
	]);

	const dirDiscoveryPromises: Array<{
		promise: Promise<string[]>;
		level: "user" | "project";
	}> = [];

	for (let i = 0; i < settingsExtensions.length; i++) {
		const { resolvedPath, level } = settingsExtensions[i];
		const entries = entriesResults[i];
		const content = fileContents[i];

		if (entries.length > 0) {
			dirDiscoveryPromises.push({
				promise: discoverExtensionModulePaths(ctx, resolvedPath),
				level,
			});
		} else if (content !== null) {
			items.push(createExtensionModule(resolvedPath, level));
		} else {
			warnings.push(`Extension path not found: ${resolvedPath}`);
		}
	}

	const dirDiscoveryResults = await Promise.all(dirDiscoveryPromises.map(d => d.promise));
	for (let i = 0; i < dirDiscoveryPromises.length; i++) {
		const { level } = dirDiscoveryPromises[i];
		for (const extPath of dirDiscoveryResults[i]) {
			items.push(createExtensionModule(extPath, level));
		}
	}

	// Installed plugin packages (plugins tree, `musepi.extensions` manifest
	// field). The runtime loader (discoverExtensionPaths step 3) mounts these
	// factories, so a plugin's registerProvider already takes effect — but the
	// management/list face read only the config dirs above, which split one
	// plugin into two realities: its provider showed up logged-in while its
	// module was invisible to the extension center, ext.call, and the slot
	// component compiler (a plugin's RPC answered nothing and its settings
	// panel never mounted). Feeding the same paths into this capability puts
	// the management face and the runtime face on one list.
	try {
		const { getScopedPluginExtensionPaths } = await import("../extensibility/plugins/runtime/loader");
		// The scope travels with the path: a plugin installed for one project must
		// not list as if it were installed machine-wide, because that is the fact a
		// user acts on when deciding whether to remove it.
		for (const entry of await getScopedPluginExtensionPaths(ctx.cwd)) {
			items.push(createExtensionModule(entry.path, entry.scope, PLUGIN_MODULE_KIND));
		}
	} catch (error) {
		// Fail-soft: a plugin tree problem must not take the whole extension
		// center down with it — the config-dir modules above still list.
		warnings.push(`Failed to discover plugin extension paths: ${String(error)}`);
	}

	// Bundled plugin packages (src/plugins, shipped as ./plugins
	// in the bundled CLI): first-party units in plugin form. Each subdirectory
	// with a package.json declaring `musepi.extensions` is one package. They run
	// through the same module loader as any plugin — a bundled unit is a package
	// the distribution ships, not a separate kind of thing.
	//
	// The default (session) scope: host-scope packages are mounted once per
	// process by the cordis host runtime and belong to the `host-plugins`
	// capability instead. Listing them here would put them back into the
	// session loader's candidate list.
	try {
		for (const extPath of await discoverBundledPluginPaths()) {
			// `native`, not `user`: the distribution ships these. Listing them as the
			// user's own makes the removal affordance lie — there is nothing for the
			// user to remove.
			items.push(createExtensionModule(extPath, "native", PLUGIN_MODULE_KIND));
		}
	} catch (error) {
		// Fail-soft for the same reason: a malformed bundled package must not
		// hide the user's own plugins.
		warnings.push(`Failed to discover bundled plugin packages: ${String(error)}`);
	}

	return { items, warnings };
}

/**
 * Host-scope bundled packages, for the listing surfaces only.
 *
 * The runtime that mounts them is `host-runtime.ts`; this provider exists so
 * the extension center can show what ships without pretending those rows are
 * session extension modules.
 */
async function loadHostPlugins(): Promise<LoadResult<ExtensionModule>> {
	const items: ExtensionModule[] = [];
	try {
		for (const extPath of await discoverBundledPluginPaths({ scope: "host" })) {
			items.push(createExtensionModule(extPath, "native", PLUGIN_MODULE_KIND));
		}
	} catch (error) {
		return { items, warnings: [`Failed to discover host plugin packages: ${String(error)}`] };
	}
	return { items, warnings: [] };
}

/** One package under a bundled plugin root, read from its manifest. */
interface BundledPluginPackage {
	name: string;
	entries: string[];
	/** A preset-owned package; excluded from ambient session/extension discovery. */
	presetOnly: boolean;
	/**
	 * A host-scope package (`musepi.scope: "host"`): mounted once per host
	 * process, before the first session, and never per session. Its
	 * registrations are process-wide by design — a memory backend provider, a
	 * service — so a session-less RPC sees them too.
	 */
	hostScope: boolean;
}

/**
 * Default bundled plugin roots when `MUSEPI_BUNDLED_PLUGIN_ROOTS` is unset.
 *
 * Covers monorepo checkouts (`FIRST_PARTY_PLUGIN_ROOTS`), bundled CLI layouts
 * (`dist/plugins`), npm-installed package layouts (`../src/plugins` relative to
 * `dist/cli.js`), and cwd-relative `plugins`.
 */
export function resolveDefaultBundledPluginRoots(moduleDir: string, cwd: string): string[] {
	const candidates = [
		...FIRST_PARTY_PLUGIN_ROOTS.map(root => path.resolve(moduleDir, "..", "..", "..", "..", root)),
		path.resolve(moduleDir, "plugins"),
		path.resolve(moduleDir, "..", "src", "plugins"),
		path.resolve(cwd, "plugins"),
	];
	return [...new Set(candidates)];
}

/**
 * Every bundled plugin package, including preset-owned ones.
 *
 * `MUSEPI_BUNDLED_PLUGIN_ROOTS` supplies the absolute distribution roots.
 * Without it, {@link resolveDefaultBundledPluginRoots} covers monorepo,
 * bundled CLI, npm-installed package, and cwd-relative layouts. A directory
 * with no readable `musepi.extensions` manifest is skipped — it is not a
 * package, and reporting it would make every stray directory in the tree a
 * plugin.
 */
async function readBundledPluginPackages(): Promise<BundledPluginPackage[]> {
	// Packaged desktop builds cannot discover source trees relative to the
	// compiled module. The Electron shell stages both trees beside the daemon
	// and passes their absolute paths explicitly; development and npm installs
	// use the fallback roots below.
	const packagedRoots = (Bun.env.MUSEPI_BUNDLED_PLUGIN_ROOTS ?? "")
		.split(path.delimiter)
		.filter(root => root.length > 0)
		.map(root => path.resolve(root));
	const roots =
		packagedRoots.length > 0 ? packagedRoots : resolveDefaultBundledPluginRoots(import.meta.dir, process.cwd());
	const seen = new Set<string>();
	const out: BundledPluginPackage[] = [];
	for (const root of roots) {
		// Two layouts share this walk. The host's own tree groups packages by
		// domain (`plugins/<domain>/<package>`), the way the reference harness
		// lays out `packages/<domain>/<package>`; the desktop tree and any
		// directory that already is a package keep packages one level down.
		// A directory counts as a package when it holds a package.json, so the
		// shape is decided by what is on disk rather than by which root it came
		// from.
		for (const packageDir of await findPackageDirs(root)) {
			const manifestPath = path.join(packageDir, "package.json");
			let manifest: {
				name?: unknown;
				musepi?: { extensions?: unknown; presetOnly?: unknown; scope?: unknown };
			};
			try {
				manifest = (await Bun.file(manifestPath).json()) as typeof manifest;
			} catch {
				continue;
			}
			if (typeof manifest.name !== "string" || manifest.name.length === 0) continue;
			const declared = manifest.musepi?.extensions;
			if (!Array.isArray(declared)) continue;
			const resolvedEntries: string[] = [];
			for (const entry of declared) {
				if (typeof entry !== "string" || entry.length === 0) continue;
				const resolved = path.resolve(packageDir, entry);
				if (seen.has(resolved)) continue;
				seen.add(resolved);
				resolvedEntries.push(resolved);
			}
			if (resolvedEntries.length === 0) continue;
			out.push({
				name: manifest.name,
				entries: resolvedEntries,
				presetOnly: manifest.musepi?.presetOnly === true,
				hostScope: manifest.musepi?.scope === "host",
			});
		}
	}
	return out;
}

/** Directories under `root` that hold a `package.json`, at either layout depth. */
async function findPackageDirs(root: string): Promise<string[]> {
	const out: string[] = [];
	for (const dirent of await readDirEntries(root)) {
		if (!dirent.isDirectory() || dirent.name.startsWith(".")) continue;
		const candidate = path.join(root, dirent.name);
		if (await Bun.file(path.join(candidate, "package.json")).exists()) {
			out.push(candidate);
			continue;
		}
		// Not a package: treat it as a domain directory and look one level down.
		for (const nested of await readDirEntries(candidate)) {
			if (!nested.isDirectory()) continue;
			const pkgDir = path.join(candidate, nested.name);
			if (await Bun.file(path.join(pkgDir, "package.json")).exists()) out.push(pkgDir);
		}
	}
	return out;
}

/**
 * Extension entry paths from the bundled plugin packages that ambient
 * discovery should load.
 *
 * Preset-owned packages are skipped: their contribution only makes sense while
 * a preset composes them, and loading them as ordinary session extensions
 * would either double-register a selected persona or leave an inert package in
 * every session's extension inventory. Preset mounting resolves them through
 * {@link discoverBundledPresetPluginPackages} instead.
 *
 * `scope` selects which lifecycle the caller mounts:
 * - `session` (default) — per-session packages; host-scope ones are skipped so a
 *   process-wide registration is not repeated once per session.
 * - `host` — only `musepi.scope: "host"` packages, mounted once per host process.
 * - `all` — every non-preset package, for inventory/listing surfaces that must
 *   show what ships regardless of when it mounts.
 */
export async function discoverBundledPluginPaths(
	options: { scope?: "session" | "host" | "all" } = {},
): Promise<string[]> {
	const scope = options.scope ?? "session";
	const packages = await readBundledPluginPackages();
	return packages
		.filter(pkg => !pkg.presetOnly)
		.filter(pkg => (scope === "all" ? true : scope === "host" ? pkg.hostScope : !pkg.hostScope))
		.flatMap(pkg => pkg.entries);
}

/**
 * Bundled packages addressable by package name for preset composition rows.
 *
 * This is the same discovery pass ambient discovery uses, so a preset never
 * hardcodes a filesystem path: the row names a package, and the package
 * manifest decides which entry files that name resolves to. Preset-only
 * packages are included here and excluded from ambient discovery.
 */
export async function discoverBundledPresetPluginPackages(): Promise<Map<string, string[]>> {
	const packages = await readBundledPluginPackages();
	const byName = new Map<string, string[]>();
	for (const pkg of packages) {
		if (!byName.has(pkg.name)) byName.set(pkg.name, pkg.entries);
	}
	return byName;
}

registerProvider<ExtensionModule>(extensionModuleCapability.id, {
	id: MUSEPI_EXTENSIONS_PROVIDER_ID,
	displayName: MUSEPI_EXTENSIONS_DISPLAY_NAME,
	description: MUSEPI_EXTENSIONS_DESCRIPTION,
	priority: PRIORITY,
	load: loadExtensionModules,
});

registerProvider<ExtensionModule>(hostPluginCapability.id, {
	id: MUSEPI_EXTENSIONS_PROVIDER_ID,
	displayName: "MusePi Host Plugins",
	description: "Distribution-shipped plugins mounted once per host process",
	priority: PRIORITY,
	load: loadHostPlugins,
});

// Extensions
async function loadExtensions(ctx: LoadContext): Promise<LoadResult<Extension>> {
	const items: Extension[] = [];
	const warnings: string[] = [];

	const configDirs = await getConfigDirs(ctx);
	const entriesResults = await Promise.all(configDirs.map(({ dir }) => readDirEntries(path.join(dir, "extensions"))));

	const manifestCandidates: Array<{
		extDir: string;
		manifestPath: string;
		entryName: string;
		level: "user" | "project";
	}> = [];

	for (let i = 0; i < configDirs.length; i++) {
		const { dir, level } = configDirs[i];
		const entries = entriesResults[i];
		const extensionsDir = path.join(dir, "extensions");

		for (const entry of entries) {
			if (entry.name.startsWith(".")) continue;
			if (!entry.isDirectory()) continue;

			const extDir = path.join(extensionsDir, entry.name);
			manifestCandidates.push({
				extDir,
				manifestPath: path.join(extDir, "gemini-extension.json"),
				entryName: entry.name,
				level,
			});
		}
	}

	const manifestContents = await Promise.all(manifestCandidates.map(({ manifestPath }) => readFile(manifestPath)));

	for (let i = 0; i < manifestCandidates.length; i++) {
		const content = manifestContents[i];
		if (!content) continue;

		const { extDir, manifestPath, entryName, level } = manifestCandidates[i];
		const manifest = tryParseJson<ExtensionManifest>(content);
		if (!manifest) {
			warnings.push(`Failed to parse ${manifestPath}`);
			continue;
		}

		items.push({
			name: manifest.name || entryName,
			path: extDir,
			manifest,
			level,
			_source: createSourceMeta(MUSEPI_EXTENSIONS_PROVIDER_ID, manifestPath, level),
		});
	}

	return { items, warnings };
}

registerProvider<Extension>(extensionCapability.id, {
	id: MUSEPI_EXTENSIONS_PROVIDER_ID,
	displayName: MUSEPI_EXTENSIONS_DISPLAY_NAME,
	description: MUSEPI_EXTENSIONS_DESCRIPTION,
	priority: PRIORITY,
	load: loadExtensions,
});

// Instructions
async function loadInstructions(ctx: LoadContext): Promise<LoadResult<Instruction>> {
	const items: Instruction[] = [];
	const warnings: string[] = [];

	for (const { dir, level } of await getConfigDirs(ctx)) {
		const instructionsDir = path.join(dir, "instructions");
		const result = await loadFilesFromDir<Instruction>(ctx, instructionsDir, PROVIDER_ID, level, {
			extensions: ["md"],
			transform: (name, content, path, source) => {
				const { frontmatter, body } = parseFrontmatter(content, { source: path });
				return {
					name: name.replace(/\.instructions\.md$/, "").replace(/\.md$/, ""),
					path,
					content: body,
					applyTo: frontmatter.applyTo as string | undefined,
					_source: source,
				};
			},
		});
		items.push(...result.items);
		if (result.warnings) warnings.push(...result.warnings);
	}

	return { items, warnings };
}

registerProvider<Instruction>(instructionCapability.id, {
	id: PROVIDER_ID,
	displayName: DISPLAY_NAME,
	description: DESCRIPTION,
	priority: PRIORITY,
	load: loadInstructions,
});

// Hooks
async function loadHooks(ctx: LoadContext): Promise<LoadResult<Hook>> {
	const items: Hook[] = [];

	const configDirs = await getConfigDirs(ctx);
	const hookTypes = ["pre", "post"] as const;

	const typeDirRequests: Array<{
		typeDir: string;
		hookType: (typeof hookTypes)[number];
		level: "user" | "project";
	}> = [];

	for (const { dir, level } of configDirs) {
		for (const hookType of hookTypes) {
			typeDirRequests.push({
				typeDir: path.join(dir, "hooks", hookType),
				hookType,
				level,
			});
		}
	}

	const typeEntriesResults = await Promise.all(typeDirRequests.map(({ typeDir }) => readDirEntries(typeDir)));

	for (let i = 0; i < typeDirRequests.length; i++) {
		const { typeDir, hookType, level } = typeDirRequests[i];
		const typeEntries = typeEntriesResults[i];

		for (const entry of typeEntries) {
			if (entry.name.startsWith(".")) continue;
			if (!entry.isFile()) continue;

			const hookPath = path.join(typeDir, entry.name);
			const baseName = entry.name.includes(".") ? entry.name.slice(0, entry.name.lastIndexOf(".")) : entry.name;
			const tool = baseName === "*" ? "*" : baseName;

			items.push({
				name: entry.name,
				path: hookPath,
				type: hookType,
				tool,
				level,
				_source: createSourceMeta(PROVIDER_ID, hookPath, level),
			});
		}
	}

	return { items, warnings: [] };
}

registerProvider<Hook>(hookCapability.id, {
	id: PROVIDER_ID,
	displayName: DISPLAY_NAME,
	description: DESCRIPTION,
	priority: PRIORITY,
	load: loadHooks,
});

// Custom Tools
async function loadTools(ctx: LoadContext): Promise<LoadResult<CustomTool>> {
	const items: CustomTool[] = [];
	const warnings: string[] = [];

	const configDirs = await getConfigDirs(ctx);
	const entriesResults = await Promise.all(configDirs.map(({ dir }) => readDirEntries(path.join(dir, "tools"))));

	const fileLoadPromises: Array<Promise<{ items: CustomTool[]; warnings?: string[] }>> = [];
	const subDirCandidates: Array<{
		indexPath: string;
		entryName: string;
		level: "user" | "project";
	}> = [];

	for (let i = 0; i < configDirs.length; i++) {
		const { dir, level } = configDirs[i];
		const toolEntries = entriesResults[i];
		if (toolEntries.length === 0) continue;

		const toolsDir = path.join(dir, "tools");

		fileLoadPromises.push(
			loadFilesFromDir<CustomTool>(ctx, toolsDir, PROVIDER_ID, level, {
				extensions: ["json", "md", "ts", "js", "sh", "bash", "py"],
				transform: (name, content, path, source) => {
					if (name.endsWith(".json")) {
						const data = tryParseJson<{ name?: string; description?: string }>(content);
						const toolName = data?.name || name.replace(/\.json$/, "");
						const description =
							typeof data?.description === "string" && data.description.trim()
								? data.description
								: `${toolName} custom tool`;
						return {
							name: toolName,
							path,
							description,
							level,
							_source: source,
						};
					}
					if (name.endsWith(".md")) {
						const { frontmatter } = parseFrontmatter(content, { source: path });
						const toolName = (frontmatter.name as string) || name.replace(/\.md$/, "");
						const description =
							typeof frontmatter.description === "string" && frontmatter.description.trim()
								? String(frontmatter.description)
								: `${toolName} custom tool`;
						return {
							name: toolName,
							path,
							description,
							level,
							_source: source,
						};
					}
					// Executable tool files (.ts, .js, .sh, .bash, .py)
					const toolName = name.replace(/\.(ts|js|sh|bash|py)$/, "");
					return {
						name: toolName,
						path,
						description: `${toolName} custom tool`,
						level,
						_source: source,
					};
				},
			}),
		);

		for (const entry of toolEntries) {
			if (entry.name.startsWith(".")) continue;
			if (!entry.isDirectory()) continue;

			subDirCandidates.push({
				indexPath: path.join(toolsDir, entry.name, "index.ts"),
				entryName: entry.name,
				level,
			});
		}
	}

	const [fileResults, indexContents] = await Promise.all([
		Promise.all(fileLoadPromises),
		Promise.all(subDirCandidates.map(({ indexPath }) => readFile(indexPath))),
	]);

	for (const result of fileResults) {
		items.push(...result.items);
		if (result.warnings) warnings.push(...result.warnings);
	}

	for (let i = 0; i < subDirCandidates.length; i++) {
		const indexContent = indexContents[i];
		if (indexContent !== null) {
			const { indexPath, entryName, level } = subDirCandidates[i];
			items.push({
				name: entryName,
				path: indexPath,
				description: `${entryName} custom tool`,
				level,
				_source: createSourceMeta(PROVIDER_ID, indexPath, level),
			});
		}
	}

	return { items, warnings };
}

registerProvider<CustomTool>(toolCapability.id, {
	id: PROVIDER_ID,
	displayName: DISPLAY_NAME,
	description: DESCRIPTION,
	priority: PRIORITY,
	load: loadTools,
});

// Settings
async function loadSettings(ctx: LoadContext): Promise<LoadResult<Settings>> {
	const items: Settings[] = [];
	const warnings: string[] = [];

	const parseYamlSettings = (content: string, filePath: string): Record<string, unknown> | null => {
		try {
			const data = YAML.parse(content);
			if (!data || typeof data !== "object" || Array.isArray(data)) return {};
			return data as Record<string, unknown>;
		} catch {
			warnings.push(`Failed to parse ${filePath}`);
			return null;
		}
	};

	for (const { dir, level } of await getConfigDirs(ctx)) {
		const settingsPath = path.join(dir, "settings.json");
		const settingsContent = await readFile(settingsPath);
		if (settingsContent) {
			const data = tryParseJson<Record<string, unknown>>(settingsContent);
			if (data) {
				items.push({
					path: settingsPath,
					data,
					level,
					_source: createSourceMeta(PROVIDER_ID, settingsPath, level),
				});
			} else {
				warnings.push(`Failed to parse ${settingsPath}`);
			}
		}

		const configPath = path.join(dir, "config.yml");
		const configContent = await readFile(configPath);
		if (!configContent) continue;

		const data = parseYamlSettings(configContent, configPath);
		if (!data) continue;

		items.push({
			path: configPath,
			data,
			level,
			_source: createSourceMeta(PROVIDER_ID, configPath, level),
		});
	}

	return { items, warnings };
}

registerProvider<Settings>(settingsCapability.id, {
	id: PROVIDER_ID,
	displayName: DISPLAY_NAME,
	description: DESCRIPTION,
	priority: PRIORITY,
	load: loadSettings,
});

// Context Files (AGENTS.md)
async function loadContextFiles(ctx: LoadContext): Promise<LoadResult<ContextFile>> {
	const items: ContextFile[] = [];
	const warnings: string[] = [];

	const userPath = path.join(getAgentDir(), "AGENTS.md");
	const userContent = await readFile(userPath);
	if (userContent) {
		items.push({
			path: userPath,
			content: userContent,
			level: "user",
			_source: createSourceMeta(PROVIDER_ID, userPath, "user"),
		});
	}

	const nearestProjectConfigDir = await findNearestProjectConfigDir(ctx.cwd, ctx.repoRoot);
	if (nearestProjectConfigDir) {
		const projectPath = path.join(nearestProjectConfigDir.dir, "AGENTS.md");
		const projectContent = await readFile(projectPath);
		if (projectContent) {
			items.push({
				path: projectPath,
				content: projectContent,
				level: "project",
				depth: nearestProjectConfigDir.depth,
				_source: createSourceMeta(PROVIDER_ID, projectPath, "project"),
			});
			return { items, warnings };
		}
	}
	return { items, warnings };
}

registerProvider<ContextFile>(contextFileCapability.id, {
	id: PROVIDER_ID,
	displayName: DISPLAY_NAME,
	description: "Load AGENTS.md from .omp/ directories",
	priority: PRIORITY,
	load: loadContextFiles,
});
