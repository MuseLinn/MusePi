---
title: request_one_time_code
status: living
summary: Ask the person for a one-time verification code, hold it in daemon memory for ten minutes, and let browser fill_code consume it without showing it to the agent.
scope:
  - packages/coding-agent/src/tools/request-one-time-code.ts
  - packages/coding-agent/src/secrets/one-time-code-vault.ts
  - packages/coding-agent/src/daemon/approval-bridge.ts
---

# request_one_time_code

> Ask the person for a one-time verification code (SMS, email, authenticator) and hold it on this machine. The agent never sees the code.

## Source

- Entry: `packages/coding-agent/src/tools/request-one-time-code.ts`
- Prompt: `packages/coding-agent/src/prompts/tools/request_one_time_code.md`
- Vault: `packages/coding-agent/src/secrets/one-time-code-vault.ts`
- UI/approval channel: `packages/coding-agent/src/daemon/approval-bridge.ts`

## Inputs

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `origin` | `string` | Yes | Exact page origin needing the code: `https` scheme + host + optional port (plain `http` only for `localhost`/`127.0.0.1`). |
| `purpose` | `string` | Yes | One line describing which verification step this code is for, shown on the card. |

## Outputs

- `details`: `{ status: "received" | "cancelled", origin, expiresAt? }`. `expiresAt` is epoch milliseconds when a code was received; no code, length or value appears in output or details.
- The result note tells the agent to call `browser` with `action: "fill_code"` on a tab at the exact same origin, or to continue without that step if cancelled.

## Flow

1. Validate `purpose` and normalize `origin` through the one-time-code origin rules.
2. Park on the approval bridge (`code-request` card); the GUI answers via `code.answer`. The code is validated and stored only in daemon memory for ten minutes, bound to this session (or bot) and the exact origin.
3. `browser` `action: "fill_code"` on a matching-origin tab types the stored code into the page and consumes it (single use). A code for another origin, bot/session or an expired code is refused.
4. Cancel/timeout yields `status: "cancelled"` with no code held. A host without an interactive one-time-code channel also returns `"cancelled"` and tells the agent to ask the person to finish the step or continue without it.

## See also

- [`browser`](./browser.md) — `fill_code` types a held code into the matching page.
- [`browser_handoff`](./browser_handoff.md) — hand a browser step to the person when automation cannot proceed.
- [`docs/secrets.md`](../secrets.md) — related secret and approval surfaces.
