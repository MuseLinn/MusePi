---
category: 修复
---

- **例行任务重启与事件排队更可靠**：守护进程重启后会清掉卡住的“运行中”状态，事件型任务不会在创建后被误当成定时任务执行，通道/聊天消息在任务忙碌时会排队而不是被丢弃，非法 cron 表达式会被拒绝，HTTP 监视把非 2xx 当作检查失败。
  - EN: Routines recover after restart and queue busy events: a daemon restart clears a stuck running state, event-only tasks no longer fire as fake schedules, channel and chat messages queue while a run is busy, invalid cron expressions are rejected, and HTTP watches treat non-2xx responses as check failures.
