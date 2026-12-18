---
layout: default
title: Autoresearch experiments
status: living
summary: Optional /autoresearch experiment loop — activation, git-branch isolation, tools, notes, storage, and the desktop panel.
scope:
  - packages/coding-agent/src/autoresearch
  - docs/autoresearch.md
---

# Autoresearch experiments

English | [中文](autoresearch.zh-CN.md)

Autoresearch is an optional built-in extension that turns one session into a measured experiment loop. It is not a background daemon and adds no tools to ordinary sessions: the four experiment tools are `defaultInactive` and attach only after the user explicitly enters `/autoresearch`. Implementation lives in `packages/coding-agent/src/autoresearch/`, exported through `@musepi/pi-coding-agent/autoresearch*`.

## Activation

- `/autoresearch [goal]` enters the mode and starts or resumes an experiment session; `/autoresearch off` leaves it; `/autoresearch clear [--keep-tree|--reset-tree]` closes the session on the current branch and optionally resets the worktree to its baseline.
- The desktop composer opens the experiment panel for bare `/autoresearch` and sends `/autoresearch <goal>` as a slash command; the TUI uses the extension command plus the dashboard widget and Ctrl+Shift+X overlay.
- Git guardrails: a pure Jujutsu workspace (`.jj/` without a colocated `.git/`) is rejected; a dirty worktree is rejected before a fresh `autoresearch/*` branch is created; a non-git directory is accepted with a warning (no branch isolation, auto-commit, or baseline reset). An existing `autoresearch/*` branch is reused.
- Switching off the active `autoresearch/<name>` branch detaches the experiment tools and hides the panel; session records stay in storage so switching back resumes.

## Loop and tools

Phase 1 is harness setup: write `./autoresearch.sh` so it exits 0 and prints `METRIC name=value` lines. `init_experiment` commits pending harness changes on an autoresearch branch and records the baseline. Each iteration runs the fixed command `bash autoresearch.sh` (default timeout 600s) and records the result.

| Tool | Contract |
| --- | --- |
| `init_experiment` | Open or reconfigure a session: name, primary metric, optional unit/secondary metrics, direction (`lower` default), goal, `scope_paths`, `off_limits`, `constraints`, `max_iterations`, and `new_segment` to establish a fresh baseline. `constraints` are recorded and rendered in the injected prompt but are not enforced as an edit gate. |
| `run_experiment` | Run `bash autoresearch.sh`, capture the log, parse `METRIC name=value` and `ASI key=value` lines, and keep the pending run. |
| `log_experiment` | Record the pending run as `keep`, `discard`, `crash`, or `checks_failed`; `keep` commits modified files, `discard` reverts them, and `flag_runs` excludes suspect earlier runs from baseline/best-metric math. Modified paths outside `scope_paths` or inside `off_limits` are recorded as `scope_deviations`; keeping deviations requires `justification`. |
| `update_notes` | Replace the notes body (`body`) or append one bullet (`append_idea`) under the `## Ideas` section. Passing only a non-empty `append_idea` is valid; both empty returns an error. |

`constraints`, notes and recent run summaries are injected into the model prompt by `before_agent_start`. `workflowz` is not an autoresearch feature; experiment fan-out is handled by the `task`/`eval` tools as elsewhere.

## Storage and desktop status

State is per project in SQLite under `~/.musepi/autoresearch/` (or `MUSEPI_AUTORESEARCH_DB_DIR` override), with an `encoded-project-key` database and artifact directory. The schema is `CREATE TABLE IF NOT EXISTS` at version 1 and does not migrate old shapes. Notes, baseline commits, runs, flags, and deviations are persisted on the session row/run rows; no run log is stored outside the project artifact directory.

The desktop panel uses the `autoresearch.status {cwd?}` daemon RPC. It reads the most recently active open session for that project and returns its branch, goal, metric metadata, notes, and run history; it does not filter by a null branch, so sessions on `autoresearch/*` branches are shown. `list_secrets`/vault storage is unrelated.

## Limits

- Scope, off-limits, and constraints are accountability records, not hard gates; edits are not blocked by them.
- `max_iterations` is a soft cap per current segment; re-running `init_experiment` rewrites it.
- Run output parsing reads the completed log; a streaming/partial-output parser is not implemented.
- `run_experiment` invokes `bash autoresearch.sh`; Windows host shell/POSIX quoting handling is not adapted yet.
- Storage has no schema migration beyond creation.

See [tool docs](tools/) for the standard workspace tools and [DEVELOPMENT.md](../packages/coding-agent/DEVELOPMENT.md) for module ownership.
