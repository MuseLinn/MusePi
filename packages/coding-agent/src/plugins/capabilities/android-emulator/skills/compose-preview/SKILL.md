---
name: compose-preview
description: Discover and render Jetpack Compose `@Preview` functions inside the workspace using `android preview list` / `android preview render`, and inspect component bounds in the Compose Preview panel.
---

# Compose Preview

Use the `android_emulator` tool actions `preview_list` and `preview_render` alongside the **Compose Preview** panel (`panel.tab.android-compose-preview`) to review Jetpack Compose UI changes without booting a full device.

## Workflow

1. **Discover targets**: call `preview_list` with a target `reference` (e.g. `gradle://.?:app@debug`) and optional `all: true` to include workspace module dependencies.
2. **Confirm scope**: when multiple modules or previews match, agree on which FQNs to render before invoking a full build.
3. **Render previews**: call `preview_render` with `reference` and `fqns` (plus optional `componentTree: true`, `daemon`, `buildArgs`). Save all Kotlin edits before calling `preview_render`.
4. **Inspect output**: review the returned PNG images and any component tree bounds JSON (`<image>.json` under `build/compose-preview/<fqn>/`). Open the **Compose Preview** panel to click component bounds and view `name`, `sourceLocation`, `bounds`, and `semantics`.
5. **Handle failures**: report the relevant CLI output lines when a build or render fails rather than silently retrying.

## Target reference format

- Gradle: `gradle://.?:app@debug` or `gradle://.?:feature:home@demoDebug`
- Bazel: `bazel://.?//app/src/main:ui`
- FQN example: `com.example.ui.HomeScreenKt.HomeScreenPreview`
