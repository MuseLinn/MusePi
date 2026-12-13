---
title: mail_connect
status: living
summary: Connect a mailbox conversationally: ask the person first (their own mailbox, or the shared bot address?), then call this. OAuth mode (default) parks on a card h
scope:
  - packages/coding-agent/src/tools/mail.ts
---

# mail_connect

> Connect a mailbox conversationally: ask the person first (their own mailbox, or the shared bot address?), then call this. OAuth mode (default) parks on a card h

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/mail-connect.md`

## Behavior

Connect a mailbox conversationally: ask the person first (their own mailbox, or the shared bot address?), then call this. OAuth mode (default) parks on a card here — the person signs in in their browser and hands back; password mode parks on a card collecting the address + app password (never type a password yourself, and never ask for one in chat text). Nothing is stored until the card settles "connected". The mail_* tools join from the next session, so say so when you report success. If the person cancels, offer Settings → Connectors → Email instead of retrying unprompted.
