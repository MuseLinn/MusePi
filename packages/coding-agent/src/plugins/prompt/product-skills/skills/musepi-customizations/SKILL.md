---
name: musepi-customizations
version: 1.0.0
description: Comprehensive reference for the MusePi Customization System — Rules, Skills, Agents & Presets, Plugins, Hooks, and Connectors/MCP: discovery locations, priority/precedence, progressive disclosure, deduplication, and authoring checklist.
---

# MusePi Customization System Guide

Use this reference to explain how MusePi discovers, prioritizes, deduplicates, and applies customizations, or to choose the right extension point before authoring files.

> Scope note: Loading this skill does not authorize modifying files or settings. When answering questions, inspect local files or runtime state read-only; write files only when the user asks.

---

## 1. Customization Types: Quick Reference

| Type | Primary Files / Layout | Activation & Scope | Best For |
| --- | --- | --- | --- |
| **Rules** | `AGENTS.md`, `RULES.md`, `.musepi/rules/*.md\|mdc`, `.agents/rules/*.md\|mdc` | Contextual / hierarchical / TTSR (`alwaysApply`, `description`, `condition`/`astCondition`) | Coding standards, repo guardrails, path/stream-triggered constraints |
| **Skills** | `skills/<name>/SKILL.md` (`.musepi/`, `.agents/`, `<agentDir>/`, plugins) | Progressive disclosure (`skill://<name>`, `/skill:<name>`) | Multi-step workflows, domain references, bundled scripts/templates |
| **Agents & Presets** | `.agents/agents/*.md`, `.musepi/agents/*.md`, plugin `agents/*.md`, `~/.musepi/presets/<id>.json`, profile/extension modes | Session selection (`--preset <id>`, `/preset`, `agentPresets.list` / `agentPresets.select`) | Role personas, plugin subsets, curated prompt sections, settings overrides |
| **Plugins** | Cordis packages (`package.json` `musepi.extensions`), Agent Plugins (`plugin.json` + `skills/` + `mcp.json`), OMP extensions | Runtime host/session lifecycle (`ctx.*` services, tools, UI slots, skills, commands, themes) | New tools, GUI panels/slots, daemon services, shareable capability packs |
| **Hooks** | Shell hooks `<configDir>/hooks/{pre,post}/<tool\|*>.*`; Cordis/extension event hooks (`ctx.on` / `pi.on`) | Pre/post tool execution & agent/session lifecycle events | Automated lint/policy checks, telemetry, context/tool-result shaping |
| **Connectors / MCP** | Connector Catalog (`<agentDir>/connectors/`), `.musepi/mcp.json`, `<agentDir>/mcp.json`, `.mcp.json` | User-enabled MCP servers (`connector:<id>` or named server); remote `http`/`sse`, local `stdio`, managed CLI | External SaaS APIs, local MCP tool servers, managed CLI integrations |

Additional file-based primitives discovered by the same registry:
- **Slash Commands**: `<configDir>/commands/*.md` and Cordis plugin `commands/*.md` (invoked as `/<name>`).
- **Prompts**: `<configDir>/prompts/*.md` (reusable prompt templates).
- **System Prompt**: `<configDir>/SYSTEM.md` (user + nearest project override).

---

## 2. Discovery Locations

`<agentDir>` is profile-scoped: `~/.musepi/agent/` by default, or `~/.musepi/profiles/<profile>/agent/` when a named profile is active.

### Workspace / Project-Local (VCS-shareable)

1. **Native `.musepi/`**:
   - Direct at `cwd`: `rules/*.md|mdc`, `commands/*.md`, `prompts/*.md`, `hooks/{pre,post}/*`, `tools/*`, `extensions/*`, `agents/*.md`, `mcp.json`, `.mcp.json`, `settings.json`, `config.yml`.
   - Walk-up from `cwd` toward `repoRoot`: `skills/<name>/SKILL.md` (closest ancestor first); nearest ancestor `.musepi/AGENTS.md`, `.musepi/RULES.md`, `.musepi/SYSTEM.md`.
2. **Portable `.agents/` & `.agent/`**:
   - Walk-up from `cwd` to `repoRoot` (skipping `$HOME` to avoid duplicating user config): `skills/`, `rules/`, `commands/`, `prompts/`, `AGENTS.md`, `SYSTEM.md`.
   - Direct at `cwd`: `.agents/agents/*.md` (markdown agent presets).
3. **Standalone `AGENTS.md`**:
   - Walks up from `cwd` toward `repoRoot` (or home boundary when nested under `$HOME`, never loading `~/AGENTS.md` as project context).
4. **Workspace MCP**: `<cwd>/.mcp.json` (plus `.musepi/mcp.json` and `.musepi/.mcp.json`).

### User-Global & Plugin Trees (Machine-Local)

1. **Profile Agent Dir (`<agentDir>`)**:
   - `skills/<name>/SKILL.md`, `rules/*.md|mdc`, `RULES.md`, `AGENTS.md`, `SYSTEM.md`, `commands/*.md`, `prompts/*.md`, `hooks/{pre,post}/*`, `tools/*`, `extensions/*`, `mcp.json`, `.mcp.json`, `settings.json`, `config.yml`.
   - `managed-skills/<name>/SKILL.md` — auto-learned skills (lowest skill priority `5`, never shadows authored skills).
   - `themes/gui/` — declarative GUI themes & wallpaper bundles (distinct from TUI themes in `<agentDir>/themes/`).
   - `connectors/` — `catalog.json`, `custom.json`, `marketplace/<id>/`, `state.json`, `secrets.json`, `index-cache/`.
2. **Shared Plugin Tree (`~/.musepi/plugins/`)**:
   - Installed Cordis npm/bun packages under `~/.musepi/plugins/node_modules/<pkg>/` (`package.json` `musepi.extensions`).
   - Direct local plugin folders under `~/.musepi/plugins/<name>/` (Cordis, Agent Plugins, or theme packs).
   - Cached marketplace installs under `~/.musepi/plugins/cache/plugins/<org>___<name>___<ver>/`.
   - Per-instance plugin persistent data under `~/.musepi/plugins/data/<name>-<sha256-16>/`.
   - Bundled first-party plugins (including `musepi-product-skills`, which ships built-in skills) load through the same Cordis module loader (`level: "native"`).
3. **User `.agents/` & `.agent/`**: `~/.agents/` and `~/.agent/` (under WSL, also probes the Windows host profile home).
4. **File Presets**: `~/.musepi/presets/<id>.json` (legacy `~/.musepi/modes/` is retired and not read).
5. **Cross-Tool Read-Only Compatibility**:
   - MusePi also discovers compatible configs read-only from `.claude/` / `~/.claude/`, `.codex/` / `~/.codex/`, `.gemini/` / `~/.gemini/` (including `~/.gemini/config/plugins/<name>/agents/*.md`), `.opencode/` / `~/.config/opencode/`, `.cursor/` / `~/.cursor/`, `.windsurf/` / `~/.codeium/windsurf/`, `.clinerules` / `~/.cline/`, `.github/`, and `.vscode/`.

---

## 3. Loading Priority & Precedence

### Capability Provider Priority (Highest Wins on Key Collision)

| Priority | Provider ID | Scope / Source |
| --- | --- | --- |
| `100` | `native`, `musepi-extensions` | `.musepi/` (project) & `<agentDir>` (user); Cordis & host plugin modules |
| `90` | `omp-plugins` | OMP extension packages (`extensions:` setting / `--extension`) |
| `85` | `musepi-plugins` | Package-local `skills/` and `commands/*.md` inside active Cordis plugins |
| `80` | `claude` | `.claude/` & `~/.claude/` |
| `78` | `kimi-code` | Kimi Code config |
| `75` | `agent-plugins` | Portable Agent Plugins (`plugin.json` + `skills/` + `mcp.json`) |
| `70` | `agents`, `claude-plugins`, `codex` | `.agent(s)/` walk-up & user; Claude plugins; Codex |
| `60` | `gemini`, `dsh-plugins` | `.gemini/` & `~/.gemini/`; DeepSeek Harness plugins |
| `55` | `opencode` | `.opencode/` & `~/.config/opencode/` |
| `50` | `cursor`, `windsurf` | Cursor & Windsurf rules/MCP |
| `40` | `connector-catalog`, `cline` | Enabled connectors projected as `connector:<id>`; Cline rules |
| `30` | `github` | `.github/` instructions/prompts/agents |
| `20` | `vscode` | `.vscode/` |
| `10` | `agents-md` | Standalone `AGENTS.md` walk-up |
| `5` | `managed-skills`, `mcp-json`, `ssh-json` | `<agentDir>/managed-skills/`; root `.mcp.json`; SSH config |
| `1` | `builtin-defaults` | Bundled default rules (any user/project/tool rule overrides) |

### Subsystem Precedence Rules

- **Agents & Presets (`agentPresets.list` / `agentPresets.read` / `agentPresets.select`)**:
  1. `file` — `~/.musepi/presets/<id>.json` (built-in templates `work`/`chat`/`design`/`creator` cannot be overwritten/deleted via RPC)
  2. `profile` — preset declaration rows written via `presets.save` / `save_preset`
  3. `extension` — host-registered extension modes
  4. `workspace` — `<cwd>/.agents/agents/*.md`, then `<cwd>/.musepi/agents/*.md`
  5. `plugin:<name>` — `~/.gemini/config/plugins/<name>/agents/*.md`, then `~/.musepi/plugins/<name>/agents/*.md`, then `~/.musepi/plugins/cache/plugins/<entry>/agents/*.md`
  - First hit wins per normalized kebab-case `id` (from frontmatter `name` or filename stem).
- **Connector Catalog**:
  1. `MUSEPI_CONNECTOR_CATALOG` (file path, `http(s)` URL, `auto`, or `off`)
  2. `<agentDir>/connectors/catalog.json`
  3. `<agentDir>/connectors/marketplace/<id>/` (`plugin.json` + `mcp.json`)
  4. Bundled catalog (`bundled-catalog.ts`)
- **Multi-Root Skills**: Primary workspace `cwd` wins over `additionalDirectories`; within walk-up scans, closer ancestors precede farther ones.
- **Plugin-Owned Lifecycle**: A Cordis plugin's `skills/` and `commands/` inherit its `pluginId` as their extension ID — disabling the plugin removes all of its skills and commands together.

---

## 4. Progressive Disclosure, Bucketing & Deduplication

### Skills: Progressive Disclosure & Filtering

- Only skill `name` and `description` are injected into the system prompt; the full `SKILL.md` body loads on demand via `skill://<name>` or `/skill:<name>`.
- Native (`native`) and plugin (`musepi-plugins`) skill scans require a non-empty `description` in YAML frontmatter.
- Frontmatter `enabled: false` skips loading the skill completely.
- Frontmatter `hide: true` or `disable-model-invocation: true` keeps the skill reachable via `skill://<name>` and `/skill:<name>` while excluding it from the system prompt listing.
- Skills packaged inside a plugin (`containRoot` set) confine `skill://` resource reads via `realpath` containment to the plugin root.

### Rules: Three-Bucket Funnel

Every discovered rule passes through `bucketRules` in strict order (after dropping `disabledRules` and optionally `builtin-defaults` when `ttsr.builtinRules === false`):

1. **TTSR (Stream-Triggered)**: Rules with non-empty `condition` (regex or file-glob shorthand like `*.rs`, which infers `tool:edit(*.rs)` + `tool:write(*.rs)`) or `astCondition` (ast-grep pattern), optional `scope` and `interruptMode` (`never` | `prose-only` | `tool-only` | `always`).
2. **Always-Apply**: Rules with `alwaysApply: true`. Top-level `RULES.md` (`.musepi/RULES.md` or `<agentDir>/RULES.md`) always forces `alwaysApply: true` so it re-attaches near the current turn.
3. **Rulebook (On-Demand)**: Remaining rules that carry a `description`, surfaced progressively via `rule://<name>`.

### Deduplication & Caching

- **Capability Key Dedup**: Each capability defines a unique key (`skill.name`, `rule.name`, `${hook.type}:${hook.tool}:${hook.name}`, MCP server `name`). Highest-priority provider wins; later duplicates are marked `_shadowed` with `_shadowedBy` unless explicitly listed in `forceEnabledIds`.
- **Pre-Dedup Source Filtering (Skills)**: `loadSkills` evaluates source toggles and `disabledExtensions` before final name dedup, so disabling a high-priority provider does not hide an enabled lower-priority skill with the same name.
- **Symlink Dedup (Skills)**: `loadSkills` resolves `fs.realpath` and silently skips duplicate paths pointing to the same physical `SKILL.md`.
- **TTL Cache**: `loadCapability` caches scans for 5 seconds; installing, removing, or changing workspace invalidates the cache.

---

## 5. Connectors & Security Boundaries

- **User-Owned Enablement**: Enablement and `readOnly` live in `<agentDir>/connectors/state.json`. The agent-facing `connector_catalog` tool is strictly read-only (`list`, `search`, `detail`, `request`); `request` opens an interactive user approval card and never mutates state on its own.
- **Per-Fingerprint Approval**: Local `stdio` MCP commands and managed CLI connectors never run from metadata alone. `connectors.connect` returns `needsApproval` with exact argv/env keys (or install/auth commands); only user approval (`approve: true`) records that command fingerprint, and any command change invalidates it.
- **Isolated CLI Installs**: Managed CLI connectors install into `<agentDir>/cli-connectors/packages` using only allowlisted package managers (`npm`, `pnpm`, `yarn`, `bun`, `uv`).
- **Encrypted Secrets & Read-Only Guard**: Token values live encrypted (AES-256-GCM derived from `<agentDir>/.master.key` or `MUSEPI_CONNECTOR_MASTER_KEY`) in `<agentDir>/connectors/secrets.json` and never cross the wire; static credential headers (`Authorization`, `Cookie`, `X-Api-Key`) in catalog entries are dropped. Setting `readOnly: true` strips every MCP tool lacking `readOnlyHint` before the model sees it.

---

## 6. Quick Authoring Checklist

1. **Pick the lightest primitive**:
   - Repo-wide standing guidance → `AGENTS.md` or `.agents/rules/<name>.md` (`alwaysApply: true` or `description` for on-demand).
   - Guardrail on specific edits/output → `.agents/rules/<name>.md` with `condition` / `astCondition` + `scope`.
   - Reusable multi-step workflow or reference → `.agents/skills/<name>/SKILL.md` (team) or `~/.musepi/agent/skills/<name>/SKILL.md` (personal).
   - Named persona / prompt overlay → `.agents/agents/<id>.md` (read-only workspace agent) or `save_preset` / `~/.musepi/presets/<id>.json` (full preset with plugin rows & settings).
   - Executable tools, lifecycle hooks, or GUI panels → Cordis plugin package (read `skill://musepi-plugin-dev`).
   - GUI color palette & wallpapers → declarative JSONC theme pack (read `skill://musepi-theme`).
   - External service integration → Connector catalog / `mcp.json` (never commit plaintext tokens; use OAuth or encrypted token store).
2. **Validate frontmatter**:
   - Skills: kebab-case directory name, `name` + non-empty `description` (and optional `version`, `hide` / `disable-model-invocation`).
   - Markdown agents: valid kebab-case `name` (matches `^[a-z0-9][a-z0-9-]*$`), concise `description`, instructions in markdown body.
   - Rules: choose exactly one intent — `condition`/`astCondition` (TTSR), `alwaysApply: true`, or `description` (rulebook).
3. **Avoid collisions & leaks**:
   - Check priority order so workspace overrides are intentional and do not shadow critical built-in names unexpectedly.
   - Keep secrets out of `.agents/`, `.musepi/`, and plugin files; use env expansion (`${VAR}`) or MusePi's encrypted secret/vault stores.
4. **Verify live discovery**:
   - Plugins/skills/presets/themes reload automatically via HMR or cache invalidation; check via `agentPresets.list`, `plugin_manager` (`list_plugins`), `/skills`, `/preset`, or `/mcp`.

## Related Skills

- `skill://musepi-plugin-dev` — Authoring Cordis plugins, tools, UI slots, hooks, and presets.
- `skill://musepi-theme` — Authoring Antigravity-compatible declarative GUI themes and wallpapers.
- `skill://musepi-automation` — Scheduled tasks, event triggers, and zero-token preflight gates.
- `skill://musepi-migrate` — Importing sessions and migrating configs from other AI coding tools.
- `skill://musepi-help` — General MusePi product usage and troubleshooting.
