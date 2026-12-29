---
category: 改进
---

- **[终端] TUI 发布、下载与更新优先走 npm**：修复跨版本线依赖（`@musepi/pi-tui`）随主版本发布时的遗漏并增加发布后 registry 校验，标注 `@musepi/pi-coding-agent` 为 npm 分发通道；补齐 npm 安装形态的内置文档索引与插件发现路径；`install.sh`、`install.ps1`、官网与安装指引改为优先通过 npm 安装和更新，并保留 GitHub 预编译二进制作为回退，修复 beta 更新通道在 npm 仅发布稳定版时跳过 `channel-beta` 的问题。
  - EN: [TUI] npm-first publishing, installation, and updates: include cross-family workspace dependencies (such as `@musepi/pi-tui`) ahead of their consumers during npm publishing with post-publish registry verification, declare `musepi.dist: "npm"` on `@musepi/pi-coding-agent`, ship `dist/docs-index.generated.txt` and resolve npm-installed bundled plugin roots, default `install.sh`, `install.ps1`, docs, and the website to npm with GitHub binary fallback, and check GitHub `channel-beta` when npm only serves a stable `latest` release.
