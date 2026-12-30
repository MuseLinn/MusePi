/**
 * State manager for the Extension Control Center.
 * Handles data loading, tree building, filtering, and toggle persistence.
 */
import * as path from "node:path";
import { fuzzyMatch } from "@musepi/pi-tui";
import { getMCPConfigPath, getProjectDir, logger } from "@musepi/pi-utils";
import type { PluginConfigValues } from "@musepi/pi-wire";
import { coerceConfigValues } from "@musepi/pi-wire";
import type { ContextFile } from "../../capability/context-file";
import { type ExtensionModule, moduleEntryId } from "../../capability/extension-module";
import type { GuiMotion } from "../../capability/gui-motion";
import type { Hook } from "../../capability/hook";
import type { MCPServer } from "../../capability/mcp";
import { isPluginDisabled, resolveEffectiveDisabledExtensions } from "../../capability/plugin-identity";
import type { Prompt } from "../../capability/prompt";
import type { Rule } from "../../capability/rule";
import type { Skill } from "../../capability/skill";
import type { SlashCommand } from "../../capability/slash-command";
import type { CustomTool } from "../../capability/tool";
import type { LoadOptions, SourceMeta } from "../../capability/types";
import {
	disableProvider,
	enableProvider,
	getAllProvidersInfo,
	isProviderEnabled,
	loadCapability,
} from "../../discovery";
import { readDisabledServers, readEnabledServers } from "../../mcp/config-writer";
import { enablementAllowsPath } from "../enablement-manifest";
import type { ExtensionPluginMeta } from "../extensions/plugin-manifest";
import { readExtensionPluginMeta } from "../extensions/plugin-manifest";
import { disposePluginPrimitives } from "../plugins/runtime/cordis-primitives";
import { annotateBuiltinExtensions } from "./builtin-registry";
import { readPluginConfigStore } from "./plugin-config-store";
import type {
	DashboardState,
	Extension,
	ExtensionKind,
	ExtensionState,
	FlatTreeItem,
	ProviderTab,
	TreeNode,
} from "./types";
import { makeExtensionId, sourceFromMeta } from "./types";

/**
 * Settings manager interface for granular toggle persistence.
 */
export interface ExtensionSettingsManager {
	getDisabledExtensions(): string[];
	setDisabledExtensions(ids: string[]): void;
}

/**
 * 插件清单元数据 → Extension 的可选字段(无声明时返回空对象,
 * spread 进条目后不留痕迹)。
 */
function spreadPluginMeta(
	meta: ExtensionPluginMeta | null | undefined,
): Pick<
	Extension,
	| "config"
	| "configErrors"
	| "resources"
	| "host"
	| "readonly"
	| "components"
	| "experimental"
	| "icon"
	| "banner"
	| "presetOnly"
	| "packageName"
	| "packagePath"
	| "listedByDefault"
> {
	if (!meta) return {};
	const out: Pick<
		Extension,
		| "config"
		| "configErrors"
		| "resources"
		| "host"
		| "readonly"
		| "components"
		| "experimental"
		| "icon"
		| "banner"
		| "presetOnly"
		| "packageName"
		| "packagePath"
		| "listedByDefault"
	> = {};
	if (meta.experimental) out.experimental = true;
	if (meta.icon) out.icon = meta.icon;
	if (meta.banner) out.banner = meta.banner;
	if (meta.presetOnly) out.presetOnly = true;
	if (meta.packageName) out.packageName = meta.packageName;
	if (meta.packagePath) out.packagePath = meta.packagePath;
	if (meta.listedByDefault === false) out.listedByDefault = false;
	if (meta.fields.length > 0) out.config = meta.fields;
	if (meta.configErrors.length > 0) out.configErrors = meta.configErrors;
	if (meta.resources) out.resources = meta.resources;
	if (meta.host) out.host = meta.host;
	if (meta.host?.readonly) out.readonly = true;
	if (meta.components?.length) {
		out.components = meta.components.map(component => ({
			id: component.id,
			name: component.label ?? component.id,
			...(component.label ? { label: component.label } : {}),
			description: component.description,
			...(component.icon ? { icon: component.icon } : {}),
			...(component.packageName ? { packageName: component.packageName } : {}),
			enabled: true,
			canToggle: Boolean(component.entry),
		}));
	}
	return out;
}

/**
 * Load all extensions from all capabilities.
 */
/**
 * Providers whose items this host finds but never loads.
 *
 * Their packages name dependencies this host does not provide, so the entry
 * exists to be seen and handed to the agent as source, never enabled.
 */
const DISCOVERY_ONLY_PROVIDERS: ReadonlySet<string> = new Set(["dsh-plugins"]);

/**
 * Module entries the host may mount: native/musepi-extensions providers whose
 * manifest condition holds. Shared by the full inventory and the light nav
 * read so both see the same discovered set.
 */
async function loadLoadableModuleItems(
	capabilityId: string,
	loadOpts: LoadOptions<ExtensionModule>,
): Promise<ExtensionModule[]> {
	const modules = await loadCapability<ExtensionModule>(capabilityId, loadOpts);
	// MusePi 自有扩展 provider 是 "musepi-extensions"(discovery/builtin),
	// gemini 等外部工具用 "native" —— 两者都必须进扩展中心与
	// modes.list 的 extension-module 收集;其余 provider(gemini/
	// opencode/claude/codex 的外部扩展)仍按各自 tab 呈现。
	const nativeModules = modules.all.filter(
		module => module._source.provider === "native" || module._source.provider === "musepi-extensions",
	);
	// A module whose manifest condition does not hold is not loaded, so it is
	// not listed either. Listing it would be worse than omitting it: the row
	// would offer a switch that changes nothing, because the loader skips the
	// module on every start regardless of what the switch says.
	return (
		await Promise.all(
			nativeModules.map(async module => ({ module, allowed: await enablementAllowsPath(module.path) })),
		)
	)
		.filter(entry => {
			if (entry.allowed) return true;
			logger.debug("plugin module not listed: manifest condition does not hold", {
				name: entry.module.name,
				path: entry.module.path,
			});
			return false;
		})
		.map(entry => entry.module);
}

export interface ActiveModuleEntry {
	/** Display kind (`plugin-module` / `extension-module`). */
	kind: string;
	name: string;
	path: string;
}

/**
 * Active extension-module entries for the light nav projection: discovery and
 * enablement rules match {@link loadAllExtensions} (native providers,
 * manifest condition, disabled/shadowed/provider switches), without reading
 * plugin manifests or mounting every plugin to validate it. Used by
 * `extensions.nav` so the rail metadata does not wait on the full scan.
 */
export async function loadActiveModuleEntries(
	cwd: string | undefined,
	disabledIds: readonly string[],
	forceEnabledIds?: readonly string[],
	enabledOptionalIds?: readonly string[],
): Promise<ActiveModuleEntry[]> {
	const disabledExtensions = new Set(resolveEffectiveDisabledExtensions(disabledIds, enabledOptionalIds));
	const loadOpts: LoadOptions<ExtensionModule> = {
		...(cwd ? { cwd } : {}),
		includeDisabled: true,
		...(forceEnabledIds ? { forceEnabledIds: [...forceEnabledIds] } : {}),
	};
	const out: ActiveModuleEntry[] = [];
	for (const capabilityId of ["extension-modules", "host-plugins"]) {
		const modules = await loadLoadableModuleItems(capabilityId, loadOpts);
		for (const module of modules) {
			if (isPluginDisabled(disabledExtensions, module.name)) continue;
			if ((module as { _shadowed?: boolean })._shadowed) continue;
			if (!isProviderEnabled(module._source.provider)) continue;
			out.push({ kind: module.track, name: module.name, path: module.path });
		}
	}
	return out;
}

export async function loadAllExtensions(
	cwd?: string,
	disabledIds?: string[],
	forceEnabledIds?: string[],
	enabledOptionalIds?: readonly string[],
): Promise<Extension[]> {
	const extensions: Extension[] = [];
	const disabledExtensions = new Set<string>(
		resolveEffectiveDisabledExtensions(disabledIds ?? [], enabledOptionalIds),
	);

	// Helper to convert capability items to extensions
	function addItems<T extends { name: string; path: string; _source: SourceMeta }>(
		items: T[],
		kind: ExtensionKind,
		opts?: {
			/**
			 * Per-item kind override. The module capability carries BOTH plugin
			 * tracks in one list — `track` picks which kind the row reports
			 * (`plugin-module` vs `extension-module`). Other capabilities have a
			 * single track and leave this undefined.
			 */
			kindOf?: (item: T) => ExtensionKind;
			/**
			 * Per-item enable/disable/config key. Module entries key on the plugin
			 * NAME (`plugin-identity.ts`), matching the reference's `PluginEntryId`;
			 * the displayed `kind` is a classification label and is deliberately
			 * absent from the identity, so changing it cannot orphan a toggle.
			 */
			entryIdOf?: (item: T) => string;
			/** Per-item disabled check. Module rows match the exact bare package name. */
			isDisabledOf?: (item: T) => boolean;
			getDescription?: (item: T) => string | undefined;
			getTrigger?: (item: T) => string | undefined;
			getShadowedBy?: (item: T) => string | undefined;
			getPluginMeta?: (item: T) => ExtensionPluginMeta | null | undefined;
			getPluginConfigValues?: (item: T) => PluginConfigValues | undefined;
		},
	): void {
		for (const item of items) {
			const itemKind = opts?.kindOf?.(item) ?? kind;
			// Module rows identify by bare package name; other capabilities keep
			// their `kind:name` composite because they are not plugin packages.
			const id = opts?.entryIdOf?.(item) ?? makeExtensionId(itemKind, item.name);
			// Each lookup uses the exact identity displayed by its row.
			const isDisabled = opts?.isDisabledOf?.(item) ?? disabledExtensions.has(id);
			const isShadowed = (item as { _shadowed?: boolean })._shadowed;
			const providerEnabled = isProviderEnabled(item._source.provider);

			let state: ExtensionState;
			let disabledReason: "shadowed" | "provider-disabled" | "item-disabled" | undefined;

			// A discovered entry belongs to another agent. It has no enable switch
			// because nothing here could enable it, so it outranks the states that
			// describe this host's own on/off bookkeeping.
			if (DISCOVERY_ONLY_PROVIDERS.has(item._source.provider)) {
				state = "discovered";
			} else if (isDisabled) {
				state = "disabled";
				disabledReason = "item-disabled";
			} else if (isShadowed) {
				state = "shadowed";
				disabledReason = "shadowed";
			} else if (!providerEnabled) {
				state = "disabled";
				disabledReason = "provider-disabled";
			} else {
				state = "active";
			}

			const pluginMeta = opts?.getPluginMeta?.(item);
			const ownerPlugin = (item as { pluginId?: string }).pluginId ?? item._source.pluginId;
			extensions.push({
				id,
				kind: itemKind,
				name: item.name,
				displayName: pluginMeta?.label ?? item.name,
				description: pluginMeta?.description ?? opts?.getDescription?.(item),
				// 只有自带 `locale/*.json` 的包才带这两份映射：语言由界面挑，
				// daemon 不下判断（中文 TUI 与英文 GUI 可以是同一个 daemon）。
				...(pluginMeta?.labelText ? { displayNameI18n: pluginMeta.labelText } : {}),
				...(pluginMeta?.descriptionText ? { descriptionI18n: pluginMeta.descriptionText } : {}),
				trigger: opts?.getTrigger?.(item),
				path: item.path,
				source: sourceFromMeta(item._source),
				state,
				disabledReason,
				shadowedBy: opts?.getShadowedBy?.(item),
				...(ownerPlugin ? { pluginId: ownerPlugin } : {}),
				...spreadPluginMeta(pluginMeta),
				...(opts?.getPluginConfigValues ? { configValues: opts.getPluginConfigValues(item) } : {}),
				raw: pluginMeta?.host?.raw ?? item,
			});
		}
	}

	const loadOpts = {
		...(cwd ? { cwd } : {}),
		includeDisabled: true,
		...(forceEnabledIds ? { forceEnabledIds } : {}),
	};

	// The capability scans are independent directory reads. Start them all
	// before the first await so a cold inventory pays max(scan) instead of
	// sum(scan); consumers still await and append rows in the original order,
	// so the resulting inventory order and warning attribution do not move.
	type CapabilityRows<T> = { all: T[] };
	type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
	const settle = <T>(run: () => Promise<T>): Promise<Settled<T>> =>
		run().then(
			value => ({ ok: true as const, value }),
			error => ({ ok: false as const, error }),
		);
	const pendingCapabilities = new Map<string, Promise<Settled<CapabilityRows<unknown>>>>();
	const preloaded = <T>(id: string): Promise<Settled<CapabilityRows<T>>> => {
		let pending = pendingCapabilities.get(id);
		if (!pending) {
			pending = settle(() => loadCapability<unknown>(id, loadOpts) as Promise<CapabilityRows<unknown>>);
			pendingCapabilities.set(id, pending);
		}
		return pending as Promise<Settled<CapabilityRows<T>>>;
	};
	for (const id of [
		"skills",
		"rules",
		"tools",
		"extension-modules",
		"host-plugins",
		"mcps",
		"prompts",
		"slash-commands",
		"hooks",
		"context-files",
		"gui-motion",
		"extensions",
	]) {
		void preloaded(id);
	}

	// Load skills
	try {
		const loadedSkills = await preloaded<Skill>("skills");
		if (!loadedSkills.ok) throw loadedSkills.error;
		const skills = loadedSkills.value;
		addItems(skills.all, "skill", {
			getDescription: s => s.frontmatter?.description,
			getTrigger: s => s.frontmatter?.globs?.join(", "),
			getShadowedBy: item => (item as { _shadowedBy?: string })._shadowedBy,
		});
	} catch (error) {
		logger.warn("Failed to load skills capability", { error: String(error) });
	}

	// Load rules
	try {
		const loadedRules = await preloaded<Rule>("rules");
		if (!loadedRules.ok) throw loadedRules.error;
		const rules = loadedRules.value;
		addItems(rules.all, "rule", {
			getDescription: r => r.description,
			getTrigger: r => r.globs?.join(", ") || (r.alwaysApply ? "always" : undefined),
			getShadowedBy: item => (item as { _shadowedBy?: string })._shadowedBy,
		});
	} catch (error) {
		logger.warn("Failed to load rules capability", { error: String(error) });
	}

	// Load custom tools
	try {
		const loadedTools = await preloaded<CustomTool>("tools");
		if (!loadedTools.ok) throw loadedTools.error;
		const tools = loadedTools.value;
		addItems(tools.all, "tool", {
			getDescription: t => t.description,
			getShadowedBy: item => (item as { _shadowedBy?: string })._shadowedBy,
		});
	} catch (error) {
		logger.warn("Failed to load tools capability", { error: String(error) });
	}

	/**
	 * Add one plugin capability's rows.
	 *
	 * `extension-modules` and `host-plugins` report the same row shape; the
	 * loader that owns an entry supplies its `track`, which is also the row's
	 * displayed kind. Keeping them separate capabilities is what stops a
	 * listing surface from turning a process-scoped host package into a session
	 * candidate.
	 */
	const addPluginModuleRows = async (capabilityId: string): Promise<void> => {
		try {
			const loadableModules = await loadLoadableModuleItems(capabilityId, loadOpts);
			// 插件清单 config/resources(管理页):逐模块向上解析最近的
			// package.json 的 omp/pi 字段,fail-soft 校验后挂到条目上;已落盘的
			// 配置值同帧读出,经字段声明钳制后以 configValues 下发(表单初始值)。
			const pluginMetaByPath = new Map<string, ExtensionPluginMeta | null>();
			await Promise.all(
				loadableModules.map(async module => {
					pluginMetaByPath.set(module.path, await readExtensionPluginMeta(module.path));
				}),
			);
			const configStore = await readPluginConfigStore();
			addItems(loadableModules, "extension-module", {
				// The kind reports the loader for display. Enablement and config use
				// the same bare package name on both tracks.
				kindOf: item => item.track,
				entryIdOf: item => moduleEntryId(item.name),
				isDisabledOf: item => isPluginDisabled(disabledExtensions, item.name),
				getShadowedBy: item => (item as { _shadowedBy?: string })._shadowedBy,
				getPluginMeta: item => pluginMetaByPath.get(item.path) ?? null,
				getPluginConfigValues: item => {
					const meta = pluginMetaByPath.get(item.path);
					if (!meta || meta.fields.length === 0) return undefined;
					const stored = configStore[moduleEntryId(item.name)];
					return coerceConfigValues(meta.fields, stored);
				},
			});
		} catch (error) {
			logger.warn("Failed to load plugin module capability", { capabilityId, error: String(error) });
		}
	};

	// Session modules and process-scoped host plugins are separate lists: a
	// session loads the former, the host runtime mounts the latter once.
	await addPluginModuleRows("extension-modules");
	await addPluginModuleRows("host-plugins");

	// 扩展声明的虚拟技能(registerSkill):
	// 与文件技能同框展示为 skill 条目(provider "extension"),复用
	// artifact-compiler 的 load-once 缓存;扩展禁用/卸载后自动消失。
	// 必须在 extension-module 条目加入 extensions 之后执行。
	try {
		const { collectExtensionSkills } = await import("../../daemon/extension-artifact-compiler");
		const extSkills = await collectExtensionSkills(
			extensions
				.filter(e => e.kind === "extension-module")
				.map(e => ({ kind: e.kind, state: e.state, path: e.path })),
			cwd ?? getProjectDir(),
		);
		const extModuleOwners = new Map(
			extensions.filter(e => e.kind === "extension-module").map(e => [e.path, e.packageName ?? e.name]),
		);
		const extSkillByPath = new Map(extSkills.map(s => [`${s.extensionPath}#skill:${s.name}`, s]));
		addItems(
			extSkills.map(s => {
				const ownerPlugin = extModuleOwners.get(s.extensionPath);
				return {
					name: s.name,
					path: `${s.extensionPath}#skill:${s.name}`,
					_source: {
						provider: "extension",
						providerName: s.extensionPath,
						path: s.extensionPath,
						level: "user" as const,
						...(ownerPlugin ? { pluginId: ownerPlugin } : {}),
					},
				};
			}),
			"skill",
			{
				getDescription: item => extSkillByPath.get(item.path)?.description,
			},
		);
	} catch (error) {
		logger.warn("Failed to merge extension skills", { error: String(error) });
	}

	// 真实加载校验(fail-loud):active 的扩展模块逐个执行 factory,
	// 失败(语法/registerComponent 槽位校验/顶层抛错)写入 loadError ——
	// dashboard 与 agent 感知层可见,不再静默消失。禁用项跳过(未启用不加载)。
	if (cwd) {
		const { loadExtensions } = await import("../../extensibility/extensions/loader");
		await Promise.all(
			extensions
				.filter(e => e.kind === "extension-module" && e.state === "active")
				.map(async ext => {
					try {
						const result = await loadExtensions([ext.path], cwd);
						try {
							if (result.errors.length > 0) ext.loadError = result.errors[0]!.error;
						} finally {
							// The probe applies the entry (that is how a registration
							// error becomes a loadError), so its tool providers and
							// strategy registrations must be released here: the
							// inventory is a read, not a mount.
							for (const extension of result.extensions) await disposePluginPrimitives(extension);
						}
					} catch (error) {
						ext.loadError = String(error);
					}
				}),
		);
	}

	// Load MCP servers. The dashboard mirrors `/mcp list` (issue #3827) by
	// honoring the same disable signals: the dashboard-private settings list,
	// the per-server `enabled: false` flag, and the user-level `disabledServers`
	// denylist that `/mcp disable` writes through `setServerDisabled`. The
	// user-level `enabledServers` allowlist overrides a non-writable source's
	// `enabled: false` (e.g. opencode.json) but never the denylist.
	try {
		const userMcpPath = cwd ? getMCPConfigPath("user", cwd) : undefined;
		const [mcpDisabledNames, mcpForcedEnabled] = await Promise.all([
			userMcpPath
				? readDisabledServers(userMcpPath)
						.then(list => new Set(list))
						.catch(() => new Set<string>())
				: Promise.resolve(new Set<string>()),
			userMcpPath
				? readEnabledServers(userMcpPath)
						.then(list => new Set(list))
						.catch(() => new Set<string>())
				: Promise.resolve(new Set<string>()),
		]);
		const loadedMcps = await preloaded<MCPServer>("mcps");
		if (!loadedMcps.ok) throw loadedMcps.error;
		const mcps = loadedMcps.value;
		for (const server of mcps.all) {
			const id = makeExtensionId("mcp", server.name);
			const forced = mcpForcedEnabled.has(server.name);
			const sourceSaysDisabled = server.enabled === false && !forced;
			const isDisabled = mcpDisabledNames.has(server.name) || disabledExtensions.has(id) || sourceSaysDisabled;
			const isShadowed = (server as { _shadowed?: boolean })._shadowed;
			const providerEnabled = isProviderEnabled(server._source.provider);

			let state: ExtensionState;
			let disabledReason: "shadowed" | "provider-disabled" | "item-disabled" | undefined;

			if (isDisabled) {
				state = "disabled";
				disabledReason = "item-disabled";
			} else if (isShadowed) {
				state = "shadowed";
				disabledReason = "shadowed";
			} else if (!providerEnabled) {
				state = "disabled";
				disabledReason = "provider-disabled";
			} else {
				state = "active";
			}

			extensions.push({
				id,
				kind: "mcp",
				name: server.name,
				displayName: server.name,
				description: server.command || server.url,
				trigger: server.transport || "stdio",
				path: server._source.path,
				source: sourceFromMeta(server._source),
				...(server._source.pluginId ? { pluginId: server._source.pluginId } : {}),
				state,
				disabledReason,
				raw: server,
			});
		}
	} catch (error) {
		logger.warn("Failed to load mcps capability", { error: String(error) });
	}

	// Load prompts
	try {
		const loadedPrompts = await preloaded<Prompt>("prompts");
		if (!loadedPrompts.ok) throw loadedPrompts.error;
		const prompts = loadedPrompts.value;
		addItems(prompts.all, "prompt", {
			getDescription: () => undefined,
			getTrigger: p => `/prompts:${p.name}`,
			getShadowedBy: item => (item as { _shadowedBy?: string })._shadowedBy,
		});
	} catch (error) {
		logger.warn("Failed to load prompts capability", { error: String(error) });
	}

	// Load slash commands
	try {
		const loadedCommands = await preloaded<SlashCommand>("slash-commands");
		if (!loadedCommands.ok) throw loadedCommands.error;
		const commands = loadedCommands.value;
		addItems(commands.all, "slash-command", {
			getDescription: () => undefined,
			getTrigger: c => `/${c.name}`,
			getShadowedBy: item => (item as { _shadowedBy?: string })._shadowedBy,
		});
	} catch (error) {
		logger.warn("Failed to load slash-commands capability", { error: String(error) });
	}

	// Load hooks
	try {
		const loadedHooks = await preloaded<Hook>("hooks");
		if (!loadedHooks.ok) throw loadedHooks.error;
		const hooks = loadedHooks.value;
		for (const hook of hooks.all) {
			const id = makeExtensionId("hook", `${hook.type}:${hook.tool}:${hook.name}`);
			const isDisabled = disabledExtensions.has(id);
			const isShadowed = (hook as { _shadowed?: boolean })._shadowed;
			const providerEnabled = isProviderEnabled(hook._source.provider);

			let state: ExtensionState;
			let disabledReason: "shadowed" | "provider-disabled" | "item-disabled" | undefined;

			if (isDisabled) {
				state = "disabled";
				disabledReason = "item-disabled";
			} else if (isShadowed) {
				state = "shadowed";
				disabledReason = "shadowed";
			} else if (!providerEnabled) {
				state = "disabled";
				disabledReason = "provider-disabled";
			} else {
				state = "active";
			}

			extensions.push({
				id,
				kind: "hook",
				name: hook.name,
				displayName: hook.name,
				description: `${hook.type}-${hook.tool}`,
				trigger: `${hook.type}:${hook.tool}`,
				path: hook.path,
				source: sourceFromMeta(hook._source),
				...(hook._source.pluginId ? { pluginId: hook._source.pluginId } : {}),
				state,
				disabledReason,
				raw: hook,
			});
		}
	} catch (error) {
		logger.warn("Failed to load hooks capability", { error: String(error) });
	}

	// Load context files
	try {
		const loadedContextFiles = await preloaded<ContextFile>("context-files");
		if (!loadedContextFiles.ok) throw loadedContextFiles.error;
		const contextFiles = loadedContextFiles.value;
		for (const file of contextFiles.all) {
			// Extract filename from path for display
			const name = path.basename(file.path);
			const id = makeExtensionId("context-file", `${file.level}:${name}`);
			const isDisabled = disabledExtensions.has(id);
			const isShadowed = (file as { _shadowed?: boolean })._shadowed;
			const providerEnabled = isProviderEnabled(file._source.provider);

			let state: ExtensionState;
			let disabledReason: "shadowed" | "provider-disabled" | "item-disabled" | undefined;

			if (isDisabled) {
				state = "disabled";
				disabledReason = "item-disabled";
			} else if (isShadowed) {
				state = "shadowed";
				disabledReason = "shadowed";
			} else if (!providerEnabled) {
				state = "disabled";
				disabledReason = "provider-disabled";
			} else {
				state = "active";
			}

			extensions.push({
				id,
				kind: "context-file",
				name,
				displayName: name,
				description: file.level === "user" ? "User-level context" : "Project-level context",
				trigger: file.level,
				path: file.path,
				source: sourceFromMeta(file._source),
				state,
				disabledReason,
				raw: file,
			});
		}
	} catch (error) {
		logger.warn("Failed to load context-files capability", { error: String(error) });
	}

	// Load GUI motion packs (CSS overrides for the standard motion tokens
	// and keyframes; the renderer reads the file via fs.read on `path`).
	try {
		const loadedMotions = await preloaded<GuiMotion>("gui-motion");
		if (!loadedMotions.ok) throw loadedMotions.error;
		const motions = loadedMotions.value;
		addItems(motions.all, "gui-motion", {
			getDescription: () => "CSS motion pack (motion tokens + keyframes overrides)",
			getShadowedBy: item => (item as { _shadowedBy?: string })._shadowedBy,
		});
	} catch (error) {
		logger.warn("Failed to load gui-motion capability", { error: String(error) });
	}

	// Another agent's plugins, listed for reading rather than loading. They do not
	// come from a loadable capability: their packages name dependencies this host
	// does not provide, so the row exists to be handed to the agent as source.
	try {
		const loadedDiscovered = await preloaded<{
			name: string;
			path: string;
			_source: SourceMeta;
			manifest?: { name?: string; description?: string };
		}>("extensions");
		if (!loadedDiscovered.ok) throw loadedDiscovered.error;
		const discovered = loadedDiscovered.value;
		for (const item of discovered.all) {
			if (!DISCOVERY_ONLY_PROVIDERS.has(item._source.provider)) continue;
			extensions.push({
				id: makeExtensionId("extension-module", item.name),
				kind: "extension-module",
				name: item.name,
				displayName: item.manifest?.name ?? item.name,
				description: item.manifest?.description,
				path: item.path,
				source: sourceFromMeta(item._source),
				state: "discovered",
				raw: item,
			});
		}
	} catch (error) {
		logger.warn("Failed to load discovered plugin inventories", { error: String(error) });
	}

	// Distribution scope is an annotation. Every subsystem has its own discovered
	// plugin package, so this registry never creates a second inventory row.
	annotateBuiltinExtensions(extensions);

	return extensions;
}

/**
 * Build sidebar tree from extensions.
 * Groups by provider → kind.
 */
export function buildSidebarTree(extensions: Extension[]): TreeNode[] {
	const providers = getAllProvidersInfo();
	const tree: TreeNode[] = [];

	// Group extensions by provider and kind
	const byProvider = new Map<string, Map<ExtensionKind, Extension[]>>();

	for (const ext of extensions) {
		const providerId = ext.source.provider;
		if (!byProvider.has(providerId)) {
			byProvider.set(providerId, new Map());
		}
		const byKind = byProvider.get(providerId)!;
		if (!byKind.has(ext.kind)) {
			byKind.set(ext.kind, []);
		}
		byKind.get(ext.kind)!.push(ext);
	}

	// Build tree nodes for each provider. The native provider ("MusePi" —
	// ~/.musepi/agent config scans + builtin-annotated rows) is a first-class
	// node: M2.1 removed the skip-native special case so built-ins have the
	// same entry point as every other provider. Its master switch stays
	// read-only (native cannot be disabled), enforced in ExtensionList.
	for (const provider of providers) {
		const byKind = byProvider.get(provider.id);
		const kindNodes: TreeNode[] = [];
		let totalCount = 0;

		if (byKind && byKind.size > 0) {
			for (const [kind, exts] of byKind) {
				totalCount += exts.length;
				kindNodes.push({
					id: `${provider.id}:${kind}`,
					label: getKindDisplayName(kind),
					type: "kind",
					enabled: provider.enabled,
					collapsed: true,
					children: [],
					count: exts.length,
				});
			}

			// Sort kind nodes by count (most items first)
			kindNodes.sort((a, b) => (b.count || 0) - (a.count || 0));
		}

		tree.push({
			id: provider.id,
			label: provider.displayName,
			type: "provider",
			enabled: provider.enabled,
			collapsed: false,
			children: kindNodes,
			count: totalCount,
		});
	}

	return tree;
}

/**
 * Flatten tree for keyboard navigation.
 */
export function flattenTree(tree: TreeNode[]): FlatTreeItem[] {
	const flat: FlatTreeItem[] = [];
	let index = 0;

	function walk(node: TreeNode, depth: number): void {
		flat.push({ node, depth, index: index++ });
		if (!node.collapsed) {
			for (const child of node.children) {
				walk(child, depth + 1);
			}
		}
	}

	for (const node of tree) {
		walk(node, 0);
	}

	return flat;
}

/**
 * Apply fuzzy filter to extensions.
 */
export function applyFilter(extensions: Extension[], query: string): Extension[] {
	if (!query.trim()) {
		return extensions;
	}

	const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (tokens.length === 0) {
		return extensions;
	}

	return extensions.filter(ext => {
		const searchable = [
			ext.name,
			ext.displayName,
			ext.description || "",
			ext.trigger || "",
			ext.source.providerName,
			ext.kind,
		].join(" ");

		return tokens.every(token => fuzzyMatch(token, searchable).matches);
	});
}

/**
 * Get display name for extension kind.
 */
function getKindDisplayName(kind: ExtensionKind): string {
	switch (kind) {
		case "plugin-module":
		case "extension-module":
			return "Extension Modules";
		case "skill":
			return "Skills";
		case "rule":
			return "Rules";
		case "tool":
			return "Tools";
		case "mcp":
			return "MCP Servers";
		case "prompt":
			return "Prompts";
		case "instruction":
			return "Instructions";
		case "context-file":
			return "Context Files";
		case "hook":
			return "Hooks";
		case "slash-command":
			return "Slash Commands";
		case "magic-keyword":
			return "Magic Keywords";
		case "theme":
			return "Themes";
		case "tool-render":
			return "Tool Renderers";
		case "voice":
			return "Voice";
		case "terminal":
			return "Terminal";
		case "browser":
			return "Browser";
		case "computer":
			return "Computer Use";
		case "lsp":
			return "LSP";
		default:
			return kind;
	}
}

/**
 * Build provider tabs from extensions.
 */
export function buildProviderTabs(extensions: Extension[]): ProviderTab[] {
	const providers = getAllProvidersInfo();
	const tabs: ProviderTab[] = [];

	// Count extensions per provider
	const countByProvider = new Map<string, number>();
	for (const ext of extensions) {
		const count = countByProvider.get(ext.source.provider) ?? 0;
		countByProvider.set(ext.source.provider, count + 1);
	}

	// ALL tab first
	tabs.push({
		id: "all",
		label: "ALL",
		enabled: true,
		count: extensions.length,
	});

	// Provider tabs — native included (M2.1: no more skip-native; the built-in
	// story lives in the native "MusePi" tab + the musepi-extensions builtin
	// rows, both reachable from the tab bar).
	for (const provider of providers) {
		const count = countByProvider.get(provider.id) ?? 0;
		tabs.push({
			id: provider.id,
			label: provider.displayName,
			enabled: provider.enabled,
			count,
		});
	}

	// Sort: ALL first, then enabled by count, then disabled by count, then empty
	tabs.sort((a, b) => {
		if (a.id === "all") return -1;
		if (b.id === "all") return 1;

		// Categorize: 0 = enabled with content, 1 = disabled, 2 = empty+enabled
		const category = (t: ProviderTab) => {
			if (t.count === 0 && t.enabled) return 2; // empty
			if (!t.enabled) return 1; // disabled
			return 0; // enabled with content
		};

		const aCat = category(a);
		const bCat = category(b);
		if (aCat !== bCat) return aCat - bCat;

		// Within same category, sort by count descending
		return b.count - a.count;
	});

	return tabs;
}

/**
 * Filter extensions by provider tab.
 */
export function filterByProvider(extensions: Extension[], providerId: string): Extension[] {
	if (providerId === "all") {
		return extensions;
	}
	return extensions.filter(ext => ext.source.provider === providerId);
}

function isShadowedExtension(ext: Extension): boolean {
	if (ext.shadowedBy) return true;
	return Boolean((ext.raw as { _shadowed?: boolean } | null | undefined)?._shadowed);
}

/**
 * Apply setting-backed item disable overrides to an existing dashboard state.
 * This gives the UI immediate feedback while the full capability refresh runs.
 */
export function applyDisabledExtensionsToState(state: DashboardState, disabledIds: string[]): DashboardState {
	const disabled = new Set(disabledIds);
	const updateExtension = (ext: Extension): Extension => {
		if (disabled.has(ext.id)) {
			if (ext.state === "disabled" && ext.disabledReason === "item-disabled") return ext;
			return { ...ext, state: "disabled", disabledReason: "item-disabled" };
		}

		if (ext.state !== "disabled" || ext.disabledReason !== "item-disabled") return ext;
		if (!isProviderEnabled(ext.source.provider)) {
			return { ...ext, state: "disabled", disabledReason: "provider-disabled" };
		}

		if (isShadowedExtension(ext)) {
			const shadowed: Extension = { ...ext, state: "shadowed", disabledReason: "shadowed" };
			return shadowed;
		}

		const enabled: Extension = { ...ext, state: "active" };
		delete enabled.disabledReason;
		return enabled;
	};

	return {
		...state,
		extensions: state.extensions.map(updateExtension),
		tabFiltered: state.tabFiltered.map(updateExtension),
		searchFiltered: state.searchFiltered.map(updateExtension),
		selected: state.selected ? updateExtension(state.selected) : null,
	};
}

/** Re-read component enablement and settings-backed plugin configuration. */
export function applyPluginState(state: DashboardState, getRaw: (key: string) => unknown): DashboardState {
	const disabledValue = getRaw("disabledExtensionComponents");
	const disabledComponents = new Set(
		Array.isArray(disabledValue) ? disabledValue.filter(id => typeof id === "string") : [],
	);
	const updateExtension = (ext: Extension): Extension => {
		let out = ext;
		if (ext.components?.length) {
			out = {
				...out,
				components: ext.components.map(component => ({
					...component,
					enabled: !disabledComponents.has(`${ext.name}/${component.id}`),
				})),
			};
		}
		if (ext.host?.configStorage === "settings" && ext.config?.length) {
			const stored: Record<string, unknown> = {};
			for (const field of ext.config) {
				const raw = getRaw(field.key);
				if (raw !== undefined) stored[field.key] = raw;
			}
			out = { ...out, configValues: coerceConfigValues([...ext.config], stored) };
		}
		return out;
	};

	return {
		...state,
		extensions: state.extensions.map(updateExtension),
		tabFiltered: state.tabFiltered.map(updateExtension),
		searchFiltered: state.searchFiltered.map(updateExtension),
		selected: state.selected ? updateExtension(state.selected) : null,
	};
}

/**
 * Create initial dashboard state.
 */
export async function createInitialState(
	cwd?: string,
	disabledIds?: string[],
	enabledOptionalIds?: readonly string[],
): Promise<DashboardState> {
	const extensions = await loadAllExtensions(cwd, disabledIds, undefined, enabledOptionalIds);
	const tabs = buildProviderTabs(extensions);
	const tabFiltered = extensions; // "all" tab by default
	const searchFiltered = tabFiltered;

	return {
		tabs,
		activeTabIndex: 0,
		extensions,
		tabFiltered,
		searchFiltered,
		searchQuery: "",
		listIndex: 0,
		scrollOffset: 0,
		selected: searchFiltered[0] ?? null,
	};
}

/**
 * Toggle provider enabled state.
 */
export function toggleProvider(providerId: string): boolean {
	// native is the app's own config source and cannot be disabled
	// (daemon extensions.setProviderEnabled rejects it too).
	if (providerId === "native") return true;
	if (isProviderEnabled(providerId)) {
		disableProvider(providerId);
		return false;
	} else {
		enableProvider(providerId);
		return true;
	}
}

/**
 * Refresh state after toggle.
 */
export async function refreshState(
	state: DashboardState,
	cwd?: string,
	disabledIds?: string[],
	enabledOptionalIds?: readonly string[],
): Promise<DashboardState> {
	const extensions = await loadAllExtensions(cwd, disabledIds, undefined, enabledOptionalIds);
	const tabs = buildProviderTabs(extensions);

	// Get current provider from tabs
	const activeTab = state.tabs[state.activeTabIndex];
	const providerId = activeTab?.id ?? "all";

	// Re-apply filters
	const tabFiltered = filterByProvider(extensions, providerId);
	const searchFiltered = applyFilter(tabFiltered, state.searchQuery);

	// Find new index for current provider (tabs may have reordered)
	const newActiveTabIndex = tabs.findIndex(t => t.id === providerId);
	const activeTabIndex = newActiveTabIndex >= 0 ? newActiveTabIndex : 0;

	// Try to preserve selection
	const selectedId = state.selected?.id;
	let selected = selectedId ? searchFiltered.find(e => e.id === selectedId) : null;
	if (!selected && searchFiltered.length > 0) {
		selected = searchFiltered[Math.min(state.listIndex, searchFiltered.length - 1)];
	}

	return {
		...state,
		tabs,
		activeTabIndex,
		extensions,
		tabFiltered,
		searchFiltered,
		selected: selected ?? null,
		listIndex: selected ? searchFiltered.indexOf(selected) : 0,
	};
}
