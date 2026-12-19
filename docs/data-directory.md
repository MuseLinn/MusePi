---
layout: default
title: Data directory layout and diagnostics
status: living
summary: Where derived caches live under the agent data directory, how legacy caches migrate, what `musepi doctor --data` reports read-only, and what the encrypted backup excludes.
scope:
  - packages/utils/src/dirs.ts
  - packages/coding-agent/src/cli/data-doctor.ts
  - packages/coding-agent/src/cli/gc-cli.ts
  - packages/coding-agent/src/commands/doctor.ts
  - packages/coding-agent/src/daemon/full-backup.ts
  - packages/coding-agent/src/daemon/services/attachment-service.ts
  - packages/coding-agent/src/file-index/index.ts
  - packages/catalog/src/model-cache.ts
---

# Data directory layout and diagnostics

English | [中文](data-directory.zh-CN.md)

MusePi keeps the active profile's agent data under the agent dir: `~/.musepi/agent` for the default profile, `~/.musepi/profiles/<name>/agent` for a named profile, or the `PI_CODING_AGENT_DIR` override. XDG resolution and the default fallback roots are unchanged by the first data-directory batch: only rebuildable, derived caches moved, while `sessions/`, `blobs/`, `agent.db`, `models.yml`, `memories/`, `bots/`, keys and configuration stay exactly where they were.

Batch 2 adds bounded retention for diagnostic reports and process logs, plus recoverable archival of stale `sessions/-tmp-*` directories through `musepi gc`. State-class relocation remains deferred: active SQLite/WAL files are never hot-moved.

## Derived cache locations

| Cache | Canonical write location | Legacy location (read/migrate fallback) |
| --- | --- | --- |
| Workspace file index | `<agentDir>/cache/file-index.db` (+ `-wal`/`-shm`) | `<agentDir>/file-index.db` |
| Model catalog cache | `<agentDir>/cache/models.db` (+ sidecars) | `<agentDir>/models.db` (under active XDG data: `$XDG_DATA_HOME/musepi/models.db`) |
| Partial attachment uploads | `<agentDir>/cache/attachment-uploads/` | `<agentDir>/attachment-uploads/` (under active XDG data: `$XDG_DATA_HOME/musepi/attachment-uploads/`) |

Existing caches under `<agentDir>/cache/` (`document-conversions`, `stt-runtime`, `tiny-models`) keep their current paths. Path construction is centralized in `packages/utils/src/dirs.ts`: `getFileIndexDbPath`, `getModelDbPath`, `getAttachmentUploadsDir`, their `getLegacy*` counterparts, and the two relocators below. Consumers never join a raw cache filename onto the agent dir.

### Two-phase compatibility and migration

`resolveDerivedCacheDatabase({ currentPath, legacyPath, verify })` is called before a database is opened:

- The canonical cache path wins whenever it exists; a fresh install resolves to the canonical path for creation.
- A legacy-only database is copied (with its `-wal`/`-shm`/`-journal` sidecars) to a unique staging file, validated by `verify` (`verifySqliteDatabase` runs `PRAGMA quick_check(1)` on a read-only connection to the staged copy), then renamed into the cache path. Legacy files are removed only after the verified copy is in place; a failed unlink (another process holds the file on Windows) is harmless because readers already prefer the cache path.
- A corrupt legacy database (verification fails) leaves the old file untouched and rebuilds a fresh cache at the canonical path (`rebuilt`) — both the file index and the model catalog are rebuildable.
- If the cache directory cannot be created or another live migration holds the lock past the wait budget, the resolver falls back to the legacy path (`legacy-fallback`) so an IO problem never costs the cache.
- A migration lock (`<target>.migrate-lock`) serializes concurrent processes; it is waited on for up to 5 s and considered stale after 60 s. Staging files are unique per process/attempt and cleaned on failure.

`resolveDerivedCacheDirectory` applies the same current-first / legacy-fallback contract to `attachment-uploads`: the legacy directory is renamed into the cache location (or copied with size verification when rename crosses volumes); a legacy directory containing non-file entries is left in place and used via fallback.

`gc`'s WAL checkpoint uses the same resolver for `models.db`. `full-backup` excludes the derived caches by basename (`file-index.db*`, `models.db*`) and path segment (`cache`, `attachment-uploads`) in addition to its credential and runtime exclusions, so neither legacy nor canonical cache files enter an encrypted backup even though sessions and blobs are still part of the backup (the 16 MiB plaintext ceiling and the sessions/blobs scope remain separate follow-ups).

## Read-only diagnostics: `musepi doctor --data`

`musepi doctor --data` scans the top level of the active agent data directory and never writes inside it: sizes come from `lstat`/`readdir`, and SQLite integrity checks run on throwaway snapshots in the OS temp directory (SQLite creates `-shm`/`-wal` sidecars even when a WAL database is opened read-only, so checking the original file in place would mutate the directory). `--json` prints one JSON document with no extra table output.

Top-level `-wal`/`-shm`/`-journal` sidecars are grouped into their main database item: the item's `bytes` include the sidecars, `walBytes` reports the `-wal` size, and `walLastWriteAt` reports its last write time. A sidecar without a main file is reported as its own item with an `orphan-sidecar` warning.

Every item gets a lifecycle `category`:

- `data`: `sessions`, `blobs`, `bots`, `groups`, `memories`, `notes`, `voice`, `workspace`, `agent.db`, `approval-audit.db`, `archive`, and the planned `data/` container.
- `state`: `history.db`, `usage.db`, `terminal-sessions`, `last-changelog-version`, `stt-history.jsonl`, `hindsight-outbox`, `logs`, `reports` and diagnostic logs, plus the planned `state/` container.
- `cache`: `cache`, `file-index.db`, `models.db`, `attachment-uploads`.
- `config`: `config.yml`/`config.yaml`, `models.yml`/`models.yaml`, `bot-sections.json`, `ssh.json`, `reactions*.json`, `kimi-device-id`, `mcp.json`, `git-accounts.json` (account metadata and repo bindings only; never a raw token).
- `credential`: `.master.key`, `mcp-oauth.key`, `.env*`, `connectors`, `credentials`, `secrets.json`, `auth.json`, `oauth.json`, `github-token.json`, `git-tokens.dpapi` (Windows DPAPI ciphertext; macOS Keychain and Linux Secret Service entries live outside the data directory).
- `unknown`: anything else (the report keeps it visible instead of guessing).

Anomaly codes in `entries[].anomalies` (also flattened into `anomalies[]` with the owning `entry`):

| Code | Severity | Meaning |
| --- | --- | --- |
| `unreadable` | error/warning | cannot stat/list/read an item or a nested entry (e.g. broken junction, permission error) |
| `corrupt-db` | error | SQLite header missing or `quick_check(1)` failed on the temp snapshot; also checked for `cache/models.db` and `cache/file-index.db` |
| `stale-cache` | warning | cache unchanged for 24 h (`models.db`) or 30 days (other cache entries/directories; stale `cache/models.db` / `cache/file-index.db` / `cache/attachment-uploads` are reported on the `cache` item with their relative path) |
| `empty-directory` | info | top-level directory has no children |
| `tmp-session` | warning | `sessions/-tmp-*` entries exist; the `sessions` item carries `{ totalEntries, tmpCount, tmpBytes, tmpNames }` |
| `wal` | info/warning | SQLite WAL present, with size and last write time; warning at 16 MB or more |
| `orphan-sidecar` | warning | SQLite sidecar without its main database |
| `legacy-cache-location` | info | derived cache still at the pre-`cache/` root path (the next access migrates it; if the new path already exists, the legacy copy can be removed after verifying) |
| `agent-dir-missing` | error | the active agent directory does not exist or is not a directory (exit code 1) |

JSON shape: `{ format: "musepi.data-doctor", version: 1, generatedAt, readOnly: true, agentDir, cacheDir, exists, totals: { entries, bytes, anomalies, byCategory }, entries: [{ name, kind, category, bytes, modifiedAt, fileCount, dirCount, walBytes, walLastWriteAt, sqlite: "ok"|"corrupt"|"unreadable"|null, sessions?, anomalies }], anomalies: [{ entry, code, severity, message, path? }] }`. The human-readable output is a table with `CATEGORY`, `ITEM`, `SIZE`, `MODIFIED`, `WAL`, `NOTES`, totals by category and the anomaly list. Exit code is 0 for a completed scan (findings are advisory), 1 when the data directory is missing, and 2 when `--data` is not passed.

## Cleanup policy

- Derived caches (`cache/file-index.db*`, `cache/models.db*`, `cache/attachment-uploads/`, legacy root copies after migration) can be deleted and rebuilt. Never delete `agent.db`, `approval-audit.db`, `sessions/`, `blobs/`, `memories/`, `bots/`, configuration or credentials as cleanup.
- `musepi gc` provides bounded retention for diagnostic reports and process logs and recoverable archival for stale `sessions/-tmp-*` directories. It is dry-run unless `--apply` is passed; see the section below for exact eligibility and safety checks.
- `archive/sessions/` holds archived conversations and `archive/tmp-sessions/` holds recoverable copies of cleaned `-tmp-*` directories. Both are user data and are included in full encrypted backups, while `reports/` and `logs/` are excluded as diagnostic output.

## Retention and recoverable cleanup (`musepi gc`)

`gc` keeps its existing selectors (`gc.blobs`, `gc.archive`, `gc.wal`, with matching CLI flags) and adds `gc.reports`, `gc.logs`, `gc.tmpSessions`, `gc.reportRetentionDays` (default 30), `gc.logRetentionDays` (default 5), and `gc.tmpSessionRetentionHours` (default 168 = 7 days). CLI flags mirror these as `--reports`, `--logs`, `--tmp-sessions`, `--report-retention-days`, `--log-retention-days`, and `--tmp-session-retention-hours`. A retention value of `0` disables age-based cleanup for that class; missing selectors fall back to the other configured defaults. Every run holds the agent-dir `gc.lock` and defaults to dry-run.

- **Reports**: only regular top-level files matching `omp-report-*.tar.gz` in the active profile's reports directory whose mtime is older than the retention window. Subdirectories, symlinks, unrelated files and fresh reports are never touched. Reports and logs live in the active profile's config-root/XDG state dirs, so a custom `--agent-dir` run skips reports/logs cleanup rather than touching another profile's files.
- **Logs**: only regular top-level `musepi.YYYY-MM-DD.<pid>.log(.N)` files whose mtime is older than the retention window and whose PID is not running (the current process is always protected). Non-log files and logs from live PIDs are kept. The logger's own startup pruning of completed-process log namespaces remains in place; `gc` adds explicit dry-run/apply maintenance for all completed PIDs.
- **Temporary session directories**: only top-level `sessions/-tmp-*` directories whose entire tree has no symlinks or special files, has at least one readable `.jsonl` session header with `id` and `cwd`, and whose newest entry mtime is older than the retention window. A directory is skipped when any session id inside it has a live session owner lock (same-host live PID or fresh remote heartbeat) or when any header `cwd` has live daemon/CLI project presence. Dry-run counts candidates; `--apply` moves the directory to `<agentDir>/archive/tmp-sessions/<name>` (with a collision suffix if needed) instead of deleting it, so it remains recoverable. Real session directories are never candidates. Blob GC scans `archive/tmp-sessions/` as a reference root so blobs used by archived temporary sessions are not swept.

## Out of scope / follow-ups

- State-class relocation (`history.db`, `usage.db`, `terminal-sessions/`, `last-changelog-version`, `stt-history.jsonl`, `hindsight-outbox/`) and config/credential relocation stay in a later batch; live SQLite/WAL files are never hot-moved.
- `sessions/`, `blobs/`, `agent.db`, `models.yml`, `memories/`, `bots/`, keys and configuration are not moved.
- Surfacing the doctor report in the desktop settings UI remains a follow-up.
