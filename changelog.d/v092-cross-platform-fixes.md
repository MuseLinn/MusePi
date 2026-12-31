---
category: 修复
---

- **[桌面端] 修复 Windows 任务栏图标与应用标识**：Windows 窗口与快捷方式显式绑定 `.ico` 图标和 `com.musepi.gui` `AppUserModelID`，解决任务栏误显示默认 Electron 图标的问题。
  - EN: [Desktop] Fix Windows taskbar icon and app identity: Windows windows and shortcuts now bind the `.ico` icon and `com.musepi.gui` `AppUserModelID` so the taskbar shows MusePi instead of the default Electron icon.
- **[桌面端] 修复操作提示嵌套按钮、复制错误反馈与编排器文案**：拆分操作提示条中的嵌套按钮结构，为代码块与 Mermaid 图表补充复制失败反馈，并完善编排器多语言文案。
  - EN: [Desktop] Fix nested toast buttons, clipboard feedback, and orchestrator copy: resolved nested button markup in action toasts, added error feedback when copying code or Mermaid blocks fails, and completed orchestrator localization strings.
- **[移动端] 加固 Android 原生能力与手机询问卡排版**：完善预测性返回、`ACTION_SEND_MULTIPLE` 多图分享、生物识别与局域网插件清理、实时活动会话深链及旋转时输入法安全区同步；修复手机端询问卡缺少样式导致的图标撑满与按钮被底栏遮挡问题，将停靠区移至输入框上方。
  - EN: [Mobile] Harden Android native bridges and phone ask-card layout: improved predictive back, `ACTION_SEND_MULTIPLE` multi-image sharing, biometric and LAN discovery cleanup, Live Activity session deep links, and rotation IME inset sync; restored phone ask-card styles to keep header icons sized and moved the ask dock above the composer so submit clears the floating tab bar.
