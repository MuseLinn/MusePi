---
title: wait_for_script
status: living
summary: Wait for, inspect the status of, or kill a background run_code script.
scope:
  - packages/coding-agent/src/tools/wait-for-script.ts
  - packages/coding-agent/src/tools/run-code-jobs.ts
  - packages/coding-agent/src/prompts/tools/wait_for_script.md
---

# wait_for_script

> Wait for, inspect the status of, or kill a background `run_code` script started with `background: true` or a leading `// @script: {"startInBackground": true}` comment directive.

## Source
- Entry: `packages/coding-agent/src/tools/wait-for-script.ts`
- Job registry: `packages/coding-agent/src/tools/run-code-jobs.ts`
- Model-facing prompt: `packages/coding-agent/src/prompts/tools/wait_for_script.md`

## Availability

Assembled only when the session's code mode (`bots.codeMode`) resolves to a non-off tier (`hybrid`, `script`, or `code-only`). In `code-only` mode, `wait_for_script` remains direct alongside `run_code` so the model can manage background scripts without wrapping the wait inside another script. Calling `wait_for_script` from inside `run_code` is refused.

## Inputs

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `action` | `"wait" \| "status" \| "kill"` | Yes | `"wait"` blocks until completion or timeout; `"status"` returns an immediate snapshot; `"kill"` aborts a running script. |
| `scriptId` | `string` | Yes | Full script ID returned by `run_code`, or an unambiguous prefix. Unknown or ambiguous prefixes throw a `ToolError`. |
| `timeout` | `number` | No | Wait timeout in seconds for `action: "wait"`; `0` disables timeout. Defaults to `30` seconds and clamps positive values by `tools.maxTimeout`. |

## Outputs

Text summary plus `WaitForScriptToolDetails`:

- `scriptId`: resolved full script ID.
- `status`: `"running" | "done" | "error" | "killed"`.
- `durationMs`: elapsed wall time in milliseconds.
- `outputLogPath`: path to the full redacted spill log when output exceeded the 8,000-code-point cap.
- `exitCode`: backend exit code once settled.
- `error`: failure or kill reason when present.
- `title`, `truncated`, `totalCodePoints`, `statusEvents`, `totalStatusEvents`, `subCalls`, `totalSubCalls`, `droppedSubCalls`: forwarded from the underlying `run_code` execution.
- `isError`: set only when `status === "error"`. A `wait` timeout while still `"running"` and an explicit `"kill"` are non-error results.
