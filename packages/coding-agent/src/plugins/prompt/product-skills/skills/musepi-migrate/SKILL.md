---
name: musepi-migrate
version: 1.0.0
description: 将其他 AI 编程工具的配置、会话、技能、规则与 MCP 迁移到 MusePi（支持 Claude Code、Codex、OpenCode、Kimi Code、OMP/Pi、Grok、WorkBuddy、CodeBuddy、DeepSeek Harness/Chat 等）。触发："迁移配置/迁移技能/导入会话"、"从 Claude/Cursor/Codex/Gemini/Windsurf/Antigravity 迁过来"、排查导入或发现失败。
---

# MusePi 迁移与导入指南

先盘点现状，再按「只读发现 → 会话导入 → 目标收敛 → 验证」执行。**绝不删除或覆盖源工具目录**，**绝不把 API Key / Cookie / Token 明文写入对话、提示词或仓库文件**。

## 1. 先区分两类迁移

| 类型 | 机制 | 是否会改写源目录 |
| --- | --- | --- |
| **能力发现（零拷贝）** | MusePi 启动时自动发现兼容的技能、规则、MCP、hooks 与扩展 | 否（只读） |
| **历史会话导入** | `musepi import` 或 GUI 导入选择器读取源会话并复制为新的 MusePi 会话 | 否（复制为新会话 ID） |

## 2. 历史会话导入（`musepi import`）

先列出当前支持的来源和候选会话：

```bash
musepi import --list
musepi import <source> --sessions
musepi import <source> <session-id-or-path> [--cwd <target-dir>] [--json]
```

已支持的 11 个会话导入来源（以 `foreign-session-sources.ts` 为准）：

- `omp`（OMP）、`pi`（Pi）
- `opencode`（OpenCode）
- `claude`（Claude）
- `codex`（Codex）
- `grok`（Grok）
- `kimicode`（Kimi Code）
- `workbuddy`（WorkBuddy）
- `codebuddy`（CodeBuddy）
- `dsh`（DeepSeek Harness）
- `deepseek`（DeepSeek Chat 网页导出压缩包；通过 GUI 导入选择器导入，CLI 目录扫描不包含网页导出）

> 诚实边界：当前版本**不支持**直接通过 `musepi import` 导入 `antigravity`、`cursor`、`windsurf`、`gemini` 的历史会话。若用户要求迁移这些工具的历史会话，直接说明暂不支持自动会话导入，改为迁移规则、技能、MCP 或引导手动导出关键摘要。

## 3. 自动发现的外部生态能力

MusePi 的 `discovery` 模块已自动读取以下来源的兼容能力（无需手动搬运即可在设置/项目覆写中管理）：

- `claude` / `claude-plugins`
- `codex`
- `cursor`
- `gemini`
- `opencode`
- `kimi-code`
- `windsurf`
- `vscode`
- `cline`
- `github`
- `agents-md`（`AGENTS.md`）
- `mcp-json`（项目根目录 `mcp.json` / `.mcp.json`）
- `agent-plugins` / `omp-plugins` / `dsh-plugins`

若要把某个外部工具的技能/命令/规则固化为 MusePi 原生资产，目标位置如下：

| 资产类型 | MusePi 目标位置 |
| --- | --- |
| 模型与供应商配置 | `~/.musepi/agent/config.yml`（密钥单独存凭证/环境变量，不写入仓库） |
| 通用设置 | `~/.musepi/agent/settings.json` |
| 用户级技能 | `~/.musepi/agent/skills/<name>/SKILL.md` |
| 项目上下文规则 | 项目根目录或子目录 `AGENTS.md` |
| 项目级 MCP | 项目根目录 `.mcp.json` 或 `mcp.json` |
| 原生插件（Cordis 包） | `~/.musepi/plugins/<name>/`（参见 `skill://musepi-plugin-dev`） |
| Agent 预设（Presets） | `~/.musepi/presets/<id>.json`（旧目录 `~/.musepi/modes` 已停用） |

## 4. 迁移操作流程

1. **只读盘点**：先确认用户源工具路径与需要迁移的范围（会话 / 技能 / 规则 / MCP / 插件），用 `musepi import --list` 和 `--sessions` 查看可导入会话。
2. **明确差异与敏感项**：指出哪些能力会自动发现、哪些需要转换（例如自定义插件 API），哪些含密钥或登录态需要用户自行配置。
3. **小步落盘**：
   - 会话导入优先指定正确的 `--cwd <target-dir>`（若源记录已有 `cwd`，导入器会保留原项目路径）。
   - 需要转为 MusePi 原生插件/工具/命令时，加载 `skill://musepi-plugin-dev` 按 Cordis 插件规范交付。
   - 若多个项目的技能/MCP 需要隔离启停，引导在桌面端「设置 → 项目」里做项目级覆写。
4. **验证收尾**：
   - 插件健康检查：`musepi plugin doctor`
   - 核对导入结果：用 `musepi sessions` 或桌面端会话列表确认新会话标题、消息数与项目归属。
   - 如遇到插件名不匹配（例如 Agent Plugins 的 `plugin.json` `name` 与 `package.json` `name` 不同），按 CLI 提示使用真实包名操作。

## 回答与操作纪律

- 动手复制/写入前先给清点清单，不要静默覆盖已有 `~/.musepi/agent/settings.json`、`AGENTS.md` 或 `.mcp.json`。
- 不要把未在 `foreign-session-sources.ts` 或 `discovery/` 里证实的来源宣称为"自动支持"。
- 不要复制或打印源工具的 `.env`、OAuth Token、Cookie 或私钥。
