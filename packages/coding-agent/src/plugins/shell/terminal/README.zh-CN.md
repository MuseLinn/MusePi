# 终端

为 TUI 与 GUI 终端提供支持自动回退的 `bun-pty` 与 `node-pty` 伪终端后端。

## 核心能力

- **双 PTY 后端**：支持 `bun-pty` 与 `node-pty`，当首选后端不可用时自动回退。

## 配置

- `terminal.provider`：首选的 PTY 后端提供方。
- `terminal.showImages`：在终端中启用内联图片显示。
- `terminal.showProgress`：显示终端进度指示。
