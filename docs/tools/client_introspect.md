---
title: client_introspect
status: living
summary: Read-only introspection of the active project's extensions, token budgets, registered projects, and navigable client UI routes.
scope:
  - packages/coding-agent/src/tools/client-introspect.ts
---

# client_introspect

> Read-only introspection of the active project's extensions, token budgets, registered projects, and navigable client UI routes (`app://` / `file://`).

## Source
- Entry: `packages/coding-agent/src/tools/client-introspect.ts`
- Model-facing prompt: `packages/coding-agent/src/prompts/tools/client_introspect.md`
- Key collaborators:
  - `packages/wire/src/project-config.ts` — shared wire types for project config, introspection rows, token budgets, and deep link specs.
  - `packages/coding-agent/src/daemon/services/project-config-service.ts` — supplies project-scoped extension listings and budget reports over the daemon host handle.
  - `packages/client-core/src/lib/deep-link/registry.ts` — client allowlist validating and dispatching emitted `app://` and `file://` links.

## Inputs

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `action` | `"list_extensions" \| "get_budget" \| "list_routes" \| "list_projects"` | Yes | Read-only introspection query to run. |
| `projectId` | `string` | No | Optional project ID; defaults to the active session project. |
| `kind` | `"rule" \| "skill" \| "plugin" \| "mcp" \| "hook"` | No | Filter `list_extensions` rows by extension kind. |
| `scope` | `"builtin" \| "global" \| "project"` | No | Filter `list_extensions` rows by source scope. |
| `enabled` | `boolean` | No | Filter `list_extensions` rows by effective enabled state. |
| `query` | `string` | No | Case-insensitive substring match against `id`, `name`, or `description`. |
| `workspaceFilter` | `string` | No | Optional workspace directory filter for `get_budget`. |
| `offset` | `number` | No | Zero-based pagination offset (default `0`). |
| `limit` | `number` | No | Maximum rows per page (`1–50`, default `25`). |

## Outputs
- Read-only `AgentToolResult<ClientIntrospectToolDetails>` carrying compact projected JSON (`list_extensions`, `get_budget`, `list_routes`, or `list_projects`).
- `list_routes` works without a live daemon host; the other actions require `ctx.clientIntrospect` and return a structured error with a hint when unavailable.
- Every row includes a canonical `app://` deep link so the model can direct the user to the matching UI surface rather than editing internal config files.
