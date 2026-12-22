# `packages/coding-agent` Local Guide

Scope: CLI, daemon, tools, session runtime, approval bridge, and bundled plugins. Read root `AGENTS.md` for global boundaries and rule routing.

## Principles & boundaries
- **Single writer for daemon state**: The daemon owns scheduled tasks, run ledgers, and secret sidecars. Model-facing tools must go through daemon-injected handles rather than reading or writing persisted state files directly.
- **Model-side parity**: Any user-facing runtime capability (triggers, lifecycle actions, automation hooks) must ship with matching model-facing tool schema, validation, approval details, and behavior tests so workflows work conversationally as well as in the GUI.
- **Reliable event delivery**: Inbound triggers (webhooks, git, chat, channels) must authenticate per target scope, preserve bounded queueing rather than silently dropping overlapping events, and keep zero-token prechecks isolated before session creation.
- **Strict test isolation**: Never read from or write to production `~/.musepi/` or share a live daemon directory in tests; always use temporary directories and isolated fixtures.

## Verification
- Run targeted `bun test` suites under `packages/coding-agent/test/` for the touched subsystem.
- Run `bun check` from the repo root (never `tsc` or `npx tsc`).
