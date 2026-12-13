---
title: mail_send
status: living
summary: Send mail from the connected mailbox. The first send to a new recipient asks the person to confirm with a card in this chat (the same decision is reachable from
scope:
  - packages/coding-agent/src/tools/mail.ts
---

# mail_send

> Send mail from the connected mailbox. The first send to a new recipient asks the person to confirm with a card in this chat (the same decision is reachable from

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/mail-send.md`

## Behavior

Send mail from the connected mailbox. The first send to a new recipient asks the person to confirm with a card in this chat (the same decision is reachable from the notification centre); recipients they have approved before go direct. If the person declines, nothing is sent — report that plainly and offer `mail_draft` instead. `account: "bot"` sends from the shared bot address as `<local>+<tag>@…` (tag defaults to your bot id) for registrations and notifications; the person's own mail stays on `account: "user"` (default). Attachments must be files inside the working folder.
