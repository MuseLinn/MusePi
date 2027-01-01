---
category: 修复
---

- **守护进程安全校验与定时任务稳定性修复**：收紧了本地服务的 `Host`/`Origin` 校验，修正了禁用或删除定时任务后的准入保护与失败退避，并增强了异常退出清理与浏览器内存回收。
  - EN: Daemon request validation and schedule resilience: Tightened local `Host`/`Origin` header checks, enforced admission guards and failure backoff for disabled or deleted schedules, added graceful crash teardown, and capped Chromium BFCache retention.
