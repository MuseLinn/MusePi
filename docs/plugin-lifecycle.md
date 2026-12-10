---
layout: default
title: Plugin lifecycle and ownership
status: living
summary: Cordis plugin registration, consumption, state, dependencies, disposal, and the boundary with native services.
scope:
  - packages/coding-agent/src/plugins
  - packages/coding-agent/src/extensibility/plugins/runtime
  - packages/coding-agent/src/daemon/cordis-dynamic-plugins.ts
---

# Plugin lifecycle and ownership

English | [中文](plugin-lifecycle.zh-CN.md)

MusePi plugins own both registration and consumption. A package is not fully migrated when it only appears in the extension center while a static host path still performs the feature. Native configuration discovery and core domain services are not automatically plugin debt.

## Ownership boundary

| Form | Meaning and lifecycle |
| --- | --- |
| Cordis plugin package | A mounted fiber owns registrations, published services, state, and cleanup. `src/plugins` contains first-party examples. |
| Legacy extension | Reaches the host through the compatibility adapter (`pi.*`). It keeps legacy loading semantics; the adapter exposes the upstream surface only, so there is no `pi.effect` or `pi.state` (a listener's disposer is the cleanup). |
| Native configuration provider | Reads user/project configuration into a capability list. This is discovery, not a plugin fiber, and has no independent start/stop lifecycle. |
| Core domain service | Owns session, model, persistence, protocol, or other invariants required for the host to work. Do not wrap it merely to make the plugin list look larger. |

`omp-plugins` and `musepi-extensions` remain distinct providers. New first-party replaceable capabilities use `musepi-extensions`; they do not become `native` merely because they ship with the app.

## Mount and consumption

A complete migration has four parts:

1. **Declaration**: the package exports its identity and `apply`, plus `inject`/`provide` when dependencies exist.
2. **Registration**: `ctx.<service>.register*` calls attach the feature to its actual registry or slot.
3. **Consumption**: prompt generation, UI rendering, commands, and other consumers read that registry rather than a parallel static implementation.
4. **Disposal**: unloading removes the registrations and their visible/runtime effects.

`magic-keywords` follows all four: the package contributes notice templates and gradients, `AgentSession` builds notices through the registry, and editor highlighting uses only registered highlighters. An empty registry therefore means no notice and no highlight. `stats-pills` owns the composer dock component through the same slot lifecycle. `android-emulator` shares one ADB service between its RPC namespace, right-panel component, and Agent tool; disposal waits for the active capture and terminates only emulator processes started by that plugin instance.

## Side effects and state

Use `ctx.effect(() => disposer, label?)` for timers, watchers, sockets, abort controllers, and other resources not covered by a `register*` disposer. Cleanups run in reverse order on unload and rollback; one failure does not stop the others.

Track A has no `ctx.state`: one fiber is one instance, so keep mutable state in the plugin closure. Do not use module-level variables or `globalThis` as a substitute: re-evaluation creates a different module instance and splits ownership.

`ctx.effect` is Cordis's own, owned by the plugin fiber the mount created. The compatibility adapter adds nothing here: `pi.effect` and `pi.state` were removed with the other MusePi-only verbs.

## Dependencies

Declare `inject` for required services and return published objects under their `provide` names. Mounting refuses a plugin when a required provider is absent. Consumers call `ctx.get(name)` (preset rows share one scope, so a sibling's provision resolves) and handle a provider disappearing at runtime.

The registry publishes a service only after a successful mount and removes it on unload. This prevents consumers from capturing a service whose provider failed or has already gone away.

First mount shares the process module instance; explicit reload re-evaluates the entry and its graph. Registration state and fiber state belong to the mounted `Extension`, not to the module object.

## Host and session domains

Host-level plugins live under `musepi-dynamic-plugins` in `daemon/cordis-dynamic-plugins.ts`. They support inspection, independent component fibers, RPC dispatch, enable/disable, reload, and unload. Session-level loading uses the session extension context. Do not share a host singleton as an implicit session service.

Cordis packaging does not make every built-in row optional. A built-in entry declared `readonly: true` remains inspectable but has no enablement control: the GUI and TUI do not offer a toggle, and `extensions.setEnabled` rejects a disable request instead of writing an ineffective flag.

A component declared in `musepi.components` has its own fiber when it has an entry. Its state can be `active`, `disabled`, `failed`, or `unloaded`; declarations remain inspectable after the plugin is disabled.

Preset compositions use `CordisPresetRuntime`, not the legacy extension loader as their lifecycle owner. Each row mounts through `scope.plugin()`. `isolate` maps to `Context.isolate(name)`, so a provider and its consumers must share a default context or an isolated group to see the same service object. `Extension` is only the registration record consumed by the tool/UI bridge. Switching a preset removes old tools and disposes old fibers; session teardown does the same.

Session advisors are owned by the session-scoped Cordis plugin in `session/advisor-lifecycle-plugin.ts`. The plugin constructs `SessionAdvisors` and subscribes to primary-turn completion synchronously, before the first turn can finish. Its fiber effect removes that subscription, stops every advisor runtime, and waits for recorder shutdown. `SessionAdvisors` remains the policy helper for models, context, transcripts, delivery, configuration, and statistics; those policies are not duplicated in the lifecycle plugin. A user interrupt pauses both the primary loop and active advisor work and waits for both to settle. An advisor-triggered correction completes that review cycle and is not fed back to the advisor for another review.

Plugin-owned skills live beside the plugin and are declared during `apply` with `registerSkill`. They do not use the standalone bundled-skill installer. Disabling the plugin removes its skill, tools, components, and effects together; standalone file skills installed by a user remain independent.

## Host-owned volatile context

Volatile context is split between the session prompt host and the host prompt builder. Six readonly core prompt packages (`delegation`, `file-tools`, `browser`, `computer`, `lsp`, `host-integrations`) mount on the session `PromptHost` in every session load path — see `docs/extensions-dev.md` §20 for the dedup and per-session guarantees. The session registers the project-context snapshot sections itself: `project:context` (AGENTS files and the workspace tree) and `project:active-repo` (the nested repo) under one owner, while the custom-prompt layout keeps rendering context files in its own template. The `host-integrations` plugin owns the `host:runtime-context` section that renders memory instructions, auto-learn guidance, mounted MCP route guidance, MCP server instructions (sorted by name, with the 4000-character truncation applied by the host), and the default user append.

Extension contributions travel a separate channel: `registerContext` contributions are delivered each turn as hidden `prompt-context:<name>` custom messages on the same transport — `required` contexts re-send every turn, the rest dedupe against the latest delivered copy in history (live, resumed, or branched), and they accept `interpolate: false` for device-carried text. Session collection leaves the host's separate delivery ledger untouched, so compaction or an aborted assembly cannot suppress a later delivery whose earlier copy is no longer in history. Plan, goal, and vibe keep their own pre-existing custom types instead of joining it.

`buildSystemPrompt` still owns date, cwd, skills/rules, the tool inventory, and persona/preset data; these are not pluginized. Plan, goal, and vibe runtime context remain `AgentSession`-persisted custom messages: streaming-steer delivery, mode-exit markers, and resume/branch dedup depend on that message transport, so they are not migrated to system sections. When the latest delivered copy has identical content it is not injected again, so a streaming mode-entry steer does not become a second copy on the next turn.

## Migration checklist

- Name the authoritative registry, consumer, activation owner, and disposal owner.
- Move consumers to the plugin registry before deleting any static fallback.
- Preserve the previous model-visible and UI behavior while removing duplicate paths.
- Verify disabled and empty-registry behavior, not only loaded behavior.
- Verify reload, repeated mount, provider disappearance, and cleanup failure isolation.
- Update `docs/extensions-dev.md` and this guide for API or lifecycle changes.
