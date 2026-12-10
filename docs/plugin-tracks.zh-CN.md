# musePi 两套插件轨道：边界、命名与现状

[English](plugin-tracks.md) | 中文

> 这份文档是插件体系的**命名与归属权威**。新增文件、改名、写注释前先查这里。
> 状态：2026-10-19 首版（cordis 对齐改造第一批后）；2026-11-11 宿主级插件迁到进程级 cordis 运行时。

---

## 1. 为什么有两套

musePi 同时服务两类插件作者，两类的诉求不同：

| | **Track A — plugin（插件）** | **Track B — extension（扩展）** |
|---|---|---|
| 写给谁 | musePi 自己的插件生态 | 外来包：Agent Plugins 标准、Pi / omp / Claude Code / Codex 格式、Pi / omp 的 JavaScript 扩展（下方三条路径） |
| 运行时 | cordis（`@deepseek-ai/cordis`）；入口拿到真 `Context` | `ExtensionRunner` + `pi` 兼容适配器，挂在各自的 Cordis fiber 上 |
| 入口形态 | `name` / `inject` / `Config` / `apply(ctx, config)` | `export default function (pi)` |
| 代码归属 | `src/extensibility/plugins/` + `src/daemon/cordis-dynamic-plugins.ts` | `src/extensibility/extensions/` |
| 与上游关系 | musePi 自有，对齐 dsh 的 cordis 插件系统 | **与 omp 源码保持同源**，改动需能上游合并 |
| 状态存放 | fiber 上（效果账本回收） | 模块级（历史如此） |
| HMR | fiber dispose + 重新 apply | `runner.reloadExtension()` 整入口重载 |

**一句话**：比 omp 多一套 cordis 插件系统，比 dsh 多一套其他 agent 扩展的前向兼容。

**兼容比 Track B 更宽，而且其中一条是标准。** 外来包经三条路径进入 MusePi：

1. **Agent Plugins 1.0.0**（`https://agent-plugins.org`）：可移植的 `plugin.json` + `skills/` + `mcp.json` 包，带 `${PLUGIN_ROOT}` / `${PLUGIN_DATA}` 展开与包根约束，由 `discovery/agent-plugins.ts`（优先级 75）读取，走与 Track A 同一张能力注册表。这是标准路线；它定义的是可移植组件（技能、MCP 服务器），不是插件运行时 API。
2. **厂商格式**：Claude Code 的 `.claude-plugin/plugin.json`（skills、commands、hooks、MCP、custom tools；其扩展入口不加载）、Codex 的 `.codex-plugin/plugin.json`（展示字段、skills、图标；不执行任何内容）、以及 omp/pi 的包清单。
3. **Pi / omp 的 JavaScript 扩展**（`export default function (pi)`）：`pi` 适配器，即 Track B，也是唯一会产生 `extension-module` 入口的路径。

所以 Claude Code / Codex 是发现与文件格式级支持，不会产生 `extension-module` 入口。

**边界是单向的。** Track A 的运行时——挂载管线、服务行、preset 组合——从不读 `compat`；它的依赖只有自己注入的 Cordis 服务。`compat` 属于 Track B：它是外来声明的宿主注册表（dsh bundle，加上 Agent Plugins / Claude / Codex / pi-omp 包格式），只有宿主诊断（安装报告、profile 的 bundle 清单）读它。需要外来格式答案的 Track A 插件改为问宿主；会话与 preset 注册表拒绝 `inject: ["compat"]`，一致性检查也会让导入该防线或读取 `ctx.compat` 的内置 Track A 插件失败。

**创造模式只面向 Track A**：creator 预设激活的是只读 Cordis 检查环（`cordis_inspect`，外加清单与 `plugin_manager`），模型交付具名导出的 Track A 插件包，经 `install_bundle` 安装；agent 预设是同一类声明行，经 `save_preset` / `validate_preset` 写入与自检。Track B 的会话加载器（`extension_load` / `reload` / `status` / `validate` / `rollback`）是**兼容面**，不属于创造工具集、默认不激活，只在用户明确处理旧扩展时通过扩展管理面（TUI 面板 / GUI 扩展页）显式启用；`/extensions` 只是 TUI 面入口。模型不应把 Track B 入口当成新插件的写法。

**`plugin_manager` 的管理面横跨两轨**：两条轨道分别把启停记在不同的存储里——cordis 行记在 profile 的 bundle 选择与 patch，扩展包记在 `musepi-plugins.lock.json`。只读其中一份的清单会让另一轨的包「装了、在跑、却查不到」，所以 `list_plugins` 是两者的并集，每行带 `track`（`cordis` / `extension`）；`set_plugin` 按 `track` 回到各自的写入路径（`bundles.rows.setEnabled` / `plugins.setEnabled`），不会把 profile patch 写进一个包根本不读的存储。同名包在两边都出现时只列一行，取组合行——bundle 选择是更窄的事实，且只有组合行能表达 `conditional`。

**标准 work 面**（便于逐项审阅）：`work` 不叠加预设提示词、不声明 preset 行；能力由三部分组成——`system-prompt.md` 的基础提示词、`STANDARD_TOP_LEVEL_TOOL_NAMES` 显式声明的顶层工具（read/write/bash/edit/glob/grep/computer/eval/task/hub/learn/manage_skill/todo/ask/web_search，与 essentials + `XDEV_KEEP_TOP_LEVEL` 由漂移测试锁定）、以及其余工具经 `xd://` 目录按需发现。能力包（文件工具、委派、LSP、压缩等）由环境自动发现供给，不在 preset 行里重复声明；预设若需要不同工具面，自己声明 `topLevelTools`，不与标准列表合并。创建类工具（Cordis、清单、插件管理、Track B）默认不进入这个面。按工具卡片席位是 `tool.call.toolview.<wire tool name>`，由 `registerToolView` 贡献、客户端 keyed 注册表挂载。

**工具所有权**：每个内建工具在 `tools/tool-ownership.ts` 里可以有一个拥有者组件（`TOOL_OWNERS`），工具可用性跟随该组件的 fiber——卸载或 deny 那个组件，工具就离开工具表；没有拥有者的工具保持隐式可用，从未装载过的域也不会让工具消失。`registerToolOwner(name, owner)` 是运行时声明缝（返回 disposer 恢复上一个拥有者），包可以在 `apply` 里认领自己贡献的工具。

**工具实现提供**：`registerToolProvider(name, factory)` 让能力包提供内建工具的**实现**，核心工厂表退为默认与兜底——没装载任何包的会话（CLI、隔离 worker）行为不变。全部 32 个内建工具现在都有归属包：`file-tools`（read/write/search/index）、`memory-tools`、`tools-exec`（bash/eval）、`tools-delegation`（task/hub）、`tools-web`（web_search）、`tools-session`（ask/todo/notify/knowledge）、`tools-skill`、`tools-image`、`tools-github`、`tools-security`、`tools-checkpoint`（checkpoint/rewind）、`tools-secrets`（request/list）、`tools-debug`、`tools-connectors`，以及既有的 `browser`/`computer`/`lsp`。这就是 dsh「每个工具一个 plugin 行」在 MusePi 的落地形态：拥有者决定工具**能不能存在**，提供者决定**跑什么**。

**与 dsh `standard` 的对照**：dsh 有而 MusePi 已对齐的——`tool-bash`、`tool-fs`、`tool-fs-search`、`tool-todo`、`tool-ask-user`、`tool-web`、`tool-skill`、`tool-goal`、`tool-jobs`、`tool-schedule`、`tool-subagent`、`tool-cordis`、`tool-present`、`tool-workflow`、`tool-plugin-manager`/`tool-plugin-market`（MusePi 的 `plugin_manager` / `plugin_market`）。dsh 没有而 MusePi 有的——`notify_user`（进展更新）、`knowledge`（项目知识库）、`checkpoint`/`rewind`（会话检查点）、`security_scan`、`connector_catalog`、`request_secret`/`list_secrets`（密钥）、`inspect_image`、`computer`（桌面控制）、`browser`（受管浏览器）、`memory_*`（记忆后端与工具）。部分对齐——`tool-office`：`office_render` 通过 Office kit 返回页面图片（表格选区写成工作簿打印区域，仅 `.xlsx`）、`office_convert` 增加二进制目标、`office_recalculate` 已补齐；三个工具都由 Office 技能激活后准入，没有转换/重算引擎时按 `unavailable` 失败而不是替换转换器。文本目标（txt/md/csv）仍由进程内 OOXML 读取实现，是 MusePi 的超集。

**Track A 类型名是 `PluginAPI`，它就是 Cordis `Context`**：第一方插件声明 `apply(ctx: PluginAPI, config)`，拿到的是真 context——`ctx.*` 服务命名空间，以及 Cordis 自己的 `effect` / `on` / `logger`。配置是第二个参数，不是 `ctx.config`；没有 `ctx.state`（一个 fiber 一个实例，状态收敛到闭包）。别名只是因为本地多处占用了“Context”这个名字。`ExtensionAPI` 是 Track B 兼容面：适配器多出**转发到同一批服务**的平铺 `pi.register*` 别名、`sendMessage`/`exec`/`getActiveTools` 这类会话动作与上游扩展声明的 UI setter——只有维持旧 `export default (pi)` 外来扩展工作的包才走它。

**Track B 只服务外来扩展。** 它保留上游 Pi/omp 扩展真正会调用的面（`pi.on`、`pi.registerTool`、`pi.registerCommand`、`pi.exec`、UI setter 等）。MusePi 没有自己的旧扩展：第一方与第三方插件一律是 Track A 的 Cordis 插件；旧 façade 里只属于 MusePi 的动词（`pi.registerSubagent`、`pi.unregisterSubagent`、`pi.session`、`pi.cordis`）是**删除**而不是别名。面向模型的提示词与本文档只写服务，所以插件编写只有一种拼写。

两个上游读取是**组合**出来的，不在 façade 上另存一份：`pi.getSettings()` 返回 runner 的合并设置快照（副本，只含已写入的值，schema 默认值属于类型化读取面），`pi.getMcpServers()` 读出 `pi.registerMcpServer` / `ctx.registerMcpServer` 写入的同一份 runner 注册表里的扩展自有服务器。归属按调用点定：façade 能说出自己的扩展，共享的 handler 上下文为整个会话共用一个对象，因此省去 `extensionPath` 而不是猜一个。

不叫 `Context` 的原因：该名字已被 `@deepseek-ai/cordis` 的 `Context`（本宿主挂载 fiber 用的真实 Cordis 上下文）与 `@musepi/pi-ai` 的 `Context`（LLM 请求的消息列表）占用，另有多处本地类型同名，插件别名无法在不遮蔽它们的前提下使用。

**拥有者必须声明式**：`TOOL_OWNERS` 是唯一事实源，不能靠运行时 `registerToolOwner` 认领——组件禁用时 disposer 会撤掉运行时注册，工具就退回「无拥有者即允许」而仍然出现。`registerToolOwner` 只用于运行时**改写**已声明的拥有者（如把某个工具临时归到另一个组件），不作为首次声明手段。

**注册即所有权**：两条轨道各有一个判定，不共用答案——`pluginOwnsTool(session, name)` 只在 **Track A 插件**（`ctx.tools.register`）注册该名时为真，`extensionOwnsTool(session, name)` 只在 **Track B 旧扩展**注册时为真。`Extension.track` 是这条区分的依据（两条轨道各自的构造器打标），runner 用 `getExtensionForTool(name)` 反查。工具类的 `createIf` 仍用 `extensionOwnsTool` 判定「已被注册，核心工厂不再造第二份」。

**分层注册表**：解析顺序是 session 层（两条轨道的注册）→ plugin 层（`registerToolProvider`，按插件代际 scope 注册，首个注册成为进程级默认）→ core（`BUILTIN_TOOLS` 工厂表）。近层遮蔽远层；同一个挂载入口再次挂载会加入现有注册（按挂载计数，最后一个挂载释放时名字才离开），不同入口声称同一个名字仍然报错——这与 dsh「同层重复是组合错误，per-agent 变体走该 agent 的 scope」一致（`pluginProvidesTool` 用于判断 plugin 层是否已提供），disposer 只释放自己那一份挂载。`toolLayerOf` 报告某个名字由哪一层回答。

Track A 入口必须使用**具名导出**：`export const name`、`export const inject`、可选的 `export const provide` / `export const Config`、`export function apply(ctx, config)`。不要写 `export default apply` 或 `export default { ... }`：前者会被宿主解析成 legacy bare factory，`name` / `inject` / `provide` 全部失效；后者不是 dsh 的入口约定。MusePi 的 loader 仍兼容旧写法，但新插件一律用具名导出。
Track A 的 `apply` 拿到真 Cordis `Context`：能力就是它上面的服务（`ctx.tools`、`ctx.commands`、`ctx.settings`、`ctx.systemPrompt`、`ctx.slots`、`ctx.rpc`、`ctx.memory`、`ctx.hmr` 等）。插件里没有 `pi` 对象，也没有平铺 `pi.register*`；那层只存在于 foreign 扩展的兼容底座。一个服务就是一行插件：`inject` 只声明该入口真正读取的名字，没有「默认全量注入」——未声明的读取会在 `apply` 处失败（`cannot get property "tools" without inject`），声明了但无人提供的名字会被挂载门禁带原因拒绝。只有 Track B 的 legacy 入口注入全量，因为适配器是替外来扩展声明的。

**Track B 的兼容报告**由宿主专用服务 `ctx.compat` 提供（`plugins/services/compat-service.ts`），它是外来格式检测器的注册表；Track A 从不读它（§1 的单向边界，由一致性检查守护）。每种格式就是一个 provider——一个 `id` 加一个只读的 `describe(dir)`，宿主读取方（安装能力报告、profile 的 bundle 清单）只问注册表，从不直接 import 检测器。没有 provider 的格式回答 `undefined`，调用方早已把它读作「不是这种格式」；没有兜底路径，也没有第二份实现。今天的 provider 是 dsh bundle 检测器，加上安装报告读取的四种包声明（`agent-plugins`、`claude-plugin`、`codex-plugin`、`pi-manifest`），由进程根的单一根服务挂载所有者注册。`compat` 与其他服务一样是根服务行，但不在 `PLUGIN_SERVICE_NAMES` 里，且只有宿主作用域注册表点名它，所以会话与 preset 插件注入不到它，挂载门会拒绝；宿主作用域插件则可以往同一张注册表登记另一种格式——读另一个包声明了什么始终是宿主的问题，将来某种格式有了自己的宿主插件时也不用改调用点。

这套入口形状由测试守护：`packages/coding-agent/test/first-party-plugin-conformance.test.ts` 与 `apps/desktop/test/plugin-conformance.test.ts` 校验每个插件包都有 `name` / `inject` / `apply`、没有 default 导出、不使用平铺 `pi.register*`，且清单里的入口文件真实存在；第一方的一致性检查还会让依赖 Track B `compat` 防线的插件失败。

内置命令名（如 `/memory`）默认是保留名：第三方插件注册同名命令会被跳过并告警。宿主内置目录（`bundled-plugins/`、`desktop-plugins/`，以及仓库内的 `packages/*/src/plugins/`）中的插件可以接管保留名——内建实现退化为插件缺席时的回退，命令补全与分发优先使用插件实现。

插件清单可以声明 `musepi.scope: "host"`：这类包由**进程级 cordis 宿主运行时**（`extensibility/plugins/runtime/host-runtime.ts`）在宿主启动时经 `mountPlugin` 装载一次——daemon 在开监听前、其它宿主在首个会话之前。每个插件一条 fiber，`provide` 声明的对象发布到宿主服务注册表，卸载时 fiber 与 memory backend provider 等进程级注册一起回收。宿主包自己的入口/包内依赖/manifest 变化会在进程内替换（注销服务 → 拆 fiber → 重新 import + apply，失败回滚旧模块）；**包目录是归属边界**：包外的宿主模块不在热监视范围内，变更需要重启宿主；这类请求经 `ctx.hmr.requestRestart`（dsh `loader.exit()` 的对位）交给宿主，由宿主决定是否重启。提供 `hmr` 的包本身也不自我替换，因为 watcher 的订阅者不属于该 fiber，替换会静默断开它们，同样走重启请求。它适合注册进程级事实——记忆后端 provider、服务——因为 `memory.status` 这类 RPC 在没有会话时也要解析后端。宿主包只出现在 `host-plugins` 能力里，**不出现在 `extension-modules` 能力**，因此会话发现拿不到它们、不会重复执行入口；扩展中心经 `host-plugins` 列出这两类生命周期。普通插件（默认 `session`）仍按会话装载；`discoverBundledPluginPaths({ scope })` 的三个作用域（`session` / `host` / `all`）分别服务会话装载、宿主运行时与清单查询。其它宿主（TUI / ACP / SDK / print）在 `createAgentSession` 里同一处调用 `ensureHostHalfPluginsLoaded`，所以所有宿主在同一时机看到同一批进程级注册；每个进程只装载一次。

RPC 与设置不走接管：`memory.*` 这类方法是核心契约，路由只调用活动后端的成员，替换实现走 `ctx.memory.registerBackendProvider`；设置键的所有者是读取它的包，核心记忆运行时读取 `memory.*`，因此这些键固定在核心 schema，`ctx.settings.register` 只追加扩展自己命名空间内的键，与核心键同名时在 `settings.schema` 合并阶段被忽略。这与 dsh 一致：Remote 方法由服务包拥有、插件通过 adapter 替换实现；每个包导出自己的 `Config`，不存在跨包替换同一键。

---

## 2. 命名规则（本次改造的重点）

混乱的根源是**文件名叫 extensions，干的是 plugins 的活**。规则：

### 2.1 目录即轨道

```
src/extensibility/
├── plugins/          ← Track A。cordis 插件系统的一切
│   ├── api.ts                  PluginAPI 类型归属（Omit 掉 config）
│   ├── runtime/                cordis-entry / mount / declared-config / session-loader / host-runtime
│   ├── dsh-*.ts               dsh 装配面解析（bundle/patch/layers）
│   ├── loader.ts              清单发现（读 lockfile、找入口路径）
│   ├── manager.ts             安装/卸载
│   ├── marketplace/           插件市场
│   └── legacy-pi-compat.ts    模块装载机制（两条轨道共用）
├── plugin-runtime/   ← 两条轨道共用的机制
│   └── plugin-api.ts          PluginRuntime + createPluginAPI + fiber 工厂
└── extensions/       ← Track B。与 omp 同源，勿改语义
    ├── loader.ts              import + bind（Track B 自己的）
    ├── runner.ts              ExtensionRunner（会话编排；Track A 重载走自己的 mount）
    └── types.ts               ExtensionAPI / Extension 形状（PluginAPI 兼容再导出）
```

### 2.2 文件名必须说实话

| 实际归属 | 命名 |
|---|---|
| Track A（cordis 插件） | `*plugin*` / `cordis-*` |
| Track B（legacy 扩展） | `*extension*` |
| 两条轨道共用的**机制** | 按机制本身命名，不带轨道前缀 |

`daemon/` 下已按此改名：

| 旧名 | 新名 | 原因 |
|---|---|---|
| `cordis-dynamic-extensions.ts` | `cordis-dynamic-plugins.ts` | 它是 cordis **插件**装载运行时 |
| `extension-runtime-tools.ts` | `plugin-runtime-tools.ts` | 它给 **插件**管理面供工具 |
| `extension-sandbox.ts` | `plugin-sandbox.ts` | node:vm 沙箱承载插件 host 半体（cordis-host-runner 落地） |
| `test/daemon/extension-runtime-load-fiber.test.ts` | `test/daemon/plugin-runtime-load-fiber.test.ts` | 测的是插件 fiber 装载 |

`daemon/` 下**仍叫** `extension-*` 的，是逐个头文件核实后确认归 Track B 或两条轨道共用：

| 文件 | 归属 | 依据 |
|---|---|---|
| `extension-service.ts` | 共用管理面 | 扩展中心统一数据源，两条轨道都列 |
| `extension-artifact-compiler.ts` | 共用 | `ext.call` 两条轨道都走（RPC 派发器在此） |
| `extension-lifecycle-tools.ts` | **Track B** | 操作会话的 `ExtensionRunner`（`extension_load`/`reload` 工具集） |
| `extension-watch-roots.ts` | 共用 | 头部注释「扩展 / 插件热重载的监视根」，两条轨道都盯 |

### 2.3 类名同步

`CordisDynamicExtensionRuntime` → `CordisDynamicPluginRuntime`；
`DynamicExtensionRecord/Handle/Inspection` → `DynamicPlugin*`；
`#getDynamicExtensions()` → `#getDynamicPlugins()`；
组 fiber 名 `musepi-dynamic-extensions` → `musepi-dynamic-plugins`。

**例外**：`DynamicExtensionLoadError` / `DynamicExtensionLoadErrorCode` 保留原名——
它们定义在 `extensions/dynamic-extension-error.ts`，是两条轨道共用的结构化错误词汇，
且 Track B 的 loader 直接 import 它。改它会让 Track B 产生无意义 diff。

---

## 3. HMR（一条变更判定，三个重载动作）

```
文件变更 → chokidar watcher（500ms 防抖 + 120ms settle）
  ├─ Track A  user 插件 host-level reconcile → ProfileModuleGraph.plan()
  │             → accepted/declined 沿 importer 反向传播
  │             → #reloadRecords()：预导入受影响组合行
  │                 → 逆序 dispose 旧 fiber，再按行重新 apply
  │                 → 任一 apply 失败则恢复整批旧实例
  ├─ Track A  宿主插件 runtime → reloadHostPlugins(paths)
  │             → 包目录内任意文件 / 入口 / manifest 命中 → 注销服务、
  │               拆 fiber、注销 provider，再 fresh import + apply
  │             → 失败用保留的旧模块重新挂载（进程级注册不丢）
  │             → 包外宿主模块：不热替换，经 ctx.hmr.requestRestart
  │               把重启请求交给宿主
  │             → 提供 hmr 的包：不自我替换，同样请求宿主重启
  └─ Track B  每个活跃会话 → agent-session
                → runner.reloadExtension(path)      ← 同样 fresh: true
```

### 变更判定的唯一实现：`PluginGraphIdentities`

两条轨道都用它决定「哪些源码发生变化」，规则集中在
`extensibility/plugins/hmr/plugin-graph-identities.ts`：

- **记录的是整张源码图**（入口 + 它 import 到的每个模块），不是入口一个文件。
  改子模块必须能重载插件——`quota.ts` 改了而入口没改，仍是这个插件的改动。
- **身份 = `inode:size:mtime`**。同尺寸改写靠 inode 抓（编辑器落盘常是写临时
  文件再 rename）；`ctime` 刻意不计入——包管理器装包会建硬链接，ctime 变而内容
  不变，计进去等于每次安装都让所有插件看起来改了。
- **2000ms 时间戳容差**（FAT 只存 2 秒精度）；观测时钟取自标记文件而非
  `Date.now()`（系统钟与文件钟可能差一个 tick）。
- **依赖排除按插件根目录判定，不按路径文本**：安装态插件自己就住在
  `node_modules/` 下，"路径含 node_modules 就排除"会把每个已安装插件的全部源文件
  排除掉、记录变成空集——症状是「改了没反应」，而不是报错。

**图从哪来**：`legacy-pi-compat.ts` 的 `collectExtensionModules` 走图，
`extensionGraphFiles(entry)` 与 `extensionProfileGraph(entry)` 把同一次 walk 的结果
交给记录方，避免二次遍历与两处对「图是什么」的判断分叉。Track A 的 `mount.ts`
必须**静态** import 该模块：动态 import 曾解析到第二个实例，loader 写一份、
runtime 读另一份，记录永远是空。

### watcher 用 chokidar，不用 `fs.watch({ recursive: true })`

Windows 下 `fs.watch` 的 recursive 形式对**嵌套较深的文件**不投递事件：实测从
另一个进程写 `plugins/node_modules/<pkg>/src/helper.ts` 得到 **0 个事件**，同样
的写入经 chokidar 立即触发。插件包正是这个形状，用 recursive 会「监视了每个已
安装插件，却永远收不到它们任何模块的改动」。

**模块身份**：首次装载走**不带查询串**的 import，取进程内同一实例——
`ext.call`（面板）与活跃会话因此看到同一份插件状态。reload 时才附加
`?mtime=` 重新求值（Bun 无法只失效单个模块，见 `plugins/legacy-pi-compat.ts` 文档）。

**Track A 的组合级传播与事务**：`ProfileModuleGraph` 合并当前在役组合行的
源码图。变更进入 accepted 集合并沿 importer 反向传播；未接受的模块进入 declined。
共享依赖会影响所有引用它的组合行。生产链保留每行的 `rowId`、`config` 和附加
`inject`，所以同一 entry 的多个组合行仍拥有独立配置和运行记录。宿主模块与裸包
位于 externals；它们的变更只记录 pending 并要求重启宿主，不触发模块替换。

重载先导入全部替代入口和组件，再销毁旧 fiber。任何导入或 apply 失败都会使用
保留的旧模块命名空间恢复整批实例；只有全部成功后才刷新图源快照。

---

## 4. 当前进度（2026-10-19）

### 已完成

- [x] `cordis-dynamic-extensions.ts` → `cordis-dynamic-plugins.ts`
- [x] `extension-runtime-tools.ts` → `plugin-runtime-tools.ts`
- [x] `extension-sandbox.ts` → `plugin-sandbox.ts`
- [x] Track A 自建装载管线 `plugins/mount.ts`（不再走 Track B 的 `importAndBindExtension`）
- [x] 入口三件套 `plugins/cordis-entry.ts`（`name` / `inject` / `provide` / `Config` / `apply`）
- [x] `inject` 依赖门：声明了宿主不提供的服务 → 拒绝挂载，不半残；消息点名提供者
- [x] `Config` 装载前钳制，`apply(ctx, config)` 第二参传入
- [x] `fresh` 双语义：首次共享实例，reload 重新求值
- [x] `session_start` 事件派发（此前类型存在但从未派发，失败完全静默）
- [x] 组件子 fiber 也走 Track A 管线
- [x] **`effect` / `state` 原语**：`pi.effect(cleanup)` 回收任意副作用；
      `pi.state` 是 fiber 作用域存储，随卸载清空（16 条测试）
- [x] **插件间依赖全解析**：`provide` 发布服务对象、`inject` 检查、
      `pi.service(name)` 取用、提供者卸载即摘除（17 条测试）
- [x] **`musepi-auth-hub` 迁移到 cordis 三件套**，并发布 `auth-hub.pool` /
      `auth-hub.checkin` 两个只读服务对象（5 条发布契约测试）
- [x] 修 `ProviderConfig` 缺 `label` / `resolveApiKey`：这两个字段此前只在宿主内部
      类型上，插件侧拿不到，导致渠道标签在 provider 层丢失
- [x] **宿主级内置插件迁到进程级 cordis 运行时**（`runtime/host-runtime.ts`）：
      `musepi-hmr` / `musepi-memory-sharpshooter` 每进程只 `apply` 一次；
      宿主包从 `extension-modules` 能力移到 `host-plugins`，会话发现不再拿到它们，
      202a5cdb6 的 `hostScope` 跳过标记随之下线；HMR 批次按源码图原地替换宿主包
      （失败回滚旧模块），`hmr` 提供者与宿主静态模块只记「需要重启」

### 未完成（已知债，不阻塞）

- [x] `plugins/` 内 `dsh-*` 系列与 cordis 机制系列的边界文档 →
      `extensibility/plugins/README.md`（分组规则 + `dsh/` 命名说明，中英双语）
- [x] Track B 为何没有 `effect` / `state` → `extensions-dev.md` §18：
      两者都需要 fiber 才能成立，legacy 侧没有可挂的生命周期对象，
      发一个不会触发回收的 `effect` 就是静默泄漏
- [x] `daemon/` 下剩余 `extension-*` 的逐一定性，已写进各文件头部：
      `extension-lifecycle-tools.ts` 是 Track B（会话级 extension_* 工具集）；
      `extension-service.ts` / `-artifact-compiler.ts` / `-watch-roots.ts`
      是两轨共用（管理面与 RPC 入口 / 槽位编译与 load-once 缓存 / 监视根）。
      文件名里的 `extension-` 是历史命名，不代表只服务 legacy 一侧
- [ ] `provide` 的真实消费者：机制已通且有测试覆盖，但除 auth-hub 自己外还没有
      第二个插件实际 `inject` 它——属于「未被真实使用验证」而非「未实现」

---

### 原生 cordis 迁移状态（2026-12-10）

- **Track A 已原生**：70 个内置包全部是命名入口（`name` / `inject` / `apply(ctx)` 或 `class extends Service`）；插件装载只发真 `Context`，foreign `export default (pi)` 直接 `entry-shape` 拒绝；一致性测试逐包禁止平铺别名与 `ctx.state`。
- **façade 只在兼容底座**：`extension-module`（Pi / omp 的 JavaScript 扩展，`export default function (pi)`）由 `extensions/loader.ts` 在 fiber 内用 `pi` 适配器装载；插件管道不再构造它。Claude Code / Codex 不会产生这种入口：它们的插件、hooks、skills、commands 与 settings 由独立 provider 按文件读取。适配器的命名空间就是该 fiber 上读出的服务：每个平铺别名都转发给服务，所以同一条缝没有第二份方法体。调用方归属由 Cordis 自己完成——服务实例是绑定到读取它的 fiber 的代理，服务里的 `this.ctx` 就是调用方插件的上下文（dsh 依赖的也是这条规则）。
- **兼容底座里已原生落地的部分**：`provide` 返回 map 的桥已删除——宿主作用域插件的 `provide` 落在进程唯一的根上，消费者从根作用域继承，不再有跨树复制。少数仅属于适配器的成员仍没有服务可转发（`on`、`get`、`exec`、`setLabel`）。MusePi 专属的 `config`、`credentials`、`promptHost`、`effect`、`service`、`state` 已删除：没有旧 MusePi 扩展调用它们，且每一项都只是在重复一个服务或 Context 本身。Track A 没有待办形态。
- **拓扑现在与 dsh 一致**：dsh 每个组合只启一个 Cordis 应用（`packages/boot/app-boot/src/index.ts`），按 Agent 用 scope 隔离（`createScope` / `bindScopeParent`），所以 `provide` 与 `inject` 在同一棵树相遇。MusePi 现在同样只有一棵树：进程根（`runtime/host-root.ts`）承载全部服务行与宿主作用域的 `provide`，每个会话是子作用域，发布的对象靠继承而不是经注册表复制到会话。过去分离根天然给出的隔离——一个会话的监听不会听见另一个会话的事件——现在由派发过滤承担（`RUNTIME_SCOPE_TAG` 加 session carrier）：每次派发都带着来源 runtime，监听门只统计匹配的那些。`runtime/host-services.ts` 只是根上的 `provide`/`get` 门面，不是第二张表。

---

## 5. 新增文件前的检查单

1. 这个文件服务哪条轨道？→ 目录放对
2. 文件名是否会让下一个人找错轨道？→ 名字说实话
3. 如果是共用机制 → 放 `plugins/legacy-pi-compat.ts` 这类共享位置，注释说明两轨共用

---

## 6. 本次改造的验证基线

```
cordis-dynamic-plugins.test.ts      16 pass   装载/账本/reconcile/检视
cordis-primitives.test.ts           16 pass   effect 回收 + state 作用域
cordis-service-deps.test.ts         11 pass   provide/inject 解析
cordis-service-delivery.test.ts      6 pass   服务交付（provider 卸载即摘除）
extension-module-identity.test.ts    4 pass   模块身份双语义
session-start-dispatch.test.ts       4 pass   session_start 派发契约
agent-session-extension-hmr.test.ts  3 pass   Track B HMR
plugin-runtime-load-fiber.test.ts    3 pass   宿主级 fiber 装载接线
────────────────────────────────────────────
合计                                 63 pass / 0 fail
```

插件侧（musepi-auth-hub）：**194 pass / 0 fail**，含 5 条服务发布契约——
`provide` 声明的每个名字都必须是 `apply` 返回值里的键（对不上是静默失败：
依赖检查通过、`pi.service(name)` 却拿到 `undefined`）。

实机（daemon 8407）：两个 extension-module 同路径装载、17 渠道全部带标签、
`importDsh` 17→16 账号、backup 16、check-in 9 结果、宿主凭据桥可达。
