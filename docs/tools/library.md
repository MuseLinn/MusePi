---
title: library
status: living
summary: Lists and manages the unified MusePi resource library and its saved apps.
scope:
  - packages/coding-agent/src/tools/library.ts
  - packages/coding-agent/src/daemon/services/library-service.ts
  - packages/library/src/store.ts
  - packages/library/src/files.ts
  - packages/library/src/types.ts
---

# library

> Lists and manages the unified MusePi resource library and its saved apps.

## Source
- Entry: `packages/coding-agent/src/tools/library.ts` (`LibraryTool`)
- Prompt: `packages/coding-agent/src/prompts/tools/library.md`
- Data layer:
  - `packages/library/src/store.ts` (`@musepi/library/store`) — app metadata under `<agentDir>/library/apps/<appId>/app.json`, revision documents under `revs/<rev>.json`.
  - `packages/coding-agent/src/daemon/services/library-service.ts` (`LibraryService`) — the same aggregation/read/mutation logic behind the `library.*` daemon RPCs.
- Related docs: `docs/extensions-dev.md` (capability center / plugin surfaces), `docs/tools/knowledge.md` (project-level notes and plans; the library is cross-project and includes apps/artifacts/boards/files/skills).

## Inputs

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `action` | `"list" \| "save" \| "update" \| "pin" \| "rename" \| "remove"` | Yes | Operation to apply. |
| `query` | `string` | No | `list`: case-insensitive filter over title, description, relative path and owner name. |
| `category` | `string` | No | `list`: one of `all`, `app`, `board`, `artifact`, `doc`, `image`, `video`, `audio`, `file`, `skill`; unknown values behave as `all`. |
| `dir` | `string` | No | `save`: artifact directory relative to the session cwd (the directory holding `artifact.manifest.json`). `update`: optional new artifact directory (resolved against the session cwd). |
| `name` | `string` | No | `save`/`update`/`rename`: app name, trimmed to 1–80 characters. |
| `description` | `string` | No | `save`/`update`/`rename`: one-line description; empty string clears it on `rename`. |
| `id` | `string` | No | `update`/`pin`/`rename`/`remove`: app id, with or without the `app:` prefix. |
| `rev` | `number` | No | `pin`: revision to pin; omit to follow the newest revision. |

`save` reads the manifest through the shared artifact validator, snapshots the entry text (capped at 512 KiB) and appends a revision when an app with the same source directory and owner already exists. In a bot session the owner comes from the session's bot id and the save records the session id plus the tool call id as chat provenance; a workbench save from a bot workspace falls back to that workspace's bot owner, and a plain workspace save has no bot owner.

## Outputs
A text summary and `details` shaped for the transcript's inline library card:

```ts
{
  action: string;              // the requested action
  app?: LibraryApp;            // saved/updated/pinned/renamed app (without revision bodies)
  items?: LibraryItem[];       // list: every matching row (text truncates to 50 lines)
  counts?: LibraryCounts;      // list: post-scope/post-query, pre-category counts
  created?: boolean;           // save: true for a new app, false when a revision was appended
  error?: string;              // soft tool error (isError is also set)
}
```

Revisions are 0-based in data and shown as `Version 1` for `rev: 0`. Up to 20 revisions are kept per app; pruning the oldest revision clears a pin that pointed at it. Lists are computed live from the app store, workspace artifact scans, board store, bot workspace/memory files and the same skills data source as `bot.skills`.

## Failure modes
- Missing/invalid `dir`, a manifest that fails validation, or an entry read error — `save`/`update` fail without writing an app.
- Invalid app ids, unknown app ids, unknown revisions, or an empty rename — the corresponding mutation fails.
- Traversal (`..`, absolute paths, symlinks escaping the workspace) is rejected; a path that is not under the workspace is never read.
- Soft reads: a missing artifact or invalid manifest returns an item with `error`/`errors`; a missing or unreadable workspace file returns an item with an `error`; a binary document returns metadata only.
- Unknown bots or an unavailable memory workspace yield a soft error on memory file reads.
