# MusePi 能力全景盘点与多 Agent 编排底座收口审计

> 状态：Phase 2 & Phase 3A–3D 已完成落地；剩余 F1/F2/F5 跨 Lane 深水收口项保留在 Phase 4 待办
> 范围：`packages/coding-agent/src/`（`tools/`、`slash-commands/`、`modes/`、`presets/`、`task/`、`workflow/`、`eval/`、`irc/`、`bots/`）及对应 `docs/`

---

## 1. 目标四层架构（当前已落地状态）

原则：**能力按层级沉淀，策略按 Lane（Workbench / Bot）裁剪，不把通用运行时做成某一 Lane 的私有品。**

```mermaid
flowchart TB
    subgraph L3U["L3 用户侧入口 (User-Facing)"]
        U1["斜杠命令 (84 / 含别名 94)<br/>slash-commands/builtin-registry.ts"]
        U2["魔法词 & 模式预设<br/>modes/ · presets/"]
        U3["GUI / TUI / 审批卡<br/>client-core · tui"]
    end

    subgraph L3M["L3 模型侧入口 (Model-Facing)"]
        M1["核心工具<br/>BUILTIN_TOOLS (72)"]
        M2["编排工具 (已接线)<br/>list_workflows · run_workflow"]
        M3["内置专职子 Agent<br/>scout · reviewer · security-reviewer · sonic · task"]
    end

    subgraph L2["L2 统一编排运行时 (Orchestration Runtime)"]
        O1["Workflow 内核 (workflow/)<br/>phase · parallel · pipeline · agent"]
        O2["高阶原语 (已落地)<br/>gate(审批) · handoff(换人) · verify(验真)"]
        O3["内置高阶模式（薄封装，已落地）<br/>/run-workflow · /boost · /swarm · /teamwork"]
    end

    subgraph L1["L1 通用执行与通信底座 (Execution & Messaging)"]
        E1["唯一子 Agent 调度器<br/>task/structured-subagent.ts"]
        E2["消息总线 & 持久化 Board (已落地)<br/>irc/bus.ts + irc/shared-board.ts"]
        E3["脚本执行器<br/>eval/ (F1: QuickJS WASM 下沉待 Phase 4)"]
    end

    subgraph L0["L0 隔离、安全与配额底座 (Isolation & Guardrails)"]
        S1["OS 沙箱 (fail-closed，已落地)<br/>eval/confinement.ts · @musepi/sandbox"]
        S2["文件/分支隔离<br/>task/worktree.ts · 专属项目目录"]
        S3["统一硬预算与并发熔断 (已落地)<br/>task/budget-guard.ts (BudgetGuard)"]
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
| `builtin-modes.ts` | `/security`, `/settings`, `/setup`, `/plan`, `/plan-review`, `/vibe`, `/goal`, `/guided-goal`, `/loop`, `/run-workflow`（别名 `/wf`, `/workflowz`）, `/boost`, `/swarm`, `/teamwork`, `/queue`, `/model`, `/switch`, `/fast`, `/extended-context`, `/computer`, `/vision`, `/prewalk`, `/preset`, `/design`, `/modes` | 已补齐 L3 薄封装编排模式（`/run-workflow`、`/boost`、`/swarm`、`/teamwork`），统一跨 TUI / ACP / GUI |
| `builtin-session.ts` | `/todo`, `/session`, `/jobs`, `/usage`, `/stats`, `/changelog`, `/hotkeys`, `/tools`, `/context`, `/extensions`, `/agents`, `/branch`, `/fork`, `/tree`, `/trace`, `/import-session`, `/login`, `/logout`, `/mcp`, `/search` | 会话查询、分支与观测 |
| `builtin-lifecycle.ts` | `/ssh`, `/new`, `/fresh`, `/clear`, `/drop`, `/compact`, `/shake`, `/handoff`, `/resume`, `/pin`, `/btw`, `/tan`, `/omfg`, `/retry`, `/debug`, `/memory`, `/rename`, `/move`, `/add-dir`, `/remove-dir`, `/dirs`, `/exit` | `/handoff` 仅限 Workbench 手动交接；Bot 侧另有一套 GUI 拦截的 `/new-part`（`/换段`） |
| `builtin-collaboration.ts` | `/advisor`, `/export`, `/dump`, `/share`, `/collab`, `/pair`, `/join`, `/leave`, `/browser`, `/copy`, `/github` | `/advisor` 在 Bot Lane 被硬禁用 |
| `builtin-control.ts` | `/force`, `/live`, `/pause`, `/quit` | 运行时急停与控制 |
| `builtin-marketplace.ts` | `/marketplace`, `/plugins`, `/reload-plugins` | 插件市场与热重载 |

### 2.2 魔法词与输入指令（`modes/`）

| 入口 | 源码位置 | 触发方式与行为 | 状态评估 |
| :--- | :--- | :--- | :--- |
| `ultrathink` | `modes/ultrathink.ts` | 独立小写词触发高思考强度 | Active |
| `orchestrate` | `modes/orchestrate.ts` | 独立小写词注入 `orchestrate-notice.md`（替代旧 `/orchestrate`） | Active（已与 `/swarm`、`/teamwork` 明确分层） |
| `workflowz` | `modes/workflow.ts` | 独立小写词注入 `workflow-notice.md`（引导批量 `task`） | **已收口（Phase 2）**：合并进 `/run-workflow`（别名 `/wf`、`/workflowz`），项目工作流优先 |
| `+Nk` / `+Nk!` | `modes/turn-budget.ts` | 回合软/硬输出 token 预算 | **已加固（Phase 3A）**：接入统一 `BudgetGuard` 支持并发子 Agent 协同熔断 |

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
| **编排、子 Agent 与进程** | 10 | `task`, `list_workflows`, `run_workflow`, `process`, `send_message`, `list_agents`, `check_inbox`, `job_list`, `job_kill`, `job_output` | `list_workflows`/`run_workflow` 已于 Phase 2 注册进 `BUILTIN_TOOLS`（总计 72）；`task`/IRC 在 Bot Lane 硬禁用 |
| **浏览与桌面控制** | 5 | `web_search`, `browser`, `browser_handoff`, `computer`, `computer_handoff` | 通用（受权限/开关控制） |
| **记忆、知识与技能** | 8 | `memory_edit`, `retain`, `recall`, `reflect`, `learn`, `knowledge`, `library`, `manage_skill` | Bot 强制锁定 `musemem` 后端 |
| **交互、凭据与系统** | 14 | `ask`, `todo`, `notify_user`, `present`, `inspect_image`, `github`, `connector_catalog`, `client_introspect`, `settings`, `request_card/contact/login/one_time_code/secret`, `list_secrets`, `secret_request` | 通用 |
| **办公与邮件** | 9 | `office_render`, `office_convert`, `office_recalculate`, `mail_list/search/read/draft/send/connect` | 按连接器/能力激活 |
| **内置插件工具 (`PLUGIN_TOOL_NAMES`)** | 3 | `widget`, `board`, `run_subagent` | **`run_subagent` 仅 Bot 实验开关可用，与 `task` 双轨重复（F2 待 Phase 4 收口）** |
| **Bot 专属工具 (`BOT_TOOL_NAMES`)** | 19 | `manage_bot_profile`, `message_bot`, `react`, `list_bots`, `create_bot`, `update_bot`, `delete_bot`, `list_bot_templates`, `list_bot_models`, `create_group`, `update_group`, `delete_group`, `leave_group`, `post_to_group`, `bot_history`, `delegate_bot`, `check_work`, `cancel_work`, `ask_delegator` | Bot Lane 注入；其中 `delegate_bot`/`check_work`/`cancel_work` 与 Workbench 任务/IRC 体系重复 |
| **隐藏工具 (`HIDDEN_TOOL_NAMES`)** | 3 | `yield`, `goal`, `think` | `goal` 在 Bot Lane 硬禁用 |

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

## 5. 已实证漏洞、Bug 与文档漂移清单（修复追踪）

| 优先级 | 位置 | 实证问题 | 状态与落地点 |
| :---: | :--- | :--- | :--- |
| **P0 安全** | `workflow/discovery.ts`<br/>`tools/workflow.ts` | `loadWorkflow()` 在主进程直接 `import(moduleUrl)` 执行未沙箱化 TS 代码，且 `formatApprovalDetails` 不展示 workflow 源码 | **部分已修（Phase 2 `b9b6cf303`）**：已加 `allowedRootDir` 真实路径禁闭并在审批卡强制展示源码与宿主执行提示；进程外/QuickJS 沙箱隔离保留至 Phase 4（F1） |
| **P0 Bug** | `workflow/runner.ts` | ① 未透传 `isolation`；② schema 模式吞掉 `exitCode !== 0 \|\| result.error`；③ 未查 `turnBudget` | **已修复（Phase 2 `b9b6cf303` + Phase 3A `d07bfed62`）**：已透传 `isolation`、先校验退出码再允许纯 schema 修复、接入 `BudgetGuard` |
| **P1 安全** | `eval/confinement.ts` | `!context?.sandbox` 时静默回退 `"danger-full-access"` | **已修复（Phase 3A `d07bfed62`）**：`review` / `workspace-write` / `read-only` 缺沙箱插件时抛出 `ConfinementRequiredError`（fail-closed） |
| **P1 Bug** | `eval/agent-bridge.ts` | 硬预算 `+Nk!` 无并发占位与执行中熔断 | **已修复（Phase 3A `d07bfed62`）**：统一为 `task/budget-guard.ts`（`acquireHardBudgetLease` 支持并发 sibling 协同熔断） |
| **P1 断层** | `tools/workflow.ts` | `list_workflows` / `run_workflow` 未注册进 `BUILTIN_TOOLS` | **已修复（Phase 2 `b9b6cf303`）**：已接入 `BUILTIN_TOOLS` 并纳入 `scripts/check-capability-map.ts` 校验 |
| **P2 缺口** | `irc/bus.ts` | 内存邮箱无持久化共享 Board 与重启恢复 | **已修复（Phase 3B `5a4b79979`）**：新增 append-only JSONL `SharedBoard` 并挂载到 `IrcBus.openBoard()` |
| **P2 漂移** | `docs/tools/eval.md`<br/>`docs/bot-lane.md` | `eval.md` 与 `tools/eval.ts` 漂移；`bot-lane.md` 隐藏工具卡说明自相矛盾 | **已修复（Phase 2 `b9b6cf303`）**：文档已同步并接入 `scripts/check-capability-map.ts` 防漂移校验 |

---

## 6. 执行进度与剩余规划

1. **Phase 1.5 & Phase 2（已完成 — `b9b6cf303`）**：落地 `scripts/check-capability-map.ts`、README 四层架构图、`workflow/` P0 路径禁闭/审批源码预览/isolation 透传/错误不吞、`list_workflows` & `run_workflow` 注册进 `BUILTIN_TOOLS`、`workflowz` 合并进 `/run-workflow`，同步修复 `eval.md` / `bot-lane.md` 文档漂移。
2. **Phase 3A（已完成 — `d07bfed62`）**：统一 `task/budget-guard.ts`（`eval` 与 `workflow` 共享硬预算租约与并发熔断）并将 `eval/confinement.ts` 改为 fail-closed。
3. **Phase 3B（已完成 — `5a4b79979`）**：新增持久化 append-only JSONL `SharedBoard`（原子认领、乐观锁、DAG 依赖、截断尾行恢复）并挂载到 `IrcBus`。
4. **Phase 3C（已完成 — `014c104aa`）**：在 `workflow/` 补齐 `ctx.gate()`（默认 fail-closed + UI 确认代理）、`ctx.handoff()`（结构化交接包 + 继承 schema 校验）与 `ctx.verify()`（独立产出-验真-修复闭环）。
5. **Phase 3D（已完成 — `80a090154`）**：注册薄封装 L3 编排模式 `/boost`、`/swarm`、`/teamwork`，补充防漂移断言并同步更新中英文 README 架构图。
6. **Phase 4（可选深水收口待办）**：F1（将 QuickJS-ng WASM 沙箱下沉至 L0/L1 供 Workbench/Workflow 复用）、F2（将 Bot `run_subagent` 收编进 `structured-subagent` 异步 profile）、F5（统一外部本地引擎 `task/external.ts` 与 `local-acp` 适配层）。
