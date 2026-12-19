---
title: request_card
status: living
summary: Ask the user to save a payment card for checkout without the agent ever seeing its number or CVC.
scope:
  - packages/coding-agent/src/tools/request-card.ts
  - packages/coding-agent/src/secrets/agent-store.ts
  - packages/coding-agent/src/daemon/approval-bridge.ts
---

# request_card

> Ask the user to save a payment card for checkout, without ever seeing its number or security code.

Storage, scope and encryption live in [`docs/secrets.md`](../secrets.md); this page is the tool-facing contract.

## Source

- Entry: `packages/coding-agent/src/tools/request-card.ts`
- Prompt: `packages/coding-agent/src/prompts/tools/request-card.md`
- Store: `packages/coding-agent/src/secrets/agent-store.ts`
- UI/approval channel: `packages/coding-agent/src/daemon/approval-bridge.ts`

## Inputs

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | `string` | Yes | Card label matching `/^[A-Z][A-Z0-9_]{0,63}$/`, e.g. `VISA_PERSONAL`. |
| `purpose` | `string` | Yes | One line explaining what the payment is for. |
| `billing` | `string` | No | Saved contact name whose postal code is the billing address for this card. |

## Outputs

- `content[0].text`: JSON/detail text with the card name, `kind: "card"`, and status. It never contains the card number, CVC or full billing details.
- `details`: `{ name, kind, status, brand?, last4?, expMonth?, expYear? }`, where `status` is `"available"`, `"saved"` or `"cancelled"`.
- `list_secrets` shows only brand, last four digits, expiry and holder name for cards.

## Flow

1. Validate the name, purpose and optional billing contact (the contact must be usable in this workspace and granted to the asking bot).
2. If a readable, decryptable card with that name is already allowed in this workspace and for the bot, return `"available"` without opening a card.
3. If it exists but is blocked only by scope or bot grant, open an `allow` card instead of asking for the card number again.
4. Otherwise open a `fill` card with card number, expiry month/year, optional CVC, optional name on card and billing contact picker. The user fills it; the value goes into the encrypted secret store before the card settles.
5. Each `fill_card` browser action asks for a fresh per-use confirmation (origin, summary and target fields); there is no always-allow. Cards are never exported as environment variables or files.
6. With no interactive secret channel the tool throws and directs the user to the Vault instead of returning a placeholder.

## See also

- [`docs/secrets.md`](../secrets.md) — encrypted storage, scope, grants and card/contact rules.
- [`request_contact`](./request_contact.md) — collect a reusable billing/shipping contact.
- [`browser`](./browser.md) — `fill_card` fills a card into a checkout page after confirmation.
- [`list_secrets`](./list_secrets.md) — visibility of cards (metadata only).
