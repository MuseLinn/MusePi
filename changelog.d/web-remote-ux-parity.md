---
category: 改进
---

- **浏览器打开完整桌面界面**：`musepi serve --web-port` 默认提供与桌面客户端相同的工作区；本机回环访问无需登录，局域网或远程访问仍需令牌。
  - EN: Browser opens the full desktop workspace: `musepi serve --web-port` now serves the same desktop UI by default; loopback access needs no login, while LAN or remote access still requires a token.
- **网页端文件与剪贴板可用**：浏览器中的复制、图片预览、打开/下载主机文件，以及选择主机路径，不再依赖 Electron 桥。
  - EN: Web file and clipboard actions work: copy, image preview, opening or downloading host files, and choosing host paths no longer depend on the Electron bridge.
- **远程连接更顺**：连接 SSH 或 Docker 目标时会自动拉起转发；隧道恢复后清除旧错误；设备授权列表显示到期时间；只读设备看到明确提示，会话被撤销后回到登录。离线、重连和延迟过高时会显示横幅。
  - EN: Remote connections recover more cleanly: connecting to an SSH or Docker target starts the forward automatically, a recovered tunnel clears the old error, grant rows show expiry, view-only devices see a clear banner, and a revoked session returns to sign-in. Offline, reconnecting, and high-latency states show a banner.
- **浏览器隐藏桌面进程操作**：网页端实例菜单不再显示重启守护进程和退出应用，这两项只在桌面壳里可用。
  - EN: Browser hides desktop process actions: the web instance menu no longer offers daemon restart or quit, which only the desktop shell can perform.
