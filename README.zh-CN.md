<p align="center">
  <img src="assets/readme-banner.gif" width="1200" alt="MusePi — 你的 AI 搭档，不止写代码">
</p>

<p align="center">
  <strong>MusePi</strong> — 你的 AI 搭档，不止写代码
</p>

<p align="center">
  <code>桌面工作台</code> · <code>TUI / CLI</code> · <code>Android 与鸿蒙</code> · <code>多宿主机</code> · <code>Code Mode</code> · <code>外部 API 与 MCP</code>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@musepi/pi-coding-agent"><img src="https://img.shields.io/npm/v/@musepi/pi-coding-agent?style=flat&colorA=222222&colorB=CB3837" alt="npm 版本"></a>
  <a href="https://github.com/MuseLinn/MusePi/blob/main/packages/coding-agent/CHANGELOG.musepi.md"><img src="https://img.shields.io/badge/changelog-keep-E05735?style=flat&colorA=222222" alt="更新日志"></a>
  <a href="https://github.com/MuseLinn/MusePi/actions"><img src="https://img.shields.io/github/actions/workflow/status/MuseLinn/MusePi/ci.yml?style=flat&colorA=222222&colorB=3FB950" alt="CI"></a>
  <a href="https://github.com/MuseLinn/MusePi/blob/main/LICENSE"><img src="https://img.shields.io/github/license/MuseLinn/MusePi?style=flat&colorA=222222&colorB=58A6FF" alt="许可证"></a>
  <a href="https://bun.sh"><img src="https://img.shields.io/badge/runtime-Bun-f472b6?style=flat&colorA=222222" alt="Bun"></a>
</p>

<p align="center">
  <em><a href="README.md">English</a> | 中文</em>
</p>

<p align="center">
  <a href="https://muselinn.github.io/MusePi/">官网</a> ·
  <a href="https://muselinn.github.io/MusePi/#companions">伙伴舞台</a> ·
  <a href="https://muselinn.github.io/MusePi/docs/">文档</a> ·
  <a href="https://muselinn.github.io/MusePi/changelog.html">更新日志</a> ·
  <a href="https://github.com/MuseLinn/MusePi/releases">Releases</a>
</p>

---

MusePi 是跨桌面、终端界面、Android 与鸿蒙（均含内置本地 Linux 运行时）的本地优先 AI 工作台。它统一整合多宿主机远程部署（WSL / Docker / SSH）、托管本地智能体（Claude Code、Codex、OpenCode、Grok）、可编辑文件与代码审阅、受管浏览器子代理、Cordis 能力中心、Code Mode 隔离沙箱执行，以及默认关闭的外部 API / OpenAI / 双栈 MCP 网关。MusePi 独立发版；参考项目只作为吸收来源，不作为版本对齐目标。

## 安装

### 桌面、移动与终端下载

从 [Releases 页面](https://github.com/MuseLinn/MusePi/releases)下载与版本匹配的桌面安装包和 Android 软件包。[MusePi 官网](https://muselinn.github.io/MusePi/)提供双语下载指引。

- **桌面端：** macOS `.dmg`、Windows 逐用户 `setup.exe`、Linux `.AppImage` / `.deb`。AppImage 需要 `libfuse.so.2`（FUSE 2）才能挂载。系统只有 FUSE 3 时，用 `APPIMAGE_EXTRACT_AND_RUN=1 ./MusePi-*.AppImage` 启动，或安装 `.deb`。
- **Android：** 从 `mobile-v*` 发行安装签名版 arm64 APK，内置 PRoot Ubuntu 24.04 本地 Linux 运行时、局域网近场雷达一键推送配对、Live Updates 锁屏审批与端到端加密同步。
- **鸿蒙：** `apps/harmony` 中的 ArkTS NEXT 原生壳内置 Linux 虚拟运行时、实况窗呼吸岛、折叠屏半开审批停靠与原生近场雷达推送配对（可用 DevEco Studio 构建，或从 `harmony-v*` 发行获取通用未签名 HAP）。
- **终端：** 优先通过 `bun install -g` 或一键安装脚本从 npm 渠道安装与更新 `musepi`（一键脚本会在缺少 Bun 时自动安装，仅在不可用或不支持时回退至 GitHub 独立二进制）。

推荐（npm 渠道）：

```sh
# 已安装 Bun >= 1.5.0 时直接安装（推荐）
bun install -g @musepi/pi-coding-agent
```

或使用一键安装脚本（自动配置 Bun，优先走 npm，不可用或当前平台不支持时回退至 GitHub 独立二进制）：

macOS、Linux 和 WSL：

```sh
curl -fsSL https://raw.githubusercontent.com/MuseLinn/MusePi/main/scripts/install.sh | sh
```

Windows PowerShell：

```powershell
irm https://raw.githubusercontent.com/MuseLinn/MusePi/main/scripts/install.ps1 | iex
```

备选包管理器（`npm`；要求 `PATH` 里已安装 Bun 1.5.0 或更新版本）：

```sh
npm install -g @musepi/pi-coding-agent
```

兜底独立单文件二进制（无需 Bun 运行时 / 适合 Linux musl）：从 [Releases 页面](https://github.com/MuseLinn/MusePi/releases)下载预编译 `musepi-<os>-<arch>`，或通过 `install.sh --binary` / `$env:PI_BINARY=1` 搭配 `install.ps1` 强制走二进制模式。

`musepi update` 对稳定版同样优先走 npm（可通过 `PI_NPM_REGISTRY` 覆盖 registry）。第一个可发布宿主插件通过 `musepi plugin install musepi-memory-musemem` 安装。预发布与 beta 通道构建不会进入 npm，发布运行会跳过 registry 上已存在的版本。

从源码安装（开发者；需要 Bun 1.5.0 或更新版本）：

```sh
git clone https://github.com/MuseLinn/MusePi.git
cd MusePi
bun run setup
bun run musepi
```

`sh` 安装脚本支持 `--npm`（强制走 npm、不回退二进制）、`--binary`（强制下载 GitHub 独立二进制）、`--ref <tag|commit|branch>` 和 `--source`。Windows 的 PowerShell 脚本通过 `irm | iex` 运行、没有命令行参数：运行前设置 `$env:PI_NPM=1`、`$env:PI_BINARY=1`、`$env:PI_REF`、`$env:PI_SOURCE=1` 或 `$env:PI_NPM_REGISTRY`。

预编译独立二进制自带运行时；npm/Bun 安装与源码安装需要 Bun 1.5.0 或更新版本。

### GitHub `@musepi` Runner 与本地 Worktree 接力

1. 在目标仓库安装 [MusePiBot](https://github.com/apps/musepibot)。
2. 运行 `musepi github install`（或在会话内输入 `/github install`，或在桌面端打开 **项目设置 → GitHub @musepi Runner**）。
3. 在仓库 Secrets 填入**你自己的**模型 API Key（例如 `OPENCODE_API_KEY`）并提交 `.github/workflows/musepi.yml`。之后在任意 Issue 或 PR 下评论 `@musepi <任务>` 即可触发，并用 `musepi github pr <number>`、`/github pr <number>` 或 PR 看板按钮一键检出到本地独立 Worktree 继续精修。

安全门禁、权限与自托管 broker 详情见 [docs/github-runner.zh-CN.md](docs/github-runner.zh-CN.md)。

## 主要能力

### 桌面工作台

- **智能体工作区与编排器：** 会话历史与分支、`history://current` 历史恢复、`provider/id` 模型路由、双模型编排器（规划／执行／审查）、斜杠与 Shell 命令、结构化文件与会话引用、支持渲染前预检自修复与版本折叠的互动组件、审批、上下文压缩和任务跟踪。
- **多宿主机与远程部署：** 侧栏统一管理本机与远程实例、跨宿主分屏与 Bot 转移、WSL / Docker / SSH 一键离线部署、局域网近场雷达推送确认配对、加密同步与跨端终端实时流桥接。
- **本地智能体与统一配额：** 在工作台与 Bot 车道托管一键安装、自动版本检测与回合间隙安全升级外部运行时（Claude Code、Codex、OpenCode、Grok），并将内置与本地智能体订阅配额整合为双环卡片，提供按模型、Bot 与项目分组的排行榜视图。
- **可编辑文件与审阅：** 标签页、非模态文件树、Monaco 与 Markdown 编辑、PDF / Office / 媒体查看、工具行悬浮快捷动作与单次编辑差异行号定位、Git 变更、问题和拉取请求。
- **可定制界面与动效：** 主题、强调色、密度、液态玻璃表面、合成器驱动的渐进式滚动边缘虚化、知识工作／软件工程双界面布局、共享指针光效总线与 1px 边缘近场高光、CodeMirror 平滑打字光标、带品牌微着色与星尘能量层的思考等级滑块、经典微动效与欢迎页双向变形飞行、命令面板、可配置快捷键、右侧面板、终端标签页和受管浏览器子代理。
- **桌面伙伴：** 完整的三种形态伙伴系统——香槟金 MusePi 品牌雪碧图（8×9 RGBA 网格）、6 款内置极简像素精灵（含品牌精灵**缪灵**、内置在线像素编辑器与 JSON 导入导出）以及 20+ 可随主题换肤的矢量轮廓；支持非持久化打字／工作流微反应、跟随光标落点的冬季震雪、状态气泡、托盘控制和跨窗口活动更新。
- **语音、IM 渠道与存储：** 离线与云端全栈语音（Qwen3-ASR、Kokoro-82M / Matcha-TTS、Edge Neural TTS、Gemini Transcribe 1）、双层实时语音通话、按住说话听写、会话级普通／隐身／临时记忆模式；同平台多账号 IM 渠道（飞书/Lark、Slack、Telegram、Discord、企业微信、钉钉、QQ、微信）支持实时流式卡片与跨端可点击审批；以及透明 Zstd 会话冷压缩、媒体入库瘦身与自动存储回收。
- **能力中心与插件：** Cordis 插件生命周期、市场与同源一键升级、能力检视器（完整 README、可点击建议提示词、技能、智能体、Hook、MCP 健康告警、侧栏 MCP 应用入口、主题色板一键切换），以及路径浏览探测／密钥脱敏／预设下拉配置输入。
- **Bot 车道与自动化：** 主 bot、置顶分区、bot 间私聊与群聊房间组成的 bot 团队，支持跨宿主工作面、计划与监听多触发器的例行任务、per-bot 电脑操控档位与分级预设模板。

### 智能体引擎与网关

- **Code Mode 隔离执行：** `run_code` 接入 QuickJS-ng WASM 沙箱、干跑校验与系统级进程隔离，支持后台运行、`setCodeMode` 会话热切换、编排器纯代码执行以及桌面端／终端统一渲染视图。
- **外部 API 与双栈 MCP 网关：** 默认关闭的本地 HTTP 网关，暴露 REST + SSE、OpenAPI 3.1、OpenAI 兼容接口与双栈 MCP（`2026-07-28` 与旧协议），提供加盐作用域令牌、私有 Bot 隔离、只记录元数据的审计日志、幂等运行账本与单工具级 MCP 预算淘汰。
- **核心运行时：** 多家模型供应商与路由控制、LSP 与 DAP 集成、并行子智能体、内置浏览器子代理、会话记忆（含 Gemini 向量模型）、ACP、首轮后锁定的预设系统，以及 Bun 1.5 原生运行时性能优化。

具体行为由 `docs/` 下的活文档说明，本 README 不重复维护完整功能清单。

## 架构分层：用户侧与模型侧

MusePi 将面向用户的交互入口与面向模型的执行原语按四层解耦，使工作台（Workbench）与 Bot 车道共享同一底座而不重复造轮子：

```mermaid
flowchart TB
  L3["L3 用户侧入口 — 模式命令（/plan、/vibe、/goal、/loop）、编排模式（/run-workflow [/wf、/workflowz]、/boost、/swarm、/teamwork）、魔法关键词"]
  L2["L2 模型侧工具与车道策略 — BUILTIN_TOOLS（task、list_workflows、run_workflow、eval、IRC 协作原语）| Bot 车道策略（BOT_DENIED_TOOL_NAMES + BOT_TOOL_NAMES）"]
  L1["L1 编排引擎层 — 动态工作流（workflow/：phase/parallel/pipeline/agent/gate/handoff/verify）、Eval REPL 桥接（eval/）、Bot 委派与群聊房间（bots/）"]
  L0["L0 执行原语底座 — runStructuredSubagent（task/structured-subagent.ts）、BudgetGuard 硬预算（task/budget-guard.ts）、Fail-Closed 沙箱约束、Worktree 隔离、IrcBus + SharedBoard"]
  L3 --> L2 --> L1 --> L0
```

- **能力审计与分层地图：** [docs/review/orchestration-capability-audit.md](docs/review/orchestration-capability-audit.md)
- **注册表防漂移校验：** `bun run scripts/check-capability-map.ts`

## 架构

```mermaid
flowchart LR
    subgraph CLIENTS["客户端"]
        DESKTOP["desktop-app<br/>Electron 工作台与独立小窗"]
        WEB["client-core<br/>共享 React 渲染与协作 Web UI"]
        MOBILE["mobile / harmony<br/>Android 与 HarmonyOS 壳"]
    end

    subgraph HOST["coding-agent"]
        RPC["daemon 服务<br/>JSON-RPC 与事件流"]
        CORDIS["Cordis 运行时<br/>第一方与外部插件"]
        SESSION["AgentSession<br/>journal 与 materialized view"]
    end

    subgraph ENGINE["智能体引擎"]
        CORE["agent · ai · catalog · wire · sdk"]
        TOOLS["工具 · TUI · LSP/DAP · collab"]
        NATIVE["natives 与 Rust crates"]
    end

    DESKTOP <-- "JSON-RPC / WebSocket" --> RPC
    WEB <-- "协作链接 / WebSocket" --> RPC
    MOBILE --> WEB
    RPC --> CORDIS --> SESSION --> CORE
    CORE --> TOOLS --> NATIVE
```

| 区域 | 职责 |
| --- | --- |
| `apps/desktop` | Electron 壳、桌面渲染端、官方 GUI 插件、安装器与更新器 |
| `packages/client-core` | 共享 React 组件、转录、widget、i18n 和协作 Web UI |
| `packages/client/*` | 细粒度 UI 原语、动效内核、主题、图表、插槽、插件市场与国际化包 |
| `packages/coding-agent` | CLI、daemon（单一 RPC 分发器上的 L2 宿主服务）、会话、工具、内置 Cordis 插件和扩展运行时 |
| `apps/mobile`、`apps/harmony` | Android 与 HarmonyOS 壳 |
| `packages/collab-proto`、`packages/wire`、`packages/sdk` | 传输、持久化契约和客户端 SDK |
| `packages/agent`、`packages/ai`、`packages/catalog` | 智能体循环、供应商客户端和模型目录 |
| `packages/tui` | 终端界面 |
| `packages/utils`、`packages/natives`、`crates/` | 共享工具与原生实现 |
| `tools/` | 基准与测试工具工作区（metaharness、TypeScript 编辑基准） |
| 其他包 | Hashline 编辑、压缩、记忆、工具选择和统计 |

契约与扩展边界见 [`docs/capability-seams.md`](docs/capability-seams.md)、[`docs/extensions-dev.md`](docs/extensions-dev.md)、[`docs/gui/design.md`](docs/gui/design.md) 和 [`docs/gui/implementation.md`](docs/gui/implementation.md)。

## 开发

使用 **Bun 1.5.0 或项目兼容策略允许的新版本**。各包的 `package.json` scripts 是命令依据。

```sh
bun run setup            # 安装依赖、构建 natives、链接 CLI
bun run build            # 构建定义了 build script 的工作区
bun run check            # TypeScript／工具链与 Rust 检查
bun run test             # 仓库测试运行器
bun run lint             # Bun lint 与 Rust lint
```

Bun 1.5 内置了 `bun check`、`bun lint` 和 `bun fmt`。由于本仓库已定义同名 package script，直接运行这些命令仍会执行包脚本，脚本内部通过 `--no-script` 调用内置命令（配置在 `bunfig.toml`）。仓库门禁请继续使用上面的包脚本：`bun run check` 还会运行工具检查，并在 Rust 输入有变更（或处于 CI）时运行 Rust fmt/clippy。`tsgo`（固定为 TypeScript 7.0 原生预览版）仅保留用于 `.d.ts` 声明发射（`packages/coding-agent/tsconfig.plugin-host.json` 与 `scripts/npm-publish.ts`）。默认发布二进制已启用 Bun 1.5 安全 CLI 裁剪、完整压缩与 ESM 零深度字节码（保留 `BUN_BE_BUN=1` 并自带宿主 Bun 回退），实验性 `--aot`（`bun compile`）仍为显式可选。

常用入口：

```sh
bun run musepi
bun --cwd=packages/coding-agent src/cli.ts serve --port 8300
bun run --cwd=apps/desktop desktop
```

不要直接编辑 `packages/catalog/src/models.json`；应修改生成器并重新生成。测试与冒烟运行必须使用隔离的配置和 daemon 目录。工程与验证规则见 `AGENTS.md` 和 `.agents/rules/`。

## 打包与发布

`ci.yml` 在发布门禁通过后发布独立终端二进制与 `SHA256SUMS.txt`。`gui-release.yml` 在版本标签上构建桌面工件和 Android 软件包，桌面发布包含 OTA 清单。`npm-publish.yml` 将稳定版公开 workspace 软件包（含 `@musepi/pi-tui` 等跨版本线依赖）发布到 npm 并在发布后校验 registry 可见性。`mobile-release.yml` 在 `mobile-v*` 标签上构建 Android APK 并发布到其独立发行中。版本标签指向已经在 `main` 上的提交、但原 main-push 运行没有发布终端产物时，`tui-release-recover.yml` 会等在跑的 CI 运行结束后补齐这些产物而不替换发布说明。发布运行一律跑全量变更面，不按本次推送的 diff 缩减。把发布标签移到已推送的提交上要走 `bun scripts/release.ts tag <tag> [<sha>]`，目标提交的 main-push CI 未通过时会拒绝。`release-reconcile.yml` 每周对照资产、更新清单、发布说明、更新日志分区与网站版本校验最新已发布版本，仅缺 TUI 产物时重新派发上传。macOS 分发需要遵循 [`docs/macos-signing-notarization.md`](docs/macos-signing-notarization.md) 中的签名与公证流程。

Windows 安装器先在 WebView2 向导中收集语言与安装选项，检查 MusePi 客户端是否正在运行，再显示真实的 NSIS 文件释放进度和完成页，不会用模拟进度掩盖后台安装。

只有明确要求发布时才运行发布流程。版本与更新日志规则见 `.agents/rules/release.md`。

## 文档与沿革

- [`docs/`](docs/)：产品与实现文档，按要求维护中英双语配对。
- [`packages/coding-agent/CHANGELOG.musepi.md`](packages/coding-agent/CHANGELOG.musepi.md)：发布说明。

## 致谢

MusePi 的架构与交互借鉴了若干开源项目的公开设计。感谢这些项目把设计开放出来：

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)：全插件 Cordis 组合模型、能力缝，以及生成式文档门禁，MusePi 的扩展体系以此对齐。
- [pi](https://github.com/badlogic/pi-mono)：本项目的上游分支来源。
- Cordis 框架，以及 MusePi 直接使用的 Superpowers、Modern Web Guidance 插件生态。
- [obsidian-prism](https://github.com/RMvdesi/obsidian-prism)（`GPL-3.0-only`，作者 `RMvdesi`）：仅作设计参考（clean-room Apache-2.0 独立实现，未复制任何代码、样式表或素材），涵盖指针追光边缘、空态统计等效文案、输入框底部棱镜反光、右键快捷操作栏与多宠互动舞台等交互理念。MusePi 为独立项目，与 obsidian-prism 或 RMvdesi 无附属或背书关系。
- [claudenoshujin/claude-web](https://github.com/claudenoshujin/claude-web)（作者 `lulu`）：伙伴叠罗汉互动概念的设计参考。
- [wp3171216237/dsh-TUI](https://github.com/wp3171216237/dsh-TUI)（`MIT`，Copyright (c) 2026 chimney / `@wp3171216237`）：`pixel:deepy`（「小深鲸」）的视觉概念灵感来源（钴蓝白肚像素鲸与喷水动作）。

除标明为上游分支或直接依赖的项目外，以上仅作设计参考。MusePi 独立发版，本仓库的代码、文档与默认值均为自有实现。

## 许可证与定制合作

MusePi 以 [Apache License 2.0](LICENSE) 发布。它是 MIT 许可的 pi 项目的分支，上游声明保留在 [NOTICE](NOTICE) 与 [LICENSES/MIT-pi.txt](LICENSES/MIT-pi.txt)。MusePi 名称与标识不在 Apache-2.0 的授权范围内。

当前核心能力全部开源免费，后续商业方案待定。如需工作流定制、插件集成或私有化部署，欢迎邮件联系 [universe_yuan@icloud.com](mailto:universe_yuan@icloud.com)。
