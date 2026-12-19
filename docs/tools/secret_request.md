---
title: secret_request
status: living
summary: Call an HTTPS endpoint with a stored HTTP-injection secret; the value is injected into the configured auth header and never returned.
scope:
  - packages/coding-agent/src/tools/secret-request.ts
  - packages/coding-agent/src/secrets/http-injection.ts
  - packages/coding-agent/src/secrets/agent-store.ts
---

# secret_request

> Call an HTTPS endpoint with a stored secret whose delivery is `http`. The value is decrypted only inside this local tool, placed in the configured authentication header, and never returned in the result, transcript or provider context.

The full storage, scope and HTTP-injection contract lives in [`docs/secrets.md`](../secrets.md); this page is the tool-facing root.

## Source

- Entry: `packages/coding-agent/src/tools/secret-request.ts`
- Prompt: `packages/coding-agent/src/prompts/tools/secret-request.md`
- Request runner: `packages/coding-agent/src/secrets/http-injection.ts`
- Plugin provider: `packages/coding-agent/src/plugins/session/tool-request-secret/index.ts`

## Inputs

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | `string` | Yes | Stored secret name with delivery `"http"` (matching `/^[A-Z][A-Z0-9_]{0,63}$/`). |
| `url` | `string` | Yes | `https://` URL whose exact origin (scheme, host, port) is in the secret's configured `origins`. |
| `method` | `string` | No | `GET` (default), `POST`, `PUT`, `PATCH`, `DELETE` or `HEAD`. |
| `headers` | `object` | No | Extra request headers; must not override the tool's injected authentication header (case-insensitive). |
| `body` | `string` | No | Optional body text; refused for `GET`/`HEAD`. |

## Outputs

- `details`: `{ name, delivery: "http", method, url, status, statusText?, redirects, truncated, bytes }`.
- `content[0].text` reports the HTTP status and response body with stored secret values redacted. Request headers and the injected authentication value are never returned.

## Behavior

- Authentication is injected as `Authorization: Bearer <value>` (`bearer`), the configured custom header (`header`), or `Authorization: Basic base64(username:value)` (`basic`).
- `http://`, credentials in the URL, origins outside the stored allowlist, and other delivery modes are refused with a clear error instead of making a request.
- Same-origin redirects are followed up to five hops; cross-origin redirects are refused. Requests time out after 30 seconds and bodies are capped at 1 MiB (the note says when truncated).
- A missing, locked, out-of-scope, bot-ungranted or non-`http` secret fails before any request; use `request_secret` to ask for an `http` credential or extend scope/grants.

## See also

- [`docs/secrets.md`](../secrets.md) — secret storage, delivery modes, `http` allowlists and redaction rules (see the "HTTP injection (`secret_request`)" section).
- [`request_secret`](./request_secret.md) — collect a credential from the user without exposing it.
- [`list_secrets`](./list_secrets.md) — list saved credentials and their delivery/scope metadata.
