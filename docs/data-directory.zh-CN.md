---
layout: default
title: 数据目录布局与诊断
status: living
summary: 代理数据目录下派生缓存的位置、旧缓存的两阶段迁移、只读的 `musepi doctor --data` 报告，以及加密全量备份排除的内容。
scope:
  - packages/utils/src/dirs.ts
  - packages/coding-agent/src/cli/data-doctor.ts
  - packages/coding-agent/src/cli/gc-cli.ts
  - packages/coding-agent/src/commands/doctor.ts
  - packages/coding-agent/src/daemon/full-backup.ts
  - packages/coding-agent/src/daemon/services/attachment-service.ts
  - packages/coding-agent/src/file-index/index.ts
  - packages/catalog/src/model-cache.ts
lang: zh-CN
---

# 数据目录布局与诊断

[English](data-directory.md) | 中文

MusePi 把当前档案的代理数据放在 agent 目录下：默认档案是 `~/.musepi/agent`，命名档案是 `~/.musepi/profiles/<name>/agent`，或由 `PI_CODING_AGENT_DIR` 覆盖。第一批数据目录整理不改 XDG 解析与默认回退根：只迁走可重建的派生缓存，`sessions/`、`blobs/`、`agent.db`、`models.yml`、`memories/`、`bots/`、密钥与配置都留在原处。

第二批通过 `musepi gc` 增加诊断报告与进程日志的定期保留，以及过期 `sessions/-tmp-*` 目录的可恢复归档。状态类归位仍留到后续批次：活动 SQLite/WAL 文件绝不热搬。

## 派生缓存位置

| 缓存 | 规范写入位置 | 旧位置（读取/迁移回退） |
| --- | --- | --- |
| 工作区文件索引 | `<agentDir>/cache/file-index.db`（+ `-wal`/`-shm`） | `<agentDir>/file-index.db` |
| 模型目录缓存 | `<agentDir>/cache/models.db`（+ sidecar） | `<agentDir>/models.db`（启用 XDG 数据目录时为 `$XDG_DATA_HOME/musepi/models.db`） |
| 附件分片上传临时区 | `<agentDir>/cache/attachment-uploads/` | `<agentDir>/attachment-uploads/`（启用 XDG 数据目录时为 `$XDG_DATA_HOME/musepi/attachment-uploads/`） |

`<agentDir>/cache/` 下已有的其它缓存（`document-conversions`、`stt-runtime`、`tiny-models`）位置不变。路径构造集中在 `packages/utils/src/dirs.ts`：`getFileIndexDbPath`、`getModelDbPath`、`getAttachmentUploadsDir`、对应的 `getLegacy*` helper，以及下面两个归位器；调用点不再把裸缓存文件名直接拼到 agent 目录上。

### 两阶段兼容与迁移

`resolveDerivedCacheDatabase({ currentPath, legacyPath, verify })` 在数据库打开之前调用：

- 规范缓存路径存在时优先使用；全新安装返回规范路径供创建。
- 只有旧位置存在时，把数据库连同 `-wal`/`-shm`/`-journal` sidecar 复制到唯一的 staging 文件，由 `verify` 校验（`verifySqliteDatabase` 对 staging 副本用只读连接执行 `PRAGMA quick_check(1)`），再原子重命名进缓存位置。只有校验过的副本就位后才删除旧文件；删除失败（Windows 上旧进程仍持有文件）无害，读取方已经优先使用缓存位置。
- 旧数据库损坏（校验失败）时保留旧文件不动，在规范路径重建全新缓存（`rebuilt`）——文件索引与模型目录都可重建。
- 缓存目录无法创建，或另一个进行中的迁移持锁超过等待预算时，回退到旧路径（`legacy-fallback`），避免 IO 问题让应用丢掉缓存。
- 迁移锁（`<target>.migrate-lock`）串行化并发进程：最多等待 5 秒，超过 60 秒视为陈旧锁；staging 文件名按进程/尝试唯一并在失败时清理。

`resolveDerivedCacheDirectory` 对 `attachment-uploads` 采用同样的「优先新位置/旧位置回退」契约：旧目录重命名进缓存位置（跨卷重命名失败则逐文件复制并校验大小）；含非文件条目的旧目录保留在原处并走回退。

`gc` 的 WAL checkpoint 对 `models.db` 使用同一归位器。`full-backup` 在原有凭据与运行期排除之外，按基名排除派生缓存（`file-index.db*`、`models.db*`）并按路径段排除 `cache` 与 `attachment-uploads`，旧位置和规范位置的缓存都不会进入加密备份；`sessions/` 与 `blobs/` 仍在备份范围内（16 MiB 明文上限与 sessions/blobs 范围的取舍仍是单独后续项）。

## 只读诊断：`musepi doctor --data`

`musepi doctor --data` 扫描当前 agent 数据目录的顶层项，绝不在数据目录内写入：大小来自 `lstat`/`readdir`，SQLite 完整性检查在系统临时目录的一次性快照上执行（SQLite 即使以只读打开 WAL 数据库也会创建 `-shm`/`-wal` sidecar，就地检查会改动目录）。`--json` 只输出一个 JSON 文档，不混入表格文本。

顶层 `-wal`/`-shm`/`-journal` sidecar 并入所属数据库项：该项 `bytes` 包含 sidecar，`walBytes` 给出 `-wal` 大小，`walLastWriteAt` 给出最后写入时间。找不到主文件的 sidecar 会作为独立项报告并带 `orphan-sidecar` 警告。

每项带生命周期分类 `category`：

- `data`：`sessions`、`blobs`、`bots`、`groups`、`memories`、`notes`、`voice`、`workspace`、`agent.db`、`approval-audit.db`、`archive`，以及规划中的 `data/` 容器。
- `state`：`history.db`、`usage.db`、`terminal-sessions`、`last-changelog-version`、`stt-history.jsonl`、`hindsight-outbox`、`logs`、`reports` 与诊断日志，以及规划中的 `state/` 容器。
- `cache`：`cache`、`file-index.db`、`models.db`、`attachment-uploads`。
- `config`：`config.yml`/`config.yaml`、`models.yml`/`models.yaml`、`bot-sections.json`、`ssh.json`、`reactions*.json`、`kimi-device-id`、`mcp.json`、`git-accounts.json`（仅账号元数据与仓库绑定，绝不包含原始 token）。
- `credential`：`.master.key`、`mcp-oauth.key`、`.env*`、`connectors`、`credentials`、`secrets.json`、`auth.json`、`oauth.json`、`github-token.json`、`git-tokens.dpapi`（Windows DPAPI 密文；macOS Keychain 与 Linux Secret Service 条目位于数据目录之外）。
- `unknown`：其它名称（报告保持可见，不猜测归类）。

`entries[].anomalies` 中的异常码（同时平铺进带 `entry` 的 `anomalies[]`）：

| 异常码 | 级别 | 含义 |
| --- | --- | --- |
| `unreadable` | error/warning | 无法 stat/列目录/读取某项或嵌套条目（如损坏的 junction、权限错误） |
| `corrupt-db` | error | SQLite 头缺失或临时快照 `quick_check(1)` 失败；`cache/models.db` 与 `cache/file-index.db` 也会检查 |
| `stale-cache` | warning | 缓存超过 24 小时（`models.db`）或 30 天（其它缓存项/目录）未变化；过期的 `cache/models.db` / `cache/file-index.db` / `cache/attachment-uploads` 挂在 `cache` 项上并带相对路径 |
| `empty-directory` | info | 顶层目录为空 |
| `tmp-session` | warning | 存在 `sessions/-tmp-*` 条目；`sessions` 项附带 `{ totalEntries, tmpCount, tmpBytes, tmpNames }` |
| `wal` | info/warning | 存在 SQLite WAL，带大小与最后写入时间；达到 16 MB 升级为 warning |
| `orphan-sidecar` | warning | 找不到主数据库的 SQLite sidecar |
| `legacy-cache-location` | info | 派生缓存仍在 `cache/` 之前的根路径（下次访问会迁移；新路径已存在时旧副本可在确认后删除） |
| `agent-dir-missing` | error | 当前 agent 目录不存在或不是目录（退出码 1） |

JSON 形状：`{ format: "musepi.data-doctor", version: 1, generatedAt, readOnly: true, agentDir, cacheDir, exists, totals: { entries, bytes, anomalies, byCategory }, entries: [{ name, kind, category, bytes, modifiedAt, fileCount, dirCount, walBytes, walLastWriteAt, sqlite: "ok"|"corrupt"|"unreadable"|null, sessions?, anomalies }], anomalies: [{ entry, code, severity, message, path? }] }`。可读输出是 `CATEGORY`、`ITEM`、`SIZE`、`MODIFIED`、`WAL`、`NOTES` 表格，附分类合计与异常列表。扫描完成退出码为 0（发现的问题只作提示），数据目录缺失为 1，未传 `--data` 为 2。

## 清理策略

- 派生缓存（`cache/file-index.db*`、`cache/models.db*`、`cache/attachment-uploads/`，以及迁移后的旧位置副本）可删可重建。清理时绝不删除 `agent.db`、`approval-audit.db`、`sessions/`、`blobs/`、`memories/`、`bots/`、配置或密钥。
- `musepi gc` 对诊断报告和进程日志施加有界保留期，并对过期 `sessions/-tmp-*` 目录做可恢复归档；未传 `--apply` 时为试运行，具体资格与安全检查见下一节。
- `archive/sessions/` 保存归档会话，`archive/tmp-sessions/` 保存已清理 `-tmp-*` 目录的可恢复副本；二者属于用户数据，包含在全量加密备份中，而 `reports/` 与 `logs/` 作为诊断输出被排除。

## 保留期与可恢复清理（`musepi gc`）

`gc` 保留既有选择器（`gc.blobs`、`gc.archive`、`gc.wal` 及同名 CLI flag），并新增 `gc.reports`、`gc.logs`、`gc.tmpSessions`、`gc.reportRetentionDays`（默认 30）、`gc.logRetentionDays`（默认 5）与 `gc.tmpSessionRetentionHours`（默认 168 小时，即 7 天）。对应 CLI flag 为 `--reports`、`--logs`、`--tmp-sessions`、`--report-retention-days`、`--log-retention-days`、`--tmp-session-retention-hours`。保留值 `0` 禁用该类按时间清理；未提供选择器时使用配置默认值。每次运行都持有 agent 目录的 `gc.lock`，并默认试运行。

- **报告**：只处理当前档案 reports 目录顶层、常规文件、名称匹配 `omp-report-*.tar.gz` 且 mtime 早于保留期的归档。子目录、符号链接、无关文件与新报告都不动。报告和日志位于当前档案的 config-root/XDG state 目录，因此带自定义 `--agent-dir` 的运行会跳过报告/日志清理，避免碰到其它档案的文件。
- **日志**：只处理当前档案 logs 目录顶层、名称匹配 `musepi.YYYY-MM-DD.<pid>.log(.N)`、mtime 早于保留期且 PID 不在运行中的常规文件（当前进程始终受保护）。非日志文件与活跃 PID 的日志保留。logger 启动时的已完成进程日志命名空间清理保持不变；`gc` 为全部已完成 PID 增加显式试运行/apply 维护。
- **临时会话目录**：只处理 `sessions/` 顶层名为 `-tmp-*` 的目录；整棵树不能含符号链接或特殊文件，必须至少有一个可读且含 `id`、`cwd` 的 `.jsonl` 会话头，且最新条目 mtime 早于保留期。目录内任一 session id 持有活跃 session owner lock（同机存活 PID 或新鲜远端心跳），或任一 header `cwd` 有活跃 daemon/CLI 项目 presence 时跳过。试运行只计数；`--apply` 把目录移动到 `<agentDir>/archive/tmp-sessions/<name>`（相撞时加后缀），不删除内容，保持可恢复。真实会话目录永不作为候选。blob GC 将 `archive/tmp-sessions/` 作为引用根，避免归档临时会话引用的 blob 被扫走。

## 不在本批 / 后续项

- 状态类归位（`history.db`、`usage.db`、`terminal-sessions/`、`last-changelog-version`、`stt-history.jsonl`、`hindsight-outbox/`）以及配置/密钥归位留在后续批次；活动 SQLite/WAL 绝不热搬。
- 不搬 `sessions/`、`blobs/`、`agent.db`、`models.yml`、`memories/`、`bots/`、密钥与配置。
- 在桌面设置里展示 doctor 报告仍列为后续项。
