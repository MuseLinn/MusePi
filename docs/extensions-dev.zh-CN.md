---
layout: default
title: 扩展开发契约
status: living
summary: OMP 与 MusePi 插件边界、开发流程、生命周期和产品级验收标准。
scope:
  - packages/coding-agent/src
  - packages/client-core/src
  - docs/capability-seams.md
lang: zh-CN
---

# MusePi 扩展开发规范（Agent 版）

[English](extensions-dev.md) | 中文

> 给 LLM agent（以及人类开发者）的 musepi-omp 扩展开发指南。本文件回答三个问题：
> 1. OMP Plugin 与 MusePi Plugin 的划分与兼容边界；
> 2. 一个扩展从零到落地要走哪些步骤、遵循什么结构；
> 3. 验收标准（怎么做才算“产品级扩展”）。

## 1. OMP Plugin vs MusePi Plugin

musepi-omp 是 oh-my-pi 的 fork，扩展运行时同源，但 musepi 在**加载、管理、GUI 集成**三层做了增强。写扩展前先分清你落在哪一侧：

| 维度 | OMP Plugin（上游兼容） | MusePi Plugin（musepi 增强） |
|---|---|---|
| **运行时 API** | `@musepi/pi-coding-agent` 的 `ExtensionAPI`（与上游 `pi` 同名，`pi.on/registerTool/registerCommand/...`） | 同左，`ExtensionAPI` 完全兼容 —— OMP 扩展无需改动即可在 musepi 运行 |
| **入口形态** | 一个 TS/JS 模块，默认导出 factory `(pi: ExtensionAPI) => void` | 同左；可选携带 `package.json`（名称/描述/触发词）供 GUI 展示 |
| **加载路径** | `src/extensibility/extensions/loader.ts`（Bun import） | 同左；另加 `discoverAndLoadExtensions` 合并 discovery provider 结果（native 优先） |
| 发现/安装 | 无插件管理器（手动放 node_modules） | `musepi plugin install|link|uninstall|list|enable|disable`（`PluginManager` + `MarketplaceManager`），`musepi-plugins.lock.json` 记录 |
| **GUI 集成** | 无 | 设置「扩展」tab + 侧栏入口（`ExtensionsCenter.tsx`），daemon `extensions.list` RPC，TTL 10s 缓存。Cordis 包启停写 `settings.disabledExtensions` 的裸包名，组件状态写 `disabledExtensionComponents` 的 `<package>/<component>`；其他发现项保留自身 ID，`mcp:` 前缀走 mcp.json |
| **运行时管理** | 无 | daemon 统一扫描（`extensions.list` → 树：provider → kind → item）、`extensions.setEnabled` |

**结论**：能力上 **OMP Plugin ⊂ MusePi Plugin**。新扩展一律按 MusePi Plugin 写（免费获得 GUI 管理）；只在纯 OMP 环境跑才按上游最小形态写。

普通插件包由 `package.json` 的 `musepi` 块声明入口、配置与资源（见 §13），启停归 runtime lock。应用 profile 通过 `musepi.profile.bundles` 选择 bundle，行级覆盖写入该 profile 的 `cordis.patch.yml`；仅支持 `musepi.profile.bundles`，其他 profile 字段直接忽略。Agent preset 也作为插件行声明在同一组合中，按文件 > profile > 扩展的顺序解析。新会话默认值保存在 profile 的 `agent-preset-registry.config.selectedDefault`；会话开始首轮后 preset 锁定，已有会话保留原组合。组件开关与父插件开关相互独立：父插件停用时保留组件选择，但只有父插件与组件两道门都允许时组件才实际生效。

「插件」视图按同一种卡片管理普通包与 profile bundle。普通包开关写 runtime lock，bundle 开关写 `musepi.profile.bundles`；已选但无法读取的 bundle 仍保留显示。层与行的详细组合继续通过 `bundles.composition` 提供，不再设置独立「组合」页。preset 行在每个会话中挂载为真实 Cordis fiber：`isolate` 创建按服务隔离的子 realm，切换模式先销毁旧 preset fiber，再挂载新组合。插件自有 skill 与其他资源一起通过 `registerSkill` 声明，并随插件启停；Android 模拟器即采用这一生命周期。

Creator 快捷创建只发送用户的自然语言需求。预设 prompt 持有操作流程：用 `presets.save` 提交完整的新定义，再按已落盘 id 调用 `presets.validate`。`presets.save` 在写盘前检查结构、继承和扩展存在性，`presets.validate` 执行挂载自检。任何检查失败都必须修正并重试，不能提前报告完成。宿主界面操作说明不得拼到用户消息后。

桌面发布包必须随 daemon 一起暂存可独立加载的第一方插件产物。编译 daemon 后运行 `bun packages/coding-agent/scripts/stage-desktop-daemon.ts --binary <daemon-binary>`。脚本将 `bundled-plugins` 与 `desktop-plugins` 编译到 `apps/desktop/vendor/daemon`，校验每个 `musepi.extensions` 与 `musepi.components` 声明的入口，并将组件样式保留在编译产物旁。普通及传递 JavaScript 依赖会打入组件产物，终端 PTY 桥接文件与原生运行时包则复制到暂存目录。Electron 解包该目录，再通过按平台分隔的 `MUSEPI_BUNDLED_PLUGIN_ROOTS` 变量把两个绝对根目录传给 daemon。开发环境仍保留源码树回退；发布包不得依赖源码树或开发依赖。

暂存树只放运行时内容。维护者专用文件留在源码包（`DEV_ONLY_PLUGIN_FILES`，例如 `ui-ux-pro-max` 的数据校验脚本），暂存时丢弃；随后 `assertStagedPluginLayout` 在暂存插件里发现测试、source map、声明文件或嵌套 `node_modules` 时直接让发布失败。`musepi-contributing` 这类维护者规范不是随包技能：它放在仓库的 `.agents/skills`，只在本仓库 clone 内可见。

行的 `config` 通过 `apply(ctx, config)` 的第二个参数送达插件，并由导出的 `Config` 校验与填默认；原生插件没有配置读取面，兼容面也没有。预设行同时也是「按会话提供 MCP 服务器与文件技能」的组合单位。`musepi-mcp-client` 是 `presetOnly` 行包：每行声明一台服务器（`serverName`、`transport`、stdio 的 `command`/`args`/`env`/`cwd` 或 `url`/`headers`、`timeout`、`enabled`），在会话的 `session_start` 里通过 `registerMcpServer` 连接，随同一 runner 释放。`musepi-skill-filesystem` 在挂载时把 `roots` 下的技能（`<name>/SKILL.md` 或扁平 `<name>.md`，必须有 frontmatter）经 `registerSkill` 注册；发现是挂载时的快照而非监听，因为 preset generation 本身是可回收的。两个包都不做 ambient 装载，也没有全局配置面。命令钩子同样是行包：`musepi-hooks-claude-code` 与 `musepi-hooks-codex` 挂载外部 `hooks.json`（`configPath`），通过 `extensibility/hooks/command` 的共享引擎把五个命令钩子点映射到会话事件；两者只差 matcher 模式与 `${…}` 替换。目录型约定由第三个行包 `musepi-hooks-scripts` 承担：`roots` 下 `pre/<tool>` / `post/<tool>` 的脚本扫描成同一份配置（`pre` → PreToolUse，`post` → PostToolUse，文件名为工具名，`*`/`all` 表示全部），因此它与其他两个方言共用匹配、退出码、上下文与合并语义，而不是第二套协议。

发现的 JavaScript／TypeScript hooks 使用生产扩展链：`discoverExtensionPaths()` → `hookCapability` → `loadExtensions()` → `ExtensionRunner`。旧 `HookRunner` 导出仅为公开 API 兼容及其直接消费者保留，不是第二条生产执行链。TUI 的设置与插件入口读取和桌面客户端相同的 schema、发现结果及 Cordis 启停状态，不引入独立安装器或插件状态存储。

## 2. 扩展能做什么（能力面）

一个扩展模块可以组合：

- 事件处理：`ctx.on("session_start" | "tool_call" | "tool_result" | "message" | ...)`。每个 session-bound agent（主 agent 与每个子 agent）各拿一份独立 runner，`session_start` 携带 `{ agentId, source }`（`source` 为 `main` 或 `subagent`）；生命周期事件 `session_start`、`session_shutdown`、`session_before_*`、`tool_call`、`tool_result`、`context` 与 `input` 已迁到 runtime 的 Cordis 事件上下文：除 shutdown 用 `parallel`（并发、互不阻塞）外，其余都用 `serial`（顺序）。`tool_result` / `context` / `input` 的改写由派发侧累积：监听器只返回自己的 patch，后者能看到前者的修改。流式/通知事件（`message_*`、`tool_execution_*`、`turn_*`）用 `parallel` 并发派发，零监听时直接跳过；其余单次通知（`session_switch/branch/tree`、`agent_start/end`、`auto_compaction_*`、`auto_retry_*`、`todo_reminder` 等）用 `serial` 保持注册顺序。`user_bash` / `user_python`（首个非空结果即中断）与 `resources_discover`（按扩展路径累积）同样走 `serial`；`before_agent_start`（消息 + systemPrompt 累积）、`before_provider_request`（payload 逐次改写）、`after_provider_response`、`cache_warming_decision`（最后一个 action 生效）也已迁移，`credential_disabled` / `mcp_notification` 走单次通知通道。至此所有插件事件都由 Cordis 派发，旧的 `Extension.handlers` 表、`hasHandlers` 的 map 分支和 runner 里的手写兜底循环已删除——事件注册与派发只剩一份实现。`session.compacting` / `session_stop` 也走 `serial`：前者保留最后一个有效结果；后者在“要继续且带上下文”时立即中断并返回该结果，`event.signal` 由执行器合成到 handler 预算里。`ctx.on(event, handler, { prepend })` 对所有事件可用：已迁事件里它是 Cordis 的全局顺序，legacy 事件里它只在同一扩展内提前。`tool_result` 的改写由派发侧累积：监听器只返回自己的 patch，后者看到前者的修改（last-write-wins）。`tool_call` 保持 fail-closed：超时或抛错都返回 `block: true`，首个 block 立即中断；非 block 结果仍按“最后一个有效值”保留。`session_before_*` 保持旧契约——只有 `cancel: true` 中断链，其余结果记为“最后一个有效值”并继续；超时包装在监听器内部，错误仍走 runner 的 error 通道，`handler timed out after Nms` 文本不变。`on()` 返回的 disposer 只注销该监听（Cordis `ctx.on` 语义），插件卸载仍清空它注册的全部监听；`session_shutdown` 与该 runner 的定时器、文件回退一起清理；服务与内存后端 provider 归插件实例，只在卸载/重载时停止。会话级注册（`ctx.promptHost`、`ctx.session.on`、会话处理器里注册的 `ctx.effect`）必须放在 `session_start`，所以 `apply` 是实例 setup，`session_start` 才是会话 setup。
- LLM 工具：`ctx.tools.register({ name, description, parameters, execute })`（进入工具注册表，权限链照常生效）。有副作用的工具在执行前会 flush 唯一一条 start intent 与宿主 journal；可证明只读的工具可声明 `requiresDurableIntent: false`，也可提供 `(args) => boolean` 按调用豁免；未声明的插件/MCP 工具默认需要屏障。LSP 仅对只读 action 跳过，raw/未知 action 与写操作保留屏障。
- 会话日志写入：工具通过执行时的 `ctx.ensureSessionOnDisk()`、`ctx.appendCustomEntry(type, data)`、`ctx.flushSession()` 持久化自定义条目；写入前必须检查 `signal`，并自行处理 `sessionManager` 只读快照无法写入的情况。
- 会话维护接入：`ctx.settings.get(key)` 读取当前会话设置；`ctx.isIdle()` 与可选的 `ctx.isSettled()` 构成空闲门禁，`ctx.hasDraftInput()`（仅终端宿主提供）报告编辑器是否有未提交草稿；`ctx.runIdleCompaction()` 触发压缩，`ctx.runEphemeralTurn()` 生成 recap，`ctx.getGoalModeState()` / `ctx.getTodoPhases()` 提供锚点，`ctx.recordRecap()` 落库、`ctx.showRecap()` 交给宿主展示。`musepi-idle-maintenance` 插件只用这些缝调度，计时器归插件，不归各宿主控制器。
- 子智能体：`ctx.subagents.register({ name, description, systemPrompt, external })`；本地 Agent 必须提供非空 `systemPrompt`，外部 Agent 改为提供一次性 `external(context)` 执行器，并复用现有 task 进度、取消、超时、结果卡片和完整 Markdown 产物。子智能体类型本身已是 Cordis 插件能力；本地子智能体的多轮接续属于运行时生命周期（`send_message` / `agents.chat` / 冷恢复），不需要第二个 Agent 定义。共享任务板等团队协作应是独立 Cordis 插件：团队服务、模型工具与 UI 分属各自的包，不要把任务所有权塞进子智能体注册。
- 斜杠命令：`ctx.commands.register(...)`（TUI `/cmd` + GUI 命令面板）
- 快捷键/flags、自定义消息渲染、会话/消息注入（`sendMessage` / `sendUserMessage` / `appendEntry`）
- **工具执行拦截**：每个工具执行都被扩展拦截层包裹（`tool_call` / `tool_result` 事件可介入）

内置命令名（如 `/memory`）默认保留给核心实现：第三方扩展注册同名命令会被跳过并记录冲突告警。随宿主分发的第一方插件（`bundled-plugins/`、`desktop-plugins/`）注册同名命令即接管该名字，内建实现作为插件缺席或编译失败时的回退，命令补全与分发都优先走插件。

## 3. Agent 开发规范（步骤）

### 3.1 结构

```
packages/<your-ext>/
  package.json        # name（必填，kind:name 的 name）、description、触发词
  index.ts            # 默认导出 factory
  src/…               # 实现拆分（可选）
```

**package.json 约定**（供 GUI ExtensionsCenter 展示与启停 id）：

```jsonc
{
  "name": "@musepi/awesome-tool",       // id = `extension:<name>`（与 kind 前缀）
  "description": "一句话描述",
  "main": "index.ts"
}
```

### 3.2 factory 骨架

```ts
import type { ExtensionAPI } from "@musepi/pi-coding-agent";

export default function myExtension(pi: ExtensionAPI) {
  // 注册阶段：只能调注册类方法（on/registerTool/registerCommand）
  pi.registerTool({
    name: "awesome_tool",
    description: "做了什么",
    parameters: { /* JSON Schema */ },
    async execute(params, ctx) { return "结果"; },
  });
  pi.on("session:start", async (info) => { /* ... */ });
}
```

### 3.3 铁律

1. **注册与运行时分离**：factory 执行 = 注册阶段，`sendMessage` 等运行时动作要等 `ExtensionRunner.initialize` 后（事件回调里用，不在 factory 顶层用）。
2. **不阻塞加载**：loader 逐模块 import，单个扩展抛错只记 `per-path load errors`，不 abort 整个加载。你的扩展要自行 try/catch 边界。
3. **权限链照常**：registerTool 的工具仍走 permission 链（approval 等），不要绕过。
4. **可发现性**：描述写清触发词/能力，供 TUI/GUI 的扩展列表与 agent 路由。
5. **GUI 启停兼容**：新扩展默认启用；要可关，确保 `disabledExtensions` 里 `extension:<name>` 能完全禁用它（加载层检查该 id）。

### 3.4 验收标准（产品级）

- [ ] `musepi plugin link <path>` 后 `musepi plugin list` 可见，`extensions.list` RPC 返回（provider/kind/描述/状态正确）
- [ ] GUI 设置「扩展」tab 能开关它，开关状态重启后保持（`settings.disabledExtensions` 写入）
- [ ] 工具/命令在 TUI 与 GUI 两条路都可触发（TUI 直接，GUI 经 daemon 会话）
- [ ] 错误路径不炸进程：加载失败/运行时异常有日志且可恢复
- [ ] 文档：`README` 写清安装（link 或 marketplace）、能力、配置

## 4. 内置扩展 vs 第三方

- **native/内置配置**（`discovery/builtin.ts`）：`~/.musepi/agent` 与 `.musepi/` 配置文件扫描项，`extensions.list` 里 provider = native。native provider 自 0.5.0（M2.1）起在 TUI/GUI 的 provider tab 可见（不再 skip-native），无 provider 级开关（daemon 拒绝禁用 native）。
- **第一方 Cordis 包**（`src/plugins/*/*/package.json` + `extensibility/extensions-center/builtin-registry.ts`）：语音、终端、浏览器、文件、computer、LSP、桌面壳、任务卡片、主题与工具卡片均由真实插件包发现。第一方包与外部 MusePi 包使用相同身份和生命周期。包名是管理 ID，`disabledExtensions` 中的裸包名是包启停的唯一事实源；`voice:stt` 等 MusePi 早期独立 ID、`settingsMirror` 和旧 deny-list 不再参与解析或兼容读取。
  - `musepi.components[].entry` 定义独立子 fiber。`disabledExtensionComponents` 中的 `<package>/<component>` 是组件启停的唯一事实源；关闭组件只反注册该组件的服务或效果，同包其他 entry 不受影响。`tools.disabled` 只负责独立的工具过滤，不充当组件状态存储。
  - **`components` 是 MusePi 自造字段，dsh 没有对应概念。** dsh 的 `package.json` 只有 `client` / `bundle` / `profile` 三类；它让「一个包、多个插件入口」成立的办法是**子路径导出**——`exports` 里列 `./tools`、`./catalog` 等路径，patch 每一行按「包名 + 子路径」挂一个独立 fiber，入口之间**平级**，没有父子层级（`@deepseek-ai/dsh-plugin-manager/tools` 与 `@deepseek-ai/dsh-plugin-manager` 是两个兄弟行）。
  - MusePi 的 `components` 是**父包 + 子 fiber**：父 fiber 先挂，子 fiber 挂在其下，启停状态是 `<package>/<component>` 复合键。要做到 dsh 那种「平级多入口」，把每个入口写成独立包即可；`components` 提供的是另一种能力——**一个有父子关系的功能族**（浏览器 = launch / attach / gui）在同一个包里各自启停与检视。因此它**不承诺与上游 dsh 兼容**，也不该被叫作 bundle（bundle 在两处都指 patch 层）。
  - 组件入口属于其父包：装载时按「声明的 `extensions[0]`」**或**「任一 `components[].entry`」判定归属。这条是「一行 = 一个插件」对组件也成立的前提——bundle 行点名一个组件入口时，该行仍必须被认出属于哪个包，否则组件会以空组件表装载，其下的子组件永不挂载。
  - `configStorage: "settings"` 的字段与设置页共用存储。`stt.enabled`、`speech.enabled`、`browser.enabled`、`computer.enabled` 和 `lsp.enabled` 等领域配置继续控制各自功能，但不决定包状态。`terminal`、`browser`、`computer` 等 provider/service 由包或 entry 组件注册，宿主通过服务名消费；卸载 effect 负责反注册。
  - `readonly: true` 的主题和工具卡片是只读集合/组合包。它们没有独立 entry 组件，不宣称包内每个主题或渲染器都能分别启停；daemon 与 UI 都拒绝无效包开关。
  - `desktop-shell` 是宿主组合入口。包开关还维护 `shell.enabled` 与 `web.port` 连接副作用；`task-card-style` 已接入真实会话注册。
  - `annotate: true` 仍只给 bundled skills 的既有扫描行打内置标记，不生成重复条目。内置 hooks 仍全部由文件或插件扫描发现。
  - `musepi-subagent-codex`、`musepi-subagent-claude-code`、`musepi-subagent-kimi-code`、`musepi-subagent-codebuddy` 与 `musepi-subagent-opencode` 是实验性一次性子智能体包。Codex 使用官方 app-server JSON-RPC，其余产品使用各自流式 JSONL CLI；包只持有可执行文件、原生模型、产品权限与环境配置，不在加载时启动进程。外部 Agent 拒绝显式 model/effort override、plan mode、结构化输出 schema 和隔离 worktree；进程终止、输出上限、错误和产物仍由共享 task 执行器处理。
  - 五个包共用 `task/external-executable-probe.ts` 注册 `probeExecutable` RPC。配置页打开、路径失焦或手动重检时按当前工作目录解析 PATH 或显式路径，并以 5 秒超时执行一次 `--version`，显示解析路径和版本；找不到、非零退出与超时均显示失败。检测只证明 CLI 可执行，不验证原生模型、凭据或后续任务可用性。`env` 在失焦时校验 JSON 对象与字符串值，输入修正时清除旧错误。
- **DeepSeek Harness 插件是迁移来源，不是库存**：`dsh-plugins` provider（id `dsh-plugins`，优先级 60）只读扫描 `$DSH_HOME`（默认 `~/.dsh`）下每个 profile 的 `dsh.profile.bundles`，**每个已安装的 bundle 出一条**，条目 `path` 指向包目录本身。宿主不装载、不转换、不执行它们：外部插件为另一个 Loader 声明行身份并依赖本宿主不提供的 client 包。要复用其中的能力，在扩展中心点「让 agent 分析适配」，预填的提示词带着已解析的事实（包名、版本、安装目录、是否声明 bundle / client）并要求给出可迁移的最小实现。声明了但**未安装**的 bundle 不建条目——磁盘上没有源码可供 agent 读——而是折叠成一条 provider 警告。profile 聚合条目（`DSH profile <name>`）已移除：迁移是按插件进行的动作，聚合成一条会让「分析这个」指向一个目录而不是一个包。
- **DeepSeek Harness 插件是迁移来源，不是库存**：`dsh-plugins` provider（优先级 60）只读扫描 `$DSH_HOME`（默认 `~/.dsh`）下每个 profile 的 `dsh.profile.bundles`，**每个已安装的 bundle 出一条**，条目 `path` 指向包目录本身。宿主不装载、不转换、不执行它们：外部插件为另一个 Loader 声明行身份，并依赖本宿主不提供的 client 包。要复用其中的能力，在扩展中心点「让 agent 分析适配」，预填的提示词带着已解析的事实（包名、版本、安装目录、是否声明 bundle / client）并要求给出可迁移的最小实现。声明了但**未安装**的 bundle 不建条目——磁盘上没有源码可供 agent 读——而是折叠成一条 provider 警告。原先的 profile 聚合条目（`DSH profile <name>`）已移除：迁移是按插件进行的动作，聚合成一条会让「分析这个」指向一个目录而不是一个包。
- **第三方生态发现**：Pi、OMP、Codex 与 Claude 的扩展、技能、Commands 和 MCP 继续由各自独立 provider 适配，不使用 MusePi 已退休的第一方 ID。`kimi-code` provider 读取 `$KIMI_CODE_HOME`（默认 `~/.kimi-code`）与项目 `.kimi-code/`，支持用户和项目 Skills、MCP，以及 `plugins/installed.json` 中启用插件的 Skills、Commands 和 MCP；插件 MCP 使用官方 `plugin-<pluginId>:<serverName>` 命名。当前不接入 Kimi 的 hooks、agents、systemPrompt 或 sessionStart。
- **插件安装**（`~/.musepi/plugins/`）：provider = user，可启停。
- **Track B 遗留扩展模块**（`<agentDir>/extensions/<name>`，项目 `<cwd>/.musepi/extensions/<name>`）：只出现在扩展清单/兼容面，不进能力中心的「插件」列表——那个列表的边界是 Track A（`plugin-module`）。宿主仍为这些模块下发 `removable` 事实：只有两个受管根的**直接子项**可删；随客户端分发的包（`level=native`）与配置在别处的外部路径仍会列出，但不提供删除。删除走 `extensions.remove`：宿主重新校验同一事实，卸载运行时、删掉入口所属目录（包内支撑文件一起走），并清理 `disabledExtensions`、`disabledExtensionComponents` 与显式 `extensions` 路径。
- **Track A 用户插件**：新建的 Cordis 插件必须交付为插件包，经 `plugin_manager` / marketplace 安装到 `~/.musepi/plugins/node_modules/<name>`；`~/.musepi/agent/extensions` 只是 Track B 的兼容根，不是新 Cordis 插件的落点。误放在兼容根里的具名导出入口会按 Track B 出现在扩展清单，而不是冒充插件。
- **插件包删除**：卡片只按宿主的 `removable` 显示入口，卸载按来源分派——marketplace 安装清自己的登记表（`marketplace.remove`），profile bundle 先从 `musepi.profile.bundles` 取消选择再卸载包，普通 npm/link 包走 `PluginManager`。项目级普通包当前没有卸载通道，如实标为不可删，而不是给一个必然失败的按钮。
- 测试/示例扩展（如 `harmony-leak` 夹具）是测试资产，不算产品扩展。

## 5. 相关文档

- `docs/extensions.md` —— 扩展运行时 API 全量（事件、注册方法、生命周期图）
- `docs/extension-loading.md` —— 发现与加载规则（module 路径、discovery provider）
- `docs/plugin-lifecycle.md` —— Cordis 注册与消费、fiber 状态、依赖、销毁及迁移验收
- `docs/plugin-manager-installer-plumbing.md` —— 插件管理/市场安装管线
- `docs/user-facing-packages.md` —— 用户面包（CLI/特性）
- `docs/gui/implementation.md` §2 —— GUI 扩展控制中心契约（daemon RPC、TTL、启停语义）

## 6. UI 组件贡献（renderer-side slots，2026-08-16）

扩展可以向桌面 GUI 贡献 React 组件——daemon 编译、GUI 动态挂载、HMR 即时生效：

```ts
import type { ExtensionAPI } from "@musepi/pi-coding-agent";

export default function (pi: ExtensionAPI): void {
	pi.registerComponent({
		slot: "panel.tab.greeting", // 右面板动态 tab（panel.tab.<任意 id>）
		moduleUrl: "./ui/greeting.tsx", // 扩展目录内相对路径
		label: "Greeting card",
	});
}
```

**组件契约**（编译时强制）：
- 默认导出 React 组件；
- JSX 使用 `window.MusePiReact.createElement`。`react`、`react-dom`、`react-dom/client` 和 `react/jsx-runtime` 的普通或 type-only import 都由 daemon 映射到宿主 React，不会打包第二份 React；不得绕过这条映射，自行打包或从其他地址加载 React；
- **注入 props（全部可选，宿主传哪项哪项有值）**：`{ rpc, sessionId, cwd, slot, extensionId, panelTab, fileWorkspace, page, chatView, panelShell, settingsShell, browser, knowledge, artifacts, formatTokens }` —— `rpc` 是 daemon RPC 桥；`sessionId`/`cwd` 标识当前会话；`slot`/`extensionId` 标识贡献身份。`panelTab` 仅 `panel.tab.*` 注入，携带当前实例的 `id/surface/target/label/readOnly/dedupeKey`，分栏时也对应本列。保留的 `panel.tab.files` 挂载还会收到 `fileWorkspace`，即宿主拥有的文件标签、草稿、定位请求和编辑历史契约。keyed `main` 的 conversation 挂载接收 `chatView`，即宿主拥有的会话、工作区、右栏和终端契约；插件不得复制这些状态。`panel.shell` 通过 `panelShell` 接收完整右栏契约；`panel.tab.browser` 通过 `browser` 接收 `{ open, openRequest, onTakeover }`。`settings.shell` 挂载通过 `settingsShell` 接收宿主的活边缘（provider 事件流、返回动作、落点分区/行 nonce、开会话与建新会话动作、实例 pill 元素），导航与分区状态归壳自己。`panel.tab.notes` 通过 `knowledge` 接收（agent 的 show 计划/笔记定位请求、待办转新会话交接）。`panel.tab.artifacts` 通过 `artifacts` 接收（宿主按实时快照派生的本会话文件，以及打开文件/浏览文件夹/打开产物库动作）；keyed `main` 的 artifacts 整页在 `page` 下接收 `{ onBack, jumpDir, onJumpConsumed }`。整页槽位通过 `page` 注入导航；keyed `main` 的 capability 目标具体接收 `page: { tab, onTabChange, onBack }`，不是顶层导航 props。`formatTokens` 让插件读数与宿主 transcript 格式一致。组件不依赖任何一项仍可工作；
- **样式**：组件内 `import "./x.css"` 会被 daemon 提取并在挂载时注入 `<style data-slot-css>`（组件卸载即移除）——不要依赖全局样式文件；
- **失败可见**：编译失败/加载失败在宿主处以行内错误块显示（`InlineError`，含贡献名与原始错误，不再静默消失）；渲染期抛错由宿主按条目隔离的边界接住——chain 席位静默回退 owner 内容，其余席位显示行内错误脸（名称 + 错误信息 + 可折叠详情 + 原地重试），绝不拖垮整窗。占住 `error.fallback` 槽（single）的插件可接管区域/条目错误脸，经 `matched` 收到 `{ error: { name, message, stack }, scope, slotKey, extensionId, label, reset }`；根整页崩溃脸不经此槽，脸自身再崩由宿主回退内置脸。

**槽位清单**（daemon `assertKnownComponentSlot` 校验，未知槽名注册会抛错；单一权威见 `packages/collab-proto/src/extension-slots.ts`）：

**槽位名即插件 API。** 改名属于破坏性变更：必须显式迁移所有调用方并记入 CHANGELOG，不得默默改名。右侧栏面板槽（`panel.tab.dock`）由宿主提供并挂载，插件只贡献其中的组件内容，不替换宿主面板本身。

- `panel.tab.<id>` — 右面板动态 tab。默认提供 rail 启动入口；声明 `availability: "on-demand"` 时不进入 rail、空状态或新建菜单，只由会话内容或工具结果中的 `details.panelTab` 描述符打开。描述符使用 `surface: "ext:panel.tab.<id>"`，可携带 `target`、`dedupeKey` 和 `label`；失败工具结果不会打开标签。`panel.tab.files` 是保留特例：它映射到持久化 surface `files`，不进入通用扩展 launcher，也不接受 `ext:panel.tab.files` 作为第二个 surface。`panel.tab.notes` 与 `panel.tab.artifacts` 是固定 id 的内置插件表面（`panel-notes`/`panel-artifacts` 包）：停用插件即移除 rail 与新建菜单入口，已打开的标签显示宿主的「插件未启用」空态，宿主不保留备用组件。
- `panel.shell` — 完整右栏壳（single）。`panel` 插件拥有标签、分栏和最大化呈现，会话页不再打包右栏。
- `settings.shell` — 设置壳（single，root）：导航列、分区出口、窗口拖拽条。内置 `settings-shell` 插件拥有它，壳内渲染 `settings.section` 贡献；宿主挂载该槽位并注入 `settingsShell` 通道，不保留回退——停用插件即移除整个设置面。
- `shell.overlay` — 根级固定覆盖层（chain）：贡献通过 `select(owner)` 选举，第一非空命中者接管；没有命中时宿主不渲染任何内容。滚动条是原生的，不占用此槽位。
- `browser.host` — 常驻受管浏览器 peer 宿主（single），在应用根部挂载，独立于 `panel.tab.browser`。两个产物共享 `window.MusePiManagedBrowserHost`，不分别打包 store。
- `settings.section` — 设置页左侧导航项（dsh 同一槽位）。每个条目自带导航身份：`id`（页 id，可为 `sessions` / `memory` 这类能力别名）、`label`、`order`、`icon` 与 `keywords`；没有 `id` 的条目不是页面。当 `id` 经 `SECTION_ALIAS` 解析后命中既有页面时**原位接管**：内置导航行保留 id、关键词与深链，注册者的 label/icon/order/keywords 覆盖该行，且不再新增 `ext:` 行。内容区挂载注册的条目，内置页分支只作为缺席或编译失败的回退。挂载的页面收到 `settingsSection: { id, close }` 与 `onApplyPrompt(text)`（把示例交给输入框并关闭设置）。设置壳本身即 `settings.shell` 插件（导航、路由、搜索、⌘K 定位）；宿主注入 `settingsShell` 通道并渲染该槽位。
- `sidebar.panel.<destination id>` — 二级左栏面板（2026-11-08）：宿主按 rail 目的地 id 取唯一贡献，挂进 `.gui-side-keeper`，由 `data-panel` 决定显隐；几何读 keeper 上的 `--gui-side-w`，不接宿主专用 props。编译插件通过宿主模块表共享 `lib/scheduled-task-nav`（`task-nav`），否则会拿到另一份快照 store。插件停用或编译失败时宿主回退内置面板，目的地仍可用。
- `rail.<id>` — 右缘图标轨（前缀命名空间；`rail.right` 是保留的精确槽）
- `main`（keyed）—— 根级页槽，按键派发：`conversation`（完整会话页：欢迎页 + transcript）、`capability`（能力中心页）、`notifications`（通知收件箱页）、`artifacts`（产物库整页；无宿主回退，插件缺席时该目的地退回聊天页，如能力中心）。一个键只有一个占据者，无贡献时宿主渲染内建页面。注册用 `slot: "main"` 加 `key: "<目标>"`（旧精确名 `main.<key>` 已不再解析）。
- `conversation.composer.bar`（single）—— 整个输入卡（hero 与 session 两种状态），由 `chat-view` 插件与其 keyed `main` 会话页一起拥有。
- `conversation.input.dock` / `conversation.composer.dock` —— 输入卡上方 / 下方的整行条目（list，多扩展可同槽）。一个插件可以用不同的 `id` 在同一插槽拥有多条条目：stats 插件把 `activity` 与 `usage` 两枚胶囊注册成两条条目（`order` 0/1），第三方可以只替换其中一枚，而不是整行读数。
- `conversation.input.left` / `conversation.input.right` / `conversation.input.overlay` —— 工具栏两端与输入卡内的浮层（list）。
- `conversation.input.model` / `.attachments` / `.permission` / `.plan` / `.activity`（single）—— 输入卡控件；后注册者取代先注册者。
- `conversation.hero.brand.mark` / `.workspace` / `.agentPreset`（single）与 `conversation.hero.options`（list）—— 空态插槽，均有内建回退。`conversation.hero.frame` 是 **hoc** 插槽（对齐 dsh `conversation.hero.frame`）：贡献组件收到整个 hero body 作为 `children`，必须原样渲染（fragment 不产生盒子，flex 布局不变），并拥有内容背后那一层。内置品牌插件 `apps/desktop/src/plugins/ui-brand` 用它承载点阵背景，宿主保留同一背景作为回退——停用插件也不会让插槽变空。丢掉 `children` 会让欢迎区整块消失，这是该插槽唯一不能做的事。
- `conversation.chat.node`（keyed）—— transcript 节点插槽，按节点 kind 派发（见 §10）。
- `panel.right` / `settings.extensions` — 旧保留槽（仍可用）。**`settings.extensions` 是插件自带设置面板的推荐槽位**（2026-10-10 起由 `ExtensionsCenter` 承载，见下）：注册到该槽的组件与 `settings.item.<extId>` 卡片一并按扩展分组渲染，并注入 `settingsScope` 读写代理。
- `settings.item.<extId>` — 扩展设置卡片（2026-08-17；2026-08-20 起展示于**扩展中心底部**，随插件 inventory）：按扩展 id 派发一张卡片，组件经 `settingsScope` prop 读写设置键（见下）。
- `settings.subnav.session-memory` — 「会话与记忆」子导航的一个标签（list）。`id` 命中内置标签（`session`、`memory`、`prompts`）时替换该标签的内容，并可用 `label` 覆盖标签名；其他 `id` 追加为新标签。这是“功能位于既有设置页内、而不是自成一页”时使用的插槽：记忆后端设置就走这里，后端插件因此可以在不新增导航页的前提下提供自己的面板。没有条目命名该标签时渲染内置内容，贡献编译失败时同样回退内置内容。
- `settings.general.item` — 「常规」页的行级偏好插槽（精确 list 槽）：功能插件贡献一行偏好即可，无需整页；常规页插件在注册时用 `provides` 声明该插槽并在页内渲染（dsh `children` = 声明即授权，寿命随该页）。行自己负责文案、当前值与写入。
- `settings.item.<page>.<row>` — 页面自有行/分区插槽（dsh `children` 粒度）：声明该页的插件在注册时用 `provides` 声明它渲染的子插槽，并在页内声明位置渲染，`settings.item.<page>.*` 不会变成导航项；设置壳不再按前缀扫描兜底渲染，未被页面声明/渲染的插槽不渲染——同一插槽只有一个父级渲染。插件**自己选择插槽**：放页内行、放扩展中心（`settings.item.<extId>`）、或两处都注册；组件收到注入的 `slot`，可为不同插槽渲染不同内容。当前插槽按 list 语义挂载（dsh 的 `children` 容量声明——`single`/`keyed`——尚未实现）。`ui-theme` 用 `settings.item.appearance.rail` 把滚动条设置放回外观页（与 dsh 的 theme bundle 同构）；外观页插件声明并渲染该插槽与 `settings.item.appearance.seasonal`。

**设置面板宿主**（2026-10-10）：注册到 `settings.extensions` 的组件由**扩展控制中心**底部
的「扩展设置」分区承载 —— 与 `settings.item.<extId>` 卡片同框，按 `extensionId`（扩展入口路径）
分组，每组一张 `gui-ext-settings-card`。两者挂载时都拿到 `settingsScope`
（`{ get(keys), set(key, value) }`，经 daemon `settings.get`/`settings.set`），组件必须把它当
**可选**处理（只挂在 RPC 桥上的宿主不传）。插件包详情弹层（`PluginPackageDialog`）同样挂载
slot 以 `settings.` 开头且 `extensionId` 位于包目录下的组件 —— 这就是第三方插件（如
musepi-auth-hub）设置界面的落点。

**数据流**：daemon `bun.build` 把模块编译为自包含 ESM（react 绑定宿主实例）→ `extensions.list` 返回 code → GUI `SlotComponentHost` blob：动态 import 挂载。**信任模型**：扩展本就在 daemon 进程执行任意代码，渲染其组件不构成新提权。

**宿主模块**：编译组件通过 `window.MusePiHostModules` 共享承载 React context 或模块级状态的应用模块（`prompt-dialog`、`action-toast`、`floating-menu` 等），不打包第二份副本；契约、当前条目与新增步骤见 §19。

**面板实例示例**：bundled `compaction-summary` Cordis 插件注册 `panel.tab.compaction`，UI 读取 `panelTab.target` 并调用 `session.compaction { sessionId, entryId }`。会话绑定内容必须走这种受校验的 daemon RPC，不能使用不提供会话 actions 的 `registerRpc` 裸 runtime。恢复的标签只保存 entry id；target 改变或组件卸载后，必须丢弃未完成的旧响应。

**文件工作区示例**：内置 `file-workspace` Cordis 插件注册保留的 `panel.tab.files` 槽位。它读取 `panelTab.dedupeKey` 区分树根与文件页，并通过宿主注入的 `fileWorkspace` 契约操作草稿、dirty 状态、定位请求和历史。停用插件会移除文件渲染与启动入口，但标签和草稿所有权不会转移到插件。

**Android 模拟器示例**：内置 `android-emulator` 插件贡献 `panel.tab.android-emulator`、扩展隔离的 RPC 方法和 `android_emulator` Agent 工具。当可执行文件不在 `PATH` 中时，在插件配置里设置 `adbPath` 与 `emulatorPath` 绝对路径。面板可启动 AVD、显示并操作设备、安装当前工作区内的 APK、启动 Activity、查看 UI 树和日志。内置 `android-emulator` skill 定义 build → install → launch → wait → screenshot/UI-tree/logcat 验证流程。PNG 轮询不是视频流，文本注入只支持单行可打印 ASCII。禁用插件会移除注册并销毁共享服务，但不会终止已有设备。

**设置卡片（settings.item + settingsScope）**：注册 `slot: "settings.item.<extId>"`（extId = 扩展目录名）的组件，会在**扩展中心**（设置 → 扩展）底部按扩展获得一张卡片（扩展未启用则不显示）。组件收到额外 prop `settingsScope = { get(keys: string[]): Promise<Record<string, unknown>>, set(key: string, value: unknown): Promise<void> }` —— 经 daemon `settings.get`/`settings.set` RPC 读写设置。**键名自由命名，建议用 `扩展名.xxx` 前缀**（与 registerSetting 的 `display.taskCardStyle` 同约定）避免与其他扩展冲突；写入只放行 registerSetting 注册过的键，未注册键写会抛 read-only。**写时校验（registerSetting 的 `validate` 字段）**：扩展可为注册的设置键提供 `validate(value)` 回调——返回错误字符串即拒写（daemon `settings.set` RPC 抛错，GUI 显示原因），返回 `void` 放行。schema 无法表达的约束（端点可达性、跨键一致性、枚举外值）由此在**写入时**拒绝，而非用到时才炸。无任何扩展注册该槽位时分区显示空态文案。

**热插拔（v2，HMR 全量）**：扩展源码/配置变更 → daemon watcher（500ms debounce）① 清缓存并广播 `extensions.changed`（需先 `events.subscribe`）→ GUI 插槽即时重载（~1s），`ExtensionsCenter`/`PluginsSection` 监听同事件即时刷新；② 对每个活跃会话比对**运行时源码图的 mtime 快照**后执行 `reloadExtension`（不依赖 fs.watch 的 filename —— Windows 递归 watch 的 filename 不可靠），完成后发会话内事件 `extensions.reloaded`。会话内工具/命令/handlers 下次调用生效。

**Cordis 宿主级组合 HMR**：`ProfileModuleGraph` 合并所有在役组合行的源码图，accepted 变更沿 importer 反向传播，未接受模块记为 declined。生产装载链保留每行的 `rowId`、`config` 和附加 `inject`，同一 entry 的多行独立重载。受影响行作为一个事务先预导入全部替代模块，再逆序销毁旧 fiber 并逐行 apply；导入或 apply 失败会恢复旧实例，成功后才刷新图快照。externals 只记录 pending 并要求重启宿主。Track B 的会话级重载继续使用下述语义，不把 Cordis 的组合事务误套到 legacy runner。

**v2 契约（子模块边界、忙门控、MCP）**：
- **子模块改动同样热生效，无需 touch 入口**：装载时对入口的**运行时源码图**做一次走查（`collectExtensionModules`，含静态 `import`、CJS `require` 与动态 `import()`；type-only import/export 被编译擦除，不进入该图），快照逐文件 mtime；daemon 的变更判定按这个快照逐文件比对（`extensionEntriesNeedingReload`），任一图内文件变了就重载它的入口。重载本身一直是好的 —— cache-bust tag 单调递增（`nextLegacyPiLoadTag`），`onLoad` 钩子把它盖到每个相对 import 上，整图重新读盘 —— 坏的是**没人通知有东西该重载**。
  图内 specifier 一律发**裸路径 + `?mtime=`**，不是 `file://`：Bun 对 `file://` 忽略 query（会命中缓存），对裸路径才按键。这条原先只在 POSIX 生效，Windows 上整图退回 `file://` 而静默不刷新 —— 入口能重载、它的子模块不能，正是这个不对称。
extLegacyPiLoadTag），onLoad 钩子把它盖到每个相对 import 上，整图重新读盘 —— 坏的是**没人通知有东西该重载**。
  图内 specifier 一律发**裸路径 + ?mtime=**，不是 ile://：Bun 对 ile:// 忽略 query（会命中缓存），对裸路径才按键。这条原先只在 POSIX 生效，Windows 上整图退回 ile:// 而静默不刷新 —— 入口能重载、它的子模块不能，正是这个不对称。
- **重载语义（无事务）**：失败的重载（语法错误等）保留旧实例并上报错误，不破坏现状；成功的重载 = 旧实例 handlers 先清空、新模块工厂运行（重注册的 handler 无双跑）、`toolRegistrationListeners` 带到新实例（新工具按名覆盖推入会话注册表）、`extensions[]` 原地替换。返回 `removedTools` = 旧工具名，会话侧删除**未被新模块重注册**的旧名。
- **内存态不迁移**：重载重建模块实例，扩展自行持久化状态（settings/磁盘）；在途异步副作用（已发出的 fetch/定时器）不回收，尽力而为。
- **忙会话门控**：会话 streaming（`isStreaming`）时重载挂起到单槽 pending，`agent_end`（含延迟 agent_end flush）空闲时补做；不引入队列/锁。
- **MCP 不随扩展关闭**：MCP 连接由配置层启动、`MCPManager` 按 cwd 多会话共享，`SourceMeta` 是配置来源非扩展来源 —— 扩展重载不触碰 MCP server 生命周期；扩展自行管理自有连接。

**参考实现**：`examples/extension-component/`（示例）、`packages/coding-agent/src/daemon/extension-artifact-compiler.ts`（编译/聚合）、`packages/client-core/src/lib/slot-host-engine.tsx`（挂载/同步缓存；订阅在同包 `slot-registry.ts`，纯选择在同包 `slot-core.ts`）与 `apps/desktop/src/lib/slot-host.tsx`（桌面窄化类型与 bindings 组装/发布）、`ExtensionRunner.reloadExtension` + `AgentSession.reloadExtension`（v2 会话级重载）。

## 6.1 左栏目的地贡献（registerDestination）

插件可以在左侧图标栏贡献一个目的地。目的地是**数据不是组件**：一个 id、一个字面标签、一个图标名、可选的 morph 图标对，以及可选的二级面板 id。rail 的按钮由宿主绘制，所以三条带的对齐、选中态与悬停预览只有一处实现。

```ts
pi.registerDestination({
	id: "acme",                    // 与内建目的地同名即接管它
	label: "Acme",                 // 字面显示文字，不是宿主翻译键
	icon: "apps-2-ai",             // 宿主图标 sprite 里的名字
	morphIcon: { idle: "…", current: "…" },  // 可选：morph 的两端
	panelId: "acme",               // 可选：该目的地拥有的二级面板
	order: 50,                     // 可选：列内位置，缺省排最后
});
```

**合并规则**：内建目的地在前、贡献的在后，按 id 去重——后到的同 id 条目**替换**（接管）前面的，所以插件既能追加一行，也能重塑既有那一行。空 id、空 label、空 icon 在注册时即抛错；空 id 的条目在收集时被丢弃，而不是变成一个点不动的按钮。结果按 `order` 升序排列，`undefined` 排在最后，同序按注册先后。合并由 `mergeDestinations` 一处完成。

**`label` 的解析**：rail 用 `tLoose` 查它——先查运行时注册的翻译，再查当前语言的内建表，都没有时回退为**键本身去掉第一个点之前的部分**。所以 `"Acme"` 原样显示；`"acme.lane"` 显示成 `"lane"`，除非插件为该字符串注册了翻译条目（内建目的地的英文源串本来就有条目）。想让标签出现在中文界面里，就为那条字面串注册翻译。

**与 slots 的分工**：目的地负责**导航**（左侧栏那一列按钮），`sidebar.panel.<destination id>` 负责**那个目的地自己的二级面板**——两者是两件事，可以只注册其一。只注册目的地则悬停浮不出面板、停靠时左列留空；只注册面板则没有入口。面板 id 不是宿主写死的白名单：活动或悬停目的地声明的那个 id 就是 `data-panel` 的值，所以插件目的地可以指向自己的 pane。

**与 `gen-slot-catalog` 的关系**：目的地不是插槽，不进槽位目录——`gen-slot-catalog` 不扫 `destinations.register`。插件编译清单会记录 `destinations` 这一可选面（与 `toolViews`、`widgets`、`statusBar`、`skins` 同一张表），声明没有贡献的插件会被 collector 跳过；这张表同时认平铺的 `registerDestination` 与 `ctx.destinations.register` 两种写法。daemon 把这些目的地随 `extensions.list` 下发；较旧的 daemon 不下发该字段时，客户端读作「没有贡献」，照常显示内建目的地。

**启停**：注册属于扩展实例，卸载、热重载与会话关闭时一并释放，重新注册同 id 即覆盖（重载安全）。目的地本身没有内建回退——停用插件或编译失败时那一行消失，宿主不会保留一份离线版本。已经打开的会话不随之丢失（它是普通会话，仍可从「首页」进入）。参考实现：`apps/desktop/src/plugins/bot-lane`（贡献 `bot` 目的地与 `sidebar.panel.bot`）。

## 7. 扩展 daemon RPC（registerRpc，2026-08-20）

扩展向 daemon 注册 JSON-RPC 方法，GUI 槽位组件经 `extensionCall` prop 回调自己的 daemon 侧逻辑 —— 组件从“展示”变成“可交互”：

```ts
import type { ExtensionAPI } from "@musepi/pi-coding-agent";

export default function (pi: ExtensionAPI): void {
	pi.registerRpc("greet", (params, ctx) => {
		const { name } = (params ?? {}) as { name?: string };
		return { greeting: `hello ${name ?? "world"}`, cwd: ctx.cwd, sessionId: ctx.sessionId };
	});
	pi.registerComponent({ slot: "panel.tab.rpc-demo", moduleUrl: "./ui/rpc.tsx" });
}
```

**调用链**：组件 prop `extensionCall(method, params)` → daemon RPC `ext.call { extensionId, method, params, sessionId }` → daemon 校验扩展为 active extension-module → 调 handler。`extensionCall` 自动绑定当前组件的 `extensionId`，组件无需知道自己是谁：

```tsx
export default function RpcDemo({ extensionCall }: SlotComponentProps): React.JSX.Element {
	const [msg, setMsg] = React.useState<string>("");
	return (
		<button onClick={() => void extensionCall?.("greet", { name: "musepi" }).then((r: any) => setMsg(r.greeting))}>
			{msg || "greet"}
		</button>
	);
}
```

**约束（裸 runtime）**：handler 在 daemon 的扩展加载上下文运行（与槽位组件编译同一次 factory 调用）——`pi.exec`/`pi.logger`/纯计算可用；**会话绑定 actions（sendMessage/setModel/…）不可用**（抛 stub 错误）。需要会话能力时在 handler 里只做计算/IO，把结果返回给组件。

**错误面**：未知扩展（非 active / 不存在）/ 未知方法 / handler 抛错 → JSON-RPC 错误，组件 `extensionCall` promise reject；方法名按扩展隔离，不同扩展可注册同名方法。

## 8. 扩展注册技能（registerSkill，2026-08-20）

扩展声明**虚拟技能**（无 backing SKILL.md 文件），与文件扫描技能同框展示：

```ts
pi.registerSkill({
	name: "my-skill",
	description: "技能说明",
	content: "# My Skill\n\n正文（SKILL.md 风格 markdown）",
	hide: false,
});
```

**展示面**：
- daemon `skills.list` 合并返回（`_source.provider === "extension"`，`filePath: ""`，content 随行）；
- `skills.read` 直接返回 `content`（无文件读）；
- `skills.delete` 拒绝（仅 user 级文件技能可删）；
- GUI 扩展中心 / TUI /extensions 技能类目下出现，归入“扩展声明” provider 节点；
- 扩展禁用/卸载 → 技能自动消失（HMR watcher 同时失效 skills 缓存）。

**边界**：虚拟技能**不进 agent 的 loadSkills 自动装载**（那是文件扫描路径）——技能中心可见 + 可读，但不会作为上下文注入 agent；需要注入的扩展请写真实 SKILL.md 文件。

## 8.1 扩展贡献 Web 搜索 provider（registerSearchProvider，2026-11-12）

扩展可以向 `web_search` 的候选链贡献一个搜索 provider。它进入与 18 个内置 provider 相同的注册表，所以行为完全一致——不存在第二条选择路径。

```ts
const dispose = pi.registerSearchProvider({
	id: "acme-search",              // 不能是 `auto`/`none`；冲突会抛错
	label: "Acme Search",
	availability: () => Boolean(process.env.ACME_KEY),   // 可选，廉价门控
	async search(params) {          // params: query、limit、recency、signal、timeoutMs
		const res = await fetch("https://api.acme.dev/search", { ... });
		return { provider: "acme-search", sources: [{ title, url, snippet }] };
	},
});
```

**选择顺序**：显式 `provider:` 最优先；否则走用户的 `providers.webSearchOrder`（允许写外部 id），再是内置顺序，最后是注册顺序。`providers.webSearchExclude` 对所有位置生效；`availability` 返回 `false` 只跳过自动链，不会阻止显式选择。

**所有权**：注册归属扩展实例。卸载、热重载与会话关闭会经 `unregisterSearchProvider` / runner 的释放流程移除；同一 owner 重新注册是替换（对热重载安全）。注册他人已占用的 id 会抛错，而不是静默覆盖。

**边界**：注册表是进程级的，因此某个存活会话注册的 provider 也会出现在同进程另一个存活会话的自动链里。按会话隔离尚未实现；`availability` 只应用于与会话无关的判断。

## 8.2 扩展贡献压缩方法（registerCompactionMethodProvider，2026-11-23）

插件可以向 `compaction.methodOrder` 贡献一种压缩方法。它与内置五种共用同一个注册表，因此无需第二条选择路径就会出现在有序选择器和每一次可用性扫描里。

```ts
const dispose = pi.registerCompactionMethodProvider({
	id: "acme-summarize",                  // 冲突会抛错；不得覆盖内置 id
	kind: "summary",                       // 提交压缩条目；"prune" 原地改写、不提交
	label: "settings.compaction.method.soft.title",   // 设置文案键，不是英文句子
	description: "settings.compaction.method.soft.desc",
	available: ctx => ctx.model?.input.includes("text") === true,
	async run(ctx) {
		const summary = await summarize(ctx);           // ctx 带 model / settings / trigger / signal
		return { summary, firstKeptEntryId, tokensBefore };
	},
});
```

**可用性**：自动压缩与手动 `/compact` 都问同一个 `available(ctx)`，两者不会对「哪种方法能跑」给出不同答案。`ctx.trigger` 取 `pressure` / `overflow` / `idle` / `manual`；无法利用手动焦点文本的方法，在 `ctx.hasFocusInstructions` 为真时返回 `false`。`run` 返回 `{ decline: 原因 }` 会推进到下一种方法，而不是让整趟失败。

**所有权与降级**：注册归属插件实例，卸载或热重载时释放。没有注册 provider 的 id 会从 `compaction.methodOrder` 中丢弃，因此卸载一种方法会退回内置顺序，而不是让每趟压缩都失败。注册他人已占用的 id 会抛错，而不是静默覆盖。

**边界**：provider 只负责压缩这一步。提交压缩条目、记账花费（`compaction:<method>`）与重锚上下文仍归会话维护宿主——插件既不能绕过提交路径，也不需要重写它。

**该用哪条缝**：两条缝回答的是不同问题，选错是常见失误。

| 目标 | 缝 | 原因 |
| --- | --- | --- |
| 一种用户可以在 `compaction.methodOrder` 里排序的方法 | `registerCompactionMethodProvider` | 它作为一等方法进入选择器、可用性扫描与推测门禁。 |
| 在一次压缩里替换或否决产出 | `session_before_compact` | 在压缩前运行，可返回 `{ cancel }` 或 `{ compaction }`；不需要 id，也不出现在选择器里。 |

「先试我的、不行再回退内置」这种整体价值属于 provider 缝；只看一眼待压缩范围、偶尔覆盖一次的钩子属于 `session_before_compact`。插件可以同时用两者：注册方法参与排序，再用钩子否决特定的一趟。

## 8.3 扩展贡献压缩阈值策略（registerCompactionThresholdStrategy，2026-11-23）

「什么时候压」本身是一种策略，插件可以新增一种，而不必等宿主为它加设置项。每个策略都能看到当前配置与模型，第一个返回结果的生效。

```ts
const dispose = pi.registerCompactionThresholdStrategy({
	id: "acme-tier-cap",
	priority: 10,                       // 排在内置按模型规则（0）之后
	resolve({ settings, model }) {
		// 只收紧某个订阅档位的触发点，其余原样让给后续策略。
		if (model?.provider !== "acme") return undefined;
		return { ...settings, thresholdPercent: Math.min(settings.thresholdPercent, 70) };
	},
});
```

**顺序**：策略按 `priority` 从低到高询问。内置的 `compaction.modelThresholds` 规则在 `0`，所以插件策略只看到它没有覆盖的模型——用户显式写下的按模型条目永远压过一条笼统的插件规则，这符合写下那个数字的人的预期。

**边界**：策略只能改写阈值字段。压缩开关（`compaction.enabled`）、方法顺序与 `keepRecentTokens` 仍属用户配置；策略若悄悄改了它们，设置页描述的就不再是实际生效的策略。策略也不提交压缩条目、不选择方法——那是方法缝的职责。

**所有权**：注册归属插件实例，卸载或热重载时释放；重复 id 会抛错，而不是静默覆盖。

## 9. 扩展注册魔术关键词（registerMagicKeyword，2026-10-11）

扩展贡献一个**魔术关键词**：输入框里单独出现的词，提交时向模型追加一条隐藏提示。

```ts
import deepdiveNotice from "./prompts/deepdive-notice.md" with { type: "text" };

pi.registerMagicKeyword({
	name: "deepdive",
	description: "在输入框里单独输入 deepdive，即请求一次带证据链的深度分析",
	notice: deepdiveNotice.trim(),
	noticeType: "deepdive-notice", // 可选，默认 `<name>-notice`
});
```

**契约**：
- 匹配与内置关键词同规则：小写、散文边界（`keywordInProse`），因此 `deepdiving` / `Deepdive` / `deepdive.ts` / 行内代码里的 `deepdive` 都不触发；
- 提示以 `role: "custom"`、`display: false`、`attribution: "user"` 追加 —— 模型可见，transcript 不显示；
- 开关走 `magicKeywords.<name>` 设置键，并受总开关 `magicKeywords.enabled` 门控；**该键从未写入时按停用处理**（扩展不能因为没人配置就开始改模型行为）；
- 提示词正文放在 `.md` 文件里用 `with { type: "text" }` 导入（不内联拼字符串）。

**生命周期**：注册进 loader 的 pending 队列，会话初始化时 replay 进 `modes/magic-keyword-registry`；扩展卸载/禁用时按 sourceId 移除 —— 关键词不会活过声明它的扩展。

**可运行样板**：`examples/plugin-magic-keyword`（关键词 + 自带设置面板 + RPC 完整一套）。

## 10. 扩展 per-tool 渲染器（registerToolView，2026-08-20）

扩展为**指定工具名**贡献 transcript 渲染器，替换内置渲染器：

```ts
pi.registerToolView("my_tool", { moduleUrl: "./views/my-tool.tsx", label: "My Tool View" });
```

**模块契约**（与 registerComponent 同编译管线，blob import + `window.MusePiReact`）：
- 默认导出两种合法形状之一：
  - **React 组件**：作为全卡 Card 渲染，收到 `ToolRenderProps` `{ name, args, result, running, host, kind, intent }`；
  - **ToolRenderer 对象** `{ Summary, Body?, Card? }`（peer-client 内置注册表同构）。
- 工具名 = wire 工具名（扩展自己 registerTool 的工具名，或覆盖内置如 `bash`）。内建视图与扩展视图占用**同一个** `tool.call.toolview` keyed 槽位（`registerToolViewSlot`,dsh 同构）：后注册者占住该键，释放时回到注册栈中最新的存活视图或内建视图；没有第二条分派路径。

**分派**：daemon 编译 → `extensions.list.toolViews` → GUI `useExtensionToolViews`（ChatView 挂载）blob-import 并注册进 peer-client 的 keyed 槽位 → `ToolView` 从同一张槽位表按名分派。编译失败的 view 携带 `error`，回退内置/generic 渲染器，不破坏 transcript。清除扩展集合即恢复内建视图。

**参考实现**：`packages/client-core/src/tool-render/registry.ts`（`registerToolViewSlot` / `registerExternalToolRenderers`）、`packages/client-core/src/lib/slot-host-engine.tsx`（`useExtensionToolViews`，经桌面 `lib/slot-host.tsx` 再导出）、`packages/coding-agent/src/daemon/extension-artifact-compiler.ts`（`collectToolViews`）。

## 10.1 扩展 widget 类型（registerWidget）

扩展可以同时声明一种卡片类型的元数据与渲染器：

```ts
pi.registerWidget({
	type: "metric",
	label: "指标",
	fields: [{ key: "value", type: "number", label: "数值" }],
	defaults: () => ({ value: 42 }),
	tone: "default",
	moduleUrl: "./ui/metric.tsx",
});
```

- **元数据在 daemon 侧**：`widget` 用它校验 payload、生成 agent schema；`board` 用它校验卡片类型（会话无关的 board RPC 也能校验，不依赖渲染器是否编译过）。
- **渲染器走与 registerComponent 相同的编译管线**：模块默认导出 React 组件，收到 `{ data, update, sendPrompt?, preview?, annotateCapture? }`；不要 `import react`，用编译器注入的 `React`（`window.MusePiReact`），否则会多一份 React 实例。
- **分派**：daemon 编译 → `extensions.list.widgets` → 宿主用 `loadExtensionWidgets`（`client-core`）blob-import 并 `registerExternalWidgets`；桌面 `useExtensionWidgets`（ChatView）与 peer/移动端 `BoardPanel` 共用同一份加载器。同名覆盖内置类型，picker、内联卡与看板共用同一份。
- **运行时校验**：`widget` / `board` 调用时把 `ctx.getRegisteredWidgets()` 合并进类型表；`board.save` / `widget.schema` 这类无工具上下文的 RPC 读 daemon 进程索引（`registerWidget` 写入）。插件类型因此能真正通过校验，而不只是出现在扩展清单里。
- **与 registerToolView 的区别**：后者按工具名替换整条工具渲染；本项按卡片类型新增/替换一个 widget 渲染器。
- **参考实现**：`packages/coding-agent/src/plugins/media/visuals/`（`metric` / `clock` 试点，`widget-compile.test.ts` 端到端校验编译产物）。

## 10.2 扩展 markdown 块渲染器（registerMarkdownBlock）

消息里的表格、代码块、图表各由一个**块组件**渲染。扩展可以按 kind 接管其中一类，或声明一个新 kind 给自己的围栏内容：

```ts
pi.registerMarkdownBlock({
	kind: "table",            // 内置 kind 即替换；新的 kind 由插件自己的 fence 渲染器发出
	label: "紧凑表格",
	moduleUrl: "./ui/table.tsx",
});
```

- **kind 是路由单位**：消息被切成 `html` 片段与块片段，块片段按 kind 交给注册表里的组件；没有登记的 kind 回落到渲染器输出的 HTML。内置 kind 目前是 `table` / `code` / `diagram`。
- **组件收到的是什么**：`{ source, html, hash, streaming, labels, ... }`，另带按 kind 的载荷——表格是 `table`（已解析的 header/rows，单元格只有内联标记与纯文本两种形态），代码块是 `code`/`lang`/`label`/`highlighted`，图表是 `diagram`/`svg`/`usable` 及异步渲染入口。`labels` 由宿主解析（包里不带语料），`fly` 与 `motionDisabled` 也由宿主注入，块自己不拥有动效令牌。
- **为什么是组件而不是 HTML**：一段消息的 HTML 是一整串，React 每次更新都重写 `innerHTML` —— 实测追加一段文本会把已完成表格的横向滚动从 40 归零。块自己持有 `<table>`/`<pre>`，节点才在流式期间稳定。
- **分派**：daemon 编译 → `extensions.list.markdownBlocks` → 宿主 `loadExtensionMarkdownBlocks`（`client-core`）blob-import 并 `registerMarkdownBlocks`。坏模块只丢自己那个 kind，其余消息照常渲染。
- **与 registerWidget 的区别**：后者是会话里的一张卡片（工具体裁），本项是回复正文里的一个块（内容体裁）。

## 10.3 主题 bundle：滚动进度轨皮肤（registerScrollbarSkin）

主题 bundle 可以贡献横向/纵向浮动滚动轨的皮肤。皮肤是**数据**，不携带渲染器模块——轨道由宿主绘制，插件只声明外观：

```ts
pi.registerScrollbarSkin({
	id: "builtin-snake",              // 与内置同 id 即覆盖
	displayName: "Snake",
	base: "gummy",                    // "gummy" 胶囊 / "pacman" 豆轨
	colors: {
		accent: "var(--color-accent)",  // 跟随主题变量
		track: "color-mix(in oklab, var(--color-text-faint) 30%, transparent)",
		eaten: "transparent",
	},
	size: 10,                         // 6–24px
});
```

- **校验**：loader 要求 `id`/`displayName`/`base`/三个颜色/数值 `size`；颜色值若含 `url()`、`image-set()`、`expression()` 直接抛错（这些值会写入 CSS 自定义属性，不能成为网络/执行面）；`pacGlyph` 只接受 `data:` URL。
- **数据流**：daemon 装载 → `collectScrollbarSkins` → `extensions.list.scrollbarSkins` → 桌面 `useExtensionScrollbarSkins`（ChatView）→ `scrollbar-skins` 宿主模块 → 原生条皮肤应用与外观选择器读同一份目录。
- **优先级**：contributed → imported（用户导入的 zip）→ built-in，按 `id` 去重，插件可覆盖内置皮肤。插件停用后 contributed 清空，内置目录仍在，轨不会失去皮肤。
- **内置目录归 `ui-theme` 渲染端 bundle 所有**：`packages/client/ui-theme/` 内的 `skins.ts` 定义 classic / builtin-snake / builtin-gummy-rainbow（配方 CSS 在 `skins.css`，原生条只换色与拇指配方，见 ADR 0008），`settings.tsx` 提供外观卡；`index.ts` 只注册 `settings.item.appearance.rail` 一个插槽。bundle 停用或编译失败时仅外观卡消失，`classic` 配方与原生条仍工作。
- **daemon 主题插件仍可贡献皮肤**：`registerScrollbarSkin` 是给 daemon 侧主题包的稳定缝；内置目录不再由 `builtin-themes` 注册，避免两个所有者。
- **编译插件共享注册表**：`scrollbar-skins` 在 `EXTENSION_HOST_MODULES` 中（路径 `plugins/ui-theme/skins`），编译后的外观卡读取的是宿主实例，而不是打包副本（见 §19）。
- **参考实现**：`packages/client/ui-theme/`（`skins.ts` / `skins.css` / `settings.tsx` / `index.ts`）。

## 11. 扩展 transcript 节点渲染（conversation.chat.node 插槽，2026-08-27）

扩展为**指定节点 kind** 贡献 transcript 渲染器。`conversation.chat.node` 是单一“聊天节点”keyed 槽：按节点 kind（entryKey）分发，命中即“拥有”该条目的渲染，未命中回退到内建渲染（fallback）。

**注册**：

```ts
pi.registerComponent({
	slot: "conversation.chat.node",
	moduleUrl: "./ui/my-node.tsx",
	label: "My Chat Node",
	entryKinds: ["message:user"], // 派发键（transcriptNodeKind）
});
```

**模块契约**（与 registerComponent 同编译管线，blob import + `window.MusePiReact`）：
- default export React component，收到 `SlotComponentProps.node`：`{ entry, kind, turnIndex?, children? }`。
  - `entry` = 原始 `SessionEntry` wire 值；`kind` = `transcriptNodeKind(entry)` 派发键；
  - `children` = 内建 MusePi 对该条目的渲染——组件可包含它做“增强”（保留官方骨架），或完全自绘（**拥有**该 kind）。
- 未命中的 kind → 内建渲染（children 直接返回）。

**分派**：daemon 编译（透传 `entryKinds`）→ `extensions.list.components` → GUI `useSlotComponents(rpc, "conversation.chat.node")` → `renderTranscriptNode`（ChatView）按 kind 过滤（`selectTranscriptNodeComponents`）→ 命中组件收到 `node` 上下文拥有渲染，未命中回退内建。组件集只在 `extensions.changed` 变化，不随 stream 帧变（memo 安全）。

**防置换**：扩展声明的 kind 只影响该 kind 条目的渲染；内建类型（message/compaction/branch_summary/model_change 等）仍由宿主持有，扩展只能经 `children` 基座增强声明的 kind。官方 sidebar/conversation 的 owner 始终是宿主，插件贡献到 seat，不覆写核心。

**参考实现**：`packages/client-core/src/components/transcript/Transcript.tsx`（`transcriptNodeKind`/`renderTranscriptNode`）、`packages/client-core/src/lib/slot-core.ts`（`selectTranscriptNodeComponents`，纯选择，经桌面 `slot-host.tsx` 再导出）、`packages/client-core/src/lib/slot-host-engine.tsx`（`SlotComponentMount` 挂载）、`packages/coding-agent/src/daemon/extension-artifact-compiler.ts`（`collectSlotComponents` 透传 `entryKinds`）。

## 12. 桌面壳与 Shell 模式（desktop-shell, dsh-desktop parity, 2026-08-28）

Electron 壳由第一方 Cordis 包 `desktop-shell` 提供，与其他 MusePi 包使用同一生命周期：
- `extensions.list` 顶层返回 `shell: { enabled, mode, webUrl }` —— 壳连接状态（`shell.enabled` 设置键）、三模式、daemon serve 的渲染器 origin。
- `extensions.setEnabled("desktop-shell", { enabled, mode? })` 切换包状态与模式（写包名到 `disabledExtensions`，并维护 `shell.enabled`/`shell.mode` 与 `web.port` 发现文件 —— 壳进程据此决定 loadURL 运行时渲染器 or 本地 bundle）。
- daemon `--web-port` serve 渲染器（`peer-client/dist`）+ `/__daemon.json`（wsUrl/token）；壳 `probeWeb()` 读 `web.port` 自动发现。

**Shell 三模式**（compatibility/extended/enhanced）：
- `compatibility`（默认）：注入脚本只注册 `conversation.chat.node` —— 扩展贡献聊天节点。
- `extended`：注入脚本额外注册 `conversation.composer.dock` / `panel.tab.dock` / `statusbar`；peer-client 的 `CompatSlotHost` 按 slot 渲染注册组件（composer 上方 dock、底部状态条、右侧栏面板）。
- `enhanced`：渲染器侧同 extended，壳保留原生 titlebar（原生 UI 面板预留）。

**注册表契约**：daemon 注入脚本（`static-web.ts` `compatSlotHostScript`, 仅 `?shell=1`）blob-import 已编译组件 → `window.MusePiCompatHost.register(slot, entryKinds, Component, extensionId)`；peer-client 初始化注册表（`main.tsx`），`Transcript`/`CompatSlotHost` 只读消费。纯浏览器 peer 无注入脚本 → 注册表为空 → 内建渲染。

## 13. 设计体系贡献（registerDesignSystem，M3 §3，2026-09-27）

扩展可注册命名设计体系（风格资产包），供 design 模式页的预览 rail 选择与引用：

```ts
pi.registerDesignSystem({
  id: "my-brand",                  // kebab-case；撞内置/撞已注册即抛
  label: "My Brand",
  description: "一句话描述（hover 浮卡）",
  swatches: ["#0f172a", "#e2e8f0"], // 色卡，≤6 色
  tokens: { "--accent": "#38bdf8" }, // gui token 覆盖片段，只允许既有阶梯键，禁止新造 token
  promptSection: {
    name: "design-system",
    order: 40,                     // 固定 40：位于 mode 预设区块之后
    text: "给 agent 的设计简报（色彩/材质/排版基调）",
  },
});
pi.unregisterDesignSystem("my-brand");
```

- 消费面：daemon `design.systems.list` RPC 合并返回内置五套（`minimal`/`glass`/`editorial`/`neubrutalism`/`darkneon`，id 稳定保留）与扩展注册项（带 `source: "builtin" | "extension"` 徽章）；GUI 选中后把 id 写入 `projectMetadata.designSystemId` 建会话，会话引导时 `promptSection.text` 经 PromptComposer 注入 system prompt（source `design-system`）。
- 防撞契约：扩展 id 撞内置抛 `registerDesignSystem: id "x" collides with a built-in design system`，重复注册抛 `... is already registered`（与 registerMediaProvider 同形态）。
- 生命周期：随扩展加载注册、reload/unload 按来源整源清除，下一次 prompt 重建即生效。
- 类型：`DesignSystemConfig` 见 `packages/coding-agent/src/extensibility/extensions/types.ts`。

## 14. 插件配置（Config Standard Schema + 生成表单，dsh parity，2026-11-24）

Track A 的配置事实源是插件导出的 `Config`（Standard Schema），该类型同时承载校验、默认值与表单描述。写成 `config.ts`，入口再导出：

```ts
// config.ts
import { z } from "@musepi/pi-coding-agent/plugin-config";

export interface Config {
  threshold: number;
  model: "base" | "large";
}
export const Config = z.object({
  threshold: z.number().min(0).max(1).default(0.5).describe("触发阈值"),
  model: z.enum(["base", "large"]).default("base").describe("模型档位"),
});
```

```ts
// index.ts
export { Config } from "./config";

export function apply(ctx: PluginAPI, config: Config): void {
  // config 已由宿主按 Config 校验并填好默认值；这是唯一的配置读取面。
}
```

- 字段可用 `volatile(z.string())` 标记为活引用（dsh `.volatile()`）：挂载时包成 ref，配置写入原地更新且管理页标为 `restart: none`；`compaction-tiers` 的 `capPercent` 已消费。普通字段在挂载时读取，写入触发重挂载。
- `mountPlugin` 用 `Config["~standard"].validate` 校验有效值（存储值 + 组合行覆盖），返回 schema 输出；校验失败以 `config-invalid` 拒绝挂载，旧实例保留。导出一个不是 Standard Schema 的 `Config` 也会被拒绝，不会静默跳过。settings-backed 包的读取链路收到会话 Settings 时用其值，否则用声明默认。
- 管理页表单由 `Config.toJsonSchema()` 生成到包内的 `config.json`（字段、默认值、边界、枚举、描述）；不要手改该文件。生成命令 `bun --cwd=packages/coding-agent run gen:plugin-config`，`verify-generated` 会拦截过期产物。
- `musepi.config` 不再是 Track A 的配置声明；遗留清单字段仍可读，供未迁移包回退。Track A 通过 `apply(ctx, config)` 拿到配置；兼容面没有配置读取。
- 配置写出后宿主重载运行实例：进程级宿主插件按有效配置批次重载；活动会话通过 Track A 挂载管线重挂载并重放 `session_start`；失败保留旧实例并返回错误。管理页把字段标为 `session`，因为值在挂载时读取。
- 取值仍与 `extensions.setConfig` 写入共用 `@musepi/pi-wire` 的钳制链路（坏存储值回退 schema 默认）。
- 存储落点：`<agentDir>/extensions/plugin-config.json` —— 这是 MusePi 的 **profile patch**：按 profile（`agentDir`）持久化，键是包名（`pluginEntryId`，与启停同一身份），预设行的 `config` 在其上覆盖。dsh 的 `cordis.yml` 是 Cordis 组合格式，MusePi 的组合单位是 mode 文件与 lockfile，因此不引入第二套 YAML 组合器；「配置写进 profile、挂载时应用」的语义与 dsh 一致。
- `musepi` 块继续承载 `extensions` / `resources` / `components` / `label` / `description` / `icon` / `experimental` / `presetOnly` 等非配置清单字段。

### 13.1 插件名字的本地化（`locale/<tag>.json`，dsh parity，2026-11-15）

插件在能力中心与设置侧扩展清单里的**名称与说明**可以按语言各写一份，界面按自己的语言挑（daemon 不挑，一份快照同时服务中文 TUI 与英文 GUI）：

```
my-plugin/
├── package.json          musepi.label / musepi.description = en 兜底
└── locale/
    ├── zh-CN.json        { "meta": { "title": "看板", "description": "看板卡片" } }
    └── ja.json           { "meta": { "title": "ボード" } }
```

- **文件名即语言标签**（`zh-CN.json`、`ja.json`），必须像语言标签，否则该文件被忽略并记一条 warn。
- `musepi.label` / `musepi.description` 继续是 `en` 兜底：**没有 locale 目录是常态**，这类包行为不变，所以采用它是增量的。
- 只有声明了 locale 文件的包才会在 `extensions.list` 里带 `displayNameI18n` / `descriptionI18n`；没有文件时不发冗余映射。
- 解析顺序：完整标签 → 主语言子标签 → `en` → 模块名；大小写无关。实现见 `packages/wire/src/plugin-config.ts` 的 `resolveLocalizedText()`。
- 一个坏文件不影响其它语言，也不阻断扩展登记（与 §13 的 fail-soft 同一条纪律）。
- 随产品发布的 52 个内置插件（40 个会话插件包 + 12 个桌面 Cordis 插件）已全部双语；新插件漏写文案由 `test/bundled-plugin-locales.test.ts` 拦下。
- `ctx.setLabel` 不是界面名：它填的 `Extension.label` 只喂给**模型**的扩展清单（order 25）和旧的 `plugins.list`，所以是单一语言的稳定名。装载器默认从 `musepi.label` 取它，第一方插件不要再自己声明（会漂移）；`test/extension-label.test.ts` 守着。

契约与类型：`ConfigFieldDesc`/`PluginResources`/`coerceConfigValues` 见 `packages/wire/src/plugin-config.ts`；存储见 `packages/coding-agent/src/extensibility/extensions-center/plugin-config-store.ts`；运行时读取见挂载管线（原生插件的 `apply(ctx, config)`）。

## 15. 插件安装（spec 安装与能力报告，2026-10-06）

市场（`marketplace.*`）只覆盖已收录的包。自己做的、还没发布的插件走本节的 spec 安装面：插件页工具栏「安装插件」直接填包名、git 地址、压缩包或本机绝对路径。

### RPC

| 方法 | 入参 | 出参 |
|---|---|---|
| `plugins.install` | `{ spec, force? }` | `{ installId }`（立即返回，不阻塞到安装结束） |
| `plugins.install.status` | — | `{ installs: PluginInstallView[] }` |
| `plugins.install.cancel` | `{ installId }` | `{ status: "cancelled" \| "not-running" }` |
| `plugins.install.output` | `{ installId }` | `{ lines: PluginInstallOutputLine[] }` |
| `plugins.uninstall` | `{ name }` | `{ name, application?, applied?, deferred? }` |

事件（daemon 广播，渲染端按 `installId` 对账）：
- `plugins.install.state` — 状态迁移，载荷同 `PluginInstallView`；
- `plugins.install.output` — 包管理器输出的每一块，带 `stream`；
- `plugins.apply.state` — 装/卸/升级/启停对活跃会话的应用结果：`{ change, packageName, application: "applied" \| "pending", applied, deferred, errors }`。

### spec 分类

`parseInstallSpec`（单一权威，`extensibility/plugins/management/spec-classifier.ts`）把 spec 分四类，安装按类走不同分支：

| 类别 | 例子 | 包名来源 |
|---|---|---|
| `registry` | `acme-plugin`、`@scope/plugin@1.2.3` | spec 自身 |
| `git` | `github:owner/repo#v1`、`https://github.com/owner/repo` | 装后 diff `plugins/package.json` |
| `tarball` | `/path/pkg.tgz`、`https://host/pkg-1.0.0.tgz` | 装后 diff |
| `path` | `C:\dir\pkg`、`/home/me/pkg` | 装后 diff |

- 本地路径必须绝对：GUI 输入框没有工作目录可依，相对路径会被解析到插件目录内。
- 三段式 http(s) URL 仅在 host 属已知 forge（github/gitlab/bitbucket/codeberg/sr.ht/gitee/gitcode）时读作仓库；其它 host 需带 `.git` 后缀自证。否则一个网页链接会启动必然失败的克隆。
- 取消与失败是两回事：取消后插件目录已还原、不带失败分类，GUI 文案与动作都不同。

### 入口校验、打包与分享

安装校验使用生产 `mountPlugin` 链解析每个 `extensions` 入口，因此纯 Cordis 的 `name` / `inject` / `Config` / `apply` 与 legacy 默认导出 factory 都按各自真实语义检查。校验在独立 runtime 和 event bus 上执行，成功后立即调用 `disposePluginPrimitives` 释放资源；入口缺失或挂载失败会拒绝安装并触发既有回滚，不会留下半安装状态。

`musepi plugin pack [path] [-o dir] [--json]` 在本地生成可分发的 `.tgz`。它要求包具有 `name`、`version` 和 `musepi` / `omp` / `pi` 清单，检查声明的入口存在后调用 `bun pm pack`，不访问 registry，也不执行 publish。将生成的文件发给接收方后，可在插件页拖入，或执行 `musepi plugin install <tarball 绝对路径>`。绝对 `.tgz` 路径按归档安装，不会误入目录 link 分支。需要公开发布时，仍使用包 registry 的发布流程；`plugin pack` 本身不发布。

第一方插件通过稳定版发布闸门进入 npm。`musepi-memory-musemem` 是第一个可发布插件：清单去掉 `private`，保留 `peerDependencies["@musepi/pi-coding-agent"] = "workspace:*"`（`bun pm pack` 解析为锁步的宿主版本），`lib/` 由 `scripts/npm-publish.ts` 在打包前用 `tsgo -b` 构建，打包后再校验清单不是 private、依赖无 `workspace:`/`catalog:` 残留、声明的 `musepi.extensions` 与 `main` 都在归档中。稳定版发布（`release: published`，非预发布）时，`.github/workflows/npm-publish.yml` 先发宿主包，再发该插件；registry 上已存在的版本跳过，所以不会重发。用户用 `musepi plugin install musepi-memory-musemem` 安装。其余内置插件保持 `private`，直到明确加入 `scripts/npm-publish.ts` 的发布清单；去掉 `private`、补 `repository`/`license`、把目录写进清单即为全部步骤。向 npm 发布需要仓库 secret `NPM_TOKEN`，或为每个包配置信任 `npm-publish.yml` 的 npm Trusted Publishing 并设置仓库变量 `NPM_TRUSTED_PUBLISHING=true`；完整闸门见 `.agents/rules/release.md`。

要进入插件市场，让用户能按来源发现并安装：把包条目写进仓库根的 `.omp-plugin/marketplace.json`（Claude Code 兼容放 `.claude-plugin/marketplace.json`），`plugins[]` 的每项给出 `name`、`description`、`version` 与 `source`（相对路径、npm 包名或 git 地址）。用户执行 `/marketplace add <owner/repo>` 或从能力中心市场页添加该来源后即可安装。catalog 字段与来源分类见 `docs/marketplace.md`；未发布的包继续走本节 spec 安装，不需要先有市场。

### 拖入安装

安装框本身是拖放目标：把 `.tgz` / `.tar.gz` / `.zip` 压缩包或一个插件文件夹拖进去，绝对路径直接落到 spec 字段，随后与手输路径走同一条安装路径。未发布、自建、只在同事机器上存在的插件因此不需要先发布。

取路径走 preload 暴露的 `webUtils.getPathForFile`（`electron/preload.cjs` 的 `getDroppedFilePath`）。Electron 32 起渲染端的 `File.path` 已移除，渲染器没有别的办法知道拖进来的是什么位置；取不到路径时该 API 返回空串，调用方必须区别对待而不是当作路径去装。

拖放只接受 bun 能读的归档或目录。文件夹没有扩展名可判，一律接受；文件按扩展名判 —— 拖进一个 `.docx` 或 `.png` 会在落进输入框之前就拒绝，而不是让包管理器报一个“无法解析的 spec”。

**拖入不会执行被拖包的安装脚本。** `PluginManager.install` 跑 `bun install <spec>`，不传 `--trust`，而 bun 默认不执行依赖的 lifecycle 脚本（除非该包进了项目的 `trustedDependencies`）。因此拖入一个带 `postinstall` 的包，它自己的脚本不会运行。这与技能市场的 `awaiting-approval` 阶段不同 —— 那里拦的是“下载后的文件会被 loader 求值”，插件安装没有这一步可拦；真要加批准闸门，先要决定的是“插件安装允许执行什么”，不是界面怎么摆。

### 能力报告（装上 ≠ 能跑）

`describePluginCapability`（`extensibility/plugins/management/capability-report.ts`）在安装完成后静态判定该插件能否在本底座加载，三档：

- `runnable` — 声明的依赖都能满足，入口文件都在。
- `partial` — 能加载，但有组件注册的槽位本底座没有挂载点（例如指向 `panel.tab.*` 之外的槽），那部分界面不会出现。
- `incompatible` — 缺少运行包（常见于为其它 harness 构建的插件，其 `peerDependencies` 指向本仓不提供的包），或声明的入口文件不在盘上。缺失项逐个列出。

判定只读插件自己的 `package.json` 依赖与入口源码，**不加载插件代码** —— 「能不能加载」正是要避免先加载再观察的东西。缺失的运行包与缺席的槽位分别影响 `incompatible` 与 `partial`，因为前者加载不了、后者只是那部分不显示。

判定还会经 `ctx.compat` 读取包声明的**外来格式**（Agent Plugins、Claude Code、Codex、pi/omp 清单）：每种格式一个 provider，只读声明、不加载组件。报告因此能说明「这是一个 Claude Code 插件，声明了技能、MCP 服务器与 hooks」，而不是把一份装好的外来包说成什么也没带的空插件。格式信息不改变三档判定——它说明装进来的是什么，不说明能不能加载；两者是并列的两件事。

报告随 `plugins.install.state` 的终态返回，渲染端据此提示，不必等到加载失败才发现装了个跑不起来的插件。

### 已打开会话的即时生效

安装、卸载、市场升级与 `plugins.setEnabled` 都写同一份插件清单，因此它们不再只对下一个会话生效：daemon 解析该包贡献的入口路径，逐条交给每个活跃会话（`daemon/live-plugin-apply.ts`）。会话未装载的入口走 load，已装载的走 reload，卸载/停用走 unload；unload 只移除没有其它扩展再注册的工具名，并重建 prompt。单条扩展模块的 `extensions.setEnabled` 也走同一通道，但只对 `plugin-module` / `extension-module` 条目生效——技能、工具、MCP 等行不是会话可装载的扩展入口。

会话拥有时机：空闲会话立即换入，流式会话把操作挂到自己的待处理表，在该回合结束后的空闲边界执行并报 `deferred: true`。同一入口的连续请求折叠为最后一次，不同入口全部执行。单条入口失败只进错误列表，不影响其它入口或其它会话。

结果经 `plugins.apply.state` 广播：`application` 为 `applied`（全部立即生效）或 `pending`（至少一个会话推迟）；`applied` / `deferred` 是入口操作计数，`errors` 逐条带会话与路径。没有任何会话需要改动且无错误时不广播 —— 「应用到 0 个会话」不是值得提示的事实。

### 插件库存的两个平面

`extensions.list` 的 `presets[]` 带 `isDefault` 与 `rows`：`rows` 是该预设**继承折叠后的完整组合**（`extensions` 显式白名单 + `plugins` 组合行展开到扩展入口名），被父预设用 `enabled: false` 关掉的行仍保留并标记为停用。GUI 的会话插件面直接渲染选中预设的 rows，全局面是组合之外的其余内置条目；`enabledInPresets`（每个条目的「启用于」）由同一份 rows 反推，只作为事实行，不再充当分类依据。预设面读取失败时 `presets` 为空，清单主数据照常返回。

### 安装源与回退链

三个设置键（`pluginRegistryMode` / `pluginRegistryUrl` / `pluginRegistryFallbacks`，均不带点号——点号键会被 Settings 当嵌套路径解析）决定安装问哪个源。默认模式先问官方源，遇到「换源可能有救」的失败再试公开镜像。

换源与否由 `attributeFailure`（`extensibility/plugins/profile/registry-fallback.ts`）判定，而非「失败就重试」：包管理器报的是哪一类失败、该失败是否点名了 spec 自己的主机（host 失败换 registry 无意义）、纯 registry spec 的失败永远可换。链在每次重试前先还原本轮开始时捕获的文件，否则失败尝试留下的半写状态会成为下一次尝试的起点。

**不测延迟、不做粘性回退**，理由见 `docs/handoff-plugin-install.md` §4。

## 16. 用户自定义扩展

用户自定义扩展走运行时发现：插件目录被扫描后即可用，不需要进入 Loader 树。

| 能力 | 机制 | 依据 |
|---|---|---|
| 本地未发布插件 | `PluginManager.link(path)` 建符号链接；`PluginManager.install` 支持 path/tarball 形态 | `extensibility/plugins/management/manager.ts:917` |
| 装完即生效 | 是——`getAllPluginExtensionPaths` 运行时发现 | `extensibility/extensions/loader.ts:1012-1015` |
| 按组件开关 | `extensions.setComponentEnabled`，粒度 `<plugin>/<component>` | `daemon/services/extension-service.ts:601` |
| 整包启停 | `plugins.setEnabled` → `settings.disabledExtensions` | `daemon/server.ts:1928` |
| 关掉整个发现层 | `disableExtensionDiscovery`，已用于 compress/session、security/coordinator、commit/agentic | `extensibility/extensions/loader.ts:950-955`、`compress/session.ts:61`、`security/coordinator.ts:265` |
| profile 隔离 | `~/.musepi/profiles/<name>/agent/`，含 sessions/MCP 凭据/兼容性豁免/扩展加载 | `discovery/builtin.ts:72-73`、`mcp/oauth-flow.ts:26-30` |

`Extension` 接口为每个注册面各持一个独立通道（`extensibility/extensions/types.ts` 的 `Extension`），每条各自加载与卸载；通道数会随注册 API 增加而变，故不复述具体数字，以该接口为准。

### 整包条件启停尚未支持

`disabledExtensions` 是静态 id 列表，没有表达式求值，所以「这个包只在 desktop profile 下启用」不可表达。兼容层读取外部插件清单时按常见形态求值（比较 profile 名、判断环境变量存在性）并写入 `disabledExtensions`；求值不了的表达式显式报「无法翻译」而非静默忽略——静默忽略会让一个本该禁用的插件被装载。

把扩展系统改成声明式 Loader 树能补上这一维，但会改掉「插件是运行时发现的」这个前提，代价大于收益。

## 17. Claude Code 兼容面

Claude Code 兼容覆盖插件目录、配置目录、指令文件、skills、slash commands、hooks、自定义工具、MCP、marketplace、LSP 与 settings 十一个面：

## 17a. 第三方 Cordis 插件适配

生产插件管理器默认合并 `superpowers-dev`（`obra/superpowers`）与 `googlechrome`（`GoogleChrome/modern-web-guidance`）目录，让 Superpowers 和 Modern Web Guidance 无需先添加 marketplace 即可见。内置目录只提供元数据，不自动下载、安装或启用插件；用户显式安装后才获取包。同名用户目录优先，其余自定义目录保留。两个条目使用与目录版本一致的远程品牌图标，未安装时也可显示。

`MarketplaceManager` 在安装缓存复制完成后调用 `compat/third-party-cordis.ts`：只修改安装器拥有的缓存 `package.json` 和适配入口，不编辑上游源目录。版本刷新、按 scope 升级、runtime link、启停状态与 Cordis mount/dispose 继续由原管理器负责。适配器还读取 `.codex-plugin/plugin.json` 的 `interface.logo`，仅将缓存内已存在的资源写为 `musepi.icon` 的 `file://` URI；路径逃逸与缺失资源继续使用默认回退。

- `superpowers` 的 `musepi` 声明指向其现有 `.pi/extensions/superpowers.ts`，保留 `pi` 声明与 bootstrap/context 行为；不会生成替代实现。
- `modern-web-guidance` 在缓存的 `cordis/index.ts` 注册同名虚拟技能和 `modern_web_guidance` 工具。工具接受 `operation: "search" | "retrieve" | "list"`、可选 `query` 与 `skillVersion`；search/retrieve 必须有 query。包内存在 `modern-web.mjs` 时直接调用，否则使用 `npx -y modern-web-guidance@<缓存 package.json 的版本>`（Windows 为 `npx.cmd`），不使用 `@latest`。60 秒超时，输出上限 256 KiB，非零退出显式失败；调用方取消、超时或输出超限都会终止子进程。适配入口无外部运行时依赖，可从任意缓存路径加载。

`marketplace.detail` 与安装共用源码准备和持久化克隆。首次读取详情时按需获取源码，后续读取复用磁盘缓存，不安装或启用插件；返回显示名、完整介绍、图标、能力与按名称排序的技能 frontmatter。`marketplace.list` 额外返回活动安装的 `enabled`，详情页据此通过 `plugins.setEnabled` 启停。

适配按插件名显式选择，目前仅覆盖上述两个已审查包；其他 Agent 插件格式不会自动推断或转换成 Cordis 插件。

## 17. 模块身份契约：共享实例 vs 重新求值(2026-10-18)

插件的**模块实例**有两个互相排斥的诉求，而 Bun 只提供两种行为、没有第三种：

| 写法 | 行为 |
|---|---|
| `import(path)` | 命中 ESM 缓存，返回**已存在的实例** |
| `import(path?tag)` | 重新求值，返回**新实例** |

实测确认(`?t=1` 与 `?t=2` 是两个不同对象)，也印证了本文件的既有结论：裸
`file://` 加查询串**不能**击穿缓存，必须用 raw path。

### 两个语义各自的用途

- **首次装载必须共享实例。** 会话装载、`ext.call` 的 artifact compiler、cordis
  宿主级装载是三条独立入口；若各自 import 一份，模块级状态就有三份。真实缺陷：
  插件在一个实例上捕获了会话的 `ExtensionContext`，而它的 RPC 在另一个实例上
  读同一个模块变量，读到 `null`。
- **重载必须重新求值。** 磁盘上新字节不重新求值就永远不生效——那是 HMR 的前提。

### 落地方式

`loadLegacyPiModule(path, { fresh })`：

- `fresh` 缺省 → 不带查询串，取进程内同一实例
- `fresh: true` → 附加单调 `?mtime=` 标签，重新求值

调用方约定：**只有显式重载传 `fresh: true`**，其余一律缺省。已接线的重载点：

- `ExtensionRunner.reloadExtension()`(会话内 HMR)
- `CordisDynamicExtensionRuntime.reloadPlugin()` 与句柄 `reload()`(宿主级)

### 顺带去掉的 bundled 特判

原先 `isBundledPluginPath()` 给 `src/bundled-plugins/` 下的插件开第二条装载语义
(裸 `import`、不做源码图快照)。`discovery/builtin.ts` 的注释自陈「a bundled unit
is a package the distribution ships, **not a separate kind of thing**」——措辞与
实现矛盾：随发行版交付不是「另一种插件」。该分支已删除，内置与用户插件走同一条
`loadLegacyPiModule`；代价是首次装载多一次源码图快照，换来的是**单一插件身份类别**。

**回归锚点**：`packages/coding-agent/test/extension-module-identity.test.ts`
四条——两次独立装载只求值一次、`fresh` 重新求值、编辑后 `fresh` 拿到新字节而普通
装载仍取旧字节、形似 bundled 目录的路径不再有第二类语义。

## 18. `ctx.effect` 属于所有插件，`ctx.state` 已删除（2026-10-24，2026-12-10 更新）

`effect` 与 `state` 的差别不在“进不进 cordis”，而在**有没有可挂的生命周期对象**：

| 原语 | 依赖 | 现状 |
|---|---|---|
| `ctx.effect(cleanup)` | 归属调用点的 Cordis fiber | `apply` 里注册归扩展 fiber（卸载/重载执行）；会话处理器里注册归会话 fiber（会话结束执行）；无 fiber 的旧式装载回退到实例账本 |
| `ctx.state` | 一个随卸载清空的 fiber 作用域存储 | 谁都没有：Track A 收敛到闭包，Track B 的 `ExtensionAPI.state` 随其余 MusePi 专有动词一并删除 |

账本按 `Extension` 实例存放，所以“谁来回收”不再是 cordis 独占的问题：bundled 宿主插件（如 `musepi-hmr` 的 watcher）在宿主装载器 reset 时被回收，会话扩展在 runner 收尾时被回收。`effect` 返回 disposer，可单独撤销一条登记而不卸载整个插件。

插件卸载只走一个入口：effects、事件监听 disposer 与 state 一起清空，任何一条卸载路径都不会漏掉监听；会话停止只执行 effects，因为 runner 可能复用，监听要留到真正卸载。

`ctx.effect` 的归属跟随调用点（与 dsh 一致）：在 `apply` 里注册的清理归扩展 fiber，卸载/重载时执行；在 `session_start` 等会话处理器里注册的归会话 fiber，会话结束即执行。没有 fiber 的旧式装载仍用实例账本，卸载与会话停止都会执行。

会话级监听用 `ctx.session.on(event, handler)`（dsh 的 `agent.ctx`）：作用域是一个真实的 Cordis fiber（`eventBus.inject`），监听登记进 fiber 的 effect 账本，由 fiber 销毁回收，没有旁路账本。作用域在 `session_start` 派发前打开、会话收尾时销毁，监听不会带到下一个会话；`session_start` 重放（插件重载后的 `refreshSessionStart`）会先销毁旧 fiber 再建新的，所以只重注册、不叠加。`ctx.on` 仍是实例级（活到插件卸载），两者分工与 dsh 的 `ctx.on` / `agent.ctx` 一致；会话外 `ctx.session` 为 `undefined`，插件必须按可选处理。

与 dsh 的隔离手段对比：dsh 的插件实例挂在宿主 loader 的 fiber 上（`app-boot` 的 `ctx.plugin(Loader)`），一个宿主总线服务多个 agent，所以派发要带 scope 载体（`scopeTarget` + Cordis `Context.filter`）把监听过滤到对应 agent；只有确实需要 per-agent 实例时才在 `agentCtx.plugin(...)` 里装子插件（如 ACP 的 MCP client）。MusePi 现在采用同一机制：会话作用域归 runner，派发携带 carrier，`Context.filter` 只放行「无标签（实例/宿主级）」与「本会话」的监听，所以一个事件总线可以同时服务多个会话而不串台；同一 runtime 同时服务多个活跃会话时，实例级监听按设计接收全部会话事件。插件实例若要跨会话共享，还需把 prompt 贡献与 effect 等会话级注册迁到会话作用域——那是下一步的契约迁移。

实例级监听同样归 fiber：每个扩展装载时在自己的 Cordis fiber 里执行 `apply`（`eventBus.inject`），`pi.on` 登记的监听进该 fiber 的 effect 账本，重载、卸载、回滚只需 `fiber.dispose()`；`eventListenerDisposers` 列表只用于精确计数和没有 fiber 的装载路径，不再承担所有权。

Prompt 贡献与会话绑定：`ctx.promptHost` 只在 `session_start` 之后的会话处理器里可用，`apply` 里读到 `undefined`；核心提示词插件（browser / computer / delegation / file-tools / host-integrations / lsp）都改为在 `session_start` 注册，因此共享实例不会把一个会话的段落带给另一个。服务与内存后端 provider 属于插件实例：`start` 在装载时执行一次，`stop` 只在卸载/重载时执行，某个会话结束不会停掉它们。`pi.state` 与 `pi.events` 同样是实例级，需要会话状态的插件自行按会话 key。

装载复用：同一 `(cwd, 插件入口集)` 的多个会话共享一套插件实例与 runtime（`loadSessionPluginsCached`）。cwd 进 key 是因为插件在 `apply` 时捕获它；会话各自的监听、提示词贡献与 effect 由会话 fiber 承担，派发按会话过滤。`fresh: true`（HMR 重载）与 CLI 预加载路径不经过缓存。

会话内重载或移除某个扩展时，当前 generation 标记为 retired：新会话装载新 generation，仍在使用旧实例的会话保有一份，最后一个会话释放时才销毁（与 dsh 的 preset generation 引用计数一致）。

Preset 组合同一套规则：同一 runtime 上同一 preset 只挂载一次，会话通过租约加入，定义变化时当前 generation 退役、最后一个会话释放后销毁。Preset 插件的实例级监听带 preset scope 标签，派发只投给加入该 preset 的会话；会话级注册（`ctx.promptHost`、`ctx.session.on`、会话处理器里的 `ctx.effect`）仍按会话作用域工作。切换 preset 只退出租约，不会销毁其他会话仍在使用的实例。

选择的 dsh 形状 API：`agentPresets.list` 合并三处声明——文件 preset、profile preset、扩展贡献的 mode（宿主级注册表：任何一次装载都会登记；daemon 启动时按 cwd 与工作区注册表中的所有根目录预加载，并复用会话插件缓存，所以无需活跃会话即可列出；同 id 时文件优先），每项带 `source: file | profile | extension`；`agentPresets.read` 对文件 preset 返回磁盘 YAML 原文，对 profile/extension 返回序列化文档（动态 prompt 文本显示为 `<dynamic>`）；`agentPresets.select` 切换并把选择写入会话头，历史会话直接持久化。选择成功后在会话的 Cordis 总线派发 `agent-preset/selected`（`{ sessionId, agentPreset }`，清除时为 `null`），preset scope 与会话级监听都能收到。会话头字段沿用 `modeId`（resume 已经读它）；`AgentSession.getAgentPreset()` / `selectAgentPreset()` 是 dsh 命名的访问器。解析同样走宿主注册表兜底：即使当前会话的发现没有装载声明该 preset 的扩展，创建会话或 `setMode` 也能解析到它——与 dsh 的全局注册表一致，列表里出现的 preset 不会因为换了工作区就选不了。

**Chat 与 Minimal 预设工具契约（模板修订 24）：** 内置 `chat` 预设保留 `bash`、`ask` 与 `web_search`（以及压缩），内置 `minimal` 预设保留 `inspect_image`、`bash` 与持久终端家族。两者都在 `settings["tools.allow"]` 中声明这份保留集，它是会话级硬白名单：不在名单里的工具不会进入模型活跃工具表、不会挂载到 `xd://`、不能在 `run_code` 脚本（包括 `code-only` 档）中调用，也会从 `getToolByName`/工具列表中隐藏；未来新增的内置工具默认就不会进入窄预设，无需改动这两个预设。`tools.allow` 与 `tools.disabled` 叠加生效（白名单允许的工具仍可被拒绝表挡住），完全不设白名单表示全量工具面（`work` 预设与普通会话保持不变）。预设校验（`resolveMode`/`validateMode`）要求 `tools.allow` 出现时必须是非空、无空白、无重复的工具名数组。修订 24 取代拒绝表：未编辑的修订 22/23 `chat`/`minimal`（及更早的拒绝表修订）经字面量 `LEGACY_TEMPLATES` 快照自动升级（`LEGACY_TEMPLATES[22]` 与 `LEGACY_TEMPLATES[23]` 保存最后两份拒绝表形态，其中修订 23 已不再点名 `workflow`），用户编辑过的文件保持原样，其 `tools.disabled` 拒绝表继续生效。

`state` 没有同步放宽，最终被删除：它要求一个卸载即清空的作用域，而 legacy 扩展按模块级变量写，拿到一个“看起来能用”的 state 只会让两份实例各自持有一半状态。`ExtensionAPI` 上不再有 `state`。

### 写插件时怎么选

- 打开定时器、监听器、子进程、watcher → 用 `ctx.effect(() => () => cleanup())`，所有形态都可以。
- 需要随插件卸载清空的可变状态 → 收敛到插件闭包里（一个 fiber 一个实例）。

### 两条轨道拿到的 `ctx`（2026-12-10）

装载管道按入口**形状**决定交出哪个对象，不按目录分：

| 入口形状 | 拿到的对象 | 可用面 |
|---|---|---|
| cordis 入口（`apply(ctx)` 的三元组、`class extends Service`） | 真正的 Cordis `Context` | `ctx.get(name)`、`ctx.effect(() => disposer)`、`ctx.on`、`ctx.session.on` |
| legacy 工厂（`export default function (pi)`） | `ExtensionAPI` façade | 上游 Pi/omp 的平铺动词、`pi.typebox`；façade 同时提供 `pi.commands.register` 等命名空间与 `pi.get(name)`（拿不到时为 `undefined`，不抛错） |

所以同一个 `apply(ctx)` 源文件在两条管道里的形状不同：插件管道（host、dynamic、bundled host）给 Context，会话扩展管道给 façade。插件在自己 `provide` 里声明的名字注册在它自己的隔离作用域里；消费方读总线上的占位服务，占位服务转调宿主服务表——提供 `hmr` 的宿主插件与注入 `hmr` 的其他插件因此能在同一棵树上共存而不撞名。

注册面已按 dsh 的颗粒度全部服务化：`tools`、`commands`、`settings`、`systemPrompt`、`slots`、`rpc`、`subagents`、`workingDirectory`、`magicKeywords`、`memory`、`flags`、`providers`、`search`、`skills`、`compaction`、`skins`、`destinations`、`ui`、`files`、`services`、`modes`、`designSystems`、`mediaProviders`、`sessionActions`、`toolManagement`、`agent`、`session`、`hmr`。其中 `ui` 收拢渲染面（消息渲染器、思考渲染器、composer 形状、通知通道、主题 token、状态栏段），`files` 收拢写入/删除 fallback，`services` 收拢插件自己的后台服务，`flags.get` 读有效值，`agent` 收拢模型/思考等级/service tier/会话名。仍只在 handler ctx（`ExtensionContext`）上提供的是会话交互面：`exec` 需要显式 cwd，UI 提示与异步任务由 handler ctx 给出 —— 它们本来就需要活跃会话或宿主 UI。

**插件装载只接受 cordis 入口。** `mountPlugin` 对 `export default function (pi)` 返回结构化 `entry-shape`，不再为它构造适配对象；会话装载按入口形状分流：cordis 入口走插件管道，foreign 扩展走兼容装载器（`extensions/loader.ts`，它提供 `pi` 适配器）。因此插件管道只有一套 API（`Context` + 服务），适配器只存在于兼容底座内部，其命名空间在有 fiber 上下文时也解析到同一批服务。

## 18. 插件 UI 模块的 `apply(ctx)` 生命周期(2026-10-24)

插件的**编译产物**(`ui/*.tsx`,daemon 用 `bun.build` 编译后经 blob 导入)除
`export default` 组件外,**可以**再导出一个 `apply(ctx)`:

```ts
export default function Panel(props) { ... }   // 必选:挂到插槽里的组件

export function apply(ctx: PluginClientContext): void {   // 可选:模块级装配
  const style = document.createElement("style");
  style.textContent = MY_CSS;
  document.head.appendChild(style);
  ctx.effect(() => style.remove());          // 卸载/重载时跑

  const events = new EventSource("/api/my-plugin/events");
  ctx.effect(() => events.close());
}
```

### `PluginClientContext`

| 成员 | 含义 |
|---|---|
| `effect(dispose, label?)` | 登记一次拆卸。**逆序执行**(后装的贡献可能依赖先装的) |
| `signal: AbortSignal` | 本模块被取代/卸载时中止;交给 `fetch`/`EventSource`,不要手工跟踪生命周期 |
| `slot: string` | 挂载到的插槽(`conversation.input.model`、`settings.section` …) |
| `extensionId: string` | 产出该组件的扩展入口路径 |

### 为什么必须存在这条缝

**只写 `export default` 的组件没有泄漏问题**:它的样式/订阅都在 `useEffect` 里,
React 卸载时会跑清理。漏的是**模块级**贡献:

- 一份全局样式表(每插件一份,不是每渲染一份);
- 跨面板共享的一条 EventSource;
- window 级监听。

重载会换掉整份编译产物、旧模块**永远不会再被求值**——它装下的东西就留在
document 里直到窗口关闭。症状是「改一次 UI 就多一份样式」「旧连接一直开着打
一个已不存在的模块」。

### 宿主保证

- `apply` 在组件挂载**之前**被调用一次;
- 拆卸在**下一次加载之前**跑(重载/卸载都算),因此旧 `<style>`/连接先清掉;
- 每次加载都是**全新** `ctx`(全新 signal)——复用一个已中止的 signal 会让新模块
  的每个请求立刻失败;
- 没导出 `apply` 的模块**行为完全不变**(纯组件是常态)。

### 验收

`desktop-app/test/plugin-client-lifecycle.test.tsx` 驱动**真实**的
`SlotComponentMount`(blob 导入真实代码 → 挂载 → 卸载),断言 document 里的
`<style>` 数量、模块收到的 abort、以及 disposer 顺序。**不要**写「复现宿主步骤」
的测试——那会在宿主坏掉时照样通过。

## 19. 编译插件的冻结宿主模块表(2026-11-03)

编译后的组件是独立 ESM bundle：没有被 external 的应用 import 都会复制进 bundle，其中也包括承载 **React context 或模块级状态** 的模块。副本一旦分叉，行为就静默走偏：打包的 `prompt-dialog` 读自己那份默认 context，`confirm` 不弹窗直接返回 `false`；打包的 toast store 到不了宿主的提示层；打包的 floating-menu 自带第二个 mutex，两个菜单可以同时打开。纯 helper 被复制无害，承载身份的模块被复制就是行为缺陷。

身份是共享同一实例的最严格理由，但不是唯一理由：共享渲染器若拖着一整套重依赖（transcript/markdown 的 math + diagram 栈、brand icons → `@lobehub/ui`、头像 → Aora engine、locale 字典），不共享就会在每个编译插件里重新打包一份。宿主也把这类实例放进表里——见下面表格末尾几行。

### 单一权威

`packages/collab-proto/src/extension-host-modules.ts` 拥有这张表：

```ts
export const EXTENSION_HOST_MODULES = [
  { key: "prompt-dialog", path: "lib/prompt-dialog" },
  { key: "action-toast", path: "lib/action-toast" },
  { key: "client-core", specifier: "@musepi/client-core" },
  { key: "i18n", specifier: "@musepi/client-core/src/i18n" },
  …
] as const satisfies readonly ExtensionHostModuleDeclaration[];
```

`path` 按归一化后缀匹配任意深度的相对 import（`../lib/x`、`../../lib/x`，带不带扩展名、正反斜杠均可）；`specifier` 精确匹配裸包 import。每个条目只声明一条规则。`ExtensionHostModuleKey` 是全部 key 的联合，`matchExtensionHostModule(request)` 把一条 import 解析成一个 key；返回 `undefined` 表示「留在插件 bundle 里」。

### 编译器

daemon 侧 artifact compiler（`packages/coding-agent/src/daemon/extension-artifact-compiler.ts`）对每条解析后的 import 查这张表。命中即替换为读取 `window.MusePiHostModules[key]` 的 shim，**宿主模块源码不进入 bundle**。表或 key 缺失时 shim 在导入阶段抛错，宿主没有发布契约就立即失败，而不是拿着旧副本继续跑。未命中的 import 照常打包，包括 `lib/leaf-walk` 这类纯 helper。React 与 React DOM 仍走各自到 `window.MusePiReact*` 的映射。

编译产物落在磁盘（`~/.musepi/cache/extension-artifacts`，可用 `MUSEPI_EXTENSION_ARTIFACT_CACHE` 改位置），并按 `apps/*/src` 与 `packages/*/src` 下的最新 mtime、以及入口自身的 mtime 与大小校验。刚启动的 daemon 因此直接沿用上一个进程编译的结果，而不是重建整套组合；任何源码改动都会让可能包含它的产物全部失效。写缓存是尽力而为：目录不可写只意味着启动慢一点，不会让编译失败。

投递按资源进行。传 `delivery: "url"` 的调用方（桌面端）拿到的是每个模块、每个组件样式表各一个 URL，而不是字节本身：daemon 把它们发布在 loopback 构件原点上——`GET /extensions/artifacts/<key>`，`cache-control: no-cache`、内容 ETag、`If-None-Match` 命中回 `304`，带 `file://` 壳需要的 CORS 头与各自的 content-type——槽位只取它即将挂载的那一份。原点端口记录在 `~/.musepi/run/artifacts.port` 并复用，资源 URL 因此能跨 daemon 重启存活，渲染端做的是复验而不是重新下载。不传该参数的调用方（中继传输、兼容壳）仍收到内联代码。key 按内容带 rev（`<kind>-<identity>-<rev>`，即 dsh 的"rev 标识期望代码、URL 只选不可变投递资源"模型）：相同字节跨重启保持同一 URL，字节变了换新 URL，发布新 rev 时原点上该槽位的前任 rev 条目随之清理。渲染端每个 rev 只物化一次（`importCompiledModule` 按 URL 或内联源码作键、前任在替换时逐出），解析出的组件同步缓存，重挂载同一帧渲染；`apply()` 仍每次挂载运行。
构件集的共享 chunk 在采纳前做过测量：把 19 个入口一次性 `splitting` 构建得到 379 个产物、合计 33.5MB，而逐入口产物合计约 40MB——只有约 15%，因为重库按表面分布（侧栏是 chart/mermaid/katex，聊天是 konva/xterm/katex），样式表也仍是逐入口。这点收益不足以把投递契约改成 chunk 命名空间。

宿主也可以把自己的插件界面在构建期产出，而不是让 daemon 在启动时编译。`apps/desktop/scripts/build-plugins.ts`（应用的 `build:plugins`）用 daemon 同一份 `componentBuildConfig` 编译第一方插件声明的每个表面——`page.tsx`、`rail.tsx`、`settings.tsx`、`host.tsx`，以及 bundled 插件的 `ui/*`——产出 `dist/plugins/<plugin>-<file>.js` 与清单。daemon 通过 `MUSEPI_PLUGIN_ARTIFACTS` 读取清单：清单仍然描述当前输入（入口 mtime 与大小、工作区源码 stamp）时直接提供该文件，覆盖不到的（第三方插件、构建后又改了源码）回退到即时编译。这一层纯粹是构建期优化：不改变任何契约，清单缺失或过期走的就是原来的路径。
同一趟构建还会提取每个插件的槽位声明，daemon 因此可以直接用构建产物拼出界面，而不必在首次注册表调用时装载每个插件的模块图。

### 渲染端

`apps/desktop/src/lib/host-modules.ts` 是 key 到实例的唯一绑定处：

```ts
const hostModules = {
  "prompt-dialog": promptDialog,
  "action-toast": actionToast,
  …
} satisfies Record<ExtensionHostModuleKey, unknown>;
```

`satisfies` 让「契约有条目但渲染端没绑定实例」和「渲染端多出契约没有的 key」都变成类型错误。`exposeHostModules()` 在编译组件挂载前把表发布为 `window.MusePiHostModules`。旧的 `window.MusePiPromptDialog` 与 `window.MusePiManagedBrowserHost` 保留为同一批命名空间对象的别名，已编译的 bundle 继续读到宿主状态。

`slot-host` 是唯一自注册的条目，而不是由 `host-modules.ts` 反向 import：`slot-host.tsx` 已经 import `exposeHostModules` 来安装浏览器桥，若表再 import 它就会形成循环。它在模块加载时登记自己的命名空间，应用在任何编译组件挂载前 import 它。

这个条目发布的是命名空间，改写后按属性读取：`slotHostBindings` 里缺一项，插件调用处就是 `undefined`，组件在首次渲染时抛错而不是在导入阶段失败。因此插件可能 import 的每个导出都必须登记；React 是唯一例外，它经 `window.MusePiReact*` 下发。`test/host-modules.test.ts` 保证模块导出与这张表一致。

直接从 client-core 导入 slot 模块的编译表面（`@musepi/client-core/src/lib/slot-host-engine`、`slot-registry`、`slot-core`）经各自的 key（`slot-host-engine`、`slot-registry`、`slot-core`，在 `host-modules.ts` 中绑定到与 shim re-export 相同的模块实例）拿到各自模块的命名空间；扁平的 `slot-host` 命名空间只对应 `lib/slot-host` 写法。一个 key 对应一个发布命名空间：四条 import 写法共用一个 key，会让四个不同模块身份读同一个对象。

### 当前条目

| Key | 应用模块 | 必须共享的身份 |
|---|---|---|
| `prompt-dialog` | `lib/prompt-dialog.tsx` | prompt/confirm 的 React context |
| `managed-browser-host` | `lib/managed-browser-host.ts` | 受管浏览器宿主 store |
| `action-toast` | `lib/action-toast.ts`（re-export `client-core` 的 store） | toast 列表与订阅者，桌面与 peer/mobile 共用 |
| `file-workspace` | `lib/file-workspace.ts` | 文件预览缓冲区 |
| `floating-menu` | `lib/use-floating-menu.tsx` | 模块级菜单 mutex |
| `update-ux` | `lib/update-ux.ts` | 更新提示/对话框共享的标志位与订阅者集合 |
| `tooltips` | `lib/tooltips.ts` | 提示气泡元素、计时器与 hover/focus 状态 |
| `slot-host` | `lib/slot-host.tsx`（桌面 shim：re-export client-core 的 slot 模块并组装桌面专用 bindings） | shim 的扁平 bindings 命名空间，供应用相对 import 使用；宿主与每个插件共用同一实例 |
| `slot-host-engine` | `@musepi/client-core/src/lib/slot-host-engine` | 挂载引擎、同步组件缓存与 slot 契约常量 |
| `slot-registry` | `@musepi/client-core/src/lib/slot-registry` | 扩展注册表订阅与 slot hooks |
| `slot-core` | `@musepi/client-core/src/lib/slot-core` | 纯槽位选择（列表合并、chain 选举、按 kind 挑选） |
| `monaco-runtime` | `lib/monaco-runtime.ts` | `monacoPromise`、全局 `MonacoEnvironment` 与 worker 工厂：所有编辑面共用一份 Monaco 实例与一套 worker |
| `monaco-lsp` | `lib/monaco-lsp.ts` | LSP `documents`、provider 注册、peek model 与编辑器 opener：宿主与所有插件共用一套 LSP 运行时与 provider 集合 |
| `voice` | `lib/voice.ts` | 活跃 TTS/听写会话、播放上下文与停止/恢复句柄：音频状态与取消操作不能跨 bundle 分叉 |
| `panel-maximize` | `lib/panel-maximize.ts` | 最大化标志、订阅者与动画注册表：宿主和每个插件观察同一个面板最大化状态 |
| `suggestions` | `lib/suggestions.ts` | 建议贡献者、存储与订阅：用户维护的建议在宿主和插件之间保持同一份 |
| `scrollbar-skins` | `plugins/ui-theme/skins.ts` | 贡献/导入/内置皮肤目录：`ui-theme` 设置卡写入，编译后的 `shell.overlay` 轨读取同一份 |
| `client-core` | `@musepi/client-core`（裸包） | 整个 client-core 命名空间：其中的 React context 与模块级状态 |
| `i18n` | `@musepi/client-core/src/i18n`（裸包） | `t` / `setLocale` 共用的 locale 注册表 |
| `transcript` | `components/transcript/Transcript` | transcript 渲染器；不共享时它背后的 markdown/math/diagram 栈（katex、mermaid）会进入每个插件产物 |
| `transcript-markdown` | `components/transcript/Markdown` | markdown 渲染器与同一套栈，亦经 tool-render 注册表到达 |
| `model-brand-icon` | `components/model-brand-icon` | 品牌图标查找；其 `@lobehub/icons` 条目会拉入 `@lobehub/ui` 桶 |
| `source-glyph` | `components/source-glyph` | 外部来源品牌图标；import `@lobehub/icons` 桶 |
| `i18n-use-locale` | `@musepi/client-locale/use-locale`（裸包） | locale hook 与字典 store（插件内副本原本还各有独立的 locale 状态） |
| `composer-agent-avatar` | `@musepi/client-ui-composer/src/composer/AgentAvatar`（裸包） | agent 头像组件；它的 preset import 会触及 Aora engine |
| `composer-avatars` | `@musepi/client-ui-composer/src/composer/avatar-presets`（裸包） | 兄弟 UI 包按包 specifier 引用的头像预置 |

复制一份 `monaco-runtime` 会各自设置 `MonacoEnvironment` 与 worker 工厂，不同 bundle 的编辑器因此加载出多份 Monaco。复制一份 `monaco-lsp` 会各自持有 document 表、provider 注册与 peek model，诊断、跳转和 peek 窗口会落在不同的文档状态上。两者都必须经表解析，插件编辑器才能与宿主共用同一套运行时。

### 身份与纯 helper 的界限

`client-core` 与 `i18n` 是裸包条目而非路径条目。模块身份——React context、模块级状态、`client-core` 命名空间本身——经 `MusePiHostModules` 共享；翻译则走宿主 locale 服务：`@musepi/client-core/src/i18n` 与 `@musepi/client-core` 指向同一个模块实例，因此插件里 `setLocale("zh-CN")` 会改变宿主 `t` 的返回值。

不要给叶子 helper 加条目：`@musepi/client-core/src/lib/<helper>` 这类子路径既不承载身份也没有重依赖栈，继续打包。裸包按精确匹配，import 必须与表中写的一致——`@musepi/client-core/src/i18n/index.js` 是另一条请求，不会命中，并会打包出第二份 locale 注册表。

client-core 包内以 `../i18n/index.js` 等相对形式引用 i18n 时，同样归到同一个宿主 `i18n` 服务，因为这里的身份由 importer 的位置决定；非 client-core 的 importer 不受影响，其 `../i18n` 仍是自己的副本。

### 新增共享模块

只有 **身份必须共享**，或该模块是会在每个插件产物里整份重复依赖栈的共享渲染器时才加条目；没有跨模块状态的叶子 helper 继续打包。

1. 在 `EXTENSION_HOST_MODULES` 加 `{ key, path }` 或 `{ key, specifier }`。
2. 在 `apps/desktop/src/lib/host-modules.ts` 引入该模块，并按同一 key 映射；两边不一致时 `satisfies` 约束会报类型错误。
3. 扩充编译器测试，证明该 import 解析到 `window.MusePiHostModules[key]` 且 bundle 内没有本地标记；扩充运行时测试，证明该 key 已发布且绑定了实例。
4. 更新本文档与 changelog。

每个条目都是宿主 ABI：删除或改名会让已编译的 bundle 在导入时抛错，而不是退回副本。

`apps/desktop/test/host-module-state-guard.test.ts` 负责完整性：`src/lib` 下任何包含 `createContext(...)` 调用的模块都必须有契约路径，已知状态模块还必须同时有路径与已发布实例。新增 React context 模块在登记前会让该测试失败。

**回归锚点**：`packages/collab-proto/test/extension-host-modules.test.ts`、`packages/coding-agent/src/daemon/extension-artifact-compiler.test.ts`、`apps/desktop/test/host-modules.test.ts`、`apps/desktop/test/host-module-state-guard.test.ts`。

## 20. 提示词区块：注册表、composer 与来源生命周期（2026-11-03）

`PromptComposer` 现在委托给具名注册表。既有调用方继续使用 `add`、`removeBySource`、`clear`、`size` 与 `compose`；新代码可直接使用注册表：

```ts
import { PromptComposer, PROMPT_ORDERS } from "@musepi/pi-coding-agent/prompts/composer";
import { PromptRegistry, PromptRegistryError } from "@musepi/pi-coding-agent/prompts/registry";
import { resolvePromptOrder } from "@musepi/pi-coding-agent/prompts/orders";
```

扩展继续使用 `pi.registerPrompt({ name, order, text })`。composer 为每份贡献记录来源：`registerPrompt` 为 `ext:<扩展 id>`，预设的 `prompt` 为 `mode:<预设 id>`，设置 `prompt.sections` 为 `user`，会话每次重建时解析的宿主区块为 `design-system`、`asset-policy` 与 `ext:inventory`。

### 函数文本

`text` 在 `registry.registerSection` 与兼容入口 `composer.add` / `pi.registerPrompt` 中接受 `string | ((context) => string | null | undefined)`。函数在组装时求值，而不是注册时求值，因此每次重建都能读到当前闭包状态。返回 `null` 或 `undefined` 会在本次组装中省略该区块；空字符串仍作为真实区块输出。函数收到组装上下文与 `variable(name)`。会话当前以不带额外键的 `compose(base)` 与 `composeComplete()` 调用，扩展函数文本应读取闭包状态或已注册变量，不要假定宿主字段可用。

### 严格变量需显式 opt-in

先用 `registry.registerVariable(name, resolver)` 注册变量，再在区块文本里写 `{{name}}`。名称匹配 `[A-Za-z0-9_.-]`；每个变量在单次组装中最多解析一次，值会转成字符串。后注册的 resolver 遮蔽先注册者，dispose 后者后恢复前者。在参与插值的区块上，未知占位符或 resolver 返回 `null`/`undefined` 都会抛 `PromptRegistryError`（`unknown prompt variable` / `unresolved prompt variable`），绝不会渲染成空文本。区块文本可调用 `context.variable(name)` 走同一套严格查找。组装上下文的键不会隐式成为变量：未注册的 `{{settingsKey}}` 仍是未知变量。变量不按 source 归属——`removeBySource` 只移除区块；请使用变量自己的 disposer 或 `clear()`。

### 旧有字符串区块

既有字符串区块不是 Handlebars 模板，也不会用会话 context 渲染，仍是字面量文本。旧入口（`composer.add` 与 `pi.registerPrompt`）不做任何插值：即使注册了同名变量，`{{name}}` 也逐字保留。严格 `{{name}}` 插值只适用于通过 `registry.registerSection` 显式注册的区块，或注册表函数文本中的显式查找；在那些路径里，正文若含 `{{...}}` 就必须注册对应名称，否则组装抛错。`composer.add` 不返回 disposer，并沿用旧 Map 语义：同名后一次 `add` 直接替换较早的层，因此移除替换者的 source 不会恢复旧区块。需要遮蔽堆叠、恢复旧层或显式释放的新代码应调用 `registry.registerSection`。

### 顺序、遮蔽与 complete

中央锚点为 `core: 0`、`injection: 25`、`safety: 100`、`project: 200`、`repoContext: 300`；数字 order 继续有效，`resolvePromptOrder` 拒绝未知名称和非有限数字。区块按解析后的 order、再按 name 排序。通过注册表同名后注册者遮蔽先注册者；dispose 后注册者会恢复前一份。最多一个可见区块可设 `complete: true`，它替换整个提示词（`compose` 与 `composeComplete` 都只返回它）。第二个可见 complete 在注册时被拒绝；之后才出现的冲突（例如 dispose 遮蔽层）会被原子拒绝：disposer 或 `removeBySource` 抛错，所有层保持不变，`revision` 不递增。被拒绝的 disposer 不会被消耗，冲突解除后可重试。

### 来源卸载与生命周期

`registerSection` 与 `registerVariable` 返回幂等 disposer。`removeBySource(source)` 删除所有 source 匹配的区块层，只有确实删除时才递增 `revision`；其他 source 的层保持原位。`clear()` 清空全部区块与变量。`revision` 是结构变更的单调计数，`assemble` 期间不变，调用方可在显式刷新前后比较。`size` 统计区块名称而非遮蔽层。空注册表组装为 `{ revision: 0, sections: [], complete: null }`，`compose(base)` 原样返回 `base`——这是兼容性锚点。

扩展 load/reload 按来源重新同步：先移除旧一代，再加入替换实例的区块，提示词不会混合两代内容。忙会话把 reload 推迟到下一个空闲 `agent_end`。mode 热切换使用同一条按来源卸载路径，`design-system` / `asset-policy` 区块每次重建都会重新解析。

### 仅提示词刷新

每次提示词重建都会重新求值函数文本、重新解析变量，并重新运行宿主区块 resolver，再调用 `compose(base)`（`promptComplete` 预设走 `composeComplete`）。`AgentSession.setDesignSystemId` 是仅提示词的实时路径：写入 metadata 键并调用 `refreshBaseSystemPrompt()`，不改变活动工具集，新简报在下一次模型调用生效。扩展 load/reload 会立即重挂 composer 来源，然后调用 `refreshBaseSystemPrompt()`，因此仅提示词扩展（没有工具）无需等待下一次重建即可进入活动会话；忙会话在延迟的 load/reload 排空时执行同样的刷新。composer revision 已计入重建签名，工具集不变时仅区块变化也不会被跳过。同一次 load/reload 产生的工具变更仍走常规工具注册表路径，两条路径都不需要重启会话。

composer 注册表同样不拥有缓存策略或 diff 式运行时消息。

### 会话提示词宿主（PromptHost）

每个会话——主代理与子代理一样——创建一个 `PromptHost`（`packages/coding-agent/src/prompts/host.ts`）；原生插件经 `ctx.systemPrompt.host` 注册四类贡献：`registerSection`、`registerContext`、`registerVariable` 与 `registerTool`。放置有三个维度：`scope`（子 scope 继承全部祖先贡献）、`lane`（同一 scope 内的来源优先级；默认顺序为 `core` < `extension` < `preset` < `session`，靠后的 lane 遮蔽靠前的）与 `owner`（经 `removeByOwner` 整组释放；预设启停、热重载与会话销毁按 owner 释放或重放）。区块、context 与工具区块还声明 `cacheScope`（`prefix` / `snapshot` / `turn` / `request`；区块与工具区块默认 `prefix`，context 默认 `turn`），说明渲染文本可复用多久。变量没有 cache scope。空宿主保持提示词逐字节不变。

区块声明 `interpolate: false` 只跳过文本渲染之后的最终 `{{name}}` 替换——函数文本照常求值，未带该标记的区块维持严格默认（未知或未解析变量即抛错）。承载发现内容或用户/服务器可控文本的区块（项目上下文、运行时附录）以 `interpolate: false` 注册，数据中的 `{{...}}` 序列按字面通过，不会触发严格解析失败。

`registerContext` 已接入每轮投递。SDK 每轮用与 `assemble` 相同的活动工具集和装配上下文调用 `promptHost.collectContext`，`AgentSession` 把每条投递转为隐藏的 `role: "custom"` 消息——`customType` 为 `prompt-context:<name>`、`display: false`——走常规 provider 与持久化管线：模型可见、随会话持久化、时间线不显示。`required: true` 的 context 每轮投递；其余 context 在历史中最近一条同类型消息内容相同时跳过，而这里比较的是活动、resume 或 branch 之后的最新历史副本——续接与分支会话按自己的最新副本去重，不会叠加重复。context 与区块一样支持 `interpolate: false`；`xd://` 设备目录区块用它让挂载设备文本中的花括号按字面保留。会话收集不会推进宿主独立的投递台账：实际历史是唯一去重依据，因此压缩或提示词装配中止后，只要旧副本已不在历史中，后续投递就不会被提前记作“已投递”而抑制。plan/goal/vibe 运行时上下文不走这条通道——它们保留各自的既有 customType（见下）。

六个只读第一方核心提示词包——`delegation`、`file-tools`、`browser`、`computer`、`lsp`、`host-integrations`——在所有会话加载路径自动挂载：预加载会话在会话宿主上重挂它们，子代理与工具受限会话在发现被关闭时也加载它们，完整发现则把它们合并到调用方路径之前。它们的入口只设置标签并注册提示词宿主贡献（工具由单独挂载的组件 entry 提供），按会话挂载、从不全局，路径按解析结果去重，核心包恰好挂载一次。

会话易变上下文按 owner 分割。AGENTS context 文件与工作区树渲染为 `project:context` snapshot 区块，嵌套活动仓库渲染为 `project:active-repo`，两者都归 `session:project-context` 所有，函数文本在每次重建时刷新；custom prompt 布局仍在自己的模板中渲染 context 文件，因此该布局同样每块只有一个 owner。记忆指令、auto-learn 指南、已挂载 MCP 路由指引、MCP 服务器说明与默认用户 append 只经 host-integrations 插件的 `host:runtime-context` 区块渲染（order 250，位于 project 区块 200 与 repo context 300 之间）；宿主在该区块渲染前按名称排序 MCP 服务器说明并施加 4000 字符截断，custom system prompt 下 append 在该模板内渲染、宿主省略自己的副本。

plan/goal/vibe 运行时上下文刻意保持宿主持有的 custom 消息：`AgentSession` 以 `role: "custom"` 持久化它们，因为流式 steer 投递、模式退出 marker 与 resume/branch 去重依赖该消息传输。它们不是 system 区块；"最近已投递副本不再重发、流式进入模式经 steer 持久化的上下文不会产生第二份"的去重也在这条路径上。

日期、cwd、skills/rules、工具清单与 persona/预设数据仍在 `buildSystemPrompt`；不要把提示词面描述成已全部插件化。

**回归锚点**：`packages/coding-agent/test/prompts-registry.test.ts`、`packages/coding-agent/test/prompts-composer.test.ts`、`packages/coding-agent/test/prompts-host.test.ts`、`packages/coding-agent/test/prompt-host-session.test.ts`、`packages/coding-agent/test/prompt-project-context.test.ts`、`packages/coding-agent/src/prompts/{orders,registry,composer,host,store,types,project-context}.ts`、`packages/coding-agent/src/bundled-plugins/loader.ts`。

## 20. 宿主记忆服务（`ctx.memory`）

会话扩展通过 `ctx.memory` 读取当前记忆后端：

| 成员 | 含义 |
|---|---|
| `backend()` | 活动后端 id（`off`、`local`、`mnemopi`、`hindsight`、`sharpshooter`）。 |
| `status()` | 设置页与 `/memory` 读取的同一份结构化状态。 |
| `search()`、`save()` | 后端支持时提供结构化召回与显式写入。 |
| `clear()`、`enqueue()` | 对应 `/memory clear` 与 `/memory enqueue`。 |
| `view()`、`stats()`、`diagnose()` | 对应 `/memory view/stats/diagnose` 的提示词载荷与后端报告。 |

核心记忆系统与扩展代码为同一会话解析同一个后端。宿主半体的记忆插件（工具、命令、生命周期）应调用 `ctx.memory`，而不是导入 `memory-backend` 内部模块；桌面设置页是渲染侧组件，读取 daemon 的 `memory.*` RPC。`"memory"` 同时是 Cordis 插件 `inject` 可声明的宿主服务名；能力通过 `ctx.memory` 暴露，而不是插件 `provide` 的对象。

Cordis 插件可以用 `ctx.memory.registerBackendProvider({ id, create(settings) })` 替换一个后端实现。provider 在内置后端之前解析；同一 id 的第二个 provider 会被拒绝；返回的 disposer 恢复内置实现。扩展卸载或重载时 runner 也会执行该 disposer，被替换的后端不会比插件活得更久。

provider 也可以贡献**新**后端 id，而不仅是替换：`registerMemoryBackendProvider({ id: "mybank", label, description, create })` 注册后 `memory.backend` 接受该 id（`getEnumValues` 合并 provider 注册表），设置选择器以 provider 自己的 label / description 追加该项。插件卸载后选项消失；仍指向该 id 的配置回退到 `off`，不会解析到别人的实现。

`ctx.hmr` 报告宿主级热重载，由 host 作用域的 `musepi-hmr` 包（`provide: ["hmr"]`）经宿主服务注册表提供。它通过真实的 Cordis 事件服务发布 dsh 的事件名：`on("hmr/change", …)` 每批文件变更、`on("hmr/reload", …)` 表示该批的重新装载开始，支持 Cordis 的 `prepend` 顺序与逐监听隔离（`onChange` 保留为别名）。该包自己的 `musepi.config` 经 `apply(ctx, config)` 传入：`debounce`（毫秒）、`base`、`root`（`list` 字段，相对 base 解析；留空则使用原生扩展/插件根）、`ignored`（`list` 字段，叠加在 `.git` 与模块缓存之上）。`list` 是正式配置字段类型：清单声明 `type: "list"` 与 `string[]` 默认值，GUI 以逗号分隔输入编辑，wire 形状始终是 `string[]`。没有 watcher 时（未装载 host 插件、测试）`enabled` 为 false；`onChange(listener)` 每个稳定窗口收到一批 `{ trigger: "watch" | "manual", paths }`，返回 disposer；`reload()` 让当前监听按“文件刚变过”跑一次。`runExclusive(tx)` 让安装/配置写入与重载批次串行，谁都不会看到半应用状态；`getLinked(file)` 返回拥有该文件的入口，`getOuterStack(file)` 给出到入口的 importer 链——两者都来自 loader 的模块图，未挂图时返回空。watcher 是进程级单例——daemon、TUI、ACP、SDK 共用一份——但反应归各宿主：daemon 失效扩展缓存并广播 `extensions.changed`，终端只失效发现缓存，插件自行决定重载对自身意味着什么。监听若不应长于其所有者，用 `ctx.effect(dispose)` 登记。host 插件配置批次会把新的 coerced values 与挂载记录比较，只重载有效配置确实变化的记录；无关配置保存不会选中 HMR，而被选中的不可重载 provider 仍会请求重启。host 的 ensure、reload、reset 共用一条生命周期队列；服务名冲突会拒绝后到的实例且保留原服务、清理其效果，异步 service stop 必须等待完成；替换只有在新实例成功挂载后才提交，失败会保留旧实例并恢复注册，不重放旧 apply。restart 请求在 `restartRequirements` 中去重保留，`restartRequired` 为兼容仍返回最早一项，`acknowledgeRestart` 移除已处理项，dispose 清空全部待处理请求。

`memory.*` 仍是核心契约：每条路由都调用活动后端的成员，插件不能另立方法名。因此替换后端时，`memory.status/view/stats/diagnose/clear/enqueue` 会一起切换。`memory.workspace*` 由可选的 `workspaceDir(agentDir, cwd)` 能力决定：返回目录的后端才拥有设置页文件浏览，未实现的返回 `supported: false` 并拒绝读取或定位，而不是列出属于另一种实现的本地文件。

这是把记忆管理面（设置页、`/memory`、工具、RPC）迁入第一方 Cordis 包的最小 seam。provider seam 已经存在；目前还没有第一方记忆插件注册 provider，因此内置后端仍是默认实现。

## 21. 宿主服务：会话终端、DeepSeek 会话导入、远程设备目录

四项能力以 host 作用域插件包 + client UI 插件包落地，核心仍在 coding-agent 包、插件负责注册与所有权：`sessionTerminals`（`musepi-terminal`）、八个终端工具（`musepi-tool-terminal`）、`deepseekChatImport`（`musepi-deepseek-chat-import`）、`collabDevices`（`musepi-collab-devices`），client 槽位为 `import.deepseek` 与 `remoteAccess.devices`。六字段声明的权威索引见 `docs/capability-seams.md`。决策记录与回归锚点：[adr/2026-12-12-host-services-absorption.md](adr/2026-12-12-host-services-absorption.md)。
