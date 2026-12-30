---
category: 修复
---

- **网页端本机连接走同源通道**：浏览器打开网关工作区后，本机主机通过同源 `/ws` 连接，不再误连 `127.0.0.1:8300` 并弹出失败提示。
  - EN: Web local host uses the same-origin channel: after the gateway workspace opens, the local host connects through same-origin `/ws` and no longer dials `127.0.0.1:8300` or shows a failed-connect toast.
