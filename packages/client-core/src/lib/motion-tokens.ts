/**
 * Re-export shim: motion-preference reads live in `@musepi/client-motion`
 * alongside the morph helpers that consult them. This path stays as the
 * historical import site for client-core internals.
 */
export * from "@musepi/client-motion/client";
