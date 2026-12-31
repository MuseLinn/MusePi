---
category: 改进
---

- **守护进程按需加载重模块**：serve 的静态导入不再包含原生桌面模块、统计聚合、OAuth 登录流和完整模型目录，这些能力改到首次真正用到时再加载。
  - EN: Daemon heavy modules load on first use: serve no longer statically imports native desktop bindings, stats aggregation, OAuth login flows, or the full model catalog.
- **长会话翻历史更快**：向上翻页和读取轮次索引不再先物化整份会话快照，只读取需要的条目页。
  - EN: Faster long-session history: scrolling older messages and loading the turn index no longer materializes the full session snapshot first.
- **流式回复更省刷新**：终端流式输出只重绘正在生成的回复和工具卡片；会话列表标题改为一次批量查询。
  - EN: Cheaper streaming refresh: the TUI redraws only the live reply and tool cards while tokens arrive, and session-list titles are resolved in one batched query.
