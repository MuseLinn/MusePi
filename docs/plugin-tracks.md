# MusePi's two plugin tracks: boundaries, naming and current state

English | [中文](plugin-tracks.zh-CN.md)

> This document is the **authority on plugin naming and ownership**. Check it before adding a
> file, renaming one, or writing a comment.
> State: first version 2026-10-19 (after the first batch of cordis alignment); 2026-11-11
> host-scoped plugins moved onto the process-level cordis runtime.

---

## 1. Why there are two

MusePi serves two kinds of plugin author, with different needs:

| | **Track A — plugin** | **Track B — extension** |
|---|---|---|
| Written for | MusePi's own plugin ecosystem | Foreign packages: Agent Plugins standard, Pi / omp / Claude Code / Codex formats, and Pi / omp JavaScript extensions (three routes below) |
| Runtime | cordis (`@deepseek-ai/cordis`); the entry receives the real `Context` | `ExtensionRunner` + the `pi` compatibility adapter, mounted in its own Cordis fiber |
| Entry shape | `name` / `inject` / `Config` / `apply(ctx, config)` | `export default function (pi)` |
| Code home | `src/extensibility/plugins/` + `src/daemon/cordis-dynamic-plugins.ts` | `src/extensibility/extensions/` |
| Relation to upstream | MusePi's own, aligned with dsh's cordis plugin system | **Same source as omp**, changes must be mergeable upstream |
| State storage | on the fiber (reclaimed through the effect ledger) | module level (historical) |
| HMR | fiber dispose + re-apply | `runner.reloadExtension()` reloads the whole entry |

**One line**: one cordis plugin system more than omp, one forward-compatibility layer for other
agents' extensions more than dsh.

**Compatibility is wider than Track B, and one route is a standard.** Foreign packages reach
MusePi through three mechanisms:

1. **Agent Plugins 1.0.0** (`https://agent-plugins.org`): the portable `plugin.json`, `skills/`
   and `mcp.json` package, with `${PLUGIN_ROOT}` / `${PLUGIN_DATA}` expansion and plugin-root
   containment, read by `discovery/agent-plugins.ts` (priority 75) and delivered through the same
   capability registry Track A uses. This is the standards-based route; it defines portable
   components (skills, MCP servers), not a plugin runtime API.
2. **Vendor formats**: Claude Code `.claude-plugin/plugin.json` (skills, commands, hooks, MCP,
   custom tools; its entry point is not loaded), Codex `.codex-plugin/plugin.json` (display
   fields, skills, icon; nothing executed), and omp/pi package manifests.
3. **Pi/omp JavaScript extensions** (`export default function (pi)`): the `pi` adapter — Track B —
   the only route that produces an `extension-module` entry.

Claude Code and Codex are supported at discovery/file-format level, never as `extension-module`
entries.

**The boundary is one-way.** Track A's runtime — the mount pipeline, the service rows, preset
composition — never reads `compat`; its dependencies are the Cordis services it injects. `compat`
belongs to Track B: it is the host registry of foreign declarations (the dsh bundle plus the
Agent Plugins / Claude / Codex / pi-omp package formats), and only host diagnostics (the install
report, the profile bundle inventory) read it. A Track A plugin that wants a foreign-format answer
asks the host instead; the session and preset registries refuse `inject: ["compat"]`, and the
conformance walk fails a bundled Track A plugin that imports the seam or reads `ctx.compat`.

**Creation mode is Track A only**: the creator preset activates a read-only Cordis inspection
loop (`cordis_inspect`, plus manifest and `plugin_manager`), and the model delivers a named
Track A plugin package that is installed through `install_bundle`; agent presets are the same
kind of declaration row, written and self-checked through `save_preset` / `validate_preset`.
Track B's session loaders (`extension_load` / `reload` / `status` / `validate` / `rollback`)
are the **compatibility surface**: they are not part of the creation tool set and are inactive
by default, enabled explicitly through the extension management surface (TUI panel / GUI
extensions page) only when the user is deliberately working with an old extension; `/extensions`
is just the TUI entry. The model must not treat a Track B entry as the way to write a new plugin.

**`plugin_manager`'s management surface spans both tracks**: each track records enablement in a
different store — cordis rows in the profile's bundle selection and patch, extension packages in
`musepi-plugins.lock.json`. Reading only one of them makes the other track's packages appear
"installed, running, but unlisted", so `list_plugins` is the union, each row carrying `track`
(`cordis` / `extension`), and `set_plugin` returns along `track` to its own write path
(`bundles.rows.setEnabled` / `plugins.setEnabled`) rather than writing a profile patch into a
store the package never reads. A package present in both is listed once, as the composition
row — the bundle selection is the narrower fact, and only a composition row can express
`conditional`.

**The standard `work` surface** (laid out for item-by-item review): `work` adds no preset
prompt and declares no preset rows; its capability comes from three parts — the base prompt in
`system-prompt.md`, the top-level tools declared explicitly in `STANDARD_TOP_LEVEL_TOOL_NAMES`
(read/write/bash/edit/glob/grep/computer/eval/task/process/send_message/list_agents/check_inbox/
learn/manage_skill/todo/ask/present/workflow/office_render/office_convert/office_recalculate/
web_search, locked against essentials + `XDEV_KEEP_TOP_LEVEL` by a drift test), and the
remaining tools discovered on demand through the `xd://` catalogue. Capability packs (file
tools, delegation, LSP, compaction and so on) are supplied by automatic environment discovery
and are not redeclared as preset rows; a preset that needs a different tool surface declares
its own `topLevelTools` rather than merging with the standard list. Creation-side tools (Cordis,
manifest, plugin management, Track B) stay out of this surface by default. Per-tool card slots
are `tool.call.toolview.<wire tool name>`, contributed by `registerToolView` and mounted by the
client's keyed registry.

**Tool ownership**: every built-in tool may have an owning component in `TOOL_OWNERS`
(`tools/tool-ownership.ts`), and the tool's availability follows that component's fiber —
unload or deny the component and the tool leaves the tool table; a tool with no owner stays
implicitly available, and a domain that was never mounted never makes a tool disappear.
`registerToolOwner(name, owner)` is the runtime declaration seam (it returns a disposer that
restores the previous owner), so a package can claim the tools it contributes from `apply`.

**Tool implementation provision**: `registerToolProvider(name, factory)` lets a capability
package provide a built-in tool's **implementation**, with the core factory table demoted to
default and fallback — a session with no packages mounted (CLI, isolated worker) behaves
exactly as before. Every built-in tool has an owning package: `file-tools`
(read/write/search/index), `memory-tools`, `tools-exec` (bash/eval), `tools-delegation` (task
plus the whole coordination set process/send_message/list_agents/check_inbox/job_*),
`tools-web` (web_search), `tools-session` (ask/todo/notify/knowledge), `tools-skill`,
`tools-image`, `tools-github`, `tools-security`, `tools-checkpoint` (checkpoint/rewind),
`tools-secrets` (request/list), `tools-debug`, `tools-connectors`, plus the existing
`browser`/`computer`/`lsp`. This is dsh's "one plugin row per tool" landed in MusePi form: the
owner decides whether a tool **may exist**, the provider decides **what runs**.

**Against dsh's `standard`**: what dsh has and MusePi has aligned — `tool-bash`, `tool-fs`,
`tool-fs-search`, `tool-todo`, `tool-ask-user`, `tool-web`, `tool-skill`, `tool-goal`,
`tool-jobs`, `tool-schedule`, `tool-subagent`, `tool-cordis`, `tool-present`, `tool-workflow`,
`tool-plugin-manager` / `tool-plugin-market` (MusePi's `plugin_manager` / `plugin_market`).
What MusePi has and dsh does not — `notify_user` (progress updates), `knowledge` (project
knowledge base), `checkpoint` / `rewind` (session checkpoints), `security_scan`,
`connector_catalog`, `request_secret` / `list_secrets` (secrets), `inspect_image`, `computer`
(desktop control), `browser` (managed browser), `memory_*` (memory backend and tools).
Partially aligned — `tool-office`: `office_render` returns page images through the Office kit
(a sheet selection written as a workbook print area, `.xlsx` only), `office_convert` gains
binary targets, `office_recalculate` is complete; all three are admitted only after the Office
skill activates, and fail as `unavailable` rather than substituting a converter when no
conversion or recalculation engine is present. Text targets (txt/md/csv) are still read by the
in-process OOXML reader, which is MusePi's superset.

**Track A's type name is `PluginAPI`, and it is the Cordis `Context`**: a first-party plugin
declares `apply(ctx: PluginAPI, config)` and receives the real context — services through
`ctx.*` namespaces, and Cordis's own `effect` / `on` / `logger`. Configuration is the second
parameter, not `ctx.config`; there is no `ctx.state` (one fiber is one instance, so state lives in
the plugin closure). The alias exists only because "Context" is taken by several local types.
`ExtensionAPI` is the Track B compatibility surface: the adapter adds flat `pi.register*` aliases that
delegate to the same services, session action methods such as `sendMessage` / `exec` / `getActiveTools`,
and the UI setters an upstream extension declares — only a package that keeps an old
`export default (pi)` extension working is loaded through it.

**Track B is foreign-only.** It carries what an upstream Pi/omp extension actually calls
(`pi.on`, `pi.registerTool`, `pi.registerCommand`, `pi.exec`, the UI setters, …). MusePi has no
legacy extension of its own: every first-party and third-party MusePi plugin is a Track A Cordis
plugin, and the MusePi-only verbs an older façade offered (`pi.registerSubagent`,
`pi.unregisterSubagent`, `pi.session`, `pi.cordis`) are removed rather than aliased. The
model-facing prompt and this document name only the services, so authoring has one spelling.

Two upstream reads are composed rather than stored on the façade: `pi.getSettings()` returns the
runner's merged-settings snapshot — a copy, with stored values only, because schema defaults belong
to the typed readers — and `pi.getMcpServers()` reports the extension-owned servers from the same
runner registry `pi.registerMcpServer` / `ctx.registerMcpServer` write. Attribution is per call:
the façade names its own extension, while the shared handler context omits `extensionPath` because
one context object serves every extension in the session.

Why not `Context`: that name is taken by `@deepseek-ai/cordis`'s `Context` (the real Cordis
context this host mounts fibers with) and by `@musepi/pi-ai`'s `Context` (the message list of an
LLM request), with several local types of the same name besides; a plugin alias could not use
it without shadowing them.

**Owners must be declarative**: `TOOL_OWNERS` is the single source of truth, not a runtime
claim through `registerToolOwner` — when a component is disabled its disposer withdraws the
runtime registration and the tool falls back to "no owner means allowed" and still appears.
`registerToolOwner` is only for **rewriting** an already-declared owner at runtime (say,
temporarily attributing a tool to another component), never for declaring one the first time.

**Registration is ownership**: each track has its own test and they do not share an answer —
`pluginOwnsTool(session, name)` is true only when a **Track A plugin** (`ctx.tools.register`)
registered that name, and `extensionOwnsTool(session, name)` only when a **Track B legacy
extension** did. `Extension.track` is the basis for that distinction (each track's constructor
stamps it) and the runner resolves it back with `getExtensionForTool(name)`. A tool class
yields through `toolIsRegistered` (a registration on either track yields), because both tracks
sit in the session layer, where nearer-versus-farther does not apply.

**Layered registry**: resolution order is the session layer (registrations from both tracks) →
the plugin layer (`registerToolProvider`, registered per plugin generation scope, the first
registration becoming the process-wide default) → core (`BUILTIN_TOOLS` factory table). Nearer
layers shadow farther ones; mounting the same entry again joins the existing registration
(counted per mount, and the name only leaves when the last mount releases), while different
entries claiming one name still error — matching dsh's "a duplicate in one layer is a
composition error; per-agent variants go through that agent's scope"
(`pluginProvidesTool` answers whether the plugin layer already provides a name), and a disposer
releases only its own mount. `toolLayerOf` reports which layer answers a given name.

Track A entries must use **named exports**: `export const name`, `export const inject`, optional
`export const provide` / `export const Config`, and `export function apply(ctx, config)`. Do not
write `export default apply` or `export default { ... }`: the first is parsed as a legacy bare
factory and `name` / `inject` / `provide` all stop working; the second is not dsh's entry
convention. MusePi's loader still accepts the old forms, but new plugins always use named
exports.
Track A's `apply` receives the real Cordis `Context`: capabilities are the services on it
(`ctx.tools`, `ctx.commands`, `ctx.settings`, `ctx.systemPrompt`, `ctx.slots`, `ctx.rpc`,
`ctx.memory`, `ctx.hmr`, …). There is no `pi` object and no flat `pi.register*` in a plugin;
that surface exists only in the compatibility base for foreign extensions. A service is a row:
`inject` declares exactly what the entry reads, and there is no default injection. An undeclared
read fails at `apply` (`cannot get property "tools" without inject`), and a declared name
nothing provides is refused by the mount gate with a reason. Only the Track B legacy path
injects the whole list, because the adapter declares on the foreign extension's behalf.

**Track B's compatibility reports** are served by a host-only service: `ctx.compat`
(`plugins/services/compat-service.ts`) is the registry of foreign-format detectors. Track A never
reads it (the one-way boundary in §1, enforced by the conformance walk). Each format is one
provider — an `id` plus a read-only `describe(dir)` — and host readers (the install capability
report, the profile bundle inventory) ask the registry, never import a detector directly. A format
with no provider answers `undefined`, which callers already read as "not this format"; there is no
fallback path and no second implementation. Today the providers are the dsh bundle detector and
the four package declarations the install report reads (`agent-plugins`, `claude-plugin`,
`codex-plugin`, `pi-manifest`), registered by the single root-services owner when the process root
mounts. `compat` is a root row like the other services, but it is absent from
`PLUGIN_SERVICE_NAMES` and named only by the host-scope registry, so session and preset plugins
cannot inject it while a host-scope plugin can register another format into the same registry —
reading what another package declares stays a host question, and a format that grows its own host
plugin needs no call-site change.

This entry shape is guarded by tests: `packages/coding-agent/test/first-party-plugin-conformance.test.ts`
and `apps/desktop/test/plugin-conformance.test.ts` check that every plugin package has
`name` / `inject` / `apply`, has no default export, does not use flat `pi.register*`, and that
the entry file a manifest names really exists; the first-party walk also fails a plugin that
depends on the Track B `compat` seam.

Built-in command names (such as `/memory`) are reserved by default: a third-party plugin
registering the same name is skipped with a warning. Plugins in the host's built-in
directories (`bundled-plugins/`, `desktop-plugins/`, and `packages/*/src/plugins/` in this
repository) may take a reserved name — the built-in implementation degrades to the fallback
used when the plugin is absent, and completion and dispatch prefer the plugin's implementation.

A plugin manifest may declare `musepi.scope: "host"`: such a package is mounted once at host
startup by the **process-level cordis host runtime**
(`extensibility/plugins/runtime/host-runtime.ts`) through `mountPlugin` — the daemon before it
opens its listener, other hosts before their first session. Each plugin gets one fiber, objects
declared in `provide` are published to the host service registry, and unloading reclaims the
fiber together with process-level registrations such as memory backend providers. Changes to a
host package's own entry, in-package dependencies or manifest are replaced in-process (unregister
services → tear down the fiber → re-import and apply, rolling back to the old module on failure);
**the package directory is the ownership boundary** — host modules outside the package are not
hot-watched and changing them needs a host restart, requested through
`ctx.hmr.requestRestart` (the counterpart of dsh's `loader.exit()`) and left to the host to
decide. A package that provides `hmr` does not replace itself either, because the watcher's
subscribers do not belong to that fiber and replacing it would silently disconnect them, so it
also goes through a restart request. This suits registering process-level facts — memory backend
providers and services — because RPC such as `memory.status` must resolve a backend even with no
session. Host packages appear only in the `host-plugins` capability and **not** in
`extension-modules`, so session discovery cannot see them and cannot run their entry twice; the
extension center lists both lifecycles through `host-plugins`. Ordinary plugins (default
`session`) still load per session; the three scopes of `discoverBundledPluginPaths({ scope })`
(`session` / `host` / `all`) serve session loading, the host runtime and manifest queries
respectively. Other hosts (TUI / ACP / SDK / print) call `ensureHostHalfPluginsLoaded` at the
same point inside `createAgentSession`, so every host sees the same process-level registrations
at the same moment; each process loads them once.

RPC and settings are not taken over: methods such as `memory.*` are core contracts and the
route only calls members of the active backend, replacing an implementation through
`ctx.memory.registerBackendProvider`; a settings key belongs to the package that reads it, the
core memory runtime reads `memory.*`, so those keys stay fixed in the core schema and
`ctx.settings.register` only appends keys in the extension's own namespace, with a clash against
a core key ignored during the `settings.schema` merge. This matches dsh: remote methods are owned
by the service package and plugins swap implementations through an adapter; each package exports
its own `Config`, and no key is replaced across packages.

---

## 2. Naming rules (the focus of this refactor)

The confusion starts with **a file named "extensions" doing the work of "plugins"**. The rules:

### 2.1 Directories are tracks

```
src/extensibility/
├── plugins/          ← Track A. everything in the cordis plugin system
│   ├── api.ts                  where the PluginAPI type lives (config omitted)
│   ├── runtime/                cordis-entry / mount / declared-config / session-loader / host-runtime
│   ├── dsh-*.ts               dsh assembly-surface resolution (bundle/patch/layers)
│   ├── loader.ts              manifest discovery (read the lockfile, find entry paths)
│   ├── manager.ts             install/uninstall
│   ├── marketplace/           plugin market
│   └── legacy-pi-compat.ts    module loading mechanism (shared by both tracks)
├── plugin-runtime/   ← mechanism shared by both tracks
│   └── plugin-api.ts          PluginRuntime + createPluginAPI + the fiber factory
└── extensions/       ← Track B. same source as omp, do not change semantics
    ├── loader.ts              import + bind (Track B's own)
    ├── runner.ts              ExtensionRunner (session orchestration; Track A reloads go through its own mount)
    └── types.ts               ExtensionAPI / Extension shapes (PluginAPI re-exported for compatibility)
```

### 2.2 Filenames must tell the truth

| Actual home | Naming |
|---|---|
| Track A (cordis plugin) | `*plugin*` / `cordis-*` |
| Track B (legacy extension) | `*extension*` |
| **Mechanism** shared by both tracks | named after the mechanism, with no track prefix |

`daemon/` has already been renamed this way:

| Old name | New name | Why |
|---|---|---|
| `cordis-dynamic-extensions.ts` | `cordis-dynamic-plugins.ts` | it is the cordis **plugin** load runtime |
| `extension-runtime-tools.ts` | `plugin-runtime-tools.ts` | it supplies tools to the **plugin** management surface |
| `extension-sandbox.ts` | `plugin-sandbox.ts` | the node:vm sandbox hosts a plugin's host half (the cordis-host-runner landing) |
| `test/daemon/extension-runtime-load-fiber.test.ts` | `test/daemon/plugin-runtime-load-fiber.test.ts` | it tests plugin fiber loading |

What in `daemon/` **still** says `extension-*` was verified header by header as Track B or shared:

| File | Home | Basis |
|---|---|---|
| `extension-service.ts` | shared management surface | the extension center's unified data source; both tracks are listed |
| `extension-artifact-compiler.ts` | shared | `ext.call` goes through it on both tracks (the RPC dispatcher lives here) |
| `extension-lifecycle-tools.ts` | **Track B** | it drives a session's `ExtensionRunner` (the `extension_load`/`reload` tool set) |
| `extension-watch-roots.ts` | shared | its header says "watch roots for extension / plugin hot reload"; both tracks are watched |

### 2.3 Class names follow

`CordisDynamicExtensionRuntime` → `CordisDynamicPluginRuntime`;
`DynamicExtensionRecord/Handle/Inspection` → `DynamicPlugin*`;
`#getDynamicExtensions()` → `#getDynamicPlugins()`;
the group fiber name `musepi-dynamic-extensions` → `musepi-dynamic-plugins`.

**Exception**: `DynamicExtensionLoadError` / `DynamicExtensionLoadErrorCode` keep their names —
they are defined in `extensions/dynamic-extension-error.ts`, they are the structured error
vocabulary shared by both tracks, and Track B's loader imports them directly. Renaming them
would produce a meaningless diff on Track B.

---

## 3. HMR (one change decision, three reload actions)

```
file change → chokidar watcher (500ms debounce + 120ms settle)
  ├─ Track A  user plugin, host-level reconcile → ProfileModuleGraph.plan()
  │             → accepted/declined propagate back along the importer chain
  │             → #reloadRecords(): pre-import the affected composition rows
  │                 → dispose old fibers in reverse order, then re-apply per row
  │                 → if any apply fails, restore the whole batch of old instances
  ├─ Track A  host plugin runtime → reloadHostPlugins(paths)
  │             → any file inside the package dir / entry / manifest hit → unregister
  │               services, tear down fibers, unregister providers, then fresh import + apply
  │             → on failure, remount the retained old modules (process-level registrations survive)
  │             → host modules outside the package: no hot replacement; a restart is
  │               requested through ctx.hmr.requestRestart and left to the host
  │             → a package providing hmr: does not replace itself; it requests a host restart too
  └─ Track B  every active session → agent-session
                → runner.reloadExtension(path)      ← also fresh: true
```

### The single implementation of the change decision: `PluginGraphIdentities`

Both tracks use it to decide "which source changed"; the rules live in
`extensibility/plugins/hmr/plugin-graph-identities.ts`:

- **It records the whole source graph** (the entry plus every module it imports), not the entry
  file alone. Changing a submodule must reload the plugin — `quota.ts` changed with the entry
  untouched is still a change to this plugin.
- **Identity is `inode:size:mtime`**. A same-size rewrite is caught through the inode (an editor
  often writes a temp file and renames it); `ctime` is deliberately excluded — a package manager
  installs with hard links, so ctime changes while content does not, and counting it would make
  every plugin look modified on every install.
- **2000ms timestamp tolerance** (FAT stores only 2-second precision); the observation clock
  comes from a marker file rather than `Date.now()` (system clock and file clock can differ by a
  tick).
- **Dependency exclusion is decided by the plugin's root directory, not by path text**: an
  installed plugin lives under `node_modules/` itself, so "exclude anything containing
  node_modules" would exclude every source file of every installed plugin and leave an empty
  record set — the symptom is "changes do nothing", not an error.

**Where the graph comes from**: `collectExtensionModules` in `legacy-pi-compat.ts` walks it, and
`extensionGraphFiles(entry)` and `extensionProfileGraph(entry)` hand the result of the same walk
to the recorder, avoiding a second traversal and two diverging answers to "what is the graph".
Track A's `mount.ts` must import that module **statically**: a dynamic import once resolved to a
second instance, so the loader wrote one and the runtime read another and the record was always
empty.

### The watcher uses chokidar, not `fs.watch({ recursive: true })`

On Windows the recursive form of `fs.watch` delivers no events for **deeply nested files**:
writing `plugins/node_modules/<pkg>/src/helper.ts` from another process produced **zero events**
in a measurement, while the same write through chokidar fired immediately. A plugin package has
exactly that shape, so recursive watching would "watch every installed plugin and still never
receive a change to any of their modules".

**Module identity**: the first load imports **without a query string** to get the same in-process
instance, so `ext.call` (the panel) and active sessions see one plugin state. Only a reload
appends `?mtime=` to re-evaluate (Bun cannot invalidate a single module; see the documentation in
`plugins/legacy-pi-compat.ts`).

**Track A's composition-level propagation and transaction**: `ProfileModuleGraph` merges the
source graphs of the composition rows currently in service. A change enters the accepted set and
propagates back along importers; unaccepted modules go to declined. A shared dependency affects
every composition row using it. The production chain keeps each row's `rowId`, `config` and
attached `inject`, so several composition rows of one entry still own independent configuration
and run records. Host modules and bare packages are externals; their changes only record a
pending state and require a host restart, without triggering module replacement.

A reload imports every replacement entry and component first, then destroys the old fibers. Any
import or apply failure restores the whole instance batch from the retained old module
namespaces; only after everything succeeds does it refresh the graph snapshot.

---

## 4. Native cordis migration status

This section records **how far the dsh alignment has actually got**, because that is not the same
thing as the design targets described above.

**Track A is cordis-native.** Every first-party package exports a named entry (`name` /
`inject` / `apply(ctx)`, or `class extends Service`); the plugin mount hands it the real `Context`
and refuses `export default (pi)` with a structured `entry-shape`. A conformance test walks every
package and forbids the flat aliases and `ctx.state`.

**The façade exists only in the compatibility base.** `extension-module` entries (Pi / omp
JavaScript extensions, `export default function (pi)`) are loaded by `extensions/loader.ts`,
which runs them in a fiber with a `pi` adapter. Claude Code / Codex do not produce such an entry:
their plugins, hooks, skills, commands and settings are read as files by separate providers. The plugin pipeline never constructs that adapter, and the adapter's namespaces ARE the
services read from that fiber: every flat alias delegates to the service, so no seam has a second
body to keep in step. Caller attribution is Cordis's own — the service instance is a proxy bound
to the fiber that read it, so `this.ctx` inside the service is the calling plugin's context (the
same rule dsh relies on).

**Native everywhere the shape reaches:** the `provide`-map bridge is gone — a host-scope
`provide` lands on the one process root, and the root scope is what published objects are read
from. A few adapter-only members still have no service to delegate to (`on`, `get`, `exec`,
`setLabel`). The MusePi-only extras (`config`, `credentials`,
`promptHost`, `effect`, `service`, `state`) are removed: with no legacy MusePi extension they
had no caller, and each duplicated a service or the Context itself. Track A has no pending shape
work.

**Why the topology is now like dsh's:** dsh boots one Cordis application per composition
(`packages/boot/app-boot/src/index.ts`) and isolates per Agent with scopes (`createScope` /
`bindScopeParent`), so `provide` and `inject` meet in one tree. MusePi now does the same: one
process root (`runtime/host-root.ts`) carries every service row and every host-scope `provide`;
each session is a child scope, so a published object is inherited rather than copied through a
registry. What separate roots used to give — one session's listeners never seeing another's — is
now dispatch filtering (`RUNTIME_SCOPE_TAG` plus the session carrier): every dispatch carries the
runtime it came from, and listener gates count only the matching ones. `runtime/host-services.ts`
is only a `provide`/`get` facade over the root, not a second map.

**Read this document as two separate things**: the naming and ownership rules (§2, §6) do not
change with the migration; the runtime shape (§1's entry and type names, §4's progress) keeps
moving, and code wins where they disagree.

## 5. Current progress (2026-10-19)

### Done

- [x] `cordis-dynamic-extensions.ts` → `cordis-dynamic-plugins.ts`
- [x] `extension-runtime-tools.ts` → `plugin-runtime-tools.ts`
- [x] `extension-sandbox.ts` → `plugin-sandbox.ts`
- [x] Track A's own load pipeline `plugins/mount.ts` (no longer Track B's `importAndBindExtension`)
- [x] Entry triple `plugins/cordis-entry.ts` (`name` / `inject` / `provide` / `Config` / `apply`)
- [x] The `inject` dependency gate: declaring a service the host does not provide refuses the
      mount instead of leaving it half-working; the message names the provider
- [x] `Config` clamped before load, passed to `apply(ctx, config)` as the second argument
- [x] Dual semantics for `fresh`: a shared instance the first time, re-evaluated on reload
- [x] `session_start` dispatch (the type existed but was never dispatched, so failures were
      completely silent)
- [x] Component sub-fibers also go through the Track A pipeline
- [x] **`effect` / `state` primitives**: `pi.effect(cleanup)` reclaims any side effect;
      `pi.state` is fiber-scoped storage cleared on unload (16 tests)
- [x] **Full inter-plugin dependency resolution**: `provide` publishes a service object, `inject`
      checks it, `pi.service(name)` consumes it, and unloading the provider removes it
      (17 tests)
- [x] **`musepi-auth-hub` migrated to the cordis triple** and publishing the two read-only
      service objects `auth-hub.pool` / `auth-hub.checkin` (5 publication contract tests)
- [x] Fixed `ProviderConfig` missing `label` / `resolveApiKey`: both fields existed only on the
      host's internal type, so plugins could not see them and the channel label was lost at the
      provider layer
- [x] **Host-level bundled plugins moved to the process-level cordis runtime**
      (`runtime/host-runtime.ts`): `musepi-hmr` / `musepi-memory-sharpshooter` apply once per
      process; host packages moved from the `extension-modules` capability to `host-plugins`,
      session discovery no longer receives them, and 202a5cdb6's `hostScope` skip marker retired
      with them; HMR batches replace host packages in place along the source graph (rolling back
      to the old modules on failure), while the `hmr` provider and host static modules only
      record "restart required"

### Not done (known debt, not blocking)

- [x] The boundary document for the `dsh-*` family and the cordis-mechanism family in `plugins/` →
      `extensibility/plugins/README.md` (grouping rules + the `dsh/` naming note, in both languages)
- [x] Why Track B has no `effect` / `state` → `extensions-dev.md` §18: both need a fiber to exist,
      the legacy side has no lifecycle object to hang them on, and emitting an `effect` that never
      reclaims is a silent leak
- [x] Case-by-case classification of the remaining `extension-*` under `daemon/`, written into each
      file header: `extension-lifecycle-tools.ts` is Track B (the session-level `extension_*` tool
      set); `extension-service.ts` / `-artifact-compiler.ts` / `-watch-roots.ts` are shared by both
      tracks (management surface and RPC entry / slot compilation and the load-once cache / watch
      roots). The `extension-` in those filenames is historical naming, not a claim that they serve
      only the legacy side
- [ ] A real second consumer of `provide`: the mechanism works and is covered by tests, but no
      plugin other than auth-hub actually `inject`s it — "not yet proven by real use", not
      "not implemented"

---

## 6. Checklist before adding a file

1. Which track does this file serve? → put it in the right directory
2. Will the filename make the next person look at the wrong track? → make the name tell the truth
3. If it is a shared mechanism → put it in a shared home such as `plugins/legacy-pi-compat.ts`,
   with a comment saying both tracks use it

---

## 7. Verification baseline for this refactor

```
cordis-dynamic-plugins.test.ts      16 pass   load / ledger / reconcile / inspection
cordis-primitives.test.ts           16 pass   effect reclaim + state scope
cordis-service-deps.test.ts         11 pass   provide/inject resolution
cordis-service-delivery.test.ts      6 pass   service delivery (unloading a provider removes it)
extension-module-identity.test.ts    4 pass   dual module-identity semantics
session-start-dispatch.test.ts       4 pass   session_start dispatch contract
agent-session-extension-hmr.test.ts  3 pass   Track B HMR
plugin-runtime-load-fiber.test.ts    3 pass   host-level fiber load wiring
────────────────────────────────────────────
total                               63 pass / 0 fail
```

Plugin side (`musepi-auth-hub`): **194 pass / 0 fail**, including 5 service publication
contracts — every name declared in `provide` must be a key of `apply`'s return value (a mismatch
fails silently: the dependency check passes and `pi.service(name)` returns `undefined`).

On a real machine (daemon 8407): two extension modules loaded from the same path, all 17 channels
labelled, `importDsh` 17→16 accounts, backup 16, check-in 9 results, and the host credential
bridge reachable.
