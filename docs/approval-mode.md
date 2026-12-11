# Tool approval mode
English | [中文](approval-mode.zh-CN.md)

Tool approval has two independent inputs:

1. **Tool declaration** — every tool may declare an `approval` tier:
   - `read`: reads data or updates UI-only session metadata.
   - `write`: mutates workspace/session state but does not execute arbitrary code.
   - `exec`: executes code, shells out, drives a browser, spawns agents, or performs similarly broad actions.
2. **User policy** — `tools.approval.<toolName>: allow | deny | prompt` overrides the mode for that tool unless a non-yolo safety override forces a prompt.

Tools without an `approval` declaration are treated as `exec`. This is the safe default for unknown custom tools. MCP server tools declare `write`.

## Modes

Configure with `tools.approvalMode`:

| Mode             | Auto-approves           | Prompts for     |
| ---------------- | ----------------------- | --------------- |
| `always-ask`     | `read`                  | `write`, `exec` |
| `write`          | `read`, `write`         | `exec`          |
| `review`         | `read`, `write`         | `exec`, unless the approval model grades it |
| `yolo` (default) | `read`, `write`, `exec` | none            |

`--auto-approve` and `--yolo` force `tools.approvalMode: yolo` for the session.

### Review mode

`review` is `write` plus one thing: an `exec` call is handed to the approval
model before it becomes a card. The model reports a risk level and how far the
user's authorization actually reaches; the **host** folds both through a fixed
matrix and decides. Low and medium risk run; high risk runs only with verified
authorization at or above medium; anything it cannot grade opens the card with
a stated reason.

Three properties hold by construction, not by convention:

- **The model can only narrow.** `matrixDecision` never reads the model's
  rationale, and no path lets a model's `allow` outvote the matrix. A
  `critical` grading is an unconditional refusal.
- **A deterministic floor runs first.** Recursive deletion of a system root or
  home directory, and credential material visibly leaving for the network, are
  refused before any context is gathered or any model called. A later model
  reply, evidence drift or human click cannot overturn that.
- **Failure opens the card.** No model, a bad reply, a timeout, evidence that
  changed mid-review, or a reviewer that throws all read as `manual`. A review
  that could not conclude is not a verdict on the action.

Provider safety checks are never graded away: those are the provider saying the
action needs a human acknowledgement, and a model is not that human.

`approval.model` names the model (a plain `provider/id` or a role such as
`@smol`); empty keeps the session's own model, and `none` turns automatic
review off so `review` behaves exactly like `write`. `approval.timeoutSeconds`
bounds the whole review — it is not refreshed by an inspection round.

Every decision is written to an on-disk ledger (`approval-audit.db`, next to the
session journals) as one terminal row: allowed once, rejected, manual, cancelled
or superseded. It exists to answer "why didn't this ask me" after the fact, so a
row is never rewritten — a later event appends a new one instead.

### Resolution order

One call resolves its mode from the most specific layer present
(`resolveApprovalMode` in `tools/approval-mode.ts`). That function is the only
place `tools.approvalMode` is read, so every surface — the tool wrapper, the
Cursor bridge, the render path — agrees on the order and the default:

| Layer | Set by | Notes |
| --- | --- | --- |
| `auto-approve` | `--auto-approve` | Outranks every selection below: a narrower layer must not take back a session-wide unattended grant. |
| `turn` | One submission | A one-off choice. |
| `session` | The session | Overrides the identity preset for one session. |
| `identity` | An owning identity | A bot lane's bot, or a subagent's own mode. A bot's own `permission` field lands here, as a session override of `tools.approvalMode`. |
| `global` | `tools.approvalMode` (default `yolo`) | The floor. |

The resolver also reports which layer decided (`source`), so a surface can say
*why* a session runs at its mode rather than only showing the mode.

A bot lane with no `permission` of its own defaults to `review` (injected as a
session override at create/resume by `botPermissionSettings`), never silently
inheriting the global `yolo`: an unattended identity runs confined to its
workspace with exec calls model-graded. `--auto-approve` still outranks it;
workbench sessions keep the global default.

## Sandbox mode

Approval decides *whether a call may run*; the sandbox decides *what a running
command may touch*. They resolve independently (`tools.sandboxMode` knob,
`resolveSandboxMode` in `tools/execution/confine.ts`):

| `tools.sandboxMode`      | Effect |
| ------------------------ | ------ |
| `auto` (default)         | Derived from the approval level: `review` confines to `workspace-write`; every other level runs unconfined. |
| `read-only`              | Processes cannot write anywhere; file tools refuse all writes (enforced in `workspace-boundary.ts`, since file tools never spawn a process). |
| `workspace-write`        | Writes confined to the workspace roots (plus private temp) for processes and file tools alike, whatever the approval level. |
| `danger-full-access`     | No confinement, whatever the approval level. |

A confined mode with no enforceable backend fails closed (the command does not
run loose). On Windows the ACL backend grants each writable root its own
derived SID; workspace grants stand for the provider's lifetime (the
cross-session reuse cache), temp grants are revoked at dispose, and every
grant/revoke is journaled — `musepi sandbox doctor` reclaims crash residue.
When the effective mode changes, only the next call sees it; grants already on
disk are untouched (a read-only downgrade leaves the workspace ACE inert,
upgrading reuses it through the exact-ACE skip).

## User overrides

`tools.approval` is honored in every mode:

```yaml
tools:
  approvalMode: write
  approval:
    bash: prompt
    read: allow
    mcp__filesystem__delete: deny
```

Resolution per tool call:

1. Compute the tool's approval decision from `tool.approval(args)`; omitted means `exec`.
2. Normalize `tools.approval.<tool>` if present; invalid values are ignored.
3. In `yolo` mode, the user policy is used when present; otherwise the call is allowed. Safety `override` reasons do not force a prompt in `yolo`.
4. In non-yolo modes, if the tool sets `override: true`, `deny` is blocked and all other cases prompt, even if user policy says `allow`.
5. Otherwise, a valid user policy wins.
6. Otherwise, the active mode auto-approves or prompts by tier.

## Safety overrides

A tool can force a prompt with object-form approval:

```ts
approval: { tier: "exec", override: true, reason: "Critical pattern detected" }
```

`bash` uses this for critical destructive patterns such as `rm -rf /`, fork bombs, remote-fetch-then-execute, writes to `/etc/passwd`, and host shutdown commands. These surface as `reason` in the approval prompt, but in `yolo` mode they are auto-approved unless a user policy for the tool is set to `prompt` or `deny`.

### Native computer safety checks

The disabled-by-default [`computer` tool](./computer-use.html) chooses its tier from the complete ordered batch:

- batches containing only `screenshot` and `wait` use `read`;
- any pointer or keyboard action uses `exec`;
- missing or malformed actions conservatively use `exec`.

Provider safety checks use a stronger gate than ordinary tool approval. Resolution order:

1. `tools.approval.computer: deny` blocks the call immediately.
2. Otherwise, any OpenAI `pending_safety_checks` force an interactive Approve/Deny prompt.
3. `yolo`, `--auto-approve`, per-tool `allow`, and prior xdev approval never acknowledge a provider check.
4. A headless session or unavailable UI fails closed.
5. Explicit approval is recorded only for that call; the result returns the same checks as `acknowledged_safety_checks`.
6. The executor checks the approval marker again before native input.

Provider approval does not authorize the underlying real-world action. On-screen text is untrusted and cannot override direct user instructions. Consequential actions still require point-of-risk confirmation of the exact target, scope, and values unless the user's direct message already authorized them.

## Per-tool prompt details

Tools can add approval-prompt body lines with `formatApprovalDetails(args)`. The standard prompt includes:

- `Allow tool: <name>`
- `Origin: MCP server tool` for unannotated `mcp__...` tools
- `Reason: <reason>` when the tool decision supplies one
- tool-specific details such as command, path, code, browser action, or subagent assignment

## Defining approval on tools

Built-in and custom tools share the same shape:

```ts
export type ToolTier = "read" | "write" | "exec";
export type ToolApprovalDecision = ToolTier | { tier: ToolTier; reason?: string; override?: boolean };
export type ToolApproval = ToolApprovalDecision | ((args: unknown) => ToolApprovalDecision);

approval?: ToolApproval;
formatApprovalDetails?: (args: unknown) => string | string[] | undefined;
```

Examples:

```ts
approval: "read";

approval: (args) => (LSP_READONLY_ACTIONS.has(args.action) ? "read" : "write");

approval: (args) =>
  isCritical(args.command)
    ? { tier: "exec", override: true, reason: "Critical pattern detected" }
    : "exec";
```

## ACP sessions

ACP (`musepi acp`) uses the same settings resolver as normal MusePi launches. Global `~/.musepi/agent/config.yml` applies, project config for the ACP session `cwd` applies, and any `--config <file>` overlays passed to the ACP server process apply to sessions created by that process.

To auto-approve ACP tool calls, set the mode in global or project config:

```yaml
tools:
  approvalMode: yolo
```

Or launch the ACP server with a runtime override or a one-process config overlay:

```bash
musepi acp --yolo
musepi acp --auto-approve
musepi acp --approval-mode yolo
musepi acp --config ./acp-yolo.yml   # file contains tools.approvalMode: yolo
```

Precedence is the normal settings precedence: runtime flags (`--approval-mode`, `--auto-approve`, `--yolo`) override `--config` overlays, which override project config, which overrides global config. ACP does not currently define a `session/new`, `session/load`, or `session/resume` approval-policy field, so ACP clients that need per-session yolo should launch a separate `musepi acp` process with one of the flags above or with a session-specific `--config` overlay.

`tools.approvalMode: yolo` fully applies to ACP when it is explicitly configured or supplied by a runtime flag. It skips MusePi's approval prompts and also skips the ACP client permission gate for `bash`, `edit`, `delete`, and `move` unless `tools.approval.<tool>` is `prompt` or `deny`. The schema default is `yolo`, but default-config ACP sessions still keep the client permission gate; set `tools.approvalMode: yolo` explicitly when the client wants unattended execution.

When ACP approval is required, MusePi routes it through the ACP client instead of the terminal TUI. Client-gated `bash`, `edit`, `delete`, and `move` calls use ACP `session/request_permission`; generic approval prompts use form elicitation when the client advertises `elicitation.form`. A rejected, cancelled, or unsupported prompt rejects/cancels the tool call; MusePi does not silently allow it.

## Subagents

Subagents run headless with `tools.approvalMode: yolo` so they do not stall waiting for UI. The parent `task` approval is the authorization boundary. User `tools.approval.<tool>` settings continue to control whether a tool is allowed, prompted, or blocked.
