---
title: mail_list
status: living
summary: List the connected mailbox's folders. `account: "bot"` lists the shared bot address's mailbox instead of the person's own. Reading is silent — no confirmation, 
scope:
  - packages/coding-agent/src/tools/mail.ts
---

# mail_list

> List the connected mailbox's folders. `account: "bot"` lists the shared bot address's mailbox instead of the person's own. Reading is silent — no confirmation, 

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/mail-list.md`

## Behavior

List the connected mailbox's folders. `account: "bot"` lists the shared bot address's mailbox instead of the person's own. Reading is silent — no confirmation, ever.
