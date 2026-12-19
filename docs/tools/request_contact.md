---
title: request_contact
status: living
summary: Ask the user to save a contact or address for filling web forms without exposing its fields to the agent.
scope:
  - packages/coding-agent/src/tools/request-contact.ts
  - packages/coding-agent/src/secrets/agent-store.ts
  - packages/coding-agent/src/daemon/approval-bridge.ts
---

# request_contact

> Ask the user to save a contact / address for filling web forms, without the stored values ever reaching the agent.

Storage, scope and encryption live in [`docs/secrets.md`](../secrets.md); this page owns the tool-facing contract.

## Source

- Entry: `packages/coding-agent/src/tools/request-contact.ts`
- Prompt: `packages/coding-agent/src/prompts/tools/request-contact.md`
- Store: `packages/coding-agent/src/secrets/agent-store.ts`
- UI/approval channel: `packages/coding-agent/src/daemon/approval-bridge.ts`

## Inputs

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | `string` | Yes | Contact label matching `/^[A-Z][A-Z0-9_]{0,63}$/`, e.g. `HOME_ADDRESS`. |
| `purpose` | `string` | Yes | One line explaining which form or checkout this contact is for. |

## Outputs

- `content[0].text`: JSON/detail text with the contact name, `kind: "contact"`, status and a boolean overview only.
- `details`: `{ name, kind, status, contact? }`, where `status` is `"available"`, `"saved"` or `"cancelled"` and `contact` is `{ name, hasAddress, hasPhone, hasEmail }` — never the values.
- `list_secrets` shows only the same name + presence flags for contacts.

## Flow

1. Validate `name` and `purpose`.
2. If a readable, decryptable contact with that name is already allowed in this workspace and for the asking bot, return `"available"` without opening a card.
3. If it exists but is blocked only by workspace scope or bot grant, open an `allow` card instead of re-asking for the fields.
4. Otherwise open a `fill` card with nine optional fields (name, address line 1/2, city, region/state, postal code, country, phone, email); at least one is required. The user fills it and the encrypted store persists it before settlement.
5. A card may bind this contact as its billing contact for its postal code; `fill_contact` types name/email/phone/address into a page only after a fresh per-use confirmation.

## See also

- [`docs/secrets.md`](../secrets.md) — encrypted storage, scope, grants and contact rules.
- [`request_card`](./request_card.md) — collect a payment card with an optional billing contact.
- [`browser`](./browser.md) — `fill_contact` fills a contact into a page after confirmation.
- [`list_secrets`](./list_secrets.md) — visibility of contacts (flags only).
