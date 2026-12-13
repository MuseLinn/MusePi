---
title: mail_read
status: living
summary: Read one message in full by uid from `mail_search`: headers, plain-text body (capped), and attachment names/sizes. With `saveAttachments: true` the attachments 
scope:
  - packages/coding-agent/src/tools/mail.ts
---

# mail_read

> Read one message in full by uid from `mail_search`: headers, plain-text body (capped), and attachment names/sizes. With `saveAttachments: true` the attachments 

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/mail-read.md`

## Behavior

Read one message in full by uid from `mail_search`: headers, plain-text body (capped), and attachment names/sizes. With `saveAttachments: true` the attachments are downloaded into `.mail-attachments/<uid>/` in the working folder and their paths returned (bytes never inline). Reading is silent.
