# run_code

> Run a JavaScript/TypeScript script on the eval JS backend that orchestrates session tools from inside via `await tools.<name>(args)`. The code-mode channel for bot sessions: one script can sequence many tool calls (fan-out loops, conditional branches, result shaping) instead of one-model-turn-per-call.

## Source
- Entry: `packages/coding-agent/src/tools/run-code.ts`
- Model-facing prompt: `packages/coding-agent/src/prompts/tools/run_code.md`
- Key collaborators:
  - `packages/coding-agent/src/eval/js/tool-bridge.ts` — the `tools.*` bridge into the session tool registry (allowlist gate, approval pass-through, status events)
  - `packages/coding-agent/src/eval/js/executor.ts` — JS backend adapter (same runtime as the `eval` tool's JS backend)
  - `packages/coding-agent/src/session/session-tools.ts` — tier assembly (`directToolNamesForMode` is the single source of the direct-set split)
  - `packages/coding-agent/src/bots/lane-policy.ts` — `resolveBotCodeMode` tiers from `bots.codeMode`

## Inputs

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `code` | `string` | Yes | JavaScript/TypeScript to run, verbatim. Top-level await is available. Call session tools with `await tools.<name>(<args>)` (e.g. `await tools.bash({ command: "ls" })`); `tools` is an alias of the eval prelude's `tool` proxy. |
| `title` | `string` | No | Short label shown in the transcript (e.g. `"scan repo"`). |
| `timeout` | `number` | No | Timeout for this run in seconds; `0` disables it. Defaults to `TOOL_TIMEOUTS.eval.default`, clamped by `tools.maxTimeout`. |

## Outputs

One text content block: the script's printed/returned output, capped at 8000 Unicode code points for the model (see Limits). `RunCodeToolDetails`:

- `totalCodePoints`: output size before truncation, in code points.
- `truncated`: present when the cap bit; the text ends with a `…[run_code output truncated: …]` marker.
- `exitCode`, `durationMs`: backend exit code and wall time.
- `statusEvents`: every inner tool call the script made, as eval status events — the audit trail persisted with the tool-result message.
- `isError`: set when the run was cancelled or exited non-zero.

## Code-mode tiers

The tool exists only when the session's code mode (`bots.codeMode`, resolved per bot with a global fallback) is non-off. The tier is call-shape only — it never changes which tools a bot may use (the bot-lane denylist applies at every tier); it decides what stays direct:

| Tier | Direct tools | Callable from scripts |
| --- | --- | --- |
| `off` | unchanged (channel not assembled) | — |
| `hybrid` | unchanged, `run_code` alongside | program tools (below) + any `mcp__*` |
| `script` | program tools leave the direct set; everything else stays direct | program tools + any `mcp__*` |
| `code-only` | `run_code` alone | every registered session tool |

Program tools (`RUN_CODE_TOOL_ALLOWLIST`): `bash`, `pwsh`, `read`, `read_image`, `write`, `edit` (`apply_patch` is its wire alias in patch mode, both spellings listed), `glob`, `grep`, `working_directory`, `web_fetch`, `web_search`. `mcp__*` tools always pass. The eval-internal bridges (`__agent__`, `__completion__`, `__budget__`, `__concurrency__`) are never callable from scripts in any tier — they are script machinery, reachable only through the prelude helpers (`agent()`, `completion()`, …) or, for the tools they spawn, by their real names.

Group and workbench sessions never assemble any tier. A session whose tier resolves off refuses at execute time as defense in depth, and so does a session with the JS backend disabled (`PI_JS=0` / `eval.js = false`).

## Execution flow

1. The factory builds `RunCodeTool` only for non-off tiers. It is strict, `approval="exec"` (the same tier as `eval`), and `concurrency="exclusive"` within a session.
2. The script runs on the eval JS backend with the session's retained executor id, cwd and abort/idle-timeout signals composed.
3. `tools.<name>(args)` dispatches through the tool bridge into the same session tool registry the agent loop uses. Inner calls are not a side door: they pass the same ExtensionToolWrapper approval gate (with the outer `run_code` call's context, approval markers stripped), the same in-tool sandbox/workspace boundaries (tools read session settings at execute time), and the same result normalization as direct calls. The bridge adds its allowlist gate on top, refusing before lookup in hybrid/script tiers.
4. Every inner call emits a status event; they land in `details.statusEvents`.
5. Output is truncated to the code-point cap and returned as one text block; cancellation or a non-zero exit marks `details.isError`.

## Limits and errors

- Model-visible output cap: 8000 code points (`RUN_CODE_MAX_CODEPOINTS`), counted in Unicode code points, not UTF-16 units or bytes.
- Timeout defaults to the eval default and clamps through `tools.maxTimeout`; `0` disables the idle timeout.
- Script-side rejections name the mode: in hybrid/script a non-allowlisted call lists the callable set plus `mcp__*`; in code-only only the internal bridges refuse, pointing at the real tool name.
- Runtime exceptions surface as backend output with a non-zero exit code (`details.isError`), not as protocol errors.
