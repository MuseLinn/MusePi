/**
 * Desktop entry for the managed-browser host: the implementation lives in
 * `@musepi/client-core`. This re-export keeps the stable relative path
 * (`lib/managed-browser-host`) that host components and the slot-host
 * browser channel resolve through — one module instance either way.
 */
export * from "@musepi/client-core/src/lib/managed-browser-host";
