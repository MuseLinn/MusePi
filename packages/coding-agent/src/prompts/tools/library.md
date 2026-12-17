Read and manage the MusePi resource library: saved apps (versioned snapshots of workspace artifacts), workspace artifacts (`artifact.manifest.json` sidecars), boards, bot workspace/memory files, and bot skills.

Actions:
- `list` — list library items, optionally filtered by `query` text (title, description, relative path, owner name) and `category` (`all` | `app` | `board` | `artifact` | `doc` | `image` | `video` | `audio` | `file` | `skill`). In a bot conversation this is that bot's own library.
- `save` — promote or re-snapshot an artifact directory under the current workspace as an app: pass `dir` (the directory holding `artifact.manifest.json`, relative to the session cwd), optional `name` and `description`. Saving the same source directory for the same owner appends a new revision to the existing app.
- `update` — create a new revision of an app from its recorded artifact source (or from `dir` under the current workspace when given), optionally changing `name`/`description`. A pinned revision stays pinned.
- `pin` — pin an app to `rev`; omit `rev` to follow the newest revision again.
- `rename` — change an app's `name` and/or `description` (name 1-80 characters; an empty description clears it).
- `remove` — delete an app and all of its revisions.

App ids look like `la_<16 chars>`; `id` accepts either `app:<id>` or the bare id. Each app keeps up to 20 revisions (oldest pruned first) and the artifact snapshot is capped at 512 KiB.

Use `save`/`update` when the user asks to keep, publish or iterate on a previewable artifact as an app. Installing an app to the computer or adding it to the desktop is a desktop-shell action, not part of this tool.
