# Blob and artifact storage architecture

[English](blob-artifact-architecture.md) | [中文](blob-artifact-architecture.zh-CN.md)

This document describes how coding-agent stores large/binary payloads outside session JSONL, how truncated tool output is persisted, and how internal URLs (`artifact://`, `agent://`) resolve back to stored data.

## Why two storage systems exist

The runtime uses two different persistence mechanisms for different data shapes:

- **Content-addressed blobs** (`blob:sha256:<hash>`): global storage used to externalize large image base64 payloads and provider image data URLs from persisted session entries.
- **Session-scoped artifacts** (files under `<sessionFile-without-.jsonl>/`): per-session text files used for full tool outputs and subagent outputs.

They are intentionally separate:

- blob storage optimizes deduplication and stable references by content hash,
- artifact storage optimizes append-only session tooling and human/tool retrieval by local IDs.

## Storage boundaries and on-disk layout

### Blob store boundary (global)

`SessionManager` constructs `BlobStore(getBlobsDir())`, so blob files live in a shared global blob directory, not in a session folder.

Blob file naming:

- file path: `<blobsDir>/<sha256-hex>`
- canonical file has no extension; when an extension is supplied (image MIME type), a typed sidecar `<sha256-hex>.<ext>` is hardlinked (or copied) next to it so OS openers can type-detect
- reference string stored in entries: `blob:sha256:<sha256-hex>`

Implications:

- same binary content across sessions resolves to the same hash/path,
- writes are idempotent at the content level,
- blobs can outlive any individual session file.

### Artifact boundary (session-local)

`ArtifactManager` derives artifact directory from session file path:

- session file: `.../<timestamp>_<sessionId>.jsonl`
- artifacts directory: `.../<timestamp>_<sessionId>/` (strip `.jsonl`)

Artifact types share this directory:

- truncated tool output files: `<numericId>.<toolType>.log` (for `artifact://`)
- subagent output files: `<outputId>.md` (for `agent://`)
- subagent session JSONL sidecars: `<outputId>.jsonl` when task execution receives an artifacts directory

Subagents can adopt the parent `ArtifactManager`; in that case parent and subagent tree share one artifact directory and numeric artifact ID space.

## ID and name allocation schemes

### Blob IDs: content hash

`BlobStore.put()` / `putSync()` computes SHA-256 over the bytes it is given and returns:

- `hash`: hex digest,
- `path`: `<blobsDir>/<hash>`,
- `displayPath`: `<blobsDir>/<hash>.<ext>` when an extension was supplied, otherwise the canonical path,
- `ref`: `blob:sha256:<hash>`.

No session-local counter is used.

### Artifact IDs: session-local monotonic integer

`ArtifactManager` scans existing `*.log` artifact files on first directory-backed allocation to find max existing numeric ID and sets `nextId = max + 1`.

Allocation behavior:

- file format: `{id}.{toolType}.log`
- IDs are sequential strings (`"0"`, `"1"`, ...)
- resume does not overwrite existing artifacts because scan happens before allocation
- the directory is created lazily on first save/allocation

If the artifact directory is missing, scanning yields an empty list and allocation starts from `0`.

Non-persistent sessions without an adopted manager can store `saveArtifact(...)` content in memory under numeric IDs, but `artifact://` resolution is file-backed through registered artifact directories.

### Agent output IDs (`agent://`)

`AgentOutputManager` allocates IDs for subagent outputs from the requested name, used verbatim the first time and suffixed (`-2`, `-3`, …) only when the same name repeats (e.g. `Anna`, `Anna-2`). Nested outputs are grouped under the parent prefix (e.g. `Parent.Child`). It scans existing `.md` files on initialization so a resumed session never reuses a name that would clobber a prior output.

## Persistence dataflow

### 1) Session entry persistence rewrite path

Before a session entry is written — incremental append (`#appendToSessionFile`) or a full-file rewrite (`#rewriteSynchronously` / `#rewriteAtomically`) — `SessionManager` serializes it through `#lineFor()`, which runs `prepareEntryForPersistence()` over the truncation pipeline.

Key behaviors:

1. **Large string truncation**: oversized strings are cut and suffixed with `"[Session persistence truncated large content]"`; signature fields (`thinkingSignature`, `thoughtSignature`, `textSignature`) are cleared instead of truncated.
2. **Transient field stripping**: `partialJson` and `jsonlEvents` are removed from persisted entries.
3. **Image externalization to blobs**:
   - image blocks in `content` arrays are externalized when `data` is not already a blob ref and base64 length is at least threshold (`BLOB_EXTERNALIZE_THRESHOLD = 1024`),
   - provider-style `image_url` data URLs are externalized when they start with `data:image/` and contain `;base64,`,
   - image block `data` is stored as decoded binary bytes,
   - provider data URLs are stored as the original UTF-8 data URL string,
   - persisted values are replaced with `blob:sha256:<hash>`.

This keeps session JSONL compact while preserving recoverability.

### 2) Session load rehydration path

When opening a session (`setSessionFile`), after migrations, `SessionManager` runs `resolveBlobRefsInEntries()`.

For message/custom-message image blocks with `blob:sha256:<hash>` and for persisted provider `image_url` fields with blob refs:

- reads blob bytes from blob store,
- converts image-block bytes back to base64,
- converts provider `image_url` blobs back to the original string,
- mutates in-memory entry fields for runtime consumers.

If a blob is missing:

- image-block resolution logs a warning and keeps the original `blob:sha256:` ref string in memory,
- provider `image_url` resolution logs a warning and keeps the original ref string,
- load continues.

### 3) Tool output spill/truncation path

`OutputSink` powers streaming output in bash/python/ssh and related executors.

Behavior:

1. Every chunk is sanitized with `sanitizeWithOptionalSixelPassthrough(..., sanitizeText)` and appended to in-memory accounting.
2. Optional live `onChunk` receives sanitized pre-column-cap chunks, throttled if configured.
3. A per-line column cap can drop bytes from long lines in the LLM-facing buffer; when this happens, artifact mirroring starts so the on-disk file keeps the full sanitized stream.
4. When the in-memory tail buffer would exceed spill threshold (`DEFAULT_MAX_BYTES`, 50KB), sink marks output truncated and starts artifact mirroring if an artifact path is available.
5. If a file sink is opened, it first writes the current buffer, then all queued/subsequent sanitized chunks.
6. In-memory buffer is trimmed to a tail window, or to head + elision marker + tail when head retention is configured.
7. `dump()` returns summary including `artifactId` only when file sink creation succeeded.

Practical effect:

- UI/tool return shows bounded output,
- full sanitized output is preserved in artifact file and referenced as `artifact://<id>` when file-backed artifact mirroring succeeded.

If file sink creation fails (I/O error, missing path, etc.), sink falls back to in-memory truncation only; full output is not persisted.

## URL access model

### `blob:` references and `blob://` reads

Two different strings share the `blob` name:

- `blob:sha256:<hash>` is a persistence reference inside session entry payloads. `SessionManager` resolves it during session load; the router never sees it.
- `blob://<hash>` is an internal URL scheme handled by `BlobProtocolHandler`. It addresses the same global blob directory, validates the hash against `BLOB_HASH_RE` before joining any path, and returns text. Inline resolution is capped at 8 MiB, and a blob that `isProbablyBinary` reports as binary is rejected instead of decoded into mojibake. `read` resolves the backing path and applies line selectors (`:N`, `:N-M`, `:raw:N-M`), so text above the cap is paged instead of refused; other callers get the capped whole-resource form.

`attachment.put` and `attachment.putFile` return this very URL, so a chat attachment is addressed by content and read through the same handler as any other internal URL.

Three write paths share that store: inline base64 (`attachment.put`, bounded by the 16 MiB RPC frame), a daemon-side read for a file already on this machine (`attachment.putFile`), and 3 MiB chunks (`attachment.begin` / `chunk` / `commit`) for clients that can only send RPC frames. Chunk `n` is written at offset `n × chunkSize`, so every chunk but the last must be full width; commit rejects a hole, a mismatched declared size, and leaves the store untouched on either failure. `attachment.abort` drops the temp file, `stop()` drops them all, and an uncommitted upload expires after 10 minutes.

### `artifact://<id>` and `artifact://<sessionId>/<id>`

Handled by `ArtifactProtocolHandler`.

Legacy form `artifact://<id>`:

- requires a numeric ID,
- pins the calling session's artifact directory first, then falls back to the other registered directories,
- searches for filename prefix `<id>.`,
- returns raw text (`text/plain`) from the matched `.log` file,
- when missing, error includes available numeric artifact IDs from existing artifact files.

Namespaced form `artifact://<sessionId>/<id>`:

- the host is a session ID, the path is `/<numeric id>`,
- the session ID must match `[A-Za-z0-9._-]+`; `.`, `..`, a leading dot, and any path separator are rejected before the path is built,
- resolution looks in `<sessionsDir>/<sessionId>/`, then one level of child directories (a subagent writes its artifacts under `<session dir>/<agent id>/`),
- a miss reports only that session's available IDs.

Use the namespaced form whenever a reference crosses sessions or devices: the bare counter only means something relative to the session that produced it.

Failure behavior:

- if no artifact directories are registered: throws `No session - artifacts unavailable`,
- if registered directories exist but none are present on disk: throws `No artifacts directory found`,
- if ID is not numeric: throws `artifact:// ID must be numeric, got: <id>`,
- if a namespaced session ID is unsafe or unknown: throws `Artifact session <id> not found`.

### `agent://<id>`

Handled by `AgentProtocolHandler` over registered active session artifact directories and `<artifactsDir>/<id>.md`:

- plain form returns markdown text,
- `/path` or `?q=` forms perform JSON extraction,
- path and query extraction cannot be combined,
- if extraction requested, file content must parse as JSON.

Failure behavior:

- if no artifact directories are registered: throws `No session - agent outputs unavailable`,
- if registered directories exist but none are present on disk: throws `No artifacts directory found`,
- missing output throws `Not found: <id>` with available `.md` output IDs when directory listing succeeds.

Read tool integration:

- `read` supports offset/limit pagination for non-extraction internal URL reads,
- rejects offset/limit when `agent://` extraction is used.

## Resume, fork, and move semantics

### Resume

- `ArtifactManager` scans existing `{id}.*.log` files on first allocation and continues numbering.
- `AgentOutputManager` scans existing `.md` output IDs and continues numbering.
- `SessionManager` rehydrates blob refs to base64/data URLs on load.

### Fork

`SessionManager.fork()` creates a new session file with new session ID and `parentSession` link, then returns old/new file paths. Artifact copying is handled by `AgentSession.fork()`:

- flushes current session first,
- attempts recursive copy of old artifact directory to new artifact directory,
- missing old directory is tolerated,
- non-ENOENT copy errors are logged as warnings and fork still completes.

ID implications after fork:

- if copy succeeded, artifact counters in the new session continue after max copied ID when the new `ArtifactManager` first scans,
- if copy failed/skipped, new session artifact IDs start from `0`.

Blob implications after fork:

- blobs are global and content-addressed, so no blob directory copy is required.

### Move to new cwd

`SessionManager.moveTo()` renames both session file and artifact directory to the new default session directory, with rollback logic if a later step fails. This preserves artifact identity while relocating session scope.

## Failure handling and fallback paths

| Case                                                      | Behavior                                                             |
| --------------------------------------------------------- | -------------------------------------------------------------------- |
| Blob file missing during image-block rehydration          | Warn and keep `blob:sha256:` ref string in memory                    |
| Blob file missing during provider `image_url` rehydration | Warn and keep `blob:sha256:` ref string in memory                    |
| Blob read ENOENT via `BlobStore.get`                      | Returns `null`                                                       |
| Artifact directory missing (`ArtifactManager.listFiles`)  | Returns empty list (allocation can start fresh)                      |
| No registered artifact dirs (`artifact://`)               | Throws `No session - artifacts unavailable`                          |
| No registered artifact dirs (`agent://`)                  | Throws `No session - agent outputs unavailable`                      |
| Registered artifact dirs missing on disk                  | Throws explicit `No artifacts directory found`                       |
| Artifact ID not found                                     | Throws with available IDs listing                                    |
| OutputSink artifact writer init fails                     | Continues with bounded in-memory output only                         |
| Non-persistent `saveArtifact`                             | Stores text in `SessionManager` memory map; not file-backed URL data |

## Binary blob externalization vs text-output artifacts

- **Blob externalization** is for image payloads inside persisted session entry content and provider image data URLs; it replaces inline payload strings in JSONL with stable content refs.
- **Artifacts** are plain text files for execution output and subagent output; file-backed artifacts are addressable by session-local IDs through internal URLs.

The two systems intersect only indirectly: both reduce session JSONL bloat, but they have different identity, lifetime, and retrieval paths.

## Cold compression, spill TTL, and fork hardlinking

- **Transparent Zstandard compression (`session-compression.ts`)**: Inactive session transcripts (`.jsonl` → `.jsonl.zst`) and immutable artifacts (`.log` → `.log.zst`, `.md` → `.md.zst`) are compressed in place via Bun's native Zstandard API while preserving original `atime`/`mtime`. `FileSessionStorage`, `session-loader`, `session-listing`, `subagent-transcripts`, `packages/stats`, and internal URL handlers read `.zst` transparently, and append/title-rewrite/path-only artifact callers materialize the plain file atomically on demand.
- **Blob reference safety**: `collectReferencedBlobHashes` in `gc-cli.ts` scans `.jsonl`, `.jsonl.zst`, `.jsonl.gz`, and `.bak` files so media blobs referenced by cold-compressed sessions are never swept as orphans.
- **Tool spill TTL (`--spills`)**: Numeric tool spill logs (`<id>.<tool>.log[.zst]`) expire independently after `gc.spillRetentionDays` (default 30 days; `0` keeps all), while subagent outputs (`.md[.zst]`) and transcripts (`.jsonl[.zst]`) are never removed by the spill pass.
- **Fork hardlinking**: `copyArtifactsDirPreferHardlink()` hardlinks immutable `.log`/`.md` artifacts (and `.zst` variants) during `AgentSession.fork()` to avoid duplicating bytes, falling back to copy across filesystems, while always copying nested transcripts so parent and child never share mutable inodes.
- **Background maintenance**: Daemon `StorageMaintenanceService` exposes `storage.usage`, `storage.gc`, and `session.compress` and runs a throttled, lock-serialized, non-destructive GC pass (`gc.autoRun`, default every `gc.autoIntervalHours = 24` hours; `archive: false`). Physical byte accounting deduplicates hardlinked inodes (`dev:ino`) so typed blob sidecars (`<hash>.<ext>`) and forked artifacts are counted once on Windows NTFS, macOS APFS, and Linux filesystems.
- **Same-dimension capture normalization**: Oversized raw PNG screenshots and rendered document pages (`>= 128 KiB`) produced by `computer`, `office_render`, and `browser` visual crop are normalized via `compressImagePreserveDimensions()` (JPEG/WebP at exact pixel dimensions when saving at least 15%) before entering the transcript/blob store, while verbatim file uploads (`attachment.*`) and generated images stay lossless. On-disk capture files remain original lossless PNGs.

## Implementation files

- [`src/session/session-compression.ts`](../packages/coding-agent/src/session/session-compression.ts) — shared Zstandard in-place compression, mtime-preserving materialization, and race-safe readers.
- [`src/session/blob-store.ts`](../packages/coding-agent/src/session/blob-store.ts) — blob reference format, hashing, put/get, externalize/resolve helpers.
- [`src/session/artifacts.ts`](../packages/coding-agent/src/session/artifacts.ts) — session artifact directory model, numeric ID/path allocation (`.log` and `.log.zst`), and `copyArtifactsDirPreferHardlink()`.
- [`src/daemon/services/storage-maintenance-service.ts`](../packages/coding-agent/src/daemon/services/storage-maintenance-service.ts) — usage breakdown, on-demand GC, targeted session compression, and throttled background auto-GC.
- [`src/session/streaming-output.ts`](../packages/coding-agent/src/session/streaming-output.ts) — `OutputSink` truncation/spill-to-file behavior and summary metadata.
- [`src/session/session-manager.ts`](../packages/coding-agent/src/session/session-manager.ts) — `BlobStore`/`ArtifactManager` construction, persistence-transform and blob-rehydration call sites, session fork/move interactions.
- [`src/session/session-persistence.ts`](../packages/coding-agent/src/session/session-persistence.ts) — `prepareEntryForPersistence()`: large-string truncation, transient-field stripping, and synchronous image-blob externalization.
- [`src/session/session-loader.ts`](../packages/coding-agent/src/session/session-loader.ts) — `resolveBlobRefsInEntries()`: blob-ref rehydration to base64 / data URLs on load.
- [`src/session/agent-session.ts`](../packages/coding-agent/src/session/agent-session.ts) — artifact directory copy during interactive fork.
- [`src/internal-urls/artifact-protocol.ts`](../packages/coding-agent/src/internal-urls/artifact-protocol.ts) — `artifact://` resolver.
- [`src/internal-urls/agent-protocol.ts`](../packages/coding-agent/src/internal-urls/agent-protocol.ts) — `agent://` resolver + JSON extraction.
- [`src/internal-urls/router.ts`](../packages/coding-agent/src/internal-urls/router.ts) — internal URL router wiring.
- [`src/task/output-manager.ts`](../packages/coding-agent/src/task/output-manager.ts) — session-scoped agent output ID allocation for `agent://`.
- [`src/task/executor.ts`](../packages/coding-agent/src/task/executor.ts) — subagent output artifact writes (`<id>.md`) and session JSONL sidecars.
