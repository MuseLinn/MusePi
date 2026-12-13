---
title: mail_search
status: living
summary: Search the connected mailbox by sender, subject, free text, date or unread state; returns summaries (uid, from, to, subject, date, unread). `account: "bot"` sea
scope:
  - packages/coding-agent/src/tools/mail.ts
---

# mail_search

> Search the connected mailbox by sender, subject, free text, date or unread state; returns summaries (uid, from, to, subject, date, unread). `account: "bot"` sea

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/mail-search.md`

## Behavior

Search the connected mailbox by sender, subject, free text, date or unread state; returns summaries (uid, from, to, subject, date, unread). `account: "bot"` searches the shared bot address; add `tag` there to see only mail routed to that +tag. Reading is silent.
