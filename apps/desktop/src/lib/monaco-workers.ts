/**
 * Desktop entry for the Monaco workers module: the
 * implementation lives in `@musepi/client-core`. This re-export keeps
 * the stable relative path (`lib/monaco-workers`) that host components, the
 * `electron`-style host-module registration and first-party plugin
 * imports resolve through — one module instance either way.
 */
export * from "@musepi/client-core/src/lib/monaco-workers";
