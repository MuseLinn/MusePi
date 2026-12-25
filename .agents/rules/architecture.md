# Architecture and Generated Artifacts

Load for package boundaries, catalog changes, workers, and capability registration.

## Package and catalog boundaries

The package map lives in the root `AGENTS.md`. `packages/coding-agent` is the default work area only when the request does not name another surface.

Catalog values and model helpers come from `@musepi/pi-catalog/<module>`, never through `@musepi/pi-ai`. The AI barrel exposes only model/effort types used by its own signatures; type-only imports of those types are allowed.

`packages/catalog/src/models.json` is generated. Change the owning source instead:

- API/per-id resolution: `packages/catalog/src/provider-models/openai-compat.ts` and related resolvers.
- Provider descriptors: `CATALOG_PROVIDERS` in `provider-models/descriptors.ts`.
- Generator fixups: `packages/catalog/scripts/generate-models.ts`.
- Thinking policies: `src/model-thinking.ts`; identity parsing: `src/identity/classify.ts`.

Run `bun run gen:models` and deliver the regenerated file with the source change. Regression tests target the resolver/descriptor, not bundled JSON. Whether to commit remains governed by the user's explicit instruction.

## Package boundaries

Cross-package imports must use package names and declare the dependency in the consumer's `package.json`. `scripts/check-package-boundaries.ts` enforces three rejection classes (undeclared workspace imports, relative paths under `src/` escaping the package, and library packages depending on `apps/` or `tools/`).

Fix violations by adding the dependency declaration (`catalog:` for published packages, `workspace:*` for unpublished workspace packages) rather than adding entries to the baseline. `scripts/package-boundaries-baseline.json` holds only test-time exceptions that have no exported substitute and only blocks new violations.

## Model identity

`formatModelString` returns `ModelRef` from `@musepi/pi-catalog/identity`, a compile-time-only brand over the canonical `provider/id` string. Persisted sessions, settings and CLI arguments keep plain strings; the brand stops internal code from accepting a bare id where a resolved identity is required. A GUI model pick is that same value: `modelRef(provider, id)` from `@musepi/pi-catalog/identity/ref`, passed as the selector callback's only argument.

Resolution runs in `packages/coding-agent/src/config/model-resolver.ts`:

- a bare id served by several providers resolves within `preferredProvider` when the caller knows it; otherwise the warning names the winner and up to four alternatives;
- a pattern that only exists as the prefix of longer ids is rejected with the closest ids instead of silently downgrading;
- an explicit provider prefix keeps shorthand matching inside that provider.

## Generated artifacts

Deterministic generators register in `scripts/verify-generated.ts` `ARTIFACTS` (e.g. `gen:tool-views` → `tool-views.generated.js`); the gate rebuilds in memory and fails `check:tools` on drift. `models.json` stays outside that gate — see Package and catalog boundaries above.

## Workers

Workers re-enter the CLI entrypoint; do not create separate worker entry modules. `cli.ts` calls `declareWorkerHostEntry()` and dispatches hidden `__musepi_worker_*` selectors before loading command registrations.

Spawn through `workerHostEntry()` from `@musepi/pi-utils`. Use the CLI host when available and retain the direct-module fallback for tests, SDK embedding, and standalone tools. Every new worker kind needs a selector in `cli.ts` and the fallback branch.

Validate workers with `omp --smoke-test` (or a sibling probe for a different module graph). The probe must cover the actual install/runtime shape that can load the worker.

## Capability seams

Two different things, one word — keep them apart:

- **Service seam** — an abstract interface a second implementation REPLACES (`ctx.llm`, a provider registry, a memory backend). The question is "who implements this capability".
- **Slot** — a UI position a contributor OCCUPIES (`main.conversation`, `chat.session-info.<id>`, `settings.section`). The question is "who renders this position".

Rule of thumb: replaceable implementation is a seam; replaceable interface block is a slot. A package may do both, and then it gets a row in each table.

A slot a component renders is parent-owned (dsh `children` = declaration + authorization): the rendering component declares it in its registration's `provides`, exactly one parent renders it, and a second declaration is a composition error the daemon rejects. Hosts and shells must not mount a slot behind the declaring parent's back (no prefix scans, no tail renders) — that is how one card renders twice. Settings follow the same shape: a page plugin declares (`provides`) and renders its `settings.item.<page>.<row>` slots and `settings.general.item` in-page; the settings shell renders none of them, and a slot no parent declares renders nowhere.

New L2 services, `BUILTIN_TOOLS` entries, slash-command domains, registration methods, widgets, and slot families declare in their authoritative registry:

1. Name and namespace.
2. Inputs and outputs.
3. Lifecycle.
4. Enable/disable behavior.
5. Conflicts.
6. Inspection entry point.

Register the declaration anchor in `docs/capability-seams.md` — mark the row `kind: "slot"` when it occupies a position rather than providing a replaceable service; the generator renders the two tables separately. Prefer overlay-controlled activation; always-on behavior requires a reason. New extension APIs also update both language versions of `docs/extensions-dev.md`.

A package that ships several independently switchable units declares them in `musepi.components` (parent fiber + child fibers, state keyed `<package>/<component>`). That is NOT a bundle: a bundle is a patch layer a profile stacks, and the two are unrelated mechanisms.

## Plugins and providers

Keep the extension-center providers distinct: `omp-plugins` is the upstream OMP package ecosystem; `musepi-extensions` is MusePi's plugin system. New MusePi plugin capabilities use the latter rather than being folded into `native`.

Pluginization should move ownership and lifecycle into a real Cordis plugin where that improves the boundary; do not mechanically wrap every function. First identify the authoritative registry, activation owner, disposal owner, and domain. Preserve CLI/TUI/GUI parity and existing `pi`/OMP compatibility surfaces.
