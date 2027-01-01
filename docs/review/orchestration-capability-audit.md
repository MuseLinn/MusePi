# MusePi 能力全景盘点与多 Agent 编排底座收口审计

> 状态：Open Audit（遵循 `.agents/rules/documentation.md`，收口完成后迁出活文档并清理本审计单）
> 范围：`packages/coding-agent/src/`（`tools/`、`slash-commands/`、`modes/`、`presets/`、`task/`、`workflow/`、`eval/`、`irc/`、`bots/`）及对应 `docs/`

---

## 1. 目标四层架构（收口方向）

原则：**能力按层级沉淀，策略按 Lane（Workbench / Bot）裁剪，不把通用运行时做成某一 Lane 的私有品。**

```mermaid
flowchart TB
    subgraph L3U["L3 用户侧入口 (User-Facing)"]
        U1["斜杠命令<br/>slash-commands/builtin-registry.ts"]
        U2["魔法词 & 模式预设<br/>modes/ · presets/"]
        U3["GUI / TUI / 审批卡<br/>client-core · tui"]
    end

    subgraph L3M["L3 模型侧入口 (Model-Facing)"]
        M1["核心工具<br/>BUILTIN_TOOLS (70)"]
        M2["编排工具<br/>list_workflows · run_workflow (待接线)"]
        M3["内置专职子 Agent<br/>scout · reviewer · security-reviewer · sonic · task"]
    end

    subgraph L2["L2 统一编排运行时 (Orchestration Runtime)"]
        O1["Workflow 内核 (workflow/)<br/>phase · parallel · pipeline · agent"]
        O2["待补原语<br/>gate(审批) · handoff(换人) · verifier(验真)"]
        O3["内置高阶模式（薄封装）<br/>/run-workflow · /boost · /swarm · /teamwork"]
    end

    subgraph L1["L1 通用执行与通信底座 (Execution & Messaging)"]
        E1["唯一子 Agent 调度器<br/>task/structured-subagent.ts"]
        E2["消息总线 & 持久化 Board<br/>irc/bus.ts + AgentLifecycleManager"]
        E3["脚本执行器<br/>eval/ + QuickJS WASM (下沉自 run_code)"]
    end

    subgraph L0["L0 隔离、安全与配额底座 (Isolation & Guardrails)"]
        S1["OS 沙箱 (fail-closed)<br/>eval/confinement.ts · @musepi/sandbox"]
        S2["文件/分支隔离<br/>task/worktree.ts · 专属项目目录"]
        S3["统一预算与并发熔断<br/>BudgetGuard (原子预扣 + provider-concurrency)"]
    end

    L3U --> L2
    L3M --> L2
    L3M --> L1
    L2 --> L1
    L1 --> L0
```

---

## 2. 用户侧（User-Facing）全量入口盘点

### 2.1 内置斜杠命令（`slash-commands/builtin-registry.ts`）

| 分组文件 | 已注册命令 | 备注 / 关注点 |
| :--- | :--- | :--- |
| `builtin-modes.ts` | `/security`, `/settings`, `/setup`, `/plan`, `/plan-review`, `/vibe`, `/goal`, `/guided-goal`, `/loop`, `/queue`, `/model`, `/switch`, `/fast`, `/extended-context`, `/computer`, `/vision`, `/prewalk`, `/preset`, `/design`, `/modes` | 模式入口高度密集；`/prewalk`、`/goal`、`/plan`、`/vibe`、`/loop` 与魔法词功能有重叠 |
| `builtin-session.ts` | `/todo`, `/session`, `/jobs`, `/usage`, `/stats`, `/changelog`, `/hotkeys`, `/tools`, `/context`, `/extensions`, `/agents`, `/branch`, `/fork`, `/tree`, `/trace`, `/import-session`, `/login`, `/logout`, `/mcp`, `/search` | 会话查询、分支与观测 |
| `builtin-lifecycle.ts` | `/ssh`, `/new`, `/fresh`, `/clear`, `/drop`, `/compact`, `/shake`, `/handoff`, `/resume`, `/pin`, `/btw`, `/tan`, `/omfg`, `/retry`, `/debug`, `/memory`, `/rename`, `/move`, `/add-dir`, `/remove-dir`, `/dirs`, `/exit` | `/handoff` 仅限 Workbench 手动交接；Bot 侧另有一套 GUI 拦截的 `/new-part`（`/换段`） |
| `builtin-collaboration.ts` | `/advisor`, `/export`, `/dump`, `/share`, `/collab`, `/pair`, `/join`, `/leave`, `/browser`, `/copy`, `/github` | `/advisor` 在 Bot Lane 被硬禁用 |
| `builtin-control.ts` | `/force`, `/live`, `/pause`, `/quit` | 运行时急停与控制 |
| `builtin-marketplace.ts` | `/marketplace`, `/plugins`, `/reload-plugins` | 插件市场与热重载 |

### 2.2 魔法词与输入指令（`modes/`）

| 入口 | 源码位置 | 触发方式与行为 | 状态评估 |
| :--- | :--- | :--- | :--- |
| `ultrathink` | `modes/ultrathink.ts` | 独立小写词触发高思考强度 | Active |
| `orchestrate` | `modes/orchestrate.ts` | 独立小写词注入 `orchestrate-notice.md`（替代旧 `/orchestrate`） | **待收口**：靠软提示词驱动，与后续 `/swarm` 边界模糊 |
| `workflowz` | `modes/workflow.ts` | 独立小写词注入 `workflow-notice.md`（引导批量 `task`） | **重复/易混淆**：与 `workflow/`（TS Dynamic Workflows）重名冲突 |
| `+Nk` / `+Nk!` | `modes/turn-budget.ts` | 回合软/硬输出 token 预算 | Active（并发子 Agent 场景存在透支漏洞，见第 5 节） |

### 2.3 内置 Mode Presets（`presets/builtin-modes.ts` & `plugins/prompt/`）

- 5 个内置 Preset 席位：`work`、`chat`、`ptc`（默认挂载 `code-only`）、`minimal`、`design`。
- 插件目录 `plugins/prompt/` 中另存在 `preset-chat`、`preset-creator`、`preset-design`、`preset-minimal`（需确认 `preset-creator` 是否与 `BUILTIN_PRESET_MODES` 对齐）。

---

## 3. 模型侧（Model-Facing）全量能力盘点

### 3.1 工具词汇表（`tools/builtin-names.ts`）

| 类别 | 数量 | 工具清单 | Lane 归属与状态 |
| :--- | :---: | :--- | :--- |
| **文件与代码** | 7 | `read`, `write`, `edit`, `glob`, `grep`, `ast_grep`, `ast_edit` | Workbench + Bot 通用 |
| **代码智能与调试** | 4 | `lsp`, `debug`, `security_scan`, `checkpoint`, `rewind`（共 5 项含快照） | 通用（部分按环境启用） |
| **脚本与终端执行** | 12 | `bash`, `eval`, `run_code`, `wait_for_script`, `terminal_open/send/read/list/close/signal`, `user_terminal_list/read` | **`run_code`/`wait_for_script` 被锁死仅 Bot `codeMode` 可用** |
| **编排、子 Agent 与进程** | 8 | `task`, `process`, `send_message`, `list_agents`, `check_inbox`, `job_list`, `job_kill`, `job_output` | **`task`/`send_message`/`list_agents`/`check_inbox` 在 Bot Lane 硬禁用** |
| **浏览与桌面控制** | 5 | `web_search`, `browser`, `browser_handoff`, `computer`, `computer_handoff` | 通用（受权限/开关控制） |
| **记忆、知识与技能** | 8 | `memory_edit`, `retain`, `recall`, `reflect`, `learn`, `knowledge`, `library`, `manage_skill` | Bot 强制锁定 `musemem` 后端 |
| **交互、凭据与系统** | 14 | `ask`, `todo`, `notify_user`, `present`, `inspect_image`, `github`, `connector_catalog`, `client_introspect`, `settings`, `request_card/contact/login/one_time_code/secret`, `list_secrets`, `secret_request` | 通用 |
| **办公与邮件** | 9 | `office_render`, `office_convert`, `office_recalculate`, `mail_list/search/read/draft/send/connect` | 按连接器/能力激活 |
| **内置插件工具 (`PLUGIN_TOOL_NAMES`)** | 3 | `widget`, `board`, `run_subagent` | **`run_subagent` 仅 Bot 实验开关可用，与 `task` 双轨重复** |
| **Bot 专属工具 (`BOT_TOOL_NAMES`)** | 19 | `manage_bot_profile`, `message_bot`, `react`, `list_bots`, `create_bot`, `update_bot`, `delete_bot`, `list_bot_templates`, `list_bot_models`, `create_group`, `update_group`, `delete_group`, `leave_group`, `post_to_group`, `bot_history`, `delegate_bot`, `check_work`, `cancel_work`, `ask_delegator` | Bot Lane 注入；其中 `delegate_bot`/`check_work`/`cancel_work` 与 Workbench 任务/IRC 体系重复 |
| **隐藏工具 (`HIDDEN_TOOL_NAMES`)** | 3 | `yield`, `goal`, `think` | `goal` 在 Bot Lane 硬禁用 |
| **未接线工具（Unwired）** | 2 | **`list_workflows`, `run_workflow`**（`tools/workflow.ts:421`） | **已实现、有文档、有单测，但未注册进 `BUILTIN_TOOLS`** |

### 3.2 内置 Subagent 角色（`task/agents.ts`）

共 8 个内置角色：`scout`、`browser`、`designer`、`reviewer`、`security-reviewer`、`librarian`、`task`（`spawns: "*"`）、`sonic`（`@smol` 低推理机械任务）。

---

## 4. Workbench vs Bot 不必要碎片化清单

| 编号 | 分裂点 | Workbench 现状 | Bot 现状 | 收口方案 |
| :---: | :--- | :--- | :--- | :--- |
| **F1** | **安全脚本沙箱** | `eval`（Bun VM / Python 子进程，暴露宿主 `fs`/`fetch`）；`workflow/` 主进程裸 `import()` | `run_code` + `wait_for_script`（QuickJS-ng WASM 零宿主全局沙箱 + `tools.<name>()` 审批代理） | 将 QuickJS-ng WASM 运行时下沉至 L0/L1，同时供 Bot `run_code`、Workbench 安全脚本与 `/run-workflow` 复用 |
| **F2** | **后台子 Agent** | `task/structured-subagent.ts` + `task/detach-spawn.ts` | `bots/lane-policy.ts` 禁用 `task`，另建 `bots/helpers/runtime.ts`（`run_subagent`，上限 4） | 将 `run_subagent` 收编为 `structured-subagent` 的异步托管 profile（带 UI 停止卡与结果回传） |
| **F3** | **通信与委派状态机** | `irc/bus.ts`（内存邮箱 + `AgentLifecycleManager` 休眠唤醒） | `tools/bot-team.ts` + `bots/work.ts`（委派/取消/恢复/nudge） | 底层共享统一持久化消息/任务状态机，上层仅按 Lane 暴露不同动词 |
| **F4** | **长会话交接** | 仅普通 compaction + 手动 `/handoff` | Conversation Parts（80%/95% 水位线 steward + `part-handoff` + `bot_history` FTS5） | 抽成 L2 通用 `handoff` 原语，服务 Bot 换段、Workbench 长任务与 `/teamwork` 里程碑交接 |
| **F5** | **外部本地引擎** | `task/external.ts`（禁止 model/effort/schema/isolation 覆盖） | `local:<engineId>` via `local-acp`（完整发现、effort ladder、token/cost 记账） | 统一外部引擎适配层，消除双套 CLI 驱动 |

---

## 5. 已实证漏洞、Bug 与文档漂移清单

| 优先级 | 位置 | 实证问题 | 修复方向 |
| :---: | :--- | :--- | :--- |
| **P0 安全** | `workflow/discovery.ts:347-352`<br/>`tools/workflow.ts:270-287` | `loadWorkflow()` 在主进程直接 `import(moduleUrl)` 执行未沙箱化 TS 代码，且 `formatApprovalDetails` **不展示 workflow 源码** | 审批卡强制展示脚本源码/摘要；执行迁入受限沙箱（QuickJS WASM 或 `eval/confinement.ts` OS 沙箱子进程） |
| **P0 Bug** | `workflow/runner.ts:187-229` | ① `createSubagentWorkflowRunner` 未透传 `isolation`，`ctx.parallel()` 并发写同一工作区会互相覆盖；② L209-221 在 schema 模式下先 `return` 跳过了 `exitCode !== 0 \|\| result.error` 校验，静默吞错；③ 未查 `turnBudget` | 扩展 `WorkflowAgentInvocation` 支持 `isolation`；先检查退出码/错误再返回；接入统一 `BudgetGuard` |
| **P1 安全** | `eval/confinement.ts:24-25` | `!context?.sandbox` 时静默回退 `"danger-full-access"`，生产宿主漏挂插件不会 fail-closed | 仅在显式测试/无沙箱配置下放行，生产默认 fail-closed |
| **P1 Bug** | `eval/agent-bridge.ts:126-131` | 硬预算 `+Nk!` 仅在派发前检查一次，无预扣/执行中熔断，`parallel()` 并发会击穿上限 | 引入统一 `BudgetGuard`（支持并发占位与执行中 abort） |
| **P1 断层** | `tools/workflow.ts:421` | `createWorkflowTools` 全仓无生产调用方，`list_workflows`/`run_workflow` 模型侧不可见 | 修复上述 P0 后正式注册进 `BUILTIN_TOOLS` 并纳入能力总表 |
| **P2 缺口** | `irc/bus.ts:49,68-69` | 进程内内存 Map（`MAILBOX_CAP = 100` 超限丢弃），无持久化共享 Board 与重启恢复 | 在 `IrcBus` 上补充持久化 append-only Board（供 `/swarm` 面板与广播） |
| **P2 漂移** | `docs/tools/eval.md:26-52`<br/>`docs/bot-lane.md:108-119` | `eval.md` 仍写旧 `cells[]` 数组且缺 `rb`/`jl`（与 `tools/eval.ts:101-105` 漂移）；`bot-lane.md` L108 与 L117 对隐藏工具卡开关自相矛盾 | 同步文档并补防漂移校验脚本 |

---

## 6. 建议的后续执行顺序

1. **Phase 1.5（防漂移护栏 + 文档定型）**：新增轻量校验脚本 `scripts/check-capability-map.ts`（自动对账 `BUILTIN_TOOL_NAMES`、`BUILTIN_SLASH_COMMAND_REGISTRY`、`task/agents.ts` 与总表），并在 `README.md` / `README.zh-CN.md` 放精简四层架构图。
2. **Phase 2（底座止血，优先修 P0/P1）**：修复 `workflow/` 安全与吞错 Bug、透传 `isolation`、接入 `BUILTIN_TOOLS`，同步修 `eval/confinement.ts` 与 `eval/agent-bridge.ts` 并发预算，清理两处文档漂移。
3. **Phase 3（底座原语与高阶模式）**：下沉 `run_code` QuickJS 沙箱与 `steward/handoff`，补齐 `workflow/` 的 `gate` / `handoff` / `verifier` 与持久化 Board，按 `/run-workflow` → `/boost` → `/swarm` → `/teamwork` 顺序渐进落地。
