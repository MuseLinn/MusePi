import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { EXTENSION_SLOT_DECLARATION, EXTENSION_SLOT_NAMES } from "@musepi/collab-proto/extension-slots";
import { SLOT_CATALOG, SLOT_PREFIX_CATALOG } from "@musepi/collab-proto/slot-catalog.generated";
import { getAgentDir, getPluginsDir, logger } from "@musepi/pi-utils";
import type {
	ConfigFieldDesc,
	PluginCompatibility,
	PluginComponentDecl,
	PluginComponentDesc,
	PluginRuntimeInventory,
	PluginStaticInventory,
} from "@musepi/pi-wire";
import { coerceConfigFieldValue, coerceConfigValues } from "@musepi/pi-wire";
import { invalidateCapabilityCache } from "../../capability";
import { isModuleEntryKind, LEGACY_EXTENSION_MODULE_KIND, PLUGIN_MODULE_KIND } from "../../capability/extension-module";
import {
	DEFAULT_DISABLED_PLUGINS,
	pluginEntryId,
	pluginNameOfEntryId,
	resolveEffectiveDisabledExtensions,
	setPluginEnabledIn,
} from "../../capability/plugin-identity";
import type { Settings } from "../../config/settings";
import type { ExtensionDestination } from "../../extensibility/destinations";
import type { LoadExtensionsResult, Extension as RuntimeExtension } from "../../extensibility/extensions/types";
import {
	extensionRemovalFacts,
	extensionRemovalTarget,
	indexManagedPluginSymlinks,
	managedExtensionRoots,
	removeManagedExtension,
} from "../../extensibility/extensions-center/removability";
import type { Extension } from "../../extensibility/extensions-center/types";
import {
	readCompatibilityExemptions,
	resolveCompatibilityPath,
	setVersionExemption,
} from "../../extensibility/plugins/compat/compatibility-store";
import { isHostedSlot } from "../../extensibility/plugins/management/capability-report";
import { buildPluginStaticInventory } from "../../extensibility/plugins/management/static-inventory";
import type { PluginManagementPackage } from "../../extensibility/plugins/profile/plugin-management";
import type { PluginRuntimeTarget } from "../../extensibility/plugins/runtime/mount";
import { presetsDir } from "../../presets/locations";
import type { ResolvedMode } from "../../presets/resolve";
import type { ArtifactServerHandle } from "../artifact-server";
import type { CordisDynamicPluginRuntime } from "../cordis-dynamic-plugins";
import type { LiveApplyTarget } from "../live-plugin-apply";
import type { WebRouteRegistry } from "../web-routes";
import type { DaemonService } from "./types";

/**
 * ExtensionService — 扩展/插件控制面（L2 宿主服务，P1 第十一刀抽取）。
 *
 * 轨道归属:**两轨共用**。这是两条轨道的管理面与 RPC 入口,不偏属其一:
 * `getExtensionRuntimeLoad` 走 cordis 宿主级装载(Track A),`listPlugins` /
 * `collectExtensionModes` 等读的是会话装配那份清单(Track B),`ext.call` 分发
 * 到实际持有该 RPC 的实例。**文件名的 `extension-` 是历史命名**(服务抽取时
 * cordis 插件系统尚未落地),不代表只服务 legacy 一侧。
 *
 * 能力缝声明（M2-2.4）：
 * - 输入：RPC `extensions.list` / `extensions.raw` / `extensions.setEnabled` /
 *   `extensions.setForceEnabled` / `extensions.setProviderEnabled`（统一扩展
 *   扫描、inspector 原文、条目/桌面外壳/供应商启停，写 settings 与 mcp.json
 *   denylist）、`extensions.setConfig`（插件清单声明式配置写入：按字段声明
 *   钳制后落盘 plugin-config-store 并扇出 extensions.changed）、`ext.call`
 *   （扩展 registerRpc 的 daemon 侧回调，仅限 active
 *   extension-module）、`plugins.list` / `plugins.packages` /
 *   `plugins.setEnabled`（插件扫描/已装清单/启停）。
 * - 输出：各 RPC 返回值原样；extensions.raw 超 16KB 截断；extensions.list
 *   聚合 tabs/providers/槽位组件/toolViews/状态栏段、shell 配置与「会话
 *   插件」面（显式扩展白名单的预设清单 + 每个 extension-module 的
 *   enabledInPresets）+ builtin 单元的 cordis 运行状态（runtime：fiberState/
 *   effects/operational,宿主注入 builtinRuntime）与声明式启用条件（activation）；
 *   三个 10s TTL 缓存（#extensionsCache/#pluginsCache/#pluginPackagesCache）随变更
 *   RPC 与宿主 watcher 失效；extensions.changed 广播经注入的 onChanged 扇出
 *   （宿主侧接 EventService，lazy 调用无循环）。另有宿主级扩展运行时加载
 *   缓存（#runtimeLoadCache，10s TTL，随运行时组合变更独立失效）——
 *   getExtensionRuntimeLoad 按会话同源 discovery 分支执行扩展入口代码，
 *   供 session-less RPC（design.systems.list 的宿主重放，M3 §3.7d）消费
 *   pending 注册，不经会话引导。
 * - 生命周期：无 start/stop——缓存惰性构建；宿主扩展 watcher 经
 *   invalidateCaches（及两个粒度更细的失效入口）统一失效，加载/卸载可逆。
 *
 * 范围边界（有意不包，P1 纪律）：
 * - 扩展 watcher（#startExtensionWatcher/#scheduleExtensionReload）、会话内
 *   HMR（#reloadChangedSessionExtensions）、marketplace 与 skills 两组 RPC
 *   原地留宿主（第十二刀）；`createExtensionManagerTools` 会话接线不属本
 *   服务（最后一刀）。
 * - 槽位契约单一权威仍是 collab-proto 的 EXTENSION_SLOT_DECLARATION（本服务
 *   只读透传，不再自行声明）。
 *
 * 从 server.ts 巨型 switch 的九个 case 与 #getExtensions 原样搬移（P1 纪律：
 * 纯搬移不改行为，docs/review/0.5.0-m2-daemon-host-layering.md §5）。
 */

/**
 * Serve a compiled module from the loopback artifact origin instead of inline
 * code. Keys carry the item's identity AND a content revision (dsh parity:
 * the revision identifies the desired code, the URL only selects its
 * immutable delivery resource), so a rebuilt module arrives under a NEW URL
 * and a renderer-side cache keyed by URL can never serve the previous
 * revision. Re-publishing prunes the slot's predecessor revisions from the
 * origin. Unchanged content keeps the same URL across boots, so the
 * browser's stored ETag still decides whether the bytes travel again.
 */
function publishArtifacts<T extends { code: string; css?: string; codeFile?: string; cssFile?: string }>(
	items: readonly T[],
	kind: string,
	identity: (item: T) => string,
	server: ArtifactServerHandle,
): Array<T & { url?: string; cssUrl?: string }> {
	const fileRev = (file: string): string => {
		const info = fs.statSync(file);
		return Bun.hash(`${file}:${info.size}:${Math.trunc(info.mtimeMs)}`).toString(36);
	};
	return items.map(item => {
		const { codeFile, cssFile, ...rest } = item;
		const base = `${kind}-${Bun.hash(identity(item)).toString(36)}`;
		if (codeFile) {
			// Build-time output: hand the origin the file and keep the bytes out of
			// the daemon's heap (and out of this response).
			const codeKey = `${base}-${fileRev(codeFile)}`;
			const url = server.publishFile(codeKey, codeFile);
			const keep = new Set([codeKey]);
			let cssUrl: string | undefined;
			if (cssFile) {
				const cssKey = `${base}-${fileRev(cssFile)}-css`;
				cssUrl = server.publishFile(cssKey, cssFile, "text/css; charset=utf-8");
				keep.add(cssKey);
			}
			server.prunePrefix(`${base}-`, keep);
			return {
				...rest,
				code: "",
				...(cssFile ? { css: undefined, cssUrl } : {}),
				url,
			} as T & { url?: string; cssUrl?: string };
		}
		if (!item.code) return rest as T & { url?: string; cssUrl?: string };
		const codeKey = `${base}-${Bun.hash(item.code).toString(36)}`;
		const url = server.publish(codeKey, item.code);
		const keep = new Set([codeKey]);
		let cssUrl: string | undefined;
		if (item.css) {
			// Component-scoped CSS is its own resource: a slot's stylesheet is
			// routinely larger than its code, and it revalidates the same way.
			const cssKey = `${base}-${Bun.hash(item.css).toString(36)}-css`;
			cssUrl = server.publish(cssKey, item.css, "text/css; charset=utf-8");
			keep.add(cssKey);
		}
		server.prunePrefix(`${base}-`, keep);
		return {
			...rest,
			code: "",
			css: undefined,
			url,
			...(cssUrl ? { cssUrl } : {}),
		} as T & { url?: string; cssUrl?: string };
	});
}

/** Inline delivery: materialize file-backed artifacts and drop their paths. */
function inlineArtifacts<T extends { code: string; css?: string; codeFile?: string; cssFile?: string }>(
	items: readonly T[],
): T[] {
	return items.map(item => {
		const { codeFile, cssFile, ...rest } = item;
		if (codeFile === undefined) return rest as T;
		const code = fs.readFileSync(codeFile, "utf8");
		const css = cssFile === undefined ? undefined : fs.readFileSync(cssFile, "utf8");
		return { ...rest, code, ...(css ? { css } : {}) } as T;
	});
}

export interface ExtensionServiceDeps {
	settings(): Settings | null;
	ensureRegistry(): Promise<unknown>;
	cwd(): string;
	webUrl(): string | null;
	/**
	 * The daemon's loopback web route table, when the web server is up.
	 * Extension-contributed HTTP routes are (re)mounted here.
	 */
	webRoutes?(): WebRouteRegistry | undefined;
	/**
	 * Loopback origin that serves compiled extension artifacts as resources.
	 * Present ⇒ a caller asking for `delivery: "url"` receives one URL per
	 * module instead of its code.
	 */
	artifacts?(): ArtifactServerHandle | undefined;
	/** web.port 发现文件的绝对路径（宿主计算：socket 目录下）。 */
	webPortFile(): string;
	/** 预设目录（宿主注入 #modesDir；缺省回退 $env/用户目录——测试可隔离）。 */
	modesDir?(): string;
	/** 宿主级 user 插件 cordis 运行时（收编第二刀：DaemonServer 惰性装配
	 *  CordisDynamicPluginRuntime；缺省走直接 loadExtensions——会话装载
	 *  语义不变的 fail-soft 回退）。 */
	dynamicRuntime?(): Promise<CordisDynamicPluginRuntime | undefined>;
	/** Active profile rows to mount alongside ordinary discovered extensions. */
	runtimeTargets?(): Promise<readonly PluginRuntimeTarget[]>;
	/** extensions.changed 广播（宿主接 EventService，lazy 调用无循环）。 */
	onChanged(): void;
	/** Home directory used to read profile presets (tests isolate it). */
	home?(): string;
	/** The profile's default Agent preset id (tests inject a fixture). */
	defaultPresetId?(): Promise<string>;
	/**
	 * Apply an entry-level plugin change to sessions that are already open
	 * (package enable/disable). Absent → the change lands with the next session.
	 */
	/** Replace the running instance after a config write (a config edit reloads). */
	applyLive?(target: LiveApplyTarget): Promise<{ errors: string[] }>;
	/** Update a volatile field in place across live sessions; true = no remount needed. */
	applyVolatileConfig?(entryPath: string, key: string, value: unknown): Promise<boolean>;
	/** Reload process-level host plugins whose effective config changed. */
	reloadHostPluginConfigs?(): Promise<unknown>;
	/**
	 * A namespace's declared config fields, when the caller can supply them
	 * without a full extension scan (tests, or a host that already has the
	 * manifest). Absent → the fields come from the scanned extension list.
	 */
	configFields?(namespace: string): Promise<ConfigFieldDesc[]> | ConfigFieldDesc[];
	/**
	 * Overrides the plugin-config store path (tests inject a temp file).
	 * Absent → the host's own `<agentDir>/extensions/plugin-config.json`,
	 * which is where a form's values belong.
	 */
	pluginConfigStorePath?(): string;
}

/** One row of a preset's flattened plugin composition (inventory plane). */
export interface PresetCompositionRowView {
	/** Module or extension name the row names. */
	readonly name: string;
	/** Composition row id, or null when the row declares none. */
	readonly entryId: string | null;
	/** Effective enablement after folding inherited rows. */
	readonly enabled: boolean;
	/** Root-fiber phase when the row is live; null when it is not mounted. */
	readonly fiberPhase: "active" | "failed" | null;
}

/** One agent preset's identity and flattened composition. */
export interface PresetCompositionView {
	readonly id: string;
	readonly label: string;
	/** Whether a session naming no preset composes this one. */
	readonly isDefault: boolean;
	readonly rows: PresetCompositionRowView[];
}

function effectiveDisabledExtensions(settings: Settings | null): string[] {
	return resolveEffectiveDisabledExtensions(
		(settings?.get("disabledExtensions") ?? []) as string[],
		(settings?.get("enabledOptionalExtensions") ?? []) as string[],
	);
}

/** Identity of the compiled contribution set. Cheap: the extensions' own
 *  identity/state plus the disabled-component denylist decide which slot
 *  components compile, so the client can poll a light response and only
 *  full-fetch when this changes. */
function componentVersionOf(extensions: readonly { id: string; state?: string; path: string }[]): string {
	let h = 0;
	for (const e of extensions) {
		const s = `${e.id}:${e.state ?? ""}:${e.path};`;
		for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
	}
	return `${extensions.length}:${(h >>> 0).toString(16)}`;
}

export class ExtensionService implements DaemonService {
	/** Disposers for the web routes we mounted; a reconcile drops them first. */
	#mountedWebRoutes: Array<() => void> = [];
	readonly key = "extensions";
	readonly routes = {
		"extensions.list": "list",
		"extensions.nav": "nav",
		"extensions.slots": "slotSnapshots",
		"extensions.raw": "raw",
		"extensions.setEnabled": "setEnabled",
		"extensions.setForceEnabled": "setForceEnabled",
		"extensions.setProviderEnabled": "setProviderEnabled",
		"extensions.setConfig": "setConfig",
		"extensions.setComponentEnabled": "setComponentEnabled",
		"extensions.setVersionExemption": "setVersionExemption",
		"extensions.remove": "removeExtension",
		"ext.call": "call",
		"plugins.list": "listPlugins",
		"plugins.packages": "pluginPackages",
		"plugins.setEnabled": "setPluginEnabled",
		"pluginConfig.form": "configForm",
		"pluginConfig.mutate": "configFormMutate",
		"hooks.info": "hooksInfo",
		"hooks.ensureDir": "hooksEnsureDir",
		"hooks.read": "hooksRead",
		"hooks.create": "hooksCreate",
		"hooks.delete": "hooksDelete",
	} as const;

	readonly #deps: ExtensionServiceDeps;

	/** TTL cache of the extension/plugin scan (settings → plugins tab). */
	#pluginsCache: {
		at: number;
		plugins: { path: string; label: string | null; tools: number; commands: number; handlers: number }[];
		errors: { path: string; error: string }[];
	} | null = null;

	/** TTL cache of the full installed-plugin inventory (settings → plugins
	 *  tab, enabled + disabled). */
	#pluginPackagesCache: {
		at: number;
		plugins: PluginManagementPackage[];
	} | null = null;

	/** TTL cache of the unified extension scan (extensions.list — the
	 *  Extension Control Center's 10 capability kinds, TUI parity).
	 *  Invalidated by the mutation RPCs below. */
	#extensionsCache: { at: number; extensions: Extension[] } | null = null;

	/** Last full nav snapshot (`destinations` + `slotKeys`), keyed by `version`.
	 *  Packaged builds without `MUSEPI_PLUGIN_ARTIFACTS` cannot answer nav from a
	 *  manifest; reusing the verified full-list snapshot stops the 10 s light poll
	 *  from wiping rail destinations back to `[]`. */
	#lastFullNav: { version: string; destinations: ExtensionDestination[]; slotKeys: string[] } | null = null;

	/** In-flight loads. The TTL caches only hold FINISHED results, so a burst
	 *  of RPCs during startup (session list + extensions.list + presets) each
	 *  started its own factory-evaluating load — eight applies of the same
	 *  bundled plugin in twenty seconds, and duplicate registrations racing
	 *  each other. Concurrent callers now share one load. */
	#extensionsInflight?: Promise<unknown[]>;
	#runtimeLoadInflight?: Promise<{ extensions: unknown[]; errors: unknown[] }>;

	/** TTL cache of the host-level extension runtime load (session-less
	 *  RPCs like design.systems.list consume queued registrations —
	 *  pendingDesignSystemRegistrations — without a session boot; M3 §3.7d).
	 *  Cleared everywhere #extensionsCache is. */
	#runtimeLoadCache: { at: number; result: LoadExtensionsResult } | null = null;

	/** mtime-keyed cache of static plugin inventories (`declared` + manifest version)
	 *  so extensions.list surfaces skills, suggestedPrompts, fileViewers, and metadata
	 *  for every plugin module without re-scanning unchanged directories on each poll. */
	#declaredCache = new Map<string, { mtimeMs: number; version?: string; declared?: PluginStaticInventory }>();

	constructor(deps: ExtensionServiceDeps) {
		this.#deps = deps;
	}

	#readPluginDeclared(
		pluginRoot: string,
		entryPath: string,
	): { version?: string; declared?: PluginStaticInventory } | undefined {
		if (!pluginRoot) return undefined;
		const pkgPath = path.join(pluginRoot, "package.json");
		let mtimeMs = 0;
		try {
			mtimeMs = fs.statSync(pkgPath).mtimeMs;
		} catch {
			return undefined;
		}
		const cached = this.#declaredCache.get(pluginRoot);
		if (cached && cached.mtimeMs === mtimeMs) {
			return { version: cached.version, declared: cached.declared };
		}
		let packageJson: Record<string, unknown> | undefined;
		try {
			const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				packageJson = parsed as Record<string, unknown>;
			}
		} catch {
			packageJson = undefined;
		}
		const version =
			typeof packageJson?.version === "string" && packageJson.version.trim()
				? packageJson.version.trim()
				: undefined;
		const relEntry = entryPath ? path.relative(pluginRoot, entryPath) : "";
		const extensionEntries = relEntry && !relEntry.startsWith("..") ? [relEntry] : [];
		let declared: PluginStaticInventory | undefined;
		try {
			declared = buildPluginStaticInventory({
				pluginPath: pluginRoot,
				packageJson,
				extensionEntries,
				isHostedSlot,
			});
		} catch {
			declared = undefined;
		}
		const entry = { mtimeMs, ...(version ? { version } : {}), ...(declared ? { declared } : {}) };
		this.#declaredCache.set(pluginRoot, entry);
		return { version, declared };
	}

	/** Resolve a bundled package by its canonical package name. */
	async #hostDeclaration(id: string): Promise<
		| {
				name: string;
				path: string;
				host?: Extension["host"];
				config: ConfigFieldDesc[];
				components: PluginComponentDecl[];
		  }
		| undefined
	> {
		const [{ discoverBundledPluginPaths }, { readExtensionPluginMeta }, { getExtensionNameFromPath }] =
			await Promise.all([
				import("../../discovery/builtin"),
				import("../../extensibility/extensions/plugin-manifest"),
				import("../../discovery/helpers"),
			]);
		for (const entryPath of await discoverBundledPluginPaths({ scope: "all" })) {
			const name = getExtensionNameFromPath(entryPath);
			if (name !== id) continue;
			const meta = await readExtensionPluginMeta(entryPath);
			if (!meta) return undefined;
			return { name, path: entryPath, host: meta.host, config: meta.fields, components: meta.components ?? [] };
		}
		return undefined;
	}

	async getExtensions(): Promise<Extension[]> {
		if (this.#extensionsCache && Date.now() - this.#extensionsCache.at <= 10_000) {
			return this.#extensionsCache.extensions;
		}
		// Single flight: the load evaluates every extension factory, and a
		// startup burst would otherwise start one per caller.
		this.#extensionsInflight ??= (async () => {
			const { loadAllExtensions } = await import("../../extensibility/extensions-center/state-manager");
			let settings = this.#deps.settings();
			if (!settings) {
				await this.#deps.ensureRegistry();
				settings = this.#deps.settings();
			}
			const disabledIds = (settings?.get("disabledExtensions") ?? []) as string[];
			const enabledOptionalIds = (settings?.get("enabledOptionalExtensions") ?? []) as string[];
			// omp 生态智能兼容:显式启用集(默认空的隐藏设置键)优先于优先级去重。
			// getRaw:forceEnabledExtensions 不在 schema(隐藏设置键),走原始读取。
			const forceIds = (settings?.getRaw("forceEnabledExtensions") ?? []) as string[];
			return await loadAllExtensions(this.#deps.cwd(), disabledIds, forceIds, enabledOptionalIds);
		})();
		try {
			const extensions = (await this.#extensionsInflight) as Extension[];
			this.#extensionsCache = { at: Date.now(), extensions };
			return extensions;
		} finally {
			this.#extensionsInflight = undefined;
		}
	}

	/**
	 * Mount every loaded extension's HTTP routes on the daemon's web server.
	 *
	 * Runs after the extension list is (re)built, so an install/uninstall/reload
	 * moves the routes with it. The routes are the extension's OWN namespace
	 * (`/api/<ns>/…` — the loader scoped them at registration), which is why
	 * this cannot collide with the renderer's static paths.
	 *
	 * ⚠️ **A path already claimed by another extension is reported, not
	 * overridden.** The route table would happily let the last registration win,
	 * and then the earlier plugin's panel would be served by a stranger's
	 * handler with nothing in any log. Skipping + warning keeps both the truth
	 * and the earlier plugin's data plane intact.
	 */
	#reconcileWebRoutes(extensions: readonly RuntimeExtension[]): void {
		const table = this.#deps.webRoutes?.();
		if (!table) return;
		const mounted = this.#mountedWebRoutes;
		this.#mountedWebRoutes = [];
		for (const dispose of mounted) dispose();
		// Ownership by absolute path: the namespace is already baked in, so two
		// extensions claiming one path is the collision to catch.
		const ownerOf = new Map<string, string>();
		for (const extension of extensions) {
			for (const route of extension.webRoutes) {
				const existing = ownerOf.get(route.path);
				if (existing !== undefined) {
					logger.warn(
						`extension web route "${route.path}" already served by ${existing}; skipping ${extension.path}`,
					);
					continue;
				}
				ownerOf.set(route.path, extension.path);
				try {
					this.#mountedWebRoutes.push(table.register(route));
				} catch (error) {
					logger.warn(`failed to mount web route "${route.path}": ${String(error)}`);
				}
			}
		}
	}

	/**
	 * 宿主级扩展运行时加载：按会话同源的 discovery 分支（configured 路径 +
	 * disabledExtensions 过滤 + ambient）执行扩展入口代码，返回
	 * LoadExtensionsResult（含 runtime.pendingDesignSystemRegistrations 等
	 * 排队注册）。供 session-less RPC（design.systems.list 的宿主重放，
	 * M3 §3.7d）消费——装包/卸包后经 invalidateExtensionsCache 失效重载。
	 * 10s TTL，并在清单或运行时组合变化时失效。
	 * 收编第二刀：宿主注入 dynamicRuntime 时经 cordis fiber 装载（每插件一
	 * fiber，登记 = 效果账本，卸载反向回收）；未注入（测试）回退 loadExtensions。
	 */
	async getExtensionRuntimeLoad(): Promise<LoadExtensionsResult> {
		if (this.#runtimeLoadCache && Date.now() - this.#runtimeLoadCache.at <= 10_000) {
			return this.#runtimeLoadCache.result;
		}
		// Single flight, same reason as getExtensions: this path APPLIES every
		// extension, so two callers racing it register the same plugin twice.
		this.#runtimeLoadInflight ??= (async () => {
			const { discoverExtensionPaths } = await import("../../extensibility/extensions");
			let settings = this.#deps.settings();
			if (!settings) {
				await this.#deps.ensureRegistry();
				settings = this.#deps.settings();
			}
			const configured = (settings?.get("extensions") ?? []) as string[];
			const disabledIds = effectiveDisabledExtensions(settings);
			const cwd = this.#deps.cwd();
			const paths = await discoverExtensionPaths(configured, cwd, disabledIds, { ambient: true });
			// 收编第二刀：宿主级装载切 cordis fiber（生命周期/效果账本/检视），
			// 与 loadExtensions 同结果形状；宿主未注入运行时（测试）回退直接装载。
			const dynamic = await this.#deps.dynamicRuntime?.();
			const runtimeTargets = dynamic ? ((await this.#deps.runtimeTargets?.()) ?? []) : [];
			// A composed row replaces the same entry's package-level discovery mount.
			// Otherwise every row would coexist with an extra unconfigured instance.
			const composedEntries = new Set(runtimeTargets.map(target => path.resolve(target.path)));
			const discoveredPaths = paths.filter(entry => !composedEntries.has(path.resolve(entry)));
			// 清单组件禁用面：disabledExtensionComponents 复合键
			// `<plugin>/<component>` 黑名单,reconcile 装载时跳过命中组件。
			const disabledComponents = new Set((settings?.get("disabledExtensionComponents") ?? []) as string[]);
			return (dynamic
				? await dynamic.loadAll([...discoveredPaths, ...runtimeTargets], cwd, disabledComponents)
				: await (await import("../../extensibility/extensions/loader")).loadExtensions(paths, cwd)) as unknown as {
				extensions: unknown[];
				errors: unknown[];
			};
		})();
		try {
			const result = (await this.#runtimeLoadInflight) as LoadExtensionsResult;
			this.#runtimeLoadCache = { at: Date.now(), result };
			// Routes belong to the RUNTIME load, not to the list rows: `webRoutes`
			// lives on the Extension the loader executed (the same object that
			// holds `rpcs`), while `getExtensions()` returns the center's
			// inventory rows — a different shape with no routes on it.
			this.#reconcileWebRoutes(result.extensions);
			return result;
		} finally {
			this.#runtimeLoadInflight = undefined;
		}
	}

	/** RPC extensions.slots — the read-only slot snapshot a remote peer may see.
	 *
	 * A peer (phone, browser, another machine) must be able to render the
	 * plugin surfaces the host already has, without ever receiving an execution
	 * surface. `extensions.list` is not that: it ships `code` / `codeFile` /
	 * `cssFile` per contribution — the compiled module the renderer evaluates —
	 * and re-serving it to a remote peer would hand anyone holding a share link
	 * the ability to execute host-authored JavaScript in their client.
	 *
	 * So this route returns only what a renderer needs to PLACE a surface:
	 * slot id, the extension that declared it, its label, order, entry id and
	 * icon. Nothing here is executable, and there is deliberately no field a
	 * future caller could fill with code — the omission is the contract.
	 *
	 * `on-demand` contributions are filtered out. They name seats that open
	 * from session content or an explicit host action; a peer has neither, and
	 * shipping them would advertise entries that cannot be opened.
	 *
	 * Scope: this is the declaration plane only. A data-shaped seat still needs
	 * its own read route (the host decides what that seat shows); this one
	 * answers "which seats exist and what are they called".
	 */
	async slotSnapshots(): Promise<{
		slots: Array<{
			slot: string;
			extensionId: string;
			label?: string;
			order?: number;
			id?: string;
		}>;
		version: string;
	}> {
		const extensions = await this.getExtensions();
		const { collectSlotComponents } = await import("../extension-artifact-compiler");
		const components = await collectSlotComponents(
			extensions.map(e => ({ kind: e.kind, state: e.state, path: e.path })),
			this.#deps.cwd(),
		);
		// Declarative projection only. Listed field by field rather than by
		// omitting keys from a spread, so a field added to SlotComponent later
		// cannot reach a peer by accident.
		const slots = components
			.filter(component => component.availability !== "on-demand")
			.map(component => ({
				slot: component.slot,
				extensionId: component.extensionId,
				...(component.label ? { label: component.label } : {}),
				...(component.order !== undefined ? { order: component.order } : {}),
				...(component.id ? { id: component.id } : {}),
			}))
			.sort((a, b) => a.slot.localeCompare(b.slot));
		return { slots, version: componentVersionOf(extensions) };
	}

	/** RPC extensions.list：扩展控制中心统一数据源（TUI /extensions parity）。
	 *
	 *  `components: false` omits the compiled slot/view payloads (compiled JS +
	 *  CSS per contribution, tens of MB once the desktop plugins are
	 *  discovered). The GUI polls this route every 10s; shipping the payload on
	 *  every poll blocks the renderer on a 40 MB JSON parse. The light form
	 *  still carries `version`, so a caller can full-fetch only when the
	 *  contribution set actually changed. */
	async list(params?: unknown) {
		// Phase timing, off by default: this call is the renderer's most
		// expensive boot-time request, and which phase owns the seconds is not
		// visible from the outside. `MUSEPI_EXTENSIONS_PROFILE=1` reports it.
		const profile = process.env.MUSEPI_EXTENSIONS_PROFILE === "1";
		const listStartedAt = profile ? performance.now() : 0;
		const marks: Array<[string, number]> = [];
		const collectMs: Record<string, number> = {};
		let lastAt = listStartedAt;
		const mark = (label: string): void => {
			if (!profile) return;
			const now = performance.now();
			marks.push([label, Math.round(now - lastAt)]);
			lastAt = now;
		};
		// 扩展控制中心统一数据源 (TUI /extensions parity): all 10
		// capability kinds normalized to one Extension shape with
		// three states (active/disabled/shadowed). raw is heavy and
		// served lazily via extensions.raw for the inspector.
		const extensions = await this.getExtensions();
		mark("extensions");
		// dsh `removable` parity: the Host owns the fact, the GUI only renders it.
		// Computed on every list (not folded into getExtensions) because it follows
		// the active profile's agent dir and the caller's cwd.
		const removalRoots = managedExtensionRoots({ userAgentDir: getAgentDir(), cwd: this.#deps.cwd() });
		const removalOpts = { pluginSymlinks: indexManagedPluginSymlinks(getPluginsDir()) };
		for (const ext of extensions) {
			if (!isModuleEntryKind(ext.kind)) continue;
			const facts = extensionRemovalFacts(ext, removalRoots, removalOpts);
			ext.removable = facts.removable;
			if (facts.removeBlockedReason) ext.removeBlockedReason = facts.removeBlockedReason;
			else delete ext.removeBlockedReason;
		}
		mark("removal");
		let s = this.#deps.settings();
		if (!s) {
			// Shell mode/enabled live in settings; bootstrap the shared
			// instance so the desktop-shell entry reports them even
			// before any session exists (fresh daemon + compat page).
			await this.#deps.ensureRegistry();
			s = this.#deps.settings();
		}
		// Desktop-shell config: the compat page /
		// GUI shell read enabled + mode + served origin from the
		// registry response (raw is stripped by the response mapping).
		const shellEnabled = s?.getRaw("shell.enabled");
		const shellMode = s?.getRaw("shell.mode");
		const shellCfg = {
			enabled: shellEnabled !== false,
			mode: shellMode === "extended" || shellMode === "enhanced" ? shellMode : "compatibility",
			webUrl: this.#deps.webUrl(),
		};
		// Settings-backed fields are configuration only. Package state comes from
		// disabledExtensions and component state from disabledExtensionComponents.
		for (const ext of extensions) {
			if (ext.host?.configStorage === "settings" && ext.config?.length && s) {
				const stored: Record<string, unknown> = {};
				for (const field of ext.config) stored[field.key] = s.getRaw(field.key);
				ext.configValues = coerceConfigValues([...ext.config], stored);
			}
		}
		mark("settings");
		// user 插件清单组件面（清单声明的组件）：manifest
		// `musepi.components` 声明的组件下发——entry 组件带宿主 fiber 运行时
		// 的真实数据（fiber 状态机/效果账本）,启用态读隐藏键
		// extensions.disabledComponents → disabledExtensionComponents 复合键
		// `<plugin>/<component>` 黑名单（无点号键,见 settings-schema 注释）;
		// fail-soft：运行时不可用（回退直接装载路径）时按启用渲染、无 runtime 行。
		const componentDenylist = new Set((s?.get("disabledExtensionComponents") ?? []) as string[]);
		// 宿主 fiber 检视面：组件运行态之外,本轮起同时带出版本与兼容性判定
		// （回退保护②）——豁免键 `name@version` 的输入与 GUI 归因渲染的数据源。
		let inspectedByName:
			| Map<
					string,
					{
						version?: string;
						compatibility?: PluginCompatibility;
						fiberState?: string;
						effectLabels: string[];
						runtimeInventory?: PluginRuntimeInventory;
						components: Map<string, { fiberState?: string; effectLabels: string[] }>;
					}
			  >
			| undefined;
		try {
			const dynamic = await this.#deps.dynamicRuntime?.();
			inspectedByName = new Map();
			for (const i of dynamic?.inspect() ?? []) {
				inspectedByName.set(i.name, {
					...(i.version ? { version: i.version } : {}),
					...(i.compatibility ? { compatibility: i.compatibility } : {}),
					fiberState: i.fiberState,
					effectLabels: i.effectLabels,
					...(i.runtimeInventory ? { runtimeInventory: i.runtimeInventory } : {}),
					components: new Map(
						i.components.map(c => [c.id, { fiberState: c.fiberState, effectLabels: c.effectLabels }]),
					),
				});
			}
			// Host-scope packages live on a process-level runtime, not the user
			// plugin runtime, but they are rows in the same list: fold their live
			// fiber state in so `runtime.fiberState`/`effects` does not silently
			// stop at the tenancy boundary.
			const { inspectHostPlugins } = await import("../../extensibility/plugins/runtime/host-runtime");
			for (const i of inspectHostPlugins()) {
				inspectedByName.set(i.name, {
					fiberState: i.fiberState,
					effectLabels: i.effectLabels,
					...(i.runtimeInventory ? { runtimeInventory: i.runtimeInventory } : {}),
					components: new Map(),
				});
			}
		} catch {
			inspectedByName = undefined;
		}
		mark("inspect");
		// Manifest component rows already ride on each extension (`getExtensions()`
		// reads each plugin manifest once). Re-reading every manifest here cost
		// seconds on the first list and hundreds of ms on every poll; overlay the
		// live denylist/fiber state on the rows instead.
		for (const ext of extensions) {
			if (!ext.components || ext.components.length === 0) continue;
			const runtimeComponents = inspectedByName?.get(ext.name)?.components;
			ext.components = ext.components.map(decl => {
				const denied = decl.canToggle === true && componentDenylist.has(`${ext.name}/${decl.id}`);
				const rt = runtimeComponents?.get(decl.id);
				return {
					id: decl.id,
					name: decl.name,
					...(decl.label ? { label: decl.label } : {}),
					description: decl.description,
					...(decl.icon ? { icon: decl.icon } : {}),
					...(decl.packageName ? { packageName: decl.packageName } : {}),
					enabled: !denied,
					canToggle: decl.canToggle,
					...(denied ? { disabledReason: "component-disabled" as const } : {}),
					...(rt?.fiberState ? { runtime: { fiberState: rt.fiberState, effects: rt.effectLabels.length } } : {}),
				} satisfies PluginComponentDesc;
			});
		}
		// 兼容面 + 版本透出（回退保护②）：宿主 fiber 检视面有的 extension-module
		// 条目如实带出版本与判定——incompatible 是结构化拒绝的证据面（GUI 归因
		// 段 + 豁免入口）,exempted 如实标注;无检视（运行时不可用）则不挂。
		// 在役记录的 exempted 标注须对照**当前**豁免清单复核：撤销只影响下次
		// 装配（不热卸载在役 fiber），但管理面必须讲当下真话——
		// 豁免已撤而记录仍标 exempted,GUI 会永远显示过期标注。缺票降级为
		// incompatible（unmetPeers 原样保留,作证据面）。fail-safe：坏文件 =
		// 零豁免,exempted 全部降级,不阻塞清单。
		const liveExemptions = readCompatibilityExemptions(resolveCompatibilityPath()).exemptions;
		for (const ext of extensions) {
			if (ext.kind !== LEGACY_EXTENSION_MODULE_KIND && ext.kind !== PLUGIN_MODULE_KIND) continue;
			const pluginRoot = ext.packagePath ?? path.dirname(ext.path);
			const staticMeta = this.#readPluginDeclared(pluginRoot, ext.path);
			if (staticMeta?.declared) ext.declared = staticMeta.declared;
			if (!ext.version && staticMeta?.version) ext.version = staticMeta.version;
			const inspected = inspectedByName?.get(ext.name);
			if (!inspected) continue;
			if (inspected.version) ext.version = inspected.version;
			if (inspected.fiberState) {
				ext.runtime = {
					fiberState: inspected.fiberState,
					effects: inspected.effectLabels.length,
					operational: ext.state === "active" ? "running" : "stopped",
				};
			}
			if (inspected.runtimeInventory) {
				ext.runtimeInventory = inspected.runtimeInventory;
			}
			if (!inspected.compatibility) continue;
			const gate = inspected.compatibility;
			if (
				gate.status === "exempted" &&
				liveExemptions[`${gate.plugin.name}@${gate.plugin.version}`]?.includes(gate.runtimeVersion) !== true
			) {
				ext.compatibility = { ...gate, status: "incompatible", code: "incompatible-peer" };
				continue;
			}
			ext.compatibility = gate;
		}
		// 「会话插件」面（预设启用轴）：Agent 预设声明的东西 → 每个扩展的
		// 「启用于」预设列表 + 顶部预设清单（GUI 切换器/分组）。
		//
		// A preset declares plugins two ways and BOTH feed this: the legacy
		// `extensions` whitelist and the `plugins` composition. Only the whitelist
		// used to be read, so a preset that composed a plugin showed nothing under
		// "enabled in" — the tag existed in the UI and had no data behind the half
		// of the feature that was newer. 三态白名单里 undefined = 全部启用，不构成
		// 「按预设提供」语义（只有显式声明的预设才算提供者）。fail-soft：预设面是
		// 增益信息，任何一步失败都不阻塞清单主数据。
		mark("compat");
		const presets: PresetCompositionView[] = [];
		const enabledInByName = new Map<string, string[]>();
		try {
			const { listModeIds, loadModeFile, resolveMode, ensureModeTemplates } = await import("../../presets/resolve");
			const { t } = await import("../../i18n/index.js");
			const { $env } = await import("@musepi/pi-utils");
			const { getExtensionNameFromPath } = await import("../../discovery/helpers");
			const { readDefaultPresetId } = await import("../../extensibility/plugins/profile/profile-presets");
			// A composition row names a PACKAGE, while the "enabled in" map is keyed
			// by the extension name derived from an entry path. Resolving the package
			// to its extension entries is what lets the two spellings meet.
			const home = this.#deps.home?.() ?? os.homedir();
			const { getEnabledPlugins, resolvePluginExtensionPaths } = await import(
				"../../extensibility/plugins/runtime/loader"
			);
			const installedPlugins = await getEnabledPlugins(this.#deps.cwd(), { home }).catch(() => []);
			const extensionNamesOfPackage = (packageName: string): string[] => {
				const plugin = installedPlugins.find(p => p.name === packageName);
				if (!plugin) return [];
				return resolvePluginExtensionPaths(plugin).map(entry => getExtensionNameFromPath(entry));
			};
			const defaultPresetId = await (
				this.#deps.defaultPresetId?.() ?? readDefaultPresetId(this.#deps.cwd(), home)
			).catch(() => "");
			/** Root-fiber phase of one named entry, for the inventory card status. */
			const fiberPhaseOf = (name: string): "active" | "failed" | null => {
				const entry = extensions.find(ext => getExtensionNameFromPath(ext.path) === name);
				if (entry?.loadError) return "failed";
				return entry?.state === "active" ? "active" : null;
			};
			/** A group row composes its children; only leaves name a module. */
			const leavesOf = (
				rows: readonly { name: string; id?: string; enabled?: boolean; group?: boolean; config?: unknown }[],
				inherited = true,
				out: Array<{ name: string; id: string | null; enabled: boolean }> = [],
			): Array<{ name: string; id: string | null; enabled: boolean }> => {
				for (const row of rows) {
					const enabled = inherited && row.enabled !== false;
					if (row.group && Array.isArray(row.config)) {
						leavesOf(row.config as typeof rows, enabled, out);
						continue;
					}
					out.push({ name: row.name, id: row.id ?? null, enabled });
				}
				return out;
			};
			const dir = this.#deps.modesDir?.() ?? presetsDir();
			ensureModeTemplates(dir);
			const definitions = new Map(listModeIds(dir).map(id => [id, loadModeFile(dir, id)]));
			const { collectProfilePresetDefinitions } = await import(
				"../../extensibility/plugins/profile/profile-presets"
			);
			for (const def of await collectProfilePresetDefinitions(this.#deps.cwd(), home)) {
				if (!definitions.has(def.id)) definitions.set(def.id, def);
			}
			for (const id of definitions.keys()) {
				let resolved: ResolvedMode | undefined;
				try {
					resolved = resolveMode(id, mid => definitions.get(mid) ?? loadModeFile(dir, mid));
				} catch {
					continue; // 环/悬空预设不参与启用面，与 modes.list 容错同口径
				}
				// A preset that declares neither an extension whitelist nor a plugin
				// composition contributes nothing to this axis.
				if (!resolved.extensionsExplicit && resolved.plugins.length === 0) continue;
				const builtinName = t(`preset ${id} name` as never);
				const label = !builtinName.startsWith("preset ") ? builtinName : (resolved.label ?? id);
				// The inventory plane: every row the preset composes, including a
				// disabled row a child uses to switch a parent's plugin off.
				const rows: PresetCompositionRowView[] = [];
				const seen = new Set<string>();
				const pushRow = (name: string, entryId: string | null, enabled: boolean): void => {
					const key = `${entryId ?? ""}\u0000${name}`;
					if (seen.has(key)) return;
					seen.add(key);
					rows.push({ name, entryId, enabled, fiberPhase: fiberPhaseOf(name) });
				};
				for (const name of resolved.extensions ?? []) pushRow(name, null, true);
				for (const leaf of leavesOf(resolved.plugins)) {
					const names = extensionNamesOfPackage(leaf.name);
					if (names.length === 0) pushRow(leaf.name, leaf.id, leaf.enabled);
					else for (const name of names) pushRow(name, leaf.id, leaf.enabled);
				}
				presets.push({ id, label, isDefault: id === defaultPresetId, rows });
				const contributed = rows.filter(row => row.enabled).map(row => row.name);
				for (const extName of contributed) {
					const list = enabledInByName.get(extName);
					if (list) {
						if (!list.includes(label)) list.push(label);
					} else enabledInByName.set(extName, [label]);
				}
			}
			for (const ext of extensions) {
				if (ext.kind !== LEGACY_EXTENSION_MODULE_KIND && ext.kind !== PLUGIN_MODULE_KIND) continue;
				const labels = enabledInByName.get(getExtensionNameFromPath(ext.path));
				if (labels && labels.length > 0) ext.enabledInPresets = labels;
			}
		} catch {
			// 预设面不可用 → 清单照常，只是没有「启用于」行。
		}
		mark("presets");
		const { buildProviderTabs } = await import("../../extensibility/extensions-center/state-manager");
		const tabs = buildProviderTabs(extensions);
		const { getAllProvidersInfo } = await import("../../capability");
		const providers = getAllProvidersInfo().map(p => ({
			id: p.id,
			displayName: p.displayName,
			enabled: p.enabled,
		}));
		mark("components");
		const version = componentVersionOf(extensions);
		// `components: false` is the renderer's 10 s poll and the rail's
		// metadata-first pass: the light shape carries none of the compiled
		// payloads and builds its rail metadata from the build manifest only,
		// so the collects must not run at all — on a cold cache they compile
		// every component graph just to throw the output away.
		const lightOnly = (params as { components?: unknown } | undefined)?.components === false;
		if (lightOnly) {
			const cachedNav = this.#lastFullNav && this.#lastFullNav.version === version ? this.#lastFullNav : null;
			let destinations: ExtensionDestination[] | undefined;
			let slotKeys: string[] | undefined;
			if (cachedNav) {
				destinations = cachedNav.destinations;
				slotKeys = cachedNav.slotKeys;
			} else if (process.env.MUSEPI_PLUGIN_ARTIFACTS) {
				// Rail metadata from the build manifest: no plugin load, no compile.
				// The full list reconciles any contribution the manifest cannot see.
				const { collectDestinations, collectDeclaredSlotKeys } = await import("../extension-artifact-compiler");
				const collectRows = extensions.map(e => ({ kind: e.kind, state: e.state, path: e.path }));
				destinations = await collectDestinations(collectRows, this.#deps.cwd(), { manifestOnly: true });
				mark("destinations");
				slotKeys = collectDeclaredSlotKeys(collectRows);
				mark("slotKeys");
			}
			if (profile) {
				logger.info("extensions.list phases", {
					marks: [...marks, ["total", Math.round(performance.now() - listStartedAt)]],
					collects: collectMs,
					light: true,
				});
			}
			return {
				extensions: extensions.map(({ raw: _raw, ...rest }) => rest),
				tabs,
				providers,
				version,
				...(destinations !== undefined ? { destinations } : {}),
				...(slotKeys !== undefined ? { slotKeys } : {}),
			};
		}
		const {
			collectSlotComponents,
			collectToolViews,
			collectStatusBarSegments,
			collectWidgetViews,
			collectMarkdownBlockViews,
			collectScrollbarSkins,
			collectSendFlightCurves,
			collectMotionEffects,
			collectUiThemes,
			collectDestinations,
			collectDeclaredSlotKeys,
			slotKeysOfComponents,
			extensionArtifactStats,
		} = await import("../extension-artifact-compiler");
		const collectRows = extensions.map(e => ({ kind: e.kind, state: e.state, path: e.path }));
		const cwd = this.#deps.cwd();
		const timed = async <T>(label: string, run: () => Promise<T>): Promise<T> => {
			if (!profile) return await run();
			const startedAt = performance.now();
			try {
				return await run();
			} finally {
				collectMs[label] = Math.round(performance.now() - startedAt);
			}
		};
		// Renderer-side contribution surfaces are independent reads over the same
		// active entries, so run them concurrently: the shared load / compile gates
		// dedupe and bound the heavy work instead of serialising every collector
		// behind the previous one.
		const [
			components,
			toolViews,
			widgets,
			markdownBlocks,
			statusBarSegments,
			scrollbarSkins,
			sendFlightCurves,
			motionEffects,
			uiThemesResult,
			destinations,
		] = await Promise.all([
			timed("slots", () => collectSlotComponents(collectRows, cwd)),
			// Per-tool views (registerToolView): replacing the built-in renderer.
			timed("toolViews", () => collectToolViews(collectRows, cwd)),
			// Widget types (registerWidget): metadata + compiled renderer module.
			timed("widgets", () => collectWidgetViews(collectRows, cwd)),
			// Markdown block renderers (registerMarkdownBlock) by kind.
			timed("markdownBlocks", () => collectMarkdownBlockViews(collectRows, cwd)),
			// Status-bar segments (registerStatusBarSegment), ordered by `order`.
			timed("statusBar", () => collectStatusBarSegments(collectRows, cwd)),
			// Scrollbar skins (registerScrollbarSkin): merged by id over built-ins.
			timed("skins", () => collectScrollbarSkins(collectRows, cwd)),
			// Send-flight curves & landing effects (registerSendFlightCurve / registerMotionEffect).
			timed("motionCurves", () => collectSendFlightCurves(collectRows, cwd)),
			timed("motionEffects", () => collectMotionEffects(collectRows, cwd)),
			// Declarative GUI themes (`ctx.ui.theme` / `registerUiTheme`).
			timed("uiThemes", () => collectUiThemes(collectRows, cwd)),
			// Rail destinations (registerDestination): merged by id over built-ins.
			timed("destinations", () => collectDestinations(collectRows, cwd)),
		]);
		mark("collects");
		// Seat keys of the compiled set: authoritative for the rail's built-in
		// gates once the full payload lands (third-party plugins included).
		const slotKeys = slotKeysOfComponents(components);
		this.#lastFullNav = { version, destinations, slotKeys };
		mark("registry");
		const artifacts =
			(params as { delivery?: unknown } | undefined)?.delivery === "url" ? this.#deps.artifacts?.() : undefined;
		const delivered = artifacts
			? {
					components: publishArtifacts(
						components,
						"slot",
						c => `${c.extensionId}|${c.slot}|${c.label ?? ""}`,
						artifacts,
					),
					toolViews: publishArtifacts(toolViews, "tool", v => `${v.extensionId}|${v.tool}`, artifacts),
					// Widgets stay inline: the board stores a card's compiled source with
					// the card, so a URL there would outlive the artifact it points at.
					widgets,
					markdownBlocks,
				}
			: { components: inlineArtifacts(components), toolViews, widgets };
		mark("publish");
		if (profile) {
			logger.info("extensions.list phases", {
				marks: [...marks, ["total", Math.round(performance.now() - listStartedAt)]],
				collects: collectMs,
				cache: extensionArtifactStats(),
				delivery: artifacts ? "url" : "inline",
				light: false,
			});
		}
		return {
			extensions: extensions.map(({ raw: _raw, ...rest }) => rest),
			tabs,
			providers,
			version,
			components: delivered.components,
			toolViews: delivered.toolViews,
			widgets: delivered.widgets,
			markdownBlocks: delivered.markdownBlocks,
			statusBarSegments,
			scrollbarSkins,
			sendFlightCurves,
			motionEffects,
			uiThemes: uiThemesResult.themes,
			destinations,
			slotKeys,
			// Desktop-shell config: enabled/mode/
			// webUrl read by the compat page + GUI shell.
			shell: shellCfg,
			// 「会话插件」面：显式扩展白名单的预设清单（GUI 切换器）。
			presets,
			// 槽位契约单一权威(collab-proto):GUI 据此诊断未挂载槽位。
			slots: {
				exact: [...EXTENSION_SLOT_NAMES],
				prefixes: [...EXTENSION_SLOT_DECLARATION.prefixes],
				catalog: SLOT_CATALOG,
				prefixCatalog: SLOT_PREFIX_CATALOG,
			},
		};
	}

	/**
	 * RPC extensions.nav — rail navigation metadata without the inventory scan
	 * or the compiled payloads.
	 *
	 * The renderer asks for this the moment the socket opens: it reads only the
	 * module capability rows (same discovery/enablement rules as the full
	 * inventory) and resolves destinations + seat keys from the build manifest,
	 * so a cold boot answers in milliseconds instead of waiting for
	 * `extensions.list` to scan every capability and compile every slot. A
	 * plugin the manifest cannot answer for is left to the full list, which
	 * reconciles the same fields (`destinations`, `slotKeys`). Disabled,
	 * shadowed, provider-disabled and manifest-condition-skipped entries never
	 * appear, so removing a contribution still removes its rail row.
	 */
	async nav() {
		const profile = process.env.MUSEPI_EXTENSIONS_PROFILE === "1";
		const marks: Array<[string, number]> = [];
		let lastAt = performance.now();
		const mark = (label: string): void => {
			if (!profile) return;
			const now = performance.now();
			marks.push([label, Math.round(now - lastAt)]);
			lastAt = now;
		};
		if (!process.env.MUSEPI_PLUGIN_ARTIFACTS && this.#lastFullNav) {
			return {
				destinations: this.#lastFullNav.destinations,
				slotKeys: this.#lastFullNav.slotKeys,
			};
		}
		const cwd = this.#deps.cwd();
		let settings = this.#deps.settings();
		if (!settings) {
			// Only the two enablement lists are needed here. `Settings.init` is
			// the same singleton the host's registry bootstrap calls first, so
			// this shares its in-flight load without waiting for model/agent
			// discovery (which held the old `ensureRegistry` path for seconds).
			try {
				const { Settings } = await import("../../config/settings");
				settings = await Settings.init({ cwd, agentDir: getAgentDir() });
			} catch {
				settings = null;
			}
		}
		mark("settings");
		const disabledIds = (settings?.get("disabledExtensions") ?? []) as string[];
		const enabledOptionalIds = (settings?.get("enabledOptionalExtensions") ?? []) as string[];
		const forceIds = (settings?.getRaw("forceEnabledExtensions") ?? []) as string[];
		const { loadActiveModuleEntries } = await import("../../extensibility/extensions-center/state-manager");
		const entries = await loadActiveModuleEntries(cwd, disabledIds, forceIds, enabledOptionalIds);
		mark("modules");
		const rows = entries.map(entry => ({ kind: entry.kind, state: "active", path: entry.path }));
		const { collectDestinations, collectDeclaredSlotKeys } = await import("../extension-artifact-compiler");
		const destinations = await collectDestinations(rows, cwd, { manifestOnly: true });
		mark("destinations");
		const slotKeys = collectDeclaredSlotKeys(rows);
		mark("slotKeys");
		if (profile) {
			const total = marks.reduce((sum, [, ms]) => sum + ms, 0);
			logger.info("extensions.nav phases", { marks: [...marks, ["total", total]] });
		}
		return { destinations, slotKeys };
	}

	/** RPC extensions.raw：inspector 面板的条目原文（JSON，超 16KB 截断）。 */
	async raw(params: unknown) {
		// Raw capability item for the inspector panel (JSON, capped).
		const p = (params ?? {}) as { id: string };
		const extensions = await this.getExtensions();
		const ext = extensions.find(e => e.id === p.id);
		if (!ext) throw new Error(`unknown extension: ${p.id}`);
		const text = JSON.stringify(ext.raw, null, 2);
		return { raw: text.length > 16 * 1024 ? `${text.slice(0, 16 * 1024)}\n… (truncated)` : text };
	}

	/** Enable or disable an extension using its canonical inventory identity. */
	async setEnabled(params: unknown) {
		const p = (params ?? {}) as { id: string; enabled: boolean; mode?: string };
		let settings = this.#deps.settings();
		if (!settings) {
			await this.#deps.ensureRegistry();
			settings = this.#deps.settings();
		}
		if (!settings) throw new Error("settings unavailable");
		const hostExtension = await this.#hostDeclaration(p.id);
		if (hostExtension?.host?.readonly) {
			throw new Error(`extensions.setEnabled: ${p.id} is read-only and has no enablement control`);
		}
		if (hostExtension?.name === "desktop-shell") {
			if (typeof p.mode === "string") {
				const mode: string = p.mode;
				if (mode !== "compatibility" && mode !== "extended" && mode !== "enhanced") {
					throw new Error(`invalid shell mode: ${mode}`);
				}
				settings.set("shell.mode" as Parameters<Settings["set"]>[0], mode as never);
			}
			settings.set("shell.enabled" as Parameters<Settings["set"]>[0], p.enabled as never);
			const webPortFile = this.#deps.webPortFile();
			const webUrl = this.#deps.webUrl();
			if (p.enabled && webUrl) {
				const port = new URL(webUrl).port;
				if (port) {
					try {
						await fs.promises.writeFile(webPortFile, port, "utf8");
					} catch {
						// The RPC state remains authoritative if discovery-file writing fails.
					}
				}
			} else {
				try {
					await fs.promises.unlink(webPortFile);
				} catch {
					// The discovery file is already absent.
				}
			}
		}
		if (p.id.startsWith("mcp:")) {
			const { setMcpServerEnabled } = await import("../../mcp/config-writer");
			const { getMCPConfigPath } = await import("@musepi/pi-utils");
			await setMcpServerEnabled({
				userPath: getMCPConfigPath("user", this.#deps.cwd()),
				projectPath: getMCPConfigPath("project", this.#deps.cwd()),
				sourcePath: undefined,
				name: p.id.slice("mcp:".length),
				enabled: p.enabled,
			});
			const stored = [...((settings.get("disabledExtensions") ?? []) as string[])];
			const had = stored.indexOf(p.id);
			if (p.enabled && had !== -1) {
				stored.splice(had, 1);
				settings.set("disabledExtensions", stored);
				await settings.flush();
			}
		} else {
			const entry = hostExtension
				? undefined
				: (await this.getExtensions()).find(extension => extension.id === p.id);
			if (!hostExtension && !entry) throw new Error(`unknown extension: ${p.id}`);
			const pluginName = hostExtension?.name ?? pluginNameOfEntryId(p.id);
			if (pluginName !== undefined) {
				const stored = (settings.get("disabledExtensions") ?? []) as string[];
				settings.set("disabledExtensions", setPluginEnabledIn(stored, pluginName, p.enabled));
				if (DEFAULT_DISABLED_PLUGINS.has(pluginName)) {
					const optedIn = ((settings.get("enabledOptionalExtensions") ?? []) as string[]).filter(
						id => id !== pluginName,
					);
					if (p.enabled) optedIn.push(pluginName);
					settings.set("enabledOptionalExtensions", optedIn);
				}
				await settings.flush();
				if (hostExtension || entry?.kind === PLUGIN_MODULE_KIND) {
					const runtime = await this.#deps.dynamicRuntime?.();
					if (runtime) {
						if (p.enabled) await runtime.reloadPlugin(pluginName);
						else await runtime.unloadPlugin(pluginName);
					}
				}
			} else {
				const disabled = [...((settings.get("disabledExtensions") ?? []) as string[])];
				const i = disabled.indexOf(p.id);
				if (p.enabled && i >= 0) disabled.splice(i, 1);
				if (!p.enabled && i < 0) disabled.push(p.id);
				settings.set("disabledExtensions", disabled);
				await settings.flush();
			}
			// One extension-module entry toggled: hand exactly that entry to open
			// sessions. Non-module rows (skill/tool/mcp/theme) are not extension
			// entries a session can mount, so they keep their next-session
			// semantics rather than failing a load that was never valid.
			if (entry && isModuleEntryKind(entry.kind)) {
				await this.#deps.applyLive?.(p.enabled ? { add: [entry.path] } : { remove: [entry.path] });
			}
		}
		this.#extensionsCache = null;
		this.#runtimeLoadCache = null;
		this.#deps.onChanged();
		return { ok: true };
	}

	/**
	 * RPC extensions.remove: delete a user-owned extension module.
	 *
	 * The listing decides what to render; this call decides what may actually
	 * disappear. Same fact source (`extensionRemovalFacts`), same managed roots,
	 * so a stale or forged list row cannot turn into a delete of a bundled unit
	 * or an arbitrary configured path. Removal deletes the entry's own directory
	 * (a package's supporting modules live beside its entry file), detaches it
	 * from open sessions, and clears the enable/component/path residue so the
	 * next list does not show a ghost.
	 */
	async removeExtension(params: unknown) {
		const p = (params ?? {}) as { id?: unknown; path?: unknown };
		if (typeof p.id !== "string" || p.id.length === 0) {
			throw new Error("extensions.remove: id required");
		}
		let settings = this.#deps.settings();
		if (!settings) {
			await this.#deps.ensureRegistry();
			settings = this.#deps.settings();
		}
		const extensions = await this.getExtensions();
		const candidates = extensions.filter(extension => extension.id === p.id);
		const requestedPath = typeof p.path === "string" ? p.path : undefined;
		const ext = requestedPath
			? (candidates.find(extension => path.resolve(extension.path) === path.resolve(requestedPath)) ?? undefined)
			: candidates[0];
		if (!ext) throw new Error(`unknown extension: ${p.id}`);
		if (!isModuleEntryKind(ext.kind)) {
			throw new Error(`extensions.remove: ${p.id} is not an extension module`);
		}
		const roots = managedExtensionRoots({ userAgentDir: getAgentDir(), cwd: this.#deps.cwd() });
		const removalOpts = { pluginsDir: getPluginsDir() };
		const target = extensionRemovalTarget(ext, roots, removalOpts);
		if (target === null) {
			const reason = extensionRemovalFacts(ext, roots, removalOpts).removeBlockedReason ?? "not-removable";
			throw new Error(`extensions.remove: ${p.id} is not removable (${reason})`);
		}
		// Unload before deleting: a live fiber holding code from a directory that
		// is about to disappear would fail its next reload with ENOENT instead of
		// the deletion the person asked for.
		try {
			const runtime = await this.#deps.dynamicRuntime?.();
			await runtime?.unloadPlugin?.(ext.name);
		} catch (error) {
			logger.warn("extensions.remove: runtime unload failed", { plugin: ext.name, error: String(error) });
		}
		await removeManagedExtension(target);
		// Open sessions still hold the tool/handler registrations; removal is the
		// same live-apply path an uninstall uses. Absent → next session.
		try {
			await this.#deps.applyLive?.({ remove: [ext.path] });
		} catch (error) {
			logger.warn("extensions.remove: live detach failed", { plugin: ext.name, error: String(error) });
		}
		if (settings) {
			const disabled = (settings.get("disabledExtensions") ?? []) as string[];
			const staleIds = new Set([
				ext.name,
				ext.id,
				`path:${ext.path}`,
				`extension-module:${ext.name}`,
				`plugin-module:${ext.name}`,
			]);
			const nextDisabled = disabled.filter(id => !staleIds.has(id));
			if (nextDisabled.length !== disabled.length) {
				settings.set("disabledExtensions", nextDisabled as never);
			}
			const components = (settings.get("disabledExtensionComponents") ?? []) as string[];
			const nextComponents = components.filter(id => !id.startsWith(`${ext.name}/`));
			if (nextComponents.length !== components.length) {
				settings.set("disabledExtensionComponents", nextComponents as never);
			}
			const forceRaw = (settings.getRaw("forceEnabledExtensions") ?? []) as string[];
			const force = forceRaw.filter(id => id !== ext.name);
			if (force.length !== forceRaw.length) {
				settings.set("forceEnabledExtensions" as Parameters<Settings["set"]>[0], force as never);
			}
			const configured = (settings.get("extensions") ?? []) as string[];
			const samePath = (entry: string): boolean => {
				const resolved = path.isAbsolute(entry) ? entry : path.resolve(this.#deps.cwd(), entry);
				return path.resolve(resolved) === path.resolve(target) || path.resolve(resolved) === path.resolve(ext.path);
			};
			const nextConfigured = configured.filter(entry => !samePath(entry));
			if (nextConfigured.length !== configured.length) {
				settings.set("extensions", nextConfigured as never);
			}
			await settings.flush();
		}
		this.invalidateCaches();
		this.#pluginPackagesCache = null;
		this.invalidateExtensionsCache();
		this.#deps.onChanged();
		return { ok: true as const, name: ext.name, path: target };
	}

	/** Enable or disable one declared Cordis entry component. */
	async setComponentEnabled(params: unknown) {
		const p = (params ?? {}) as { id?: unknown; component?: unknown; enabled?: unknown };
		if (typeof p.id !== "string" || typeof p.component !== "string" || typeof p.enabled !== "boolean") {
			throw new Error("extensions.setComponentEnabled: id, component and enabled are required");
		}
		let settings = this.#deps.settings();
		if (!settings) {
			await this.#deps.ensureRegistry();
			settings = this.#deps.settings();
		}
		if (!settings) throw new Error("extensions.setComponentEnabled: settings unavailable");
		const hostExtension = await this.#hostDeclaration(p.id);
		const entry = hostExtension ? undefined : (await this.getExtensions()).find(extension => extension.id === p.id);
		const pluginName = hostExtension?.name ?? pluginNameOfEntryId(p.id);
		const declared = hostExtension
			? hostExtension.components.some(component => component.id === p.component && Boolean(component.entry))
			: entry !== undefined &&
				isModuleEntryKind(entry.kind) &&
				entry.components?.some(component => component.id === p.component && component.canToggle) === true;
		if (pluginName === undefined || !declared) {
			throw new Error(`extensions.setComponentEnabled: "${p.component}" is not a declared component of ${p.id}`);
		}
		const runtime = await this.#deps.dynamicRuntime?.();
		if (!runtime) throw new Error("extensions.setComponentEnabled: cordis dynamic runtime unavailable");
		await this.getExtensionRuntimeLoad();
		await runtime.setComponentEnabled(pluginName, p.component, p.enabled);
		const denylist = [...((settings.get("disabledExtensionComponents") ?? []) as string[])];
		const key = `${pluginName}/${p.component}`;
		const i = denylist.indexOf(key);
		if (p.enabled && i >= 0) denylist.splice(i, 1);
		if (!p.enabled && i < 0) denylist.push(key);
		settings.set("disabledExtensionComponents", denylist);
		await settings.flush();
		// Component state is applied from settings on every list call. The package
		// inventory is unchanged; only the runtime composition needs rebuilding.
		this.#runtimeLoadCache = null;
		this.#deps.onChanged();
		return { ok: true, denied: denylist };
	}

	/** RPC extensions.setVersionExemption：授予/撤销兼容性精确版本豁免
	 *  （回退保护②的「知情接受」入口）。
	 *  只能批当前运行时版本;落盘 agentDir/compatibility.json（原子写）后失效清单缓存并扇出
	 *  extensions.changed——GUI 重拉即见 exempted 标注,下次装配即放行。 */
	async setVersionExemption(params: unknown) {
		const p = (params ?? {}) as {
			package?: unknown;
			runtimeVersion?: unknown;
			enabled?: unknown;
			acceptRisk?: unknown;
		};
		if (
			typeof p.package !== "string" ||
			typeof p.runtimeVersion !== "string" ||
			typeof p.enabled !== "boolean" ||
			typeof p.acceptRisk !== "boolean"
		) {
			throw new Error(
				"extensions.setVersionExemption: package, runtimeVersion, enabled and acceptRisk are required",
			);
		}
		await setVersionExemption(resolveCompatibilityPath(), p.package, p.runtimeVersion, p.enabled, p.acceptRisk);
		this.#extensionsCache = null;
		this.#runtimeLoadCache = null;
		this.#deps.onChanged();
		return { ok: true as const };
	}

	/** RPC extensions.setForceEnabled：显式启用同名冲突项（forceEnabledExtensions）。 */
	async setForceEnabled(params: unknown) {
		// omp 生态智能兼容:显式启用同名冲突项(默认被高优先级 shadow)。
		// 与 disabledExtensions 正交 —— 写入 forceEnabledExtensions;
		// 感知层(agent/用户)分析 shadowedBy 详情后决定启用。
		const p = (params ?? {}) as { id: string; enabled: boolean };
		let settings = this.#deps.settings();
		if (!settings) {
			await this.#deps.ensureRegistry();
			settings = this.#deps.settings();
		}
		if (!settings) throw new Error("settings unavailable");
		const force = [...((settings.getRaw("forceEnabledExtensions") ?? []) as string[])];
		const i = force.indexOf(p.id);
		if (p.enabled && i < 0) force.push(p.id);
		if (!p.enabled && i >= 0) force.splice(i, 1);
		settings.set("forceEnabledExtensions" as Parameters<Settings["set"]>[0], force as never);
		await settings.flush();
		this.#extensionsCache = null;
		this.#runtimeLoadCache = null;
		this.#pluginsCache = null;
		this.#deps.onChanged();
		return { ok: true };
	}

	/** RPC extensions.setProviderEnabled：供应商级启停（disabledProviders）。 */
	async setProviderEnabled(params: unknown) {
		// Provider-level toggle (TUI parity): enableProvider /
		// disableProvider persist to settings.disabledProviders;
		// flush here so the change survives a daemon restart (the
		// capability layer only settings.set's).
		const p = (params ?? {}) as { providerId: string; enabled: boolean };
		if (p.providerId === "native") throw new Error("native provider cannot be toggled");
		const { enableProvider, disableProvider, getAllProvidersInfo } = await import("../../capability");
		if (!getAllProvidersInfo().some(pr => pr.id === p.providerId)) {
			throw new Error(`unknown provider: ${p.providerId}`);
		}
		if (p.enabled) enableProvider(p.providerId);
		else disableProvider(p.providerId);
		const settings = this.#deps.settings();
		if (settings) await settings.flush();
		this.#extensionsCache = null;
		this.#runtimeLoadCache = null;
		this.#deps.onChanged();
		return { ok: true };
	}

	/** RPC ext.call：扩展贡献的 daemon 侧 JSON-RPC（registerRpc）回调入口。 */
	async call(params: unknown) {
		// 扩展贡献的 daemon 侧 JSON-RPC(registerRpc):GUI 槽位组件
		// 经此回调自己的 daemon 侧逻辑。
		//
		// Fast path: load the entry DIRECTLY instead of validating it against a
		// full extension inventory scan. `getExtensions()` runs
		// `loadAllExtensions` — it evaluates every extension factory — and one
		// entry alone costs seconds to load (Bun transpiles the module graph
		// each time). A panel that fires four RPCs on mount paid that scan four
		// times and timed out at the caller's 15s budget, which read as "the
		// plugin never loads its own data".
		//
		// The guard that actually matters survives: `invokeExtensionRpc` throws
		// for a path it cannot load and for a method the entry never
		// registered. A path that merely exists but is disabled in settings is
		// rejected here from the settings list without a scan.
		const p = (params ?? {}) as { extensionId?: string; method?: string; params?: unknown; sessionId?: string };
		if (typeof p.extensionId !== "string" || p.extensionId.length === 0) {
			throw new Error("ext.call: extensionId required");
		}
		if (typeof p.method !== "string" || p.method.length === 0) {
			throw new Error("ext.call: method required");
		}
		const entryPath = p.extensionId;
		const disabled = new Set(effectiveDisabledExtensions(this.#deps.settings()));
		if (disabled.has(entryPath) || disabled.has(`path:${entryPath}`)) {
			throw new Error(`extension disabled: ${entryPath}`);
		}
		if (!fs.existsSync(entryPath)) {
			throw new Error(`extension not active: ${entryPath}`);
		}
		const { invokeExtensionRpc } = await import("../extension-artifact-compiler");
		return await invokeExtensionRpc(entryPath, this.#deps.cwd(), p.method, p.params ?? {}, {
			cwd: this.#deps.cwd(),
			sessionId: p.sessionId,
		});
	}

	/** RPC plugins.list：插件扫描（settings → plugins tab，10s TTL 缓存）。 */
	async listPlugins() {
		// Session-independent extension scan (settings → plugins tab).
		// Mirrors the CLI extension discovery; TTL-cached like the
		// session-dir scan so list refreshes don't re-walk the FS.
		if (!this.#pluginsCache || Date.now() - this.#pluginsCache.at > 10_000) {
			const { discoverExtensionPaths } = await import("../../extensibility/extensions");
			const { loadExtensions } = await import("../../extensibility/extensions/loader");
			const cwd = this.#deps.cwd();
			const paths = await discoverExtensionPaths([], cwd);
			const result = await loadExtensions(paths, cwd);
			this.#pluginsCache = {
				at: Date.now(),
				plugins: result.extensions.map(ext => ({
					path: ext.path,
					label: ext.label ?? null,
					tools: ext.tools.size,
					commands: ext.commands.size,
					handlers: ext.eventListenerDisposers?.length ?? 0,
				})),
				errors: result.errors,
			};
		}
		return this.#pluginsCache;
	}

	/** RPC plugins.packages：已装插件全量清单（enabled + disabled，10s TTL 缓存）。 */
	async pluginPackages() {
		// Full installed-plugin inventory (enabled + disabled) for the
		// settings → plugins tab. Session-independent; TTL-cached so
		// the list doesn't re-walk node_modules on each tab switch.
		if (!this.#pluginPackagesCache || Date.now() - this.#pluginPackagesCache.at > 10_000) {
			const { listPluginManagementPackages } = await import("../../extensibility/plugins/profile/plugin-management");
			this.#pluginPackagesCache = {
				at: Date.now(),
				plugins: await listPluginManagementPackages(this.#deps.cwd(), os.homedir()),
			};
		}
		return this.#pluginPackagesCache;
	}

	/**
	 * 插件级启停的组件联动：`disabledExtensions` 中的裸包名是包状态事实源。
	 * 停用时卸载整个 Cordis fiber，并按清单声明更新
	 * `disabledExtensionComponents`；启用时执行相反的恢复。未声明 components
	 * 的包只维护包键和 fiber 生命周期。
	 *
	 * best-effort：runtime 缺席或单步失败只记日志，不阻塞包自身的启停。
	 */
	async #cascadePluginComponents(pluginName: string, enabled: boolean): Promise<void> {
		const extensionsKey = "disabledExtensions" as Parameters<Settings["set"]>[0];
		const componentsKey = "disabledExtensionComponents" as Parameters<Settings["set"]>[0];
		// Read the declaration BEFORE writing the row id: discovery filters
		// entries whose id is already in `disabledExtensions`, so a package we
		// are about to disable would otherwise read back as "declares
		// nothing" — exactly the components we must cascade to.
		const declared = await this.#declaredComponentIds(pluginName);
		let settings = this.#deps.settings();
		if (!settings) {
			await this.#deps.ensureRegistry();
			settings = this.#deps.settings();
		}
		if (settings) {
			// 1) Persist the exact bare package name as the package enablement state.
			const disabled = setPluginEnabledIn((settings.get(extensionsKey) ?? []) as string[], pluginName, enabled);
			const before = (settings.get(extensionsKey) ?? []) as string[];
			if (disabled.length !== before.length || disabled.some((id, i) => id !== before[i])) {
				settings.set(extensionsKey, disabled as never);
				await settings.flush();
			}
			if (DEFAULT_DISABLED_PLUGINS.has(pluginName)) {
				const optedInBefore = (settings.get("enabledOptionalExtensions") ?? []) as string[];
				const optedIn = optedInBefore.filter(id => id !== pluginName);
				if (enabled) optedIn.push(pluginName);
				if (optedIn.length !== optedInBefore.length || optedIn.some((id, i) => id !== optedInBefore[i])) {
					settings.set("enabledOptionalExtensions", optedIn as never);
					await settings.flush();
				}
			}
			// 2) Declared components (manifest `components`): a plugin that
			//    declares none has no component keys to write.
			if (declared.length > 0) {
				const denylist = [...((settings.get(componentsKey) ?? []) as string[])];
				let denylistChanged = false;
				for (const componentId of declared) {
					const key = `${pluginName}/${componentId}`;
					const j = denylist.indexOf(key);
					if (enabled && j >= 0) {
						denylist.splice(j, 1);
						denylistChanged = true;
					} else if (!enabled && j < 0) {
						denylist.push(key);
						denylistChanged = true;
					}
				}
				if (denylistChanged) {
					settings.set(componentsKey, denylist as never);
					await settings.flush();
				}
			}
		}
		// 3) Runtime: unload the plugin fiber on disable (every registration
		//    it holds — slot components, commands, providers, RPC — is
		//    reclaimed with its lifetime), re-mount it on enable.
		try {
			const runtime = await this.#deps.dynamicRuntime?.();
			if (!runtime) return;
			if (enabled) {
				await runtime.reloadPlugin?.(pluginName);
				return;
			}
			await runtime.unloadPlugin?.(pluginName);
		} catch (err) {
			logger.warn("plugins.setEnabled component cascade failed (package toggle stands)", {
				plugin: pluginName,
				enabled,
				error: String(err),
			});
		}
	}

	/**
	 * 一个插件包声明的组件 id 清单（manifest `components`）。
	 *
	 * 走 `discoverExtensionPaths` 拿入口路径——它与装载链路同源，同时覆盖
	 * 两种安装态（npm 装的 `node_modules/<pkg>` 与链接/手写的
	 * `<agentDir>/extensions/<pkg>`），且**不经过任何 TTL 缓存**：级联不能
	 * 为了读一份声明去清 `#extensionsCache`（那会把别的调用方正要用的扫描
	 * 结果一起作废），也不能依赖 `getExtensions` 的行——那些行不带
	 * components（该字段只在 `list()` 的后处理里为 GUI 填充）。
	 *
	 * 发现用的禁用集**排除目标插件自己的条目 id**：调用点（包开关）要回答的
	 * 是「这个包声明过什么」，与它此刻是否已被标记禁用无关——一个刚被停用、
	 * 条目 id 还在 `disabledExtensions` 里的包，其组件声明必须照样读得到，
	 * 否则停用写入的键在启用时无人摘除。
	 *
	 * 读不到（未装/无声明）返回空数组 = 无级联对象。
	 */
	async #declaredComponentIds(pluginName: string): Promise<string[]> {
		try {
			const { discoverExtensionPaths } = await import("../../extensibility/extensions");
			const { readExtensionPluginMeta } = await import("../../extensibility/extensions/plugin-manifest");
			const { getExtensionNameFromPath } = await import("../../discovery/helpers");
			const settings = this.#deps.settings();
			const disabledIds = effectiveDisabledExtensions(settings).filter(id => id !== pluginName);
			const paths = await discoverExtensionPaths(
				(settings?.get("extensions") ?? []) as string[],
				this.#deps.cwd(),
				disabledIds,
				{ ambient: true },
			);
			const ids = new Set<string>();
			for (const entry of paths) {
				// 入口文件名 = 插件名（`<root>/<name>/index.ts` 的目录名）。
				if (getExtensionNameFromPath(entry) !== pluginName) continue;
				const meta = await readExtensionPluginMeta(entry);
				for (const decl of meta?.components ?? []) ids.add(decl.id);
			}
			return [...ids];
		} catch (err) {
			logger.warn("declared component ids unreadable (cascade skipped)", { plugin: pluginName, error: String(err) });
			return [];
		}
	}

	/** RPC plugins.setEnabled：已装插件启停（TUI /plugins enable|disable parity）。
	 *
	 *  插件级开关是总闸：停用一个插件包同时停用它注册的全部组件——否则
	 *  「插件已停用」与「它的 settings.tab / 面板组件还在役」并存，界面留下
	 *  一个点进去就报错的死入口。 */
	async setPluginEnabled(params: unknown) {
		// Enable/disable an installed plugin (settings → plugins tab
		// toggle). Mirrors the TUI /plugins enable|disable command;
		// busts the TTL cache so the next list reflects the change.
		//
		// The write is the INTENT, not the outcome: persisting `enabled` in
		// the lockfile says nothing about whether the plugin's extension
		// modules then load. Reporting `ok: true` unconditionally turned the
		// GUI toggle into a lie — a plugin whose factory throws (or whose
		// manifest points at a missing entry) flips to "enabled" in the UI
		// while nothing is registered. So after the write, this re-loads the
		// plugin's extension entries and reports what ACTUALLY happened.
		const { PluginManager } = await import("../../extensibility/plugins/management/manager");
		const p = (params ?? {}) as { name: string; enabled: boolean };
		if (!p.name) throw new Error("plugins.setEnabled: name required");
		const manager = new PluginManager(this.#deps.cwd());
		await manager.setPluginEnabled(p.name, Boolean(p.enabled));
		this.#pluginPackagesCache = null;
		this.#pluginsCache = null;

		// Component cascade: the package toggle is the master switch, so a
		// disable takes every component the plugin declares down with it —
		// otherwise "the plugin is off" coexists with "its settings.tab /
		// panel component is still in service", leaving a dead entry that
		// errors when opened. Best-effort: a component whose fiber is
		// already gone must not block the package toggle.
		await this.#cascadePluginComponents(p.name, Boolean(p.enabled));

		// Resolve the package's entry paths once: the disable branch needs them
		// to detach from live sessions, and the enable probe below loads the same
		// list. A package the inventory cannot see has nothing to apply.
		const { getAllPlugins, resolvePluginExtensionPaths } = await import("../../extensibility/plugins/runtime/loader");
		const installed = await getAllPlugins(this.#deps.cwd());
		const plugin = installed.find(x => x.name === p.name);
		const entryPaths = plugin ? resolvePluginExtensionPaths(plugin) : [];

		// Probe the real load outcome. Only an enable can newly fail (a
		// disable cannot break a load that already succeeded), so the probe
		// runs for enables; a disable reports without one.
		if (!p.enabled) {
			if (entryPaths.length > 0) await this.#deps.applyLive?.({ remove: entryPaths });
			return { ok: true, enabled: false };
		}
		const { loadExtensions } = await import("../../extensibility/extensions/loader");
		const probe = { loaded: 0, errors: [] as Array<{ path: string; error: string }> };
		if (plugin) {
			const paths = resolvePluginExtensionPaths(plugin);
			if (paths.length > 0) {
				const result = await loadExtensions(paths, this.#deps.cwd());
				probe.loaded = result.extensions.length;
				probe.errors = result.errors;
			}
		} else {
			probe.errors.push({ path: p.name, error: "plugin not found in installed inventory after enabling" });
		}
		// An enable is a real change for open sessions: entries the session
		// never mounted are loaded, entries it already had are refreshed.
		const apply = entryPaths.length > 0 ? await this.#deps.applyLive?.({ add: entryPaths }) : undefined;
		const ok = probe.errors.length === 0 && probe.loaded > 0;
		return {
			ok,
			enabled: Boolean(p.enabled),
			...(apply && apply.errors.length > 0 ? { applyErrors: apply.errors } : {}),
			...(ok
				? {}
				: { error: probe.errors.map(e => `${e.path}: ${e.error}`).join("; ") || "no loadable extension entries" }),
		};
	}

	/** 宿主 watcher（#scheduleExtensionReload）统一失效入口。 */
	/** Collect declarative GUI themes registered by active Cordis plugins. */
	async collectActiveCordisThemes() {
		const { collectUiThemes } = await import("../extension-artifact-compiler");
		const extensions = await this.getExtensions();
		const collectRows = extensions.map(e => ({ kind: e.kind, state: e.state, path: e.path }));
		return collectUiThemes(collectRows, this.#deps.cwd());
	}

	invalidateCaches(): void {
		this.#extensionsCache = null;
		this.#runtimeLoadCache = null;
		this.#pluginsCache = null;
		this.#lastFullNav = null;
		this.#declaredCache.clear();
	}

	/** 宿主侧 marketplace.install/remove 的插件缓存失效入口（这两个 case 属
	 *  第十二刀，但其体内引用的插件缓存字段已随本刀搬入服务——保持原失效
	 *  粒度：仅清两个插件 TTL 缓存，不动 #extensionsCache）。 */
	invalidatePluginCaches(): void {
		this.#pluginsCache = null;
		this.#pluginPackagesCache = null;
	}

	/** 宿主侧 skills.delete/skills.install 与 marketplace.install/remove 的
	 *  扩展缓存失效入口：清 #extensionsCache + 宿主运行时加载缓存
	 *  （设计体系重放依赖后者重载，M3 §3.7d），不动插件缓存。
	 *
	 *  同时清扩展加载缓存（extension-artifact-compiler 的 load-once 缓存）：
	 *  装包/卸包/启停之后，session-less RPC 的 `ext.call` 必须拿到新实例，
	 *  否则一个被卸载的插件还能继续应答自己的 daemon 侧 RPC。 */
	invalidateExtensionsCache(): void {
		this.#extensionsCache = null;
		this.#runtimeLoadCache = null;
		this.#lastFullNav = null;
		// Discovery sits on the capability TTL cache — clear it too or a
		// removed extension keeps being discovered for the TTL window and
		// design.systems.list replays a stale system (M3 §3.7d unload path).
		invalidateCapabilityCache();
		void import("../extension-artifact-compiler").then(m => m.invalidateExtensionLoadCache());
	}

	/** 插件清单声明式配置写入:params = { id, key, value }。
	 *  字段必须以该扩展 manifest 声明的 config 为准——未声明的键直接拒绝
	 *  (防写垃圾键);值经 coerceConfigFieldValue 钳制后落盘存储,失效扩展
	 *  缓存并扇出 extensions.changed 让 GUI 重拉 configValues。返回
	 *  { restart, values }——restart 声明生效时机(运行时消费随 cordis 试点)。
	 *  内置插件单元(语音 STT/TTS)的字段键即设置键:按注册表声明钳制后经
	 *  settings 落盘,与设置页同一条存储。 */
	async setConfig(params: unknown) {
		const p = (params ?? {}) as { id?: unknown; key?: unknown; value?: unknown };
		if (typeof p.id !== "string" || typeof p.key !== "string") {
			throw new Error("extensions.setConfig: id and key are required strings");
		}
		const host = await this.#hostDeclaration(p.id);
		const wantedName = pluginNameOfEntryId(p.id) ?? p.id;
		const ext =
			host ?? (await this.getExtensions()).find(extension => extension.id === p.id || extension.id === wantedName);
		const desc = ext?.config?.find(field => field.key === p.key);
		if (!ext || !desc) {
			throw new Error(`extensions.setConfig: "${p.key}" is not a declared config field of ${p.id}`);
		}
		const coerced = coerceConfigFieldValue(desc, p.value);
		const volatile =
			(await this.#deps.applyVolatileConfig?.(ext.path, p.key, coerced).catch(error => {
				logger.warn("volatile plugin config update failed", { path: ext.path, error: String(error) });
				return false;
			})) ?? false;
		if (ext.host?.configStorage === "settings") {
			let settings = this.#deps.settings();
			if (!settings) {
				await this.#deps.ensureRegistry();
				settings = this.#deps.settings();
			}
			if (!settings) throw new Error("extensions.setConfig: settings unavailable");
			settings.set(desc.key as Parameters<Settings["set"]>[0], coerced as never);
			await settings.flush();
			// Settings-backed values do not change package discovery or runtime
			// composition. Update the cached row instead of rescanning every provider.
			const cached = this.#extensionsCache?.extensions.find(extension => extension.name === ext.name);
			if (cached?.config) {
				const stored: Record<string, unknown> = {};
				for (const field of cached.config) stored[field.key] = settings.getRaw(field.key);
				cached.configValues = coerceConfigValues([...cached.config], stored);
			}
			const apply = volatile ? undefined : await this.#applyConfigChange(ext);
			this.#deps.onChanged();
			return {
				ok: true as const,
				restart: volatile ? ("none" as const) : (desc.restart ?? ("none" as const)),
				values: undefined,
				...(apply?.errors.length ? { apply } : {}),
			};
		}
		const { writePluginConfigValue } = await import("../../extensibility/extensions-center/plugin-config-store");
		const values = await writePluginConfigValue(ext.name, p.key, coerced);
		this.invalidateExtensionsCache();
		const apply = volatile ? undefined : await this.#applyConfigChange(ext);
		this.#deps.onChanged();
		return {
			ok: true as const,
			restart: volatile ? ("none" as const) : (desc.restart ?? ("none" as const)),
			values,
			...(apply?.errors.length ? { apply } : {}),
		};
	}

	/**
	 * Replace running instances after a config write (a config edit reloads
	 * the plugin). Host-scope records reload through their own runtime; live
	 * sessions remount the entry through the Track A mount pipeline, which
	 * revalidates `Config` and keeps the old instance on failure.
	 */
	async #applyConfigChange(ext: { path: string }): Promise<{ errors: string[] } | undefined> {
		await this.#deps.reloadHostPluginConfigs?.().catch(error => {
			logger.warn("host plugin config reload failed", { path: ext.path, error: String(error) });
		});
		const applied = await this.#deps
			.applyLive?.({ reload: [ext.path] })
			.catch(error => ({ errors: [String(error)] }));
		if (applied?.errors.length) {
			logger.warn("plugin config did not reach every live session", { path: ext.path, errors: applied.errors });
		}
		return applied;
	}

	/**
	 * RPC pluginConfig.form — one namespace's config form snapshot.
	 *
	 * `settingsScope` (bare get/set) cannot answer "did my write lose a race"
	 * or "is this value mine or inherited", and a real settings form needs
	 * both. The form carries a revision fence and a base/user split; see
	 * `plugin-config-form.ts` for the contract.
	 *
	 * The base is the namespace's declared field defaults, so a form can show
	 * what a cleared field returns to instead of guessing.
	 */
	async configForm(params: unknown): Promise<{
		namespace: string;
		snapshot: {
			status: "ready" | "readonly" | "unavailable";
			value: Record<string, unknown> | undefined;
			base: Record<string, unknown> | undefined;
			user: Record<string, unknown> | undefined;
			revision: number | undefined;
			writable: boolean;
			mode: "host" | "memory";
		};
	}> {
		const p = (params ?? {}) as { namespace?: unknown };
		if (typeof p.namespace !== "string" || p.namespace === "") {
			throw new Error("pluginConfig.form: namespace required");
		}
		const namespace = await this.#resolveConfigNamespace(p.namespace);
		const fields = await this.#configFieldsFor(namespace);
		const { createPluginConfigForm } = await import("../../extensibility/extensions-center/plugin-config-form");
		const form = await createPluginConfigForm(namespace, fields, this.#pluginConfigStorePath());
		const snap = form.getSnapshot();
		return {
			namespace,
			snapshot: {
				status: snap.status,
				value: snap.value,
				base: snap.base,
				user: snap.user,
				revision: snap.revision,
				writable: snap.writable,
				mode: snap.mode,
			},
		};
	}

	/**
	 * RPC pluginConfig.mutate — apply field edits under the revision fence.
	 *
	 * Returns `applied: false` when the caller's revision is stale, so a form
	 * can tell "your edit lost" from "your edit failed" — the difference
	 * decides whether to re-read or to show an error.
	 */
	async configFormMutate(params: unknown): Promise<{
		applied: boolean;
		revision: number | undefined;
	}> {
		const p = (params ?? {}) as {
			namespace?: unknown;
			ops?: unknown;
			expectedRevision?: unknown;
		};
		if (typeof p.namespace !== "string" || p.namespace === "") {
			throw new Error("pluginConfig.mutate: namespace required");
		}
		const ops = Array.isArray(p.ops) ? (p.ops as { kind?: unknown; field?: unknown; value?: unknown }[]) : [];
		const parsed: Array<{ kind: "set"; field: string; value: unknown } | { kind: "unset"; field: string }> = [];
		for (const op of ops) {
			if (!op || typeof op !== "object") continue;
			if (typeof op.field !== "string" || op.field === "") continue;
			if (op.kind === "unset") parsed.push({ kind: "unset", field: op.field });
			else parsed.push({ kind: "set", field: op.field, value: op.value });
		}
		const namespace = await this.#resolveConfigNamespace(p.namespace);
		const fields = await this.#configFieldsFor(namespace);
		const { createPluginConfigForm } = await import("../../extensibility/extensions-center/plugin-config-form");
		const form = await createPluginConfigForm(namespace, fields, this.#pluginConfigStorePath());
		const applied = await form.mutate(
			parsed,
			typeof p.expectedRevision === "number" ? p.expectedRevision : undefined,
		);
		if (applied) {
			this.invalidateExtensionsCache();
			this.#deps.onChanged();
		}
		return { applied, revision: form.getSnapshot().revision };
	}

	/** The namespace's declared config fields, used as the form's base. */
	async #configFieldsFor(namespace: string): Promise<ConfigFieldDesc[]> {
		const injected = this.#deps.configFields?.(namespace);
		if (injected) return await injected;
		const extensions = await this.getExtensions();
		return extensions.find(e => e.id === namespace)?.config ?? [];
	}

	/**
	 * The package identity a form namespace names. A slot component carries its
	 * entry path, while the config store and the declared fields are keyed by
	 * the package name — the one identity enablement uses.
	 */
	async #resolveConfigNamespace(namespace: string): Promise<string> {
		if (!namespace.includes("/") && !namespace.includes("\\")) return pluginEntryId(namespace);
		const resolved = path.resolve(namespace);
		const extensions = await this.getExtensions();
		const extension = extensions.find(candidate => path.resolve(candidate.path) === resolved);
		return extension ? pluginEntryId(extension.name) : namespace;
	}

	/** Where a form's values are stored: the host's own config directory
	 *  unless the caller injected one (tests isolate to a temp file). */
	#pluginConfigStorePath(): string | undefined {
		return this.#deps.pluginConfigStorePath?.();
	}

	/** Resolved hook roots for the active profile and optional workspace cwd. */
	#hookRoots(cwdOverride?: string): { userHooksDir: string; projectHooksDir: string | null } {
		const userHooksDir = path.join(getAgentDir(), "hooks");
		const effectiveCwd =
			typeof cwdOverride === "string" && cwdOverride.trim() ? cwdOverride.trim() : this.#deps.cwd();
		const projectHooksDir = effectiveCwd ? path.join(effectiveCwd, ".musepi", "hooks") : null;
		return { userHooksDir, projectHooksDir };
	}

	/** RPC hooks.info: directory paths + discovered declarative command-hook configs. */
	async hooksInfo(params?: unknown) {
		const p = (params ?? {}) as { cwd?: string };
		const effectiveCwd = typeof p.cwd === "string" && p.cwd.trim() ? p.cwd.trim() : this.#deps.cwd();
		const { userHooksDir, projectHooksDir } = this.#hookRoots(effectiveCwd);
		const dirExists = (dir: string | null): boolean => {
			if (!dir) return false;
			try {
				return fs.statSync(dir).isDirectory();
			} catch {
				return false;
			}
		};
		const home = os.homedir();
		const candidates: Array<{ dialect: "claude-code" | "codex"; level: "user" | "project"; file: string }> = [
			{ dialect: "claude-code", level: "user", file: path.join(home, ".claude", "settings.json") },
			{ dialect: "claude-code", level: "user", file: path.join(home, ".claude", "settings.local.json") },
			{ dialect: "codex", level: "user", file: path.join(home, ".codex", "hooks.json") },
		];
		if (effectiveCwd) {
			candidates.push(
				{ dialect: "claude-code", level: "project", file: path.join(effectiveCwd, ".claude", "settings.json") },
				{
					dialect: "claude-code",
					level: "project",
					file: path.join(effectiveCwd, ".claude", "settings.local.json"),
				},
				{ dialect: "claude-code", level: "project", file: path.join(effectiveCwd, ".claude", "hooks.json") },
				{ dialect: "codex", level: "project", file: path.join(effectiveCwd, ".codex", "hooks.json") },
			);
		}
		const { loadHookConfigFile } = await import("../../extensibility/hooks/command/load");
		const commandHookConfigs: Array<{
			dialect: "claude-code" | "codex";
			level: "user" | "project";
			path: string;
			events: Array<{ event: string; matcherCount: number; commandCount: number }>;
			totalCommands: number;
			error?: string;
		}> = [];
		for (const candidate of candidates) {
			let rawText: string;
			try {
				rawText = await fs.promises.readFile(candidate.file, "utf8");
			} catch {
				continue;
			}
			// Skip settings.json files that do not declare a `hooks` block at all.
			let hasHooksKey = false;
			try {
				const json = JSON.parse(rawText) as Record<string, unknown>;
				hasHooksKey = typeof json === "object" && json !== null && "hooks" in json;
			} catch {
				hasHooksKey = candidate.file.endsWith("hooks.json");
			}
			if (!hasHooksKey) continue;
			const { parsed, error } = await loadHookConfigFile(candidate.file, candidate.dialect, {
				...(effectiveCwd ? { projectDir: effectiveCwd } : {}),
			});
			if (error || !parsed) {
				commandHookConfigs.push({
					dialect: candidate.dialect,
					level: candidate.level,
					path: candidate.file,
					events: [],
					totalCommands: 0,
					error: error ?? "invalid hook config",
				});
				continue;
			}
			const events: Array<{ event: string; matcherCount: number; commandCount: number }> = [];
			let totalCommands = 0;
			for (const [event, groups] of Object.entries(parsed.config)) {
				if (!Array.isArray(groups) || groups.length === 0) continue;
				const commandCount = groups.reduce((acc, g) => acc + (Array.isArray(g.hooks) ? g.hooks.length : 0), 0);
				if (commandCount === 0) continue;
				events.push({ event, matcherCount: groups.length, commandCount });
				totalCommands += commandCount;
			}
			if (totalCommands === 0 && parsed.skipped.length === 0) continue;
			commandHookConfigs.push({
				dialect: candidate.dialect,
				level: candidate.level,
				path: candidate.file,
				events,
				totalCommands,
			});
		}
		return {
			userHooksDir,
			userHooksDirExists: dirExists(userHooksDir),
			projectHooksDir,
			projectHooksDirExists: dirExists(projectHooksDir),
			commandHookConfigs,
		};
	}

	/** RPC hooks.ensureDir: create hooks/{pre,post} so file-manager open succeeds cleanly. */
	async hooksEnsureDir(params?: unknown) {
		const p = (params ?? {}) as { scope?: "user" | "project"; cwd?: string };
		const { userHooksDir, projectHooksDir } = this.#hookRoots(p.cwd);
		const root = p.scope === "project" ? projectHooksDir : userHooksDir;
		if (!root) throw new Error("hooks.ensureDir: project workspace directory unavailable");
		await fs.promises.mkdir(path.join(root, "pre"), { recursive: true });
		await fs.promises.mkdir(path.join(root, "post"), { recursive: true });
		return { path: root };
	}

	/** RPC hooks.read: return the actual script source of a discovered hook extension. */
	async hooksRead(params?: unknown) {
		const p = (params ?? {}) as { id?: string };
		if (typeof p.id !== "string" || !p.id.startsWith("hook:")) {
			throw new Error("hooks.read: valid hook id is required");
		}
		const extensions = await this.getExtensions();
		const ext = extensions.find(e => e.id === p.id && e.kind === "hook");
		if (!ext) throw new Error(`hooks.read: unknown hook ${p.id}`);
		const raw = await fs.promises.readFile(ext.path, "utf8");
		const MAX = 32 * 1024;
		const truncated = raw.length > MAX;
		return {
			path: ext.path,
			content: truncated ? `${raw.slice(0, MAX)}\n… (truncated)` : raw,
			truncated,
		};
	}

	/** RPC hooks.create: create a directory-shaped hook script and refresh registry. */
	async hooksCreate(params?: unknown) {
		const p = (params ?? {}) as {
			scope?: "user" | "project";
			phase?: "pre" | "post";
			tool?: string;
			ext?: string;
			content?: string;
			overwrite?: boolean;
			cwd?: string;
		};
		const scope = p.scope === "project" ? "project" : "user";
		const phase = p.phase === "post" ? "post" : p.phase === "pre" ? "pre" : null;
		if (!phase) throw new Error("hooks.create: phase must be 'pre' or 'post'");
		const rawTool = typeof p.tool === "string" ? p.tool.trim() : "";
		const normalizedStem = rawTool === "*" || rawTool.toLowerCase() === "all" ? "all" : rawTool;
		if (
			!normalizedStem ||
			!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(normalizedStem) ||
			normalizedStem.includes("..")
		) {
			throw new Error("hooks.create: tool name must be 'all' or an alphanumeric identifier");
		}
		const extRaw = (typeof p.ext === "string" ? p.ext.trim().replace(/^\./, "") : "sh").toLowerCase();
		if (extRaw !== "sh" && extRaw !== "bash" && extRaw !== "py") {
			throw new Error("hooks.create: extension must be sh, bash, or py");
		}
		const content = typeof p.content === "string" ? p.content : "";
		if (content.length > 128 * 1024) throw new Error("hooks.create: script exceeds 128KB limit");
		const { userHooksDir, projectHooksDir } = this.#hookRoots(p.cwd);
		const root = scope === "project" ? projectHooksDir : userHooksDir;
		if (!root) throw new Error("hooks.create: project workspace directory unavailable");
		const targetDir = path.join(root, phase);
		await fs.promises.mkdir(targetDir, { recursive: true });
		const fileName = `${normalizedStem}.${extRaw}`;
		const filePath = path.join(targetDir, fileName);
		if (!p.overwrite) {
			try {
				await fs.promises.access(filePath);
				throw new Error(`hooks.create: ${fileName} already exists in ${phase}/`);
			} catch (err) {
				if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
			}
		}
		await fs.promises.writeFile(filePath, content, { encoding: "utf8", mode: 0o755 });
		if (process.platform !== "win32") {
			await fs.promises.chmod(filePath, 0o755).catch(() => {});
		}
		invalidateCapabilityCache();
		this.#extensionsCache = null;
		this.#runtimeLoadCache = null;
		this.#deps.onChanged();
		return {
			ok: true,
			path: filePath,
			id: `hook:${phase}:${normalizedStem}:${fileName}`,
		};
	}

	/** RPC hooks.delete: remove a managed script hook inside user/project hooks/{pre,post}. */
	async hooksDelete(params?: unknown) {
		const p = (params ?? {}) as { id?: string; cwd?: string };
		if (typeof p.id !== "string" || !p.id.startsWith("hook:")) {
			throw new Error("hooks.delete: valid hook id is required");
		}
		const extensions = await this.getExtensions();
		const ext = extensions.find(e => e.id === p.id && e.kind === "hook");
		if (!ext) throw new Error(`hooks.delete: unknown hook ${p.id}`);
		const { userHooksDir, projectHooksDir } = this.#hookRoots(p.cwd);
		const allowedDirs = [userHooksDir, projectHooksDir]
			.filter((d): d is string => Boolean(d))
			.flatMap(root => [path.resolve(root, "pre"), path.resolve(root, "post")]);
		const resolvedTarget = path.resolve(ext.path);
		const parentDir = path.dirname(resolvedTarget);
		const isManaged = allowedDirs.some(dir =>
			process.platform === "win32" ? parentDir.toLowerCase() === dir.toLowerCase() : parentDir === dir,
		);
		if (!isManaged) {
			throw new Error("hooks.delete: only hooks inside MusePi user or project hooks/{pre,post} can be deleted");
		}
		await fs.promises.unlink(resolvedTarget);
		const settings = this.#deps.settings();
		if (settings) {
			const disabled = [...((settings.get("disabledExtensions") ?? []) as string[])];
			const idx = disabled.indexOf(p.id);
			if (idx >= 0) {
				disabled.splice(idx, 1);
				settings.set("disabledExtensions", disabled);
				await settings.flush();
			}
		}
		invalidateCapabilityCache();
		this.#extensionsCache = null;
		this.#runtimeLoadCache = null;
		this.#deps.onChanged();
		return { ok: true };
	}
}
