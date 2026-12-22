---
name: musepi-automation
version: 1.0.0
description: 创建、查看、修改和排障 MusePi 的定时任务、事件触发自动化与日历日程（`schedule_task` 工具、daemon 调度服务、零 Token preflight 门控、watch/mail/channel/chat/git/webhook 触发器）。触发："定时任务/每天自动/Cron/自动化/触发器/日程/为什么定时任务没跑/webhook 没触发"。
---

# MusePi 自动化与定时任务指南

MusePi 的定时任务与事件自动化由 **daemon** 持有内存状态并持久化到 `~/.musepi/crons.json`。**不要直接编辑 `~/.musepi/crons.json`**——daemon 每次保存都会重写它，直接改文件会被静默覆盖。始终使用 `schedule_task` 工具（或桌面端「任务中心」面板）操作。

> 前提：`schedule_task` 依赖 daemon 注入的 `ctx.scheduledTasks`。独立无 daemon 的 TUI/CLI 会话无法直接创建调度任务。

## 1. `schedule_task` 动作速查

| 动作 | 用途 |
| --- | --- |
| `create` | 新增或更新定时/触发任务（传 `name`、`prompt`，以及 `schedule` 或 `triggers`） |
| `list` | 查看全部任务及状态 |
| `toggle` | 启用/禁用任务（传 `id`，可选 `enabled`；省略则翻转） |
| `runNow` | 立即试跑一次任务（传 `id`） |
| `delete` | 永久删除任务（传 `id`） |
| `agenda_list` / `agenda_add` / `agenda_toggle` / `agenda_delete` / `agenda_event_upsert` | 读写个人日程与可写 CalDAV 日历事件 |

## 2. 调度方式（`schedule`）

- `kind: "once"`：必填 `date`（`YYYY-MM-DD`）
- `kind: "daily"`：必填 `time`（`HH:mm`，24 小时制），或使用 `times: string[]` 指定一天多个时刻
- `kind: "weekly"`：必填 `time` + `weekdays: number[]`（`0` 周日 .. `6` 周六）
- `kind: "monthly"`：必填 `time` + `dayOfMonth`（`1..31`）
- `kind: "cron"`：必填 5 字段 `cron` 表达式（如 `"0 22 * * *"`）

可选约束：
- `timezone`：IANA 时区（默认本机时区）
- `idleWindow: { start, end }`：闲时窗口（如 `23:00`–`07:00`，支持跨午夜）；到期若不在窗口内会顺延到窗口开启
- `endsAt`：ISO 8601 截止时间；过期后状态为 **ended**（区别于手动 `disabled`）

## 3. 事件与监听触发器（`triggers`）

当不只是按时间触发时，用 `triggers` 替代 `schedule`：

- `schedule`：`{ kind: "schedule", schedule: { ... } }`
- `watch`：`files`（`paths`）、`command`（`command`, `track?`）、`tool`（已连接的只读 MCP 工具 `toolName`, `args`, `track?`）、`http`（`url`, `track?`），可选 `everyMinutes`、`suppressNote`
- `chat`：机器人房间消息（`fromBotId?`, `channel?`, `contains?`, `where?`）；内置 10 分钟自触发防循环窗口
- `channel`：外部 IM 消息（`telegram`/`discord`/`feishu`/`lark`/`wechat`，至少一个过滤条件：`channel`/`chat`/`sender`/`contains`/`regex`/`where`）
- `mail`：邮箱增量检查（`account?`, `mailbox?` 默认 `INBOX`, `from?`, `subject?`, `contains?`, `regex?`, `where?`, `everyMinutes?`）
- `git` / `webhook`：已校验的推送/Webhook 投递（`contains?`, `regex?`, `where?`）

## 4. 投递目标与零 Token 预检（`preflight`）

- `target`：
  - `"this_chat"`（默认）：把结果发回**当前会话**（会忽略 `botId`）
  - `"new_once"`：为该任务创建并复用一个固定会话
  - `"new"`：每次运行都开新会话
- `botId`：仅在 `target` 为 `"new"` / `"new_once"`（或未指定）时生效，指定新建会话的目标 Bot
- `preflight`：在唤醒模型前用 **0 模型 Token** 跑固定 shell 命令（事件与状态 JSON 从 stdin 传入）
  - `mode: "gate"`（默认）：仅当命令有输出文本或返回 `{"wake": true}` 时才唤醒模型
  - `mode: "only"`：纯 shell 任务，永不唤醒模型
  - `timeoutMs`：`1000..300000`（默认 `30000`）

## 5. 创建与排障流程

创建前确认最小必要信息：**触发时机/条件**、**要执行的指令（`prompt`）**、**是否需要零 Token 预检**、**结果投递到当前会话还是新会话**、**是否指定 `cwd`/`model`/`thinkingLevel`**。能先做 `gate` 过滤的高频检查（轮询命令、文件变更、邮件/HTTP），优先加 `preflight` 节省 Token。

排障按以下顺序核对：

1. **daemon 是否存活**：确认桌面端或 daemon 正在运行（无 daemon 时调度器不会触发）。
2. **任务状态**：调用 `schedule_task({ action: "list" })`，区分手动禁用（`disabled`）与过截止期（`ended`，由 `endsAt` 造成）。
3. **时间窗口与时区**：检查 `timezone` 是否符合预期，以及是否被 `idleWindow` 顺延。
4. **预检是否拦截**：若配置了 `preflight` 且 `mode="gate"`，命令无输出或返回 `{"wake":false}` 会静默跳过模型唤醒；`mode="only"` 本身就不会触发对话。
5. **入站限流与去重**：单次入站投递最多同时拉起 5 个例程（`INBOUND_ROUTINE_MAX`），单任务并发排队上限为 16（`MAX_QUEUED_RUNS_PER_TASK`），外部渠道消息 ID 去重窗口为 24 小时，`chat` 触发后 10 分钟内忽略目标 Bot 自身发言防死循环。
6. **最小复现**：用 `schedule_task({ action: "runNow", id })` 手动试跑验证 `cwd`、命令权限与模型输出；涉及 Webhook 时确认签名校验与订阅过滤条件（`contains`/`regex`/`where`）。
