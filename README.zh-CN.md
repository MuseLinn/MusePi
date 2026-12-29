<p align="center">
  <img src="assets/readme-banner.gif" width="1200" alt="MusePi — 你的 AI 搭档，不止写代码">
</p>

<p align="center">
  <strong>MusePi</strong> — 你的 AI 搭档，不止写代码
</p>

<p align="center">
  <code>musepi</code> CLI · Electron 桌面 GUI · Cordis 插件 · daemon 服务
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

MusePi 集编程智能体、Electron 工作台、终端界面和远程客户端于一体。桌面端提供可编辑文件工作区、代码审阅工具、受管浏览器、桌宠，以及管理第一方和第三方 Cordis 插件的能力中心。MusePi 独立发版；参考项目只作为吸收来源，不作为版本对齐目标。

## 安装

### 桌面、移动与终端下载

从 [Releases 页面](https://github.com/MuseLinn/MusePi/releases)下载与版本匹配的桌面安装包和 Android 软件包。[MusePi 官网](https://muselinn.github.io/MusePi/)提供双语下载指引。

- **桌面端：** macOS `.dmg`、Windows 逐用户 `setup.exe`、Linux `.AppImage` / `.deb`。AppImage 需要 `libfuse.so.2`（FUSE 2）才能挂载。系统只有 FUSE 3 时，用 `APPIMAGE_EXTRACT_AND_RUN=1 ./MusePi-*.AppImage` 启动，或安装 `.deb`。
- **Android：** 安装 `mobile-v*` 发行中的 arm64 APK，再与局域网内的主机配对。
- **鸿蒙：** `apps/harmony` 中的 NEXT WebView 壳用 DevEco Studio 构建，暂未发布预编译安装包。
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

- **智能体工作区：** 会话历史与分支、使用 `provider/id` 的模型选择、斜杠命令、Shell 命令、文件与会话引用、审批、上下文压缩和任务跟踪。
- **可编辑文件：** 标签页、非模态文件树、Monaco 编辑、Markdown 编辑、文档与媒体查看、选区引用、Git 变更、问题和拉取请求。
- **可定制界面：** 主题、强调色、密度、液态玻璃表面、知识工作／软件工程双界面布局、共享指针光效总线与 1px 边缘近场高光、CodeMirror 平滑打字光标、带品牌微着色与星尘能量层的思考等级滑块、命令面板、可配置快捷键、右侧面板、终端标签页和受管内置浏览器。
- **用量洞察与交互引导：** 可折叠的空态统计卡片、经典书目 Token 等效换算、总计／计费口径切换、线性配额耗尽预测、点击模型联动聚焦趋势，以及带方向动画与实时预览的交互式引导。
- **语音、隐私与通知：** 输入框内流式听写、Windows 按住说话、会话级普通／隐身／临时记忆模式，以及在当前应用会话内保留 toast 历史的内存通知中心。
- **桌面伙伴：** 完整的三种形态伙伴系统——全新重绘的香槟金 MusePi 品牌雪碧图（8×9 RGBA 网格）、6 款内置极简像素精灵（含品牌精灵**缪灵**、内置在线像素编辑器与 JSON 导入导出）以及可随主题换肤的矢量轮廓；支持非持久化打字／工作流微反应、跟随光标落点的冬季震雪、状态气泡、托盘控制和跨窗口活动更新。
- **能力中心：** 管理技能、插件和市场软件包。官方模块与外部软件包共用 Cordis 生命周期和组件可用性，不维护第二套软件包开关。
- **远程访问：** 通过加密链接协作、连接远程 daemon 实例，并使用移动客户端管理会话。
- **Bot 车道与自动化：** 主 bot、置顶分区、bot 间私聊与群聊房间组成的 bot 团队；代码模式四档（关/混合/脚本/仅代码），另可跟随全局；计划与监听多触发器的例行任务；per-bot 电脑操控档位与分级预设模板。

### 智能体引擎

- 支持多家模型供应商与路由控制，集成 LSP、DAP、并行子智能体、会话记忆、ACP，以及本地或远程协作。
- 提供文件、搜索、Shell、代码智能、浏览器、桌面、GitHub、图像、语音、记忆和技能工具。可选工具由设置与扩展范围控制。
- 预设组合扩展选择、提示词段落和设置。会话预设会在首轮后锁定。

具体行为由 `docs/` 下的活文档说明，本 README 不重复维护完整功能清单。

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
bun run lint             # Biome 与 Rust lint
```

Bun 1.5 内置了 `bun check`、`bun lint` 和 `bun fmt`。由于本仓库已定义同名 package script，直接运行这些命令仍会执行包脚本；传入 `--no-script` 才会调用内置命令。仓库门禁继续使用既有工具：`bun run check` 对 TypeScript 运行 Biome、工具检查和 `tsgo`（固定为 TypeScript 7.0 原生预览版），Rust 输入有变更（或处于 CI）时再运行 Rust fmt/clippy；`bun run lint` 与 `bun run fmt` 使用 Biome。内置命令目前不能直接替换：`bun lint` 和 `bun fmt` 不读取 `biome.json`，`bun check` 使用 TypeScript 7.1（目前会对 `packages/ai/src/auth-broker/wire-schemas.ts` 报错，而固定的 `tsgo` 接受当前代码），内置格式化器的输出也与已提交的 Biome 风格不一致。提交门禁请继续使用上面的包脚本。`bun compile`（Bun 1.5 的实验性提前编译）尚未用于发布二进制流水线。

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
