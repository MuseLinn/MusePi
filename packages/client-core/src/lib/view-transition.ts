/**
 * Re-export shim: the morph family lives in `@musepi/client-motion` (the
 * lowest client layer) so lower packages consume the same helpers instead of
 * hand-rolling a local View Transition. This path stays as the historical
 * import site for client-core internals and the desktop shell.
 */
export * from "@musepi/client-motion/client";
