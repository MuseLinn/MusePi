import * as path from "node:path";
import { getAgentDir } from "@musepi/pi-utils";
import { MANAGED_SKILLS_PROVIDER_ID } from "../../autolearn/managed-skills";
import { reset as resetCapabilities } from "../../capability";
import type { Settings } from "../../config/settings";
import { clearPluginRootsAndCaches, resolveOrDefaultProjectRegistryPath } from "../../discovery/helpers";
import type { Extension } from "../../extensibility/extensions-center/types";
import type { MarketplaceListEntry } from "../../extensibility/plugins/marketplace/list-entries";
import type { MarketplaceManager, PluginVersionChoices } from "../../extensibility/plugins/marketplace/manager";
import type {
	InstalledPluginsRegistry,
	MarketplacePluginEntry,
	MarketplaceRegistryEntry,
	MarketplaceSourceType,
} from "../../extensibility/plugins/marketplace/types";
import { isNewerVersion } from "../../extensibility/plugins/marketplace/version";
import { PRODUCT_SKILL_NAMES } from "../../plugins/prompt/product-skills/index";
import {
	MarketplaceInstallMachine,
	type MarketplaceInstallStartParams,
	type MarketplaceInstallView,
} from "../../skills/marketplace-install-machine";
import { applyPackageChange, type LiveApplySummary, type LiveApplyTarget } from "../live-plugin-apply";
import type { DaemonService } from "./types";

/**
 * MarketplaceService — marketplace/skills 控制面（L2 宿主服务，P1 第十二刀抽取）。
 *
 * 能力缝声明（M2-2.4）：
 * - 输入：RPC `marketplace.list` / `marketplace.detail` / `marketplace.install` / `marketplace.remove`
 *   （GUI 商店面板：目录浏览/安装/移除；detail 另带可选版本与换源标记）、
 *   `marketplace.updates` / `marketplace.upgrade`（已装版本对 catalog 的升级
 *   清单与升级执行，可带 `targetVersion` / `expectedVersion` / `replace`）、
 *   `marketplace.sources.list` / `marketplace.sources.add` /
 *   `marketplace.sources.remove` / `marketplace.sources.refresh`（自定义
 *   marketplace 源的增删查刷新，持久化在 marketplaces.json）、
 *   `skills.list` / `skills.delete` /
 *   `skills.install` / `skills.read` / `skills.setIgnored`（技能扫描/删除/
 *   git 安装/源码读取/启停写 ignoredSkills）与
 *   `skills.marketplace.query` / `skills.marketplace.categories` /
 *   `skills.marketplace.featured` / `skills.marketplace.detail`（远程技能
 *   市场 SkillHub/skills.sh）与 `skills.marketplace.install`（状态机驱动
 *   安装，M2-2.2）/ `skills.marketplace.status` / `skills.marketplace.cancel`
 *   / `skills.marketplace.approve`（安装状态机查询/取消/脚本批准）。
 * - 输出：各 RPC 返回值原样；两个 10s TTL 缓存（#marketplaceCache/
 *   #skillsCache）随变更 RPC 与宿主 watcher 失效；extensions.changed 广播
 *   经注入的 onChanged 扇出（宿主侧接 EventService，lazy 调用无循环）；
 *   安装状态迁移经 onInstallState 广播 marketplace.install.state 事件。
 *   marketplace.install/remove/upgrade 成功后除插件双缓存失效外还扇出
 *   invalidateExtensionsCache + onChanged（M3 §3.7d：装包/卸包贡献的
 *   设计体系经宿主注册表重放，GUI 监听 extensions.changed 重拉）。
 *   源增删/刷新只清目录缓存并广播 onChanged（不动已装插件）。
 * - 生命周期：stop 中止进行中的安装（状态机半成品清理）；缓存惰性构建；
 *   宿主扩展 watcher 经 invalidateSkillsCache 失效技能扫描，加载/卸载可逆。
 *
 * 范围边界（有意不包，P1 纪律）：
 * - `context.list`（skills + context 统一视图的 context 半边）原地留宿主；
 *   marketplace 管理器（plugins/marketplace）、远程市场客户端
 *   （skills/marketplace-client）与 git 安装器（skills/install）本体原地
 *   保留，本服务只调用。
 *
 * 从 server.ts 巨型 switch 的十一个 case 与 #marketplaceCache/
 * #buildMarketplaceManager/#skillsCache/#getSkills 原样搬移（P1 纪律：
 * 纯搬移不改行为，docs/review/0.5.0-m2-daemon-host-layering.md §5）。
 */

/** One skill entry served by skills.list (scan + enablement state). */
export interface SkillListItem {
	name: string;
	description: string;
	filePath: string;
	source: string;
	hide: boolean;
	/** Frontmatter `version` when the skill declares one. Built-in skills carry
	 *  the shipped package's version; absent means unpinned. */
	version?: string;
	/** Install provenance for market/git-installed skills; absent for skills
	 *  the user authored or that shipped with the client. */
	market?: import("../../skills/skill-source").SkillSourceRecord;
	/** Virtual skills declared by extensions (registerSkill) carry their
	 *  markdown body here instead of a file (filePath === ""). */
	content?: string;
	_source?: { provider: string; providerName: string; path: string; level: "user" | "project" | "native" };
}

/**
 * skills.delete 的来源守卫：返回拒绝原因，null = 可卸载。
 *
 * 可卸载的只有"用户安装的文件技能"——native provider 在 user 级扫描
 * ~/.musepi/agent/skills，但该目录同时是已退役 bundled 技能安装器留下的
 * 落盘点，两者 provider/level 完全相同，只能按 PRODUCT_SKILL_NAMES 名字区分；
 * 项目级、musepi-managed（auto-learn）、musepi-plugins（Cordis 插件包自有技能）
 * 与扩展虚拟技能（filePath === ""）一律拒绝。
 */
export function skillDeleteBlockReason(skill: SkillListItem): string | null {
	const src = skill._source;
	if (
		skill.filePath === "" ||
		src?.level !== "user" ||
		src.provider === MANAGED_SKILLS_PROVIDER_ID ||
		src.provider === "musepi-plugins" ||
		src.provider === "extension"
	) {
		return "only user-level file skills can be deleted";
	}
	if (src.provider === "native" && PRODUCT_SKILL_NAMES.includes(skill.name)) {
		return "bundled skills ship with the client and cannot be uninstalled";
	}
	return null;
}

/**
 * skills.delete 的删除目标：直接挂在 user skills 根下的技能目录整目录删除
 * （GUI 卸载确认承诺连脚本与资源一起删）；其余（包内技能等）只删 SKILL.md。
 */
export function resolveSkillDeleteTarget(filePath: string, userSkillsRoot: string): string {
	const dir = path.dirname(path.normalize(filePath));
	return path.dirname(dir) === path.normalize(userSkillsRoot) ? dir : filePath;
}

export interface MarketplaceServiceDeps {
	cwd(): string;
	settings(): Settings | null;
	/** #getSkills 合并扩展虚拟技能用（宿主接 ExtensionService.getExtensions）。 */
	extensionEntries(): Promise<Extension[]>;
	/** skills.delete/install 的扩展缓存失效（宿主接 ExtensionService.invalidateExtensionsCache）。 */
	invalidateExtensionsCache(): void;
	/** marketplace.install/remove 的插件双缓存失效（宿主接 ExtensionService.invalidatePluginCaches）。 */
	invalidatePluginCaches(): void;
	/** extensions.changed 广播（宿主接 EventService）。 */
	onChanged(): void;
	/** marketplace 安装状态机事件广播（宿主接 EventService.broadcast）。 */
	onInstallState(payload: Record<string, unknown>): void;
	/**
	 * Package-level live apply (marketplace install/remove/upgrade also write the
	 * plugins registry, so an open session must see the change like it does for
	 * `plugins.install`).
	 */
	resolvePackagePaths?(name: string): Promise<string[]>;
	applyLive?(target: LiveApplyTarget): Promise<LiveApplySummary>;
	onApplyState?(payload: Record<string, unknown>): void;
	/** 测试缝：指向隔离 registry/cache 目录的 manager；生产不传，按宿主路径自建。 */
	buildManager?(): Promise<MarketplaceManager>;
}

/** One custom marketplace source as served by marketplace.sources.*. */
export interface MarketplaceSourceSummary {
	name: string;
	sourceType: MarketplaceSourceType;
	sourceUri: string;
	addedAt: string;
	updatedAt: string;
}

/** `name@marketplace` → `name`, preserving a scoped package prefix. */
function packageNameOfPluginId(pluginId: string): string {
	const at = pluginId.lastIndexOf("@");
	return at > 0 ? pluginId.slice(0, at) : pluginId;
}

function toSourceSummary(entry: MarketplaceRegistryEntry): MarketplaceSourceSummary {
	return {
		name: entry.name,
		sourceType: entry.sourceType,
		sourceUri: entry.sourceUri,
		addedAt: entry.addedAt,
		updatedAt: entry.updatedAt,
	};
}

/** One marketplace plugin upgrade as served by marketplace.updates/upgrade. */
export interface MarketplaceUpdate {
	pluginId: string;
	scope: "user" | "project";
	from: string;
	to: string;
}

export class MarketplaceService implements DaemonService {
	readonly key = "marketplace";
	readonly routes = {
		"marketplace.list": "list",
		"marketplace.detail": "detail",
		"marketplace.install": "install",
		"marketplace.remove": "remove",
		"marketplace.updates": "updates",
		"marketplace.upgrade": "upgrade",
		"marketplace.sources.list": "listSources",
		"marketplace.sources.add": "addSource",
		"marketplace.sources.remove": "removeSource",
		"marketplace.sources.refresh": "refreshSources",
		"marketplace.topic": "topicPlugins",
		"skills.list": "listSkills",
		"skills.delete": "deleteSkill",
		"skills.install": "installSkill",
		"skills.read": "readSkill",
		"skills.setIgnored": "setSkillsIgnored",
		"skills.marketplace.query": "querySkillMarket",
		"skills.marketplace.categories": "skillCategories",
		"skills.marketplace.featured": "featuredSkills",
		"skills.marketplace.detail": "skillDetail",
		"skills.marketplace.install": "installMarketSkill",
		"skills.marketplace.preview": "previewMarketSkill",
		"skills.marketplace.updates": "checkSkillUpdates",
		"skills.marketplace.status": "installStatus",
		"skills.marketplace.cancel": "cancelMarketInstall",
		"skills.marketplace.approve": "approveMarketInstall",
	} as const;

	readonly #deps: MarketplaceServiceDeps;

	/** marketplace 技能安装状态机（M2-2.2）：install/cancel/approve 的实现
	 *  体，状态迁移经 onInstallState 广播（marketplace.install.state 事件）。 */
	readonly #installs: MarketplaceInstallMachine;

	/** TTL cache of the marketplace catalog browse (settings → marketplace
	 *  tab). Combines {@link MarketplaceManager.listAvailablePlugins}
	 *  output with per-plugin `installed`/`installedScope` flags so the GUI
	 *  renders Install/Remove affordances without a second round-trip.
	 *  Busted on install/remove/upgrade and source mutations. */
	#marketplaceCache: {
		at: number;
		entries: MarketplaceListEntry[];
	} | null = null;

	/** TTL cache of the skills scan (settings → skills tab + slash
	 *  completion). */
	#skillsCache: {
		at: number;
		skills: SkillListItem[];
		warnings: string[];
	} | null = null;

	constructor(deps: MarketplaceServiceDeps) {
		this.#deps = deps;
		this.#installs = new MarketplaceInstallMachine(view => {
			if (view.state === "done") {
				// 新技能落盘：与旧一次性安装同款的缓存失效 + 广播三连。
				this.#skillsCache = null;
				this.#deps.invalidateExtensionsCache();
				this.#deps.onChanged();
			}
			deps.onInstallState({ type: "marketplace.install.state", at: Date.now(), ...view });
		});
	}

	/**
	 * DaemonService.stop：中止进行中的安装并等半成品清理落定。
	 *
	 * 与 pluginInstall 同一条关闭路径：两条安装路径都写
	 * plugins/package.json，关闭时必须都停、都等到清理完，否则留下的
	 * bun 子进程会继续往已还原的目录里写。
	 */
	stop(): Promise<void> {
		return this.#installs.stop();
	}

	/** Build a `MarketplaceManager` wired to the host's cwd and the global
	 *  registry/cache dirs. Reused by the marketplace RPCs so the path
	 *  resolution stays consistent with the TUI /marketplace flow. */
	async #buildMarketplaceManager(): Promise<MarketplaceManager> {
		if (this.#deps.buildManager) return this.#deps.buildManager();
		const m = await import("../../extensibility/plugins/marketplace");
		const {
			getInstalledPluginsRegistryPath,
			getMarketplacesCacheDir,
			getMarketplacesRegistryPath,
			getPluginsCacheDir,
			MarketplaceManager,
		} = m;
		return new MarketplaceManager({
			marketplacesRegistryPath: getMarketplacesRegistryPath(),
			installedRegistryPath: getInstalledPluginsRegistryPath(),
			projectInstalledRegistryPath: await resolveOrDefaultProjectRegistryPath(this.#deps.cwd()),
			marketplacesCacheDir: getMarketplacesCacheDir(),
			pluginsCacheDir: getPluginsCacheDir(),
			includeDefaultMarketplaces: true,
			clearPluginRootsCache: clearPluginRootsAndCaches,
		});
	}

	/** TTL-refreshed skills scan shared by skills.list and commands.list. */
	async getSkills(): Promise<SkillListItem[]> {
		if (!this.#skillsCache || Date.now() - this.#skillsCache.at > 10_000) {
			const { discoverSkills } = await import("../../sdk");
			const { skills, warnings } = await discoverSkills(this.#deps.cwd());
			const { readSkillSource } = await import("../../skills/skill-source");
			const scanned = await Promise.all(
				skills.map(async s => ({
					name: s.name,
					description: s.description,
					filePath: s.filePath,
					source: s.source,
					hide: s.hide === true,
					...(s.version ? { version: s.version } : {}),
					...(s._source?.level === "user" && s.baseDir
						? { market: (await readSkillSource(s.baseDir)) ?? undefined }
						: {}),
					_source: s._source,
				})),
			);
			// 扩展声明的虚拟技能(registerSkill):与文件扫描技能合并展示。
			// 无 backing 文件(filePath=""),
			// content 随行携带供 skills.read 直接返回;扩展卸载/禁用后
			// 自动消失(collectExtensionSkills 按 active 过滤)。
			const { collectExtensionSkills } = await import("../extension-artifact-compiler");
			const extSkills = await collectExtensionSkills(
				(await this.#deps.extensionEntries()).map(e => ({
					kind: e.kind,
					state: e.state,
					path: e.path,
				})),
				this.#deps.cwd(),
			);
			const virtual = extSkills.map(s => ({
				name: s.name,
				description: s.description,
				filePath: "",
				source: "extension",
				hide: s.hide === true,
				content: s.content,
				_source: {
					provider: "extension",
					providerName: s.extensionPath,
					path: s.extensionPath,
					level: "user" as const,
				},
			}));
			this.#skillsCache = {
				at: Date.now(),
				skills: [...scanned, ...virtual],
				warnings: warnings.map(w => `${w.skillPath}: ${w.message}`),
			};
		}
		return this.#skillsCache.skills;
	}

	/** 宿主 watcher（#scheduleExtensionReload）技能扫描失效入口。 */
	invalidateSkillsCache(): void {
		this.#skillsCache = null;
	}

	/** RPC marketplace.list：GUI 商店面板的目录 + 安装态（10s TTL 缓存）。 */
	async list() {
		// Marketplace catalog + install state for the GUI store panel.
		// Mirrors TUI /marketplace discover output, plus an
		// installed/installedScope/installedVersion/updateAvailable view
		// derived from the manager's merged installed-plugins registry so the
		// card grid can flip its Install/Upgrade/Remove affordance without a
		// second RPC. TTL-cached so flipping the marketplace tab doesn't
		// rewalk every catalog; the mutation handlers below bust it.
		if (!this.#marketplaceCache || Date.now() - this.#marketplaceCache.at > 10_000) {
			const { listMarketplaceEntries } = await import("../../extensibility/plugins/marketplace");
			const manager = await this.#buildMarketplaceManager();
			const marketplaces = await manager.listMarketplaces();
			const catalogs = new Map<string, readonly MarketplacePluginEntry[]>();
			for (const mkt of marketplaces) {
				catalogs.set(mkt.name, await manager.listAvailablePlugins(mkt.name));
			}
			// listInstalledPlugins merges both scopes without re-reading global
			// paths, so an injected manager (tests) and the production manager
			// see exactly the registries they were configured with.
			const userPlugins: InstalledPluginsRegistry["plugins"] = {};
			const projectPlugins: InstalledPluginsRegistry["plugins"] = {};
			for (const summary of await manager.listInstalledPlugins()) {
				const target = summary.scope === "project" ? projectPlugins : userPlugins;
				target[summary.id] = summary.entries;
			}
			const entries = listMarketplaceEntries({
				registry: { version: 1, marketplaces },
				catalogs,
				userRegistry: { version: 2, plugins: userPlugins },
				projectRegistry: { version: 2, plugins: projectPlugins },
			});
			// A catalog that ships no `icon` still has one on disk: the plugin's
			// own `.codex-plugin/plugin.json` logo, which is exactly what the
			// detail dialog renders. Without this the card fell back to a generic
			// glyph and the icon only appeared after opening 详情.
			const icons = await manager.listCatalogIcons();
			if (icons.size > 0) {
				for (const entry of entries) {
					if (!entry.icon) entry.icon = icons.get(`${entry.name}@${entry.marketplace}`);
				}
			}
			// Raise installed entries to the newest known version: the catalog
			// string lags upstream releases, while the detail dialog reads the
			// repository tags. Without this the card showed no update for a
			// plugin whose detail offered one. Reads only the tag cache a
			// detail read warmed — the list itself never touches the network.
			for (const entry of entries) {
				if (!entry.installed) continue;
				const latest = await manager.latestKnownVersion(entry.name, entry.marketplace);
				if (latest === undefined) continue;
				entry.latestVersion = latest;
				entry.updateAvailable =
					entry.installedVersion !== undefined && isNewerVersion(latest, entry.installedVersion);
			}
			this.#marketplaceCache = { at: Date.now(), entries };
		}
		return { entries: this.#marketplaceCache.entries };
	}

	/**
	 * RPC marketplace.topic: repositories tagged `musepi-plugin`.
	 *
	 * A tag is its author's claim, so every entry comes back `reviewed: false`
	 * and the market lists it apart from the curated catalog. Discovery never
	 * fails the market: a failed search or one unreadable repository comes back
	 * in `failures` while the rest of the list stands.
	 */
	async topicPlugins(params: unknown) {
		const { discoverPluginsByTopic } = await import("../../extensibility/plugins/marketplace/topic-discovery");
		const p = (params ?? {}) as { topic?: string };
		return await discoverPluginsByTopic({ topic: p.topic });
	}

	/** RPC marketplace.detail：读取完整插件介绍与技能，复用持久化源码缓存。
	 *  同时给出可选版本（仓库 tag + catalog/已装版本），详情页据此提供选择升级；
	 *  版本列表读取失败按空处理——它只是升级入口，不该拦住宿主读详情。 */
	/**
	 * Versions offered for one catalog plugin, read the same way the detail
	 * dialog reads them: the repository's tags plus the catalog version. Exposed
	 * so the model-facing `plugin_market` reports the set a person would choose
	 * from, not just the single version the catalog row resolved.
	 */
	async versionChoices(name: string, marketplace: string): Promise<PluginVersionChoices> {
		const manager = await this.#buildMarketplaceManager();
		return manager.pluginVersionChoices(name, marketplace);
	}

	async detail(params: unknown) {
		const p = (params ?? {}) as { name?: unknown; marketplace?: unknown };
		if (typeof p.name !== "string" || typeof p.marketplace !== "string") {
			throw new Error("marketplace.detail: name and marketplace are required strings");
		}
		const { entries } = await this.list();
		const entry = entries.find(item => item.name === p.name && item.marketplace === p.marketplace);
		if (!entry) throw new Error(`Plugin "${p.name}@${p.marketplace}" not found`);
		const manager = await this.#buildMarketplaceManager();
		const [detail, choices] = await Promise.all([
			manager.getPluginDetail(p.name, p.marketplace),
			// Only installed plugins can be upgraded, so browsing a catalog entry
			// does not spend a network read on versions nobody can pick. Version
			// discovery is also a network read; a plugin whose detail still renders
			// must not lose its whole dialog to an offline repository.
			entry.installed === true
				? manager
						.pluginVersionChoices(p.name, p.marketplace)
						.catch((): PluginVersionChoices => ({ versions: [], sourceChanged: false }))
				: Promise.resolve<PluginVersionChoices>({ versions: [], sourceChanged: false }),
		]);
		// This read just refreshed the tag list: teach the cached list entry
		// the newest version so closing the dialog shows the same update the
		// dialog offered, instead of the stale catalog string.
		const newest = choices.versions[0]?.version;
		if (newest !== undefined) {
			if (entry.latestVersion === undefined || isNewerVersion(newest, entry.latestVersion)) {
				entry.latestVersion = newest;
			}
			entry.updateAvailable =
				entry.installed &&
				entry.installedVersion !== undefined &&
				isNewerVersion(entry.latestVersion, entry.installedVersion);
		}
		return {
			...entry,
			...detail,
			versions: choices.versions.map(version => version.version),
			sourceChanged: choices.sourceChanged,
			// Where the catalog resolves now; the reinstall confirmation names it,
			// because the marketplace name it replaces is not new information.
			...(choices.source !== undefined ? { source: choices.source } : {}),
		};
	}

	/** RPC marketplace.install：安装一个 marketplace 插件（GUI 商店 → Install）。
	 *  `expectedVersion` 来自用户确认框展示的 catalog 版本：catalog 在确认后
	 *  被刷新成别的版本时拒绝安装（信任确认与实际安装内容一致）。 */
	async install(params: unknown) {
		// Install a marketplace plugin (GUI store → Install button).
		// Busts caches so the next list reflects the new state.
		const p = (params ?? {}) as {
			name?: string;
			marketplace?: string;
			scope?: "user" | "project";
			expectedVersion?: string;
		};
		if (!p.name) throw new Error("marketplace.install: name required");
		if (!p.marketplace) throw new Error("marketplace.install: marketplace required");
		const manager = await this.#buildMarketplaceManager();
		await manager.installPlugin(p.name, p.marketplace, {
			scope: p.scope ?? "user",
			expectedVersion: typeof p.expectedVersion === "string" ? p.expectedVersion : undefined,
		});
		this.#marketplaceCache = null;
		this.#deps.invalidatePluginCaches();
		// M3 §3.7d 装包即见：插件贡献的设计体系（pi.registerDesignSystem）
		//  由宿主注册表按扩展运行时重放——除插件缓存外还要清扩展运行时
		//  加载缓存并广播 extensions.changed，GUI 才会重拉 design.systems.list。
		this.#deps.invalidateExtensionsCache();
		this.#deps.onChanged();
		// Open sessions take the new entries now; a streaming one reports pending.
		const application = await applyPackageChange(this.#deps, "install", p.name);
		return {
			ok: true,
			installed: true,
			scope: p.scope ?? "user",
			...(application ? { application: application.deferred > 0 ? "pending" : "applied" } : {}),
		};
	}

	/** RPC marketplace.remove：移除已装 marketplace 插件（GUI 商店 → Remove）。 */
	async remove(params: unknown) {
		// Remove an installed marketplace plugin (GUI store → Remove).
		// 拼 pluginId = "name@marketplace" 给 manager.uninstallPlugin。
		const p = (params ?? {}) as { name?: string; marketplace?: string; scope?: "user" | "project" };
		if (!p.name) throw new Error("marketplace.remove: name required");
		if (!p.marketplace) throw new Error("marketplace.remove: marketplace required");
		const { buildPluginId } = await import("../../extensibility/plugins/marketplace");
		const manager = await this.#buildMarketplaceManager();
		// Resolve entry paths while the registry still has the package.
		const entryPaths = await this.#deps.resolvePackagePaths?.(p.name);
		await manager.uninstallPlugin(buildPluginId(p.name, p.marketplace), p.scope);
		this.#marketplaceCache = null;
		this.#deps.invalidatePluginCaches();
		// M3 §3.7d：与 install 同款——卸包后清扩展运行时加载缓存 +
		//  广播 extensions.changed，重放时整源清除残留注册。
		this.#deps.invalidateExtensionsCache();
		this.#deps.onChanged();
		const application = await applyPackageChange(this.#deps, "uninstall", p.name, entryPaths);
		return { ok: true, ...(application ? { application: application.deferred > 0 ? "pending" : "applied" } : {}) };
	}

	/** RPC marketplace.updates：按 (pluginId, scope) 列出 catalog 版本高于
	 *  已装版本的项——与 `/marketplace upgrade` 的计划同源。卡片徽标由
	 *  marketplace.list 的 updateAvailable 提供；两者对同一活动 scope 判定
	 *  一致（被覆盖的非活动 scope 仍单独可升级）。 */
	async updates(): Promise<{ updates: MarketplaceUpdate[] }> {
		const manager = await this.#buildMarketplaceManager();
		return { updates: await manager.checkForUpdates() };
	}

	/** RPC marketplace.upgrade：升级单个插件（pluginId + scope）到 catalog 版本或
	 *  用户在详情页选定的 `targetVersion`，或全部可升级项（`all: true`）。
	 *  降级由 manager 显式拒绝；`replace: true` 仅在用户确认了「跨仓重新安装」
	 *  后由 GUI 传入。成功后与 install 同款失效 + 广播，装包贡献的设计体系立即重放。 */
	async upgrade(params: unknown) {
		const p = (params ?? {}) as {
			pluginId?: string;
			scope?: "user" | "project";
			all?: boolean;
			targetVersion?: string;
			expectedVersion?: string;
			replace?: boolean;
		};
		const manager = await this.#buildMarketplaceManager();

		let upgraded: MarketplaceUpdate[];
		if (p.all === true) {
			upgraded = await manager.upgradeAllPlugins();
		} else {
			if (typeof p.pluginId !== "string" || p.pluginId.length === 0) {
				throw new Error("marketplace.upgrade: pluginId required (or all: true)");
			}
			const installed = await manager.listInstalledPlugins();
			const matches = installed.filter(s => s.id === p.pluginId);
			const scoped = p.scope === undefined ? matches : matches.filter(s => s.scope === p.scope);
			if (scoped.length === 0) {
				throw new Error(`Plugin "${p.pluginId}" is not installed${p.scope ? ` in ${p.scope} scope` : ""}`);
			}
			if (scoped.length > 1) {
				throw new Error(
					`Plugin "${p.pluginId}" is installed in both user and project scope. ` +
						`Use scope to specify which to upgrade.`,
				);
			}
			const target = scoped[0]!;
			const entry = await manager.upgradePlugin(p.pluginId, target.scope, {
				targetVersion: typeof p.targetVersion === "string" ? p.targetVersion : undefined,
				expectedVersion: typeof p.expectedVersion === "string" ? p.expectedVersion : undefined,
				allowReplace: p.replace === true,
			});
			upgraded = [
				{
					pluginId: p.pluginId,
					scope: target.scope,
					from: target.entries[0]?.version ?? "",
					to: entry.version,
				},
			];
		}

		this.#marketplaceCache = null;
		this.#deps.invalidatePluginCaches();
		this.#deps.invalidateExtensionsCache();
		this.#deps.onChanged();
		// An upgrade replaces mounted modules in place; a session mid-turn parks it.
		for (const update of upgraded) {
			await applyPackageChange(this.#deps, "install", packageNameOfPluginId(update.pluginId));
		}
		return { ok: true, upgraded };
	}

	/** RPC marketplace.sources.list：自定义 marketplace 源清单（持久化在
	 *  marketplaces.json，顺序即注册顺序）。 */
	async listSources(): Promise<{ sources: MarketplaceSourceSummary[] }> {
		const manager = await this.#buildMarketplaceManager();
		return { sources: (await manager.listMarketplaces()).map(toSourceSummary) };
	}

	/** RPC marketplace.sources.add：拉取并登记一个自定义源（本地路径 / git /
	 *  github / url，识别由 fetcher 负责）。重名拒绝，落到 registry 后 GUI
	 *  下一轮 list 即见其目录。 */
	async addSource(params: unknown) {
		const p = (params ?? {}) as { source?: string };
		if (typeof p.source !== "string" || p.source.trim().length === 0) {
			throw new Error("marketplace.sources.add: source required");
		}
		const manager = await this.#buildMarketplaceManager();
		const entry = await manager.addMarketplace(p.source.trim());
		this.#marketplaceCache = null;
		this.#deps.onChanged();
		return { ok: true, source: toSourceSummary(entry) };
	}

	/** RPC marketplace.sources.remove：移除自定义源并删其目录缓存；已装插件
	 *  记录保留（卸载走 marketplace.remove）。 */
	async removeSource(params: unknown) {
		const p = (params ?? {}) as { name?: string };
		if (typeof p.name !== "string" || p.name.length === 0) {
			throw new Error("marketplace.sources.remove: name required");
		}
		const manager = await this.#buildMarketplaceManager();
		await manager.removeMarketplace(p.name);
		this.#marketplaceCache = null;
		this.#deps.onChanged();
		return { ok: true };
	}

	/** RPC marketplace.sources.refresh：重拉一个源（`name`）或全部源的
	 *  catalog。全部刷新按源收集失败（离线/坏目录不阻断其余源），单个刷新
	 *  直接抛出该源的错误。 */
	async refreshSources(params: unknown) {
		const p = (params ?? {}) as { name?: string };
		const manager = await this.#buildMarketplaceManager();

		const sources: MarketplaceSourceSummary[] = [];
		const failures: string[] = [];
		if (p.name !== undefined) {
			sources.push(toSourceSummary(await manager.updateMarketplace(p.name)));
		} else {
			for (const mkt of await manager.listMarketplaces()) {
				try {
					sources.push(toSourceSummary(await manager.updateMarketplace(mkt.name)));
				} catch (e: unknown) {
					failures.push(`${mkt.name}: ${e instanceof Error ? e.message : String(e)}`);
				}
			}
		}

		this.#marketplaceCache = null;
		this.#deps.onChanged();
		return { ok: failures.length === 0, sources, failures };
	}

	/** RPC skills.list：settings → skills tab 的技能清单（enablement 响应时计算）。 */
	async listSkills() {
		// Session-independent skill discovery (settings → skills tab).
		const skills = await this.getSkills();
		// Per-skill enablement is computed at response time (NOT
		// cached): skills.ignoredSkills is what the agent loop applies
		// (loadSkills glob patterns), and the toggles below write it.
		const settings = this.#deps.settings();
		const ignored = (settings?.get("skills.ignoredSkills") ?? []) as string[];
		const list = skills.map(s => ({
			...s,
			ignored: ignored.some(pattern => new Bun.Glob(pattern).match(s.name)),
		}));
		return { skills: list, warnings: this.#skillsCache!.warnings };
	}

	/** RPC skills.setIgnored：启停一个/一批技能（写 skills.ignoredSkills）。
	 *  服务端 read-modify-write，而非 GUI 经 settings.set 直写：该键无 ui
	 *  元数据（不进设置面板，settings.set 会拒），且集中读改写让卡片/抽屉/
	 *  批量三路并发不会互相覆盖。追加/移除精确名 —— 用户手写的 glob 模式
	 *  原样保留。 */
	async setSkillsIgnored(params: unknown) {
		const p = (params ?? {}) as { names?: string[]; ignored?: boolean };
		const names = (p.names ?? []).filter(n => typeof n === "string" && n.length > 0);
		if (names.length === 0) throw new Error("skills.setIgnored: names required");
		const settings = this.#deps.settings();
		if (!settings) throw new Error("settings unavailable");
		const patterns = new Set((settings.get("skills.ignoredSkills") ?? []) as string[]);
		for (const n of names) {
			if (p.ignored) patterns.add(n);
			else patterns.delete(n);
		}
		settings.set("skills.ignoredSkills", [...patterns]);
		await settings.flush();
		// 广播让其他窗口的能力中心刷新（ignored 在 listSkills 响应时计算，
		// 无需清缓存）。
		this.#deps.onChanged();
		return { ok: true, ignoredSkills: [...patterns] };
	}

	/** RPC skills.delete：卸载 user 级文件技能（守卫见 skillDeleteBlockReason）。 */
	async deleteSkill(params: unknown) {
		const p = (params ?? {}) as { name: string };
		const skills = await this.getSkills();
		const skill = skills.find(s => s.name === p.name);
		if (!skill) throw new Error(`unknown skill: ${p.name}`);
		const blocked = skillDeleteBlockReason(skill);
		if (blocked) throw new Error(blocked);
		const { rm } = await import("node:fs/promises");
		const target = resolveSkillDeleteTarget(skill.filePath, path.join(getAgentDir(), "skills"));
		await rm(target, { recursive: target !== skill.filePath, force: true });
		this.#skillsCache = null;
		// getSkills 底层 loadCapability 还有一层 5s TTL 扫描缓存（本次 delete 的
		// getSkills 刚把它刷新）——不清掉的话 GUI 紧跟的 skills.list 重拉会拿到
		// 含已删技能的陈旧清单（"卸载了但卡片还在"）。与 builtin-marketplace
		// 变更后 resetCapabilities 同款。
		resetCapabilities();
		// extensions.list 也聚合 skill 项:清扩展缓存 + 广播,让
		// GUI 单例注册表立即刷新(消费端不再本地乐观过滤)。
		this.#deps.invalidateExtensionsCache();
		this.#deps.onChanged();
		return { ok: true };
	}

	/** RPC skills.install：从 git URL 或本地目录安装技能到 user 级 skills 目录。 */
	async installSkill(params: unknown) {
		const p = (params ?? {}) as {
			url?: string;
			localPath?: string;
			subdir?: string;
			name?: string;
			overwrite?: boolean;
		};
		const destRoot = path.join(getAgentDir(), "skills");
		let result: { name: string; dir: string };
		if (p.localPath?.trim()) {
			const { installSkillFromLocalDir } = await import("../../skills/install");
			result = await installSkillFromLocalDir({
				localPath: p.localPath,
				name: p.name,
				overwrite: p.overwrite,
				destRoot,
			});
		} else {
			if (!p.url) throw new Error("url or localPath is required");
			const { installSkillFromGit } = await import("../../skills/install");
			result = await installSkillFromGit({
				url: p.url,
				subdir: p.subdir,
				name: p.name,
				overwrite: p.overwrite,
				destRoot,
			});
		}
		this.#skillsCache = null;
		// 同 deleteSkill：清 loadCapability 5s TTL 扫描缓存，新装技能立刻可见。
		resetCapabilities();
		this.#deps.invalidateExtensionsCache();
		this.#deps.onChanged();
		return { ok: true, name: result.name, dir: result.dir };
	}

	/** RPC skills.read：技能详情面板的 SKILL.md 源码（OpenCode parity）。 */
	async readSkill(params: unknown) {
		// SKILL.md source for the skill detail pane (OpenCode parity).
		const p = (params ?? {}) as { name: string };
		const skills = await this.getSkills();
		const skill = skills.find(s => s.name === p.name);
		if (!skill) throw new Error(`unknown skill: ${p.name}`);
		// 扩展声明的虚拟技能:无 backing 文件,content 随行携带。
		if (skill.filePath === "" && skill.content !== undefined) {
			const content = skill.content;
			return {
				name: skill.name,
				filePath: "",
				content: content.length > 64 * 1024 ? `${content.slice(0, 64 * 1024)}\n… (truncated)` : content,
			};
		}
		const { readFile } = await import("node:fs/promises");
		const content = await readFile(skill.filePath, "utf8");
		return {
			name: skill.name,
			filePath: skill.filePath,
			content: content.length > 64 * 1024 ? `${content.slice(0, 64 * 1024)}\n… (truncated)` : content,
		};
	}

	/** RPC skills.marketplace.query：远程技能市场检索（SkillHub + skills.sh）。 */
	async querySkillMarket(params: unknown) {
		// Remote skill catalog (capability center → 发现). Public
		// SkillHub + skills.sh; no registry entry required, which is
		// why this is NOT routed through plugins/marketplace (that one
		// only serves user-added plugin sources and was empty).
		const p = (params ?? {}) as {
			keyword?: string;
			category?: string;
			sources?: ("skillhub" | "skills.sh")[];
			sortBy?: "downloads" | "stars" | "installs";
			pageSize?: number;
			/** 1-indexed; the grid pages with it (SkillHub rejects 0). */
			page?: number;
		};
		const { querySkillMarket } = await import("../../skills/marketplace-client");
		return await querySkillMarket({
			keyword: p.keyword,
			category: p.category,
			sources: p.sources,
			sortBy: p.sortBy,
			pageSize: p.pageSize,
			page: p.page,
		});
	}

	/** RPC skills.marketplace.categories：SkillHub 一级分类 chip 行（软失败）。 */
	async skillCategories() {
		// Chip row source (SkillHub first-level categories).
		const { listSkillHubCategories } = await import("../../skills/marketplace-client");
		try {
			return { categories: await listSkillHubCategories(), failures: [] as string[] };
		} catch (e: unknown) {
			// A dead catalog must not blank the chips: fall back to
			// empty and let the UI show the failure line.
			return {
				categories: [],
				failures: [e instanceof Error ? e.message : String(e)],
			};
		}
	}

	/** RPC skills.marketplace.featured：精选榜（design spec frame 01，软失败）。 */
	async featuredSkills(params: unknown) {
		// 精选 (design spec frame 01): the ranked top of the catalog.
		const p = (params ?? {}) as { pageSize?: number };
		const { topSkillHub } = await import("../../skills/marketplace-client");
		try {
			return { entries: await topSkillHub(p.pageSize ?? 8), failures: [] as string[] };
		} catch (e: unknown) {
			return { entries: [], failures: [e instanceof Error ? e.message : String(e)] };
		}
	}

	/** RPC skills.marketplace.detail：抽屉详情（frame 03：版本 + 文件树 + audit）。 */
	async skillDetail(params: unknown) {
		// Drawer detail (frame 03): version + file tree + audit.
		const p = (params ?? {}) as { slug?: string };
		if (!p.slug) throw new Error("skills.marketplace.detail: slug required");
		const { skillHubDetail } = await import("../../skills/marketplace-client");
		return await skillHubDetail(p.slug);
	}

	/** RPC skills.marketplace.install：来源感知安装（SkillHub zip 直装 /
	 *  skills.sh 子目录 git 安装）——状态机驱动（M2-2.2）。立即返回
	 *  installId，进度/终态经 marketplace.install.state 事件广播；半成品
	 *  清理、取消与脚本批准见 skills/marketplace-install-machine.ts。 */
	async installMarketSkill(params: unknown) {
		const p = (params ?? {}) as Partial<MarketplaceInstallStartParams>;
		if (!p.source || !p.slug) throw new Error("skills.marketplace.install: source and slug required");
		const destRoot = path.join(getAgentDir(), "skills");
		const installId = this.#installs.start(
			{
				source: p.source,
				slug: p.slug,
				repo: p.repo,
				name: p.name,
				overwrite: p.overwrite,
				version: p.version,
			},
			destRoot,
		);
		return { ok: true, installId };
	}

	/** RPC skills.marketplace.status：安装状态机查询（进行中在前 + 终态记录）。 */
	async installStatus(): Promise<{ installs: MarketplaceInstallView[] }> {
		return this.#installs.status();
	}

	/** RPC skills.marketplace.cancel：取消进行中的安装（半成品全清理）。 */
	async cancelMarketInstall(params: unknown) {
		const p = (params ?? {}) as { installId?: string };
		if (!p.installId) throw new Error("skills.marketplace.cancel: installId required");
		return this.#installs.cancel(p.installId);
	}

	/** RPC skills.marketplace.approve：脚本拦截后的批准/拒绝（拒绝 →
	 *  failed{script-declined}）。 */
	async approveMarketInstall(params: unknown) {
		const p = (params ?? {}) as { installId?: string; approve?: boolean };
		if (!p.installId) throw new Error("skills.marketplace.approve: installId required");
		return this.#installs.approve(p.installId, p.approve === true);
	}

	/** RPC skills.marketplace.updates：已安装技能的来源与最新版本比对。
	 *  SkillHub 比 `latestVersion`，skills.sh / git 比 HEAD commit；没有来源
	 *  记录的用户技能不在结果里。 */
	async checkSkillUpdates() {
		const skills = await this.getSkills();
		const { checkSkillUpdates } = await import("../../skills/market-updates");
		return await checkSkillUpdates(skills.map(skill => ({ name: skill.name, market: skill.market })));
	}

	/** RPC skills.marketplace.preview：点击卡片先预览——skills.sh 从发布者
	 *  仓库直读 SKILL.md 正文；SkillHub 回退到详情（版本/文件/安全审计）。 */
	async previewMarketSkill(params: unknown) {
		const p = (params ?? {}) as { source?: "skillhub" | "skills.sh"; slug?: string; repo?: string };
		if (!p.source || !p.slug) throw new Error("skills.marketplace.preview: source and slug required");
		if (p.source === "skills.sh") {
			if (!p.repo) return { content: null };
			const { previewSkillsShSkill } = await import("../../skills/marketplace-install");
			return await previewSkillsShSkill(p.repo, p.slug);
		}
		const { skillHubDetail } = await import("../../skills/marketplace-client");
		return { detail: await skillHubDetail(p.slug) };
	}
}
