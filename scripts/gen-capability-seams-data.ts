/**
 * Declarative source for the capability-seams index.
 *
 * The generator (scripts/gen-capability-seams.ts) renders this into the table
 * inside `docs/capability-seams.md`. Cells hold verbatim prose interleaved with
 * `{ pkg, path }` anchors so the generated table points at the package that owns
 * the code, not at a path that moves when a directory is renamed.
 */

export interface SeamAnchor {
	/** Workspace package name; resolved to its directory at generation time. */
	readonly pkg: string;
	/** Path inside that package. */
	readonly path: string;
}

/** One cell: verbatim prose interleaved with package-relative anchors. */
export type SeamCell = string | SeamAnchor;

/**
 * What the row declares. The two are different things and used to share one
 * table, which made "capability seam" mean both:
 *
 * - `seam` — an ABSTRACT SERVICE others replace: `ctx.llm`, `ctx.attachments`,
 *   a provider registry, a memory backend. The question it answers is "who
 *   implements this capability", and a second implementation replaces the
 *   first.
 * - `slot` — a UI position one contributor occupies: `main` (keyed),
 *   `chat.session-info.<id>`, `settings.section`. The question it answers is
 *   "who renders this position", and a second contributor of a `single` slot
 *   replaces the first while a `list` slot shows both.
 *
 * A feature can appear in both (the session-info package both provides a
 * section component AND occupies slots), and then it gets two rows.
 */
type SeamKind = "seam" | "slot";

export interface SeamRow {
	/** Which question this row answers. Defaults to `seam` when omitted. */
	readonly kind?: SeamKind;
	readonly domain: string;
	readonly anchor: readonly SeamCell[];
	readonly declaration: readonly SeamCell[];
}

export const SEAM_ROWS: readonly SeamRow[] = [
	{
		domain: "daemon L2 服务（RPC 面）",
		anchor: [{ pkg: "@musepi/pi-coding-agent", path: "src/daemon/services/types.ts" }, "（`DaemonService` 接口）"],
		declaration: ["各服务文件头注释（样板：`schedule-service.ts`）"],
	},
	{
		domain: "GUI 编辑器语言智能",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/daemon/services/editor-service.ts" },
			"（`EditorService`；`editor.sync` / `editor.saved` / `editor.hover` / `editor.completion` / `editor.definition` / `editor.implementation` / `editor.typeDefinition` / `editor.references` / `editor.rename`）",
		],
		declaration: ["同文件头部"],
	},
	{
		domain: "设计体系注册表（M3 §3）",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/presets/design-systems.ts" },
			"（内置预设表 + 扩展注册表）",
		],
		declaration: ["同文件头部"],
	},
	{
		domain: "内置工具",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/tools/index.ts" },
			"（`BUILTIN_TOOLS` / `HIDDEN_TOOLS` / `isToolAllowed`）",
		],
		declaration: [
			"同文件头部；有副作用的工具执行前 flush 唯一 start intent 与 daemon journal，只读工具可声明 `requiresDurableIntent: false` 或按参数豁免，未知插件/MCP 工具默认需要屏障；LSP 仅只读 action 豁免，raw/未知 action 与写操作保留",
		],
	},
	{
		domain: "斜杠命令",
		anchor: [{ pkg: "@musepi/pi-coding-agent", path: "src/slash-commands/builtin-registry.ts" }],
		declaration: ["同文件头部"],
	},
	{
		domain: "hooks 引擎",
		anchor: [{ pkg: "@musepi/pi-coding-agent", path: "src/extensibility/hooks/types.ts" }, "（`HookEvent` union）"],
		declaration: ["同文件头部"],
	},
	{
		domain: "命令钩子（Claude Code / Codex / 目录脚本）",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/extensibility/hooks/command/" },
			"（config/matcher/executor/codec/merge/engine/bridge）＋ ",
			{ pkg: "musepi-hooks-claude-code", path: "" },
			"、",
			{ pkg: "musepi-hooks-codex", path: "" },
			"、",
			{ pkg: "musepi-hooks-scripts", path: "" },
		],
		declaration: [
			"`command/types.ts` 与 `command/bridge.ts` 文件头；共享引擎，方言只差 matcher 模式与 `${…}` 替换；三个包均为 `presetOnly`",
		],
	},
	{
		domain: "channels（IM 通道）",
		anchor: [{ pkg: "@musepi/pi-coding-agent", path: "src/channels/types.ts" }, "（`ChannelAdapter`）"],
		declaration: ["同文件头部"],
	},
	{
		domain: "扩展 API（register* 面）",
		anchor: [{ pkg: "@musepi/pi-coding-agent", path: "src/extensibility/extensions/types.ts" }, "（`ExtensionAPI`）"],
		declaration: ["同文件头部 + `docs/extensions-dev.md`"],
	},
	{
		domain: "会话提示词宿主与注册表（section/context/variable/tool、scope/lane/owner/cacheScope）",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/prompts/host.ts" },
			"（`PromptHost`；存储 `store.ts`，兼容注册表 `registry.ts`，顺序 `orders.ts`）＋ 核心提示词包装载表 ",
			{ pkg: "@musepi/pi-coding-agent", path: "src/plugins-runtime/loader.ts" },
			"（`SESSION_PROMPT_PACKAGE_DIRS`）",
		],
		declaration: ["`host.ts` / `store.ts` 文件头注释 + `docs/extensions-dev.md` §20"],
	},
	{
		domain: "GUI 渲染侧（widget/插槽/节点 kind）",
		anchor: [
			{ pkg: "@musepi/client-core", path: "src/widgets/registry.ts" },
			"、",
			{ pkg: "@musepi/collab-proto", path: "src/extension-slots.ts" },
		],
		declaration: ["各文件头部"],
	},
	{
		domain: "编译插件的宿主模块表",
		anchor: [
			{ pkg: "@musepi/collab-proto", path: "src/extension-host-modules.ts" },
			"（`EXTENSION_HOST_MODULES` / `matchExtensionHostModule`）",
		],
		declaration: ["同文件头部；渲染端实例表见 ", { pkg: "@musepi/desktop-app", path: "src/lib/host-modules.ts" }],
	},
	{
		domain: "Android 模拟器插件",
		anchor: [{ pkg: "musepi-android-emulator", path: "index.ts" }, "（扩展隔离的 RPC / `android_emulator`）"],
		declaration: ["同文件头部"],
	},
	{
		domain: "生成式 UI 插件（会话可视化：`ui` 块 + 内联页面）",
		anchor: [{ pkg: "musepi-visuals", path: "index.ts" }, '（`widget` 工具 / `provide: "genui"`）'],
		declaration: ["同文件头部"],
	},
	{
		domain: "看板插件（依赖 `genui`：卡片类型表 + 持久化画布）",
		anchor: [
			{ pkg: "musepi-board", path: "index.ts" },
			"（`board` 工具 / `tool.ts` / 看板存储 ",
			{ pkg: "@musepi/pi-coding-agent", path: "src/board/store.ts" },
			"）",
		],
		declaration: ["同文件头部"],
	},
	{
		domain: "Cordis preset 组合运行时",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/extensibility/plugins/preset-runtime.ts" },
			"（`CordisPresetRuntime`）",
		],
		declaration: ["同文件头部"],
	},
	{
		domain: "预设自带 MCP 服务器 / 文件技能",
		anchor: [
			{ pkg: "musepi-mcp-client", path: "index.ts" },
			"（一行一服务器，`session_start` 内 `registerMcpServer`）、",
			{ pkg: "musepi-skill-filesystem", path: "index.ts" },
			"（`roots` 快照 → `registerSkill`）",
		],
		declaration: ["各包入口头部；均为 `presetOnly`，随 preset generation 装载与回收"],
	},
	{
		kind: "slot",
		domain: "Cordis 会话页",
		anchor: [{ pkg: "musepi-chat-view", path: "index.ts" }, "（keyed `main`，key `conversation`）"],
		declaration: ["同文件头部"],
	},
	{
		kind: "slot",
		domain: "Cordis 输入卡",
		anchor: [
			{ pkg: "musepi-chat-view", path: "index.ts" },
			"（`conversation.composer.bar`，与 keyed `main`（conversation 键）同插件）",
		],
		declaration: ["同文件头部"],
	},
	{
		kind: "slot",
		domain: "Cordis 空态插槽",
		anchor: [
			{ pkg: "@musepi/client-ui-composer", path: "src/composer/HeroComposer.tsx" },
			"（`conversation.hero.brand.mark/workspace/agentPreset/options`，宿主内建回退）",
		],
		declaration: [
			"插槽声明在 ",
			{ pkg: "@musepi/collab-proto", path: "src/extension-slots.ts" },
			"；插件占住 single 插槽即替换对应控件",
		],
	},
	{
		kind: "slot",
		domain: "Cordis 能力中心",
		anchor: [{ pkg: "musepi-capability-center", path: "index.ts" }, "（keyed `main`，key `capability`）"],
		declaration: ["同文件头部"],
	},
	{
		kind: "slot",
		domain: "Cordis Git 设置页",
		anchor: [{ pkg: "musepi-settings-git", path: "index.ts" }, "（`settings.section` id `git`）"],
		declaration: ["同文件头部"],
	},
	{
		kind: "slot",
		domain: "Cordis 交互设置页",
		anchor: [{ pkg: "musepi-settings-interaction", path: "index.ts" }, "（`settings.section` id `interaction`）"],
		declaration: ["同文件头部"],
	},
	{
		kind: "slot",
		domain: "Cordis 语音设置页",
		anchor: [{ pkg: "musepi-settings-voice", path: "index.ts" }, "（`settings.section` id `voice`）"],
		declaration: ["同文件头部"],
	},
	{
		kind: "slot",
		domain: "Cordis 浏览器设置页",
		anchor: [{ pkg: "musepi-settings-browser", path: "index.ts" }, "（`settings.section` id `browser`）"],
		declaration: ["同文件头部"],
	},
	{
		kind: "slot",
		domain: "Cordis 会话与记忆设置页",
		anchor: [
			{ pkg: "musepi-settings-session-memory", path: "index.ts" },
			"（`settings.section` id `session-memory`）",
		],
		declaration: ["同文件头部"],
	},
	{
		kind: "slot",
		domain: "Cordis 右栏壳",
		anchor: [{ pkg: "musepi-panel", path: "index.ts" }, "（`panel.shell`）"],
		declaration: ["同文件头部；最大化由 `lib/panel-maximize.ts` 宿主控制器提交"],
	},
	{
		kind: "slot",
		domain: "Cordis 内置浏览器 UI",
		anchor: [{ pkg: "musepi-browser-ui", path: "index.ts" }, "（`panel.tab.browser` / `browser.host`）"],
		declaration: ["同文件头部；页面与常驻 peer 宿主分离，store 经 `MusePiManagedBrowserHost` 共享"],
	},
	{
		kind: "slot",
		domain: "Cordis 文件工作区",
		anchor: [{ pkg: "musepi-file-workspace", path: "index.ts" }, "（`panel.tab.files`）"],
		declaration: ["同文件头部"],
	},
	{
		kind: "slot",
		domain: "Cordis 项目知识面板",
		anchor: [{ pkg: "musepi-panel-notes", path: "index.ts" }, "（`panel.tab.notes`）"],
		declaration: [
			"同文件头部；宿主经 `knowledge` 通道注入 agent 的 show 请求与待办交接，停用即移除入口、无宿主备用面",
		],
	},
	{
		kind: "slot",
		domain: "Cordis 产物面板与产物库整页",
		anchor: [
			{ pkg: "musepi-panel-artifacts", path: "index.ts" },
			"（`panel.tab.artifacts` + keyed `main` key `artifacts`）",
		],
		declaration: ["同文件头部；面板与整页共用一次 `artifact.list` 扫描与同一入口预览，停用即移除入口与整页目的地"],
	},
	{
		kind: "slot",
		domain: "Cordis Git 面板",
		anchor: [{ pkg: "musepi-panel-git", path: "index.ts" }, "（`panel.tab.git`）"],
		declaration: [
			"同文件头部；走标准 rpc/cwd/session props，无专用通道，停用即移除入口（含变更计数徽标）、无宿主备用面",
		],
	},
	{
		kind: "slot",
		domain: "Cordis 后台任务面板",
		anchor: [{ pkg: "musepi-panel-jobs", path: "index.ts" }, "（`panel.tab.jobs`）"],
		declaration: [
			"同文件头部；宿主经 `jobs` 通道注入面板可见性（仅可见时轮询），agents 面折叠段复用同一组件，停用即移除入口、无宿主备用面",
		],
	},
	{
		kind: "slot",
		domain: "Cordis 回合评审面板",
		anchor: [{ pkg: "musepi-panel-review", path: "index.ts" }, "（`panel.tab.review`）"],
		declaration: [
			"同文件头部；宿主经 `review` 通道注入会话 entries、回合定位请求与打开文件回调，停用即移除入口、无宿主备用面",
		],
	},
	{
		kind: "slot",
		domain: "Cordis 轨迹面板",
		anchor: [{ pkg: "musepi-panel-trajectory", path: "index.ts" }, "（`panel.tab.trajectory`）"],
		declaration: [
			"同文件头部；宿主经 `trajectory` 通道注入 entries 窗口、历史分页与分支导航回调，turn-map 数据派生在 client-core 共享，停用即移除入口、无宿主备用面",
		],
	},
	{
		kind: "slot",
		domain: "Cordis 看板页",
		anchor: [{ pkg: "musepi-board-page", path: "index.ts" }, "（keyed `main`，key `board`）"],
		declaration: [
			"同文件头部；宿主经 page 通道注入返回/跳转消费/对话创建，停用即移除目的地（同能力中心）、无宿主备用页",
		],
	},
	{
		kind: "slot",
		domain: "Cordis 任务中心页",
		anchor: [{ pkg: "musepi-scheduled-tasks", path: "index.ts" }, "（keyed `main`，key `scheduled`）"],
		declaration: [
			"同文件头部；宿主经 page 通道注入返回/预选任务/打开会话，停用即移除目的地（同能力中心）、无宿主备用页；二级面板仍独立贡献",
		],
	},
	{
		kind: "slot",
		domain: "Cordis PR 看板页",
		anchor: [{ pkg: "musepi-pr-board", path: "index.ts" }, "（keyed `main`，key `prboard`）"],
		declaration: [
			"同文件头部；宿主经 page 通道注入返回，看板项目记忆归本面，停用即移除目的地（同能力中心）、无宿主备用页",
		],
	},
	{
		kind: "slot",
		domain: "Cordis 设置外壳",
		anchor: [{ pkg: "musepi-settings-shell", path: "index.ts" }, "（`settings.shell`）"],
		declaration: [
			"同文件头部；宿主经 `settingsShell` 通道注入事件流/返回/落点/开会话/实例 pill，无宿主备用壳，分区页仍由 `settings.section` 贡献",
		],
	},
	{
		kind: "slot",
		domain: "Cordis 会话管理",
		anchor: [{ pkg: "musepi-session-manager", path: "index.ts" }, "（`settings.section`，id `sessions`）"],
		declaration: ["同文件头部；接管内置会话设置页，插件缺失或编译失败时宿主回退 `SessionsSection`"],
	},
	{
		kind: "slot",
		domain: "Cordis 连接器设置页",
		anchor: [{ pkg: "musepi-connectors-settings", path: "index.ts" }, "（`settings.section`，id `connectors`）"],
		declaration: [
			"同文件头部；原位接管内置连接器页，停用/编译失败回退 `ConnectorsSection`；页面实现暂由宿主源持有、构建期内联",
		],
	},
	{
		kind: "slot",
		domain: "Cordis 索引库设置页",
		anchor: [{ pkg: "musepi-index-library", path: "index.ts" }, "（`settings.section`，id `indexes`）"],
		declaration: ["同文件头部；原位接管内置索引库页，停用/编译失败回退 `IndexesSection`"],
	},
	{
		kind: "slot",
		domain: "Cordis 记忆设置页",
		anchor: [{ pkg: "musepi-memory", path: "index.ts" }, "（`settings.section`，id `memory`）"],
		declaration: ["同文件头部；接管内置记忆设置页，插件缺失或编译失败时宿主回退 `MemorySection`"],
	},
	{
		kind: "slot",
		domain: "Cordis 会话信息分区",
		anchor: [
			{ pkg: "@musepi/client-session-info", path: "index.ts" },
			"（`chat.session-info.plugins` / `.agents` / `.resources`）",
		],
		declaration: [
			"同文件头部；一个包三个分区组件，各自独立启停；卡片只透传只读读数，子代理分区停用或编译失败时回退内置实现，插件分区无回退（停用/失败即不渲染）",
		],
	},
	{
		kind: "slot",
		domain: "Cordis 会话信息任意分区",
		anchor: [
			{ pkg: "@musepi/client-ui-conversation", path: "src/client/session-info-card.tsx" },
			"（`chat.session-info.<id>` 前缀自动挂载）",
		],
		declaration: ["同文件头部；按前缀渲染所有贡献，《插件》分区走专用席位且无内置回退，插件新增分区无需宿主改动"],
	},
	{
		kind: "slot",
		domain: "Cordis 会话信息子代理分区",
		anchor: [{ pkg: "@musepi/client-session-info", path: "agents/entry.ts" }, "（`chat.session-info.agents`）"],
		declaration: ["同文件头部；宿主只透传只读投影（百分比/阻塞/耗时/成本），组件停用或编译失败时回退内置分区"],
	},
	{
		domain: "Cordis 主题 bundle（滚动条皮肤）",
		anchor: [{ pkg: "@musepi/client-ui-theme", path: "index.ts" }, "（`settings.item.appearance.rail`）"],
		declaration: [
			"同文件头部；皮肤目录 `skins.ts`、配方 CSS `skins.css`、外观分区 `settings.tsx` 全归该 bundle；滚动条本身是原生的（",
			{ pkg: "@musepi/client-core", path: "src/styles/base.css" },
			"），停用/编译失败时外观分区消失，`classic` 配方与原生条仍工作",
		],
	},
	{
		domain: "滚动条皮肤贡献（daemon 主题插件）",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/extensibility/extensions/types.ts" },
			"（`registerScrollbarSkin` / `ctx.skins.register`）",
		],
		declaration: [
			"类型声明 + `docs/extensions-dev.md` §9.2；皮肤经 `extensions.list.scrollbarSkins` 下发，contributed → imported → built-in 按 id 合并",
		],
	},
	{
		kind: "seam",
		domain: "消息飞入曲线与落地特效贡献（daemon 插件）",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/extensibility/plugins/services/motion-service.ts" },
			"（`registerSendFlightCurve` / `registerMotionEffect` / `ctx.motion`）",
		],
		declaration: [
			"声明式数据经 `extensions.list.{sendFlightCurves,motionEffects}` 下发，与 `@musepi/client-motion` 内置目录按 id 合并（contributed → built-in）；参数范围钳制并拦截 `url()`/`image*()`/`expression()`",
		],
	},
	{
		// A destination is DATA, not a rendered position: the row answers "who
		// contributes this capability" (a descriptor the host rail draws), which
		// is what `seam` means here — the `slot` rows are the panes it opens.
		kind: "seam",
		domain: "左侧栏目的地贡献（daemon 插件）",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/extensibility/destinations.ts" },
			"（`ExtensionDestination` / `mergeDestinations`）、",
			{ pkg: "@musepi/pi-coding-agent", path: "src/extensibility/extensions/types.ts" },
			"（`registerDestination` / `ctx.destinations.register`）",
		],
		declaration: [
			"类型与合并是纯函数 `mergeDestinations`；目的地是数据（label/icon/morphIcon/panelId/order）不是渲染代码，宿主 rail 负责三带对齐与悬停预览；经 `extensions.list.destinations` 下发，按 id 合并（后者胜）、`order ?? Number.MAX_SAFE_INTEGER` 决定位置",
		],
	},
	{
		kind: "slot",
		domain: "Cordis 二级左栏面板",
		anchor: [
			{ pkg: "musepi-scheduled-panel", path: "index.ts" },
			"（`sidebar.panel.scheduled`）、",
			{ pkg: "musepi-capability-panel", path: "index.ts" },
			"（`sidebar.panel.capability`）；前缀声明在 ",
			{ pkg: "@musepi/collab-proto", path: "src/extension-slots.ts" },
		],
		declaration: [
			"同文件头部；宿主按 `data-panel` 选面板，插件缺失/编译失败时面板不渲染（目的地页仍有独立门控），无宿主备用面板；`task-nav` 与 `capability-nav` 经宿主模块表共享（页面与面板是独立 React 子树）；悬停预览按 rail 按钮的 `panelId` 派发",
		],
	},
	{
		domain: "第一方子系统插件与 entry 组件",
		anchor: [
			"`packages/coding-agent/src/plugins/*/package.json`、",
			{ pkg: "@musepi/pi-coding-agent", path: "src/daemon/cordis-dynamic-plugins.ts" },
			"（`musepi.host` / `musepi.components` / `CordisDynamicPluginRuntime`）",
		],
		declaration: ["各包入口与运行时文件头部"],
	},
	{
		domain: "记忆后端 provider seam",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/memory-backend/providers.ts" },
			"（`MemoryBackendProvider` / `registerMemoryBackendProvider`）",
		],
		declaration: [
			"同文件头部；插件可替换内置后端或新增 id，`memory.backend` 枚举与设置选项由注册表合并，卸载即恢复。`memory.*` 是核心契约，路由只调用活动后端；`workspaceDir` 可选能力决定 `memory.workspace*` 是否可用",
		],
	},
	{
		domain: "设置描述符注册表（core / provider / extension 组合）",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/config/settings-registry.ts" },
			"（`SettingsRegistry` / `settingsRegistry`）",
		],
		declaration: [
			"同文件头部；核心 schema 在模块尾部登记为 `core`，provider/extension 后续登记，跨来源重复键拒绝、同来源按 owner 计数（多会话挂载同一扩展时先卸载的会话不会摘掉仍在使用的那份）；`getUi` / `getType` / `getDefault` / `getPathsForTab`、daemon `settings.schema` 与 TUI 设置适配器都读这里，插件装卸经 `onDidChange` 失效 TUI 缓存。`registerSetting` 现在把扩展设置登记进同一注册表，`ui.condition` 支持声明式 `{ key, equals / notEquals / in }`，GUI 与 TUI 共用一个求值器。值仍归 `Settings`（`getSettingValue` / `setSettingValue` 兼容 schema 外键），描述符只拥有元数据与默认值；移除描述符不删除已存值。首个迁移项：`musemem.globalScope`、Mnemopi 的 17 行与 Hindsight 的 10 行由各自插件注册（声明式后端条件）；核心保留值与默认值，插件缺席时只隐藏界面、不改变行为",
		],
	},
	{
		domain: "热重载服务（`ctx.hmr`）",
		anchor: [
			{ pkg: "musepi-hmr", path: "index.ts" },
			'（host 插件，`provide: ["hmr"]`）+ `extensibility/plugins/hmr/service.ts`',
		],
		declaration: [
			"同文件头部；服务对象经 `extensibility/plugins/runtime/host-services.ts` 发布，插件与宿主都从注册表读取；daemon 收到批次后失效扩展缓存并广播 `extensions.changed`，TUI 只失效发现缓存",
		],
	},
	{
		domain: "外来格式注册表（`ctx.compat`，Track B 兼容面）",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/extensibility/plugins/services/compat-service.ts" },
			"（`CompatService`；provider 表单见 `plugins/compat/format-providers.ts`）",
		],
		declaration: [
			'同文件头部：`register(provider)` / `describe(id, dir)` / `describeAll(dir)`；进程根上由 `runtime/root-services.ts` 的 `ensureCompatService` 单行按需挂载（读者不因此挂载其它 28 个服务行），root 重置后重建；重复 id 报错不覆盖；Track A 运行时从不读它，会话与 preset 注册表不含此名、挂载门拒绝 `inject: ["compat"]`；内建 provider 为 dsh bundle 与四种包声明（`agent-plugins` / `claude-plugin` / `codex-plugin` / `pi-manifest`）',
		],
	},
	{
		domain: "宿主级（host-half）内置插件",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/extensibility/plugins/runtime/host-runtime.ts" },
			'（`ensureHostPlugins` / `reloadHostPlugins` / `inspectHostPlugins`）、清单 `musepi.scope: "host"`、能力 `host-plugins`',
		],
		declaration: [
			"同文件头部；进程级 cordis 运行时经 `mountPlugin` 装载一次（daemon 开监听前、其它宿主首个会话前），fiber 与服务发布随 `resetHostPlugins` 回收；ensure/reload/reset 共用生命周期队列，服务名冲突拒绝并清理，异步 stop 等待完成，替换失败保留旧实例且不重放 apply，注册恢复失败时请求重启；HMR 批次按包目录内文件/入口/manifest 与有效配置差异选中记录原地替换（失败回滚旧模块；无关配置保存不选中，亦不触发 HMR 重启）；包外宿主模块与 `hmr` 提供者的变更经 `ctx.hmr.requestRestart` 交给宿主决定是否重启，请求去重保留，`acknowledgeRestart` 确认后移除，dispose 清空；宿主包只进 `host-plugins` 能力（标记 `hidden`，不进能力列表 UI），会话发现面 `extension-modules` 不含它们；扩展中心经 `inspectHostPlugins` 读取宿主 fiber 状态；首个消费者为 `plugins/prompt/memory-sharpshooter` 注册后端 provider",
		],
	},
	{
		domain: "第三方 Cordis 插件适配",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/extensibility/plugins/compat/modern-web-guidance-adapter.ts" },
			"（`modern_web_guidance` / 同名虚拟技能）",
		],
		declaration: ["同文件头部；安装缓存适配见 `third-party-cordis.ts`"],
	},
	{
		domain: "外部产品子智能体",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/task/types.ts" },
			"（`task.external-subagent` / `AgentDefinition.external`）、",
			{ pkg: "@musepi/pi-coding-agent", path: "src/task/external-executable-probe.ts" },
			"（`probeExecutable`）",
		],
		declaration: ["同文件 `ExternalSubagentUpdate` 前六字段声明；探针声明见探针文件头部"],
	},
	{
		domain: "连接器目录（catalog / state / runtime projection）",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/daemon/services/connector-catalog-service.ts" },
			"（`connectors.catalog.*` / `connect` / `disconnect` / `setEnabled`）＋ `packages/coding-agent/src/connectors/*`",
		],
		declaration: [
			"同文件头部；MCP provider 见 `discovery/connector-catalog.ts`，agent 工具见 `tools/connector-catalog.ts`，`docs/connectors.md`",
		],
	},
	{
		domain: "应用目录 provider seam",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/tools/computer/app-provider.ts" },
			"（`ApplicationProvider` / `ApplicationProviderRegistry` / `registerApplicationProvider`）",
		],
		declaration: [
			"同文件头部；宿主注册后 worker 经 `provider-call`/`provider-reply` 桥回调，`ComputerSessionSnapshot.applicationProvider` 声明本次运行由谁回答；disposer 释放即回退内置原生/文件系统目录",
		],
	},
	{
		kind: "slot",
		domain: "computer-use provider 槽位",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/tools/computer/provider-slot.ts" },
			"（`ComputerProvider` / `ComputerProviderSlot` / `registerComputerProvider`）",
		],
		declaration: [
			"同文件头部；槽位只锁 provider 名，工具面由 provider 自己注册，disposer 先停止接单再等待其自有工作（owner 释放上限 3s）；`ComputerSessionSnapshot.computerProvider` 记接单中的 provider，空槽或释放中为 `builtin`",
		],
	},
	{
		domain: "Web 搜索 provider 注册表",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/web/search/registry.ts" },
			"（`registerSearchProvider` / `unregisterSearchProvider` / 内置 18 项同表登记）",
		],
		declaration: [
			"同文件头部；候选链为「显式 → 用户 order → 内置顺序 → 注册顺序」，扩展注册随实例生命周期释放；`docs/extensions-dev.md` §8.1",
		],
	},
	{
		domain: "压缩方法 provider seam",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/session/compaction-method-provider.ts" },
			"（`CompactionMethodProvider` / `registerCompactionMethodProvider`）+ 内置五方法 `compaction-builtin-methods.ts`",
		],
		declaration: [
			"同文件头部；`compaction.methodOrder` 的可用性判定与选择项由 provider 回答，`settings.schema` 合并插件贡献的方法（同 `memory.backend` 规则），未注册 id 在配置里被丢弃并回退内置顺序；执行体仍归会话维护（提交、花费记账、上下文重锚不外包）",
		],
	},
	{
		domain: "压缩阈值策略 seam",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/session/compaction-threshold-strategy.ts" },
			"（`CompactionThresholdStrategy` / `registerCompactionThresholdStrategy`），内置「按模型阈值」规则以优先级 0 注册于 `model-compaction-threshold.ts`",
		],
		declaration: [
			"同文件头部；策略按 priority 依次询问，第一个返回结果的生效，内置规则先手，插件策略只看到它未覆盖的模型；策略只能改写阈值字段，开关、方法顺序与保留预算仍归用户配置；`ExtensionAPI.registerCompactionThresholdStrategy` 经 `registerEffect` 随实例释放",
		],
	},
	{
		domain: "压缩档位插件（阈值策略的首个消费者）",
		anchor: [{ pkg: "musepi-compaction-tiers", path: "index.ts" }, "（`compactionTiers.premiumCap`）"],
		declaration: [
			"同文件头部；对 `cost.longContext` 有档位的模型把触发点压到 `Config.capPercent`（默认 70），其余模型原样交回配置；内置按模型规则先手，显式条目仍胜出",
		],
	},
	{
		domain: "会话终端服务（`sessionTerminals`）",
		anchor: [
			{ pkg: "musepi-terminal", path: "session-terminals.ts" },
			"（host 插件组件，`SessionTerminalsPlugin`；核心在 `daemon/session-terminals.ts`）",
		],
		declaration: [
			"同文件头部；核心会话终端记录/屏幕渲染/接管与交还状态机单实例，daemon 的 `terminal.*` RPC 与 agent 的 `terminal_*` 工具共用；launcher 经 `terminal:deps` 读 daemon 设置与 prepare，包外回退见 `daemon/services/terminal-service.ts` 头部",
		],
	},
	{
		domain: "DeepSeek 会话导入服务（`deepseekChatImport`）",
		anchor: [
			{ pkg: "musepi-deepseek-chat-import", path: "index.ts" },
			"（host 插件，`DeepseekChatImportPlugin`；核心在 `daemon/services/deepseek-chat-import-service.ts`）",
		],
		declaration: [
			"同文件头部；官网导出 ZIP 经流式解压、账号经请求-轮询-下载状态机取导出，写会话归核心；账号令牌只从进程环境读；插件缺席时 daemon 注册同型核心作回退",
		],
	},
	{
		domain: "远程设备目录服务（`collabDevices`）",
		anchor: [
			{ pkg: "musepi-collab-devices", path: "index.ts" },
			"（host 插件，`CollabDevicesPlugin`；目录本体在 `collab/device-directory.ts`）",
		],
		declaration: [
			"同文件头部；collab peer 的 hello 设备声明在此绑定/合并/吊销，daemon 的 `remote-access.devices` / `remote-access.revokeDevice` 路由读它；内存态，daemon 重启遗忘（含吊销）；插件缺席时 daemon 自有目录回退",
		],
	},
	{
		kind: "slot",
		domain: "DeepSeek 导入区块（`import.deepseek`，single）",
		anchor: [{ pkg: "musepi-ui-deepseek-import", path: "index.ts" }, "（`page.tsx` 为区块实现）"],
		declaration: [
			"同文件头部；导入对话框顶部的 DeepSeek 官网会话区块（ZIP 上传 / 账号导入），独占该席位；宿主不保留内建副本，停用/编译失败时区块消失",
		],
	},
	{
		kind: "slot",
		domain: "远程设备列表（`remoteAccess.devices`，single）",
		anchor: [{ pkg: "musepi-ui-collab-devices", path: "index.ts" }, "（`page.tsx` 为列表实现）"],
		declaration: [
			"同文件头部；远程访问对话框内的已连接设备列表与按设备吊销，独占该席位；宿主不保留内建副本，停用/编译失败时列表消失",
		],
	},
	{
		domain: "项目级配置与 Token 预算服务（`projectConfig`）",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/daemon/services/project-config-service.ts" },
			"（`ProjectConfigService`；预算引擎在 `src/extensibility/token-budget.ts`）",
		],
		declaration: [
			"同文件头部；权威写盘在 `<config>/projects/<id>.json`（原子重命名），只读兼容 `.musepi/plugin-overrides.json`，优先级 `builtin < global < repo < local`；变更失效缓存、广播 `extensions.changed` 并原地热刷新对应项目活跃会话的系统提示词",
		],
	},
	{
		domain: "客户端只读自省工具（`client_introspect`）",
		anchor: [
			{ pkg: "@musepi/pi-coding-agent", path: "src/tools/client-introspect.ts" },
			"（`ClientIntrospectTool` / `CLIENT_DEEP_LINK_SPECS`）",
		],
		declaration: [
			"同文件头部；只读投影扩展元数据、Token 预算、项目列表与规范化 `app://` 路由，绝不暴露规则/技能正文或密钥；写操作经 HITL `app://` 深链交还用户在 UI 确认",
		],
	},
	{
		domain: "客户端受控深链注册表（`app://` / `file://`）",
		anchor: [
			{ pkg: "@musepi/client-core", path: "src/lib/deep-link/registry.ts" },
			"（`deepLinkRegistry` / `subscribeDeepLink` / `dispatchDeepLink`）",
		],
		declaration: [
			"同文件头部；严格白名单校验 `app://` 与 `file://` URI（禁止外部协议与 XSS），供聊天气泡胶囊、`<action-card>` 与 `<plugin-card>` 统一分发至桌面壳导航、能力中心聚焦与面板展开",
		],
	},
	{
		kind: "slot",
		domain: "Cordis 项目设置页（`settings.section`，id `project`）",
		anchor: [{ pkg: "musepi-ui-settings-project", path: "index.ts" }, "（`page.tsx` 为设置页实现）"],
		declaration: [
			"同文件头部；多工作区目录、分层扩展覆写开关（继承/启用/禁用）、确定性 Token 预算仪表盘与超限一键禁用治理；停用时槽位与「项目」导航项随之消失",
		],
	},
];
