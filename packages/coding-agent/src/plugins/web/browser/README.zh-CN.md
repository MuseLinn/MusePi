# 浏览器

提供脚本化 Chromium 自动化与应用内浏览器桥接能力，用于网页检查与交互流程。

## 核心能力

- **脚本化浏览器与应用内桥接**：自动化控制 Chromium 会话并连接应用内浏览器桥接。
- **会话提示词注入**：在 `session_start` 且 `ctx.systemPrompt.host` 可用时注册浏览器指引提示词。

## 配置

- `browser.headless`：以无头模式运行 Chromium。
- `browser.cdpUrl`：可选的 Chrome DevTools Protocol 地址，用于附着到已有浏览器实例。
