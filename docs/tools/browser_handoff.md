---
title: browser_handoff
status: living
summary: Hand a browser step to the person and park until they take over the bot's tab and hand it back.
scope:
  - packages/coding-agent/src/tools/browser-handoff.ts
  - packages/coding-agent/src/tools/browser/handoff-ui.ts
---

# browser_handoff

> Hand a browser step to the person and park here until they take over the tab and hand it back. Use it only when the step genuinely needs a human in the page — a captcha, a login you cannot fill, a payment or judgement call on screen — not for anything you can do yourself.

The model-facing prompt lives at `packages/coding-agent/src/prompts/tools/browser_handoff.md`; the tool is defined in `packages/coding-agent/src/tools/browser-handoff.ts`.

## Inputs

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `reason` | `string` | Yes | What the person needs to do in the browser, shown verbatim on the card; be specific about the step and page. |
| `url` | `string` | No | Page URL whose origin the card should show when the bot has no active tab origin. Must be an `https://` URL (or localhost for local development). |

## Outputs

- `content[0].text`: JSON with `ok`, `handedBack` (`true` only after the person hands the tab back), the resolved `origin` when known, and a `note`.
- On hand-back (`done`) the note tells the agent to re-check the page state first and continue from where it handed off.
- On decline/timeout the note states the step was not done: work around it or report the blocker, never pretend it happened.
- A host without an interactive browser-handoff channel returns `{ ok: false, error }` asking the agent to explain the blocker in its reply.

## Flow

1. Validate `reason`; normalize `url` when provided and resolve the origin from the bot's active browser tab first.
2. Park on the approval bridge (`browser-handoff` card); the card's takeover button hands this bot's tab to the person through the real browser takeover path.
3. While parked the agent does nothing. The person finishes the step and returns `done`, or declines / lets the card time out.
4. The tool resolves with the decision; the pending card is cleared on settlement/timeout/abort.

## See also

- [`computer_handoff`](./computer_handoff.md) — the same hand-off pattern for the computer tool.
- [`browser`](./browser.md) — browser operations, including takeover and page reads.
- [`docs/secrets.md`](../secrets.md) — secret vault and approval channels.
