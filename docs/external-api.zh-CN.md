# 外部 API 与 MCP 网关

[English](external-api.md) | 中文

MusePi 提供一个**默认关闭、全局统一**的本地 HTTP 网关，在同一套 Bearer 鉴权、权限矩阵、隐私隔离与审计核上暴露以下协议面：

- **REST + SSE**：`/v1/health`、`/v1/capabilities`、`/v1/bots`、`/v1/groups`、`/v1/runs`、`/v1/runs/{id}`、`/v1/runs/{id}/events`、`/v1/runs/{id}/cancel`
- **OpenAPI 3.1**：`/v1/openapi.json`
- **OpenAI 兼容接口**：`/compat/openai/v1/models`、`/compat/openai/v1/chat/completions`（支持流式 SSE 与非流式 JSON，响应头含 `X-MusePi-Run-Id` 与 `X-MusePi-Status`）
- **双栈 MCP Streamable HTTP**：`/mcp`（同时支持 `2026-07-28` `server/discover` + `_meta` 信封与 `2024-11-05`–`2025-11-25` `initialize` 握手）

统一管理入口位于 **设置 → 工作区与能力 → 外部 API 与 MCP**（深链 `app://settings/external-api`）。

## 默认配置与本机发现

- **默认关闭**：`<agentDir>/api-config.json` 默认 `enabled: false`、`host: "127.0.0.1"`、`port: 17830`、`openaiCompat: true`。
- 绑定到非回环地址（`127.0.0.1` / `localhost` / `::1` 之外）需要显式二次确认（`confirmLan: true`）。
- 启动后原子写入 `~/.musepi/run/api-endpoint.json`（权限 `0600`，含 `baseUrl`、`mcpUrl`、`openaiUrl`、`openapiUrl`、`pid`、`instanceId`、`startedAt`，**绝不包含 Token**）；关闭时仅当归属自身进程才移除。

## 鉴权、Scope 与隐私隔离

- 令牌格式为 `mp_live_<keyId>_<secret>`（256-bit 随机熵），**明文仅在创建时展示一次**；`<agentDir>/api-tokens.json`（`0600`）仅保存加盐 SHA-256 哈希。
- 仅接受 `Authorization: Bearer <token>` 请求头；URL query 参数（`?token=`、`?api_key=`、`?access_token=`）一律返回 `401`。
- 鉴权前拒绝所有带浏览器 `Origin` 头的请求（`403`），回环监听时拒绝非回环 `Host` 头（`403`），防止 DNS rebinding。
- 权限域（`scopes`）：
  - `read`：列出授权的 Bot / 群聊、查看 Run 与协作工单、列出 OpenAI 模型。
  - `message`：向授权 Bot / 群聊发起消息或委派任务、调用 `/compat/openai/v1/chat/completions`、取消 Run。
  - `team:manage`：跨令牌查看 Run 与读取 Bot 详情/人格（`musepi_bot_get`，创建需显式确认）。
- 目标范围支持 `selected`（显式勾选）与 `all_public`（全部公开）。**隐私 Bot（`private: true`）永远不包含在 `all_public` 中**，必须显式勾选并二次确认；每次请求均按最新 Bot 状态实时校验。
- 支持可选有效期（`expiresAt`）、暂停/恢复（`paused`）、最大并发 Run（`maxConcurrentRuns`）与每分钟限流（`rateLimitPerMin`，超限返回 `429` 与 `Retry-After`）。

## MCP 工具裁剪

`/mcp` 根据当前令牌授予的 `scopes` 动态暴露工具：

- `read`：`musepi_list_bots`、`musepi_list_groups`、`musepi_get_run`、`musepi_check_work`
- `message`：`musepi_send_to_bot`、`musepi_send_to_group`、`musepi_delegate_bot`、`musepi_cancel_run`
- `team:manage`：`musepi_bot_get`

## 审计日志与 Run 账本

- 审计日志写入 `<agentDir>/api-audit.jsonl`（`0600`，上限 5,000 条），仅记录元数据（时间、令牌名、方法、路径、目标、状态码与耗时），绝不记录令牌原文、消息正文或模型回复。
- 外部 Run 写入 `<agentDir>/api-runs.json`（`0600`，上限 500 条），支持 `Idempotency-Key` 幂等去重（同 key 不同内容返回 `409`）；宿主重启后未收口的旧 Run 自动置为 `stopped`（`host-restarted`）。

## 旧版 per-bot MCP 令牌兼容

旧版回环 Bot MCP 监听（`mcp.port`）及既有 `mcp-token` 保持兼容；若某个 Bot 仍留有旧令牌，其右面板会显示迁移提示并支持一键吊销。
