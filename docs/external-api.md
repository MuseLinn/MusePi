# External API & MCP Gateway

English | [中文](external-api.zh-CN.md)

MusePi provides a single, opt-in local HTTP gateway that exposes authorized bots and group chats across:

- **REST + SSE**: `/v1/health`, `/v1/capabilities`, `/v1/bots`, `/v1/groups`, `/v1/runs`, `/v1/runs/{id}`, `/v1/runs/{id}/events`, `/v1/runs/{id}/cancel`
- **OpenAPI 3.1**: `/v1/openapi.json`
- **OpenAI-compatible chat**: `/compat/openai/v1/models`, `/compat/openai/v1/chat/completions` (streaming SSE and non-streaming JSON; response headers include `X-MusePi-Run-Id` and `X-MusePi-Status`)
- **Dual-stack MCP Streamable HTTP**: `/mcp` (supports `2026-07-28` `server/discover` + `_meta` envelopes and legacy `2024-11-05`–`2025-11-25` `initialize` handshakes)

Configure and monitor the gateway globally under **Settings → Workspace & Capabilities → External API & MCP** (`app://settings/external-api`).

## Defaults & Discovery

- **Off by default** (`api-config.json` sets `enabled: false`, `host: "127.0.0.1"`, `port: 17830`, `openaiCompat: true`).
- Binding outside `127.0.0.1` / `localhost` / `::1` requires explicit confirmation (`confirmLan: true`).
- When running, the daemon writes `~/.musepi/run/api-endpoint.json` (`0600`) with `baseUrl`, `mcpUrl`, `openaiUrl`, `openapiUrl`, `pid`, `instanceId`, and `startedAt` — never tokens — and removes it on shutdown only when owned by that process.

## Authentication, Scopes & Privacy

- Tokens use the format `mp_live_<keyId>_<secret>` (256-bit random secret) and are shown **once** on creation. Only a per-token salted SHA-256 hash persists in `<agentDir>/api-tokens.json` (`0600`).
- Pass tokens only via `Authorization: Bearer <token>`. Query parameters (`?token=`, `?api_key=`, `?access_token=`) are always rejected with `401`.
- Browser `Origin` headers are rejected with `403`, and loopback listeners reject non-loopback `Host` headers (`403`) to prevent DNS rebinding.
- Scopes:
  - `read`: list authorized bots/groups, inspect runs and works, list OpenAI models.
  - `message`: start bot/group/delegation runs, call `/compat/openai/v1/chat/completions`, cancel runs.
  - `team:manage`: inspect cross-token runs and read bot identity/persona notes (`musepi_bot_get`; requires explicit confirmation).
- Target scope is either `selected` (explicit bot/group allowlist) or `all_public`. **Private bots (`private: true`) are never included in `all_public`** and require explicit selection plus confirmation; re-verified live on every request.
- Optional expiry (`expiresAt`), `paused`, `maxConcurrentRuns`, and `rateLimitPerMin` (`429` + `Retry-After`) are enforced per token.

## MCP Tools

Exposed tools on `/mcp` are filtered dynamically by the token's granted scopes:

- `read`: `musepi_list_bots`, `musepi_list_groups`, `musepi_get_run`, `musepi_check_work`
- `message`: `musepi_send_to_bot`, `musepi_send_to_group`, `musepi_delegate_bot`, `musepi_cancel_run`
- `team:manage`: `musepi_bot_get`

## Audit & Run Tracking

- Metadata-only request logs persist in `<agentDir>/api-audit.jsonl` (`0600`, capped at 5,000 entries). Tokens, message text, and model replies are never written.
- External runs persist in `<agentDir>/api-runs.json` (`0600`, capped at 500 entries) and support `Idempotency-Key` deduplication (same key + different payload returns `409`). Any stale `queued`/`running` run settles to `stopped` (`host-restarted`) on reboot.

## Legacy Per-Bot MCP Tokens

Existing per-bot `mcp-token` files on the legacy loopback bot MCP listener (`mcp.port`) remain revocable from each bot's right panel until migrated to the unified gateway.
