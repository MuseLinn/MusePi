---
layout: default
title: Autoresearch 实验
status: living
lang: zh-CN
summary: 可选 /autoresearch 实验循环——激活、Git 分支隔离、工具、笔记、存储与桌面面板。
scope:
  - packages/coding-agent/src/autoresearch
  - docs/autoresearch.md
---

# Autoresearch 实验

[English](autoresearch.md) | 中文

Autoresearch 是一个可选的内置扩展，把单个会话变成可度量的实验循环。它不是后台守护进程，也不会给普通会话增加工具：四个实验工具都是 `defaultInactive`，只有用户显式进入 `/autoresearch` 后才挂载。实现位于 `packages/coding-agent/src/autoresearch/`，通过 `@musepi/pi-coding-agent/autoresearch*` 导出。

## 激活

- `/autoresearch [goal]` 进入模式并开始或恢复实验会话；`/autoresearch off` 退出；`/autoresearch clear [--keep-tree|--reset-tree]` 关闭当前分支上的会话，并可选地把工作树重置到 baseline。
- 桌面端在输入框输入裸 `/autoresearch` 会打开实验面板，带参数则作为 slash 命令发送；TUI 使用扩展命令、dashboard widget 与 Ctrl+Shift+X 浮层。
- Git 门禁：纯 Jujutsu 工作区（只有 `.jj/`、没有 colocate 的 `.git/`）会被拒绝；新建 `autoresearch/*` 分支前工作树必须干净；非 Git 目录会带着警告继续（没有分支隔离、自动提交或 baseline 重置）。已存在的 `autoresearch/*` 分支会复用。
- 切离当前 `autoresearch/<name>` 分支会卸下实验工具并隐藏面板；会话记录保存在存储里，切回后可恢复。

## 循环与工具

阶段 1 是写 harness：创建 `./autoresearch.sh`，让它退出码为 0 并打印 `METRIC name=value`。`init_experiment` 会在 autoresearch 分支上提交待提交的 harness 改动并记录 baseline。之后每轮运行固定命令 `bash autoresearch.sh`（默认超时 600 秒）并记录结果。

| 工具 | 契约 |
| --- | --- |
| `init_experiment` | 新建或重配会话：name、主指标、可选单位/次指标、方向（默认 `lower`）、goal、`scope_paths`、`off_limits`、`constraints`、`max_iterations`，以及用 `new_segment` 建立新 baseline。`constraints` 会被记录并渲染进注入的提示词，但不是强制编辑门禁。 |
| `run_experiment` | 运行 `bash autoresearch.sh`，捕获日志，解析 `METRIC name=value` 与 `ASI key=value` 行，并保留待记录运行。 |
| `log_experiment` | 把待记录运行记为 `keep`、`discard`、`crash` 或 `checks_failed`；`keep` 提交改动文件，`discard` 还原改动，`flag_runs` 把可疑的较早运行排除出 baseline/最佳指标计算。落在 `scope_paths` 之外或 `off_limits` 之内的修改会记为 `scope_deviations`；保留偏差需要 `justification`。 |
| `update_notes` | 用 `body` 替换笔记正文，或用 `append_idea` 在 `## Ideas` 小节追加一条 bullet。只传非空 `append_idea` 是合法的；两者都为空会返回错误。 |

`constraints`、笔记与最近运行摘要在 `before_agent_start` 注入模型提示词。`workflowz` 不是 autoresearch 功能；实验编排与其他场景一样交给 `task`/`eval`。

## 存储与桌面状态

状态按项目存于 `~/.musepi/autoresearch/` 下的 SQLite（或 `MUSEPI_AUTORESEARCH_DB_DIR` 覆盖），数据库和 artifact 目录使用编码后的项目 key。schema 为版本 1 的 `CREATE TABLE IF NOT EXISTS`，不迁移旧结构。笔记、baseline commit、运行、标记与偏差保存在 session 行或 run 行；运行日志位于项目 artifact 目录。

桌面面板调用 daemon 的 `autoresearch.status {cwd?}` RPC：读取该项目最近活跃的未关闭会话，返回分支、目标、指标元数据、笔记与运行历史；它不按 null 分支过滤，因此位于 `autoresearch/*` 分支的会话也会显示。它与保险库/`list_secrets` 存储无关。

## 限制

- scope、off-limits 与 constraints 是责任记录，不是硬门禁；它们不会阻止编辑。
- `max_iterations` 是当前 segment 的软上限；再次调用 `init_experiment` 会重写它。
- 运行输出解析在进程结束后读取完整日志；尚未实现流式/分块解析。
- `run_experiment` 直接执行 `bash autoresearch.sh`；Windows 主机的 shell/POSIX 引号适配尚未实现。
- 存储只有建表，没有 schema 迁移。

标准工作区工具见[工具文档](tools/)，模块归属见 [DEVELOPMENT.md](../packages/coding-agent/DEVELOPMENT.md)。
