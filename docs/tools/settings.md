# settings

> Read this app's settings and their effective values in the current session.

## Source
- Entry: `packages/coding-agent/src/tools/settings.ts`
- Model-facing prompt: `packages/coding-agent/src/prompts/tools/settings.md`

## Inputs

| Field | Type | Required | Description |
|---|---|---:|---|
| `action` | `"list" \| "search" \| "get"` | Yes | Operation to apply. |
| `query` | `string` | No | Case-insensitive text for `search` (key, label, or description). |
| `key` | `string` | No | Exact setting key for `get`, as `list` reports it. |

## Outputs
- `content[0].type = "text"`
- `list`/`search`: one line per setting — `key = value (default) — label` — capped and value-truncated.
- `get`: the full row as JSON (key, label, description, type, value, configured, default).
- `details`: `{ action, count, rows?: [{ key, value, configured }] }`.

## Flow
1. Rows are built from the settings schema (`SETTINGS_SCHEMA`) plus extension-contributed settings on the session.
2. Values come from the session's own `Settings` — lane clones included, so a bot conversation reports its forced values (e.g. `memory.backend = musemem`) rather than the global choice.
3. Credential values are replaced with `[redacted]` using the schema's own `isCredential` predicate before any formatting.

## Modes / Variants
- `list` returns every known setting (capped); `search` narrows by text; `get` reads one exact key.

## Side Effects
- Read-only: no filesystem writes, no network, no session state changes. Changing a setting remains the person's action in the settings panel.

## Limits & Caps
- Row cap 250 (raise via `search`); string values truncate at 200 chars; arrays slice at 20 items.
- `database`-style large object values are JSON-truncated, never returned whole.

## Errors
- `get` without `key` throws.
- Unknown keys are normal results (`Unknown setting: <key>`), not thrown errors.

## Notes
- `configured: false` means the value comes from the schema default.
- Extension settings appear with their contributed labels when the session carries them.
