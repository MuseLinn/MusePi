# run_code

> Run a JavaScript/TypeScript script inside a pooled QuickJS-ng WASM isolate that orchestrates session tools from inside via `await tools.<name>(args)`. The code-mode channel for bot sessions: one script can sequence many tool calls (fan-out loops, conditional branches, result shaping) instead of one-model-turn-per-call.

## Source
- Entry: `packages/coding-agent/src/tools/run-code.ts`
- Model-facing prompt: `packages/coding-agent/src/prompts/tools/run_code.md`
- Key collaborators:
  - `packages/coding-agent/src/eval/js/quickjs-sandbox.ts` — pooled per-session QuickJS-ng WASM isolate (128 MiB heap, 1 MiB stack, 5 min idle TTL, interrupt handler, zero host globals)
  - `packages/coding-agent/src/tools/run-code-dry-run.ts` — 500ms taint-tracked dry-run JSON Schema oracle (16 MiB heap, 512 KiB stack, zero real tool calls)
  - `packages/coding-agent/src/eval/js/tool-bridge.ts` — the `tools.*` bridge into the session tool registry (allowlist gate, approval pass-through, status events)
  - `packages/coding-agent/src/eval/js/context-manager.ts` — direct `eval` JS worker runtime with OS confinement (`confineArgv`) when `musepi-sandbox` is mounted
  - `packages/coding-agent/src/session/session-tools.ts` — tier assembly (`directToolNamesForMode` is the single source of the direct-set split)
  - `packages/coding-agent/src/bots/lane-policy.ts` — `resolveBotCodeMode` tiers from `bots.codeMode`

## Inputs

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `code` | `string` | Yes | JavaScript/TypeScript to run, verbatim. Top-level await is available. Call session tools with `await tools.<name>(<args>)` (e.g. `await tools.bash({ command: "ls" })`); `tools` is an alias of the eval prelude's `tool` proxy. |
| `title` | `string` | No | Short label shown in the transcript (e.g. `"scan repo"`). |
| `timeout` | `number` | No | Timeout for this run in seconds; `0` disables it. Defaults to `TOOL_TIMEOUTS.run_code.default`, clamped by `tools.maxTimeout`. |
| `background` | `boolean` | No | When `true`, starts the script asynchronously and returns immediately with a `scriptId` managed via `wait_for_script`. Also triggered by a leading `// @script: {"startInBackground": true}` comment directive (stripped without shifting line numbers). |

## Outputs

One text content block: the script's printed/returned output, capped at 8000 Unicode code points for the model (see Limits). `RunCodeToolDetails`:

- `scriptId`: unique ID for this script run (used by `wait_for_script` for background runs).
- `background`: `true` when returned immediately after launching in the background.
- `outputLogPath`: path to the bounded, redacted per-session spill log when output exceeded the 8,000-code-point cap.
- `totalCodePoints`: output size before truncation, in code points.
- `truncated`: present when the cap bit; the text ends with a `…[run_code output truncated: …]` marker naming `outputLogPath` when spilled.
- `exitCode`, `durationMs`: backend exit code and wall time.
- `statusEvents`, `totalStatusEvents`: every inner tool call the script made (bounded head 50 + tail 200).
- `subCalls`, `totalSubCalls`, `droppedSubCalls`: visual/artifact sub-call records (bounded head 16 + tail 48; stale `partialResult` stripped once settled).
- `preflightError`: present when static JS/TS syntax or `tools.<name>()` validation rejected the script before spinning up a worker.
- `isError`: set when preflight failed, the run was cancelled, or it exited non-zero.

## Code-mode tiers

The tool exists only when the session's code mode (`bots.codeMode`, resolved per bot with a global fallback) is non-off. The tier is call-shape only — it never changes which tools a bot may use (the bot-lane denylist applies at every tier); it decides what stays direct:

| Tier | Direct tools | Callable from scripts |
| --- | --- | --- |
| `off` | unchanged (channel not assembled) | — |
| `hybrid` | unchanged, `run_code` alongside | program tools (below) + any `mcp__*` |
| `script` | program tools leave the direct set; everything else stays direct | program tools + any `mcp__*` |
| `code-only` | `run_code` (plus `wait_for_script` and active Orchestrator phase-control tools `orchestrator_handoff`/`orchestrator_replan` when present) | every enabled session tool except `run_code`, `wait_for_script`, `orchestrator_handoff`, `orchestrator_replan`, and internal bridges |

Program tools (`RUN_CODE_TOOL_ALLOWLIST`): `bash`, `pwsh`, `read`, `read_image`, `write`, `edit` (`apply_patch` is its wire alias in patch mode, both spellings listed), `glob`, `grep`, `working_directory`, `web_fetch`, `web_search`. `mcp__*` tools always pass. The eval-internal bridges (`__agent__`, `__completion__`, `__budget__`, `__concurrency__`) are never callable from scripts in any tier — they are script machinery, reachable only through the prelude helpers (`agent()`, `completion()`, …) or, for the tools they spawn, by their real names.

Group and workbench sessions never assemble any tier. A session whose tier resolves off refuses at execute time as defense in depth, and so does a session with the JS backend disabled (`PI_JS=0` / `eval.js = false`).

## Tool signatures in the description

Because a code-only session's direct tool slate is `run_code` alone, the inner tools' schemas are absent from the model context. `RunCodeTool.description` therefore appends a session-specific TypeScript SDK declaration to the static prompt (lazily on each read, so runtime tool changes show up on the next request):

```ts
type ToolCallResult = string | { text: string; details?: unknown; images?: { mimeType: string; data: string }[]; hasError?: boolean };

declare const tools: {
  bash(args: {
    command: string;
    env?: Record<string, string>;
    timeout?: number;
    cwd?: string;
    pty?: boolean;
    async?: boolean;
  }): Promise<ToolCallResult>;
};
```

- The declaration lists exactly the tools the bridge permits in this session's tier and that are currently enabled (the same enabled set the bridge enforces): `hybrid`/`script` list enabled program tools plus enabled `mcp__*` tools; `code-only` lists every enabled session tool. Disabled, dormant, not-yet-enabled, internal-bridge and restricted tools are absent. Disabling a tool removes it from the next description; re-enabling adds it back.
- Only parameter names, types (string / number / boolean / arrays / nested objects / tuples / records), optionality (`?`, including fields with a schema `default`), enum/literal unions, `null`, `anyOf`/`oneOf`/`allOf` and inlined local `$ref`s (`$defs`/`definitions`) are rendered; tool and field descriptions are omitted to keep tokens down. Invalid identifiers (e.g. hyphenated MCP tool or field names) are quoted JSON keys. Return types reflect what the bridge actually resolves: a plain text string, or `{ text, details?, images?, hasError? }` when details/images/errors ride along (`ToolCallResult` above).
- Token budget: schema depth is capped (`RUN_CODE_SCHEMA_MAX_DEPTH`), an individual tool schema larger than `RUN_CODE_TOOL_SIGNATURE_MAX_CHARS` falls back to `Record<string, unknown>`, and the whole block is bounded by `RUN_CODE_DECLARATION_MAX_CHARS` (12,000 chars) by degrading MCP tools first, then other non-allowlist tools, then allowlist tools. A degraded tool keeps its name with `(args: Record<string, unknown>) => Promise<ToolCallResult>`, so a callable name is never dropped. A comment notes when any signatures were simplified.
- `hybrid`/`script` still keep direct tool schemas in context, so their gain is small (only the script-callable subset is declared). The declaration is deterministic (lexicographic tool-name order).
- `packages/coding-agent/src/tools/run-code-signatures.ts` holds the pure generator; `run-code-callable.ts` holds the permit rules shared with the JS bridge (`tool-bridge.ts` also checks the enabled set so a tool absent from the declaration cannot be called by guessing its name).

## Execution flow

1. The factory builds `RunCodeTool` (and `WaitForScriptTool`) only for non-off tiers. `run_code` is strict, `approval="exec"` (the same tier as `eval`), and `concurrency="exclusive"` within a session.
2. Fast static preflight (`run-code-preflight.ts`) strips an optional leading `// @script: {...}` directive without shifting line numbers, parses JS/TS syntax, and rejects statically invalid `tools.<name>()` / `tools["name"]()` calls (including `tool.*` alias, internal bridges, `run_code`, and `wait_for_script`) with closest-name and `Expected signature:` hints before spinning up a VM. Dynamic computed keys (`tools[expr]`) and shadowed local bindings are skipped.
3. When static preflight passes and the script references `tools`/`tool`, a 500ms taint-tracked dry-run oracle (`run-code-dry-run.ts`) runs the script in a fresh disposable QuickJS-ng WASM context (16 MiB heap, 512 KiB stack, zero real tool calls). Untainted literal tool arguments are checked against each tool's JSON Schema; values derived from prior mocked tool results carry a taint sentinel (including object spreads) so downstream dynamic calls never false-positive, and runtime errors or timeouts degrade gracefully.
4. The script runs inside a pooled per-session QuickJS-ng WASM isolate (`quickjs-sandbox.ts`) under an isolated `:run_code` session key (never sharing globals with direct `eval`, 128 MiB heap, 1 MiB stack, 5 min idle TTL, interrupt handler for aborts and unyielding synchronous loops). Direct `process`, `Bun`, `fs`, `require`, `import`, `fetch`, `WebAssembly`, `env`, and prelude `read`/`write`/`agent`/`completion`/`output`/`parallel`/`pipeline` do not exist in the VM; only the `tools`/`tool` bridge and safe output helpers (`console`, `print`, `display`, `log`, `phase`, tracked `setTimeout`/`clearTimeout`) are injected. The WASM module compiles once and caches as a singleton; session runtimes recycle on timeout/abort/OOM and dispose alongside `disposeVmContextsByOwner`/`disposeAllVmContexts`. Direct `eval` subprocesses (JS, Python, Julia, Ruby) share `eval/confinement.ts` (`confineEvalCommand`) to wrap `argv` via `confineArgv` (`@musepi/sandbox-*`), isolate confined kernel session keys, and fail closed with `ConfinementRequiredError` when `musepi-sandbox` is mounted and `needsConfinement(mode)` is true.
5. Runtime mode switching goes through `SessionTools.setCodeMode` / `AgentSession.setCodeMode` (mounting/unmounting `run_code` and `wait_for_script`, updating live `toolSession.codeMode` and `SessionProviderBoundary`, and rebuilding the prompt). Bot mode updates refresh all live sessions belonging to that bot in place when idle, defer until `agent_end` when busy, and re-run on global `bots.codeMode` changes via `settings.set`.
5. `tools.<name>(args)` dispatches through the tool bridge into the same session tool registry the agent loop uses. Inner calls are not a side door: they pass the same ExtensionToolWrapper approval gate (with the outer `run_code` call's context, approval markers stripped), the same in-tool sandbox/workspace boundaries (tools read session settings at execute time), and the same result normalization as direct calls. The bridge adds its allowlist gate on top, refuses recursive `run_code` / `wait_for_script`, and checks the session's enabled set when provided so disabled/dormant tools cannot be called by name.
6. Every inner call emits a status event; they land in `details.statusEvents`.
7. Output is truncated to the code-point cap and, when truncated, full redacted output spills to a bounded per-session log directory (artifacts dir, session dir, or isolated `os.tmpdir()` fallback — LRU capped at 32 files / 16 MiB). Cancellation, preflight failure, dry-run schema failure, or a non-zero exit marks `details.isError`.
8. `SessionProviderBoundary.convertMessagesToLlm` automatically runs `projectMessagesForDirectMode` (`run-code-projection.ts`) when a session runs with `codeMode === "off"` and a fast zero-allocation scan detects historical `run_code` or `wait_for_script` tool calls, projecting them into direct tool-call/result pairs at the LLM boundary without mutating persisted history.

## Limits and errors

- Model-visible output cap: 8000 code points (`RUN_CODE_MAX_CODEPOINTS`), counted in Unicode code points, not UTF-16 units or bytes; truncation preserves head (60%) and tail (40%) so trailing stack traces and final summaries remain visible.
- `timeout: 0` disables the idle timeout (other values clamp via `TOOL_TIMEOUTS.run_code` and `tools.maxTimeout`).
- `statusEvents` upsert in place by `toolCallId`, stream live via throttled `onUpdate` for all inner tools (not only visual sub-tools), cap persisted entries at `RUN_CODE_MAX_STATUS_EVENTS` (250: first 50 + last 200, recording `totalStatusEvents` when capped), and carry enriched `tool`, `status`, `ok`, `durationMs`, `summary`, redacted `argsPreview`, `outputPreview`, `fileDiffs` (for `edit`/`apply_patch`), and `browserMeta` (for `browser`).
- Concurrent `Promise.all` writes (`write`/`edit`/`apply_patch`) targeting the same resolved path serialize through a per-path write barrier.
- Script-side rejections name the mode: in hybrid/script a non-allowlisted call lists the callable set plus `mcp__*`; in code-only only the internal bridges refuse, pointing at the real tool name.
- Runtime exceptions surface as backend output with a non-zero exit code (`details.isError`), not as protocol errors.
