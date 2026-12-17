# @musepi/library

Shared contract and runtime primitives for MusePi's unified resource library: normalized catalogue items (apps, workbench artifacts, boards, files, skills), app revision metadata, and the `library.*` RPC parameter/result shapes.

- `src/types.ts` — the single source of truth for types, category vocabulary and `libraryCategoryOf`. Browser-safe.
- `src/files.ts` — file extension/MIME helpers, text-preview classification and the inline preview byte caps. Browser-safe; categories delegate to `libraryCategoryOf`.
- `src/store.ts` (`@musepi/library/store`) — app persistence under `<agentDir>/library/apps/<appId>/` (`app.json` metadata + `revs/<rev>.json` documents), revision pruning/pinning, atomic writes and source+owner lookup. Node/Bun only; no process cache.

RPC routes are implemented by the daemon's `LibraryService`.
