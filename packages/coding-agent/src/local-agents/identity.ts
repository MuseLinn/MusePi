/**
 * Local-agent pseudo-provider identity constants.
 *
 * Kept in a leaf module so config code (ModelRegistry's keyless-provider
 * check) can recognise the synthetic local model without importing the driver
 * stack. `provider.ts` re-exports these as its public constants.
 */
export const LOCAL_PROVIDER_ID = "local";
export const LOCAL_ACP_API = "local-acp";
/** Binding route prefix: `engine: "local:<engineId>"`. */
export const LOCAL_ENGINE_PREFIX = "local:";
