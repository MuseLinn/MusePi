Read-only introspection of the active MusePi project's extensions, token budgets, projects, and navigable client UI routes.

- `list_extensions` — projected metadata for rules, skills, plugins, MCP servers, and hooks (`id`, `kind`, `name`, `scope`, `effectiveScope`, `enabled`, `budgetStatus`, `tokenEstimate`, `deepLink`). Never returns file bodies or secrets.
- `get_budget` — current project's token usage vs limits (`rules`, `skills`, `mcp`, combined `extensions`, demoted pointers, and excluded items).
- `list_routes` — supported `app://` and `file://` deep link URI patterns you may emit in chat so users can click straight into the matching client UI.
- `list_projects` — registered projects with their `id`, `name`, primary root, and `app://project/<id>` link.

Rules:
- Read-only discovery only. NEVER edit `.musepi/project.json`, `.musepi/plugin-overrides.json`, `musepi-plugins.lock.json`, or `mcp.json` directly to toggle extensions or change budgets.
- When the user wants to enable/disable a plugin, rule, skill, MCP server, or adjust budgets, emit the returned `deepLink` or an `<action-card>` / `<plugin-card>` so the user confirms in the UI (live hot reload, no restart).
- Never invent an extension id, token figure, or deep link URI; cite only what this tool returns.
