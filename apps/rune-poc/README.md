# MusePi Rune POC (`apps/rune-poc`)

独立的薄 Rust/Rune 原型客户端，与根 `Cargo.toml` workspace 完全隔离（不影响 MusePi 现有 Electron 客户端构建与检查）。用于在同一份本地 daemon JSON-RPC/WebSocket 协议下实测以下 5 个边界：

1. **单一共用 `Draft -> Session` 输入框**：对齐 OpenCode (Rune) 架构，空态 `Route::Draft` 与会话态 `Route::Session` 共用同一个 `composer_dock`（固定 `.key("composer")` 与 `.matched(...)` 飞行动画），发送首条消息时原地晋升为 `Route::Session`，不像 MusePi Electron 当前拆分 `HeroComposer` / `SessionComposer`。
2. **长会话流**：`El::virtual_rows` + `GrowthSpec::default()` + `memo`，仅挂载可视窗口与 overscan 行；`--fixture` 载入明确标记的 240 轮（480 条）合成压测样本，不冒充真实 daemon 数据。
3. **中文 IME**：通过 `rune-edit::TextEdit`（Windows IMM32 preedit/clause 原生桥）在输入框底部实时回显 `is_composing()`、`preedit()`、字符数/字节数，验证组字期间 `Enter` 不会误触发提交。
4. **Windows 11 Acrylic / Mica**：支持运行时切换 `WindowBackdrop::{None, Mica, MicaAlt, Acrylic}`（`DWMSBT_*`），并启用 `rune` 的 `windows-system-material` feature。注意：Windows 11 的 Mica / Desktop Acrylic 在**窗口失焦**时由 DWM 自动回退为纯色中性背景，界面中同步显示 `cx.window_backdrop().is_active()` 与 `window_focused`。
5. **截图批注与插件宿主边界**：
   - 截图批注：可复用 Rune 原生 `canvas` / `Shape` / `Pixels`（参考 `examples/sketch`、`examples/rich-clipboard`），需自行补齐框选/文字/箭头/导出合成层。
   - 插件宿主：Rune 无 Chromium DOM，无法直接运行现有 Electron React/CSS 插件面板；需走两条路之一：（a）JS/TS daemon 侧继续跑 Cordis 逻辑，UI 通过声明式 Schema/RPC 渲染；（b）使用 `rune-psychoscript` 沙箱脚本渲染轻量插件视图。

## 依赖说明（固定版本）

`Cargo.toml` 固定指向本机已缓存且上游可验证的 Rune commit：

- `https://github.com/anomalyco/rune` @ `ba5908636fc9d4dae6a3fd40ba67d495bb36c260`
- 同时显式列出全部 9 个 `[patch.crates-io]`（Cargo 不继承依赖的 `[patch]`）
- 启用 `accessibility`、`embedded-fonts`、`png`、`svg`、`windows-system-material`（跳过 Linux-only `dbus`/`x11`/`wayland` 以缩减 Windows 编译面）

升级版本时，先检查新版 `rune/Cargo.toml` 的 `[patch.crates-io]` 清单，确保所有 `rev` 同步。

## 运行与测试

不会自动读取或写入生产 `~/.musepi`；必须显式指定 `--ws-url`、`--daemon-dir` 或 `MUSEPI_DAEMON_DIR`，否则默认停留在未连接状态并可手动载入 `--fixture`。

```powershell
# 单元测试（含真实 loopback WS 握手/鉴权/建会话/订阅/流式事件 + Runtime 晋升测试）
cargo test

# 连接隔离的本地 daemon
cargo run -- --daemon-dir C:\path\to\isolated-daemon-dir

# 无头渲染检查（debug 构建内置 --snap / --tree / --scene）
cargo run -- --snap target/draft.png --scene draft --size 1160x760
cargo run -- --snap target/fixture.png --scene fixture --size 1160x760
```

## 本机实测发现（Intel Arc Dx12, Windows）

- **首帧与初始化**：`gpu init 149.1 ms`、`first frame 38.33 ms`（debug 构建，未开 release 优化）；debug `.exe` 体积 `39.59 MB`（`39,590,912` B）。
- **虚拟列表验证**：480 条合成消息（240 轮）下，`--tree` 实测仅挂载 **32** 行（`layout nodes 198`，`glyphs 954`，`1005 instances`）。
- **CJK 分词告警**：默认未开 `segmenter-dictionaries` 时，无头渲染 stderr 大量输出 `ICU4X data error: No segmentation model for complex script: Chinese/Japanese`（中文字形本身经系统回退渲染清晰，但分词/双击选词与词跳转需关注；正式迁移应评估启用 `rune/segmenter-dictionaries`，约 `+1.9 MB`）。
- **WebSocket 握手细节**：`tungstenite` 0.30 不像浏览器 `WebSocket` 那样自动补 `/`；`ws://127.0.0.1:<port>?token=...` 必须规范化为 `ws://127.0.0.1:<port>/?token=...`（已由 `protocol.rs` 与真实 loopback WS 单元测试验证）。
- **未实测项（诚实标注）**：尚未在真实 Windows 11 前台窗口人工交互实测中文输入法（搜狗/微软拼音）候选框定位、DWM Mica/Acrylic 失焦回退观感、真实 `musepi serve` LLM 流式输出，以及 `windows-system-material` 逐元素 `HostBackdropBrush` 效果。
