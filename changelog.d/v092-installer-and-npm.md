---
category: 改进
---

- **[桌面端] Windows 安装器与右栏最大化体验升级**：安装器新增应用图标、任务栏进度条、真实解压进度与分步界面，加固卸载防自杀与重启恢复；右栏单栏与分屏最大化统一至顶栏，采用两阶段收起动画。
  - EN: [Desktop] Upgraded Windows installer and right-panel maximize flow: the installer adds an app icon, taskbar progress, real extraction tracking, a stepper UI, and hardened uninstall and reboot recovery; single and split right-panel maximize controls unify in the top bar with a two-phase collapse animation.
- **[终端] npm 发布包瘦身与校验退避重试**：`@musepi/pi-coding-agent` 发布包排除测试文件、`tsbuildinfo` 与源码映射以减小下载体积，发布后 registry 校验改为封顶渐进退避重试。
  - EN: [TUI] Slimmer npm package and resilient verification: `@musepi/pi-coding-agent` tarballs exclude tests, tsbuildinfo files, and source maps, and post-publish npm registry verification uses capped progressive retry backoff.
