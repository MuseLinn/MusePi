# MusePi 能力全景盘点与多 Agent 编排底座收口审计

> 状态：Phase 2、Phase 3A–3D 与 Phase 4A–4C（F1/F2/F5 跨 Lane 收口）已全部完成落地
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
        E3["脚本执行器 (已落地)<br/>eval/js/quickjs-core.ts · workflow/sandbox.ts (QuickJS-ng WASM)"]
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
| **内置插件工具 (`PLUGIN_TOOL_NAMES`)** | 3 | `widget`, `board`, `run_subagent` | `run_subagent` 已于 Phase 4B（`6af7b55fe`）桥接至统一 L0 subagent 通道并接入 `BudgetGuard` |
| **Bot 专属工具 (`BOT_TOOL_NAMES`)** | 19 | `manage_bot_profile`, `message_bot`, `react`, `list_bots`, `create_bot`, `update_bot`, `delete_bot`, `list_bot_templates`, `list_bot_models`, `create_group`, `update_group`, `delete_group`, `leave_group`, `post_to_group`, `bot_history`, `delegate_bot`, `check_work`, `cancel_work`, `ask_delegator` | Bot Lane 注入；其中 `delegate_bot`/`check_work`/`cancel_work` 与 Workbench 任务/IRC 体系重复 |
| **隐藏工具 (`HIDDEN_TOOL_NAMES`)** | 3 | `yield`, `goal`, `think` | `goal` 在 Bot Lane 硬禁用 |

### 3.2 内置 Subagent 角色（`task/agents.ts`）

共 8 个内置角色：`scout`、`browser`、`designer`、`reviewer`、`security-reviewer`、`librarian`、`task`（`spawns: "*"`）、`sonic`（`@smol` 低推理机械任务）。

---

## 4. Workbench vs Bot 不必要碎片化清单

| 编号 | 分裂点 | Workbench 现状 | Bot 现状 | 收口方案 |
| :---: | :--- | :--- | :--- | :--- |
| **F1** | **安全脚本沙箱** | `eval`（Bun VM / Python 子进程）+ `workflow/sandbox.ts`（QuickJS-ng WASM 隔离，默认启用） | `run_code` + `wait_for_script`（共享 `eval/js/quickjs-core.ts`） | **已落地（Phase 4A `1ac28847f`）**：抽出 L0 `eval/js/quickjs-core.ts`，`run_workflow` 默认走 QuickJS-ng WASM 沙箱并拦截外部 `import`/`require` |
| **F2** | **后台子 Agent** | `task/structured-subagent.ts` + L0 `TASK_SUBAGENT_*` 事件通道 | `bots/helpers/subagent-bridge.ts` + `daemon/session-host.ts`（`run_subagent`） | **已落地（Phase 4B `6af7b55fe`）**：Bot helper 生命周期/进度全量投影到 L0 统一 subagent 通道，启动前接入统一 `BudgetGuard` |
| **F3** | **通信与委派状态机** | `irc/bus.ts` + `irc/shared-board.ts`（持久化 JSONL Board） | `bots/work.ts` + `bots/work-board-bridge.ts` + `bots/record-id.ts` | **已落地（Phase 3B + F3 桥接）**：抽取共享 `bots/record-id.ts` 去重，并将 Bot 委派生命周期与提问/答复镜像至 `<agentDir>/works/board.jsonl` 统一 `SharedBoard` |
| **F4** | **长会话交接** | `workflow/` `ctx.handoff()` + 普通 compaction / `/handoff` | Conversation Parts（80%/95% 水位线 steward + `part-handoff` + `bot_history` FTS5） | **已落地（Phase 3C `014c104aa`）**：L2 `ctx.handoff()` 原语已提供结构化交接包与 schema 继承校验 |
| **F5** | **外部本地引擎** | `task/types.ts` (`ExternalAgentCapabilities`) + `task/external-cli.ts` + 5 个内置外部 CLI 插件 | `local:<engineId>` via `local-acp` | **已落地（Phase 4C `b37c9c67f` + `12557cd65`）**：5 个内置外部子 Agent 插件（`claude-code`、`codex`、`codebuddy`、`kimi-code`、`opencode`）均已开启 `{ model: true, isolation: true }` 并复用共享能力声明与 `externalModel` 覆盖解析 |

---

## 5. 已实证漏洞、Bug 与文档漂移清单（修复追踪）

| 优先级 | 位置 | 实证问题 | 状态与落地点 |
| :---: | :--- | :--- | :--- |
| **P0 安全** | `workflow/discovery.ts`<br/>`tools/workflow.ts`<br/>`workflow/sandbox.ts` | `loadWorkflow()` 在主进程直接 `import(moduleUrl)` 执行未沙箱化 TS 代码，且 `formatApprovalDetails` 不展示 workflow 源码 | **已修复（Phase 2 `b9b6cf303` + Phase 4A `1ac28847f`）**：`run_workflow` 默认在 QuickJS-ng WASM 沙箱（128 MiB 内存上限 + 禁止外部 `import`/`require`）内执行，仅显式传 `sandbox: "host"` 时在审批卡标注宿主执行 |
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
6. **Phase 4A（已完成 — `1ac28847f`）**：抽出 L0 `eval/js/quickjs-core.ts`，构建 QuickJS-ng WASM 工作流沙箱 `workflow/sandbox.ts`，并将 `run_workflow` 默认切换为 `sandbox: "quickjs"`（保留显式 `sandbox: "host"` 审批通道）。
7. **Phase 4B（已完成 — `6af7b55fe`）**：新增 `bots/helpers/subagent-bridge.ts` 将 Bot `run_subagent` 后台助手投影到 L0 `TASK_SUBAGENT_LIFECYCLE_CHANNEL` / `TASK_SUBAGENT_PROGRESS_CHANNEL`，并在 `daemon/session-host.ts` 的 `#startBotHelper` 接入统一 `BudgetGuard` 硬预算校验。
8. **Phase 4C（已完成 — `b37c9c67f`）**：在 `task/types.ts` 新增 `ExternalAgentCapabilities`，在 `task/structured-subagent.ts` 按能力声明放行外部代理的 `model`/`effort`/`schema`/`isolation`（默认全关保持 fail-closed），并在 `task/isolation-runner.ts` 支持外部代理在 git worktree 隔离目录中运行。
