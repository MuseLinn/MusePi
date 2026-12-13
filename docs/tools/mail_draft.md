---
title: mail_draft
status: living
summary: Save a draft in the mailbox's Drafts folder. Sends nothing, asks nothing — drafts are the safe default whenever a send is not yet confirmed or should wait. Pass
scope:
  - packages/coding-agent/src/tools/mail.ts
---

# mail_draft

> Save a draft in the mailbox's Drafts folder. Sends nothing, asks nothing — drafts are the safe default whenever a send is not yet confirmed or should wait. Pass

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/mail-draft.md`

## Behavior

Save a draft in the mailbox's Drafts folder. Sends nothing, asks nothing — drafts are the safe default whenever a send is not yet confirmed or should wait. Pass `replaceUid` (from an earlier save) to update that draft in place instead of piling up copies. `account: "bot"` drafts from the shared bot address (+tag addressing). Attachments are workspace files.
