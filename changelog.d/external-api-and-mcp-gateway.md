---
category: 新功能
---

- **统一外部 API、OpenAI 兼容接口与双栈 MCP 网关**：新增默认关闭的外部访问网关（REST、SSE、OpenAPI 3.1、OpenAI 兼容接口与双栈 MCP），提供加盐哈希作用域令牌、私有 Bot 隔离、只记录元数据的审计日志、幂等运行账本与「设置 → 外部 API 与 MCP」管理页；MCP 客户端支持 2026-07-28 与旧协议双栈自动协商、单工具预算精确淘汰与真实工具数上报。
  - EN: Unified External API, OpenAI-compatible, and dual-stack MCP gateway: added a default-off external gateway (REST, SSE, OpenAPI 3.1, OpenAI-compatible endpoints, and dual-stack MCP) with salted scoped tokens, private-bot isolation, metadata-only audit logs, idempotent run ledgers, and a Settings → External API & MCP management page; the MCP client adds automatic 2026-07-28/legacy protocol negotiation, per-tool budget eviction, and accurate tool counts.
