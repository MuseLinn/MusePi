/**
 * Desktop entry for the shell bridge: the implementation lives in
 * `@musepi/client-core` (every helper is a guarded no-op outside Electron,
 * so peer/mobile shells can import it too). This re-export keeps the stable
 * relative path (`lib/electron`) that host components and the `electron`
 * host-module registration resolve through — one module instance either way.
 */
export * from "@musepi/client-core/src/lib/electron";
